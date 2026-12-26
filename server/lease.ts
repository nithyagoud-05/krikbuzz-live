import type { Collection } from 'mongodb';
import type { MatchRecord, SimLeaseDoc } from './db.ts';

/**
 * Lease duration = 4x the default 2500ms simulator tick interval.
 * Large enough to absorb normal event-loop/network jitter while enabling
 * fast automatic failover (~10s) after an ungraceful leader crash.
 */
export const DEFAULT_SIM_LEASE_TTL_MS = 10_000;

export class StaleLeaseError extends Error {
  constructor(message = 'Simulator lease is no longer held by this process.') {
    super(message);
    this.name = 'StaleLeaseError';
  }
}

export interface SimLeaseGuard {
  ownerId: string;
  fencingToken: number;
  now?: () => number;
}

export type LeaseAcquireResult =
  | {
      acquired: true;
      ownerId: string;
      fencingToken: number;
      leaseUntilMs: number;
      renewed: boolean;
    }
  | {
      acquired: false;
      reason: 'held_by_other' | 'match_not_found';
    };

export type MinimalMatchesLeaseCollection = Pick<
  Collection<MatchRecord>,
  'findOneAndUpdate' | 'updateOne'
>;

export function isLeaseValidForGuard(
  lease: SimLeaseDoc | null | undefined,
  guard: SimLeaseGuard,
  nowMs: number,
): boolean {
  if (!lease) return false;
  return (
    lease.ownerId === guard.ownerId &&
    lease.fencingToken === guard.fencingToken &&
    typeof lease.leaseUntilMs === 'number' &&
    lease.leaseUntilMs > nowMs
  );
}

/**
 * Builds the MongoDB update filter that atomically fences a match commit to the
 * exact lease owner, monotonically increasing fencingToken, and unexpired TTL.
 */
export function buildSimLeaseFenceFilter(
  matchId: string,
  guard: SimLeaseGuard,
  nowMs: number,
): Record<string, unknown> {
  return {
    id: matchId,
    'simLease.ownerId': guard.ownerId,
    'simLease.fencingToken': guard.fencingToken,
    'simLease.leaseUntilMs': { $gt: nowMs },
  };
}

/**
 * Atomically renews an active lease held by `ownerId`, or acquires an expired /
 * missing lease while strictly incrementing `fencingToken`.
 *
 * - Renewal preserves the current `fencingToken` and extends `leaseUntilMs`.
 * - Takeover from an expired lease atomically increments `fencingToken` by 1.
 * - First-time acquisition on a legacy match document sets `fencingToken: 1`.
 * - Fails closed (throws) on DB errors; callers must NEVER run unprotected ticks.
 */
export async function tryAcquireOrRenewSimLease(
  matchesCol: MinimalMatchesLeaseCollection,
  matchId: string,
  ownerId: string,
  nowMs = Date.now(),
  ttlMs = DEFAULT_SIM_LEASE_TTL_MS,
): Promise<LeaseAcquireResult> {
  const safeTtlMs = Math.max(1_000, Math.floor(ttlMs));
  const nextLeaseUntilMs = nowMs + safeTtlMs;

  // 1) Fast path: renew our own unexpired lease (keeps fencingToken unchanged).
  const renewed = await matchesCol.findOneAndUpdate(
    {
      id: matchId,
      'simLease.ownerId': ownerId,
      'simLease.leaseUntilMs': { $gt: nowMs },
    },
    {
      $set: { 'simLease.leaseUntilMs': nextLeaseUntilMs },
    },
    {
      returnDocument: 'after',
      projection: { _id: 0, simLease: 1 },
    },
  );
  if (renewed?.simLease && renewed.simLease.ownerId === ownerId) {
    return {
      acquired: true,
      ownerId,
      fencingToken: renewed.simLease.fencingToken,
      leaseUntilMs: renewed.simLease.leaseUntilMs,
      renewed: true,
    };
  }

  // 2) Takeover path: acquire an expired (or gracefully released) lease object,
  //    atomically incrementing fencingToken so stale leaders can never commit.
  const takenExpired = await matchesCol.findOneAndUpdate(
    {
      id: matchId,
      'simLease.leaseUntilMs': { $lte: nowMs },
    },
    {
      $set: {
        'simLease.ownerId': ownerId,
        'simLease.leaseUntilMs': nextLeaseUntilMs,
      },
      $inc: {
        'simLease.fencingToken': 1,
      },
    },
    {
      returnDocument: 'after',
      projection: { _id: 0, simLease: 1 },
    },
  );
  if (takenExpired?.simLease && takenExpired.simLease.ownerId === ownerId) {
    return {
      acquired: true,
      ownerId,
      fencingToken: takenExpired.simLease.fencingToken,
      leaseUntilMs: takenExpired.simLease.leaseUntilMs,
      renewed: false,
    };
  }

  // 3) Legacy initialization path: match document has no simLease object yet (or null).
  const initialized = await matchesCol.findOneAndUpdate(
    {
      id: matchId,
      $or: [{ simLease: { $exists: false } }, { simLease: null }],
    },
    {
      $set: {
        simLease: {
          ownerId,
          fencingToken: 1,
          leaseUntilMs: nextLeaseUntilMs,
        },
      },
    },
    {
      returnDocument: 'after',
      projection: { _id: 0, simLease: 1 },
    },
  );
  if (initialized?.simLease && initialized.simLease.ownerId === ownerId) {
    return {
      acquired: true,
      ownerId,
      fencingToken: initialized.simLease.fencingToken,
      leaseUntilMs: initialized.simLease.leaseUntilMs,
      renewed: false,
    };
  }

  return { acquired: false, reason: 'held_by_other' };
}

/**
 * Releases the simulator lease ONLY if currently owned by `ownerId`.
 * Preserves `fencingToken` so the next leader strictly increases generation.
 */
export async function releaseSimLease(
  matchesCol: Pick<Collection<MatchRecord>, 'updateOne'>,
  matchId: string,
  ownerId: string,
): Promise<boolean> {
  const res = await matchesCol.updateOne(
    { id: matchId, 'simLease.ownerId': ownerId },
    {
      $set: {
        'simLease.ownerId': '',
        'simLease.leaseUntilMs': 0,
      },
    },
  );
  return res.modifiedCount > 0;
}
