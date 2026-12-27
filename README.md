# Krikbuzz Live

**Step away. Catch up. Never miss a ball.**

A full-stack, real-time cricket match centre engineered around transactional data integrity, deterministic cricket scoring, resilient WebSocket replay, and evidence-backed AI features — **Ask the Match**, **Catch Me Up** recaps, async AI commentary, atomic over predictions, ranked leaderboards, and fail-closed moderated fan chat.

## 🔐 Judge Demo Credentials

- **Live Application:** https://krikbuzz-live-gamma-ten.vercel.app/
- **Admin Email:** Provided separately through the hackathon submission.
- **Admin Password:** Provided separately through the hackathon submission.
- **Access Level:** Administrator.

> Judges can use these credentials to sign in and explore the application's protected administrator functionality (such as live simulator controls and single-message chat deletion). Actual credentials are intentionally excluded from this public README.

[![Live Frontend](https://img.shields.io/badge/Frontend-Vercel-0b1220?style=flat-square&logo=vercel)](https://krikbuzz-live-gamma-ten.vercel.app/)
[![Live Backend](https://img.shields.io/badge/Backend-Render-0b1220?style=flat-square&logo=render)](https://krikbuzz-live-aa9x.onrender.com/api/health)
[![GitHub CI](https://img.shields.io/badge/CI-Passing-3f6212?style=flat-square&logo=github)](https://github.com/nithyagoud-05/krikbuzz-live/actions)
[![Node 22](https://img.shields.io/badge/Node-22-339933?style=flat-square&logo=node.js)](.node-version)

> **Quick Navigation for Evaluators:** [Executive Summary](#executive-summary) · [Architecture](#system-architecture) · [Key Differentiators](#key-differentiating-features) · [Judge Demo Guide](#demo-instructions-for-judges) · [Verification & Tests](#testing-and-quality-assurance) · [Known Limitations](#known-limitations-and-future-roadmap) · [Rubric Mapping](#evaluation-criteria-mapping)

---

## Live Links & Repository

| Resource | URL | Status |
|---|---|---|
| **Live Web App (Vercel)** | https://krikbuzz-live-gamma-ten.vercel.app/ | Verified live (`200 OK`, SPA + security headers) |
| **Live API & WS Backend (Render)** | https://krikbuzz-live-aa9x.onrender.com | Verified live (`/api/health` -> `{"status":"ok"}`, `wss://.../ws`) |
| **Source Repository** | https://github.com/nithyagoud-05/krikbuzz-live | `main` (`bc02c13553f3`), CI passing (`#52145280995`) |
| **Database** | MongoDB Atlas (replica set) | Connected live with transactions, indexes & Change Streams |

*(Note: Free-tier Render instances sleep after inactivity; the first request after idle may take ~15 seconds to wake up.)*

---

## Executive Summary

Krikbuzz Live demonstrates how to build a **trustworthy live sports application** where real-time streaming, competitive game mechanics, and generative AI coexist without sacrificing accuracy, concurrency safety, or availability.

Instead of treating an LLM as the source of truth or relying on fragile in-memory state, Krikbuzz Live separates responsibilities cleanly:

1. **Pure deterministic domain layer (`shared/cricket.ts`)** computes every run, wicket, strike rate, economy rate, over bucket, prediction score, and turning point directly from an immutable delivery log (`balls`).
2. **Transactional, leader-fenced engine (`server/engine.ts`, `server/lease.ts`)** persists deliveries, locks prediction overs before ball 1, and distributes live events across processes via MongoDB Change Streams with automatic bounded polling fallback (`server/cross-process-sync.ts`) — requiring no Redis or paid message broker.
3. **Grounded, fault-tolerant AI (`server/ask.ts`, `server/commentary.ts`, `server/recap.ts`, `server/chat-moderation.ts`)** routes questions deterministically first, cites verifiable delivery sequence IDs (`evidenceSeqs`), isolates chat moderation from commentary quota outages, labels every commentary source honestly (`ai_generated`, `ai_cached`, `fallback`), and degrades gracefully when Gemini is rate-limited or disabled.

---

## Problem Statement

Modern live sports experiences break down in four predictable ways:

1. **Missed moments & fragile streams:** Fans switch tabs, drop onto mobile networks, or refresh mid-over. Simple push streams lose deliveries during disconnects or duplicate events on reconnect.
2. **Race conditions in interactive play:** Live prediction games become unfair if a user can lock a pick after an over has started, or if an over closes without scoring every submitted prediction reliably.
3. **Hallucinated sports AI:** Wrapping a raw LLM around live match chat or Q&A routinely invents scores, confuses batting teams, mixes in historical trivia, or fabricates player strike rates.
4. **Cascading third-party outages & abuse:** Calling an LLM synchronously inside a live ball loop stalls the scoreboard on `429` rate limits, exhausts free-tier quotas, and can accidentally disable fan chat moderation alongside commentary.

These failures matter because sports fans judge an app within seconds on **accuracy, responsiveness, fairness, and trust**.

---

## Our Solution

Krikbuzz Live treats the **immutable ball-by-ball MongoDB log** as the single source of truth for every surface in the app:

- **Reconnection-safe live feed:** Every delivery carries a strictly increasing `seq` number. Reconnecting clients pass `?since=<seq>` to replay missed balls, transition seamlessly from buffered replay to live events, and surface explicit truncation warnings if older loop runs were pruned.
- **Race-free predictions & leaderboard:** Overs lock transactionally inside MongoDB before their first delivery (including wides and no-balls). Completed overs score predictions via `bulkWrite` before marking the over `scored`, backed by idempotent startup and retry recovery.
- **Grounded cricket intelligence:** **Ask the Match** validates safety and scope, runs a deterministic-first intent router (using Gemini only to interpret unrecognized phrasing), computes every stat in TypeScript, and returns matching `evidenceSeqs` (with explicit truncation disclosure when history exceeds 60 deliveries).
- **Non-blocking, honest AI:** Ball commentary executes asynchronously outside the ball write path with model-namespaced caching, process-local pacing (`>= 10s`), exponential backoff circuit breaking, and transparent source badges. Chat moderation runs on an **independent circuit breaker** and strictly fails closed (`503 held: true`) rather than letting abusive or ambiguous content slip through.

---

## Key Differentiating Features

| Capability | What Makes It Different | Verified Implementation |
|---|---|---|
| **Deterministic-First Ask the Match** | LLM never computes numbers or invents `evidenceSeqs`. Confident rule-based intents cannot be overridden by Gemini; team filters resolve against actual scorecard `battingTeam`/`bowlingTeam` rather than assuming `teams[0]` bats first. | `server/ask.ts`, `tests/ask-correctness.test.ts`, `tests/ask-strike-rate.test.ts` |
| **Auditable Historical Reconstruction** | Answers `"What was the score after N overs?"` from deliveries up to the exact legal boundary, detects all-out-before-boundary innings honestly, and emits `AskEvidenceMeta` (`totalCount`, `citedCount`, `truncated`, `range`) when sequence citations exceed `60`. | `server/ask.ts`, `shared/cricket.ts` |
| **Leader-Fenced Cross-Process Sync** | Single-leader simulator lease with monotonically increasing `fencingToken` (`server/lease.ts`) plus MongoDB Change Streams with resume tokens and bounded overlapping polling fallback (`server/cross-process-sync.ts`) — zero Redis dependency. | `server/lease.ts`, `server/cross-process-sync.ts`, `tests/sim-lease.test.ts`, `tests/cross-process-sync.test.ts` |
| **Atomic Over Locking & Recovery** | Transactional lock before ball 1 prevents late picks; `recoverUnscoredOvers` catches any locked over whose final ball committed before a crash or transient error without double-scoring. | `server/predictions.ts`, `server/engine.ts`, `tests/phase5-recovery.test.ts` |
| **Isolated Circuit Breakers** | Background commentary `429` exhaustion trips only the commentary/quota breaker; fan chat moderation uses its own independent breaker (`15s` base backoff, single `half_open` probe) and fail-closed deterministic fallback. | `server/commentary.ts`, `server/chat.ts`, `server/chat-moderation.ts`, `tests/phase5-breaker.test.ts` |
| **Hardened Split-Origin Auth** | `HttpOnly; Secure; SameSite=None; Partitioned` cookie (`krikbuzz_session`) with `X-Requested-With` CSRF guard, DB-verified `tokenVersion` revocation, dummy bcrypt timing equalization, and fail-fast `JWT_SECRET` length enforcement in production. | `server/auth.ts`, `server/env.ts`, `src/lib/api.ts`, `tests/auth-persistence.test.ts` |

---

## Detailed Features & User Workflows

### 1. Live Match Centre & Ball-by-Ball Feed
- **Workflow:** Open `/` (no login required). The frontend connects to `GET /api/matches` and opens `wss://.../ws?matchId=demo&since=<lastSeq>`.
- **Experience:** Compact dark-navy broadcast hero stage displaying live score, wickets, overs, current batters/bowler, and status (`live`, `innings_break`, `completed`). Deliveries stream in real time with paginated history (*Load older deliveries*, 20 per page) and live commentary source badges (`ai_generated`, `ai_cached`, `fallback`).
- **Simulation:** The demo match (`Mumbai Mariners vs Bengaluru Blasters`, 5 overs per innings, 10-wicket limit) loops continuously with retention pruning (`RETENTION_KEEP_RUNS=2`) so judges always see live action without erasing prediction history or fan chat.

### 2. Full Scorecard & Innings Summary
- **Workflow:** Switch to the **Scorecard** tab (`src/components/ScorecardView.tsx`, `src/components/SummaryCard.tsx`).
- **Experience:** Batting tables (runs, balls faced excluding wides, 4s, 6s, strike rate, exact dismissal string), bowling figures (legal overs, runs conceded excluding byes/leg-byes, wickets excluding run-outs/obstructing/retired-out, wides, no-balls, economy), extras breakdown, over-by-over summary grid, and an innings summary card backed by a 60-second model-namespaced AI cache.

### 3. Atomic Over Predictions & Ranked Leaderboard
- **Workflow:** Sign up or log in from the **Account** drawer -> open **Predict** (`src/components/PredictPanel.tsx`) -> pick a run bucket (`0-5`, `6-10`, or `11+`) for the server-computed `nextPermittedOver` before its first delivery -> watch results score automatically on over completion -> check **Ranks** (`src/components/LeaderboardPanel.tsx`).
- **Scoring Rules (`shared/cricket.ts`):**
  - **Exact bucket match:** `10` points (`exactHit: true`)
  - **Adjacent bucket match** (`0-5` <-> `6-10` or `6-10` <-> `11+`): `3` points
  - **Non-adjacent miss** (`0-5` vs `11+`): `0` points
- **Leaderboard Ranking:** Standard competition ranking (`1, 1, 1, 4`) ordered by `points DESC, exactHits DESC, userId ASC`, with `Tied` indicators and short ID disambiguation for duplicate display names. Seven verified legacy synthetic contract-test UUIDs (`server/test-accounts.ts`) and accounts flagged `isTestAccount: true` are excluded server-side without mutating historical records.

### 4. Moderated Fan Chat & Admin Deletion
- **Workflow:** Log in -> open **Chat** (`src/components/ChatPanel.tsx`) -> post a message (max 300 chars; rate-limited to `5 msgs / 10s / user` and `2 identical repeats / 30s`).
- **Moderation Pipeline (`server/chat.ts`, `server/chat-moderation.ts`):**
  1. Text normalization (NFKC, invisible/bidi stripping, diacritic folding, homoglyph mapping, leetspeak, split-letter and repeat collapsing).
  2. Deterministic abuse/threat/harassment/slur/spam screening (`422` reject).
  3. Gemini contextual moderation when `MODERATION_MODE=auto` and circuit is closed.
  4. On Gemini `429`/outage/cooldown: independent deterministic local fallback allows only clearly safe messages (`201`, `moderationSource: 'local_fallback'`), rejects clear abuse (`422`), and holds ambiguous/masked content (`503`, `held: true`). When `MODERATION_MODE=down`, moderation strictly fails closed (`503`, `held: true`).
  5. Drafts are preserved in the UI for manual retry on `429`/`503`.
- **Admin Single-Message Deletion:** DB-verified admins can delete a message (`DELETE /api/matches/:id/chat/:messageId`), atomically writing a `chatDeletions` tombstone and broadcasting `chat_deleted` across instances via Change Streams / polling fallback.

### 5. Ask the Match (Grounded Q&A)
- **Workflow:** Open **Ask** (`src/components/AskPanel.tsx`) -> submit any natural-language cricket question (no login required, rate-limited `12 / min / IP`).
- **Output:** Returns structured `{ answer, intent, refused, evidenceSeqs, evidence?, source, routerSource }` — distinguishing computed live-match answers from safe refusals (out-of-scope historical years/tournaments, prompt injection, incomplete overs, or teams that have not batted yet).

### 6. Catch Me Up Recaps
- **Workflow:** Open **Catch Me Up** (`src/components/RecapCard.tsx`, accessible modal/bottom sheet with Escape close, backdrop close, scroll lock, focus trap, and focus restoration).
- **Experience:** Summarizes missed balls since the viewer's persisted `localStorage` cursor (`runId`, `seq`) — computing missed runs, wickets, required run-rate delta, and key turning points (`wicket`, `six`, `big_over`, `four`). Honestly flags run rollovers (`runChanged`) and retention truncation (`truncated`).

### 7. Account Drawer & Admin Controls
- **Workflow:** Open **Account** (`src/components/AccountDrawer.tsx`). Reflects verified server session states (`checking`, `authenticated`, `unauthenticated`, `unavailable`). Admin simulation controls (`start`, `pause`, `step`, `next_run`) are rendered only for DB-verified `admin` accounts and enforced server-side on `POST /api/matches/:id/simulate`.

---

## System Architecture

```mermaid
flowchart TB
  subgraph Client["Browser Client (Vercel SPA)"]
    UI["React 19 + Vite 8 + Tailwind CSS 4<br/>Feed · Scorecard · Predict · Chat · Ask · Ranks · Recap"]
    API["src/lib/api.ts<br/>REST (credentials: include + X-Requested-With)<br/>WS URL resolution + seq cursor in localStorage"]
  end

  subgraph Backend["Node.js 22 Server (Render)"]
    Express["Express 4 REST API (server.ts / server/routes.ts)<br/>CORS allowlist · Zod validation · Security headers"]
    Auth["Auth & RBAC (server/auth.ts)<br/>bcryptjs · HS256 JWT · tokenVersion · CSRF guard"]
    WS["WebSocket Gateway (/ws, server/ws.ts)<br/>Room fan-out · FIFO dedupe · Replay buffer (500)"]
    Sync["Cross-Process Sync (server/cross-process-sync.ts)<br/>MongoDB Change Streams + bounded polling fallback"]
    Engine["Match Engine & Lease (server/engine.ts, server/lease.ts)<br/>Single-leader fencingToken · Per-match write queue"]
    Pred["Predictions & Recovery (server/predictions.ts)<br/>Atomic lock · bulkWrite scoring · Startup recovery"]
    Chat["Chat & Moderation (server/chat.ts, server/chat-moderation.ts)<br/>Independent breaker · Fail-closed local fallback"]
    Ask["Ask / Recap / Summary (server/ask.ts, server/recap.ts)<br/>Deterministic-first routing · evidenceSeqs"]
    Comm["Async Commentary Worker (server/commentary.ts)<br/>Microtask queue · Model-namespaced cache · Pacing"]
  end

  subgraph Shared["Shared Domain"]
    Domain["shared/cricket.ts<br/>Pure replay, scoring, bucketing, ranking & turning points"]
  end

  subgraph External["Data & AI Providers"]
    Mongo[("MongoDB Atlas (Replica Set)<br/>users · matches · balls · overs<br/>predictions · chatMessages · chatDeletions · commentary")]
    Gemini["Gemini API (server/gemini.ts)<br/>GEMINI_MODEL (default: gemini-3.5-flash-lite)"]
  end

  UI --> API
  API -->|"HTTPS JSON (/api/*)"| Express
  API <-->|"WSS (/ws?matchId&since)"| WS

  Express --> Auth
  Express --> Pred
  Express --> Chat
  Express --> Ask
  Express --> Engine

  Engine -->|"tx commit"| Mongo
  Engine -->|"after commit"| WS
  Engine -->|"async enqueue (never blocks)"| Comm
  Pred -->|"tx commit"| Mongo
  Chat -->|"tx delete + tombstone"| Mongo
  Comm --> Mongo
  Ask --> Mongo

  Mongo -->|"Change Streams / poll"| Sync
  Sync -->|"deduped events"| WS

  Comm -->|"breaker + >=10s pacing"| Gemini
  Chat -->|"independent breaker"| Gemini
  Ask -->|"fallback intent / narrative"| Gemini

  Domain -.-> Express
  Domain -.-> Engine
  Domain -.-> Pred
  Domain -.-> Ask
  Domain -.-> UI
```

---

## Technology Stack & Engineering Justification

| Layer | Technology | Why It Was Chosen |
|---|---|---|
| **Frontend** | React 19, Vite 8, Tailwind CSS 4, `lucide-react` | Fast SPA bundle, modular view architecture, lightweight utility styling with editorial light/dark broadcast tokens (`src/index.css`). |
| **Language** | TypeScript (shared `shared/cricket.ts`) | Guarantees identical scoring, dismissal, over-bucket, and leaderboard-ranking logic across server and client — zero drift between live UI and persisted math. |
| **Backend** | Node.js 22 (`.node-version`), Express 4, `tsx` | Native TypeScript execution in production (`node server.ts` on Node 22), minimal middleware overhead, straightforward REST + HTTP upgrade integration. |
| **Real-Time** | `ws` (plain WebSocket gateway) | Direct control over reconnect replay (`?since=seq`), slow-client termination (`512 KB` buffer cap), origin validation, `4 KB` payload cap, per-IP socket limits (`100`), and inbound frame guards. |
| **Database** | MongoDB Atlas (`mongodb` v8 driver) | Multi-document replica-set transactions for ball commits, over locks, and chat deletions; unique/compound indexes for idempotency; built-in **Change Streams** for cross-process fan-out without adding Redis. |
| **Validation & Auth** | `zod` v4, `bcryptjs`, `jsonwebtoken` | Strict schema parsing at API boundaries, salted password hashing (cost 10), HS256-pinned JWTs with server-side `tokenVersion` revocation. |
| **AI Provider** | `@google/genai` (server-side only) | Powers optional intent disambiguation, ball commentary, recaps, summaries, and contextual chat moderation via a centralized model config (`GEMINI_MODEL`) without ever exposing keys to the browser. |
| **Hosting & CI** | Vercel (SPA), Render (API/WS), GitHub Actions | Zero-cost/low-cost split-origin deployment with clean CSP/security headers on Vercel and automated CI checks on every push and PR. |

---

## Cricket Simulation & Scoring Engine

All cricket rules live as pure, unit-tested functions in `shared/cricket.ts` and are executed identically by the simulator, scorecard API, **Ask the Match**, and frontend UI:

- **Deterministic replay (`buildScorecard`):** Rebuilds innings totals, wickets, legal balls, formatted overs (`e.g. 2.4`), run rates, extras (`wides`, `noballs`, `byes`, `legbyes`), batter stats, bowler stats, and over summaries strictly from immutable `BallDoc[]` records.
- **Cricket-accurate stat attribution:**
  - Wides and no-balls do **not** increment legal ball counts or advance the delivery slot; wides do **not** count as balls faced by the batter.
  - Byes and leg-byes are excluded from batter runs and bowler runs conceded.
  - Run-outs, `obstructing_field`, and `retired_out` do **not** credit a wicket to the bowler.
  - Strike rotation follows run parity (`shouldRotateForRuns`) and end-of-over switches.
- **Continuous loop simulator (`server/engine.ts`):**
  - Demo match: *Mumbai Mariners vs Bengaluru Blasters*, 5 overs per innings, 10 wickets limit, configurable interval (`SIM_INTERVAL_MS`, clamped `500–3000 ms`, default `2500 ms`).
  - Realistic delivery distribution including wides, no-balls (with optional bat runs), byes, leg-byes, wickets (`caught`, `bowled`, `lbw`, `stumped`, `run_out` including non-striker), dot balls, boundaries, and death-over acceleration.
  - Retention (`pruneOldRuns`) keeps the active run plus the latest `RETENTION_KEEP_RUNS` completed runs (`balls`, `overs`, `commentary`) while **preserving `predictions` and `chatMessages`** across rollovers.
- **Single-leader leasing (`server/lease.ts`):** Each instance competes for an atomic `simLease` subdocument (`ownerId`, monotonically increasing `fencingToken`, `leaseUntilMs`, 10s TTL). Every simulated delivery commit verifies the fencing token inside the MongoDB transaction and rolls back on `StaleLeaseError`. Graceful shutdown releases only the exiting instance's own lease while preserving `fencingToken`.

---

## Real-Time Architecture: WebSockets, Replay & Cross-Process Sync

| Mechanism | Design Detail |
|---|---|
| **Monotonic Sequencing** | Every ball written inside `generateNextBall` increments `lastSeq` transactionally (`uniq_ball_match_seq` index guarantees zero duplicates or gaps per match). |
| **Reconnect Replay Protocol** | Clients connect to `WS /ws?matchId=demo&since=<seq>`. During replay, the socket enters `mode: 'replaying'`, queries up to `1000` missed deliveries from MongoDB, buffers live arrivals (up to `500` msgs), drains duplicates where `seq <= lastSentSeq`, emits `gap_warning` / `truncated` if buffer overflowed or older runs were pruned, then switches to `mode: 'live'` and emits `sync_complete`. |
| **Publish-After-Commit** | WebSocket events (`ball`, `over_scored`, `chat`, `chat_deleted`) fire **strictly after** MongoDB transaction commit — clients never see rolled-back phantom events. |
| **Cross-Process Distribution** | `server/cross-process-sync.ts` listens on MongoDB Change Streams for `balls`, `commentary`, `chatMessages`, `overs`, and `chatDeletions` (persisting `resumeAfter` tokens). On stream failure or invalid resume token, it collapses concurrent errors into a single transition and falls back to **bounded overlapping polling** (`1.5s` interval, `5s` clock-skew overlap, batch limit `100`, overs limit `50`), then retries Change Streams with exponential backoff (`15s` -> `60s`). |
| **Idempotent Deduplication** | `createBoundedSeenSet` in `server/ws.ts` dedupes `ball`, `commentary`, `chat`, `chat_deleted`, and `over_scored` using stable composite keys (e.g., `ball:<matchId>:<seq>`, `over_scored:<matchId>:<runId>:<innings>:<over>`) so local emitters and Change Streams never double-deliver. |
| **Socket Safety Guards** | Shared origin check on HTTP upgrade, `4 KB` max inbound payload, `512 KB` send-buffer termination for slow clients, `25s` ping/pong heartbeat, `100` concurrent sockets per IP (`getWsClientIp` uses right-most `x-forwarded-for` hop matching `trust proxy: 1`), and disconnect after `5` unexpected inbound frames. |

---

## Ask the Match — Deterministic Intelligence & Evidence

`server/ask.ts` ensures fans get verifiable answers grounded strictly in the active run's stored deliveries:

1. **Safety & Scope Pre-Guards (before any LLM call):**
   - `detectPromptInjection` blocks instruction overrides, secret-extraction prompts, and fabrication requests (`routerSource: 'guard'`).
   - `detectHistoricalOrExternalQuestion` refuses external tournaments, past years, career/all-time stats, and cross-match queries without invoking Gemini.
2. **Deterministic-First Routing:**
   - Rule-based intent classification runs first across all 12 supported intents (`current_score`, `top_batter`, `best_bowler`, `last_wicket`, `last_over`, `over_runs`, `score_after_over`, `extras_summary`, `boundaries_count`, `required_rate`, `strike_rate`, `player_stats`) plus `unsupported`.
   - When rules confidently identify an intent and its slots, Gemini **cannot** override it into a different intent. Gemini is consulted only as an intent classifier for genuinely unrecognized phrasing, strictly constrained to the allowlisted enum.
3. **Team & Innings Resolution:**
   - Team references resolve dynamically against actual scorecard `innings[i].battingTeam` / `bowlingTeam` (never assuming `teams[0]` always bats first). Explicit team/innings mismatches and unstarted innings return honest refusals.
4. **Historical Boundary & Evidence Auditability:**
   - `score_after_over` reconstructs the exact score at the end of over `N`, explicitly noting if an innings ended all-out before that boundary.
   - `evidenceSeqs` citations are capped at `60` sequence IDs for `score_after_over` and `strike_rate`. When the full computation uses more than 60 deliveries, the response includes `evidence: AskEvidenceMeta` (`totalCount`, `citedCount`, `truncated: true`, `range: { firstSeq, lastSeq }`) so callers can distinguish complete computation from a representative evidence slice.
5. **Sample Grounded Queries:**
   - `"Who scored the most runs for Bengaluru Blasters?"`
   - `"What was the score after 2 overs?"`
   - `"Who has the highest strike rate?"`
   - `"What is A. Sharma's strike rate?"`
   - `"Compare the strike rates of A. Sharma and R. Kulkarni"`
   - `"What was Virat Kohli's strike rate in the 2023 IPL?"` -> *safe out-of-scope refusal*

---

## AI Commentary, Pacing, Caching & Fallback

`server/commentary.ts` keeps background AI enrichment completely decoupled from live scoring:

- **Non-blocking microtask queue:** `enqueueCommentary(ball)` executes outside the live ball commit path. Queue size is bounded at `200`; on saturation, template fallback commentary saves immediately so no ball is starved.
- **Model-namespaced single-ball cache:** Cache keys combine `model | striker | nonStriker | bowler | batRuns | extraType | extraRuns | wicket` (excluding running totals or `seq`). Previously validated AI lines serve immediately as `ai_cached` even while Gemini is in cooldown.
- **Process-local pacing & no zero-viewer skipping:** Uncached background Gemini calls are paced at `>= 10,000 ms` per Node.js instance (`pacingScope: "process_local"` reported on `GET /api/system/status`). Zero-viewer skipping is **deliberately disabled** so viewers connected to a different server instance never lose commentary due to one instance having zero local sockets.
- **Exponential backoff circuit breaker:** Trips immediately on HTTP `429` (honoring provider `Retry-After` / `retryDelay` hints) or after `3` consecutive non-429 failures (`baseCooldownMs` default `60s`, max `1h`), probing recovery with strictly one `half_open` request.
- **Output validation & honest badges:** Strips/rejects responses outside `8–240` chars or containing HTML tags, prompt-echo strings, `javascript:`, or `data:`. Clients display explicit badges: `ai_generated`, `ai_cached`, or deterministic `fallback`.
- **Recaps & Innings Summaries (`server/recap.ts`):** Use `maxRetries: 0` and deterministic fallback narratives on failure; innings summaries cache successful AI responses for `60s` per model/match/run/innings/ball-count. *(See [Known Limitations](#known-limitations-and-future-roadmap) regarding narrative number verification and breaker sharing.)*

---

## Authentication, Authorization & Security Architecture

| Layer | Implemented Safeguards |
|---|---|
| **Secrets & Startup** | All secrets stay server-side in `process.env`. `NODE_ENV=production` **fails fast** if `JWT_SECRET` is missing or `< 32` chars (`server/env.ts`). `TEST_GEMINI_API_KEY` is ignored in production. |
| **Passwords & Tokens** | `bcryptjs` (cost 10), dummy bcrypt verification when login email is absent (timing equalization), HS256-pinned JWTs (`24h` TTL) with `tokenVersion` checked against MongoDB on protected routes and revoked via `$inc` on logout. |
| **Session Cookies & CSRF** | Cross-origin sessions use `HttpOnly; Secure; SameSite=None; Partitioned` cookie (`krikbuzz_session`), plus Bearer header support. `src/lib/api.ts` sends `credentials: 'include'` and `X-Requested-With: krikbuzz-live` on requests. JWTs are **never** stored in `localStorage`/`sessionStorage` (`localStorage` stores only the replay cursor). |
| **RBAC & Admin Guard** | `POST /api/auth/signup` always assigns `role: "fan"`. `ensureAdminAccount` refuses to auto-promote existing non-admin users. `requireAdmin` verifies role directly in MongoDB (returning `503` if DB is unavailable, `403` if demoted/deleted). |
| **CORS & HTTP Headers** | Strict origin allowlist from `CORS_ORIGIN` / `APP_URL` (unlisted origins omit `Access-Control-Allow-Origin`). `app.disable('x-powered-by')`, `trust proxy: 1`, `express.json({ limit: '100kb' })`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`. Vercel adds `HSTS` and `X-Frame-Options: DENY`. |
| **Input & Rate Limiting** | Zod schemas on all mutation routes, `SAFE_ID_PATTERN` (`^[a-zA-Z0-9_-]{1,64}$`), `parseSinceParam` (`^\d{1,12}$`), signup (`10 / 15m / IP`), login (`10 / 15m / IP+email`), chat (`5 / 10s / user`, `2 dupes / 30s`), Ask (`12 / min / IP`), recap/summary (`20 / min / IP`). |

---

## Database Design, Indexes & Transactions

### Collections & Indexes (`server/db.ts`)

| Collection | Key Indexes | Purpose |
|---|---|---|
| `users` | `uniq_user_email` (`email`), `uniq_user_id` (`id`) | Accounts, bcrypt hashes, `role`, `tokenVersion`, optional `isTestAccount`. |
| `matches` | `uniq_match_id` (`id`) | Match metadata, lineups, `simState`, and atomic `simLease` subdocument. |
| `balls` | `uniq_ball_match_seq` (`matchId, seq`), `idx_ball_match_run_seq` (`matchId, runId, seq`) | Immutable delivery ledger powering replay, scorecards, Ask, and recaps. |
| `overs` | `uniq_over_key` (`matchId, runId, innings, over`) | Prediction lock state (`open` / `locked` / `scored`) and actual runs/bucket. |
| `predictions` | `uniq_prediction_user_over` (`userId, matchId, runId, innings, over`), `idx_pred_match_run_inn_over`, `idx_pred_leaderboard` | One pick per user per over; indexed for over scoring and leaderboard aggregation. |
| `chatMessages` | `idx_chat_match_time` (`matchId, createdAt DESC`) | Accepted moderated fan messages (preserved across loop rollovers). |
| `chatDeletions` | `uniq_chat_deletion_id_match` (`id, matchId`), `idx_chat_deletion_time` (`deletedAt`) | Tombstones ensuring `chat_deleted` propagates reliably cross-process. |
| `commentary` | `uniq_commentary_key` (`matchId, runId, seq`), `idx_commentary_cache` (`cacheKey, source`) | One commentary entry per ball + single-ball AI cache lookup. |

### Transactional Guarantees
- **Ball commit:** Updates `matches.simState` (with lease fence check), inserts `balls`, transitions `overs` to `locked` on delivery 1, and triggers scoring recovery atomically inside `withTransaction`.
- **Prediction placement:** Verifies `runId`, checks `balls` and `overs` inside a transaction, upserts the `open` over doc, and inserts the user's prediction (eliminating lock-vs-predict race windows).
- **Over scoring & recovery:** Scores all predictions via `bulkWrite` before setting `overs.status = 'scored'`; `recoverUnscoredOvers` safely retries any locked over whose final legal ball committed earlier.
- **Chat deletion:** Atomically deletes from `chatMessages` and inserts the `chatDeletions` tombstone in one transaction.

---

## REST & WebSocket API Surface

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | Public | Liveness probe (`{ "status": "ok" }`). |
| `GET` | `/api/system/status` | Public | Operational state (`db`, `indexesReady`, `replicaSetReady`, `simulatorLeader`, `crossProcessSync`, `configured` booleans, `commentaryQueue`, `moderation`). |
| `POST` | `/api/auth/signup` | Public | Rate-limited (`10 / 15m / IP`). Always creates `role: "fan"`. |
| `POST` | `/api/auth/login` | Public | Rate-limited (`10 / 15m / IP+email`). Sets `krikbuzz_session` cookie + returns token & user. |
| `POST` | `/api/auth/logout` | Optional Auth | Increments `tokenVersion` and clears session cookie. |
| `GET` | `/api/auth/me` | Session/Bearer | Returns current DB-verified user profile (never password hash). |
| `GET` | `/api/matches` | Public | Lists match summaries with replayed scorecards. |
| `GET` | `/api/matches/:id` | Public | Returns single match summary & scorecard. |
| `GET` | `/api/matches/:id/balls?since=seq` | Public | Deliveries strictly `> since` (capped at `1000`, sets `truncated: true` if pruned/capped). |
| `POST` | `/api/matches/:id/simulate` | Admin | Actions: `start`, `pause`, `step`, `next_run` (UI) and `custom_ball` (API). DB-verified admin role. |
| `GET` | `/api/matches/:id/overs` | Public | Returns `open` / `locked` / `scored` overs plus `nextPermittedOver`. |
| `POST` | `/api/matches/:id/predictions` | Session/Bearer | Transactional prediction insert for `nextPermittedOver`. |
| `GET` | `/api/matches/:id/predictions/me` | Session/Bearer | Authenticated fan's predictions. |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked standings (`points DESC, exactHits DESC, userId ASC`). |
| `GET` | `/api/matches/:id/chat?limit=50` | Public | Recent accepted fan chat messages. |
| `POST` | `/api/matches/:id/chat` | Session/Bearer | Moderated chat post (`422` reject, `429` rate limit, `503` held). |
| `DELETE` | `/api/matches/:id/chat/:messageId` | Admin | Atomic single-message deletion + `chatDeletions` tombstone broadcast. |
| `GET` | `/api/matches/:id/commentary` | Public | Ball commentary with `source` (`ai_generated`, `ai_cached`, `fallback`). |
| `POST` | `/api/matches/:id/ask` | Public | Grounded Q&A (`12 / min / IP`) with `evidenceSeqs` and optional `AskEvidenceMeta`. |
| `GET` | `/api/matches/:id/recap?since=seq&runId=...` | Public | Catch Me Up recap & turning points (`20 / min / IP`). |
| `GET` | `/api/matches/:id/summary?innings=1\|2` | Public | Innings summary (`20 / min / IP`, 60s model-namespaced AI cache). |
| `WS` | `/ws?matchId=...&since=seq` | Public (read-only) | Emits `connected`, `ball`, `commentary`, `chat`, `chat_deleted`, `over_scored`, `gap_warning`, `sync_complete`, `error`. |

---

## Testing and Quality Assurance

### Verified Results (Checked Against `bc02c13553f3`)

| Check | Command | Verified Result |
|---|---|---|
| **Offline Unit & Security Suite** | `npm test` | **139 / 139 passed**, 0 failed, 0 skipped (19 test files across scoring, Ask correctness & strike rate, commentary pacing, circuit breakers, recovery, leases, cross-process sync, chat moderation & deletion, auth persistence, leaderboard exclusion, env checks, Vercel config) |
| **TypeScript Typecheck** | `npm run lint` (`tsc --noEmit`) | **Passed** (0 errors) |
| **Production Frontend Build** | `npm run build` (`vite build`) | **Passed** (standard `__dirname` and `>500 kB` chunk warnings only) |
| **GitHub Actions CI** | `.github/workflows/ci.yml` | **Passing** on `main` (`bc02c13553f3`, run `#52145280995`) |
| **Live Read-Only Checks** | HTTP `GET` / `OPTIONS` / `WSS` | Verified live frontend `200` + headers, SPA rewrite, `/assets/*` `404`, backend `/api/health` `200`, CORS allow/deny, Atlas connected with `change_stream` (`changeStreamErrors: 0`), active simulator leader, and `wss://.../ws` replay handshake |

### Additional Test Scripts (Not Executed Against Production)
- `npm run test:contract`: HTTP/WS contract & security suites (`phase1-contract`, `phase2-contract`, `phase3-contract`, `phase4-contract`, `security`).
- `npm run test:load`: 50-client WebSocket load & reconnect recovery test (`tests/ws-load.test.ts`).

> **Database Safety Warning:** `tests/phase1-contract.test.ts` and `tests/phase2-contract.test.ts` insert synthetic users, predictions, and chat messages **without cleaning them up**. Never run write-based contract tests against the shared demo or production MongoDB database — target an isolated disposable/staging database only. Read-only checks safe against a local/staging instance:
> ```bash
> node --test tests/phase3-contract.test.ts tests/phase4-contract.test.ts tests/security.test.ts
> npm run test:load
> ```

### Verified Feature Status Matrix

| Area | Implemented | Locally Tested | Live Prod Verified (Read-Only) |
|---|---|---|---|
| Live feed, scorecard, WS replay & Change Stream sync | Yes | Yes | Yes (`mode: "change_stream"`, WS `sync_complete`) |
| Deterministic commentary fallback | Yes | Yes | Yes (active live while commentary breaker is open) |
| Live Gemini AI commentary generation | Yes | Mocked in unit tests | **Temporarily paused** (live breaker reported `open` on read-only check; moderation breaker stayed `closed`) |
| Ask the Match (`score_after_over`, `strike_rate`, team filters) | Yes | Yes | Not POST-tested live (skipped to keep audit read-only) |
| Auth signup/login/logout, predictions, chat post & admin delete | Yes | Yes (unit/offline) | Not write-tested live (skipped to keep audit read-only) |

---

## Deployment Architecture

```text
GitHub (main) ──► GitHub Actions CI (npm ci, tsc, tests, build)
     ├──► Vercel (Static SPA from dist/, vercel.json excludes /api/*, /assets/*, *.ext; HSTS + XFO: DENY)
     └──► Render (Node 22, server.ts serving /api/* + /ws + static dist/)
              ├──► MongoDB Atlas (replica set transactions + Change Streams)
              └──► Gemini API (server-side GEMINI_API_KEY only)
```

- **Split-origin wiring:** `src/lib/api.ts` reads `VITE_API_URL` and `VITE_WS_URL` at build time on Vercel, falling back to same-origin relative URLs in local dev/preview.
- **Health probes:** Backend liveness is `https://krikbuzz-live-aa9x.onrender.com/api/health` (`{"status":"ok"}`). On the Vercel origin, `/api/health` intentionally returns `404` per `vercel.json`.

---

## Installation & Local Setup

**Prerequisites:** Node.js `22` (see `.node-version`), `npm`, a MongoDB Atlas replica-set URI (required for transactions and Change Streams), and optionally a Gemini API key.

```bash
git clone https://github.com/nithyagoud-05/krikbuzz-live.git
cd krikbuzz-live
cp .env.example .env            # Fill in placeholders locally; never commit .env
npm install                     # Uses package-lock.json
npm run dev                     # Express + WS /ws + Vite dev middleware on PORT (default 3000)
```

**Available Scripts (from `package.json`):**

```bash
npm run dev                     # Local full-stack dev server (tsx server.ts)
npm run build                   # Build production frontend bundle into dist/
NODE_ENV=production npm start   # Run server.ts natively on Node 22
npm run lint                    # TypeScript check (tsc --noEmit)
npm test                        # Run offline unit, security, sync, Ask & breaker test suites
npm run test:contract           # Run HTTP/WS contract & security tests (disposable DB only!)
npm run test:load               # Run 50-client WS load & reconnect recovery test
npm run clean                   # Remove dist/ and server.js
```

---

## Environment Variables

Configure backend variables on Render / local `.env`, and public `VITE_*` variables on Vercel at build time. **Never place secrets in `VITE_*` variables or commit `.env`.**

### Backend Variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NODE_ENV` | Yes (prod) | `development` | Set to `production` on Render; enforces 32+ char `JWT_SECRET` fail-fast. |
| `PORT` | No | `3000` | HTTP and WebSocket listen port (`0.0.0.0`). |
| `MONGODB_URI` | Yes (live DB) | — | MongoDB Atlas replica-set URI (`mongodb+srv://<user>:<password>@<cluster>.mongodb.net/?retryWrites=true&w=majority`). |
| `MONGODB_DB_NAME` | No | `krikbuzz_live` | Target database name. |
| `JWT_SECRET` | Yes (prod) | Ephemeral in dev | HS256 signing secret (min `32` chars in production). Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. |
| `ADMIN_EMAIL` | Optional | — | Bootstrap admin email (`<ADMIN_EMAIL_PLACEHOLDER>`); never auto-promotes an existing non-admin user. |
| `ADMIN_PASSWORD` | Optional | — | Bootstrap admin password (`<ADMIN_PASSWORD_PLACEHOLDER>`, 8+ chars recommended). |
| `GEMINI_API_KEY` | Optional | — | Server-side Gemini API key (`<GEMINI_API_KEY_PLACEHOLDER>`). Always used in production. |
| `TEST_GEMINI_API_KEY` | No | — | Optional non-production override; ignored when `NODE_ENV=production`. |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Centralized Gemini model ID shared across all AI features. |
| `CORS_ORIGIN` | Yes (split-origin) | — | Comma-separated allowed frontend origins (e.g. `https://krikbuzz-live-gamma-ten.vercel.app`). |
| `APP_URL` | No | — | Hosted backend URL automatically trusted by origin checks. |
| `MODERATION_MODE` | No | `auto` | `auto` (rules + Gemini), `rules_only`, or `down` (fails closed with `503`). |
| `AI_MODE` | No | `auto` | `auto` or `off` (deterministic fallbacks only). |
| `AI_COMMENTARY_CACHE` | No | `true` | Reuse validated single-ball AI commentary lines (`true` / `false`). |
| `AI_TIMEOUT_MS` | No | `6500` | Per-call Gemini timeout in ms (clamped `500–15000`). |
| `AI_COMMENTARY_COOLDOWN_MS` | No | `60000` | Base exponential-backoff cooldown in ms on commentary `429` (clamped `5000–3600000`). |
| `SIM_INTERVAL_MS` | No | `2500` | Demo simulator delivery interval in ms (clamped `500–3000`). |
| `RETENTION_KEEP_RUNS` | No | `2` | Completed runs retained alongside the active run (clamped `1–20`). |

### Frontend Public Build-Time Variables (Vercel)

| Variable | Required | Purpose |
|---|---|---|
| `VITE_API_URL` | Split-origin only | Public backend base URL (e.g. `https://krikbuzz-live-aa9x.onrender.com`). Leave empty for local same-origin dev. |
| `VITE_WS_URL` | Split-origin only | Public WebSocket endpoint (e.g. `wss://krikbuzz-live-aa9x.onrender.com/ws`). Leave empty for local same-origin dev. |

---

## Demo Instructions for Judges

### Dedicated Demo Accounts (Placeholders)
- **Public Viewer (No Login):** Browse live score, commentary, scorecard, leaderboard, chat feed, **Ask the Match**, **Catch Me Up**, and innings summaries immediately.
- **Fan Account (Self-Signup):** Click **Account -> Sign Up** in the live app to create a personal fan account (`role: "fan"`). *Optional team-provided fan credential placeholder: `<DEMO_FAN_EMAIL>` / `<DEMO_FAN_PASSWORD>`.*
- **Admin Account (Optional, Private Submission Only):** Do not store real admin credentials in Git. If provided privately for judging, sign in via **Account -> Log In** using `<DEMO_ADMIN_EMAIL>` / `<DEMO_ADMIN_PASSWORD>` (seeded strictly via backend env vars `ADMIN_EMAIL` / `ADMIN_PASSWORD`).

### 3-Minute Evaluation Walkthrough
1. **Live Feed & Sync:** Open https://krikbuzz-live-gamma-ten.vercel.app/. Confirm real-time delivery updates, commentary source badges (`ai_generated`, `ai_cached`, or `fallback`), and responsive mobile/desktop layout.
2. **Scorecard & Summary:** Open **Scorecard** to inspect deterministic batting/bowling stats, extras, and the over-by-over grid.
3. **Catch Me Up:** Click **Catch Me Up** to see missed deliveries, turning points, and required rate shifts since your cursor.
4. **Ask the Match:** Ask `"Who scored the most runs for Bengaluru Blasters?"`, `"What was the score after 2 overs?"`, `"Compare the strike rates of A. Sharma and R. Kulkarni"`, and an out-of-scope question (`"What was Virat Kohli's strike rate in the 2023 IPL?"`). Inspect `evidenceSeqs` and refusal behavior.
5. **Predictions & Leaderboard:** Sign up as a fan -> open **Predict** -> pick a bucket for the next open over -> verify points score automatically after the over completes -> check **Ranks**.
6. **Moderated Chat:** Post a friendly cricket message (accepted) and an abusive phrase (rejected with `422`). If testing with a privately supplied admin account, delete a message and observe instant removal.

---

## Known Limitations and Future Roadmap

### Current Limitations (Transparent Audit Disclosures)
1. **Unmatched `/api/*` on Render returns SPA HTML (`200 text/html`):** While Vercel returns `404` for `/api/*`, the Render backend currently lacks a terminal JSON `404` middleware before its SPA catch-all (`server.ts`).
2. **Unauthenticated `/api/system/status` telemetry:** Currently exposes internal fencing tokens, breaker timings, client count, and sync counters alongside non-secret setup flags.
3. **Polling-fallback indexes & `chatDeletions` retention:** During Change Stream fallback, polling queries on `commentary.createdAt`, `chatMessages.createdAt`, and `overs.(status, scoredAt)` lack dedicated indexes (`server/db.ts`), and `chatDeletions` has no TTL index yet (grows by one small document per admin deletion).
4. **Gemini free-tier quota & process-local pacing:** Commentary pacing (`>= 10s` per instance) is process-local; during live read-only inspection, the commentary circuit breaker was `open` (serving `fallback` lines while moderation remained `closed`).
5. **Cross-instance race window in `forceNextRun` / retention write:** Admin `forceNextRun` and post-prune `completedRuns` updates run outside a transaction without checking `fencingToken` (safe in single-instance deployments; should be fenced before horizontal scaling).
6. **Recap & summary narrative grounding / breaker:** Unlike **Ask the Match**, `/recap` and `/summary` validate length/safety only (no deterministic number-checking pass on LLM text) and do not yet share a circuit breaker.
7. **Other minor items:** Active rate-limiter maps don't evict oldest live keys at the 2,000-key cap (`chat.ts`, `chat-moderation.ts`, `gemini.ts`); backend omits HSTS/`X-Frame-Options`/CSP headers (Vercel sets HSTS and `X-Frame-Options: DENY`); `connectionState` stays `'connected'` after initial connect; `MatchRecord` hardcodes `teams[0]` batting first (no `toss` field yet); public chat/leaderboard expose internal `userId` UUIDs (no emails/hashes); redundant `bun.lock` remains tracked alongside `package-lock.json`.

### Planned Roadmap
- **Short-Term Hardening:** Add terminal JSON `404` for `/api/*`, gate detailed `/api/system/status` metrics behind admin auth, add missing polling-fallback indexes + `chatDeletions` TTL cleanup, fence `forceNextRun` inside a transaction, and add number grounding + breaker awareness to `/recap` and `/summary`.
- **Scaling Evolution:** Introduce Redis for shared rate limiting, global Gemini pacing/quota coordination, and distributed commentary caching across multiple backend instances; add `toss` / `battingFirst` support for custom user-created matches; remove redundant `bun.lock`.

---

## Evaluation Criteria Mapping

> *Note: No separate official hackathon problem statement or scoring rubric document was attached to this workspace. The table below maps implemented capabilities to standard engineering evaluation areas.*

| Evaluation Area | Demonstrated Evidence in Krikbuzz Live |
|---|---|
| **Problem Understanding & Relevance** | Directly targets live sports drop-off, prediction fairness races, LLM hallucination, and third-party API quota outages. |
| **Innovation & Differentiation** | Deterministic-first **Ask the Match** with auditable `evidenceSeqs`/`AskEvidenceMeta`, **Catch Me Up** sequence-based recaps, and Redis-free Change Stream cross-process sync. |
| **Technical Complexity** | MongoDB replica-set transactions, atomic leader leasing with fencing tokens, buffer-drain-to-live WebSocket replay, dual isolated circuit breakers, and obfuscation-resistant chat normalization. |
| **Architecture & Engineering Quality** | Shared pure TypeScript domain engine (`shared/cricket.ts`), clean split-origin hosting, strict Zod schemas, modular backend services, and CI pipeline on Node 22. |
| **Functionality & Live Demo** | Public live Vercel frontend + Render backend + Atlas DB running a continuous 5-over match with working WS replay, deterministic fallback commentary, scorecard, and read-only endpoints. |
| **UX & Accessibility** | Mobile-first editorial light/dark broadcast UI, accessible **Catch Me Up** modal (Escape/backdrop close, focus trap, scroll lock), preserved chat drafts on `429`/`503`, honest AI source badges. |
| **Scalability, Reliability & Security** | Zero-Redis Change Streams + bounded polling fallback, HS256 JWT + `HttpOnly; SameSite=None; Partitioned` cookie + `tokenVersion` revocation, fail-closed moderation, honest disclosure of current single-instance limits. |
| **Practical Impact & Future Potential** | Blueprint for trustworthy AI-assisted live sports/events platforms; clear path from MongoDB-backed MVP to multi-instance Redis-coordinated scale. |

---

## Team & Contributions

| Member | Role | Primary Contributions |
|---|---|---|
| `<TEAM_MEMBER_1_NAME>` | `<ROLE>` | `<KEY_AREAS_E.G._BACKEND_ENGINE_AI_FRONTEND>` |
| `<TEAM_MEMBER_2_NAME>` | `<ROLE>` | `<KEY_AREAS>` |
| `<TEAM_MEMBER_3_NAME>` | `<ROLE>` | `<KEY_AREAS>` |
| `<TEAM_MEMBER_4_NAME>` | `<ROLE>` | `<KEY_AREAS>` |

*(Replace placeholders with actual team member names, roles, and contributions before final submission.)*

---

## License

`<LICENSE_PLACEHOLDER — e.g. MIT or Hackathon Submission Only>`
