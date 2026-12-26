import 'dotenv/config';
import { MongoClient } from 'mongodb';
import type { UserDoc } from '../server/db.ts';
import { flagVerifiedP2TestAccounts } from '../server/test-accounts.ts';

/**
 * Targeted, idempotent cleanup CLI for the six verified P2 Tester synthetic accounts.
 *
 * Usage:
 *   Dry-run (default, no writes):
 *     npx tsx scripts/flag-p2-test-accounts.ts
 *   Apply targeted flag update (`isTestAccount: true` only):
 *     npx tsx scripts/flag-p2-test-accounts.ts --apply
 *
 * Safety:
 * - Reads MONGODB_URI and MONGODB_DB_NAME from environment (never logs them).
 * - Never prints password hashes, JWTs, cookies, or secrets.
 * - Never deletes users, predictions, or historical records.
 * - Aborts with zero writes if any of the six IDs is missing or fails email/name checks.
 */
async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGODB_URI?.trim();
  const dbName = process.env.MONGODB_DB_NAME?.trim() || 'krikbuzz_live';

  if (!uri) {
    console.error('ERROR: MONGODB_URI is not set. Aborting without touching any database.');
    process.exitCode = 1;
    return;
  }

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db(dbName);
    const users = db.collection<UserDoc>('users');

    const result = await flagVerifiedP2TestAccounts(users, { apply });
    console.log(
      JSON.stringify(
        {
          mode: apply ? 'apply' : 'dry-run',
          dbName,
          ok: result.ok,
          applied: result.applied,
          verifiedCount: result.verifiedCount,
          wouldModifyIds: result.wouldModifyIds,
          alreadyFlaggedIds: result.alreadyFlaggedIds,
          matchedCount: result.matchedCount,
          modifiedCount: result.modifiedCount,
          mismatches: result.mismatches,
          records: result.records,
        },
        null,
        2,
      ),
    );

    if (!result.ok) {
      console.error('ABORTED: One or more target accounts failed verification. Zero records were modified.');
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}

void main().catch((err) => {
  console.error('ERROR:', err instanceof Error ? err.message : 'Unexpected failure');
  process.exitCode = 1;
});
