# codeseekr engine bench

Deterministic retrieval + speed benchmark for the **engine** — distinct from
`eval/`, which measures agent *behavior*. This measures ranking quality
(recall@k, MRR), structural correctness (symbols/callers goldens), and index
timing, against a small set of pinned public repos.

```
bench/
  run.mjs            runner (library API, not CLI)
  lib/metrics.mjs    recall@k / MRR / precision / abstention / compare-logic (pure, unit-tested)
  lib/repos.mjs      blobless clone + pinned-SHA checkout
  repos.json         the pinned repo catalog (by SHA)
  queries/<repo>.json  ~15 hand-authored queries per repo
  queries/no-answer.json  queries the pinned repos genuinely do not answer
  golden/<repo>.json   deterministic symbols/callers assertions
  labels/<repo>.json   candidate-level relevance judgments (sampled queries)
  baseline.json      committed metrics baseline (sections: full / structural)
  results/           gitignored per-run JSON
```

## Running

```bash
npm run bench        # full: index+embed, hybrid retrieval, timing (Apple Silicon)
npm run bench:ci     # --no-embed: phase-1 only, BM25 retrieval, goldens (any OS)
node bench/run.mjs --update-baseline   # rewrite the matching baseline section
node bench/run.mjs --cli-smoke         # + one real CLI query for wiring realism
```

Full mode needs MLX (Apple Silicon) and downloads the model on first run. The
committed `baseline.json` is the shared artifact; the full section is authored
locally, the `structural` section is CI-reproducible.

The regression gate (exit 1) fires when overall recall@k or MRR drops more than
0.05 absolute, any structural golden regresses pass→fail, or phase-1 time
regresses more than 30% (wide on purpose — laptops are noisy). `full` and
`structural` numbers are never compared against each other.

## Authoring ground truth

`queries/<repo>.json` — array of:

```jsonc
{
  "id": "click-01",
  "category": "semantic",           // semantic | exact | structural-adjacent
  "query": "how are options parsed",
  "expected": ["src/click/parser.py", "src/click/core.py:Option"], // path or path:leafSymbol; any one match counts
  "k": 5,
  "rationale": "why these are correct — makes re-verification against the pin fast"
}
```

`expected` entries are `relPath` or `relPath:leafSymbol` (leaf = last dotted
segment). Ground truth is hand-authored against the pinned SHA; `rationale`
documents the verification so pins never silently rot.

`golden/<repo>.json` — deterministic structural assertions:

```jsonc
{
  "symbols": [{ "id": "...", "name": "Engine", "expectPathContains": "gin.go", "rationale": "..." }],
  "callers": [{ "id": "...", "callee": "Next", "minCallers": 1, "rationale": "..." }]
}
```

Goldens run only once the `symbols`/`callers` library API exists (proposition
1); before then the runner skips them cleanly.

## Candidate-level labels

`expected` is one bit per query: did the right file show up at all. It says
nothing about how much of the rest of the bundle was worth reading, and it
cannot be joined against a per-result signal like `distinctiveness`, because it
has no opinion about the results it does not name. `labels/<repo>.json` closes
that gap — for a sampled subset of queries, **every** symbol the search
surfaced carries an explicit judgment:

```jsonc
{
  "repo": "click",
  "pin": "b2e30a17…",              // the SHA the judgments were authored against
  "queries": [{
    "id": "click-01",              // must be a query in queries/click.json
    "query": "how are command line options parsed from argv",
    "candidates": [
      { "at": "src/click/parser.py#_OptionParser.parse_args", "label": "relevant",   "rationale": "…" },
      { "at": "src/click/core.py#Argument",                   "label": "irrelevant", "rationale": "…" }
    ]
  }]
}
```

**Locator grammar is deliberately not `expected`'s.** `expected` is loose (any
one of these; leaf symbol optional). A judgment names exactly one symbol —
`NoSuchOption.format_message` and `NoSuchCommand.format_message` are different
candidates with different labels — so a locator is `relPath#symbolPath` against
the **full dotted symbol path**, with a bare `relPath` reserved for a
symbol-less gap block.

**Sample** (12 of 36 queries, ~130 candidates). Selection rule, stated so it is
not cherry-picking: *the first two query ids in each (repo, category) stratum* —
click-01/02/09/10/13/14 and gin-01/02/09/10/13/14. That is balanced across both
repos and all three categories, and it is reproducible from the ids alone.

