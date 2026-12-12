'use strict';

(() => {
  const key = 'subhub_theme_editor_v1';
  const defaults = () => ({ version: 1, palette: 'default', corners: 'default' });
  let dependencies = {}, root = null, owner = null, revision = 0, draft = defaults(), applied = defaults(), previous = null, message = '', persisted = true;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const normalize = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 3 &&
    value.version === 1 && ['default', 'ocean', 'violet', 'forest'].includes(value.palette) && ['default', 'square', 'round'].includes(value.corners)
    ? { version: 1, palette: value.palette, corners: value.corners } : null;
  const create = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };
  const same = (first, second) => first.palette === second.palette && first.corners === second.corners;
  function save() {
    try {
      if (same(applied, defaults())) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(applied));
      persisted = true;
    } catch { persisted = false; }
  }
  function paint(value) {
    if (!document.body) return;
    if (value.palette === 'default') delete document.body.dataset.panelPalette;
    else document.body.dataset.panelPalette = value.palette;
    if (value.corners === 'default') delete document.body.dataset.panelCorners;
    else document.body.dataset.panelCorners = value.corners;
  }
  function clear() {
    revision++; owner = null; draft = { ...applied }; previous = null; message = '';
    if (root) { root.replaceChildren(); root.hidden = true; }
  }
  function current(captured, version) { return allowed() && owner === captured && dependencies.epoch?.() === captured && revision === version; }
  function preview(value) {
    const clean = normalize(value);
    if (!clean || !allowed() || owner !== dependencies.epoch?.()) return false;
    draft = clean; message = ''; render(); return true;
  }
  function apply() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    if (!same(applied, draft)) previous = { ...applied };
    applied = { ...draft }; paint(applied);
    save();
    message = text('已应用本地主题。', 'Local theme applied.'); render(); return true;
  }
  function discard() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    draft = { ...applied };
    message = text('已放弃未应用的预览。', 'Unapplied preview discarded.'); render(); return true;
  }
  function undo() {
    if (!allowed() || owner !== dependencies.epoch?.() || !previous) return false;
    applied = { ...previous }; draft = { ...applied }; previous = null; paint(applied); save();
    message = text('已撤销上一次本地主题操作。', 'Last local theme action undone.'); render(); return true;
  }
  function reset() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    if (!same(applied, defaults())) previous = { ...applied };
    draft = defaults(); applied = defaults(); paint(applied);
    save();
    message = text('已恢复默认外观。', 'Default appearance restored.'); render(); return true;
  }
  function render() {
    if (!root) return;
    if (!allowed() || owner !== dependencies.epoch?.()) { clear(); return; }
    const focusField = document.activeElement?.dataset?.themeField;
    let focusTarget = null;
    const captured = owner, version = ++revision;
    root.replaceChildren(); root.hidden = false;
    root.appendChild(create('h2', text('本地主题编辑器', 'Local theme editor')));
    root.appendChild(create('p', text('仅预设配色与圆角；明暗主题、密度仍由外观偏好管理。预览只影响下面样例，应用后影响当前浏览器。按需工具加载后恢复本地设置。', 'Choose a preset palette and corners. Appearance preferences still manage light/dark mode and density. Preview changes only the sample; apply changes this browser. Saved settings restore when this tool loads.')));
    const controls = create('div'); controls.className = 'theme-editor-controls';
    for (const [field, label, values] of [
      ['palette', text('强调配色', 'Accent palette'), [['default', text('默认', 'Default')], ['ocean', text('海蓝', 'Ocean')], ['violet', text('紫罗兰', 'Violet')], ['forest', text('森林', 'Forest')]]],
      ['corners', text('圆角', 'Corners'), [['default', text('默认', 'Default')], ['square', text('小圆角', 'Small corners')], ['round', text('大圆角', 'Large corners')]]],
    ]) {
      const wrapper = create('label', label), select = create('select'); select.setAttribute('aria-label', label);
      select.dataset.themeField = field;
      if (focusField === field) focusTarget = select;
      for (const [value, title] of values) { const option = create('option', title); option.value = value; select.appendChild(option); }
      select.value = draft[field];
      select.addEventListener('change', () => { if (current(captured, version)) preview({ ...draft, [field]: select.value }); });
      wrapper.appendChild(select); controls.appendChild(wrapper);
    }
    root.appendChild(controls);
    const sample = create('div'); sample.className = 'theme-editor-sample'; sample.dataset.panelPalette = draft.palette; sample.dataset.panelCorners = draft.corners;
    sample.appendChild(create('p', text('主题预览 · 普通文本与强调文本', 'Theme preview · Normal and accent text')));
    const accent = create('strong', text('强调文字', 'Accent text')); accent.className = 'theme-editor-accent'; sample.appendChild(accent);
    const demo = create('button', text('样例按钮（无操作）', 'Sample button (no action)')); demo.type = 'button'; demo.className = 'btn btn-primary'; sample.appendChild(demo); root.appendChild(sample);
    const actions = create('div'); actions.className = 'theme-editor-controls';
    for (const [field, label, action] of [['apply', text('应用主题', 'Apply theme'), apply], ['discard', text('放弃预览', 'Discard preview'), discard], ['undo', text('撤销上次操作', 'Undo last action'), undo], ['reset', text('恢复默认', 'Restore defaults'), reset]]) {
      const button = create('button', label); button.type = 'button'; button.className = 'btn btn-ghost';
      button.disabled = field === 'undo' ? !previous : field === 'discard' && same(draft, applied);
      button.dataset.themeField = field;
      if (focusField === field) focusTarget = button;
      button.addEventListener('click', () => { if (current(captured, version)) action(); }); actions.appendChild(button);
    }
    root.appendChild(actions);
    const pending = same(draft, applied) ? text('预览与已应用主题一致。', 'Preview matches the applied theme.') : text('有尚未应用的主题预览；页面外观未改变。', 'Theme preview has unapplied changes; page appearance is unchanged.');
    const status = create('p', [message, pending, persisted ? '' : text('浏览器存储不可用；仅本页有效，刷新后可能恢复旧设置。', 'Browser storage is unavailable; changes apply only to this page and old settings may return after reload.')].filter(Boolean).join(' '));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); root.appendChild(status);
    focusTarget?.focus?.({ preventScroll: true });
  }
  function update() {
    if (!allowed()) { clear(); return; }
    if (owner !== dependencies.epoch?.()) { clear(); owner = dependencies.epoch?.(); }
    render();
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section'); root.className = 'panel-theme-editor'; parent.appendChild(root); update(); return root;
  }
  try {
    const saved = localStorage.getItem(key);
    if (saved && saved.length <= 512) applied = normalize(JSON.parse(saved)) || defaults();
  } catch { persisted = false; }
  draft = { ...applied }; paint(applied);
  globalThis.SubHubPanelThemeEditor = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, normalize, preview, apply, reset, discard, undo });
})();
