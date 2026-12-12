import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LFUCache } from '../src/cache/LFUCache.js';

describe('LFUCache', () => {
  it('evicts the lowest-frequency entry and breaks ties by LRU', () => {
    const cache = new LFUCache({ maxEntries: 3 });

    // Insert A, B, C (all freq = 1)
    cache.put('A', 'val-A');
    cache.put('B', 'val-B');
    cache.put('C', 'val-C');

    // Build distinct frequencies: A -> 3, B -> 2, C -> 1
    assert.equal(cache.get('A'), 'val-A');
    assert.equal(cache.get('A'), 'val-A');
    assert.equal(cache.get('B'), 'val-B');

    // Insert D (freq = 1) -> must evict C (lowest freq = 1)
    cache.put('D', 'val-D');
    assert.equal(cache.get('C'), undefined);
    assert.equal(cache.get('A'), 'val-A'); // freq -> 4
    assert.equal(cache.get('B'), 'val-B'); // freq -> 3
    assert.equal(cache.get('D'), 'val-D'); // freq -> 2

    // Now frequencies: D=2, B=3, A=4. Insert E -> evicts D (lowest freq = 2)
    cache.put('E', 'val-E');
    assert.equal(cache.get('D'), undefined);
    assert.equal(cache.get('E'), 'val-E');
  });

  it('breaks equal-frequency ties using Least Recently Used (LRU)', () => {
    const cache = new LFUCache({ maxEntries: 3 });

    cache.put('A', 1); // freq 1
    cache.put('B', 2); // freq 1
    cache.put('C', 3); // freq 1

    // Elevate all three to freq 2 in order: B, then C, then A
    // Within freq=2 bucket (LRU -> MRU): B, C, A
    assert.equal(cache.get('B'), 2);
    assert.equal(cache.get('C'), 3);
    assert.equal(cache.get('A'), 1);

    // Insert D -> all existing keys have freq=2; B is LRU among them and must be evicted
    cache.put('D', 4);
    assert.equal(cache.get('B'), undefined);
    assert.equal(cache.get('C'), 3);
    assert.equal(cache.get('A'), 1);
    assert.equal(cache.get('D'), 4);
  });

  it('maintains O(1) minFrequency across large frequency gaps and deletions', () => {
    const cache = new LFUCache({ maxEntries: 2 });

    cache.put('hot', 'payload');
    for (let i = 0; i < 50; i += 1) {
      assert.equal(cache.get('hot'), 'payload');
    }
    assert.equal(cache.minFrequency, 51);

    cache.put('cold', 'temp');
    assert.equal(cache.minFrequency, 1);

    // Deleting the sole freq=1 entry immediately restores minFrequency to 51 in O(1)
    assert.equal(cache.delete('cold'), true);
    assert.equal(cache.minFrequency, 51);

    cache.put('new1', 'v1');
    assert.equal(cache.minFrequency, 1);

    // Eviction must drop 'new1' (freq 1), preserving 'hot' (freq 51)
    cache.put('new2', 'v2');
    assert.equal(cache.get('new1'), undefined);
    assert.equal(cache.get('hot'), 'payload');
    assert.equal(cache.get('new2'), 'v2');
  });

  it('enforces maxBytes across multiple frequency buckets', () => {
    const cache = new LFUCache({ maxEntries: 10, maxBytes: 12 });

    cache.put('a', '1234'); // 4B, freq 1
    cache.put('b', '1234'); // 4B, freq 1
    cache.put('c', '1234'); // 4B, freq 1

    cache.get('b'); // freq 2
    cache.get('c'); // freq 2
    cache.get('c'); // freq 3

    // Insert 8B item -> must evict 'a' (freq 1, 4B) and then 'b' (freq 2, 4B), keeping 'c' (freq 3, 4B)
    assert.equal(cache.put('d', '12345678'), true);
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('c'), '1234');
    assert.equal(cache.get('d'), '12345678');
    assert.equal(cache.getStats().currentBytes, 12);
    assert.equal(cache.getStats().evictions, 2);

    // Updating 'd' to 10B must evict 'c' without dropping 'd'
    assert.equal(cache.put('d', '1234567890'), true);
    assert.equal(cache.get('c'), undefined);
    assert.equal(cache.get('d'), '1234567890');
    assert.equal(cache.getStats().currentBytes, 10);
  });

  it('handles TTL expiration, pruneExpired(), and clear()', () => {
    let clock = 0;
    const cache = new LFUCache({
      maxEntries: 4,
      defaultTtlMs: 1000,
      now: () => clock,
    });

    cache.put('a', 'alpha');
    cache.get('a'); // freq 2
    cache.put('b', 'beta', { ttlMs: 300 }); // expires at 300

    clock = 300;
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.getStats().expirations, 1);
    assert.equal(cache.minFrequency, 2);

    clock = 1000;
    assert.equal(cache.pruneExpired(), 1);
    assert.equal(cache.size, 0);
    assert.equal(cache.minFrequency, 0);
    assert.equal(cache.getStats().currentBytes, 0);

    cache.put('z', 'zeta');
    cache.clear({ resetStats: true });
    assert.equal(cache.size, 0);
    assert.equal(cache.getStats().hits, 0);
    assert.equal(cache.getStats().misses, 0);
  });
});
