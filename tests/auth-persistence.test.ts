import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import express from 'express';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  extractSessionCookie,
  hasValidCookieCsrfProof,
  isTokenVersionCurrent,
  optionalAuth,
  parseCookies,
  requireAuth,
  SESSION_COOKIE_NAME,
  setOriginChecker,
  signToken,
  verifyToken,
} from '../server/auth.ts';
import type { AuthedRequest } from '../server/auth.ts';
import { env } from '../server/env.ts';
import { createApiRouter } from '../server/routes.ts';

function createMockRes() {
  let statusCode = 200;
  let body: unknown = undefined;
  const headers: Record<string, string[]> = {};
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    append(name: string, value: string) {
      const key = name.toLowerCase();
      headers[key] = headers[key] ?? [];
      headers[key].push(value);
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: (name: string) => headers[name.toLowerCase()] ?? [],
  };
  return res;
}

function makeReq(init: {
  method?: string;
  headers?: Record<string, string | undefined>;
}): AuthedRequest {
  return {
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
  } as AuthedRequest;
}

test('buildSessionCookie and buildClearSessionCookie set hardened cookie attributes', () => {
  const token = 'abc.def.ghi+1=';
  const cookie = buildSessionCookie(token);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE_NAME}=${encodeURIComponent(token)};`));
  assert.match(cookie, /;\s*HttpOnly\b/);
  assert.match(cookie, /;\s*Path=\//);
  assert.match(cookie, /;\s*Max-Age=86400\b/);
  assert.match(cookie, /;\s*Secure\b/);
  assert.match(cookie, /;\s*SameSite=None\b/);
  assert.match(cookie, /;\s*Partitioned\b/);

  const cleared = buildClearSessionCookie();
  assert.ok(cleared.startsWith(`${SESSION_COOKIE_NAME}=;`));
  assert.match(cleared, /;\s*HttpOnly\b/);
  assert.match(cleared, /;\s*Path=\//);
  assert.match(cleared, /;\s*Max-Age=0\b/);
  assert.match(cleared, /;\s*Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  assert.match(cleared, /;\s*Secure\b/);
  assert.match(cleared, /;\s*SameSite=None\b/);
  assert.match(cleared, /;\s*Partitioned\b/);
});

test('parseCookies and extractSessionCookie decode safely and reject malformed or blank cookies', () => {
  assert.deepEqual(parseCookies(undefined), {});
  assert.deepEqual(
    parseCookies(`foo=bar; ${SESSION_COOKIE_NAME}=tok%2E123; bad=%E0%A4%A; empty=`),
    {
      foo: 'bar',
      [SESSION_COOKIE_NAME]: 'tok.123',
      bad: '%E0%A4%A',
      empty: '',
    },
  );

  assert.equal(
    extractSessionCookie(makeReq({ headers: { cookie: `${SESSION_COOKIE_NAME}=my.jwt.tok` } })),
    'my.jwt.tok',
  );
  assert.equal(
    extractSessionCookie(makeReq({ headers: { cookie: `${SESSION_COOKIE_NAME}=   ` } })),
    null,
  );
  assert.equal(extractSessionCookie(makeReq({ headers: {} })), null);
});

test('signToken embeds tv, verifyToken defaults legacy tv to 0, and rejects invalid/expired JWTs', () => {
  const token = signToken({
    id: 'u1',
    email: 'fan@example.com',
    name: 'Fan One',
    role: 'fan',
    tokenVersion: 3,
  });
  const decoded = verifyToken(token);
  assert.equal(decoded.sub, 'u1');
  assert.equal(decoded.role, 'fan');
  assert.equal(decoded.tv, 3);

  const legacyToken = jwt.sign(
    { sub: 'u2', email: 'old@example.com', name: 'Old', role: 'admin' },
    env.jwtSecret,
    { algorithm: 'HS256', expiresIn: '1h' },
  );
  const legacyDecoded = verifyToken(legacyToken);
  assert.equal(legacyDecoded.sub, 'u2');
  assert.equal(legacyDecoded.role, 'admin');
  assert.equal(legacyDecoded.tv, 0);

  const expiredToken = jwt.sign(
    { sub: 'u3', email: 'exp@example.com', name: 'Exp', role: 'fan', tv: 0 },
    env.jwtSecret,
    { algorithm: 'HS256', expiresIn: -10 },
  );
  assert.throws(() => verifyToken(expiredToken));
  assert.throws(() => verifyToken('not-a-valid-jwt'));
  assert.throws(() => verifyToken(token.slice(0, -3) + 'xxx'));
});

test('isTokenVersionCurrent accepts matching versions and rejects revoked tokens', () => {
  assert.equal(isTokenVersionCurrent({ tv: 0 }, { tokenVersion: 0 }), true);
  assert.equal(isTokenVersionCurrent({ tv: undefined }, { tokenVersion: undefined }), true);
  assert.equal(isTokenVersionCurrent({ tv: 0 }, { tokenVersion: undefined }), true);
  assert.equal(isTokenVersionCurrent({ tv: 2 }, { tokenVersion: 2 }), true);
  assert.equal(isTokenVersionCurrent({ tv: 0 }, { tokenVersion: 1 }), false);
  assert.equal(isTokenVersionCurrent({ tv: 1 }, { tokenVersion: 2 }), false);
});

test('hasValidCookieCsrfProof checks allowed Origin or X-Requested-With header', () => {
  setOriginChecker((origin, host) => {
    if (!origin) return false;
    return origin === 'https://krikbuzz-live-gamma-ten.vercel.app' || origin === `https://${host}`;
  });

  assert.equal(
    hasValidCookieCsrfProof(
      makeReq({
        method: 'POST',
        headers: { origin: 'https://krikbuzz-live-gamma-ten.vercel.app', host: 'api.example.com' },
      }),
    ),
    true,
  );
  assert.equal(
    hasValidCookieCsrfProof(
      makeReq({
        method: 'POST',
        headers: { origin: 'https://evil.example.com', host: 'api.example.com' },
      }),
    ),
    false,
  );
  assert.equal(
    hasValidCookieCsrfProof(
      makeReq({
        method: 'POST',
        headers: { 'x-requested-with': 'krikbuzz-live' },
      }),
    ),
    true,
  );
  assert.equal(
    hasValidCookieCsrfProof(
      makeReq({
        method: 'POST',
        headers: {},
      }),
    ),
    false,
  );
});

