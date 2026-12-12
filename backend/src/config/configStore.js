import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_CONFIG_PATH = path.resolve(__dirname, '../../config/smartcache.config.json');

export const SUPPORTED_POLICIES = ['FIFO', 'LRU', 'LFU'];

export const DEFAULT_CONFIG = Object.freeze({
  policy: 'LRU',
  maxEntries: 100,
  maxBytes: 10 * 1024 * 1024, // 10 MB
  defaultTtlMs: 60000, // 60 seconds
  requestTimeoutMs: 5000,
  maxResponseSizeBytes: 5 * 1024 * 1024, // 5 MB
  allowLocalhostInDev: true,
  allowedOrigins: ['http://localhost:5001', 'http://127.0.0.1:5001'],
});

export class ConfigValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigValidationError';
    this.statusCode = 400;
  }
}

export function normalizeOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
    throw new ConfigValidationError('Origin must be a non-empty URL string');
  }
  let parsed;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    throw new ConfigValidationError(`Invalid origin URL: ${rawOrigin}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigValidationError(`Origin protocol must be http or https: ${rawOrigin}`);
  }
  if (parsed.username || parsed.password) {
    throw new ConfigValidationError('Origin URL must not contain credentials');
  }
  return parsed.origin;
}

export function validateConfigPatch(patch, currentConfig = DEFAULT_CONFIG) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ConfigValidationError('Configuration payload must be a JSON object');
  }

  const next = { ...currentConfig };

  if (patch.policy !== undefined) {
    if (typeof patch.policy !== 'string') {
      throw new ConfigValidationError('policy must be a string (FIFO, LRU, or LFU)');
    }
    const normalized = patch.policy.trim().toUpperCase();
    if (!SUPPORTED_POLICIES.includes(normalized)) {
      throw new ConfigValidationError(`Unsupported policy "${patch.policy}". Allowed: ${SUPPORTED_POLICIES.join(', ')}`);
    }
    next.policy = normalized;
  }

  if (patch.maxEntries !== undefined) {
    if (!Number.isInteger(patch.maxEntries) || patch.maxEntries < 1 || patch.maxEntries > 1_000_000) {
      throw new ConfigValidationError('maxEntries must be an integer between 1 and 1000000');
    }
    next.maxEntries = patch.maxEntries;
  }

  if (patch.maxBytes !== undefined) {
    if (typeof patch.maxBytes !== 'number' || !Number.isFinite(patch.maxBytes) || patch.maxBytes < 1) {
      throw new ConfigValidationError('maxBytes must be a positive finite number');
    }
    next.maxBytes = Math.floor(patch.maxBytes);
  }

  if (patch.defaultTtlMs !== undefined) {
    if (patch.defaultTtlMs === null || patch.defaultTtlMs === 0) {
      next.defaultTtlMs = null;
    } else if (
      typeof patch.defaultTtlMs !== 'number' ||
      !Number.isFinite(patch.defaultTtlMs) ||
      patch.defaultTtlMs < 0
    ) {
      throw new ConfigValidationError('defaultTtlMs must be a non-negative finite number or null');
    } else {
      next.defaultTtlMs = Math.floor(patch.defaultTtlMs);
    }
  }

  if (patch.requestTimeoutMs !== undefined) {
    if (
      typeof patch.requestTimeoutMs !== 'number' ||
      !Number.isFinite(patch.requestTimeoutMs) ||
      patch.requestTimeoutMs < 50 ||
      patch.requestTimeoutMs > 60000
    ) {
      throw new ConfigValidationError('requestTimeoutMs must be between 50 and 60000 ms');
    }
    next.requestTimeoutMs = Math.floor(patch.requestTimeoutMs);
  }

  if (patch.maxResponseSizeBytes !== undefined) {
    if (
      typeof patch.maxResponseSizeBytes !== 'number' ||
      !Number.isFinite(patch.maxResponseSizeBytes) ||
      patch.maxResponseSizeBytes < 1 ||
      patch.maxResponseSizeBytes > 100 * 1024 * 1024
    ) {
      throw new ConfigValidationError('maxResponseSizeBytes must be between 1 and 104857600 bytes');
    }
    next.maxResponseSizeBytes = Math.floor(patch.maxResponseSizeBytes);
  }

  if (patch.allowLocalhostInDev !== undefined) {
    if (typeof patch.allowLocalhostInDev !== 'boolean') {
      throw new ConfigValidationError('allowLocalhostInDev must be a boolean');
    }
    next.allowLocalhostInDev = patch.allowLocalhostInDev;
  }

  if (patch.allowedOrigins !== undefined) {
    if (!Array.isArray(patch.allowedOrigins)) {
      throw new ConfigValidationError('allowedOrigins must be an array of origin URLs');
    }
    const normalizedOrigins = [...new Set(patch.allowedOrigins.map((origin) => normalizeOrigin(origin)))];
    next.allowedOrigins = normalizedOrigins;
  }

  return next;
}

export class ConfigStore {
  constructor({ configPath = DEFAULT_CONFIG_PATH, initialConfig = null, persist = true } = {}) {
    this.configPath = configPath;
    this.persist = persist;
    this.config = this._load(initialConfig);
  }

  _load(initialConfig) {
    let base = { ...DEFAULT_CONFIG };
    if (this.persist && this.configPath && fs.existsSync(this.configPath)) {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const parsed = JSON.parse(raw);
      base = validateConfigPatch(parsed, base);
    }
    if (process.env.ALLOWED_ORIGINS && !initialConfig?.allowedOrigins) {
      const envOrigins = process.env.ALLOWED_ORIGINS.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (envOrigins.length > 0) {
        base = validateConfigPatch({ allowedOrigins: envOrigins }, base);
      }
    }
    if (initialConfig) {
      base = validateConfigPatch(initialConfig, base);
    }
    return base;
  }

  getConfig() {
    return {
      ...this.config,
      allowedOrigins: [...this.config.allowedOrigins],
    };
  }

  updateConfig(patch) {
    const validated = validateConfigPatch(patch, this.config);
    this.config = validated;
    if (this.persist && this.configPath) {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
    }
    return this.getConfig();
  }
}
