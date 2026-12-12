import { useEffect, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

export function BenchmarkPage() {
  const [benchmarks, setBenchmarks] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    smartcacheApi
      .getBenchmarks()
      .then((res) => {
        if (active) {
          setBenchmarks(res);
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
          Failed to load benchmark results: {error}
        </div>
      )}

      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">Benchmark Dashboard Placeholder</h3>
        <p className="text-sm text-slate-600">
          Connected to <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">/api/benchmarks</code>.
          Interactive Recharts comparisons for Naive vs. Optimized latency, capacity scaling, and FIFO/LRU/LFU hit rates will be implemented in the next phase.
        </p>

        {benchmarks && (
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100 text-sm">
            <div>
              <dt className="text-slate-500">Comparisons Loaded</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {benchmarks.comparisons.length}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Capacities Tested</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {benchmarks.config.capacities.join(', ')} entries
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Runtime Environment</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                Node {benchmarks.environment.nodeVersion} ({benchmarks.environment.cpuModel})
              </dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  );
}
