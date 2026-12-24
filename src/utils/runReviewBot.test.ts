import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the GitHub client so runReviewBotVercelAI runs without network. vi.mock is
// hoisted, so the mock fns must come from vi.hoisted to exist when the factory runs.
const { getMock, listFilesMock } = vi.hoisted(() => ({
    getMock: vi.fn(),
    listFilesMock: vi.fn(),
}));

vi.mock("@octokit/rest", () => ({
    Octokit: class {
        pulls = { get: getMock, listFiles: listFilesMock };
        // The real paginate walks every page; one page is enough for the mock.
        paginate = async (fn: (params: unknown) => Promise<{ data: unknown }>, params: unknown) =>
            (await fn(params)).data;
    },
}));

import { runReviewBotVercelAI } from "./index";

// Diff for a.ts → commentable new-file lines are {1,2,3,4} (added + context).
const PATCH = [
    "@@ -1,3 +1,4 @@",
    " context1",
    "-removed1",
    "+added1",
    "+added2",
    " context2",
].join("\n");

const baseArgs = {
    githubToken: "t",
    owner: "o",
    repo: "r",
    pullNumber: 1,
    excludePaths: [] as string[],
    language: "Japanese",
    modelCode: "claude-sonnet-4-6",
};

beforeEach(() => {
    getMock.mockReset().mockResolvedValue({ data: { title: "T", body: "B" } });
    listFilesMock
        .mockReset()
        .mockResolvedValue({ data: [{ filename: "a.ts", changes: 3, patch: PATCH }] });
});

// `pulls.get` serves both the PR metadata and, with the diff media type, the
// whole diff as a string.
const serveDiff = (diff: string | Error) => {
    getMock.mockImplementation(async (params: { mediaType?: { format?: string } }) => {
        if (params.mediaType?.format !== "diff") return { data: { title: "T", body: "B" } };
        if (diff instanceof Error) throw diff;
        return { data: diff };
    });
};

const THESIS_DIFF = [
    "diff --git a/thesis.tex b/thesis.tex",
    "--- a/thesis.tex",
    "+++ b/thesis.tex",
    "@@ -1,2 +1,2 @@",
    " context",
    "-old paragraph",
    "+new paragraph",
].join("\n");

describe("runReviewBotVercelAI with a patch GitHub omitted (#145)", () => {
    const run = async (post: ReturnType<typeof vi.fn>, generate: ReturnType<typeof vi.fn>) =>
        runReviewBotVercelAI({
            ...baseArgs,
            generateReviewCommentFn: generate,
            postReviewCommentFn: post,
        });

    beforeEach(() => {
        listFilesMock.mockResolvedValue({
            data: [
                { filename: "figure.png", changes: 0 },
                { filename: "thesis.tex", changes: 2 },
            ],
        });
    });

    it("asks for every page of files", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({ body: "summary" });
        serveDiff(THESIS_DIFF);

        await run(post, generate);

        expect(listFilesMock).toHaveBeenCalledWith(
            expect.objectContaining({ pull_number: 1, per_page: 100 })
        );
    });

    it("puts the recovered diff in the prompt and adds no notice", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({ body: "summary" });
        serveDiff(THESIS_DIFF);

        await run(post, generate);

        const prompt = generate.mock.calls[0][0].userPrompt as string;
        expect(prompt).toContain("Diff #1 for thesis.tex");
        expect(prompt).toContain("+new paragraph");
        expect(prompt).not.toContain("too large to retrieve");
        expect(post.mock.calls[0][0].reviewCommentContent.body).toBe("summary");
    });

    it("does not fetch the diff when no patch is missing", async () => {
        listFilesMock.mockResolvedValue({
            data: [
                { filename: "a.ts", changes: 3, patch: PATCH },
                { filename: "figure.png", changes: 0 },
            ],
        });
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({ body: "summary" });

        await run(post, generate);

        expect(getMock).toHaveBeenCalledTimes(1);
    });

    it("says so in the prompt and the review when the diff cannot be fetched", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({ body: "summary" });
        serveDiff(new Error("406 diff exceeded the maximum number of lines"));

        await run(post, generate);

        const prompt = generate.mock.calls[0][0].userPrompt as string;
        expect(prompt).toContain("File: thesis.tex\n[This file was changed");
        // A binary file is not reported as missing.
        expect(prompt).not.toContain("File: figure.png\n[This file was changed");
        const body = post.mock.calls[0][0].reviewCommentContent.body as string;
        expect(body).toContain("summary");
        expect(body).toContain("`thesis.tex`");
        expect(body).toContain("差分を取得できなかった");
        expect(body).not.toContain("figure.png");
    });

    it("reports a file the fetched diff does not cover", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({ body: "summary" });
        serveDiff("diff --git a/other.tex b/other.tex\n--- a/other.tex\n+++ b/other.tex\n@@ -1 +1 @@\n-a\n+b");

        await run(post, generate);

        expect(post.mock.calls[0][0].reviewCommentContent.body).toContain("`thesis.tex`");
    });
});

describe("runReviewBotVercelAI inline hardening (#26)", () => {
    it("drops out-of-diff comments and folds them into the body", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({
            body: "summary",
            comments: [
                { path: "a.ts", line: 2, body: "in-diff" },
                { path: "a.ts", line: 999, body: "out-of-diff" },
            ],
        });

        await runReviewBotVercelAI({
            ...baseArgs,
            generateReviewCommentFn: generate,
            postReviewCommentFn: post,
        });

        expect(post).toHaveBeenCalledTimes(1);
        const content = post.mock.calls[0][0].reviewCommentContent;
        // only the in-diff comment is posted inline
        expect(content.comments).toHaveLength(1);
        expect(content.comments[0].line).toBe(2);
        // the out-of-diff comment is preserved by folding it into the body,
        // under the language-appropriate (Japanese) heading
        expect(content.body).toContain("summary");
        expect(content.body).toContain("out-of-diff");
        expect(content.body).toContain("diff 範囲外");
    });

    it("posts normally when every comment is within the diff", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const generate = vi.fn().mockResolvedValue({
            body: "summary",
            comments: [{ path: "a.ts", line: 3, body: "ok" }],
        });

        await runReviewBotVercelAI({
            ...baseArgs,
            generateReviewCommentFn: generate,
            postReviewCommentFn: post,
        });

        expect(post).toHaveBeenCalledTimes(1);
        const content = post.mock.calls[0][0].reviewCommentContent;
        expect(content.comments).toHaveLength(1);
        // nothing folded → no out-of-diff section
        expect(content.body).not.toContain("diff 範囲外");
    });

    it("falls back to a body-only summary when the inline post fails", async () => {
        const post = vi
            .fn()
            .mockRejectedValueOnce(new Error("422 line could not be resolved"))
            .mockResolvedValueOnce(undefined);
        const generate = vi.fn().mockResolvedValue({
            body: "summary",
            comments: [{ path: "a.ts", line: 2, body: "in-diff" }],
        });

        await runReviewBotVercelAI({
            ...baseArgs,
            generateReviewCommentFn: generate,
            postReviewCommentFn: post,
        });

        expect(post).toHaveBeenCalledTimes(2);
        const retry = post.mock.calls[1][0].reviewCommentContent;
        // retry carries no inline comments...
        expect(retry.comments).toHaveLength(0);
        // ...but folds the comment text into the body so nothing is silently lost
        expect(retry.body).toContain("in-diff");
    });
});
