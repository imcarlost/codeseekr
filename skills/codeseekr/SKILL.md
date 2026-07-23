---
name: codeseekr
description: Semantic code search across one or many local repositories. Use when you need to FIND where something is implemented or configured in a codebase by meaning, not exact string — e.g. "where do we validate JWTs?", "how is rate limiting configured?", "find the retry logic". Returns symbol-complete code bodies with their callers, callees, and test coverage attached. Apple Silicon (macOS) only. Prefer this over broad grep/glob sweeps when the query is conceptual or spans files.
---

# codeseekr — semantic code search for agents

AST-chunked, MLX-embedded, hybrid BM25 + dense retrieval fused with a structural call graph — entirely on-device. This skill drives the `codeseekr` CLI via Bash. **`setup`, `index`, `reindex`, `reset`, `search`, `similar`, `dupes`, `callers`, `graph`, `outline`, `doctor`, `status` are CLI subcommands — never call them via the Skill tool.**

**Requires:** Apple Silicon + Node ≥ 24. If `codeseekr doctor` exits `10`, fall back to grep.

**Permissions:** add `Bash(codeseekr:*)` to your allowlist so every call is pre-approved.

## Pick the right tool

| Query | Use |
|---|---|
| Conceptual / natural-language ("where is auth validated?") | **codeseekr search** |
| Vague or multi-file topic, even across repos | **codeseekr search** |
| "What calls this / what breaks if I change X?" | **codeseekr search** (each hit carries callers + callees) or **codeseekr callers** for a known symbol |
| "Is there already code like this?" — search by example, no query text | **codeseekr similar** |
| The other platform's counterpart of a class (Kotlin ↔ Swift) | **codeseekr similar** with `--repo <other>` |
| Copy-paste debt / "does this diff re-implement something?" | **codeseekr dupes** (`--diff` for PR hunks) |
| Who calls a known symbol (pre-refactor check) | **codeseekr callers** |
| Transitive blast radius — who calls the callers | **codeseekr graph** |
| Exact literal string (`MAX_RETRIES = 5`, an error message) | `grep` |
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
| `20` | nothing indexed AND runtime not provisioned | `codeseekr setup`, then index |
| `30` | repo not indexed | `codeseekr index .`, then re-run search |
| `30` (from `callers`/`graph`) | **structural data missing** — chunks exist but the index predates symbol extraction | `codeseekr reindex` (do NOT re-add repos) |

- **`20` → setup:** Downloads the MLX model (~several minutes, first time only). Run with 3-min timeout; background it if exceeded. Then re-search. Exit `20` only fires when there is *nothing indexed at all*; once anything is indexed, search works without the runtime (keyword-only) and exits `0`.
- **`30` → index:** Embeds the repo (incremental; only changed files re-embed). For large repos with unwanted types, use `--skip-ext .swift .m .h`; to drop whole paths, use `--exclude docs 'spec/' '**/*.md'`. Both filters are **remembered per repo**, so later `index`/`reindex` runs reuse them without repeating the flags. Then re-search.

First-ever run: **search → 20 → setup → search → 30 → index → search**.

**Two-phase indexing:** `index` runs a fast structural pass first (parse + BM25 + symbols — seconds, no model), then embeds. If the runtime isn't provisioned, `index` still runs phase 1, warns, and exits `20` — from that moment keyword search and `callers` work; run `setup` then `index` again to finish embedding. While embeddings are pending, search runs BM25-only and prints `mode: keyword-only` on stderr (the same token appears as `searchMode` in `status --json` and `degraded` in search's JSON).

## The output contract — treat blocks as Reads

Every search result opens with this contract, and it is literal:

> Each block below is verbatim, current on-disk source. Treat each block as a Read you have already performed — do not re-open these files.

- Each **block** is the full enclosing symbol (function/method/class), read from the file on disk at query time — not a stale index snapshot, not a fragment.
- Blocks are **grouped by file** and capped in length; a truncated block carries an exact continuation hint (`Read <absPath> offset=<line>`) — follow the hint, never re-read from the top.
- The one-line refs under each block — `called by`, `covered by` / `no covering tests found`, `calls`, `also defined` — are answers with `file:line` locations, not files you need to open.
- A callee marked `(external)` has no local definition (stdlib/dependency/ambiguous) — don't chase it.

**The workflow is: search → answer.** If you find yourself grepping for, or opening, a file codeseekr just returned, stop — you already have what you need.

```bash
# WRONG — the search located it, then we re-derive it by hand
codeseekr search "max PIN attempts constant" --repo "$REPO" --json   # returns the constant, value 5
grep -rn "PIN_ATTEMPTS_MAX" .                                         # re-finding what we have
cat Constants.kt                                                      # re-reading what we have

# RIGHT — the block + line number is the answer
codeseekr search "max PIN attempts constant" --repo "$REPO" --json
# → block Constants.kt:43  const val PIN_ATTEMPTS_MAX = 5   ✅ done
```

## Search

