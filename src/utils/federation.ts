import { oidcFederationProvider } from "@anthropic-ai/sdk/lib/credentials/oidc-federation";
import { TokenCache } from "@anthropic-ai/sdk/lib/credentials/token-cache";
import { OAUTH_API_BETA_HEADER } from "@anthropic-ai/sdk/lib/credentials/types";

/**
 * Reaching the Claude API through workload identity federation instead of an
 * API key (#136).
 *
 * The job trades a GitHub OIDC token for a short-lived Anthropic access token,
 * so no long-lived key has to be stored where the action runs. The exchange and
 * the refresh before expiry are the official SDK's (`oidcFederationProvider`
 * and `TokenCache`); this module feeds them GitHub's token and hands the access
 * token to the Vercel AI SDK through its `fetch` option.
 */

/** The audience the federation rule expects, as smkwlab/rule-review uses it. */
export const AUDIENCE = "https://api.anthropic.com";
// Where the token is exchanged. The same string as AUDIENCE today, but a
// different role: one names who the GitHub token is for, the other a host.
const API_BASE_URL = "https://api.anthropic.com";

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface FederationSettings {
    federationRuleId: string;
    organizationId: string;
    serviceAccountId: string | undefined;
    workspaceId: string | undefined;
    /** The runner's OIDC endpoint (ACTIONS_ID_TOKEN_REQUEST_URL). */
    requestUrl: string;
    /** The bearer for that endpoint (ACTIONS_ID_TOKEN_REQUEST_TOKEN). */
    requestToken: string;
}

/**
 * The federation settings, or null when no federation rule is given -- then the
 * API key is used exactly as before.
 *
 * A rule without what it needs is an error rather than a silent fallback to the
 * key: whoever set the rule meant to stop using the key.
 */
export function federationSettings(
    env: Record<string, string | undefined> = process.env,
): FederationSettings | null {
    const federationRuleId = env.ANTHROPIC_FEDERATION_RULE_ID?.trim();
    if (!federationRuleId) return null;
    const organizationId = env.ANTHROPIC_ORGANIZATION_ID?.trim();
    if (!organizationId) {
        throw new Error("ANTHROPIC_FEDERATION_RULE_ID is set, but ANTHROPIC_ORGANIZATION_ID is not");
    }
    const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    if (!requestUrl || !requestToken) {
        throw new Error(
            "ANTHROPIC_FEDERATION_RULE_ID is set, but GitHub offers no OIDC token: " +
            "give the job `permissions: id-token: write`",
        );
    }
    return {
        federationRuleId,
        organizationId,
        serviceAccountId: env.ANTHROPIC_SERVICE_ACCOUNT_ID?.trim() || undefined,
        workspaceId: env.ANTHROPIC_WORKSPACE_ID?.trim() || undefined,
        requestUrl,
        requestToken,
    };
}

/**
 * A new GitHub OIDC token on every call. Each exchange needs its own: a token's
 * jti can be exchanged only once, and GitHub's token lives about five minutes
 * while a review can run longer.
 */
export function githubIdentityTokenProvider(
    requestUrl: string,
    requestToken: string,
    fetchFn: FetchFn = fetch,
): () => Promise<string> {
    const url = `${requestUrl}${requestUrl.includes("?") ? "&" : "?"}audience=${encodeURIComponent(AUDIENCE)}`;
    return async () => {
        const res = await fetchFn(url, { headers: { Authorization: `Bearer ${requestToken}` } });
        if (!res.ok) {
            throw new Error(`could not get a GitHub OIDC token: HTTP ${res.status}`);
        }
        const body = (await res.json()) as { value?: unknown };
        if (typeof body.value !== "string" || !body.value) {
            throw new Error("could not get a GitHub OIDC token: the response has no value");
        }
        return body.value;
    };
}

/**
 * A fetch that sends `getToken()` as the bearer of every request. A 401 means
 * the server no longer accepts the token whatever its expiry says, so the cache
 * is dropped and the request is sent once more with a fresh token.
 */
export function federatedFetch(
    getToken: () => Promise<string>,
    invalidate: () => void,
    baseFetch: FetchFn = fetch,
): FetchFn {
    const send = async (input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set("authorization", `Bearer ${await getToken()}`);
        headers.delete("x-api-key");
        const betas = (headers.get("anthropic-beta") ?? "").split(",").map((b) => b.trim()).filter(Boolean);
        if (!betas.includes(OAUTH_API_BETA_HEADER)) betas.push(OAUTH_API_BETA_HEADER);
        headers.set("anthropic-beta", betas.join(","));
        return baseFetch(input, { ...init, headers });
    };
    return async (input, init) => {
        const res = await send(input, init);
        if (res.status !== 401) return res;
        invalidate();
        return send(input, init);
    };
}

/** The fetch for the Vercel AI SDK's Anthropic provider under federation. */
export function createFederatedFetch(settings: FederationSettings, baseFetch: FetchFn = fetch): FetchFn {
    const cache = new TokenCache(
        oidcFederationProvider({
            identityTokenProvider: githubIdentityTokenProvider(settings.requestUrl, settings.requestToken, baseFetch),
            federationRuleId: settings.federationRuleId,
            organizationId: settings.organizationId,
            serviceAccountId: settings.serviceAccountId,
            workspaceId: settings.workspaceId,
            baseURL: API_BASE_URL,
            fetch: baseFetch,
        }),
        (err) => console.warn(`⚠️  Background refresh of the Anthropic access token failed: ${err}`),
    );
    return federatedFetch(() => cache.getToken(), () => cache.invalidate(), baseFetch);
}
