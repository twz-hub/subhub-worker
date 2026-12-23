import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-layout.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../static/panel-layout.css', import.meta.url), 'utf8');
const ids = ['panelRegionsMount', 'panelWeeklyReportMount', 'panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'];
function fixture(blocked = false, lang = 'zh', options = {}) {
  let language = lang;
  class Element {
    constructor(tag) { this.tag = tag; this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.events = {}; this.attributes = {}; this.value = ''; }
    appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    insertBefore(child, before) { child.remove(); child.parentNode = this; this.children.splice(this.children.indexOf(before), 0, child); }
    remove() { if (this.parentNode) { if (document.activeElement && this.contains(document.activeElement)) document.activeElement = document.body; this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); } this.parentNode = null; }
    replaceChildren() { for (const child of [...this.children]) child.remove(); }
    addEventListener(name, fn) { this.events[name] = fn; }
    setAttribute(name, value) { this.attributes[name] = options.nativeAttributes ? { name, value: String(value) } : value; }
    getAttribute(name) { const value = this.attributes[name]; return value?.value ?? value ?? null; }
    setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    querySelector(selector) { return this.children.flatMap(child => [child, ...child.children.flatMap(descendant => [descendant, ...descendant.children])]).find(child => selector === '.panel-layout-list' ? child.className === 'panel-layout-list' : selector === '.panel-layout-presets' ? child.className === 'panel-layout-presets' : false) || null; }
    querySelectorAll(selector) { return selector === 'button' ? this.children.filter(child => child.tag === 'button') : []; }
    get isConnected() { let node = this; while (node && node !== document.body) node = node.parentNode; return node === document.body; }
    focus() { if (this.isConnected && !this.disabled) document.activeElement = this; }
  }
  const nodes = new Map(), storage = options.storage || new Map(); let authorized = true, epoch = 1, user = options.user || 'default';
  const dashboard = new Element('main'); dashboard.id = 'page-dashboard'; nodes.set(dashboard.id, dashboard);
  for (const id of ['fixed-before', ...ids.slice(0, 2), 'fixed-between', ...ids.slice(2), 'fixed-after']) { const node = new Element('div'); node.id = id; nodes.set(id, node); dashboard.appendChild(node); }
  const document = { createElement: tag => new Element(tag), createComment: () => new Element('comment'), getElementById: id => nodes.get(id) };
  document.body = new Element('body'); document.activeElement = document.body;
  const localStorage = { getItem: key => storage.get(key), setItem(key, value) { if (blocked) throw new Error('blocked'); storage.set(key, value); } };
  const context = { document, localStorage, SubHubI18n: { getLang: () => language } }; runInNewContext(source, context); const api = context.SubHubPanelLayout;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => user }); const parent = new Element('div'); document.body.appendChild(parent); const root = api.mount(parent);
  const currentRoot = () => parent.children.at(-1) || root;
  const enable = () => { const checkbox = currentRoot().children[2].children[0]; checkbox.checked = true; checkbox.events.change(); };
  const findAction = action => {
    const stack = [...currentRoot().children];
    while (stack.length) {
      const candidate = stack.shift();
      if (candidate.getAttribute('data-layout-action') === action) return candidate;
      stack.push(...candidate.children);
    }
    return null;
  };
  return { api, get root() { return currentRoot(); }, parent, dashboard, storage, document, enable, findAction, setBlocked: value => { blocked = value; }, setEpoch: value => { epoch = value; }, setAuth: value => { authorized = value; }, setUser: value => { user = value; }, setLanguage: value => { language = value; } };
}
test('layout only accepts complete unique fixed-ID permutations', () => {
  const view = fixture(); assert.ok(view.api.normalize({ version: 1, order: ids }));
  for (const value of [{ version: 1, order: ids.slice(1) }, { version: 1, order: Array(8).fill(ids[0]) }, { version: 1, order: [...ids.slice(1), 'secret'] }, { version: 1, order: ids, token: 'x' }]) assert.equal(view.api.normalize(value), null);
});
test('opt-in reorder preserves unrelated dashboard slots and persists only IDs', () => {
  const view = fixture(), before = view.dashboard.children.map(node => node.id);
  assert.equal(view.api.move(ids[0], 7), false); view.enable(); assert.equal(view.api.move(ids[0], 7), true);
  const after = view.dashboard.children.map(node => node.id);
  for (const id of ['fixed-before', 'fixed-between', 'fixed-after']) assert.equal(after.indexOf(id), before.indexOf(id));
  assert.deepEqual(after.filter(id => ids.includes(id)), [...ids.slice(1), ids[0]]);
  assert.deepEqual(JSON.parse([...view.storage.values()][0]), { version: 2, preset: 'custom', order: [...ids.slice(1), ids[0]] });
});
test('stale buttons and old sessions cannot reorder or store settings', () => {
  const view = fixture(); view.enable(); const old = view.root.children[3].children[0].children[2];
  view.api.move(ids[0], 1); const saved = [...view.storage.values()][0]; old.events.click(); assert.equal([...view.storage.values()][0], saved);
  view.setEpoch(2); assert.equal(view.api.move(ids[0], 2), false); view.setAuth(false); view.api.clear(); assert.equal(view.root.parentNode, null);
});
test('storage failure leaves current-page ordering usable and drag targets bounded', () => {
  const view = fixture(true); view.enable(); const list = view.root.children[3];
  list.children[0].events.dragstart({ dataTransfer: { setData() {} } });
  list.children[2].events.drop({ preventDefault() {} });
  assert.equal(view.storage.size, 0); assert.match(view.root.children.at(-1).textContent, /无法保存/);
  assert.equal(view.api.move('outside', 1), false); assert.equal(view.api.move(ids[0], 99), false);
});
test('detached drag callbacks cannot cancel a new rendered drag operation', () => {
  const view = fixture(); view.enable();
  const detached = view.root.children[3].children[0];
  view.api.move(ids[0], 1);
  const current = view.root.children[3].children;
  current[0].events.dragstart({ dataTransfer: { setData() {} } });
  detached.events.dragend();
  current[2].events.drop({ preventDefault() {} });
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), [ids[0], ids[2], ids[1], ...ids.slice(3)]);
});

