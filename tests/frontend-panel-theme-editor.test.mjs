import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-theme-editor.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-theme-editor.css', import.meta.url), 'utf8');
function fixture(blocked = false, initial = null) {
  class Element {
    children = []; dataset = {}; events = {}; attributes = {}; text = '';
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    contains(node) { return descendants(this).includes(node); }
    replaceChildren() {
      if (descendants(this).includes(document.activeElement)) document.activeElement = document.body;
      this.children = []; this.text = '';
    }
    setAttribute(key, value) { this.attributes[key] = value; }
    style = { values: {}, setProperty(key, value) { this.values[key] = value; } };
    addEventListener(key, value) { this.events[key] = value; }
    focus() { if (!this.disabled) document.activeElement = this; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  }
  const storage = new Map(initial ? [['subhub_theme_editor_v1', initial]] : []);
  const document = { body: new Element('body'), createElement: tag => new Element(tag) };
  const listeners = new Map();
  const window = { addEventListener(key, handler) { listeners.set(key, handler); } };
  let epoch = 1, authorized = true, lang = 'zh-CN';
  const context = { document, window, SubHubI18n: { getLang: () => lang }, localStorage: {
    getItem(key) { if (blocked) throw Error('blocked'); return storage.get(key) || null; },
    setItem(key, value) { if (blocked) throw Error('blocked'); storage.set(key, value); },
    removeItem(key) { if (blocked) throw Error('blocked'); storage.delete(key); },
  } };
  runInNewContext(source, context);
  const api = context.SubHubPanelThemeEditor;
  api.bind({ authorized: () => authorized, epoch: () => epoch });
  const root = api.mount(new Element('main'));
  return { api, root, document, storage, localStorage: context.localStorage, listeners, logout() { epoch++; authorized = false; api.update(); }, english() { lang = 'en'; api.update(); } };
}
const descendants = node => [node, ...node.children.flatMap(descendants)];
test('theme schema accepts only bounded presets and preview is local until explicit application', () => {
  const view = fixture();
  for (const bad of [null, [], { version: 1, palette: 'url(x)', corners: 'default' }, { version: 1, palette: 'ocean', corners: 'default', css: 'x' }, { version: 2, palette: 'ocean', corners: 'round' }]) assert.equal(view.api.normalize(bad), null);
  assert.equal(view.api.preview({ version: 1, palette: 'ocean', corners: 'round' }), true);
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.storage.size, 0);
  assert.equal(view.api.apply(), true);
  assert.equal(view.document.body.dataset.panelPalette, 'ocean');
  assert.equal(view.document.body.dataset.panelCorners, 'round');
  assert.equal(view.storage.size, 1);
  assert.equal(view.api.reset(), true);
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.storage.size, 0);
});
test('stored presets restore, stale buttons cannot cross logout and failed storage remains visible', () => {
  const view = fixture(false, JSON.stringify({ version: 1, palette: 'forest', corners: 'square' }));
  assert.equal(view.document.body.dataset.panelPalette, 'forest');
  view.api.preview({ version: 1, palette: 'violet', corners: 'round' });
  const button = descendants(view.root).find(node => node.textContent === '应用主题');
  view.logout(); button.events.click();
  assert.equal(view.document.body.dataset.panelPalette, 'forest');
  assert.equal(view.root.hidden, true);
  const failed = fixture(true);
  failed.api.preview({ version: 1, palette: 'ocean', corners: 'round' }); failed.api.apply();
  assert.match(failed.root.textContent, /存储不可用/);
  failed.english(); assert.match(failed.root.textContent, /Local theme editor/);
  assert.match(failed.root.textContent, /Local theme applied\..*Browser storage is unavailable/);
  assert.doesNotMatch(failed.root.textContent, /已应用本地主题/);
});
test('external theme changes sync the applied preset without overwriting an active draft', () => {
  const view = fixture();
  const sync = event => view.listeners.get('storage')({ storageArea: view.localStorage, ...event });
  sync({ key: 'unrelated', newValue: 'ignored' });
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  view.api.preview({ version: 1, palette: 'violet', corners: 'round' });
  sync({ key: 'subhub_theme_editor_v1', newValue: JSON.stringify({ version: 1, palette: 'ocean', corners: 'square' }) });
  assert.equal(view.document.body.dataset.panelPalette, 'ocean');
  assert.equal(view.document.body.dataset.panelCorners, 'square');
  assert.match(view.root.textContent, /已应用：海蓝.*当前预览：紫罗兰/);
  assert.equal(descendants(view.root).find(node => node.dataset.themeField === 'undo').disabled, true);
  assert.equal(view.api.discard(), true);
  assert.match(view.root.textContent, /已应用：海蓝.*当前预览：海蓝/);
  sync({ key: 'subhub_theme_editor_v1', newValue: null });
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.document.body.dataset.panelCorners, undefined);
});
test('session storage events preserve the applied theme, draft and undo history', () => {
  const view = fixture();
  const sync = view.listeners.get('storage');
  const sessionStorage = {};
  view.api.preview({ version: 1, palette: 'ocean', corners: 'round' });
  view.api.apply();
  view.api.preview({ version: 1, palette: 'violet', corners: 'square' });
  sync({ storageArea: sessionStorage, key: 'subhub_theme_editor_v1', newValue: JSON.stringify({ version: 1, palette: 'forest', corners: 'default' }) });
  assert.equal(view.document.body.dataset.panelPalette, 'ocean');
  sync({ storageArea: sessionStorage, key: null, newValue: null });
  assert.match(view.root.textContent, /已应用：海蓝.*当前预览：紫罗兰/);
  assert.equal(view.api.undo(), true);
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  view.api.preview({ version: 1, palette: 'forest', corners: 'round' });
  view.api.apply();
  sync({ storageArea: view.localStorage, key: null, newValue: null });
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.api.undo(), false);
});
test('cross-tab draft conflicts explain every action that replaces the other tab theme', () => {
  for (const action of ['apply', 'discard', 'reset']) {
    const view = fixture();
    view.api.preview({ version: 1, palette: 'violet', corners: 'round' });
    view.listeners.get('storage')({ storageArea: view.localStorage, key: 'subhub_theme_editor_v1', newValue: JSON.stringify({ version: 1, palette: 'ocean', corners: 'square' }) });
    assert.match(view.root.textContent, /已保留本页未应用预览.*应用主题或恢复默认都会覆盖另一标签页的主题.*放弃预览则保留最新已应用主题/);
    assert.equal(view.storage.size, 0);
    view.api.preview({ version: 1, palette: 'forest', corners: 'round' });
    assert.match(view.root.textContent, /应用主题或恢复默认都会覆盖另一标签页的主题/);
    view.english();
    assert.match(view.root.textContent, /Your unapplied preview is preserved.*Applying it or restoring defaults will replace the theme from the other tab/);
    view.api[action]();
    assert.doesNotMatch(view.root.textContent, /Applying it will replace/);
    assert.equal(view.document.body.dataset.panelPalette, action === 'apply' ? 'forest' : action === 'discard' ? 'ocean' : undefined);
  }
});
test('cross-tab updates that converge with the preview do not leave a conflict warning', () => {
  const view = fixture();
  const next = { version: 1, palette: 'ocean', corners: 'square' };
  const sync = value => view.listeners.get('storage')({ storageArea: view.localStorage, key: 'subhub_theme_editor_v1', newValue: JSON.stringify(value) });
  sync(next);
  assert.doesNotMatch(view.root.textContent, /应用主题将覆盖/);
  view.api.preview({ version: 1, palette: 'forest', corners: 'round' });
  sync({ version: 1, palette: 'violet', corners: 'square' });
  assert.match(view.root.textContent, /应用主题或恢复默认都会覆盖/);
  view.api.preview({ version: 1, palette: 'violet', corners: 'square' });
  assert.doesNotMatch(view.root.textContent, /应用主题将覆盖/);
  view.api.preview(next);
  sync(next);
  assert.doesNotMatch(view.root.textContent, /应用主题将覆盖/);
  assert.equal(view.storage.size, 0);
});
test('keyboard select focus survives preview redraw and old controls become inert', () => {
  const view = fixture();
  const select = descendants(view.root).find(node => node.dataset.themeField === 'palette');
  select.focus(); select.value = 'violet'; select.events.change();
  assert.equal(view.document.activeElement.dataset.themeField, 'palette');
  assert.notEqual(view.document.activeElement, select);
  select.value = 'forest'; select.events.change(); view.api.apply();
  assert.equal(view.document.body.dataset.panelPalette, 'violet');
});
function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}
function contrast(first, second) { const values = [luminance(first), luminance(second)].sort((first, second) => second - first); return (values[0] + .05) / (values[1] + .05); }
test('preset accent text and solid white button labels meet contrast in both themes', () => {
  for (const [dark, light] of [['#75c9ff', '#075985'], ['#c4b5fd', '#6d28d9'], ['#6ee7b7', '#065f46']]) {
    assert.ok(contrast(dark, '#0a0e16') >= 4.5);
    for (const background of ['#eef2f9', '#ffffff']) assert.ok(contrast(light, background) >= 4.5);
    assert.ok(contrast('#ffffff', light) >= 4.5);
    assert.ok(css.includes(dark)); assert.ok(css.includes(light));
  }
  assert.doesNotMatch(css, /url\(|@import/);
  assert.match(css, /theme-editor-sample\[data-panel-palette="default"\]/);
  assert.match(css, /theme-editor-sample\[data-panel-corners="default"\]/);
  assert.match(css, /body\.light\[data-panel-palette\] \.btn-primary:hover/);
});

test('apply and reset keep keyboard focus on their replacement controls', () => {
  const view = fixture();
  for (const field of ['apply', 'reset']) {
    const button = descendants(view.root).find(node => node.dataset.themeField === field);
    button.focus(); button.events.click();
    assert.equal(view.document.activeElement.dataset.themeField, field);
    assert.notEqual(view.document.activeElement, button);
  }
});
test('preview can be discarded and applied theme can be undone locally', () => {
  const view = fixture();
  assert.equal(view.api.preview({ version: 1, palette: 'ocean', corners: 'round' }), true);
  assert.match(view.root.textContent, /尚未应用|unapplied/i);
  assert.equal(view.api.discard(), true);
  assert.equal(view.root.textContent.includes('尚未应用'), false);
  view.api.preview({ version: 1, palette: 'violet', corners: 'round' });
  assert.equal(view.api.apply(), true);
  assert.equal(view.document.body.dataset.panelPalette, 'violet');
  assert.equal(view.api.undo(), true);
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.document.body.dataset.panelCorners, undefined);
  assert.equal(view.api.undo(), false);
});
test('undo shows the preset it will restore even while previewing a different draft', () => {
  const view = fixture(false, JSON.stringify({ version: 1, palette: 'forest', corners: 'square' }));
  const undo = () => descendants(view.root).find(node => node.dataset.themeField === 'undo');
  view.api.reset();
  view.api.preview({ version: 1, palette: 'ocean', corners: 'round' });
  assert.equal(undo().textContent, '撤销并恢复为森林 · 小圆角');
  view.english();
  assert.equal(undo().textContent, 'Undo and restore Forest · Small corners');
  undo().events.click();
  assert.equal(view.document.body.dataset.panelPalette, 'forest');
  assert.equal(view.document.body.dataset.panelCorners, 'square');
  assert.equal(undo().disabled, true);
  assert.equal(undo().textContent, 'Undo last action');
});
test('discard and undo controls are disabled when there is nothing to change', () => {
  const view = fixture();
  const nodes = descendants(view.root);
  assert.equal(nodes.find(node => node.dataset.themeField === 'discard').disabled, true);
  assert.equal(nodes.find(node => node.dataset.themeField === 'undo').disabled, true);
  view.api.preview({ version: 1, palette: 'ocean', corners: 'default' });
  assert.equal(descendants(view.root).find(node => node.dataset.themeField === 'discard').disabled, false);
  view.api.discard();
  assert.equal(descendants(view.root).find(node => node.dataset.themeField === 'discard').disabled, true);
});

