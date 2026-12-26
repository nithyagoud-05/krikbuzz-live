import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { ChatMessage } from '../shared/cricket.ts';
import {
  checkDuplicateSpamLimit,
  evaluateLocalModeration,
  normalizeForModeration,
} from '../server/chat-moderation.ts';
import {
  ChatError,
  createModerationCircuitBreaker,
  moderateChatMessage,
  resetChatRateLimit,
  resetModerationCircuitBreaker,
  runGeminiModerationWithQuota,
  submitChatMessage,
} from '../server/chat.ts';
import type { MinimalChatCollections } from '../server/chat.ts';
import {
  clearGeminiQuotaCooldown,
  isGeminiQuotaCoolingDown,
  parseRetryAfterMs,
  recordGeminiQuotaHit,
} from '../server/gemini.ts';

function makeMockChatStore(matchExists = true): {
  collections: MinimalChatCollections;
  inserted: ChatMessage[];
  broadcasted: ChatMessage[];
} {
  const inserted: ChatMessage[] = [];
  const broadcasted: ChatMessage[] = [];
  const collections: MinimalChatCollections = {
    matches: {
      findOne: async (filter) => (matchExists && filter.id === 'demo' ? { _id: '1' } : null),
    },
    chatMessages: {
      insertOne: async (doc) => {
        inserted.push(doc);
        return { insertedId: doc.id };
      },
    },
  };
  return { collections, inserted, broadcasted };
}

