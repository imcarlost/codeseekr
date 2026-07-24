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
| `0` | array of hits | results returned |
| `10` | `{error,code,next}` | platform unsupported |
| `20` | `{error,code,next}` | embedding runtime not provisioned (`setup`) |
| `30` | `{error,code,next}` | nothing indexed (`index <path>`) |

Staleness (`40`) is intentionally **not** a `search` failure: a slightly stale index still returns useful hits, so search proceeds. Refresh explicitly with `reindex` when you need the latest edits reflected.

## A typical agent runbook

The canonical sequence an agent follows:

1. Run `search "<query>" --repo <name> --agent` and check the exit code.
2. On `0`, parse the hits — done. On `20`/`30`, run the one-time fix (`setup`, then `index`) and re-run the search. On `10`, codeseekr can't run here.

So a first-ever run is `search` (exit 20), `setup`, `search` (exit 30), `index`, `search`; the slow part is the one-time model download, not an error. `doctor` remains available for a full health breakdown, but isn't required before searching.

Search `--agent` returns the fused bundle as JSON: a `contract` string, then `files[]`, each with `repo`/`relPath`/`absPath` and `blocks[]` — symbol-complete on-disk bodies with `symbol`, `startLine`/`endLine`, `body`, optional `truncated` (with an exact `Read … offset=` continuation hint), plus `callers`, `callees`, `coverage`, and `definitions`. It carries everything the human-readable view shows (that view is the default; `--agent` is the machine variant). Treat each block as a completed `Read`; drop `--repo` to search every indexed project. None of `status`, `doctor`, or `reindex --dry-run` load the model, so they're cheap to poll.

> The Claude Code plugin bundles a **skill** that encodes exactly this runbook (CLI resolution, the global-data-dir convention, and the search-first branch). See [Claude Code Integration](../plugin/claude-code-integration.md).
