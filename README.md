# Codeseekr

Local-first semantic code search for AI agents and developers. Point it at one
repository or many, and ask questions in natural language — *"where do we
validate JWTs?"* — and get back the exact code chunks with file paths, line
numbers, and symbol names.

Everything runs on your machine: chunking, embeddings (via [Ollama](https://ollama.com)),
the vector store, and search. No code leaves your laptop unless you explicitly
opt into a cloud embedding provider.

## How it works

```
 repo(s) ──▶ AST chunking ──▶ embeddings ──▶ sqlite-vec (dense)
                  │                            +
                  └──────────────────────────▶ FTS5 (BM25 sparse)
                                                 │
 query ─────────────────────────────────────────┴──▶ RRF fusion ──▶ ranked chunks
```

- **AST chunking** — [tree-sitter](https://tree-sitter.github.io) splits files
  along real semantic boundaries (functions, classes, methods) instead of fixed
  line windows. Large definitions recurse into their members; gaps (imports,
  top-level code) and unsupported languages fall back to line windows.
- **Hybrid retrieval** — a dense vector search (cosine over
  [sqlite-vec](https://github.com/asg017/sqlite-vec)) and a sparse keyword search
  (SQLite **FTS5 / BM25**) run in parallel and are merged with **Reciprocal Rank
  Fusion**, so you get both semantic recall and exact-identifier precision.
- **Incremental indexing** — files are hashed (SHA-256); only changed files are
  re-chunked and re-embedded, and deleted files are pruned automatically.
- **Single or multi-repo** — register as many repositories as you like under one
  index and search across all of them or filter to specific repos.
- **Local-first** — embeddings default to Ollama (`qwen3-embedding`). An
  OpenAI-compatible provider is available when you want it.

## Requirements

- **Node.js ≥ 20**
- **[Ollama](https://ollama.com)** running locally with an embedding model:
  ```bash
  ollama pull qwen3-embedding
  ```
  (or set a different model — see [Configuration](#configuration))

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

Re-running `index` is always safe — only changed files are re-embedded.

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

Exposed tools:

| Tool                | Purpose                                            |
| ------------------- | -------------------------------------------------- |
| `codeseekr_search`     | Hybrid search; returns chunks with paths + lines   |
| `codeseekr_index`      | Index / incrementally re-index a repo by path      |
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
    "provider": "ollama",          // "ollama" | "openai"
    "model": "qwen3-embedding",
    "ollamaUrl": "http://localhost:11434",
    "batchSize": 32
  },
  "chunking": { "maxChars": 1800, "minChars": 24 },
  "search":   { "candidates": 50, "rrfK": 60 }
}
```

Handy environment variables:

| Variable                  | Effect                                  |
| ------------------------- | --------------------------------------- |
| `CODESEEKR_DATA_DIR`    | Where the SQLite index lives            |
| `CODESEEKR_PROVIDER`    | `ollama` or `openai`                    |
| `CODESEEKR_MODEL`       | Embedding model name                    |
| `OLLAMA_HOST`             | Ollama base URL                         |
| `OPENAI_API_KEY`          | Use OpenAI embeddings                   |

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
Ollama · Model Context Protocol SDK.

## License

MIT
