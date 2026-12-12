import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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

describe('SmartCache HTTP Proxy & Management API Integration', () => {
  let origin;
  let originUrl;
  let clockMs;
  let proxyInstance;
  let proxyBaseUrl;

  before(async () => {
    origin = createMockOriginServer({ slowDelayMs: 300, oversizedBytes: 4096 });
    const startedOrigin = await startServer(origin.server);
    origin.httpServer = startedOrigin.server;
    originUrl = `http://localhost:${startedOrigin.port}`;

    clockMs = 1_000_000;
    const { app } = createApp({
      persistConfig: false,
      now: () => clockMs,
      environment: 'development',
      initialConfig: {
        policy: 'LRU',
        maxEntries: 3,
        maxBytes: 1024 * 1024,
        defaultTtlMs: 60_000,
        requestTimeoutMs: 120,
        maxResponseSizeBytes: 2048,
        allowLocalhostInDev: true,
        allowedOrigins: [originUrl, `http://127.0.0.1:${startedOrigin.port}`],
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
    clockMs = 1_000_000;
    await fetch(`${proxyBaseUrl}/api/cache?resetStats=true`, { method: 'DELETE' });
    await fetch(`${proxyBaseUrl}/api/cache/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: 'LRU' }),
    });
    await fetch(`${proxyBaseUrl}/api/cache/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxEntries: 3,
        maxBytes: 1024 * 1024,
        defaultTtlMs: 60_000,
        requestTimeoutMs: 120,
        maxResponseSizeBytes: 2048,
      }),
    });
  });

  it('1 & 2. First request produces MISS and repeated request produces HIT without hitting origin', async () => {
    const target = `${originUrl}/products`;

    const first = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-cache'), 'MISS');
    assert.equal(first.headers.get('x-cache-policy'), 'LRU');
    assert.equal(first.headers.get('x-cache-ttl'), '60');
    assert.ok(first.headers.get('etag'));
    assert.equal(first.headers.get('last-modified'), 'Sat, 12 Dec 2026 10:00:00 GMT');
    const body1 = await first.json();
    assert.equal(body1.originFetchNumber, 1);
    assert.equal(origin.getRequestCount('/products'), 1);

    // Advance 10 seconds -> still valid with 50s remaining TTL
    clockMs += 10_000;
    const second = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-cache'), 'HIT');
    assert.equal(second.headers.get('x-cache-policy'), 'LRU');
    assert.equal(second.headers.get('x-cache-ttl'), '50');
    assert.equal(second.headers.get('etag'), first.headers.get('etag'));
    const body2 = await second.json();
    assert.equal(body2.originFetchNumber, 1);
    assert.equal(origin.getRequestCount('/products'), 1);
  });

  it('3. Expired entry produces MISS and refreshes from origin', async () => {
    const target = `${originUrl}/short-ttl`; // max-age=2 => 2000ms

    const r1 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(r1.headers.get('x-cache'), 'MISS');
    assert.equal(r1.headers.get('x-cache-ttl'), '2');
    const b1 = await r1.json();
    assert.equal(b1.fetchCount, 1);

    clockMs += 1500;
    const r2 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(r2.headers.get('x-cache'), 'HIT');
    assert.equal(r2.headers.get('x-cache-ttl'), '1');

    // Past 2000ms expiration
    clockMs += 600;
    const r3 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(r3.headers.get('x-cache'), 'MISS');
    const b3 = await r3.json();
    assert.equal(b3.fetchCount, 2);
  });

  it('4. FIFO eviction works through actual proxy requests', async () => {
    await fetch(`${proxyBaseUrl}/api/cache/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: 'FIFO' }),
    });

    const urlA = `${originUrl}/items/a`;
    const urlB = `${originUrl}/items/b`;
    const urlC = `${originUrl}/items/c`;
    const urlD = `${originUrl}/items/d`;

    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlC)}`);

    // Access A (HIT) — must NOT protect A from FIFO eviction
    const hitA = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    assert.equal(hitA.headers.get('x-cache'), 'HIT');
    assert.equal(hitA.headers.get('x-cache-policy'), 'FIFO');

    // Fetch D -> evicts oldest inserted (A)
    const missD = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlD)}`);
    assert.equal(missD.headers.get('x-cache'), 'MISS');

    // A must now be MISS, while B stays HIT
    const afterA = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    assert.equal(afterA.headers.get('x-cache'), 'MISS');

    const stats = await (await fetch(`${proxyBaseUrl}/api/cache/stats`)).json();
    assert.equal(stats.policy, 'FIFO');
    assert.ok(stats.evictions >= 2);
  });

  it('5. LRU eviction works through actual proxy requests', async () => {
    const urlA = `${originUrl}/items/a`;
    const urlB = `${originUrl}/items/b`;
    const urlC = `${originUrl}/items/c`;
    const urlD = `${originUrl}/items/d`;

    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlC)}`);

    // Access A -> promotes A to MRU, making B the LRU
    const hitA = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    assert.equal(hitA.headers.get('x-cache'), 'HIT');

    // Fetch D -> evicts B
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlD)}`);

    // A is still a HIT, B is a MISS
    const checkA = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    assert.equal(checkA.headers.get('x-cache'), 'HIT');
    const checkB = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);
    assert.equal(checkB.headers.get('x-cache'), 'MISS');
  });

  it('6. LFU eviction works through actual proxy requests', async () => {
    await fetch(`${proxyBaseUrl}/api/cache/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: 'LFU' }),
    });

    const urlA = `${originUrl}/items/a`;
    const urlB = `${originUrl}/items/b`;
    const urlC = `${originUrl}/items/c`;
    const urlD = `${originUrl}/items/d`;

    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`); // freq 1
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`); // freq 1
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlC)}`); // freq 1

    // Elevate A to freq 3 and B to freq 2; C remains freq 1
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);

    // Insert D -> evicts C (lowest frequency = 1)
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlD)}`);

    const checkA = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    const checkB = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);
    const checkC = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlC)}`);
    assert.equal(checkA.headers.get('x-cache'), 'HIT');
    assert.equal(checkB.headers.get('x-cache'), 'HIT');
    assert.equal(checkC.headers.get('x-cache'), 'MISS');
  });

  it('7. Policy switching works, clears old entries, and validates inputs', async () => {
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(`${originUrl}/products`)}`);

    const current = await (await fetch(`${proxyBaseUrl}/api/cache/policy`)).json();
    assert.equal(current.policy, 'LRU');

    const switchRes = await fetch(`${proxyBaseUrl}/api/cache/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: 'LFU' }),
    });
    assert.equal(switchRes.status, 200);
    const switchBody = await switchRes.json();
    assert.equal(switchBody.previousPolicy, 'LRU');
    assert.equal(switchBody.policy, 'LFU');
    assert.equal(switchBody.entriesCleared, 1);

    const invalidRes = await fetch(`${proxyBaseUrl}/api/cache/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: 'RANDOM' }),
    });
    assert.equal(invalidRes.status, 400);
  });

  it('8 & 9. Cache clearing and individual URL invalidation work', async () => {
    const urlA = `${originUrl}/items/a`;
    const urlB = `${originUrl}/items/b`;

    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);

    // Invalidate urlA only
    const delOne = await fetch(`${proxyBaseUrl}/api/cache/${encodeURIComponent(urlA)}`, {
      method: 'DELETE',
    });
    assert.equal(delOne.status, 200);
    assert.equal((await delOne.json()).deleted, true);

    const afterDelA = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlA)}`);
    const afterDelB = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(urlB)}`);
    assert.equal(afterDelA.headers.get('x-cache'), 'MISS');
    assert.equal(afterDelB.headers.get('x-cache'), 'HIT');

    // Missing entry returns 404
    const delMissing = await fetch(
      `${proxyBaseUrl}/api/cache/${encodeURIComponent(`${originUrl}/missing`)}`,
      { method: 'DELETE' }
    );
    assert.equal(delMissing.status, 404);

    // Clear complete cache
    const clearRes = await fetch(`${proxyBaseUrl}/api/cache`, { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const stats = await (await fetch(`${proxyBaseUrl}/api/cache/stats`)).json();
    assert.equal(stats.entries, 0);
  });

  it('10. no-store, private, Set-Cookie, and authenticated requests are never cached', async () => {
    for (const path of ['/no-store', '/private', '/with-cookie']) {
      const target = `${originUrl}${path}`;
      const r1 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
      const r2 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(target)}`);
      assert.equal(r1.headers.get('x-cache'), 'MISS');
      assert.equal(r2.headers.get('x-cache'), 'MISS');
      assert.equal(origin.getRequestCount(path), 2);
    }

    // Authenticated client request must bypass cache
    const publicTarget = `${originUrl}/products`;
    await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(publicTarget)}`);
    const authRes = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(publicTarget)}`, {
      headers: { Authorization: 'Bearer secret-token' },
    });
    assert.equal(authRes.headers.get('x-cache'), 'MISS');
    assert.equal(origin.getRequestCount('/products'), 2);
  });

  it('11. Origin server failures, timeouts, and oversized responses are handled safely', async () => {
    // Origin 500 error is forwarded as 500 and NOT cached
    const errTarget = `${originUrl}/error`;
    const err1 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(errTarget)}`);
    const err2 = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(errTarget)}`);
    assert.equal(err1.status, 500);
    assert.equal(err2.status, 500);
    assert.equal(err2.headers.get('x-cache'), 'MISS');

    // Origin timeout -> 504 Gateway Timeout
    const slowTarget = `${originUrl}/slow`;
    const slowRes = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(slowTarget)}`);
    assert.equal(slowRes.status, 504);

    // Oversized response -> 502 Bad Gateway
    const bigTarget = `${originUrl}/oversized`;
    const bigRes = await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(bigTarget)}`);
    assert.equal(bigRes.status, 502);

    // Unreachable allowlisted origin -> 502 Bad Gateway
    const deadServer = http.createServer();
    const deadStarted = await startServer(deadServer);
    const deadOrigin = `http://localhost:${deadStarted.port}`;
    await closeServer(deadStarted.server);

    const cfgRes = await fetch(`${proxyBaseUrl}/api/cache/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allowedOrigins: [originUrl, deadOrigin],
      }),
    });
    assert.equal(cfgRes.status, 200);

    const unreachableRes = await fetch(
      `${proxyBaseUrl}/proxy?url=${encodeURIComponent(`${deadOrigin}/products`)}`
    );
    assert.equal(unreachableRes.status, 502);
  });

  it('12. Invalid URLs, non-allowlisted hosts, and SSRF targets are rejected', async () => {
    // Missing url query param
    assert.equal((await fetch(`${proxyBaseUrl}/proxy`)).status, 400);
    // Invalid URL
    assert.equal((await fetch(`${proxyBaseUrl}/proxy?url=not-a-valid-url`)).status, 400);
    // Unsupported protocol
    assert.equal((await fetch(`${proxyBaseUrl}/proxy?url=file:///etc/passwd`)).status, 400);
    // Credentials in URL
    assert.equal(
      (await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent(`${originUrl}`.replace('http://', 'http://user:pass@'))}`)).status,
      400
    );
    // Unapproved external host
    assert.equal(
      (await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent('https://example.com/data')}`)).status,
      403
    );
    // Cloud metadata & private IP targets
    assert.equal(
      (await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`)).status,
      403
    );
    assert.equal(
      (await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent('http://metadata.google.internal/')}`)).status,
      403
    );
    assert.equal(
      (await fetch(`${proxyBaseUrl}/proxy?url=${encodeURIComponent('http://10.0.0.1/admin')}`)).status,
      403
    );

    // Production mode must block localhost even if listed in allowedOrigins
    const prodApp = createApp({
      persistConfig: false,
      environment: 'production',
      initialConfig: {
        allowedOrigins: [originUrl],
        allowLocalhostInDev: true,
      },
    });
    const prodStarted = await startServer(prodApp.app);
    try {
      const prodRes = await fetch(
        `${prodStarted.baseUrl}/proxy?url=${encodeURIComponent(`${originUrl}/products`)}`
      );
      assert.equal(prodRes.status, 403);
    } finally {
      await closeServer(prodStarted.server);
    }
  });

  it('Health and config management endpoints validate and return expected payloads', async () => {
    const health = await fetch(`${proxyBaseUrl}/api/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.status, 'ok');

    const badConfig = await fetch(`${proxyBaseUrl}/api/cache/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxEntries: -5 }),
    });
    assert.equal(badConfig.status, 400);

    const goodConfig = await fetch(`${proxyBaseUrl}/api/cache/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxEntries: 50, defaultTtlMs: 30000 }),
    });
    assert.equal(goodConfig.status, 200);
    const cfgJson = await (await fetch(`${proxyBaseUrl}/api/cache/config`)).json();
    assert.equal(cfgJson.maxEntries, 50);
    assert.equal(cfgJson.defaultTtlMs, 30000);
  });
});
