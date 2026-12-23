'use strict';

(() => {
  const titles = new Map([
    ['all', '外观与偏好'], ['runtime', '运行与调度'], ['data', '数据与备份'], ['access', '用户与审批'],
  ]);
  const aliases = {
    panelPreferencesMount: '语言 密度 布局 主题 动效 theme language layout',
    panelShortcutSettingsMount: '键盘 自定义 快捷键 shortcuts',
    panelThemeEditorMount: '主题 配色 theme',
    panelKeyboardMacrosMount: '导航宏',
    panelPwaMount: '离线 PWA',
    panelDataWizardMount: '导入 导出 迁移 向导',
    panelSettingsBackupMount: '本地 偏好 备份',
    healthAlertRulesMount: '健康 告警 规则',
    accountSecurity: '安全 账号 会话',
    subscriptionRequestsTitle: '订阅 申请 审批',
  };
  const groups = [];
  const collapsed = new Set();
  const clashFields = ['clashApiUrl', 'clashApiSecret', 'clashSyncMin'];
  const safeFields = new Set(['check_interval_min', 'check_timeout_s', 'auto_disable_n',
    'exclude_dead_in_sub', 'clash_dns', 'auto_backup', 'auto_sync_min', 'clash_sync_min']);
  const sensitiveFields = new Set(['clash_api_url', 'clash_secret_set']);
  const fieldNames = {
    check_interval_min: '检查间隔', check_timeout_s: '单节点超时', auto_disable_n: '自动禁用',
    exclude_dead_in_sub: '排除失效节点', clash_dns: 'DNS 配置', auto_backup: '每日自动备份',
    auto_sync_min: '订阅自动同步', clash_sync_min: 'Clash 自动同步',
    clash_api_url: 'Clash 接口地址', clash_secret_set: 'Clash 访问密钥',
  };
  const element = id => document.getElementById(id);
  let search, category = 'all', pending = false, editingClash = false, auditFilter = 'all';
  let auditRestoring = false, auditDeps = {}, auditSequence = 0;
  const auditHistory = [];
  const auditLimit = 20;
  const alertKinds = new Map([['all', '全部告警'], ['frequent', '频繁变更'], ['sensitive', '敏感项变更'], ['muted', '静默期间']]);
  const alertExportTemplates = new Map([
    ['full', { label: '完整周期', fields: ['period', 'start_utc', 'end_exclusive_utc', 'covered_units', 'records', 'alerts', 'alert_percent'], delta: ['alerts', 'percentage_points'] }],
    ['brief', { label: '精简趋势', fields: ['period', 'start_utc', 'end_exclusive_utc', 'alerts', 'alert_percent'], delta: ['alerts', 'percentage_points'] }],
    ['coverage', { label: '覆盖审计', fields: ['period', 'start_utc', 'end_exclusive_utc', 'covered_units', 'records', 'alerts'], delta: ['alerts'] }],
  ]);
  const alertPeriodFields = ['period', 'start_utc', 'end_exclusive_utc', 'covered_units', 'records', 'alerts', 'alert_percent'];
  const alertDeltaFields = ['alerts', 'percentage_points'];
  const alertTemplateSchema = 'subhub.settings-alert-export-template.v1';
  const alertPresetPrefix = 'subhub-alert-fields.v1:';
  let alertTemplateKey = '', alertTemplateSnapshot = null;
  let customAlertTemplate = { fields: [...alertPeriodFields], delta: [...alertDeltaFields] };
  const defaultAlerts = Object.freeze({ threshold: 3, quiet: false, start: '22:00', end: '07:00' });
  const frequencyMinutes = 10;
  const frequencyWindow = frequencyMinutes * 60000;
  const dayMs = 86400000;
  const recoveryOptions = ['15', '30', '60', '120', '300'];
  const reminderOptions = ['0', '5', '10', '30', '60'];
  const reminderPackageSchema = 'subhub.panel-reminder-preferences.v1';
  const reminderLabels = new Map([['node', '改名撤销提醒'], ['audit', '审计撤销提醒']]);
  const reminderDescription = seconds => seconds === '0' ? '关闭' : `提前 ${seconds} 秒`;
  const retentionDays = [1, 7, 30, 90];
  const auditLabels = new Set(['设置已保存', 'Clash 配置已保存', '恢复历史设置', '恢复结果与目标不同']);

  function restoreClipboardFocus(trigger, target, shouldRestore) {
    if (!shouldRestore) return;
    const active = document.activeElement;
    if (active && active !== trigger && active !== document.body && active !== document.documentElement && active.isConnected !== false) return;
    target.focus();
    target.select?.();
  }
  let policy = null, cleanupTimer = null, cleanupList, alertLog;
  const safeRanges = { check_interval_min: [0, 1440], check_timeout_s: [1, 10], auto_disable_n: [0, 99],
    auto_sync_min: [0, 1440], clash_sync_min: [0, 1440] };
  function validSetting(key, value) {
    if (!safeFields.has(key)) return false;
    const range = safeRanges[key];
    return range ? Number.isSafeInteger(value) && value >= range[0] && value <= range[1] : typeof value === 'boolean';
  }

  function keywords(section, title) {
    const text = [title, aliases[section.id]];
    const labels = section.querySelectorAll('.card-title, h3, .kv-k, label, summary, button, .btn, [aria-label]');
    for (const label of labels) {
      if (label.closest('#userList, #subscriptionRequestList, #accountSecurityMetrics')) continue;
      text.push(aliases[label.id], label.getAttribute('aria-label'));
      if (label.matches('label')) {
        for (const child of label.childNodes) {
          if (child.nodeType === 3 || child.tagName === 'SPAN') text.push(child.textContent);
        }
      } else if (!label.matches('select, input, textarea, [role="status"]')) text.push(label.textContent);
    }
    return text.join(' ').toLowerCase();
  }

  function groupSections(page) {
    const sections = Array.from(page.querySelectorAll('[data-settings-section]'));
    const focus = document.activeElement;
    for (const [key, title] of titles) {
      const group = document.createElement('section');
      group.className = 'settings-group';
      const heading = document.createElement('h3');
      const button = document.createElement('button');
      const content = document.createElement('div');
      content.id = 'settingsGroup-' + key;
      button.type = 'button';
      button.setAttribute('aria-controls', content.id);
      button.addEventListener('click', () => {
        if (collapsed.has(key)) collapsed.delete(key);
        else collapsed.add(key);
        render();
      });
      heading.appendChild(button);
      group.append(heading, content);
      const items = [];
      for (const section of sections.filter(item => item.dataset.settingsSection === key)) {
        const wrapper = document.createElement('div');
        const index = keywords(section, title);
        wrapper.appendChild(section);
        content.appendChild(wrapper);
        items.push({ wrapper, section, index });
      }
      groups.push({ key, title, group, content, button, items });
      page.appendChild(group);
    }
    if (page.contains(focus)) focus.focus({ preventScroll: true });
  }

  function render() {
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    let total = 0;
    for (const { key, title, group, content, button, items } of groups) {
      let count = 0;
      for (const item of items) {
        const index = terms.length ? item.index + ' ' + keywords(item.section, title) : '';
        const match = terms.every(term => index.includes(term));
        item.wrapper.hidden = !match;
        if (match) count++;
      }
      group.hidden = count === 0 || (category !== 'all' && category !== key);
      content.hidden = collapsed.has(key);
      button.setAttribute('aria-expanded', String(!content.hidden));
      button.textContent = `${title} · ${count}`;
      if (!group.hidden) total += count;
    }
    element('settingsMatches').textContent = total ? `共 ${total} 个设置区块` : '未找到匹配设置，试试清除筛选。';
  }

  function filter(next, reveal = false) {
    if (!search) return;
    category = next;
    if (reveal) {
      search.value = '';
      if (next === 'all') collapsed.clear();
      else collapsed.delete(next);
    }
    render();
  }

  function beforeUnload(event) {
    event.preventDefault();
    event.returnValue = true;
  }

  function warn(active) {
    if (pending === active) return;
    pending = active;
    if (pending) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);
  }

  function displayValue(field, value) {
    if (sensitiveFields.has(field)) return value ? '已设置（已遮罩）' : '未设置';
    if (typeof value === 'boolean') return value ? '开启' : '关闭';
    if (value === null || value === undefined || value === '') return '空';
    return String(value);
  }

  function describe(field, before, after) {
    return `${fieldNames[field]}：${displayValue(field, before)} → ${displayValue(field, after)}`;
  }

  function auditNotice(message) {
    const notice = element('settingsAuditNotice');
    if (!notice) return;
    notice.textContent = message;
    notice.hidden = !message;
  }

  function alertSnapshot(changes, time) {
    const { threshold } = policy.alerts;
    const counts = {};
    for (const field of Object.keys(changes)) {
      const count = auditHistory.filter(entry => entry.time > time - frequencyWindow && entry.time <= time &&
        Object.hasOwn(entry.changes, field)).length;
      if (count >= threshold) counts[field] = count;
    }
    if (!Object.keys(counts).length && !Object.keys(changes).some(field => sensitiveFields.has(field))) return;
    return { threshold, muted: quietPeriod(policy.alerts, time).muted, counts };
  }

  function readAlertSnapshot(alert, changes) {
    if (!Number.isInteger(alert?.threshold) || alert.threshold < 2 || alert.threshold > auditLimit ||
        typeof alert.muted !== 'boolean' || !alert.counts || typeof alert.counts !== 'object' || Array.isArray(alert.counts)) return;
    const counts = {};
    for (const [field, count] of Object.entries(alert.counts)) {
      if (!Object.hasOwn(changes, field) || !Number.isInteger(count) || count < alert.threshold || count > auditLimit) return;
      counts[field] = count;
    }
    return { threshold: alert.threshold, muted: alert.muted, counts };
  }

  function readAuditEntry(entry, previousId) {
    if (!Number.isSafeInteger(entry?.id) || entry.id <= previousId || entry.id >= Number.MAX_SAFE_INTEGER ||
        !Number.isSafeInteger(entry.time) || entry.time <= 0 || entry.time > Date.now() ||
        !auditLabels.has(entry.label) || !entry.changes || !Object.keys(entry.changes).length) throw new Error();
    const changes = {};
    for (const [key, pair] of Object.entries(entry.changes)) {
      const valid = value => sensitiveFields.has(key) ? typeof value === 'boolean' : validSetting(key, value);
      if (!valid(pair?.before) || !valid(pair?.after)) throw new Error();
      changes[key] = { before: pair.before, after: pair.after };
    }
    const backupDay = changes.auto_backup && typeof entry.backupDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.backupDay) ? entry.backupDay : '';
    return { id: entry.id, time: entry.time, label: entry.label, owner: authEpoch, changes, backupDay,
      alert: readAlertSnapshot(entry.alert, changes) };
  }

  function writeAudit(days = policy.days, records = auditHistory) {
    if (!policy.key || policy.owner !== authEpoch || !isAdmin()) return false;
    try {
      const storage = globalThis.localStorage;
      if (storage.getItem(policy.key) !== policy.snapshot) {
        auditNotice('其他页面已更改本机记录，本页未覆盖。请刷新后核对保留策略和记录。');
        return false;
      }
      const entries = records.map(({ id, time, label, changes, backupDay, alert }) => ({ id, time, label, changes, backupDay, alert }));
      const next = days ? JSON.stringify({ version: 1, days, entries }) : null;
      if (days) storage.setItem(policy.key, next);
      else storage.removeItem(policy.key);
      policy.snapshot = next;
      auditNotice('');
      return true;
    } catch {
      auditNotice('无法更新本机审计存储。请检查浏览器权限或剩余空间，本次修改仅在本页可见。');
      return false;
    }
  }

  function cancelCleanup() {
    if (cleanupTimer !== null) window.clearTimeout(cleanupTimer);
    cleanupTimer = null;
  }

  function scheduleCleanup(nextAlertChange = Infinity) {
    cancelCleanup();
    if (!policy || !window.setTimeout || !isAdmin() || policy.owner !== authEpoch) return;
    const expiry = policy.days ? Math.min(...auditHistory.map(entry => entry.time)) + policy.days * dayMs : Infinity;
    const recovery = policy.recovery;
    const nextReminder = recovery ? recovery.deadline - (recovery.warned ? 0 : policy.reminderSeconds * 1000) : Infinity;
    const earliest = Math.min(expiry, auditHistory.length ? nextAlertChange : Infinity, nextReminder);
    if (!Number.isFinite(earliest)) return;
    const active = policy;
    cleanupTimer = window.setTimeout(() => {
      if (active === policy && active.owner === authEpoch && isAdmin() && active.alertKey === alertKey()) renderAudit();
    }, Math.max(1, Math.min(dayMs, earliest - Date.now())));
  }

  function retainedEntries(days) {
    const cutoff = days ? Date.now() - days * dayMs : 0;
    return auditHistory.filter(entry => entry.time > cutoff);
  }

  function pruneAudit() {
    if (!policy?.days || policy.owner !== authEpoch || !isAdmin()) return false;
    const retained = retainedEntries(policy.days);
    const count = auditHistory.length - retained.length;
    if (!count) return false;
    discardAuditRecovery();
    auditHistory.splice(0, auditHistory.length, ...retained);
    if (writeAudit()) auditNotice(`已自动清除 ${count} 条过期审计记录。`);
    return true;
  }

  function validAlerts(value) {
    const validTime = time => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
    if (!Number.isInteger(value?.threshold) || value.threshold < 2 || value.threshold > auditLimit ||
        typeof value.quiet !== 'boolean' || !validTime(value.start) || !validTime(value.end) || value.start === value.end) return null;
    return { threshold: value.threshold, quiet: value.quiet, start: value.start, end: value.end };
  }

  function quietPeriod(alerts, now) {
    if (!alerts.quiet) return { muted: false, nextChange: Infinity };
    const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const start = minutes(alerts.start), end = minutes(alerts.end);
    const local = new Date(now);
    const minute = local.getHours() * 60 + local.getMinutes();
    const muted = start < end ? minute >= start && minute < end : minute >= start || minute < end;
    const boundary = muted ? end : start;
    if (boundary <= minute) local.setDate(local.getDate() + 1);
    local.setHours(Math.floor(boundary / 60), boundary % 60, 0, 0);
    return { muted, nextChange: local.getTime() };
  }

  function alertKey() {
    return state.me?.id ? `subhub.settings-audit-alerts.v1.${encodeURIComponent(state.me.id)}` : '';
  }

  function alertTemplateStorageKey(accountId = state.me?.id) {
    return accountId ? `subhub.settings-alert-export-template.v1.${encodeURIComponent(accountId)}` : '';
  }

  function validAlertTemplate(value) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).sort().join(',') !== 'delta,fields,schema,version' ||
        value.schema !== alertTemplateSchema || value.version !== 1 || !validAlertFields(value)) return null;
    return { fields: [...value.fields], delta: [...value.delta] };
  }

  function validAlertFields(value) {
    if (!Array.isArray(value.fields) || !Array.isArray(value.delta) ||
        !value.fields.length || value.fields.length > alertPeriodFields.length || value.delta.length > alertDeltaFields.length ||
        new Set(value.fields).size !== value.fields.length || new Set(value.delta).size !== value.delta.length) return false;
    return value.fields.every(field => alertPeriodFields.includes(field)) && value.delta.every(field => alertDeltaFields.includes(field));
  }

  function validPresetName(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 24 && value === value.trim() &&
      !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value);
  }

  function alertPresetCode(item) {
    return alertPresetPrefix + item.fields.join(',') + '|' + item.delta.join(',');
  }

  function orderedAlertFields({ fields, delta }) {
    return {
      fields: alertPeriodFields.filter(field => fields.includes(field)),
      delta: alertDeltaFields.filter(field => delta.includes(field)),
    };
  }

  function readAlertPresetCode(value) {
    if (value.length > 256) return null;
    const text = value.trim();
    if (!text.startsWith(alertPresetPrefix)) return null;
    const parts = text.slice(alertPresetPrefix.length).split('|');
    if (parts.length !== 2) return null;
    const fields = parts[0].split(',');
    const delta = parts[1] ? parts[1].split(',') : [];
    if (!validAlertFields({ fields, delta })) return null;
    return orderedAlertFields({ fields, delta });
  }

  function loadAlertTemplate() {
    alertTemplateKey = alertTemplateStorageKey();
    customAlertTemplate = { fields: [...alertPeriodFields], delta: [...alertDeltaFields] };
    alertTemplateSnapshot = null;
    policy.alertTemplateMessage = '';
    if (!alertTemplateKey) return;
    try {
      alertTemplateSnapshot = globalThis.localStorage.getItem(alertTemplateKey);
      if (alertTemplateSnapshot === null) return;
      if (alertTemplateSnapshot.length > 1024) throw new Error();
      const saved = validAlertTemplate(JSON.parse(alertTemplateSnapshot));
      if (!saved) throw new Error();
      customAlertTemplate = saved;
    } catch {
      policy.alertTemplateMessage = '无法读取自定义导出模板，已使用完整字段；更改字段后可替换本机配置。';
    }
  }

  function saveAlertTemplate(comparison) {
    if (!sameAuditAccount() || !alertTemplateKey || comparison.templateKey !== alertTemplateKey) return false;
    const next = {
      fields: comparison.fieldInputs.filter(input => input.checked && alertPeriodFields.includes(input.value)).map(input => input.value),
      delta: comparison.deltaInputs.filter(input => input.checked && alertDeltaFields.includes(input.value)).map(input => input.value),
    };
    try {
      const storage = globalThis.localStorage;
      if (storage.getItem(alertTemplateKey) !== alertTemplateSnapshot) {
        comparison.templateNotice.textContent = '其他标签页已更改自定义模板，请重新打开设置后核对。';
        return false;
      }
      const isDefault = next.fields.length === alertPeriodFields.length && next.delta.length === alertDeltaFields.length &&
        alertPeriodFields.every(field => next.fields.includes(field)) && alertDeltaFields.every(field => next.delta.includes(field));
      const text = isDefault ? null : JSON.stringify({ schema: alertTemplateSchema, version: 1, ...next });
      if (text?.length > 1024) throw new Error();
      if (text === null) storage.removeItem(alertTemplateKey);
      else storage.setItem(alertTemplateKey, text);
      alertTemplateSnapshot = text;
      customAlertTemplate = next;
      comparison.templateNotice.textContent = '自定义字段已按账号保存在本机。';
      return true;
    } catch {
      comparison.templateNotice.textContent = '无法保存自定义模板，本次选择仅在当前页面生效。';
      return false;
    }
  }

  function syncAlertTemplate(event) {
    if (!sameAuditAccount()) return;
    alertLog?.trend.comparison.presets.sync(event);
    if (![null, alertTemplateKey].includes(event.key)) return;
    loadAlertTemplate();
    if (!alertLog?.trend?.comparison) return;
    const comparison = alertLog.trend.comparison;
    renderCustomTemplateFields(comparison);
    if (comparison.report) updateAlertExport(comparison, comparison.report);
    if (!policy.alertTemplateMessage) comparison.templateNotice.textContent = '已同步其他标签页的自定义字段；未保存的选择已替换。';
  }

  function fillAlerts(alerts) {
    if (!element('settingsAuditPreferences')) return;
    element('settingsAuditThreshold').value = String(alerts.threshold);
    element('settingsAuditQuiet').checked = alerts.quiet;
    element('settingsAuditStart').value = alerts.start;
    element('settingsAuditEnd').value = alerts.end;
  }

  function loadAlerts() {
    policy.alertKey = alertKey();
    policy.alerts = defaultAlerts;
    policy.alertSnapshot = null;
    policy.alertMessage = '';
    if (policy.alertKey) {
      try {
        const snapshot = globalThis.localStorage.getItem(policy.alertKey);
        policy.alertSnapshot = snapshot;
        if (snapshot !== null) {
          const alerts = snapshot.length <= 256 && validAlerts(JSON.parse(snapshot));
          if (!alerts) throw new Error();
          policy.alerts = alerts;
        }
      } catch {
        policy.alertMessage = '无法读取本机告警偏好，已使用默认值。保存偏好可替换损坏的配置。';
        policy.alertInvalid = true;
      }
    }
    fillAlerts(policy.alerts);
  }

  function alertDraft() {
    const quiet = element('settingsAuditQuiet').checked;
    return validAlerts({ threshold: Number(element('settingsAuditThreshold').value), quiet,
      start: quiet ? element('settingsAuditStart').value : defaultAlerts.start,
      end: quiet ? element('settingsAuditEnd').value : defaultAlerts.end });
  }

  function renderAlertPreferences() {
    const panel = element('settingsAuditPreferences');
    if (!panel) return;
    const visible = isAdmin() && policy?.owner === authEpoch && policy.alertKey === alertKey();
    const status = element('settingsAuditPreferenceStatus');
    const summary = element('settingsAuditPreferenceSummary');
    const apply = element('settingsAuditSavePreferences');
    panel.hidden = !visible;
    if (!visible) {
      panel.open = false;
      status.textContent = summary.textContent = '';
      fillAlerts(defaultAlerts);
      apply.disabled = true;
      return;
    }
    const active = policy.alerts;
    const { muted } = quietPeriod(active, Date.now());
    summary.textContent = `10 分钟内 ≥ ${active.threshold} 次 · ` + (active.quiet ?
      `${active.start}–${active.end} ${muted ? '静默中' : '静默'}` : '全天提醒');
    const disabled = !policy.alertKey || auditRestoring;
    const quiet = element('settingsAuditQuiet');
    quiet.disabled = element('settingsAuditThreshold').disabled = element('settingsAuditResetPreferences').disabled = disabled;
    element('settingsAuditStart').disabled = element('settingsAuditEnd').disabled = disabled || !quiet.checked;
    const draft = alertDraft();
    const changed = draft && (policy.alertInvalid || Object.keys(active).some(key => active[key] !== draft[key]));
    apply.disabled = disabled || !changed;
    let hint = policy.alertMessage;
    if (!policy.alertKey) hint = '未取得账号标识，无法保存告警偏好。';
    else if (!draft) hint = '请输入 2–20 之间的整数，并选择不同的开始和结束时间。';
    else if (!hint && changed) hint = '尚未保存。' + (draft.quiet && draft.start > draft.end ? '静默将持续到次日。' : '');
    if (status.textContent !== hint) status.textContent = hint;
  }

  function editAlerts() {
    if (!policy || policy.owner !== authEpoch || !isAdmin() || auditRestoring) return;
    policy.alertMessage = '';
    renderAlertPreferences();
  }

  function saveAlerts() {
    if (!policy?.alertKey || policy.owner !== authEpoch || policy.alertKey !== alertKey() || !isAdmin() || auditRestoring) return;
    const draft = alertDraft();
    if (!draft) return renderAlertPreferences();
    try {
      const storage = globalThis.localStorage;
      if (storage.getItem(policy.alertKey) !== policy.alertSnapshot) {
        policy.alertMessage = '其他页面已更改告警偏好，请刷新后核对。';
        return renderAlertPreferences();
      }
      const custom = Object.keys(defaultAlerts).some(key => defaultAlerts[key] !== draft[key]);
      const snapshot = custom ? JSON.stringify(draft) : null;
      if (snapshot) storage.setItem(policy.alertKey, snapshot);
      else storage.removeItem(policy.alertKey);
      policy.alertSnapshot = snapshot;
    } catch {
      policy.alertMessage = '无法保存告警偏好，当前生效的设置未变。';
      return renderAlertPreferences();
    }
    policy.alertMessage = '已保存告警偏好。';
    policy.alertInvalid = false;
    policy.alerts = draft;
    fillAlerts(draft);
    renderAudit();
    element('settingsAuditThreshold').focus();
  }

  function prepareAudit() {
    if (!isAdmin()) return;
    const key = state.me?.id ? `subhub.settings-audit.v1.${encodeURIComponent(state.me.id)}` : '';
    if (policy?.owner === authEpoch && policy.key === key) return;
    cancelCleanup();
    discardAuditRecovery();
    resetAlertLog();
    auditHistory.length = auditSequence = 0;
    policy = { key, owner: authEpoch, accountId: String(state.me?.id || ''), days: 0, snapshot: null, recoverySeconds: '60' };
    loadAlerts();
    loadAlertTemplate();
    if (alertLog) renderCustomTemplateFields(alertLog.trend.comparison);
    mountRecoveryPreference();
    auditNotice('');
    const days = element('settingsAuditDays');
    if (days) days.value = '0';
    if (!key) return;
    try {
      policy.snapshot = globalThis.localStorage.getItem(key);
      if (policy.snapshot === null) return;
      if (policy.snapshot.length > 32768) throw new Error();
      const data = JSON.parse(policy.snapshot);
      if (data.version !== 1 || !retentionDays.includes(data.days) || !Array.isArray(data.entries) || data.entries.length > auditLimit) throw new Error();
      const entries = data.entries.map((entry, index) => readAuditEntry(entry, data.entries[index - 1]?.id ?? 0));
      auditHistory.push(...entries);
      auditSequence = entries.at(-1)?.id ?? 0;
      policy.days = data.days;
      if (days) days.value = String(data.days);
      pruneAudit();
      scheduleCleanup();
    } catch {
      auditNotice('无法读取本机审计记录，当前只保留在本页。重新应用保留策略可替换损坏的记录。');
    }
  }

  function cleanupCandidates(days) {
    if (!days) return [...auditHistory];
    const retained = new Set(retainedEntries(days));
    return auditHistory.filter(entry => !retained.has(entry));
  }

  function previewAuditCleanup(days) {
    cleanupList.replaceChildren();
    const entries = days === null ? [] : cleanupCandidates(days);
    cleanupList.hidden = !entries.length;
    if (policy) policy.cleanup = { days, entries };
    for (const entry of entries) {
      const line = document.createElement('li');
      const names = Object.keys(entry.changes).map(field => fieldNames[field]);
      const reason = days ? `超过 ${days} 天` : '仅移除本机存档';
      line.textContent = `#${entry.id} · ${new Date(entry.time).toLocaleString()} · ${names.join('、')} · ${reason}`;
      cleanupList.appendChild(line);
    }
    return entries.length;
  }

  function sameAuditAccount() {
    return policy?.key && policy.owner === authEpoch && policy.accountId === String(state.me?.id || '') &&
      isAdmin() && policy.alertKey === alertKey();
  }

  function readReminderPackage(value) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).sort().join(',') !== 'reminders,schema,version' ||
        value.schema !== reminderPackageSchema || value.version !== 1 || !value.reminders ||
        Object.getPrototypeOf(value.reminders) !== Object.prototype ||
        Object.keys(value.reminders).sort().join(',') !== 'auditCleanupSeconds,nodeCleanupSeconds' ||
        !reminderOptions.includes(value.reminders.auditCleanupSeconds) ||
        !reminderOptions.includes(value.reminders.nodeCleanupSeconds)) return null;
    return { auditCleanupSeconds: value.reminders.auditCleanupSeconds, nodeCleanupSeconds: value.reminders.nodeCleanupSeconds };
  }

  function reminderStorageKeys(accountId) {
    const owner = encodeURIComponent(accountId);
    return { audit: `subhub.audit-cleanup-reminder.v1.${owner}`, node: `subhub.node-cleanup-reminder.v1.${owner}` };
  }

  function storedReminder(key) {
    const saved = globalThis.localStorage.getItem(key);
    return reminderOptions.includes(saved) ? saved : '10';
  }

  function settingsList(key, valid) {
    let snapshot;
    return {
      get available() { return snapshot !== undefined; },
      get saved() { return typeof snapshot === 'string'; },
      current() {
        try {
          return this.available && globalThis.localStorage.getItem(key) === snapshot;
        } catch {
          return false;
        }
      },
      read() {
        try {
          const text = globalThis.localStorage.getItem(key);
          const rows = text === null ? [] : text.length <= 8192 && JSON.parse(text);
          if (!Array.isArray(rows) || !valid(rows)) throw new Error();
          snapshot = text;
          return rows;
        } catch {
          snapshot = undefined;
          return [];
        }
      },
      write(rows) {
        try {
          const storage = globalThis.localStorage;
          if (!this.current()) return false;
          if (rows !== null && !valid(rows)) return false;
          const text = rows === null ? null : JSON.stringify(rows);
          if (text?.length > 8192) return false;
          if (text === null) storage.removeItem(key);
          else storage.setItem(key, text);
          snapshot = text;
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  function settingsButton(title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-ghost btn-sm';
    button.textContent = title;
    return button;
  }

  function settingsOption(value, title) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = title;
    return option;
  }

  function decisionSeconds(row) {
    return row.decision === 'local' ? row.before : row.incoming;
  }

  function mountDecisionStats(onChange) {
    const box = document.createElement('div');
    box.className = 'settings-decision-stats';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', '取舍记录统计与提醒项筛选');
    const hint = document.createElement('p');
    hint.textContent = '取舍统计按上方结果筛选和所选提醒项计算，每项差异计一次；方向以本机原值与最终生效值比较。选择卡片可查看和导出对应记录。';
    box.appendChild(hint);
    const labels = new Map([['all', '全部提醒'], ...reminderLabels]);
    const cards = new Map();
    let field = 'all';
    for (const [key, label] of labels) {
      const button = settingsButton('');
      button.dataset.decisionField = key;
      button.setAttribute('aria-controls', 'settingsDecisionRows');
      const heading = document.createElement('strong');
      const ratio = document.createElement('span');
      const bar = document.createElement('progress');
      bar.setAttribute('aria-hidden', 'true');
      const outcome = document.createElement('span');
      const direction = document.createElement('span');
      direction.className = 'settings-decision-direction';
      button.append(heading, ratio, bar, outcome, direction);
      box.appendChild(button);
      cards.set(key, { button, label, heading, ratio, bar, outcome, direction });
      button.addEventListener('click', () => {
        if (key === field) return;
        field = key;
        onChange();
      });
    }
    function render(rows) {
      for (const [key, card] of cards) {
        const matches = key === 'all' ? rows : rows.filter(row => row.field === key);
        const count = matches.length;
        const imports = matches.filter(row => row.decision === 'import').length;
        const disabled = matches.filter(row => decisionSeconds(row) === '0').length;
        const directions = { retained: 0, enabled: 0, disabled: 0, adjusted: 0 };
        for (const row of matches) {
          const result = decisionSeconds(row);
          if (result === row.before) directions.retained++;
          else if (row.before === '0') directions.enabled++;
          else if (result === '0') directions.disabled++;
          else directions.adjusted++;
        }
        card.button.setAttribute('aria-pressed', String(key === field));
        card.heading.textContent = `${card.label} · ${count} 项`;
        card.ratio.textContent = count ? `使用文件 ${imports}（${Math.round(100 * imports / count)}%）· 保留本机 ${count - imports}` : '暂无取舍';
        card.bar.max = count || 1;
        card.bar.value = imports;
        card.bar.hidden = !count;
        card.outcome.textContent = count ? `最终开启 ${count - disabled} · 关闭 ${disabled}` : '';
        card.direction.textContent = count
          ? `本机值保持 ${directions.retained} · 新启用 ${directions.enabled} · 关闭 ${directions.disabled} · 调整 ${directions.adjusted}` : '';
      }
    }
    return { box, render, reset() { field = 'all'; }, get field() { return field; }, get label() { return labels.get(field); } };
  }

  const decisionChartTemplates = new Map([
    ['full', {
      label: '完整堆叠', columns: ['import_count', 'local_count', 'total'],
      hint: '柱高按总数缩放，分别列出使用文件、保留本机的项数。',
    }],
    ['totals', {
      label: '总量简报', columns: ['total'],
      hint: '每个时段只显示总数，省略两种取舍的拆分。',
    }],
    ['percent', {
      label: '取舍占比', columns: ['import_percent', 'local_percent', 'total'],
      hint: '按每个时段的总数计算百分比，保留一位小数。空时段的占比留空。',
    }],
  ]);

  function decisionChartValues(period, template) {
    const total = period.imports + period.retained;
    if (template === 'totals') return [total];
    if (template !== 'percent') return [period.imports, period.retained, total];
    if (!total) return ['', '', total];
    const tenths = Math.round(1000 * period.imports / total);
    return [(tenths / 10).toFixed(1), ((1000 - tenths) / 10).toFixed(1), total];
  }

  function decisionChartBreakdown(period, template) {
    const total = period.imports + period.retained;
    if (template === 'totals') return `总数 ${total}`;
    if (template === 'percent') {
      if (!total) return '暂无记录';
      const [imports, retained] = decisionChartValues(period, template);
      return `使用文件 ${imports}%，保留本机 ${retained}%，共 ${total} 项`;
    }
    return `使用文件 ${period.imports}，保留本机 ${period.retained}`;
  }

  const chartColors = new Map([
    ['blue', { label: '深蓝', ink: '#1856bd' }],
    ['green', { label: '墨绿', ink: '#086353' }],
    ['gray', { label: '黑白打印', ink: '#263238' }],
  ]);
  const defaultChartStyle = { mode: 'full', color: 'blue', empty: true, mark: true, newest: false };
  const chartTemplateLimit = 12;
  const chartShareMetricGroups = [
    { key: 'generated', label: '分享码生成', fields: ['generated'] },
    { key: 'copied', label: '复制成功', fields: ['copiedCurrent', 'copiedLibrary'] },
    { key: 'compared', label: '成功对照', fields: ['comparedShared', 'comparedLibrary'] },
    { key: 'applied', label: '成功套用', fields: ['appliedShared', 'appliedLibrary'] },
    { key: 'collected', label: '模板收录', fields: ['collectedCurrent', 'collectedReceived'] },
  ];
  const chartShareMetricFields = chartShareMetricGroups.flatMap(group => group.fields);
  const chartShareActivityLimit = 40;
  const chartShareActivityFields = new Map([
    ['generated', { operation: 'generated', action: '分享码生成', source: 'current', sourceLabel: '本页样式' }],
    ['copiedCurrent', { operation: 'copied', action: '复制成功', source: 'current', sourceLabel: '本页样式' }],
    ['copiedLibrary', { operation: 'copied', action: '复制成功', source: 'library', sourceLabel: '本机模板' }],
    ['comparedShared', { operation: 'compared', action: '成功对照', source: 'incoming', sourceLabel: '收到的分享码' }],
    ['comparedLibrary', { operation: 'compared', action: '成功对照', source: 'library', sourceLabel: '本机模板' }],
    ['appliedShared', { operation: 'applied', action: '成功套用', source: 'incoming', sourceLabel: '收到的分享码' }],
    ['appliedLibrary', { operation: 'applied', action: '成功套用', source: 'library', sourceLabel: '本机模板' }],
    ['collectedCurrent', { operation: 'collected', action: '模板收录', source: 'current', sourceLabel: '本页样式' }],
    ['collectedReceived', { operation: 'collected', action: '模板收录', source: 'incoming', sourceLabel: '收到的分享' }],
  ]);
  const chartShareSourceLabels = new Map([
    ['all', '全部来源'], ['current', '本页样式'], ['incoming', '收到的分享'], ['library', '本机模板'],
  ]);
  const chartShareWindows = [
    { key: 'hours', label: '按小时 · 6 小时', unit: dayMs / 24, size: 6 },
    { key: 'days', label: '按日 · 7 天', unit: dayMs, size: 7 },
  ];
  let chartShareMetricState = null;
  let chartShareActivitySequence = 0;

  function emptyChartShareCounts() {
    return Object.fromEntries(chartShareMetricFields.map(field => [field, 0]));
  }

  function chartShareCount(counts, group) {
    const fields = (group?.fields || chartShareMetricFields).filter(field => {
      const source = group?.source || 'all';
      return source === 'all' || chartShareActivityFields.get(field)?.source === source;
    });
    return fields.reduce((total, field) => total + counts[field], 0);
  }

  function chartShareMetrics(accountId) {
    if (chartShareMetricState?.accountId !== accountId) {
      chartShareMetricState = {
        accountId,
        counts: emptyChartShareCounts(),
        activity: [],
        activityGeneration: 0,
        periods: { hours: new Map(), days: new Map() },
        startedAt: Date.now(),
        generation: 0,
        render: null,
      };
    }
    return chartShareMetricState;
  }

  function renderChartShareMetrics(state, message = '') {
    state.render?.(message);
  }

  function recordChartSharePeriod(metrics, field) {
    const now = Date.now();
    for (const { key, unit, size } of chartShareWindows) {
      const periods = metrics.periods[key];
      const start = Math.floor(now / unit) * unit;
      const latest = Math.max(start, ...periods.keys());
      const first = latest - (size * 2 - 1) * unit;
      if (start < first) continue;
      for (const time of periods.keys()) if (time < first) periods.delete(time);
      if (!periods.has(start)) periods.set(start, emptyChartShareCounts());
      periods.get(start)[field]++;
    }
  }

  function mountChartShareTrend(metrics) {
    const section = document.createElement('section');
    section.className = 'settings-chart-share-trend';
    const heading = document.createElement('h5');
    heading.id = 'settingsChartShareTrendHeading';
    heading.textContent = '分享趋势';
    section.setAttribute('aria-labelledby', heading.id);
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = '截至最近一次成功操作所在的 UTC 时段。仅统计本页面打开后的操作；打开前的桶标为未观测，不会伪装成真实零次。';
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const axis = document.createElement('select');
    axis.className = 'input select';
    axis.setAttribute('aria-label', '分享趋势时间范围');
    for (const choice of chartShareWindows) axis.appendChild(settingsOption(choice.key, choice.label));
    const metric = document.createElement('select');
    metric.className = 'input select';
    metric.setAttribute('aria-label', '分享趋势指标');
    metric.appendChild(settingsOption('all', '全部分项'));
    for (const group of chartShareMetricGroups) metric.appendChild(settingsOption(group.key, group.label));
    const csvExport = settingsButton('导出 CSV');
    const jsonExport = settingsButton('导出 JSON');
    const exportControls = document.createElement('div');
    exportControls.className = 'settings-chart-share-exports';
    exportControls.setAttribute('aria-label', '导出当前分享趋势');
    exportControls.append(csvExport, jsonExport);
    controls.append(axis, metric, exportControls);
    const comparison = document.createElement('fieldset');
    comparison.className = 'settings-chart-share-comparison';
    const comparisonTitle = document.createElement('legend');
    comparisonTitle.textContent = '与前一等长 UTC 窗口对照';
    const comparisonHint = document.createElement('p');
    comparisonHint.className = 'hint';
    comparisonHint.textContent = '按当前小时/日窗口、指标与来源比较相邻两段完整周期。需本页连续打开覆盖前一周期；自定义日期、最低次数和隐藏零次仅影响上方趋势，不改变周期对照。';
    const comparisonStatus = document.createElement('p');
    comparisonStatus.className = 'settings-chart-share-comparison-status';
    comparisonStatus.setAttribute('role', 'status');
    comparisonStatus.setAttribute('aria-live', 'polite');
    const comparisonRows = document.createElement('dl');
    comparisonRows.className = 'settings-chart-share-comparison-results';
    comparisonRows.setAttribute('aria-label', '分享趋势相邻周期差值');
    const comparisonControls = document.createElement('div');
    comparisonControls.className = 'settings-chart-share-exports';
    comparisonControls.setAttribute('aria-label', '导出相邻周期对照');
    const comparisonCsv = settingsButton('导出周期对照 CSV');
    const comparisonJson = settingsButton('导出周期对照 JSON');
    comparisonControls.append(comparisonCsv, comparisonJson);
    comparison.append(comparisonTitle, comparisonHint, comparisonStatus, comparisonRows, comparisonControls);
    const filters = document.createElement('details');
    filters.className = 'settings-chart-share-filters';
    const filterTitle = document.createElement('summary');
    filterTitle.textContent = '筛选趋势时段';
    const filterHelp = document.createElement('p');
    filterHelp.textContent = '起止日期均按 UTC、包含首尾日。筛选同时用于图表与下载；留空不限，不会补入当前窗口外的数据。';
    const filterFields = document.createElement('div');
    filterFields.className = 'settings-chart-share-filter-fields';
    function filterInput(kind, title, type) {
      const label = document.createElement('label');
      label.textContent = title;
      const input = document.createElement('input');
      input.className = 'input';
      input.type = type;
      input.dataset.chartShareFilter = kind;
      label.appendChild(input);
      filterFields.appendChild(label);
      return input;
    }
    const startDate = filterInput('start', 'UTC 起始日期', 'date');
    const endDate = filterInput('end', 'UTC 结束日期', 'date');
    const minimum = filterInput('minimum', '每时段至少成功次数', 'number');
    minimum.min = '0';
    minimum.max = '1000000';
    minimum.step = '1';
    const hideLabel = document.createElement('label');
    hideLabel.className = 'settings-chart-share-empty-filter';
    const hideEmpty = document.createElement('input');
    hideEmpty.type = 'checkbox';
    hideEmpty.dataset.chartShareFilter = 'hide-empty';
    const hideText = document.createElement('span');
    hideText.textContent = '隐藏零次时段';
    hideLabel.append(hideEmpty, hideText);
    const resetFilters = settingsButton('重置时段筛选');
    resetFilters.dataset.chartShareFilter = 'reset';
    const sourceLabel = document.createElement('label');
    sourceLabel.textContent = '操作来源';
    const source = document.createElement('select');
    source.className = 'input select';
    source.dataset.chartShareFilter = 'source';
    source.setAttribute('aria-label', '分享趋势操作来源');
    for (const [value, label] of chartShareSourceLabels) source.appendChild(settingsOption(value, label));
    source.value = 'all';
    sourceLabel.appendChild(source);
    filterFields.appendChild(sourceLabel);
    const coverageLabel = document.createElement('label');
    coverageLabel.textContent = '观测覆盖';
    const coverage = document.createElement('select');
    coverage.className = 'input select';
    coverage.dataset.chartShareFilter = 'coverage';
    coverage.setAttribute('aria-label', '分享趋势观测覆盖筛选');
    coverage.append(settingsOption('all', '全部覆盖状态'), settingsOption('observed', '完整观测'),
      settingsOption('partial', '部分观测'), settingsOption('unobserved', '尚未观测'));
    coverage.value = 'all';
    coverageLabel.appendChild(coverage);
    filterFields.appendChild(coverageLabel);
    filters.append(filterTitle, filterHelp, filterFields, hideLabel, resetFilters);
    const exportTemplate = document.createElement('details');
    exportTemplate.className = 'settings-chart-share-template';
    const templateTitle = document.createElement('summary');
    templateTitle.textContent = '趋势导出模板与字段';
    const templateLabel = document.createElement('label');
    templateLabel.textContent = '导出模板';
    const template = document.createElement('select');
    template.className = 'input select';
    template.dataset.chartShareTemplate = 'mode';
    template.append(settingsOption('full', '完整汇总（兼容原格式）'), settingsOption('compact', '精简计数'), settingsOption('custom', '自定义字段'));
    templateLabel.appendChild(template);
    const templateHelp = document.createElement('p');
    templateHelp.textContent = '完整汇总保留原格式。精简和自定义模板的 JSON 与 CSV 使用同一列清单；UTC 起点、次数和观测覆盖不可省略，避免将未观测误读为零。只影响本页下载，不保存到账号设置。';
    const fieldset = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = '自定义导出字段';
    fieldset.appendChild(legend);
    const exportFields = new Map([
      ['range', '时间范围'], ['metric', '指标编号'], ['metric_label', '指标名称'],
      ['timezone', '时区'], ['start_utc', 'UTC 起点（必选）'], ['count', '次数（必选）'], ['coverage', '观测覆盖（必选）'],
    ]);
    const fieldChecks = new Map();
    for (const [field, title] of exportFields) {
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = true;
      check.dataset.chartShareField = field;
      if (field === 'coverage') check.disabled = true;
      const fieldTitle = document.createElement('span');
      fieldTitle.textContent = title;
      label.append(check, fieldTitle);
      fieldChecks.set(field, check);
      fieldset.appendChild(label);
    }
    const templatePreview = document.createElement('p');
    templatePreview.className = 'settings-chart-share-field-preview';
    templatePreview.dataset.chartShareTemplate = 'preview';
    const resetTemplate = settingsButton('恢复完整导出模板');
    resetTemplate.dataset.chartShareTemplate = 'reset';
    exportTemplate.append(templateTitle, templateHelp, templateLabel, fieldset, templatePreview, resetTemplate);
    const summary = document.createElement('p');
    summary.className = 'settings-chart-share-summary';
    summary.setAttribute('aria-live', 'polite');
    summary.setAttribute('aria-atomic', 'true');
    const exportStatus = document.createElement('p');
    exportStatus.className = 'settings-chart-share-export-status';
    exportStatus.setAttribute('role', 'status');
    exportStatus.setAttribute('aria-live', 'polite');
    exportStatus.setAttribute('aria-atomic', 'true');
    const bars = document.createElement('dl');
    bars.className = 'settings-chart-share-periods';
    section.append(heading, hint, controls, filters, exportTemplate, comparison, summary, exportStatus, bars);

    function selectedRange() {
      const choice = chartShareWindows.find(candidate => candidate.key === axis.value) || chartShareWindows[0];
      const selectedGroup = chartShareMetricGroups.find(candidate => candidate.key === metric.value);
      const group = selectedGroup ? { ...selectedGroup, source: source.value }
        : { fields: chartShareMetricFields, source: source.value };
      return { ...choice, group, periods: metrics.periods[choice.key] };
    }
    function binsFor(choice) {
      if (!choice.periods.size) return [];
      const last = Math.max(...choice.periods.keys());
      return Array.from({ length: choice.size }, (_, index) => {
        const start = last - (choice.size - 1 - index) * choice.unit;
        const end = start + choice.unit;
        const coverage = end <= metrics.startedAt ? 'unobserved' : start < metrics.startedAt ? 'partial' : 'observed';
        return { start, count: choice.periods.has(start) ? chartShareCount(choice.periods.get(start), choice.group) : 0, coverage };
      });
    }
    function filterValues() {
      function utcDate(control) {
        if (control.validity?.badInput) return NaN;
        const value = control.value;
        if (!value) return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
        const time = Date.parse(`${value}T00:00:00.000Z`);
        return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
      }
      const from = utcDate(startDate);
      const to = utcDate(endDate);
      const count = minimum.value === '' ? 0 : Number(minimum.value);
      const validCount = /^(0|[1-9]\d{0,6})$/.test(minimum.value || '0') && Number.isSafeInteger(count) && count <= 1000000;
      const reversed = from !== null && to !== null && from > to;
      const validCoverage = ['all', 'observed', 'partial', 'unobserved'].includes(coverage.value);
      const invalid = Number.isNaN(from) || Number.isNaN(to) || !validCount || reversed || !chartShareSourceLabels.has(source.value) || !validCoverage;
      startDate.setAttribute('aria-invalid', String(Number.isNaN(from) || reversed));
      endDate.setAttribute('aria-invalid', String(Number.isNaN(to) || reversed));
      minimum.setAttribute('aria-invalid', String(!validCount));
      coverage.setAttribute('aria-invalid', String(!validCoverage));
      return {
        valid: !invalid, from, to, count, coverage: coverage.value,
        active: Boolean(startDate.value || endDate.value || count || hideEmpty.checked || source.value !== 'all' || coverage.value !== 'all'),
        export: { start_date_utc: startDate.value || null, end_date_utc: endDate.value || null,
          minimum_count: count, hide_empty: hideEmpty.checked, ...(source.value === 'all' ? {} : { source: source.value }),
          ...(coverage.value === 'all' ? {} : { coverage: coverage.value }) },
      };
    }
    function filteredBins(choice, filter) {
      return filter.valid ? binsFor(choice).filter(bin =>
        (filter.from === null || bin.start >= filter.from) &&
        (filter.to === null || bin.start < filter.to + dayMs) &&
        bin.count >= filter.count && (!hideEmpty.checked || bin.count > 0) &&
        (filter.coverage === 'all' || bin.coverage === filter.coverage)) : [];
    }
    function templateFields() {
      if (template.value === 'full') return [...exportFields.keys()];
      if (template.value === 'compact') return ['start_utc', 'count', 'coverage'];
      if (template.value !== 'custom') return [];
      return [...fieldChecks].filter(([, check]) => check.checked).map(([field]) => field);
    }
    function periodComparisonData() {
      const choice = selectedRange();
      const fields = comparisonFields(choice);
      if (chartShareMetricState !== metrics || !fields.length) return null;
      const anchor = Math.floor(Date.now() / choice.unit) * choice.unit - choice.unit;
      const currentStart = anchor - (choice.size - 1) * choice.unit;
      const currentEnd = anchor + choice.unit;
      const previousStart = currentStart - choice.size * choice.unit;
      if (previousStart < metrics.startedAt) return null;
      const aggregate = start => {
        const counts = Object.fromEntries(fields.map(field => [field, 0]));
        for (let index = 0; index < choice.size; index++) {
          const period = choice.periods.get(start + index * choice.unit);
          if (!period) continue;
          for (const field of fields) counts[field] += period[field] || 0;
        }
        return { start_utc: new Date(start).toISOString(), end_exclusive_utc: new Date(start + choice.size * choice.unit).toISOString(),
          counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0) };
      };
      const previous = aggregate(previousStart);
      const current = aggregate(currentStart);
      const rows = fields.map(field => {
        const descriptor = chartShareActivityFields.get(field);
        return { field, operation: descriptor.action, source: descriptor.sourceLabel,
          previous_count: previous.counts[field], current_count: current.counts[field],
          delta: current.counts[field] - previous.counts[field] };
      });
      return { schema: 'subhub.chart-share-period-comparison.v1', version: 1,
        range: choice.key, unit: choice.key === 'hours' ? 'hour' : 'day', window_size: choice.size,
        metric: metric.value, metric_label: choice.group.label || '全部分项', source: source.value,
        source_label: chartShareSourceLabels.get(source.value), exported_at_utc: new Date().toISOString(),
        sampling: '本页内存数据；仅比较面板连续开启期间完整覆盖的相邻 UTC 窗口，当前尚未结束的时段不计入，也不代表刷新或切换账号前的操作。',
        previous_period: previous, current_period: current,
        total_delta: current.total - previous.total, rows };
    }
    function comparisonFields(choice = selectedRange()) {
      return choice.group.fields.filter(field => {
        const descriptor = chartShareActivityFields.get(field);
        return descriptor && (choice.group.source === 'all' || descriptor.source === choice.group.source);
      });
    }
    function renderPeriodComparison() {
      const report = periodComparisonData();
      comparisonRows.replaceChildren();
      comparisonCsv.disabled = comparisonJson.disabled = !report;
      if (!report) {
        const choice = selectedRange();
        comparisonStatus.textContent = chartShareMetricState !== metrics
          ? '账号或页面快照已更改，请重新打开设置页后查看。'
          : comparisonFields(choice).length
            ? `需本页连续开启并覆盖前一 ${choice.size} 个 UTC ${choice.key === 'hours' ? '小时' : '日'}窗口后，才可比较等长周期。`
            : '当前指标与来源没有匹配操作，无法对照。';
        return;
      }
      for (const row of report.rows) {
        const term = document.createElement('dt');
        term.textContent = `${row.operation} · ${row.source}`;
        const value = document.createElement('dd');
        value.textContent = `${row.previous_count} → ${row.current_count}（${row.delta > 0 ? '+' : ''}${row.delta}）`;
        comparisonRows.append(term, value);
      }
      comparisonStatus.textContent = `前期 ${report.previous_period.start_utc} 至 ${report.previous_period.end_exclusive_utc} · 本期 ${report.current_period.start_utc} 至 ${report.current_period.end_exclusive_utc} · 合计变化 ${report.total_delta > 0 ? '+' : ''}${report.total_delta} 次。`;
    }
    function exportPeriodComparison(format) {
      const button = format === 'csv' ? comparisonCsv : comparisonJson;
      const report = periodComparisonData();
      if (!report || button.disabled || chartShareMetricState !== metrics) return;
      const signature = stateSignature();
      const columns = ['field', 'operation', 'source', 'previous_count', 'current_count', 'delta'];
      const rows = report.rows.map(row => columns.map(column => row[column]));
      const csvCell = value => /[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);
      const content = format === 'csv'
        ? `\ufeff${['schema', 'range', 'unit', 'window_size', 'metric', 'source_filter', 'source_filter_label', 'period', 'current_start_utc', 'current_end_exclusive_utc', 'previous_start_utc', 'previous_end_exclusive_utc', ...columns].join(',')}\r\n${rows.map(row => [
          report.schema, report.range, report.unit, report.window_size, report.metric, report.source, report.source_label,
          'previous-vs-current', report.current_period.start_utc, report.current_period.end_exclusive_utc,
          report.previous_period.start_utc, report.previous_period.end_exclusive_utc, ...row].map(csvCell).join(',')).join('\r\n')}\r\n`
        : JSON.stringify(report, null, 2);
      let url = '';
      try {
        const type = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
        url = URL.createObjectURL(new Blob([content], { type }));
        if (chartShareMetricState !== metrics || stateSignature() !== signature) {
          comparisonStatus.textContent = '账号、趋势或周期已变化，未下载过期对照；请重新查看后导出。';
          return;
        }
        const link = document.createElement('a');
        link.href = url;
        link.download = `subhub-chart-share-period-comparison-${report.range}-${report.metric}-${new Date().toISOString().slice(0, 10)}.${format}`;
        link.click();
        comparisonStatus.textContent = `已导出相邻 ${report.window_size} 个 UTC ${report.unit}窗口的 ${format.toUpperCase()} 对照，不含分享码或模板值。`;
      } catch {
        comparisonStatus.textContent = '周期对照下载失败，请检查浏览器下载权限后重试。';
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    }
    function validTemplate(fields) {
      return ['full', 'compact', 'custom'].includes(template.value) && fields.includes('start_utc') &&
        fields.includes('count') && fields.includes('coverage');
    }
    function renderTemplate() {
      for (const [field, check] of fieldChecks) check.disabled = template.value !== 'custom' || field === 'coverage';
      const fields = templateFields();
      templatePreview.textContent = validTemplate(fields)
        ? `文件字段 · ${fields.join(', ')}` : '字段无效：必须同时保留 UTC 起点、次数和观测覆盖，当前不能导出。';
    }
    function stateSignature() {
      const choice = selectedRange();
      const periods = [...choice.periods.entries()].sort(([left], [right]) => left - right)
        .map(([start, counts]) => [start, ...chartShareMetricFields.map(field => counts[field])]);
      return JSON.stringify([chartShareMetricState === metrics, metrics.generation, metrics.startedAt,
        Math.floor(Date.now() / choice.unit) * choice.unit, choice.key, metric.value,
        source.value, coverage.value, startDate.value, endDate.value, minimum.value, hideEmpty.checked, template.value, templateFields(), periods]);
    }
    function csvValue(value) {
      const text = String(value);
      return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    }
    function exportTrend(format) {
      if (chartShareMetricState !== metrics || !metrics.periods[selectedRange().key].size) {
        exportStatus.textContent = '当前分享趋势已失效或暂无成功操作，未生成文件。';
        return;
      }
      const signature = stateSignature();
      const choice = selectedRange();
      const label = choice.group?.label || '全部分项';
      const filter = filterValues();
      const fields = templateFields();
      const bins = filteredBins(choice, filter);
      const hasActivity = bins.some(bin => bin.count > 0);
      if (!filter.valid || !bins.length || !hasActivity || !validTemplate(fields)) {
        exportStatus.textContent = '筛选或字段无效、结果为空，未生成文件；请调整条件后重试。';
        return;
      }
      const observedFrom = new Date(metrics.startedAt).toISOString();
      const buckets = bins.map(bin => ({ start_utc: new Date(bin.start).toISOString(), count: bin.count, coverage: bin.coverage }));
      const flatRows = buckets.map(bucket => {
        const values = { range: choice.key, metric: metric.value, metric_label: label, timezone: 'UTC', ...bucket };
        return Object.fromEntries(fields.map(field => [field, values[field]]));
      });
      const data = {
        schema: 'subhub.chart-share-trend.v2', version: 2, range: choice.key, metric: metric.value,
        metric_label: label, timezone: 'UTC', observed_from_utc: observedFrom,
        coverage_model: 'session-start-bucket-v1',
        exported_at_utc: new Date().toISOString(), buckets,
      };
      if (filter.active) data.filters = filter.export;
      if (template.value !== 'full') {
        data.schema = 'subhub.chart-share-trend-template.v2';
        data.template = template.value;
        data.fields = fields;
        data.rows = flatRows;
        delete data.buckets;
      }
      const filterColumns = filter.active
        ? ['filter_start_date_utc', 'filter_end_date_utc', 'filter_minimum_count', 'filter_hide_empty', 'filter_source', 'filter_coverage'] : [];
      const filterMetadata = filter.active
        ? [filter.export.start_date_utc || '', filter.export.end_date_utc || '', filter.export.minimum_count,
          filter.export.hide_empty, chartShareSourceLabels.get(source.value), filter.export.coverage || 'all'] : [];
      const content = format === 'csv'
        ? `\ufeff${['range', 'metric', 'metric_label', 'timezone', 'start_utc', 'count', 'coverage', 'observed_from_utc', ...filterColumns].join(',')}\r\n${buckets.map(bucket => [choice.key, metric.value, label, 'UTC', bucket.start_utc, bucket.count, bucket.coverage, observedFrom,
          ...filterMetadata].map(csvValue).join(',')).join('\r\n')}\r\n`
        : JSON.stringify(data, null, 2);
      const output = format === 'csv' && template.value !== 'full'
        ? `\ufeff${['observed_from_utc', ...filterColumns, ...fields].join(',')}\r\n${flatRows.map(row => [
          observedFrom, ...filterMetadata, ...fields.map(field => row[field]),
        ].map(csvValue).join(',')).join('\r\n')}\r\n` : content;
      let url = '';
      try {
        const type = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
        url = URL.createObjectURL(new Blob([output], { type }));
        if (stateSignature() !== signature) {
          exportStatus.textContent = '趋势或筛选已变化，未下载过期数据；请重新导出。';
          return;
        }
        const link = document.createElement('a');
        link.href = url;
        link.download = `subhub-chart-share-trend-${choice.key}-${metric.value}-${new Date().toISOString().slice(0, 10)}.${format}`;
        link.click();
        exportStatus.textContent = `已导出 ${choice.key === 'hours' ? '按小时' : '按日'} · ${label} 的 ${format.toUpperCase()} 趋势文件。`;
      } catch {
        exportStatus.textContent = '趋势文件未能下载，请检查浏览器下载设置后重试。';
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    }

    function reset() {
      axis.value = 'hours';
      metric.value = 'all';
      source.value = 'all';
      coverage.value = 'all';
      startDate.value = endDate.value = minimum.value = '';
      hideEmpty.checked = false;
      template.value = 'full';
      for (const check of fieldChecks.values()) check.checked = true;
    }
    function render() {
      const choice = selectedRange();
      const { key, group, periods } = choice;
      bars.replaceChildren();
      exportStatus.textContent = '';
      const filter = filterValues();
      const selectedBins = filteredBins(choice, filter);
      const hasActivity = selectedBins.some(bin => bin.count > 0);
      renderTemplate();
      renderPeriodComparison();
      csvExport.disabled = jsonExport.disabled = !periods.size || chartShareMetricState !== metrics ||
        !selectedBins.length || !hasActivity || !validTemplate(templateFields());
      if (!filter.valid) {
        summary.textContent = '时段筛选无效：请输入有效 UTC 日期，起始日期不能晚于结束日期，最低次数为 0–1000000 的整数。';
        return;
      }
      if (!periods.size) {
        summary.textContent = '本页暂无成功操作，分享后会自动更新趋势。';
        return;
      }
      if (!selectedBins.length || (!hasActivity && filter.coverage === 'all')) {
        summary.textContent = '当前筛选没有匹配时段；没有匹配不代表来源不健康，重置筛选可查看原窗口。';
        return;
      }
      const bins = selectedBins.map(bin => {
        const iso = new Date(bin.start).toISOString();
        const time = key === 'hours' ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
        return { time, count: bin.count, coverage: bin.coverage };
      });
      const total = bins.reduce((sum, bin) => sum + bin.count, 0);
      const peak = Math.max(...bins.map(bin => bin.count));
      const range = `${bins[0].time} 至 ${bins.at(-1).time} UTC`;
      const coverageCounts = Object.fromEntries(['observed', 'partial', 'unobserved'].map(value =>
        [value, bins.filter(bin => bin.coverage === value).length]));
      summary.textContent = `${group?.label || '全部分项'} · ${chartShareSourceLabels.get(source.value)} · ${range} · 共 ${total} 次，峰值 ${peak} 次 · 完整观测 ${coverageCounts.observed} 段 · 部分观测 ${coverageCounts.partial} 段 · 未观测 ${coverageCounts.unobserved} 段 · 本页观测始于 ${new Date(metrics.startedAt).toISOString()}${filter.active ? ` · 筛选后 ${bins.length}/${choice.size} 个时段` : ''}`;
      for (const bin of bins) {
        const row = document.createElement('div');
        row.dataset.coverage = bin.coverage;
        const time = document.createElement('dt');
        time.textContent = bin.time;
        const value = document.createElement('dd');
        const bar = document.createElement('progress');
        bar.setAttribute('aria-hidden', 'true');
        bar.max = peak || 1;
        bar.value = bin.count;
        const count = document.createElement('strong');
        count.textContent = bin.coverage === 'unobserved'
          ? '未观测；0 不代表确认零次'
          : bin.coverage === 'partial' ? `部分观测 · ${bin.count} 次，不能代表完整时段` : `${bin.count} 次 · 完整观测`;
        value.append(bar, count);
        row.append(time, value);
        bars.appendChild(row);
      }
    }
    axis.addEventListener('change', render);
    metric.addEventListener('change', render);
    for (const input of [startDate, endDate, minimum, hideEmpty, source, coverage]) input.addEventListener('change', render);
    template.addEventListener('change', render);
    for (const check of fieldChecks.values()) check.addEventListener('change', render);
    resetFilters.addEventListener('click', () => {
      startDate.value = endDate.value = minimum.value = '';
      source.value = 'all';
      coverage.value = 'all';
      hideEmpty.checked = false;
      render();
      startDate.focus();
    });
    resetTemplate.addEventListener('click', () => {
      template.value = 'full';
      for (const check of fieldChecks.values()) check.checked = true;
      render();
      template.focus();
    });
    csvExport.addEventListener('click', () => exportTrend('csv'));
    jsonExport.addEventListener('click', () => exportTrend('json'));
    comparisonCsv.addEventListener('click', () => exportPeriodComparison('csv'));
    comparisonJson.addEventListener('click', () => exportPeriodComparison('json'));
    reset();
    return { section, render, reset };
  }

  function validChartTemplates(rows) {
    return rows.length <= chartTemplateLimit && rows.every(row => row && Object.keys(row).length === 3 &&
      validPresetName(row.name) && (row.group === '' || validPresetName(row.group)) &&
      typeof row.code === 'string' && row.code && chartStyleCode(parseChartStyleCode(row.code)) === row.code) &&
      new Set(rows.map(row => row.name.normalize().toLowerCase())).size === rows.length;
  }

  function validChartStyle(style) {
    return style && Object.keys(style).length === 5 && decisionChartTemplates.has(style.mode) && chartColors.has(style.color) &&
      ['empty', 'mark', 'newest'].every(key => typeof style[key] === 'boolean');
  }

  function chartForExport(chart, style) {
    if (!chart || !validChartStyle(style)) return null;
    const periods = chart.periods.filter(period => style.empty || period.imports + period.retained);
    if (style.newest) periods.reverse();
    const layout = decisionChartTemplates.get(style.mode);
    const columns = ['field', 'decision', 'unit', 'start_utc', ...layout.columns];
    if (style.mark) columns.push('selected');
    return { ...chart, periods, layout, columns, style, ink: chartColors.get(style.color).ink };
  }

  function decisionTrendCsv(chart) {
    const header = chart.columns.join(',');
    const lines = chart.periods.map(period => {
      const start = new Date(period.start).toISOString().replace(/^\+/, "'+");
      const values = [chart.field, chart.filter, chart.unit, start, ...decisionChartValues(period, chart.style.mode)];
      if (chart.style.mark) values.push(period.selected);
      return values.join(',');
    });
    return `\ufeff${header}\r\n${lines.join('\r\n')}\r\n`;
  }

  function decisionTrendSvg(chart) {
    const { periods, range, peak, total, label, filter, unit, layout, style, ink } = chart;
    const template = style.mode;
    const choice = { all: '全部取舍', import: '使用文件', local: '保留本机' }[filter];
    const totals = template === 'totals';
    const percent = template === 'percent';
    const title = `取舍趋势 · ${label} · ${choice}${template === 'full' ? '' : ` · ${layout.label}`}`;
    const summary = `${range} · 共 ${total} 项 · 峰值 ${peak} 项`;
    const order = `${style.newest ? '由新到旧' : '由旧到新'}${style.empty ? '' : ' · 省略空时段'}`;
    const legend = totals ? '<text x="774" y="74">总数（项）</text>' : `
        <rect x="618" y="58" width="18" height="18" fill="${ink}"/><text x="644" y="74">使用文件</text>
        <rect x="748" y="58" width="18" height="18" fill="url(#retained)"/><text x="774" y="74">保留本机</text>`;
    const span = 840 / periods.length;
    const bars = periods.map((period, index) => {
      const center = 36 + span * (index + .5);
      const count = period.imports + period.retained;
      const base = 288;
      const denominator = percent ? count || 1 : peak;
      const stacked = Math.round(150 * count / denominator);
      const solid = totals ? stacked : Math.round(150 * period.imports / denominator);
      const tick = unit === 'hour' ? period.time.slice(-5) : period.time.slice(-5).replace('-', '/');
      const [imports, retained] = decisionChartValues(period, template);
      const detail = percent ? (count ? `${imports}% / ${retained}%` : '—') : `${period.imports} / ${period.retained}`;
      const highlight = style.mark && period.selected;
      return `<g transform="translate(${center} 0)">
        <title>${period.time} UTC，${decisionChartBreakdown(period, template)}</title>
        ${highlight ? `<rect x="-53" y="104" width="106" height="260" rx="10" fill="${ink}" fill-opacity="0.06" stroke="${ink}" stroke-width="2"/>` : ''}
        ${totals ? '' : `<rect x="-28" y="${base - stacked}" width="56" height="${stacked - solid}" fill="url(#retained)"/>`}
        <rect x="-28" y="${base - solid}" width="56" height="${solid}" fill="${ink}"/>
        <text y="${base - stacked - 10}" font-weight="bold">${count || '—'}</text>
        <text y="313" font-weight="bold">${tick}</text>
        ${totals ? '' : `<text y="337" font-size="${percent ? 13 : 15}">${detail}</text>`}
        ${highlight ? `<text y="356" font-size="14" fill="${ink}">已选</text>` : ''}
      </g>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 912 388" width="912" height="388" role="img" aria-labelledby="title description">
      <title id="title">${title}</title><desc id="description">${summary}。${order}。${layout.hint}</desc>
      <defs><pattern id="retained" patternUnits="userSpaceOnUse" width="8" height="8">
        <rect width="8" height="8" fill="#fff"/><path d="M-2 2L2 -2M0 8L8 0M6 10L10 6" stroke="${ink}" stroke-width="3"/>
      </pattern></defs>
      <rect width="912" height="388" rx="12" fill="#fff"/>
      <g font-family="sans-serif" font-size="17" fill="#172e49">
        <text x="36" y="39" font-size="23" font-weight="bold">${title}</text>
        <text x="36" y="378" font-size="13">${order}</text>
        <text x="36" y="75">${summary}</text>
        ${legend}
        <path d="M36 288H876" stroke="#8e9cad"/><g text-anchor="middle">${bars.join('')}</g>
      </g>
    </svg>`;
  }

  function chartStyleCode(style) {
    if (!validChartStyle(style)) return '';
    const flags = [style.empty, style.mark, style.newest].map(Number).join('');
    return `subhub-reminder-chart.v1:${style.mode}|${style.color}|${flags}`;
  }

  function parseChartStyleCode(text) {
    if (text.length > 96) return null;
    const code = text.trim();
    const match = /^subhub-reminder-chart\.v1:([a-z]+)\|([a-z]+)\|([01]{3})$/.exec(code);
    if (!match) return null;
    const [, mode, color, flags] = match;
    const style = { mode, color, empty: flags[0] === '1', mark: flags[1] === '1', newest: flags[2] === '1' };
    return validChartStyle(style) ? style : null;
  }

  function chartStyleSharing(editor, accountId, read, ready, useStyle) {
    const panel = document.createElement('details');
    panel.className = 'settings-chart-sharing';
    const title = document.createElement('summary');
    title.textContent = '分享或接收图表模板';
    const hint = document.createElement('p');
    hint.textContent = '分享码只包含当前五项样式。粘贴后可逐项对照，套用只更新本页预览和下载。需要保留时请另行保存。';
    const copy = settingsButton('复制当前样式分享码');
    const output = document.createElement('input');
    output.className = 'input';
    output.readOnly = true;
    output.setAttribute('aria-label', '待复制的图表模板分享码');
    const input = document.createElement('input');
    input.className = 'input';
    input.id = 'settingsChartShareInput';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'subhub-reminder-chart.v1:…';
    const label = document.createElement('label');
    label.htmlFor = input.id;
    label.textContent = '收到的图表模板分享码';
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const preview = settingsButton('对照模板');
    const discard = settingsButton('清除分享码');
    const apply = settingsButton('套用分享样式');
    const feedback = document.createElement('p');
    feedback.setAttribute('role', 'status');
    feedback.id = 'settingsChartShareStatus';
    const diff = document.createElement('ul');
    diff.id = 'settingsChartShareDiff';
    diff.tabIndex = -1;
    diff.setAttribute('aria-label', '当前样式与分享样式对照');
    apply.setAttribute('aria-describedby', `${feedback.id} ${diff.id}`);
    controls.append(preview, discard);
    panel.append(title, hint, copy, output, label, input, controls, feedback, diff, apply);
    editor.appendChild(panel);
    const metrics = chartShareMetrics(accountId);
    const metricsPanel = document.createElement('section');
    metricsPanel.className = 'settings-chart-share-stats';
    metricsPanel.setAttribute('aria-label', '图表分享统计');
    const metricsTitle = document.createElement('h4');
    metricsTitle.textContent = '本页分享统计';
    const metricsHint = document.createElement('p');
    metricsHint.className = 'hint';
    metricsHint.textContent = '只统计本页当前账号的成功操作；复制成功仅表示浏览器剪贴板写入成功，不代表对方已收到或采用。计数仅保存在内存，刷新、登出或切换账号后重置，不保存分享码。';
    const trend = mountChartShareTrend(metrics);
    const metricsList = document.createElement('dl');
    metricsList.className = 'settings-chart-share-metrics';
    const metricItems = [];
    function addMetric(key, label) {
      const row = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = label;
      const definition = document.createElement('dd');
      const value = document.createElement('strong');
      const detail = document.createElement('span');
      definition.append(value, detail);
      row.append(term, definition);
      metricsList.appendChild(row);
      metricItems.push({ key, value, detail });
    }
    addMetric('generated', '分享码生成');
    addMetric('copiedCurrent', '复制成功');
    addMetric('comparedShared', '成功对照');
    addMetric('appliedShared', '成功套用');
    addMetric('collectedCurrent', '模板收录');
    const activityPanel = document.createElement('details');
    activityPanel.className = 'settings-chart-share-activity';
    const activityTitle = document.createElement('summary');
    activityTitle.textContent = `最近分享操作 · 最多 ${chartShareActivityLimit} 条`;
    const activityHint = document.createElement('p');
    activityHint.className = 'hint';
    activityHint.textContent = '只保留本页最近成功操作的时间、类型和来源；可组合操作、来源及 UTC 日期筛选，首尾日期均包含。不会记录分享码、模板字段值或账号。';
    const activityControls = document.createElement('div');
    activityControls.className = 'settings-audit-controls settings-chart-share-activity-controls';
    const activityOperationLabel = document.createElement('label');
    activityOperationLabel.textContent = '按操作筛选';
    const activityOperation = document.createElement('select');
    activityOperation.className = 'input select';
    activityOperation.dataset.chartShareActivity = 'operation';
    activityOperation.setAttribute('aria-label', '分享操作流水筛选');
    activityOperation.append(settingsOption('all', '全部操作'), ...chartShareMetricGroups.map(group => settingsOption(group.key, group.label)));
    activityOperation.value = 'all';
    activityOperationLabel.appendChild(activityOperation);
    const activitySourceLabel = document.createElement('label');
    activitySourceLabel.textContent = '按来源筛选';
    const activitySource = document.createElement('select');
    activitySource.className = 'input select';
    activitySource.dataset.chartShareActivity = 'source';
    activitySource.setAttribute('aria-label', '分享操作来源筛选');
    activitySource.append(settingsOption('all', '全部来源'), settingsOption('current', '本页样式'),
      settingsOption('incoming', '收到的分享'), settingsOption('library', '本机模板'));
    activitySource.value = 'all';
    activitySourceLabel.appendChild(activitySource);
    const activityStartLabel = document.createElement('label');
    activityStartLabel.textContent = '开始 UTC 日期（含）';
    const activityStart = document.createElement('input');
    activityStart.className = 'input';
    activityStart.type = 'date';
    activityStart.dataset.chartShareActivity = 'start-date';
    activityStart.setAttribute('aria-label', '分享流水开始 UTC 日期（含）');
    activityStartLabel.appendChild(activityStart);
    const activityEndLabel = document.createElement('label');
    activityEndLabel.textContent = '结束 UTC 日期（含）';
    const activityEnd = document.createElement('input');
    activityEnd.className = 'input';
    activityEnd.type = 'date';
    activityEnd.dataset.chartShareActivity = 'end-date';
    activityEnd.setAttribute('aria-label', '分享流水结束 UTC 日期（含）');
    activityEndLabel.appendChild(activityEnd);
    const activityJson = settingsButton('导出流水 JSON');
    const activityCsv = settingsButton('导出流水 CSV');
    const activityReset = settingsButton('重置全部筛选');
    activityJson.dataset.chartShareActivity = 'json';
    activityCsv.dataset.chartShareActivity = 'csv';
    activityReset.dataset.chartShareActivity = 'reset';
    activityControls.append(activityOperationLabel, activitySourceLabel, activityStartLabel, activityEndLabel,
      activityJson, activityCsv, activityReset);
    const activityRows = document.createElement('div');
    activityRows.dataset.chartShareActivity = 'rows';
    activityRows.setAttribute('role', 'list');
    activityRows.setAttribute('aria-label', '本页分享操作流水');
    activityRows.tabIndex = -1;
    const activityBreakdown = document.createElement('fieldset');
    activityBreakdown.className = 'settings-chart-share-activity-breakdown';
    const activityBreakdownTitle = document.createElement('legend');
    activityBreakdownTitle.textContent = '操作 × 来源统计';
    const activityBreakdownHelp = document.createElement('p');
    activityBreakdownHelp.className = 'hint';
    activityBreakdownHelp.textContent = '交叉统计复用当前流水筛选，仅聚合本页最近保留的成功事件；不推断用户收到或采用分享。';
    const activityBreakdownRows = document.createElement('dl');
    activityBreakdownRows.dataset.chartShareBreakdown = 'rows';
    activityBreakdownRows.setAttribute('aria-label', '分享操作与来源交叉统计');
    const activityBreakdownControls = document.createElement('div');
    activityBreakdownControls.className = 'settings-chart-share-exports';
    const activityBreakdownJson = settingsButton('导出交叉统计 JSON');
    const activityBreakdownCsv = settingsButton('导出交叉统计 CSV');
    activityBreakdownJson.dataset.chartShareBreakdown = 'json';
    activityBreakdownCsv.dataset.chartShareBreakdown = 'csv';
    activityBreakdownControls.append(activityBreakdownJson, activityBreakdownCsv);
    const activityBreakdownStatus = document.createElement('p');
    activityBreakdownStatus.dataset.chartShareBreakdown = 'status';
    activityBreakdownStatus.setAttribute('role', 'status');
    activityBreakdownStatus.setAttribute('aria-live', 'polite');
    activityBreakdown.append(activityBreakdownTitle, activityBreakdownHelp, activityBreakdownRows,
      activityBreakdownControls, activityBreakdownStatus);
    const activityStatus = document.createElement('p');
    activityStatus.setAttribute('role', 'status');
    activityStatus.setAttribute('aria-live', 'polite');
    activityStatus.id = `settingsChartShareActivityStatus-${++chartShareActivitySequence}`;
    activityStart.setAttribute('aria-describedby', activityStatus.id);
    activityEnd.setAttribute('aria-describedby', activityStatus.id);
    activityPanel.append(activityTitle, activityHint, activityControls, activityStatus, activityBreakdown, activityRows);
    const clearMetrics = settingsButton('清空本页分享统计');
    const metricsStatus = document.createElement('p');
    metricsStatus.setAttribute('role', 'status');
    metricsStatus.setAttribute('aria-live', 'polite');
    metricsPanel.append(metricsTitle, metricsHint, metricsList, trend.section, activityPanel, clearMetrics, metricsStatus);
    editor.appendChild(metricsPanel);
    let confirmingMetricsClear = false;
    function parseActivityDate(control) {
      const value = control.value;
      if (control.validity?.badInput) return false;
      if (!value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const time = Date.parse(`${value}T00:00:00.000Z`);
      return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : false;
    }
    function activityDateRange() {
      const start = parseActivityDate(activityStart);
      const end = parseActivityDate(activityEnd);
      if (start === false) return { valid: false, invalid: 'start', message: '开始日期无效；请使用真实的 UTC 日历日期。' };
      if (end === false) return { valid: false, invalid: 'end', message: '结束日期无效；请使用真实的 UTC 日历日期。' };
      if (start !== null && end !== null && start > end) {
        return { valid: false, invalid: 'range', message: '开始日期晚于结束日期；请调整 UTC 日期范围。' };
      }
      return { valid: true, start, end: end === null ? null : end + dayMs };
    }
    function filteredActivity() {
      const range = activityDateRange();
      if (!range.valid) return null;
      return metrics.activity.filter(event => {
        const descriptor = chartShareActivityFields.get(event.field);
        const time = Date.parse(event.at_utc);
        return descriptor && Number.isFinite(time) &&
          (activityOperation.value === 'all' || descriptor.operation === activityOperation.value) &&
          (activitySource.value === 'all' || descriptor.source === activitySource.value) &&
          (range.start === null || time >= range.start) && (range.end === null || time < range.end);
      });
    }
    function activityBreakdownData(events) {
      const total = events.length;
      const rows = [...chartShareActivityFields].map(([field, descriptor]) => {
        const count = events.filter(event => event.field === field).length;
        return { field, operation: descriptor.operation, operation_label: descriptor.action,
          source: descriptor.source, source_label: descriptor.sourceLabel, count,
          share_percent: total ? Math.round(count / total * 10000) / 100 : 0 };
      });
      return { schema: 'subhub.chart-share-activity-breakdown.v1', version: 1,
        generated_at_utc: new Date().toISOString(),
        filters: { operation: activityOperation.value, source: activitySource.value,
          start_date_utc: activityStart.value || null, end_date_utc: activityEnd.value || null },
        retained_events: metrics.activity.length, filtered_events: total,
        sampling: `仅本页最近 ${chartShareActivityLimit} 条成功事件，刷新、登出或切换账号后重置。`, rows };
    }
    function renderActivityBreakdown(events, range) {
      const report = activityBreakdownData(events);
      activityBreakdownRows.replaceChildren(...report.rows.map(row => {
        const term = document.createElement('dt');
        term.textContent = `${row.operation_label} · ${row.source_label}`;
        const value = document.createElement('dd');
        value.textContent = `${row.count} 次 · ${row.share_percent}%`;
        return [term, value];
      }).flat());
      activityBreakdownJson.disabled = activityBreakdownCsv.disabled = !range.valid || !events.length || chartShareMetricState !== metrics;
      activityBreakdownStatus.textContent = !range.valid ? range.message
        : events.length ? `当前筛选 ${events.length}/${metrics.activity.length} 条；每行占比以筛选内事件为分母，所有计数仅代表本机留存样本。`
          : '当前筛选没有可统计的分享事件。';
    }
    function exportActivityBreakdown(format) {
      const button = format === 'json' ? activityBreakdownJson : activityBreakdownCsv;
      const events = filteredActivity();
      if (!ready() || chartShareMetricState !== metrics || button.disabled || !events?.length) return;
      const generation = metrics.activityGeneration;
      const report = activityBreakdownData(events);
      const signature = JSON.stringify([report.filters, events]);
      const columns = ['field', 'operation', 'operation_label', 'source', 'source_label', 'count', 'share_percent'];
      const csvCell = value => /[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);
      const content = format === 'json' ? JSON.stringify(report, null, 2)
        : `\ufeff${['schema', 'version', 'filter_operation', 'filter_source', 'filter_start_date_utc', 'filter_end_date_utc', 'retained_events', 'filtered_events', 'generated_at_utc', ...columns].join(',')}\r\n${report.rows.map(row => [
          report.schema, report.version, report.filters.operation, report.filters.source, report.filters.start_date_utc || '',
          report.filters.end_date_utc || '', report.retained_events, report.filtered_events, report.generated_at_utc,
          ...columns.map(column => row[column]),
        ].map(csvCell).join(',')).join('\r\n')}\r\n`;
      let url = '';
      try {
        const type = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
        url = URL.createObjectURL(new Blob([content], { type }));
        const latestEvents = filteredActivity();
        const latestFilters = { operation: activityOperation.value, source: activitySource.value,
          start_date_utc: activityStart.value || null, end_date_utc: activityEnd.value || null };
        if (!ready() || chartShareMetricState !== metrics || metrics.activityGeneration !== generation ||
            JSON.stringify([latestFilters, latestEvents]) !== signature) {
          activityBreakdownStatus.textContent = '操作流水或筛选已变化，未下载过期统计；请重新查看后导出。';
          return;
        }
        const link = document.createElement('a');
        link.href = url;
        link.download = `subhub-chart-share-activity-breakdown.${format}`;
        link.click();
        activityBreakdownStatus.textContent = `已导出 ${events.length} 条筛选内事件的操作 × 来源统计（${format.toUpperCase()}），不含分享码或模板值。`;
      } catch {
        activityBreakdownStatus.textContent = '交叉统计下载失败，请检查浏览器下载权限后重试。';
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    }
    function renderActivity(message = '') {
      const range = activityDateRange();
      const events = range.valid ? filteredActivity() : [];
      activityRows.replaceChildren(...events.map(event => {
        const descriptor = chartShareActivityFields.get(event.field);
        const row = document.createElement('div');
        row.setAttribute('role', 'listitem');
        const time = document.createElement('time');
        time.dateTime = event.at_utc;
        time.textContent = event.at_utc.replace('T', ' ').replace('.000Z', ' UTC');
        const detail = document.createElement('span');
        detail.textContent = `${descriptor.action} · ${descriptor.sourceLabel}`;
        row.append(time, detail);
        return row;
      }));
      activityRows.tabIndex = events.length ? 0 : -1;
      activityStart.setAttribute('aria-invalid', String(range.invalid === 'start' || range.invalid === 'range'));
      activityEnd.setAttribute('aria-invalid', String(range.invalid === 'end' || range.invalid === 'range'));
      activityJson.disabled = activityCsv.disabled = !range.valid || !events.length || chartShareMetricState !== metrics;
      activityStatus.textContent = message || (!range.valid ? range.message : metrics.activity.length
        ? events.length ? `显示 ${events.length}/${metrics.activity.length} 条本页操作，最多保留 ${chartShareActivityLimit} 条；日期按 UTC 计算，首尾日期均包含。`
          : '当前操作、来源或 UTC 日期范围没有匹配流水；请调整筛选后再导出。'
        : '暂无成功操作；完成分享、对照、套用或收录后会在这里显示。');
      renderActivityBreakdown(events, range);
    }
    function exportActivity(format) {
      const button = format === 'json' ? activityJson : activityCsv;
      const events = filteredActivity();
      if (!ready() || chartShareMetricState !== metrics || button.disabled || !events?.length) return;
      const generation = metrics.activityGeneration;
      const filters = { operation: activityOperation.value, source: activitySource.value,
        start_date_utc: activityStart.value || null, end_date_utc: activityEnd.value || null };
      const signature = JSON.stringify([filters, events]);
      const rows = events.map(event => {
        const descriptor = chartShareActivityFields.get(event.field);
        return { at_utc: event.at_utc, action: descriptor.action, source: descriptor.sourceLabel };
      });
      const data = { schema: 'subhub.chart-share-activity.v1', version: 1,
        filters,
        exported_at_utc: new Date().toISOString(), events: rows };
      const csvCell = value => `"${String(value).replace(/"/g, '""')}"`;
      const content = format === 'json' ? JSON.stringify(data, null, 2)
        : `\ufefffilter_start_date_utc,filter_end_date_utc,at_utc,action,source\r\n${rows.map(row => [filters.start_date_utc || '', filters.end_date_utc || '', row.at_utc, row.action, row.source].map(csvCell).join(',')).join('\r\n')}\r\n`;
      let url = '';
      try {
        const type = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
        url = URL.createObjectURL(new Blob([content], { type }));
        if (!ready() || chartShareMetricState !== metrics || metrics.activityGeneration !== generation ||
            JSON.stringify([{ operation: activityOperation.value, source: activitySource.value,
              start_date_utc: activityStart.value || null, end_date_utc: activityEnd.value || null }, filteredActivity()]) !== signature) {
          URL.revokeObjectURL(url);
          activityStatus.textContent = '流水或筛选已变化，未下载过期数据；请重新导出。';
          return;
        }
        const link = document.createElement('a');
        link.href = url;
        link.download = `subhub-chart-share-activity.${format}`;
        link.click();
        activityStatus.textContent = `已导出 ${rows.length} 条本页操作流水（${format.toUpperCase()}），不含分享码或模板值。`;
      } catch {
        activityStatus.textContent = '流水下载失败，请检查浏览器下载权限后重试。';
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    }
    activityOperation.addEventListener('change', () => renderActivity());
    activitySource.addEventListener('change', () => renderActivity());
    activityStart.addEventListener('input', () => renderActivity());
    activityEnd.addEventListener('input', () => renderActivity());
    activityStart.addEventListener('change', () => renderActivity());
    activityEnd.addEventListener('change', () => renderActivity());
    activityReset.addEventListener('click', () => {
      if (!ready() || chartShareMetricState !== metrics) return;
      activityOperation.value = 'all';
      activitySource.value = 'all';
      activityStart.value = '';
      activityEnd.value = '';
      renderActivity('已重置所有流水筛选。');
      activityOperation.focus();
    });
    activityJson.addEventListener('click', () => exportActivity('json'));
    activityCsv.addEventListener('click', () => exportActivity('csv'));
    activityBreakdownJson.addEventListener('click', () => exportActivityBreakdown('json'));
    activityBreakdownCsv.addEventListener('click', () => exportActivityBreakdown('csv'));
    function renderMetrics(message = '') {
      const counts = metrics.counts;
      const copied = counts.copiedCurrent + counts.copiedLibrary;
      const compared = counts.comparedShared + counts.comparedLibrary;
      const applied = counts.appliedShared + counts.appliedLibrary;
      const collected = counts.collectedCurrent + counts.collectedReceived;
      const values = {
        generated: [counts.generated, '本页生成'],
        copiedCurrent: [copied, `当前样式 ${counts.copiedCurrent} · 模板库 ${counts.copiedLibrary}`],
        comparedShared: [compared, `收到的分享码 ${counts.comparedShared} · 模板库 ${counts.comparedLibrary}`],
        appliedShared: [applied, `收到的分享码 ${counts.appliedShared} · 模板库 ${counts.appliedLibrary}`],
        collectedCurrent: [collected, `当前样式 ${counts.collectedCurrent} · 收到的分享 ${counts.collectedReceived}`],
      };
      for (const metric of metricItems) {
        const [value, detail] = values[metric.key];
        metric.value.textContent = `${value} 次`;
        metric.detail.textContent = detail;
      }
      const hasMetrics = chartShareMetricFields.some(field => counts[field] > 0);
      clearMetrics.disabled = !hasMetrics;
      clearMetrics.textContent = confirmingMetricsClear ? '再次确认清空本页统计' : '清空本页分享统计';
      if (message) metricsStatus.textContent = message;
      trend.render();
      renderActivity();
    }
    metrics.render = renderMetrics;
    renderMetrics();
    function recordMetric(field) {
      if (!ready() || chartShareMetricState !== metrics) return false;
      if (!chartShareActivityFields.has(field)) return false;
      metrics.counts[field]++;
      metrics.activityGeneration++;
      metrics.activity.unshift({ at_utc: new Date().toISOString(), field });
      if (metrics.activity.length > chartShareActivityLimit) metrics.activity.length = chartShareActivityLimit;
      recordChartSharePeriod(metrics, field);
      confirmingMetricsClear = false;
      renderChartShareMetrics(metrics, '本页成功操作统计已更新。');
      return true;
    }
    clearMetrics.addEventListener('click', () => {
      if (!ready() || chartShareMetricState !== metrics) return;
      if (!confirmingMetricsClear) {
        confirmingMetricsClear = true;
        renderMetrics('再次点击以清空本页统计；不会更改模板库或分享码。');
        return;
      }
      for (const field of chartShareMetricFields) metrics.counts[field] = 0;
      metrics.activity.length = 0;
      metrics.activityGeneration++;
      metrics.generation++;
      metrics.startedAt = Date.now();
      for (const periods of Object.values(metrics.periods)) periods.clear();
      confirmingMetricsClear = false;
      trend.reset();
      renderChartShareMetrics(metrics, '已清空本页分享统计。');
    });
    metricsPanel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !confirmingMetricsClear) return;
      event.preventDefault();
      confirmingMetricsClear = false;
      renderMetrics('已取消清空统计，模板库未更改。');
      clearMetrics.focus();
    });
    let ticket = 0;
    let plan;

    function reset(clear = false) {
      ticket++;
      plan = null;
      if (clear) input.value = '';
      output.value = feedback.textContent = '';
      output.hidden = apply.disabled = diff.hidden = true;
      preview.disabled = discard.disabled = !input.value;
      diff.replaceChildren();
    }
    reset();
    input.addEventListener('input', () => reset());
    async function copyCode(code, source = 'current', generated = false, trigger = copy) {
      if (!ready()) return;
      reset();
      panel.open = true;
      if (!code) {
        feedback.textContent = '当前样式无效，请检查统计方式和配色。';
        return;
      }
      const pending = ticket;
      const restoreFocus = !document.activeElement || document.activeElement === trigger ||
        document.activeElement === document.body || document.activeElement === document.documentElement;
      output.value = code;
      output.hidden = discard.disabled = false;
      if (generated) recordMetric('generated');
      const generation = metrics.generation;
      try {
        await globalThis.navigator.clipboard.writeText(code);
        if (!ready()) return;
        if (metrics.generation === generation) recordMetric(source === 'library' ? 'copiedLibrary' : 'copiedCurrent');
        if (ticket === pending) feedback.textContent = '已复制图表模板分享码。';
      } catch {
        if (ticket !== pending || !ready()) return;
        restoreClipboardFocus(trigger, output, restoreFocus);
        feedback.textContent = '请手动复制已选中的分享码。';
      }
    }
    copy.addEventListener('click', () => copyCode(chartStyleCode(read()), 'current', true));
    function previewCode(code, current) {
      if (!ready()) return;
      panel.open = true;
      input.value = code;
      reset();
      const incoming = parseChartStyleCode(input.value);
      const local = read();
      if (!incoming || !validChartStyle(local)) {
        feedback.textContent = '无法对照，请检查分享码版本、内容和当前样式。';
        return;
      }
      const fields = [
        ['mode', '统计方式', value => decisionChartTemplates.get(value).label],
        ['color', '图表配色', value => chartColors.get(value).label],
        ['empty', '空时段', value => value ? '保留' : '省略'],
        ['mark', '选中标记', value => value ? '显示' : '隐藏'],
        ['newest', '时间顺序', value => value ? '最新在前' : '最早在前'],
      ];
      let changes = 0;
      for (const [field, name, describe] of fields) {
        const row = document.createElement('li');
        const same = local[field] === incoming[field];
        if (!same) changes++;
        row.textContent = `${name} · ${describe(local[field])}` + (same ? '（相同）' : ` → ${describe(incoming[field])}`);
        diff.appendChild(row);
      }
      diff.hidden = false;
      feedback.textContent = changes ? `${changes} 项不同，套用将替换当前样式。` : '五项均与当前样式一致。';
      apply.disabled = !changes;
      plan = { incoming, original: chartStyleCode(local), text: input.value, current };
      recordMetric(typeof current === 'function' ? 'comparedLibrary' : 'comparedShared');
      if (current) diff.focus();
    }
    preview.addEventListener('click', () => previewCode(input.value));
    function reviewedCode() {
      if (!plan || plan.text !== input.value || plan.original !== chartStyleCode(read()) ||
          (plan.current && !plan.current())) return '';
      return chartStyleCode(plan.incoming);
    }
    function applyPlan() {
      if (!plan || apply.disabled || !ready()) return;
      if (!reviewedCode()) {
        reset();
        feedback.textContent = '内容已变化，请重新对照。';
        return false;
      }
      const fromLibrary = typeof plan.current === 'function';
      useStyle(plan.incoming);
      recordMetric(fromLibrary ? 'appliedLibrary' : 'appliedShared');
      reset(true);
      feedback.textContent = '已套用分享样式，尚未保存。';
      copy.focus();
      return true;
    }
    apply.addEventListener('click', () => applyPlan());
    function clear() {
      reset(true);
      input.focus();
    }
    discard.addEventListener('click', clear);
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || discard.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      clear();
    });
    return { reset, previewCode, copyCode, reviewedCode,
      recordCollection(received) { recordMetric(received ? 'collectedReceived' : 'collectedCurrent'); } };
  }

  function chartTemplateLibrary(editor, accountId, read, ready, sharing) {
    const key = `subhub.reminder-chart-template-library.v1.${encodeURIComponent(accountId)}`;
    const store = settingsList(key, validChartTemplates);
    let rows = store.read();
    let removing;
    const library = document.createElement('details');
    library.className = 'settings-chart-library';
    const legend = document.createElement('summary');
    const help = document.createElement('p');
    help.textContent = `本机按账号保存最多 ${chartTemplateLimit} 个模板。填写新名称可收录当前样式或上方已对照的分享样式。复制时不含名称和分组。`;
    const fields = document.createElement('div');
    fields.className = 'settings-chart-library-fields';
    function field(title, type = 'text') {
      const label = document.createElement('label');
      label.textContent = title;
      const control = document.createElement(type === 'select' ? 'select' : 'input');
      control.className = type === 'select' ? 'input select' : 'input';
      if (type !== 'select') {
        control.type = type;
        control.maxLength = type === 'search' ? 50 : 24;
      }
      control.autocomplete = 'off';
      label.appendChild(control);
      fields.appendChild(label);
      return control;
    }
    const search = field('搜索名称或分组', 'search');
    const group = field('按模板分组筛选', 'select');
    const list = field('已收录的图表模板', 'select');
    list.setAttribute('aria-describedby', 'settingsChartLibraryStatus');
    const name = field('模板名称（最多 24 字）');
    const category = field('模板分组（可留空）');
    const actions = document.createElement('div');
    actions.className = 'settings-audit-controls';
    const save = settingsButton('收录当前样式');
    const receive = settingsButton('收录已对照样式');
    const rename = settingsButton('更新名称和分组');
    const preview = settingsButton('对照所选模板');
    const copy = settingsButton('复制所选分享码');
    const remove = settingsButton('删除所选模板');
    actions.append(save, receive, rename, preview, copy, remove);
    const status = document.createElement('p');
    status.id = 'settingsChartLibraryStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    library.append(legend, help, fields, actions, status);
    editor.appendChild(library);

    function selected() { return rows.find(row => row.name === list.value); }
    function live(control = save) {
      if (!ready() || !library.contains(control) || control.disabled) return false;
      if (store.current()) return true;
      status.textContent = '本机模板库已在其他标签页变化。请同步后核对，原数据尚未覆盖。';
      return false;
    }
    function render(message = '', selectedName = list.value) {
      const focused = document.activeElement;
      const query = search.value.trim().toLocaleLowerCase();
      const groups = [...new Set(rows.map(row => row.group).filter(Boolean))].sort((left, right) => left.localeCompare(right));
      const currentGroup = group.value;
      group.replaceChildren(settingsOption('', '全部分组'), ...groups.map(value => settingsOption(value, value)));
      group.value = groups.includes(currentGroup) ? currentGroup : '';
      group.disabled = !store.available || !groups.length;
      const matching = rows.filter(row => (!group.value || row.group === group.value) &&
        (!query || `${row.name} ${row.group}`.toLocaleLowerCase().includes(query)));
      list.replaceChildren(settingsOption('', '选择模板'), ...matching.map(row => settingsOption(row.name, `${row.name}${row.group ? ` · ${row.group}` : ''}`)));
      list.value = matching.some(row => row.name === selectedName) ? selectedName : '';
      list.disabled = !store.available || !matching.length;
      const chosen = selected();
      legend.textContent = `分享模板库 · ${rows.length}/${chartTemplateLimit}`;
      save.disabled = !store.available || !validChartStyle(read()) || rows.length >= chartTemplateLimit;
      receive.disabled = !store.available || rows.length >= chartTemplateLimit;
      rename.disabled = copy.disabled = remove.disabled = !chosen || !store.available;
      preview.disabled = !chosen || !store.available;
      remove.textContent = removing ? '再次确认删除所选模板' : '删除所选模板';
      status.textContent = message || (rows.length ? `显示 ${matching.length}/${rows.length} 个模板。仅保存分享码与名称、分组。` :
        store.available ? '本机模板库为空，修改当前样式后可保存。' : '无法读取本机模板库；保留原数据，不允许覆盖。');
      const active = document.activeElement;
      if ((focused === group && group.disabled || focused === list && list.disabled) && ready() && library.open &&
          document.hidden !== true && document.visibilityState !== 'hidden' && search.isConnected !== false && search.getClientRects?.().length !== 0 &&
          !library.closest('[hidden], [inert], [aria-hidden="true"]') &&
          (!active || active === focused || active === document.body || active === document.documentElement || active.isConnected === false)) search.focus();
    }
    function changed() {
      removing = undefined;
      render();
    }
    search.addEventListener('input', () => { list.value = ''; changed(); });
    group.addEventListener('change', () => { list.value = ''; changed(); });
    list.addEventListener('change', () => {
      const entry = selected();
      if (entry) { name.value = entry.name; category.value = entry.group; }
      removing = undefined;
      render();
    });
    function cancelRemoval() {
      if (removing) status.textContent = '已取消删除确认，模板未更改。';
      removing = undefined;
      remove.textContent = '删除所选模板';
    }
    name.addEventListener('input', cancelRemoval);
    category.addEventListener('input', cancelRemoval);
    library.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !removing) return;
      event.preventDefault();
      cancelRemoval();
      status.textContent = '已取消删除确认，模板未更改。';
      remove.focus();
    });
    function saveCode(code, replace, control, received = false) {
      if (!live(control) || !validChartStyle(read())) return render('本机模板库已变化或不可用。请载入最新列表后重试。');
      const cleanName = name.value.trim().normalize('NFC');
      const cleanGroup = category.value.trim().normalize('NFC');
      if (!validPresetName(cleanName) || cleanName.length > 24 || (cleanGroup && !validPresetName(cleanGroup)) || cleanGroup.length > 24 ||
          /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(cleanGroup)) return render('请输入 1 至 24 字的模板名称；分组最多 24 字。');
      if (typeof code !== 'string' || !parseChartStyleCode(code)) return render('请先选择或对照有效的图表样式。');
      const entry = selected();
      const duplicate = rows.find(row => row.name.normalize().toLowerCase() === cleanName.normalize().toLowerCase());
      if (!replace && duplicate) return render('已有同名模板；请先选择后再更新，或使用其他名称。');
      if (replace && (!entry || duplicate && duplicate !== entry)) return render('请保持原名称或选择其他名称。');
      const record = { name: cleanName, group: cleanGroup, code };
      const next = replace ? rows.map(row => row === entry ? record : row) : [record, ...rows];
      if (!store.write(next)) return render('模板库已变化或保存失败。请载入最新列表，核对后重试。');
      rows = next;
      if (!replace) sharing.recordCollection(received);
      search.value = group.value = '';
      name.value = cleanName;
      category.value = cleanGroup;
      cancelRemoval();
      render(`已保存“${cleanName}”分享模板。`, cleanName);
    }
    save.addEventListener('click', () => saveCode(chartStyleCode(read()), false, save));
    receive.addEventListener('click', () => {
      if (!live(receive)) return;
      const code = sharing.reviewedCode();
      if (!code) return render('请先粘贴分享码并完成逐项对照，再收录。');
      saveCode(code, false, receive, true);
    });
    rename.addEventListener('click', () => {
      const entry = selected();
      if (entry) saveCode(entry.code, true, rename);
    });
    preview.addEventListener('click', () => {
      const entry = selected();
      if (!entry || !live(preview)) return;
      sharing.previewCode(entry.code, () => live(preview) && selected() === entry);
      status.textContent = `已预览“${entry.name}”。请检查逐项差异后，再确认应用。`;
    });
    copy.addEventListener('click', () => {
      const entry = selected();
      if (!entry || !live(copy)) return;
      const copying = sharing.copyCode(entry.code, 'library', false, copy);
      status.textContent = `已准备复制“${entry.name}”的分享码。`;
      return copying;
    });
    remove.addEventListener('click', () => {
      const entry = selected();
      if (!entry || !live(remove)) return;
      if (removing !== entry.name) {
        removing = entry.name;
        status.textContent = `再次确认以删除“${entry.name}”；该分享码仅从本机模板库移除。`;
        remove.textContent = '确认删除所选模板';
        return;
      }
      const next = rows.filter(row => row !== entry);
      if (!store.write(next)) return render('模板库已变化或删除失败。请重新载入后重试。');
      rows = next;
      name.value = category.value = '';
      cancelRemoval();
      render(`已删除“${entry.name}”。已发出的分享码不受影响。`);
      (list.disabled ? name : list).focus();
    });
    function sync() {
      rows = store.read();
      list.value = '';
      removing = undefined;
      name.value = category.value = '';
      render(store.available ? '本机模板库已同步。' : '无法读取本机模板库，原数据保持不变。');
    }
    render();
    return { key, render, sync };
  }

  function chartStyleEditor(accountId, isCurrent, update) {
    const key = `subhub.reminder-chart-style.v1.${encodeURIComponent(accountId)}`;
    const store = settingsList(key, rows => rows.length <= 1 && rows.every(validChartStyle));
    const editor = document.createElement('fieldset');
    editor.className = 'settings-chart-style';
    const legend = document.createElement('legend');
    legend.textContent = '自定义图表模板';
    const hint = document.createElement('p');
    hint.textContent = '更改立即用于下方预览和下载。可按账号在本机保存一套模板，仅保存这五项设置。';
    const options = document.createElement('div');
    editor.append(legend, hint, options);

    function option(name, title, choices) {
      const label = document.createElement('label');
      label.textContent = title;
      const input = document.createElement(choices ? 'select' : 'input');
      input.dataset.chartStyle = name;
      if (choices) {
        input.className = 'input select';
        for (const [value, item] of choices) input.appendChild(settingsOption(value, item.label));
      } else input.type = 'checkbox';
      label.appendChild(input);
      options.appendChild(label);
      return input;
    }
    const mode = option('mode', '统计方式', decisionChartTemplates);
    const color = option('color', '图表配色', chartColors);
    const empty = option('empty', '保留空时段');
    const mark = option('mark', '包含选中标记');
    const newest = option('newest', '最新时段在前');
    const actions = document.createElement('div');
    actions.className = 'settings-audit-controls';
    const save = settingsButton('保存自定义模板');
    const reload = settingsButton('载入本机模板');
    const reset = settingsButton('恢复默认样式');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    actions.append(save, reload, reset);
    editor.append(actions, status);
    const sharing = chartStyleSharing(editor, accountId, read, () => !editor.hidden && isCurrent() && !auditBusy(), style => {
      apply(style);
      changed();
    });
    const resetShare = sharing.reset;
    const library = chartTemplateLibrary(editor, accountId, read, () => !editor.hidden && isCurrent() && !auditBusy(), sharing);

    function read() {
      return { mode: mode.value, color: color.value, empty: empty.checked, mark: mark.checked, newest: newest.checked };
    }
    function apply(style) {
      mode.value = style.mode;
      color.value = style.color;
      empty.checked = style.empty;
      mark.checked = style.mark;
      newest.checked = style.newest;
    }
    function load() {
      resetShare(true);
      const [style] = store.read();
      save.disabled = !store.available;
      if (store.available) apply(style || defaultChartStyle);
      status.textContent = !store.available ? '无法读取本机模板，已保留当前选择。仍可预览并下载。' :
        style ? '已载入本机保存的自定义模板。' : '尚未保存自定义模板，当前使用默认样式。';
    }
    function changed() {
      resetShare();
      status.textContent = validChartStyle(read()) ? '模板有未保存的更改。' : '请选择有效的统计方式和图表配色。';
      library.render();
      update();
    }
    options.addEventListener('change', changed);
    reset.addEventListener('click', () => {
      apply(defaultChartStyle);
      changed();
    });
    reload.addEventListener('click', () => {
      if (!isCurrent() || auditBusy()) return;
      load();
      update();
    });
    save.addEventListener('click', () => {
      if (!isCurrent() || auditBusy() || save.disabled) return;
      const style = read();
      if (!validChartStyle(style)) return changed();
      if (!store.current()) {
        status.textContent = '本机模板已变化或无法读取。请载入本机模板，核对后再保存。';
        return;
      }
      status.textContent = store.write([style]) ? '已在本机保存自定义模板。' : '保存失败，已保留当前选择，请重试。';
    });
    apply(defaultChartStyle);
    load();
    library.render();
    return { editor, read, resetShare, sync(event) {
      if (event.key === library.key || event.key === null) library.sync();
      if (event.key !== key && event.key !== null) return;
      status.textContent = '其他标签页已更新模板。当前选择保持不变，可载入本机模板查看。';
    } };
  }

  function mountDecisionTrend(onChange, canDownload, accountId, isCurrent) {
    const box = document.createElement('section');
    box.className = 'settings-decision-trend';
    const heading = document.createElement('h4');
    heading.id = 'settingsDecisionTrendHeading';
    heading.textContent = '取舍趋势';
    box.setAttribute('aria-labelledby', heading.id);
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const axis = document.createElement('select');
    axis.className = 'input select';
    axis.setAttribute('aria-label', '取舍趋势时间范围');
    axis.append(settingsOption('days', '按日 · 7 天'), settingsOption('hours', '按小时 · 6 小时'));
    axis.value = 'days';
    const reset = settingsButton('取消时段筛选');
    controls.append(axis, reset);
    const hint = document.createElement('p');
    hint.textContent = '从最新一项匹配记录向前统计。实色为使用文件，斜纹为保留本机，— 表示该时段没有保留记录。选择柱子可筛选列表及明细下载。';
    const bars = document.createElement('div');
    bars.className = 'settings-alert-bars';
    bars.setAttribute('role', 'group');
    bars.tabIndex = 0;
    const summary = document.createElement('p');
    summary.setAttribute('role', 'status');
    const exports = document.createElement('div');
    exports.className = 'settings-audit-controls settings-decision-exports';
    const templateLabel = document.createElement('label');
    templateLabel.textContent = '图表导出模板';
    const template = document.createElement('select');
    template.id = templateLabel.htmlFor = 'settingsDecisionChartTemplate';
    template.className = 'input select';
    for (const [key, layout] of decisionChartTemplates) template.appendChild(settingsOption(key, layout.label));
    template.appendChild(settingsOption('custom', '自定义模板'));
    const custom = chartStyleEditor(accountId, isCurrent, previewTemplate);
    template.value = 'full';
    const scope = document.createElement('span');
    scope.id = 'settingsDecisionChartScope';
    scope.setAttribute('aria-live', 'polite');
    template.setAttribute('aria-describedby', scope.id);
    const columns = document.createElement('code');
    columns.className = 'settings-decision-columns';
    const preview = document.createElement('details');
    preview.className = 'settings-decision-preview';
    const previewTitle = document.createElement('summary');
    previewTitle.textContent = '预览 SVG 和 CSV 文件内容';
    const files = document.createElement('div');
    preview.append(previewTitle, files);
    const result = document.createElement('p');
    result.setAttribute('role', 'status');
    exports.append(templateLabel, template, custom.editor, scope, columns, preview);
    const downloads = ['svg', 'csv'].map(format => {
      const button = settingsButton(format === 'svg' ? '下载趋势图 SVG' : '下载趋势汇总 CSV');
      button.dataset.decisionChart = format;
      button.setAttribute('aria-describedby', scope.id);
      button.addEventListener('click', () => {
        const selectedTemplate = template.value;
        const output = prepareChart();
        if (button.disabled || !output || !canDownload(result)) return;
        try {
          const content = format === 'svg' ? decisionTrendSvg(output) : decisionTrendCsv(output);
          const suffix = selectedTemplate === 'full' ? '' : `-${selectedTemplate}`;
          downloadAuditFile(`reminder-trend-${chart.unit}${suffix}`, content, format);
          result.textContent = `已请求下载 ${output.periods.length} 个时段的趋势（${format.toUpperCase()}），共 ${chart.total} 项。`;
        } catch {
          result.textContent = '无法下载趋势，请检查浏览器下载权限后重试。';
        }
      });
      exports.appendChild(button);
      return button;
    });
    box.append(heading, controls, hint, bars, summary, exports, result);
    let chart;
    let selected = null;

    function prepareChart() {
      const style = template.value === 'custom' ? custom.read() : { ...defaultChartStyle, mode: template.value };
      return chartForExport(chart, style);
    }

    function showFiles() {
      files.replaceChildren();
      if (!preview.open) return;
      const output = prepareChart();
      if (!output) return;
      const { layout } = output;
      const image = document.createElement('img');
      image.alt = `${layout.label} · ${chart.label} · ${chart.range}，共 ${chart.total} 项。各时段数据见 CSV 预览。`;
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(decisionTrendSvg(output))}`;
      const csv = document.createElement('pre');
      csv.tabIndex = 0;
      csv.setAttribute('role', 'region');
      csv.setAttribute('aria-label', `${layout.label} CSV 预览，共 ${output.periods.length} 个时段，可横向滚动`);
      csv.textContent = decisionTrendCsv(output).slice(1);
      files.append(image, csv);
    }
    preview.addEventListener('toggle', showFiles);

    function previewTemplate() {
      custom.editor.hidden = template.value !== 'custom';
      if (custom.editor.hidden || !chart) custom.resetShare(true);
      const output = prepareChart();
      result.textContent = scope.textContent = columns.textContent = '';
      showFiles();
      if (!output) return;
      const { layout, style, periods } = output;
      const sample = chart.periods.find(period => period.selected) || chart.periods.at(-1);
      scope.textContent = `导出 ${periods.length} 个时段，${style.newest ? '最新在前' : '最早在前'}，` +
        `${style.empty ? '保留' : '省略'}空时段，${style.mark ? '包含' : '隐藏'}选中标记。${layout.hint}` +
        `${sample.selected ? '已选' : '最近'}时段 ${sample.time} UTC，${decisionChartBreakdown(sample, style.mode)}。`;
      columns.textContent = `CSV 列 · ${output.columns.join(', ')}`;
    }
    template.addEventListener('change', previewTemplate);

    function clear() {
      selected = null;
      onChange();
    }
    axis.addEventListener('change', clear);
    reset.addEventListener('click', () => {
      clear();
      axis.focus();
    });
    bars.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const choices = Array.from(bars.children).filter(bar => !bar.disabled);
      const index = choices.indexOf(event.target);
      if (index < 0) return;
      const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: choices.length - 1 }[event.key];
      if (!Number.isInteger(target)) return;
      event.preventDefault();
      choices[Math.min(choices.length - 1, Math.max(0, target))].focus();
    });
    function render(rows, stats, filter) {
      const { field, label } = stats;
      bars.replaceChildren();
      chart = null;
      result.textContent = '';
      for (const button of downloads) button.disabled = !rows.length;
      box.hidden = !rows.length;
      if (!rows.length) {
        selected = null;
        summary.textContent = '';
        previewTemplate();
        return;
      }
      const hourly = axis.value === 'hours';
      const unit = hourly ? dayMs / 24 : dayMs;
      const count = hourly ? 6 : 7;
      const last = Math.floor(Math.max(...rows.map(row => row.time)) / unit) * unit;
      const bins = Array.from({ length: count }, (_, index) => {
        const start = last - (count - 1 - index) * unit;
        const matches = rows.filter(row => row.time >= start && row.time < start + unit);
        const imports = matches.filter(row => row.decision === 'import').length;
        const iso = new Date(start).toISOString();
        const time = hourly ? iso.slice(0, -8).replace('T', ' ') : iso.split('T')[0];
        return { start, time, matches, imports, retained: matches.length - imports };
      });
      selected = bins.find(bin => bin.start === selected?.start && bin.matches.length) || null;
      reset.hidden = !selected;
      const peak = Math.max(...bins.map(bin => bin.matches.length));
      const total = bins.reduce((sum, bin) => sum + bin.matches.length, 0);
      const range = `${bins[0].time} 至 ${bins.at(-1).time} UTC`;
      chart = {
        field, label, filter, range, peak, total, unit: hourly ? 'hour' : 'day',
        periods: bins.map(bin => ({ start: bin.start, time: bin.time, imports: bin.imports,
          retained: bin.retained, selected: bin === selected })),
      };
      previewTemplate();
      bars.setAttribute('aria-label', `${label} · ${range}，左右键切换有记录的时段`);
      for (const bin of bins) {
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.dataset.decisionTime = String(bin.start);
        bar.disabled = !bin.matches.length;
        bar.title = `${bin.time} UTC · 使用文件 ${bin.imports} · 保留本机 ${bin.retained}`;
        bar.setAttribute('aria-label', bar.title);
        bar.setAttribute('aria-pressed', String(selected === bin));
        bar.setAttribute('aria-controls', 'settingsDecisionRows settingsDecisionExportScope');
        const value = document.createElement('strong');
        value.textContent = String(bin.matches.length || '—');
        const track = document.createElement('span');
        track.className = 'settings-alert-track';
        for (const amount of [bin.retained, bin.imports]) {
          const fill = document.createElement('span');
          fill.style.height = `${100 * amount / peak}%`;
          track.appendChild(fill);
        }
        const tick = document.createElement('span');
        tick.textContent = hourly ? `${bin.time.slice(-5, -3)}时` : `${bin.time.slice(-2)}日`;
        bar.append(value, track, tick);
        bar.addEventListener('click', () => {
          if (bar.disabled || !bars.contains(bar)) return;
          selected = selected === bin ? null : bin;
          onChange();
          bars.querySelector(`[data-decision-time="${bin.start}"]`)?.focus({ preventScroll: true });
        });
        bars.appendChild(bar);
      }
      summary.textContent = `${range} · 图中 ${total}/${rows.length} 项，峰值 ${peak} 项。` + (selected ?
        `已选 ${selected.time} UTC，使用文件 ${selected.imports}，保留本机 ${selected.retained}。` : '列表和明细下载包含所有匹配时段。');
    }
    return { box, render, sync: custom.sync, reset() { selected = null; },
      pauseDownloads() {
        result.textContent = '';
        for (const button of downloads) button.disabled = true;
      },
      get label() { return selected ? `${selected.time} UTC · ` : ''; },
      get rows() { return selected?.matches; },
      get period() {
        return selected ? { start_utc: new Date(selected.start).toISOString(), unit: axis.value === 'hours' ? 'hour' : 'day' } : null;
      },
    };
  }

  function reminderDecisionFile(rows, filter, format, field, period) {
    const entries = rows.map(row => ({
      time_utc: new Date(row.time).toISOString(),
      field: row.field,
      before_seconds: Number(row.before),
      incoming_seconds: Number(row.incoming),
      decision: row.decision,
      result_seconds: Number(decisionSeconds(row)),
    }));
    if (format === 'json') return JSON.stringify({
      schema: 'subhub.reminder-decisions.v1', exportedAt: new Date().toISOString(), filter,
      ...(field === 'all' ? {} : { field }), ...(period ? { period } : {}), entries,
    }, null, 2);
    const columns = Object.keys(entries[0]);
    const lines = entries.map(entry => columns.map(key => {
      const text = String(entry[key]);
      return /^[=+@-]/.test(text) ? `'${text}` : text;
    }).join(','));
    return `\ufeff${columns.join(',')}\r\n${lines.join('\r\n')}\r\n`;
  }

  function mountReminderHistory(box, active, isCurrent) {
    const limit = 20;
    const key = `subhub.reminder-decisions.v1.${encodeURIComponent(active.accountId)}`;
    const store = settingsList(key, rows => rows.length <= limit && rows.every(row =>
      row && Object.keys(row).length === 5 && Number.isSafeInteger(row.time) && row.time > 0 && row.time <= 8640000000000000 &&
      reminderLabels.has(row.field) && ['import', 'local'].includes(row.decision) &&
      reminderOptions.includes(row.before) && reminderOptions.includes(row.incoming) && row.before !== row.incoming));
    const history = document.createElement('details');
    history.className = 'settings-reminder-history';
    const title = document.createElement('summary');
    const hint = document.createElement('p');
    hint.textContent = `仅记录已确认的差异，最近 ${limit} 项，按本机时间倒序显示。关闭本机保存会删除存档，本页记录仍可查看。`;
    const retain = document.createElement('label');
    retain.textContent = '按账号在本机保存取舍记录';
    const remember = document.createElement('input');
    remember.type = 'checkbox';
    remember.autocomplete = 'off';
    retain.appendChild(remember);
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const filter = document.createElement('select');
    filter.className = 'input select';
    filter.setAttribute('aria-label', '按取舍筛选冲突记录');
    filter.append(settingsOption('all', '全部取舍'), settingsOption('local', '保留本机'), settingsOption('import', '使用文件'));
    filter.value = 'all';
    const clear = settingsButton('清空全部记录');
    const cancel = settingsButton('取消清空');
    const retry = settingsButton('重试保存记录');
    controls.append(filter, clear, cancel, retry);
    const notice = document.createElement('p');
    notice.setAttribute('role', 'status');
    const trend = mountDecisionTrend(() => render(), canDownload, active.accountId, isCurrent);
    const stats = mountDecisionStats(changeScope);
    const list = document.createElement('ol');
    list.id = 'settingsDecisionRows';
    list.setAttribute('aria-label', '偏好冲突解决记录');
    list.tabIndex = 0;
    const exports = document.createElement('div');
    exports.className = 'settings-audit-controls settings-decision-exports';
    const scope = document.createElement('span');
    scope.id = 'settingsDecisionExportScope';
    scope.setAttribute('aria-live', 'polite');
    exports.appendChild(scope);
    const downloads = ['csv', 'json'].map(format => {
      const button = settingsButton(`导出取舍 ${format.toUpperCase()}`);
      button.dataset.decisionExport = format;
      button.setAttribute('aria-describedby', scope.id);
      button.addEventListener('click', () => download(format));
      exports.appendChild(button);
      return button;
    });
    const result = document.createElement('p');
    result.setAttribute('role', 'status');
    history.append(title, hint, retain, controls, stats.box, trend.box, notice, list, exports, result);
    box.appendChild(history);
    let rows = store.read(), unsaved = false;
    const unavailable = '无法读取本机取舍记录，原存档未更改。新记录仅在本页可见。';
    const failed = '未保存取舍记录，请检查本机存储或其他标签页的修改。提醒偏好不受影响。';

    function filteredDecisions() {
      return rows.filter(row => filter.value === 'all' || row.decision === filter.value);
    }

    function visibleRows(filtered) {
      return stats.field === 'all' ? filtered : filtered.filter(row => row.field === stats.field);
    }

    function canDownload(feedback) {
      if (!isCurrent() || auditBusy() || !cancel.hidden) return false;
      if (store.saved && !store.current()) {
        feedback.textContent = '本机存档已变化或暂时无法读取，请核对最新记录后导出。';
        return false;
      }
      return true;
    }

    function download(format) {
      if (!canDownload(result)) return;
      const visible = trend.rows || visibleRows(filteredDecisions());
      if (!visible.length) return;
      try {
        downloadAuditFile('reminder-decisions', reminderDecisionFile(visible, filter.value, format, stats.field, trend.period), format);
        result.textContent = `已请求下载 ${visible.length} 项取舍记录（${format.toUpperCase()}），不含账号和文件名。`;
      } catch {
        result.textContent = '无法下载取舍记录，请检查浏览器下载权限后重试。';
      }
    }

    function render(message = '') {
      const filtered = filteredDecisions();
      stats.render(filtered);
      const matches = visibleRows(filtered);
      trend.render(matches, stats, filter.value);
      const visible = trend.rows || matches;
      const state = unsaved ? '有记录未保存' : store.saved ? '本机保存' : '仅本页';
      title.textContent = `偏好冲突解决记录 · ${visible.length}/${rows.length} 项 · ${state}`;
      remember.checked = store.saved;
      remember.disabled = !store.available;
      clear.disabled = !rows.length;
      clear.textContent = '清空全部记录';
      cancel.hidden = true;
      retry.hidden = !unsaved;
      scope.textContent = `${stats.label} · ${trend.label}导出当前筛选的 ${visible.length} 项记录${unsaved ? '（含本页未保存的取舍）' : ''}。时间为 UTC，0 秒表示关闭。`;
      result.textContent = '';
      for (const button of downloads) button.disabled = !visible.length;
      notice.textContent = message || (unsaved ? failed : !store.available ? unavailable : !visible.length ? '当前没有符合条件的记录。' : '');
      list.hidden = !visible.length;
      list.replaceChildren();
      for (const row of visible) {
        const item = document.createElement('li');
        const heading = document.createElement('strong');
        heading.textContent = `${reminderLabels.get(row.field)} · ${new Date(row.time).toLocaleString()}`;
        const detail = document.createElement('span');
        const keep = row.decision === 'local';
        detail.textContent = `本机 ${reminderDescription(row.before)}，文件 ${reminderDescription(row.incoming)}。` +
          `${keep ? '保留本机' : '使用文件'}，结果为${reminderDescription(decisionSeconds(row))}。`;
        item.append(heading, detail);
        list.appendChild(item);
      }
    }

    function changeScope(message = '') {
      trend.reset();
      render(message);
    }
    filter.addEventListener('change', () => changeScope());
    remember.addEventListener('change', () => {
      if (!isCurrent() || auditBusy()) return render();
      if (!store.write(remember.checked ? rows : null)) return render(failed);
      unsaved = false;
      render(store.saved ? '已开启本机保存，包含本页记录。' : '本机存档已删除，刷新后清空。');
    });
    retry.addEventListener('click', () => {
      if (!unsaved || !store.saved || !isCurrent() || auditBusy()) return;
      if (!store.write(rows)) return render(failed);
      unsaved = false;
      render('已保存本页取舍记录。');
      filter.focus();
    });
    clear.addEventListener('click', () => {
      if (!isCurrent() || auditBusy() || !rows.length) return;
      if (cancel.hidden) {
        cancel.hidden = false;
        clear.textContent = '确认清空';
        result.textContent = '';
        trend.pauseDownloads();
        for (const button of downloads) button.disabled = true;
        notice.textContent = `将清空全部 ${rows.length} 项取舍记录，包含筛选外的记录。提醒偏好保持不变。`;
        return;
      }
      if (store.saved && !store.write([])) return render(failed);
      unsaved = false;
      rows = [];
      stats.reset();
      render('已清空取舍记录，提醒偏好保持不变。');
      filter.focus();
    });
    function cancelClear() {
      render('已取消清空。');
      clear.focus();
    }
    cancel.addEventListener('click', cancelClear);
    history.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || cancel.hidden || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancelClear();
    });
    render();
    return {
      sync(event) {
        if (!isCurrent()) return;
        trend.sync(event);
        if (![null, key].includes(event.key)) return;
        rows = store.read();
        unsaved = false;
        changeScope(store.available ? '已同步本机取舍记录。' : unavailable);
      },
      record(plan, choices) {
        const time = Date.now();
        const additions = [];
        for (const field of reminderLabels.keys()) {
          const incoming = plan.data[`${field}CleanupSeconds`];
          if (incoming !== plan[field]) additions.push({ time, field, before: plan[field], incoming, decision: choices[field].value });
        }
        if (!additions.length) return '文件与本机一致，无冲突记录。';
        rows = [...additions, ...rows].slice(0, limit);
        unsaved = store.saved && !store.write(rows);
        const message = unsaved ? failed : `本次记录 ${additions.length} 项取舍。`;
        filter.value = 'all';
        stats.reset();
        changeScope(store.available ? message : unavailable);
        return message;
      },
    };
  }

  function syncStoredReminder(event) {
    if (!sameAuditAccount()) return;
    policy.reminderHistory?.sync(event);
    const keys = reminderStorageKeys(policy.accountId);
    if (![null, keys.audit, keys.node].includes(event.key)) return;
    policy.reminderTransfer?.changed();
    if (event.key === keys.node) return;
    try {
      policy.syncReminder(storedReminder(keys.audit));
    } catch {
      auditNotice('无法读取同步的提醒偏好，请检查本机存储。');
    }
  }

  function mountReminderTransfer(active, panel) {
    const box = document.createElement('details');
    box.className = 'settings-reminder-transfer';
    const summary = document.createElement('summary');
    summary.textContent = '提醒偏好同步 / 导出';
    const help = document.createElement('p');
    help.id = 'settingsReminderTransferHelp';
    help.textContent = '本机同账号的标签页自动同步临期提醒。可用 JSON 文件迁移已保存的两项提醒偏好，文件不含账号或历史记录。导入不会改变撤销截止时间。';
    const actions = document.createElement('div');
    actions.className = 'settings-audit-controls';
    const exportButton = document.createElement('button');
    exportButton.type = 'button';
    exportButton.className = 'btn btn-ghost';
    exportButton.textContent = '导出提醒偏好 JSON';
    const label = document.createElement('label');
    label.textContent = '导入提醒偏好文件';
    label.setAttribute('for', 'settingsReminderImportFile');
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.id = 'settingsReminderImportFile';
    file.setAttribute('aria-describedby', 'settingsReminderTransferHelp settingsReminderTransferStatus');
    const resolutions = document.createElement('fieldset');
    resolutions.className = 'settings-reminder-resolutions';
    resolutions.hidden = true;
    const legend = document.createElement('legend');
    legend.textContent = '逐项处理与本机偏好不同的值';
    resolutions.appendChild(legend);
    const choices = {};
    for (const [key, labelText] of reminderLabels) {
      const label = document.createElement('label');
      label.textContent = labelText;
      const select = document.createElement('select');
      select.className = 'input select';
      select.dataset.reminderConflict = key;
      select.append(settingsOption('import', '使用导入文件'), settingsOption('local', '保留本机'));
      label.appendChild(select);
      resolutions.appendChild(label);
      choices[key] = select;
    }
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'btn btn-primary';
    apply.textContent = '应用到当前账号';
    apply.disabled = true;
    apply.setAttribute('aria-describedby', 'settingsReminderTransferPreview');
    const preview = document.createElement('p');
    preview.id = 'settingsReminderTransferPreview';
    preview.setAttribute('role', 'status');
    const status = document.createElement('p');
    status.id = 'settingsReminderTransferStatus';
    status.setAttribute('role', 'status');
    actions.append(exportButton, label, file);
    box.append(summary, help, actions, preview, resolutions, apply, status);
    panel.appendChild(box);
    const keys = reminderStorageKeys(active.accountId);
    const isCurrent = () => active === policy && sameAuditAccount();
    active.reminderHistory = mountReminderHistory(box, active, isCurrent);
    const transfer = { file, apply, choices, resolutions, plan: null, request: 0, changed() {
      if (transfer.plan) invalidate('本机提醒偏好已更改，请重新选择文件核对。');
    } };
    active.reminderTransfer = transfer;
    const invalidate = message => {
      transfer.plan = null;
      apply.disabled = true;
      resolutions.hidden = true;
      preview.textContent = '';
      status.textContent = message;
    };
    exportButton.addEventListener('click', () => {
      if (!isCurrent()) return invalidate('账号或权限已变化，请重新打开设置。');
      try {
        const content = JSON.stringify({ schema: reminderPackageSchema, version: 1, reminders: {
          auditCleanupSeconds: storedReminder(keys.audit), nodeCleanupSeconds: storedReminder(keys.node),
        } }, null, 2);
        downloadAuditFile('panel-reminder-preferences', content, 'json');
        status.textContent = '已导出提醒偏好；文件不含账号标识或历史记录。';
      } catch {
        status.textContent = '无法读取或下载提醒偏好，请检查本机存储和浏览器下载权限。';
      }
    });
    file.addEventListener('change', async () => {
      const request = ++transfer.request;
      const selected = file.files?.[0];
      file.value = '';
      invalidate('');
      if (!selected || !isCurrent() || auditBusy()) return;
      if (!Number.isSafeInteger(selected.size) || selected.size <= 0 || selected.size > 8192 || typeof selected.text !== 'function') {
        status.textContent = '文件无效或超过 8 KiB 上限。';
        return;
      }
      status.textContent = '正在读取提醒偏好…';
      let data;
      try {
        const source = await selected.text();
        if (request !== transfer.request) return;
        if (!isCurrent() || auditBusy()) return invalidate('账号、权限或设置状态已变化，已取消导入预览。');
        if (typeof source !== 'string' || source.length > 8192) throw new Error();
        data = readReminderPackage(JSON.parse(source));
        if (!data) throw new Error();
      } catch {
        if (request === transfer.request && isCurrent()) status.textContent = '文件内容无效，未更改任何偏好。';
        return;
      }
      try {
        const node = storedReminder(keys.node), audit = storedReminder(keys.audit);
        transfer.plan = { data, node, audit };
        choices.node.value = choices.audit.value = 'import';
        resolutions.hidden = false;
        preview.textContent = `改名提醒 ${reminderDescription(node)} → ${reminderDescription(data.nodeCleanupSeconds)}。` +
          `审计提醒 ${reminderDescription(audit)} → ${reminderDescription(data.auditCleanupSeconds)}。左侧为本机值，右侧为文件值，请逐项选择。`;
        status.textContent = '请核对后确认应用。';
        apply.disabled = false;
      } catch {
        invalidate('无法读取本机提醒偏好，请检查浏览器存储权限。');
      }
    });
    apply.addEventListener('click', () => {
      const plan = transfer.plan;
      if (!plan || !isCurrent() || auditBusy()) {
        invalidate('账号、权限或设置状态已变化，请重新选择文件并核对。');
        return;
      }
      if (Object.values(choices).some(choice => !['import', 'local'].includes(choice.value))) {
        invalidate('取舍选项无效，请重新选择文件核对。');
        return;
      }
      const selectedNode = choices.node.value === 'import' ? plan.data.nodeCleanupSeconds : plan.node;
      const selectedAudit = choices.audit.value === 'import' ? plan.data.auditCleanupSeconds : plan.audit;
      const writes = [
        ...(choices.node.value === 'import' ? [[keys.node, selectedNode]] : []),
        ...(choices.audit.value === 'import' ? [[keys.audit, selectedAudit]] : []),
      ];
      const previous = [];
      try {
        const storage = globalThis.localStorage;
        if (storedReminder(keys.node) !== plan.node || storedReminder(keys.audit) !== plan.audit) return transfer.changed();
        for (const [key, value] of writes) {
          const before = storage.getItem(key);
          if (value === '10') storage.removeItem(key);
          else storage.setItem(key, value);
          previous.push([key, before]);
        }
      } catch {
        for (const [key, value] of previous) {
          try {
            if (value === null) globalThis.localStorage.removeItem(key);
            else globalThis.localStorage.setItem(key, value);
          } catch { }
        }
        invalidate('无法保存提醒偏好，已尝试恢复原值，请刷新核对。');
        return;
      }
      if (choices.audit.value === 'import') active.syncReminder(selectedAudit);
      if (choices.node.value === 'import') globalThis.SubHubNodeBatchEdit?.remindersChanged?.();
      const result = !writes.length ? '已保留两项本机偏好，没有写入文件中的值。' : writes.length === 1
        ? '已按逐项选择应用偏好；选择保留的本机值未写入。'
        : '已应用到当前账号本机，并更新当前页面的提醒。';
      invalidate(result + active.reminderHistory.record(plan, choices));
      file.focus();
    });
  }

  function mountAuditReminder(controls, active) {
    const key = reminderStorageKeys(active.accountId).audit;
    const label = document.createElement('label');
    label.textContent = '审计撤销到期提醒';
    const select = document.createElement('select');
    select.className = 'input select';
    select.id = 'settingsAuditReminder';
    label.setAttribute('for', select.id);
    const hint = document.createElement('p');
    hint.id = 'settingsAuditReminderHint';
    hint.setAttribute('role', 'status');
    select.setAttribute('aria-describedby', hint.id);
    for (const seconds of reminderOptions) {
      const option = document.createElement('option');
      option.value = seconds;
      option.textContent = seconds === '0' ? '关闭临期提醒' : `提前 ${seconds} 秒${seconds === '10' ? '（默认）' : ''}`;
      select.appendChild(option);
    }
    let persistence = active.key ? '按账号保存在本机。' : '未取得账号标识。';
    active.reminderSeconds = '10';
    if (active.key) {
      try {
        active.reminderSeconds = storedReminder(key);
      } catch {
        persistence = '本机存储不可用，提醒仅本页有效。';
      }
    }
    function describe() {
      const seconds = Number(active.reminderSeconds);
      const timing = !seconds ? '仅显示到期结果。' : seconds >= Number(active.recoverySeconds)
        ? '下次清理后将立即提醒。' : `下次清理后将在截止前 ${seconds} 秒提醒。`;
      hint.textContent = `${persistence}${timing}更改提醒立即生效，不延长撤销期限。`;
    }
    select.value = active.reminderSeconds;
    select.addEventListener('change', () => {
      if (active !== policy || !sameAuditAccount()) return;
      if (auditBusy() || !reminderOptions.includes(select.value)) {
        select.value = active.reminderSeconds;
        return;
      }
      active.reminderSeconds = select.value;
      active.reminderTransfer?.changed();
      try {
        if (select.value === '10') globalThis.localStorage.removeItem(key);
        else globalThis.localStorage.setItem(key, select.value);
        persistence = '已保存提醒偏好。';
      } catch {
        persistence = '无法保存，提醒仅本页有效。';
      }
      describe();
      if (active.recovery) renderAudit();
    });
    active.reminderSelect = select;
    active.syncReminder = seconds => {
      select.value = active.reminderSeconds = seconds;
      persistence = '已同步本机提醒偏好。';
      describe();
      if (active.recovery) renderAudit();
    };
    controls.append(label, select, hint);
    return describe;
  }

  function mountRecoveryPreference() {
    const panel = element('settingsAuditPolicy');
    if (!panel) return;
    panel.querySelector('.settings-audit-duration')?.remove();
    panel.querySelector('.settings-audit-reminder')?.remove();
    panel.querySelector('.settings-reminder-transfer')?.remove();
    const active = policy;
    const reminder = document.createElement('span');
    reminder.className = 'settings-audit-reminder';
    reminder.setAttribute('role', 'status');
    panel.querySelector('summary').appendChild(reminder);
    active.reminder = reminder;
    const key = `subhub.audit-cleanup-seconds.v1.${encodeURIComponent(state.me?.id || '')}`;
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls settings-audit-duration';
    const label = document.createElement('label');
    label.textContent = '审计清理撤销时长';
    const select = document.createElement('select');
    select.className = 'input select';
    select.id = 'settingsAuditDuration';
    label.setAttribute('for', select.id);
    const hint = document.createElement('p');
    hint.id = 'settingsAuditDurationHint';
    hint.setAttribute('role', 'status');
    select.setAttribute('aria-describedby', hint.id);
    for (const seconds of recoveryOptions) {
      const option = document.createElement('option');
      option.value = seconds;
      option.textContent = `${seconds} 秒${seconds === '60' ? '（默认）' : ''}`;
      select.appendChild(option);
    }
    const presets = document.createElement('div');
    presets.className = 'settings-audit-presets';
    presets.setAttribute('role', 'group');
    presets.setAttribute('aria-label', '审计清理撤销时长预设');
    presets.setAttribute('aria-describedby', hint.id);
    active.presets = new Map();
    for (const [seconds, title] of [['15', '快速 · 15 秒'], ['60', '均衡 · 1 分钟'], ['300', '从容 · 5 分钟']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = title;
      button.addEventListener('click', () => save(seconds));
      presets.appendChild(button);
      active.presets.set(seconds, button);
    }
    controls.append(label, select, hint, presets);
    const describeReminder = mountAuditReminder(controls, active);
    const describe = message => {
      select.value = active.recoverySeconds;
      for (const [seconds, button] of active.presets) {
        button.setAttribute('aria-pressed', String(seconds === active.recoverySeconds));
      }
      hint.textContent = `${message}适用于下次缩短保留期限时的清理，不改变当前恢复期限。`;
      describeReminder();
    };
    if (active.key) {
      try {
        const saved = globalThis.localStorage.getItem(key);
        if (recoveryOptions.includes(saved)) active.recoverySeconds = saved;
        describe('时长按账号保存在本机。');
      } catch {
        describe('本机存储不可用，时长仅本页有效。');
      }
    } else describe('未取得账号标识。');
    function save(value) {
      if (policy !== active || !sameAuditAccount()) return;
      if (auditBusy() || !recoveryOptions.includes(value)) {
        select.value = active.recoverySeconds;
        return;
      }
      active.recoverySeconds = value;
      try {
        if (value === '60') globalThis.localStorage.removeItem(key);
        else globalThis.localStorage.setItem(key, value);
        describe(`已保存撤销时长 ${value} 秒。`);
      } catch {
        describe('无法保存，时长仅本页有效。');
      }
      renderPolicy();
    }
    select.addEventListener('change', () => save(select.value));
    panel.insertBefore(controls, element('settingsAuditPolicyPreview'));
    if (active.accountId) mountReminderTransfer(active, panel);
    active.duration = select;
  }

  function discardAuditRecovery() {
    if (policy?.reminder) policy.reminder.textContent = '';
    if (!policy?.recovery) return;
    const { box } = policy.recovery;
    policy.recovery = null;
    if (box.contains(document.activeElement) && sameAuditAccount()) element('settingsAuditDays').focus();
    box.remove();
  }

  function recoveryAvailable() {
    const restore = policy?.recovery;
    if (!restore) return false;
    const now = Date.now();
    const current = sameAuditAccount();
    if (current && now >= restore.created && now < restore.deadline) {
      const nearExpiry = restore.deadline - now <= policy.reminderSeconds * 1000;
      if (nearExpiry !== restore.warned) {
        restore.warned = nearExpiry;
        policy.reminder.textContent = nearExpiry ? `即将到期，请在 ${new Date(restore.deadline).toLocaleTimeString()} 前撤销审计清理。` : '';
      }
      return true;
    }
    discardAuditRecovery();
    if (current) policy.reminder.textContent = '上次审计清理的撤销窗口已结束。';
    return false;
  }

  function restoreAuditCleanup() {
    if (auditBusy() || !recoveryAvailable()) return;
    const { days, entries } = policy.recovery;
    const cutoff = days ? Date.now() - days * dayMs : 0;
    const records = entries.filter(entry => entry.time > cutoff);
    if (!writeAudit(days, records)) return;
    const restored = records.length - auditHistory.length;
    discardAuditRecovery();
    policy.days = days;
    auditHistory.splice(0, auditHistory.length, ...records);
    const select = element('settingsAuditDays');
    select.value = String(days);
    renderAudit();
    auditNotice(`已撤销审计清理，恢复 ${restored} 条记录和原保留策略。原策略下已到期的记录不会恢复。设置值未变更。`);
    select.focus();
  }

  function offerAuditRecovery(removed) {
    const created = Date.now();
    const deadline = created + policy.recoverySeconds * 1000;
    const box = document.createElement('div');
    box.className = 'settings-audit-recovery settings-audit-controls';
    const message = document.createElement('p');
    message.id = 'settingsAuditRecoveryHint';
    message.setAttribute('role', 'status');
    const previous = policy.days ? `${policy.days} 天` : '仅本页';
    message.textContent = `本页可在 ${new Date(deadline).toLocaleTimeString()} 前恢复 ${removed} 条记录及其告警，保留策略将还原为“${previous}”。刷新或历史变动后失效。`;
    const undo = document.createElement('button');
    undo.className = 'btn btn-primary';
    undo.type = 'button';
    undo.textContent = '撤销审计清理';
    undo.setAttribute('aria-describedby', message.id);
    undo.addEventListener('click', () => {
      if (policy?.recovery?.box === box) restoreAuditCleanup();
    });
    const dismiss = document.createElement('button');
    dismiss.className = 'btn btn-ghost';
    dismiss.type = 'button';
    dismiss.textContent = '放弃恢复';
    dismiss.addEventListener('click', () => {
      if (policy?.recovery?.box !== box || auditBusy() || !sameAuditAccount()) return;
      discardAuditRecovery();
      renderAudit();
    });
    box.append(message, undo, dismiss);
    element('settingsAuditPolicy').appendChild(box);
    policy.recovery = { box, undo, dismiss, created, deadline, days: policy.days, entries: auditHistory.slice() };
  }

  function renderPolicy() {
    renderAlertPreferences();
    const panel = element('settingsAuditPolicy');
    if (!panel) return;
    const visible = isAdmin() && policy?.owner === authEpoch;
    panel.hidden = !visible;
    const capacity = element('settingsAuditCapacity');
    const preview = element('settingsAuditPolicyPreview');
    const select = element('settingsAuditDays');
    const apply = element('settingsAuditApply');
    if (recoveryAvailable()) policy.recovery.undo.disabled = policy.recovery.dismiss.disabled = auditBusy();
    if (!cleanupList) {
      cleanupList = document.createElement('ul');
      cleanupList.className = 'settings-audit-cleanup';
      cleanupList.setAttribute('aria-label', '将从本机清理的审计记录，包含筛选外的记录');
      cleanupList.tabIndex = 0;
      panel.appendChild(cleanupList);
    }
    if (!visible) {
      previewAuditCleanup(null);
      capacity.textContent = preview.textContent = '';
      panel.open = false;
      select.value = '0';
      apply.disabled = true;
      return;
    }
    const count = auditHistory.length;
    const period = policy.days ? `${policy.days} 天` : '仅本页';
    capacity.textContent = `${period} · ${count}/${auditLimit} 条` + (count === auditLimit ? ' · 已满，下次将移除最早一条' : ` · 还可保留 ${auditLimit - count} 条`);
    select.disabled = !policy.key || auditBusy();
    policy.duration.disabled = select.disabled;
    policy.reminderSelect.disabled = select.disabled;
    if (policy.reminderTransfer) {
      policy.reminderTransfer.file.disabled = select.disabled;
      policy.reminderTransfer.apply.disabled = select.disabled || !policy.reminderTransfer.plan;
      for (const choice of Object.values(policy.reminderTransfer.choices)) choice.disabled = select.disabled;
    }
    for (const button of policy.presets.values()) button.disabled = select.disabled;
    const days = Number(select.value);
    const changing = days !== policy.days && (days === 0 || retentionDays.includes(days));
    apply.disabled = select.disabled || !changing;
    const removed = previewAuditCleanup(changing && policy.key ? days : null);
    if (!policy.key) preview.textContent = '未取得账号标识，记录仅本页可见。';
    else if (changing) {
      preview.textContent = days ? `应用后本机保留 ${count - removed} 条，立即清理 ${removed} 条过期记录。包含筛选外的记录。` +
        (removed ? `本页 ${policy.recoverySeconds} 秒内可撤销本次清理，刷新或历史变动后失效。` : '') :
        `应用后将删除本机保存的 ${removed} 条审计记录，包含筛选外的记录。仅在当前页面保留，刷新即清空。`;
    } else if (days && count) {
      const expiry = Math.min(...auditHistory.map(entry => entry.time)) + days * dayMs;
      preview.textContent = `下次到期时间 ${new Date(expiry).toLocaleString()}。清理以全部记录为准，不受筛选影响。`;
    } else preview.textContent = days ? '暂无待清理记录。' : '未启用跨刷新保存。';
  }

  function auditBusy() {
    return auditRestoring || Boolean(policy?.confirming);
  }

  async function applyRetention() {
    const active = policy;
    const current = () => active === policy && sameAuditAccount();
    if (!current() || auditBusy()) return;
    const days = Number(element('settingsAuditDays').value);
    if (days === policy.days || !(days === 0 || retentionDays.includes(days))) return;
    const plan = policy.cleanup;
    const reviewed = () => {
      const latest = cleanupCandidates(days);
      if (plan?.days === days && Number(element('settingsAuditDays').value) === days &&
          latest.length === plan.entries.length && latest.every((entry, index) => entry === plan.entries[index])) return true;
      auditNotice('待清理的审计记录已变化，请重新核对清单。');
      renderAudit();
      return false;
    };
    if (!reviewed()) return;
    if (plan.entries.length) {
      active.confirming = true;
      renderPolicy();
      try {
        const ids = plan.entries.map(entry => `#${entry.id}`).join('、');
        const accepted = await auditDeps.confirm?.('确认清理审计记录',
          `${element('settingsAuditPolicyPreview').textContent} 对应告警历史随记录保留。涉及 ${ids}。`, '应用并清理');
        if (!accepted || !current() || !reviewed()) return;
      } finally {
        active.confirming = false;
        if (current()) {
          renderPolicy();
          element('settingsAuditDays').focus();
        }
      }
    }
    const retained = auditHistory.filter(entry => !days || !plan.entries.includes(entry));
    if (!writeAudit(days, retained)) return;
    discardAuditRecovery();
    if (days && plan.entries.length) offerAuditRecovery(plan.entries.length);
    policy.days = days;
    auditHistory.splice(0, auditHistory.length, ...retained);
    auditNotice(days ? `已应用 ${days} 天保留策略，清理 ${plan.entries.length} 条记录。` : '已清除本机存档，改为仅本页保留。');
    renderAudit();
    (policy.recovery?.undo || element('settingsAuditDays')).focus();
  }

  function filteredAudit() {
    if (!isAdmin()) return [];
    return auditHistory.filter(entry => entry.owner === authEpoch &&
      (auditFilter === 'all' || Object.hasOwn(entry.changes, auditFilter))).reverse();
  }

  function visibleChanges(entry) {
    return auditFilter === 'all' ? entry.changes : { [auditFilter]: entry.changes[auditFilter] };
  }

  function downloadAuditFile(name, content, format) {
    const link = document.createElement('a');
    const type = { csv: 'text/csv;charset=utf-8', json: 'application/json', svg: 'image/svg+xml;charset=utf-8' }[format];
    const url = URL.createObjectURL(new Blob([content], { type }));
    try {
      link.href = url;
      link.download = `subhub-${name}-${new Date().toISOString().slice(0, 10)}.${format}`;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  const alertScopeFields = ['field', 'category', 'unit', 'window_size'];

  function alertComparisonColumns(template) {
    return [...alertScopeFields, ...template.fields, ...template.delta.map(field => `delta_${field}`)];
  }

  function alertComparisonJson(report, key, template) {
    if (key === 'full') return report;
    const select = (row, fields) => Object.fromEntries(fields.map(field => [field, row[field]]));
    return {
      schema: key === 'custom' ? 'subhub.settings-alert-comparison-custom.v1' : 'subhub.settings-alert-comparison-template.v1', template: key,
      ...select(report, alertScopeFields), direction: report.direction,
      periods: report.periods.map(period => select(period, template.fields)),
      delta: report.delta && select(report.delta, template.delta),
    };
  }

  function selectedAlertTemplate(key, comparison) {
    return key === 'custom' ? { label: '自定义字段',
      fields: comparison.fieldInputs.filter(input => input.checked).map(input => input.value),
      delta: comparison.deltaInputs.filter(input => input.checked).map(input => input.value),
    } : alertExportTemplates.get(key);
  }

  function renderCustomTemplateFields(comparison) {
    for (const input of comparison.fieldInputs) input.checked = customAlertTemplate.fields.includes(input.value);
    for (const input of comparison.deltaInputs) input.checked = customAlertTemplate.delta.includes(input.value);
    comparison.saveTemplate.disabled = !sameAuditAccount() || !alertTemplateKey;
    comparison.resetTemplate.disabled = !sameAuditAccount();
    comparison.templateKey = alertTemplateKey;
    comparison.templateNotice.textContent = policy?.alertTemplateMessage || '';
    comparison.presets.load();
  }

  function shareGroupOptions(groups) {
    return [settingsOption('new', '新建分组…'),
      ...Array.from(groups, ([value, label]) => settingsOption(value, `移至${label}`))];
  }

  function shareInGroup(item, group) {
    const moved = { ...item };
    if (group) moved.group = group;
    else delete moved.group;
    return moved;
  }

  function mountShareLibrary(panel, { current, reset, previewCode, copyCode }) {
    const limit = 12;
    const sources = new Map([['generated', '本机生成'], ['received', '收到的分享']]);
    const shelf = document.createElement('div');
    shelf.className = 'settings-share-library';
    const save = settingsButton('收录当前分享码');
    const help = document.createElement('p');
    help.id = 'settingsShareLibraryHelp';
    const helpText = '生成或预览后可收录到本机。按账号保存字段、来源、时间和分组。分组不会写入分享码。移除记录不会让已发出的分享码失效。';
    save.setAttribute('aria-describedby', help.id);
    const title = document.createElement('strong');
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const filter = document.createElement('select');
    filter.className = 'input select';
    filter.setAttribute('aria-label', '按分享来源筛选');
    filter.append(settingsOption('all', '全部来源'), ...Array.from(sources, ([key, label]) => settingsOption(key, label)));
    const groupFilter = document.createElement('select');
    groupFilter.className = 'input select';
    groupFilter.setAttribute('aria-label', '按收录分组筛选');
    const fieldFilter = document.createElement('select');
    fieldFilter.className = 'input select';
    fieldFilter.setAttribute('aria-label', '按字段筛选分享库');
    fieldFilter.append(settingsOption('all', '全部字段'),
      ...alertPeriodFields.map(field => settingsOption(`period:${field}`, `周期 · ${field}`)),
      ...alertDeltaFields.map(field => settingsOption(`delta:${field}`, `差值 · ${field}`)));
    function dateFilter(kind, labelText) {
      const label = document.createElement('label');
      label.textContent = labelText;
      const input = document.createElement('input');
      input.className = 'input';
      input.type = 'date';
      input.dataset.shareLibraryFilter = kind;
      label.appendChild(input);
      return { label, input };
    }
    const { label: fromLabel, input: fromDate } = dateFilter('from', 'UTC 收录开始日期（含）');
    const { label: toLabel, input: toDate } = dateFilter('to', 'UTC 收录结束日期（含）');
    const filterStatus = document.createElement('p');
    filterStatus.className = 'settings-share-library-filter-status';
    filterStatus.setAttribute('role', 'status');
    filterStatus.setAttribute('aria-live', 'polite');
    const select = document.createElement('select');
    select.className = 'input select';
    select.id = 'settingsShareLibrarySelection';
    select.setAttribute('aria-label', '已收录的字段分享码');
    const columns = document.createElement('p');
    columns.id = 'settingsShareLibraryColumns';
    columns.setAttribute('aria-live', 'polite');
    select.setAttribute('aria-describedby', columns.id);
    controls.append(filter, groupFilter, fieldFilter, fromLabel, toLabel, select);
    const actions = document.createElement('div');
    actions.className = 'settings-audit-controls';
    const preview = settingsButton('重新预览');
    const copy = settingsButton('再次复制');
    const remove = settingsButton('移除所选');
    const clear = settingsButton('清空分享库');
    const cancel = settingsButton('取消移除');
    const resetFilters = settingsButton('重置分享库筛选');
    resetFilters.dataset.shareLibraryFilter = 'reset';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    actions.append(preview, copy, remove, clear, cancel, resetFilters);
    const organizer = document.createElement('div');
    organizer.className = 'settings-audit-controls settings-share-groups';
    organizer.setAttribute('role', 'group');
    organizer.setAttribute('aria-label', '整理所选分享码');
    const destination = document.createElement('select');
    destination.className = 'input select';
    destination.setAttribute('aria-label', '移入收录分组');
    const groupName = document.createElement('input');
    groupName.className = 'input';
    groupName.type = 'text';
    groupName.autocomplete = 'off';
    groupName.maxLength = 24;
    groupName.placeholder = '新分组名，最多 24 字';
    groupName.setAttribute('aria-label', '新收录分组名');
    const move = settingsButton('移动所选');
    move.setAttribute('aria-controls', select.id);
    organizer.append(destination, groupName, move);
    shelf.append(help, save, title, controls, filterStatus, columns, actions, organizer, status);
    panel.appendChild(shelf);

    const storageKey = () => sameAuditAccount() ? `subhub.settings-field-shares.v1.${encodeURIComponent(policy.accountId)}` : '';
    const identity = item => `${item.source}:${alertPresetCode(item)}`;
    const valid = rows => rows.length <= limit && rows.every(row => row &&
      (row.group === undefined ? Object.keys(row).length === 4 : Object.keys(row).length === 5 && validPresetName(row.group)) &&
      sources.has(row.source) && Number.isSafeInteger(row.time) && row.time > 0 && row.time <= 8640000000000000 &&
      validAlertFields(row) && alertPresetCode(row) === alertPresetCode(orderedAlertFields(row))) &&
      new Set(rows.map(identity)).size === rows.length;
    let key, store, items = [], pending, candidate;
    const groupKey = item => item.group ? `group:${item.group}` : 'none';
    const groupLabel = item => item.group ? `组「${item.group}」` : '未分组';
    const describe = item => `${sources.get(item.source)} · ${groupLabel(item)} · ` +
      [...item.fields, ...item.delta.map(field => `delta_${field}`)].join(', ');
    function utcDay(input) {
      if (input.validity?.badInput) return false;
      if (!input.value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return false;
      const time = Date.parse(`${input.value}T00:00:00.000Z`);
      return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === input.value ? time : false;
    }
    function libraryFilterState() {
      const from = utcDay(fromDate);
      const to = utcDay(toDate);
      const field = fieldFilter.value;
      const validField = field === 'all' || field.startsWith('period:') && alertPeriodFields.includes(field.slice(7)) ||
        field.startsWith('delta:') && alertDeltaFields.includes(field.slice(6));
      const reversed = from !== null && to !== null && from > to;
      fromDate.setAttribute('aria-invalid', String(from === false || reversed));
      toDate.setAttribute('aria-invalid', String(to === false || reversed));
      return { valid: from !== false && to !== false && validField && !reversed, from, to, field };
    }
    const bySource = () => {
      const criteria = libraryFilterState();
      if (!criteria.valid) return [];
      return items.filter(item => {
        const included = filter.value === 'all' || item.source === filter.value;
        const timestamp = item.time;
        const fieldMatches = criteria.field === 'all' || criteria.field.startsWith('period:')
          ? criteria.field === 'all' || item.fields.includes(criteria.field.slice(7))
          : item.delta.includes(criteria.field.slice(6));
        return included && fieldMatches && (criteria.from === null || timestamp >= criteria.from) &&
          (criteria.to === null || timestamp < criteria.to + dayMs);
      });
    };
    const visible = () => bySource().filter(item => groupFilter.value === 'all' || groupKey(item) === groupFilter.value);
    const selected = () => visible().find(item => identity(item) === select.value);
    const batch = createGroupBatch();
    const history = createGroupHistory();

    function historyTime(iso) {
      const time = document.createElement('time');
      time.dateTime = iso;
      time.textContent = `${iso.slice(0, 19).replace('T', ' ')} UTC`;
      return time;
    }

    function createUndoLog(records) {
      const log = document.createElement('details');
      log.className = 'settings-share-history settings-share-undo-log';
      const title = document.createElement('summary');
      const hint = document.createElement('p');
      hint.textContent = '按撤销时间倒序显示，每批可查看当时的恢复结果与跳过原因。只保留本页分组历史中仍在的批次，清空历史时一起清除。';
      const filter = document.createElement('select');
      filter.className = 'input select';
      filter.setAttribute('aria-label', '按分组撤销结果筛选');
      filter.append(settingsOption('all', '全部撤销结果'), settingsOption('full', '完整撤销'), settingsOption('partial', '部分撤销'));
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      const list = document.createElement('div');
      log.append(title, hint, filter, status, list);
      shelf.appendChild(log);
      let sequence = 0;

      function entry(record) {
        const { time, message, notes } = record.outcome;
        const row = document.createElement('details');
        const heading = document.createElement('summary');
        const result = document.createElement('span');
        result.textContent = `${groupLabel(record)} · ${message}`;
        heading.append(historyTime(time), result);
        const source = document.createElement('p');
        source.textContent = `原批次 · ${record.source} · 移动 ${record.entries.length} 项 · `;
        source.appendChild(historyTime(record.time));
        const items = document.createElement('ul');
        for (const note of notes) {
          const item = document.createElement('li');
          item.textContent = note;
          items.appendChild(item);
        }
        row.append(heading, source, items);
        return row;
      }

      function render() {
        const results = records.filter(record => record.outcome).sort((left, right) => right.outcome.order - left.outcome.order);
        title.textContent = `分组撤销记录 · ${results.length} 批`;
        filter.disabled = results.length === 0;
        if (filter.disabled) {
          filter.value = 'all';
          if (!records.length) log.open = false;
        }
        const matches = results.filter(({ outcome }) => filter.value === 'all' || filter.value === (outcome.skipped ? 'partial' : 'full'));
        const restored = matches.reduce((sum, { outcome }) => sum + outcome.restored, 0);
        const skipped = matches.reduce((sum, { outcome }) => sum + outcome.skipped, 0);
        status.textContent = matches.length ? `显示 ${matches.length}/${results.length} 批，恢复 ${restored} 项，跳过 ${skipped} 项。` :
          results.length ? '当前筛选下没有撤销记录。' : '本页暂无成功撤销的分组操作。';
        list.replaceChildren(...matches.map(entry));
      }
      filter.addEventListener('change', render);
      return {
        render,
        record(batch, result) {
          batch.outcome = { ...result, time: new Date().toISOString(), order: ++sequence };
          render();
        },
      };
    }

    function createGroupHistory() {
      const historyLimit = 10;
      const records = [];
      const box = document.createElement('details');
      box.className = 'settings-share-history';
      const summary = document.createElement('summary');
      const hint = document.createElement('p');
      hint.textContent = `仅在本页保留最近 ${historyLimit} 次成功的批量移动。展开后可预览并撤销整批移动，包含当前筛选外的预设。后续改动会跳过。刷新、切换账号或清空分享库会清除历史。`;
      const controls = document.createElement('div');
      controls.className = 'settings-audit-controls';
      const target = document.createElement('select');
      target.className = 'input select';
      target.setAttribute('aria-label', '按批量移动的目标分组筛选历史');
      const erase = settingsButton('清空分组历史');
      const cancel = settingsButton('取消清空');
      const feedback = document.createElement('p');
      feedback.id = 'settingsShareHistoryStatus';
      feedback.setAttribute('role', 'status');
      erase.setAttribute('aria-describedby', feedback.id);
      controls.append(target, erase, cancel);
      const list = document.createElement('div');
      box.append(summary, hint, controls, feedback, list);
      shelf.appendChild(box);
      const undoLog = createUndoLog(records);
      let owner;
      let account;
      let pendingUndo;

      function undoPreview(record) {
        const restores = new Map();
        const notes = [];
        for (const { before, after } of record.entries) {
          const item = items.find(candidate => identity(candidate) === identity(after));
          const label = describe(before);
          if (item === after) {
            restores.set(after, before);
            notes.push(`恢复至原位置 · ${label}`);
          } else {
            const reason = !item ? '已移除' : item.time !== after.time ? '已重新收录' :
              item.group !== after.group ? '分组已变化' : '预设已更新';
            notes.push(`跳过（${reason}） · ${label}`);
          }
        }
        return { restores, notes, skipped: record.entries.length - restores.size };
      }

      function appendUndo(row, heading, record) {
        function showOutcome() {
          const outcome = document.createElement('span');
          outcome.textContent = record.outcome.message;
          heading.appendChild(outcome);
        }
        if (record.outcome) return showOutcome();
        const toolbar = document.createElement('div');
        toolbar.className = 'settings-audit-controls';
        const trigger = settingsButton('撤销本批分组');
        const confirm = settingsButton('确认恢复原分组');
        const abort = settingsButton('取消撤销');
        const review = document.createElement('p');
        review.setAttribute('role', 'status');
        review.className = 'settings-share-undo-review';
        review.id = `settingsShareUndoReview${records.indexOf(record)}`;
        confirm.setAttribute('aria-describedby', review.id);
        toolbar.append(trigger, confirm, abort);
        row.append(review, toolbar);

        function close(message = '') {
          if (pendingUndo?.record === record) pendingUndo = null;
          review.textContent = message;
          confirm.hidden = confirm.disabled = abort.hidden = abort.disabled = true;
          trigger.hidden = false;
        }
        close();
        trigger.addEventListener('click', () => {
          if (!list.contains(row) || record.outcome || !ready()) return;
          pendingUndo?.close();
          cancelRemoval();
          batch.invalidate();
          if (!cancel.hidden) {
            cancel.hidden = cancel.disabled = true;
            erase.textContent = '清空分组历史';
            feedback.textContent = '';
          }
          const { restores, notes, skipped } = undoPreview(record);
          const message = restores.size ? `将恢复 ${restores.size} 项，跳过 ${skipped} 项。每批只能成功撤销一次。` : '暂无可恢复的预设。';
          review.textContent = [message, ...notes].join('\n');
          if (!restores.size) return;
          pendingUndo = { record, close, restores, trigger };
          trigger.hidden = true;
          confirm.hidden = confirm.disabled = abort.hidden = abort.disabled = false;
          confirm.focus();
        });
        confirm.addEventListener('click', () => {
          if (!list.contains(row) || pendingUndo?.record !== record || record.outcome || !ready()) return;
          const { restores, skipped, notes } = undoPreview(record);
          if (restores.size !== pendingUndo.restores.size || [...restores.keys()].some(item => !pendingUndo.restores.has(item))) {
            close('分享库已变化，请重新预览。');
            trigger.focus();
            return;
          }
          const next = items.map(item => restores.get(item) || item);
          const message = `已${skipped ? '部分' : '完整'}撤销，恢复 ${restores.size} 项，跳过 ${skipped} 项。`;
          if (!commit(next, message)) {
            close('撤销未写入，请检查本机存储后重新预览。');
            trigger.focus();
            return;
          }
          undoLog.record(record, { message, notes, restored: restores.size, skipped });
          toolbar.remove();
          review.remove();
          showOutcome();
          feedback.textContent = message;
          heading.focus();
        });
        abort.addEventListener('click', () => {
          close('已取消撤销。');
          trigger.focus();
        });
        row.addEventListener('toggle', () => {
          if (!row.open && pendingUndo?.record === record) close();
        });
      }

      function renderHistory(message) {
        pendingUndo?.close();
        const matches = records.filter(row => target.value === 'all' || groupKey(row) === target.value);
        const moved = matches.reduce((total, row) => total + row.entries.length, 0);
        const skipped = matches.reduce((total, row) => total + row.skipped, 0);
        summary.textContent = `批量分组历史 · ${records.length} 批`;
        erase.textContent = '清空分组历史';
        cancel.hidden = cancel.disabled = true;
        target.disabled = erase.disabled = !records.length;
        feedback.textContent = message || (records.length ? `显示 ${matches.length}/${records.length} 批，移动 ${moved} 项，跳过 ${skipped} 项。` : '本页暂无批量移动。');
        list.replaceChildren();
        for (const record of matches) {
          const row = document.createElement('details');
          const heading = document.createElement('summary');
          const description = document.createElement('span');
          description.textContent = `${record.source} · 移动 ${record.entries.length} 项至${groupLabel(record)}，跳过 ${record.skipped} 项`;
          heading.append(historyTime(record.time), description);
          const entries = document.createElement('ul');
          for (const entry of record.entries) {
            const item = document.createElement('li');
            item.textContent = describe(entry.before);
            entries.appendChild(item);
          }
          row.append(heading, entries);
          appendUndo(row, heading, record);
          list.appendChild(row);
        }
      }

      function refresh(message) {
        const options = new Map(records.map(row => [groupKey(row), groupLabel(row)]));
        target.replaceChildren(settingsOption('all', '全部目标分组'),
          ...Array.from(options, ([value, label]) => settingsOption(value, label)));
        target.value = 'all';
        renderHistory(message);
        undoLog.render();
      }

      function dismiss() {
        if (cancel.hidden) return;
        renderHistory();
        erase.focus();
      }
      target.addEventListener('change', () => renderHistory());
      erase.addEventListener('click', () => {
        if (!records.length || !current() || account !== storageKey() || owner !== authEpoch) return;
        pendingUndo?.close();
        if (cancel.hidden) {
          feedback.textContent = `将清空本页全部 ${records.length} 批历史，包括其他目标分组。撤销记录也会清空。分享库保持不变。`;
          erase.textContent = '确认清空分组历史';
          cancel.hidden = cancel.disabled = false;
          cancel.focus();
          return;
        }
        records.length = 0;
        refresh('已清空本页批量分组历史，分享库保持不变。');
        summary.focus();
      });
      cancel.addEventListener('click', dismiss);
      box.addEventListener('keydown', event => {
        if ((!pendingUndo && cancel.hidden) || event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!pendingUndo) return dismiss();
        const { trigger, close } = pendingUndo;
        close('已取消撤销。');
        trigger.focus();
      });
      box.addEventListener('toggle', () => { if (!box.open && (pendingUndo || !cancel.hidden)) renderHistory(); });
      return {
        invalidate() { pendingUndo?.close(); },
        sync() {
          pendingUndo?.close();
          if (!key || account !== key || owner !== authEpoch || !items.length) {
            account = key;
            owner = authEpoch;
            records.length = 0;
            box.open = false;
            refresh();
          } else if (!cancel.hidden) renderHistory();
        },
        add(group, source, changes, skipped) {
          const entries = changes.map(before => ({ before, after: items.find(item => identity(item) === identity(before)) }));
          records.unshift({ time: new Date().toISOString(), group, source: sources.get(source) || '全部来源',
            entries, skipped });
          if (records.length > historyLimit) records.pop();
          refresh();
        },
      };
    }

    function resolveGroup(picker, input, notify) {
      if (picker.value === 'none') return '';
      if (picker.value !== 'new') return items.find(row => groupKey(row) === picker.value)?.group;
      const name = input.value.trim();
      if (validPresetName(name) && !items.some(row => row.group === name)) return name;
      input.focus();
      notify('请输入 1 至 24 字且不含控制字符的新组名。已有分组请从列表选择。');
    }

    function createGroupBatch() {
      const box = document.createElement('details');
      box.className = 'settings-share-batch';
      const summary = document.createElement('summary');
      const hint = document.createElement('p');
      hint.textContent = '只列出当前来源和分组内的收录预设。更改筛选会取消勾选，移动不改变收录时间和字段。';
      const actions = document.createElement('div');
      actions.className = 'settings-audit-controls';
      const pickAll = settingsButton('全选当前结果');
      const deselect = settingsButton('清除勾选');
      actions.append(pickAll, deselect);
      const choices = document.createElement('div');
      choices.className = 'settings-share-batch-items';
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', '选择待移动的收录预设');
      const toolbar = document.createElement('div');
      toolbar.className = 'settings-audit-controls';
      const target = document.createElement('select');
      target.className = 'input select';
      target.setAttribute('aria-label', '批量移入收录分组');
      const name = document.createElement('input');
      name.className = 'input';
      name.type = 'text';
      name.maxLength = 24;
      name.autocomplete = 'off';
      name.placeholder = '新分组名，最多 24 字';
      name.setAttribute('aria-label', '批量新建收录分组名');
      const previewMove = settingsButton('预览批量移动');
      toolbar.append(target, name, previewMove);
      const feedback = document.createElement('p');
      feedback.setAttribute('role', 'status');
      feedback.id = 'settingsShareBatchPreview';
      const confirmation = document.createElement('div');
      confirmation.className = 'settings-audit-controls';
      const confirm = settingsButton('确认批量移动');
      confirm.setAttribute('aria-describedby', feedback.id);
      const abort = settingsButton('取消移动');
      confirmation.append(confirm, abort);
      box.append(summary, hint, actions, choices, toolbar, feedback, confirmation);
      shelf.appendChild(box);
      const picks = new Map();
      let plan;
      const picked = () => visible().filter(item => picks.get(item)?.checked);

      function invalidate(message = '') {
        plan = null;
        feedback.textContent = message;
        confirmation.hidden = confirm.disabled = abort.disabled = true;
      }

      function updateChecks() {
        invalidate();
        const count = picked().length;
        summary.textContent = `批量整理收录预设 · 已选 ${count}/${picks.size} 项`;
        name.hidden = target.value !== 'new';
        pickAll.disabled = count === picks.size;
        deselect.disabled = previewMove.disabled = !count;
      }

      function revise() {
        history.invalidate();
        cancelRemoval();
        updateChecks();
      }

      function renderBatch(rows, groups) {
        box.hidden = !rows.length;
        if (!rows.length) box.open = false;
        choices.replaceChildren();
        picks.clear();
        for (const item of rows) {
          const label = document.createElement('label');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.autocomplete = 'off';
          checkbox.addEventListener('change', revise);
          const text = document.createElement('span');
          text.textContent = describe(item);
          label.append(checkbox, text);
          choices.appendChild(label);
          picks.set(item, checkbox);
        }
        target.replaceChildren(...shareGroupOptions(groups));
        target.value = 'new';
        name.value = '';
        updateChecks();
      }

      function checkAll(checked) {
        for (const checkbox of picks.values()) checkbox.checked = checked;
        revise();
        (checked ? deselect : pickAll).focus();
      }
      pickAll.addEventListener('click', () => checkAll(true));
      deselect.addEventListener('click', () => checkAll(false));
      target.addEventListener('change', () => {
        revise();
        if (!name.hidden) name.focus();
      });
      name.addEventListener('input', revise);
      const readGroup = () => resolveGroup(target, name, invalidate);
      previewMove.addEventListener('click', () => {
        if (!ready()) return;
        revise();
        const checked = picked();
        if (!checked.length) return;
        const group = readGroup();
        if (group === undefined) return;
        const changes = checked.filter(item => (item.group || '') !== group);
        if (!changes.length) return invalidate('所选预设已在目标分组，无需移动。');
        const skipped = checked.length - changes.length;
        plan = { group, checked, changes, source: filter.value, scope: groupFilter.value };
        feedback.textContent = `将 ${changes.length} 项移至${groupLabel({ group })}，跳过 ${skipped} 项。` +
          `待移动的预设为 ${changes.map(describe).join('、')}。`;
        confirmation.hidden = confirm.disabled = abort.disabled = false;
        confirm.focus();
      });
      confirm.addEventListener('click', () => {
        if (!plan || !ready()) return;
        const { group, checked, changes, source, scope } = plan;
        const now = picked();
        if (source !== filter.value || scope !== groupFilter.value || group !== readGroup() ||
            now.length !== checked.length || now.some((item, index) => item !== checked[index])) {
          revise();
          invalidate('筛选、勾选或分组已变化，请重新预览。');
          return;
        }
        const next = items.map(item => changes.includes(item) ? shareInGroup(item, group) : item);
        const moved = next[items.indexOf(changes[0])];
        const message = `已将 ${changes.length} 项收录预设移至${groupLabel(moved)}，跳过 ${checked.length - changes.length} 项。`;
        if (commit(next, message, { moved })) {
          history.add(group, source, changes, checked.length - changes.length);
          focusSelection();
        } else {
          invalidate('移动未写入，已保留勾选，请重新预览后重试。');
          previewMove.focus();
        }
      });
      function cancelBatch() {
        invalidate('已取消批量移动，勾选保持不变。');
        previewMove.focus();
      }
      abort.addEventListener('click', cancelBatch);
      box.addEventListener('keydown', event => {
        if (!plan || event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancelBatch();
      });
      box.addEventListener('toggle', () => { if (!box.open) invalidate(); });
      return { render: renderBatch, invalidate };
    }

    function cancelRemoval(message = '') {
      pending = null;
      cancel.hidden = true;
      remove.textContent = '移除所选';
      clear.textContent = '清空分享库';
      status.textContent = message;
    }
    function stage(source, item) {
      history.invalidate();
      batch.invalidate();
      candidate = item && { source, ...orderedAlertFields(item) };
      save.textContent = candidate ? `收录分享码（${sources.get(source)}）` : '收录当前分享码';
      save.disabled = !candidate || !store?.available;
      cancelRemoval();
    }
    function updateMove() {
      const item = selected();
      groupName.hidden = destination.value !== 'new';
      move.disabled = !item || destination.value === groupKey(item);
      move.textContent = destination.value === 'new' ? '新建并移入' : '移动所选';
    }
    function showSelection() {
      const item = selected();
      preview.disabled = copy.disabled = remove.disabled = !item;
      columns.textContent = item ? `${groupLabel(item)} · 导出列 ${alertComparisonColumns(item).join(', ')}` : '当前筛选下暂无分享码。';
      organizer.hidden = !item;
      groupName.value = '';
      destination.value = item ? groupKey(item) : 'none';
      updateMove();
    }
    function focusSelection() {
      [select, preview, filter].find(control => !control.disabled && !control.hidden)?.focus();
    }
    function render(message = '', preferred = '', scope = groupFilter.value) {
      cancelRemoval(message);
      const criteria = libraryFilterState();
      const groups = new Map([['none', '未分组']]);
      for (const item of items) groups.set(groupKey(item), groupLabel(item));
      const sourceRows = bySource();
      const groupOptions = Array.from(groups, ([value, label]) => {
        const count = sourceRows.filter(item => groupKey(item) === value).length;
        return settingsOption(value, `${label}（${count}）`);
      });
      groupFilter.replaceChildren(settingsOption('all', `全部分组（${sourceRows.length}）`), ...groupOptions);
      groupFilter.value = groups.has(scope) ? scope : 'all';
      destination.replaceChildren(...shareGroupOptions(groups));
      const rows = visible();
      title.textContent = `本机分享库 · 显示 ${rows.length}/${items.length} 项 · 上限 ${limit} 项`;
      const fieldLabel = criteria.field === 'all' ? '全部字段' : criteria.field.replace('period:', '周期 · ').replace('delta:', '差值 · ');
      filterStatus.textContent = !criteria.valid
        ? '日期范围或字段筛选无效；请使用真实 UTC 日期并确保开始日期不晚于结束日期。'
        : `当前筛选命中 ${rows.length}/${items.length} 项 · ${fieldLabel} · 周期列 ${rows.reduce((sum, item) => sum + item.fields.length, 0)} · 差值列 ${rows.reduce((sum, item) => sum + item.delta.length, 0)}。日期按 UTC 首尾含日。`;
      select.replaceChildren(...rows.map(item => settingsOption(identity(item),
        `${groupLabel(item)} · ${sources.get(item.source)} · ${new Date(item.time).toLocaleString()} · ${item.fields.length} 周期列 / ${item.delta.length} 差值列`)));
      const chosen = rows.find(item => identity(item) === preferred) || rows[0];
      select.value = chosen ? identity(chosen) : '';
      select.disabled = rows.length < 2;
      clear.disabled = !items.length;
      showSelection();
      batch.render(rows, groups);
      history.sync();
    }
    function load(message) {
      const previous = key && key === storageKey() ? items : [];
      key = storageKey();
      store = key ? settingsList(key, valid) : null;
      items = (store?.read() || []).map(row => previous.find(item => identity(item) === identity(row) &&
        item.time === row.time && item.group === row.group) || row);
      filter.value = 'all';
      fieldFilter.value = 'all';
      fromDate.value = toDate.value = '';
      stage();
      render(message, '', 'all');
      help.textContent = key && !store.available ? '本机分享库无法读取，原存档未更改。仍可预览分享码。' : helpText;
    }
    function ready() {
      if (!current() || !key || key !== storageKey()) return false;
      if (store.current()) return true;
      reset('', true);
      load('分享库已变化或暂时无法读取，请核对后重试。');
      return false;
    }
    function commit(next, message, { showAll, moved } = {}) {
      if (!store.write(next.length ? next : null)) {
        cancelRemoval('无法写入本机分享库，请检查本机存储后重试。');
        return false;
      }
      items = next;
      if (showAll) filter.value = 'all';
      const scope = showAll ? 'all' : moved && groupFilter.value !== 'all' ? groupKey(moved) : groupFilter.value;
      render(message, moved && identity(moved), scope);
      return true;
    }
    save.addEventListener('click', () => {
      if (!candidate || !store?.available || !ready()) return;
      const previous = items.find(item => identity(item) === identity(candidate));
      const remaining = items.filter(item => item !== previous);
      if (remaining.length >= limit) return cancelRemoval(`已满 ${limit} 项，请先移除不需要的分享码。`);
      const message = previous ? '相同来源和字段已收录，已更新收录时间，分组不变。' : '已收录分享码。';
      const next = [{ ...(previous || candidate), time: Date.now() }, ...remaining];
      if (commit(next, message, { showAll: true })) focusSelection();
    });
    filter.addEventListener('change', () => render());
    groupFilter.addEventListener('change', () => render());
    fieldFilter.addEventListener('change', () => render());
    fromDate.addEventListener('input', () => render());
    toDate.addEventListener('input', () => render());
    fromDate.addEventListener('change', () => render());
    toDate.addEventListener('change', () => render());
    resetFilters.addEventListener('click', () => {
      if (!ready()) return;
      filter.value = 'all';
      groupFilter.value = 'all';
      fieldFilter.value = 'all';
      fromDate.value = toDate.value = '';
      render('已重置来源、分组、字段与 UTC 日期筛选。', '', 'all');
      filter.focus();
    });
    select.addEventListener('change', () => { cancelRemoval(); showSelection(); });
    destination.addEventListener('change', () => {
      cancelRemoval();
      updateMove();
      if (!groupName.hidden) groupName.focus();
    });
    groupName.addEventListener('input', () => cancelRemoval());
    move.addEventListener('click', () => {
      const item = selected();
      if (!item || !ready()) return;
      const group = resolveGroup(destination, groupName, cancelRemoval);
      if (group === undefined) return;
      const moved = shareInGroup(item, group);
      if (moved.group === item.group) return;
      const next = items.map(row => row === item ? moved : row);
      if (commit(next, `已从${groupLabel(item)}移至${groupLabel(moved)}，收录时间不变。`, { moved })) focusSelection();
    });
    preview.addEventListener('click', () => {
      const item = selected();
      if (item && ready()) previewCode(item);
    });
    copy.addEventListener('click', () => {
      const item = selected();
      if (item && ready()) return copyCode(item, item.source, copy);
    });
    function requestRemoval(all) {
      if (!ready() || !items.length) return;
      const item = selected();
      if (!all && !item) return;
      history.invalidate();
      const target = all ? clear : remove;
      const token = all ? 'all' : identity(item);
      if (pending !== token) {
        reset();
        pending = token;
        cancel.hidden = false;
        target.textContent = all ? '确认清空分享库' : '确认移除';
        status.textContent = all ? `将清空全部 ${items.length} 项，包含其他来源和分组。再次点击确认。` : '将移除所选分享码，再次点击确认。本机预设不受影响。';
        return;
      }
      if (commit(all ? [] : items.filter(row => row !== item), all ? '已清空分享库。' : '已移除分享码。')) {
        (select.disabled ? filter : select).focus();
      }
    }
    remove.addEventListener('click', () => requestRemoval(false));
    clear.addEventListener('click', () => requestRemoval(true));
    function cancelPending() {
      const target = pending === 'all' ? clear : remove;
      cancelRemoval('已取消移除。');
      target.focus();
    }
    cancel.addEventListener('click', cancelPending);
    shelf.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !pending) return;
      event.preventDefault();
      event.stopPropagation();
      cancelPending();
    });
    return { load, stage, sync(event) {
      if (!key || event.key !== key) return;
      reset('', true);
      load('已同步其他标签页的分享库。');
    } };
  }

  function mountPresetSharing(box, comparison, { ready, current, selected, reset, applyFields }) {
    const panel = document.createElement('details');
    panel.className = 'settings-preset-sharing';
    const title = document.createElement('summary');
    title.textContent = '分享与接收字段预设';
    const help = document.createElement('p');
    help.id = 'settingsPresetShareHelp';
    help.textContent = '分享码仅含周期和差值字段。接收后先预览，再套用到当前导出。如需保留，可在上方命名保存。';
    const copy = settingsButton('复制所选预设分享码');
    const outgoing = document.createElement('textarea');
    outgoing.className = 'input';
    outgoing.rows = 2;
    outgoing.readOnly = true;
    outgoing.setAttribute('aria-label', '所选预设的只读分享码');
    const label = document.createElement('label');
    label.textContent = '接收分享码';
    const incoming = document.createElement('textarea');
    incoming.className = 'input';
    incoming.rows = 2;
    incoming.autocomplete = 'off';
    incoming.spellcheck = false;
    incoming.placeholder = `粘贴以 ${alertPresetPrefix} 开头的分享码`;
    incoming.setAttribute('aria-describedby', help.id);
    label.appendChild(incoming);
    const read = settingsButton('预览分享字段');
    const discard = settingsButton('清除分享码');
    const actions = document.createElement('div');
    actions.className = 'settings-audit-controls';
    actions.append(read, discard);
    const preview = document.createElement('p');
    preview.id = 'settingsPresetSharePreview';
    preview.setAttribute('role', 'status');
    const apply = settingsButton('套用预览字段');
    apply.setAttribute('aria-describedby', preview.id);
    panel.append(title, help, copy, outgoing, label, actions, preview, apply);
    box.appendChild(panel);

    let plan, request = 0;
    const draft = () => selectedAlertTemplate('custom', comparison);
    const library = mountShareLibrary(panel, { current, reset, copyCode, previewCode(item) {
      incoming.value = alertPresetCode(item);
      previewInput(item.source);
      apply.focus();
    } });
    function invalidate(clear = false) {
      request++;
      plan = null;
      library.stage();
      apply.disabled = true;
      outgoing.hidden = true;
      outgoing.value = '';
      preview.textContent = '';
      if (clear) incoming.value = '';
      read.disabled = discard.disabled = !incoming.value;
    }
    async function copyCode(item, source, trigger = copy) {
      reset('', true);
      const ticket = request;
      const code = alertPresetCode(item);
      const restoreFocus = !document.activeElement || document.activeElement === trigger ||
        document.activeElement === document.body || document.activeElement === document.documentElement;
      outgoing.value = code;
      outgoing.hidden = false;
      discard.disabled = false;
      library.stage(source, item);
      try {
        await globalThis.navigator.clipboard.writeText(code);
        if (request === ticket && current()) preview.textContent = '已复制分享码，仅包含字段标识。';
      } catch {
        if (request !== ticket || !current()) return;
        restoreClipboardFocus(trigger, outgoing, restoreFocus);
        preview.textContent = '浏览器未允许复制，请手动复制已选中的分享码。';
      }
    }
    copy.addEventListener('click', () => {
      if (!ready()) return;
      const item = selected();
      if (item) return copyCode(item, 'generated', copy);
    });
    incoming.addEventListener('input', () => reset());
    discard.addEventListener('click', () => {
      incoming.value = '';
      reset();
      incoming.focus();
    });
    function previewInput(source) {
      if (!current()) return;
      reset();
      const item = readAlertPresetCode(incoming.value);
      if (!item) {
        preview.textContent = '分享码无效。请检查版本、字段名称和重复项，至少需要一个周期字段。';
        return;
      }
      const before = draft();
      const previous = alertComparisonColumns(before);
      const next = alertComparisonColumns(item);
      const added = next.filter(column => !previous.includes(column));
      const removed = previous.filter(column => !next.includes(column));
      plan = { code: incoming.value, before: alertPresetCode(before), item };
      library.stage(source, item);
      preview.textContent = `预览列 ${next.join(', ')}。` +
        (added.length || removed.length ? `新增 ${added.join(', ') || '无'}。移除 ${removed.join(', ') || '无'}。` : '与当前勾选一致。');
      apply.disabled = false;
    }
    read.addEventListener('click', () => previewInput('received'));
    apply.addEventListener('click', () => {
      if (!current() || !plan) return;
      if (plan.code !== incoming.value || plan.before !== alertPresetCode(draft())) {
        reset();
        preview.textContent = '分享码或勾选已变化，请重新预览。';
        return;
      }
      incoming.value = '';
      applyFields(plan.item, '已套用分享字段，可命名保存为本机预设。');
    });
    return { invalidate, library, select(item) { copy.disabled = !item; } };
  }

  function mountAlertPresets(comparison) {
    const limit = 8;
    const box = document.createElement('details');
    box.className = 'settings-alert-presets';
    const title = document.createElement('summary');
    const help = document.createElement('p');
    help.id = 'settingsAlertPresetHelp';
    help.textContent = `按账号在本机保存最多 ${limit} 套字段组合。套用只更改当前勾选，默认模板及筛选范围保持不变。`;
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const select = document.createElement('select');
    select.className = 'input select';
    select.setAttribute('aria-label', '选择已存字段预设');
    select.setAttribute('aria-describedby', 'settingsAlertPresetColumns');
    const apply = settingsButton('套用到当前字段');
    const remove = settingsButton('删除预设');
    const preview = document.createElement('span');
    preview.className = 'settings-alert-preset-columns';
    preview.id = 'settingsAlertPresetColumns';
    preview.setAttribute('aria-live', 'polite');
    const name = document.createElement('input');
    name.className = 'input';
    name.type = 'text';
    name.maxLength = 24;
    name.autocomplete = 'off';
    name.placeholder = '输入预设名，最多 24 字';
    name.setAttribute('aria-label', '新建或覆盖的字段预设名');
    name.setAttribute('aria-describedby', help.id);
    const save = settingsButton('将勾选存为预设');
    const cancel = settingsButton('取消确认');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    controls.append(select, apply, remove, preview, name, save, cancel);
    box.append(title, help, controls, status);
    comparison.editor.appendChild(box);

    let key, store, items = [], pendingAction;
    const valid = rows => rows.length <= limit && rows.every(item => item && Object.keys(item).length === 3 &&
      validPresetName(item.name) && validAlertFields(item)) && new Set(rows.map(item => item.name)).size === rows.length;
    const selected = () => items.find(item => item.name === select.value);
    const storageKey = () => sameAuditAccount() ? `subhub.settings-alert-presets.v1.${encodeURIComponent(policy.accountId)}` : '';
    const sharing = mountPresetSharing(box, comparison, { ready, current, selected, reset, applyFields });
    function reset(message = '', clearShare = false) {
      sharing.invalidate(clearShare);
      pendingAction = null;
      save.textContent = '将勾选存为预设';
      remove.textContent = '删除预设';
      cancel.hidden = true;
      status.textContent = message;
    }
    function showSelection() {
      const item = selected();
      sharing.select(item);
      apply.disabled = remove.disabled = !item;
      preview.textContent = item ? alertComparisonColumns(item).join(', ') : '暂无预设，可将当前勾选命名保存。';
    }
    function render(preferred, message) {
      reset(message, true);
      title.textContent = `我的字段预设 · ${items.length}/${limit}`;
      name.value = '';
      name.disabled = save.disabled = !store?.available;
      select.disabled = items.length < 2;
      select.replaceChildren(...items.map(item => settingsOption(item.name, item.name)));
      select.value = preferred || items[0]?.name || '';
      showSelection();
    }
    function load(message) {
      key = storageKey();
      store = key ? settingsList(key, valid) : null;
      items = store?.read() || [];
      if (!key) box.open = false;
      render('', key && !store.available ? '无法读取本机字段预设，原存档未更改。' : message);
      sharing.library.load();
    }
    function current() {
      return key && key === storageKey() && comparison.templateKey === alertTemplateKey &&
        comparison.report && comparison.picker.value === 'custom' && !auditBusy();
    }
    function ready() {
      if (!current()) return false;
      if (store.current()) return true;
      load('字段预设已变化，请核对最新列表后重试。');
      return false;
    }
    function commit(next, preferred, message) {
      if (!store.write(next.length ? next : null)) return reset('无法写入预设，请检查本机存储或其他标签页的修改。');
      items = next;
      render(preferred, message);
      (select.disabled ? (items.length ? apply : name) : select).focus();
    }
    function confirmAction(action, item, button, text) {
      const signature = JSON.stringify([action, item]);
      if (signature === pendingAction) return true;
      reset(`再次点击确认${text}「${item.name}」，也可按 Escape 取消。`);
      pendingAction = signature;
      button.textContent = `确认${text}`;
      cancel.hidden = false;
      return false;
    }
    function cancelAction() {
      const target = remove.textContent === '确认删除' ? remove : save;
      reset('已取消，原预设未变更。');
      target.focus();
    }
    select.addEventListener('change', () => { reset(); showSelection(); });
    name.addEventListener('input', () => reset());
    cancel.addEventListener('click', cancelAction);
    box.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !pendingAction) return;
      event.preventDefault();
      event.stopPropagation();
      cancelAction();
    });
    function applyFields(item, message) {
      for (const input of comparison.fieldInputs) input.checked = item.fields.includes(input.value);
      for (const input of comparison.deltaInputs) input.checked = item.delta.includes(input.value);
      updateAlertExport(comparison, comparison.report);
      comparison.templateNotice.textContent = '当前导出已使用预设字段，默认模板未改动。';
      reset(message);
      if (!item.name) {
        name.value = '';
        (name.disabled ? comparison.fieldInputs[0] : name).focus();
      }
    }
    apply.addEventListener('click', () => {
      if (!ready()) return;
      const item = selected();
      if (item) applyFields(item, `已套用「${item.name}」。`);
    });
    save.addEventListener('click', () => {
      if (!ready()) return;
      const value = name.value.trim();
      if (!validPresetName(value)) {
        name.focus();
        return reset('请输入 1 至 24 字的预设名，不得包含控制字符。');
      }
      const { fields, delta } = selectedAlertTemplate('custom', comparison);
      const item = { name: value, fields, delta };
      if (!validAlertFields(item)) return reset('周期字段至少保留一项，请核对所选字段。');
      const existing = items.find(entry => entry.name === value);
      if (!existing && items.length >= limit) return reset(`预设已满 ${limit} 项，请先删除或覆盖已有预设。`);
      if (existing && !confirmAction('replace', item, save, '覆盖')) return;
      commit([item, ...items.filter(entry => entry !== existing)], value, `已保存「${value}」。`);
    });
    remove.addEventListener('click', () => {
      if (!ready()) return;
      const item = selected();
      if (!item || !confirmAction('remove', item, remove, '删除')) return;
      commit(items.filter(entry => entry !== item), '', `已删除「${item.name}」，当前勾选不变。`);
    });
    return { load, reset, sync(event) {
      if (key && (event.key === key || event.key === null)) load('已同步其他标签页的字段预设。');
      else sharing.library.sync(event);
    } };
  }

  function alertComparisonCsv(report, template) {
    const columns = alertComparisonColumns(template);
    const cell = value => typeof value === 'string' ? `"${value.replace(/"/g, '""')}"` : value ?? '';
    const rows = report.periods.map((period, index) => {
      const change = index === 0 ? report.delta : null;
      return [...alertScopeFields.map(key => report[key]), ...template.fields.map(key => period[key]),
        ...template.delta.map(key => change?.[key])].map(cell).join(',');
    });
    return `\ufeff${columns.join(',')}\r\n${rows.join('\r\n')}\r\n`;
  }

  function exportAlertComparison(comparison, format) {
    if (!sameAuditAccount() || !comparison.report || alertLog.trend.section.hidden) return;
    if (pruneAudit()) {
      renderAudit();
      if (comparison.report) comparison.status.textContent = '部分审计记录已过期，请核对更新后的周期再导出。';
      return;
    }
    const key = comparison.picker.value;
    const template = selectedAlertTemplate(key, comparison);
    if (!template || !template.fields.length) {
      comparison.status.textContent = '请选择有效的告警对比导出模板，周期字段至少保留一项。';
      return;
    }
    try {
      const content = format === 'csv' ? alertComparisonCsv(comparison.report, template)
        : JSON.stringify(alertComparisonJson(comparison.report, key, template), null, 2);
      downloadAuditFile('settings-alert-comparison' + (key === 'full' ? '' : `-${key}`), content, format);
      comparison.status.textContent = `已请求下载 ${format.toUpperCase()} 告警对比，仅含两个周期的汇总。模板：${template.label}。`;
    } catch {
      comparison.status.textContent = '无法下载告警对比，请检查浏览器下载权限后重试。';
    }
  }

  function updateAlertExport(comparison, report) {
    const { actions, scope, status, picker, fields, columns } = comparison;
    comparison.report = report;
    status.textContent = '';
    fields.hidden = !report;
    comparison.editor.hidden = !report || picker.value !== 'custom';
    if (!report) {
      picker.value = 'full';
      columns.textContent = '';
      actions.replaceChildren();
      scope.textContent = '';
      return;
    }
    const template = selectedAlertTemplate(picker.value, comparison);
    if (!template) {
      scope.textContent = '模板无效，请重新选择。';
      columns.textContent = '';
      actions.replaceChildren();
      return;
    }
    const description = picker.value === 'full' ? '导出完整周期汇总' : picker.value === 'brief'
      ? '仅保留告警数、占比及其差值，不含记录总数和覆盖量' : picker.value === 'coverage'
        ? '保留覆盖量、记录数、告警数及告警数差值，不含占比'
        : '仅导出下方勾选的周期与差值字段';
    scope.textContent = `${report.field} · ${report.category} · ${report.direction}。${description}，不受历史下钻影响。UTC 截止时间不含在内，缺失指标和差值留空。`;
    columns.textContent = alertComparisonColumns(template).join(', ');
    for (const button of actions.children) button.disabled = !template.fields.length;
    if (!template.fields.length) status.textContent = '自定义模板至少需要一个周期字段。';
    if (actions.children.length) return;
    for (const format of ['json', 'csv']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.alertExport = format;
      button.textContent = `导出告警对比 ${format.toUpperCase()}`;
      button.setAttribute('aria-describedby', scope.id);
      button.disabled = !template.fields.length;
      button.addEventListener('click', () => {
        if (actions.contains(button)) exportAlertComparison(comparison, format);
      });
      actions.appendChild(button);
    }
  }

  function buildAlertComparison() {
    const section = document.createElement('section');
    section.className = 'settings-alert-comparison';
    const heading = document.createElement('h4');
    heading.id = 'settingsAlertComparisonHeading';
    heading.textContent = '告警周期对比';
    section.setAttribute('aria-labelledby', heading.id);
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const baseline = document.createElement('select');
    baseline.className = 'input select';
    baseline.setAttribute('aria-label', '对比周期（UTC）');
    baseline.addEventListener('change', () => {
      if (!sameAuditAccount() || alertLog.trend.section.hidden) return;
      alertLog.trend.selected = null;
      renderAudit();
    });
    controls.append(heading, baseline);
    const periods = document.createElement('div');
    periods.className = 'settings-alert-periods';
    const difference = document.createElement('p');
    difference.setAttribute('role', 'status');
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = '本期为上图时段，默认对比紧邻上期。占比为匹配告警数 ÷ 该期保留记录数。仅统计本机仍保留的记录，未记录时段不补零。点有告警的周期查看历史。';
    const scope = document.createElement('p');
    scope.id = 'settingsAlertExportScope';
    scope.className = 'hint';
    const fields = document.createElement('div');
    fields.className = 'settings-alert-template';
    const label = document.createElement('label');
    label.textContent = '告警对比导出模板';
    const picker = document.createElement('select');
    picker.className = 'input select';
    picker.id = 'settingsAlertExportTemplate';
    label.setAttribute('for', picker.id);
    picker.setAttribute('aria-describedby', scope.id);
    for (const [key, template] of alertExportTemplates) {
      const option = document.createElement('option');
      option.value = key;
      option.textContent = template.label;
      picker.appendChild(option);
    }
    const customOption = document.createElement('option');
    customOption.value = 'custom';
    customOption.textContent = '自定义字段';
    picker.appendChild(customOption);
    picker.value = 'full';
    const preview = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '预览导出列（JSON 按周期分层）';
    const columns = document.createElement('code');
    preview.append(summary, columns);
    const editor = document.createElement('fieldset');
    editor.className = 'settings-alert-custom-editor';
    editor.setAttribute('aria-describedby', 'settingsAlertCustomHelp settingsAlertCustomStatus');
    const editorTitle = document.createElement('legend');
    editorTitle.textContent = '自定义告警导出字段';
    const editorHelp = document.createElement('p');
    editorHelp.id = 'settingsAlertCustomHelp';
    editorHelp.textContent = '勾选后实时预览并用于本次导出；周期字段至少保留一项，差值可不选。保存后按当前账号在本机复用，跨标签页同步。';
    const templateNotice = document.createElement('p');
    templateNotice.id = 'settingsAlertCustomStatus';
    templateNotice.setAttribute('role', 'status');
    const fieldInputs = [], deltaInputs = [];
    const addChoice = (field, group, target) => {
      const choice = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = field;
      const name = fieldNames[field] || ({ period: '周期名称', start_utc: 'UTC 起始', end_exclusive_utc: 'UTC 截止（不含）',
        covered_units: '覆盖时间桶', records: '记录数', alerts: '告警数', alert_percent: '告警比例', percentage_points: '百分点' })[field] || field;
      const text = document.createElement('span');
      text.textContent = name;
      choice.append(input, text);
      group.appendChild(choice);
      target.push(input);
    };
    const periodGroup = document.createElement('div');
    periodGroup.className = 'settings-alert-custom-choices';
    periodGroup.setAttribute('role', 'group');
    periodGroup.setAttribute('aria-label', '周期字段');
    const deltaGroup = document.createElement('div');
    deltaGroup.className = 'settings-alert-custom-choices';
    deltaGroup.setAttribute('role', 'group');
    deltaGroup.setAttribute('aria-label', '差值字段');
    for (const field of alertPeriodFields) addChoice(field, periodGroup, fieldInputs);
    for (const field of alertDeltaFields) addChoice(field, deltaGroup, deltaInputs);
    const saveTemplate = document.createElement('button');
    saveTemplate.type = 'button';
    saveTemplate.className = 'btn btn-ghost btn-sm';
    saveTemplate.textContent = '保存此自定义模板';
    const resetTemplate = document.createElement('button');
    resetTemplate.type = 'button';
    resetTemplate.className = 'btn btn-ghost btn-sm';
    resetTemplate.textContent = '恢复完整字段';
    const periodTitle = document.createElement('h5');
    periodTitle.textContent = '周期字段';
    const deltaTitle = document.createElement('h5');
    deltaTitle.textContent = '对比差值';
    editor.append(editorTitle, editorHelp, periodTitle, periodGroup, deltaTitle, deltaGroup, saveTemplate, resetTemplate, templateNotice);
    fields.append(label, picker, editor, preview);
    const actions = document.createElement('div');
    actions.className = 'settings-alert-exports';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    section.append(controls, periods, difference, hint, scope, fields, actions, status);
    const comparison = { section, baseline, periods, difference, scope, fields, picker, columns, actions, status,
      editor, fieldInputs, deltaInputs, saveTemplate, resetTemplate, templateNotice, templateKey: alertTemplateKey };
    comparison.presets = mountAlertPresets(comparison);
    renderCustomTemplateFields(comparison);
    picker.addEventListener('change', () => {
      comparison.presets.reset();
      if (sameAuditAccount() && comparison.report) updateAlertExport(comparison, comparison.report);
      editor.hidden = picker.value !== 'custom';
    });
    editor.hidden = true;
    for (const input of [...fieldInputs, ...deltaInputs]) input.addEventListener('change', () => {
      if (!sameAuditAccount()) return;
      comparison.presets.reset();
      if (picker.value !== 'custom') picker.value = 'custom';
      editor.hidden = false;
      templateNotice.textContent = '字段选择尚未保存，本次导出将使用当前勾选。';
      if (comparison.report) updateAlertExport(comparison, comparison.report);
    });
    saveTemplate.addEventListener('click', () => {
      if (!sameAuditAccount()) return;
      const nextFields = fieldInputs.filter(input => input.checked).map(input => input.value);
      if (!nextFields.length) {
        templateNotice.textContent = '自定义模板至少需要一个周期字段。';
        fieldInputs[0].focus();
        return;
      }
      if (saveAlertTemplate(comparison)) {
        editor.hidden = false;
        picker.value = 'custom';
        if (comparison.report) updateAlertExport(comparison, comparison.report);
        saveTemplate.focus();
      }
    });
    resetTemplate.addEventListener('click', () => {
      if (!sameAuditAccount()) return;
      for (const input of fieldInputs) input.checked = true;
      for (const input of deltaInputs) input.checked = true;
      if (saveAlertTemplate(comparison)) {
        customAlertTemplate = { fields: [...alertPeriodFields], delta: [...alertDeltaFields] };
        renderCustomTemplateFields(comparison);
        if (picker.value === 'custom' && comparison.report) updateAlertExport(comparison, comparison.report);
        templateNotice.textContent = '已恢复完整字段，并清除本机自定义配置。';
        resetTemplate.focus();
      }
    });
    return comparison;
  }

  function clearAlertComparison(comparison) {
    comparison.baseline.value = '';
    comparison.baseline.replaceChildren();
    comparison.periods.replaceChildren();
    comparison.difference.textContent = '';
    updateAlertExport(comparison, null);
  }

  function alertPeriod(entries, matches, end, unit, size) {
    const start = end - (size - 1) * unit;
    const inPeriod = entry => entry.time >= start && entry.time < end + unit;
    const records = entries.filter(inPeriod);
    const alerts = matches.filter(alert => inPeriod(alert.entry));
    const total = records.length;
    const covered = new Set(records.map(entry => Math.floor(entry.time / unit))).size;
    const rate = total ? 100 * alerts.length / total : null;
    return { start, end, total, covered, alerts, rate };
  }

  function renderAlertComparison(entries, matches, { end, unit, size, label, windows, category }) {
    const { trend } = alertLog;
    const { periods, baseline, difference } = trend.comparison;
    const focused = periods.contains(document.activeElement) && document.activeElement.dataset.alertPeriod;
    const adjacent = end - size * unit;
    const earlier = windows.filter(time => time < adjacent);
    const chosen = baseline.value && earlier.includes(Number(baseline.value)) ? baseline.value : '';
    const dates = time => `${label(time - (size - 1) * unit)} 至 ${label(time)}`;
    baseline.replaceChildren();
    for (const time of [adjacent, ...earlier]) {
      const option = document.createElement('option');
      option.value = time === adjacent ? '' : String(time);
      option.textContent = (time === adjacent ? '紧邻上期 · ' : '更早 · ') + dates(time);
      baseline.appendChild(option);
    }
    baseline.disabled = !earlier.length;
    baseline.value = chosen;
    const current = alertPeriod(entries, matches, end, unit, size);
    const previous = alertPeriod(entries, matches, Number(chosen || adjacent), unit, size);
    const reference = chosen ? '对比期' : '上期';
    const report = {
      schema: 'subhub.settings-alert-comparison.v1',
      field: auditFilter === 'all' ? '全部设置项' : fieldNames[auditFilter],
      category, unit: unit === dayMs ? 'day' : 'hour', window_size: size,
      direction: `本期减${reference}`, periods: [], delta: null,
    };
    let selected;
    periods.replaceChildren();
    for (const [name, period] of [['本期', current], [reference, previous]]) {
      const percent = period.total ? Math.round(period.rate * 10) / 10 : null;
      report.periods.push({
        period: name,
        start_utc: new Date(period.start).toISOString(),
        end_exclusive_utc: new Date(period.end + unit).toISOString(),
        covered_units: period.covered,
        records: period.total,
        alerts: period.total ? period.alerts.length : null,
        alert_percent: percent,
      });
      const key = `${name}:${period.start}:${period.end}`;
      const pressed = trend.selected === key && period.alerts.length > 0;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost';
      button.dataset.alertPeriod = key;
      button.disabled = !period.alerts.length;
      button.setAttribute('aria-pressed', String(pressed));
      const heading = document.createElement('strong');
      heading.textContent = `${name} · ` + (period.total ? `${category} ${period.alerts.length} 条` : '没有保留记录');
      const range = document.createElement('span');
      range.textContent = `${dates(period.end)} UTC`;
      const sample = document.createElement('span');
      sample.textContent = period.total ? `共 ${period.total} 条记录 · 占比 ${percent}% · 覆盖 ${period.covered}/${size} ${unit === dayMs ? '天' : '小时'}` : '占比 —';
      button.append(heading, range, sample);
      button.addEventListener('click', () => {
        if (!periods.contains(button) || button.disabled || !sameAuditAccount()) return;
        trend.selected = pressed ? null : key;
        alertLog.details.open = true;
        renderAudit();
      });
      periods.appendChild(button);
      if (pressed) selected = { title: `${name} ${dates(period.end)}`, alerts: period.alerts };
    }
    if (current.total && previous.total) {
      const signed = value => value > 0 ? `+${value}` : String(value);
      const delta = current.alerts.length - previous.alerts.length;
      const points = Math.round((current.rate - previous.rate) * 10) / 10;
      report.delta = { alerts: delta, percentage_points: points };
      difference.textContent = `本期较${reference}：${category} ${signed(delta)} 条 · 占比 ${signed(points)} 个百分点。`;
    } else difference.textContent = `${reference}没有保留记录，无法计算差值。`;
    updateAlertExport(trend.comparison, report);
    if (focused) {
      const target = periods.querySelector(`[data-alert-period="${focused}"]`);
      (target && !target.disabled ? target : trend.axis).focus({ preventScroll: true });
    }
    return selected;
  }

  function buildAlertTrend() {
    const section = document.createElement('section');
    section.className = 'settings-alert-trend';
    const heading = document.createElement('h3');
    heading.id = 'settingsAlertTrendHeading';
    heading.textContent = '审计告警趋势';
    section.setAttribute('aria-labelledby', heading.id);
    const controls = document.createElement('div');
    controls.className = 'settings-audit-controls';
    const axis = document.createElement('select');
    axis.className = 'input select';
    axis.setAttribute('aria-label', '告警趋势粒度');
    for (const [value, title] of [['days', '按日 · 7 天'], ['hours', '按小时 · 6 小时']]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = title;
      axis.appendChild(option);
    }
    const range = document.createElement('select');
    range.className = 'input select';
    range.setAttribute('aria-label', '有本机记录的时间段（UTC）');
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = '从最近一条匹配的本机记录向前分段，按 UTC 统计。— 表示没有保留记录，0 表示有记录但无匹配告警。点柱子可筛选下方告警历史。';
    const chart = document.createElement('div');
    chart.className = 'settings-alert-bars';
    chart.setAttribute('role', 'group');
    chart.tabIndex = 0;
    const result = document.createElement('p');
    result.setAttribute('role', 'status');
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'btn btn-ghost btn-sm';
    reset.textContent = '取消时段筛选';
    controls.append(axis, range, reset);
    const comparison = buildAlertComparison();
    section.append(heading, controls, note, chart, result, comparison.section);
    const trend = { section, axis, range, chart, result, reset, comparison, selected: null };
    const update = () => {
      trend.selected = null;
      if (sameAuditAccount()) renderAudit();
    };
    axis.addEventListener('change', () => { range.value = ''; comparison.baseline.value = ''; update(); });
    range.addEventListener('change', () => { comparison.baseline.value = ''; update(); });
    reset.addEventListener('click', () => {
      update();
      if (!section.hidden) axis.focus();
    });
    return trend;
  }

  function renderAlertTrend(entries, matches) {
    const { trend, filter } = alertLog;
    const { chart, result, range, axis, reset } = trend;
    const focused = chart.contains(document.activeElement) && document.activeElement.dataset.alertTime;
    const previous = range.value;
    range.replaceChildren();
    chart.replaceChildren();
    result.textContent = '';
    trend.section.hidden = !entries.length;
    if (!entries.length) {
      trend.selected = null;
      clearAlertComparison(trend.comparison);
      return [];
    }
    const hourly = axis.value === 'hours';
    const unit = hourly ? dayMs / 24 : dayMs;
    const size = hourly ? 6 : 7;
    const bucket = time => Math.floor(time / unit) * unit;
    const label = time => new Date(time).toISOString().slice(0, hourly ? 13 : 10).replace('T', ' ') + (hourly ? ':00' : '');
    const latest = bucket(Math.max(...entries.map(entry => entry.time)));
    const windows = new Set(entries.map(entry => latest - Math.floor((latest - bucket(entry.time)) / (size * unit)) * size * unit));
    const ordered = [...windows].sort((left, right) => right - left);
    for (const end of ordered) {
      const option = document.createElement('option');
      option.value = end === latest ? '' : String(end);
      option.textContent = `${label(end - (size - 1) * unit)} 至 ${label(end)}` + (end === latest ? '（最近）' : '');
      range.appendChild(option);
    }
    range.disabled = windows.size < 2;
    range.value = previous && windows.has(Number(previous)) && Number(previous) !== latest ? previous : '';
    const end = Number(range.value || latest);
    const category = alertKinds.get(filter.value);
    const period = renderAlertComparison(entries, matches, { end, unit, size, label, windows: ordered, category });
    const bins = Array.from({ length: size }, (_, index) =>
      alertPeriod(entries, matches, end - (size - 1 - index) * unit, unit, 1));
    const selected = bins.find(bin => bin.start === trend.selected && bin.alerts.length);
    if (!selected && !period) trend.selected = null;
    reset.hidden = !selected && !period;
    const peak = Math.max(...bins.map(bin => bin.alerts.length));
    const count = bins.reduce((sum, bin) => sum + bin.alerts.length, 0);
    chart.setAttribute('aria-label', `${category}，${hourly ? '逐小时' : '逐日'}记录数，UTC`);
    for (const bin of bins) {
      const value = bin.alerts.length;
      const time = label(bin.start);
      const bar = document.createElement('button');
      bar.type = 'button';
      bar.dataset.alertTime = String(bin.start);
      bar.disabled = value === 0;
      bar.title = `${time} UTC · ` + (bin.total ? `${bin.total} 条记录 · ${category} ${value} 条` : '没有保留记录');
      bar.setAttribute('aria-label', bar.title);
      bar.setAttribute('aria-pressed', String(bin === selected));
      const number = document.createElement('strong');
      number.textContent = bin.total ? String(value) : '—';
      const track = document.createElement('span');
      track.className = 'settings-alert-track';
      const fill = document.createElement('span');
      fill.style.height = `${peak ? 100 * value / peak : 0}%`;
      track.appendChild(fill);
      const tick = document.createElement('span');
      tick.textContent = hourly ? time.slice(-5, -3) + '时' : time.slice(-2) + '日';
      bar.append(number, track, tick);
      bar.addEventListener('click', () => {
        if (!chart.contains(bar) || !value || !sameAuditAccount()) return;
        trend.selected = bin === selected ? null : bin.start;
        alertLog.details.open = true;
        renderAudit();
      });
      chart.appendChild(bar);
    }
    result.textContent = `${category} · 图中 ${count} 条，峰值 ${peak} 条。` + (selected ?
      `历史仅显示 ${label(selected.start)} UTC 的 ${selected.alerts.length} 条。` : period ?
        `历史仅显示${period.title} UTC 的 ${period.alerts.length} 条。` :
        `历史显示所有时段，共 ${matches.length} 条。`);
    if (focused) {
      const target = chart.querySelector(`[data-alert-time="${focused}"]`);
      (target && !target.disabled ? target : axis).focus({ preventScroll: true });
    }
    return selected?.alerts ?? period?.alerts ?? matches;
  }

  function buildAlertLog(panel, records) {
    const overview = document.createElement('section');
    overview.className = 'settings-alert-overview';
    overview.setAttribute('aria-label', '审计告警统计概览');
    const details = document.createElement('details');
    details.className = 'settings-audit-policy settings-alert-log';
    const summary = document.createElement('summary');
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = '按变更时的规则记录，静默期间只留痕。历史随审计记录清理，不包含设置值。';
    const label = document.createElement('label');
    label.className = 'settings-audit-controls';
    label.textContent = '告警类别';
    const filter = document.createElement('select');
    filter.className = 'input select';
    for (const [key, title] of alertKinds) {
      const option = document.createElement('option');
      option.textContent = title;
      option.value = key;
      filter.appendChild(option);
    }
    const trend = buildAlertTrend();
    filter.addEventListener('change', () => {
      trend.selected = null;
      renderAudit();
    });
    label.appendChild(filter);
    const list = document.createElement('ol');
    list.setAttribute('aria-label', '审计告警历史，最新在前');
    const empty = document.createElement('p');
    details.append(summary, hint, label, list, empty);
    panel.insertBefore(overview, records);
    panel.insertBefore(trend.section, records);
    panel.insertBefore(details, records);
    alertLog = { overview, details, summary, list, empty, filter, trend };
    resetAlertLog();
  }

  function resetAlertLog() {
    if (!alertLog) return;
    alertLog.details.open = false;
    alertLog.overview.replaceChildren();
    alertLog.filter.value = 'all';
    const { trend } = alertLog;
    trend.selected = null;
    trend.axis.value = 'days';
    trend.range.value = '';
    trend.range.replaceChildren();
    clearAlertComparison(trend.comparison);
    trend.chart.replaceChildren();
    trend.chart.setAttribute('aria-label', '');
    trend.result.textContent = '';
    trend.section.hidden = true;
    alertLog.list.replaceChildren();
    alertLog.summary.textContent = alertLog.empty.textContent = '';
  }

  function describeAlert(entry) {
    const fields = Object.keys(visibleChanges(entry));
    const sensitive = fields.filter(field => sensitiveFields.has(field));
    const counts = entry.alert?.counts;
    const repeated = fields.filter(field => counts?.[field]);
    if (!sensitive.length && !repeated.length) return null;
    const kinds = ['all'];
    const reasons = [];
    if (sensitive.length) {
      kinds.push('sensitive');
      reasons.push(`敏感项变更 · ${sensitive.map(field => fieldNames[field]).join('、')}`);
    }
    if (repeated.length) {
      kinds.push('frequent');
      const items = repeated.map(field => `${fieldNames[field]} ${counts[field]} 次`);
      reasons.push(`频繁变更 · ${frequencyMinutes} 分钟内 ${items.join('、')}（阈值 ${entry.alert.threshold} 次）`);
    }
    if (entry.alert?.muted) kinds.push('muted');
    return { entry, kinds, reasons, fields: new Set([...sensitive, ...repeated]) };
  }

  function drillIntoAlerts(kind, field) {
    if (!isAdmin() || policy?.owner !== authEpoch || policy.alertKey !== alertKey()) return;
    if (field) {
      auditFilter = field;
      element('settingsAuditFilter').value = field;
      element('settingsAuditStatus').textContent = '';
    }
    alertLog.trend.selected = null;
    alertLog.trend.range.value = '';
    alertLog.trend.comparison.baseline.value = '';
    alertLog.filter.value = kind;
    alertLog.details.open = true;
    renderAudit();
    if (element('settingsAudit').hidden) element('settingsAuditPolicy')?.querySelector('summary')?.focus();
    else alertLog.filter.focus();
  }

  function renderAlertOverview(alerts, total) {
    const { overview, filter } = alertLog;
    const active = overview.contains(document.activeElement) && document.activeElement.dataset.alertStat;
    const heading = document.createElement('h3');
    heading.textContent = `告警统计概览 · ${auditFilter === 'all' ? '全部设置项' : fieldNames[auditFilter]}`;
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = `当前筛选的 ${total} 条本机记录中有 ${alerts.length} 条告警。每条只计一次，分类可重叠。` +
      (alerts.length ? `最近一次 ${new Date(alerts[0].entry.time).toLocaleString()}。` : '');
    const metrics = document.createElement('div');
    metrics.className = 'settings-alert-metrics';
    const byField = new Map();
    const totals = new Map([...alertKinds.keys()].map(key => [key, 0]));
    for (const alert of alerts) {
      for (const kind of alert.kinds) totals.set(kind, totals.get(kind) + 1);
      for (const field of alert.fields) byField.set(field, (byField.get(field) || 0) + 1);
    }
    function statButton(key, title, count, kind, field) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost';
      button.dataset.alertStat = key;
      button.textContent = `${title} · ${count} 条`;
      button.disabled = !count;
      button.setAttribute('aria-label', `查看${button.textContent}`);
      if (!field) button.setAttribute('aria-pressed', String(filter.value === kind));
      button.addEventListener('click', () => {
        if (overview.contains(button) && count) drillIntoAlerts(kind, field);
      });
      return button;
    }
    for (const [kind, title] of alertKinds) metrics.appendChild(statButton(kind, title, totals.get(kind), kind));
    overview.replaceChildren(heading, note, metrics);
    if (byField.size && auditFilter === 'all') {
      const leaders = document.createElement('div');
      leaders.className = 'settings-audit-controls';
      const title = document.createElement('strong');
      title.textContent = '告警最多的设置项';
      leaders.appendChild(title);
      const ranked = [...byField].sort((left, right) => right[1] - left[1]);
      for (const [field, count] of ranked.slice(0, 3)) {
        leaders.appendChild(statButton(field, fieldNames[field], count, 'all', field));
      }
      overview.appendChild(leaders);
    }
    if (active) {
      const replacement = overview.querySelector(`[data-alert-stat="${active}"]`);
      (replacement && !replacement.disabled ? replacement : element('settingsAuditFilter')).focus({ preventScroll: true });
    }
  }

  function locateRecord(entry) {
    if (!isAdmin() || entry.owner !== authEpoch || policy?.alertKey !== alertKey()) return;
    if (pruneAudit()) renderAudit();
    if (!auditHistory.includes(entry)) return;
    const target = element('settingsAuditList').querySelector(`[data-audit-record="${entry.id}"]`);
    target?.focus();
  }

  function renderAlertLog(entries) {
    const { list, summary, filter, empty } = alertLog;
    const alerts = entries.map(describeAlert).filter(Boolean);
    renderAlertOverview(alerts, entries.length);
    const matches = renderAlertTrend(entries, alerts.filter(alert => alert.kinds.includes(filter.value)));
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.alertEntry;
    list.replaceChildren();
    let count = 0;
    for (const { entry, reasons } of matches) {
      const item = document.createElement('li');
      const header = document.createElement('strong');
      const mode = entry.alert ? (entry.alert.muted ? '静默留痕' : '已触发') : '旧记录，静默状态未知';
      header.textContent = `#${entry.id} · ${new Date(entry.time).toLocaleString()} · ${mode}`;
      const description = document.createElement('span');
      description.textContent = `${entry.label} · ${reasons.join('；')}`;
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'btn btn-ghost btn-sm';
      locate.textContent = `定位记录 #${entry.id}`;
      locate.dataset.alertEntry = String(entry.id);
      locate.addEventListener('click', () => locateRecord(entry));
      item.append(header, description, locate);
      list.appendChild(item);
      count++;
    }
    summary.textContent = `审计告警历史 · ${count} 条`;
    empty.hidden = count > 0;
    empty.textContent = count ? '' : '当前筛选下没有告警历史。';
    if (focused) (list.querySelector(`[data-alert-entry="${focused}"]`) || filter).focus({ preventScroll: true });
  }

  function auditAlerts(entries) {
    const now = Date.now();
    const preferences = policy?.alerts ?? defaultAlerts;
    const { muted, nextChange: boundary } = quietPeriod(preferences, now);
    const recent = new Map();
    const sensitive = new Set();
    for (const entry of entries) {
      const fields = Object.keys(visibleChanges(entry));
      if (fields.some(field => sensitiveFields.has(field))) sensitive.add(entry.id);
      if (muted || entry.time <= now - frequencyWindow || entry.time > now) continue;
      for (const field of fields) {
        if (!recent.has(field)) recent.set(field, []);
        recent.get(field).push(entry);
      }
    }
    const repeated = new Set();
    const counts = [];
    let nextChange = boundary;
    for (const [field, events] of recent) {
      if (events.length < preferences.threshold) continue;
      counts.push(`${fieldNames[field]} ${events.length} 次`);
      for (const entry of events) {
        repeated.add(entry.id);
        nextChange = Math.min(nextChange, entry.time + frequencyWindow);
      }
    }
    const warnings = [];
    if (counts.length) warnings.push(`最近 ${frequencyMinutes} 分钟频繁变更：${counts.join('、')}。请核对是否重复保存或恢复。`);
    if (!muted && sensitive.size) warnings.push(`当前记录中有 ${sensitive.size} 条涉及敏感项。请核对变更时间和操作来源。`);
    const notice = element('settingsAuditAlerts');
    if (notice) {
      const message = warnings.join(' ');
      if (notice.textContent !== message) notice.textContent = message;
      notice.hidden = !message;
    }
    return { nextChange, sensitive, repeated };
  }

  function markAuditEntry(line, entry, alerts) {
    const sensitive = alerts.sensitive.has(entry.id);
    const repeated = alerts.repeated.has(entry.id);
    if (!sensitive && !repeated) return;
    const flag = document.createElement('strong');
    flag.className = 'settings-audit-flag';
    flag.textContent = [sensitive && '敏感项变更', repeated && '频繁变更'].filter(Boolean).join(' · ');
    line.className += sensitive ? ' settings-audit-sensitive' : ' settings-audit-frequent';
    line.appendChild(flag);
  }

  function exportAudit() {
    if (pruneAudit()) renderAudit();
    const status = element('settingsAuditStatus');
    const entries = filteredAudit().map(entry => {
      const changes = visibleChanges(entry);
      const result = { id: entry.id, time: new Date(entry.time).toISOString(), label: entry.label, changes };
      if (changes.auto_backup && entry.backupDay) result.backupDay = entry.backupDay;
      return result;
    });
    if (!entries.length) {
      if (status) status.textContent = '当前筛选没有可导出的记录。';
      return;
    }
    try {
      const payload = JSON.stringify({ version: 1, filter: auditFilter, exportedAt: new Date().toISOString(), entries }, null, 2);
      downloadAuditFile('settings-audit', payload, 'json');
      if (status) status.textContent = `已请求导出 ${entries.length} 条设置审计记录；敏感值已脱敏。`;
    } catch {
      if (status) status.textContent = '无法下载审计记录，请检查浏览器下载权限。';
    }
  }

  function renderAudit() {
    const list = element('settingsAuditList');
    const panel = element('settingsAudit');
    if (!list || !panel) return;
    if (!alertLog) buildAlertLog(panel, list);
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.auditEntry;
    list.replaceChildren();
    if (auditHistory.length && auditHistory[0].owner !== authEpoch) auditHistory.length = 0;
    pruneAudit();
    renderPolicy();
    const entries = filteredAudit();
    const alerts = auditAlerts(entries);
    scheduleCleanup(alerts.nextChange);
    const match = element('settingsAuditMatches');
    const download = element('settingsAuditExport');
    if (download) download.disabled = !entries.length;
    panel.hidden = !search || !auditHistory.length || !isAdmin();
    if (match) match.textContent = panel.hidden ? '' : `${entries.length}/${auditHistory.length} 条记录` +
      (entries.length ? '' : '（当前筛选无结果）');
    if (panel.hidden) {
      resetAlertLog();
      if (focused) element('settingsAuditPolicy')?.querySelector('summary')?.focus();
      return;
    }
    renderAlertLog(entries);
    for (const entry of entries) {
      const item = document.createElement('li');
      const line = document.createElement('div');
      line.className = 'settings-audit-item';
      line.dataset.auditRecord = String(entry.id);
      line.tabIndex = -1;
      markAuditEntry(line, entry, alerts);
      const summary = document.createElement('span');
      const changes = visibleChanges(entry);
      const labels = Object.entries(changes).map(([field, value]) => describe(field, value.before, value.after));
      summary.textContent = `${entry.label} · ${new Date(entry.time).toLocaleString()} · ${labels.join('；')}`;
      if (changes.auto_backup && entry.backupDay) summary.textContent += ` · 当时最近备份 ${entry.backupDay}（上海时间）`;
      line.appendChild(summary);
      const fields = Object.keys(changes).filter(field => safeFields.has(field));
      if (fields.length && auditDeps.post) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'btn btn-ghost btn-sm';
        button.textContent = '恢复变更前的值';
        button.dataset.auditEntry = String(entry.id);
        button.setAttribute('aria-label', '恢复变更前的值 · ' + fields.map(field => fieldNames[field]).join('、'));
        button.setAttribute('aria-disabled', String(auditRestoring));
        button.addEventListener('click', () => restoreAudit(entry, fields));
        line.appendChild(button);
      }
      item.appendChild(line); list.appendChild(item);
    }
    if (focused) (list.querySelector(`[data-audit-entry="${focused}"]`) || list.querySelector('button') || element('settingsAuditFilter'))?.focus({ preventScroll: true });
  }

  function recordChange(keys, previous, saved, label = '设置已保存', owner = authEpoch) {
    if (!isAdmin() || owner !== authEpoch) return;
    const changes = {};
    for (const field of keys) {
      const before = previous?.[field], after = saved?.[field];
      if (before === after && field !== 'clash_secret_set') continue;
      if (sensitiveFields.has(field)) changes[field] = { before: Boolean(before), after: Boolean(after) };
      else if (validSetting(field, before) && validSetting(field, after)) changes[field] = { before, after };
    }
    if (!Object.keys(changes).length) return;
    prepareAudit();
    pruneAudit();
    discardAuditRecovery();
    if (!auditLabels.has(label)) label = '设置已保存';
    const date = saved?.last_backup_date;
    const backupDay = changes.auto_backup && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
    const entry = { id: ++auditSequence, owner, time: Date.now(), label, changes, backupDay };
    auditHistory.push(entry);
    if (auditHistory.length > auditLimit) auditHistory.shift();
    entry.alert = alertSnapshot(changes, entry.time);
    if (policy.days) writeAudit();
    if (search) renderAudit();
    else scheduleCleanup();
  }

  async function restoreAudit(entry, fields) {
    const { pending, remote, confirm, api, post, apply, refresh } = auditDeps;
    const current = () => isAdmin() && entry.owner === authEpoch && auditHistory.includes(entry);
    if (pruneAudit()) renderAudit();
    if (!current() || auditBusy()) return;
    const status = element('settingsAuditStatus');
    const before = state.settings;
    const keys = fields.filter(key => before?.[key] !== entry.changes[key].before);
    if (!keys.length) {
      status.textContent = '当前值已经与历史值相同，无需恢复。';
      return;
    }
    const ready = () => {
      if (pruneAudit()) renderAudit();
      if (!current()) return false;
      if (pending() || editingClash || globalThis.SubHubKeyboardShortcuts?.hasDraft() ||
          Object.keys(scheduleBaseline ? scheduleChanges(scheduleBaseline.settings) : scheduleDraft || {}).length) {
        status.textContent = '有待保存的设置，请先完成编辑。';
      } else if (keys.some(key => key === 'auto_sync_min' || key === 'clash_sync_min') && !remote()) {
        status.textContent = '远程调用已暂停，无法恢复同步设置。';
      } else if (keys.some(key => !validSetting(key, before?.[key]) || state.settings?.[key] !== before[key])) {
        status.textContent = '当前设置已变化或无法核对，请重新读取。';
      } else return true;
      return false;
    };
    if (!ready()) return;
    const payload = Object.fromEntries(keys.map(key => [key, entry.changes[key].before]));
    const details = keys.map(key => describe(key, before[key], payload[key])).join('；');
    auditRestoring = true;
    renderPolicy();
    status.textContent = '';
    try {
      if (!await confirm('恢复历史设置', `${details}。接口地址和密钥不会恢复。`, '核对并恢复') || !ready()) return;
      status.textContent = '正在核对当前设置…';
      renderAudit();
      const latest = await api('/api/settings');
      if (!ready()) return;
      if (keys.some(key => latest.settings?.[key] !== before[key])) {
        status.textContent = '服务器设置已变化，未提交恢复。请重新读取后核对。';
        return;
      }
      const response = await post('/api/settings', payload);
      if (entry.owner !== authEpoch || !isAdmin()) return;
      if (keys.some(key => !validSetting(key, response.settings?.[key]))) throw new Error();
      const matched = keys.every(key => response.settings[key] === payload[key]);
      apply(keys, response.settings, before, matched ? '恢复历史设置' : '恢复结果与目标不同');
      await refresh(response);
      if (entry.owner !== authEpoch || !isAdmin()) return;
      status.textContent = matched
        ? '已恢复所选设置，敏感项未变更。' : '保存结果与目标值不同，请核对服务器返回的设置。';
    } catch {
      if (current()) status.textContent = '恢复失败，请重新读取设置后核对。';
    } finally {
      if (entry.owner === authEpoch) {
        auditRestoring = false;
        renderAudit();
      }
    }
  }

  function changes() {
    if (!search || !isAdmin()) return;
    const draft = scheduleBaseline?.epoch === authEpoch ? scheduleChanges(scheduleBaseline.settings) : scheduleDraft;
    const fields = Object.keys(draft || {});
    const dirty = { schedule: fields.length > 0, shortcuts: globalThis.SubHubKeyboardShortcuts?.hasDraft(), clash: editingClash };
    const panel = element('settingsPending');
    for (const button of panel.querySelectorAll('[data-review]')) button.hidden = !dirty[button.dataset.review];
    const labels = [];
    if (dirty.schedule) labels.push('定时测活 ' + fields.length + ' 项');
    if (dirty.shortcuts) labels.push('快捷键');
    if (dirty.clash) labels.push('Clash 配置');
    panel.hidden = !labels.length;
    element('settingsPendingText').textContent = labels.length ? '未保存 · ' + labels.join('、') : '';
    warn(!!labels.length);
  }

  function updateClashDraft() {
    const baseline = state.settings || {};
    editingClash = element('clashApiUrl').value.trim() !== (baseline.clash_api_url || '') ||
      !!element('clashApiSecret').value.trim() || Number(element('clashSyncMin').value) !== (baseline.clash_sync_min || 0);
    changes();
  }

  function review(key) {
    setSettingsCategory(key === 'shortcuts' ? 'all' : 'runtime');
    if (key === 'shortcuts') element('panelShortcutSettingsMount').querySelector('input')?.focus();
    else if (key === 'clash') element('clashApiUrl').focus();
    else {
      const changes = scheduleBaseline ? scheduleChanges(scheduleBaseline.settings) : {};
      const first = scheduleFields[Object.keys(changes)[0]];
      const control = first && document.querySelector(first);
      (control && !control.disabled ? control : element('scheduleTitle')).focus();
    }
  }

  function mount(options = {}) {
    auditDeps = options;
    if (!search) {
      search = element('settingsSearch');
      window.addEventListener('storage', event => {
        syncStoredReminder(event);
        syncAlertTemplate(event);
      });
      const page = element('page-settings');
      groupSections(page);
      element('settingsSearchBar').hidden = false;
      search.addEventListener('input', () => {
        if (search.value.trim()) collapsed.clear();
        render();
      });
      element('settingsReset').addEventListener('click', () => {
        setSettingsCategory('all');
        search.focus();
      });
      for (const button of element('settingsPending').querySelectorAll('[data-review]')) {
        button.addEventListener('click', () => review(button.dataset.review));
      }
      const auditSelect = element('settingsAuditFilter');
      auditSelect?.addEventListener('change', () => {
        auditFilter = auditSelect.value;
        alertLog.trend.selected = null;
        alertLog.trend.range.value = '';
        alertLog.trend.comparison.baseline.value = '';
        element('settingsAuditStatus').textContent = '';
        renderAudit();
      });
      element('settingsAuditExport')?.addEventListener('click', exportAudit);
      element('settingsAuditDays')?.addEventListener('change', renderPolicy);
      element('settingsAuditApply')?.addEventListener('click', applyRetention);
      for (const id of ['settingsAuditThreshold', 'settingsAuditStart', 'settingsAuditEnd']) {
        element(id)?.addEventListener('input', editAlerts);
      }
      element('settingsAuditQuiet')?.addEventListener('change', editAlerts);
      element('settingsAuditSavePreferences')?.addEventListener('click', saveAlerts);
      element('settingsAuditResetPreferences')?.addEventListener('click', () => {
        if (!policy || policy.owner !== authEpoch || !isAdmin() || auditRestoring) return;
        fillAlerts(defaultAlerts);
        editAlerts();
        element('settingsAuditThreshold').focus();
      });
      const checkDraft = event => {
        if (clashFields.includes(event.target.id)) updateClashDraft();
        else if (event.target.closest('#panelShortcutSettingsMount, [data-settings-section="runtime"]')) changes();
      };
      page.addEventListener('input', checkDraft);
      page.addEventListener('change', checkDraft);
    }
    filter(element('settingsFilter').querySelector('[aria-pressed="true"]').dataset.category);
    prepareAudit();
    renderAudit();
    changes();
  }

  function clear() {
    warn(false);
    editingClash = false;
    cancelCleanup();
    discardAuditRecovery();
    element('settingsAuditPolicy')?.querySelector('.settings-audit-duration')?.remove();
    element('settingsAuditPolicy')?.querySelector('.settings-reminder-transfer')?.remove();
    policy?.reminder?.remove();
    policy = null;
    chartShareMetricState = null;
    alertTemplateKey = '';
    alertTemplateSnapshot = null;
    customAlertTemplate = { fields: [...alertPeriodFields], delta: [...alertDeltaFields] };
    if (alertLog) renderCustomTemplateFields(alertLog.trend.comparison);
    auditHistory.length = auditSequence = 0;
    auditNotice('');
    auditDeps = {};
    auditRestoring = false;
    if (!search) return;
    element('settingsPending').hidden = true;
    element('settingsPendingText').textContent = '';
    const auditStatus = element('settingsAuditStatus');
    if (auditStatus) auditStatus.textContent = '';
    auditFilter = 'all';
    const auditSelect = element('settingsAuditFilter');
    if (auditSelect) auditSelect.value = auditFilter;
    renderAudit();
    setSettingsCategory('all');
  }

  globalThis.SubHubSettingsBrowser = Object.freeze({ mount, filter, clear, changes, recordChange, restoring: () => auditRestoring,
    keepClash: () => editingClash,
    savedClash(payload) {
      const secret = element('clashApiSecret');
      if (secret.value.trim() === (payload.clash_api_secret || '')) secret.value = '';
      editingClash = !!secret.value.trim() || element('clashApiUrl').value.trim() !== payload.clash_api_url ||
        Number(element('clashSyncMin').value) !== payload.clash_sync_min;
      changes();
    },
  });
})();
