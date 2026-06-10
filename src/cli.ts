#!/usr/bin/env node
import path from "node:path";
import { Command } from "commander";
import { Codeseekr } from "./index.js";
import type { IndexResult, SearchResult } from "./index.js";
import { IndexDashboard } from "./ui/progress.js";

const program = new Command();

program
  .name("codeseekr")
  .description("Local-first semantic code search — AST chunks, hybrid BM25 + dense, sqlite-vec.")
  .version("0.1.0")
  .option("--data-dir <dir>", "directory for the index database");

/** Build a Codeseekr instance honoring the global --data-dir flag. */
function makeCodeseekr(): Codeseekr {
  const opts = program.opts<{ dataDir?: string }>();
  return new Codeseekr(opts.dataDir ? { dataDir: opts.dataDir } : {});
}

/** Build a live dashboard wired to a Codeseekr instance's embedding config. */
function makeDashboard(seekr: Codeseekr): IndexDashboard {
  const e = seekr.config.embedding;
  const ollama = e.provider === "ollama";
  return new IndexDashboard({
    provider: e.provider,
    model: e.model,
    endpoint: ollama ? hostLabel(e.ollamaUrl) : hostLabel(e.openaiBaseUrl ?? ""),
    healthUrl: ollama ? `${e.ollamaUrl.replace(/\/$/, "")}/api/tags` : undefined,
  });
}

/** "http://localhost:11434" → "localhost:11434" for a compact header. */
function hostLabel(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

program
  .command("index")
  .description("Index one or more repositories (incremental by default).")
  .argument("[paths...]", "repo paths to index (default: current directory)")
  .option("-n, --name <name>", "name for the repo (single path only)")
  .option("-f, --force", "re-embed every file, ignoring the incremental cache")
  .action(async (paths: string[], opts: { name?: string; force?: boolean }) => {
    const seekr = makeCodeseekr();
    const dash = makeDashboard(seekr);
    try {
      const targets = paths.length ? paths : [process.cwd()];
      if (opts.name && targets.length > 1) {
        fail("--name can only be used with a single path");
      }
      dash.start();
      for (const target of targets) {
        dash.log(`Indexing ${path.resolve(target)} …`);
        const r = await seekr.indexRepo(target, { name: opts.name, force: opts.force, onProgress: dash.update });
        dash.log(summaryLine(r));
      }
    } catch (err) {
      dash.stop();
      fail((err as Error).message);
    } finally {
      dash.stop();
      seekr.close();
    }
  });

program
  .command("search")
  .description("Hybrid semantic search across the index.")
  .argument("<query...>", "natural-language or keyword query")
  .option("-k, --limit <n>", "number of results", (v) => parseInt(v, 10), 10)
  .option("-r, --repo <names...>", "restrict to these repo names")
  .option("--json", "output JSON")
  .option("--full", "print full chunk content (default: a snippet)")
  .action(async (queryParts: string[], opts: { limit: number; repo?: string[]; json?: boolean; full?: boolean }) => {
    const seekr = makeCodeseekr();
    try {
      const query = queryParts.join(" ");
      const results = await seekr.search(query, { limit: opts.limit, repos: opts.repo });
      if (opts.json) {
        console.log(JSON.stringify(results, null, 2));
      } else {
        printResults(query, results, opts.full ?? false);
      }
    } catch (err) {
      fail((err as Error).message);
    } finally {
      seekr.close();
    }
  });

program
  .command("reindex")
  .description("Re-index all registered repositories.")
  .option("-f, --force", "re-embed everything")
  .action(async (opts: { force?: boolean }) => {
    const seekr = makeCodeseekr();
    const dash = makeDashboard(seekr);
    try {
      const repos = seekr.listRepos();
      if (repos.length === 0) {
        console.log("No repositories registered yet. Run `codeseekr index <path>` first.");
        return;
      }
      dash.start();
      const results = await seekr.reindexAll({ force: opts.force, onProgress: dash.update });
      for (const r of results) dash.log(summaryLine(r));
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
  .command("status")
  .description("Show index statistics.")
  .action(() => {
    const seekr = makeCodeseekr();
    try {
      const s = seekr.stats();
      console.log(`Repositories : ${s.repos}`);
      console.log(`Files        : ${s.files}`);
      console.log(`Chunks       : ${s.chunks}`);
      console.log(`Embedding    : ${s.model ?? "(none yet)"}${s.dims ? ` (${s.dims}-dim)` : ""}`);
      console.log(`Data dir     : ${seekr.config.dataDir}`);
    } finally {
      seekr.close();
    }
  });

program.parseAsync(process.argv);

// ---- output helpers -------------------------------------------------------

function printResults(query: string, results: SearchResult[], full: boolean): void {
  if (results.length === 0) {
    console.log(`No results for "${query}".`);
    return;
  }
  console.log(`\nTop ${results.length} result(s) for "${query}":\n`);
  results.forEach((r, i) => {
    const loc = `${r.repoName}/${r.relPath}:${r.startLine}-${r.endLine}`;
    const sym = r.symbol ? `  ${r.symbol}` : "";
    const ranks = [
      r.denseRank ? `dense#${r.denseRank}` : null,
      r.bm25Rank ? `bm25#${r.bm25Rank}` : null,
    ]
      .filter(Boolean)
      .join(" ");
    console.log(`${i + 1}. ${loc}  [${r.language} ${r.kind}]${sym}`);
    console.log(`   score ${r.score.toFixed(4)}  ${ranks}`);
    const body = full ? r.content : snippet(r.content, 6);
    console.log(indent(body, "   │ "));
    console.log("");
  });
}

function snippet(text: string, maxLines: number): string {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return lines.slice(0, maxLines).join("\n") + `\n… (+${lines.length - maxLines} lines)`;
}

function indent(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((l) => prefix + l)
    .join("\n");
}

function summaryLine(r: IndexResult): string {
  return (
    `✓ ${r.repo.name}: ${r.chunks} chunks from ${r.filesChanged} changed file(s) ` +
    `(${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped)`
  );
}

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}
