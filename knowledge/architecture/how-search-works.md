# How search works (the plain-English version)

This page explains what happens between typing a question and getting an answer, with no jargon assumed. [Retrieval](retrieval.md) is the same story with the exact formulas and constants; read this one first.

The one-sentence version:

> Codeseekr finds a few pieces of code that *look like* your question, then follows the call graph outward from them, and the code that the most paths run through is what it shows you.

That second half is the important part, and it is what makes codeseekr different from a normal search box. A search engine ranks documents. Codeseekr **assembles a neighbourhood**.

---

## Before you ever search: what the index holds

You can't search a repo directly, so indexing turns it into three things.

**1. Chunks.** Each file is cut along real code boundaries — one function, one class, one method per piece — using tree-sitter (a real parser, not a regex). A chunk is roughly "one thing a person would point at."

**2. A map of who calls whom.** While parsing, codeseekr also writes down every definition (`symbols`) and every call site (`call_edges`): *"line 88 of `auth.ts`, inside `AuthService.login`, calls something named `verifyJwt`."* This is the call graph, and it costs almost nothing to build because the file was already parsed.

**3. Two ways to look chunks up.**
- A **vector index**: each chunk is run through a small AI model that turns it into a list of ~1000 numbers describing what the code *means*. Similar meanings get similar numbers.
- A **keyword index** (BM25): the classic word-counting search, good at exact names and literals.

Steps 1 and 2 are fast and need no model ("phase 1"). Step 3's vectors come later ("phase 2"). Search works after phase 1, just keyword-only, and says so.

---

## Stage 1: find a few starting points ("seeds")

Your question goes through **both** lookups at the same time.

| | Vector search | Keyword search |
| --- | --- | --- |
| Matches on | meaning | exact spelling |
| Nails | *"where do we validate JWTs?"* → finds `verifyToken()` with no "JWT" anywhere in it | *"`RETRY_MAX_ATTEMPTS`"* → finds the constant itself |
| Fails at | an exact literal you typed verbatim | anything phrased differently from the code |

Each side produces its own ranked list of 50 candidates. Now they have to be combined — and here is the first thing people get wrong: **you cannot add the two scores together.** A cosine similarity of `0.83` and a BM25 score of `-7.2` are different units, like adding a temperature to a shoe size.

So codeseekr throws the scores away and keeps only the **positions**. This is called **Reciprocal Rank Fusion (RRF)**:

```
each chunk's score = sum over both lists of:   1 / (60 + its position in that list)
```

A chunk sitting at position 1 in the keyword list contributes `1/61`. At position 20, `1/80`. The gap between "first" and "twentieth" stays small on purpose — being *somewhere near the top of both lists* beats being first in one and absent from the other. That is the whole trick: it's a vote, not an average.

Then a few common-sense adjustments to the fused score:

