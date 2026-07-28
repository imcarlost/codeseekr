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

## The search output contract

Search has no separate JSON mode — its output **is** the machine contract, byte-identical on the CLI (piped) and over MCP. It opens with a `contract` line, then a section per repo split by call direction (**matches**, then **callers**, then **calls**), and under each a `## repo/relPath` file heading with block headers carrying the symbol, a whole `repo/path:line` anchor, the kind, the line span, the `hop`/convergence count, and the distinctiveness band where one applies.

**Read the `contract` line rather than assuming.** It is the difference between "you have locations" and "treat each block as a completed `Read`", and getting it wrong is the one failure the format exists to prevent. There are four, and which one ships is a fact about the output, not about the flag passed — a `--full` run whose file reads all failed renders as an outline and says so:

| Contract | When | What you hold |
| --- | --- | --- |
| preview | `detail: "preview"` (CLI `search` default) | anchors, bands, `evidence`, signatures, handles. No source, no graph refs |
| subgraph | the mixed default (MCP `search` default) | source on the top-ranked few, `[outline]` on the rest, graph refs throughout |
| outline | nothing carried source | anchors and graph only |
| full | every block carried source | verbatim on-disk source everywhere |

Per-block markers repeat the claim: a fenced body is a `Read` already performed; `[outline]` is a location you have not read. Truncated bodies end in an exact `Read <absPath> offset=<line>` continuation hint. Graph refs (`called by`, `calls`, `also defined`, `covered by` / `no covering tests found`) and `via` lines are **answers with file:line**, not files to open; `(this file:N)` is the block's own file, and an `(external)` callee has no local definition, so there is nothing to chase.

A preview entry's `handle` is stateless and self-describing — pass a **batch** of them to `inspect` to get those specific blocks in full in one round trip, rather than one call per handle. Handles survive reindexing and report `exact` / `moved` / `changed` / `gone`.

Drop `--repo` to search every indexed project. None of `status`, `doctor`, `symbols`, `inspect`, `flows`, or `reindex --dry-run` load the embedding model, so they're cheap to poll.

> The Claude Code plugin ships an **MCP server** (see below) that exposes codeseekr tools via the Model Context Protocol. That is the agent interface; the CLI documented here is for humans and scripts. See [Claude Code Integration](../plugin/claude-code-integration.md).

## MCP server

Codeseekr also ships an MCP stdio server (`codeseekr mcp`) that exposes seven tools with typed schemas instead of flags, structured errors instead of exit codes, and server-side state for refresh debouncing.

### Tools

| Tool | Backs onto | Annotations | Notes |
|---|---|---|---|
| `search` | `searchFused` | `readOnlyHint` | One question in prose. Returns the assembled subgraph by default; `detail: "preview"` for the scannable shape. Debounced auto-refresh inside. Readiness failure returns `isError: true` with a `{ error, code, next }` payload. |
| `inspect` | `inspectHandles` | `readOnlyHint` | Batched follow-up on preview handles. One call for many handles; an unresolvable handle reports `moved`/`changed`/`gone` instead of failing the batch. No model load. |
| `flows` | `assembleFlows` | `readOnlyHint` | Cross-repo contract flows. `declares` is parsed, `uses` is a lexical proposal. No model load. |
| `symbols` | `symbols()` | `readOnlyHint` | Structural lookup — the cheapest call here. Use it instead of a search when you can already name the symbol. No model load. |
| `index` | `indexRepo` / `reindexAll` | `idempotentHint` | `paths[]` XOR `repos[]`. Progress via notifications. Runs through the server's job queue. |
| `status` | `statusReport` | `readOnlyHint` | No model load. |
| `doctor` | `doctor()` | `readOnlyHint` | `code` is a field, not an exit code. |

### Server behavior

- **Refresh debounce.** The server tracks `lastRefreshAt`; `search` skips auto-refresh when the last refresh was < 30 s ago (env `CODESEEKR_MCP_REFRESH_TTL_MS`).
- **Job queue.** One async FIFO queue serializes all store access: `index` jobs and every other tool call run one at a time, so no call ever observes a mid-transaction index.
- **Instructions.** A condensed runbook is injected at MCP handshake (≤ 600 tokens, chars/4 estimator). Each `search` result also carries its full output contract in-band.
- **`limit` is clamped, not rejected.** Seeds are the root of the traversal, so an unbounded `limit` is an unbounded bundle; anything above `25` is clamped (the ceiling is stated in the schema).
- **Removed parameters are refused loudly.** The MCP SDK's low-level `Server` doesn't validate against `inputSchema`, so unknown keys would otherwise pass through and be silently dropped. `queries[]` (removed in 0.13.0) instead returns a message explaining the replacement, because a caller that sends sixteen facets and gets an answer to one has no way to notice.

### Schemas

```
search:  { query: string!, repos?: string[], limit?: number = 5 (max 25),
           depth?: number = 2, mode?: "hybrid"|"semantic"|"keyword" = "hybrid",
           full?: boolean = false, detail?: "full"|"preview" }
inspect: { handles: string[]!, full?: boolean = false }
flows:   { repos?: string[], limit?: number = 20 }
symbols: { pattern?: string, repos?: string[], kind?: string,
           pathGlob?: string, language?: string, limit?: number = 50 }
index:   { paths?: string[], repos?: string[], force?: boolean = false,
           structuralOnly?: boolean = false, skipExts?: string[],
           excludes?: string[] }
status:  {}
doctor:  { repos?: string[] }
```

### Choosing a tool

Match the call to the question shape:

| Question | Tool |
| --- | --- |
| Conceptual or cross-file ("how does PIN blocking work") | `search` |
| A symbol you can already name | `symbols` — no model load |
| An exact literal string | your host's grep |
| "Which of these candidates is worth reading" | `search` with `detail: "preview"`, then `inspect` |
| "What else uses this route / RPC" | `flows` |

Scope with `repos` unless the question really is fleet-wide — unscoped search drifts into unrelated projects. Ask **one** question per call: two unrelated things are two calls, and widening a single question means raising `depth`, not adding words.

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