```bash
# Current repo
codeseekr search "JWT validation" --repo "$REPO" --json

# Multiple repos — one call, not a loop (results are balanced per repo)
codeseekr search "retry logic" --repo api web mobile --json

# Fuse two related phrasings into one deduped result set
codeseekr search "PIN lockout" -q "maximum attempts logout" --repo "$REPO" --json

# Everything in the index (omit --repo)
codeseekr search "rate limiting" --json

# Lift the per-block line cap when you need a huge symbol whole
codeseekr search "hybrid retriever class" --repo "$REPO" --full --json
```

**JSON shape:**
```jsonc
{
  "query": "JWT validation",
  "contract": "Each block below is verbatim, current on-disk source. …",
  "files": [
    {
      "repo": "api", "relPath": "src/auth.ts", "absPath": "/abs/path/src/auth.ts",
      "blocks": [
        {
          "symbol": "AuthService.verifyJwt", "kind": "method_definition", "language": "typescript",
          "startLine": 10, "endLine": 30,
          "body": "async verifyJwt(token: string) { … }",       // symbol-complete, from disk
          "truncated": { "atLine": 90, "symbolEndLine": 210,     // only when the cap cut it
                         "hint": "truncated at line 90 of 210 — continue with: Read /abs/path/src/auth.ts offset=91" },
          "callers":  [ { "callerNamePath": "AuthMiddleware.handle", "relPath": "src/middleware.ts",
                          "absPath": "/abs/src/middleware.ts", "line": 42, "count": 2 } ],
          "coverage": { "covered": true, "tests": [ { "callerNamePath": "authTest", "relPath": "tests/auth.test.ts",
                                                      "absPath": "/abs/tests/auth.test.ts", "line": 12, "count": 1 } ] },
          "callees":  [ { "name": "decodeToken", "line": 12, "definition": { /* absent = external */ } } ],
          "definitions": [ /* other defs of the same leaf name: overloads, protocol impls */ ]
        }
      ]
    }
  ],
  "degraded": "keyword-only"   // present only while embeddings are pending
}
```

`absPath` is the real absolute path — pass it to `Read` only when following a truncation hint.

Add `--debug` to get raw ranked chunk objects with internal ranking metadata (bypasses graph fusion) — useful for evaluating retrieval quality, not for answering questions.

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

**`-k` (result count):** Default of 5 is sufficient for most queries. Raise `-k` only when searching 3+ repos with an intentionally broad query, or when the top results clearly miss the concept. If the top hits already name the right files, refine the query instead.

## Multi-query search

**Every search pays a fixed embedding round-trip.** Six narrow searches cost six times that overhead. When a task has several facets (e.g. "max attempts + where it's stored + the blocked UI + how to reset"), decompose it up front and fuse the phrasings into one call:

```bash
# RIGHT — one fused, deduped result set
codeseekr search "PIN lockout" -q "maximum attempts logout" --repo "$REPO" --json

# WRONG — serial narrow searches, each paying full latency, overlapping results
codeseekr search "PIN max attempts" --repo "$REPO" --json
codeseekr search "PIN blocked storage" --repo "$REPO" --json
```

## Multi-repo searches

When the user mentions several projects or asks about "all repos", batch into one call — never loop. Ranking is balanced per repo, so a big repo cannot drown out a small one:

```bash
# RIGHT
codeseekr search "feature flags" --repo service-a service-b dashboard --json

# WRONG — loses cross-repo ranking, triples latency
codeseekr search "feature flags" --repo service-a --json
codeseekr search "feature flags" --repo service-b --json
```

## Similar — search by example

When the question is "does something like this already exist?", skip query wording entirely and search by example. Input is a `file:start-end` range (cwd-relative, absolute, or repo-relative — paste straight from search output) or inline text; output is the vector neighborhood, with the input's own chunk excluded:

```bash
# Is there already a util that does what these lines do?
codeseekr similar src/utils/backoff.ts:12-40 --json

# Cross-platform twin: the iOS counterpart of an Android class
codeseekr similar app/pin/PinVerificationViewModel.kt:1-60 --repo ios-app --json

# Inline snippet
codeseekr similar --text "fun retry(times: Int, block: () -> Unit)" --json
```

Kotlin and Swift share almost no tokens — only embeddings bridge them, which is exactly what `similar --repo <other>` does. Flags: `-k` results (default 5) · `--threshold <f>` minimum similarity (default 0.5) · `--full` full bodies. `similar` needs embeddings (dense-only); on a keyword-only index it exits with a clear error instead of guessing.

## Dupes — duplicate / drift report and PR hook

Batch job over the existing vectors — near-duplicate code within a repo (copy-paste debt) and high-similarity twins across repos:

```bash
codeseekr dupes --repo "$REPO" --json                # near-dupes within one repo
codeseekr dupes --repo android-app ios-app --json    # cross-repo twins too
git diff main | codeseekr dupes --diff --json        # PR hook: "this already exists"
```

`--diff` reads a unified diff on stdin, embeds each substantial block of added lines, and flags indexed code at ≥ 0.9 similarity with the existing symbol's location — comment material for "this already exists" reviews. Flags: `--threshold <f>` (default 0.88; 0.9 with `--diff`) · `-k` max pairs (default 50).

## Callers

