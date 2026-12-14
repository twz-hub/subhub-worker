'use strict';

(() => {
  const root = globalThis;
  const safeText = value => String(value == null ? '' : value).trim();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const listeners = new Set();
  const state = {
    selected: new Set(),
    busy: false,
    progress: 0,
    undo: [],
    redo: [],
    recent: [],
    filters: { status: '', group: '', query: '' },
  };
  const emit = () => listeners.forEach(listener => { try { listener(snapshot()); } catch {} });
  const snapshot = () => ({
    selected: [...state.selected], busy: state.busy, progress: state.progress,
    filters: { ...state.filters }, undo: state.undo.length, redo: state.redo.length,
    recent: [...state.recent],
  });
  const loadRecent = storage => {
    try {
      const parsed = JSON.parse(storage?.getItem('subhub_panel_recent_actions') || '[]');
      state.recent = Array.isArray(parsed) ? parsed.filter(item => item && typeof item.id === 'string').slice(0, 12) : [];
    } catch { state.recent = []; }
  };
  const saveRecent = storage => { try { storage?.setItem('subhub_panel_recent_actions', JSON.stringify(state.recent.slice(0, 12))); } catch {} };
  const remember = (action, storage = root.localStorage) => {
    const id = safeText(action?.id || action); if (!id) return;
    state.recent = [{ id, label: safeText(action?.label || id), at: Date.now() }, ...state.recent.filter(item => item.id !== id)].slice(0, 12);
    saveRecent(storage); emit();
  };
  const select = ids => { state.selected = new Set((ids || []).map(String).filter(Boolean)); emit(); return [...state.selected]; };
  const toggle = id => { const value = String(id); if (state.selected.has(value)) state.selected.delete(value); else state.selected.add(value); emit(); return state.selected.has(value); };
  const clear = () => { state.selected.clear(); emit(); };
  const setFilter = (key, value) => { if (!(key in state.filters)) return; state.filters[key] = safeText(value); emit(); };
  const filterNodes = nodes => (Array.isArray(nodes) ? nodes : []).filter(node => {
    const query = state.filters.query.toLowerCase();
    const text = [node?.name, node?.host, node?.group, node?.protocol].map(safeText).join(' ').toLowerCase();
    return (!query || text.includes(query)) && (!state.filters.status || safeText(node?.status) === state.filters.status) && (!state.filters.group || safeText(node?.group) === state.filters.group);
  });
  const pushUndo = entry => { if (!entry || typeof entry.undo !== 'function' || typeof entry.redo !== 'function') return; state.undo.push(entry); state.redo = []; emit(); };
  const undo = async () => { const entry = state.undo.pop(); if (!entry) return false; await entry.undo(); state.redo.push(entry); emit(); return true; };
  const redo = async () => { const entry = state.redo.pop(); if (!entry) return false; await entry.redo(); state.undo.push(entry); emit(); return true; };
  const runBatch = async (items, operation, options = {}) => {
    const list = Array.isArray(items) ? items : [];
    if (state.busy || typeof operation !== 'function') return { done: 0, failed: list.length, cancelled: true };
    state.busy = true; state.progress = 0; emit();
    let done = 0, failed = 0;
    const results = [];
    try {
      for (const item of list) {
        if (options.signal?.aborted) break;
        try { results.push(await operation(item)); done++; } catch (error) { failed++; results.push({ error }); }
        state.progress = list.length ? Math.round((done + failed) * 100 / list.length) : 100; emit();
      }
      return { done, failed, results, cancelled: Boolean(options.signal?.aborted) };
    } finally { state.busy = false; state.progress = 100; emit(); }
  };
  const exportSelection = (nodes, fields = ['name', 'host', 'status', 'group']) => {
    const rows = filterNodes(nodes).filter(node => state.selected.has(String(node?.id)));
    const quote = value => '"' + safeText(value).replaceAll('"', '""') + '"';
    return [fields.map(quote).join(','), ...rows.map(node => fields.map(field => quote(node?.[field])).join(','))].join('\n');
  };
  const renderProgress = parent => {
    if (!parent || typeof document === 'undefined') return null;
    const bar = document.createElement('div'); bar.className = 'panel-batch-progress'; bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite');
    const label = document.createElement('span'); const meter = document.createElement('progress'); meter.max = 100; meter.value = state.progress; label.textContent = `${state.progress}%`;
    bar.append(meter, label); parent.appendChild(bar); const off = subscribe(view => { meter.value = view.progress; label.textContent = `${view.progress}%`; bar.hidden = !view.busy && view.progress >= 100; }); return { bar, destroy: () => { off(); bar.remove(); } };
  };
  const subscribe = listener => { if (typeof listener !== 'function') return () => {}; listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); };
  const init = (options = {}) => { loadRecent(options.storage || root.localStorage); return snapshot(); };
  root.SubHubPanelUXEnhancements = { init, snapshot, subscribe, remember, select, toggle, clear, setFilter, filterNodes, pushUndo, undo, redo, runBatch, exportSelection, renderProgress };

  const groupSelected = (nodes, group) => {
    const ids = new Set(state.selected); return (Array.isArray(nodes) ? nodes : []).filter(node => ids.has(String(node?.id))).map(node => ({ ...node, group }));
  };
  const summarize = nodes => {
    const list = Array.isArray(nodes) ? nodes : [];
    const summary = { total: list.length, selected: 0, up: 0, down: 0, unknown: 0, groups: {} };
    for (const node of list) {
      if (state.selected.has(String(node?.id))) summary.selected++;
      const status = safeText(node?.status); if (status === 'up') summary.up++; else if (status === 'down') summary.down++; else summary.unknown++;
      const group = safeText(node?.group) || '未分组'; summary.groups[group] = (summary.groups[group] || 0) + 1;
    }
    return summary;
  };
  const createBatchDialog = (parent, options = {}) => {
    if (!parent || typeof document === 'undefined') return null;
    const dialog = document.createElement('section'); dialog.className = 'panel-batch-dialog'; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    const title = document.createElement('h2'); title.textContent = options.title || '批量操作预览';
    const detail = document.createElement('p'); detail.className = 'panel-batch-dialog-detail';
    const actions = document.createElement('div'); actions.className = 'panel-batch-dialog-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn btn-ghost'; cancel.textContent = '取消';
    const confirm = document.createElement('button'); confirm.type = 'button'; confirm.className = 'btn btn-primary'; confirm.textContent = options.confirmLabel || '确认';
    actions.append(cancel, confirm); dialog.append(title, detail, actions); parent.appendChild(dialog);
    const close = () => { dialog.remove(); options.onClose?.(); };
    cancel.addEventListener('click', close); confirm.addEventListener('click', async () => { confirm.disabled = true; try { await options.onConfirm?.(); } finally { close(); } });
    dialog.update = value => { detail.textContent = safeText(value); }; dialog.close = close; confirm.focus(); return dialog;
  };
  const keyboard = (event, commands = {}) => {
    if (!event || event.defaultPrevented || event.isComposing) return false;
    const key = String(event.key || '').toLowerCase();
    if ((event.ctrlKey || event.metaKey) && key === 'z') { event.preventDefault(); void (event.shiftKey ? redo() : undo()); return true; }
    if ((event.ctrlKey || event.metaKey) && key === 'y') { event.preventDefault(); void redo(); return true; }
    if (key === 'escape' && state.busy) { commands.cancel?.(); return true; }
    if (key === ' ' && event.target?.matches?.('[data-node-select]')) { event.preventDefault(); toggle(event.target.dataset.nodeSelect); return true; }
    return false;
  };
  const attachList = (list, options = {}) => {
    if (!list?.addEventListener) return () => {};
    const onClick = event => { const button = event.target?.closest?.('[data-node-select]'); if (button) toggle(button.dataset.nodeSelect); const action = event.target?.closest?.('[data-batch-action]'); if (action) options.onAction?.(action.dataset.batchAction, [...state.selected]); };
    const onKey = event => keyboard(event, options); list.addEventListener('click', onClick); list.addEventListener('keydown', onKey); return () => { list.removeEventListener('click', onClick); list.removeEventListener('keydown', onKey); };
  };
  const statusLabel = status => ({ up: '在线', down: '离线', pending: '处理中' }[status] || '未知');
  const formatProgress = value => `${clamp(Number(value) || 0, 0, 100)}%`;
  const reset = () => { state.selected.clear(); state.undo = []; state.redo = []; state.busy = false; state.progress = 0; state.filters = { status: '', group: '', query: '' }; emit(); };
  const describeSelection = nodes => {
    const summary = summarize(nodes);
    return `${summary.selected}/${summary.total} selected · ${summary.up} online · ${summary.down} offline`;
  };
  const actionPreview = (action, nodes) => ({
    action: safeText(action), count: (Array.isArray(nodes) ? nodes : []).filter(node => state.selected.has(String(node?.id))).length,
    ids: [...state.selected], message: describeSelection(nodes), reversible: ['start', 'stop', 'group', 'export'].includes(safeText(action)),
  });
  const announce = (message, target = root.document) => {
    const node = target?.querySelector?.('[data-panel-live]'); if (node) { node.textContent = safeText(message); return true; } return false;
  };
  const installLiveRegion = target => {
    if (!target || typeof document === 'undefined') return null;
    let node = target.querySelector?.('[data-panel-live]');
    if (!node) { node = document.createElement('span'); node.dataset.panelLive = 'true'; node.className = 'sr-only'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); target.appendChild(node); }
    return node;
  };
  const serialize = () => JSON.stringify({ selected: [...state.selected], filters: state.filters, recent: state.recent });
  const restore = payload => {
    try { const data = typeof payload === 'string' ? JSON.parse(payload) : payload; select(data?.selected || []); for (const key of Object.keys(state.filters)) setFilter(key, data?.filters?.[key] || ''); return true; } catch { return false; }
  };
  Object.assign(root.SubHubPanelUXEnhancements, { describeSelection, actionPreview, announce, installLiveRegion, serialize, restore });
  const selectionIds = nodes => (Array.isArray(nodes) ? nodes : []).filter(node => state.selected.has(String(node?.id))).map(node => String(node.id));
  const canRun = action => !state.busy && ['start', 'stop', 'group', 'export'].includes(safeText(action));
  const nextSelection = (nodes, offset) => { const ids = (Array.isArray(nodes) ? nodes : []).map(node => String(node?.id)); const current = ids.findIndex(id => state.selected.has(id)); return ids[(current + offset + ids.length) % ids.length] || null; };
  const progressText = () => state.busy ? `处理中 ${formatProgress(state.progress)}` : (state.progress >= 100 ? '已完成' : '未开始');
  const clearHistory = () => { state.undo = []; state.redo = []; emit(); };
  Object.assign(root.SubHubPanelUXEnhancements, { selectionIds, canRun, nextSelection, progressText, clearHistory });

  const describeAction = (action, count) => {
    const labels = { start: '启动节点', stop: '停止节点', group: '调整分组', export: '导出节点' };
    return `${labels[safeText(action)] || '批量操作'}（${Math.max(0, Number(count) || 0)} 项）`;
  };
  const selectRange = (nodes, first, last) => {
    const list = (Array.isArray(nodes) ? nodes : []).map(node => String(node?.id));
    const a = list.indexOf(String(first)), b = list.indexOf(String(last));
    if (a < 0 || b < 0) return [];
    const [from, to] = a <= b ? [a, b] : [b, a];
    select(list.slice(from, to + 1)); return list.slice(from, to + 1);
  };
  Object.assign(root.SubHubPanelUXEnhancements, { describeAction, selectRange, summarize, groupSelected, statusLabel, formatProgress, reset });

  const keyHint = action => ({ start: 'S', stop: 'X', group: 'G', export: 'E' }[safeText(action)] || 'Enter');
  const groupedSelection = nodes => {
    const groups = new Map();
    selectionIds(nodes).forEach(id => { const node = (Array.isArray(nodes) ? nodes : []).find(item => String(item?.id) === id); const group = safeText(node?.group) || '未分组'; groups.set(group, (groups.get(group) || 0) + 1); });
    return Object.fromEntries(groups);
  };
  const previewLines = (action, nodes) => {
    const count = selectionIds(nodes).length;
    return [describeAction(action, count), `快捷键：${keyHint(action)}`, `分组统计：${JSON.stringify(groupedSelection(nodes))}`];
  };
  const isSelectionReady = nodes => selectionIds(nodes).length > 0 && !state.busy;
  const markComplete = () => { state.progress = 100; state.busy = false; emit(); };
  Object.assign(root.SubHubPanelUXEnhancements, { keyHint, groupedSelection, previewLines, isSelectionReady, markComplete });

})();
