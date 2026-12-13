import { 
    generateReviewCommentObject, 
    generateReviewCommentText, 
    realPostReviewComment, 
    runReviewBotVercelAI,
    createAcademicReviewPrompt,
    generateAcademicReviewObject,
    generateAcademicReviewText,
    createReviewPrompt
} from "./utils";
import { resolveProvider, apiKeyEnvName, hasCredentials } from "./utils/provider";
import { federationSettings } from "./utils/federation";
import { describeFailure } from "./utils/errors";

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const OWNER = process.env.GITHUB_OWNER
const REPO = process.env.GITHUB_REPO
const EXCLUDE_PATHS = process.env.EXCLUDE_PATHS?.split(',').map(p => p.trim()) || [];
const LANGUAGE = process.env.LANGUAGE || "English"
const PR_NUMBER = Number(process.env.GITHUB_PR_NUMBER) || 1;
const MODEL_CODE = process.env.MODEL_CODE || "models/gemini-2.5-flash"
const USE_SINGLE_COMMENT_REVIEW = process.env.USE_SINGLE_COMMENT_REVIEW === 'true'
const REVIEW_MODE = process.env.REVIEW_MODE || "CODE"

// Check that the API key for the selected provider is configured (optional skip).
const PROVIDER = resolveProvider(MODEL_CODE);
const API_KEY_ENV = apiKeyEnvName(PROVIDER);
if (!hasCredentials(PROVIDER)) {
    console.log(`⚠️  ${API_KEY_ENV} is not configured. Skipping AI review.`);
    console.log(`ℹ️  To enable AI-powered reviews, please set ${API_KEY_ENV} secret in your repository.`);
    process.exit(0);
}
// A federation rule that cannot be used fails the run instead of skipping it:
// whoever set the rule meant the review to run without a key.
if (PROVIDER === "anthropic") {
    try {
        if (federationSettings()) console.log("ℹ️  Reaching the Claude API through workload identity federation.");
    } catch (err) {
        console.error(`❌ ${(err as Error).message}`);
        process.exit(1);
    }
}

if (!GITHUB_TOKEN) {
    throw new Error("GITHUB_TOKEN is missing");
}
if (!OWNER) {
    throw new Error("OWNER is missing");
}
if (!REPO) {
    throw new Error("REPO is missing");
}
// レビューモードに応じて適切な関数を選択
const isAcademicMode = REVIEW_MODE === "ACADEMIC";
const promptFn = isAcademicMode ? createAcademicReviewPrompt : createReviewPrompt;
const generateFn = USE_SINGLE_COMMENT_REVIEW 
    ? (isAcademicMode ? generateAcademicReviewText : generateReviewCommentText)
    : (isAcademicMode ? generateAcademicReviewObject : generateReviewCommentObject);

runReviewBotVercelAI({
    githubToken: GITHUB_TOKEN,
    owner: OWNER,
    repo: REPO,
    excludePaths: EXCLUDE_PATHS,
    language: LANGUAGE,
    pullNumber: PR_NUMBER,
    modelCode: MODEL_CODE,
    generateReviewCommentFn: generateFn,
    postReviewCommentFn: realPostReviewComment,
    createPromptFn: promptFn
}).catch((error) => {
    // Say once why the review failed and exit non-zero, instead of leaving the
    // rejection uncaught (#138).
    console.error(describeFailure(error));
    process.exit(1);
});
