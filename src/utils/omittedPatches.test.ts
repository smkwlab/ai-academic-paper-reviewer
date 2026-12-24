import { describe, it, expect } from "vitest";
import {
    extractPatchesFromDiff,
    fillOmittedPatches,
    isPatchOmitted,
    renderOmittedFilesNotice,
    unquoteGitPath,
} from "./omittedPatches";

// What `Accept: application/vnd.github.diff` returns for a PR: one section per
// file, each with a git header that the `patch` field of listFiles does not carry.
const DIFF = [
    "diff --git a/.textlintrc b/.textlintrc",
    "index 146a5fc..c53fbed 100644",
    "--- a/.textlintrc",
    "+++ b/.textlintrc",
    "@@ -1,2 +1,3 @@",
    " keep",
    "+added",
    " keep2",
    "diff --git a/img/figure.png b/img/figure.png",
    "index 302691a..8cd559d 100644",
    "Binary files a/img/figure.png and b/img/figure.png differ",
    "diff --git a/thesis.tex b/thesis.tex",
    "index d43d460..c94a553 100644",
    "--- a/thesis.tex",
    "+++ b/thesis.tex",
    "@@ -77,3 +77,3 @@ \\section{研究目的}",
    " 前の行",
    "-古い段落",
    "+新しい段落",
    "@@ -200,2 +200,3 @@",
    " context",
    "+--- a/looks-like-a-header",
    "+diff --git inside an added line",
    "",
].join("\n");

describe("extractPatchesFromDiff", () => {
    it("returns each text file's hunks without the git header", () => {
        const patches = extractPatchesFromDiff(DIFF);
        expect(patches.get(".textlintrc")).toBe(
            ["@@ -1,2 +1,3 @@", " keep", "+added", " keep2"].join("\n")
        );
    });

    it("keeps every hunk of a file, including lines that resemble headers", () => {
        const patch = extractPatchesFromDiff(DIFF).get("thesis.tex")!;
        expect(patch.startsWith("@@ -77,3 +77,3 @@ \\section{研究目的}")).toBe(true);
        expect(patch).toContain("@@ -200,2 +200,3 @@");
        expect(patch).toContain("+--- a/looks-like-a-header");
        expect(patch.endsWith("+diff --git inside an added line")).toBe(true);
    });

    it("has no entry for a binary file", () => {
        expect(extractPatchesFromDiff(DIFF).has("img/figure.png")).toBe(false);
    });

    it("names a deleted file by its old path and a renamed file by its new path", () => {
        const diff = [
            "diff --git a/gone.tex b/gone.tex",
            "deleted file mode 100644",
            "--- a/gone.tex",
            "+++ /dev/null",
            "@@ -1 +0,0 @@",
            "-bye",
            "diff --git a/old.tex b/new.tex",
            "similarity index 90%",
            "rename from old.tex",
            "rename to new.tex",
            "--- a/old.tex",
            "+++ b/new.tex",
            "@@ -1 +1 @@",
            "-a",
            "+b",
        ].join("\n");
        const patches = extractPatchesFromDiff(diff);
        expect(patches.get("gone.tex")).toBe("@@ -1 +0,0 @@\n-bye");
        expect(patches.get("new.tex")).toBe("@@ -1 +1 @@\n-a\n+b");
        expect(patches.has("old.tex")).toBe(false);
    });

    it("decodes a path git quoted because it is not ASCII", () => {
        // git writes 論文.tex as octal-escaped UTF-8 bytes inside double quotes.
        const diff = [
            'diff --git "a/\\350\\253\\226\\346\\226\\207.tex" "b/\\350\\253\\226\\346\\226\\207.tex"',
            '--- "a/\\350\\253\\226\\346\\226\\207.tex"',
            '+++ "b/\\350\\253\\226\\346\\226\\207.tex"',
            "@@ -1 +1 @@",
            "-a",
            "+b",
        ].join("\n");
        expect(extractPatchesFromDiff(diff).get("論文.tex")).toBe("@@ -1 +1 @@\n-a\n+b");
    });

    it("drops the tab git appends to a path that contains a space", () => {
        const diff = [
            "diff --git a/my thesis.tex b/my thesis.tex",
            "--- a/my thesis.tex\t",
            "+++ b/my thesis.tex\t",
            "@@ -1 +1 @@",
            "-a",
            "+b",
        ].join("\n");
        expect(extractPatchesFromDiff(diff).has("my thesis.tex")).toBe(true);
    });
});

describe("unquoteGitPath", () => {
    it("leaves an unquoted path alone", () => {
        expect(unquoteGitPath("b/thesis.tex")).toBe("b/thesis.tex");
    });

    it("decodes escapes and octal bytes", () => {
        expect(unquoteGitPath('"b/a\\"b\\\\c\\tz"')).toBe('b/a"b\\c\tz');
        expect(unquoteGitPath('"b/\\350\\253\\226.tex"')).toBe("b/論.tex");
    });

    it("keeps an escape it does not know, backslash and all", () => {
        expect(unquoteGitPath('"b/a\\qz.tex"')).toBe("b/a\\qz.tex");
    });
});

describe("isPatchOmitted", () => {
    it("is true only for a changed file that came without a patch", () => {
        expect(isPatchOmitted({ filename: "thesis.tex", changes: 368 })).toBe(true);
        // A binary file or a pure rename has no patch because there is none to show.
        expect(isPatchOmitted({ filename: "figure.png", changes: 0 })).toBe(false);
        expect(isPatchOmitted({ filename: "a.tex", changes: 2, patch: "@@ -1 +1 @@" })).toBe(false);
    });
});

describe("fillOmittedPatches", () => {
    const files = [
        { filename: ".textlintrc", changes: 1, patch: "@@ original @@" },
        { filename: "img/figure.png", changes: 0 },
        { filename: "thesis.tex", changes: 4 },
        { filename: "appendix.tex", changes: 9 },
    ];

    it("fills a missing patch from the diff and leaves the others as they were", () => {
        const filled = fillOmittedPatches(files, DIFF);
        expect(filled[0].patch).toBe("@@ original @@");
        expect(filled[1].patch).toBeUndefined();
        expect(filled[2].patch).toContain("+新しい段落");
        // Not in the diff: stays missing, so the caller can report it.
        expect(filled[3].patch).toBeUndefined();
        expect(filled.filter(isPatchOmitted).map((f) => f.filename)).toEqual(["appendix.tex"]);
    });

    it("does not modify its input", () => {
        fillOmittedPatches(files, DIFF);
        expect(files[2]).toEqual({ filename: "thesis.tex", changes: 4 });
    });
});

describe("renderOmittedFilesNotice", () => {
    it("is empty when nothing was left out", () => {
        expect(renderOmittedFilesNotice([], "Japanese")).toBe("");
    });

    it("names the files in the review language", () => {
        const ja = renderOmittedFilesNotice(["thesis.tex"], "Japanese");
        expect(ja).toContain("`thesis.tex`");
        expect(ja).toContain("差分を取得できなかった");
        const en = renderOmittedFilesNotice(["thesis.tex", "b.tex"], "English");
        expect(en).toContain("`thesis.tex`");
        expect(en).toContain("`b.tex`");
        expect(en).toContain("could not be retrieved");
    });
});
