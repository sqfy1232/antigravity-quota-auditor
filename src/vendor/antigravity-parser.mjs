// AIUsage Antigravity parser (MIT). See AIUSAGE-LICENSE.txt. Exposes timestamp provenance for quota matching.

// ../../../../AIUsage/source/packages/cli/src/commands/parse-antigravity.ts
import { basename } from "node:path";

// ../../../../AIUsage/source/packages/core/dist/index.js
import { createHash } from "crypto";
var MODEL_PROVIDER_MAP = [
  ["claude-", "anthropic"],
  ["gpt-", "openai"],
  ["o1-", "openai"],
  ["o3-", "openai"],
  ["o4-", "openai"],
  ["o-", "openai"],
  ["deepseek-", "deepseek"],
  ["gemini-", "google"],
  ["glm-", "zhipu"],
  ["mimo-", "xiaomi"],
  ["minimax-", "minimax"],
  ["kimi-", "moonshot"],
  ["hy4-", "tencent"],
  ["hunyuan-", "tencent"],
  ["grok-", "xai"],
  ["qianfan-", "baidu"],
  ["qwen", "alibaba"],
  ["qoder-", "qoder"],
  ["cursor-", "cursor"],
  ["zed-", "zed"],
  ["goose-", "goose"],
  ["kiro-", "kiro"],
  ["z-ai/", "zhipu"],
  ["accounts/fireworks/", "fireworks"],
  ["frank/", "zhipu"],
  ["nvidia/", "nvidia"],
  ["moonshotai/", "moonshot"],
  ["zai-org/", "zhipu"]
];
function inferProvider(model) {
  for (const [prefix, provider] of MODEL_PROVIDER_MAP) {
    if (model.startsWith(prefix)) return provider;
  }
  return "unknown";
}
var FALLBACK_RATE = 0.137;
var CACHE_TTL_MS = 24 * 60 * 60 * 1e3;
function convertToUSD(cny, rate) {
  return cny * rate;
}
var resolvedPriceCache = /* @__PURE__ */ new Map();
var PRICE_TABLE = {};
var PROVIDER_PREFIXES = [
  "accounts/fireworks/models/",
  "moonshotai/",
  "z-ai/",
  "zai-org/",
  "frank/",
  "nvidia/",
  "glink/",
  "antchat/"
];
function resolvePrice(model) {
  if (resolvedPriceCache.has(model)) return resolvedPriceCache.get(model);
  const price = resolvePriceFromTable(model, PRICE_TABLE);
  resolvedPriceCache.set(model, price);
  return price;
}
function resolvePriceFromTable(model, table) {
  if (table[model]) return table[model];
  let stripped = model;
  for (const prefix of PROVIDER_PREFIXES) {
    if (stripped.startsWith(prefix)) {
      stripped = stripped.slice(prefix.length);
      break;
    }
  }
  if (stripped !== model) {
    const lc = stripped.toLowerCase();
    if (table[lc]) return table[lc];
    if (table[stripped]) return table[stripped];
  }
  let bestPrefix = "";
  let bestEntry;
  const candidates = [model, stripped, stripped.toLowerCase()];
  for (const c of candidates) {
    for (const [prefix, entry] of Object.entries(table)) {
      if (c.startsWith(prefix) && prefix.length > bestPrefix.length) {
        bestPrefix = prefix;
        bestEntry = entry;
      }
    }
  }
  return bestEntry;
}
function calculateCost(model, tokens, exchangeRate, timestamp2) {
  const price = resolvePrice(model);
  return price ? calculateCostForPrice(price, tokens, exchangeRate, timestamp2) : 0;
}
function calculateCostForPrice(price, tokens, exchangeRate, timestamp2) {
  if (price.policy === "step-preview" && timestamp2 != null && timestamp2 < Date.UTC(2026, 9, 13, 16, 30)) {
    price = { ...price, cacheRead: 0.35 };
  }
  if (price.policy === "gemini-4-argon" && timestamp2 != null && timestamp2 >= Date.UTC(2026, 11, 1) || price.policy === "gemini-3.8-flash" && timestamp2 != null && timestamp2 >= Date.UTC(2027, 0, 1)) {
    price = {
      ...price,
      input: price.input * 2,
      output: price.output * 2,
      cacheRead: price.cacheRead == null ? void 0 : price.cacheRead * 2
    };
  }
  if (price.policy === "openai-long-context" && tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens > 272e3) {
    price = {
      ...price,
      input: price.input * 2,
      output: price.output * 1.5,
      cacheRead: price.cacheRead == null ? void 0 : price.cacheRead * 2,
      cacheWrite: price.cacheWrite == null ? void 0 : price.cacheWrite * 2
    };
  }
  if (price.policy === "deepseek-flash" && timestamp2 != null) {
    const date = new Date(timestamp2), day = date.getUTCDay(), hour = date.getUTCHours();
    const chinaDate = new Date(timestamp2 + 8 * 36e5).toISOString().slice(0, 10);
    const holiday = [["2026-01-01", "2026-01-03"], ["2026-02-15", "2026-02-23"], ["2026-04-04", "2026-04-06"], ["2026-05-01", "2026-05-05"], ["2026-06-19", "2026-06-21"], ["2026-09-25", "2026-09-27"], ["2026-10-01", "2026-10-07"]].some(([from, to]) => chinaDate >= from && chinaDate <= to);
    const peak = day >= 1 && day <= 5 && !holiday && (hour >= 1 && hour < 4 || hour >= 6 && hour < 10);
    if (!peak) price = {
      ...price,
      input: price.input / 2,
      output: price.output / 2,
      cacheRead: price.cacheRead == null ? void 0 : price.cacheRead / 2
    };
  }
  const inputCost = tokens.inputTokens / 1e6 * price.input;
  const outputCost = tokens.outputTokens / 1e6 * price.output;
  const cacheReadCost = tokens.cacheReadTokens / 1e6 * (price.cacheRead ?? 0);
  const cacheWriteCost = tokens.cacheWriteTokens / 1e6 * (price.cacheWrite ?? 0);
  const thinkingCost = tokens.thinkingTokens / 1e6 * price.output;
  const rawCost = inputCost + outputCost + cacheReadCost + cacheWriteCost + thinkingCost;
  return price.currency === "CNY" ? convertToUSD(rawCost, exchangeRate ?? FALLBACK_RATE) : rawCost;
}
function generateRecordId(deviceInstanceId, sourceFile, lineOffset) {
  const hash = createHash("sha256").update(deviceInstanceId + "\0" + sourceFile + "\0" + lineOffset).digest("hex");
  return hash.slice(0, 16);
}

