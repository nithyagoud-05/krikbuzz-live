import type {
  BallDoc,
  LeaderboardEntry,
  NextPredictionTarget,
  OverStatusItem,
  PredictionBucket,
  PredictionSummary,
} from '../shared/cricket.ts';
import {
  buildScorecard,
  getNextPermittedPredictionTarget,
  getOverBucket,
  rankLeaderboardRows,
  scorePredictionBucket,
} from '../shared/cricket.ts';
import { getCollections, withTransaction } from './db.ts';
import type { Collections, PredictionDoc } from './db.ts';
import { env } from './env.ts';
import { VERIFIED_P2_TEST_USER_IDS, isExcludedLeaderboardUserId } from './test-accounts.ts';

export class PredictionError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface SubmitPredictionInput {
  matchId: string;
  userId: string;
  runId?: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}

function toSummary(doc: PredictionDoc): PredictionSummary {
  return {
    matchId: doc.matchId,
    runId: doc.runId,
    innings: doc.innings,
    over: doc.over,
    bucket: doc.bucket,
    points: doc.points,
    exactHit: doc.exactHit,
    actualRuns: doc.actualRuns ?? null,
    actualBucket: doc.actualBucket ?? null,
    createdAt: doc.createdAt,
    scoredAt: doc.scoredAt ?? null,
  };
}

/**
 * Atomically checks/creates the over document as 'open' and inserts the user's prediction
 * inside a MongoDB transaction so it cannot race against the match engine locking that over.
 */
export async function submitPrediction(input: SubmitPredictionInput): Promise<PredictionSummary> {
  const { matches, overs, predictions, balls } = getCollections();

  try {
    return await withTransaction(async (session) => {
      const match = await matches.findOne({ id: input.matchId }, { session });
      if (!match) {
        throw new PredictionError(404, `Match "${input.matchId}" not found.`);
      }

      if (input.over < 1 || input.over > match.maxOvers) {
        throw new PredictionError(
          400,
          `Over must be between 1 and ${match.maxOvers} for this match.`,
        );
      }

      const sim = match.simState;
      if (input.runId && input.runId !== sim.runId) {
        throw new PredictionError(
          409,
          'This match moved to a new run. Refresh and predict the next upcoming over.',
        );
      }

      if (sim.status === 'completed') {
        throw new PredictionError(
          409,
          'This match run has completed. Wait for the next run to place predictions.',
        );
      }

      if (input.innings < sim.innings) {
        throw new PredictionError(409, `Innings ${input.innings} has already concluded.`);
      }

      const [runBallOvers, lockedOvers] = await Promise.all([
        balls
          .find(
            { matchId: input.matchId, runId: sim.runId },
            { projection: { innings: 1, over: 1, _id: 0 }, session },
          )
          .toArray(),
        overs
          .find(
            { matchId: input.matchId, runId: sim.runId, status: { $in: ['locked', 'scored'] } },
            { projection: { innings: 1, over: 1, _id: 0 }, session },
          )
          .toArray(),
      ]);

      const blockedKeys = new Set<string>();
      for (const b of runBallOvers) blockedKeys.add(`${b.innings}:${b.over}`);
      for (const ov of lockedOvers) blockedKeys.add(`${ov.innings}:${ov.over}`);

      if (blockedKeys.has(`${input.innings}:${input.over}`)) {
        throw new PredictionError(
          409,
          `Over ${input.over} (Innings ${input.innings}) is already locked.`,
        );
      }

      const nextPermitted = getNextPermittedPredictionTarget(
        {
          status: sim.status,
          innings: sim.innings,
          legalBallsInInnings: sim.legalBallsInInnings,
          maxOvers: match.maxOvers,
        },
        blockedKeys,
      );

      if (!nextPermitted) {
        throw new PredictionError(
          409,
          'No upcoming over is currently open for predictions in this run.',
        );
      }

      if (input.innings !== nextPermitted.innings || input.over !== nextPermitted.over) {
        throw new PredictionError(
          409,
          `Predictions are only accepted for the next upcoming over (Innings ${nextPermitted.innings}, Over ${nextPermitted.over}).`,
        );
      }

      const overKey = {
        matchId: input.matchId,
        runId: sim.runId,
        innings: input.innings,
        over: input.over,
      };
      const nowIso = new Date().toISOString();

      // Upserting the over record inside the transaction forces MongoDB to serialize
      // concurrent writes on the unique index (matchId, runId, innings, over) against
      // the engine's over-lock write.
      await overs.updateOne(
        overKey,
        {
          $setOnInsert: {
            ...overKey,
            status: 'open',
            createdAt: nowIso,
          },
        },
        { upsert: true, session },
      );

      const overDoc = await overs.findOne(overKey, { session });
      if (!overDoc || overDoc.status !== 'open') {
        throw new PredictionError(
          409,
          `Over ${input.over} (Innings ${input.innings}) is locked and no longer accepting predictions.`,
        );
      }

      const predDoc: PredictionDoc = {
        userId: input.userId,
        matchId: input.matchId,
        runId: sim.runId,
        innings: input.innings,
        over: input.over,
        bucket: input.bucket,
        points: null,
        exactHit: null,
        actualRuns: null,
        actualBucket: null,
        createdAt: nowIso,
        scoredAt: null,
      };

      await predictions.insertOne(predDoc, { session });
      return toSummary(predDoc);
    });
  } catch (err) {
    if (err instanceof PredictionError) {
      throw err;
    }
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 11000) {
      throw new PredictionError(
        409,
        `You already predicted Innings ${input.innings}, Over ${input.over}.`,
      );
    }
    throw err;
  }
}

