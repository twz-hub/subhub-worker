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
  const defaultAlerts = Object.freeze({ threshold: 3, quiet: false, start: '22:00', end: '07:00' });
  const frequencyMinutes = 10;
  const frequencyWindow = frequencyMinutes * 60000;
  const dayMs = 86400000;
  const retentionDays = [1, 7, 30, 90];
  const auditLabels = new Set(['设置已保存', 'Clash 配置已保存', '恢复历史设置', '恢复结果与目标不同']);
  let policy = null, cleanupTimer = null;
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
    return { id: entry.id, time: entry.time, label: entry.label, owner: authEpoch, changes, backupDay };
  }

  function writeAudit(days = policy.days, records = auditHistory) {
    if (!policy.key || policy.owner !== authEpoch || !isAdmin()) return false;
    try {
      const storage = globalThis.localStorage;
      if (storage.getItem(policy.key) !== policy.snapshot) {
        auditNotice('其他页面已更改本机记录，本页未覆盖。请刷新后核对保留策略和记录。');
        return false;
      }
      const entries = records.map(({ id, time, label, changes, backupDay }) => ({ id, time, label, changes, backupDay }));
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
    if (!policy || !auditHistory.length || !window.setTimeout || !isAdmin() || policy.owner !== authEpoch) return;
    const expiry = policy.days ? Math.min(...auditHistory.map(entry => entry.time)) + policy.days * dayMs : Infinity;
    const earliest = Math.min(expiry, nextAlertChange);
    if (!Number.isFinite(earliest)) return;
    const active = policy;
    cleanupTimer = window.setTimeout(() => {
      if (active === policy && active.owner === authEpoch && isAdmin()) renderAudit();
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
    auditHistory.length = auditSequence = 0;
    policy = { key, owner: authEpoch, days: 0, snapshot: null };
    loadAlerts();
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
    if (!visible) {
      capacity.textContent = preview.textContent = '';
      panel.open = false;
      select.value = '0';
      apply.disabled = true;
      return;
    }
    const count = auditHistory.length;
    const period = policy.days ? `${policy.days} 天` : '仅本页';
    capacity.textContent = `${period} · ${count}/${auditLimit} 条` + (count === auditLimit ? ' · 已满，下次将移除最早一条' : ` · 还可保留 ${auditLimit - count} 条`);
    select.disabled = !policy.key || auditRestoring;
    const days = Number(select.value);
    apply.disabled = select.disabled || days === policy.days || !(days === 0 || retentionDays.includes(days));
    if (!policy.key) preview.textContent = '未取得账号标识，记录仅本页可见。';
    else if (days !== policy.days) {
      const removed = count - retainedEntries(days).length;
      preview.textContent = days ? `应用后本机保留 ${count - removed} 条，立即清理 ${removed} 条过期记录。清理无法撤销。` :
        '应用后将删除本机保存的审计记录，仅在当前页面保留，刷新即清空。';
    } else if (days && count) {
      const expiry = Math.min(...auditHistory.map(entry => entry.time)) + days * dayMs;
      preview.textContent = `下次到期时间 ${new Date(expiry).toLocaleString()}。清理以全部记录为准，不受筛选影响。`;
    } else preview.textContent = days ? '暂无待清理记录。' : '未启用跨刷新保存。';
  }

  function applyRetention() {
    if (!isAdmin() || !policy?.key || policy.owner !== authEpoch || auditRestoring) return;
    const days = Number(element('settingsAuditDays').value);
    if (days === policy.days || !(days === 0 || retentionDays.includes(days))) return;
    pruneAudit();
    const retained = retainedEntries(days);
    const removed = auditHistory.length - retained.length;
    if (!writeAudit(days, retained)) return;
    policy.days = days;
    auditHistory.splice(0, auditHistory.length, ...retained);
    auditNotice(days ? `已应用 ${days} 天保留策略，清理 ${removed} 条记录。` : '已清除本机存档，改为仅本页保留。');
    renderAudit();
    element('settingsAuditDays').focus();
  }

  function filteredAudit() {
    if (!isAdmin()) return [];
    return auditHistory.filter(entry => entry.owner === authEpoch &&
      (auditFilter === 'all' || Object.hasOwn(entry.changes, auditFilter))).reverse();
  }

  function visibleChanges(entry) {
    return auditFilter === 'all' ? entry.changes : { [auditFilter]: entry.changes[auditFilter] };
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
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
      try {
        link.href = url;
        link.download = `subhub-settings-audit-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      if (status) status.textContent = `已请求导出 ${entries.length} 条设置审计记录；敏感值已脱敏。`;
    } catch {
      if (status) status.textContent = '无法下载审计记录，请检查浏览器下载权限。';
    }
  }

  function renderAudit() {
    const list = element('settingsAuditList');
    const panel = element('settingsAudit');
    if (!list || !panel) return;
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
      if (focused) element('settingsAuditPolicy')?.querySelector('summary')?.focus();
      return;
    }
    for (const entry of entries) {
      const item = document.createElement('li');
      const line = document.createElement('div');
      line.className = 'settings-audit-item';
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
    if (!auditLabels.has(label)) label = '设置已保存';
    const date = saved?.last_backup_date;
    const backupDay = changes.auto_backup && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
    auditHistory.push({ id: ++auditSequence, owner, time: Date.now(), label, changes, backupDay });
    if (auditHistory.length > auditLimit) auditHistory.shift();
    if (policy.days) writeAudit();
    if (search) renderAudit();
    else scheduleCleanup();
  }

  async function restoreAudit(entry, fields) {
    const { pending, remote, confirm, api, post, apply, refresh } = auditDeps;
    const current = () => isAdmin() && entry.owner === authEpoch && auditHistory.includes(entry);
    if (pruneAudit()) renderAudit();
    if (!current() || auditRestoring) return;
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
    policy = null;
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