test('a drag cannot carry over to a translated or reordered layout list', () => {
  for (const redraw of ['language', 'preset']) {
    const view = fixture(); view.enable();
    const original = view.root.children[3].children[0];
    original.events.dragstart({ dataTransfer: { setData() {} } });
    if (redraw === 'language') {
      view.setLanguage('en');
      view.api.mount(view.parent);
    } else view.api.applyPreset('health');
    original.events.dragend();
    const before = view.dashboard.children.map(node => node.id);
    const saved = [...view.storage.values()];
    const current = view.root.children[3].children;
    const unrelated = { preventDefault() { assert.fail('must ignore drops without a drag from this list'); } };
    current[2].events.dragover(unrelated);
    current[2].events.drop(unrelated);
    assert.deepEqual(view.dashboard.children.map(node => node.id), before);
    assert.deepEqual([...view.storage.values()], saved);
    current[0].events.dragstart({ dataTransfer: { setData() {} } });
    current[2].events.drop({ preventDefault() {} });
    assert.notDeepEqual(view.dashboard.children.map(node => node.id), before);
  }
});

test('English layout provides localized accessible move controls and preserves stored IDs', () => {
  const view = fixture(false, 'en'); view.enable();
  assert.equal(view.root.children[0].textContent, 'Overview layout');
  const first = view.root.children[3].children[0];
  assert.equal(first.children[0].textContent, 'Regions');
  assert.equal(first.children[2].attributes['aria-label'], 'Move down: Regions');
  first.children[2].events.click();
  assert.deepEqual(JSON.parse([...view.storage.values()][0]).order, [ids[1], ids[0], ...ids.slice(2)]);
  assert.match(view.root.children.at(-1).textContent, /saved only in this browser/);
});

test('health and operations presets reorder only the eight fixed slots and require opt-in', () => {
  const view = fixture(), before = view.dashboard.children.map(node => node.id);
  assert.deepEqual(Array.from(view.api.presets), ['overview', 'health', 'operations']);
  assert.equal(view.api.applyPreset('health'), false);
  view.enable();
  const presetButtons = view.root.children[4].children;
  assert.equal(presetButtons[1].attributes['aria-pressed'], 'false');
  presetButtons[1].events.click();
  assert.deepEqual(view.dashboard.children.map(node => node.id).filter(id => ids.includes(id)), [
    'panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelWeeklyReportMount',
    'panelRegionsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount',
  ]);
  for (const id of ['fixed-before', 'fixed-between', 'fixed-after']) assert.equal(view.dashboard.children.findIndex(node => node.id === id), before.indexOf(id));
  assert.deepEqual(JSON.parse([...view.storage.values()][0]), { version: 2, preset: 'health', order: ['panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelWeeklyReportMount', 'panelRegionsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'] });
});

test('layout order controls remain usable after rendering', () => {
  const view = fixture(); view.enable();
  const list = view.root.children[3];
  list.children[0].children[2].events.click();
});

test('move buttons retain directional focus after reordering', () => {
  const downView = fixture(); downView.enable();
  downView.root.children[3].children[0].children[2].events.click();
  assert.equal(downView.document.activeElement, downView.root.children[3].children[1].children[2]);

  const upView = fixture(); upView.enable();
  upView.root.children[3].children[3].children[1].events.click();
  assert.equal(upView.document.activeElement, upView.root.children[3].children[2].children[1]);

  const boundaryView = fixture(); boundaryView.enable();
  boundaryView.root.children[3].children.at(-2).children[2].events.click();
  assert.equal(boundaryView.document.activeElement, boundaryView.root.children[3].children.at(-1));
});

