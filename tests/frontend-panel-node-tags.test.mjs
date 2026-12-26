import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-node-tags.js', import.meta.url), 'utf8');
function fixture(blocked = false, options = {}) {
  class Element {
    children = []; events = {}; attributes = {}; value = ''; text = '';
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    replaceChildren() { this.children = []; this.text = ''; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, callback) { this.events[key] = callback; }
    focus() { document.activeElement = this; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  }
  const storage = options.storage || new Map(), listeners = options.listeners || [], document = { createElement: tag => new Element(tag) };
  let user = 'one', epoch = 1, authorized = true, selected = ['n1', 'n2'], lang = 'zh';
  const nodes = [{ id: 'n1', name: 'secret-name', server: 'secret-server' }, { id: 'n2' }];
  const localStorage = {
    getItem(key) { if (blocked) throw Error('blocked'); return storage.get(key) || null; },
    setItem(key, value) { if (blocked) throw Error('blocked'); storage.set(key, value); },
  };
  const context = { document, window: { addEventListener(name, callback) { if (name === 'storage') listeners.push(callback); } },
    navigator: { locks: options.locks }, SubHubI18n: { getLang: () => lang }, localStorage };
  runInNewContext(source, context);
  const api = context.SubHubPanelNodeTags;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => user, getNodes: () => nodes, getSelected: () => selected });
  const root = api.mount(new Element('div'));
  return { api, root, storage, listeners, changeUser(value) { user = value; epoch++; api.update(); },
    storageEvent(key, storageArea = localStorage) { for (const listener of listeners) listener({ key, storageArea }); },
    selected(value, refresh = true) { selected = value; if (refresh) api.update(); },
    expire() { authorized = false; epoch++; },
    logout() { authorized = false; epoch++; api.update(); }, english() { lang = 'en'; api.update(); } };
}
function descendants(node) { return [node, ...node.children.flatMap(descendants)]; }
test('stale local-label previews do not overwrite changes from another tab', () => {
  const storage = new Map(), listeners = [];
  const first = fixture(false, { storage, listeners }), second = fixture(false, { storage, listeners });
  assert.equal(first.api.preview('add', 'first'), true);
  assert.equal(first.api.commit(), true);
  assert.equal(second.api.preview('add', 'second'), true);
  assert.equal(second.api.commit(), false);
  assert.deepEqual(JSON.parse(storage.values().next().value).entries, [['n1', ['first']], ['n2', ['first']]]);
  assert.match(second.root.textContent, /其他标签页已更新本地标签/);
  second.storageEvent(storage.keys().next().value, {});
  assert.doesNotMatch(second.root.textContent, /已载入其他标签页/);
  second.storageEvent(storage.keys().next().value);
  assert.match(first.root.textContent, /first/);
  assert.equal(second.api.preview('add', 'second'), true);
  assert.equal(second.api.commit(), true);
  assert.deepEqual(JSON.parse(storage.values().next().value).entries, [['n1', ['first', 'second']], ['n2', ['first', 'second']]]);
});
test('label writes serialize through same-origin locks before snapshot validation', async () => {
  const storage = new Map(); let tail = Promise.resolve(); const lockNames = [];
  const locks = { request(name, options, callback) {
    lockNames.push([name, options.mode]);
    const previous = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    return previous.then(callback).finally(release);
  } };
  const first = fixture(false, { storage, locks }), second = fixture(false, { storage, locks });
  first.api.preview('add', 'first'); second.api.preview('add', 'second');
  assert.deepEqual(await Promise.all([first.api.commit(), second.api.commit()]), [true, false]);
  assert.deepEqual(lockNames, [['subhub_node_tags_v1:one', 'exclusive'], ['subhub_node_tags_v1:one', 'exclusive']]);
  assert.deepEqual(JSON.parse(storage.values().next().value).entries, [['n1', ['first']], ['n2', ['first']]]);
  assert.match(second.root.textContent, /其他标签页已更新本地标签/);
});
test('a storage event while a label commit waits for its lock invalidates the preview', async () => {
  let grant;
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { grant = () => resolve(callback()); }); } };
  const storage = new Map(), view = fixture(false, { storage, locks });
  view.api.preview('add', 'local');
  const pending = view.api.commit();
  const key = 'subhub_node_tags_v1:one';
  storage.set(key, JSON.stringify({ version: 1, entries: [['n1', ['remote']], ['n2', ['remote']]] }));
  view.storageEvent(key);
  grant();
  assert.equal(await pending, false);
  assert.deepEqual(JSON.parse(storage.get(key)).entries, [['n1', ['remote']], ['n2', ['remote']]]);
  assert.doesNotMatch(view.root.textContent, /local/);
});
test('a newer preview survives an older queued lock callback', async () => {
  let grant;
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { grant = () => resolve(callback()); }); } };
  const view = fixture(false, { locks });
  view.api.preview('add', 'first');
  const pending = view.api.commit();
  assert.equal(view.api.preview('add', 'second'), true);
  grant();
  assert.equal(await pending, false);
  assert.match(view.root.textContent, /second/);
  assert.match(view.root.textContent, /将更改 2/);
});
test('three queued previews leave only the newest plan eligible to commit', async () => {
  const callbacks = [];
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { callbacks.push(() => resolve(callback())); }); } };
  const view = fixture(false, { locks });
  view.api.preview('add', 'first');
  const first = view.api.commit();
  view.api.preview('add', 'second');
  const second = view.api.commit();
  view.api.preview('add', 'third');
  const third = view.api.commit();
  callbacks[0](); callbacks[1](); callbacks[2]();
  assert.deepEqual(await Promise.all([first, second, third]), [false, false, true]);
  assert.deepEqual(JSON.parse(view.storage.get('subhub_node_tags_v1:one')).entries,
    [['n1', ['third']], ['n2', ['third']]]);
});
test('storage events clear labels after authorization changes before another render', () => {
  const view = fixture();
  assert.equal(view.api.preview('add', 'local'), true);
  assert.equal(view.api.commit(), true);
  view.expire();
  view.storageEvent('subhub_node_tags_v1:one');
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.children[1].textContent, '');
});
test('node labels enforce bounded versioned identifier-only storage and label validation', () => {
  const { api } = fixture();
  assert.ok(api.normalize({ version: 1, entries: [['n1', ['工作', 'work']]] }));
  for (const entries of [[['n1', ['https://x']]], [['n1', ['bad\n']]], [['n1', ['a', 'a']]], [['n1', Array(9).fill('a')]], [['bad/id', ['a']]], [['n1', ['a']], ['n1', ['b']]]]) assert.equal(api.normalize({ version: 1, entries }), null);
  assert.equal(api.normalize({ version: 1, entries: [], extra: 1 }), null);
  assert.equal(api.normalize({ version: 1, entries: Array(5001).fill(['n1', ['a']]) }), null);
  assert.equal(api.preview('add', 'a'.repeat(25)), false);
});
test('batch labels require preview and explicit confirm, save no endpoints, and remove cleanly', () => {
  const view = fixture();
  assert.equal(view.api.commit(), false);
  assert.equal(view.api.preview('add', '工作'), true);
  assert.equal(view.storage.size, 0);
  assert.match(view.root.textContent, /将更改 2/);
  assert.equal(view.api.commit(), true);
  const saved = view.storage.get('subhub_node_tags_v1:one');
  assert.doesNotMatch(saved, /secret|server|name/);
  assert.deepEqual(JSON.parse(saved), { version: 1, entries: [['n1', ['工作']], ['n2', ['工作']]] });
  view.selected(['n1']); view.api.preview('remove', '工作'); view.api.commit();
  assert.deepEqual(JSON.parse(view.storage.get('subhub_node_tags_v1:one')).entries, [['n2', ['工作']]]);
});
test('account switch, selection change, redraw and logout invalidate stale confirmations', () => {
  const view = fixture();
  view.api.preview('add', 'work');
  const stale = descendants(view.root).find(node => node.tagFocusKey === 'confirm');
  view.changeUser('two'); stale.events.click(); assert.equal(view.storage.size, 0);
  view.api.preview('add', 'work'); view.selected(['n1'], false);
  assert.equal(view.api.commit(), false);
  view.api.preview('add', 'work'); view.api.update(); assert.equal(view.api.commit(), false);
  view.api.preview('add', 'work'); view.api.commit();
  assert.ok(view.storage.has('subhub_node_tags_v1:two'));
  view.changeUser('one'); assert.doesNotMatch(view.root.textContent, /work/);
  view.api.preview('add', 'work'); view.logout(); assert.equal(view.api.commit(), false);
  assert.equal(view.root.hidden, true); assert.equal(view.root.textContent.includes('work'), false);
});
test('capacity is reported, blocked storage remains actionable, English and native controls work', () => {
  const view = fixture(true);
  for (let index = 0; index < 8; index++) { view.api.preview('add', 'tag' + index); view.api.commit(); }
  view.api.preview('add', 'overflow'); assert.match(view.root.textContent, /超出容量跳过 2/);
  assert.match(view.root.textContent, /存储不可用/);
  view.english(); assert.match(view.root.textContent, /Browser storage unavailable/);
  assert.match(view.root.textContent, /Batch local labels/);
  assert.doesNotMatch(view.root.textContent, /批量本地标签/);
  const input = descendants(view.root).find(node => node.tag === 'input');
  assert.equal(input.maxLength, 24);
  input.value = 'new'; input.events.input();
  const add = descendants(view.root).find(node => node.tagFocusKey === 'add');
  assert.equal(add.type, 'button'); add.events.click(); assert.match(view.root.textContent, /skipped due to limits 2/);
});

test('multiple labels update as a unit per node and reusable labels show selection counts', () => {
  const view = fixture();
  const control = key => descendants(view.root).find(node => node.tagFocusKey === key);
  const type = value => { const input = control('input'); input.value = value; input.events.input(); };
  view.selected(['n1']);
  for (let index = 0; index < 7; index++) { view.api.preview('add', 'tag' + index); view.api.commit(); }
  view.selected(['n1', 'n2']);
  type('alpha'); control('stage').events.click();
  type('beta'); control('add').events.click();
  assert.match(view.root.textContent, /将更改 1，超出容量跳过 1/);
  control('confirm').events.click();
  const saved = () => JSON.parse(view.storage.get('subhub_node_tags_v1:one')).entries;
  assert.equal(saved()[0][1].length, 7);
  assert.deepEqual(saved()[1], ['n2', ['alpha', 'beta']]);
  assert.match(control('reuse:alpha').textContent, /所选 1 \/ 全部 1/);
  control('reuse:alpha').events.click(); control('reuse:beta').events.click();
  control('remove').events.click();
  control('confirm').events.click();
  assert.equal(saved().length, 1);
});
