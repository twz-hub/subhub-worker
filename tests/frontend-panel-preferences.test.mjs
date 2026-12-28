import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-preferences.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-preferences.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

function fixture(values = new Map(), blocked = false, system = null) {
  const listeners = new Map();
  const makeElement = () => ({ children: [], attributes: {}, value: '', textContent: '', events: {}, parentNode: null, rendered: true, focusCalls: 0,
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    append(...children) { for (const child of children) this.appendChild(child); },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(key, handler) { this.events[key] = handler; },
    contains(node) { return node === this || this.children.some(child => child.contains(node)); },
    get disabled() { return this._disabled === true; },
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; },
    get isConnected() { return this === document.documentElement || this.parentNode?.isConnected === true; },
    closest() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.inert) return node; return null; },
    getClientRects() { for (let node = this; node; node = node.parentNode) if (!node.rendered) return []; return this.isConnected && !this.closest() ? [{}] : []; },
    focus(options) { if (this.disabled || !this.getClientRects().length) return; document.activeElement = this; this.focusCalls++; this.focusOptions = options; },
    remove() { if (this.parentNode) { if (this.contains(document.activeElement)) document.activeElement = document.body; this.parentNode.children = this.parentNode.children.filter(child => child !== this); } this.parentNode = null; },
  });
  const buttons = [makeElement(), makeElement()];
  const classes = new Set();
  const body = Object.assign(makeElement(), { dataset: {}, classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); } } });
  const document = { body, documentElement: Object.assign(makeElement(), { style: {} }), activeElement: body, hidden: false, visibilityState: 'visible', querySelectorAll: () => buttons, createElement: makeElement };
  document.documentElement.appendChild(body);
  let language = 'zh-CN', languageHook = null;
  const window = {
    addEventListener(key, handler) {
      const previous = listeners.get(key);
      listeners.set(key, event => { event.storageArea ??= localStorage; previous?.(event); handler(event); });
    },
    SubHubI18n: { getLang: () => language, setLang(value) { language = value; languageHook?.(); } },
  };
  const media = new Map();
  if (system) window.matchMedia = query => {
    const result = { matches: query.includes('color-scheme') ? system.dark : system.reduce, events: [],
      addEventListener(name, callback) { this.events.push(callback); } };
    media.set(query, result); return result;
  };
  const localStorage = {
    getItem(key) { if (blocked) throw new Error('blocked'); return values.get(key); },
    setItem(key, value) { if (blocked) throw new Error('blocked'); values.set(key, value); },
  };
  runInNewContext(source, { window, document, localStorage });
  const api = window.SubHubPanelPreferences;
  api.bind({ iconHTML: name => name });
  const parent = makeElement(); body.appendChild(parent);
  const root = api.mount(parent);
  return { api, body, classes, buttons, root, parent, values, listeners, media, document, window, localStorage, setLanguageHook: callback => { languageHook = callback; } };
}

test('preferences reuse the existing theme key and persist density without storing account data', () => {
  const values = new Map([['subhub_theme', 'light'], ['subhub_density', 'compact']]);
  const view = fixture(values);
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.body.dataset.density, 'compact');
  assert.equal(view.buttons[0].textContent, '');
  assert.equal(view.buttons[0].innerHTML, 'sun');
  assert.equal(view.buttons[0].attributes['aria-label'], '切换为深色主题');
  view.api.toggleTheme();
  view.api.setDensity('comfortable');
  assert.equal(values.get('subhub_theme'), 'dark');
  assert.equal(values.get('subhub_density'), 'comfortable');
  const restored = fixture(values);
  assert.equal(restored.classes.has('light'), false);
  assert.equal(restored.body.dataset.density, 'comfortable');
});

test('unavailable storage keeps theme and density usable for the current page', () => {
  const view = fixture(new Map(), true);
  view.api.setTheme('light');
  view.api.setDensity('compact');
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.body.dataset.density, 'compact');
  assert.match(view.root.children[2].textContent, /无法保存/);
  assert.equal(view.api.setTheme('injected'), false);
  assert.equal(view.api.setDensity('tiny'), false);
});