test('discard and undo return focus to apply when their replacement becomes disabled', () => {
  const view = fixture();
  for (const field of ['discard', 'undo']) {
    view.api.preview({ version: 1, palette: 'ocean', corners: 'round' });
    if (field === 'undo') view.api.apply();
    const button = descendants(view.root).find(node => node.dataset.themeField === field);
    button.focus(); button.events.click();
    assert.equal(view.document.activeElement, descendants(view.root).find(node => node.dataset.themeField === 'apply'));
  }
});

test('theme comparison previews both modes without painting the browser or changing the saved schema', () => {
  const view = fixture();
  view.api.preview({ version: 1, palette: 'ocean', corners: 'round' });
  const samples = descendants(view.root).filter(node => node.className === 'theme-editor-sample');
  assert.equal(samples.length, 2);
  assert.deepEqual(samples.map(node => node.dataset.previewMode), ['dark', 'light']);
  for (const sample of samples) {
    assert.equal(sample.dataset.panelPalette, 'ocean');
    assert.equal(sample.dataset.panelCorners, 'round');
    assert.ok(sample.attributes['aria-label']);
  }
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.storage.size, 0);
  assert.match(view.root.textContent, /已应用：默认.*当前预览：海蓝/);
  view.api.apply();
  assert.deepEqual(JSON.parse(view.storage.get('subhub_theme_editor_v1')), { version: 1, palette: 'ocean', corners: 'round' });
  view.english();
  assert.match(view.root.textContent, /Dark sample/);
  assert.match(view.root.textContent, /Applied: Ocean/);
});

