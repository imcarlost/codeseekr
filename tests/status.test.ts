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
