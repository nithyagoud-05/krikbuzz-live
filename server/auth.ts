import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { env } from './env.ts';
import { getCollections, isDbReady } from './db.ts';
import type { UserDoc, UserRole } from './db.ts';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  tv?: number;
  iat?: number;
  exp?: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthedRequest extends Request {
  user?: AuthTokenPayload;
  authSource?: 'bearer' | 'cookie';
}

export const SESSION_COOKIE_NAME = 'krikbuzz_session';
const BCRYPT_COST = 10;
const TOKEN_TTL = '24h';
const SESSION_MAX_AGE_SEC = 24 * 60 * 60;

// Simple in-memory login/signup rate limiters (G1 will share these via Redis).
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const SIGNUP_MAX_PER_IP = 10;
const MAX_RATE_KEYS = 2000;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const signupAttempts = new Map<string, { count: number; resetAt: number }>();

function pruneRateMap(map: Map<string, { count: number; resetAt: number }>, now: number): void {
  if (map.size < MAX_RATE_KEYS) return;
  for (const [k, v] of map) {
    if (now >= v.resetAt) map.delete(k);
  }
  if (map.size >= MAX_RATE_KEYS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
}

export function toPublicUser(doc: UserDoc): PublicUser {
  return {
    id: doc.id,
    email: doc.email,
    name: doc.name,
    role: doc.role,
    createdAt: doc.createdAt,
  };
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

let dummyHashPromise: Promise<string> | null = null;

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Runs a matching-cost bcrypt compare when an email is not found so response timing
 * does not trivially leak account existence.
 */
export async function verifyDummyPassword(password: string): Promise<boolean> {
  if (!dummyHashPromise) {
    dummyHashPromise = bcrypt.hash(crypto.randomBytes(16).toString('hex'), BCRYPT_COST);
  }
  const hash = await dummyHashPromise;
  await bcrypt.compare(password, hash);
  return false;
}

export function signToken(
  user: Pick<UserDoc, 'id' | 'email' | 'name' | 'role' | 'tokenVersion'>,
): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tv: typeof user.tokenVersion === 'number' && Number.isInteger(user.tokenVersion) && user.tokenVersion >= 0
      ? user.tokenVersion
      : 0,
  };
  return jwt.sign(payload, env.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: TOKEN_TTL,
  });
}

export function verifyToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
  if (typeof decoded !== 'object' || decoded === null || typeof decoded.sub !== 'string') {
    throw new Error('Invalid token payload');
  }
  const role = decoded.role === 'admin' ? 'admin' : 'fan';
  const tv =
    typeof decoded.tv === 'number' && Number.isInteger(decoded.tv) && decoded.tv >= 0
      ? decoded.tv
      : 0;
  return {
    sub: decoded.sub,
    email: typeof decoded.email === 'string' ? decoded.email : '',
    name: typeof decoded.name === 'string' ? decoded.name : '',
    role,
    tv,
    iat: typeof decoded.iat === 'number' ? decoded.iat : undefined,
    exp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
  };
}

export function isTokenVersionCurrent(
  payload: Pick<AuthTokenPayload, 'tv'>,
  doc: Pick<UserDoc, 'tokenVersion'>,
): boolean {
  const tokenVer =
    typeof payload.tv === 'number' && Number.isInteger(payload.tv) && payload.tv >= 0
      ? payload.tv
      : 0;
  const userVer =
    typeof doc.tokenVersion === 'number' && Number.isInteger(doc.tokenVersion) && doc.tokenVersion >= 0
      ? doc.tokenVersion
      : 0;
  return tokenVer === userVer;
}

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  pruneRateMap(loginAttempts, now);
  const entry = loginAttempts.get(key);
  if (!entry || now >= entry.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function checkSignupRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  pruneRateMap(signupAttempts, now);
  const entry = signupAttempts.get(ip);
  if (!entry || now >= entry.resetAt) {
    signupAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= SIGNUP_MAX_PER_IP) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function resetLoginRateLimit(key: string): void {
  loginAttempts.delete(key);
}

export function buildSessionCookie(token: string): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${SESSION_MAX_AGE_SEC}; Secure; SameSite=None; Partitioned`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; SameSite=None; Partitioned`;
}

export function setSessionCookie(res: Response, token: string): void {
  res.append('Set-Cookie', buildSessionCookie(token));
}

export function clearSessionCookie(res: Response): void {
  res.append('Set-Cookie', buildClearSessionCookie());
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

export function extractSessionCookie(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const value = cookies[SESSION_COOKIE_NAME];
  return value && value.trim() ? value.trim() : null;
}

function isMutatingMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'POST' || upper === 'PUT' || upper === 'PATCH' || upper === 'DELETE';
}

export type OriginChecker = (origin: string | undefined, host: string | undefined) => boolean;

