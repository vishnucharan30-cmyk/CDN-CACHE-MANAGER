import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { FIFOCache } from '../cache/FIFOCache.js';
import { LRUCache } from '../cache/LRUCache.js';
import { LFUCache } from '../cache/LFUCache.js';

import { NaiveFIFOCache } from './naive/NaiveFIFOCache.js';
import { NaiveLRUCache } from './naive/NaiveLRUCache.js';
import { NaiveLFUCache } from './naive/NaiveLFUCache.js';

import {
  DEFAULT_SEED,
  DATASET_SIZES,
  WORKLOAD_PATTERNS,
  generateDataset,
} from './datasets/generateDatasets.js';
import { printConsoleTables, writeBenchmarkReports } from './reportGenerator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_OUTPUT_DIR = path.resolve(__dirname, '../../benchmarks/results');

export const DEFAULT_CAPACITIES = Object.freeze([100, 500]);

export const POLICY_PAIRS = Object.freeze([
  { policy: 'FIFO', NaiveClass: NaiveFIFOCache, OptimizedClass: FIFOCache },
  { policy: 'LRU', NaiveClass: NaiveLRUCache, OptimizedClass: LRUCache },
  { policy: 'LFU', NaiveClass: NaiveLFUCache, OptimizedClass: LFUCache },
]);

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function runOperationsLoop(cache, operations) {
  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];
    if (op.type === 'GET') {
      cache.get(op.key);
    } else if (op.type === 'PUT') {
      cache.put(op.key, op.value, { sizeBytes: op.sizeBytes });
    } else {
      cache.delete(op.key);
    }
  }
}

function valuesEqual(a, b) {
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) {
    return a.equals(b);
  }
  return a === b;
}

/**
 * Correctness gate: executes the full operation sequence on both naive and
 * optimized implementations using a shared deterministic clock and verifies
 * identical return values, statistics, and complete final entry details.
 */
export function verifyPairEquivalence(NaiveClass, OptimizedClass, operations, cacheConfig) {
  const fixedClock = () => 1_700_000_000_000;
  const naive = new NaiveClass({ ...cacheConfig, now: fixedClock });
  const optimized = new OptimizedClass({ ...cacheConfig, now: fixedClock });

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];
    let nRes;
    let oRes;
    if (op.type === 'GET') {
      nRes = naive.get(op.key);
      oRes = optimized.get(op.key);
    } else if (op.type === 'PUT') {
      nRes = naive.put(op.key, op.value, { sizeBytes: op.sizeBytes });
      oRes = optimized.put(op.key, op.value, { sizeBytes: op.sizeBytes });
    } else {
      nRes = naive.delete(op.key);
      oRes = optimized.delete(op.key);
    }

    if (!valuesEqual(nRes, oRes)) {
      throw new Error(
        `Correctness validation failed at op #${i} (${op.type} ${op.key}): naive=${String(nRes)} optimized=${String(oRes)}`
      );
    }
  }

  const nStats = naive.getStats();
  const oStats = optimized.getStats();
  for (const k of Object.keys(oStats)) {
    if (nStats[k] !== oStats[k]) {
      throw new Error(
        `Correctness validation failed on stats.${k}: naive=${nStats[k]} optimized=${oStats[k]}`
      );
    }
  }

  const nEntries = naive.getEntries();
  const oEntries = optimized.getEntries();
  if (nEntries.length !== oEntries.length) {
    throw new Error(
      `Correctness validation failed on final entry count: naive=${nEntries.length} optimized=${oEntries.length}`
    );
  }

  for (let i = 0; i < oEntries.length; i += 1) {
    const ne = nEntries[i];
    const oe = oEntries[i];
    if (ne.key !== oe.key) {
      throw new Error(
        `Correctness validation failed on entry key at index ${i}: naive=${ne.key} optimized=${oe.key}`
      );
    }
    if (!valuesEqual(ne.value, oe.value)) {
      throw new Error(
        `Correctness validation failed on entry value for key "${oe.key}" at index ${i}`
      );
    }
    if (ne.sizeBytes !== oe.sizeBytes) {
      throw new Error(
        `Correctness validation failed on sizeBytes for key "${oe.key}": naive=${ne.sizeBytes} optimized=${oe.sizeBytes}`
      );
    }
    if (ne.accessCount !== oe.accessCount) {
      throw new Error(
        `Correctness validation failed on accessCount for key "${oe.key}": naive=${ne.accessCount} optimized=${oe.accessCount}`
      );
    }
    if ((ne.freq ?? null) !== (oe.freq ?? null)) {
      throw new Error(
        `Correctness validation failed on freq for key "${oe.key}": naive=${ne.freq} optimized=${oe.freq}`
      );
    }
    if (ne.expiresAt !== oe.expiresAt) {
      throw new Error(
        `Correctness validation failed on expiresAt for key "${oe.key}": naive=${ne.expiresAt} optimized=${oe.expiresAt}`
      );
    }
  }

  return oStats;
}

