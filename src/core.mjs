export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const SAMPLE_WINDOW = 10 * 60_000;
export const QUOTA_INTERVAL = 30 * 60_000;
export const MAX_QUOTA_SAMPLE_GAP = 6 * HOUR;
export const isQuotaSampleInterval = elapsed => elapsed >= 25 * 60_000 && elapsed <= MAX_QUOTA_SAMPLE_GAP;
export const POOLS = [
  { id: 'gemini', name: 'Gemini 通用池', models: 'Hydrogen · Flash', weeklyBucket: 'gemini-weekly', shortBucket: 'gemini-5h' },
  { id: 'argon', name: 'Gemini 4 Argon', models: 'Argon 独立额度', weeklyBucket: 'gemini-argon-wtu-weekly' },
  { id: 'partners', name: 'Claude / GPT', models: 'Claude Opus · Sonnet · GPT', weeklyBucket: '3p-weekly', shortBucket: '3p-5h' },
];

export function classifyModel(model) {
  const name = String(model ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (/^gemini-4-argon(?:-|$)/.test(name)) return 'argon';
  if (/^(?:claude-|gpt-)/.test(name)) return 'partners';
  if (/^gemini-.*(?:hydrogen|flash|pro)(?:-|$)/.test(name) && !name.includes('orchestrator')) return 'gemini';
  return null;
}

export function getWeek(at = Date.now()) {
  const start = new Date(at);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  const thursday = new Date(Date.UTC(start.getFullYear(), start.getMonth(), start.getDate() + 3));
  const year = thursday.getUTCFullYear();
  const number = Math.ceil(((thursday - Date.UTC(year, 0, 1)) / DAY + 1) / 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { key: `${year}-W${String(number).padStart(2, '0')}`, start: +start, end: +end };
}

export function getQuotaCycle(quota, now) {
  const end = quota?.weekly_reset;
  if (!Number.isFinite(end) || quota.weekly_remaining == null || !Number.isFinite(quota.at)) return null;
  const start = end - 7 * DAY;
  if (now < start || now >= end || quota.at < start || quota.at >= end) return null;
  // A full, idle bucket can report a nominal reset seven days from the reading.
  if (quota.weekly_remaining === 100 && quota.at - start < 60_000) return null;
  return { start, end };
}

export function buildSample(points, calls, now, maxReadingGap = 95_000) {
  const first = points[0];
  const last = points.at(-1);
  const guard = 25_000;
  const delta = first?.weekly_remaining - last?.weekly_remaining;
  if (!first?.weekly_reset || !last || last.at - first.at < 8 * 60_000 || !Number.isFinite(delta)
      || delta < 0.02 || now - last.at < SAMPLE_WINDOW) return null;
  for (const [index, point] of points.entries()) {
    const prior = points[index - 1];
    if (point.weekly_reset !== first.weekly_reset || (prior &&
        (point.at - prior.at > maxReadingGap || point.weekly_remaining > prior.weekly_remaining + 0.002))) return null;
  }
  const related = calls.filter(call => call.at >= first.at - guard && call.at <= last.at + guard);
  if (!related.length || related.some(call => !call.exact_time || call.pool_id == null ||
      call.at < first.at + guard || call.at > last.at - guard)) return null;

  const tokens = related.reduce((sum, call) => sum + call.total_tokens, 0);
  if (tokens < 2000) return null;
  const cache = related.reduce((sum, call) => sum + call.cached_tokens, 0);
  const generated = related.reduce((sum, call) => sum + call.output_tokens + call.thinking_tokens, 0);
  const models = new Set(related.map(call => call.model.toLowerCase()));
  // Changes are compared on similar models and cache/output composition.
  const cohort = models.size === 1 ? `${[...models][0]}|${Math.floor(cache / tokens * 4)}|${Math.floor(generated / tokens * 10)}` : null;
  return { tokens, delta, cohort, calls: related.length, from: first.at, to: last.at, week: last.week_key, reset: first.weekly_reset };
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeCalibration(samples, weekKey, weeklyReset, cycleOnly = false) {
  const eligible = samples.filter(row => row.week_key <= weekKey);
  const current = eligible.filter(row => cycleOnly ? row.weekly_reset === weeklyReset : row.week_key === weekKey);
  const currentCycle = current.filter(row => row.weekly_reset === weeklyReset);
  const prior = eligible.filter(row => cycleOnly ? row.weekly_reset < weeklyReset : row.week_key < weekKey);
  const fallbackWeek = prior.at(-1)?.week_key;
  const estimatedFrom = currentCycle.length ? currentCycle : current.length ? current : prior.filter(row => row.week_key === fallbackWeek);
  const tokensPerPct = estimatedFrom.length ? median(estimatedFrom.map(row => row.tokens / row.delta_pct)) : null;

  const comparable = [];
  const cohorts = new Set(current.map(row => row.cohort).filter(Boolean));
  for (const cohort of cohorts) {
    const now = current.filter(row => row.cohort === cohort).map(row => row.tokens / row.delta_pct);
    const before = prior.filter(row => row.cohort === cohort).map(row => row.tokens / row.delta_pct);
    if (now.length < 3 || before.length < 3) continue;
    const currentRate = median(now);
    const baseline = median(before);
    const spread = (values, middle) => median(values.map(value => Math.abs(value - middle))) / middle;
    if (spread(now, currentRate) <= 0.35 && spread(before, baseline) <= 0.35) {
      comparable.push({ change: (currentRate / baseline - 1) * 100, current: now.length, baseline: before.length });
    }
  }
  const count = comparable.reduce((sum, item) => sum + item.current, 0);
  const referenceCount = comparable.reduce((sum, item) => sum + item.baseline, 0);
  const change = comparable.length ? Number(median(comparable.map(item => item.change)).toFixed(1)) : null;
  const status = change === null ? 'pending' : change <= -12 ? 'down' : change >= 12 ? 'up' : 'stable';
  return { tokensPerPct, rateSamples: estimatedFrom.length, rateWeek: estimatedFrom.at(-1)?.week_key ?? null,
    currentSamples: current.length, count, referenceCount, change, status };
}
