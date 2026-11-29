import { describe, expect, it } from "vitest";
import {
  fitLognormalToGaps,
  fittedLognormal,
  ksNormalDistance,
  sortedQuantile,
} from "./lognormal-fit";

/**
 * The shared delay fit.
 *
 * The acceptance corpus's reply gaps are quantised to whole minutes and
 * have a tail hours long, so the maximum-likelihood log-normal is not
 * close to them: its median was 92.7s where the measured median was 60s.
 * The fit here picks the log-normal closest to the measured CDF, and
 * keeps the measured quantiles for the interface to show.
 */
describe("fitting a log-normal to measured gaps", () => {
  it("reports the measured quantiles unchanged", () => {
    const gaps = [60, 60, 60, 60, 120, 180, 240, 600, 3600, 7200];
    const fit = fitLognormalToGaps(gaps);
    // Interpolated between the middle values, the same convention the
    // rest of the measurement uses: 120 and 180 are the two middle gaps.
    expect(fit.medianSec).toBe(150);
    expect(fit.p90Sec).toBeCloseTo(3960, 6);
  });

  it("fits a quantised heavy tail closer than the likelihood fit does", () => {
    // Half the gaps are one minute, then a tail up to two hours.
    const gaps: number[] = [];
    for (let i = 0; i < 60; i++) gaps.push(60);
    for (const gap of [120, 180, 240, 300, 600, 900, 1800, 3600, 5400, 7200]) gaps.push(gap);
    const sorted = [...gaps].sort((a, b) => a - b);
    const logs = sorted.map((gap) => Math.log(gap));
    const mean = logs.reduce((sum, value) => sum + value, 0) / logs.length;
    const variance =
      logs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (logs.length - 1);
    const mle = { mu: mean, sigma: Math.sqrt(variance) };
    const fitted = fittedLognormal(sorted);
    expect(ksNormalDistance(fitted.mu, fitted.sigma, sorted)).toBeLessThan(
      ksNormalDistance(mle.mu, mle.sigma, sorted),
    );
    // And the median it reports is much closer to the measured one.
    expect(Math.abs(Math.exp(fitted.mu) - 60)).toBeLessThan(
      Math.abs(Math.exp(mle.mu) - 60),
    );
  });

  it("is deterministic", () => {
    const gaps = [60, 60, 90, 120, 120, 300, 600, 1800, 3600, 7200, 60, 120];
    expect(fitLognormalToGaps(gaps)).toEqual(fitLognormalToGaps([...gaps].reverse()));
  });

  it("reads one value without dividing by zero", () => {
    expect(sortedQuantile([60], 0.5)).toBe(60);
    const fit = fitLognormalToGaps([60]);
    expect(fit.medianSec).toBe(60);
    expect(Number.isFinite(fit.mu)).toBe(true);
  });
});
