import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// The bench lib is plain ESM .mjs; import it directly.
import {
  parseExpected,
  leafSymbol,
  resultMatches,
  firstMatchRank,
  recallAtK,
  reciprocalRank,
  aggregate,
  compareToBaseline,
  TOLERANCE,
} from "../bench/lib/metrics.mjs";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

test("parseExpected splits path:leafSymbol only for identifier tails", () => {
  assert.deepEqual(parseExpected("src/click/core.py"), { path: "src/click/core.py" });
  assert.deepEqual(parseExpected("src/click/core.py:invoke"), { path: "src/click/core.py", symbol: "invoke" });
  // a trailing non-identifier (e.g. a line range) is not treated as a symbol
  assert.deepEqual(parseExpected("a/b.ts:10-20"), { path: "a/b.ts:10-20" });
});

test("leafSymbol takes the last dotted segment", () => {
  assert.equal(leafSymbol("A.b.c"), "c");
  assert.equal(leafSymbol("standalone"), "standalone");
  assert.equal(leafSymbol(undefined), undefined);
});

test("resultMatches honors path and optional leaf symbol", () => {
  const r = { relPath: "src/click/core.py", symbol: "Context.invoke" };
  assert.ok(resultMatches(r, "src/click/core.py"));
  assert.ok(resultMatches(r, "src/click/core.py:invoke"));
  assert.ok(!resultMatches(r, "src/click/core.py:missing"));
  assert.ok(!resultMatches(r, "src/click/other.py"));
});

test("firstMatchRank returns 1-based rank of first ANY match, 0 if none", () => {
  const results = [
    { relPath: "a.py", symbol: "x" },
    { relPath: "b.py", symbol: "y" },
    { relPath: "c.py", symbol: "z" },
  ];
  assert.equal(firstMatchRank(results, ["b.py"]), 2);
  assert.equal(firstMatchRank(results, ["c.py:z", "b.py"]), 2, "any expected counts; earliest wins");
  assert.equal(firstMatchRank(results, ["nope.py"]), 0);
});

test("recallAtK cuts off at k; reciprocalRank uses full list", () => {
  const results = [
    { relPath: "a.py" },
    { relPath: "b.py" },
    { relPath: "c.py" },
  ];
  assert.equal(recallAtK(results, ["c.py"], 2), 0, "c is at rank 3, outside k=2");
  assert.equal(recallAtK(results, ["c.py"], 3), 1);
  assert.equal(reciprocalRank(results, ["c.py"]), 1 / 3);
  assert.equal(reciprocalRank(results, ["nope"]), 0);
});

test("aggregate computes overall + per-category + per-repo", () => {
  const outcomes = [
    { category: "semantic", repo: "click", recall: 1, rr: 1 },
    { category: "semantic", repo: "click", recall: 0, rr: 0 },
    { category: "exact", repo: "gin", recall: 1, rr: 0.5 },
  ];
  const agg = aggregate(outcomes);
  assert.equal(agg.overall.n, 3);
  assert.equal(agg.overall.recallAtK.toFixed(3), (2 / 3).toFixed(3));
  assert.equal(agg.byCategory.semantic.recallAtK, 0.5);
  assert.equal(agg.byRepo.gin.mrr, 0.5);
});

test("compareToBaseline: passes at the tolerance edge, fails just beyond", () => {
  const baseline = { overall: { recallAtK: 0.8, mrr: 0.7 } };
  // exactly at the edge (drop == tolerance) → still OK (strict <)
  const edge = { overall: { recallAtK: 0.8 - TOLERANCE.metric, mrr: 0.7 } };
  assert.equal(compareToBaseline(edge, baseline).ok, true);
  // just beyond → regression
  const beyond = { overall: { recallAtK: 0.8 - TOLERANCE.metric - 0.001, mrr: 0.7 } };
  const res = compareToBaseline(beyond, baseline);
  assert.equal(res.ok, false);
  assert.match(res.regressions[0], /recall@k/);
});

test("compareToBaseline: structural golden pass→fail always regresses", () => {
  const baseline = { overall: { recallAtK: 1, mrr: 1 }, golden: { "g1": true } };
  const run = { overall: { recallAtK: 1, mrr: 1 }, golden: { "g1": false } };
  const res = compareToBaseline(run, baseline);
  assert.equal(res.ok, false);
  assert.match(res.regressions[0], /g1.*pass → fail/);
  // fail→pass is fine
  assert.equal(compareToBaseline({ overall: baseline.overall, golden: { g1: true } }, { ...baseline, golden: { g1: false } }).ok, true);
});

test("compareToBaseline: phase-1 time regression beyond 30% fails", () => {
  const baseline = { overall: { recallAtK: 1, mrr: 1 }, phase1Ms: 1000 };
  assert.equal(compareToBaseline({ overall: baseline.overall, phase1Ms: 1300 }, baseline).ok, true, "at +30% edge");
  assert.equal(compareToBaseline({ overall: baseline.overall, phase1Ms: 1301 }, baseline).ok, false, "beyond +30%");
});

test("compareToBaseline: no baseline → always ok (new metric can't regress)", () => {
  assert.equal(compareToBaseline({ overall: { recallAtK: 0, mrr: 0 } }, undefined).ok, true);
});

// Schema validation of the committed queries/golden files — shape only, no network.
test("queries/*.json have the required shape", () => {
  const dir = path.join(root, "bench", "queries");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 1, "at least one query file");
  for (const f of files) {
    const arr = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    assert.ok(Array.isArray(arr), `${f} is an array`);
    const ids = new Set();
    for (const q of arr) {
      assert.ok(typeof q.id === "string" && q.id, `${f}: id`);
      assert.ok(!ids.has(q.id), `${f}: duplicate id ${q.id}`);
      ids.add(q.id);
      assert.ok(["semantic", "exact", "structural-adjacent", "mixed"].includes(q.category), `${f}: ${q.id} category`);
      assert.ok(typeof q.query === "string" && q.query, `${f}: ${q.id} query`);
      assert.ok(Array.isArray(q.expected) && q.expected.length >= 1, `${f}: ${q.id} expected`);
      for (const e of q.expected) assert.ok(typeof e === "string" && e, `${f}: ${q.id} expected entry`);
    }
  }
});

test("golden/*.json have the required shape", () => {
  const dir = path.join(root, "bench", "golden");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  for (const f of files) {
    const g = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const s of g.symbols ?? []) {
      assert.ok(s.id && s.name && s.expectPathContains, `${f}: symbol row fields`);
    }
    for (const c of g.callers ?? []) {
      assert.ok(c.id && c.callee && typeof c.minCallers === "number", `${f}: caller row fields`);
    }
  }
});

test("run.mjs --help exits 0 and prints usage", () => {
  const r = spawnSync(process.execPath, [path.join(root, "bench", "run.mjs"), "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage:/);
  assert.match(r.stdout, /--no-embed/);
});
