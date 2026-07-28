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

Phase 6 asks one question: could `distinctiveness` support replacing the 3-way
band with a percentage that means what it says? `bench/lib/calibration.mjs`
(Brier score and skill against the base rate, expected calibration error,
equal-width and equal-mass reliability bins, ROC AUC, isotonic recalibration
scored out-of-fold, precision-vs-coverage) and `derivePropensityWeightedPoints`
(`src/telemetry.ts`) exist to answer it from evidence, not intuition — the
latter turns a `telemetry.jsonl` log into implicit relevance points, IPS-weighted
against the `interleave()` swap so a candidate that was only inspected because
a coin flip bumped it into an early slot doesn't inflate the calibration of
high-band results. `npm run bench` runs it automatically; `--telemetry <path>`
overrides the default `<dataDir>/telemetry.jsonl`.

### The question is whether a percentage is *derivable*, not whether the raw score already is one

This distinction decides the whole phase, so it is worth being explicit. The raw
score is a percentile rank against a random-chunk null, so anything that reaches
a bundle scores near 1.0. Judging it directly on Brier/ECE therefore measures its
**scale**, and returns a terrible number no matter how well it works. That number
is not evidence about phase 6; it is `src/search/calibrate.ts`'s own doc comment
restated as a decimal.

So the harness reports three things separately, and `decideBandsVsPercentage`
checks them in this order:

1. **Discrimination** (`rocAuc`) — does the score order relevant above
   irrelevant? Invariant to any monotone rescale, so unlike ECE it cannot be
   fooled by saturation. If this fails, no rescaling helps *and* the existing
   high/medium/low band is equally unfounded, since the band rests on the same
   ordering. That is a strictly stronger finding than "bands stay".
2. **Evidence volume** — enough labeled points, with enough of both classes, to
   fit a calibrator and still hold data out.
3. **Calibratability** — fit isotonic regression out-of-fold and score *that*
   against the base rate. This is what step 21's "held-out evidence" means.

Equal-mass (`quantileBins`) rather than equal-width bins are used for the
reliability table, because equal-width bins put a saturated score in one bucket
and report emptiness that is an artifact of the scale.

**The decision: bands stay — on sample size.** On this run, 51 hand-labeled
points (the same hop-0 seeds `bandAgreement` reports on) plus **0 telemetry
points**, since telemetry is opt-in and has never been enabled on this machine:

| | value | reading |
|---|---|---|
| base rate | 0.510 | 26 relevant / 25 not |
| base-rate Brier | 0.250 | the zero-skill floor |
| raw score Brier / ECE | 0.483 / 0.486 | expected: a percentile rank is not a probability |
| **AUC** | **0.715** | the ordering is real |
| **held-out Brier / ECE** | **0.230 / 0.068** | isotonic, out-of-fold |
| **held-out skill** | **+0.078** | beats the floor |

Equal-mass bins show where that comes from — the hit rate climbs with the score
even though every point sits in the top 3.5% of the range:

| score range | n | hit rate |
|---|---|---|
| 0.967–0.980 | 6 | 0.167 |
| 0.982–0.994 | 7 | 0.143 |
| 0.996–0.998 | 9 | 0.556 |
| 1.000 | 29 | 0.655 |

Both quality bars actually pass: held-out ECE 0.068 is under the 0.1 cap and
skill is positive. What refuses is **evidence volume** — 51 points is far too few
to trust a fitted calibrator, and the two bottom bins (n=6, n=7) are already
non-monotone, which is what noise at that sample size looks like. The gate wants
≥200 points with ≥50 per class.

So this run does **not** support the reading that the signal is useless. It
supports: the signal orders results usefully, the *number* it displays is on a
meaningless scale, and there isn't yet enough labeled data to justify replacing
that number with a calibrated percentage. The plan's risk **"Distinctiveness gets
read as relevance anyway"** is confirmed — 0.996 displayed against 0.510 observed
is exactly that failure — but it is an argument about what the raw float means,
not about whether a percentage could ever be derived.