/**
 * Resolve batch count for a given operation count so small 1,000-op workloads
 * measure enough work per sample to minimize sub-millisecond timer jitter.
 */
export function resolveBatchCount(operationCount, smallWorkloadBatchCount = 10) {
  return operationCount <= DATASET_SIZES.small ? smallWorkloadBatchCount : 1;
}

/**
 * Execute one measured sample (possibly batched across `batchCount` independent
 * fresh cache instances). All cache constructors run before `performance.now()`.
 */
function executeTimedSample(CacheClass, operations, cacheConfig, batchCount, fixedClock) {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
  }

  const caches = new Array(batchCount);
  for (let b = 0; b < batchCount; b += 1) {
    caches[b] = new CacheClass({ ...cacheConfig, now: fixedClock });
  }

  const heapBefore = process.memoryUsage().heapUsed;
  const start = performance.now();

  for (let b = 0; b < batchCount; b += 1) {
    runOperationsLoop(caches[b], operations);
  }

  const end = performance.now();
  const heapAfter = process.memoryUsage().heapUsed;

  // Keep all batched cache instances live until after heapAfter sampling
  let totalEntries = 0;
  for (let b = 0; b < batchCount; b += 1) {
    totalEntries += caches[b].size;
  }
  if (totalEntries < 0) {
    throw new Error('Unreachable negative entry count');
  }

  return {
    durationMs: end - start,
    heapBeforeBytes: heapBefore,
    heapAfterBytes: heapAfter,
    heapDeltaBytes: heapAfter - heapBefore,
  };
}

function summarizeSamples(samples, operationCount, batchCount) {
  const durations = samples.map((s) => s.durationMs);
  const rawMedianSampleMs = median(durations);
  const rawMeanSampleMs = mean(durations);
  const measuredOpsPerSample = operationCount * batchCount;

  const rawMedianSingleRunMs = rawMedianSampleMs / batchCount;
  const rawAvgOpMs = rawMedianSampleMs / measuredOpsPerSample;
  const rawOpsPerSec = rawMedianSampleMs > 0 ? (measuredOpsPerSample / rawMedianSampleMs) * 1000 : 0;

  // Select the median per-run heap delta so Before, After, and Delta remain consistent
  const sortedByDelta = [...samples].sort((a, b) => a.heapDeltaBytes - b.heapDeltaBytes);
  const mid = Math.floor(sortedByDelta.length / 2);
  let medianHeapBefore;
  let medianHeapAfter;
  let medianHeapDelta;

  if (sortedByDelta.length % 2 === 1) {
    medianHeapBefore = sortedByDelta[mid].heapBeforeBytes;
    medianHeapAfter = sortedByDelta[mid].heapAfterBytes;
    medianHeapDelta = sortedByDelta[mid].heapDeltaBytes;
  } else {
    const low = sortedByDelta[mid - 1];
    const high = sortedByDelta[mid];
    medianHeapBefore = (low.heapBeforeBytes + high.heapBeforeBytes) / 2;
    medianHeapAfter = (low.heapAfterBytes + high.heapAfterBytes) / 2;
    medianHeapDelta = (low.heapDeltaBytes + high.heapDeltaBytes) / 2;
  }

  return {
    rawMedianSampleMs,
    rawMedianSingleRunMs,
    metrics: {
      batchCount,
      measuredOpsPerSample,
      medianSampleTimeMs: Number(rawMedianSampleMs.toFixed(4)),
      medianExecutionTimeMs: Number(rawMedianSingleRunMs.toFixed(4)),
      meanExecutionTimeMs: Number((rawMeanSampleMs / batchCount).toFixed(4)),
      minExecutionTimeMs: Number((Math.min(...durations) / batchCount).toFixed(4)),
      maxExecutionTimeMs: Number((Math.max(...durations) / batchCount).toFixed(4)),
      medianAvgOperationTimeMs: Number(rawAvgOpMs.toFixed(7)),
      medianOpsPerSecond: Number(rawOpsPerSec.toFixed(2)),
      rawSampleDurationsMs: durations.map((d) => Number(d.toFixed(4))),
      memory: {
        medianHeapBeforeBytes: Math.round(medianHeapBefore),
        medianHeapAfterBytes: Math.round(medianHeapAfter),
        medianHeapDeltaBytes: Math.round(medianHeapDelta),
        perRunHeapDeltasBytes: samples.map((s) => Math.round(s.heapDeltaBytes)),
        approximateNote:
          'Approximate V8 heapUsed measurement across the median-delta repetition; reflects JIT allocations and GC timing in addition to cache entries.',
      },
    },
  };
}

