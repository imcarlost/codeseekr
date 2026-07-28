import { test } from "node:test";
import assert from "node:assert/strict";
// The bench lib is plain ESM .mjs; import it directly (see tests/bench-metrics.test.ts).
import {
  brierScore,
  reliabilityBins,
  expectedCalibrationError,
  precisionCoverageCurve,
  decideBandsVsPercentage,
} from "../bench/lib/calibration.mjs";

const p = (predicted, outcome, weight = 1) => ({ predicted, outcome, weight });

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

test("decideBandsVsPercentage: refuses when the signal's range isn't covered, even with a low ECE", () => {
  // Every point crowds into one bin — extremely low ECE by construction, no spread.
  const points = Array.from({ length: 50 }, (_, i) => p(0.97, i % 2 === 0 ? 1 : 0));
  const decision = decideBandsVsPercentage(points);
  assert.equal(decision.ok, false);
  assert.match(decision.reason!, /bins/);
});

test("decideBandsVsPercentage: refuses on high ECE even with good bin coverage", () => {
  const points = [
    ...Array.from({ length: 10 }, () => p(0.1, 1)), // confidently wrong at the low end
    ...Array.from({ length: 10 }, () => p(0.5, 1)),
    ...Array.from({ length: 10 }, () => p(0.9, 1)),
  ];
  const decision = decideBandsVsPercentage(points, { minBinsWithData: 3, minBinWeight: 5 });
  assert.equal(decision.ok, false);
  assert.match(decision.reason!, /ECE/);
});

test("decideBandsVsPercentage: passes a genuinely calibrated, well-covered signal", () => {
  const bins = [0.1, 0.3, 0.5, 0.7, 0.9];
  const points = bins.flatMap((rate) => Array.from({ length: 20 }, (_, i) => p(rate, i / 20 < rate ? 1 : 0)));
  const decision = decideBandsVsPercentage(points, { minBinsWithData: 3, minBinWeight: 5 });
  assert.equal(decision.ok, true, JSON.stringify(decision));
});
