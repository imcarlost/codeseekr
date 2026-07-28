/**
 * Retrieval metrics and the regression-gate comparison logic for the speed
 * bench. Kept pure and dependency-free so tests/bench-metrics.test.ts can unit
 * them without any network, model, or store.
 *
 * An `expected` entry is either a repo-relative path ("src/click/core.py") or a
 * path:leafSymbol pair ("src/click/core.py:invoke"). A result "matches" an
 * expected entry when the result's relPath equals the path AND, when a symbol
 * is specified, the result's symbol's leaf segment equals it. Any one expected
 * match in the top-k counts as a hit.
 */

/** Parse an expected entry into { path, symbol? }. */
export function parseExpected(entry) {
  const idx = entry.lastIndexOf(":");
  // A ":" that's part of a Windows-style drive or a line range would be
  // unusual for repo-relative paths; treat the last ":" as the symbol sep only
  // when what follows looks like an identifier.
  if (idx > 0) {
    const tail = entry.slice(idx + 1);
    if (/^[A-Za-z_$][\w$]*$/.test(tail)) {
      return { path: entry.slice(0, idx), symbol: tail };
    }
  }
  return { path: entry };
}

/** Leaf segment of a dotted symbol path ("A.b.c" -> "c"); undefined stays undefined. */
export function leafSymbol(symbol) {
  if (!symbol) return undefined;
  const parts = symbol.split(".");
  return parts[parts.length - 1];
}

/** True if a single result satisfies a single expected entry. */
export function resultMatches(result, expected) {
  const { path, symbol } = parseExpected(expected);
  if (result.relPath !== path) return false;
  if (!symbol) return true;
  return leafSymbol(result.symbol) === symbol;
}

/**
 * Rank (1-based) of the first result matching ANY expected entry, or 0 if none
 * of the top results match. `results` is an ordered array of {relPath, symbol}.
 */
export function firstMatchRank(results, expected) {
  for (let i = 0; i < results.length; i++) {
    if (expected.some((e) => resultMatches(results[i], e))) return i + 1;
  }
  return 0;
}

/** recall@k for one query: 1 if any expected entry is in the top-k, else 0. */
export function recallAtK(results, expected, k) {
  const rank = firstMatchRank(results.slice(0, k), expected);
  return rank > 0 ? 1 : 0;
}

/** Reciprocal rank for one query: 1/rank of the first match, or 0 if none. */
export function reciprocalRank(results, expected) {
  const rank = firstMatchRank(results, expected);
  return rank > 0 ? 1 / rank : 0;
}

