import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { FIFOCache } from '../src/cache/FIFOCache.js';
import { LRUCache } from '../src/cache/LRUCache.js';
import { LFUCache } from '../src/cache/LFUCache.js';

import { NaiveFIFOCache } from '../src/benchmark/naive/NaiveFIFOCache.js';
import { NaiveLRUCache } from '../src/benchmark/naive/NaiveLRUCache.js';
import { NaiveLFUCache } from '../src/benchmark/naive/NaiveLFUCache.js';

const POLICY_PAIRS = [
  { name: 'FIFO', NaiveClass: NaiveFIFOCache, OptimizedClass: FIFOCache },
  { name: 'LRU', NaiveClass: NaiveLRUCache, OptimizedClass: LRUCache },
  { name: 'LFU', NaiveClass: NaiveLFUCache, OptimizedClass: LFUCache },
];

/**
 * Simple deterministic Mulberry32 PRNG for reproducible operation sequences.
 */
function createSeededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeEntries(entries) {
  return entries.map((e) => ({
    key: e.key,
    value: Buffer.isBuffer(e.value) ? e.value.toString('hex') : e.value,
    sizeBytes: e.sizeBytes,
    expiresAt: e.expiresAt,
    createdAt: e.createdAt,
    lastAccessedAt: e.lastAccessedAt,
    accessCount: e.accessCount,
    ...(e.freq !== undefined ? { freq: e.freq } : {}),
  }));
}

function assertCachesEquivalent(naive, optimized, context = '') {
  const prefix = context ? `[${context}] ` : '';
  assert.equal(naive.size, optimized.size, `${prefix}size mismatch`);
  assert.deepEqual(naive.getStats(), optimized.getStats(), `${prefix}stats mismatch`);
  assert.deepEqual(
    normalizeEntries(naive.getEntries()),
    normalizeEntries(optimized.getEntries()),
    `${prefix}entries/order mismatch`
  );
  if (typeof optimized.minFrequency === 'number') {
    assert.equal(
      naive.minFrequency,
      optimized.minFrequency,
      `${prefix}minFrequency mismatch`
    );
  }
}

