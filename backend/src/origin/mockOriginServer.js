import http from 'node:http';
import { pathToFileURL } from 'node:url';

export function createMockOriginServer({ slowDelayMs = 400, oversizedBytes = 64 * 1024 } = {}) {
  const requestCounts = new Map();
  let versionCounter = 0;

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    requestCounts.set(pathname, (requestCounts.get(pathname) || 0) + 1);
    versionCounter += 1;

    if (pathname === '/products') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
        ETag: `"products-v${versionCounter}"`,
        'Last-Modified': 'Sat, 12 Dec 2026 10:00:00 GMT',
        Connection: 'keep-alive',
      });
      res.end(
        JSON.stringify({
          originFetchNumber: requestCounts.get(pathname),
          products: [
            { id: 1, name: 'CDN Edge Node', price: 199 },
            { id: 2, name: 'SmartCache Router', price: 299 },
          ],
        })
      );
      return;
    }

    if (pathname.startsWith('/items/')) {
      const itemId = pathname.slice('/items/'.length);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=120',
        ETag: `"item-${itemId}-v${versionCounter}"`,
      });
      res.end(
        JSON.stringify({
          id: itemId,
          originFetchNumber: requestCounts.get(pathname),
          version: versionCounter,
        })
      );
      return;
    }

    if (pathname === '/assets/style.css') {
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      });
      res.end('body { font-family: sans-serif; margin: 0; }\n');
      return;
    }

    if (pathname === '/short-ttl') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=2',
      });
      res.end(JSON.stringify({ fetchCount: requestCounts.get(pathname) }));
      return;
    }

    if (pathname === '/no-store') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ secret: false, fetchCount: requestCounts.get(pathname) }));
      return;
    }

    if (pathname === '/private') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, max-age=60',
      });
      res.end(JSON.stringify({ user: 'student', fetchCount: requestCounts.get(pathname) }));
      return;
    }

    if (pathname === '/with-cookie') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
        'Set-Cookie': 'session=abc123; HttpOnly; Path=/',
      });
      res.end(JSON.stringify({ ok: true, fetchCount: requestCounts.get(pathname) }));
      return;
    }

    if (pathname === '/slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ delayed: true }));
        }
      }, slowDelayMs);
      return;
    }

    if (pathname === '/oversized') {
      const payload = Buffer.alloc(oversizedBytes, 'x');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': String(payload.length),
      });
      res.end(payload);
      return;
    }

    if (pathname === '/error') {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Simulated origin internal error' }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found on origin' }));
  });

  return {
    server,
    getRequestCount(pathname) {
      return requestCounts.get(pathname) || 0;
    },
    resetCounts() {
      requestCounts.clear();
    },
  };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const PORT = Number.parseInt(process.env.ORIGIN_PORT || '5001', 10);
  const { server } = createMockOriginServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Mock origin server listening on http://localhost:${PORT}`);
  });
}