**Labeling convention.** A candidate is `relevant` when a competent engineer
answering the query would cite that symbol. Two rules do most of the work, and
both follow the convention `expected` already sets per category:

- For `exact` queries the definition is the answer, so call sites, raise sites
  and callee helpers are `irrelevant` even when they are in the same file.
- Members of an answer class (`NoSuchOption.format_message`) are `relevant`;
  tests are not, because they exercise the behavior without explaining it.

**Metrics.** `judgedPrecisionAtK` scores only the judged results — an unlabeled
candidate is excluded from the denominator rather than counted as a miss, so
the number describes retrieval and not the labeling budget. `coverage` is the
drift alarm: it should sit near 1 against the pin, and a fall means search now
returns candidates nobody has judged. `bandAgreement` is the join phase 6 needs:
per distinctiveness band, what share of judged results were relevant. It is a
report, never a gate — `distinctiveness` is not a probability of relevance.

## No-answer queries and abstention

`queries/no-answer.json` holds queries the pinned repos genuinely do not answer
(no websocket handshake in click; no bcrypt in gin), each with a `repo`, an
empty `expected`, and a `rationale` recording the grep that verified the
absence at the pin. Several are deliberate mirrors across the two repos —
"shell tab completion" is `click-08`'s target and a gin no-answer — so the set
catches a system answering from vocabulary rather than from the indexed repo.

They exist because a suppression threshold cannot be validated in the direction
that matters without them. Returning "nothing is relevant" is only safe once
you know how often it would be said about a query that *did* have an answer:

| metric | meaning |
|---|---|
| `coverage` | share of all queries the system still answers |
| `falseAbstentionRate` | answerable queries wrongly suppressed — the dangerous error |
| `trueAbstentionRate` | no-answer queries correctly suppressed |
| `falseAnswerRate` | no-answer queries answered confidently anyway |
| `precision` | of everything answered, the share that was an answerable query we got right |

`pickAbstentionThreshold` maximizes true abstention under a **hard** cap on
false abstention (default 5%) and returns `{ ok: false, reason }` when no
threshold both stays under the cap and suppresses anything. That refusal is the
documented "defer the threshold" outcome, not an error — record it, do not
relax the cap. The whole `abstention` block is pinned into `baseline.json` as a
report; `compareToBaseline` never fails on it, because no threshold has been
validated and so there is nothing to regress from.

Abstention runs in full mode only: the signal is the highest `distinctiveness`
among the bundle's retrieval seeds, and `--no-embed` has no dense arm to score
one from.

## What the first labeled run found

Numbers below are the committed `full` baseline (click 8.4.2 + gin v1.9.1,
Qwen3-Embedding-0.6B-8bit). Retrieval itself is at ceiling on this set —
recall@k 1.000, MRR 0.853 — which is exactly why the two new dimensions were
needed: `expected` has no headroom left to measure anything with.

**Most of a bundle is not worth reading.** Judged precision@k is 0.500 and
precision over the whole bundle is 0.357, over 132 labeled candidates at 97%
label coverage. The split by category is sharp and one-directional:

| category | bundle precision (mean of the 4 labeled queries) |
|---|---|
| semantic | 0.54 |
| structural-adjacent | 0.38 |
| exact | 0.15 |

An `exact` query is the worst case by a wide margin — `gin-10`
(`longestCommonPrefix`) and `gin-09` (`CustomRecoveryWithWriter`) each return
one relevant candidate out of twelve. That is the signature of graph traversal
on a query that did not need it: retrieval lands the definition at rank 1 and
then two hops of call graph pull in eleven neighbours nobody asked about. It is
not a ranking failure — recall@k and MRR are both 1.000 for those queries —
which is precisely the kind of thing `expected` alone could never have shown.

**The distinctiveness band is currently degenerate.** Of 132 judged candidates,
51 carried a band and **every one of them was `high`**; `medium` and `low` never
fired. The configured cutoff is 0.95 in percentile space, and every seed that
survives into a bundle scores above it. So today the band is a restatement of
"this is a retrieval seed" rather than a gradation, and it should not be read as
one. It does still separate something real: seeds are 51% relevant against 21%
for traversed symbols. That 51/21 split, not the band label, is the usable
signal in this data — phase 6's problem.

