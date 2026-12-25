# Krikbuzz Live

*Step away. Catch up. Never miss a ball.*

A mobile-first, real-time cricket match centre with grounded AI commentary, **Ask the Match**, **Catch Me Up** recaps, atomic over predictions, leaderboards, and moderated fan chat.

---

## Architecture Overview

```text
React 19 + Vite + Tailwind CSS (SPA)
   │  REST (HTTPS / JSON)                 │  WebSocket (plain ws /ws)
   ▼                                      ▼
Express 4 API Server (server.ts) ─── WS Gateway (server/ws.ts)
   │  • Auth & RBAC (server/auth.ts)      ▲  • Room fan-out (matchId)
   │  • Predictions (server/predictions)  │  • Buffer-drain-to-live replay
   │  • Fan Chat (server/chat.ts)         │  • Origin, payload & spoof guards
   │  • Grounded AI (ask, recap, G2)      │
   │                                      │ publish strictly AFTER tx commit
   ▼                                      │
MongoDB Atlas (mongodb driver) ◄──── Match Engine (server/engine.ts)
   • users, matches, balls, overs         • Single-writer queue per matchId
   • predictions, chatMessages            • Transactional over lock before ball 1
   • commentary (unique indexes)          • Retention pruning across loop runs
                                          │
                                          ▼ (async microtask, NEVER blocks feed)
                                    Commentary Worker (server/commentary.ts)
                                          │
                                          ▼ (server-side only, timeout + retry)
                                    Gemini Interactions API (gemini-helium)
```

> **Note:** Redis horizontal scaling (G1) is intentionally deferred until after Phase 5 deployment hardening.

---

## Core Features

| Phase | Features |
|---|---|
| **Phase 1** | Pure cricket scoring engine (`shared/cricket.ts`), single-writer MongoDB simulator (`demo` 5-over match), transactional ball writes, plain `/ws` live gateway with reconnect replay (`since=seq`), gap warnings, JWT auth & DB-backed admin RBAC, mobile-first broadcast scoreboard & Live Ball Feed. |
| **Phase 2** | Atomic over-run predictions (`0-5`, `6-10`, `11+`), transactional lock before first ball (including wides & no-balls), idempotent `bulkWrite` scoring (`10` exact / `3` adjacent / `0` miss), deterministic leaderboard, live moderated fan chat (`5 msgs / 10s / user`, fail-closed production moderation when Gemini is unconfigured). |
| **Phase 3** | Async non-blocking commentary queue (`ai_generated`, `ai_cached`, `fallback` labels; ball-only cache key), grounded **Ask the Match** (intent-enum router + deterministic computation + verified `evidenceSeqs` + prompt-injection guard), **Catch Me Up** recap (rollover, innings crossing, truncation, tappable turning points), and **G2 Innings Summary** (with bounded 60s cache & incomplete-innings support). |
| **Phase 4** | Consolidated audit, compound MongoDB indexes, N+1 removal in match summaries, `bulkWrite` prediction scoring, bounded WS replay buffer & safe proxy IP handling, login timing-safe dummy check, WAI-ARIA tab focus management & mobile responsiveness, cross-phase integration & reliability tests, and documentation. |

