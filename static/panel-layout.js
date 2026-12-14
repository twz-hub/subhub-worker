'use strict';

(() => {
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const ids = ['panelRegionsMount', 'panelWeeklyReportMount', 'panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'];
  const labels = ['地区分布', '健康周报', '健康日历', '健康分析', '健康趋势', '运维观察', '同步时间线', 'PNG 导出'];
  const englishLabels = ['Regions', 'Health weekly report', 'Health calendar', 'Health analytics', 'Health trends', 'Operations observations', 'Sync timeline', 'PNG export'];
  const presets = Object.freeze({
    overview: ids.slice(),
    health: ['panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelWeeklyReportMount', 'panelRegionsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'],
    operations: ['panelObservationsMount', 'panelSyncTimelineMount', 'panelWeeklyReportMount', 'healthTrendsMount', 'panelHealthCalendarMount', 'panelRegionsMount', 'healthAnalyticsMount', 'panelChartPngMount'],
  });
  const presetNames = { overview: ['总览', 'Overview'], health: ['健康分析', 'Health'], operations: ['运维', 'Operations'], custom: ['自定义', 'Custom'] };
  const moduleLabel = id => text(labels[ids.indexOf(id)], englishLabels[ids.indexOf(id)]);
  const storageKey = 'subhub_panel_layout_v1';
  const historyLimit = 10;
  let dependencies = {}, root = null, status = null, owner = null, generation = 0, enabled = false, order = ids.slice(), activePreset = 'overview', persisted = true, history = [];
  const authorized = () => dependencies.authorized?.() === true;
  const current = () => authorized() && owner === dependencies.epoch?.();
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = value; return element; };
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![1, 2].includes(value.version) || !Object.hasOwn(value, 'order') || !Array.isArray(value.order) || value.order.length !== ids.length || new Set(value.order).size !== ids.length || !value.order.every(id => ids.includes(id))) return null;
    if (value.version === 1 && Object.keys(value).length === 2) return { version: 2, preset: 'custom', order: value.order.slice() };
    if (value.version !== 2 || Object.keys(value).length !== 3 || !['overview', 'health', 'operations', 'custom'].includes(value.preset)) return null;
    const order = value.order.slice();
    if (value.preset !== 'custom' && order.some((id, index) => id !== presets[value.preset][index])) return null;
    return { version: 2, preset: value.preset, order };
  }
  function arrange() {
    if (!current()) return false;
    const dashboard = document.getElementById('page-dashboard');
    const nodes = ids.map(id => document.getElementById(id));
    if (!dashboard || nodes.some(node => !node || node.parentNode !== dashboard)) return false;
    const positions = Array.from(dashboard.children).filter(node => ids.includes(node.id));
    const markers = positions.map(node => {
      const marker = document.createComment('panel-layout-slot'); dashboard.insertBefore(marker, node); return marker;
    });
    for (const [index, id] of order.entries()) dashboard.insertBefore(nodes[ids.indexOf(id)], markers[index]);
    for (const marker of markers) marker.remove();
    return true;
  }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify({ version: 2, preset: activePreset, order })); persisted = true; }
    catch { persisted = false; }
  }
  function move(id, target, focusTarget = id) {
    if (!current() || !enabled || !ids.includes(id) || !Number.isInteger(target) || target < 0 || target >= ids.length) return false;
    const previous = order.slice(), index = order.indexOf(id);
    if (index === target) return false;
    const previousPreset = activePreset;
    order.splice(index, 1); order.splice(target, 0, id);
    if (!arrange()) { order = previous; return false; }
    activePreset = 'custom';
    remember(previous, previousPreset);
    save(); render(focusTarget, id); return true;
  }
  function applyPreset(name) {
    if (!current() || !enabled || !Object.hasOwn(presets, name)) return false;
    if (activePreset === name) return false;
    const previousOrder = order, previousPreset = activePreset;
    order = presets[name].slice(); activePreset = name;
    if (!arrange()) { order = previousOrder; activePreset = previousPreset; return false; }
    remember(previousOrder, previousPreset);
    save(); render('preset:' + name); return true;
  }
  function remember(value, preset) { history.push({ order: value.slice(), preset }); if (history.length > historyLimit) history.shift(); }
  function undo() {
    if (!current() || !enabled || !history.length) return false;
    const latestOrder = order, latestPreset = activePreset;
    const snapshot = history.at(-1);
    order = snapshot.order.slice(); activePreset = snapshot.preset;
    if (!arrange()) { order = latestOrder; activePreset = latestPreset; return false; }
    history.pop(); save(); render('undo'); return true;
  }
  function focusedControl() {
    const active = document.activeElement;
    if (!active || !root?.contains?.(active)) return null;
    if (active.tagName === 'INPUT') return 'toggle';
    const list = root.querySelector?.('.panel-layout-list');
    const item = Array.from(list?.children || []).find(candidate => candidate.contains?.(active));
    if (item) {
      const id = order[Array.from(list.children).indexOf(item)];
      if (active === item) return 'keyboard:' + id;
      const buttonIndex = Array.from(item.querySelectorAll?.('button') || []).indexOf(active);
      if (buttonIndex >= 0) return 'button:' + id + ':' + (buttonIndex === 0 ? 'up' : 'down');
    }
    const presetGroup = root.querySelector?.('.panel-layout-presets');
    const presetButton = Array.from(presetGroup?.children || []).find(candidate => candidate === active);
    if (presetButton) return 'preset:' + ['overview', 'health', 'operations'][Array.from(presetGroup.children).indexOf(presetButton)];
    if (active === root.children[root.children.length - 3]) return 'passive:reset';
    if (active === root.children[root.children.length - 2]) return 'passive:undo';
    return null;
  }
  function render(focusId, movedId) {
    if (!root || !current()) return;
    if (focusId === undefined) focusId = focusedControl();
    const renderVersion = ++generation;
    for (const child of [...root.children]) if (child !== status) child.remove();
    const addControl = control => root.insertBefore(control, status);
    addControl(create('h3', text('总览布局', 'Overview layout')));
    addControl(create('p', text('只调整下列总览工具顺序；本浏览器保存，不修改云端。勾选后可拖动项目、使用上移下移按钮，或聚焦项目按 Alt+↑/↓ 调整；Home/End 聚焦首尾项目。', 'Reorder these overview tools locally in this browser. Enable editing to drag items, use the move buttons, or press Alt+Up/Down on an item to reorder. Home/End focus the first or last item.')));
    const label = create('label', text('启用布局编辑 ', 'Enable layout editing ')), checkbox = create('input'); checkbox.type = 'checkbox'; checkbox.checked = enabled;
    const valid = () => current() && renderVersion === generation;
    checkbox.addEventListener('change', () => { if (!valid()) return; enabled = checkbox.checked; if (!enabled) history = []; render('toggle'); });
    label.appendChild(checkbox); addControl(label);
    const list = create('ol'); list.className = 'panel-layout-list';
    list.setAttribute('aria-label', text('总览工具排序列表', 'Overview tools reorder list'));
    let focus = null, dragged = null;
    for (const [index, id] of order.entries()) {
      const item = create('li'); item.draggable = enabled; item.tabIndex = enabled ? 0 : -1;
      item.setAttribute('aria-keyshortcuts', enabled ? 'Home End Alt+ArrowUp Alt+ArrowDown' : '');
      item.appendChild(create('span', moduleLabel(id)));
      item.addEventListener('keydown', event => {
        if (!valid() || !enabled || event.target !== item || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['Home', 'End'].includes(event.key)) {
          const destination = event.key === 'Home' ? 0 : list.children.length - 1;
          const target = list.children[destination];
          if (target && target !== item) { event.preventDefault(); target.focus?.(); }
          return;
        }
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const destination = index + (event.key === 'ArrowUp' ? -1 : 1);
        if (destination < 0 || destination >= order.length) return;
        event.preventDefault();
        move(id, destination, 'keyboard:' + id);
      });
      item.addEventListener('dragstart', event => { if (!valid() || !enabled) { event.preventDefault(); return; } dragged = id; event.dataTransfer?.setData('text/plain', id); });
      item.addEventListener('dragover', event => { if (valid() && enabled && dragged) event.preventDefault(); });
      item.addEventListener('drop', event => { if (!valid() || !enabled || !dragged) return; event.preventDefault(); const source = dragged; dragged = null; move(source, index); });
      item.addEventListener('dragend', () => { if (valid()) dragged = null; });
      for (const [caption, delta] of [[text('上移', 'Move up'), -1], [text('下移', 'Move down'), 1]]) {
        const button = create('button', caption); button.type = 'button'; button.className = 'btn btn-ghost'; button.disabled = !enabled || index + delta < 0 || index + delta >= ids.length;
        button.setAttribute('aria-label', caption + text('', ': ') + moduleLabel(id));
        button.addEventListener('click', () => { if (valid()) move(id, index + delta, 'button:' + id + ':' + (delta < 0 ? 'up' : 'down')); });
        if (focusId === 'button:' + id + ':' + (delta < 0 ? 'up' : 'down')) focus = button.disabled ? item : button;
        item.appendChild(button); if (id === focusId && !button.disabled && !focus) focus = button;
      }
      if (focusId === 'keyboard:' + id) focus = item;
      if (focusId === 'item:' + id) focus = item;
      list.appendChild(item);
    }
    addControl(list);
    const presetGroup = create('div'); presetGroup.className = 'panel-layout-presets';
    presetGroup.setAttribute('role', 'group'); presetGroup.setAttribute('aria-label', text('布局预设', 'Layout presets'));
    let presetFocus = null;
    for (const name of ['overview', 'health', 'operations']) {
      const button = create('button', text(...presetNames[name])); button.type = 'button'; button.className = 'btn btn-ghost';
      button.disabled = !enabled; button.setAttribute('aria-pressed', String(activePreset === name));
      button.addEventListener('click', () => { if (valid()) applyPreset(name); });
      presetGroup.appendChild(button);
      if (focusId === 'preset:' + name || (focusId === 'undo' && activePreset === name)) presetFocus = button;
    }
    const custom = create('span', text(...presetNames[activePreset])); custom.className = 'panel-layout-current-preset';
    custom.setAttribute('aria-live', 'polite'); presetGroup.appendChild(custom); addControl(presetGroup);
    const reset = create('button', text('恢复默认顺序', 'Restore default order')); reset.type = 'button'; reset.className = 'btn btn-ghost'; reset.disabled = !enabled || activePreset === 'overview';
    reset.addEventListener('click', () => { if (!valid() || !enabled || activePreset === 'overview') return; const previous = order, previousPreset = activePreset; order = ids.slice(); activePreset = 'overview'; if (arrange()) { remember(previous, previousPreset); save(); render('reset'); } else { order = previous; activePreset = previousPreset; } }); addControl(reset);
    const undoButton = create('button', text(`撤销布局调整 (${history.length})`, `Undo layout change (${history.length})`)); undoButton.type = 'button'; undoButton.className = 'btn btn-ghost'; undoButton.disabled = !enabled || !history.length;
    undoButton.addEventListener('click', () => { if (valid()) undo(); }); addControl(undoButton);
    const position = order.indexOf(movedId) + 1;
    const operation = movedId ? text(`布局顺序已更新。${moduleLabel(movedId)}已移至第 ${position} 位。当前顺序：`, `Layout order updated. ${moduleLabel(movedId)} moved to position ${position}. Current order:`)
      : focusId === 'undo' ? text('已撤销布局调整。当前顺序：', 'Layout change undone. Current order: ')
      : focusId === 'reset' ? text('已恢复默认顺序。', 'Default order restored. ')
        : typeof focusId === 'string' && focusId.startsWith('preset:') ? text('已应用布局预设。', 'Layout preset applied. ') : '';
    const orderSummary = operation ? order.map(moduleLabel).join(text('、', ', ')) : '';
    const storageNote = persisted ? text('顺序只保存在此浏览器；拖动不触发请求。', 'Order is saved only in this browser; dragging sends no requests.') : text('浏览器无法保存布局，本页仍可调整；刷新后可能丢失。', 'Browser storage is unavailable. Layout changes work on this page but may be lost after refresh.');
    const message = [operation, orderSummary, storageNote].filter(Boolean).join(' ');
    if (status.textContent !== message) status.textContent = message;
    if (focusId === 'toggle') focus = checkbox;
    if (focusId === 'reset' || focusId === 'undo') {
      if (!undoButton.disabled) focus = undoButton;
      else if (!reset.disabled) focus = reset;
    }
    if (focusId === 'passive:reset') focus = reset;
    if (focusId === 'passive:undo') focus = undoButton;
    (focus || presetFocus)?.focus?.();
  }
  function clear() { generation++; enabled = false; history = []; owner = null; root?.remove(); root = null; status = null; }
  function mount(parent) {
    if (root && root.parentNode === parent && current()) { render(); return root; }
    clear(); if (!parent || !authorized()) return null; owner = dependencies.epoch?.(); order = ids.slice(); persisted = true;
    activePreset = 'overview';
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored && stored.length <= 2048) {
        const value = normalize(JSON.parse(stored));
        if (value) { order = value.order; activePreset = value.preset; }
      }
    } catch { persisted = false; }
    arrange(); root = create('section'); root.className = 'panel-layout';
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true'); root.appendChild(status);
    render(); parent.appendChild(root); return root;
  }
  globalThis.SubHubPanelLayout = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, clear, normalize, move, applyPreset,
    presets: Object.freeze(Object.keys(presets)) });
})();
