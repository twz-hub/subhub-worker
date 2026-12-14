'use strict';

(() => {
  let dependencies = {};
  let mask = null;
  let closeButton = null;
  let trigger = null;
  let origin = null;
  let owner = null;
  let managed = false;
  const defaults = Object.freeze({ search: '/', next: 'j', previous: 'k', select: 'x', all: 'a' });
  const names = { search: '聚焦搜索', next: '下一个节点', previous: '上一个节点', select: '切换当前选择', all: '全选已渲染节点' };
  const storageKey = 'subhub_shortcuts_v1';
  let preferences = { enabled: true, keys: { ...defaults } }, persisted = true, settings = null, helpBody = null, helpTitle = null;
  let recording = null;
  let actionStatus = null;
  const copy = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'enabled') || !Object.hasOwn(value, 'keys') || typeof value.enabled !== 'boolean' ||
      !value.keys || typeof value.keys !== 'object' || Array.isArray(value.keys) || Object.keys(value.keys).length !== 5 ||
      !Object.keys(defaults).every(action => Object.hasOwn(value.keys, action) && typeof value.keys[action] === 'string' && /^[a-z/]$/.test(value.keys[action])) ||
      new Set(Object.values(value.keys)).size !== 5) return null;
    return { enabled: value.enabled, keys: Object.fromEntries(Object.keys(defaults).map(action => [action, value.keys[action]])) };
  }
  function readPreferences() {
    let stored;
    try { stored = localStorage.getItem(storageKey); } catch { persisted = false; return; }
    let value = null;
    try { value = stored?.length <= 1024 ? normalize(JSON.parse(stored)) : null; } catch {}
    preferences = value || { enabled: true, keys: { ...defaults } };
  }
  function snapshot() { return normalize(preferences); }
  function hasDraft() {
    return !!settings && (settings.enabled.checked !== preferences.enabled ||
      Object.entries(settings.inputs).some(([action, input]) => input.value !== preferences.keys[action]));
  }
  function validateDraft(announce = false) {
    if (!settings) return true;
    const values = Object.fromEntries(Object.keys(defaults).map(action => [action, settings.inputs[action].value]));
    const duplicates = new Map();
    for (const [action, value] of Object.entries(values)) {
      if (!/^[a-z/]$/.test(value)) continue;
      if (!duplicates.has(value)) duplicates.set(value, []);
      duplicates.get(value).push(action);
    }
    const collisions = [...duplicates].filter(([, actions]) => actions.length > 1);
    const invalidKeys = Object.entries(values).filter(([, value]) => !/^[a-z/]$/.test(value));
    const valid = collisions.length === 0 && invalidKeys.length === 0;
    for (const [action, input] of Object.entries(settings.inputs)) {
      input.setAttribute('aria-invalid', String(invalidKeys.some(([key]) => key === action) || collisions.some(([, actions]) => actions.includes(action))));
    }
    settings.save.disabled = !valid;
    if (announce) {
      if (collisions.length) {
        const [key, actions] = collisions[0];
        const captions = actions.map(action => copy(names[action], ({ '聚焦搜索': 'Focus search', '下一个节点': 'Next node', '上一个节点': 'Previous node', '切换当前选择': 'Toggle selection', '全选已渲染节点': 'Select rendered nodes' })[names[action]]));
        settings.feedback.textContent = copy(`按键“${key}”重复分配给${captions.join('、')}。请使用不同按键。`, `Key “${key}” is assigned more than once (${captions.join(', ')}). Choose distinct keys.`);
      } else if (invalidKeys.length) settings.feedback.textContent = copy('只支持未组合的小写字母或 /；数字、方向键、?、Tab、Esc 和组合键保留。', 'Use unmodified lowercase letters or /. Numbers, arrows, ?, Tab, Escape, and modified keys are reserved.');
      else settings.feedback.textContent = copy('快捷键草稿无冲突；点击“应用快捷键”保存。', 'Shortcut draft has no conflicts. Select Apply shortcuts to save.');
    }
    return valid;
  }
  function renderPreferences(syncInputs = true) {
    if (trigger) trigger.textContent = copy('快捷键 ?', 'Shortcuts ?');
    if (helpTitle) helpTitle.textContent = copy('键盘快捷键', 'Keyboard shortcuts');
    if (closeButton) closeButton.textContent = copy('关闭帮助', 'Close help');
    if (helpBody) helpBody.textContent = copy(
      (preferences.enabled ? '节点工作区：' + Object.entries(names).map(([action, name]) => preferences.keys[action] + ' ' + name).join('；') + '；↑ / ↓ 移动，Home / End 跳到首尾。' : '节点操作快捷键已关闭。') + ' ? 显示帮助；Esc 关闭帮助。全选仅包含当前已渲染节点。输入框、组合输入、修饰键与其他弹窗中暂停。不会删除、测活或提交变更。',
      (preferences.enabled ? 'Node workspace: ' + Object.entries(names).map(([action, name]) => preferences.keys[action] + ' ' + ({ '聚焦搜索': 'Focus search', '下一个节点': 'Next node', '上一个节点': 'Previous node', '切换当前选择': 'Toggle selection', '全选已渲染节点': 'Select rendered nodes' })[name]).join('; ') + '; ↑ / ↓ move, Home / End jump to the first or last item.' : 'Node shortcuts are disabled.') + ' ? opens help; Esc closes it. Select-all is limited to rendered nodes. Pauses in editable fields, composition, modifiers and other dialogs. Never deletes, probes or submits changes.');
    if (!settings) return;
    if (syncInputs) {
      settings.enabled.checked = preferences.enabled;
      for (const action of Object.keys(defaults)) settings.inputs[action].value = preferences.keys[action];
    }
    for (const action of Object.keys(defaults)) {
      settings.recordButtons[action].setAttribute('aria-pressed', String(recording?.action === action));
      settings.recordButtons[action].textContent = recording?.action === action
        ? copy('按 Esc 取消；输入单键', 'Press Esc to cancel; type one key')
        : copy('录制按键', 'Record key');
    }
    settings.title.textContent = copy('自定义节点快捷键', 'Customize keyboard shortcuts');
    settings.note.textContent = copy('只支持五个不同的小写字母或 /；? 帮助、方向键、数字页面导航、Esc、Tab 和 Ctrl/Meta+K 保留。录制按键需显式开始，只捕获单键。', 'Use five distinct lowercase letters or /. ?, arrows, number navigation, Esc, Tab and Ctrl/Meta+K are reserved. Explicitly start recording; only one key is captured.');
    settings.enabledText.textContent = copy('启用节点操作快捷键', 'Enable node shortcuts');
    settings.labels.forEach(([action, caption]) => {
      const translated = copy(names[action], ({ '聚焦搜索': 'Focus search', '下一个节点': 'Next node', '上一个节点': 'Previous node', '切换当前选择': 'Toggle selection', '全选已渲染节点': 'Select rendered nodes' })[names[action]]);
      caption.firstChild && (caption.firstChild.textContent = translated);
      settings.inputs[action].setAttribute('aria-label', translated);
      settings.recordButtons[action].setAttribute('aria-label', copy('录制“' + names[action] + '”快捷键', 'Record shortcut for ' + translated));
    });
    settings.save.textContent = copy('应用快捷键', 'Apply shortcuts'); settings.reset.textContent = copy('恢复默认快捷键', 'Restore defaults');
    settings.feedback.textContent = recording
      ? copy('录制仅在显式点击后进行；仅支持未组合的小写字母或 /。不会记录输入框内容。', 'Recording starts only after an explicit click. Unmodified lowercase letters or / only; text-field input is never recorded.')
      : persisted ? copy('快捷键偏好仅保存在当前浏览器，不包含账号或节点数据。', 'Shortcut preferences are stored only in this browser; no account or node data is included.')
        : copy('浏览器无法保存快捷键；本页仍可使用，刷新后可能恢复默认。', 'Shortcuts work on this page, but storage is unavailable and settings may reset after reload.');
    validateDraft();
    globalThis.SubHubSettingsBrowser?.changes();
  }
  function configure(value) {
    cancelRecording();
    const clean = normalize(value);
    if (!clean) {
      if (settings) settings.feedback.textContent = copy('未应用：请为五个操作设置不同的小写字母或 /。数字、方向键、?、Tab、Esc 和组合键保留。', 'Not applied: assign five distinct lowercase letters or /. Numbers, arrows, ?, Tab, Escape, and modified keys are reserved.');
      return false;
    }
    preferences = clean;
    try { localStorage.setItem(storageKey, JSON.stringify(clean)); persisted = true; } catch { persisted = false; }
    renderPreferences();
    if (settings) settings.feedback.textContent = persisted
      ? copy('快捷键已应用并保存在此浏览器。', 'Shortcuts applied and saved in this browser.')
      : copy('快捷键已在本页应用，但浏览器无法保存；刷新后可能恢复默认。', 'Shortcuts applied for this page, but the browser could not save them; they may reset after reload.');
    dependencies.onChange?.();
    return true;
  }
  const background = new Map();
  const session = () => dependencies.getSession?.() || {};
  const allowed = () => session().admin === true;
  const visible = node => !!node && !node.hidden && !node.closest?.('[hidden]') && node.getClientRects().length > 0;
  const editing = target => !!target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
  const blocked = () => Array.from(document.querySelectorAll('[role="dialog"], .modal-mask')).some(node => node !== mask && !mask?.contains(node) && visible(node));
  const rows = () => Array.from(document.querySelectorAll('#nodeList .node-row')).filter(visible);

  function close(restore = true) {
    if (!mask) return;
    const sameOwner = owner === session().epoch && allowed();
    mask.hidden = true;
    if (!restore || !sameOwner) owner = null;
    if (managed) dependencies.closeDialogFocus?.(mask);
    for (const [node, inert] of background) node.inert = inert;
    background.clear();
    trigger?.setAttribute('aria-expanded', 'false');
    if (!managed && restore && sameOwner && visible(origin)) origin.focus();
    managed = false;
    owner = null;
    origin = null;
  }

  function open() {
    if (!allowed() || blocked() || !mask || !mask.hidden) return;
    origin = document.activeElement;
    owner = session().epoch;
    mask.hidden = false;
    trigger?.setAttribute('aria-expanded', 'true');
    managed = typeof dependencies.openDialogFocus === 'function' && typeof dependencies.closeDialogFocus === 'function';
    if (managed) {
      const previous = origin, capturedOwner = owner;
      const safeOrigin = {
        get isConnected() { return allowed() && owner === capturedOwner && session().epoch === capturedOwner && visible(previous); },
        closest: selector => previous?.closest?.(selector),
        focus: () => previous?.focus(),
      };
      dependencies.openDialogFocus(mask, closeButton, safeOrigin, () => close());
    } else {
      for (const node of document.body.children) {
        if (node === mask) continue;
        background.set(node, node.inert);
        node.inert = true;
      }
      closeButton.focus();
    }
  }

  function keydown(event) {
    if (recording) {
      if (!allowed() || recording.owner !== session().epoch) { cancelRecording(); return; }
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.(); cancelRecording();
        if (settings) settings.feedback.textContent = copy('已取消录制，原快捷键未变。', 'Recording cancelled; the existing shortcut is unchanged.');
        return;
      }
      if (event.key === 'Tab') { cancelRecording(); return; }
      if (event.target !== recording.button || document.activeElement !== recording.button || editing(event.target)) {
        cancelRecording(); return;
      }
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
        if (settings) settings.feedback.textContent = copy('组合键不会被录制；当前录制保持开启。', 'Modified shortcuts are not recorded; recording remains active.');
        return;
      }
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.();
      if (event.repeat || !/^[a-z/]$/.test(event.key)) {
        if (settings) settings.feedback.textContent = copy('未录制：只接受未组合的小写字母或 /；Esc 取消。', 'Not recorded: use an unmodified lowercase letter or /; Esc cancels.');
        return;
      }
      const conflict = Object.entries(settings.inputs).find(([action, input]) => action !== recording.action && input.value === event.key);
      if (conflict) {
        if (settings) settings.feedback.textContent = copy('此按键已分配给“' + names[conflict[0]] + '”；请录制其他按键。', 'This key is already assigned to “' + conflict[0] + '”; record a different key.');
        return;
      }
      settings.inputs[recording.action].value = event.key;
      validateDraft();
      globalThis.SubHubSettingsBrowser?.changes();
      const action = recording.action;
      cancelRecording();
      if (settings) settings.feedback.textContent = copy('已录入“' + names[action] + '”按键草稿；点击“应用快捷键”保存。', 'Shortcut draft recorded for “' + action + '”. Select Apply shortcuts to save.');
      return;
    }
    if (mask && !mask.hidden) {
      if (!allowed() || owner !== session().epoch) { close(false); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === 'Tab') { event.preventDefault(); closeButton.focus(); }
      return;
    }
    if (!allowed() || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || editing(event.target) || blocked()) return;
    if (event.key === '?') { event.preventDefault(); open(); return; }
    if (!preferences.enabled || event.shiftKey || dependencies.isNodePage?.() !== true) return;
    if (event.key === preferences.keys.search) {
      const search = document.getElementById('nodeSearch');
      if (visible(search)) { event.preventDefault(); search.focus(); announce('已聚焦节点搜索。', 'Node search focused.'); }
      return;
    }
    const list = rows();
    if (!list.length) return;
    const current = document.activeElement?.closest?.('.node-row');
    const index = list.indexOf(current);
    if (event.key === 'Home' || event.key === 'End') {
      const next = event.key === 'Home' ? 0 : list.length - 1;
      const button = list[next].querySelector('.node-name');
      if (button) { event.preventDefault(); button.focus(); announce('已聚焦第 ' + (next + 1) + ' 个当前显示节点。', 'Focused visible node ' + (next + 1) + '.'); }
      return;
    }
    if (['ArrowDown', 'ArrowUp', preferences.keys.next, preferences.keys.previous].includes(event.key)) {
      const step = ['ArrowDown', preferences.keys.next].includes(event.key) ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, index + step));
      const button = list[next].querySelector('.node-name');
      if (button) { event.preventDefault(); button.focus(); announce('已聚焦第 ' + (next + 1) + ' 个当前显示节点。', 'Focused visible node ' + (next + 1) + '.'); }
    } else if (event.key === preferences.keys.select && index >= 0) {
      const checkbox = current.querySelector('[data-check]');
      if (checkbox && !checkbox.disabled) { event.preventDefault(); checkbox.click(); announce(checkbox.checked ? '已选择节点。' : '已取消选择节点。', checkbox.checked ? 'Node selected.' : 'Node selection cleared.'); }
    } else if (event.key === preferences.keys.all) {
      const boxes = list.map(row => row.querySelector('[data-check]')).filter(box => box && !box.disabled);
      if (!boxes.length) return;
      const checked = !boxes.every(box => box.checked);
      event.preventDefault();
      for (const box of boxes) if (box.checked !== checked) box.click();
      announce(checked ? '已选择当前显示的 ' + boxes.length + ' 个节点。' : '已取消当前显示节点的选择。', checked ? 'Selected ' + boxes.length + ' visible nodes.' : 'Cleared visible node selection.');
    }
  }

  function announce(chinese, english) {
    if (actionStatus) actionStatus.textContent = copy(chinese, english);
  }

  function cancelRecording() {
    if (!recording) return;
    const previous = recording;
    recording = null;
    previous.button?.setAttribute('aria-pressed', 'false');
    if (settings) settings.recordButtons[previous.action].textContent = copy('录制按键', 'Record key');
  }

  function mountSettings(parent) {
    if (!parent || settings) return null;
    const root = document.createElement('section'); root.className = 'keyboard-settings';
    const title = document.createElement('h3'); title.textContent = copy('自定义节点快捷键', 'Customize keyboard shortcuts');
    const note = document.createElement('p'); note.textContent = copy('只支持五个不同的小写字母或 /；? 帮助、方向键、数字页面导航、Esc、Tab 和 Ctrl/Meta+K 保留。录制按键需显式开始，只捕获单键。', 'Use five distinct lowercase letters or /. ?, arrows, number navigation, Esc, Tab and Ctrl/Meta+K are reserved. Explicitly start recording; only one key is captured.');
    const enabledLabel = document.createElement('label'), enabled = document.createElement('input'); enabled.type = 'checkbox';
    const enabledText = document.createElement('span'); enabledText.textContent = copy('启用节点操作快捷键', 'Enable node shortcuts'); enabledLabel.append(enabled, enabledText);
    const fields = document.createElement('div'); fields.className = 'keyboard-settings-fields';
    const inputs = {}, recordButtons = {}, labels = [];
    for (const [action, name] of Object.entries(names)) {
      const field = document.createElement('div'), caption = document.createElement('label'), input = document.createElement('input');
      field.className = 'keyboard-shortcut-setting'; caption.textContent = copy(name, ({ '聚焦搜索': 'Focus search', '下一个节点': 'Next node', '上一个节点': 'Previous node', '切换当前选择': 'Toggle selection', '全选已渲染节点': 'Select rendered nodes' })[name]);
      input.type = 'text'; input.maxLength = 1; input.className = 'input'; input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('aria-label', copy(name, caption.textContent));
      input.addEventListener('input', () => validateDraft(true));
      caption.appendChild(input);
      labels.push([action, caption]);
      const recordButton = document.createElement('button'); recordButton.type = 'button'; recordButton.className = 'btn btn-ghost'; recordButton.textContent = copy('录制按键', 'Record key'); recordButton.setAttribute('aria-pressed', 'false');
      recordButton.setAttribute('aria-label', copy('录制“' + name + '”快捷键', 'Record shortcut for ' + caption.textContent));
      recordButton.addEventListener('click', () => {
        if (!allowed()) return;
        cancelRecording(); recording = { action, button: recordButton, owner: session().epoch };
        renderPreferences(false);
        recordButton.focus();
      });
      const controls = document.createElement('div'); controls.className = 'keyboard-shortcut-controls'; controls.append(caption, recordButton); field.appendChild(controls); fields.appendChild(field);
      inputs[action] = input; recordButtons[action] = recordButton;
    }
    const save = document.createElement('button'); save.type = 'button'; save.className = 'btn btn-primary'; save.textContent = copy('应用快捷键', 'Apply shortcuts');
    save.addEventListener('click', () => {
      if (!validateDraft(true)) return;
      configure({ enabled: enabled.checked, keys: Object.fromEntries(Object.keys(defaults).map(action => [action, inputs[action].value])) });
    });
    const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'btn btn-ghost'; reset.textContent = copy('恢复默认快捷键', 'Restore defaults');
    reset.addEventListener('click', () => { cancelRecording(); configure({ enabled: true, keys: { ...defaults } }); });
    const feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    root.append(title, note, enabledLabel, fields, save, reset, feedback); parent.appendChild(root);
    settings = { root, title, note, enabled, enabledText, inputs, recordButtons, labels, save, reset, feedback }; renderPreferences(); return root;
  }

  function mount(parent) {
    if (!parent || mask) return;
    trigger = document.createElement('button');
    trigger.type = 'button'; trigger.className = 'btn btn-ghost btn-sm';
    trigger.textContent = '快捷键 ?'; trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', 'keyboardHelpDialog'); trigger.setAttribute('aria-keyshortcuts', '?');
    trigger.addEventListener('click', open);
    parent.appendChild(trigger);
    mask = document.createElement('div'); mask.hidden = true; mask.className = 'keyboard-help-mask';
    const dialog = document.createElement('section'); dialog.className = 'keyboard-help';
    dialog.id = 'keyboardHelpDialog'; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'keyboardHelpTitle'); dialog.setAttribute('aria-describedby', 'keyboardHelpBody');
    const title = document.createElement('h2'); title.id = 'keyboardHelpTitle'; helpTitle = title; title.textContent = '键盘快捷键';
    const body = document.createElement('p'); body.id = 'keyboardHelpBody'; helpBody = body; renderPreferences();
    actionStatus = document.createElement('p'); actionStatus.className = 'keyboard-action-status';
    actionStatus.setAttribute('role', 'status'); actionStatus.setAttribute('aria-live', 'polite'); actionStatus.setAttribute('aria-atomic', 'true');
    closeButton = document.createElement('button'); closeButton.type = 'button'; closeButton.className = 'btn btn-primary'; closeButton.textContent = '关闭帮助'; closeButton.addEventListener('click', () => close());
    dialog.append(title, body, actionStatus, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    document.addEventListener('keydown', keydown);
    document.addEventListener('focusin', event => {
      if (recording && event.target !== recording.button) cancelRecording();
      if (!mask || mask.hidden) return;
      if (!allowed() || owner !== session().epoch) { close(false); return; }
      if (!mask.contains(event.target)) closeButton.focus();
    });
  }

  readPreferences();
  if (typeof MutationObserver === 'function' && document.documentElement) {
    const languageObserver = new MutationObserver(() => { renderPreferences(false); if (actionStatus) actionStatus.textContent = ''; });
    languageObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  globalThis.addEventListener?.('blur', cancelRecording);
  globalThis.addEventListener?.('storage', event => {
    if (event.key !== null && event.key !== storageKey) return;
    const editingDraft = hasDraft();
    readPreferences();
    renderPreferences(!editingDraft);
    if (editingDraft && !recording) settings.feedback.textContent = copy(
      '其他标签页已更新快捷键。这里保留了你的草稿，点击应用将覆盖最新设置。',
      'Another tab updated the shortcuts. Your draft is preserved. Applying it will replace the latest settings.');
    dependencies.onChange?.();
  });
  globalThis.SubHubKeyboardShortcuts = Object.freeze({ bind(value) { dependencies = value || {}; }, mount, mountSettings, normalize, configure, snapshot, hasDraft, clear() { cancelRecording(); close(false); renderPreferences(); }, open, isOpen: () => !!mask && !mask.hidden });
})();