---

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env` or secrets):

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | No (default `3000`) | HTTP + WebSocket listen port. |
| `MONGODB_URI` | Yes (for live DB) | MongoDB Atlas connection string. Transactions require a replica set / Atlas cluster. |
| `MONGODB_DB_NAME` | No (default `krikbuzz_live`) | Target database name. |
| `JWT_SECRET` | Yes (prod) | Signing secret (min 16 chars) for HS256 JWTs. Falls back to an ephemeral in-memory secret in dev only. |
| `ADMIN_EMAIL` | Yes (for admin) | Email for seeded admin account (`ensureAdminAccount`). |
| `ADMIN_PASSWORD` | Yes (for admin) | Password for seeded admin account (use 8+ chars). |
| `GEMINI_API_KEY` | Yes (for AI) | Server-side Gemini API key. Never exposed to the frontend. |
| `CORS_ORIGIN` | No | Comma-separated additional allowed origins for HTTP CORS and WS upgrades. |
| `APP_URL` | No | Hosted app URL automatically trusted by origin checks. |
| `MODERATION_MODE` | No (`auto`) | `auto` (rules + Gemini), `rules_only`, or `down` (fails closed with HTTP `503`). |
| `AI_MODE` | No (`auto`) | `auto` or `off` (uses honest deterministic fallbacks). |
| `AI_COMMENTARY_CACHE` | No (`true`) | Reuse validated AI commentary lines across identical single-ball outcomes. |
| `AI_TIMEOUT_MS` | No (`6500`) | Per-call timeout for Gemini requests (clamped `500–15000`; raised from `4000` after observing `3.1–3.5s` live `gemini-helium` latency). |
| `AI_COMMENTARY_COOLDOWN_MS` | No (`60000`) | Initial exponential-backoff cooldown (clamped `5000–3600000`) when background commentary hits Gemini `429` or repeated timeouts. |
| `SIM_INTERVAL_MS` | No (`2500`) | Simulator interval in ms (clamped `500–3000`). |
| `RETENTION_KEEP_RUNS` | No (`2`) | Completed loop runs retained alongside the active run. |

---

## Local Setup & Commands

```bash
npm install
npm run dev            # Runs Express + WS /ws + Vite middleware on PORT (default 3000)
npm run build          # Builds production frontend into dist/
NODE_ENV=production npm start   # Runs server.ts natively on Node 22 strip-types
npm run lint           # TypeScript strict check (tsc --noEmit)
npm test               # Runs Phase 1–4 unit & cross-phase tests (no MongoDB required)
npm run test:contract  # Runs HTTP/WS contract & security tests against localhost:3000
npm run test:load      # Runs 50-client WS load & reconnect recovery test (requires MongoDB)
```

> **Note:** Live DB/WS contract tests inside `phase1-contract.test.ts`, `phase2-contract.test.ts`, `phase3-contract.test.ts`, and `ws-load.test.ts` cleanly skip when `MONGODB_URI` is not configured.

---

## REST & WebSocket Contract

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/health` | Public | Returns `{ "status": "ok" }`. |
| `GET /api/system/status` | Public | Non-secret operational state (`db`, `indexesReady`, `replicaSetReady`, `configured` booleans, queue stats). |
| `POST /api/auth/signup` | Public | Rate-limited (`10 / 15m / IP`). Always creates `role: "fan"`. |
| `POST /api/auth/login` | Public | Rate-limited (`10 / 15m / IP+email`). Uses dummy bcrypt compare when email is absent. |
| `GET /api/auth/me` | Bearer | Returns current user (never password hash). |
| `GET /api/matches` | Public | Returns match summaries with replayed scorecards (single batched query). |
| `GET /api/matches/:id/balls?since=seq` | Public | Returns deliveries strictly greater than `since` plus `truncated` flag. |
| `POST /api/matches/:id/simulate` | Admin | Actions: `start`, `pause`, `step`, `next_run`, `custom_ball`. DB-verified role. |
| `GET /api/matches/:id/overs` | Public | Returns `open` / `locked` / `scored` over states for the active run. |
| `POST /api/matches/:id/predictions` | Bearer | Atomic transactional prediction insert serialized against over lock. |
| `GET /api/matches/:id/predictions/me` | Bearer | Authenticated fan's predictions. |
| `GET /api/matches/:id/leaderboard` | Public | Ranked standings (`points DESC, exactHits DESC, userId ASC`). No email/hash exposed. |
| `GET /api/matches/:id/chat?limit=50` | Public | Recent accepted fan chat messages. |
| `POST /api/matches/:id/chat` | Bearer | Rate-limited (`5 / 10s / user`). Moderated before save/broadcast (`422` reject, `503` held). |
| `GET /api/matches/:id/commentary` | Public | Recent ball commentary items with `source` (`ai_generated`, `ai_cached`, `fallback`). |
| `POST /api/matches/:id/ask` | Public | Rate-limited (`12 / min / IP`). Intent-enum router + deterministic computation + `evidenceSeqs`. |
| `GET /api/matches/:id/recap?since=seq&runId=...` | Public | Rate-limited (`20 / min / IP`). Catch Me Up summary & turning points. |
| `GET /api/matches/:id/summary?innings=1\|2` | Public | Rate-limited (`20 / min / IP`). G2 innings summary (60s AI cache). |
| `WS /ws?matchId=...&since=seq` | Public (read-only) | Broadcasts `connected`, `ball`, `commentary`, `chat`, `over_scored`, `gap_warning`, `sync_complete`, `error`. |

---

## Security Safeguards

- **Secrets:** Server-side `process.env` only; zero keys or DB credentials in frontend bundles or logs.
- **Auth & RBAC:** `bcryptjs` (cost 10), HS256 JWTs (`24h`), Bearer tokens held strictly in React memory (never `localStorage`), DB-backed `requireAdmin` check on every admin action, dummy password compare on unknown login emails.
- **Input & DB Safety:** Strict Zod validation on bodies, regex `SAFE_ID` (`^[a-zA-Z0-9_-]{1,64}$`) and `parseSinceParam` (`^\d{1,12}$`) on routes, parameterized MongoDB driver queries, unique compound indexes, field projections excluding `_id`, `passwordHash`, `email` (public views), and `cacheKey`.
- **WebSockets:** Shared origin allowlist on upgrade, `4 KB` max payload, `100` concurrent sockets per IP (`getWsClientIp` honors right-most `x-forwarded-for` hop), bounded `500`-message replay buffer with overflow `gap_warning`, read-only inbound frame guard (closes after 5 unexpected frames).
- **AI Security:** Prompt-injection pre-guard on **Ask the Match**, allowlisted intent enum (LLM never computes stats or evidence sequence numbers), strict JSON schema + length + HTML + `javascript:`/`data:` + prompt-echo validation on all AI text, sanitized error labels, bounded retries/timeouts, and explicit source badges.
- **Frontend Safety:** Safe React text rendering everywhere (no `dangerouslySetInnerHTML`, `innerHTML`, `eval`), `localStorage` restricted strictly to validated non-sensitive match cursor `{ runId, seq }`.

