import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../src/storage/store.js";
import { HybridSearch } from "../src/search/hybrid.js";
import { buildContext } from "../src/search/context.js";
import { formatContext } from "../src/format.js";
import { loadConfig } from "../src/config.js";
import type { EmbeddingProvider, Chunk, SymbolDef, CallSite } from "../src/types.js";

// The context verb over a seeded store: bundle shape, caller grouping and caps,
// callee resolution (local vs external), the keyword-only degrade flag on a
// structural-only index, and the text formatter. No model is ever loaded — the
// stub embedder throws if touched, proving the degrade path skips it.

const throwingEmbedder: EmbeddingProvider = {
  name: "stub",
  model: "stub-model",
  async dimensions(): Promise<number> {
    throw new Error("dimensions() must not be called");
  },
  async embed(): Promise<number[][]> {
    throw new Error("embed() must not be called on a vector-less index");
  },
};

function seededStore(): { store: Store; searcher: HybridSearch } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-ctx-"));
  const store = new Store(path.join(dir, "seekr.db"));
  const repo = store.upsertRepo("api", "/abs/api");

  const chunk = (relPath: string, symbol: string | undefined, start: number, end: number, content: string): Chunk => ({
    relPath,
    absPath: `/abs/api/${relPath}`,
    language: "typescript",
    startLine: start,
    endLine: end,
    symbol,
    kind: symbol ? "function_declaration" : "block",
    content,
  });
  const sym = (relPath: string, name: string, namePath: string, start: number, end: number): SymbolDef => ({
    relPath,
    name,
    namePath,
    kind: "function_declaration",
    language: "typescript",
    startLine: start,
    endLine: end,
    signature: `function ${name}()`,
  });
  const edge = (relPath: string, callee: string, caller: string | undefined, line: number): CallSite => ({
    relPath,
    calleeName: callee,
    callerNamePath: caller,
    line,
  });

  // auth.ts: verifyJwt (the target) calls decodeToken (local) and atob (external).
  store.replaceFileChunks(repo.id, "auth.ts", "h1", 1, [
    chunk("auth.ts", "verifyJwt", 10, 20, "function verifyJwt(token) { const d = decodeToken(token); return atob(d); }"),
    chunk("auth.ts", "decodeToken", 22, 30, "function decodeToken(token) { return token; }"),
  ], {
    symbols: [sym("auth.ts", "verifyJwt", "verifyJwt", 10, 20), sym("auth.ts", "decodeToken", "decodeToken", 22, 30)],
    callEdges: [edge("auth.ts", "decodeToken", "verifyJwt", 12), edge("auth.ts", "atob", "verifyJwt", 13)],
  });

  // middleware.ts: verifyJwt called from 7 distinct caller groups (to trip the
  // callers cap of 5), one of them twice; plus a second definition (overload).
  const mwEdges: CallSite[] = [];
  for (let i = 1; i <= 7; i++) mwEdges.push(edge("middleware.ts", "verifyJwt", `handler${i}`, i * 10));
  mwEdges.push(edge("middleware.ts", "verifyJwt", "handler1", 15)); // handler1 ×2
  store.replaceFileChunks(repo.id, "middleware.ts", "h2", 1, [
    chunk("middleware.ts", "handler1", 1, 90, "function handler1(req) { return verifyJwt(req.token); }"),
  ], {
    symbols: [sym("middleware.ts", "verifyJwt", "LegacyAuth.verifyJwt", 100, 110)],
    callEdges: mwEdges,
  });

  // notes chunk with no symbol — enrichment must not throw on it.
  store.replaceFileChunks(repo.id, "notes.txt", "h3", 1, [
    chunk("notes.txt", undefined, 1, 3, "plain retry logic notes with no symbol"),
  ], { symbols: [], callEdges: [] });

  const cfg = loadConfig({ dataDir: dir });
  return { store, searcher: new HybridSearch(store, throwingEmbedder, cfg) };
}

