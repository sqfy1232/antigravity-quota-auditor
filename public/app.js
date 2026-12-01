const byId = id => document.getElementById(id);
const number = new Intl.NumberFormat('zh-CN');
const estimateNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumSignificantDigits: 3 });
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const datetime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const html = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const formatPct = value => value == null ? '—' : value > 0 && value < 0.01 ? '&lt;0.01%' : `${percent.format(value)}%`;
const signed = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${percent.format(Math.abs(value))}%`;
const formatTime = value => value ? datetime.format(value) : '—';
const poolNames = { gemini: 'Gemini 通用池', argon: 'Gemini 4 Argon', partners: 'Claude / GPT' };

async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function driftText(calibration) {
  if (calibration.status === 'pending') return '样本不足';
  if (calibration.status === 'down') return `疑似下调 ${signed(calibration.change)}`;
  if (calibration.status === 'up') return `疑似提升 ${signed(calibration.change)}`;
  return `未见明显变化 ${signed(calibration.change)}`;
}

function renderCard(pool, status) {
  const quota = pool.quota;
  const weekly = pool.weeklyExpired ? null : quota?.weekly_remaining ?? null;
  const stale = weekly !== null && !status.activePools.includes(pool.id);
  const cycle = pool.cycle;
  const cycleTokens = pool.cycleTokens;
  const calibration = pool.calibration;
  const sampleSummary = calibration.status === 'pending'
    ? `本周期已配对 ${calibration.currentSamples} 段 · 等待可比历史`
    : `本周期 ${calibration.count} 段 · 历史 ${calibration.referenceCount} 段`;
  const estimated = pool.availableTokens != null ? '≈ ' + estimateNumber.format(pool.availableTokens) : '待积累';
  const tokens = cycleTokens && (cycleTokens.calls || ['ready', 'partial'].includes(status.usage))
    ? number.format(cycleTokens.total) : '—';
  const tokenDetails = cycleTokens
    ? `输入 ${number.format(cycleTokens.input)} · 缓存 ${number.format(cycleTokens.cached)} · 输出 ${number.format(cycleTokens.output)} · 思考 ${number.format(cycleTokens.thinking)}`
    : '';
  const cycleText = cycle
    ? `自 ${formatTime(cycle.start)} · ${number.format(cycleTokens.calls)} 次本机调用`
    : '等待读取有效的周周期';
  const shortText = pool.shortExpired ? '5 小时窗口已到期' : quota?.short_remaining != null
    ? `5 小时${stale ? '快照' : '剩余'} ${formatPct(quota.short_remaining)}` : '';
  const estimate = pool.estimate;
  const rateSource = estimate
    ? `截至 ${formatTime(estimate.at)} · ${number.format(estimate.observedCalls)} 次本机调用 · 含缓存`
    : weekly === 100 ? '本池暂无额度扣减' : !cycle ? '等待有效的周额度快照'
    : status.usage !== 'ready' ? '等待本机 Token 记录同步'
    : '达到 1% 扣减和 10 次本机调用后估算';
  return `<article class="pool" data-pool="${pool.id}">
    <div class="pool-title"><h2>${html(pool.name)}</h2><span class="pool-symbol" aria-hidden="true"></span></div>
    <p class="pool-models">${html(pool.models)}</p>
    <div class="balance">
      <span class="label">${stale ? '上次周额度剩余' : '每周剩余额度'}</span>
      ${stale ? `<span class="stale">记录于 ${formatTime(quota.at)}</span>` : ''}
      <strong class="balance-value">${formatPct(weekly)}</strong>
      ${weekly !== null ? `<progress max="100" value="${weekly}" aria-label="${html(pool.name)}每周剩余额度"></progress>` : '<div class="empty-progress"></div>'}
      <div class="balance-foot"><span>${pool.weeklyExpired ? '上次记录已到期，等待读取' : `重置 ${formatTime(quota?.weekly_reset)}`}</span><span>${shortText}</span></div>
    </div>
    <dl class="metrics">
      <div><dt>${stale ? '上次读取时已用额度' : '本周期已用额度'}</dt><dd>${formatPct(weekly === null ? null : 100 - weekly)}</dd></div>
      <div><dt>本周期实测 Token</dt><dd title="${tokenDetails}">${tokens}</dd><span>${cycleText}</span></div>
      <div><dt>可用 Token 估算</dt><dd class="${pool.availableTokens == null || stale ? 'dim' : ''}">${estimated}</dd><span>${rateSource}</span></div>
    </dl>
    <div class="detection"><span class="label">额度变化检测</span><strong class="verdict ${calibration.status}">${driftText(calibration)}</strong><span class="sample-count">${sampleSummary}</span></div>
  </article>`;
}

const quotaStates = {
  starting: '正在读取本机额度', connected: '自动同步中',
  offline: '等待 Antigravity 桌面端', no_quota: '桌面端暂未返回额度', error: '额度查询失败',
};
const quotaReasons = {
  upstream_timeout: '反重力发往 Google 的额度请求中断',
  desktop_timeout: '等待反重力返回额度超时',
  desktop_error: '反重力桌面端返回查询错误',
  local_error: '本机额度采集失败',
};
const usageStates = {
  starting: '正在扫描本机 Token 记录。', no_logs: '暂未发现桌面端 Token 记录。',
  partial: '部分会话暂不可读取，Token 统计可能不完整。', error: 'Token 记录暂时读取失败，稍后自动重试。',
};

function renderLiveSession(session, usage) {
  const modelEl = byId('live-model');
  const ctxEl = byId('live-context');
  const ctxSub = byId('live-context-sub');
  const spdEl = byId('live-speed');
  const spdSub = byId('live-speed-sub');
  const sesEl = byId('live-session-tokens');
  const sesSub = byId('live-session-sub');
  const totEl = byId('live-total-tokens');
  const totSub = byId('live-total-sub');
  if (!modelEl) return;

  if (!session) {
    modelEl.textContent = '暂无本地会话';
    ctxEl.textContent = '—';
    ctxSub.textContent = '';
    spdEl.textContent = '—';
    spdSub.textContent = '';
    sesEl.textContent = '—';
    sesSub.textContent = '';
  } else {
    modelEl.textContent = session.modelLabel || session.model || '未知模型';
    ctxEl.textContent = session.contextPct != null ? `${percent.format(session.contextPct)}%` : '—';
    ctxSub.textContent = session.contextUsed != null
      ? `${estimateNumber.format(session.contextUsed)} / ${session.contextLimit ? estimateNumber.format(session.contextLimit) : '?'}`
      : '';
    const tps = session.streamingTps ?? session.tps;
    spdEl.textContent = tps != null ? `${percent.format(tps)} tok/s` : '—';
    spdSub.textContent = session.ttftSec != null
      ? `首字 ${session.ttftSec}s${session.streamingSec != null ? ` · 生成 ${session.streamingSec}s` : ''}`
      : '';
    sesEl.textContent = session.sessionTokens != null ? estimateNumber.format(session.sessionTokens) : '—';
    sesSub.textContent = session.updatedAt ? `更新 ${time.format(session.updatedAt)}` : '';
  }

  totEl.textContent = usage?.totalTokens ? estimateNumber.format(usage.totalTokens) : '—';
  totSub.textContent = usage?.weekTokens ? `本周 ${estimateNumber.format(usage.weekTokens)}` : '';
}

async function refreshDashboard() {
  try {
    const data = await fetchJson('/api/hud');
    const { pools, status, session, usage, settings } = data;
    renderLiveSession(session, usage);
    const connection = byId('connection');
    connection.dataset.state = status.quota;
    const headline = quotaReasons[status.quotaReason] ?? quotaStates[status.quota] ?? quotaStates.error;
    const freqText = settings?.quotaIntervalMinutes === 0 ? '仅手动刷新'
      : settings?.quotaIntervalMinutes ? `每 ${settings.quotaIntervalMinutes} 分钟` : '';
    const next = status.nextQuotaCheck ? `下次 ${formatTime(status.nextQuotaCheck)}` : '';
    const last = status.quota === 'connected' && status.lastQuota ? `更新 ${time.format(status.lastQuota)}` : '';
    connection.innerHTML = `<span class="dot"></span><span>${headline}</span>`
      + (freqText || last || next ? `<span class="last-check">${[freqText, last, next].filter(Boolean).join(' · ')}</span>` : '');
    byId('pools').innerHTML = pools.map(pool => renderCard(pool, status)).join('');
    byId('pools').setAttribute('aria-busy', 'false');
    byId('coverage').textContent = usageStates[status.usage] ?? '';
  } catch {
    byId('connection').dataset.state = 'error';
    byId('connection').textContent = '本机监控连接中断，正在重试';
  }
}

function table(headers, rows, empty) {
  if (!rows.length) return `<p class="muted empty">${empty}</p>`;
  return `<table><thead><tr>${headers.map(value => `<th scope="col">${value}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

let historyRequest = 0;

async function refreshHistory() {
  const request = ++historyRequest;
  const weekMenu = byId('history-week');
  const params = new URLSearchParams({ week: weekMenu.value, pool: byId('history-pool').value });
  byId('history-status').textContent = '读取本地数据库…';
  try {
    const data = await fetchJson('/api/history?' + params);
    if (request !== historyRequest) return;
    weekMenu.replaceChildren(...data.weeks.map(key => new Option(key, key, false, key === data.week)));
    byId('history-status').textContent = '本机 Token 按日历周统计，额度为该周最后一次读取的快照。每类明细显示最近 100 条。';
    byId('history-summary').innerHTML = table(['额度池', '周额度快照剩余', '快照已用', '日历周本机 Token', '配对样本 Token / 1%', '变化检测'], data.pools.map(pool => [
      html(pool.name), formatPct(pool.quota?.weekly_remaining),
      formatPct(pool.quota?.weekly_remaining == null ? null : 100 - pool.quota.weekly_remaining),
      number.format(pool.tokens.total), pool.calibration.tokensPerPct == null ? '—' : number.format(Math.round(pool.calibration.tokensPerPct)),
      driftText(pool.calibration),
    ]), '本周暂无记录。');
    byId('history-changes').innerHTML = table(['采集时间', '额度池', '剩余变化', '同间隔 Token', '类型'], data.changes.map(row => [
      formatTime(row.at), html(poolNames[row.pool_id]), `${formatPct(row.before)} → ${formatPct(row.weekly_remaining)}`,
      row.interval_tokens == null ? '—' : number.format(row.interval_tokens),
      row.weekly_reset !== row.prior_reset ? '窗口变化' : !row.contiguous ? '跨采集间隔'
        : row.weekly_remaining < row.before ? '额度扣减' : '额度回升',
    ]), '暂无额度变动。');
    byId('history-samples').innerHTML = table(['配对时段', '额度池', '扣减（百分点）', '本机 Token', '调用'], data.samples.map(row => [
      `${formatTime(row.from_at)} – ${formatTime(row.to_at)}`, html(poolNames[row.pool_id]), percent.format(row.delta_pct),
      number.format(row.tokens), number.format(row.calls),
    ]), '暂无可用样本。软件会等待时间边界清晰的额度扣减和本机调用自动配对。');
    byId('history-calls').innerHTML = table(['调用时间', '模型', '额度池', 'Token'], data.calls.map(row => [
      `${formatTime(row.at)}${row.exact_time ? '' : '（约）'}`, html(row.model), html(poolNames[row.pool_id] ?? '未归池'), number.format(row.total_tokens),
    ]), '该周暂无本机调用。');
  } catch {
    if (request === historyRequest) byId('history-status').textContent = '本地记录暂时读取失败。';
  }
}

byId('refresh-quota').addEventListener('click', async () => {
  const btn = byId('refresh-quota');
  btn.disabled = true;
  btn.textContent = '刷新中…';
  try {
    await fetch('/api/quota/refresh', { method: 'POST' });
    await refreshDashboard();
  } finally {
    btn.disabled = false;
    btn.textContent = '刷新额度';
  }
});

byId('open-settings').addEventListener('click', async () => {
  byId('settings').showModal();
  try {
    const s = await fetchJson('/api/settings');
    byId('settings-interval').value = String(s.quotaIntervalMinutes ?? 30);
  } catch {}
});

byId('save-settings').addEventListener('click', async () => {
  const btn = byId('save-settings');
  const statusEl = byId('settings-status');
  const minutes = Number(byId('settings-interval').value);
  btn.disabled = true;
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quotaIntervalMinutes: minutes }),
    });
    if (!res.ok) throw new Error('save_failed');
    statusEl.textContent = minutes === 0
      ? '已保存：已切换为仅手动刷新额度。'
      : `已保存：额度自动查询周期已更新为每 ${minutes} 分钟并立即生效。`;
    await refreshDashboard();
  } catch {
    statusEl.textContent = '保存失败，请确认本机服务正在运行。';
  } finally {
    btn.disabled = false;
  }
});

byId('open-history').addEventListener('click', () => {
  byId('history').showModal();
  void refreshHistory();
});
byId('history-week').addEventListener('change', refreshHistory);
byId('history-pool').addEventListener('change', refreshHistory);
void refreshDashboard();
setInterval(refreshDashboard, 7000);
