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
  getHealth: (options) => requestJson('/api/health', options),
  getStats: (options) => requestJson('/api/cache/stats', options),
  getEntries: (options) => requestJson('/api/cache/entries', options),
  getPolicy: (options) => requestJson('/api/cache/policy', options),
  setPolicy: (policy, options = {}) =>
    requestJson('/api/cache/policy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy }),
      ...options,
    }),
  getConfig: (options) => requestJson('/api/cache/config', options),
  updateConfig: (patch, options = {}) =>
    requestJson('/api/cache/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
      ...options,
    }),
  getHistory: (limit = 50, options) => requestJson(`/api/cache/history?limit=${limit}`, options),
  getBenchmarks: (options) => requestJson('/api/benchmarks', options),
  deleteEntry: (key, options = {}) =>
    requestJson(`/api/cache/${encodeURIComponent(key)}`, {
      method: 'DELETE',
      ...options,
    }),
  clearCache: (resetStats = false, options = {}) =>
    requestJson(`/api/cache${resetStats ? '?resetStats=true' : ''}`, {
      method: 'DELETE',
      ...options,
    }),
};