test("bundle shape: hit + definitions + grouped callers + resolved callees; degraded on a vector-less index", async () => {
  const { store, searcher } = seededStore();
  try {
    const bundle = await buildContext(store, searcher, "verifyJwt token validation", { limit: 3 });

    assert.equal(bundle.query, "verifyJwt token validation");
    assert.equal(bundle.degraded, "keyword-only", "structural-only index reports the one degrade token");
    assert.ok(bundle.hint, "degrade carries a hint");
    assert.ok(bundle.hits.length > 0);

    const h = bundle.hits.find((x) => x.hit.symbol === "verifyJwt");
    assert.ok(h, "verifyJwt chunk is a hit");

    // Other definitions of the leaf, self excluded.
    assert.deepEqual(h.definitions.map((d) => d.namePath), ["LegacyAuth.verifyJwt"]);
    assert.equal(h.definitions[0].repo, "api");
    assert.equal(h.definitions[0].absPath, "/abs/api/middleware.ts");

    // Callers: 7 groups > cap 5 → capped + truncated; heaviest group first.
    assert.equal(h.callers.length, 5);
    assert.equal(h.callers[0].callerNamePath, "handler1", "×2 group ranks first");
    assert.equal(h.callers[0].count, 2);
    assert.equal(h.callers[0].absPath, "/abs/api/middleware.ts");
    assert.deepEqual(h.truncated, { callers: 5 });

    // Callees within the hit's range: local resolves, external stays bare.
    const local = h.callees.find((c) => c.name === "decodeToken");
    assert.ok(local?.definition, "local callee resolves to its definition");
    assert.equal(local.definition.relPath, "auth.ts");
    const external = h.callees.find((c) => c.name === "atob");
    assert.ok(external, "external callee present");
    assert.equal(external.definition, undefined, "external = no definition field");
  } finally {
    store.close();
  }
});

test("a symbol-less hit yields empty arrays without throwing", async () => {
  const { store, searcher } = seededStore();
  try {
    const bundle = await buildContext(store, searcher, "plain retry logic notes", { limit: 3 });
    const h = bundle.hits.find((x) => x.hit.relPath === "notes.txt");
    assert.ok(h, "the symbol-less chunk is retrievable");
    assert.deepEqual(h.definitions, []);
    assert.deepEqual(h.callers, []);
    assert.deepEqual(h.callees, []);
    assert.equal(h.truncated, undefined);
  } finally {
    store.close();
  }
});

test("caps: --callers 0 / --callees 0 disable the legs; limit clamps to 10", async () => {
  const { store, searcher } = seededStore();
  try {
    const bundle = await buildContext(store, searcher, "verifyJwt token validation", {
      limit: 99, // must clamp
      callers: 0,
      callees: 0,
    });
    assert.ok(bundle.hits.length <= 10, "limit clamped");
    const h = bundle.hits.find((x) => x.hit.symbol === "verifyJwt")!;
    assert.deepEqual(h.callers, []);
    assert.deepEqual(h.callees, []);
    assert.ok(h.definitions.length > 0, "definitions leg unaffected by the caps");
  } finally {
    store.close();
  }
});

test("hasStructuralData is false on a pre-upgrade index (chunks, no symbols)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-ctx-pre-"));
  const store = new Store(path.join(dir, "seekr.db"));
  try {
    const repo = store.upsertRepo("old", "/abs/old");
    store.replaceFileChunks(repo.id, "a.ts", "h", 1, [{
      relPath: "a.ts",
      absPath: "/abs/old/a.ts",
      language: "typescript",
      startLine: 1,
      endLine: 5,
      symbol: "fn",
      kind: "function_declaration",
      content: "function fn() {}",
    }], { symbols: [], callEdges: [] });
    assert.equal(store.hasStructuralData([repo.id]), false, "chunks alone are not structural data");
  } finally {
    store.close();
  }
});

test("formatContext renders snippet + called by + calls lines, bounded", async () => {
  const { store, searcher } = seededStore();
  try {
    const bundle = await buildContext(store, searcher, "verifyJwt token validation", { limit: 3 });
    const text = formatContext(bundle);
    assert.ok(text.includes("[degraded: keyword-only]"), "degrade surfaced in text output");
    assert.ok(/called by \(\d+\+?\):/.test(text), "callers line present");
    assert.ok(text.includes("calls:"), "callees line present");
    assert.ok(text.includes("handler1 (middleware.ts:10 ×2)"), "caller group with count");
    assert.ok(text.includes("decodeToken (auth.ts:22)"), "resolved callee points at its definition");
    assert.ok(text.includes("atob (external)"), "external callee marked");
    assert.ok(text.split("\n").length < 100, "output stays bounded");

    const empty = formatContext({ query: "nope", hits: [] });
    assert.equal(empty, 'No results for "nope".');
  } finally {
    store.close();
  }
});

test("SKILL.md routes blast-radius queries into fused search (context verb retired)", () => {
  const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const skill = fs.readFileSync(path.join(root, "skills/codeseekr/SKILL.md"), "utf8");
  assert.ok(/what calls this.*codeseekr search/i.test(skill), "tool-choice table routes blast-radius queries to search");
  assert.ok(!skill.includes("codeseekr context"), "retired context verb must not be documented");
  assert.ok(skill.includes("structural data missing"), "exit 30's second meaning documented");
  assert.ok(skill.includes("codeseekr reindex"), "remedy is reindex, not re-adding repos");
  assert.ok(skill.includes("keyword-only"), "degrade token documented");
});
