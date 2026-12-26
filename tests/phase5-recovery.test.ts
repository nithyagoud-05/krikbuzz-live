import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BallDoc, PredictionBucket } from '../shared/cricket.ts';
import type { Collections, MatchRecord, OverDoc, PredictionDoc } from '../server/db.ts';
import {
  clearGeminiQuotaCooldown,
  getGeminiQuotaCooldownState,
  isGeminiQuotaCoolingDown,
  recordGeminiQuotaHit,
} from '../server/gemini.ts';
import {
  isOverCompleteForScoring,
  recoverUnscoredOversWithCollections,
  scoreOverWithCollections,
} from '../server/predictions.ts';

const TEAMS: [string, string] = ['Mumbai Mariners', 'Bengaluru Blasters'];
const MATCH_ID = 'demo';
const MAX_OVERS = 5;
const WICKETS_LIMIT = 10;

function makeBall(opts: {
  runId: string;
  seq: number;
  innings?: 1 | 2;
  over: number;
  ball: number;
  batRuns?: number;
  extraType?: BallDoc['extraType'];
  extraRuns?: number;
  wicket?: BallDoc['wicket'];
}): BallDoc {
  const extraType = opts.extraType ?? 'none';
  const extraRuns = opts.extraRuns ?? 0;
  const batRuns = opts.batRuns ?? 0;
  const legal = extraType !== 'wide' && extraType !== 'noball';
  return {
    matchId: MATCH_ID,
    runId: opts.runId,
    seq: opts.seq,
    innings: opts.innings ?? 1,
    over: opts.over,
    ball: opts.ball,
    legal,
    striker: 'A. Sharma',
    nonStriker: 'R. Kulkarni',
    bowler: 'M. Siraj',
    batRuns,
    extraType,
    extraRuns,
    totalRuns: batRuns + extraRuns,
    wicket: opts.wicket ?? null,
    createdAt: new Date().toISOString(),
  };
}

function makeSixLegalBalls(runId: string, innings: 1 | 2, over: number, seqStart: number, runsPerBall: number[]): BallDoc[] {
  return runsPerBall.map((batRuns, idx) =>
    makeBall({
      runId,
      seq: seqStart + idx,
      innings,
      over,
      ball: idx + 1,
      batRuns,
    }),
  );
}

interface MockStore {
  match: MatchRecord;
  balls: BallDoc[];
  overs: OverDoc[];
  predictions: (PredictionDoc & { _id: string })[];
  failBulkWriteOnce?: boolean;
  opOrder: string[];
}

function createMockCols(store: MockStore): Pick<Collections, 'matches' | 'balls' | 'overs' | 'predictions'> {
  const matches = {
    async findOne(filter: { id?: string }) {
      if (filter.id && store.match.id !== filter.id) return null;
      return store.match;
    },
  };

  const balls = {
    find(filter: { matchId?: string; runId?: string; innings?: number; over?: number }) {
      const matched = store.balls.filter((b) => {
        if (filter.matchId !== undefined && b.matchId !== filter.matchId) return false;
        if (filter.runId !== undefined && b.runId !== filter.runId) return false;
        if (filter.innings !== undefined && b.innings !== filter.innings) return false;
        if (filter.over !== undefined && b.over !== filter.over) return false;
        return true;
      });
      return {
        sort(spec: { seq?: number }) {
          const sorted = [...matched].sort((a, b) => (spec.seq === -1 ? b.seq - a.seq : a.seq - b.seq));
          return {
            async toArray() {
              return sorted;
            },
          };
        },
        async toArray() {
          return matched;
        },
      };
    },
  };

  const overs = {
    find(filter: { matchId?: string; status?: string }) {
      const matched = store.overs.filter((o) => {
        if (filter.matchId !== undefined && o.matchId !== filter.matchId) return false;
        if (filter.status !== undefined && o.status !== filter.status) return false;
        return true;
      });
      return {
        async toArray() {
          return matched;
        },
      };
    },
    async updateOne(
      filter: { matchId: string; runId: string; innings: 1 | 2; over: number },
      update: { $set?: Partial<OverDoc>; $setOnInsert?: Partial<OverDoc> },
      options?: { upsert?: boolean },
    ) {
      store.opOrder.push('overs.updateOne');
      const idx = store.overs.findIndex(
        (o) =>
          o.matchId === filter.matchId &&
          o.runId === filter.runId &&
          o.innings === filter.innings &&
          o.over === filter.over,
      );
      if (idx === -1) {
        if (options?.upsert) {
          store.overs.push({
            ...(update.$setOnInsert as OverDoc),
            ...(update.$set as Partial<OverDoc>),
          } as OverDoc);
        }
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: options?.upsert ? 1 : 0 };
      }
      store.overs[idx] = { ...store.overs[idx], ...(update.$set ?? {}) };
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
    },
  };

  const predictions = {
    find(filter: { matchId?: string; runId?: string; innings?: number; over?: number; points?: null }) {
      const matched = store.predictions.filter((p) => {
        if (filter.matchId !== undefined && p.matchId !== filter.matchId) return false;
        if (filter.runId !== undefined && p.runId !== filter.runId) return false;
        if (filter.innings !== undefined && p.innings !== filter.innings) return false;
        if (filter.over !== undefined && p.over !== filter.over) return false;
        if (filter.points === null && p.points !== null) return false;
        return true;
      });
      return {
        async toArray() {
          return matched;
        },
      };
    },
    async bulkWrite(
      ops: { updateOne: { filter: { _id: string }; update: { $set: Partial<PredictionDoc> } } }[],
    ) {
      store.opOrder.push('predictions.bulkWrite');
      if (store.failBulkWriteOnce) {
        store.failBulkWriteOnce = false;
        throw new Error('Simulated transient bulkWrite failure');
      }
      for (const op of ops) {
        const target = store.predictions.find((p) => p._id === op.updateOne.filter._id);
        if (target) {
          Object.assign(target, op.updateOne.update.$set);
        }
      }
      return { modifiedCount: ops.length };
    },
  };

  return {
    matches: matches as unknown as Collections['matches'],
    balls: balls as unknown as Collections['balls'],
    overs: overs as unknown as Collections['overs'],
    predictions: predictions as unknown as Collections['predictions'],
  };
}

