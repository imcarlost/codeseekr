import { test } from "node:test";
import assert from "node:assert/strict";
// The bench lib is plain ESM .mjs; import it directly (see tests/bench-metrics.test.ts).
import {
  brierScore,
  brierSkillScore,
  baseRate,
  baseRateBrier,
  reliabilityBins,
  quantileBins,
  rocAuc,
  fitIsotonic,
  crossValidatedPoints,
  transferEvaluation,
  expectedCalibrationError,
  precisionCoverageCurve,
  decideBandsVsPercentage,
} from "../bench/lib/calibration.mjs";

const p = (predicted, outcome, weight = 1) => ({ predicted, outcome, weight });

/**
 * A saturated-but-informative score, shaped like the real `distinctiveness`
 * measured in bench/README.md: everything crowds into [0.97, 1.0], and the top
 * of that range is relevant far more often than the bottom. The whole point of
 * phase 6's rework is that this is a GOOD signal wearing a bad scale.
 */
function saturatedButInformative(perGroup = 60) {
  const group = (score, hitRate) =>
    Array.from({ length: perGroup }, (_, i) => p(score, i / perGroup < hitRate ? 1 : 0));
  return [...group(0.975, 0.1), ...group(0.985, 0.3), ...group(0.995, 0.6), ...group(1.0, 0.9)];
}

test("brierScore: perfect predictions score 0, worst-case predictions score 1", () => {
  assert.equal(brierScore([p(1, 1), p(0, 0)]), 0);
  assert.equal(brierScore([p(1, 0), p(0, 1)]), 1);
  assert.equal(brierScore([]), null);
});

test("brierScore: a constant 0.5 prediction against a 50/50 split scores 0.25", () => {
  assert.equal(brierScore([p(0.5, 1), p(0.5, 0)]), 0.25);
});

test("brierScore is weight-aware: a heavier wrong point dominates", () => {
  const light = brierScore([p(1, 0, 1), p(1, 1, 100)]);
  assert.ok(light! < 0.02, "the heavily-weighted correct point should dominate");
});

test("reliabilityBins: buckets by predicted value, reports mean predicted vs mean observed per bin", () => {
  const points = [p(0.05, 0), p(0.05, 1), p(0.95, 1), p(0.95, 1)];
  const bins = reliabilityBins(points, 10);
  assert.equal(bins.length, 10);
  const low = bins[0];
  const high = bins[9];
  assert.equal(low.n, 2);
  assert.equal(low.meanPredicted, 0.05);
  assert.equal(low.meanObserved, 0.5);
  assert.equal(high.n, 2);
  assert.equal(high.meanObserved, 1);
  // empty bins report null means, not 0 or NaN
  assert.equal(bins[5].meanPredicted, null);
});

test("reliabilityBins clamps a predicted value of exactly 1.0 into the last bin, not an off-the-end one", () => {
  const bins = reliabilityBins([p(1.0, 1)], 10);
  assert.equal(bins[9].n, 1);
});

test("expectedCalibrationError: a perfectly calibrated signal scores 0", () => {
  // Half the mass at 0.2 with a 20% hit rate, half at 0.8 with an 80% hit rate.
  const points = [
    ...Array.from({ length: 10 }, (_, i) => p(0.2, i < 2 ? 1 : 0)),
    ...Array.from({ length: 10 }, (_, i) => p(0.8, i < 8 ? 1 : 0)),
  ];
  const ece = expectedCalibrationError(points, 10);
  assert.ok(ece! < 1e-9, `expected ~0, got ${ece}`);
});

test("expectedCalibrationError: a signal that is confident and wrong scores high", () => {
  const points = Array.from({ length: 10 }, () => p(0.95, 0));
  const ece = expectedCalibrationError(points, 10);
  assert.ok(ece! > 0.9, `expected close to 0.95, got ${ece}`);
});

test("expectedCalibrationError is null with no data", () => {
  assert.equal(expectedCalibrationError([]), null);
});

test("precisionCoverageCurve: higher thresholds trade coverage for (at best) precision", () => {
  const points = [p(0.1, 0), p(0.5, 1), p(0.9, 1), p(0.95, 0)];
  const curve = precisionCoverageCurve(points, [0, 0.9]);
  assert.equal(curve[0].threshold, 0);
  assert.equal(curve[0].coverage, 1);
  assert.equal(curve[0].precision, 0.5);
  assert.equal(curve[1].threshold, 0.9);
  assert.equal(curve[1].coverage, 0.5);
  assert.equal(curve[1].precision, 0.5);
});

test("precisionCoverageCurve: precision is null, not 0, when nothing clears the threshold", () => {
  const curve = precisionCoverageCurve([p(0.1, 1)], [0.9]);
  assert.equal(curve[0].precision, null);
  assert.equal(curve[0].coverage, 0);
});

