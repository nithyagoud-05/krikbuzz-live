import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import {
  MIN_DEV_JWT_SECRET_LENGTH,
  MIN_PROD_JWT_SECRET_LENGTH,
  resolveJwtSecret,
} from '../server/env.ts';

const ENV_MODULE_PATH = path.resolve(process.cwd(), 'server/env.ts');
const SERVER_ENTRY_PATH = path.resolve(process.cwd(), 'server.ts');

function runEnvImport(extraEnv: Record<string, string | undefined>) {
  const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined) childEnv[k] = v;
  }
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { env } from ${JSON.stringify(ENV_MODULE_PATH)}; console.log(JSON.stringify({ jwtConfigured: env.jwtConfigured, len: env.jwtSecret.length }));`,
    ],
    { env: childEnv, encoding: 'utf8', timeout: 10_000 },
  );
}

function runServerBoot(extraEnv: Record<string, string | undefined>) {
  const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined) childEnv[k] = v;
  }
  return spawnSync(process.execPath, [SERVER_ENTRY_PATH], {
    env: childEnv,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

test('resolveJwtSecret fails fast in production when JWT_SECRET is missing or blank', () => {
  for (const missing of [undefined, '', '   ']) {
    for (const mode of ['production', 'PRODUCTION', ' production ']) {
      assert.throws(
        () => resolveJwtSecret(missing, mode, () => {}),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /JWT_SECRET must be set in production/i);
          assert.match(err.message, new RegExp(String(MIN_PROD_JWT_SECRET_LENGTH)));
          return true;
        },
      );
    }
  }
});

test('resolveJwtSecret fails fast in production when JWT_SECRET is shorter than 32 chars and never exposes it', () => {
  const shortSecrets = [
    'short',
    'a'.repeat(16),
    'z'.repeat(MIN_PROD_JWT_SECRET_LENGTH - 1),
    `  ${'s'.repeat(MIN_PROD_JWT_SECRET_LENGTH - 1)}  `,
  ];
  for (const secret of shortSecrets) {
    assert.throws(
      () => resolveJwtSecret(secret, 'production', () => {}),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /at least 32 characters in production/i);
        assert.equal(err.message.includes(secret.trim()), false, 'Error message must not expose secret value');
        return true;
      },
    );
  }
});

test('resolveJwtSecret accepts valid 32+ char JWT_SECRET in production without warnings', () => {
  const warnings: string[] = [];
  const exact32 = 'p'.repeat(MIN_PROD_JWT_SECRET_LENGTH);
  const res1 = resolveJwtSecret(`  ${exact32}  `, 'production', (m) => warnings.push(m));
  assert.equal(res1.jwtSecret, exact32);
  assert.equal(res1.jwtConfigured, true);
  assert.equal(warnings.length, 0);

  const long64 = '0123456789abcdef'.repeat(4);
  const res2 = resolveJwtSecret(long64, 'production', (m) => warnings.push(m));
  assert.equal(res2.jwtSecret, long64);
  assert.equal(res2.jwtConfigured, true);
  assert.equal(warnings.length, 0);
});

test('resolveJwtSecret preserves safe development and test fallback behavior', () => {
  for (const mode of ['development', 'test']) {
    const warnings: string[] = [];
    const missing = resolveJwtSecret(undefined, mode, (m) => warnings.push(m));
    assert.equal(missing.jwtConfigured, false);
    assert.equal(missing.jwtSecret.length, 64);
    assert.match(missing.jwtSecret, /^[0-9a-f]{64}$/);
    assert.equal(warnings.length, 1);

    const warnings2: string[] = [];
    const undersized = 'tiny-secret-val';
    const shortRes = resolveJwtSecret(undersized, mode, (m) => warnings2.push(m));
    assert.equal(shortRes.jwtConfigured, false);
    assert.equal(shortRes.jwtSecret.length, 64);
    assert.notEqual(shortRes.jwtSecret, undersized);
    assert.equal(warnings2.length, 1);
    assert.equal(warnings2[0].includes(undersized), false, 'Warning must not expose secret value');

    const warnings3: string[] = [];
    const devValid = 'd'.repeat(MIN_DEV_JWT_SECRET_LENGTH);
    const validRes = resolveJwtSecret(devValid, mode, (m) => warnings3.push(m));
    assert.equal(validRes.jwtConfigured, true);
    assert.equal(validRes.jwtSecret, devValid);
    assert.equal(warnings3.length, 0);
  }
});

test('production server startup exits non-zero when JWT_SECRET is missing or undersized and never logs the secret', () => {
  const missingEnv = runEnvImport({ NODE_ENV: 'production' });
  assert.notEqual(missingEnv.status, 0);
  assert.match(missingEnv.stderr, /JWT_SECRET must be set in production/i);

  const undersized = 'do-not-leak-this-short-secret!';
  const shortEnv = runEnvImport({ NODE_ENV: 'production', JWT_SECRET: undersized });
  assert.notEqual(shortEnv.status, 0);
  assert.match(shortEnv.stderr, /at least 32 characters in production/i);
  assert.equal((shortEnv.stdout + shortEnv.stderr).includes(undersized), false);

  const bootMissing = runServerBoot({ NODE_ENV: 'production', PORT: '0' });
  assert.notEqual(bootMissing.status, 0);
  assert.match(bootMissing.stderr, /JWT_SECRET must be set in production/i);
  assert.equal(bootMissing.stdout.includes('listening on'), false);

  const bootShort = runServerBoot({
    NODE_ENV: 'production',
    PORT: '0',
    JWT_SECRET: undersized,
  });
  assert.notEqual(bootShort.status, 0);
  assert.match(bootShort.stderr, /at least 32 characters in production/i);
  assert.equal((bootShort.stdout + bootShort.stderr).includes(undersized), false);
  assert.equal(bootShort.stdout.includes('listening on'), false);
});

test('production env module loads cleanly with valid 32+ char JWT_SECRET without exposing it', () => {
  const validSecret = 'prod-valid-secret-value-at-least-32-chars-ok';
  const res = runEnvImport({ NODE_ENV: 'production', JWT_SECRET: validSecret });
  assert.equal(res.status, 0, res.stderr);
  assert.equal((res.stdout + res.stderr).includes(validSecret), false);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
  const parsed = JSON.parse(lines[lines.length - 1]) as { jwtConfigured: boolean; len: number };
  assert.deepEqual(parsed, { jwtConfigured: true, len: validSecret.length });
});
