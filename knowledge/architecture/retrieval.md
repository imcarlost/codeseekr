# Retrieval

The precise mechanics of a search. For the plain-English walkthrough, read [How search works](how-search-works.md) first — this page assumes it.

A query is answered in two stages:

1. **Retrieval** (`src/search/hybrid.ts`) picks a handful of **seeds** — two retrievers in parallel, fused by rank, re-weighted by path, de-duplicated per file, balanced per repo.
2. **Assembly** (`src/search/traverse.ts` + `src/search/fused.ts`) grows those seeds into a call subgraph and ranks every symbol in it by convergence, then decides how much of each to render.

Retrieval only has to land *somewhere in the neighbourhood*. Assembly is what makes the answer.

---

## Stage 1: retrieval

### Why hybrid

Neither retriever alone is enough:

- **Dense** (vector / cosine over `sqlite-vec`) captures *meaning*: "validate a json web token" finds JWT verification code even when the words don't match. But it can miss exact identifiers.
- **Sparse** (BM25 over FTS5) nails exact tokens (`Store.denseSearch`, an error code, a config key) but is blind to paraphrase.

`--mode` forces one arm: `hybrid` (default), `semantic` (dense only), `keyword` (BM25 only — skips the embedder entirely, so no model load).

### Query instruction format

Embedding models are trained with a prompt convention, and queries and documents are affixed *differently*. Using the wrong one (or none) measurably degrades retrieval, so `src/embedding/promptStyle.ts` resolves the style from the model id unless `embedding.promptStyle` / `CODESEEKR_PROMPT_STYLE` pins it:

| Style | Matched by | Query text | Document text |
| --- | --- | --- | --- |
| `qwen-instruct` | `qwen` in the model id (the default model) | `Instruct: <embedding.queryInstruction>\nQuery: <query>` | unchanged |
| `e5` | `e5` in the model id | `query: <query>` | `passage: <text>` |
| `gemma` | `gemma` in the model id | `task: search result \| query: <query>` | `title: none \| text: <text>` |
| `plain` | anything else | unchanged | unchanged |

`embedding.queryInstruction` defaults to *"Given a code search query, retrieve code chunks implementing the described functionality"*; setting it to `""` drops the instruction channel and sends the bare query. Because affixes are baked into stored vectors, changing the model or style means re-embedding — see [Embeddings & MLX](embeddings-and-mlx.md).

### The flow

1. **Resolve repos.** `--repo` names resolve to repo IDs (by name, then by path). Named repos that match nothing return empty rather than silently searching everything.
2. **Embed the query.** Wrapped in Qwen3-Embedding's instruction format and embedded once.
3. **Pull candidates.** Each retriever returns up to `k = max(search.candidates, limit)` hits.
4. **Fuse with RRF.**
5. **Re-weight** by path class and query shape.
6. **Dedup per file**, then cut — round-robin across repos when several are in scope.
7. **Attach distinctiveness** to each surviving hit that has a cosine.

### Reciprocal Rank Fusion (RRF)

RRF fuses **ranks, not raw scores**, which is what makes it robust: the dense arm's cosine distances and BM25's scores live on incomparable scales, so adding them directly would be meaningless. Each retriever contributes `1 / (rrfK + rank)` per hit, summed per chunk:

```
score(chunk) = Σ  1 / (rrfK + rank_in_that_retriever)
            retrievers
```

A chunk that ranks well in *both* retrievers accumulates from both and rises. `search.rrfK` (default `60`) is the damping constant; larger values flatten the contribution of top ranks.

### Score adjustments

Applied to the fused score, in `runRRFMulti`:

| Adjustment | Factor | Why |
| --- | --- | --- |
| Doc path (`.md`, `.mdx`, `.markdown`, `.txt`, `.rst`, `.adoc`) | `search.docPenalty` (`0.55`) | prose describing X shouldn't outrank X |
| Test path (see `pathClass`) | `search.testPenalty` (`0.4`) | fixtures shouldn't outrank implementation |
| Gap chunk (no symbol: headers, imports, front matter) | `0.8` | useful context, rarely the answer |
| Chunk whose **symbol leaf equals a bare-identifier query** | `×4` | `CliRunner` alone means "find the definition", so the definition must outrank usages and same-file neighbours |

