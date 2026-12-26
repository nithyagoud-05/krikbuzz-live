import type { Collection } from 'mongodb';
import type { UserDoc } from './db.ts';

/**
 * Exact contract-test user IDs observed on GET https://krikbuzz-live-aa9x.onrender.com/api/matches/demo/leaderboard
 * on 2026-12-26 (six prior "P2 Tester" accounts plus one created during local contract test verification).
 */
export const VERIFIED_P2_TEST_USER_IDS = [
  '1730a8b2-d062-4b30-bf46-ca252792a52b',
  '5d67f320-7a24-4dfc-af85-3cd314731a7f',
  '6d192b84-4594-476f-9695-9e1be05b0481',
  'b12972ff-4d71-4897-9fce-e8ecf8f09c8d',
  'c2f8f26c-85c9-459d-809f-2ba226521b5d',
  'cad465db-5aeb-45a8-961b-c4a803611064',
  '10f4a928-0e08-469a-90fd-3817f79928ed',
] as const;

const EXCLUDED_LEADERBOARD_USER_ID_SET: ReadonlySet<string> = new Set(VERIFIED_P2_TEST_USER_IDS);

/**
 * Exact UUID match only — never matches by display name or email pattern.
 */
export function isExcludedLeaderboardUserId(userId: string): boolean {
  return EXCLUDED_LEADERBOARD_USER_ID_SET.has(userId);
}

/**
 * Strict email pattern emitted by tests/phase2-contract.test.ts:
 * `p2-fan-${Date.now()}@example.com`
 */
export const P2_TEST_EMAIL_PATTERN = /^p2-fan-\d+@example\.com$/i;
export const P2_TEST_DISPLAY_NAME = 'P2 Tester';

export interface SafeUserVerificationRow {
  id: string;
  email: string;
  name: string;
  isTestAccount: boolean;
}

export interface CleanupMismatch {
  id: string;
  reason: string;
}

export interface FlagP2TestAccountsResult {
  ok: boolean;
  applied: boolean;
  verifiedCount: number;
  wouldModifyIds: string[];
  alreadyFlaggedIds: string[];
  matchedCount: number;
  modifiedCount: number;
  mismatches: CleanupMismatch[];
  records: SafeUserVerificationRow[];
}

export type MinimalUsersCollection = Pick<Collection<UserDoc>, 'find' | 'updateMany'>;

/**
 * Verifies the exact seven synthetic P2 Tester IDs against the expected email pattern
 * and display name, and (only when apply=true AND all seven pass) marks them with
 * `isTestAccount: true` without deleting any users, predictions, or history.
 *
 * Never projects, reads, or returns password hashes, tokens, or secrets.
 */
export async function flagVerifiedP2TestAccounts(
  usersCol: MinimalUsersCollection,
  options?: { apply?: boolean },
): Promise<FlagP2TestAccountsResult> {
  const apply = options?.apply === true;
  const targetIds = [...VERIFIED_P2_TEST_USER_IDS];

  const found = await usersCol
    .find(
      { id: { $in: targetIds } },
      { projection: { _id: 0, id: 1, email: 1, name: 1, isTestAccount: 1 } },
    )
    .toArray();

  const byId = new Map<string, SafeUserVerificationRow>();
  const mismatches: CleanupMismatch[] = [];

  for (const doc of found) {
    if (byId.has(doc.id)) {
      mismatches.push({ id: doc.id, reason: 'Duplicate user record found for verified ID.' });
      continue;
    }
    byId.set(doc.id, {
      id: doc.id,
      email: doc.email,
      name: doc.name,
      isTestAccount: doc.isTestAccount === true,
    });
  }

  const records: SafeUserVerificationRow[] = [];
  const wouldModifyIds: string[] = [];
  const alreadyFlaggedIds: string[] = [];

  for (const id of targetIds) {
    const row = byId.get(id);
    if (!row) {
      mismatches.push({ id, reason: 'User ID not found in users collection.' });
      continue;
    }
    records.push(row);

    if (!P2_TEST_EMAIL_PATTERN.test(row.email)) {
      mismatches.push({
        id,
        reason: `Email "${row.email}" does not match expected pattern ${P2_TEST_EMAIL_PATTERN}.`,
      });
      continue;
    }
    if (row.name !== P2_TEST_DISPLAY_NAME) {
      mismatches.push({
        id,
        reason: `Display name "${row.name}" does not match expected "${P2_TEST_DISPLAY_NAME}".`,
      });
      continue;
    }

    if (row.isTestAccount) {
      alreadyFlaggedIds.push(id);
    } else {
      wouldModifyIds.push(id);
    }
  }

  // Abort without modifying ANY record if even one account fails verification.
  if (mismatches.length > 0 || records.length !== targetIds.length) {
    return {
      ok: false,
      applied: false,
      verifiedCount: records.length - mismatches.length,
      wouldModifyIds: [],
      alreadyFlaggedIds,
      matchedCount: 0,
      modifiedCount: 0,
      mismatches,
      records,
    };
  }

  if (!apply || wouldModifyIds.length === 0) {
    return {
      ok: true,
      applied: false,
      verifiedCount: records.length,
      wouldModifyIds,
      alreadyFlaggedIds,
      matchedCount: 0,
      modifiedCount: 0,
      mismatches: [],
      records,
    };
  }

  const updateRes = await usersCol.updateMany(
    {
      id: { $in: targetIds },
      email: P2_TEST_EMAIL_PATTERN,
      name: P2_TEST_DISPLAY_NAME,
      isTestAccount: { $ne: true },
    },
    { $set: { isTestAccount: true } },
  );

  return {
    ok: true,
    applied: true,
    verifiedCount: records.length,
    wouldModifyIds,
    alreadyFlaggedIds,
    matchedCount: updateRes.matchedCount,
    modifiedCount: updateRes.modifiedCount,
    mismatches: [],
    records,
  };
}
