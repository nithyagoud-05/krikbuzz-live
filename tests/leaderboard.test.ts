import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankLeaderboardRows } from '../shared/cricket.ts';
import type { Collections, PredictionDoc, UserDoc } from '../server/db.ts';
import { getMatchLeaderboardWithCollections } from '../server/predictions.ts';
import {
  P2_TEST_EMAIL_PATTERN,
  VERIFIED_P2_TEST_USER_IDS,
  flagVerifiedP2TestAccounts,
} from '../server/test-accounts.ts';

function createInMemoryLeaderboardCols(
  initialPredictions: PredictionDoc[],
  initialUsers: Pick<UserDoc, 'id' | 'name' | 'isTestAccount'>[],
) {
  let lastPipeline: Record<string, unknown>[] = [];

  const cols = {
    predictions: {
      aggregate(pipeline: Record<string, unknown>[]) {
        lastPipeline = pipeline;
        return {
          async toArray() {
            const matchStage = pipeline[0] as {
              $match?: { matchId?: string; points?: unknown; userId?: { $nin?: string[] } };
            };
            const matchId = matchStage.$match?.matchId;
            const excludedIds = new Set(matchStage.$match?.userId?.$nin ?? []);

            // Mirror the exact pipeline semantics: scored only, excluding $nin userIds -> sort latest -> dedup per (userId, runId, innings, over) -> sum per userId.
            const filtered = initialPredictions
              .filter((p) => p.matchId === matchId && p.points !== null && !excludedIds.has(p.userId))
              .sort(
                (a, b) =>
                  (b.scoredAt ?? '').localeCompare(a.scoredAt ?? '') ||
                  b.createdAt.localeCompare(a.createdAt),
              );

            const byUserOver = new Map<string, PredictionDoc>();
            for (const doc of filtered) {
              const key = `${doc.userId}:${doc.runId}:${doc.innings}:${doc.over}`;
              if (!byUserOver.has(key)) {
                byUserOver.set(key, doc);
              }
            }

            const byUser = new Map<
              string,
              { _id: string; points: number; exactHits: number; scoredCount: number }
            >();
            for (const doc of byUserOver.values()) {
              const prev = byUser.get(doc.userId) ?? {
                _id: doc.userId,
                points: 0,
                exactHits: 0,
                scoredCount: 0,
              };
              prev.points += doc.points ?? 0;
              prev.exactHits += doc.exactHit ? 1 : 0;
              prev.scoredCount += 1;
              byUser.set(doc.userId, prev);
            }

            return [...byUser.values()];
          },
        };
      },
    },
    users: {
      find(filter: { id?: { $in?: string[] } }) {
        const ids = new Set(filter.id?.$in ?? []);
        return {
          async toArray() {
            return initialUsers.filter((u) => ids.has(u.id));
          },
        };
      },
    },
  };

  return {
    cols: cols as unknown as Pick<Collections, 'predictions' | 'users'>,
    getLastPipeline: () => lastPipeline,
  };
}

function makePrediction(overrides: Partial<PredictionDoc> & { userId: string }): PredictionDoc {
  return {
    matchId: 'demo',
    runId: 'run-1',
    innings: 1,
    over: 1,
    bucket: '6-10',
    points: 3,
    exactHit: false,
    actualRuns: 4,
    actualBucket: '0-5',
    createdAt: '2026-12-25T10:00:00.000Z',
    scoredAt: '2026-12-25T10:02:00.000Z',
    ...overrides,
  };
}

test('standard competition ranking handles distinct scores, ties on all criteria, and skipped ranks', () => {
  const ranked = rankLeaderboardRows([
    { userId: 'u-1', name: 'Asha', points: 23, exactHits: 2, scoredCount: 3 },
    { userId: 'u-4', name: 'Dev', points: 10, exactHits: 1, scoredCount: 1 },
    { userId: 'u-2', name: 'Bala', points: 10, exactHits: 1, scoredCount: 4 },
    { userId: 'u-5', name: 'Esha', points: 10, exactHits: 0, scoredCount: 4 },
    { userId: 'u-3', name: 'Chitra', points: 3, exactHits: 0, scoredCount: 1 },
  ]);

  assert.deepEqual(
    ranked.map((r) => [r.rank, r.userId, r.points, r.exactHits]),
    [
      [1, 'u-1', 23, 2],
      [2, 'u-2', 10, 1],
      [2, 'u-4', 10, 1],
      [4, 'u-5', 10, 0],
      [5, 'u-3', 3, 0],
    ],
  );
});

