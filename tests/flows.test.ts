import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { loadConfig } from "../src/config.js";
import { Indexer } from "../src/indexer/indexer.js";
import { assembleFlows, needlesFor } from "../src/search/flows.js";

test("needlesFor splits a multi-param route into every static segment", () => {
  assert.deepEqual(needlesFor("http_route", "GET /orgs/{}/repos/{}"), ["/orgs/", "/repos/"]);
});

test("needlesFor on a single-param route", () => {
  assert.deepEqual(needlesFor("http_route", "GET /users/{}"), ["/users/"]);
});

test("needlesFor on a route with no method prefix", () => {
  assert.deepEqual(needlesFor("http_route", "/users/{}"), ["/users/"]);
});

test("needlesFor on rpc/graphql tokens uses the leaf identifier", () => {
  assert.deepEqual(needlesFor("rpc_method", "UserService.GetUser"), ["GetUser"]);
  assert.deepEqual(needlesFor("graphql_op", "Query.user"), ["user"]);
  assert.deepEqual(needlesFor("schema_ref", "User"), ["User"]);
});

// ---- end-to-end: real Store + Indexer, a genuine cross-repo scenario ------

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-flows-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function harness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-flows-data-"));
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

test("a route declared in one repo and referenced in another assembles into a cross-repo flow", async () => {
  const server = tmpRepo({
    "openapi.yaml": `openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get a user\n`,
  });
  const client = tmpRepo({
    "api.ts": `export function getUser(id: string) {\n  return fetch("/users/" + id);\n}\n`,
  });
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(server, "server", undefined, { embed: false });
    await indexer.indexRepo(client, "client", undefined, { embed: false });

    const flows = assembleFlows(store);
    assert.equal(flows.length, 1);
    const flow = flows[0];
    assert.equal(flow.handle, "GET /users/{}");
    assert.equal(flow.kind, "http_route");
    assert.deepEqual(flow.repos, ["client", "server"]);
    assert.equal(flow.declares.length, 1);
    assert.equal(flow.declares[0].repo, "server");
    assert.equal(flow.declares[0].direction, "declares");
    assert.equal(flow.uses.length, 1);
    assert.equal(flow.uses[0].repo, "client");
    assert.equal(flow.uses[0].relPath, "api.ts");
    assert.equal(flow.uses[0].direction, "uses");
    assert.ok(flow.uses[0].confidence < flow.declares[0].confidence, "an inferred use is less confident than a declaration");
  } finally {
    store.close();
  }
});

test("a route declared but never referenced anywhere else produces no flow (single-repo)", async () => {
  const server = tmpRepo({
    "openapi.yaml": `openapi: 3.0.0\npaths:\n  /internal/health:\n    get:\n      summary: health check\n`,
  });
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(server, "server", undefined, { embed: false });
    assert.deepEqual(assembleFlows(store), []);
  } finally {
    store.close();
  }
});

test("assembleFlows scopes to the given repo names", async () => {
  const server = tmpRepo({ "openapi.yaml": `openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get\n` });
  const client = tmpRepo({ "api.ts": `export function getUser(id: string) {\n  return fetch("/users/" + id);\n}\n` });
  const other = tmpRepo({ "unrelated.ts": `export const x = 1;\n` });
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(server, "server", undefined, { embed: false });
    await indexer.indexRepo(client, "client", undefined, { embed: false });
    await indexer.indexRepo(other, "other", undefined, { embed: false });

    assert.equal(assembleFlows(store, { repos: ["server", "client"] }).length, 1);
    assert.equal(assembleFlows(store, { repos: ["other"] }).length, 0);
  } finally {
    store.close();
  }
});

