import {
  normalizeCacheOptions,
  resolveSizeBytes,
  resolveExpiresAt,
  isExpired,
} from '../../cache/cacheUtils.js';

/**
 * Naive Least Frequently Used (LFU) cache using a plain JavaScript array.
 * Lookups scan the array linearly in O(n), and evictions perform a linear scan
 * to locate the entry with the lowest access frequency, breaking ties by the
 * smallest monotonic accessSeq (least recently used) in O(n) time.
 */
export class NaiveLFUCache {
  constructor(options = {}) {
    const config = normalizeCacheOptions(options);
    this.maxEntries = config.maxEntries;
    this.maxBytes = config.maxBytes;
    this.defaultTtlMs = config.defaultTtlMs;
    this._now = config.now;

    this.entries = [];
    this.currentBytes = 0;
    // Monotonic sequence counter guarantees deterministic LRU tie-breaking
    // even when multiple operations execute within the same millisecond.
    this._accessSeq = 0;
    this._stats = {
      hits: 0,
      misses: 0,
      evictions: 0,
      expirations: 0,
      insertions: 0,
      updates: 0,
      deletions: 0,
    };
  }

  _findIndex(key) {
    for (let i = 0; i < this.entries.length; i += 1) {
      if (this.entries[i].key === key) {
        return i;
      }
    }
    return -1;
  }

  _removeAt(index) {
    const [removed] = this.entries.splice(index, 1);
    this.currentBytes -= removed.sizeBytes;
    return removed;
  }

  /**
   * Retrieve a cached value by key in O(n) time, incrementing frequency and accessSeq.
   */
  get(key) {
    const index = this._findIndex(key);
    if (index === -1) {
      this._stats.misses += 1;
      return undefined;
    }

    const entry = this.entries[index];
    const nowMs = this._now();
    if (isExpired(entry.expiresAt, nowMs)) {
      this._removeAt(index);
      this._stats.expirations += 1;
      this._stats.misses += 1;
      return undefined;
    }

    entry.freq += 1;
    this._accessSeq += 1;
    entry.accessSeq = this._accessSeq;
    entry.lastAccessedAt = nowMs;
    this._stats.hits += 1;
    return entry.value;
  }

  /**
   * Check whether a non-expired entry exists without recording a hit/miss or changing frequency.
   */
  has(key) {
    const index = this._findIndex(key);
    if (index === -1) {
      return false;
    }
    if (isExpired(this.entries[index].expiresAt, this._now())) {
      this._removeAt(index);
      this._stats.expirations += 1;
      return false;
    }
    return true;
  }

  /**
   * Insert or update an entry in O(n) time.
   * Existing entries increment frequency and refresh accessSeq; new entries start at freq 1.
   */
  put(key, value, options = {}) {
    const nowMs = this._now();
    const sizeBytes = resolveSizeBytes(value, options.sizeBytes);
    const expiresAt = resolveExpiresAt(nowMs, options.ttlMs, this.defaultTtlMs);
    const metadata = options.metadata ?? null;

    if (this.maxEntries <= 0 || sizeBytes > this.maxBytes) {
      const existingIndex = this._findIndex(key);
      if (existingIndex !== -1) {
        this._removeAt(existingIndex);
      }
      return false;
    }

    const existingIndex = this._findIndex(key);
    if (existingIndex !== -1) {
      const existing = this.entries[existingIndex];
      if (isExpired(existing.expiresAt, nowMs)) {
        this._removeAt(existingIndex);
        this._stats.expirations += 1;
      } else {
        this.currentBytes += sizeBytes - existing.sizeBytes;
        existing.value = value;
        existing.sizeBytes = sizeBytes;
        existing.expiresAt = expiresAt;
        existing.lastAccessedAt = nowMs;
        existing.metadata = metadata;
        existing.freq += 1;
        this._accessSeq += 1;
        existing.accessSeq = this._accessSeq;
        this._stats.updates += 1;

        this._evictIfNeeded(nowMs, existing);
        return true;
      }
    }

    this._evictForIncoming(sizeBytes, nowMs);

    this._accessSeq += 1;
    this.entries.push({
      key,
      value,
      sizeBytes,
      expiresAt,
      createdAt: nowMs,
      lastAccessedAt: nowMs,
      freq: 1,
      accessSeq: this._accessSeq,
      metadata,
    });
    this.currentBytes += sizeBytes;
    this._stats.insertions += 1;
    return true;
  }

