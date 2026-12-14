import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-layout.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../static/panel-layout.css', import.meta.url), 'utf8');
const ids = ['panelRegionsMount', 'panelWeeklyReportMount', 'panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'];
function fixture(blocked = false, lang = 'zh') {
  let language = lang;
  class Element {
    constructor(tag) { this.tag = tag; this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.events = {}; this.attributes = {}; }
    appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    insertBefore(child, before) { child.remove(); child.parentNode = this; this.children.splice(this.children.indexOf(before), 0, child); }
    remove() { if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
    replaceChildren() { this.children = []; }
    addEventListener(name, fn) { this.events[name] = fn; }
    setAttribute(name, value) { this.attributes[name] = value; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    querySelector(selector) { return this.children.flatMap(child => [child, ...child.children.flatMap(descendant => [descendant, ...descendant.children])]).find(child => selector === '.panel-layout-list' ? child.className === 'panel-layout-list' : selector === '.panel-layout-presets' ? child.className === 'panel-layout-presets' : false) || null; }
    querySelectorAll(selector) { return selector === 'button' ? this.children.filter(child => child.tag === 'button') : []; }
    focus() { if (!this.disabled) document.activeElement = this; }
  }
  const nodes = new Map(), storage = new Map(); let authorized = true, epoch = 1;
  const dashboard = new Element('main'); dashboard.id = 'page-dashboard'; nodes.set(dashboard.id, dashboard);
  for (const id of ['fixed-before', ...ids.slice(0, 2), 'fixed-between', ...ids.slice(2), 'fixed-after']) { const node = new Element('div'); node.id = id; nodes.set(id, node); dashboard.appendChild(node); }
  const document = { createElement: tag => new Element(tag), createComment: () => new Element('comment'), getElementById: id => nodes.get(id) };
  const localStorage = { getItem: key => storage.get(key), setItem(key, value) { if (blocked) throw new Error('blocked'); storage.set(key, value); } };
  const context = { document, localStorage, SubHubI18n: { getLang: () => language } }; runInNewContext(source, context); const api = context.SubHubPanelLayout;
  api.bind({ authorized: () => authorized, epoch: () => epoch }); const parent = new Element('div'), root = api.mount(parent);
  const enable = () => { const checkbox = root.children[2].children[0]; checkbox.checked = true; checkbox.events.change(); };
  return { api, root, parent, dashboard, storage, document, enable, setEpoch: value => { epoch = value; }, setAuth: value => { authorized = value; }, setLanguage: value => { language = value; } };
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
