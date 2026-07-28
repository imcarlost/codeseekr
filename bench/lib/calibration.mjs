/**
 * Calibration evaluation for phase 6 of the retrieval-signal plan: does
 * `distinctiveness`, read as a stated confidence, match the observed hit
 * rate? Pure, dependency-free, and weight-aware throughout so the same
 * functions score both the bench's candidate labels (weight 1) and
 * propensity-weighted telemetry points (see `src/telemetry.ts`) without a
 * separate code path.
 *
 * A `Point` is `{ predicted, outcome, weight }`: `predicted` in [0, 1] is the
 * distinctiveness score at the time it was shown, `outcome` is 0 or 1 (was
 * the candidate actually relevant / was it inspected), `weight` defaults to 1
 * for hand-labeled points and carries the inverse-propensity correction for
 * telemetry-derived ones.
 *
 * `distinctiveness` is documented (src/search/calibrate.ts) as a p-value-shaped
 * quantity, NOT a probability of relevance — these functions exist to test
 * that claim empirically, not to assume it either way.
 *
 * Two questions live here and must not be collapsed, because the first has a
 * known answer and only the second is phase 6's:
 *
 *   1. Is the RAW score already a probability? `brierScore` / `reliabilityBins`
 *      / `expectedCalibrationError` answer this. For a percentile rank against
 *      a random-chunk null the answer is no by construction — everything that
 *      survives into a bundle scores near 1.0 — so a bad number here restates
 *      the source comment rather than measuring anything.
 *   2. Could a percentage be DERIVED from it? That needs discrimination
 *      (`rocAuc`: does the score order relevant above irrelevant?) and then a
 *      monotone recalibration evaluated out-of-fold (`fitIsotonic`,
 *      `crossValidatedPoints`). A score can be hopeless on (1) and still fine
 *      on (2); that is the ordinary case, not an edge case.
 *
 * Skill is always measured against `baseRateBrier` — the Brier of predicting
 * the base rate for everything. That is the real "no information" floor; the
 * often-quoted 0.25 is only its value at a 50/50 split.
 */

function totalWeight(points) {
  return points.reduce((a, p) => a + p.weight, 0);
}

/**
 * Weighted Brier score: mean squared error between `predicted` and `outcome`.
 * 0 is perfect. Compare it against `baseRateBrier` rather than against a fixed
 * constant — the floor depends on the outcome split. `null` when `points`
 * carries no weight to score.
 */
export function brierScore(points) {
  const w = totalWeight(points);
  if (w === 0) return null;
  const sse = points.reduce((a, p) => a + p.weight * (p.predicted - p.outcome) ** 2, 0);
  return sse / w;
}

/** Weighted share of points whose outcome is 1 — the base rate. `null` when there is no weight. */
export function baseRate(points) {
  const w = totalWeight(points);
  if (w === 0) return null;
  return points.reduce((a, p) => a + p.weight * p.outcome, 0) / w;
}

/**
 * Brier score of the best possible constant prediction (the base rate itself),
 * which equals `rate * (1 - rate)`. This is the zero-skill floor every other
 * Brier here is judged against: a predictor that does not beat it carries no
 * information beyond "how often things are relevant on average", however
 * confident it looks.
 */
export function baseRateBrier(points) {
  const rate = baseRate(points);
  return rate === null ? null : rate * (1 - rate);
}

/**
 * Brier skill score: `1 - brier / baseRateBrier`. Positive means the predictor
 * beats always-guessing-the-base-rate, 0 means it ties, negative means it is
 * worse than knowing nothing. `null` when there is nothing to score or the
 * outcomes are all one class (no floor to improve on).
 */
export function brierSkillScore(points) {
  const floor = baseRateBrier(points);
  const brier = brierScore(points);
  if (floor === null || brier === null || floor === 0) return null;
  return 1 - brier / floor;
}

