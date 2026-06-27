---
name: codeseekr
description: Semantic code search across one or many local repositories. Use when you need to FIND where something is implemented or configured in a codebase by meaning, not exact string — e.g. "where do we validate JWTs?", "how is rate limiting configured?", "find the retry logic". Returns ranked code chunks with file paths, line numbers, and symbols. Apple Silicon (macOS) only. Prefer this over broad grep/glob sweeps when the query is conceptual or spans files.
---

# codeseekr — semantic code search for agents

codeseekr indexes a repo with AST-aware chunking + MLX embeddings and answers
natural-language queries with hybrid (dense + BM25) retrieval, entirely
on-device. This skill drives its CLI. **The flow is search-first:** just run
`search` and let its exit code tell you whether you still need to `setup` or
`index`. Do **not** proactively `index` or `setup` "to be safe" — that runs a
slow model download up front for no reason. Resolve the command, then search.

> **`setup`, `index`, `reindex`, `search`, `doctor`, and `status` are CLI
> subcommands — run them through the Bash tool as `$CS <subcommand>` (e.g.
> `$CS index .`). They are NOT skills. Never call them via the Skill tool;
> there is no `codeseekr:index` / `codeseekr:search` skill, and doing so fails
> with "Unknown skill". `codeseekr` is one skill (this one) that shells out to
> the `codeseekr` binary.**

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
  the project under its directory basename. **Always pass `--repo <basename>`**
  on every `search`, `reindex`, and `doctor` call — since there is one shared
  index for all projects, omitting it bleeds results across unrelated repos.
  Only drop `--repo` when you explicitly want to search across all indexed
  projects.
- **Multi-repo search: one call, not a loop.** `--repo` accepts any number of
  names. When searching across multiple repos, **always batch them into a single
  command** — never loop with one call per repo:

  ```bash
  # RIGHT — one call, results grouped by repo
  $CS search "retry logic" --repo api web mobile --json

  # WRONG — three separate calls, three round-trips, misses cross-repo ranking
  $CS search "retry logic" --repo api --json
  $CS search "retry logic" --repo web --json
  $CS search "retry logic" --repo mobile --json
  ```

  The JSON shape differs by count: a **single** `--repo` name returns a flat
  array of hits; **two or more** names return a per-repo grouped array
  `[{repo: {name, path}, results: [...]}, ...]`. Parse accordingly.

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
   `PATH`. Symlink it onto `PATH` so the bare command resolves (the **Set `$CS`**
   block below then picks it up — don't keep using the long path):

   ```bash
   for d in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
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
   for d in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
     case ":$PATH:" in *":$d:"*) ;; *) continue ;; esac
     [ -d "$d" ] && [ -w "$d" ] && ln -sf "$HOME/.codeseekr/bin/codeseekr" "$d/codeseekr" && break
   done
   ```

   If nothing is found, the plugin isn't installed correctly — tell the user to
   reinstall the **codeseekr** plugin. Do not build or `npm install` anything.

**Set `$CS`.** Always prefer the bare `codeseekr` — it matches the user's
`Bash(codeseekr:*)` allowlist, so calls aren't re-approved; the long shim path
does **not** match and will keep prompting. After any linking above, re-check and
only fall back to the shim if the bare command still doesn't resolve. The data
dir defaults to `$HOME/.codeseekr` — **do not export `CODESEEKR_DATA_DIR`**; the
CLI creates the dir on demand.

```bash
if command -v codeseekr >/dev/null 2>&1; then
  CS=codeseekr                                     # preferred — matches the allowlist
elif [ -x "$HOME/.codeseekr/bin/codeseekr" ]; then
  CS="$HOME/.codeseekr/bin/codeseekr"              # shim present but no writable PATH dir
else
  CS="node \"$CS_JS\""                             # last resort (hook hasn't run)
fi
```

## Runbook

**The happy path is one command — just search.** `search` self-reports readiness
through its exit code, so when the project is already set up you do **not** need a
`doctor` preflight. Run it and branch on the exit code:

```bash
$CS search "where do we validate JWTs?" --repo "$REPO" --json   # $REPO = project folder name
echo "EXIT: $?"
```

| Exit | Meaning | Do this |
| ---- | ------- | ------- |
| `0`  | hits returned | parse the JSON array of hits — **done** |
| `10` | not Apple Silicon / Node < 24 | stop — codeseekr can't run here; fall back to grep |
| `20` | embedding runtime not provisioned | `$CS setup`, then **re-run the search** |
| `30` | nothing indexed | `$CS index .`, then **re-run the search** |

On exit `0` stdout is the array of hits. On `10`/`20`/`30` stdout is
`{"error","code","next"}` instead — branch on the code, don't try to parse hits.

- **`20` (setup):** `$CS setup` installs the MLX deps and downloads the model —
  **first run only**, and it can take **several minutes**. It also **evicts any
  stale daemons** (socket files for a different model) before warming the
  configured model, so running it is also the fix whenever `doctor` flags
  `daemon.ok: false`. Run it with a **3 minute** foreground timeout (`180000`
  ms); if it hasn't finished by then, move it to the **background** and poll
  instead of blocking longer. Tell the user it's happening and let it finish —
  slowness here is the download, not a hang. Do not re-run `setup` while it
  works. Then re-run the search.
- **`30` (index):** `$CS index .` registers this project under its folder name
  and embeds it (incremental and safe to re-run; only changed files re-embed).
  It requires the runtime, so it only succeeds after `setup`; if it exits `20`,
  run `setup` first. It does **not** download anything itself — no hidden hang.
  A first index of a large repo can still take a while; apply the same **3
  minute then background** rule as setup. Then re-run the search.

  For **large repos with file types you don't need** (e.g. iOS repos with
  thousands of Swift/ObjC files, Android repos with large generated sources),
  pass `--skip-ext` to exclude those extensions and keep the index lean:

  ```bash
  $CS index . --skip-ext .swift .m .h   # iOS: skip platform source, index tests/config/scripts
  $CS index . --skip-ext .java .kt      # Android: skip all JVM source
  ```

  Extensions are accepted with or without the leading dot. `reindex
  --skip-ext` also **prunes** files of those types that are already in the
  index, so you can retroactively slim down a previously full index:

  ```bash
  $CS reindex --repo "$REPO" --skip-ext .swift .m
  ```

