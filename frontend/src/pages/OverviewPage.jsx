import { useEffect, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

function SummaryCard({ label, value, hint }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
      <div className="text-xs font-medium uppercase tracking-wider text-slate-500">{label}</div>
      <div className="text-2xl font-bold text-slate-900 mt-1">{value}</div>
      {hint && <div className="text-xs text-slate-500 mt-1">{hint}</div>}
    </div>
  );
}

export function OverviewPage() {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    smartcacheApi
      .getStats()
      .then((data) => {
        if (active) {
          setStats(data);
          setError('');
        }
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-lg p-4 text-sm">
          Failed to load cache statistics: {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard
          label="Active Policy"
          value={stats ? stats.policy : '—'}
          hint="Configured eviction algorithm"
        />
        <SummaryCard
          label="Cached Entries"
          value={stats ? `${stats.entries} / ${stats.maxEntries}` : '—'}
          hint={stats ? `${stats.currentBytes} bytes used` : 'Loading capacity'}
        />
        <SummaryCard
          label="Hit Rate"
          value={stats ? `${(stats.hitRate * 100).toFixed(1)}%` : '—'}
          hint={stats ? `${stats.hits} hits / ${stats.misses} misses` : 'Loading hit stats'}
        />
        <SummaryCard
          label="Avg Latency"
          value={stats ? `${stats.averageLatencyMs} ms` : '—'}
          hint={stats ? `${stats.evictions} total evictions` : 'Loading latency'}
        />
      </div>

      <section className="bg-white rounded-xl border border-slate-200 p-6">
        <h3 className="text-base font-semibold text-slate-900">Overview Placeholder</h3>
        <p className="text-sm text-slate-600 mt-2">
          Live backend connectivity is active via <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">/api/cache/stats</code>.
          Full dashboard widgets, bandwidth metrics, and interactive proxy request testing will be added in the next phase.
        </p>
      </section>
    </div>
  );
}
