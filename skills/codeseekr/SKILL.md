---
name: codeseekr
description: Semantic code search across one or many local repositories. Use when you need to FIND where something is implemented or configured in a codebase by meaning, not exact string — e.g. "where do we validate JWTs?", "how is rate limiting configured?", "find the retry logic". Returns ranked code chunks with file paths, line numbers, and symbols. Apple Silicon (macOS) only. Prefer this over broad grep/glob sweeps when the query is conceptual or spans files.
---

# codeseekr — semantic code search for agents

codeseekr indexes a repo with AST-aware chunking + MLX embeddings and answers
natural-language queries with hybrid (dense + BM25) retrieval, entirely
on-device. This skill drives its CLI: it ensures codeseekr is installed and
ready, makes sure the current project is indexed and fresh, then runs searches.

**Hard requirement:** Apple Silicon Mac (the MLX embedding runtime is
arm64-darwin only) and Node ≥ 24. If `codeseekr doctor` exits `10`, codeseekr
can't run here — fall back to grep/glob and tell the user.

## Conventions this skill follows

- **One global index for all projects.** Always export
  `CODESEEKR_DATA_DIR="$HOME/.codeseekr"` so every project is registered as a
  repo under a single index — the Python venv + model are provisioned once, not
  per project.
- **One repo per project, named by its folder.** `codeseekr index .` registers
  the project under its directory basename. Scope searches to the current
  project with `--repo <basename>` so results don't bleed across projects.
- **Always pass `--json`** on `status`, `doctor`, `reindex --dry-run`, and
  `search` so output is parseable.

## Resolve the `codeseekr` command

This plugin ships a prebuilt, self-contained CLI, so it is already on disk after
install — there is **nothing to build or `npm install`**. Use the first of these
that works (run once, reuse the result as `$CS`):

1. `${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js` exists → use
   `node "${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js"` (the bundle that shipped with
   this plugin — the normal case).
2. `command -v codeseekr` → a global install is on PATH; use `codeseekr`.

If **neither** resolves, the plugin install is incomplete (e.g. it was cloned
from a branch that doesn't carry the bundle). Tell the user to update or
reinstall the **codeseekr** plugin from the marketplace — do not try to build or
`npm install` it yourself.

For all commands below, prefix with the global data dir:

```bash
export CODESEEKR_DATA_DIR="$HOME/.codeseekr"
```

## Runbook

Run `doctor` first and branch on its **exit code** (it never loads the model, so
it's fast and cheap):

```bash
$CS doctor --repo "$REPO" --json   # $REPO = current project's folder name
```

| Exit | Meaning | Do this |
| ---- | ------- | ------- |
| `0`  | ready & up to date | go straight to **Search** |
| `10` | not Apple Silicon / Node < 24 | stop — codeseekr can't run; fall back to grep |
| `20` | embedding runtime not provisioned | `$CS setup` (first run downloads the model — minutes; tell the user) |
| `30` | nothing indexed | index this project (see below) |
| `40` | index stale | `$CS reindex --repo "$REPO"` |

After resolving a non-zero code, re-run `doctor` (or proceed once you know the
remaining steps). Then:

**Index the current project** (incremental and safe to re-run; only changed
files are re-embedded):

```bash
$CS index .            # registers the repo under its folder name
```

**Check freshness cheaply** without re-embedding:

```bash
$CS reindex --dry-run --repo "$REPO" --json   # {changed, deleted, stale} per repo
```

**Search:**

```bash
$CS search "where do we validate JWTs?" --repo "$REPO" --json
$CS search "retry/backoff logic" --repo "$REPO" -k 8 --json
$CS search "Store.denseSearch" --repo "$REPO" --full --json   # full chunk bodies
```

Parse the JSON hits — each has `repoName`, `relPath`, `startLine`/`endLine`,
`symbol`, `score`, and `content`. Top hits usually carry the full chunk (often
the whole answer); use `--full` when you need complete bodies, and drop `--repo`
to search across every indexed project.

## Notes

- `status --json` gives the full inventory:
  `{ runtimeReady, isIndexed, repos:[{name,path,files,chunks,lastIndexedAt}], model, dims, dataDir }`.
- A warm embedding daemon is auto-managed; the first search after idle may take a
  few seconds while the model loads, then stays sub-second.
- Changing the embedding model invalidates the index dimensionality — if a
  command reports a dimension mismatch, the user must `rm -rf ~/.codeseekr` and
  re-index.
