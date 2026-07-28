import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { HybridSearch } from "../src/search/hybrid.js";
import type { Chunk, CodeseekrConfig, EmbeddingProvider } from "../src/types.js";

// End-to-end (real Store, real HybridSearch) coverage for the distinctiveness
// signal: it stays absent until a null sample exists, it appears once one
// does, and — the Phase 2 gate item that must be enforced by test — keyword
// mode never produces it, since there is no dense arm to have a null for.

const DIMS = 4;

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-distinct-")), "seekr.db");
}

function mkChunk(i: number, content: string): Chunk {
  return {
    relPath: `f${i}.ts`,
    absPath: `/repo/f${i}.ts`,
    language: "typescript",
    startLine: 1,
    endLine: 3,
    symbol: `fn${i}`,
    kind: "function_declaration",
    content,
  };
}

function blob(v: number[]): Buffer {
  return Buffer.from(new Float32Array(v).buffer);
}

function baseConfig(): CodeseekrConfig {
  return {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "cs-distinct-data-")),
    embedding: { promptStyle: "plain", queryInstruction: "" },
    search: {
      candidates: 50,
      rrfK: 60,
      docPenalty: 1,
      testPenalty: 1,
      maxPerFile: 10,
      distinctiveness: { estimator: "sample-tail", nullScope: "repo", sampleSize: 512, thresholds: { high: 0.95, medium: 0.7 }, fullScanLimit: 50_000 },
      telemetry: { enabled: false, interleaveProb: 0 },
    },
  } as unknown as CodeseekrConfig;
}

/** Embeds every text as the same fixed vector, so the "query" always lands near chunk 0. */
function fakeEmbedder(vec: number[]): EmbeddingProvider {
  return {
    name: "fake",
    model: "fake-model",
    dimensions: async () => DIMS,
    embed: async (texts: string[]) => texts.map(() => vec),
  };
}

/** A populated store: 20 chunks with distinct vectors, embedded and null-sampled. */
function seededStore(): { store: Store; repoId: number } {
  const store = new Store(tmpDb());
  const repo = store.upsertRepo("demo", "/repo");
  for (let i = 0; i < 20; i++) {
    store.replaceFileChunks(repo.id, `f${i}.ts`, `h${i}`, 1, [mkChunk(i, `body ${i}`)]);
  }
  store.ensureVectorTable(DIMS, "fake-model");
  const ids = store.pendingChunkIds(repo.id);
  for (const id of ids) {
    // Spread vectors around the unit sphere-ish so cosine similarities vary.
    store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob([id % 5, (id * 3) % 7, (id * 11) % 13, 1]) }]);
  }
  store.ensureVectorSample(20);
  return { store, repoId: repo.id };
}

test("no distinctiveness before a null sample exists", async () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "f0.ts", "h0", 1, [mkChunk(0, "body 0")]);
    store.ensureVectorTable(DIMS, "fake-model");
    const [id] = store.pendingChunkIds(repo.id);
    store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob([1, 0, 0, 0]) }]);
    // Deliberately do NOT call ensureVectorSample.

    const searcher = new HybridSearch(store, fakeEmbedder([1, 0, 0, 0]), baseConfig());
    const results = await searcher.search("q", { limit: 5 });
    assert.ok(results.length > 0);
    for (const r of results) assert.equal(r.distinctiveness, undefined);
  } finally {
    store.close();
  }
});

test("dense hits carry an in-range distinctiveness once a null sample exists", async () => {
  const { store } = seededStore();
  try {
    const searcher = new HybridSearch(store, fakeEmbedder([1, 2, 3, 1]), baseConfig());
    const results = await searcher.search("q", { limit: 5 });
    assert.ok(results.length > 0);
    for (const r of results) {
      assert.equal(typeof r.cosine, "number");
      assert.equal(typeof r.distinctiveness, "number");
      assert.ok(r.distinctiveness! >= 0 && r.distinctiveness! <= 1);
    }
  } finally {
    store.close();
  }
});

