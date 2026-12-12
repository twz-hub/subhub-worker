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
  let preferences = { enabled: true, keys: { ...defaults } }, persisted = true, settings = null, helpBody = null;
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
  function renderPreferences() {
    if (helpBody) helpBody.textContent = (preferences.enabled ? '节点工作区：' + Object.entries(names).map(([action, name]) => preferences.keys[action] + ' ' + name).join('；') + '；↑ / ↓ 也可移动。' : '节点操作快捷键已关闭。') + ' ? 显示帮助；Esc 关闭帮助。全选仅包含当前已渲染节点。输入框、组合输入、修饰键与其他弹窗中暂停。不会删除、测活或提交变更。';
    if (!settings) return;
    settings.enabled.checked = preferences.enabled;
    for (const action of Object.keys(defaults)) settings.inputs[action].value = preferences.keys[action];
    settings.feedback.textContent = persisted ? '快捷键偏好仅保存在当前浏览器，不包含账号或节点数据。' : '浏览器无法保存快捷键；本页仍可使用，刷新后可能恢复默认。';
  }
  function configure(value) {
    const clean = normalize(value);
    if (!clean) {
      if (settings) settings.feedback.textContent = '未应用：请为五个操作设置不同的小写字母或 /。数字、方向键、?、Tab、Esc 和组合键保留。';
      return false;
    }
    preferences = clean;
    try { localStorage.setItem(storageKey, JSON.stringify(clean)); persisted = true; } catch { persisted = false; }
    renderPreferences(); return true;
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
      if (visible(search)) { event.preventDefault(); search.focus(); }
      return;
    }
    const list = rows();
    if (!list.length) return;
    const current = document.activeElement?.closest?.('.node-row');
    const index = list.indexOf(current);
    if (['ArrowDown', 'ArrowUp', preferences.keys.next, preferences.keys.previous].includes(event.key)) {
      const step = ['ArrowDown', preferences.keys.next].includes(event.key) ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, index + step));
      const button = list[next].querySelector('.node-name');
      if (button) { event.preventDefault(); button.focus(); }
    } else if (event.key === preferences.keys.select && index >= 0) {
      const checkbox = current.querySelector('[data-check]');
      if (checkbox && !checkbox.disabled) { event.preventDefault(); checkbox.click(); }
    } else if (event.key === preferences.keys.all) {
      const boxes = list.map(row => row.querySelector('[data-check]')).filter(box => box && !box.disabled);
      const checked = !boxes.every(box => box.checked);
      event.preventDefault();
      for (const box of boxes) if (box.checked !== checked) box.click();
    }
  }

  function mountSettings(parent) {
    if (!parent || settings) return null;
    const root = document.createElement('section'); root.className = 'keyboard-settings';
    const title = document.createElement('h3'); title.textContent = '自定义节点快捷键';
    const note = document.createElement('p'); note.textContent = '只支持五个不同的小写字母或 /；? 帮助、方向键、数字页面导航、Esc、Tab 和 Ctrl/Meta+K 保留。';
    const enabledLabel = document.createElement('label'), enabled = document.createElement('input'); enabled.type = 'checkbox';
    const enabledText = document.createElement('span'); enabledText.textContent = '启用节点操作快捷键'; enabledLabel.append(enabled, enabledText);
    const fields = document.createElement('div'); fields.className = 'keyboard-settings-fields';
    const inputs = {};
    for (const [action, name] of Object.entries(names)) {
      const label = document.createElement('label'), caption = document.createElement('span'), input = document.createElement('input');
      caption.textContent = name; input.type = 'text'; input.maxLength = 1; input.className = 'input'; input.autocomplete = 'off'; input.spellcheck = false;
      label.append(caption, input); fields.appendChild(label); inputs[action] = input;
    }
    const save = document.createElement('button'); save.type = 'button'; save.className = 'btn btn-primary'; save.textContent = '应用快捷键';
    save.addEventListener('click', () => configure({ enabled: enabled.checked, keys: Object.fromEntries(Object.keys(defaults).map(action => [action, inputs[action].value])) }));
    const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'btn btn-ghost'; reset.textContent = '恢复默认快捷键';
    reset.addEventListener('click', () => configure({ enabled: true, keys: { ...defaults } }));
    const feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    root.append(title, note, enabledLabel, fields, save, reset, feedback); parent.appendChild(root);
    settings = { root, enabled, inputs, feedback }; renderPreferences(); return root;
  }

  function mount(parent) {
    if (!parent || mask) return;
    trigger = document.createElement('button');
    trigger.type = 'button'; trigger.className = 'btn btn-ghost btn-sm';
    trigger.textContent = '快捷键 ?'; trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', open);
    parent.appendChild(trigger);
    mask = document.createElement('div'); mask.hidden = true; mask.className = 'keyboard-help-mask';
    const dialog = document.createElement('section'); dialog.className = 'keyboard-help';
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'keyboardHelpTitle');
    const title = document.createElement('h2'); title.id = 'keyboardHelpTitle'; title.textContent = '键盘快捷键';
    const body = document.createElement('p'); helpBody = body; renderPreferences();
    closeButton = document.createElement('button'); closeButton.type = 'button'; closeButton.className = 'btn btn-primary'; closeButton.textContent = '关闭帮助'; closeButton.addEventListener('click', () => close());
    dialog.append(title, body, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    document.addEventListener('keydown', keydown);
    document.addEventListener('focusin', event => {
      if (!mask || mask.hidden) return;
      if (!allowed() || owner !== session().epoch) { close(false); return; }
      if (!mask.contains(event.target)) closeButton.focus();
    });
  }

  readPreferences();
  globalThis.addEventListener?.('storage', event => { if (event.key === null || event.key === storageKey) { readPreferences(); renderPreferences(); } });
  globalThis.SubHubKeyboardShortcuts = Object.freeze({ bind(value) { dependencies = value || {}; }, mount, mountSettings, normalize, configure, snapshot, clear() { close(false); }, open, isOpen: () => !!mask && !mask.hidden });
})();
