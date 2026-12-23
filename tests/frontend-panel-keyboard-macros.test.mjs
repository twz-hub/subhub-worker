import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-keyboard-macros.js', import.meta.url), 'utf8');
function fixture(options = {}) {
  const storage = new Map(), calls = []; let authorized = true, epoch = 1;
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
  const context = { document, SubHubI18n: { getLang: () => options.lang || 'zh' }, localStorage: { getItem: key => storage.get(key), setItem(key, value) { if (options.blocked) throw new Error('blocked'); storage.set(key, value); } } };
  runInNewContext(source, context);
  const api = context.SubHubPanelKeyboardMacros;
  api.bind({ authorized: () => authorized, epoch: () => epoch, runAction(action) { calls.push(action); options.onAction?.(action, () => { epoch++; }); } });
  const parent = new Element('main'), root = api.mount(parent);
  return { api, root, parent, calls, storage, document, authorize: value => { authorized = value; }, nextSession: () => { epoch++; } };
}
function save(view, name = '查找节点', steps = 'nodes,search') {
  view.root.children[2].children[0].value = name;
  view.root.children[3].children[0].value = steps;
  view.root.children[6].children[0].events.click();
}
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
  runButton.events.click();
  assert.deepEqual(view.calls, ['nodes', 'search', 'subscriptions']);
  deleteButton.events.click();
  assert.equal(select.children.length, 1);
  assert.equal(select.disabled, true);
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
