import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const rawJwtSecret = process.env.JWT_SECRET?.trim();
const jwtSecret = rawJwtSecret && rawJwtSecret.length >= 16
  ? rawJwtSecret
  : crypto.randomBytes(32).toString('hex');

if (!rawJwtSecret) {
  console.warn(
    '[env] JWT_SECRET is not set. Using a temporary in-memory secret for this process. Set JWT_SECRET before production deployment so tokens persist across restarts.',
  );
} else if (rawJwtSecret.length < 16) {
  console.warn(
    '[env] JWT_SECRET is shorter than 16 characters. Using a temporary in-memory secret instead.',
  );
}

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
  nodeEnv: process.env.NODE_ENV ?? 'development',
  mongodbUri: process.env.MONGODB_URI?.trim() ?? '',
  mongodbDbName: process.env.MONGODB_DB_NAME?.trim() || 'krikbuzz_live',
  jwtSecret,
  jwtConfigured: Boolean(rawJwtSecret && rawJwtSecret.length >= 16),
  corsOrigins,
  adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? '',
  adminPassword: process.env.ADMIN_PASSWORD ?? '',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() ?? '',
  moderationMode,
  aiMode,
  aiCommentaryCache,
  aiTimeoutMs,
  aiCommentaryCooldownMs,
  retentionKeepRuns,
  simIntervalMs,
};
