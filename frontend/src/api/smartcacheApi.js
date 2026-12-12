/**
 * Centralized API client for communicating with the SmartCache Express backend
 * through the Vite dev proxy (/api -> http://localhost:4000).
 */

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message =
      typeof data === 'object' && data !== null && data.error
        ? data.error
        : `Request failed with status ${response.status}`;
    throw new Error(message);
  }
  return data;
}

export const smartcacheApi = {
  getHealth: () => requestJson('/api/health'),
  getStats: () => requestJson('/api/cache/stats'),
  getEntries: () => requestJson('/api/cache/entries'),
  getConfig: () => requestJson('/api/cache/config'),
  getHistory: (limit = 50) => requestJson(`/api/cache/history?limit=${limit}`),
  getBenchmarks: () => requestJson('/api/benchmarks'),
};