So a first-ever run is just: **search (→ 20) → `setup` → search (→ 30) →
`index .` → search**. Each step runs once; the slowness is the model download,
not an error.

**More search forms:**

```bash
# Single repo — returns a flat JSON array of hits
$CS search "retry/backoff logic" --repo "$REPO" -k 8 --json

# Multiple repos — one call, returns [{repo:{name,path}, results:[...]}, ...]
$CS search "retry/backoff logic" --repo api web mobile -k 8 --json

# Full chunk bodies (useful when snippets aren't enough)
$CS search "Store.denseSearch" --repo "$REPO" --full --json
```

Parse the JSON hits — each hit has `repoName`, `relPath`, `startLine`/`endLine`,
`symbol`, `score`, and `content`. Top hits usually carry the full chunk (often
the whole answer); use `--full` when you need complete bodies.

**When to use each form:**
- Searching the current project only → `--repo "$REPO"`
- Searching a known set of projects → `--repo repo1 repo2 repo3` (one call)
- Searching everything in the index → omit `--repo` entirely

**Freshness (optional).** `search` deliberately does **not** block on a stale
index — a few changed files still return useful hits. When you want results to
reflect the latest edits, refresh first (cheap; only changed files re-embed):

```bash
$CS reindex --dry-run --repo "$REPO" --json   # {changed, deleted} — no embedding
$CS reindex --repo "$REPO"                     # re-embed only what changed
```

**Detailed health (optional).** For a full breakdown — platform, node, python,
runtime, index, staleness, and daemon — run `doctor`; it never loads the model.
Its exit codes match search's plus `40` (stale):

```bash
$CS doctor --repo "$REPO" --json
```

`doctor` also reports a `daemon` check. It does **not** affect the exit code,
but when `daemon.ok` is `false` it means one or more socket files from a
**different** (usually outdated) model are still alive in `~/.codeseekr/`.
Running `$CS setup` clears them automatically (see below).

## Notes

- `status --json` gives the full inventory:
  `{ runtimeReady, isIndexed, repos:[{name,path,files,chunks,lastIndexedAt}], model, dims, dataDir }`.
- A warm embedding daemon is auto-managed; the first search after idle may take a
  few seconds while the model loads, then stays sub-second.
- Changing the embedding model invalidates the index dimensionality — if a
  command reports a dimension mismatch, the user must `rm -rf ~/.codeseekr` and
  re-index.
- **Stale daemon (wrong model in use):** if searches seem to use the wrong
  embedding model (e.g. after the default model changed between versions), run
  `$CS setup`. It SIGTERMs any daemon serving a different model and removes its
  socket before loading the correct one. `$CS doctor --json` confirms the fix:
  `checks.daemon.ok` should be `true` afterwards.
