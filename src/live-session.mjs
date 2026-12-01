import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DESKTOP_ROOT = join(homedir(), '.gemini', 'antigravity');
const MAX_CANDIDATE_DBS = 5;
const MAX_GEN_SCAN = 12;

function readVarint(buf, offset) {
  let val = 0n;
  let shift = 0n;
  let i = offset;
  while (i < buf.length) {
    const byte = BigInt(buf[i++]);
    val |= (byte & 0x7fn) << shift;
    if ((byte & 0x80n) === 0n) return { val, next: i };
    shift += 7n;
    if (shift > 63n) break;
  }
  throw new Error('Truncated protobuf varint');
}

function skipField(buf, offset, wire) {
  if (wire === 0) return readVarint(buf, offset).next;
  if (wire === 1) return offset + 8;
  if (wire === 5) return offset + 4;
  if (wire === 2) {
    const { val, next } = readVarint(buf, offset);
    return next + Number(val);
  }
  throw new Error(`Unsupported protobuf wire type: ${wire}`);
}

function iterateFields(buf, visitor) {
  let i = 0;
  while (i < buf.length) {
    const { val: tag, next } = readVarint(buf, i);
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    i = next;
    if (wire === 2) {
      const { val: len, next: bodyStart } = readVarint(buf, i);
      const bodyEnd = bodyStart + Number(len);
      if (bodyEnd > buf.length) throw new Error('Truncated length-delimited field');
      visitor(field, wire, buf.subarray(bodyStart, bodyEnd));
      i = bodyEnd;
    } else if (wire === 0) {
      const { val, next: valEnd } = readVarint(buf, i);
      visitor(field, wire, val);
      i = valEnd;
    } else {
      i = skipField(buf, i, wire);
    }
  }
}

