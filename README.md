# SmartCache – Smart CDN Cache Management System

SmartCache is a lightweight, real-world HTTP reverse-proxy caching system built with **Node.js**, **Express.js**, and **React + Vite**. It intercepts client `GET` requests for configured origin servers, enforces HTTP caching and SSRF security rules, caches actual HTTP response payloads in memory using custom **FIFO**, **LRU**, and **LFU** eviction algorithms, and provides a live management dashboard and empirical benchmarking suite.

---

## 1. Problem Statement

Repeatedly fetching static assets and public API responses directly from origin servers increases response latency, wastes network bandwidth, and places unnecessary load on backend services. In addition, choosing an inappropriate cache eviction algorithm or relying on naive $O(n)$ data structures can degrade cache lookup and eviction throughput under high traffic.

---

## 2. Objectives

- Build a **working HTTP reverse-proxy cache** (not a simulator) that stores and serves real HTTP response bodies and headers.
- Implement **FIFO**, **LRU**, and **LFU** cache eviction engines from scratch with $O(1)$ average operation complexity, supporting entry capacity, byte-size limits, and TTL expiration.
- Respect HTTP cache-control semantics (`Cache-Control`, `Set-Cookie`, `Vary`, `Authorization`) and prevent open-proxy / SSRF vulnerabilities.
- Empirically benchmark **$O(n)$ naive** array-based implementations against **$O(1)$ optimized** implementations across multiple capacities and workloads.
- Provide a **React dashboard** for live monitoring, cache exploration, policy/configuration management, analytics, and benchmark visualization.

---

## 3. Features

- **Reverse Proxy Caching (`GET /proxy?url=...`):** Caches eligible `200 OK` public responses, preserves origin headers (`ETag`, `Last-Modified`, `Content-Type`), strips hop-by-hop headers, and attaches diagnostic headers (`X-Cache: HIT|MISS`, `X-Cache-Policy`, `X-Cache-TTL`).
- **Three Custom Eviction Engines:** Runtime switching between `FIFOCache`, `LRUCache`, and `LFU` (`LFUCache`), each enforcing `maxEntries`, `maxBytes`, and TTL expiration.
- **SSRF & Security Controls:** Explicit origin allowlisting (`allowedOrigins`), DNS resolution checks with IP pinning, blocking of RFC 1918 private subnets and cloud metadata IPs (`169.254.169.254`, `metadata.google.internal`), request timeouts, and streaming response size limits.
- **Management REST API:** Health, live stats, bounded request history, entry inspection, policy switching, configuration updates, single-URL invalidation, cache clearing, and benchmark results endpoints.
- **Reproducible Benchmarking Suite:** Paired correctness-gated benchmarks comparing naive vs. optimized algorithms across `100` and `500` capacities, `1,000`–`100,000` operations, and `high-hit`, `high-miss`, and `mixed` workloads.
- **5-Section React Dashboard:** Overview, Cache Explorer, Policy & Configuration, Analytics, and Benchmark Dashboard powered by Recharts and Tailwind CSS.

---

## 4. System Architecture

```text
Client / Dashboard (React + Vite :5173)
         │
         ├── /api/* ──► Management API ──► ConfigStore (smartcache.config.json)
         │                     │       └── Benchmark JSON (benchmark-results.json)
         │                     ▼
         └── /proxy?url=... ──► Proxy Router
                                   │
                                   ├─► SSRF Guard (URL + Allowlist + DNS/IP Check)
                                   ├─► Cache Manager (FIFOCache | LRUCache | LFU)
                                   └─► Origin Manager (Timeout + Size Cap + IP Pinning)
                                            │
                                            ▼
                                   Configured Origin Server (:5001)
```

Detailed Mermaid architecture diagrams, request lifecycle flowcharts, eviction flowcharts, and API sequence diagrams are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## 5. Request Lifecycle

