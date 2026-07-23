import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EmbeddingProvider } from "../src/index.js";
import { Store } from "../src/storage/store.js";
import { loadConfig } from "../src/config.js";
import { Indexer, type IndexProgress } from "../src/indexer/indexer.js";

// The two-phase contract, end to end with a counting stub embedder: phase 1
// leaves a BM25-searchable, structurally-queryable index with everything
// pending; phase 2 drains it resumably; the D7 cache makes a forced re-chunk
// (and the structural upgrade itself) embed nothing.

const DIMS = 8;

/** Counting stub; optionally fails every embed call after `failAfter` successes. */
function makeEmbedder(failAfter = Infinity): EmbeddingProvider & { calls: () => number } {
  let calls = 0;
  return {
    name: "stub",
    model: "stub-model",
    calls: () => calls,
    async dimensions() {
      return DIMS;
    },
    async embed(texts) {
      if (calls >= failAfter) throw new Error("stub embedder failure");
      calls++;
      return texts.map((_, i) => Array.from({ length: DIMS }, (_, j) => ((i + j) % 7) / 7));
    },
  };
}

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-phased-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function harness(embedder: EmbeddingProvider, batchSize = 16) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-phased-data-"));
  const cfg = loadConfig({ dataDir, embedding: { batchSize } });
  const store = new Store(path.join(dataDir, "seekr.db"));
  return { store, indexer: new Indexer(store, embedder, cfg) };
}

const FILES = {
  "auth.ts": `export function verifyJwt(token: string): boolean {
  const decoded = decodeToken(token);
  return decoded !== null;
}

export function decodeToken(token: string): string | null {
  return token.length > 3 ? token : null;
}
`,
  "main.ts": `import { verifyJwt } from "./auth.js";

export function handleRequest(token: string): number {
  if (!verifyJwt(token)) return 401;
  return 200;
}
`,
};

test("structural-only run: BM25 + symbols work, zero model interaction, all pending", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo(FILES);
  const { store, indexer } = harness(embedder);
  try {
    const phases: IndexProgress["phase"][] = [];
    const r = await indexer.indexRepo(repo, "demo", (p) => phases.push(p.phase), { embed: false });

    assert.equal(embedder.calls(), 0, "no embed calls in phase 1");
    assert.ok(r.symbols >= 3, `symbol rows written (got ${r.symbols})`);
    assert.ok(r.callEdges >= 2, `call edges written (got ${r.callEdges})`);
    assert.equal(r.chunksEmbedded, 0);
    assert.equal(r.chunksPending, r.chunks, "everything left pending");
    assert.equal(store.hasVectors, false, "no vec table — no model was loaded");
    assert.ok(!phases.includes("embed"), "no embed phase events");

    // BM25-searchable right now.
    const sparse = store.bm25Search("verifyJwt token", 5);
    assert.ok(sparse.length > 0, "BM25 works on a structural-only index");
    // Structurally queryable right now.
    assert.ok(store.hasStructuralData());
    const callers = store.getCallersOf("verifyJwt", undefined, 5);
    assert.ok(callers.some((c) => c.callerNamePath === "handleRequest"), "caller edge present");
  } finally {
    store.close();
  }
});

test("second run embeds the pending set without re-parsing unchanged files", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo(FILES);
  const { store, indexer } = harness(embedder);
  try {
    const first = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.ok(first.chunksPending > 0);

    const phases: IndexProgress["phase"][] = [];
    const second = await indexer.indexRepo(repo, "demo", (p) => phases.push(p.phase));
    assert.equal(second.filesChanged, 0, "nothing re-parsed");
    assert.equal(second.chunksEmbedded, first.chunksPending, "pending drained");
    assert.equal(second.chunksPending, 0);
    assert.ok(embedder.calls() > 0, "model actually used in phase 2");
    assert.ok(phases.includes("embed"), "embed phase reported");
    assert.equal(store.pendingCount(), 0);
    assert.ok(store.hasVectors);
    assert.ok(store.denseSearch(Array.from({ length: DIMS }, () => 0.1), 3).length > 0, "dense search works");
  } finally {
    store.close();
  }
});

test("a failing embedder aborts the drain; a later run resumes and finishes", async () => {
  // batchSize 1 → one embed call per chunk; allow 2 successes then fail.
  const flaky = makeEmbedder(2);
  const repo = tmpRepo(FILES);
  const { store, indexer } = harness(flaky, 1);
  try {
    const r = await indexer.indexRepo(repo, "demo");
    assert.equal(r.chunksEmbedded, 2, "two chunks embedded before the failure");
    assert.ok(r.chunksPending > 0, "remainder reported as pending");
    assert.equal(store.pendingCount(), r.chunksPending, "store agrees");

    // New process, working embedder: drain resumes from the anti-join.
    const fresh = makeEmbedder();
    const indexer2 = new Indexer(store, fresh, loadConfig({ dataDir: "/tmp/unused-cs", embedding: { batchSize: 1 } }));
    const drained = await indexer2.embedPending();
    assert.equal(drained.pending, 0, "drain completes");
    assert.equal(drained.embedded, r.chunksPending, "exactly the remainder was embedded");
    assert.equal(store.pendingCount(), 0);
  } finally {
    store.close();
  }
});