test("baseRateBrier is the zero-skill floor, and skill is measured against it", () => {
  // 20% base rate: the best constant prediction scores 0.2 * 0.8 = 0.16, NOT 0.25.
  const points = Array.from({ length: 100 }, (_, i) => p(0.5, i < 20 ? 1 : 0));
  assert.equal(baseRate(points), 0.2);
  assert.ok(Math.abs(baseRateBrier(points)! - 0.16) < 1e-9);
  // A constant 0.5 guess is WORSE than knowing the base rate: negative skill.
  assert.ok(brierSkillScore(points)! < 0, "a constant 0.5 should not beat a 20% base rate");
});

test("rocAuc: perfect ordering scores 1, reversed scores 0, all-ties scores 0.5", () => {
  assert.equal(rocAuc([p(0.9, 1), p(0.1, 0)]), 1);
  assert.equal(rocAuc([p(0.1, 1), p(0.9, 0)]), 0);
  assert.equal(rocAuc([p(0.5, 1), p(0.5, 0)]), 0.5);
});

test("rocAuc is null when a class is missing, since discrimination is undefined", () => {
  assert.equal(rocAuc([p(0.9, 1), p(0.8, 1)]), null);
});

test("rocAuc is invariant to a monotone rescale, unlike ECE", () => {
  const points = saturatedButInformative();
  // Stretch [0.97, 1.0] back out across the full range: same ordering, same
  // outcomes, so discrimination cannot have changed.
  const stretched = points.map((q) => p((q.predicted - 0.97) / 0.03, q.outcome));
  assert.ok(Math.abs(rocAuc(points)! - rocAuc(stretched)!) < 1e-9);
  // ...while ECE swings hugely, because it is a statement about the scale.
  assert.ok(
    expectedCalibrationError(points)! - expectedCalibrationError(stretched)! > 0.3,
    "ECE should collapse once the same signal is put on a sane scale",
  );
});

test("quantileBins spreads a saturated score that collapses into one equal-width bin", () => {
  const points = saturatedButInformative();
  const equalWidth = reliabilityBins(points, 10).filter((b) => b.n > 0);
  assert.equal(equalWidth.length, 1, "equal-width binning should see one crowded bin");

  const equalMass = quantileBins(points, 4);
  assert.equal(equalMass.length, 4);
  // The hit rate must climb across bins — that separation is what equal-width binning hid.
  const rates = equalMass.map((b) => b.meanObserved);
  assert.deepEqual([...rates].sort((a, b) => a - b), rates);
  assert.ok(rates[3] - rates[0] > 0.5, `expected wide separation, got ${JSON.stringify(rates)}`);
});

test("quantileBins never splits a run of tied scores across two bins", () => {
  const points = Array.from({ length: 40 }, (_, i) => p(i < 30 ? 1.0 : 0.5, 1));
  for (const bin of quantileBins(points, 4)) {
    assert.ok(bin.lo === bin.hi || bin.n < 30, "a tied run was split across bins");
  }
});

test("fitIsotonic maps a saturated score onto the observed hit rates, preserving order", () => {
  const model = fitIsotonic(saturatedButInformative());
  const fitted = [0.975, 0.985, 0.995, 1.0].map((s) => model.predict(s));
  assert.deepEqual([...fitted].sort((a, b) => a - b), fitted, "isotonic output must be monotone");
  assert.ok(Math.abs(fitted[0] - 0.1) < 0.05, `expected ~0.1 at the bottom, got ${fitted[0]}`);
  assert.ok(Math.abs(fitted[3] - 0.9) < 0.05, `expected ~0.9 at the top, got ${fitted[3]}`);
});

test("crossValidatedPoints never scores a point with a model that saw it", () => {
  // Cleanly separable, plus one deliberately mislabeled point at the very top.
  // An in-sample fit absorbs that point; a held-out fit cannot see it, so it
  // gets confidently predicted 1 and the error shows up. That gap IS the proof
  // the fold split is real.
  const points = [
    ...Array.from({ length: 30 }, (_, i) => p(0.1 + i / 200, 0)),
    ...Array.from({ length: 30 }, (_, i) => p(0.6 + i / 200, 1)),
    p(1.0, 0),
  ];
  const inSample = fitIsotonic(points);
  const inSampleBrier = brierScore(points.map((q) => p(inSample.predict(q.predicted), q.outcome)))!;
  const heldOut = crossValidatedPoints(points);
  assert.equal(heldOut.length, points.length);
  assert.ok(
    brierScore(heldOut)! > inSampleBrier,
    `held-out Brier ${brierScore(heldOut)} should exceed the overfit in-sample ${inSampleBrier}`,
  );
});

