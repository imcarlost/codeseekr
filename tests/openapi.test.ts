import { test } from "node:test";
import assert from "node:assert/strict";
import { extractOpenApiJsonEdges, extractOpenApiYamlEdges, looksLikeOpenApiJson, looksLikeOpenApiYaml } from "../src/chunking/openapi.js";
import { extractContractEdges } from "../src/chunking/contracts.js";

const OPENAPI_YAML = `openapi: 3.0.0
info:
  title: User API
  version: 1.0.0
paths:
  /users/{id}:
    get:
      summary: get a user
      responses:
        '200':
          description: ok
    delete:
      summary: delete a user
  /users:
    get:
      summary: list users
    post:
      summary: create a user
components:
  schemas:
    User:
      type: object
`;

const OPENAPI_JSON = JSON.stringify({
  openapi: "3.0.0",
  info: { title: "User API", version: "1.0.0" },
  paths: {
    "/users/{id}": {
      get: { summary: "get a user" },
      delete: { summary: "delete a user" },
    },
    "/users": {
      get: { summary: "list users" },
      post: { summary: "create a user" },
    },
  },
});

test("looksLikeOpenApiYaml requires a top-level openapi/swagger version key", () => {
  assert.equal(looksLikeOpenApiYaml(OPENAPI_YAML), true);
  assert.equal(looksLikeOpenApiYaml("name: not-an-api\nversion: 1\n"), false);
  assert.equal(looksLikeOpenApiYaml("info:\n  openapi: 3.0.0\n"), false, "nested key doesn't count, only column-0");
});

test("looksLikeOpenApiJson requires an openapi/swagger version field", () => {
  assert.equal(looksLikeOpenApiJson(OPENAPI_JSON), true);
  assert.equal(looksLikeOpenApiJson(JSON.stringify({ name: "package", version: "1.0.0" })), false);
});

test("extractOpenApiYamlEdges finds one http_route edge per (method, path)", () => {
  const edges = extractOpenApiYamlEdges(OPENAPI_YAML);
  const tokens = edges.map((e) => e.token).sort();
  assert.deepEqual(tokens, ["DELETE /users/{id}", "GET /users", "GET /users/{id}", "POST /users"]);
  for (const e of edges) {
    assert.equal(e.kind, "http_route");
    assert.equal(e.direction, "declares");
    assert.equal(e.confidence, 1);
  }
});

test("extractOpenApiYamlEdges returns nothing for a non-OpenAPI yaml file", () => {
  assert.deepEqual(extractOpenApiYamlEdges("name: ci\non:\n  push:\n    branches: [main]\n"), []);
});

test("extractOpenApiJsonEdges finds one http_route edge per (method, path)", async () => {
  const edges = await extractOpenApiJsonEdges(OPENAPI_JSON);
  const tokens = edges.map((e) => e.token).sort();
  assert.deepEqual(tokens, ["DELETE /users/{id}", "GET /users", "GET /users/{id}", "POST /users"]);
  for (const e of edges) {
    assert.equal(e.kind, "http_route");
    assert.equal(e.direction, "declares");
    assert.ok(e.line > 0);
  }
});

test("extractOpenApiJsonEdges returns nothing for a plain (non-OpenAPI) JSON file", async () => {
  assert.deepEqual(await extractOpenApiJsonEdges(JSON.stringify({ name: "pkg", version: "1.0.0" })), []);
});

test("a path with no recognized HTTP methods still yields a route-only edge", () => {
  const yaml = `openapi: 3.0.0\npaths:\n  /webhook:\n    $ref: '#/components/webhook'\n`;
  const edges = extractOpenApiYamlEdges(yaml);
  assert.deepEqual(edges, [{ line: 3, kind: "http_route", direction: "declares", token: "/webhook", confidence: 1 }]);
});

test("extractContractEdges dispatches by extension and no-ops on unrecognized ones", async () => {
  assert.deepEqual(await extractContractEdges(".ts", "const x = 1;"), []);
  assert.equal((await extractContractEdges(".json", OPENAPI_JSON)).length, 4);
  assert.equal((await extractContractEdges(".yaml", OPENAPI_YAML)).length, 4);
  assert.equal((await extractContractEdges(".yml", OPENAPI_YAML)).length, 4);
});

test("extractContractEdges never throws on malformed input", async () => {
  await assert.doesNotReject(extractContractEdges(".json", "{not valid json"));
  await assert.doesNotReject(extractContractEdges(".proto", "service {{{{"));
});
