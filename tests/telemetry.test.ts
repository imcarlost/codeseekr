import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { interleave, logSearch, logInspect, purgeTelemetry } from "../src/telemetry.js";
import type { SearchResult } from "../src/types.js";

function tmpDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cs-telemetry-"));
}

test("interleave never swaps at prob 0", () => {
  const items = [1, 2, 3, 4, 5];
  const { items: out, swaps } = interleave(items, 0);
  assert.deepEqual(out, items);
  assert.deepEqual(swaps, []);
});

test("interleave swaps every eligible pair at prob 1, non-overlapping", () => {
  const items = [1, 2, 3, 4, 5];
  const { items: out, swaps } = interleave(items, 1);
  // Non-overlapping scan: (0,1) swap, (2,3) swap, then 4 has no partner.
  assert.deepEqual(out, [2, 1, 4, 3, 5]);
  assert.deepEqual(swaps, [
    [0, 1],
    [2, 3],
  ]);
});

test("interleave leaves a single-element (or empty) list untouched", () => {
  assert.deepEqual(interleave([1], 1).items, [1]);
  assert.deepEqual(interleave([], 1).items, []);
});

test("interleave respects a supplied rng deterministically", () => {
  const items = ["a", "b", "c"];
  // rng always below prob -> first pair swaps, second index has no partner to pair with.
  const always0 = () => 0;
  const { items: out, swaps } = interleave(items, 0.5, always0);
  assert.deepEqual(out, ["b", "a", "c"]);
  assert.deepEqual(swaps, [[0, 1]]);
});

function fakeHit(over: Partial<SearchResult> = {}): SearchResult {
  return {
    id: 1,
    repoId: 1,
    repoName: "app",
    relPath: "a.ts",
    absPath: "/app/a.ts",
    language: "typescript",
    startLine: 1,
    endLine: 3,
    kind: "function",
    content: "code",
    score: 0.5,
    ...over,
  };
}

test("logSearch appends one JSONL record and returns a search id", () => {
  const dir = tmpDataDir();
  const id = logSearch(dir, "how does auth work", "hybrid", ["app"], [fakeHit()], []);
  const lines = fs.readFileSync(path.join(dir, "telemetry.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.type, "search");
  assert.equal(record.id, id);
  assert.equal(record.query, "how does auth work");
  assert.equal(record.results.length, 1);
  assert.equal(record.results[0].rank, 1);
  assert.equal(record.results[0].chunkId, 1);
});

test("logInspect appends a record referencing the originating search id", () => {
  const dir = tmpDataDir();
  logInspect(dir, ["app#a.ts@1:foo:abcd1234"], "search-123");
  const lines = fs.readFileSync(path.join(dir, "telemetry.jsonl"), "utf8").trim().split("\n");
  const record = JSON.parse(lines[0]);
  assert.equal(record.type, "inspect");
  assert.equal(record.searchId, "search-123");
  assert.deepEqual(record.handles, ["app#a.ts@1:foo:abcd1234"]);
});

test("purgeTelemetry removes the log and reports whether one existed", () => {
  const dir = tmpDataDir();
  assert.equal(purgeTelemetry(dir), false);
  logSearch(dir, "q", "hybrid", [], [], []);
  assert.equal(fs.existsSync(path.join(dir, "telemetry.jsonl")), true);
  assert.equal(purgeTelemetry(dir), true);
  assert.equal(fs.existsSync(path.join(dir, "telemetry.jsonl")), false);
});
