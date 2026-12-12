# SmartCache Performance Benchmark Report

Generated at: `2026-12-12T13:40:20.059Z`

## 1. Environment & Methodology

- **Node.js:** `v24.19.0` (V8 `13.6.233.17-node.51`)
- **OS / Arch:** `win32` (`x64`)
- **CPU:** AMD Ryzen 5 7235HS (8 logical cores)
- **System Memory:** 23.69 GB
- **Cache Capacity:** 500 entries
- **Seed:** `20261212`
- **Warmup Runs (discarded):** 2
- **Measured Repetitions:** 5 (median reported)
- **Explicit GC (`--expose-gc`):** Enabled

> **Methodology Note:** Dataset generation and cache instantiation are excluded from timed execution. Before timing any pair, an equivalence validation pass confirms identical return values, cache statistics, and final entry order between the naive and optimized implementations. Heap memory readings (`process.memoryUsage().heapUsed`) are approximate.

## 2. Naive vs Optimized Performance Comparison

| Ops | Workload | Policy | Naive Median (ms) | Optimized Median (ms) | Speedup | Naive Avg Op (ms) | Opt Avg Op (ms) | Naive ops/sec | Opt ops/sec |
| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | high-hit | FIFO | 0.511 | 0.248 | 2.06x | 0.000511 | 0.000248 | 1,956,947 | 4,038,772 |
| 1,000 | high-hit | LRU | 0.787 | 0.243 | 3.23x | 0.000786 | 0.000243 | 1,271,456 | 4,111,842 |
| 1,000 | high-hit | LFU | 0.490 | 0.339 | 1.44x | 0.000490 | 0.000339 | 2,041,650 | 2,949,853 |
| 1,000 | high-miss | FIFO | 1.162 | 0.317 | 3.67x | 0.001161 | 0.000317 | 860,956 | 3,157,562 |
| 1,000 | high-miss | LRU | 1.167 | 0.340 | 3.44x | 0.001167 | 0.000340 | 856,751 | 2,943,774 |
| 1,000 | high-miss | LFU | 1.004 | 0.320 | 3.14x | 0.001004 | 0.000320 | 995,718 | 3,126,954 |
| 1,000 | mixed | FIFO | 0.462 | 0.248 | 1.86x | 0.000462 | 0.000248 | 2,163,098 | 4,027,386 |
| 1,000 | mixed | LRU | 0.672 | 0.344 | 1.95x | 0.000672 | 0.000344 | 1,489,203 | 2,906,977 |
| 1,000 | mixed | LFU | 0.463 | 0.465 | 1.00x | 0.000463 | 0.000465 | 2,159,361 | 2,150,538 |
| 10,000 | high-hit | FIFO | 7.526 | 0.821 | 9.17x | 0.000753 | 0.000082 | 1,328,727 | 12,183,236 |
| 10,000 | high-hit | LRU | 11.735 | 0.769 | 15.27x | 0.001174 | 0.000077 | 852,137 | 13,010,669 |
| 10,000 | high-hit | LFU | 7.771 | 1.130 | 6.88x | 0.000777 | 0.000113 | 1,286,869 | 8,853,475 |
| 10,000 | high-miss | FIFO | 22.510 | 1.154 | 19.51x | 0.002251 | 0.000115 | 444,243 | 8,665,511 |
| 10,000 | high-miss | LRU | 23.999 | 1.324 | 18.12x | 0.002400 | 0.000132 | 416,691 | 7,551,729 |
| 10,000 | high-miss | LFU | 31.207 | 1.778 | 17.55x | 0.003121 | 0.000178 | 320,442 | 5,625,246 |
| 10,000 | mixed | FIFO | 11.521 | 1.231 | 9.36x | 0.001152 | 0.000123 | 868,010 | 8,126,117 |
| 10,000 | mixed | LRU | 14.755 | 1.266 | 11.66x | 0.001476 | 0.000127 | 677,759 | 7,901,391 |
| 10,000 | mixed | LFU | 11.327 | 1.532 | 7.40x | 0.001133 | 0.000153 | 882,839 | 6,528,694 |
| 100,000 | high-hit | FIFO | 103.322 | 4.509 | 22.92x | 0.001033 | 0.000045 | 967,850 | 22,179,834 |
| 100,000 | high-hit | LRU | 140.392 | 4.325 | 32.46x | 0.001404 | 0.000043 | 712,292 | 23,120,853 |
| 100,000 | high-hit | LFU | 116.813 | 7.586 | 15.40x | 0.001168 | 0.000076 | 856,067 | 13,181,483 |
| 100,000 | high-miss | FIFO | 228.273 | 7.603 | 30.02x | 0.002283 | 0.000076 | 438,072 | 13,152,876 |
| 100,000 | high-miss | LRU | 242.589 | 7.015 | 34.58x | 0.002426 | 0.000070 | 412,220 | 14,254,964 |
| 100,000 | high-miss | LFU | 315.293 | 7.630 | 41.32x | 0.003153 | 0.000076 | 317,165 | 13,105,988 |
| 100,000 | mixed | FIFO | 127.475 | 9.153 | 13.93x | 0.001275 | 0.000092 | 784,470 | 10,925,260 |
| 100,000 | mixed | LRU | 160.195 | 6.325 | 25.33x | 0.001602 | 0.000063 | 624,241 | 15,811,027 |
| 100,000 | mixed | LFU | 144.298 | 7.504 | 19.23x | 0.001443 | 0.000075 | 693,010 | 13,326,936 |

