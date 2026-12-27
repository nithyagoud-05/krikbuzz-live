import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { WebSocket } from 'ws';
import { signToken } from '../server/auth.ts';
import {
  ChatError,
  deleteChatMessage,
  isValidChatMessageId,
} from '../server/chat.ts';
import type { MinimalChatDeleteCollections } from '../server/chat.ts';
import { createApiRouter } from '../server/routes.ts';
import {
  attachWebSocketGateway,
  broadcastToMatch,
  closeWebSocketGateway,
} from '../server/ws.ts';

function makeInMemoryChatStore(
  initial: Array<{ id: string; matchId: string; userId: string; text: string }>,
  options?: { failTombstone?: boolean },
) {
  const rows = [...initial];
  const tombstones: Array<{ id: string; matchId: string; deletedAt: string }> = [];
  const deleteCalls: Array<{ id: string; matchId: string }> = [];
  const collections: MinimalChatDeleteCollections = {
    chatMessages: {
      deleteOne: async (filter) => {
        deleteCalls.push({ id: filter.id, matchId: filter.matchId });
        const idx = rows.findIndex((r) => r.id === filter.id && r.matchId === filter.matchId);
        if (idx === -1) {
          return { deletedCount: 0 };
        }
        rows.splice(idx, 1);
        return { deletedCount: 1 };
      },
    },
    chatDeletions: {
      insertOne: async (doc) => {
        if (options?.failTombstone) {
          throw new Error('Tombstone insert failed');
        }
        tombstones.push(doc);
        return { insertedId: doc.id };
      },
    },
  };

  async function runInTransaction<T>(fn: (session: undefined) => Promise<T>): Promise<T> {
    const rowsSnap = [...rows];
    const tombSnap = [...tombstones];
    try {
      return await fn(undefined);
    } catch (err) {
      rows.length = 0;
      rows.push(...rowsSnap);
      tombstones.length = 0;
      tombstones.push(...tombSnap);
      throw err;
    }
  }

  return { rows, tombstones, deleteCalls, collections, runInTransaction };
}

function waitForWsMessage(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);
    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

