import type { ChangeStream, ChangeStreamDocument } from 'mongodb';
import type { BallDoc, CommentaryItem, WsServerMessage } from '../shared/cricket.ts';
import { getOverBucket } from '../shared/cricket.ts';
import type {
  ChatDeletionDoc,
  ChatMessageDoc,
  Collections,
  CommentaryDoc,
  OverDoc,
} from './db.ts';
import { getCollections, getDbStatus, isDbReady } from './db.ts';

export const DEFAULT_POLL_INTERVAL_MS = 1_500;
export const DEFAULT_POLL_OVERLAP_MS = 5_000;
export const DEFAULT_STREAM_RETRY_BASE_MS = 15_000;
export const DEFAULT_STREAM_RETRY_MAX_MS = 60_000;
export const DEFAULT_POLL_BATCH_LIMIT = 100;
export const DEFAULT_OVERS_POLL_LIMIT = 50;
export const DEFAULT_SEEN_MAX_ENTRIES = 2_000;

export type SyncMode = 'idle' | 'change_stream' | 'polling' | 'stopped';
export type StreamKey = 'balls' | 'commentary' | 'chatMessages' | 'overs' | 'chatDeletions';

export interface CrossProcessSyncStatus {
  mode: SyncMode;
  changeStreamErrors: number;
  pollTicks: number;
  forwardedEvents: number;
  resumeTokenCount: number;
  lastError: string | null;
}

/**
 * Bounded FIFO deduplication set preventing duplicate WebSocket delivery when
 * events arrive via both local in-process emitters and MongoDB Change Streams/polling.
 */
export function createBoundedSeenSet(maxEntries = DEFAULT_SEEN_MAX_ENTRIES) {
  const seen = new Set<string>();
  return {
    markIfNew(key: string): boolean {
      if (seen.has(key)) return false;
      if (seen.size >= maxEntries) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      seen.add(key);
      return true;
    },
    has(key: string): boolean {
      return seen.has(key);
    },
    clear(): void {
      seen.clear();
    },
    get size(): number {
      return seen.size;
    },
  };
}

/**
 * Computes a stable deduplication key for any broadcastable event.
 * Returns null for ephemeral per-connection control frames that should never be deduped globally.
 */
export function getWsEventDedupKey(msg: WsServerMessage): string | null {
  switch (msg.type) {
    case 'ball':
      return `ball:${msg.matchId}:${msg.seq}`;
    case 'commentary':
      return `commentary:${msg.matchId}:${msg.runId}:${msg.seq}`;
    case 'chat':
      return `chat:${msg.matchId}:${msg.id}`;
    case 'chat_deleted':
      return `chat_deleted:${msg.matchId}:${msg.id}`;
    case 'over_scored':
      return `over_scored:${msg.matchId}:${msg.runId}:${msg.innings}:${msg.over}`;
    default:
      return null;
  }
}

export function isInvalidResumeTokenError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const rec = err as { code?: unknown; codeName?: unknown };
    if (rec.code === 260 || rec.code === 280 || rec.code === 286) {
      return true;
    }
    if (
      rec.codeName === 'InvalidResumeToken' ||
      rec.codeName === 'ChangeStreamFatalError' ||
      rec.codeName === 'ChangeStreamHistoryLost'
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /resume\s*token|resumeafter|changestreamhistorylost|oplog|no longer in the oplog/i.test(msg);
}

export function ballDocToWsMessage(ball: BallDoc): WsServerMessage {
  return {
    type: 'ball',
    matchId: ball.matchId,
    runId: ball.runId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    legal: ball.legal,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    batRuns: ball.batRuns,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    createdAt: ball.createdAt,
    serverTs: Date.now(),
  };
}

export function commentaryDocToWsMessage(
  doc: Pick<CommentaryDoc | CommentaryItem, 'matchId' | 'runId' | 'seq' | 'text' | 'source' | 'createdAt'>,
): WsServerMessage {
  return {
    type: 'commentary',
    matchId: doc.matchId,
    runId: doc.runId,
    seq: doc.seq,
    text: doc.text,
    source: doc.source,
    createdAt: doc.createdAt,
  };
}

export function chatDocToWsMessage(doc: ChatMessageDoc): WsServerMessage {
  return {
    type: 'chat',
    id: doc.id,
    matchId: doc.matchId,
    userId: doc.userId,
    userName: doc.userName,
    text: doc.text,
    createdAt: doc.createdAt,
  };
}

