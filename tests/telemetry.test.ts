import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { interleave, logSearch, logInspect, purgeTelemetry, derivePropensityWeightedPoints } from "../src/telemetry.js";
import { encodeHandle } from "../src/search/handles.js";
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

function readTelemetry(dir: string): string {
  return fs.readFileSync(path.join(dir, "telemetry.jsonl"), "utf8");
}

test("derivePropensityWeightedPoints: inspected row gets outcome 1, uninspected 0", () => {
  const dir = tmpDataDir();
  const hits = [
    fakeHit({ id: 1, relPath: "a.ts", symbol: "foo", distinctiveness: 0.9 }),
    fakeHit({ id: 2, relPath: "b.ts", symbol: "bar", distinctiveness: 0.4 }),
  ];
  const searchId = logSearch(dir, "q", "hybrid", ["app"], hits, []);
  const handle = encodeHandle({ repo: "app", relPath: "a.ts", startLine: 1, symbolPath: "foo", chunkHash8: "abcd1234" });
  logInspect(dir, [handle], searchId);

  const points = derivePropensityWeightedPoints(readTelemetry(dir), 0.1);
  assert.equal(points.length, 2);
  const inspected = points.find((p) => p.predicted === 0.9)!;
  const notInspected = points.find((p) => p.predicted === 0.4)!;
  assert.equal(inspected.outcome, 1);
  assert.equal(notInspected.outcome, 0);
});

test("derivePropensityWeightedPoints: rows with no distinctiveness carry no signal", () => {
  const dir = tmpDataDir();
  logSearch(dir, "q", "keyword", ["app"], [fakeHit({ id: 1, relPath: "a.ts", symbol: "foo" })], []);
  const points = derivePropensityWeightedPoints(readTelemetry(dir), 0.1);
  assert.deepEqual(points, []);
});

test("derivePropensityWeightedPoints: swapped rows get the swap-branch weight, unswapped the other", () => {
  const dir = tmpDataDir();
  const hits = [
    fakeHit({ id: 1, relPath: "a.ts", symbol: "foo", distinctiveness: 0.9 }),
    fakeHit({ id: 2, relPath: "b.ts", symbol: "bar", distinctiveness: 0.4 }),
    fakeHit({ id: 3, relPath: "c.ts", symbol: "baz", distinctiveness: 0.5 }),
  ];
  // Positions 0 and 1 were swapped before display; position 2 was not.
  logSearch(dir, "q", "hybrid", ["app"], hits, [[0, 1]]);

  const points = derivePropensityWeightedPoints(readTelemetry(dir), 0.1);
  const swappedA = points.find((p) => p.predicted === 0.9)!;
  const swappedB = points.find((p) => p.predicted === 0.4)!;
  const unswapped = points.find((p) => p.predicted === 0.5)!;
  assert.equal(swappedA.weight, 1 / 0.1);
  assert.equal(swappedB.weight, 1 / 0.1);
  assert.equal(unswapped.weight, 1 / (1 - 0.1));
});

test("derivePropensityWeightedPoints: an inspect with no matching searchId falls back to the most recent search", () => {
  const dir = tmpDataDir();
  logSearch(dir, "q", "hybrid", ["app"], [fakeHit({ id: 1, relPath: "a.ts", symbol: "foo", distinctiveness: 0.9 })], []);
  const handle = encodeHandle({ repo: "app", relPath: "a.ts", startLine: 1, symbolPath: "foo", chunkHash8: "abcd1234" });
  // No searchId at all — the on-disk record predates the field, or the caller never had one.
  logInspect(dir, [handle]);

  const points = derivePropensityWeightedPoints(readTelemetry(dir), 0.1);
  assert.equal(points.length, 1);
  assert.equal(points[0].outcome, 1);
});

test("derivePropensityWeightedPoints: a corrupt line is skipped, not fatal", () => {
  const dir = tmpDataDir();
  logSearch(dir, "q", "hybrid", ["app"], [fakeHit({ id: 1, relPath: "a.ts", symbol: "foo", distinctiveness: 0.9 })], []);
  fs.appendFileSync(path.join(dir, "telemetry.jsonl"), "not json\n");
  const points = derivePropensityWeightedPoints(readTelemetry(dir), 0.1);
  assert.equal(points.length, 1);
});
