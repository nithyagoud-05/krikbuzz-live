# Krikbuzz Live — Architecture

Krikbuzz Live is a real-time simulated cricket broadcast, scoring, prediction, fan chat, and grounded Q&A platform built with React + Vite on the frontend and Express + WebSocket + MongoDB Atlas + Gemini API on the backend.

## High-Level Topology

```text
Browser (React 19 + Vite + Tailwind v4)
  ├── Static SPA hosted on Vercel (https://krikbuzz-live-gamma-ten.vercel.app/)
  ├── REST calls (credentials: 'include') ──► Express API on Render (/api/*)
  └── WebSocket (/ws) with seq replay     ──► ws gateway on Render
                                                ├── MongoDB Atlas (replica set transactions)
                                                └── Gemini API (commentary, Ask router, chat moderation)
```

### Deployment & Routing Note (`vercel.json`)
`vercel.json` currently rewrites `/(.*)` to `/index.html` for SPA client-side routing. Because of this rewrite, requesting `/api/health` on the **Vercel** domain returns `200 text/html` (`index.html`), whereas the live backend health check sits on **Render** (`https://krikbuzz-live-aa9x.onrender.com/api/health`, returning `200 {"status":"ok"}`). The frontend reads `VITE_API_URL` / `VITE_WS_URL` via `src/lib/api.ts` and connects directly to the Render backend.

## Frontend Architecture (`/src`)

- **Hybrid Light/Dark Editorial Visual System (`src/index.css`)**
  - Light reading canvas (`#f6f7f4`), white surfaces (`#ffffff`), crisp hairlines (`#e3e6e0`), dark navy broadcast stage (`#0b1220`), high-contrast lime accent (`#c6f135` on navy, `#3f6212` AA lime-ink on light surfaces), and typography floor of `text-xs` (12px).
- **Primary Views (`src/App.tsx` + `/src/components`)**
  - **Feed**: Compact dark-navy hero banner with live scorecard overlay, editorial ball-by-ball commentary stream with pagination ("Load older deliveries", 20 per page), and match pulse right rail.
  - **Scorecard (`ScorecardView.tsx`)**: Sticky dark-navy score strip + sunlit daylight pitch header, batting/bowling tables, over-by-over grid, and `SummaryCard.tsx`.
  - **Predict (`PredictPanel.tsx`)**: Golden-hour bowler banner, upcoming-over run-bucket prediction cards (`0-5`, `6-10`, `11+`), synced to server-computed `nextPermittedOver` and `runId`.
  - **Chat (`ChatPanel.tsx`)**: Stadium crowd banner, live fan chat room, and distinct inline notices for `503` (held, not posted, optional `retryAfterSec`), `422` (abusive content rejected), and `429` (rate limit). Preserves unsent drafts and uses manual retry only.
  - **Ask (`AskPanel.tsx`)**: Night stadium desk banner + bright grounded answer cards clearly distinguishing verified live-match answers from refused historical/out-of-scope questions.
  - **Ranks (`LeaderboardPanel.tsx`)**: Celebration banner + championship standings table using standard competition ranking (`1, 1, 1, 4`), `Tied` markers, and short ID disambiguation for duplicate display names.
  - **Catch Me Up (`RecapCard.tsx`)**: Accessible mobile slide-up bottom sheet / desktop centered dialog with Escape dismissal, backdrop close, body scroll lock, focus trap, and focus restoration.
  - **Account (`AccountDrawer.tsx`)**: Slide-over auth drawer reflecting verified server session state (`checking`, `authenticated`, `unauthenticated`, `unavailable`) and admin simulation controls.

## Shared Domain Layer (`/shared/cricket.ts`)