- **Docs ×0.55, tests ×0.4.** When you ask "how is rate limiting done", you want the implementation, not the markdown file describing it or the test exercising it. (They still show up — they're just not allowed to win.)
- **Header/import fragments ×0.8.** These "gap chunks" are context, rarely the answer.
- **A bare identifier query gets ×4 on the definition.** If you search exactly `CliRunner` and nothing else, you almost certainly want *where `CliRunner` is defined*, not the forty places it's used.
- **Per-file cap.** One file may contribute at most 2 header-ish chunks and 4 symbol chunks, so a single 3000-line file can't fill the entire result.

**If you search several repos at once**, each repo gets its own fusion pass and the final picks are dealt out round-robin. Without this, the biggest repo wins every slot — this was a real bug, caught when an `android + iOS` search returned only Android results and the agent had to run a second search for iOS.

What survives is 5 **seeds**. And here is the key design decision: *the seeds do not have to be right.* They only have to land in the right neighbourhood.

---

## Stage 2: walk outward from the seeds

Each seed is a chunk, so first it's snapped to the smallest symbol that fully contains it — a chunk in the middle of a method becomes the whole method.

Then codeseekr walks the call graph out from each seed, **2 hops in both directions**:

```mermaid
flowchart LR
    subgraph up2["hop 2 · callers of callers"]
        LP["LoginPresenter.submit"]
        BF["BiometricFlow.unlock"]
    end
    subgraph up1["hop 1 · callers"]
        AS["AuthService.login<br/>reached by 2 seeds"]
    end
    subgraph h0["hop 0 · seeds (what matched)"]
        VJ(["verifyJwt"])
        TS(["TokenStore.read"])
    end
    subgraph down1["hop 1 · callees"]
        CN["Clock.now"]
    end

    LP --> AS
    BF --> AS
    AS --> VJ
    AS --> TS
    VJ --> CN

    classDef converge stroke-width:3px
    class AS converge
```

Arrows point the way calls actually run (caller to callee); the *walk* goes both ways out from the rounded seed nodes. Note `AuthService.login`: neither retriever ranked it, but it sits on the path from **two** separate seeds, so it ends up scoring above either of them.

Every symbol the walk reaches gets a score, and the rule is:

> **Scores add up.** A symbol that three different seeds all route through beats a symbol that one strong seed points at.

That's the *convergence* signal, and it is the thing ranking alone kept missing. If your question touches an area, several independent seeds tend to funnel through the one function that actually does the work — even when that function is named nothing like your question and neither search arm ranked it at all.

Two guardrails make this trustworthy rather than mushy:

**Scores are split, not copied.** When a symbol passes its score outward, it *divides* it among its neighbours (times a 0.55 decay per hop) instead of handing each one a full copy. Without the split, a symbol with sixteen edges would inject sixteen times its own weight into the graph, and hub symbols would win on popularity alone. When this was missing, three `__init__` methods outranked every actual match. It's the same out-degree normalization PageRank uses.

**A guessed edge is never followed.** If a call site says `parse(...)` and the repo has six things named `parse`, codeseekr will not pick one. It resolves same-file first, then same-module, then repo-unique — and if it's still ambiguous, the callee is marked `(external)` and the walk stops there. A confidently wrong edge is worse than a missing one, because the entire value here is that you can trust the shape you're shown.

The walk stops at 12 symbols total (scaled up if you ask for more depth), sorted by score.

Finally, each symbol is labelled by *which side of the match it sits on*: **caller** (it transitively calls something that matched), **callee** (something that matched calls it), or **mixed**. That's read off the actual edges walked, not guessed.

---

## Stage 3: decide how much to show you

Same subgraph, three levels of detail. Getting this wrong is a correctness bug for an AI agent — telling it "here is the source" when it only got a line number leads to confidently invented explanations — so **every result declares in-band exactly what it contains**, and every block declares it again individually.

| Level | You get | Use when |
| --- | --- | --- |
| **preview** (CLI default) | one line per match: location, confidence band, which arm found it, the signature, and a **handle** | scanning many candidates before committing to reading any |
| **subgraph** (MCP default) | the assembled graph; the top 3 symbols carry real source, the rest are `[outline]` anchors | "how does X work" — the normal answer |
| **`--full`** | verbatim source on every symbol, caps lifted | you already know the area and want all of it at once |

A **handle** looks like `api#src/auth.ts@42:AuthService.verifyJwt:a1b2c3d4`. It isn't a row id in some server-side result set — there is no session, and the index rewrites itself on every search. It's a self-describing pointer that can relocate itself: exact spot first, then "same file, same symbol name" if the line moved, then "anywhere in the repo" if the file moved. The trailing content hash then tells you which happened — `exact`, `moved`, `changed`, or `gone`. Hand a batch of them to `inspect` and you get those specific blocks in full, in one round trip, instead of having paid for everyone's call graph up front.

Source is always read **fresh from disk**, never served from the index — so a block is genuinely current, not a snapshot. Bodies cap at 80 lines with an exact `Read <file> offset=<line>` hint to continue.

---

## The two confidence numbers, and what they are not

### Distinctiveness (per match)

Every match can carry a band: **high / medium / low**.

Here's the idea. Codeseekr keeps a random sample of 512 chunks from the repo. Given your query, it measures how similar the query is to each of those 512 random chunks — that's the "what does a *meaningless* match look like" baseline. Then it asks: where does this actual hit fall against that baseline? Above all 512 → `high` (top 5%). Above 70% of them → `medium`. Otherwise `low`.

**This is not a probability that the result answers your question**, and on a big codebase it may not tell you much at all. It only means "this stands out from a random chunk." A shared base class can band `high` and be completely the wrong hit.

That isn't hedging — it was measured. On two ~78k-chunk private repos, the band's ability to order relevant results above irrelevant ones came out at **AUC ≈ 0.5, i.e. chance**, and swapping in sharper statistics didn't help. The reason turns out to be structural: retrieval already spent the cosine's discriminating power *selecting* these candidates, so whatever separates the survivors, the embedding can no longer see it. What does survive is the **query-level** reading — if nothing in a whole result bands high, the index probably doesn't contain an answer. "Does anything here stand out" holds up; "how much does *this one* stand out" does not. Never skip verifying a result because of its band. Full evidence in [bench/README.md](../../bench/README.md).

(There's an optional sharper estimator, `local-fdr`, that scans the whole in-scope corpus instead of a 512-chunk sample. It resolves further into the tail, costs a full scan, and automatically falls back to the simple version when its own estimate is shaky — but per the above, it does not rescue per-candidate discrimination.)

### Cross-repo relatedness (per pair)

When your search spans several repos, codeseekr checks the top 20 matches pairwise: do two matches *from different repos* have unusually close embeddings? If so, they're likely counterparts — the same feature on iOS and Android, a client and its server, two implementations of one contract.

This one deliberately uses a different statistic (standard deviations above the baseline, not a percentile) for a specific reason: both chunks already matched the same query, so both blow past every random chunk and a percentile pins at 1.0 for real counterparts and coincidences alike. Standard deviations keep resolving out in that tail.

The thresholds are measured, not guessed. On a labeled sweep of genuine counterparts versus deliberately mismatched repo pairs: **z ≥ 5** admitted 9/27 genuine and **0/18** false; **z ≥ 4** admitted 15/27 genuine against 2/18 false. So 5 is the confident band, 4 the hedged one, below that it's just shared vocabulary ("transfer" appearing in an icon name next to a transfer screen). It's a lead to verify, not a conclusion.

---

## Why not just a ranked list?

Because ranking put the multi-hop work on you. The old loop was: search, read an outline, spot a promising name, spend another search on that name, repeat. Ranking had to be right on the very first try, and on a large repo it wasn't.

The walk moves that loop in-process. Retrieval now only has to land nearby, and the graph does the rest — which is why "how does PIN blocking work" outperforms a pile of guessed identifiers. Keyword-stuffing a query makes the seeds *worse*, and the machinery you were trying to name comes back on its own anyway.

To widen an answer, raise `--depth` (2 → 3 for blast-radius questions), not the word count.

---

## The knobs, and their defaults

| Setting | Default | What it does |
| --- | --- | --- |
| `search.candidates` | 50 | candidates pulled from each retriever before fusion |
| `search.rrfK` | 60 | RRF damping — higher flattens the advantage of rank 1 |
| `search.docPenalty` | 0.55 | score multiplier for `.md`/`.txt`/… |
| `search.testPenalty` | 0.4 | score multiplier for test/spec files |
| `search.maxPerFile` | 2 | gap chunks per file (symbol chunks get 2×) |
| `search.maxBlockLines` | 80 | body line cap before a continuation hint |
| `search.traversal.depth` | 2 | hops walked out from each seed |
| `search.traversal.fanout` | 8 | edges followed per symbol per direction |
| `search.traversal.decay` | 0.55 | score kept per hop, before the out-degree split |
| `search.traversal.budget` | 12 | symbols in the assembled subgraph |
| `search.traversal.bodies` | 3 | how many top symbols carry source |
| `search.distinctiveness.sampleSize` | 512 | chunks in the background baseline |
| `search.distinctiveness.thresholds` | `0.95` / `0.7` | high / medium band cutoffs |

Full descriptions in [Configuration](../usage/configuration.md); the precise mechanics in [Retrieval](retrieval.md).
