import { test } from "node:test";
import assert from "node:assert/strict";
import { extractProtoEdges, extractGraphQLEdges, extractRouteScopeMapEdges, extractContractEdges } from "../src/chunking/contracts.js";

const PROTO_FIXTURE = `
syntax = "proto3";

package user.v1;

message GetUserRequest {
  string id = 1;
}

message GetUserResponse {
  string id = 1;
  string name = 2;
}

service UserService {
  rpc GetUser(GetUserRequest) returns (GetUserResponse);
  rpc ListUsers(ListUsersRequest) returns (ListUsersResponse);
}

message ListUsersRequest {}
message ListUsersResponse {}
`;

test("extractProtoEdges finds rpc methods scoped to their service", () => {
  const edges = extractProtoEdges(PROTO_FIXTURE);
  const rpcs = edges.filter((e) => e.kind === "rpc_method");
  assert.deepEqual(
    rpcs.map((e) => e.token),
    ["UserService.GetUser", "UserService.ListUsers"],
  );
  for (const e of rpcs) {
    assert.equal(e.direction, "declares");
    assert.equal(e.confidence, 1);
  }
});

test("extractProtoEdges finds message names as schema_ref, inside and outside service blocks", () => {
  const edges = extractProtoEdges(PROTO_FIXTURE);
  const messages = edges.filter((e) => e.kind === "schema_ref").map((e) => e.token);
  assert.deepEqual(messages, ["GetUserRequest", "GetUserResponse", "ListUsersRequest", "ListUsersResponse"]);
});

test("extractProtoEdges scopes rpc lines to the enclosing service only", () => {
  const source = `
service A {
  rpc Foo(Req) returns (Res);
}
service B {
  rpc Bar(Req) returns (Res);
}
`;
  const edges = extractProtoEdges(source).filter((e) => e.kind === "rpc_method");
  assert.deepEqual(edges.map((e) => e.token), ["A.Foo", "B.Bar"]);
});

test("extractProtoEdges on a file with no service/message yields nothing", () => {
  assert.deepEqual(extractProtoEdges("syntax = \"proto3\";\npackage empty;\n"), []);
});

const GRAPHQL_FIXTURE = `
type User {
  id: ID!
  name: String!
}

type Query {
  user(id: ID!): User
  users: [User!]!
}

type Mutation {
  createUser(name: String!): User!
}

input CreateUserInput {
  name: String!
}
`;

test("extractGraphQLEdges finds root-operation fields as graphql_op", () => {
  const edges = extractGraphQLEdges(GRAPHQL_FIXTURE);
  const ops = edges.filter((e) => e.kind === "graphql_op").map((e) => e.token);
  assert.deepEqual(ops, ["Query.user", "Query.users", "Mutation.createUser"]);
  for (const e of edges.filter((e) => e.kind === "graphql_op")) {
    assert.equal(e.direction, "declares");
  }
});

test("extractGraphQLEdges finds non-root types as schema_ref, not graphql_op", () => {
  const edges = extractGraphQLEdges(GRAPHQL_FIXTURE);
  const refs = edges.filter((e) => e.kind === "schema_ref").map((e) => e.token);
  assert.deepEqual(refs, ["User", "CreateUserInput"]);
});

test("extractGraphQLEdges does not treat Query/Mutation/Subscription themselves as schema_ref", () => {
  const edges = extractGraphQLEdges(GRAPHQL_FIXTURE);
  assert.equal(edges.some((e) => e.kind === "schema_ref" && e.token === "Query"), false);
  assert.equal(edges.some((e) => e.kind === "schema_ref" && e.token === "Mutation"), false);
});

test("extractGraphQLEdges on a schema with no root operations still finds plain types", () => {
  const edges = extractGraphQLEdges("type Foo {\n  bar: String\n}\n");
  assert.deepEqual(edges, [{ line: 1, kind: "schema_ref", direction: "declares", token: "Foo", confidence: 1 }]);
});

// ---- route -> scope maps (API gateway authorizers) ------------------------

const SCOPE_MAP = `{
  "GET:/mobile/credits-home/{version}/eligibility": "cash.out",
  "GET:/mobile/credits-home/{version}/offers": "cash.out",
  "POST:/mobile/credits-home/{version}/apply": "cash.in"
}
`;

test("extractRouteScopeMapEdges reads a route->scope map as declared http routes", () => {
  const edges = extractRouteScopeMapEdges(SCOPE_MAP);
  assert.deepEqual(
    edges.map((e) => e.token),
    [
      "GET /mobile/credits-home/{version}/eligibility",
      "GET /mobile/credits-home/{version}/offers",
      "POST /mobile/credits-home/{version}/apply",
    ],
  );
  for (const e of edges) {
    assert.equal(e.kind, "http_route");
    assert.equal(e.direction, "declares");
  }
  // Anchors point at the line the route is actually written on.
  assert.deepEqual(edges.map((e) => e.line), [2, 3, 4]);
});

test("extractRouteScopeMapEdges ignores JSON that merely contains a route-shaped key", () => {
  // One route-ish key among ordinary config is a coincidence; claiming the
  // file as a contract source would mint bogus cross-repo bridges.
  const mixed = `{
  "GET:/health": "none",
  "region": "us-east-1",
  "timeout": "30",
  "retries": "3",
  "logLevel": "debug"
}
`;
  assert.deepEqual(extractRouteScopeMapEdges(mixed), []);
});

test("extractRouteScopeMapEdges declines non-objects, malformed JSON, and empty objects", () => {
  assert.deepEqual(extractRouteScopeMapEdges("[1,2,3]"), []);
  assert.deepEqual(extractRouteScopeMapEdges("{ not json"), []);
  assert.deepEqual(extractRouteScopeMapEdges("{}"), []);
  assert.deepEqual(extractRouteScopeMapEdges('{"paths":{"/a":{}}}'), []);
});

test("extractContractEdges routes a .json scope map through, without shadowing OpenAPI", async () => {
  const fromMap = await extractContractEdges(".json", SCOPE_MAP);
  assert.equal(fromMap.length, 3);
  assert.equal(fromMap[0].kind, "http_route");

  // A real OpenAPI JSON still takes precedence over the fallback reading.
  const openapi = await extractContractEdges(
    ".json",
    JSON.stringify({ openapi: "3.0.0", paths: { "/users/{id}": { get: { summary: "get" } } } }),
  );
  assert.deepEqual(openapi.map((e) => e.token), ["GET /users/{id}"]);
});