test('Alt+Arrow keys reorder a focused item and retain keyboard focus', () => {
  const view = fixture(); view.enable();
  const list = view.root.children[3];
  assert.equal(list.attributes['aria-label'], '总览工具排序列表');
  const first = view.root.children[3].children[0];
  assert.equal(first.tabIndex, 0);
  assert.equal(first.attributes['aria-keyshortcuts'], 'Home End Alt+ArrowUp Alt+ArrowDown');
  let prevented = false;
  first.events.keydown({ target: first, altKey: true, key: 'ArrowDown', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), [ids[1], ids[0], ...ids.slice(2)]);
  assert.equal(view.document.activeElement.tag, 'li');
  assert.equal(view.document.activeElement.children[0].textContent, '地区分布');
  assert.match(view.root.children.at(-1).textContent, /布局顺序已更新/);
});

test('Home and End focus the first and last enabled layout items without reordering', () => {
  const view = fixture(); view.enable();
  const list = view.root.children[3], source = list.children[3];
  const before = view.dashboard.children.map(node => node.id);
  for (const [key, expected] of [['Home', list.children[0]], ['End', list.children.at(-1)]]) {
    let prevented = false;
    source.events.keydown({ target: source, key, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(view.document.activeElement, expected);
  }
  assert.deepEqual(view.dashboard.children.map(node => node.id), before);
  assert.equal(view.storage.size, 0);
});

test('keyboard layout movement requires opt-in, ignores ordinary arrows and rejects stale items', () => {
  const view = fixture();
  const disabledItem = view.root.children[3].children[0];
  assert.equal(disabledItem.tabIndex, -1);
  const event = { altKey: true, key: 'ArrowDown', preventDefault() { throw new Error('must not handle inactive event'); } };
  disabledItem.events.keydown({ ...event, target: disabledItem });
  view.enable();
  const item = view.root.children[3].children[0];
  event.target = item;
  item.events.keydown({ ...event, altKey: false });
  item.events.keydown({ ...event, ctrlKey: true });
  item.events.keydown({ ...event, isComposing: true });
  item.events.keydown({ ...event, keyCode: 229 });
  item.events.keydown({ ...event, target: item.children[2] });
  assert.equal(view.storage.size, 0);
  view.api.move(ids[0], 1);
  const saved = [...view.storage.values()][0];
  item.events.keydown(event);
  assert.equal([...view.storage.values()][0], saved);
});

test('boundary Alt+Arrow keys remain native when an item cannot move further', () => {
  const view = fixture(); view.enable();
  const list = view.root.children[3];
  let prevented = false;
  list.children[0].events.keydown({ target: list.children[0], altKey: true, key: 'ArrowUp', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  prevented = false;
  list.children.at(-1).events.keydown({ target: list.children.at(-1), altKey: true, key: 'ArrowDown', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(view.storage.size, 0);
});

test('reorderable list items have a visible keyboard focus indicator', () => {
  assert.match(styles, /\.panel-layout-list\s+li:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--accent\)/);
});

test('language updates preserve opt-in editing state and refresh labels', () => {
  const view = fixture(false, 'en'); view.enable();
  view.setLanguage('zh-CN'); view.api.mount(view.parent);
  assert.equal(view.root.children[2].children[0].checked, true);
  assert.match(view.root.children[1].textContent, /本浏览器保存/);
});

test('language updates preserve focus on layout items and their move controls', () => {
  for (const target of ['item', 'button', 'preset', 'reset', 'undo']) {
    const view = fixture(false, 'en'); view.enable();
    view.api.move(ids[0], 1);
    let active;
    if (target === 'item') active = view.root.children[3].children[2];
    if (target === 'button') active = view.root.children[3].children[2].children[2];
    if (target === 'preset') active = view.root.children[4].children[1];
    if (target === 'reset') active = view.root.children[5];
    if (target === 'undo') active = view.root.children[6];
    active.focus();
    view.setLanguage('zh-CN'); view.api.mount(view.parent);
    assert.notEqual(view.document.activeElement, active);
    if (target === 'item') assert.equal(view.document.activeElement, view.root.children[3].children[2]);
    if (target === 'button') assert.equal(view.document.activeElement, view.root.children[3].children[2].children[2]);
    if (target === 'preset') assert.equal(view.document.activeElement, view.root.children[4].children[1]);
    if (target === 'reset') assert.equal(view.document.activeElement, view.root.children[5]);
    if (target === 'undo') assert.equal(view.document.activeElement, view.root.children[6]);
  }
});

test('version one order migrates as custom and version two preset claims are validated', () => {
  const custom = [...ids.slice(2), ...ids.slice(0, 2)];
  const migrated = fixture().api.normalize({ version: 1, order: custom });
  assert.deepEqual(JSON.parse(JSON.stringify(migrated)), { version: 2, preset: 'custom', order: custom });
  assert.equal(fixture().api.normalize({ version: 2, preset: 'health', order: ids }), null);
  assert.equal(fixture().api.normalize({ version: 2, preset: 'unknown', order: ids }), null);
  assert.equal(fixture().api.normalize({ version: 2, preset: 'custom', order: ids, token: 'secret' }), null);
});

test('one-step layout undo restores order and preset without changing storage schema', () => {
  const view = fixture(); view.enable();
  assert.equal(view.root.children[6].disabled, true);
  view.api.move(ids[0], 7);
  assert.equal(view.root.children[6].disabled, false);
  view.root.children[6].events.click();
  assert.deepEqual(JSON.parse([...view.storage.values()][0]), { version: 2, preset: 'overview', order: ids });
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), ids);
  assert.equal(view.root.children[6].disabled, true);
  assert.equal(view.document.activeElement, view.root.children[4].children[0]);
});

test('layout actions announce the resulting order and move focus to an available control', () => {
  const view = fixture(); view.enable();
  view.api.move(ids[0], 7);
  assert.equal(view.root.children[7].attributes['aria-live'], 'polite');
  assert.match(view.root.children[7].textContent, /布局顺序已更新。地区分布已移至第 8 位。当前顺序：/);
  const summary = view.root.children[7].textContent.split('当前顺序：')[1];
  assert.ok(summary.indexOf('健康周报') < summary.indexOf('地区分布'));
  view.root.children[6].events.click();
  assert.equal(view.document.activeElement, view.root.children[4].children[0]);
  assert.match(view.root.children[7].textContent, /已撤销布局调整/);
  view.api.move(ids[0], 7);
  view.root.children[5].events.click();
  assert.equal(view.document.activeElement, view.root.children[6]);
  assert.match(view.root.children[7].textContent, /已恢复默认顺序/);
  view.root.children[6].events.click();
  assert.equal(view.document.activeElement, view.root.children[6]);
  assert.equal(view.document.activeElement.disabled, false);
});

test('button, keyboard and drag reorders announce the moved module and its destination', () => {
  for (const method of ['button', 'keyboard', 'drag']) {
    const view = fixture(); view.enable();
    if (method === 'button') view.root.children[3].children[0].children[2].events.click();
    if (method === 'keyboard') {
      const item = view.root.children[3].children[0];
      item.events.keydown({ target: item, altKey: true, key: 'ArrowDown', preventDefault() {} });
    }
    if (method === 'drag') {
      const list = view.root.children[3];
      list.children[0].events.dragstart({ dataTransfer: { setData() {} } });
      list.children[1].events.drop({ preventDefault() {} });
    }
    assert.match(view.root.children.at(-1).textContent, /地区分布已移至第 2 位/);
    assert.equal(view.root.children.at(-1).attributes['aria-atomic'], 'true');
  }
});

test('undoing the only edit of a saved custom layout focuses the available reset action', () => {
  const view = fixture(); view.enable();
  view.api.move(ids[0], 7);
  const checkbox = view.root.children[2].children[0];
  checkbox.checked = false;
  checkbox.events.change();
  view.enable();
  view.root.children[5].events.click();
  view.root.children[6].events.click();
  assert.equal(view.root.children[6].disabled, true);
  assert.equal(view.document.activeElement, view.root.children[5]);
  assert.equal(view.document.activeElement.disabled, false);
});

test('restore-default action is disabled when the active layout is already default', () => {
  const view = fixture();
  assert.equal(view.root.children[5].disabled, true);
  view.enable();
  assert.equal(view.root.children[5].disabled, true);
  view.api.applyPreset('health');
  assert.equal(view.root.children[5].disabled, false);
  view.root.children[5].events.click();
  assert.equal(view.root.children[5].disabled, true);
  view.root.children[6].events.click();
  assert.equal(view.root.children[5].disabled, false);
  view.root.children[6].events.click();
  assert.equal(view.root.children[5].disabled, true);
});

test('layout undo keeps a bounded stack across preset and reorder changes', () => {
  const view = fixture(); view.enable();
  view.api.applyPreset('health');
  const healthOrder = view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id);
  view.api.move(ids[0], 7);
  assert.equal(view.root.children[6].textContent, '撤销布局调整 (2)');
  view.root.children[6].events.click();
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), healthOrder);
  assert.equal(view.root.children[6].textContent, '撤销布局调整 (1)');
  view.root.children[6].events.click();
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), ids);
  assert.equal(view.root.children[6].disabled, true);
});

