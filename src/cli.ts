#!/usr/bin/env node
import "./bootstrap.js"; // re-exec with --liftoff-only; must precede any tree-sitter import
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { readFileSync } from "node:fs";
import { Command } from "commander";
import { Codeseekr } from "./index.js";
import type { IndexResult, IndexProgress, SearchResult, RepoResults, SearchMode, StoredSymbol } from "./index.js";
import { ensurePythonEnv } from "./embedding/pyenv.js";
import { IndexDashboard } from "./ui/progress.js";
import { formatResults, formatPerRepoResults, formatContext, toJsonResult } from "./format.js";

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
      console.log("Setting up codeseekr embedding runtime…");

      // Step 0: evict any daemons running a different model so they don't
      // consume memory and don't confuse the warm-server socket logic.
      const staleCleaned = seekr.killStaleDaemons();
      if (staleCleaned > 0) {
        console.log(`  ✓ Stopped ${staleCleaned} stale daemon(s) for a different model.`);
      }

      // Step 1: Python environment (mlx-embeddings importable).
      if (seekr.runtimeReady()) {
        console.log("  ✓ Python env already provisioned (mlx-embeddings importable).");
      } else {
        console.log("  Provisioning Python env (first run installs mlx-embeddings — may take a few minutes)…");
        ensurePythonEnv({
          python: cfg.embedding.python,
          dataDir: cfg.dataDir,
          autoSetup: true,
          log: (m) => console.log(`  ${m}`),
        });
        if (!seekr.runtimeReady()) {
          fail("Python env provisioning finished but mlx_embeddings still cannot be imported.");
        }
        console.log("  ✓ Python env ready.");
      }

      // Step 2: warm up the embedding model (downloads weights on first run).
      console.log(`  Loading model ${cfg.embedding.model} (first run downloads weights — can take several minutes)…`);
      const dim = await seekr.embedder.dimensions();
      console.log(`  ✓ Model loaded (${dim}-dim).`);

      console.log("Setup complete. You can now run `codeseekr index <path>`.");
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
        "Embedding runtime not provisioned — indexing structure only (keyword search + symbols work now). " +
          "Run `codeseekr setup`, then `codeseekr index` again to embed.",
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
  .description("Hybrid semantic search across the index.")
  .argument("<query...>", "natural-language or keyword query")
  .option("-k, --limit <n>", "number of results", (v) => parseInt(v, 10), 5)
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("-q, --query <text>", "additional query to fuse (repeatable)", (v, prev: string[]) => [...prev, v], [] as string[])
  .option("-m, --mode <mode>", "retriever: hybrid (default) | semantic (dense only) | keyword (BM25 only, no model load)", "hybrid")
  .option("--json", "output JSON (slim by default; add --full for full chunk bodies, --debug for raw objects)")
  .option("--full", "include full chunk bodies in output (default: a snippet)")
  .option("--debug", "emit raw result objects including internal ranking fields (implies --json)")
  .action(async (queryParts: string[], opts: { limit: number; repo?: string[]; query: string[]; mode: string; json?: boolean; full?: boolean; debug?: boolean }) => {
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
        if (opts.json || opts.debug) {
          console.log(JSON.stringify({ error: r.status, code: r.code, next: r.next ?? null }, null, 2));
        } else {
          console.log(r.next ? `${r.status} — run \`${r.next}\`` : r.status);
        }
        return;
      }
      const primaryQuery = queryParts.join(" ");
      const extraQueries: string[] = opts.query ?? [];
      const useJson = opts.json || opts.debug;

      const allQueries = [primaryQuery, ...extraQueries];
      const multiQuery = extraQueries.length > 0;
      const multiRepo = (opts.repo?.length ?? 0) > 1;

      if (multiRepo) {
        // Grouped per-repo output, balanced so a dominant repo can't starve the
        // others. Multi-query (-q) flows through the per-repo path too, otherwise
        // fusing phrasings would silently route around the balancing.
        const grouped = multiQuery
          ? await seekr.searchMultiPerRepo(allQueries, { limit: opts.limit, repos: opts.repo, mode })
          : await seekr.searchPerRepo(primaryQuery, { limit: opts.limit, repos: opts.repo, mode });
        if (useJson) {
          const out = grouped.map((g) => ({
            repo: { name: g.repo.name, path: g.repo.path },
            results: opts.debug ? g.results : g.results.map((r) => toJsonResult(r, { full: opts.full })),
          }));
          console.log(JSON.stringify(out, null, 2));
        } else {
          printPerRepoResults(primaryQuery, grouped, opts.full ?? false);
        }
      } else if (multiQuery) {
        // Single (or all-) repo: fuse all queries into one ranked, deduped list.
        const results = await seekr.searchMulti(allQueries, { limit: opts.limit, repos: opts.repo, mode });
        if (useJson) {
          const out = opts.debug ? results : results.map((r) => toJsonResult(r, { full: opts.full }));
          console.log(JSON.stringify(out, null, 2));
        } else {
          printResults(primaryQuery, results, opts.full ?? false);
        }
      } else {
        const results = await seekr.search(primaryQuery, { limit: opts.limit, repos: opts.repo, mode });
        if (useJson) {
          const out = opts.debug ? results : results.map((r) => toJsonResult(r, { full: opts.full }));
          console.log(JSON.stringify(out, null, 2));
        } else {
          printResults(primaryQuery, results, opts.full ?? false);
        }
      }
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
                ? `✓ ${d.repo.name}: up to date (${d.scanned} files)`
                : `• ${d.repo.name}: ${d.changed} changed/new, ${d.deleted} deleted (${d.scanned} files)`,
            );
          }
        }
        return;
      }
      if (runtimeMissing && !opts.structuralOnly) {
        console.error(
          "Embedding runtime not provisioned — reindexing structure only (keyword search + symbols stay fresh). " +
            "Run `codeseekr setup`, then `codeseekr reindex` to embed.",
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
      for (const r of list) console.log(`${r.name}\t${r.path}`);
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
      console.log(seekr.removeRepo(nameOrPath) ? `✓ removed ${nameOrPath}` : `not found: ${nameOrPath}`);
    } finally {
      seekr.close();
    }
  });

