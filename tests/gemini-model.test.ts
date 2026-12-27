import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { BallDoc } from '../shared/cricket.ts';
import {
  buildCommentaryCacheKey,
  generateCommentaryForBall,
  resetCommentaryStateForTests,
} from '../server/commentary.ts';
import { DEFAULT_GEMINI_MODEL, env, resolveGeminiApiKey, resolveGeminiModel } from '../server/env.ts';
import { callGeminiJson } from '../server/gemini.ts';

const ENV_MODULE_PATH = path.resolve(process.cwd(), 'server/env.ts');

function sampleBall(seq: number): BallDoc {
  return {
    matchId: 'demo',
    runId: 'run-model-test',
    seq,
    innings: 1,
    over: 1,
    ball: seq,
    legal: true,
    striker: 'R. Sharma',
    nonStriker: 'S. Gill',
    bowler: 'P. Cummins',
    batRuns: 4,
    extraType: 'none',
    extraRuns: 0,
    totalRuns: 4,
    wicket: null,
    createdAt: new Date().toISOString(),
  };
}

function readEnvModel(rawModel?: string): string {
  const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  if (rawModel !== undefined) childEnv.GEMINI_MODEL = rawModel;
  const res = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { env } from ${JSON.stringify(ENV_MODULE_PATH)}; console.log(env.geminiModel);`,
    ],
    { env: childEnv, encoding: 'utf8', timeout: 10_000 },
  );
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
  return lines[lines.length - 1];
}

test('DEFAULT_GEMINI_MODEL and resolveGeminiModel default safely and allow override', () => {
  assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(resolveGeminiModel(undefined), 'gemini-3.5-flash-lite');
  assert.equal(resolveGeminiModel(''), 'gemini-3.5-flash-lite');
  assert.equal(resolveGeminiModel('   '), 'gemini-3.5-flash-lite');
  assert.equal(resolveGeminiModel('  gemini-3.5-flash-lite  '), 'gemini-3.5-flash-lite');
  assert.equal(resolveGeminiModel('gemini-helium'), 'gemini-helium');

  assert.equal(readEnvModel(undefined), 'gemini-3.5-flash-lite');
  assert.equal(readEnvModel('   '), 'gemini-3.5-flash-lite');
  assert.equal(readEnvModel('  gemini-3.5-flash-lite '), 'gemini-3.5-flash-lite');
  assert.equal(readEnvModel('gemini-helium'), 'gemini-helium');
});

test('server/gemini.ts and server/chat.ts both use centralized env.geminiModel with Interactions API options', () => {
  const geminiSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/gemini.ts'), 'utf8');
  const chatSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/chat.ts'), 'utf8');

  assert.equal(geminiSrc.includes('gemini-helium'), false, 'server/gemini.ts must not hardcode gemini-helium');
  assert.equal(chatSrc.includes('gemini-helium'), false, 'server/chat.ts must not hardcode gemini-helium');
  assert.match(geminiSrc, /model:\s*env\.geminiModel/);
  assert.match(chatSrc, /model:\s*env\.geminiModel/);
  assert.match(geminiSrc, /thinking_level:\s*'minimal'/);
  assert.match(chatSrc, /thinking_level:\s*'minimal'/);
  assert.match(geminiSrc, /mime_type:\s*'application\/json'/);
  assert.match(chatSrc, /mime_type:\s*'application\/json'/);
  assert.match(geminiSrc, /store:\s*false/);
  assert.match(chatSrc, /store:\s*false/);
  assert.equal(env.geminiModel, DEFAULT_GEMINI_MODEL);
});

test('commentary cache keys are model-versioned so legacy gemini-helium lines are never cross-served', async () => {
  resetCommentaryStateForTests();
  const ball = sampleBall(1);
  const newKey = buildCommentaryCacheKey(ball, 'gemini-3.5-flash-lite');
  const oldKey = buildCommentaryCacheKey(ball, 'gemini-helium');
  const legacyUnprefixed = 'R. Sharma|S. Gill|P. Cummins|4|none|0|none';

  assert.ok(newKey.startsWith('gemini-3.5-flash-lite|'));
  assert.ok(oldKey.startsWith('gemini-helium|'));
  assert.notEqual(newKey, oldKey);
  assert.notEqual(newKey, legacyUnprefixed);

  const dbCache = new Map<string, string>([
    [oldKey, 'Old gemini-helium cached commentary line for this ball.'],
    [legacyUnprefixed, 'Legacy unprefixed cached commentary line for this ball.'],
  ]);

  let calls = 0;
  const generated = await generateCommentaryForBall(ball, {
    model: 'gemini-3.5-flash-lite',
    lookupDbCache: async (key) => dbCache.get(key) ?? null,
    rawInvoker: async () => {
      calls += 1;
      return JSON.stringify({ line: 'Fresh flash-lite boundary line punched through extra cover.' });
    },
  });
  assert.equal(generated.source, 'ai_generated');
  assert.equal(generated.cacheKey, newKey);
  assert.equal(calls, 1, 'Must bypass legacy/old-model cache entries and call active model');

  const cached = await generateCommentaryForBall(ball, {
    model: 'gemini-3.5-flash-lite',
    lookupDbCache: async (key) => dbCache.get(key) ?? null,
    rawInvoker: async () => {
      calls += 1;
      return JSON.stringify({ line: 'Should not be called on same-model cache hit.' });
    },
  });
  assert.equal(cached.source, 'ai_cached');
  assert.equal(cached.text, 'Fresh flash-lite boundary line punched through extra cover.');
  assert.equal(calls, 1);
});

test('callGeminiJson safely rejects malformed JSON or schema-invalid output without throwing', async () => {
  const badJson = await callGeminiJson<string>({
    systemInstruction: 'Return JSON only.',
    inputObj: { test: true },
    schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
    maxRetries: 0,
    rawInvoker: async () => 'not valid json',
    validate: (raw) => (raw && typeof raw === 'object' && typeof (raw as { line?: unknown }).line === 'string'
      ? (raw as { line: string }).line
      : null),
  });
  assert.equal(badJson.ok, false);
  assert.equal(badJson.attempts, 1);

  const badSchema = await callGeminiJson<string>({
    systemInstruction: 'Return JSON only.',
    inputObj: { test: true },
    schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
    maxRetries: 0,
    rawInvoker: async () => JSON.stringify({ wrongField: 123 }),
    validate: (raw) => (raw && typeof raw === 'object' && typeof (raw as { line?: unknown }).line === 'string'
      ? (raw as { line: string }).line
      : null),
  });
  assert.equal(badSchema.ok, false);
  assert.equal(badSchema.error, 'Gemini output failed validation');
});

test('resolveGeminiApiKey prefers TEST_GEMINI_API_KEY in preview/dev, falls back to GEMINI_API_KEY, and isolates production', () => {
  const testRes = resolveGeminiApiKey('  fake-test-key  ', 'fake-default-key', 'development');
  assert.deepEqual(testRes, { geminiApiKey: 'fake-test-key', geminiKeySource: 'TEST_GEMINI_API_KEY' });

  const fallbackMissing = resolveGeminiApiKey(undefined, '  fake-default-key ', 'development');
  assert.deepEqual(fallbackMissing, { geminiApiKey: 'fake-default-key', geminiKeySource: 'GEMINI_API_KEY' });

  const fallbackBlank = resolveGeminiApiKey('   ', 'fake-default-key', 'test');
  assert.deepEqual(fallbackBlank, { geminiApiKey: 'fake-default-key', geminiKeySource: 'GEMINI_API_KEY' });

  const prodGuard = resolveGeminiApiKey('fake-test-key', 'fake-default-key', 'production');
  assert.deepEqual(prodGuard, { geminiApiKey: 'fake-default-key', geminiKeySource: 'GEMINI_API_KEY' });

  const noneConfigured = resolveGeminiApiKey('', '  ', 'development');
  assert.deepEqual(noneConfigured, { geminiApiKey: '', geminiKeySource: 'none' });

  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'development',
    TEST_GEMINI_API_KEY: 'sub-test-key-never-logged',
    GEMINI_API_KEY: 'sub-default-key-never-logged',
  };
  const subRes = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { env } from ${JSON.stringify(ENV_MODULE_PATH)}; console.log(JSON.stringify({ source: env.geminiKeySource, matchesTest: env.geminiApiKey === 'sub-test-key-never-logged', model: env.geminiModel }));`,
    ],
    { env: childEnv, encoding: 'utf8', timeout: 10_000 },
  );
  assert.equal(subRes.status, 0, subRes.stderr);
  assert.equal((subRes.stdout + subRes.stderr).includes('sub-test-key-never-logged'), false);
  assert.equal((subRes.stdout + subRes.stderr).includes('sub-default-key-never-logged'), false);
  const lines = subRes.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.deepEqual(JSON.parse(lines[lines.length - 1]), {
    source: 'TEST_GEMINI_API_KEY',
    matchesTest: true,
    model: 'gemini-3.5-flash-lite',
  });
});