---

## AI Usage Log (Phases 1–4)

| Phase | How AI / LLM Assistance Was Used | Verification & Human Responsibility |
|---|---|---|
| **Phase 1** | Assisted with designing the pure cricket scoring rules (`shared/cricket.ts`), single-writer MongoDB simulator, plain `ws` reconnect buffer-drain-to-live handoff, and initial React scoreboard scaffold. | Pure rule unit tests (`tests/cricket.test.ts`), auth RBAC guards, and Node 22 strip-types checks executed and verified. |
| **Phase 2** | Assisted with transactional prediction locking, idempotent scoring, leaderboard aggregation, sliding-window chat rate limiter, and Gemini-backed chat moderation (`gemini-helium`) with fail-closed production handling. | Unit tests (`tests/phase2.test.ts`) and security review fixes (signup throttle, DB-backed `requireAdmin`, WS origin/payload/spoof guards, header hardening) executed and verified. |
| **Phase 3** | Assisted with building `server/gemini.ts` (timeout/retry/error sanitizer), async non-blocking commentary worker (`server/commentary.ts`), intent-routed grounded **Ask the Match** (`server/ask.ts`), **Catch Me Up** & **G2 Innings Summary** (`server/recap.ts`), and Phase 3 UI components. | Caught and fixed synchronous queue-drain deduplication bug, added `javascript:`/`data:` output validation, tightened `since` parsing, and verified 21/21 unit tests (`tests/phase3.test.ts`). |
| **Phase 4** | Assisted with consolidated code audit, adding 3 missing MongoDB compound indexes, removing N+1 summary queries, switching prediction scoring to `bulkWrite`, capping WS replay buffers, hardening proxy IP lookup, timing-safe login fallback, 60s G2 summary cache, mobile-first & WAI-ARIA polish, cross-phase integration tests (`tests/phase4.test.ts`, `tests/phase4-contract.test.ts`), and this README. | All unit tests (`25/25`), executed contract tests (`12/12`, 3 MongoDB-skipped), `tsc --noEmit`, `vite build`, and `bun audit` verified before completion. |
| **Phase 5 (Pre-flight)** | Assisted with pre-deployment secret audit (scrubbed accidental credential in `.env.example`), added MongoDB replica-set transaction detection (`replicaSetReady`), raised `AI_TIMEOUT_MS` default to `6500ms` based on live Gemini measurements, built `tests/ws-load.test.ts`, and ran `NODE_ENV=production` + live Gemini smoke checks. | Production boot, graceful `SIGTERM`, static SPA serving, clean logs, `bun audit` (0 vulns), and live Gemini calls verified. **MongoDB Atlas tests and 50-client WS load test are pending secret configuration.** |

---

## Known Limitations & Phase 5 Deployment Checklist

- **MongoDB Atlas Secrets Required (Blocker):** `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` must be set via **Settings → Secrets** (never committed to `.env.example`). Because `MONGODB_URI` is not yet configured in this runtime, `phase1-contract.test.ts`, `phase2-contract.test.ts`, `phase3-contract.test.ts`, and `ws-load.test.ts` are currently skipped — **do not declare production-ready until those run and pass.**
- **Password Rotation Reminder:** A database connection string with embedded credentials was previously pasted into `.env.example` and has been scrubbed; rotate that MongoDB Atlas user password before setting `MONGODB_URI` (and URL-encode special characters like `@` as `%40`).
- **Deployment Steps Once Secrets Are Set:**
  1. Set `MONGODB_URI`, `MONGODB_DB_NAME`, `JWT_SECRET` (32+ random bytes), `ADMIN_EMAIL`, and `ADMIN_PASSWORD` (8+ chars) in server-side secrets.
  2. Restart/deploy and verify `GET /api/system/status` reports `db: "connected"`, `indexesReady: true`, and `replicaSetReady: true`.
  3. Run `npm run test:contract` and `npm run test:load` against the live server / public URL and record actual p50/p95/p99/max latency, missed events, duplicates, and reconnect recovery.
- **Horizontal Scaling (G1):** Rate limiters, commentary/summary in-memory caches, and single-writer match queues are currently single-instance. Multi-instance Redis pub/sub and leader leases are deferred bonus work (G1).
