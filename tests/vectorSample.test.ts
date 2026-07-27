import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import type { Chunk } from "../src/types.js";

// The distinctiveness signal's null distribution is drawn from a fixed random
// sample of embedded chunk ids, stashed in `meta`. These tests pin: it stays
// empty until there are vectors, it draws once and is stable across repeat
// calls, and a model swap invalidates and redraws it.

const DIMS = 4;

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-vecsample-")), "seekr.db");
}

function mkChunk(i: number): Chunk {
  return {
    relPath: `f${i}.ts`,
    absPath: `/repo/f${i}.ts`,
    language: "typescript",
    startLine: 1,
    endLine: 3,
    kind: "function_declaration",
    content: `body ${i}`,
  };
}

function blob(seed: number): Buffer {
  return Buffer.from(new Float32Array(Array.from({ length: DIMS }, (_, j) => seed + j / 10)).buffer);
}

test("no sample before anything is embedded", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "f0.ts", "h0", 1, [mkChunk(0)]);
    store.ensureVectorSample();
    assert.equal(store.getVectorSampleIds(), undefined);
  } finally {
    store.close();
  }
});

test("draws a sample once vectors exist, and repeat calls don't redraw it", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) {
      store.replaceFileChunks(repo.id, `f${i}.ts`, `h${i}`, 1, [mkChunk(i)]);
    }
    store.ensureVectorTable(DIMS, "model-a");
    for (const id of store.pendingChunkIds(repo.id)) {
      ids.push(id);
      store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob(id) }]);
    }

    store.ensureVectorSample(3);
    const first = store.getVectorSampleIds();
    assert.ok(first);
    assert.equal(first!.length, 3);
    for (const id of first!) assert.ok(ids.includes(id));

    // Repeat call is a no-op: same sample survives.
    store.ensureVectorSample(3);
    assert.deepEqual(store.getVectorSampleIds(), first);
  } finally {
    store.close();
  }
});

test("getEmbeddings returns decoded float32 vectors for sampled ids", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "f0.ts", "h0", 1, [mkChunk(0)]);
    store.ensureVectorTable(DIMS, "model-a");
    const [id] = store.pendingChunkIds(repo.id);
    store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob(7) }]);

    const vecs = store.getEmbeddings([id]);
    const v = vecs.get(id);
    assert.ok(v);
    assert.equal(v!.length, DIMS);
    assert.ok(Math.abs(v![0] - 7) < 1e-5);
  } finally {
    store.close();
  }
});

test("a model swap invalidates the stored sample", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "f0.ts", "h0", 1, [mkChunk(0)]);
    store.ensureVectorTable(DIMS, "model-a");
    const [id] = store.pendingChunkIds(repo.id);
    store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob(1) }]);
    store.ensureVectorSample();
    assert.ok(store.getVectorSampleIds());

    // Simulate a model swap the way the indexer records it: setMeta directly
    // (ensureVectorTable itself refuses a live dims mismatch, but the model
    // tag is what the sample keys off).
    store.setMeta("embedding_model", "model-b");
    assert.equal(store.getVectorSampleIds(), undefined, "stale sample no longer served under the new model tag");
  } finally {
    store.close();
  }
});