export interface ScoredOverResult {
  runId: string;
  innings: 1 | 2;
  over: number;
  runs: number;
  bucket: PredictionBucket;
  scoredPredictions: number;
}

/**
 * Pure check determining whether an over is definitively complete based strictly on persisted balls.
 * - Normal over: 6 legal deliveries (wides and no-balls do NOT count as legal balls).
 * - Early innings/match end: innings completed via all-out or successful chase on that final over.
 * Incomplete or abandoned partial overs (e.g. from forceNextRun) return false.
 */
export function isOverCompleteForScoring(
  runBalls: readonly BallDoc[],
  innings: 1 | 2,
  over: number,
  teams: [string, string],
  maxOvers: number,
  wicketsLimit: number,
): boolean {
  if (runBalls.length === 0) return false;
  const sc = buildScorecard(runBalls, teams, maxOvers, wicketsLimit);
  const inn = sc.innings[innings - 1];
  const overRow = inn.overSummaries.find((o) => o.over === over);
  if (!overRow) return false;
  if (overRow.legalBalls >= 6) return true;
  if (inn.completed && inn.overSummaries.length > 0) {
    const lastOverNum = inn.overSummaries[inn.overSummaries.length - 1].over;
    if (lastOverNum === over) return true;
  }
  return false;
}

export async function scoreOverWithCollections(
  cols: Pick<Collections, 'balls' | 'overs' | 'predictions'>,
  matchId: string,
  runId: string,
  innings: 1 | 2,
  over: number,
): Promise<ScoredOverResult | null> {
  const overBalls = await cols.balls
    .find({ matchId, runId, innings, over }, { projection: { batRuns: 1, extraRuns: 1, _id: 0 } })
    .toArray();

  if (overBalls.length === 0) {
    return null;
  }

  const totalRuns = overBalls.reduce((sum, b) => sum + b.batRuns + b.extraRuns, 0);
  const actualBucket = getOverBucket(totalRuns);
  const nowIso = new Date().toISOString();

  // Persist prediction results FIRST so a crash before updating overs.status leaves the over
  // discoverable as 'locked' for recovery instead of prematurely marked 'scored'.
  const overPredictions = await cols.predictions
    .find({ matchId, runId, innings, over })
    .toArray();

  if (overPredictions.length > 0) {
    await cols.predictions.bulkWrite(
      overPredictions.map((pred) => {
        const { points, exactHit } = scorePredictionBucket(pred.bucket, actualBucket);
        return {
          updateOne: {
            filter: { _id: pred._id },
            update: {
              $set: {
                points,
                exactHit,
                actualRuns: totalRuns,
                actualBucket,
                scoredAt: nowIso,
              },
            },
          },
        };
      }),
      { ordered: false },
    );
  }

  await cols.overs.updateOne(
    { matchId, runId, innings, over },
    {
      $setOnInsert: { matchId, runId, innings, over, createdAt: nowIso },
      $set: {
        status: 'scored',
        runs: totalRuns,
        bucket: actualBucket,
        scoredAt: nowIso,
      },
    },
    { upsert: true },
  );

  return {
    runId,
    innings,
    over,
    runs: totalRuns,
    bucket: actualBucket,
    scoredPredictions: overPredictions.length,
  };
}

