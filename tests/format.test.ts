import { test } from "node:test";
import assert from "node:assert/strict";
import type { SearchResult } from "../src/index.js";
import { formatResults, fence, toJsonResult, preview } from "../src/format.js";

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

// --- toJsonResult / preview ------------------------------------------------

const hitFull: SearchResult = {
  id: 1,
  repoId: 42,
  repoName: "myrepo",
  relPath: "src/auth.ts",
  absPath: "/abs/src/auth.ts",
  startLine: 1,
  endLine: 6,
  symbol: "verifyJwt",
  language: "typescript",
  kind: "function_declaration",
  score: 0.9,
  denseRank: 1,
  bm25Rank: 2,
  content: "a\nb\nc\nd\ne\nf",
} as SearchResult;

test("toJsonResult: drops internal fields (id, repoId, repoName, score, denseRank, bm25Rank)", () => {
  const r = toJsonResult(hitFull);
  assert.ok(!("id" in r), "should not include id");
  assert.ok(!("repoId" in r), "should not include repoId");
  assert.ok(!("repoName" in r), "should not include repoName");
  assert.ok(!("score" in r), "should not include score");
  assert.ok(!("denseRank" in r), "should not include denseRank");
  assert.ok(!("bm25Rank" in r), "should not include bm25Rank");
});

test("toJsonResult: retains agent-facing fields", () => {
  const r = toJsonResult(hitFull, { full: true });
  assert.equal(r.relPath, "src/auth.ts");
  assert.equal(r.absPath, "/abs/src/auth.ts");
  assert.equal(r.startLine, 1);
  assert.equal(r.endLine, 6);
  assert.equal(r.symbol, "verifyJwt");
  assert.equal(r.kind, "function_declaration");
  assert.equal(r.language, "typescript");
  assert.equal(r.content, "a\nb\nc\nd\ne\nf");
});

test("toJsonResult: snippets by default (first 4 lines + elision)", () => {
  const r = toJsonResult(hitFull);
  assert.match(r.content, /… \+2 more lines/);
  assert.ok(r.content.startsWith("a\nb\nc\nd"));
});

test("toJsonResult: full content when opts.full=true", () => {
  const r = toJsonResult(hitFull, { full: true });
  assert.equal(r.content, "a\nb\nc\nd\ne\nf");
});

test("toJsonResult: omits symbol key when undefined", () => {
  const noSym = { ...hitFull, symbol: undefined };
  const r = toJsonResult(noSym as SearchResult);
  assert.ok(!("symbol" in r), "symbol key should be absent when undefined");
});

test("preview: returns content unchanged when it fits within n lines", () => {
  assert.equal(preview("a\nb", 4), "a\nb");
});

test("preview: truncates and adds elision marker", () => {
  const r = preview("a\nb\nc\nd\ne", 3);
  assert.equal(r, "a\nb\nc\n… +2 more lines (use --full to expand)");
});