/**
 * Bucket `points` into `nBins` equal-width bins over [0, 1] and report, per
 * bin, the weighted mean prediction against the weighted mean observed
 * outcome. This IS the reliability plot's data — a calibrated signal has
 * `meanObserved` tracking `meanPredicted` bin for bin; a degenerate one (see
 * bench/README.md's "currently degenerate" finding) shows most bins empty
 * and the rest clustered at one end.
 */
export function reliabilityBins(points, nBins = 10) {
  const bins = Array.from({ length: nBins }, (_, i) => ({
    lo: i / nBins,
    hi: (i + 1) / nBins,
    n: 0,
    weight: 0,
    weightedPredicted: 0,
    weightedOutcome: 0,
  }));
  for (const p of points) {
    let idx = Math.floor(p.predicted * nBins);
    if (idx >= nBins) idx = nBins - 1;
    if (idx < 0) idx = 0;
    const b = bins[idx];
    b.n += 1;
    b.weight += p.weight;
    b.weightedPredicted += p.weight * p.predicted;
    b.weightedOutcome += p.weight * p.outcome;
  }
  return bins.map((b) => ({
    lo: b.lo,
    hi: b.hi,
    n: b.n,
    weight: b.weight,
    meanPredicted: b.weight === 0 ? null : b.weightedPredicted / b.weight,
    meanObserved: b.weight === 0 ? null : b.weightedOutcome / b.weight,
  }));
}

/**
 * Weighted expected calibration error: the weight-share-weighted average gap
 * between each bin's mean prediction and mean observed outcome. `null` when
 * there is nothing to score. Empty bins contribute nothing (there is no gap
 * to report where there is no data), so ECE says nothing about COVERAGE of
 * the [0, 1] range — pair it with a look at how many bins carried any weight
 * at all before trusting a low ECE.
 */
export function expectedCalibrationError(points, nBins = 10) {
  const bins = reliabilityBins(points, nBins);
  const w = bins.reduce((a, b) => a + b.weight, 0);
  if (w === 0) return null;
  return bins.reduce((a, b) => (b.weight === 0 ? a : a + (b.weight / w) * Math.abs(b.meanPredicted - b.meanObserved)), 0);
}

/**
 * For each threshold, the precision (relevant rate) and coverage (share of
 * total weight kept) of keeping only points with `predicted >= threshold`.
 * The abstention analogue for a continuous signal: unlike `bandAgreement`,
 * this sweeps the raw score rather than the fixed 3-way band, so it can show
 * separation the band's coarse cutoffs hide.
 */
export function precisionCoverageCurve(points, thresholds) {
  const w = totalWeight(points);
  return [...thresholds]
    .sort((a, b) => a - b)
    .map((threshold) => {
      const kept = points.filter((p) => p.predicted >= threshold);
      const keptWeight = totalWeight(kept);
      const relevantWeight = kept.reduce((a, p) => a + p.weight * p.outcome, 0);
      return {
        threshold,
        n: kept.length,
        coverage: w === 0 ? 0 : keptWeight / w,
        precision: keptWeight === 0 ? null : relevantWeight / keptWeight,
      };
    });
}

/**
 * Equal-MASS companion to `reliabilityBins`: split the weight into `nBins`
 * roughly equal slices by rank, not by value.
 *
 * Equal-width bins answer "is the raw score already a probability". They are
 * the wrong instrument for "does the score carry information", because a score
 * concentrated in one corner of [0, 1] lands in one bin no matter how well it
 * separates — the emptiness is a fact about the score's SCALE. Equal-mass bins
 * survive any monotone rescaling, so a flat `meanObserved` here means the
 * score genuinely does not discriminate, which is a real finding.
 *
 * Bins are cut on sorted `predicted`, and a run of tied scores is never split
 * across bins (it has no defensible ordering), so bins can come back uneven or
 * fewer than `nBins` when the score is heavily tied — which is itself worth
 * seeing.
 */
