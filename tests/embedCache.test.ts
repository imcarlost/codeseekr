import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EmbeddingProvider } from "../src/index.js";
import { Store } from "../src/storage/store.js";
import { loadConfig } from "../src/config.js";
import { Indexer } from "../src/indexer/indexer.js";

// Proposition 2: cache lifecycle (LRU bump, age/size prune, --no-cache
// repair), prioritized backfill order, and the deferred model load (an
// all-hits drain must never touch the model).

const DIMS = 4;

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-cache-")), "seekr.db");
}

function blob(seed: number): Buffer {
  return Buffer.from(new Float32Array(Array.from({ length: DIMS }, (_, j) => seed + j / 10)).buffer);
}

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-cache-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

/** Stub that records every embedded text; optionally throws on dimensions(). */
function makeEmbedder(opts: { throwOnDims?: boolean } = {}) {
  const texts: string[] = [];
  const embedder: EmbeddingProvider & { texts: string[]; embedCalls: () => number } = {
    name: "stub",
    model: "stub-model",
    texts,
    embedCalls: () => calls,
    async dimensions() {
      if (opts.throwOnDims) throw new Error("dimensions() must not be called on the all-hits path");
      return DIMS;
    },
    async embed(batch) {
      calls++;
      texts.push(...batch);
      return batch.map((_, i) => Array.from({ length: DIMS }, (_, j) => ((i + j) % 7) / 7));
    },
  };
  let calls = 0;
  return embedder;
}

function harness(embedder: EmbeddingProvider, cacheOverrides: object = {}, batchSize = 16) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-cache-data-"));
  const cfg = loadConfig({ dataDir, embedding: { batchSize, cache: { enabled: true, maxAgeDays: 90, maxBytes: 2_000_000_000, ...cacheOverrides } as any } });
  const store = new Store(path.join(dataDir, "seekr.db"));
  return { store, cfg, indexer: new Indexer(store, embedder, cfg) };
}

test("getCachedEmbeddings bumps last_used_at on hits (LRU)", () => {
  const store = new Store(tmpDb());
  try {
    store.ensureVectorTable(DIMS, "m");
    store.putCachedEmbeddings("m", [{ hash: "h1", dims: DIMS, embedding: blob(1) }]);
    const before = (store.db.prepare("SELECT last_used_at AS t FROM embed_cache WHERE text_hash = 'h1'").get() as { t: number }).t;
    // Backdate, then hit.
    store.db.prepare("UPDATE embed_cache SET last_used_at = 1000").run();
    store.getCachedEmbeddings("m", ["h1"]);
    const after = (store.db.prepare("SELECT last_used_at AS t FROM embed_cache WHERE text_hash = 'h1'").get() as { t: number }).t;
    assert.ok(after >= before, "hit refreshed last_used_at");
    assert.ok(after > 1000, "backdated timestamp was bumped");
  } finally {
    store.close();
  }
});

test("pruneEmbedCache: age pass drops stale entries, size pass drops oldest-used first", () => {
  const store = new Store(tmpDb());
  try {
    store.ensureVectorTable(DIMS, "m");
    store.putCachedEmbeddings("m", [
      { hash: "ancient", dims: DIMS, embedding: blob(1) },
      { hash: "old", dims: DIMS, embedding: blob(2) },
      { hash: "recent", dims: DIMS, embedding: blob(3) },
    ]);
    const day = 86_400_000;
    store.db.prepare("UPDATE embed_cache SET last_used_at = ? WHERE text_hash = 'ancient'").run(Date.now() - 100 * day);
    store.db.prepare("UPDATE embed_cache SET last_used_at = ? WHERE text_hash = 'old'").run(Date.now() - 10 * day);

    // Age pass: only `ancient` exceeds 90 days.
    let removed = store.pruneEmbedCache({ maxAgeDays: 90, maxBytes: 2_000_000_000 });
    assert.equal(removed.byAge, 1);
    assert.equal(removed.bySize, 0);
    assert.equal(store.cacheStats().entries, 2);

    // Size pass: budget of one blob keeps only the most recently used.
    removed = store.pruneEmbedCache({ maxAgeDays: 90, maxBytes: DIMS * 4 });
    assert.equal(removed.byAge, 0);
    assert.equal(removed.bySize, 1, "oldest-used entry evicted");
    const left = store.db.prepare("SELECT text_hash AS h FROM embed_cache").all() as { h: string }[];
    assert.deepEqual(left.map((r) => r.h), ["recent"]);
  } finally {
    store.close();
  }
});