Pure TypeScript cricket logic shared identically between backend and frontend:
- `buildScorecard()` — pure deterministic replay from immutable `BallDoc[]` records.
- `getDeliveryPosition()`, `isLegalDelivery()`, `isBallFaced()`, `isBowlerWicket()`, `bowlerRunsForBall()`, `shouldRotateForRuns()`, `formatOvers()`, `formatDismissal()`.
- `getOverBucket()`, `scorePredictionBucket()`, `rankLeaderboardRows()` (standard competition ranking).
- `getNextPermittedPredictionTarget()` — pure rule computing the single upcoming over allowed for prediction locking (never past, current-started, or far-future overs).
- `findTurningPoints()` — identifies wickets, big overs, and chase inflection points.

## Backend Architecture (`/server`)

- **Startup & Env Validation (`server/env.ts`, `server.ts`)**
  - Fail-fast in `NODE_ENV=production` if `JWT_SECRET` is missing or shorter than 32 characters (no random fallback in production).
- **MongoDB Atlas Collections & Indexes (`server/db.ts`)**
  - `users`: unique `email`, unique `id`, `role` (`fan` | `admin`), `tokenVersion`, optional `isTestAccount`.
  - `matches`: unique `id`, teams, lineups, bowlers, `maxOvers`, `wicketsLimit`, `simState`.
  - `balls`: unique `(matchId, seq)`, index `(matchId, runId, seq)` — immutable delivery log.
  - `overs`: unique `(matchId, runId, innings, over)`, status `open` | `locked` | `scored`.
  - `predictions`: unique `(userId, matchId, runId, innings, over)`, indexes for scoring and leaderboard aggregation.
  - `chatMessages`: index `(matchId, createdAt desc)`.
  - `commentary`: unique `(matchId, runId, seq)`, cache index `(cacheKey, source)`.
- **Authentication & Authorization (`server/auth.ts`, `server/routes.ts`)**
  - Password hashing with `bcryptjs`; JWT signed with `JWT_SECRET` and verified alongside `tokenVersion` for revocation.
  - Cross-origin session persistence via `HttpOnly; Secure; SameSite=None; Partitioned` cookie (`krikbuzz_session`), CSRF protection on state-changing requests, `GET /api/auth/me` session verification, `POST /api/auth/logout`, and server-enforced RBAC for admin endpoints.
- **Simulation & Recovery (`server/engine.ts`, `server/predictions.ts`)**
  - Tick loop persists deliveries inside MongoDB replica set transactions and broadcasts via WebSocket (`server/ws.ts`) with sequence replay and gap detection.
  - Cross-process simulator leadership (`server/lease.ts`) uses an atomic `simLease` subdocument on `matches` (`ownerId`, monotonically increasing `fencingToken`, `leaseUntilMs`, 10s TTL). Only the lease holder runs ticks; commits inside `generateNextBall()` are fenced atomically so stale leaders roll back cleanly on `StaleLeaseError`. Graceful shutdown releases only the current process's own lease while preserving `fencingToken`.
  - Predictions strictly validate `runId` (returning `409` on stale run) and `nextPermittedOver` (returning `409` if out of window) inside a transaction.
  - Idempotent startup recovery sweep (`recoverUnscoredLockedOvers`) detects any locked overs whose final delivery is committed and scores them safely without double-scoring.
  - Public leaderboard excludes the seven exact known contract-test UUIDs (`server/test-accounts.ts` → `VERIFIED_P2_TEST_USER_IDS`) server-side in `$match` and before ranking (never by display name or email pattern and without modifying DB records), excludes accounts flagged `isTestAccount: true` in production, and defensively deduplicates per `(userId, runId, innings, over)`.