test('preset and reset can be undone while no-op changes preserve the previous edit', () => {
  const view = fixture(false, 'en'); view.enable();
  view.api.applyPreset('health');
  const health = [...view.storage.values()][0];
  assert.equal(view.api.applyPreset('health'), false);
  view.root.children[6].events.click();
  assert.equal(JSON.parse([...view.storage.values()][0]).preset, 'overview');
  view.api.applyPreset('health');
  view.root.children[5].events.click();
  const saved = [...view.storage.values()][0];
  view.root.children[5].events.click();
  assert.equal([...view.storage.values()][0], saved);
  assert.equal(view.api.move(ids[0], 0), false);
  assert.equal(view.root.children[6].textContent, 'Undo layout change (2)');
  view.root.children[6].events.click();
  assert.equal([...view.storage.values()][0], health);
});

test('undo rejects stale controls, disabling editing clears history and sessions remain isolated', () => {
  const view = fixture(); view.enable(); view.api.move(ids[0], 1);
  const stale = view.root.children[6];
  view.api.move(ids[1], 2);
  const saved = [...view.storage.values()][0];
  stale.events.click(); assert.equal([...view.storage.values()][0], saved);
  const checkbox = view.root.children[2].children[0]; checkbox.checked = false; checkbox.events.change();
  assert.equal(view.root.children[6].disabled, true);
  view.root.children[6].events.click(); assert.equal([...view.storage.values()][0], saved);
  view.enable(); const previousSessionUndo = view.root.children[6];
  assert.equal(previousSessionUndo.disabled, true);
  view.setEpoch(2); previousSessionUndo.events.click();
  assert.equal([...view.storage.values()][0], saved);
  view.api.clear(); const remounted = view.api.mount(view.parent);
  const toggle = remounted.children[2].children[0]; toggle.checked = true; toggle.events.change();
  assert.equal(remounted.children[6].disabled, true);
  previousSessionUndo.events.click(); assert.equal([...view.storage.values()][0], saved);
});

