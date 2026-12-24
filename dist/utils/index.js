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
exports.generateReviewCommentObject = exports.generateReviewCommentText = exports.dryRunPostReviewComment = exports.realPostReviewComment = exports.generateAcademicReviewText = exports.generateAcademicReviewObject = exports.createAcademicReviewPrompt = void 0;
exports.withRetry = withRetry;
exports.fetchPullRequest = fetchPullRequest;
exports.fetchPullRequestFiles = fetchPullRequestFiles;
exports.fetchPullRequestDiff = fetchPullRequestDiff;
exports.recoverOmittedPatches = recoverOmittedPatches;
exports.filterFiles = filterFiles;
exports.parseFiles = parseFiles;
exports.createReviewPrompt = createReviewPrompt;
exports.createParsedDiffText = createParsedDiffText;
exports.collectValidCommentLines = collectValidCommentLines;
exports.partitionCommentsByValidLines = partitionCommentsByValidLines;
exports.renderCommentsAsBodySection = renderCommentsAsBodySection;
exports.runReviewBotVercelAI = runReviewBotVercelAI;
const ai_1 = require("ai");
const provider_1 = require("./provider");
const errors_1 = require("./errors");
const omittedPatches_1 = require("./omittedPatches");
const rest_1 = require("@octokit/rest");
const minimatch_1 = require("minimatch");
const diff_1 = require("diff");
const zod_1 = require("zod");
// 学術論文レビュー用の関数をインポート
var createAcademicPrompt_1 = require("./createAcademicPrompt");
Object.defineProperty(exports, "createAcademicReviewPrompt", { enumerable: true, get: function () { return createAcademicPrompt_1.createAcademicReviewPrompt; } });
var generateAcademicReview_1 = require("./generateAcademicReview");
Object.defineProperty(exports, "generateAcademicReviewObject", { enumerable: true, get: function () { return generateAcademicReview_1.generateAcademicReviewObject; } });
Object.defineProperty(exports, "generateAcademicReviewText", { enumerable: true, get: function () { return generateAcademicReview_1.generateAcademicReviewText; } });
/**
 * Generic retry function with exponential backoff
 */
function withRetry(operation, options) {
    return __awaiter(this, void 0, void 0, function* () {
        const { maxAttempts, initialDelayMs, backoffFactor, retryableError, onRetry } = options;
        let lastError;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                return yield operation(attempt);
            }
            catch (error) {
                lastError = error;
                if (!retryableError(error)) {
                    throw error; // Not retryable, rethrow immediately
                }
                if (attempt >= maxAttempts) {
                    break; // Will throw the last error after the loop
                }
                const delayMs = initialDelayMs * Math.pow(backoffFactor, attempt - 1);
                if (onRetry) {
                    onRetry(attempt, error);
                }
                yield new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }
        throw lastError;
    });
}
/**
 * GitHub の PR 情報を取得
 */
function fetchPullRequest(octokit, owner, repo, pullNumber) {
    return __awaiter(this, void 0, void 0, function* () {
        const { data } = yield octokit.pulls.get({
            owner,
            repo,
            pull_number: pullNumber,
        });
        return data;
    });
}
/**
 * GitHub の PR のファイル情報を取得
 *
 * listFiles は 1 ページ 30 件が既定なので、ページングしないと 31 件目以降の
 * ファイルが黙ってレビュー対象から落ちる (#145)。
 */
function fetchPullRequestFiles(octokit, owner, repo, pullNumber) {
    return __awaiter(this, void 0, void 0, function* () {
        return yield octokit.paginate(octokit.pulls.listFiles, {
            owner,
            repo,
            pull_number: pullNumber,
            per_page: 100,
        });
    });
}
/**
 * PR 全体の unified diff を取得する。listFiles が `patch` を省いたファイルの
 * 差分を補うために使う (#145)。
 */
