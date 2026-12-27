export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export type WicketKind =
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'stumped'
  | 'hit_wicket'
  | 'run_out'
  | 'obstructing_field'
  | 'retired_out';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface WicketInfo {
  kind: WicketKind;
  outBatter: string;
  fielder?: string;
}

export interface BallDoc {
  matchId: string;
  runId: string;
  seq: number;
  innings: 1 | 2;
  /** 1-indexed over number (e.g. over 1 is legal balls 1..6) */
  over: number;
  /** 1-indexed delivery slot in the over (stays on current slot for wide/no-ball) */
  ball: number;
  legal: boolean;
  striker: string;
  nonStriker: string;
  bowler: string;
  batRuns: number;
  extraType: ExtraType;
  extraRuns: number;
  totalRuns: number;
  wicket: WicketInfo | null;
  createdAt: string;
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
  strikeRate: number;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
}

export interface OverSummary {
  over: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
  bucket: PredictionBucket;
}

export interface InningsScorecard {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: {
    total: number;
    wides: number;
    noballs: number;
    byes: number;
    legbyes: number;
  };
  batters: BatterLine[];
  bowlers: BowlerLine[];
  overSummaries: OverSummary[];
  currentStriker: string | null;
  currentNonStriker: string | null;
  currentBowler: string | null;
  completed: boolean;
}

export interface Scorecard {
  teams: [string, string];
  maxOvers: number;
  wicketsLimit: number;
  innings: [InningsScorecard, InningsScorecard];
  currentInnings: 1 | 2;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  status: 'live' | 'innings_break' | 'completed';
  result: string | null;
  totalDeliveries: number;
  lastSeq: number | null;
  runId: string | null;
}

export interface MatchSummary {
  id: string;
  title: string;
  venue: string;
  teams: [string, string];
  maxOvers: number;
  wicketsLimit: number;
  status: 'live' | 'innings_break' | 'completed';
  currentRunId: string;
  lastSeq: number;
  simActive: boolean;
  scorecard: Scorecard;
  updatedAt: string;
}

export interface TurningPoint {
  seq: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  kind: 'wicket' | 'six' | 'big_over' | 'four';
  label: string;
  runs?: number;
}