function parseDurationSec(buf) {
  if (!buf || !buf.length) return null;
  let seconds = 0;
  let nanos = 0;
  iterateFields(buf, (field, wire, value) => {
    if (wire !== 0) return;
    if (field === 1) seconds = Number(BigInt.asIntN(64, value));
    else if (field === 2) nanos = Number(BigInt.asIntN(32, value));
  });
  const total = seconds + nanos / 1e9;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function parseUsageMessage(buf) {
  let inputTokens = 0;
  let totalOutputTokens = 0;
  let cacheWriteTokens = 0;
  let cacheReadTokens = 0;
  let thinkingTokens = 0;
  let visibleOutputTokens = 0;
  iterateFields(buf, (field, wire, value) => {
    if (wire !== 0) return;
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    if (field === 2) inputTokens = num;
    else if (field === 3) totalOutputTokens = num;
    else if (field === 4) cacheWriteTokens = num;
    else if (field === 5) cacheReadTokens = num;
    else if (field === 9) thinkingTokens = num;
    else if (field === 10) visibleOutputTokens = num;
  });
  const outputTokens = Math.max(totalOutputTokens, visibleOutputTokens + thinkingTokens);
  return { inputTokens, cacheWriteTokens, cacheReadTokens, thinkingTokens, outputTokens };
}

function parseContextBudget(buf) {
  let contextUsed = null;
  let contextLimit = null;
  iterateFields(buf, (field, wire, value) => {
    if (field !== 10 || wire !== 2) return;
    iterateFields(value, (subField, subWire, subVal) => {
      if (subWire !== 0) return;
      const num = Number(subVal);
      if (subField === 1 && num > 0) contextUsed = num;
      else if (subField === 4 && num > 0) contextLimit = num;
    });
  });
  return { contextUsed, contextLimit };
}

function inferDefaultContextLimit(modelSlug, modelLabel) {
  const name = `${modelSlug ?? ''} ${modelLabel ?? ''}`.toLowerCase();
  if (name.includes('claude')) return 200_000;
  if (name.includes('gpt-oss')) return 128_000;
  if (name.includes('gemini-4')) return 512_000;
  if (name.includes('gemini')) return 1_000_000;
  return null;
}

/**
 * Parses model telemetry (context budget, token counts, TTFT, streaming duration)
 * from a single Antigravity `gen_metadata.data` protobuf payload.
 */
export function parseChatModelTelemetry(data) {
  if (!data || !data.length) return null;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  let chatModelBuf = null;
  try {
    iterateFields(buf, (field, wire, value) => {
      if (field === 1 && wire === 2) chatModelBuf = value;
    });
  } catch {
    return null;
  }
  if (!chatModelBuf) return null;

  let modelSlug = null;
  let modelLabel = null;
  let usage = null;
  let budget = { contextUsed: null, contextLimit: null };
  let ttftSec = null;
  let streamingSec = null;

  try {
    iterateFields(chatModelBuf, (field, wire, value) => {
      if (wire !== 2) return;
      if (field === 4) usage = parseUsageMessage(value);
      else if (field === 9) budget = parseContextBudget(value);
      else if (field === 11) ttftSec = parseDurationSec(value);
      else if (field === 12) streamingSec = parseDurationSec(value);
      else if (field === 19) modelSlug = value.toString('utf8').trim() || null;
      else if (field === 21) modelLabel = value.toString('utf8').trim() || null;
    });
  } catch {
    return null;
  }

  if (!usage && budget.contextUsed == null && !modelSlug && !modelLabel) return null;

  const totalTokens = usage
    ? usage.inputTokens + usage.cacheWriteTokens + usage.cacheReadTokens + usage.outputTokens
    : 0;
  const contextUsed = budget.contextUsed ?? (usage ? usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens : null);
  const contextLimit = budget.contextLimit ?? inferDefaultContextLimit(modelSlug, modelLabel);
  const contextPct = contextUsed != null && contextLimit > 0
    ? Math.min(100, Number(((contextUsed / contextLimit) * 100).toFixed(1)))
    : null;

  const outputTokens = usage?.outputTokens ?? 0;
  const durationSec = ttftSec != null && streamingSec != null ? ttftSec + streamingSec : (ttftSec ?? streamingSec ?? null);
  const streamingTps = outputTokens > 0 && streamingSec != null && streamingSec >= 0.05
    ? Number((outputTokens / streamingSec).toFixed(1))
    : null;
  const tps = outputTokens > 0 && durationSec != null && durationSec > 0
    ? Number((outputTokens / durationSec).toFixed(1))
    : null;

  return {
    model: modelSlug,
    modelLabel: modelLabel ?? modelSlug,
    contextUsed,
    contextLimit,
    contextPct,
    outputTokens,
    totalTokens,
    ttftSec: ttftSec != null ? Number(ttftSec.toFixed(2)) : null,
    streamingSec: streamingSec != null ? Number(streamingSec.toFixed(2)) : null,
    streamingTps,
    tps,
  };
}

function readDbSessionTelemetry(dbPath, updatedAt) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 500; BEGIN;');
    const hasGen = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_metadata'").get();
    if (!hasGen) return null;

    const rows = db.prepare(`SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT ${MAX_GEN_SCAN}`).all();
    let latest = null;
    let speedSample = null;
    let contextSample = null;
    for (const row of rows) {
      const parsed = parseChatModelTelemetry(row.data);
      if (!parsed) continue;
      if (!latest) latest = parsed;
      if (!contextSample && parsed.contextUsed != null) contextSample = parsed;
      if (!speedSample && (parsed.streamingTps != null || parsed.tps != null)) speedSample = parsed;
      if (latest && contextSample && speedSample) break;
    }
    if (!latest) return null;

    const allRows = db.prepare('SELECT data FROM gen_metadata').all();
    let sessionTokens = 0;
    for (const row of allRows) {
      const parsed = parseChatModelTelemetry(row.data);
      if (parsed) sessionTokens += parsed.totalTokens;
    }

    const base = contextSample ?? latest;
    const speed = speedSample ?? latest;
    return {
      sessionId: dbPath.split(/[\\/]/).pop().replace(/\.db$/i, ''),
      model: base.model ?? speed.model,
      modelLabel: base.modelLabel ?? speed.modelLabel,
      contextUsed: base.contextUsed,
      contextLimit: base.contextLimit,
      contextPct: base.contextPct,
      streamingTps: speed.streamingTps,
      tps: speed.tps,
      ttftSec: speed.ttftSec,
      streamingSec: speed.streamingSec,
      outputTokens: speed.outputTokens,
      sessionTokens,
      updatedAt,
    };
  } finally {
    db.close();
  }
}

/**
 * Creates a cached read-only reader for the most recently active local Antigravity conversation.
 */
export function createLiveSessionReader(root = DEFAULT_DESKTOP_ROOT) {
  const convDir = join(root, 'conversations');
  let cache = { key: null, value: null };

  return async function readLiveSession() {
    const entries = await readdir(convDir, { withFileTypes: true }).catch(err => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
      const fullPath = join(convDir, entry.name);
      const info = await stat(fullPath).catch(() => null);
      if (!info) continue;
      const walInfo = await stat(`${fullPath}-wal`).catch(() => null);
      const mtimeMs = Math.max(info.mtimeMs, walInfo?.mtimeMs ?? 0);
      const sigSize = info.size + (walInfo?.size ?? 0);
      candidates.push({ fullPath, mtimeMs, sigSize });
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const top = candidates.slice(0, MAX_CANDIDATE_DBS);
    if (!top.length) return null;

    const cacheKey = `${top[0].fullPath}:${top[0].mtimeMs}:${top[0].sigSize}`;
    if (cache.key === cacheKey && cache.value) return cache.value;

    for (const item of top) {
      try {
        const telemetry = readDbSessionTelemetry(item.fullPath, Math.round(item.mtimeMs));
        if (telemetry) {
          cache = { key: cacheKey, value: telemetry };
          return telemetry;
        }
      } catch {
        // Ignore transient SQLite locks and try next candidate.
      }
    }
    return cache.value;
  };
}

export const readLiveSession = createLiveSessionReader();
