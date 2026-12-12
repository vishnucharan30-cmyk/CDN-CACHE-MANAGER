# SmartCache Architecture & Flowcharts

This document describes the system architecture, HTTP request lifecycle, cache eviction algorithms, and dashboard-to-backend API interactions in SmartCache.

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
    Client["HTTP Client / Browser / curl"]
    Dashboard["React + Vite Dashboard\n(Overview, Explorer, Policy, Analytics, Benchmarks)"]

    subgraph SmartCache["SmartCache Express Server (Port 4000)"]
        ProxyRouter["Proxy Router\nGET /proxy?url=..."]
        MgmtAPI["Management API\n/api/*"]
        SSRF["SSRF Guard & URL Validator\n(Allowlist + DNS/IP Check)"]
        CacheMgr["Cache Manager\n(Cacheability + Metrics + History)"]
        OriginMgr["Origin Manager\n(Timeout + Byte Cap + Hop-by-Hop Strip)"]
        ConfigStore["Config Store\nsmartcache.config.json"]
        BenchData["Benchmark Results\nbenchmark-results.json"]

        subgraph Policies["Custom O(1) Cache Engines"]
            FIFO["FIFOCache\nMap + Linked Queue"]
            LRU["LRUCache\nMap + Doubly Linked List"]
            LFU["LFUCache\nMap + Linked Freq Buckets"]
        end
    end

    Origin["Configured Origin Server\n(e.g. localhost:5001)"]

    Client -->|"GET /proxy?url=..."| ProxyRouter
    Dashboard -->|"REST /api/*"| MgmtAPI
    ProxyRouter --> SSRF
    SSRF -->|"Validated URL"| CacheMgr
    CacheMgr --> FIFO
    CacheMgr --> LRU
    CacheMgr --> LFU
    ProxyRouter -->|"Cache MISS"| OriginMgr
    OriginMgr -->|"Pinned IP HTTP GET"| Origin
    MgmtAPI --> CacheMgr
    MgmtAPI --> ConfigStore
    MgmtAPI --> BenchData
```

---

## 2. Proxy Request Lifecycle Flowchart

```mermaid
flowchart TD
    Start(["Incoming Request: /proxy?url=..."]) --> CheckMethod{"HTTP Method\n== GET?"}
    CheckMethod -- No --> Err405["Return 405 Method Not Allowed"]
    CheckMethod -- Yes --> Validate["SSRF Guard:\n1. Valid http/https URL\n2. No credentials\n3. Origin in allowedOrigins\n4. Block private/link-local/metadata IPs"]
    Validate -- Invalid / Blocked --> Err40x["Return 400 / 403 / 502 JSON Error"]
    Validate -- Valid --> BypassCheck{"Authorization, Cookie,\nor no-store/no-cache?"}
    BypassCheck -- Yes --> FetchOrigin["Origin Manager:\nFetch from pinned IP\n(Timeout & Size Cap)"]
    BypassCheck -- No --> CacheLookup["Cache Manager:\ncache.get(canonicalUrl)"]
    CacheLookup --> IsHit{"Valid Non-Expired\nEntry Found?"}
    IsHit -- Yes --> ReturnHit["Record HIT Latency & History\nPreserve Origin Headers\nSet X-Cache: HIT, X-Cache-Policy, X-Cache-TTL\nReturn 200 Cached Body"]
    IsHit -- No --> FetchOrigin
    FetchOrigin -- Error / Timeout / Too Large --> Err50x["Return 502 / 504 JSON Error"]
    FetchOrigin -- Origin Response --> EvalCache{"Cacheable?\n200 OK, public,\nno Set-Cookie,\nno private/no-store"}
    EvalCache -- Yes --> InsertCache["cache.put(key, payload, { sizeBytes, ttlMs })\nEvict via FIFO/LRU/LFU if full"]
    EvalCache -- No --> SkipCache["Do Not Store"]
    InsertCache --> ReturnMiss["Record MISS Latency & History\nSet X-Cache: MISS, X-Cache-Policy\nReturn Origin Response"]
    SkipCache --> ReturnMiss
