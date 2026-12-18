'use strict';

(() => {
  const HOUR_MS = 60 * 60 * 1000;
  const MAX_HOURS = 24 * 30;
  const MAX_SOURCES = 100;
  const MAX_TIMESTAMP = 8_640_000_000_000_000;
  const STATUSES = new Set(['within_sla', 'breached', 'unknown']);
  const UNKNOWN_REASONS = new Set(['disabled', 'insufficient_attempts', 'missing_success_timestamp']);
  const FINDINGS = new Set(['SLA_SYNC_FAILURE_RATE_EXCEEDED', 'SLA_SYNC_SUCCESS_STALE']);
  const DIMENSIONS = new Set(['staleAfterMs', 'minimumAttempts', 'maximumFailureRate']);
  const STATUS_LABELS = { within_sla: '门槛内', breached: '超出门槛', unknown: '未知' };
  const REASON_LABELS = {
    disabled: '同步停用，保持未知',
    insufficient_attempts: '累计尝试次数不足',
    missing_success_timestamp: '缺少成功时间证据',
  };
  const FINDING_LABELS = {
    SLA_SYNC_FAILURE_RATE_EXCEEDED: '累计失败比例高于候选门槛',
    SLA_SYNC_SUCCESS_STALE: '最近成功时间超过候选新鲜度门槛',
  };
  const DIMENSION_LABELS = {
    staleAfterMs: '成功新鲜度',
    minimumAttempts: '最低尝试次数',
    maximumFailureRate: '最高失败比例',
  };

  let dependencies = {};
  let root = null;
  let epochAtMount = null;
  let requestVersion = 0;
  let report = null;
  let preview = null;
  let currentAliases = new Map();
  let feedback = null;
  let refreshButton = null;
  let previewButton = null;
  let staleHours = null;
  let minimumAttempts = null;
  let maximumFailureRate = null;
  let currentOutput = null;
  let previewOutput = null;
  let pending = false;

  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };

  function authorized() {
    return typeof dependencies.authorized === 'function' && dependencies.authorized() === true;
  }

  function epoch() {
    return typeof dependencies.epoch === 'function' ? dependencies.epoch() : null;
  }

  function active(token, owner) {
    return !!root && requestVersion === token && authorized() && epoch() === owner && epochAtMount === owner;
  }

  function integer(value, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
  }

  function validPolicy(value) {
    return !!value && typeof value === 'object' && value.version === 1 &&
      integer(value.staleAfterMs, 60_000, 30 * 86_400_000) &&
      integer(value.minimumAttempts, 1, 100) &&
      typeof value.maximumFailureRate === 'number' && Number.isFinite(value.maximumFailureRate) &&
      value.maximumFailureRate >= 0 && value.maximumFailureRate <= 1;
  }

  function validCounts(value, sourceCount) {
    return !!value && typeof value === 'object' &&
      integer(value.withinSla, 0, sourceCount) && integer(value.breached, 0, sourceCount) &&
      integer(value.unknown, 0, sourceCount) && value.withinSla + value.breached + value.unknown === sourceCount;
  }

  function normalizeSource(value) {
    if (!value || typeof value !== 'object' || typeof value.sourceId !== 'string' ||
        !/^[\w-]{1,128}$/.test(value.sourceId) || !STATUSES.has(value.status) ||
        value.unknownReason !== null && !UNKNOWN_REASONS.has(value.unknownReason) ||
        typeof value.enabled !== 'boolean' ||
        !integer(value.attempts) || !integer(value.successes, 0, value.attempts) ||
        value.successAgeMs !== null && !integer(value.successAgeMs, 0, MAX_TIMESTAMP) ||
        value.staleInMs !== null && !integer(value.staleInMs, 0, 30 * 86_400_000) ||
        !Array.isArray(value.findings) || value.findings.length > 2 ||
        value.findings.some(finding => !finding || !FINDINGS.has(finding.code))) return null;
    if (value.status === 'unknown' && value.unknownReason === null || value.status !== 'unknown' && value.unknownReason !== null) return null;
    return {
      sourceId: value.sourceId,
      enabled: value.enabled,
      status: value.status,
      unknownReason: value.unknownReason,
      attempts: value.attempts,
      successes: value.successes,
      failures: value.attempts - value.successes,
      successAgeMs: value.successAgeMs,
      staleInMs: value.staleInMs,
      findings: value.findings.map(finding => finding.code),
    };
  }

  function normalizeReport(value) {
    if (!value || typeof value !== 'object' || value.version !== 1 ||
        !Array.isArray(value.sources) || value.sources.length > MAX_SOURCES ||
        !integer(value.generatedAt, 0, MAX_TIMESTAMP) || !validPolicy(value.policy)) return null;
    const sources = value.sources.map(normalizeSource);
    if (sources.some(source => source === null)) return null;
    const ids = new Set(sources.map(source => source.sourceId));
    const totals = sources.reduce((counts, source) => {
      counts[source.status]++;
      if (source.enabled) counts.enabled++;
      return counts;
    }, { within_sla: 0, breached: 0, unknown: 0, enabled: 0 });
    if (ids.size !== sources.length || !value.summary ||
        value.summary.sourceCount !== sources.length ||
        !integer(value.summary.enabledSources, 0, sources.length) ||
        !validCounts(value.summary, sources.length) || value.summary.enabledSources !== totals.enabled ||
        value.summary.withinSla !== totals.within_sla || value.summary.breached !== totals.breached ||
        value.summary.unknown !== totals.unknown) return null;
    return { generatedAt: value.generatedAt, policy: value.policy, sources: sources.sort((left, right) => left.sourceId.localeCompare(right.sourceId)),
      summary: { sourceCount: sources.length, enabledSources: value.summary.enabledSources,
        withinSla: value.summary.withinSla, breached: value.summary.breached, unknown: value.summary.unknown } };
  }

  function normalizeState(value) {
    if (!value || typeof value !== 'object' || !STATUSES.has(value.status) ||
        value.unknownReason !== null && !UNKNOWN_REASONS.has(value.unknownReason) ||
        !Array.isArray(value.findingCodes) || value.findingCodes.length > 2 ||
        value.findingCodes.some(code => !FINDINGS.has(code))) return null;
    if (value.status === 'unknown' && value.unknownReason === null || value.status !== 'unknown' && value.unknownReason !== null) return null;
    return { status: value.status, unknownReason: value.unknownReason, findingCodes: value.findingCodes.slice() };
  }

  function normalizePreview(value) {
    if (!report || !value || typeof value !== 'object' || value.version !== 1 || value.dryRun !== true ||
        value.sourceCount !== report.summary.sourceCount || !validPolicy(value.baseline?.policy) ||
        !validPolicy(value.candidate?.policy) || !validCounts(value.baseline, value.sourceCount) ||
        !validCounts(value.candidate, value.sourceCount) || !Array.isArray(value.changes) ||
        value.changes.length > MAX_SOURCES) return null;
    const seen = new Set();
    const changes = [];
    for (const row of value.changes) {
      if (!row || typeof row.sourceId !== 'string' || !currentAliases.has(row.sourceId) || seen.has(row.sourceId)) return null;
      const before = normalizeState(row.before), after = normalizeState(row.after);
      if (!before || !after || !Array.isArray(row.introducedFindings) || !Array.isArray(row.clearedFindings) ||
          !Array.isArray(row.relevantPolicyDimensions) ||
          row.introducedFindings.some(code => !FINDINGS.has(code)) || row.clearedFindings.some(code => !FINDINGS.has(code)) ||
          row.relevantPolicyDimensions.some(dimension => !DIMENSIONS.has(dimension))) return null;
      seen.add(row.sourceId);
      changes.push({ sourceId: row.sourceId, before, after,
        introducedFindings: row.introducedFindings.slice(), clearedFindings: row.clearedFindings.slice(),
        relevantPolicyDimensions: row.relevantPolicyDimensions.slice() });
    }
    return { baseline: value.baseline, candidate: value.candidate, changes };
  }

  function announce(message) {
    if (feedback) feedback.textContent = message;
  }

  function setPolicyInputsDisabled(disabled) {
    if (staleHours) staleHours.disabled = disabled;
    if (minimumAttempts) minimumAttempts.disabled = disabled;
    if (maximumFailureRate) maximumFailureRate.disabled = disabled;
  }

  function formatRate(source) {
    if (!source.attempts) return `${source.successes} / 0 次成功 · 失败率未知`;
    const rate = (source.failures / source.attempts * 100).toFixed(1);
    return `${source.successes} / ${source.attempts} 次成功 · 失败 ${source.failures} 次 (${rate}%)`;
  }

  function formatAge(milliseconds) {
    if (!integer(milliseconds, 0, MAX_TIMESTAMP)) return '未知';
    if (milliseconds < 60_000) return '不到 1 分钟前';
    if (milliseconds < 60 * 60_000) return `${Math.floor(milliseconds / 60_000)} 分钟前`;
    if (milliseconds < 24 * 60 * 60_000) return `${(milliseconds / (60 * 60_000)).toFixed(1)} 小时前`;
    return `${(milliseconds / (24 * 60 * 60_000)).toFixed(1)} 天前`;
  }

  function formatFreshness(source) {
    if (source.successAgeMs === null) return '最近成功时间未知';
    const age = `最近成功 ${formatAge(source.successAgeMs)}`;
    if (source.findings.includes('SLA_SYNC_SUCCESS_STALE')) return age + ' · 已超过当前新鲜度门槛';
    if (source.staleInMs === 0) return age + ' · 已到达当前新鲜度门槛';
    return age + ` · 距当前门槛 ${formatAge(source.staleInMs).replace('前', '')}`;
  }

  function statusText(state) {
    if (!state || !STATUS_LABELS[state.status]) return '未知';
    if (state.status !== 'unknown') return STATUS_LABELS[state.status];
    return REASON_LABELS[state.unknownReason] || '证据不足，保持未知';
  }

  function summaryPanel(title, counts, candidate) {
    const section = create('section', undefined, 'panel-source-sla-summary');
    section.appendChild(create('h3', title));
    const list = create('dl');
    const values = [
      ['门槛内', counts.withinSla],
      ['超出门槛', counts.breached],
      ['未知', counts.unknown],
    ];
    for (const [name, value] of values) {
      list.append(create('dt', name), create('dd', value));
    }
    section.appendChild(list);
    if (candidate) section.appendChild(create('p', `候选门槛：${Math.round(candidate.staleAfterMs / HOUR_MS)} 小时成功新鲜度 · 至少 ${candidate.minimumAttempts} 次尝试 · 最高失败比例 ${(candidate.maximumFailureRate * 100).toFixed(1)}%。`));
    return section;
  }

  function renderCurrent() {
    currentOutput.replaceChildren();
    currentAliases = new Map();
    if (!report) {
      currentOutput.appendChild(create('p', '点击“读取当前证据”后显示本次匿名汇总。'));
      return;
    }
    const summary = report.summary;
    const header = create('div', undefined, 'panel-source-sla-summaries');
    header.appendChild(summaryPanel('当前累计证据', summary));
    currentOutput.appendChild(header);
    currentOutput.appendChild(create('p', `管理员已读取 ${summary.sourceCount} 个来源，其中 ${summary.enabledSources} 个当前启用。观察为首次保留记录以来的累计值，不是固定时间窗。列表仅使用本次响应内的匿名序号。成功新鲜度按读取时的服务端时钟计算。`, 'panel-source-sla-scope'));
    if (!summary.sourceCount) {
      currentOutput.appendChild(create('p', '当前没有可评估的订阅来源。'));
      return;
    }
    const table = create('table');
    const caption = create('caption', '当前各来源状态与累计尝试证据；匿名序号只在本次读取中有效。');
    const head = create('thead'), headerRow = create('tr');
    for (const title of ['来源', '状态', '累计成功 / 尝试与失败', '最近成功新鲜度']) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); headerRow.appendChild(cell);
    }
    head.appendChild(headerRow);
    const body = create('tbody');
    report.sources.forEach((source, index) => {
      const alias = `来源 ${index + 1}`;
      currentAliases.set(source.sourceId, alias);
      const row = create('tr');
      row.append(create('th', alias), create('td', statusText(source)), create('td', formatRate(source)), create('td', formatFreshness(source)));
      row.children[0].setAttribute('scope', 'row');
      body.appendChild(row);
    });
    table.append(head, body);
    currentOutput.appendChild(wrapTable(table, caption));
    currentOutput.appendChild(create('p', `证据读取于 ${new Date(report.generatedAt).toISOString()}。预演接口会重新读取观察，若中间发生同步，预演基准可能比上表更新。`, 'panel-source-sla-scope'));
  }

  function wrapTable(table, caption) {
    table.insertBefore(caption, table.children[0] || null);
    const host = create('div', undefined, 'panel-source-sla-table-host');
    host.setAttribute('role', 'region');
    host.setAttribute('tabindex', '0');
    host.setAttribute('aria-label', '同步证据表格，可横向滚动查看');
    host.appendChild(table);
    return host;
  }

  function renderCandidate() {
    previewOutput.replaceChildren();
    if (!preview) {
      previewOutput.appendChild(create('p', report
        ? '调整任一门槛后，点击“手动预演”比较候选状态。输入变化不会发送请求。'
        : '读取当前证据后可预演候选门槛。'));
      return;
    }
    const summaries = create('div', undefined, 'panel-source-sla-summaries');
    summaries.append(summaryPanel('当前门槛', preview.baseline, preview.baseline.policy),
      summaryPanel('候选门槛', preview.candidate, preview.candidate.policy));
    previewOutput.appendChild(summaries);
    previewOutput.appendChild(create('p', `仅列出状态、未知原因或发现变化的来源：${preview.changes.length} / ${report.summary.sourceCount}。未列出的来源在两套门槛下保持不变。`, 'panel-source-sla-scope'));
    if (!preview.changes.length) {
      previewOutput.appendChild(create('p', '候选门槛未改变任何来源状态或发现。'));
      return;
    }
    const table = create('table');
    const caption = create('caption', '当前与候选门槛的差异；未知证据不会被解释为通过。');
    const head = create('thead'), headerRow = create('tr');
    for (const title of ['来源', '当前', '候选', '变化原因']) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); headerRow.appendChild(cell);
    }
    head.appendChild(headerRow);
    const body = create('tbody');
    for (const change of preview.changes) {
      const row = create('tr');
      const name = create('th', currentAliases.get(change.sourceId)); name.setAttribute('scope', 'row');
      const reason = [];
      for (const code of change.introducedFindings) reason.push('新增：' + FINDING_LABELS[code]);
      for (const code of change.clearedFindings) reason.push('解除：' + FINDING_LABELS[code]);
      for (const dimension of change.relevantPolicyDimensions) reason.push('相关门槛：' + DIMENSION_LABELS[dimension]);
      if (change.before.unknownReason !== change.after.unknownReason && change.after.unknownReason) {
        reason.push(REASON_LABELS[change.after.unknownReason] || '证据未知');
      }
      row.append(name, create('td', statusText(change.before)), create('td', statusText(change.after)), create('td', reason.join('；') || '状态信息已更新'));
      body.appendChild(row);
    }
    table.append(head, body);
    previewOutput.appendChild(wrapTable(table, caption));
  }

  function candidatePolicy() {
    const values = [staleHours, minimumAttempts, maximumFailureRate].map(input => input.value.trim());
    if (values.some(value => !value)) return null;
    const [hours, attempts, failureRate] = values.map(Number);
    if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS ||
        !Number.isInteger(attempts) || attempts < 1 || attempts > 100 ||
        !Number.isFinite(failureRate) || failureRate < 0 || failureRate > 100) return null;
    return { version: 1, staleAfterMs: hours * HOUR_MS, minimumAttempts: attempts,
      maximumFailureRate: Math.round(failureRate * 10) / 1000 };
  }

  function invalidatePreview() {
    if (!preview) return;
    preview = null;
    renderCandidate();
    announce('门槛输入已更改；旧预演已清除，请手动重新预演。');
  }

  async function refresh() {
    if (!authorized() || !root || pending) return false;
    const token = ++requestVersion;
    const owner = epoch();
    pending = true;
    preview = null;
    report = null;
    currentAliases = new Map();
    refreshButton.disabled = true;
    previewButton.disabled = true;
    setPolicyInputsDisabled(true);
    refreshButton.setAttribute('aria-busy', 'true');
    currentOutput.replaceChildren(create('p', '正在读取累计来源同步证据…'));
    renderCandidate();
    announce('正在读取当前来源证据。');
    try {
      const response = await dependencies.api('/api/subs/sla');
      if (!active(token, owner)) return false;
      const normalized = normalizeReport(response);
      if (!normalized) throw new Error('invalid_report');
      report = normalized;
      staleHours.value = String(Math.max(1, Math.round(report.policy.staleAfterMs / HOUR_MS)));
      minimumAttempts.value = String(report.policy.minimumAttempts);
      maximumFailureRate.value = String((report.policy.maximumFailureRate * 100).toFixed(1));
      renderCurrent();
      renderCandidate();
      announce(`已读取 ${report.summary.sourceCount} 个来源；仅显示累计观察，不代表 SLA 承诺。`);
      return true;
    } catch {
      if (active(token, owner)) {
        report = null;
        currentOutput.replaceChildren(create('p', '当前证据暂不可用；响应不完整或请求失败。可手动重试，不展示原始错误。'));
        renderCandidate();
        announce('读取失败；旧数据已清除，可手动重试。');
      }
      return false;
    } finally {
      if (requestVersion === token) {
        pending = false;
        refreshButton.disabled = !authorized();
        setPolicyInputsDisabled(!authorized());
        refreshButton.setAttribute('aria-busy', 'false');
        previewButton.disabled = !authorized() || !report;
      }
    }
  }

  async function runPreview() {
    if (!authorized() || !root || !report || pending) return false;
    const policy = candidatePolicy();
    if (!policy) {
      preview = null;
      renderCandidate();
      announce('输入无效：新鲜度需为 1–720 小时，最低尝试次数为 1–100，失败比例为 0–100%。');
      const invalidInput = [
        [staleHours, value => Number.isInteger(value) && value >= 1 && value <= MAX_HOURS],
        [minimumAttempts, value => Number.isInteger(value) && value >= 1 && value <= 100],
        [maximumFailureRate, value => Number.isFinite(value) && value >= 0 && value <= 100],
      ].find(([input, valid]) => !input.value.trim() || !valid(Number(input.value)));
      invalidInput?.[0].focus?.({ preventScroll: true });
      return false;
    }
    const token = ++requestVersion;
    const owner = epoch();
    pending = true;
    preview = null;
    previewButton.disabled = true;
    refreshButton.disabled = true;
    setPolicyInputsDisabled(true);
    previewButton.setAttribute('aria-busy', 'true');
    renderCandidate();
    announce('正在手动预演候选门槛；不会保存策略或触发同步。');
    try {
      const response = await dependencies.api('/api/subs/sla/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(policy),
      });
      if (!active(token, owner)) return false;
      const normalized = normalizePreview(response);
      if (!normalized) throw new Error('invalid_preview');
      preview = normalized;
      renderCandidate();
      announce(`预演完成；${preview.changes.length} 个来源的状态、原因或发现发生变化。结果未保存，也未触发同步。`);
      return true;
    } catch {
      if (active(token, owner)) {
        preview = null;
        renderCandidate();
        announce('预演暂不可用；候选结果已清除，可检查门槛后手动重试。');
      }
      return false;
    } finally {
      if (requestVersion === token) {
        pending = false;
        previewButton.disabled = !authorized() || !report;
        refreshButton.disabled = !authorized();
        setPolicyInputsDisabled(!authorized());
        previewButton.setAttribute('aria-busy', 'false');
        previewButton.focus?.({ preventScroll: true });
      }
    }
  }

  function field(labelText, input, hint) {
    const wrapper = create('label', undefined, 'panel-source-sla-field');
    wrapper.append(create('span', labelText), input);
    if (hint) wrapper.appendChild(create('small', hint));
    return wrapper;
  }

  function numericInput(name, labelText, min, max, step) {
    const input = create('input');
    input.type = 'number'; input.min = String(min); input.max = String(max); input.step = String(step);
    input.inputMode = 'decimal'; input.dataset.sourceSlaInput = name;
    input.setAttribute('aria-label', labelText);
    input.addEventListener('input', invalidatePreview);
    input.addEventListener('change', invalidatePreview);
    return input;
  }

  function mount(parent) {
    if (!parent) return null;
    root?.remove?.();
    root = create('section', undefined, 'panel-source-sla');
    root.setAttribute('aria-labelledby', 'panel-source-sla-title');
    epochAtMount = epoch();
    requestVersion++;
    report = null; preview = null; pending = false; currentAliases = new Map();
    const title = create('h2', '同步证据门槛预演台', 'panel-source-sla-title');
    title.id = 'panel-source-sla-title';
    root.appendChild(title);
    root.appendChild(create('p', '对累计保留的来源同步观察进行只读评估。状态是当前候选门槛下的诊断，不是可用性承诺、固定时间窗 SLA 或自动同步控制。', 'panel-source-sla-note'));
    const actions = create('div', undefined, 'panel-source-sla-actions');
    refreshButton = create('button', '读取当前证据', 'btn btn-ghost');
    refreshButton.type = 'button'; refreshButton.addEventListener('click', refresh);
    previewButton = create('button', '手动预演', 'btn btn-primary');
    previewButton.type = 'button'; previewButton.disabled = true; previewButton.addEventListener('click', runPreview);
    actions.append(refreshButton, previewButton);
    feedback = create('p', '首次点击读取后才会请求当前累计证据。', 'panel-source-sla-status');
    feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite'); feedback.setAttribute('aria-atomic', 'true');
    const form = create('fieldset', undefined, 'panel-source-sla-policy');
    form.appendChild(create('legend', '候选全局门槛（只用于本次预演）'));
    staleHours = numericInput('staleAfterHours', '成功新鲜度（小时）', 1, MAX_HOURS, 1);
    minimumAttempts = numericInput('minimumAttempts', '最低累计尝试次数', 1, 100, 1);
    maximumFailureRate = numericInput('maximumFailureRate', '最高失败比例', 0, 100, 0.1);
    form.append(field('成功新鲜度', staleHours, '1–720 小时；低于最低门槛的服务端值按 1 小时显示。'));
    form.append(field('最低累计尝试次数', minimumAttempts, '1–100 次；证据不足始终显示未知。'));
    form.append(field('最高累计失败比例', maximumFailureRate, '0–100%；仅用于报告，不保存策略。'));
    const limitation = create('p', '更改输入不会发请求。仅点击“手动预演”才会调用限流预览接口；预演不写入配置、不触发订阅同步。', 'panel-source-sla-note');
    currentOutput = create('div', undefined, 'panel-source-sla-current');
    previewOutput = create('div', undefined, 'panel-source-sla-preview');
    currentOutput.appendChild(create('p', '点击“读取当前证据”后显示本次匿名汇总。'));
    previewOutput.appendChild(create('p', '读取当前证据后可预演候选门槛。'));
    root.append(actions, feedback, form, limitation, create('h3', '当前来源证据'), currentOutput,
      create('h3', '门槛差异预览'), previewOutput);
    parent.appendChild(root);
    sync();
    return root;
  }

  function clear() {
    requestVersion++;
    pending = false;
    report = null; preview = null; currentAliases = new Map();
    epochAtMount = epoch();
    if (staleHours) staleHours.value = '';
    if (minimumAttempts) minimumAttempts.value = '';
    if (maximumFailureRate) maximumFailureRate.value = '';
    setPolicyInputsDisabled(!authorized());
    if (currentOutput) currentOutput.replaceChildren(create('p', '点击“读取当前证据”后显示本次匿名汇总。'));
    if (previewOutput) previewOutput.replaceChildren(create('p', '读取当前证据后可预演候选门槛。'));
    if (feedback) feedback.textContent = '';
    if (refreshButton) { refreshButton.disabled = !authorized(); refreshButton.setAttribute('aria-busy', 'false'); }
    if (previewButton) { previewButton.disabled = true; previewButton.setAttribute('aria-busy', 'false'); }
    if (root) root.hidden = !authorized();
  }

  function sync() {
    if (!authorized() || epochAtMount !== epoch()) clear();
    if (root) root.hidden = !authorized();
  }

  function bind(value) { dependencies = value || {}; }

  globalThis.SubHubPanelSourceSla = Object.freeze({ bind, mount, refresh, preview: runPreview, clear, sync });
})();