1. **Method & SSRF Validation:** `GET /proxy?url=...` validates `http`/`https` syntax, rejects credentials, checks `allowedOrigins`, resolves DNS, and blocks private/link-local/metadata IPs (permitting loopback only when explicitly configured in non-production environments).
2. **Privacy Bypass Check:** Requests containing `Authorization`, `Cookie`, or `Cache-Control: no-store`/`no-cache` bypass cache lookup and storage.
3. **Cache Lookup:** Canonicalizes the URL key and calls `cache.get(key)` on the active `FIFO`, `LRU`, or `LFU` instance.
   - **HIT:** Returns stored status, preserved origin headers, and `Buffer` body with `X-Cache: HIT`, `X-Cache-Policy`, and `X-Cache-TTL`.
   - **MISS:** Fetches from the origin using IP-pinned `http`/`https` with `requestTimeoutMs` and streaming `maxResponseSizeBytes` enforcement.
4. **Cacheability Evaluation & Storage:** Only `200 OK` public responses without `no-store`, `private`, `no-cache`, `Set-Cookie`, or `Vary: *`/`Cookie`/`Authorization` are stored using `s-maxage`/`max-age` or `defaultTtlMs`.
5. **Telemetry Recording:** Records HIT/MISS latency and appends safe metadata to the bounded request history buffer (`maxHistoryEntries = 100`).

---

## 6. Cache Eviction Algorithms & Complexity

### FIFO (`FIFOCache`)
- **Data Structures:** `Map` (`key -> FIFONode`) + sentinel-bounded doubly-linked queue.
- **Behavior:** Appends new entries to the tail and evicts from the head (oldest inserted). Cache hits (`get`) and updates never change queue position.

### LRU (`LRUCache`)
- **Data Structures:** `Map` (`key -> LRUNode`) + sentinel-bounded doubly linked list (`_head.next` = MRU, `_tail.prev` = LRU).
- **Behavior:** Every `get` hit or `put` update moves the node to `_head.next` in $O(1)$; evictions pop from `_tail.prev`.

### LFU (`LFUCache`)
- **Data Structures:** `Map` (`key -> LFUNode`) + doubly-linked list of `FreqBucket` objects ordered by ascending frequency, where each bucket maintains an MRU-to-LRU doubly linked list.
- **Behavior:** Accesses move the node from bucket `f` to the front of bucket `f + 1`, unlinking empty buckets in $O(1)$. Evictions always pop the LRU tail node from `_bucketHead.nextBucket`, breaking frequency ties by LRU in strict $O(1)$ worst-case time.

### Naive vs. Optimized Comparison & Complexity

| Policy | Naive Implementation | Naive `get` / `put` / `delete` | Optimized Implementation | Optimized `get` / `put` / `delete` | Space |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **FIFO** | Plain JS array (`shift` + linear scan) | $O(n)$ | `Map` + doubly-linked queue | $O(1)$ / $O(1)$ amortized* / $O(1)$ | $O(n)$ |
| **LRU** | Plain JS array (`splice` + `push` + `shift`) | $O(n)$ | `Map` + doubly linked list | $O(1)$ / $O(1)$ amortized* / $O(1)$ | $O(n)$ |
| **LFU** | Unsorted array (linear min-freq scan + `splice`) | $O(n)$ | `Map` + doubly-linked freq buckets | $O(1)$ / $O(1)$ amortized* / $O(1)$ | $O(n)$ |

*\*Individual evictions are $O(1)$; inserting a large payload under `maxBytes` may evict multiple smaller entries, each evicted at most once.*

---

## 7. Technology Stack

- **Backend:** Node.js (`v24.19.0`), Express.js (`^5.3.0`), native `node:http` / `node:https` / `node:perf_hooks` / `node:test`
- **Frontend:** React (`^19.0.0`), Vite (`^6.0.0`), Tailwind CSS (`^4.0.0`), Recharts (`^2.15.0`)
- **Storage:** Custom in-memory cache engines + JSON configuration persistence (`backend/config/smartcache.config.json`)

---

## 8. Folder Structure

