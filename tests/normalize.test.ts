import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeToken } from "../src/search/normalize.js";

test("normalizeToken collapses different path-param syntaxes to the same route", () => {
  const variants = [
    "GET /users/{id}", // OpenAPI / Spring
    "GET /users/:id", // Express / Rails
    "GET /users/[id]", // Next.js
    "GET /users/<id>", // Flask / Django
    "GET /users/$id", // some Go routers
  ];
  const normalized = new Set(variants.map((v) => normalizeToken("http_route", v)));
  assert.equal(normalized.size, 1, `expected one normalized form, got ${[...normalized].join(", ")}`);
  assert.equal([...normalized][0], "GET /users/{}");
});

test("normalizeToken uppercases the method and strips a trailing slash (root excepted)", () => {
  assert.equal(normalizeToken("http_route", "get /users/"), "GET /users");
  assert.equal(normalizeToken("http_route", "GET /"), "GET /");
});

test("normalizeToken handles a route with multiple parameters and no method prefix", () => {
  assert.equal(normalizeToken("http_route", "/orgs/{orgId}/repos/{repoId}"), "/orgs/{}/repos/{}");
});

test("normalizeToken leaves static segments and case alone", () => {
  assert.equal(normalizeToken("http_route", "GET /api/v1/Users"), "GET /api/v1/Users");
});

test("normalizeToken on Flask's typed converter syntax", () => {
  assert.equal(normalizeToken("http_route", "GET /users/<int:id>"), "GET /users/{}");
});

test("normalizeToken on Next.js catch-all segments", () => {
  assert.equal(normalizeToken("http_route", "GET /docs/[...slug]"), "GET /docs/{}");
});

test("non-route kinds normalize to a trimmed identity, not route logic", () => {
  assert.equal(normalizeToken("rpc_method", "  UserService.GetUser  "), "UserService.GetUser");
  assert.equal(normalizeToken("graphql_op", "Query.user"), "Query.user");
  assert.equal(normalizeToken("schema_ref", "User"), "User");
});