function languageFixture(values) {
  const view = fixture(values);
  const { window, localStorage } = view;
  const i18n = readFileSync(new URL('../static/panel-i18n.js', import.meta.url), 'utf8');
  runInNewContext(i18n, { window, localStorage, document: { documentElement: view.document.documentElement } });
  window.SubHubI18n.bind({ onChange: view.api.applyTheme });
  const blocked = new Set();
  localStorage.setItem = (key, value) => {
    if (blocked.has(key)) throw new Error('test-quota');
    view.values.set(key, value);
  };
  return { ...view, blocked, status: view.root.children[2] };
}

function trackStatus(status) {
  const messages = [];
  let text = status.textContent;
  Object.defineProperty(status, 'textContent', {
    get() { return text; },
    set(value) { messages.push(value); text = value; },
  });
  return messages;
}

test('import and reset announce only the final combined persistence result', () => {
  for (const action of ['import', 'reset']) {
    const view = languageFixture();
    view.blocked.add('subhub_lang').add('subhub_motion');
    const messages = trackStatus(view.status);
    if (action === 'import') {
      view.api.previewImport(JSON.stringify({ version: 2, preferences: { theme: 'light', density: 'compact', language: 'en', motion: 'reduce' } }));
      assert.equal(view.api.applyImport(), true);
    } else view.api.resetPreferences();
    assert.match(view.status.textContent, /无法保存外观和语言偏好/);
    assert.deepEqual(messages, [view.status.textContent], action);
  }
});

test('visible preference status preserves language failures through import, reset and independent writes', () => {
  const view = languageFixture();
  const { window, blocked, status } = view;
  blocked.add('subhub_lang');
  view.api.previewImport(JSON.stringify({ version: 2, preferences: { theme: 'light', density: 'compact', language: 'en', motion: 'reduce' } }));
  assert.equal(view.api.applyImport(), true);
  assert.equal(view.api.snapshot().preferences.language, 'en');
  assert.equal(view.values.has('subhub_lang'), false);
  assert.match(status.textContent, /无法保存语言偏好/);
  view.api.resetPreferences();
  assert.match(status.textContent, /无法保存语言偏好/);
  blocked.add('subhub_theme');
  view.api.setTheme('light');
  view.values.set('subhub_density', 'compact');
  view.listeners.get('storage')({ key: 'subhub_density' });
  assert.equal(view.api.snapshot().preferences.density, 'compact');
  assert.equal(view.api.getEffectiveTheme(), 'light');
  assert.match(status.textContent, /无法保存外观和语言偏好/);
  view.values.set('subhub_lang', 'en');
  view.listeners.get('storage')({ key: 'subhub_lang' });
  assert.equal(view.api.snapshot().preferences.language, 'en');
  assert.match(status.textContent, /无法保存外观偏好/);
  blocked.delete('subhub_theme');
  view.api.setTheme('light');
  assert.doesNotMatch(status.textContent, /无法保存/);
  window.SubHubI18n.setLang('zh-CN');
  assert.match(status.textContent, /无法保存语言偏好/);
  view.values.clear();
  view.listeners.get('storage')({ key: null });
  assert.equal(view.api.getEffectiveTheme(), 'dark');
  assert.equal(view.api.snapshot().preferences.language, 'zh-CN');
  assert.doesNotMatch(status.textContent, /无法保存/);
});

test('session storage events never discard unsaved language, motion or layout', () => {
  for (const key of [null, 'subhub_lang', 'subhub_motion', 'subhub_layout_mode']) {
    const view = languageFixture();
    const sessionStorage = new Map();
    view.blocked.add('subhub_lang').add('subhub_motion').add('subhub_layout_mode');
    view.api.setLayout('focus');
    view.api.previewImport(JSON.stringify({ version: 2, preferences: { theme: 'light', density: 'compact', language: 'en', motion: 'reduce' } }));
    view.api.applyImport();
    assert.match(view.status.textContent, /无法保存外观和语言偏好/);
    view.listeners.get('storage')({ key, storageArea: sessionStorage });
    assert.equal(view.api.snapshot().preferences.language, 'en');
    assert.equal(view.body.dataset.motion, 'reduce');
    assert.equal(view.api.getLayout(), 'focus');
    assert.match(view.status.textContent, /无法保存外观和语言偏好/);
  }
});