function makeBaseMatch(): MatchRecord {
  return {
    id: MATCH_ID,
    title: 'Mumbai Mariners vs Bengaluru Blasters',
    venue: 'Wankhede Exhibition Ground',
    teams: TEAMS,
    lineups: [['A. Sharma', 'R. Kulkarni'], ['D. Padikkal', 'S. Gill']],
    bowlers: [['B. Kumar'], ['M. Siraj']],
    maxOvers: MAX_OVERS,
    wicketsLimit: WICKETS_LIMIT,
    simState: {
      runId: 'run-1',
      innings: 1,
      legalBallsInInnings: 6,
      wicketsInInnings: 0,
      runsInInnings: 8,
      target: null,
      striker: 'A. Sharma',
      nonStriker: 'R. Kulkarni',
      bowler: 'M. Siraj',
      nextBatterIdx: 2,
      currentOverBowlerIdx: 0,
      completedRuns: [],
      lastSeq: 6,
      status: 'live',
      pauseTicks: 0,
      simActive: false,
    },
    updatedAt: new Date().toISOString(),
  };
}

function makePred(
  id: string,
  runId: string,
  innings: 1 | 2,
  over: number,
  bucket: PredictionBucket,
): PredictionDoc & { _id: string } {
  return {
    _id: id,
    userId: `user-${id}`,
    matchId: MATCH_ID,
    runId,
    innings,
    over,
    bucket,
    points: null,
    exactHit: null,
    actualRuns: null,
    actualBucket: null,
    createdAt: new Date().toISOString(),
    scoredAt: null,
  };
}

test('Window A: recovers locked complete over after crash between ball commit and scoring', async () => {
  const store: MockStore = {
    match: makeBaseMatch(),
    balls: makeSixLegalBalls('run-1', 1, 1, 1, [1, 2, 0, 4, 1, 0]), // 8 runs -> bucket 6-10
    overs: [{ matchId: MATCH_ID, runId: 'run-1', innings: 1, over: 1, status: 'locked' }],
    predictions: [
      makePred('p1', 'run-1', 1, 1, '6-10'), // exact = 10
      makePred('p2', 'run-1', 1, 1, '11+'), // adjacent = 3
    ],
    opOrder: [],
  };
  const cols = createMockCols(store);

  const res = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(res.recovered.length, 1);
  assert.equal(res.skippedIncomplete, 0);
  assert.equal(res.recovered[0].runs, 8);
  assert.equal(res.recovered[0].bucket, '6-10');
  assert.equal(store.overs[0].status, 'scored');
  assert.equal(store.predictions[0].points, 10);
  assert.equal(store.predictions[1].points, 3);
  assert.deepEqual(store.opOrder, ['predictions.bulkWrite', 'overs.updateOne']);
});

