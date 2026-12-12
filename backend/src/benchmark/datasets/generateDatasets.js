/**
 * Deterministic workload generator for SmartCache benchmarking.
 *
 * Uses a Mulberry32 seeded PRNG so any dataset can be reproduced identically
 * from its seed, pattern, operationCount, and capacityHint—completely
 * independent of cache execution.
 */

export const DEFAULT_SEED = 20261212;

export const DATASET_SIZES = Object.freeze({
  small: 1_000,
  medium: 10_000,
  large: 100_000,
});

export const WORKLOAD_PATTERNS = Object.freeze([
  'high-hit',
  'high-miss',
  'mixed',
]);

/**
 * Deterministic 32-bit Mulberry32 PRNG returning floats in [0, 1).
 */
export function createSeededRng(seed = DEFAULT_SEED) {
  if (!Number.isInteger(seed)) {
    throw new TypeError('seed must be an integer');
  }
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build a normalized Zipfian cumulative distribution function (CDF) for fast
 * O(log K) key sampling via binary search.
 */
function buildZipfCdf(size, exponent = 1.05) {
  const cdf = new Float64Array(size);
  let sum = 0;
  for (let i = 0; i < size; i += 1) {
    sum += 1 / Math.pow(i + 1, exponent);
    cdf[i] = sum;
  }
  for (let i = 0; i < size; i += 1) {
    cdf[i] /= sum;
  }
  cdf[size - 1] = 1.0;
  return cdf;
}

function sampleZipfIndex(cdf, u) {
  let low = 0;
  let high = cdf.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cdf[mid] >= u) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}

function buildPayload(key, opIndex, payloadBytes) {
  const prefix = `${key}:${opIndex}:`;
  if (prefix.length >= payloadBytes) {
    return prefix.slice(0, payloadBytes);
  }
  return prefix + 'x'.repeat(payloadBytes - prefix.length);
}

function validateGeneratorConfig({ pattern, operationCount, seed, capacityHint, payloadBytes }) {
  if (!WORKLOAD_PATTERNS.includes(pattern)) {
    throw new RangeError(
      `Unsupported pattern "${pattern}". Allowed: ${WORKLOAD_PATTERNS.join(', ')}`
    );
  }
  if (!Number.isInteger(operationCount) || operationCount < 1) {
    throw new RangeError('operationCount must be a positive integer');
  }
  if (!Number.isInteger(seed)) {
    throw new TypeError('seed must be an integer');
  }
  if (!Number.isInteger(capacityHint) || capacityHint < 1) {
    throw new RangeError('capacityHint must be a positive integer');
  }
  if (!Number.isInteger(payloadBytes) || payloadBytes < 16) {
    throw new RangeError('payloadBytes must be an integer >= 16');
  }
}

/**
 * Generate a deterministic sequence of cache operations (GET, PUT, DELETE).
 *
 * Patterns:
 * - "high-hit": Seeds a small hot working set (<= 60% of capacityHint) and directs
 *   ~90% of requests to those hot keys with ~80% GET / ~18% PUT / ~2% DELETE.
 * - "high-miss": Spreads requests uniformly over a large key space (20x capacityHint)
 *   with ~60% GET / ~35% PUT / ~5% DELETE, causing frequent misses and evictions.
 * - "mixed": Uses a Zipfian distribution over a moderate key space (4x capacityHint)
 *   with ~65% GET / ~30% PUT / ~5% DELETE, balancing hot-key hits and cold misses.
 */
