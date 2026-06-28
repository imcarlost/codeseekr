#!/usr/bin/env node
/**
 * Transcript scorer for the codeseekr skill eval.
 *
 * The skill is a *prompt*, so its only real test is behavioral: run an agent on
 * a fixed task and measure how it used the tool. This script is the deterministic
 * half of that loop — it ingests an agent run transcript (the markdown format the
 * benchmark already emits, with a `[CALL N] Tool: …` log and a Duration/Tokens/
 * Tool-uses header) and computes the metrics that decide pass/fail.
 *
 * The headline metrics (duration, tokens, tool uses) tell you *whether* a run was
 * cheap. The discipline counters tell you *why*, and they are the ones that move
 * when the SKILL.md guidance lands:
 *
 *   reverify     grep/cat/Read calls that re-open a file a prior codeseekr search
 *                already returned — the "search → grep → re-read" anti-pattern that
 *                made the with-codeseekr agent SLOWER than grep-only. Target → ~0.
 *   pctFull      share of codeseekr searches that used --full. Reflex --full inflates
 *                result tokens for no gain. Target ≤ 0.34.
 *   maxSerialRun longest run of back-to-back codeseekr searches — proxy for serial
 *                narrow searches that should have been one fused multi-query call.
 *                Each search pays a fixed embedding round-trip. Target ≤ 2.
 *
 * Usage:
 *   node eval/score.mjs run.md [run2.md …]                 # scoreboard for each
 *   node eval/score.mjs --baseline grep.md --candidate cs.md   # gated comparison
 *   node eval/score.mjs --json run.md                      # machine-readable
 *
 * Exit code is 0 when every gate passes, 1 otherwise — so it drops straight into
 * `npm run eval` / CI.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** Absolute gates a single run must satisfy regardless of any baseline. */
export const GATES = {
  reverifyMax: 2, // a stray confirm or two is fine; the loop is not
  pctFullMax: 0.34, // --full is the exception, not the default
  maxSerialRunMax: 2, // 3+ back-to-back searches → should have been fused
};

/** When comparing against a baseline (e.g. grep-only), the candidate must be at
 *  least this much cheaper — a margin wide enough to absorb LLM sampling noise so
 *  we don't chase phantom regressions. */
export const BASELINE_MARGIN = 0.0; // candidate must simply not be worse; raise to demand a win

const FILE_RE = /\b[\w+.-]+\.(?:kt|java|swift|xml|strings|ts|tsx|js|mjs|py|go|rb|m|h)\b/g;