test('all users tied with identical stats and display names share rank 1 deterministically', async () => {
  const userIds = ['u-c', 'u-a', 'u-b', 'u-d', 'u-f', 'u-e'];
  const predictions = userIds.map((userId) => makePrediction({ userId, points: 3, exactHit: false }));
  const users = userIds.map((id) => ({ id, name: 'P2 Tester' }));

  const { cols } = createInMemoryLeaderboardCols(predictions, users);
  const board = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: true,
  });

  assert.equal(board.length, 6);
  assert.deepEqual(
    board.map((r) => [r.rank, r.userId, r.name, r.points, r.exactHits, r.scoredCount]),
    [
      [1, 'u-a', 'P2 Tester', 3, 0, 1],
      [1, 'u-b', 'P2 Tester', 3, 0, 1],
      [1, 'u-c', 'P2 Tester', 3, 0, 1],
      [1, 'u-d', 'P2 Tester', 3, 0, 1],
      [1, 'u-e', 'P2 Tester', 3, 0, 1],
      [1, 'u-f', 'P2 Tester', 3, 0, 1],
    ],
  );
});

test('duplicate prediction records for the same user/over are deduplicated in aggregation pipeline', async () => {
  const predictions: PredictionDoc[] = [
    makePrediction({
      userId: 'u-1',
      runId: 'run-1',
      innings: 1,
      over: 2,
      points: 10,
      exactHit: true,
      scoredAt: '2026-12-25T10:02:00.000Z',
    }),
    // Duplicate record for the exact same (userId, matchId, runId, innings, over)
    makePrediction({
      userId: 'u-1',
      runId: 'run-1',
      innings: 1,
      over: 2,
      points: 10,
      exactHit: true,
      scoredAt: '2026-12-25T10:01:00.000Z',
    }),
    // Distinct over counts normally
    makePrediction({
      userId: 'u-1',
      runId: 'run-1',
      innings: 1,
      over: 3,
      points: 3,
      exactHit: false,
      scoredAt: '2026-12-25T10:05:00.000Z',
    }),
  ];
  const { cols, getLastPipeline } = createInMemoryLeaderboardCols(predictions, [
    { id: 'u-1', name: 'Riya' },
  ]);

  const board = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: true,
  });

  // Confirm MongoDB aggregation pipeline includes per-(userId, runId, innings, over) dedup stage
  const stages = getLastPipeline();
  assert.ok(stages.length >= 4);
  const dedupGroup = stages[2] as { $group?: { _id?: Record<string, string> } };
  assert.deepEqual(dedupGroup.$group?._id, {
    userId: '$userId',
    runId: '$runId',
    innings: '$innings',
    over: '$over',
  });

  assert.deepEqual(board, [
    { rank: 1, userId: 'u-1', name: 'Riya', points: 13, exactHits: 1, scoredCount: 2 },
  ]);
});

test('flagged test accounts are excluded in production while legitimate users with the same name stay', async () => {
  const predictions: PredictionDoc[] = [
    makePrediction({ userId: 'u-real-1', points: 3, exactHit: false }),
    makePrediction({ userId: 'u-flagged-test', points: 10, exactHit: true }),
    makePrediction({ userId: 'u-real-2', points: 10, exactHit: true }),
  ];
  const users = [
    { id: 'u-real-1', name: 'P2 Tester' }, // legitimate user sharing display name
    { id: 'u-flagged-test', name: 'P2 Tester', isTestAccount: true },
    { id: 'u-real-2', name: 'Priya', isTestAccount: false },
  ];

  const { cols } = createInMemoryLeaderboardCols(predictions, users);
  const prodBoard = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: true,
  });
  assert.deepEqual(
    prodBoard.map((r) => [r.rank, r.userId, r.name]),
    [
      [1, 'u-real-2', 'Priya'],
      [2, 'u-real-1', 'P2 Tester'],
    ],
  );

  // When excludeTestAccounts is disabled (e.g. local/test inspection), flagged user is visible
  const allBoard = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: false,
  });
  assert.equal(allBoard.length, 3);
  assert.deepEqual(
    allBoard.map((r) => [r.rank, r.userId]),
    [
      [1, 'u-flagged-test'],
      [1, 'u-real-2'],
      [3, 'u-real-1'],
    ],
  );
});

