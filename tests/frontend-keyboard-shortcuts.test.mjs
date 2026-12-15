import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/keyboard-shortcuts.js', import.meta.url), 'utf8');
function fixture(focusHelpers = {}, storage = new Map()) {
  let identity = { admin: true, epoch: 1 }, page = true, modal = false;
  const listeners = new Map();
  const languageObservers = [];
  let language = 'zh-CN';
  const document = { activeElement: null, documentElement: { lang: 'zh-CN' } };
  function element() {
    return { hidden: false, disabled: false, checked: false, children: [], attributes: {}, events: {},
      getClientRects() { return this.hidden ? [] : [1]; },
      closest() { return null; }, contains(node) { return this.children.includes(node) || this.children.some(child => child.contains?.(node)); },
      setAttribute(name, value) { this.attributes[name] = value; },
      append(...nodes) { this.children.push(...nodes); }, appendChild(node) { this.children.push(node); },
      addEventListener(name, callback) { this.events[name] = callback; },
      focus() { document.activeElement = this; listeners.get('focusin')?.({ target: this }); }, click() { this.checked = !this.checked; this.events.click?.({ target: this }); },
    };
  }
  const list = Array.from({ length: 3 }, () => {
    const row = element(), name = element(), checkbox = element();
    name.closest = query => query === '.node-row' ? row : null;
    row.querySelector = query => query === '.node-name' ? name : checkbox;
    row.name = name; row.checkbox = checkbox; return row;
  });
  list[2].hidden = true;
  const search = element(), parent = element();
  Object.assign(document, { body: element(), createElement: element,
    addEventListener(name, callback) { listeners.set(name, callback); },
    getElementById: () => search,
    querySelectorAll(query) { return query === '#nodeList .node-row' ? list : modal ? [element()] : []; },
  });
  const storageListeners = new Map();
  const context = { document, SubHubI18n: { getLang: () => language }, MutationObserver: class { constructor(callback) { this.callback = callback; } observe(target, options) { languageObservers.push({ callback: this.callback, target, options }); } }, localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) }, addEventListener(name, callback) { storageListeners.set(name, callback); } };
  runInNewContext(script, context);
  const api = context.SubHubKeyboardShortcuts;
  api.bind({ getSession: () => identity, isNodePage: () => page, ...focusHelpers }); api.mount(parent);
  function key(key, options = {}) {
    const event = { key, target: document.activeElement, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...options };
    listeners.get('keydown')(event); return event;
  }
  return { api, list, search, document, parent, key, listeners, storage, storageListeners, languageObservers, mask: document.body.children[0],
    setLanguage(value) { language = value; document.documentElement.lang = value; for (const observer of languageObservers) observer.callback(); },
    setSession(value) { identity = value; }, setPage(value) { page = value; }, setModal(value) { modal = value; } };
}

test('list navigation and selection only use rendered visible nodes and no write action', () => {
  const view = fixture();
  view.key('ArrowDown'); assert.equal(view.document.activeElement, view.list[0].name);
  view.key('j'); assert.equal(view.document.activeElement, view.list[1].name);
  view.key('j'); assert.equal(view.document.activeElement, view.list[1].name);
  view.key('x'); assert.equal(view.list[1].checkbox.checked, true);
  assert.match(view.mask.children[0].children[2].textContent, /已选择节点/);
  view.key('a'); assert.equal(view.list[0].checkbox.checked, true);
  assert.match(view.mask.children[0].children[2].textContent, /已选择当前显示的 2 个节点/);
  assert.equal(view.list[2].checkbox.checked, false);
  view.key('a'); assert.equal(view.list[0].checkbox.checked, false);
  view.key('/'); assert.equal(view.document.activeElement, view.search);
  assert.match(view.mask.children[0].children[2].textContent, /已聚焦节点搜索/);
});

