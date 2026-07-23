import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EmbeddingProvider } from "../src/index.js";
import { Codeseekr } from "../src/index.js";
import { Store } from "../src/storage/store.js";
import { loadConfig } from "../src/config.js";
import { Indexer } from "../src/indexer/indexer.js";

// The (mtime, size) stat fast path: a no-op reindex must not re-read file
// contents. The proof pattern used throughout: corrupt the stored hash in the
// DB — if a run still reports the file unchanged, the hash was never
// recomputed, so the file was never read.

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

const FN_A = `export function alpha(x: number): number {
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

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-statfast-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function harness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-statfast-data-"));
  const store = new Store(path.join(dataDir, "seekr.db"));
  return { store, indexer: new Indexer(store, stubEmbedder, loadConfig({ dataDir })) };
}

/** Backdate every file's mtime so the racily-clean guard trusts stat. */
function backdate(repo: string, msAgo = 10_000): void {
  const when = new Date(Date.now() - msAgo);
  for (const f of fs.readdirSync(repo, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) fs.utimesSync(path.join(f.parentPath, f.name), when, when);
  }
}

test("stat-clean files are trusted without being read (hash never recomputed)", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "b.ts": FN_B });
  backdate(repo);
  const { store, indexer } = harness();
  try {
    const first = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.equal(first.filesChanged, 2);
    const sizes = store.db.prepare("SELECT size FROM files").all() as { size: number | null }[];
    assert.ok(sizes.every((r) => typeof r.size === "number" && r.size > 0), "size column populated");

    // Poison the stored hashes: only a run that skips hashing stays quiet.
    store.db.prepare("UPDATE files SET hash = 'poisoned'").run();
    const second = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.equal(second.filesChanged, 0, "stat fast path skipped both files without reading them");
    assert.equal(
      (store.db.prepare("SELECT COUNT(*) AS n FROM files WHERE hash = 'poisoned'").get() as { n: number }).n,
      2,
      "hashes untouched — files never re-read",
    );

    // force bypasses the fast path and repairs the poisoned hashes.
    const forced = await indexer.indexRepo(repo, "demo", undefined, { embed: false, force: true });
    assert.equal(forced.filesChanged, 2);
  } finally {
    store.close();
  }
});

test("touched-but-identical file hashes once, backfills stat, then fast-paths", async () => {
  const repo = tmpRepo({ "a.ts": FN_A });
  backdate(repo);
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    const before = store.db.prepare("SELECT mtime FROM files").get() as { mtime: number };

    // Touch: new mtime (outside the racy window), identical content.
    const touched = new Date(Date.now() - 5000);
    fs.utimesSync(path.join(repo, "a.ts"), touched, touched);
    const second = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.equal(second.filesChanged, 0, "identical content not re-chunked");
    const after = store.db.prepare("SELECT mtime FROM files").get() as { mtime: number };
    assert.notEqual(after.mtime, before.mtime, "stat row refreshed via updateFileStat");

    // Fast path now engages: a poisoned hash goes unnoticed on the next run.
    store.db.prepare("UPDATE files SET hash = 'poisoned'").run();
    const third = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.equal(third.filesChanged, 0, "third run trusts the refreshed stat");
  } finally {
    store.close();
  }
});

test("legacy rows (NULL size) hash once and backfill; content changes are still caught", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "b.ts": FN_B });
  backdate(repo);
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    // Simulate an index built before the size column existed.
    store.db.prepare("UPDATE files SET size = NULL").run();

    const upgraded = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.equal(upgraded.filesChanged, 0, "hash proves both unchanged");
    const sizes = store.db.prepare("SELECT size FROM files").all() as { size: number | null }[];
    assert.ok(sizes.every((r) => typeof r.size === "number"), "sizes backfilled by the confirm pass");

    // A real edit (different size + mtime) must still re-chunk.
    fs.writeFileSync(path.join(repo, "a.ts"), FN_A + "\nexport const extra = 1;\n");
    const edited = await indexer.indexRepo(repo, "demo", undefined, { embed: false });
    assert.equal(edited.filesChanged, 1, "edited file re-chunked");
  } finally {
    store.close();
  }
});

test("checkRepo uses the fast path read-only and still counts real drift", async () => {
  const repo = tmpRepo({ "a.ts": FN_A, "b.ts": FN_B });
  backdate(repo);
  const { store, indexer } = harness();
  try {
    const r = await indexer.indexRepo(repo, "demo", undefined, { embed: false });

    // Clean: nothing changed, and stat-clean files are not hashed (poison test).
    store.db.prepare("UPDATE files SET hash = 'poisoned' WHERE rel_path = 'a.ts'").run();
    let drift = indexer.checkRepo(r.repo);
    assert.equal(drift.changed, 0, "stat-clean file trusted without hashing");

    // New file + edited file + deleted file all count. (a.ts's poisoned hash
    // stays: the edit bumps its mtime, so it gets hashed and counted anyway.)
    fs.writeFileSync(path.join(repo, "c.ts"), FN_A);
    fs.writeFileSync(path.join(repo, "a.ts"), FN_A + "// edited\n");
    fs.unlinkSync(path.join(repo, "b.ts"));
    drift = indexer.checkRepo(r.repo);
    assert.equal(drift.changed, 2, "new + edited");
    assert.equal(drift.deleted, 1, "deleted");
  } finally {
    store.close();
  }
});

test("refreshIndex captures per-repo failures instead of throwing", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-statfast-seekr-"));
  const repoA = tmpRepo({ "a.ts": FN_A });
  const repoB = tmpRepo({ "b.ts": FN_B });
  const seekr = new Codeseekr({ dataDir });
  try {
    await seekr.indexRepo(repoA, { embed: false });
    await seekr.indexRepo(repoB, { embed: false });

    // repoB's path disappears (moved project): its failure must not block repoA.
    fs.rmSync(repoB, { recursive: true, force: true });
    const { results, errors } = await seekr.refreshIndex({ embed: false });
    assert.equal(results.length, 1, "the healthy repo refreshed");
    assert.equal(results[0].repo.name, path.basename(repoA));
    assert.equal(errors.length, 1, "the broken repo reported, not thrown");
    assert.equal(errors[0].repo, path.basename(repoB));
    assert.match(errors[0].error, /Not a directory/);
  } finally {
    seekr.close();
  }
});