**Telemetry is wired but empty.** The IPS-weighted reader is real
infrastructure, unit-tested (`tests/telemetry.test.ts`), and will fold real
usage in automatically the next time this bench runs against a `dataDir` that
has `search.telemetry.enabled` on — no code change needed, just data. Nothing
here says telemetry evidence would flip the decision; it says there currently
isn't any to look at.

### Cross-corpus check: the signal is dead outside the bench

The transferability worry above was measured, not left as an argument. Two large
private repos already registered in a working store (`android-mach`, ~78k chunks;
`iOS-mach`, ~77k chunks) were queried read-only with 18 conceptual questions
each — no reindex, `--no-refresh`, existing index — and their retrieval seeds
labeled for relevance. **Those labels are model-generated**, not the human
judgments in `bench/labels/`, and are kept out of the repo (proprietary paths and
source); only the aggregates below are recorded. They are weaker evidence than
the click/gin labels and are not pooled with them.

`distinctiveness` does not merely miscalibrate on these corpora. It is constant:

| corpus | n | distinct values | **AUC** | out-of-fold skill |
|---|---|---|---|---|
| click + gin (human labels) | 51 | 6 spread over 0.90–1.0 | **0.715** | +0.078 |
| android-mach (model labels) | 67 | 65 at exactly 1.0, 2 at 0.998 | **0.507** | −0.010 |
| iOS-mach (model labels) | 71 | 64 at exactly 1.0, 7 below | **0.489** | −0.043 |

AUC 0.50 is a coin flip, so on these repos the band is uniformly "high" and
carries no information whatsoever.

**This conclusion does not rest on the model-generated labels.** A predictor
that emits one value cannot rank anything, whatever the outcomes are. On
android-mach only 2 of 67 seeds fall below 1.0, so holding the observed 41/26
class balance fixed, the *only* labeling freedom left is whether those two are
relevant — and across all three possibilities AUC is 0.476, 0.507, or 0.539.
Every relabeling of that data lands within ±0.04 of chance. The labels affect
the base rate and the transfer numbers below; they cannot rescue the ordering. The underlying cosine still varies (0.54–0.79
on android, 0.56–0.75 on iOS) — the percentile-rank transform is what destroys
it. Raw cosine scores AUC 0.603 and 0.557 on the same points: better than the
transform, but at n≈70 not distinguishable from chance either, and its
equal-mass bins are non-monotone (android's hit rate runs 0.41, 0.53, 0.94,
0.56). No basis for switching to raw cosine, only for not trusting the transform.

**Why the bench does not see this — two stacked causes, both measured.**
Distinctiveness is a percentile rank against `vector_sample_ids`, a fixed random
sample of stored chunks.

1. **Heterogeneity.** The original sample was one global draw across every
   registered repo — on the real store, 242 of 512 chunks from iOS-mach and 240
   from android-mach — so a Kotlin hit was ranked mostly against unrelated Swift
   and TypeScript and beat all of it. Fixed: `ensureVectorSample` now draws a
   per-repo sample alongside the global one (repos under `Store.MIN_REPO_SAMPLE`
   fall back), and `attachDistinctiveness` ranks each hit against its own repo's
   null (`search.distinctiveness.nullScope`, default `"repo"`). On the bench
   store this de-saturated the labeled points — 29 of 51 sat at exactly 1.0
   under the global null, 12 do under per-repo — while AUC (0.708), the
   abstention pick (0.995, false-abstain 0.033), recall, and goldens all held.
2. **Resolution.** Re-running the mach evaluation *with* per-repo nulls (in
   memory, store untouched) barely moved it: AUC 0.500→0.538 on android-mach,
   0.505→0.500 on iOS-mach, still 1–2 distinct values. A top-12 dense hit in a
   ~78k-chunk repo sits in the top ~0.015% of it; a 512-point sample resolves
   1/512 ≈ 0.2%. **Every top-k hit beats the entire sample even from its own
   repo — a random-sample percentile cannot resolve the top of the distribution
   on a large corpus, which is where retrieval lives by construction.** The
   bench's small corpora (top-5 of a few thousand chunks) sit right at the
   sample's resolution edge, which is why they show spread and big stores don't.