export function chatDeletionDocToWsMessage(doc: ChatDeletionDoc): WsServerMessage {
  return {
    type: 'chat_deleted',
    id: doc.id,
    matchId: doc.matchId,
  };
}

function overDocToWsMessage(doc: OverDoc, scoredPredictions: number): WsServerMessage {
  const runs = typeof doc.runs === 'number' ? doc.runs : 0;
  return {
    type: 'over_scored',
    matchId: doc.matchId,
    runId: doc.runId,
    innings: doc.innings,
    over: doc.over,
    runs,
    bucket: doc.bucket ?? getOverBucket(runs),
    scoredPredictions,
  };
}

function subtractOverlapMs(iso: string, overlapMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(Math.max(0, ms - overlapMs)).toISOString();
}

export interface CrossProcessStreamHandle {
  key?: StreamKey;
  on: (event: 'change' | 'error' | 'close', handler: (arg?: unknown) => void) => void;
  close: () => Promise<void>;
}

export type CrossProcessCollections = Pick<
  Collections,
  'balls' | 'commentary' | 'chatMessages' | 'chatDeletions' | 'overs' | 'predictions'
> & {
  matches?: Pick<Collections['matches'], 'find'>;
};

export interface CrossProcessSyncDeps {
  emitEvent: (matchId: string, msg: WsServerMessage) => void;
  isReady: () => boolean;
  supportsChangeStreams: () => boolean;
  getCollections: () => CrossProcessCollections;
  openChangeStreams?: (
    cols: CrossProcessCollections,
    resumeTokens: ReadonlyMap<StreamKey, unknown>,
    callbacks: {
      onResumeToken: (key: StreamKey, token: unknown) => void;
      onEvent: (matchId: string, msg: WsServerMessage, meta?: { overScoredAt?: string; chatDeletedAt?: string }) => void;
      onOverScored: (ov: OverDoc) => void;
    },
  ) => CrossProcessStreamHandle[];
  pollIntervalMs?: number;
  pollOverlapMs?: number;
  streamRetryBaseMs?: number;
  streamRetryMaxMs?: number;
  pollBatchLimit?: number;
  now?: () => number;
}

interface Watermarks {
  ballSeqByMatch: Map<string, number>;
  commentaryCreatedAt: string;
  chatCreatedAt: string;
  chatDeletedAt: string;
  overScoredAt: string;
}

async function closeStreamHandles(handles: CrossProcessStreamHandle[]): Promise<void> {
  await Promise.all(
    handles.map(async (s) => {
      try {
        await s.close();
      } catch {
        // Ignore close errors during cleanup/fallback/shutdown.
      }
    }),
  );
}

/**
 * Distributes committed MongoDB events (balls, commentary, chat, chatDeletions,
 * scored overs) across multiple Node.js instances without Redis or paid brokers:
 * - Primary: Per-collection MongoDB Change Streams with resumeAfter token reuse.
 * - Fallback: Immediate + bounded interval polling with clock-skew overlap window.
 * - Recovery: Retries Change Streams with exponential backoff; waits for any
 *   in-flight poll tick and runs a trailing catch-up tick before stopping polling.
 * - Safety: Generation-checked async transitions prevent cursor leaks, double
 *   fallback transitions, and stale async callbacks on shutdown.
 */
