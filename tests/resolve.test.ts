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

// Callability filtering (nonCallableDefTypes). The observed failure: a Swift
// repo bound 333 Swinject `register(...)` calls to
// `static let register = "Soy nuevo"` — a UI string indexed as a
// property_declaration — because the repo-unique rule never asked whether the
// candidate could be called.

function swiftDef(relPath: string, kind: string, name = "register"): StoredSymbol {
  return { ...def(relPath, name), kind, language: "swift" };
}

test("a Swift property_declaration is never a call target", () => {
  const constant = swiftDef("Constants/StartFlowConstants.swift", "property_declaration");
  assert.equal(resolveCallee([constant], "DI/DependencyInjection.swift"), undefined);
});

test("filtering runs before the uniqueness rule, so one callable candidate still resolves", () => {
  // The ordering that matters: post-filtering would see two candidates, call it
  // ambiguous, and drop a real edge. Pre-filtering leaves exactly one.
  const constant = swiftDef("Constants/StartFlowConstants.swift", "property_declaration");
  const fn = swiftDef("DI/Container.swift", "function_declaration");
  assert.equal(resolveCallee([constant, fn], "DI/DependencyInjection.swift"), fn);
});

test("a non-callable candidate cannot win the same-file rule either", () => {
  // Same file is the strongest preference, so the filter has to precede it too.
  const here = swiftDef("DI/DependencyInjection.swift", "property_declaration");
  const elsewhere = swiftDef("DI/Container.swift", "function_declaration");
  assert.equal(resolveCallee([here, elsewhere], "DI/DependencyInjection.swift"), elsewhere);
});

test("an unlisted kind stays callable (denylist, not allowlist)", () => {
  // Swift declares only property/protocol as non-callable; class_declaration is
  // absent from that set and must keep resolving. A grammar with no entry at
  // all behaves identically — that is what makes the field additive.
  const cls = swiftDef("Models/Registrar.swift", "class_declaration");
  assert.equal(resolveCallee([cls], "DI/DependencyInjection.swift"), cls);
  const unknownLang = { ...swiftDef("x/y.zig", "made_up_kind"), language: "zig" };
  assert.equal(resolveCallee([unknownLang], "DI/DependencyInjection.swift"), unknownLang);
});

test("TypeScript interfaces are filtered without disturbing function resolution", () => {
  const iface: StoredSymbol = {
    ...def("src/types.ts", "SearchParams"),
    kind: "interface_declaration",
    language: "typescript",
  };
  const fn: StoredSymbol = {
    ...def("src/search/run.ts", "SearchParams"),
    kind: "function_declaration",
    language: "typescript",
  };
  assert.equal(resolveCallee([iface], "src/cli.ts"), undefined);
  assert.equal(resolveCallee([iface, fn], "src/cli.ts"), fn);
});
