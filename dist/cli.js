#!/usr/bin/env node
import path from "node:path";
import { Command } from "commander";
import { Codeseekr } from "./index.js";
import { ensurePythonEnv } from "./embedding/pyenv.js";
import { IndexDashboard } from "./ui/progress.js";
const program = new Command();
program
    .name("codeseekr")
    .description("Local-first semantic code search — AST chunks, hybrid BM25 + dense, sqlite-vec.")
    .version("1.2.0")
    .option("--data-dir <dir>", "directory for the index database");
/** Build a Codeseekr instance honoring the global --data-dir flag. */
function makeCodeseekr() {
    const opts = program.opts();
    return new Codeseekr(opts.dataDir ? { dataDir: opts.dataDir } : {});
}
/** Build a live dashboard wired to a Codeseekr instance's embedding config. */
function makeDashboard(seekr) {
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
        // Step 1: Python environment (mlx-embeddings importable).
        if (seekr.runtimeReady()) {
            console.log("  ✓ Python env already provisioned (mlx-embeddings importable).");
        }
        else {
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
    }
    catch (err) {
        fail(err.message);
    }
    finally {
        seekr.close();
    }
});
program
    .command("index")
    .description("Index one or more repositories (incremental by default).")
    .argument("[paths...]", "repo paths to index (default: current directory)")
    .option("-n, --name <name>", "name for the repo (single path only)")
    .option("-f, --force", "re-embed every file, ignoring the incremental cache")
    .action(async (paths, opts) => {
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
    }
    catch (err) {
        dash.stop();
        fail(err.message);
    }
    finally {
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
    .action(async (queryParts, opts) => {
    const seekr = makeCodeseekr();
    try {
        if (!seekr.isIndexed()) {
            console.log("Nothing indexed yet. Run `codeseekr index <path>` first.");
            return;
        }
        const query = queryParts.join(" ");
        const results = await seekr.search(query, { limit: opts.limit, repos: opts.repo });
        if (opts.json) {
            console.log(JSON.stringify(results, null, 2));
        }
        else {
            printResults(query, results, opts.full ?? false);
        }
    }
    catch (err) {
        fail(err.message);
    }
    finally {
        seekr.close();
    }
});
program
    .command("reindex")
    .description("Re-index all registered repositories.")
    .option("-f, --force", "re-embed everything")
    .action(async (opts) => {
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
        for (const r of results)
            dash.log(summaryLine(r));
    }
    catch (err) {
        dash.stop();
        fail(err.message);
    }
    finally {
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
        for (const r of list)
            console.log(`${r.name}\t${r.path}`);
    }
    finally {
        seekr.close();
    }
});
repos
    .command("remove")
    .description("Remove a repository and its chunks from the index.")
    .argument("<nameOrPath>")
    .action((nameOrPath) => {
    const seekr = makeCodeseekr();
    try {
        console.log(seekr.removeRepo(nameOrPath) ? `✓ removed ${nameOrPath}` : `not found: ${nameOrPath}`);
    }
    finally {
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
    }
    finally {
        seekr.close();
    }
});
program.parseAsync(process.argv);
// ---- output helpers -------------------------------------------------------
function printResults(query, results, full) {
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
function snippet(text, maxLines) {
    const lines = text.split("\n");
    if (lines.length <= maxLines)
        return text;
    return lines.slice(0, maxLines).join("\n") + `\n… (+${lines.length - maxLines} lines)`;
}
function indent(text, prefix) {
    return text
        .split("\n")
        .map((l) => prefix + l)
        .join("\n");
}
function summaryLine(r) {
    return (`✓ ${r.repo.name}: ${r.chunks} chunks from ${r.filesChanged} changed file(s) ` +
        `(${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped)`);
}
function fail(message) {
    console.error(`Error: ${message}`);
    process.exit(1);
}
//# sourceMappingURL=cli.js.map