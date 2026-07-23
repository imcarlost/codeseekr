---
name: codeseekr
description: Semantic code search across one or many local repositories. Use when you need to FIND where something is implemented or configured in a codebase by meaning, not exact string — e.g. "where do we validate JWTs?", "how is rate limiting configured?", "find the retry logic". Returns ranked code chunks with file paths, line numbers, and symbols. Apple Silicon (macOS) only. Prefer this over broad grep/glob sweeps when the query is conceptual or spans files.
---

# codeseekr — semantic code search for agents

AST-chunked, MLX-embedded, hybrid BM25 + dense retrieval — entirely on-device. This skill drives the `codeseekr` CLI via Bash. **`setup`, `index`, `reindex`, `search`, `context`, `symbols`, `callers`, `outline`, `doctor`, `status` are CLI subcommands — never call them via the Skill tool.**

**Requires:** Apple Silicon + Node ≥ 24. If `codeseekr doctor` exits `10`, fall back to grep.

**Permissions:** add `Bash(codeseekr:*)` to your allowlist so every call is pre-approved.

## Pick the right tool

| Query | Use |
|---|---|
| Conceptual / natural-language ("where is auth validated?") | **codeseekr search** |
| Vague or multi-file topic, even across repos | **codeseekr search** |
| Understand code AND its blast radius ("what calls this?", "what breaks if I change X?") | **codeseekr context** |
| Exact symbol you already know (`verifyToken`) — its definition(s), signature, location | **codeseekr symbols** |
| Who calls a known symbol | **codeseekr callers** |
| Exact literal string (`MAX_RETRIES = 5`, an error message) | `grep` |
| Single-file lookup or already know the path | `Read` or `grep` |

Don't default to grep for every lookup — for anything conceptual or spanning files, codeseekr returns better signal with less effort. `symbols`/`callers`/`context` are structural: they read the index's symbol and call-edge tables, load no model, and return instantly.

## Runbook

**Search first.** Exit codes tell you what's needed — no need for a `doctor` preflight:

```bash
codeseekr search "your query" --repo "$REPO" --json    # $REPO = project folder basename
```

| Exit | Meaning | Action |
|---|---|---|
| `0` | hits returned | parse JSON — done |
| `10` | not Apple Silicon / Node < 24 | fall back to grep |
| `20` | nothing indexed AND runtime not provisioned | `codeseekr setup`, then index |
| `30` | repo not indexed | `codeseekr index .`, then re-run search |
| `30` (from `context`/`symbols`/`callers`) | **structural data missing** — chunks exist but the index predates symbol extraction | `codeseekr reindex` (do NOT re-add repos) |

- **`20` → setup:** Downloads the MLX model (~several minutes, first time only). Run with 3-min timeout; background it if exceeded. Then re-search. Exit `20` only fires when there is *nothing indexed at all*; once anything is indexed, search works without the runtime (keyword-only) and exits `0`.
- **`30` → index:** Embeds the repo (incremental; only changed files re-embed). For large repos with unwanted types, use `--skip-ext .swift .m .h`; to drop whole paths, use `--exclude docs 'spec/' '**/*.md'`. Both filters are **remembered per repo**, so later `index`/`reindex` runs reuse them without repeating the flags. Then re-search.
- **`30` from a structural verb has a second meaning:** the index has chunks but no symbols (built by an older codeseekr). The JSON error is `{ "error": "structural data missing", "next": "codeseekr reindex" }`. The remedy is `codeseekr reindex` — the index is not empty, so don't start re-adding repos.

First-ever run: **search → 20 → setup → search → 30 → index → search**.

**Two-phase indexing:** `index` runs a fast structural pass first (parse + BM25 + symbols — seconds, no model), then embeds. If the runtime isn't provisioned, `index` still runs phase 1, warns, and exits `20` — from that moment keyword search, `symbols`, `callers`, and `context` all work; run `setup` then `index` again to finish embedding. While embeddings are pending, search runs BM25-only and prints `mode: keyword-only` on stderr (the same token appears as `searchMode` in `status --json` and `degraded` in a context bundle).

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

