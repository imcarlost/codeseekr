import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { similarSearch, resolveTarget, SimilarUnavailableError } from "../src/search/similar.js";
import { dupesReport, addedBlocks } from "../src/search/dupes.js";
import type { Chunk, EmbeddingProvider, CodeseekrConfig } from "../src/types.js";

// Phase 2 moat verbs: `similar` (search by example, dense-only, self-excluded)
// and `dupes` (batch near-neighbor scan + unified-diff hook). Vectors are
// hand-planted so similarities are exact and deterministic.

const DIMS = 3;

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-sim-")), "seekr.db");
}

function mkChunk(relPath: string, startLine: number, symbol: string, content = `body of ${symbol} with enough characters to matter for real`): Chunk {
  return {
    relPath,
    absPath: `/repo/${relPath}`,
    language: "kotlin",
    startLine,
    endLine: startLine + 8,
    symbol,
    kind: "function_declaration",
    content,
  };
}

function vecBlob(v: number[]): Buffer {
  return Buffer.from(new Float32Array(v).buffer);
}

const cfg = {
  embedding: { promptStyle: "plain", queryInstruction: "", similarInstruction: "" },
  search: { maxPerFile: 2 },
} as unknown as CodeseekrConfig;

function fakeEmbedder(vec: number[]): EmbeddingProvider {
  return {
    name: "fake",
    model: "fake",
    dimensions: async () => DIMS,
    embed: async (texts: string[]) => texts.map(() => vec),
  };
}

/** Two repos: android (2 files) and ios (1 file), with hand-planted vectors. */
function seeded(): { store: Store; ids: Record<string, number> } {
  const store = new Store(tmpDb());
  const android = store.upsertRepo("android", "/repo-android");
  const ios = store.upsertRepo("ios", "/repo-ios");
  store.ensureVectorTable(DIMS, "fake");

  const put = (repoId: number, relPath: string, chunk: Chunk, v: number[]): number => {
    store.replaceFileChunks(repoId, relPath, `h-${relPath}`, 1, [chunk], { symbols: [], callEdges: [] });
    const id = (store.db.prepare("SELECT id FROM chunks WHERE repo_id = ? AND rel_path = ?").get(repoId, relPath) as { id: number }).id;
    store.insertEmbeddings([{ chunkId: id, repoId, embedding: vecBlob(v) }]);
    return id;
  };

  const ids: Record<string, number> = {};
  ids.pinA = put(android.id, "pin/PinCheck.kt", mkChunk("pin/PinCheck.kt", 10, "isPinBlocked"), [1, 0, 0]);
  ids.pinCopy = put(android.id, "settings/PinCheckCopy.kt", mkChunk("settings/PinCheckCopy.kt", 10, "isPinBlockedCopy"), [0.999, 0.02, 0]);
  ids.pinIos = put(ios.id, "Pin/PinChecker.swift", mkChunk("Pin/PinChecker.swift", 5, "isPinBlocked"), [0.97, 0.1, 0.05]);
  return { store, ids };
}

test("similar: returns the vector neighborhood, dense-only, above the threshold", async () => {
  const { store } = seeded();
  try {
    const hits = await similarSearch(store, fakeEmbedder([1, 0, 0]), cfg, { text: "fun isPinBlocked()" }, { limit: 5, threshold: 0.5 });
    assert.ok(hits.length >= 2, `expected neighbors, got ${hits.length}`);
    assert.equal(hits[0].relPath, "pin/PinCheck.kt");
    assert.ok(hits[0].similarity > 0.999, "exact-direction vector similarity ~1");
    assert.ok(hits.every((h) => h.similarity >= 0.5));
  } finally {
    store.close();
  }
});

test("similar: excludes the input's own chunk (file:lines self-exclusion)", async () => {
  const { store } = seeded();
  try {
    const hits = await similarSearch(
      store,
      fakeEmbedder([1, 0, 0]),
      cfg,
      { text: "whatever", source: { repoId: 1, relPath: "pin/PinCheck.kt", startLine: 10, endLine: 18 } },
      { limit: 5, threshold: 0.5 },
    );
    assert.ok(!hits.some((h) => h.relPath === "pin/PinCheck.kt"), "the source chunk itself must not be returned");
    assert.ok(hits.some((h) => h.relPath === "settings/PinCheckCopy.kt"), "true neighbors survive");
  } finally {
    store.close();
  }
});

test("similar: cross-platform twins — restrict to the other repo", async () => {
  const { store } = seeded();
  try {
    const hits = await similarSearch(store, fakeEmbedder([1, 0, 0]), cfg, { text: "kotlin pin check" }, { limit: 5, repos: ["ios"], threshold: 0.5 });
    assert.ok(hits.length === 1 && hits[0].repoName === "ios", "only the twin repo's neighborhood");
    assert.equal(hits[0].relPath, "Pin/PinChecker.swift");
  } finally {
    store.close();
  }
});

test("similar: keyword-only index raises SimilarUnavailableError", async () => {
  const store = new Store(tmpDb());
  try {
    store.upsertRepo("x", "/x");
    await assert.rejects(
      () => similarSearch(store, fakeEmbedder([1, 0, 0]), cfg, { text: "x" }, {}),
      SimilarUnavailableError,
    );
  } finally {
    store.close();
  }
});

test("resolveTarget: repo-relative paths resolve against registered repo roots", () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-repo-"));
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "src", "a.kt"), "line1\nline2\nline3\n");
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", repoDir);
    const t = resolveTarget(store, "src/a.kt:1-2", "/nonexistent-cwd");
    assert.equal(t.repoId, repo.id);
    assert.equal(t.relPath, "src/a.kt");
    assert.equal(t.startLine, 1);
    assert.equal(t.endLine, 2);
    assert.throws(() => resolveTarget(store, "nope/missing.kt", "/nonexistent-cwd"), /cannot resolve/);
  } finally {
    store.close();
  }
});

test("dupes: near-identical src chunks pair up; same repo = duplicate, cross repo = twin", () => {
  const { store } = seeded();
  try {
    const pairs = dupesReport(store, { threshold: 0.9, limit: 10 });
    assert.ok(pairs.length >= 2, `expected at least dupe+twin, got ${pairs.length}`);
    const dupe = pairs.find((p) => p.kind === "duplicate");
    assert.ok(dupe, "same-repo near-identical pair reported as duplicate");
    assert.ok(dupe.similarity > 0.99);
    const twin = pairs.find((p) => p.kind === "twin");
    assert.ok(twin, "cross-repo pair reported as twin");
    assert.ok(pairs[0].similarity >= pairs[pairs.length - 1].similarity, "sorted by similarity desc");
  } finally {
    store.close();
  }
});

test("addedBlocks: parses unified diffs into substantial added-line blocks", () => {
  const diff = `diff --git a/src/retry.kt b/src/retry.kt
--- a/src/retry.kt
+++ b/src/retry.kt
@@ -10,3 +10,9 @@ class Retry {
 fun existing() {}
+fun retryWithBackoff(times: Int, block: () -> Unit) {
+    repeat(times) {
+        runCatching(block).onSuccess { return }
+        Thread.sleep(backoffMs(it))
+    }
+}
 fun tail() {}
@@ -30,2 +36,3 @@
 context
+val tiny = 1
 more
`;
  const blocks = addedBlocks(diff);
  assert.equal(blocks.length, 1, "the one-liner is filtered as noise");
  assert.equal(blocks[0].file, "src/retry.kt");
  assert.equal(blocks[0].startLine, 11);
  assert.equal(blocks[0].endLine, 16);
  assert.ok(blocks[0].text.includes("retryWithBackoff"));
});
