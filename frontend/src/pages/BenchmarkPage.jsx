import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { smartcacheApi } from '../api/smartcacheApi';
import { StatCard } from '../components/StatCard';

function toMb(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return 0;
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function shortOps(ops) {
  return ops >= 1000 ? `${ops / 1000}k` : String(ops);
}

function ExecutionTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload;
  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-md p-3 text-xs space-y-1">
      <div className="font-semibold text-slate-900">
        {row.policy} • {row.pattern} • {row.operationCount.toLocaleString()} ops (Cap {row.maxEntries})
      </div>
      <div className="text-rose-700 font-medium">
        Naive Median: {row.naiveMs} ms ({row.naiveOpsPerSec.toLocaleString()} ops/s)
      </div>
      <div className="text-emerald-700 font-medium">
        Optimized Median: {row.optimizedMs} ms ({row.optimizedOpsPerSec.toLocaleString()} ops/s)
      </div>
      <div className="text-indigo-700 font-semibold">Speedup: {row.speedupFactor}x</div>
    </div>
  );
}

export function BenchmarkPage() {
  const [benchmarks, setBenchmarks] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [capacityFilter, setCapacityFilter] = useState('ALL');
  const [opsFilter, setOpsFilter] = useState('ALL');
  const [workloadFilter, setWorkloadFilter] = useState('ALL');
  const [policyFilter, setPolicyFilter] = useState('ALL');

  const loadBenchmarks = useCallback(async (signal) => {
    setLoading(true);
    try {
      const data = await smartcacheApi.getBenchmarks({ signal });
      setBenchmarks(data);
      setError('');
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(err.message || 'Failed to load benchmark results');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadBenchmarks(controller.signal);
    return () => controller.abort();
  }, [loadBenchmarks]);

  const comparisons = benchmarks?.comparisons || [];
  const config = benchmarks?.config || {};
  const environment = benchmarks?.environment || {};

  const filteredComparisons = useMemo(() => {
    return comparisons.filter((c) => {
      if (capacityFilter !== 'ALL' && c.maxEntries !== Number(capacityFilter)) return false;
      if (opsFilter !== 'ALL' && c.operationCount !== Number(opsFilter)) return false;
      if (workloadFilter !== 'ALL' && c.pattern !== workloadFilter) return false;
      if (policyFilter !== 'ALL' && c.policy !== policyFilter) return false;
      return true;
    });
  }, [comparisons, capacityFilter, opsFilter, workloadFilter, policyFilter]);

  // Keep bar charts readable when all 54 rows match by focusing on the highest op count slice
  const barChartSource = useMemo(() => {
    if (filteredComparisons.length <= 18) return filteredComparisons;
    const maxOps = Math.max(...filteredComparisons.map((c) => c.operationCount));
    return filteredComparisons.filter((c) => c.operationCount === maxOps);
  }, [filteredComparisons]);

  const executionChartData = useMemo(() => {
    return barChartSource.map((c) => ({
      label: `C${c.maxEntries}·${shortOps(c.operationCount)}·${c.pattern}·${c.policy}`,
      shortLabel: `${c.maxEntries}/${c.pattern}/${c.policy}`,
      maxEntries: c.maxEntries,
      operationCount: c.operationCount,
      pattern: c.pattern,
      policy: c.policy,
      naiveMs: c.naive.medianExecutionTimeMs,
      optimizedMs: c.optimized.medianExecutionTimeMs,
      speedupFactor: c.speedupFactor,
      naiveOpsPerSec: Math.round(c.naive.medianOpsPerSecond),
      optimizedOpsPerSec: Math.round(c.optimized.medianOpsPerSecond),
      naiveHeapDeltaMb: toMb(c.naive.memory?.medianHeapDeltaBytes),
      optimizedHeapDeltaMb: toMb(c.optimized.memory?.medianHeapDeltaBytes),
    }));
  }, [barChartSource]);

  // Policy hit-rate comparison across workloads for a chosen capacity & operation count
  const hitRatePolicyChartData = useMemo(() => {
    if (comparisons.length === 0) return [];
    const targetCap =
      capacityFilter !== 'ALL'
        ? Number(capacityFilter)
        : (config.capacities?.[0] ?? 100);
    const targetOps =
      opsFilter !== 'ALL'
        ? Number(opsFilter)
        : Math.max(...(config.operationCounts || [100000]));

    const slice = comparisons.filter(
      (c) => c.maxEntries === targetCap && c.operationCount === targetOps
    );

    const patterns =
      workloadFilter !== 'ALL'
        ? [workloadFilter]
        : (config.patterns || ['high-hit', 'high-miss', 'mixed']);

    return patterns.map((pattern) => {
      const row = { pattern, targetCap, targetOps };
      for (const policy of config.policies || ['FIFO', 'LRU', 'LFU']) {
        const match = slice.find((c) => c.pattern === pattern && c.policy === policy);
        row[policy] = match ? Number((match.cacheOutcome.hitRate * 100).toFixed(2)) : 0;
      }
      return row;
    });
  }, [comparisons, config, capacityFilter, opsFilter, workloadFilter]);

  // Operation-count & capacity scaling curve for selected policy & workload
  const scalingLineData = useMemo(() => {
    if (comparisons.length === 0) return [];
    const targetPolicy = policyFilter !== 'ALL' ? policyFilter : 'LRU';
    const targetWorkload = workloadFilter !== 'ALL' ? workloadFilter : 'high-miss';
    const opCounts = [...(config.operationCounts || [1000, 10000, 100000])].sort((a, b) => a - b);

    return opCounts.map((opCount) => {
      const row = {
        opLabel: opCount.toLocaleString(),
        targetPolicy,
        targetWorkload,
      };
      for (const cap of config.capacities || [100, 500]) {
        const match = comparisons.find(
          (c) =>
            c.maxEntries === cap &&
            c.operationCount === opCount &&
            c.policy === targetPolicy &&
            c.pattern === targetWorkload
        );
        if (match) {
          row[`naiveCap${cap}`] = match.naive.medianExecutionTimeMs;
          row[`optCap${cap}`] = match.optimized.medianExecutionTimeMs;
        }
      }
      return row;
    });
  }, [comparisons, config, policyFilter, workloadFilter]);

  const summaryStats = useMemo(() => {
    if (filteredComparisons.length === 0) {
      return { maxSpeedup: 0, maxSpeedupLabel: '—', verifiedCount: 0, avgSpeedup: 0 };
    }
    let best = filteredComparisons[0];
    let sumSpeedup = 0;
    let verifiedCount = 0;

    for (const c of filteredComparisons) {
      sumSpeedup += c.speedupFactor;
      if (c.correctnessVerified) verifiedCount += 1;
      if (c.speedupFactor > best.speedupFactor) best = c;
    }

    return {
      maxSpeedup: best.speedupFactor,
      maxSpeedupLabel: `Cap ${best.maxEntries}, ${best.operationCount.toLocaleString()} ops, ${best.pattern}, ${best.policy}`,
      avgSpeedup: Number((sumSpeedup / filteredComparisons.length).toFixed(2)),
      verifiedCount,
    };
  }, [filteredComparisons]);

  const resetFilters = () => {
    setCapacityFilter('ALL');
    setOpsFilter('ALL');
    setWorkloadFilter('ALL');
    setPolicyFilter('ALL');
  };

  const hasActiveFilters =
    capacityFilter !== 'ALL' ||
    opsFilter !== 'ALL' ||
    workloadFilter !== 'ALL' ||
    policyFilter !== 'ALL';

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">
        Loading measured benchmark results from /api/benchmarks...
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-6 text-sm flex flex-wrap items-center justify-between gap-3"
      >
        <div>
          <strong>Failed to load benchmark results:</strong> {error}
        </div>
        <button
          type="button"
          onClick={() => loadBenchmarks()}
          className="px-3 py-1.5 rounded-lg bg-white border border-rose-300 text-xs font-medium text-rose-800 hover:bg-rose-100 cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (comparisons.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
        <div className="text-sm font-medium text-slate-700">No benchmark comparisons found</div>
        <p className="text-xs text-slate-500 mt-1">
          Run <code className="bg-slate-100 px-1.5 py-0.5 rounded">npm run benchmark</code> in{' '}
          <code className="bg-slate-100 px-1.5 py-0.5 rounded">backend/</code> to generate results.
        </p>
      </div>
    );
  }

  const effectiveHitRateCap =
    capacityFilter !== 'ALL' ? capacityFilter : (config.capacities?.[0] ?? 100);
  const effectiveHitRateOps =
    opsFilter !== 'ALL'
      ? Number(opsFilter).toLocaleString()
      : Math.max(...(config.operationCounts || [100000])).toLocaleString();
  const effectiveScalePolicy = policyFilter !== 'ALL' ? policyFilter : 'LRU';
  const effectiveScaleWorkload = workloadFilter !== 'ALL' ? workloadFilter : 'high-miss';

  return (
    <div className="space-y-6">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Total Benchmark Comparisons"
          value={comparisons.length}
          hint={`${filteredComparisons.length} shown • ${summaryStats.verifiedCount}/${filteredComparisons.length} equivalence-verified`}
          accent="indigo"
        />
        <StatCard
          label="Peak Speedup (Filtered)"
          value={`${summaryStats.maxSpeedup.toFixed(2)}x`}
          hint={summaryStats.maxSpeedupLabel}
          accent="emerald"
        />
        <StatCard
          label="Average Speedup (Filtered)"
          value={`${summaryStats.avgSpeedup.toFixed(2)}x`}
          hint="Across matching naive vs. optimized pairs"
        />
        <StatCard
          label="Runtime Environment"
          value={`Node ${environment.nodeVersion || '—'}`}
          hint={`${environment.cpuModel || 'CPU'} (${environment.cpuCores || '?'} cores)`}
        />
      </div>

      {/* Methodology & Environment Strip */}
      <section className="bg-slate-900 text-slate-100 rounded-xl p-4 text-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>
            Capacities: <strong>{(config.capacities || []).join(', ')}</strong>
          </span>
          <span>
            Op Counts:{' '}
            <strong>{(config.operationCounts || []).map((n) => n.toLocaleString()).join(', ')}</strong>
          </span>
          <span>
            Warmups: <strong>{config.warmupRuns}</strong>
          </span>
          <span>
            Repetitions: <strong>{config.repetitions}</strong> (alternating order, median)
          </span>
          <span>
            1k Batching: <strong>{config.smallWorkloadBatchCount}x</strong>
          </span>
          <span>
            GC Exposed: <strong>{environment.gcExposed ? 'Yes' : 'No'}</strong>
          </span>
        </div>
        <span className="text-slate-400">
          Generated: {new Date(benchmarks.generatedAt).toLocaleString()}
        </span>
      </section>

      {/* Filters */}
      <section className="bg-white rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="filter-capacity" className="block text-xs font-medium text-slate-600 mb-1">
              Capacity (entries)
            </label>
            <select
              id="filter-capacity"
              value={capacityFilter}
              onChange={(e) => setCapacityFilter(e.target.value)}
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="ALL">All Capacities</option>
              {(config.capacities || []).map((cap) => (
                <option key={cap} value={String(cap)}>
                  {cap} entries
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-ops" className="block text-xs font-medium text-slate-600 mb-1">
              Operation Count
            </label>
            <select
              id="filter-ops"
              value={opsFilter}
              onChange={(e) => setOpsFilter(e.target.value)}
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="ALL">All Op Counts</option>
              {(config.operationCounts || []).map((ops) => (
                <option key={ops} value={String(ops)}>
                  {ops.toLocaleString()} ops
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-workload" className="block text-xs font-medium text-slate-600 mb-1">
              Workload Pattern
            </label>
            <select
              id="filter-workload"
              value={workloadFilter}
              onChange={(e) => setWorkloadFilter(e.target.value)}
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="ALL">All Workloads</option>
              {(config.patterns || []).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-policy" className="block text-xs font-medium text-slate-600 mb-1">
              Cache Policy
            </label>
            <select
              id="filter-policy"
              value={policyFilter}
              onChange={(e) => setPolicyFilter(e.target.value)}
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="ALL">All Policies</option>
              {(config.policies || ['FIFO', 'LRU', 'LFU']).map((pol) => (
                <option key={pol} value={pol}>
                  {pol}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
            >
              Reset Filters
            </button>
          )}

          <div className="ml-auto text-xs text-slate-500">
            Showing <strong>{filteredComparisons.length}</strong> of{' '}
            <strong>{comparisons.length}</strong> comparisons
          </div>
        </div>
      </section>

      {filteredComparisons.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-600">
          No benchmark rows match the selected filters.
        </div>
      ) : (
        <>
          {/* Chart 1 & 2: Execution Time & Speedup */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="mb-4">
                <h3 className="text-base font-semibold text-slate-900">
                  Naive vs. Optimized Median Execution Time (ms)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Lower is faster.{' '}
                  {filteredComparisons.length > 18
                    ? 'Showing 100,000-op comparisons while "All Op Counts" is selected.'
                    : 'Showing filtered comparisons.'}
                </p>
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={executionChartData}
                    margin={{ top: 10, right: 12, left: 0, bottom: 36 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis
                      dataKey="shortLabel"
                      angle={-30}
                      textAnchor="end"
                      interval={0}
                      height={60}
                      tick={{ fontSize: 10, fill: '#475569' }}
                    />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit=" ms" />
                    <Tooltip content={<ExecutionTooltip />} />
                    <Legend verticalAlign="top" height={32} />
                    <Bar dataKey="naiveMs" name="Naive O(n)" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                    <Bar
                      dataKey="optimizedMs"
                      name="Optimized O(1)"
                      fill="#10b981"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="mb-4">
                <h3 className="text-base font-semibold text-slate-900">
                  Speedup Factor (Naive Time / Optimized Time)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Higher means greater performance gain from O(1) data structures.
                </p>
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={executionChartData}
                    margin={{ top: 10, right: 12, left: 0, bottom: 36 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis
                      dataKey="shortLabel"
                      angle={-30}
                      textAnchor="end"
                      interval={0}
                      height={60}
                      tick={{ fontSize: 10, fill: '#475569' }}
                    />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="x" />
                    <Tooltip content={<ExecutionTooltip />} />
                    <Legend verticalAlign="top" height={32} />
                    <Bar
                      dataKey="speedupFactor"
                      name="Speedup (x)"
                      fill="#6366f1"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Chart 3 & 4: Scaling Curve & Policy Hit-Rate Comparison */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="mb-4">
                <h3 className="text-base font-semibold text-slate-900">
                  Capacity & Operation-Count Scaling ({effectiveScalePolicy} • {effectiveScaleWorkload})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Naive O(n) execution time rises sharply from 100 to 500 entries; optimized O(1) stays nearly flat.
                </p>
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={scalingLineData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="opLabel" tick={{ fontSize: 12, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit=" ms" />
                    <Tooltip formatter={(val) => `${val} ms`} />
                    <Legend />
                    {(config.capacities || [100, 500]).map((cap, idx) => (
                      <Line
                        key={`naive-${cap}`}
                        type="monotone"
                        dataKey={`naiveCap${cap}`}
                        name={`Naive (Cap ${cap})`}
                        stroke={idx === 0 ? '#fb7185' : '#e11d48'}
                        strokeDasharray={idx === 0 ? '4 4' : undefined}
                        strokeWidth={2}
                      />
                    ))}
                    {(config.capacities || [100, 500]).map((cap, idx) => (
                      <Line
                        key={`opt-${cap}`}
                        type="monotone"
                        dataKey={`optCap${cap}`}
                        name={`Optimized (Cap ${cap})`}
                        stroke={idx === 0 ? '#34d399' : '#059669'}
                        strokeDasharray={idx === 0 ? '4 4' : undefined}
                        strokeWidth={2}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="mb-4">
                <h3 className="text-base font-semibold text-slate-900">
                  FIFO vs. LRU vs. LFU Hit Rate by Workload (Cap {effectiveHitRateCap} • {effectiveHitRateOps} ops)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  No single eviction policy dominates every workload; hit rate depends on access pattern and capacity.
                </p>
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={hitRatePolicyChartData}
                    margin={{ top: 10, right: 16, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="pattern" tick={{ fontSize: 12, fill: '#475569' }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748b' }} unit="%" />
                    <Tooltip formatter={(val) => `${val}%`} />
                    <Legend />
                    <Bar dataKey="FIFO" fill="#64748b" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="LRU" fill="#6366f1" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="LFU" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Chart 5: Approximate Heap Memory Comparison */}
          <section className="bg-white rounded-xl border border-slate-200 p-6">
            <div className="mb-4">
              <h3 className="text-base font-semibold text-slate-900">
                Approximate Heap Delta Comparison (MB)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Median per-run <code className="bg-slate-100 px-1 rounded">heapUsed</code> delta.
                Approximate V8 measurement reflecting JIT allocations, batching, and GC timing rather than exact cache payload bytes.
              </p>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={executionChartData}
                  margin={{ top: 10, right: 12, left: 0, bottom: 36 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="shortLabel"
                    angle={-30}
                    textAnchor="end"
                    interval={0}
                    height={60}
                    tick={{ fontSize: 10, fill: '#475569' }}
                  />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit=" MB" />
                  <Tooltip formatter={(val) => `${val} MB`} />
                  <Legend verticalAlign="top" height={32} />
                  <Bar
                    dataKey="naiveHeapDeltaMb"
                    name="Naive Heap Δ (MB)"
                    fill="#f59e0b"
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                    dataKey="optimizedHeapDeltaMb"
                    name="Optimized Heap Δ (MB)"
                    fill="#0ea5e9"
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        </>
      )}

      {/* Educational Explanation: Naive vs Optimized & Complexity */}
      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Why Optimized Algorithms Outperform Naive Implementations
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Algorithmic comparison between straightforward array-based caches and HashMap-indexed data structures
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
          <div className="rounded-lg border border-slate-200 p-4 bg-slate-50/70">
            <h4 className="font-semibold text-slate-900">What Naive Means (O(n))</h4>
            <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
              Naive implementations store entries in a plain JavaScript array. Lookups scan entries linearly, LRU updates use{' '}
              <code className="bg-white px-1 rounded">splice</code> + <code className="bg-white px-1 rounded">push</code>, FIFO evictions call{' '}
              <code className="bg-white px-1 rounded">shift()</code>, and LFU scans every entry to find the lowest frequency.
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 p-4 bg-slate-50/70">
            <h4 className="font-semibold text-slate-900">What Optimized Means (O(1))</h4>
            <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
              Optimized implementations pair a <code className="bg-white px-1 rounded">Map</code> (HashMap) for instant key lookup with doubly-linked pointers: a linked queue (FIFO), a doubly linked list (LRU), or a doubly-linked list of frequency buckets (LFU).
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 p-4 bg-slate-50/70">
            <h4 className="font-semibold text-slate-900">Why Performance Diverges</h4>
            <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
              As capacity grows from 100 to 500 entries, each naive lookup or eviction does up to 5x more linear work. Optimized pointer updates run in constant time regardless of cache capacity, achieving up to {summaryStats.maxSpeedup.toFixed(2)}x speedup in the filtered set.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 uppercase">
                <th className="py-2 px-3">Policy</th>
                <th className="py-2 px-3">Naive Data Structure</th>
                <th className="py-2 px-3">Naive Time (get / put / delete)</th>
                <th className="py-2 px-3">Optimized Data Structure</th>
                <th className="py-2 px-3">Optimized Time (get / put / delete)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              <tr>
                <td className="py-2 px-3 font-semibold">FIFO</td>
                <td className="py-2 px-3">Array queue + linear scan</td>
                <td className="py-2 px-3 font-mono">O(n)</td>
                <td className="py-2 px-3">HashMap + doubly-linked queue</td>
                <td className="py-2 px-3 font-mono text-emerald-700 font-semibold">O(1)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold">LRU</td>
                <td className="py-2 px-3">Array recency list + splice/shift</td>
                <td className="py-2 px-3 font-mono">O(n)</td>
                <td className="py-2 px-3">HashMap + doubly linked list</td>
                <td className="py-2 px-3 font-mono text-emerald-700 font-semibold">O(1)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold">LFU</td>
                <td className="py-2 px-3">Unsorted array + linear min-freq scan</td>
                <td className="py-2 px-3 font-mono">O(n)</td>
                <td className="py-2 px-3">HashMap + doubly-linked frequency buckets</td>
                <td className="py-2 px-3 font-mono text-emerald-700 font-semibold">O(1)</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Detailed Benchmark Results Table (All matching rows, 54 by default) */}
      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Detailed Benchmark Results ({filteredComparisons.length} comparisons)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Measured median single-run execution times, throughput, hit rates, evictions, and approximate heap deltas
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 uppercase">
                <th className="py-2.5 px-2.5">Cap</th>
                <th className="py-2.5 px-2.5">Ops</th>
                <th className="py-2.5 px-2.5">Batch</th>
                <th className="py-2.5 px-2.5">Workload</th>
                <th className="py-2.5 px-2.5">Policy</th>
                <th className="py-2.5 px-2.5 text-right">Naive (ms)</th>
                <th className="py-2.5 px-2.5 text-right">Opt (ms)</th>
                <th className="py-2.5 px-2.5 text-right">Speedup</th>
                <th className="py-2.5 px-2.5 text-right">Naive ops/s</th>
                <th className="py-2.5 px-2.5 text-right">Opt ops/s</th>
                <th className="py-2.5 px-2.5 text-right">Hit Rate</th>
                <th className="py-2.5 px-2.5 text-right">Evictions</th>
                <th className="py-2.5 px-2.5 text-right">Naive Heap Δ</th>
                <th className="py-2.5 px-2.5 text-right">Opt Heap Δ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredComparisons.map((c) => (
                <tr
                  key={`${c.maxEntries}-${c.operationCount}-${c.pattern}-${c.policy}`}
                  className="hover:bg-slate-50/80"
                >
                  <td className="py-2 px-2.5 font-mono">{c.maxEntries}</td>
                  <td className="py-2 px-2.5 font-mono">{c.operationCount.toLocaleString()}</td>
                  <td className="py-2 px-2.5 font-mono">{c.batchCount}x</td>
                  <td className="py-2 px-2.5">{c.pattern}</td>
                  <td className="py-2 px-2.5 font-semibold text-indigo-700">{c.policy}</td>
                  <td className="py-2 px-2.5 text-right font-mono">
                    {c.naive.medianExecutionTimeMs.toFixed(3)}
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono text-emerald-700 font-medium">
                    {c.optimized.medianExecutionTimeMs.toFixed(3)}
                  </td>
                  <td className="py-2 px-2.5 text-right font-semibold text-indigo-700">
                    {c.speedupFactor.toFixed(2)}x
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono text-slate-600">
                    {Math.round(c.naive.medianOpsPerSecond).toLocaleString()}
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono text-slate-800">
                    {Math.round(c.optimized.medianOpsPerSecond).toLocaleString()}
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono">
                    {(c.cacheOutcome.hitRate * 100).toFixed(2)}%
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono">
                    {c.cacheOutcome.evictions.toLocaleString()}
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono text-slate-600">
                    {toMb(c.naive.memory?.medianHeapDeltaBytes).toFixed(2)} MB
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono text-slate-600">
                    {toMb(c.optimized.memory?.medianHeapDeltaBytes).toFixed(2)} MB
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