test('a local clear publishes one consistent status after both listeners reload', () => {
  const view = languageFixture(new Map([['subhub_lang', 'en'], ['subhub_layout_mode', 'wide']]));
  view.blocked.add('subhub_lang').add('subhub_layout_mode');
  view.api.resetPreferences();
  assert.match(view.status.textContent, /无法保存外观和语言偏好/);
  const announcements = trackStatus(view.status);
  view.values.clear();
  view.listeners.get('storage')({ key: null, storageArea: view.localStorage });
  assert.equal(announcements.length, 1);
  assert.doesNotMatch(announcements[0], /无法保存/);
  assert.equal(view.api.snapshot().preferences.language, 'zh-CN');
  assert.equal(view.api.getLayout(), 'auto');
});

test('a partial read failure on clear keeps only the affected warning until its own recovery', () => {
  for (const key of ['subhub_lang', 'subhub_layout_mode']) {
    const view = languageFixture();
    view.blocked.add('subhub_lang').add('subhub_layout_mode');
    view.api.setLayout('focus');
    view.window.SubHubI18n.setLang('en');
    const read = view.localStorage.getItem;
    view.localStorage.getItem = name => {
      if (name === key) throw new Error('test-read');
      return read(name);
    };
    const messages = trackStatus(view.status);
    view.listeners.get('storage')({ key: null, storageArea: view.localStorage });
    assert.match(view.status.textContent, key === 'subhub_lang' ? /无法保存语言偏好/ : /无法保存外观偏好/);
    assert.deepEqual(messages, [view.status.textContent]);
    assert.equal(view.api.snapshot().preferences.language, key === 'subhub_lang' ? 'en' : 'zh-CN');
    assert.equal(view.api.getLayout(), key === 'subhub_layout_mode' ? 'focus' : 'auto');
    view.localStorage.getItem = read;
    view.listeners.get('storage')({ key, storageArea: view.localStorage });
    assert.doesNotMatch(view.status.textContent, /无法保存/);
    assert.equal(view.api.snapshot().preferences.language, 'zh-CN');
    assert.equal(view.api.getLayout(), 'auto');
  }
});

test('motion and layout controls retain independent warnings across retries and external reads', () => {
  const view = languageFixture();
  const change = (index, value) => {
    const select = view.root.children[1].children[index].children[1];
    select.value = value;
    select.events.change();
    assert.equal(select.value, value);
  };
  view.blocked.add('subhub_motion').add('subhub_layout_mode');
  change(3, 'reduce');
  change(4, 'wide');
  assert.equal(view.body.dataset.motion, 'reduce');
  assert.equal(view.body.dataset.layout, 'wide');
  assert.match(view.status.textContent, /无法保存外观偏好/);
  view.blocked.delete('subhub_motion');
  change(3, 'system');
  assert.equal(view.values.get('subhub_motion'), 'system');
  assert.match(view.status.textContent, /无法保存外观偏好/);
  view.values.set('subhub_layout_mode', 'focus');
  view.listeners.get('storage')({ key: 'subhub_layout_mode', storageArea: view.localStorage });
  assert.equal(view.body.dataset.layout, 'focus');
  assert.equal(view.root.children[1].children[4].children[1].value, 'focus');
  assert.doesNotMatch(view.status.textContent, /无法保存/);
});

test('a partial quota failure stays visible through import and unrelated changes until the failed key saves', () => {
  const values = new Map([['subhub_theme', 'dark']]);
  const view = fixture(values), status = view.root.children[2];
  const write = values.set;
  values.set = function (key, value) {
    if (key === 'subhub_theme') throw new Error('test-quota');
    return write.call(this, key, value);
  };
  view.api.previewImport(JSON.stringify({ version: 2, preferences: { theme: 'light', density: 'compact', language: 'en', motion: 'reduce' } }));
  assert.equal(view.api.applyImport(), true);
  assert.equal(view.api.getEffectiveTheme(), 'light');
  assert.equal(values.get('subhub_theme'), 'dark');
  assert.equal(values.get('subhub_motion'), 'reduce');
  assert.match(status.textContent, /无法保存/);
  values.set('subhub_density', 'comfortable');
  view.listeners.get('storage')({ key: 'subhub_density' });
  assert.equal(view.body.dataset.density, 'comfortable');
  assert.equal(view.api.getEffectiveTheme(), 'light');
  view.api.setLayout('wide');
  assert.match(status.textContent, /无法保存/);
  values.set = write;
  view.api.setTheme('light');
  assert.equal(fixture(values).api.getEffectiveTheme(), 'light');
  assert.doesNotMatch(status.textContent, /无法保存/);
});

