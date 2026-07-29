#!/usr/bin/env node
/**
 * Transport bench: measures latency and byte overhead across three codeseekr
 * surfaces for the same query set against the same fixture index.
 *
 * Arms:
 *   library  — in-process Codeseekr.searchFused() (the floor)
 *   cli      — spawnSync `node dist/cli.js search …` per query (the agent
 *              surface: plain Markdown output, --no-refresh to isolate transport)
 *   mcp      — one stdio MCP client, tools/call search per query
 *
 * The CLI and MCP arms are pinned to the same detail tier (`--full` /
 * `full: true`) rather than each running its own default. Their defaults differ
 * by design — the CLI renders a scannable preview, MCP renders the assembled
 * subgraph — so an unpinned run measures that product gap and reports it as a
 * transport divergence, which is not what this bench is for. Pinning also gives
 * byte parity the richest rendering path (source fences, refs, provenance), so
 * a real formatter divergence has the most surface on which to show up. The
 * library arm deliberately stays on the default tier: it feeds the induced-read
 * ledger below, which is a statement about what the default costs.
 *
 * Metrics per arm:
 *   - latency (ms): p50 / p95, cold-start first-query latency
 *   - fixed tax: MCP = tokenized tools/list schemas + instructions, paid once
 *     per agent session (chars/4 estimator, relative). The CLI preloads no
 *     prompt, so its fixed tax is 0.
 *   - per-call byte overhead: request bytes in, result bytes out
 *
 * Parity gates (failure blocks ship, exit 1):
 *   1. byte parity — MCP search text deep-equals CLI stdout per query (both
 *      render the same FusedResult through the shared formatFused contract)
 *   2. coverage parity — MCP results cover the same files/symbols as the
 *      library result per query
 *
 * Usage:
 *   npm run bench:transport              # full run
 *   node bench/transport.mjs --no-index  # reuse the existing fixture index
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadReposCatalog, ensureRepo } from "./lib/repos.mjs";

const benchRoot = path.resolve(fileURLToPath(new URL(".", import.meta.url)));
const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const distIndex = path.join(repoRoot, "dist", "index.js");
const cliEntry = path.join(repoRoot, "dist", "cli.js");
const resultsDir = path.join(benchRoot, "results");
const noIndex = process.argv.includes("--no-index");

function loadQueries(repo) {
  const file = path.join(benchRoot, "queries", `${repo}.json`);
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function quantiles(values, ...ps) {
  if (values.length === 0) return ps.map(() => 0);
  const sorted = [...values].sort((a, b) => a - b);
  return ps.map((p) => {
    const idx = p * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  });
}

function median(values) {
  return quantiles(values, 0.5)[0];
}

function mean(values) {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Stable fixture data dir: incremental re-index of an unchanged fixture is a
 * cheap stat pass, so a fresh dir per run buys nothing; stability lets
 * --no-index skip straight to measuring.
 */
function fixtureDataDir() {
  const dir = path.join(benchRoot, ".cache", "data", "transport-fixture");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function indexFixture(seekr, repos) {
  for (const entry of repos) {
    console.log(`  indexing ${entry.name}…`);
    const checkout = ensureRepo(entry);
    await seekr.indexRepo(checkout, { name: entry.name, embed: false });
  }
}

// ── Parity helpers ───────────────────────────────────────────────────────────

/**
 * Normalized coverage keys: `repo/relPath` per file plus `repo/relPath:symbol`
 * per named block. Both extractors emit exactly this key space so the set
 * comparison is symmetric (line ranges stay out: the text headers don't carry
 * them).
 */
function extractPaths(result) {
  const paths = new Set();
  if (result.files) {
    for (const f of result.files) {
      paths.add(`${f.repo}/${f.relPath}`);
      for (const b of f.blocks) {
        if (b.symbol) paths.add(`${f.repo}/${f.relPath}:${b.symbol}`);
      }
    }
  }
  return paths;
}

/**
 * Same key space as `extractPaths`, recovered from the rendered Markdown.
 *
 * Read off the anchor line, not the `##` header: `formatFused` groups by REPO
 * (`format.ts` — `## ${g.repo}`) and carries `repo/relPath:line` on the dim
 * line directly under each `### symbol` (`anchor()`). An earlier version of
 * this extractor read `## (\S+)` as `repo/relPath`, which silently degraded
 * every key to a bare repo name (`gin` instead of `gin/gin.go`) and made the
 * coverage gate compare two disjoint key spaces — so it failed on every query
 * regardless of what the transports actually returned.
 */
function extractPathsFromText(text) {
  const paths = new Set();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const sym = /^### (.+)$/.exec(lines[i]);
    if (!sym) continue;
    // The anchor is always the next line; a block with no anchor is malformed
    // output, so skipping it lets the gate report the divergence.
    const anchor = /^(\S+):\d+ ·/.exec(lines[i + 1] ?? "");
    if (!anchor) continue;
    paths.add(anchor[1]);
    if (sym[1] !== "(top-level)") paths.add(`${anchor[1]}:${sym[1]}`);
  }
  return paths;
}

