'use strict';

(() => {
  const maxName = 256;
  const renameLimit = 50;
  const historyLimit = 10;
  const reportLimit = 20;
  const dayMs = 86400000;
  const recoveryOptions = ['15', '30', '60', '120', '300'];
  const recoveryPresets = [
    ['15', '快速 · 15 秒', 'Quick · 15 seconds'],
    ['60', '均衡 · 1 分钟', 'Standard · 1 minute'],
    ['300', '从容 · 5 分钟', 'Extended · 5 minutes'],
  ];
  const reminderOptions = ['0', '5', '10', '30', '60'];
  const defaultRetention = Object.freeze({ batches: historyLimit, reports: reportLimit, days: 30 });
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const printable = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ');
  let dependencies = {}, root = null, session = null;

  function selectedNodes() {
    const selected = new Set(dependencies.getSelected?.());
    const rows = [];
    for (const node of dependencies.getNodes?.() || []) {
      if (node && selected.delete(node.id)) rows.push(node);
      if (rows.length === 5000 || !selected.size) break;
    }
    return rows;
  }

  function previewRename(rule, nodes = selectedNodes()) {
    const prefix = printable(rule.prefix), suffix = printable(rule.suffix);
    const find = printable(rule.find), replace = printable(rule.replace);
    return nodes.map(node => {
      const before = printable(node.name).trim();
      const middle = find ? before.split(find).join(replace) : before;
      const after = (prefix + middle + suffix).trim();
      const changed = before !== after;
      const unsafe = changed && (!before || before !== node.name || before.length > maxName || !node.id);
      return { id: node.id, before, after, changed, unsafe, invalid: changed && (!after || after.length > maxName) };
    });
  }

  function current(view) {
    return view && view === session && dependencies.authorized?.() === true &&
      view.epoch === dependencies.epoch?.() && view.owner === dependencies.getUser?.();
  }

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function historyKey(user) {
    return `subhub.node-batch-undo.v1.${encodeURIComponent(String(user || ''))}`;
  }

  function validHistory(value, user) {
    if (!value || value.version !== 1 || value.user !== user || !Array.isArray(value.stack) || value.stack.length > historyLimit ||
        !Array.isArray(value.report) || value.report.length > reportLimit || !Number.isSafeInteger(value.savedAt) ||
        value.savedAt > Date.now() || !Number.isSafeInteger(value.sequence) || value.sequence < 0) return false;
    let previous = 0;
    for (const record of value.stack) {
      if (!record || !Number.isSafeInteger(record.batch) || record.batch <= previous || record.batch > value.sequence ||
          !Number.isSafeInteger(record.time) || record.time > value.savedAt || !Array.isArray(record.rows) ||
          !record.rows.length || record.rows.length > renameLimit) return false;
      previous = record.batch;
      const ids = new Set();
      for (const row of record.rows) {
        if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 128 || ids.has(row.id) ||
            ![row.before, row.after].every(name => typeof name === 'string' && name && name.length <= maxName &&
              printable(name).trim() === name) || row.before === row.after) return false;
        ids.add(row.id);
      }
    }
    return value.report.every(item => item && typeof item.time === 'string' && Date.parse(item.time) <= value.savedAt &&
      new Date(item.time).toISOString() === item.time && Object.keys(item).length === 6 &&
      ['rename', 'undo'].includes(item.operation) && Number.isSafeInteger(item.batch) && item.batch > 0 && item.batch <= value.sequence &&
      ['succeeded', 'failed', 'unsubmitted'].every(key => Number.isSafeInteger(item[key]) && item[key] >= 0) &&
      item.succeeded + item.failed + item.unsubmitted <= renameLimit);
  }

  function readRetention(value) {
    if (!value || !Object.entries(defaultRetention).every(([key, maximum]) =>
      Number.isSafeInteger(value[key]) && value[key] >= 1 && value[key] <= maximum)) return null;
    return Object.fromEntries(Object.keys(defaultRetention).map(key => [key, value[key]]));
  }

  function retainedHistory(view, retention = view.retention, cutoff = Date.now() - retention.days * dayMs) {
    return { stack: view.stack.filter(record => record.time > cutoff).slice(-retention.batches),
      report: view.report.filter(item => Date.parse(item.time) > cutoff).slice(-retention.reports) };
  }

  function pruneHistory(view) {
    const count = view.stack.length + view.report.length;
    Object.assign(view, retainedHistory(view));
    if (count === view.stack.length + view.report.length) return false;
    forgetRecovery(view);
    persistHistory(view);
    view.status.textContent = text('已清理过期的改名记录。', 'Expired rename entries removed.');
    return true;
  }

  function loadHistory(view) {
    try {
      const storage = globalThis.localStorage;
      const key = historyKey(view.owner);
      view.savedHistory = storage.getItem(key);
      if (view.savedHistory === null) return;
      let value;
      try { value = JSON.parse(view.savedHistory); } catch { value = null; }
      if (!validHistory(value, view.owner)) {
        storage.removeItem(key);
        view.savedHistory = null;
        view.status.textContent = text('撤销历史格式无效，已清理。', 'Invalid undo history was cleared.');
        return;
      }
      view.stack = value.stack;
      view.report = value.report;
      view.sequence = value.sequence;
      if (value.retention !== undefined) {
        const retention = readRetention(value.retention);
        if (retention) view.retention = retention;
        else view.status.textContent = text('保留策略无效，已恢复默认上限，历史记录仍保留。', 'Invalid retention policy. Using defaults without discarding valid history.');
      }
      pruneHistory(view);
    } catch {
      view.persistenceError = true;
      view.status.textContent = text('本机撤销历史不可读；本次历史仅保留到页面关闭。', 'Local undo history is unavailable. This session will not persist undo history.');
    }
  }

  function persistHistory(view) {
    try {
      const key = historyKey(view.owner);
      const storage = globalThis.localStorage;
      if (storage.getItem(key) !== view.savedHistory) {
        view.persistenceError = true;
        return false;
      }
      const custom = Object.keys(defaultRetention).some(key => view.retention[key] !== defaultRetention[key]);
      const data = view.stack.length || view.report.length || custom ? JSON.stringify({ version: 1, user: view.owner, savedAt: Date.now(),
        sequence: view.sequence, stack: view.stack, report: view.report, ...(custom ? { retention: view.retention } : {}) }) : null;
      if (data === null) storage.removeItem(key);
      else storage.setItem(key, data);
      view.savedHistory = data;
      view.persistenceError = false;
      return true;
    } catch {
      view.persistenceError = true;
      return false;
    }
  }

  async function clearHistory(view) {
    lock(view, true);
    try {
      const accepted = await dependencies.confirm(text('清空本机改名历史', 'Clear local rename history'),
        text('将移除本账号的全部撤销步骤和操作报告，节点名称保持不变。', 'Remove all undo steps and reports for this account. Node names will not change.'),
        text('清空历史', 'Clear history'));
      if (!accepted || !current(view)) return;
      forgetRecovery(view);
      view.stack = [];
      view.report = [];
      resetFilters(view);
      view.status.textContent = persistHistory(view) ? text('已清空本机改名历史。', 'Local history cleared.') :
        text('已清空当前页面，未能清除本机记录，请刷新核对。', 'Cleared this page only. Reload to check local storage.');
    } finally {
      if (current(view)) lock(view, false);
    }
  }

  function planFor(view, nodes) {
    const rule = Object.fromEntries(Object.entries(view.fields).map(([name, input]) => [name, input.value]));
    return previewRename(rule, nodes);
  }

  function preview(view) {
    if (!current(view) || view.busy) return;
    const nodes = selectedNodes();
    view.disable.disabled = view.enable.disabled = !nodes.length;
    view.results.replaceChildren();
    if (nodes.length > renameLimit) {
      view.summary.textContent = text(`已选 ${nodes.length} 个。请每次选择不超过 ${renameLimit} 个节点改名。`,
        `Selected ${nodes.length}. Select up to ${renameLimit} nodes per rename.`);
      view.results.hidden = view.submit.disabled = true;
      return;
    }
    const rows = planFor(view, nodes);
    const changes = rows.filter(row => row.changed);
    const invalid = changes.filter(row => row.invalid).length;
    const unsafe = changes.some(row => row.unsafe);
    view.summary.textContent = text(`已选 ${rows.length} 个，改名 ${changes.length} 个，未变 ${rows.length - changes.length} 个。`,
      `Selected ${rows.length}, changes ${changes.length}, unchanged ${rows.length - changes.length}.`) +
      (invalid ? text(`有 ${invalid} 个新名称为空或超过 256 字符，请调整规则。`, `Fix ${invalid} empty or oversized names (limit 256).`) : '') +
      (unsafe ? text('原名称无法原样恢复，请取消选择标记的节点。', 'Deselect the marked nodes. Their original names cannot be restored. ') : '');
    view.submit.disabled = unsafe || invalid > 0 || !changes.length;
    view.results.hidden = !changes.length;
    for (const row of changes) {
      const item = element('li');
      const next = row.unsafe ? text('无法恢复原名称', 'Cannot restore original') : row.invalid ? text('无效名称', 'Invalid name') : row.after;
      item.append(element('del', row.before), element('span', ' → '), element('ins', next));
      view.results.appendChild(item);
    }
  }

  function lock(view, busy) {
    if (busy && typeof document !== 'undefined') {
      const active = document.activeElement;
      if (active && active !== document.body) view.focusOrigin = active;
    }
    view.busy = busy;
    for (const input of Object.values(view.fields)) input.readOnly = busy;
    for (const control of Object.values(view.filters)) control.disabled = busy;
    for (const control of Object.values(view.retentionFields)) control.disabled = busy;
    view.recoverySelect.disabled = busy;
    view.reminderSelect.disabled = busy;
    for (const preset of view.recoveryPresets.values()) preset.disabled = busy;
    view.selectHistory.disabled = busy;
    for (const row of view.historyRows) row.checkbox.disabled = busy;
    for (const button of view.buttons) button.disabled = busy;
    if (!busy) {
      view.progress.hidden = view.cancel.hidden = true;
      renderHistory(view);
      preview(view);
      const origin = view.focusOrigin;
      view.focusOrigin = null;
      if (document.activeElement === document.body || document.activeElement === view.cancel) {
        if (origin && origin.isConnected !== false && !origin.disabled) origin.focus?.({ preventScroll: true });
        else if (view.report.length && !view.download.disabled) view.download.focus?.({ preventScroll: true });
        else Object.values(view.fields)[0]?.focus?.({ preventScroll: true });
      }
    }
  }

  function resetFilters(view) {
    for (const control of Object.values(view.filters)) control.value = '';
  }

  function retentionDraft(view) {
    return readRetention(Object.fromEntries(Object.entries(view.retentionFields).map(([key, input]) => [key, Number(input.value)])));
  }

  function reminderPreference(view) {
    const key = `subhub.node-cleanup-reminder.v1.${encodeURIComponent(view.owner)}`;
    const label = element('label', text('撤销到期提醒', 'Undo reminder'));
    const select = element('select', undefined, 'input select');
    const hint = element('p', undefined, 'node-reminder-hint');
    hint.id = 'nodeCleanupReminderHint';
    hint.setAttribute('role', 'status');
    select.setAttribute('aria-describedby', hint.id);
    for (const seconds of reminderOptions) {
      const caption = seconds === '0' ? text('关闭临期提醒', 'Off') : text(`提前 ${seconds} 秒`, `${seconds} seconds before expiry`);
      const option = element('option', caption + (seconds === '10' ? text('（默认）', ' (default)') : ''));
      option.value = seconds;
      select.appendChild(option);
    }
    let persistence = text('按账号保存在本机。', 'Saved per account on this device. ');
    view.reminderSeconds = '10';
    try {
      const saved = globalThis.localStorage.getItem(key);
      if (reminderOptions.includes(saved)) view.reminderSeconds = saved;
    } catch {
      persistence = text('本机存储不可用，提醒仅本页有效。', 'Storage unavailable. This page only. ');
    }
    function describe() {
      const seconds = Number(view.reminderSeconds);
      const timing = !seconds ? text('仅显示到期结果。', 'Only the expiry result will be shown. ')
        : seconds >= Number(view.recoverySeconds) ? text('下次清理后将立即提醒。', 'The next cleanup triggers an immediate reminder. ')
          : text(`下次清理后将在截止前 ${seconds} 秒提醒。`, `The next reminder is due ${seconds} seconds before expiry. `);
      hint.textContent = persistence + timing + text('更改提醒立即生效，不延长撤销期限。', 'Reminder changes take effect now and never extend the deadline.');
    }
    view.syncReminder = () => {
      try {
        const saved = globalThis.localStorage.getItem(key);
        view.reminderSeconds = reminderOptions.includes(saved) ? saved : '10';
        select.value = view.reminderSeconds;
        persistence = text('已同步本机提醒偏好。', 'Local reminder preference synced. ');
        describe();
        view.recovery?.notify();
      } catch {
        view.status.textContent = text('无法读取提醒偏好，请检查本机存储。', 'Could not read reminder preference. Check local storage.');
      }
    };
    select.value = view.reminderSeconds;
    select.addEventListener('change', () => {
      if (!current(view)) return;
      if (view.busy || !reminderOptions.includes(select.value)) {
        select.value = view.reminderSeconds;
        return;
      }
      view.reminderSeconds = select.value;
      try {
        if (select.value === '10') globalThis.localStorage.removeItem(key);
        else globalThis.localStorage.setItem(key, select.value);
        persistence = text('已保存提醒偏好。', 'Reminder preference saved. ');
      } catch {
        persistence = text('无法保存，提醒仅本页有效。', 'Could not save. This page only. ');
      }
      describe();
      view.recovery?.notify();
    });
    label.appendChild(select);
    view.reminderSelect = select;
    return { label, hint, describe };
  }

  function remindersChanged() {
    if (current(session)) session.syncReminder();
  }

  globalThis.window?.addEventListener?.('storage', event => {
    if (current(session) && (event.key === null || event.key === `subhub.node-cleanup-reminder.v1.${encodeURIComponent(session.owner)}`)) {
      remindersChanged();
    }
  });

  function recoveryPreference(view, reminder) {
    const key = `subhub.node-cleanup-seconds.v1.${encodeURIComponent(view.owner)}`;
    const label = element('label', text('清理撤销时长', 'Cleanup undo window'));
    const select = element('select', undefined, 'input select');
    const hint = element('p');
    hint.id = 'nodeCleanupDurationHint';
    hint.setAttribute('role', 'status');
    select.setAttribute('aria-describedby', hint.id);
    for (const seconds of recoveryOptions) {
      const duration = text(`${seconds} 秒`, `${seconds} seconds`);
      const option = element('option', seconds === '60' ? duration + text('（默认）', ' (default)') : duration);
      option.value = seconds;
      select.appendChild(option);
    }
    const presets = element('div', undefined, 'node-history-presets');
    presets.setAttribute('role', 'group');
    presets.setAttribute('aria-label', text('清理撤销时长预设', 'Cleanup undo presets'));
    presets.setAttribute('aria-describedby', hint.id);
    view.recoveryPresets = new Map();
    for (const [seconds, name, englishName] of recoveryPresets) {
      const button = element('button', text(name, englishName), 'btn btn-ghost btn-sm');
      button.type = 'button';
      button.addEventListener('click', () => save(seconds));
      presets.appendChild(button);
      view.recoveryPresets.set(seconds, button);
    }
    const describe = message => {
      select.value = view.recoverySeconds;
      for (const [seconds, button] of view.recoveryPresets) {
        button.setAttribute('aria-pressed', String(seconds === view.recoverySeconds));
      }
      hint.textContent = message + text('适用于下次按策略或按选择清理，不改变当前恢复期限。',
        'Applies to the next policy or selection cleanup. Existing deadlines stay unchanged.');
      reminder.describe();
    };
    view.recoverySeconds = '60';
    try {
      const saved = globalThis.localStorage.getItem(key);
      if (recoveryOptions.includes(saved)) view.recoverySeconds = saved;
      describe(text('时长按账号保存在本机。', 'Window saved per account on this device. '));
    } catch {
      describe(text('本机存储不可用，时长仅本页有效。', 'Storage unavailable. This page only. '));
    }
    function save(value) {
      if (!current(view)) return;
      if (view.busy || !recoveryOptions.includes(value)) {
        select.value = view.recoverySeconds;
        return;
      }
      view.recoverySeconds = value;
      try {
        if (value === '60') globalThis.localStorage.removeItem(key);
        else globalThis.localStorage.setItem(key, value);
        describe(text(`已保存撤销时长：${value} 秒。`, `Undo window saved: ${value} seconds. `));
      } catch {
        describe(text('无法保存，时长仅本页有效。', 'Could not save. This page only. '));
      }
      renderRetention(view);
    }
    select.addEventListener('change', () => save(select.value));
    view.recoverySelect = select;
    label.appendChild(select);
    return { label, hint, presets };
  }

  function forgetRecovery(view) {
    if (view?.recoveryReminder) view.recoveryReminder.textContent = '';
    if (!view?.recovery) return;
    clearTimeout(view.recovery.timer);
    view.recovery = null;
    if (current(view) && view.recoveryBox.contains(document.activeElement)) view.historyTitle.focus();
    view.recoveryBox.hidden = true;
    view.recoveryMessage.textContent = '';
  }

  function offerRecovery(view, previous) {
    forgetRecovery(view);
    const steps = previous.stack.length - view.stack.length;
    const reports = previous.report.length - view.report.length;
    if (!steps && !reports) return;
    const created = Date.now();
    const deadline = created + view.recoverySeconds * 1000;
    const until = new Date(deadline).toLocaleTimeString();
    const policy = previous.retention !== view.retention;
    view.recoveryMessage.textContent = text(
      `已清理 ${steps} 批、${reports} 条报告。本页可在 ${until} 前恢复${policy ? '并还原原保留策略' : ''}。刷新或历史变动后失效。`,
      `Removed ${steps} batches and ${reports} reports. Restore here before ${until}${policy ? ' with the previous limits' : ''}. Reloading or changing history ends recovery.`);
    view.recoveryBox.hidden = false;
    const recovery = { previous, created, deadline, timer: null, notify };
    view.recovery = recovery;
    function notify() {
      if (view.recovery !== recovery) return;
      clearTimeout(recovery.timer);
      const now = Date.now();
      if (!current(view) || now < created || now >= deadline) {
        forgetRecovery(view);
        if (current(view)) view.recoveryReminder.textContent = text('上次历史清理的撤销窗口已结束。', 'The last history cleanup can no longer be undone.');
        return;
      }
      const remaining = deadline - now;
      const lead = Number(view.reminderSeconds) * 1000;
      if (remaining <= lead) {
        view.recoveryReminder.textContent = text(`即将到期：如需恢复改名历史，请在 ${until} 前撤销清理。`,
          `Ending soon: undo cleanup before ${until} to restore rename history.`);
        recovery.timer = setTimeout(notify, remaining);
      } else {
        view.recoveryReminder.textContent = '';
        recovery.timer = setTimeout(notify, remaining - lead);
      }
    }
    notify();
    view.focusOrigin = view.recover;
  }

  function restoreCleanup(view) {
    const recovery = view.recovery;
    if (!recovery) return;
    const { previous, created, deadline } = recovery;
    const now = Date.now();
    if (now < created || now >= deadline) {
      forgetRecovery(view);
      view.status.textContent = text('恢复时间已过，未更改历史。', 'Recovery expired. No changes made.');
      return;
    }
    const before = { stack: view.stack, report: view.report, retention: view.retention };
    const retained = retainedHistory(previous);
    Object.assign(view, retained, { retention: previous.retention });
    if (view.savedHistory !== undefined && !persistHistory(view)) {
      Object.assign(view, before);
      view.status.textContent = text('本机记录已变更或无法写入，未恢复。请核对其他页面。',
        'Storage changed or is not writable. Nothing restored. Check other tabs.');
      return;
    }
    forgetRecovery(view);
    if (before.retention !== view.retention) {
      for (const [key, input] of Object.entries(view.retentionFields)) input.value = String(view.retention[key]);
    }
    view.historyRows = [];
    renderHistory(view);
    const steps = view.stack.length - before.stack.length;
    const reports = view.report.length - before.report.length;
    view.status.textContent = text(`已撤销清理，恢复 ${steps} 批、${reports} 条报告。按原策略已到期的记录不会恢复，节点未变。`,
      `Cleanup undone. Restored ${steps} batches and ${reports} reports. Entries expired under the previous limits stay removed. Nodes unchanged.`);
    view.historyTitle.focus();
  }

  function recoveryControls(view, action) {
    const box = element('div', undefined, 'node-history-recovery');
    box.hidden = true;
    view.recoveryMessage = element('p');
    view.recoveryMessage.id = 'nodeHistoryRecoveryMessage';
    view.recoveryMessage.setAttribute('role', 'status');
    box.appendChild(view.recoveryMessage);
    view.recover = action(text('撤销历史清理', 'Undo history cleanup'), () => restoreCleanup(view), 'btn-primary', box);
    view.recover.setAttribute('aria-describedby', view.recoveryMessage.id);
    action(text('放弃恢复', 'Discard recovery'), () => forgetRecovery(view), 'btn-ghost', box);
    return box;
  }

  function retentionPlan(view, draft) {
    const cutoff = Date.now() - draft.days * dayMs;
    const retained = retainedHistory(view, draft, cutoff);
    const dropped = [];
    for (const kind of ['stack', 'report']) {
      for (const item of view[kind]) {
        if (retained[kind].includes(item)) continue;
        const time = kind === 'stack' ? item.time : Date.parse(item.time);
        dropped.push({ item, kind, expired: time <= cutoff, time });
      }
    }
    return { draft, retained, dropped };
  }

  function samePlan(previous, next) {
    return previous && Object.keys(defaultRetention).every(key => previous.draft[key] === next.draft[key]) &&
      previous.dropped.length === next.dropped.length && previous.dropped.every(({ item, expired }, index) =>
        item === next.dropped[index].item && expired === next.dropped[index].expired);
  }

  function reportLabel(result) {
    const label = result.operation === 'undo' ? text('撤销', 'Undo') : text('改名', 'Rename');
    return `${label} #${result.batch} · ` + text(
      `成功 ${result.succeeded}，失败 ${result.failed}，未提交 ${result.unsubmitted}`,
      `Succeeded ${result.succeeded}, failed ${result.failed}, unsubmitted ${result.unsubmitted}`);
  }

  function renderCleanupList(view, plan) {
    const list = view.cleanupList;
    list.replaceChildren();
    list.hidden = !plan?.dropped.length;
    if (list.hidden) return;
    for (const { item, kind, expired, time } of plan.dropped) {
      const line = element('li');
      const batch = kind === 'stack';
      const reason = expired ? text('超过保留天数', 'Age limit') : batch ? text('超过批次数', 'Batch limit') : text('超过报告条数', 'Report limit');
      const description = batch ? text(`撤销步骤 #${item.batch} · 待恢复 ${item.rows.length} 个`,
        `Undo step #${item.batch} · ${item.rows.length} to restore`) : text('报告 · ', 'Report · ') + reportLabel(item);
      line.append(element('strong', description), element('span', `${new Date(time).toLocaleString()} · ${reason}`));
      list.appendChild(line);
    }
  }

  function renderRetention(view) {
    const { batches, reports, days } = view.retention;
    view.retentionSummary.textContent = text(`当前最多 ${batches} 批 / ${reports} 条报告 / ${days} 天；清理在打开或使用面板时执行。`,
      `Current limits: ${batches} batches / ${reports} reports / ${days} days. Cleanup runs when opening or using the panel.`);
    const draft = retentionDraft(view);
    const changed = draft && Object.keys(defaultRetention).some(key => draft[key] !== view.retention[key]);
    view.applyRetention.disabled = view.busy || !changed;
    view.cleanupPlan = changed ? retentionPlan(view, draft) : null;
    renderCleanupList(view, view.cleanupPlan);
    if (!draft) {
      view.retentionPreview.textContent = text('请输入范围内的整数：1–10 批、1–20 条报告、1–30 天。', 'Enter whole numbers: 1–10 batches, 1–20 reports, 1–30 days.');
      return;
    }
    if (!changed) {
      view.retentionPreview.textContent = text('策略按账号保存在本浏览器；清空历史不重置策略，其他设备不受影响。', 'Policy is saved per account in this browser. Clearing history keeps the policy. Other devices are unaffected.');
      return;
    }
    const { stack, report } = view.cleanupPlan.retained;
    const batchesRemoved = view.stack.length - stack.length;
    const reportsRemoved = view.report.length - report.length;
    view.retentionPreview.textContent = text(`应用将清理 ${batchesRemoved} 批撤销步骤、${reportsRemoved} 条报告。保留 ${stack.length} 批、${report.length} 条报告。清单包含筛选外的记录。节点保持不变。`,
      `Applying removes ${batchesRemoved} undo batches and ${reportsRemoved} reports. Keeping ${stack.length} batches and ${report.length} reports. Includes filtered-out entries. Nodes stay unchanged.`) +
      (view.cleanupPlan.dropped.length ? text(`本页 ${view.recoverySeconds} 秒内可恢复并还原原策略，超时、刷新或历史变动后清理无法撤销。`,
        ` Restore with the previous limits within ${view.recoverySeconds} seconds on this page. Reloading or changing history ends recovery.`) : '');
  }

  async function applyHistoryRetention(view) {
    const draft = retentionDraft(view);
    if (!draft || !Object.keys(defaultRetention).some(key => draft[key] !== view.retention[key])) return;
    lock(view, true);
    try {
      const plan = view.cleanupPlan;
      const recheck = () => {
        const latest = retentionDraft(view);
        if (latest && samePlan(plan, retentionPlan(view, latest))) return true;
        view.status.textContent = text('待清理的历史有变化，请重新检查预览。', 'History changed. Review the preview again.');
        return false;
      };
      if (!recheck()) return;
      if (plan.dropped.length) {
        const batches = [...new Set(plan.dropped.map(({ item }) => `#${item.batch}`))];
        const accepted = await dependencies.confirm(text('更改撤销历史保留策略', 'Change undo history retention'),
          view.retentionPreview.textContent + text(' 涉及批次 ', ' Affected batches ') + batches.join(', '), text('应用并清理', 'Apply and remove'));
        if (!accepted || !current(view) || !recheck()) return;
      }
      const previous = { stack: view.stack, report: view.report, retention: view.retention };
      Object.assign(view, plan.retained, { retention: draft });
      if (!persistHistory(view)) {
        Object.assign(view, previous);
        view.status.textContent = text('无法保存策略，未清理历史。其他页面可能已更新记录，请刷新核对。',
          'Could not save the policy. History was not removed. Another tab may have changed it; reload to review.');
        return;
      }
      view.historyRows = [];
      offerRecovery(view, previous);
      view.status.textContent = text('已保存保留策略并按新上限清理历史，节点未变。', 'Retention saved and history trimmed to the new limits. Nodes unchanged.');
    } finally {
      if (current(view)) lock(view, false);
    }
  }

  function retentionControls(view, action) {
    const panel = element('details', undefined, 'node-history-retention');
    panel.appendChild(element('summary', text('撤销历史保留策略', 'Undo history retention')));
    const controls = element('div', undefined, 'node-batch-edit-controls');
    for (const [key, caption] of [['batches', text('保留批次数上限', 'Maximum undo batches')],
      ['reports', text('保留报告条数上限', 'Maximum reports')], ['days', text('保留天数上限', 'Maximum days')]]) {
      const label = element('label', caption);
      const input = element('input', undefined, 'input');
      input.type = 'number'; input.min = '1'; input.max = String(defaultRetention[key]); input.step = '1';
      input.value = String(view.retention[key]);
      input.addEventListener('input', () => { if (current(view) && !view.busy) renderRetention(view); });
      view.retentionFields[key] = input;
      label.appendChild(input); controls.appendChild(label);
    }
    const reminder = reminderPreference(view);
    const duration = recoveryPreference(view, reminder);
    controls.append(duration.label, reminder.label);
    view.retentionSummary = element('p');
    view.retentionPreview = element('p'); view.retentionPreview.setAttribute('role', 'status');
    view.cleanupList = element('ul', undefined, 'node-history-cleanup');
    view.cleanupList.setAttribute('aria-label', text('按新策略将删除的记录', 'Records removed by the proposed policy'));
    view.cleanupList.tabIndex = 0;
    const actions = element('div', undefined, 'node-batch-edit-actions');
    view.applyRetention = action(text('应用历史保留策略', 'Apply history retention'), () => applyHistoryRetention(view), 'btn-ghost', actions);
    action(text('恢复默认保留上限', 'Use default retention limits'), () => {
      for (const [key, input] of Object.entries(view.retentionFields)) input.value = String(defaultRetention[key]);
      renderRetention(view);
      view.retentionFields.batches.focus();
    }, 'btn-ghost', actions);
    panel.append(view.retentionSummary, controls, duration.hint, duration.presets, reminder.hint, view.retentionPreview, view.cleanupList, actions);
    return panel;
  }

  function historyFilters(view, action) {
    const group = element('div', undefined, 'node-batch-edit-controls node-history-filters');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', text('筛选撤销历史与报告', 'Filter undo history and reports'));
    const update = () => {
      if (!current(view) || view.busy) return;
      pruneHistory(view);
      view.historyRows = [];
      renderHistory(view);
    };
    const field = (caption, choices) => {
      const label = element('label', caption);
      const control = element(choices ? 'select' : 'input', undefined, choices ? 'input select' : 'input');
      if (choices) {
        for (const [value, title] of choices) {
          const option = element('option', title);
          option.value = value;
          control.appendChild(option);
        }
      } else {
        control.type = 'search';
        control.autocomplete = 'off';
        control.maxLength = maxName;
        control.placeholder = text('原名、新名或 #批次号', 'Old name, new name or #batch');
      }
      control.addEventListener(choices ? 'change' : 'input', update);
      label.appendChild(control);
      group.appendChild(label);
      return control;
    };
    view.filters = {
      query: field(text('搜索改名历史', 'Search rename history')),
      days: field(text('操作时间', 'Time range'), [
        ['', text('全部时间', 'Any time')], ['1', text('最近 24 小时', 'Last 24 hours')], ['7', text('最近 7 天', 'Last 7 days')],
      ]),
      result: field(text('操作结果', 'Outcome'), [
        ['', text('全部结果', 'All results')], ['pending', text('仍可撤销', 'Undo available')],
        ['failed', text('有失败', 'With failures')], ['unsubmitted', text('有未提交', 'With unsent changes')],
        ['undo', text('有撤销操作', 'Undo attempts')],
      ]),
    };
    view.resetHistory = action(text('重置历史筛选', 'Reset history filters'), () => {
      resetFilters(view);
      update();
      view.filters.query.focus();
    }, 'btn-ghost', group);
    view.matches = element('p');
    view.matches.setAttribute('role', 'status');
    return group;
  }

  function filterHistory(view) {
    const { query, days, result } = view.filters;
    const terms = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const cutoff = days.value ? Date.now() - Number(days.value) * 86400000 : 0;
    const matches = (batch, names = '') => terms.every(term => /^#\d+$/.test(term)
      ? term === `#${batch}` : names.includes(term));
    const matchingRows = new Set();
    const batches = new Set();
    for (const record of view.stack) {
      for (const row of record.rows) {
        if (!matches(record.batch, `${row.before} ${row.after}`.toLowerCase())) continue;
        matchingRows.add(row);
        batches.add(record.batch);
      }
    }
    const reports = view.report.filter(item => {
      if (Date.parse(item.time) < cutoff || !(batches.has(item.batch) || matches(item.batch))) return false;
      if (result.value === 'pending') return batches.has(item.batch);
      if (result.value === 'undo') return item.operation === 'undo';
      if (result.value === 'failed' || result.value === 'unsubmitted') return item[result.value] > 0;
      return true;
    });
    const related = new Set(reports.map(item => item.batch));
    const stack = view.stack.filter(record => batches.has(record.batch) && (result.value && result.value !== 'pending'
      ? related.has(record.batch) : record.time >= cutoff));
    return { stack, reports, matchingRows, searching: terms.length > 0, active: !!(terms.length || days.value || result.value) };
  }

  function historyBatches({ stack, reports }) {
    const batches = new Map();
    for (const record of stack) batches.set(record.batch, { batch: record.batch, record, reports: [] });
    for (const report of reports) {
      if (!batches.has(report.batch)) batches.set(report.batch, { batch: report.batch, reports: [] });
      batches.get(report.batch).reports.push(report);
    }
    return [...batches.values()].sort((first, second) => second.batch - first.batch);
  }

  function sameBatch(previous, next) {
    return previous.batch === next.batch && previous.record === next.record &&
      previous.reports.length === next.reports.length && previous.reports.every((item, index) => next.reports[index] === item);
  }

  function selectionTotals(rows) {
    const pending = rows.reduce((count, row) => count + (row.record?.rows.length || 0), 0);
    const actions = rows.reduce((count, row) => count + row.reports.length, 0);
    return text(`${rows.length} 批，待恢复 ${pending} 个名称，${actions} 条报告`,
      `${rows.length} batches, ${pending} names pending restore, ${actions} reports`);
  }

  function updateSelection(view) {
    if (!current(view) || view.busy) return;
    const rows = view.historyRows.filter(row => row.checkbox.checked);
    view.selectHistory.checked = rows.length > 0 && rows.length === view.historyRows.length;
    view.selectHistory.indeterminate = rows.length > 0 && !view.selectHistory.checked;
    view.selectionSummary.textContent = text('已选 ', 'Selected ') + selectionTotals(rows);
    view.exportSelected.disabled = view.removeSelected.disabled = !rows.length;
  }

  function renderBatchPicker(view, results) {
    const previous = view.historyRows.filter(row => row.checkbox.checked);
    view.historyChoices.replaceChildren();
    view.historyRows = historyBatches(results).map(row => {
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.checked = previous.some(item => sameBatch(item, row));
      checkbox.addEventListener('change', () => updateSelection(view));
      const label = element('label');
      const pending = row.record?.rows.length || 0;
      label.append(checkbox, element('span', `#${row.batch} · ` + text(`待恢复 ${pending} 个 · 报告 ${row.reports.length} 条`,
        `${pending} pending · ${row.reports.length} reports`)));
      view.historyChoices.appendChild(label);
      return { ...row, checkbox };
    });
    view.batchPicker.hidden = !view.historyRows.length;
    updateSelection(view);
  }

  function batchPicker(view, action) {
    const picker = element('details', undefined, 'node-history-picker');
    view.historyRows = [];
    view.historyChoices = element('div', undefined, 'node-history-choices');
    view.selectHistory = element('input');
    view.selectHistory.type = 'checkbox';
    view.selectHistory.addEventListener('change', () => {
      if (!current(view) || view.busy) return;
      for (const { checkbox } of view.historyRows) checkbox.checked = view.selectHistory.checked;
      updateSelection(view);
    });
    const selectAll = element('label');
    selectAll.append(view.selectHistory, element('span', text('全选匹配批次', 'Select all matching batches')));
    view.selectionSummary = element('p');
    view.selectionSummary.setAttribute('role', 'status');
    const buttons = element('div', undefined, 'node-batch-edit-actions');
    view.exportSelected = action(text('导出所选历史 JSON', 'Export selected history JSON'), () => manageSelection(view, false), 'btn-ghost', buttons);
    view.removeSelected = action(text('清理所选历史', 'Remove selected history'), () => manageSelection(view, true), 'btn-danger-ghost', buttons);
    picker.append(element('summary', text('批量管理历史', 'Manage history in batches')), element('p', text(
      '仅处理匹配的撤销步骤和报告。名称匹配会选中整步。导出只含批次、时间与统计，不含节点名称和 ID。',
      'Only matching steps and reports are included. A name matches the whole step. Export includes batch numbers, times and counts without node names or IDs.')),
      selectAll, view.historyChoices, view.selectionSummary, buttons);
    return picker;
  }

  async function manageSelection(view, remove) {
    const rows = view.historyRows.filter(row => row.checkbox.checked);
    if (!rows.length) return;
    const stale = () => {
      pruneHistory(view);
      const matches = historyBatches(filterHistory(view));
      if (rows.every(row => matches.some(item => sameBatch(row, item)))) return false;
      view.status.textContent = text('匹配记录已变化，请重新核对。', 'Matching entries changed. Review the selection again.');
      return true;
    };
    if (stale()) return renderHistory(view);
    if (!remove) {
      const batches = rows.map(({ batch, record, reports }) => ({ batch,
        pending: record?.rows.length ?? 0, createdAt: record ? new Date(record.time).toISOString() : null, reports }));
      return downloadHistory(view, { version: 1, batches }, 'history', text('已请求下载所选历史。', 'Selected history download requested.'));
    }
    lock(view, true);
    try {
      const accepted = await dependencies.confirm(text('清理所选历史', 'Remove selected history'),
        `${rows.map(row => `#${row.batch}`).join(', ')} · ${selectionTotals(rows)}. ` + text(
          `本页 ${view.recoverySeconds} 秒内可撤销本次清理，刷新或历史变动后失效。节点名称保持不变，较早的撤销可能因名称不符而受阻。未匹配的报告将保留。`,
          `Restore on this page within ${view.recoverySeconds} seconds, before reloading or changing history. Names stay unchanged, so older undo steps may no longer match. Unmatched reports are kept.`),
        text('确认清理', 'Remove history'));
      if (!accepted || !current(view) || stale()) return;
      const stack = view.stack, report = view.report;
      const removed = new Set(rows.flatMap(row => [row.record, ...row.reports]));
      view.stack = stack.filter(record => !removed.has(record));
      view.report = report.filter(item => !removed.has(item));
      if (view.savedHistory !== undefined && !persistHistory(view)) {
        view.stack = stack;
        view.report = report;
        view.status.textContent = text('未能更新本机记录，已取消清理。请刷新核对。', 'Could not save. Nothing removed. Reload to review.');
        return;
      }
      offerRecovery(view, { stack, report, retention: view.retention });
      view.status.textContent = text('已清理所选历史，节点未变。', 'Selected history removed. Nodes unchanged.');
    } finally {
      if (current(view)) lock(view, false);
    }
  }

  function renderHistory(view) {
    renderRetention(view);
    const count = view.stack.length;
    const results = filterHistory(view);
    const { stack, reports, matchingRows, searching, active } = results;
    renderBatchPicker(view, results);
    const hiddenTop = count > 0 && stack.at(-1) !== view.stack.at(-1);
    view.undo.disabled = view.discard.disabled = !count || hiddenTop;
    view.download.disabled = !reports.length;
    view.resetHistory.disabled = !active;
    view.clearHistory.disabled = !count && !view.report.length;
    view.storageWarning.hidden = !view.persistenceError;
    view.matches.textContent = active ? text(`匹配 ${stack.length}/${count} 批，${reports.length}/${view.report.length} 条报告。`,
      `Matched ${stack.length}/${count} batches and ${reports.length}/${view.report.length} reports. `) +
      (!stack.length && !reports.length ? text('无匹配记录。', 'No matching records. ') : '') +
      (hiddenTop ? text('最新批次已隐藏，请重置筛选后撤销。', 'Latest batch hidden. Reset filters to undo. ') : '') +
      text('撤销按整批执行，导出仅含匹配报告，清空会删除全部历史。',
        'Undo covers a full batch. Export includes matching reports only. Clear removes all history.') : '';
    view.historyTitle.textContent = text(`改名历史 · ${count} 步可撤销${view.persistenceError ? ' · 未持久保存' : ''}`,
      `Rename history · ${count} steps available${view.persistenceError ? ' · not persisted' : ''}`);
    view.history.replaceChildren();
    for (const { batch, rows, time } of [...stack].reverse()) {
      const entry = element('li');
      const details = element('details');
      details.open = searching;
      details.appendChild(element('summary', text(`第 ${batch} 批 · ${new Date(time).toLocaleString()} · 待恢复 ${rows.length} 个`,
        `Batch ${batch} · ${new Date(time).toLocaleString()} · ${rows.length} to restore`)));
      const changes = element('ul');
      for (const row of rows) {
        const change = element('li', `${row.after} → ${row.before}`);
        if (searching && matchingRows.has(row)) change.className = 'node-history-match';
        changes.appendChild(change);
      }
      details.appendChild(changes);
      entry.appendChild(details);
      view.history.appendChild(entry);
    }
    view.history.hidden = !stack.length;
    view.logTitle.textContent = text(`操作报告 · 最近 ${reports.length} 次`, `Operation report · last ${reports.length} actions`);
    view.log.replaceChildren();
    for (const result of [...reports].reverse()) {
      const stamp = new Date(result.time).toLocaleString();
      view.log.appendChild(element('li', `${stamp} · ${reportLabel(result)}`));
    }
  }

  function exportReport(view) {
    const { reports } = filterHistory(view);
    if (!reports.length) return;
    downloadHistory(view, { version: 1, actions: reports }, 'rename', text('已请求下载操作报告，仅含批次、时间、操作与统计。',
      'Download requested. Only batch numbers, times, actions and counts are included.'));
  }

  function downloadHistory(view, payload, kind, message) {
    try {
      const data = JSON.stringify(payload, null, 2);
      const link = element('a');
      const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      try {
        link.href = url;
        link.download = `subhub-batch-${kind}-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        view.status.textContent = message;
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      view.status.textContent = text('无法下载，请展开操作报告查看。', 'Download failed. Expand the operation report to review it.');
    }
  }

  async function submitRows(view, rows, record = null) {
    forgetRecovery(view);
    const completed = new Set();
    let nextRecord = record;
    let failed = 0;
    view.cancel.textContent = record ? text('停止后续撤销', 'Stop remaining restores') : text('停止后续改名', 'Stop remaining renames');
    view.cancel.hidden = view.cancel.disabled = view.stopped = false;
    view.progress.max = rows.length;
    view.progress.value = 0;
    view.progress.hidden = false;
    if (view.focusOrigin && document.activeElement === document.body) view.cancel.focus();
    for (const row of rows) {
      if (!current(view) || view.stopped) break;
      const label = record ? text('正在撤销', 'Restoring') : text('正在改名', 'Renaming');
      view.status.textContent = `${label} ${completed.size + failed + 1} / ${rows.length}`;
      try {
        await dependencies.post('/api/nodes/rename', { id: row.id, name: record ? row.before : row.after });
        if (!current(view)) return;
        completed.add(row);
        if (record) {
          record.rows = record.rows.filter(item => item !== row);
          if (!record.rows.length) view.stack.pop();
        } else {
          if (!nextRecord) {
            nextRecord = { batch: ++view.sequence, time: Date.now(), rows: [] };
            view.stack.push(nextRecord);
            if (view.stack.length > view.retention.batches) view.stack.shift();
          }
          nextRecord.rows.push({ id: row.id, before: row.before, after: row.after });
        }
        persistHistory(view);
      } catch { failed++; }
      if (!current(view)) return;
      view.progress.value = completed.size + failed;
    }
    if (!current(view)) return;
    const confirmed = new Map([...completed].map(row => [row.id, row]));
    for (const node of dependencies.getNodes() || []) {
      const row = confirmed.get(node.id);
      if (row && node.name === (record ? row.after : row.before)) node.name = record ? row.before : row.after;
    }
    const batch = nextRecord?.batch ?? ++view.sequence;
    const succeeded = completed.size;
    const unsubmitted = rows.length - succeeded - failed;
    view.report.push({ time: new Date().toISOString(), operation: record ? 'undo' : 'rename', batch, succeeded, failed, unsubmitted });
    if (view.report.length > view.retention.reports) view.report.shift();
    if (!record) {
      for (const field of Object.values(view.fields)) field.value = '';
    }
    persistHistory(view);
    view.cancel.hidden = true;
    view.status.textContent = (record ? text('已恢复', 'Restored') : text('已改名', 'Renamed')) +
      text(` ${succeeded} 个，失败 ${failed} 个，未提交 ${unsubmitted} 个。`, ` ${succeeded}, failed ${failed}, unsubmitted ${unsubmitted}.`);
    await dependencies.refresh();
  }

  function matchesInventory(inventory, rows) {
    const nodes = inventory?.nodes;
    if (!Array.isArray(nodes) || nodes.length > 5000 || inventory.total !== nodes.length) return false;
    const names = new Map();
    for (const node of nodes) {
      if (typeof node?.id !== 'string' || names.has(node.id)) return false;
      names.set(node.id, node.name);
    }
    return rows.every(row => names.get(row.id) === row.after);
  }

  async function undo(view, discard = false) {
    const record = view.stack.at(-1);
    if (!record || filterHistory(view).stack.at(-1) !== record) return;
    lock(view, true);
    try {
      const { batch, rows } = record;
      const accepted = discard
        ? await dependencies.confirm(text('放弃本步撤销', 'Discard this step'),
          text(`仅移除第 ${batch} 批的恢复记录，${rows.length} 个节点的名称保持不变。`, `Remove the restore entry for batch ${batch}. Keep ${rows.length} names unchanged.`),
          text('移除记录', 'Discard'))
        : await dependencies.confirm(text('撤销上一步改名', 'Undo last rename'),
          text(`将恢复第 ${batch} 批的 ${rows.length} 个原名称，不限于当前筛选。先核对名称，列表可能缓存 5 分钟，请避免同时编辑。`,
            `Restore ${rows.length} names in batch ${batch} across filters. Names will be verified, but data may be cached for 5 minutes. Avoid concurrent edits.`),
          text('核对并恢复', 'Verify and restore'));
      if (!current(view) || !accepted) return;
      if (discard) {
        forgetRecovery(view);
        view.stack.pop();
        persistHistory(view);
        view.status.textContent = text('已移除恢复记录，节点未变。', 'Restore entry removed. Nodes unchanged.');
        return;
      }
      const inventory = await dependencies.api('/api/nodes');
      if (!current(view)) return;
      if (!matchesInventory(inventory, rows)) {
        view.status.textContent = text('节点已变化、缺失或无法核对。未提交撤销，请刷新检查，或放弃本步。',
          'Some names changed or could not be verified. Nothing was submitted. Refresh and review, or discard this step.');
        return;
      }
      await submitRows(view, rows, record);
    } catch {
      if (current(view)) view.status.textContent = text('未能完成核对或刷新，请重新读取节点后检查。', 'Could not verify or refresh. Reload nodes to check.');
    } finally {
      if (current(view)) lock(view, false);
    }
  }

  async function rename(view) {
    if (!current(view) || view.busy) return;
    const nodes = selectedNodes();
    if (nodes.length > renameLimit) return;
    const plan = planFor(view, nodes);
    const changes = plan.filter(row => row.changed);
    if (!changes.length || changes.some(row => row.invalid || row.unsafe)) return;
    lock(view, true);
    try {
      const accepted = await dependencies.confirm(text('确认批量改名', 'Confirm batch rename'),
        text(`按预览逐个提交 ${changes.length} 次改名。可以停止后续操作。成功项可在本页改名历史中逐批撤销。`,
          `Submit ${changes.length} individual rename requests. You can stop the remaining requests and undo successful changes in the page history.`),
        text('开始改名', 'Rename'));
      if (!accepted || !current(view)) return;
      const latest = selectedNodes();
      if (latest.length !== plan.length || JSON.stringify(plan) !== JSON.stringify(planFor(view, latest))) {
        view.status.textContent = text('选择或名称有变，请重新查看预览。', 'Selection or names changed. Check the new preview.');
        return;
      }
      await submitRows(view, changes);
    } catch {
      if (current(view)) view.status.textContent = text('未能完成操作，请刷新核对已提交的改名。', 'Operation incomplete. Refresh to verify submitted names.');
    } finally {
      if (current(view)) lock(view, false);
    }
  }

  function build() {
    const view = { owner: dependencies.getUser(), epoch: dependencies.epoch(), fields: {}, buttons: [], busy: false,
      stack: [], report: [], sequence: 0, persistenceError: false, retention: { ...defaultRetention }, retentionFields: {} };
    session = view;
    const controls = element('div', undefined, 'node-batch-edit-controls');
    for (const [name, caption] of [['find', text('查找文字', 'Find text')], ['replace', text('替换为', 'Replace with')],
      ['prefix', text('添加前缀', 'Add prefix')], ['suffix', text('添加后缀', 'Add suffix')]]) {
      const label = element('label', caption);
      const input = element('input', undefined, 'input');
      input.type = 'text'; input.maxLength = maxName;
      input.addEventListener('input', () => preview(view));
      view.fields[name] = input;
      label.appendChild(input);
      controls.appendChild(label);
    }
    const actions = element('div', undefined, 'node-batch-edit-actions');
    const action = (caption, callback, style = 'btn-ghost', parent = actions) => {
      const button = element('button', caption, 'btn ' + style);
      button.type = 'button';
      button.addEventListener('click', () => {
        if (!current(view) || view.busy) return;
        if (pruneHistory(view)) {
          renderHistory(view);
          if (button === view.applyRetention) {
            view.status.textContent = text('历史已自动清理，请重新检查预览。', 'History was automatically trimmed. Review the preview again.');
            return;
          }
        }
        if (!button.disabled) return callback();
      });
      view.buttons.push(button);
      parent.appendChild(button);
      return button;
    };
    view.submit = action(text('确认批量改名', 'Confirm batch rename'), () => rename(view), 'btn-primary');
    action(text('清空规则', 'Clear rule'), () => {
      for (const field of Object.values(view.fields)) field.value = '';
      preview(view);
      view.fields.find.focus();
    });
    action(text('批量标签', 'Batch labels'), async () => {
      const loaded = await globalThis.SubHubPanelDeferredAssets?.ensure('nodeTags');
      if (!current(view)) return;
      if (loaded) globalThis.SubHubPanelNodeTags?.focusInput();
      else view.status.textContent = text('未能加载标签编辑器，请重试。', 'Could not load labels. Try again.');
    });
    view.enable = action(text('预览启用所选', 'Preview enable'), () => globalThis.SubHubNodeBatch.toggleSelected(false));
    view.disable = action(text('预览停用所选', 'Preview disable'), () => globalThis.SubHubNodeBatch.toggleSelected(true), 'btn-danger-ghost');
    view.summary = element('p'); view.summary.setAttribute('role', 'status');
    view.results = element('ol', undefined, 'node-batch-edit-results');
    view.results.setAttribute('aria-label', text('改名前后对照', 'Rename comparison'));
    view.results.tabIndex = 0;
    view.status = element('p'); view.status.setAttribute('role', 'status');
    view.progress = element('progress');
    view.progress.setAttribute('aria-label', text('批量改名进度', 'Batch rename progress'));
    view.cancel = element('button', text('停止后续改名', 'Stop remaining renames'), 'btn btn-ghost');
    view.cancel.type = 'button';
    view.cancel.addEventListener('click', () => { view.stopped = true; view.cancel.disabled = true; });
    view.progress.hidden = view.cancel.hidden = true;
    loadHistory(view);
    const history = element('section', undefined, 'node-batch-edit-history');
    const filters = historyFilters(view, action);
    view.batchPicker = batchPicker(view, action);
    const historyActions = element('div', undefined, 'node-batch-edit-actions');
    view.undo = action(text('撤销上一步改名', 'Undo last rename'), () => undo(view), 'btn-primary', historyActions);
    view.discard = action(text('放弃本步撤销', 'Discard this step'), () => undo(view, true), 'btn-ghost', historyActions);
    view.download = action(text('导出操作报告 JSON', 'Export report JSON'), () => exportReport(view), 'btn-ghost', historyActions);
    view.clearHistory = action(text('清空本机改名历史', 'Clear local rename history'), () => clearHistory(view), 'btn-danger-ghost', historyActions);
    view.historyTitle = element('h3');
    view.historyTitle.tabIndex = -1;
    view.storageWarning = element('p', text('本机存储不可用或其他页面已更新记录，本页改动未保存。',
      'Storage is unavailable or another tab changed the history. Changes in this page are not saved.'));
    view.storageWarning.setAttribute('role', 'status');
    view.history = element('ol');
    const log = element('details');
    view.logTitle = element('summary');
    view.log = element('ul');
    log.append(view.logTitle, view.log);
    const retention = retentionControls(view, action);
    view.recoveryReminder = element('p', undefined, 'node-history-reminder');
    view.recoveryReminder.setAttribute('role', 'status');
    view.recoveryBox = recoveryControls(view, action);
    history.append(view.historyTitle, element('p', text(
      '按最新批次逐步恢复。本浏览器按账号保存节点 ID、改名前后名称和统计；可在保留策略中缩短保存期限和条数。',
      'Undo newest first. This browser stores node IDs, old and new names, and statistics per account. Reduce the limits below to keep less local history.')),
      view.storageWarning, filters, element('p', text('名称仅匹配待恢复的节点，已撤销的操作可用 #批次号 查询。',
        'Names match pending restores. Use #batch to look up completed actions.')), view.matches, view.batchPicker, view.history, historyActions, log, retention, view.recoveryReminder, view.recoveryBox);
    renderHistory(view);
    root.append(element('h2', text('批量编辑所选节点', 'Edit selected nodes')),
      element('p', text('先替换全部匹配文字，再添加前后缀。留空查找可仅添加前后缀。',
        'Replace all matching text, then add a prefix and suffix. Leave Find empty to keep the original names.')),
      controls, view.summary, view.results, actions, view.status, view.progress, view.cancel, history);
    root.hidden = false;
  }

  function clear() {
    forgetRecovery(session);
    session = null;
    if (root) { root.hidden = true; root.replaceChildren(); }
  }

  function update() {
    if (!root) return;
    if (!current(session)) {
      clear();
      if (!dependencies.authorized?.() || !dependencies.getUser?.()) return;
      build();
    } else if (!session.busy && pruneHistory(session)) renderHistory(session);
    preview(session);
  }

  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = element('section', undefined, 'node-batch-edit');
    parent.appendChild(root);
    update();
    return root;
  }

  globalThis.SubHubNodeBatchEdit = Object.freeze({ bind(value) { clear(); dependencies = value; }, mount, update, clear, previewRename, remindersChanged });
})();
