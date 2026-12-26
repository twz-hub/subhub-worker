import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-favorites.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/node-favorites.css', import.meta.url), 'utf8');

function fixture({ blocked = false, storage = new Map(), listeners = [], locks } = {}) {
  class Element {
    children = [];
    attributes = {};
    events = {};
    text = '';
    value = '';
    disabled = false;
    hidden = false;
    parent = null;
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    append(...children) { for (const child of children) this.appendChild(child); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    replaceChildren(...children) { this.children = []; this.text = ''; this.append(...children); }
    addEventListener(name, callback) { this.events[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    focus() { document.activeElement = this; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); this.parent = null; }
  }
  const document = { createElement: tag => new Element(tag) };
  const localStorage = {
    getItem(key) { if (blocked) throw new Error('blocked'); return storage.get(key) ?? null; },
    setItem(key, value) { if (blocked) throw new Error('blocked'); storage.set(key, value); },
  };
  const nodes = Array.from({ length: 120 }, (_, index) => ({ id: 'node-' + index, name: 'Edge ' + index, server: 'server-' + index, password: 'secret-' + index }));
  let authorized = true, epoch = 1, user = 'admin-1', selected = ['node-1', 'node-2'];
  const calls = [];
  const window = { addEventListener(name, callback) { if (name === 'storage') listeners.push(callback); } };
  const context = { document, localStorage, window, navigator: { locks }, SubHubI18n: { getLang: () => 'zh-CN' }, fetch() { calls.push('fetch'); } };
  runInNewContext(source, context);
  const api = context.SubHubNodeFavorites;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => user, getNodes: () => nodes,
    getSelected: () => selected, onNode: id => calls.push(id) });
  const parent = new Element('div');
  const root = api.mount(parent);
  return {
    api, root, parent, nodes, storage, calls, document, listeners,
    storageEvent(key, storageArea = localStorage) { for (const listener of listeners) listener({ key, storageArea }); },
    setUser(value) { user = value; epoch++; api.update(); },
    setAuthorized(value) { authorized = value; epoch++; api.update(); },
    setSelected(value) { selected = value; api.update(); },
  };
}

function buttons(element) { return element.children.filter(child => child.tag === 'button'); }

test('stale favorite tabs cancel overwrites and apply cross-tab storage events', () => {
  const storage = new Map(), listeners = [];
  const first = fixture({ storage, listeners }), second = fixture({ storage, listeners });
  assert.equal(first.api.toggle('node-1'), true);
  assert.equal(second.api.toggle('node-2'), false);
  assert.equal(second.api.isFavorite('node-1'), true);
  assert.match(second.root.textContent, /其他标签页已更新/);
  assert.deepEqual(JSON.parse(storage.values().next().value).ids, ['node-1']);
  second.storageEvent(storage.keys().next().value, {});
  assert.doesNotMatch(second.root.textContent, /已载入其他标签页/);
  second.storageEvent(storage.keys().next().value);
  assert.match(second.root.textContent, /Edge 1/);
  assert.equal(second.api.toggle('node-2'), true);
  assert.deepEqual(JSON.parse(storage.values().next().value).ids, ['node-1', 'node-2']);
  assert.equal(first.api.toggle('node-1'), false);
  first.storageEvent(storage.keys().next().value);
  assert.equal(first.api.toggle('node-1'), true);
  second.storageEvent(storage.keys().next().value);
  assert.equal(second.api.isFavorite('node-1'), false);
  assert.doesNotMatch(second.root.textContent, /Edge 1/);
  assert.match(second.root.textContent, /Edge 2/);
});