test("per-repo null de-saturates a heterogeneous store: own-repo percentile is strictly harder than the global one", async () => {
  // The phase 6 failure mode in miniature. Repo A holds chunks at varying
  // angles to the query (a corpus where the query has real neighbors); repo B
  // holds chunks near-orthogonal to it (an unrelated language, as far as the
  // embedding is concerned). Under a global null, B pads the bottom of every
  // A hit's percentile — that padding is what saturated the real multi-repo
  // store at 1.0. Under nullScope "repo", an A hit is ranked only against A.
  const store = new Store(tmpDb());
  try {
    const a = store.upsertRepo("repo-a", "/a");
    const b = store.upsertRepo("repo-b", "/b");
    store.ensureVectorTable(DIMS, "fake-model");
    const n = 80; // above Store.MIN_REPO_SAMPLE so both repos get their own null
    for (let i = 0; i < n; i++) {
      store.replaceFileChunks(a.id, `a${i}.ts`, `ha${i}`, 1, [{ ...mkChunk(i, `alpha body ${i}`), relPath: `a${i}.ts`, absPath: `/a/a${i}.ts` }]);
      store.replaceFileChunks(b.id, `b${i}.ts`, `hb${i}`, 1, [{ ...mkChunk(i, `beta body ${i}`), relPath: `b${i}.ts`, absPath: `/b/b${i}.ts` }]);
    }
    for (const id of store.pendingChunkIds(a.id)) {
      // Spread from aligned-with-query to well off it: cosines vary widely.
      store.insertEmbeddings([{ chunkId: id, repoId: a.id, embedding: blob([1, (id % n) * 0.05, 0, 0]) }]);
    }
    for (const id of store.pendingChunkIds(b.id)) {
      // Near-orthogonal to the query: every A hit beats all of these.
      store.insertEmbeddings([{ chunkId: id, repoId: b.id, embedding: blob([0.01, 0, 1, (id % 7) * 0.1]) }]);
    }
    store.ensureVectorSample();
    assert.ok(store.getRepoVectorSampleIds(a.id), "test setup: repo A must have its own sample");

    const query = { limit: 5, repos: ["repo-a"] };
    const embedder = fakeEmbedder([1, 0, 0, 0]);
    const perRepo = await new HybridSearch(store, embedder, baseConfig()).search("q", query);
    const globalCfg = baseConfig();
    globalCfg.search.distinctiveness.nullScope = "global";
    const globalScope = await new HybridSearch(store, embedder, globalCfg).search("q", query);

    assert.ok(perRepo.length >= 3);
    assert.equal(perRepo.length, globalScope.length);
    for (let i = 0; i < perRepo.length; i++) {
      assert.ok(perRepo[i].id !== undefined, "SearchResult.id must exist for the ranking check to mean anything");
      assert.equal(perRepo[i].id, globalScope[i].id, "nullScope must not touch ranking");
      const own = perRepo[i].distinctiveness!;
      const glob = globalScope[i].distinctiveness!;
      // Same hit, harder null: ranked only against its own repo, the score
      // can never exceed the globally-padded one.
      assert.ok(own <= glob, `hit ${i}: own-repo ${own} should be <= global ${glob}`);
    }
    // And the padding must actually be visible somewhere below the top hit:
    // if every score is identical the per-repo null did nothing.
    assert.ok(
      perRepo.slice(1).some((r, i) => r.distinctiveness! < globalScope[i + 1].distinctiveness!),
      "at least one non-top hit must score strictly lower against its own repo",
    );
  } finally {
    store.close();
  }
});

test("keyword mode never produces a distinctiveness value (no dense arm, no null)", async () => {
  const { store } = seededStore();
  try {
    const searcher = new HybridSearch(store, fakeEmbedder([1, 2, 3, 1]), baseConfig());
    const results = await searcher.search("body", { limit: 5, mode: "keyword" });
    assert.ok(results.length > 0, "BM25 still finds hits");
    for (const r of results) {
      assert.equal(r.cosine, undefined);
      assert.equal(r.distinctiveness, undefined);
    }
  } finally {
    store.close();
  }
});