```

---

## 3. Cache Eviction Algorithm Flowcharts

### 3.1 FIFO (`FIFOCache`)

```mermaid
flowchart TD
    F_Start(["put(key, value)"]) --> F_Exists{"Key exists & valid?"}
    F_Exists -- Yes --> F_Update["Update value, sizeBytes, TTL\nKeep original Queue position"]
    F_Update --> F_EvictLoop
    F_Exists -- No --> F_Full{"entries >= maxEntries\nor bytes + new > maxBytes?"}
    F_Full -- Yes --> F_Deq["Dequeue head.next (Oldest Inserted)\nRemove from Map in O(1)"]
    F_Deq --> F_Full
    F_Full -- No --> F_Enq["Append new node to tail.prev\nInsert into Map in O(1)"]
    F_EvictLoop{"Exceeded limits?"} -- Yes --> F_Deq2["Dequeue oldest non-protected node"] --> F_EvictLoop
    F_EvictLoop -- No --> F_Done(["Done"])
```

*Note: On `get(key)`, `FIFOCache` returns the value without changing queue order.*

### 3.2 LRU (`LRUCache`)

```mermaid
flowchart TD
    L_Op(["get(key) or put(key, value)"]) --> L_Hit{"Found & non-expired?"}
    L_Hit -- "get() HIT" --> L_Promote["Unlink node & move to head.next (MRU)\nin O(1)"]
    L_Hit -- "get() MISS" --> L_Miss(["Return undefined"])
    L_Hit -- "put() existing" --> L_Upd["Update value/size/TTL\nMove to head.next (MRU) in O(1)"]
    L_Hit -- "put() new" --> L_Full{"entries >= maxEntries\nor bytes + new > maxBytes?"}
    L_Full -- Yes --> L_Pop["Pop tail.prev (Least Recently Used)\nDelete from Map in O(1)"]
    L_Pop --> L_Full
    L_Full -- No --> L_Add["Insert new node at head.next (MRU)\nSet in Map in O(1)"]
```

### 3.3 LFU (`LFUCache`)

```mermaid
flowchart TD
    U_Op(["get(key) or put(key, value)"]) --> U_Hit{"Found & non-expired?"}
    U_Hit -- "get() HIT / put() existing" --> U_Inc["Move node from Bucket(f) to front (MRU)\nof Bucket(f + 1); unlink Bucket(f) if empty\nin O(1)"]
    U_Hit -- "put() new" --> U_Full{"entries >= maxEntries\nor bytes + new > maxBytes?"}
    U_Full -- Yes --> U_Evict["Lowest Bucket = bucketHead.nextBucket\nPop tailNode.prev (LRU tie-breaker)\nUnlink bucket if empty in O(1)"]
    U_Evict --> U_Full
    U_Full -- No --> U_Ins["Insert node with freq = 1\nat front (MRU) of Bucket(1) in O(1)"]
```

---

## 4. API & Dashboard Interaction Diagram

```mermaid
sequenceDiagram
    participant User as Browser (React UI)
    participant Vite as Vite Dev Proxy (:5173)
    participant API as Express Management API (:4000)
    participant Proxy as Express Proxy (/proxy)
    participant Origin as Origin Server (:5001)

    User->>Vite: Poll /api/health, /api/cache/stats, /api/cache/history
    Vite->>API: Forward /api/* requests
    API-->>User: JSON telemetry (HIT/MISS counts, latencies, bounded history)

    User->>Proxy: GET /proxy?url=http://localhost:5001/products
    Proxy->>Origin: GET /products (on Cache MISS)
    Origin-->>Proxy: 200 OK + JSON + Cache-Control
    Proxy-->>User: 200 OK (X-Cache: MISS)

    User->>Vite: Switch Policy (PUT /api/cache/policy { policy: "LFU" })
    Vite->>API: PUT /api/cache/policy
    API-->>User: 200 OK (entriesCleared, new policy)

    User->>Vite: Load Benchmark Dashboard (GET /api/benchmarks)
    Vite->>API: GET /api/benchmarks
    API-->>User: 54 verified Naive vs Optimized comparisons (JSON)
```