  /**
   * Delete a key in O(n) time.
   */
  delete(key) {
    const index = this._findIndex(key);
    if (index === -1) {
      return false;
    }
    this._removeAt(index);
    this._stats.deletions += 1;
    return true;
  }

  clear({ resetStats = false } = {}) {
    this.entries = [];
    this.currentBytes = 0;

    if (resetStats) {
      this._stats = {
        hits: 0,
        misses: 0,
        evictions: 0,
        expirations: 0,
        insertions: 0,
        updates: 0,
        deletions: 0,
      };
    }
  }

  pruneExpired() {
    const nowMs = this._now();
    let removed = 0;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (isExpired(this.entries[i].expiresAt, nowMs)) {
        this._removeAt(i);
        this._stats.expirations += 1;
        removed += 1;
      }
    }
    return removed;
  }

  getStats() {
    const requests = this._stats.hits + this._stats.misses;
    return {
      policy: 'LFU',
      entries: this.entries.length,
      maxEntries: this.maxEntries,
      currentBytes: this.currentBytes,
      maxBytes: this.maxBytes,
      defaultTtlMs: this.defaultTtlMs,
      hits: this._stats.hits,
      misses: this._stats.misses,
      requests,
      hitRate: requests > 0 ? this._stats.hits / requests : 0,
      missRate: requests > 0 ? this._stats.misses / requests : 0,
      evictions: this._stats.evictions,
      expirations: this._stats.expirations,
      insertions: this._stats.insertions,
      updates: this._stats.updates,
      deletions: this._stats.deletions,
    };
  }

  /**
   * Return entries ordered from lowest frequency (eviction candidates) to highest,
   * breaking ties from LRU to MRU (matching LFUCache.getEntries()).
   */
  getEntries() {
    const sorted = [...this.entries].sort(
      (a, b) => a.freq - b.freq || a.accessSeq - b.accessSeq
    );
    return sorted.map((entry) => ({
      key: entry.key,
      value: entry.value,
      sizeBytes: entry.sizeBytes,
      freq: entry.freq,
      expiresAt: entry.expiresAt,
      createdAt: entry.createdAt,
      lastAccessedAt: entry.lastAccessedAt,
      accessCount: entry.freq,
      metadata: entry.metadata,
    }));
  }

  get size() {
    return this.entries.length;
  }

  get minFrequency() {
    if (this.entries.length === 0) {
      return 0;
    }
    let min = Infinity;
    for (let i = 0; i < this.entries.length; i += 1) {
      if (this.entries[i].freq < min) {
        min = this.entries[i].freq;
      }
    }
    return min;
  }

  /**
   * Linear scan O(n) to find the lowest-frequency entry, breaking ties by lowest accessSeq (LRU).
   */
  _findEvictionIndex(protectedEntry) {
    let victimIndex = -1;
    for (let i = 0; i < this.entries.length; i += 1) {
      const candidate = this.entries[i];
      if (candidate === protectedEntry && this.entries.length > 1) {
        continue;
      }
      if (victimIndex === -1) {
        victimIndex = i;
        continue;
      }
      const best = this.entries[victimIndex];
      if (
        candidate.freq < best.freq ||
        (candidate.freq === best.freq && candidate.accessSeq < best.accessSeq)
      ) {
        victimIndex = i;
      }
    }
    return victimIndex;
  }

  _evictForIncoming(incomingBytes, nowMs) {
    while (
      this.entries.length > 0 &&
      (this.entries.length >= this.maxEntries || this.currentBytes + incomingBytes > this.maxBytes)
    ) {
      this._evictOne(nowMs, null);
    }
  }

  _evictIfNeeded(nowMs, protectedEntry) {
    while (
      this.entries.length > 0 &&
      (this.entries.length > this.maxEntries || this.currentBytes > this.maxBytes)
    ) {
      this._evictOne(nowMs, protectedEntry);
    }
  }

  _evictOne(nowMs, protectedEntry) {
    const victimIndex = this._findEvictionIndex(protectedEntry);
    if (victimIndex === -1) {
      return;
    }
    const victim = this._removeAt(victimIndex);
    if (isExpired(victim.expiresAt, nowMs)) {
      this._stats.expirations += 1;
    } else {
      this._stats.evictions += 1;
    }
  }
}
