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
  const element = id => document.getElementById(id);
  let search, category = 'all', pending = false, editingClash = false;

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

  function mount() {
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
      const checkDraft = event => {
        if (clashFields.includes(event.target.id)) updateClashDraft();
        else if (event.target.closest('#panelShortcutSettingsMount, [data-settings-section="runtime"]')) changes();
      };
      page.addEventListener('input', checkDraft);
      page.addEventListener('change', checkDraft);
    }
    filter(element('settingsFilter').querySelector('[aria-pressed="true"]').dataset.category);
    changes();
  }

  function clear() {
    warn(false);
    editingClash = false;
    if (!search) return;
    element('settingsPending').hidden = true;
    element('settingsPendingText').textContent = '';
    setSettingsCategory('all');
  }

  globalThis.SubHubSettingsBrowser = Object.freeze({ mount, filter, clear, changes,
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
