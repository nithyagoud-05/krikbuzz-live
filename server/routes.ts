import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  checkLoginRateLimit,
  checkSignupRateLimit,
  clearSessionCookie,
  hashPassword,
  hasValidCookieCsrfProof,
  isTokenVersionCurrent,
  optionalAuth,
  requireAdmin,
  requireAuth,
  resetLoginRateLimit,
  setSessionCookie,
  signToken,
  toPublicUser,
  verifyActiveSession,
  verifyDummyPassword,
  verifyPassword,
} from './auth.ts';
import type { AuthedRequest } from './auth.ts';
import { getCollections, getDbStatus, isDbReady } from './db.ts';
import {
  forceNextRun,
  generateNextBall,
  getEarliestRetainedSeq,
  getMatchSummary,
  getSimulatorLeaderStatus,
  isSimulatorLoopRunning,
  listMatchSummaries,
  setSimulatorActive,
} from './engine.ts';
import { env } from './env.ts';
import { answerMatchQuestion } from './ask.ts';
import {
  ChatError,
  deleteChatMessage,
  getModerationStatus,
  listRecentChatMessages,
  submitChatMessage,
} from './chat.ts';
import { getCommentaryQueueStats, listCommentary } from './commentary.ts';
import { getCrossProcessSyncStatus } from './cross-process-sync.ts';
import { createSlidingRateLimiter } from './gemini.ts';
import {
  getMatchLeaderboard,
  getMatchOverStatuses,
  getUserPredictions,
  PredictionError,
  submitPrediction,
} from './predictions.ts';
import { generateInningsSummary, generateRecap } from './recap.ts';
import { broadcastToMatch, getConnectedClientCount } from './ws.ts';

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

const predictionSchema = z.object({
  runId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'Invalid runId').optional(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(300, 'Message must be 300 characters or fewer'),
});

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, 'Question must be at least 3 characters')
    .max(240, 'Question must be 240 characters or fewer'),
});

const askRateLimiter = createSlidingRateLimiter(12, 60_000);
const recapRateLimiter = createSlidingRateLimiter(20, 60_000);
const summaryRateLimiter = createSlidingRateLimiter(20, 60_000);