program
  .command("purge")
  .description("Remove a repository and its data, or prune/clear the embed cache; reclaims disk space either way.")
  .argument("[nameOrPath]", "repo name or path (omit with --cache)")
  .option("--cache", "prune the embed cache with the configured limits instead of purging a repo")
  .option("--all", "with --cache: clear the cache entirely instead of pruning")
  .option("-y, --yes", "skip confirmation prompt")
  .action(async (nameOrPath: string | undefined, opts: { cache?: boolean; all?: boolean; yes?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (opts.all && !opts.cache) fail("--all requires --cache");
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
          console.log(`✓ cleared embed cache (${removed.toLocaleString("en-US")} entries)`);
        } else {
          const { byAge, bySize } = seekr.pruneCache();
          seekr.store.vacuum();
          const { maxAgeDays } = seekr.config.embedding.cache;
          console.log(`✓ pruned embed cache: ${byAge} entries older than ${maxAgeDays}d, ${bySize} over the size budget`);
        }
        return;
      }
      if (!nameOrPath) fail("pass a repo name/path, or --cache to prune the embed cache");
      const repo = seekr.listRepos().find((r) => r.name === nameOrPath || r.path === nameOrPath);
      if (!repo) {
        console.error(`not found: ${nameOrPath}`);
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
      console.log(`✓ purged ${repo.name}`);
    } finally {
      seekr.close();
    }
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
      console.log(`Repositories : ${s.repos}`);
      console.log(`Files        : ${s.files}`);
      console.log(`Chunks       : ${s.chunks}`);
      console.log(`Symbols      : ${s.symbols}`);
      console.log(`Embedding    : ${s.model ?? "(none yet)"}${s.dims ? ` (${s.dims}-dim)` : ""}`);
      if (s.pending > 0) console.log(`Pending embed: ${s.pending} chunk(s)`);
      console.log(`Search mode  : ${s.dims ? "hybrid" : "keyword-only"}`);
      console.log(`Embed cache  : ${s.cache.entries.toLocaleString("en-US")} entries (${Math.round(s.cache.bytes / (1 << 20))} MB)`);
      console.log(`Data dir     : ${seekr.config.dataDir}`);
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
        const mark = (ok: boolean) => (ok ? "✓" : "✗");
        console.log(`codeseekr doctor — ${d.status} (exit ${d.code})\n`);
        console.log(`  ${mark(d.checks.platform.ok)} platform : ${d.checks.platform.detail}`);
        console.log(`  ${mark(d.checks.node.ok)} node     : ${d.checks.node.detail}`);
        console.log(`  ${mark(d.checks.python.ok)} python   : ${d.checks.python.detail}`);
        console.log(`  ${mark(d.checks.runtime.ok)} runtime  : ${d.checks.runtime.detail}`);
        console.log(`  ${mark(d.checks.index.ok)} index    : ${d.checks.index.detail}`);
        console.log(`  ${mark(d.checks.stale.ok)} fresh    : ${d.checks.stale.detail}`);
        console.log(`  ${mark(d.checks.daemon.ok)} daemon   : ${d.checks.daemon.detail}`);
        if (d.next) console.log(`\n  next: ${d.next}`);
      }
      process.exitCode = d.code;
    } finally {
      seekr.close();
    }
  });