/** Mean over an array of per-query scores (0 for empty). */
export function mean(xs) {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Aggregate per-query outcomes into recall@k + MRR, overall and grouped by a
 * key extractor (category or repo). Each outcome is
 * { key, recall, rr } where recall is 0/1 at the query's own k.
 */
export function aggregate(outcomes) {
  const overall = { recallAtK: mean(outcomes.map((o) => o.recall)), mrr: mean(outcomes.map((o) => o.rr)), n: outcomes.length };
  const byKey = (extract) => {
    const groups = new Map();
    for (const o of outcomes) {
      const key = extract(o);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    const out = {};
    for (const [key, list] of groups) {
      out[key] = { recallAtK: mean(list.map((o) => o.recall)), mrr: mean(list.map((o) => o.rr)), n: list.length };
    }
    return out;
  };
  return {
    overall,
    byCategory: byKey((o) => o.category),
    byRepo: byKey((o) => o.repo),
  };
}

// ─── candidate-level judgments ───────────────────────────────────────────────
//
// `expected` answers "did the right file show up at all" — one bit per query.
// It cannot say how much of what came back was worth reading, and it cannot be
// joined against a per-result signal like `distinctiveness`, because it has no
// opinion about the results it doesn't name. Candidate labels close that gap:
// for a sampled subset of queries, every symbol the search surfaced carries an
// explicit relevant/irrelevant judgment (bench/labels/<repo>.json).
//
// Their locator grammar is deliberately NOT `expected`'s. `expected` is loose
// on purpose (any one of these, leaf symbol optional). A judgment has to name
// exactly one symbol — `NoSuchOption.format_message` and
// `NoSuchCommand.format_message` are different candidates with different
// labels — so a locator is `relPath#symbolPath` against the full dotted symbol
// path, with a bare `relPath` reserved for symbol-less gap blocks.

/** Parse a candidate locator into { path, symbol? }. `#` is the separator. */
export function parseLocator(at) {
  const idx = at.lastIndexOf("#");
  if (idx === -1) return { path: at };
  return { path: at.slice(0, idx), symbol: at.slice(idx + 1) };
}

/**
 * True if a result is exactly the candidate a locator names. A locator with a
 * symbol requires the result's FULL symbol path to match (not the leaf); a
 * bare-path locator matches only a result with no symbol at all, which is what
 * a gap block is.
 */
export function locatorMatches(result, at) {
  const { path, symbol } = parseLocator(at);
  if (result.relPath !== path) return false;
  if (symbol === undefined) return result.symbol === undefined || result.symbol === null;
  return result.symbol === symbol;
}

/**
 * The label a query's candidate list assigns to one result, or undefined when
 * the result was never judged. Symbol-bearing locators are tried before
 * bare-path ones so a gap-block label can never swallow a named symbol in the
 * same file.
 */
export function labelFor(result, candidates) {
  for (const c of candidates) {
    if (parseLocator(c.at).symbol !== undefined && locatorMatches(result, c.at)) return c.label;
  }
  for (const c of candidates) {
    if (parseLocator(c.at).symbol === undefined && locatorMatches(result, c.at)) return c.label;
  }
  return undefined;
}

/**
 * Precision@k over the JUDGED results only. Unjudged results are excluded from
 * the denominator rather than assumed irrelevant: the label pool is a sample,
 * and silently scoring an unlabeled candidate as a miss would report a number
 * about the labeling budget rather than about retrieval. `coverage` is the
 * honesty check — it should be ~1 against the pin the labels were authored on,
 * and a drop means the labels have drifted from what search now returns.
 *
 * `precision` is null when nothing in the top-k was judged (0/0 is not 0).
 */
export function judgedPrecisionAtK(results, candidates, k) {
  const top = results.slice(0, k);
  let judged = 0;
  let relevant = 0;
  for (const r of top) {
    const label = labelFor(r, candidates);
    if (label === undefined) continue;
    judged++;
    if (label === "relevant") relevant++;
  }
  return {
    precision: judged === 0 ? null : relevant / judged,
    judged,
    relevant,
    unjudged: top.length - judged,
    coverage: top.length === 0 ? 1 : judged / top.length,
  };
}

/**
 * Join per-result distinctiveness bands against the labels: for each band, how
 * many judged results carried it and what share of those were relevant. This is
 * the table phase 6 needs to decide whether a band means anything — the whole
 * reason candidate labels exist. It is a report, never a gate: `distinctiveness`
 * is not a probability of relevance (see src/search/calibrate.ts), so a band's
 * relevant-rate is an observation about this corpus, not a calibration claim.
 *
 * `entries` is a flat list of { band, label } over every judged result of every
 * labeled query. Results with no band (traversed symbols were never scored
 * against the query) land in `unbanded`.
 */
export function bandAgreement(entries) {
  const buckets = { high: [], medium: [], low: [], unbanded: [] };
  for (const e of entries) {
    const key = e.band && buckets[e.band] ? e.band : "unbanded";
    buckets[key].push(e);
  }
  const out = {};
  for (const [band, list] of Object.entries(buckets)) {
    const relevant = list.filter((e) => e.label === "relevant").length;
    out[band] = { n: list.length, relevant, rate: list.length === 0 ? null : relevant / list.length };
  }
  return out;
}

// ─── abstention ──────────────────────────────────────────────────────────────
//
// "Nothing here is relevant" is only a safe thing to say once you know how
// often it would be said about a query that DID have an answer. That number is
// the false-abstention rate, and it cannot be estimated from a query set where
// every query has an answer — hence the `no-answer` category in
// bench/queries/no-answer.json.
//
// An observation is one query under one suppression threshold:
//   { answerable: boolean, score: number|null, hit: 0|1 }
// `score` is the signal the rule fires on (the bench feeds the highest
// distinctiveness among the bundle's retrieval seeds); null means the bundle
// carried no scored seed at all, which always abstains. `hit` is whether an
// ANSWERED answerable query actually landed its expected target — so precision
// under abstention is measured against real retrieval success, not against the
// mere act of answering.

/** Outcomes of one suppression threshold over a set of observations. */
export function abstentionAt(observations, threshold) {
  const answers = (o) => o.score !== null && o.score !== undefined && o.score >= threshold;

  const answerable = observations.filter((o) => o.answerable);
  const noAnswer = observations.filter((o) => !o.answerable);

  const answeredAnswerable = answerable.filter(answers);
  const answeredNoAnswer = noAnswer.filter(answers);
  const answered = answeredAnswerable.length + answeredNoAnswer.length;
  const correct = answeredAnswerable.reduce((a, o) => a + (o.hit ? 1 : 0), 0);

  return {
    threshold,
    // Share of ALL queries the system still answers.
    coverage: observations.length === 0 ? 0 : answered / observations.length,
    // Answerable queries wrongly suppressed. The dangerous error.
    falseAbstentionRate: answerable.length === 0 ? 0 : 1 - answeredAnswerable.length / answerable.length,
    // No-answer queries correctly suppressed. The whole point of the rule.
    trueAbstentionRate: noAnswer.length === 0 ? 0 : 1 - answeredNoAnswer.length / noAnswer.length,
    // No-answer queries the system confidently answered anyway.
    falseAnswerRate: noAnswer.length === 0 ? 0 : answeredNoAnswer.length / noAnswer.length,
    // Of everything answered, the share that was an answerable query we got right.
    precision: answered === 0 ? null : correct / answered,
    n: { total: observations.length, answerable: answerable.length, noAnswer: noAnswer.length, answered },
  };
}

/** `abstentionAt` over a list of thresholds, ascending. */
export function abstentionSweep(observations, thresholds) {
  return [...thresholds].sort((a, b) => a - b).map((t) => abstentionAt(observations, t));
}

/**
 * Pick a suppression threshold from a sweep, or refuse to.
 *
 * The constraint is one-sided on purpose: suppressing a real answer is a much
 * worse failure than answering a no-answer query, so `maxFalseAbstentionRate`
 * is a hard cap and true-abstention is what we maximize under it. A sweep where
 * no threshold both stays under the cap AND suppresses anything at all returns
 * `{ ok: false }` — that is the documented "defer the threshold" outcome, not
 * an error, and callers are expected to record it rather than relax the cap.
 */
export function pickAbstentionThreshold(sweep, opts = {}) {
  const maxFalseAbstentionRate = opts.maxFalseAbstentionRate ?? 0.05;
  const eligible = sweep.filter((s) => s.falseAbstentionRate <= maxFalseAbstentionRate);
  if (eligible.length === 0) {
    return {
      ok: false,
      reason: `every threshold in the sweep falsely abstains on more than ${(maxFalseAbstentionRate * 100).toFixed(0)}% of answerable queries`,
    };
  }
  const best = eligible.reduce((a, b) => {
    if (b.trueAbstentionRate !== a.trueAbstentionRate) return b.trueAbstentionRate > a.trueAbstentionRate ? b : a;
    return b.threshold > a.threshold ? b : a;
  });
  if (best.trueAbstentionRate === 0) {
    return {
      ok: false,
      reason: `no threshold under the ${(maxFalseAbstentionRate * 100).toFixed(0)}% false-abstention cap suppresses any no-answer query — the signal does not separate them`,
    };
  }
  return { ok: true, pick: best, maxFalseAbstentionRate };
}

/** Regression tolerances for the gate. */
export const TOLERANCE = {
  metric: 0.05, // recall@k / MRR / judged precision@k absolute drop allowed
  phase1TimePct: 0.3, // phase-1 time regression allowed (fraction)
};

/**
 * Compare a run's metrics against a committed baseline section and produce a
 * list of regressions. A regression is:
 *   - recall@k or MRR (overall) dropped by more than TOLERANCE.metric absolute
 *   - any structural golden went from pass to fail
 *   - phase-1 time regressed by more than TOLERANCE.phase1TimePct
 * Returns { ok, regressions: string[] }. Missing baseline fields are skipped
 * (a brand-new metric can't regress).
 */
export function compareToBaseline(run, baseline) {
  const regressions = [];
  if (!baseline) return { ok: true, regressions };

  const m = TOLERANCE.metric;
  if (baseline.overall && run.overall) {
    if (run.overall.recallAtK < baseline.overall.recallAtK - m) {
      regressions.push(
        `recall@k dropped ${fmt(baseline.overall.recallAtK)} → ${fmt(run.overall.recallAtK)} (> ${m})`,
      );
    }
    if (run.overall.mrr < baseline.overall.mrr - m) {
      regressions.push(`MRR dropped ${fmt(baseline.overall.mrr)} → ${fmt(run.overall.mrr)} (> ${m})`);
    }
  }

  // Judged precision@k, when both sides have it. Same tolerance as recall: it
  // is the same kind of quantity (a rate over a small labeled sample) and it
  // moves for the same reasons.
  if (baseline.judged?.precisionAtK != null && run.judged?.precisionAtK != null) {
    if (run.judged.precisionAtK < baseline.judged.precisionAtK - m) {
      regressions.push(
        `judged precision@k dropped ${fmt(baseline.judged.precisionAtK)} → ${fmt(run.judged.precisionAtK)} (> ${m})`,
      );
    }
  }

  // Structural goldens: any pass→fail is an automatic regression.
  if (baseline.golden && run.golden) {
    for (const [id, wasPass] of Object.entries(baseline.golden)) {
      if (wasPass && run.golden[id] === false) {
        regressions.push(`structural golden "${id}" regressed pass → fail`);
      }
    }
  }

  // Phase-1 timing: wide tolerance (laptops are noisy).
  if (typeof baseline.phase1Ms === "number" && typeof run.phase1Ms === "number" && baseline.phase1Ms > 0) {
    const limit = baseline.phase1Ms * (1 + TOLERANCE.phase1TimePct);
    if (run.phase1Ms > limit) {
      regressions.push(
        `phase-1 time regressed ${Math.round(baseline.phase1Ms)}ms → ${Math.round(run.phase1Ms)}ms (> ${Math.round(TOLERANCE.phase1TimePct * 100)}%)`,
      );
    }
  }

  return { ok: regressions.length === 0, regressions };
}

function fmt(n) {
  return n.toFixed(3);
}
