import { FIFOCache, LRUCache, LFUCache } from './index.js';
import { SUPPORTED_POLICIES, ConfigValidationError } from '../config/configStore.js';

const CACHE_CLASSES = {
  FIFO: FIFOCache,
  LRU: LRUCache,
  LFU: LFUCache,
};

/**
 * Parse Cache-Control directives into a normalized map.
 * Example: "public, max-age=60, s-maxage=120" -> Map { "public" => true, "max-age" => "60", "s-maxage" => "120" }
 */
export function parseCacheControl(headerValue) {
  const directives = new Map();
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return directives;
  }
  const parts = headerValue.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) {
      directives.set(trimmed.toLowerCase(), true);
    } else {
      const name = trimmed.slice(0, eqIndex).trim().toLowerCase();
      let val = trimmed.slice(eqIndex + 1).trim();
      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1);
      }
      directives.set(name, val);
    }
  }
  return directives;
}

/**
 * Determine whether a request + origin response pair is safe and eligible to cache.
 */
export function evaluateCacheability(requestHeaders = {}, originResponse, defaultTtlMs) {
  if (requestHeaders.authorization || requestHeaders['proxy-authorization'] || requestHeaders.cookie) {
    return { cacheable: false, reason: 'authenticated-or-cookie-request' };
  }

  const reqCc = parseCacheControl(requestHeaders['cache-control']);
  if (reqCc.has('no-store')) {
    return { cacheable: false, reason: 'request-no-store' };
  }

  if (originResponse.statusCode !== 200) {
    return { cacheable: false, reason: `non-200-status:${originResponse.statusCode}` };
  }

  const resHeaders = originResponse.headers || {};
  if (resHeaders['set-cookie']) {
    return { cacheable: false, reason: 'set-cookie-present' };
  }

  if (typeof resHeaders.vary === 'string') {
    const varyTokens = resHeaders.vary
      .split(',')
      .map((v) => v.trim().toLowerCase());
    if (varyTokens.includes('*') || varyTokens.includes('cookie') || varyTokens.includes('authorization')) {
      return { cacheable: false, reason: 'user-specific-vary' };
    }
  }

  const resCc = parseCacheControl(resHeaders['cache-control']);
  if (resCc.has('no-store')) {
    return { cacheable: false, reason: 'response-no-store' };
  }
  if (resCc.has('private')) {
    return { cacheable: false, reason: 'response-private' };
  }
  if (resCc.has('no-cache')) {
    return { cacheable: false, reason: 'response-no-cache' };
  }

  if (!resHeaders['cache-control'] && typeof resHeaders.pragma === 'string') {
    if (resHeaders.pragma.toLowerCase().includes('no-cache')) {
      return { cacheable: false, reason: 'pragma-no-cache' };
    }
  }

  let ttlMs = defaultTtlMs;
  const maxAgeRaw = resCc.get('s-maxage') ?? resCc.get('max-age');
  if (maxAgeRaw !== undefined) {
    const seconds = Number.parseInt(maxAgeRaw, 10);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return { cacheable: false, reason: 'zero-or-invalid-max-age' };
    }
    ttlMs = seconds * 1000;
  }

  return { cacheable: true, ttlMs, reason: 'public-cacheable' };
}

/**
 * Canonicalize a cache key from a URL string when valid, otherwise return trimmed input.
 */
export function normalizeCacheKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return '';
  }
  const trimmed = rawKey.trim();
  try {
    return new URL(trimmed).href;
  } catch {
    return trimmed;
  }
}

/**
 * CacheManager coordinates the active Milestone 1 cache algorithm (FIFO, LRU, or LFU),
 * handles policy switching and configuration updates, and records proxy-level metrics.
 */
export class CacheManager {
  constructor({ configStore, now = () => Date.now(), maxHistoryEntries = 100 }) {
    this.configStore = configStore;
    this._now = now;
    this.maxHistoryEntries = maxHistoryEntries;
    this.cache = this._createCacheInstance(this.configStore.getConfig());
    this.requestHistory = [];
    this._historySeq = 0;
    this.proxyMetrics = {
      totalRequests: 0,
      hitRequests: 0,
      missRequests: 0,
      bypassedRequests: 0,
      bandwidthSavedBytes: 0,
      totalLatencyMs: 0,
      hitTotalLatencyMs: 0,
      missTotalLatencyMs: 0,
      policySwitches: 0,
    };
  }

  _createCacheInstance(config) {
    const CacheClass = CACHE_CLASSES[config.policy];
    if (!CacheClass) {
      throw new ConfigValidationError(`Unsupported cache policy: ${config.policy}`);
    }
    return new CacheClass({
      maxEntries: config.maxEntries,
      maxBytes: config.maxBytes,
      defaultTtlMs: config.defaultTtlMs,
      now: this._now,
    });
  }

  getActivePolicy() {
    return this.configStore.getConfig().policy;
  }