export interface PredictionSummary {
  matchId: string;
  runId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  exactHit: boolean | null;
  actualRuns?: number | null;
  actualBucket?: PredictionBucket | null;
  createdAt: string;
  scoredAt?: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  scoredCount: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface OverStatusItem {
  runId: string;
  innings: 1 | 2;
  over: number;
  status: 'open' | 'locked' | 'scored';
  runs?: number;
  bucket?: PredictionBucket;
}

export type CommentarySource = 'ai_generated' | 'ai_cached' | 'fallback';

export interface CommentaryItem {
  matchId: string;
  runId: string;
  seq: number;
  text: string;
  source: CommentarySource;
  createdAt: string;
}

export type AskIntent =
  | 'current_score'
  | 'top_batter'
  | 'best_bowler'
  | 'last_wicket'
  | 'last_over'
  | 'over_runs'
  | 'score_after_over'
  | 'extras_summary'
  | 'boundaries_count'
  | 'required_rate'
  | 'strike_rate'
  | 'player_stats'
  | 'unsupported';

export interface AskEvidenceMeta {
  /** Total number of stored deliveries used to compute the answer. */
  totalCount: number;
  /** Number of sequence IDs included in evidenceSeqs. */
  citedCount: number;
  /** True when evidenceSeqs is a capped subset of the full delivery history. */
  truncated: boolean;
  /** First and last delivery sequence IDs across the complete delivery set used in computation. */
  range: { firstSeq: number; lastSeq: number } | null;
}

export interface AskResponse {
  answer: string;
  intent: AskIntent;
  refused: boolean;
  evidenceSeqs: number[];
  evidence?: AskEvidenceMeta;
  source: 'computed' | 'refused';
  routerSource: 'ai' | 'rules' | 'guard';
}

export interface RecapResponse {
  matchId: string;
  runId: string;
  requestedRunId: string | null;
  sinceSeq: number;
  latestSeq: number;
  missedBalls: number;
  worthShowing: boolean;
  runChanged: boolean;
  inningsChanged: boolean;
  truncated: boolean;
  runs: number;
  wickets: number;
  requiredRateBefore: number | null;
  requiredRateAfter: number | null;
  requiredRateDelta: number | null;
  turningPoints: TurningPoint[];
  narrative: string;
  narrativeSource: CommentarySource;
  note: string | null;
}

export interface InningsSummaryResponse {
  matchId: string;
  runId: string | null;
  innings: 1 | 2;
  unavailable: boolean;
  reason?: string;
  completed: boolean;
  battingTeam: string;
  bowlingTeam: string;
  stats: {
    runs: number;
    wickets: number;
    overs: string;
    runRate: number;
    extras: number;
    topBatter: { name: string; runs: number; balls: number; fours: number; sixes: number } | null;
    bestBowler: { name: string; wickets: number; runsConceded: number; overs: string } | null;
  } | null;
  highlights: TurningPoint[];
  narrative: string;
  narrativeSource: CommentarySource;
}

export type WsServerMessage =
  | {
      type: 'connected';
      matchId: string;
      since: number;
      runId: string | null;
      earliestRetainedSeq: number | null;
    }
  | {
      type: 'ball';
      matchId: string;
      runId: string;
      seq: number;
      innings: 1 | 2;
      over: number;
      ball: number;
      legal: boolean;
      striker: string;
      nonStriker: string;
      bowler: string;
      batRuns: number;
      extraType: ExtraType;
      extraRuns: number;
      totalRuns: number;
      wicket: WicketInfo | null;
      createdAt: string;
      serverTs: number;
    }
  | {
      type: 'chat';
      id: string;
      matchId: string;
      userId: string;
      userName: string;
      text: string;
      createdAt: string;
    }
  | {
      type: 'chat_deleted';
      id: string;
      matchId: string;
    }
  | {
      type: 'over_scored';
      matchId: string;
      runId: string;
      innings: 1 | 2;
      over: number;
      runs: number;
      bucket: PredictionBucket;
      scoredPredictions: number;
    }
  | {
      type: 'commentary';
      matchId: string;
      runId: string;
      seq: number;
      text: string;
      source: CommentarySource;
      createdAt: string;
    }
  | {
      type: 'gap_warning';
      matchId: string;
      since: number;
      earliestRetainedSeq: number;
      message: string;
    }
  | {
      type: 'sync_complete';
      matchId: string;
      replayedCount: number;
      lastSeq: number | null;
    }
  | {
      type: 'error';
      message: string;
    };

export const BOWLER_CREDITED_WICKETS = new Set<WicketKind>([
  'bowled',
  'caught',
  'lbw',
  'stumped',
  'hit_wicket',
]);

export function isLegalDelivery(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function isBallFaced(extraType: ExtraType): boolean {
  return extraType !== 'wide';
}

export function isBowlerWicket(wicket: WicketInfo | null): boolean {
  return wicket !== null && BOWLER_CREDITED_WICKETS.has(wicket.kind);
}

export function bowlerRunsForBall(batRuns: number, extraType: ExtraType, extraRuns: number): number {
  if (extraType === 'bye' || extraType === 'legbye') {
    return 0;
  }
  if (extraType === 'wide') {
    return extraRuns;
  }
  if (extraType === 'noball') {
    return batRuns + extraRuns;
  }
  return batRuns;
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const remainingBalls = legalBalls % 6;
  return `${completedOvers}.${remainingBalls}`;
}

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

export function getOverBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/**
 * Pure prediction scoring rule:
 * Exact bucket match = 10 points; neighbouring bucket = 3 points; otherwise 0.
 * Bucket order is 0-5, 6-10, 11+.
 */
export function scorePredictionBucket(
  predicted: PredictionBucket,
  actual: PredictionBucket,
): { points: number; exactHit: boolean } {
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actual);
  if (predictedIdx === -1 || actualIdx === -1) {
    return { points: 0, exactHit: false };
  }
  const diff = Math.abs(predictedIdx - actualIdx);
  if (diff === 0) return { points: 10, exactHit: true };
  if (diff === 1) return { points: 3, exactHit: false };
  return { points: 0, exactHit: false };
}

/**
 * Deterministic standard competition ranking ("1224"):
 * Sorts by points DESC, exactHits DESC, userId ASC (deterministic display order),
 * and assigns the same rank to entries tied on all ranking criteria (points, exactHits).
 */
export function rankLeaderboardRows(
  rows: readonly Omit<LeaderboardEntry, 'rank'>[],
): LeaderboardEntry[] {
  const sorted = [...rows].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.exactHits !== a.exactHits) return b.exactHits - a.exactHits;
    return a.userId.localeCompare(b.userId);
  });

  const ranked: LeaderboardEntry[] = [];
  for (let idx = 0; idx < sorted.length; idx += 1) {
    const row = sorted[idx];
    const prev = idx > 0 ? ranked[idx - 1] : null;
    const rank =
      prev && prev.points === row.points && prev.exactHits === row.exactHits
        ? prev.rank
        : idx + 1;
    ranked.push({ ...row, rank });
  }
  return ranked;
}

