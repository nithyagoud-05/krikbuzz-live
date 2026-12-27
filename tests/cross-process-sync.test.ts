import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MongoClient } from 'mongodb';
import {
  ballDocToWsMessage,
  chatDeletionDocToWsMessage,
  chatDocToWsMessage,
  commentaryDocToWsMessage,
  createBoundedSeenSet,
  createCrossProcessSync,
  getWsEventDedupKey,
  isInvalidResumeTokenError,
  type CrossProcessStreamHandle,
  type StreamKey,
} from '../server/cross-process-sync.ts';
import { tryAcquireOrRenewSimLease, type MinimalMatchesLeaseCollection } from '../server/lease.ts';
import type { BallDoc, WsServerMessage } from '../shared/cricket.ts';
import type { ChatDeletionDoc, ChatMessageDoc, CommentaryDoc, OverDoc } from '../server/db.ts';

function makeBall(seq: number, matchId = 'demo', runId = 'run-1'): BallDoc {
  return {
    matchId,
    runId,
    seq,
    innings: 1,
    over: Math.floor((seq - 1) / 6) + 1,
    ball: ((seq - 1) % 6) + 1,
    legal: true,
    striker: 'A. Sharma',
    nonStriker: 'R. Kulkarni',
    bowler: 'M. Starc',
    batRuns: 1,
    extraType: 'none',
    extraRuns: 0,
    totalRuns: 1,
    wicket: null,
    createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  };
}

function makeCommentary(seq: number, matchId = 'demo', runId = 'run-1', createdAt?: string): CommentaryDoc {
  return {
    matchId,
    runId,
    seq,
    text: `Ball ${seq} driven to cover.`,
    source: 'fallback',
    cacheKey: `test:${matchId}:${runId}:${seq}`,
    createdAt: createdAt ?? new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  };
}

function makeChat(id: string, seqOffset: number, matchId = 'demo', createdAt?: string): ChatMessageDoc {
  return {
    id,
    matchId,
    userId: 'u-1',
    userName: 'Fan',
    text: `Great shot #${seqOffset}!`,
    createdAt: createdAt ?? new Date(1_700_000_000_000 + seqOffset * 1000).toISOString(),
  };
}

class FakeStream extends EventEmitter implements CrossProcessStreamHandle {
  key?: StreamKey;
  closed = false;
  constructor(key?: StreamKey) {
    super();
    this.key = key;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.emit('close');
  }
}

interface MockStore {
  matches: Array<{ id: string }>;
  balls: BallDoc[];
  commentary: CommentaryDoc[];
  chatMessages: ChatMessageDoc[];
  chatDeletions: ChatDeletionDoc[];
  overs: OverDoc[];
  predictions: Array<{ matchId: string; runId: string; innings: number; over: number; points: number | null }>;
}

function makeEmptyStore(): MockStore {
  return {
    matches: [{ id: 'demo' }],
    balls: [],
    commentary: [],
    chatMessages: [],
    chatDeletions: [],
    overs: [],
    predictions: [],
  };
}

