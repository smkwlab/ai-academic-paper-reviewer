import { describe, it, expect, vi } from "vitest";
import {
    federationSettings,
    githubIdentityTokenProvider,
    federatedFetch,
    createFederatedFetch,
} from "./federation";

const OIDC = {
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/req?api-version=2.0",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-bearer",
};

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("federationSettings", () => {
    it("is null without a federation rule, so the API key is used as before", () => {
        expect(federationSettings({})).toBeNull();
        expect(federationSettings({ ANTHROPIC_FEDERATION_RULE_ID: "", ...OIDC })).toBeNull();
    });

    it("reads the IDs and the runner's OIDC endpoint, leaving empty optional IDs out", () => {
        expect(federationSettings({
            ANTHROPIC_FEDERATION_RULE_ID: "fdrl_x",
            ANTHROPIC_ORGANIZATION_ID: "org-1",
            ANTHROPIC_SERVICE_ACCOUNT_ID: "",
            ANTHROPIC_WORKSPACE_ID: "wrkspc_y",
            ...OIDC,
        })).toEqual({
            federationRuleId: "fdrl_x",
            organizationId: "org-1",
            serviceAccountId: undefined,
            workspaceId: "wrkspc_y",
            requestUrl: OIDC.ACTIONS_ID_TOKEN_REQUEST_URL,
            requestToken: OIDC.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
        });
    });

    it("asks for id-token: write when GitHub offers no OIDC token", () => {
        expect(() => federationSettings({
            ANTHROPIC_FEDERATION_RULE_ID: "fdrl_x",
            ANTHROPIC_ORGANIZATION_ID: "org-1",
        })).toThrow(/id-token: write/);
    });

    it("requires the organization ID", () => {
        expect(() => federationSettings({ ANTHROPIC_FEDERATION_RULE_ID: "fdrl_x", ...OIDC }))
            .toThrow(/ANTHROPIC_ORGANIZATION_ID/);
    });
});

describe("githubIdentityTokenProvider", () => {
    it("asks the runner for a token with the Anthropic audience on every call", async () => {
        const fetchFn = vi.fn(async () => json({ value: "jwt" }));
        const provider = githubIdentityTokenProvider(OIDC.ACTIONS_ID_TOKEN_REQUEST_URL, "runner-bearer", fetchFn);
        expect(await provider()).toBe("jwt");
        expect(await provider()).toBe("jwt");
        expect(fetchFn).toHaveBeenCalledTimes(2);
        const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`${OIDC.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent("https://api.anthropic.com")}`);
        expect(new Headers(init.headers).get("authorization")).toBe("Bearer runner-bearer");
    });

    it("starts the query string when the URL has none", async () => {
        const fetchFn = vi.fn(async () => json({ value: "jwt" }));
        await githubIdentityTokenProvider("https://t.example/req", "b", fetchFn)();
        expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toMatch(/^https:\/\/t\.example\/req\?audience=/);
    });

    it("fails with the status when the runner refuses", async () => {
        const fetchFn = vi.fn(async () => new Response("no", { status: 403 }));
        await expect(githubIdentityTokenProvider("https://t.example/req", "b", fetchFn)()).rejects.toThrow(/403/);
    });
});

describe("federatedFetch", () => {
    it("sends the access token as a bearer, drops any API key and adds the OAuth beta", async () => {
        const base = vi.fn(async () => json({ ok: true }));
        const f = federatedFetch(async () => "tok-1", () => {}, base);
        await f("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": "stale", "anthropic-beta": "some-beta", authorization: "Bearer placeholder" },
            body: "{}",
        });
        const headers = new Headers((base.mock.calls[0] as unknown as [string, RequestInit])[1].headers);
        expect(headers.get("authorization")).toBe("Bearer tok-1");
        expect(headers.get("x-api-key")).toBeNull();
        expect(headers.get("anthropic-beta")).toBe("some-beta,oauth-2025-04-20");
    });

    it("does not add the OAuth beta twice", async () => {
        const base = vi.fn(async () => json({}));
        await federatedFetch(async () => "t", () => {}, base)("https://a/v1/messages", {
            headers: { "anthropic-beta": "oauth-2025-04-20" },
        });
        const headers = new Headers((base.mock.calls[0] as unknown as [string, RequestInit])[1].headers);
        expect(headers.get("anthropic-beta")).toBe("oauth-2025-04-20");
    });

    it("on a 401 drops the cached token and retries once with a new one", async () => {
        const tokens = ["old", "new"];
        const invalidate = vi.fn();
        const base = vi.fn()
            .mockResolvedValueOnce(new Response("", { status: 401 }))
            .mockResolvedValueOnce(json({ ok: true }));
        const res = await federatedFetch(async () => tokens.shift()!, invalidate, base)("https://a/v1/messages", { body: "{}" });
        expect(res.status).toBe(200);
        expect(invalidate).toHaveBeenCalledTimes(1);
        const second = new Headers((base.mock.calls[1] as unknown as [string, RequestInit])[1].headers);
        expect(second.get("authorization")).toBe("Bearer new");
    });

    it("returns the second 401 instead of retrying forever", async () => {
        const base = vi.fn(async () => new Response("", { status: 401 }));
        const res = await federatedFetch(async () => "t", () => {}, base)("https://a/v1/messages", {});
        expect(res.status).toBe(401);
        expect(base).toHaveBeenCalledTimes(2);
    });
});

describe("createFederatedFetch", () => {
    it("exchanges the GitHub token once and reuses the access token until it nears expiry", async () => {
        const calls: string[] = [];
        const base = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            calls.push(url);
            if (url.startsWith("https://token.actions.example")) return json({ value: "github-jwt" });
            if (url === "https://api.anthropic.com/v1/oauth/token") {
                const body = JSON.parse(String(init?.body));
                expect(body).toMatchObject({
                    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
                    assertion: "github-jwt",
                    federation_rule_id: "fdrl_x",
                    organization_id: "org-1",
                    workspace_id: "wrkspc_y",
                });
                expect(body).not.toHaveProperty("service_account_id");
                return json({ access_token: "access-1", token_type: "Bearer", expires_in: 3600 });
            }
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-1");
            return json({ ok: true });
        });
        const f = createFederatedFetch({
            federationRuleId: "fdrl_x",
            organizationId: "org-1",
            serviceAccountId: undefined,
            workspaceId: "wrkspc_y",
            requestUrl: OIDC.ACTIONS_ID_TOKEN_REQUEST_URL,
            requestToken: "runner-bearer",
        }, base);
        await f("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" });
        await f("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" });
        expect(calls.filter((u) => u.endsWith("/v1/oauth/token"))).toHaveLength(1);
        expect(calls.filter((u) => u.endsWith("/v1/messages"))).toHaveLength(2);
    });
});
