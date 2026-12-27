import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BallDoc } from '../shared/cricket.ts';
import { moderateChatMessage } from '../server/chat.ts';
import {
  createCommentaryCircuitBreaker,
  generateCommentaryForBall,
  resetCommentaryStateForTests,
} from '../server/commentary.ts';
import { callGeminiJson, isRateLimitError } from '../server/gemini.ts';

function sampleBall(seq: number, striker = 'A. Sharma', batRuns = 4): BallDoc {
  return {
    matchId: 'demo',
    runId: 'run-breaker',
    seq,
    innings: 1,
    over: 1,
    ball: Math.min(6, seq),
    legal: true,
    striker,
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    batRuns,
    extraType: 'none',
    extraRuns: 0,
    totalRuns: batRuns,
    wicket: null,
    createdAt: new Date().toISOString(),
  };
}

test('isRateLimitError detects 429 status and quota messages; callGeminiJson aborts retries immediately', async () => {
  assert.equal(isRateLimitError({ status: 429, message: 'Too many requests' }), true);
  assert.equal(isRateLimitError(new Error('429 Rate limit exceeded (quota)')), true);
  assert.equal(isRateLimitError(new Error('RESOURCE_EXHAUSTED')), true);
  assert.equal(isRateLimitError(new Error('Transient 503 outage')), false);

  let callCount = 0;
  const result = await callGeminiJson<string>({
    systemInstruction: 'Return JSON line.',
    inputObj: { test: true },
    schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
    maxRetries: 2,
    rawInvoker: async () => {
      callCount += 1;
      const err = new Error('429 Rate limit exceeded for model gemini-3.5-flash-lite') as Error & { status?: number };
      err.status = 429;
      throw err;
    },
    validate: (raw) => (raw && typeof raw === 'object' && typeof (raw as { line?: unknown }).line === 'string'
      ? (raw as { line: string }).line
      : null),
  });

  assert.equal(callCount, 1, 'Must stop immediately on 429 without wasting retries');
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 1);
  assert.equal(result.rateLimited, true);
  assert.equal(result.error, 'Gemini rate limit exceeded (429)');
});