// ../../../../AIUsage/source/packages/cli/src/commands/parse-antigravity.ts
var MAX_VARINT_BYTES = 10;
function readVarint(data, start) {
  let value = 0;
  let shift = 0;
  let offset = start;
  while (offset < data.length && offset - start < MAX_VARINT_BYTES) {
    const byte = data[offset++];
    value += (byte & 127) * 2 ** shift;
    if ((byte & 128) === 0) return { value, offset };
    shift += 7;
  }
  throw new Error("invalid protobuf varint");
}
function readFields(data) {
  const fields = [];
  let offset = 0;
  while (offset < data.length) {
    const key = readVarint(data, offset);
    const number = Math.floor(key.value / 8);
    const wireType = key.value % 8;
    if (number < 1) throw new Error("invalid protobuf field number");
    offset = key.offset;
    if (wireType === 0) {
      const parsed = readVarint(data, offset);
      fields.push({ number, wireType, value: parsed.value });
      offset = parsed.offset;
    } else if (wireType === 1) {
      if (offset + 8 > data.length) throw new Error("truncated protobuf fixed64");
      fields.push({ number, wireType, value: data.subarray(offset, offset + 8) });
      offset += 8;
    } else if (wireType === 2) {
      const size = readVarint(data, offset);
      const end = size.offset + size.value;
      if (end > data.length) throw new Error("truncated protobuf bytes");
      fields.push({ number, wireType, value: data.subarray(size.offset, end) });
      offset = end;
    } else if (wireType === 5) {
      if (offset + 4 > data.length) throw new Error("truncated protobuf fixed32");
      fields.push({ number, wireType, value: data.subarray(offset, offset + 4) });
      offset += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wireType}`);
    }
  }
  return fields;
}
function messages(fields, number) {
  return fields.filter((field) => field.number === number && field.wireType === 2 && Buffer.isBuffer(field.value)).map((field) => readFields(field.value));
}
function firstMessage(fields, number) {
  return messages(fields, number)[0] ?? [];
}
function firstVarint(fields, number) {
  const field = fields.find((candidate) => candidate.number === number && candidate.wireType === 0);
  return field && typeof field.value === "number" ? field.value : void 0;
}
function firstString(fields, numbers) {
  for (const number of numbers) {
    const field = fields.find((candidate) => candidate.number === number && candidate.wireType === 2);
    if (!field || !Buffer.isBuffer(field.value)) continue;
    const value = field.value.toString("utf8").trim();
    if (value) return value;
  }
  return void 0;
}
function repeatedVarints(fields, number) {
  const values = [];
  for (const field of fields) {
    if (field.number !== number) continue;
    if (field.wireType === 0 && typeof field.value === "number") {
      values.push(field.value);
    } else if (field.wireType === 2 && Buffer.isBuffer(field.value)) {
      let offset = 0;
      while (offset < field.value.length) {
        const parsed = readVarint(field.value, offset);
        values.push(parsed.value);
        offset = parsed.offset;
      }
    }
  }
  return values;
}
function timestampFromFields(fields) {
  const seconds = firstVarint(fields, 1);
  if (seconds == null || seconds <= 0) return void 0;
  const nanos = Math.min(firstVarint(fields, 2) ?? 0, 999999999);
  return seconds * 1e3 + Math.floor(nanos / 1e6);
}
function generationTimestamp(chatModel) {
  const generationInfo = firstMessage(chatModel, 9);
  return timestampFromFields(firstMessage(generationInfo, 4));
}
var ANTIGRAVITY_MODEL_ALIASES = {
  "gemini 3.8 flash": "gemini-3.8-flash",
  "gemini 3.7 flash": "gemini-3.7-flash",
  "gemini 3.7 flash thinking": "gemini-3.7-flash",
  "gemini 3.7 pro": "gemini-3.7-pro",
  "gemini 3.7 pro thinking": "gemini-3.7-pro",
  "gemini 3.6 flash": "gemini-3.6-flash",
  "gemini 3 flash": "gemini-3.6-flash",
  "gemini 3.6 pro": "gemini-3.6-pro",
  "gemini 3 pro": "gemini-3-pro",
  "gemini 3 pro thinking": "gemini-3-pro",
  "gemini 2.5 flash": "gemini-2.5-flash",
  "gemini 2.5 pro": "gemini-2.5-pro",
  "gemini 2.0 flash": "gemini-2.0-flash",
  "gemini 2 flash": "gemini-2.0-flash",
  "gemini 2.0 pro": "gemini-2.0-pro",
  "gemini 1.5 flash": "gemini-1.5-flash",
  "gemini 1.5 pro": "gemini-1.5-pro",
  "claude opus 4.6": "claude-opus-4-6",
  "claude 4.6 opus": "claude-opus-4-6",
  "claude sonnet 4.6": "claude-sonnet-4-6",
  "claude 4.6 sonnet": "claude-sonnet-4-6",
  "claude sonnet 4.5": "claude-sonnet-4-5",
  "claude 3.7 sonnet": "claude-3-7-sonnet",
  "claude 3.7 sonnet thinking": "claude-3-7-sonnet",
  "claude 3.5 sonnet": "claude-3-5-sonnet",
  "claude 3.5 haiku": "claude-3-5-haiku",
  "claude 3 opus": "claude-3-opus",
  "gpt-oss 120b": "gpt-oss-120b-medium",
  "model_openai_gpt_oss_120b_medium": "gpt-oss-120b-medium",
  "claude-opus-4-6-thinking": "claude-opus-4-6",
  "claude-4.5-sonnet": "claude-sonnet-4-5",
  "claude-4.5-haiku": "claude-haiku-4-5",
  "gemini-3-flash": "gemini-3-flash-preview"
};
var ANTIGRAVITY_ROUTING_ALIASES = {
  "gemini-default": "gemini-3.5-flash-medium",
  "gemini-pro-default": "gemini-3.1-pro",
  "gemini-pro-agent": "gemini-3.1-pro",
  "gemini-3-flash-agent": "gemini-3.5-flash-high",
  "gemini-3-flash-agent-a": "gemini-3.5-flash-high",
  "gemini-3-flash-agent-b": "gemini-3.5-flash-high",
  "gemini-3-flash-a": "gemini-3.5-flash-high",
  "gemini-3-flash-b": "gemini-3.5-flash-high",
  "gemini-3-flash-c": "gemini-3-flash-preview"
};
var PLACEHOLDER_ID_OFFSET = 1e3;
var PLACEHOLDER_PATTERN = /^model_placeholder_m(\d+)$/i;
var KNOWN_MODEL_IDS = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  313: "gemini-2.5-flash-thinking",
  329: "gemini-2.5-flash-thinking",
  330: "gemini-2.5-flash-lite",
  281: "claude-4-sonnet",
  282: "claude-4-sonnet",
  290: "claude-4-opus",
  291: "claude-4-opus",
  333: "claude-sonnet-4-5",
  334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5",
  341: "claude-haiku-4-5",
  342: "gpt-oss-120b-medium",
  1016: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium",
  1026: "claude-opus-4-6",
  1035: "claude-sonnet-4-6",
  1036: "gemini-3.1-pro",
  1037: "gemini-3.1-pro",
  1047: "gemini-3-flash-preview",
  1071: "gemini-3.6-flash",
  1084: "gemini-3-flash-preview",
  1132: "gemini-3.5-flash-high",
  1133: "gemini-3.5-flash-high",
  1187: "gemini-3.5-flash-extra-low",
  1264: "gemini-3.6-flash",
  1298: "gemini-3.7-flash",
  1299: "gemini-3.7-flash",
  1318: "gemini-3.8-flash"
};
function lookup(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : void 0;
}
function cleanModel(value) {
  if (!value?.trim()) return void 0;
  const model = (value.includes("/") ? value.split("/").pop() : value)?.trim();
  return model || void 0;
}
function isPlaceholder(value) {
  return PLACEHOLDER_PATTERN.test(value);
}
function placeholderModelId(value) {
  const match = value ? PLACEHOLDER_PATTERN.exec(value.trim()) : null;
  return match ? PLACEHOLDER_ID_OFFSET + Number(match[1]) : void 0;
}
function knownModelName(modelId) {
  return KNOWN_MODEL_IDS[modelId];
}
function canonicalModel(value) {
  const model = cleanModel(value);
  if (!model) return void 0;
  const key = model.toLowerCase();
  const placeholderId = placeholderModelId(key);
  if (placeholderId != null) return knownModelName(placeholderId);
  const base = key.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return lookup(ANTIGRAVITY_MODEL_ALIASES, key) ?? lookup(ANTIGRAVITY_MODEL_ALIASES, base);
}
function routingAlias(value) {
  const model = cleanModel(value);
  return model ? lookup(ANTIGRAVITY_ROUTING_ALIASES, model.toLowerCase()) : void 0;
}
function geminiLabelSlug(label) {
  const match = label ? /^gemini (\d+(?:\.\d+)?)((?: [a-z]+)+?)(?: \([a-z ]+\))?$/.exec(label.trim().toLowerCase()) : null;
  if (!match) return void 0;
  const [, version, family] = match;
  return ["gemini", version, ...family.trim().split(" ")].join("-");
}
var ROUTING_SLOT_SHAPE = /-(?:default|agent(?:-[a-z])?|[a-z])$/i;
function isVersionedModelName(value) {
  return /\d/.test(value) && !isPlaceholder(value) && routingAlias(value) == null && !ROUTING_SLOT_SHAPE.test(value);
}
var EFFORT_SUFFIX = /-(?:extra-low|low|medium|high)$/;
function refinesModel(own, identity) {
  const [ownSegments, identitySegments] = [own, identity].map((name) => name.toLowerCase().replace(EFFORT_SUFFIX, "").split("-"));
  return ownSegments.length >= identitySegments.length && identitySegments.every((segment, index) => segment === ownSegments[index]);
}
function isModelShaped(value) {
  return value.length <= 64 && /^[a-z][a-z0-9._-]*$/i.test(value) && inferProvider(value.toLowerCase()) !== "unknown" && isVersionedModelName(value);
}
function resolveModel(candidates) {
  const { modelId } = candidates;
  const consistent = (name) => {
    const placeholderId = placeholderModelId(name);
    return placeholderId != null && modelId != null && placeholderId !== modelId ? void 0 : name;
  };
  const placeholder = consistent(candidates.placeholder);
  const label = consistent(candidates.label);
  const slug = consistent(cleanModel(candidates.slug));
  const executor = consistent(cleanModel(candidates.executor));
  const tableExecutor = cleanModel(candidates.tableExecutor);
  const versioned = (name) => name && isVersionedModelName(name) ? name : void 0;
  const stored = (model) => model ? { model, inferred: false } : void 0;
  const inferred = (model) => model ? { model, inferred: true } : void 0;
  const own = canonicalModel(slug) ?? versioned(slug);
  const stated = canonicalModel(placeholder) ?? canonicalModel(label) ?? geminiLabelSlug(label);
  const known = modelId != null ? knownModelName(modelId) : void 0;
  const identity = stated ?? known;
  return (own && (identity == null || refinesModel(own, identity)) ? stored(own) : void 0) ?? stored(stated) ?? inferred(known) ?? stored(canonicalModel(executor) ?? versioned(executor)) ?? inferred([slug, executor].map(routingAlias).find(Boolean)) ?? inferred(tableExecutor && isModelShaped(tableExecutor) ? tableExecutor : void 0) ?? stored([slug, executor, cleanModel(label)].find((name) => name != null && !isPlaceholder(name))) ?? { model: void 0, inferred: false };
}
function describedBy(named, modelId) {
  if (!named?.model) return void 0;
  return modelId == null || named.modelId == null || named.modelId === modelId ? named.model : void 0;
}
function inheritedModel(modelId, owner, context, learned) {
  const rows = [owner, ...context];
  if (modelId == null) return rows.find((row) => row?.model)?.model;
  const exact = rows.find((row) => row?.model && row.modelId === modelId);
  if (exact) return exact.model;
  return learned.get(modelId) ?? knownModelName(modelId) ?? describedBy(owner, modelId);
}
function modelEnum(chatModel) {
  for (const entry of messages(chatModel, 20)) {
    if (firstString(entry, [1]) === "model_enum") return firstString(entry, [2]);
  }
  return void 0;
}
function parseModelUsage(fields) {
  const totalOutputTokens = firstVarint(fields, 3) ?? 0;
  const thinkingTokens = firstVarint(fields, 9) ?? 0;
  const visibleOutputTokens = firstVarint(fields, 10) ?? 0;
  const normalizedTotalOutput = Math.max(totalOutputTokens, visibleOutputTokens + thinkingTokens);
  const responseId = firstString(fields, [11]);
  const providerMessageId = firstString(fields, [12]);
  const messageId = firstString(fields, [7]);
  return {
    modelId: firstVarint(fields, 1) || void 0,
    inputTokens: firstVarint(fields, 2) ?? 0,
    totalOutputTokens: normalizedTotalOutput,
    cacheWriteTokens: firstVarint(fields, 4) ?? 0,
    cacheReadTokens: firstVarint(fields, 5) ?? 0,
    thinkingTokens,
    outputTokens: Math.max(visibleOutputTokens, normalizedTotalOutput - thinkingTokens),
    identities: [
      responseId ? `response:${responseId}` : void 0,
      providerMessageId ? `provider:${providerMessageId}` : void 0,
      messageId ? `message:${messageId}` : void 0
    ].filter((value) => Boolean(value))
  };
}
function tokenBearing(usage) {
  return usage.inputTokens + usage.totalOutputTokens + usage.cacheWriteTokens + usage.cacheReadTokens > 0;
}
function usageEvents(fields, usageField, retryField, source, lineOffset, ts) {
  const events = [];
  const usage = messages(fields, usageField)[0];
  if (usage) events.push({ usage: parseModelUsage(usage), ts, sourceKey: `${source}:usage`, lineOffset });
  for (const [index, retry] of messages(fields, retryField).entries()) {
    const retryUsage = messages(retry, 2)[0];
    if (retryUsage) events.push({ usage: parseModelUsage(retryUsage), ts, sourceKey: `${source}:retry:${index}`, lineOffset });
  }
  return events.filter((event) => tokenBearing(event.usage));
}
function parseGeneration(index, data, tableExecutor) {
  const metadata = readFields(data);
  const chatModel = firstMessage(metadata, 1);
  const slug = firstString(chatModel, [19]);
  const placeholder = modelEnum(chatModel);
  const modelId = (firstVarint(chatModel, 3) || void 0) ?? placeholderModelId(placeholder) ?? placeholderModelId(slug);
  const ts = generationTimestamp(chatModel);
  const generation = {
    index,
    modelId,
    ...resolveModel({
      modelId,
      slug,
      executor: firstString(firstMessage(metadata, 3), [28]),
      tableExecutor,
      placeholder,
      label: firstString(chatModel, [21, 22])
    }),
    stepIndices: repeatedVarints(metadata, 2),
    events: []
  };
  generation.events = usageEvents(chatModel, 4, 17, `generation:${index}`, index, ts).map((event) => {
    event.usage.modelId ??= modelId;
    return { ...event, owner: generation };
  });
  return generation;
}
function parseStep(index, data) {
  const metadata = readFields(data);
  const modelInfo = firstMessage(metadata, 24);
  const slug = firstString(modelInfo, [12]);
  const label = firstString(modelInfo, [8]);
  const modelId = (firstVarint(modelInfo, 1) || void 0) ?? placeholderModelId(slug) ?? placeholderModelId(label);
  const ts = timestampFromFields(firstMessage(metadata, 8)) ?? timestampFromFields(firstMessage(metadata, 1));
  const step = {
    ts,
    modelId,
    ...resolveModel({ modelId, slug, label }),
    events: []
  };
  step.events = usageEvents(metadata, 9, 28, `step:${index}`, index, ts).map((event) => {
    event.usage.modelId ??= modelId;
    return { ...event, owner: step };
  });
  return step;
}
function modelForEvent(event) {
  if (event.model) return event.model;
  const modelId = event.usage.modelId;
  if (modelId == null) return "antigravity-unknown";
  return knownModelName(modelId) ?? `antigravity-model-${modelId}`;
}
function mergeIdentities(target, duplicate) {
  target.usage.identities = [.../* @__PURE__ */ new Set([...target.usage.identities, ...duplicate.usage.identities])];
}
function mergeEvent(target, duplicate) {
  const targetId = target.usage.modelId;
  const duplicateId = duplicate.usage.modelId;
  target.fresh = target.fresh || duplicate.fresh;
  if (targetId != null && duplicateId != null && targetId !== duplicateId) {
    mergeIdentities(target, duplicate);
    return;
  }
  target.namedByLast = target.namedByLast || duplicate.namedByLast;
  const modelId = targetId ?? duplicateId;
  const copies = [
    { model: target.model, modelId: targetId },
    { model: duplicate.model, modelId: duplicateId }
  ];
  target.model = modelId == null ? copies.find((copy) => copy.model)?.model : copies.find((copy) => copy.model && copy.modelId === modelId)?.model;
  target.usage.modelId = modelId;
  target.usage.inputTokens = Math.max(target.usage.inputTokens, duplicate.usage.inputTokens);
  target.usage.totalOutputTokens = Math.max(target.usage.totalOutputTokens, duplicate.usage.totalOutputTokens);
  target.usage.cacheWriteTokens = Math.max(target.usage.cacheWriteTokens, duplicate.usage.cacheWriteTokens);
  target.usage.cacheReadTokens = Math.max(target.usage.cacheReadTokens, duplicate.usage.cacheReadTokens);
  target.usage.thinkingTokens = Math.max(target.usage.thinkingTokens, duplicate.usage.thinkingTokens);
  target.usage.outputTokens = Math.max(target.usage.outputTokens, duplicate.usage.outputTokens);
  mergeIdentities(target, duplicate);
  target.ts = target.ts == null ? duplicate.ts : duplicate.ts == null ? target.ts : Math.min(target.ts, duplicate.ts);
  if (duplicate.sourceKey < target.sourceKey) target.sourceKey = duplicate.sourceKey;
  target.lineOffset = Math.min(target.lineOffset, duplicate.lineOffset);
}
function deduplicateEvents(events) {
  const slots = [];
  const identitySlots = /* @__PURE__ */ new Map();
  for (const event of events) {
    const matches = [...new Set(event.usage.identities.map((identity) => identitySlots.get(identity)).filter((value) => value != null))];
    const targetIndex = matches[0] ?? slots.length;
    if (matches.length === 0) slots.push(event);
    else mergeEvent(slots[targetIndex], event);
    for (const duplicateIndex of matches.slice(1)) {
      if (slots[duplicateIndex]) {
        mergeEvent(slots[targetIndex], slots[duplicateIndex]);
        slots[duplicateIndex] = void 0;
      }
    }
    for (const identity of slots[targetIndex].usage.identities) identitySlots.set(identity, targetIndex);
  }
  return slots.filter((event) => event != null);
}
function hasTable(db, table) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(table) != null;
}
function readExecutorModels(db) {
  const models = /* @__PURE__ */ new Map();
  if (!hasTable(db, "executor_metadata")) return models;
  let rows;
  try {
    rows = db.prepare("SELECT idx, data FROM executor_metadata ORDER BY idx").all();
  } catch {
    return models;
  }
  for (const row of rows) {
    if (!Buffer.isBuffer(row.data)) continue;
    try {
      const model = firstString(readFields(row.data), [28]);
      if (model) models.set(Number(row.idx), model);
    } catch {
    }
  }
  return models;
}
function readTrajectoryTimestamp(db, errors) {
  try {
    if (!hasTable(db, "trajectory_metadata_blob")) return void 0;
    const rows = db.prepare("SELECT data FROM trajectory_metadata_blob ORDER BY rowid").all();
    let timestamp;
    for (const [index, row] of rows.entries()) {
      try {
        if (!Buffer.isBuffer(row.data)) throw new Error("trajectory metadata is not a blob");
        const candidate = timestampFromFields(firstMessage(readFields(row.data), 2));
        timestamp ??= candidate;
      } catch (error) {
        errors.push(`trajectory metadata ${index}: ${error instanceof Error ? error.message : error}`);
      }
    }
    return timestamp;
  } catch (error) {
    errors.push(`trajectory metadata: ${error instanceof Error ? error.message : error}`);
    return void 0;
  }
}
function runParseAntigravity(db, options) {
  const { dbPath, device, deviceInstanceId, platform, now, fallbackTs, startIndex, exchangeRate } = options;
  const errors = [];
  const firstIndex = Math.max(0, startIndex);
  let nextIndex = firstIndex;
  if (!hasTable(db, "gen_metadata")) {
    return { records: [], nextIndex, errors: ["conversation database does not contain gen_metadata table"] };
  }
  const trajectoryTs = readTrajectoryTimestamp(db, errors);
  const executorModels = readExecutorModels(db);
  const generations = [];
  const rows = db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx").all();
  for (const row of rows) {
    const index = Number(row.idx);
    try {
      if (!Buffer.isBuffer(row.data)) throw new Error("generation metadata is not a blob");
      generations.push(parseGeneration(index, row.data, executorModels.get(index)));
    } catch (error) {
      if (index >= firstIndex) {
        errors.push(`generation metadata ${index}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
  const importedStep = Math.max(-1, ...generations.filter((generation) => generation.index < firstIndex).flatMap((generation) => generation.stepIndices));
  const steps = /* @__PURE__ */ new Map();
  if (hasTable(db, "steps")) {
    const stepRows = db.prepare("SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx").all();
    for (const row of stepRows) {
      const index = Number(row.idx);
      if (!Buffer.isBuffer(row.metadata)) continue;
      try {
        steps.set(index, parseStep(index, row.metadata));
      } catch (error) {
        if (index > importedStep) errors.push(`step metadata ${index}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
  const windows = [];
  let previousStep = -1;
  for (const generation of generations) {
    const lastStep = Math.max(previousStep, ...generation.stepIndices);
    windows.push({
      generation,
      stepIndices: [...steps.keys()].filter((index) => index > previousStep && index <= lastStep),
      linkedTs: generation.stepIndices.map((index) => steps.get(index)?.ts).find((ts) => ts != null)
    });
    previousStep = lastStep;
  }
  const latest = windows[windows.length - 1];
  const hasUsage = (window) => window.generation.events.length > 0 || [...window.stepIndices, ...window.generation.stepIndices].some((index) => (steps.get(index)?.events.length ?? 0) > 0);
  const settled = latest != null && !hasUsage(latest) ? windows.slice(0, -1) : windows;
  const parsedRows = [
    ...settled.map((window) => ({ named: window.generation, kind: "generation", index: window.generation.index })),
    ...settled.flatMap((window) => window.stepIndices.map((index) => ({ named: steps.get(index), kind: "step", index })))
  ];
  const learned = /* @__PURE__ */ new Map();
  const namedBy = /* @__PURE__ */ new Map();
  const learn = (row) => {
    const { modelId, model } = row.named;
    if (modelId == null || !model || learned.has(modelId)) return;
    learned.set(modelId, model);
    namedBy.set(modelId, row);
  };
  for (const stored of [true, false]) {
    for (const row of parsedRows) if (!row.named.inferred === stored) learn(row);
  }
  for (const row of parsedRows) if (row.named.inferred && row.named.modelId != null) row.named.model = learned.get(row.named.modelId) ?? row.named.model;
  const processedGenerations = settled.filter((window) => window.generation.index >= firstIndex);
  const processedSteps = new Set(processedGenerations.flatMap((window) => [...window.stepIndices, ...window.generation.stepIndices]));
  const lastProcessed = processedGenerations[processedGenerations.length - 1];
  if (lastProcessed) nextIndex = lastProcessed.generation.index + 1;
  const lastNamed = [...settled].reverse().find((window) => window.generation.model)?.generation;
  const currentAt = /* @__PURE__ */ new Map();
  const linkedBy = /* @__PURE__ */ new Map();
  let current;
  for (const { generation } of settled) {
    if (generation.model) current = generation;
    currentAt.set(generation.index, current);
    for (const index of generation.stepIndices) if (!linkedBy.has(index)) linkedBy.set(index, generation);
  }
  const events = [];
  for (const { generation, stepIndices, linkedTs } of settled) {
    const rowEvents = [
      ...stepIndices.flatMap((index) => steps.get(index).events.map((event) => [{ ...event, fresh: processedSteps.has(index) }, currentAt.get((linkedBy.get(index) ?? generation).index)])),
      ...generation.events.map((event) => [{ ...event, ts: event.ts ?? linkedTs, fresh: generation.index >= firstIndex }, currentAt.get(generation.index)])
    ];
    for (const [event, context] of rowEvents) {
      event.model = inheritedModel(event.usage.modelId, event.owner, [context, lastNamed], learned);
      event.namedByLast = event.model != null && inheritedModel(event.usage.modelId, event.owner, [context], learned) !== event.model;
      events.push(event);
    }
  }
  const processedNow = (row) => row.kind === "generation" ? row.index >= firstIndex : processedSteps.has(row.index);
  const newlyNamed = new Set([...namedBy].filter(([modelId, row]) => processedNow(row) && learned.get(modelId) !== knownModelName(modelId)).map(([modelId]) => modelId));
  const lastNamedNow = lastNamed != null && lastNamed.index >= firstIndex;
  const touched = (event) => event.fresh === true || event.usage.modelId != null && newlyNamed.has(event.usage.modelId) || event.namedByLast === true && lastNamedNow;
  const sessionId = basename(dbPath).replace(/\.db$/i, "") || "unknown";
  const records = deduplicateEvents(events).filter(touched).map((event) => {
    const model = modelForEvent(event);
    const provider = inferProvider(model);
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, thinkingTokens } = event.usage;
    const tokenArgs = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, thinkingTokens };
    const hasPrice = resolvePrice(model) != null;
    const identity = [...event.usage.identities].sort()[0] ?? event.sourceKey;
    return {
      id: generateRecordId(deviceInstanceId, `antigravity:${sessionId}:${identity}`, 0),
      // The row index, not the position in this import's output, keeps the
      // fallback the same whether the record is imported in full or in part.
      ts: event.ts ?? trajectoryTs ?? fallbackTs + event.lineOffset,
      exactTimestamp: event.ts !== void 0,
      ingestedAt: now,
      updatedAt: now,
      lineOffset: event.lineOffset,
      tool: "antigravity",
      model,
      provider,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      thinkingTokens,
      cost: hasPrice ? calculateCost(model, tokenArgs, exchangeRate) : 0,
      costSource: hasPrice ? "pricing" : "unknown",
      sessionId,
      sourceFile: dbPath,
      device,
      deviceInstanceId,
      platform
    };
  });
  return { records, nextIndex, errors };
}
export {
  runParseAntigravity
};
