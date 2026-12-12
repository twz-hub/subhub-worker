import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-settings-backup.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-settings-backup.css', import.meta.url), 'utf8');

function fixture(options = {}) {
  const storage = new Map(), events = {};
  const makeElement = () => ({ children: [], attributes: {}, events: {}, parentNode: null, value: '', textContent: '', disabled: false,
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    append(...children) { for (const child of children) this.appendChild(child); },
    replaceChildren(...children) { this.children = []; for (const child of children) this.appendChild(child); },
    addEventListener(name, callback) { this.events[name] = callback; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; },
  });
  const document = { createElement: makeElement };
  let authorized = true, epoch = 1;
  const appearance = { version: 2, preferences: { theme: 'dark', density: 'comfortable', language: 'zh-CN', motion: 'system' } };
  const shortcuts = { enabled: true, keys: { search: '/', next: 'j', previous: 'k', select: 'x', all: 'a' } };
  const calls = { appearance: [], shortcuts: [] };
  const normalizeAppearance = value => value && value.version === 2 && Object.keys(value).length === 2 &&
    value.preferences && Object.keys(value.preferences).length === 4 && ['dark', 'light', 'system'].includes(value.preferences.theme) &&
    ['comfortable', 'compact'].includes(value.preferences.density) && ['zh-CN', 'en'].includes(value.preferences.language) &&
    ['system', 'reduce'].includes(value.preferences.motion) ? value : null;
  const normalizeShortcuts = value => value && typeof value.enabled === 'boolean' && value.keys && Object.keys(value).length === 2 &&
    Object.keys(value.keys).length === 5 && ['search', 'next', 'previous', 'select', 'all'].every(key => typeof value.keys[key] === 'string' && /^[a-z/]$/.test(value.keys[key])) &&
    new Set(Object.values(value.keys)).size === 5 ? value : null;
  const prefs = { snapshot: () => appearance, normalize: normalizeAppearance,
    previewImport(value) { calls.appearance.push(['preview', value]); return normalizeAppearance(JSON.parse(value)); },
    applyImport() { calls.appearance.push(['apply']); return true; } };
  const keys = { snapshot: () => shortcuts, normalize: normalizeShortcuts, configure(value) { calls.shortcuts.push(value); return !!normalizeShortcuts(value); } };
  let language = 'zh-CN';
  const window = { SubHubPanelPreferences: prefs, SubHubKeyboardShortcuts: keys,
    SubHubI18n: { getLang: () => language, setLang(value) { language = value; } } };
  const localStorage = { getItem(key) { return storage.get(key) ?? null; }, setItem(key, value) { if (options.blocked) throw new Error('blocked'); storage.set(key, value); }, removeItem(key) { if (options.blocked) throw new Error('blocked'); storage.delete(key); } };
  const context = { window, document, localStorage };
  runInNewContext(source, context);
  const api = context.SubHubPanelSettingsBackup;
  api.bind({ authorized: () => authorized, epoch: () => epoch, copyText: options.copyText });
  const parent = makeElement(), root = api.mount(parent);
  return { api, root, parent, storage, calls, document, makeElement, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; }, getLanguage: () => language };
}

test('backup accepts only a bounded appearance-and-shortcuts envelope and confirms before applying', () => {
  const view = fixture(), value = view.api.capture();
  assert.equal(view.api.normalize({ ...value, token: 'secret' }), null);
  assert.equal(view.api.normalize({ ...value, nodes: [] }), null);
  assert.equal(view.api.normalize({ ...value, appearance: { ...value.appearance, preferences: { ...value.appearance.preferences, token: 'secret' } } }), null);
  assert.equal(view.api.normalize({ ...value, shortcuts: { ...value.shortcuts, keys: { ...value.shortcuts.keys, all: 'j' } } }), null);
  assert.equal(view.api.preview(JSON.stringify({ ...value, credential: 'secret' })), null);
  assert.equal(view.api.preview('x'.repeat(8193)), null);
  const serialized = JSON.stringify(value);
  assert.ok(view.api.preview(serialized));
  assert.equal(view.calls.appearance.length, 0);
  assert.equal(view.api.restore(), true);
  assert.equal(view.calls.appearance[0][0], 'preview');
  assert.equal(view.calls.appearance[1][0], 'apply');
  assert.equal(view.calls.shortcuts.length, 1);
  assert.equal(view.root.children[3].children.at(-1).disabled, true);
});

test('local snapshot is a single whitelisted browser key and deletion is explicitly confirmed', () => {
  const view = fixture();
  assert.equal(view.api.saveLocal(), true);
  assert.deepEqual([...view.storage.keys()], ['subhub_panel_backup_v1']);
  assert.ok(view.api.loadLocal());
  assert.equal(view.api.clearLocal(), false);
  assert.equal(view.storage.size, 1);
  assert.equal(view.api.clearLocal(), true);
  assert.equal(view.storage.size, 0);
});

test('editing, session change, or authorization loss prevents applying a stale preview', () => {
  const view = fixture(), serialized = JSON.stringify(view.api.capture());
  view.api.preview(serialized);
  view.setEpoch(2);
  assert.equal(view.api.restore(), false);
  assert.equal(view.calls.appearance.length, 0);
  view.setEpoch(1); view.api.preview(serialized); view.setAuth(false);
  assert.equal(view.api.restore(), false);
  assert.equal(view.calls.appearance.length, 0);
});

test('mount guards handlers against stale epochs and storage errors are actionable', () => {
  const view = fixture({ blocked: true });
  assert.equal(view.api.saveLocal(), false);
  assert.match(view.root.children[5].textContent, /本地存储不可用/);
  const buttons = view.root.children[3].children;
  view.setEpoch(2);
  buttons[0].events.click();
  assert.equal(view.storage.size, 0);
  view.api.clear();
  assert.equal(view.parent.children.length, 0);
  view.setEpoch(3);
  const remounted = view.api.mount(view.parent);
  assert.notEqual(remounted, view.root);
  assert.equal(view.parent.children.length, 1);
});

test('backup component provides narrow-screen and visible keyboard focus styles', () => {
  assert.match(css, /max-width: 480px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /overflow-wrap: anywhere/);
});
