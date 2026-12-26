import crypto from 'node:crypto';
import type { BallDoc, ExtraType, MatchSummary, WicketInfo } from '../shared/cricket.ts';
import {
  buildScorecard,
  getDeliveryPosition,
  isLegalDelivery,
  shouldRotateForRuns,
} from '../shared/cricket.ts';
import { getCollections, isDbReady, withTransaction } from './db.ts';
import type { MatchRecord, SimulatorState } from './db.ts';
import { env } from './env.ts';
import { enqueueCommentary } from './commentary.ts';
import {
  DEFAULT_SIM_LEASE_TTL_MS,
  StaleLeaseError,
  buildSimLeaseFenceFilter,
  isLeaseValidForGuard,
  releaseSimLease,
  tryAcquireOrRenewSimLease,
} from './lease.ts';
import type { SimLeaseGuard } from './lease.ts';
import { recoverUnscoredOvers, scoreOverPredictions } from './predictions.ts';
import type { RecoveryResult, ScoredOverResult } from './predictions.ts';

export const DEMO_MATCH_ID = 'demo';

const DEMO_TEAMS: [string, string] = ['Mumbai Mariners', 'Bengaluru Blasters'];
const DEMO_LINEUPS: [string[], string[]] = [
  [
    'A. Sharma',
    'R. Kulkarni',
    'V. Nair',
    'S. Iyer',
    'K. Verma',
    'H. Pandya',
    'D. Deshmukh',
    'M. Jadeja',
    'B. Kumar',
    'A. Singh',
    'J. Yadav',
  ],
  [
    'D. Padikkal',
    'S. Gill',
    'P. Patel',
    'M. Stoinis',
    'R. Tewatia',
    'N. Reddy',
    'W. Sundar',
    'Y. Chahal',
    'M. Siraj',
    'T. Natarajan',
    'K. Ahmed',
  ],
];
const DEMO_BOWLERS: [string[], string[]] = [
  ['B. Kumar', 'A. Singh', 'J. Yadav', 'H. Pandya', 'M. Jadeja'],
  ['M. Siraj', 'T. Natarajan', 'K. Ahmed', 'Y. Chahal', 'W. Sundar'],
];

const DEMO_MAX_OVERS = 5;
const DEMO_WICKETS_LIMIT = 10;

type BallListener = (ball: BallDoc) => void;
type OverScoredListener = (matchId: string, result: ScoredOverResult) => void;

export interface CustomDeliveryInput {
  batRuns: number;
  extraType?: ExtraType;
  extraRuns?: number;
  wicket?: {
    kind: WicketInfo['kind'];
    fielder?: string;
    runOutNonStriker?: boolean;
  } | null;
}

const listeners = new Set<BallListener>();
const overScoredListeners = new Set<OverScoredListener>();
const writeQueues = new Map<string, Promise<unknown>>();
const pendingScoringOvers = new Map<string, { runId: string; innings: 1 | 2; over: number }>();
const MAX_PENDING_SCORING_OVERS = 100;
const RECOVERY_BACKOFF_MS = 10_000;
let lastRecoveryAttemptMs = 0;
let demoTimer: ReturnType<typeof setInterval> | null = null;
let engineStopped = false;
const processOwnerId = crypto.randomUUID();
const leaderState: {
  isLeader: boolean;
  fencingToken: number | null;
  leaseUntilMs: number | null;
} = {
  isLeader: false,
  fencingToken: null,
  leaseUntilMs: null,
};

export function getSimulatorOwnerId(): string {
  return processOwnerId;
}

export function getSimulatorLeaderStatus(nowMs = Date.now()): {
  isLeader: boolean;
  fencingToken: number | null;
  leaseRemainingMs: number;
} {
  const remainingMs = leaderState.leaseUntilMs !== null
    ? Math.max(0, leaderState.leaseUntilMs - nowMs)
    : 0;
  return {
    isLeader: leaderState.isLeader && remainingMs > 0,
    fencingToken: leaderState.fencingToken,
    leaseRemainingMs: remainingMs,
  };
}

