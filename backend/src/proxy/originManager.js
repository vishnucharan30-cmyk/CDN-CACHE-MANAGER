import http from 'node:http';
import https from 'node:https';
import { validateProxyTarget, ProxySecurityError } from './ssrfGuard.js';

// RFC 7230 Section 6.1 hop-by-hop headers that proxies must never forward.
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
]);

export class OriginFetchError extends Error {
  constructor(message, statusCode = 502, code = 'ORIGIN_FETCH_ERROR') {
    super(message);
    this.name = 'OriginFetchError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Strip RFC 7230 hop-by-hop headers (plus any listed in the Connection header)
 * from an incoming/outgoing header dictionary.
 */
export function stripHopByHopHeaders(rawHeaders = {}) {
  const connectionHeader = rawHeaders.connection || rawHeaders.Connection;
  const dynamicHopHeaders = new Set();
  if (typeof connectionHeader === 'string') {
    for (const token of connectionHeader.split(',')) {
      const trimmed = token.trim().toLowerCase();
      if (trimmed) {
        dynamicHopHeaders.add(trimmed);
      }
    }
  }

  const cleaned = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || dynamicHopHeaders.has(lower)) {
      continue;
    }
    cleaned[lower] = value;
  }
  return cleaned;
}

/**
 * OriginManager validates target URLs against SSRF/allowlist rules and fetches
 * origin responses using Node http/https with strict timeouts and streaming byte caps.
 */
export class OriginManager {
  constructor({ configStore, environment = process.env.NODE_ENV || 'development' }) {
    this.configStore = configStore;
    this.environment = environment;
  }

  async fetch(rawUrl, clientHeaders = {}) {
    const config = this.configStore.getConfig();
    const validated = await validateProxyTarget(rawUrl, {
      allowedOrigins: config.allowedOrigins,
      allowLocalhostInDev: config.allowLocalhostInDev,
      environment: this.environment,
    });
    return this.fetchValidated(validated, clientHeaders, config);
  }

  async fetchValidated(validated, clientHeaders = {}, configOverride = null) {
    const config = configOverride ?? this.configStore.getConfig();
    const outboundHeaders = stripHopByHopHeaders(clientHeaders);
    // Avoid forwarding client cookies/auth or host overrides blindly to public origin fetch
    delete outboundHeaders.host;
    delete outboundHeaders.cookie;
    delete outboundHeaders.authorization;
    delete outboundHeaders['content-length'];
    if (!outboundHeaders['user-agent']) {
      outboundHeaders['user-agent'] = 'SmartCache-Proxy/1.0';
    }

    return this._executeHttpRequest(validated, outboundHeaders, {
      timeoutMs: config.requestTimeoutMs,
      maxResponseSizeBytes: config.maxResponseSizeBytes,
    });
  }

  _executeHttpRequest(validated, headers, { timeoutMs, maxResponseSizeBytes }) {
    const { parsedUrl, canonicalUrl, resolvedAddress, resolvedFamily } = validated;
    const transport = parsedUrl.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = transport.request(
        {
          protocol: parsedUrl.protocol,
          hostname: parsedUrl.hostname,
          port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
          path: `${parsedUrl.pathname}${parsedUrl.search}`,
          method: 'GET',
          headers,
          // Pin DNS lookup to the already-validated IP address to prevent DNS rebinding
          lookup: (_hostname, opts, cb) => {
            if (typeof opts === 'function') {
              opts(null, resolvedAddress, resolvedFamily);
              return;
            }
            if (opts && opts.all) {
              cb(null, [{ address: resolvedAddress, family: resolvedFamily }]);
              return;
            }
            cb(null, resolvedAddress, resolvedFamily);
          },
        },
        (res) => {
          const declaredLen = Number.parseInt(res.headers['content-length'], 10);
          if (Number.isFinite(declaredLen) && declaredLen > maxResponseSizeBytes) {
            res.destroy();
            req.destroy();
            fail(
              new OriginFetchError(
                `Origin response exceeds maxResponseSizeBytes (${maxResponseSizeBytes} bytes)`,
                502,
                'ORIGIN_RESPONSE_TOO_LARGE'
              )
            );
            return;
          }

          const chunks = [];
          let receivedBytes = 0;

          res.on('data', (chunk) => {
            receivedBytes += chunk.length;
            if (receivedBytes > maxResponseSizeBytes) {
              res.destroy();
              req.destroy();
              fail(
                new OriginFetchError(
                  `Origin response exceeded maxResponseSizeBytes (${maxResponseSizeBytes} bytes)`,
                  502,
                  'ORIGIN_RESPONSE_TOO_LARGE'
                )
              );
              return;
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            if (settled) return;
            settled = true;
            const body = Buffer.concat(chunks, receivedBytes);
            const cleanedHeaders = stripHopByHopHeaders(res.headers);
            resolve({
              url: canonicalUrl,
              statusCode: res.statusCode ?? 502,
              headers: cleanedHeaders,
              body,
              sizeBytes: body.length,
            });
          });

          res.on('error', () => {
            fail(new OriginFetchError('Origin response stream failed', 502, 'ORIGIN_STREAM_ERROR'));
          });
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        fail(
          new OriginFetchError(
            `Origin request timed out after ${timeoutMs}ms`,
            504,
            'ORIGIN_TIMEOUT'
          )
        );
      });

      req.on('error', (err) => {
        if (err instanceof ProxySecurityError || err instanceof OriginFetchError) {
          fail(err);
          return;
        }
        fail(
          new OriginFetchError(
            `Failed to reach origin server (${err.code || 'CONNECTION_ERROR'})`,
            502,
            'ORIGIN_UNREACHABLE'
          )
        );
      });

      req.end();
    });
  }
}
