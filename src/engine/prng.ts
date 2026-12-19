// src/engine/prng.ts

/** Deterministic 32-bit FNV-1a string hash. Never uses Math.random(). */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Fast, deterministic Mulberry32 PRNG yielding floats in [0, 1). */
export function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function nextUniform(): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Paired Box-Muller standard normal sampler N(0, 1) driven by a deterministic uniform PRNG. */
export function createNormalSampler(nextUniform: () => number): () => number {
  let spare: number | null = null;
  return function nextNormal(): number {
    if (spare !== null) {
      const val = spare;
      spare = null;
      return val;
    }
    let u1 = nextUniform();
    let u2 = nextUniform();
    while (u1 <= 1e-12) u1 = nextUniform();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const z0 = mag * Math.cos(2.0 * Math.PI * u2);
    const z1 = mag * Math.sin(2.0 * Math.PI * u2);
    spare = z1;
    return z0;
  };
}

/**
 * Zero-safe right-skewed Lognormal sampler preserving exact expected mean and std.
 * Used for both transit delays and strictly positive daily demand (no truncated-normal upward drift).
 */
export function sampleLognormal(
  mean: number,
  std: number,
  randNormal: () => number
): number {
  if (!Number.isFinite(mean) || mean <= 0) return 0;
  if (!Number.isFinite(std) || std <= 0) return mean;
  const varianceRatio = (std * std) / (mean * mean);
  const sigmaLn = Math.sqrt(Math.log(1 + varianceRatio));
  const muLn = Math.log(mean) - 0.5 * sigmaLn * sigmaLn;
  return Math.exp(muLn + sigmaLn * randNormal());
}

/** Computes a linear-interpolated percentile (p in [0, 1]) on a numeric array. */
export function percentile(values: Float64Array | number[], p: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  const idx = Math.max(0, Math.min(n - 1, p * (n - 1)));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}
