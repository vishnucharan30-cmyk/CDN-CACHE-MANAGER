# SmartCache – Smart CDN Cache Management System

SmartCache is a lightweight HTTP reverse-proxy caching server built with Node.js and Express.js. It intercepts `GET` requests for configured origin servers, evaluates HTTP cacheability rules, caches eligible responses in memory using custom **FIFO**, **LRU**, or **LFU** eviction algorithms, and exposes management APIs for policy switching, configuration, statistics, and invalidation.

---

## Project Status

- **Milestone 1 (Core Algorithms):** Complete (`FIFOCache`, `LRUCache`, `LFUCache` with $O(1)$ operations, capacity & byte limits, TTL, and unit tests).
- **Milestone 2 (Real Caching Proxy & Management API):** Complete (reverse proxy, SSRF guard, Origin Manager, Cache Manager, Management API, mock origin server, and integration tests).

---

## Proxy Architecture

SmartCache separates responsibilities into four modular backend components:

1. **Proxy Server ([proxyRouter.js](backend/src/proxy/proxyRouter.js))**
   - Handles `GET /proxy?url=ORIGIN_URL`.
   - Validates the target URL via `ssrfGuard.js` before cache lookup or origin fetch.
   - Returns cached payloads on HIT (`X-Cache: HIT`) or delegates to Origin Manager on MISS (`X-Cache: MISS`).
   - Preserves origin headers (while stripping hop-by-hop headers) and attaches diagnostic headers (`X-Cache`, `X-Cache-Policy`, `X-Cache-TTL`).

2. **Cache Manager ([cacheManager.js](backend/src/cache/cacheManager.js))**
   - Wraps the Milestone 1 `FIFOCache`, `LRUCache`, and `LFUCache` classes without rewriting them.
   - Evaluates HTTP cacheability (`Cache-Control: no-store`, `private`, `no-cache`, `max-age`, `s-maxage`, `Set-Cookie`, `Vary: *`, and authenticated request headers).
   - Handles active policy switching (`FIFO`, `LRU`, `LFU`) and configuration updates.
   - **Policy Switching Behavior:** Switching to a different eviction policy **clears existing cache entries** because each algorithm maintains incompatible internal ordering state (insertion queue vs. MRU doubly-linked list vs. frequency buckets).

3. **Origin Manager ([originManager.js](backend/src/proxy/originManager.js)) & SSRF Guard ([ssrfGuard.js](backend/src/proxy/ssrfGuard.js))**
   - Enforces explicit origin allowlisting (`allowedOrigins` in [smartcache.config.json](backend/config/smartcache.config.json)) so SmartCache never operates as an open proxy.
   - Blocks private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata addresses (`169.254.169.254`, `metadata.google.internal`), and loopback hosts in production (`NODE_ENV=production`).
   - Pins the validated IP during socket connection to prevent DNS rebinding, disables automatic redirect following, strips RFC 7230 hop-by-hop headers, and enforces `requestTimeoutMs` (`504`) and `maxResponseSizeBytes` (`502`).

4. **Management API ([managementRouter.js](backend/src/api/managementRouter.js))**
   - Provides health, stats, entry inspection, policy switching, configuration updates, and cache invalidation endpoints.

---

## Request Flow

```text
Client
  │
  ▼  GET /proxy?url=http://localhost:5001/products
Proxy Router
  ├─► SSRF Guard: validate URL, protocol, allowlist, & resolved IP
  │     └─(invalid / disallowed)──► 400 / 403 JSON Error
  │
  ├─► Cache Manager: check key & request headers (bypass if Authorization/Cookie/no-store)
  │     ├─ HIT (non-expired) ──► 200 Origin Headers + X-Cache: HIT + X-Cache-Policy + X-Cache-TTL
  │     └─ MISS
  │           ▼
  │     Origin Manager: GET origin (timeout + streaming size cap, no redirects)
  │           ├─(timeout / unreachable / oversized)──► 504 / 502 JSON Error
  │           └─► Evaluate Cacheability (200 OK, public, no Set-Cookie, no private/no-store)
  │                 ├─ Eligible ──► store in FIFO/LRU/LFU (evict if capacity/bytes exceeded)
  │                 └─ Ineligible ──► forward without storing
  │           └─► Response + X-Cache: MISS + X-Cache-Policy (+ X-Cache-TTL if cached)
```

