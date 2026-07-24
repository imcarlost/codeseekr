import { test } from "node:test";
import assert from "node:assert/strict";
import { pathClass, pathWeight, classRank } from "../src/search/pathClass.js";

// Classification matrix: pins the doc/test/src decision and the doc-over-test
// precedence that both search ranking and backfill priority rely on.
const CASES: Array<[string, "src" | "test" | "doc"]> = [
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
  // A markdown file under a tests/ dir is still classified as doc (doc wins).
  ["tests/fixtures/example.md", "doc"],
];

test("pathClass classifies src/test/doc with doc winning over test", () => {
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

test("classRank orders src < test < doc for backfill priority", () => {
  assert.equal(classRank("src/a.ts"), 0);
  assert.equal(classRank("a.test.ts"), 1);
  assert.equal(classRank("README.md"), 2);
  assert.ok(classRank("src/a.ts") < classRank("a.test.ts"));
  assert.ok(classRank("a.test.ts") < classRank("README.md"));
});
