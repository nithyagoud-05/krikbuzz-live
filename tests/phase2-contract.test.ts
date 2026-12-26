import assert from 'node:assert/strict';
import { test } from 'node:test';

const BASE_URL = (process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');

async function requestJson(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${BASE_URL}${path}`, init);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

test('Predictions and chat require Bearer authentication', async () => {
  const pred = await requestJson('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ innings: 2, over: 5, bucket: '6-10' }),
  });
  assert.equal(pred.status, 401);

  const chat = await requestJson('/api/matches/demo/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'hello match!' }),
  });
  assert.equal(chat.status, 401);
});

function isLocalBaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

test('Double predictions, late lock, chat 6th-message 429, abusive 422, and leaderboard (requires MongoDB)', async (t) => {
  if (!isLocalBaseUrl(BASE_URL) && process.env.ALLOW_CONTRACT_WRITES !== 'true') {
    t.skip(`Refusing to create synthetic test accounts/predictions on non-local target (${BASE_URL}). Set ALLOW_CONTRACT_WRITES=true to override.`);
    return;
  }

  const sys = await requestJson('/api/system/status');
  if (sys.body.db !== 'connected') {
    t.skip(`MongoDB not connected (state=${String(sys.body.db)}); configure MONGODB_URI to run Phase 2 DB contract tests.`);
    return;
  }

  // Create isolated fan account
  const email = `p2-fan-${Date.now()}@example.com`;
  const signup = await requestJson('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'TestPassword123!', name: 'P2 Tester' }),
  });
  assert.equal(signup.status, 201);
  const token = String(signup.body.token);
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  // Pick the authoritative next permitted upcoming over from the active run.
  let targetOver: { innings: number; over: number; runId: string } | null = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const oversRes = await requestJson('/api/matches/demo/overs');
    assert.equal(oversRes.status, 200);
    const next = oversRes.body.nextPermittedOver as { innings: number; over: number } | null | undefined;
    const runId = typeof oversRes.body.runId === 'string' ? oversRes.body.runId : '';
    if (next && runId) {
      targetOver = { innings: next.innings, over: next.over, runId };
      break;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  assert.ok(targetOver, 'Expected an open nextPermittedOver in the active demo match run');

  const payload = JSON.stringify({
    runId: targetOver.runId,
    innings: targetOver.innings,
    over: targetOver.over,
    bucket: '6-10',
  });
  const [r1, r2] = await Promise.all([
    requestJson('/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: payload }),
    requestJson('/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: payload }),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409], `Expected one 201 and one 409, got ${statuses.join(', ')}`);

  // Stale runId must be rejected with 409
  const stale = await requestJson('/api/matches/demo/predictions', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ runId: 'stale-run-id-000', innings: targetOver.innings, over: targetOver.over, bucket: '0-5' }),
  });
  assert.equal(stale.status, 409);

  // Late submission on locked/started over (Innings 1, Over 1 if balls already exist)
  const ballsRes = await requestJson('/api/matches/demo/balls?since=0');
  const balls = (ballsRes.body.balls as unknown[]) ?? [];
  if (balls.length > 0) {
    const late = await requestJson('/api/matches/demo/predictions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(late.status, 409);
  }

  // Leaderboard shape check
  const lb = await requestJson('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.equal(Array.isArray(lb.body.leaderboard), true);

  // Abusive chat returns 422
  const abusive = await requestJson('/api/matches/demo/chat', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ text: 'you are an asshole' }),
  });
  assert.equal(abusive.status, 422);

  // Safe chat: expect 201 when moderation is available, or fail-closed 503 (held: true) when moderation quota/service is unavailable.
  const validCheer = await requestJson('/api/matches/demo/chat', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ text: 'What a cracking cover drive! Let us go!' }),
  });
  if (validCheer.status === 201) {
    console.log('[phase2-contract] Safe chat accepted (201) with live moderation available.');
  } else if (validCheer.status === 503) {
    assert.equal(validCheer.body.held, true, 'Expected held: true when moderation fails closed with 503');
    console.log('[phase2-contract] Safe chat safely held (503) — moderation unavailable/quota exhausted (fail-closed verified).');
  } else {
    assert.fail(`Expected 201 (moderation available) or 503 (fail-closed), got ${validCheer.status}: ${JSON.stringify(validCheer.body)}`);
  }

  // Burst 6 messages inside the 10s window — rate limit must return HTTP 429 regardless of moderation availability.
  const burst = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      requestJson('/api/matches/demo/chat', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: `Great match cheer #${i + 1}!` }),
      }),
    ),
  );
  const chatStatuses = burst.map((r) => r.status);
  assert.ok(chatStatuses.includes(429), `Expected HTTP 429 inside 10s burst window, got: ${chatStatuses.join(', ')}`);
  for (const r of burst) {
    if (validCheer.status === 503) {
      assert.ok(r.status === 503 || r.status === 429, `Must stay fail-closed (503/429) when moderation is unavailable, got ${r.status}`);
    }
  }
});
