#!/usr/bin/env node
/**
 * Call recorder for the three-arm agent evaluation (graph default vs
 * preview+inspect vs preview only).
 *
 * The agent under test is a real agent making real decisions, so this script
 * deliberately does NOT drive a task end to end. It runs exactly one codeseekr
 * CLI call, prints the output for the agent to read and decide from, and
 * appends an exact measurement of that call to a per-run log. `--emit` then
 * turns the log into the transcript markdown `eval/score.mjs` already parses.
 *
 * What it measures, and why these and not the usual header numbers:
 *   duration   wall time of the call, including process spawn and (for the
 *              first search of a run) the embedding model load.
 *   tokens     ceil((len(command) + len(stdout)) / 4). This is the whole point
 *              of the arm comparison: preview's saving is real only if the
 *              handles it prints, which are not free, stay smaller than the
 *              source and graph refs the default arm ships. Counting the raw
 *              bytes of what the tool actually returned is the only way to
 *              charge preview for its own handles.
 *
 * The index it runs against is the pinned bench checkout (bench/repos.json)
 * indexed into bench/.cache/data/eval-arms, NOT the caller's global index, so
 * the arms are reproducible against a fixed corpus.
 *
 * Usage:
 *   node eval/arms.mjs --task <id> --arm <arm> -- search "…" -r gin --preview
 *   node eval/arms.mjs --task <id> --arm <arm> --emit > eval/runs/<id>.<arm>.md
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const evalRoot = path.resolve(fileURLToPath(new URL(".", import.meta.url)));
const repoRoot = path.resolve(evalRoot, "..");
/**
 * Where the pinned bench repos are indexed for the arms. Overridable, and you
 * probably have to override it: the warm-embed daemon binds a unix socket
 * inside the data dir, and macOS caps a socket path at 104 bytes. Under a
 * checkout nested deep enough (a git worktree under .claude/worktrees/, say)
 * the default blows that cap, the daemon fails to listen, and EVERY call pays
 * a cold model load — which on this corpus is ~47s against ~1s warm, i.e. it
 * would drown the entire latency comparison in a constant.
 */
const DATA_DIR = process.env.CODESEEKR_EVAL_DATA_DIR || path.join(repoRoot, "bench", ".cache", "data", "eval-arms");
const LOG_DIR = path.join(evalRoot, ".cache");

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const task = opt("--task");
const arm = opt("--arm");
if (!task || !arm) {
  console.error("usage: node eval/arms.mjs --task <id> --arm <arm> [--emit] -- <codeseekr argv…>");
  process.exit(2);
}
const logPath = path.join(LOG_DIR, `${task}.${arm}.jsonl`);

if (argv.includes("--emit")) {
  process.stdout.write(emit());
  process.exit(0);
}

const sep = argv.indexOf("--");
if (sep === -1) {
  console.error("missing `--` before the codeseekr arguments");
  process.exit(2);
}
const cliArgs = argv.slice(sep + 1);

const t0 = process.hrtime.bigint();
const r = spawnSync(process.execPath, [path.join(repoRoot, "dist", "cli.js"), ...cliArgs], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, CODESEEKR_DATA_DIR: DATA_DIR },
});
const durationMs = Number(process.hrtime.bigint() - t0) / 1e6;

const command = `codeseekr ${cliArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`;
const stdout = r.stdout ?? "";
const tokens = Math.ceil((command.length + stdout.length) / 4);

fs.mkdirSync(LOG_DIR, { recursive: true });
// Keep the raw output so the agent can re-read a long result without paying
// for the call twice — re-running to see the tail would inflate the very
// numbers this script exists to measure.
const callIndex = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean).length : 0;
fs.writeFileSync(path.join(LOG_DIR, `${task}.${arm}.${callIndex + 1}.out`), stdout);
fs.appendFileSync(
  logPath,
  JSON.stringify({
    command,
    durationMs,
    bytes: stdout.length,
    tokens,
    status: r.status,
    surfaced: surfacedSymbols(stdout),
  }) + "\n",
);

process.stdout.write(stdout);
process.stderr.write(
  `\n─── recorded: ${Math.round(durationMs)}ms · ${stdout.length}B · ~${tokens} tok (${path.relative(repoRoot, logPath)})\n`,
);
process.exit(r.status ?? 0);

/**
 * The symbol names a call put in front of the agent. The scorer's `pctChained`
 * needs these: it asks whether a search quoted an identifier the PREVIOUS
 * result already surfaced, which is only answerable if the transcript's result
 * summary carries the names rather than just a byte count. Both `search` and
 * `inspect` head each block with `### <symbol>`.
 */
function surfacedSymbols(stdout) {
  const names = new Set();
  for (const m of stdout.matchAll(/^### (.+)$/gm)) names.add(m[1].trim());
  return [...names].slice(0, 60);
}

/** Render the recorded calls as the transcript markdown eval/score.mjs parses. */
function emit() {
  const calls = fs
    .readFileSync(logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const total = (k) => calls.reduce((a, c) => a + c[k], 0);
  const lines = [
    `# Agent — ${task} · arm: ${arm}`,
    `**Duration:** ${Math.round(total("durationMs")).toLocaleString("en-US")} ms`,
    `**Tokens used:** ${total("tokens").toLocaleString("en-US")}`,
    `**Tool uses:** ${calls.length}`,
    "",
    "## SEARCH LOG",
    "```",
  ];
  calls.forEach((c, i) => {
    lines.push(`[CALL ${i + 1}] Tool: Bash (codeseekr CLI)`);
    lines.push(`Input: ${c.command}`);
    lines.push(
      `Result summary: ${Math.round(c.durationMs)}ms, ${c.bytes} bytes of stdout, ~${c.tokens} tokens` +
        (c.surfaced?.length ? ` — surfaced: ${c.surfaced.join(", ")}` : ""),
    );
    lines.push("");
  });
  lines.push("```", "");
  // Cost only counts on a run that passed the quality judge (eval/README.md
  // "Keep your quality judge"). The scorer cannot see answer quality, so the
  // verdict lives with the comparison rather than being asserted here.
  lines.push(
    "## QUALITY",
    `Judged in [three-arm-findings.md](../three-arm-findings.md) — see the per-task quality column for \`${task}\` / \`${arm}\`.`,
    "",
  );
  return lines.join("\n");
}
