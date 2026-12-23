'use strict';

(() => {
  const key = 'subhub_panel_backup_v1', limit = 8192;
  const historyKey = 'subhub_panel_backup_history_v1', historySchema = 'subhub.settings-backup-history.v1';
  const storageLockName = 'subhub.panel-settings-backup.v1';
  const historyLimit = 5, historyByteLimit = 24576;
  let dependencies = {}, root = null, input = null, output = null, status = null, apply = null, saveButton = null;
  let checkpointSelect = null, checkpointList = null, checkpointPreview = null, checkpointSummary = null;
  let checkpointRestore = null, checkpointRemove = null, checkpointStatus = null;
  let appearanceChoice = null, shortcutsChoice = null;
  let pending = null, generation = 0, revision = 0, removeArmed = '';
  let history = [], historySnapshot, latestSnapshot, historyBlocked = false, selectedCheckpoint = '';
  let pendingCheckpointDelete = '';
  const preferences = () => globalThis.SubHubPanelPreferences || window.SubHubPanelPreferences;
  const shortcuts = () => globalThis.SubHubKeyboardShortcuts || window.SubHubKeyboardShortcuts;
  const text = (chinese, english) => (globalThis.SubHubI18n || window.SubHubI18n)?.getLang?.() === 'en' ? english : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const say = message => { if (status) status.textContent = message; };
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3 ||
      !['version', 'appearance', 'shortcuts'].every(name => Object.hasOwn(value, name)) || value.version !== 1) return null;
    const appearance = preferences()?.normalize?.(value.appearance), keys = shortcuts()?.normalize?.(value.shortcuts);
    if (!appearance || !keys) return null;
    try {
      return { version: 1, appearance: JSON.parse(JSON.stringify(appearance)), shortcuts: JSON.parse(JSON.stringify(keys)) };
    } catch { return null; }
  }
  function parse(value) {
    if (typeof value !== 'string' || !value.length || value.length > limit) return null;
    try { return normalize(JSON.parse(value)); } catch { return null; }
  }
  function utf8Length(value) {
    let size = 0;
    for (const character of value) {
      const code = character.codePointAt(0);
      size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    }
    return size;
  }
  function parseHistory(raw) {
    if (raw === null) return [];
    if (typeof raw !== 'string' || utf8Length(raw) > historyByteLimit) return null;
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).sort().join(',') !== 'checkpoints,schema,version' ||
          data.schema !== historySchema || data.version !== 1 || !Array.isArray(data.checkpoints) || data.checkpoints.length > historyLimit) return null;
      const checkpoints = [];
      for (const item of data.checkpoints) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'at,backup' ||
            typeof item.at !== 'string' || !Number.isFinite(Date.parse(item.at)) || new Date(item.at).toISOString() !== item.at) return null;
        const backup = normalize(item.backup);
        if (!backup || JSON.stringify(backup) !== JSON.stringify(item.backup)) return null;
        checkpoints.push({ at: item.at, backup });
      }
      return checkpoints;
    } catch { return null; }
  }
  function historyText(checkpoints) {
    return JSON.stringify({ schema: historySchema, version: 1, checkpoints });
  }
  function sameBackup(first, second) { return JSON.stringify(first) === JSON.stringify(second); }
  function readHistory(message = '') {
    try {
      const raw = localStorage.getItem(historyKey), parsed = parseHistory(raw);
      if (!parsed) {
        history = [];
        historySnapshot = raw;
        historyBlocked = true;
        say(text('检查点历史损坏或不可读取；为保护原数据，已禁用历史写入。',
          'Checkpoint history is invalid or unreadable; history writes are disabled to protect the original.'));
        return false;
      }
      history = parsed;
      historySnapshot = raw;
      historyBlocked = false;
      if (message) say(message);
      return true;
    } catch {
      history = [];
      historySnapshot = undefined;
      historyBlocked = true;
      say(text('检查点历史损坏或不可读取；为保护原数据，已禁用历史写入。',
        'Checkpoint history is invalid or unreadable; history writes are disabled to protect the original.'));
      return false;
    }
  }
  function readLatest() {
    try { latestSnapshot = localStorage.getItem(key); return true; }
    catch { latestSnapshot = undefined; say(text('无法读取单份本地备份；可手动粘贴 JSON。', 'Cannot read the local backup. You can paste JSON manually.')); return false; }
  }
  function storageUnchanged() {
    if (!allowed() || historySnapshot === undefined || latestSnapshot === undefined) return false;
    try {
      const historyChanged = localStorage.getItem(historyKey) !== historySnapshot;
      const latestChanged = localStorage.getItem(key) !== latestSnapshot;
      if (historyChanged || latestChanged) {
        selectedCheckpoint = '';
        pendingCheckpointDelete = '';
        if (historyChanged) readHistory();
        if (latestChanged) readLatest();
        renderCheckpoints();
        invalidate();
        say(historyChanged && latestChanged
          ? text('其他标签页更改了本地备份与检查点；已重新读取，请重新预览。', 'Another tab changed the backup and checkpoints; they were reloaded. Preview again.')
          : historyChanged
            ? text('其他标签页更改了检查点历史；已重新读取，请重新预览。', 'Another tab changed checkpoint history; it was reloaded. Preview again.')
            : text('其他标签页更改了最新备份；已重新读取，请重新预览。', 'Another tab changed the latest backup; it was reloaded. Preview again.'));
        return false;
      }
      return true;
    } catch {
      say(text('无法校验本地存档；为保护数据，本次操作未执行。', 'Cannot verify local storage; this operation was not performed to protect your data.'));
      return false;
    }
  }
  async function withStorageLock(operation) {
    const owner = dependencies.epoch?.(), render = generation, request = revision;
    const current = () => allowed() && owner === dependencies.epoch?.() && render === generation && request === revision;
    if (!current()) return false;
    const locks = globalThis.navigator?.locks || window.navigator?.locks;
    if (!locks || typeof locks.request !== 'function') {
      say(text('当前浏览器不支持跨标签安全锁；为避免覆盖，本次本地更改未执行。可复制备份 JSON 手动迁移。',
        'This browser does not support cross-tab storage locks. The local change was not made to avoid overwrites. Copy the backup JSON for manual transfer.'));
      return false;
    }
    try {
      return await locks.request(storageLockName, { mode: 'exclusive' }, () => current() ? operation() : false);
    } catch {
      if (current()) say(text('无法取得本地存储安全锁；为保护其他标签页的数据，本次更改未执行。',
        'Could not acquire the local storage lock. This change was not made to protect data in other tabs.'));
      return false;
    }
  }
  function restoreCheckpointFocus(origin, preferred) {
    const active = document.activeElement;
    if (!origin || !root || root.hidden || root.closest?.('[hidden], [inert], [aria-hidden="true"]') ||
        active && active !== origin && active !== document.body && active !== document.documentElement && active.isConnected !== false) return;
    const target = [preferred, checkpointSelect, saveButton].find(control => control && !control.disabled && !control.hidden);
    target?.focus?.({ preventScroll: true });
  }
  function checkpointDifference(before, after, section) {
    const left = section === 'appearance' ? before.appearance.preferences : before.shortcuts;
    const right = section === 'appearance' ? after.appearance.preferences : after.shortcuts;
    const entries = section === 'appearance'
      ? ['theme', 'density', 'language', 'motion'].map(name => [name, left?.[name], right?.[name]])
      : [['enabled', left?.enabled, right?.enabled], ...['search', 'next', 'previous', 'select', 'all'].map(name => [`keys.${name}`, left?.keys?.[name], right?.keys?.[name]])];
    return entries.filter(([name, first, second]) => first !== second).map(([name, first, second]) => ({ name, first, second }));
  }
  function displayValue(value) {
    if (typeof value === 'boolean') return value ? text('启用', 'On') : text('关闭', 'Off');
    if (value === undefined || value === null) return text('未知', 'Unknown');
    return String(value);
  }
  function renderCheckpoints() {
    if (!checkpointSelect || !checkpointList) return;
    const selected = selectedCheckpoint === '' ? -1 : Number(selectedCheckpoint);
    const active = document.activeElement;
    const activeKind = active?.dataset?.settingsCheckpointControl || '';
    checkpointSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = text('选择本机检查点', 'Choose a local checkpoint');
    checkpointSelect.appendChild(placeholder);
    checkpointList.replaceChildren();
    const live = capture();
    for (const [index, item] of history.entries()) {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = `${item.at} · ${text('检查点', 'Checkpoint')} ${history.length - index}`;
      checkpointSelect.appendChild(option);
      const li = document.createElement('li');
      li.className = 'panel-settings-backup-checkpoint';
      const title = document.createElement('strong'); title.textContent = `${text('检查点', 'Checkpoint')} ${history.length - index}`;
      const timestamp = document.createElement('time'); timestamp.dateTime = item.at; timestamp.textContent = item.at;
      li.append(title, timestamp);
      if (live) {
        const appearanceChanges = checkpointDifference(live, item.backup, 'appearance').length;
        const shortcutChanges = checkpointDifference(live, item.backup, 'shortcuts').length;
        const changeText = text(`外观/语言 ${appearanceChanges} 项 · 快捷键 ${shortcutChanges} 项`,
          `${appearanceChanges} appearance/language · ${shortcutChanges} shortcut changes`);
        const summary = document.createElement('span'); summary.textContent = changeText; li.appendChild(summary);
      }
      const choose = document.createElement('button'); choose.type = 'button'; choose.className = 'btn btn-ghost btn-sm';
      choose.dataset.settingsCheckpointControl = 'choose'; choose.dataset.settingsCheckpointIndex = String(index);
      choose.textContent = text('预览此检查点', 'Preview this checkpoint');
      choose.setAttribute('aria-label', text(`预览 ${item.at} 检查点`, `Preview checkpoint from ${item.at}`));
      choose.disabled = historyBlocked;
      choose.addEventListener('click', () => {
        selectedCheckpoint = String(index); pendingCheckpointDelete = ''; invalidate(); renderCheckpoints();
        checkpointSelect.value = selectedCheckpoint;
        checkpointSelect.focus?.({ preventScroll: true });
      });
      li.appendChild(choose);
      checkpointList.appendChild(li);
    }
    checkpointSelect.value = history.some((_item, index) => String(index) === selectedCheckpoint) ? selectedCheckpoint : '';
    checkpointSelect.disabled = historyBlocked || history.length === 0;
    const selectedEntry = history[selected];
    checkpointPreview.replaceChildren();
    if (!selectedEntry || !live) {
      checkpointSummary.textContent = historyBlocked
        ? text('检查点存档不可用；为保护原数据，恢复和删除已禁用。', 'Checkpoint archive is unavailable; restore and deletion are disabled to protect the original.')
        : history.length ? text('选择检查点查看与当前设置的差异。', 'Choose a checkpoint to compare with current settings.')
          : text('尚无检查点；保存当前设置后会在此保留最多五个版本。', 'No checkpoints yet. Save current settings to keep up to five versions here.');
      checkpointRestore.disabled = checkpointRemove.disabled = true;
    } else {
      const sections = [
        ['appearance', text('外观与语言', 'Appearance and language')],
        ['shortcuts', text('快捷键', 'Keyboard shortcuts')],
      ];
      let totalChanges = 0, selectedChanges = 0;
      for (const [section, title] of sections) {
        const changes = checkpointDifference(live, selectedEntry.backup, section);
        totalChanges += changes.length;
        if (section === 'appearance' ? appearanceChoice.checked : shortcutsChoice.checked) selectedChanges += changes.length;
        const group = document.createElement('li');
        const heading = document.createElement('strong'); heading.textContent = `${title} · ${changes.length} ${text('项差异', 'changes')}`;
        group.appendChild(heading);
        if (!changes.length) {
          const same = document.createElement('span'); same.textContent = text('与当前值一致。', 'Matches current values.'); group.appendChild(same);
        } else {
          const details = document.createElement('ul');
          for (const change of changes) {
            const detail = document.createElement('li');
            detail.textContent = `${change.name}: ${displayValue(change.first)} → ${displayValue(change.second)}`;
            details.appendChild(detail);
          }
          group.appendChild(details);
        }
        checkpointPreview.appendChild(group);
      }
      checkpointSummary.textContent = totalChanges
        ? text(`检查点 ${selectedEntry.at} 与当前设置有 ${totalChanges} 项差异；选择要恢复的分区后预览并确认。`,
          `Checkpoint ${selectedEntry.at} differs from current settings in ${totalChanges} fields. Choose sections, preview, and confirm.`)
        : text('该检查点与当前设置完全一致，无需恢复。', 'This checkpoint matches the current settings; no restore is needed.');
      checkpointRestore.disabled = historyBlocked || selectedChanges === 0;
      checkpointRestore.textContent = pending?.kind === 'checkpoint'
        ? text('确认恢复所选分区', 'Confirm selected-section restore')
        : text('预览并恢复所选分区', 'Preview and restore selected sections');
      checkpointRemove.disabled = historyBlocked;
      checkpointRemove.textContent = pendingCheckpointDelete === `${selectedEntry.at}:${JSON.stringify(selectedEntry.backup)}`
        ? text('再次确认删除检查点', 'Confirm checkpoint deletion') : text('删除所选检查点', 'Delete selected checkpoint');
    }
    if (activeKind === 'choose') {
      const replacement = checkpointList.querySelector?.(`[data-settings-checkpoint-index="${active?.dataset?.settingsCheckpointIndex}"]`);
      replacement?.focus?.({ preventScroll: true });
    } else if (activeKind === 'remove') checkpointRemove?.focus?.({ preventScroll: true });
  }
  function checkpointEntries(current, previous = null) {
    const next = history.map(item => ({ at: item.at, backup: normalize(item.backup) }));
    const timestamp = new Date().toISOString();
    const prepend = backup => {
      if (!backup || (next[0] && sameBackup(next[0].backup, backup))) return;
      next.unshift({ at: timestamp, backup: normalize(backup) });
      next.length = Math.min(next.length, historyLimit);
    };
    prepend(previous);
    prepend(current);
    return next;
  }
  function writeHistoryLocked(next) {
    if (!allowed() || historyBlocked || !storageUnchanged()) return false;
    const serialized = historyText(next);
    if (utf8Length(serialized) > historyByteLimit || !parseHistory(serialized)) {
      say(text('检查点历史超出容量或无效；原存档未更改。', 'Checkpoint history exceeds its limit or is invalid; the original was not changed.'));
      return false;
    }
    try {
      localStorage.setItem(historyKey, serialized);
      history = next;
      historySnapshot = serialized;
      renderCheckpoints();
      return true;
    } catch {
      let preserved = false;
      try { preserved = localStorage.getItem(historyKey) === historySnapshot; } catch { }
      if (preserved) {
        say(text('无法保存检查点；已核实原历史保持不变。', 'Could not save checkpoint; the previous history was verified unchanged.'));
      } else {
        historyBlocked = true;
        historySnapshot = undefined;
        say(text('无法核实检查点写入结果；历史操作已禁用，请刷新并检查本地存档。',
          'Could not verify the checkpoint write. History actions are disabled; refresh and inspect local storage.'));
      }
      renderCheckpoints();
      return false;
    }
  }
  function writeBackupAndHistoryLocked(serialized, next) {
    if (!allowed() || historyBlocked || !storageUnchanged()) return false;
    const archive = historyText(next);
    if (utf8Length(serialized) > limit || utf8Length(archive) > historyByteLimit || !parseHistory(archive)) {
      say(text('备份或检查点超过容量；本机数据未更改。', 'Backup or checkpoint history exceeds its limit; local data was not changed.'));
      return false;
    }
    const oldHistory = historySnapshot;
    try {
      localStorage.setItem(historyKey, archive);
      localStorage.setItem(key, serialized);
      history = next;
      historySnapshot = archive;
      latestSnapshot = serialized;
      renderCheckpoints();
      return true;
    } catch {
      let rolledBack = false;
      try {
        if (oldHistory === null) localStorage.removeItem(historyKey);
        else if (typeof oldHistory === 'string') localStorage.setItem(historyKey, oldHistory);
        rolledBack = localStorage.getItem(historyKey) === oldHistory && localStorage.getItem(key) === latestSnapshot;
      } catch { }
      if (rolledBack) {
        say(text('无法完整保存备份与检查点；已核实历史回滚，原备份与历史保持不变。',
          'Backup and checkpoint were not both saved; rollback was verified and the original backup and history remain unchanged.'));
      } else {
        readLatest();
        historyBlocked = true;
        historySnapshot = undefined;
        say(text('备份与检查点写入未完成且无法核实回滚；历史操作已禁用，请刷新并检查本地存档。',
          'Backup and checkpoint writes did not finish and rollback could not be verified. History actions are disabled; refresh and inspect local storage.'));
      }
      renderCheckpoints();
      return false;
    }
  }
  function invalidate() {
    pending = null; revision++; removeArmed = '';
    if (apply) apply.disabled = true;
    renderCheckpoints();
  }
  function capture() {
    if (!allowed()) return null;
    return normalize({ version: 1, appearance: preferences()?.snapshot?.(), shortcuts: shortcuts()?.snapshot?.() });
  }
  function preview(value) {
    invalidate();
    if (!allowed()) return null;
    const clean = parse(value);
    if (!clean) {
      if (output) { output.textContent = ''; output.tabIndex = -1; }
      say(text('无法预览：仅接受不超过 8192 字符的版本 1 外观与快捷键备份；未知字段或重复快捷键不允许。', 'Cannot preview: use a version 1 appearance and shortcuts backup under 8,192 characters. Unknown fields and duplicate keys are rejected.'));
      return null;
    }
    const current = capture();
    if (!current) {
      say(text('无法读取当前设置；未创建预览。', 'Could not read current settings; no preview was created.'));
      return null;
    }
    pending = { value: clean, current: JSON.stringify(current), owner: dependencies.epoch?.(), kind: 'import', sections: { appearance: true, shortcuts: true } };
    if (output) { output.textContent = JSON.stringify(clean, null, 2); output.tabIndex = 0; }
    if (apply) apply.disabled = false;
    say(text('预览就绪。确认将覆盖此浏览器的外观、语言和五项快捷键；不会修改云端设置。', 'Preview ready. Confirm to replace this browser’s appearance, language and five shortcuts. Cloud settings are not changed.'));
    return clean;
  }
  async function restore() {
    const requested = pending, requestedRevision = revision;
    const origin = requested?.kind === 'checkpoint' && document.activeElement === checkpointRestore ? checkpointRestore : null;
    return withStorageLock(() => {
      if (!allowed() || !requested || pending !== requested || revision !== requestedRevision || requested.owner !== dependencies.epoch?.()) {
        invalidate();
        return false;
      }
      return restoreLocked(requested, origin);
    });
  }
  function restoreLocked(requested, origin) {
    const clean = normalize(requested.value), appearance = preferences(), keys = shortcuts();
    const language = globalThis.SubHubI18n || window.SubHubI18n;
    const sections = requested.sections || { appearance: true, shortcuts: true };
    if (requested.kind === 'checkpoint') {
      if (!storageUnchanged()) { invalidate(); return false; }
      const current = capture();
      if (!current || JSON.stringify(current) !== requested.current ||
          sections.appearance !== appearanceChoice.checked || sections.shortcuts !== shortcutsChoice.checked) {
        invalidate(); renderCheckpoints(); say(text('当前设置或恢复分区已变化；请重新预览。', 'Current settings or restore sections changed; preview again.')); return false;
      }
      const selectedHistoryEntry = history.find(item => `${item.at}:${JSON.stringify(item.backup)}` === pending.checkpointId);
      if (!selectedHistoryEntry) {
        invalidate(); renderCheckpoints(); say(text('所选检查点已不存在；请重新选择。', 'Selected checkpoint no longer exists; choose another checkpoint.')); return false;
      }
      if (!sameBackup(current, selectedHistoryEntry.backup)) {
        const next = checkpointEntries(current);
        if (!writeHistoryLocked(next)) { invalidate(); return false; }
        const refreshedIndex = history.findIndex(item => `${item.at}:${JSON.stringify(item.backup)}` === requested.checkpointId);
        selectedCheckpoint = refreshedIndex < 0 ? '' : String(refreshedIndex);
        renderCheckpoints();
      }
    } else {
      if (!storageUnchanged()) { invalidate(); return false; }
      const current = capture();
      if (!current) { invalidate(); return false; }
      if (JSON.stringify(current) !== requested.current) {
        invalidate();
        say(text('预览后当前设置已变化；为避免覆盖新设置，请重新预览。', 'Current settings changed after preview. Preview again to avoid overwriting newer settings.'));
        return false;
      }
      const latest = parse(latestSnapshot);
      if (latestSnapshot !== null && !latest) {
        invalidate(); say(text('最新本机备份损坏或不受支持；为保护它，未应用导入内容。',
          'The latest local backup is damaged or unsupported; the import was not applied to protect it.')); return false;
      }
      if (!sameBackup(current, requested.value)) {
        const next = checkpointEntries(current, latest);
        if (!writeHistoryLocked(next)) { invalidate(); return false; }
      }
    }
    if (!clean || sections.appearance && (typeof appearance?.previewImport !== 'function' || typeof appearance?.applyImport !== 'function' || typeof language?.setLang !== 'function') ||
      sections.shortcuts && typeof keys?.configure !== 'function') {
      invalidate(); say(text('工具尚未就绪，未应用。请刷新后重新预览。', 'Tools are not ready; nothing applied. Refresh and preview again.')); return false;
    }
    let appearanceApplied = false;
    let shortcutsApplied = false;
    try {
      if (sections.appearance) {
        if (!appearance.previewImport(JSON.stringify(clean.appearance)) || appearance.applyImport() !== true) throw new Error('appearance');
        appearanceApplied = true;
      }
      if (sections.shortcuts) {
        if (keys.configure(clean.shortcuts) !== true) throw new Error('shortcuts');
        shortcutsApplied = true;
      }
      invalidate();
      renderCheckpoints();
      restoreCheckpointFocus(origin, checkpointRestore);
      say(text(`已恢复${appearanceApplied ? '外观与语言' : ''}${appearanceApplied && shortcutsApplied ? '及' : ''}${shortcutsApplied ? '快捷键' : ''}到本浏览器；这不是云端同步。`,
        `Restored ${appearanceApplied ? 'appearance and language' : ''}${appearanceApplied && shortcutsApplied ? ' and ' : ''}${shortcutsApplied ? 'shortcuts' : ''} in this browser; this is not cloud sync.`));
      return true;
    } catch {
      invalidate();
      renderCheckpoints();
      restoreCheckpointFocus(origin, checkpointRestore);
      say(appearanceApplied ? text('外观已应用，但快捷键未完成。应用前检查点已保存；请检查快捷键区域。', 'Appearance applied, but shortcuts did not finish. A pre-restore checkpoint was saved; check shortcuts.')
        : shortcutsApplied ? text('快捷键已应用，但其他所选分区未完成。请检查并重新预览。', 'Shortcuts were applied, but another selected section did not finish. Review and preview again.')
          : text('应用未完成；检查点仍保留。请检查设置后重新预览。', 'Restore did not finish; the checkpoint remains available. Review settings and preview again.'));
      return false;
    }
  }
  function previewSelectedCheckpoint() {
    invalidate();
    pendingCheckpointDelete = '';
    if (!storageUnchanged()) { renderCheckpoints(); return false; }
    const index = selectedCheckpoint === '' ? -1 : Number(selectedCheckpoint), item = history[index], current = capture();
    if (!item || !current) {
      say(text('请选择有效的本机检查点。', 'Choose a valid local checkpoint.'));
      renderCheckpoints();
      return false;
    }
    const sections = { appearance: appearanceChoice.checked === true, shortcuts: shortcutsChoice.checked === true };
    if (!sections.appearance && !sections.shortcuts) {
      say(text('至少选择一个要恢复的分区。', 'Select at least one section to restore.'));
      renderCheckpoints();
      return false;
    }
    const selectedChanges = (sections.appearance ? checkpointDifference(current, item.backup, 'appearance').length : 0) +
      (sections.shortcuts ? checkpointDifference(current, item.backup, 'shortcuts').length : 0);
    if (!selectedChanges) {
      say(text('所选分区与当前设置一致，无需恢复。', 'Selected sections match current settings; no restore is needed.'));
      renderCheckpoints();
      return false;
    }
    const target = normalize({ version: 1,
      appearance: sections.appearance ? item.backup.appearance : current.appearance,
      shortcuts: sections.shortcuts ? item.backup.shortcuts : current.shortcuts });
    if (!target) {
      say(text('检查点无法规范化；未应用设置。', 'Checkpoint could not be normalized; nothing was applied.'));
      return false;
    }
    pending = { value: target, owner: dependencies.epoch?.(), kind: 'checkpoint', sections,
      current: JSON.stringify(current), checkpointId: `${item.at}:${JSON.stringify(item.backup)}` };
    output.textContent = JSON.stringify(target, null, 2); output.tabIndex = 0;
    checkpointRestore.disabled = false;
    checkpointRestore.textContent = text('确认恢复所选分区', 'Confirm selected-section restore');
    say(text(`已预览 ${item.at} 检查点；只恢复所选分区，应用前会再保存当前检查点。`,
      `Previewing checkpoint ${item.at}; only selected sections are restored and the current state is checkpointed first.`));
    return true;
  }
  async function deleteSelectedCheckpoint() {
    const origin = document.activeElement === checkpointRemove ? checkpointRemove : null;
    return withStorageLock(() => deleteSelectedCheckpointLocked(origin));
  }
  function deleteSelectedCheckpointLocked(origin) {
    if (!storageUnchanged()) { renderCheckpoints(); return false; }
    const index = selectedCheckpoint === '' ? -1 : Number(selectedCheckpoint), item = history[index];
    if (!item) { say(text('请先选择要删除的检查点。', 'Choose a checkpoint to delete first.')); return false; }
    const signature = `${item.at}:${JSON.stringify(item.backup)}`;
    if (pendingCheckpointDelete !== signature) {
      pendingCheckpointDelete = signature;
      checkpointRemove.textContent = text('再次确认删除检查点', 'Confirm checkpoint deletion');
      say(text(`将删除 ${item.at} 的本机检查点；最新单份备份不受影响。再次确认前不会写入。`,
        `The local checkpoint from ${item.at} will be removed; the latest standalone backup is unaffected. Nothing is written until confirmed again.`));
      return false;
    }
    const next = history.filter((_entry, entryIndex) => entryIndex !== index);
    if (!writeHistoryLocked(next)) return false;
    selectedCheckpoint = '';
    pendingCheckpointDelete = '';
    invalidate();
    renderCheckpoints();
    restoreCheckpointFocus(origin, checkpointSelect);
    say(text('所选检查点已删除；其他检查点和最新备份保持不变。', 'Selected checkpoint deleted; other checkpoints and the latest backup remain.'));
    return true;
  }
  async function saveLocal() {
    invalidate();
    return withStorageLock(() => {
      if (!storageUnchanged()) return false;
      if (latestSnapshot !== null && !parse(latestSnapshot)) {
        say(text('最新本机备份损坏或不受支持；为保护它，未覆盖。可导出当前设置或先手动处理存档。',
          'The latest local backup is damaged or unsupported; it was not replaced. Export current settings or resolve the archive manually.'));
        return false;
      }
      const value = capture();
      if (!value) { say(text('无法读取偏好，请刷新后重试。', 'Cannot read preferences. Refresh and retry.')); return false; }
      const serialized = JSON.stringify(value, null, 2);
      if (output) { output.textContent = serialized; output.tabIndex = 0; }
      const previous = parse(latestSnapshot);
      const next = checkpointEntries(value, previous);
      if (!writeBackupAndHistoryLocked(serialized, next)) return false;
      say(text(`已保存本地备份，并保留 ${history.length} 个有限检查点；不自动更新或上传。`,
        `Saved the local backup and kept ${history.length} bounded checkpoints; nothing is automatically updated or uploaded.`)); return true;
    });
  }
  function loadLocal() {
    if (!allowed()) return null;
    try {
      const value = localStorage.getItem(key);
      latestSnapshot = value;
      if (!value) { invalidate(); say(text('此浏览器尚无备份，请先保存当前设置。', 'No backup in this browser. Save current settings first.')); return null; }
      if (input) input.value = value.length <= limit ? value : '';
      return preview(value);
    } catch { invalidate(); say(text('无法读取本地存储，可粘贴已有备份预览。', 'Cannot read local storage. Paste an existing backup to preview.')); return null; }
  }
  async function clearLocal() {
    if (!allowed()) return false;
    return withStorageLock(() => {
      const signature = JSON.stringify({ latest: latestSnapshot, history: historySnapshot });
      if (!removeArmed) {
        if (!storageUnchanged()) return false;
        invalidate(); removeArmed = signature;
        say(text('再次点击“删除本地备份”确认。仅删除备份，不重置当前设置。', 'Click “Delete local backup” again to confirm. Current settings will not be reset.')); return false;
      }
      if (!storageUnchanged() || signature !== removeArmed) {
        removeArmed = '';
        say(text('本地存档已变化，已取消删除；请重新预览后再确认。', 'Local storage changed; deletion was cancelled. Review it before confirming again.'));
        return false;
      }
      invalidate();
      const previousLatest = latestSnapshot, previousHistory = historySnapshot;
      try {
        localStorage.removeItem(key);
        localStorage.removeItem(historyKey);
        latestSnapshot = null; historySnapshot = null; history = []; historyBlocked = false;
        selectedCheckpoint = ''; renderCheckpoints();
        say(text('本地最新备份与检查点均已删除，当前设置保持不变。', 'Local backup and checkpoints deleted. Current settings are unchanged.')); return true;
      } catch {
        try {
          if (previousLatest === null) localStorage.removeItem(key);
          else if (typeof previousLatest === 'string') localStorage.setItem(key, previousLatest);
          if (previousHistory === null) localStorage.removeItem(historyKey);
          else if (typeof previousHistory === 'string') localStorage.setItem(historyKey, previousHistory);
        } catch { }
        readLatest(); readHistory(); renderCheckpoints();
        say(text('删除未完整完成；请检查浏览器存储权限。当前设置保持不变。', 'Deletion did not finish; check browser storage permissions. Current settings are unchanged.')); return false;
      }
    });
  }
  async function copy() {
    invalidate();
    const value = capture();
    if (!value) return false;
    const serialized = JSON.stringify(value, null, 2), owner = dependencies.epoch?.(), render = generation, request = revision;
    if (output) { output.textContent = serialized; output.tabIndex = 0; }
    const current = () => allowed() && owner === dependencies.epoch?.() && render === generation && request === revision;
    try {
      if (typeof dependencies.copyText !== 'function' || await dependencies.copyText(serialized) === false) throw new Error('copy');
      if (current()) say(text('已复制当前设置。可在另一浏览器粘贴、预览并确认应用。', 'Current settings copied. Paste, preview and confirm in another browser.')); return true;
    } catch { if (current()) say(text('复制未完成，请选中下方 JSON 手动复制。', 'Copy did not finish. Select the JSON below and copy manually.')); return false; }
  }
  function clear() {
    generation++; invalidate();
    if (input) input.value = '';
    if (output) { output.textContent = ''; output.tabIndex = -1; }
    if (root) { root.replaceChildren(); root.hidden = true; root.remove(); }
    root = input = output = status = apply = saveButton = null;
    checkpointSelect = checkpointList = checkpointPreview = checkpointSummary = null;
    checkpointRestore = checkpointRemove = checkpointStatus = null;
    appearanceChoice = shortcutsChoice = null;
    history = []; historySnapshot = latestSnapshot = undefined; historyBlocked = false; selectedCheckpoint = '';
    pendingCheckpointDelete = '';
  }
  function mount(parent) {
    clear();
    if (!parent || !allowed()) return null;
    const owner = dependencies.epoch?.(), render = generation;
    const create = (tag, value) => { const element = document.createElement(tag); if (value) element.textContent = value; return element; };
    root = create('section'); root.className = 'panel-settings-backup'; root.setAttribute('aria-label', text('设置本地备份', 'Local settings backup'));
    root.append(create('h3', text('设置备份与手动迁移', 'Settings backup and manual transfer')), create('p', text('仅备份外观、语言及自定义快捷键。一份浏览器本地快照，不含账号、节点、凭证或云端配置；不会自动同步。保存会覆盖旧备份。', 'Only appearance, language and custom shortcuts. One browser-local snapshot; no accounts, nodes, credentials or cloud configuration. No automatic sync. Saving replaces the old backup.')));
    const actions = create('div'); actions.className = 'panel-settings-backup-actions';
    function action(label, callback) {
      const button = create('button', label); button.type = 'button'; button.className = 'btn';
      button.addEventListener('click', () => { if (allowed() && owner === dependencies.epoch?.() && render === generation) return callback(); }); actions.appendChild(button); return button;
    }
    saveButton = action(text('保存当前设置到本地', 'Save current settings locally'), saveLocal);
    action(text('预览本地备份', 'Preview local backup'), loadLocal);
    action(text('复制当前设置', 'Copy current settings'), copy);
    action(text('删除本地备份', 'Delete local backup'), clearLocal);
    const label = create('label', text('粘贴备份 JSON（最多 8192 字符）', 'Paste backup JSON (up to 8,192 characters)'));
    input = create('textarea'); input.className = 'input'; input.rows = 5; input.maxLength = limit; input.spellcheck = false;
    input.addEventListener('input', () => { if (owner !== dependencies.epoch?.() || render !== generation || !allowed()) return; invalidate(); output.textContent = ''; output.tabIndex = -1; say(text('内容已更改，请重新预览。', 'Content changed. Preview again.')); }); label.appendChild(input);
    action(text('预览粘贴内容', 'Preview pasted backup'), () => preview(input.value));
    apply = action(text('确认应用预览', 'Confirm and apply preview'), restore); apply.disabled = true;
    output = create('pre'); output.tabIndex = -1; output.setAttribute('aria-label', text('备份内容预览', 'Backup content preview'));
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    root.append(label, actions, output, status);
    const checkpoints = create('section'); checkpoints.className = 'panel-settings-backup-checkpoints';
    checkpoints.setAttribute('aria-labelledby', 'panelSettingsBackupCheckpointTitle');
    const checkpointTitle = create('h4', text('本机检查点历史', 'Local checkpoint history'));
    checkpointTitle.id = 'panelSettingsBackupCheckpointTitle';
    checkpoints.appendChild(checkpointTitle);
    checkpoints.appendChild(create('p', text('每次保存形成一个本机检查点，保留最近五个。应用检查点前会保存当前状态，便于之后恢复；历史只包含外观、语言和快捷键。',
      'Each save creates a browser-local checkpoint; keep the latest five. The current state is checkpointed before restore so you can recover it later. History contains appearance, language, and shortcuts only.')));
    const historyLabel = create('label', text('选择检查点', 'Choose checkpoint'));
    checkpointSelect = create('select'); checkpointSelect.dataset.settingsCheckpointControl = 'select';
    checkpointSelect.setAttribute('aria-label', text('要比较或恢复的本机检查点', 'Local checkpoint to compare or restore'));
    checkpointSelect.addEventListener('change', () => {
      selectedCheckpoint = checkpointSelect.value;
      pendingCheckpointDelete = '';
      invalidate();
      renderCheckpoints();
      checkpointSelect.focus?.({ preventScroll: true });
    });
    historyLabel.appendChild(checkpointSelect);
    checkpoints.appendChild(historyLabel);
    checkpointStatus = create('p'); checkpointStatus.className = 'panel-settings-backup-checkpoint-status';
    checkpointStatus.setAttribute('role', 'status'); checkpointStatus.setAttribute('aria-live', 'polite'); checkpointStatus.setAttribute('aria-atomic', 'true');
    checkpointList = create('ol'); checkpointList.className = 'panel-settings-backup-checkpoint-list';
    checkpointList.setAttribute('aria-label', text('按保存顺序排列的本机检查点', 'Local checkpoints in saved order'));
    checkpoints.append(checkpointStatus, checkpointList);
    const restoreChoices = create('fieldset'); restoreChoices.className = 'panel-settings-backup-restore-choices';
    const restoreLegend = create('legend', text('选择要恢复的分区', 'Choose sections to restore'));
    restoreChoices.appendChild(restoreLegend);
    appearanceChoice = create('input'); appearanceChoice.type = 'checkbox'; appearanceChoice.checked = true;
    appearanceChoice.dataset.settingsCheckpointSection = 'appearance';
    appearanceChoice.setAttribute('aria-label', text('恢复外观与语言', 'Restore appearance and language'));
    shortcutsChoice = create('input'); shortcutsChoice.type = 'checkbox'; shortcutsChoice.checked = true;
    shortcutsChoice.dataset.settingsCheckpointSection = 'shortcuts';
    shortcutsChoice.setAttribute('aria-label', text('恢复快捷键', 'Restore keyboard shortcuts'));
    for (const [control, caption] of [[appearanceChoice, text('外观与语言', 'Appearance and language')], [shortcutsChoice, text('快捷键', 'Keyboard shortcuts')]]) {
      const choiceLabel = create('label'); choiceLabel.append(control, create('span', caption)); restoreChoices.appendChild(choiceLabel);
      control.addEventListener('change', () => { invalidate(); pendingCheckpointDelete = ''; renderCheckpoints(); control.focus?.({ preventScroll: true }); });
    }
    checkpointSummary = create('p'); checkpointSummary.className = 'panel-settings-backup-checkpoint-summary';
    checkpointSummary.setAttribute('role', 'status'); checkpointSummary.setAttribute('aria-live', 'polite'); checkpointSummary.setAttribute('aria-atomic', 'true');
    checkpointPreview = create('ol'); checkpointPreview.className = 'panel-settings-backup-diff';
    checkpointPreview.setAttribute('aria-label', text('当前设置与所选检查点的字段差异', 'Field differences between current settings and checkpoint'));
    const checkpointActions = create('div'); checkpointActions.className = 'panel-settings-backup-actions';
    function checkpointAction(labelText, callback, kind) {
      const control = create('button', labelText); control.type = 'button'; control.className = 'btn';
      control.dataset.settingsCheckpointControl = kind;
      control.addEventListener('click', () => { if (allowed() && owner === dependencies.epoch?.() && render === generation) return callback(); });
      checkpointActions.appendChild(control); return control;
    }
    checkpointRestore = checkpointAction(text('预览并恢复所选分区', 'Preview and restore selected sections'), () =>
      pending?.kind === 'checkpoint' ? restore() : previewSelectedCheckpoint(), 'restore');
    checkpointRestore.disabled = true;
    checkpointRemove = checkpointAction(text('删除所选检查点', 'Delete selected checkpoint'), deleteSelectedCheckpoint, 'remove');
    checkpointRemove.disabled = true;
    checkpoints.append(restoreChoices, checkpointSummary, checkpointPreview, checkpointActions);
    root.appendChild(checkpoints);
    parent.appendChild(root);
    readHistory(); readLatest(); renderCheckpoints();
    if (historyBlocked) checkpointStatus.textContent = text('历史存档无效或不可读取；原始数据保留，历史写操作已禁用。',
      'The history archive is invalid or unreadable; original data is retained and history writes are disabled.');
    return root;
  }
  globalThis.SubHubPanelSettingsBackup = Object.freeze({ bind(value) { dependencies = value || {}; }, mount, clear, normalize, capture, preview, restore, saveLocal, loadLocal, clearLocal, copy });
})();
