import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

export const MIN_PROD_JWT_SECRET_LENGTH = 32;
export const MIN_DEV_JWT_SECRET_LENGTH = 16;
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export type GeminiKeySource = 'TEST_GEMINI_API_KEY' | 'GEMINI_API_KEY' | 'none';

export function resolveGeminiModel(rawModel: string | undefined): string {
  const trimmed = rawModel?.trim() ?? '';
  return trimmed || DEFAULT_GEMINI_MODEL;
}

/**
 * Uses TEST_GEMINI_API_KEY when explicitly configured in non-production runtimes
 * (such as the isolated AI Studio preview); otherwise falls back to GEMINI_API_KEY.
 * Production always uses GEMINI_API_KEY. Never logs or exposes either key value.
 */
export function resolveGeminiApiKey(
  rawTestKey: string | undefined,
  rawDefaultKey: string | undefined,
  currentNodeEnv: string,
): { geminiApiKey: string; geminiKeySource: GeminiKeySource } {
  const isProduction = currentNodeEnv.trim().toLowerCase() === 'production';
  const testKey = rawTestKey?.trim() ?? '';
  const defaultKey = rawDefaultKey?.trim() ?? '';

  if (!isProduction && testKey) {
    return { geminiApiKey: testKey, geminiKeySource: 'TEST_GEMINI_API_KEY' };
  }
  if (defaultKey) {
    return { geminiApiKey: defaultKey, geminiKeySource: 'GEMINI_API_KEY' };
  }
  return { geminiApiKey: '', geminiKeySource: 'none' };
}

export function resolveJwtSecret(
  rawSecret: string | undefined,
  currentNodeEnv: string,
  onWarn: (message: string) => void = (message) => console.warn(message),
): { jwtSecret: string; jwtConfigured: boolean } {
  const trimmed = rawSecret?.trim() ?? '';
  const isProduction = currentNodeEnv.trim().toLowerCase() === 'production';

  if (isProduction) {
    if (!trimmed) {
      throw new Error(
        `[env] JWT_SECRET must be set in production (minimum ${MIN_PROD_JWT_SECRET_LENGTH} characters).`,
      );
    }
    if (trimmed.length < MIN_PROD_JWT_SECRET_LENGTH) {
      throw new Error(
        `[env] JWT_SECRET must be at least ${MIN_PROD_JWT_SECRET_LENGTH} characters in production.`,
      );
    }
    return { jwtSecret: trimmed, jwtConfigured: true };
  }

  if (trimmed.length >= MIN_DEV_JWT_SECRET_LENGTH) {
    return { jwtSecret: trimmed, jwtConfigured: true };
  }

  if (!trimmed) {
    onWarn(
      `[env] JWT_SECRET is not set. Using a temporary in-memory secret for this ${currentNodeEnv || 'development'} process. Set JWT_SECRET (minimum ${MIN_PROD_JWT_SECRET_LENGTH} characters) before production deployment.`,
    );
  } else {
    onWarn(
      `[env] JWT_SECRET is shorter than ${MIN_DEV_JWT_SECRET_LENGTH} characters. Using a temporary in-memory secret instead.`,
    );
  }
  return { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtConfigured: false };
}

const nodeEnv = process.env.NODE_ENV?.trim() || 'development';
const { jwtSecret, jwtConfigured } = resolveJwtSecret(process.env.JWT_SECRET, nodeEnv);
const { geminiApiKey, geminiKeySource } = resolveGeminiApiKey(
  process.env.TEST_GEMINI_API_KEY,
  process.env.GEMINI_API_KEY,
  nodeEnv,
);

const rawSimInterval = Number(process.env.SIM_INTERVAL_MS);
const simIntervalMs = Number.isFinite(rawSimInterval) && rawSimInterval >= 500 && rawSimInterval <= 3000
  ? Math.floor(rawSimInterval)
  : 2500;

const rawKeepRuns = Number(process.env.RETENTION_KEEP_RUNS);
const retentionKeepRuns = Number.isFinite(rawKeepRuns) && rawKeepRuns >= 1 && rawKeepRuns <= 20
  ? Math.floor(rawKeepRuns)
  : 2;

const rawPort = Number(process.env.PORT);
const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort < 65536
  ? Math.floor(rawPort)
  : 3000;

const corsOrigins = [
  ...(process.env.CORS_ORIGIN ?? '').split(','),
  process.env.APP_URL ?? '',
]
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const rawModMode = (process.env.MODERATION_MODE ?? 'auto').trim().toLowerCase();
const moderationMode: 'auto' | 'rules_only' | 'down' =
  rawModMode === 'rules_only' || rawModMode === 'down' ? rawModMode : 'auto';

const rawAiMode = (process.env.AI_MODE ?? 'auto').trim().toLowerCase();
const aiMode: 'auto' | 'off' = rawAiMode === 'off' ? 'off' : 'auto';

const rawAiCache = (process.env.AI_COMMENTARY_CACHE ?? 'true').trim().toLowerCase();
const aiCommentaryCache = rawAiCache !== 'false' && rawAiCache !== '0';

const rawAiTimeout = Number(process.env.AI_TIMEOUT_MS);
const aiTimeoutMs = Number.isFinite(rawAiTimeout) && rawAiTimeout >= 500 && rawAiTimeout <= 15_000
  ? Math.floor(rawAiTimeout)
  : 6500;

const rawAiCooldown = Number(process.env.AI_COMMENTARY_COOLDOWN_MS);
const aiCommentaryCooldownMs = Number.isFinite(rawAiCooldown) && rawAiCooldown >= 5_000 && rawAiCooldown <= 3_600_000
  ? Math.floor(rawAiCooldown)
  : 60_000;

export const env = {
  port,
  nodeEnv,
  mongodbUri: process.env.MONGODB_URI?.trim() ?? '',
  mongodbDbName: process.env.MONGODB_DB_NAME?.trim() || 'krikbuzz_live',
  jwtSecret,
  jwtConfigured,
  corsOrigins,
  adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? '',
  adminPassword: process.env.ADMIN_PASSWORD ?? '',
  geminiApiKey,
  geminiKeySource,
  geminiModel: resolveGeminiModel(process.env.GEMINI_MODEL),
  moderationMode,
  aiMode,
  aiCommentaryCache,
  aiTimeoutMs,
  aiCommentaryCooldownMs,
  retentionKeepRuns,
  simIntervalMs,
};
