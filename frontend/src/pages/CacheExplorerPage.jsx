import { useEffect, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

export function CacheExplorerPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    smartcacheApi
      .getEntries()
      .then((res) => {
        if (active) {
          setData(res);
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
          Failed to load cache entries: {error}
        </div>
      )}

      <section className="bg-white rounded-xl border border-slate-200 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-slate-900">Cache Explorer Placeholder</h3>
          <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full">
            {data ? `${data.count} cached entries (${data.policy})` : 'Loading...'}
          </span>
        </div>
        <p className="text-sm text-slate-600 mt-2">
          Connected to <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">/api/cache/entries</code>.
          Detailed entry inspection (URL, content type, size, access frequency, TTL countdown) and invalidation actions will be added in the next phase.
        </p>
      </section>
    </div>
  );
}