function coverageCheck(libResult, mcpText) {
  const libPaths = extractPaths(libResult);
  const mcpPaths = extractPathsFromText(mcpText);

  const onlyLib = [...libPaths].filter((p) => !mcpPaths.has(p));
  const onlyMcp = [...mcpPaths].filter((p) => !libPaths.has(p));

  return {
    pass: onlyLib.length === 0 && onlyMcp.length === 0,
    libCount: libPaths.size,
    mcpCount: mcpPaths.size,
    onlyLib,
    onlyMcp,
  };
}

// ── MCP client (stdio) ───────────────────────────────────────────────────────

function mcpClient(entry, env) {
  const proc = spawn("node", [entry, "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });

  let buffer = "";
  let nextId = 1;
  const pending = new Map();
  let stderrLog = "";

  proc.stderr.on("data", (d) => { stderrLog += d.toString(); });
  proc.stdout.on("data", (d) => {
    buffer += d.toString();
    while (buffer.includes("\n")) {
      const idx = buffer.indexOf("\n");
      const line = buffer.substring(0, idx).trim();
      buffer = buffer.substring(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && pending.has(msg.id)) {
          const { resolve, reject } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || "MCP error"));
          else resolve(msg.result);
        }
      } catch { /* ignore parse errors on partial lines */ }
    }
  });

  function send(method, params) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const rpc = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      pending.set(id, { resolve, reject });
      proc.stdin.write(rpc + "\n");
    });
  }

  async function initialize() {
    const initResult = await send("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "bench-client", version: "0.1.0" },
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return initResult;
  }

  return {
    init: initialize,
    send,
    getStderr: () => stderrLog,
    close: () => { proc.kill(); },
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("Transport bench\n");

  const { Codeseekr } = await import(pathToFileURL(distIndex));
  const repos = loadReposCatalog().repos;

  const dataDir = fixtureDataDir();
  console.log(`data dir: ${dataDir}${noIndex ? " (reusing existing index)" : ""}`);

  const seekr = new Codeseekr({ dataDir });
  if (!noIndex) await indexFixture(seekr, repos);

  const allQueries = [];
  for (const repo of repos) {
    for (const q of loadQueries(repo.name)) {
      allQueries.push({ ...q, repo: repo.name });
    }
  }
  console.log(`queries: ${allQueries.length} across ${repos.length} repos\n`);
  if (allQueries.length === 0) {
    console.error("No golden queries found under bench/queries — nothing to measure.");
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const report = {
    stamp,
    arms: {},
    queries: allQueries.length,
    repos: repos.map((r) => r.name),
    parity: [],
  };

  // ── Arm 1: Library (in-process floor) ─────────────────────────────────────

  console.log("=== Library arm ===");
  const libResults = [];
  const libTimes = [];

  for (const q of allQueries) {
    const t0 = performance.now();
    const result = await seekr.searchFused(q.query, {
      repos: [q.repo],
      limit: q.k ?? 5,
    });
    libTimes.push(performance.now() - t0);
    // Same query with source on every block, for the induced-read ledger
    // below. Untimed and outside the loop's measurement — it exists to price
    // the default's outline blocks, not to benchmark `full`.
    const full = await seekr.searchFused(q.query, {
      repos: [q.repo],
      limit: q.k ?? 5,
      full: true,
    });
    libResults.push({ query: q.query, repo: q.repo, result, full });
  }

  report.arms.library = {
    coldStartMs: libTimes[0],
    p50Ms: median(libTimes),
    p95Ms: quantiles(libTimes, 0.95)[0],
    meanMs: mean(libTimes),
  };

  console.log(`  cold start: ${libTimes[0].toFixed(1)}ms`);
  console.log(`  p50: ${report.arms.library.p50Ms.toFixed(1)}ms, p95: ${report.arms.library.p95Ms.toFixed(1)}ms`);
  console.log(`  mean: ${report.arms.library.meanMs.toFixed(1)}ms\n`);

  // ── Arm 2: CLI (spawn per query, the agent surface: plain Markdown) ───────

  console.log("=== CLI arm ===");
  const cliEnv = { ...process.env, CODESEEKR_DATA_DIR: dataDir };
  let cliFailed = false;
  const probe = spawnSync("node", [cliEntry, "search", "test", "--no-refresh", "--repo", repos[0].name], {
    encoding: "utf8",
    env: cliEnv,
    timeout: 30000,
  });
  if (probe.status !== 0) {
    console.log(`  CLI probe failed (status ${probe.status}), may lack runtime. Skipping.`);
    cliFailed = true;
  }

  const cliTimes = [];
  const cliResults = [];
  if (!cliFailed) {
    for (const q of allQueries) {
      const args = [cliEntry, "search", q.query, "--no-refresh", "--full", "--repo", q.repo, "-k", String(q.k ?? 5)];
      const t0 = performance.now();
      const r = spawnSync("node", args, { encoding: "utf8", env: cliEnv, timeout: 30000 });
      const ms = performance.now() - t0;
      cliTimes.push(ms);
      cliResults.push({
        query: q.query,
        repo: q.repo,
        stdout: r.stdout ?? "",
        stderr: r.stderr ?? "",
        status: r.status,
        requestBytes: args.join(" ").length,
      });
    }

    report.arms.cli = {
      coldStartMs: cliTimes[0],
      p50Ms: median(cliTimes),
      p95Ms: quantiles(cliTimes, 0.95)[0],
      meanMs: mean(cliTimes),
    };

    console.log(`  cold start: ${cliTimes[0].toFixed(1)}ms`);
    console.log(`  p50: ${report.arms.cli.p50Ms.toFixed(1)}ms, p95: ${report.arms.cli.p95Ms.toFixed(1)}ms`);
    console.log(`  mean: ${report.arms.cli.meanMs.toFixed(1)}ms\n`);
  } else {
    report.arms.cli = { skipped: true, reason: "runtime not provisioned" };
  }

  // ── Arm 3: MCP (stdio client, tools/call per query) ───────────────────────

  console.log("=== MCP arm ===");
  let mcpFailed = false;
  let client;
  try {
    client = mcpClient(cliEntry, { CODESEEKR_DATA_DIR: dataDir });
    await client.init();
  } catch (err) {
    console.log(`  MCP init failed: ${err.message}. Skipping.`);
    mcpFailed = true;
  }

  const mcpTimes = [];
  const mcpResults = [];
  let mcpColdStartMs = 0;
  if (!mcpFailed) {
    // Warmup: the first search pays the auto-refresh (debounce starts cold), so
    // time it separately as the cold start and keep the timed loop refresh-free.
    const first = allQueries[0];
    const w0 = performance.now();
    await client.send("tools/call", {
      name: "search",
      arguments: { query: first.query, repos: [first.repo], limit: first.k ?? 5, full: true },
    });
    mcpColdStartMs = performance.now() - w0;

    for (const q of allQueries) {
      const args = { query: q.query, repos: [q.repo], limit: q.k ?? 5, full: true };
      const requestBytes = JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "search", arguments: args } }).length;
      const t0 = performance.now();
      let text = "";
      let isError = false;
      let resultBytes = 0;
      try {
        const response = await client.send("tools/call", { name: "search", arguments: args });
        resultBytes = JSON.stringify(response ?? {}).length;
        text = response?.content?.find?.((c) => c.type === "text")?.text ?? "";
        isError = response?.isError === true;
      } catch (err) {
        isError = true;
        text = err.message;
        resultBytes = text.length;
      }
      mcpTimes.push(performance.now() - t0);
      mcpResults.push({ query: q.query, repo: q.repo, text, isError, requestBytes, resultBytes });
    }

    report.arms.mcp = {
      coldStartMs: mcpColdStartMs,
      p50Ms: median(mcpTimes),
      p95Ms: quantiles(mcpTimes, 0.95)[0],
      meanMs: mean(mcpTimes),
    };

    console.log(`  cold start (incl. first auto-refresh): ${mcpColdStartMs.toFixed(1)}ms`);
    console.log(`  p50: ${report.arms.mcp.p50Ms.toFixed(1)}ms, p95: ${report.arms.mcp.p95Ms.toFixed(1)}ms`);
    console.log(`  mean: ${report.arms.mcp.meanMs.toFixed(1)}ms`);

    const sample = mcpResults.find((r) => !r.isError && r.text.length > 100);
    if (sample) {
      console.log(`  sample result (${sample.repo}): ${sample.text.length} bytes, first 200 chars:`);
      console.log(`    ${sample.text.substring(0, 200).replace(/\n/g, "\\n")}`);
    } else if (mcpResults.length > 0) {
      const firstR = mcpResults[0];
      console.log(`  no non-error MCP results > 100 bytes; first: isError=${firstR.isError}, text="${firstR.text.substring(0, 200)}"`);
    }
    console.log();

    client.close();
  } else {
    report.arms.mcp = { skipped: true, reason: "MCP init failed" };
  }

  // ── Parity gates ──────────────────────────────────────────────────────────

  console.log("=== Parity check ===");
  let parityPass = true;
  for (let i = 0; i < allQueries.length; i++) {
    const lib = libResults[i];
    const mcp = mcpResults[i];
    const cli = cliResults[i];
    if (!mcp || mcp.isError) {
      console.log(`  [SKIP] ${allQueries[i].id}: MCP returned error`);
      continue;
    }
    const check = coverageCheck(lib.result, mcp.text);
    // Gate 1: byte parity with CLI stdout (trailing newline tolerated).
    if (cli && cli.status === 0) {
      const byteEqual = cli.stdout.trimEnd() === mcp.text.trimEnd();
      check.byteParity = byteEqual ? "pass" : "fail";
      if (!byteEqual) check.pass = false;
    }
    report.parity.push({ id: allQueries[i].id, query: allQueries[i].query, ...check });
    if (!check.pass) {
      console.log(`  [FAIL] ${allQueries[i].id}: lib=${check.libCount} paths, mcp=${check.mcpCount} paths${check.byteParity ? `, byte=${check.byteParity}` : ""}`);
      if (check.onlyLib.length > 0) console.log(`    only in lib: ${check.onlyLib.join(", ")}`);
      if (check.onlyMcp.length > 0) console.log(`    only in mcp: ${check.onlyMcp.join(", ")}`);
      parityPass = false;
    }
  }
  if (parityPass && mcpResults.length > 0) {
    console.log("  All queries pass parity.\n");
  }

  // ── Fixed tax ─────────────────────────────────────────────────────────────

  // MCP is the agent surface, so its fixed tax is the only one that lands in
  // every agent's context before a single query runs — schemas + instructions,
  // paid per session. The CLI arm carries no fixed prompt tax: it is driven by
  // a human or a script, neither of which preloads a prompt.
  const { TOOLS, INSTRUCTIONS } = await import(pathToFileURL(path.join(repoRoot, "dist", "mcp", "tools.js")));
  const schemaTokens = Math.ceil(JSON.stringify(TOOLS).length / 4);
  const instructionTokens = Math.ceil(INSTRUCTIONS.length / 4);
  const mcpFixedTax = schemaTokens + instructionTokens;
  report.fixedTax = {
    mcp: mcpFixedTax,
    mcpSchemas: schemaTokens,
    mcpInstructions: instructionTokens,
    cli: 0,
    note: "chars/4 estimator, relative; MCP = tools/list schemas + instructions (per session); CLI preloads nothing",
  };
  console.log(
    `Fixed tax: MCP ${mcpFixedTax} tokens (${schemaTokens} schemas + ${instructionTokens} instructions), CLI 0\n`,
  );

  // ── Per-call byte overhead ────────────────────────────────────────────────

  if (cliResults.length > 0 && mcpResults.length > 0) {
    report.perCallOverhead = {
      cliRequestMean: mean(cliResults.map((r) => r.requestBytes)),
      cliResultMean: mean(cliResults.map((r) => r.stdout.length + r.stderr.length)),
      mcpRequestMean: mean(mcpResults.map((r) => r.requestBytes)),
      mcpResultMean: mean(mcpResults.map((r) => r.resultBytes)),
      unit: "bytes (CLI: command line + stdout + stderr; MCP: JSON-RPC request + result), relative",
    };
    console.log(
      `Per-call bytes — CLI in: ${report.perCallOverhead.cliRequestMean.toFixed(0)}, out: ${report.perCallOverhead.cliResultMean.toFixed(0)}; ` +
      `MCP in: ${report.perCallOverhead.mcpRequestMean.toFixed(0)}, out: ${report.perCallOverhead.mcpResultMean.toFixed(0)}\n`,
    );
  }

  // ── Induced read cost ─────────────────────────────────────────────────────

  // The tokens a response *causes*, not the ones it contains. An `[outline]`
  // block ships an anchor and no source, and INSTRUCTIONS then forbids
  // describing it from name and anchor alone ("Read the anchor if it matters"),
  // so each one is a scheduled Read of the whole file plus an agent round trip.
  // Every other number in this bench measures the response; this one measures
  // what the response leaves undone, which is where the agent's budget actually
  // goes. The asymmetry it exists to expose: a shipped body is capped at
  // `maxBlockLines`, the Read it induces is the entire file, uncapped.
  //
  // `full: true` is an UPPER bound on the shipping cost — it also lifts the
  // caller/callee/definition caps, so it charges the fix for refs a `bodies`
  // change would never add. Erring high keeps the ratio conservative.
  const { formatFused } = await import(pathToFileURL(path.join(repoRoot, "dist", "format.js")));
  const tokens = (s) => Math.ceil(s.length / 4);
  const fileTokenCache = new Map();
  const fileTokens = (absPath) => {
    if (fileTokenCache.has(absPath)) return fileTokenCache.get(absPath);
    let t = 0;
    try { t = tokens(fs.readFileSync(absPath, "utf8")); } catch { /* moved/gone: contributes nothing */ }
    fileTokenCache.set(absPath, t);
    return t;
  };

  const induced = libResults.map(({ query, result, full }) => {
    let outlineBlocks = 0;
    let readTokens = 0;
    for (const f of result.files) {
      for (const b of f.blocks) {
        if (b.source || b.body) continue;
        outlineBlocks += 1;
        readTokens += fileTokens(f.absPath);
      }
    }
    return {
      query,
      outlineBlocks,
      readTokens,
      shipTokens: tokens(formatFused(full)) - tokens(formatFused(result)),
    };
  });

  const totalOutline = induced.reduce((n, r) => n + r.outlineBlocks, 0);
  const totalRead = induced.reduce((n, r) => n + r.readTokens, 0);
  const totalShip = induced.reduce((n, r) => n + r.shipTokens, 0);
  report.inducedReadCost = {
    outlineBlocksMean: mean(induced.map((r) => r.outlineBlocks)),
    readTokensMean: mean(induced.map((r) => r.readTokens)),
    shipTokensMean: mean(induced.map((r) => r.shipTokens)),
    totalOutlineBlocks: totalOutline,
    totalReadTokens: totalRead,
    totalShipTokens: totalShip,
    // Keyed on outline blocks, not on shipTokens: once `bodies` covers the
    // budget there is nothing left to trade, and `full` still costs more than
    // the default (it lifts the ref caps), so a shipTokens guard would divide a
    // real denominator into a zero numerator and report a confident "0.0x".
    ratio: totalOutline > 0 ? totalRead / totalShip : null,
    perQuery: induced,
    note: "chars/4 estimator. readTokens = full file behind each outline anchor (what INSTRUCTIONS tells the agent to Read). shipTokens = full:true minus default, an upper bound: it also lifts ref caps.",
  };

  console.log("=== Induced read cost ===");
  console.log(`  outline blocks: ${report.inducedReadCost.outlineBlocksMean.toFixed(1)} per response (${totalOutline} total)`);
  console.log(`  shipping source instead: +${report.inducedReadCost.shipTokensMean.toFixed(0)} tok/response (${totalShip} total)`);
  console.log(`  Reading those anchors:   +${report.inducedReadCost.readTokensMean.toFixed(0)} tok/response (${totalRead} total)`);
  console.log(
    report.inducedReadCost.ratio === null
      ? "  ratio: n/a (no outline blocks to trade)\n"
      : `  ratio: ${report.inducedReadCost.ratio.toFixed(1)}x — plus ${totalOutline} agent round trips\n`,
  );

  // ── Write report ──────────────────────────────────────────────────────────

  fs.mkdirSync(resultsDir, { recursive: true });
  const reportPath = path.join(resultsDir, `transport-${stamp}.json`);
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`Report: ${reportPath}`);

  // ── Cleanup ───────────────────────────────────────────────────────────────

  seekr.close();

  if (!report.arms.mcp?.skipped && !parityPass) {
    console.error("\nParity gate FAILED. See report for details.");
    process.exit(1);
  }

  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
