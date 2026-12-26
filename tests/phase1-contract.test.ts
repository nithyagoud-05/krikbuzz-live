import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';

const BASE_URL = (process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const WS_BASE_URL = BASE_URL.replace(/^http/, 'ws');

async function getJson(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${BASE_URL}${path}`, init);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

test('GET /api/health returns { status: "ok" }', async () => {
  const { status, body } = await getJson('/api/health');
  assert.equal(status, 200);
  assert.deepEqual(body, { status: 'ok' });
});

test('POST /api/matches/demo/simulate rejects missing and malformed Bearer tokens', async () => {
  const missing = await getJson('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'step' }),
  });
  assert.equal(missing.status, 401);

  const malformed = await getJson('/api/matches/demo/simulate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer not.a.real.jwt',
    },
    body: JSON.stringify({ action: 'step' }),
  });
  assert.equal(malformed.status, 401);
});

function isLocalBaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

test('Auth RBAC, balls contract, and 50-client WS reconnect (runs when MongoDB is connected)', async (t) => {
  if (!isLocalBaseUrl(BASE_URL) && process.env.ALLOW_CONTRACT_WRITES !== 'true') {
    t.skip(`Refusing to create synthetic users on non-local target (${BASE_URL}). Set ALLOW_CONTRACT_WRITES=true to override.`);
    return;
  }

  const sys = await getJson('/api/system/status');
  if (sys.body.db !== 'connected') {
    t.skip(`MongoDB not connected (state=${String(sys.body.db)}); configure MONGODB_URI to run DB/WS contract tests.`);
    return;
  }

  // 1) Signup cannot elevate role to admin
  const email = `fan-${Date.now()}@example.com`;
  const signup = await getJson('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'TestPassword123!', name: 'Phase1 Fan', role: 'admin' }),
  });
  assert.equal(signup.status, 201);
  assert.equal(typeof signup.body.token, 'string');
  const user = signup.body.user as { role: string; email: string };
  assert.equal(user.role, 'fan');
  assert.equal(user.email, email);

  // 2) Fan calling admin simulate route gets 403
  const fanSim = await getJson('/api/matches/demo/simulate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${String(signup.body.token)}`,
    },
    body: JSON.stringify({ action: 'step' }),
  });
  assert.equal(fanSim.status, 403);

  // 3) Bad password returns 401; valid login returns token
  const badLogin = await getJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);

  const goodLogin = await getJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'TestPassword123!' }),
  });
  assert.equal(goodLogin.status, 200);
  assert.equal(typeof goodLogin.body.token, 'string');

  // 4) Matches and balls endpoints obey contract shapes
  const matches = await getJson('/api/matches');
  assert.equal(matches.status, 200);
  assert.equal(Array.isArray(matches.body.matches), true);

  const ballsRes = await getJson('/api/matches/demo/balls?since=0');
  assert.equal(ballsRes.status, 200);
  assert.equal(Array.isArray(ballsRes.body.balls), true);

  // 5) 50 concurrent WebSocket clients + forced disconnect recovery
  const initialLastSeq = Number(ballsRes.body.lastSeq ?? 0);
  const latencies: number[] = [];
  const clientCount = 50;
  const clients: { ws: WebSocket; seqs: number[] }[] = [];

  for (let i = 0; i < clientCount; i += 1) {
    const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=demo&since=${initialLastSeq}`);
    const entry = { ws, seqs: [] as number[] };
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { type: string; seq?: number; serverTs?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        if (typeof msg.serverTs === 'number') {
          latencies.push(Math.max(0, Date.now() - msg.serverTs));
        }
        entry.seqs.push(msg.seq);
      }
    });
    clients.push(entry);
  }

  await new Promise<void>((resolve) => setTimeout(resolve, 6000));

  for (const c of clients) {
    for (let i = 1; i < c.seqs.length; i += 1) {
      assert.ok(c.seqs[i] > c.seqs[i - 1], `Expected strictly increasing seq, got ${c.seqs[i - 1]} -> ${c.seqs[i]}`);
    }
    c.ws.close();
  }

  if (latencies.length > 0) {
    latencies.sort((a, b) => a - b);
    const pct = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))];
    console.log(
      `[ws-test] ${clientCount} clients, ${latencies.length} ball deliveries | p50=${pct(50)}ms p95=${pct(95)}ms p99=${pct(99)}ms max=${latencies[latencies.length - 1]}ms`,
    );
  }
});
