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

test("per-repo samples: drawn for repos at/above the floor, empty below it, and a late repo joins on the next call", () => {
  const store = new Store(tmpDb());
  try {
    const big = store.upsertRepo("big", "/big");
    const small = store.upsertRepo("small", "/small");
    store.ensureVectorTable(DIMS, "model-a");
    for (let i = 0; i < Store.MIN_REPO_SAMPLE; i++) {
      store.replaceFileChunks(big.id, `b${i}.ts`, `hb${i}`, 1, [mkChunk(i)]);
    }
    for (let i = 0; i < 3; i++) {
      store.replaceFileChunks(small.id, `s${i}.ts`, `hs${i}`, 1, [mkChunk(i + 1000)]);
    }
    for (const id of store.pendingChunkIds(big.id)) store.insertEmbeddings([{ chunkId: id, repoId: big.id, embedding: blob(id) }]);
    for (const id of store.pendingChunkIds(small.id)) store.insertEmbeddings([{ chunkId: id, repoId: small.id, embedding: blob(id) }]);

    store.ensureVectorSample();
    const bigSample = store.getRepoVectorSampleIds(big.id);
    assert.ok(bigSample, "a repo at the floor gets its own sample");
    assert.equal(bigSample!.length, Store.MIN_REPO_SAMPLE);
    assert.equal(store.getRepoVectorSampleIds(small.id), undefined, "a repo below the floor falls back to global");
    assert.ok(store.getVectorSampleIds(), "the global sample still exists alongside");

    // A repo registered and embedded after the first draw gets a sample on
    // the next ensure call, without disturbing the existing ones.
    const late = store.upsertRepo("late", "/late");
    for (let i = 0; i < Store.MIN_REPO_SAMPLE; i++) {
      store.replaceFileChunks(late.id, `l${i}.ts`, `hl${i}`, 1, [mkChunk(i + 2000)]);
    }
    for (const id of store.pendingChunkIds(late.id)) store.insertEmbeddings([{ chunkId: id, repoId: late.id, embedding: blob(id) }]);
    store.ensureVectorSample();
    assert.ok(store.getRepoVectorSampleIds(late.id), "late repo sampled by the next call");
    assert.deepEqual(store.getRepoVectorSampleIds(big.id), bigSample, "existing per-repo sample not redrawn");
  } finally {
    store.close();
  }
});

test("a model swap invalidates per-repo samples along with the global one, and redraw covers both", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.ensureVectorTable(DIMS, "model-a");
    for (let i = 0; i < Store.MIN_REPO_SAMPLE; i++) {
      store.replaceFileChunks(repo.id, `f${i}.ts`, `h${i}`, 1, [mkChunk(i)]);
    }
    for (const id of store.pendingChunkIds(repo.id)) store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob(id) }]);
    store.ensureVectorSample();
    assert.ok(store.getRepoVectorSampleIds(repo.id));

    store.setMeta("embedding_model", "model-b");
    assert.equal(store.getRepoVectorSampleIds(repo.id), undefined, "stale per-repo sample not served under the new tag");

    // The redraw path must refresh the per-repo key too — a per-repo sample
    // drawn under the old model surviving a tag refresh would be served as
    // if current, which is the bug the shared tag check exists to prevent.
    store.ensureVectorSample();
    assert.ok(store.getVectorSampleIds());
    assert.ok(store.getRepoVectorSampleIds(repo.id), "per-repo sample redrawn under the new tag");
  } finally {
    store.close();
  }
});

test("a re-chunked repo's dead sample is redrawn instead of serving ids that resolve to nothing", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.ensureVectorTable(DIMS, "model-a");
    const embedAll = () => {
      for (const id of store.pendingChunkIds(repo.id)) {
        store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: blob(id) }]);
      }
    };
    for (let i = 0; i < Store.MIN_REPO_SAMPLE; i++) {
      store.replaceFileChunks(repo.id, `f${i}.ts`, `h${i}`, 1, [mkChunk(i)]);
    }
    embedAll();
    store.ensureVectorSample();
    const before = store.getRepoVectorSampleIds(repo.id);
    assert.ok(before);

    // Re-chunk every file: the old rows (and their vectors) are deleted and
    // new ids are inserted, so every sampled id points at a chunk that is
    // gone. The model tag is untouched — this is a plain reindex.
    for (let i = 0; i < Store.MIN_REPO_SAMPLE; i++) {
      store.replaceFileChunks(repo.id, `f${i}.ts`, `h${i}-v2`, 2, [mkChunk(i)]);
    }
    embedAll();
    assert.equal(store.getEmbeddings(before!).size, 0, "the stored sample now resolves to no vectors at all");

    store.ensureVectorSample();
    const after = store.getRepoVectorSampleIds(repo.id);
    assert.ok(after);
    assert.notDeepEqual(after, before, "dead sample redrawn");
    assert.equal(store.getEmbeddings(after!).size, after!.length, "redrawn sample resolves in full");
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