describe('Phase 3: Naive vs Optimized Cache Correctness Equivalence', () => {
  it('NaiveFIFOCache matches FIFOCache eviction order and ignores access order', () => {
    let clock = 1000;
    const opts = { maxEntries: 3, now: () => clock };
    const naive = new NaiveFIFOCache(opts);
    const opt = new FIFOCache(opts);

    const ops = [
      () => ['put A', naive.put('A', '1'), opt.put('A', '1')],
      () => ['put B', naive.put('B', '2'), opt.put('B', '2')],
      () => ['put C', naive.put('C', '3'), opt.put('C', '3')],
      () => ['get A', naive.get('A'), opt.get('A')],
      () => ['put D', naive.put('D', '4'), opt.put('D', '4')],
      () => ['get A after evict', naive.get('A'), opt.get('A')],
      () => ['put B update', naive.put('B', '2b'), opt.put('B', '2b')],
      () => ['put E', naive.put('E', '5'), opt.put('E', '5')],
      () => ['get B after evict', naive.get('B'), opt.get('B')],
      () => ['get C', naive.get('C'), opt.get('C')],
    ];

    for (const op of ops) {
      clock += 10;
      const [label, nRes, oRes] = op();
      assert.equal(nRes, oRes, `FIFO ${label} return mismatch`);
      assertCachesEquivalent(naive, opt, `FIFO ${label}`);
    }

    assert.deepEqual(
      opt.getEntries().map((e) => e.key),
      ['C', 'D', 'E']
    );
  });

  it('NaiveLRUCache matches LRUCache recency promotion and eviction order', () => {
    let clock = 2000;
    const opts = { maxEntries: 3, now: () => clock };
    const naive = new NaiveLRUCache(opts);
    const opt = new LRUCache(opts);

    const ops = [
      () => ['put A', naive.put('A', '1'), opt.put('A', '1')],
      () => ['put B', naive.put('B', '2'), opt.put('B', '2')],
      () => ['put C', naive.put('C', '3'), opt.put('C', '3')],
      () => ['get A (promote MRU)', naive.get('A'), opt.get('A')],
      () => ['put D (evicts B)', naive.put('D', '4'), opt.put('D', '4')],
      () => ['get B (miss)', naive.get('B'), opt.get('B')],
      () => ['put C update (promote MRU)', naive.put('C', '3b'), opt.put('C', '3b')],
      () => ['put E (evicts A)', naive.put('E', '5'), opt.put('E', '5')],
      () => ['get A (miss)', naive.get('A'), opt.get('A')],
      () => ['get C (hit)', naive.get('C'), opt.get('C')],
    ];

    for (const op of ops) {
      clock += 10;
      const [label, nRes, oRes] = op();
      assert.equal(nRes, oRes, `LRU ${label} return mismatch`);
      assertCachesEquivalent(naive, opt, `LRU ${label}`);
    }

    assert.deepEqual(
      opt.getEntries().map((e) => e.key),
      ['C', 'E', 'D']
    );
  });

  it('NaiveLFUCache matches LFUCache frequency tracking and LRU tie-breaking', () => {
    let clock = 3000;
    const opts = { maxEntries: 3, now: () => clock };
    const naive = new NaiveLFUCache(opts);
    const opt = new LFUCache(opts);

    const ops = [
      () => ['put A', naive.put('A', '1'), opt.put('A', '1')],
      () => ['put B', naive.put('B', '2'), opt.put('B', '2')],
      () => ['put C', naive.put('C', '3'), opt.put('C', '3')],
      // Elevate all to freq 2 in order B, C, A (same timestamp to test tie-breaking!)
      () => ['get B', naive.get('B'), opt.get('B')],
      () => ['get C', naive.get('C'), opt.get('C')],
      () => ['get A', naive.get('A'), opt.get('A')],
      // All have freq=2; B is LRU among ties and must be evicted when D arrives
      () => ['put D', naive.put('D', '4'), opt.put('D', '4')],
      () => ['get B (miss)', naive.get('B'), opt.get('B')],
      // Elevate D to freq 2, A to freq 3
      () => ['get D', naive.get('D'), opt.get('D')],
      () => ['get A', naive.get('A'), opt.get('A')],
      // Update C -> freq 3
      () => ['put C update', naive.put('C', '3b'), opt.put('C', '3b')],
      // Insert E -> evicts D (lowest freq=2)
      () => ['put E', naive.put('E', '5'), opt.put('E', '5')],
    ];

    for (const op of ops) {
      // Intentionally keep clock constant on some steps so tie-breaking cannot rely on timestamps
      const [label, nRes, oRes] = op();
      assert.equal(nRes, oRes, `LFU ${label} return mismatch`);
      assertCachesEquivalent(naive, opt, `LFU ${label}`);
    }
  });

  for (const { name, NaiveClass, OptimizedClass } of POLICY_PAIRS) {
    describe(`${name}: shared constraints, TTL, deletions, and clear()`, () => {
      it('matches maxBytes enforcement, oversized rejections, and size-growing updates', () => {
        let clock = 100;
        const opts = { maxEntries: 10, maxBytes: 12, now: () => clock };
        const naive = new NaiveClass(opts);
        const opt = new OptimizedClass(opts);

        assert.equal(naive.put('a', '1234'), opt.put('a', '1234')); // 4B
        assert.equal(naive.put('b', '1234'), opt.put('b', '1234')); // 4B
        assert.equal(naive.put('c', '1234'), opt.put('c', '1234')); // 4B -> 12B
        assertCachesEquivalent(naive, opt, `${name} initial maxBytes`);

        // Touch 'a' so LRU/LFU promote it while FIFO keeps order
        clock += 5;
        assert.equal(naive.get('a'), opt.get('a'));

        // Insert 8B item -> must evict two 4B items
        clock += 5;
        assert.equal(naive.put('d', '12345678'), opt.put('d', '12345678'));
        assertCachesEquivalent(naive, opt, `${name} multi-evict`);

        // Oversized item (> 12B) rejected identically
        assert.equal(naive.put('too-big', '1234567890123'), opt.put('too-big', '1234567890123'));
        assertCachesEquivalent(naive, opt, `${name} oversized`);

        // Update existing key with Buffer growing to 10B -> evicts other entry, never drops self
        const remainingKey = opt.getEntries()[0].key;
        const buf10 = Buffer.alloc(10, 'z');
        assert.equal(naive.put(remainingKey, buf10), opt.put(remainingKey, buf10));
        assert.equal(naive.has(remainingKey), true);
        assertCachesEquivalent(naive, opt, `${name} update grow`);

        // Oversized update to existing key removes stale entry and returns false
        assert.equal(
          naive.put(remainingKey, Buffer.alloc(20, 'x')),
          opt.put(remainingKey, Buffer.alloc(20, 'x'))
        );
        assert.equal(naive.has(remainingKey), false);
        assertCachesEquivalent(naive, opt, `${name} oversized overwrite`);
      });

      it('matches controlled TTL expiration, has(), and pruneExpired()', () => {
        let clock = 5000;
        const opts = { maxEntries: 5, defaultTtlMs: 500, now: () => clock };
        const naive = new NaiveClass(opts);
        const opt = new OptimizedClass(opts);

        naive.put('short', 's1'); // expires 5500
        opt.put('short', 's1');

        clock = 5100;
        naive.put('medium', 'm1', { ttlMs: 1000 }); // expires 6100
        opt.put('medium', 'm1', { ttlMs: 1000 });
        naive.put('forever', 'f1', { ttlMs: null }); // never expires
        opt.put('forever', 'f1', { ttlMs: null });
        assertCachesEquivalent(naive, opt, `${name} ttl initial`);

        clock = 5499;
        assert.equal(naive.has('short'), opt.has('short'));
        assert.equal(naive.get('short'), opt.get('short'));

        // Exact boundary expiration at 5500
        clock = 5500;
        assert.equal(naive.get('short'), opt.get('short'));
        assert.equal(naive.has('short'), opt.has('short'));
        assertCachesEquivalent(naive, opt, `${name} ttl boundary`);

        // Re-inserting expired key behaves cleanly
        assert.equal(naive.put('medium', 'm2', { ttlMs: 200 }), opt.put('medium', 'm2', { ttlMs: 200 }));

        // Advance past medium expiration (5700) and pruneExpired()
        clock = 5700;
        assert.equal(naive.pruneExpired(), opt.pruneExpired());
        assertCachesEquivalent(naive, opt, `${name} pruneExpired`);
      });

      it('matches delete(), clear(), and zero-capacity behavior', () => {
        const opts = { maxEntries: 4, now: () => 50_000 };
        const naive = new NaiveClass(opts);
        const opt = new OptimizedClass(opts);

        naive.put('k1', 10);
        opt.put('k1', 10);
        naive.put('k2', 20);
        opt.put('k2', 20);
        naive.put('k3', 30);
        opt.put('k3', 30);

        assert.equal(naive.delete('k2'), opt.delete('k2'));
        assert.equal(naive.delete('missing'), opt.delete('missing'));
        assertCachesEquivalent(naive, opt, `${name} delete`);

        naive.clear({ resetStats: false });
        opt.clear({ resetStats: false });
        assertCachesEquivalent(naive, opt, `${name} clear keep stats`);

        naive.put('after', 99);
        opt.put('after', 99);
        naive.clear({ resetStats: true });
        opt.clear({ resetStats: true });
        assertCachesEquivalent(naive, opt, `${name} clear reset stats`);

        const zeroNaive = new NaiveClass({ maxEntries: 0 });
        const zeroOpt = new OptimizedClass({ maxEntries: 0 });
        assert.equal(zeroNaive.put('x', '1'), zeroOpt.put('x', '1'));
        assert.equal(zeroNaive.get('x'), zeroOpt.get('x'));
        assertCachesEquivalent(zeroNaive, zeroOpt, `${name} zero capacity`);
      });

      it('stays 100% equivalent across 500 randomized seeded mixed operations', () => {
        let clock = 10_000;
        const rng = createSeededRng(424242);
        const opts = {
          maxEntries: 12,
          maxBytes: 220,
          defaultTtlMs: 400,
          now: () => clock,
        };
        const naive = new NaiveClass(opts);
        const opt = new OptimizedClass(opts);

        const keySpace = Array.from({ length: 25 }, (_, i) => `key-${i}`);

        for (let step = 0; step < 500; step += 1) {
          // Advance clock periodically so TTL expirations mix naturally with evictions
          if (step % 5 === 0) {
            clock += 45;
          }

          const roll = rng();
          const key = keySpace[Math.floor(rng() * keySpace.length)];

          if (roll < 0.5) {
            const nVal = naive.get(key);
            const oVal = opt.get(key);
            assert.equal(nVal, oVal, `${name} step ${step} get(${key})`);
          } else if (roll < 0.88) {
            const payloadLen = 8 + Math.floor(rng() * 32);
            const val = `${key}:${'x'.repeat(payloadLen)}`;
            const ttlChoice = rng() < 0.2 ? { ttlMs: 150 } : {};
            const nPut = naive.put(key, val, ttlChoice);
            const oPut = opt.put(key, val, ttlChoice);
            assert.equal(nPut, oPut, `${name} step ${step} put(${key})`);
          } else if (roll < 0.96) {
            const nDel = naive.delete(key);
            const oDel = opt.delete(key);
            assert.equal(nDel, oDel, `${name} step ${step} delete(${key})`);
          } else {
            const nPrune = naive.pruneExpired();
            const oPrune = opt.pruneExpired();
            assert.equal(nPrune, oPrune, `${name} step ${step} pruneExpired()`);
          }

          assertCachesEquivalent(naive, opt, `${name} step ${step}`);
        }
      });
    });
  }
});
