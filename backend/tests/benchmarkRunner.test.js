import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FIFOCache } from '../src/cache/FIFOCache.js';
import { LRUCache } from '../src/cache/LRUCache.js';
import {
  verifyPairEquivalence,
  runBenchmarks,
} from '../src/benchmark/benchmarkRunner.js';

describe('Phase 5: Benchmark Runner & Correctness Gate', () => {
  it('refuses to pass correctness gate when two implementations behave differently', () => {
    const ops = [
      { type: 'PUT', key: 'a', value: '1', sizeBytes: 1 },
      { type: 'PUT', key: 'b', value: '2', sizeBytes: 1 },
      { type: 'GET', key: 'a' },
      { type: 'PUT', key: 'c', value: '3', sizeBytes: 1 },
      { type: 'GET', key: 'a' },
    ];

    // FIFO evicts 'a' whereas LRU evicts 'b' -> correctness gate must throw
    assert.throws(
      () => verifyPairEquivalence(FIFOCache, LRUCache, ops, { maxEntries: 2 }),
      /Correctness validation failed/
    );
  });

  it('verifies complete final entry fields (value, sizeBytes, accessCount, expiresAt)', () => {
    class MockCacheA {
      getEntries() {
        return [{ key: 'k1', value: 'v1', sizeBytes: 2, accessCount: 1, expiresAt: null }];
      }
      getStats() {
        return { hits: 0, misses: 0, entries: 1, currentBytes: 2 };
      }
    }
    class MockCacheB {
      getEntries() {
        return [{ key: 'k1', value: 'v1', sizeBytes: 2, accessCount: 2, expiresAt: null }];
      }
      getStats() {
        return { hits: 0, misses: 0, entries: 1, currentBytes: 2 };
      }
    }

    assert.throws(
      () => verifyPairEquivalence(MockCacheA, MockCacheB, [], { maxEntries: 5 }),
      /accessCount/
    );
  });

  it('supports multiple capacities, alternating order, small-workload batching, and consistent median-delta heap metrics', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcache-bench-'));
    try {
      const { report, outputFiles } = runBenchmarks({
        capacities: [30, 100],
        operationCounts: [1000],
        patterns: ['high-hit', 'mixed'],
        warmupRuns: 2,
        repetitions: 3,
        smallWorkloadBatchCount: 4,
        outputDir: tempDir,
        writeFiles: true,
        quiet: true,
      });

      // 2 capacities * 1 opCount * 2 patterns * 3 policies = 12 comparisons
      assert.equal(report.comparisons.length, 12);
      assert.equal(report.config.alternatingOrder, true);
      assert.deepEqual(report.config.capacities, [30, 100]);

      for (const comp of report.comparisons) {
        assert.equal(comp.correctnessVerified, true);
        assert.equal(comp.batchCount, 4);
        assert.equal(comp.measuredOpsPerSample, 4000);
        assert.deepEqual(comp.executionOrder, [
          'naive-first',
          'optimized-first',
          'naive-first',
        ]);

        assert.equal(comp.naive.rawSampleDurationsMs.length, 3);
        assert.equal(comp.optimized.rawSampleDurationsMs.length, 3);
        assert.ok(comp.naive.medianExecutionTimeMs >= 0);
        assert.ok(comp.optimized.medianExecutionTimeMs >= 0);

        // Median-delta repetition ensures After - Before === Delta
        assert.equal(
          comp.naive.memory.medianHeapAfterBytes - comp.naive.memory.medianHeapBeforeBytes,
          comp.naive.memory.medianHeapDeltaBytes
        );
        assert.equal(
          comp.optimized.memory.medianHeapAfterBytes - comp.optimized.memory.medianHeapBeforeBytes,
          comp.optimized.memory.medianHeapDeltaBytes
        );
      }

      assert.ok(fs.existsSync(outputFiles.jsonPath));
      assert.ok(fs.existsSync(outputFiles.mdPath));

      const md = fs.readFileSync(outputFiles.mdPath, 'utf8');
      assert.ok(md.includes('SmartCache Performance Benchmark Report'));
      assert.ok(md.includes('Median-Delta Repetition'));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