test('reset does not overwrite a failed storage warning', () => {
  const view = fixture(new Map(), true), status = view.root.children[2];
  view.api.setDensity('compact');
  view.api.resetPreferences();
  assert.equal(view.body.dataset.density, 'comfortable');
  assert.match(status.textContent, /无法保存/);
});

test('the layout shortcut only handles fresh admin keystrokes outside dialogs and editors', () => {
  const view = fixture(), dialogFocusStack = [], handlers = new Map();
  const start = app.indexOf("document.addEventListener('keydown', e => {", app.indexOf('/* 数字键'));
  const end = app.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const roleCheck = app.match(/^function isAdmin\(\) \{.*\}$/m);
  assert.ok(roleCheck);
  const state = { me: { authenticated: false, role: 'user' } };
  let sessionCurrent = true, preventions = 0;
  runInNewContext(roleCheck[0] + '\n' + app.slice(start, end), {
    document: { addEventListener: (name, callback) => handlers.set(name, callback) },
    SubHubPanelPreferences: view.api, SubHubSessionBoundary: { check: () => sessionCurrent },
    state, dialogFocusStack, $: () => ({ hidden: true }),
  });
  const press = options => handlers.get('keydown')({ key: 'l', ctrlKey: true, repeat: false, isComposing: false,
    keyCode: 0, defaultPrevented: false, altKey: false, shiftKey: false, target: view.body,
    preventDefault() { preventions++; }, ...options });
  for (const [authenticated, role] of [[false, 'user'], [false, 'admin'], [true, 'user']]) {
    state.me = { authenticated, role };
    press();
    press({ ctrlKey: false, metaKey: true });
    assert.equal(view.values.has('subhub_layout_mode'), false);
  }
  assert.equal(preventions, 0);
  view.api.toggleTheme();
  assert.equal(view.classes.has('light'), true);
  state.me = { authenticated: true, role: 'admin' };
  sessionCurrent = false;
  press();
  sessionCurrent = true;
  dialogFocusStack.push({});
  press();
  dialogFocusStack.pop();
  for (const event of [{ defaultPrevented: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 },
    { target: { closest: () => ({}) } }]) press(event);
  assert.equal(view.values.has('subhub_layout_mode'), false);
  assert.equal(preventions, 0);
  press();
  assert.equal(preventions, 1);
  assert.equal(view.values.get('subhub_layout_mode'), 'wide');
  state.me.role = 'user';
  press({ ctrlKey: false, metaKey: true });
  assert.equal(preventions, 1);
  assert.equal(view.api.getLayout(), 'wide');
});

test('external preference changes update controls and invalid persisted values use safe defaults', () => {
  const values = new Map([['subhub_theme', '<img>'], ['subhub_density', 'smallest']]);
  const view = fixture(values);
  assert.equal(view.body.dataset.density, 'comfortable');
  values.set('subhub_theme', 'light');
  values.set('subhub_density', 'compact');
  view.listeners.get('storage')({ key: 'subhub_theme' });
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.root.children[1].children[0].children[1].value, 'light');
  assert.equal(view.body.dataset.density, 'compact');
  view.values.clear();
  view.listeners.get('storage')({ key: null });
  assert.equal(view.classes.has('light'), false);
  assert.equal(view.body.dataset.density, 'comfortable');
});

test('removed and malformed preferences match a fresh load and a clear resolves outstanding write failures', () => {
  const values = new Map([['subhub_theme', 'light'], ['subhub_density', 'compact'], ['subhub_motion', 'reduce'], ['subhub_layout_mode', 'wide']]);
  const view = fixture(values);
  for (const key of [...values.keys()]) {
    if (key === 'subhub_theme' || key === 'subhub_motion') values.delete(key);
    else values.set(key, 'test-invalid');
    view.listeners.get('storage')({ key });
    const reloaded = fixture(values);
    assert.equal(JSON.stringify(view.api.snapshot()), JSON.stringify(reloaded.api.snapshot()));
    assert.equal(view.api.getLayout(), reloaded.api.getLayout());
  }
  values.set = () => { throw new Error('test-quota'); };
  view.api.setTheme('light');
  assert.match(view.root.children[2].textContent, /无法保存/);
  values.clear();
  view.listeners.get('storage')({ key: null });
  assert.equal(view.api.getEffectiveTheme(), 'dark');
  assert.doesNotMatch(view.root.children[2].textContent, /无法保存/);
});