test("an authorizer scope map bridges to the client that calls the route", async () => {
  // The real shape this was built for: an API-gateway authorizer enumerates
  // its routes in a scope map, and a mobile client calls one of them. Neither
  // repo has an OpenAPI spec, so before scope maps were a contract source this
  // pairing was invisible to flows and fell back to embedding similarity
  // between a config file and application code — which does not clear the bar.
  const authorizer = tmpRepo({
    "src/scopes/credits-domain.json": `{
  "GET:/mobile/credits-home/{version}/eligibility": "cash.out",
  "GET:/mobile/credits-home/{version}/offers": "cash.out"
}
`,
  });
  const client = tmpRepo({
    "HomeRepository.ts": `export class HomeRepository {
  getEligibility(version: string) {
    return this.http.get("/mobile/credits-home/" + version + "/eligibility");
  }
}
`,
  });
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(authorizer, "authorizer", undefined, { embed: false });
    await indexer.indexRepo(client, "client", undefined, { embed: false });

    const flows = assembleFlows(store);
    const eligibility = flows.find((f) => f.handle === "GET /mobile/credits-home/{}/eligibility");
    assert.ok(eligibility, `expected the eligibility bridge, got ${flows.map((f) => f.handle).join(", ")}`);
    assert.deepEqual(eligibility.repos, ["authorizer", "client"]);
    assert.equal(eligibility.declares[0].repo, "authorizer");
    assert.equal(eligibility.declares[0].relPath, "src/scopes/credits-domain.json");
    assert.equal(eligibility.uses[0].repo, "client");

    // The unreferenced sibling route stays single-repo, so it is not a flow.
    assert.equal(flows.some((f) => f.handle === "GET /mobile/credits-home/{}/offers"), false);
  } finally {
    store.close();
  }
});

test("a needle survives a crowded candidate pool (no truncation before the substring test)", async () => {
  // The bug this guards: the exact-substring test used to run over a capped,
  // unordered slice of FTS candidates, so a needle that IS in the index
  // returned nothing whenever its chunk fell outside the first N rows. It only
  // shows up at scale — a two-file fixture never fills the cap — which is why
  // the flows tests above stayed green while real multi-repo indexes silently
  // lost the `uses` side of every hyphenated route.
  const decoys: Record<string, string> = {};
  for (let i = 0; i < 140; i++) {
    decoys[`decoy${i}.ts`] = `export function credits${i}() {\n  return "credits balance ${i} for the account";\n}\n`;
  }
  decoys["scopes.json"] = `{\n  "GET:/mobile/credits-home/{version}/eligibility": "cash.out"\n}\n`;

  const repo = tmpRepo(decoys);
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(repo, "api", undefined, { embed: false });

    // "credits" alone matches every decoy; only scopes.json has "credits-home".
    const crowd = store.findChunksContainingAll(["credits"], { limit: 20 });
    assert.ok(crowd.length > 0, "the crowd exists");

    const hits = store.findChunksContainingAll(["credits-home"], { limit: 20 });
    assert.equal(hits.length, 1, "the needle is found despite the crowd");
    assert.equal(hits[0].relPath, "scopes.json");

    // Multi-segment needles (what needlesFor emits for a real route) too.
    const multi = store.findChunksContainingAll(["/mobile/credits-home/", "/eligibility"], { limit: 20 });
    assert.equal(multi.length, 1);
    assert.equal(multi[0].relPath, "scopes.json");

    // A needle that is genuinely absent still returns nothing.
    assert.deepEqual(store.findChunksContainingAll(["credits-elsewhere"], { limit: 20 }), []);
  } finally {
    store.close();
  }
});

test("ranking: a route referenced from two client repos outranks one referenced from only one", async () => {
  const server = tmpRepo({
    "openapi.yaml": `openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get\n  /orders/{id}:\n    get:\n      summary: get\n`,
  });
  const clientA = tmpRepo({ "a.ts": `export function getUserA(id: string) {\n  return fetch("/users/" + id);\n}\n` });
  const clientB = tmpRepo({ "b.ts": `export function getUserB(id: string) {\n  return fetch("/users/" + id);\n}\n` });
  const { store, indexer } = harness();
  try {
    await indexer.indexRepo(server, "server", undefined, { embed: false });
    await indexer.indexRepo(clientA, "clientA", undefined, { embed: false });
    await indexer.indexRepo(clientB, "clientB", undefined, { embed: false });

    const flows = assembleFlows(store);
    assert.equal(flows.length, 1); // /orders/{id} has no referencing repo, stays single-repo
    assert.equal(flows[0].handle, "GET /users/{}");
    assert.deepEqual(flows[0].repos, ["clientA", "clientB", "server"]);
  } finally {
    store.close();
  }
});
