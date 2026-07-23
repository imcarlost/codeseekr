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
import { recallAtK, reciprocalRank, firstMatchRank, aggregate, compareToBaseline } from "./lib/metrics.mjs";

const benchRoot = path.resolve(fileURLToPath(new URL(".", import.meta.url)));
const repoRoot = path.resolve(benchRoot, "..");
const distIndex = path.join(repoRoot, "dist", "index.js");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

if (flag("--help") || flag("-h")) {
  printHelp();
  process.exit(0);
}

const noEmbed = flag("--no-embed");
const updateBaseline = flag("--update-baseline");
const cliSmoke = flag("--cli-smoke");
const section = noEmbed ? "structural" : "full";

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});

async function main() {
  if (!fs.existsSync(distIndex)) {
    fail(`dist/index.js not found — run \`npm run build\` first (bench imports the library API).`);
  }
  const { Codeseekr } = await import(pathToFileUrl(distIndex));

  const catalog = loadReposCatalog();
  const outcomes = [];
  const golden = {};
  const timings = [];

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
      for (const q of queries) {
        outcomes.push({
          id: q.id,
          repo: entry.name,
          category: q.category,
          ...(await scoreQuery(seekr, q, { repos: [entry.name], mode })),
        });
      }

      // ---- structural goldens (only when the API exists — proposition 1) ---
      const goldenFile = path.join(benchRoot, "golden", `${entry.name}.json`);
      if (fs.existsSync(goldenFile) && typeof seekr.symbols === "function" && typeof seekr.callers === "function") {
        const g = readJson(goldenFile);
        for (const s of g.symbols ?? []) {
          const rows = await seekr.symbols(s.name, { repos: [entry.name] });
          golden[s.id] = rows.some((r) => (r.relPath || r.absPath || "").includes(s.expectPathContains));
        }
        for (const c of g.callers ?? []) {
          const res = await seekr.callers(c.callee, { repos: [entry.name] });
          const n = (res?.callers ?? []).length;
          golden[c.id] = n >= (c.minCallers ?? 1);
        }
      }
    }

    // ---- mixed-repo section (PLAN Phase 0.2 gate) --------------------------
    // Unfiltered queries over the shared store: each query's expected file must
    // still surface even with every other repo's corpus competing for slots.
    const mixedFile = path.join(benchRoot, "queries", "mixed.json");
    if (fs.existsSync(mixedFile)) {
      for (const q of readJson(mixedFile)) {
        outcomes.push({
          id: q.id,
          repo: "mixed",
          category: "mixed",
          ...(await scoreQuery(seekr, q, { mode })),
        });
      }
    }
  } finally {
    seekr.close();
  }

  if (cliSmoke) runCliSmoke(catalog);

  // ---- aggregate + report -------------------------------------------------
  const agg = aggregate(outcomes);
  const phase1Ms = avg(timings.map((t) => t.phase1Ms).filter((x) => x != null));
  const run = {
    section,
    overall: agg.overall,
    byCategory: agg.byCategory,
    byRepo: agg.byRepo,
    golden: Object.keys(golden).length ? golden : undefined,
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
    return { recall: rank > 0 ? 1 : 0, rr: rank > 0 ? 1 / rank : 0, rank };
  }
  const results = await seekr.search(q.query, { ...(repos ? { repos } : {}), limit: Math.max(k, 10), mode });
  const simple = results.map((r) => ({ relPath: r.relPath, symbol: r.symbol }));
  return {
    recall: recallAtK(simple, q.expected, k),
    rr: reciprocalRank(simple, q.expected),
    rank: firstMatchRank(simple, q.expected),
  };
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
    const out = execFileSync(process.execPath, [cli, "search", "parse options", "--repo", entry.name, "--json", "-m", "keyword"], {
      encoding: "utf8",
      env: { ...process.env },
    });
    const parsed = JSON.parse(out);
    process.stderr.write(`  CLI returned ${Array.isArray(parsed) ? parsed.length : "?"} result(s) — wiring OK\n`);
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
}

/** Keep the baseline small and stable: metrics + golden pass-map + phase1 time. */
function stripForBaseline(run) {
  return {
    overall: run.overall,
    byCategory: run.byCategory,
    byRepo: run.byRepo,
    ...(run.golden ? { golden: run.golden } : {}),
    ...(run.phase1Ms != null ? { phase1Ms: run.phase1Ms } : {}),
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
  -h, --help          show this help

Full mode is Apple-Silicon-only (MLX embeddings). Structural (--no-embed) runs
anywhere and writes to a separate "structural" baseline section.`);
}
