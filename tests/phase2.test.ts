import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getOverBucket,
  rankLeaderboardRows,
  scorePredictionBucket,
} from '../shared/cricket.ts';
import {
  checkChatRateLimit,
  moderateChatMessage,
  resetChatRateLimit,
} from '../server/chat.ts';

test('prediction scoring awards 10 for exact, 3 for adjacent, and 0 for opposite buckets', () => {
  assert.deepEqual(scorePredictionBucket('0-5', '0-5'), { points: 10, exactHit: true });
  assert.deepEqual(scorePredictionBucket('6-10', '6-10'), { points: 10, exactHit: true });
  assert.deepEqual(scorePredictionBucket('11+', '11+'), { points: 10, exactHit: true });

  assert.deepEqual(scorePredictionBucket('0-5', '6-10'), { points: 3, exactHit: false });
  assert.deepEqual(scorePredictionBucket('6-10', '0-5'), { points: 3, exactHit: false });
  assert.deepEqual(scorePredictionBucket('6-10', '11+'), { points: 3, exactHit: false });
  assert.deepEqual(scorePredictionBucket('11+', '6-10'), { points: 3, exactHit: false });

  assert.deepEqual(scorePredictionBucket('0-5', '11+'), { points: 0, exactHit: false });
  assert.deepEqual(scorePredictionBucket('11+', '0-5'), { points: 0, exactHit: false });
});

test('over bucket boundaries include extras in total runs', () => {
  assert.equal(getOverBucket(0), '0-5');
  assert.equal(getOverBucket(5), '0-5');
  assert.equal(getOverBucket(6), '6-10');
  assert.equal(getOverBucket(10), '6-10');
  assert.equal(getOverBucket(11), '11+');
  assert.equal(getOverBucket(24), '11+');
});

test('leaderboard uses standard competition ranking ordered by points DESC, exactHits DESC, then userId ASC', () => {
  const ranked = rankLeaderboardRows([
    { userId: 'u-charlie', name: 'Charlie', points: 13, exactHits: 1, scoredCount: 2 },
    { userId: 'u-bob', name: 'Bob', points: 13, exactHits: 1, scoredCount: 2 },
    { userId: 'u-alice', name: 'Alice', points: 10, exactHits: 1, scoredCount: 1 },
    { userId: 'u-dana', name: 'Dana', points: 13, exactHits: 0, scoredCount: 5 },
    { userId: 'u-eve', name: 'Eve', points: 20, exactHits: 2, scoredCount: 2 },
  ]);

  assert.deepEqual(
    ranked.map((r) => [r.rank, r.userId]),
    [
      [1, 'u-eve'],
      [2, 'u-bob'],
      [2, 'u-charlie'],
      [4, 'u-dana'],
      [5, 'u-alice'],
    ],
  );
});

test('chat rate limiter allows 5 messages per 10s and blocks the 6th until window expires', () => {
  resetChatRateLimit();
  const baseTime = 1_700_000_000_000;

  for (let i = 0; i < 5; i += 1) {
    const res = checkChatRateLimit('fan-1', baseTime + i * 500);
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 4 - i);
  }

  // 6th message within 10s is rejected.
  const sixth = checkChatRateLimit('fan-1', baseTime + 3000);
  assert.equal(sixth.allowed, false);
  assert.ok(sixth.retryAfterSec >= 1);

  // Another user is unaffected.
  assert.equal(checkChatRateLimit('fan-2', baseTime + 3000).allowed, true);

  // After 10s passes, first timestamp expires and sending resumes.
  const afterWindow = checkChatRateLimit('fan-1', baseTime + 10_001);
  assert.equal(afterWindow.allowed, true);
});

test('chat moderation blocks abusive text, handles outages with unavailable verdict, and allows banter', async () => {
  const abuse = await moderateChatMessage('you are a total asshole', { mode: 'rules_only' });
  assert.equal(abuse.verdict, 'reject');

  const banter = await moderateChatMessage('What a cracking cover drive! Four runs!', {
    mode: 'rules_only',
  });
  assert.equal(banter.verdict, 'allow');

  const outage = await moderateChatMessage('Nice bowling!', { mode: 'down' });
  assert.equal(outage.verdict, 'unavailable');

  // Simulated throwing moderator uses conservative local fallback by default (safe text allowed, ambiguous held).
  const thrownSafe = await moderateChatMessage('What a cracking cover drive!', {
    mode: 'auto',
    moderator: async () => {
      throw new Error('Upstream timeout');
    },
  });
  assert.equal(thrownSafe.verdict, 'allow');
  assert.equal(thrownSafe.source, 'local_fallback');

  // With no safe fallback enabled, an upstream failure strictly fails closed (unavailable).
  const thrownNoFallback = await moderateChatMessage('Is this safe?', {
    mode: 'auto',
    allowLocalFallback: false,
    moderator: async () => {
      throw new Error('Upstream timeout');
    },
  });
  assert.equal(thrownNoFallback.verdict, 'unavailable');
});
