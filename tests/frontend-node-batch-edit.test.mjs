import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-batch-edit.js', import.meta.url), 'utf8');

function fixture(options = {}) {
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
    contains(node) { return this.descendants().includes(node); }
    click() { downloads.push({ name: this.download, blob: blobs.get(this.href) }); }
    descendants() { return [this, ...this.children.flatMap(child => child.descendants())]; }
  }
  const document = { createElement: tag => new Element(tag), body: new Element('body') };
  const calls = [], actions = [], downloads = [], blobs = new Map();
  const timers = new Map();
  const windowEvents = new Map();
  const context = {
    document, Blob,
    window: { addEventListener(name, callback) { windowEvents.set(name, callback); } },
    setTimeout(callback, delay) {
      if (delay === 1000) return callback();
      timers.set(callback, context.Date.now() + delay);
      return callback;
    },
    clearTimeout(callback) { timers.delete(callback); },
    localStorage: options.storage,
    Date: options.clock || Date,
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
    user: options.user ?? 'one', epoch: 1, selected: new Set(['one', 'two', 'missing']),
    nodes: options.nodes || [{ id: 'one', name: 'HK.1' }, { id: 'two', name: 'US.2' }],
    confirm: async () => true,
    post: async () => {}, refreshes: 0, reads: [],
    inventory: async () => ({ nodes: state.nodes, total: state.nodes.length }),
  };
  api.bind({ authorized: () => Boolean(state.user), epoch: () => state.epoch, getUser: () => state.user,
    getSelected: () => state.selected, getNodes: () => state.nodes, confirm: (...args) => state.confirm(...args),
    api: async path => { state.reads.push(path); return state.inventory(); },
    post: async (path, payload) => { calls.push({ path, ...payload }); await state.post(payload); },
    refresh: async () => { state.refreshes++; } });
  const root = api.mount(new Element('div'));
  const find = (tag, caption) => root.descendants().find(item => item.tag === tag && item.text === caption);
  const button = caption => find('button', caption);
  const input = caption => find('label', caption).children[0];
  const type = (caption, value) => { const field = input(caption); field.value = value; field.events.input(); };
  return { state, calls, actions, api, document, button, input, type, root, downloads, blobs, timers, windowEvents };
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

function historyStorage() {
  const data = new Map();
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
    read: () => JSON.parse(data.get('subhub.node-batch-undo.v1.one') ?? 'null'),
  };
}

async function prefixBatch(view, prefix) {
  view.type('添加前缀', prefix);
  await view.button('确认批量改名').events.click();
}

test('clearing history restores focus to an available edit field when no report remains', async () => {
  const storage = historyStorage(), view = fixture({ storage });
  await prefixBatch(view, 'focus ');
  const clear = view.button('清空本机改名历史');
  clear.focus();
  view.state.confirm = async () => { view.document.body.focus(); return true; };
  await clear.events.click();
  assert.equal(storage.read(), null);
  assert.equal(view.document.activeElement, view.input('查找文字'));
});

function filterHistory(view, label, value) {
  const select = view.input(label);
  select.value = value;
  select.events.change();
}

function selectBatch(view, batch = 'all', checked = true) {
  const heading = batch === 'all' ? '全选匹配批次' : `#${batch} · `;
  const label = view.root.descendants().find(node => node.tag === 'label' && node.textContent.startsWith(heading));
  const checkbox = label.children[0];
  assert.equal(checkbox.type, 'checkbox');
  checkbox.checked = checked;
  checkbox.events.change();
  return checkbox;
}

