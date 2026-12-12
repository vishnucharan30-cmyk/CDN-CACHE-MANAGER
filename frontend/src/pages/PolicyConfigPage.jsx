import { useEffect, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

export function PolicyConfigPage() {
  const [config, setConfig] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    smartcacheApi
      .getConfig()
      .then((res) => {
        if (active) {
          setConfig(res);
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
          Failed to load configuration: {error}
        </div>
      )}

      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">
          Policy & Configuration Placeholder
        </h3>
        <p className="text-sm text-slate-600">
          Connected to <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">/api/cache/config</code>.
          Policy switching controls (FIFO, LRU, LFU) and capacity/TTL configuration forms will be added in the next phase.
        </p>

        {config && (
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-slate-100 text-sm">
            <div>
              <dt className="text-slate-500">Current Policy</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">{config.policy}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Max Entries</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">{config.maxEntries}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Max Storage Bytes</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {config.maxBytes.toLocaleString()} B
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Default TTL</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {config.defaultTtlMs !== null ? `${config.defaultTtlMs / 1000} s` : 'None'}
              </dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  );
}