```text
cdn_cache/
├── .gitignore
├── README.md
├── docs/
│   ├── ARCHITECTURE.md               # System, lifecycle, algorithm & API Mermaid diagrams
│   ├── DEMO_GUIDE.md                 # College evaluation demo script & sample curl outputs
│   └── DEPLOYMENT.md                 # Production configuration & hosting instructions
├── backend/
│   ├── .env.example
│   ├── package.json
│   ├── mock-origin.js                # Minimal Express origin helper (port 5001)
│   ├── config/
│   │   └── smartcache.config.json    # Persistent proxy/cache configuration
│   ├── benchmarks/results/
│   │   ├── benchmark-report.md       # Generated Markdown benchmark summary
│   │   └── benchmark-results.json    # 54 measured comparison records
│   ├── src/
│   │   ├── app.js                    # Express app factory, CORS & safe error handler
│   │   ├── server.js                 # HTTP server entrypoint (port 4000)
│   │   ├── api/
│   │   │   └── managementRouter.js   # /api/* management & benchmark endpoints
│   │   ├── cache/
│   │   │   ├── cacheUtils.js         # Option validation, byte sizing, TTL helpers
│   │   │   ├── FIFOCache.js          # O(1) FIFO cache
│   │   │   ├── LRUCache.js           # O(1) LRU cache
│   │   │   ├── LFUCache.js           # O(1) LFU cache
│   │   │   ├── cacheManager.js       # Policy integration, cacheability, stats & history
│   │   │   └── index.js
│   │   ├── config/
│   │   │   └── configStore.js        # Config validation & JSON persistence
│   │   ├── origin/
│   │   │   └── mockOriginServer.js   # Full test/dev origin server (port 5001)
│   │   ├── proxy/
│   │   │   ├── ssrfGuard.js          # URL, origin allowlist & DNS/IP SSRF guard
│   │   │   ├── originManager.js      # HTTP/HTTPS origin client with timeout & byte cap
│   │   │   └── proxyRouter.js        # GET /proxy?url=... handler
│   │   └── benchmark/
│   │       ├── naive/                # NaiveFIFOCache, NaiveLRUCache, NaiveLFUCache
│   │       ├── datasets/             # Seeded deterministic workload generator
│   │       ├── benchmarkRunner.js    # Correctness-gated benchmark orchestrator
│   │       └── reportGenerator.js    # Console, JSON & Markdown report generator
│   └── tests/                        # fifo, lru, lfu, proxy, datasets, benchmark suites
└── frontend/
    ├── .env.example
    ├── index.html
    ├── package.json
    ├── vite.config.js                # Dev proxy (/api & /proxy -> localhost:4000)
    └── src/
        ├── App.jsx
        ├── main.jsx
        ├── index.css
        ├── api/smartcacheApi.js
        ├── components/
        │   ├── Layout.jsx
        │   └── StatCard.jsx
        ├── pages/
        │   ├── OverviewPage.jsx
        │   ├── CacheExplorerPage.jsx
        │   ├── PolicyConfigPage.jsx
        │   ├── AnalyticsPage.jsx
        │   └── BenchmarkPage.jsx
        └── utils/formatters.js
```

---

## 9. Installation & Running All Services

### Prerequisites
- Node.js `>= 20` (developed and verified on `v24.19.0`) and `npm`.

### 1. Install Dependencies

```bash
cd backend
npm install

cd ../frontend
npm install
```

### 2. Start Services (Three Terminals)

**Terminal 1 — Mock Origin Server (`http://localhost:5001`):**
```bash
cd backend
npm run origin
```

**Terminal 2 — SmartCache Reverse Proxy & API (`http://localhost:4000`):**
```bash
cd backend
npm start
```

**Terminal 3 — React Management Dashboard (`http://localhost:5173`):**
```bash
cd frontend
npm run dev
```

### 3. Run Tests & Benchmarks

```bash
# Run all 54 backend tests (unit, proxy integration, datasets, benchmarks, dashboard APIs)
cd backend
npm test

# Re-run the full 54-comparison benchmark suite
npm run benchmark

# Build frontend for production
cd ../frontend
npm run build
```

---

## 10. API Documentation & Examples

### Proxy Endpoint

- **`GET /proxy?url=ORIGIN_URL`** (`GET` only; `405` for other methods)
  ```bash
  # First request -> MISS
  curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fproducts"
  # Second request -> HIT
  curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fproducts"
  ```
  Diagnostic headers returned: `X-Cache: HIT | MISS`, `X-Cache-Policy: FIFO | LRU | LFU`, and `X-Cache-TTL` (seconds remaining, when TTL is set).

