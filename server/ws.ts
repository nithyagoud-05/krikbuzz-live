import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { BallDoc, WsServerMessage } from '../shared/cricket.ts';
import { getCollections, isDbReady } from './db.ts';
import { onCommentaryPublished } from './commentary.ts';
import { createBoundedSeenSet, getWsEventDedupKey } from './cross-process-sync.ts';
import { getEarliestRetainedSeq, onBallPublished, onOverScored } from './engine.ts';

const MAX_BUFFERED_BYTES = 512 * 1024;
const MAX_REPLAY_BUFFER = 500;
const MAX_REPLAY_QUERY = 1000;
const MAX_WS_PAYLOAD_BYTES = 4 * 1024;
const MAX_CONNECTIONS_PER_IP = 100;
const MAX_UNEXPECTED_MESSAGES = 5;
const HEARTBEAT_INTERVAL_MS = 25_000;
const SAFE_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;

export function getWsClientIp(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
): string {
  // Match Express "trust proxy: 1": read the right-most proxy hop, never the spoofable left-most entry.
  const raw = Array.isArray(forwardedFor) ? forwardedFor[forwardedFor.length - 1] : forwardedFor;
  if (typeof raw === 'string' && raw.trim()) {
    const hops = raw.split(',').map((h) => h.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return remoteAddress ?? 'unknown';
}

interface ClientState {
  ws: WebSocket;
  matchId: string;
  ip: string;
  mode: 'replaying' | 'live';
  buffer: WsServerMessage[];
  bufferOverflowed: boolean;
  lastSentSeq: number;
  alive: boolean;
  unexpectedMessages: number;
}

const rooms = new Map<string, Set<ClientState>>();
const connectionsByIp = new Map<string, number>();
const seenEventsByType: Record<
  'ball' | 'over_scored' | 'chat_deleted' | 'commentary' | 'chat',
  ReturnType<typeof createBoundedSeenSet>
> = {
  ball: createBoundedSeenSet(2000),
  over_scored: createBoundedSeenSet(500),
  chat_deleted: createBoundedSeenSet(1000),
  commentary: createBoundedSeenSet(2000),
  chat: createBoundedSeenSet(2000),
};
let wss: WebSocketServer | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let unsubscribeEngine: (() => void) | null = null;
let unsubscribeOverScored: (() => void) | null = null;
let unsubscribeCommentary: (() => void) | null = null;
let onLocalBallHook: ((matchId: string, seq: number) => void) | null = null;

function clearAllSeenEvents(): void {
  for (const set of Object.values(seenEventsByType)) {
    set.clear();
  }
}

export function setLocalBallWatermarkHook(hook: ((matchId: string, seq: number) => void) | null): void {
  onLocalBallHook = hook;
}

export function resetWsDedupeForTests(): void {
  clearAllSeenEvents();
}

function addClientToRoom(client: ClientState): void {
  let room = rooms.get(client.matchId);
  if (!room) {
    room = new Set<ClientState>();
    rooms.set(client.matchId, room);
  }
  room.add(client);
}

function removeClientFromRoom(client: ClientState): void {
  const room = rooms.get(client.matchId);
  if (!room) return;
  if (!room.delete(client)) return;
  if (room.size === 0) {
    rooms.delete(client.matchId);
  }
  const currentIpCount = connectionsByIp.get(client.ip) ?? 0;
  if (currentIpCount <= 1) {
    connectionsByIp.delete(client.ip);
  } else {
    connectionsByIp.set(client.ip, currentIpCount - 1);
  }
}

function safeSend(client: ClientState, msg: WsServerMessage): boolean {
  if (client.ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    // Slow client guard: drop socket before memory grows unbounded.
    client.ws.terminate();
    removeClientFromRoom(client);
    return false;
  }
  try {
    client.ws.send(JSON.stringify(msg));
    return true;
  } catch {
    client.ws.terminate();
    removeClientFromRoom(client);
    return false;
  }
}

function toBallMessage(ball: BallDoc): WsServerMessage {
  return {
    type: 'ball',
    matchId: ball.matchId,
    runId: ball.runId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    legal: ball.legal,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    batRuns: ball.batRuns,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    createdAt: ball.createdAt,
    serverTs: Date.now(),
  };
}

export function broadcastToMatch(matchId: string, msg: WsServerMessage): void {
  const dedupKey = getWsEventDedupKey(msg);
  if (dedupKey) {
    const classSet = seenEventsByType[msg.type as keyof typeof seenEventsByType];
    if (classSet && !classSet.markIfNew(dedupKey)) {
      return;
    }
  }
  if (msg.type === 'ball' && onLocalBallHook) {
    onLocalBallHook(matchId, msg.seq);
  }
  const room = rooms.get(matchId);
  if (!room) return;

  for (const client of room) {
    if (client.mode === 'replaying') {
      if (client.buffer.length >= MAX_REPLAY_BUFFER) {
        client.buffer.shift();
        client.bufferOverflowed = true;
      }
      client.buffer.push(msg);
      continue;
    }
    if (msg.type === 'ball') {
      if (msg.seq <= client.lastSentSeq) {
        continue;
      }
      if (safeSend(client, msg)) {
        client.lastSentSeq = msg.seq;
      }
    } else {
      safeSend(client, msg);
    }
  }
}

export function getConnectedClientCount(matchId?: string): number {
  if (matchId) {
    return rooms.get(matchId)?.size ?? 0;
  }
  let total = 0;
  for (const room of rooms.values()) {
    total += room.size;
  }
  return total;
}

async function handleConnection(ws: WebSocket, reqUrl: string, ip: string): Promise<void> {
  const url = new URL(reqUrl, 'http://localhost');
  const rawMatchId = (url.searchParams.get('matchId') ?? 'demo').trim() || 'demo';
  if (!SAFE_MATCH_ID.test(rawMatchId)) {
    ws.close(1008, 'Invalid matchId');
    return;
  }
  const matchId = rawMatchId;
  const rawSinceStr = (url.searchParams.get('since') ?? '0').trim();
  const parsedSince = /^\d{1,12}$/.test(rawSinceStr) ? Number(rawSinceStr) : 0;
  const since = Number.isSafeInteger(parsedSince) && parsedSince >= 0 ? parsedSince : 0;

  const ipCount = connectionsByIp.get(ip) ?? 0;
  if (ipCount >= MAX_CONNECTIONS_PER_IP) {
    ws.close(1008, 'Too many concurrent connections');
    return;
  }
  connectionsByIp.set(ip, ipCount + 1);

  // Step 1: Subscribe immediately and buffer any live balls arriving during replay query.
  const client: ClientState = {
    ws,
    matchId,
    ip,
    mode: 'replaying',
    buffer: [],
    bufferOverflowed: false,
    lastSentSeq: since,
    alive: true,
    unexpectedMessages: 0,
  };
  addClientToRoom(client);

  // /ws is read-only broadcast; drop any unexpected client frames to prevent spoofing/relay abuse.
  ws.on('message', () => {
    client.unexpectedMessages += 1;
    if (client.unexpectedMessages >= MAX_UNEXPECTED_MESSAGES) {
      ws.close(1008, 'WebSocket channel is read-only');
    }
  });

  ws.on('pong', () => {
    client.alive = true;
  });

  ws.on('close', () => {
    removeClientFromRoom(client);
  });

  ws.on('error', () => {
    removeClientFromRoom(client);
  });

  if (!isDbReady()) {
    safeSend(client, {
      type: 'error',
      message: 'Database not connected. Configure MONGODB_URI to stream live match deliveries.',
    });
    // Still switch to live so socket handles future errors gracefully without piling buffer.
    client.buffer = [];
    client.mode = 'live';
    return;
  }

  try {
    // Step 2: Read missed deliveries (seq > since) from MongoDB in ascending seq order.
    const { balls, matches } = getCollections();
    const [matchDoc, earliestRetainedSeq, missedBalls] = await Promise.all([
      matches.findOne({ id: matchId }, { projection: { 'simState.runId': 1 } }),
      getEarliestRetainedSeq(matchId),
      balls
        .find({ matchId, seq: { $gt: since } }, { projection: { _id: 0 } })
        .sort({ seq: 1 })
        .limit(MAX_REPLAY_QUERY)
        .toArray(),
    ]);

    if (ws.readyState !== WebSocket.OPEN) {
      removeClientFromRoom(client);
      return;
    }

    safeSend(client, {
      type: 'connected',
      matchId,
      since,
      runId: matchDoc?.simState.runId ?? null,
      earliestRetainedSeq,
    });

    if (since > 0 && earliestRetainedSeq !== null && since < earliestRetainedSeq - 1) {
      safeSend(client, {
        type: 'gap_warning',
        matchId,
        since,
        earliestRetainedSeq,
        message: 'Full recovery is unavailable because deliveries older than the retention window were pruned.',
      });
    } else if (missedBalls.length >= MAX_REPLAY_QUERY) {
      safeSend(client, {
        type: 'gap_warning',
        matchId,
        since,
        earliestRetainedSeq: missedBalls[0]?.seq ?? since,
        message: `Replay was capped at ${MAX_REPLAY_QUERY} deliveries; reconnect with the latest seq or refresh scorecard.`,
      });
    }

    // Step 3: Replay historical balls in strict ascending order.
    let replayedCount = 0;
    for (const ball of missedBalls) {
      if (ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        return;
      }
      if (ball.seq > client.lastSentSeq) {
        if (safeSend(client, toBallMessage(ball))) {
          client.lastSentSeq = ball.seq;
          replayedCount += 1;
        }
      }
    }

    // Step 4 & 5: Drain buffer completely and flip to live synchronously (zero await inside!).
    while (client.buffer.length > 0) {
      const queued = client.buffer.shift();
      if (!queued) continue;
      if (queued.type === 'ball') {
        if (queued.seq <= client.lastSentSeq) {
          continue;
        }
        if (safeSend(client, queued)) {
          client.lastSentSeq = queued.seq;
          replayedCount += 1;
        }
      } else {
        safeSend(client, queued);
      }
    }
    if (client.bufferOverflowed) {
      safeSend(client, {
        type: 'gap_warning',
        matchId,
        since: client.lastSentSeq,
        earliestRetainedSeq: earliestRetainedSeq ?? client.lastSentSeq,
        message: 'Live burst exceeded replay buffer; refetching missed deliveries via REST is recommended.',
      });
    }
    client.bufferOverflowed = false;
    client.mode = 'live';

    safeSend(client, {
      type: 'sync_complete',
      matchId,
      replayedCount,
      lastSeq: replayedCount > 0 || since > 0 ? client.lastSentSeq : null,
    });
  } catch (err) {
    console.error('[ws] Reconnect replay failed:', err);
    safeSend(client, {
      type: 'error',
      message: 'Failed to replay missed balls from the database.',
    });
    client.buffer = [];
    client.mode = 'live';
  }
}

export function attachWebSocketGateway(
  server: HttpServer,
  isAllowedOrigin?: (origin: string | undefined, host: string | undefined) => boolean,
): WebSocketServer {
  wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    verifyClient: (info, cb) => {
      if (!isAllowedOrigin) {
        cb(true);
        return;
      }
      const fwdHost = info.req.headers['x-forwarded-host'];
      const host = typeof fwdHost === 'string' ? fwdHost : info.req.headers.host;
      if (!isAllowedOrigin(info.req.headers.origin, host)) {
        cb(false, 403, 'Forbidden origin');
        return;
      }
      cb(true);
    },
  });

  wss.on('connection', (ws, req) => {
    const ip = getWsClientIp(req.socket.remoteAddress, req.headers['x-forwarded-for']);
    void handleConnection(ws, req.url ?? '/ws', ip);
  });

  unsubscribeEngine = onBallPublished((ball) => {
    broadcastToMatch(ball.matchId, toBallMessage(ball));
  });

  unsubscribeOverScored = onOverScored((matchId, result) => {
    broadcastToMatch(matchId, {
      type: 'over_scored',
      matchId,
      runId: result.runId,
      innings: result.innings,
      over: result.over,
      runs: result.runs,
      bucket: result.bucket,
      scoredPredictions: result.scoredPredictions,
    });
  });

  unsubscribeCommentary = onCommentaryPublished((item) => {
    broadcastToMatch(item.matchId, {
      type: 'commentary',
      matchId: item.matchId,
      runId: item.runId,
      seq: item.seq,
      text: item.text,
      source: item.source,
      createdAt: item.createdAt,
    });
  });

  heartbeatTimer = setInterval(() => {
    for (const room of rooms.values()) {
      for (const client of room) {
        if (!client.alive) {
          client.ws.terminate();
          removeClientFromRoom(client);
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          client.ws.terminate();
          removeClientFromRoom(client);
        }
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  return wss;
}

export async function closeWebSocketGateway(): Promise<void> {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (unsubscribeEngine) {
    unsubscribeEngine();
    unsubscribeEngine = null;
  }
  if (unsubscribeOverScored) {
    unsubscribeOverScored();
    unsubscribeOverScored = null;
  }
  if (unsubscribeCommentary) {
    unsubscribeCommentary();
    unsubscribeCommentary = null;
  }
  if (wss) {
    for (const client of wss.clients) {
      client.close(1001, 'Server shutting down');
    }
    await new Promise<void>((resolve) => {
      wss?.close(() => resolve());
    });
    wss = null;
  }
  rooms.clear();
  clearAllSeenEvents();
  onLocalBallHook = null;
}
