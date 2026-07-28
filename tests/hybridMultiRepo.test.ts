import { test } from "node:test";
import assert from "node:assert/strict";
import { HybridSearch } from "../src/search/hybrid.js";
import type { Store } from "../src/storage/store.js";
import type { EmbeddingProvider, CodeseekrConfig, Repo, StoredChunk } from "../src/types.js";

// Regression guard for cross-repo starvation: when several repos are in scope,
// a dominant repo must not exhaust the slot budget and leave others empty. The
// RRF pipeline balances this with per-repo candidate pools ranked within each
// repo, so the flat `search` path keeps every repo represented; `searchPerRepo`
// additionally returns grouped output.

const REPOS: Repo[] = [
  { id: 1, name: "android", path: "/android", addedAt: 0 },
  { id: 2, name: "ios", path: "/ios", addedAt: 0 },
];

// android (repo 1) has many strong hits; ios (repo 2) has only a couple — so in a
// shared pool android wins every slot.
const ANDROID_IDS = [1, 2, 3, 4, 5];
const IOS_IDS = [10, 11];

function chunk(id: number, repoId: number, repoName: string): StoredChunk {
  return {
    id,
    repoId,
    repoName,
    relPath: `${repoName}/Pin${id}.src`,
    absPath: `/${repoName}/Pin${id}.src`,
    language: "x",
    startLine: 1,
    endLine: 2,
    kind: "function_declaration",
    content: `chunk ${id}`,
  };
}

const CATALOG = new Map<number, StoredChunk>(
  [...ANDROID_IDS.map((id) => chunk(id, 1, "android")), ...IOS_IDS.map((id) => chunk(id, 2, "ios"))].map((c) => [
    c.id,
    c,
  ]),
);

let embedCalls = 0;

function makeSearcher(): HybridSearch {
  const idsForRepos = (repoIds?: number[]): number[] => {
    const want = repoIds ?? [1, 2];
    const a = want.includes(1) ? ANDROID_IDS : [];
    const i = want.includes(2) ? IOS_IDS : [];
    return [...a, ...i]; // android ranked first → dominates a shared pool
  };
  const fakeStore = {
    hasVectors: true, // dense arm available — no keyword-only degrade
    embeddingDims: 3, // matches the fake embedder (dims-mismatch guard)
    denseSearch: (_vec: number[], k: number, repoIds?: number[]) =>
      idsForRepos(repoIds)
        .slice(0, k)
        .map((chunkId) => ({ chunkId, distance: 0.1 })),
    bm25Search: () => [], // dense-only keeps ranking deterministic
    getChunks: (ids: number[]) => new Map(ids.map((id) => [id, CATALOG.get(id)!]).filter(([, c]) => c)),
    getVectorSampleIds: () => undefined, // no null sample — distinctiveness stays unset
    listRepos: () => REPOS,
    getRepoByName: (name: string) => REPOS.find((r) => r.name === name),
    getRepoByPath: (path: string) => REPOS.find((r) => r.path === path),
  } as unknown as Store;

  const fakeEmbedder: EmbeddingProvider = {
    name: "fake",
    model: "fake",
    dimensions: async () => 3,
    embed: async (texts: string[]) => {
      embedCalls++;
      return texts.map(() => [0, 0, 0]);
    },
  };

  const cfg = {
    search: { candidates: 50, rrfK: 60, docPenalty: 0.55, testPenalty: 0.7, maxPerFile: 2, telemetry: { enabled: false, interleaveProb: 0 } },
    embedding: { promptStyle: "plain", queryInstruction: "" },
  } as unknown as CodeseekrConfig;

  return new HybridSearch(fakeStore, fakeEmbedder, cfg);
}