program
  .command("outline")
  .description("List all indexed chunks in a file — kind, symbol, and line range. Use to target a Read instead of fetching the full file.")
  .argument("<relPath>", "file path relative to the repo root")
  .option("-r, --repo <name>", "repo name or path (required when multiple repos are indexed)")
  .option("--json", "output JSON")
  .action((relPath: string, opts: { repo?: string; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      const chunks = seekr.getFileChunks(opts.repo ?? "", relPath);
      if (chunks.length === 0) {
        console.log(opts.json ? "[]" : `No indexed chunks found for ${relPath}`);
        return;
      }
      if (opts.json) {
        console.log(JSON.stringify(chunks.map((c) => ({
          startLine: c.startLine,
          endLine: c.endLine,
          kind: c.kind,
          ...(c.symbol ? { symbol: c.symbol } : {}),
          language: c.language,
        })), null, 2));
      } else {
        for (const c of chunks) {
          const sym = c.symbol ? `  ${c.symbol}` : "";
          console.log(`${String(c.startLine).padStart(5)}-${String(c.endLine).padEnd(5)}  ${c.kind}${sym}`);
        }
      }
    } finally {
      seekr.close();
    }
  });

program
  .command("symbols")
  .description("List indexed symbol definitions (functions, classes, methods). Structural — no model load.")
  .argument("[pattern]", "exact leaf/dotted name; include % for a SQL LIKE pattern (_ stays literal without %)")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("--kind <kind>", "filter by AST kind (e.g. function_declaration, class_definition)")
  .option("--path <glob>", "filter by rel-path glob (e.g. 'src/*')")
  .option("--lang <language>", "filter by language (e.g. typescript, python)")
  .option("-k, --limit <n>", "max symbols", (v) => parseInt(v, 10), 50)
  .option("--json", "output JSON")
  .action((pattern: string | undefined, opts: { repo?: string[]; kind?: string; path?: string; lang?: string; limit: number; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (exitIfNoStructuralData(seekr, opts.repo, Boolean(opts.json))) return;
      const rows = seekr.symbols(pattern, {
        repos: opts.repo,
        kind: opts.kind,
        pathGlob: opts.path,
        language: opts.lang,
        limit: opts.limit,
      });
      if (opts.json) {
        console.log(JSON.stringify(rows.map(toJsonSymbol), null, 2));
      } else if (rows.length === 0) {
        console.log(pattern ? `No symbols matching "${pattern}".` : "No symbols.");
      } else {
        for (const s of rows) {
          console.log(
            `${String(s.startLine).padStart(5)}-${String(s.endLine).padEnd(5)}  ${s.kind}  ${s.namePath}  ${s.repoName}/${s.relPath}`,
          );
        }
      }
    } finally {
      seekr.close();
    }
  });

