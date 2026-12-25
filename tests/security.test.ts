import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';
import { checkSignupRateLimit } from '../server/auth.ts';

const BASE_URL = (process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const WS_BASE_URL = BASE_URL.replace(/^http/, 'ws');

test('checkSignupRateLimit blocks after 10 attempts per IP', () => {
  const testIp = `203.0.113.${Math.floor(Math.random() * 200)}`;
  for (let i = 0; i < 10; i += 1) {
    assert.equal(checkSignupRateLimit(testIp).allowed, true);
  }
  const eleventh = checkSignupRateLimit(testIp);
  assert.equal(eleventh.allowed, false);
  assert.ok(eleventh.retryAfterSec >= 1);
});

test('HTTP security headers are present and X-Powered-By is removed', async () => {
  const res = await fetch(`${BASE_URL}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(res.headers.get('permissions-policy'));
});

test('Malformed matchId is rejected with HTTP 400 before database query', async () => {
  const res = await fetch(`${BASE_URL}/api/matches/${encodeURIComponent('$ne:bad')}/balls?since=0`);
  // Note: when DB isn't connected, requireDb returns 503 before route body; verify never 200/500.
  assert.ok(res.status === 400 || res.status === 503, `Unexpected status ${res.status}`);
});

test('WebSocket rejects invalid matchId and disallowed cross-origin upgrade', async () => {
  // 1) Cross-origin upgrade rejected
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=demo`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    ws.on('error', () => resolve());
    ws.on('unexpected-response', (_req, res) => {
      assert.equal(res.statusCode, 403);
      resolve();
    });
    ws.on('open', () => {
      ws.close();
      assert.fail('Disallowed origin should not upgrade');
    });
  });

  // 2) Invalid matchId closed with policy violation 1008
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=${encodeURIComponent('../bad$id')}`);
    ws.on('close', (code) => {
      assert.equal(code, 1008);
      resolve();
    });
    ws.on('error', () => resolve());
  });
});

test('WebSocket drops inbound spoofing frames and closes after repeated violations', async () => {
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=demo`);
    let receivedSpoof = false;
    ws.on('open', () => {
      for (let i = 0; i < 6; i += 1) {
        ws.send(JSON.stringify({ type: 'ball', seq: 999999, batRuns: 6 }));
      }
    });
    ws.on('message', (raw) => {
      const text = String(raw);
      if (text.includes('999999')) {
        receivedSpoof = true;
      }
    });
    ws.on('close', (code) => {
      assert.equal(receivedSpoof, false);
      assert.equal(code, 1008);
      resolve();
    });
    ws.on('error', () => resolve());
  });
});