### Management Endpoints

| Method & Path | Purpose | Example |
| :--- | :--- | :--- |
| `GET /api/health` | Server status, active policy, uptime | `curl http://localhost:4000/api/health` |
| `GET /api/cache/stats` | Hits, misses, hit rate, evictions, bytes, HIT/MISS avg latencies | `curl http://localhost:4000/api/cache/stats` |
| `GET /api/cache/history?limit=100` | Bounded recent proxy request log (max 100) | `curl http://localhost:4000/api/cache/history?limit=20` |
| `GET /api/cache/entries` | Cached entry metadata (URL, size, accesses, TTL) | `curl http://localhost:4000/api/cache/entries` |
| `GET /api/cache/policy` | Active policy and supported list | `curl http://localhost:4000/api/cache/policy` |
| `PUT /api/cache/policy` | Switch `FIFO`, `LRU`, or `LFU` *(clears existing entries)* | `curl -X PUT http://localhost:4000/api/cache/policy -H "Content-Type: application/json" -d "{\"policy\":\"LFU\"}"` |
| `GET /api/cache/config` | Read persistent cache & proxy configuration | `curl http://localhost:4000/api/cache/config` |
| `PUT /api/cache/config` | Validate & update limits (`maxEntries`, `maxBytes`, `defaultTtlMs`, timeouts) | `curl -X PUT http://localhost:4000/api/cache/config -H "Content-Type: application/json" -d "{\"maxEntries\":100,\"defaultTtlMs\":60000}"` |
| `DELETE /api/cache` | Clear all cached entries (`?resetStats=true` resets counters & history) | `curl -X DELETE http://localhost:4000/api/cache` |
| `DELETE /api/cache/:key` | Invalidate one URL-encoded entry (`404` if missing) | `curl -X DELETE "http://localhost:4000/api/cache/http%3A%2F%2Flocalhost%3A5001%2Fproducts"` |
| `GET /api/benchmarks` | Serve measured JSON benchmark dataset (`54` comparisons) | `curl http://localhost:4000/api/benchmarks` |

---

## 11. Benchmark Methodology & Actual Results

### Methodology
- **Matrix:** `54` paired comparisons (`capacities = [100, 500]`, `operationCounts = [1,000, 10,000, 100,000]`, `patterns = [high-hit, high-miss, mixed]`, `policies = [FIFO, LRU, LFU]`, `seed = 20261212`).
- **Correctness Gate:** Before timing any pair, `verifyPairEquivalence()` verifies identical return values, statistics, and complete final entry state (`key`, `value`, `sizeBytes`, `accessCount`, `freq`, `expiresAt`).
- **Timing & Fairness:** Dataset generation and cache initialization are excluded from `performance.now()`. Each comparison runs `5` warmups followed by `5` repetitions in **alternating execution order** (`naive-first` / `optimized-first`), reporting the **median**. `1,000`-op workloads batch `10` independent fresh caches per sample (`10,000` ops measured per sample) to minimize sub-millisecond jitter.
- **Approximate Memory:** `process.memoryUsage().heapUsed` is sampled with `--expose-gc` enabled across the median-delta repetition and reflects V8 JIT/GC behavior rather than exact payload bytes.

### Selected Measured Results (Node `v24.19.0`, AMD Ryzen 5 7235HS, `win32 x64`)

