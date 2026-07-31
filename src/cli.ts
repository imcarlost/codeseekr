#!/usr/bin/env node
import "./bootstrap.js"; // re-exec with --liftoff-only; must precede any tree-sitter import
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { Codeseekr, loadConfig, dbPath } from "./index.js";
import type { IndexResult, IndexProgress, SearchMode } from "./index.js";
import { ensurePythonEnv } from "./embedding/pyenv.js";
import { IndexDashboard } from "./ui/progress.js";
import { formatFused, formatInspect, formatFlows } from "./format.js";
import { formatSymbols } from "./mcp/tools.js";
import { purgeTelemetry } from "./telemetry.js";
import {
  supportsColor,
  style,
  stderrStyle,
  stderrLines,
  GLYPH,
  okLine,
  failLine,
  noteLine,
  hintLine,
  heading,
  kvRows,
} from "./ui/style.js";

const program = new Command();

// Single source of truth for the version: the nearest package.json. For
// dist/cli.js this is the repo root; for the bundled bin/codeseekr.js it is the
// bundle's package.json — both carry the same version, so it can never drift.
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

program
  .name("codeseekr")
  .description("Local-first semantic code search — AST chunks, hybrid BM25 + dense, sqlite-vec.")
  .version(version)
  .option("--data-dir <dir>", "directory for the index database")
  .option("--model <id>", "MLX embedding model id (overrides config; must match the model the index was built with)");

/** Build a Codeseekr instance honoring the global --data-dir and --model flags. */
function makeCodeseekr(): Codeseekr {
  const opts = program.opts<{ dataDir?: string; model?: string }>();
  return new Codeseekr({
    ...(opts.dataDir ? { dataDir: opts.dataDir } : {}),
    ...(opts.model ? { embedding: { model: opts.model } } : {}),
  });
}

/** Build a live dashboard wired to a Codeseekr instance's embedding config. */
function makeDashboard(seekr: Codeseekr): IndexDashboard {
  const e = seekr.config.embedding;
  return new IndexDashboard({
    provider: "mlx",
    model: e.model,
    endpoint: "local · Apple Silicon",
  });
}