describe('Admin-only chat message deletion', () => {
  const msgId1 = '11111111-1111-4111-8111-111111111111';
  const msgId2 = '22222222-2222-4222-8222-222222222222';
  const otherMatchMsgId = '33333333-3333-4333-8333-333333333333';

  it('validates chat message IDs strictly as UUIDs', () => {
    assert.equal(isValidChatMessageId(msgId1), true);
    assert.equal(isValidChatMessageId(`  ${msgId2.toUpperCase()}  `), true);
    assert.equal(isValidChatMessageId(''), false);
    assert.equal(isValidChatMessageId('not-a-uuid'), false);
    assert.equal(isValidChatMessageId('../all'), false);
    assert.equal(isValidChatMessageId('{"$ne": ""}'), false);
    assert.equal(isValidChatMessageId(null), false);
  });

  it('deletes only the targeted message in the target match and broadcasts strictly after deletion', async () => {
    const store = makeInMemoryChatStore([
      { id: msgId1, matchId: 'demo', userId: 'fan-1', text: 'Keep this message' },
      { id: msgId2, matchId: 'demo', userId: 'fan-2', text: 'Remove this message' },
      { id: otherMatchMsgId, matchId: 'other', userId: 'fan-3', text: 'Other match message' },
    ]);
    const events: Array<{ id: string; matchId: string }> = [];

    const result = await deleteChatMessage({
      matchId: 'demo',
      messageId: msgId2,
      collections: store.collections,
      runInTransaction: store.runInTransaction,
      onBroadcast: (ev) => {
        // Confirm DB deletion and tombstone commit already occurred before broadcast fires.
        assert.equal(store.rows.some((r) => r.id === msgId2), false);
        assert.equal(store.tombstones.length, 1);
        events.push(ev);
      },
    });

    assert.deepEqual(result, { deleted: true, id: msgId2, matchId: 'demo' });
    assert.deepEqual(store.deleteCalls, [{ id: msgId2, matchId: 'demo' }]);
    assert.equal(store.tombstones.length, 1);
    assert.equal(store.tombstones[0].id, msgId2);
    assert.equal(store.tombstones[0].matchId, 'demo');
    assert.deepEqual(
      store.rows.map((r) => r.id),
      [msgId1, otherMatchMsgId],
    );
    assert.deepEqual(events, [{ id: msgId2, matchId: 'demo' }]);
  });

  it('rolls back chat deletion safely without broadcasting when tombstone insertion fails', async () => {
    const store = makeInMemoryChatStore(
      [
        { id: msgId1, matchId: 'demo', userId: 'fan-1', text: 'Keep me' },
        { id: msgId2, matchId: 'demo', userId: 'fan-2', text: 'Fail tombstone delete' },
      ],
      { failTombstone: true },
    );
    let broadcastCalls = 0;

    await assert.rejects(
      deleteChatMessage({
        matchId: 'demo',
        messageId: msgId2,
        collections: store.collections,
        runInTransaction: store.runInTransaction,
        onBroadcast: () => { broadcastCalls += 1; },
      }),
      /Tombstone insert failed/,
    );

    // Transaction rollback preserved both chat messages and emitted no tombstone/broadcast.
    assert.deepEqual(store.rows.map((r) => r.id), [msgId1, msgId2]);
    assert.equal(store.tombstones.length, 0);
    assert.equal(broadcastCalls, 0);
  });

  it('rejects invalid IDs with 400 and missing/cross-match messages with 404 without broadcasting', async () => {
    const store = makeInMemoryChatStore([
      { id: otherMatchMsgId, matchId: 'other', userId: 'fan-3', text: 'Other match message' },
    ]);
    let broadcastCalls = 0;

    await assert.rejects(
      deleteChatMessage({
        matchId: 'demo',
        messageId: 'bad-id',
        collections: store.collections,
        onBroadcast: () => { broadcastCalls += 1; },
      }),
      (err: unknown) => err instanceof ChatError && err.status === 400,
    );
    assert.equal(store.deleteCalls.length, 0);

    // Cross-match message must NOT be deleted when requested under matchId "demo".
    await assert.rejects(
      deleteChatMessage({
        matchId: 'demo',
        messageId: otherMatchMsgId,
        collections: store.collections,
        onBroadcast: () => { broadcastCalls += 1; },
      }),
      (err: unknown) => err instanceof ChatError && err.status === 404,
    );
    assert.equal(store.rows.length, 1);
    assert.equal(store.tombstones.length, 0);
    assert.equal(broadcastCalls, 0);
  });

  it('enforces auth, CSRF proof, and fail-closed DB-backed admin verification on DELETE route', async () => {
    const app = express();
    app.use('/api', createApiRouter());
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const fanToken = signToken({
        id: 'fan-user-1',
        email: 'fan@example.com',
        name: 'Fan User',
        role: 'fan',
        tokenVersion: 0,
      });
      const adminToken = signToken({
        id: 'admin-user-1',
        email: 'admin@example.com',
        name: 'Match Admin',
        role: 'admin',
        tokenVersion: 0,
      });

      // 1) Unauthenticated -> 401
      const unauth = await fetch(`${base}/api/matches/demo/chat/${msgId1}`, {
        method: 'DELETE',
      });
      assert.equal(unauth.status, 401);

      // 2) Cookie-authenticated DELETE without Origin or X-Requested-With -> 403 CSRF blocked
      const csrfFail = await fetch(`${base}/api/matches/demo/chat/${msgId1}`, {
        method: 'DELETE',
        headers: { Cookie: `krikbuzz_session=${encodeURIComponent(adminToken)}` },
      });
      assert.equal(csrfFail.status, 403);

      // 3) Ordinary fan Bearer JWT without connected DB -> fails closed (503, never allows delete)
      const fanFailClosed = await fetch(`${base}/api/matches/demo/chat/${msgId1}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${fanToken}` },
      });
      assert.equal(fanFailClosed.status, 503);

      // 4) Admin Bearer JWT without connected DB -> fails closed (503, DB verification mandatory)
      const adminFailClosed = await fetch(`${base}/api/matches/demo/chat/${msgId1}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminFailClosed.status, 503);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('broadcasts chat_deleted strictly to connected WebSocket clients in the target match room', async () => {
    const server = http.createServer();
    attachWebSocketGateway(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const demoClient1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);
    const demoClient2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);
    const otherClient = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=other`);

    try {
      // Wait for all 3 clients to enter live mode (server sends error frame when DB is offline, then flips live).
      await Promise.all([
        waitForWsMessage(demoClient1, (m) => m.type === 'error'),
        waitForWsMessage(demoClient2, (m) => m.type === 'error'),
        waitForWsMessage(otherClient, (m) => m.type === 'error'),
      ]);

      let otherReceivedDelete = false;
      otherClient.on('message', (raw) => {
        const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
        if (parsed.type === 'chat_deleted') {
          otherReceivedDelete = true;
        }
      });

      const p1 = waitForWsMessage(demoClient1, (m) => m.type === 'chat_deleted');
      const p2 = waitForWsMessage(demoClient2, (m) => m.type === 'chat_deleted');

      broadcastToMatch('demo', {
        type: 'chat_deleted',
        id: msgId1,
        matchId: 'demo',
      });

      const [ev1, ev2] = await Promise.all([p1, p2]);
      assert.deepEqual(ev1, { type: 'chat_deleted', id: msgId1, matchId: 'demo' });
      assert.deepEqual(ev2, { type: 'chat_deleted', id: msgId1, matchId: 'demo' });

      await new Promise((r) => setTimeout(r, 80));
      assert.equal(otherReceivedDelete, false);
    } finally {
      demoClient1.close();
      demoClient2.close();
      otherClient.close();
      await closeWebSocketGateway();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