test('Window B: bulkWrite failure leaves over locked so subsequent recovery finishes cleanly', async () => {
  const store: MockStore = {
    match: makeBaseMatch(),
    balls: makeSixLegalBalls('run-1', 1, 1, 1, [2, 2, 2, 2, 2, 2]), // 12 runs -> 11+
    overs: [{ matchId: MATCH_ID, runId: 'run-1', innings: 1, over: 1, status: 'locked' }],
    predictions: [makePred('p1', 'run-1', 1, 1, '11+')],
    failBulkWriteOnce: true,
    opOrder: [],
  };
  const cols = createMockCols(store);

  await assert.rejects(
    () => scoreOverWithCollections(cols, MATCH_ID, 'run-1', 1, 1),
    /bulkWrite failure/,
  );
  assert.equal(store.overs[0].status, 'locked', 'Over must remain locked when bulkWrite fails');
  assert.equal(store.predictions[0].points, null);

  const recovered = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(recovered.recovered.length, 1);
  assert.equal(store.overs[0].status, 'scored');
  assert.equal(store.predictions[0].points, 10);
});

test('Window C: recovers prediction with points: null even if over was already marked scored', async () => {
  const store: MockStore = {
    match: makeBaseMatch(),
    balls: makeSixLegalBalls('run-1', 1, 1, 1, [0, 1, 0, 1, 1, 1]), // 4 runs -> 0-5
    overs: [{ matchId: MATCH_ID, runId: 'run-1', innings: 1, over: 1, status: 'scored', runs: 4, bucket: '0-5' }],
    predictions: [makePred('p1', 'run-1', 1, 1, '0-5')],
    opOrder: [],
  };
  const cols = createMockCols(store);

  const res = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(res.recovered.length, 1);
  assert.equal(store.predictions[0].points, 10);
  assert.equal(store.predictions[0].exactHit, true);
});

test('Double recovery is idempotent and emits zero duplicate recoveries', async () => {
  const store: MockStore = {
    match: makeBaseMatch(),
    balls: makeSixLegalBalls('run-1', 1, 1, 1, [1, 1, 1, 1, 1, 1]), // 6 runs -> 6-10
    overs: [{ matchId: MATCH_ID, runId: 'run-1', innings: 1, over: 1, status: 'locked' }],
    predictions: [makePred('p1', 'run-1', 1, 1, '6-10')],
    opOrder: [],
  };
  const cols = createMockCols(store);

  const first = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(first.recovered.length, 1);
  const second = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(second.recovered.length, 0);
  assert.equal(store.predictions[0].points, 10);
});

test('Incomplete over (5 legal balls) is refused by guard and recovery', async () => {
  const partialBalls = makeSixLegalBalls('run-1', 1, 1, 1, [1, 1, 1, 1, 1]);
  assert.equal(isOverCompleteForScoring(partialBalls, 1, 1, TEAMS, MAX_OVERS, WICKETS_LIMIT), false);

  const store: MockStore = {
    match: makeBaseMatch(),
    balls: partialBalls,
    overs: [{ matchId: MATCH_ID, runId: 'run-1', innings: 1, over: 1, status: 'locked' }],
    predictions: [makePred('p1', 'run-1', 1, 1, '0-5')],
    opOrder: [],
  };
  const cols = createMockCols(store);

  const res = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(res.recovered.length, 0);
  assert.equal(res.skippedIncomplete, 1);
  assert.equal(store.overs[0].status, 'locked');
  assert.equal(store.predictions[0].points, null);
});

test('Wides and no-balls do not count toward 6 legal deliveries, and extras count in scored run total', async () => {
  const withFiveLegalAndExtras: BallDoc[] = [
    ...makeSixLegalBalls('run-1', 1, 1, 1, [1, 0, 2, 0, 1]),
    makeBall({ runId: 'run-1', seq: 6, over: 1, ball: 6, extraType: 'wide', extraRuns: 1 }),
    makeBall({ runId: 'run-1', seq: 7, over: 1, ball: 6, extraType: 'wide', extraRuns: 1 }),
    makeBall({ runId: 'run-1', seq: 8, over: 1, ball: 6, extraType: 'noball', extraRuns: 1, batRuns: 2 }),
  ];
  assert.equal(isOverCompleteForScoring(withFiveLegalAndExtras, 1, 1, TEAMS, MAX_OVERS, WICKETS_LIMIT), false);

  const completeWithExtras: BallDoc[] = [
    ...withFiveLegalAndExtras,
    makeBall({ runId: 'run-1', seq: 9, over: 1, ball: 6, batRuns: 1 }), // total = 4 + 1 + 1 + 3 + 1 = 10 -> 6-10
  ];
  assert.equal(isOverCompleteForScoring(completeWithExtras, 1, 1, TEAMS, MAX_OVERS, WICKETS_LIMIT), true);

  const store: MockStore = {
    match: makeBaseMatch(),
    balls: completeWithExtras,
    overs: [{ matchId: MATCH_ID, runId: 'run-1', innings: 1, over: 1, status: 'locked' }],
    predictions: [makePred('p1', 'run-1', 1, 1, '6-10')],
    opOrder: [],
  };
  const cols = createMockCols(store);
  const res = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(res.recovered.length, 1);
  assert.equal(res.recovered[0].runs, 10);
  assert.equal(res.recovered[0].bucket, '6-10');
  assert.equal(store.predictions[0].points, 10);
});

