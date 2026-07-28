#!/usr/bin/env node
/**
 * Speed + retrieval bench for the codeseekr engine (distinct from eval/, which
 * measures agent behavior). Runs against the library API — not the CLI — so
 * per-query spawn overhead never drowns the timing signal.
 *
 * Modes:
 *   node bench/run.mjs                 full: index (embed), retrieval metrics, timing
 *   node bench/run.mjs --no-embed      structural-only: phase 1, BM25 retrieval, goldens
 *   node bench/run.mjs --update-baseline   rewrite baseline.json (explicit action)
 *   node bench/run.mjs --cli-smoke     also run one query through the real CLI
 *   node bench/run.mjs --help
 *
 * Full mode is Apple-Silicon-only (MLX). --no-embed is CI-feasible anywhere
 * (wasm tree-sitter + better-sqlite3), and its numbers live in a SEPARATE
 * `structural` section of the baseline — never compared against full-mode.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadReposCatalog, ensureRepo } from "./lib/repos.mjs";
import {
  recallAtK,
  reciprocalRank,
  firstMatchRank,
  aggregate,
  compareToBaseline,
  judgedPrecisionAtK,
  labelFor,
  bandAgreement,
  abstentionSweep,
  pickAbstentionThreshold,
  mean,
} from "./lib/metrics.mjs";
import {
  brierScore,
  brierSkillScore,
  baseRate,
  reliabilityBins,
  quantileBins,
  rocAuc,
  crossValidatedPoints,
  expectedCalibrationError,
  precisionCoverageCurve,
  decideBandsVsPercentage,
} from "./lib/calibration.mjs";

/**
 * Suppression thresholds swept for the abstention report. `distinctiveness` is
 * a percentile rank against a background null sample, so it lives in [0, 1] and
 * saturates near the top — the grid is dense above 0.9 because that is the only
 * region where a useful threshold could possibly sit.
 */
const ABSTENTION_THRESHOLDS = [0, 0.5, 0.8, 0.9, 0.95, 0.97, 0.98, 0.99, 0.995, 1.0];

const benchRoot = path.resolve(fileURLToPath(new URL(".", import.meta.url)));
const repoRoot = path.resolve(benchRoot, "..");
const distIndex = path.join(repoRoot, "dist", "index.js");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const flagValue = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

if (flag("--help") || flag("-h")) {
  printHelp();
  process.exit(0);
}

const noEmbed = flag("--no-embed");
const updateBaseline = flag("--update-baseline");
const cliSmoke = flag("--cli-smoke");
const telemetryPathArg = flagValue("--telemetry");
const section = noEmbed ? "structural" : "full";

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});

