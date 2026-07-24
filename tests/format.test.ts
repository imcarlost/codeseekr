import { test } from "node:test";
import assert from "node:assert/strict";
import type { SearchResult } from "../src/index.js";
import { formatResults, fence, preview } from "../src/format.js";

// --- format.ts -------------------------------------------------------------

test("formatResults: empty results", () => {
  assert.equal(formatResults("jwt", []), 'No results for "jwt".');
});

test("formatResults: renders path, line range, symbol, id, and a fenced body", () => {
  const hit: SearchResult = {
    id: 99,
    repoName: "api",
    relPath: "src/auth.ts",
    startLine: 10,
    endLine: 20,
    symbol: "verifyJwt",
    language: "typescript",
    kind: "function",
    score: 0.4242,
    content: "const ok = true;",
  } as SearchResult;

  const out = formatResults("jwt", [hit]);
  assert.match(out, /1\. api\/src\/auth\.ts:10-20 — verifyJwt \[typescript function\] \(score 0\.4242, id 99\)/);
  // The top hits (within fullCount) carry their full source body.
  assert.match(out, /```typescript\nconst ok = true;\n```/);
});

test("formatResults: previews hits beyond fullCount with an elision marker", () => {
  const mk = (id: number): SearchResult =>
    ({
      id,
      repoName: "api",
      relPath: `src/f${id}.ts`,
      startLine: 1,
      endLine: 6,
      language: "typescript",
      kind: "block",
      score: 0.1,
      content: "a\nb\nc\nd\ne\nf",
    }) as SearchResult;

  const out = formatResults("q", [mk(1), mk(2), mk(3)], { fullCount: 1, snippetLines: 2 });
  // First hit full; later hits truncated to snippetLines with an expand hint.
  assert.match(out, /```typescript\na\nb\nc\nd\ne\nf\n```/);
  assert.match(out, /… \+4 more lines \(use --full to expand\)/);
});

test("fence: wraps content in a language-tagged code fence", () => {
  assert.equal(fence("x", "py"), "```py\nx\n```");
});

// --- preview ---------------------------------------------------------------

test("preview: returns content unchanged when it fits within n lines", () => {
  assert.equal(preview("a\nb", 4), "a\nb");
});

test("preview: truncates and adds elision marker", () => {
  const r = preview("a\nb\nc\nd\ne", 3);
  assert.equal(r, "a\nb\nc\n… +2 more lines (use --full to expand)");
});
