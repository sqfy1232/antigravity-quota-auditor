import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POOLS, QUOTA_INTERVAL } from './core.mjs';
import { createDatabase, dashboard, history, hudSummary } from './db.mjs';
import { readLiveSession } from './live-session.mjs';
import { createPoller } from './poller.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = { app: 'antigravity-quota-auditor', version: 3 };
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function normalizeQuotaMinutes(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  if (num === 0) return 0;
  if (num < 5 || num > 1440) return null;
  return Math.round(num);
}

function loadSettings(settingsPath, fallbackMinutes) {
  if (!settingsPath) return { quotaIntervalMinutes: fallbackMinutes };
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
    const minutes = normalizeQuotaMinutes(parsed?.quotaIntervalMinutes);
    return { quotaIntervalMinutes: minutes ?? fallbackMinutes };
  } catch {
    return { quotaIntervalMinutes: fallbackMinutes };
  }
}

function saveSettings(settingsPath, settings) {
  if (!settingsPath) return;
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 8192) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

export function createAppServer({ dbPath = resolve(root, 'data/quota_monitor.db'), startPoller = true, now = Date.now, readSession = readLiveSession, ...sources } = {}) {
  const db = createDatabase(dbPath);
  const settingsPath = dbPath !== ':memory:' ? resolve(dirname(dbPath), 'settings.json') : null;
  const defaultMinutes = Math.round(QUOTA_INTERVAL / 60_000);
  let settings = loadSettings(settingsPath, defaultMinutes);
  const poller = createPoller(db, {
    ...sources,
    now,
    ...(sources.quotaInterval === undefined ? { quotaInterval: settings.quotaIntervalMinutes * 60_000 } : {}),
  });
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const port = server.address()?.port;
    const host = req.headers.host?.toLowerCase();
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)
        || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      json(res, 403, { error: 'local_access_only' });
      return;
    }
    const isAllowedPost = req.method === 'POST' && ['/api/quota/refresh', '/api/settings'].includes(req.url);
    if (req.method !== 'GET' && !isAllowedPost) {
      res.setHeader('Allow', 'GET');
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }
    try {
      const url = new URL(req.url, `http://${host}`);
      if (req.method === 'POST' && url.pathname === '/api/quota/refresh') {
        const state = await poller.refreshQuotaNow();
        return json(res, 200, { ok: true, status: state });
      }
      if (url.pathname === '/api/settings') {
        if (req.method === 'GET') return json(res, 200, settings);
        const body = await readJsonBody(req).catch(() => null);
        const minutes = normalizeQuotaMinutes(body?.quotaIntervalMinutes);
        if (minutes === null) return json(res, 400, { error: 'invalid_quota_interval_minutes' });
        settings = { quotaIntervalMinutes: minutes };
        saveSettings(settingsPath, settings);
        const state = poller.setQuotaInterval(minutes * 60_000);
        return json(res, 200, { ok: true, settings, status: state });
      }
      if (url.pathname === '/api/health') return json(res, 200, app);
      if (url.pathname === '/api/dashboard') return json(res, 200, { ...dashboard(db, now(), poller.status()), settings });
      if (url.pathname === '/api/hud') {
        const session = await readSession().catch(() => null);
        return json(res, 200, { ...hudSummary(db, now(), poller.status()), settings, session });
      }
      if (url.pathname === '/api/history') {
        const pool = url.searchParams.get('pool');
        if (pool && !POOLS.some(item => item.id === pool)) return json(res, 400, { error: 'invalid_pool' });
        return json(res, 200, history(db, now(), url.searchParams.get('week'), pool));
      }
      const asset = Object.hasOwn(assets, url.pathname) && assets[url.pathname];
      if (!asset) return json(res, 404, { error: 'not_found' });
      const content = await readFile(resolve(root, 'public', asset[0]));
      res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache' });
      res.end(content);
    } catch {
      json(res, 500, { error: 'local_read_failed' });
    }
  });
  server.pollOnce = poller.pollOnce;
  if (startPoller) server.once('listening', poller.start);
  server.once('close', async () => { await poller.stop(); db.close(); });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.ANTIGRAVITY_MONITOR_PORT ?? 4173);
  const server = createAppServer({ dbPath: process.env.ANTIGRAVITY_MONITOR_DB });
  server.on('error', error => { console.error(`Monitor could not start: ${error.code ?? 'unknown'}`); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Antigravity quota monitor listening at http://127.0.0.1:${port}`));
}
