"use strict";
/**
 * Recovering the diff of a file whose `patch` GitHub left out (#145).
 *
 * `pulls.listFiles` omits `patch` when one file's diff is large. The file is
 * still listed, with its change counts, so it looks like a binary file to code
 * that only checks for a missing patch. For a thesis that file is the paper.
 *
 * The same pull request fetched with the diff media type does carry it, so the
 * missing part is taken from there.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.isPatchOmitted = isPatchOmitted;
exports.unquoteGitPath = unquoteGitPath;
exports.extractPatchesFromDiff = extractPatchesFromDiff;
exports.fillOmittedPatches = fillOmittedPatches;
exports.renderOmittedFilesNotice = renderOmittedFilesNotice;
/**
 * True when the file was changed but arrived without a patch. A binary file or
 * a pure rename also has no patch, but reports no changed lines.
 */
function isPatchOmitted(file) {
    return !file.patch && file.changes > 0;
}
/**
 * Decode a path as git writes it in a diff header. A path with non-ASCII or
 * special characters is wrapped in double quotes, with C-style escapes and the
 * UTF-8 bytes in octal. Any other path is returned as it is.
 */
function unquoteGitPath(raw) {
    if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) {
        return raw;
    }
    const simple = {
        a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92,
    };
    const inner = raw.slice(1, -1);
    const bytes = [];
    for (let i = 0; i < inner.length; i++) {
        if (inner[i] !== "\\") {
            bytes.push(...Buffer.from(inner[i], "utf8"));
            continue;
        }
        const octal = /^[0-3][0-7]{2}/.exec(inner.slice(i + 1));
        if (octal) {
            bytes.push(parseInt(octal[0], 8));
            i += 3;
        }
        else if (inner[i + 1] in simple) {
            bytes.push(simple[inner[i + 1]]);
            i += 1;
        }
        else {
            // An escape git does not produce. Keep the backslash and let the
            // loop read the next character as itself, so the path survives
            // unchanged; advancing i here would swallow that character.
            bytes.push(92);
        }
    }
    return Buffer.from(bytes).toString("utf8");
}
/** The path named by a `--- ` or `+++ ` header line, or null for /dev/null. */
function pathFromHeader(line) {
    // git appends a tab to a path that contains a space.
    const path = unquoteGitPath(line.slice(4).replace(/\t$/, ""));
    if (path === "/dev/null")
        return null;
    return path.replace(/^[ab]\//, "");
}
/**
 * Split a pull request's unified diff into one patch per file, keyed by the
 * path `listFiles` reports (the new path; the old one for a deleted file).
 * Each value starts at the first `@@` hunk, like the `patch` field does.
 * Files without hunks (binary, pure rename, mode change) have no entry.
 */
function extractPatchesFromDiff(diff) {
    const patches = new Map();
    let oldPath = null;
    let newPath = null;
    let hunkLines = null;
    const flush = () => {
        const path = newPath !== null && newPath !== void 0 ? newPath : oldPath;
        if (path && hunkLines) {
            patches.set(path, hunkLines.join("\n").replace(/\n+$/, ""));
        }
        oldPath = newPath = hunkLines = null;
    };
    for (const line of diff.split("\n")) {
        // Lines inside a hunk start with " ", "+", "-" or "\", so this can only
        // be the header of the next file.
        if (line.startsWith("diff --git ")) {
            flush();
        }
        else if (hunkLines) {
            hunkLines.push(line);
        }
        else if (line.startsWith("@@")) {
            hunkLines = [line];
        }
        else if (line.startsWith("--- ")) {
            oldPath = pathFromHeader(line);
        }
        else if (line.startsWith("+++ ")) {
            newPath = pathFromHeader(line);
        }
    }
    flush();
    return patches;
}
/**
 * Give each file that came without a patch the one found in `diff`. A file
 * the diff does not cover is returned unchanged, so {@link isPatchOmitted}
 * still reports it.
 */
function fillOmittedPatches(files, diff) {
    const patches = extractPatchesFromDiff(diff);
    return files.map((file) => {
        const patch = isPatchOmitted(file) ? patches.get(file.filename) : undefined;
        return patch ? Object.assign(Object.assign({}, file), { patch }) : file;
    });
}
/**
 * A note for the review body listing the files that were not reviewed because
 * their diff could not be read. Without it the reader cannot tell a file the
 * reviewer had nothing to say about from one it never saw.
 */
function renderOmittedFilesNotice(filenames, language = "English") {
    if (!filenames.length)
        return "";
    const list = filenames.map((name) => `- \`${name}\``).join("\n");
    if (/japanese|日本語/i.test(language)) {
        return ("\n\n---\n\n" +
            "**:warning: 差分を取得できなかったため、次のファイルはレビューできていません。**\n" +
            `${list}\n\n` +
            "変更量が大きく、GitHub から差分を受け取れませんでした。提出内容の問題ではないので、再提出は不要です。");
    }
    return ("\n\n---\n\n" +
        "**:warning: These files were not reviewed, because their diff could not be retrieved.**\n" +
        `${list}\n\n` +
        "The change is too large for GitHub to return. Nothing is wrong with the submission, and there is no need to resubmit.");
}