export function createCrossProcessSync(deps: CrossProcessSyncDeps) {
  const pollIntervalMs = Math.max(250, deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const pollOverlapMs = Math.max(0, deps.pollOverlapMs ?? DEFAULT_POLL_OVERLAP_MS);
  const streamRetryBaseMs = Math.max(250, deps.streamRetryBaseMs ?? DEFAULT_STREAM_RETRY_BASE_MS);
  const streamRetryMaxMs = Math.max(streamRetryBaseMs, deps.streamRetryMaxMs ?? DEFAULT_STREAM_RETRY_MAX_MS);
  const pollBatchLimit = Math.max(10, Math.min(200, deps.pollBatchLimit ?? DEFAULT_POLL_BATCH_LIMIT));
  const nowMs = deps.now ?? Date.now;
  const nowIso = () => new Date(nowMs()).toISOString();

  let mode: SyncMode = 'idle';
  let stopped = false;
  let changeStreamErrors = 0;
  let retryAttempts = 0;
  let pollTicks = 0;
  let forwardedEvents = 0;
  let lastError: string | null = null;
  let activeStreams: CrossProcessStreamHandle[] = [];
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let activePollPromise: Promise<void> | null = null;
  let streamStarting = false;
  let generation = 0;

  const resumeTokens = new Map<StreamKey, unknown>();
  const watermarks: Watermarks = {
    ballSeqByMatch: new Map<string, number>(),
    commentaryCreatedAt: nowIso(),
    chatCreatedAt: nowIso(),
    chatDeletedAt: nowIso(),
    overScoredAt: nowIso(),
  };

  function advanceBallWatermark(matchId: string, seq: number): void {
    const prev = watermarks.ballSeqByMatch.get(matchId) ?? 0;
    if (seq > prev) {
      watermarks.ballSeqByMatch.set(matchId, seq);
    }
  }

  function advanceIsoWatermark(current: string, candidate: string | undefined): string {
    if (!candidate) return current;
    return candidate > current ? candidate : current;
  }

  /**
   * Emits first and advances watermarks ONLY after emitEvent succeeds so a
   * transient emitter failure cannot permanently skip an event.
   */
  function forward(
    matchId: string,
    msg: WsServerMessage,
    meta?: { overScoredAt?: string; chatDeletedAt?: string },
    expectedGen?: number,
  ): boolean {
    if (stopped) return false;
    if (expectedGen !== undefined && expectedGen !== generation) return false;

    try {
      deps.emitEvent(matchId, msg);
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 120) : 'Event emit error';
      return false;
    }

    forwardedEvents += 1;
    if (msg.type === 'ball') {
      advanceBallWatermark(msg.matchId, msg.seq);
    } else if (msg.type === 'commentary') {
      watermarks.commentaryCreatedAt = advanceIsoWatermark(watermarks.commentaryCreatedAt, msg.createdAt);
    } else if (msg.type === 'chat') {
      watermarks.chatCreatedAt = advanceIsoWatermark(watermarks.chatCreatedAt, msg.createdAt);
    } else if (msg.type === 'chat_deleted' && meta?.chatDeletedAt) {
      watermarks.chatDeletedAt = advanceIsoWatermark(watermarks.chatDeletedAt, meta.chatDeletedAt);
    } else if (msg.type === 'over_scored' && meta?.overScoredAt) {
      watermarks.overScoredAt = advanceIsoWatermark(watermarks.overScoredAt, meta.overScoredAt);
    }
    return true;
  }

  async function discoverMatchIds(cols: CrossProcessCollections): Promise<string[]> {
    const discovered = new Set<string>(watermarks.ballSeqByMatch.keys());
    if (cols.matches && typeof cols.matches.find === 'function') {
      try {
        const docs = await cols.matches
          .find({}, { projection: { _id: 0, id: 1 } })
          .limit(50)
          .toArray();
        for (const d of docs) {
          if (typeof d.id === 'string' && d.id) {
            discovered.add(d.id);
          }
        }
      } catch {
        // Fallback to distinct ball matchIds below.
      }
    }
    if (typeof (cols.balls as { distinct?: (field: string) => Promise<unknown[]> }).distinct === 'function') {
      try {
        const ids = await (cols.balls as { distinct: (field: string) => Promise<unknown[]> }).distinct('matchId');
        for (const id of ids) {
          if (typeof id === 'string' && id) {
            discovered.add(id);
          }
        }
      } catch {
        // Keep previously discovered match IDs.
      }
    }
    return [...discovered];
  }

  async function seedWatermarks(): Promise<void> {
    if (stopped || !deps.isReady()) return;
    try {
      const cols = deps.getCollections();
      const matchIds = await discoverMatchIds(cols);
      if (stopped) return;

      if (matchIds.length > 0) {
        await Promise.all(
          matchIds.map(async (matchId) => {
            const latest = await cols.balls
              .find({ matchId }, { projection: { _id: 0, matchId: 1, seq: 1 } })
              .sort({ seq: -1 })
              .limit(1)
              .toArray();
            if (stopped) return;
            if (latest[0]) {
              advanceBallWatermark(latest[0].matchId, latest[0].seq);
            } else if (!watermarks.ballSeqByMatch.has(matchId)) {
              watermarks.ballSeqByMatch.set(matchId, 0);
            }
          }),
        );
      } else {
        const latestBalls = await cols.balls
          .find({}, { projection: { _id: 0, matchId: 1, seq: 1 } })
          .sort({ seq: -1 })
          .limit(25)
          .toArray();
        if (stopped) return;
        for (const b of latestBalls) {
          advanceBallWatermark(b.matchId, b.seq);
        }
      }

      const ts = nowIso();
      watermarks.commentaryCreatedAt = ts;
      watermarks.chatCreatedAt = ts;
      watermarks.chatDeletedAt = ts;
      watermarks.overScoredAt = ts;
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 120) : 'Failed to seed watermarks';
    }
  }

  async function closeActiveStreams(): Promise<void> {
    const toClose = activeStreams;
    activeStreams = [];
    if (toClose.length > 0) {
      await closeStreamHandles(toClose);
    }
  }

  function stopPollingTimer(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function clearRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  async function countScoredPredictions(
    cols: Pick<Collections, 'predictions'>,
    doc: OverDoc,
  ): Promise<number> {
    try {
      return await cols.predictions.countDocuments({
        matchId: doc.matchId,
        runId: doc.runId,
        innings: doc.innings,
        over: doc.over,
        points: { $ne: null },
      });
    } catch {
      return 0;
    }
  }

  async function executePollTick(): Promise<void> {
    if (stopped || !deps.isReady()) return;
    pollTicks += 1;
    try {
      const cols = deps.getCollections();

      // 1) Discover any newly created matches and poll balls strictly after highest seen seq.
      const matchIds = await discoverMatchIds(cols);
      if (stopped) return;

      if (matchIds.length > 0) {
        for (const matchId of matchIds) {
          if (stopped) return;
          const lastSeq = watermarks.ballSeqByMatch.get(matchId) ?? 0;
          const newBalls = await cols.balls
            .find({ matchId, seq: { $gt: lastSeq } }, { projection: { _id: 0 } })
            .sort({ seq: 1 })
            .limit(pollBatchLimit)
            .toArray();
          if (stopped) return;
          for (const ball of newBalls) {
            forward(ball.matchId, ballDocToWsMessage(ball));
          }
        }
      } else {
        const recentBalls = await cols.balls
          .find({}, { projection: { _id: 0 } })
          .sort({ seq: -1 })
          .limit(pollBatchLimit)
          .toArray();
        if (stopped) return;
        recentBalls.reverse();
        for (const ball of recentBalls) {
          forward(ball.matchId, ballDocToWsMessage(ball));
        }
      }

      // 2) Poll commentary with clock-skew overlap window (deduped by stable key).
      const commSince = subtractOverlapMs(watermarks.commentaryCreatedAt, pollOverlapMs);
      const newCommentary = await cols.commentary
        .find({ createdAt: { $gte: commSince } }, { projection: { _id: 0 } })
        .sort({ createdAt: 1, seq: 1 })
        .limit(pollBatchLimit)
        .toArray();
      if (stopped) return;
      for (const doc of newCommentary) {
        forward(doc.matchId, commentaryDocToWsMessage(doc));
      }

      // 3) Poll accepted chat messages with clock-skew overlap window.
      const chatSince = subtractOverlapMs(watermarks.chatCreatedAt, pollOverlapMs);
      const newChat = await cols.chatMessages
        .find({ createdAt: { $gte: chatSince } }, { projection: { _id: 0 } })
        .sort({ createdAt: 1 })
        .limit(pollBatchLimit)
        .toArray();
      if (stopped) return;
      for (const msg of newChat) {
        forward(msg.matchId, chatDocToWsMessage(msg));
      }

      // 4) Poll chat deletion tombstones with clock-skew overlap window.
      const delSince = subtractOverlapMs(watermarks.chatDeletedAt, pollOverlapMs);
      const newDeletions = await cols.chatDeletions
        .find({ deletedAt: { $gte: delSince } }, { projection: { _id: 0 } })
        .sort({ deletedAt: 1 })
        .limit(pollBatchLimit)
        .toArray();
      if (stopped) return;
      for (const del of newDeletions) {
        forward(del.matchId, chatDeletionDocToWsMessage(del), { chatDeletedAt: del.deletedAt });
      }

      // 5) Poll scored overs with clock-skew overlap window.
      const overSince = subtractOverlapMs(watermarks.overScoredAt, pollOverlapMs);
      const newOvers = await cols.overs
        .find(
          { status: 'scored', scoredAt: { $gte: overSince } },
          { projection: { _id: 0 } },
        )
        .sort({ scoredAt: 1 })
        .limit(DEFAULT_OVERS_POLL_LIMIT)
        .toArray();
      if (stopped) return;
      for (const ov of newOvers) {
        const scoredPredictions = await countScoredPredictions(cols, ov);
        if (stopped) return;
        forward(ov.matchId, overDocToWsMessage(ov, scoredPredictions), { overScoredAt: ov.scoredAt });
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 120) : 'Polling sync error';
    }
  }

  /**
   * Serializes polling operations so concurrent ticks never overlap.
   * When `waitForCatchUp` is true (handoff path), waits for any in-flight tick
   * and executes one guaranteed trailing catch-up tick before resolving.
   */
  async function runPollTick(waitForCatchUp = false): Promise<void> {
    if (stopped || !deps.isReady()) return;
    if (activePollPromise) {
      if (!waitForCatchUp) return;
      await activePollPromise;
      if (stopped || !deps.isReady()) return;
    }
    const tick = executePollTick().finally(() => {
      if (activePollPromise === tick) {
        activePollPromise = null;
      }
    });
    activePollPromise = tick;
    await tick;
  }

  function scheduleChangeStreamRetry(): void {
    if (stopped || retryTimer || !deps.supportsChangeStreams()) return;
    const delayMs = Math.min(streamRetryMaxMs, streamRetryBaseMs * 2 ** Math.min(retryAttempts, 4));
    retryAttempts += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!stopped && deps.isReady()) {
        void tryStartChangeStreams();
      }
    }, delayMs);
  }

  async function enterPollingFallback(reason: string, expectedGen: number, clearTokens = false): Promise<void> {
    if (stopped || expectedGen !== generation) return;
    lastError = reason.slice(0, 120);
    if (clearTokens) {
      resumeTokens.clear();
    }
    await closeActiveStreams();
    if (stopped || expectedGen !== generation) return;
    mode = 'polling';
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        void runPollTick(false);
      }, pollIntervalMs);
    }
    scheduleChangeStreamRetry();
    // Immediate catch-up tick closes any gap between stream interruption and first interval.
    await runPollTick(true);
  }

  function buildDefaultStreams(
    cols: CrossProcessCollections,
    tokens: ReadonlyMap<StreamKey, unknown>,
    callbacks: {
      onResumeToken: (key: StreamKey, token: unknown) => void;
      onEvent: (matchId: string, msg: WsServerMessage, meta?: { overScoredAt?: string; chatDeletedAt?: string }) => void;
      onOverScored: (ov: OverDoc) => void;
    },
  ): CrossProcessStreamHandle[] {
    const opened: CrossProcessStreamHandle[] = [];

    const watchOpts = (key: StreamKey) => {
      const token = tokens.get(key);
      return token !== undefined
        ? { fullDocument: 'updateLookup' as const, resumeAfter: token }
        : { fullDocument: 'updateLookup' as const };
    };

    const wrap = (
      key: StreamKey,
      stream: ChangeStream,
      onDoc: (doc: Record<string, unknown>) => void,
    ): CrossProcessStreamHandle => {
      const handle: CrossProcessStreamHandle = {
        key,
        on: (event, handler) => {
          if (event === 'change') {
            stream.on('change', (change: ChangeStreamDocument) => {
              const rawId = (change as { _id?: unknown })._id;
              if (rawId !== undefined) {
                callbacks.onResumeToken(key, rawId);
              }
              const fullDoc = (change as { fullDocument?: Record<string, unknown> }).fullDocument;
              if (fullDoc) onDoc(fullDoc);
              handler(change);
            });
          } else if (event === 'error') {
            stream.on('error', (err) => handler(err));
          } else if (event === 'close') {
            stream.on('close', () => handler());
          }
        },
        close: () => stream.close(),
      };
      opened.push(handle);
      return handle;
    };

    try {
      const ballsStream = cols.balls.watch(
        [{ $match: { operationType: 'insert' } }],
        watchOpts('balls'),
      ) as unknown as ChangeStream<BallDoc, ChangeStreamDocument<BallDoc>>;
      wrap('balls', ballsStream, (raw) => {
        const ball = raw as unknown as BallDoc;
        if (typeof ball.matchId === 'string' && typeof ball.seq === 'number') {
          callbacks.onEvent(ball.matchId, ballDocToWsMessage(ball));
        }
      });

      const commentaryStream = cols.commentary.watch(
        [{ $match: { operationType: 'insert' } }],
        watchOpts('commentary'),
      ) as unknown as ChangeStream<CommentaryDoc, ChangeStreamDocument<CommentaryDoc>>;
      wrap('commentary', commentaryStream, (raw) => {
        const doc = raw as unknown as CommentaryDoc;
        if (typeof doc.matchId === 'string' && typeof doc.seq === 'number') {
          callbacks.onEvent(doc.matchId, commentaryDocToWsMessage(doc));
        }
      });

      const chatStream = cols.chatMessages.watch(
        [{ $match: { operationType: 'insert' } }],
        watchOpts('chatMessages'),
      ) as unknown as ChangeStream<ChatMessageDoc, ChangeStreamDocument<ChatMessageDoc>>;
      wrap('chatMessages', chatStream, (raw) => {
        const msg = raw as unknown as ChatMessageDoc;
        if (typeof msg.matchId === 'string' && typeof msg.id === 'string') {
          callbacks.onEvent(msg.matchId, chatDocToWsMessage(msg));
        }
      });

      const deletionsStream = cols.chatDeletions.watch(
        [{ $match: { operationType: 'insert' } }],
        watchOpts('chatDeletions'),
      ) as unknown as ChangeStream<ChatDeletionDoc, ChangeStreamDocument<ChatDeletionDoc>>;
      wrap('chatDeletions', deletionsStream, (raw) => {
        const del = raw as unknown as ChatDeletionDoc;
        if (typeof del.matchId === 'string' && typeof del.id === 'string') {
          callbacks.onEvent(del.matchId, chatDeletionDocToWsMessage(del), {
            chatDeletedAt: del.deletedAt,
          });
        }
      });

      const oversStream = cols.overs.watch(
        [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': 'scored' } }],
        watchOpts('overs'),
      ) as unknown as ChangeStream<OverDoc, ChangeStreamDocument<OverDoc>>;
      wrap('overs', oversStream, (raw) => {
        const ov = raw as unknown as OverDoc;
        if (typeof ov.matchId === 'string' && ov.status === 'scored') {
          callbacks.onOverScored(ov);
        }
      });

      return opened;
    } catch (err) {
      // Immediately close any streams opened before the failing .watch() call.
      void closeStreamHandles(opened);
      throw err;
    }
  }

  async function tryStartChangeStreams(): Promise<boolean> {
    if (stopped || streamStarting || !deps.isReady()) return false;
    streamStarting = true;
    const myGen = ++generation;
    let newlyOpened: CrossProcessStreamHandle[] = [];

    try {
      const cols = deps.getCollections();
      const opener = deps.openChangeStreams ?? buildDefaultStreams;

      const callbacks = {
        onResumeToken: (key: StreamKey, token: unknown) => {
          if (stopped || myGen !== generation) return;
          if (token !== undefined && token !== null) {
            resumeTokens.set(key, token);
          }
        },
        onEvent: (
          matchId: string,
          msg: WsServerMessage,
          meta?: { overScoredAt?: string; chatDeletedAt?: string },
        ) => {
          forward(matchId, msg, meta, myGen);
        },
        onOverScored: (ov: OverDoc) => {
          void countScoredPredictions(cols, ov).then((scoredPredictions) => {
            if (stopped || myGen !== generation) return;
            forward(
              ov.matchId,
              overDocToWsMessage(ov, scoredPredictions),
              { overScoredAt: ov.scoredAt },
              myGen,
            );
          });
        },
      };

      newlyOpened = opener(cols, resumeTokens, callbacks);
      if (stopped || myGen !== generation) {
        await closeStreamHandles(newlyOpened);
        return false;
      }

      const handleStreamFailure = (reason: string, err?: unknown) => {
        // Bump generation synchronously so simultaneous errors across multiple
        // streams collapse into exactly ONE fallback transition.
        if (stopped || myGen !== generation) return;
        const failGen = ++generation;
        changeStreamErrors += 1;
        const badResume = isInvalidResumeTokenError(err) || isInvalidResumeTokenError(reason);
        void enterPollingFallback(reason, failGen, badResume);
      };

      for (const stream of newlyOpened) {
        stream.on('error', (err) => {
          const msg = err instanceof Error ? err.message : 'Change stream error';
          handleStreamFailure(msg, err);
        });
        stream.on('close', () => {
          if (mode === 'change_stream' && myGen === generation && !stopped) {
            handleStreamFailure('Change stream closed unexpectedly');
          }
        });
      }

      await closeActiveStreams();
      if (stopped || myGen !== generation) {
        await closeStreamHandles(newlyOpened);
        return false;
      }

      activeStreams = newlyOpened;
      newlyOpened = [];
      mode = 'change_stream';
      retryAttempts = 0;
      clearRetryTimer();

      // Activate emitter mode on every stream AFTER error/close handlers are
      // attached and generation state is committed. mongodb@8 ChangeStreams stay
      // idle (mode=false, no cursor reads, no error events) until a 'change'
      // listener is registered.
      for (const stream of activeStreams) {
        if (stopped || myGen !== generation) break;
        stream.on('change', () => {});
      }
      if (stopped || myGen !== generation) {
        return false;
      }

      // Wait for any in-flight poll tick and run one guaranteed trailing catch-up
      // tick before disabling polling so zero events are lost during handoff.
      await runPollTick(true);
      if (stopped || myGen !== generation) {
        return false;
      }
      stopPollingTimer();
      return true;
    } catch (err) {
      if (newlyOpened.length > 0) {
        await closeStreamHandles(newlyOpened);
      }
      if (stopped || myGen !== generation) {
        return false;
      }
      const failGen = ++generation;
      changeStreamErrors += 1;
      const msg = err instanceof Error ? err.message : 'Change streams unavailable';
      const badResume = isInvalidResumeTokenError(err);
      await enterPollingFallback(msg, failGen, badResume);
      return false;
    } finally {
      streamStarting = false;
    }
  }

  return {
    async start(): Promise<void> {
      if (stopped || mode !== 'idle') return;
      if (!deps.isReady()) return;
      await seedWatermarks();
      if (stopped) return;
      if (deps.supportsChangeStreams()) {
        await tryStartChangeStreams();
      } else {
        await enterPollingFallback('MongoDB deployment does not support change streams', generation, false);
      }
    },
    async stop(): Promise<void> {
      stopped = true;
      generation += 1;
      clearRetryTimer();
      stopPollingTimer();
      const inFlightPoll = activePollPromise;
      await closeActiveStreams();
      if (inFlightPoll) {
        await inFlightPoll.catch(() => undefined);
      }
      mode = 'stopped';
    },
    notifyLocalBall(matchId: string, seq: number): void {
      advanceBallWatermark(matchId, seq);
    },
    runPollTickNow: () => runPollTick(true),
    triggerStreamRetryNow: tryStartChangeStreams,
    getStatus(): CrossProcessSyncStatus {
      return {
        mode,
        changeStreamErrors,
        pollTicks,
        forwardedEvents,
        resumeTokenCount: resumeTokens.size,
        lastError,
      };
    },
  };
}

export type CrossProcessSync = ReturnType<typeof createCrossProcessSync>;

let defaultSync: CrossProcessSync | null = null;

export function startCrossProcessSync(
  emitEvent: (matchId: string, msg: WsServerMessage) => void,
): CrossProcessSync {
  if (defaultSync) {
    return defaultSync;
  }
  const sync = createCrossProcessSync({
    emitEvent,
    isReady: isDbReady,
    supportsChangeStreams: () => getDbStatus().replicaSetReady,
    getCollections,
  });
  defaultSync = sync;
  void sync.start().then(() => {
    const status = sync.getStatus();
    console.log(`[sync] Cross-process event sync started (mode=${status.mode}).`);
  });
  return sync;
}

export async function stopCrossProcessSync(): Promise<void> {
  if (!defaultSync) return;
  const current = defaultSync;
  defaultSync = null;
  await current.stop();
}

export function getCrossProcessSyncStatus(): CrossProcessSyncStatus {
  if (!defaultSync) {
    return {
      mode: 'idle',
      changeStreamErrors: 0,
      pollTicks: 0,
      forwardedEvents: 0,
      resumeTokenCount: 0,
      lastError: null,
    };
  }
  return defaultSync.getStatus();
}