**A suppression threshold is derivable here, and is still too thin to ship.**
`pickAbstentionThreshold` selects **0.995**, at which false abstention is 0.000,
true abstention is 0.600, and precision under abstention rises from 0.750 to
0.882. Record it as a candidate, not a default, because:

- n is 30 answerable and 10 no-answer. At n=30 the 5% cap resolves to a single
  query, so "under the cap" means "missed at most one".
- Three runs of the identical bench put that row at (0.033, 0.700), (0.000,
  0.600) and (0.000, 0.500). The chosen threshold is stable; what it buys is
  not — true abstention swings across a 20-point range run to run.
- The null sample is 512 chunks, so percentile resolution is ~0.2pp: 0.995 sits
  about two and a half sample points below 1.0. The useful range of the signal
  is its top half-percent, which is not much room.
- Both repos are ~1.6k chunks. Nothing here says the same cutoff means anything
  on a corpus two orders of magnitude larger.

At every threshold below 0.995 the false-answer rate stays at or above 0.6 —
the system answers confidently about websocket handshakes in a CLI framework.
The separation is real but shallow, and widening the no-answer set is the
cheapest way to make the threshold trustworthy.

## Phase 6: calibration — bands stay

Phase 6 asks one question: read as a stated confidence, does `distinctiveness`
match the observed hit rate closely enough to replace the 3-way band with a
raw percentage? `bench/lib/calibration.mjs` (Brier score, expected calibration
error, reliability bins, precision-vs-coverage) and `derivePropensityWeightedPoints`
(`src/telemetry.ts`) exist to answer it from evidence, not intuition — the
latter turns a `telemetry.jsonl` log into implicit relevance points, IPS-weighted
against the `interleave()` swap so a candidate that was only inspected because
a coin flip bumped it into an early slot doesn't inflate the calibration of
high-band results. `npm run bench` runs it automatically; `--telemetry <path>`
overrides the default `<dataDir>/telemetry.jsonl`.

**The decision: bands stay.** On this run — 51 hand-labeled points (the same
hop-0 seeds `bandAgreement` reports on) plus **0 telemetry points**, since
telemetry is opt-in and has never been enabled on this machine — the answer is
no, on two independent grounds:

- **No coverage.** All 51 points land in a single reliability bin (0.9–1.0);
  9 of the 10 bins are empty. A calibration claim needs the signal's range
  represented, not one crowded corner of it — `decideBandsVsPercentage`
  refuses below 3 populated bins for exactly this reason.
- **Poor calibration even where there IS data.** Within that one bin, mean
  predicted is 0.996 but mean observed is 0.510 — the score reads as ~99.6%
  confidence and delivers 51%. Brier score is 0.484, worse than the 0.25 a
  constant 0.5 guess scores against a 50/50 split. ECE is 0.486.

Both are disqualifying independently; together they're not close. This is the
plan's risk **"Distinctiveness gets read as relevance anyway"** made
quantitative rather than argued from the p-value-vs-posterior distinction in
`src/search/calibrate.ts` alone — and it's consistent with "the distinctiveness
band is currently degenerate" above: a signal that saturates at the top of its
range for every seed that survives into a bundle has no room left to be a
percentage.

**Telemetry is wired but empty.** The IPS-weighted reader is real
infrastructure, unit-tested (`tests/telemetry.test.ts`), and will fold real
usage in automatically the next time this bench runs against a `dataDir` that
has `search.telemetry.enabled` on — no code change needed, just data. Nothing
here says telemetry evidence would flip the decision; it says there currently
isn't any to look at.

**Per the plan's phase 6 gate:** this closes **unshipped** — bands stay, and
that is the valid, documented outcome when the evidence doesn't clear the bar,
not a placeholder for a follow-up. Re-run `npm run bench --update-baseline`
after the labeled sample grows or telemetry accumulates; the `calibration`
block in `baseline.json` is pinned as a trend report, never a regression gate.

## Manual CodeGraph comparison

There is deliberately **no in-harness CodeGraph adapter**: graph queries and
ranked retrieval have different shapes, so any adapter would be an
apples-to-oranges scorer and a maintenance liability. To compare against
CodeGraph, reuse these same pinned repos and the query list by hand, following
the A/B protocol in `knowledge/tools/benchmarking.md`.
