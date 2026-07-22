---
name: codeseekr
description: Semantic code search across one or many local repositories. Use when you need to FIND where something is implemented or configured in a codebase by meaning, not exact string — e.g. "where do we validate JWTs?", "how is rate limiting configured?", "find the retry logic". Returns ranked code chunks with file paths, line numbers, and symbols. Apple Silicon (macOS) only. Prefer this over broad grep/glob sweeps when the query is conceptual or spans files.
---

# codeseekr — semantic code search for agents

AST-chunked, MLX-embedded, hybrid BM25 + dense retrieval — entirely on-device. This skill drives the `codeseekr` CLI via Bash. **`setup`, `index`, `reindex`, `search`, `outline`, `doctor`, `status` are CLI subcommands — never call them via the Skill tool.**

**Requires:** Apple Silicon + Node ≥ 24. If `codeseekr doctor` exits `10`, fall back to grep.

**Permissions:** add `Bash(codeseekr:*)` to your allowlist so every call is pre-approved.

## Pick the right tool

| Query | Use |
|---|---|
| Conceptual / natural-language ("where is auth validated?") | **codeseekr** |
| Vague or multi-file topic, even across repos | **codeseekr** |
| Exact symbol / string you already know (`verifyToken`, `MAX_RETRIES`) | `grep` |
| Single-file lookup or already know the path | `Read` or `grep` |

Don't default to grep for every lookup — for anything conceptual or spanning files, codeseekr returns better signal with less effort.

## Runbook

**Search first.** Exit codes tell you what's needed — no need for a `doctor` preflight:

```bash
codeseekr search "your query" --repo "$REPO" --json    # $REPO = project folder basename
```

| Exit | Meaning | Action |
|---|---|---|
| `0` | hits returned | parse JSON — done |
| `10` | not Apple Silicon / Node < 24 | fall back to grep |
| `20` | runtime not provisioned | `codeseekr setup`, then re-run search |
| `30` | repo not indexed | `codeseekr index .`, then re-run search |

