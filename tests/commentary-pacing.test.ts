import test from 'node:test';
import assert from 'node:assert/strict';
import type { BallDoc } from '../shared/cricket.ts';
import {
  DEFAULT_COMMENTARY_MIN_INTERVAL_MS,
  createCommentaryCircuitBreaker,
  generateCommentaryForBall,
  getCommentaryQueueStats,
  resetCommentaryStateForTests,
} from '../server/commentary.ts';
import { getModerationStatus } from '../server/chat.ts';
import { callGeminiJson } from '../server/gemini.ts';

function sampleBall(seq: number, striker = 'A. Sharma', batRuns = 4): BallDoc {
  return {
    matchId: 'demo',
    runId: 'run-pacing-1',
    seq,
    innings: 1,
    over: 1,
    ball: Math.min(6, seq),
    legal: true,
    striker,
    nonStriker: 'R. Kulkarni',
    bowler: 'M. Starc',
    batRuns,
    extraType: 'none',
    extraRuns: 0,
    totalRuns: batRuns,
    wicket: null,
    createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  };
}

test('generates AI commentary without a process-local viewer gate and reuses cache (Fix 1)', async () => {
  resetCommentaryStateForTests();
  const breaker = createCommentaryCircuitBreaker(10_000, 120_000);
  let calls = 0;

  const invoker = async () => {
    calls += 1;
    return JSON.stringify({ line: 'Crisp drive through extra cover races cleanly to the fence.' });
  };

  // Uncached ball must call Gemini even without any process-local viewer count provider,
  // so viewers connected to other instances are never suppressed.
  const first = await generateCommentaryForBall(sampleBall(1, 'A. Sharma', 4), {
    rawInvoker: invoker,
    breaker,
    minIntervalMs: DEFAULT_COMMENTARY_MIN_INTERVAL_MS,
    now: () => 1_000_000,
    lastAttemptState: { ms: 0 },
  });
  assert.equal(first.source, 'ai_generated');
  assert.equal(calls, 1);

  const secondUncached = await generateCommentaryForBall(sampleBall(2, 'R. Kulkarni', 2), {
    rawInvoker: invoker,
    breaker,
    minIntervalMs: DEFAULT_COMMENTARY_MIN_INTERVAL_MS,
    now: () => 2_000_000,
    lastAttemptState: { ms: 0 },
  });
  assert.equal(secondUncached.source, 'ai_generated');
  assert.equal(calls, 2);

  // Identical cached ball still serves ai_cached with zero additional Gemini calls.
  const cached = await generateCommentaryForBall(sampleBall(3, 'A. Sharma', 4), {
    rawInvoker: invoker,
    breaker,
    minIntervalMs: DEFAULT_COMMENTARY_MIN_INTERVAL_MS,
    now: () => 2_000_000,
    lastAttemptState: { ms: 0 },
  });
  assert.equal(cached.source, 'ai_cached');
  assert.equal(calls, 2);

  const stats = getCommentaryQueueStats();
  assert.equal('skippedNoViewers' in stats, false, 'stats must not expose removed skippedNoViewers counter');
  resetCommentaryStateForTests();
});

test('getCommentaryQueueStats honestly exposes process_local pacingScope (Fix 5)', () => {
  resetCommentaryStateForTests();
  const stats = getCommentaryQueueStats();
  assert.equal(stats.pacingScope, 'process_local');
  assert.equal(stats.minIntervalMs, DEFAULT_COMMENTARY_MIN_INTERVAL_MS);
  assert.equal(stats.minIntervalMs, 10_000);
  assert.equal(stats.skippedCooldown, 0);
  assert.equal(stats.queued, 0);
  assert.equal(stats.inFlight, 0);
});

test('minimum 10s process-local generation spacing skips rapid uncached calls and resumes after cooldown', async () => {
  resetCommentaryStateForTests();
  const breaker = createCommentaryCircuitBreaker(10_000, 120_000);
  const pacingState = { ms: 0 };
  let now = 5_000_000;
  let calls = 0;

  const invoker = async () => {
    calls += 1;
    return JSON.stringify({ line: 'Clean swing through the line sends the ball straight down the ground.' });
  };

  // Call 1 allowed
  const r1 = await generateCommentaryForBall(sampleBall(1, 'A. Sharma', 4), {
    rawInvoker: invoker,
    breaker,
    minIntervalMs: 10_000,
    lastAttemptState: pacingState,
    now: () => now,
  });
  assert.equal(r1.source, 'ai_generated');
  assert.equal(calls, 1);

  // Call 2 after 4s (< 10s) MUST skip Gemini and return honest fallback
  now += 4_000;
  const r2 = await generateCommentaryForBall(sampleBall(2, 'R. Kulkarni', 1), {
    rawInvoker: invoker,
    breaker,
    minIntervalMs: 10_000,
    lastAttemptState: pacingState,
    now: () => now,
  });
  assert.equal(r2.source, 'fallback');
  assert.equal(calls, 1);

  // Call 3 after 10s total (>= 10s) MUST be allowed
  now += 6_000;
  const r3 = await generateCommentaryForBall(sampleBall(3, 'V. Iyer', 6), {
    rawInvoker: invoker,
    breaker,
    minIntervalMs: 10_000,
    lastAttemptState: pacingState,
    now: () => now,
  });
  assert.equal(r3.source, 'ai_generated');
  assert.equal(calls, 2);
});

test('Retry-After hint from 429 response extends commentary breaker cooldown without affecting moderation breaker', async () => {
  resetCommentaryStateForTests();
  const breaker = createCommentaryCircuitBreaker(10_000, 300_000);
  const now = 9_000_000;

  const r = await generateCommentaryForBall(sampleBall(1, 'A. Sharma', 4), {
    breaker,
    minIntervalMs: 0,
    now: () => now,
    rawInvoker: async () => {
      const err = new Error('429 Resource exhausted') as Error & { status?: number; headers?: Record<string, string> };
      err.status = 429;
      err.headers = { 'retry-after': '45' };
      throw err;
    },
  });

  assert.equal(r.source, 'fallback');
  const status = breaker.getStatus(now);
  assert.equal(status.state, 'open');
  assert.equal(status.remainingMs, 45_000, 'Breaker must honor provider Retry-After 45s header');

  // Verify moderation breaker remains completely independent
  const modStatus = getModerationStatus();
  assert.equal(modStatus.circuitBreaker.state, 'closed');
});

test('callGeminiJson passes parsed retryAfterMs to onLateRateLimit callback', async () => {
  let seenHint: number | null | undefined;
  let resolveLate!: () => void;
  const lateDone = new Promise<void>((resolve) => {
    resolveLate = resolve;
  });

  const res = await callGeminiJson<string>({
    systemInstruction: 'Return JSON line.',
    inputObj: { test: true },
    schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
    timeoutMs: 30,
    maxRetries: 0,
    onLateRateLimit: (hint) => {
      seenHint = hint;
      resolveLate();
    },
    rawInvoker: async () => {
      await new Promise((r) => setTimeout(r, 80));
      const err = new Error('429 quota exceeded') as Error & { status?: number; retryAfter?: number };
      err.status = 429;
      err.retryAfter = 30;
      throw err;
    },
    validate: () => null,
  });

  assert.equal(res.ok, false);
  await lateDone;
  assert.equal(seenHint, 30_000);
});
