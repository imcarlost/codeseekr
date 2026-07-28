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
 */

function totalWeight(points) {
  return points.reduce((a, p) => a + p.weight, 0);
}

/**
 * Weighted Brier score: mean squared error between `predicted` and `outcome`.
 * 0 is perfect, 0.25 is what a constant 0.5 prediction scores against a
 * 50/50 outcome split — the naive floor a real signal should beat. `null`
 * when `points` carries no weight to score.
 */
export function brierScore(points) {
  const w = totalWeight(points);
  if (w === 0) return null;
  const sse = points.reduce((a, p) => a + p.weight * (p.predicted - p.outcome) ** 2, 0);
  return sse / w;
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
 * Phase 6's gate (plan step 21): replace bands with a raw percentage only if
 * held-out evidence shows stated confidence matches observed hit rate.
 * "Matches" is operationalized as: ECE under `eceMax`, AND at least
 * `minBinsWithData` bins carrying at least `minBinWeight` each — a low ECE
 * over one crowded bin is not evidence the signal is calibrated across its
 * range, it's evidence there's only one bin's worth of data. Refusing is the
 * documented "closes unshipped" outcome, not an error — record the reason,
 * do not loosen the bar to force a pass. Mirrors the shape of
 * `pickAbstentionThreshold`'s `{ ok, reason }` refusal.
 */
export function decideBandsVsPercentage(points, opts = {}) {
  const eceMax = opts.eceMax ?? 0.1;
  const nBins = opts.nBins ?? 10;
  const minBinsWithData = opts.minBinsWithData ?? 3;
  const minBinWeight = opts.minBinWeight ?? 5;

  const n = points.length;
  const w = totalWeight(points);
  const ece = expectedCalibrationError(points, nBins);
  const brier = brierScore(points);
  const bins = reliabilityBins(points, nBins);
  const populatedBins = bins.filter((b) => b.weight >= minBinWeight).length;

  if (w === 0) {
    return { ok: false, reason: "no calibration points available", n, weight: w, ece, brier, populatedBins };
  }
  if (populatedBins < minBinsWithData) {
    return {
      ok: false,
      reason: `only ${populatedBins} of ${nBins} bins carry >= ${minBinWeight} weight (need >= ${minBinsWithData}) — the signal's range isn't covered, so a low ECE would be a fact about the sample, not the signal`,
      n,
      weight: w,
      ece,
      brier,
      populatedBins,
    };
  }
  if (ece === null || ece > eceMax) {
    return {
      ok: false,
      reason: `ECE ${ece === null ? "undefined" : ece.toFixed(3)} exceeds ${eceMax}`,
      n,
      weight: w,
      ece,
      brier,
      populatedBins,
    };
  }
  return { ok: true, n, weight: w, ece, brier, populatedBins };
}
