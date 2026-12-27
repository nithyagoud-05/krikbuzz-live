import { MongoClient } from 'mongodb';
import type { ClientSession, Collection, Db } from 'mongodb';
import type { BallDoc } from '../shared/cricket.ts';
import { env } from './env.ts';

export type UserRole = 'fan' | 'admin';

export interface UserDoc {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: UserRole;
  tokenVersion?: number;
  isTestAccount?: boolean;
  createdAt: string;
}

export interface SimulatorState {
  runId: string;
  innings: 1 | 2;
  legalBallsInInnings: number;
  wicketsInInnings: number;
  runsInInnings: number;
  target: number | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  nextBatterIdx: number;
  currentOverBowlerIdx: number;
  completedRuns: string[];
  lastSeq: number;
  status: 'live' | 'innings_break' | 'completed';
  pauseTicks: number;
  simActive: boolean;
}

export interface SimLeaseDoc {
  ownerId: string;
  fencingToken: number;
  leaseUntilMs: number;
}

export interface MatchRecord {
  id: string;
  title: string;
  venue: string;
  teams: [string, string];
  lineups: [string[], string[]];
  bowlers: [string[], string[]];
  maxOvers: number;
  wicketsLimit: number;
  simState: SimulatorState;
  simLease?: SimLeaseDoc | null;
  updatedAt: string;
}

export interface OverDoc {
  matchId: string;
  runId: string;
  innings: 1 | 2;
  over: number;
  status: 'open' | 'locked' | 'scored';
  runs?: number;
  bucket?: '0-5' | '6-10' | '11+';
  lockedAt?: string;
  scoredAt?: string;
}

export interface PredictionDoc {
  userId: string;
  matchId: string;
  runId: string;
  innings: 1 | 2;
  over: number;
  bucket: '0-5' | '6-10' | '11+';
  points: number | null;
  exactHit: boolean | null;
  actualRuns?: number | null;
  actualBucket?: '0-5' | '6-10' | '11+' | null;
  createdAt: string;
  scoredAt?: string | null;
}

export interface ChatMessageDoc {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface ChatDeletionDoc {
  id: string;
  matchId: string;
  deletedAt: string;
}

export interface CommentaryDoc {
  matchId: string;
  runId: string;
  seq: number;
  text: string;
  source: 'ai_generated' | 'ai_cached' | 'fallback';
  cacheKey: string;
  createdAt: string;
}

export type DbConnectionState = 'not_configured' | 'connecting' | 'connected' | 'error';

export interface Collections {
  users: Collection<UserDoc>;
  matches: Collection<MatchRecord>;
  balls: Collection<BallDoc>;
  overs: Collection<OverDoc>;
  predictions: Collection<PredictionDoc>;
  chatMessages: Collection<ChatMessageDoc>;
  chatDeletions: Collection<ChatDeletionDoc>;
  commentary: Collection<CommentaryDoc>;
}

let client: MongoClient | null = null;
let db: Db | null = null;
let connectionState: DbConnectionState = env.mongodbUri ? 'connecting' : 'not_configured';
let lastDbError: string | null = env.mongodbUri ? null : 'MONGODB_URI is not configured.';
let indexesReady = false;
let replicaSetReady = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let shuttingDown = false;

export function getDbStatus(): {
  state: DbConnectionState;
  error: string | null;
  indexesReady: boolean;
  replicaSetReady: boolean;
} {
  return { state: connectionState, error: lastDbError, indexesReady, replicaSetReady };
}

export function isDbReady(): boolean {
  return connectionState === 'connected' && db !== null;
}

export function getCollections(): Collections {
  if (!db) {
    throw new Error('Database is not connected.');
  }
  return {
    users: db.collection<UserDoc>('users'),
    matches: db.collection<MatchRecord>('matches'),
    balls: db.collection<BallDoc>('balls'),
    overs: db.collection<OverDoc>('overs'),
    predictions: db.collection<PredictionDoc>('predictions'),
    chatMessages: db.collection<ChatMessageDoc>('chatMessages'),
    chatDeletions: db.collection<ChatDeletionDoc>('chatDeletions'),
    commentary: db.collection<CommentaryDoc>('commentary'),
  };
}

export function getMongoClient(): MongoClient | null {
  return client;
}

/**
 * Executes work inside a MongoDB transaction (supported on Atlas / replica sets).
 * Surfaces errors cleanly instead of silently bypassing atomicity.
 */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  if (!client) {
    throw new Error('Database client is not connected.');
  }
  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

export async function ensureIndexes(): Promise<void> {
  const cols = getCollections();
  await Promise.all([
    cols.users.createIndex({ email: 1 }, { unique: true, name: 'uniq_user_email' }),
    cols.users.createIndex({ id: 1 }, { unique: true, name: 'uniq_user_id' }),
    cols.matches.createIndex({ id: 1 }, { unique: true, name: 'uniq_match_id' }),
    cols.balls.createIndex({ matchId: 1, seq: 1 }, { unique: true, name: 'uniq_ball_match_seq' }),
    cols.balls.createIndex({ matchId: 1, runId: 1, seq: 1 }, { name: 'idx_ball_match_run_seq' }),
    cols.overs.createIndex(
      { matchId: 1, runId: 1, innings: 1, over: 1 },
      { unique: true, name: 'uniq_over_key' },
    ),
    cols.predictions.createIndex(
      { userId: 1, matchId: 1, runId: 1, innings: 1, over: 1 },
      { unique: true, name: 'uniq_prediction_user_over' },
    ),
    cols.predictions.createIndex(
      { matchId: 1, runId: 1, innings: 1, over: 1 },
      { name: 'idx_pred_match_run_inn_over' },
    ),
    cols.predictions.createIndex(
      { matchId: 1, points: 1, userId: 1 },
      { name: 'idx_pred_leaderboard' },
    ),
    cols.chatMessages.createIndex({ matchId: 1, createdAt: -1 }, { name: 'idx_chat_match_time' }),
    cols.chatDeletions.createIndex(
      { id: 1, matchId: 1 },
      { unique: true, name: 'uniq_chat_deletion_id_match' },
    ),
    cols.chatDeletions.createIndex(
      { deletedAt: 1 },
      { name: 'idx_chat_deletion_time' },
    ),
    cols.commentary.createIndex(
      { matchId: 1, runId: 1, seq: 1 },
      { unique: true, name: 'uniq_commentary_key' },
    ),
    cols.commentary.createIndex(
      { cacheKey: 1, source: 1 },
      { name: 'idx_commentary_cache' },
    ),
  ]);
  indexesReady = true;
}

export function isMongoAuthorizationError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const rec = err as { code?: unknown; codeName?: unknown };
    if (rec.code === 13 || rec.codeName === 'Unauthorized') return true;
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /not allowed to do action|unauthorized/i.test(msg);
}

