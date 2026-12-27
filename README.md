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
   │  • Auth & RBAC (server/auth.ts)         ▲  • Room fan-out (matchId) + dedupe
   │  • Predictions (server/predictions.ts)  │  • Buffer-drain-to-live replay (limit 1000)
   │  • Fan Chat (server/chat.ts)            │  • Origin, payload & spoof guards
   │  • Grounded AI (ask, recap, summary)    │  • Cross-process sync (server/cross-process-sync.ts)
   │                                         │    Change Streams primary + bounded polling fallback
   ▼                                         │ publish strictly AFTER tx commit
MongoDB Atlas (mongodb driver) ◄────── Match Engine (server/engine.ts)
   • users, matches, balls, overs            • Single-leader lease + fencing token (server/lease.ts)
   • predictions, chatMessages               • Single-writer queue per matchId
   • commentary (unique indexes)             • Transactional over lock before ball 1
                                             • Startup & backoff unscored-over recovery
                                             • Retention pruning (balls/overs/commentary)
                                             │
                                             ▼ (async microtask, NEVER blocks feed)
                                       Commentary Worker (server/commentary.ts)
                                             │
                                             ▼ (server-side only, 429 breaker + shared cooldown)
                                       Gemini Interactions API (GEMINI_MODEL / gemini-3.5-flash-lite)
