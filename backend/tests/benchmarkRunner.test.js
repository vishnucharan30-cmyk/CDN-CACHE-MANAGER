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

  it('runs paired benchmarks, computes median metrics, and writes JSON + Markdown reports', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcache-bench-'));
    try {
      const { report, outputFiles } = runBenchmarks({
        operationCounts: [200],
        patterns: ['high-hit', 'mixed'],
        maxEntries: 30,
        warmupRuns: 1,
        repetitions: 2,
        outputDir: tempDir,
        writeFiles: true,
        quiet: true,
      });

      assert.equal(report.comparisons.length, 6); // 1 size * 2 patterns * 3 policies
      for (const comp of report.comparisons) {
        assert.equal(comp.correctnessVerified, true);
        assert.ok(comp.naive.medianExecutionTimeMs >= 0);
        assert.ok(comp.optimized.medianExecutionTimeMs >= 0);
        assert.ok(comp.naive.rawDurationsMs.length === 2);
        assert.ok(comp.optimized.rawDurationsMs.length === 2);
        assert.ok(comp.cacheOutcome.hits + comp.cacheOutcome.misses >= 0);
      }

      assert.ok(fs.existsSync(outputFiles.jsonPath));
      assert.ok(fs.existsSync(outputFiles.mdPath));

      const parsed = JSON.parse(fs.readFileSync(outputFiles.jsonPath, 'utf8'));
      assert.equal(parsed.comparisons.length, 6);
      const md = fs.readFileSync(outputFiles.mdPath, 'utf8');
      assert.ok(md.includes('SmartCache Performance Benchmark Report'));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