test("search over multiple repos keeps the weaker repo represented (per-repo RRF pools)", async () => {
  const s = makeSearcher();
  const results = await s.search("q1", { repos: ["android", "ios"], limit: 3 });
  assert.equal(results.length, 3);
  assert.ok(
    results.some((r) => r.repoName === "ios"),
    "ios must appear — per-repo pools give its best hit rank 1 in the fusion",
  );
  assert.ok(
    results.some((r) => r.repoName === "android"),
    "android still appears — balancing is not exclusion",
  );
});

test("search with no repo filter over a multi-repo store is balanced too", async () => {
  const s = makeSearcher();
  const results = await s.search("q1", { limit: 4 });
  assert.ok(
    results.some((r) => r.repoName === "ios"),
    "unfiltered multi-repo scope must not starve the weaker repo",
  );
});

// The starvation the pools alone don't fix: when one repo's hits land in BOTH
// arms, its fused scores strictly dominate the other repo's single-arm hits,
// and a global top-N cut hands it every seed slot. The final cut interleaves
// per repo, so the weaker repo keeps its share.
test("a repo winning both arms cannot sweep every slot (per-repo interleave)", async () => {
  const androidIds = [1, 2, 3, 4, 5]; // dense-only hits
  const iosIds = [10, 11, 12, 13, 14]; // dense + BM25 hits → double RRF inflow
  const catalog = new Map<number, StoredChunk>(
    [...androidIds.map((id) => chunk(id, 1, "android")), ...iosIds.map((id) => chunk(id, 2, "ios"))].map((c) => [
      c.id,
      c,
    ]),
  );
  const fakeStore = {
    hasVectors: true,
    embeddingDims: 3,
    denseSearch: (_vec: number[], k: number, repoIds?: number[]) =>
      (repoIds?.includes(1) ? androidIds : iosIds).slice(0, k).map((chunkId) => ({ chunkId, distance: 0.1 })),
    bm25Search: (_text: string, k: number, repoIds?: number[]) =>
      repoIds?.includes(2) ? iosIds.slice(0, k).map((chunkId) => ({ chunkId, score: -1 })) : [],
    getChunks: (ids: number[]) => new Map(ids.map((id) => [id, catalog.get(id)!]).filter(([, c]) => c)),
    getVectorSampleIds: () => undefined,
    listRepos: () => REPOS,
    getRepoByName: (name: string) => REPOS.find((r) => r.name === name),
    getRepoByPath: (path: string) => REPOS.find((r) => r.path === path),
  } as unknown as Store;
  const fakeEmbedder: EmbeddingProvider = {
    name: "fake",
    model: "fake",
    dimensions: async () => 3,
    embed: async (texts: string[]) => texts.map(() => [0, 0, 0]),
  };
  const cfg = {
    search: { candidates: 50, rrfK: 60, docPenalty: 0.55, testPenalty: 0.7, maxPerFile: 2, telemetry: { enabled: false, interleaveProb: 0 } },
    embedding: { promptStyle: "plain", queryInstruction: "" },
  } as unknown as CodeseekrConfig;

  const s = new HybridSearch(fakeStore, fakeEmbedder, cfg);
  const results = await s.search("q", { repos: ["android", "ios"], limit: 4 });
  assert.equal(results.length, 4);
  assert.equal(results.filter((r) => r.repoName === "ios").length, 2);
  assert.equal(results.filter((r) => r.repoName === "android").length, 2);
  // The dominant repo still leads: interleave order follows each repo's best hit.
  assert.equal(results[0].repoName, "ios");
});

test("searchPerRepo balances results so no named repo is starved", async () => {
  embedCalls = 0;
  const s = makeSearcher();
  const grouped = await s.searchPerRepo("q1", { repos: ["android", "ios"], limit: 3 });
  assert.deepEqual(
    grouped.map((g) => g.repo.name),
    ["android", "ios"],
    "one group per named repo, in order",
  );
  assert.ok(grouped[0].results.length > 0, "android group has hits");
  assert.ok(grouped[1].results.length > 0, "ios group has hits — not starved");
  assert.ok(
    grouped[1].results.every((r) => r.repoName === "ios"),
    "each group only contains its own repo's chunks",
  );
  assert.equal(embedCalls, 1, "the query is embedded once and reused across repo passes");
});

