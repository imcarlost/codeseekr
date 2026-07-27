#!/usr/bin/env node
/**
 * Transcript scorer for the codeseekr agent eval.
 *
 * The MCP tool descriptions and instructions are a *prompt*, so their only real
 * test is behavioral: run an agent on a fixed task and measure how it used the
 * tool. This script is the deterministic half of that loop — it ingests an agent
 * run transcript (the markdown format the benchmark already emits, with a
 * `[CALL N] Tool: …` log and a Duration/Tokens/Tool-uses header) and computes the
 * metrics that decide pass/fail.
 *
 * The headline metrics (duration, tokens, tool uses) tell you *whether* a run was
 * cheap. The discipline counters tell you *why*, and they are the ones that move
 * when the MCP guidance lands:
 *
 *   reverify     grep/cat/Read calls that re-open a file a prior `full` search
 *                already returned in full — the "search → grep → re-read"
 *                anti-pattern that made the with-codeseekr agent SLOWER than
 *                grep-only. Reading an anchor an *outline* returned is the
 *                documented next step and is not counted. Target → ~0.
 *   pctFull      share of codeseekr searches that asked for source everywhere.
 *                A default search already carries source on its top-ranked
 *                symbols, so full is a rare deliberate widening, not a second
 *                step every question needs. Target ≤ 0.2.
 *   maxSerialRun longest run of back-to-back codeseekr searches. Each pays a
 *                fixed embedding round-trip, and traversal is supposed to make
 *                the follow-ups unnecessary. Target ≤ 2.
 *
 *   pctChained         share of searches whose query quotes an identifier the
 *                      PREVIOUS codeseekr result already surfaced — the agent
 *                      hand-walking the call graph one round trip per hop. This
 *                      is the exact behavior traversal exists to delete, so it
 *                      is the headline behavioral metric. Lower is better;
 *                      target ≤ 0.2.
 *   readinessDetours    cs-admin calls (index/status/doctor/symbols) plus the
 *                       failed search that triggered them. Hypothesis: structured
 *                       readiness shrinks the token cost of each detour.
 *
 *   csInspects         batched `inspect` follow-ups on handles a preview search
 *                      returned. Not gated: an inspect is the documented next
 *                      step for the preview surface, never a re-verification.
 *                      Reported so the preview arm's real cost is visible —
 *                      a preview that is cheap only because its follow-up is
 *                      billed elsewhere has not saved anything.
 *
 * Token buckets (chars/4 estimator, relative):
 *   searchTokens    chars/4 of (input + result) on cs-search calls
 *   inspectTokens   chars/4 of (input + result) on cs-inspect calls
 *   adminTokens     chars/4 of (input + result) on cs-admin calls
 *   reverifyTokens  chars/4 of reverify calls (input + result)
 *   otherTokens     chars/4 of everything else
 *
 * Usage:
 *   node eval/score.mjs run.md [run2.md …]                 # scoreboard for each
 *   node eval/score.mjs --baseline grep.md --candidate cs.md   # gated comparison
 *   node eval/score.mjs --baseline cli.md --candidate mcp.md --margin 0.05
 *                                                          # MCP gate: tokens ≤ baseline × 0.95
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
  pctFullMax: 0.2, // the default already ships source where it matters
  maxSerialRunMax: 2, // 3+ back-to-back searches → the bundle was not read
  pctChainedMax: 0.2, // chasing names out of the last result is the old loop
};

/** When comparing against a baseline, the candidate must be at least this much
 *  cheaper by default. For MCP arms, the gate is tighter: tokens ≤ baseline × 0.95. */
