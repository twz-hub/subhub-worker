'use strict';

(() => {
  const key = 'subhub_panel_backup_v1', limit = 8192;
  let dependencies = {}, root = null, input = null, output = null, status = null, apply = null;
  let pending = null, generation = 0, revision = 0, removeArmed = false;
  const preferences = () => globalThis.SubHubPanelPreferences || window.SubHubPanelPreferences;
  const shortcuts = () => globalThis.SubHubKeyboardShortcuts || window.SubHubKeyboardShortcuts;
  const text = (chinese, english) => (globalThis.SubHubI18n || window.SubHubI18n)?.getLang?.() === 'en' ? english : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const say = message => { if (status) status.textContent = message; };
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3 ||
      !['version', 'appearance', 'shortcuts'].every(name => Object.hasOwn(value, name)) || value.version !== 1) return null;
    const appearance = preferences()?.normalize?.(value.appearance), keys = shortcuts()?.normalize?.(value.shortcuts);
    return appearance && keys ? { version: 1, appearance, shortcuts: keys } : null;
  }
  function parse(value) {
    if (typeof value !== 'string' || !value.length || value.length > limit) return null;
    try { return normalize(JSON.parse(value)); } catch { return null; }
  }
  function invalidate() {
    pending = null; revision++; removeArmed = false;
    if (apply) apply.disabled = true;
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
      if (output) output.textContent = '';
      say(text('无法预览：仅接受不超过 8192 字符的版本 1 外观与快捷键备份；未知字段或重复快捷键不允许。', 'Cannot preview: use a version 1 appearance and shortcuts backup under 8,192 characters. Unknown fields and duplicate keys are rejected.'));
      return null;
    }
    pending = { value: clean, owner: dependencies.epoch?.() };
    if (output) output.textContent = JSON.stringify(clean, null, 2);
    if (apply) apply.disabled = false;
    say(text('预览就绪。确认将覆盖此浏览器的外观、语言和五项快捷键；不会修改云端设置。', 'Preview ready. Confirm to replace this browser’s appearance, language and five shortcuts. Cloud settings are not changed.'));
    return clean;
  }
  function restore() {
    if (!allowed() || !pending || pending.owner !== dependencies.epoch?.()) { invalidate(); return false; }
    const clean = normalize(pending.value), appearance = preferences(), keys = shortcuts();
    const language = globalThis.SubHubI18n || window.SubHubI18n;
    if (!clean || typeof appearance?.previewImport !== 'function' || typeof appearance?.applyImport !== 'function' ||
      typeof keys?.configure !== 'function' || typeof language?.setLang !== 'function') {
      invalidate(); say(text('工具尚未就绪，未应用。请刷新后重新预览。', 'Tools are not ready; nothing applied. Refresh and preview again.')); return false;
    }
    let appearanceApplied = false;
    try {
      if (!appearance.previewImport(JSON.stringify(clean.appearance)) || appearance.applyImport() !== true) throw new Error('appearance');
      appearanceApplied = true;
      if (keys.configure(clean.shortcuts) !== true) throw new Error('shortcuts');
      invalidate();
      say(text('已应用到本浏览器。请查看外观和快捷键区域的持久化提示；这不是云端同步。', 'Applied to this browser. Check appearance and shortcut storage notices; this is not cloud sync.'));
      return true;
    } catch {
      invalidate();
      say(appearanceApplied ? text('外观已应用，但快捷键未完成。请检查快捷键区域后重新预览；未修改云端。', 'Appearance applied, but shortcuts did not finish. Check shortcuts and preview again; cloud data is unchanged.') : text('应用未完成，请检查外观区域并重新预览。', 'Application did not finish. Check appearance settings and preview again.'));
      return false;
    }
  }
  function saveLocal() {
    invalidate();
    const value = capture();
    if (!value) { say(text('无法读取偏好，请刷新后重试。', 'Cannot read preferences. Refresh and retry.')); return false; }
    const serialized = JSON.stringify(value, null, 2);
    if (output) output.textContent = serialized;
    try {
      localStorage.setItem(key, serialized);
      say(text('已覆盖当前浏览器的一份本地备份；不会自动更新，也不会上传。', 'Replaced this browser’s single local backup. It is not automatically updated or uploaded.')); return true;
    } catch {
      say(text('本地存储不可用。下方 JSON 仍可手动复制保存。', 'Local storage is unavailable. Manually copy and save the JSON below.')); return false;
    }
  }
  function loadLocal() {
    if (!allowed()) return null;
    try {
      const value = localStorage.getItem(key);
      if (!value) { invalidate(); say(text('此浏览器尚无备份，请先保存当前设置。', 'No backup in this browser. Save current settings first.')); return null; }
      if (input) input.value = value.length <= limit ? value : '';
      return preview(value);
    } catch { invalidate(); say(text('无法读取本地存储，可粘贴已有备份预览。', 'Cannot read local storage. Paste an existing backup to preview.')); return null; }
  }
  function clearLocal() {
    if (!allowed()) return false;
    if (!removeArmed) {
      invalidate(); removeArmed = true;
      say(text('再次点击“删除本地备份”确认。仅删除备份，不重置当前设置。', 'Click “Delete local backup” again to confirm. Current settings will not be reset.')); return false;
    }
    invalidate();
    try { localStorage.removeItem(key); say(text('本地备份已删除，当前设置保持不变。', 'Local backup deleted. Current settings are unchanged.')); return true; }
    catch { say(text('删除失败：浏览器不允许访问本地存储，请检查权限后重试。', 'Deletion failed: local storage access is blocked. Check browser permissions and retry.')); return false; }
  }
  async function copy() {
    invalidate();
    const value = capture();
    if (!value) return false;
    const serialized = JSON.stringify(value, null, 2), owner = dependencies.epoch?.(), render = generation, request = revision;
    if (output) output.textContent = serialized;
    const current = () => allowed() && owner === dependencies.epoch?.() && render === generation && request === revision;
    try {
      if (typeof dependencies.copyText !== 'function' || await dependencies.copyText(serialized) === false) throw new Error('copy');
      if (current()) say(text('已复制当前设置。可在另一浏览器粘贴、预览并确认应用。', 'Current settings copied. Paste, preview and confirm in another browser.')); return true;
    } catch { if (current()) say(text('复制未完成，请选中下方 JSON 手动复制。', 'Copy did not finish. Select the JSON below and copy manually.')); return false; }
  }
  function clear() {
    generation++; invalidate();
    if (input) input.value = '';
    if (output) output.textContent = '';
    if (root) { root.replaceChildren(); root.hidden = true; root.remove(); }
    root = input = output = status = apply = null;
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
      button.addEventListener('click', () => { if (allowed() && owner === dependencies.epoch?.() && render === generation) callback(); }); actions.appendChild(button); return button;
    }
    action(text('保存当前设置到本地', 'Save current settings locally'), saveLocal);
    action(text('预览本地备份', 'Preview local backup'), loadLocal);
    action(text('复制当前设置', 'Copy current settings'), copy);
    action(text('删除本地备份', 'Delete local backup'), clearLocal);
    const label = create('label', text('粘贴备份 JSON（最多 8192 字符）', 'Paste backup JSON (up to 8,192 characters)'));
    input = create('textarea'); input.className = 'input'; input.rows = 5; input.maxLength = limit; input.spellcheck = false;
    input.addEventListener('input', () => { if (owner !== dependencies.epoch?.() || render !== generation || !allowed()) return; invalidate(); output.textContent = ''; say(text('内容已更改，请重新预览。', 'Content changed. Preview again.')); }); label.appendChild(input);
    action(text('预览粘贴内容', 'Preview pasted backup'), () => preview(input.value));
    apply = action(text('确认应用预览', 'Confirm and apply preview'), restore); apply.disabled = true;
    output = create('pre'); output.tabIndex = 0; output.setAttribute('aria-label', text('备份内容预览', 'Backup content preview'));
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    root.append(label, actions, output, status); parent.appendChild(root); return root;
  }
  globalThis.SubHubPanelSettingsBackup = Object.freeze({ bind(value) { dependencies = value || {}; }, mount, clear, normalize, capture, preview, restore, saveLocal, loadLocal, clearLocal, copy });
})();