/**
 * Warm up both implementations, then run paired repetitions in alternating
 * execution order (Naive->Opt on even indices, Opt->Naive on odd indices)
 * with fresh cache instances per execution.
 */
export function measurePairedImplementations(
  NaiveClass,
  OptimizedClass,
  operations,
  cacheConfig,
  { warmupRuns = 5, repetitions = 5, smallWorkloadBatchCount = 10 } = {}
) {
  const fixedClock = () => 1_700_000_000_000;
  const operationCount = operations.length;
  const batchCount = resolveBatchCount(operationCount, smallWorkloadBatchCount);

  // Interleaved warmup passes (results discarded)
  for (let w = 0; w < warmupRuns; w += 1) {
    const nWarm = new NaiveClass({ ...cacheConfig, now: fixedClock });
    runOperationsLoop(nWarm, operations);
    const oWarm = new OptimizedClass({ ...cacheConfig, now: fixedClock });
    runOperationsLoop(oWarm, operations);
  }

  const naiveSamples = [];
  const optimizedSamples = [];
  const executionOrder = [];

  for (let r = 0; r < repetitions; r += 1) {
    if (r % 2 === 0) {
      executionOrder.push('naive-first');
      naiveSamples.push(
        executeTimedSample(NaiveClass, operations, cacheConfig, batchCount, fixedClock)
      );
      optimizedSamples.push(
        executeTimedSample(OptimizedClass, operations, cacheConfig, batchCount, fixedClock)
      );
    } else {
      executionOrder.push('optimized-first');
      optimizedSamples.push(
        executeTimedSample(OptimizedClass, operations, cacheConfig, batchCount, fixedClock)
      );
      naiveSamples.push(
        executeTimedSample(NaiveClass, operations, cacheConfig, batchCount, fixedClock)
      );
    }
  }

  const naiveSummary = summarizeSamples(naiveSamples, operationCount, batchCount);
  const optimizedSummary = summarizeSamples(optimizedSamples, operationCount, batchCount);

  // Compute speedup from unrounded medians and round only for output
  const rawSpeedup =
    optimizedSummary.rawMedianSingleRunMs > 0
      ? naiveSummary.rawMedianSingleRunMs / optimizedSummary.rawMedianSingleRunMs
      : 0;

  return {
    naive: naiveSummary.metrics,
    optimized: optimizedSummary.metrics,
    speedupFactor: Number(rawSpeedup.toFixed(2)),
    executionOrder,
    batchCount,
    measuredOpsPerSample: operationCount * batchCount,
  };
}

