import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ensureAdminAccount, setOriginChecker } from './server/auth.ts';
import { closeMongo, connectMongo } from './server/db.ts';
import {
  DEMO_MATCH_ID,
  ensureDemoMatch,
  recoverUnscoredMatchOvers,
  releaseDemoSimulatorLease,
  startDemoSimulator,
  stopDemoSimulator,
} from './server/engine.ts';
import { startCrossProcessSync, stopCrossProcessSync } from './server/cross-process-sync.ts';
import { env } from './server/env.ts';
import { createApiRouter } from './server/routes.ts';
import {
  attachWebSocketGateway,
  broadcastToMatch,
  closeWebSocketGateway,
  setLocalBallWatermarkHook,
} from './server/ws.ts';

function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true; // Same-origin or non-browser client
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
}

async function bootstrap(): Promise<void> {
  setOriginChecker(isAllowedOrigin);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Safe HTTP headers compatible with AI Studio iframe embedding.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Strict origin-checked CORS (never wildcard '*' on authenticated endpoints).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const fwdHost = req.headers['x-forwarded-host'];
    const host = typeof fwdHost === 'string' ? fwdHost : req.headers.host;
    if (origin && isAllowedOrigin(origin, host)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  // Mount REST API
  app.use('/api', createApiRouter());

  // Structured API error handler (handles malformed JSON, oversized bodies, thrown errors safely)
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const errObj = typeof err === 'object' && err !== null ? (err as { status?: unknown; type?: unknown }) : null;
    if (errObj?.status === 413 || errObj?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload too large.' });
      return;
    }
    if (errObj?.status === 400 || errObj?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    console.error('[api] Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  const server = http.createServer(app);
  attachWebSocketGateway(server, isAllowedOrigin);

  const distDir = path.resolve(process.cwd(), 'dist');
  const serveStatic =
    env.nodeEnv === 'production' && fs.existsSync(path.join(distDir, 'index.html'));

  if (!serveStatic) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(env.port, '0.0.0.0', () => {
    console.log(`[server] Krikbuzz Live listening on http://0.0.0.0:${env.port} (WS /ws)`);
  });

  // Connect MongoDB Atlas asynchronously so server responds to /api/health immediately.
  void connectMongo(async () => {
    await ensureAdminAccount();
    await ensureDemoMatch();
    await recoverUnscoredMatchOvers(DEMO_MATCH_ID);
    const sync = startCrossProcessSync(broadcastToMatch);
    setLocalBallWatermarkHook((matchId, seq) => sync.notifyLocalBall(matchId, seq));
    startDemoSimulator();
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down gracefully...`);
    stopDemoSimulator();
    await stopCrossProcessSync();
    await releaseDemoSimulatorLease();
    await closeWebSocketGateway();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeMongo();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
