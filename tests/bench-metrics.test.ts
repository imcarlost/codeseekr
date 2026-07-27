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
  parseLocator,
  locatorMatches,
  labelFor,
  judgedPrecisionAtK,
  bandAgreement,
  abstentionAt,
  abstentionSweep,
  pickAbstentionThreshold,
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

// ── candidate-level judgments ────────────────────────────────────────────────

test("parseLocator splits on the LAST # so dotted symbol paths survive", () => {
  assert.deepEqual(parseLocator("src/click/core.py#Parameter.__init__"), {
    path: "src/click/core.py",
    symbol: "Parameter.__init__",
  });
  assert.deepEqual(parseLocator("recovery.go"), { path: "recovery.go" });
});

test("locatorMatches is exact on the full symbol path, not the leaf", () => {
  const noSuchOption = { relPath: "e.py", symbol: "NoSuchOption.format_message" };
  const noSuchCommand = { relPath: "e.py", symbol: "NoSuchCommand.format_message" };
  assert.ok(locatorMatches(noSuchOption, "e.py#NoSuchOption.format_message"));
  assert.ok(
    !locatorMatches(noSuchCommand, "e.py#NoSuchOption.format_message"),
    "same leaf, different class, must not collide — the reason `expected`'s grammar is not reused",
  );
  // A bare-path locator names a gap block, i.e. a result with no symbol at all.
  assert.ok(locatorMatches({ relPath: "e.py", symbol: undefined }, "e.py"));
  assert.ok(!locatorMatches(noSuchOption, "e.py"));
});

test("labelFor prefers a symbol-bearing locator over a bare-path one", () => {
  const candidates = [
    { at: "r.go", label: "irrelevant" },
    { at: "r.go#Recovery", label: "relevant" },
  ];
  assert.equal(labelFor({ relPath: "r.go", symbol: "Recovery" }, candidates), "relevant");
  assert.equal(labelFor({ relPath: "r.go", symbol: undefined }, candidates), "irrelevant");
  assert.equal(labelFor({ relPath: "r.go", symbol: "stack" }, candidates), undefined, "unjudged stays undefined");
});

test("judgedPrecisionAtK excludes unjudged results from the denominator", () => {
  const candidates = [
    { at: "a.py#one", label: "relevant" },
    { at: "a.py#two", label: "irrelevant" },
  ];
  const results = [
    { relPath: "a.py", symbol: "one" },
    { relPath: "a.py", symbol: "two" },
    { relPath: "a.py", symbol: "three" }, // never labeled
  ];
  const r = judgedPrecisionAtK(results, candidates, 3);
  assert.equal(r.judged, 2);
  assert.equal(r.relevant, 1);
  assert.equal(r.precision, 0.5, "unjudged 'three' is not scored as a miss");
  assert.equal(r.unjudged, 1);
  assert.equal(r.coverage, 2 / 3);
  // k cuts the list before judging.
  assert.equal(judgedPrecisionAtK(results, candidates, 1).precision, 1);
  // 0/0 is null, not 0.
  assert.equal(judgedPrecisionAtK([{ relPath: "z.py", symbol: "q" }], candidates, 1).precision, null);
});

test("bandAgreement buckets judged results by band, unbanded included", () => {
  const a = bandAgreement([
    { band: "high", label: "relevant" },
    { band: "high", label: "irrelevant" },
    { band: "low", label: "irrelevant" },
    { band: undefined, label: "relevant" },
  ]);
  assert.equal(a.high.n, 2);
  assert.equal(a.high.rate, 0.5);
  assert.equal(a.low.rate, 0);
  assert.equal(a.medium.rate, null, "an empty band reports null, not 0");
  assert.equal(a.unbanded.n, 1);
});

// ── abstention ───────────────────────────────────────────────────────────────

const OBS = [
  // answerable, confident, correct
  { answerable: true, score: 0.99, hit: 1 },
  // answerable, confident, wrong
  { answerable: true, score: 0.97, hit: 0 },
  // answerable, unconfident (this is the one a high threshold suppresses)
  { answerable: true, score: 0.6, hit: 1 },
  // no-answer, unconfident (correctly suppressible)
  { answerable: false, score: 0.55, hit: 0 },
  // no-answer, confident anyway (the failure mode that matters)
  { answerable: false, score: 0.98, hit: 0 },
];

test("abstentionAt at threshold 0 answers everything", () => {
  const a = abstentionAt(OBS, 0);
  assert.equal(a.coverage, 1);
  assert.equal(a.falseAbstentionRate, 0);
  assert.equal(a.trueAbstentionRate, 0);
  assert.equal(a.falseAnswerRate, 1);
  assert.equal(a.precision, 2 / 5, "two of five answers were correct answerable hits");
});

test("abstentionAt trades coverage for suppression as the threshold rises", () => {
  const a = abstentionAt(OBS, 0.9);
  assert.equal(a.n.answered, 3, "0.6 and 0.55 are suppressed");
  assert.equal(a.falseAbstentionRate.toFixed(3), (1 / 3).toFixed(3));
  assert.equal(a.trueAbstentionRate, 0.5);
  assert.equal(a.falseAnswerRate, 0.5);
  assert.equal(a.precision.toFixed(3), (1 / 3).toFixed(3));
});

test("a null score always abstains (no scored seed = no confidence)", () => {
  const a = abstentionAt([{ answerable: true, score: null, hit: 1 }], 0);
  assert.equal(a.n.answered, 0);
  assert.equal(a.falseAbstentionRate, 1);
  assert.equal(a.precision, null);
});

