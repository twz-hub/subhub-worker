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

  function filteredAudit() {
    if (!isAdmin()) return [];
    return auditHistory.filter(entry => entry.owner === authEpoch &&
      (auditFilter === 'all' || Object.hasOwn(entry.changes, auditFilter))).reverse();
  }

  function visibleChanges(entry) {
    return auditFilter === 'all' ? entry.changes : { [auditFilter]: entry.changes[auditFilter] };
  }

  function exportAudit() {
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
    const entries = filteredAudit();
    const match = element('settingsAuditMatches');
    const download = element('settingsAuditExport');
    if (download) download.disabled = !entries.length;
    panel.hidden = !search || !auditHistory.length || !isAdmin();
    if (match) match.textContent = panel.hidden ? '' : `${entries.length}/${auditHistory.length} 条记录` +
      (entries.length ? '' : '（当前筛选无结果）');
    if (panel.hidden) return;
    for (const entry of entries) {
      const item = document.createElement('li');
      const line = document.createElement('div');
      line.className = 'settings-audit-item';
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
    if (focused) (list.querySelector(`[data-audit-entry="${focused}"]`) || list.querySelector('button'))?.focus({ preventScroll: true });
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
    if (auditHistory.length && auditHistory[0].owner !== owner) auditHistory.length = 0;
    const date = saved?.last_backup_date;
    const backupDay = changes.auto_backup && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
    auditHistory.push({ id: ++auditSequence, owner, time: Date.now(), label, changes, backupDay });
    while (auditHistory.length > 20) auditHistory.shift();
    if (search) renderAudit();
  }

  async function restoreAudit(entry, fields) {
    const { pending, remote, confirm, api, post, apply, refresh } = auditDeps;
    const current = () => isAdmin() && entry.owner === authEpoch && auditHistory.includes(entry);
    if (!current() || auditRestoring) return;
    const status = element('settingsAuditStatus');
    const before = state.settings;
    const keys = fields.filter(key => before?.[key] !== entry.changes[key].before);
    if (!keys.length) {
      status.textContent = '当前值已经与历史值相同，无需恢复。';
      return;
    }
    const ready = () => {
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
      if (!current()) return;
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
      const checkDraft = event => {
        if (clashFields.includes(event.target.id)) updateClashDraft();
        else if (event.target.closest('#panelShortcutSettingsMount, [data-settings-section="runtime"]')) changes();
      };
      page.addEventListener('input', checkDraft);
      page.addEventListener('change', checkDraft);
    }
    filter(element('settingsFilter').querySelector('[aria-pressed="true"]').dataset.category);
    renderAudit();
    changes();
  }

  function clear() {
    warn(false);
    editingClash = false;
    auditHistory.length = 0;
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