function fetchPullRequestDiff(octokit, owner, repo, pullNumber) {
    return __awaiter(this, void 0, void 0, function* () {
        const { data } = yield octokit.pulls.get({
            owner,
            repo,
            pull_number: pullNumber,
            mediaType: { format: "diff" },
        });
        // diff メディアタイプではレスポンス本体が文字列になる (型定義は JSON のまま)。
        // 文字列でなければ、この先で差分として読めず分かりにくく壊れるので、ここで止める。
        if (typeof data !== "string") {
            throw new Error(`Expected the pull request diff as text, got ${typeof data}`);
        }
        return data;
    });
}
/**
 * `patch` が省かれたファイルがあれば、PR 全体の diff から補う。取得に失敗した
 * 場合は元のまま返す (補えなかったファイルは parseFiles が印を付ける)。
 */
function recoverOmittedPatches(octokit, owner, repo, pullNumber, files) {
    return __awaiter(this, void 0, void 0, function* () {
        if (!files.some(omittedPatches_1.isPatchOmitted)) {
            return files;
        }
        try {
            const diff = yield fetchPullRequestDiff(octokit, owner, repo, pullNumber);
            return (0, omittedPatches_1.fillOmittedPatches)(files, diff);
        }
        catch (error) {
            // PR 全体が大きすぎると diff の取得自体が拒否される (406)。
            // Error 以外が throw されることもあるので、原因を落とさずに残す。
            const cause = error instanceof Error ? error.message : String(error);
            console.log(`Could not fetch the pull request diff: ${cause}`);
            return files;
        }
    });
}
/**
 * 除外パスリスト (excludePaths) に該当しないファイルだけをフィルタする
 */
function filterFiles(files, excludePaths) {
    return files.filter((file) => {
        return !excludePaths.some((pattern) => (0, minimatch_1.minimatch)(file.filename, pattern, { matchBase: true }));
    });
}
function parseFiles(files) {
    return files.map((file) => {
        if (!file.patch) {
            // 変更があるのに patch が無いファイルは、バイナリと区別して印を付ける。
            return Object.assign(Object.assign({}, file), { patch: [], patchOmitted: (0, omittedPatches_1.isPatchOmitted)(file) });
        }
        return Object.assign(Object.assign({}, file), { patch: (0, diff_1.parsePatch)(file.patch) });
    });
}
/**
 * AI に投げるプロンプトを生成する
 */
function createReviewPrompt({ prTitle, prBody, diffText, language, repoName, }) {
    return `
You are an experienced professor in the School of Science and Engineering.
Please review the code changes in the following Pull Request and point out potential problems or areas for improvement only if they are significant.
Important rules about the diff format:
- Lines that begin with "-" are lines that have been **removed** in this Pull Request.
- Lines that begin with "+" are lines that have been **added** in this Pull Request.
- Lines that begin with a space " " are context lines, which have not changed.

Review guidelines:
- Ignore changes that only involve whitespace, indentation, or formatting that do not affect the code's behavior.
- Do not add any review comments for trivial or non-impactful changes (e.g., variable-name changes that do not affect logic).
- For suggestions, assign a priority. Only the following labels are allowed: HIGH, MEDIUM, LOW, or POSITIVE.
- Use type=POSITIVE only for changes that bring a clear, significant improvement to readability, performance, or maintainability. If a change is merely “not a problem,” do not comment on it.
- Your review must be written in ${language}.


Pull Request Title: ${prTitle}
Pull Request Body: ${prBody}

Diffs:
${diffText}
`;
}
/** 実際に GitHub に投稿する関数 */
const realPostReviewComment = (params) => __awaiter(void 0, void 0, void 0, function* () {
    const { octokit, owner, repo, pullNumber, reviewCommentContent } = params;
    yield octokit.pulls.createReview(Object.assign({ owner,
        repo, pull_number: pullNumber, event: "COMMENT" }, reviewCommentContent));
});
exports.realPostReviewComment = realPostReviewComment;
/** dryRun用の疑似投稿関数 */
const dryRunPostReviewComment = (params) => __awaiter(void 0, void 0, void 0, function* () {
    console.log("--- DryRun Mode ---");
    console.log(`Would post review to ${params.owner}/${params.repo}#${params.pullNumber}`);
    console.log("Review Comment:");
    console.log(params.reviewCommentContent);
});
exports.dryRunPostReviewComment = dryRunPostReviewComment;
/**
 * Hunk を行番号付きの文字列にフォーマットする
 */
