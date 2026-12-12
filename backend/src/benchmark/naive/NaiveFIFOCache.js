import {
  normalizeCacheOptions,
  resolveSizeBytes,
  resolveExpiresAt,
  isExpired,
} from '../../cache/cacheUtils.js';

/**
 * Naive First-In, First-Out (FIFO) cache using a plain JavaScript array.
 * Lookups scan the array linearly in O(n), and evictions remove from the front
 * via Array.prototype.shift() in O(n). Accessing an entry never changes its
 * insertion order.
 */
export class NaiveFIFOCache {
  constructor(options = {}) {
    const config = normalizeCacheOptions(options);
    this.maxEntries = config.maxEntries;
    this.maxBytes = config.maxBytes;
    this.defaultTtlMs = config.defaultTtlMs;
    this._now = config.now;

    // Entries stored in insertion order: index 0 is oldest, last index is newest.
    this.entries = [];
    this.currentBytes = 0;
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
   * Retrieve a cached value by key using linear scan O(n).
   * Preserves FIFO insertion order.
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

    entry.lastAccessedAt = nowMs;
    entry.accessCount += 1;
    this._stats.hits += 1;
    return entry.value;
  }

  /**
   * Check whether a non-expired entry exists without recording a hit/miss.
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
   * Insert or update an entry using linear lookup and array shift eviction O(n).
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
        this._stats.updates += 1;

        this._evictIfNeeded(nowMs, existing);
        return true;
      }
    }

    this._evictForIncoming(sizeBytes, nowMs);

    this.entries.push({
      key,
      value,
      sizeBytes,
      expiresAt,
      createdAt: nowMs,
      lastAccessedAt: nowMs,
      accessCount: 1,
      metadata,
    });
    this.currentBytes += sizeBytes;
    this._stats.insertions += 1;
    return true;
  }

  /**
   * Delete a key by linear scan and array splice O(n).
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
      policy: 'FIFO',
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

  getEntries() {
    return this.entries.map((entry) => ({
      key: entry.key,
      value: entry.value,
      sizeBytes: entry.sizeBytes,
      expiresAt: entry.expiresAt,
      createdAt: entry.createdAt,
      lastAccessedAt: entry.lastAccessedAt,
      accessCount: entry.accessCount,
      metadata: entry.metadata,
    }));
  }

  get size() {
    return this.entries.length;
  }

  _evictForIncoming(incomingBytes, nowMs) {
    while (
      this.entries.length > 0 &&
      (this.entries.length >= this.maxEntries || this.currentBytes + incomingBytes > this.maxBytes)
    ) {
      const oldest = this.entries.shift();
      this.currentBytes -= oldest.sizeBytes;
      if (isExpired(oldest.expiresAt, nowMs)) {
        this._stats.expirations += 1;
      } else {
        this._stats.evictions += 1;
      }
    }
  }

  _evictIfNeeded(nowMs, protectedEntry) {
    while (
      this.entries.length > 0 &&
      (this.entries.length > this.maxEntries || this.currentBytes > this.maxBytes)
    ) {
      let candidateIndex = 0;
      if (this.entries[0] === protectedEntry && this.entries.length > 1) {
        candidateIndex = 1;
      }
      const removed = this._removeAt(candidateIndex);
      if (isExpired(removed.expiresAt, nowMs)) {
        this._stats.expirations += 1;
      } else {
        this._stats.evictions += 1;
      }
    }
  }
}
