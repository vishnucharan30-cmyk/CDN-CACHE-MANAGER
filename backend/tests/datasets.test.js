import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SEED,
  DATASET_SIZES,
  WORKLOAD_PATTERNS,
  generateDataset,
} from '../src/benchmark/datasets/generateDatasets.js';

function assertValidOperations(operations) {
  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];
    assert.ok(
      op.type === 'GET' || op.type === 'PUT' || op.type === 'DELETE',
      `Invalid operation type at index ${i}: ${op.type}`
    );
    assert.equal(typeof op.key, 'string');
    assert.ok(op.key.length > 0, `Empty key at index ${i}`);

    if (op.type === 'PUT') {
      assert.equal(typeof op.value, 'string');
      assert.equal(typeof op.sizeBytes, 'number');
      assert.ok(op.sizeBytes > 0, `Invalid sizeBytes at index ${i}`);
    }
  }
}

function topKShare(operations, k) {
  const freq = new Map();
  for (const op of operations) {
    freq.set(op.key, (freq.get(op.key) || 0) + 1);
  }
  const sorted = [...freq.values()].sort((a, b) => b - a);
  return sorted.slice(0, k).reduce((sum, n) => sum + n, 0) / operations.length;
}

describe('Phase 4: Deterministic Benchmark Dataset Generator', () => {
  it('produces identical datasets when given the same seed and configuration', () => {
    for (const pattern of WORKLOAD_PATTERNS) {
      const first = generateDataset({
        pattern,
        operationCount: DATASET_SIZES.small,
        seed: DEFAULT_SEED,
        capacityHint: 100,
      });
      const second = generateDataset({
        pattern,
        operationCount: DATASET_SIZES.small,
        seed: DEFAULT_SEED,
        capacityHint: 100,
      });

      assert.deepEqual(first.metadata, second.metadata);
      assert.deepEqual(first.operations, second.operations);
    }
  });

  it('produces different datasets when given different seeds', () => {
    for (const pattern of WORKLOAD_PATTERNS) {
      const dsA = generateDataset({
        pattern,
        operationCount: DATASET_SIZES.small,
        seed: 1001,
        capacityHint: 100,
      });
      const dsB = generateDataset({
        pattern,
        operationCount: DATASET_SIZES.small,
        seed: 2002,
        capacityHint: 100,
      });

      assert.notDeepEqual(dsA.operations, dsB.operations);
    }
  });

  it('generates exact operation counts for 1,000, 10,000, and 100,000 operations', () => {
    const expectedCounts = [
      DATASET_SIZES.small,
      DATASET_SIZES.medium,
      DATASET_SIZES.large,
    ];

    for (const operationCount of expectedCounts) {
      const dataset = generateDataset({
        pattern: 'mixed',
        operationCount,
        seed: DEFAULT_SEED,
        capacityHint: 100,
      });

      assert.equal(dataset.operations.length, operationCount);
      assert.equal(dataset.metadata.operationCount, operationCount);
      const { GET, PUT, DELETE } = dataset.metadata.counts;
      assert.equal(GET + PUT + DELETE, operationCount);
    }
  });

  it('produces only valid GET, PUT, and DELETE operations across all patterns', () => {
    for (const pattern of WORKLOAD_PATTERNS) {
      const dataset = generateDataset({
        pattern,
        operationCount: DATASET_SIZES.medium,
        seed: DEFAULT_SEED,
        capacityHint: 100,
      });
      assertValidOperations(dataset.operations);
      assert.ok(dataset.metadata.counts.GET > 0);
      assert.ok(dataset.metadata.counts.PUT > 0);
      assert.ok(dataset.metadata.counts.DELETE > 0);
    }
  });

  it('exhibits intended workload pattern characteristics (high-hit, high-miss, mixed)', () => {
    const count = DATASET_SIZES.medium;
    const capacityHint = 100;

    const highHit = generateDataset({
      pattern: 'high-hit',
      operationCount: count,
      seed: DEFAULT_SEED,
      capacityHint,
    });
    const highMiss = generateDataset({
      pattern: 'high-miss',
      operationCount: count,
      seed: DEFAULT_SEED,
      capacityHint,
    });
    const mixed = generateDataset({
      pattern: 'mixed',
      operationCount: count,
      seed: DEFAULT_SEED,
      capacityHint,
    });

    // High-hit concentrates >85% of traffic within capacityHint hot keys
    const hotKeyOps = highHit.operations.filter((op) => op.key.startsWith('hot-')).length;
    assert.ok(hotKeyOps / count >= 0.85, `Expected >=85% hot-key share, got ${hotKeyOps / count}`);
    assert.ok(highHit.metadata.counts.GET / count >= 0.75);

    const highHitTopShare = topKShare(highHit.operations, capacityHint);
    const mixedTopShare = topKShare(mixed.operations, capacityHint);
    const highMissTopShare = topKShare(highMiss.operations, capacityHint);

    assert.ok(highHitTopShare >= 0.85, `Expected high-hit top-K share >= 0.85, got ${highHitTopShare}`);
    assert.ok(
      mixedTopShare > highMissTopShare && mixedTopShare < highHitTopShare,
      `Expected mixed top-K share (${mixedTopShare}) strictly between high-miss (${highMissTopShare}) and high-hit (${highHitTopShare})`
    );
    assert.ok(highMissTopShare <= 0.15, `Expected high-miss top-K share <= 0.15, got ${highMissTopShare}`);

    // High-miss spans a much larger unique key universe and higher PUT ratio for evictions
    assert.ok(
      highMiss.metadata.uniqueKeyCount > mixed.metadata.uniqueKeyCount,
      'high-miss should touch more unique keys than mixed'
    );
    assert.ok(
      mixed.metadata.uniqueKeyCount > highHit.metadata.uniqueKeyCount,
      'mixed should touch more unique keys than high-hit'
    );
    assert.ok(highMiss.metadata.counts.PUT / count >= 0.3);
  });

  it('rejects invalid dataset configurations', () => {
    assert.throws(() => generateDataset({ pattern: 'unknown' }), RangeError);
    assert.throws(() => generateDataset({ operationCount: 0 }), RangeError);
    assert.throws(() => generateDataset({ seed: 1.5 }), TypeError);
    assert.throws(() => generateDataset({ capacityHint: 0 }), RangeError);
  });
});