  /**
   * Look up a cached HTTP response by URL key.
   * Bypasses lookup when the request contains Authorization/Cookie or Cache-Control: no-store.
   */
  get(key, requestHeaders = {}) {
    const reqCc = parseCacheControl(requestHeaders['cache-control']);
    if (
      requestHeaders.authorization ||
      requestHeaders['proxy-authorization'] ||
      requestHeaders.cookie ||
      reqCc.has('no-store') ||
      reqCc.has('no-cache')
    ) {
      this.proxyMetrics.bypassedRequests += 1;
      return { hit: false, bypassed: true, entry: null, remainingTtlSeconds: null };
    }

    const value = this.cache.get(key);
    if (!value) {
      return { hit: false, bypassed: false, entry: null, remainingTtlSeconds: null };
    }

    const remainingTtlSeconds =
      value.expiresAt !== null
        ? Math.max(0, Math.ceil((value.expiresAt - this._now()) / 1000))
        : null;

    this.proxyMetrics.bandwidthSavedBytes += value.sizeBytes;

    return {
      hit: true,
      bypassed: false,
      entry: value,
      remainingTtlSeconds,
    };
  }

  /**
   * Store an origin response if it satisfies HTTP caching rules.
   */
  storeIfEligible(key, requestHeaders, originResponse) {
    const config = this.configStore.getConfig();
    const decision = evaluateCacheability(requestHeaders, originResponse, config.defaultTtlMs);
    if (!decision.cacheable) {
      return { stored: false, reason: decision.reason, remainingTtlSeconds: null };
    }

    const nowMs = this._now();
    const expiresAt = decision.ttlMs !== null && decision.ttlMs > 0 ? nowMs + decision.ttlMs : null;
    const payload = {
      url: key,
      statusCode: originResponse.statusCode,
      headers: originResponse.headers,
      body: originResponse.body,
      sizeBytes: originResponse.sizeBytes,
      contentType: originResponse.headers['content-type'] || 'application/octet-stream',
      storedAt: nowMs,
      expiresAt,
    };

    const stored = this.cache.put(key, payload, {
      sizeBytes: originResponse.sizeBytes,
      ttlMs: decision.ttlMs,
      metadata: {
        url: key,
        contentType: payload.contentType,
        statusCode: originResponse.statusCode,
      },
    });

    const remainingTtlSeconds =
      stored && expiresAt !== null
        ? Math.max(0, Math.ceil((expiresAt - nowMs) / 1000))
        : null;

    return {
      stored,
      reason: stored ? decision.reason : 'exceeds-cache-limits',
      remainingTtlSeconds,
    };
  }

  recordRequestLatency(durationMs) {
    this.proxyMetrics.totalRequests += 1;
    this.proxyMetrics.totalLatencyMs += durationMs;
  }

  /**
   * Record a completed proxy request for HIT/MISS latency tracking and bounded history.
   * Only validated URLs and safe metadata are stored (never auth headers or cookies).
   */
  recordProxyRequest({
    url,
    statusCode,
    cacheStatus,
    policy,
    latencyMs,
    sizeBytes = 0,
    bypassed = false,
  }) {
    this.proxyMetrics.totalRequests += 1;
    this.proxyMetrics.totalLatencyMs += latencyMs;

    if (cacheStatus === 'HIT') {
      this.proxyMetrics.hitRequests += 1;
      this.proxyMetrics.hitTotalLatencyMs += latencyMs;
    } else {
      this.proxyMetrics.missRequests += 1;
      this.proxyMetrics.missTotalLatencyMs += latencyMs;
    }

    this._historySeq += 1;
    this.requestHistory.push({
      id: this._historySeq,
      timestamp: this._now(),
      url,
      statusCode,
      cacheStatus,
      policy,
      latencyMs: Number(latencyMs.toFixed(3)),
      sizeBytes,
      bypassed,
    });

    if (this.requestHistory.length > this.maxHistoryEntries) {
      this.requestHistory.shift();
    }
  }

  /**
   * Switch the active eviction policy (FIFO, LRU, or LFU).
   * Switching policies clears existing entries because each algorithm maintains
   * incompatible internal ordering structures (insertion queue vs MRU list vs frequency buckets).
   */
  setPolicy(nextPolicyRaw) {
    if (typeof nextPolicyRaw !== 'string') {
      throw new ConfigValidationError('policy must be a string (FIFO, LRU, or LFU)');
    }
    const nextPolicy = nextPolicyRaw.trim().toUpperCase();
    if (!SUPPORTED_POLICIES.includes(nextPolicy)) {
      throw new ConfigValidationError(
        `Unsupported policy "${nextPolicyRaw}". Supported policies: ${SUPPORTED_POLICIES.join(', ')}`
      );
    }

    const previousPolicy = this.getActivePolicy();
    if (previousPolicy === nextPolicy) {
      return {
        previousPolicy,
        policy: nextPolicy,
        entriesCleared: 0,
        clearedOnSwitch: false,
      };
    }

    const entriesCleared = this.cache.size;
    const updatedConfig = this.configStore.updateConfig({ policy: nextPolicy });
    this.cache = this._createCacheInstance(updatedConfig);
    this.proxyMetrics.policySwitches += 1;

    return {
      previousPolicy,
      policy: nextPolicy,
      entriesCleared,
      clearedOnSwitch: true,
    };
  }