test('empty leaderboard excludes unscored predictions and returns empty array when all accounts are filtered', async () => {
  const unscoredOnly = createInMemoryLeaderboardCols(
    [makePrediction({ userId: 'u-1', points: null, exactHit: null, scoredAt: null })],
    [{ id: 'u-1', name: 'Arjun' }],
  );
  assert.deepEqual(
    await getMatchLeaderboardWithCollections(unscoredOnly.cols, 'demo', {
      excludeTestAccounts: true,
    }),
    [],
  );

  const testOnly = createInMemoryLeaderboardCols(
    [makePrediction({ userId: 'u-test', points: 3, exactHit: false })],
    [{ id: 'u-test', name: 'P2 Tester', isTestAccount: true }],
  );
  assert.deepEqual(
    await getMatchLeaderboardWithCollections(testOnly.cols, 'demo', {
      excludeTestAccounts: true,
    }),
    [],
  );
});

test('leaderboard updates correctly on refresh after new predictions are scored', async () => {
  const predictions: PredictionDoc[] = [
    makePrediction({ userId: 'u-a', over: 1, points: 3, exactHit: false }),
    makePrediction({ userId: 'u-b', over: 1, points: 3, exactHit: false }),
  ];
  const users = [
    { id: 'u-a', name: 'Aarav' },
    { id: 'u-b', name: 'Vikram' },
  ];

  const { cols } = createInMemoryLeaderboardCols(predictions, users);
  const initial = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: true,
  });
  assert.deepEqual(
    initial.map((r) => [r.rank, r.userId, r.points]),
    [
      [1, 'u-a', 3],
      [1, 'u-b', 3],
    ],
  );

  // Add newly scored over 2 where u-b gets an exact hit (10 pts) and u-a misses (0 pts)
  predictions.push(
    makePrediction({ userId: 'u-a', over: 2, points: 0, exactHit: false }),
    makePrediction({ userId: 'u-b', over: 2, points: 10, exactHit: true }),
  );
  const refreshed = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: true,
  });
  assert.deepEqual(
    refreshed.map((r) => [r.rank, r.userId, r.points, r.exactHits, r.scoredCount]),
    [
      [1, 'u-b', 13, 1, 2],
      [2, 'u-a', 3, 0, 2],
    ],
  );
});

function createInMemoryUsersCollection(
  rows: Array<{ id: string; email: string; name: string; isTestAccount?: boolean }>,
) {
  let updateCalls = 0;

  return {
    getUpdateCalls: () => updateCalls,
    find(filter: { id?: { $in?: string[] } }) {
      const ids = new Set(filter.id?.$in ?? []);
      return {
        async toArray() {
          return rows
            .filter((r) => ids.has(r.id))
            .map((r) => ({ ...r }));
        },
      };
    },
    async updateMany(
      filter: {
        id?: { $in?: string[] };
        email?: RegExp;
        name?: string;
        isTestAccount?: { $ne?: boolean };
      },
      update: { $set?: { isTestAccount?: boolean } },
    ) {
      updateCalls += 1;
      const ids = new Set(filter.id?.$in ?? []);
      let matchedCount = 0;
      let modifiedCount = 0;
      for (const row of rows) {
        if (!ids.has(row.id)) continue;
        if (filter.email && !filter.email.test(row.email)) continue;
        if (filter.name && row.name !== filter.name) continue;
        if (filter.isTestAccount && '$ne' in filter.isTestAccount && row.isTestAccount === filter.isTestAccount.$ne) {
          continue;
        }
        matchedCount += 1;
        if (update.$set?.isTestAccount !== undefined && row.isTestAccount !== update.$set.isTestAccount) {
          row.isTestAccount = update.$set.isTestAccount;
          modifiedCount += 1;
        }
      }
      return { matchedCount, modifiedCount };
    },
  };
}

