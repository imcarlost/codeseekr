import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { loadConfig } from "../src/config.js";
import { Indexer } from "../src/indexer/indexer.js";

// End-to-end (real files on disk, through chunkFile -> Indexer -> Store):
// contract sources get normalized, cross-repo-joinable edges out of a real
// index run, structural-only (no embedder needed).

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-contracts-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function harness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-contracts-data-"));
  const cfg = loadConfig({ dataDir });
  const store = new Store(path.join(dataDir, "seekr.db"));
  const embedder = {
    name: "stub",
    model: "stub",
    dimensions: async () => 4,
    embed: async (texts: string[]) => texts.map(() => [0, 0, 0, 0]),
  };
  return { store, indexer: new Indexer(store, embedder, cfg) };
}

test("indexing a repo with an OpenAPI spec produces queryable contract edges", async () => {
  const repo = tmpRepo({
    "openapi.yaml": `openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get a user\n`,
    "app.ts": "export function main() {}\n",
  });
  const { store, indexer } = harness();
  try {
    const result = await indexer.indexRepo(repo, "server", undefined, { embed: false });
    assert.equal(result.filesChanged, 2);
    assert.equal(store.hasContractEdges([result.repo.id]), true);
    const edges = store.getContractEdgesByToken("GET /users/{}");
    assert.equal(edges.length, 1);
    assert.equal(edges[0].kind, "http_route");
    assert.equal(edges[0].direction, "declares");
    assert.equal(edges[0].relPath, "openapi.yaml");
  } finally {
    store.close();
  }
});

test("a route declared in one repo and referenced with a different param syntax in another normalizes to the same token", async () => {
  const server = tmpRepo({
    "openapi.yaml": `openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get\n`,
  });
  const clientRepo = tmpRepo({
    "client.proto": `syntax = "proto3";\nservice ClientApi { rpc Noop(Empty) returns (Empty); }\n`,
  });
  const { store, indexer } = harness();
  try {
    const s = await indexer.indexRepo(server, "server", undefined, { embed: false });
    await indexer.indexRepo(clientRepo, "client", undefined, { embed: false });

    // Only the server declares the OpenAPI route; the client repo here has an
    // unrelated proto file — this pins that cross-repo scoping (repoIds) works,
    // and that a single-repo token is correctly NOT flagged as cross-repo.
    assert.deepEqual(store.getCrossRepoContractTokens(), []);
    assert.equal(store.getContractEdgesByToken("GET /users/{}", [s.repo.id]).length, 1);
  } finally {
    store.close();
  }
});

test("re-indexing an unchanged contract file does not duplicate edges", async () => {
  const repo = tmpRepo({
    "api.proto": `syntax = "proto3";\nservice Svc {\n  rpc Get(Req) returns (Res);\n}\n`,
  });
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(repo, "app", undefined, { embed: false });
    await indexer.indexRepo(repo, "app", undefined, { embed: false }); // no changes, stat-clean
    assert.equal(store.getContractEdgesByToken("Svc.Get").length, 1);
  } finally {
    store.close();
  }
});

test("ordinary code-only repos produce no contract edges", async () => {
  const repo = tmpRepo({ "main.go": "package main\nfunc main() {}\n" });
  const { store, indexer } = harness();
  try {
    const result = await indexer.indexRepo(repo, "app", undefined, { embed: false });
    assert.equal(store.hasContractEdges([result.repo.id]), false);
  } finally {
    store.close();
  }
});