async function main() {
  if (!fs.existsSync(distIndex)) {
    fail(`dist/index.js not found — run \`npm run build\` first (bench imports the library API).`);
  }
  const { Codeseekr, loadConfig, derivePropensityWeightedPoints } = await import(pathToFileUrl(distIndex));

  const catalog = loadReposCatalog();
  const outcomes = [];
  const golden = {};
  const timings = [];
  // Candidate-level judgments (bench/labels/<repo>.json) and the no-answer set
  // (bench/queries/no-answer.json). Both are per-query sidecars over the same
  // searches the recall/MRR loop already runs, so neither costs an extra pass.
  const judgedPerQuery = [];
  const bandEntries = [];
  const calibrationPoints = [];
  const abstentionObservations = [];

  // One SHARED store for every bench repo — this is how codeseekr actually runs
  // (a single global index), and it makes the mixed-repo section meaningful:
  // unfiltered queries must not let a dominant repo starve the others.
  const dataDir = path.join(benchRoot, ".cache", "data", `shared-${runId()}`);
  fs.mkdirSync(dataDir, { recursive: true });
  const seekr = new Codeseekr({ dataDir });
  const mode = noEmbed ? "keyword" : "hybrid";
  try {
    for (const entry of catalog.repos) {
      process.stderr.write(`\n▶ ${entry.name} (${entry.ref}) — ensuring checkout…\n`);
      const repoPath = ensureRepo(entry);

      // ---- index + timing --------------------------------------------------
      const t = await indexRepo(seekr, repoPath, entry, noEmbed);
      timings.push({ repo: entry.name, ...t });
      process.stderr.write(
        `  indexed: ${t.chunks} chunks` +
          (t.phase1Ms != null ? `, phase1 ${Math.round(t.phase1Ms)}ms` : "") +
          (t.phase2Ms != null ? `, phase2 ${Math.round(t.phase2Ms)}ms` : "") +
          (t.totalMs != null ? `, total ${Math.round(t.totalMs)}ms` : "") +
          "\n",
      );

      // ---- retrieval metrics ----------------------------------------------
      const queries = readJson(path.join(benchRoot, "queries", `${entry.name}.json`));
      const labelFile = path.join(benchRoot, "labels", `${entry.name}.json`);
      const labels = fs.existsSync(labelFile) ? readJson(labelFile) : { queries: [] };
      for (const q of queries) {
        const scored = await scoreQuery(seekr, q, { repos: [entry.name], mode });
        outcomes.push({ id: q.id, repo: entry.name, category: q.category, recall: scored.recall, rr: scored.rr, rank: scored.rank });

        // Candidate-level judgments, when this query is in the labeled sample.
        const labeled = labels.queries?.find((l) => l.id === q.id);
        if (labeled) {
          judgedPerQuery.push({
            id: q.id,
            repo: entry.name,
            category: q.category,
            atK: judgedPrecisionAtK(scored.blocks, labeled.candidates, q.k ?? 5),
            bundle: judgedPrecisionAtK(scored.blocks, labeled.candidates, scored.blocks.length),
          });
          for (const b of scored.blocks) {
            const label = labelFor(b, labeled.candidates);
            if (label === undefined) continue;
            bandEntries.push({ band: b.band, label });
            // Calibration wants the raw score `bandFor` collapsed away, not the band.
            if (b.distinctiveness !== undefined) {
              calibrationPoints.push({ predicted: b.distinctiveness, outcome: label === "relevant" ? 1 : 0, weight: 1 });
            }
          }
        }

        // Abstention: an answerable observation. `hit` is real retrieval
        // success, not merely "the system said something".
        if (mode !== "keyword") {
          abstentionObservations.push({
            id: q.id,
            repo: entry.name,
            answerable: true,
            score: scored.topDistinctiveness,
            hit: scored.recall,
          });
        }
      }

      // ---- no-answer queries (abstention ground truth) ---------------------
      // Scored for one thing only: how confident the system sounds about a
      // question this repo does not answer. There is no `expected` to hit.
      if (mode !== "keyword") {
        const naFile = path.join(benchRoot, "queries", "no-answer.json");
        if (fs.existsSync(naFile)) {
          for (const q of readJson(naFile).filter((x) => x.repo === entry.name)) {
            const scored = await scoreQuery(seekr, q, { repos: [entry.name], mode });
            abstentionObservations.push({
              id: q.id,
              repo: entry.name,
              answerable: false,
              score: scored.topDistinctiveness,
              hit: 0,
            });
          }
        }
      }

      // ---- structural goldens (only when the API exists — proposition 1) ---
      const goldenFile = path.join(benchRoot, "golden", `${entry.name}.json`);
      if (fs.existsSync(goldenFile) && typeof seekr.symbols === "function") {
        const g = readJson(goldenFile);
        for (const s of g.symbols ?? []) {
          const rows = await seekr.symbols(s.name, { repos: [entry.name] });
          golden[s.id] = rows.some((r) => (r.relPath || r.absPath || "").includes(s.expectPathContains));
        }
      }
    }

    // ---- mixed-repo section (PLAN Phase 0.2 gate) --------------------------
    // Unfiltered queries over the shared store: each query's expected file must
    // still surface even with every other repo's corpus competing for slots.
    const mixedFile = path.join(benchRoot, "queries", "mixed.json");
    if (fs.existsSync(mixedFile)) {
      for (const q of readJson(mixedFile)) {
        const scored = await scoreQuery(seekr, q, { mode });
        outcomes.push({ id: q.id, repo: "mixed", category: "mixed", recall: scored.recall, rr: scored.rr, rank: scored.rank });
      }
    }
  } finally {
    seekr.close();
  }

  if (cliSmoke) runCliSmoke(catalog);

  // ---- aggregate + report -------------------------------------------------
  const agg = aggregate(outcomes);
  const phase1Ms = avg(timings.map((t) => t.phase1Ms).filter((x) => x != null));
  const judged = summarizeJudged(judgedPerQuery, bandEntries);
  const abstention = summarizeAbstention(abstentionObservations);
  const telemetryInfo = loadTelemetryPoints(loadConfig, derivePropensityWeightedPoints, telemetryPathArg);
  const calibration = summarizeCalibration(calibrationPoints, telemetryInfo);
  const run = {
    section,
    overall: agg.overall,
    byCategory: agg.byCategory,
    byRepo: agg.byRepo,
    golden: Object.keys(golden).length ? golden : undefined,
    ...(judged ? { judged } : {}),
    ...(abstention ? { abstention } : {}),
    ...(calibration ? { calibration } : {}),
    phase1Ms: Number.isFinite(phase1Ms) ? phase1Ms : undefined,
    timings,
  };

  report(run, outcomes);

  // ---- persist results ----------------------------------------------------
  const resultsDir = path.join(benchRoot, "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  const stamp = process.env.BENCH_STAMP || String(Date.now());
  fs.writeFileSync(path.join(resultsDir, `${stamp}.json`), JSON.stringify(run, null, 2) + "\n");

  // ---- baseline gate ------------------------------------------------------
  const baselinePath = path.join(benchRoot, "baseline.json");
  if (updateBaseline) {
    const baseline = fs.existsSync(baselinePath) ? readJson(baselinePath) : {};
    baseline[section] = stripForBaseline(run);
    fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n");
    console.log(`\n✓ baseline "${section}" section updated (${baselinePath})`);
    return;
  }

  const baseline = fs.existsSync(baselinePath) ? readJson(baselinePath)[section] : undefined;
  const { ok, regressions } = compareToBaseline(run, baseline);
  if (!baseline) {
    console.log(`\n(no committed baseline for "${section}" — run with --update-baseline to create one)`);
    return;
  }
  if (ok) {
    console.log(`\n✓ no regressions vs baseline "${section}"`);
  } else {
    console.error(`\n✗ ${regressions.length} regression(s) vs baseline "${section}":`);
    for (const r of regressions) console.error(`  - ${r}`);
    process.exit(1);
  }
}

/**
 * Score one query. On builds with graph-fused search, a query is scored over
 * everything ONE k-limited `search` call surfaces to the agent: the
 * symbol-complete blocks (rank order) plus their one-line graph refs
 * (definitions, resolved callees, callers, test coverage). That is the honest
 * unit — the agent reads the whole bundle, not just chunk paths. Older builds
 * fall back to raw chunk scoring at top-k.
 */
async function scoreQuery(seekr, q, { repos, mode }) {
  const k = q.k ?? 5;
  if (typeof seekr.searchFused === "function") {
    const fused = await seekr.searchFused(q.query, { ...(repos ? { repos } : {}), limit: k, mode });
    const stream = surfacedResults(fused);
    const rank = firstMatchRank(stream, q.expected);
    return {
      recall: rank > 0 ? 1 : 0,
      rr: rank > 0 ? 1 / rank : 0,
      rank,
      blocks: rankedBlocks(fused),
      topDistinctiveness: topDistinctiveness(fused),
    };
  }
  const results = await seekr.search(q.query, { ...(repos ? { repos } : {}), limit: Math.max(k, 10), mode });
  const simple = results.map((r) => ({ relPath: r.relPath, symbol: r.symbol }));
  return {
    recall: recallAtK(simple, q.expected, k),
    rr: reciprocalRank(simple, q.expected),
    rank: firstMatchRank(simple, q.expected),
    blocks: simple.map((r) => ({ ...r, band: undefined })),
    topDistinctiveness: null,
  };
}

/**
 * The bundle's own blocks in rank order, WITHOUT the graph refs that
 * `surfacedResults` folds in. Candidate labels are judgments about symbols the
 * search chose to surface as blocks; a ref is a one-line pointer inside another
 * block's answer, not a candidate the reader pays for separately.
 */
function rankedBlocks(fused) {
  return fused.files
    .flatMap((f) => f.blocks.map((b) => ({ f, b })))
    .sort((x, y) => y.b.score - x.b.score)
    .map(({ f, b }) => ({ relPath: f.relPath, symbol: b.symbol, band: b.band, hop: b.hop, distinctiveness: b.distinctiveness }));
}

/**
 * The suppression signal: the highest `distinctiveness` among the bundle's
 * retrieval seeds. Only hop-0 blocks carry one — a traversed symbol was never
 * scored against the query — so a bundle with no scored seed yields null, which
 * every threshold treats as an abstention.
 */
function topDistinctiveness(fused) {
  let top = null;
  for (const f of fused.files) {
    for (const b of f.blocks) {
      if (b.distinctiveness === undefined) continue;
      if (top === null || b.distinctiveness > top) top = b.distinctiveness;
    }
  }
  return top;
}

/**
 * Flatten a fused result into the ordered {relPath, symbol} stream the agent
 * actually sees: blocks by score, each followed by its graph refs.
 */
function surfacedResults(fused) {
  const stream = [];
  const push = (relPath, symbol) => relPath && stream.push({ relPath, symbol });
  const blocks = fused.files
    .flatMap((f) => f.blocks.map((b) => ({ f, b })))
    .sort((x, y) => y.b.score - x.b.score);
  for (const { f, b } of blocks) {
    push(f.relPath, b.symbol);
    for (const d of b.definitions ?? []) push(d.relPath, d.namePath);
    for (const c of b.callees ?? []) if (c.definition) push(c.definition.relPath, c.definition.namePath);
    for (const c of b.callers ?? []) push(c.relPath, c.callerNamePath ?? undefined);
    for (const t of b.coverage?.tests ?? []) push(t.relPath, t.callerNamePath ?? undefined);
  }
  return stream;
}

/**
 * Index a repo, timing it. When the two-phase API exists (proposition 1),
 * phase 1 (embed:false) and phase 2 (embedPending) are timed separately; until
 * then, the whole indexRepo is timed as `totalMs`. --no-embed always stops
 * after phase 1.
 */
async function indexRepo(seekr, repoPath, entry, structuralOnly) {
  const hasTwoPhase =
    acceptsEmbedOption(seekr) && typeof seekr.embedPending === "function";

  if (hasTwoPhase) {
    const t0 = now();
    const r1 = await seekr.indexRepo(repoPath, { name: entry.name, embed: false });
    const phase1Ms = now() - t0;
    let phase2Ms = null;
    if (!structuralOnly) {
      const t1 = now();
      await seekr.embedPending();
      phase2Ms = now() - t1;
    }
    return { chunks: r1.chunks, phase1Ms, phase2Ms };
  }

  // Legacy single-phase facade (4a, before proposition 1).
  if (structuralOnly) {
    fail("--no-embed requires the two-phase indexing API (proposition 1). Build a version that supports embed:false.");
  }
  const t0 = now();
  const r = await seekr.indexRepo(repoPath, { name: entry.name });
  return { chunks: r.chunks, totalMs: now() - t0 };
}

/** Detect whether indexRepo accepts an `embed` option without indexing. */
function acceptsEmbedOption(seekr) {
  // Heuristic: the two-phase build advertises embedPending; pair the checks so
  // we never pass embed:false to a facade that would ignore it and embed anyway.
  return typeof seekr.embedPending === "function";
}

function runCliSmoke(catalog) {
  const cli = path.join(repoRoot, "dist", "cli.js");
  const entry = catalog.repos[0];
  process.stderr.write(`\n▶ --cli-smoke: one real CLI query against ${entry.name}\n`);
  try {
    const out = execFileSync(process.execPath, [cli, "search", "parse options", "--repo", entry.name, "-m", "keyword"], {
      encoding: "utf8",
      env: { ...process.env },
    });
    // Search emits Markdown blocks (one `### symbol` heading each), not JSON.
    const blocks = (out.match(/^### /gm) ?? []).length;
    process.stderr.write(`  CLI returned ${blocks} block(s) — wiring OK\n`);
  } catch (err) {
    process.stderr.write(`  CLI smoke failed (non-fatal): ${err.message}\n`);
  }
}

function report(run, outcomes) {
  console.log(`\n=== bench (${run.section}) ===`);
  const row = (label, m) => ({ scope: label, "recall@k": m.recallAtK.toFixed(3), MRR: m.mrr.toFixed(3), n: m.n });
  const table = [row("OVERALL", run.overall)];
  for (const [cat, m] of Object.entries(run.byCategory)) table.push(row(`cat:${cat}`, m));
  for (const [repo, m] of Object.entries(run.byRepo)) table.push(row(`repo:${repo}`, m));
  console.table(table);
  const misses = outcomes.filter((o) => o.rank === 0);
  if (misses.length) {
    console.log(`\nmisses (${misses.length}): ${misses.map((m) => m.id).join(", ")}`);
  }
  if (run.golden) {
    const pass = Object.values(run.golden).filter(Boolean).length;
    console.log(`structural goldens: ${pass}/${Object.keys(run.golden).length} pass`);
  }

  if (run.judged) {
    const j = run.judged;
    console.log(
      `\ncandidate labels: ${j.labeledCandidates} judged over ${j.n} queries · ` +
        `precision@k ${j.precisionAtK.toFixed(3)} · precision(bundle) ${j.precisionBundle.toFixed(3)} · ` +
        `label coverage ${(j.coverage * 100).toFixed(0)}%`,
    );
    console.table(
      Object.entries(j.bands).map(([band, m]) => ({
        band,
        n: m.n,
        relevant: m.relevant,
        "relevant rate": m.rate === null ? "—" : m.rate.toFixed(3),
      })),
    );
  }

  if (run.abstention) {
    const a = run.abstention;
    console.log(`\nabstention (${a.n.answerable} answerable + ${a.n.noAnswer} no-answer, signal: ${a.signal})`);
    console.table(
      a.sweep.map((s) => ({
        threshold: s.threshold,
        coverage: s.coverage.toFixed(3),
        "false abstain": s.falseAbstentionRate.toFixed(3),
        "true abstain": s.trueAbstentionRate.toFixed(3),
        "false answer": s.falseAnswerRate.toFixed(3),
        precision: s.precision === null ? "—" : s.precision.toFixed(3),
      })),
    );
    console.log(
      a.decision.ok
        ? `  → threshold ${a.decision.pick.threshold} (false abstain ${a.decision.pick.falseAbstentionRate.toFixed(3)}, true abstain ${a.decision.pick.trueAbstentionRate.toFixed(3)})`
        : `  → DEFERRED: ${a.decision.reason}`,
    );
  }

  if (run.calibration) {
    const c = run.calibration;
    const num = (x, d = 3) => (x === null || x === undefined ? "—" : x.toFixed(d));
    console.log(
      `\ncalibration: ${c.labeled} labeled + ${c.telemetry.n} telemetry point(s)` +
        (c.telemetry.found ? ` (telemetry: ${c.telemetry.path})` : ` (no telemetry.jsonl at ${c.telemetry.path})`) +
        ` · base rate ${num(c.baseRate)} · AUC ${num(c.discrimination.auc)}`,
    );
    console.log(
      `  raw score:  Brier ${num(c.raw.brier)} · ECE ${num(c.raw.ece)} · skill ${num(c.raw.skill)}` +
        `   (a percentile rank is not a probability — expected to look bad here)`,
    );
    console.log(
      `  held out:   Brier ${num(c.heldOut.brier)} · ECE ${num(c.heldOut.ece)} · skill ${num(c.heldOut.skill)}` +
        `   (isotonic, out-of-fold, n=${c.heldOut.n})`,
    );
    // Equal-mass, not equal-width: this is the table that shows separation when
    // the score is saturated. A flat "hit rate" column means no discrimination.
    console.table(
      c.quantiles.map((b) => ({
        "score range": `${b.lo.toFixed(3)}–${b.hi.toFixed(3)}`,
        n: b.n,
        "mean predicted": b.meanPredicted.toFixed(3),
        "hit rate": b.meanObserved.toFixed(3),
      })),
    );
    console.log(
      c.decision.ok
        ? `  → a percentage is derivable (AUC ${num(c.decision.auc)}, held-out ECE ${num(c.decision.calibrated.ece)}) — see bench/README.md before shipping one`
        : `  → BANDS STAY: ${c.decision.reason}`,
    );
  }
}

/** Keep the baseline small and stable: metrics + golden pass-map + phase1 time. */
function stripForBaseline(run) {
  return {
    overall: run.overall,
    byCategory: run.byCategory,
    byRepo: run.byRepo,
    ...(run.golden ? { golden: run.golden } : {}),
    ...(run.judged ? { judged: run.judged } : {}),
    // The abstention block is a REPORT, not a gate. It is pinned so a later run
    // can see whether the separation moved, but compareToBaseline never fails on
    // it: no threshold has been validated, so there is nothing to regress from.
    ...(run.abstention ? { abstention: run.abstention } : {}),
    // Same status as abstention: a report pinned for trend-watching, never a
    // regression gate. The phase 6 decision is a one-time evidence check, not
    // something a later run should be blocked on re-litigating automatically.
    ...(run.calibration ? { calibration: run.calibration } : {}),
    ...(run.phase1Ms != null ? { phase1Ms: run.phase1Ms } : {}),
  };
}

/**
 * Roll the per-query candidate judgments up. `precisionAtK` is the gated
 * number (same k as recall@k); `precisionBundle` is the more expensive
 * question — of everything the bundle made the reader pay for, how much was
 * worth reading. `coverage` is the drift alarm: the labels were authored
 * against a specific pin, and anything below ~1 means search now returns
 * candidates nobody has judged.
 */
function summarizeJudged(perQuery, bandEntries) {
  if (perQuery.length === 0) return undefined;
  const defined = (xs) => xs.filter((x) => x !== null);
  return {
    n: perQuery.length,
    precisionAtK: mean(defined(perQuery.map((q) => q.atK.precision))),
    precisionBundle: mean(defined(perQuery.map((q) => q.bundle.precision))),
    coverage: mean(perQuery.map((q) => q.bundle.coverage)),
    labeledCandidates: perQuery.reduce((a, q) => a + q.bundle.judged, 0),
    bands: bandAgreement(bandEntries),
    byQuery: perQuery.map((q) => ({
      id: q.id,
      category: q.category,
      precisionAtK: q.atK.precision,
      precisionBundle: q.bundle.precision,
      judged: q.bundle.judged,
      unjudged: q.bundle.unjudged,
    })),
  };
}

/** Sweep suppression thresholds over the answerable + no-answer observations. */
function summarizeAbstention(observations) {
  if (observations.length === 0) return undefined;
  const noAnswer = observations.filter((o) => !o.answerable);
  if (noAnswer.length === 0) return undefined;
  const sweep = abstentionSweep(observations, ABSTENTION_THRESHOLDS);
  const decision = pickAbstentionThreshold(sweep);
  return {
    signal: "max distinctiveness over the bundle's retrieval seeds",
    n: { answerable: observations.length - noAnswer.length, noAnswer: noAnswer.length },
    sweep,
    decision,
  };
}

/**
 * Load telemetry.jsonl and turn it into propensity-weighted implicit
 * relevance points (src/telemetry.ts). Telemetry is opt-in and off by
 * default, so on a fresh machine this legitimately finds nothing — that is
 * reported, not treated as an error, and the calibration decision below
 * falls back to the hand-labeled points alone.
 */
function loadTelemetryPoints(loadConfig, derivePropensityWeightedPoints, explicitPath) {
  const cfg = loadConfig();
  const telemetryPath = explicitPath ?? path.join(cfg.dataDir, "telemetry.jsonl");
  if (!fs.existsSync(telemetryPath)) return { points: [], path: telemetryPath, found: false };
  const raw = fs.readFileSync(telemetryPath, "utf8");
  const points = derivePropensityWeightedPoints(raw, cfg.search.telemetry.interleaveProb);
  return { points, path: telemetryPath, found: true };
}

/**
 * Phase 6: could a percentage be derived from `distinctiveness`? Combines the
 * bench's hand-labeled calibration points (weight 1 each, from the same
 * candidate labels `bandAgreement` uses) with propensity-weighted telemetry
 * points, when any were found.
 *
 * Both framings are reported side by side because they answer different
 * questions and only the second is phase 6's: `raw` scores the score as
 * displayed today (equal-width bins, where a percentile rank is expected to
 * look terrible), `discrimination` asks whether it orders relevant above
 * irrelevant at all, and `heldOut` scores an out-of-fold isotonic
 * recalibration of it. See bench/lib/calibration.mjs for what each metric
 * means and its refusal criteria; the running interpretation is in
 * bench/README.md.
 */
function summarizeCalibration(labelPoints, telemetryInfo) {
  const allPoints = labelPoints.concat(telemetryInfo.points);
  if (allPoints.length === 0) return undefined;
  const heldOutPoints = crossValidatedPoints(allPoints);
  return {
    labeled: labelPoints.length,
    telemetry: { n: telemetryInfo.points.length, path: telemetryInfo.path, found: telemetryInfo.found },
    baseRate: baseRate(allPoints),
    discrimination: { auc: rocAuc(allPoints) },
    raw: {
      brier: brierScore(allPoints),
      ece: expectedCalibrationError(allPoints),
      skill: brierSkillScore(allPoints),
      reliability: reliabilityBins(allPoints),
    },
    // Equal-mass bins over the raw score: survives the saturation that empties
    // the equal-width reliability bins, so this is where separation shows up.
    quantiles: quantileBins(allPoints),
    heldOut: {
      n: heldOutPoints.length,
      brier: brierScore(heldOutPoints),
      ece: expectedCalibrationError(heldOutPoints),
      skill: brierSkillScore(heldOutPoints),
    },
    precisionCoverage: precisionCoverageCurve(allPoints, ABSTENTION_THRESHOLDS),
    decision: decideBandsVsPercentage(allPoints),
  };
}

// ---- helpers --------------------------------------------------------------

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}
function now() {
  return Number(process.hrtime.bigint() / 1000n) / 1000; // ms, monotonic
}
function avg(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}
function runId() {
  return `${process.pid}-${process.hrtime.bigint().toString(36)}`;
}
function pathToFileUrl(p) {
  return new URL(`file://${p}`).href;
}
function fail(msg) {
  console.error(`bench: ${msg}`);
  process.exit(1);
}
function printHelp() {
  console.log(`codeseekr engine bench

Usage:
  node bench/run.mjs [options]

Options:
  --no-embed          structural/phase-1 only; BM25 retrieval; CI-feasible (no MLX)
  --update-baseline   rewrite the matching baseline section (explicit, reviewed)
  --cli-smoke         also run one query through the real CLI for wiring realism
  --telemetry <path>  telemetry.jsonl to fold into the calibration report
                      (default: <configured dataDir>/telemetry.jsonl; opt-in and
                      off by default, so a fresh machine legitimately has none)
  -h, --help          show this help

Full mode is Apple-Silicon-only (MLX embeddings). Structural (--no-embed) runs
anywhere and writes to a separate "structural" baseline section.`);
}