const simulateSchema = z.object({
  action: z.enum(['start', 'pause', 'step', 'next_run', 'custom_ball']).default('step'),
  ball: z
    .object({
      batRuns: z.number().int().min(0).max(6).default(0),
      extraType: z.enum(['none', 'wide', 'noball', 'bye', 'legbye']).default('none'),
      extraRuns: z.number().int().min(0).max(5).default(0),
      wicket: z
        .object({
          kind: z.enum([
            'bowled',
            'caught',
            'lbw',
            'stumped',
            'hit_wicket',
            'run_out',
            'obstructing_field',
            'retired_out',
          ]),
          fielder: z.string().trim().max(50).optional(),
          runOutNonStriker: z.boolean().optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
});

function requireDb(_req: Request, res: Response, next: () => void): void {
  if (!isDbReady()) {
    const status = getDbStatus();
    res.status(503).json({
      error: status.state === 'not_configured'
        ? 'Database is not configured. Set MONGODB_URI on the server.'
        : 'Database is currently unavailable. Please retry shortly.',
      dbState: status.state,
    });
    return;
  }
  next();
}

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_REPLAY_QUERY = 1000;

function parseSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SAFE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function parseSinceParam(raw: unknown): number | null {
  if (raw === undefined) return 0;
  if (typeof raw !== 'string' || !/^\d{1,12}$/.test(raw.trim())) return null;
  const num = Number(raw.trim());
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

function getClientIp(req: Request): string {
  // Relies on Express "trust proxy: 1" rather than blindly reading the first X-Forwarded-For entry.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
}

function asyncHandler(
  fn: (req: AuthedRequest, res: Response) => Promise<void>,
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthedRequest, res)).catch(next);
  };
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  // Official contract: GET /api/health returns { "status": "ok" }
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  // Operational status (non-secret booleans only) for UI setup guidance.
  router.get('/system/status', (_req: Request, res: Response) => {
    const dbStatus = getDbStatus();
    res.json({
      db: dbStatus.state,
      dbError: dbStatus.state === 'connected'
        ? null
        : env.nodeEnv === 'production' && dbStatus.state === 'error'
          ? 'Database connection failed. Check server logs.'
          : dbStatus.error,
      indexesReady: dbStatus.indexesReady,
      replicaSetReady: dbStatus.replicaSetReady,
      simLoopRunning: isSimulatorLoopRunning(),
      simulatorLeader: getSimulatorLeaderStatus(),
      connectedClients: getConnectedClientCount(),
      configured: {
        mongodb: Boolean(env.mongodbUri),
        gemini: Boolean(env.geminiApiKey),
        jwtSecret: env.jwtConfigured,
        adminSeed: Boolean(env.adminEmail && env.adminPassword),
      },
      retentionKeepRuns: env.retentionKeepRuns,
      simIntervalMs: env.simIntervalMs,
      aiMode: env.aiMode,
      aiCommentaryCache: env.aiCommentaryCache,
      commentaryQueue: getCommentaryQueueStats(),
      crossProcessSync: getCrossProcessSyncStatus(),
      moderation: getModerationStatus(),
    });
  });

  // Official contract: POST /api/auth/signup { email, password, name } -> { token, user }
  // Signup NEVER creates an admin regardless of extra request fields.
  router.post(
    '/auth/signup',
    requireDb,
    asyncHandler(async (req, res) => {
      const signupLimit = checkSignupRateLimit(getClientIp(req));
      if (!signupLimit.allowed) {
        res.setHeader('Retry-After', String(signupLimit.retryAfterSec));
        res.status(429).json({
          error: `Too many signup attempts. Retry in ${signupLimit.retryAfterSec}s.`,
        });
        return;
      }

      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodIssues(parsed.error) });
        return;
      }

      const { email, password, name } = parsed.data;
      const { users } = getCollections();

      const existing = await users.findOne({ email }, { projection: { _id: 1 } });
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const userDoc = {
        id: crypto.randomUUID(),
        email,
        name,
        passwordHash: await hashPassword(password),
        role: 'fan' as const,
        tokenVersion: 0,
        createdAt: new Date().toISOString(),
      };

      try {
        await users.insertOne(userDoc);
      } catch (err) {
        if (typeof err === 'object' && err !== null && 'code' in err && err.code === 11000) {
          res.status(409).json({ error: 'An account with this email already exists.' });
          return;
        }
        throw err;
      }

      const token = signToken(userDoc);
      setSessionCookie(res, token);
      res.status(201).json({ token, user: toPublicUser(userDoc) });
    }),
  );

  // Official contract: POST /api/auth/login { email, password } -> { token, user }
  router.post(
    '/auth/login',
    requireDb,
    asyncHandler(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodIssues(parsed.error) });
        return;
      }

      const { email, password } = parsed.data;
      const rateKey = `${getClientIp(req)}:${email}`;
      const limit = checkLoginRateLimit(rateKey);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({ error: `Too many login attempts. Retry in ${limit.retryAfterSec}s.` });
        return;
      }

      const { users } = getCollections();
      const userDoc = await users.findOne({ email });
      if (!userDoc) {
        await verifyDummyPassword(password);
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const ok = await verifyPassword(password, userDoc.passwordHash);
      if (!ok) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      resetLoginRateLimit(rateKey);
      const token = signToken(userDoc);
      setSessionCookie(res, token);
      res.json({ token, user: toPublicUser(userDoc) });
    }),
  );

  router.post(
    '/auth/logout',
    optionalAuth,
    asyncHandler(async (req, res) => {
      if (req.authSource === 'cookie' && !hasValidCookieCsrfProof(req)) {
        res.status(403).json({ error: 'Cross-site request blocked.' });
        return;
      }

      clearSessionCookie(res);
      let revoked = false;
      if (req.user && isDbReady()) {
        const { users } = getCollections();
        await users.updateOne(
          { id: req.user.sub },
          { $inc: { tokenVersion: 1 } },
        );
        revoked = true;
      }
      res.json({ ok: true, revoked });
    }),
  );

  router.get(
    '/auth/me',
    requireAuth,
    requireDb,
    asyncHandler(async (req, res) => {
      const userId = req.user?.sub;
      if (!userId) {
        res.status(401).json({ error: 'Invalid token.' });
        return;
      }
      const { users } = getCollections();
      const userDoc = await users.findOne({ id: userId });
      if (!userDoc || !isTokenVersionCurrent(req.user!, userDoc)) {
        if (req.authSource === 'cookie') {
          clearSessionCookie(res);
        }
        res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
        return;
      }
      res.json({ user: toPublicUser(userDoc) });
    }),
  );

  // Official contract: GET /api/matches
  router.get(
    '/matches',
    requireDb,
    asyncHandler(async (_req, res) => {
      const matches = await listMatchSummaries();
      res.json({ matches });
    }),
  );

  router.get(
    '/matches/:id',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const match = await getMatchSummary(matchId);
      if (!match) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.json({ match });
    }),
  );

  // Official contract: GET /api/matches/:id/balls?since=seq -> { balls: [...] }
  router.get(
    '/matches/:id/balls',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const sinceNum = parseSinceParam(req.query.since);
      if (sinceNum === null) {
        res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
        return;
      }

      const { balls, matches } = getCollections();
      const match = await matches.findOne(
        { id: matchId },
        { projection: { 'simState.runId': 1, 'simState.lastSeq': 1 } },
      );
      if (!match) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }

      const [earliestRetainedSeq, rows] = await Promise.all([
        getEarliestRetainedSeq(matchId),
        balls
          .find({ matchId, seq: { $gt: sinceNum } }, { projection: { _id: 0 } })
          .sort({ seq: 1 })
          .limit(MAX_REPLAY_QUERY)
          .toArray(),
      ]);

      const truncated =
        (sinceNum > 0 && earliestRetainedSeq !== null && sinceNum < earliestRetainedSeq - 1) ||
        rows.length >= MAX_REPLAY_QUERY;

      res.json({
        balls: rows,
        runId: match.simState.runId,
        lastSeq: match.simState.lastSeq,
        earliestRetainedSeq,
        truncated,
      });
    }),
  );

  // Official contract: POST /api/matches/:id/simulate (admin only)
  router.post(
    '/matches/:id/simulate',
    requireAuth,
    requireAdmin,
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const parsed = simulateSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: formatZodIssues(parsed.error) });
        return;
      }

      const { action, ball } = parsed.data;
      if (action === 'start') {
        const match = await setSimulatorActive(matchId, true);
        if (!match) {
          res.status(404).json({ error: `Match "${matchId}" not found.` });
          return;
        }
        res.json({ ok: true, action, match });
        return;
      }

      if (action === 'pause') {
        const match = await setSimulatorActive(matchId, false);
        if (!match) {
          res.status(404).json({ error: `Match "${matchId}" not found.` });
          return;
        }
        res.json({ ok: true, action, match });
        return;
      }

      if (action === 'next_run') {
        const match = await forceNextRun(matchId);
        if (!match) {
          res.status(404).json({ error: `Match "${matchId}" not found.` });
          return;
        }
        res.json({ ok: true, action, match });
        return;
      }

      const delivery = action === 'custom_ball' && ball
        ? {
            batRuns: ball.batRuns,
            extraType: ball.extraType,
            extraRuns: ball.extraRuns,
            wicket: ball.wicket ?? null,
          }
        : undefined;

      const generated = await generateNextBall(matchId, delivery, { ignorePause: true });
      const match = await getMatchSummary(matchId);
      res.json({ ok: true, action, ball: generated, match });
    }),
  );

  // Extension: GET /api/matches/:id/overs — open/locked/scored state for current run
  router.get(
    '/matches/:id/overs',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const result = await getMatchOverStatuses(matchId);
      if (!result) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.json(result);
    }),
  );

  // Official contract: POST /api/matches/:id/predictions { innings, over, bucket }
  router.post(
    '/matches/:id/predictions',
    requireAuth,
    requireDb,
    verifyActiveSession,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const userId = req.user?.sub;
      if (!userId) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const parsed = predictionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodIssues(parsed.error) });
        return;
      }

      try {
        const prediction = await submitPrediction({
          matchId,
          userId,
          runId: parsed.data.runId,
          innings: parsed.data.innings,
          over: parsed.data.over,
          bucket: parsed.data.bucket,
        });
        res.status(201).json({ prediction });
      } catch (err) {
        if (err instanceof PredictionError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }),
  );

  // Extension: GET /api/matches/:id/predictions/me — authenticated fan's predictions
  router.get(
    '/matches/:id/predictions/me',
    requireAuth,
    requireDb,
    verifyActiveSession,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const userId = req.user?.sub;
      if (!userId) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      let runId: string | undefined;
      if (req.query.runId !== undefined) {
        const safeRunId = parseSafeId(req.query.runId);
        if (!safeRunId) {
          res.status(400).json({ error: 'Invalid runId query parameter.' });
          return;
        }
        runId = safeRunId;
      }
      const predictions = await getUserPredictions(matchId, userId, runId);
      res.json({ predictions });
    }),
  );

  // Official contract: GET /api/matches/:id/leaderboard
  router.get(
    '/matches/:id/leaderboard',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const leaderboard = await getMatchLeaderboard(matchId);
      res.json({ matchId, leaderboard });
    }),
  );

  // Extension: GET /api/matches/:id/chat?limit=50 — recent accepted chat messages
  router.get(
    '/matches/:id/chat',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const rawLimit = req.query.limit;
      const limit = rawLimit === undefined ? 50 : Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        res.status(400).json({ error: 'Query parameter "limit" must be an integer between 1 and 100.' });
        return;
      }
      const messages = await listRecentChatMessages(matchId, limit);
      res.json({ messages });
    }),
  );

  // Official contract: POST /api/matches/:id/chat { text }
  // Rate limited (5 / 10s / user), moderated before save & WS broadcast ("type": "chat").
  router.post(
    '/matches/:id/chat',
    requireAuth,
    requireDb,
    verifyActiveSession,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const parsed = chatSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodIssues(parsed.error) });
        return;
      }

      try {
        const result = await submitChatMessage({
          matchId,
          userId: user.sub,
          userName: user.name || 'Fan',
          text: parsed.data.text,
          onBroadcast: (msg) => {
            broadcastToMatch(matchId, {
              type: 'chat',
              id: msg.id,
              matchId: msg.matchId,
              userId: msg.userId,
              userName: msg.userName,
              text: msg.text,
              createdAt: msg.createdAt,
            });
          },
        });
        res.status(201).json({
          message: result.message,
          remainingInWindow: result.remainingInWindow,
          moderationSource: result.moderationSource,
        });
      } catch (err) {
        if (err instanceof ChatError) {
          if (err.retryAfterSec) {
            res.setHeader('Retry-After', String(err.retryAfterSec));
          }
          res.status(err.status).json({
            error: err.message,
            ...(err.held ? { held: true } : {}),
            ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
          });
          return;
        }
        throw err;
      }
    }),
  );

  // Admin-only demo moderation: DELETE /api/matches/:id/chat/:messageId
  // Strictly deletes a single message scoped to (matchId, messageId) and broadcasts chat_deleted.
  router.delete(
    '/matches/:id/chat/:messageId',
    requireAuth,
    requireAdmin,
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const messageId = typeof req.params.messageId === 'string' ? req.params.messageId : '';

      try {
        const result = await deleteChatMessage({
          matchId,
          messageId,
          onBroadcast: (event) => {
            broadcastToMatch(matchId, {
              type: 'chat_deleted',
              id: event.id,
              matchId: event.matchId,
            });
          },
        });
        res.json({ ok: true, id: result.id, matchId: result.matchId });
      } catch (err) {
        if (err instanceof ChatError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }),
  );

  // Extension: GET /api/matches/:id/commentary?runId=...&limit=60
  router.get(
    '/matches/:id/commentary',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      let runId: string | undefined;
      if (req.query.runId !== undefined) {
        const safeRunId = parseSafeId(req.query.runId);
        if (!safeRunId) {
          res.status(400).json({ error: 'Invalid runId query parameter.' });
          return;
        }
        runId = safeRunId;
      }
      const rawLimit = req.query.limit;
      const limit = rawLimit === undefined ? 60 : Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        res.status(400).json({ error: 'Query parameter "limit" must be an integer between 1 and 200.' });
        return;
      }
      const items = await listCommentary(matchId, runId, limit);
      res.json({ commentary: items });
    }),
  );

  // Official contract: POST /api/matches/:id/ask { question } -> { answer, ... }
  router.post(
    '/matches/:id/ask',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const rateKey = getClientIp(req);
      const limit = askRateLimiter.check(rateKey);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({
          error: `Too many questions. Retry in ${limit.retryAfterSec}s.`,
        });
        return;
      }
      const parsed = askSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodIssues(parsed.error) });
        return;
      }
      const result = await answerMatchQuestion(matchId, parsed.data.question);
      if (!result) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.json(result);
    }),
  );

  // Extension: GET /api/matches/:id/recap?since=seq&runId=... (Catch Me Up)
  router.get(
    '/matches/:id/recap',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const limit = recapRateLimiter.check(getClientIp(req));
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({
          error: `Too many recap requests. Retry in ${limit.retryAfterSec}s.`,
        });
        return;
      }
      const sinceNum = parseSinceParam(req.query.since);
      if (sinceNum === null) {
        res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
        return;
      }
      let requestedRunId: string | null = null;
      if (req.query.runId !== undefined) {
        const safeRunId = parseSafeId(req.query.runId);
        if (!safeRunId) {
          res.status(400).json({ error: 'Invalid runId query parameter.' });
          return;
        }
        requestedRunId = safeRunId;
      }
      const recap = await generateRecap(matchId, sinceNum, requestedRunId);
      if (!recap) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.json(recap);
    }),
  );

  // Extension (G2): GET /api/matches/:id/summary?innings=1|2
  router.get(
    '/matches/:id/summary',
    requireDb,
    asyncHandler(async (req, res) => {
      const matchId = parseSafeId(req.params.id);
      if (!matchId) {
        res.status(400).json({ error: 'Invalid match ID.' });
        return;
      }
      const limit = summaryRateLimiter.check(getClientIp(req));
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({
          error: `Too many summary requests. Retry in ${limit.retryAfterSec}s.`,
        });
        return;
      }
      const rawInnings = req.query.innings;
      const innNum = rawInnings === undefined ? 1 : Number(rawInnings);
      if (innNum !== 1 && innNum !== 2) {
        res.status(400).json({ error: 'Query parameter "innings" must be 1 or 2.' });
        return;
      }
      const summary = await generateInningsSummary(matchId, innNum);
      if (!summary) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.json(summary);
    }),
  );

  return router;
}
