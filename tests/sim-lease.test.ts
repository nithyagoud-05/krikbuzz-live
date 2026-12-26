import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MatchRecord, SimLeaseDoc } from '../server/db.ts';
import {
  StaleLeaseError,
  buildSimLeaseFenceFilter,
  isLeaseValidForGuard,
  releaseSimLease,
  tryAcquireOrRenewSimLease,
} from '../server/lease.ts';
import type { MinimalMatchesLeaseCollection } from '../server/lease.ts';
import {
  executeSimulatorTickWithLease,
  isSimulatorLoopRunning,
  startDemoSimulator,
  stopDemoSimulator,
} from '../server/engine.ts';

interface TransactionalBall {
  seq: number;
  ownerId: string;
  fencingToken: number;
}

/**
 * Realistic atomic in-memory matches collection supporting:
 * - Single-document atomic findOneAndUpdate / updateOne serialization
 * - Renewal, expired takeover, legacy null/missing initialization
 * - Transactional fencing + rollback on stale leader commit
 */
function createAtomicMatchStore(initialLease?: SimLeaseDoc | null) {
  let doc: Pick<MatchRecord, 'id' | 'simLease'> & {
    simActive: boolean;
    pauseTicks: number;
    lastSeq: number;
  } = {
    id: 'demo',
    simActive: true,
    pauseTicks: 0,
    lastSeq: 100,
    ...(initialLease !== undefined ? { simLease: initialLease ? { ...initialLease } : null } : {}),
  };

  const balls: TransactionalBall[] = [];
  let lockedOversCount = 0;

  function cloneLease(l: SimLeaseDoc | null | undefined): SimLeaseDoc | null | undefined {
    if (l === undefined) return undefined;
    if (l === null) return null;
    return { ...l };
  }

  function matchesFilter(filter: Record<string, unknown>): boolean {
    if (filter.id !== undefined && filter.id !== doc.id) return false;
    if (Array.isArray(filter.$or)) {
      const orMatched = filter.$or.some((branch) => matchesFilter(branch as Record<string, unknown>));
      if (!orMatched) return false;
    }
    if ('simLease' in filter) {
      const cond = filter.simLease;
      if (cond === null && doc.simLease !== null) return false;
      if (typeof cond === 'object' && cond !== null && '$exists' in cond) {
        const exists = doc.simLease !== undefined;
        if (exists !== (cond as { $exists: boolean }).$exists) return false;
      }
    }
    if ('simLease.ownerId' in filter) {
      if (doc.simLease?.ownerId !== filter['simLease.ownerId']) return false;
    }
    if ('simLease.fencingToken' in filter) {
      if (doc.simLease?.fencingToken !== filter['simLease.fencingToken']) return false;
    }
    if ('simLease.leaseUntilMs' in filter) {
      const cond = filter['simLease.leaseUntilMs'] as { $gt?: number; $lte?: number };
      const current = doc.simLease?.leaseUntilMs;
      if (typeof current !== 'number') return false;
      if (cond.$gt !== undefined && !(current > cond.$gt)) return false;
      if (cond.$lte !== undefined && !(current <= cond.$lte)) return false;
    }
    return true;
  }

  const colImpl = {
    async findOneAndUpdate(filter: Record<string, unknown>, update: Record<string, unknown>) {
      if (!matchesFilter(filter)) return null;

      const setObj = (update.$set ?? {}) as Record<string, unknown>;
      const incObj = (update.$inc ?? {}) as Record<string, number>;

      if ('simLease' in setObj) {
        doc.simLease = cloneLease(setObj.simLease as SimLeaseDoc | null);
      } else {
        if ('simLease.ownerId' in setObj && doc.simLease) {
          doc.simLease.ownerId = String(setObj['simLease.ownerId']);
        }
        if ('simLease.leaseUntilMs' in setObj && doc.simLease) {
          doc.simLease.leaseUntilMs = Number(setObj['simLease.leaseUntilMs']);
        }
        if ('simLease.fencingToken' in incObj && doc.simLease) {
          doc.simLease.fencingToken += incObj['simLease.fencingToken'];
        }
      }

      return { id: doc.id, simLease: cloneLease(doc.simLease) } as unknown as MatchRecord;
    },

    async updateOne(filter: Record<string, unknown>, update: Record<string, unknown>) {
      if (!matchesFilter(filter)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      const setObj = (update.$set ?? {}) as Record<string, unknown>;
      if ('simLease.ownerId' in setObj && doc.simLease) {
        doc.simLease.ownerId = String(setObj['simLease.ownerId']);
      }
      if ('simLease.leaseUntilMs' in setObj && doc.simLease) {
        doc.simLease.leaseUntilMs = Number(setObj['simLease.leaseUntilMs']);
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
  const col = colImpl as unknown as MinimalMatchesLeaseCollection;

  /**
   * Mirrors generateNextBall()'s exact fenced transaction check + rollback semantics.
   */
  async function fencedCommitBall(
    guard: { ownerId: string; fencingToken: number; now: () => number },
    beforeCommit?: () => Promise<void>,
  ): Promise<TransactionalBall> {
    const snapshotLastSeq = doc.lastSeq;
    const snapshotLockedOvers = lockedOversCount;
    const snapshotBallsLen = balls.length;

    if (!doc.simActive) {
      throw new Error('Unexpected inactive match');
    }
    if (!isLeaseValidForGuard(doc.simLease, guard, guard.now())) {
      throw new StaleLeaseError();
    }

    // Simulate in-flight over lock + ball insert before commit point.
    lockedOversCount += 1;
    const nextBall: TransactionalBall = {
      seq: snapshotLastSeq + 1,
      ownerId: guard.ownerId,
      fencingToken: guard.fencingToken,
    };
    balls.push(nextBall);

    // Optional barrier to inject a concurrent lease takeover mid-flight.
    if (beforeCommit) {
      await beforeCommit();
    }

    const fence = buildSimLeaseFenceFilter(doc.id, guard, guard.now());
    const matched = matchesFilter(fence);
    if (!matched) {
      // Atomic transaction rollback: undo over lock and ball insert completely.
      lockedOversCount = snapshotLockedOvers;
      balls.length = snapshotBallsLen;
      throw new StaleLeaseError();
    }

    doc.lastSeq = nextBall.seq;
    return nextBall;
  }

  return {
    col,
    balls,
    getDoc: () => ({ ...doc, simLease: cloneLease(doc.simLease) }),
    getLockedOversCount: () => lockedOversCount,
    setSimActive: (active: boolean) => {
      doc.simActive = active;
    },
    fencedCommitBall,
  };
}

describe('Distributed simulator lease & fencing', () => {
  it('initializes legacy match documents (missing or null simLease) with fencingToken 1 and prevents concurrent dual leaders', async () => {
    for (const initial of [undefined, null] as const) {
      const store = createAtomicMatchStore(initial);
      const nowMs = 1_700_000_000_000;

      const [resA, resB] = await Promise.all([
        tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-a', nowMs, 10_000),
        tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-b', nowMs, 10_000),
      ]);

      const winners = [resA, resB].filter((r) => r.acquired);
      const losers = [resA, resB].filter((r) => !r.acquired);

      assert.equal(winners.length, 1);
      assert.equal(losers.length, 1);
      assert.equal(winners[0].acquired && winners[0].fencingToken, 1);
      assert.equal(winners[0].acquired && winners[0].renewed, false);
    }
  });

  it('allows only one worker to tick per interval while non-leaders skip cleanly without mutating state', async () => {
    const store = createAtomicMatchStore();
    const nowMs = 1_700_000_000_000;

    const runWorker = (ownerId: string) =>
      executeSimulatorTickWithLease({
        matchId: 'demo',
        ownerId,
        nowMs,
        ttlMs: 10_000,
        isActive: async () => store.getDoc().simActive,
        acquireLease: (m, o, n, t) => tryAcquireOrRenewSimLease(store.col, m, o, n, t),
        generateBall: async (_m, guard) => {
          await store.fencedCommitBall({ ...guard, now: () => nowMs });
          return null;
        },
      });

    const [oA, oB, oC] = await Promise.all([
      runWorker('worker-a'),
      runWorker('worker-b'),
      runWorker('worker-c'),
    ]);

    const outcomes = [oA, oB, oC].sort();
    assert.deepEqual(outcomes, ['skipped_not_leader', 'skipped_not_leader', 'ticked']);
    assert.equal(store.balls.length, 1);
    assert.equal(store.getDoc().lastSeq, 101);
    assert.equal(store.balls[0].fencingToken, 1);

    // Renewal by the same leader keeps fencingToken unchanged and advances once.
    const leaderId = store.balls[0].ownerId;
    const renewed = await executeSimulatorTickWithLease({
      matchId: 'demo',
      ownerId: leaderId,
      nowMs: nowMs + 2_500,
      ttlMs: 10_000,
      isActive: async () => store.getDoc().simActive,
      acquireLease: (m, o, n, t) => tryAcquireOrRenewSimLease(store.col, m, o, n, t),
      generateBall: async (_m, guard) => {
        await store.fencedCommitBall({ ...guard, now: () => nowMs + 2_500 });
        return null;
      },
    });
    assert.equal(renewed, 'ticked');
    assert.equal(store.balls.length, 2);
    assert.equal(store.balls[1].fencingToken, 1);
    assert.equal(store.getDoc().simLease?.leaseUntilMs, nowMs + 12_500);
  });

  it('transfers leadership with strictly incremented fencingToken after expiry (leader crash simulation)', async () => {
    const store = createAtomicMatchStore();
    const t0 = 1_700_000_000_000;

    const first = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-a', t0, 10_000);
    assert.equal(first.acquired, true);
    assert.equal(first.acquired && first.fencingToken, 1);

    // Before expiry, worker-b cannot take over.
    const tooEarly = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-b', t0 + 9_999, 10_000);
    assert.equal(tooEarly.acquired, false);

    // After expiry (worker-a crashed and stopped renewing), worker-b takes over with token 2.
    const takeover = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-b', t0 + 10_000, 10_000);
    assert.equal(takeover.acquired, true);
    assert.equal(takeover.acquired && takeover.fencingToken, 2);
    assert.equal(takeover.acquired && takeover.renewed, false);
    assert.equal(store.getDoc().simLease?.ownerId, 'worker-b');
  });

  it('graceful shutdown releases only own lease, preserves fencingToken, and allows immediate takeover', async () => {
    const store = createAtomicMatchStore();
    const t0 = 1_700_000_000_000;

    const first = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-a', t0, 10_000);
    assert.equal(first.acquired && first.fencingToken, 1);

    // worker-b CANNOT release worker-a's lease.
    const wrongRelease = await releaseSimLease(store.col, 'demo', 'worker-b');
    assert.equal(wrongRelease, false);
    assert.equal(store.getDoc().simLease?.ownerId, 'worker-a');

    // worker-a releases gracefully -> immediate takeover allowed with fencingToken 2.
    const ownRelease = await releaseSimLease(store.col, 'demo', 'worker-a');
    assert.equal(ownRelease, true);
    assert.equal(store.getDoc().simLease?.fencingToken, 1);

    const immediateTakeover = await tryAcquireOrRenewSimLease(
      store.col,
      'demo',
      'worker-b',
      t0 + 100, // well before original 10s TTL
      10_000,
    );
    assert.equal(immediateTakeover.acquired, true);
    assert.equal(immediateTakeover.acquired && immediateTakeover.fencingToken, 2);
    assert.equal(store.getDoc().simLease?.ownerId, 'worker-b');
  });

  it('aborts and rolls back an in-flight commit when leadership transfers mid-flight (stale leader fencing)', async () => {
    const store = createAtomicMatchStore();
    const t0 = 1_700_000_000_000;

    const leaseA = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-a', t0, 10_000);
    assert.equal(leaseA.acquired, true);
    if (!leaseA.acquired) return;

    let clock = t0 + 1_000;
    const outcomeA = await executeSimulatorTickWithLease({
      matchId: 'demo',
      ownerId: 'worker-a',
      nowMs: clock,
      ttlMs: 10_000,
      isActive: async () => true,
      acquireLease: async () => leaseA,
      generateBall: async (_m, guard) => {
        await store.fencedCommitBall({ ...guard, now: () => clock }, async () => {
          // Simulate long stall: lease expires and worker-b takes over with token 2!
          clock = t0 + 12_000;
          const leaseB = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-b', clock, 10_000);
          assert.equal(leaseB.acquired && leaseB.fencingToken, 2);
        });
        return null;
      },
    });

    assert.equal(outcomeA, 'lost_lease');
    // Stale worker-a rolled back completely: zero balls committed, zero over locks leaked!
    assert.equal(store.balls.length, 0);
    assert.equal(store.getLockedOversCount(), 0);
    assert.equal(store.getDoc().lastSeq, 100);
  });

  it('aborts commit if lease expires during in-flight generation even without another leader taking over', async () => {
    const store = createAtomicMatchStore();
    const t0 = 1_700_000_000_000;

    const leaseA = await tryAcquireOrRenewSimLease(store.col, 'demo', 'worker-a', t0, 10_000);
    assert.equal(leaseA.acquired, true);
    if (!leaseA.acquired) return;

    let clock = t0 + 1_000;
    await assert.rejects(
      store.fencedCommitBall(
        { ownerId: 'worker-a', fencingToken: 1, now: () => clock },
        async () => {
          clock = t0 + 10_001; // past leaseUntilMs
        },
      ),
      StaleLeaseError,
    );

    assert.equal(store.balls.length, 0);
    assert.equal(store.getLockedOversCount(), 0);
    assert.equal(store.getDoc().lastSeq, 100);
  });

  it('fails closed on MongoDB leadership error and never generates unprotected balls', async () => {
    let generated = false;
    await assert.rejects(
      executeSimulatorTickWithLease({
        matchId: 'demo',
        ownerId: 'worker-a',
        nowMs: 1_700_000_000_000,
        ttlMs: 10_000,
        isActive: async () => true,
        acquireLease: async () => {
          throw new Error('MongoNetworkError: connection reset');
        },
        generateBall: async () => {
          generated = true;
          return null;
        },
      }),
      /MongoNetworkError/,
    );
    assert.equal(generated, false);
  });

  it('skips ticks when match is paused without acquiring or mutating the lease', async () => {
    const store = createAtomicMatchStore();
    store.setSimActive(false);
    let acquireCalls = 0;

    const outcome = await executeSimulatorTickWithLease({
      matchId: 'demo',
      ownerId: 'worker-a',
      nowMs: 1_700_000_000_000,
      ttlMs: 10_000,
      isActive: async () => store.getDoc().simActive,
      acquireLease: async () => {
        acquireCalls += 1;
        return { acquired: false, reason: 'held_by_other' };
      },
      generateBall: async () => null,
    });

    assert.equal(outcome, 'skipped_inactive');
    assert.equal(acquireCalls, 0);
    assert.equal(store.balls.length, 0);
  });

  it('keeps in-process startDemoSimulator() idempotent across repeated calls and simulated DB reconnects', () => {
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    let createCount = 0;
    let clearCount = 0;

    globalThis.setInterval = ((() => {
      createCount += 1;
      return { id: createCount } as unknown as ReturnType<typeof setInterval>;
    }) as unknown) as typeof setInterval;
    globalThis.clearInterval = ((() => {
      clearCount += 1;
    }) as unknown) as typeof clearInterval;

    try {
      startDemoSimulator();
      startDemoSimulator(); // repeated call / DB reconnect callback
      startDemoSimulator();
      assert.equal(createCount, 1);
      assert.equal(isSimulatorLoopRunning(), true);

      stopDemoSimulator();
      assert.equal(clearCount, 1);
      assert.equal(isSimulatorLoopRunning(), false);
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
    }
  });
});
