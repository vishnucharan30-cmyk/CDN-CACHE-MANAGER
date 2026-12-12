import fs from 'node:fs';
import path from 'node:path';

function formatNumber(num, decimals = 3) {
  if (typeof num !== 'number' || !Number.isFinite(num)) return 'N/A';
  return num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatInt(num) {
  if (typeof num !== 'number' || !Number.isFinite(num)) return 'N/A';
  return Math.round(num).toLocaleString('en-US');
}

function formatMb(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return 'N/A';
  return (bytes / (1024 * 1024)).toFixed(2);
}

/**
 * Print structured comparison tables to stdout.
 */
export function printConsoleTables(report) {
  console.log('\n====================================================================');
  console.log(' SmartCache Benchmark Results (Naive O(n) vs Optimized O(1))');
  console.log('====================================================================');
  console.log(
    `Node ${report.environment.nodeVersion} | ${report.environment.cpuModel} (${report.environment.cpuCores} cores) | ${report.environment.platform} ${report.environment.arch}`
  );
  console.log(
    `Capacity: ${report.config.maxEntries} entries | Warmups: ${report.config.warmupRuns} | Repetitions: ${report.config.repetitions} (median reported) | GC exposed: ${report.environment.gcExposed}`
  );

  const comparisonRows = report.comparisons.map((c) => ({
    Ops: c.operationCount,
    Workload: c.pattern,
    Policy: c.policy,
    'Naive (ms)': Number(c.naive.medianExecutionTimeMs.toFixed(3)),
    'Opt (ms)': Number(c.optimized.medianExecutionTimeMs.toFixed(3)),
    Speedup: `${c.speedupFactor.toFixed(2)}x`,
    'Naive ops/s': Math.round(c.naive.medianOpsPerSecond),
    'Opt ops/s': Math.round(c.optimized.medianOpsPerSecond),
    'Hit Rate': `${(c.cacheOutcome.hitRate * 100).toFixed(1)}%`,
    Evictions: c.cacheOutcome.evictions,
  }));

  console.log('\n--- Execution Performance Comparison ---');
  console.table(comparisonRows);

  const memoryRows = report.comparisons.map((c) => ({
    Ops: c.operationCount,
    Workload: c.pattern,
    Policy: c.policy,
    'Naive Heap Before (MB)': formatMb(c.naive.memory.medianHeapBeforeBytes),
    'Naive Heap After (MB)': formatMb(c.naive.memory.medianHeapAfterBytes),
    'Naive Delta (MB)': formatMb(c.naive.memory.medianHeapDeltaBytes),
    'Opt Heap Before (MB)': formatMb(c.optimized.memory.medianHeapBeforeBytes),
    'Opt Heap After (MB)': formatMb(c.optimized.memory.medianHeapAfterBytes),
    'Opt Delta (MB)': formatMb(c.optimized.memory.medianHeapDeltaBytes),
  }));

  console.log('\n--- Approximate Heap Memory Usage ---');
  console.table(memoryRows);
  console.log(
    'Note: Heap measurements via process.memoryUsage().heapUsed are approximate due to V8 JIT, object pooling, and GC timing.\n'
  );
}

/**
 * Build a human-readable Markdown report strictly from measured report data.
 */
export function buildMarkdownReport(report) {
  const { environment, config, comparisons } = report;

  const lines = [
    '# SmartCache Performance Benchmark Report',
    '',
    `Generated at: \`${report.generatedAt}\``,
    '',
    '## 1. Environment & Methodology',
    '',
    `- **Node.js:** \`${environment.nodeVersion}\` (V8 \`${environment.v8Version}\`)`,
    `- **OS / Arch:** \`${environment.platform}\` (\`${environment.arch}\`)`,
    `- **CPU:** ${environment.cpuModel} (${environment.cpuCores} logical cores)`,
    `- **System Memory:** ${environment.totalMemoryGb} GB`,
    `- **Cache Capacity:** ${config.maxEntries} entries`,
    `- **Seed:** \`${config.seed}\``,
    `- **Warmup Runs (discarded):** ${config.warmupRuns}`,
    `- **Measured Repetitions:** ${config.repetitions} (median reported)`,
    `- **Explicit GC (\`--expose-gc\`):** ${environment.gcExposed ? 'Enabled' : 'Disabled (best-effort without explicit GC)'}`,
    '',
    '> **Methodology Note:** Dataset generation and cache instantiation are excluded from timed execution. Before timing any pair, an equivalence validation pass confirms identical return values, cache statistics, and final entry order between the naive and optimized implementations. Heap memory readings (`process.memoryUsage().heapUsed`) are approximate.',
    '',
    '## 2. Naive vs Optimized Performance Comparison',
    '',
    '| Ops | Workload | Policy | Naive Median (ms) | Optimized Median (ms) | Speedup | Naive Avg Op (ms) | Opt Avg Op (ms) | Naive ops/sec | Opt ops/sec |',
    '| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const c of comparisons) {
    lines.push(
      `| ${formatInt(c.operationCount)} | ${c.pattern} | ${c.policy} | ${formatNumber(c.naive.medianExecutionTimeMs)} | ${formatNumber(c.optimized.medianExecutionTimeMs)} | ${c.speedupFactor.toFixed(2)}x | ${c.naive.medianAvgOperationTimeMs.toFixed(6)} | ${c.optimized.medianAvgOperationTimeMs.toFixed(6)} | ${formatInt(c.naive.medianOpsPerSecond)} | ${formatInt(c.optimized.medianOpsPerSecond)} |`
    );
  }

  lines.push(
    '',
    '## 3. Cache Behavior & Hit Rate Comparison (FIFO vs LRU vs LFU)',
    '',
    '| Ops | Workload | Policy | Hits | Misses | Hit Rate | Evictions | Final Cache Size |',
    '| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: |'
  );

  for (const c of comparisons) {
    const o = c.cacheOutcome;
    lines.push(
      `| ${formatInt(c.operationCount)} | ${c.pattern} | ${c.policy} | ${formatInt(o.hits)} | ${formatInt(o.misses)} | ${(o.hitRate * 100).toFixed(2)}% | ${formatInt(o.evictions)} | ${formatInt(o.finalCacheSize)} |`
    );
  }

  lines.push(
    '',
    '## 4. Approximate Heap Memory Readings',
    '',
    '| Ops | Workload | Policy | Naive Heap Before (MB) | Naive Heap After (MB) | Naive Delta (MB) | Opt Heap Before (MB) | Opt Heap After (MB) | Opt Delta (MB) |',
    '| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |'
  );

  for (const c of comparisons) {
    const nm = c.naive.memory;
    const om = c.optimized.memory;
    lines.push(
      `| ${formatInt(c.operationCount)} | ${c.pattern} | ${c.policy} | ${formatMb(nm.medianHeapBeforeBytes)} | ${formatMb(nm.medianHeapAfterBytes)} | ${formatMb(nm.medianHeapDeltaBytes)} | ${formatMb(om.medianHeapBeforeBytes)} | ${formatMb(om.medianHeapAfterBytes)} | ${formatMb(om.medianHeapDeltaBytes)} |`
    );
  }

  lines.push(
    '',
    '## 5. Observations & Trade-Offs',
    '',
    '- **Naive vs. Optimized:** As cache occupancy approaches capacity (`maxEntries = ' +
      config.maxEntries +
      '`), the naive array-based caches spend $O(n)$ per lookup, splice, shift, or frequency scan, whereas the optimized HashMap + linked-structure caches remain $O(1)$ per operation regardless of cache size.',
    '- **Workload Sensitivity:** In `high-hit` workloads, `NaiveLFUCache` avoids evictions often once hot keys settle, but every `get()` still incurs an $O(n)$ linear scan. In `high-miss` workloads, frequent insertions trigger continuous evictions, compounding the cost of `Array.shift()` and linear victim scans.',
    '- **Policy Trade-Offs:** No single eviction policy universally wins on hit rate across all traffic patterns. `LFU` favors stable skewed popularity (`mixed`), `LRU` adapts quickly when recent working sets shift, and `FIFO` offers minimal structural overhead when access order does not correlate with reuse.',
    ''
  );

  return lines.join('\n');
}

/**
 * Write JSON and Markdown benchmark reports to the target output directory.
 */
export function writeBenchmarkReports(report, outputDir) {
  fs.mkdirSync(outputDir, { recursive: true });

  const jsonPath = path.join(outputDir, 'benchmark-results.json');
  const mdPath = path.join(outputDir, 'benchmark-report.md');

  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdPath, `${buildMarkdownReport(report)}\n`, 'utf8');

  return { jsonPath, mdPath };
}
