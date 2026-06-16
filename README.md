# Codeseekr

Local-first semantic code search for developers and AI agents. Point it at one repository or many, and ask questions in natural language, like *"where do we validate JWTs?"*, and get back the exact code chunks with file paths, line numbers, and symbol names.

Everything runs on your machine: chunking, embeddings (a native [MLX](https://github.com/ml-explore/mlx) model on Apple Silicon), the vector store, and search. No code ever leaves your laptop and there is no cloud provider; the only "server" is a local, auto-managed embedding daemon you never have to start or stop.

## Getting started

codeseekr ships as a **Claude Code plugin** with a prebuilt, self-contained CLI bundled inside it. Installing the plugin delivers everything — there is **no `npm install`, no build step, no compiling native modules**. The only things you need on the machine are the [requirements](#requirements): an Apple Silicon Mac, Node ≥ 20, and `python3`.

There are two ways to use it, both npm-free:

1. **[As a Claude Code plugin](#use-with-ai-agents-claude-code-plugin)** — install the plugin and ask the agent to find things; it indexes and searches for you.
2. **[As a standalone CLI](#use-the-cli-directly)** — the same bundled `codeseekr` binary the plugin uses, runnable from your terminal.

## Use with AI agents (Claude Code plugin)

Install the plugin from the internal `bcilabs` marketplace (codeseekr is a private tool). From inside Claude Code:

```text
/plugin marketplace add bcilabs/codeseekr     # add the marketplace (one time)
/plugin install codeseekr                       # install the plugin
```

That's it — no npm, no SSH, no compile step. The plugin is **published prebuilt**: on each version tag, CI builds the self-contained CLI on an Apple-Silicon runner and pushes it — together with the skill and plugin manifest — to a clone-ready `dist` branch that the marketplace serves (see `.github/workflows/bundle.yml`). So a freshly installed plugin already contains `${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js` (the prebuilt CLI, arm64-darwin) and the embedding worker. The only thing provisioned on first use is the Python MLX runtime + model, which downloads automatically.

Once installed, just ask the agent to find something ("where do we validate JWTs?") and it will index the current project on first use, then search it. The plugin bundles a **skill** (`codeseekr`) that teaches the agent the full runbook:

- **Resolves the CLI** — a global `codeseekr` on `PATH` if you have one, otherwise the self-contained bundle shipped with the plugin (`node ${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js`).
- **Keeps one global index for every project** (`CODESEEKR_DATA_DIR=~/.codeseekr`), registering each project as a named repo so the embedding runtime is provisioned once and queries can be scoped per project with `--repo`.
- **Branches on `codeseekr doctor`'s exit code** to provision the runtime, index, or reindex as needed before searching.

If you don't use Claude Code, the same capabilities are available directly through the [CLI](#use-the-cli-directly) and the machine-readable [scripting commands](#scripting--agents).

## Use the CLI directly

The plugin's CLI is a normal executable you can run yourself — no global install required. Point `node` at the bundled entry inside the installed plugin:

```bash
# Inside Claude Code, ${CLAUDE_PLUGIN_ROOT} points at the installed plugin.
# Elsewhere, it's wherever Claude Code unpacked the plugin, e.g.
#   ~/.claude/plugins/.../codeseekr/
node "<plugin-root>/bin/codeseekr.js" --help
```

To type just `codeseekr`, drop an alias in your shell profile:

```bash
alias codeseekr='node "<plugin-root>/bin/codeseekr.js"'
```

Prefer a copy you control, outside Claude Code? Download the prebuilt bundle from the [GitHub Releases](https://github.com/bcilabs/codeseekr/releases) page (`codeseekr-bundle-<version>.tar.gz`), unpack it, and run it the same way — it's fully self-contained (vendored native deps + the MLX worker), so there is still no npm step:

```bash
mkdir -p ~/.local/codeseekr
tar -xzf codeseekr-bundle-<version>.tar.gz -C ~/.local/codeseekr
alias codeseekr='node ~/.local/codeseekr/bin/codeseekr.js'
```

Then index and search from the terminal:

```bash
codeseekr setup                          # one-time: provision the MLX runtime + model
codeseekr index ~/work/api               # index a repo (incremental on re-run)
codeseekr search "where do we validate JWTs?"
codeseekr search "retry logic" -k 5 --repo api
codeseekr status                         # what's indexed
```

Re-running `index` is always safe; only changed files are re-embedded. See [CLI usage](#cli-usage) for every command.

## How it works

```
 repo(s) ──▶ AST chunking ──▶ embeddings ──▶ sqlite-vec (dense)
                  │                            +
                  └──────────────────────────▶ FTS5 (BM25 sparse)
                                               │
 query ────────────────────────────────────────┴──▶ RRF fusion ──▶ ranked chunks
```

- **AST chunking**: [tree-sitter](https://tree-sitter.github.io) splits files along real semantic boundaries (functions, classes, methods) instead of fixed line windows. Large definitions recurse into their members; gaps (imports, top-level code) and unsupported languages fall back to line windows.
- **Hybrid retrieval**: a dense vector search (cosine over [sqlite-vec](https://github.com/asg017/sqlite-vec)) and a sparse keyword search (SQLite **FTS5 / BM25**) run in parallel and are merged with **Reciprocal Rank Fusion**, then re-ranked to demote docs/tests below implementation and de-duplicated so one file can't flood the results (`maxPerFile`).
- **Token-efficient results**: results are sized for an agent's context window — the top hits carry their full source (an AST chunk is usually the whole answer, so no follow-up file read is needed), the rest are previewed to a few lines; pass `--full` to expand every hit.
- **Incremental indexing**: files are hashed (SHA-256); only changed files are re-chunked and re-embedded, and deleted files are pruned automatically.
- **Single or multi-repo**: register as many repositories as you like under one index and search across all of them or filter to specific repos.
- **Local-first, warm by default**: embeddings run natively via Apple's MLX framework. The default is [`mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ`](https://huggingface.co/mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ). A shared **warm embedding server** loads the model once and is reused across every CLI call, so searches stay sub-second instead of paying a model reload each time; it unloads itself after an idle timeout (default 3 min) to free memory. No cloud, no network.

### Warm embedding server

Loading the embedding model costs several seconds. To avoid paying that on every invocation, codeseekr runs a small background daemon (one per `dataDir` + model) that loads the model once and serves embeddings over a local unix socket. Every CLI command connects to it, so once it's warm a search is typically **sub-second** rather than a 10s cold start.

The daemon is fully self-managing: the first request that needs it spawns it, and it shuts down and frees the model **`idleTimeoutMs` after the last request** (default 180000 ms / 3 min). Nothing to start or stop. If it can't run (e.g. a non–Apple-Silicon machine), codeseekr transparently falls back to loading the model in-process. Disable it entirely with `CODESEEKR_WARM_SERVER=0`, or tune the timeout with `CODESEEKR_EMBED_IDLE_MS`.

## Requirements

- **Apple Silicon Mac** (MLX runs on the M-series GPU)
- **Node.js ≥ 20**
- **Python 3** (the `python3` on your `PATH`)

That's it — no npm, no manual dependency install. The CLI bundle ships its native dependencies prebuilt. On the first `index` (or `codeseekr setup`), codeseekr provisions its own embedding runtime: it creates a managed virtualenv under the data dir (`.codeseekr/pyenv`) and installs [`mlx-embeddings`](https://github.com/Blaizzy/mlx-embeddings) into it, then downloads the model from Hugging Face (cached locally thereafter). This is what makes the **CLI self-contained**: install the plugin and go.

To use an interpreter you manage yourself, set `CODESEEKR_PYTHON` and turn off auto-setup (`CODESEEKR_AUTO_SETUP=0`); install the MLX deps with `pip install -r requirements.txt`. Pick a different MLX embedding model with `CODESEEKR_MODEL`; see [Configuration](#configuration).

## CLI usage

```bash
# One-time: provision the embedding runtime and warm up the model
codeseekr setup

# Index the current directory (no path needed; equivalent to `codeseekr index .`)
codeseekr index
# …or pass one or more explicit paths
codeseekr index ~/work/api ~/work/web-client

# Ask questions
codeseekr search "how are dense and sparse results combined"
codeseekr search "validate a json web token" -k 5
codeseekr search "retry logic" --repo api          # restrict to one repo
codeseekr search "retry logic" --repo api web      # …or several repos
codeseekr search "Store.denseSearch" --full        # full chunk bodies
codeseekr search "rate limiting" --json            # machine-readable output

# Manage the index
codeseekr repos list
codeseekr status                  # human-readable summary
codeseekr status --json           # machine-readable snapshot (for agents/scripts)
codeseekr doctor                  # health check; exit code signals what's wrong
codeseekr reindex                 # incremental refresh of all repos
codeseekr reindex --repo api web  # …or just some repos
codeseekr reindex --dry-run       # report drift without re-embedding
codeseekr reindex --force         # re-embed everything
codeseekr repos remove api
```

> `codeseekr` here is whatever you aliased the bundled CLI to (see [Use the CLI directly](#use-the-cli-directly)); without an alias, substitute `node "<plugin-root>/bin/codeseekr.js"`.

Re-running `index` is always safe; only changed files are re-embedded.

## Scripting & agents

For automated callers (CI, AI agents), three commands give a machine-readable contract so a script can decide what to do without parsing prose:

- **`codeseekr status --json`** — a snapshot of the index: `{ runtimeReady, isIndexed, repos: [{ name, path, files, chunks, lastIndexedAt }], model, dims, dataDir }`.
- **`codeseekr reindex --dry-run [--json]`** — report per-repo drift (`changed`/`deleted` file counts, `stale` flag) **without** re-embedding, so "is the index outdated?" is answerable cheaply.
- **`codeseekr doctor [--json]`** — a health check whose **exit code** is the signal:

  | Exit | Meaning | Suggested next step |
  | ---- | ------- | ------------------- |
  | `0`  | ready & up to date | search |
  | `10` | platform unsupported (not Apple Silicon, or Node < 20) | — |
  | `20` | embedding runtime not provisioned | `codeseekr setup` |
  | `30` | nothing indexed | `codeseekr index <path>` |
  | `40` | index stale | `codeseekr reindex` |

  `--json` emits the full diagnostic (every check plus the chosen `code`, `status`, and `next`). None of these commands load the embedding model.

## Configuration

Resolution order (later overrides earlier): built-in defaults → `~/.codeseekr/config.json` → `./codeseekr.config.json` → environment variables → programmatic overrides.

```jsonc
// codeseekr.config.json
{
  "dataDir": ".codeseekr",
  "embedding": {
    "model": "mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ",
    "python": "python3",
    "autoSetup": true,            // provision mlx-embeddings into a managed venv
    "batchSize": 16,
    "maxLength": 1024,
    "queryInstruction": "Given a code search query, retrieve relevant code chunks that satisfy it",
    "warmServer": true,           // reuse a shared, auto-managed embedding daemon
    "idleTimeoutMs": 180000       // unload the model 3 min after the last request
  },
  "chunking": { "maxChars": 1800, "minChars": 24 },
  "search":   {
    "candidates": 50,             // candidates pulled from each retriever before fusion
    "rrfK": 60,                   // RRF damping constant
    "maxPerFile": 2,              // max chunks any one file may contribute
    "docPenalty": 0.55,           // score multiplier for docs (.md/.txt/…)
    "testPenalty": 0.7            // score multiplier for test/spec files
  }
}
```

`queryInstruction` is prepended to queries (not documents) using Qwen3-Embedding's recommended `Instruct: … \nQuery: …` format; set it to `""` to disable.

Handy environment variables:

| Variable                  | Effect                                          |
| ------------------------- | ----------------------------------------------- |
| `CODESEEKR_DATA_DIR`    | Where the SQLite index lives                      |
| `CODESEEKR_MODEL`       | Hugging Face id of the MLX embedding model        |
| `CODESEEKR_PYTHON`      | Python interpreter that runs the MLX worker       |
| `CODESEEKR_AUTO_SETUP`  | `0`/`false` to skip provisioning the managed venv |
| `CODESEEKR_WARM_SERVER` | `0`/`false` to disable the warm embedding daemon  |
| `CODESEEKR_EMBED_IDLE_MS` | Idle ms before the warm daemon unloads the model |

## Building from source (contributors)

End users never need this — the published plugin and release bundle are prebuilt. You only need npm if you're hacking on codeseekr itself.

```bash
npm install
npm run build        # compiles TypeScript to dist/
npm test             # run the unit tests
npm run cli -- --help

# Produce the self-contained plugin bundle (arm64-darwin):
npm run bundle       # → bundle/, runnable as `node bundle/bin/codeseekr.js`
```

`npm run bundle` is what CI runs on an Apple-Silicon runner to produce the prebuilt CLI that ships inside the plugin and is attached to each GitHub Release (see `.github/workflows/bundle.yml`). It bundles the TypeScript to a single file with esbuild, vendors the native/wasm deps and the MLX worker, and fetches the arm64 prebuilt `better-sqlite3` binary.
