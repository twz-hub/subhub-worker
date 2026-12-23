'use strict';

(() => {
  const defaults = { search: '/', next: 'j', previous: 'k', select: 'x', all: 'a' };
  const names = { search: ['聚焦搜索', 'Focus search'], next: ['下一个节点', 'Next node'], previous: ['上一个节点', 'Previous node'], select: ['切换当前选择', 'Toggle selection'], all: ['全选已渲染节点', 'Select rendered nodes'] };
  let dependencies = {}, root = null, revision = 0, syncCatalog = null, filterValue = '', targetValue = 'any', scopeValue = 'all', searchInput = null, practiceTarget = null, scopeSelect = null;
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const allowed = () => dependencies.authorized?.() === true;
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = value; return element; };

  function catalog(preferences) {
    const keys = preferences?.keys;
    const valid = keys && Object.keys(defaults).every(action => typeof keys[action] === 'string' && /^[a-z/]$/.test(keys[action])) && new Set(Object.keys(defaults).map(action => keys[action])).size === 5;
    const entries = Object.keys(defaults).map(action => ({ key: valid ? keys[action] : defaults[action], action, label: text(...names[action]), scope: 'nodes', enabled: preferences?.enabled !== false }));
    return [...entries,
      { key: '↑ / ↓', action: 'arrows', label: text('移动节点焦点', 'Move node focus'), scope: 'nodes', enabled: preferences?.enabled !== false },
      { key: '1–5', action: 'pages', label: text('切换管理页面', 'Switch admin pages'), scope: 'global', enabled: true },
      { key: 'Ctrl/Meta+K', action: 'commands', label: text('打开命令面板', 'Open command palette'), scope: 'global', enabled: true },
      { key: '?', action: 'help', label: text('打开快捷键帮助', 'Open shortcut help'), scope: 'global', enabled: true },
      { key: 'Esc', action: 'escape', label: text('关闭当前弹窗', 'Close current dialog'), scope: 'global', enabled: true }];
  }

  function matchPractice(event, preferences) {
    if (!event || event.isComposing || event.keyCode === 229 || event.repeat || event.ctrlKey || event.altKey || event.metaKey || (event.shiftKey && event.key !== '?')) return null;
    const entries = catalog(preferences);
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) return entries.find(item => item.action === 'arrows');
    if (/^[1-5]$/.test(event.key)) return entries.find(item => item.action === 'pages');
    return entries.find(item => item.key === event.key) || null;
  }

  function clear() {
    revision++; syncCatalog = null; filterValue = ''; targetValue = 'any'; scopeValue = 'all'; searchInput = practiceTarget = scopeSelect = null;
    if (root) { root.hidden = true; root.replaceChildren(); }
  }
  function update() {
    if (!root) return;
    if (!allowed()) { clear(); return; }
    filterValue = searchInput?.value ?? filterValue;
    targetValue = practiceTarget?.value ?? targetValue;
    scopeValue = scopeSelect?.value ?? scopeValue;
    const active = document.activeElement;
    const focusedControl = active && root.contains?.(active) ? active.getAttribute?.('data-shortcut-control') : null;
    const filterSelection = focusedControl === 'filter' && Number.isInteger(active?.selectionStart) && Number.isInteger(active?.selectionEnd)
      ? { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
      : null;
    const owner = dependencies.epoch?.(), version = ++revision;
    const current = () => allowed() && owner === dependencies.epoch?.() && version === revision;
    root.hidden = false; root.replaceChildren();
    let entries = catalog(dependencies.getPreferences?.());
    const heading = create('h3', text('快捷键参考与安全练习', 'Shortcut reference and safe practice'));
    const note = create('p', text('参考当前节点快捷键偏好。输入框、组合输入、其他弹窗中暂停；练习只解释按键，不执行操作。', 'Uses current node shortcut preferences. Shortcuts pause in editable fields, composition and other dialogs. Practice explains keys without executing actions.'));
    const label = create('div'); label.className = 'shortcut-discovery-controls'; const search = create('input'); search.type = 'search'; search.maxLength = 80; search.autocomplete = 'off'; search.setAttribute('aria-label', text('筛选快捷键', 'Filter shortcuts')); search.placeholder = text('筛选快捷键', 'Filter shortcuts'); search.setAttribute('data-shortcut-control', 'filter'); search.value = filterValue; searchInput = search; label.appendChild(search);
    const targetLabel = create('label', text('练习目标 ', 'Practice target ')), target = create('select'); target.setAttribute('data-shortcut-control', 'target');
    for (const [value, caption] of [['any', text('全部节点快捷键', 'All node shortcuts')], ...Object.keys(defaults).map(action => [action, text(...names[action])])]) {
      const option = create('option', caption); option.value = value; target.appendChild(option);
    }
    target.value = targetValue; target.setAttribute('aria-label', text('选择安全练习目标', 'Choose a safe practice target')); targetLabel.appendChild(target); label.appendChild(targetLabel); practiceTarget = target;
    const table = create('table'); const caption = create('caption', text('当前浏览器快捷键参考', 'Shortcut reference for this browser')); table.appendChild(caption);
    const head = create('thead'), row = create('tr');
    for (const title of [text('按键', 'Key'), text('操作', 'Action'), text('范围', 'Scope')]) { const cell = create('th', title); cell.scope = 'col'; row.appendChild(cell); }
    head.appendChild(row); table.appendChild(head); const body = create('tbody'); table.appendChild(body);
    const status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const practiceStatus = create('p'); practiceStatus.setAttribute('role', 'status'); practiceStatus.setAttribute('aria-live', 'polite');
    target.addEventListener('change', () => { if (current()) practiceStatus.textContent = text('练习目标已更新；请聚焦练习按钮输入对应按键。不会执行节点操作。', 'Practice target updated. Focus the practice button and enter the matching key. No node action will run.'); });
    const controls = create('div'); controls.className = 'shortcut-discovery-controls';
    const scopeLabel = create('label', text('快捷键范围 ', 'Shortcut scope ')), scope = create('select'); scope.setAttribute('data-shortcut-control', 'scope');
    for (const [value, title] of [['all', text('所有范围', 'All scopes')], ['nodes', text('节点列表', 'Node list')], ['global', text('管理页面', 'Admin pages')]]) {
      const option = create('option', title); option.value = value; scope.appendChild(option);
    }
    scope.value = scopeValue; scopeLabel.appendChild(scope); scopeSelect = scope;
    const reset = create('button', text('清空筛选', 'Clear filters')); reset.type = 'button'; reset.className = 'btn btn-ghost';
    const copy = create('button', text('复制当前快捷键', 'Copy visible shortcuts')); copy.type = 'button'; copy.className = 'btn btn-ghost';
    reset.setAttribute('data-shortcut-control', 'reset');
    copy.setAttribute('data-shortcut-control', 'copy');
    copy.setAttribute('aria-label', text('复制当前筛选显示的快捷键文本', 'Copy the currently filtered shortcut list as text'));
    controls.append(scopeLabel, reset, copy);
    const copyStatus = create('p'); copyStatus.setAttribute('role', 'status'); copyStatus.setAttribute('aria-live', 'polite');
    let copyVersion = 0, copyPending = false;
    const renderRows = () => {
      copyVersion++; copyStatus.textContent = '';
      body.replaceChildren(); const query = search.value.trim().slice(0, 80).toLowerCase();
      const filtered = entries.filter(item => (scope.value === 'all' || item.scope === scope.value) && (item.key + ' ' + item.label + ' ' + item.scope + ' ' + (item.scope === 'nodes' ? text('节点列表', 'Node list') : text('管理页面', 'Admin pages'))).toLowerCase().includes(query));
      copy.disabled = filtered.length === 0 || copyPending;
      for (const item of filtered) {
        const line = create('tr'); const key = create('th', item.key); key.scope = 'row';
        line.append(key, create('td', item.label), create('td', (item.scope === 'nodes' ? text('节点列表', 'Node list') : text('管理页面', 'Admin pages')) + (item.enabled ? '' : text(' · 已停用', ' · Disabled')))); body.appendChild(line);
      }
      status.textContent = filtered.length ? text('显示 ', 'Showing ') + filtered.length + text(' 项快捷键。', ' shortcuts.') : text('没有匹配项。可清空搜索，或到快捷键设置修改映射。', 'No matches. Clear the search or edit mappings in shortcut settings.');
      return filtered;
    };
    search.addEventListener('input', () => { if (current()) renderRows(); });
    search.addEventListener('keydown', event => {
      if (!current() || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !search.value) return;
      event.preventDefault();
      event.stopPropagation();
      search.value = '';
      renderRows();
    });
    scope.addEventListener('change', () => { if (current()) renderRows(); });
    reset.addEventListener('click', () => { if (!current()) return; search.value = ''; scope.value = 'all'; renderRows(); search.focus?.(); });
    copy.addEventListener('click', async () => {
      if (!current() || copyPending) return;
      const ownedFocus = document.activeElement === copy;
      const filtered = renderRows();
      if (!filtered.length) return;
      const attempt = copyVersion;
      const mountedRoot = root;
      const content = filtered.map(item => `${item.key}\t${item.label}\t${item.scope}${item.enabled ? '' : text('\t已停用', '\tDisabled')}`).join('\n');
      copyPending = true;
      copy.disabled = true;
      copy.setAttribute('aria-busy', 'true');
      try {
        const writeText = globalThis.navigator?.clipboard?.writeText;
        if (typeof writeText !== 'function') throw new Error('clipboard_unavailable');
        await writeText.call(globalThis.navigator.clipboard, content);
        if (current() && attempt === copyVersion) copyStatus.textContent = text('已复制 ', 'Copied ') + filtered.length + text(' 项当前筛选快捷键。', ' visible shortcuts.');
      } catch {
        if (current() && attempt === copyVersion) copyStatus.textContent = text('无法访问剪贴板；可选择下方表格内容并手动复制。', 'Clipboard access is unavailable. Select and copy the table text manually.');
      } finally {
        copyPending = false;
        if (current()) {
          copy.setAttribute('aria-busy', 'false');
          copy.disabled = body.children.length === 0;
          const active = document.activeElement;
          const focusLostToDisable = active === document.body || active === document.documentElement || !active?.isConnected;
          const rootVisible = mountedRoot === root && mountedRoot?.isConnected !== false && !mountedRoot?.hidden &&
            !mountedRoot?.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
            mountedRoot?.getClientRects?.().length !== 0 && !document.hidden && document.visibilityState !== 'hidden';
          if (ownedFocus && focusLostToDisable && rootVisible) (copy.disabled ? search : copy).focus?.({ preventScroll: true });
        }
      }
    });
    const practiced = new Set();
    const progress = create('p'); progress.className = 'shortcut-practice-progress'; progress.setAttribute('role', 'status'); progress.setAttribute('aria-live', 'polite');
    const showProgress = () => { progress.textContent = text('本次已练习节点按键：', 'Node keys practiced this session: ') + practiced.size + '/5' + text('。仅当前页面内存；不执行实际操作。', '. Page memory only; no actual actions.'); };
    syncCatalog = () => {
      if (!current()) return;
      const next = catalog(dependencies.getPreferences?.());
      for (const item of next) {
        if (entries.find(entry => entry.action === item.action)?.key !== item.key) practiced.delete(item.action);
      }
      entries = next;
      renderRows(); showProgress();
    };
    showProgress();
    const resetPractice = create('button', text('重新练习', 'Reset practice')); resetPractice.type = 'button'; resetPractice.className = 'btn btn-ghost';
    resetPractice.setAttribute('data-shortcut-control', 'reset-practice');
    resetPractice.addEventListener('click', () => { if (!current()) return; practiced.clear(); showProgress(); practice.focus?.(); });
    const practice = create('button', text('聚焦此处练习按键（不执行操作）', 'Focus here to practice keys (no actions)')); practice.type = 'button'; practice.className = 'btn btn-ghost';
    practice.setAttribute('data-shortcut-control', 'practice');
    practice.addEventListener('keydown', event => {
      if (!current() || document.activeElement !== practice || ['Tab', 'Escape'].includes(event.key)) return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.ctrlKey || event.altKey || event.metaKey || (event.shiftKey && event.key !== '?')) return;
      const entry = matchPractice(event, dependencies.getPreferences?.());
      if (!entry || ['commands', 'escape'].includes(entry.action)) return;
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.();
      if (entry.scope === 'nodes' && target.value !== 'any' && target.value !== entry.action) {
        const expected = entries.find(item => item.action === target.value);
        practiceStatus.textContent = text('按键对应“' + entry.label + '”，但本次目标是“' + (expected?.label || '') + '”；未完成练习，也未执行操作。', 'That key maps to “' + entry.label + '”, not the selected “' + (expected?.label || '') + '” target. Practice was not completed; no action ran.');
        return;
      }
      practiceStatus.textContent = entry.label + (entry.enabled ? text('：仅练习，未执行。', ': practice only; no action executed.') : text('：当前已停用，未执行。', ': currently disabled; no action executed.'));
      if (entry.enabled && Object.hasOwn(defaults, entry.action)) { practiced.add(entry.action); showProgress(); }
    });
    label.appendChild(controls);
    root.append(heading, note, label, table, practice, status, progress, resetPractice, copyStatus, practiceStatus); renderRows();
    if (focusedControl) {
      const controlsByKey = { filter: search, target, scope, reset, copy, 'reset-practice': resetPractice, practice };
      const destination = controlsByKey[focusedControl];
      const restored = destination?.disabled ? search : destination;
      restored?.focus?.({ preventScroll: true });
      if (restored === search && filterSelection) {
        try { search.setSelectionRange?.(filterSelection.start, filterSelection.end, filterSelection.direction || 'none'); } catch {}
      }
    }
  }
  function mount(parent) { clear(); root?.remove(); if (!parent) return null; root = create('section'); root.className = 'panel-shortcuts-v2'; root.setAttribute('aria-label', text('快捷键学习工具', 'Shortcut learning tool')); parent.appendChild(root); update(); return root; }
  globalThis.SubHubPanelShortcutsV2 = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, catalog, matchPractice, mount, update, clear, syncPreferences: () => syncCatalog?.() });
})();
