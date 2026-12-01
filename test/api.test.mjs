import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.mjs';

test('automatic collection serves three pools, preserves last data on disconnect and answers local history', async t => {
  const now = Date.parse('2026-11-18T06:00:00Z');
  let online = true;
  let firstScan = true;
  const server = createAppServer({
    dbPath: ':memory:', now: () => now, usageInterval: 15,
    readQuota: async () => online ? {
      state: 'connected', pools: [
        { poolId: 'gemini', weekly: { remaining: 87, resetsAt: now + 7_200_000 }, short: { remaining: 95, resetsAt: now + 3600_000 } },
        { poolId: 'argon', weekly: { remaining: 100, resetsAt: now + 7_200_000 } },
        { poolId: 'partners', weekly: { remaining: 42, resetsAt: now + 7_200_000 } },
      ],
    } : { state: 'offline', pools: [] },
    async scanUsage(save) {
      if (firstScan) save('test', [{ id: '1', at: now, poolId: 'gemini', model: 'gemini-4-hydrogen',
        exactTime: 1, input: 2000, cached: 3000, output: 1000, thinking: 500 }], true);
      firstScan = false;
      return { state: 'ready', sources: 1, failed: 0 };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = route => fetch(base + route).then(res => res.json());
  await server.pollOnce();
  const current = await get('/api/dashboard');
  assert.equal(current.status.quota, 'connected');
  assert.deepEqual(current.pools.map(p => p.quota.weekly_remaining), [87, 100, 42]);
  assert.equal(current.pools[0].quota.short_remaining, 95);
  assert.equal(current.pools[0].tokens.total, 6500);
  assert.equal(current.pools[0].availableTokens, null);
  assert.equal((await get('/api/history?pool=gemini')).calls[0].total_tokens, 6500);
  online = false;
  await server.pollOnce();
  const offline = await get('/api/dashboard');
  assert.equal(offline.status.quota, 'offline');
  assert.equal(offline.pools[0].quota.weekly_remaining, 87);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(`${base}/api/history?pool=fake`)).status, 400);
});

test('local Token scans continue while the five-hour quota request waits', { timeout: 2000 }, async t => {
  let quotas = 0;
  let scans = 0;
  const quota = Promise.withResolvers();
  const localScans = Promise.withResolvers();
  const server = createAppServer({
    dbPath: ':memory:', usageInterval: 5,
    readQuota: () => { quotas++; return quota.promise; },
    scanUsage: async () => {
      if (++scans === 3) localScans.resolve();
      return { state: 'ready', sources: 1, failed: 0 };
    },
  });
  t.after(() => {
    quota.resolve({ state: 'offline', pools: [] });
    return new Promise(resolve => server.close(resolve));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await localScans.promise;
  const data = await fetch(`http://127.0.0.1:${server.address().port}/api/dashboard`).then(r => r.json());
  assert.equal(quotas, 1);
  assert.equal(data.status.usage, 'ready');
  assert.equal(data.status.quota, 'starting');
  assert.ok(data.status.nextQuotaCheck > Date.now() + 29 * 60_000);
});

test('quota failures get a prompt retry and recovery resumes 30-minute polling', async t => {
  let now = Date.parse('2026-11-18T08:00:00Z');
  let attempts = 0;
  const server = createAppServer({ dbPath: ':memory:', startPoller: false, now: () => now,
    readQuota: async () => ++attempts === 1
      ? { state: 'error', reason: 'upstream_timeout', pools: [] }
      : { state: 'connected', pools: [{ poolId: 'gemini', weekly: { remaining: 93, resetsAt: now + 30 * 60 * 60_000 } }] },
    scanUsage: async () => ({ state: 'ready', sources: 1, failed: 0 }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const first = await server.pollOnce();
  assert.equal(first.nextQuotaCheck, now + 5 * 60_000);
  now = first.nextQuotaCheck;
  const recovered = await server.pollOnce();
  assert.equal(recovered.quota, 'connected');
  assert.equal(recovered.nextQuotaCheck, now + 30 * 60_000);

  const refreshRes = await fetch(`http://127.0.0.1:${server.address().port}/api/quota/refresh`, { method: 'POST' });
  assert.equal(refreshRes.status, 200);
  const refreshBody = await refreshRes.json();
  assert.equal(refreshBody.ok, true);
  assert.equal(refreshBody.status.quota, 'connected');

  const setRes = await fetch(`http://127.0.0.1:${server.address().port}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ quotaIntervalMinutes: 15 }),
  });
  assert.equal(setRes.status, 200);
  const setBody = await setRes.json();
  assert.equal(setBody.settings.quotaIntervalMinutes, 15);
  assert.equal(setBody.status.nextQuotaCheck, now + 15 * 60_000);
});

test('/api/hud combines quota pools, usage totals and local session telemetry', async t => {
  const now = Date.parse('2026-12-01T06:00:00Z');
  const server = createAppServer({
    dbPath: ':memory:', startPoller: false, now: () => now,
    readQuota: async () => ({
      state: 'connected',
      pools: [{ poolId: 'gemini', weekly: { remaining: 94, resetsAt: now + 86_400_000 }, short: { remaining: 98, resetsAt: now + 3600_000 } }],
    }),
    scanUsage: async save => {
      save('local', [{ id: 'c1', at: now, poolId: 'gemini', model: 'gemini-4-hydrogen', exactTime: 1,
        input: 4000, cached: 50000, output: 600, thinking: 300 }], true);
      return { state: 'ready', sources: 1, failed: 0 };
    },
    readSession: async () => ({
      sessionId: 'abc',
      model: 'gemini-4-hydrogen',
      modelLabel: 'Gemini 4 Hydrogen (High)',
      contextUsed: 204000,
      contextLimit: 512000,
      contextPct: 39.8,
      streamingTps: 312.5,
      tps: 120.4,
      ttftSec: 4.5,
      streamingSec: 2.8,
      outputTokens: 875,
      sessionTokens: 54900,
      updatedAt: now,
    }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await server.pollOnce();
  const base = `http://127.0.0.1:${server.address().port}`;
  const hud = await fetch(`${base}/api/hud`).then(r => r.json());
  assert.equal(hud.pools[0].quota.weekly_remaining, 94);
  assert.equal(hud.usage.weekTokens, 54900);
  assert.equal(hud.usage.totalTokens, 54900);
  assert.equal(hud.session.contextPct, 39.8);
  assert.equal(hud.session.streamingTps, 312.5);
  assert.equal((await fetch(`${base}/api/hud`, { headers: { Origin: 'https://evil.example' } })).status, 403);
});