test('select-all leaves the key and live feedback untouched when no visible selection is actionable', () => {
  const view = fixture();
  view.list.forEach(row => { row.checkbox.disabled = true; });
  const status = view.mask.children[0].children[2];
  status.textContent = 'Existing status';
  const event = view.key('a');
  assert.equal(event.prevented, undefined);
  assert.equal(status.textContent, 'Existing status');
  assert.equal(view.list.every(row => !row.checkbox.checked), true);
});

test('Home and End jump to the first and last currently rendered node', () => {
  const view = fixture();
  view.key('End'); assert.equal(view.document.activeElement, view.list[1].name);
  assert.match(view.mask.children[0].children[2].textContent, /已聚焦第 2 个当前显示节点/);
  view.key('Home'); assert.equal(view.document.activeElement, view.list[0].name);
  assert.match(view.mask.children[0].children[1].textContent, /Home \/ End/);
});

test('custom mappings reject duplicate or reserved keys and leave the previous mapping intact', () => {
  const view = fixture();
  const value = { enabled: true, keys: { search: 's', next: 'n', previous: 'p', select: 't', all: 'z' } };
  assert.equal(view.api.configure(value), true);
  for (const invalid of ['1', 'Tab', '?', 'ArrowDown', 'Ctrl+k', 'S', 'Escape', ' ']) {
    assert.equal(view.api.configure({ ...value, keys: { ...value.keys, search: invalid } }), false);
  }
  assert.equal(view.api.configure({ ...value, keys: { ...value.keys, search: 'n' } }), false);
  assert.equal(view.api.configure({ ...value, token: 'secret' }), false);
  view.key('n'); assert.equal(view.document.activeElement, view.list[0].name);
  view.key('t'); assert.equal(view.list[0].checkbox.checked, true);
  view.key('s'); assert.equal(view.document.activeElement, view.search);
  assert.equal(view.key('/').prevented, undefined);
  view.key('?'); assert.match(view.mask.children[0].children[1].textContent, /s 聚焦搜索/);
});

test('settings mount supports disabling, default restoration and browser-only persistence', () => {
  const view = fixture();
  const panel = view.api.mountSettings(view.parent);
  assert.ok(panel);
  const enabled = panel.children[2].children[0], save = panel.children[4], reset = panel.children[5];
  enabled.checked = false; save.click();
  assert.equal(view.api.snapshot().enabled, false);
  assert.match(panel.children[6].textContent, /快捷键已应用并保存在此浏览器/);
  assert.equal(view.key('ArrowDown').prevented, undefined);
  assert.equal(view.key('/').prevented, undefined);
  view.key('?'); assert.equal(view.api.isOpen(), true); view.key('Escape');
  reset.click();
  assert.equal(view.api.snapshot().enabled, true);
  view.key('/'); assert.equal(view.document.activeElement, view.search);
  assert.equal(view.storage.size, 1);
  const persisted = JSON.parse(view.storage.get('subhub_shortcuts_v1'));
  assert.deepEqual(Object.keys(persisted).sort(), ['enabled', 'keys']);
  assert.equal(fixture({}, view.storage).api.snapshot().keys.search, '/');
});

test('language changes refresh shortcut settings and the open help dialog', () => {
  const view = fixture();
  const panel = view.api.mountSettings(view.parent);
  const trigger = view.parent.children[0];
  trigger.click();
  const dialog = view.mask.children[0];
  assert.equal(panel.children[0].textContent, '自定义节点快捷键');
  assert.equal(dialog.children[0].textContent, '键盘快捷键');
  view.setLanguage('en');
  assert.equal(panel.children[0].textContent, 'Customize keyboard shortcuts');
  assert.equal(panel.children[6].textContent, 'Shortcut preferences are stored only in this browser; no account or node data is included.');
  assert.equal(trigger.textContent, 'Shortcuts ?');
  assert.equal(dialog.children[0].textContent, 'Keyboard shortcuts');
  assert.match(dialog.children[1].textContent, /Node workspace/);
  assert.equal(dialog.children[3].textContent, 'Close help');
});