test('quick palette choices update only the draft and expose the selected preset accessibly', () => {
  const view = fixture();
  const choices = descendants(view.root).filter(node => node.className === 'theme-editor-palette-choice');
  assert.equal(choices.length, 4);
  assert.equal(choices[0].attributes['aria-pressed'], 'true');
  choices[1].focus(); choices[1].events.click();
  assert.equal(view.document.body.dataset.panelPalette, undefined);
  assert.equal(view.storage.size, 0);
  const updated = descendants(view.root).filter(node => node.className === 'theme-editor-palette-choice');
  assert.equal(updated[1].attributes['aria-pressed'], 'true');
  assert.equal(view.document.activeElement, updated[1]);
  assert.match(view.root.textContent, /海蓝/);
  view.api.apply();
  assert.equal(view.document.body.dataset.panelPalette, 'ocean');
  assert.deepEqual(JSON.parse(view.storage.get('subhub_theme_editor_v1')), { version: 1, palette: 'ocean', corners: 'default' });
});

test('quick corner choices update only the draft, preserve focus and expose the selected preset', () => {
  const view = fixture();
  const choices = descendants(view.root).filter(node => node.className === 'theme-editor-corner-choice');
  assert.equal(choices.length, 3);
  assert.equal(choices[0].attributes['aria-pressed'], 'true');
  choices[2].focus(); choices[2].events.click();
  assert.equal(view.document.body.dataset.panelCorners, undefined);
  assert.equal(view.storage.size, 0);
  const updated = descendants(view.root).filter(node => node.className === 'theme-editor-corner-choice');
  assert.equal(updated[2].attributes['aria-pressed'], 'true');
  assert.equal(view.document.activeElement, updated[2]);
  assert.match(view.root.textContent, /Large corners|大圆角/);
  view.api.apply();
  assert.equal(view.document.body.dataset.panelCorners, 'round');
});