export function quantileBins(points, nBins = 10) {
  const sorted = [...points].sort((a, b) => a.predicted - b.predicted);
  const total = totalWeight(sorted);
  if (total === 0) return [];
  const target = total / nBins;

  const bins = [];
  let current = [];
  let currentWeight = 0;
  for (let i = 0; i < sorted.length; i++) {
    current.push(sorted[i]);
    currentWeight += sorted[i].weight;
    const tiedWithNext = i + 1 < sorted.length && sorted[i + 1].predicted === sorted[i].predicted;
    const roomLeft = bins.length < nBins - 1;
    if (!tiedWithNext && roomLeft && currentWeight >= target) {
      bins.push(current);
      current = [];
      currentWeight = 0;
    }
  }
  if (current.length) bins.push(current);

  return bins.map((bucket) => {
    const w = totalWeight(bucket);
    return {
      lo: bucket[0].predicted,
      hi: bucket[bucket.length - 1].predicted,
      n: bucket.length,
      weight: w,
      meanPredicted: bucket.reduce((a, p) => a + p.weight * p.predicted, 0) / w,
      meanObserved: bucket.reduce((a, p) => a + p.weight * p.outcome, 0) / w,
    };
  });
}

/**
 * Weighted ROC AUC: the probability that a randomly drawn relevant point
 * scores above a randomly drawn irrelevant one, with ties splitting credit.
 * 0.5 is a coin flip, 1.0 is perfect ordering.
 *
 * This is the discrimination question, and it is invariant to any monotone
 * transform of `predicted` — which is exactly why it, not ECE, decides whether
 * a percentage is derivable at all. `null` when either class is missing, since
 * AUC is undefined without both.
 *
 * O(n*m) on purpose: n here is bench labels plus telemetry rows, and the
 * pairwise form makes the tie handling obvious.
 */
export function rocAuc(points) {
  const pos = points.filter((p) => p.outcome === 1 && p.weight > 0);
  const neg = points.filter((p) => p.outcome === 0 && p.weight > 0);
  const posWeight = totalWeight(pos);
  const negWeight = totalWeight(neg);
  if (posWeight === 0 || negWeight === 0) return null;

  let concordant = 0;
  for (const a of pos) {
    for (const b of neg) {
      if (a.predicted > b.predicted) concordant += a.weight * b.weight;
      else if (a.predicted === b.predicted) concordant += 0.5 * a.weight * b.weight;
    }
  }
  return concordant / (posWeight * negWeight);
}

/**
 * Isotonic regression by pool-adjacent-violators: the standard monotone
 * recalibrator. Returns `{ predict, knots }`, where `predict(score)` maps a raw
 * score to a fitted probability and `knots` is the fitted step function, useful
 * for showing what a shipped percentage would actually look like.
 *
 * Isotonic rather than Platt scaling because the failure here is a squashed
 * SCALE, not a logistic shape — isotonic assumes only that higher scores are at
 * least as likely to be relevant, which is the sole property the signal claims.
 * The cost is that it overfits small samples freely, so a fit evaluated on the
 * points it was fit to is meaningless; use `crossValidatedPoints`.
 */
export function fitIsotonic(points) {
  const sorted = [...points].filter((p) => p.weight > 0).sort((a, b) => a.predicted - b.predicted);
  const blocks = [];
  for (const p of sorted) {
    blocks.push({ x: p.predicted, weight: p.weight, value: p.outcome });
    // Merge backwards while the sequence of fitted values is decreasing.
    while (blocks.length > 1 && blocks[blocks.length - 2].value > blocks[blocks.length - 1].value) {
      const b = blocks.pop();
      const a = blocks.pop();
      const weight = a.weight + b.weight;
      blocks.push({ x: b.x, weight, value: (a.value * a.weight + b.value * b.weight) / weight });
    }
  }
  const knots = blocks.map((b) => ({ upTo: b.x, value: b.value, weight: b.weight }));
  return {
    knots,
    predict(score) {
      if (knots.length === 0) return null;
      for (const k of knots) if (score <= k.upTo) return k.value;
      return knots[knots.length - 1].value;
    },
  };
}