export const BASELINE_MARGIN = 0.0; // candidate must simply not be worse; raise to demand a win
export const MCP_TOKEN_MARGIN = 0.05; // MCP candidate: tokens ≤ baseline × 0.95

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

  // MCP tool calls: mcp__codeseekr__<toolname>
  if (tool.includes("mcp__codeseekr")) {
    // Underscore is a word char so \b won't work; use the __<name> suffix
    const mcpMatch = tool.match(/mcp__codeseekr__([a-z]+)/);
    if (mcpMatch) {
      const mcpTool = mcpMatch[1];
      if (mcpTool === "search") return "cs-search";
      if (mcpTool === "inspect") return "cs-inspect";
      if (["index", "status", "doctor", "symbols"].includes(mcpTool)) return "cs-admin";
    }
    return "other"; // a codeseekr MCP tool we don't recognize — not a search
  }

  // CLI codeseekr calls. `inspect` is checked before `search` because a
  // preview-arm inspect quotes handles that contain the word "search" only by
  // accident of a path; the verb is what decides the bucket.
  if (tool.includes("codeseekr") && /\binspect\b/.test(input)) return "cs-inspect";
  if (tool.includes("codeseekr") && /\bsearch\b/.test(input)) return "cs-search";
  if (tool.includes("codeseekr") && /\boutline\b/.test(input)) return "cs-outline";
  // CLI index/status/doctor/symbols/reindex → cs-admin
  if (tool.includes("codeseekr") && /\b(index|status|doctor|symbols|reindex)\b/.test(input)) return "cs-admin";

  if (tool.includes("read") && !tool.includes("bash")) return "read";
  if (/\bgrep\b/.test(tool) || /\bgrep\b/.test(input)) return "grep";
  if (/\b(cat|find|ls|head|tail|sed|awk)\b/.test(input)) return "shell";
  if (tool.includes("bash")) return "shell";
  return "other";
}

const basenames = (text) => new Set((text.match(FILE_RE) || []).map((f) => f.split("/").pop()));

/** chars/4 token estimator for one call's I/O. */
function callTokens(call) {
  const inputLen = (call.input || "").length;
  const resultLen = (call.result || "").length;
  return Math.ceil((inputLen + resultLen) / 4);
}

/** Whether a search asked for source bodies (CLI `--full`, MCP `full: true`).
 *  Only these surface code; a default search returns an outline. */
function isFullSearch(call) {
  return /--full\b/.test(call.input) || /"full"\s*:\s*true/.test(call.input);
}

/**
 * Identifiers worth tracking across calls: UpperCamel, lowerCamel, snake_case
 * and SCREAMING_SNAKE. Every branch requires an internal case change or an
 * underscore, so ordinary prose words ("blocking", "storage") never match —
 * only things that look like they were copied out of code.
 *
 * lowerCamel is the branch that matters most: real transcripts chase method
 * names (`generateAsymmetricKey`, `createCipher`), not class names.
 */