function collectEnvironmentInfo() {
  const cpus = os.cpus();
  return {
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: cpus.length > 0 ? cpus[0].model.trim() : 'unknown',
    cpuCores: cpus.length,
    totalMemoryGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
    gcExposed: typeof globalThis.gc === 'function',
  };
}

/**
 * Run the full SmartCache benchmark matrix across capacities, operation counts,
 * workloads, and policies.
 */
export function runBenchmarks({
  capacities = DEFAULT_CAPACITIES,
  operationCounts = [DATASET_SIZES.small, DATASET_SIZES.medium, DATASET_SIZES.large],
  patterns = WORKLOAD_PATTERNS,
  seed = DEFAULT_SEED,
  warmupRuns = 5,
  repetitions = 5,
  smallWorkloadBatchCount = 10,
  payloadBytes = 64,
  outputDir = DEFAULT_OUTPUT_DIR,
  writeFiles = true,
  quiet = false,
} = {}) {
  const comparisons = [];

  for (const maxEntries of capacities) {
    const cacheConfig = {
      maxEntries,
      maxBytes: Infinity,
      defaultTtlMs: null,
    };

    for (const operationCount of operationCounts) {
      for (let pIdx = 0; pIdx < patterns.length; pIdx += 1) {
        const pattern = patterns[pIdx];
        const datasetSeed = (seed + maxEntries * 17 + operationCount + pIdx * 101) | 0;

        // Setup phase excluded from all timed measurements
        const { metadata, operations } = generateDataset({
          pattern,
          operationCount,
          seed: datasetSeed,
          capacityHint: maxEntries,
          payloadBytes,
        });

        for (const { policy, NaiveClass, OptimizedClass } of POLICY_PAIRS) {
          if (!quiet) {
            console.log(
              `Validating & benchmarking cap=${maxEntries} | ${policy} | workload=${pattern} | ops=${operationCount}...`
            );
          }

          // Gate: verify 100% behavioral equivalence before recording any timing
          const verifiedStats = verifyPairEquivalence(
            NaiveClass,
            OptimizedClass,
            operations,
            cacheConfig
          );

          const paired = measurePairedImplementations(
            NaiveClass,
            OptimizedClass,
            operations,
            cacheConfig,
            {
              warmupRuns,
              repetitions,
              smallWorkloadBatchCount,
            }
          );

          comparisons.push({
            maxEntries,
            operationCount,
            batchCount: paired.batchCount,
            measuredOpsPerSample: paired.measuredOpsPerSample,
            pattern,
            policy,
            datasetSeed,
            correctnessVerified: true,
            executionOrder: paired.executionOrder,
            datasetCounts: metadata.counts,
            uniqueKeyCount: metadata.uniqueKeyCount,
            naive: paired.naive,
            optimized: paired.optimized,
            speedupFactor: paired.speedupFactor,
            cacheOutcome: {
              hits: verifiedStats.hits,
              misses: verifiedStats.misses,
              hitRate: Number(verifiedStats.hitRate.toFixed(4)),
              missRate: Number(verifiedStats.missRate.toFixed(4)),
              evictions: verifiedStats.evictions,
              finalCacheSize: verifiedStats.entries,
              finalBytes: verifiedStats.currentBytes,
            },
          });
        }
      }
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    environment: collectEnvironmentInfo(),
    config: {
      capacities: [...capacities],
      operationCounts: [...operationCounts],
      patterns: [...patterns],
      policies: POLICY_PAIRS.map((p) => p.policy),
      seed,
      warmupRuns,
      repetitions,
      smallWorkloadBatchCount,
      alternatingOrder: true,
      payloadBytes,
    },
    comparisons,
  };

  if (!quiet) {
    printConsoleTables(report);
  }

  let outputFiles = null;
  if (writeFiles) {
    outputFiles = writeBenchmarkReports(report, outputDir);
    if (!quiet) {
      console.log(`Saved JSON report: ${outputFiles.jsonPath}`);
      console.log(`Saved Markdown report: ${outputFiles.mdPath}`);
    }
  }

  return { report, outputFiles };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  runBenchmarks();
}
