import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, type ContractEdgeRow } from "../src/storage/store.js";
import type { Chunk } from "../src/types.js";

// Persistence for Phase 5's contract edges: written alongside the rest of a
// file's structural set, cascade-deleted with it, and queryable by the
// normalized token flow assembly groups on.

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-contracts-")), "seekr.db");
}

function mkChunk(relPath: string): Chunk {
  return { relPath, absPath: `/repo/${relPath}`, language: "protobuf", startLine: 1, endLine: 3, kind: "text", content: "irrelevant" };
}

function route(line: number, token: string, normalized: string): ContractEdgeRow {
  return { line, kind: "http_route", direction: "declares", rawToken: token, normalizedToken: normalized, confidence: 1 };
}

test("replaceFileChunks writes contract edges alongside the rest of the structural set", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("server", "/repo");
    store.replaceFileChunks(repo.id, "openapi.yaml", "h1", 1, [mkChunk("openapi.yaml")], {
      symbols: [],
      callEdges: [],
      contractEdges: [route(6, "GET /users/{id}", "GET /users/{}"), route(9, "GET /users", "GET /users")],
    });

    assert.equal(store.hasContractEdges(), true);
    const edges = store.getContractEdgesByToken("GET /users/{}");
    assert.equal(edges.length, 1);
    assert.equal(edges[0].repoName, "server");
    assert.equal(edges[0].relPath, "openapi.yaml");
    assert.equal(edges[0].line, 6);
    assert.equal(edges[0].rawToken, "GET /users/{id}");
    assert.equal(edges[0].confidence, 1);
  } finally {
    store.close();
  }
});

test("a token touched by only one repo is not a cross-repo candidate", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("server", "/repo");
    store.replaceFileChunks(repo.id, "api.proto", "h1", 1, [mkChunk("api.proto")], {
      symbols: [],
      callEdges: [],
      contractEdges: [{ line: 1, kind: "rpc_method", direction: "declares", rawToken: "Svc.Get", normalizedToken: "Svc.Get", confidence: 1 }],
    });
    assert.deepEqual(store.getCrossRepoContractTokens(), []);
  } finally {
    store.close();
  }
});

test("a token touched by two repos IS a cross-repo candidate, and both edges are returned", () => {
  const store = new Store(tmpDb());
  try {
    const server = store.upsertRepo("server", "/server");
    const client = store.upsertRepo("client", "/client");
    store.replaceFileChunks(server.id, "openapi.yaml", "h1", 1, [mkChunk("openapi.yaml")], {
      symbols: [],
      callEdges: [],
      contractEdges: [route(6, "GET /users/{id}", "GET /users/{}")],
    });
    store.replaceFileChunks(client.id, "api-client.ts", "h1", 1, [mkChunk("api-client.ts")], {
      symbols: [],
      callEdges: [],
      contractEdges: [{ ...route(12, "GET /users/:id", "GET /users/{}"), direction: "uses", confidence: 0.5 }],
    });

    const tokens = store.getCrossRepoContractTokens();
    assert.deepEqual(tokens, ["GET /users/{}"]);

    const edges = store.getContractEdgesByToken("GET /users/{}");
    assert.equal(edges.length, 2);
    const repos = edges.map((e) => e.repoName).sort();
    assert.deepEqual(repos, ["client", "server"]);
    const declared = edges.find((e) => e.direction === "declares")!;
    const used = edges.find((e) => e.direction === "uses")!;
    assert.equal(declared.repoName, "server");
    assert.equal(used.repoName, "client");
    assert.equal(used.confidence, 0.5);
  } finally {
    store.close();
  }
});

test("re-indexing a file replaces its contract edges rather than accumulating them", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("server", "/repo");
    store.replaceFileChunks(repo.id, "openapi.yaml", "h1", 1, [mkChunk("openapi.yaml")], {
      symbols: [],
      callEdges: [],
      contractEdges: [route(6, "GET /users/{id}", "GET /users/{}")],
    });
    store.replaceFileChunks(repo.id, "openapi.yaml", "h2", 2, [mkChunk("openapi.yaml")], {
      symbols: [],
      callEdges: [],
      contractEdges: [route(10, "POST /users", "POST /users")],
    });
    assert.deepEqual(store.getContractEdgesByToken("GET /users/{}"), []);
    assert.equal(store.getContractEdgesByToken("POST /users").length, 1);
  } finally {
    store.close();
  }
});

test("deleting a file cascades its contract edges", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("server", "/repo");
    store.replaceFileChunks(repo.id, "openapi.yaml", "h1", 1, [mkChunk("openapi.yaml")], {
      symbols: [],
      callEdges: [],
      contractEdges: [route(6, "GET /users/{id}", "GET /users/{}")],
    });
    assert.equal(store.hasContractEdges(), true);
    store.deleteFile(repo.id, "openapi.yaml");
    assert.equal(store.hasContractEdges(), false);
  } finally {
    store.close();
  }
});

test("removeRepo cascades contract edges too", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("server", "/repo");
    store.replaceFileChunks(repo.id, "openapi.yaml", "h1", 1, [mkChunk("openapi.yaml")], {
      symbols: [],
      callEdges: [],
      contractEdges: [route(6, "GET /users/{id}", "GET /users/{}")],
    });
    store.removeRepo(repo.id);
    assert.equal(store.hasContractEdges(), false);
  } finally {
    store.close();
  }
});

test("a file with no contract edges (ordinary code) writes none, no error", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts")], { symbols: [], callEdges: [] });
    assert.equal(store.hasContractEdges(), false);
  } finally {
    store.close();
  }
});