const IDENT_RE = /\b(?:[A-Z][a-z0-9]+[A-Za-z0-9]*|[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+|[A-Za-z][a-z0-9]*(?:_[A-Za-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

/** Distinct identifier-shaped tokens in a blob. */
function identifiers(text) {
  return new Set((text || "").match(IDENT_RE) ?? []);
}

/**
 * Did this search quote an identifier the previous codeseekr result already
 * handed over? That is the loop traversal replaces: read a name off one
 * result, spend a whole round trip asking about it, repeat. The transcripts
 * that motivated this showed nine such calls for a single constant.
 *
 * Only the immediately preceding result counts. Reusing a term from four calls
 * ago is ordinary vocabulary; quoting one straight out of the last answer is
 * hand-walking the graph.
 */
function isChainedSearch(call, prevResultIdents) {
  if (!prevResultIdents || prevResultIdents.size === 0) return false;
  for (const id of identifiers(call.input)) {
    if (prevResultIdents.has(id)) return true;
  }
  return false;
}

/** Did a cs-search call fail with a readiness error? MCP failures are explicit
 *  (isError / code field); CLI failures surface as readiness text. */
function isFailedSearch(call) {
  const r = call.result || "";
  return /isError\s*:?\s*true/i.test(r)
    || /\bcode[":=\s]+(?:10|20|30)\b/.test(r)
    || /not provisioned|nothing indexed|unsupported platform/i.test(r);
}

/** Compute headline + discipline metrics from a parsed transcript. */
export function metrics(parsed) {
  const tagged = parsed.calls.map((c) => ({ ...c, kind: classify(c) }));

  const searches = tagged.filter((c) => c.kind === "cs-search");
  const csSearches = searches.length;
  const fullSearches = searches.filter(isFullSearch).length;

  // Chained searches need call order, so they are counted over the tagged
  // stream rather than the filtered search list.
  let chainedSearches = 0;
  let prevResultIdents = null;
  for (const c of tagged) {
    if (c.kind !== "cs-search") continue;
    if (isChainedSearch(c, prevResultIdents)) chainedSearches++;
    prevResultIdents = identifiers(c.result);
  }

  // Single pass: serial runs, readiness detours, re-verification, token buckets.
  // Readiness detour: an admin call (index/status/doctor/symbols) that follows a
  // FAILED cs-search (see isFailedSearch) — count each admin call in the detour
  // run plus the failed search that triggered it, once.
  // Re-verification: once codeseekr has surfaced a file's SOURCE, any later
  // grep/shell/read that touches that same basename is re-deriving what we
  // already had. Only `full` searches surface source — a default search returns
  // an outline, and reading an anchor it handed back is the documented next
  // step, not a loop. So only full searches populate `surfaced`.
  let maxSerialRun = 0;
  let run = 0;
  let readinessDetours = 0;
  let lastSearchFailed = false;
  let detourSearchCounted = false;
  const surfaced = new Set();
  let reverify = 0;
  let postReads = 0;
  let seenSearch = false;
  let searchTokens = 0;
  let adminTokens = 0;
  let reverifyTokens = 0;
  let inspectTokens = 0;
  let otherTokens = 0;
  let csInspects = 0;

  for (const c of tagged) {
    const ct = callTokens(c);

    // `inspect` is the documented follow-up to a preview search, so it breaks a
    // serial-search run rather than extending it, and it can never be a
    // re-verification: it is the tool asking for source it was told to ask for,
    // not a re-derivation of source it already had.
    if (c.kind === "cs-inspect") {
      run = 0;
      csInspects++;
      inspectTokens += ct;
      continue;
    }

    if (c.kind === "cs-search" || c.kind === "cs-outline") {
      if (c.kind === "cs-search") {
        maxSerialRun = Math.max(maxSerialRun, ++run);
        lastSearchFailed = isFailedSearch(c);
        detourSearchCounted = false;
        searchTokens += ct;
      } else {
        run = 0;
        otherTokens += ct;
      }
      seenSearch = true;
      if (isFullSearch(c)) {
        for (const b of basenames(c.result)) surfaced.add(b);
      }
      continue;
    }
    run = 0;

    if (c.kind === "cs-admin") {
      adminTokens += ct;
      if (lastSearchFailed) {
        if (!detourSearchCounted) { readinessDetours++; detourSearchCounted = true; } // the triggering failed search
        readinessDetours++; // the admin call itself
      }
      continue;
    }

    let bucket = "other";
    if (seenSearch && (c.kind === "grep" || c.kind === "shell" || c.kind === "read")) {
      postReads++;
      const touched = basenames(`${c.input}\n${c.result}`);
      if ([...touched].some((b) => surfaced.has(b))) {
        // A *targeted* Read (offset/limit/line range) of a surfaced file is exactly
        // what the contract permits — neighboring context the block didn't carry. Only
        // a wholesale re-read (whole file, or a grep/cat) re-derives what we already
        // had, so only those count toward the loop.
        const targeted = c.kind === "read" && /\b(?:lines?|offset|limit|L)\s*\d+|:\d+(?:-\d+)?\b|\(\d+(?:-\d+)?\)/i.test(c.input) && !/\(full\)|whole file/i.test(c.input);
        if (!targeted) {
          reverify++;
          bucket = "reverify";
        }
      }
    }
    if (bucket === "reverify") reverifyTokens += ct;
    else otherTokens += ct;
  }

  return {
    durationMs: parsed.durationMs,
    tokens: parsed.tokens,
    toolUses: parsed.toolUses,
    csSearches,
    csInspects,
    pctFull: csSearches ? fullSearches / csSearches : 0,
    pctChained: csSearches ? chainedSearches / csSearches : 0,
    maxSerialRun,
    reverify,
    readinessDetours,
    postReads,
    searchTokens,
    adminTokens,
    reverifyTokens,
    inspectTokens,
    otherTokens,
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
    failures.push(`maxSerialRun ${m.maxSerialRun} > ${GATES.maxSerialRunMax} (serial searches)`);
  if (m.pctChained > GATES.pctChainedMax)
    failures.push(`pctChained ${(m.pctChained * 100).toFixed(0)}% > ${GATES.pctChainedMax * 100}% (hand-walking the call graph)`);
  return { pass: failures.length === 0, failures };
}

/** Compare a candidate against a baseline run.
 *  @param {object} candidate - candidate metrics
 *  @param {object} baseline - baseline metrics
 *  @param {number} [margin=BASELINE_MARGIN] - fraction of baseline that candidate
 *    must be *below* (e.g. 0.05 means candidate must be ≤ baseline × 0.95).
 */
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

const TABLE_HEAD = "label                   dur    tokens  cs# insp  full chain  ser  rev detour   gate";

function row(label, m, g) {
  const flags = g.pass ? "PASS" : "FAIL";
  return [
    label.padEnd(22),
    fmtMs(m.durationMs).padStart(6),
    String(m.tokens ?? "?").padStart(8),
    String(m.csSearches).padStart(4),
    String(m.csInspects).padStart(4),
    `${(m.pctFull * 100).toFixed(0)}%`.padStart(5),
    `${(m.pctChained * 100).toFixed(0)}%`.padStart(5),
    String(m.maxSerialRun).padStart(4),
    String(m.reverify).padStart(4),
    String(m.readinessDetours).padStart(6),
    flags.padStart(5),
  ].join("  ");
}

function bucketLine(m) {
  const total = m.searchTokens + m.adminTokens + m.reverifyTokens + m.inspectTokens + m.otherTokens;
  return (
    `  ↳ buckets (chars/4, ~${total}): search ${m.searchTokens} · inspect ${m.inspectTokens} · ` +
    `admin ${m.adminTokens} · reverify ${m.reverifyTokens} · other ${m.otherTokens}`
  );
}
function main(argv) {
  const asJson = argv.includes("--json");
  let args = argv.filter((a) => a !== "--json");
  let margin = BASELINE_MARGIN;
  const mi = args.indexOf("--margin");
  if (mi !== -1) {
    margin = Number(args[mi + 1]);
    if (!Number.isFinite(margin) || margin < 0 || margin >= 1) {
      console.error(`--margin must be a number in [0, 1), got "${args[mi + 1]}"`);
      process.exit(2);
    }
    args = args.filter((_, i) => i !== mi && i !== mi + 1);
  }
  const bi = args.indexOf("--baseline");
  const ci = args.indexOf("--candidate");

  if (bi !== -1 && ci !== -1) {
    const base = scoreFile(args[bi + 1]);
    const cand = scoreFile(args[ci + 1]);
    const cmp = compare(cand.metrics, base.metrics, margin);
    const pass = cand.gate.pass && cmp.pass;
    if (asJson) {
      console.log(JSON.stringify({ baseline: base, candidate: cand, compare: cmp, margin, pass }, null, 2));
    } else {
      console.log(TABLE_HEAD);
      console.log(row("baseline", base.metrics, base.gate));
      console.log(row("candidate", cand.metrics, cand.gate));
      console.log(bucketLine(cand.metrics));
      for (const f of [...cand.gate.failures, ...cmp.failures]) console.log(`  ✗ ${f}`);
      if (margin > 0) console.log(`  (margin ${margin}: candidate must be ≤ baseline × ${(1 - margin).toFixed(2)})`);
      console.log(pass ? "\n✅ PASS" : "\n❌ FAIL");
    }
    process.exit(pass ? 0 : 1);
  }

  const files = args.filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error("usage: node eval/score.mjs <transcript.md> […]  |  --baseline a.md --candidate b.md [--margin 0.05]");
    process.exit(2);
  }

  const scored = files.map(scoreFile);
  if (asJson) {
    console.log(JSON.stringify(scored, null, 2));
  } else {
    console.log(TABLE_HEAD);
    for (const s of scored) {
      console.log(row(s.path.split("/").pop(), s.metrics, s.gate));
      console.log(bucketLine(s.metrics));
      for (const f of s.gate.failures) console.log(`  ✗ ${f}`);
    }
  }
  process.exit(scored.every((s) => s.gate.pass) ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main(process.argv.slice(2));
}
