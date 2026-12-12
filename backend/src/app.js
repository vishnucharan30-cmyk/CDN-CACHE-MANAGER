import express from 'express';
import { ConfigStore, ConfigValidationError } from './config/configStore.js';
import { CacheManager } from './cache/cacheManager.js';
import { OriginManager, OriginFetchError } from './proxy/originManager.js';
import { ProxySecurityError } from './proxy/ssrfGuard.js';
import { createProxyRouter } from './proxy/proxyRouter.js';
import { createManagementRouter } from './api/managementRouter.js';

export function createApp({
  configPath,
  initialConfig,
  persistConfig = true,
  now = () => Date.now(),
  environment = process.env.NODE_ENV || 'development',
  lookupFn,
  benchmarkResultsPath,
  maxHistoryEntries = 100,
  corsOrigin = process.env.CORS_ORIGIN || '',
} = {}) {
  const configStore = new ConfigStore({
    configPath,
    initialConfig,
    persist: persistConfig,
  });
  const cacheManager = new CacheManager({ configStore, now, maxHistoryEntries });
  const originManager = new OriginManager({ configStore, environment });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  const allowedCorsOrigins = corsOrigin
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (allowedCorsOrigins.length > 0) {
    app.use((req, res, next) => {
      const reqOrigin = req.headers.origin;
      if (reqOrigin && allowedCorsOrigins.includes(reqOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });
  }

  app.use('/api', createManagementRouter({ cacheManager, configStore, benchmarkResultsPath }));
  app.use('/', createProxyRouter({ cacheManager, originManager, configStore, environment, lookupFn }));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
  });

  // Centralized error handler avoids leaking internal stack traces or sensitive data.
  app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request body', code: 'INVALID_JSON' });
      return;
    }

    if (
      err instanceof ConfigValidationError ||
      err instanceof ProxySecurityError ||
      err instanceof OriginFetchError
    ) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code || 'BAD_REQUEST',
      });
      return;
    }

    res.status(500).json({
      error: 'Internal proxy server error',
      code: 'INTERNAL_ERROR',
    });
  });

  return { app, configStore, cacheManager, originManager };
}