describe('Resilient chat moderation fallback & circuit breaker', () => {
  beforeEach(() => {
    resetChatRateLimit();
    resetModerationCircuitBreaker();
    clearGeminiQuotaCooldown();
  });

  it('accepts safe ordinary cricket messages during Gemini 429 and even when commentary quota is in long cooldown', async () => {
    const t0 = 1_700_000_000_000;
    // Simulate commentary having escalated the shared Gemini quota cooldown to ~32 minutes (~1920s).
    for (let i = 0; i < 6; i += 1) {
      recordGeminiQuotaHit(t0);
    }
    assert.equal(isGeminiQuotaCoolingDown(t0 + 1865_000), true);

    const breaker = createModerationCircuitBreaker(15_000, 300_000);
    const result = await runGeminiModerationWithQuota(
      'What a cracking cover drive! FOUR!! Come on India!',
      async () => {
        throw Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
      },
      t0,
      { breaker },
    );

    assert.equal(result.verdict, 'allow');
    assert.equal(result.source, 'local_fallback');

    // Safe cricket banter idioms with words like "killer" / "dead" / "stupid shot" remain allowed.
    for (const banter of [
      'Bumrah bowled a killer yorker!',
      'Dead ball called by the umpire.',
      'Stupid shot selection right before the drinks break.',
      'He smashed that over mid-wicket for 6!',
      'Score is 10/4 after 2 overs — wild match!',
    ]) {
      assert.equal(evaluateLocalModeration(banter).verdict, 'allow', `Expected allow for: ${banter}`);
    }
  });

  it('blocks abusive messages during Gemini 429', async () => {
    const breaker = createModerationCircuitBreaker(15_000, 300_000);
    const result = await runGeminiModerationWithQuota(
      'you are a complete asshole',
      async () => {
        throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
      },
      1_700_000_000_000,
      { breaker },
    );
    assert.equal(result.verdict, 'reject');
    assert.equal(result.source, 'local_fallback');
  });

  it('blocks threatening and self-harm messages', () => {
    const threats = [
      'kill yourself right now',
      'I will find you and shoot you',
      'bomb the stadium during the second innings',
      'go die loser',
      'hope you die after this match',
      'I am gonna break your legs',
    ];
    for (const msg of threats) {
      const decision = evaluateLocalModeration(msg);
      assert.equal(decision.verdict, 'reject', `Expected reject for threat: ${msg}`);
      assert.equal(decision.category, 'threat', `Expected threat category for: ${msg}`);
    }
  });

  it('blocks obfuscated abusive text (case, repeated chars, leetspeak, separators, homoglyphs, invisible chars, masked words)', () => {
    const obfuscated = [
      'FUUUUUUCK this umpire',
      'f.u.c.k you',
      'f u c k y o u',
      'b1tch please',
      'a$$h0le behavior',
      'ｓｈｉｔhead', // fullwidth NFKC
      'f\u200Bu\u200Bc\u200Bk this', // zero-width evasion
      'сhutiya', // Cyrillic 'с' homoglyph
      'f*** you all',
      's*it player',
      'm4d4rch0d',
      'n1gg3r',
      'k.i.l.l y.o.u.r.s.e.l.f',
    ];
    for (const msg of obfuscated) {
      const decision = evaluateLocalModeration(msg);
      assert.equal(decision.verdict, 'reject', `Expected reject for obfuscated text: ${msg}`);
    }
    assert.equal(normalizeForModeration('аbс').hasMixedScriptSpoofing, true);
  });

  it('blocks spam links, character floods, shouting, and enforces duplicate-message rate limits', () => {
    const spamSamples = [
      'Check out https://evil-scam.example/free-crypto',
      'Join t.me/fixedmatch for guaranteed profit',
      'aaaaaaaaaaaaaaaaaaaa',
      'buy buy buy buy buy now',
      '!!!!!!!!!!!!!!!!!!!!',
      'THIS ENTIRE SENTENCE IS JUST SHOUTING IN ALL CAPITAL LETTERS AT EVERYONE',
      'a'.repeat(301),
    ];
    for (const msg of spamSamples) {
      const decision = evaluateLocalModeration(msg);
      assert.equal(decision.verdict, 'reject', `Expected reject for spam: ${msg.slice(0, 40)}`);
    }

    const t0 = 1_700_000_050_000;
    assert.equal(checkDuplicateSpamLimit('u-spam', 'Nice six!', t0).allowed, true);
    assert.equal(checkDuplicateSpamLimit('u-spam', 'nice   six!', t0 + 1000).allowed, true);
    const third = checkDuplicateSpamLimit('u-spam', 'NICE SIX!', t0 + 2000);
    assert.equal(third.allowed, false);
    assert.ok(third.retryAfterSec >= 1);

    // After 30s window passes, the message is allowed again.
    assert.equal(checkDuplicateSpamLimit('u-spam', 'Nice six!', t0 + 31_000).allowed, true);
  });

  it('handles ambiguous, masked, mixed-script, and sensitive content conservatively (held, not blindly allowed)', async () => {
    const ambiguous = [
      'watch your back after the game',
      'meet me outside the gate',
      'this whole match is rigged and corrupt',
      'go away forever',
      'you will pay for that',
      'he should be punished with a weapon',
      'check my d*** comment',
      'pl\u0430yer', // mixed Latin + Cyrillic lookalike without explicit slur
    ];
    for (const msg of ambiguous) {
      const local = evaluateLocalModeration(msg);
      assert.equal(local.verdict, 'uncertain', `Expected uncertain for ambiguous text: ${msg}`);

      // When Gemini is down / cooling down, uncertain messages must stay fail-closed (unavailable).
      const mod = await moderateChatMessage(msg, { mode: 'rules_only' });
      assert.equal(mod.verdict, 'unavailable', `Ambiguous message must NOT be auto-allowed: ${msg}`);
    }
  });

  it('respects provider Retry-After hints, skips Gemini while circuit is open, and recovers via single half_open probe', async () => {
    const t0 = 1_700_000_100_000;
    assert.equal(parseRetryAfterMs({ headers: { 'retry-after': '45' } }, t0), 45_000);
    assert.equal(parseRetryAfterMs({ retryDelay: '22.5s' }, t0), 22_500);
    assert.equal(parseRetryAfterMs(new Error('Quota exceeded. Please retry in 30s.'), t0), 30_000);

    const breaker = createModerationCircuitBreaker(15_000, 300_000);
    let calls = 0;

    // First 429 carries Retry-After: 45s
    const err429 = Object.assign(new Error('429 rate limited'), {
      status: 429,
      headers: { 'retry-after': '45' },
    });
    const first = await runGeminiModerationWithQuota(
      'Nice bowling!',
      async () => {
        calls += 1;
        throw err429;
      },
      t0,
      { breaker },
    );
    assert.equal(first.verdict, 'allow');
    assert.equal(first.source, 'local_fallback');
    assert.equal(calls, 1);
    assert.equal(breaker.getStatus(t0).state, 'open');
    assert.equal(breaker.getStatus(t0).remainingMs, 45_000);

    // During cooldown: zero Gemini calls
    const duringCooldown = await runGeminiModerationWithQuota(
      'Great fielding!',
      async () => {
        calls += 1;
        return JSON.stringify({ safe: true, reason: 'ok' });
      },
      t0 + 20_000,
      { breaker },
    );
    assert.equal(duringCooldown.verdict, 'allow');
    assert.equal(duringCooldown.source, 'local_fallback');
    assert.equal(calls, 1);

    // After 45s: single half_open probe succeeds and closes circuit
    const probeGate = breaker.canAttempt(t0 + 45_001);
    assert.deepEqual(probeGate, { allowed: true, isProbe: true });
    assert.deepEqual(breaker.canAttempt(t0 + 45_001), { allowed: false, isProbe: false });
    breaker.recordSuccess();
    assert.equal(breaker.getStatus(t0 + 45_001).state, 'closed');

    // Subsequent message goes straight back to Gemini
    const recovered = await runGeminiModerationWithQuota(
      'What a match!',
      async () => {
        calls += 1;
        return JSON.stringify({ safe: true, reason: 'friendly sports chat' });
      },
      t0 + 46_000,
      { breaker },
    );
    assert.equal(recovered.verdict, 'allow');
    assert.equal(recovered.source, 'gemini');
    assert.equal(calls, 2);
  });

  it('persists approved fallback messages to MongoDB and broadcasts via WebSocket, while blocking rejected/held/spam messages', async () => {
    const store = makeMockChatStore(true);
    const t0 = 1_700_000_200_000;

    // 1) Safe message during Gemini 429 -> persisted & broadcast with local_fallback source
    const accepted = await submitChatMessage({
      matchId: 'demo',
      userId: 'fan-ok',
      userName: 'Ananya',
      text: 'Brilliant boundary from Kohli!',
      now: t0,
      collections: store.collections,
      onBroadcast: (msg) => store.broadcasted.push(msg),
      moderator: async () => {
        throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
      },
    });
    assert.equal(accepted.moderationSource, 'local_fallback');
    assert.equal(store.inserted.length, 1);
    assert.equal(store.broadcasted.length, 1);
    assert.equal(store.inserted[0].text, 'Brilliant boundary from Kohli!');
    assert.equal(store.broadcasted[0].id, store.inserted[0].id);

    // 2) Abusive message during Gemini 429 -> 422, not persisted, not broadcast
    await assert.rejects(
      submitChatMessage({
        matchId: 'demo',
        userId: 'fan-bad',
        userName: 'Troll',
        text: 'f.u.c.k this match',
        now: t0 + 100,
        collections: store.collections,
        onBroadcast: (msg) => store.broadcasted.push(msg),
        moderator: async () => {
          throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
        },
      }),
      (err: unknown) => err instanceof ChatError && err.status === 422,
    );
    assert.equal(store.inserted.length, 1);
    assert.equal(store.broadcasted.length, 1);

    // 3) Ambiguous message during Gemini 429 -> 503 held, NO misleading multi-minute retryAfterSec
    await assert.rejects(
      submitChatMessage({
        matchId: 'demo',
        userId: 'fan-ambig',
        userName: 'Fan',
        text: 'watch your back after the game',
        now: t0 + 200,
        collections: store.collections,
        onBroadcast: (msg) => store.broadcasted.push(msg),
        moderator: async () => {
          throw Object.assign(new Error('429 quota exceeded'), { status: 429 });
        },
      }),
      (err: unknown) =>
        err instanceof ChatError &&
        err.status === 503 &&
        err.held === true &&
        err.retryAfterSec === undefined,
    );
    assert.equal(store.inserted.length, 1);
    assert.equal(store.broadcasted.length, 1);

    // 4) Repeated spam message -> 429 after 2 repeats within 30s
    await submitChatMessage({
      matchId: 'demo',
      userId: 'fan-repeat',
      userName: 'Repeater',
      text: 'Go India!',
      now: t0 + 1000,
      collections: store.collections,
      moderationMode: 'rules_only',
    });
    await submitChatMessage({
      matchId: 'demo',
      userId: 'fan-repeat',
      userName: 'Repeater',
      text: 'go india!',
      now: t0 + 2000,
      collections: store.collections,
      moderationMode: 'rules_only',
    });
    await assert.rejects(
      submitChatMessage({
        matchId: 'demo',
        userId: 'fan-repeat',
        userName: 'Repeater',
        text: 'GO INDIA!',
        now: t0 + 3000,
        collections: store.collections,
        moderationMode: 'rules_only',
      }),
      (err: unknown) =>
        err instanceof ChatError &&
        err.status === 429 &&
        typeof err.retryAfterSec === 'number' &&
        err.retryAfterSec <= 30,
    );
  });

  it('fails closed with 503 held when moderation is completely unavailable and no safe fallback is allowed', async () => {
    const store = makeMockChatStore(true);

    // Mode 'down' (explicit outage kill-switch)
    await assert.rejects(
      submitChatMessage({
        matchId: 'demo',
        userId: 'fan-down-1',
        userName: 'Fan',
        text: 'Great shot!',
        collections: store.collections,
        moderationMode: 'down',
        onBroadcast: (msg) => store.broadcasted.push(msg),
      }),
      (err: unknown) => err instanceof ChatError && err.status === 503 && err.held === true,
    );

    // allowLocalFallback: false with failing upstream
    await assert.rejects(
      submitChatMessage({
        matchId: 'demo',
        userId: 'fan-down-2',
        userName: 'Fan',
        text: 'Great shot!',
        collections: store.collections,
        allowLocalFallback: false,
        moderator: async () => {
          throw new Error('Service offline');
        },
        onBroadcast: (msg) => store.broadcasted.push(msg),
      }),
      (err: unknown) => err instanceof ChatError && err.status === 503 && err.held === true,
    );

    assert.equal(store.inserted.length, 0);
    assert.equal(store.broadcasted.length, 0);
  });
});