test('palette and corner toolbars use roving focus and retain activation for Enter or Space', () => {
  const view = fixture();
  for (const [className, selectedIndex] of [['theme-editor-palette-choices', 0], ['theme-editor-corner-choices', 0]]) {
    const toolbar = descendants(view.root).find(node => node.className === className);
    assert.equal(toolbar.attributes.role, 'toolbar');
    assert.equal(toolbar.children.filter(node => node.tabIndex === 0).length, 1);
    const first = toolbar.children[0]; first.focus();
    for (const extra of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
      let ignored = false;
      toolbar.events.keydown({ key: 'ArrowRight', ...extra, preventDefault() { ignored = true; } });
      assert.equal(ignored, false);
      assert.equal(view.document.activeElement, first);
    }
    let prevented = false;
    toolbar.events.keydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(view.document.activeElement, toolbar.children[1]);
    assert.equal(toolbar.children[0].tabIndex, -1);
    assert.equal(toolbar.children[1].tabIndex, 0);
    toolbar.events.keydown({ key: 'End', preventDefault() { prevented = true; } });
    assert.equal(view.document.activeElement, toolbar.children.at(-1));
    assert.equal(toolbar.children.at(-1).tabIndex, 0);
    assert.equal(toolbar.children[1].tabIndex, -1);
    toolbar.events.keydown({ key: 'Home', preventDefault() { prevented = true; } });
    assert.equal(view.document.activeElement, first);
    assert.equal(toolbar.children[selectedIndex].attributes['aria-pressed'], 'true');
  }
  const palette = descendants(view.root).find(node => node.className === 'theme-editor-palette-choices');
  palette.children[1].focus(); palette.children[1].events.click();
  assert.equal(view.document.activeElement, descendants(view.root).find(node => node.dataset.palette === 'ocean'));
  assert.equal(view.document.activeElement.tabIndex, 0);
});

