import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { POOLS, classifyModel } from './core.mjs';
import { runParseAntigravity } from './vendor/antigravity-parser.mjs';

const desktopRoot = join(homedir(), '.gemini', 'antigravity');

export function parseQuotaSummary(body) {
  const buckets = (body?.response?.groups ?? []).flatMap(group => group.buckets ?? []);
  return POOLS.flatMap(pool => {
    const read = bucketId => {
      const bucket = buckets.find(item => item.bucketId === bucketId);
      const remaining = bucket?.remainingFraction;
      if (bucket?.disabled || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) return null;
      const reset = Date.parse(bucket.resetTime);
      return { remaining: Math.round(remaining * 1e8) / 1e6, resetsAt: Number.isFinite(reset) ? reset : null };
    };
    const weekly = read(pool.weeklyBucket);
    const short = pool.shortBucket ? read(pool.shortBucket) : null;
    return weekly || short ? [{ poolId: pool.id, weekly, short }] : [];
  });
}

export async function readQuotaSummary(root = desktopRoot) {
  const dir = join(root, 'daemon');
  const entries = await readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = await Promise.all(entries.filter(name => /^hub_\d+\.json$/.test(name)).map(async name => {
    const file = join(dir, name);
    return { file, name, time: (await stat(file).catch(() => null))?.mtimeMs ?? 0 };
  }));
  let reason = null;
  for (const file of files.sort((a, b) => b.time - a.time)) {
    let hub;
    try {
      hub = JSON.parse(await readFile(file.file, 'utf8'));
      const { pid, httpPort, csrfToken } = hub;
      if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isSafeInteger(httpPort) || httpPort < 1 || httpPort > 65535
        || file.name !== `hub_${httpPort}.json` || typeof csrfToken !== 'string' || !csrfToken) continue;
      process.kill(pid, 0);
    } catch {
      continue;
    }

    try {
      const url = `http://127.0.0.1:${hub.httpPort}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`;
      const res = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
        headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-codeium-csrf-token': hub.csrfToken },
        body: JSON.stringify({ forceRefresh: true }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => null);
        const message = typeof error?.message === 'string' ? error.message : '';
        reason = /context cancel|deadline exceeded|timed? out/i.test(message) ? 'upstream_timeout' : 'desktop_error';
        if (error?.code && res.status !== 404) return { state: 'error', reason, pools: [] };
        continue; // A stale hub file can point at another process's port.
      }
      const pools = parseQuotaSummary(await res.json());
      return { state: pools.length ? 'connected' : 'no_quota', pools };
    } catch (error) {
      if (error.name === 'TimeoutError') return { state: 'error', reason: 'desktop_timeout', pools: [] };
      if (error.cause?.code !== 'ECONNREFUSED') reason ??= 'desktop_error';
    }
  }
  return { state: reason ? 'error' : 'offline', reason, pools: [] };
}

function parseConversation(file, mtime) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 700; BEGIN;');
    // node:sqlite returns BLOBs as Uint8Array, and the shared parser expects Buffer.
    const reader = { prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        get: (...args) => stmt.get(...args),
        all: (...args) => stmt.all(...args).map(row => {
          for (const key of ['data', 'metadata']) {
            if (row[key] instanceof Uint8Array) row[key] = Buffer.from(row[key]);
          }
          return row;
        }),
      };
    } };
    const result = runParseAntigravity(reader, {
      dbPath: file, device: 'local', deviceInstanceId: 'antigravity-quota-auditor',
      now: Date.now(), fallbackTs: mtime, startIndex: 0,
    });
    if (result.errors.length && !result.records.length) return null;
    return {
      complete: result.errors.length === 0,
      records: result.records.filter(row => Number.isFinite(row.ts)).map(row => ({
        id: row.id, model: row.model, poolId: classifyModel(row.model), at: row.ts,
        exactTime: row.exactTimestamp ? 1 : 0,
        input: row.inputTokens, cached: row.cacheReadTokens + row.cacheWriteTokens,
        output: row.outputTokens, thinking: row.thinkingTokens,
      })),
    };
  } finally {
    db.close();
  }
}

export function createUsageScanner(root = desktopRoot) {
  const dir = join(root, 'conversations');
  const fingerprints = new Map();
  return async function scanUsage(save) {
    const files = await readdir(dir, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    let failed = 0;
    let sources = 0;
    for (const entry of files) {
      if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
      sources++;
      const file = join(dir, entry.name);
      try {
        const info = await stat(file);
        const wal = await stat(`${file}-wal`).catch(() => null);
        const fingerprint = `${info.mtimeMs}:${info.size}:${wal?.mtimeMs}:${wal?.size}`;
        if (fingerprints.get(file) === fingerprint) continue;
        const parsed = parseConversation(file, info.mtimeMs);
        if (!parsed) {
          failed++;
          continue;
        }
        save(entry.name, parsed.records, parsed.complete);
        if (parsed.complete) fingerprints.set(file, fingerprint);
        else failed++;
      } catch {
        failed++;
      }
    }
    return { sources, failed, state: !sources ? 'no_logs' : failed ? 'partial' : 'ready' };
  };
}
