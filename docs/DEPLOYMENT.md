# SmartCache Deployment Preparation Guide

> **Note:** SmartCache is configured for safe local development by default. Do not expose this service publicly without configuring explicit HTTPS origins, setting `NODE_ENV=production`, and restricting `CORS_ORIGIN`.

---

## 1. Environment Variables

### Backend (`backend/.env` — see `backend/.env.example`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `4000` | HTTP port for the Express proxy and Management API |
| `NODE_ENV` | `development` | Set to `production` to enforce strict SSRF rules (blocks loopback origins) |
| `CORS_ORIGIN` | *(empty)* | Comma-separated frontend origins allowed to call `/api/*` (e.g. `https://smartcache.vercel.app`) |
| `ALLOWED_ORIGINS` | *(from JSON config)* | Optional comma-separated list of allowed upstream origin bases (overrides `smartcache.config.json`) |

### Frontend (`frontend/.env` — see `frontend/.env.example`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VITE_API_BASE_URL` | *(empty)* | Full backend URL for production static builds (e.g. `https://smartcache-api.onrender.com`). Leave empty in dev to use Vite's `/api` proxy. |
| `VITE_BACKEND_URL` | `http://localhost:4000` | Dev-only Vite proxy target override. |

---

## 2. Production Configuration & Origin Allowlisting

1. **Disable Localhost Origins in Production:**
   - Set `NODE_ENV=production` on the backend host. `ssrfGuard.js` automatically blocks `localhost`, `127.0.0.1`, and `::1` in production even if listed in `smartcache.config.json`.
   - Set `"allowLocalhostInDev": false` in `backend/config/smartcache.config.json` for extra defense-in-depth.
2. **Configure Explicit Upstream Origins:**
   - Update `allowedOrigins` in `backend/config/smartcache.config.json` or set `ALLOWED_ORIGINS`:
     ```env
     ALLOWED_ORIGINS=https://assets.yourdomain.com,https://api.yourdomain.com
     ```
   - Never add private RFC 1918 subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) or cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`) — `ssrfGuard.js` blocks them unconditionally.
3. **Note on Persistence:**
   - Cached responses are held in volatile process memory.
   - Configuration changes made via `PUT /api/cache/config` write to `backend/config/smartcache.config.json`; on ephemeral container hosts, prefer injecting `ALLOWED_ORIGINS` via environment variables or mounting persistent storage for `backend/config/`.

---

## 3. Deploying Backend (Node.js Service — e.g., Render / Railway / Fly.io)

- **Root Directory:** `backend`
- **Build Command:** `npm install --omit=dev`
- **Start Command:** `npm start` (runs `node src/server.js`)
- **Health Check Path:** `/api/health`
- **Required Environment Variables:**
  ```env
  NODE_ENV=production
  PORT=4000
  CORS_ORIGIN=https://your-frontend-domain.example
  ALLOWED_ORIGINS=https://your-public-origin.example
  ```

---

## 4. Deploying Frontend (Static Site — e.g., Vercel / Netlify / Cloudflare Pages)

- **Root Directory:** `frontend`
- **Build Command:** `npm install && npm run build`
- **Output Directory:** `dist`
- **Build-Time Environment Variable:**
  ```env
  VITE_API_BASE_URL=https://your-backend-domain.example
  ```

---

## 5. Pre-Deployment Verification Checklist

- [ ] `cd backend && npm test` passes all unit, proxy, dataset, and benchmark-runner tests.
- [ ] `cd frontend && npm run build` builds cleanly without errors.
- [ ] `NODE_ENV=production` is set on the backend host.
- [ ] `CORS_ORIGIN` matches the deployed frontend origin exactly (no trailing slash).
- [ ] `ALLOWED_ORIGINS` contains only trusted public `https://` origin servers.
- [ ] `/api/health` returns `200 OK` with `"status": "ok"`.
