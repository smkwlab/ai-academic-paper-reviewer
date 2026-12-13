import { describe, it, expect, vi, beforeEach } from "vitest";
import { APICallError, NoObjectGeneratedError } from "ai";
import { WorkloadIdentityError } from "@anthropic-ai/sdk/lib/credentials/types";

// The structured generators call generateObject and, on failure, fall back to
// generateText. Mock both so the tests can see which ones ran.
const generateObject = vi.fn();
const generateText = vi.fn();
vi.mock("ai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ai")>();
    return { ...actual, generateObject: (...a: unknown[]) => generateObject(...a), generateText: (...a: unknown[]) => generateText(...a) };
});

import { isAuthenticationError, describeFailure } from "./errors";
import { generateReviewCommentObject } from "./index";
import { generateAcademicReviewObject } from "./generateAcademicReview";

function apiError(statusCode: number) {
    return new APICallError({
        message: `HTTP ${statusCode}`,
        url: "https://api.anthropic.com/v1/messages",
        requestBodyValues: {},
        statusCode,
    });
}

const rejected = () => new WorkloadIdentityError(
    "Token exchange failed with status 401 (request-id req_x): denied",
    401,
);

describe("isAuthenticationError", () => {
    it("is true for a rejected token exchange", () => {
        expect(isAuthenticationError(rejected())).toBe(true);
    });

    it("is true for an API call rejected with 401 or 403", () => {
        expect(isAuthenticationError(apiError(401))).toBe(true);
        expect(isAuthenticationError(apiError(403))).toBe(true);
    });

    it("is false for errors a retry or the text fallback can still get past", () => {
        expect(isAuthenticationError(apiError(429))).toBe(false);
        expect(isAuthenticationError(apiError(500))).toBe(false);
        expect(isAuthenticationError(new NoObjectGeneratedError({
            message: "no object", text: "", response: { id: "r", timestamp: new Date(), modelId: "m" },
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } as never, finishReason: "stop",
        } as never))).toBe(false);
        expect(isAuthenticationError(new Error("boom"))).toBe(false);
        expect(isAuthenticationError("boom")).toBe(false);
    });
});

describe("describeFailure", () => {
    it("names an authentication failure and keeps the SDK's message with its request id", () => {
        const text = describeFailure(rejected());
        expect(text).toMatch(/^❌ /);
        expect(text).toMatch(/authentication/i);
        expect(text).toContain("req_x");
        expect(text.split("\n")).toHaveLength(1);
    });

    it("tells a missing permission (403) from refused credentials", () => {
        const text = describeFailure(apiError(403));
        expect(text).toMatch(/permission/);
        expect(text).not.toMatch(/refused the credentials/);
        expect(describeFailure(apiError(401))).toMatch(/refused the credentials/);
    });

    it("says what else went wrong", () => {
        expect(describeFailure(new Error("boom"))).toBe("❌ AI review failed: boom");
    });
});

describe("structured generators on an authentication failure", () => {
    beforeEach(() => {
        generateObject.mockReset();
        generateText.mockReset();
    });

    it("generateReviewCommentObject throws at once instead of falling back to text", async () => {
        generateObject.mockRejectedValue(rejected());
        await expect(generateReviewCommentObject({ modelCode: "claude-sonnet-4-6", userPrompt: "p" }))
            .rejects.toBeInstanceOf(WorkloadIdentityError);
        expect(generateObject).toHaveBeenCalledTimes(1);
        expect(generateText).not.toHaveBeenCalled();
    });

    it("generateAcademicReviewObject throws at once instead of falling back to text", async () => {
        generateObject.mockRejectedValue(apiError(401));
        await expect(generateAcademicReviewObject({ modelCode: "claude-sonnet-4-6", userPrompt: "Japanese" }))
            .rejects.toBeInstanceOf(APICallError);
        expect(generateObject).toHaveBeenCalledTimes(1);
        expect(generateText).not.toHaveBeenCalled();
    });

    it("still falls back to text for other failures", async () => {
        generateObject.mockRejectedValue(apiError(500));
        generateText.mockResolvedValue({ text: "fallback review" });
        await generateReviewCommentObject({ modelCode: "claude-sonnet-4-6", userPrompt: "p" });
        expect(generateText).toHaveBeenCalledTimes(1);
    });
});