function makeMockCollections(store: MockStore) {
  function sortDocs<T extends Record<string, unknown>>(docs: T[], sortSpec?: Record<string, number>): T[] {
    if (!sortSpec) return docs;
    const entries = Object.entries(sortSpec);
    return [...docs].sort((a, b) => {
      for (const [key, dir] of entries) {
        const av = a[key];
        const bv = b[key];
        if (av === bv) continue;
        if (av === undefined || av === null) return dir === 1 ? -1 : 1;
        if (bv === undefined || bv === null) return dir === 1 ? 1 : -1;
        return (av < bv ? -1 : 1) * (dir >= 0 ? 1 : -1);
      }
      return 0;
    });
  }

  function matchQuery(doc: Record<string, unknown>, query: Record<string, unknown>): boolean {
    for (const [k, cond] of Object.entries(query)) {
      const val = doc[k];
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        const ops = cond as Record<string, unknown>;
        if ('$gt' in ops && !((val as number | string) > (ops.$gt as number | string))) return false;
        if ('$gte' in ops && !((val as number | string) >= (ops.$gte as number | string))) return false;
        if ('$ne' in ops && val === ops.$ne) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  }

  function makeCursor<T extends Record<string, unknown>>(items: T[], query: Record<string, unknown>) {
    let sortSpec: Record<string, number> | undefined;
    let maxCount: number | undefined;
    const cursor = {
      sort(s: Record<string, number>) {
        sortSpec = s;
        return cursor;
      },
      limit(n: number) {
        maxCount = n;
        return cursor;
      },
      async toArray(): Promise<T[]> {
        let out = items.filter((d) => matchQuery(d, query));
        out = sortDocs(out, sortSpec);
        if (typeof maxCount === 'number') out = out.slice(0, maxCount);
        return out;
      },
    };
    return cursor;
  }

  return {
    matches: { find: (q: Record<string, unknown>) => makeCursor(store.matches as unknown as Record<string, unknown>[], q) },
    balls: {
      find: (q: Record<string, unknown>) => makeCursor(store.balls as unknown as Record<string, unknown>[], q),
      distinct: async (field: string) => {
        if (field === 'matchId') {
          return [...new Set(store.balls.map((b) => b.matchId))];
        }
        return [];
      },
    },
    commentary: { find: (q: Record<string, unknown>) => makeCursor(store.commentary as unknown as Record<string, unknown>[], q) },
    chatMessages: { find: (q: Record<string, unknown>) => makeCursor(store.chatMessages as unknown as Record<string, unknown>[], q) },
    chatDeletions: { find: (q: Record<string, unknown>) => makeCursor(store.chatDeletions as unknown as Record<string, unknown>[], q) },
    overs: { find: (q: Record<string, unknown>) => makeCursor(store.overs as unknown as Record<string, unknown>[], q) },
    predictions: {
      async countDocuments(q: Record<string, unknown>): Promise<number> {
        return store.predictions.filter((d) => matchQuery(d as unknown as Record<string, unknown>, q)).length;
      },
    },
  };
}

function makeMockLeaseCollection(): MinimalMatchesLeaseCollection {
  const doc: { id: string; simLease?: { ownerId: string; leaseUntilMs: number; fencingToken: number } } = { id: 'demo' };
  return {
    async findOneAndUpdate(filter: Record<string, unknown>, update: Record<string, unknown>) {
      const lease = doc.simLease;
      if (filter.$or && Array.isArray(filter.$or)) {
        const matched = filter.$or.some((clause) => {
          const c = clause as Record<string, unknown>;
          if ('simLease' in c && c.simLease === null) return lease === null;
          if ('simLease' in c && typeof c.simLease === 'object' && c.simLease !== null && '$exists' in c.simLease) {
            return lease === undefined;
          }
          return false;
        });
        if (!matched) return null;
      } else {
        if (filter['simLease.ownerId'] && lease?.ownerId !== filter['simLease.ownerId']) return null;
        if (filter['simLease.fencingToken'] && lease?.fencingToken !== filter['simLease.fencingToken']) return null;
        if (filter['simLease.leaseUntilMs']) {
          const cond = filter['simLease.leaseUntilMs'] as { $lte?: number; $gt?: number };
          if (typeof cond.$lte === 'number' && (!lease || lease.leaseUntilMs > cond.$lte)) return null;
          if (typeof cond.$gt === 'number' && (!lease || lease.leaseUntilMs <= cond.$gt)) return null;
        }
      }
      const nextLease = lease
        ? { ...lease }
        : { ownerId: '', leaseUntilMs: 0, fencingToken: 0 };
      const $set = update.$set as Record<string, unknown> | undefined;
      const $inc = update.$inc as Record<string, number> | undefined;
      if ($set) {
        if ($set.simLease && typeof $set.simLease === 'object') {
          const full = $set.simLease as { ownerId: string; leaseUntilMs: number; fencingToken: number };
          nextLease.ownerId = full.ownerId;
          nextLease.leaseUntilMs = full.leaseUntilMs;
          nextLease.fencingToken = full.fencingToken;
        }
        if ('simLease.ownerId' in $set) nextLease.ownerId = $set['simLease.ownerId'] as string;
        if ('simLease.leaseUntilMs' in $set) nextLease.leaseUntilMs = $set['simLease.leaseUntilMs'] as number;
        if ('simLease.fencingToken' in $set) nextLease.fencingToken = $set['simLease.fencingToken'] as number;
      }
      if ($inc && 'simLease.fencingToken' in $inc) {
        nextLease.fencingToken += $inc['simLease.fencingToken'];
      }
      doc.simLease = nextLease;
      return { simLease: { ...nextLease } };
    },
    async updateOne() {
      return { matchedCount: 1, modifiedCount: 1 };
    },
  } as unknown as MinimalMatchesLeaseCollection;
}

function makeDedupeEmitter(maxPerClass = 500) {
  const sets = {
    ball: createBoundedSeenSet(maxPerClass),
    over_scored: createBoundedSeenSet(maxPerClass),
    chat_deleted: createBoundedSeenSet(maxPerClass),
    commentary: createBoundedSeenSet(maxPerClass),
    chat: createBoundedSeenSet(maxPerClass),
  };
  const delivered: WsServerMessage[] = [];
  const emit = (_matchId: string, msg: WsServerMessage) => {
    const key = getWsEventDedupKey(msg);
    if (key) {
      const target = sets[msg.type as keyof typeof sets];
      if (target && !target.markIfNew(key)) return;
    }
    delivered.push(msg);
  };
  return { delivered, emit };
}

test('createBoundedSeenSet enforces FIFO bound and deduplicates keys', () => {
  const seen = createBoundedSeenSet(3);
  assert.equal(seen.markIfNew('a'), true);
  assert.equal(seen.markIfNew('b'), true);
  assert.equal(seen.markIfNew('a'), false);
  assert.equal(seen.markIfNew('c'), true);
  assert.equal(seen.size, 3);
  assert.equal(seen.markIfNew('d'), true);
  assert.equal(seen.has('a'), false);
  assert.equal(seen.has('b'), true);
  assert.equal(seen.has('d'), true);
  seen.clear();
  assert.equal(seen.size, 0);
});

test('getWsEventDedupKey returns stable keys for domain events and null for control frames', () => {
  assert.equal(getWsEventDedupKey(ballDocToWsMessage(makeBall(12))), 'ball:demo:12');
  assert.equal(getWsEventDedupKey(commentaryDocToWsMessage(makeCommentary(12))), 'commentary:demo:run-1:12');
  assert.equal(getWsEventDedupKey(chatDocToWsMessage(makeChat('msg-abc', 12))), 'chat:demo:msg-abc');
  assert.equal(
    getWsEventDedupKey(chatDeletionDocToWsMessage({ id: 'msg-abc', matchId: 'demo', deletedAt: new Date().toISOString() })),
    'chat_deleted:demo:msg-abc',
  );
  assert.equal(
    getWsEventDedupKey({ type: 'connected', matchId: 'demo', since: 0, runId: 'run-1', earliestRetainedSeq: 1 }),
    null,
  );
});

test('simultaneous errors across multiple streams trigger exactly ONE fallback transition and immediate catch-up poll', async () => {
  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const { delivered, emit } = makeDedupeEmitter();
  let group: FakeStream[] = [];

  const sync = createCrossProcessSync({
    emitEvent: emit,
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    openChangeStreams: () => {
      group = [
        new FakeStream('balls'),
        new FakeStream('commentary'),
        new FakeStream('chatMessages'),
        new FakeStream('chatDeletions'),
        new FakeStream('overs'),
      ];
      return group;
    },
    pollIntervalMs: 60_000,
    streamRetryBaseMs: 60_000,
  });

  await sync.start();
  assert.equal(sync.getStatus().mode, 'change_stream');
  const pollTicksBefore = sync.getStatus().pollTicks;

  try {
    // Commit ball 1 right as streams fail simultaneously.
    store.balls.push(makeBall(1));
    group[0].emit('error', new Error('Transient network error 1'));
    group[1].emit('error', new Error('Transient network error 2'));
    group[2].emit('error', new Error('Transient network error 3'));

    await new Promise((r) => setTimeout(r, 25));
    const status = sync.getStatus();
    assert.equal(status.mode, 'polling');
    assert.equal(status.changeStreamErrors, 1, 'simultaneous errors must collapse to 1 transition');
    assert.equal(status.pollTicks, pollTicksBefore + 1, 'entering polling fallback must run immediate catch-up tick');
    assert.deepEqual(delivered.filter((m) => m.type === 'ball').map((m) => m.seq), [1]);
  } finally {
    await sync.stop();
  }
  assert.equal(sync.getStatus().mode, 'stopped');
});

test('shutdown during stream initialization closes newly opened streams without leaking cursors', async () => {
  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const { emit } = makeDedupeEmitter();

  let resolveOldClose!: () => void;
  const oldStream: CrossProcessStreamHandle = {
    key: 'balls',
    on: () => {},
    close: () => new Promise<void>((resolve) => {
      resolveOldClose = resolve;
    }),
  };
  let retryStream: FakeStream | null = null;
  let openCount = 0;

  const sync = createCrossProcessSync({
    emitEvent: emit,
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    openChangeStreams: () => {
      openCount += 1;
      if (openCount === 1) return [oldStream];
      retryStream = new FakeStream('balls');
      return [retryStream];
    },
    pollIntervalMs: 60_000,
    streamRetryBaseMs: 60_000,
  });

  await sync.start();
  assert.equal(sync.getStatus().mode, 'change_stream');

  // Start stream retry (blocks inside closeActiveStreams waiting on oldStream.close).
  const retryPromise = sync.triggerStreamRetryNow();
  // Trigger stop while retry is awaiting oldStream.close.
  const stopPromise = sync.stop();
  // Release oldStream.close now.
  resolveOldClose();

  const [retryResult] = await Promise.all([retryPromise, stopPromise]);
  assert.equal(retryResult, false);
  assert.equal(sync.getStatus().mode, 'stopped');
  const openedRetry = retryStream as FakeStream | null;
  assert.equal(openedRetry?.closed, true, 'newly opened stream must be closed when stopped mid-init');
});

test('partial stream initialization failure enters polling safely and leaves no stale active streams', async () => {
  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const { emit } = makeDedupeEmitter();

  const sync = createCrossProcessSync({
    emitEvent: emit,
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    openChangeStreams: () => {
      throw new Error('Partial watch failure on overs stream');
    },
    pollIntervalMs: 60_000,
    streamRetryBaseMs: 60_000,
  });

  await sync.start();
  assert.equal(sync.getStatus().mode, 'polling');
  assert.equal(sync.getStatus().changeStreamErrors, 1);
  await sync.stop();
  assert.equal(sync.getStatus().mode, 'stopped');
});

test('captures resumeAfter token, reuses it on reconnect, and clears it on invalid resume token error', async () => {
  assert.equal(isInvalidResumeTokenError({ code: 286, message: 'ChangeStreamHistoryLost' }), true);
  assert.equal(isInvalidResumeTokenError({ code: 260, message: 'InvalidResumeToken' }), true);
  assert.equal(isInvalidResumeTokenError(new Error('network reset')), false);

  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const { delivered, emit } = makeDedupeEmitter();
  const seenTokensOnOpen: Array<unknown> = [];
  let activeCallbacks: Parameters<NonNullable<Parameters<typeof createCrossProcessSync>[0]['openChangeStreams']>>[2] | null = null;
  let activeStreams: FakeStream[] = [];

  const sync = createCrossProcessSync({
    emitEvent: emit,
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    openChangeStreams: (_cols, resumeTokens, callbacks) => {
      seenTokensOnOpen.push(resumeTokens.get('balls') ?? null);
      activeCallbacks = callbacks;
      activeStreams = [new FakeStream('balls')];
      return activeStreams;
    },
    pollIntervalMs: 60_000,
    streamRetryBaseMs: 60_000,
  });

  await sync.start();
  assert.equal(seenTokensOnOpen[0], null);

  // Capture resume token and deliver ball 1.
  const token1 = { _data: 'resume-token-1' };
  const callbacks1 = activeCallbacks as unknown as {
    onResumeToken: (key: StreamKey, token: unknown) => void;
    onEvent: (matchId: string, msg: WsServerMessage) => void;
  };
  callbacks1.onResumeToken('balls', token1);
  callbacks1.onEvent('demo', ballDocToWsMessage(makeBall(1)));
  assert.equal(sync.getStatus().resumeTokenCount, 1);

  // Simulate recoverable non-token error -> retry MUST reuse token1.
  activeStreams[0].emit('error', new Error('temporary socket drop'));
  await new Promise((r) => setTimeout(r, 15));
  await sync.triggerStreamRetryNow();
  assert.deepEqual(seenTokensOnOpen[1], token1);

  // Simulate invalid/expired resume token error (code 286) -> MUST clear token and fall back to polling.
  const expiredErr = Object.assign(new Error('ChangeStreamHistoryLost'), { code: 286, codeName: 'ChangeStreamHistoryLost' });
  activeStreams[0].emit('error', expiredErr);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sync.getStatus().mode, 'polling');
  assert.equal(sync.getStatus().resumeTokenCount, 0);

  // Next retry starts cleanly with no resume token.
  await sync.triggerStreamRetryNow();
  assert.equal(seenTokensOnOpen[2], null);
  assert.deepEqual(delivered.filter((m) => m.type === 'ball').map((m) => m.seq), [1]);

  await sync.stop();
});