export interface NextPredictionTarget {
  innings: 1 | 2;
  over: number;
}

/**
 * Pure rule determining the single next permitted upcoming over for prediction locking.
 * - Completed match -> null
 * - Innings break -> Innings 2, Over 1 (if not already started/locked)
 * - Live match -> current over if unstarted/unlocked; otherwise strictly the very next over
 *   (or Innings 2, Over 1 when the final over of Innings 1 has already started).
 */
export function getNextPermittedPredictionTarget(
  state: {
    status: 'live' | 'innings_break' | 'completed';
    innings: 1 | 2;
    legalBallsInInnings: number;
    maxOvers: number;
  },
  blockedOverKeys: ReadonlySet<string>,
): NextPredictionTarget | null {
  if (state.status === 'completed') {
    return null;
  }
  if (state.status === 'innings_break') {
    return blockedOverKeys.has('2:1') ? null : { innings: 2, over: 1 };
  }

  const currentOver = Math.floor(Math.max(0, state.legalBallsInInnings) / 6) + 1;
  if (currentOver > state.maxOvers) {
    if (state.innings === 1 && !blockedOverKeys.has('2:1')) {
      return { innings: 2, over: 1 };
    }
    return null;
  }

  if (!blockedOverKeys.has(`${state.innings}:${currentOver}`)) {
    return { innings: state.innings, over: currentOver };
  }

  if (currentOver < state.maxOvers) {
    const nextOver = currentOver + 1;
    return blockedOverKeys.has(`${state.innings}:${nextOver}`)
      ? null
      : { innings: state.innings, over: nextOver };
  }

  if (state.innings === 1 && !blockedOverKeys.has('2:1')) {
    return { innings: 2, over: 1 };
  }

  return null;
}

/**
 * Computes 1-indexed over and ball slot from legal balls completed before this delivery.
 */
export function getDeliveryPosition(legalBallsBefore: number): { over: number; ball: number } {
  return {
    over: Math.floor(legalBallsBefore / 6) + 1,
    ball: (legalBallsBefore % 6) + 1,
  };
}

/**
 * Computes whether strike rotates strictly due to runs on this delivery (before end-of-over swap).
 */
export function shouldRotateForRuns(batRuns: number, extraType: ExtraType, extraRuns: number): boolean {
  if (extraType === 'wide') {
    // 1 wide penalty stays on strike; odd additional runs run by batters swap strike.
    return Math.max(0, extraRuns - 1) % 2 === 1;
  }
  if (extraType === 'noball') {
    // Only bat runs swap strike on a no-ball (the 1 penalty run does not).
    return batRuns % 2 === 1;
  }
  return (batRuns + extraRuns) % 2 === 1;
}

