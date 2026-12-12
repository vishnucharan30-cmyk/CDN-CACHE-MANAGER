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

/**
 * Correctness gate: executes the full operation sequence on both naive and
 * optimized implementations using a shared deterministic clock and verifies
 * identical return values, statistics, and final entry keys/ordering.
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

    if (nRes !== oRes) {
      throw new Error(
        `Correctness validation failed at op #${i} (${op.type} ${op.key}): naive=${String(nRes)} optimized=${String(oRes)}`
      );
    }
  }

  const nStats = naive.getStats();
  const oStats = optimized.getStats();
  const statsKeys = Object.keys(oStats);
  for (const k of statsKeys) {
    if (nStats[k] !== oStats[k]) {
      throw new Error(
        `Correctness validation failed on stats.${k}: naive=${nStats[k]} optimized=${oStats[k]}`
      );
    }
  }

  const nKeys = naive.getEntries().map((e) => e.key);
  const oKeys = optimized.getEntries().map((e) => e.key);
  if (nKeys.length !== oKeys.length) {
    throw new Error(
      `Correctness validation failed on final entry count: naive=${nKeys.length} optimized=${oKeys.length}`
    );
  }
  for (let i = 0; i < oKeys.length; i += 1) {
    if (nKeys[i] !== oKeys[i]) {
      throw new Error(
        `Correctness validation failed on entry order at index ${i}: naive=${nKeys[i]} optimized=${oKeys[i]}`
      );
    }
  }

  return oStats;
}

/**
 * Warm up and measure a single cache implementation over multiple repetitions.
 * Dataset creation and cache initialization are excluded from timed execution.
 */
export function measureImplementation(
  CacheClass,
  operations,
  cacheConfig,
  { warmupRuns = 2, repetitions = 5 } = {}
) {
  const fixedClock = () => 1_700_000_000_000;
  const opCount = operations.length;

  // Warmup phase (results discarded)
  for (let w = 0; w < warmupRuns; w += 1) {
    const warmupCache = new CacheClass({ ...cacheConfig, now: fixedClock });
    runOperationsLoop(warmupCache, operations);
  }

  const durationsMs = [];
  const heapBeforeList = [];
  const heapAfterList = [];
  const heapDeltaList = [];

  for (let r = 0; r < repetitions; r += 1) {
    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
    }

    const cache = new CacheClass({ ...cacheConfig, now: fixedClock });
    const heapBefore = process.memoryUsage().heapUsed;

    const start = performance.now();
    runOperationsLoop(cache, operations);
    const end = performance.now();

    const heapAfter = process.memoryUsage().heapUsed;
    // Keep cache live through heapAfter measurement by reading size
    if (cache.size < 0) {
      throw new Error('Unreachable negative cache size');
    }

    durationsMs.push(end - start);
    heapBeforeList.push(heapBefore);
    heapAfterList.push(heapAfter);
    heapDeltaList.push(heapAfter - heapBefore);
  }

  const medianMs = median(durationsMs);
  const medianAvgOpMs = medianMs / opCount;
  const medianOpsPerSec = medianMs > 0 ? (opCount / medianMs) * 1000 : 0;

  return {
    medianExecutionTimeMs: Number(medianMs.toFixed(4)),
    meanExecutionTimeMs: Number(mean(durationsMs).toFixed(4)),
    minExecutionTimeMs: Number(Math.min(...durationsMs).toFixed(4)),
    maxExecutionTimeMs: Number(Math.max(...durationsMs).toFixed(4)),
    medianAvgOperationTimeMs: Number(medianAvgOpMs.toFixed(7)),
    medianOpsPerSecond: Number(medianOpsPerSec.toFixed(2)),
    rawDurationsMs: durationsMs.map((d) => Number(d.toFixed(4))),
    memory: {
      medianHeapBeforeBytes: Math.round(median(heapBeforeList)),
      medianHeapAfterBytes: Math.round(median(heapAfterList)),
      medianHeapDeltaBytes: Math.round(median(heapDeltaList)),
      approximateNote:
        'Approximate V8 heapUsed measurement; reflects JIT allocations and GC timing in addition to cache entries.',
    },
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
 * Run the full SmartCache benchmark matrix across operation counts, workloads, and policies.
 */
export function runBenchmarks({
  operationCounts = [DATASET_SIZES.small, DATASET_SIZES.medium, DATASET_SIZES.large],
  patterns = WORKLOAD_PATTERNS,
  maxEntries = 500,
  seed = DEFAULT_SEED,
  warmupRuns = 2,
  repetitions = 5,
  payloadBytes = 64,
  outputDir = DEFAULT_OUTPUT_DIR,
  writeFiles = true,
  quiet = false,
} = {}) {
  const cacheConfig = {
    maxEntries,
    maxBytes: Infinity,
    defaultTtlMs: null,
  };

  const comparisons = [];

  for (const operationCount of operationCounts) {
    for (let pIdx = 0; pIdx < patterns.length; pIdx += 1) {
      const pattern = patterns[pIdx];
      const datasetSeed = (seed + operationCount + pIdx * 101) | 0;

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
            `Validating & benchmarking ${policy} | workload=${pattern} | ops=${operationCount}...`
          );
        }

        // Gate: verify 100% behavioral equivalence before recording any timing
        const verifiedStats = verifyPairEquivalence(
          NaiveClass,
          OptimizedClass,
          operations,
          cacheConfig
        );

        const naiveMetrics = measureImplementation(NaiveClass, operations, cacheConfig, {
          warmupRuns,
          repetitions,
        });
        const optimizedMetrics = measureImplementation(OptimizedClass, operations, cacheConfig, {
          warmupRuns,
          repetitions,
        });

        const speedupFactor =
          optimizedMetrics.medianExecutionTimeMs > 0
            ? Number(
                (
                  naiveMetrics.medianExecutionTimeMs / optimizedMetrics.medianExecutionTimeMs
                ).toFixed(2)
              )
            : 0;

        comparisons.push({
          operationCount,
          pattern,
          policy,
          datasetSeed,
          correctnessVerified: true,
          datasetCounts: metadata.counts,
          uniqueKeyCount: metadata.uniqueKeyCount,
          naive: naiveMetrics,
          optimized: optimizedMetrics,
          speedupFactor,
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

  const report = {
    generatedAt: new Date().toISOString(),
    environment: collectEnvironmentInfo(),
    config: {
      operationCounts,
      patterns,
      policies: POLICY_PAIRS.map((p) => p.policy),
      maxEntries,
      seed,
      warmupRuns,
      repetitions,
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