## 3. Cache Behavior & Hit Rate Comparison (FIFO vs LRU vs LFU)

| Ops | Workload | Policy | Hits | Misses | Hit Rate | Evictions | Final Cache Size |
| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| 1,000 | high-hit | FIFO | 530 | 161 | 76.70% | 0 | 177 |
| 1,000 | high-hit | LRU | 530 | 161 | 76.70% | 0 | 177 |
| 1,000 | high-hit | LFU | 530 | 161 | 76.70% | 0 | 177 |
| 1,000 | high-miss | FIFO | 9 | 586 | 1.51% | 0 | 346 |
| 1,000 | high-miss | LRU | 9 | 586 | 1.51% | 0 | 346 |
| 1,000 | high-miss | LFU | 9 | 586 | 1.51% | 0 | 346 |
| 1,000 | mixed | FIFO | 379 | 244 | 60.83% | 0 | 172 |
| 1,000 | mixed | LRU | 379 | 244 | 60.83% | 0 | 172 |
| 1,000 | mixed | LFU | 379 | 244 | 60.83% | 0 | 172 |
| 10,000 | high-hit | FIFO | 6,358 | 1,419 | 81.75% | 0 | 432 |
| 10,000 | high-hit | LRU | 6,358 | 1,419 | 81.75% | 0 | 432 |
| 10,000 | high-hit | LFU | 6,358 | 1,419 | 81.75% | 0 | 432 |
| 10,000 | high-miss | FIFO | 311 | 5,631 | 5.23% | 2,862 | 500 |
| 10,000 | high-miss | LRU | 307 | 5,635 | 5.17% | 2,861 | 500 |
| 10,000 | high-miss | LFU | 294 | 5,648 | 4.95% | 2,867 | 500 |
| 10,000 | mixed | FIFO | 4,082 | 2,265 | 64.31% | 498 | 500 |
| 10,000 | mixed | LRU | 4,345 | 2,002 | 68.46% | 376 | 500 |
| 10,000 | mixed | LFU | 4,385 | 1,962 | 69.09% | 369 | 500 |
| 100,000 | high-hit | FIFO | 64,333 | 15,291 | 80.80% | 1,682 | 500 |
| 100,000 | high-hit | LRU | 66,404 | 13,220 | 83.40% | 1,182 | 500 |
| 100,000 | high-hit | LFU | 65,902 | 13,722 | 82.77% | 1,341 | 500 |
| 100,000 | high-miss | FIFO | 2,998 | 56,846 | 5.01% | 32,554 | 500 |
| 100,000 | high-miss | LRU | 2,981 | 56,863 | 4.98% | 32,576 | 500 |
| 100,000 | high-miss | LFU | 3,067 | 56,777 | 5.12% | 32,576 | 500 |
| 100,000 | mixed | FIFO | 40,689 | 24,215 | 62.69% | 7,983 | 500 |
| 100,000 | mixed | LRU | 43,345 | 21,559 | 66.78% | 6,502 | 500 |
| 100,000 | mixed | LFU | 42,557 | 22,347 | 65.57% | 6,856 | 500 |

## 4. Approximate Heap Memory Readings