test("crossValidatedPoints: pure noise shows no skill out-of-fold", () => {
  const noise = Array.from({ length: 200 }, (_, i) => p(i / 200, i % 2 === 0 ? 1 : 0));
  assert.ok(brierSkillScore(crossValidatedPoints(noise))! < 0.05);
});

test("transferEvaluation: a map fit on a corpus with a different base rate shows negative skill", () => {
  // Train corpus: 70% relevant at the top score. Test corpus: same scores, but
  // only 30% relevant. The map carries the train corpus's base rate with it.
  const train = Array.from({ length: 100 }, (_, i) => p(1.0, i < 70 ? 1 : 0));
  const test = Array.from({ length: 100 }, (_, i) => p(1.0, i < 30 ? 1 : 0));
  const t = transferEvaluation(train, test);
  assert.ok(Math.abs(t.trainBaseRate! - 0.7) < 1e-9);
  assert.ok(Math.abs(t.testBaseRate! - 0.3) < 1e-9);
  assert.ok(t.skill! < 0, `a mismatched base rate must not beat the test floor, got skill ${t.skill}`);
});

test("transferEvaluation: a constant map near the test base rate flatters ECE while carrying no signal", () => {
  // The trap the AUC-first ordering exists to catch: predictions are constant,
  // so ECE looks fine and AUC is exactly 0.5.
  const train = Array.from({ length: 100 }, (_, i) => p(1.0, i < 50 ? 1 : 0));
  const test = Array.from({ length: 100 }, (_, i) => p(1.0, i < 50 ? 1 : 0));
  const t = transferEvaluation(train, test);
  assert.ok(t.ece! < 0.01, `expected a flattering ECE, got ${t.ece}`);
  assert.equal(t.testAuc, 0.5, "a constant score cannot discriminate");
  assert.ok(Math.abs(t.skill!) < 0.01, "no skill either way");
});

test("decideBandsVsPercentage: a saturated score with real separation is NOT refused for its scale", () => {
  // The regression this whole rework exists to prevent: every point lands in
  // one equal-width bin and raw ECE is terrible, but the score orders well, so
  // the refusal (if any) must be about evidence, never about the raw ECE.
  const decision = decideBandsVsPercentage(saturatedButInformative());
  assert.ok(decision.auc! > 0.7, `expected strong discrimination, got ${decision.auc}`);
  assert.ok(decision.raw.ece! > 0.3, "raw ECE is expected to be awful for a percentile rank");
  assert.equal(decision.ok, true, JSON.stringify(decision.reason));
});

test("decideBandsVsPercentage: refuses a non-discriminating score, and says the bands are undercut too", () => {
  const noise = Array.from({ length: 400 }, (_, i) => p(i / 400, i % 2 === 0 ? 1 : 0));
  const decision = decideBandsVsPercentage(noise);
  assert.equal(decision.ok, false);
  assert.match(decision.reason!, /does not discriminate/);
  assert.match(decision.reason!, /band/, "a dead ordering undercuts the band, and the reason must say so");
});

test("decideBandsVsPercentage: refuses on sample size, and names sample size rather than the signal", () => {
  // 51 points, the size of the real phase 6 run.
  const small = saturatedButInformative(13).slice(0, 51);
  const decision = decideBandsVsPercentage(small);
  assert.equal(decision.ok, false);
  assert.match(decision.reason!, /not enough labeled evidence/);
  assert.match(decision.reason!, /sample size, not the signal/);
});

test("decideBandsVsPercentage: refuses when recalibration shows too little out-of-fold skill", () => {
  // Real but tiny separation: 45% hit rate below the midpoint, 55% above. It
  // clears the discrimination floor and still isn't worth a percentage.
  // Outcomes are interleaved within each half, so the only ordering the score
  // carries is the between-half one — otherwise the within-half order dominates.
  const half = (offset: number, rate: number) =>
    Array.from({ length: 200 }, (_, i) => p(offset + i / 400, i % 20 < rate * 20 ? 1 : 0));
  const decision = decideBandsVsPercentage([...half(0, 0.45), ...half(0.5, 0.55)], {
    minAuc: 0.5,
    minSkill: 0.5,
  });
  assert.equal(decision.ok, false);
  assert.match(decision.reason!, /skill/);
});

test("decideBandsVsPercentage: reports raw and calibrated numbers on every outcome, including refusals", () => {
  const decision = decideBandsVsPercentage(saturatedButInformative(13).slice(0, 51));
  assert.equal(decision.ok, false);
  assert.ok(decision.raw.ece !== null && decision.calibrated.ece !== null);
  assert.ok(decision.base.rate !== null, "the base rate every claim is judged against must be reported");
});
