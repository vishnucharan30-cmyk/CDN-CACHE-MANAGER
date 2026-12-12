import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { smartcacheApi } from '../api/smartcacheApi';
import { StatCard } from '../components/StatCard';
import { formatBytes, formatTimestamp } from '../utils/formatters';

const REFRESH_INTERVAL_MS = 5000;

function LatencyPointTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0].payload;
  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-md p-3 text-xs space-y-1 max-w-xs">
      <div className="font-semibold text-slate-900">
        Request #{item.id} • {item.cacheStatus}
      </div>
      <div className="text-slate-600 truncate" title={item.url}>
        {item.url}
      </div>
      <div className="text-indigo-700 font-medium">Latency: {item.latencyMs} ms</div>
      <div className="text-slate-500">
        {item.timeLabel} • Policy: {item.policy} • {formatBytes(item.sizeBytes)}
      </div>
    </div>
  );
}

export function AnalyticsPage() {
  const [stats, setStats] = useState(null);
  const [historyData, setHistoryData] = useState(null);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const timerRef = useRef(null);
  const abortRef = useRef(null);

  const fetchAnalytics = useCallback(async ({ manual = false } = {}) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (manual) setIsRefreshing(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const [statsRes, historyRes] = await Promise.all([
        smartcacheApi.getStats({ signal: controller.signal }),
        smartcacheApi.getHistory(100, { signal: controller.signal }),
      ]);
      if (!mountedRef.current) return;
      setStats(statsRes);
      setHistoryData(historyRes);
      setError('');
      setLastUpdated(new Date().toLocaleTimeString());
    } catch (err) {
      if (!mountedRef.current || err.name === 'AbortError') return;
      setError(err.message || 'Failed to load analytics data');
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
      await fetchAnalytics();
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
  }, [fetchAnalytics]);

  const historyItems = historyData?.history || [];

  const hitMissChartData = useMemo(() => {
    if (!stats) return [];
    return [
      { name: 'Cache HIT', value: stats.hits, color: '#10b981' },
      { name: 'Cache MISS', value: stats.misses, color: '#f59e0b' },
    ];
  }, [stats]);

  const latencyComparisonData = useMemo(() => {
    if (!stats) return [];
    return [
      {
        label: 'Cache HIT Avg',
        latencyMs: stats.hitAverageLatencyMs ?? 0,
        color: '#10b981',
      },
      {
        label: 'Cache MISS Avg',
        latencyMs: stats.missAverageLatencyMs ?? 0,
        color: '#f59e0b',
      },
      {
        label: 'Overall Avg',
        latencyMs: stats.averageLatencyMs ?? 0,
        color: '#6366f1',
      },
    ];
  }, [stats]);

  const activityTrendData = useMemo(
    () =>
      historyItems.map((entry) => ({
        ...entry,
        label: `#${entry.id}`,
        timeLabel: formatTimestamp(entry.timestamp),
        hitLatency: entry.cacheStatus === 'HIT' ? entry.latencyMs : null,
        missLatency: entry.cacheStatus === 'MISS' ? entry.latencyMs : null,
      })),
    [historyItems]
  );

  const filteredHistory = useMemo(() => {
    const newestFirst = [...historyItems].reverse();
    if (statusFilter === 'ALL') return newestFirst;
    return newestFirst.filter((entry) => entry.cacheStatus === statusFilter);
  }, [historyItems, statusFilter]);

  const maxBytes = stats?.maxBytes;
  const currentBytes = stats?.currentBytes ?? 0;
  const memoryUtilPct =
    typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.min(100, (currentBytes / maxBytes) * 100)
      : null;
  const entryUtilPct =
    stats && typeof stats.maxEntries === 'number' && Number.isFinite(stats.maxEntries) && stats.maxEntries > 0
      ? Math.min(100, (stats.entries / stats.maxEntries) * 100)
      : null;

  const hasRequests = (stats?.hits ?? 0) + (stats?.misses ?? 0) > 0;

  return (
    <div className="space-y-6">
      {/* Top Toolbar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-slate-600">
          Live proxy telemetry for policy{' '}
          <strong className="text-indigo-700">{stats?.policy || '—'}</strong> • History buffer:{' '}
          <strong>
            {historyData?.count ?? 0} / {historyData?.maxHistoryEntries ?? 100}
          </strong>{' '}
          requests
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-500">
            {lastUpdated ? `Updated ${lastUpdated} (5s auto)` : 'Loading...'}
          </span>
          <button
            type="button"
            onClick={() => fetchAnalytics({ manual: true })}
            disabled={isRefreshing || loading}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-4 text-sm"
        >
          <strong>Analytics Error:</strong> {error}
        </div>
      )}

      {/* KPI Summary Row */}
      {loading && !stats ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="bg-white rounded-xl border border-slate-200 p-4 h-24 animate-pulse"
            >
              <div className="h-3 w-24 bg-slate-200 rounded" />
              <div className="h-7 w-20 bg-slate-200 rounded mt-3" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Hit Rate"
            value={stats ? `${(stats.hitRate * 100).toFixed(1)}%` : '—'}
            hint={
              stats
                ? `Miss rate: ${(stats.missRate * 100).toFixed(1)}% (${stats.hits} hits / ${stats.misses} misses)`
                : 'No data'
            }
            accent="emerald"
          />
          <StatCard
            label="Bandwidth Saved"
            value={stats ? formatBytes(stats.bandwidthSavedBytes) : '—'}
            hint="Payload bytes served directly from cache"
            accent="indigo"
          />
          <StatCard
            label="Memory Utilization"
            value={stats ? formatBytes(currentBytes) : '—'}
            hint={
              stats
                ? `${memoryUtilPct !== null ? `${memoryUtilPct.toFixed(1)}%` : 'Unlimited'} of ${formatBytes(maxBytes)}`
                : 'No data'
            }
          />
          <StatCard
            label="Evictions & Expirations"
            value={stats ? stats.evictions.toLocaleString() : '—'}
            hint={
              stats
                ? `${stats.expirations.toLocaleString()} TTL expirations • ${stats.deletions.toLocaleString()} manual deletes`
                : 'No data'
            }
            accent="amber"
          />
        </div>
      )}

      {/* Cache Utilization Progress Bars */}
      {stats && (
        <section className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <div className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1.5">
              <span>Entry Slot Utilization</span>
              <span>
                {stats.entries} /{' '}
                {Number.isFinite(stats.maxEntries) ? stats.maxEntries.toLocaleString() : 'Unlimited'}
                {entryUtilPct !== null ? ` (${entryUtilPct.toFixed(1)}%)` : ''}
              </span>
            </div>
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-600 rounded-full transition-all"
                style={{ width: `${entryUtilPct ?? 0}%` }}
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1.5">
              <span>Memory Capacity Utilization</span>
              <span>
                {formatBytes(currentBytes)} / {formatBytes(maxBytes)}
                {memoryUtilPct !== null ? ` (${memoryUtilPct.toFixed(2)}%)` : ''}
              </span>
            </div>
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-600 rounded-full transition-all"
                style={{ width: `${memoryUtilPct ?? 0}%` }}
              />
            </div>
          </div>
        </section>
      )}

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* HIT vs MISS Rate Chart */}
        <section className="bg-white rounded-xl border border-slate-200 p-6">
          <h3 className="text-base font-semibold text-slate-900">Cache HIT vs MISS Distribution</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Proportion of cache lookups served from memory vs. fetched from origin
          </p>

          {!hasRequests ? (
            <div className="h-64 rounded-lg border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center text-xs text-slate-500 text-center p-4">
              No cache lookups recorded yet. Send proxy requests to view HIT/MISS distribution.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={hitMissChartData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={88}
                    paddingAngle={3}
                    label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(1)}%`}
                  >
                    {hitMissChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => [`${value} requests`, 'Count']} />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        {/* Average HIT vs MISS Latency Comparison */}
        <section className="bg-white rounded-xl border border-slate-200 p-6">
          <h3 className="text-base font-semibold text-slate-900">
            Average HIT vs MISS Latency (ms)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Measured end-to-end proxy response time for cache hits vs. origin fetches
          </p>

          {!stats || stats.totalProxyRequests === 0 ? (
            <div className="h-64 rounded-lg border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center text-xs text-slate-500 text-center p-4">
              No latency samples recorded yet.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={latencyComparisonData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 12, fill: '#64748b' }} unit=" ms" />
                  <Tooltip formatter={(val) => [`${val} ms`, 'Average Latency']} />
                  <Bar dataKey="latencyMs" name="Avg Latency (ms)" radius={[6, 6, 0, 0]}>
                    {latencyComparisonData.map((entry) => (
                      <Cell key={entry.label} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      {/* Request Activity Trend Over Time */}
      <section className="bg-white rounded-xl border border-slate-200 p-6">
        <h3 className="text-base font-semibold text-slate-900">
          Request Latency & Activity Trend
        </h3>
        <p className="text-xs text-slate-500 mt-0.5 mb-4">
          Chronological latency per recorded proxy request (up to the latest{' '}
          {historyData?.maxHistoryEntries ?? 100} requests)
        </p>

        {activityTrendData.length === 0 ? (
          <div className="h-64 rounded-lg border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center text-xs text-slate-500 text-center p-4">
            No proxy request history yet. Issue requests via{' '}
            <code className="mx-1 bg-white px-1.5 py-0.5 rounded border border-slate-200">
              GET /proxy?url=...
            </code>{' '}
            to plot request latency over time.
          </div>
        ) : (
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={activityTrendData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 12, fill: '#64748b' }} unit=" ms" />
                <Tooltip content={<LatencyPointTooltip />} />
                <Legend />
                <Line
                  type="monotone"
                  dataKey="latencyMs"
                  name="Response Latency (ms)"
                  stroke="#6366f1"
                  strokeWidth={2}
                  dot={{ r: 4 }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Recent Request History Table with HIT / MISS Filtering */}
      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Recent Request History</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Showing {filteredHistory.length} of {historyItems.length} recorded proxy requests
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs font-medium">
            {['ALL', 'HIT', 'MISS'].map((filterOpt) => {
              const active = statusFilter === filterOpt;
              return (
                <button
                  key={filterOpt}
                  type="button"
                  onClick={() => setStatusFilter(filterOpt)}
                  className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {filterOpt === 'ALL' ? 'All' : `${filterOpt} Only`}
                </button>
              );
            })}
          </div>
        </div>

        {historyItems.length === 0 ? (
          <div className="py-10 rounded-lg border border-dashed border-slate-200 bg-slate-50 text-center text-xs text-slate-500">
            No proxy requests recorded yet.
          </div>
        ) : filteredHistory.length === 0 ? (
          <div className="py-8 rounded-lg border border-dashed border-slate-200 bg-slate-50 text-center text-xs text-slate-500">
            No {statusFilter} requests in the current history buffer.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wider text-slate-500 bg-slate-50">
                  <th className="py-2.5 px-3 font-semibold">#</th>
                  <th className="py-2.5 px-3 font-semibold">Time</th>
                  <th className="py-2.5 px-3 font-semibold">Cache</th>
                  <th className="py-2.5 px-3 font-semibold">Policy</th>
                  <th className="py-2.5 px-3 font-semibold">HTTP</th>
                  <th className="py-2.5 px-3 font-semibold">URL</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Size</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHistory.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-3 text-xs text-slate-500 font-mono">#{item.id}</td>
                    <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                      {formatTimestamp(item.timestamp)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded text-xs font-semibold border ${
                          item.cacheStatus === 'HIT'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}
                      >
                        {item.cacheStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-xs font-medium text-indigo-700">
                      {item.policy}
                    </td>
                    <td className="py-2.5 px-3 text-xs text-slate-700">{item.statusCode}</td>
                    <td className="py-2.5 px-3 max-w-xs truncate text-slate-900" title={item.url}>
                      {item.url}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-600 whitespace-nowrap">
                      {formatBytes(item.sizeBytes)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-800 whitespace-nowrap">
                      {item.latencyMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