test('favorite writes serialize through same-origin locks before snapshot validation', async () => {
  const storage = new Map(); let tail = Promise.resolve(); const lockNames = [];
  const locks = { request(name, options, callback) {
    lockNames.push([name, options.mode]);
    const previous = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    return previous.then(callback).finally(release);
  } };
  const first = fixture({ storage, locks }), second = fixture({ storage, locks });
  const results = await Promise.all([first.api.toggle('node-1'), second.api.toggle('node-2')]);
  assert.deepEqual(results, [true, false]);
  assert.deepEqual(lockNames, [
    ['subhub_node_favorites_v1:admin-1', 'exclusive'],
    ['subhub_node_favorites_v1:admin-1', 'exclusive'],
  ]);
  assert.deepEqual(JSON.parse(storage.values().next().value).ids, ['node-1']);
  assert.equal(second.api.isFavorite('node-1'), true);
});
test('a storage event while a favorite write waits for its lock cancels the queued intent', async () => {
  let grant;
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { grant = () => resolve(callback()); }); } };
  const storage = new Map(), view = fixture({ storage, locks });
  const pending = view.api.toggle('node-1');
  const key = 'subhub_node_favorites_v1:admin-1';
  storage.set(key, JSON.stringify({ version: 1, ids: ['node-2'] }));
  view.storageEvent(key);
  grant();
  assert.equal(await pending, false);
  assert.deepEqual(JSON.parse(storage.get(key)).ids, ['node-2']);
  assert.equal(view.api.isFavorite('node-1'), false);
  assert.match(view.root.textContent, /本次操作已取消/);
});
test('snapshot mismatch invalidates later queued favorite writes without a storage event', async () => {
  const callbacks = [];
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { callbacks.push(() => resolve(callback())); }); } };
  const storage = new Map(), view = fixture({ storage, locks });
  const first = view.api.toggle('node-1'), second = view.api.toggle('node-2');
  const key = 'subhub_node_favorites_v1:admin-1';
  storage.set(key, JSON.stringify({ version: 1, ids: ['node-3'] }));
  callbacks.shift()(); callbacks.shift()();
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.deepEqual(JSON.parse(storage.get(key)).ids, ['node-3']);
  assert.equal(view.api.isFavorite('node-1'), false);
  assert.equal(view.api.isFavorite('node-2'), false);
});

test('queued favorite writes cannot persist a new account snapshot under the old account key', async () => {
  const callbacks = [];
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { callbacks.push(() => resolve(callback())); }); } };
  const storage = new Map(), view = fixture({ storage, locks });
  const oldAccountWrite = view.api.toggle('node-1');
  view.setUser('admin-2');
  const newAccountWrite = view.api.toggle('node-2');

  callbacks.shift()();
  assert.equal(await oldAccountWrite, false);
  assert.equal(storage.has('subhub_node_favorites_v1:admin-1'), false);
  callbacks.shift()();
  assert.equal(await newAccountWrite, true);
  assert.deepEqual(JSON.parse(storage.get('subhub_node_favorites_v1:admin-2')).ids, ['node-2']);
  assert.equal(storage.has('subhub_node_favorites_v1:admin-1'), false);
});

test('queued favorite writes stay invalid after switching away and back to the same account', async () => {
  const callbacks = [];
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { callbacks.push(() => resolve(callback())); }); } };
  const storage = new Map(), view = fixture({ storage, locks });
  const pending = view.api.toggle('node-1');
  view.setUser('admin-2');
  view.setUser('admin-1');
  callbacks.shift()();
  assert.equal(await pending, false);
  assert.equal(storage.has('subhub_node_favorites_v1:admin-1'), false);
  assert.equal(view.api.isFavorite('node-1'), false);
});

test('favorites schema is versioned, bounded, unique, and contains only IDs', () => {
  const view = fixture();
  assert.equal(JSON.stringify(view.api.normalize({ version: 1, ids: ['node-1'] })), JSON.stringify({ version: 1, ids: ['node-1'] }));
  assert.equal(view.api.normalize({ version: 1, ids: ['node-1', 'node-1'] }), null);
  assert.equal(view.api.normalize({ version: 1, ids: ['node-1'], name: 'stored' }), null);
  assert.equal(view.api.normalize({ version: 1, ids: ['node/1'] }), null);
  assert.equal(view.api.normalize({ version: 2, ids: [] }), null);
  assert.equal(view.api.normalize({ version: 1, ids: Array(5001).fill('node-1') }), null);
  assert.equal(view.api.toggle('missing'), false);
  assert.equal(view.api.toggle('node-1'), true);
  const saved = JSON.parse(view.storage.get('subhub_node_favorites_v1:admin-1'));
  assert.deepEqual(saved, { version: 1, ids: ['node-1'] });
  assert.doesNotMatch(JSON.stringify(saved), /Edge|server|secret/);
});

test('favorites are separated by account, render loaded nodes only, and clear on session loss', () => {
  const view = fixture();
  assert.equal(view.api.toggle('node-1'), true);
  view.setUser('admin-2');
  assert.equal(view.api.isFavorite('node-1'), false);
  assert.equal(view.api.toggle('node-2'), true);
  assert.ok(view.storage.has('subhub_node_favorites_v1:admin-1'));
  assert.ok(view.storage.has('subhub_node_favorites_v1:admin-2'));
  view.setUser('admin-1');
  assert.equal(view.api.isFavorite('node-1'), true);
  assert.match(view.root.textContent, /Edge 1/);
  assert.doesNotMatch(view.root.textContent, /server-1|secret-1/);
  view.setAuthorized(false);
  assert.equal(view.root.hidden, true);
  assert.doesNotMatch(view.root.textContent, /Edge 1/);
  assert.deepEqual(view.calls, []);
});

