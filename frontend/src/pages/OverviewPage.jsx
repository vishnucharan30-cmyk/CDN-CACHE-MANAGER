import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { smartcacheApi } from '../api/smartcacheApi';

const REFRESH_INTERVAL_MS = 5000;

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUptime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function StatCard({ label, value, hint, accent = 'slate' }) {
  const accentStyles = {
    slate: 'border-slate-200',
    emerald: 'border-emerald-200 bg-emerald-50/30',
    amber: 'border-amber-200 bg-amber-50/30',
    indigo: 'border-indigo-200 bg-indigo-50/30',
  };

  return (
    <div className={`bg-white rounded-xl border p-4 shadow-xs ${accentStyles[accent] || accentStyles.slate}`}>
      <div className="text-xs font-medium uppercase tracking-wider text-slate-500">{label}</div>
      <div className="text-2xl font-bold text-slate-900 mt-1">{value}</div>
      {hint && <div className="text-xs text-slate-500 mt-1">{hint}</div>}
    </div>
  );
}

function TrafficTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;
  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-md p-3 text-xs space-y-1 max-w-xs">
      <div className="font-semibold text-slate-900">
        Request {point.label} ({point.cacheStatus})
      </div>
      <div className="text-slate-600 truncate" title={point.url}>
        {point.url}
      </div>
      <div className="text-emerald-700 font-medium">Cumulative Hits: {point.hits}</div>
      <div className="text-amber-700 font-medium">Cumulative Misses: {point.misses}</div>
      <div className="text-slate-500">
        Latency: {point.latencyMs} ms • Policy: {point.policy}
      </div>
    </div>
  );
}

