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
}

const BCRYPT_COST = 10;
const TOKEN_TTL = '24h';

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

export function signToken(user: Pick<UserDoc, 'id' | 'email' | 'name' | 'role'>): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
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
  return {
    sub: decoded.sub,
    email: typeof decoded.email === 'string' ? decoded.email : '',
    name: typeof decoded.name === 'string' ? decoded.name : '',
    role,
    iat: typeof decoded.iat === 'number' ? decoded.iat : undefined,
    exp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
  };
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

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Provide a Bearer token.' });
    return;
  }
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

export function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (token) {
    try {
      req.user = verifyToken(token);
    } catch {
      // Ignore invalid token on optional auth routes
    }
  }
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required.' });
    return;
  }
  if (!isDbReady()) {
    res.status(503).json({
      error: 'Database is currently unavailable. Admin verification required.',
    });
    return;
  }
  // Confirm the user still exists with admin role in DB (blocks revoked/demoted tokens).
  const userId = req.user.sub;
  void getCollections()
    .users.findOne({ id: userId }, { projection: { role: 1, _id: 0 } })
    .then((doc) => {
      if (!doc || doc.role !== 'admin') {
        res.status(403).json({ error: 'Admin access required.' });
        return;
      }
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