function formatHunkWithLineNumbers(hunk) {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    // @@ -oldStart,oldLines +newStart,newLines @@ のヘッダー
    const hunkHeader = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
    // 各行に対して行番号を付与
    const formattedLines = hunk.lines.map((line) => {
        let lineNumbers = "";
        switch (line[0]) {
            case "-":
                // 削除行の場合: oldLine のみインクリメント
                lineNumbers = `${oldLine.toString().padStart(4, " ")}      `;
                oldLine++;
                break;
            case "+":
                // 追加行の場合: newLine のみインクリメント
                lineNumbers = `     ${newLine.toString().padStart(4, " ")}`;
                newLine++;
                break;
            case " ":
                // コンテキスト行の場合: oldLine/newLine 両方をインクリメント
                lineNumbers = `${oldLine.toString().padStart(4, " ")} ${newLine
                    .toString()
                    .padStart(4, " ")}`;
                oldLine++;
                newLine++;
                break;
            default:
                // メタ行 (e.g. "\ No newline at end of file")。
                // 実在の行ではないのでカウンタは進めない。
                // AI が誤って line 番号を取らないよう数字は出さず空白で埋める。
                // collectValidCommentLines も同じ前提で new 側カウンタを
                // 進めないため、両者の行番号観が一致する。
                // 幅 9 はガター = old 4 桁 + 空白 1 + new 4 桁 に合わせる。
                lineNumbers = "         ";
                break;
        }
        return `${lineNumbers} | ${line}`;
    });
    return [hunkHeader, ...formattedLines].join("\n");
}
/**
 * ParsedDiff を使って読みやすい形に差分を整形する
 */
function createReadableDiffForFile(file) {
    const { filename, patch } = file;
    // "patch" is ParsedDiff[], so we can iterate through each diff
    const diffTexts = patch.map((diff, diffIndex) => {
        const headerInfo = [
            diff.index ? `Index: ${diff.index}` : "",
            diff.oldFileName ? `Old file: ${diff.oldFileName}` : "",
            diff.newFileName ? `New file: ${diff.newFileName}` : "",
        ]
            .filter(Boolean)
            .join("\n");
        // Format each hunk with line numbers
        const hunksText = diff.hunks
            .map((hunk) => formatHunkWithLineNumbers(hunk))
            .join("\n\n");
        return [
            `Diff #${diffIndex + 1} for ${filename}`,
            headerInfo,
            hunksText,
        ]
            .filter(Boolean)
            .join("\n") + "\n";
    });
    return diffTexts.join("\n");
}
/**
 * 差分を取得できなかったファイルについて、見出しの下に置く注記。何も書かないと
 * AI は「差分が空」と受け取り、著者に再提出を求めてしまう (#145)。
 */
const OMITTED_PATCH_NOTE = "[This file was changed, but its diff is too large to retrieve and is NOT included here. " +
    "Do not review this file, do not guess at its content, and do not ask the author to resubmit it. " +
    "The author is told separately that it was not reviewed.]\n";
/**
 * ParsedPullRequestFile[] をまとめて差分テキスト(diffText)に変換する
 */
