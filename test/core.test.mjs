import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSample, classifyModel, DAY, getWeek, HOUR, SAMPLE_WINDOW } from '../src/core.mjs';
import { createDatabase, dashboard, history, saveCalls, savePoints, updateSamples } from '../src/db.mjs';
import { parseQuotaSummary } from '../src/sources.mjs';

test('official weekly and 5-hour buckets stay independent and explicit zero is preserved', () => {
  const resetTime = '2026-11-25T00:00:00Z';
  const buckets = [
    { bucketId: 'gemini-weekly', remainingFraction: .95, resetTime },
    { bucketId: 'gemini-5h', remainingFraction: .55, resetTime },
    { bucketId: 'gemini-argon-wtu-weekly', remainingFraction: 1, resetTime },
    { bucketId: '3p-weekly', remainingFraction: 0, resetTime },
    { bucketId: '3p-5h', disabled: true, remainingFraction: 1, resetTime },
  ];
  const result = parseQuotaSummary({ response: { groups: [{ buckets }] } });
  assert.deepEqual(result.map(p => [p.poolId, p.weekly?.remaining, p.short?.remaining]), [
    ['gemini', 95, 55], ['argon', 100, undefined], ['partners', 0, undefined],
  ]);
  assert.equal(classifyModel('Gemini 4 Hydrogen (High)'), 'gemini');
  assert.equal(classifyModel('gemini-3.8-flash'), 'gemini');
  assert.equal(classifyModel('Gemini 4 Argon (Medium)'), 'argon');
  assert.equal(classifyModel('gpt-oss-120b'), 'partners');
  assert.equal(classifyModel('Orchestrator (Argon)'), null);
});

test('samples require continuous polling, a single weekly window and dated interior calls', () => {
  const base = Date.parse('2026-11-18T06:00:00Z');
  const reset = base + DAY;
  const sampleTime = base + SAMPLE_WINDOW * 2;
  const points = Array.from({ length: 19 }, (_, index) => ({
    at: base + index * 30_000, week_key: '2026-W47', weekly_reset: reset, weekly_remaining: index < 9 ? 90 : 89,
  }));
  const call = {
    at: base + 4 * 60_000, pool_id: 'gemini', exact_time: 1, total_tokens: 20_000,
    cached_tokens: 8000, output_tokens: 1000, thinking_tokens: 500, model: 'gemini-4-hydrogen',
  };
  assert.equal(buildSample(points, [call], sampleTime).tokens, 20_000);
  assert.equal(buildSample(points, [{ ...call, at: base + 1000 }], sampleTime), null);
  assert.equal(buildSample(points, [{ ...call, exact_time: 0 }], sampleTime), null);
  assert.equal(buildSample(points, [{ ...call, pool_id: null }], sampleTime), null);
  assert.equal(buildSample(points.filter((_, index) => index < 7 || index > 10), [call], sampleTime), null);
  assert.equal(buildSample(points.map((p, i) => i < 9 ? p : { ...p, weekly_reset: reset + 1 }), [call], sampleTime), null);
});

test('weekly SQLite history records deduplicated call totals and independent drift directions', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const base = Date.parse('2026-11-18T06:00:00Z');
  const until = base + 60 * 60_000;

  for (const [id, model, oldTokens, newTokens] of [
    ['gemini', 'gemini-4-hydrogen', 10000, 15000],
    ['argon', 'gemini-4-argon', 10000, 6000],
  ]) {
    for (const [day, tokens] of [[base - 7 * DAY, oldTokens], [base, newTokens]]) {
      const rows = [];
      const reset = day + 2 * DAY;
      for (let n = 0; n < 3; n++) {
        const start = day + n * SAMPLE_WINDOW;
        const callId = `${id}/${start}`;
        rows.push({ id: callId, model, poolId: id, at: start + 4 * 60_000, exactTime: 1, input: tokens, cached: 0, output: 0, thinking: 0 });
        for (let tick = 0; tick < 20; tick++) {
          const remaining = 95 - n - (tick < 9 ? 0 : 1);
          savePoints(db, start + tick * 30_000, [{ poolId: id, weekly: { remaining, resetsAt: reset } }]);
        }
      }
      saveCalls(db, `${id}-${day}`, rows, true);
      saveCalls(db, `${id}-${day}`, rows, true);
    }
  }
  updateSamples(db, until, 180);
  const data = dashboard(db, until, {});
  assert.equal(data.pools[0].tokens.calls, 3);
  assert.equal(data.pools[0].tokens.total, 45000);
  assert.equal(data.pools[0].availableTokens, null);
  assert.deepEqual(data.pools.map(p => [p.calibration.status, p.calibration.change]), [['up', 50], ['down', -40], ['pending', null]]);
  const past = history(db, until, getWeek(base - 7 * DAY).key, 'argon');
  assert.equal(past.pools.length, 1);
  assert.equal(past.pools[0].tokens.total, 30000);
  assert.equal(past.samples.length, 3);
  assert.equal(past.changes.length, 3);
  assert.equal(history(db, until, getWeek(base).key, 'gemini').calls.length, 3);
});

