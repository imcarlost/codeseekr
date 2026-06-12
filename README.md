# Codeseekr

Local-first semantic code search for AI agents and developers. Point it at one
repository or many, and ask questions in natural language, like *"where do we
validate JWTs?"*, and get back the exact code chunks with file paths, line
numbers, and symbol names.

Everything runs on your machine: chunking, embeddings (a native
[MLX](https://github.com/ml-explore/mlx) model on Apple Silicon), the vector
store, and search. No code ever leaves your laptop and there is no cloud
provider; the only "server" is a local, auto-managed embedding daemon you never
have to start or stop.

## Getting started

**Prerequisites:** an Apple Silicon Mac, Node.js ≥ 20, and `python3` on your
`PATH`. Nothing else: codeseekr provisions its own embedding runtime
(`mlx-embeddings` + the model) into a managed virtualenv on first use. See
[Requirements](#requirements) for details.

First, build and link the CLI:

```bash
npm install && npm run build
npm link            # puts `codeseekr` and `codeseekr-mcp` on your PATH
```

### Use it from an AI agent (MCP)

Register the MCP server with your agent, then ask it to index a repo and search.

```bash
# Claude Code:
claude mcp add codeseekr -- codeseekr-mcp
```

That's it: the server is self-contained. Now prompt your agent naturally:

> *Index ~/work/api with codeseekr, then find where we validate JWTs.*

The agent calls `codeseekr_index` (the **first** index provisions the embedding
runtime and downloads the model, a one-time setup of a few minutes), then
`codeseekr_search`. See [MCP server](#mcp-server-for-claude-code--other-agents)
for the full tool list and manual client config.

### Use it from the terminal (CLI)

```bash
codeseekr index ~/work/api               # index a repo (first run sets things up)
codeseekr search "where do we validate JWTs?"
codeseekr search "retry logic" -k 5 --repo api
codeseekr status                         # what's indexed
```

Re-running `index` is always safe; only changed files are re-embedded. See
[CLI usage](#cli-usage) for every command.

> Not linking globally? Use `node dist/cli.js …` and
> `node dist/mcp/server.js` instead.

### Use it as a Claude Code plugin

Codeseekr ships as a Claude Code plugin: a `.claude-plugin/plugin.json` manifest,
a `.mcp.json` that registers the `codeseekr` MCP server, and a `codeseekr` skill
that teaches the agent when and how to index and search. It is published through
the [mach-marketplace](https://github.com/bcilabs/mach-marketplace).

```text
/plugin marketplace add bcilabs/mach-marketplace
/plugin install codeseekr@mach-marketplace
```

The plugin is self-contained: its `.mcp.json` starts the server with
`npx -y -p codeseekr codeseekr-mcp`, so installing the plugin needs no manual
build or `npm link`—npx fetches the published `codeseekr` package on first run.
(Apple Silicon, Node ≥ 20, and `python3` are still required; see
[Requirements](#requirements).) Then index and search by prompting your agent
naturally; the bundled skill drives the MCP tools (`codeseekr_index`,
`codeseekr_search`, `codeseekr_reindex`, `codeseekr_list_repos`,
`codeseekr_status`).

For local plugin development against your working copy, build and link first
(`npm install && npm run build && npm link`) so npx resolves the local binary,
then load this repo directly:

```bash
claude --plugin-dir .
```

## How it works

```
 repo(s) ──▶ AST chunking ──▶ embeddings ──▶ sqlite-vec (dense)
                  │                            +
                  └──────────────────────────▶ FTS5 (BM25 sparse)
                                                 │
 query ─────────────────────────────────────────┴──▶ RRF fusion ──▶ ranked chunks
```

- **AST chunking**: [tree-sitter](https://tree-sitter.github.io) splits files
  along real semantic boundaries (functions, classes, methods) instead of fixed
  line windows. Large definitions recurse into their members; gaps (imports,
  top-level code) and unsupported languages fall back to line windows.
- **Hybrid retrieval**: a dense vector search (cosine over
  [sqlite-vec](https://github.com/asg017/sqlite-vec)) and a sparse keyword search
  (SQLite **FTS5 / BM25**) run in parallel and are merged with **Reciprocal Rank
  Fusion**, then re-ranked to demote docs/tests below implementation and
  de-duplicated so one file can't flood the results (`maxPerFile`).
- **Token-efficient results**: results are sized for an agent's context window —
  the top hits carry their full source (an AST chunk is usually the whole
  answer, so no follow-up file read is needed), the rest are previewed to a few
  lines with an `id` you can expand via `codeseekr_get_chunk`.
- **Incremental indexing**: files are hashed (SHA-256); only changed files are
  re-chunked and re-embedded, and deleted files are pruned automatically.
- **Single or multi-repo**: register as many repositories as you like under one
  index and search across all of them or filter to specific repos.
- **Local-first, warm by default**: embeddings run natively via Apple's MLX
  framework. The default is [`mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ`](https://huggingface.co/mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ).
  A shared **warm embedding server** loads the model once and is reused across
  every CLI call and the MCP server, so searches stay sub-second instead of
  paying a model reload each time; it unloads itself after an idle timeout
  (default 3 min) to free memory. No cloud, no network.

### Warm embedding server

Loading the embedding model costs several seconds. To avoid paying that on every
invocation, codeseekr runs a small background daemon (one per `dataDir` + model)
that loads the model once and serves embeddings over a local unix socket. CLI
commands and the MCP server both connect to it, so once it's warm a search is
typically **sub-second** rather than a 10s cold start.

The daemon is fully self-managing: the first request that needs it spawns it,
and it shuts down and frees the model **`idleTimeoutMs` after the last request**
(default 180000 ms / 3 min). Nothing to start or stop. If it can't run (e.g. a
non–Apple-Silicon machine), codeseekr transparently falls back to loading the
model in-process. Disable it entirely with `CODESEEKR_WARM_SERVER=0`, or tune
the timeout with `CODESEEKR_EMBED_IDLE_MS`.

## Requirements

- **Apple Silicon Mac** (MLX runs on the M-series GPU)
- **Node.js ≥ 20**
- **Python 3** (the `python3` on your `PATH`)

That's it. On the first `index`, codeseekr provisions its own embedding runtime:
it creates a managed virtualenv under the data dir (`.codeseekr/pyenv`) and
installs [`mlx-embeddings`](https://github.com/Blaizzy/mlx-embeddings) into it,
then downloads the model from Hugging Face (cached locally thereafter). This
makes the **MCP server self-contained**: register it and go; no manual `pip`
step. To use an interpreter you manage yourself, set `CODESEEKR_PYTHON` and turn
off auto-setup (`CODESEEKR_AUTO_SETUP=0`); install deps with
`pip install -r requirements.txt`. Pick a different MLX embedding model with
`CODESEEKR_MODEL`; see [Configuration](#configuration).

## Install & build

```bash
npm install
npm run build
```

This produces a CLI at `dist/cli.js` and an MCP server at `dist/mcp/server.js`.

### Install the `codeseekr` command

To run `codeseekr` from anywhere instead of `node dist/cli.js`, install it
globally. From the project directory:

```bash
npm link            # symlink the global `codeseekr` to this checkout (dev)
# or
npm install -g .    # install a copy globally
```

Both build automatically via the `prepare` script. After this, `codeseekr` is
on your `PATH`:

```bash
codeseekr --help
```

> Uninstall with `npm rm -g codeseekr` (or `npm unlink -g codeseekr`).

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
codeseekr search "retry logic" --repo api          # restrict to a repo
codeseekr search "Store.denseSearch" --full        # full chunk bodies

# Manage the index
codeseekr repos list
codeseekr status
codeseekr reindex                 # incremental refresh of all repos
codeseekr reindex --force         # re-embed everything
codeseekr repos remove api
```

> Not installed globally? Prefix any command with `node dist/cli.js` instead,
> e.g. `node dist/cli.js search "..."`.

Re-running `index` is always safe; only changed files are re-embedded.

## MCP server (for Claude Code & other agents)

Codeseekr speaks the [Model Context Protocol](https://modelcontextprotocol.io)
over stdio. Register it with Claude Code:

```bash
# If installed globally (npm link / npm install -g .):
claude mcp add codeseekr -- codeseekr-mcp

# Otherwise point at the built file directly:
claude mcp add codeseekr -- node /absolute/path/to/dist/mcp/server.js
```

Or add it manually to your MCP client config:

```json
{
  "mcpServers": {
    "codeseekr": {
      "command": "node",
      "args": ["/absolute/path/to/dist/mcp/server.js"]
    }
  }
}
```

The server bundles its embedding runtime: the Python worker ships inside the
package. Call `codeseekr_setup` once to provision `mlx-embeddings` and download
the model (a one-time setup that can take a few minutes; progress is streamed as
MCP progress notifications). No separate service to run.

The tools guard their own preconditions so agents get an actionable message
instead of a cryptic failure: `codeseekr_index`/`codeseekr_reindex` refuse until
`codeseekr_setup` has run, and `codeseekr_search` refuses until something has
been indexed.

Exposed tools:

| Tool                | Purpose                                            |
| ------------------- | -------------------------------------------------- |
| `codeseekr_setup`      | Provision the Python runtime and warm up the model |
| `codeseekr_search`     | Hybrid search; returns chunks with paths + lines (top hits full, rest previewed) |
| `codeseekr_get_chunk`  | Expand previewed hits to full source by `id`        |
| `codeseekr_index`      | Index / incrementally re-index a repo by path (streams progress) |
| `codeseekr_reindex`    | Refresh all registered repos                        |
| `codeseekr_list_repos` | List registered repositories                        |
| `codeseekr_status`     | Index statistics and embedding model               |

## Configuration

Resolution order (later overrides earlier): built-in defaults →
`~/.codeseekr/config.json` → `./codeseekr.config.json` → environment
variables → programmatic overrides.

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

`queryInstruction` is prepended to queries (not documents) using
Qwen3-Embedding's recommended `Instruct: … \nQuery: …` format; set it to `""`
to disable.

Handy environment variables:

| Variable                  | Effect                                          |
| ------------------------- | ----------------------------------------------- |
| `CODESEEKR_DATA_DIR`    | Where the SQLite index lives                      |
| `CODESEEKR_MODEL`       | Hugging Face id of the MLX embedding model        |
| `CODESEEKR_PYTHON`      | Python interpreter that runs the MLX worker       |
| `CODESEEKR_AUTO_SETUP`  | `0`/`false` to skip provisioning the managed venv |
| `CODESEEKR_WARM_SERVER` | `0`/`false` to disable the warm embedding daemon  |
| `CODESEEKR_EMBED_IDLE_MS` | Idle ms before the warm daemon unloads the model |

> **Note:** the embedding model fixes the vector dimensionality of an index.
> Changing models requires a rebuild (`rm -rf .codeseekr` then re-index); the
> tool will tell you if it detects a mismatch.

## Library usage

```ts
import { Codeseekr } from "codeseekr";

const seekr = new Codeseekr();
await seekr.indexRepo("/path/to/repo");
const hits = await seekr.search("where is rate limiting configured?", { limit: 5 });
seekr.close();
```

## Supported languages

AST chunking: TypeScript/TSX, JavaScript/JSX, Python, Go, Rust, Java, Kotlin,
Ruby, C, C++, C#, PHP, Scala, Swift. Markdown, JSON, YAML, TOML, SQL, shell,
HTML/CSS and similar are indexed with line-window chunking. Adding a language is
one entry in `src/chunking/languages.ts`.

## Tech stack

TypeScript · Node.js · better-sqlite3 + sqlite-vec · SQLite FTS5 · web-tree-sitter ·
MLX (Qwen3-Embedding) · Model Context Protocol SDK.

## License

MIT
