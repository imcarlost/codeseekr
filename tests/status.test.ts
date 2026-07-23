import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EmbeddingProvider } from "../src/index.js";
import { Store } from "../src/storage/store.js";
import { loadConfig } from "../src/config.js";
import { Indexer } from "../src/indexer/indexer.js";

// A deterministic, MLX-free embedder so these tests exercise the real index,
// drift, and stats paths without provisioning the Python runtime.
const DIMS = 8;
const stubEmbedder: EmbeddingProvider = {
  name: "stub",
  model: "stub-model",
  async dimensions() {
    return DIMS;
  },
  async embed(texts) {
    return texts.map((_, i) => Array.from({ length: DIMS }, (_, j) => ((i + j) % 7) / 7));
  },
};

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function tmpStore(): { store: Store; indexer: Indexer; dataDir: string } {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-data-"));
  const cfg = loadConfig({ dataDir });
  const store = new Store(path.join(dataDir, "seekr.db"));
  const indexer = new Indexer(store, stubEmbedder, cfg);
  return { store, indexer, dataDir };
}

const FN_A = `export function alpha(x: number): number {
  // a non-trivial body so the AST chunker emits a real chunk
  let total = 0;
  for (let i = 0; i < x; i++) total += i * 2;
  return total;
}
`;
const FN_B = `export function beta(name: string): string {
  const greeting = "hello, " + name;
  return greeting.toUpperCase();
}
`;

test("repoStats reports per-repo file and chunk counts", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "b.ts": FN_B });
  const { store, indexer } = tmpStore();
  try {
    await indexer.indexRepo(repo, "demo");
    const rows = store.repoStats();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, "demo");
    assert.equal(rows[0].files, 2);
    assert.ok(rows[0].chunks >= 2, `expected chunks, got ${rows[0].chunks}`);
    assert.ok(typeof rows[0].lastIndexedAt === "number");
  } finally {
    store.close();
  }
});

test("--exclude drops matching paths and is remembered across reindex/drift", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "docs/b.ts": FN_B });
  const { store, indexer } = tmpStore();
  try {
    // First index with an explicit exclude; the docs/ tree must not be indexed.
    const first = await indexer.indexRepo(repo, "demo", undefined, { excludes: ["docs"] });
    assert.equal(first.filesScanned, 1, "docs/b.ts should be excluded from the walk");
    assert.deepEqual(store.getRepoByName("demo")!.excludes, ["docs"], "exclude persisted on the repo");

    // A reindex with no flags must INHERIT the persisted exclude (not re-add docs/).
    const second = await indexer.indexRepo(repo, "demo");
    assert.equal(second.filesScanned, 1, "reindex must remember the exclude");

    // Drift check must use the same filter, so an edit under docs/ is invisible.
    fs.writeFileSync(path.join(repo, "docs/b.ts"), FN_B.replace("hello", "hola"));
    const drift = indexer.checkRepo(store.getRepoByName("demo")!);
    assert.equal(drift.changed, 0, "excluded files must not register as drift");
    assert.equal(drift.scanned, 1);
  } finally {
    store.close();
  }
});

test("--skip-ext is remembered and prunes already-indexed files of that type", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "keep.js": FN_B.replace("beta", "betaJs") });
  const { store, indexer } = tmpStore();
  try {
    // Index everything first (both .ts and .js).
    const first = await indexer.indexRepo(repo, "demo");
    assert.equal(first.filesScanned, 2);

    // Now skip .js: the previously-indexed keep.js should be pruned, and the
    // setting remembered so a later flag-less reindex stays consistent.
    const second = await indexer.indexRepo(repo, "demo", undefined, { skipExts: new Set([".js"]) });
    assert.equal(second.filesScanned, 1, "keep.js excluded from the walk");
    assert.equal(second.filesDeleted, 1, "keep.js pruned from the index");
    assert.deepEqual(store.getRepoByName("demo")!.skipExts, [".js"], "skipExts persisted");

    const third = await indexer.indexRepo(repo, "demo");
    assert.equal(third.filesScanned, 1, "reindex remembers the skipped extension");
  } finally {
    store.close();
  }
});

test("checkRepo detects changed and deleted files without embedding", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "b.ts": FN_B });
  const { store, indexer } = tmpStore();
  try {
    const result = await indexer.indexRepo(repo, "demo");

    // Fresh index: no drift.
    let drift = indexer.checkRepo(result.repo);
    assert.equal(drift.changed, 0);
    assert.equal(drift.deleted, 0);
    assert.equal(drift.scanned, 2);

    // Change one file, delete another.
    fs.writeFileSync(path.join(repo, "a.ts"), FN_A.replace("total += i * 2", "total += i * 3"));
    fs.rmSync(path.join(repo, "b.ts"));
    drift = indexer.checkRepo(result.repo);
    assert.equal(drift.changed, 1, "a.ts changed");
    assert.equal(drift.deleted, 1, "b.ts deleted");
    assert.equal(drift.scanned, 1);
  } finally {
    store.close();
  }
});

// ---- doctor: embedding model mismatch (code 50) ---------------------------

import { Codeseekr } from "../src/index.js";

test("doctor flags an embedding model mismatch with the reset remedy", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-doc-"));
  const repoDir = tmpRepo({ "a.ts": "export const answer = 42;\n" });
  const seekr = new Codeseekr({ dataDir, embedding: { model: "new-model" } });
  try {
    const repo = seekr.store.upsertRepo("demo", repoDir);
    seekr.store.replaceFileChunks(repo.id, "a.ts", "hash", 1, [
      {
        relPath: "a.ts",
        absPath: path.join(repoDir, "a.ts"),
        language: "typescript",
        startLine: 1,
        endLine: 1,
        kind: "block",
        content: "export const answer = 42;",
      },
    ]);
    seekr.store.ensureVectorTable(DIMS, "old-model"); // vectors recorded under the OLD model
    const d = seekr.doctor();
    assert.equal(d.checks.model.ok, false, "model check must fail on a mismatch");
    assert.match(d.checks.model.detail, /old-model/, "names the stored model");
    assert.match(d.checks.model.detail, /new-model/, "names the configured model");
    assert.match(d.checks.model.detail, /codeseekr reset/, "prescribes the reset remedy");
    // With the runtime provisioned and something indexed, the mismatch is the
    // chosen code; on machines without the runtime, 20 legitimately outranks it.
    if (d.code === 50) assert.equal(d.next, "codeseekr reset");
  } finally {
    seekr.close();
  }
});

test("doctor model check passes when models match or nothing is embedded yet", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-doc2-"));
  const seekr = new Codeseekr({ dataDir, embedding: { model: "same-model" } });
  try {
    // Nothing embedded: n/a, ok.
    assert.equal(seekr.doctor().checks.model.ok, true);
    assert.match(seekr.doctor().checks.model.detail, /nothing embedded/);
    // Embedded under the configured model: ok, detail names it.
    seekr.store.ensureVectorTable(DIMS, "same-model");
    const d = seekr.doctor();
    assert.equal(d.checks.model.ok, true);
    assert.equal(d.checks.model.detail, "same-model");
  } finally {
    seekr.close();
  }
});