/** Parse the benchmark transcript markdown into structured calls + header stats. */
export function parseTranscript(md) {
  const num = (re) => {
    const m = md.match(re);
    return m ? Number(m[1].replace(/[, ]/g, "")) : null;
  };
  const durationMs = num(/\*\*Duration:\*\*\s*([\d,]+)\s*ms/i);
  const tokens = num(/\*\*Tokens used:\*\*\s*([\d,]+)/i);
  const toolUses = num(/\*\*Tool uses:\*\*\s*([\d,]+)/i);

  const calls = [];
  // Split on each "[CALL n]" boundary so multi-line Input/Result summaries stay together.
  for (const block of md.split(/\n(?=\[CALL\s+\d+\])/)) {
    const head = block.match(/^\[CALL\s+\d+\]\s*Tool:\s*(.+)/);
    if (!head) continue;
    const input = block.match(/Input:\s*([\s\S]*?)(?:\nResult summary:|\n\[CALL|$)/);
    const result = block.match(/Result summary:\s*([\s\S]*?)(?:\n\[CALL|$)/);
    calls.push({
      tool: head[1].trim(),
      input: input ? input[1].trim() : "",
      result: result ? result[1].trim() : "",
    });
  }
  return { durationMs, tokens, toolUses, calls };
}

/** Classify a call into the buckets the discipline counters care about. */
export function classify(call) {
  const tool = call.tool.toLowerCase();
  const input = call.input.toLowerCase();
  if (tool.includes("codeseekr") && /\bsearch\b/.test(input)) return "cs-search";
  if (tool.includes("codeseekr") && /\boutline\b/.test(input)) return "cs-outline";
  if (tool.includes("read") && !tool.includes("bash")) return "read";
  if (/\bgrep\b/.test(tool) || /\bgrep\b/.test(input)) return "grep";
  if (/\b(cat|find|ls|head|tail|sed|awk)\b/.test(input)) return "shell";
  if (tool.includes("bash")) return "shell";
  return "other";
}

const basenames = (text) => new Set((text.match(FILE_RE) || []).map((f) => f.split("/").pop()));

/** Compute headline + discipline metrics from a parsed transcript. */
export function metrics(parsed) {
  const tagged = parsed.calls.map((c) => ({ ...c, kind: classify(c) }));

  const searches = tagged.filter((c) => c.kind === "cs-search");
  const csSearches = searches.length;
  const fullSearches = searches.filter((c) => /--full\b/.test(c.input)).length;

  // Longest run of consecutive codeseekr searches (uninterrupted by any other call).
  let maxSerialRun = 0;
  let run = 0;
  for (const c of tagged) {
    if (c.kind === "cs-search") maxSerialRun = Math.max(maxSerialRun, ++run);
    else run = 0;
  }

  // Re-verification: once codeseekr has surfaced a file, any later grep/shell/read
  // that touches that same basename is re-deriving what we already had.
  const surfaced = new Set();
  let reverify = 0;
  let postReads = 0;
  let seenSearch = false;
  for (const c of tagged) {
    if (c.kind === "cs-search" || c.kind === "cs-outline") {
      seenSearch = true;
      for (const b of basenames(c.result)) surfaced.add(b);
      continue;
    }
    if (!seenSearch) continue; // pre-search greps are legitimate orientation
    if (c.kind === "grep" || c.kind === "shell" || c.kind === "read") {
      postReads++;
      const touched = basenames(`${c.input}\n${c.result}`);
      if (![...touched].some((b) => surfaced.has(b))) continue;
      // A *targeted* Read (offset/limit/line range) of a surfaced file is exactly
      // what the skill permits — neighboring context the chunk didn't carry. Only
      // a wholesale re-read (whole file, or a grep/cat) re-derives what we already
      // had, so only those count toward the loop.
      const targeted = c.kind === "read" && /\b(?:lines?|offset|limit|L)\s*\d+|:\d+(?:-\d+)?\b|\(\d+(?:-\d+)?\)/i.test(c.input) && !/\(full\)|whole file/i.test(c.input);
      if (!targeted) reverify++;
    }
  }

  return {
    durationMs: parsed.durationMs,
    tokens: parsed.tokens,
    toolUses: parsed.toolUses,
    csSearches,
    pctFull: csSearches ? fullSearches / csSearches : 0,
    maxSerialRun,
    reverify,
    postReads,
  };
}

/** Apply the absolute gates to one run's metrics. Returns { pass, failures[] }. */
export function gate(m) {
  const failures = [];
  if (m.reverify > GATES.reverifyMax)
    failures.push(`reverify ${m.reverify} > ${GATES.reverifyMax} (search→re-read loop)`);
  if (m.pctFull > GATES.pctFullMax)
    failures.push(`pctFull ${(m.pctFull * 100).toFixed(0)}% > ${GATES.pctFullMax * 100}% (reflex --full)`);
  if (m.maxSerialRun > GATES.maxSerialRunMax)
    failures.push(`maxSerialRun ${m.maxSerialRun} > ${GATES.maxSerialRunMax} (unfused serial searches)`);
  return { pass: failures.length === 0, failures };
}

/** Compare a candidate against a baseline run (must not be more expensive). */
export function compare(candidate, baseline, margin = BASELINE_MARGIN) {
  const failures = [];
  const cap = (b) => b * (1 - margin);
  if (candidate.durationMs != null && baseline.durationMs != null && candidate.durationMs > cap(baseline.durationMs))
    failures.push(`duration ${candidate.durationMs}ms > baseline cap ${Math.round(cap(baseline.durationMs))}ms`);
  if (candidate.tokens != null && baseline.tokens != null && candidate.tokens > cap(baseline.tokens))
    failures.push(`tokens ${candidate.tokens} > baseline cap ${Math.round(cap(baseline.tokens))}`);
  return { pass: failures.length === 0, failures };
}

export function scoreFile(path) {
  const m = metrics(parseTranscript(fs.readFileSync(path, "utf8")));
  return { path, metrics: m, gate: gate(m) };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
function fmtMs(ms) {
  return ms == null ? "?" : `${(ms / 1000).toFixed(0)}s`;
}

function row(label, m, g) {
  const flags = g.pass ? "PASS" : "FAIL";
  return [
    label.padEnd(22),
    fmtMs(m.durationMs).padStart(6),
    String(m.tokens ?? "?").padStart(8),
    String(m.csSearches).padStart(4),
    `${(m.pctFull * 100).toFixed(0)}%`.padStart(5),
    String(m.maxSerialRun).padStart(4),
    String(m.reverify).padStart(4),
    flags.padStart(5),
  ].join("  ");
}

function main(argv) {
  const asJson = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const bi = args.indexOf("--baseline");
  const ci = args.indexOf("--candidate");

  if (bi !== -1 && ci !== -1) {
    const base = scoreFile(args[bi + 1]);
    const cand = scoreFile(args[ci + 1]);
    const cmp = compare(cand.metrics, base.metrics);
    const pass = cand.gate.pass && cmp.pass;
    if (asJson) {
      console.log(JSON.stringify({ baseline: base, candidate: cand, compare: cmp, pass }, null, 2));
    } else {
      console.log("label                   dur    tokens  cs#  full  ser  rev   gate");
      console.log(row("baseline", base.metrics, base.gate));
      console.log(row("candidate", cand.metrics, cand.gate));
      for (const f of [...cand.gate.failures, ...cmp.failures]) console.log(`  ✗ ${f}`);
      console.log(pass ? "\n✅ PASS" : "\n❌ FAIL");
    }
    process.exit(pass ? 0 : 1);
  }

  const files = args.filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error("usage: node eval/score.mjs <transcript.md> […]  |  --baseline a.md --candidate b.md");
    process.exit(2);
  }
  const scored = files.map(scoreFile);
  if (asJson) {
    console.log(JSON.stringify(scored, null, 2));
  } else {
    console.log("label                   dur    tokens  cs#  full  ser  rev   gate");
    for (const s of scored) {
      console.log(row(s.path.split("/").pop(), s.metrics, s.gate));
      for (const f of s.gate.failures) console.log(`  ✗ ${f}`);
    }
  }
  process.exit(scored.every((s) => s.gate.pass) ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main(process.argv.slice(2));
}
