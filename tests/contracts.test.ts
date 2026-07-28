import { test } from "node:test";
import assert from "node:assert/strict";
import { extractProtoEdges, extractGraphQLEdges } from "../src/chunking/contracts.js";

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
