import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createMockOriginServer } from '../src/origin/mockOriginServer.js';

function startServer(appOrServer) {
  return new Promise((resolve) => {
    const srv = appOrServer.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ server: srv, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(srv) {
  return new Promise((resolve, reject) => {
    srv.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('Phase 2 Dashboard Backend Support APIs', () => {
  let origin;
  let originUrl;
  let proxyInstance;
  let proxyBaseUrl;

  before(async () => {
    origin = createMockOriginServer();
    const startedOrigin = await startServer(origin.server);
    origin.httpServer = startedOrigin.server;
    originUrl = `http://localhost:${startedOrigin.port}`;

    const { app } = createApp({
      persistConfig: false,
      maxHistoryEntries: 5,
      environment: 'development',
      initialConfig: {
        policy: 'LRU',
        maxEntries: 10,
        maxBytes: 1024 * 1024,
        defaultTtlMs: 60_000,
        allowLocalhostInDev: true,
        allowedOrigins: [originUrl],
      },
    });

    proxyInstance = await startServer(app);
    proxyBaseUrl = proxyInstance.baseUrl;
  });

  after(async () => {
    await closeServer(proxyInstance.server);
    await closeServer(origin.httpServer);
  });

  beforeEach(async () => {
    origin.resetCounts();
    await fetch(`${proxyBaseUrl}/api/cache?resetStats=true`, { method: 'DELETE' });
  });

  it('GET /api/benchmarks returns actual measured benchmark-results.json', async () => {
    const res = await fetch(`${proxyBaseUrl}/api/benchmarks`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.generatedAt);
    assert.ok(body.environment);
    assert.ok(body.config);
    assert.ok(Array.isArray(body.comparisons));
    assert.equal(body.comparisons.length, 54);
  });

  it('GET /api/benchmarks returns 404 when benchmark file is missing', async () => {
    const { app } = createApp({
      persistConfig: false,
      benchmarkResultsPath: path.resolve('/nonexistent/smartcache-missing-benchmarks.json'),
    });
    const missingSrv = await startServer(app);
    try {
      const res = await fetch(`${missingSrv.baseUrl}/api/benchmarks`);
      assert.equal(res.status, 404);
      const body = await res.json();
      assert.equal(body.code, 'BENCHMARK_RESULTS_NOT_FOUND');
    } finally {
      await closeServer(missingSrv.server);
    }
  });

  it('GET /api/cache/history records bounded history and HIT/MISS latencies', async () => {
    const target = `${originUrl}/products`;

    // First request -> MISS, second -> HIT
    const r1 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(r1.headers.get('x-cache'), 'MISS');
    const r2 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(r2.headers.get('x-cache'), 'HIT');

    const stats = await (await fetch(`${proxyBaseUrl}/api/cache/stats`)).json();
    assert.equal(stats.hits, 1);
    assert.equal(stats.misses, 1);
    assert.ok(typeof stats.hitAverageLatencyMs === 'number' && stats.hitAverageLatencyMs >= 0);
    assert.ok(typeof stats.missAverageLatencyMs === 'number' && stats.missAverageLatencyMs >= 0);

    const histRes = await fetch(`${proxyBaseUrl}/api/cache/history`);
    assert.equal(histRes.status, 200);
    const histBody = await histRes.json();
    assert.equal(histBody.count, 2);
    assert.equal(histBody.maxHistoryEntries, 5);
    assert.equal(histBody.history[0].cacheStatus, 'MISS');
    assert.equal(histBody.history[1].cacheStatus, 'HIT');
    assert.equal(histBody.history[0].url, target);
    assert.equal(histBody.history[0].headers, undefined); // never expose request headers

    // Exceed maxHistoryEntries (5) to verify bounded eviction of old history entries
    for (let i = 0; i < 6; i += 1) {
      await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(`${originUrl}/items/${i}`)}`);
    }
    const bounded = await (await fetch(`${proxyBaseUrl}/api/cache/history`)).json();
    assert.equal(bounded.count, 5);

    const limited = await (await fetch(`${proxyBaseUrl}/api/cache/history?limit=2`)).json();
    assert.equal(limited.count, 2);
  });

  it('supports optional CORS_ORIGIN allowlist for split frontend/backend deployments', async () => {
    const { app } = createApp({
      persistConfig: false,
      corsOrigin: 'https://dashboard.example.com',
    });
    const srv = await startServer(app);
    try {
      const allowedRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: { Origin: 'https://dashboard.example.com' },
      });
      assert.equal(allowedRes.status, 200);
      assert.equal(
        allowedRes.headers.get('access-control-allow-origin'),
        'https://dashboard.example.com'
      );

      const disallowedRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(disallowedRes.headers.get('access-control-allow-origin'), null);
    } finally {
      await closeServer(srv.server);
    }
  });
});