test("putCachedEmbeddings: IGNORE keeps existing rows; replace overwrites them", () => {
  const store = new Store(tmpDb());
  try {
    store.ensureVectorTable(DIMS, "m");
    const original = blob(1);
    const corrupt = blob(9);
    store.putCachedEmbeddings("m", [{ hash: "h", dims: DIMS, embedding: original }]);
    store.putCachedEmbeddings("m", [{ hash: "h", dims: DIMS, embedding: corrupt }]);
    assert.ok(store.getCachedEmbeddings("m", ["h"]).get("h")!.equals(original), "default insert never overwrites");
    store.putCachedEmbeddings("m", [{ hash: "h", dims: DIMS, embedding: corrupt }], { replace: true });
    assert.ok(store.getCachedEmbeddings("m", ["h"]).get("h")!.equals(corrupt), "replace mode overwrites");
  } finally {
    store.close();
  }
});

test("prioritized backfill: src embeds before tests before docs", async () => {
  const embedder = makeEmbedder();
  // One chunkable file per path class; walk order must not matter.
  const repo = tmpRepo({
    "docs/guide.md": "some documentation prose that is long enough to chunk\nwith a second line\n",
    "tests/util.test.ts": "export function testHelper() {\n  return 1 + 1;\n}\n",
    "src/core.ts": "export function coreLogic(x: number) {\n  return x * 2;\n}\n",
  });
  const { store, indexer } = harness(embedder, {}, 1); // batchSize 1 → embed order = drain order
  try {
    await indexer.indexRepo(repo, "demo");
    const order = embedder.texts.map((t) => (t.includes("src/core.ts") ? "src" : t.includes("tests/util.test.ts") ? "test" : "doc"));
    const firstDoc = order.indexOf("doc");
    const firstTest = order.indexOf("test");
    const lastSrc = order.lastIndexOf("src");
    assert.ok(lastSrc < firstTest, `all src before tests (order: ${order.join(",")})`);
    assert.ok(firstTest < firstDoc, `tests before docs (order: ${order.join(",")})`);
  } finally {
    store.close();
  }
});

test("all-hits drain never loads the model (deferred dims via cache rows)", async () => {
  const first = makeEmbedder();
  const repo = tmpRepo({ "a.ts": "export function alpha(x: number) {\n  return x + 1;\n}\n" });
  const { store, indexer } = harness(first);
  try {
    await indexer.indexRepo(repo, "demo");
    // Simulate a fresh index directory that shares only the cache: drop vec
    // rows AND the dims meta, keeping cache entries as the sole dims source.
    store.db.prepare("DROP TABLE vec_chunks").run();
    store.db.prepare("DELETE FROM meta WHERE key = 'embedding_dims'").run();
    (store as any).vectorReady = false;
    (store as any).dims = 0;

    const throwing = makeEmbedder({ throwOnDims: true });
    const indexer2 = new Indexer(store, throwing, loadConfig({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "cs-x-")) }));
    const r = await indexer2.embedPending();
    assert.ok(r.embedded > 0, "drain completed");
    assert.equal(r.fromCache, r.embedded, "every vector came from cache");
    assert.equal(throwing.embedCalls(), 0, "embed() never called");
    // dimensions() throwing would have failed the test already; assert anyway.
    assert.equal(store.pendingCount(), 0);
  } finally {
    store.close();
  }
});

test("--no-cache skips lookups and repairs cache rows with fresh embeddings", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo({ "a.ts": "export function alpha(x: number) {\n  return x + 1;\n}\n" });
  const { store, indexer } = harness(embedder);
  try {
    await indexer.indexRepo(repo, "demo");
    const callsAfterFirst = embedder.embedCalls();

    // Corrupt the cache, then force + no-cache: fresh embeds must happen and
    // the corrupt rows must be overwritten.
    store.db.prepare("UPDATE embed_cache SET embedding = ?").run(blob(99));
    const r = await indexer.indexRepo(repo, "demo", undefined, { force: true, noCache: true });
    assert.ok(embedder.embedCalls() > callsAfterFirst, "no-cache re-embeds despite a warm cache");
    assert.equal(r.fromCache, 0);
    const repaired = store.db.prepare("SELECT embedding AS e FROM embed_cache LIMIT 1").get() as { e: Buffer };
    assert.ok(!repaired.e.equals(blob(99)), "corrupt cache row replaced by the fresh embedding");
  } finally {
    store.close();
  }
});

test("cache disabled: no lookups, no population, no seeding", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo({ "a.ts": "export function alpha(x: number) {\n  return x + 1;\n}\n" });
  const { store, indexer } = harness(embedder, { enabled: false });
  try {
    await indexer.indexRepo(repo, "demo");
    assert.equal(store.cacheStats().entries, 0, "nothing written to the cache");
    const callsAfterFirst = embedder.embedCalls();
    await indexer.indexRepo(repo, "demo", undefined, { force: true });
    assert.ok(embedder.embedCalls() > callsAfterFirst, "force re-embeds with the cache disabled");
  } finally {
    store.close();
  }
});