test("structural upgrade re-parses everything but embeds nothing (D5 + D7)", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo(FILES);
  const { store, indexer } = harness(embedder);
  try {
    const first = await indexer.indexRepo(repo, "demo");
    assert.equal(first.chunksPending, 0);
    const callsAfterFirst = embedder.calls();
    const before = store.bm25Search("verifyJwt token", 5).length;

    // Simulate the pre-upgrade state: rows carry no structural_version (D5) and
    // the cache was never seeded (pre-cache release) — but vec rows exist.
    store.db.prepare("UPDATE files SET structural_version = NULL").run();
    store.db.prepare("DELETE FROM embed_cache").run();
    store.db.prepare("DELETE FROM meta WHERE key = 'embed_cache_seeded_v1'").run();

    const upgrade = await indexer.indexRepo(repo, "demo");
    assert.equal(upgrade.filesChanged, 2, "NULL structural_version forces the re-parse");
    assert.ok(upgrade.symbols > 0, "symbols populated by the upgrade");
    assert.equal(embedder.calls(), callsAfterFirst, "zero embed calls — every vector came from the seeded cache");
    assert.equal(upgrade.fromCache, upgrade.chunksEmbedded, "all hits from cache");
    assert.equal(store.pendingCount(), 0, "fully embedded again");
    assert.equal(store.bm25Search("verifyJwt token", 5).length, before, "search unchanged");
  } finally {
    store.close();
  }
});

test("force re-chunks every file but reuses the cache (0 embed calls)", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo(FILES);
  const { store, indexer } = harness(embedder);
  try {
    await indexer.indexRepo(repo, "demo");
    const callsAfterFirst = embedder.calls();

    const forced = await indexer.indexRepo(repo, "demo", undefined, { force: true });
    assert.equal(forced.filesChanged, 2, "force re-chunks everything");
    assert.equal(embedder.calls(), callsAfterFirst, "embeddings reused from cache");
    assert.equal(forced.fromCache, forced.chunksEmbedded);
    assert.equal(store.pendingCount(), 0);
  } finally {
    store.close();
  }
});

test("a file rename embeds only under the new header text; unchanged bodies at old paths cost nothing", async () => {
  const embedder = makeEmbedder();
  const repo = tmpRepo(FILES);
  const { store, indexer } = harness(embedder);
  try {
    await indexer.indexRepo(repo, "demo");
    const callsAfterFirst = embedder.calls();

    // Rename: chunk content is identical but the embed text carries the
    // relPath header, so this is a legitimate cache miss for the moved file
    // only — main.ts must not re-embed.
    fs.renameSync(path.join(repo, "auth.ts"), path.join(repo, "auth2.ts"));
    const r = await indexer.indexRepo(repo, "demo");
    assert.equal(r.filesChanged, 1, "only the renamed file re-parsed");
    assert.equal(r.filesDeleted, 1, "old path pruned");
    assert.ok(embedder.calls() > callsAfterFirst, "renamed file re-embeds (header changed)");
    assert.equal(store.pendingCount(), 0);
  } finally {
    store.close();
  }
});

test("model swap against an embedded store fails fast with the rebuild remedy", async () => {
  const embedderA = makeEmbedder();
  const { store, indexer } = harness(embedderA);
  const repoDir = tmpRepo(FILES);
  try {
    await indexer.indexRepo(repoDir, "demo"); // fully embedded under stub-model
    assert.ok(store.hasVectors, "precondition: vectors exist");

    // Same store, different model: must NOT reach the vec insert (which would
    // die with sqlite-vec's raw "Dimension mismatch" error) and must NOT seed
    // the cache under the new model's key.
    const embedderB: EmbeddingProvider = {
      name: "stub2",
      model: "other-model",
      dimensions: async () => DIMS + 2,
      embed: async (texts) => texts.map(() => Array.from({ length: DIMS + 2 }, () => 0.1)),
    };
    const cfg2 = loadConfig({ dataDir: path.dirname(store.db.name), embedding: { batchSize: 16 } });
    const indexer2 = new Indexer(store, embedderB, cfg2);
    await assert.rejects(
      () => indexer2.indexRepo(repoDir, "demo", undefined, { force: true }),
      (err: Error) => {
        assert.match(err.message, /embedded with stub-model/, "names the original model");
        assert.match(err.message, /other-model/, "names the configured model");
        assert.match(err.message, /reindex --switch-model/, "carries the rebuild command");
        assert.match(err.message, /--model stub-model/, "offers the keep-using-it escape");
        assert.ok(!/Dimension mismatch/.test(err.message), "not the raw sqlite-vec error");
        return true;
      },
    );
    assert.equal(
      store.db.prepare("SELECT COUNT(*) AS n FROM embed_cache WHERE model = 'other-model'").get().n,
      0,
      "cache never seeded under the new model's key",
    );

    // The fix the error prescribes: dropVectors, then reindex under the new
    // model. Structural data and repos survive; everything re-embeds at the
    // new dimensionality and the meta records the new model.
    const chunkCount = (store.db.prepare("SELECT COUNT(*) AS n FROM chunks").get() as { n: number }).n;
    store.dropVectors();
    assert.equal(store.hasVectors, false, "vec table gone");
    assert.equal(store.getMeta("embedding_model"), undefined, "model meta cleared");
    assert.equal(store.pendingCount(), chunkCount, "every chunk pending again");
    assert.ok(store.querySymbols({ limit: 1 }).length > 0, "structural data survives the drop");

    const r = await indexer2.indexRepo(repoDir, "demo");
    assert.equal(r.chunksPending, 0, "fully embedded under the new model");
    assert.equal(store.getMeta("embedding_model"), "other-model");
    assert.equal(store.embeddingDims, DIMS + 2, "vec table rebuilt at the new dims");
  } finally {
    store.close();
  }
});