test('saved layout library supports tags, search, pinning and account isolation', () => {
  const view = fixture(); view.enable();
  const name = view.findAction('library-name'), tags = view.findAction('library-tags');
  name.value = 'Night shift'; tags.value = 'ops, quiet'; view.findAction('library-save').events.click();
  const libraryEntry = [...view.storage.entries()].find(([key]) => key.startsWith('subhub_panel_layout_library_v1:'));
  assert.ok(libraryEntry);
  const saved = JSON.parse(libraryEntry[1]); assert.equal(saved.version, 1); assert.equal(saved.items[0].name, 'Night shift'); assert.deepEqual(saved.items[0].tags, ['ops', 'quiet']);
  const search = view.findAction('library-search'); search.value = 'quiet'; search.events.input({ target: search });
  assert.match(view.findAction('library-apply:' + saved.items[0].id).attributes['data-layout-action'], /^library-apply:/);
  view.findAction('library-favorite:' + saved.items[0].id).events.click();
  const updated = JSON.parse(view.storage.get(libraryEntry[0])); assert.equal(updated.items[0].favorite, true);
  view.setUser('different-account'); view.api.bind({ authorized: () => true, epoch: () => 1, getUser: () => 'different-account' });
  const otherRoot = view.api.mount(view.parent); assert.ok(otherRoot); const stack = [...otherRoot.children];
  let otherSummary = '';
  while (stack.length) { const candidate = stack.shift(); if (candidate.className === 'panel-layout-library-empty') otherSummary = candidate.textContent; stack.push(...candidate.children); }
  assert.match(otherSummary, /还没有保存方案|No saved layouts yet/);
});

test('layout history persists, jumps to a point and makes the jump undoable/redone', () => {
  const view = fixture(); view.enable();
  view.api.move(ids[0], 2); view.api.move(ids[1], 3);
  const historyKey = [...view.storage.keys()].find(key => key.startsWith('subhub_panel_layout_history_v1:'));
  assert.ok(historyKey); const stored = JSON.parse(view.storage.get(historyKey)); assert.equal(stored.version, 1); assert.equal(stored.items.length, 2); assert.equal(stored.items[0].source, 'move');
  view.findAction('history:0').events.click();
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), ids);
  view.root.children[6].events.click();
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), [ids[2], ids[0], ids[3], ids[1], ids[4], ids[5], ids[6], ids[7]]);
  view.findAction('redo').events.click();
  assert.deepEqual(view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id), ids);
  view.api.clear(); const remounted = view.api.mount(view.parent); assert.match(remounted.children[6].textContent, /撤销布局调整 \(3\)|Undo layout change \(3\)/);
});

test('layout library and history reject malformed oversized records without changing the current layout', () => {
  const view = fixture(); view.storage.set('subhub_panel_layout_library_v1:default', JSON.stringify({ version: 1, items: [{ id: 'bad', name: 'Bad', order: ids, preset: 'unknown' }] }));
  view.storage.set('subhub_panel_layout_history_v1:default', '{broken');
  assert.doesNotThrow(() => { view.api.clear(); view.api.mount(view.parent); });
  view.enable(); assert.equal(view.findAction('library-delete').disabled, true); assert.match(view.root.children[6].textContent, /撤销布局调整 \(0\)|Undo layout change \(0\)/);
});

test('new layout controls expose stable keyboard focus markers and polite status semantics', () => {
  const view = fixture(); view.enable();
  for (const action of ['library-search', 'library-tag', 'library-name', 'library-tags', 'library-save', 'library-select-all', 'library-delete', 'redo']) {
    const control = view.findAction(action); assert.ok(control, action); assert.equal(control.attributes['data-layout-focus'], action);
  }
  const historyPanel = view.root.children[4].children.find(child => child.className === 'panel-layout-history');
  assert.ok(historyPanel); assert.equal(historyPanel.attributes['aria-label'], '布局撤销历史'); assert.equal(view.root.children[7].attributes['aria-live'], 'polite');
});

