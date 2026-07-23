import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveCallee } from "../src/search/resolve.js";
import type { StoredSymbol } from "../src/types.js";

// Callee resolution preference: same file → same module (shared leading dirs)
// → repo-unique → undefined (ambiguous = external). Guards against the
// name-global misresolution PLAN Phase 0 fixes (`onAction` resolving to an
// unrelated ViewModel across the repo).

let nextId = 1;
function def(relPath: string, name = "onAction"): StoredSymbol {
  return {
    id: nextId++,
    repoId: 1,
    repoName: "app",
    relPath,
    absPath: `/repo/${relPath}`,
    name,
    namePath: name,
    kind: "function_declaration",
    language: "kotlin",
    startLine: 1,
    endLine: 10,
  };
}

test("same-file definition wins over everything", () => {
  const here = def("feature/pin/PinViewModel.kt");
  const near = def("feature/pin/PinHelper.kt");
  const far = def("feature/settings/SettingsViewModel.kt");
  assert.equal(resolveCallee([far, near, here], "feature/pin/PinViewModel.kt"), here);
});

test("same-module (most shared leading dirs) wins over cross-module", () => {
  const near = def("feature/pin/PinHelper.kt");
  const far = def("feature/settings/SettingsViewModel.kt");
  assert.equal(resolveCallee([far, near], "feature/pin/PinViewModel.kt"), near);
});

test("repo-unique definition resolves even with no shared path", () => {
  const only = def("core/util/Format.kt");
  assert.equal(resolveCallee([only], "feature/pin/PinViewModel.kt"), only);
});

test("ambiguous cross-module candidates resolve to nothing (external)", () => {
  const a = def("feature/settings/SettingsViewModel.kt");
  const b = def("feature/home/HomeViewModel.kt");
  assert.equal(resolveCallee([a, b], "core/pin/PinViewModel.kt"), undefined);
});

test("empty candidate list is external", () => {
  assert.equal(resolveCallee([], "a/b.kt"), undefined);
});
