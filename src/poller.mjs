import { QUOTA_INTERVAL } from './core.mjs';
import { saveCalls, savePoints, updateSamples } from './db.mjs';
import { createUsageScanner, readQuotaSummary } from './sources.mjs';

export function createPoller(db, { readQuota = readQuotaSummary, scanUsage = createUsageScanner(),
  now = Date.now, quotaInterval = QUOTA_INTERVAL, quotaRetryInterval = 5 * 60_000, usageInterval = 60_000 } = {}) {
  let quotaTimer, usageTimer, quotaRunning, usageRunning;
  let enabled = false;
  let firstScan = true;
  let state = { quota: 'starting', activePools: [], usage: 'starting', lastCheck: null,
    lastQuota: null, nextQuotaCheck: null, quotaReason: null };

  function refreshQuota() {
    quotaRunning ??= (async () => {
      const startedAt = now();
      state = { ...state, nextQuotaCheck: quotaInterval > 0 ? startedAt + quotaInterval : null };
      try {
        const result = await readQuota();
        const at = now();
        if (result.pools.length) savePoints(db, at, result.pools);
        const activePools = result.pools.filter(pool => pool.weekly).map(pool => pool.poolId);
        const succeeded = result.state === 'connected' && activePools.length > 0;
        const nextCheck = quotaInterval > 0 ? (succeeded ? startedAt + quotaInterval : at + quotaRetryInterval) : null;
        state = { ...state, quota: result.state, quotaReason: result.reason ?? null, lastCheck: at,
          activePools, lastQuota: activePools.length ? at : state.lastQuota,
          nextQuotaCheck: nextCheck };
      } catch {
        const at = now();
        state = { ...state, quota: 'error', quotaReason: 'local_error', activePools: [], lastCheck: at,
          nextQuotaCheck: quotaInterval > 0 ? at + quotaRetryInterval : null };
      }
    })().finally(() => { quotaRunning = undefined; });
    return quotaRunning;
  }

  function refreshUsage() {
    usageRunning ??= (async () => {
      try {
        const coverage = await scanUsage((source, records, complete) => saveCalls(db, source, records, complete));
        if (coverage.state === 'ready') {
          updateSamples(db, now(), firstScan ? 48 : 12);
          firstScan = false;
        }
        state = { ...state, usage: coverage.state, sources: coverage.sources, failedSources: coverage.failed };
      } catch {
        state = { ...state, usage: 'error', sources: null, failedSources: null };
      }
    })().finally(() => { usageRunning = undefined; });
    return usageRunning;
  }

  async function tickQuota() {
    await refreshQuota();
    if (enabled && quotaInterval > 0 && state.nextQuotaCheck != null) {
      quotaTimer = setTimeout(tickQuota, Math.max(0, state.nextQuotaCheck - now()));
    }
  }

  async function tickUsage() {
    await refreshUsage();
    if (enabled) usageTimer = setTimeout(tickUsage, usageInterval);
  }

  return {
    async pollOnce() { await Promise.all([refreshQuota(), refreshUsage()]); return state; },
    async refreshQuotaNow() {
      await refreshQuota();
      if (enabled) {
        clearTimeout(quotaTimer);
        if (quotaInterval > 0 && state.nextQuotaCheck != null) {
          quotaTimer = setTimeout(tickQuota, Math.max(0, state.nextQuotaCheck - now()));
        }
      }
      return state;
    },
    setQuotaInterval(nextIntervalMs) {
      quotaInterval = nextIntervalMs;
      const base = state.lastCheck ?? now();
      state = { ...state, nextQuotaCheck: quotaInterval > 0 ? base + quotaInterval : null };
      if (enabled) {
        clearTimeout(quotaTimer);
        if (quotaInterval > 0 && state.nextQuotaCheck != null) {
          quotaTimer = setTimeout(tickQuota, Math.max(0, state.nextQuotaCheck - now()));
        }
      }
      return state;
    },
    getQuotaInterval: () => quotaInterval,
    start() {
      if (enabled) return;
      enabled = true;
      void tickQuota();
      void tickUsage();
    },
    stop() {
      enabled = false;
      clearTimeout(quotaTimer);
      clearTimeout(usageTimer);
      return Promise.all([quotaRunning, usageRunning]);
    },
    status: () => state,
  };
}
