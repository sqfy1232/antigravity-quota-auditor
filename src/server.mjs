import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POOLS } from './core.mjs';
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

export function createAppServer({ dbPath = resolve(root, 'data/quota_monitor.db'), startPoller = true, now = Date.now, readSession = readLiveSession, ...sources } = {}) {
  const db = createDatabase(dbPath);
  const poller = createPoller(db, { ...sources, now });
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
    if (req.method !== 'GET' && !(req.method === 'POST' && req.url === '/api/quota/refresh')) {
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
      if (url.pathname === '/api/health') return json(res, 200, app);
      if (url.pathname === '/api/dashboard') return json(res, 200, dashboard(db, now(), poller.status()));
      if (url.pathname === '/api/hud') {
        const session = await readSession().catch(() => null);
        return json(res, 200, { ...hudSummary(db, now(), poller.status()), session });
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
