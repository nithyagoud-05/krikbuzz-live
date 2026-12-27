# Krikbuzz Live

*Step away. Catch up. Never miss a ball.*

A mobile-first, real-time cricket match centre with grounded AI commentary, **Ask the Match**, **Catch Me Up** recaps, atomic over predictions, leaderboards, and moderated fan chat.

---

## Live Deployment

- **Frontend (Vercel):** https://krikbuzz-live-gamma-ten.vercel.app/
- **Backend (Render):** https://krikbuzz-live-aa9x.onrender.com
- **Repository:** https://github.com/nithyagoud-05/krikbuzz-live
- **Database:** MongoDB Atlas (replica set with transactions)

---

## Architecture Overview

```text
React 19 + Vite 8 + Tailwind CSS 4 (Vercel SPA, vercel.json rewrite)
   │  REST (HTTPS / JSON via VITE_API_URL)   │  WebSocket (plain ws /ws via VITE_WS_URL)
   ▼                                         ▼
Express 4 API Server (server.ts, Render) ── WS Gateway (server/ws.ts)
   │  • Auth & RBAC (server/auth.ts)         ▲  • Room fan-out (matchId)
   │  • Predictions (server/predictions.ts)  │  • Buffer-drain-to-live replay (limit 1000)
   │  • Fan Chat (server/chat.ts)            │  • Origin, payload & spoof guards
   │  • Grounded AI (ask, recap, summary)    │
   │                                         │ publish strictly AFTER tx commit
   ▼                                         │
MongoDB Atlas (mongodb driver) ◄────── Match Engine (server/engine.ts)
   • users, matches, balls, overs            • Single-writer queue per matchId
   • predictions, chatMessages               • Transactional over lock before ball 1
   • commentary (unique indexes)             • Startup & backoff unscored-over recovery
                                             • Retention pruning (balls/overs/commentary)
                                             │
                                             ▼ (async microtask, NEVER blocks feed)
                                       Commentary Worker (server/commentary.ts)
                                             │
                                             ▼ (server-side only, 429 breaker + shared cooldown)
                                       Gemini Interactions API (GEMINI_MODEL / gemini-3.5-flash-lite)
```

> **Note:** Redis horizontal scaling (G1) is intentionally deferred; current rate limiters, caches, single-writer queues, and circuit breakers run in-process for a single Node.js instance.

---

## Core Features

| Area | Implemented Behavior |
|---|---|
| **Scoring & Live Feed** | Pure cricket scoring engine (`shared/cricket.ts`), single-writer MongoDB simulator (`demo` 5-over match), transactional ball writes, plain `/ws` gateway with reconnect replay (`since=seq`, capped at `1000` deliveries per query with `gap_warning` / `truncated`), JWT auth & DB-backed admin RBAC. |
| **Predictions & Recovery** | Atomic over-run predictions (`0-5`, `6-10`, `11+`), transactional over lock before first delivery (including wides & no-balls), `bulkWrite`-first prediction scoring (`10` exact / `3` adjacent / `0` miss) before marking `overs.status = 'scored'`, pure completion guard (`isOverCompleteForScoring`), and idempotent startup/retry recovery (`recoverUnscoredOvers` / `recoverUnscoredMatchOvers`) that refuses incomplete or abandoned partial overs. |
| **Fan Chat & Moderation** | Authenticated chat (`5 msgs / 10s / user`), deterministic abuse filter (`422`), Gemini moderation returning `503 held: true` (strictly fail-closed) on quota exhaustion or outage. Direct Gemini call bypasses the shared AI cooldown so moderation recovers immediately when quota resets. |
| **Grounded AI & Quota Protection** | Async non-blocking ball commentary queue (`ai_generated`, `ai_cached`, `fallback` badges), **Ask the Match** (intent-enum router + deterministic stats + verified `evidenceSeqs` + prompt-injection pre-guard), **Catch Me Up** recap (`maxRetries: 0`), and **Innings Summary** (60s cache, `maxRetries: 0`). Commentary has an exponential-backoff `429`/timeout circuit breaker, and `server/gemini.ts` maintains a shared lightweight `429` cooldown across Ask/Recap/Summary to avoid hanging on exhausted quota. |
| **Split-Origin Hosting** | `src/lib/api.ts` reads `VITE_API_URL` and `VITE_WS_URL` with same-origin fallback for local dev/preview. `vercel.json` handles SPA rewrites. `.node-version` pins Node `22`. |