export function formatDismissal(wicket: WicketInfo, bowler: string): string {
  switch (wicket.kind) {
    case 'bowled':
      return `b ${bowler}`;
    case 'caught':
      return wicket.fielder ? `c ${wicket.fielder} b ${bowler}` : `c & b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'stumped':
      return wicket.fielder ? `st ${wicket.fielder} b ${bowler}` : `st b ${bowler}`;
    case 'hit_wicket':
      return `hit wicket b ${bowler}`;
    case 'run_out':
      return wicket.fielder ? `run out (${wicket.fielder})` : 'run out';
    case 'obstructing_field':
      return 'obstructing the field';
    case 'retired_out':
      return 'retired out';
  }
}

function createEmptyInnings(
  innings: 1 | 2,
  battingTeam: string,
  bowlingTeam: string,
): InningsScorecard {
  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    extras: { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 },
    batters: [],
    bowlers: [],
    overSummaries: [],
    currentStriker: null,
    currentNonStriker: null,
    currentBowler: null,
    completed: false,
  };
}

/**
 * Pure replay function: rebuilds the entire match scorecard strictly from immutable BallDoc records.
 * Sorting by seq ensures identical output regardless of arrival order.
 */
export function buildScorecard(
  rawBalls: readonly BallDoc[],
  teams: [string, string],
  maxOvers = 5,
  wicketsLimit = 10,
): Scorecard {
  const balls = [...rawBalls].sort((a, b) => a.seq - b.seq);
  const maxLegalBalls = maxOvers * 6;

  const inningsState: [InningsScorecard, InningsScorecard] = [
    createEmptyInnings(1, teams[0], teams[1]),
    createEmptyInnings(2, teams[1], teams[0]),
  ];

  const batterMaps = [new Map<string, BatterLine>(), new Map<string, BatterLine>()];
  const bowlerMaps = [new Map<string, BowlerLine>(), new Map<string, BowlerLine>()];
  const overMaps = [new Map<number, OverSummary>(), new Map<number, OverSummary>()];

  const getOrCreateBatter = (innIdx: 0 | 1, name: string): BatterLine => {
    const map = batterMaps[innIdx];
    let row = map.get(name);
    if (!row) {
      row = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: null,
        strikeRate: 0,
      };
      map.set(name, row);
      inningsState[innIdx].batters.push(row);
    }
    return row;
  };

  const getOrCreateBowler = (innIdx: 0 | 1, name: string): BowlerLine => {
    const map = bowlerMaps[innIdx];
    let row = map.get(name);
    if (!row) {
      row = {
        name,
        legalBalls: 0,
        overs: '0.0',
        runsConceded: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        economy: 0,
      };
      map.set(name, row);
      inningsState[innIdx].bowlers.push(row);
    }
    return row;
  };

  const getOrCreateOver = (innIdx: 0 | 1, overNum: number): OverSummary => {
    const map = overMaps[innIdx];
    let row = map.get(overNum);
    if (!row) {
      row = {
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        complete: false,
        bucket: '0-5',
      };
      map.set(overNum, row);
      inningsState[innIdx].overSummaries.push(row);
    }
    return row;
  };

  let target: number | null = null;
  let currentInnings: 1 | 2 = 1;
  let status: 'live' | 'innings_break' | 'completed' = 'live';
  let result: string | null = null;

  for (const ball of balls) {
    const innIdx: 0 | 1 = ball.innings === 2 ? 1 : 0;
    const inn = inningsState[innIdx];
    const legal = isLegalDelivery(ball.extraType);
    const totalBallRuns = ball.batRuns + ball.extraRuns;

    if (ball.innings === 2 && !inningsState[0].completed) {
      inningsState[0].completed = true;
      target = inningsState[0].runs + 1;
    }

    currentInnings = ball.innings;
    inn.runs += totalBallRuns;
    if (legal) {
      inn.legalBalls += 1;
    }

    // Extras breakdown
    if (ball.extraRuns > 0) {
      inn.extras.total += ball.extraRuns;
      if (ball.extraType === 'wide') inn.extras.wides += ball.extraRuns;
      if (ball.extraType === 'noball') inn.extras.noballs += ball.extraRuns;
      if (ball.extraType === 'bye') inn.extras.byes += ball.extraRuns;
      if (ball.extraType === 'legbye') inn.extras.legbyes += ball.extraRuns;
    }

    // Batter stats
    const striker = getOrCreateBatter(innIdx, ball.striker);
    getOrCreateBatter(innIdx, ball.nonStriker);
    if (isBallFaced(ball.extraType)) {
      striker.balls += 1;
    }
    striker.runs += ball.batRuns;
    if (ball.batRuns === 4) striker.fours += 1;
    if (ball.batRuns === 6) striker.sixes += 1;

    // Bowler stats
    const bowler = getOrCreateBowler(innIdx, ball.bowler);
    if (legal) bowler.legalBalls += 1;
    bowler.runsConceded += bowlerRunsForBall(ball.batRuns, ball.extraType, ball.extraRuns);
    if (ball.extraType === 'wide') bowler.wides += 1;
    if (ball.extraType === 'noball') bowler.noBalls += 1;

    // Over summary
    const overRow = getOrCreateOver(innIdx, ball.over);
    overRow.runs += totalBallRuns;
    if (legal) overRow.legalBalls += 1;

    // Wicket handling
    if (ball.wicket) {
      inn.wickets += 1;
      overRow.wickets += 1;
      const outBatter = getOrCreateBatter(innIdx, ball.wicket.outBatter);
      outBatter.out = true;
      outBatter.dismissal = formatDismissal(ball.wicket, ball.bowler);
      if (isBowlerWicket(ball.wicket)) {
        bowler.wickets += 1;
      }
    }

    inn.currentStriker = ball.striker;
    inn.currentNonStriker = ball.nonStriker;
    inn.currentBowler = ball.bowler;

    // Check innings / match completion conditions
    const isAllOut = inn.wickets >= wicketsLimit;
    const isOversDone = inn.legalBalls >= maxLegalBalls;

    if (ball.innings === 1) {
      if (isAllOut || isOversDone) {
        inn.completed = true;
        target = inn.runs + 1;
        status = 'innings_break';
      } else {
        status = 'live';
      }
    } else {
      const targetNow = target ?? inningsState[0].runs + 1;
      if (inn.runs >= targetNow) {
        inn.completed = true;
        status = 'completed';
        const wicketsLeft = Math.max(0, wicketsLimit - inn.wickets);
        result = `${teams[1]} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
      } else if (isAllOut || isOversDone) {
        inn.completed = true;
        status = 'completed';
        if (inn.runs === targetNow - 1) {
          result = 'Match tied';
        } else {
          const runMargin = targetNow - 1 - inn.runs;
          result = `${teams[0]} won by ${runMargin} run${runMargin === 1 ? '' : 's'}`;
        }
      } else {
        status = 'live';
      }
    }
  }

  // Finalize derived rates and formatted strings
  for (const inn of inningsState) {
    inn.overs = formatOvers(inn.legalBalls);
    inn.runRate = inn.legalBalls > 0 ? Number(((inn.runs / inn.legalBalls) * 6).toFixed(2)) : 0;

    for (const b of inn.batters) {
      b.strikeRate = b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0;
    }
    for (const bw of inn.bowlers) {
      bw.overs = formatOvers(bw.legalBalls);
      bw.economy = bw.legalBalls > 0 ? Number(((bw.runsConceded / bw.legalBalls) * 6).toFixed(2)) : 0;
    }
    inn.overSummaries.sort((a, b) => a.over - b.over);
    for (const ov of inn.overSummaries) {
      ov.complete = ov.legalBalls >= 6;
      ov.bucket = getOverBucket(ov.runs);
    }
  }

  let runsNeeded: number | null = null;
  let ballsRemaining: number | null = null;
  let requiredRunRate: number | null = null;

  if (target !== null) {
    const chaseInn = inningsState[1];
    runsNeeded = Math.max(0, target - chaseInn.runs);
    ballsRemaining = Math.max(0, maxLegalBalls - chaseInn.legalBalls);
    if (status !== 'completed' && ballsRemaining > 0) {
      requiredRunRate = Number(((runsNeeded / ballsRemaining) * 6).toFixed(2));
    } else if (status !== 'completed' && runsNeeded > 0) {
      requiredRunRate = null;
    } else {
      requiredRunRate = 0;
    }
  }

  const lastBall = balls.length > 0 ? balls[balls.length - 1] : null;

  return {
    teams,
    maxOvers,
    wicketsLimit,
    innings: inningsState,
    currentInnings,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    status,
    result,
    totalDeliveries: balls.length,
    lastSeq: lastBall ? lastBall.seq : null,
    runId: lastBall ? lastBall.runId : null,
  };
}

