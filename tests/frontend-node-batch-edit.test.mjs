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
    click() { downloads.push({ name: this.download, blob: blobs.get(this.href) }); }
    descendants() { return [this, ...this.children.flatMap(child => child.descendants())]; }
  }
  const document = { createElement: tag => new Element(tag), body: new Element('body') };
  const calls = [], actions = [], downloads = [], blobs = new Map();
  const context = {
    document, Blob, setTimeout: callback => callback(),
    URL: {
      createObjectURL(blob) { blobs.set('blob:report', blob); return 'blob:report'; },
      revokeObjectURL(url) { blobs.delete(url); },
    },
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
    post: async () => {}, refreshes: 0, reads: [],
    inventory: async () => ({ nodes: state.nodes, total: state.nodes.length }),
  };
  api.bind({ authorized: () => Boolean(state.user), epoch: () => state.epoch, getUser: () => state.user,
    getSelected: () => state.selected, getNodes: () => state.nodes, confirm: () => state.confirm(),
    api: async path => { state.reads.push(path); return state.inventory(); },
    post: async (path, payload) => { calls.push({ path, ...payload }); await state.post(payload); },
    refresh: async () => { state.refreshes++; } });
  const root = api.mount(new Element('div'));
  const find = (tag, caption) => root.descendants().find(item => item.tag === tag && item.text === caption);
  const button = caption => find('button', caption);
  const input = caption => find('label', caption).children[0];
  const type = (caption, value) => { const field = input(caption); field.value = value; field.events.input(); };
  return { state, calls, actions, api, document, button, input, type, root, downloads, blobs };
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

function editableInventory() {
  const view = fixture();
  const inventory = view.state.nodes;
  view.state.inventory = async () => ({ nodes: inventory, total: inventory.length });
  view.state.post = async payload => { inventory.find(row => row.id === payload.id).name = payload.name; };
  return { ...view, inventory };
}

test('rename history unwinds one successful batch at a time across filters with a single verified inventory read', async () => {
  const view = editableInventory();
  const undo = view.button('撤销上一步改名');
  assert.equal(undo.disabled, true);
  view.type('添加前缀', 'A ');
  await view.button('确认批量改名').events.click();
  view.state.selected.delete('two');
  view.type('添加后缀', '-B');
  await view.button('确认批量改名').events.click();
  assert.match(view.root.textContent, /2 步可撤销/);
  assert.match(view.root.textContent, /A HK\.1-B → A HK\.1/);
  view.state.selected.clear(); view.state.nodes = []; view.api.update();
  assert.equal(undo.disabled, false);
  view.state.confirm = async () => false;
  await undo.events.click();
  assert.deepEqual(view.state.reads, []);
  view.state.confirm = async () => true;
  await Promise.all([undo.events.click(), undo.events.click()]);
  assert.deepEqual(view.inventory.map(row => row.name), ['A HK.1', 'A US.2']);
  assert.match(view.root.textContent, /1 步可撤销/);
  await undo.events.click();
  assert.equal(undo.disabled, true);
  assert.deepEqual(view.inventory.map(row => row.name), ['HK.1', 'US.2']);
  assert.deepEqual(view.state.reads, ['/api/nodes', '/api/nodes']);
  assert.equal(view.state.refreshes, 4);
});

test('failed renames stay out of the stack and failed restores remain available for retry', async () => {
  const view = editableInventory();
  view.inventory.push({ id: 'three', name: 'FR' }); view.state.selected.add('three');
  const apply = view.state.post;
  view.state.post = async payload => {
    if (payload.id === 'two' || payload.name === 'FR') throw Error('request failed');
    await apply(payload);
  };
  view.type('添加前缀', 'selected ');
  await view.button('确认批量改名').events.click();
  assert.match(view.root.textContent, /待恢复 2 个/);
  await view.button('撤销上一步改名').events.click();
  assert.match(view.root.textContent, /已恢复 1 个，失败 1 个/);
  assert.match(view.root.textContent, /待恢复 1 个/);
  view.state.post = apply;
  await view.button('撤销上一步改名').events.click();
  assert.deepEqual(view.calls.slice(3).map(row => row.id), ['one', 'three', 'three']);
  assert.deepEqual(view.inventory.map(row => row.name), ['HK.1', 'US.2', 'FR']);
  assert.equal(view.button('撤销上一步改名').disabled, true);
});