| Ops | Workload | Policy | Naive Heap Before (MB) | Naive Heap After (MB) | Naive Delta (MB) | Opt Heap Before (MB) | Opt Heap After (MB) | Opt Delta (MB) |
| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | high-hit | FIFO | 5.01 | 5.07 | 0.05 | 5.05 | 5.10 | 0.05 |
| 1,000 | high-hit | LRU | 5.08 | 5.21 | 0.13 | 5.11 | 5.16 | 0.05 |
| 1,000 | high-hit | LFU | 5.15 | 5.20 | 0.05 | 5.19 | 5.34 | 0.14 |
| 1,000 | high-miss | FIFO | 5.20 | 5.27 | 0.06 | 5.23 | 5.33 | 0.10 |
| 1,000 | high-miss | LRU | 5.21 | 5.27 | 0.07 | 5.24 | 5.34 | 0.10 |
| 1,000 | high-miss | LFU | 5.22 | 5.29 | 0.07 | 5.26 | 5.36 | 0.11 |
| 1,000 | mixed | FIFO | 5.17 | 5.23 | 0.06 | 5.19 | 5.26 | 0.06 |
| 1,000 | mixed | LRU | 5.17 | 5.29 | 0.12 | 5.19 | 5.25 | 0.06 |
| 1,000 | mixed | LFU | 5.21 | 5.27 | 0.06 | 5.24 | 5.39 | 0.16 |
| 10,000 | high-hit | FIFO | 6.12 | 6.31 | 0.21 | 6.19 | 6.41 | 0.22 |
| 10,000 | high-hit | LRU | 6.13 | 6.73 | 0.60 | 6.21 | 6.44 | 0.22 |
| 10,000 | high-hit | LFU | 6.13 | 6.35 | 0.22 | 6.27 | 7.54 | 1.27 |
| 10,000 | high-miss | FIFO | 6.33 | 6.91 | 0.53 | 6.41 | 7.23 | 0.82 |
| 10,000 | high-miss | LRU | 6.33 | 6.95 | 0.62 | 6.42 | 7.24 | 0.82 |
| 10,000 | high-miss | LFU | 6.35 | 7.07 | 0.71 | 6.46 | 7.28 | 0.82 |
| 10,000 | mixed | FIFO | 6.32 | 6.64 | 0.33 | 6.40 | 6.75 | 0.37 |
| 10,000 | mixed | LRU | 6.32 | 6.95 | 0.64 | 6.41 | 6.75 | 0.35 |
| 10,000 | mixed | LFU | 6.33 | 6.66 | 0.33 | 6.46 | 7.29 | 0.83 |
| 100,000 | high-hit | FIFO | 13.80 | 14.96 | 1.17 | 13.86 | 15.15 | 1.29 |
| 100,000 | high-hit | LRU | 13.80 | 18.98 | 5.18 | 13.88 | 15.06 | 1.19 |
| 100,000 | high-hit | LFU | 13.80 | 14.99 | 1.19 | 13.96 | 22.30 | 8.34 |
| 100,000 | high-miss | FIFO | 15.32 | 20.96 | 5.64 | 15.40 | 23.34 | 7.94 |
| 100,000 | high-miss | LRU | 15.32 | 21.23 | 5.91 | 15.41 | 23.35 | 7.95 |
| 100,000 | high-miss | LFU | 15.34 | 22.27 | 6.93 | 15.45 | 23.40 | 7.95 |
| 100,000 | mixed | FIFO | 14.88 | 17.52 | 2.64 | 14.95 | 18.04 | 3.09 |
| 100,000 | mixed | LRU | 14.89 | 20.61 | 5.71 | 14.97 | 17.84 | 2.87 |
| 100,000 | mixed | LFU | 14.91 | 17.72 | 2.82 | 15.04 | 20.48 | 5.43 |

## 5. Observations & Trade-Offs

- **Naive vs. Optimized:** As cache occupancy approaches capacity (`maxEntries = 500`), the naive array-based caches spend $O(n)$ per lookup, splice, shift, or frequency scan, whereas the optimized HashMap + linked-structure caches remain $O(1)$ per operation regardless of cache size.
- **Workload Sensitivity:** In `high-hit` workloads, `NaiveLFUCache` avoids evictions often once hot keys settle, but every `get()` still incurs an $O(n)$ linear scan. In `high-miss` workloads, frequent insertions trigger continuous evictions, compounding the cost of `Array.shift()` and linear victim scans.
- **Policy Trade-Offs:** No single eviction policy universally wins on hit rate across all traffic patterns. `LFU` favors stable skewed popularity (`mixed`), `LRU` adapts quickly when recent working sets shift, and `FIFO` offers minimal structural overhead when access order does not correlate with reuse.