test("searchPerRepo returns empty for unknown repos rather than searching all", async () => {
  const s = makeSearcher();
  assert.deepEqual(await s.searchPerRepo("q", { repos: ["nope"], limit: 3 }), []);
});

// --mode gates the retrievers: keyword runs BM25 only (and skips the embedder
// entirely — no model load), semantic runs dense only, hybrid runs both.
function makeModeSearcher() {
  const calls = { dense: 0, bm25: 0, embed: 0 };
  const fakeStore = {
    hasVectors: true, // dense arm available — no keyword-only degrade
    embeddingDims: 3, // matches the fake embedder (dims-mismatch guard)
    denseSearch: (_vec: number[], k: number) => {
      calls.dense++;
      return ANDROID_IDS.slice(0, k).map((chunkId) => ({ chunkId, distance: 0.1 }));
    },
    bm25Search: (_text: string, k: number) => {
      calls.bm25++;
      return IOS_IDS.slice(0, k).map((chunkId) => ({ chunkId, score: 1 }));
    },
    getChunks: (ids: number[]) => new Map(ids.map((id) => [id, CATALOG.get(id)!]).filter(([, c]) => c)),
    getVectorSampleIds: () => undefined, // no null sample — distinctiveness stays unset
    listRepos: () => REPOS,
    getRepoByName: (name: string) => REPOS.find((r) => r.name === name),
    getRepoByPath: (path: string) => REPOS.find((r) => r.path === path),
  } as unknown as Store;

  const fakeEmbedder: EmbeddingProvider = {
    name: "fake",
    model: "fake",
    dimensions: async () => 3,
    embed: async (texts: string[]) => {
      calls.embed++;
      return texts.map(() => [0, 0, 0]);
    },
  };

  const cfg = {
    search: { candidates: 50, rrfK: 60, docPenalty: 0.55, testPenalty: 0.7, maxPerFile: 2, telemetry: { enabled: false, interleaveProb: 0 } },
    embedding: { promptStyle: "plain", queryInstruction: "" },
  } as unknown as CodeseekrConfig;

  return { searcher: new HybridSearch(fakeStore, fakeEmbedder, cfg), calls };
}

// Two registered repos and no filter → per-repo pools, so each enabled
// retriever runs once per repo (2×); the embedder still runs at most once.
test("--mode keyword runs BM25 only and never loads the embedding model", async () => {
  const { searcher, calls } = makeModeSearcher();
  const results = await searcher.search("q", { mode: "keyword", limit: 5 });
  assert.equal(calls.embed, 0, "keyword mode must not call the embedder");
  assert.equal(calls.dense, 0, "keyword mode must not run dense search");
  assert.equal(calls.bm25, 2, "keyword mode runs BM25 (once per repo in scope)");
  assert.ok(results.every((r) => IOS_IDS.includes(r.id)), "results come from the BM25 arm only");
});

test("--mode semantic runs dense only and skips BM25", async () => {
  const { searcher, calls } = makeModeSearcher();
  const results = await searcher.search("q", { mode: "semantic", limit: 5 });
  assert.equal(calls.embed, 1, "semantic mode embeds the query once");
  assert.equal(calls.dense, 2, "semantic mode runs dense search (once per repo in scope)");
  assert.equal(calls.bm25, 0, "semantic mode must not run BM25");
  assert.ok(results.every((r) => ANDROID_IDS.includes(r.id)), "results come from the dense arm only");
});

test("hybrid (default) runs both retrievers", async () => {
  const { searcher, calls } = makeModeSearcher();
  await searcher.search("q", { limit: 5 });
  assert.equal(calls.dense, 2, "hybrid runs dense (once per repo in scope)");
  assert.equal(calls.bm25, 2, "hybrid runs BM25 (once per repo in scope)");
  assert.equal(calls.embed, 1, "hybrid embeds the query once");
});