test('targeted P2 cleanup flags only the seven verified synthetic accounts, is idempotent, preserves genuine fan accounts, and keeps competition ranking exact', async () => {
  const expectedCount = VERIFIED_P2_TEST_USER_IDS.length;
  assert.equal(expectedCount, 7);
  const users: Array<{ id: string; email: string; name: string; isTestAccount?: boolean }> = [
    ...VERIFIED_P2_TEST_USER_IDS.map((id, idx) => ({
      id,
      email: `p2-fan-176670000000${idx}@example.com`,
      name: 'P2 Tester',
    })),
    // Genuine fan accounts — including emails containing "fan" and even a matching display name
    { id: 'u-fan-1', email: 'superfan.arjun@gmail.com', name: 'Arjun' },
    { id: 'u-fan-2', email: 'fan-club-meera@example.com', name: 'Meera' },
    { id: 'u-fan-3', email: 'cricket.lover@example.com', name: 'Karan' },
    { id: 'u-fan-4', email: 'rohit.real@example.com', name: 'P2 Tester' },
  ];

  // Dry-run must verify all 7 without issuing any update
  const memUsers = createInMemoryUsersCollection(users);
  const dryRun = await flagVerifiedP2TestAccounts(memUsers as unknown as Parameters<typeof flagVerifiedP2TestAccounts>[0], {
    apply: false,
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.applied, false);
  assert.equal(dryRun.verifiedCount, expectedCount);
  assert.equal(dryRun.wouldModifyIds.length, expectedCount);
  assert.equal(memUsers.getUpdateCalls(), 0);
  assert.ok(P2_TEST_EMAIL_PATTERN.test(users[0].email));

  // Apply run flags ONLY the 7 verified accounts
  const applied = await flagVerifiedP2TestAccounts(memUsers as unknown as Parameters<typeof flagVerifiedP2TestAccounts>[0], {
    apply: true,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.applied, true);
  assert.equal(applied.matchedCount, expectedCount);
  assert.equal(applied.modifiedCount, expectedCount);
  assert.equal(memUsers.getUpdateCalls(), 1);

  // Genuine accounts (including "fan" emails and matching display name) are untouched
  for (const id of ['u-fan-1', 'u-fan-2', 'u-fan-3', 'u-fan-4']) {
    const genuine = users.find((u) => u.id === id);
    assert.equal(genuine?.isTestAccount, undefined, `Genuine user ${id} must not be modified`);
  }

  // Repeated cleanup is strictly idempotent (zero additional writes/modifications)
  const repeat = await flagVerifiedP2TestAccounts(memUsers as unknown as Parameters<typeof flagVerifiedP2TestAccounts>[0], {
    apply: true,
  });
  assert.equal(repeat.ok, true);
  assert.equal(repeat.applied, false);
  assert.equal(repeat.modifiedCount, 0);
  assert.equal(repeat.wouldModifyIds.length, 0);
  assert.equal(repeat.alreadyFlaggedIds.length, expectedCount);
  assert.equal(memUsers.getUpdateCalls(), 1);

  // Leaderboard excludes the 7 flagged accounts while keeping genuine users with exact competition ranking
  const predictions: PredictionDoc[] = [
    ...VERIFIED_P2_TEST_USER_IDS.map((userId) => makePrediction({ userId, points: 3, exactHit: false })),
    makePrediction({ userId: 'u-fan-1', points: 13, exactHit: true }),
    makePrediction({ userId: 'u-fan-2', points: 10, exactHit: true }),
    makePrediction({ userId: 'u-fan-3', points: 10, exactHit: true }),
    makePrediction({ userId: 'u-fan-4', points: 3, exactHit: false }),
  ];

  const { cols } = createInMemoryLeaderboardCols(predictions, users);
  const prodBoard = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: true,
  });
  assert.deepEqual(
    prodBoard.map((r) => [r.rank, r.userId, r.name, r.points, r.exactHits, r.scoredCount]),
    [
      [1, 'u-fan-1', 'Arjun', 13, 1, 1],
      [2, 'u-fan-2', 'Meera', 10, 1, 1],
      [2, 'u-fan-3', 'Karan', 10, 1, 1],
      [4, 'u-fan-4', 'P2 Tester', 3, 0, 1],
    ],
  );
  // Predictions are never deleted
  assert.equal(predictions.length, expectedCount + 4);
});

