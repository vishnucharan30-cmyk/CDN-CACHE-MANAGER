import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FIFOCache } from '../src/cache/FIFOCache.js';

describe('FIFOCache', () => {
  it('follows deterministic FIFO eviction sequence and ignores access order on get()', () => {
    const cache = new FIFOCache({ maxEntries: 3 });

    // Spec-style deterministic sequence: A, B, C, get(A), D, get(A), get(B), E
    assert.equal(cache.put('A', 'val-A'), true);
    assert.equal(cache.put('B', 'val-B'), true);
    assert.equal(cache.put('C', 'val-C'), true);

    // Accessing A must NOT change FIFO insertion order [A, B, C]
    assert.equal(cache.get('A'), 'val-A');

    // Inserting D evicts oldest inserted key A -> [B, C, D]
    assert.equal(cache.put('D', 'val-D'), true);
    assert.equal(cache.get('A'), undefined);
    assert.equal(cache.get('B'), 'val-B');
    assert.equal(cache.get('C'), 'val-C');
    assert.equal(cache.get('D'), 'val-D');

    // Inserting E evicts B -> [C, D, E]
    assert.equal(cache.put('E', 'val-E'), true);
    assert.equal(cache.get('B'), undefined);
    assert.deepEqual(
      cache.getEntries().map((e) => e.key),
      ['C', 'D', 'E']
    );

    const stats = cache.getStats();
    assert.equal(stats.policy, 'FIFO');
    assert.equal(stats.entries, 3);
    assert.equal(stats.hits, 4);
    assert.equal(stats.misses, 2);
    assert.equal(stats.evictions, 2);
    assert.equal(stats.insertions, 5);
  });

  it('preserves insertion order when updating an existing key', () => {
    const cache = new FIFOCache({ maxEntries: 2 });
    cache.put('A', 'v1');
    cache.put('B', 'v1');

    // Updating A does not move it behind B in FIFO
    cache.put('A', 'v2');
    assert.equal(cache.get('A'), 'v2');

    // Inserting C still evicts A first
    cache.put('C', 'v1');
    assert.equal(cache.get('A'), undefined);
    assert.equal(cache.get('B'), 'v1');
    assert.equal(cache.get('C'), 'v1');
  });

  it('enforces maxBytes storage limit and rejects oversized entries', () => {
    const cache = new FIFOCache({ maxEntries: 10, maxBytes: 10 });

    assert.equal(cache.put('k1', '1234'), true); // 4B
    assert.equal(cache.put('k2', '1234'), true); // 4B -> total 8B
    assert.equal(cache.getStats().currentBytes, 8);

    // Inserting 6B requires evicting k1 (4B), leaving k2 (4B) + k3 (6B) = 10B
    assert.equal(cache.put('k3', '123456'), true);
    assert.equal(cache.get('k1'), undefined);
    assert.equal(cache.get('k2'), '1234');
    assert.equal(cache.get('k3'), '123456');
    assert.equal(cache.getStats().currentBytes, 10);

    // Oversized single entry (> 10B) is rejected without destroying valid entries
    assert.equal(cache.put('huge', '12345678901'), false);
    assert.equal(cache.get('k2'), '1234');
    assert.equal(cache.get('k3'), '123456');

    // Updating k2 to 8B evicts k3 (6B) rather than dropping k2
    assert.equal(cache.put('k2', '12345678'), true);
    assert.equal(cache.get('k2'), '12345678');
    assert.equal(cache.get('k3'), undefined);
    assert.equal(cache.getStats().currentBytes, 8);
  });

  it('handles TTL expiration lazily and via pruneExpired()', () => {
    let clock = 1000;
    const cache = new FIFOCache({
      maxEntries: 5,
      defaultTtlMs: 500,
      now: () => clock,
    });

    cache.put('short', 'abc'); // expires at 1500
    cache.put('long', 'defg', { ttlMs: 2000 }); // expires at 3000
    cache.put('forever', 'hi', { ttlMs: null }); // never expires

    clock = 1499;
    assert.equal(cache.get('short'), 'abc');

    clock = 1500;
    assert.equal(cache.get('short'), undefined);
    assert.equal(cache.has('short'), false);
    assert.equal(cache.get('long'), 'defg');
    assert.equal(cache.get('forever'), 'hi');

    clock = 3100;
    const pruned = cache.pruneExpired();
    assert.equal(pruned, 1);
    assert.equal(cache.size, 1);
    assert.equal(cache.get('forever'), 'hi');

    const stats = cache.getStats();
    assert.equal(stats.expirations, 2);
    assert.equal(stats.evictions, 0);
  });

  it('supports delete(), clear(), and Buffer byte sizing', () => {
    const cache = new FIFOCache({ maxEntries: 5, maxBytes: 100 });
    const buf = Buffer.from('hello world'); // 11 bytes

    cache.put('asset', buf);
    assert.equal(cache.getStats().currentBytes, 11);
    assert.equal(Buffer.isBuffer(cache.get('asset')), true);

    assert.equal(cache.delete('asset'), true);
    assert.equal(cache.delete('missing'), false);
    assert.equal(cache.size, 0);
    assert.equal(cache.getStats().currentBytes, 0);
    assert.equal(cache.getStats().deletions, 1);

    cache.put('x', { ok: true });
    cache.clear({ resetStats: true });
    assert.equal(cache.size, 0);
    assert.equal(cache.getStats().requests, 0);
    assert.equal(cache.getStats().currentBytes, 0);
  });
});
