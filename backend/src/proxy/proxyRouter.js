import express from 'express';
import { performance } from 'node:perf_hooks';
import { validateProxyTarget } from './ssrfGuard.js';

function applyOriginHeaders(res, headers = {}) {
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    // Express calculates exact Content-Length for the buffered body; avoid duplicates
    if (lower === 'content-length') continue;
    res.setHeader(name, value);
  }
}

export function createProxyRouter({
  cacheManager,
  originManager,
  configStore,
  environment = process.env.NODE_ENV || 'development',
  lookupFn,
}) {
  const router = express.Router();

  router.get('/proxy', async (req, res, next) => {
    const startMs = performance.now();
    try {
      const config = configStore.getConfig();
      const validated = await validateProxyTarget(req.query.url, {
        allowedOrigins: config.allowedOrigins,
        allowLocalhostInDev: config.allowLocalhostInDev,
        environment,
        lookupFn,
      });

      const cacheKey = validated.canonicalUrl;
      const activePolicy = cacheManager.getActivePolicy();
      const lookup = cacheManager.get(cacheKey, req.headers);

      if (lookup.hit) {
        const { entry, remainingTtlSeconds } = lookup;
        applyOriginHeaders(res, entry.headers);
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('X-Cache-Policy', activePolicy);
        if (remainingTtlSeconds !== null) {
          res.setHeader('X-Cache-TTL', String(remainingTtlSeconds));
        }
        cacheManager.recordProxyRequest({
          url: cacheKey,
          statusCode: entry.statusCode,
          cacheStatus: 'HIT',
          policy: activePolicy,
          latencyMs: performance.now() - startMs,
          sizeBytes: entry.sizeBytes,
          bypassed: false,
        });
        res.status(entry.statusCode).send(entry.body);
        return;
      }

      const originResponse = await originManager.fetchValidated(validated, req.headers, config);
      const storeResult = cacheManager.storeIfEligible(cacheKey, req.headers, originResponse);

      applyOriginHeaders(res, originResponse.headers);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('X-Cache-Policy', activePolicy);
      if (storeResult.stored && storeResult.remainingTtlSeconds !== null) {
        res.setHeader('X-Cache-TTL', String(storeResult.remainingTtlSeconds));
      }

      cacheManager.recordProxyRequest({
        url: cacheKey,
        statusCode: originResponse.statusCode,
        cacheStatus: 'MISS',
        policy: activePolicy,
        latencyMs: performance.now() - startMs,
        sizeBytes: originResponse.sizeBytes,
        bypassed: lookup.bypassed,
      });
      res.status(originResponse.statusCode).send(originResponse.body);
    } catch (err) {
      next(err);
    }
  });

  router.all('/proxy', (_req, res) => {
    res.status(405).json({
      error: 'Method Not Allowed. SmartCache proxy currently supports GET requests only.',
    });
  });

  return router;
}