The `×4` exact-symbol boost is decisive on purpose: fused scores span only ~2× between rank 1 and rank 5, so 4× lifts a mid-list definition to the top without letting it beat a chunk both arms rank first.

Path classification lives in `src/search/pathClass.ts` and is shared with index-time backfill ordering, so "which files rank lower" and "which files embed first" can never drift apart. It also recognises **camelCase test conventions** (`HomeTests/`, `androidTest/`, `LoginPresenterTest.kt`, `UserSpec.swift`) case-*sensitively* — the capital T is the whole signal, and matching case-insensitively would sweep up `Latest/`, `contest/` and `Greatest.kt`. A misclassified source file is worse than a missed test file: it gets damped in ranking **and** reported as coverage it does not provide. `vendor` and `generated` are classified too, so contract-edge extraction can exclude codegen output.

### Per-file dedup

Results walk the re-ranked list keeping per-file counters: a file may contribute at most `search.maxPerFile` **gap chunks** (default `2`) and at most **2× `search.maxPerFile`** symbol-bearing chunks. The looser cap for definitions stops a file's own prose fragments from evicting the symbols they describe.

### Cross-repo balancing

Fusing every repo's chunks into one pool lets a dominant repo (more matching chunks, or a closer lexical/semantic fit) fill every slot and **starve** the others. Nothing in score fusion, path re-ranking, or per-*file* dedup prevents it. Two independent mechanisms fix it, and both are needed:

**Per-repo candidate pools.** When more than one repo is in scope — named explicitly *or* implicitly, because the store holds several — each retriever runs once per repo and ranks are fused within-repo. Every repo's best hit therefore enters fusion at rank 1.

**Round-robin on the final cut.** Pools fix candidate starvation but fused scores remain incomparable *across* repos: a repo whose hits land in both arms outscores another's genuinely relevant single-arm hits and still sweeps every seed slot. So the final `limit` is dealt out round-robin (repos ordered by their best hit); a repo that runs out of candidates simply cedes its turns.

`searchPerRepo` additionally returns the grouped shape (`RepoResults[]`) with a per-repo `limit` budget, for callers that want the split explicit.

> This starvation was caught by the agent eval's `maxSerialRun` counter: a fused `--repo android-mach iOS-mach` search returned android-only hits, forcing a separate iOS search. See [benchmarking](../tools/benchmarking.md).

> Multi-query fusion (`queries[]`, CLI `-q`) used to live here and is **gone**. It was sold as "one call for a multi-facet question", but RRF fuses ranks into a single pool: five unrelated facets sharing eight slots meant each got a hit or two and the rest of the budget was dilution. Traversal covers the real need (one question, the machinery around it) without that failure mode, and `depth` is the dial for widening. The MCP server rejects the parameter with a message explaining the replacement rather than silently dropping it.

### Degradation

When the index has no vectors yet (phase 1 only), the query embedding fails, or the stored vectors were embedded under a different model (dimension mismatch), the dense arm is dropped and the search runs BM25-only. One `mode: keyword-only (<why>)` line goes to **stderr**; stdout stays clean. The same token appears in `status.searchMode` and in the result bundle's `degraded` field.

---

## Stage 2: assembly

### Traversal

`traverse()` takes the ranked hits as seeds, resolves each to its innermost enclosing symbol, and runs a **level-synchronous BFS** over `call_edges` in both directions (`search.traversal.depth`, default 2 hops):