program
  .command("setup")
  .description("Provision the Python embedding runtime and warm up the model. Run once before indexing.")
  .action(async () => {
    const seekr = makeCodeseekr();
    const cfg = seekr.config;
    try {
      console.log(heading("codeseekr setup", "— provisioning the embedding runtime") + "\n");

      // Step 0: evict any daemons running a different model so they don't
      // consume memory and don't confuse the warm-server socket logic.
      const staleCleaned = seekr.killStaleDaemons();
      if (staleCleaned > 0) {
        console.log(`  ${okLine(`Stopped ${staleCleaned} stale daemon(s) for a different model.`)}`);
      }

      // Step 1: Python environment (mlx-embeddings importable).
      if (seekr.runtimeReady()) {
        console.log(`  ${okLine("Python env already provisioned (mlx-embeddings importable).")}`);
      } else {
        console.log("  Provisioning Python env (first run installs mlx-embeddings — may take a few minutes)…");
        ensurePythonEnv({
          python: cfg.embedding.python,
          dataDir: cfg.dataDir,
          autoSetup: true,
          log: (m) => console.log(style.dim(`  ${m}`)),
        });
        if (!seekr.runtimeReady()) {
          fail("Python env provisioning finished but mlx_embeddings still cannot be imported.");
        }
        console.log(`  ${okLine("Python env ready.")}`);
      }

      // Step 2: warm up the embedding model (downloads weights on first run).
      console.log(`  Loading model ${cfg.embedding.model} (first run downloads weights — can take several minutes)…`);
      const dim = await seekr.embedder.dimensions();
      console.log(`  ${okLine(`Model loaded (${dim}-dim).`)}`);

      console.log(`\n${okLine("Setup complete.")}`);
      console.log(hintLine("run `codeseekr index <path>`"));
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("index")
  .description("Index one or more repositories. Incremental: only changed files are re-embedded, deleted files are pruned.")
  .argument("[paths...]", "repo paths to index (default: current directory)")
  .option("-n, --name <name>", "repo name (single path only; default: directory basename)")
  .option("-f, --force", "re-chunk every file (embeddings reuse the embed cache)")
  .option("--ignore-gitignore", "index files that would normally be excluded by .gitignore")
  .option("--skip-ext <exts...>", "exclude these extensions (dot optional, e.g. .swift m); remembered for future index/reindex")
  .option("--exclude <patterns...>", "exclude paths matching these gitignore-style patterns (e.g. docs 'spec/' '**/*.md'); remembered for future index/reindex")
  .option("--structural-only", "phase 1 only: parse + BM25 + symbols, skip embedding (no model load)")
  .option("--no-cache", "skip embed-cache lookups; fresh embeds overwrite suspect cache entries")
  .action(async (paths: string[], opts: { name?: string; force?: boolean; ignoreGitignore?: boolean; skipExt?: string[]; exclude?: string[]; structuralOnly?: boolean; cache?: boolean }) => {
    const seekr = makeCodeseekr();
    // Platform failure stays fatal. A missing runtime no longer is: phase 1
    // (structural + BM25) needs no model, so we run it, warn, and exit 20 —
    // setup is still genuinely the next step, but the repo is keyword-searchable
    // and structurally queryable the moment we return. Provisioning stays the
    // job of the explicit, loud `setup` command (a silent multi-minute model
    // download mid-index looks like a hang).
    const r = seekr.searchReadiness();
    if (r.code === 10) {
      process.exitCode = 10;
      console.error(`${r.status} — codeseekr requires an Apple Silicon Mac (darwin/arm64).`);
      seekr.close();
      return;
    }
    const runtimeMissing = !seekr.runtimeReady();
    if (runtimeMissing && !opts.structuralOnly) {
      console.error(
        stderrLines.warnLine(
          "Embedding runtime not provisioned — indexing structure only (keyword search + symbols work now). " +
            "Run `codeseekr setup`, then `codeseekr index` again to embed.",
        ),
      );
    }
    const structuralOnly = Boolean(opts.structuralOnly) || runtimeMissing;
    const dash = makeDashboard(seekr);
    try {
      const targets = paths.length ? paths : [process.cwd()];
      if (opts.name && targets.length > 1) {
        fail("--name can only be used with a single path");
      }
      dash.start();
      for (const target of targets) {
        dash.log(`Indexing ${path.resolve(target)} …`);
        const r = await seekr.indexRepo(target, {
          name: opts.name,
          force: opts.force,
          ignoreGitignore: opts.ignoreGitignore,
          skipExts: normalizeExts(opts.skipExt),
          excludes: opts.exclude,
          embed: !structuralOnly,
          noCache: opts.cache === false,
          onProgress: phaseAwareProgress(dash),
        });
        dash.log(summaryLine(r));
      }
    } catch (err) {
      dash.stop();
      fail((err as Error).message);
    } finally {
      dash.stop();
      seekr.close();
      // Explicit --structural-only is a deliberate choice (exit 0); an
      // unprovisioned runtime means setup is still required (exit 20).
      if (runtimeMissing && !opts.structuralOnly) process.exitCode = 20;
    }
  });

program
  .command("search")
  .description("Ranked preview of the symbols that match: location, distinctiveness band, evidence, and a handle per match. Follow up on specific ones with `codeseekr inspect <handles...>`, or add --full for the assembled call subgraph with source everywhere.")
  .argument("<query...>", "natural-language or keyword query")
  .option("-k, --limit <n>", "retrieval seeds to grow the subgraph from", (v) => parseInt(v, 10), 5)
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("-d, --depth <n>", "call-graph hops expanded from each seed (0 = pure retrieval)", (v) => parseInt(v, 10))
  .option("-m, --mode <mode>", "retriever: hybrid (default) | semantic (dense only) | keyword (BM25 only, no model load)", "hybrid")
  .option("--full", "assembled subgraph instead of the preview: verbatim source on every block, callers/callees/tests attached, caps lifted (bodies truncate at the configured cap with a continuation hint)")
  .option("--debug", "emit raw ranked chunk objects including internal ranking fields (bypasses traversal)")
  .option("--no-refresh", "skip the automatic incremental index refresh before searching")
  .action(async (queryParts: string[], opts: { limit: number; repo?: string[]; depth?: number; mode: string; full?: boolean; debug?: boolean; refresh?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      const mode = opts.mode as SearchMode;
      if (mode !== "hybrid" && mode !== "semantic" && mode !== "keyword") {
        fail(`invalid --mode "${opts.mode}" (expected: hybrid, semantic, or keyword)`);
      }
      // Self-report readiness so an agent can run `search` alone and branch on a
      // non-zero exit, instead of a separate `doctor` preflight. Exit-code
      // contract: 10 platform · 20 nothing indexed AND runtime missing · 30 not
      // indexed. An indexed store with a missing runtime is code 0 now (search
      // degrades to keyword-only), so the old "keyword mode bypasses 20" carve
      // out is gone: 20/30 both mean there is nothing to search, and letting
      // keyword mode through would return a misleading empty exit-0 result.
      const r = seekr.searchReadiness();
      if (r.code !== 0) {
        process.exitCode = r.code;
        if (opts.debug) {
          console.log(JSON.stringify({ error: r.status, code: r.code, next: r.next ?? null }, null, 2));
        } else {
          console.log(r.status);
          if (r.next) console.log(hintLine(`run \`${r.next}\``));
        }
        return;
      }
      // Auto-refresh: fold any on-disk drift into the index before answering,
      // so results never come from a stale snapshot. Cheap when nothing
      // changed (stat fast path). Failures degrade to a stderr warning — a
      // refresh problem must never block the search itself. Keyword mode
      // never needs vectors, and without the runtime we can't embed — refresh
      // structure only then (no model load); search already degrades to
      // keyword when vectors lag.
      if (opts.refresh !== false && seekr.config.search.autoRefresh) {
        await autoRefresh(seekr, mode !== "keyword" && seekr.runtimeReady(), opts.repo);
      }

      const primaryQuery = queryParts.join(" ");

      if (opts.debug) {
        // Raw ranked chunks with internal ranking fields — the eval/bench lens
        // on retrieval alone, before traversal. Not the agent surface.
        const results = await seekr.search(primaryQuery, { limit: opts.limit, repos: opts.repo, mode });
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      // Preview is the default: a scannable ranked list with handles, with
      // `inspect` as the follow-up. --full is the one escape hatch (assembled
      // subgraph, source everywhere); the old middle tier is gone.
      const fused = await seekr.searchFused(primaryQuery, {
        limit: opts.limit,
        repos: opts.repo,
        mode,
        ...(opts.depth !== undefined && Number.isFinite(opts.depth) ? { depth: opts.depth } : {}),
        ...(opts.full ? { full: true } : { detail: "preview" as const }),
      });
      // Single output: pretty on a TTY, stable Markdown contract when piped.
      // The Markdown itself is the agent/script contract (a body-bearing block
      // is a verbatim on-disk Read, with its 1-hop graph), so there is no
      // separate JSON mode to parse.
      console.log(formatFused(fused, { color: supportsColor(process.stdout) }));
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("inspect")
  .description("Batched follow-up on handles from `search` (or any full block's own handle): resolves each independently and returns the full block (source + 1-hop graph) for it. A handle that no longer resolves doesn't fail the batch — it just comes back as its own status (moved/changed/gone).")
  .argument("<handles...>", "handle strings, as printed by search")
  .option("--full", "lift the caller/callee/definition caps on every returned block")
  .action(async (handles: string[], opts: { full?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      const entries = seekr.inspect(handles, { full: opts.full });
      console.log(formatInspect(entries, { color: supportsColor(process.stdout) }));
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("flows")
  .description("Cross-repo contract flows: routes/RPCs/GraphQL ops/schema types declared in one repo (an OpenAPI spec, a .proto service, a GraphQL schema) and lexically referenced in another, ranked by how many repos a token spans. `uses` locations are a proposal (a literal match on the route's static segments or an rpc/graphql leaf name), not a proven call site.")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("-k, --limit <n>", "max flows returned, highest-scoring first", (v) => parseInt(v, 10), 20)
  .action(async (opts: { repo?: string[]; limit: number }) => {
    const seekr = makeCodeseekr();
    try {
      const flows = seekr.flows({ repos: opts.repo, limit: opts.limit });
      console.log(formatFlows(flows, { color: supportsColor(process.stdout) }));
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("reindex")
  .description("Refresh all registered repositories. Incremental by default; only changed files are re-embedded.")
  .option("-f, --force", "re-chunk every file (embeddings reuse the embed cache)")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("--dry-run", "report changed/deleted file counts without re-embedding (no model load)")
  .option("--json", "output JSON (for --dry-run)")
  .option("--skip-ext <exts...>", "replace remembered extension filters; prunes any already-indexed files of those types (dot optional, e.g. .swift m)")
  .option("--exclude <patterns...>", "replace remembered path-exclude patterns (gitignore-style); prunes any already-indexed files now excluded")
  .option("--structural-only", "phase 1 only: parse + BM25 + symbols, skip embedding (no model load)")
  .option("--no-cache", "skip embed-cache lookups; fresh embeds overwrite suspect cache entries")
  .action(async (opts: { force?: boolean; repo?: string[]; dryRun?: boolean; json?: boolean; skipExt?: string[]; exclude?: string[]; structuralOnly?: boolean; cache?: boolean }) => {
    const seekr = makeCodeseekr();
    const dash = makeDashboard(seekr);
    // Same relaxed contract as `index`: proceed phase-1-only on a missing
    // runtime, warn, exit 20 after (unless --structural-only was deliberate).
    const runtimeMissing = !seekr.runtimeReady();
    try {
      const repos = seekr.listRepos();
      if (repos.length === 0) {
        console.log("No repositories registered yet. Run `codeseekr index <path>` first.");
        return;
      }
      if (opts.dryRun) {
        const drift = seekr.checkStale({ repos: opts.repo });
        if (opts.json) {
          console.log(JSON.stringify(drift.map((d) => ({
            repo: d.repo.name,
            scanned: d.scanned,
            changed: d.changed,
            deleted: d.deleted,
            stale: d.changed + d.deleted > 0,
          })), null, 2));
        } else {
          for (const d of drift) {
            const total = d.changed + d.deleted;
            console.log(
              total === 0
                ? okLine(`${d.repo.name}: up to date (${d.scanned} files)`)
                : noteLine(`${d.repo.name}: ${d.changed} changed/new, ${d.deleted} deleted (${d.scanned} files)`),
            );
          }
        }
        return;
      }
      if (runtimeMissing && !opts.structuralOnly) {
        console.error(
          stderrLines.warnLine(
            "Embedding runtime not provisioned — reindexing structure only (keyword search + symbols stay fresh). " +
              "Run `codeseekr setup`, then `codeseekr reindex` to embed.",
          ),
        );
      }
      const structuralOnly = Boolean(opts.structuralOnly) || runtimeMissing;
      dash.start();
      const results = await seekr.reindexAll({
        force: opts.force,
        repos: opts.repo,
        skipExts: normalizeExts(opts.skipExt),
        excludes: opts.exclude,
        embed: !structuralOnly,
        noCache: opts.cache === false,
        onProgress: phaseAwareProgress(dash),
      });
      for (const r of results) dash.log(summaryLine(r));
      if (runtimeMissing && !opts.structuralOnly) process.exitCode = 20;
    } catch (err) {
      dash.stop();
      fail((err as Error).message);
    } finally {
      dash.stop();
      seekr.close();
    }
  });

const repos = program.command("repos").description("Manage registered repositories.");
repos
  .command("list", { isDefault: true })
  .description("List registered repositories.")
  .action(() => {
    const seekr = makeCodeseekr();
    try {
      const list = seekr.listRepos();
      if (list.length === 0) {
        console.log("No repositories registered.");
        return;
      }
      console.log(heading("codeseekr repos") + "\n");
      const width = Math.max(4, ...list.map((r) => r.name.length));
      console.log(style.dim(`  ${"NAME".padEnd(width)}  PATH`));
      for (const r of list) {
        console.log(`  ${style.bold(r.name.padEnd(width))}  ${style.dim(r.path)}`);
      }
    } finally {
      seekr.close();
    }
  });
repos
  .command("remove")
  .description("Remove a repository and its chunks from the index.")
  .argument("<nameOrPath>")
  .action((nameOrPath: string) => {
    const seekr = makeCodeseekr();
    try {
      console.log(seekr.removeRepo(nameOrPath) ? okLine(`removed ${nameOrPath}`) : failLine(`not found: ${nameOrPath}`));
    } finally {
      seekr.close();
    }
  });

program
  .command("purge")
  .description("Remove a repository and its data, prune/clear the embed cache, or erase local search telemetry; reclaims disk space either way.")
  .argument("[nameOrPath]", "repo name or path (omit with --cache/--telemetry)")
  .option("--cache", "prune the embed cache with the configured limits instead of purging a repo")
  .option("--telemetry", "delete the local search telemetry log instead of purging a repo")
  .option("--all", "with --cache: clear the cache entirely instead of pruning")
  .option("-y, --yes", "skip confirmation prompt")
  .action(async (nameOrPath: string | undefined, opts: { cache?: boolean; telemetry?: boolean; all?: boolean; yes?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (opts.all && !opts.cache) fail("--all requires --cache");
      if (opts.telemetry) {
        if (nameOrPath) fail("--telemetry does not take a repo argument");
        const removed = purgeTelemetry(seekr.config.dataDir);
        console.log(okLine(removed ? "removed telemetry log" : "no telemetry log to remove"));
        return;
      }
      if (opts.cache) {
        if (nameOrPath) fail("--cache does not take a repo argument");
        if (opts.all) {
          if (!opts.yes) {
            const ok = await confirm("Clear the entire embed cache? The next re-embed of anything pays full model cost. [y/N] ");
            if (!ok) {
              console.log("Aborted.");
              return;
            }
          }
          const removed = seekr.clearCache();
          seekr.store.vacuum();
          console.log(okLine(`cleared embed cache (${removed.toLocaleString("en-US")} entries)`));
        } else {
          const { byAge, bySize } = seekr.pruneCache();
          seekr.store.vacuum();
          const { maxAgeDays } = seekr.config.embedding.cache;
          console.log(okLine(`pruned embed cache: ${byAge} entries older than ${maxAgeDays}d, ${bySize} over the size budget`));
        }
        return;
      }
      if (!nameOrPath) fail("pass a repo name/path, or --cache to prune the embed cache");
      const repo = seekr.listRepos().find((r) => r.name === nameOrPath || r.path === nameOrPath);
      if (!repo) {
        console.error(stderrLines.failLine(`not found: ${nameOrPath}`));
        process.exitCode = 1;
        return;
      }
      if (!opts.yes) {
        const ok = await confirm(`Permanently remove "${repo.name}" (${repo.path}) from the index? [y/N] `);
        if (!ok) {
          console.log("Aborted.");
          return;
        }
      }
      seekr.removeRepo(nameOrPath);
      seekr.store.vacuum();
      console.log(okLine(`purged ${repo.name}`));
    } finally {
      seekr.close();
    }
  });

program
  .command("reset")
  .description("Erase the index database entirely (all repos, chunks, embeddings, and the embed cache). The Python runtime and downloaded models are kept. Re-index your projects afterwards.")
  .option("-y, --yes", "skip confirmation prompt")
  .action(async (opts: { yes?: boolean }) => {
    // Deliberately does NOT open the store: opening would recreate an empty db
    // just to delete it, and a mid-transaction wal/shm pair must go together.
    const cliOpts = program.opts<{ dataDir?: string; model?: string }>();
    const cfg = loadConfig({
      ...(cliOpts.dataDir ? { dataDir: cliOpts.dataDir } : {}),
      ...(cliOpts.model ? { embedding: { model: cliOpts.model } } : {}),
    });
    const db = dbPath(cfg);
    const targets = [db, `${db}-wal`, `${db}-shm`].filter((f) => fs.existsSync(f));
    if (targets.length === 0) {
      console.log(`Nothing to erase; no index database at ${db}.`);
      return;
    }
    if (!opts.yes) {
      const ok = await confirm(
        `Erase the entire index at ${db}? All repos, chunks, embeddings, and the embed cache will be removed ` +
          `(the Python runtime and downloaded models are kept). [y/N] `,
      );
      if (!ok) {
        console.log("Aborted.");
        return;
      }
    }
    for (const f of targets) fs.unlinkSync(f);
    console.log(okLine(`erased ${db}`));
    console.log(hintLine("`codeseekr index <path>` for each project you want searchable"));
  });

program
  .command("status")
  .description("Show index statistics.")
  .option("--json", "output a machine-readable snapshot")
  .action((opts: { json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (opts.json) {
        console.log(JSON.stringify(seekr.statusReport(), null, 2));
        return;
      }
      const s = seekr.stats();
      console.log(heading("codeseekr status") + "\n");
      const rows: Array<readonly [string, string]> = [
        ["Repositories", String(s.repos)],
        ["Files", String(s.files)],
        ["Chunks", String(s.chunks)],
        ["Symbols", String(s.symbols)],
        ["Embedding", `${s.model ?? "(none yet)"}${s.dims ? ` (${s.dims}-dim)` : ""}`],
      ];
      if (s.pending > 0) rows.push(["Pending embed", style.yellow(`${s.pending} chunk(s)`)]);
      rows.push(
        ["Search mode", s.dims ? style.green("hybrid") : style.yellow("keyword-only")],
        ["Embed cache", `${s.cache.entries.toLocaleString("en-US")} entries (${Math.round(s.cache.bytes / (1 << 20))} MB)`],
        ["Data dir", style.dim(seekr.config.dataDir)],
      );
      for (const line of kvRows(rows)) console.log(line);
    } finally {
      seekr.close();
    }
  });

program
  .command("symbols")
  .description("List indexed symbols by name, kind, path or language. Structural only: no model load, no embedding round-trip — the cheap way to locate a symbol you can already name.")
  .argument("[pattern]", "exact leaf name or namePath; include % for SQL LIKE (e.g. 'handle%'). Omit to list everything.")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("-k, --kind <kind>", "filter by symbol kind (function, method, class, interface, …)")
  .option("-l, --language <lang>", "filter by language")
  .option("-p, --path-glob <glob>", "GLOB pattern on the repo-relative path (e.g. '*/src/*', '*.kt')")
  .option("-n, --limit <n>", "max results", (v) => parseInt(v, 10), 50)
  .option("--json", "output the raw symbol rows as JSON")
  .action((pattern: string | undefined, opts: { repo?: string[]; kind?: string; language?: string; pathGlob?: string; limit: number; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      const symbols = seekr.symbols(pattern, {
        repos: opts.repo,
        kind: opts.kind,
        language: opts.language,
        pathGlob: opts.pathGlob,
        limit: opts.limit,
      });
      if (opts.json) {
        console.log(JSON.stringify(symbols, null, 2));
        return;
      }
      // Same anchor-first row as the MCP tool: one surface, both transports.
      console.log(formatSymbols(symbols));
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("doctor")
  .description("Health check for agents: platform, runtime, index, staleness. Sets a meaningful exit code.")
  .option("-r, --repo <names...>", "scope the staleness check to these repos")
  .option("--json", "output the full diagnostic as JSON")
  .action((opts: { repo?: string[]; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      const d = seekr.doctor({ repos: opts.repo });
      if (opts.json) {
        console.log(JSON.stringify(d, null, 2));
      } else {
        const mark = (ok: boolean) => (ok ? style.green(GLYPH.ok) : style.red(GLYPH.bad));
        console.log(heading("codeseekr doctor", `— ${d.status} (exit ${d.code})`) + "\n");
        const checks: Array<readonly [boolean, string, string]> = [
          [d.checks.platform.ok, "platform", d.checks.platform.detail],
          [d.checks.node.ok, "node", d.checks.node.detail],
          [d.checks.python.ok, "python", d.checks.python.detail],
          [d.checks.runtime.ok, "runtime", d.checks.runtime.detail],
          [d.checks.index.ok, "index", d.checks.index.detail],
          [d.checks.model.ok, "model", d.checks.model.detail],
          [d.checks.stale.ok, "fresh", d.checks.stale.detail],
          [d.checks.daemon.ok, "daemon", d.checks.daemon.detail],
        ];
        const width = Math.max(...checks.map(([, label]) => label.length));
        for (const [ok, label, detail] of checks) {
          console.log(`  ${mark(ok)} ${label.padEnd(width)} : ${detail}`);
        }
        if (d.next) console.log(`\n  ${hintLine(d.next)}`);
      }
      process.exitCode = d.code;
    } finally {
      seekr.close();
    }
  });

program
  .command("link")
  .description("Point the codeseekr launcher at this bundle and symlink it into a writable PATH directory so `codeseekr` resolves without the full $CS resolver script.")
  .action(() => {
    // Rewrite the launcher rather than requiring one to exist. The shim bakes in
    // an absolute path to a bundle, and the plugin's install dir moves when the
    // plugin updates — so a launcher left over from the previous version execs a
    // directory that is gone. The SessionStart hook repairs that, but only at the
    // *start* of a session, which leaves the CLI broken for the rest of whichever
    // session the update landed in. Writing it here makes `codeseekr link` a
    // complete repair on its own: we are running from the current bundle, so
    // import.meta.url is by definition the path the shim should exec.
    const target = fileURLToPath(import.meta.url);
    const launcher = path.join(os.homedir(), ".codeseekr/bin/codeseekr");
    // Kept byte-identical to scripts/install-launcher.sh so the hook and this
    // command never churn the file back and forth.
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.writeFileSync(
      launcher,
      `#!/bin/sh\n# Auto-generated by the codeseekr plugin SessionStart hook. Do not edit.\nexec node "${target}" "$@"\n`,
    );
    fs.chmodSync(launcher, 0o755);
    console.log(okLine(`launcher ${launcher} → ${target}`));

    const pathDirs = (process.env.PATH ?? "").split(":");
    const candidates = [
      path.join(os.homedir(), ".local/bin"),
      path.join(os.homedir(), "bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ];
    for (const dir of candidates) {
      if (!pathDirs.includes(dir)) continue;
      try {
        fs.accessSync(dir, fs.constants.W_OK);
      } catch {
        continue;
      }
      const dest = path.join(dir, "codeseekr");
      try { fs.unlinkSync(dest); } catch { /* not there yet */ }
      fs.symlinkSync(launcher, dest);
      console.log(okLine(`linked ${dest} → ${launcher}`));
      return;
    }
    console.log(hintLine("no writable PATH dir found — add ~/.codeseekr/bin to PATH if `codeseekr` is still not found"));
  });

program
  .command("serve")
  .description("Host the local web GUI over the existing index: search the call graph, browse symbols, read files. Read-only.")
  .option("-p, --port <n>", "port to bind (walks forward if taken)", (v) => parseInt(v, 10))
  .option("-H, --host <host>", "interface to bind (default 127.0.0.1; anything else exposes your source)")
  .option("--open", "open the URL in your browser once it is listening")
  .option(
    "--refresh",
    "refresh the index before each search, like the CLI does. Off by default because it writes to the index and this surface is otherwise read-only.",
  )
  .action(async (opts: { port?: number; host?: string; open?: boolean; refresh?: boolean }) => {
    const seekr = makeCodeseekr();
    const { createServer, listen, hasWebAssets } = await import("./serve/server.js");

    if (!hasWebAssets()) {
      fail("UI assets are missing. Run `npm run build` (which builds web/) and try again.");
    }

    const settings = {
      host: opts.host ?? seekr.config.serve.host,
      port: opts.port ?? seekr.config.serve.port,
      refresh: opts.refresh ?? false,
    };

    const readiness = seekr.searchReadiness();
    const server = createServer(seekr, settings);
    const { host, port } = await listen(server, settings);
    const url = `http://${host === "0.0.0.0" || host === "::" ? "localhost" : host}:${port}`;

    console.log(heading("codeseekr serve"));
    console.log(okLine(`listening on ${style.bold(url)}`));
    const stopHint = process.stdin.isTTY ? "q, Esc, or Ctrl-C to stop" : "Ctrl-C to stop";
    console.log(noteLine(`read-only${settings.refresh ? " (index refresh enabled)" : ""} · ${stopHint}`));
    // Serving is useful on a not-quite-ready index (keyword-only still works),
    // so this informs rather than blocks — same call the CLI makes.
    if (readiness.code !== 0) {
      console.log(hintLine(`${readiness.status}${readiness.next ? ` — run \`${readiness.next}\`` : ""}`));
    }
    if (settings.host !== "127.0.0.1" && settings.host !== "localhost") {
      console.log(
        hintLine(`bound to ${settings.host}: anyone who can reach this host can read your indexed source`),
      );
    }

    if (opts.open) {
      const { spawn } = await import("node:child_process");
      spawn("open", [url], { stdio: "ignore", detached: true }).unref();
    }

    // Assigned below, once `shutdown` exists to hand to the key listener.
    let restoreTty = () => {};
    const shutdown = () => {
      restoreTty();
      server.close(() => process.exit(0));
      // Keep-alive connections would otherwise hold the process open past the
      // user's Ctrl-C.
      server.closeAllConnections?.();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    restoreTty = onQuitKey(shutdown);
    // Raw mode outlives a crash, and a terminal left in it has no echo and no
    // line editing. Cheap insurance on every exit path, not just the clean one.
    process.on("exit", () => restoreTty());
  });

program
  .command("mcp")
  .description("Start codeseekr as an MCP stdio server. Launched by a host; not intended for direct terminal use.")
  .action(async () => {
    const { serve } = await import("./mcp/server.js");
    await serve(makeCodeseekr());
  });

program.parseAsync(process.argv);

/**
 * Quit a long-running foreground command on `q` or Esc, not just Ctrl-C.
 *
 * Raw mode is what makes a single keypress readable without Enter, but it also
 * disables the terminal's signal processing: Ctrl-C stops being translated into
 * SIGINT and arrives as a plain 0x03 byte instead. Handling that byte here is
 * therefore not an extra — it is what keeps Ctrl-C working at all once raw mode
 * is on.
 *
 * Returns the function that puts the terminal back; the caller must run it on
 * every exit path.
 */
function onQuitKey(quit: () => void): () => void {
  const stdin = process.stdin;
  // Piped, backgrounded, or run under a supervisor: no TTY to put into raw mode
  // and no keypresses to read. SIGINT/SIGTERM still apply.
  if (!stdin.isTTY) return () => {};

  stdin.setRawMode(true);
  stdin.resume();

  const onData = (data: Buffer) => {
    // Esc is also the first byte of every arrow and function key sequence, so
    // only a lone 0x1b is the user pressing Escape — `\x1b[A` is Up.
    const escape = data.length === 1 && data[0] === 0x1b;
    const key = data.toString();
    if (escape || data[0] === 0x03 || key === "q" || key === "Q") quit();
  };
  stdin.on("data", onData);

  return () => {
    stdin.off("data", onData);
    stdin.setRawMode(false);
    stdin.pause();
  };
}

// ---- output helpers -------------------------------------------------------

/**
 * Incremental index refresh before a `search` run. All notices go to stderr so
 * stdout stays the result contract (including --json). Never throws: per-repo
 * failures (moved paths, model mismatch) degrade to a warning and the query
 * runs against the existing index. `embed: false` refreshes structure only (no
 * model load).
 */
async function autoRefresh(seekr: Codeseekr, embed: boolean, repos?: string[]): Promise<void> {
  let announced = false;
  const { results, errors } = await seekr.refreshIndex({
    repos,
    embed,
    onProgress: (p) => {
      // Embedding can take a while on a large change set; say so once instead
      // of looking hung.
      if (!announced && p.phase === "embed" && (p.chunksTotal ?? 0) > 0) {
        announced = true;
        console.error(stderrStyle.cyan(`index refresh: embedding ${p.chunksTotal} changed chunk(s)…`));
      }
    },
  });
  const changed = results.reduce((n, r) => n + r.filesChanged + r.filesDeleted, 0);
  if (changed > 0) {
    const embedded = results.reduce((n, r) => n + r.chunksEmbedded, 0);
    const pending = results.reduce((n, r) => n + r.chunksPending, 0);
    console.error(
      stderrStyle.dim(
        `index refreshed: ${changed} file(s) updated` +
          (embedded > 0 ? `, ${embedded} chunk(s) embedded` : "") +
          (pending > 0 ? `, ${pending} pending (keyword-searchable)` : ""),
      ),
    );
  }
  for (const e of errors) console.error(stderrLines.warnLine(`index refresh skipped ${e.repo}: ${e.error}`));
}

// Styled with the stderr-bound styler: this line is printed via dash.log(),
// which writes to stderr (stdout stays reserved for the result contract).
function summaryLine(r: IndexResult): string {
  const embed =
    r.chunksPending > 0
      ? `embedded ${r.chunksEmbedded}, ${r.chunksPending} pending`
      : r.chunksEmbedded > 0
        ? `embedded ${r.chunksEmbedded}${r.fromCache > 0 ? ` (${r.fromCache} cached)` : ""}`
        : "up to date";
  const head =
    `${stderrStyle.green(GLYPH.ok)} ${stderrStyle.bold(r.repo.name)}: ${r.chunks} chunks, ${r.symbols} symbols from ${r.filesChanged} changed file(s) ` +
    `${stderrStyle.dim(`(${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped)`)} — ${embed}`;
  // A drain that aborted leaves a pending count that looks routine but will not
  // shrink on the next run either, so say why it stopped.
  return r.embedError ? `${head}\n  ${stderrLines.warnLine(r.embedError)}` : head;
}

/**
 * Wrap the dashboard's update fn to announce the phase-1 → phase-2 boundary:
 * the repo is keyword-searchable and structurally queryable from that moment,
 * long before embedding finishes.
 */
function phaseAwareProgress(dash: IndexDashboard): (p: IndexProgress) => void {
  let structure = { chunks: 0, symbols: 0 };
  let announced = false;
  return (p) => {
    if (p.phase === "structure") {
      structure = { chunks: p.chunks, symbols: p.symbols ?? 0 };
      announced = false;
    }
    if (p.phase === "embed" && !announced) {
      announced = true;
      dash.log(
        `  searchable now (keyword) — ${structure.chunks} chunks, ${structure.symbols} symbols; embedding ${p.chunksTotal ?? 0} pending…`,
      );
    }
    dash.update(p);
  };
}

function fail(message: string): never {
  console.error(`${stderrStyle.red("Error:")} ${message}`);
  process.exit(1);
}

/** y/N prompt on stdin; anything but y/Y declines. */
async function confirm(question: string): Promise<boolean> {
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => rl.question(question, resolve));
  rl.close();
  return answer.trim().toLowerCase() === "y";
}

/** Normalize raw ext strings to a Set of lowercased dot-prefixed extensions. */
function normalizeExts(raw: string[] | undefined): Set<string> | undefined {
  if (!raw || raw.length === 0) return undefined;
  return new Set(raw.map((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`)));
}