const libraryKey = 'subhub_panel_layout_library_v1:default';
const historyKey = 'subhub_panel_layout_history_v1:default';
const layoutKey = 'subhub_panel_layout_v1:default';
const layoutOrder = view => view.dashboard.children.filter(node => ids.includes(node.id)).map(node => node.id);
const savedItems = view => JSON.parse(view.storage.get(libraryKey)).items;
function saveNamed(view, name, tags = '') {
  view.findAction('library-name').value = name;
  view.findAction('library-tags').value = tags;
  view.findAction('library-save').events.click();
  return savedItems(view).find(item => item.name === name);
}
function typeFilter(view, token, value) {
  const input = view.findAction(token); input.value = value; input.events.input({ target: input });
}

test('native DOM attributes preserve library search focus, caret, composition and unsaved drafts', () => {
  const view = fixture(false, 'en', { nativeAttributes: true }); view.enable();
  const saved = saveNamed(view, 'Night duty', 'quiet');
  typeFilter(view, 'library-search', 'Night '); assert.equal(view.findAction('library-search').value, 'Night ');
  typeFilter(view, 'library-search', 'Night duty'); assert.ok(view.findAction('library-apply:' + saved.id));
  view.findAction('library-name').value = 'Unsaved new layout';
  view.findAction('library-edit-name:' + saved.id).value = 'Unsaved rename';
  const search = view.findAction('library-search'); search.value = 'quiet'; search.focus(); search.setSelectionRange(1, 3, 'backward');
  search.events.input({ target: search, isComposing: true });
  assert.equal(view.findAction('library-search'), search, 'composition must not replace the active input');
  search.events.compositionend({ target: search });
  const updated = view.findAction('library-search');
  assert.notEqual(updated, search); assert.equal(view.document.activeElement, updated); assert.equal(updated.value, 'quiet');
  assert.deepEqual([updated.selectionStart, updated.selectionEnd, updated.selectionDirection], [1, 3, 'backward']);
  assert.equal(view.findAction('library-name').value, 'Unsaved new layout');
  assert.equal(view.findAction('library-edit-name:' + saved.id).value, 'Unsaved rename');
  view.setLanguage('zh'); view.api.mount(view.parent);
  assert.equal(view.document.activeElement, view.findAction('library-search'));
  assert.equal(view.findAction('library-edit-name:' + saved.id).value, 'Unsaved rename');
});

test('saved layouts apply only after opt-in and support real tag edits, sorting, pinning and undo', () => {
  const view = fixture(); view.enable();
  const original = saveNamed(view, 'Zulu', 'original');
  view.api.applyPreset('health'); const health = saveNamed(view, 'Alpha', 'health');
  view.findAction('library-edit-name:' + health.id).value = 'Beta';
  view.findAction('library-edit-tags:' + health.id).value = 'new, new，生产';
  view.findAction('library-edit:' + health.id).events.click();
  assert.deepEqual(savedItems(view).find(item => item.id === health.id).tags, ['new', '生产']);
  assert.equal(savedItems(view).find(item => item.id === health.id).name, 'Beta');
  typeFilter(view, 'library-tag', '生产');
  assert.ok(view.findAction('library-apply:' + health.id)); assert.equal(view.findAction('library-apply:' + original.id), null);
  typeFilter(view, 'library-tag', '');
  view.findAction('library-favorite:' + original.id).events.click();
  const sort = view.findAction('library-sort'); sort.value = 'name'; sort.events.change({ target: sort });
  const panel = view.root.children[4].children.find(child => child.className === 'panel-layout-library');
  const list = panel.children.find(child => child.className === 'panel-layout-library-list');
  assert.equal(list.children[0].children[0].getAttribute('data-layout-action'), 'library-select:' + original.id, 'pinned layouts stay first in every sort');
  const oldHistory = view.storage.get(historyKey);
  view.findAction('library-apply:' + health.id).events.click();
  assert.equal(view.storage.get(historyKey), oldHistory, 'applying the current layout must not create a phantom action');
  view.findAction('library-apply:' + original.id).events.click(); assert.deepEqual(layoutOrder(view), ids);
  view.api.undo(); assert.equal(JSON.parse(view.storage.get(layoutKey)).preset, 'health');
  assert.equal(view.document.activeElement.disabled, false);
});

