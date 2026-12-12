import { useEffect, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

export function AnalyticsPage() {
  const [historyData, setHistoryData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    smartcacheApi
      .getHistory(50)
      .then((res) => {
        if (active) {
          setHistoryData(res);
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
    <div className="space-y-4">
      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-lg p-4 text-sm">
          Failed to load analytics history: {error}
        </div>
      )}

      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">Analytics Placeholder</h3>
        <p className="text-sm text-slate-600">
          Connected to <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">/api/cache/history</code>.
          Hit/miss charts, utilization gauges, and HIT-vs-MISS latency visualizations will be implemented in the next phase.
        </p>

        {historyData && (
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100 text-sm">
            <div>
              <dt className="text-slate-500">Recorded Requests</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {historyData.count} / {historyData.maxHistoryEntries} max
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">HIT Avg Latency</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {historyData.hitAverageLatencyMs} ms
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">MISS Avg Latency</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {historyData.missAverageLatencyMs} ms
              </dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  );
}