test('dashboard counts precise calls from each quota reset and preserves the calendar week in history', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const reset = Date.parse('2026-11-18T00:58:34Z');
  const nextReset = reset + 7 * DAY;
  const snapshot = reset + 60 * 60_000;
  const now = snapshot + 30 * 60_000;

  saveCalls(db, 'source', [
    ['before', reset - 1, 1, 9200], ['boundary', reset, 1, 1200],
    ['after-snapshot', snapshot + 1, 1, 2300], ['approximate', reset + 10, 0, 200],
  ].map(([id, at, exactTime, input]) => ({ id, at, exactTime, input, model: 'gemini-4-hydrogen', poolId: 'gemini',
    cached: 0, output: 0, thinking: 0 })), true);
  savePoints(db, snapshot, [
    { poolId: 'gemini', weekly: { remaining: 95, resetsAt: nextReset }, short: { remaining: 88, resetsAt: now - 1 } },
    { poolId: 'argon', weekly: { remaining: 100, resetsAt: snapshot + 7 * DAY } },
  ]);
  const [gemini, argon] = dashboard(db, now, {}).pools;
  assert.deepEqual(gemini.cycle, { start: reset, end: nextReset });
  assert.equal(gemini.cycleTokens.calls, 2);
  assert.equal(gemini.cycleTokens.total, 3500);
  assert.equal(gemini.shortExpired, true);
  assert.equal(argon.cycleTokens, null);
  assert.equal(history(db, now, getWeek(now).key, 'gemini').pools[0].tokens.total, 12900);

  const expired = dashboard(db, nextReset, {}).pools[0];
  assert.equal(expired.weeklyExpired, true);
  assert.equal(expired.cycleTokens, null);
  assert.equal(expired.quota.weekly_remaining, 95);
});

test('pairs 89-minute and five-hour readings but excludes a seven-hour gap', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const from = Date.parse('2026-11-18T03:55:00Z');
  const end = from + 5 * DAY;
  const recovery = 89 * 60_000;
  for (const [elapsed, remaining] of [[0, 98], [recovery, 97], [recovery + 5 * HOUR, 96], [recovery + 12 * HOUR, 95]]) {
    savePoints(db, from + elapsed, [{ poolId: 'gemini', weekly: { remaining, resetsAt: end } }]);
  }
  saveCalls(db, 'sample', [HOUR / 2, recovery + HOUR, recovery + 7 * HOUR].map((elapsed, i) => ({ id: `call-${i}`, model: 'gemini-4-hydrogen', poolId: 'gemini',
    at: from + elapsed, exactTime: 1, input: 8000, cached: 2000, output: 0, thinking: 0 })), true);

  const now = from + recovery + 13 * HOUR;
  updateSamples(db, now, 24);
  const { samples, changes } = history(db, now, getWeek(now).key, 'gemini');
  assert.equal(samples.length, 2);
  assert.equal(samples[0].delta_pct, 1);
  assert.equal(samples[0].tokens, 10000);
  assert.deepEqual(changes.map(row => [row.contiguous, row.interval_tokens]), [[false, undefined], [true, 10000], [true, 10000]]);
});

test('available Tokens use the same cycle through the quota snapshot and require enough usage', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const reset = Date.parse('2026-11-18T00:58:34Z');
  const end = reset + 7 * DAY;
  const snapshot = reset + HOUR;
  const now = snapshot + HOUR;
  const call = (id, at, input, exactTime = 1) => ({ id: String(id), at, input, exactTime, cached: 9 * input,
    output: 0, thinking: 0, model: 'gemini-4-hydrogen', poolId: 'gemini' });
  const calls = Array.from({ length: 10 }, (_, i) => call(i, reset + i, 1000));
  saveCalls(db, 'test', [...calls, call('old', reset - 1, 50_000), call('recent', snapshot + 1, 50_000),
    call('approx', reset + 1, 50_000, 0)], true);
  const check = () => dashboard(db, now, { usage: 'ready' }).pools[0];
  const point = remaining => savePoints(db, snapshot, [{ poolId: 'gemini', weekly: { remaining, resetsAt: end } }]);
  point(99.8);
  assert.equal(check().availableTokens, null);
  point(95);
  assert.deepEqual(check().estimate, { available: 1_900_000, observedTokens: 100_000, observedCalls: 10, usedPercent: 5, at: snapshot });
  assert.equal(check().cycleTokens.total, 600_000);
  assert.equal(dashboard(db, now, { usage: 'partial' }).pools[0].availableTokens, null);
  saveCalls(db, 'test', calls.slice(0, 9), true);
  assert.equal(check().availableTokens, null);
});