test('clock-skew overlap window catches slightly earlier sender timestamps without duplicates and discovers new matches', async () => {
  const baseNow = 1_700_000_100_000;
  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const { delivered, emit } = makeDedupeEmitter();

  const sync = createCrossProcessSync({
    emitEvent: emit,
    isReady: () => true,
    supportsChangeStreams: () => false,
    getCollections: () => cols as never,
    pollIntervalMs: 60_000,
    pollOverlapMs: 5_000,
    now: () => baseNow,
  });

  await sync.start();

  // Sender clock trails receiver clock by 3 seconds (within 5s overlap window).
  const skewedIso = new Date(baseNow - 3_000).toISOString();
  store.commentary.push(makeCommentary(1, 'demo', 'run-1', skewedIso));
  store.chatMessages.push(makeChat('chat-skew-1', 1, 'demo', skewedIso));
  store.chatDeletions.push({ id: 'chat-skew-1', matchId: 'demo', deletedAt: skewedIso });

  // Also add a brand new match after start with lower seq (seq 1).
  store.matches.push({ id: 'match-2' });
  store.balls.push(makeBall(1, 'match-2', 'run-m2'));

  await sync.runPollTickNow();
  await sync.runPollTickNow(); // idempotent

  assert.equal(delivered.filter((m) => m.type === 'commentary').length, 1);
  assert.equal(delivered.filter((m) => m.type === 'chat').length, 1);
  assert.equal(delivered.filter((m) => m.type === 'chat_deleted').length, 1);
  assert.deepEqual(
    delivered.filter((m) => m.type === 'ball').map((m) => `${m.matchId}:${m.seq}`),
    ['match-2:1'],
  );

  await sync.stop();
});

