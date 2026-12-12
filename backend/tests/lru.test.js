import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LRUCache } from '../src/cache/LRUCache.js';

describe('LRUCache', () => {
  it('follows deterministic LRU eviction sequence and promotes accessed entries to MRU', () => {
    const cache = new LRUCache({ maxEntries: 3 });

    // Deterministic sequence: put(A), put(B), put(C), get(A), put(D), get(B), get(A), put(E)
    cache.put('A', 'val-A');
    cache.put('B', 'val-B');
    cache.put('C', 'val-C');

    // Access A -> MRU order becomes [A, C, B] (B is LRU)
    assert.equal(cache.get('A'), 'val-A');

    // Insert D -> evicts B (LRU), order becomes [D, A, C]
    cache.put('D', 'val-D');
    assert.equal(cache.get('B'), undefined);
    assert.equal(cache.get('A'), 'val-A'); // order becomes [A, D, C]

    // Insert E -> evicts C (LRU), order becomes [E, A, D]
    cache.put('E', 'val-E');
    assert.equal(cache.get('C'), undefined);
    assert.deepEqual(
      cache.getEntries().map((e) => e.key),
      ['E', 'A', 'D']
    );

    const stats = cache.getStats();
    assert.equal(stats.policy, 'LRU');
    assert.equal(stats.entries, 3);
    assert.equal(stats.hits, 2);
    assert.equal(stats.misses, 2);
    assert.equal(stats.hitRate, 0.5);
    assert.equal(stats.evictions, 2);
  });

  it('promotes existing key to MRU on put() update', () => {
    const cache = new LRUCache({ maxEntries: 2 });
    cache.put('A', 1);
    cache.put('B', 2);

    // Updating A promotes A to MRU, making B the LRU
    cache.put('A', 10);
    cache.put('C', 3);

    assert.equal(cache.get('B'), undefined);
    assert.equal(cache.get('A'), 10);
    assert.equal(cache.get('C'), 3);
  });

  it('enforces maxBytes with multi-item eviction and rejects oversized payloads', () => {
    const cache = new LRUCache({ maxEntries: 10, maxBytes: 12 });

    cache.put('a', '1234'); // 4B
    cache.put('b', '1234'); // 4B
    cache.put('c', '1234'); // 4B -> total 12B

    // Touch 'a' so LRU->MRU order is b, c, a
    assert.equal(cache.get('a'), '1234');

    // Insert 8B item -> must evict both 'b' and 'c' (4+4=8B) to leave 'a' (4B) + 'd' (8B) = 12B
    assert.equal(cache.put('d', '12345678'), true);
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('c'), undefined);
    assert.equal(cache.get('a'), '1234');
    assert.equal(cache.get('d'), '12345678');
    assert.equal(cache.getStats().currentBytes, 12);
    assert.equal(cache.getStats().evictions, 2);

    // Oversized item (> 12B) is rejected
    assert.equal(cache.put('too-big', '1234567890123'), false);
    assert.equal(cache.size, 2);
  });

  it('handles TTL expiration without counting expired removals as capacity evictions', () => {
    let clock = 5000;
    const cache = new LRUCache({
      maxEntries: 2,
      defaultTtlMs: 100,
      now: () => clock,
    });

    cache.put('k1', 'v1'); // expires 5100
    clock = 5050;
    cache.put('k2', 'v2'); // expires 5150

    // Advance past k1 expiration; inserting k3 triggers removal of expired k1 as expiration
    clock = 5100;
    cache.put('k3', 'v3');

    assert.equal(cache.get('k1'), undefined); // miss
    assert.equal(cache.get('k2'), 'v2');
    assert.equal(cache.get('k3'), 'v3');

    const stats = cache.getStats();
    assert.equal(stats.expirations, 1);
    assert.equal(stats.evictions, 0);

    clock = 5300;
    assert.equal(cache.pruneExpired(), 2);
    assert.equal(cache.size, 0);
    assert.equal(cache.getStats().currentBytes, 0);
  });

  it('supports delete(), clear(), and zero capacity edge case', () => {
    const cache = new LRUCache({ maxEntries: 3 });
    cache.put('x', '1');
    cache.put('y', '2');
    assert.equal(cache.delete('x'), true);
    assert.equal(cache.delete('x'), false);
    assert.equal(cache.size, 1);

    cache.clear({ resetStats: true });
    assert.equal(cache.size, 0);
    assert.equal(cache.getStats().deletions, 0);

    const zeroCache = new LRUCache({ maxEntries: 0 });
    assert.equal(zeroCache.put('a', '1'), false);
    assert.equal(zeroCache.get('a'), undefined);
  });
});