/**
 * Idempotent over scorer: recomputes total runs (including extras) from stored balls
 * and sets exact points on each prediction before marking the over scored.
 */
export async function scoreOverPredictions(
  matchId: string,
  runId: string,
  innings: 1 | 2,
  over: number,
): Promise<ScoredOverResult | null> {
  return scoreOverWithCollections(getCollections(), matchId, runId, innings, over);
}

export interface RecoveryResult {
  recovered: ScoredOverResult[];
  skippedIncomplete: number;
}

/**
 * Finds definitively complete overs that either remain 'locked' (crash/error after ball commit)
 * or have predictions with points: null (legacy/interrupted bulkWrite after status='scored'),
 * and idempotently finishes scoring them. Incomplete and abandoned overs are never scored.
 */
export async function recoverUnscoredOversWithCollections(
  cols: Pick<Collections, 'matches' | 'balls' | 'overs' | 'predictions'>,
  matchId: string,
): Promise<RecoveryResult> {
  const match = await cols.matches.findOne(
    { id: matchId },
    { projection: { teams: 1, maxOvers: 1, wicketsLimit: 1, _id: 0 } },
  );
  if (!match) {
    return { recovered: [], skippedIncomplete: 0 };
  }

  const [lockedOvers, pendingPredictions] = await Promise.all([
    cols.overs
      .find(
        { matchId, status: 'locked' },
        { projection: { runId: 1, innings: 1, over: 1, status: 1, _id: 0 } },
      )
      .toArray(),
    cols.predictions
      .find(
        { matchId, points: null },
        { projection: { runId: 1, innings: 1, over: 1, _id: 0 } },
      )
      .toArray(),
  ]);

  const candidates = new Map<string, { runId: string; innings: 1 | 2; over: number }>();
  for (const ov of lockedOvers) {
    candidates.set(`${ov.runId}:${ov.innings}:${ov.over}`, {
      runId: ov.runId,
      innings: ov.innings,
      over: ov.over,
    });
  }
  for (const pred of pendingPredictions) {
    candidates.set(`${pred.runId}:${pred.innings}:${pred.over}`, {
      runId: pred.runId,
      innings: pred.innings,
      over: pred.over,
    });
  }

  if (candidates.size === 0) {
    return { recovered: [], skippedIncomplete: 0 };
  }

  const runIds = [...new Set([...candidates.values()].map((c) => c.runId))];
  const ballsByRun = new Map<string, BallDoc[]>();
  await Promise.all(
    runIds.map(async (runId) => {
      const rows = await cols.balls
        .find({ matchId, runId }, { projection: { _id: 0 } })
        .sort({ seq: 1 })
        .toArray();
      ballsByRun.set(runId, rows);
    }),
  );

  const orderedCandidates = [...candidates.values()].sort(
    (a, b) => a.runId.localeCompare(b.runId) || a.innings - b.innings || a.over - b.over,
  );

  const recovered: ScoredOverResult[] = [];
  let skippedIncomplete = 0;

  for (const cand of orderedCandidates) {
    const runBalls = ballsByRun.get(cand.runId) ?? [];
    if (
      !isOverCompleteForScoring(
        runBalls,
        cand.innings,
        cand.over,
        match.teams,
        match.maxOvers,
        match.wicketsLimit,
      )
    ) {
      skippedIncomplete += 1;
      continue;
    }
    const scored = await scoreOverWithCollections(
      cols,
      matchId,
      cand.runId,
      cand.innings,
      cand.over,
    );
    if (scored) {
      recovered.push(scored);
    }
  }

  return { recovered, skippedIncomplete };
}

export async function recoverUnscoredOvers(matchId: string): Promise<RecoveryResult> {
  return recoverUnscoredOversWithCollections(getCollections(), matchId);
}