test('explicit shortcut recording accepts only a unique safe single key and saves only on apply', () => {
  const view = fixture();
  const panel = view.api.mountSettings(view.parent);
  const fields = panel.children[3];
  const searchField = fields.children[0];
  const input = searchField.children[0].children[0].children[0];
  const record = searchField.children[0].children[1];
  record.click();
  assert.equal(record.attributes['aria-pressed'], 'true');
  assert.equal(view.key('a').prevented, true);
  assert.equal(input.value, '/');
  assert.equal(record.attributes['aria-pressed'], 'true');
  assert.match(panel.children[6].textContent, /已分配/);
  assert.equal(view.key('q').prevented, true);
  assert.equal(input.value, 'q');
  assert.equal(view.api.snapshot().keys.search, '/');
  assert.equal(view.storage.size, 0);
  panel.children[4].click();
  assert.equal(view.api.snapshot().keys.search, 'q');
  assert.equal(JSON.parse(view.storage.get('subhub_shortcuts_v1')).keys.search, 'q');
});

test('typed key conflicts and reserved keys are announced before apply and cannot be saved', () => {
  const view = fixture();
  const panel = view.api.mountSettings(view.parent);
  const [searchField, nextField, previousField] = panel.children[3].children;
  const search = searchField.children[0].children[0].children[0], next = nextField.children[0].children[0].children[0];
  const save = panel.children[4], feedback = panel.children[6];
  search.value = 'j'; search.events.input();
  assert.equal(search.attributes['aria-invalid'], 'true');
  assert.equal(next.attributes['aria-invalid'], 'true');
  assert.equal(save.disabled, true);
  assert.match(feedback.textContent, /“j”重复分配/);
  save.click();
  assert.equal(view.storage.size, 0);
  assert.equal(view.api.snapshot().keys.search, '/');

  search.value = '1'; search.events.input();
  assert.equal(search.attributes['aria-invalid'], 'true');
  assert.equal(next.attributes['aria-invalid'], 'false');
  assert.match(feedback.textContent, /只支持未组合的小写字母/);
  search.value = 'q'; search.events.input();
  assert.equal(save.disabled, false);
  assert.equal(search.attributes['aria-invalid'], 'false');
  assert.equal(previousField.children[0].children[0].children[0].attributes['aria-invalid'], 'false');
  assert.match(feedback.textContent, /草稿无冲突/);
  save.click();
  assert.equal(JSON.parse(view.storage.get('subhub_shortcuts_v1')).keys.search, 'q');
});

test('successive recordings validate the current draft and keep other edits until apply', () => {
  let changes = 0;
  const view = fixture({ onChange() { changes++; } });
  const panel = view.api.mountSettings(view.parent);
  const enabled = panel.children[2].children[0];
  const [search, next, previous] = panel.children[3].children.map(field => field.children[0]);
  enabled.checked = false;
  previous.children[0].children[0].value = 'p';
  search.children[1].click();
  view.key('q');
  next.children[1].click();
  assert.equal(search.children[0].children[0].value, 'q');
  assert.equal(previous.children[0].children[0].value, 'p');
  assert.equal(enabled.checked, false);
  for (const conflict of ['p', 'q']) {
    view.key(conflict);
    assert.match(panel.children[6].textContent, /已分配/);
    assert.equal(next.children[1].attributes['aria-pressed'], 'true');
  }
  view.key('/');
  assert.equal(next.children[0].children[0].value, '/');
  view.setLanguage('en');
  assert.equal(view.storage.size, 0);
  assert.equal(changes, 0);
  assert.equal(view.api.snapshot().keys.search, '/');
  panel.children[4].click();
  assert.equal(changes, 1);
  assert.deepEqual(JSON.parse(view.storage.get('subhub_shortcuts_v1')), {
    enabled: false, keys: { search: 'q', next: '/', previous: 'p', select: 'x', all: 'a' },
  });
});