program
  .command("callers")
  .description("Who calls a symbol: its definitions plus grouped call sites. Structural — no model load.")
  .argument("<name>", "callee name; dotted (Class.method) additionally filters the definitions shown")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("--path <glob>", "only call sites in files matching this rel-path glob")
  .option("-k, --limit <n>", "max caller groups", (v) => parseInt(v, 10), 20)
  .option("--json", "output JSON")
  .action((name: string, opts: { repo?: string[]; path?: string; limit: number; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (exitIfNoStructuralData(seekr, opts.repo, Boolean(opts.json))) return;
      const report = seekr.callers(name, { repos: opts.repo, pathGlob: opts.path, limit: opts.limit });
      if (opts.json) {
        console.log(
          JSON.stringify(
            {
              callee: report.callee,
              definitions: report.definitions.map(toJsonSymbol),
              callers: report.callers.map((c) => ({
                callerNamePath: c.callerNamePath,
                relPath: c.relPath,
                absPath: c.absPath,
                line: c.line,
                count: c.count,
                repo: c.repoName,
              })),
            },
            null,
            2,
          ),
        );
        return;
      }
      if (report.definitions.length === 0 && report.callers.length === 0) {
        console.log(`No definitions or call sites found for "${name}".`);
        return;
      }
      if (report.definitions.length > 0) {
        console.log(`Definitions of ${report.callee}:`);
        for (const d of report.definitions) {
          console.log(`  ${d.namePath}  ${d.repoName}/${d.relPath}:${d.startLine}${d.signature ? `  — ${d.signature}` : ""}`);
        }
      }
      if (report.callers.length > 0) {
        console.log(`Called by (${report.callers.length} group(s)):`);
        for (const c of report.callers) {
          console.log(`  ${c.callerNamePath ?? "<top-level>"}  ${c.repoName}/${c.relPath}:${c.line}${c.count > 1 ? `  ×${c.count}` : ""}`);
        }
      }
    } finally {
      seekr.close();
    }
  });

