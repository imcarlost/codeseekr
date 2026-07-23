#!/usr/bin/env node
import "./bootstrap.js"; // re-exec with --liftoff-only; must precede any tree-sitter import
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { readFileSync } from "node:fs";
import { Command } from "commander";
import { Codeseekr, loadConfig, dbPath } from "./index.js";
import type { IndexResult, IndexProgress, SearchMode, StoredSymbol, GraphNode } from "./index.js";
import { ensurePythonEnv } from "./embedding/pyenv.js";
import { IndexDashboard } from "./ui/progress.js";
import { formatFused } from "./format.js";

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
  .description("Graph-fused semantic search: symbol-complete bodies grouped by file, with callers, callees, and test coverage per hit.")
  .argument("<query...>", "natural-language or keyword query")
  .option("-k, --limit <n>", "number of results", (v) => parseInt(v, 10), 5)
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("-q, --query <text>", "additional query to fuse (repeatable)", (v, prev: string[]) => [...prev, v], [] as string[])
  .option("-m, --mode <mode>", "retriever: hybrid (default) | semantic (dense only) | keyword (BM25 only, no model load)", "hybrid")
  .option("--json", "output the fused bundle as JSON")
  .option("--full", "no per-block line cap (default: bodies truncate at the configured cap with a continuation hint)")
  .option("--debug", "emit raw ranked chunk objects including internal ranking fields (bypasses graph fusion)")
  .option("--no-refresh", "skip the automatic incremental index refresh before searching")
  .action(async (queryParts: string[], opts: { limit: number; repo?: string[]; query: string[]; mode: string; json?: boolean; full?: boolean; debug?: boolean; refresh?: boolean }) => {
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
      const extraQueries: string[] = opts.query ?? [];

      if (opts.debug) {
        // Raw ranked chunks with internal ranking fields — the eval/bench lens,
        // not the agent surface.
        const results = extraQueries.length
          ? await seekr.searchMulti([primaryQuery, ...extraQueries], { limit: opts.limit, repos: opts.repo, mode })
          : await seekr.search(primaryQuery, { limit: opts.limit, repos: opts.repo, mode });
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      const fused = await seekr.searchFused(primaryQuery, {
        limit: opts.limit,
        repos: opts.repo,
        mode,
        queries: extraQueries,
        ...(opts.full ? { maxBlockLines: 0 } : {}),
      });
      if (opts.json) {
        // Slim agent-facing JSON: internal ranking metadata stays library-only.
        console.log(JSON.stringify(fused, (k, v) => (k === "score" ? undefined : v), 2));
      } else {
        console.log(formatFused(fused));
      }
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("similar")
  .description("Search by example: the vector neighborhood of a snippet or file:lines range. Point --repo at another repo to find cross-platform twins.")
  .argument("[target]", "file[:start-end] — path is cwd-relative, absolute, or repo-relative (omit with --text)")
  .option("--text <snippet>", "inline snippet instead of a file target")
  .option("-r, --repo <names...>", "restrict to these repo names (e.g. the other platform's repo)")
  .option("-k, --limit <n>", "number of results", (v) => parseInt(v, 10), 5)
  .option("--threshold <f>", "minimum cosine similarity 0..1", (v) => parseFloat(v), 0.5)
  .option("--full", "full chunk bodies (default: a snippet)")
  .option("--json", "output JSON")
  .option("--no-refresh", "skip the automatic incremental index refresh before matching")
  .action(async (target: string | undefined, opts: { text?: string; repo?: string[]; limit: number; threshold: number; full?: boolean; json?: boolean; refresh?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (!target && !opts.text) fail("pass a file[:start-end] target or --text <snippet>");
      if (target && opts.text) fail("pass either a file target or --text, not both");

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

      // Dense-only verb: vectors must be current or the neighborhood is stale.
      // Embed only when the runtime is provisioned (similar fails without
      // vectors anyway, with its own remedy message).
      if (opts.refresh !== false && seekr.config.search.autoRefresh) {
        await autoRefresh(seekr, seekr.runtimeReady(), opts.repo);
      }

      let input: { text: string; source?: { repoId?: number; relPath: string; startLine: number; endLine: number } };
      if (opts.text) {
        input = { text: opts.text };
      } else {
        const t = seekr.resolveSimilarTarget(target!);
        input = {
          text: t.text,
          ...(t.relPath
            ? { source: { repoId: t.repoId, relPath: t.relPath, startLine: t.startLine ?? 1, endLine: t.endLine ?? Number.MAX_SAFE_INTEGER } }
            : {}),
        };
      }
      if (!input.text.trim()) fail("the input snippet is empty");

      const hits = await seekr.similar(input, { limit: opts.limit, repos: opts.repo, threshold: opts.threshold });
      if (opts.json) {
        console.log(JSON.stringify(hits.map((h) => ({
          relPath: h.relPath,
          absPath: h.absPath,
          startLine: h.startLine,
          endLine: h.endLine,
          ...(h.symbol ? { symbol: h.symbol } : {}),
          kind: h.kind,
          language: h.language,
          repo: h.repoName,
          similarity: Number(h.similarity.toFixed(4)),
          content: opts.full ? h.content : h.content.split("\n").slice(0, 4).join("\n"),
        })), null, 2));
      } else if (hits.length === 0) {
        console.log(`No similar code at similarity >= ${opts.threshold}.`);
      } else {
        for (const [i, h] of hits.entries()) {
          console.log(
            `${i + 1}. ${h.repoName}/${h.relPath}:${h.startLine}-${h.endLine}` +
              (h.symbol ? ` — ${h.symbol}` : "") +
              ` (similarity ${h.similarity.toFixed(3)})`,
          );
          const previewLines = opts.full ? h.content.split("\n") : h.content.split("\n").slice(0, 6);
          console.log("```" + h.language + "\n" + previewLines.join("\n") + "\n```");
        }
      }
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("dupes")
  .description("Near-duplicate and cross-repo twin report over the index; --diff flags added hunks that already exist (PR hook).")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("--threshold <f>", "minimum cosine similarity 0..1 (default 0.88; 0.9 with --diff)", (v) => parseFloat(v))
  .option("-k, --limit <n>", "max pairs/matches", (v) => parseInt(v, 10), 50)
  .option("--diff", "read a unified diff on stdin and flag added code that already exists in the index")
  .option("--json", "output JSON")
  .option("--no-refresh", "skip the automatic incremental index refresh before reporting")
  .action(async (opts: { repo?: string[]; threshold?: number; limit: number; diff?: boolean; json?: boolean; refresh?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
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

      // Vector-driven report: refresh so just-written code participates (the
      // --diff PR hook in particular compares against the current tree).
      if (opts.refresh !== false && seekr.config.search.autoRefresh) {
        await autoRefresh(seekr, seekr.runtimeReady(), opts.repo);
      }

      if (opts.diff) {
        const diffText = await readStdin();
        if (!diffText.trim()) fail("--diff expects a unified diff on stdin (e.g. `git diff main | codeseekr dupes --diff`)");
        const matches = await seekr.dupesForDiff(diffText, { repos: opts.repo, threshold: opts.threshold, limit: opts.limit });
        if (opts.json) {
          console.log(JSON.stringify(matches, null, 2));
        } else if (matches.length === 0) {
          console.log("No added hunks match existing indexed code.");
        } else {
          console.log(`${matches.length} added hunk(s) match existing code:`);
          for (const m of matches) {
            console.log(
              `  ${m.file}:${m.startLine}-${m.endLine} ≈ ${m.existing.repo}/${m.existing.relPath}:${m.existing.startLine}-${m.existing.endLine}` +
                (m.existing.symbol ? ` ${m.existing.symbol}` : "") +
                ` (${m.existing.similarity.toFixed(3)})`,
            );
          }
        }
        return;
      }

      const pairs = seekr.dupes({ repos: opts.repo, threshold: opts.threshold, limit: opts.limit });
      if (opts.json) {
        console.log(JSON.stringify(pairs, null, 2));
      } else if (pairs.length === 0) {
        console.log("No near-duplicate pairs above the threshold.");
      } else {
        for (const p of pairs) {
          console.log(
            `${p.kind === "twin" ? "≈ twin" : "≈ dupe"} (${p.similarity.toFixed(3)})  ` +
              `${p.a.repo}/${p.a.relPath}:${p.a.startLine}${p.a.symbol ? ` ${p.a.symbol}` : ""}  <->  ` +
              `${p.b.repo}/${p.b.relPath}:${p.b.startLine}${p.b.symbol ? ` ${p.b.symbol}` : ""}`,
          );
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
    console.log(`✓ erased ${db}`);
    console.log("Next: `codeseekr index <path>` for each project you want searchable.");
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
        console.log(`  ${mark(d.checks.model.ok)} model    : ${d.checks.model.detail}`);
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

// The `symbols` and `context` public verbs were retired (PLAN Phase 1.4): the
// eval transcript showed zero agent adoption, and the structural graph now
// ships inside `search` itself. `callers` (distinct pre-refactor intent) and
// `outline` (observed adoption) stay. The library APIs remain for the bench.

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
  .command("graph")
  .description("Transitive caller graph: who calls a symbol, and who calls those callers. Structural — no model load.")
  .argument("<name>", "callee name; dotted (Class.method) additionally filters the definitions shown")
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("-d, --depth <n>", "caller hops to expand (1-4)", (v) => parseInt(v, 10), 2)
  .option("--per-node <n>", "max caller groups expanded per node", (v) => parseInt(v, 10), 5)
  .option("--max-nodes <n>", "whole-graph node budget", (v) => parseInt(v, 10), 50)
  .option("--json", "output JSON")
  .action((name: string, opts: { repo?: string[]; depth: number; perNode: number; maxNodes: number; json?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      if (exitIfNoStructuralData(seekr, opts.repo, Boolean(opts.json))) return;
      const g = seekr.graph(name, { repos: opts.repo, depth: opts.depth, perNode: opts.perNode, maxNodes: opts.maxNodes });
      if (opts.json) {
        console.log(
          JSON.stringify(
            {
              callee: g.callee,
              definitions: g.definitions.map(toJsonSymbol),
              roots: g.roots,
              nodes: g.nodes,
              truncated: g.truncated,
            },
            null,
            2,
          ),
        );
        return;
      }
      if (g.definitions.length === 0 && g.roots.length === 0) {
        console.log(`No definitions or call sites found for "${name}".`);
        return;
      }
      if (g.definitions.length > 0) {
        console.log(`Definitions of ${g.callee}:`);
        for (const d of g.definitions) {
          console.log(`  ${d.namePath}  ${d.repoName}/${d.relPath}:${d.startLine}${d.signature ? `  — ${d.signature}` : ""}`);
        }
      }
      if (g.roots.length > 0) {
        console.log(`Callers (depth ${opts.depth}, ${g.nodes} node(s)${g.truncated ? ", truncated" : ""}):`);
        printGraphNodes(g.roots, 1);
      }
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

/**
 * Incremental index refresh before a query verb (search/similar/dupes). All
 * notices go to stderr so stdout stays the result contract (including --json).
 * Never throws: per-repo failures (moved paths, model mismatch) degrade to a
 * warning and the query runs against the existing index. `embed: false`
 * refreshes structure only (no model load).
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
        console.error(`index refresh: embedding ${p.chunksTotal} changed chunk(s)…`);
      }
    },
  });
  const changed = results.reduce((n, r) => n + r.filesChanged + r.filesDeleted, 0);
  if (changed > 0) {
    const embedded = results.reduce((n, r) => n + r.chunksEmbedded, 0);
    const pending = results.reduce((n, r) => n + r.chunksPending, 0);
    console.error(
      `index refreshed: ${changed} file(s) updated` +
        (embedded > 0 ? `, ${embedded} chunk(s) embedded` : "") +
        (pending > 0 ? `, ${pending} pending (keyword-searchable)` : ""),
    );
  }
  for (const e of errors) console.error(`index refresh skipped ${e.repo}: ${e.error}`);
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

/** Indented caller tree for `graph`. Stop markers explain unexpanded nodes. */
function printGraphNodes(nodes: GraphNode[], indent: number): void {
  const pad = "  ".repeat(indent);
  for (const n of nodes) {
    const marker =
      n.stop === "ambiguous"
        ? `  [ambiguous: ${n.definitions} defs, not expanded]`
        : n.stop === "repeat"
          ? "  [repeat]"
          : n.stop === "depth"
            ? "  […]"
            : n.stop === "budget"
              ? "  [budget]"
              : "";
    console.log(
      `${pad}${n.callerNamePath ?? "<top-level>"}  ${n.repoName}/${n.relPath}:${n.line}${n.count > 1 ? `  ×${n.count}` : ""}${marker}`,
    );
    if (n.children.length > 0) printGraphNodes(n.children, indent + 1);
    if (n.truncated) console.log(`${pad}  …more caller groups (raise --per-node)`);
  }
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

/** Read all of stdin (for `dupes --diff`). */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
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
