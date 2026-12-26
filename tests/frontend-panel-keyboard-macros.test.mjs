import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-keyboard-macros.js', import.meta.url), 'utf8');
function fixture(options = {}) {
  const storage = options.storage || new Map(), listeners = options.listeners || [], calls = []; let authorized = true, epoch = 1, blocked = options.blocked || false;
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.value = ''; this.disabled = false; }
    append(...values) { values.forEach(value => this.appendChild(value)); }
    appendChild(value) { value.parent = this; this.children.push(value); return value; }
    replaceChildren(...values) { this.children = []; this.append(...values); }
    setAttribute() {}
    addEventListener(name, callback) { this.events[name] = callback; }
    focus() { document.activeElement = this; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(value => value !== this); }
  }
  const document = { activeElement: null, createElement: tag => new Element(tag) };
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem(key, value) { if (blocked) throw new Error('blocked'); storage.set(key, value); } };
  const context = { document, window: { addEventListener(name, callback) { if (name === 'storage') listeners.push(callback); } },
    navigator: { locks: options.locks }, SubHubI18n: { getLang: () => options.lang || 'zh' }, localStorage };
  runInNewContext(source, context);
  const api = context.SubHubPanelKeyboardMacros;
  api.bind({ authorized: () => authorized, epoch: () => epoch, runAction(action) { calls.push(action); options.onAction?.(action, () => { epoch++; }); } });
  const parent = new Element('main'), root = api.mount(parent);
  return { api, root, parent, calls, storage, document, listeners,
    storageEvent(key, storageArea = localStorage) { for (const listener of listeners) listener({ key, storageArea }); },
    authorize: value => { authorized = value; }, nextSession: () => { epoch++; }, setBlocked: value => { blocked = value; } };
}
function save(view, name = '查找节点', steps = 'nodes,search') {
  view.root.children[2].children[0].value = name;
  view.root.children[3].children[0].value = steps;
  view.root.children[6].children[0].events.click();
}
test('stale macro tabs preserve the newer library and synchronize saved changes', () => {
  const storage = new Map(), listeners = [];
  const first = fixture({ storage, listeners }), second = fixture({ storage, listeners });
  save(first, '节点页', 'nodes');
  save(second, '订阅页', 'subscriptions');
  assert.deepEqual(JSON.parse(storage.values().next().value).macros.map(macro => macro.name), ['节点页']);
  assert.match(second.root.children[7].textContent, /其他标签页已更新/);
  save(second, '订阅页', 'subscriptions');
  first.storageEvent(storage.keys().next().value);
  assert.deepEqual(JSON.parse(storage.values().next().value).macros.map(macro => macro.name), ['节点页', '订阅页']);
  assert.deepEqual(first.root.children[5].children[0].children.map(option => option.textContent.split('：')[0]), ['节点页', '订阅页']);
});
test('macro writes serialize through same-origin locks before snapshot validation', async () => {
  const storage = new Map(); let tail = Promise.resolve(); const lockNames = [];
  const locks = { request(name, options, callback) {
    lockNames.push([name, options.mode]);
    const previous = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    return previous.then(callback).finally(release);
  } };
  const first = fixture({ storage, locks }), second = fixture({ storage, locks });
  save(first, '节点页', 'nodes'); save(second, '订阅页', 'subscriptions');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lockNames, [['subhub_navigation_macros_v1', 'exclusive'], ['subhub_navigation_macros_v1', 'exclusive']]);
  assert.deepEqual(JSON.parse(storage.values().next().value).macros.map(macro => macro.name), ['节点页']);
  assert.match(second.root.children[7].textContent, /其他标签页已更新/);
});
test('a storage event while a macro save waits for its lock cancels the queued intent', async () => {
  let grant;
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { grant = () => resolve(callback()); }); } };
  const storage = new Map(), view = fixture({ storage, locks });
  save(view, '本地宏', 'nodes');
  const key = 'subhub_navigation_macros_v1';
  storage.set(key, JSON.stringify({ version: 1, macros: [{ name: '其他标签', steps: ['search'] }] }));
  view.storageEvent(key);
  grant();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(storage.get(key)).macros, [{ name: '其他标签', steps: ['search'] }]);
  assert.match(view.root.children[7].textContent, /其他标签页已更新/);
  assert.doesNotMatch(view.root.children[5].children[0].children.map(option => option.textContent).join(' '), /本地宏/);
});
test('a queued delete completion after logout skips stale focus recovery', async () => {
  let grant;
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { grant = () => resolve(callback()); }); } };
  const view = fixture({ locks });
  save(view, '待删除', 'nodes');
  const deleteButton = view.root.children[6].children[2];
  deleteButton.focus();
  deleteButton.events.click();
  view.authorize(false);
  view.api.clear();
  grant();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.root.hidden, true);
});
test('a queued delete completion after logout and relogin cannot repaint the new session', async () => {
  const key = 'subhub_navigation_macros_v1';
  const storage = new Map([[key, JSON.stringify({ version: 1, macros: [{ name: '旧宏', steps: ['nodes'] }] })]]);
  let grant;
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { grant = () => resolve(callback()); }); } };
  const view = fixture({ storage, locks });
  const deleteButton = view.root.children[6].children[2];
  deleteButton.focus(); deleteButton.events.click();
  view.authorize(false); view.nextSession(); view.api.clear();
  view.authorize(true); view.nextSession(); view.api.mount(view.parent);
  const freshFeedback = view.root.children[7];
  assert.match(freshFeedback.textContent, /宏仅在本浏览器保存/);
  grant();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(freshFeedback.textContent, /宏仅在本浏览器保存/);
  assert.deepEqual(JSON.parse(storage.get(key)).macros, [{ name: '旧宏', steps: ['nodes'] }]);
});
test('a rejected old-session macro lock cannot mark the relogged session storage unavailable', async () => {
  const key = 'subhub_navigation_macros_v1';
  const storage = new Map([[key, JSON.stringify({ version: 1, macros: [{ name: '已存宏', steps: ['nodes'] }] })]]);
  let rejectLock;
  const locks = { request() { return new Promise((_resolve, reject) => { rejectLock = () => reject(new Error('test lock rejection')); }); } };
  const view = fixture({ storage, locks });
  save(view, '待保存', 'nodes');
  view.authorize(false); view.nextSession(); view.api.clear();
  view.authorize(true); view.nextSession(); view.api.mount(view.parent);
  rejectLock();
  await new Promise(resolve => setImmediate(resolve));
  view.api.update();
  assert.match(view.root.children[7].textContent, /宏仅在本浏览器保存/);
  assert.doesNotMatch(view.root.children[7].textContent, /浏览器无法保存/);
});
test('snapshot mismatch invalidates later queued macro writes without a storage event', async () => {
  const callbacks = [];
  const locks = { request(_name, _options, callback) { return new Promise(resolve => { callbacks.push(() => resolve(callback())); }); } };
  const storage = new Map(), view = fixture({ storage, locks });
  save(view, '本地宏一', 'nodes'); save(view, '本地宏二', 'search');
  const key = 'subhub_navigation_macros_v1';
  const remote = { version: 1, macros: [{ name: '远端宏', steps: ['settings'] }] };
  storage.set(key, JSON.stringify(remote));
  callbacks.shift()(); callbacks.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(storage.get(key)), remote);
  assert.match(view.root.children[7].textContent, /其他标签页已更新/);
  assert.doesNotMatch(view.root.children[5].children[0].children.map(option => option.textContent).join(' '), /本地宏/);
});
test('macro storage updates never redirect an existing selection to another action', () => {
  const storage = new Map(), listeners = [];
  const first = fixture({ storage, listeners }), second = fixture({ storage, listeners });
  save(first, '节点页', 'nodes'); save(first, '订阅页', 'subscriptions');
  second.api.mount(second.parent);
  const select = second.root.children[5].children[0], [saveButton, runButton, deleteButton] = second.root.children[6].children;
  select.value = '1'; select.events.change();
  first.root.children[5].children[0].value = '1';
  first.root.children[5].children[0].events.change();
  first.root.children[6].children[2].events.click();
  second.storageEvent(storage.keys().next().value);
  assert.equal(runButton.disabled, true, second.root.children[7].textContent);
  assert.equal(deleteButton.disabled, true, second.root.children[7].textContent);
  assert.equal(select.disabled, false);
  select.value = '0'; select.events.change();
  assert.equal(runButton.disabled, false);
  assert.equal(deleteButton.disabled, false);
  assert.equal(saveButton.disabled, false);
});
test('empty macro libraries disable selection, run and delete while keeping save available', () => {
  const view = fixture();
  const select = view.root.children[5].children[0], [saveButton, runButton, deleteButton] = view.root.children[6].children;
  assert.equal(select.disabled, true);
  assert.match(select.children[0].textContent, /暂无已保存的宏/);
  assert.equal(saveButton.disabled, false);
  assert.equal(runButton.disabled, true);
  assert.equal(deleteButton.disabled, true);
  assert.match(view.root.children[7].textContent, /尚无已保存宏/);
  save(view);
  assert.equal(select.disabled, true);
  assert.equal(runButton.disabled, false);
  assert.equal(deleteButton.disabled, false);
  deleteButton.focus(); deleteButton.events.click();
  assert.equal(select.disabled, true);
  assert.equal(runButton.disabled, true);
  assert.equal(deleteButton.disabled, true);
  assert.equal(view.document.activeElement, saveButton);
});
test('macro selection enables only with multiple choices and recovers after deletion', () => {
  const view = fixture();
  const select = view.root.children[5].children[0], [, runButton, deleteButton] = view.root.children[6].children;
  save(view);
  assert.equal(select.children.length, 1);
  assert.equal(select.disabled, true);
  runButton.events.click();
  assert.deepEqual(view.calls, ['nodes', 'search']);
  save(view, '查看订阅', 'subscriptions');
  assert.equal(select.children.length, 2);
  assert.equal(select.disabled, false);
  select.value = '1';
  select.events.change();
  runButton.events.click();
  assert.deepEqual(view.calls, ['nodes', 'search', 'subscriptions']);
  deleteButton.events.click();
  assert.equal(select.children.length, 2);
  assert.equal(select.disabled, false);
  assert.equal(runButton.disabled, true);
  assert.equal(deleteButton.disabled, true);
  select.value = '0'; select.events.change();
  assert.equal(runButton.disabled, false);
  assert.equal(deleteButton.disabled, false);
  save(view, '查看设置', 'settings');
  assert.equal(select.children.length, 2);
  assert.equal(select.disabled, false);
});
test('strict macro schema accepts only bounded fixed navigation and no injected commands', () => {
  const view = fixture();
  for (const step of ['delete', 'test', 'fetch', 'javascript:alert(1)']) assert.equal(view.api.normalize({ version: 1, macros: [{ name: 'x', steps: [step] }] }), null);
  assert.equal(view.api.normalize({ version: 1, macros: [{ name: 'x', steps: ['nodes'], token: 'secret' }] }), null);
  assert.equal(view.api.normalize({ version: 1, macros: Array.from({ length: 4 }, () => ({ name: 'x', steps: ['nodes'] })) }), null);
  assert.equal(view.api.normalize({ version: 1, macros: [{ name: 'https://secret', steps: ['nodes'] }] }), null);
});
test('explicit save and run dispatch only ordered allowed actions and store no arbitrary input', () => {
  const view = fixture(); save(view);
  assert.deepEqual(view.calls, []);
  assert.equal(view.api.run(0), true);
  assert.deepEqual(view.calls, ['nodes', 'search']);
  assert.deepEqual([...view.storage.keys()], ['subhub_navigation_macros_v1']);
  assert.equal(JSON.parse([...view.storage.values()][0]).macros[0].name, '查找节点');
});
test('session loss stops the remainder of a macro and stale controls cannot execute', () => {
  const view = fixture({ onAction(action, invalidate) { if (action === 'nodes') invalidate(); } }); save(view);
  assert.equal(view.api.run(0), false); assert.deepEqual(view.calls, ['nodes']);
  const button = view.root.children[6].children[1]; view.api.clear(); button.events.click(); assert.deepEqual(view.calls, ['nodes']);
  assert.equal(view.parent.children.length, 1);
  assert.equal(view.root.hidden, true);
});
test('blocked storage leaves the explicit current-page macro usable with a notice', () => {
  const view = fixture({ blocked: true }); save(view);
  assert.match(view.root.children[7].textContent, /无法保存/);
  assert.equal(view.api.run(0), true);
  view.setBlocked(false); save(view, '设置页', 'settings');
  assert.deepEqual(JSON.parse(view.storage.values().next().value).macros.map(macro => macro.name), ['查找节点', '设置页']);
  view.authorize(false); assert.equal(view.api.run(0), false);
});
test('a final navigation that invalidates the session cannot report success', () => {
  const view = fixture({ onAction(action, invalidate) { if (action === 'search') invalidate(); } });
  save(view);
  assert.equal(view.api.run(0), false);
  assert.deepEqual(view.calls, ['nodes', 'search']);
  assert.doesNotMatch(view.root.children[7].textContent, /导航步骤已执行/);
});

test('English macro labels retain user names and fixed stored action IDs', () => {
  const view = fixture({ lang: 'en' }); save(view, '查找节点');
  assert.equal(view.root.children[0].textContent, 'Navigation macros');
  assert.equal(view.root.children[5].children[0].children[0].textContent, '查找节点: Nodes → Node search');
  assert.equal(view.api.run(0), true);
  assert.deepEqual(view.calls, ['nodes', 'search']);
  assert.match(view.root.children[7].textContent, /Navigation completed/);
  assert.deepEqual(JSON.parse([...view.storage.values()][0]).macros[0], { name: '查找节点', steps: ['nodes', 'search'] });
});
