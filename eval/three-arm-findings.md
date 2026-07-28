# Three-arm surface comparison: graph default vs preview+inspect vs preview only

Phase 4, step 15. **Outcome: preview+inspect passes the gate on tokens and
quality, so it stays available and gets documented as a deliberate choice — the
default does not change. Preview-only loses on quality and is not a surface to
recommend.** The detail below is the evidence, including the parts that do not
support that conclusion.

## What was compared

| arm | surface |
|---|---|
| `graph` | `codeseekr search <q>` — the current default: assembled subgraph, source on the top few, call-graph refs everywhere |
| `preview-inspect` | `codeseekr search <q> --preview`, then one batched `codeseekr inspect <handles…>` |
| `preview-only` | `codeseekr search <q> --preview`, no follow-up |

**No arm was allowed to `Read` a file.** Every arm answers from what codeseekr
returned and nothing else, so the comparison is between the three surfaces
rather than between three different amounts of falling back to the filesystem.
That is stricter than a real agent's contract (the outline contract explicitly
tells you to Read an anchor), and it is deliberately hardest on `preview-only`.

## Target repos, and why not the ones in `tasks.json`

`tasks.json`'s original three tasks name `iOS-mach` / `android-mach`. Those are
present in this environment, and were still not used:

- they are proprietary, so nobody else can reproduce or review a number derived
  from them;
- their registered index points at live working checkouts, which move under the
  measurement.

Indexing this repo itself was rejected for the second reason — phase 5 was
being implemented in the main checkout concurrently.

So the arms run against **bench/repos.json's SHA-pinned public checkouts**
(click 8.4.2, gin v1.9.1), indexed into a dedicated data dir. Same three task
shapes, written fresh against those repos and committed as `tasks.json`'s
`pinned` set. This has a side benefit the proprietary tasks never had: the
candidate labels in `bench/labels/` cover the same corpus, so a cost number here
can be read next to a precision number there.

## Protocol, and where it was cut short

- **One trial per (task, arm), not three.** The documented protocol is three.
  The justification for cutting it: the token figure is a byte count of real CLI
  output, so it is *deterministic* given a command sequence — repeating it
  measures nothing. What repetition would buy is latency variance, and see below
  for why that did not survive anyway.
- **The search queries are identical across arms within a task.** Only the
  surface flag differs. This removes agent-decision variance from the token
  comparison, which is the number under test; it also means the arms never got
  to form genuinely different plans, so this measures the surfaces and not the
  strategies they might enable.
- **Tokens** = `ceil((len(command) + len(stdout)) / 4)`, per call, summed. Raw
  bytes of what the tool returned, so preview is charged in full for the handles
  it prints. That was the point: a preview that is cheap only because its
  handles are free, or because its follow-up is billed elsewhere, has not saved
  anything.
- **Model warm.** The first call against a cold index pays ~47s of model load.
  All measurements are on a warm embed daemon. On macOS the daemon needs a short
  data-dir path (see `eval/arms.mjs`); under this worktree the default path
  exceeds the 104-byte unix-socket cap, the daemon silently fails to listen, and
  every call pays the cold load.

Recorded with `eval/arms.mjs`; transcripts in `eval/runs/<task>.<arm>.md`;
scored with `eval/score.mjs`.

## Numbers

| task | arm | tokens | vs default | duration | calls | quality |
|---|---|---:|---:|---:|---:|---|
| exact-symbol | graph | 2748 | 1.00 | 829 ms | 1 | pass |
| exact-symbol | preview-inspect | **1137** | **0.41** | 875 ms | 2 | pass |
| exact-symbol | preview-only | 1013 | 0.37 | 793 ms | 1 | partial |
| binding-validation | graph | 5138 | 1.00 | 4557 ms | 3 | pass |
| binding-validation | preview-inspect | **3755** | **0.73** | 3772 ms | 4 | pass |
| binding-validation | preview-only | 2960 | 0.58 | 3700 ms | 3 | partial |
| error-handling | graph | 4569 | 1.00 | 2733 ms | 2 | pass |
| error-handling | preview-inspect | **4078** | **0.89** | 3775 ms | 3 | pass |
| error-handling | preview-only | 2392 | 0.52 | 4005 ms | 2 | **fail** |
| **all three** | graph | 12455 | 1.00 | 8119 ms | 6 | 3/3 pass |
| **all three** | preview-inspect | **8970** | **0.72** | 8422 ms | 9 | 3/3 pass |
| **all three** | preview-only | 6365 | 0.51 | 8498 ms | 6 | 0/3 pass |

Discipline counters were flat across all nine runs: `pctChained` 0%, `reverify`
0, `pctFull` 0%, `readinessDetours` 0. `maxSerialRun` is 1/3/2 by task and
identical across arms — it is a property of how many facets the task has, not of
the surface.

## The gate

