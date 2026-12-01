import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildSample, DAY, HOUR, getQuotaCycle, getWeek, isQuotaSampleInterval, MAX_QUOTA_SAMPLE_GAP, POOLS, SAMPLE_WINDOW, summarizeCalibration } from './core.mjs';

export function createDatabase(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS monitor_calls (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, pool_id TEXT, model TEXT NOT NULL,
      at INTEGER NOT NULL, week_key TEXT NOT NULL, exact_time INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL, cached_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
      thinking_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS monitor_calls_by_source ON monitor_calls (source);
    CREATE INDEX IF NOT EXISTS monitor_calls_by_time ON monitor_calls (at, pool_id);
    CREATE INDEX IF NOT EXISTS monitor_calls_by_week ON monitor_calls (week_key, pool_id);
    CREATE TABLE IF NOT EXISTS monitor_points (
      pool_id TEXT NOT NULL, at INTEGER NOT NULL, week_key TEXT NOT NULL,
      weekly_remaining REAL, weekly_reset INTEGER, short_remaining REAL, short_reset INTEGER,
      PRIMARY KEY (pool_id, at)
    );
    CREATE INDEX IF NOT EXISTS monitor_points_by_week ON monitor_points (week_key, pool_id, at);
    CREATE INDEX IF NOT EXISTS monitor_points_by_time ON monitor_points (at);
    CREATE TABLE IF NOT EXISTS monitor_samples (
      pool_id TEXT NOT NULL, block INTEGER NOT NULL, week_key TEXT NOT NULL, weekly_reset INTEGER NOT NULL,
      tokens INTEGER NOT NULL, delta_pct REAL NOT NULL, cohort TEXT, calls INTEGER NOT NULL,
      from_at INTEGER NOT NULL, to_at INTEGER NOT NULL, PRIMARY KEY (pool_id, block)
    );
    CREATE INDEX IF NOT EXISTS monitor_samples_by_week ON monitor_samples (week_key, pool_id);
  `);
  return db;
}

function transaction(db, write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    write();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function saveCalls(db, source, records, complete) {
  transaction(db, () => {
    if (complete) db.prepare('DELETE FROM monitor_calls WHERE source = ?').run(source);
    const insert = db.prepare('INSERT OR REPLACE INTO monitor_calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const row of records) {
      const total = row.input + row.cached + row.output + row.thinking;
      if (total <= 0) continue;
      insert.run(row.id, source, row.poolId, row.model, row.at, getWeek(row.at).key, row.exactTime,
        row.input, row.cached, row.output, row.thinking, total);
    }
  });
}

export function savePoints(db, at, pools) {
  const insert = db.prepare('INSERT OR REPLACE INTO monitor_points VALUES (?, ?, ?, ?, ?, ?, ?)');
  const week = getWeek(at).key;
  transaction(db, () => {
    for (const { poolId, weekly, short } of pools) {
      insert.run(poolId, at, week, weekly?.remaining ?? null, weekly?.resetsAt ?? null,
        short?.remaining ?? null, short?.resetsAt ?? null);
    }
  });
}

export function updateSamples(db, now, hours = 12) {
  const since = Math.floor((now - hours * HOUR) / SAMPLE_WINDOW) * SAMPLE_WINDOW;
  const through = Math.floor((now - SAMPLE_WINDOW) / SAMPLE_WINDOW) * SAMPLE_WINDOW;
  const recent = db.prepare(`SELECT * FROM monitor_points WHERE weekly_remaining IS NOT NULL
    AND at >= ? AND at < ? ORDER BY pool_id, at`).all(since, through);
  const blocks = new Map();
  const sparse = [];
  const previous = new Map();
  for (const point of recent) {
    const block = Math.floor(point.at / SAMPLE_WINDOW) * SAMPLE_WINDOW;
    const key = `${point.pool_id}/${block}`;
    if (!blocks.has(key)) blocks.set(key, { pool: point.pool_id, block, points: [] });
    blocks.get(key).points.push(point);
    const prior = previous.get(point.pool_id);
    if (prior && isQuotaSampleInterval(point.at - prior.at)) {
      sparse.push({ pool: point.pool_id, block: prior.at, points: [prior, point], maxGap: MAX_QUOTA_SAMPLE_GAP });
    }
    previous.set(point.pool_id, point);
  }

  const calls = db.prepare(`SELECT * FROM monitor_calls WHERE (pool_id = ? OR pool_id IS NULL)
    AND at >= ? AND at <= ? ORDER BY at`);
  const clear = db.prepare('DELETE FROM monitor_samples WHERE block >= ? AND block < ?');
  const save = db.prepare('INSERT INTO monitor_samples VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  transaction(db, () => {
    clear.run(since, through);
    const dense = [...blocks.values()].filter(item => item.points.length >= 6);
    for (const { pool, block, points, maxGap } of [...dense, ...sparse]) {
      const first = points[0];
      const last = points.at(-1);
      if (first.weekly_remaining - last.weekly_remaining < 0.02) continue;
      const sample = buildSample(points, calls.all(pool, first.at - 25_000, last.at + 25_000), now, maxGap);
      if (sample) save.run(pool, block, sample.week, sample.reset, sample.tokens, sample.delta, sample.cohort, sample.calls, sample.from, sample.to);
    }
  });
}

function tokenTotals(db, poolId, period) {
  const range = typeof period === 'string' ? 'week_key = ?' : 'at >= ? AND at <= ? AND exact_time = 1';
  const values = typeof period === 'string' ? [period] : [period.start, period.end];
  return db.prepare(`SELECT COUNT(*) calls, COALESCE(SUM(total_tokens), 0) total,
    COALESCE(SUM(input_tokens), 0) input, COALESCE(SUM(cached_tokens), 0) cached,
    COALESCE(SUM(output_tokens), 0) output, COALESCE(SUM(thinking_tokens), 0) thinking,
    COALESCE(SUM(CASE WHEN exact_time = 0 THEN 1 ELSE 0 END), 0) approx_timestamps
    FROM monitor_calls WHERE pool_id = ? AND ${range}`).get(poolId, ...values);
}

function estimateAvailableTokens(db, poolId, cycle, quota, usageReady) {
  if (!cycle || !usageReady) return null;
  const usedPercent = 100 - quota.weekly_remaining;
  if (usedPercent < 1) return null;

  const observed = tokenTotals(db, poolId, { start: cycle.start, end: quota.at });
  if (observed.calls < 10 || observed.total <= 0) return null;
  return {
    available: Math.round(observed.total / usedPercent * quota.weekly_remaining),
    observedTokens: observed.total,
    observedCalls: observed.calls,
    usedPercent,
    at: quota.at,
  };
}

function readQuota(db, id, week) {
  return db.prepare('SELECT * FROM monitor_points WHERE pool_id = ? AND week_key = ? ORDER BY at DESC LIMIT 1').get(id, week) ?? null;
}

function poolSummary(db, pool, week, quota, earliest, now, usageReady) {
  const samples = db.prepare('SELECT * FROM monitor_samples WHERE pool_id = ? AND week_key BETWEEN ? AND ? ORDER BY block')
    .all(pool.id, earliest, week);
  const isDashboard = now !== undefined;
  const cycle = isDashboard ? getQuotaCycle(quota, now) : null;
  const calibration = summarizeCalibration(samples, week, isDashboard ? cycle?.end : quota?.weekly_reset, isDashboard);
  const remaining = quota?.weekly_remaining ?? null;
  const estimate = estimateAvailableTokens(db, pool.id, cycle, quota, usageReady);
  return {
    ...pool, quota, tokens: tokenTotals(db, pool.id, week), calibration,
    ...(isDashboard ? {
      cycle, cycleTokens: cycle ? tokenTotals(db, pool.id, { start: cycle.start, end: now }) : null,
      estimate,
      weeklyExpired: Number.isFinite(quota?.weekly_reset) && quota.weekly_reset <= now,
      shortExpired: Number.isFinite(quota?.short_reset) && quota.short_reset <= now,
    } : {}),
    availableTokens: isDashboard ? estimate?.available ?? null
      : remaining === null || calibration.tokensPerPct === null ? null : Math.round(remaining * calibration.tokensPerPct),
  };
}

export function dashboard(db, now, status) {
  const week = getWeek(now);
  const earliest = getWeek(week.start - 28 * DAY).key;
  const pools = POOLS.map(pool => {
    const point = db.prepare('SELECT * FROM monitor_points WHERE pool_id = ? ORDER BY at DESC LIMIT 1').get(pool.id) ?? null;
    return poolSummary(db, pool, week.key, point, earliest, now, status.usage === 'ready');
  });
  return { week, pools, status };
}

export function hudSummary(db, now, status) {
  const base = dashboard(db, now, status);
  const weekTokens = db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS total FROM monitor_calls WHERE week_key = ?').get(base.week.key).total;
  const totalTokens = db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS total FROM monitor_calls').get().total;
  return { ...base, usage: { weekTokens, totalTokens } };
}

export function history(db, now, requestedWeek, filterPool) {
  const current = getWeek(now);
  const weeks = db.prepare(`SELECT week_key FROM monitor_points UNION SELECT week_key FROM monitor_calls
    ORDER BY week_key DESC`).all().map(row => row.week_key);
  if (!weeks.includes(current.key)) weeks.unshift(current.key);
  const week = weeks.includes(requestedWeek) ? requestedWeek : current.key;
  const selected = POOLS.filter(pool => !filterPool || pool.id === filterPool);
  const pools = selected.map(pool => poolSummary(db, pool, week, readQuota(db, pool.id, week), weeks[weeks.indexOf(week) + 4] ?? weeks.at(-1)));
  const filter = filterPool ? 'AND pool_id = ?' : '';
  const params = filterPool ? [week, filterPool] : [week];
  const samples = db.prepare(`SELECT * FROM monitor_samples WHERE week_key = ? ${filter} ORDER BY from_at DESC LIMIT 100`).all(...params);
  const calls = db.prepare(`SELECT at, model, pool_id, total_tokens, exact_time FROM monitor_calls WHERE week_key = ? ${filter}
    ORDER BY at DESC LIMIT 100`).all(...params);
  const changes = db.prepare(`WITH points AS (
    SELECT *, LAG(weekly_remaining) OVER w AS before, LAG(weekly_reset) OVER w AS prior_reset, LAG(at) OVER w AS prior_at
    FROM monitor_points WHERE week_key = ? AND weekly_remaining IS NOT NULL ${filter}
    WINDOW w AS (PARTITION BY pool_id ORDER BY at)
  ) SELECT pool_id, at, prior_at, before, weekly_remaining, weekly_reset, prior_reset
    FROM points WHERE before IS NOT NULL AND (ABS(weekly_remaining - before) >= 0.002 OR weekly_reset IS NOT prior_reset AND before < 99.998)
    ORDER BY at DESC LIMIT 100`).all(...params);
  const intervalTokens = db.prepare(`SELECT SUM(total_tokens) AS tokens FROM monitor_calls
    WHERE pool_id = ? AND exact_time = 1 AND at > ? AND at <= ?`);
  for (const change of changes) {
    const elapsed = change.at - change.prior_at;
    change.contiguous = elapsed <= 95_000 || isQuotaSampleInterval(elapsed);
    if (change.weekly_reset === change.prior_reset && change.contiguous && change.weekly_remaining < change.before) {
      change.interval_tokens = intervalTokens.get(change.pool_id, change.prior_at, change.at).tokens;
    }
  }
  return { week, weeks, pools, samples, calls, changes };
}