/**
 * Out-of-fold recalibration: for each of `folds` folds, fit an isotonic map on
 * the other folds and predict this one. Returns points whose `predicted` is the
 * held-out calibrated probability, ready to hand back to `brierScore` / `ece`.
 *
 * This is what plan step 21's "held-out evidence" means concretely. Folds are
 * assigned deterministically by round-robin over each outcome class separately
 * (stratified), so the bench stays reproducible and no fold can lose a class
 * outright, which would make its isotonic fit constant.
 *
 * Folds whose training half is missing a class are skipped rather than scored:
 * they can only produce a constant prediction, and counting that as evidence
 * either way is noise. When too few points survive, the caller sees a smaller
 * `n` than it passed in and should refuse on sample size.
 */
export function crossValidatedPoints(points, folds = 5) {
  const usable = points.filter((p) => p.weight > 0);
  const assignment = new Map();
  for (const outcome of [0, 1]) {
    usable
      .filter((p) => p.outcome === outcome)
      .sort((a, b) => a.predicted - b.predicted)
      .forEach((p, i) => assignment.set(p, i % folds));
  }

  const out = [];
  for (let fold = 0; fold < folds; fold++) {
    const train = usable.filter((p) => assignment.get(p) !== fold);
    const test = usable.filter((p) => assignment.get(p) === fold);
    if (test.length === 0) continue;
    if (!train.some((p) => p.outcome === 1) || !train.some((p) => p.outcome === 0)) continue;
    const model = fitIsotonic(train);
    for (const p of test) out.push({ predicted: model.predict(p.predicted), outcome: p.outcome, weight: p.weight });
  }
  return out;
}

/**
 * Cross-corpus transfer: fit an isotonic map on `trainPoints` and score it on
 * `testPoints` from a DIFFERENT corpus.
 *
 * Out-of-fold validation (`crossValidatedPoints`) answers "does this calibrator
 * work on unseen points from the same corpus". That is not the question a
 * shipped percentage raises. Shipping means applying a map fit here to a user's
 * repo, whose base rate and score distribution are its own — so the honest test
 * holds out the whole corpus, not a fold of it.
 *
 * `skill` is measured against the TEST corpus's base rate, so a negative value
 * means the transferred map is worse than telling the user nothing. Watch
 * `ece` and `skill` together: a map that collapses to a near-constant
 * prediction close to the test base rate scores a flattering ECE while
 * carrying no information at all, which is exactly the trap
 * `decideBandsVsPercentage` checks AUC first to avoid.
 */
export function transferEvaluation(trainPoints, testPoints) {
  const model = fitIsotonic(trainPoints);
  const mapped = testPoints.map((p) => ({
    predicted: model.predict(p.predicted),
    outcome: p.outcome,
    weight: p.weight,
  }));
  return {
    trainN: trainPoints.length,
    testN: testPoints.length,
    trainBaseRate: baseRate(trainPoints),
    testBaseRate: baseRate(testPoints),
    testAuc: rocAuc(testPoints),
    knots: model.knots,
    brier: brierScore(mapped),
    floor: baseRateBrier(testPoints),
    ece: expectedCalibrationError(mapped),
    skill: brierSkillScore(mapped),
  };
}

/**
 * Phase 6's gate (plan step 21): replace bands with a percentage only if
 * held-out evidence shows stated confidence matches observed hit rate.
 *
 * The question is whether a percentage is DERIVABLE, not whether the raw score
 * already is one. `distinctiveness` is a percentile rank against a random-chunk
 * null, so it saturates near 1.0 for anything that reaches a bundle; judging it
 * directly on ECE only re-derives its own source comment and would refuse every
 * time regardless of how well it works. So the checks run in this order, and
 * each refusal names which one failed:
 *
 *   1. Enough labeled data, with enough of BOTH classes, to fit and hold out.
 *   2. Discrimination: `rocAuc` clears `minAuc`. If the score cannot order
 *      relevant above irrelevant, no rescaling will produce a useful
 *      percentage — and the existing bands are equally unfounded, which is a
 *      strictly stronger finding than "bands stay" and must be reported as one.
 *   3. Calibratability: fit isotonic out-of-fold and score THAT. It has to beat
 *      the base rate (`minSkill`) and land under `eceMax` on equal-mass bins.
 *
 * `ok: true` means a percentage is achievable from this evidence — not that it
 * ships as-is. Shipping means shipping the fitted map too, and a map fit on one
 * corpus's labels does not automatically transfer to a user's repo; see
 * bench/README.md. Refusing is the plan's documented "closes unshipped"
 * outcome, not an error — record the reason, never loosen the bar to force a
 * pass. Mirrors `pickAbstentionThreshold`'s `{ ok, reason }` refusal.
 */