test('batch layout deletion confirms exact hidden selections and cancels when filters or selections change', () => {
  const view = fixture(); view.enable();
  const first = saveNamed(view, 'First', 'one'), second = saveNamed(view, 'Second', 'two');
  view.findAction('library-select-all').events.click();
  const originalBytes = view.storage.get(libraryKey);
  view.findAction('library-delete').events.click();
  assert.equal(view.storage.get(libraryKey), originalBytes);
  assert.match(view.root.children[7].textContent, /First/); assert.match(view.root.children[7].textContent, /Second/);
  typeFilter(view, 'library-search', 'First');
  assert.equal(view.findAction('library-delete').textContent, '删除所选方案');
  view.findAction('library-delete').events.click();
  assert.equal(view.storage.get(libraryKey), originalBytes, 'a filter change requires a new first confirmation');
  assert.match(view.root.children[7].textContent, /2 个方案/);
  const panel = view.root.children[4].children.find(child => child.className === 'panel-layout-library');
  let cancelled = false; panel.events.keydown({ key: 'Escape', preventDefault() { cancelled = true; } });
  assert.equal(cancelled, true); assert.equal(view.storage.get(libraryKey), originalBytes);
  assert.equal(view.document.activeElement, view.findAction('library-delete'));
  const check = view.findAction('library-select:' + first.id); check.checked = false; check.events.change();
  view.findAction('library-delete').events.click();
  assert.match(view.root.children[7].textContent, /1 个方案/); assert.match(view.root.children[7].textContent, /Second/);
  view.findAction('library-delete').events.click();
  assert.deepEqual(savedItems(view).map(item => item.id), [first.id]);
  assert.ok(!savedItems(view).some(item => item.id === second.id));
});

test('deleting the focused last layout restores a usable target without stealing external focus', () => {
  const focusedView = fixture(); focusedView.enable(); const focusedItem = saveNamed(focusedView, 'Focused');
  const focusedCheck = focusedView.findAction('library-select:' + focusedItem.id); focusedCheck.checked = true; focusedCheck.events.change();
  let remove = focusedView.findAction('library-delete'); remove.focus(); remove.events.click();
  remove = focusedView.findAction('library-delete'); remove.focus(); remove.events.click();
  assert.equal(focusedView.findAction('library-delete').disabled, true); assert.equal(focusedView.document.activeElement, focusedView.findAction('library-name'));

  const externalView = fixture(); externalView.enable(); const externalItem = saveNamed(externalView, 'External');
  const externalCheck = externalView.findAction('library-select:' + externalItem.id); externalCheck.checked = true; externalCheck.events.change();
  const externalFocus = externalView.document.createElement('button'); externalView.document.body.appendChild(externalFocus); externalFocus.focus();
  externalView.findAction('library-delete').events.click();
  assert.equal(externalView.document.activeElement, externalFocus);
  externalView.findAction('library-delete').events.click();
  assert.equal(externalView.document.activeElement, externalFocus);
});

test('library write failures roll back edits, pins and deletion and remain retryable', () => {
  const view = fixture(); view.enable(); const saved = saveNamed(view, 'Keep me', 'tag');
  const bytes = view.storage.get(libraryKey); view.setBlocked(true);
  view.findAction('library-favorite:' + saved.id).events.click();
  assert.equal(view.storage.get(libraryKey), bytes); assert.equal(view.findAction('library-favorite:' + saved.id).getAttribute('aria-pressed'), 'false');
  assert.match(view.root.children[7].textContent, /无法保存|未改动/);
  view.findAction('library-edit-name:' + saved.id).value = 'Should not save';
  view.findAction('library-edit:' + saved.id).events.click(); assert.equal(view.storage.get(libraryKey), bytes);
  view.findAction('library-select-all').events.click(); view.findAction('library-delete').events.click(); view.findAction('library-delete').events.click();
  assert.equal(view.storage.get(libraryKey), bytes); assert.ok(view.findAction('library-apply:' + saved.id));
  view.setBlocked(false); view.findAction('library-delete').events.click(); view.findAction('library-delete').events.click();
  assert.deepEqual(savedItems(view), []);
});

test('cross-tab layout library changes cancel stale writes and application without losing newer data', () => {
  const view = fixture(); view.enable(); const saved = saveNamed(view, 'First');
  const other = fixture(false, 'zh', { storage: view.storage }); other.enable(); saveNamed(other, 'Other tab');
  const fresh = view.storage.get(libraryKey), before = layoutOrder(view);
  view.findAction('library-favorite:' + saved.id).events.click(); assert.equal(view.storage.get(libraryKey), fresh);
  assert.match(view.root.children[7].textContent, /存档已变化|刷新/);
  view.findAction('library-apply:' + saved.id).events.click(); assert.deepEqual(layoutOrder(view), before);
  view.findAction('library-name').value = 'Stale write'; view.findAction('library-save').events.click(); assert.equal(view.storage.get(libraryKey), fresh);
});

test('malformed, duplicate and UTF-8 oversized layout libraries preserve exact original bytes on attempted save', () => {
  const item = { id: 'valid', name: 'Valid', tags: [], favorite: false, updatedAt: 1, order: ids, preset: 'overview' };
  const multibyte = JSON.stringify({ version: 1, items: Array.from({ length: 16 }, (_, index) => ({ ...item, id: 'id-' + index, name: '方案' + index + '中'.repeat(25), tags: Array.from({ length: 8 }, (_, tagIndex) => String(tagIndex) + '中'.repeat(22)) })) });
  assert.ok(multibyte.length < 12288); assert.ok(Buffer.byteLength(multibyte, 'utf8') > 12288);
  for (const raw of ['{broken', JSON.stringify({ version: 9, items: [] }), JSON.stringify({ version: 1, items: [item, { ...item, name: 'Other' }] }), JSON.stringify({ version: 1, items: [{ ...item, token: 'unknown field' }] }), multibyte]) {
    const storage = new Map([[libraryKey, raw]]), view = fixture(false, 'zh', { storage }); view.enable();
    assert.equal(view.findAction('library-save').disabled, true);
    view.findAction('library-name').value = 'Do not overwrite'; view.findAction('library-save').events.click();
    assert.equal(storage.get(libraryKey), raw);
  }
});

