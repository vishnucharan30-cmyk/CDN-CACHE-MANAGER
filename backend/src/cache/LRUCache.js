import {
  normalizeCacheOptions,
  resolveSizeBytes,
  resolveExpiresAt,
  isExpired,
} from './cacheUtils.js';

class LRUNode {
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
 * Least Recently Used (LRU) cache using a HashMap (Map) and a Doubly Linked List
 * with sentinel head (MRU) and tail (LRU) nodes for O(1) lookup, insertion,
 * recency promotion, eviction, and arbitrary key deletion.
 */
export class LRUCache {
  constructor(options = {}) {
    const config = normalizeCacheOptions(options);
    this.maxEntries = config.maxEntries;
    this.maxBytes = config.maxBytes;
    this.defaultTtlMs = config.defaultTtlMs;
    this._now = config.now;

    this.map = new Map();
    // _head.next is Most Recently Used (MRU); _tail.prev is Least Recently Used (LRU).
    this._head = new LRUNode(null, null, 0, null, 0);
    this._tail = new LRUNode(null, null, 0, null, 0);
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
   * Retrieve a cached value by key in O(1) time and promote it to MRU.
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

    this._moveToFront(node);
    node.lastAccessedAt = nowMs;
    node.accessCount += 1;
    this._stats.hits += 1;
    return node.value;
  }

  /**
   * Check whether a non-expired entry exists without recording a hit/miss or changing MRU order.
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
   * Insert or update an entry in O(1) time and place it at the MRU position.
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
        this._moveToFront(existing);
        this._stats.updates += 1;

        this._evictWhileExceeded(nowMs, 0);
        return true;
      }
    }

    this._evictForIncoming(sizeBytes, nowMs);

    const node = new LRUNode(key, value, sizeBytes, expiresAt, nowMs, metadata);
    this.map.set(key, node);
    this._addToFront(node);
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
      policy: 'LRU',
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
   * Return entries ordered from Most Recently Used (MRU) to Least Recently Used (LRU).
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

  _addToFront(node) {
    const first = this._head.next;
    this._head.next = node;
    node.prev = this._head;
    node.next = first;
    first.prev = node;
  }

  _unlinkNode(node) {
    node.prev.next = node.next;
    node.next.prev = node.prev;
    node.prev = null;
    node.next = null;
  }

  _moveToFront(node) {
    this._unlinkNode(node);
    this._addToFront(node);
  }

  _removeNode(node) {
    this._unlinkNode(node);
    this.map.delete(node.key);
    this.currentBytes -= node.sizeBytes;
  }

  _evictForIncoming(incomingBytes, nowMs) {
    while (
      this.map.size > 0 &&
      (this.map.size >= this.maxEntries || this.currentBytes + incomingBytes > this.maxBytes)
    ) {
      this._evictLruOne(nowMs);
    }
  }

  _evictWhileExceeded(nowMs, extraBytes) {
    while (
      this.map.size > 0 &&
      (this.map.size > this.maxEntries || this.currentBytes + extraBytes > this.maxBytes)
    ) {
      this._evictLruOne(nowMs);
    }
  }

  _evictLruOne(nowMs) {
    const lru = this._tail.prev;
    if (lru === this._head) {
      return;
    }
    const expired = isExpired(lru.expiresAt, nowMs);
    this._removeNode(lru);
    if (expired) {
      this._stats.expirations += 1;
    } else {
      this._stats.evictions += 1;
    }
  }
}
