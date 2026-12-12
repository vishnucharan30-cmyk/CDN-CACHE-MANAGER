import dns from 'node:dns/promises';
import net from 'node:net';

const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export class ProxySecurityError extends Error {
  constructor(message, statusCode = 403, code = 'PROXY_SECURITY_ERROR') {
    super(message);
    this.name = 'ProxySecurityError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function normalizeIpv6MappedIpv4(ip) {
  const lower = ip.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const rest = lower.slice(7);
    if (net.isIPv4(rest)) {
      return rest;
    }
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const high = Number.parseInt(hexParts[0], 16);
      const low = Number.parseInt(hexParts[1], 16);
      if (!Number.isNaN(high) && !Number.isNaN(low)) {
        return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
      }
    }
  }
  return ip;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt, baseStr, prefixBits) {
  const baseInt = ipv4ToInt(baseStr);
  const mask = prefixBits === 0 ? 0 : (0xffffffff << (32 - prefixBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function classifyIpAddress(rawIp) {
  const ip = normalizeIpv6MappedIpv4(rawIp);

  if (net.isIPv4(ip)) {
    const ipInt = ipv4ToInt(ip);
    if (inCidr4(ipInt, '127.0.0.0', 8)) return 'loopback';
    if (inCidr4(ipInt, '169.254.0.0', 16)) return 'link-local';
    if (
      inCidr4(ipInt, '10.0.0.0', 8) ||
      inCidr4(ipInt, '172.16.0.0', 12) ||
      inCidr4(ipInt, '192.168.0.0', 16)
    ) {
      return 'private';
    }
    if (
      inCidr4(ipInt, '0.0.0.0', 8) ||
      inCidr4(ipInt, '100.64.0.0', 10) ||
      inCidr4(ipInt, '192.0.0.0', 24) ||
      inCidr4(ipInt, '192.0.2.0', 24) ||
      inCidr4(ipInt, '198.18.0.0', 15) ||
      inCidr4(ipInt, '198.51.100.0', 24) ||
      inCidr4(ipInt, '203.0.113.0', 24) ||
      inCidr4(ipInt, '224.0.0.0', 4) ||
      inCidr4(ipInt, '240.0.0.0', 4)
    ) {
      return 'reserved';
    }
    return 'public';
  }

  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1') return 'loopback';
    if (lower === '::') return 'reserved';
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return 'link-local';
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) {
      return 'private';
    }
    if (lower.startsWith('ff')) {
      return 'reserved';
    }
    return 'public';
  }

  return 'reserved';
}

/**
 * Validate and authorize a target URL against allowlisted origins and SSRF rules.
 * Returns { parsedUrl, canonicalUrl, resolvedAddress, resolvedFamily }.
 */
export async function validateProxyTarget(
  rawUrl,
  {
    allowedOrigins = [],
    allowLocalhostInDev = true,
    environment = process.env.NODE_ENV || 'development',
    lookupFn = (hostname) => dns.lookup(hostname, { all: true }),
  } = {}
) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ProxySecurityError('Query parameter "url" is required', 400, 'INVALID_URL');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl.trim());
  } catch {
    throw new ProxySecurityError('Invalid target URL format', 400, 'INVALID_URL');
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new ProxySecurityError(
      `Unsupported URL protocol "${parsedUrl.protocol}". Only http and https are allowed`,
      400,
      'INVALID_PROTOCOL'
    );
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new ProxySecurityError('Credentials in target URL are not permitted', 400, 'CREDENTIALS_NOT_ALLOWED');
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (METADATA_HOSTNAMES.has(hostname)) {
    throw new ProxySecurityError('Cloud metadata hostnames are blocked', 403, 'SSRF_BLOCKED');
  }

  // Enforce explicit origin allowlisting (never act as an unrestricted open proxy)
  if (!allowedOrigins.includes(parsedUrl.origin)) {
    throw new ProxySecurityError(
      `Origin "${parsedUrl.origin}" is not in the configured allowedOrigins list`,
      403,
      'ORIGIN_NOT_ALLOWED'
    );
  }

  const isDevLocalhostAllowed = environment !== 'production' && allowLocalhostInDev;
  const bareHost = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

  let records;
  if (net.isIP(bareHost)) {
    records = [{ address: bareHost, family: net.isIPv4(bareHost) ? 4 : 6 }];
  } else {
    try {
      records = await lookupFn(bareHost);
    } catch {
      throw new ProxySecurityError(`Unable to resolve origin host "${hostname}"`, 502, 'DNS_RESOLUTION_FAILED');
    }
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new ProxySecurityError(`No DNS records found for "${hostname}"`, 502, 'DNS_RESOLUTION_FAILED');
  }

  // Verify every resolved address to avoid split-horizon or DNS rebinding SSRF
  for (const record of records) {
    const classification = classifyIpAddress(record.address);
    if (classification === 'link-local') {
      throw new ProxySecurityError('Link-local and metadata IP addresses are blocked', 403, 'SSRF_BLOCKED');
    }
    if (classification === 'loopback') {
      const explicitLocalhost = LOOPBACK_HOSTNAMES.has(hostname);
      if (!isDevLocalhostAllowed || !explicitLocalhost) {
        throw new ProxySecurityError(
          'Loopback addresses are blocked outside explicit local development configuration',
          403,
          'SSRF_BLOCKED'
        );
      }
      continue;
    }
    if (classification === 'private' || classification === 'reserved') {
      throw new ProxySecurityError(
        `Private or reserved destination IP (${classification}) is blocked`,
        403,
        'SSRF_BLOCKED'
      );
    }
  }

  // Prefer IPv4 when available for local dev servers bound on 127.0.0.1 / localhost
  const preferred = records.find((r) => r.family === 4) ?? records[0];

  return {
    parsedUrl,
    canonicalUrl: parsedUrl.href,
    resolvedAddress: preferred.address,
    resolvedFamily: preferred.family,
  };
}
