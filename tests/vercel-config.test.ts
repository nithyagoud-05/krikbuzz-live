import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

interface VercelConfig {
  rewrites?: Array<{ source: string; destination: string }>;
  headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
}

function loadVercelConfig(): VercelConfig {
  const raw = fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8');
  return JSON.parse(raw) as VercelConfig;
}

test('vercel.json rewrites SPA routes while excluding /api, /assets, and static file extensions', () => {
  const config = loadVercelConfig();
  assert.ok(Array.isArray(config.rewrites) && config.rewrites.length === 1);
  const rule = config.rewrites[0];
  assert.equal(rule.destination, '/index.html');
  assert.equal(rule.destination.startsWith('http'), false, 'must not proxy /api to backend');

  const regex = new RegExp(`^${rule.source}$`);

  // SPA routes MUST rewrite to /index.html
  assert.equal(regex.test('/'), true);
  assert.equal(regex.test('/matches/demo'), true);
  assert.equal(regex.test('/matches/demo/scorecard'), true);

  // /api/*, /assets/*, and static files MUST NOT rewrite (so missing files return 404)
  assert.equal(regex.test('/api'), false);
  assert.equal(regex.test('/api/health'), false);
  assert.equal(regex.test('/api/matches/demo'), false);
  assert.equal(regex.test('/assets'), false);
  assert.equal(regex.test('/assets/index-abc123.js'), false);
  assert.equal(regex.test('/assets/does-not-exist.js'), false);
  assert.equal(regex.test('/favicon.ico'), false);
  assert.equal(regex.test('/missing.png'), false);
  assert.equal(regex.test('/styles.css'), false);
  assert.equal(regex.test('/robots.txt'), false);
});

test('vercel.json sets required baseline security headers on all paths', () => {
  const config = loadVercelConfig();
  assert.ok(Array.isArray(config.headers) && config.headers.length >= 1);
  const globalBlock = config.headers.find((h) => h.source === '/(.*)');
  assert.ok(globalBlock, 'expected global /(.*) headers block');

  const map = new Map(globalBlock.headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(map.get('x-content-type-options'), 'nosniff');
  assert.equal(map.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(map.get('x-frame-options'), 'DENY');
  assert.equal(map.has('content-security-policy'), false, 'should not set a breaking CSP');
});
