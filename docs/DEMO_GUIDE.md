# SmartCache Project Demonstration & Evaluation Guide

---

## 1. Concise Evaluation Summary (For College Project Viva)

**SmartCache** is a real-world HTTP reverse-proxy CDN caching system built with Node.js and Express, paired with a React + Vite + Tailwind + Recharts management dashboard.

Unlike a theoretical simulator, SmartCache intercepts actual HTTP `GET` requests, validates origin targets against SSRF attacks, fetches real origin payloads, respects HTTP `Cache-Control` and `Set-Cookie` privacy rules, and manages in-memory storage using three custom $O(1)$ eviction algorithms implemented from scratch: **FIFO**, **LRU**, and **LFU**.

To empirically prove the value of choosing $O(1)$ data structures over $O(n)$ array scans, the project includes a deterministic benchmarking suite comparing straightforward array-based naive implementations against the optimized HashMap + linked-structure implementations across `100` and `500` cache capacities, `1,000`–`100,000` operations, and three workload profiles (`high-hit`, `high-miss`, and `mixed`).

---

## 2. Key Features to Demonstrate

1. **Live Reverse Proxy Caching (`MISS` vs `HIT`):** Show origin fetch on first request (`X-Cache: MISS`) and sub-millisecond cached response on repeat request (`X-Cache: HIT`) without contacting the origin server.
2. **HTTP Privacy & Security Compliance:** Show that `Cache-Control: no-store`, `private`, and `Set-Cookie` responses are never cached, and SSRF targets (`169.254.169.254`, `10.0.0.1`, unapproved hosts) are blocked with `403 Forbidden`.
3. **Real-Time Policy Switching (FIFO / LRU / LFU):** Switch eviction algorithms via the Policy & Configuration page and demonstrate distinct eviction behavior under `maxEntries = 2` or `3`.
4. **Cache Explorer & Manual Invalidation:** Inspect live cached entries (URL, size, access count, TTL countdown), search by URL, delete a single entry, or clear the entire cache.
5. **Analytics Telemetry:** Show live Hit/Miss pie chart, HIT vs. MISS average latency bar chart, bandwidth saved, and filterable request history table.
6. **Empirical Benchmarking Dashboard:** Filter the 54 measured naive-vs-optimized comparisons, show $O(n)$ vs. $O(1)$ scaling curves (up to `39.18x` speedup at `Cap=500, 100k ops, high-miss LFU`), and explain why FIFO, LRU, and LFU hit rates vary by workload.

---

## 3. Step-by-Step Live Demonstration Script

### Terminal 1 — Start Mock Origin Server (`http://localhost:5001`)
```bash
cd backend
npm run origin
```

### Terminal 2 — Start SmartCache Proxy (`http://localhost:4000`)
```bash
cd backend
npm start
```

### Terminal 3 — Start React Dashboard (`http://localhost:5173`)
```bash
cd frontend
npm run dev
```
Open `http://localhost:5173` in a browser.

---

## 4. Sample API Requests & Expected Outputs

### A. Proxy Cache MISS then HIT
```bash
# Request 1 -> Expect X-Cache: MISS
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fproducts"

# Request 2 -> Expect X-Cache: HIT (same ETag & originFetchNumber: 1)
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fproducts"
```
**Expected Headers:**
- Request 1: `HTTP/1.1 200 OK`, `X-Cache: MISS`, `X-Cache-Policy: LRU`, `X-Cache-TTL: 60`
- Request 2: `HTTP/1.1 200 OK`, `X-Cache: HIT`, `X-Cache-Policy: LRU`

### B. Non-Cacheable `no-store` / `private` Responses
```bash
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fno-store"
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2Flocalhost%3A5001%2Fno-store"
```
**Expected Output:** Both requests return `X-Cache: MISS` (never stored in cache).

### C. SSRF & Allowlist Protection
```bash
curl -i "http://localhost:4000/proxy?url=http%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data%2F"
curl -i "http://localhost:4000/proxy?url=https%3A%2F%2Fexample.com%2F"
```
**Expected Output:** `HTTP/1.1 403 Forbidden` with JSON error (`"code": "SSRF_BLOCKED"` or `"code": "ORIGIN_NOT_ALLOWED"`).

### D. Switch Eviction Policy
```bash
curl -X PUT http://localhost:4000/api/cache/policy \
  -H "Content-Type: application/json" \
  -d "{\"policy\":\"LFU\"}"
```
**Expected Output:** `200 OK` JSON confirming switch from `LRU` to `LFU` and reporting `entriesCleared`.

### E. Inspect Live Stats, Entries & Invalidate One Entry
```bash
curl http://localhost:4000/api/cache/stats
curl http://localhost:4000/api/cache/entries
curl -X DELETE "http://localhost:4000/api/cache/http%3A%2F%2Flocalhost%3A5001%2Fproducts"
```

### F. Run Automated Tests & Benchmarks
```bash
cd backend
npm test
npm run benchmark
```