---

## Installation & Running the Application

### 1. Install Dependencies

```bash
cd backend
npm install
```

### 2. Start the Mock Origin Server (Terminal 1)

Starts on `http://localhost:5001` by default (`ORIGIN_PORT` to override):

```bash
cd backend
npm run origin
```

### 3. Start SmartCache Proxy Server (Terminal 2)

Starts on `http://localhost:4000` by default (`PORT` to override):

```bash
cd backend
npm start
```

### 4. Run Tests

```bash
cd backend
npm test
```

---

## Sending Test Requests

### Proxy Requests (`curl`)

**First request (Cache MISS):**

```bash
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fproducts"
```

Example MISS response headers:

```http
HTTP/1.1 200 OK
content-type: application/json; charset=utf-8
cache-control: public, max-age=60
etag: "products-v1"
last-modified: Sat, 12 Dec 2026 10:00:00 GMT
X-Cache: MISS
X-Cache-Policy: LRU
X-Cache-TTL: 60
```

**Second request (Cache HIT — served directly from SmartCache without contacting origin):**

```bash
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fproducts"
```

Example HIT response headers:

```http
HTTP/1.1 200 OK
content-type: application/json; charset=utf-8
cache-control: public, max-age=60
etag: "products-v1"
last-modified: Sat, 12 Dec 2026 10:00:00 GMT
X-Cache: HIT
X-Cache-Policy: LRU
X-Cache-TTL: 58
```

**Non-cacheable origin endpoints on the mock origin:**
- `http://localhost:5001/no-store` (`Cache-Control: no-store` -> always `X-Cache: MISS`)
- `http://localhost:5001/private` (`Cache-Control: private` -> always `X-Cache: MISS`)
- `http://localhost:5001/with-cookie` (`Set-Cookie` present -> always `X-Cache: MISS`)

---

## Management API Documentation

### `GET /api/health`
Returns server status, active policy, and uptime.

### `GET /api/cache/stats`
Returns capacity (`maxEntries`, `maxBytes`), current usage (`entries`, `currentBytes`), `hits`, `misses`, `hitRate`, `missRate`, `evictions`, `expirations`, `bandwidthSavedBytes`, and `averageLatencyMs`.

### `GET /api/cache/entries`
Returns metadata for currently cached entries (`key`, `url`, `contentType`, `sizeBytes`, `accessCount`, `remainingTtlSeconds`).

### `GET /api/cache/policy`
Returns the active eviction policy and supported policies (`["FIFO", "LRU", "LFU"]`).

### `PUT /api/cache/policy`
Switch the active eviction policy (`FIFO`, `LRU`, or `LFU`). Clears existing cached entries on policy change.

```bash
# Select FIFO
curl -X PUT http://localhost:4000/api/cache/policy \
  -H "Content-Type: application/json" \
  -d "{\"policy\":\"FIFO\"}"

# Select LRU
curl -X PUT http://localhost:4000/api/cache/policy \
  -H "Content-Type: application/json" \
  -d "{\"policy\":\"LRU\"}"

# Select LFU
curl -X PUT http://localhost:4000/api/cache/policy \
  -H "Content-Type: application/json" \
  -d "{\"policy\":\"LFU\"}"
```

### `DELETE /api/cache`
Clears the entire cache. Pass `?resetStats=true` to also reset hit/miss counters.

```bash
curl -X DELETE http://localhost:4000/api/cache
```

### `DELETE /api/cache/:key`
Invalidates a specific cache entry by URL-encoded cache key:

```bash
curl -X DELETE "http://localhost:4000/api/cache/http%3A%2F%2Flocalhost%3A5001%2Fproducts"
```

### `GET /api/cache/config`
Returns current cache and origin proxy configuration.

### `PUT /api/cache/config`
Updates configuration (`maxEntries`, `maxBytes`, `defaultTtlMs`, `requestTimeoutMs`, `maxResponseSizeBytes`, `allowedOrigins`, `allowLocalhostInDev`) with validation and persists to `backend/config/smartcache.config.json`.

```bash
curl -X PUT http://localhost:4000/api/cache/config \
  -H "Content-Type: application/json" \
  -d "{\"maxEntries\":50,\"defaultTtlMs\":30000}"
```

---

## Performance Benchmarking (Milestone 3)

SmartCache includes a deterministic benchmarking suite comparing straightforward $O(n)$ array-based **naive** implementations (`NaiveFIFOCache`, `NaiveLRUCache`, `NaiveLFUCache`) against the $O(1)$ **optimized** implementations (`FIFOCache`, `LRUCache`, `LFUCache`).

### Run Benchmarks

```bash
cd backend
npm run benchmark
```

This executes `node --expose-gc src/benchmark/benchmarkRunner.js` and saves results to:
- [backend/benchmarks/results/benchmark-results.json](backend/benchmarks/results/benchmark-results.json)
- [backend/benchmarks/results/benchmark-report.md](backend/benchmarks/results/benchmark-report.md)

### Naive vs. Optimized Approaches & Time Complexity

| Policy | Naive Implementation | Naive Complexity (`get` / `put` / `delete`) | Optimized Implementation | Optimized Complexity |
| :--- | :--- | :--- | :--- | :--- |
| **FIFO** | Plain JS array queue (`shift` + linear scan) | $O(n)$ | `Map` + doubly-linked queue | $O(1)$ |
| **LRU** | Plain JS array (`splice` + `push` + `shift`) | $O(n)$ | `Map` + doubly linked list | $O(1)$ |
| **LFU** | Unsorted array (linear freq/LRU scan + `splice`) | $O(n)$ | `Map` + doubly-linked frequency buckets | $O(1)$ |

### Methodology & Runtime Considerations

- **Deterministic Datasets:** `high-hit`, `high-miss`, and `mixed` workloads at `1,000`, `10,000`, and `100,000` operations (`seed = 20261212`, `maxEntries = 500`) generated prior to timing.
- **Correctness Gate:** Every `(operationCount, workload, policy)` pair is validated for 100% return-value, statistic, and final entry-order equivalence before any timing is recorded.
- **Fair Timing:** Dataset generation and cache initialization are excluded from `performance.now()` measurements. Each implementation runs `2` warmup passes followed by `5` measured repetitions, reporting the **median**.
- **Approximate Memory:** `process.memoryUsage().heapUsed` is sampled before and after execution with `--expose-gc` enabled; heap deltas remain approximate due to V8 JIT allocations and GC timing.

### Observed Summary (`maxEntries = 500`, Node `v24.19.0`, AMD Ryzen 5 7235HS)

- At small scale (`1,000` ops with `0` evictions), constant overhead keeps naive and optimized close (`1.00x`–`3.67x`).
- At `100,000` ops, the optimized $O(1)$ structures outperform the $O(n)$ naive scans by **13.93x–41.32x** (for example, on `100,000` `high-miss` LFU: `315.293 ms` naive vs. `7.630 ms` optimized).
- **Policy Hit Rates:** No single policy universally dominates: `LFU` achieved the highest hit rate on `10,000` `mixed` (`69.09%`), while `LRU` achieved the highest hit rate on `100,000` `high-hit` (`83.40%`) and `100,000` `mixed` (`66.78%`). See [benchmark-report.md](backend/benchmarks/results/benchmark-report.md) for the complete tables.