function pendingOverKey(matchId: string, runId: string, innings: 1 | 2, over: number): string {
  return `${matchId}:${runId}:${innings}:${over}`;
}

function trackPendingScoringOver(matchId: string, runId: string, innings: 1 | 2, over: number): void {
  const key = pendingOverKey(matchId, runId, innings, over);
  if (!pendingScoringOvers.has(key) && pendingScoringOvers.size >= MAX_PENDING_SCORING_OVERS) {
    const oldest = pendingScoringOvers.keys().next().value;
    if (oldest) pendingScoringOvers.delete(oldest);
  }
  pendingScoringOvers.set(key, { runId, innings, over });
}

function clearPendingForMatch(matchId: string, runId: string, innings: 1 | 2, over: number): void {
  pendingScoringOvers.delete(pendingOverKey(matchId, runId, innings, over));
}

async function runRecoverySweep(matchId: string): Promise<RecoveryResult> {
  lastRecoveryAttemptMs = Date.now();
  const result = await recoverUnscoredOvers(matchId);
  for (const scored of result.recovered) {
    clearPendingForMatch(matchId, scored.runId, scored.innings, scored.over);
    emitOverScored(matchId, scored);
  }
  return result;
}

/**
 * Serialized, idempotent startup/manual recovery sweep for any completed overs
 * left 'locked' or with unscored predictions (points: null).
 */
export async function recoverUnscoredMatchOvers(matchId: string): Promise<RecoveryResult> {
  if (!isDbReady()) {
    return { recovered: [], skippedIncomplete: 0 };
  }
  return enqueueMatchWrite(matchId, async () => {
    try {
      const result = await runRecoverySweep(matchId);
      if (result.recovered.length > 0 || result.skippedIncomplete > 0) {
        console.log(
          `[engine] Over recovery sweep (${matchId}): recovered=${result.recovered.length}, skippedIncomplete=${result.skippedIncomplete}`,
        );
      }
      return result;
    } catch (err) {
      console.error('[engine] Over recovery sweep failed:', err);
      return { recovered: [], skippedIncomplete: 0 };
    }
  });
}