Reverse lookup on the call graph: who calls a symbol. Use before refactoring a known symbol. Groups call sites by (caller, file), most call sites first:

```bash
codeseekr callers verifyJwt --repo "$REPO" --json
# → { "callee": "verifyJwt",
#     "definitions": [{ "relPath": "src/auth.ts", "absPath": "/abs/src/auth.ts", "startLine": 10,
#                       "endLine": 30, "kind": "function_declaration", "name": "verifyJwt",
#                       "namePath": "AuthService.verifyJwt", "repo": "api" }],
#     "callers": [{ "callerNamePath": "AuthMiddleware.handle", "relPath": "src/middleware.ts",
#                   "absPath": "/abs/src/middleware.ts", "line": 42, "count": 2, "repo": "api" }] }
```

Dotted input (`AuthService.verifyJwt`) matches call sites by the leaf and filters the `definitions` list by the full path. Call edges are name-based (ctags-style): common names (`init`, `get`) will return noisy caller lists — the count-descending order puts the heaviest users first. No model load — instant, works mid-index.

## Graph

`callers` applied recursively: who calls a symbol, and who calls those callers. Use when one hop isn't enough — sizing the full blast radius before a deep refactor:

```bash
codeseekr graph verifyJwt --repo "$REPO" --json
codeseekr graph verifyJwt -d 3 --json          # deeper (1-4, default 2)
```

JSON mirrors `callers` (`callee`, `definitions`) plus `roots[]` — a tree of caller nodes, each with `callerNamePath`, `relPath`/`absPath`, `line`, `count`, `depth`, and `children[]`. Because edges are name-based, the traversal refuses hops it can't trust; a node's `stop` field says why it wasn't expanded:

| `stop` | Meaning |
|---|---|
| *(absent)* | genuine root — nothing calls it |
| `depth` | more callers exist beyond the requested depth — re-run with `-d` higher |
| `ambiguous` | the caller's name has too many definitions to trust another name-based hop (`definitions` carries the count) — switch to `callers` on the specific dotted path |
| `repeat` | this symbol already appears expanded elsewhere in the graph (includes recursion) |
| `top-level` | module-level call site, no enclosing symbol to recurse on |
| `budget` | `--max-nodes` cap hit (`truncated: true` on the bundle) |

Caps: `--per-node` caller groups per level (default 5), `--max-nodes` total (default 50). Trust drops with depth — treat depth-3 leaves as leads to verify, not facts. No model load — instant, works mid-index.

## Outline

When a search hit points at the right file but you need a neighboring function or the file's overall structure, use `outline` instead of reading the whole file:

```bash
codeseekr outline "src/auth.ts" --repo "$REPO" --json
# → [{ "startLine": 10, "endLine": 30, "kind": "function_declaration", "symbol": "verifyJwt", "language": "typescript" }, ...]
```

Then issue a targeted `Read` with `offset`/`limit` rather than fetching the whole file.

## Maintenance

**Query verbs auto-refresh.** Every `search`, `similar`, and `dupes` run folds on-disk changes into the index first (incremental, near-free when nothing changed), so you never need a manual `reindex` before querying — results are always current. Refresh notices go to stderr; pass `--no-refresh` to skip it (e.g. many rapid-fire searches in a loop).

```bash
codeseekr reindex --repo "$REPO"                     # manual refresh (rarely needed — search does this itself)
codeseekr reindex --dry-run --repo "$REPO" --json    # check staleness (no embedding)
codeseekr doctor --repo "$REPO" --json               # full health check
codeseekr status --json                              # inventory of all indexed repos
```

If `doctor` reports `daemon.ok: false`, run `codeseekr setup` — it evicts stale daemon sockets.

## Embedding model

The default model is `mlx-community/Qwen3-Embedding-0.6B-8bit` (Qwen3-Embedding: Apache 2.0, 100+ query languages including Spanish, code in its training data). Override it with the global `--model <id>` flag or the `CODESEEKR_MODEL` env var (any MLX embedding model on Hugging Face). codeseekr matches the model to its prompt convention automatically — **qwen** (Qwen3-Embedding), **gemma** (EmbeddingGemma), and **e5** (multilingual-e5) families are recognized; anything else is embedded plainly.

```bash
# Provision and index under a non-default model, isolated from the main store
CODESEEKR_MODEL=mlx-community/embeddinggemma-300m-6bit CODESEEKR_DATA_DIR=~/.codeseekr-gemma codeseekr setup
CODESEEKR_MODEL=mlx-community/embeddinggemma-300m-6bit CODESEEKR_DATA_DIR=~/.codeseekr-gemma codeseekr index .
```

The model must match the one the index was built with — stored vectors carry the old model's affixes and dimensionality. If the models differ, indexing fails fast naming both models, search degrades to keyword-only, and `codeseekr doctor` flags it (`checks.model`, exit `50`, `next: codeseekr reset`). The fix:

```bash
codeseekr reset -y               # erase the index database (Python runtime + downloaded models are kept)
codeseekr index /path/to/project # then re-index each project
```

Never delete files inside the data dir by hand — `reset` is the supported way to start over.