test('the module mounts into a caller-selected settings location without duplicating controls', () => {
  const view = fixture();
  const previous = view.root;
  const next = view.api.mount(view.parent);
  assert.notEqual(previous, next);
  assert.equal(view.parent.children.length, 1);
  assert.equal(next.children[0].textContent, '面板偏好中心');
});

test('preference JSON permits only a bounded versioned appearance schema', () => {
  const view = fixture();
  const valid = { version: 1, preferences: { theme: 'light', density: 'compact', language: 'en' } };
  const transferPreview = view.root.children[3].children[4];
  assert.equal(transferPreview.tabIndex, -1);
  for (const invalid of [null, [], { ...valid, token: 'secret' }, { version: 2, preferences: valid.preferences },
    { version: 1, preferences: { ...valid.preferences, api: 'secret' } },
    { version: 1, preferences: { ...valid.preferences, theme: '<img>' } }]) {
    assert.equal(view.api.normalize(invalid), null);
  }
  assert.equal(view.api.previewImport('x'.repeat(4097)), null);
  assert.equal(view.api.previewImport('{bad json'), null);
  assert.equal(view.api.applyImport(), false);
  assert.equal(view.classes.has('light'), false);
  assert.ok(view.api.previewImport(JSON.stringify(valid)));
  assert.equal(transferPreview.tabIndex, 0);
  assert.equal(view.classes.has('light'), false);
  assert.equal(view.api.applyImport(), true);
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.body.dataset.density, 'compact');
  assert.deepEqual(JSON.parse(view.api.exportSettings()), { version: 2, preferences: { ...valid.preferences, motion: 'system' } });
  assert.deepEqual([...view.values.keys()].sort(), ['subhub_density', 'subhub_motion', 'subhub_theme']);
  assert.equal(view.api.applyImport(), false);
});

test('editing import JSON invalidates the captured preview before applying', () => {
  const view = fixture();
  const json = JSON.stringify({ version: 1, preferences: { theme: 'light', density: 'compact', language: 'en' } });
  view.api.previewImport(json);
  const input = view.root.children[3].children[1].children[1];
  const transferPreview = view.root.children[3].children[4];
  assert.equal(transferPreview.tabIndex, 0);
  input.events.input();
  assert.equal(transferPreview.tabIndex, -1);
  assert.equal(view.api.applyImport(), false);
  assert.equal(view.classes.has('light'), false);
});

test('applying a focused preference preview restores focus after the confirm button is disabled', () => {
  for (const fallback of [false, true]) {
    const view = fixture(), tools = view.root.children[3], input = tools.children[1].children[1], apply = tools.children[2].children[1], preview = tools.children[4];
    view.api.previewImport(JSON.stringify({ version: 2, preferences: { theme: 'light', density: 'compact', language: 'en', motion: 'reduce' } }));
    apply.focus(); assert.equal(view.document.activeElement, apply);
    if (fallback) preview.hidden = true;
    assert.equal(view.api.applyImport(), true);
    assert.equal(apply.disabled, true);
    assert.equal(view.document.activeElement, fallback ? input : preview);
    assert.equal(view.document.activeElement.focusOptions.preventScroll, true);
  }
});

test('preference application never steals external focus or focuses hidden and replaced content', () => {
  for (const scenario of ['unfocused', 'external', 'hidden', 'inert', 'unrendered', 'document', 'visibility', 'detached', 'remounted']) {
    const view = fixture(), tools = view.root.children[3], apply = tools.children[2].children[1], input = tools.children[1].children[1], preview = tools.children[4];
    const outside = view.document.createElement('button'); view.body.appendChild(outside);
    view.api.previewImport(JSON.stringify({ version: 1, preferences: { theme: 'light', density: 'compact', language: 'en' } }));
    if (scenario === 'unfocused') outside.focus(); else apply.focus();
    view.setLanguageHook(() => {
      if (scenario === 'external') outside.focus();
      if (scenario === 'hidden') view.root.hidden = true;
      if (scenario === 'inert') view.root.inert = true;
      if (scenario === 'unrendered') view.root.rendered = false;
      if (scenario === 'document') view.document.hidden = true;
      if (scenario === 'visibility') view.document.visibilityState = 'hidden';
      if (scenario === 'detached') view.parent.remove();
      if (scenario === 'remounted') view.api.mount(view.parent);
    });
    assert.equal(view.api.applyImport(), true);
    assert.equal(view.document.activeElement, ['unfocused', 'external'].includes(scenario) ? outside : view.body, scenario);
    assert.equal(preview.focusCalls, 0, scenario); assert.equal(input.focusCalls, 0, scenario);
  }
});

