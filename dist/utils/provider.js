"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveProvider = resolveProvider;
exports.apiKeyEnvName = apiKeyEnvName;
exports.hasCredentials = hasCredentials;
exports.getModel = getModel;
exports.supportsTemperature = supportsTemperature;
const google_1 = require("@ai-sdk/google");
const anthropic_1 = require("@ai-sdk/anthropic");
const federation_1 = require("./federation");
/**
 * Decide which provider to use for a given model code.
 *
 * An explicit `AI_PROVIDER` (or the `explicit` argument) wins; otherwise the
 * provider is inferred from the model code: Claude models (e.g.
 * `claude-sonnet-4-6`) use Anthropic, everything else uses Google (Gemini).
 */
function resolveProvider(modelCode, explicit = process.env.AI_PROVIDER) {
    const e = explicit === null || explicit === void 0 ? void 0 : explicit.trim().toLowerCase();
    if (e === "google" || e === "anthropic")
        return e;
    return /claude/i.test(modelCode) ? "anthropic" : "google";
}
/**
 * The env var holding the API key for the resolved provider. The Vercel AI SDK
 * reads these by default (`@ai-sdk/google` -> GOOGLE_GENERATIVE_AI_API_KEY,
 * `@ai-sdk/anthropic` -> ANTHROPIC_API_KEY).
 */
function apiKeyEnvName(provider) {
    return provider === "anthropic" ? "ANTHROPIC_API_KEY" : "GEMINI_API_KEY";
}
/**
 * Whether the job holds credentials for the provider: its API key, or for
 * Anthropic a workload identity federation rule (#136).
 */
function hasCredentials(provider, env = process.env) {
    var _a;
    if (env[apiKeyEnvName(provider)])
        return true;
    return provider === "anthropic" && !!((_a = env.ANTHROPIC_FEDERATION_RULE_ID) === null || _a === void 0 ? void 0 : _a.trim());
}
// One provider for the whole run, so every request shares one token cache.
let federatedAnthropic;
function anthropicProvider() {
    const settings = (0, federation_1.federationSettings)();
    if (!settings)
        return anthropic_1.anthropic;
    // The placeholder only makes the SDK send a bearer instead of x-api-key
    // (and stop reading ANTHROPIC_API_KEY); the fetch replaces it with the
    // current access token on every request.
    federatedAnthropic !== null && federatedAnthropic !== void 0 ? federatedAnthropic : (federatedAnthropic = (0, anthropic_1.createAnthropic)({ authToken: "federated", fetch: (0, federation_1.createFederatedFetch)(settings) }));
    return federatedAnthropic;
}
/** Build the Vercel AI SDK model for the resolved provider. */
function getModel(modelCode) {
    return resolveProvider(modelCode) === "anthropic"
        ? anthropicProvider()(modelCode)
        : (0, google_1.google)(modelCode);
}
/**
 * Whether a model accepts the `temperature` sampling parameter.
 *
 * Newer Anthropic models removed `temperature` (along with `top_p` / `top_k`):
 * sending it returns a 400 ("`temperature` is deprecated for this model").
 * Affected: Claude Opus 4.7+ and Claude Fable 5+. Opus 4.6 and earlier,
 * Sonnet, Haiku, and all Google (Gemini) models still accept it.
 *
 * Ref: https://platform.claude.com/docs/en/about-claude/models/migration-guide
 */
function supportsTemperature(modelCode) {
    // Fable 5 and later removed sampling parameters entirely.
    const fable = modelCode.match(/fable-(\d+)/i);
    if (fable && Number(fable[1]) >= 5)
        return false;
    // Opus 4.7+ and Opus 5+ removed them too; Opus 4.6 and earlier still accept.
    const opus = modelCode.match(/opus-(\d+)-(\d+)/i);
    if (opus) {
        const [major, minor] = [Number(opus[1]), Number(opus[2])];
        if (major > 4 || (major === 4 && minor >= 7))
            return false;
    }
    return true;
}