program
  .command("context")
  .description("Semantic search + structural blast radius in one call: each hit with its definitions, callers, and callees.")
  .argument("<query...>", "natural-language or keyword query")
  .option("-k, --limit <n>", "hits to enrich (max 10)", (v) => parseInt(v, 10), 3)
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("--callers <n>", "max caller groups per hit (0 disables)", (v) => parseInt(v, 10), 5)
  .option("--callees <n>", "max callees per hit (0 disables)", (v) => parseInt(v, 10), 5)
  .option("--full", "full chunk body for hits (refs stay one-line)")
  .option("--json", "output JSON")
  .action(async (queryParts: string[], opts: { limit: number; repo?: string[]; callers: number; callees: number; full?: boolean; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      // Same self-reported readiness contract as search…
      const r = seekr.searchReadiness();
      if (r.code !== 0) {
        process.exitCode = r.code;
        if (opts.json) {
          console.log(JSON.stringify({ error: r.status, code: r.code, next: r.next ?? null }, null, 2));
        } else {
          console.log(r.next ? `${r.status} — run \`${r.next}\`` : r.status);
        }
        return;
      }
      // …plus 30 when chunks exist but the structural tables predate this
      // version (pre-upgrade index): reindex, don't re-add repos.
      if (exitIfNoStructuralData(seekr, opts.repo, Boolean(opts.json))) return;

      const bundle = await seekr.context(queryParts.join(" "), {
        limit: opts.limit,
        repos: opts.repo,
        callers: opts.callers,
        callees: opts.callees,
      });
      if (opts.json) {
        const out = {
          query: bundle.query,
          hits: bundle.hits.map((h) => ({
            hit: { ...toJsonResult(h.hit, { full: opts.full }), repo: h.hit.repoName, score: h.hit.score },
            definitions: h.definitions,
            callers: h.callers,
            callees: h.callees,
            ...(h.truncated ? { truncated: h.truncated } : {}),
          })),
          ...(bundle.degraded ? { degraded: bundle.degraded, hint: bundle.hint } : {}),
        };
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(formatContext(bundle, { full: opts.full }));
      }
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("link")
  .description("Symlink the codeseekr launcher into a writable PATH directory so `codeseekr` resolves without the full $CS resolver script.")
  .action(() => {
    const launcher = path.join(os.homedir(), ".codeseekr/bin/codeseekr");
    if (!fs.existsSync(launcher)) {
      console.error("Launcher not found at ~/.codeseekr/bin/codeseekr — reinstall the plugin or run the SessionStart hook first.");
      process.exitCode = 1;
      return;
    }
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
      console.log(`✓ linked ${dest} → ${launcher}`);
      return;
    }
    console.log(`✓ launcher at ${launcher} (add ~/.codeseekr/bin to PATH if \`codeseekr\` is still not found)`);
  });

program.parseAsync(process.argv);

// ---- output helpers -------------------------------------------------------

function printResults(query: string, results: SearchResult[], full: boolean): void {
  if (results.length === 0) {
    console.log(`No results for "${query}".`);
    return;
  }
  console.log(`\nTop ${results.length} result(s) for "${query}":\n`);
  console.log(formatResults(query, results, full ? { fullCount: results.length } : {}));
  console.log("");
}

function printPerRepoResults(query: string, grouped: RepoResults[], full: boolean): void {
  const total = grouped.reduce((s, g) => s + g.results.length, 0);
  if (total === 0) {
    console.log(`No results for "${query}".`);
    return;
  }
  console.log(`\nResults for "${query}" across ${grouped.length} repo(s):\n`);
  console.log(formatPerRepoResults(query, grouped, full));
  console.log("");
}

function summaryLine(r: IndexResult): string {
  const embed =
    r.chunksPending > 0
      ? `embedded ${r.chunksEmbedded}, ${r.chunksPending} pending`
      : r.chunksEmbedded > 0
        ? `embedded ${r.chunksEmbedded}${r.fromCache > 0 ? ` (${r.fromCache} cached)` : ""}`
        : "up to date";
  return (
    `✓ ${r.repo.name}: ${r.chunks} chunks, ${r.symbols} symbols from ${r.filesChanged} changed file(s) ` +
    `(${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped) — ${embed}`
  );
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

/**
 * Shared exit-30 guard for the structural verbs: chunks may exist while the
 * symbols table is empty (index built by an older version) — the remedy is
 * `codeseekr reindex`, not re-adding repos.
 */
function exitIfNoStructuralData(seekr: Codeseekr, repoNames: string[] | undefined, json: boolean): boolean {
  if (seekr.hasStructuralData(repoNames)) return false;
  process.exitCode = 30;
  const payload = { error: "structural data missing", code: 30, next: "codeseekr reindex" };
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log("structural data missing — run `codeseekr reindex`");
  }
  console.error("No symbols indexed for the targeted repos (index predates structural extraction). Run `codeseekr reindex`.");
  return true;
}

/** Project a StoredSymbol to the slim JSON shape (mirrors outline/search field names). */
function toJsonSymbol(s: StoredSymbol) {
  return {
    relPath: s.relPath,
    absPath: s.absPath,
    startLine: s.startLine,
    endLine: s.endLine,
    kind: s.kind,
    language: s.language,
    name: s.name,
    namePath: s.namePath,
    ...(s.signature ? { signature: s.signature } : {}),
    repo: s.repoName,
  };
}

function fail(message: string): never {
  console.error(`Error: ${message}`);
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
