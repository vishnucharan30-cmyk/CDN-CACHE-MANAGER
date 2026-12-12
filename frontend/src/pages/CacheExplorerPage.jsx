import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

const REFRESH_INTERVAL_MS = 5000;

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return 'Unlimited';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTtl(seconds) {
  if (seconds === null || seconds === undefined) return 'No expiry';
  if (seconds <= 0) return 'Expired';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function SummaryMetric({ label, value, hint }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
      <div className="text-xs font-medium uppercase tracking-wider text-slate-500">{label}</div>
      <div className="text-2xl font-bold text-slate-900 mt-1">{value}</div>
      {hint && <div className="text-xs text-slate-500 mt-1">{hint}</div>}
    </div>
  );
}

export function CacheExplorerPage() {
  const [entriesData, setEntriesData] = useState(null);
  const [stats, setStats] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [mutatingKey, setMutatingKey] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const timerRef = useRef(null);
  const abortRef = useRef(null);

  const fetchExplorerData = useCallback(async ({ manual = false } = {}) => {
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
      const [entriesRes, statsRes] = await Promise.all([
        smartcacheApi.getEntries({ signal: controller.signal }),
        smartcacheApi.getStats({ signal: controller.signal }),
      ]);

      if (!mountedRef.current) return;
      setEntriesData(entriesRes);
      setStats(statsRes);
      setError('');
      setLastUpdated(new Date().toLocaleTimeString());
    } catch (err) {
      if (!mountedRef.current || err.name === 'AbortError') return;
      setError(err.message || 'Failed to load cache entries');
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
      await fetchExplorerData();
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
  }, [fetchExplorerData]);

  const entries = entriesData?.entries || [];

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return entries;
    return entries.filter(
      (entry) =>
        (entry.url || '').toLowerCase().includes(query) ||
        (entry.key || '').toLowerCase().includes(query)
    );
  }, [entries, searchQuery]);

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    setError('');
    setNotice('');

    if (action.type === 'delete-one') {
      setMutatingKey(action.key);
      try {
        await smartcacheApi.deleteEntry(action.key);
        if (!mountedRef.current) return;
        setNotice(`Removed cached entry: ${action.url}`);
        // Wait for any background fetch to clear before refreshing immediately
        inFlightRef.current = false;
        await fetchExplorerData({ manual: true });
      } catch (err) {
        if (mountedRef.current) {
          setError(err.message || 'Failed to delete cache entry');
        }
      } finally {
        if (mountedRef.current) setMutatingKey(null);
      }
      return;
    }

    if (action.type === 'clear-all') {
      setMutatingKey('__ALL__');
      try {
        const result = await smartcacheApi.clearCache(false);
        if (!mountedRef.current) return;
        setNotice(`Cleared ${result.entriesRemoved} cached entries.`);
        inFlightRef.current = false;
        await fetchExplorerData({ manual: true });
      } catch (err) {
        if (mountedRef.current) {
          setError(err.message || 'Failed to clear cache');
        }
      } finally {
        if (mountedRef.current) setMutatingKey(null);
      }
    }
  };

  const totalEntries = entriesData?.count ?? stats?.entries ?? 0;
  const maxEntriesLabel =
    stats && stats.maxEntries !== null && stats.maxEntries !== Infinity
      ? stats.maxEntries.toLocaleString()
      : 'Unlimited';
  const currentBytes = stats?.currentBytes ?? 0;
  const maxBytes = stats?.maxBytes;
  const memoryPct =
    typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.min(100, (currentBytes / maxBytes) * 100).toFixed(1)
      : null;

  return (
    <div className="space-y-6">
      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <SummaryMetric
          label="Total Cache Entries"
          value={loading && !entriesData ? '—' : `${totalEntries} / ${maxEntriesLabel}`}
          hint={
            entriesData?.policy
              ? `Active eviction policy: ${entriesData.policy}`
              : 'Loading entry count'
          }
        />
        <SummaryMetric
          label="Current Memory Usage"
          value={loading && !stats ? '—' : formatBytes(currentBytes)}
          hint={memoryPct !== null ? `${memoryPct}% of byte limit used` : 'In-memory payload size'}
        />
        <SummaryMetric
          label="Maximum Byte Capacity"
          value={loading && !stats ? '—' : formatBytes(maxBytes)}
          hint="Configured maxBytes storage cap"
        />
      </div>

      {/* Feedback Banners */}
      {error && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-4 text-sm flex items-center justify-between gap-2"
        >
          <span>
            <strong>Error:</strong> {error}
          </span>
          <button
            type="button"
            onClick={() => setError('')}
            className="text-xs font-medium text-rose-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-4 text-sm flex items-center justify-between gap-2"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice('')}
            className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Confirmation Prompt for Destructive Actions */}
      {confirmAction && (
        <div
          role="alertdialog"
          aria-labelledby="confirm-action-title"
          className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="text-sm text-amber-950">
            <div id="confirm-action-title" className="font-semibold">
              {confirmAction.type === 'clear-all'
                ? `Clear all ${totalEntries} cached entries?`
                : 'Delete this cached entry?'}
            </div>
            <div className="text-xs text-amber-800 mt-0.5 break-all">
              {confirmAction.type === 'clear-all'
                ? 'Subsequent requests will miss and re-fetch from the origin server.'
                : confirmAction.url}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmAction(null)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmAction}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
            >
              {confirmAction.type === 'clear-all' ? 'Confirm Clear All' : 'Confirm Delete'}
            </button>
          </div>
        </div>
      )}

      {/* Search, Refresh & Clear Controls */}
      <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <label htmlFor="cache-search" className="sr-only">
              Search cached entries by URL
            </label>
            <input
              id="cache-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search entries by URL..."
              className="w-full px-3 py-2 pr-8 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-sm font-bold cursor-pointer"
              >
                ×
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500 mr-1">
              {lastUpdated ? `Updated ${lastUpdated}` : 'Loading...'}
            </span>
            <button
              type="button"
              onClick={() => fetchExplorerData({ manual: true })}
              disabled={isRefreshing || loading}
              className="px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 text-slate-800 hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
            >
              {isRefreshing ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmAction({ type: 'clear-all' })}
              disabled={totalEntries === 0 || mutatingKey !== null}
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {mutatingKey === '__ALL__' ? 'Clearing...' : 'Clear All Cache'}
            </button>
          </div>
        </div>

        {/* Loading / Empty / Table */}
        {loading && !entriesData ? (
          <div className="py-12 text-center text-sm text-slate-500">Loading cached entries...</div>
        ) : entries.length === 0 ? (
          <div className="py-12 px-4 rounded-lg border border-dashed border-slate-200 bg-slate-50 text-center">
            <div className="text-sm font-medium text-slate-700">Cache is currently empty</div>
            <p className="text-xs text-slate-500 mt-1">
              Send a <code className="bg-white px-1.5 py-0.5 rounded border border-slate-200">GET /proxy?url=...</code> request to populate cached entries.
            </p>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="py-10 px-4 rounded-lg border border-dashed border-slate-200 bg-slate-50 text-center space-y-2">
            <div className="text-sm font-medium text-slate-700">
              No entries match "{searchQuery}"
            </div>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer"
            >
              Clear search filter
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wider text-slate-500 bg-slate-50">
                  <th className="py-2.5 px-3 font-semibold">URL</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold">Content Type</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Size</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Accesses</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Remaining TTL</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredEntries.map((entry) => {
                  const isDeleting = mutatingKey === entry.key;
                  return (
                    <tr key={entry.key} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3 max-w-xs">
                        <div className="font-medium text-slate-900 truncate" title={entry.url}>
                          {entry.url}
                        </div>
                        {entry.key !== entry.url && (
                          <div className="text-xs text-slate-400 truncate" title={entry.key}>
                            {entry.key}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="inline-flex px-2 py-0.5 rounded text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          {entry.statusCode}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 max-w-[180px] truncate" title={entry.contentType}>
                        {entry.contentType}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap text-slate-700 font-mono text-xs">
                        {formatBytes(entry.sizeBytes)}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap text-slate-700 font-mono text-xs">
                        {entry.accessCount}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap text-slate-700 text-xs">
                        {formatTtl(entry.remainingTtlSeconds)}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={mutatingKey !== null}
                          onClick={() =>
                            setConfirmAction({
                              type: 'delete-one',
                              key: entry.key,
                              url: entry.url,
                            })
                          }
                          className="px-2.5 py-1 rounded text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 disabled:opacity-50 cursor-pointer"
                        >
                          {isDeleting ? 'Deleting...' : 'Delete'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
