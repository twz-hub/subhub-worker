/* Bulk mutations use the exact selection shown in the confirmation dialog. */
'use strict';

(() => {
  const controls = ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected', 'btnExportSelected'];
  const csvFields = ['name', 'type', 'server', 'port', 'country', 'status', 'latency_ms', 'fail_streak', 'node_group'];
  let busy = false, busyEpoch = null, busyGeneration = 0, batchProgressValue = null, batchProgress = null, batchProgressText = null;
  let undoStack = [], redoStack = [], undoButton = null, undoStatus = null, undoTimer = null, undoHistory = null, undoHistorySummary = null, undoHistoryList = null, redoHistoryList = null;
  const historyButtons = new Map();
  const undoWindow = 120000;
  const undoLimit = 10;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const groupValue = node => String(node.node_group ?? node.group ?? '').trim();
  const groupLabel = group => group ? '“' + group.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ') + '”' : text('未分组', 'Ungrouped');
  function focusBatch() {
    for (const button of [undoButton, document.getElementById('btnGroupSelected'), document.getElementById('cbAll')]) {
      if (button && !button.disabled) { button.focus?.(); return; }
    }
  }
  function clearUndo() {
    undoStack = [];
    redoStack = [];
    if (undoTimer !== null) clearTimeout(undoTimer);
    undoTimer = null;
    const focused = undoButton && document.activeElement === undoButton;
    if (undoButton) undoButton.disabled = true;
    if (undoStatus) undoStatus.textContent = '';
    renderUndoHistory();
    if (focused && isAdmin()) focusBatch();
  }
  function scheduleUndoExpiry() {
    if (undoTimer !== null) clearTimeout(undoTimer);
    undoTimer = null;
    const records = [...undoStack, ...redoStack];
    if (!records.length || typeof setTimeout !== 'function') return;
    undoTimer = setTimeout(() => {
      undoTimer = null;
      renderUndo();
    }, Math.max(1, Math.min(...records.map(record => record.expires)) - Date.now()));
  }
  function pruneHistory() {
    if (!undoStack.length && !redoStack.length) return false;
    const now = Date.now();
    undoStack = undoStack.filter(record => record.expires > now && record.epoch === authEpoch);
    redoStack = redoStack.filter(record => record.expires > now && record.epoch === authEpoch);
    if (!isAdmin() || (!undoStack.length && !redoStack.length)) clearUndo();
    else if (undoTimer === null) scheduleUndoExpiry();
    return undoStack.length > 0 || redoStack.length > 0;
  }
  function undoAvailable() {
    pruneHistory();
    return undoStack.length > 0;
  }
  function redoAvailable() {
    pruneHistory();
    return redoStack.length > 0;
  }
  function renderUndoHistory() {
    if (!undoHistory && document.createElement) {
      undoHistory = document.createElement('details');
      undoHistory.className = 'batch-undo-history';
      undoHistorySummary = document.createElement('summary');
      undoHistoryList = document.createElement('ol');
      undoHistoryList.className = 'batch-undo-history-list';
      redoHistoryList = document.createElement('ol');
      redoHistoryList.className = 'batch-redo-history-list';
      undoHistory.appendChild(undoHistorySummary);
      undoHistory.appendChild(undoHistoryList);
      undoHistory.appendChild(redoHistoryList);
      document.getElementById('nodeBatch')?.appendChild(undoHistory);
    }
    if (!undoHistory) return;
    const focused = document.activeElement;
    const focusedRecord = [...historyButtons.keys()].find(record => historyButtons.get(record) === focused);
    historyButtons.clear();
    undoHistorySummary.textContent = text(`分组历史：${undoStack.length} 项可撤销，${redoStack.length} 项可重做`, `Group history: ${undoStack.length} undo, ${redoStack.length} redo`);
    undoHistoryList.replaceChildren();
    redoHistoryList.replaceChildren();
    const renderRecord = (record, index, direction, list) => {
      const row = document.createElement('li');
      row.className = 'batch-undo-history-item';
      const details = document.createElement('span');
      const deadline = new Date(record.expires).toTimeString().slice(0, 8);
      details.textContent = direction === 'undo' ? text(
        `${record.ids.length} 个节点：${groupLabel(record.before)} → ${groupLabel(record.after)}；${deadline} 到期`,
        `${record.ids.length} nodes: ${groupLabel(record.before)} → ${groupLabel(record.after)}; expires ${deadline}`,
      ) : text(
        `${record.ids.length} 个节点：${groupLabel(record.after)} → ${groupLabel(record.before)}；${deadline} 到期`,
        `${record.ids.length} nodes: ${groupLabel(record.after)} → ${groupLabel(record.before)}; expires ${deadline}`,
      );
      const restore = document.createElement('button');
      restore.type = 'button'; restore.className = 'btn btn-ghost btn-sm batch-undo-history-restore';
      restore.textContent = direction === 'undo' ? text('撤销此项', 'Undo this change') : text('重做此项', 'Redo this change');
      restore.disabled = busy;
      restore.setAttribute('aria-label', direction === 'undo'
        ? text(`撤销第 ${undoStack.length - index} 项分组更改`, `Undo group change ${undoStack.length - index}`)
        : text(`重做第 ${redoStack.length - index} 项分组更改`, `Redo group change ${redoStack.length - index}`));
      restore.addEventListener('click', () => direction === 'undo' ? undoGroup(record) : redoGroup(record));
      row.appendChild(details); row.appendChild(restore);
      list.appendChild(row);
      historyButtons.set(record, restore);
    };
    [...undoStack].reverse().forEach((record, index) => renderRecord(record, index, 'undo', undoHistoryList));
    [...redoStack].reverse().forEach((record, index) => renderRecord(record, index, 'redo', redoHistoryList));
    undoHistory.hidden = undoStack.length + redoStack.length === 0;
    if (focusedRecord || (focused === undoHistorySummary && undoHistory.hidden)) {
      const target = historyButtons.get(focusedRecord);
      if (target && !target.disabled) target.focus?.({ preventScroll: true });
      else if (undoStack.length) undoHistorySummary.focus?.({ preventScroll: true });
      else if (isAdmin()) focusBatch();
    }
  }
  function renderUndo() {
    const toolbar = document.getElementById('nodeBatch');
    if (!undoButton && toolbar?.appendChild && document.createElement) {
      undoButton = document.createElement('button');
      undoButton.type = 'button'; undoButton.className = 'btn btn-ghost batch-undo';
      undoButton.setAttribute('aria-describedby', 'nodeBatchUndoStatus');
      undoButton.addEventListener('click', () => undoGroup());
      undoStatus = document.createElement('p'); undoStatus.id = 'nodeBatchUndoStatus';
      undoStatus.setAttribute('role', 'status');
      toolbar.appendChild(undoButton); toolbar.appendChild(undoStatus);
    }
    const latest = undoAvailable() && undoStack.at(-1);
    const redos = redoAvailable();
    if (undoButton) {
      undoButton.textContent = text('恢复上次分组', 'Restore previous group');
      undoButton.disabled = busy || !latest;
      const deadline = latest && new Date(latest.expires).toTimeString().slice(0, 8);
      undoStatus.textContent = latest
        ? text(`可撤销 ${undoStack.length} 项分组操作${redos ? `，另有 ${redoStack.length} 项可重做` : ''}。最近一次涉及 ${latest.ids.length} 个节点，本地时间 ${deadline} 到期。每项保留 2 分钟，核对数据可能缓存最多 5 分钟。`, `${undoStack.length} group changes can be undone${redos ? `; ${redoStack.length} can be redone` : ''}. Latest change: ${latest.ids.length} nodes, expires at ${deadline} local time. Each expires after 2 minutes. Verification data may be cached for up to 5 minutes.`)
        : redos ? text(`没有可撤销的分组操作；${redoStack.length} 项可重做。删除和测活不可撤销。`, `No group change can be undone; ${redoStack.length} can be redone. Deletions and probes cannot be undone.`)
          : text('没有可撤销或重做的分组操作。删除和测活不可撤销。', 'No group change can be undone or redone. Deletions and probes cannot be undone.');
    }
    renderUndoHistory();
  }
  function renderBatchProgress() {
    const toolbar = document.getElementById('nodeBatch');
    if (!toolbar?.appendChild || !document.createElement) return;
    if (!batchProgress) {
      batchProgress = document.createElement('progress');
      batchProgress.className = 'batch-progress';
      batchProgress.max = 100;
      batchProgress.setAttribute('aria-label', text('批量操作进度', 'Bulk operation progress'));
      batchProgressText = document.createElement('p');
      batchProgressText.className = 'batch-progress-text';
      batchProgressText.setAttribute('role', 'status');
      batchProgressText.setAttribute('aria-live', 'polite');
      toolbar.appendChild(batchProgress);
      toolbar.appendChild(batchProgressText);
    }
    const visible = busy && batchProgressValue !== null;
    batchProgress.hidden = !visible;
    batchProgressText.hidden = !visible;
    if (visible) {
      batchProgress.value = Math.max(0, Math.min(100, Number(batchProgressValue) || 0));
      batchProgressText.textContent = text(`批量操作进行中：${batchProgress.value}%`, `Bulk operation in progress: ${batchProgress.value}%`);
    }
  }
  async function transitionGroup(requestedRecord, direction) {
    if (busy) return false;
    const available = direction === 'undo' ? undoAvailable() : redoAvailable();
    let source = direction === 'undo' ? undoStack : redoStack;
    let destination = direction === 'undo' ? redoStack : undoStack;
    const record = requestedRecord || source.at(-1);
    if (!available || !source.includes(record)) {
      renderUndo();
      if (record && record.epoch === authEpoch && Date.now() >= record.expires) {
        toast(text('恢复期限已过，未提交恢复操作。', 'Restore window expired. No restore was submitted.'), 'warn');
      }
      return false;
    }
    const current = () => {
      if (!isAdmin() || record.epoch !== authEpoch) return false;
      if (Date.now() >= record.expires) {
        toast(text('恢复期限已过，未提交恢复操作。', 'Restore window expired. No restore was submitted.'), 'warn');
        return false;
      }
      return source.includes(record);
    };
    const focused = undoButton && document.activeElement === undoButton;
    const historyFocused = historyButtons.get(record) === document.activeElement;
    const generation = ++busyGeneration;
    busy = true; busyEpoch = record.epoch; batchProgressValue = null; update();
    source = direction === 'undo' ? undoStack : redoStack;
    destination = direction === 'undo' ? redoStack : undoStack;
    try {
      const expectedGroup = direction === 'undo' ? record.after : record.before;
      const targetGroup = direction === 'undo' ? record.before : record.after;
      const from = groupLabel(expectedGroup), to = groupLabel(targetGroup);
      const action = direction === 'undo' ? text('撤销', 'Undo') : text('重做', 'Redo');
      const yes = await confirmModal(text(`${action}分组更改`, `${action} group change`),
        text(`将 ${record.ids.length} 个节点从 ${from} 改为 ${to}。确认后会读取节点核对，但数据可能缓存最多5分钟，不保证最新。服务器没有条件写入，可能覆盖其他会话的修改。请避免并发编辑。`, `${action} ${record.ids.length} nodes from ${from} to ${to}. Confirmation rereads nodes, but data may be cached for up to 5 minutes and is not guaranteed current. The server has no conditional write, so changes from another session could be overwritten. Avoid concurrent edits.`),
        text('核对并继续', 'Verify and continue'));
      if (!yes || !current()) return false;
      const inventory = await api('/api/nodes');
      if (!current()) return false;
      const rows = inventory?.nodes;
      const indexed = new Map(), duplicateIds = new Set();
      for (const node of Array.isArray(rows) ? rows.slice(0, 5000) : []) {
        if (!node || typeof node.id !== 'string') continue;
        if (indexed.has(node.id)) duplicateIds.add(node.id);
        indexed.set(node.id, node);
      }
      const exact = Array.isArray(rows) && rows.length <= 5000 && record.ids.every(id => {
        const node = indexed.get(id), group = node?.node_group ?? node?.group;
        return !duplicateIds.has(id) && typeof group === 'string' && group.trim() === expectedGroup;
      });
      if (!exact) {
        clearUndo();
        toast(text('节点已变化或缺失，已取消恢复。请刷新核对后手动调整。', 'Nodes changed or are missing. Restore cancelled; refresh and adjust manually.'), 'warn');
        return false;
      }
      const result = await post('/api/nodes/batch-group', { ids: record.ids, group: targetGroup });
      if (!isAdmin() || record.epoch !== authEpoch) return false;
      const complete = result?.updated === record.ids.length;
      if (complete && source.includes(record)) {
        source.splice(source.indexOf(record), 1);
        destination.push(record);
        scheduleUndoExpiry();
      } else clearUndo();
      toast(complete ? text(direction === 'undo' ? '已撤销分组更改；请核对节点结果。' : '已重做分组更改；请核对节点结果。', direction === 'undo' ? 'Group change undone. Check the resulting nodes.' : 'Group change redone. Check the resulting nodes.')
        : text('操作结果不完整，无法安全继续撤销/重做。请刷新核对并手动调整。', 'The operation was incomplete. Further undo/redo is unsafe; refresh and adjust manually.'), complete ? 'ok' : 'warn');
      await Promise.allSettled([loadNodes(true), loadCountries(), refreshSummary(), refreshPreview()]);
      return complete;
    } catch {
      if (isAdmin() && record.epoch === authEpoch) {
        clearUndo();
        toast(text('恢复未确认完成；不会自动重试。请刷新核对后手动调整。', 'Restore completion is unconfirmed. No automatic retry. Refresh and adjust manually.'), 'warn');
      }
      return false;
    } finally {
      if (generation === busyGeneration) {
        busy = false; busyEpoch = null; update();
        if (focused && isAdmin() && record.epoch === authEpoch && (document.activeElement === document.body || document.activeElement === undoButton)) focusBatch();
        if (historyFocused && isAdmin() && record.epoch === authEpoch &&
            (document.activeElement === document.body || document.activeElement === undoHistorySummary)) {
          const target = historyButtons.get(record);
          if (target && undoHistory.open) target.focus?.({ preventScroll: true });
          else if (undoStack.length) undoHistorySummary.focus?.({ preventScroll: true });
          else focusBatch();
        }
      }
    }
  }
  const undoGroup = record => transitionGroup(record, 'undo');
  const redoGroup = record => transitionGroup(record, 'redo');
  const selectedIds = () => [...new Set(state.nodes.filter(node => state.selected.has(node.id)).map(node => node.id))].slice(0, 5000);
  const nodesFor = ids => {
    const wanted = new Set(ids);
    return state.nodes.filter(node => wanted.has(node.id));
  };
  function preview(ids, limit = 5) {
    const nodes = nodesFor(ids);
    const names = nodes.slice(0, limit).map(node => String(node.name || '未命名节点').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() || '未命名节点');
    const remainder = Math.max(0, nodes.length - names.length);
    const missing = Math.max(0, new Set(ids).size - nodes.length);
    return '操作范围：' + nodes.length + ' 个节点' + (names.length ? '（' + names.join('、') + (remainder ? ' 等另 ' + remainder + ' 个' : '') + '）' : '。') +
      (missing ? ' 另有 ' + missing + ' 个所选 ID 不在当前加载列表中，未计入预览。' : '');
  }

  function csvCell(value) {
    let text = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
    if (/^[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]*[=+\-@]/u.test(text)) text = '\'' + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function toCsv(ids = selectedIds()) {
    const rows = nodesFor(ids);
    return '\ufeff' + [csvFields, ...rows.map(node => csvFields.map(field => csvCell(field === 'node_group' ? node.node_group ?? node.group : node[field])))].map(row => row.join(',')).join('\r\n') + '\r\n';
  }

  function groupState(ids) {
    const groups = new Set(nodesFor(ids).map(node => String(node.node_group ?? node.group ?? '').trim()));
    return { value: groups.size === 1 ? [...groups][0] : '', mixed: groups.size > 1, count: groups.size };
  }

  function exportPreview(ids) {
    return preview(ids) + ' CSV 列：名称、协议、服务器、端口、地区、测活状态、TCP 延迟（毫秒）、连续失败数、自定义分组。仅导出当前选中节点，不含内部 ID、来源、连接密钥或 Clash 延迟。';
  }

  function downloadCsv(csv, count) {
    if (typeof Blob !== 'function' || !window.URL?.createObjectURL || !document.createElement) {
      toast('当前浏览器不支持文件下载；可使用订阅导出获取配置。', 'warn');
      return false;
    }
    const url = window.URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'subhub-nodes-' + new Date().toISOString().slice(0, 10) + '.csv';
    link.click();
    setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    toast('已导出 ' + count + ' 个节点清单（不含连接密钥；不是订阅配置）', 'ok', 5000);
    return true;
  }
  function update() {
    if (busy && busyEpoch !== authEpoch) {
      busyGeneration++;
      busy = false;
      busyEpoch = null;
      batchProgressValue = null;
    }
    renderUndo();
    renderBatchProgress();
    const count = selectedIds().length;
    for (const id of controls) {
      const button = document.getElementById(id);
      if (button) button.disabled = busy || !isAdmin() || !count;
    }
    const toolbar = document.getElementById('nodeBatch');
    if (toolbar) {
      toolbar.dataset.busy = String(busy);
      toolbar.setAttribute('aria-busy', String(busy));
    }
    for (const id of controls) {
      const button = document.getElementById(id);
      if (button) button.setAttribute('aria-busy', String(busy));
    }
  }

  function confirmAction(action, ids = selectedIds()) {
    const config = action === 'delete'
      ? { title: '删除所选节点', confirm: '永久删除', body: '删除后无法撤销。建议先创建备份；相关订阅源和密钥不会删除。' }
      : action === 'test'
        ? { title: '批量测活预览', confirm: '加入测活队列', body: '将为这些节点创建测活任务并消耗测活额度；任务可能分批执行。' }
        : action === 'export'
          ? { title: '导出所选节点清单', confirm: '导出 CSV 清单', body: '只在本地生成 CSV 清单，不请求服务器；不包含内部 ID、来源或连接密钥。' }
          : null;
    if (!config || !isAdmin() || !ids.length) return Promise.resolve(false);
    if (action === 'export') return confirmModal(config.title, exportPreview(ids), config.confirm);
    return confirmModal(config.title, preview(ids) + ' ' + config.body, config.confirm);
  }

  async function run(action) {
    if (busy || !isAdmin()) return;
    const ids = selectedIds();
    if (!ids.length) return;
    const epoch = authEpoch;
    const current = () => epoch === authEpoch && isAdmin();
    const generation = ++busyGeneration;
    busy = true; busyEpoch = epoch;
    batchProgressValue = 5;
    update();
    try {
      let path, payload, message, previousGroup = null;
      if (action === 'export') {
        const csv = toCsv(ids);
        const count = nodesFor(ids).length;
        const yes = await confirmAction('export', ids);
        if (!yes || !current()) return;
        downloadCsv(csv, count);
        batchProgressValue = 100; update();
        return;
      }
      if (action === 'group') {
        const group = groupState(ids);
        if (!group.mixed && group.value.length <= 40) previousGroup = group.value;
        const body = preview(ids) + (group.mixed
          ? ' 当前选中节点分布在 ' + group.count + ' 个自定义分组中；提交后会统一覆盖，可留空清除自定义分组。'
          : ' 留空可清除自定义分组，恢复按订阅来源或导入批次分组。');
        const input = await promptModal('批量设置分组', body, '分组名称（最多 40 个字符）', group.value);
        if (input === null || !current()) return;
        if (nodesFor(ids).length !== ids.length || nodesFor(ids).some(node => groupValue(node) !== previousGroup)) previousGroup = null;
        if (input.trim().length > 40) { toast('分组名称不能超过 40 个字符', 'warn'); return; }
        path = '/api/nodes/batch-group';
        payload = { ids, group: input.trim() };
        message = input.trim() ? '已更新分组：' : '已清除自定义分组：';
      } else {
        const disabled = action === 'disable';
        const selected = nodesFor(ids);
        const inactive = selected.filter(node => node.disabled).length;
        const reset = selected.filter(node => Number(node.fail_streak) > 0).length;
        const impact = ` 当前启用 ${selected.length - inactive} 个、禁用 ${inactive} 个。` +
          (!disabled && reset ? `其中 ${reset} 个节点的连续失效次数将归零。` : '');
        const yes = await confirmModal(disabled ? '批量禁用节点' : '批量启用节点',
          preview(ids) + impact + ' 将' + (disabled ? '禁用' : '启用') + '这些节点。' +
            (disabled ? '禁用后将从订阅中排除，仍会保留节点数据；可通过批量启用恢复。' : '启用后恢复进入订阅，并清零连续失效次数；可再次批量禁用。'),
          disabled ? '禁用' : '启用');
        if (!yes || !current()) return;
        path = '/api/nodes/batch-disable';
        payload = { ids, disabled };
        message = disabled ? '已禁用 ' : '已启用 ';
      }
      if (action !== 'group') clearUndo();
      batchProgressValue = 35; update();
      const result = await post(path, payload);
      if (!current()) return;
      batchProgressValue = 75; update();
      const updated = Number.isSafeInteger(result?.updated) && result.updated >= 0 && result.updated <= ids.length ? result.updated : null;
      if (updated === null) throw new Error('操作结果格式无效，请刷新节点确认状态');
      if (action === 'group' && previousGroup !== null && previousGroup !== payload.group && updated === ids.length) {
        redoStack = [];
        undoStack.push({ ids: ids.slice(), before: previousGroup, after: payload.group, epoch, expires: Date.now() + undoWindow });
        if (undoStack.length > undoLimit) undoStack.shift();
        scheduleUndoExpiry();
      } else if (action === 'group') clearUndo();
      toast(updated === ids.length ? message + updated + ' 个节点' : '仅更新 ' + updated + ' / ' + ids.length + ' 个节点；部分节点可能已删除或不再可用，请刷新核对', updated === ids.length ? 'ok' : 'warn');
      await Promise.allSettled([loadNodes(true), loadCountries(), refreshSummary(), refreshPreview()]);
      if (!current()) return;
      batchProgressValue = 100; update();
    } catch (error) {
      if (current()) {
        if (action === 'group') clearUndo();
        toast(error.message, 'err');
      }
    } finally {
      if (generation === busyGeneration) {
        busy = false;
        busyEpoch = null;
        batchProgressValue = null;
        update();
      }
    }
  }

  for (const [id, action] of [['btnGroupSelected', 'group'], ['btnEnableSelected', 'enable'], ['btnDisableSelected', 'disable'], ['btnExportSelected', 'export']]) {
    const button = document.getElementById(id);
    if (button) button.addEventListener('click', () => run(action));
  }
  const toggleSelected = disabled => run(disabled ? 'disable' : 'enable');
  window.SubHubNodeBatch = Object.freeze({ update, selectedIds, preview, confirmAction, toggleSelected, toCsv, downloadCsv, groupState, exportPreview, clearUndo, undoGroup, redoGroup, undoAvailable, redoAvailable, csvFields: [...csvFields] });
  update();
})();