test('default palette samples have contrast evidence and responsive comparison remains bounded', () => {
  assert.ok(contrast('#88cf9c', '#0a0e16') >= 4.5);
  assert.ok(contrast('#2f7547', '#ffffff') >= 4.5);
  assert.ok(contrast('#ffffff', '#347b50') >= 4.5);
  assert.ok(contrast('#ffffff', '#317449') >= 4.5);
  assert.match(css, /repeat\(auto-fit,minmax\(min\(100%,17rem\),1fr\)\)/);
  assert.match(css, /data-preview-mode="dark"/);
  assert.match(css, /data-preview-mode="light"/);
  assert.doesNotMatch(source, /fetch\s*\(|\.innerHTML\s*=/);
});

test('redrawing a theme toolbar keeps the keyboard stop on the focused unselected preset', () => {
  for (const field of ['palette-choice', 'corner-choice']) {
    const view = fixture();
    const choices = () => descendants(view.root).filter(node => node.dataset.themeField === field);
    const original = choices()[0];
    original.focus();
    original.parent.events.keydown({ key: 'End', preventDefault() {} });
    view.english();
    const updated = choices();
    assert.equal(view.document.activeElement, updated.at(-1));
    assert.deepEqual(updated.filter(node => node.tabIndex === 0), [updated.at(-1)]);
    assert.equal(updated[0].attributes['aria-pressed'], 'true');
    assert.equal(updated.at(-1).attributes['aria-pressed'], 'false');
    assert.equal(view.storage.size, 0);
  }
});

test('theme previews report calculated accent, button-label and body-text contrast for both modes', () => {
  const view = fixture();
  for (const palette of ['default', 'ocean', 'violet', 'forest']) {
    for (const mode of ['dark', 'light']) {
      const metrics = view.api.contrastMetrics(palette, mode);
      assert.ok(metrics.accent >= 4.5);
      assert.ok(metrics.buttonLabel >= 4.5);
      assert.ok(metrics.bodyText >= 4.5);
    }
  }
  assert.equal(view.api.contrastMetrics('invalid', 'dark'), null);
  const notes = descendants(view.root).filter(node => node.className === 'theme-editor-contrast');
  assert.equal(notes.length, 2);
  assert.match(notes[0].textContent, /WCAG AA.*4\.5:1/);
  view.english();
  assert.match(descendants(view.root).find(node => node.className === 'theme-editor-contrast').textContent, /Contrast: accent/);
});

test('contrast notes inherit each sample foreground instead of the page theme', () => {
  assert.match(css, /\.theme-editor-contrast\{[^}]*color:inherit/);
  const view = fixture();
  for (const mode of ['dark', 'light']) {
    const sample = descendants(view.root).find(node => node.dataset.previewMode === mode);
    const note = sample.children.find(node => node.className === 'theme-editor-contrast');
    const rule = css.match(new RegExp(`\\[data-preview-mode="${mode}"\\]\\{([^}]+)\\}`))[1];
    const { color, background } = Object.fromEntries(rule.split(';').map(declaration => declaration.split(':')));
    const ratio = contrast(color, background);
    assert.equal(ratio, view.api.contrastMetrics('default', mode).bodyText);
    assert.ok(note.textContent.includes(`${ratio.toFixed(2)}:1`));
  }
});
