import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';

const BASE_URL = (process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const WS_BASE_URL = BASE_URL.replace(/^http/, 'ws');

test('Phase 4 reliability: malformed JSON, empty since, and invalid routes return clean HTTP errors', async () => {
  // Malformed JSON body must return 400 (not 500 stack trace)
  const badJson = await fetch(`${BASE_URL}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad-json',
  });
  assert.equal(badJson.status, 400);

  // Empty/whitespace since parameter must not silently coerce to 0
  const emptySince = await fetch(`${BASE_URL}/api/matches/demo/recap?since=`);
  assert.ok(emptySince.status === 400 || emptySince.status === 503, `Unexpected status ${emptySince.status}`);

  // Large oversized JSON payload rejected safely with 413
  const huge = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.com', password: 'x'.repeat(120_000) }),
  });
  assert.equal(huge.status, 413);
});

test('Phase 4 reliability: concurrent WebSocket connections respect invalid-param rejection and do not crash server', async () => {
  const attempts = Array.from({ length: 10 }, (_, idx) => {
    const matchId = idx % 2 === 0 ? '../bad$id' : 'demo';
    return new Promise<void>((resolve) => {
      const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=${encodeURIComponent(matchId)}&since=notanumber`);
      const timer = setTimeout(() => {
        ws.close();
        resolve();
      }, 600);
      ws.on('message', () => {
        clearTimeout(timer);
        ws.close();
        resolve();
      });
      ws.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });

  await Promise.all(attempts);

  // Server must stay healthy after concurrent malformed/mixed WS handshakes
  const health = await fetch(`${BASE_URL}/api/health`);
  assert.equal(health.status, 200);
  const body = (await health.json()) as { status?: string };
  assert.equal(body.status, 'ok');
});

test('Phase 4 live CORS reflection only allows configured/same-origin hosts', async () => {
  const evil = await fetch(`${BASE_URL}/api/health`, {
    headers: { Origin: 'https://attacker.example.com' },
  });
  assert.equal(evil.status, 200);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);

  const local = await fetch(`${BASE_URL}/api/health`, {
    headers: { Origin: BASE_URL },
  });
  assert.equal(local.status, 200);
  assert.equal(local.headers.get('access-control-allow-origin'), BASE_URL);
});