test('a storage update refreshes applied shortcuts without overwriting an unsaved draft', () => {
  const applied = [];
  const view = fixture({ onChange() { applied.push(view.api.snapshot().keys.next); } });
  const panel = view.api.mountSettings(view.parent);
  const next = panel.children[3].children[1].children[0].children[0].children[0];
  next.value = 'n';
  const stored = view.api.snapshot();
  stored.keys.next = 'u';
  view.storage.set('subhub_shortcuts_v1', JSON.stringify(stored));
  view.storageListeners.get('storage')({ key: 'subhub_shortcuts_v1' });
  assert.deepEqual(applied, ['u']);
  assert.equal(next.value, 'n');
  assert.match(panel.children[6].textContent, /保留了你的草稿/);
  panel.children[4].click();
  assert.deepEqual(applied, ['u', 'n']);
});

test('recording cancels on Escape, Tab, focus drift and session clear without capturing text input', () => {
  const view = fixture();
  const panel = view.api.mountSettings(view.parent);
  const field = panel.children[3].children[0];
  const input = field.children[0].children[0].children[0];
  const record = field.children[0].children[1];
  record.click();
  assert.equal(view.key('Escape').prevented, true);
  assert.equal(record.attributes['aria-pressed'], 'false');
  record.click();
  assert.equal(view.key('Tab').prevented, undefined);
  assert.equal(record.attributes['aria-pressed'], 'false');
  record.click();
  input.focus();
  assert.equal(record.attributes['aria-pressed'], 'false');
  assert.equal(view.key('q').prevented, undefined);
  assert.equal(input.value, '/');
  assert.equal(record.attributes['aria-pressed'], 'false');
  input.value = 'q';
  record.click(); view.api.clear();
  assert.equal(input.value, '/');
  assert.equal(record.attributes['aria-pressed'], 'false');
  assert.equal(view.api.configure({ enabled: true, keys: { search: '/', next: 'j', previous: 'k', select: 'x', all: 'a' } }), true);
});

test('recording never consumes browser modifier shortcuts or persists before apply', () => {
  const view = fixture();
  const panel = view.api.mountSettings(view.parent);
  const field = panel.children[3].children[0];
  const input = field.children[0].children[0].children[0], record = field.children[0].children[1];
  record.click();
  const modified = view.key('r', { ctrlKey: true });
  assert.equal(modified.prevented, undefined);
  assert.equal(record.attributes['aria-pressed'], 'true');
  assert.equal(input.value, '/');
  assert.equal(view.storage.size, 0);
  view.listeners.get('focusin')({ target: input });
  assert.equal(record.attributes['aria-pressed'], 'false');
  assert.equal(view.storage.size, 0);
});

test('storage changes validate payloads and blocked storage keeps current-page customization usable', () => {
  const view = fixture();
  view.storage.set('subhub_shortcuts_v1', JSON.stringify({ enabled: false, keys: { search: '/', next: 'j', previous: 'k', select: 'x', all: 'a' } }));
  view.storageListeners.get('storage')({ key: 'subhub_shortcuts_v1' });
  assert.equal(view.api.snapshot().enabled, false);
  view.storage.set('subhub_shortcuts_v1', '{invalid');
  view.storageListeners.get('storage')({ key: 'unrelated' });
  assert.equal(view.api.snapshot().enabled, false);
  view.storageListeners.get('storage')({ key: 'subhub_shortcuts_v1' });
  assert.equal(view.api.snapshot().enabled, true);
  const broken = fixture({}, { get() { throw new Error('blocked'); }, set() { throw new Error('blocked'); } });
  const panel = broken.api.mountSettings(broken.parent);
  assert.equal(broken.api.configure({ enabled: true, keys: { search: 's', next: 'n', previous: 'p', select: 't', all: 'z' } }), true);
  assert.match(panel.children[6].textContent, /已在本页应用，但浏览器无法保存/);
  broken.key('s'); assert.equal(broken.document.activeElement, broken.search);
});

test('help fallback makes the background inert and returns escaped programmatic focus', () => {
  const view = fixture();
  const background = { inert: false };
  view.document.body.children.unshift(background);
  view.search.focus(); view.api.open();
  const close = view.document.activeElement;
  assert.equal(background.inert, true);
  view.search.focus(); view.listeners.get('focusin')({ target: view.search });
  assert.equal(view.document.activeElement, close);
  view.key('Escape');
  assert.equal(background.inert, false);
  assert.equal(view.document.activeElement, view.search);
});