Phase 4's stated gate for promoting preview: *success no worse, tokens at or
below default × 0.95, `pctChained` no worse.*

| criterion | preview-inspect | preview-only |
|---|---|---|
| success no worse than default | ✅ 3/3 pass, same as default | ❌ 0/3 pass |
| tokens ≤ default × 0.95 | ✅ 0.41 / 0.73 / 0.89 | ✅ 0.37 / 0.58 / 0.52 |
| `pctChained` no worse | ✅ 0% vs 0% | ✅ 0% vs 0% |

**preview+inspect passes. preview-only fails on quality.**

Per the plan, a pass means *keep both and document when to reach for each,
still without changing the default*. It does not mean make preview the default,
and nothing here argues for that — see the caveats.

## What does not support the conclusion

**Latency is not resolvable at n=1, and preview+inspect looks worse on it.**
It was slower on 2 of 3 tasks (+5.6%, +38.1%) and faster on one (−17.2%). But
`preview-only`'s error-handling run issued the *same two commands* as
`preview-inspect`'s first two and took 3521 ms vs 4005 ms — a 14% swing on an
identical workload. The sign of the latency difference is inside the noise. What
is structurally true and not noise: preview+inspect adds a round trip, and a
round trip is not free.

**The saving shrinks as the task needs more of the bundle: 0.41 → 0.73 → 0.89
across one, three, and four facets.** Preview's saving is per-candidate you
*don't* inspect, and inspect claws it back in proportion to how many you do.
Extrapolating the trend, a task that needs most of what the bundle surfaced
would land at or above 1.00 — preview+inspect would lose. The 0.72 aggregate is
therefore a fact about these three tasks' selectivity, not a general ratio, and
the honest generalization is narrower than the aggregate looks:

> Preview+inspect wins when you expect to discard most of what comes back. It
> converges on the default's cost, and then loses, as that fraction rises.

This lines up with the candidate labels from step 13: bundle precision is 0.357,
so ~64% of what a default search surfaces is not worth reading — which is
exactly the headroom preview is exploiting, and exactly why the win is largest
on `exact-symbol`, whose labeled precision is 1 relevant candidate out of 12.

**preview-only is a triage surface, not an answering surface.** It is the
cheapest arm by a wide margin and it never once established a mechanism. On
`error-handling` it located all four facets and could substantiate none of them:
it could not show that `ClickException` subclasses `Exception`, that
`exit_code` defaults to 1, or that `c.Errors` is where errors accumulate. The
preview line for a symbol is its signature or its first two source lines, and
for a documented Go func or a Python class those two lines are the doc comment.
Answering from that is precisely what codeseekr's own output contract forbids
("do NOT describe what a symbol does from its name and anchor alone"). It is
useful for *choosing* what to inspect. It is not useful for answering.

**n=1, one agent, one corpus, three tasks.** Two of the three tasks are on a
single repo of ~1.6k chunks. Nothing here has been shown to hold on a large
proprietary monorepo, which is where the original regression this harness exists
for actually happened.

## Defect found while measuring (phase 3, not fixed here)

Handles minted by `--preview` come back **`changed` on a completely unmodified
repo** whenever a symbol has a leading doc comment: 3 of 7 handles on
`error-handling`, 1 of 4 on `binding-validation`, and `gin-10`'s
`validateStruct` in the bench.

Cause: a preview block's `startLine` is the chunk start, which includes the
leading comment, so the handle is minted at (say) line 77. `resolveHandle`'s
first tier finds the symbol, but then hashes at *the resolved symbol's*
`startLine` (78), which is a different chunk boundary, so the hash comparison
misses and the tier falls through to `changed`.

Impact is fidelity, not data loss: the correct block still comes back, with
correct source. But `changed` is supposed to mean "someone edited this", and an
agent that trusts the status will re-verify for no reason — reintroducing the
exact loop this harness exists to catch. Worth fixing before preview is
recommended anywhere.

## Reproducing

```bash
# index the pinned bench repos somewhere with a SHORT path (macOS socket cap)
CODESEEKR_DATA_DIR=~/.codeseekr-eval node dist/cli.js index bench/.cache/repos/click -n click
CODESEEKR_DATA_DIR=~/.codeseekr-eval node dist/cli.js index bench/.cache/repos/gin   -n gin

# record one call at a time; read the output, decide the next call yourself
CODESEEKR_EVAL_DATA_DIR=~/.codeseekr-eval \
  node eval/arms.mjs --task exact-symbol --arm graph -- search "what does longestCommonPrefix do" -r gin

# turn the recorded calls into a scoreable transcript
node eval/arms.mjs --task exact-symbol --arm graph --emit > eval/runs/exact-symbol.graph.md
node eval/score.mjs --baseline eval/runs/exact-symbol.graph.md \
                    --candidate eval/runs/exact-symbol.preview-inspect.md --margin 0.05
```