export async function getMatchLeaderboardWithCollections(
  cols: Pick<Collections, 'predictions' | 'users'>,
  matchId: string,
  options?: { excludeTestAccounts?: boolean },
): Promise<LeaderboardEntry[]> {
  const excludeTestAccounts = options?.excludeTestAccounts ?? env.nodeEnv === 'production';

  const aggregated = await cols.predictions
    .aggregate<{
      _id: string;
      points: number;
      exactHits: number;
      scoredCount: number;
    }>([
      {
        $match: {
          matchId,
          points: { $ne: null },
          userId: { $nin: [...VERIFIED_P2_TEST_USER_IDS] },
        },
      },
      // Defensive per-(userId, runId, innings, over) dedup so duplicate records cannot inflate standings
      // even if a legacy database lacked uniq_prediction_user_over.
      { $sort: { scoredAt: -1, createdAt: -1 } },
      {
        $group: {
          _id: {
            userId: '$userId',
            runId: '$runId',
            innings: '$innings',
            over: '$over',
          },
          points: { $first: '$points' },
          exactHit: { $first: '$exactHit' },
        },
      },
      {
        $group: {
          _id: '$_id.userId',
          points: { $sum: '$points' },
          exactHits: { $sum: { $cond: ['$exactHit', 1, 0] } },
          scoredCount: { $sum: 1 },
        },
      },
    ])
    .toArray();

  if (aggregated.length === 0) {
    return [];
  }

  const userIds = aggregated.map((row) => row._id);
  const userDocs = await cols.users
    .find(
      { id: { $in: userIds } },
      { projection: { id: 1, name: 1, isTestAccount: 1, _id: 0 } },
    )
    .toArray();
  const userById = new Map(userDocs.map((u) => [u.id, u]));

  const rows: Omit<LeaderboardEntry, 'rank'>[] = [];
  for (const row of aggregated) {
    if (isExcludedLeaderboardUserId(row._id)) {
      continue;
    }
    const userDoc = userById.get(row._id);
    if (excludeTestAccounts && userDoc?.isTestAccount === true) {
      continue;
    }
    rows.push({
      userId: row._id,
      name: userDoc?.name ?? 'Fan',
      points: row.points,
      exactHits: row.exactHits,
      scoredCount: row.scoredCount,
    });
  }

  if (rows.length === 0) {
    return [];
  }

  return rankLeaderboardRows(rows);
}

/**
 * Aggregates leaderboard strictly from scored prediction records.
 * Never exposes email or passwordHash.
 */
export async function getMatchLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  return getMatchLeaderboardWithCollections(getCollections(), matchId);
}

export async function getUserPredictions(
  matchId: string,
  userId: string,
  runId?: string,
): Promise<PredictionSummary[]> {
  const { predictions } = getCollections();
  const query: Record<string, unknown> = { matchId, userId };
  if (runId) query.runId = runId;

  const docs = await predictions
    .find(query)
    .sort({ innings: -1, over: -1, createdAt: -1 })
    .limit(50)
    .toArray();

  return docs.map(toSummary);
}

export async function getMatchOverStatuses(matchId: string): Promise<{
  runId: string;
  maxOvers: number;
  currentInnings: 1 | 2;
  matchStatus: 'live' | 'innings_break' | 'completed';
  nextPermittedOver: NextPredictionTarget | null;
  overs: OverStatusItem[];
} | null> {
  const { matches, overs, balls } = getCollections();
  const match = await matches.findOne(
    { id: matchId },
    { projection: { maxOvers: 1, simState: 1 } },
  );
  if (!match) return null;

  const runId = match.simState.runId;
  const [docs, runBallOvers] = await Promise.all([
    overs
      .find({ matchId, runId }, { projection: { _id: 0 } })
      .sort({ innings: 1, over: 1 })
      .toArray(),
    balls
      .find({ matchId, runId }, { projection: { innings: 1, over: 1, _id: 0 } })
      .toArray(),
  ]);

  const blockedKeys = new Set<string>();
  for (const b of runBallOvers) blockedKeys.add(`${b.innings}:${b.over}`);
  for (const d of docs) {
    if (d.status === 'locked' || d.status === 'scored') {
      blockedKeys.add(`${d.innings}:${d.over}`);
    }
  }

  const nextPermittedOver = getNextPermittedPredictionTarget(
    {
      status: match.simState.status,
      innings: match.simState.innings,
      legalBallsInInnings: match.simState.legalBallsInInnings,
      maxOvers: match.maxOvers,
    },
    blockedKeys,
  );

  const items: OverStatusItem[] = docs.map((d) => ({
    runId: d.runId,
    innings: d.innings,
    over: d.over,
    status: d.status,
    runs: d.runs,
    bucket: d.bucket,
  }));

  return {
    runId,
    maxOvers: match.maxOvers,
    currentInnings: match.simState.innings,
    matchStatus: match.simState.status,
    nextPermittedOver,
    overs: items,
  };
}
