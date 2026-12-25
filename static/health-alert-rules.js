'use strict';

(() => {
  const metrics = ['success-rate-below', 'latency-above', 'decline-at-least'];
  const codes = ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH', 'HEALTH_SUCCESS_RATE_DECLINING'];
  let dependencies = {}, root = null, form = null, report = null, feedback = null, output = null;
  let draft = { enabled: false, rules: [] }, cache = null, pending = null, revision = 0, generation = 0, ownerEpoch = null;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang() === 'en';
  const label = (chinese, translated) => english() ? translated : chinese;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const create = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function normalize(value) {
    if (!record(value) || Object.keys(value).length !== 2 || typeof value.enabled !== 'boolean' || !Array.isArray(value.rules) || value.rules.length > 8) return null;
    const seen = new Set(), rules = [];
    for (const rule of value.rules) {
      if (!record(rule) || Object.keys(rule).length !== 5 || typeof rule.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(rule.id) || seen.has(rule.id) ||
        !metrics.includes(rule.metric) || typeof rule.threshold !== 'number' || !Number.isFinite(rule.threshold) || rule.threshold < 0 ||
        rule.threshold > (rule.metric === 'latency-above' ? 120000 : 100) || !Number.isInteger(rule.minSamples) || rule.minSamples < 3 || rule.minSamples > 40 ||
        !Number.isInteger(rule.suppressSeconds) || rule.suppressSeconds < 60 || rule.suppressSeconds > 86400 ||
        rule.metric === 'decline-at-least' && (rule.threshold === 0 || rule.minSamples < 6)) return null;
      seen.add(rule.id);
      rules.push({ id: rule.id, metric: rule.metric, threshold: rule.threshold, minSamples: rule.minSamples, suppressSeconds: rule.suppressSeconds });
    }
    return { enabled: value.enabled, rules };
  }

  function normalizeReport(value) {
    if (!record(value) || typeof value.enabled !== 'boolean' || value.scope !== 'selected_nodes_retained_tcp_observations' ||
      typeof value.evaluatedAt !== 'string' || value.evaluatedAt.length > 32 ||
      (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(value.evaluatedAt)) ||
      !Number.isFinite(Date.parse(value.evaluatedAt)) || Date.parse(value.evaluatedAt) > Date.now() + 300000 ||
      !Number.isInteger(value.nodeCount) || value.nodeCount < 0 || value.nodeCount > 50 || !Array.isArray(value.active) || value.active.length > 8 ||
      !Array.isArray(value.notifications) || value.notifications.length > 3 || new Set(value.notifications).size !== value.notifications.length || value.notifications.some(code => !codes.includes(code))) return null;
    const seen = new Set(), active = [];
    for (const item of value.active) {
      if (!record(item) || typeof item.ruleId !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(item.ruleId) || seen.has(item.ruleId) || !codes.includes(item.code) ||
        !Number.isInteger(item.matchedNodes) || item.matchedNodes < 1 || item.matchedNodes > value.nodeCount || typeof item.suppressed !== 'boolean' ||
        typeof item.notify !== 'boolean' || item.notify === item.suppressed || item.notify !== value.notifications.includes(item.code) && !item.suppressed) return null;
      seen.add(item.ruleId);
      active.push({ code: item.code, matchedNodes: item.matchedNodes, suppressed: item.suppressed });
    }
    if (!value.enabled && (active.length || value.notifications.length) || value.notifications.some(code => !value.active.some(item => item.code === code && item.notify))) return null;
    return { enabled: value.enabled, evaluatedAt: new Date(Date.parse(value.evaluatedAt)).toISOString(), nodeCount: value.nodeCount, active };
  }

  function codeLabel(code) {
    return code === codes[0] ? label('保留历史成功率偏低', 'Low retained-history success rate')
      : code === codes[1] ? label('成功样本延迟偏高', 'High successful-sample latency') : label('保留历史成功率下降', 'Declining retained-history success rate');
  }

  function renderReport(value) {
    report.replaceChildren();
    report.appendChild(create('p', label('服务端规则：', 'Server rules: ') + (value.enabled ? label('已开启', 'enabled') : label('未开启', 'disabled')) +
      label(' · 当前范围节点 ', ' · Nodes in this scope ') + value.nodeCount + ' · ' + value.evaluatedAt));
    report.appendChild(create('p', label('仅默认首批最多 50 个节点，不是全库；基于有界 TCP 保留历史，不代表协议连通性或 SLA。', 'Default first page of up to 50 nodes, not the full inventory. Bounded retained TCP history does not establish protocol connectivity or an SLA.')));
    if (!value.active.length) report.appendChild(create('p', label('当前范围无匹配告警；未开启或样本不足也可能无告警。', 'No matching alerts in this scope. Disabled rules or insufficient evidence can also produce no alerts.')));
    for (const [index, item] of value.active.entries()) report.appendChild(create('p', label('规则 ', 'Rule ') + (index + 1) + ' · ' + codeLabel(item.code) + ' · ' + item.matchedNodes +
      label(' 个匹配节点 · ', ' matching nodes · ') + (item.suppressed ? label('抑制中', 'suppressed') : label('本次已消费通知窗口（未发送外部通知）', 'notification window consumed (no external notification sent)'))));
  }

  function field(parent, title, value, options, change) {
    const wrapper = create('label'), caption = create('span', title);
    const input = create(options ? 'select' : 'input'); input.className = 'input';
    if (options) for (const [optionValue, optionText] of options) { const option = create('option', optionText); option.value = optionValue; input.appendChild(option); }
    else input.type = typeof value === 'number' ? 'number' : 'text';
    input.value = String(value);
    input.addEventListener('change', () => { if (!authorized()) return; revision++; change(input.value === '' && typeof value === 'number' ? NaN : typeof value === 'number' ? Number(input.value) : input.value); feedback.textContent = label('草稿已修改，尚未保存或启用云端规则。', 'Draft changed. Server rules have not been saved or enabled.'); });
    wrapper.append(caption, input); parent.appendChild(wrapper);
  }

  function renderForm() {
    if (!form) return;
    form.replaceChildren();
    const enabledLabel = create('label', undefined, 'health-alert-enabled'), enabled = create('input'); enabled.type = 'checkbox'; enabled.checked = draft.enabled;
    enabled.addEventListener('change', () => { if (!authorized()) return; revision++; draft.enabled = enabled.checked; });
    enabledLabel.append(enabled, create('span', label('在导出草稿中启用（不会启用云端）', 'Enable in exported draft (does not enable server rules)'))); form.appendChild(enabledLabel);
    for (const [index, rule] of draft.rules.entries()) {
      const row = create('fieldset'), legend = create('legend', label('草稿规则 ', 'Draft rule ') + (index + 1)); row.appendChild(legend);
      field(row, label('规则 ID', 'Rule ID'), rule.id, null, value => { rule.id = value; });
      field(row, label('指标', 'Metric'), rule.metric, metrics.map((metric, position) => [metric, codeLabel(codes[position])]), value => { rule.metric = value; });
      field(row, label('阈值（百分比 / ms / 百分点）', 'Threshold (% / ms / percentage points)'), rule.threshold, null, value => { rule.threshold = value; });
      field(row, label('最少有效样本（3–40；下降规则至少 6）', 'Minimum valid samples (3–40; decline needs 6)'), rule.minSamples, null, value => { rule.minSamples = value; });
      field(row, label('抑制秒数（60–86400）', 'Suppression seconds (60–86400)'), rule.suppressSeconds, null, value => { rule.suppressSeconds = value; });
      const remove = create('button', label('移除此草稿规则', 'Remove draft rule'), 'btn btn-ghost'); remove.type = 'button';
      remove.addEventListener('click', () => { if (!authorized()) return; draft.rules.splice(index, 1); revision++; renderForm(); }); row.appendChild(remove); form.appendChild(row);
    }
    const add = create('button', label('添加草稿规则（最多 8 条）', 'Add draft rule (maximum 8)'), 'btn btn-ghost'); add.type = 'button'; add.disabled = draft.rules.length >= 8;
    add.addEventListener('click', () => { if (draft.rules.length >= 8 || !authorized()) return; let index = 1; while (draft.rules.some(rule => rule.id === 'rule-' + index)) index++; draft.rules.push({ id: 'rule-' + index, metric: metrics[0], threshold: 70, minSamples: 6, suppressSeconds: 900 }); revision++; renderForm(); });
    form.appendChild(add);
  }

  function preview() {
    if (!authorized()) { clear(); return null; }
    const normalized = normalize(draft);
    if (!normalized) { feedback.textContent = label('草稿无效：检查唯一小写 ID、阈值、样本范围与抑制秒数。下降规则需至少 6 样本且阈值大于 0。', 'Invalid draft: check unique lowercase IDs, thresholds, sample limits and suppression seconds. Decline rules need at least 6 samples and a threshold above zero.'); return null; }
    const text = JSON.stringify({ health_alert_rules: normalized }, null, 2);
    feedback.textContent = label('有效草稿，尚未保存到云端。', 'Valid draft; not saved to the server.');
    return text;
  }

  async function copyDraft() {
    const text = preview(); if (!text) return false;
    const owner = epoch(), capturedRevision = revision;
    try {
      const write = dependencies.copyText || navigator.clipboard?.writeText?.bind(navigator.clipboard);
      if (!write || await write(text) === false) throw new Error('clipboard_unavailable');
      if (authorized() && owner === epoch() && capturedRevision === revision) feedback.textContent = label('草稿 JSON 已复制；未保存或启用云端规则。', 'Draft JSON copied; server rules have not been saved or enabled.');
      return true;
    } catch {
      if (authorized() && owner === epoch() && capturedRevision === revision) feedback.textContent = label('复制未完成，请使用下方 JSON 预览手动复制。', 'Copy failed. Copy the JSON preview manually.');
      return false;
    }
  }

  async function refresh() {
    if (!authorized() || !root) { clear(); return false; }
    if (pending) return false;
    const owner = epoch(), capturedGeneration = generation;
    if (cache && cache.owner === owner && Date.now() >= cache.at && Date.now() - cache.at < 60000) { renderReport(cache.value); return true; }
    const request = {}; pending = request;
    const current = () => authorized() && epoch() === owner && generation === capturedGeneration;
    report.replaceChildren(create('p', label('正在评估服务端规则…', 'Evaluating server rules…')));
    try {
      const value = normalizeReport(await dependencies.api('/api/health/alerts?days=7&limit=50'));
      if (!current()) return false;
      if (!value) throw new Error('invalid_report');
      cache = { owner, at: Date.now(), value }; renderReport(value); return true;
    } catch {
      if (current()) report.replaceChildren(create('p', label('告警报告暂不可用，请稍后手动重试。接口未就绪或数据不完整时不会展示原始错误。', 'Alert report unavailable. Retry manually later; missing endpoints or incomplete data never expose raw errors.')));
      return false;
    } finally { if (pending === request) pending = null; }
  }

  function clear() {
    revision++; generation++; pending = null; cache = null; draft = { enabled: false, rules: [] }; ownerEpoch = epoch();
    if (report) report.replaceChildren();
    if (feedback) feedback.textContent = '';
    if (output) { output.textContent = ''; output.hidden = true; }
    renderForm();
    if (root) root.hidden = !authorized();
  }

  function sync() { if (!authorized() || ownerEpoch !== epoch()) clear(); if (root) root.hidden = !authorized(); }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'health-alert-rules');
    root.appendChild(create('h2', label('健康告警规则草稿', 'Health alert rule draft')));
    root.appendChild(create('p', label('配置仅保留在本页内存，未保存或启用云端。可预览、复制 JSON 交由管理员审核；此面板不提交 settings，不改变测活或写库频率。', 'Configuration stays in page memory and is not saved or enabled on the server. Preview or copy JSON for administrator review; this panel does not submit settings or change probing or database write frequency.')));
    form = create('div', undefined, 'health-alert-form'); feedback = create('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    const actions = create('div', undefined, 'health-alert-actions'), previewButton = create('button', label('预览草稿 JSON', 'Preview draft JSON'), 'btn btn-ghost'), copyButton = create('button', label('复制草稿 JSON', 'Copy draft JSON'), 'btn btn-ghost');
    output = create('pre'); output.hidden = true; output.setAttribute('tabindex', '0'); output.setAttribute('aria-label', label('未保存的规则 JSON 草稿', 'Unsaved rule JSON draft'));
    const showDraft = () => { output.textContent = preview() || ''; output.hidden = !output.textContent; };
    previewButton.type = 'button'; previewButton.addEventListener('click', showDraft);
    copyButton.type = 'button'; copyButton.addEventListener('click', () => { showDraft(); copyDraft(); }); actions.append(previewButton, copyButton);
    root.append(form, actions, feedback, output);
    root.appendChild(create('p', label('读取报告会按服务端现有规则评估并消费 DO 抑制窗口，不发送外部通知。仅默认首批节点；60 秒缓存，不自动轮询。草稿不会参与此次评估。', 'Loading evaluates existing server rules and consumes the DO suppression window, without sending external notifications. First-page scope, 60-second cache, no automatic polling. This draft is not used for the evaluation.')));
    const load = create('button', label('评估并读取服务端告警', 'Evaluate and load server alerts'), 'btn btn-ghost'); load.type = 'button'; load.addEventListener('click', refresh);
    report = create('div'); report.setAttribute('role', 'status'); root.append(load, report); parent.appendChild(root); renderForm(); sync(); return root;
  }

  window.SubHubHealthAlertRules = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, clear, sync, refresh, preview, copyDraft, normalize, normalizeReport });
})();
