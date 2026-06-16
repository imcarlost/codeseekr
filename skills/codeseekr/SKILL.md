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

- **One global index for all projects.** codeseekr defaults its data dir to
  `$HOME/.codeseekr`, so every project is registered as a repo under a single
  index and the Python venv + model are provisioned once, not per project. You
  no longer need to export `CODESEEKR_DATA_DIR` — leave it unset. (Set it, or a
  `./codeseekr.config.json` `dataDir`, only if a project explicitly needs an
  isolated index.)
- **One repo per project, named by its folder.** `codeseekr index .` registers
  the project under its directory basename. Scope searches to the current
  project with `--repo <basename>` so results don't bleed across projects.
- **Always pass `--json`** on `status`, `doctor`, `reindex --dry-run`, and
  `search` so output is parseable.

## Resolve the `codeseekr` command

The plugin ships a prebuilt, self-contained CLI and a `SessionStart` hook that
exposes it as a plain **`codeseekr`** command on `PATH` (and at the stable path
`$HOME/.codeseekr/bin/codeseekr`) — so there is **nothing to build or
`npm install`**. Prefer the bare command: it is what the user allowlists once
with `Bash(codeseekr:*)` to avoid per-call approvals.

Resolve it once and reuse it as `$CS`, in this order:

1. `command -v codeseekr` succeeds → use **`codeseekr`** (the normal case once
   the hook has run, or with a global install). Best: it matches the user's
   `Bash(codeseekr:*)` permission, so calls aren't re-approved.
2. else `$HOME/.codeseekr/bin/codeseekr` exists → the shim is present but not on
   `PATH`. Symlink it onto `PATH` so future calls are the bare command, then use
   it:

   ```bash
   for d in "$HOME/.local/bin" "$HOME/bin"; do
     case ":$PATH:" in *":$d:"*) ;; *) continue ;; esac
     [ -d "$d" ] && [ -w "$d" ] && ln -sf "$HOME/.codeseekr/bin/codeseekr" "$d/codeseekr" && break
   done
   ```
3. else the hook hasn't run yet (e.g. you installed the plugin in this very
   session). Locate the bundled CLI yourself. Two things make this fragile —
   handle both, or you will wrongly conclude codeseekr "isn't installed":
   - **Plugin dirs are usually symlinks.** Hosts install the plugin behind a
     symlinked directory (e.g. `~/.claude/plugins/codeseekr` → a versioned
     cache), and plain `find` does **not** descend into a symlinked dir — it
     silently finds nothing. Always pass **`-L`** so `find` follows symlinks.
   - **The root differs by host.** Claude Code uses `~/.claude/plugins`; some
     hosts export `${CLAUDE_PLUGIN_ROOT}` (try it first), or install elsewhere.
     Probe the known roots in order and stop at the first hit.

   The `-path` pattern stays single-quoted so the shell does not expand it
   (avoids a glob prompt):

   ```bash
   CS_JS=""
   if [ -n "${CLAUDE_PLUGIN_ROOT:-}" ] && [ -f "${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js" ]; then
     CS_JS="${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js"
   else
     for root in "$HOME/.claude/plugins" "$HOME/.config/claude/plugins" "$HOME/.claude"; do
       [ -d "$root" ] || continue
       CS_JS="$(find -L "$root" -type f -path '*/codeseekr/bin/codeseekr.js' 2>/dev/null | head -n1)"
       [ -n "$CS_JS" ] && break
     done
   fi
   ```

   If `$CS_JS` is non-empty, install the stable shim **and** symlink it onto
   `PATH`, then use the bare command:

   ```bash
   mkdir -p "$HOME/.codeseekr/bin" \
     && printf '#!/bin/sh\nexec node "%s" "$@"\n' "$CS_JS" > "$HOME/.codeseekr/bin/codeseekr" \
     && chmod +x "$HOME/.codeseekr/bin/codeseekr"
   for d in "$HOME/.local/bin" "$HOME/bin"; do
     case ":$PATH:" in *":$d:"*) ;; *) continue ;; esac
     [ -d "$d" ] && [ -w "$d" ] && ln -sf "$HOME/.codeseekr/bin/codeseekr" "$d/codeseekr" && break
   done
   ```

   If nothing is found, the plugin isn't installed correctly — tell the user to
   reinstall the **codeseekr** plugin. Do not build or `npm install` anything.

Set `$CS` to the resolved command (`codeseekr` when it's on `PATH`, otherwise
`$HOME/.codeseekr/bin/codeseekr` or `node "$CS_JS"`). The data dir defaults to
`$HOME/.codeseekr` — **do not export `CODESEEKR_DATA_DIR`**; the CLI creates the
dir on demand.

```bash
CS=codeseekr      # or "$HOME/.codeseekr/bin/codeseekr", or: CS="node \"$CS_JS\""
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
| `20` | embedding runtime not provisioned | `$CS setup` (**first run only**; downloads the model — several minutes. Tell the user this is happening and let it finish — do not re-run `doctor` or `setup` while it works) |
| `30` | nothing indexed | index this project (see below) |
| `40` | index stale | `$CS reindex --repo "$REPO"` |

On a first-ever run the normal sequence is **`doctor` (→ 20) → `setup` (one slow
download) → `index .` → `search`**. Run each step once and wait for it to finish;
the slowness is the model download, not an error.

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