| Cap | Ops | Batch | Workload | Policy | Naive/Run (ms) | Opt/Run (ms) | Speedup | Hit Rate | Evictions |
| ---: | ---: | ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| 100 | 1,000 | 10 | high-miss | FIFO | 0.483 | 0.109 | 4.42x | 4.98% | 232 |
| 100 | 1,000 | 10 | mixed | LFU | 0.298 | 0.192 | 1.55x | 67.32% | 24 |
| 100 | 100,000 | 1 | high-miss | LFU | 45.423 | 7.225 | 6.29x | 5.13% | 33,091 |
| 500 | 10,000 | 1 | high-miss | FIFO | 21.857 | 0.631 | 34.64x | 4.64% | 2,816 |
| 500 | 10,000 | 1 | mixed | LFU | 10.544 | 0.743 | 14.20x | 67.90% | 408 |
| 500 | 100,000 | 1 | high-hit | LRU | 138.352 | 4.558 | 30.36x | 83.19% | 1,173 |
| 500 | 100,000 | 1 | high-miss | LFU | 299.231 | 7.637 | 39.18x | 5.07% | 32,591 |
| 500 | 100,000 | 1 | mixed | LRU | 159.139 | 9.455 | 16.83x | 67.01% | 6,503 |

- **Capacity Scaling:** Increasing `maxEntries` 5x (`100 → 500`) on `100,000` `high-miss` LFU slowed `NaiveLFUCache` by `6.59x` (`45.423 ms → 299.231 ms`), while `LFUCache` remained nearly constant (`7.225 ms → 7.637 ms`).
- **Policy Trade-Offs:** No single eviction policy universally wins on hit rate: `LFU` led `10,000` `mixed` (`62.50%` at `Cap 100`, `69.09%` at `Cap 500`), whereas `LRU` led `100,000` `high-hit` (`83.20%` / `83.19%`) and `100,000` `mixed` (`61.80%` / `67.01%`).

Full tables are in [backend/benchmarks/results/benchmark-report.md](backend/benchmarks/results/benchmark-report.md) and [benchmark-results.json](backend/benchmarks/results/benchmark-results.json).

---

## 12. Security Measures

- **No Open Proxy / Explicit Origin Allowlist:** Requests targeting hosts outside `allowedOrigins` are rejected with `403 ORIGIN_NOT_ALLOWED`.
- **SSRF & DNS Rebinding Defense:** Rejects non-HTTP(S) schemes, URL credentials, cloud metadata hostnames (`metadata.google.internal`, `169.254.169.254`), and private/link-local/reserved IPs; pins the validated IP address onto the outbound socket `lookup`. Loopback addresses (`localhost` / `127.0.0.1`) are blocked when `NODE_ENV=production`.
- **No Sensitive Caching:** Never stores responses with `Cache-Control: no-store`, `private`, `no-cache`, `Set-Cookie`, `Vary: *`/`Cookie`/`Authorization`, or requests carrying `Authorization` / `Cookie` headers.
- **Resource & Header Safety:** Strips RFC 7230 hop-by-hop headers, disables automatic redirects, enforces `requestTimeoutMs` (`504`) and streaming `maxResponseSizeBytes` (`502`), and hides `X-Powered-By` and internal stack traces.

---

## 13. Limitations

- **Volatile In-Memory Cache:** Cached responses and request history (`maxHistoryEntries = 100`) are lost on server restart; switching eviction policies clears cached entries for ordering consistency.
- **No Conditional Revalidation (`304 Not Modified`):** Origin `ETag` and `Last-Modified` headers are preserved for clients, but expired entries trigger a fresh `GET` rather than sending `If-None-Match` / `If-Modified-Since`.
- **`GET` `200 OK` Scope:** Only `GET` requests returning `200 OK` are cached; `3xx` redirects are forwarded directly without following.
- **Origin Editing UI:** `allowedOrigins` is configured via `smartcache.config.json`, `ALLOWED_ORIGINS`, or `PUT /api/cache/config` rather than a dedicated Origin Configuration tab in the 5-page dashboard.

---

## 14. Future Enhancements

- Add conditional HTTP revalidation (`If-None-Match` / `If-Modified-Since` with `304 Not Modified` handling).
- Support `stale-while-revalidate` and `Vary`-aware cache keys (e.g., `Accept-Encoding` variants).
- Add a dedicated Origin Configuration & connectivity-testing page in the React dashboard.
- Optional disk/snapshot persistence or multi-node cache invalidation webhooks.

---

## Further Documentation

- [Architecture & Flowcharts](docs/ARCHITECTURE.md)
- [Deployment Preparation Guide](docs/DEPLOYMENT.md)
- [Demonstration & Evaluation Guide](docs/DEMO_GUIDE.md)