- **Gemini Integrations & Shared Quota Cooldown (`server/gemini.ts`, `server/ask.ts`, `server/chat.ts`)**
  - **Shared Quota Cooldown (`server/gemini.ts`)**: When commentary or Ask calls hit HTTP `429` / quota exhaustion, `recordGeminiQuotaHit()` honors provider `Retry-After` / `retryDelay` hints and trips an exponential backoff cooldown for those callers. Chat moderation maintains its own independent circuit breaker (`server/chat.ts`) so background commentary `429`s never lock out fan chat.
  - **Grounded Ask (`server/ask.ts`)**: Prompt-injection guard and `detectHistoricalOrExternalQuestion()` run before Gemini intent routing. Gemini only selects an allowlisted intent enum; all numerical answers and `evidenceSeqs` are computed deterministically from stored `balls`.
  - **Resilient Fail-Closed Chat Moderation (`server/chat.ts`, `server/chat-moderation.ts`)**: Enforces length (`300` chars), sliding-window rate limit (`5` messages / `10s` per user → `429`), repeated/duplicate spam limit (`2` identical repeats / `30s` → `429`), text normalization (NFKC, invisible/bidi stripping, diacritics, homoglyphs, leetspeak, split-letter and repeat collapsing), and an independent moderation circuit breaker (`15s` base backoff, provider `Retry-After` support, single `half_open` probe recovery). During Gemini `429`/outage/cooldown, the deterministic local moderation fallback rejects clear abuse/threats/harassment/slurs/spam (`422`), allows only clearly safe messages (`201`, `moderationSource: 'local_fallback'`), and holds ambiguous/spoofed/masked messages (`503`, `held: true`). When no safe fallback is available (`MODERATION_MODE=down` or `allowLocalFallback: false`), moderation strictly fails closed (`503`, `held: true`).

## REST API Surface (`/api/*`)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Liveness probe (`{ status: 'ok' }`) |
| `GET` | `/api/system/status` | Public | DB readiness, WS client count, sim/lease status, commentary queue, moderation status |
| `POST` | `/api/auth/signup` | Public | Create fan account & issue session |
| `POST` | `/api/auth/login` | Public | Authenticate & issue session cookie |
| `POST` | `/api/auth/logout` | Session | Clear session cookie |
| `GET` | `/api/auth/me` | Session | Verify and return current user profile |
| `GET` | `/api/matches` | Public | List matches |
| `GET` | `/api/matches/:id` | Public | Match details & summary |
| `GET` | `/api/matches/:id/balls` | Public | Delivery history (supports replay) |
| `POST` | `/api/matches/:id/simulate` | Admin | Start / pause / step / reset simulator |
| `GET` | `/api/matches/:id/overs` | Public | Over statuses + `nextPermittedOver` |
| `POST` | `/api/matches/:id/predictions` | Session | Submit prediction for `nextPermittedOver` |
| `GET` | `/api/matches/:id/predictions/me` | Session | Current user's predictions |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked leaderboard (7 exact test UUIDs + `isTestAccount` excluded) |
| `GET` | `/api/matches/:id/chat` | Public | Recent moderated chat messages |
| `POST` | `/api/matches/:id/chat` | Session | Rate-limited, fail-closed moderated chat post (`moderationSource`) |
| `GET` | `/api/matches/:id/commentary` | Public | Cached/generated ball commentary |
| `POST` | `/api/matches/:id/ask` | Public | Guarded, grounded match Q&A |
| `GET` | `/api/matches/:id/recap` | Public | Catch Me Up recap |
| `GET` | `/api/matches/:id/summary` | Public | Innings/match summary card data |

## Known Free-Tier & Operational Constraints

- **Render Free Tier**: Cold starts can briefly delay the initial REST/WS connection after idle periods.
- **In-Memory Rate Limits & Quota Cooldowns**: Chat burst/duplicate rate limits and Gemini circuit breakers live in process memory (single-instance deployment).
- **Gemini Free/Low-Quota Limits**: Under `429` exhaustion, chat moderation switches to its independent deterministic local fallback (allowing clearly safe messages, rejecting abuse/spam, and holding ambiguous messages), commentary falls back gracefully, and Ask falls back to deterministic intent routing.
- **Vercel Proxy Rewrite**: Because `vercel.json` rewrites all paths to `/index.html`, backend health and API calls must target the Render backend origin (`VITE_API_URL`) rather than the Vercel origin.
