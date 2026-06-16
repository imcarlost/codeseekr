# Scripting & Agents

For automated callers (CI, scripts, AI agents) codeseekr exposes a **machine-readable contract** so a caller can decide what to do without parsing prose. Three commands carry it: `status --json`, `reindex --dry-run`, and `doctor`.

## `codeseekr status --json`

A snapshot of the whole index:

```jsonc
{
  "runtimeReady": true,
  "isIndexed": true,
  "repos": [
    { "name": "api", "path": "/Users/me/work/api", "files": 312, "chunks": 1840, "lastIndexedAt": 1718500000000 }
  ],
  "model": "mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ",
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

With `--json`, `doctor` emits the full diagnostic: every check plus the chosen `code`, `status`, and `next`.

## A typical agent runbook

The canonical sequence an agent follows:

1. Run `doctor --json` and branch on the exit code using the table above.
2. Resolve any non-zero state (`setup`, then `index`, then `reindex` as needed). On a first-ever run the path is `doctor` (exit 20), `setup`, `index`, `search`; the slow part is the one-time model download, not an error.
3. Run `search "<query>" --repo <name> --json` and parse the hits.

Each hit has `repoName`, `relPath`, `startLine`/`endLine`, `symbol`, `score`, and `content`. Top hits usually carry the full chunk; pass `--full` for complete bodies, and drop `--repo` to search every indexed project. None of `status`, `doctor`, or `reindex --dry-run` load the model, so they're cheap to poll.

> The Claude Code plugin bundles a **skill** that encodes exactly this runbook (CLI resolution, the global-data-dir convention, the doctor branch, and search). See [Claude Code Integration](../plugin/claude-code-integration.md).
