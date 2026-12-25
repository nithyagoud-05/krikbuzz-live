import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';

const BASE_URL = (process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const WS_BASE_URL = BASE_URL.replace(/^http/, 'ws');
const CLIENT_COUNT = Number(process.env.LOAD_TEST_CLIENTS ?? 50);
const DURATION_MS = Number(process.env.LOAD_TEST_DURATION_MS ?? 12_000);
const RECONNECT_SAMPLE = Math.min(10, CLIENT_COUNT);

interface ClientMetrics {
  id: number;
  ws: WebSocket | null;
  receivedSeqs: number[];
  seen: Set<number>;
  duplicates: number;
  reconnected: boolean;
  disconnectedOnce: boolean;
  lastSeq: number;
  errors: number;
  closed: boolean;
}

function connectClient(
  entry: ClientMetrics,
  since: number,
  latencies: number[],
): void {
  const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=demo&since=${since}`);
  entry.ws = ws;

  ws.on('message', (raw) => {
    let msg: { type?: string; seq?: number; serverTs?: number };
    try {
      msg = JSON.parse(String(raw)) as { type?: string; seq?: number; serverTs?: number };
    } catch {
      entry.errors += 1;
      return;
    }

    if (msg.type === 'ball' && typeof msg.seq === 'number') {
      if (typeof msg.serverTs === 'number') {
        latencies.push(Math.max(0, Date.now() - msg.serverTs));
      }
      if (entry.seen.has(msg.seq)) {
        entry.duplicates += 1;
      } else {
        entry.seen.add(msg.seq);
        entry.receivedSeqs.push(msg.seq);
        if (msg.seq > entry.lastSeq) entry.lastSeq = msg.seq;
      }
    }
  });

  ws.on('error', () => {
    entry.errors += 1;
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

test(`50-client WebSocket load & reconnect recovery (requires MongoDB)`, async (t) => {
  const sysRes = await fetch(`${BASE_URL}/api/system/status`);
  const sys = (await sysRes.json()) as { db?: string; replicaSetReady?: boolean };
  if (sys.db !== 'connected') {
    t.skip(
      `MongoDB not connected (state=${String(sys.db)}); configure MONGODB_URI to run 50-client WS load test.`,
    );
    return;
  }

  const startRes = await fetch(`${BASE_URL}/api/matches/demo/balls?since=0`);
  assert.equal(startRes.status, 200);
  const startBody = (await startRes.json()) as { lastSeq?: number; runId?: string };
  const initialSeq = Number(startBody.lastSeq ?? 0);

  const latencies: number[] = [];
  const clients: ClientMetrics[] = Array.from({ length: CLIENT_COUNT }, (_, id) => ({
    id,
    ws: null,
    receivedSeqs: [],
    seen: new Set<number>(),
    duplicates: 0,
    reconnected: false,
    disconnectedOnce: false,
    lastSeq: initialSeq,
    errors: 0,
    closed: false,
  }));

  for (const c of clients) {
    connectClient(c, initialSeq, latencies);
  }

  // Mid-run forced disconnect + reconnect replay for a sample of clients
  const reconnectTimer = setTimeout(() => {
    for (let i = 0; i < RECONNECT_SAMPLE; i += 1) {
      const c = clients[i];
      c.disconnectedOnce = true;
      c.ws?.terminate();
      setTimeout(() => {
        if (!c.closed) {
          c.reconnected = true;
          connectClient(c, c.lastSeq, latencies);
        }
      }, 300);
    }
  }, Math.floor(DURATION_MS * 0.45));

  await new Promise<void>((resolve) => setTimeout(resolve, DURATION_MS));
  clearTimeout(reconnectTimer);

  const endRes = await fetch(`${BASE_URL}/api/matches/demo/balls?since=${initialSeq}`);
  assert.equal(endRes.status, 200);
  const endBody = (await endRes.json()) as {
    balls?: Array<{ seq: number }>;
    lastSeq?: number;
  };
  const expectedSeqs = (endBody.balls ?? [])
    .map((b) => b.seq)
    .filter((s) => s > initialSeq)
    .sort((a, b) => a - b);

  // Wait briefly for in-flight WebSocket delivery/hydration of snapshotted balls before closing
  await new Promise<void>((resolve) => setTimeout(resolve, 600));

  for (const c of clients) {
    c.closed = true;
    c.ws?.close();
  }

  // Allow brief grace if final ball arrived right at shutdown
  const expectedSet = new Set(expectedSeqs);
  let totalDuplicates = 0;
  let totalMissed = 0;
  let totalErrors = 0;
  let reconnectRecovered = 0;

  for (const c of clients) {
    totalDuplicates += c.duplicates;
    totalErrors += c.errors;
    for (let i = 1; i < c.receivedSeqs.length; i += 1) {
      assert.ok(
        c.receivedSeqs[i] > c.receivedSeqs[i - 1],
        `Client ${c.id} out-of-order seq: ${c.receivedSeqs[i - 1]} -> ${c.receivedSeqs[i]}`,
      );
    }
    let clientMissed = 0;
    for (const seq of expectedSet) {
      if (!c.seen.has(seq)) clientMissed += 1;
    }
    totalMissed += clientMissed;
    if (c.reconnected && clientMissed === 0) reconnectRecovered += 1;
  }

  latencies.sort((a, b) => a - b);
  const metrics = {
    clients: CLIENT_COUNT,
    durationMs: DURATION_MS,
    expectedBalls: expectedSeqs.length,
    deliveries: latencies.length,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: latencies.length > 0 ? latencies[latencies.length - 1] : 0,
    },
    totalMissed,
    totalDuplicates,
    totalErrors,
    reconnectedSample: RECONNECT_SAMPLE,
    reconnectRecovered,
  };
  console.log(`[ws-load] ${JSON.stringify(metrics)}`);

  assert.equal(totalDuplicates, 0, `Expected 0 duplicate deliveries, got ${totalDuplicates}`);
  assert.equal(totalErrors, 0, `Expected 0 socket/parse errors, got ${totalErrors}`);
  assert.equal(totalMissed, 0, `Expected 0 missed events across ${CLIENT_COUNT} clients, got ${totalMissed}`);
});