test('history undo and redo survive fresh runtimes, keep bounded metadata and focus available controls', () => {
  const first = fixture(); first.enable(); first.api.move(ids[0], 2); const oneMove = layoutOrder(first); first.api.move(ids[1], 3); const twoMoves = layoutOrder(first);
  first.api.undo(); assert.deepEqual(layoutOrder(first), oneMove);
  const restored = fixture(false, 'en', { storage: first.storage, nativeAttributes: true }); restored.enable();
  assert.deepEqual(layoutOrder(restored), oneMove); assert.equal(restored.findAction('redo').disabled, false);
  restored.findAction('redo').events.click(); assert.deepEqual(layoutOrder(restored), twoMoves);
  assert.equal(restored.document.activeElement, restored.root.children[6]); assert.equal(restored.document.activeElement.disabled, false);
  restored.findAction('history:0').events.click(); assert.deepEqual(layoutOrder(restored), ids);
  assert.equal(restored.document.activeElement, restored.root.children[6]); restored.api.undo(); assert.deepEqual(layoutOrder(restored), twoMoves);
  for (let index = 0; index < 14; index++) restored.api.move(ids[0], index % 2 ? 1 : 7);
  const archive = JSON.parse(restored.storage.get(historyKey)); assert.equal(archive.items.length, 10); assert.deepEqual(archive.redo, []);
  const latest = fixture(false, 'en', { storage: restored.storage }); latest.enable();
  assert.equal(latest.root.children[6].textContent, 'Undo layout change (10)'); assert.equal(latest.api.undo(), true);
});

test('damaged or disconnected undo archives are retained and cannot overwrite the current layout', () => {
  const sourceView = fixture(); sourceView.enable(); sourceView.api.move(ids[0], 2); sourceView.api.move(ids[1], 3);
  const valid = JSON.parse(sourceView.storage.get(historyKey));
  const brokenChain = structuredClone(valid); brokenChain.items[1].order = ids; brokenChain.items[1].preset = 'overview';
  const invalidTime = structuredClone(valid); invalidTime.items[0].at = -1;
  const endpointMismatch = structuredClone(valid); endpointMismatch.items.at(-1).afterOrder = ids; endpointMismatch.items.at(-1).afterPreset = 'overview';
  for (const raw of ['{bad', JSON.stringify(brokenChain), JSON.stringify(invalidTime), JSON.stringify(endpointMismatch)]) {
    const storage = new Map([[historyKey, raw], [layoutKey, sourceView.storage.get(layoutKey)]]);
    const view = fixture(false, 'zh', { storage }); view.enable(); const before = layoutOrder(view);
    assert.equal(view.api.undo(), false); assert.equal(view.api.redo(), false); assert.deepEqual(layoutOrder(view), before);
    view.api.move(ids[7], 0); assert.equal(storage.get(historyKey), raw);
  }
});

test('account changes invalidate retained library controls and isolate layouts and restored history', () => {
  const view = fixture(); view.enable(); view.api.move(ids[0], 4); const saved = saveNamed(view, 'Account one');
  const oldApply = view.findAction('library-apply:' + saved.id), oldDelete = view.findAction('library-delete'), before = [...view.storage];
  view.setUser('account-two'); oldApply.events.click(); oldDelete.events.click(); assert.deepEqual([...view.storage], before);
  view.api.mount(view.parent); view.enable(); assert.deepEqual(layoutOrder(view), ids); assert.equal(view.root.children[6].disabled, true); assert.equal(view.findAction('library-search').value, '');
  view.api.move(ids[1], 4); assert.ok(view.storage.has('subhub_panel_layout_v1:account-two'));
  view.setUser('default'); view.api.mount(view.parent); view.enable(); assert.deepEqual(layoutOrder(view), [ids[1], ids[2], ids[3], ids[4], ids[0], ...ids.slice(5)]);
  assert.equal(view.root.children[6].disabled, false); assert.ok(view.findAction('library-apply:' + saved.id));
});

test('legacy fixed-ID layout storage remains readable and is never modified during account migration', () => {
  const legacy = JSON.stringify({ version: 1, order: [...ids.slice(1), ids[0]] });
  const view = fixture(false, 'zh', { storage: new Map([['subhub_panel_layout_v1', legacy]]) });
  assert.deepEqual(layoutOrder(view), [...ids.slice(1), ids[0]]); assert.equal(view.storage.size, 1);
  view.enable(); view.api.move(ids[0], 2);
  assert.equal(view.storage.get('subhub_panel_layout_v1'), legacy); assert.equal(JSON.parse(view.storage.get(layoutKey)).preset, 'custom');
});
