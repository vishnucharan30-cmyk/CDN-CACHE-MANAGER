import {
  normalizeCacheOptions,
  resolveSizeBytes,
  resolveExpiresAt,
  isExpired,
} from './cacheUtils.js';

class LFUNode {
  constructor(key, value, sizeBytes, expiresAt, nowMs, metadata = null) {
    this.key = key;
    this.value = value;
    this.sizeBytes = sizeBytes;
    this.expiresAt = expiresAt;
    this.createdAt = nowMs;
    this.lastAccessedAt = nowMs;
    this.freq = 1;
    this.metadata = metadata;
    this.bucket = null;
    this.prev = null;
    this.next = null;
  }
}

class FreqBucket {
  constructor(freq) {
    this.freq = freq;
    this.prevBucket = null;
    this.nextBucket = null;
    this.size = 0;

    // Sentinel head (MRU within this frequency) and tail (LRU within this frequency)
    this.headNode = new LFUNode(null, null, 0, null, 0);
    this.tailNode = new LFUNode(null, null, 0, null, 0);
    this.headNode.next = this.tailNode;
    this.tailNode.prev = this.headNode;
  }

  addToFront(node) {
    const first = this.headNode.next;
    this.headNode.next = node;
    node.prev = this.headNode;
    node.next = first;
    first.prev = node;
    node.bucket = this;
    this.size += 1;
  }

  removeNode(node) {
    node.prev.next = node.next;
    node.next.prev = node.prev;
    node.prev = null;
    node.next = null;
    node.bucket = null;
    this.size -= 1;
  }

  getLruNode() {
    return this.size > 0 ? this.tailNode.prev : null;
  }

  isEmpty() {
    return this.size === 0;
  }
}

/**
 * Least Frequently Used (LFU) cache with LRU tie-breaking in strict O(1) time.
 * Uses a HashMap (key -> node) combined with a doubly-linked list of Frequency
 * Buckets ordered by ascending frequency; each bucket maintains a doubly-linked
 * list of nodes ordered from MRU (front) to LRU (tail).
 */
export class LFUCache {
  constructor(options = {}) {
    const config = normalizeCacheOptions(options);
    this.maxEntries = config.maxEntries;
    this.maxBytes = config.maxBytes;
    this.defaultTtlMs = config.defaultTtlMs;
    this._now = config.now;

    this.keyMap = new Map();
    // _bucketHead.nextBucket is always the lowest-frequency non-empty bucket.
    this._bucketHead = new FreqBucket(0);
    this._bucketTail = new FreqBucket(Infinity);
    this._bucketHead.nextBucket = this._bucketTail;
    this._bucketTail.prevBucket = this._bucketHead;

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
   * Retrieve a cached value by key in O(1) time, incrementing its frequency
   * and promoting it to the MRU position of the new frequency bucket.
   */
  get(key) {
    const node = this.keyMap.get(key);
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

    this._incrementFrequency(node);
    node.lastAccessedAt = nowMs;
    this._stats.hits += 1;
    return node.value;
  }

  /**
   * Check whether a non-expired entry exists without recording a hit/miss or changing frequency.
   */
  has(key) {
    const node = this.keyMap.get(key);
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
   * Insert or update an entry in O(1) time.
   * Existing entries increment frequency; new entries start at frequency 1.
   */
  put(key, value, options = {}) {
    const nowMs = this._now();
    const sizeBytes = resolveSizeBytes(value, options.sizeBytes);
    const expiresAt = resolveExpiresAt(nowMs, options.ttlMs, this.defaultTtlMs);
    const metadata = options.metadata ?? null;

    if (this.maxEntries <= 0 || sizeBytes > this.maxBytes) {
      const existing = this.keyMap.get(key);
      if (existing) {
        this._removeNode(existing);
      }
      return false;
    }

    const existing = this.keyMap.get(key);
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
        this._incrementFrequency(existing);
        this._stats.updates += 1;

        this._evictIfNeeded(nowMs, existing);
        return true;
      }
    }

    this._evictForIncoming(sizeBytes, nowMs);

    const node = new LFUNode(key, value, sizeBytes, expiresAt, nowMs, metadata);
    const bucketOne = this._getOrCreateBucketAfter(this._bucketHead, 1);
    bucketOne.addToFront(node);
    this.keyMap.set(key, node);
    this.currentBytes += sizeBytes;
    this._stats.insertions += 1;
    return true;
  }