---

## Environment Variables

Copy `.env.example` to `.env` for local development (never commit `.env` or real secrets).

### Backend (Render / Local Server)

| Variable | Required | Purpose |
|---|---|---|
| `NODE_ENV` | Yes (`production` on Render) | Enforces strict production checks (including 32+ char `JWT_SECRET` fail-fast). |
| `PORT` | No (default `3000`) | HTTP + WebSocket listen port (bound to `0.0.0.0`). |
| `MONGODB_URI` | Yes (for live DB) | MongoDB Atlas connection string (replica set required for transactions). |
| `MONGODB_DB_NAME` | No (default `krikbuzz_live`) | Target database name. |
| `JWT_SECRET` | Yes (prod) | HS256 signing secret. **Production fails fast if missing or shorter than 32 characters** (no random fallback). Dev/test uses a temporary in-memory secret if unset. |
| `ADMIN_EMAIL` | Yes (for admin seed) | Email for bootstrap admin account (`ensureAdminAccount` refuses to auto-promote an existing non-admin user). |
| `ADMIN_PASSWORD` | Yes (for admin seed) | Password for bootstrap admin account (8+ chars recommended). |
| `GEMINI_API_KEY` | Yes (for live AI) | Server-side Gemini API key. Never exposed to the frontend. |
| `GEMINI_MODEL` | No (default `gemini-3.5-flash-lite`) | Centralized Gemini model ID shared by commentary, Ask the Match, Catch Me Up, innings summary, and chat moderation. |
| `CORS_ORIGIN` | Yes (split-origin) | Comma-separated allowed frontend origins (e.g. `https://krikbuzz-live-gamma-ten.vercel.app`). |
| `APP_URL` | No | Hosted backend URL automatically trusted by origin checks. |
| `MODERATION_MODE` | No (`auto`) | `auto` (rules + Gemini), `rules_only`, or `down` (fails closed with HTTP `503`). |
| `AI_MODE` | No (`auto`) | `auto` or `off` (uses deterministic fallbacks cleanly). |
| `AI_COMMENTARY_CACHE` | No (`true`) | Reuse validated AI commentary lines across identical single-ball outcomes. |
| `AI_TIMEOUT_MS` | No (`6500`) | Per-call timeout for Gemini requests (clamped `500–15000`). |
| `AI_COMMENTARY_COOLDOWN_MS` | No (`60000`) | Base exponential-backoff cooldown (clamped `5000–3600000`) for commentary circuit breaker and shared quota cooldown on `429`. |
| `SIM_INTERVAL_MS` | No (`2500`) | Simulator interval in ms (clamped `500–3000`). |
| `RETENTION_KEEP_RUNS` | No (`2`) | Completed loop runs retained alongside the active run (`predictions` and `chatMessages` are intentionally retained across rollovers to preserve leaderboard standings and fan chat history). |

### Frontend Build-Time Public Variables (Vercel)

| Variable | Required | Purpose |
|---|---|---|
| `VITE_API_URL` | Split-origin only | Public backend base URL (e.g. `https://krikbuzz-live-aa9x.onrender.com`). Leave empty for same-origin dev/preview. |
| `VITE_WS_URL` | Split-origin only | Public WebSocket endpoint (e.g. `wss://krikbuzz-live-aa9x.onrender.com/ws`). Leave empty for same-origin dev/preview. |

> Never put secrets (`MONGODB_URI`, `JWT_SECRET`, `GEMINI_API_KEY`, `ADMIN_PASSWORD`) in `VITE_*` variables.

---

## Local Setup & Commands

```bash
npm install                     # Uses package-lock.json (esbuild ^0.28.2 aligned with Vite 8)
npm run dev                     # Express + WS /ws + Vite middleware on PORT (default 3000)
npm run build                   # Builds production frontend into dist/
NODE_ENV=production npm start   # Runs server.ts natively on Node 22
npm run lint                    # TypeScript check (tsc --noEmit)
npm test                        # Runs 44 offline unit, security, breaker, env & recovery tests
npm run test:contract           # Runs HTTP/WS contract & security tests against localhost:3000
npm run test:load               # Runs 50-client WS load & reconnect recovery test
```

