import { test } from "node:test";
import assert from "node:assert/strict";
import { pathClass, pathWeight, classRank } from "../src/search/pathClass.js";

// Classification matrix: pins the doc/test/src decision and the doc-over-test
// precedence that both search ranking and backfill priority rely on.
const CASES: Array<[string, "src" | "test" | "doc" | "vendor" | "generated"]> = [
  ["src/auth/jwt.ts", "src"],
  ["lib/server.go", "src"],
  ["README.md", "doc"],
  ["docs/guide.mdx", "doc"],
  ["notes.markdown", "doc"],
  ["CHANGES.rst", "doc"],
  ["api.adoc", "doc"],
  ["tests/auth.test.ts", "test"],
  ["src/__tests__/thing.ts", "test"],
  ["spec/models_spec.rb", "test"],
  ["foo/bar.spec.js", "test"],
  ["test/helpers.py", "test"],
  // Go's `_test.go` suffix convention.
  ["tree_test.go", "test"],
  ["pkg/handler_test.go", "test"],
  // Words merely ending in "test" are not tests.
  ["latest.ts", "src"],
  ["contest.go", "src"],
  // CamelCase test conventions: Swift/Kotlin/Java/C# name essentially every
  // test this way, and none of it matches the lower-case directory rules —
  // which meant an iOS or Android test file was ranked as implementation and
  // reported as a production caller rather than as coverage.
  ["MyApp/HomeTests/HomeDataKitMyProductsTests.swift", "test"],
  ["MyApp/HomeTests/HomeRepositoryLayoutTests.swift", "test"],
  ["app/src/androidTest/java/cl/LoginActivityTest.kt", "test"],
  ["MyApp/UITests/LoginUITests.swift", "test"],
  ["Sources/UserSpec.swift", "test"],
  ["Api.Tests/ServiceTest.cs", "test"],
  // The capital T is the whole signal, so lower-case lookalikes stay source.
  ["app/src/main/java/cl/Latest.kt", "src"],
  ["Sources/Greatest.swift", "src"],
  ["app/contest/ContestView.kt", "src"],
  ["src/protest/Protest.java", "src"],
  ["Sources/LatestNews/LatestNewsView.swift", "src"],
  // "Test" has to end the segment: source that merely starts with it is source.
  ["Sources/TestFlightConfig.swift", "src"],
  // A markdown file under a tests/ dir is still classified as doc (doc wins).
  ["tests/fixtures/example.md", "doc"],
  // vendor / generated (Phase 5): directory conventions and per-language suffixes.
  ["third_party/lib/foo.go", "vendor"],
  ["vendor/github.com/pkg/errors/errors.go", "vendor"],
  ["proto/gen/service.pb.go", "generated"],
  ["api/service_pb2.py", "generated"],
  ["api/service_pb2_grpc.py", "generated"],
  ["__generated__/schema.ts", "generated"],
  ["lib/model.g.dart", "generated"],
  // A generated file under a would-be vendor-looking name still wins on the
  // generated suffix (both are "never mistake this for hand-written code").
  ["src/client.pb.go", "generated"],
  // Words that merely contain "gen" are not generated code.
  ["src/general/helper.ts", "src"],
  ["src/generator.ts", "src"],
];

test("pathClass classifies src/test/doc/vendor/generated with doc winning over the rest", () => {
  for (const [p, expected] of CASES) {
    assert.equal(pathClass(p), expected, `${p} → ${expected}`);
  }
});

test("pathWeight damps docs and tests, leaves src at 1", () => {
  assert.equal(pathWeight("src/a.ts", 0.55, 0.7), 1);
  assert.equal(pathWeight("README.md", 0.55, 0.7), 0.55);
  assert.equal(pathWeight("a.test.ts", 0.55, 0.7), 0.7);
  // penalty of 1 disables damping
  assert.equal(pathWeight("README.md", 1, 1), 1);
});

test("classRank orders src < test < doc < vendor/generated for backfill priority", () => {
  assert.equal(classRank("src/a.ts"), 0);
  assert.equal(classRank("a.test.ts"), 1);
  assert.equal(classRank("README.md"), 2);
  assert.equal(classRank("vendor/lib/a.go"), 3);
  assert.equal(classRank("gen/schema.ts"), 3);
  assert.ok(classRank("src/a.ts") < classRank("a.test.ts"));
  assert.ok(classRank("a.test.ts") < classRank("README.md"));
  assert.ok(classRank("README.md") < classRank("vendor/lib/a.go"));
});

test("pathWeight is unchanged for vendor/generated — Phase 5 does not move ranking", () => {
  assert.equal(pathWeight("vendor/lib/a.go", 0.55, 0.7), 1);
  assert.equal(pathWeight("api/service_pb2.py", 0.55, 0.7), 1);
});