function createParsedDiffText(parsedFiles) {
    return parsedFiles
        .map((file) => {
        const body = file.patchOmitted
            ? OMITTED_PATCH_NOTE
            : createReadableDiffForFile(file);
        return `---\nFile: ${file.filename}\n${body}`;
    })
        .join("\n");
}
/**
 * Build, per file path, the set of new-file line numbers that can anchor an
 * inline review comment — i.e. the lines present in the diff on the RIGHT side:
 * added ("+") and context (" ") lines. Removed ("-") lines exist only on the
 * old side and cannot anchor a RIGHT-side comment, and the "\ No newline at end
 * of file" marker is not a real line.
 *
 * GitHub's review API rejects the WHOLE review (422 "line ... could not be
 * resolved") if any single comment targets a line outside these, so callers use
 * this to drop out-of-diff comments before posting.
 */
function collectValidCommentLines(parsedFiles) {
    const map = new Map();
    for (const file of parsedFiles) {
        const lines = new Set();
        for (const diff of file.patch) {
            for (const hunk of diff.hunks) {
                let newLine = hunk.newStart;
                for (const line of hunk.lines) {
                    switch (line[0]) {
                        case "-":
                            // old side only; does not advance the new-file line
                            break;
                        case "\\":
                            // "\ No newline at end of file" — not a real line
                            break;
                        case "+":
                            lines.add(newLine);
                            newLine++;
                            break;
                        default:
                            // context line: commentable and advances new-file line
                            lines.add(newLine);
                            newLine++;
                            break;
                    }
                }
            }
        }
        map.set(file.filename, lines);
    }
    return map;
}
/**
 * Partition inline comments into those that target a line within the diff
 * (`valid`) and those that do not (`invalid`), using the set built by
 * {@link collectValidCommentLines}. A comment whose file is absent from the map,
 * or whose line is undefined, is treated as invalid.
 */
function partitionCommentsByValidLines(comments, validLines) {
    const valid = [];
    const invalid = [];
    for (const comment of comments) {
        const set = validLines.get(comment.path);
        if (comment.line != null && (set === null || set === void 0 ? void 0 : set.has(comment.line))) {
            valid.push(comment);
        }
        else {
            invalid.push(comment);
        }
    }
    return { valid, invalid };
}
/** Heading for the folded-comments section, localized to the review language. */
function foldedCommentsHeading(language) {
    if (/japanese|日本語/i.test(language)) {
        return "diff 範囲外のため inline で投稿できなかったコメント:";
    }
    return "Comments outside the diff (could not be posted inline):";
}
/**
 * Render inline comments as a Markdown list so they can be folded into the
 * review body when they cannot be posted inline (out-of-diff, or a failed
 * inline post). Keeps the feedback visible instead of silently dropping it.
 * The heading follows the review `language` (Japanese or English fallback).
 */