- **`20` → setup:** Downloads the MLX model (~several minutes, first time only). Run with 3-min timeout; background it if exceeded. Then re-search. *(Or, if you only need a lexical lookup, `--mode keyword` runs without the model and won't hit this.)*
- **`30` → index:** Embeds the repo (incremental; only changed files re-embed). For large repos with unwanted types, use `--skip-ext .swift .m .h`; to drop whole paths, use `--exclude docs 'spec/' '**/*.md'`. Both filters are **remembered per repo**, so later `index`/`reindex` runs reuse them without repeating the flags. Then re-search.

First-ever run: **search → 20 → setup → search → 30 → index → search**.

## Answer from the chunk — don't re-verify

Each hit already carries `symbol`, `startLine`/`endLine`, `kind`, and the
enclosing AST body in `content`. That **is** the answer for most lookups.

**The workflow is: search → answer.** Read only when you need neighboring
context the chunk genuinely doesn't contain, and then Read a *specific line
range* (`offset`/`limit`), not the whole file.

Anti-pattern (this makes codeseekr slower than plain grep):

```bash
# WRONG — the search located it, then we re-derive it by hand
codeseekr search "max PIN attempts constant" --repo "$REPO" --json   # returns Constants.kt:43, value 5
grep -rn "PIN_ATTEMPTS_MAX" .                                         # re-finding what we have
cat Constants.kt                                                      # re-reading what we have
```

```bash
# RIGHT — the chunk's content + line number is the answer
codeseekr search "max PIN attempts constant" --repo "$REPO" --json
# → Constants.kt:43  const val PIN_ATTEMPTS_MAX = 5   ✅ done
```

codeseekr **replaces** the grep+Read sweep. It is not a precursor to it. If you
find yourself grepping for, or opening, a file codeseekr just returned, stop —
you already have what you need.

## Search

```bash
# Current repo — snippet per hit by default
codeseekr search "JWT validation" --repo "$REPO" --json

# Full chunk bodies when the snippet isn't enough
codeseekr search "JWT validation" --repo "$REPO" --full --json

# Multiple repos — one call, not a loop
codeseekr search "retry logic" --repo api web mobile --json

# Fuse two related phrasings into one deduped result set
codeseekr search "PIN lockout" -q "maximum attempts logout" --repo "$REPO" --json

# Everything in the index (omit --repo)
codeseekr search "rate limiting" --json
```

### Search modes (`-m` / `--mode`)

Search fuses two retrievers by default: **dense** (vector/semantic, matches by meaning) and **sparse** (BM25, matches by keyword). `--mode` forces just one arm when you know which signal you want:

| Mode | Runs | Use when |
|---|---|---|
| `hybrid` *(default)* | dense + BM25, RRF-fused | Almost always — best general recall |
| `semantic` | dense only | You want pure conceptual matches and exact tokens are noise (e.g. the term is generic like `handler` or `client` and BM25 drowns you in literal hits) |
| `keyword` | BM25 only | You know a distinctive token/identifier and want exact lexical matches — **and it skips the embedding model entirely**, so it works even if the runtime isn't provisioned (exit `20`) and returns instantly with no model load |

```bash
# Force semantic: concept matters, the literal words don't
codeseekr search "guard against replay attacks" --mode semantic --repo "$REPO" --json

# Force keyword: you know the exact identifier — fast, no model load
codeseekr search "PIN_ATTEMPTS_MAX" --mode keyword --repo "$REPO" --json
```

**When to reach for each:** stay on `hybrid` unless you have a reason. Pick `semantic` when a query is purely conceptual and shares common words with unrelated code (keyword noise hurts precision). Pick `keyword` when you're really doing an exact-token lookup — but note this overlaps with `grep`; prefer `--mode keyword` over grep when you want ranked, AST-chunk results (symbol + line range + enclosing body) rather than raw line matches, or when the runtime is cold and you can't afford the setup wait. `--mode` composes with `-q`, `--repo`, `-k`, `--full`, and `--json`.

**`-k` (result count):** Default of 5 is sufficient for most queries. With snippet output the cost of over-fetching is low, but more results rarely improve precision — raise `-k` only when:
- Searching 3+ repos and the query is intentionally broad
- Top results clearly miss the concept

```bash
codeseekr search "all places we log errors" --repo api web mobile -k 12 --json
```

If the top hits already name the right files, don't raise `-k` and don't fall
back to grep — refine the query instead.

**JSON shape (default — snippets):**
```jsonc
// Single --repo: flat array
[
  { "relPath": "src/auth.ts", "absPath": "/abs/path/src/auth.ts",
    "startLine": 10, "endLine": 30, "symbol": "verifyJwt",
    "kind": "function_declaration", "language": "typescript",
    "content": "function verifyJwt(token) {\n  ...\n… +8 more lines (use --full to expand)" }
]

// Two or more --repo: grouped
[{ "repo": { "name": "api", "path": "/abs/api" }, "results": [...] }]
```

Each chunk's `content` is the **full enclosing AST node** (function, class, method) captured at index time — the snippet is just the first 4 lines of it. Pass `--full` to get the whole body, or trust the content when the function is short. Use `Read` with `offset`/`limit` only for neighboring context.

**Default to snippets.** The snippet + `startLine`/`endLine` is enough to answer, or to issue one precise `Read`. Reach for `--full` only when you will actually quote or reason over the whole body — not as a reflex. In benchmarking, half the searches used `--full` and inflated result tokens for no gain.

`absPath` is the real absolute path — pass it directly to `Read`.

Add `--debug` to get raw result objects with internal ranking metadata — useful for evaluating retrieval quality.

## Multi-query search

**Every search pays a fixed embedding round-trip.** Six narrow searches cost
six times that overhead — this is the main reason a careless codeseekr session
ends up slower than grep. So when a task has several facets (e.g. "max attempts
+ where it's stored + the blocked UI + how to reset"), decompose it up front and
fuse the phrasings into one call instead of searching serially:

```bash
# RIGHT — one fused, deduped result set
codeseekr search "PIN lockout" -q "maximum attempts logout" --repo "$REPO" --json

# WRONG — serial narrow searches, each paying full latency, overlapping results
codeseekr search "PIN max attempts" --repo "$REPO" --json
codeseekr search "PIN blocked storage" --repo "$REPO" --json
codeseekr search "PIN blocked UI" --repo "$REPO" --json
codeseekr search "PIN reset unblock" --repo "$REPO" --json
```

## Multi-repo searches

When the user mentions several projects or asks about "all repos", batch into one call — never loop:

```bash
# RIGHT
codeseekr search "feature flags" --repo service-a service-b dashboard --json

# WRONG — loses cross-repo ranking, triples latency
codeseekr search "feature flags" --repo service-a --json
codeseekr search "feature flags" --repo service-b --json
```

## Outline

When a search hit points at the right file but you need to find a neighboring function or understand the full structure, use `outline` instead of reading the whole file:

```bash
codeseekr outline "src/auth.ts" --repo "$REPO" --json
# → [{ "startLine": 10, "endLine": 30, "kind": "function_declaration", "symbol": "verifyJwt", "language": "typescript" }, ...]
```

Then issue a targeted `Read` with `offset`/`limit` rather than fetching the whole file.

## Maintenance

```bash
codeseekr reindex --repo "$REPO"                     # re-embed changed files
codeseekr reindex --dry-run --repo "$REPO" --json    # check staleness (no embedding)
codeseekr doctor --repo "$REPO" --json               # full health check
codeseekr status --json                              # inventory of all indexed repos
```

If `doctor` reports `daemon.ok: false`, run `codeseekr setup` — it evicts stale daemon sockets.

## Embedding model

The default model is `mlx-community/embeddinggemma-300m-6bit` (Google EmbeddingGemma). Override it with the global `--model <id>` flag or the `CODESEEKR_MODEL` env var (any MLX embedding model on Hugging Face). codeseekr matches the model to its prompt convention automatically — **gemma** (EmbeddingGemma), **e5** (multilingual-e5), and **qwen** (Qwen3-Embedding) families are recognized; anything else is embedded plainly.

```bash
# Provision and index under a non-default model, isolated from the main store
CODESEEKR_MODEL=mlx-community/embeddinggemma-300m-6bit CODESEEKR_DATA_DIR=~/.codeseekr-gemma codeseekr setup
CODESEEKR_MODEL=mlx-community/embeddinggemma-300m-6bit CODESEEKR_DATA_DIR=~/.codeseekr-gemma codeseekr index .
```

The model must match the one the index was built with — searching with a different model (or a different prompt style) than you indexed under requires a full `reindex -f`, since the stored vectors carry the old model's affixes.