export async function connectMongo(onConnected?: () => Promise<void>): Promise<boolean> {
  if (shuttingDown) return false;

  if (!env.mongodbUri) {
    connectionState = 'not_configured';
    lastDbError = 'MONGODB_URI is not configured in environment variables.';
    return false;
  }

  connectionState = 'connecting';
  let nextClient: MongoClient | null = null;
  try {
    nextClient = new MongoClient(env.mongodbUri, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
    });
    await nextClient.connect();
    const adminDb = nextClient.db('admin');
    await adminDb.command({ ping: 1 });
    const hello = await adminDb.command({ hello: 1 }).catch(() => ({} as Record<string, unknown>));
    const supportsTx = Boolean(hello.setName) || hello.msg === 'isdbgrid';

    client = nextClient;
    db = nextClient.db(env.mongodbDbName);
    replicaSetReady = supportsTx;

    await ensureIndexes();
    connectionState = 'connected';
    lastDbError = null;
    console.log(
      `[db] Connected to MongoDB (${env.mongodbDbName}), verified indexes, replicaSetTx=${supportsTx}.`,
    );
    if (!supportsTx) {
      console.warn(
        '[db] Connected MongoDB deployment is not a replica set/sharded cluster; multi-document transactions require a replica set (e.g. MongoDB Atlas).',
      );
    }

    if (onConnected) {
      await onConnected();
    }
    return true;
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : 'Unknown MongoDB connection error';
    const authDenied = isMongoAuthorizationError(err);

    // Close the failed client and clear references so repeated retries never leak socket pools.
    if (nextClient) {
      try {
        await nextClient.close();
      } catch {
        // Ignore close errors during failure cleanup
      }
    }
    if (client === nextClient) {
      client = null;
      db = null;
    }

    connectionState = 'error';
    indexesReady = false;
    replicaSetReady = false;

    if (authDenied) {
      lastDbError =
        `MongoDB user lacks permissions on database "${env.mongodbDbName}" (${rawMessage}). ` +
        `In MongoDB Atlas, grant this user the "readWrite" role on "${env.mongodbDbName}" (or use a dedicated preview DB user in MONGODB_URI), then restart the app.`;
      console.error(`[db] MongoDB authorization failed: ${lastDbError}`);
      return false;
    }

    lastDbError = rawMessage;
    console.error(`[db] MongoDB connection failed: ${rawMessage}`);

    if (!shuttingDown) {
      scheduleReconnect(onConnected);
    }
    return false;
  }
}

function scheduleReconnect(onConnected?: () => Promise<void>): void {
  if (retryTimer || shuttingDown) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connectMongo(onConnected);
  }, 10000);
}

export async function closeMongo(): Promise<void> {
  shuttingDown = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (client) {
    try {
      await client.close();
    } catch {
      // Ignore errors during shutdown close
    }
    client = null;
    db = null;
  }
}