test('export copy failure keeps a manual preview and stale clipboard completion cannot override new work', async () => {
  const view = fixture();
  view.api.bind({ copyText: async () => false });
  assert.equal(await view.api.copySettings(), false);
  const tools = view.root.children[3];
  assert.match(tools.children[3].textContent, /手动复制/);
  assert.match(tools.children[4].textContent, /"version": 2/);
  let finish;
  view.api.bind({ copyText: () => new Promise(resolve => { finish = resolve; }) });
  const copying = view.api.copySettings();
  view.api.previewImport('invalid');
  assert.equal(tools.children[4].tabIndex, -1);
  finish(true);
  await copying;
  assert.match(tools.children[3].textContent, /无法预览/);
});

test('density styling preserves 44px touch controls and labeled preference controls', () => {
  const view = fixture();
  assert.equal(view.root.attributes['aria-labelledby'], 'panelPreferencesTitle');
  assert.equal(view.root.children[2].attributes['aria-live'], 'polite');
  assert.match(css, /body\[data-density\] \.node-check \{ min-height: 44px; min-width: 44px; \}/);
  assert.match(css, /select \{ min-height: 44px/);
});

test('system theme resolves live changes once without replacing the chosen mode', () => {
  const view = fixture(new Map([['subhub_theme', 'system']]), false, { dark: true, reduce: false });
  const query = view.media.get('(prefers-color-scheme: dark)');
  assert.equal(view.api.getEffectiveTheme(), 'dark');
  assert.equal(view.document.documentElement.style.colorScheme, 'dark');
  view.api.mount(view.parent); view.api.applyTheme();
  assert.equal(query.events.length, 1);
  query.matches = false; query.events[0]();
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.api.snapshot().preferences.theme, 'system');
  view.api.toggleTheme();
  assert.equal(view.api.snapshot().preferences.theme, 'dark');
  query.matches = true; query.events[0]();
  assert.equal(view.api.getEffectiveTheme(), 'dark');
});

test('reduced motion honors system preference and an explicit reduction survives storage failure', () => {
  const view = fixture(new Map(), true, { dark: false, reduce: true });
  const query = view.media.get('(prefers-reduced-motion: reduce)');
  assert.equal(view.body.dataset.motion, 'reduce');
  query.matches = false; query.events[0]();
  assert.equal(view.body.dataset.motion, 'normal');
  assert.equal(view.api.setMotion('reduce'), true);
  assert.equal(view.body.dataset.motion, 'reduce');
  assert.equal(view.api.setMotion('unsafe'), false);
  assert.match(view.root.children[2].textContent, /无法保存/);
  const styles = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
  assert.match(styles, /body\[data-motion="reduce"\][^{]*\{[^}]*scroll-behavior: auto !important/s);
});

test('version two is strictly validated and version one imports reset motion to system', () => {
  const view = fixture();
  const preferences = { theme: 'system', density: 'compact', language: 'en', motion: 'reduce' };
  assert.ok(view.api.previewImport(JSON.stringify({ version: 2, preferences })));
  assert.equal(view.api.applyImport(), true);
  assert.equal(view.api.getEffectiveTheme(), 'dark');
  assert.equal(view.body.dataset.motion, 'reduce');
  for (const invalid of [{ ...preferences, motion: 'normal' }, { ...preferences, account: 'secret' }, { theme: 'system', density: 'compact', language: 'en' }]) {
    assert.equal(view.api.normalize({ version: 2, preferences: invalid }), null);
  }
  assert.ok(view.api.previewImport(JSON.stringify({ version: 1, preferences: { theme: 'light', density: 'comfortable', language: 'zh-CN' } })));
  view.api.applyImport();
  assert.equal(view.api.snapshot().preferences.motion, 'system');
  view.values.set('subhub_theme', 'system'); view.values.set('subhub_motion', 'reduce');
  view.listeners.get('storage')({ key: 'subhub_motion' });
  assert.equal(view.body.dataset.motion, 'reduce');
  view.values.clear(); view.listeners.get('storage')({ key: null });
  assert.equal(view.api.snapshot().preferences.theme, 'dark');
  assert.equal(view.body.dataset.motion, 'normal');
});