function renderCommentsAsBodySection(comments, language = "English") {
    if (!comments.length)
        return "";
    const items = comments
        .map((c) => { var _a; return `- \`${c.path}:${(_a = c.line) !== null && _a !== void 0 ? _a : "?"}\` — ${c.body}`; })
        .join("\n");
    return `\n\n---\n\n**${foldedCommentsHeading(language)}**\n${items}`;
}
const generateReviewCommentText = (params) => __awaiter(void 0, void 0, void 0, function* () {
    const { modelCode, userPrompt } = params;
    const { text } = yield (0, ai_1.generateText)({
        model: (0, provider_1.getModel)(modelCode),
        prompt: userPrompt,
    });
    return { body: text };
});
exports.generateReviewCommentText = generateReviewCommentText;
const generateReviewCommentObject = (params) => __awaiter(void 0, void 0, void 0, function* () {
    const { modelCode, userPrompt } = params;
    // read testPrompt from a file named "testPrompt.txt` in the same directory
    // this file is comes from: https://github.com/Nasubikun/ai-reviewer/issues/1
    // const testPromptPath = path.join(process.cwd(), 'src', 'utils', 'testPrompt.txt');
    // const testPromptText = await fs.readFile(testPromptPath, 'utf-8');
    const commentSchema = zod_1.z.object({
        path: zod_1.z
            .string()
            .describe("Specifies the relative path to the file where the review comment should be posted. " +
            "For example, 'src/index.js'. This path must match the file path in the Pull Request."),
        body: zod_1.z
            .string()
            .describe("The content of the comment that will be displayed on the specified line of the Pull Request. " +
            "This message should clearly explain the suggestion or feedback related to that line."),
        line: zod_1.z
            .number()
            .positive()
            .describe("The 1-based line number where the comment is placed. " +
            "This corresponds to the modified (new) line in the diff or the final file."),
        priority: zod_1.z
            .enum(["HIGH", "MEDIUM", "LOW", "POSITIVE"])
            .describe("The priority of this fix. For suggestions, set its priority as like 'HIGH', 'MEDIUM', or 'LOW'. For positive comments, it should be 'POSITIVE'."),
    });
    const reviewSchema = zod_1.z.object({
        body: zod_1.z
            .string()
            .describe("Represents the overall body text of the review, providing a summary or context for the accompanying line-level comments."),
        comments: zod_1.z.array(commentSchema),
    });
    try {
        // Use the retry mechanism for handling NoObjectGeneratedError
        const { object } = yield withRetry((...args_1) => __awaiter(void 0, [...args_1], void 0, function* (attempt = 1) {
            return yield (0, ai_1.generateObject)(Object.assign({ schema: reviewSchema, model: (0, provider_1.getModel)(modelCode), prompt: userPrompt }, ((0, provider_1.supportsTemperature)(modelCode)
                ? { temperature: attempt === 1 ? 0 : 0.5 }
                : {})));
        }), {
            maxAttempts: 3,
            initialDelayMs: 2000,
            backoffFactor: 1.5,
            retryableError: (error) => {
                return error instanceof ai_1.NoObjectGeneratedError;
            },
            onRetry: (attempt, error) => {
                console.log(`Retry attempt ${attempt} after error: ${error.message}`);
            }
        });
        const iconMap = {
            "HIGH": ":rotating_light:",
            "MEDIUM": ":warning:",
            "LOW": ":information_source:",
            "POSITIVE": ":sparkles:"
        };
        const priorityOrder = {
            "HIGH": 0,
            "MEDIUM": 1,
            "LOW": 2,
            "POSITIVE": 999
        };
        return {
            body: object.body,
            comments: object.comments
                .sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority])
                .map((comment) => {
                return Object.assign(Object.assign({}, comment), { body: `${iconMap[comment.priority]} [${comment.priority}] ${comment.body}`, priority: undefined });
            }),
        };
    }
    catch (error) {
        // Refused credentials fail the text call the same way; stop here (#138).
        if ((0, errors_1.isAuthenticationError)(error))
            throw error;
        // If object generation fails after all retries, fall back to text generation
        console.log("Failed to generate structured review after all retries. Falling back to text generation.");
        return yield (0, exports.generateReviewCommentText)(params);
    }
});
exports.generateReviewCommentObject = generateReviewCommentObject;
function runReviewBotVercelAI(_a) {
    return __awaiter(this, arguments, void 0, function* ({ githubToken, owner, repo, pullNumber, excludePaths, language, modelCode, generateReviewCommentFn, postReviewCommentFn, createPromptFn = createReviewPrompt, }) {
        var _b, _c, _d, _e, _f;
        try {
            const octokit = new rest_1.Octokit({ auth: githubToken });
            // 1. PRデータの取得
            const prData = yield fetchPullRequest(octokit, owner, repo, pullNumber);
            // 2. ファイル一覧の取得
            const filesData = yield fetchPullRequestFiles(octokit, owner, repo, pullNumber);
            // 3. 除外パスのフィルタリング
            const filteredFiles = filterFiles(filesData, excludePaths);
            // 3.5 GitHub が patch を省いたファイルの差分を補う (#145)
            const completedFiles = yield recoverOmittedPatches(octokit, owner, repo, pullNumber, filteredFiles);
            // 4. ParsedPatch化
            const parsedFilesData = parseFiles(completedFiles);
            // 補えなかったファイルは黙って落とさず、ログとレビュー本文の両方に出す。
            const omittedFilenames = parsedFilesData
                .filter((file) => file.patchOmitted)
                .map((file) => file.filename);
            for (const filename of omittedFilenames) {
                console.log(`::warning::The diff for ${filename} could not be retrieved; it was not reviewed.`);
            }
            // 5. 差分テキストの生成
            const diffText = createParsedDiffText(parsedFilesData);
            // 6. プロンプトの生成
            const userPrompt = createPromptFn({
                prTitle: prData.title,
                prBody: prData.body,
                diffText,
                language,
                repoName: `${owner}/${repo}`,
            });
            console.log("--- Prompt ---");
            console.log(userPrompt);
            // 7. AI にレビュー文を生成してもらう (with improved error handling)
            let reviewCommentContent;
            try {
                reviewCommentContent = yield generateReviewCommentFn({ modelCode, userPrompt });
            }
            catch (error) {
                // index.ts reports refused credentials in one line; the stack adds nothing.
                if (!(0, errors_1.isAuthenticationError)(error)) {
                    console.error("Failed to generate review comment after retries:", error);
                }
                throw error; // Re-throw to be caught by the outer try-catch
            }
            if (omittedFilenames.length) {
                reviewCommentContent = Object.assign(Object.assign({}, reviewCommentContent), { body: ((_b = reviewCommentContent.body) !== null && _b !== void 0 ? _b : "") +
                        (0, omittedPatches_1.renderOmittedFilesNotice)(omittedFilenames, language) });
            }
            console.log("--- Review ---");
            console.log(reviewCommentContent);
            // 7.5 Filter inline comments to lines that are within the diff. GitHub's
            // review API rejects the WHOLE review (422) if any comment targets a line
            // outside the diff hunks, so drop those and fold them into the body so the
            // feedback is preserved instead of silently lost.
            if ((_c = reviewCommentContent.comments) === null || _c === void 0 ? void 0 : _c.length) {
                const validLines = collectValidCommentLines(parsedFilesData);
                const { valid, invalid } = partitionCommentsByValidLines(reviewCommentContent.comments, validLines);
                if (invalid.length) {
                    console.log(`Dropping ${invalid.length} inline comment(s) outside the diff; folding into the review body.`);
                    reviewCommentContent = {
                        body: ((_d = reviewCommentContent.body) !== null && _d !== void 0 ? _d : "") + renderCommentsAsBodySection(invalid, language),
                        comments: valid,
                    };
                }
            }
            // 8. GitHub にレビュー文を投稿。万一インライン投稿が拒否されても（フィルタ
            // が取りこぼした端ケース等）、コメントを body に畳んで要約のみで再投稿し、
            // 「レビューは走ったが投稿ゼロ」の無言失敗を避ける。
            try {
                yield postReviewCommentFn({
                    octokit,
                    owner,
                    repo,
                    pullNumber,
                    reviewCommentContent,
                });
            }
            catch (postError) {
                console.error("Inline review post failed; retrying as a body-only summary comment.", postError);
                const foldedBody = ((_e = reviewCommentContent.body) !== null && _e !== void 0 ? _e : "") +
                    renderCommentsAsBodySection((_f = reviewCommentContent.comments) !== null && _f !== void 0 ? _f : [], language);
                yield postReviewCommentFn({
                    octokit,
                    owner,
                    repo,
                    pullNumber,
                    reviewCommentContent: { body: foldedBody, comments: [] },
                });
            }
        }
        catch (error) {
            if (!(0, errors_1.isAuthenticationError)(error)) {
                console.error("Error in runReviewBotVercelAI:", error);
            }
            throw error;
        }
    });
}