/**
 * Pure helper to detect turning points across a slice of deliveries (wickets, sixes, 15+ run overs).
 */
export function findTurningPoints(balls: readonly BallDoc[]): TurningPoint[] {
  const points: TurningPoint[] = [];
  const overRuns = new Map<string, { innings: 1 | 2; over: number; runs: number; lastSeq: number; lastBall: number }>();

  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  for (const ball of sorted) {
    if (ball.wicket) {
      points.push({
        seq: ball.seq,
        innings: ball.innings,
        over: ball.over,
        ball: ball.ball,
        kind: 'wicket',
        label: `WICKET: ${ball.wicket.outBatter} (${formatDismissal(ball.wicket, ball.bowler)})`,
      });
    } else if (ball.batRuns === 6) {
      points.push({
        seq: ball.seq,
        innings: ball.innings,
        over: ball.over,
        ball: ball.ball,
        kind: 'six',
        label: `SIX by ${ball.striker} off ${ball.bowler}`,
        runs: 6,
      });
    }

    const key = `${ball.innings}:${ball.over}`;
    const prev = overRuns.get(key) ?? { innings: ball.innings, over: ball.over, runs: 0, lastSeq: ball.seq, lastBall: ball.ball };
    prev.runs += ball.batRuns + ball.extraRuns;
    prev.lastSeq = ball.seq;
    prev.lastBall = ball.ball;
    overRuns.set(key, prev);
  }

  for (const ov of overRuns.values()) {
    if (ov.runs >= 15) {
      points.push({
        seq: ov.lastSeq,
        innings: ov.innings,
        over: ov.over,
        ball: ov.lastBall,
        kind: 'big_over',
        label: `BIG OVER: ${ov.runs} runs in Innings ${ov.innings}, Over ${ov.over}`,
        runs: ov.runs,
      });
    }
  }

  return points.sort((a, b) => a.seq - b.seq);
}