test("abstentionSweep returns one row per threshold, ascending", () => {
  const sweep = abstentionSweep(OBS, [0.9, 0, 0.99]);
  assert.deepEqual(sweep.map((s) => s.threshold), [0, 0.9, 0.99]);
});

test("pickAbstentionThreshold maximizes true abstention under the false-abstention cap", () => {
  const sweep = abstentionSweep(OBS, [0, 0.6, 0.9]);
  // At 0.6 nothing answerable is lost (all answerable scores >= 0.6) and the
  // 0.55 no-answer query is suppressed — the ideal pick.
  const d = pickAbstentionThreshold(sweep, { maxFalseAbstentionRate: 0.05 });
  assert.equal(d.ok, true);
  assert.equal(d.pick.threshold, 0.6);
  assert.equal(d.pick.falseAbstentionRate, 0);
  assert.equal(d.pick.trueAbstentionRate, 0.5);
});

test("pickAbstentionThreshold defers when no threshold separates the two sets", () => {
  // Every no-answer query is as confident as every answerable one: suppressing
  // any of them costs an answerable query.
  const inseparable = [
    { answerable: true, score: 0.9, hit: 1 },
    { answerable: true, score: 0.9, hit: 1 },
    { answerable: false, score: 0.9, hit: 0 },
  ];
  const d = pickAbstentionThreshold(abstentionSweep(inseparable, [0, 0.5, 0.9, 0.95]), {
    maxFalseAbstentionRate: 0.05,
  });
  assert.equal(d.ok, false);
  assert.match(d.reason, /does not separate|falsely abstains/);
});

test("pickAbstentionThreshold defers rather than relaxing the cap", () => {
  // The only threshold that suppresses the no-answer query also kills an
  // answerable one, which is over the 5% cap at n=2.
  const costly = [
    { answerable: true, score: 0.5, hit: 1 },
    { answerable: true, score: 0.99, hit: 1 },
    { answerable: false, score: 0.6, hit: 0 },
  ];
  const d = pickAbstentionThreshold(abstentionSweep(costly, [0, 0.7]), { maxFalseAbstentionRate: 0.05 });
  assert.equal(d.ok, false);
});

test("compareToBaseline: judged precision@k regresses like recall does", () => {
  const baseline = { overall: { recallAtK: 1, mrr: 1 }, judged: { precisionAtK: 0.6 } };
  const same = { overall: baseline.overall, judged: { precisionAtK: 0.6 - TOLERANCE.metric } };
  assert.equal(compareToBaseline(same, baseline).ok, true, "at the edge");
  const worse = { overall: baseline.overall, judged: { precisionAtK: 0.6 - TOLERANCE.metric - 0.001 } };
  const res = compareToBaseline(worse, baseline);
  assert.equal(res.ok, false);
  assert.match(res.regressions[0], /judged precision@k/);
  // A run with no labels can't regress against a baseline that has them.
  assert.equal(compareToBaseline({ overall: baseline.overall }, baseline).ok, true);
});

// Schema validation of the committed queries/golden/labels files — shape only, no network.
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
      assert.ok(
        ["semantic", "exact", "structural-adjacent", "mixed", "no-answer"].includes(q.category),
        `${f}: ${q.id} category`,
      );
      assert.ok(typeof q.query === "string" && q.query, `${f}: ${q.id} query`);
      assert.ok(Array.isArray(q.expected), `${f}: ${q.id} expected`);
      // A no-answer query's whole point is that nothing is expected; every
      // other category must name at least one target, and must carry a repo
      // only implicitly (via the filename).
      if (q.category === "no-answer") {
        assert.equal(q.expected.length, 0, `${f}: ${q.id} no-answer must have empty expected`);
        assert.ok(typeof q.repo === "string" && q.repo, `${f}: ${q.id} no-answer needs an explicit repo`);
        assert.ok(typeof q.rationale === "string" && q.rationale.length > 40, `${f}: ${q.id} needs an absence rationale`);
      } else {
        assert.ok(q.expected.length >= 1, `${f}: ${q.id} expected`);
      }
      for (const e of q.expected) assert.ok(typeof e === "string" && e, `${f}: ${q.id} expected entry`);
    }
  }
});

test("labels/*.json reference real queries and label every candidate", () => {
  const dir = path.join(root, "bench", "labels");
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 1, "at least one label file");
  for (const f of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const repo = f.replace(/\.json$/, "");
    assert.equal(doc.repo, repo, `${f}: repo field matches filename`);
    const queries = JSON.parse(fs.readFileSync(path.join(root, "bench", "queries", `${repo}.json`), "utf8"));
    const known = new Set(queries.map((q: { id: string }) => q.id));
    for (const lq of doc.queries) {
      assert.ok(known.has(lq.id), `${f}: ${lq.id} is not a query in queries/${repo}.json`);
      assert.ok(Array.isArray(lq.candidates) && lq.candidates.length >= 1, `${f}: ${lq.id} candidates`);
      const seen = new Set();
      for (const c of lq.candidates) {
        assert.ok(typeof c.at === "string" && c.at, `${f}: ${lq.id} candidate 'at'`);
        assert.ok(!seen.has(c.at), `${f}: ${lq.id} duplicate locator ${c.at}`);
        seen.add(c.at);
        assert.ok(["relevant", "irrelevant"].includes(c.label), `${f}: ${lq.id} ${c.at} label`);
        assert.ok(typeof c.rationale === "string" && c.rationale, `${f}: ${lq.id} ${c.at} rationale`);
      }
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