test('requireAuth supports bearer and cookie, enforces CSRF on cookie mutations, and clears bad cookies', () => {
  setOriginChecker((origin) => origin === 'https://krikbuzz-live-gamma-ten.vercel.app');

  const validToken = signToken({
    id: 'user-42',
    email: 'fan42@example.com',
    name: 'Fan 42',
    role: 'fan',
    tokenVersion: 0,
  });

  // 1. Valid bearer token works without CSRF header
  {
    const req = makeReq({ method: 'POST', headers: { authorization: `Bearer ${validToken}` } });
    const res = createMockRes();
    let nextCalled = false;
    requireAuth(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.authSource, 'bearer');
    assert.equal(req.user?.sub, 'user-42');
  }

  // 2. Valid session cookie works on GET
  {
    const req = makeReq({
      method: 'GET',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}` },
    });
    const res = createMockRes();
    let nextCalled = false;
    requireAuth(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.authSource, 'cookie');
    assert.equal(req.user?.sub, 'user-42');
  }

  // 3. Cookie mutation without Origin or X-Requested-With is blocked (403)
  {
    const req = makeReq({
      method: 'POST',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}` },
    });
    const res = createMockRes();
    let nextCalled = false;
    requireAuth(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.getStatus(), 403);
  }

  // 4. Cookie mutation from disallowed Origin is blocked even with X-Requested-With (403)
  {
    const req = makeReq({
      method: 'POST',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}`,
        origin: 'https://attacker.example.com',
        'x-requested-with': 'krikbuzz-live',
      },
    });
    const res = createMockRes();
    let nextCalled = false;
    requireAuth(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.getStatus(), 403);
  }

  // 5. Cookie mutation with valid Origin passes
  {
    const req = makeReq({
      method: 'POST',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}`,
        origin: 'https://krikbuzz-live-gamma-ten.vercel.app',
      },
    });
    const res = createMockRes();
    let nextCalled = false;
    requireAuth(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.authSource, 'cookie');
  }

  // 6. Invalid/expired cookie returns 401 and emits clear Set-Cookie header
  {
    const req = makeReq({
      method: 'GET',
      headers: { cookie: `${SESSION_COOKIE_NAME}=invalid.token.value` },
    });
    const res = createMockRes();
    let nextCalled = false;
    requireAuth(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.getStatus(), 401);
    const setCookies = res.getHeaders('set-cookie');
    assert.equal(setCookies.length, 1);
    assert.match(setCookies[0], /Max-Age=0/);
  }
});

test('optionalAuth reads valid cookie/bearer and ignores malformed tokens', () => {
  const validToken = signToken({
    id: 'u-opt',
    email: 'opt@example.com',
    name: 'Opt',
    role: 'fan',
    tokenVersion: 1,
  });

  const reqValid = makeReq({
    headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}` },
  });
  let next1 = false;
  optionalAuth(reqValid as Request, createMockRes() as unknown as Response, () => {
    next1 = true;
  });
  assert.equal(next1, true);
  assert.equal(reqValid.user?.sub, 'u-opt');
  assert.equal(reqValid.authSource, 'cookie');

  const reqBad = makeReq({ headers: { cookie: `${SESSION_COOKIE_NAME}=broken` } });
  let next2 = false;
  optionalAuth(reqBad as Request, createMockRes() as unknown as Response, () => {
    next2 = true;
  });
  assert.equal(next2, true);
  assert.equal(reqBad.user, undefined);
  assert.equal(reqBad.authSource, undefined);
});

test('POST /api/auth/logout clears session cookie and rejects cross-site cookie logout', async () => {
  setOriginChecker((origin) => origin === 'https://krikbuzz-live-gamma-ten.vercel.app');

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter());
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const validToken = signToken({
      id: 'u-logout',
      email: 'out@example.com',
      name: 'Out',
      role: 'fan',
      tokenVersion: 0,
    });

    // Cross-site logout with cookie is blocked
    const blocked = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}`,
        Origin: 'https://attacker.example.com',
      },
    });
    assert.equal(blocked.status, 403);

    // Allowed logout clears cookie (DB is not connected in unit test, so revoked is false)
    const ok = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(validToken)}`,
        Origin: 'https://krikbuzz-live-gamma-ten.vercel.app',
      },
    });
    assert.equal(ok.status, 200);
    const setCookie = ok.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.startsWith(`${SESSION_COOKIE_NAME}=;`));
    assert.match(setCookie, /Max-Age=0/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=None/);
    assert.match(setCookie, /Partitioned/);
    const json = (await ok.json()) as { ok: boolean; revoked: boolean };
    assert.equal(json.ok, true);
    assert.equal(json.revoked, false);

    // Unauthenticated/stale cookie logout still clears cookie cleanly
    const stale = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=stale.invalid.jwt`,
      },
    });
    assert.equal(stale.status, 200);
    assert.match(stale.headers.get('set-cookie') ?? '', /Max-Age=0/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