test('selected favorites, removal, stale IDs and destructive clear require explicit actions', () => {
  const view = fixture();
  view.api.toggle('node-1');
  view.setSelected(['node-3', 'node-4']);
  const controls = view.root.children[1].children.find(child => child.className === 'node-favorites-controls');
  buttons(controls)[0].events.click();
  assert.equal(view.api.isFavorite('node-3'), true);
  assert.equal(view.api.isFavorite('node-4'), true);
  const stored = JSON.parse(view.storage.get('subhub_node_favorites_v1:admin-1'));
  assert.deepEqual(stored.ids, ['node-1', 'node-3', 'node-4']);
  view.nodes.splice(1, 1);
  view.api.update();
  assert.match(view.root.textContent, /未在当前列表 1/);
  const refreshedControls = view.root.children[1].children.find(child => child.className === 'node-favorites-controls');
  buttons(refreshedControls)[1].events.click();
  assert.match(view.root.textContent, /确认清空/);
  assert.equal(view.api.isFavorite('node-3'), true);
  const armedControls = view.root.children[1].children.find(child => child.className === 'node-favorites-controls');
  buttons(armedControls)[1].events.click();
  assert.equal(view.api.isFavorite('node-3'), false);
  assert.deepEqual(JSON.parse(view.storage.get('subhub_node_favorites_v1:admin-1')).ids, []);
});

test('storage failures degrade with feedback and paging bounds long favorites lists', () => {
  const blocked = fixture({ blocked: true });
  assert.equal(blocked.api.toggle('node-1'), true);
  assert.match(blocked.root.textContent, /存储不可用/);

  const view = fixture();
  for (const node of view.nodes) view.api.toggle(node.id);
  assert.equal(view.root.textContent.includes('Edge 99'), true);
  assert.equal(view.root.textContent.includes('Edge 100'), false);
  const controls = view.root.children[1].children.filter(child => child.className === 'node-favorites-controls').at(-1);
  buttons(controls)[1].events.click();
  assert.match(view.root.textContent, /Edge 100/);
  assert.equal(view.calls.includes('fetch'), false);
});

test('mobile controls and keyboard focus retain readable affordances', () => {
  assert.match(css, /max-width: 480px/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /:focus-visible/);
});

test('favorites redraw preserves focused clear confirmation and rejects detached actions', () => {
  const view = fixture();
  view.api.toggle('node-1');
  const controls = () => view.root.children[1].children.find(child => child.className === 'node-favorites-controls');
  const clear = buttons(controls())[1];
  clear.focus();
  clear.events.click();
  const confirmation = buttons(controls())[1];
  assert.equal(view.document.activeElement, confirmation);
  assert.match(confirmation.textContent, /确认清空/);
  clear.events.click();
  assert.equal(view.api.isFavorite('node-1'), true);
  confirmation.events.click();
  assert.equal(view.api.isFavorite('node-1'), false);
});

test('removing one favorite restores focus to the next favorite instead of a duplicate action key', () => {
  const view = fixture();
  for (const id of ['node-1', 'node-2', 'node-3']) view.api.toggle(id);
  const list = view.root.children[1].children.find(child => child.className === 'node-favorites-list');
  const firstRemove = buttons(list.children[0])[1];
  firstRemove.focus();
  firstRemove.events.click();
  const updated = view.root.children[1].children.find(child => child.className === 'node-favorites-list');
  assert.equal(view.document.activeElement, buttons(updated.children[0])[1]);
  assert.equal(view.document.activeElement.attributes['aria-label'], '取消收藏：Edge 2');
  assert.equal(view.api.isFavorite('node-1'), false);
  assert.equal(view.api.isFavorite('node-2'), true);
});

test('favorites redraw keeps the same node focused when loaded nodes change order', () => {
  const view = fixture();
  for (const id of ['node-1', 'node-2', 'node-3']) view.api.toggle(id);
  const list = view.root.children[1].children.find(child => child.className === 'node-favorites-list');
  buttons(list.children[0])[1].focus();
  view.nodes.reverse(); view.api.update();
  const updated = view.root.children[1].children.find(child => child.className === 'node-favorites-list');
  assert.equal(view.document.activeElement, buttons(updated.children[2])[1]);
  assert.equal(view.document.activeElement.attributes['aria-label'], '取消收藏：Edge 1');
});