- **Downstream** via `getCallEdgesInRange`, resolved through `resolveCallee` (same file → same module → repo-unique). An unresolvable callee stays external and is **not** followed: a confidently wrong edge is worse than a missing one.
- **Upstream** via `getCallersOf`, grouped by (caller, file) so the fanout budget buys distinct callers rather than repeat call sites. Each `caller_name_path` is mapped back to a real enclosing symbol; an ambiguous name yields nothing rather than a guess.

Level-synchronous means every node at hop *h* has its final score before being expanded to *h+1*, so a child's inflow reflects all of its parent's reaching seeds.

**Scores accumulate rather than max** — that is what makes convergence beat rank. A parent's outflow is `score × decay`, **split across its resolved edges** (out-degree normalization, as in PageRank). Skipping that split lets a symbol with sixteen edges inject sixteen times its own weight into the graph; on the bench that put three `__init__` methods above every seed and cut the share of answers arriving with source from 97% to 78%.

Inflow arriving at an already-expanded node reinforces its score and merges its origins but is not pushed onward — one relaxation pass per level, not shortest-path to convergence. The error is bounded by `decay` and only ever understates a deep node, the safe direction for a budgeted bundle. Cycles terminate because a node is expanded at most once.

The set is cut to `search.traversal.budget` (default 12) in score order. That budget is calibrated for the default depth and **scales with `--depth`**, so asking for a wider walk doesn't throw the extra ring away at the same cap. It never falls below `limit`.

Traversal never crosses repos.

### Provenance and roles

