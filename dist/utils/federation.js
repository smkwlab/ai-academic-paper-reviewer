"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AUDIENCE = void 0;
exports.federationSettings = federationSettings;
exports.githubIdentityTokenProvider = githubIdentityTokenProvider;
exports.federatedFetch = federatedFetch;
exports.createFederatedFetch = createFederatedFetch;
const oidc_federation_1 = require("@anthropic-ai/sdk/lib/credentials/oidc-federation");
const token_cache_1 = require("@anthropic-ai/sdk/lib/credentials/token-cache");
const types_1 = require("@anthropic-ai/sdk/lib/credentials/types");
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
exports.AUDIENCE = "https://api.anthropic.com";
// Where the token is exchanged. The same string as AUDIENCE today, but a
// different role: one names who the GitHub token is for, the other a host.
const API_BASE_URL = "https://api.anthropic.com";
/**
 * The federation settings, or null when no federation rule is given -- then the
 * API key is used exactly as before.
 *
 * A rule without what it needs is an error rather than a silent fallback to the
 * key: whoever set the rule meant to stop using the key.
 */
function federationSettings(env = process.env) {
    var _a, _b, _c, _d;
    const federationRuleId = (_a = env.ANTHROPIC_FEDERATION_RULE_ID) === null || _a === void 0 ? void 0 : _a.trim();
    if (!federationRuleId)
        return null;
    const organizationId = (_b = env.ANTHROPIC_ORGANIZATION_ID) === null || _b === void 0 ? void 0 : _b.trim();
    if (!organizationId) {
        throw new Error("ANTHROPIC_FEDERATION_RULE_ID is set, but ANTHROPIC_ORGANIZATION_ID is not");
    }
    const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    if (!requestUrl || !requestToken) {
        throw new Error("ANTHROPIC_FEDERATION_RULE_ID is set, but GitHub offers no OIDC token: " +
            "give the job `permissions: id-token: write`");
    }
    return {
        federationRuleId,
        organizationId,
        serviceAccountId: ((_c = env.ANTHROPIC_SERVICE_ACCOUNT_ID) === null || _c === void 0 ? void 0 : _c.trim()) || undefined,
        workspaceId: ((_d = env.ANTHROPIC_WORKSPACE_ID) === null || _d === void 0 ? void 0 : _d.trim()) || undefined,
        requestUrl,
        requestToken,
    };
}
/**
 * A new GitHub OIDC token on every call. Each exchange needs its own: a token's
 * jti can be exchanged only once, and GitHub's token lives about five minutes
 * while a review can run longer.
 */
function githubIdentityTokenProvider(requestUrl, requestToken, fetchFn = fetch) {
    const url = `${requestUrl}${requestUrl.includes("?") ? "&" : "?"}audience=${encodeURIComponent(exports.AUDIENCE)}`;
    return () => __awaiter(this, void 0, void 0, function* () {
        const res = yield fetchFn(url, { headers: { Authorization: `Bearer ${requestToken}` } });
        if (!res.ok) {
            throw new Error(`could not get a GitHub OIDC token: HTTP ${res.status}`);
        }
        const body = (yield res.json());
        if (typeof body.value !== "string" || !body.value) {
            throw new Error("could not get a GitHub OIDC token: the response has no value");
        }
        return body.value;
    });
}
/**
 * A fetch that sends `getToken()` as the bearer of every request. A 401 means
 * the server no longer accepts the token whatever its expiry says, so the cache
 * is dropped and the request is sent once more with a fresh token.
 */
function federatedFetch(getToken, invalidate, baseFetch = fetch) {
    const send = (input, init) => __awaiter(this, void 0, void 0, function* () {
        var _a, _b;
        const headers = new Headers((_a = init === null || init === void 0 ? void 0 : init.headers) !== null && _a !== void 0 ? _a : (input instanceof Request ? input.headers : undefined));
        headers.set("authorization", `Bearer ${yield getToken()}`);
        headers.delete("x-api-key");
        const betas = ((_b = headers.get("anthropic-beta")) !== null && _b !== void 0 ? _b : "").split(",").map((b) => b.trim()).filter(Boolean);
        if (!betas.includes(types_1.OAUTH_API_BETA_HEADER))
            betas.push(types_1.OAUTH_API_BETA_HEADER);
        headers.set("anthropic-beta", betas.join(","));
        return baseFetch(input, Object.assign(Object.assign({}, init), { headers }));
    });
    return (input, init) => __awaiter(this, void 0, void 0, function* () {
        const res = yield send(input, init);
        if (res.status !== 401)
            return res;
        invalidate();
        return send(input, init);
    });
}
/** The fetch for the Vercel AI SDK's Anthropic provider under federation. */
function createFederatedFetch(settings, baseFetch = fetch) {
    const cache = new token_cache_1.TokenCache((0, oidc_federation_1.oidcFederationProvider)({
        identityTokenProvider: githubIdentityTokenProvider(settings.requestUrl, settings.requestToken, baseFetch),
        federationRuleId: settings.federationRuleId,
        organizationId: settings.organizationId,
        serviceAccountId: settings.serviceAccountId,
        workspaceId: settings.workspaceId,
        baseURL: API_BASE_URL,
        fetch: baseFetch,
    }), (err) => console.warn(`⚠️  Background refresh of the Anthropic access token failed: ${err}`));
    return federatedFetch(() => cache.getToken(), () => cache.invalidate(), baseFetch);
}