test('All-out mid-over in Innings 1 and successful chase mid-over in Innings 2 are eligible for recovery', () => {
  // All-out in 3 balls (wicketsLimit = 3)
  const allOutBalls: BallDoc[] = [
    makeBall({ runId: 'run-ao', seq: 1, innings: 1, over: 1, ball: 1, wicket: { kind: 'bowled', outBatter: 'A. Sharma' } }),
    makeBall({ runId: 'run-ao', seq: 2, innings: 1, over: 1, ball: 2, wicket: { kind: 'lbw', outBatter: 'B. Batter' } }),
    makeBall({ runId: 'run-ao', seq: 3, innings: 1, over: 1, ball: 3, wicket: { kind: 'caught', outBatter: 'C. Batter' } }),
  ];
  assert.equal(isOverCompleteForScoring(allOutBalls, 1, 1, TEAMS, MAX_OVERS, 3), true);

  // Successful chase mid-over in Innings 2 (Innings 1 scored 4 -> target 5, Innings 2 scores 6 on ball 1)
  const chaseBalls: BallDoc[] = [
    ...makeSixLegalBalls('run-ch', 1, 1, 1, [1, 1, 1, 1, 0, 0]),
    ...makeSixLegalBalls('run-ch', 1, 2, 7, [0, 0, 0, 0, 0, 0]),
    ...makeSixLegalBalls('run-ch', 1, 3, 13, [0, 0, 0, 0, 0, 0]),
    ...makeSixLegalBalls('run-ch', 1, 4, 19, [0, 0, 0, 0, 0, 0]),
    ...makeSixLegalBalls('run-ch', 1, 5, 25, [0, 0, 0, 0, 0, 0]),
    makeBall({ runId: 'run-ch', seq: 31, innings: 2, over: 1, ball: 1, batRuns: 6 }),
  ];
  assert.equal(isOverCompleteForScoring(chaseBalls, 2, 1, TEAMS, MAX_OVERS, 10), true);
});

test('Abandoned partial over from forceNextRun is never scored', async () => {
  const store: MockStore = {
    match: makeBaseMatch(),
    balls: [
      ...makeSixLegalBalls('run-old', 1, 1, 1, [1, 1, 1, 1, 1, 1]), // over 1 complete
      ...makeSixLegalBalls('run-old', 1, 2, 7, [4, 2]), // over 2 abandoned mid-over by forceNextRun
      ...makeSixLegalBalls('run-new', 1, 1, 9, [1, 0]), // new active run in progress
    ],
    overs: [
      { matchId: MATCH_ID, runId: 'run-old', innings: 1, over: 1, status: 'scored', runs: 6, bucket: '6-10' },
      { matchId: MATCH_ID, runId: 'run-old', innings: 1, over: 2, status: 'locked' },
    ],
    predictions: [makePred('p1', 'run-old', 1, 2, '6-10')],
    opOrder: [],
  };
  const cols = createMockCols(store);

  const res = await recoverUnscoredOversWithCollections(cols, MATCH_ID);
  assert.equal(res.recovered.length, 0);
  assert.equal(res.skippedIncomplete, 1);
  assert.equal(store.overs[1].status, 'locked');
  assert.equal(store.predictions[0].points, null);
});

test('Shared Gemini quota cooldown activates with exponential backoff and clears on recovery', () => {
  clearGeminiQuotaCooldown();
  const base = 1_000_000;
  assert.equal(isGeminiQuotaCoolingDown(base), false);

  recordGeminiQuotaHit(base);
  const first = getGeminiQuotaCooldownState(base);
  assert.equal(first.coolingDown, true);
  assert.equal(first.consecutiveTrips, 1);
  assert.ok(first.retryAfterMs >= 5_000);

  recordGeminiQuotaHit(base);
  const second = getGeminiQuotaCooldownState(base);
  assert.equal(second.consecutiveTrips, 2);
  assert.ok(second.retryAfterMs >= first.retryAfterMs);

  clearGeminiQuotaCooldown();
  assert.equal(isGeminiQuotaCoolingDown(base), false);
  assert.equal(getGeminiQuotaCooldownState(base).consecutiveTrips, 0);
});
