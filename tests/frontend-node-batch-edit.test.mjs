import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-batch-edit.js', import.meta.url), 'utf8');

function fixture() {
  class Element {
    children = []; events = {}; attributes = {}; value = ''; text = '';
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); return child; }
    replaceChildren() { this.children = []; this.text = ''; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, callback) { this.events[key] = callback; }
    focus() { document.activeElement = this; }
    descendants() { return [this, ...this.children.flatMap(child => child.descendants())]; }
  }
  const document = { createElement: tag => new Element(tag) };
  const calls = [], actions = [];
  const context = {
    document,
    SubHubNodeBatch: { toggleSelected: flag => actions.push(flag) },
    SubHubPanelDeferredAssets: { ensure: async key => { actions.push(key); return true; } },
    SubHubPanelNodeTags: { focusInput: () => actions.push('focus') },
  };
  runInNewContext(source, context);
  const api = context.SubHubNodeBatchEdit;
  const state = {
    user: 'one', epoch: 1, selected: new Set(['one', 'two', 'missing']),
    nodes: [{ id: 'one', name: 'HK.1' }, { id: 'two', name: 'US.2' }],
    confirm: async () => true,
    post: async () => {}, refreshes: 0,
  };
  api.bind({ authorized: () => Boolean(state.user), epoch: () => state.epoch, getUser: () => state.user,
    getSelected: () => state.selected, getNodes: () => state.nodes, confirm: () => state.confirm(),
    post: async (path, payload) => { calls.push({ path, ...payload }); await state.post(payload); },
    refresh: async () => { state.refreshes++; } });
  const root = api.mount(new Element('div'));
  const find = (tag, caption) => root.descendants().find(item => item.tag === tag && item.text === caption);
  const button = caption => find('button', caption);
  const input = caption => find('label', caption).children[0];
  const type = (caption, value) => { const field = input(caption); field.value = value; field.events.input(); };
  return { state, calls, actions, api, document, button, input, type, root };
}

test('batch rename previews literal rules without replacing the focused input and only submits changed names', async () => {
  const view = fixture();
  const field = view.input('查找文字');
  field.focus(); view.type('查找文字', 'HK.'); view.type('替换为', 'JP$1');
  assert.equal(view.input('查找文字'), field);
  assert.equal(view.document.activeElement, field);
  assert.match(view.root.textContent, /HK\.1 → JP\$11/);
  assert.match(view.root.textContent, /已选 2 个，改名 1 个/);
  assert.equal(view.calls.length, 0);
  await view.button('确认批量改名').events.click();
  assert.deepEqual(view.calls, [{ path: '/api/nodes/rename', id: 'one', name: 'JP$11' }]);
  assert.equal(view.state.refreshes, 1);
  assert.equal(view.button('确认批量改名').disabled, true);
});

test('invalid names and selections over the request budget cannot trigger a rename', async () => {
  const view = fixture();
  view.type('查找文字', 'HK.1');
  assert.match(view.root.textContent, /名称为空/);
  assert.equal(view.button('确认批量改名').disabled, true);
  view.type('添加前缀', 'X'.repeat(256));
  assert.match(view.root.textContent, /超过 256/);
  view.state.nodes = Array.from({ length: 51 }, (_, index) => ({ id: String(index), name: 'Name' }));
  view.state.selected = new Set(view.state.nodes.map(row => row.id));
  view.type('添加前缀', 'tag ');
  assert.match(view.root.textContent, /不超过 50 个节点/);
  await view.button('确认批量改名').events.click();
  assert.equal(view.calls.length, 0);
});

test('confirmation is invalidated by changed names and old controls are inert after a new login', async () => {
  const view = fixture();
  view.type('添加前缀', 'new ');
  const stale = view.button('确认批量改名');
  view.state.confirm = async () => { view.state.nodes[0].name = 'Changed'; return true; };
  await stale.events.click();
  assert.match(view.root.textContent, /选择或名称有变/);
  view.api.clear(); view.state.user = ''; view.state.epoch++; view.api.update();
  assert.equal(view.root.hidden, true);
  view.state.user = 'next'; view.api.update();
  assert.equal(view.root.hidden, false);
  assert.notEqual(view.button('确认批量改名'), stale);
  assert.equal(view.input('添加前缀').value, '');
  await stale.events.click();
  assert.equal(view.calls.length, 0);
});

test('rename cancellation stops the next request and reports partial completion and failures', async () => {
  const view = fixture();
  view.state.nodes.push({ id: 'three', name: 'FR' }); view.state.selected.add('three');
  view.type('添加后缀', ' - home');
  view.state.post = async payload => {
    if (payload.id === 'two') {
      view.button('停止后续改名').events.click();
      throw Error('failed');
    }
  };
  const trigger = view.button('确认批量改名');
  await Promise.all([trigger.events.click(), trigger.events.click()]);
  assert.deepEqual(view.calls.map(call => call.name), ['HK.1 - home', 'US.2 - home']);
  assert.equal(view.state.refreshes, 1);
  assert.match(view.root.textContent, /已改名 1 个，失败 1 个，未提交 1 个/);
});

test('batch editor redirects labels and status operations to their existing guarded controls', async () => {
  const view = fixture();
  await view.button('批量标签').events.click();
  await view.button('预览启用所选').events.click();
  await view.button('预览停用所选').events.click();
  assert.deepEqual(view.actions, ['nodeTags', 'focus', false, true]);
  assert.equal(view.calls.length, 0);
});