## Context

When you need to understand a piece of code **and** its blast radius — "what calls this?", "what breaks if I change X?" — use `context` instead of a search followed by hand-grepping for callers. One call returns the top hits, each enriched with its other definitions, grouped callers, and resolved callees (1-hop, hard-capped, inside the hit's repo):

```bash
codeseekr context "jwt validation" --repo "$REPO" --json
```

```jsonc
{
  "query": "jwt validation",
  "hits": [
    {
      "hit": { "relPath": "src/auth.ts", "absPath": "/abs/src/auth.ts", "startLine": 10, "endLine": 30,
               "symbol": "verifyJwt", "kind": "function_declaration", "language": "typescript",
               "content": "…snippet…", "repo": "api" },
      "definitions": [ /* other defs of the same leaf name: overloads, protocol impls */ ],
      "callers": [ { "callerNamePath": "AuthMiddleware.handle", "relPath": "src/middleware.ts",
                     "absPath": "/abs/src/middleware.ts", "line": 42, "count": 2 } ],
      "callees": [ { "name": "decodeToken", "line": 12, "definition": { /* absent = external */ } } ],
      "truncated": { "callers": 5 }   // present only when a cap cut the list
    }
  ],
  "degraded": "keyword-only"          // present only while embeddings are pending
}
```

Flags: `-k` hits to enrich (default 3, max 10) · `--callers <n>` / `--callees <n>` caps (default 5, `0` disables) · `--full` full hit bodies · `-r/--repo`.

A callee without a `definition` is external (stdlib/dependency) — don't chase it. `count` on a caller group is the number of call sites in that (caller, file) pair.

Anti-pattern:

```bash
# WRONG — search, then re-derive the blast radius by hand
codeseekr search "jwt validation" --repo "$REPO" --json
grep -rn "verifyJwt" . | grep -v "def verifyJwt"

# RIGHT — one call carries the hits AND their callers/callees
codeseekr context "jwt validation" --repo "$REPO" --json
```

## Symbols

When you already know the symbol's name (or a pattern of it) and want its definition(s) — location, signature, kind — skip search entirely:

```bash
codeseekr symbols verifyJwt --repo "$REPO" --json
codeseekr symbols "handle%" --kind method_definition --lang typescript --json   # SQL LIKE when % is present
# → [{ "relPath": "src/auth.ts", "absPath": "/abs/src/auth.ts", "startLine": 10, "endLine": 30,
#      "kind": "function_declaration", "language": "typescript", "name": "verifyJwt",
#      "namePath": "AuthService.verifyJwt", "signature": "async verifyJwt(token: string)", "repo": "api" }]
```

Flags: `[pattern]` exact name/namePath, or SQL LIKE when it contains `%` (a bare `_` stays literal, so snake_case lookups are exact) · `--kind` · `--path <glob>` · `--lang` · `-k` (default 50) · `-r/--repo`. No model load — instant, works mid-index.

## Callers

Reverse lookup on the call graph: who calls a symbol. Groups call sites by (caller, file), most call sites first:

```bash
codeseekr callers verifyJwt --repo "$REPO" --json
# → { "callee": "verifyJwt",
#     "definitions": [ /* same shape as symbols */ ],
#     "callers": [{ "callerNamePath": "AuthMiddleware.handle", "relPath": "src/middleware.ts",
#                   "absPath": "/abs/src/middleware.ts", "line": 42, "count": 2, "repo": "api" }] }
```

Dotted input (`AuthService.verifyJwt`) matches call sites by the leaf and filters the `definitions` list by the full path. Call edges are name-based (ctags-style): common names (`init`, `get`) will return noisy caller lists — the count-descending order puts the heaviest users first, and dotted filtering narrows definitions, not calls.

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