export function generateDataset({
  pattern = 'mixed',
  operationCount = DATASET_SIZES.small,
  seed = DEFAULT_SEED,
  capacityHint = 100,
  payloadBytes = 64,
} = {}) {
  validateGeneratorConfig({ pattern, operationCount, seed, capacityHint, payloadBytes });

  const rng = createSeededRng(seed);
  const operations = new Array(operationCount);
  const counts = { GET: 0, PUT: 0, DELETE: 0 };
  const uniqueKeys = new Set();

  if (pattern === 'high-hit') {
    const hotCount = Math.max(5, Math.floor(capacityHint * 0.6));
    const coldCount = Math.max(40, capacityHint * 2);
    const seedPuts = Math.min(hotCount, Math.floor(operationCount * 0.15));
    const hotZipf = buildZipfCdf(hotCount, 1.1);

    for (let i = 0; i < operationCount; i += 1) {
      let op;
      if (i < seedPuts) {
        const key = `hot-${i}`;
        const value = buildPayload(key, i, payloadBytes);
        op = { type: 'PUT', key, value, sizeBytes: Buffer.byteLength(value, 'utf8') };
      } else {
        const useHot = rng() < 0.9;
        const key = useHot
          ? `hot-${sampleZipfIndex(hotZipf, rng())}`
          : `cold-${Math.floor(rng() * coldCount)}`;

        const opRoll = rng();
        if (opRoll < 0.8) {
          op = { type: 'GET', key };
        } else if (opRoll < 0.98) {
          const value = buildPayload(key, i, payloadBytes);
          op = { type: 'PUT', key, value, sizeBytes: Buffer.byteLength(value, 'utf8') };
        } else {
          op = { type: 'DELETE', key };
        }
      }

      counts[op.type] += 1;
      uniqueKeys.add(op.key);
      operations[i] = op;
    }
  } else if (pattern === 'high-miss') {
    const keySpaceSize = Math.max(2_000, capacityHint * 20);

    for (let i = 0; i < operationCount; i += 1) {
      const key = `obj-${Math.floor(rng() * keySpaceSize)}`;
      const opRoll = rng();
      let op;

      if (opRoll < 0.6) {
        op = { type: 'GET', key };
      } else if (opRoll < 0.95) {
        const value = buildPayload(key, i, payloadBytes);
        op = { type: 'PUT', key, value, sizeBytes: Buffer.byteLength(value, 'utf8') };
      } else {
        op = { type: 'DELETE', key };
      }

      counts[op.type] += 1;
      uniqueKeys.add(op.key);
      operations[i] = op;
    }
  } else {
    // mixed workload: Zipfian popularity over a key space 5x larger than capacityHint
    const keySpaceSize = Math.max(300, capacityHint * 5);
    const zipfCdf = buildZipfCdf(keySpaceSize, 1.0);
    const warmupPuts = Math.min(Math.floor(capacityHint * 0.5), Math.floor(operationCount * 0.08));

    for (let i = 0; i < operationCount; i += 1) {
      let op;
      if (i < warmupPuts) {
        const key = `res-${i}`;
        const value = buildPayload(key, i, payloadBytes);
        op = { type: 'PUT', key, value, sizeBytes: Buffer.byteLength(value, 'utf8') };
      } else {
        const key = `res-${sampleZipfIndex(zipfCdf, rng())}`;
        const opRoll = rng();

        if (opRoll < 0.65) {
          op = { type: 'GET', key };
        } else if (opRoll < 0.95) {
          const value = buildPayload(key, i, payloadBytes);
          op = { type: 'PUT', key, value, sizeBytes: Buffer.byteLength(value, 'utf8') };
        } else {
          op = { type: 'DELETE', key };
        }
      }

      counts[op.type] += 1;
      uniqueKeys.add(op.key);
      operations[i] = op;
    }
  }

  return {
    metadata: {
      pattern,
      operationCount,
      seed,
      capacityHint,
      payloadBytes,
      counts,
      uniqueKeyCount: uniqueKeys.size,
    },
    operations,
  };
}

/**
 * Generate a full benchmark dataset matrix across sizes and workload patterns.
 */
export function generateBenchmarkSuite({
  seed = DEFAULT_SEED,
  capacityHint = 100,
  sizes = Object.entries(DATASET_SIZES),
  patterns = WORKLOAD_PATTERNS,
  payloadBytes = 64,
} = {}) {
  const suite = [];
  for (const [sizeLabel, operationCount] of sizes) {
    for (let pIndex = 0; pIndex < patterns.length; pIndex += 1) {
      const pattern = patterns[pIndex];
      // Offset seed per (size, pattern) deterministically while remaining reproducible
      const derivedSeed = (seed + operationCount + pIndex * 101) | 0;
      suite.push({
        sizeLabel,
        ...generateDataset({
          pattern,
          operationCount,
          seed: derivedSeed,
          capacityHint,
          payloadBytes,
        }),
      });
    }
  }
  return suite;
}