  /**
   * Delete a key from the cache in O(1) time.
   */
  delete(key) {
    const node = this.keyMap.get(key);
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
    this.keyMap.clear();
    this._bucketHead.nextBucket = this._bucketTail;
    this._bucketTail.prevBucket = this._bucketHead;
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
    let bucket = this._bucketHead.nextBucket;
    while (bucket !== this._bucketTail) {
      const nextBucket = bucket.nextBucket;
      let curr = bucket.headNode.next;
      while (curr !== bucket.tailNode) {
        const nextNode = curr.next;
        if (isExpired(curr.expiresAt, nowMs)) {
          this._removeNode(curr);
          this._stats.expirations += 1;
          removed += 1;
        }
        curr = nextNode;
      }
      bucket = nextBucket;
    }
    return removed;
  }

  /**
   * Return cache statistics and utilization metrics.
   */
  getStats() {
    const requests = this._stats.hits + this._stats.misses;
    return {
      policy: 'LFU',
      entries: this.keyMap.size,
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
   * and within each frequency from LRU to MRU, without altering cache state.
   */
  getEntries() {
    const entries = [];
    let bucket = this._bucketHead.nextBucket;
    while (bucket !== this._bucketTail) {
      let curr = bucket.tailNode.prev;
      while (curr !== bucket.headNode) {
        entries.push({
          key: curr.key,
          value: curr.value,
          sizeBytes: curr.sizeBytes,
          freq: curr.freq,
          expiresAt: curr.expiresAt,
          createdAt: curr.createdAt,
          lastAccessedAt: curr.lastAccessedAt,
          accessCount: curr.freq,
          metadata: curr.metadata,
        });
        curr = curr.prev;
      }
      bucket = bucket.nextBucket;
    }
    return entries;
  }

  get size() {
    return this.keyMap.size;
  }

  get minFrequency() {
    const first = this._bucketHead.nextBucket;
    return first !== this._bucketTail ? first.freq : 0;
  }

  _getOrCreateBucketAfter(prevBucket, targetFreq) {
    const candidate = prevBucket.nextBucket;
    if (candidate !== this._bucketTail && candidate.freq === targetFreq) {
      return candidate;
    }
    const newBucket = new FreqBucket(targetFreq);
    newBucket.prevBucket = prevBucket;
    newBucket.nextBucket = candidate;
    prevBucket.nextBucket = newBucket;
    candidate.prevBucket = newBucket;
    return newBucket;
  }

  _unlinkBucketIfEmpty(bucket) {
    if (!bucket.isEmpty()) {
      return;
    }
    bucket.prevBucket.nextBucket = bucket.nextBucket;
    bucket.nextBucket.prevBucket = bucket.prevBucket;
    bucket.prevBucket = null;
    bucket.nextBucket = null;
  }

  _incrementFrequency(node) {
    const currBucket = node.bucket;
    const nextFreq = node.freq + 1;
    const targetBucket = this._getOrCreateBucketAfter(currBucket, nextFreq);

    currBucket.removeNode(node);
    this._unlinkBucketIfEmpty(currBucket);

    node.freq = nextFreq;
    targetBucket.addToFront(node);
  }

  _removeNode(node) {
    const bucket = node.bucket;
    bucket.removeNode(node);
    this._unlinkBucketIfEmpty(bucket);
    this.keyMap.delete(node.key);
    this.currentBytes -= node.sizeBytes;
  }

  _evictForIncoming(incomingBytes, nowMs) {
    while (
      this.keyMap.size > 0 &&
      (this.keyMap.size >= this.maxEntries || this.currentBytes + incomingBytes > this.maxBytes)
    ) {
      this._evictOne(nowMs, null);
    }
  }

  _evictIfNeeded(nowMs, protectedNode) {
    while (
      this.keyMap.size > 0 &&
      (this.keyMap.size > this.maxEntries || this.currentBytes > this.maxBytes)
    ) {
      this._evictOne(nowMs, protectedNode);
    }
  }

  _evictOne(nowMs, protectedNode) {
    let bucket = this._bucketHead.nextBucket;
    while (bucket !== this._bucketTail) {
      let victim = bucket.getLruNode();
      if (victim === protectedNode) {
        // Skip the just-updated node so put() never immediately drops its own item.
        if (victim.prev !== bucket.headNode) {
          victim = victim.prev;
        } else {
          bucket = bucket.nextBucket;
          continue;
        }
      }
      const expired = isExpired(victim.expiresAt, nowMs);
      this._removeNode(victim);
      if (expired) {
        this._stats.expirations += 1;
      } else {
        this._stats.evictions += 1;
      }
      return;
    }
  }
}
