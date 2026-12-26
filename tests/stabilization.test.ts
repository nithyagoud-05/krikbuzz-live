import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { BallDoc } from '../shared/cricket.ts';
import { getNextPermittedPredictionTarget } from '../shared/cricket.ts';
import {
  computeGroundedAnswer,
  detectHistoricalOrExternalQuestion,
  routeAskQuestion,
} from '../server/ask.ts';
import {
  checkChatRateLimit,
  moderateChatMessage,
  resetChatRateLimit,
  runGeminiModerationWithQuota,
} from '../server/chat.ts';
import {
  clearGeminiQuotaCooldown,
  getGeminiQuotaCooldownState,
  isGeminiQuotaCoolingDown,
} from '../server/gemini.ts';

function makeBall(overrides: Partial<BallDoc> & Pick<BallDoc, 'seq' | 'over' | 'ball'>): BallDoc {
  return {
    matchId: 'match-1',
    runId: 'run-1',
    innings: 1,
    striker: 'Rohit Sharma',
    nonStriker: 'Virat Kohli',
    bowler: 'Jasprit Bumrah',
    batRuns: 1,
    extraType: 'none',
    extraRuns: 0,
    legal: true,
    wicket: null,
    totalRuns: (overrides.batRuns ?? 1) + (overrides.extraRuns ?? 0),
    createdAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

describe('Ask historical & external scope guard', () => {
  const sampleBalls: BallDoc[] = [
    makeBall({ seq: 1, over: 1, ball: 1, batRuns: 4, totalRuns: 4 }),
    makeBall({ seq: 2, over: 1, ball: 2, batRuns: 6, totalRuns: 10 - 4 }),
  ];

  const failIfCalled = async () => {
    throw new Error('Gemini router must not be called for guarded historical questions');
  };

  it('refuses historical, career, and tournament questions via guard before Gemini', async () => {
    const prompts = [
      'How did Rohit perform in 2023?',
      "What is Virat's career average?",
      'Who won the 2019 World Cup?',
    ];

    for (const q of prompts) {
      assert.equal(detectHistoricalOrExternalQuestion(q), true, `Expected guard hit for: ${q}`);
      const routed = await routeAskQuestion(q, { rawInvoker: failIfCalled });
      assert.equal(routed.routerSource, 'guard', `Expected routerSource=guard for: ${q}`);
      assert.equal(routed.parsed.intent, 'unsupported');
      assert.equal(routed.parsed.refusalReason, 'historical');

      const computed = computeGroundedAnswer(routed.parsed, sampleBalls, ['India', 'Australia'], 5);
      assert.equal(computed.refused, true);
      assert.deepEqual(computed.evidenceSeqs, []);
      assert.equal(computed.source, 'refused');
    }
  });

  it('continues to route and answer current-match factual questions deterministically', async () => {
    const offlineInvoker = async () => {
      throw new Error('offline');
    };

    const scoreRoute = await routeAskQuestion('What is the current score?', { rawInvoker: offlineInvoker });
    assert.equal(scoreRoute.parsed.intent, 'current_score');
    const scoreAnswer = computeGroundedAnswer(scoreRoute.parsed, sampleBalls, ['India', 'Australia'], 5);
    assert.equal(scoreAnswer.refused, false);
    assert.match(scoreAnswer.answer, /10\/0/);
    assert.deepEqual(scoreAnswer.evidenceSeqs, [2]);

    const batterRoute = await routeAskQuestion('Who is the top batter?', { rawInvoker: offlineInvoker });
    assert.equal(batterRoute.parsed.intent, 'top_batter');
    const batterAnswer = computeGroundedAnswer(batterRoute.parsed, sampleBalls, ['India', 'Australia'], 5);
    assert.equal(batterAnswer.refused, false);
    assert.match(batterAnswer.answer, /Rohit Sharma/);

    const rohitTodayRoute = await routeAskQuestion('How did Rohit do today?', { rawInvoker: offlineInvoker });
    assert.equal(rohitTodayRoute.parsed.intent, 'player_stats');
    assert.equal(rohitTodayRoute.parsed.playerQuery, 'rohit');
    const rohitTodayAnswer = computeGroundedAnswer(rohitTodayRoute.parsed, sampleBalls, ['India', 'Australia'], 5);
    assert.equal(rohitTodayAnswer.refused, false);
    assert.match(rohitTodayAnswer.answer, /Rohit Sharma/);
  });
});

describe('Chat moderation quota cooldown & rate limiting', () => {
  beforeEach(() => {
    clearGeminiQuotaCooldown();
    resetChatRateLimit();
  });

  afterEach(() => {
    clearGeminiQuotaCooldown();
    resetChatRateLimit();
  });

  it('allows harmless messages and rejects abusive messages deterministically or via model', async () => {
    const allowed = await runGeminiModerationWithQuota(
      'What a cracking cover drive!',
      async () => JSON.stringify({ safe: true, reason: 'sports banter' }),
    );
    assert.equal(allowed.verdict, 'allow');

    const modelRejected = await runGeminiModerationWithQuota(
      'You are awful and unwelcome here',
      async () => JSON.stringify({ safe: false, reason: 'Harassment directed at users.' }),
    );
    assert.equal(modelRejected.verdict, 'reject');

    const ruleRejected = await moderateChatMessage('go die you idiot', { mode: 'rules_only' });
    assert.equal(ruleRejected.verdict, 'reject');
  });

  it('trips shared quota cooldown on 429, short-circuits subsequent calls, and recovers after expiry', async () => {
    const t0 = 1_700_000_000_000;
    let calls = 0;
    const rateLimitedInvoker = async () => {
      calls += 1;
      const err = new Error('429 RESOURCE_EXHAUSTED quota exceeded') as Error & { status: number };
      err.status = 429;
      throw err;
    };

    const first = await runGeminiModerationWithQuota('Nice shot!', rateLimitedInvoker, t0);
    assert.equal(first.verdict, 'unavailable');
    assert.ok(first.retryAfterSec && first.retryAfterSec > 0);
    assert.equal(calls, 1);
    assert.equal(isGeminiQuotaCoolingDown(t0 + 1000), true);

    const state = getGeminiQuotaCooldownState(t0);
    assert.equal(state.consecutiveTrips, 1);
    assert.ok(state.retryAfterMs > 0 && state.retryAfterMs <= 60_000);

    // Second call during cooldown must short-circuit without invoking Gemini again.
    const second = await runGeminiModerationWithQuota('Great bowling!', rateLimitedInvoker, t0 + 1000);
    assert.equal(second.verdict, 'unavailable');
    assert.ok(second.retryAfterSec && second.retryAfterSec > 0);
    assert.equal(calls, 1);

    // Once cooldown expires, a valid response clears the cooldown and allows the message.
    const afterExpiry = t0 + state.retryAfterMs + 1000;
    const recovered = await runGeminiModerationWithQuota(
      'Come on India!',
      async () => {
        calls += 1;
        return JSON.stringify({ safe: true, reason: 'ok' });
      },
      afterExpiry,
    );
    assert.equal(recovered.verdict, 'allow');
    assert.equal(calls, 2);
    assert.equal(isGeminiQuotaCoolingDown(afterExpiry), false);
  });

  it('fails closed as unavailable on timeout', async () => {
    const timedOut = await runGeminiModerationWithQuota(
      'Great over',
      async () => new Promise<string>(() => {
        // intentionally never resolves to trigger timeout
      }),
    );
    assert.equal(timedOut.verdict, 'unavailable');
  });

  it('rate-limits the 6th message within 10 seconds with retryAfterSec >= 1', () => {
    const t0 = 1_700_000_010_000;
    for (let i = 0; i < 5; i += 1) {
      const res = checkChatRateLimit('user-rate-test', t0 + i * 500);
      assert.equal(res.allowed, true);
    }
    const sixth = checkChatRateLimit('user-rate-test', t0 + 3_000);
    assert.equal(sixth.allowed, false);
    assert.ok(sixth.retryAfterSec >= 1);
  });
});

describe('getNextPermittedPredictionTarget', () => {
  it('returns the exact single upcoming permitted over across match lifecycle states', () => {
    // Match start
    assert.deepEqual(
      getNextPermittedPredictionTarget(
        { status: 'live', innings: 1, legalBallsInInnings: 0, maxOvers: 5 },
        new Set(),
      ),
      { innings: 1, over: 1 },
    );

    // After a wide on 1.1 (0 legal balls, over 1 already blocked by ball/lock)
    assert.deepEqual(
      getNextPermittedPredictionTarget(
        { status: 'live', innings: 1, legalBallsInInnings: 0, maxOvers: 5 },
        new Set(['1:1']),
      ),
      { innings: 1, over: 2 },
    );

    // Mid over 2
    assert.deepEqual(
      getNextPermittedPredictionTarget(
        { status: 'live', innings: 1, legalBallsInInnings: 7, maxOvers: 5 },
        new Set(['1:1', '1:2']),
      ),
      { innings: 1, over: 3 },
    );

    // Final over of innings 1 already started
    assert.deepEqual(
      getNextPermittedPredictionTarget(
        { status: 'live', innings: 1, legalBallsInInnings: 25, maxOvers: 5 },
        new Set(['1:5']),
      ),
      { innings: 2, over: 1 },
    );

    // Innings break
    assert.deepEqual(
      getNextPermittedPredictionTarget(
        { status: 'innings_break', innings: 1, legalBallsInInnings: 30, maxOvers: 5 },
        new Set(['1:1', '1:2', '1:3', '1:4', '1:5']),
      ),
      { innings: 2, over: 1 },
    );

    // Innings 2 final over already started -> no remaining targets
    assert.equal(
      getNextPermittedPredictionTarget(
        { status: 'live', innings: 2, legalBallsInInnings: 25, maxOvers: 5 },
        new Set(['2:5']),
      ),
      null,
    );

    // Completed match -> null
    assert.equal(
      getNextPermittedPredictionTarget(
        { status: 'completed', innings: 2, legalBallsInInnings: 30, maxOvers: 5 },
        new Set(['2:1', '2:2', '2:3', '2:4', '2:5']),
      ),
      null,
    );
  });
});