export function onBallPublished(listener: BallListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function onOverScored(listener: OverScoredListener): () => void {
  overScoredListeners.add(listener);
  return () => {
    overScoredListeners.delete(listener);
  };
}

function emitBall(ball: BallDoc): void {
  for (const listener of listeners) {
    try {
      listener(ball);
    } catch (err) {
      console.error('[engine] Ball listener error:', err);
    }
  }
}

function emitOverScored(matchId: string, result: ScoredOverResult): void {
  for (const listener of overScoredListeners) {
    try {
      listener(matchId, result);
    } catch (err) {
      console.error('[engine] Over-scored listener error:', err);
    }
  }
}

function makeRunId(seqStart: number): string {
  const short = crypto.randomBytes(3).toString('hex');
  return `run-${seqStart}-${short}`;
}

function createInitialSimState(lastSeq: number, completedRuns: string[] = []): SimulatorState {
  return {
    runId: makeRunId(lastSeq + 1),
    innings: 1,
    legalBallsInInnings: 0,
    wicketsInInnings: 0,
    runsInInnings: 0,
    target: null,
    striker: DEMO_LINEUPS[0][0],
    nonStriker: DEMO_LINEUPS[0][1],
    bowler: DEMO_BOWLERS[1][0],
    nextBatterIdx: 2,
    currentOverBowlerIdx: 0,
    completedRuns,
    lastSeq,
    status: 'live',
    pauseTicks: 0,
    simActive: true,
  };
}

/**
 * Serializes all writes per matchId so concurrent simulator ticks or admin commands
 * never race on seq or corrupt simulator state.
 */
function enqueueMatchWrite<T>(matchId: string, task: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(matchId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  writeQueues.set(matchId, next);
  return next.finally(() => {
    if (writeQueues.get(matchId) === next) {
      writeQueues.delete(matchId);
    }
  });
}

function pickSimulatedDelivery(
  sim: SimulatorState,
  battingTeamIdx: 0 | 1,
  bowlingTeamIdx: 0 | 1,
): CustomDeliveryInput {
  const r = Math.random();
  const bowlingLineup = DEMO_LINEUPS[bowlingTeamIdx];
  const fielder = bowlingLineup[Math.floor(Math.random() * bowlingLineup.length)];
  const deathOver = sim.legalBallsInInnings >= (DEMO_MAX_OVERS - 1) * 6;

  if (r < 0.055) {
    return { batRuns: 0, extraType: 'wide', extraRuns: 1, wicket: null };
  }
  if (r < 0.085) {
    const batOnNb = Math.random() < 0.45 ? (Math.random() < 0.4 ? 4 : 1) : 0;
    return { batRuns: batOnNb, extraType: 'noball', extraRuns: 1, wicket: null };
  }
  if (r < 0.115) {
    return { batRuns: 0, extraType: 'bye', extraRuns: Math.random() < 0.7 ? 1 : 2, wicket: null };
  }
  if (r < 0.145) {
    return { batRuns: 0, extraType: 'legbye', extraRuns: 1, wicket: null };
  }
  if (r < (deathOver ? 0.23 : 0.205)) {
    const wkRoll = Math.random();
    let kind: WicketInfo['kind'] = 'caught';
    let runOutNonStriker = false;
    if (wkRoll < 0.45) kind = 'caught';
    else if (wkRoll < 0.68) kind = 'bowled';
    else if (wkRoll < 0.80) kind = 'lbw';
    else if (wkRoll < 0.88) kind = 'stumped';
    else {
      kind = 'run_out';
      runOutNonStriker = Math.random() < 0.4;
    }
    return {
      batRuns: kind === 'run_out' && Math.random() < 0.35 ? 1 : 0,
      extraType: 'none',
      extraRuns: 0,
      wicket: { kind, fielder, runOutNonStriker },
    };
  }

  // Regular scoring distribution tuned so 5-over games regularly hit 45-65 runs & big overs.
  const batRoll = Math.random();
  if (batRoll < 0.22) return { batRuns: 0, extraType: 'none', extraRuns: 0, wicket: null };
  if (batRoll < 0.56) return { batRuns: 1, extraType: 'none', extraRuns: 0, wicket: null };
  if (batRoll < 0.70) return { batRuns: 2, extraType: 'none', extraRuns: 0, wicket: null };
  if (batRoll < 0.73) return { batRuns: 3, extraType: 'none', extraRuns: 0, wicket: null };
  if (batRoll < (deathOver ? 0.88 : 0.90)) return { batRuns: 4, extraType: 'none', extraRuns: 0, wicket: null };
  return { batRuns: 6, extraType: 'none', extraRuns: 0, wicket: null };
}

async function pruneOldRuns(matchId: string, activeRunId: string, completedRuns: string[]): Promise<string[]> {
  if (completedRuns.length <= env.retentionKeepRuns) {
    return completedRuns;
  }
  const keepCompleted = completedRuns.slice(-env.retentionKeepRuns);
  const keepSet = new Set<string>([activeRunId, ...keepCompleted]);
  const { balls, overs, commentary } = getCollections();

  // Retention never removes any ball from the active runId.
  // predictions and chatMessages are intentionally retained across run rollovers so
  // historical leaderboard standings and fan chat history remain intact.
  await Promise.all([
    balls.deleteMany({ matchId, runId: { $nin: [...keepSet] } }),
    overs.deleteMany({ matchId, runId: { $nin: [...keepSet] } }),
    commentary.deleteMany({ matchId, runId: { $nin: [...keepSet] } }),
  ]);
  return keepCompleted;
}

export async function ensureDemoMatch(): Promise<MatchRecord> {
  const { matches } = getCollections();
  const existing = await matches.findOne({ id: DEMO_MATCH_ID });
  if (existing) {
    return existing;
  }

  const doc: MatchRecord = {
    id: DEMO_MATCH_ID,
    title: 'Mumbai Mariners vs Bengaluru Blasters',
    venue: 'Wankhede Exhibition Ground',
    teams: DEMO_TEAMS,
    lineups: DEMO_LINEUPS,
    bowlers: DEMO_BOWLERS,
    maxOvers: DEMO_MAX_OVERS,
    wicketsLimit: DEMO_WICKETS_LIMIT,
    simState: createInitialSimState(0, []),
    updatedAt: new Date().toISOString(),
  };

  try {
    await matches.insertOne(doc);
    console.log('[engine] Created demo match document.');
    return doc;
  } catch {
    // Handle race on parallel startup gracefully by reading winner doc.
    const refetched = await matches.findOne({ id: DEMO_MATCH_ID });
    if (!refetched) {
      throw new Error('Failed to initialize demo match document.');
    }
    return refetched;
  }
}

export async function getEarliestRetainedSeq(matchId: string): Promise<number | null> {
  if (!isDbReady()) return null;
  const { balls } = getCollections();
  const earliest = await balls
    .find({ matchId }, { projection: { seq: 1, _id: 0 } })
    .sort({ seq: 1 })
    .limit(1)
    .toArray();
  return earliest.length > 0 ? earliest[0].seq : null;
}

type MatchSummaryRecord = Pick<
  MatchRecord,
  'id' | 'title' | 'venue' | 'teams' | 'maxOvers' | 'wicketsLimit' | 'simState' | 'updatedAt'
>;

const MATCH_SUMMARY_PROJECTION = {
  id: 1,
  title: 1,
  venue: 1,
  teams: 1,
  maxOvers: 1,
  wicketsLimit: 1,
  simState: 1,
  updatedAt: 1,
  _id: 0,
} as const;

async function buildMatchSummaryFromRecord(match: MatchSummaryRecord): Promise<MatchSummary> {
  const { balls } = getCollections();
  const runBalls = await balls
    .find({ matchId: match.id, runId: match.simState.runId }, { projection: { _id: 0 } })
    .sort({ seq: 1 })
    .toArray();

  const scorecard = buildScorecard(
    runBalls,
    match.teams,
    match.maxOvers,
    match.wicketsLimit,
  );

  return {
    id: match.id,
    title: match.title,
    venue: match.venue,
    teams: match.teams,
    maxOvers: match.maxOvers,
    wicketsLimit: match.wicketsLimit,
    status: match.simState.status,
    currentRunId: match.simState.runId,
    lastSeq: match.simState.lastSeq,
    simActive: match.simState.simActive,
    scorecard,
    updatedAt: match.updatedAt,
  };
}

export async function getMatchSummary(matchId: string): Promise<MatchSummary | null> {
  if (!isDbReady()) return null;
  const { matches } = getCollections();
  const match = await matches.findOne({ id: matchId }, { projection: MATCH_SUMMARY_PROJECTION });
  if (!match) return null;
  return buildMatchSummaryFromRecord(match);
}

export async function listMatchSummaries(): Promise<MatchSummary[]> {
  if (!isDbReady()) return [];
  const { matches } = getCollections();
  const docs = await matches
    .find({}, { projection: MATCH_SUMMARY_PROJECTION })
    .sort({ id: 1 })
    .toArray();
  return Promise.all(docs.map((doc) => buildMatchSummaryFromRecord(doc)));
}

export async function generateNextBall(
  matchId: string,
  custom?: CustomDeliveryInput,
  options?: { ignorePause?: boolean; leaseGuard?: SimLeaseGuard },
): Promise<BallDoc | null> {
  if (!isDbReady()) return null;

  const leaseGuard = options?.leaseGuard;
  const nowFn = leaseGuard?.now ?? Date.now;

  return enqueueMatchWrite(matchId, async () => {
    const { matches, balls, overs } = getCollections();

    const txResult = await withTransaction<{
      publishedBall: BallDoc | null;
      prunePayload: { activeRunId: string; completedRuns: string[] } | null;
      overToScore: { runId: string; innings: 1 | 2; over: number } | null;
    }>(async (session) => {
      let prunePayload: { activeRunId: string; completedRuns: string[] } | null = null;
      const match = await matches.findOne({ id: matchId }, { session });
      if (!match) {
        throw new Error(`Match "${matchId}" not found.`);
      }

      if (leaseGuard) {
        const readNowMs = nowFn();
        if (!match.simState.simActive) {
          return { publishedBall: null, prunePayload: null, overToScore: null };
        }
        if (!isLeaseValidForGuard(match.simLease, leaseGuard, readNowMs)) {
          throw new StaleLeaseError();
        }
      }

      const sim: SimulatorState = { ...match.simState, completedRuns: [...match.simState.completedRuns] };

      // Brief pause between innings or between completed loops so viewers see the transition.
      if (!options?.ignorePause && !custom && sim.pauseTicks > 0) {
        sim.pauseTicks -= 1;
        const pauseFilter = leaseGuard
          ? buildSimLeaseFenceFilter(matchId, leaseGuard, nowFn())
          : { id: matchId };
        const pauseRes = await matches.updateOne(
          pauseFilter,
          { $set: { simState: sim, updatedAt: new Date().toISOString() } },
          { session },
        );
        if (leaseGuard && pauseRes.matchedCount !== 1) {
          throw new StaleLeaseError();
        }
        return { publishedBall: null, prunePayload: null, overToScore: null };
      }

      // Transition out of innings break into innings 2.
      if (sim.status === 'innings_break') {
        sim.innings = 2;
        sim.legalBallsInInnings = 0;
        sim.wicketsInInnings = 0;
        sim.runsInInnings = 0;
        sim.striker = match.lineups[1][0];
        sim.nonStriker = match.lineups[1][1];
        sim.bowler = match.bowlers[0][0];
        sim.nextBatterIdx = 2;
        sim.currentOverBowlerIdx = 0;
        sim.status = 'live';
      } else if (sim.status === 'completed') {
        // Start a fresh match loop with a new runId and continuously increasing seq.
        const updatedCompleted = [...sim.completedRuns, sim.runId];
        const fresh = createInitialSimState(sim.lastSeq, updatedCompleted);
        fresh.simActive = sim.simActive;
        fresh.striker = match.lineups[0][0];
        fresh.nonStriker = match.lineups[0][1];
        fresh.bowler = match.bowlers[1][0];
        Object.assign(sim, fresh);
        prunePayload = { activeRunId: sim.runId, completedRuns: updatedCompleted };
      }

      const battingIdx: 0 | 1 = sim.innings === 2 ? 1 : 0;
      const bowlingIdx: 0 | 1 = sim.innings === 2 ? 0 : 1;
      const battingLineup = match.lineups[battingIdx];
      const bowlingPool = match.bowlers[bowlingIdx];

      const delivery = custom ?? pickSimulatedDelivery(sim, battingIdx, bowlingIdx);
      const extraType: ExtraType = delivery.extraType ?? 'none';
      const batRuns = extraType === 'wide' || extraType === 'bye' || extraType === 'legbye'
        ? 0
        : Math.max(0, Math.min(6, Math.floor(delivery.batRuns)));
      const extraRuns = extraType === 'none'
        ? 0
        : Math.max(1, Math.min(5, Math.floor(delivery.extraRuns ?? 1)));
      const legal = isLegalDelivery(extraType);
      const totalRuns = batRuns + extraRuns;

      const { over, ball } = getDeliveryPosition(sim.legalBallsInInnings);
      const nextSeq = sim.lastSeq + 1;
      const nowIso = new Date().toISOString();

      let wicket: WicketInfo | null = null;
      if (delivery.wicket) {
        const outBatter = delivery.wicket.kind === 'run_out' && delivery.wicket.runOutNonStriker
          ? sim.nonStriker
          : sim.striker;
        wicket = {
          kind: delivery.wicket.kind,
          outBatter,
          ...(delivery.wicket.fielder ? { fielder: delivery.wicket.fielder } : {}),
        };
      }

      // Lock the over BEFORE its first delivery is inserted/published (including wides & no-balls).
      await overs.updateOne(
        { matchId, runId: sim.runId, innings: sim.innings, over },
        {
          $setOnInsert: {
            matchId,
            runId: sim.runId,
            innings: sim.innings,
            over,
            createdAt: nowIso,
          },
          $set: {
            status: 'locked',
            lockedAt: nowIso,
          },
        },
        { upsert: true, session },
      );

      const ballDoc: BallDoc = {
        matchId,
        runId: sim.runId,
        seq: nextSeq,
        innings: sim.innings,
        over,
        ball,
        legal,
        striker: sim.striker,
        nonStriker: sim.nonStriker,
        bowler: sim.bowler,
        batRuns,
        extraType,
        extraRuns,
        totalRuns,
        wicket,
        createdAt: nowIso,
      };

      await balls.insertOne(ballDoc, { session });

      // Advance match state for the next ball.
      sim.lastSeq = nextSeq;
      sim.runsInInnings += totalRuns;
      if (legal) {
        sim.legalBallsInInnings += 1;
      }

      // 1) Strike rotation from runs
      if (shouldRotateForRuns(batRuns, extraType, extraRuns)) {
        const tmp = sim.striker;
        sim.striker = sim.nonStriker;
        sim.nonStriker = tmp;
      }

      // 2) Replace dismissed batter if any
      if (wicket) {
        sim.wicketsInInnings += 1;
        const nextBatter = battingLineup[sim.nextBatterIdx] ?? `Batter ${sim.nextBatterIdx + 1}`;
        sim.nextBatterIdx += 1;
        if (sim.striker === wicket.outBatter) {
          sim.striker = nextBatter;
        } else if (sim.nonStriker === wicket.outBatter) {
          sim.nonStriker = nextBatter;
        }
      }

      const maxLegalBalls = match.maxOvers * 6;
      const allOut = sim.wicketsInInnings >= match.wicketsLimit;
      const oversDone = sim.legalBallsInInnings >= maxLegalBalls;

      let overToScore: { runId: string; innings: 1 | 2; over: number } | null = null;

      if (sim.innings === 1) {
        if (allOut || oversDone) {
          sim.status = 'innings_break';
          sim.target = sim.runsInInnings + 1;
          sim.pauseTicks = 2;
          overToScore = { runId: sim.runId, innings: 1, over };
        } else if (legal && sim.legalBallsInInnings % 6 === 0) {
          // End-of-over strike swap and bowler change.
          const tmp = sim.striker;
          sim.striker = sim.nonStriker;
          sim.nonStriker = tmp;
          sim.currentOverBowlerIdx = (sim.currentOverBowlerIdx + 1) % bowlingPool.length;
          sim.bowler = bowlingPool[sim.currentOverBowlerIdx];
          overToScore = { runId: sim.runId, innings: 1, over };
        }
      } else {
        const target = sim.target ?? 1;
        if (sim.runsInInnings >= target || allOut || oversDone) {
          sim.status = 'completed';
          sim.pauseTicks = 3;
          overToScore = { runId: sim.runId, innings: 2, over };
        } else if (legal && sim.legalBallsInInnings % 6 === 0) {
          const tmp = sim.striker;
          sim.striker = sim.nonStriker;
          sim.nonStriker = tmp;
          sim.currentOverBowlerIdx = (sim.currentOverBowlerIdx + 1) % bowlingPool.length;
          sim.bowler = bowlingPool[sim.currentOverBowlerIdx];
          overToScore = { runId: sim.runId, innings: 2, over };
        }
      }

      const commitFilter = leaseGuard
        ? buildSimLeaseFenceFilter(matchId, leaseGuard, nowFn())
        : { id: matchId };
      const updateRes = await matches.updateOne(
        commitFilter,
        { $set: { simState: sim, updatedAt: nowIso } },
        { session },
      );
      if (leaseGuard && updateRes.matchedCount !== 1) {
        // Throws inside transaction so overs lock and ball insert are rolled back atomically.
        throw new StaleLeaseError();
      }

      return { publishedBall: ballDoc, prunePayload, overToScore };
    });

    const { publishedBall, prunePayload, overToScore } = txResult;

    // Save-before-publish guarantee: WebSocket emit runs strictly AFTER transaction commit.
    if (publishedBall) {
      emitBall(publishedBall);
      // Async commentary worker is queued separately and NEVER blocks live score delivery.
      enqueueCommentary(publishedBall);
    }

    // Score completed over idempotently outside the ball transaction so scoring never stalls the feed.
    let scoredCurrentKey: string | null = null;
    if (overToScore) {
      const currentKey = pendingOverKey(
        matchId,
        overToScore.runId,
        overToScore.innings,
        overToScore.over,
      );
      try {
        const scored = await scoreOverPredictions(
          matchId,
          overToScore.runId,
          overToScore.innings,
          overToScore.over,
        );
        clearPendingForMatch(matchId, overToScore.runId, overToScore.innings, overToScore.over);
        scoredCurrentKey = currentKey;
        if (scored) {
          emitOverScored(matchId, scored);
        }
      } catch (err) {
        trackPendingScoringOver(matchId, overToScore.runId, overToScore.innings, overToScore.over);
        console.error('[engine] Over scoring failed (queued for retry):', err);
      }
    }

    // Retry any previously failed overs with backoff (skips duplicate work for the over just scored).
    const hasPendingOther = [...pendingScoringOvers.keys()].some((k) => k !== scoredCurrentKey);
    if (hasPendingOther && Date.now() - lastRecoveryAttemptMs >= RECOVERY_BACKOFF_MS) {
      try {
        await runRecoverySweep(matchId);
      } catch (err) {
        console.error('[engine] Pending over recovery retry failed:', err);
      }
    }

    // Best-effort retention cleanup runs outside the critical transaction path.
    if (prunePayload) {
      try {
        const kept = await pruneOldRuns(
          matchId,
          prunePayload.activeRunId,
          prunePayload.completedRuns,
        );
        await matches.updateOne(
          { id: matchId },
          { $set: { 'simState.completedRuns': kept } },
        );
      } catch (err) {
        console.error('[engine] Retention cleanup failed:', err);
      }
    }

    return publishedBall;
  });
}

export async function setSimulatorActive(matchId: string, active: boolean): Promise<MatchSummary | null> {
  return enqueueMatchWrite(matchId, async () => {
    const { matches } = getCollections();
    const res = await matches.updateOne(
      { id: matchId },
      { $set: { 'simState.simActive': active, updatedAt: new Date().toISOString() } },
    );
    if (res.matchedCount === 0) return null;
    return getMatchSummary(matchId);
  });
}

export async function forceNextRun(matchId: string): Promise<MatchSummary | null> {
  return enqueueMatchWrite(matchId, async () => {
    const { matches } = getCollections();
    const match = await matches.findOne({ id: matchId });
    if (!match) return null;
    const completedRuns = [...match.simState.completedRuns, match.simState.runId];
    const fresh = createInitialSimState(match.simState.lastSeq, completedRuns);
    fresh.simActive = match.simState.simActive;
    fresh.striker = match.lineups[0][0];
    fresh.nonStriker = match.lineups[0][1];
    fresh.bowler = match.bowlers[1][0];

    await matches.updateOne(
      { id: matchId },
      { $set: { simState: fresh, updatedAt: new Date().toISOString() } },
    );

    const kept = await pruneOldRuns(matchId, fresh.runId, completedRuns);
    await matches.updateOne(
      { id: matchId },
      { $set: { 'simState.completedRuns': kept } },
    );

    return getMatchSummary(matchId);
  });
}

export async function executeSimulatorTickWithLease(deps: {
  matchId: string;
  ownerId: string;
  nowMs?: number;
  ttlMs?: number;
  isActive: () => Promise<boolean>;
  acquireLease: (matchId: string, ownerId: string, nowMs: number, ttlMs: number) => ReturnType<typeof tryAcquireOrRenewSimLease>;
  generateBall: (matchId: string, leaseGuard: SimLeaseGuard) => Promise<BallDoc | null>;
}): Promise<'skipped_inactive' | 'skipped_not_leader' | 'lost_lease' | 'ticked'> {
  const active = await deps.isActive();
  if (!active) return 'skipped_inactive';

  const nowMs = deps.nowMs ?? Date.now();
  const ttlMs = deps.ttlMs ?? DEFAULT_SIM_LEASE_TTL_MS;
  const lease = await deps.acquireLease(deps.matchId, deps.ownerId, nowMs, ttlMs);
  if (!lease.acquired) {
    return 'skipped_not_leader';
  }

  try {
    await deps.generateBall(deps.matchId, {
      ownerId: lease.ownerId,
      fencingToken: lease.fencingToken,
      now: deps.nowMs !== undefined ? () => nowMs : Date.now,
    });
    return 'ticked';
  } catch (err) {
    if (err instanceof StaleLeaseError) {
      return 'lost_lease';
    }
    throw err;
  }
}

export async function releaseDemoSimulatorLease(): Promise<void> {
  if (!isDbReady()) {
    leaderState.isLeader = false;
    leaderState.leaseUntilMs = null;
    return;
  }
  try {
    const { matches } = getCollections();
    await releaseSimLease(matches, DEMO_MATCH_ID, processOwnerId);
  } catch (err) {
    console.warn('[engine] Failed to release simulator lease on shutdown:', err instanceof Error ? err.message : err);
  } finally {
    leaderState.isLeader = false;
    leaderState.leaseUntilMs = null;
  }
}

export function startDemoSimulator(): void {
  if (demoTimer || engineStopped) return;
  console.log(
    `[engine] Starting demo simulator loop (${env.simIntervalMs}ms interval, lease TTL ${DEFAULT_SIM_LEASE_TTL_MS}ms).`,
  );
  demoTimer = setInterval(() => {
    if (engineStopped || !isDbReady()) {
      leaderState.isLeader = false;
      leaderState.leaseUntilMs = null;
      return;
    }
    void (async () => {
      try {
        const { matches } = getCollections();
        const outcome = await executeSimulatorTickWithLease({
          matchId: DEMO_MATCH_ID,
          ownerId: processOwnerId,
          ttlMs: DEFAULT_SIM_LEASE_TTL_MS,
          isActive: async () => {
            const match = await matches.findOne(
              { id: DEMO_MATCH_ID },
              { projection: { 'simState.simActive': 1 } },
            );
            return Boolean(match?.simState.simActive);
          },
          acquireLease: async (matchId, ownerId, nowMs, ttlMs) => {
            const lease = await tryAcquireOrRenewSimLease(matches, matchId, ownerId, nowMs, ttlMs);
            if (lease.acquired) {
              leaderState.isLeader = true;
              leaderState.fencingToken = lease.fencingToken;
              leaderState.leaseUntilMs = lease.leaseUntilMs;
            } else {
              leaderState.isLeader = false;
              leaderState.leaseUntilMs = null;
            }
            return lease;
          },
          generateBall: (matchId, leaseGuard) =>
            generateNextBall(matchId, undefined, { leaseGuard }),
        });
        if (outcome === 'lost_lease') {
          leaderState.isLeader = false;
          leaderState.leaseUntilMs = null;
          console.warn('[engine] Simulator lost leadership mid-tick; aborted commit cleanly.');
        }
      } catch (err) {
        // Fail closed on DB/leadership errors: never fall back to unprotected ticks.
        leaderState.isLeader = false;
        leaderState.leaseUntilMs = null;
        console.error('[engine] Simulator tick error:', err);
      }
    })();
  }, env.simIntervalMs);
}

export function stopDemoSimulator(): void {
  engineStopped = true;
  if (demoTimer) {
    clearInterval(demoTimer);
    demoTimer = null;
  }
}

export function isSimulatorLoopRunning(): boolean {
  return demoTimer !== null;
}