let configuredOriginChecker: OriginChecker = (origin, host) => {
  if (!origin) return false;
  const normalized = origin.replace(/\/+$/, '');
  if (typeof host === 'string' && (normalized === `https://${host}` || normalized === `http://${host}`)) {
    return true;
  }
  if (env.corsOrigins.includes(normalized)) {
    return true;
  }
  if (env.nodeEnv !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
    return true;
  }
  return false;
};

export function setOriginChecker(checker: OriginChecker): void {
  configuredOriginChecker = checker;
}

export function hasValidCookieCsrfProof(req: Request): boolean {
  const origin = req.headers.origin;
  const fwdHost = req.headers['x-forwarded-host'];
  const host = typeof fwdHost === 'string' ? fwdHost : req.headers.host;
  if (typeof origin === 'string' && origin.trim()) {
    return configuredOriginChecker(origin.trim(), host);
  }
  const requestedWith = req.headers['x-requested-with'];
  return typeof requestedWith === 'string' && requestedWith.trim().length > 0;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const bearer = extractBearerToken(req);
  const cookieToken = bearer ? null : extractSessionCookie(req);
  const token = bearer ?? cookieToken;
  const source: 'bearer' | 'cookie' | null = bearer ? 'bearer' : cookieToken ? 'cookie' : null;

  if (!token || !source) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  // Enforce CSRF proof on cookie-authenticated mutations.
  if (source === 'cookie' && isMutatingMethod(req.method) && !hasValidCookieCsrfProof(req)) {
    res.status(403).json({ error: 'Cross-site request blocked.' });
    return;
  }

  try {
    req.user = verifyToken(token);
    req.authSource = source;
    next();
  } catch {
    if (source === 'cookie') {
      clearSessionCookie(res);
    }
    res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

export function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const bearer = extractBearerToken(req);
  const token = bearer ?? extractSessionCookie(req);
  if (token) {
    try {
      req.user = verifyToken(token);
      req.authSource = bearer ? 'bearer' : 'cookie';
    } catch {
      // Ignore invalid token on optional auth routes
    }
  }
  next();
}

export function verifyActiveSession(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!isDbReady()) {
    res.status(503).json({ error: 'Database is currently unavailable. Please retry shortly.' });
    return;
  }
  const userId = req.user.sub;
  void getCollections()
    .users.findOne({ id: userId }, { projection: { role: 1, tokenVersion: 1, _id: 0 } })
    .then((doc) => {
      if (!doc || !isTokenVersionCurrent(req.user!, doc)) {
        if (req.authSource === 'cookie') {
          clearSessionCookie(res);
        }
        res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
        return;
      }
      // Always synchronize role from DB so stale JWT role claims can never elevate access.
      req.user = { ...req.user!, role: doc.role };
      next();
    })
    .catch(next);
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!isDbReady()) {
    res.status(503).json({
      error: 'Database is currently unavailable. Admin verification required.',
    });
    return;
  }
  // Confirm the user still exists, token is unrevoked, and role is admin in DB.
  const userId = req.user.sub;
  void getCollections()
    .users.findOne({ id: userId }, { projection: { role: 1, tokenVersion: 1, _id: 0 } })
    .then((doc) => {
      if (!doc || !isTokenVersionCurrent(req.user!, doc)) {
        if (req.authSource === 'cookie') {
          clearSessionCookie(res);
        }
        res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
        return;
      }
      if (doc.role !== 'admin') {
        res.status(403).json({ error: 'Admin access required.' });
        return;
      }
      req.user = { ...req.user!, role: doc.role };
      next();
    })
    .catch(next);
}

/**
 * Seeds the configured admin account from ADMIN_EMAIL and ADMIN_PASSWORD env vars if not yet present.
 * Never seeds hardcoded default passwords.
 */
export async function ensureAdminAccount(): Promise<boolean> {
  if (!isDbReady() || !env.adminEmail || !env.adminPassword) {
    return false;
  }
  const { users } = getCollections();
  const existing = await users.findOne({ email: env.adminEmail });
  if (existing) {
    if (existing.role !== 'admin') {
      console.warn(
        '[auth] Configured ADMIN_EMAIL already belongs to a non-admin account; refusing automatic role promotion.',
      );
      return false;
    }
    return true;
  }
  if (env.adminPassword.length < 8) {
    console.warn('[auth] ADMIN_PASSWORD is shorter than 8 characters. Use a stronger password before production.');
  }
  const passwordHash = await hashPassword(env.adminPassword);
  await users.insertOne({
    id: crypto.randomUUID(),
    email: env.adminEmail,
    name: 'Match Admin',
    passwordHash,
    role: 'admin',
    createdAt: new Date().toISOString(),
  });
  console.log('[auth] Seeded configured admin account.');
  return true;
}
