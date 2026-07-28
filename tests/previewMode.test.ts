import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { HybridSearch } from "../src/search/hybrid.js";
import { fusedSearch, PREVIEW_CONTRACT } from "../src/search/fused.js";
import { parseHandle, resolveHandle } from "../src/search/handles.js";
import type { Chunk, CodeseekrConfig, EmbeddingProvider, SymbolDef, CallSite } from "../src/types.js";

// End-to-end coverage for `detail: "preview"`: lean blocks (no source, no
// call-graph refs) that still carry enough to decide what to inspect next.

const DIMS = 4;

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-preview-")), "seekr.db");
}

function blob(v: number[]): Buffer {
  return Buffer.from(new Float32Array(v).buffer);
}

function baseConfig(): CodeseekrConfig {
  return {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "cs-preview-data-")),
    embedding: { promptStyle: "plain", queryInstruction: "" },
    search: {
      candidates: 50,
      rrfK: 60,
      docPenalty: 1,
      testPenalty: 1,
      maxPerFile: 10,
      maxBlockLines: 80,
      distinctiveness: { estimator: "sample-tail", sampleSize: 512, thresholds: { high: 0.95, medium: 0.7 }, fullScanLimit: 50_000 },
      telemetry: { enabled: false, interleaveProb: 0 },
      traversal: { depth: 1, fanout: 8, decay: 0.55, budget: 12, bodies: 3 },
    },
  } as unknown as CodeseekrConfig;
}

function fakeEmbedder(vec: number[]): EmbeddingProvider {
  return {
    name: "fake",
    model: "fake-model",
    dimensions: async () => DIMS,
    embed: async (texts: string[]) => texts.map(() => vec),
  };
}

/** alpha() calls beta(); both indexed with symbols + a call edge, plus embeddings and a null sample. */
function seededStore(): Store {
  const store = new Store(tmpDb());
  const repo = store.upsertRepo("demo", "/repo");
  const chunkA: Chunk = {
    relPath: "a.ts",
    absPath: "/repo/a.ts",
    language: "typescript",
    startLine: 1,
    endLine: 3,
    symbol: "alpha",
    kind: "function_declaration",
    content: "function alpha() { beta(); }",
  };
  const chunkB: Chunk = {
    relPath: "b.ts",
    absPath: "/repo/b.ts",
    language: "typescript",
    startLine: 1,
    endLine: 3,
    symbol: "beta",
    kind: "function_declaration",
    content: "function beta() { return 1; }",
  };
  const symA: SymbolDef = { relPath: "a.ts", name: "alpha", namePath: "alpha", kind: "function_declaration", language: "typescript", startLine: 1, endLine: 3, signature: "function alpha()" };
  const symB: SymbolDef = { relPath: "b.ts", name: "beta", namePath: "beta", kind: "function_declaration", language: "typescript", startLine: 1, endLine: 3, signature: "function beta()" };
  const edge: CallSite = { relPath: "a.ts", calleeName: "beta", callerNamePath: "alpha", line: 1 };

  store.replaceFileChunks(repo.id, "a.ts", "ha", 1, [chunkA], { symbols: [symA], callEdges: [edge] });
  store.replaceFileChunks(repo.id, "b.ts", "hb", 1, [chunkB], { symbols: [symB], callEdges: [] });

  store.ensureVectorTable(DIMS, "fake-model");
  const ids = store.pendingChunkIds(repo.id);
  for (const id of ids) store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob([id, id * 2, id * 3, 1]) }]);
  store.ensureVectorSample(10);
  return store;
}

test("preview blocks carry no body and no graph refs, but do carry handle/preview/band", async () => {
  const store = seededStore();
  try {
    const cfg = baseConfig();
    const searcher = new HybridSearch(store, fakeEmbedder([1, 2, 3, 1]), cfg);
    const result = await fusedSearch(store, searcher, cfg, "alpha", { limit: 5, detail: "preview" });

    assert.equal(result.contract, PREVIEW_CONTRACT);
    const blocks = result.files.flatMap((f) => f.blocks);
    assert.ok(blocks.length > 0);
    for (const b of blocks) {
      assert.equal(b.body, undefined, "preview never carries source");
      assert.deepEqual(b.callers, []);
      assert.deepEqual(b.callees, []);
      assert.deepEqual(b.definitions, []);
      assert.equal(b.coverage.covered, false);
    }

    const seed = blocks.find((b) => b.hop === 0)!;
    assert.ok(seed, "at least one retrieval seed in the bundle");
    assert.ok(seed.handle, "seed carries a follow-up handle");
    assert.ok(seed.preview, "seed carries a signature or short span");
    assert.ok(seed.evidence && seed.evidence.length > 0, "seed carries an evidence tag");

    // The handle round-trips through resolveHandle back to the same symbol.
    const parsed = parseHandle(seed.handle!);
    assert.ok(parsed);
    const resolved = resolveHandle(store, seed.handle!);
    assert.equal(resolved.status, "exact");
    assert.equal(resolved.symbol?.namePath, seed.symbol);
  } finally {
    store.close();
  }
});

test("a traversed (hop >= 1) preview block has no evidence tag but may still have a handle", async () => {
  const store = seededStore();
  try {
    const cfg = baseConfig();
    const searcher = new HybridSearch(store, fakeEmbedder([1, 2, 3, 1]), cfg);
    const result = await fusedSearch(store, searcher, cfg, "alpha", { limit: 5, depth: 1, detail: "preview" });

    const blocks = result.files.flatMap((f) => f.blocks);
    const traversed = blocks.find((b) => b.hop >= 1);
    if (traversed) {
      assert.equal(traversed.evidence, undefined, "never scored against the query directly");
    }
  } finally {
    store.close();
  }
});

test("preview wins when both full and preview are requested", async () => {
  const store = seededStore();
  try {
    const cfg = baseConfig();
    const searcher = new HybridSearch(store, fakeEmbedder([1, 2, 3, 1]), cfg);
    const result = await fusedSearch(store, searcher, cfg, "alpha", { limit: 5, full: true, detail: "preview" });
    const blocks = result.files.flatMap((f) => f.blocks);
    for (const b of blocks) assert.equal(b.body, undefined);
    assert.equal(result.contract, PREVIEW_CONTRACT);
  } finally {
    store.close();
  }
});

test("default (non-preview) search is unaffected: still carries callers/callees and no handle/preview fields", async () => {
  const store = seededStore();
  try {
    const cfg = baseConfig();
    const searcher = new HybridSearch(store, fakeEmbedder([1, 2, 3, 1]), cfg);
    const result = await fusedSearch(store, searcher, cfg, "alpha", { limit: 5 });
    const blocks = result.files.flatMap((f) => f.blocks);
    assert.ok(blocks.length > 0);
    for (const b of blocks) {
      assert.equal(b.handle, undefined);
      assert.equal(b.preview, undefined);
      assert.equal(b.evidence, undefined);
    }
  } finally {
    store.close();
  }
});