**And with saturation fully removed, the signal still does not discriminate
there.** Swapping the statistic on the same labeled points — corpus percentile
against a 20k same-repo subsample, z-score against the null (unbounded
resolution, every point distinct), raw pooled cosine:

| estimator | android AUC | iOS AUC |
|---|---|---|
| sample-tail 512 (shipped) | 0.500 | 0.432 |
| corpus percentile 20k | 0.456 | 0.539 |
| z-score vs null 512 | 0.528 | 0.573 |
| raw cosine pooled | 0.571 | 0.573 |

At n≈40 per repo every one of those is statistically indistinguishable from
chance. So on these corpora the problem is not the estimator's resolution — it
is that **cosine similarity among a query's top dense candidates carries almost
no per-candidate relevance information.** Retrieval already spent the cosine's
discriminating power selecting the candidates; whatever separates relevant from
irrelevant among survivors, the embedding does not see it. Note what this does
NOT say: the bench's AUC 0.708 on click/gin is real, and n≈40 cannot rule out a
small effect — but nothing here licenses showing a per-candidate confidence
number on stores like these.

**And the calibrator does not transfer.** Fitting isotonic on the click+gin
points and applying it to each mach corpus:

| test corpus | test base rate | Brier | floor | ECE | **skill** |
|---|---|---|---|---|---|
| android-mach | 0.612 | 0.244 | 0.237 | 0.078 | **−0.025** |
| iOS-mach | 0.521 | 0.282 | 0.250 | 0.182 | **−0.131** |

Both negative: the transferred map is worse than telling the user nothing. Note
the ECE column looks respectable while skill is negative — the map collapses to
a near-constant 0.690 that happens to sit near android's base rate. That is
exactly why `decideBandsVsPercentage` checks AUC before ECE, and why a low ECE
is never on its own evidence of anything. `transferEvaluation` in
`bench/lib/calibration.mjs` reproduces this shape.

**So bands stay for a stronger reason than sample size.** On the corpora that
look like real usage, the ordering the band rests on is absent — and that
survives fixing the null (done, kept: it is strictly more correct and preserves
everything the bench validated) and survives removing the resolution ceiling
entirely (measured above). Growing the labeled set fixes none of it. What the
evidence leaves standing is the signal's **query-level** use: max
distinctiveness over a bundle's seeds still separates answerable from no-answer
queries at the picked 0.995 threshold, unchanged under per-repo nulls. "Does
anything here stand out" survives; "how much does *this candidate* stand out"
does not, and per-candidate display decisions should assume the band is
uninformative on large stores until labels from one demonstrate otherwise.

**Per the plan's phase 6 gate:** this closes **unshipped** — bands stay, and
that is the valid, documented outcome when the evidence doesn't clear the bar,
not a placeholder for a follow-up. Re-run `npm run bench --update-baseline`
after the labeled sample grows or telemetry accumulates; the `calibration`
block in `baseline.json` is pinned as a trend report, never a regression gate.
The one number to watch there is **AUC**, not ECE: it is the part that says
whether the ordering behind the band is holding up.

**Reproducing the cross-corpus check.** It is deliberately not wired into
`npm run bench`, which only knows about the pinned clones in `bench/repos.json`;
these repos are private, unpinned, and cannot be a committed fixture. To redo it
against any registered repo, collect seeds with
`codeseekr search "<question>" --repo <name> --no-refresh --debug` (`--debug`
carries the raw `distinctiveness` and `cosine` per seed, and `--no-refresh` keeps
it read-only), label the seeds, and feed the pairs to `transferEvaluation`.

## Manual CodeGraph comparison

There is deliberately **no in-harness CodeGraph adapter**: graph queries and
ranked retrieval have different shapes, so any adapter would be an
apples-to-oranges scorer and a maintenance liability. To compare against
CodeGraph, reuse these same pinned repos and the query list by hand, following
the A/B protocol in `knowledge/tools/benchmarking.md`.
