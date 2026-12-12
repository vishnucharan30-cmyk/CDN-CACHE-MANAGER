import {
  normalizeCacheOptions,
  resolveSizeBytes,
  resolveExpiresAt,
  isExpired,
} from './cacheUtils.js';

class FIFONode {
  constructor(key, value, sizeBytes, expiresAt, nowMs, metadata = null) {
    this.key = key;
    this.value = value;
    this.sizeBytes = sizeBytes;
    this.expiresAt = expiresAt;
    this.createdAt = nowMs;
    this.lastAccessedAt = nowMs;
    this.accessCount = 1;
    this.metadata = metadata;
    this.prev = null;
    this.next = null;
  }
}

/**
 * First-In, First-Out (FIFO) cache using a HashMap (Map) and an explicit
 * doubly-linked Queue so enqueue, dequeue, lookup, and arbitrary key deletion
 * all execute in O(1) time. Accessing an entry does NOT alter insertion order.
 */
export class FIFOCache {
  constructor(options = {}) {
    const config = normalizeCacheOptions(options);
    this.maxEntries = config.maxEntries;
    this.maxBytes = config.maxBytes;
    this.defaultTtlMs = config.defaultTtlMs;
    this._now = config.now;

    this.map = new Map();
    // Sentinel head (oldest) and tail (newest) nodes eliminate null-checks.
    this._head = new FIFONode(null, null, 0, null, 0);
    this._tail = new FIFONode(null, null, 0, null, 0);
    this._head.next = this._tail;
    this._tail.prev = this._head;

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

  /**
   * Retrieve a cached value by key in O(1) time.
   * Does not change queue position (insertion order is preserved).
   */
  get(key) {
    const node = this.map.get(key);
    if (!node) {
      this._stats.misses += 1;
      return undefined;
    }

    const nowMs = this._now();
    if (isExpired(node.expiresAt, nowMs)) {
      this._removeNode(node);
      this._stats.expirations += 1;
      this._stats.misses += 1;
      return undefined;
    }

    node.lastAccessedAt = nowMs;
    node.accessCount += 1;
    this._stats.hits += 1;
    return node.value;
  }

  /**
   * Check whether a non-expired entry exists without recording a hit/miss.
   */
  has(key) {
    const node = this.map.get(key);
    if (!node) {
      return false;
    }
    if (isExpired(node.expiresAt, this._now())) {
      this._removeNode(node);
      this._stats.expirations += 1;
      return false;
    }
    return true;
  }

  /**
   * Insert or update an entry in O(1) amortized time.
   * Returns true if stored, false if capacity/byte limits reject the item.
   */
  put(key, value, options = {}) {
    const nowMs = this._now();
    const sizeBytes = resolveSizeBytes(value, options.sizeBytes);
    const expiresAt = resolveExpiresAt(nowMs, options.ttlMs, this.defaultTtlMs);
    const metadata = options.metadata ?? null;

    if (this.maxEntries <= 0 || sizeBytes > this.maxBytes) {
      const existing = this.map.get(key);
      if (existing) {
        this._removeNode(existing);
      }
      return false;
    }

    const existing = this.map.get(key);
    if (existing) {
      if (isExpired(existing.expiresAt, nowMs)) {
        this._removeNode(existing);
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

    const node = new FIFONode(key, value, sizeBytes, expiresAt, nowMs, metadata);
    this.map.set(key, node);
    this._enqueue(node);
    this.currentBytes += sizeBytes;
    this._stats.insertions += 1;
    return true;
  }

  /**
   * Delete a key from the cache in O(1) time.
   */
  delete(key) {
    const node = this.map.get(key);
    if (!node) {
      return false;
    }
    this._removeNode(node);
    this._stats.deletions += 1;
    return true;
  }

  /**
   * Remove all entries from the cache.
   */
  clear({ resetStats = false } = {}) {
    this.map.clear();
    this._head.next = this._tail;
    this._tail.prev = this._head;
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

  /**
   * Remove all expired entries currently stored in the cache.
   */
  pruneExpired() {
    const nowMs = this._now();
    let removed = 0;
    let curr = this._head.next;
    while (curr !== this._tail) {
      const next = curr.next;
      if (isExpired(curr.expiresAt, nowMs)) {
        this._removeNode(curr);
        this._stats.expirations += 1;
        removed += 1;
      }
      curr = next;
    }
    return removed;
  }

  /**
   * Return cache statistics and utilization metrics.
   */
  getStats() {
    const requests = this._stats.hits + this._stats.misses;
    return {
      policy: 'FIFO',
      entries: this.map.size,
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
   * Return entries in FIFO queue order (oldest first) without altering state.
   */
  getEntries() {
    const entries = [];
    let curr = this._head.next;
    while (curr !== this._tail) {
      entries.push({
        key: curr.key,
        value: curr.value,
        sizeBytes: curr.sizeBytes,
        expiresAt: curr.expiresAt,
        createdAt: curr.createdAt,
        lastAccessedAt: curr.lastAccessedAt,
        accessCount: curr.accessCount,
        metadata: curr.metadata,
      });
      curr = curr.next;
    }
    return entries;
  }

  get size() {
    return this.map.size;
  }

  _enqueue(node) {
    const last = this._tail.prev;
    last.next = node;
    node.prev = last;
    node.next = this._tail;
    this._tail.prev = node;
  }

  _removeNode(node) {
    node.prev.next = node.next;
    node.next.prev = node.prev;
    node.prev = null;
    node.next = null;
    this.map.delete(node.key);
    this.currentBytes -= node.sizeBytes;
  }

  _evictForIncoming(incomingBytes, nowMs) {
    while (
      this.map.size > 0 &&
      (this.map.size >= this.maxEntries || this.currentBytes + incomingBytes > this.maxBytes)
    ) {
      const oldest = this._head.next;
      const expired = isExpired(oldest.expiresAt, nowMs);
      this._removeNode(oldest);
      if (expired) {
        this._stats.expirations += 1;
      } else {
        this._stats.evictions += 1;
      }
    }
  }

  _evictIfNeeded(nowMs, protectedNode) {
    while (
      this.map.size > 0 &&
      (this.map.size > this.maxEntries || this.currentBytes > this.maxBytes)
    ) {
      let candidate = this._head.next;
      if (candidate === protectedNode && candidate.next !== this._tail) {
        candidate = candidate.next;
      }
      const expired = isExpired(candidate.expiresAt, nowMs);
      this._removeNode(candidate);
      if (expired) {
        this._stats.expirations += 1;
      } else {
        this._stats.evictions += 1;
      }
    }
  }
}
