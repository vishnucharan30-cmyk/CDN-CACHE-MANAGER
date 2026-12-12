/**
 * Shared helpers for cache configuration validation, byte-size calculation,
 * and TTL expiration timestamps.
 */

export function normalizeCacheOptions(options = {}) {
  const opts = typeof options === 'number' ? { maxEntries: options } : (options ?? {});

  const hasMaxEntries = opts.maxEntries !== undefined;
  const hasMaxBytes = opts.maxBytes !== undefined;

  let maxEntries = hasMaxEntries ? opts.maxEntries : (hasMaxBytes ? Infinity : 100);
  let maxBytes = hasMaxBytes ? opts.maxBytes : Infinity;

  if (typeof maxEntries !== 'number' || Number.isNaN(maxEntries) || maxEntries < 0) {
    throw new RangeError('maxEntries must be a non-negative number or Infinity');
  }
  if (maxEntries !== Infinity && !Number.isInteger(maxEntries)) {
    throw new RangeError('maxEntries must be an integer or Infinity');
  }

  if (typeof maxBytes !== 'number' || Number.isNaN(maxBytes) || maxBytes < 0) {
    throw new RangeError('maxBytes must be a non-negative number or Infinity');
  }

  let defaultTtlMs = null;
  if (opts.defaultTtlMs !== undefined && opts.defaultTtlMs !== null && opts.defaultTtlMs !== 0 && opts.defaultTtlMs !== Infinity) {
    if (typeof opts.defaultTtlMs !== 'number' || Number.isNaN(opts.defaultTtlMs) || opts.defaultTtlMs < 0) {
      throw new RangeError('defaultTtlMs must be a non-negative number, null, or Infinity');
    }
    defaultTtlMs = opts.defaultTtlMs;
  }

  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  return { maxEntries, maxBytes, defaultTtlMs, now };
}

export function resolveSizeBytes(value, explicitSize) {
  if (explicitSize !== undefined) {
    if (typeof explicitSize !== 'number' || Number.isNaN(explicitSize) || explicitSize < 0 || !Number.isFinite(explicitSize)) {
      throw new RangeError('sizeBytes must be a non-negative finite number');
    }
    return explicitSize;
  }

  if (value === null || value === undefined) {
    return 0;
  }
  if (Buffer.isBuffer(value)) {
    return value.length;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  if (typeof value === 'string') {
    return Buffer.byteLength(value, 'utf8');
  }
  if (typeof value === 'number') {
    return 8;
  }
  if (typeof value === 'boolean') {
    return 4;
  }
  if (typeof value === 'object') {
    try {
      return Buffer.byteLength(JSON.stringify(value), 'utf8');
    } catch {
      return 64;
    }
  }
  return Buffer.byteLength(String(value), 'utf8');
}

export function resolveExpiresAt(nowMs, putTtlMs, defaultTtlMs) {
  if (putTtlMs !== undefined) {
    if (putTtlMs === null || putTtlMs === 0 || putTtlMs === Infinity) {
      return null;
    }
    if (typeof putTtlMs !== 'number' || Number.isNaN(putTtlMs) || putTtlMs < 0) {
      throw new RangeError('ttlMs must be a non-negative number, null, or Infinity');
    }
    return nowMs + putTtlMs;
  }
  return defaultTtlMs !== null ? nowMs + defaultTtlMs : null;
}

export function isExpired(expiresAt, nowMs) {
  return expiresAt !== null && nowMs >= expiresAt;
}
