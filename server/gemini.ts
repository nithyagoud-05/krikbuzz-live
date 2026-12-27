import { GoogleGenAI } from '@google/genai';
import { env } from './env.ts';

let sharedAiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  if (env.aiMode === 'off' || !env.geminiApiKey) {
    return null;
  }
  if (!sharedAiClient) {
    sharedAiClient = new GoogleGenAI({
      apiKey: env.geminiApiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        retryOptions: { attempts: 1 },
      },
    });
  }
  return sharedAiClient;
}

export function isGeminiAvailable(): boolean {
  return env.aiMode === 'auto' && Boolean(env.geminiApiKey);
}

const MAX_SHARED_COOLDOWN_MS = 3_600_000;
const sharedQuotaState = {
  consecutiveTrips: 0,
  cooldownUntilMs: 0,
};

/**
 * Extracts provider retry guidance (Retry-After header, retryDelay field, or message hint).
 * Returns null if no valid hint is present; never logs raw provider errors.
 */
export function parseRetryAfterMs(err: unknown, now = Date.now(), maxMs = MAX_SHARED_COOLDOWN_MS): number | null {
  const clamp = (ms: number): number | null => {
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return Math.min(maxMs, Math.max(1_000, Math.round(ms)));
  };

  if (typeof err === 'object' && err !== null) {
    const rec = err as {
      retryAfter?: unknown;
      retryDelay?: unknown;
      headers?: { get?: (name: string) => string | null } | Record<string, unknown>;
    };

    // Check Headers / plain header map
    let headerVal: unknown = null;
    if (rec.headers && typeof rec.headers === 'object') {
      if (typeof (rec.headers as { get?: unknown }).get === 'function') {
        headerVal = (rec.headers as { get: (name: string) => string | null }).get('retry-after');
      } else {
        const plain = rec.headers as Record<string, unknown>;
        headerVal = plain['retry-after'] ?? plain['Retry-After'] ?? null;
      }
    }
    if (typeof headerVal === 'string' && headerVal.trim()) {
      const asSeconds = Number(headerVal.trim());
      if (Number.isFinite(asSeconds) && asSeconds > 0) return clamp(asSeconds * 1000);
      const asDate = Date.parse(headerVal.trim());
      if (Number.isFinite(asDate) && asDate > now) return clamp(asDate - now);
    }

    // Check direct retryAfter / retryDelay properties
    for (const candidate of [rec.retryAfter, rec.retryDelay]) {
      if (typeof candidate === 'number' && candidate > 0) return clamp(candidate * 1000);
      if (typeof candidate === 'string') {
        const secMatch = candidate.trim().match(/^(\d+(?:\.\d+)?)s?$/i);
        if (secMatch) return clamp(Number(secMatch[1]) * 1000);
      }
    }
  }

  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const msgMatch = msg.match(/(?:retry(?:\s+in|\s+after)|retryDelay["']?\s*[:=]\s*["']?)(\s*\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)?/i);
  if (msgMatch) {
    const value = Number(msgMatch[1].trim());
    const unit = (msgMatch[2] ?? 's').toLowerCase();
    return clamp(unit === 'ms' ? value : value * 1000);
  }
  return null;
}

export function isGeminiQuotaCoolingDown(now = Date.now()): boolean {
  return sharedQuotaState.cooldownUntilMs > now;
}

export function getGeminiQuotaCooldownState(now = Date.now()): {
  coolingDown: boolean;
  consecutiveTrips: number;
  retryAfterMs: number;
} {
  const retryAfterMs = Math.max(0, sharedQuotaState.cooldownUntilMs - now);
  return {
    coolingDown: retryAfterMs > 0,
    consecutiveTrips: sharedQuotaState.consecutiveTrips,
    retryAfterMs,
  };
}

export function recordGeminiQuotaHit(now = Date.now(), retryAfterHintMs?: number | null): void {
  sharedQuotaState.consecutiveTrips += 1;
  const baseMs = Math.max(5_000, env.aiCommentaryCooldownMs);
  const exponent = Math.min(sharedQuotaState.consecutiveTrips - 1, 6);
  const fallbackDelayMs = Math.min(MAX_SHARED_COOLDOWN_MS, baseMs * 2 ** exponent);
  const delayMs = retryAfterHintMs && retryAfterHintMs > 0
    ? Math.min(MAX_SHARED_COOLDOWN_MS, Math.max(retryAfterHintMs, baseMs))
    : fallbackDelayMs;
  sharedQuotaState.cooldownUntilMs = Math.max(sharedQuotaState.cooldownUntilMs, now + delayMs);
}

export function clearGeminiQuotaCooldown(): void {
  sharedQuotaState.consecutiveTrips = 0;
  sharedQuotaState.cooldownUntilMs = 0;
}

export interface GeminiJsonCallOptions {
  systemInstruction: string;
  inputObj: unknown;
  schema: Record<string, unknown>;
  timeoutMs?: number;
  maxRetries?: number;
  bypassQuotaCooldown?: boolean;
  onLateRateLimit?: (retryAfterMs: number | null) => void;
  rawInvoker?: (args: { systemInstruction: string; input: string; schema: Record<string, unknown> }) => Promise<string | undefined>;
}

export type GeminiJsonResult<T> =
  | { ok: true; data: T; attempts: number }
  | { ok: false; error: string; attempts: number; rateLimited?: boolean; retryAfterMs?: number | null };

export function isRateLimitError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (status === 429) return true;
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /\b429\b|rate.?limit|quota|resource_exhausted/i.test(msg);
}

function sanitizeErrorLabel(err: unknown): string {
  if (isRateLimitError(err)) return 'Gemini rate limit exceeded (429)';
  if (!(err instanceof Error)) return 'Gemini request failed';
  // Never leak secrets or full stack dumps in error strings.
  const msg = err.message.slice(0, 120);
  if (/key|token|auth|secret|bearer/i.test(msg)) {
    return 'Gemini authentication or configuration error';
  }
  return msg;
}

/**
 * Calls Gemini Interactions API (env.geminiModel) server-side with strict timeout,
 * bounded retry with short backoff, and safe JSON parsing.
 */
export async function callGeminiJson<T>(
  options: GeminiJsonOptions<T>,
): Promise<GeminiJsonResult<T>> {
  const timeoutMs = options.timeoutMs ?? env.aiTimeoutMs;
  const maxRetries = Math.max(0, Math.min(2, options.maxRetries ?? 1));
  const serializedInput = JSON.stringify(options.inputObj);

  const invoke = options.rawInvoker ?? (async (args) => {
    const ai = getAiClient();
    if (!ai) {
      throw new Error('AI disabled or API key not configured');
    }
    const interaction = await ai.interactions.create({
      model: env.geminiModel,
      system_instruction: args.systemInstruction,
      input: args.input,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: args.schema,
      },
      store: false,
    });
    return interaction.output_text;
  });

  if (!options.rawInvoker && !isGeminiAvailable()) {
    return { ok: false, error: 'Gemini is disabled or not configured', attempts: 0 };
  }

  if (!options.rawInvoker && !options.bypassQuotaCooldown && isGeminiQuotaCoolingDown()) {
    return {
      ok: false,
      error: 'Gemini quota cooldown active',
      attempts: 0,
      rateLimited: true,
    };
  }

  let lastError = 'Unknown error';
  let lastRateLimited = false;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    try {
      const invokePromise = invoke({
        systemInstruction: options.systemInstruction,
        input: serializedInput,
        schema: options.schema,
      });
      // Catch late SDK rejections after Promise.race timeout (and surface late 429s to circuit breaker).
      invokePromise.catch((lateErr) => {
        if (settled && isRateLimitError(lateErr)) {
          const retryAfterMs = parseRetryAfterMs(lateErr);
          if (!options.rawInvoker && !options.bypassQuotaCooldown) {
            recordGeminiQuotaHit(Date.now(), retryAfterMs);
          }
          options.onLateRateLimit?.(retryAfterMs);
        }
      });
      const text = await Promise.race([
        invokePromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Gemini request timeout')), timeoutMs);
        }),
      ]);
      settled = true;

      if (typeof text !== 'string' || !text.trim()) {
        lastError = 'Gemini returned empty output';
        continue;
      }

      const parsedJson = JSON.parse(text.trim()) as unknown;
      const validated = options.validate(parsedJson);
      if (validated === null) {
        lastError = 'Gemini output failed validation';
        continue;
      }

      if (!options.rawInvoker) {
        clearGeminiQuotaCooldown();
      }
      return { ok: true, data: validated, attempts: attempt };
    } catch (err) {
      settled = true;
      lastRateLimited = isRateLimitError(err);
      lastError = sanitizeErrorLabel(err);
      // Never retry on 429/quota errors — immediately surface so callers can open circuit breakers.
      if (lastRateLimited) {
        const retryAfterMs = parseRetryAfterMs(err);
        if (!options.rawInvoker && !options.bypassQuotaCooldown) {
          recordGeminiQuotaHit(Date.now(), retryAfterMs);
        }
        return { ok: false, error: lastError, attempts: attempt, rateLimited: true, retryAfterMs };
      }
      if (attempt <= maxRetries) {
        const delayMs = 200 * 2 ** (attempt - 1);
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return { ok: false, error: lastError, attempts: maxRetries + 1, rateLimited: lastRateLimited };
}

export interface GeminiJsonOptions<T> extends GeminiJsonCallOptions {
  validate: (raw: unknown) => T | null;
}

/**
 * Simple bounded per-key sliding-window rate limiter for AI routes (prevents quota abuse).
 */
export function createSlidingRateLimiter(max: number, windowMs: number, maxKeys = 2000) {
  const buckets = new Map<string, number[]>();
  return {
    check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
      const cutoff = now - windowMs;
      if (buckets.size >= maxKeys) {
        for (const [k, stamps] of buckets) {
          const kept = stamps.filter((ts) => ts > cutoff);
          if (kept.length === 0) buckets.delete(k);
          else buckets.set(k, kept);
        }
      }
      const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
      if (recent.length >= max) {
        const oldest = recent[0];
        buckets.set(key, recent);
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
        };
      }
      recent.push(now);
      buckets.set(key, recent);
      return { allowed: true, retryAfterSec: 0 };
    },
    reset() {
      buckets.clear();
    },
  };
}