export function OverviewPage() {
  const [stats, setStats] = useState(null);
  const [historyData, setHistoryData] = useState(null);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const timerRef = useRef(null);
  const abortRef = useRef(null);

  const fetchOverviewData = useCallback(async ({ manual = false } = {}) => {
    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    if (manual) {
      setIsRefreshing(true);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const [statsRes, historyRes, healthRes] = await Promise.all([
        smartcacheApi.getStats({ signal: controller.signal }),
        smartcacheApi.getHistory(50, { signal: controller.signal }),
        smartcacheApi.getHealth({ signal: controller.signal }),
      ]);

      if (!mountedRef.current) return;
      setStats(statsRes);
      setHistoryData(historyRes);
      setHealth(healthRes);
      setError('');
      setLastUpdated(new Date().toLocaleTimeString());
    } catch (err) {
      if (!mountedRef.current || err.name === 'AbortError') return;
      setHealth(null);
      setError(err.message || 'Unable to connect to SmartCache backend');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    const runCycle = async () => {
      await fetchOverviewData();
      if (mountedRef.current) {
        timerRef.current = setTimeout(runCycle, REFRESH_INTERVAL_MS);
      }
    };

    runCycle();

    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, [fetchOverviewData]);

  const chartData = useMemo(() => {
    const items = historyData?.history || [];
    let cumulativeHits = 0;
    let cumulativeMisses = 0;

    return items.map((entry) => {
      if (entry.cacheStatus === 'HIT') {
        cumulativeHits += 1;
      } else {
        cumulativeMisses += 1;
      }
      return {
        label: `#${entry.id}`,
        hits: cumulativeHits,
        misses: cumulativeMisses,
        cacheStatus: entry.cacheStatus,
        latencyMs: entry.latencyMs,
        policy: entry.policy,
        url: entry.url,
      };
    });
  }, [historyData]);

  const isBackendHealthy = health?.status === 'ok';
  const totalRequests = stats ? stats.totalProxyRequests ?? stats.requests : 0;
  const maxEntriesLabel =
    stats && stats.maxEntries !== null && stats.maxEntries !== Infinity
      ? stats.maxEntries.toLocaleString()
      : '∞';

  return (
    <div className="space-y-6">
      {/* Top Bar: Backend Health Indicator & Refresh Controls */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border ${
              isBackendHealthy
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-rose-50 text-rose-700 border-rose-200'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isBackendHealthy ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
            />
            {isBackendHealthy ? 'Backend Healthy' : 'Backend Disconnected'}
          </span>

          {isBackendHealthy ? (
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Service: <strong className="text-slate-900">{health.service}</strong>
              </span>
              <span>
                Policy: <strong className="text-indigo-700">{health.policy}</strong>
              </span>
              <span>
                Uptime: <strong className="text-slate-900">{formatUptime(health.uptimeSeconds)}</strong>
              </span>
            </div>
          ) : (
            <span className="text-xs text-rose-700">
              {loading ? 'Checking backend health...' : 'Waiting for backend on localhost:4000'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-500">
            {lastUpdated ? `Updated ${lastUpdated} (5s auto)` : 'Polling every 5s'}
          </span>
          <button
            type="button"
            onClick={() => fetchOverviewData({ manual: true })}
            disabled={isRefreshing || loading}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* API Error Banner */}
      {error && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-4 text-sm flex flex-wrap items-center justify-between gap-2"
        >
          <div>
            <span className="font-semibold">Backend Connection Error:</span> {error}
          </div>
          <span className="text-xs text-rose-700">
            Ensure the Express proxy is running on port 4000.
          </span>
        </div>
      )}

      {/* Initial Loading State */}
      {loading && !stats ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="bg-white rounded-xl border border-slate-200 p-4 h-24 animate-pulse"
            >
              <div className="h-3 w-24 bg-slate-200 rounded" />
              <div className="h-7 w-20 bg-slate-200 rounded mt-3" />
            </div>
          ))}
        </div>
      ) : (
        /* Six Required Live Metrics */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <StatCard
            label="Total Requests"
            value={stats ? totalRequests.toLocaleString() : '—'}
            hint={
              stats
                ? `Avg latency: ${stats.averageLatencyMs} ms${
                    stats.bypassedRequests > 0 ? ` • ${stats.bypassedRequests} bypassed` : ''
                  }`
                : 'No data'
            }
          />
          <StatCard
            label="Cache Hits"
            value={stats ? stats.hits.toLocaleString() : '—'}
            hint={
              stats
                ? `HIT avg: ${stats.hitAverageLatencyMs} ms • Saved ${formatBytes(
                    stats.bandwidthSavedBytes
                  )}`
                : 'No data'
            }
            accent="emerald"
          />
          <StatCard
            label="Cache Misses"
            value={stats ? stats.misses.toLocaleString() : '—'}
            hint={stats ? `MISS avg: ${stats.missAverageLatencyMs} ms` : 'No data'}
            accent="amber"
          />
          <StatCard
            label="Hit Rate"
            value={stats ? `${(stats.hitRate * 100).toFixed(1)}%` : '—'}
            hint={
              stats
                ? `Miss rate: ${(stats.missRate * 100).toFixed(1)}% (${stats.requests} lookups)`
                : 'No data'
            }
            accent="indigo"
          />
          <StatCard
            label="Evictions"
            value={stats ? stats.evictions.toLocaleString() : '—'}
            hint={stats ? `${stats.expirations} TTL expirations` : 'No data'}
          />
          <StatCard
            label="Cache Capacity"
            value={stats ? `${stats.entries} / ${maxEntriesLabel}` : '—'}
            hint={stats ? `${formatBytes(stats.currentBytes)} stored in memory` : 'No data'}
          />
        </div>
      )}

      {/* HIT / MISS Traffic Chart from /api/cache/history */}
      <section className="bg-white rounded-xl border border-slate-200 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              HIT / MISS Traffic Trend
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Cumulative cache hits vs. misses across the latest {historyData?.count ?? 0} proxy requests
            </p>
          </div>
          {historyData && (
            <div className="text-xs text-slate-600 flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" />
                HIT Avg: <strong>{historyData.hitAverageLatencyMs} ms</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-500" />
                MISS Avg: <strong>{historyData.missAverageLatencyMs} ms</strong>
              </span>
            </div>
          )}
        </div>

        {chartData.length === 0 ? (
          <div className="h-64 rounded-lg border border-dashed border-slate-200 bg-slate-50 flex flex-col items-center justify-center text-center p-6">
            <div className="text-sm font-medium text-slate-700">
              No proxy traffic recorded yet
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-md">
              Send requests to{' '}
              <code className="bg-white px-1.5 py-0.5 rounded border border-slate-200">
                GET /proxy?url=http://localhost:5001/products
              </code>{' '}
              to observe live HIT and MISS traffic trends.
            </p>
          </div>
        ) : (
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  tickLine={false}
                />
                <Tooltip content={<TrafficTooltip />} />
                <Legend />
                <Area
                  type="monotone"
                  dataKey="hits"
                  name="Cumulative HITs"
                  stroke="#10b981"
                  fill="#10b981"
                  fillOpacity={0.2}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="misses"
                  name="Cumulative MISSes"
                  stroke="#f59e0b"
                  fill="#f59e0b"
                  fillOpacity={0.2}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
