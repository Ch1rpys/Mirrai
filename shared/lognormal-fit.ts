/**
 * Fitting a log-normal to measured gaps.
 *
 * Reply gaps are multiplicative — twice the gap is usually more likely
 * than ten times — so a log-normal is the natural family. Which member
 * of the family, though, is a choice, and the choice matters when the
 * records are not drawn from a log-normal: they are quantised to whole
 * minutes and have a tail hours long, so maximum likelihood puts the
 * centre well above where the records actually are (geometric mean is
 * pulled up by the tail).
 *
 * The fit here picks the member of the family closest to the measured
 * gaps by Kolmogorov–Smirnov distance, which is the question the
 * measurement asks: how far is the fitted distribution from the one
 * that was measured. It is shared by the two delay profiles so they
 * cannot disagree about what "the fit" means.
 */

export interface LognormalFit {
  /** Mean of ln(seconds). */
  mu: number;
  /** Standard deviation in log space. */
  sigma: number;
  /** Median of the measured gaps, in seconds. */
  medianSec: number;
  /** Ninetieth percentile of the measured gaps, in seconds. */
  p90Sec: number;
}

/** The value at quantile q of an already sorted list. */
export function sortedQuantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26), for the distance. */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const density = 0.3989423 * Math.exp(-(z * z) / 2);
  const tail =
    1 -
    density *
      t *
      (0.3193815 +
        t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z >= 0 ? tail : 1 - tail;
}

/** Largest gap between a log-normal CDF and the measured CDF. */
export function ksNormalDistance(
  mu: number,
  sigma: number,
  sorted: number[],
): number {
  const n = sorted.length;
  const inv = 1 / Math.max(sigma, 1e-9);
  let distance = 0;
  for (let i = 0; i < n; i++) {
    const z = (Math.log(Math.max(sorted[i]!, 1e-6)) - mu) * inv;
    const cdf = normalCdf(z);
    distance = Math.max(
      distance,
      Math.abs(cdf - i / n),
      Math.abs(cdf - (i + 1) / n),
    );
  }
  return distance;
}

function mleFit(logs: number[]): { mu: number; sigma: number } {
  const mu = logs.reduce((sum, value) => sum + value, 0) / logs.length;
  const variance = logs.length > 1
    ? logs.reduce((sum, value) => sum + (value - mu) ** 2, 0) / (logs.length - 1)
    : 0;
  return { mu, sigma: Math.sqrt(Math.max(0, variance)) };
}

/**
 * The log-normal this family can put closest to the measured gaps.
 *
 * A small deterministic search — six values of the median quantile and
 * eight spreads, then two refinement rounds around the winner. Cheap
 * because the sorted gaps are shared by every candidate and each
 * distance is one linear pass.
 */
export function fittedLognormal(sorted: number[]): { mu: number; sigma: number } {
  if (sorted.length < 2) {
    const logs = sorted.map((seconds) => Math.log(Math.max(seconds, 1e-6)));
    return mleFit(logs.length ? logs : [Math.log(30)]);
  }
  let best = mleFit(sorted.map((seconds) => Math.log(Math.max(seconds, 1e-6))));
  let bestKs = ksNormalDistance(best.mu, best.sigma, sorted);
  let stepMu = 0.25;
  let stepSigma = 0.3;
  for (let round = 0; round < 3; round += 1) {
    for (const p of [0.35, 0.4, 0.45, 0.5, 0.55, 0.6]) {
      const mu = Math.log(Math.max(sortedQuantile(sorted, p), 1e-6));
      for (const sigma of [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.5, 1.9]) {
        const ks = ksNormalDistance(mu, sigma, sorted);
        if (ks < bestKs) {
          bestKs = ks;
          best = { mu, sigma };
        }
      }
    }
    // Refine around the winner only from the second round on.
    for (const dMu of [-stepMu, stepMu]) {
      for (const dSigma of [-stepSigma, 0, stepSigma]) {
        const mu = best.mu + dMu;
        const sigma = Math.max(0.05, best.sigma + dSigma);
        const ks = ksNormalDistance(mu, sigma, sorted);
        if (ks < bestKs) {
          bestKs = ks;
          best = { mu, sigma };
        }
      }
    }
    stepMu /= 2;
    stepSigma /= 2;
  }
  return best;
}

/** Fit a log-normal to gaps, keeping the measured quantiles as well. */
export function fitLognormalToGaps(gaps: number[]): LognormalFit {
  const sorted = [...gaps].sort((a, b) => a - b);
  const { mu, sigma } = fittedLognormal(sorted);
  return {
    mu,
    sigma,
    medianSec: sortedQuantile(sorted, 0.5),
    p90Sec: sortedQuantile(sorted, 0.9),
  };
}