test('commentary 429 circuit breaker opens, skips Gemini during cooldown, keeps cache working, backs off exponentially, and recovers on probe', async () => {
  resetCommentaryStateForTests();
  const breaker = createCommentaryCircuitBreaker(10_000, 80_000);
  let now = 1_000_000;
  let apiCalls = 0;
  let mode: 'ok' | '429' = 'ok';

  const invoker = async () => {
    apiCalls += 1;
    if (mode === '429') {
      const err = new Error('429 quota exceeded') as Error & { status?: number };
      err.status = 429;
      throw err;
    }
    return JSON.stringify({ line: 'Beautiful cover drive races away to the boundary rope.' });
  };

  // 1) Initial successful call primes cache and keeps circuit closed
  const first = await generateCommentaryForBall(sampleBall(1, 'A. Sharma', 4), {
    rawInvoker: invoker,
    breaker,
    now: () => now,
  });
  assert.equal(first.source, 'ai_generated');
  assert.equal(apiCalls, 1);
  assert.equal(breaker.getStatus(now).state, 'closed');

  // 2) Hit 429 on an uncached ball -> circuit opens immediately after 1 call (no retries)
  mode = '429';
  const tripped = await generateCommentaryForBall(sampleBall(2, 'R. Gill', 1), {
    rawInvoker: invoker,
    breaker,
    now: () => now,
  });
  assert.equal(tripped.source, 'fallback');
  assert.equal(apiCalls, 2);
  assert.equal(breaker.getStatus(now).state, 'open');
  assert.equal(breaker.getStatus(now).consecutiveTrips, 1);
  assert.equal(breaker.getStatus(now).remainingMs, 10_000);

  // 3) During cooldown: uncached ball returns fallback with ZERO Gemini calls
  now += 5_000;
  const skipped = await generateCommentaryForBall(sampleBall(3, 'K. Rahul', 2), {
    rawInvoker: invoker,
    breaker,
    now: () => now,
  });
  assert.equal(skipped.source, 'fallback');
  assert.equal(apiCalls, 2, 'Must not call Gemini while circuit is open');

  // 4) During cooldown: cached identical ball STILL serves ai_cached cleanly
  const cached = await generateCommentaryForBall(sampleBall(4, 'A. Sharma', 4), {
    rawInvoker: invoker,
    breaker,
    now: () => now,
  });
  assert.equal(cached.source, 'ai_cached');
  assert.equal(apiCalls, 2);

  // 5) After 10s cooldown expires -> half_open allows ONE cautious probe; 429 doubles backoff to 20s
  now += 5_000;
  const probeGate1 = breaker.canAttempt(now);
  assert.deepEqual(probeGate1, { allowed: true, isProbe: true });
  assert.equal(breaker.getStatus(now).state, 'half_open');
  const concurrentGate = breaker.canAttempt(now);
  assert.deepEqual(concurrentGate, { allowed: false, isProbe: false }, 'Must allow only ONE half_open probe');

  breaker.recordRateLimit(now);
  assert.equal(breaker.getStatus(now).state, 'open');
  assert.equal(breaker.getStatus(now).consecutiveTrips, 2);
  assert.equal(breaker.getStatus(now).remainingMs, 20_000, 'Second consecutive 429 must double cooldown backoff');

  // 6) Exponential backoff caps cleanly at maxCooldownMs (80s)
  breaker.recordRateLimit(now); // 40s
  assert.equal(breaker.getStatus(now).remainingMs, 40_000);
  breaker.recordRateLimit(now); // 80s
  assert.equal(breaker.getStatus(now).remainingMs, 80_000);
  breaker.recordRateLimit(now); // capped at 80s
  assert.equal(breaker.getStatus(now).remainingMs, 80_000);

  // 7) After cooldown elapses and Gemini recovers -> probe succeeds and closes circuit
  now += 80_000;
  mode = 'ok';
  const recovered = await generateCommentaryForBall(sampleBall(5, 'S. Yadav', 6), {
    rawInvoker: invoker,
    breaker,
    now: () => now,
  });
  assert.equal(recovered.source, 'ai_generated');
  assert.equal(apiCalls, 3);
  assert.equal(breaker.getStatus(now).state, 'closed');
  assert.equal(breaker.getStatus(now).consecutiveTrips, 0);
});

test('chat moderation uses genuine fail-closed local fallback during 429 and rejects when no fallback is available', async () => {
  const safeDuringOutage = await moderateChatMessage('Great bowling spell today!', {
    mode: 'auto',
    moderator: async () => {
      throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
    },
  });
  assert.equal(safeDuringOutage.verdict, 'allow');
  assert.equal(safeDuringOutage.source, 'local_fallback');

  const noFallbackMod = await moderateChatMessage('Great bowling spell today!', {
    mode: 'auto',
    allowLocalFallback: false,
    moderator: async () => {
      throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
    },
  });
  assert.equal(noFallbackMod.verdict, 'unavailable', 'Must fail closed when no safe fallback is available');

  const abusiveDuringOutage = await moderateChatMessage('you are an asshole', {
    mode: 'auto',
    moderator: async () => {
      throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
    },
  });
  assert.equal(abusiveDuringOutage.verdict, 'reject', 'Deterministic rules must still reject abuse even during 429');
});

test('3 consecutive timeouts open commentary circuit breaker to prevent queue buildup', () => {
  const breaker = createCommentaryCircuitBreaker(15_000, 120_000, 3);
  const now = 2_000_000;

  assert.equal(breaker.recordNonRateLimitFailure(now), null);
  assert.equal(breaker.getStatus(now).state, 'closed');
  assert.equal(breaker.recordNonRateLimitFailure(now), null);
  assert.equal(breaker.getStatus(now).state, 'closed');
  const openedFor = breaker.recordNonRateLimitFailure(now);
  assert.equal(openedFor, 15_000);
  assert.equal(breaker.getStatus(now).state, 'open');
  assert.deepEqual(breaker.canAttempt(now + 1000), { allowed: false, isProbe: false });
});
