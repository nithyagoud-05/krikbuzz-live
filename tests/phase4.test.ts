import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildScorecard,
  getOverBucket,
  rankLeaderboardRows,
  scorePredictionBucket,
} from '../shared/cricket.ts';
import type { BallDoc } from '../shared/cricket.ts';
import { computeGroundedAnswer, routeAskQuestion } from '../server/ask.ts';
import { verifyDummyPassword } from '../server/auth.ts';
import {
  enqueueCommentary,
  generateCommentaryForBall,
  resetCommentaryStateForTests,
} from '../server/commentary.ts';
import { createSlidingRateLimiter } from '../server/gemini.ts';
import { computeRecapFacts } from '../server/recap.ts';
import { getWsClientIp } from '../server/ws.ts';

function makeBall(overrides: Partial<BallDoc> & { seq: number }): BallDoc {
  const batRuns = overrides.batRuns ?? 0;
  const extraType = overrides.extraType ?? 'none';
  const extraRuns = overrides.extraRuns ?? 0;
  const legal = overrides.legal ?? (extraType !== 'wide' && extraType !== 'noball');
  return {
    matchId: 'demo',
    runId: 'run-p4',
    innings: 1,
    over: 1,
    ball: 1,
    legal,
    striker: 'A. Sharma',
    nonStriker: 'R. Kulkarni',
    bowler: 'M. Siraj',
    batRuns,
    extraType,
    extraRuns,
    totalRuns: batRuns + extraRuns,
    wicket: null,
    createdAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

test('cross-phase flow: replay, prediction scoring, leaderboard, grounded Ask, Catch Me Up, and commentary fallback agree', async () => {
  const balls: BallDoc[] = [
    // Innings 1 (1-over match with wide, noball, four, six, bye, wicket)
    makeBall({ seq: 1, innings: 1, over: 1, ball: 1, extraType: 'wide', extraRuns: 1 }),
    makeBall({ seq: 2, innings: 1, over: 1, ball: 1, batRuns: 4 }),
    makeBall({ seq: 3, innings: 1, over: 1, ball: 2, extraType: 'noball', extraRuns: 1, batRuns: 6 }),
    makeBall({ seq: 4, innings: 1, over: 1, ball: 2, batRuns: 2 }),
    makeBall({ seq: 5, innings: 1, over: 1, ball: 3, extraType: 'bye', extraRuns: 1 }),
    makeBall({ seq: 6, innings: 1, over: 1, ball: 4, wicket: { kind: 'caught', outBatter: 'R. Kulkarni', fielder: 'S. Gill' }, striker: 'R. Kulkarni', nonStriker: 'A. Sharma' }),
    makeBall({ seq: 7, innings: 1, over: 1, ball: 5, batRuns: 0, striker: 'V. Nair', nonStriker: 'A. Sharma' }),
    makeBall({ seq: 8, innings: 1, over: 1, ball: 6, wicket: { kind: 'run_out', outBatter: 'V. Nair', fielder: 'P. Patel' }, striker: 'V. Nair', nonStriker: 'A. Sharma' }),
    // Innings 2 chase (target = 16)
    makeBall({ seq: 9, innings: 2, over: 1, ball: 1, striker: 'D. Padikkal', nonStriker: 'S. Gill', bowler: 'B. Kumar', batRuns: 6 }),
    makeBall({ seq: 10, innings: 2, over: 1, ball: 2, striker: 'D. Padikkal', nonStriker: 'S. Gill', bowler: 'B. Kumar', batRuns: 4 }),
    makeBall({ seq: 11, innings: 2, over: 1, ball: 3, striker: 'D. Padikkal', nonStriker: 'S. Gill', bowler: 'B. Kumar', batRuns: 6 }),
  ];
  const validSeqs = new Set(balls.map((b) => b.seq));

  // Phase 1: deterministic replay regardless of order
  const scOrdered = buildScorecard(balls, ['Mumbai Mariners', 'Bengaluru Blasters'], 1, 10);
  const scShuffled = buildScorecard([...balls].reverse(), ['Mumbai Mariners', 'Bengaluru Blasters'], 1, 10);
  assert.deepEqual(scShuffled, scOrdered);
  assert.equal(scOrdered.innings[0].runs, 15);
  assert.equal(scOrdered.innings[0].wickets, 2);
  assert.equal(scOrdered.innings[0].bowlers[0].wickets, 1); // run_out excluded
  assert.equal(scOrdered.target, 16);
  assert.equal(scOrdered.status, 'completed');

  // Phase 2: prediction bucket + ranking
  const inn1Bucket = getOverBucket(scOrdered.innings[0].runs);
  assert.equal(inn1Bucket, '11+');
  const exact = scorePredictionBucket('11+', inn1Bucket);
  const adjacent = scorePredictionBucket('6-10', inn1Bucket);
  const miss = scorePredictionBucket('0-5', inn1Bucket);
  const board = rankLeaderboardRows([
    { userId: 'u-b', name: 'Fan B', points: adjacent.points, exactHits: adjacent.exactHit ? 1 : 0, scoredCount: 1 },
    { userId: 'u-a', name: 'Fan A', points: exact.points, exactHits: exact.exactHit ? 1 : 0, scoredCount: 1 },
    { userId: 'u-c', name: 'Fan C', points: miss.points, exactHits: miss.exactHit ? 1 : 0, scoredCount: 1 },
  ]);
  assert.deepEqual(board.map((r) => [r.rank, r.userId, r.points]), [
    [1, 'u-a', 10],
    [2, 'u-b', 3],
    [3, 'u-c', 0],
  ]);

  // Phase 3: Grounded Ask, player regex improvement, Recap, and safe commentary fallback
  const playerRoute = await routeAskQuestion('How many runs did Sharma score?', {
    rawInvoker: async () => {
      throw new Error('Offline AI');
    },
  });
  assert.equal(playerRoute.routerSource, 'rules');
  assert.equal(playerRoute.parsed.intent, 'player_stats');
  assert.equal(playerRoute.parsed.playerQuery, 'sharma');

  const playerAns = computeGroundedAnswer(playerRoute.parsed, balls, ['Mumbai Mariners', 'Bengaluru Blasters'], 1, 10);
  assert.equal(playerAns.refused, false);
  assert.match(playerAns.answer, /A\. Sharma/);
  assert.match(playerAns.answer, /12/);
  assert.ok(playerAns.evidenceSeqs.every((s) => validSeqs.has(s)));

  const recap = computeRecapFacts({
    matchId: 'demo',
    runId: 'run-p4',
    requestedRunId: 'run-p4',
    sinceSeq: 3,
    allRunBalls: balls,
    teams: ['Mumbai Mariners', 'Bengaluru Blasters'],
    maxOvers: 1,
    wicketsLimit: 10,
    earliestRetainedSeq: 1,
  });
  assert.equal(recap.missedBalls, 8);
  assert.equal(recap.inningsChanged, true);
  assert.equal(recap.wickets, 2);
  assert.equal(recap.worthShowing, true);

  resetCommentaryStateForTests();
  const comm = await generateCommentaryForBall(balls[2], {
    useCache: false,
    rawInvoker: async () => {
      throw new Error('LLM outage');
    },
    maxRetries: 0,
  });
  assert.equal(comm.source, 'fallback');
  assert.match(comm.text, /No-ball/);
});

test('getWsClientIp reads right-most proxy hop safely and ignores spoofed left-most IP', () => {
  assert.equal(getWsClientIp('10.0.0.1', '1.2.3.4, 203.0.113.9'), '203.0.113.9');
  assert.equal(getWsClientIp('10.0.0.1', ['1.2.3.4', '198.51.100.7']), '198.51.100.7');
  assert.equal(getWsClientIp('127.0.0.1', undefined), '127.0.0.1');
  assert.equal(getWsClientIp(undefined, ''), 'unknown');
});

test('concurrent commentary enqueue deduplicates identical ball and allows distinct balls', () => {
  resetCommentaryStateForTests();
  const dup = makeBall({ seq: 50, batRuns: 4 });
  const results = [
    enqueueCommentary(dup),
    enqueueCommentary(dup),
    enqueueCommentary(dup),
    enqueueCommentary(makeBall({ seq: 51, batRuns: 6 })),
  ];
  assert.deepEqual(results, [true, false, false, true]);
  resetCommentaryStateForTests();
});

test('concurrent burst rate limiting enforces exact quota and verifyDummyPassword returns false', async () => {
  const limiter = createSlidingRateLimiter(5, 10_000);
  const now = 5_000_000;
  const checks = Array.from({ length: 12 }, () => limiter.check('burst-ip', now).allowed);
  assert.equal(checks.filter(Boolean).length, 5);
  assert.equal(checks.filter((v) => !v).length, 7);

  const ok = await verifyDummyPassword('wrong-password-123');
  assert.equal(ok, false);
});