test('help uses the shared focus stack and invalidation cannot restore old account focus', () => {
  let captured, closed = 0;
  const view = fixture({
    openDialogFocus(mask, initial, origin, close) { captured = { mask, initial, origin, close }; initial.focus(); },
    closeDialogFocus() { closed++; if (captured.origin.isConnected) captured.origin.focus(); },
  });
  view.search.focus(); view.api.open();
  assert.equal(captured.mask, view.mask);
  assert.equal(captured.origin.isConnected, true);
  view.setSession({ admin: true, epoch: 2 });
  view.api.clear();
  assert.equal(closed, 1);
  assert.notEqual(view.document.activeElement, view.search);
  assert.equal(captured.origin.isConnected, false);
});

test('typing, composition, modifiers, modals and other pages suppress shortcuts', () => {
  const view = fixture();
  for (const options of [{ repeat: true }, { isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { target: { closest: () => ({}) } }]) {
    assert.equal(view.key('/', options).prevented, undefined);
  }
  view.setModal(true); assert.equal(view.key('/').prevented, undefined);
  view.setModal(false); view.setPage(false); assert.equal(view.key('/').prevented, undefined);
  view.setSession({ admin: false, epoch: 2 }); assert.equal(view.key('?').prevented, undefined);
});

test('help traps focus, closes with Escape and avoids restoring another account focus', () => {
  const view = fixture();
  const trigger = view.parent.children[0], dialog = view.mask.children[0];
  assert.equal(trigger.attributes['aria-haspopup'], 'dialog');
  assert.equal(trigger.attributes['aria-controls'], dialog.id);
  assert.equal(dialog.attributes['aria-describedby'], dialog.children[1].id);
  assert.equal(trigger.attributes['aria-keyshortcuts'], '?');
  assert.equal(trigger.attributes['aria-expanded'], 'false');
  assert.equal(view.api.isOpen(), false);
  view.search.focus(); view.key('?'); assert.equal(view.mask.hidden, false);
  assert.equal(trigger.attributes['aria-expanded'], 'true');
  assert.equal(view.api.isOpen(), true);
  const close = view.document.activeElement;
  assert.equal(view.key('Tab').prevented, true); assert.equal(view.document.activeElement, close);
  view.key('Escape'); assert.equal(view.mask.hidden, true); assert.equal(view.document.activeElement, view.search);
  assert.equal(view.api.isOpen(), false);
  view.key('?'); view.setSession({ admin: true, epoch: 2 }); view.key('Escape');
  assert.equal(view.mask.hidden, true); assert.equal(view.document.activeElement, close);
});

test('page number shortcuts follow both navigation orders and pause in unsafe contexts', () => {
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('/* 数字键 1-5');
  const end = app.indexOf('/* Escape only', start);
  const actions = [];
  let handle;
  let helpOpen = false;
  let admin = true;
  runInNewContext(app.slice(start, end), {
    document: { addEventListener(_name, callback) { handle = callback; } },
    SubHubKeyboardShortcuts: { isOpen: () => helpOpen },
    $: () => ({ hidden: true }), isAdmin: () => admin, ADMIN_PAGES: new Set(['dashboard', 'nodes', 'import', 'sub', 'settings']),
    goto: page => actions.push(page),
  });
  const key = (value, options = {}) => handle({ key: value, target: { closest: () => null }, ...options });
  helpOpen = true; key('2');
  helpOpen = false; key('2', { isComposing: true }); key('2', { ctrlKey: true }); key('2', { defaultPrevented: true });
  key('2', { target: { closest: () => ({}) } });
  assert.deepEqual(actions, []);
  key('1'); key('2'); assert.deepEqual(actions, ['dashboard', 'nodes']);
  actions.length = 0;
  admin = false;
  key('1'); key('2'); assert.deepEqual(actions, ['my-subscription', 'my-home']);
});