Each traversed symbol carries `via`: the edges that pulled it in (`calls X` / `called by X`, stated from the *carrying* symbol's perspective), capped at 3 and deterministically sorted. `via` only records edges that reached a node **at its own discovery hop** — an edge found later points *back* at something already in the graph, most visibly at a seed, which is present because it matched, not because anything called it.

From that lineage, `classifyRoles` derives each block's `role` relative to the matched seeds: **`caller`** (transitively calls a match), **`callee`** (transitively called by one), **`mixed`** (reached along conflicting directions). Seeds themselves are matches and carry no role. This is a statement about walked edges, not a heuristic — and it is what lets the renderer split output into *matches / callers / calls* sections.

### Output tiers

Same subgraph, three renderings. Which one applies is stated by the `contract` line at the top of every result **and** re-declared per block, because an agent told it holds source it was never given will answer from an anchor line alone — the single failure the format exists to prevent.

| Tier | Selected by | Contains |
| --- | --- | --- |
| **preview** | `detail: "preview"` (CLI `search` default) | per match: anchor, distinctiveness band, `evidence` (which arm(s) found it), signature or 2-line span, `handle`. No source, no graph refs. |
| **subgraph** | default (MCP `search` default) | full graph refs on every block; verbatim source on the top `search.traversal.bodies` (3), `[outline]` on the rest |
| **full** | `full: true` / `--full` | verbatim source on every block; caller/callee/definition caps lifted to 50; common-leaf suppression off |

`preview` and `full` are mutually exclusive in effect — with refs and bodies stripped there is nothing for `full` to attach, so `preview` wins.

The contract is a fact about **what actually shipped**, not about which flag was passed: a `full` run whose every file read failed renders as an outline and says so.

Bodies are read **verbatim from disk at query time**, never served from the indexed chunk (the chunk is only a fallback when the file has moved or shrunk since indexing — stale-index safety, never a crash). They cap at `search.maxBlockLines` (default 80) with an exact `Read <absPath> offset=<line>` continuation hint. Per-block graph caps default to 5 callers, 5 callees, 3 also-defined; a leaf with more than 6 definitions is hyper-common (`__init__`, `main`, `cli`) and its also-defined list is suppressed as noise.

### Handles and `inspect`

A handle is `<repo>#<relPath>@<startLine>:<symbolPath>:<chunkHash8>` — self-describing and stateless. There is no result-set id to resolve against: `autoRefresh` is on by default, chunk ids are AUTOINCREMENT rowids, and `refreshIndex` mutates in place. So a handle carries its own history instead.

`resolveHandle` tries three tiers, each cheaper to trust than the last:

1. **exact** — (repo, relPath, startLine)
2. **same file by symbol path** — the line moved
3. **anywhere in the repo by symbol path** — the file moved; ambiguous matches take the innermost span

The content hash then separates "found, unchanged" (`exact` / `moved`) from "found, but different now" (`changed` — which still returns the body, since the caller asked for that location's *current* answer). Nothing found at any tier is `gone`. A missing hash (pre-upgrade row) is treated as a mismatch, never a silent `exact`.

One benign case is handled specially: a chunk's start can precede its symbol's when a leading doc comment was pulled in, and `chunker.ts` never adjusts the symbol row for it. Before assuming drift, `resolveHandle` checks whether the covering chunk still matches at the *originally minted* line — if so this is `exact`, just resolved by symbol path rather than by line.

`inspectHandles` resolves each handle independently and builds the **same** block `search` would, via the same `buildBlock`. No cross-handle traversal, no convergence scoring: each handle was chosen deliberately, so `inspect` answers exactly what was asked. A handle that fails to resolve doesn't fail the batch — its entry carries the status and no block.

---

## Confidence signals

Both are **descriptive statistics, not probabilities of relevance**. Neither can be a posterior without a base rate this repository has no way to estimate. See `src/search/calibrate.ts`.

### Distinctiveness (per seed)

`distinctiveness(q, hit) = position of cos(q, hit) within null(q)`, where `null(q)` is the distribution of cosine similarities between the query and a fixed random sample of stored chunks (`search.distinctiveness.sampleSize`, default 512). Banded by `thresholds` (`high ≥ 0.95`, `medium ≥ 0.7`, else `low`).

- `nullScope: "repo"` (default) draws a separate sample per repo, falling back to the global sample where a repo has none. `"global"` restores single-sample behaviour.
- Only ever present on **hop-0 blocks**. Traversed symbols were never scored against the query, so there is nothing to band.
- Suppressed entirely wherever there is no null: keyword-only search, nothing embedded yet, or a hit that only matched via BM25 (no cosine).

Two estimators:

- **`sample-tail`** (default): percentile rank against the fixed sample. Cheap, always available, resolution ceiling ~0.2pp at 512 samples.
- **`local-fdr`**: Efron's two-groups model. Under the null, p-values are uniform, so `fdr(p) = pi0 / f(p)` where `f` is the marginal density of the in-scope corpus's p-values against the *same* null, and the reported score is `1 - fdr`. `pi0` comes from Storey's estimator. It self-reports instability (`pi0` below 0.5, or too thin a corpus) and the caller falls back to `sample-tail` **per hit**. The corpus scan is capped at `fullScanLimit` (50 000) and, under per-repo nulls, is itself per-repo — mixing one repo's corpus with another's null would misestimate the density and with it the posterior.

**What it is not:** a hub symbol (base class, shared util) can band `high` while being the wrong hit; a correct hit in a small or narrowly-worded repo can band `low`. Never skip verification because of a band.

**How far it has been validated.** Phase 6 of the retrieval-signal plan asked whether the band could be replaced by a calibrated percentage. The answer was no, and the measurement is worth knowing before you rely on the band at all:

- On the bench corpora (`click`, `gin`), the ordering is real: AUC 0.715 over 51 labeled points, with an out-of-fold isotonic recalibration beating the base-rate floor (held-out Brier 0.230 vs 0.250, ECE 0.068). But 51 points is far too few to fit a calibrator on — the gate wants ≥200.
- On two ~78k-chunk private repos, the ordering is **absent**: AUC 0.500 and 0.432. Swapping the statistic (corpus percentile over a 20k subsample, z-score, raw pooled cosine) moved nothing outside chance, so this is not a resolution ceiling. Retrieval has already spent the cosine's discriminating power *selecting* the candidates; among the survivors, the embedding carries almost no per-candidate relevance information.
- A calibrator fitted on the bench corpora **transfers negatively** to both (skill −0.025 and −0.131) — worse than saying nothing. Notably its ECE looks respectable while skill is negative, because the map collapses to a near-constant sitting close to one corpus's base rate. That is why the decision procedure checks discrimination *before* calibration error.

What survives is the **query-level** use: max distinctiveness over a bundle's seeds still separates answerable from no-answer queries at a 0.995 threshold, unchanged under per-repo nulls. "Does anything here stand out" holds; "how much does *this candidate* stand out" does not. Per-candidate display decisions should assume the band is uninformative on large stores until labels from one show otherwise. Full write-up and reproduction in [bench/README.md](../../bench/README.md); the scoring functions live in `bench/lib/calibration.mjs`.

### Cross-repo relatedness (per pair)

For every pair of matched seeds **from different repos**, how far their chunk-to-chunk embedding similarity sits above what that similarity looks like by chance, measured in standard deviations (`zScore`).

Deliberately **not** `percentileRank`: both blocks already matched the same query, so both clear every random-chunk baseline and the percentile pins at 1.0 for real counterparts and coincidences alike. The z-score keeps resolving out in that tail, and because its scale comes from the sample itself it needs no retuning per embedding model.

Each side is scored against the **other** repo's null sample and the pair takes the weaker of the two, so one repo's dense neighbourhood cannot inflate a pair on its own. No query vector is involved, so this works in keyword mode too, provided the chunks themselves are embedded.

Thresholds are measured. Across a labeled sweep (genuine counterpart queries — the same feature per platform — versus deliberately mismatched repo pairings), `z ≥ 5` admitted 9/27 genuine pairs and **0/18** mismatched; `z ≥ 4` admitted 15/27 genuine against 2/18. So **5 = `high`**, **4 = `medium`**, and below that pairs are dominated by shared vocabulary rather than a real relationship. At most 6 pairs are surfaced.

Relatedness is computed over the top **20** matched candidates regardless of the display `limit`. Pairs only form between matched symbols, so at `limit 5` a genuine counterpart was invisible whenever one of its halves ranked 6th. Widening costs nothing in retrieval — the RRF pipeline already fuses `search.candidates` before cutting — only the extra vectors relatedness itself fetches, and repo sample vectors are read once per repo rather than once per (hit, repo). A pair may therefore name a symbol that is **not** among the rendered blocks; consumers resolve those by anchor, which every pair carries for exactly this reason.

---

## Optional telemetry

Off by default (`search.telemetry.enabled`, env `CODESEEKR_TELEMETRY`). When on, searches append a JSONL record to `<dataDir>/telemetry.jsonl` with the displayed ranking and each row's internal signals, and `inspect` calls append the handles they named — an implicit relevance proxy ("which results did the caller actually go read").

Because top-ranked results are disproportionately distinctive, "examined more" and "more distinctive" would otherwise be confounded. So each adjacent pair is independently swapped with probability `interleaveProb` (0.1) before display, and the swap list is logged. `derivePropensityWeightedPoints` joins inspects back to searches and inverse-propensity-weights each row by whether its slot came from a swap, producing calibration points for `bench/lib/calibration.mjs`.

It is entirely local, never leaves the machine, and `codeseekr purge --telemetry` deletes the log.

---

## Result shape

Each retrieval hit carries `repoName`, `relPath`, `startLine`/`endLine`, `symbol`, `kind`, `score`, `content`, the `denseRank`/`bm25Rank` it held in each retriever, plus `cosine`/`bm25Score` and `distinctiveness`.

After assembly each block additionally carries `hop`, `reachedBy` (distinct seeds converging on it), `via`, `role`, `band`, and — in preview — `handle`, `evidence` and `preview`. The bundle carries `contract`, `outline`, `depth`, `seeds`, `files[]`, optional `related[]`, and `degraded`/`hint`.

See the [CLI Reference](../usage/cli-reference.md) and [Scripting & Agents](../usage/scripting-and-agents.md) for the rendered form.