test('targeted P2 cleanup aborts with zero writes if any verified ID fails email pattern or is missing', async () => {
  const usersMismatch = VERIFIED_P2_TEST_USER_IDS.map((id, idx) => ({
    id,
    email: idx === 2 ? 'real-fan@gmail.com' : `p2-fan-176670000000${idx}@example.com`,
    name: 'P2 Tester',
  }));
  const memMismatch = createInMemoryUsersCollection(usersMismatch);
  const resMismatch = await flagVerifiedP2TestAccounts(
    memMismatch as unknown as Parameters<typeof flagVerifiedP2TestAccounts>[0],
    { apply: true },
  );
  assert.equal(resMismatch.ok, false);
  assert.equal(resMismatch.applied, false);
  assert.equal(resMismatch.modifiedCount, 0);
  assert.equal(memMismatch.getUpdateCalls(), 0);
  assert.equal(resMismatch.mismatches.length, 1);
  assert.equal(resMismatch.mismatches[0].id, VERIFIED_P2_TEST_USER_IDS[2]);

  const usersMissing = usersMismatch.slice(0, -1).map((u, idx) => ({
    ...u,
    email: `p2-fan-176670000000${idx}@example.com`,
  }));
  const memMissing = createInMemoryUsersCollection(usersMissing);
  const resMissing = await flagVerifiedP2TestAccounts(
    memMissing as unknown as Parameters<typeof flagVerifiedP2TestAccounts>[0],
    { apply: true },
  );
  assert.equal(resMissing.ok, false);
  assert.equal(resMissing.applied, false);
  assert.equal(resMissing.modifiedCount, 0);
  assert.equal(memMissing.getUpdateCalls(), 0);
  assert.equal(resMissing.mismatches.length, 1);
  assert.equal(resMissing.mismatches[0].id, VERIFIED_P2_TEST_USER_IDS[VERIFIED_P2_TEST_USER_IDS.length - 1]);
});

test('code-only leaderboard exclusion removes only the seven exact contract-test UUIDs without DB flags, keeps test-looking genuine users, and preserves competition ranking', async () => {
  const exactExcluded = [...VERIFIED_P2_TEST_USER_IDS];
  assert.ok(
    exactExcluded.includes('10f4a928-0e08-469a-90fd-3817f79928ed'),
    'Newly discovered contract-test UUID must be excluded',
  );
  const predictions: PredictionDoc[] = [
    // Seven exact known contract-test accounts (NO isTestAccount flag set)
    ...exactExcluded.map((userId) => makePrediction({ userId, points: userId === '10f4a928-0e08-469a-90fd-3817f79928ed' ? 10 : 3, exactHit: userId === '10f4a928-0e08-469a-90fd-3817f79928ed' })),
    // Genuine fan account
    makePrediction({ userId: 'u-genuine-1', points: 13, exactHit: true, scoredAt: '2026-12-26T01:00:00.000Z' }),
    // Test-looking accounts whose IDs are NOT in the exact seven UUID list (must remain visible)
    makePrediction({ userId: 'u-other-p2-name', points: 10, exactHit: true }),
    makePrediction({ userId: 'u-other-p2-email', points: 10, exactHit: true }),
    // UUID differing by one character from the first excluded UUID (must remain visible)
    makePrediction({ userId: '1730a8b2-d062-4b30-bf46-ca252792a52c', points: 3, exactHit: false }),
  ];

  const users = [
    ...exactExcluded.map((id) => ({ id, name: 'P2 Tester' })),
    { id: 'u-genuine-1', name: 'Ananya' },
    { id: 'u-other-p2-name', name: 'P2 Tester' },
    { id: 'u-other-p2-email', name: 'p2-fan-9999999999@example.com' },
    { id: '1730a8b2-d062-4b30-bf46-ca252792a52c', name: 'Rohan' },
  ];

  const { cols, getLastPipeline } = createInMemoryLeaderboardCols(predictions, users);

  // Even with excludeTestAccounts: false, the seven exact UUIDs are excluded before ranking.
  const board = await getMatchLeaderboardWithCollections(cols, 'demo', {
    excludeTestAccounts: false,
  });

  // Verify MongoDB $match stage itself excludes only the exact seven UUIDs.
  const matchStage = getLastPipeline()[0] as {
    $match?: { userId?: { $nin?: string[] } };
  };
  assert.deepEqual(matchStage.$match?.userId?.$nin, exactExcluded);

  for (const excludedId of exactExcluded) {
    assert.equal(
      board.some((entry) => entry.userId === excludedId),
      false,
      `Expected exact excluded UUID ${excludedId} to be absent from leaderboard`,
    );
  }

  assert.deepEqual(
    board.map((r) => [r.rank, r.userId, r.name, r.points, r.exactHits, r.scoredCount]),
    [
      [1, 'u-genuine-1', 'Ananya', 13, 1, 1],
      [2, 'u-other-p2-email', 'p2-fan-9999999999@example.com', 10, 1, 1],
      [2, 'u-other-p2-name', 'P2 Tester', 10, 1, 1],
      [4, '1730a8b2-d062-4b30-bf46-ca252792a52c', 'Rohan', 3, 0, 1],
    ],
  );

  // No predictions or users were deleted or mutated.
  assert.equal(predictions.length, exactExcluded.length + 4);
  assert.equal(users.length, exactExcluded.length + 4);
});

