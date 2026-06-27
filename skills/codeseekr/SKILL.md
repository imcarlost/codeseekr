---
name: codeseekr
description: Semantic code search across one or many local repositories. Use when you need to FIND where something is implemented or configured in a codebase by meaning, not exact string — e.g. "where do we validate JWTs?", "how is rate limiting configured?", "find the retry logic". Returns ranked code chunks with file paths, line numbers, and symbols. Apple Silicon (macOS) only. Prefer this over broad grep/glob sweeps when the query is conceptual or spans files.
---

# codeseekr — semantic code search for agents

AST-chunked, MLX-embedded, hybrid BM25 + dense retrieval — entirely on-device. This skill drives the `codeseekr` CLI via Bash. **`setup`, `index`, `reindex`, `search`, `doctor`, `status` are CLI subcommands — never call them via the Skill tool.**

**Requires:** Apple Silicon + Node ≥ 24. If `codeseekr doctor` exits `10`, fall back to grep.

## Pick the right tool

| Query | Use |
|---|---|
| Conceptual / natural-language ("where is auth validated?") | **codeseekr** |
| Vague or multi-file topic, even across repos | **codeseekr** |
| Exact symbol / string you already know (`verifyToken`, `MAX_RETRIES`) | `grep` |
| Single-file lookup or already know the path | `Read` or `grep` |

Don't default to grep for every lookup — for anything conceptual or spanning files, codeseekr returns better signal with less effort.

## Resolve `$CS`

```bash
if command -v codeseekr >/dev/null 2>&1; then
  CS=codeseekr                              # normal case — matches Bash(codeseekr:*) allowlist
elif [ -x "$HOME/.codeseekr/bin/codeseekr" ]; then
  for d in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
    case ":$PATH:" in *":$d:"*) ;; *) continue ;; esac
    [ -d "$d" ] && [ -w "$d" ] && ln -sf "$HOME/.codeseekr/bin/codeseekr" "$d/codeseekr" && break
  done
  CS=codeseekr
else
  CS_JS=""
  [ -n "${CLAUDE_PLUGIN_ROOT:-}" ] && [ -f "${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js" ] \
    && CS_JS="${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js"
  if [ -z "$CS_JS" ]; then
    for root in "$HOME/.claude/plugins" "$HOME/.config/claude/plugins" "$HOME/.claude"; do
      [ -d "$root" ] || continue
      CS_JS="$(find -L "$root" -type f -path '*/codeseekr/bin/codeseekr.js' 2>/dev/null | head -n1)"
      [ -n "$CS_JS" ] && break
    done
  fi
  [ -z "$CS_JS" ] && { echo "codeseekr not installed — reinstall the plugin"; exit 1; }
  mkdir -p "$HOME/.codeseekr/bin" \
    && printf '#!/bin/sh\nexec node "%s" "$@"\n' "$CS_JS" > "$HOME/.codeseekr/bin/codeseekr" \
    && chmod +x "$HOME/.codeseekr/bin/codeseekr"
  for d in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
    case ":$PATH:" in *":$d:"*) ;; *) continue ;; esac
    [ -d "$d" ] && [ -w "$d" ] && ln -sf "$HOME/.codeseekr/bin/codeseekr" "$d/codeseekr" && break
  done
  CS=codeseekr
fi
```

Prefer the bare `codeseekr` — it matches the `Bash(codeseekr:*)` allowlist so calls aren't re-approved.

## Runbook

**Search first.** Exit codes tell you what's needed — no need for a `doctor` preflight:

```bash
$CS search "your query" --repo "$REPO" --json    # $REPO = project folder basename
```

| Exit | Meaning | Action |
|---|---|---|
| `0` | hits returned | parse JSON — done |
| `10` | not Apple Silicon / Node < 24 | fall back to grep |
| `20` | runtime not provisioned | `$CS setup`, then re-run search |
| `30` | repo not indexed | `$CS index .`, then re-run search |

- **`20` → setup:** Downloads the MLX model (~several minutes, first time only). Run with 3-min timeout; background it if exceeded. Then re-search.
- **`30` → index:** Embeds the repo (incremental; only changed files re-embed). For large repos with unwanted types, use `--skip-ext .swift .m .h`. Then re-search.

First-ever run: **search → 20 → setup → search → 30 → index → search**.

## Search

```bash
# Current repo
$CS search "JWT validation" --repo "$REPO" --json

# Multiple repos — one call, not a loop
$CS search "retry logic" --repo api web mobile --json

# Everything in the index (omit --repo)
$CS search "rate limiting" --json

# Full chunk bodies when snippets aren't enough
$CS search "Store.denseSearch" --repo "$REPO" --full --json
```

**`-k` (result count):** Default of 5 is sufficient for most queries — don't increase it by default. Raise it only when:
- Searching 3+ repos and the query is intentionally broad
- Top results clearly miss the concept and you need wider coverage

```bash
$CS search "all places we log errors" --repo api web mobile -k 12 --json
```

**JSON shape:** single `--repo` → flat array; two or more `--repo` → `[{repo:{name,path}, results:[...]}, ...]`.
Each hit: `repoName`, `relPath`, `startLine`/`endLine`, `symbol`, `score`, `content`.

## Multi-repo searches

When the user mentions several projects or asks about "all repos", batch into one call — never loop:

```bash
# RIGHT
$CS search "feature flags" --repo service-a service-b dashboard --json

# WRONG — loses cross-repo ranking, triples latency
$CS search "feature flags" --repo service-a --json
$CS search "feature flags" --repo service-b --json
```

## Maintenance

```bash
$CS reindex --repo "$REPO"                     # re-embed changed files
$CS reindex --dry-run --repo "$REPO" --json    # check staleness (no embedding)
$CS doctor --repo "$REPO" --json               # full health check
$CS status --json                              # inventory of all indexed repos
```

If `doctor` reports `daemon.ok: false`, run `$CS setup` — it evicts stale daemon sockets.