test('batch picker exports only checked counts and confirms removal without changing nodes or remaining history', async () => {
  const storage = historyStorage();
  const view = fixture({ storage });
  await prefixBatch(view, 'private ');
  await prefixBatch(view, 'middle ');
  await prefixBatch(view, 'last ');
  await view.button('撤销上一步改名').events.click();
  const before = storage.read();
  const calls = view.calls.length;
  const download = view.button('导出所选历史 JSON');
  const remove = view.button('清理所选历史');
  assert.equal(download.disabled, true);
  assert.equal(remove.disabled, true);
  const all = selectBatch(view);
  selectBatch(view, 2, false);
  assert.equal(all.checked, false);
  assert.equal(all.indeterminate, true);
  assert.match(view.root.textContent, /已选 2 批，待恢复 2 个名称，3 条报告/);
  await download.events.click();
  assert.equal(view.blobs.size, 0);
  assert.match(view.downloads[0].name, /^subhub-batch-history-.*\.json$/);
  const json = await view.downloads[0].blob.text();
  assert.doesNotMatch(json, /private|HK\.1|US\.2|"one"|"id"|"user"|before|after/);
  assert.deepEqual(JSON.parse(json).batches, [
    { batch: 3, pending: 0, createdAt: null, reports: before.report.slice(2) },
    { batch: 1, pending: 2, createdAt: new Date(before.stack[0].time).toISOString(), reports: before.report.slice(0, 1) },
  ]);
  let warning;
  view.state.confirm = async (title, message) => { warning = message; return false; };
  await remove.events.click();
  assert.match(warning, /#3, #1 .*2 批，待恢复 2 个名称，3 条报告/);
  assert.deepEqual(storage.read(), before);
  assert.equal(remove.disabled, false);
  view.state.confirm = async () => true;
  await remove.events.click();
  assert.equal(remove.disabled, true);
  assert.deepEqual(storage.read().stack, [before.stack[1]]);
  assert.deepEqual(storage.read().report, [before.report[1]]);
  assert.equal(view.calls.length, calls);
  const next = fixture({ storage, nodes: view.state.nodes });
  assert.match(next.root.textContent, /1 步可撤销/);
  await next.button('撤销上一步改名').events.click();
  assert.deepEqual(next.calls.map(row => row.name), ['private HK.1', 'private US.2']);
});

test('filtering resets batch selection and preserves hidden reports even for the same batch', async () => {
  const storage = historyStorage();
  const view = fixture({ storage });
  await prefixBatch(view, 'one ');
  await prefixBatch(view, 'two ');
  await view.button('撤销上一步改名').events.click();
  selectBatch(view);
  filterHistory(view, '操作结果', 'undo');
  const remove = view.button('清理所选历史');
  assert.equal(remove.disabled, true);
  selectBatch(view);
  await remove.events.click();
  assert.deepEqual(storage.read().report.map(item => item.operation), ['rename', 'rename']);
  assert.deepEqual(storage.read().stack.map(record => record.batch), [1]);
  assert.match(view.root.textContent, /无匹配记录/);
  assert.equal(view.button('导出所选历史 JSON').disabled, true);
  await view.button('重置历史筛选').events.click();
  assert.equal(view.button('撤销上一步改名').disabled, false);
});

test('confirmation never removes a new session or overwrites another tab, and expiry invalidates the selection', async () => {
  for (const change of ['login', 'otherTab', 'expiry']) {
    let now = Date.UTC(2026, 0, 1);
    class Clock extends Date {
      static now() { return now; }
      constructor(value = now) { super(value); }
    }
    const storage = historyStorage();
    const view = fixture({ storage, clock: Clock });
    await prefixBatch(view, 'old ');
    now += 86400000;
    await prefixBatch(view, 'new ');
    const checkbox = selectBatch(view);
    const other = fixture({ storage, clock: Clock });
    const download = view.button('导出所选历史 JSON');
    view.state.confirm = async () => {
      assert.equal(checkbox.disabled, true);
      assert.equal(download.disabled, true);
      if (change === 'login') {
        view.state.user = 'two'; view.state.epoch++; view.api.update();
      } else if (change === 'otherTab') await prefixBatch(other, 'third ');
      else now += 29 * 86400000;
      return true;
    };
    await view.button('清理所选历史').events.click();
    const expected = change === 'login' ? [1, 2] : change === 'otherTab' ? [1, 2, 3] : [2];
    assert.deepEqual(storage.read().stack.map(row => row.batch), expected);
    if (change === 'otherTab') assert.match(view.root.textContent, /已取消清理/);
    if (change === 'expiry') assert.match(view.root.textContent, /匹配记录已变化/);
    if (change === 'login') {
      await download.events.click();
      assert.equal(view.downloads.length, 0);
      assert.doesNotMatch(view.root.textContent, /old HK/);
    }
  }
});

test('history search combines name and batch terms without undoing a hidden step or persisting the query', async () => {
  const storage = historyStorage();
  const view = fixture({ storage });
  await prefixBatch(view, '港 ');
  view.state.selected.delete('one');
  await prefixBatch(view, 'new ');
  const saved = storage.read();
  const query = view.input('搜索改名历史');
  query.focus();
  view.type('搜索改名历史', ' #1  hk.1 港 ');
  assert.equal(view.document.activeElement, query);
  assert.match(view.root.textContent, /匹配 1\/2 批，1\/2 条报告/);
  assert.match(view.root.textContent, /最新批次已隐藏/);
  assert.doesNotMatch(view.root.textContent, /第 2 批/);
  assert.deepEqual(view.root.descendants().filter(item => item.className === 'node-history-match').map(item => item.text), ['港 HK.1 → HK.1']);
  for (const caption of ['撤销上一步改名', '放弃本步撤销']) {
    assert.equal(view.button(caption).disabled, true);
    await view.button(caption).events.click();
  }
  assert.deepEqual(view.state.reads, []);
  assert.deepEqual(storage.read(), saved);
  await view.button('导出操作报告 JSON').events.click();
  const report = JSON.parse(await view.downloads[0].blob.text());
  assert.deepEqual(report.actions, saved.report.slice(0, 1));
  view.type('搜索改名历史', '#10');
  assert.match(view.root.textContent, /无匹配记录/);
  assert.equal(view.button('导出操作报告 JSON').disabled, true);
  await view.button('重置历史筛选').events.click();
  assert.equal(query.value, '');
  assert.equal(view.document.activeElement, query);
  assert.equal(view.button('撤销上一步改名').disabled, false);
  assert.match(view.root.textContent, /第 2 批/);
});

test('time and outcome filters use actual reports, including unsubmitted and failed rows after reload', async () => {
  let now = Date.UTC(2026, 1, 1);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const storage = historyStorage();
  const view = fixture({ storage, clock: Clock });
  view.state.post = async payload => { if (payload.id === 'two') throw Error(); };
  await prefixBatch(view, 'one ');
  now += 2 * 86400000;
  view.state.post = async () => view.button('停止后续改名').events.click();
  await prefixBatch(view, 'two ');
  const fresh = fixture({ storage, clock: Clock, nodes: view.state.nodes });
  filterHistory(fresh, '操作时间', '1');
  assert.match(fresh.root.textContent, /匹配 1\/2 批，1\/2 条报告/);
  filterHistory(fresh, '操作结果', 'failed');
  assert.match(fresh.root.textContent, /无匹配记录/);
  filterHistory(fresh, '操作时间', '7');
  assert.match(fresh.root.textContent, /改名 #1 · 成功 1，失败 1/);
  filterHistory(fresh, '操作结果', 'unsubmitted');
  assert.match(fresh.root.textContent, /改名 #2 · 成功 1，失败 0，未提交 1/);
  await fresh.button('撤销上一步改名').events.click();
  filterHistory(fresh, '操作结果', 'undo');
  fresh.type('搜索改名历史', '#2');
  assert.match(fresh.root.textContent, /撤销 #2 · 成功 1/);
  filterHistory(fresh, '操作结果', 'pending');
  assert.match(fresh.root.textContent, /无匹配记录/);
  fresh.state.epoch++; fresh.state.user = 'other'; fresh.api.update();
  assert.equal(fresh.input('搜索改名历史').value, '');
  assert.equal(fresh.input('操作结果').value, '');
  assert.equal(fresh.button('重置历史筛选').disabled, true);
});

test('reload restores account-scoped renames, but never issues requests until a confirmed inventory check', async () => {
  const storage = historyStorage();
  const first = fixture({ storage });
  first.state.nodes[0].server = 'not-for-storage.invalid';
  await prefixBatch(first, 'group ');
  const saved = storage.read();
  assert.deepEqual(saved.stack[0].rows, [
    { id: 'one', before: 'HK.1', after: 'group HK.1' }, { id: 'two', before: 'US.2', after: 'group US.2' },
  ]);
  assert.doesNotMatch(JSON.stringify(saved), /not-for-storage/);
  first.api.clear();
  const other = fixture({ storage, user: 'two' });
  assert.equal(other.button('撤销上一步改名').disabled, true);
  assert.equal(other.button('导出操作报告 JSON').disabled, true);
  await prefixBatch(other, 'other ');
  const reloaded = fixture({ storage, nodes: first.state.nodes });
  assert.match(reloaded.root.textContent, /group HK\.1 → HK\.1/);
  assert.doesNotMatch(reloaded.root.textContent, /other HK/);
  assert.deepEqual(reloaded.state.reads, []);
  assert.deepEqual(reloaded.calls, []);
  await reloaded.button('撤销上一步改名').events.click();
  assert.deepEqual(reloaded.state.reads, ['/api/nodes']);
  assert.deepEqual(reloaded.calls.map(row => row.name), ['HK.1', 'US.2']);
  assert.deepEqual(storage.read().report.map(item => item.operation), ['rename', 'undo']);
  const afterUndo = fixture({ storage });
  assert.equal(afterUndo.button('撤销上一步改名').disabled, true);
  await afterUndo.button('导出操作报告 JSON').events.click();
  assert.deepEqual(JSON.parse(await afterUndo.downloads[0].blob.text()).actions, storage.read().report);
  await prefixBatch(afterUndo, 'next ');
  assert.equal(storage.read().stack[0].batch, 2);
  await afterUndo.button('放弃本步撤销').events.click();
  assert.deepEqual(storage.read().stack, []);
  afterUndo.state.confirm = async () => false;
  await afterUndo.button('清空本机改名历史').events.click();
  assert.equal(storage.read().report.length, 3);
  afterUndo.state.confirm = async () => true;
  await afterUndo.button('清空本机改名历史').events.click();
  assert.equal(storage.read(), null);
  assert.match(fixture({ storage, user: 'two' }).root.textContent, /other HK\.1/);
});

test('a checkpoint persists each completed write and a failed undo can be retried alone after reload', async () => {
  const storage = historyStorage();
  const first = fixture({ storage });
  const nodes = first.state.nodes;
  nodes.push({ id: 'three', name: 'FR' });
  first.state.selected.add('three');
  let checkpoint;
  first.state.post = async payload => {
    if (payload.id === 'two') {
      checkpoint = storage.read();
      throw Error('failed');
    }
  };
  await prefixBatch(first, 'local ');
  assert.deepEqual(checkpoint.stack[0].rows.map(row => row.id), ['one']);
  assert.deepEqual(storage.read().stack[0].rows.map(row => row.id), ['one', 'three']);
  const second = fixture({ storage, nodes });
  second.state.post = async payload => { if (payload.id === 'three') throw Error('failed'); };
  await second.button('撤销上一步改名').events.click();
  assert.deepEqual(storage.read().stack[0].rows.map(row => row.id), ['three']);
  const third = fixture({ storage, nodes });
  await third.button('撤销上一步改名').events.click();
  assert.deepEqual(third.calls.map(row => row.id), ['three']);
  assert.deepEqual(storage.read().stack, []);
});

test('thirty-day expiry prunes individual batches and reports on reload and while the panel stays open', async () => {
  const storage = historyStorage();
  const day = 86400000;
  let now = Date.UTC(2026, 0, 1);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const view = fixture({ storage, clock: Clock });
  await prefixBatch(view, 'old ');
  now += day;
  await prefixBatch(view, 'new ');
  now += 29 * day;
  const reloaded = fixture({ storage, clock: Clock });
  assert.deepEqual(storage.read().stack.map(item => item.batch), [2]);
  assert.deepEqual(storage.read().report.map(item => item.batch), [2]);
  assert.match(reloaded.root.textContent, /已清理过期/);
  now += day;
  await reloaded.button('撤销上一步改名').events.click();
  assert.equal(reloaded.button('撤销上一步改名').disabled, true);
  assert.equal(reloaded.button('导出操作报告 JSON').disabled, true);
  assert.equal(storage.read(), null);
  assert.deepEqual(reloaded.state.reads, []);
});

test('invalid records, duplicate rows, extra report fields and account mismatches are removed before display', async () => {
  const storage = historyStorage();
  await prefixBatch(fixture({ storage }), 'private ');
  const data = storage.read();
  const record = data.stack[0];
  for (const corrupt of ['{', { ...data, user: 'different' }, { ...data, sequence: -1 },
    { ...data, stack: [{ ...record, rows: [record.rows[0], record.rows[0]] }] },
    { ...data, report: [{ ...data.report[0], payload: 'private' }] }]) {
    storage.setItem('subhub.node-batch-undo.v1.one', typeof corrupt === 'string' ? corrupt : JSON.stringify(corrupt));
    const view = fixture({ storage });
    assert.doesNotMatch(view.root.textContent, /private/);
    assert.match(view.root.textContent, /格式无效/);
    assert.equal(storage.data.size, 0);
    assert.equal(view.button('撤销上一步改名').disabled, true);
  }
});

test('storage quota and concurrent tabs preserve newer records and keep session undo available', async () => {
  const storage = historyStorage();
  const first = fixture({ storage });
  const other = fixture({ storage });
  await prefixBatch(first, 'newer ');
  const expected = storage.read();
  await prefixBatch(other, 'older ');
  assert.match(other.root.textContent, /未持久保存/);
  assert.deepEqual(storage.read(), expected);
  const quota = fixture({ storage: { ...historyStorage(), setItem() { throw Error('quota'); } } });
  await prefixBatch(quota, 'local ');
  assert.match(quota.root.textContent, /未持久保存/);
  assert.match(quota.root.textContent, /已改名 2 个/);
  await quota.button('撤销上一步改名').events.click();
  assert.deepEqual(quota.state.nodes.map(row => row.name), ['HK.1', 'US.2']);
});

test('a late rename response cannot repopulate history after switching accounts', async () => {
  const storage = historyStorage();
  const view = fixture({ storage });
  view.state.post = async () => { view.state.epoch++; view.state.user = 'new'; view.api.update(); };
  await prefixBatch(view, 'private ');
  assert.equal(storage.data.size, 0);
  assert.equal(view.calls.length, 1);
  assert.doesNotMatch(view.root.textContent, /private/);
});

test('retention previews the whole history even when filtered and keeps independent batch and report limits after reload', async () => {
  const storage = historyStorage();
  const view = fixture({ storage });
  for (const prefix of ['a', 'b', 'c']) await prefixBatch(view, prefix);
  view.type('搜索改名历史', '#1');
  view.type('保留批次数上限', '1');
  view.type('保留报告条数上限', '2');
  assert.match(view.root.textContent, /应用将清理 2 批撤销步骤、1 条报告/);
  const apply = view.button('应用历史保留策略');
  const before = storage.read();
  view.state.confirm = async (title, message) => {
    assert.equal(title, '更改撤销历史保留策略');
    assert.match(message, /清理无法撤销/);
    assert.equal(view.input('保留批次数上限').disabled, true);
    return false;
  };
  await apply.events.click();
  assert.deepEqual(storage.read(), before);
  assert.equal(apply.disabled, false);
  view.state.confirm = async () => true;
  await apply.events.click();
  assert.deepEqual(storage.read().stack.map(record => record.batch), [3]);
  assert.deepEqual(storage.read().report.map(item => item.batch), [2, 3]);
  assert.equal(view.calls.length, 6);
  const reload = fixture({ storage, nodes: view.state.nodes });
  assert.equal(reload.input('保留批次数上限').value, '1');
  assert.equal(reload.input('保留报告条数上限').value, '2');
  await prefixBatch(reload, 'd');
  assert.deepEqual(storage.read().stack.map(record => record.batch), [4]);
  assert.deepEqual(storage.read().report.map(item => item.batch), [3, 4]);
  await reload.button('撤销上一步改名').events.click();
  assert.equal(storage.read().stack.length, 0);
  assert.deepEqual(storage.read().report.map(item => item.operation), ['rename', 'undo']);
  assert.equal(reload.state.nodes[0].name, 'cbaHK.1');
});

function recoverableHistory() {
  let now = Date.UTC(2026, 3, 5);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const storage = historyStorage();
  const view = fixture({ storage, clock: Clock });
  const box = view.root.descendants().find(item => item.className === 'node-history-recovery');
  const restore = view.button('撤销历史清理');
  return { ...view, storage, box, restore, clock: Clock,
    advance(elapsed, fire = true) {
      now += elapsed;
      if (fire) for (const [callback, due] of [...view.timers]) if (due <= now) callback();
    },
  };
}

test('rename cleanup reminder changes reschedule one timer without extending the active window', async () => {
  const view = recoverableHistory();
  const caption = '撤销到期提醒';
  const select = view.input(caption);
  const reminder = view.root.descendants().find(item => item.className === 'node-history-reminder');
  assert.deepEqual(select.children.map(option => option.value), ['0', '5', '10', '30', '60']);
  assert.equal(select.value, '10');
  assert.equal(select.attributes['aria-describedby'], 'nodeCleanupReminderHint');
  await prefixBatch(view, 'private');
  selectBatch(view);
  filterHistory(view, '清理撤销时长', '15');
  filterHistory(view, caption, '30');
  assert.match(view.root.textContent, /下次清理后将立即提醒/);
  view.state.confirm = async () => {
    assert.equal(select.disabled, true);
    filterHistory(view, caption, '0');
    assert.equal(select.value, '30');
    return true;
  };
  await view.button('清理所选历史').events.click();
  assert.match(reminder.textContent, /即将到期/);
  assert.equal(select.disabled, false);
  select.focus();
  filterHistory(view, caption, '5');
  assert.equal(reminder.textContent, '');
  view.advance(9999);
  assert.equal(reminder.textContent, '');
  view.advance(1);
  assert.match(reminder.textContent, /即将到期/);
  assert.doesNotMatch(reminder.textContent, /private|HK\.1/);
  filterHistory(view, caption, '0');
  assert.equal(reminder.textContent, '');
  assert.equal(view.timers.size, 1);
  view.advance(4999);
  assert.equal(view.box.hidden, false);
  view.advance(1);
  assert.equal(view.box.hidden, true);
  assert.match(reminder.textContent, /窗口已结束/);
  assert.equal(view.document.activeElement, select);
  assert.equal(view.timers.size, 0);
});

test('rename reminder preferences validate local values, respect accounts and survive storage errors in memory', async () => {
  const key = 'subhub.node-cleanup-reminder.v1.one';
  const caption = '撤销到期提醒';
  const storage = historyStorage();
  storage.setItem(key, '-60');
  const view = fixture({ storage });
  assert.equal(view.input(caption).value, '10');
  filterHistory(view, caption, '0');
  assert.equal(fixture({ storage }).input(caption).value, '0');
  assert.equal(fixture({ storage, user: 'another' }).input(caption).value, '10');
  filterHistory(view, caption, '999');
  assert.equal(view.input(caption).value, '0');
  filterHistory(view, caption, '10');
  assert.equal(storage.data.size, 0);
  const save = storage.setItem;
  storage.setItem = () => { throw Error('PRIVATE'); };
  filterHistory(view, caption, '5');
  assert.equal(view.input(caption).value, '5');
  assert.match(view.root.textContent, /无法保存，提醒仅本页有效/);
  assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  storage.setItem = save;
  const stale = view.input(caption);
  view.state.epoch++;
  view.api.update();
  stale.value = '0';
  stale.events.change();
  assert.equal(storage.data.size, 0);
  assert.equal(view.input(caption).value, '10');
});

test('rename reminder preference follows same-account storage events and explicit settings imports', () => {
  const storage = historyStorage();
  const view = fixture({ storage });
  const caption = '撤销到期提醒';
  const select = view.input(caption);
  const key = 'subhub.node-cleanup-reminder.v1.one';
  storage.setItem(key, '30');
  view.windowEvents.get('storage')({ key, newValue: '30' });
  assert.equal(select.value, '30');

  storage.setItem('subhub.node-cleanup-reminder.v1.two', '5');
  view.windowEvents.get('storage')({ key: 'subhub.node-cleanup-reminder.v1.two', newValue: '5' });
  assert.equal(select.value, '30');

  storage.setItem(key, '0');
  view.api.remindersChanged();
  assert.equal(select.value, '0');
  storage.removeItem(key);
  view.windowEvents.get('storage')({ key: null });
  assert.equal(select.value, '10');

  view.state.user = 'another';
  view.state.epoch++;
  view.api.update();
  const nextSelect = view.input(caption);
  storage.setItem(key, '60');
  view.windowEvents.get('storage')({ key, newValue: '60' });
  assert.equal(nextSelect.value, '10');
});

test('a per-account undo window changes the retention preview and confirmation without extending existing recovery', async () => {
  const view = recoverableHistory();
  const caption = '清理撤销时长';
  const select = view.input(caption);
  assert.deepEqual(select.children.map(option => option.value), ['15', '30', '60', '120', '300']);
  assert.equal(select.value, '60');
  assert.equal(select.attributes['aria-describedby'], 'nodeCleanupDurationHint');
  for (const prefix of ['first', 'second']) await prefixBatch(view, prefix);
  const before = view.storage.read();
  view.type('保留批次数上限', '1');
  filterHistory(view, caption, '15');
  assert.match(view.root.textContent, /15 秒内可恢复/);
  assert.deepEqual(view.storage.read(), before);
  const setup = { storage: view.storage, clock: view.clock };
  assert.equal(fixture(setup).input(caption).value, '15');
  assert.equal(fixture({ ...setup, user: 'another' }).input(caption).value, '60');
  view.state.confirm = async (_title, message) => {
    assert.match(message, /15 秒内可恢复/);
    assert.equal(select.disabled, true);
    filterHistory(view, caption, '300');
    assert.equal(select.value, '15');
    return true;
  };
  await view.button('应用历史保留策略').events.click();
  assert.equal(select.disabled, false);
  filterHistory(view, caption, '300');
  view.advance(14999);
  assert.equal(view.box.hidden, false);
  view.advance(1);
  assert.equal(view.box.hidden, true);
  assert.equal(view.storage.read().stack.length, 1);
  assert.equal(fixture(setup).input(caption).value, '300');
  filterHistory(view, caption, '60');
  assert.equal(view.storage.data.size, 1);
});

test('cleanup-window presets persist safe values and the recovery reminder appears near expiry only', async () => {
  const view = recoverableHistory();
  const presets = view.root.descendants().filter(item => item.className === 'node-history-presets');
  assert.equal(presets.length, 1);
  const buttons = presets[0].descendants().filter(item => item.tag === 'button');
  assert.deepEqual(buttons.map(button => button.text), ['快速 · 15 秒', '均衡 · 1 分钟', '从容 · 5 分钟']);
  assert.equal(buttons[1].attributes['aria-pressed'], 'true');
  buttons[0].events.click();
  assert.equal(view.input('清理撤销时长').value, '15');
  assert.equal(buttons[0].attributes['aria-pressed'], 'true');
  assert.equal(view.storage.getItem('subhub.node-cleanup-seconds.v1.one'), '15');
  await prefixBatch(view, 'first');
  await prefixBatch(view, 'second');
  const reminder = view.root.descendants().find(item => item.className === 'node-history-reminder');
  assert.equal(reminder.attributes.role, 'status');
  view.type('保留批次数上限', '1');
  view.state.confirm = async () => {
    assert.equal(buttons[2].disabled, true);
    buttons[2].events.click();
    assert.equal(view.input('清理撤销时长').value, '15');
    return true;
  };
  await view.button('应用历史保留策略').events.click();
  const deadline = new Date(view.clock.now() + 15000).toLocaleTimeString();
  assert.equal(view.timers.size, 1);
  view.advance(4999);
  assert.equal(reminder.textContent, '');
  view.advance(1);
  assert.match(reminder.textContent, /即将到期/);
  assert.ok(reminder.textContent.includes(deadline));
  assert.doesNotMatch(reminder.textContent, /first|second|HK\.1/);
  buttons[2].events.click();
  assert.equal(view.input('清理撤销时长').value, '300');
  assert.equal(view.box.hidden, false);
  view.advance(10000);
  assert.equal(view.box.hidden, true);
  assert.match(reminder.textContent, /撤销窗口已结束/);
  assert.equal(view.timers.size, 0);
  assert.equal(view.storage.read().stack.length, 1);
});

test('selection cleanup reminders are cancelled by undo, dismissal or another login without lingering timers', async () => {
  for (const action of ['undo', 'discard', 'login']) {
    const view = recoverableHistory();
    const button = view.button('均衡 · 1 分钟');
    filterHistory(view, '清理撤销时长', '30');
    assert.equal(button.attributes['aria-pressed'], 'false');
    await prefixBatch(view, 'private');
    selectBatch(view);
    await view.button('清理所选历史').events.click();
    const reminder = view.root.descendants().find(item => item.className === 'node-history-reminder');
    const [notify] = view.timers.keys();
    view.advance(22000);
    assert.match(reminder.textContent, /即将到期/);
    if (action === 'undo') await view.restore.events.click();
    if (action === 'discard') await view.button('放弃恢复').events.click();
    if (action === 'login') {
      view.state.user = 'next';
      view.state.epoch++;
      view.api.update();
      button.events.click();
      assert.equal(view.storage.getItem('subhub.node-cleanup-seconds.v1.one'), '30');
    }
    notify();
    assert.equal(reminder.textContent, '');
    assert.equal(view.timers.size, 0);
    assert.equal(view.box.hidden, true);
  }
});

test('selection cleanup uses the saved window, and invalid or unwritable preferences cannot erase history', async () => {
  const view = recoverableHistory();
  const key = 'subhub.node-cleanup-seconds.v1.one';
  const caption = '清理撤销时长';
  await prefixBatch(view, 'first');
  view.storage.setItem(key, '3600000');
  const reload = fixture({ storage: view.storage, clock: view.clock });
  assert.equal(reload.input(caption).value, '60');
  const save = view.storage.setItem;
  view.storage.setItem = (name, value) => {
    if (name === key) throw Error('quota');
    save(name, value);
  };
  filterHistory(view, caption, '120');
  assert.match(view.root.textContent, /无法保存，时长仅本页有效/);
  filterHistory(view, caption, '3000');
  assert.equal(view.input(caption).value, '120');
  selectBatch(view);
  view.state.confirm = async (_title, message) => {
    assert.match(message, /120 秒内可撤销/);
    return true;
  };
  await view.button('清理所选历史').events.click();
  view.advance(119999);
  await view.restore.events.click();
  assert.equal(view.storage.read().stack.length, 1);
  const stale = view.input(caption);
  view.state.epoch++;
  view.state.user = 'next';
  view.api.update();
  stale.value = '60';
  stale.events.change();
  assert.equal(view.storage.getItem(key), '3600000');
  assert.equal(view.input(caption).value, '60');
});

test('policy cleanup undo restores the limits and original order, retaining filters without touching any node', async () => {
  const view = recoverableHistory();
  for (const name of ['private', 'second', 'third']) await prefixBatch(view, name);
  const before = view.storage.read();
  const calls = view.calls.length;
  view.type('搜索改名历史', '#1');
  view.type('保留批次数上限', '1');
  view.type('保留报告条数上限', '2');
  await view.button('应用历史保留策略').events.click();
  assert.equal(view.box.hidden, false);
  assert.match(view.box.textContent, /2 批、1 条报告.*还原原保留策略/);
  assert.equal(view.restore.attributes['aria-describedby'], 'nodeHistoryRecoveryMessage');
  assert.doesNotMatch(view.box.textContent, /private|HK\.1/);
  assert.equal(view.storage.data.size, 1);
  assert.deepEqual(view.storage.read().stack.map(record => record.batch), [3]);
  const fresh = fixture({ storage: view.storage, clock: view.clock });
  await fresh.button('撤销历史清理').events.click();
  assert.equal(view.storage.read().stack.length, 1);
  view.advance(59999);
  await view.restore.events.click();
  assert.deepEqual(view.storage.read(), { ...before, savedAt: view.clock.now() });
  assert.equal(view.input('搜索改名历史').value, '#1');
  assert.equal(view.input('保留批次数上限').value, '10');
  assert.equal(view.input('保留报告条数上限').value, '20');
  assert.equal(view.box.hidden, true);
  assert.equal(view.timers.size, 0);
  assert.match(view.document.activeElement.textContent, /3 步可撤销/);
  await view.restore.events.click();
  assert.equal(view.calls.length, calls);
  assert.deepEqual(view.state.reads, []);
});

test('only the last selected cleanup is recoverable and a newer batch or explicit dismissal drops the in-memory copy', async () => {
  const view = recoverableHistory();
  for (const name of ['a', 'b', 'c']) await prefixBatch(view, name);
  for (const batch of [1, 2]) {
    selectBatch(view, batch);
    await view.button('清理所选历史').events.click();
    assert.equal(view.timers.size, 1);
  }
  view.type('搜索改名历史', '#3');
  await view.restore.events.click();
  assert.deepEqual(view.storage.read().stack.map(item => item.batch), [2, 3]);
  selectBatch(view, 3);
  await view.button('清理所选历史').events.click();
  await view.button('放弃恢复').events.click();
  assert.equal(view.timers.size, 0);
  await view.restore.events.click();
  assert.deepEqual(view.storage.read().report.map(item => item.batch), [2]);
  await view.button('重置历史筛选').events.click();
  selectBatch(view);
  await view.button('清理所选历史').events.click();
  assert.equal(view.storage.data.size, 0);
  await prefixBatch(view, 'd');
  assert.equal(view.box.hidden, true);
  await view.restore.events.click();
  assert.deepEqual(view.storage.read().stack.map(item => item.batch), [4]);
});

test('cleanup recovery checks wall time even with suspended timers, account changes, and stale storage', async () => {
  for (const cause of ['timer', 'suspended', 'clock', 'account', 'tab', 'quota']) {
    const view = recoverableHistory();
    for (const name of ['before', 'after']) await prefixBatch(view, name);
    view.type('保留批次数上限', '1');
    await view.button('应用历史保留策略').events.click();
    view.restore.focus();
    if (cause === 'timer' || cause === 'suspended') view.advance(60000, cause === 'timer');
    if (cause === 'clock') view.advance(-1, false);
    if (cause === 'account') { view.state.user = 'two'; view.state.epoch++; view.api.update(); }
    if (cause === 'tab') await prefixBatch(fixture({ storage: view.storage, clock: view.clock }), 'new');
    const write = view.storage.setItem;
    if (cause === 'quota') view.storage.setItem = () => { throw new Error('quota'); };
    const after = view.storage.read();
    await view.restore.events.click();
    assert.deepEqual(view.storage.read(), after);
    if (cause === 'tab' || cause === 'quota') {
      assert.match(view.root.textContent, /未恢复/);
      assert.match(view.root.textContent, /1 步可撤销/);
    } else {
      assert.equal(view.box.hidden, true);
      assert.equal(view.timers.size, 0);
    }
    if (cause === 'timer') assert.match(view.document.activeElement.textContent, /改名历史/);
    if (cause === 'quota') {
      view.storage.setItem = write;
      await view.restore.events.click();
      assert.equal(view.storage.read().stack.length, 2);
    }
  }
});

test('recovery never brings back records that reached the original retention deadline', async () => {
  const view = recoverableHistory();
  await prefixBatch(view, 'old');
  view.advance(30 * 86400000 - 10000);
  await prefixBatch(view, 'new');
  view.type('保留天数上限', '1');
  await view.button('应用历史保留策略').events.click();
  view.advance(10000);
  await view.restore.events.click();
  assert.equal(view.input('保留天数上限').value, '30');
  assert.deepEqual(view.storage.read().stack.map(item => item.batch), [2]);
  assert.deepEqual(view.storage.read().report.map(item => item.batch), [2]);
});

test('shorter per-account retention expires at its deadline, survives clearing, and can revert to defaults', async () => {
  const storage = historyStorage();
  let now = Date.UTC(2026, 3, 5);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const view = fixture({ storage, clock: Clock });
  view.type('保留天数上限', '1');
  await view.button('应用历史保留策略').events.click();
  assert.deepEqual(storage.read().retention, { batches: 10, reports: 20, days: 1 });
  assert.equal(fixture({ storage, user: 'two' }).input('保留天数上限').value, '30');
  await prefixBatch(view, 'new');
  now += 86400000 - 1;
  view.api.update();
  assert.equal(storage.read().stack.length, 1);
  now++;
  view.api.update();
  assert.deepEqual(storage.read().stack, []);
  assert.deepEqual(storage.read().report, []);
  assert.equal(view.button('撤销上一步改名').disabled, true);
  await prefixBatch(view, 'other');
  await view.button('清空本机改名历史').events.click();
  const next = fixture({ storage, clock: Clock });
  assert.equal(next.input('保留天数上限').value, '1');
  await next.button('恢复默认保留上限').events.click();
  assert.equal(next.input('保留天数上限').value, '30');
  assert.equal(storage.read().retention.days, 1);
  await next.button('应用历史保留策略').events.click();
  assert.equal(storage.read(), null);
});

test('invalid retention cannot trim a valid archive and a competing tab prevents policy changes', async () => {
  const storage = historyStorage();
  const original = fixture({ storage });
  await prefixBatch(original, 'a');
  await prefixBatch(original, 'b');
  const key = 'subhub.node-batch-undo.v1.one';
  storage.setItem(key, JSON.stringify({ ...storage.read(), retention: { batches: 1, reports: 2, days: 0 } }));
  const view = fixture({ storage });
  assert.match(view.root.textContent, /保留策略无效/);
  assert.match(view.root.textContent, /2 步可撤销/);
  const apply = view.button('应用历史保留策略');
  for (const invalid of ['', '-1', '1.5', '11']) {
    view.type('保留批次数上限', invalid);
    assert.equal(apply.disabled, true);
    await apply.events.click();
    assert.equal(storage.read().stack.length, 2);
  }
  view.type('保留批次数上限', '1');
  view.state.confirm = async () => { storage.removeItem(key); return true; };
  await apply.events.click();
  assert.match(view.root.textContent, /未清理历史/);
  assert.match(view.root.textContent, /2 步可撤销/);
  assert.equal(storage.read(), null);
});

test('an account change or more entries expiring during retention confirmation requires a new review', async () => {
  const storage = historyStorage();
  let now = Date.UTC(2026, 3, 5);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const view = fixture({ storage, clock: Clock });
  await prefixBatch(view, 'one');
  now += 100;
  await prefixBatch(view, 'two');
  now += 86400000 - 100;
  const previous = storage.read();
  view.type('保留天数上限', '1');
  view.state.confirm = async () => { now += 100; return true; };
  await view.button('应用历史保留策略').events.click();
  assert.match(view.root.textContent, /请重新检查预览/);
  assert.deepEqual(storage.read(), previous);
  view.state.confirm = async () => { view.state.epoch++; view.state.user = 'next'; view.api.update(); return true; };
  await view.button('应用历史保留策略').events.click();
  assert.deepEqual(storage.read(), previous);
  assert.equal(view.input('保留天数上限').value, '30');
  assert.equal(view.button('撤销上一步改名').disabled, true);
});

test('cleanup preview separates age, batch and report limits and names all affected batches even outside filters', async () => {
  const storage = historyStorage();
  let now = Date.UTC(2026, 4, 1);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const view = fixture({ storage, clock: Clock });
  const list = view.root.descendants().find(node => node.className === 'node-history-cleanup');
  assert.equal(list.hidden, true);
  await prefixBatch(view, 'private');
  now += 86400000;
  for (const prefix of ['red', 'green', 'blue']) await prefixBatch(view, prefix);
  view.type('搜索改名历史', '#4');
  view.type('保留天数上限', '1');
  view.type('保留批次数上限', '1');
  view.type('保留报告条数上限', '2');
  assert.equal(list.hidden, false);
  assert.equal(list.tabIndex, 0);
  assert.equal(list.attributes['aria-label'], '按新策略将删除的记录');
  assert.equal(list.children.length, 5);
  assert.match(list.children[0].textContent, /撤销步骤 #1 · 待恢复 2 个.*超过保留天数/);
  assert.match(list.children[1].textContent, /撤销步骤 #2.*超过批次数/);
  assert.match(list.children[2].textContent, /撤销步骤 #3.*超过批次数/);
  assert.match(list.children[3].textContent, /报告 · 改名 #1.*超过保留天数/);
  assert.match(list.children[4].textContent, /报告 · 改名 #2 · 成功 2，失败 0，未提交 0.*超过报告条数/);
  assert.doesNotMatch(list.textContent, /private|HK\.1|#4/);
  const previous = storage.read();
  view.state.confirm = async (_title, message) => {
    assert.match(message, /涉及批次 #1, #2, #3$/);
    assert.doesNotMatch(message, /private|HK\.1|#4/);
    return false;
  };
  await view.button('应用历史保留策略').events.click();
  assert.deepEqual(storage.read(), previous);
  assert.equal(list.children.length, 5);
  view.type('保留批次数上限', '0');
  assert.equal(list.hidden, true);
  assert.equal(list.textContent, '');
  view.type('保留批次数上限', '1');
  view.state.confirm = async () => true;
  await view.button('应用历史保留策略').events.click();
  assert.equal(list.hidden, true);
  assert.deepEqual(storage.read().stack.map(record => record.batch), [4]);
  assert.deepEqual(storage.read().report.map(item => item.batch), [3, 4]);
  assert.equal(view.calls.length, 8);
});

test('a new expiry before apply refreshes the preview first and includes completed undo reports', async () => {
  const storage = historyStorage();
  let now = Date.UTC(2026, 4, 1);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  const view = fixture({ storage, clock: Clock });
  await prefixBatch(view, 'home');
  await view.button('撤销上一步改名').events.click();
  const before = storage.read();
  const list = view.root.descendants().find(node => node.className === 'node-history-cleanup');
  view.type('保留天数上限', '1');
  assert.equal(list.hidden, true);
  now += 86400000;
  view.state.confirm = async () => assert.fail('outdated preview should be refreshed before asking for confirmation');
  await view.button('应用历史保留策略').events.click();
  assert.deepEqual(storage.read(), before);
  assert.match(view.root.textContent, /重新检查预览/);
  assert.equal(list.children.length, 2);
  assert.match(list.textContent, /报告 · 改名 #1.*报告 · 撤销 #1/);
  view.state.confirm = async () => true;
  await view.button('应用历史保留策略').events.click();
  assert.deepEqual(storage.read().report, []);
});
