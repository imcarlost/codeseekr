# Scripting & Agents

For automated callers (CI, scripts, AI agents) codeseekr exposes a **machine-readable contract** so a caller can decide what to do without parsing prose. `status --json`, `reindex --dry-run`, and `doctor` carry it, and `search` self-reports the same readiness exit codes so it can be run on its own.

## `codeseekr status --json`

A snapshot of the whole index:

```jsonc
{
  "runtimeReady": true,
  "isIndexed": true,
  "repos": [
    { "name": "api", "path": "/Users/me/work/api", "files": 312, "chunks": 1840, "lastIndexedAt": 1718500000000 }
  ],
  "model": "mlx-community/Qwen3-Embedding-0.6B-8bit",
  "dims": 1024,
  "dataDir": "/Users/me/.codeseekr"
}
```

## `codeseekr reindex --dry-run [--json]`

Reports per-repo drift (`changed` / `deleted` file counts and a `stale` flag) **without** re-embedding, so "is the index outdated?" is answerable cheaply before committing to the work.

## `codeseekr doctor [--json]`

A health check whose **exit code is the signal**; branch on it to decide the next step. `doctor` never loads the embedding model, so it's fast.

| Exit | Meaning | Suggested next step |
| ---- | ------- | ------------------- |
| `0` | ready & up to date | search |
| `10` | platform unsupported (not Apple Silicon, or Node < 24) | none (codeseekr can't run here) |
| `20` | embedding runtime not provisioned | `codeseekr setup` |
| `30` | nothing indexed | `codeseekr index <path>` |
| `40` | index stale | `codeseekr reindex` |
| `50` | embedding model mismatch (index embedded under a different model; keyword-only search still works) | `codeseekr reset`, then re-index |

With `--json`, `doctor` emits the full diagnostic: every check plus the chosen `code`, `status`, and `next`.

## `codeseekr search` self-reports readiness

`search` carries the same exit-code contract, so a caller can run it **alone** and branch only when it fails — no `doctor` preflight on the happy path:

| Exit | stdout | Meaning |
| ---- | ------ | ------- |
| `0` | result blocks | results returned |
| `10` | status + next-step hint | platform unsupported |
| `20` | status + next-step hint | embedding runtime not provisioned (`setup`) |
| `30` | status + next-step hint | nothing indexed (`index <path>`) |

The **exit code is the signal**; on failure stdout carries a human-readable status line and a `next:` hint (add `--debug` for a `{error,code,next}` JSON object instead).

Staleness (`40`) is intentionally **not** a `search` failure: a slightly stale index still returns useful hits, so search proceeds. Refresh explicitly with `reindex` when you need the latest edits reflected.

## A typical agent runbook

The canonical sequence an agent follows:

1. Run `search "<query>" --repo <name>` and check the exit code.
2. On `0`, parse the hits — done. On `20`/`30`, run the one-time fix (`setup`, then `index`) and re-run the search. On `10`, codeseekr can't run here.

So a first-ever run is `search` (exit 20), `setup`, `search` (exit 30), `index`, `search`; the slow part is the one-time model download, not an error. `doctor` remains available for a full health breakdown, but isn't required before searching.

Search has no separate JSON mode — its default output **is** the machine contract. It opens with a `contract` line, then a section per file (`## repo/relPath`), and under each a block header carrying the symbol, a whole `repo/path:line` anchor, the kind and the line span, followed by its graph as short bullet lists: `called by`, `covered by` / `no covering tests found`, `calls`, and `also defined`.

By default that header is the whole block — an **outline**, no source, and the contract line says so. Pass `--full` (MCP: `full: true`) to attach each symbol's verbatim on-disk body, line-numbered like `Read`; then the contract becomes the strict one and a truncated block ends in an exact `Read <absPath> offset=<line>` continuation hint. Read the `contract` line rather than assuming: it is the difference between "you have locations" and "treat each block as a completed `Read`".

Drop `--repo` to search every indexed project. None of `status`, `doctor`, `symbols`, or `reindex --dry-run` load the model, so they're cheap to poll.

> The Claude Code plugin ships an **MCP server** (see below) that exposes codeseekr tools via the Model Context Protocol. That is the agent interface; the CLI documented here is for humans and scripts. See [Claude Code Integration](../plugin/claude-code-integration.md).

## MCP server

Codeseekr also ships an MCP stdio server (`codeseekr mcp`) that exposes five tools with typed schemas instead of flags, structured errors instead of exit codes, and server-side state for refresh debouncing.

### Tools

| Tool | Backs onto | Annotations | Notes |
|---|---|---|---|
| `search` | `searchFused` | `readOnlyHint` | `query` (one question, prose), `repos[]`, `limit` (seeds), `depth` (call-graph hops, default 2), `mode`, `full` (source on every block). Debounced auto-refresh inside. Readiness failure returns `isError: true` with `{ error, code, next }` payload. |
| `index` | `indexRepo` / `reindexAll` | `idempotentHint` | `paths[]` or `repos[]`, `force`, `structuralOnly`, `skipExts`, `excludes`. Runs through the server's job queue. |
| `status` | `statusReport` | `readOnlyHint` | No model load. |
| `doctor` | `doctor()` | `readOnlyHint` | `code` is a field, not an exit code. |
| `symbols` | `symbols()` | `readOnlyHint` | Structural orientation with no model load — the cheapest call. Mirrored by the `codeseekr symbols` CLI command. |

### Server behavior

- **Refresh debounce.** The server tracks `lastRefreshAt`; `search` skips auto-refresh when the last refresh was < 30 s ago (env `CODESEEKR_MCP_REFRESH_TTL_MS`).
- **Job queue.** One async FIFO queue serializes all store access: `index` jobs and every other tool call (`search`, `status`, `doctor`, `symbols`) run one at a time, so no call ever observes a mid-transaction index.
- **Instructions.** A condensed runbook is injected at MCP handshake (≤ 600 tokens, chars/4 estimator). Each `search` result also carries the full output contract in-band.

### Schemas

```
search:  { query: string!, queries?: string[], repos?: string[],
           limit?: number = 5, mode?: "hybrid"|"semantic"|"keyword" = "hybrid",
           full?: boolean = false }
index:   { paths?: string[], repos?: string[], force?: boolean = false,
           structuralOnly?: boolean = false, skipExts?: string[],
           excludes?: string[] }
status:  {}
doctor:  { repos?: string[] }
symbols: { pattern?: string, repos?: string[], kind?: string,
           pathGlob?: string, language?: string, limit?: number = 50 }
```

### Registration (Claude Code plugin)

The MCP server is declared inline in `.claude-plugin/plugin.json` and launches automatically when the plugin is activated:

```json
"mcpServers": {
  "codeseekr": {
    "command": "node",
    "args": ["${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js", "mcp"]
  }
}
```

The server defaults to the shared `~/.codeseekr` data dir. No env is needed: `${CLAUDE_PLUGIN_ROOT}` is expanded by the plugin loader. The MCP server is the only agent-facing surface: its tool schemas and `INSTRUCTIONS` carry the guidance, so there is nothing extra to install or keep in sync.