```

> **Note:** Cross-process live event fan-out (`balls`, `commentary`, `chat`, `chat_deleted`, `over_scored`) runs over MongoDB Change Streams with automatic bounded polling fallback and deduplication — no Redis or paid broker is required. Rate limiters, caches, and circuit breakers remain in-process per Node.js instance.

---

## Core Features

| Area | Implemented Behavior |
|---|---|
| **Scoring, Lease & Live Feed** | Pure cricket scoring engine (`shared/cricket.ts`), single-leader MongoDB simulator with atomic lease + monotonically increasing fencing token (`server/lease.ts`), transactional ball writes, plain `/ws` gateway with reconnect replay (`since=seq`, capped at `1000` deliveries per query with `gap_warning` / `truncated`), and cross-process event distribution via MongoDB Change Streams with bounded polling fallback (`server/cross-process-sync.ts`). |
| **Predictions & Leaderboard** | Atomic over-run predictions (`0-5`, `6-10`, `11+`), transactional over lock before first delivery (including wides & no-balls), `bulkWrite`-first prediction scoring (`10` exact / `3` adjacent / `0` miss) before marking `overs.status = 'scored'`, pure completion guard (`isOverCompleteForScoring`), idempotent recovery (`recoverUnscoredOvers`), and public leaderboard with exact-ID exclusion of the 7 verified legacy `"P2 Tester"` synthetic accounts (`server/test-accounts.ts`). |
| **Fan Chat & Moderation** | Authenticated chat (`5 msgs / 10s / user`), deterministic abuse filter (`422`), Gemini moderation with an independent circuit breaker and bounded deterministic fallback (strictly failing closed with `503 held: true` for ambiguous content or outage), and DB-verified **admin-only single-message chat deletion** (`DELETE /api/matches/:id/chat/:messageId`). |
| **Grounded AI & Strike-Rate Q&A** | Async non-blocking ball commentary queue (`ai_generated`, `ai_cached`, `fallback` badges; cache keys namespaced by `GEMINI_MODEL`; **process-local** `>= 10s` pacing for uncached calls while honoring provider `Retry-After` hints — does **not** skip based on local viewer count so viewers on other instances always receive commentary), **Ask the Match** (deterministic-first intent router with Gemini assisting only on unrecognized phrasing + team/innings-scoped queries, historical **`score_after_over`** reconstruction with explicit all-out-before-boundary messaging, and grounded **`strike_rate`** answers + verified `evidenceSeqs` + prompt-injection pre-guard), **Catch Me Up** recap (`maxRetries: 0`), and **Innings Summary** (60s model-namespaced cache, `maxRetries: 0`). |
| **Split-Origin Hosting** | `src/lib/api.ts` reads `VITE_API_URL` and `VITE_WS_URL` with same-origin fallback for local dev/preview. `vercel.json` serves SPA routes while letting missing `/assets/*`, static file extensions, and `/api/*` return `404`, and attaches baseline security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`). `.node-version` pins Node `22`. |

---

## Demo Access & Login

- **Fan Account (Self-Signup):** Judges and viewers can register directly from the app header (**Sign Up** / **Log In**, backed by `POST /api/auth/signup` and `POST /api/auth/login`). Signup always creates a standard `fan` role (`role: "fan"`).
- **Admin Account (Optional, Backend Env Only):** Admin controls (simulator `start`/`pause`/`step`/`next_run` and single-message chat deletion) require a DB-backed `admin` account configured exclusively through backend environment variables (`ADMIN_EMAIL` and `ADMIN_PASSWORD`). Never commit or hardcode real admin credentials in the repository or frontend.
- **Public Read-Only Access:** Live score, commentary, scorecard, leaderboard, fan chat feed, **Ask the Match**, **Catch Me Up**, and innings summaries work without logging in.

## Judge Walkthrough

1. **Live Score & Feed:** Open the live app (`/` or `/matches/demo`). Watch the active 5-over match advance automatically with real-time WebSocket updates (`LIVE` indicator, score, wickets, overs, and ball-by-ball timeline).
2. **Commentary:** Check the commentary stream beside each delivery. Honest source badges indicate `ai_generated`, `ai_cached`, or deterministic `fallback`.
3. **Scorecard:** Switch to the Scorecard tab to inspect batter runs, balls faced, fours/sixes, strike rates (wides excluded from balls faced), extras, and bowling figures computed deterministically from ball records.
4. **Predictions:** Sign up or log in as a fan, choose the upcoming open over bucket (`0-5`, `6-10`, or `11+`), and submit a prediction before the first delivery locks the over. Once the over completes, points score automatically (`10` exact / `3` adjacent / `0` miss).
5. **Leaderboard:** Open the Leaderboard tab to verify ranked standings (`points DESC, exactHits DESC, userId ASC`). Legacy synthetic `"P2 Tester"` accounts are excluded from public display by exact ID match.
6. **Moderated Fan Chat:** Post a normal cricket message (accepted and broadcast). Try an abusive message (blocked with `422`). If signed in as an admin via backend env config, use the single-message delete control to remove a message (`DELETE /api/matches/:id/chat/:messageId`).
7. **Ask the Match (including Team Filtering, Historical Overs & Strike Rate):** Try grounded queries:
   - `"Who scored the most runs for Bengaluru Blasters?"`
   - `"What was the score after 2 overs?"`
   - `"Who has the highest strike rate?"`
   - `"What is the top batter's strike rate?"`
   - `"What is A. Sharma's strike rate?"`
   - `"Compare the strike rates of A. Sharma and R. Kulkarni"`
   - `"What was Virat Kohli's strike rate in the 2023 IPL?"` (verifies safe out-of-scope refusal)
   Each grounded answer returns deterministic stats and matching `evidenceSeqs`, refusing honestly when a team has not batted yet, a requested over is incomplete, or the query is out of scope.
8. **Catch Me Up:** Use **Catch Me Up** to generate a recap of missed balls and turning points since your last seen sequence number.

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
| `GEMINI_API_KEY` | Yes (for live AI) | Server-side Gemini API key. Never exposed to the frontend. Always used when `NODE_ENV=production`. |
| `TEST_GEMINI_API_KEY` | No (non-prod only) | Optional override used **only** when `NODE_ENV !== 'production'` (e.g. isolated preview). Ignored in production. |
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
npm test                        # Runs offline unit, security, sync, strike-rate, Vercel config, breaker & recovery tests
npm run test:contract           # Runs HTTP/WS contract & security tests against localhost:3000
npm run test:load               # Runs 50-client WS load & reconnect recovery test
```

> **Shared Demo / Production DB Safety Warning:** `tests/phase1-contract.test.ts` and `tests/phase2-contract.test.ts` create synthetic test users, predictions, and chat messages **without deleting them**. **Never** run write-based contract tests against the shared demo or production MongoDB database — run them only against an isolated disposable/staging database. Safe read-only checks are:
> ```bash
> node --test tests/phase3-contract.test.ts tests/phase4-contract.test.ts tests/security.test.ts
> npm run test:load
> ```

---

## REST & WebSocket Contract

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/health` | Public | Returns `{ "status": "ok" }`. |
| `GET /api/system/status` | Public | Non-secret operational state (`db`, `indexesReady`, `replicaSetReady`, `simulatorLeader`, `crossProcessSync`, `configured` booleans, `commentaryQueue` with `pacingScope: "process_local"`, `moderation`). |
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
| `DELETE /api/matches/:id/chat/:messageId` | Admin | Atomically deletes a single chat message and writes a `chatDeletions` tombstone (DB-verified admin role). Broadcasts `chat_deleted` locally and propagates cross-process to all connected instances via Change Streams with polling fallback. |
| `GET /api/matches/:id/commentary` | Public | Recent ball commentary items with `source` (`ai_generated`, `ai_cached`, `fallback`). |
| `POST /api/matches/:id/ask` | Public | Rate-limited (`12 / min / IP`). Deterministic-first intent router (Gemini only assists unrecognized phrasing; supports `score_after_over`, team/innings filters, and `strike_rate`) + deterministic computation + `evidenceSeqs`. |
| `GET /api/matches/:id/recap?since=seq&runId=...` | Public | Rate-limited (`20 / min / IP`). Catch Me Up summary & turning points. |
| `GET /api/matches/:id/summary?innings=1\|2` | Public | Rate-limited (`20 / min / IP`). Innings summary (60s model-namespaced AI cache). |
| `WS /ws?matchId=...&since=seq` | Public (read-only) | Broadcasts `connected`, `ball`, `commentary`, `chat`, `chat_deleted`, `over_scored`, `gap_warning`, `sync_complete`, `error`. |

---

## Security Safeguards

- **Secrets & Startup:** Server-side `process.env` only. Production fails fast if `JWT_SECRET` is missing or `< 32` chars (never falls back to a random secret or logs the secret).
- **Auth & RBAC:** `bcryptjs` (cost 10), HS256 JWTs (`24h`), Bearer tokens kept strictly in React memory (never `localStorage`), DB-backed `requireAdmin` failing closed (`503` when DB unavailable, `403` when demoted/deleted), `ensureAdminAccount` refusing silent role promotion of existing non-admin users, Admin Simulator UI hidden from non-admins.
- **Input & DB Safety:** Strict Zod validation, `SAFE_ID` (`^[a-zA-Z0-9_-]{1,64}$`), `parseSinceParam` (`^\d{1,12}$`), bounded replay queries (`MAX_REPLAY_QUERY = 1000`), parameterized MongoDB driver queries, unique & compound indexes.
- **WebSockets:** Shared origin allowlist on upgrade, `4 KB` max payload, `100` concurrent sockets per IP (`getWsClientIp` reads right-most `x-forwarded-for` hop matching `trust proxy: 1`), bounded `500`-message replay buffer with `gap_warning`, inbound frame guard (closes after 5 unexpected frames).
- **AI Security:** Prompt-injection pre-guard on **Ask the Match**, allowlisted intent enum (LLM never computes stats or `evidenceSeqs`), strict JSON schema + length + HTML + `javascript:`/`data:` + prompt-echo validation, sanitized error labels, bounded retries/timeouts, honest source badges, and fail-closed moderation.

---

## Known Limitations

- **`chatDeletions` Tombstone Retention:** Admin chat deletions record a small tombstone document in `chatDeletions` so `chat_deleted` propagates reliably across all server instances via Change Streams and bounded polling fallback (with deduplication in `server/ws.ts`). The collection does not currently have a TTL index, which keeps auditability intact while growing only by one tiny record per admin deletion.
- **Gemini Free Tier Quota & Process-Local Pacing:** Free Tier keys have strict per-model request quotas. Commentary enforces a **process-local** `>= 10s` pacing cooldown per Node.js instance (`pacingScope: "process_local"` on `GET /api/system/status`) and honors provider `Retry-After` hints on `429`. Because pacing is process-local rather than deployment-wide, overlapping processes during leader failover or rolling restarts could temporarily issue calls independently. Zero-viewer skipping is intentionally NOT enabled so viewers connected to other instances never lose AI commentary. When quota is exhausted, commentary serves labeled deterministic `fallback` lines (cache hits continue serving `ai_cached`), Ask/Recap/Summary short-circuit quickly via the shared cooldown to deterministic grounded answers, and chat moderation uses its independent circuit breaker and bounded local fallback (strictly failing closed with `503 held: true` for ambiguous messages or when fallback is disabled). Upgrade `GEMINI_API_KEY` tier for continuous live AI commentary and moderation.
- **Render Cold Starts:** Free-tier Render instances spin down after inactivity; first request after sleep may briefly return `502` until the server finishes booting (~15s).
- **In-Memory Rate Limiters, Caches & Breakers:** Per-IP/user rate limits, AI commentary caches, commentary pacing, and circuit breakers live in process memory. While live event fan-out now works across multiple instances via MongoDB Change Streams + polling fallback, introducing Redis would be warranted for shared rate limiting, global pacing, distributed caches, and ultra-high-fanout pub/sub.
- **MongoDB Atlas Egress IP:** Replace any temporary `0.0.0.0/0` Atlas Network Access rule with fixed egress IP(s) if moving to a static-IP production host.
- **No Automated Cleanup in Write Contract Tests:** `phase1-contract` and `phase2-contract` leave synthetic users/predictions in the target database. Never run them against the shared demo or production DB.
