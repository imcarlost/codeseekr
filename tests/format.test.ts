import { test } from "node:test";
import assert from "node:assert/strict";
import type { SearchResult, FusedResult } from "../src/index.js";
import { formatResults, formatFused, fence, preview } from "../src/format.js";
import { OUTPUT_CONTRACT, OUTLINE_CONTRACT, SUBGRAPH_CONTRACT } from "../src/search/fused.js";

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

// --- formatFused: the agent output contract --------------------------------

/**
 * Minimal subgraph fixture: one seed that carries source and one traversed
 * symbol that does not. The mixed shape is the default now, so it is what the
 * contract assertions have to be written against.
 */
function fusedFixture(opts: { sourced?: boolean; traversed?: boolean } = {}): FusedResult {
  const sourced = opts.sourced ?? true;
  const blocks: FusedResult["files"][number]["blocks"] = [
    {
      symbol: "AuthService.verifyJwt",
      kind: "method_definition",
      language: "typescript",
      startLine: 10,
      endLine: 12,
      ...(sourced ? { body: "async verifyJwt() {\n  return true;\n}" } : {}),
      score: 0.5,
      hop: 0,
      reachedBy: 1,
      via: [],
      callers: [],
      coverage: { covered: false, tests: [] },
      callees: [],
      definitions: [],
    },
  ];
  if (opts.traversed) {
    blocks.push({
      symbol: "AuthService.decodeClaims",
      kind: "method_definition",
      language: "typescript",
      startLine: 20,
      endLine: 24,
      score: 0.2,
      hop: 1,
      reachedBy: 2,
      via: [
        {
          from: "AuthService.verifyJwt",
          fromRelPath: "src/auth.ts",
          direction: "called-by",
          line: 11,
        },
      ],
      callers: [],
      coverage: { covered: false, tests: [] },
      callees: [],
      definitions: [],
    });
  }
  const anySourced = blocks.some((b) => b.body !== undefined);
  const allSourced = blocks.every((b) => b.body !== undefined);
  return {
    query: "jwt",
    contract: !anySourced ? OUTLINE_CONTRACT : allSourced ? OUTPUT_CONTRACT : SUBGRAPH_CONTRACT,
    outline: !anySourced,
    depth: opts.traversed ? 2 : 0,
    seeds: 1,
    files: [{ repo: "api", relPath: "src/auth.ts", absPath: "/tmp/api/src/auth.ts", blocks }],
  } as FusedResult;
}

test("formatFused: every block header carries a whole repo/path:line anchor", () => {
  // The anchor is the citable unit. A bare `lines 10-12` forces the reader to
  // compose the path from the file header, which is the step that gets skipped.
  for (const sourced of [true, false]) {
    const out = formatFused(fusedFixture({ sourced }), { color: false });
    assert.match(out, /api\/src\/auth\.ts:10 · typescript method_definition · lines 10-12 \(3 lines\)/);
  }
});

test("formatFused: a sourceless block emits no fence and marks itself [outline]", () => {
  const outline = formatFused(fusedFixture({ sourced: false }), { color: false });
  assert.match(outline, /^Outline only/);
  assert.doesNotMatch(outline, /```/, "outline must not emit a code fence");
  assert.doesNotMatch(outline, /verifyJwt\(\) \{/, "outline must not leak the body");
  assert.match(outline, /· \[outline\] · match$/m);
  assert.match(outline, /0\/1 with source/);
});

test("formatFused: an all-source bundle keeps the treat-as-Read contract", () => {
  const full = formatFused(fusedFixture({ sourced: true }), { color: false });
  assert.match(full, /^Each block below is verbatim/);
  assert.match(full, /```typescript/);
  assert.match(full, /10 │ async verifyJwt\(\) \{/, "full keeps the line-number gutter");
  assert.match(full, /· source · match$/m);
  assert.match(full, /1\/1 with source/);
});

test("formatFused: a mixed bundle labels each block and never claims all are source", () => {
  // The failure this guards is an agent describing a symbol it was only given
  // an anchor for, because a blanket contract line told it every block was a
  // completed Read. In a mixed bundle only the per-block marker can be trusted.
  const out = formatFused(fusedFixture({ sourced: true, traversed: true }), { color: false });
  assert.match(out, /^Assembled call subgraph/);
  assert.doesNotMatch(out, /^Each block below is verbatim/);
  assert.match(out, /verifyJwt[\s\S]*· source · match/, "the seed carries source");
  assert.match(out, /decodeClaims[\s\S]*· \[outline\] · hop 1 ×2/, "the traversed symbol does not");
  assert.match(out, /1\/2 with source/);
});

test("formatFused: a traversed block states the edge that pulled it in", () => {
  // Without provenance a subgraph reads as an unexplained pile of symbols.
  const out = formatFused(fusedFixture({ sourced: true, traversed: true }), { color: false });
  assert.match(out, /via: called by AuthService\.verifyJwt \(this file:11\)/);
});

test("formatFused: a one-line block renders a single line, not a degenerate range", () => {
  const res = fusedFixture({ sourced: false });
  res.files[0].blocks[0].endLine = 10;
  assert.match(formatFused(res, { color: false }), /auth\.ts:10 · typescript method_definition · line 10 ·/m);
});
