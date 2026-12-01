import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLiveSessionReader, parseChatModelTelemetry } from '../src/live-session.mjs';

function varint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function fieldVarint(id, val) {
  return Buffer.concat([varint((id << 3) | 0), varint(val)]);
}

function fieldBytes(id, payload) {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  return Buffer.concat([varint((id << 3) | 2), varint(buf.length), buf]);
}

function buildSyntheticGenMetadata({ input = 4000, cacheRead = 200000, output = 600, thinking = 300, contextUsed = 204002, contextLimit = 512000, ttftSec = 4, ttftNanos = 500_000_000, streamSec = 2, streamNanos = 500_000_000 } = {}) {
  const usage = Buffer.concat([
    fieldVarint(1, 1525),
    fieldVarint(2, input),
    fieldVarint(3, output + thinking),
    fieldVarint(5, cacheRead),
    fieldVarint(9, thinking),
    fieldVarint(10, output),
  ]);
  const ctxInner = Buffer.concat([fieldVarint(1, contextUsed), fieldVarint(4, contextLimit)]);
  const ctxOuter = fieldBytes(10, ctxInner);
  const ttft = Buffer.concat([fieldVarint(1, ttftSec), fieldVarint(2, ttftNanos)]);
  const stream = Buffer.concat([fieldVarint(1, streamSec), fieldVarint(2, streamNanos)]);
  const chatModel = Buffer.concat([
    fieldVarint(3, 1525),
    fieldBytes(4, usage),
    fieldBytes(9, ctxOuter),
    fieldBytes(11, ttft),
    fieldBytes(12, stream),
    fieldBytes(19, 'gemini-4-hydrogen'),
    fieldBytes(21, 'Gemini 4 Hydrogen (High)'),
  ]);
  return fieldBytes(1, chatModel);
}

test('parseChatModelTelemetry extracts context budget, timing and streaming tok/s', () => {
  const blob = buildSyntheticGenMetadata();
  const parsed = parseChatModelTelemetry(blob);
  assert.equal(parsed.model, 'gemini-4-hydrogen');
  assert.equal(parsed.modelLabel, 'Gemini 4 Hydrogen (High)');
  assert.equal(parsed.contextUsed, 204002);
  assert.equal(parsed.contextLimit, 512000);
  assert.equal(parsed.contextPct, 39.8);
  assert.equal(parsed.outputTokens, 900);
  assert.equal(parsed.ttftSec, 4.5);
  assert.equal(parsed.streamingSec, 2.5);
  assert.equal(parsed.streamingTps, 360);
  assert.equal(parsed.tps, 128.6);
  assert.equal(parsed.totalTokens, 204900);
});

test('createLiveSessionReader reads newest conversation sqlite database in read-only mode', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ag-live-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const convDir = join(root, 'conversations');
  mkdirSync(convDir, { recursive: true });
  const dbPath = join(convDir, 'session-123.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
  const insert = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
  insert.run(0, buildSyntheticGenMetadata({ input: 1000, cacheRead: 10000, output: 200, thinking: 100, contextUsed: 11000, streamSec: 1, streamNanos: 0 }));
  insert.run(1, buildSyntheticGenMetadata({ input: 2000, cacheRead: 40000, output: 500, thinking: 250, contextUsed: 42000, streamSec: 2, streamNanos: 0 }));
  db.close();

  const read = createLiveSessionReader(root);
  const res = await read();
  assert.equal(res.sessionId, 'session-123');
  assert.equal(res.contextUsed, 42000);
  assert.equal(res.contextLimit, 512000);
  assert.equal(res.streamingTps, 375);
  assert.equal(res.sessionTokens, 11300 + 42750);
});