test('does not advance ball watermark if emitEvent throws transiently', async () => {
  const store = makeEmptyStore();
  store.balls.push(makeBall(1));
  const cols = makeMockCollections(store);
  const delivered: WsServerMessage[] = [];
  let shouldThrow = true;

  const sync = createCrossProcessSync({
    emitEvent: (_matchId, msg) => {
      if (shouldThrow) throw new Error('temporary emit failure');
      delivered.push(msg);
    },
    isReady: () => true,
    supportsChangeStreams: () => false,
    getCollections: () => cols as never,
    pollIntervalMs: 60_000,
  });

  await sync.start();
  store.balls.push(makeBall(2));
  await sync.runPollTickNow();
  assert.equal(delivered.length, 0);

  shouldThrow = false;
  await sync.runPollTickNow();
  assert.deepEqual(delivered.filter((m) => m.type === 'ball').map((m) => m.seq), [2]);
  await sync.stop();
});

test('two-instance simulation (in-memory adapter): leader lease, balls, chat, and chat_deleted propagate in Change Stream and polling modes with zero dupes', async () => {
  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const leaseCol = makeMockLeaseCollection();

  const t0 = 1_700_000_000_000;
  const leaseA = await tryAcquireOrRenewSimLease(leaseCol, 'demo', 'instance-A', t0, 10_000);
  const leaseBBlocked = await tryAcquireOrRenewSimLease(leaseCol, 'demo', 'instance-B', t0 + 1_000, 10_000);
  assert.equal(leaseA.acquired, true);
  assert.equal(leaseA.fencingToken, 1);
  assert.equal(leaseBBlocked.acquired, false);

  const instA = makeDedupeEmitter();
  const instB = makeDedupeEmitter();

  let cbA: Parameters<NonNullable<Parameters<typeof createCrossProcessSync>[0]['openChangeStreams']>>[2] | null = null;
  let cbB: Parameters<NonNullable<Parameters<typeof createCrossProcessSync>[0]['openChangeStreams']>>[2] | null = null;

  // Instance A uses Change Stream mode; Instance B uses polling fallback mode.
  const syncA = createCrossProcessSync({
    emitEvent: instA.emit,
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    openChangeStreams: (_c, _t, callbacks) => {
      cbA = callbacks;
      return [new FakeStream('balls'), new FakeStream('chatDeletions')];
    },
    pollIntervalMs: 60_000,
  });
  const syncB = createCrossProcessSync({
    emitEvent: instB.emit,
    isReady: () => true,
    supportsChangeStreams: () => false,
    getCollections: () => cols as never,
    pollIntervalMs: 60_000,
  });

  await syncA.start();
  await syncB.start();
  assert.equal(syncA.getStatus().mode, 'change_stream');
  assert.equal(syncB.getStatus().mode, 'polling');

  const leaderCallbacks = cbA as unknown as {
    onEvent: (matchId: string, msg: WsServerMessage, meta?: { chatDeletedAt?: string }) => void;
  };

  // Leader Instance A commits balls 1..3 and a chat deletion tombstone.
  for (const seq of [1, 2, 3]) {
    const b = makeBall(seq);
    store.balls.push(b);
    instA.emit('demo', ballDocToWsMessage(b));
    syncA.notifyLocalBall('demo', seq);
    leaderCallbacks.onEvent('demo', ballDocToWsMessage(b)); // Change Stream echo must dedupe on A
  }

  const tombstone: ChatDeletionDoc = {
    id: '11111111-1111-4111-8111-111111111111',
    matchId: 'demo',
    deletedAt: new Date(Date.now() + 1_000).toISOString(),
  };
  store.chatDeletions.push(tombstone);
  // Owning instance A emits locally AND receives Change Stream echo -> must emit ONLY once.
  instA.emit('demo', chatDeletionDocToWsMessage(tombstone));
  leaderCallbacks.onEvent('demo', chatDeletionDocToWsMessage(tombstone), { chatDeletedAt: tombstone.deletedAt });

  // Polling Instance B catches up balls and tombstone with zero duplicates.
  await syncB.runPollTickNow();
  await syncB.runPollTickNow();

  assert.deepEqual(instA.delivered.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3]);
  assert.deepEqual(instB.delivered.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3]);
  assert.equal(instA.delivered.filter((m) => m.type === 'chat_deleted').length, 1);
  assert.equal(instB.delivered.filter((m) => m.type === 'chat_deleted').length, 1);

  // Lease takeover increments fencingToken and rejects stale Instance A.
  const leaseB = await tryAcquireOrRenewSimLease(leaseCol, 'demo', 'instance-B', t0 + 12_000, 10_000);
  const staleA = await tryAcquireOrRenewSimLease(leaseCol, 'demo', 'instance-A', t0 + 12_500, 10_000);
  assert.equal(leaseB.acquired, true);
  assert.equal(leaseB.fencingToken, 2);
  assert.equal(staleA.acquired, false);

  await syncA.stop();
  await syncB.stop();
});