> **Shared Demo DB Safety Warning:** `tests/phase1-contract.test.ts` and `tests/phase2-contract.test.ts` create synthetic test users, predictions, and chat messages **without deleting them**. Only run those two suites against a disposable/staging database — **not** against the shared demo MongoDB database. Safe read-only checks against the demo DB are:
> ```bash
> node --test tests/phase3-contract.test.ts tests/phase4-contract.test.ts tests/security.test.ts
> npm run test:load
> ```

---

## REST & WebSocket Contract

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/health` | Public | Returns `{ "status": "ok" }`. |
| `GET /api/system/status` | Public | Non-secret operational state (`db`, `indexesReady`, `replicaSetReady`, `configured` booleans, `commentaryQueue`). |
| `POST /api/auth/signup` | Public | Rate-limited (`10 / 15m / IP`). Always creates `role: "fan"`. |
| `POST /api/auth/login` | Public | Rate-limited (`10 / 15m / IP+email`). Uses dummy bcrypt compare when email is absent. |
| `GET /api/auth/me` | Bearer | Returns current user (never password hash). |
| `GET /api/matches` | Public | Match summaries with replayed scorecards. |
| `GET /api/matches/:id/balls?since=seq` | Public | Deliveries strictly greater than `since` (capped at `1000`, sets `truncated: true` if pruned or capped). |
| `POST /api/matches/:id/simulate` | Admin | Actions: `start`, `pause`, `step`, `next_run` (UI buttons) and `custom_ball` (API only). DB-verified admin role; returns `503` if DB is unavailable. |
| `GET /api/matches/:id/overs` | Public | Returns `open` / `locked` / `scored` over states for the active run. |
| `POST /api/matches/:id/predictions` | Bearer | Atomic transactional prediction insert serialized against over lock. |
| `GET /api/matches/:id/predictions/me` | Bearer | Authenticated fan's predictions. |
| `GET /api/matches/:id/leaderboard` | Public | Ranked standings (`points DESC, exactHits DESC, userId ASC`). Exposes only `userId`, `name`, `points`, `exactHits`, `scoredCount`, `rank`. |
| `GET /api/matches/:id/chat?limit=50` | Public | Recent accepted fan chat messages. |
| `POST /api/matches/:id/chat` | Bearer | Rate-limited (`5 / 10s / user`). Moderated before save/broadcast (`422` reject, `503` held). |
| `GET /api/matches/:id/commentary` | Public | Recent ball commentary items with `source` (`ai_generated`, `ai_cached`, `fallback`). |
| `POST /api/matches/:id/ask` | Public | Rate-limited (`12 / min / IP`). Intent-enum router + deterministic computation + `evidenceSeqs`. |
| `GET /api/matches/:id/recap?since=seq&runId=...` | Public | Rate-limited (`20 / min / IP`). Catch Me Up summary & turning points. |
| `GET /api/matches/:id/summary?innings=1\|2` | Public | Rate-limited (`20 / min / IP`). Innings summary (60s AI cache). |
| `WS /ws?matchId=...&since=seq` | Public (read-only) | Broadcasts `connected`, `ball`, `commentary`, `chat`, `over_scored`, `gap_warning`, `sync_complete`, `error`. |

---

## Security Safeguards

- **Secrets & Startup:** Server-side `process.env` only. Production fails fast if `JWT_SECRET` is missing or `< 32` chars (never falls back to a random secret or logs the secret).
- **Auth & RBAC:** `bcryptjs` (cost 10), HS256 JWTs (`24h`), Bearer tokens kept strictly in React memory (never `localStorage`), DB-backed `requireAdmin` failing closed (`503` when DB unavailable, `403` when demoted/deleted), `ensureAdminAccount` refusing silent role promotion of existing non-admin users, Admin Simulator UI hidden from non-admins.
- **Input & DB Safety:** Strict Zod validation, `SAFE_ID` (`^[a-zA-Z0-9_-]{1,64}$`), `parseSinceParam` (`^\d{1,12}$`), bounded replay queries (`MAX_REPLAY_QUERY = 1000`), parameterized MongoDB driver queries, unique & compound indexes.
- **WebSockets:** Shared origin allowlist on upgrade, `4 KB` max payload, `100` concurrent sockets per IP (`getWsClientIp` reads right-most `x-forwarded-for` hop matching `trust proxy: 1`), bounded `500`-message replay buffer with `gap_warning`, inbound frame guard (closes after 5 unexpected frames).
- **AI Security:** Prompt-injection pre-guard on **Ask the Match**, allowlisted intent enum (LLM never computes stats or `evidenceSeqs`), strict JSON schema + length + HTML + `javascript:`/`data:` + prompt-echo validation, sanitized error labels, bounded retries/timeouts, honest source badges, and fail-closed moderation.

---

## Verified Finalization Results

- **`npm test`:** **44 / 44 passed** (includes `tests/env.test.ts` for production `JWT_SECRET` fail-fast, `tests/phase5-breaker.test.ts` for `429` circuit breaker & fail-closed moderation, and `tests/phase5-recovery.test.ts` for Windows A/B/C recovery, `bulkWrite` order, extras/incomplete/all-out/chase/abandoned over guards, idempotency, and shared quota cooldown).
- **`npm run lint` (`tsc --noEmit`):** **Passed** (note: `tsconfig.json` does not enable `"strict": true`).
- **`npm run build` (`vite build`):** **Passed** (bundle scan found zero secret values/keys).
- **`npm audit`:** **0 vulnerabilities**.
- **Safe read-only contract & security suite (`phase3-contract`, `phase4-contract`, `security`):** **10 / 10 passed**.
- **`npm run test:load`:** **1 / 1 passed** (`50` clients, `250` deliveries, `p50=3ms`, `p95=4ms`, `p99=4ms`, `max=4ms`, `0` missed, `0` dupes, `0` errors, `10/10` reconnects).
- **Skipped for DB safety:** `tests/phase1-contract.test.ts` and `tests/phase2-contract.test.ts` (write synthetic rows to shared demo DB without cleanup).
- **Live Render & Vercel probes:**
  - `GET https://krikbuzz-live-gamma-ten.vercel.app/` → HTTP/2 `200` (HSTS enabled).
  - `GET https://krikbuzz-live-aa9x.onrender.com/api/health` → HTTP/2 `200 {"status":"ok"}` (after ~15s free-tier cold start).
  - `GET https://krikbuzz-live-aa9x.onrender.com/api/system/status` → `db: "connected"`, `indexesReady: true`, `replicaSetReady: true`, `simLoopRunning: true`, all 4 config flags `true`.
  - CORS preflight allows `https://krikbuzz-live-gamma-ten.vercel.app` and omits `Access-Control-Allow-Origin` for `https://evil.example.com`.

---

## Known Limitations

- **Gemini Free Tier Quota:** Free Tier keys have strict per-model request quotas. When exhausted, commentary serves labeled deterministic `fallback` lines, Ask/Recap/Summary short-circuit quickly via the shared cooldown to deterministic grounded answers, and chat moderation uses its bounded local fallback (strictly failing closed with `503 held: true` for ambiguous messages or when fallback is disabled). Upgrade `GEMINI_API_KEY` tier for continuous live AI commentary and moderation.
- **Render Cold Starts:** Free-tier Render instances spin down after inactivity; first request after sleep may briefly return `502` until the server finishes booting (~15s).
- **MongoDB Atlas Egress IP:** Replace any temporary `0.0.0.0/0` Atlas Network Access rule with fixed egress IP(s) if moving to a static-IP production host.
- **Single-Instance State:** Rate limiters, caches, single-writer queues, and circuit breakers are in-memory per process. Horizontal scaling across multiple instances requires Redis (deferred G1).
- **No Automated Cleanup in Write Contract Tests:** `phase1-contract` and `phase2-contract` leave synthetic users/predictions in the target database (visible as `"P2 Tester"` entries on the shared demo leaderboard).