  /**
   * Update configuration values and rebuild the active cache instance if capacity or TTL changed.
   * Non-expired entries are migrated in current order when staying on the same policy.
   */
  updateConfig(patch) {
    const previous = this.configStore.getConfig();
    const updated = this.configStore.updateConfig(patch);

    if (previous.policy !== updated.policy) {
      this.cache = this._createCacheInstance(updated);
      this.proxyMetrics.policySwitches += 1;
      return updated;
    }

    const limitsChanged =
      previous.maxEntries !== updated.maxEntries ||
      previous.maxBytes !== updated.maxBytes ||
      previous.defaultTtlMs !== updated.defaultTtlMs;

    if (limitsChanged) {
      const existingEntries = this.cache.getEntries();
      const nextCache = this._createCacheInstance(updated);
      const nowMs = this._now();

      // Re-insert from tail/oldest to newest for LRU so MRU order is preserved
      const ordered = updated.policy === 'LRU' ? [...existingEntries].reverse() : existingEntries;
      for (const item of ordered) {
        if (item.expiresAt !== null && nowMs >= item.expiresAt) {
          continue;
        }
        const remainingMs = item.expiresAt !== null ? item.expiresAt - nowMs : null;
        nextCache.put(item.key, item.value, {
          sizeBytes: item.sizeBytes,
          ttlMs: remainingMs,
          metadata: item.metadata,
        });
      }
      this.cache = nextCache;
    }

    return updated;
  }

  deleteEntry(rawKey) {
    const key = normalizeCacheKey(rawKey);
    if (!key) return { deleted: false, key: '' };
    const deleted = this.cache.delete(key);
    return { deleted, key };
  }

  clear({ resetStats = false } = {}) {
    const entriesRemoved = this.cache.size;
    this.cache.clear({ resetStats });
    if (resetStats) {
      this.requestHistory = [];
      this._historySeq = 0;
      this.proxyMetrics = {
        totalRequests: 0,
        hitRequests: 0,
        missRequests: 0,
        bypassedRequests: 0,
        bandwidthSavedBytes: 0,
        totalLatencyMs: 0,
        hitTotalLatencyMs: 0,
        missTotalLatencyMs: 0,
        policySwitches: 0,
      };
    }
    return { entriesRemoved };
  }

  getStats() {
    const cacheStats = this.cache.getStats();
    const avgLatency =
      this.proxyMetrics.totalRequests > 0
        ? this.proxyMetrics.totalLatencyMs / this.proxyMetrics.totalRequests
        : 0;
    const hitAvgLatency =
      this.proxyMetrics.hitRequests > 0
        ? this.proxyMetrics.hitTotalLatencyMs / this.proxyMetrics.hitRequests
        : 0;
    const missAvgLatency =
      this.proxyMetrics.missRequests > 0
        ? this.proxyMetrics.missTotalLatencyMs / this.proxyMetrics.missRequests
        : 0;

    return {
      ...cacheStats,
      totalProxyRequests: this.proxyMetrics.totalRequests,
      bypassedRequests: this.proxyMetrics.bypassedRequests,
      bandwidthSavedBytes: this.proxyMetrics.bandwidthSavedBytes,
      averageLatencyMs: Number(avgLatency.toFixed(3)),
      hitAverageLatencyMs: Number(hitAvgLatency.toFixed(3)),
      missAverageLatencyMs: Number(missAvgLatency.toFixed(3)),
      policySwitches: this.proxyMetrics.policySwitches,
    };
  }

  getHistory(limit = this.maxHistoryEntries) {
    const clampedLimit = Math.max(1, Math.min(this.maxHistoryEntries, limit));
    const slice = this.requestHistory.slice(-clampedLimit);
    const stats = this.getStats();
    return {
      count: slice.length,
      maxHistoryEntries: this.maxHistoryEntries,
      policy: this.getActivePolicy(),
      averageLatencyMs: stats.averageLatencyMs,
      hitAverageLatencyMs: stats.hitAverageLatencyMs,
      missAverageLatencyMs: stats.missAverageLatencyMs,
      history: slice,
    };
  }

  getEntries() {
    const nowMs = this._now();
    this.cache.pruneExpired();
    return this.cache.getEntries().map((entry) => ({
      key: entry.key,
      url: entry.value?.url || entry.key,
      statusCode: entry.value?.statusCode ?? 200,
      contentType: entry.value?.contentType ?? 'application/octet-stream',
      sizeBytes: entry.sizeBytes,
      accessCount: entry.freq ?? entry.accessCount ?? 1,
      createdAt: entry.createdAt,
      lastAccessedAt: entry.lastAccessedAt,
      expiresAt: entry.expiresAt,
      remainingTtlSeconds:
        entry.expiresAt !== null ? Math.max(0, Math.ceil((entry.expiresAt - nowMs) / 1000)) : null,
    }));
  }
}