test('per-class bounded deduplication prevents heavy chat traffic from evicting ball or over_scored keys', () => {
  const { delivered, emit } = makeDedupeEmitter(5);

  // Emit ball 1 and over_scored for over 1.
  emit('demo', ballDocToWsMessage(makeBall(1)));
  emit('demo', {
    type: 'over_scored',
    matchId: 'demo',
    runId: 'run-1',
    innings: 1,
    over: 1,
    runs: 8,
    bucket: '6-10',
    scoredPredictions: 2,
  });

  // Flood 10 chat messages (exceeds cap of 5 for chat class).
  for (let i = 1; i <= 10; i += 1) {
    emit('demo', chatDocToWsMessage(makeChat(`chat-${i}`, i)));
  }

  // Re-emitting ball 1 and over_scored 1 MUST still be deduplicated!
  emit('demo', ballDocToWsMessage(makeBall(1)));
  emit('demo', {
    type: 'over_scored',
    matchId: 'demo',
    runId: 'run-1',
    innings: 1,
    over: 1,
    runs: 8,
    bucket: '6-10',
    scoredPredictions: 2,
  });

  assert.equal(delivered.filter((m) => m.type === 'ball').length, 1);
  assert.equal(delivered.filter((m) => m.type === 'over_scored').length, 1);
});