test('confirmed names remain the next baseline when the list refresh leaves stale rows', async () => {
  const view = fixture();
  const inventory = structuredClone(view.state.nodes);
  view.state.inventory = async () => ({ nodes: inventory, total: inventory.length });
  view.state.post = async payload => { inventory.find(row => row.id === payload.id).name = payload.name; };
  view.type('添加前缀', 'A ');
  await view.button('确认批量改名').events.click();
  view.type('添加前缀', 'B ');
  await view.button('确认批量改名').events.click();
  assert.deepEqual(inventory.map(row => row.name), ['B A HK.1', 'B A US.2']);
  await view.button('撤销上一步改名').events.click();
  assert.deepEqual(inventory.map(row => row.name), ['A HK.1', 'A US.2']);
  await view.button('撤销上一步改名').events.click();
  assert.deepEqual(inventory.map(row => row.name), ['HK.1', 'US.2']);
  assert.deepEqual(view.state.nodes, inventory);
});

test('closing confirmation returns focus on cancel and exposes the stop action during writes', async () => {
  const view = fixture();
  view.type('添加后缀', ' new');
  const trigger = view.button('确认批量改名');
  trigger.focus();
  view.state.confirm = async () => { view.document.body.focus(); return false; };
  await trigger.events.click();
  assert.equal(view.document.activeElement, trigger);
  view.state.confirm = async () => { view.document.body.focus(); return true; };
  let focused;
  view.state.post = async () => {
    focused = view.document.activeElement;
    view.button('停止后续改名').events.click();
  };
  await trigger.events.click();
  assert.equal(focused, view.button('停止后续改名'));
  assert.equal(view.calls.length, 1);
  assert.equal(view.document.activeElement, view.button('导出操作报告 JSON'));
});

test('ambiguous, changed, missing and incomplete verification reads block all restore writes until explicit discard', async () => {
  const view = editableInventory();
  view.type('添加前缀', 'A');
  await view.button('确认批量改名').events.click();
  const [first, second] = view.inventory;
  for (const nodes of [[first, first, second], [first], [first, { ...second, name: 'other' }], []]) {
    view.state.inventory = async () => ({ nodes, total: nodes.length });
    await view.button('撤销上一步改名').events.click();
    assert.match(view.root.textContent, /未提交撤销/);
  }
  view.state.inventory = async () => ({ nodes: view.inventory, total: 5 });
  await view.button('撤销上一步改名').events.click();
  assert.match(view.root.textContent, /1 步可撤销/);
  view.state.confirm = async () => false;
  await view.button('放弃本步撤销').events.click();
  assert.equal(view.button('放弃本步撤销').disabled, false);
  view.state.confirm = async () => true;
  await view.button('放弃本步撤销').events.click();
  assert.equal(view.button('放弃本步撤销').disabled, true);
  assert.equal(view.calls.length, 2);
});

test('JSON report includes aggregate rename and stopped undo results with no identity, source, or node data', async () => {
  const view = editableInventory();
  view.inventory[0].name = 'private name';
  view.inventory[0].server = 'example.org';
  view.inventory[1].source = 'https://example.org/?key=private';
  view.type('添加前缀', 'sensitive rule');
  await view.button('确认批量改名').events.click();
  const apply = view.state.post;
  view.state.post = async payload => { await apply(payload); view.button('停止后续撤销').events.click(); };
  await view.button('撤销上一步改名').events.click();
  assert.match(view.root.textContent, /待恢复 1 个/);
  await view.button('导出操作报告 JSON').events.click();
  assert.equal(view.blobs.size, 0);
  assert.equal(view.downloads.length, 1);
  assert.match(view.downloads[0].name, /^subhub-batch-rename-\d{4}-\d{2}-\d{2}\.json$/);
  const report = JSON.parse(await view.downloads[0].blob.text());
  for (const action of report.actions) {
    assert.equal(new Date(action.time).toISOString(), action.time);
    delete action.time;
  }
  assert.deepEqual(report, { version: 1, actions: [
    { operation: 'rename', batch: 1, succeeded: 2, failed: 0, unsubmitted: 0 },
    { operation: 'undo', batch: 1, succeeded: 1, failed: 0, unsubmitted: 1 },
  ] });
});

test('history and reports are bounded and a login change during verification revokes old actions', async () => {
  const view = editableInventory();
  for (let step = 1; step <= 21; step++) {
    view.type('添加前缀', String(step));
    await view.button('确认批量改名').events.click();
  }
  assert.match(view.root.textContent, /10 步可撤销/);
  assert.doesNotMatch(view.root.textContent, /第 11 批/);
  const download = view.button('导出操作报告 JSON');
  await download.events.click();
  const report = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(report.actions.length, 20);
  assert.equal(report.actions[0].batch, 2);
  view.state.inventory = async () => {
    view.state.epoch++; view.state.user = 'next'; view.api.update();
    return { nodes: view.inventory, total: 2 };
  };
  await view.button('撤销上一步改名').events.click();
  assert.equal(view.calls.length, 42);
  assert.equal(view.button('撤销上一步改名').disabled, true);
  assert.equal(view.button('导出操作报告 JSON').disabled, true);
  await download.events.click();
  assert.equal(view.downloads.length, 1);
  assert.doesNotMatch(view.root.textContent, /HK\.1/);
});
