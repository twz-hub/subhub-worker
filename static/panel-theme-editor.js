'use strict';

(() => {
  const key = 'subhub_theme_editor_v1';
  const defaults = () => ({ version: 1, palette: 'default', corners: 'default' });
  let dependencies = {}, root = null, owner = null, revision = 0, draft = defaults(), applied = defaults(), previous = null, message = null, persisted = true, externalConflict = false;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const normalize = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 3 &&
    value.version === 1 && ['default', 'ocean', 'violet', 'forest'].includes(value.palette) && ['default', 'square', 'round'].includes(value.corners)
    ? { version: 1, palette: value.palette, corners: value.corners } : null;
  const create = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };
  const same = (first, second) => first.palette === second.palette && first.corners === second.corners;
  const describe = value => ({ default: text('默认', 'Default'), ocean: text('海蓝', 'Ocean'), violet: text('紫罗兰', 'Violet'), forest: text('森林', 'Forest') })[value.palette] + ' · ' + ({ default: text('默认圆角', 'Default corners'), square: text('小圆角', 'Small corners'), round: text('大圆角', 'Large corners') })[value.corners];
  const contrastColors = Object.freeze({
    default: { dark: ['#88cf9c', '#347b50'], light: ['#2f7547', '#317449'] },
    ocean: { dark: ['#75c9ff', '#075985'], light: ['#075985', '#075985'] },
    violet: { dark: ['#c4b5fd', '#6d28d9'], light: ['#6d28d9', '#6d28d9'] },
    forest: { dark: ['#6ee7b7', '#065f46'], light: ['#065f46', '#065f46'] },
  });
  function luminance(hex) {
    const channels = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  }
  function contrastRatio(first, second) {
    const values = [luminance(first), luminance(second)].sort((left, right) => right - left);
    return (values[0] + 0.05) / (values[1] + 0.05);
  }
  const contrastMetrics = (palette, mode) => {
    const colors = contrastColors[palette]?.[mode];
    if (!colors || !['dark', 'light'].includes(mode)) return null;
    const background = mode === 'dark' ? '#0a0e16' : '#ffffff';
    const foreground = mode === 'dark' ? '#eef2f9' : '#0a0e16';
    return { accent: contrastRatio(colors[0], background), buttonLabel: contrastRatio('#ffffff', colors[1]), bodyText: contrastRatio(foreground, background) };
  };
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
    revision++; owner = null; draft = { ...applied }; previous = null; message = null; externalConflict = false;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }
  function current(captured, version) { return allowed() && owner === captured && dependencies.epoch?.() === captured && revision === version; }
  function preview(value) {
    const clean = normalize(value);
    if (!clean || !allowed() || owner !== dependencies.epoch?.()) return false;
    draft = clean; message = null;
    if (same(draft, applied)) externalConflict = false;
    render(); return true;
  }
  function apply() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    if (!same(applied, draft)) previous = { ...applied };
    applied = { ...draft }; externalConflict = false; paint(applied);
    save();
    message = () => text('已应用本地主题。', 'Local theme applied.'); render(); return true;
  }
  function discard() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    draft = { ...applied }; externalConflict = false;
    message = () => text('已放弃未应用的预览。', 'Unapplied preview discarded.'); render(); return true;
  }
  function undo() {
    if (!allowed() || owner !== dependencies.epoch?.() || !previous) return false;
    applied = { ...previous }; draft = { ...applied }; previous = null; externalConflict = false; paint(applied); save();
    message = () => text('已撤销上一次本地主题操作。', 'Last local theme action undone.'); render(); return true;
  }
  function reset() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    if (!same(applied, defaults())) previous = { ...applied };
    draft = defaults(); applied = defaults(); externalConflict = false; paint(applied);
    save();
    message = () => text('已恢复默认外观。', 'Default appearance restored.'); render(); return true;
  }
  function syncStored(event) {
    if (event.key !== key && event.key !== null) return;
    try {
      if (event.storageArea !== localStorage) return;
    } catch { return; }
    let next = defaults();
    if (event.key !== null && typeof event.newValue === 'string' && event.newValue.length <= 512) {
      try { next = normalize(JSON.parse(event.newValue)) || defaults(); } catch {}
    }
    if (same(applied, next)) return;
    const unchangedDraft = same(draft, applied);
    applied = { ...next };
    if (unchangedDraft) draft = { ...applied };
    externalConflict = !same(draft, applied);
    previous = null;
    paint(applied);
    message = () => text('另一个标签页已更改已应用主题。', 'The applied theme changed in another tab.');
    render();
  }
  function render() {
    if (!root) return;
    if (!allowed() || owner !== dependencies.epoch?.()) { clear(); return; }
    const activeDataset = root.contains(document.activeElement) ? document.activeElement.dataset : {};
    const focusField = activeDataset.themeField;
    const focusPalette = focusField === 'palette-choice' ? activeDataset.palette : draft.palette;
    const focusCorners = focusField === 'corner-choice' ? activeDataset.corners : draft.corners;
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
    const paletteChoices = create('div'); paletteChoices.className = 'theme-editor-palette-choices';
    paletteChoices.setAttribute('role', 'toolbar'); paletteChoices.setAttribute('aria-label', text('快速预览配色', 'Quick palette preview'));
    paletteChoices.addEventListener('keydown', event => {
      if (!current(captured, version) || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const choices = [...paletteChoices.children]; const index = choices.indexOf(document.activeElement);
      if (index < 0 || !choices.length) return;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : Math.max(0, Math.min(choices.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
      event.preventDefault(); choices.forEach((choice, choiceIndex) => { choice.tabIndex = choiceIndex === next ? 0 : -1; }); choices[next].focus();
    });
    for (const [value, title, color] of [
      ['default', text('默认配色', 'Default palette'), '#347b50'],
      ['ocean', text('海蓝配色', 'Ocean palette'), '#075985'],
      ['violet', text('紫罗兰配色', 'Violet palette'), '#6d28d9'],
      ['forest', text('森林配色', 'Forest palette'), '#065f46'],
    ]) {
      const choice = create('button', title); choice.type = 'button'; choice.className = 'theme-editor-palette-choice';
      choice.dataset.themeField = 'palette-choice'; choice.dataset.palette = value; choice.setAttribute('aria-pressed', String(draft.palette === value));
      choice.tabIndex = focusPalette === value ? 0 : -1; choice.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End');
      choice.setAttribute('aria-label', title + text('，只更新本地预览', ', updates local preview only'));
      choice.style.setProperty('--theme-choice-color', color);
      if (focusField === 'palette-choice' && focusPalette === value) focusTarget = choice;
      choice.addEventListener('click', () => { if (current(captured, version)) preview({ ...draft, palette: value }); });
      paletteChoices.appendChild(choice);
    }
    root.appendChild(paletteChoices);
    const cornerChoices = create('div'); cornerChoices.className = 'theme-editor-corner-choices';
    cornerChoices.setAttribute('role', 'toolbar'); cornerChoices.setAttribute('aria-label', text('快速预览圆角', 'Quick corner preview'));
    cornerChoices.addEventListener('keydown', event => {
      if (!current(captured, version) || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const choices = [...cornerChoices.children]; const index = choices.indexOf(document.activeElement);
      if (index < 0 || !choices.length) return;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : Math.max(0, Math.min(choices.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
      event.preventDefault(); choices.forEach((choice, choiceIndex) => { choice.tabIndex = choiceIndex === next ? 0 : -1; }); choices[next].focus();
    });
    for (const [value, title] of [
      ['default', text('默认圆角', 'Default corners')],
      ['square', text('小圆角', 'Small corners')],
      ['round', text('大圆角', 'Large corners')],
    ]) {
      const choice = create('button', title); choice.type = 'button'; choice.className = 'theme-editor-corner-choice';
      choice.dataset.themeField = 'corner-choice'; choice.dataset.corners = value;
      choice.tabIndex = focusCorners === value ? 0 : -1; choice.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End');
      choice.setAttribute('aria-pressed', String(draft.corners === value));
      choice.addEventListener('click', () => { if (current(captured, version)) preview({ ...draft, corners: value }); });
      if (focusField === 'corner-choice' && focusCorners === value) focusTarget = choice;
      cornerChoices.appendChild(choice);
    }
    root.appendChild(cornerChoices);
    const comparison = create('div'); comparison.className = 'theme-editor-comparison';
    for (const mode of ['dark', 'light']) {
      const sample = create('section'); sample.className = 'theme-editor-sample'; sample.dataset.panelPalette = draft.palette; sample.dataset.panelCorners = draft.corners; sample.dataset.previewMode = mode;
      sample.setAttribute('aria-label', mode === 'dark' ? text('深色主题样例', 'Dark theme sample') : text('浅色主题样例', 'Light theme sample'));
      sample.appendChild(create('h3', mode === 'dark' ? text('深色样例', 'Dark sample') : text('浅色样例', 'Light sample')));
      sample.appendChild(create('p', text('普通文本 · ', 'Normal text · ') + describe(draft)));
      const accent = create('strong', text('强调文字', 'Accent text')); accent.className = 'theme-editor-accent'; sample.appendChild(accent);
      const demo = create('button', text('样例按钮（无操作）', 'Sample button (no action)')); demo.type = 'button'; demo.className = 'btn btn-primary'; sample.appendChild(demo);
      const metrics = contrastMetrics(draft.palette, mode);
      const contrastNote = create('p', text(
        `对比度：强调文字 ${metrics.accent.toFixed(2)}:1，按钮文字 ${metrics.buttonLabel.toFixed(2)}:1，普通文字 ${metrics.bodyText.toFixed(2)}:1；均达到 WCAG AA 普通文字 4.5:1。`,
        `Contrast: accent ${metrics.accent.toFixed(2)}:1, button label ${metrics.buttonLabel.toFixed(2)}:1, body text ${metrics.bodyText.toFixed(2)}:1; each meets WCAG AA 4.5:1 for normal text.`));
      contrastNote.className = 'theme-editor-contrast'; sample.appendChild(contrastNote);
      comparison.appendChild(sample);
    }
    root.appendChild(comparison);
    root.appendChild(create('p', text('两种明暗样例仅供比较，不切换页面主题。预设强调文字与白字按钮在样例背景上的对比度至少为 4.5:1；不代表所有设备或自定义浏览器样式的验收。', 'Both mode samples are for comparison and do not switch the page theme. Preset accent text and white button labels have at least 4.5:1 contrast on sample backgrounds; this does not verify every device or browser customization.')));
    const summary = create('p', text('已应用：', 'Applied: ') + describe(applied) + text('；当前预览：', '; Preview: ') + describe(draft)); summary.className = 'theme-editor-summary'; root.appendChild(summary);
    const actions = create('div'); actions.className = 'theme-editor-controls'; let applyButton = null;
    for (const [field, label, action] of [['apply', text('应用主题', 'Apply theme'), apply], ['discard', text('放弃预览', 'Discard preview'), discard], ['undo', text('撤销上次操作', 'Undo last action'), undo], ['reset', text('恢复默认', 'Restore defaults'), reset]]) {
      const button = create('button', label); button.type = 'button'; button.className = 'btn btn-ghost';
      if (field === 'undo' && previous) button.textContent = text('撤销并恢复为', 'Undo and restore ') + describe(previous);
      button.disabled = field === 'undo' ? !previous : field === 'discard' && same(draft, applied);
      button.dataset.themeField = field;
      if (field === 'apply') applyButton = button;
      if (focusField === field) focusTarget = button;
      button.addEventListener('click', () => { if (current(captured, version)) action(); }); actions.appendChild(button);
    }
    if (focusTarget?.disabled) focusTarget = applyButton;
    root.appendChild(actions);
    const pending = same(draft, applied) ? text('预览与已应用主题一致。', 'Preview matches the applied theme.') : text('有尚未应用的主题预览；页面外观未改变。', 'Theme preview has unapplied changes; page appearance is unchanged.');
    const conflict = externalConflict ? text('已保留本页未应用预览。应用主题或恢复默认都会覆盖另一标签页的主题；放弃预览则保留最新已应用主题。', 'Your unapplied preview is preserved. Applying it or restoring defaults will replace the theme from the other tab; discard the preview to keep the latest applied theme.') : '';
    const status = create('p', [message?.(), pending, conflict, persisted ? '' : text('浏览器存储不可用；仅本页有效，刷新后可能恢复旧设置。', 'Browser storage is unavailable; changes apply only to this page and old settings may return after reload.')].filter(Boolean).join(' '));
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
  window.addEventListener('storage', syncStored);
  draft = { ...applied }; paint(applied);
  globalThis.SubHubPanelThemeEditor = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, normalize, preview, apply, reset, discard, undo, contrastMetrics });
})();