test('attaches change listener on real mongodb ChangeStreams to activate emitter mode and error forwarding', async () => {
  const client = new MongoClient('mongodb://127.0.0.1:27099/test?replicaSet=rs0', {
    serverSelectionTimeoutMS: 250,
  });
  const db = client.db('krikbuzz_regression_unit');
  const realStreams = {
    balls: db.collection('balls').watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' }),
    commentary: db.collection('commentary').watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' }),
    chatMessages: db.collection('chatMessages').watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' }),
    chatDeletions: db.collection('chatDeletions').watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' }),
    overs: db.collection('overs').watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' }),
  };
  const emptyFind = () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) });
  const cols = {
    balls: { watch: () => realStreams.balls, find: emptyFind },
    commentary: { watch: () => realStreams.commentary, find: emptyFind },
    chatMessages: { watch: () => realStreams.chatMessages, find: emptyFind },
    chatDeletions: { watch: () => realStreams.chatDeletions, find: emptyFind },
    overs: { watch: () => realStreams.overs, find: emptyFind },
    predictions: { countDocuments: async () => 0 },
  };

  const sync = createCrossProcessSync({
    emitEvent: () => {},
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    pollIntervalMs: 60_000,
    streamRetryBaseMs: 60_000,
  });

  try {
    await sync.start();
    // Without the fix, all 5 streams stay in mode=false with listenerCount('change')=0.
    for (const [name, stream] of Object.entries(realStreams)) {
      assert.equal(stream.listenerCount('change'), 1, `${name} stream must have a change listener attached`);
      assert.equal((stream as unknown as { mode: unknown }).mode, 'emitter', `${name} stream must enter emitter mode`);
    }

    // Because emitter mode is active, connection failure to 127.0.0.1:27099 emits an error
    // and triggers automatic fallback to polling instead of silently hanging in change_stream mode.
    const deadline = Date.now() + 2_500;
    while (Date.now() < deadline && sync.getStatus().mode !== 'polling') {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(sync.getStatus().mode, 'polling', 'unreachable ChangeStream must fall back to polling');
    assert.ok(sync.getStatus().changeStreamErrors >= 1, 'stream error counter must increment on fallback');
  } finally {
    await sync.stop();
    await client.close().catch(() => {});
  }
});

test('attaches error and close listeners before change listener when starting streams', async () => {
  const store = makeEmptyStore();
  const cols = makeMockCollections(store);
  const attachOrder: string[] = [];

  const orderedHandle: CrossProcessStreamHandle = {
    key: 'balls',
    on: (event) => {
      attachOrder.push(event);
    },
    close: async () => {},
  };

  const sync = createCrossProcessSync({
    emitEvent: () => {},
    isReady: () => true,
    supportsChangeStreams: () => true,
    getCollections: () => cols as never,
    openChangeStreams: () => [orderedHandle],
    pollIntervalMs: 60_000,
    streamRetryBaseMs: 60_000,
  });

  try {
    await sync.start();
    assert.deepEqual(attachOrder, ['error', 'close', 'change']);
  } finally {
    await sync.stop();
  }
});