export function decideBandsVsPercentage(points, opts = {}) {
  const eceMax = opts.eceMax ?? 0.1;
  const nBins = opts.nBins ?? 10;
  const folds = opts.folds ?? 5;
  const minAuc = opts.minAuc ?? 0.6;
  const minSkill = opts.minSkill ?? 0.05;
  const minPoints = opts.minPoints ?? 200;
  const minPerClass = opts.minPerClass ?? 50;

  const n = points.length;
  const w = totalWeight(points);
  const positives = points.filter((p) => p.outcome === 1).length;
  const negatives = n - positives;
  const auc = rocAuc(points);

  // Reported on every outcome so the raw-vs-calibrated gap stays visible even
  // when the gate refuses early: `raw` is the score as displayed today,
  // `calibrated` is the same score after an out-of-fold isotonic map.
  const raw = { ece: expectedCalibrationError(points, nBins), brier: brierScore(points), skill: brierSkillScore(points) };
  const heldOut = crossValidatedPoints(points, folds);
  const calibrated = {
    n: heldOut.length,
    ece: expectedCalibrationError(heldOut, nBins),
    brier: brierScore(heldOut),
    skill: brierSkillScore(heldOut),
    quantileEce: weightedGap(quantileBins(heldOut, nBins)),
  };
  const base = { rate: baseRate(points), brier: baseRateBrier(points) };
  const facts = { n, weight: w, positives, negatives, auc, base, raw, calibrated };

  if (w === 0) return { ok: false, reason: "no calibration points available", ...facts };
  if (auc === null) {
    return { ok: false, reason: `all ${n} labeled points share one outcome — discrimination is undefined`, ...facts };
  }
  if (auc < minAuc) {
    return {
      ok: false,
      reason:
        `the score does not discriminate: AUC ${auc.toFixed(3)} is below ${minAuc}, so no rescaling yields a useful ` +
        `percentage — and this undercuts the high/medium/low band too, which rests on the same ordering`,
      ...facts,
    };
  }
  if (n < minPoints || positives < minPerClass || negatives < minPerClass) {
    return {
      ok: false,
      reason:
        `not enough labeled evidence to validate a calibrator: ${n} points (${positives} relevant / ${negatives} not), ` +
        `need >= ${minPoints} with >= ${minPerClass} of each. AUC ${auc.toFixed(3)} says the ordering carries signal ` +
        `worth calibrating — the block is sample size, not the signal`,
      ...facts,
    };
  }
  if (calibrated.skill === null || calibrated.skill < minSkill) {
    return {
      ok: false,
      reason:
        `recalibration adds nothing out-of-fold: Brier skill ` +
        `${calibrated.skill === null ? "undefined" : calibrated.skill.toFixed(3)} against the base rate is below ${minSkill}`,
      ...facts,
    };
  }
  if (calibrated.ece === null || calibrated.ece > eceMax) {
    return {
      ok: false,
      reason: `held-out ECE ${calibrated.ece === null ? "undefined" : calibrated.ece.toFixed(3)} exceeds ${eceMax}`,
      ...facts,
    };
  }
  return { ok: true, ...facts };
}

/** Weight-share-weighted mean |predicted - observed| over pre-computed bins; `null` when unweighted. */
function weightedGap(bins) {
  const w = bins.reduce((a, b) => a + b.weight, 0);
  if (w === 0) return null;
  return bins.reduce((a, b) => a + (b.weight / w) * Math.abs(b.meanPredicted - b.meanObserved), 0);
}
