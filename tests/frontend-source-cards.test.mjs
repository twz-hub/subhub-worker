import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/source-cards.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/source-cards.css', import.meta.url), 'utf8');

test('clipboard fallbacks do not steal focus after the user moves elsewhere', () => {
  assert.match(source, /function restoreClipboardFocus\(trigger, target, shouldRestore\)/);
  const guardedFallbacks = [
    'preferenceSyncOutput', 'output', 'shareBundleOutput', 'codeView',
    'trendPresetShareOutput', 'snapshotCode', 'shareCode',
  ];
  for (const target of guardedFallbacks) {
    assert.match(source, new RegExp(`restoreClipboardFocus\\([^,]+, ${target.replace(/[.*+?^${}()|[\\]\\]/g, '\\\\$&')}, restoreFocus\\)`), target);
  }
});

test('coarse-pointer source card actions and disclosures keep full touch targets', () => {
  assert.match(stylesheet, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.source-card-trend-statistics summary[\s\S]*?\.source-card-pick,\s*\.source-card-group-select,\s*\.source-card-move\s*\{\s*min-height:\s*44px;/);
  const coarse = stylesheet.slice(stylesheet.indexOf('@media (pointer: coarse)'));
  for (const selector of ['.source-card-overview summary', '.source-card-trend-report details > summary',
    '.source-card-report-sharing > summary', '.source-card-preference-sync > summary', '.source-card-share-registry > summary',
    '.source-card-comparison-history > summary', '.source-card-anomaly-template-versions > summary',
    '.source-card-share-registry-history > summary', '.source-card-filter-preset-share-bundle > summary',
    '.source-card-share-filter-bundle > summary', '.source-card-share-activity-comparison > summary',
    '.source-card-share-filter-breakdown > summary', '.source-card-coverage-comparison > summary']) {
    const rule = coarse.split('}').find(block => block.slice(0, block.indexOf('{')).split(',').some(value => value.trim() === selector));
    assert.ok(rule?.includes('min-height: 44px;'), selector);
  }
});

class Element {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.attributes = {}; this.dataset = {}; this.style = {}; this.events = {}; this.validity = { badInput: false }; this.hidden = false; this.text = ''; this.classNames = new Set(); this.classList = { add: value => this.classNames.add(value), remove: value => this.classNames.delete(value), contains: value => this.classNames.has(value), toggle: (value, force) => force === undefined ? (this.classNames.has(value) ? this.classNames.delete(value) : this.classNames.add(value)) : (force ? this.classNames.add(value) : this.classNames.delete(value)) }; }
  set className(value) { this.classNames = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classNames].join(' '); }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
  append(...nodes) { nodes.forEach(node => { if (node) { node.parentNode = this; this.children.push(node); } }); }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, target) { node.parentNode = this; this.children.splice(this.children.indexOf(target), 0, node); return node; }
  prepend(...nodes) { nodes.reverse().forEach(node => { if (node) { node.parentNode = this; this.children.unshift(node); } }); }
  replaceChildren(...nodes) { this.children = []; this.text = ''; this.append(...nodes); }
  remove() { this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'class') this.className = String(value);
  }
  getAttribute(name) { return this.attributes[name]; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, fn) { this.events[name] = fn; }
  focus() { this.ownerDocument.activeElement = this; }
  contains(node) { return node === this || this.children.some(child => child.contains?.(node)); }
  get isConnected() { return this.ownerDocument.body.contains(this); }
  get offsetWidth() { return 184; }
  get offsetHeight() { return 140; }
  getBoundingClientRect() { return { right: 290, bottom: 75 }; }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()));
    if (selector.startsWith('.')) return this.classNames.has(selector.slice(1));
    const attribute = selector.match(/^\[([\w-]+)(?:="([^"]+)")?\]$/);
    if (!attribute) return selector === this.tagName.toLowerCase();
    const [, name, expected] = attribute;
    const value = name.startsWith('data-')
      ? this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())]
      : this.getAttribute(name);
    return value !== undefined && (expected === undefined || value === expected);
  }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
  querySelectorAll(selector) { const out = []; const visit = node => { for (const child of node.children) { if (child.matches(selector) || selector.split(',').some(part => child.matches(part.trim()))) out.push(child); visit(child); } }; visit(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  click() { if (!this.disabled) this.dispatch('click'); }
  dispatch(name, event = {}) {
    event.target ||= this;
    event.preventDefault ||= () => { event.defaultPrevented = true; };
    event.stopPropagation ||= () => { event.cancelBubble = true; };
    this.events[name]?.(event);
    if (!event.cancelBubble) this.parentNode?.dispatch(name, event);
  }
}
function fixture(timers = {}) {
  const body = new Element('body'); const document = { body, activeElement: null, createElement: tag => { const node = new Element(tag); node.ownerDocument = document; return node; }, addEventListener() {} };
  document.createElementNS = (namespace, tag) => { const element = document.createElement(tag); element.namespaceURI = namespace; return element; };
  const context = { document, setTimeout, clearTimeout, Date, console, innerWidth: 320, innerHeight: 480, ...timers };
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(source, context);
  return { api: context.SubHubSourceCards, document, body };
}
function sourceRows(view, ids = ['a', 'b', 'c']) {
  const box = view.document.createElement('section');
  for (const id of ids) box.appendChild(card(view.document, id));
  view.body.appendChild(box);
  return box;
}
function card(document, id, traffic = true) {
  const root = document.createElement('div'); root.className = 'sub-source'; root.dataset.id = id;
  const info = document.createElement('div'); info.className = 'sub-source-info'; const actions = document.createElement('div'); actions.className = 'sub-source-actions';
  for (const attr of ['data-editsub', 'data-sync', 'data-delsub']) { const button = document.createElement('button'); button.dataset[attr.slice(5)] = id; button.setAttribute(attr, id); actions.appendChild(button); }
  if (traffic) {
    const meter = document.createElement('div'); meter.className = 'traffic-wrap';
    const track = document.createElement('div'); track.className = 'traffic-bar';
    const label = document.createElement('span'); label.className = 'traffic-text';
    meter.append(track, label); info.appendChild(meter);
  }
  root.append(info, actions); return root;
}
test('source card rejects impossible wall dates but retains valid leap days with offsets', () => {
  const { api } = fixture();
  const clock = Date.parse('2026-03-03T00:00:00Z');
  const invalid = api.healthInfo({ last_sync: '2026-02-30 12:00:00', traffic_updated: '2026-02-30T12:00:00Z' }, clock);
  assert.equal(invalid.age, null);
  assert.equal(invalid.trafficAt, null);
  assert.equal(invalid.state, 'unknown');
  const leap = '2024-02-29T00:30:00+14:00';
  assert.equal(api.healthInfo({ last_sync: leap }, clock).age, clock - Date.parse(leap));
});

test('health and traffic projection handles missing, stale, expired and over-quota evidence', () => {
  const { api } = fixture(); const now = Date.parse('2026-12-14T00:00:00Z');
  const healthy = api.healthInfo({ last_sync: new Date(now - 3600000).toISOString(), traffic_updated: new Date(now - 3600000).toISOString(), traffic: { total: 100, upload: 10, download: 20, expire: Math.floor((now + 3 * 86400000) / 1000) } }, now);
  assert.equal(healthy.state, 'healthy'); assert.equal(healthy.traffic.percent, 30); assert.equal(healthy.expiryDays, 3);
  assert.equal(api.healthInfo({ traffic: { total: 1, upload: 2, download: 0 } }, now).state, 'attention');
  assert.equal(api.healthInfo({ traffic: { total: 10, upload: 1, download: 1, expire: Math.floor((now - 1) / 1000) } }, now).state, 'expired');
  assert.equal(api.healthInfo({ last_sync: '2026-12-06 08:00:00', traffic_updated: now }, now).state, 'stale');
  assert.equal(api.healthInfo({ last_sync: '2026-12-14 08:00:00' }, now).age, 0);
  assert.equal(api.healthInfo({ last_sync: now, traffic: { total: 100, upload: 0, download: 90 } }, now).label, '流量告急');
  assert.equal(api.trafficInfo({ traffic: { total: 20, upload: -1, download: 8 } }).known, false);
  assert.equal(api.trafficInfo({}).known, false);
});
test('update adds one health badge, expiry detail and menu without duplicating existing traffic', () => {
  const view = fixture(); const box = view.document.createElement('section'); const row = card(view.document, 's1'); box.appendChild(row);
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's1', last_sync: new Date().toISOString(), traffic_updated: new Date().toISOString(), traffic: { total: 100, upload: 10, download: 20 } }], { now: Date.now() });
  assert.equal(row.querySelectorAll('[data-source-card-health]').length, 1); assert.equal(row.querySelectorAll('.traffic-wrap').length, 1); assert.equal(row.querySelectorAll('[data-source-card-menu-trigger]').length, 1); assert.equal(row.getAttribute('role'), 'group');
  assert.equal(row.querySelector('.traffic-bar').getAttribute('aria-valuenow'), '30');
  const trigger = row.querySelector('[data-source-card-menu-trigger]');
  trigger.dispatch('keydown', { key: 'ContextMenu', preventDefault() {} });
  assert.equal(view.body.querySelectorAll('[role="menu"]').length, 1);
  assert.match(view.body.textContent, /编辑来源/);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  const menu = view.body.querySelector('[role="menu"]');
  menu.dispatch('keydown', { key: 'End' });
  assert.equal(view.document.activeElement.textContent, '删除来源');
  menu.dispatch('keydown', { key: 'Escape' });
  assert.equal(view.document.activeElement, trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});
test('context menu reuses existing controls and disables unavailable sync', () => {
  const view = fixture(); const box = view.document.createElement('section'); const row = card(view.document, 's2', false); const sync = row.querySelector('[data-sync]'); sync.disabled = true; box.appendChild(row); let clicked = 0; row.querySelector('[data-editsub]').addEventListener('click', () => { clicked++; });
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's2', traffic: {} }]);
  row.dispatch('contextmenu', { clientX: 312, clientY: 470, preventDefault() {} });
  const menu = view.body.querySelector('[role="menu"]');
  assert.equal(menu.style.left, '128px');
  assert.equal(menu.style.top, '332px');
  const items = menu.querySelectorAll('[role="menuitem"]');
  assert.equal(items.length, 3); assert.equal(items[1].disabled, true);
  items[0].dispatch('click', { preventDefault() {} }); assert.equal(clicked, 1);
});
test('clear removes generated controls and menu state', () => {
  const view = fixture(); const box = view.document.createElement('section'); const row = card(view.document, 's3'); box.appendChild(row);
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's3', traffic: { total: 20, upload: 1, download: 2 } }]);
  row.dispatch('keydown', { key: 'F10', shiftKey: true, preventDefault() {} });
  assert.equal(view.body.querySelector('[role="menu"]').hidden, false);
  view.api.clear();
  assert.equal(view.body.querySelector('[role="menu"]').hidden, true);
  assert.equal(row.querySelectorAll('[data-source-card-health]').length, 0);
  assert.equal(row.querySelectorAll('[data-source-card-menu-trigger]').length, 0);
  assert.equal(row.querySelectorAll('.traffic-wrap').length, 1);
});
test('stationary long press opens the menu, scrolling and clearing the card cancel it', () => {
  let scheduled = null;
  const view = fixture({
    setTimeout(callback, delay) { assert.equal(delay, 560); scheduled = callback; return 1; },
    clearTimeout() { scheduled = null; },
  });
  const box = view.document.createElement('section');
  const row = card(view.document, 's4');
  box.appendChild(row);
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's4' }]);
  const hold = () => row.dispatch('pointerdown', { pointerType: 'touch', clientX: 90, clientY: 160 });
  hold();
  assert.equal(typeof scheduled, 'function');
  row.dispatch('pointermove', { clientX: 90, clientY: 200 });
  assert.equal(scheduled, null);
  hold();
  scheduled();
  const trigger = row.querySelector('[data-source-card-menu-trigger]');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  hold();
  view.api.clear();
  assert.equal(scheduled, null);
});
test('formatBytes never reveals source identity and uses bounded units', () => { const { api } = fixture(); assert.equal(api.formatBytes(0), '0 B'); assert.equal(api.formatBytes(1024), '1.00 KiB'); assert.equal(api.formatBytes(-1), '未知'); });

test('source cards expose a persistent layout toolbar and grouped view without duplicating cards', () => {
  const storage = new Map();
  const view = fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view);
  const sources = [{ id: 'a', group: '工作' }, { id: 'b', group: '娱乐' }, { id: 'c', group: '工作' }];
  view.api.update(box, sources);
  const toolbar = box.parentNode.querySelector('[data-source-card-layout]');
  assert.equal(box.parentNode.children[0], toolbar);
  const select = toolbar.querySelector('[data-source-card-group-mode]');
  assert.equal(select.value, 'flat');
  select.value = 'grouped';
  select.dispatch('change', { target: select });
  assert.equal(box.querySelectorAll('.source-card-group').length, 2);
  assert.equal(box.querySelectorAll('.sub-source').length, 3);
  assert.deepEqual(box.querySelectorAll('.source-card-group')[0].querySelectorAll('.sub-source').map(row => row.dataset.id), ['a', 'c']);
  view.api.update(box, sources);
  assert.equal(box.querySelectorAll('.source-card-group').length, 2);
  assert.equal(box.querySelectorAll('.sub-source').length, 3);
  assert.equal(JSON.parse(storage.get('subhub.source-card-layout.v2.default')).grouped, true);
});

test('custom groups can be created, renamed, assigned and removed with persisted collapse state', () => {
  const storage = new Map();
  const make = () => fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const first = make();
  const sources = [{ id: 'a', group: '工作' }, { id: 'b', group: '娱乐' }];
  const box = sourceRows(first, ['a', 'b']);
  first.api.update(box, sources, { user: 'alice' });
  const toolbar = box.parentNode.querySelector('[data-source-card-layout]');
  const newGroup = toolbar.querySelector('[data-source-card-new-group]');
  const cardGroup = box.querySelector('[data-id="a"]').querySelector('[data-source-card-group-select]');
  assert.equal(cardGroup.children.length, 1);
  assert.equal(cardGroup.disabled, true);
  newGroup.value = '稍后处理';
  toolbar.querySelector('[data-source-card-create-group]').click();
  let saved = JSON.parse(storage.get('subhub.source-card-layout.v2.11ht1wn'));
  assert.deepEqual(saved.groups, ['稍后处理']);
  assert.equal(toolbar.querySelectorAll('[data-source-card-rename]').length, 1);
  assert.equal(cardGroup.disabled, false);
  assert.equal(cardGroup.children.length, 2);
  cardGroup.value = '稍后处理';
  cardGroup.dispatch('change', { target: cardGroup });
  saved = JSON.parse(storage.get('subhub.source-card-layout.v2.11ht1wn'));
  assert.equal(saved.assignments.a, '稍后处理');

  const display = toolbar.querySelector('[data-source-card-group-mode]');
  display.value = 'grouped';
  display.dispatch('change', { target: display });
  const custom = box.querySelector('[data-group="稍后处理"]');
  assert.equal(custom.querySelectorAll('.sub-source')[0].dataset.id, 'a');
  const collapse = custom.querySelector('[data-source-card-collapse]');
  collapse.click();
  assert.equal(custom.querySelector('.source-card-group-content').hidden, true);
  saved = JSON.parse(storage.get('subhub.source-card-layout.v2.11ht1wn'));
  assert.ok(saved.collapsed.includes('custom:稍后处理'));

  const renameInput = toolbar.querySelector('[data-source-card-rename-value]');
  renameInput.value = '固定';
  toolbar.querySelector('[data-source-card-rename]').click();
  saved = JSON.parse(storage.get('subhub.source-card-layout.v2.11ht1wn'));
  assert.deepEqual(saved.groups, ['固定']);
  assert.equal(saved.assignments.a, '固定');
  assert.ok(saved.collapsed.includes('custom:固定'));

  const restored = make();
  const restoredBox = sourceRows(restored, ['a', 'b']);
  restored.api.update(restoredBox, sources, { user: 'alice' });
  const restoredGroup = restoredBox.querySelector('[data-group="固定"]');
  const restoredToggle = restoredGroup.querySelector('[data-source-card-collapse]');
  assert.equal(restoredToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(restoredGroup.querySelector('.source-card-group-content').hidden, true);
  assert.equal(restoredGroup.querySelector('[data-source-card-group-select]').value, '固定');
  restoredToggle.click();
  assert.equal(restoredGroup.querySelector('.source-card-group-content').hidden, false);

  toolbar.querySelector('[data-source-card-delete-group]').click();
  saved = JSON.parse(storage.get('subhub.source-card-layout.v2.11ht1wn'));
  assert.deepEqual(saved.groups, []);
  assert.deepEqual(saved.assignments, {});
  assert.equal(cardGroup.disabled, true);
  assert.equal(cardGroup.children.length, 1);
  assert.equal(first.document.activeElement, newGroup);

  const second = make();
  const secondBox = sourceRows(second, ['a', 'b']);
  second.api.update(secondBox, sources, { user: 'alice' });
  assert.equal(secondBox.parentNode.querySelector('[data-source-card-group-mode]').value, 'grouped');
  const other = make();
  const otherBox = sourceRows(other, ['a', 'b']);
  other.api.update(otherBox, sources, { user: 'bob' });
  assert.equal(otherBox.parentNode.querySelector('[data-source-card-layout-status]').textContent, '可拖拽或使用上移、下移排序。');
  otherBox.parentNode.querySelector('[data-source-card-reset]').click();
  assert.equal(storage.has('subhub.source-card-layout.v2.11e8lhw'), true);
  assert.equal([...storage.keys()].filter(key => key.startsWith('subhub.source-card-layout.')).length, 2);
});

test('group storage sanitizes malformed values and ignores failed writes', () => {
  const storage = new Map([['subhub.source-card-layout.v2.default', '{not-json']]);
  const view = fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem() { throw new Error('quota'); } } });
  const box = sourceRows(view, ['bad']);
  view.api.update(box, [{ id: 'bad', group: '自动' }]);
  const toolbar = box.parentNode.querySelector('[data-source-card-layout]');
  const input = toolbar.querySelector('[data-source-card-new-group]');
  input.value = '\u0000';
  toolbar.querySelector('[data-source-card-create-group]').click();
  assert.match(toolbar.querySelector('[data-source-card-layout-status]').textContent, /不能为空/);
  input.value = '本次';
  toolbar.querySelector('[data-source-card-create-group]').click();
  assert.match(toolbar.querySelector('[data-source-card-layout-status]').textContent, /本地保存失败/);
  assert.equal(toolbar.querySelector('[data-source-card-rename-value]').value, '本次');
  assert.equal(box.querySelectorAll('[data-source-card-group-select]').length, 1);
});

test('switching or clearing an account discards an unsaved group draft and isolates group management', () => {
  const storage = new Map();
  const aliceKey = 'subhub.source-card-layout.v2.11ht1wn';
  const bobKey = 'subhub.source-card-layout.v2.11e8lhw';
  const view = fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view, ['a']);
  const sources = [{ id: 'a', group: '工作' }];
  view.api.update(box, sources, { user: 'alice' });
  const toolbar = box.parentNode.querySelector('[data-source-card-layout]');
  const draft = toolbar.querySelector('[data-source-card-new-group]');
  const create = toolbar.querySelector('[data-source-card-create-group]');
  draft.value = '私人分组';
  create.click();
  assert.deepEqual(JSON.parse(storage.get(aliceKey)).groups, ['私人分组']);
  draft.value = '未提交内容';
  view.api.update(box, sources, { user: 'bob' });
  assert.equal(draft.value, '');
  assert.equal(storage.has(bobKey), false);
  assert.equal(toolbar.querySelector('[data-source-card-rename-value]'), null);
  draft.value = 'Bob 分组';
  create.click();
  assert.deepEqual(JSON.parse(storage.get(bobKey)).groups, ['Bob 分组']);
  draft.value = '未提交 Bob 草稿';
  view.api.clear();
  assert.equal(draft.value, '');
  assert.equal(toolbar.querySelector('[data-source-card-rename-value]'), null);
  assert.equal(toolbar.querySelector('[data-source-card-layout-status]').textContent, '');
  view.api.update(box, sources, { user: 'alice' });
  assert.equal(toolbar.querySelector('[data-source-card-rename-value]').value, '私人分组');
  assert.deepEqual(JSON.parse(storage.get(aliceKey)).groups, ['私人分组']);
});

test('grouped moves preserve interleaved slots and reject cross-group drops with live feedback', () => {
  const storage = new Map();
  const view = fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const sources = [
    { id: 'first', group: '工作' }, { id: 'solo', group: '休闲' },
    { id: 'middle', group: '工作' }, { id: 'last', group: '工作' },
  ];
  const box = sourceRows(view, sources.map(source => source.id));
  view.api.update(box, sources);
  const select = view.body.querySelector('[data-source-card-group-mode]');
  const status = view.body.querySelector('[data-source-card-layout-status]');
  assert.equal(status.getAttribute('role'), 'status');
  select.value = 'grouped';
  select.dispatch('change');
  const visible = () => box.querySelectorAll('.sub-source').map(row => row.dataset.id);
  const persisted = () => JSON.parse(storage.get('subhub.source-card-layout.v2.default')).order;
  const first = box.querySelector('[data-id="first"]');
  const solo = box.querySelector('[data-id="solo"]');
  const last = box.querySelector('[data-id="last"]');
  assert.equal(solo.querySelector('[data-source-card-move="up"]').disabled, true);
  assert.equal(solo.querySelector('[data-source-card-move="down"]').disabled, true);
  assert.equal(last.querySelector('[data-source-card-move="down"]').disabled, true);
  const down = first.querySelector('[data-source-card-move="down"]');
  down.click();
  assert.deepEqual(visible(), ['middle', 'first', 'last', 'solo']);
  assert.deepEqual(persisted(), ['middle', 'solo', 'first', 'last']);
  assert.equal(view.document.activeElement, down);
  assert.match(status.textContent, /组内第 2 位，共 3 项/);
  const dataTransfer = {};
  last.dispatch('dragstart', { dataTransfer });
  solo.dispatch('dragover', { dataTransfer });
  assert.equal(dataTransfer.dropEffect, 'none');
  assert.match(status.textContent, /仅限组内排序/);
  solo.dispatch('drop', { dataTransfer });
  assert.deepEqual(persisted(), ['middle', 'solo', 'first', 'last']);
  assert.deepEqual(visible(), ['middle', 'first', 'last', 'solo']);
  last.dispatch('dragstart', { dataTransfer });
  first.dispatch('dragover', { dataTransfer });
  assert.equal(dataTransfer.dropEffect, 'move');
  first.dispatch('drop', { dataTransfer });
  assert.deepEqual(visible(), ['middle', 'last', 'first', 'solo']);
  assert.equal(down.disabled, true);
  assert.match(status.textContent, /组内第 2 位/);
  assert.deepEqual(persisted(), ['middle', 'solo', 'last', 'first']);
  select.value = 'flat';
  select.dispatch('change');
  assert.deepEqual(visible(), persisted());
  assert.equal(solo.querySelector('[data-source-card-move="up"]').disabled, false);
  last.dispatch('dragstart', { dataTransfer });
  solo.dispatch('dragover', { dataTransfer });
  last.dispatch('dragend');
  assert.match(status.textContent, /顺序未变/);
  assert.equal(solo.dataset.sourceCardDropTarget, undefined);
  assert.deepEqual(visible(), persisted());
});

test('keyboard move buttons reorder cards, persist order and reset to source order', () => {
  const storage = new Map();
  const view = fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view);
  const sources = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  view.api.update(box, sources);
  const middle = box.querySelector('[data-id="b"]');
  const up = middle.querySelector('[data-source-card-move="up"]');
  const order = () => box.querySelectorAll('.sub-source').map(row => row.dataset.id);
  assert.equal(up.tagName, 'BUTTON');
  assert.equal(up.type, 'button');
  up.focus();
  for (const key of ['Tab', 'ArrowDown', 'Enter']) {
    const keydown = { key };
    up.dispatch('keydown', keydown);
    assert.ok(!keydown.defaultPrevented);
    assert.deepEqual(order(), ['a', 'b', 'c']);
    assert.equal(storage.size, 0);
  }
  up.click();
  assert.deepEqual(order(), ['b', 'a', 'c']);
  assert.equal(up.disabled, true);
  assert.equal(JSON.parse(storage.get('subhub.source-card-layout.v2.default')).order[0], 'b');
  const down = middle.querySelector('[data-source-card-move="down"]');
  down.focus();
  for (const type of ['keydown', 'keyup']) {
    const event = { key: ' ' };
    down.dispatch(type, event);
    assert.ok(!event.defaultPrevented);
    assert.deepEqual(order(), ['b', 'a', 'c']);
  }
  down.click();
  assert.deepEqual(order(), ['a', 'b', 'c']);
  down.click();
  assert.deepEqual(order(), ['a', 'c', 'b']);
  assert.equal(down.disabled, true);
  const reset = box.parentNode.querySelector('[data-source-card-reset]');
  reset.click();
  assert.deepEqual(box.querySelectorAll('.sub-source').map(row => row.dataset.id), ['a', 'b', 'c']);
  assert.deepEqual(JSON.parse(storage.get('subhub.source-card-layout.v2.default')).order, ['a', 'b', 'c']);
});

test('drag and drop moves a card before its target and survives a fresh fixture', () => {
  const storage = new Map();
  const make = () => fixture({ localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const first = make(); const box = sourceRows(first); const sources = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]; first.api.update(box, sources);
  const a = box.querySelector('[data-id="a"]'); const c = box.querySelector('[data-id="c"]');
  a.dispatch('dragstart', { dataTransfer: { setData() {}, effectAllowed: '' } });
  c.dispatch('dragover', { dataTransfer: { dropEffect: '' }, preventDefault() {} });
  c.dispatch('drop', { preventDefault() {} });
  assert.deepEqual(box.querySelectorAll('.sub-source').map(row => row.dataset.id), ['b', 'a', 'c']);
  const second = make(); const box2 = sourceRows(second); second.api.update(box2, sources);
  assert.deepEqual(box2.querySelectorAll('.sub-source').map(row => row.dataset.id), ['b', 'a', 'c']);
});

function groupFixture(layout, storage = new Map()) {
  const key = 'subhub.source-card-layout.v2.11ht1wn';
  if (layout) storage.set(key, JSON.stringify(layout));
  const view = fixture({ localStorage: { getItem: name => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value) } });
  const box = sourceRows(view);
  const sources = [{ id: 'a', name: '晨间' }, { id: 'b', name: '娱乐' }, { id: 'c', name: '晚间' }];
  view.api.update(box, sources, { user: 'alice' });
  const toolbar = view.body.querySelector('[data-source-card-layout]');
  const pick = id => {
    const input = box.querySelector(`[data-source-card-pick="${id}"]`);
    input.checked = !input.checked;
    input.dispatch('change');
  };
  return { view, box, sources, toolbar, storage, pick, saved: () => JSON.parse(storage.get(key)) };
}

test('moving selected cards spans groups without disturbing sort positions or duplicating references', () => {
  const { box, toolbar, view, pick, saved } = groupFixture({
    grouped: true, groups: ['固定', '稍后'], assignments: { a: '固定' },
    order: ['c', 'b', 'a'], references: { 稍后: ['c', 'b'] },
  });
  const batch = toolbar.querySelector('[data-source-card-batch]');
  const apply = batch.querySelector('[data-source-card-batch-apply]');
  const target = batch.querySelector('[data-source-card-batch-target]');
  assert.equal(apply.disabled, true);
  assert.match(box.querySelector('[data-source-card-pick="a"]').getAttribute('aria-label'), /晨间/);
  pick('a'); pick('c');
  assert.equal(batch.querySelector('[role="status"]').textContent, '已选 2 / 3');
  target.value = '稍后'; target.dispatch('change'); apply.click();
  assert.deepEqual(saved().assignments, { a: '稍后', c: '稍后' });
  assert.deepEqual(saved().order, ['c', 'b', 'a']);
  assert.deepEqual(saved().references, { 稍后: ['b'] });
  assert.deepEqual(box.querySelector('[data-group="稍后"]').querySelectorAll('.sub-source').map(row => row.dataset.id), ['c', 'a']);
  assert.equal(view.document.activeElement, target);
  assert.equal(apply.disabled, true);
  assert.match(toolbar.querySelector('[data-source-card-layout-status]').textContent, /2 张卡片/);
  box.querySelector('[data-group="稍后"]').querySelector('[data-source-card-collapse]').click();
  batch.querySelector('[data-source-card-batch-all]').click();
  assert.ok(box.querySelectorAll('[data-source-card-pick]').every(input => input.checked));
  target.value = ''; target.dispatch('change'); apply.click();
  assert.deepEqual(saved().assignments, {});
  assert.deepEqual(saved().references, { 稍后: ['b'] });
});

test('group copies keep independent references through reload, rename, removal and locating a collapsed original', () => {
  const first = groupFixture({ grouped: true, groups: ['晨报'], assignments: { a: '晨报', c: '晨报' }, collapsed: ['custom:晨报'] });
  first.toolbar.querySelector('[data-source-card-copy-group]').click();
  assert.deepEqual(first.saved().groups, ['晨报', '晨报 副本']);
  assert.deepEqual(first.saved().references, { '晨报 副本': ['a', 'c'] });
  assert.deepEqual(first.saved().assignments, { a: '晨报', c: '晨报' });
  assert.equal(first.view.document.activeElement.value, '晨报 副本');
  assert.equal(first.box.querySelectorAll('.sub-source').length, 3);
  assert.equal(first.box.querySelectorAll('[data-sync]').length, 3);
  const { box, toolbar, view, saved } = groupFixture(null, first.storage);
  const copy = box.querySelector('[data-group="晨报 副本"]');
  assert.equal(copy.querySelector('.source-card-group-content').hidden, false);
  const original = box.querySelector('[data-id="a"]');
  assert.equal(original.parentNode.hidden, true);
  copy.querySelector('[data-source-card-reference="a"]').querySelector('button').click();
  assert.equal(view.document.activeElement, original);
  assert.equal(original.parentNode.hidden, false);
  copy.querySelector('[data-source-card-reference="a"]').querySelectorAll('button')[1].click();
  assert.deepEqual(saved().references, { '晨报 副本': ['c'] });
  assert.equal(view.document.activeElement.dataset.sourceCardCollapse, 'custom:晨报 副本');
  toolbar.querySelectorAll('[data-source-card-rename-value]')[1].value = '晚报';
  toolbar.querySelectorAll('[data-source-card-rename]')[1].click();
  assert.deepEqual(saved().references, { 晚报: ['c'] });
  toolbar.querySelector('[data-source-card-delete-group="晨报"]').click();
  assert.deepEqual(saved().assignments, {});
  assert.deepEqual(saved().references, { 晚报: ['c'] });
  toolbar.querySelector('[data-source-card-delete-group="晚报"]').click();
  assert.deepEqual(saved().references, {});
  assert.equal(box.querySelectorAll('.sub-source').length, 3);
  assert.equal(toolbar.querySelector('[data-source-card-batch]').hidden, true);
});

test('copy names respect capacity and selection never leaks into another account or persistent state', () => {
  const groups = ['固定', '固定 副本', ...Array.from({ length: 17 }, (_, index) => `组${index}`)];
  const { view, box, toolbar, saved, sources } = groupFixture({ groups, references: { 固定: ['a', 'a', 'missing', 7], 未知: ['c'] } });
  toolbar.querySelector('[data-source-card-batch-all]').click();
  toolbar.querySelector('[data-source-card-copy-group="固定"]').click();
  assert.deepEqual(saved().references, { 固定: ['a'], '固定 副本2': ['a'] });
  assert.equal(saved().selected, undefined);
  toolbar.querySelector('[data-source-card-copy-group="固定"]').click();
  assert.equal(saved().groups.length, 20);
  assert.match(toolbar.querySelector('[data-source-card-layout-status]').textContent, /最多创建 20/);
  toolbar.querySelector('[data-source-card-batch-clear]').click();
  assert.equal(view.document.activeElement, toolbar.querySelector('[data-source-card-batch-all]'));
  toolbar.querySelector('[data-source-card-batch-all]').click();
  view.api.update(box, sources, { user: 'bob' });
  assert.equal(toolbar.querySelector('[data-source-card-batch]').hidden, true);
  assert.equal(box.querySelectorAll('[data-source-card-reference]').length, 0);
  assert.ok(box.querySelectorAll('[data-source-card-pick]').every(input => !input.checked));
  assert.doesNotMatch(toolbar.textContent, /固定/);
});

test('overview combines per-source health and quota evidence without borrowing remaining traffic from other sources', () => {
  const view = fixture();
  const box = sourceRows(view, ['a', 'b', 'c', 'd', 'e']);
  const now = Date.parse('2026-01-02T00:00:00Z');
  const sources = [
    { id: 'a', node_count: 5, last_sync: now, traffic: { total: 100, upload: 10, download: 20 } },
    { id: 'b', node_count: 0, traffic: { total: 20, upload: 20, download: 30 } },
    { id: 'c', node_count: 8, traffic: { expire: now / 1000 } },
    { id: 'd', last_sync: now - 8 * 86400000, traffic: { total: 200, upload: -1, download: 0 } },
    { id: 'e', node_count: '9', url: 'https://private.example/feed?token=secret', name: 'secret' },
  ].map(source => ({ ...source, group: '工作' }));
  view.api.update(box, sources, { now });
  const overview = view.body.querySelector('[data-source-card-overview]');
  assert.equal(overview.tagName, 'DETAILS');
  const toggle = overview.querySelector('summary');
  assert.equal(toggle.textContent, '分组统计概览 · 1 组');
  assert.equal(overview.querySelector('ul').getAttribute('aria-label'), '各组来源健康与流量配额');
  const stats = overview.querySelector('[data-source-card-stats="auto:工作"]');
  assert.match(stats.textContent, /5 个来源 · 节点 13（3\/5 个来源已知）/);
  assert.match(stats.textContent, /健康 1 · 需关注 1 · 已到期 1 · 同步过久 1 · 待评估 1/);
  assert.match(stats.textContent, /配额已知 2\/5 · 已用 80 B \/ 120 B · 剩余 70 B · 超额 1 个/);
  assert.doesNotMatch(overview.textContent, /secret|private\.example/);
  toggle.focus();
  overview.open = true;
  view.api.update(box, sources, { now: now + 3 * 86400000 });
  assert.equal(view.document.activeElement, toggle);
  assert.equal(overview.open, true);
  assert.match(overview.textContent, /健康 0 · 需关注 2/);
});

test('group overview distinguishes automatic and custom names, updates reference membership and clears account details', () => {
  const { view, box, toolbar, sources, pick } = groupFixture({
    grouped: true, groups: ['健康', '空'], assignments: { a: '健康' },
    references: { 健康: ['a', 'c', 'c', 'absent'] }, collapsed: ['custom:健康'],
  });
  const now = Date.parse('2026-01-02T00:00:00Z');
  sources[0].node_count = 7;
  sources[1].last_sync = now;
  sources[2].node_count = 3;
  view.api.update(box, sources, { now, user: 'alice' });
  const overview = toolbar.querySelector('[data-source-card-overview]');
  const stats = key => overview.querySelector(`[data-source-card-stats="${key}"]`);
  assert.equal(overview.querySelector('summary').textContent, '分组统计概览 · 4 组');
  assert.match(stats('custom:健康').textContent, /2 个来源（含 1 个引用） · 节点 10/);
  assert.match(stats('custom:空').textContent, /空分组/);
  assert.match(stats('auto:健康').textContent, /节点 未知.*健康 1 .*配额未知/);
  assert.equal(box.querySelector('[data-group-key="auto:健康"]').querySelector('.sub-source').dataset.id, 'b');
  assert.equal(box.querySelector('[data-group-key="custom:健康"]').querySelector('.source-card-group-content').hidden, true);
  pick('c');
  toolbar.querySelector('[data-source-card-batch-apply]').click();
  assert.match(stats('custom:健康').textContent, /2 个来源 · 节点 10/);
  assert.equal(stats('auto:待评估'), null);
  toolbar.querySelector('[data-source-card-copy-group="健康"]').click();
  assert.match(stats('custom:健康 副本').textContent, /2 个来源（含 2 个引用） · 节点 10/);
  box.querySelector('[data-source-card-reference="c"]').querySelectorAll('button')[1].click();
  assert.match(stats('custom:健康 副本').textContent, /1 个来源（含 1 个引用） · 节点 7/);
  toolbar.querySelector('[data-source-card-new-group]').value = '新建';
  toolbar.querySelector('[data-source-card-create-group]').click();
  assert.match(stats('custom:新建').textContent, /空分组/);
  overview.open = true;
  view.api.update(box, sources, { now, user: 'bob' });
  assert.equal(overview.open, false);
  const visibleGroupRows = [...overview.querySelectorAll('[data-source-card-stats]')];
  assert.deepEqual(visibleGroupRows.map(row => row.dataset.sourceCardStats), ['auto:待评估', 'auto:健康']);
  assert.doesNotMatch(visibleGroupRows.map(row => row.textContent).join(' '), /副本|新建|自定义/);
  view.api.clear();
  assert.equal(overview.querySelectorAll('[data-source-card-stats]').length, 0);
  assert.equal(overview.querySelector('summary').textContent, '');
});

test('group overview rejects unsafe aggregate totals and never rounds an unknown quota to zero', () => {
  const view = fixture();
  const box = sourceRows(view);
  view.api.update(box, [
    { id: 'a', group: '汇总', node_count: Number.MAX_SAFE_INTEGER, traffic: { total: Number.MAX_SAFE_INTEGER, upload: 0, download: 0 } },
    { id: 'b', group: '汇总', node_count: 1, traffic: { total: 10, upload: 0, download: 0 } },
    { id: 'c', group: '其他', node_count: -1, traffic: { total: 0, upload: 0, download: 0 } },
  ]);
  const overflow = view.body.querySelector('[data-source-card-stats="auto:汇总"]');
  assert.match(overflow.textContent, /节点 超出安全范围/);
  assert.match(overflow.textContent, /配额已知 2\/2 · 汇总超出安全范围/);
  const missing = view.body.querySelector('[data-source-card-stats="auto:其他"]');
  assert.match(missing.textContent, /节点 未知.*配额未知/);
  assert.doesNotMatch(missing.textContent, /0 B|NaN|Infinity/);
});

test('group health trend plots assessed health only and exposes time, coverage and axis semantics', () => {
  const view = fixture();
  const box = sourceRows(view);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [
    { id: 'a', group: '工作', last_sync: now },
    { id: 'b', group: '工作', traffic: { total: 100, upload: 99, download: 0 } },
    { id: 'c', group: '工作' },
  ];
  view.api.update(box, sources, { now });
  let trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.equal(trend.dataset.sourceCardTrendSamples, '1');
  assert.match(trend.textContent, /当前 50%（1\/2 已评估，待评估 1）/);
  assert.match(trend.textContent, /本页 1 次快照/);
  let svg = trend.querySelector('svg');
  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(svg.getAttribute('role'), 'img');
  assert.match(svg.getAttribute('aria-label'), /纵轴 0 至 100%.*刷新顺序.*时间间隔不等/);
  assert.match(svg.getAttribute('aria-label'), /12-15 00:00 UTC.*健康 50%（1\/2）.*待评估 1/);
  assert.equal(svg.querySelector('circle').getAttribute('cy'), '32.0');
  sources[1] = { id: 'b', group: '工作', last_sync: now };
  view.api.update(box, sources, { now: now + 60000 });
  trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  svg = trend.querySelector('svg');
  assert.match(trend.textContent, /当前 100%（2\/2 已评估，待评估 1）/);
  assert.match(trend.textContent, /本页最近 2 次快照 · 较首点上升 50 个百分点/);
  assert.equal(svg.querySelectorAll('circle').length, 2);
  assert.equal(svg.querySelector('.source-card-trend-line').getAttribute('d'), 'M 8.0 32.0 L 216.0 8.0');
});

test('trend history is bounded and layout-only actions do not create health observations', () => {
  const view = fixture();
  const box = sourceRows(view, ['a']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a', group: '工作', last_sync: now }];
  view.api.update(box, sources, { now });
  const display = view.body.querySelector('[data-source-card-group-mode]');
  for (const value of ['grouped', 'flat', 'grouped']) {
    display.value = value;
    display.dispatch('change');
  }
  view.body.querySelector('[data-source-card-reset]').click();
  let trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.equal(trend.dataset.sourceCardTrendSamples, '1');
  for (let index = 1; index < 12; index++) view.api.update(box, sources, { now: now + index * 60000 });
  trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.equal(trend.dataset.sourceCardTrendSamples, '7');
  assert.equal(trend.querySelectorAll('circle').length, 7);
  assert.match(trend.querySelector('svg').getAttribute('aria-label'), /第 1 点 12-15 00:05 UTC/);
  assert.match(trend.querySelector('svg').getAttribute('aria-label'), /第 7 点 12-15 00:11 UTC/);
  assert.doesNotMatch(trend.querySelector('svg').getAttribute('aria-label'), /00:04/);
  assert.match(trend.textContent, /较首点持平/);
});

test('unassessed groups omit empty trend axes until an assessed observation exists', () => {
  const view = fixture();
  const box = sourceRows(view, ['a']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a', group: '工作' }];
  view.api.update(box, sources, { now });
  let trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.match(trend.textContent, /暂无已评估来源.*本页 1 次快照/);
  assert.equal(trend.querySelector('svg'), null);
  view.api.update(box, sources, { now: now + 60000 });
  trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.match(trend.textContent, /本页最近 2 次快照 · 未知点不连线/);
  assert.equal(trend.querySelector('svg'), null);
  view.api.update(box, [{ ...sources[0], last_sync: now }], { now: now + 120000 });
  trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.equal(trend.querySelectorAll('circle').length, 1);
  assert.match(trend.querySelector('svg').getAttribute('aria-label'), /第 1 点.*待评估.*第 3 点.*健康 100%/);
});

test('unknown group samples remain unknown and interrupt chart connections rather than becoming healthy', () => {
  const view = fixture();
  const box = sourceRows(view, ['a']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sample = last_sync => [{ id: 'a', group: '工作', ...(last_sync ? { last_sync } : {}) }];
  view.api.update(box, sample(now), { now });
  view.api.update(box, sample(null), { now: now + 60000 });
  let trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.match(trend.textContent, /暂无已评估来源/);
  assert.match(trend.textContent, /未知点不连线/);
  assert.match(trend.querySelector('svg').getAttribute('aria-label'), /第 2 点.*待评估，待评估 1/);
  view.api.update(box, sample(now), { now: now + 120000 });
  trend = view.body.querySelector('[data-source-card-trend="auto:工作"]');
  assert.equal(trend.querySelectorAll('circle').length, 2);
  assert.equal(trend.querySelector('.source-card-trend-line').getAttribute('d'), 'M 8.0 8.0 M 216.0 8.0');
  assert.doesNotMatch(trend.textContent, /NaN|Infinity/);
});

test('group member changes reset trends so card moves never masquerade as health improvements', () => {
  const storage = new Map([['subhub.source-card-layout.v2.default', JSON.stringify({ groups: ['固定'], assignments: { a: '固定' } })]]);
  const view = fixture({ localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view, ['a', 'b']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a', last_sync: now }, { id: 'b' }];
  view.api.update(box, sources, { now });
  view.api.update(box, sources, { now: now + 60000 });
  let trend = view.body.querySelector('[data-source-card-trend="custom:固定"]');
  assert.equal(trend.dataset.sourceCardTrendSamples, '2');
  const select = box.querySelector('[data-id="b"]').querySelector('[data-source-card-group-select]');
  select.value = '固定';
  select.dispatch('change');
  trend = view.body.querySelector('[data-source-card-trend="custom:固定"]');
  assert.equal(trend.dataset.sourceCardTrendSamples, '1');
  assert.match(trend.textContent, /成员改变，已重置趋势/);
  assert.match(trend.textContent, /当前 100%（1\/1 已评估，待评估 1）/);
  assert.equal(view.body.querySelector('[data-source-card-trend="auto:待评估"]'), null);
  assert.equal(trend.querySelectorAll('circle').length, 1);
});

test('empty groups show a truthful no-data state and copied groups have independent series', () => {
  const storage = new Map([['subhub.source-card-layout.v2.default', JSON.stringify({ groups: ['固定', '空'], assignments: { a: '固定' } })]]);
  const view = fixture({ localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view, ['a']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a', last_sync: now }];
  view.api.update(box, sources, { now });
  view.api.update(box, sources, { now: now + 60000 });
  const empty = view.body.querySelector('[data-source-card-trend="custom:空"]');
  assert.match(empty.textContent, /暂无已评估来源.*分组为空/);
  assert.equal(empty.querySelector('svg'), null);
  view.body.querySelector('[data-source-card-copy-group="固定"]').click();
  const original = view.body.querySelector('[data-source-card-trend="custom:固定"]');
  const copy = view.body.querySelector('[data-source-card-trend="custom:固定 副本"]');
  assert.equal(original.dataset.sourceCardTrendSamples, '2');
  assert.equal(copy.dataset.sourceCardTrendSamples, '1');
  assert.match(copy.textContent, /当前 100%（1\/1 已评估/);
  assert.match(copy.querySelector('svg').getAttribute('aria-label'), /固定 副本组健康趋势/);
});

test('trend data is cleared across accounts and logout and never persists source details', () => {
  const storage = new Map();
  const view = fixture({ localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view, ['a']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a', group: '工作', last_sync: now, url: 'https://private.example/secret' }];
  view.api.update(box, sources, { user: 'alice', now });
  view.api.update(box, sources, { user: 'alice', now: now + 60000 });
  assert.equal(view.body.querySelector('[data-source-card-trend]').dataset.sourceCardTrendSamples, '2');
  view.api.update(box, sources, { user: 'bob', now: now + 120000 });
  assert.equal(view.body.querySelector('[data-source-card-trend]').dataset.sourceCardTrendSamples, '1');
  view.api.update(box, sources, { user: 'alice', now: now + 180000 });
  assert.equal(view.body.querySelector('[data-source-card-trend]').dataset.sourceCardTrendSamples, '1');
  assert.doesNotMatch(view.body.querySelector('[data-source-card-trend]').textContent, /private\.example|secret/);
  assert.equal(storage.size, 0);
  view.api.clear();
  assert.equal(view.body.querySelector('[data-source-card-trend]'), null);
  view.api.update(box, sources, { user: 'alice', now: now + 240000 });
  assert.equal(view.body.querySelector('[data-source-card-trend]').dataset.sourceCardTrendSamples, '1');
});

test('comparison aligns refreshes by observation even at identical times and breaks lines at unknown samples', () => {
  const view = fixture();
  const box = sourceRows(view, ['a', 'b']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const good = { last_sync: now };
  const bad = { traffic: { total: 20, upload: 20, download: 0 } };
  for (const evidence of [good, {}, bad]) {
    view.api.update(box, [{ id: 'a', group: '日常', ...evidence }, { id: 'b', group: '备份', ...good }], { now });
  }
  const panel = view.body.querySelector('.source-card-comparison');
  assert.equal(panel.tagName, 'FIELDSET');
  assert.match(panel.querySelector('legend').textContent, /选择 2–4 组/);
  assert.equal(panel.querySelector('figure').getAttribute('aria-live'), 'polite');
  assert.match(panel.textContent, /3 次快照 · 2\/2 组有数据/);
  const svg = panel.querySelector('svg');
  assert.equal(svg.querySelectorAll('[data-source-card-series]').length, 2);
  assert.equal(svg.getAttribute('role'), 'img');
  assert.match(svg.getAttribute('aria-label'), /纵轴 0 至 100%.*12-15 00:00 UTC/);
  const primary = svg.querySelector('[data-source-card-series="auto:日常"]');
  const backup = svg.querySelector('[data-source-card-series="auto:备份"]');
  assert.equal(primary.querySelector('path').getAttribute('d'), 'M 8.0 8.0 M 216.0 56.0');
  assert.equal(backup.querySelector('path').getAttribute('d'), 'M 8.0 8.0 L 112.0 8.0 L 216.0 8.0');
  assert.equal(primary.querySelector('path').getAttribute('stroke-dasharray'), 'none');
  assert.equal(backup.querySelector('path').getAttribute('stroke-dasharray'), '8 4');
  assert.match(panel.textContent, /实线 · 日常 · 自动.*100% → 待评估 → 0%/);
  assert.match(panel.textContent, /长虚线 · 备份 · 自动.*100% → 100% → 100%/);
});

test('comparison filters from the latest refresh with inclusive time boundaries without resampling', () => {
  const view = fixture();
  const box = sourceRows(view, ['a', 'b']);
  const now = Date.parse('2026-12-15T12:00:00Z');
  const rows = [{ id: 'a', group: '甲', last_sync: now - 1441 * 60000 }, { id: 'b', group: '乙', last_sync: now - 1441 * 60000 }];
  for (const minutes of [1441, 1440, 61, 60, 16, 15, 0]) {
    view.api.update(box, rows, { now: now - minutes * 60000 });
  }
  const overview = view.body.querySelector('[data-source-card-overview]');
  overview.open = true;
  const panel = overview.querySelector('.source-card-comparison');
  const select = panel.querySelector('[data-source-card-window]');
  select.focus();
  for (const [window, count] of [['15', 2], ['60', 4], ['1440', 6], ['0', 7], ['15', 2]]) {
    select.value = window;
    select.dispatch('change');
    assert.equal(panel.querySelectorAll('circle').length, count * 2);
    assert.equal(view.document.activeElement, select);
  }
  assert.match(panel.textContent, /近 15 分钟 · 2 次快照/);
  assert.match(panel.textContent, /12-15 11:45 UTC → 12-15 12:00 UTC/);
  assert.match(overview.querySelector('[data-source-card-trend]').querySelector('svg').getAttribute('aria-label'), /第 1 点 12-14 11:59 UTC/);
  view.api.update(box, rows, { now: now + 3600000 });
  assert.equal(panel.querySelector('[data-source-card-window]').value, '15');
  assert.equal(view.document.activeElement, panel.querySelector('select'));
  assert.match(panel.textContent, /仅 1 次快照/);
  assert.equal(panel.querySelector('circle').getAttribute('cx'), '112.0');
});

test('comparison selections cap at four, keep keyboard focus and remain local to this account and page', () => {
  const storage = new Map();
  const view = fixture({ localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const box = sourceRows(view, ids);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = ids.map(id => ({ id, group: id, last_sync: now, url: 'https://private.example/secret' }));
  view.api.update(box, sources, { now, user: 'alice' });
  const overview = view.body.querySelector('[data-source-card-overview]');
  overview.open = true;
  const panel = overview.querySelector('.source-card-comparison');
  const pick = id => panel.querySelector(`[data-source-card-compare="auto:${id}"]`);
  function toggle(id) {
    const input = pick(id);
    input.checked = !input.checked;
    input.dispatch('change');
  }
  toggle('c');
  toggle('d');
  assert.equal(pick('e').disabled, true);
  toggle('e');
  assert.equal(pick('e').checked, false);
  assert.equal(panel.querySelectorAll('[data-source-card-series]').length, 4);
  toggle('a');
  assert.equal(pick('e').disabled, false);
  pick('e').focus();
  toggle('e');
  assert.equal(view.document.activeElement, pick('e'));
  const select = panel.querySelector('select');
  select.value = '60';
  select.dispatch('change');
  assert.equal(overview.querySelector('[data-source-card-trend]').dataset.sourceCardTrendSamples, '1');
  view.api.update(box, sources, { user: 'alice', now: now + 60000 });
  assert.equal(view.document.activeElement, pick('e'));
  assert.equal(pick('e').checked, true);
  assert.equal(pick('a').checked, false);
  assert.equal(panel.querySelectorAll('circle').length, 8);
  view.api.update(box, sources, { user: 'bob', now: now + 120000 });
  assert.equal(pick('e').checked, false);
  assert.equal(pick('a').checked, true);
  assert.equal(panel.querySelector('select').value, '0');
  assert.equal(panel.querySelectorAll('circle').length, 2);
  assert.doesNotMatch(panel.textContent, /secret|private\.example/);
  assert.equal(storage.size, 0);
  toggle('b');
  assert.match(panel.textContent, /请选择至少两个/);
  assert.equal(panel.querySelector('svg'), null);
  view.api.clear();
  assert.equal(panel.textContent, '');
});

test('comparison separates namesakes, excludes empty groups and leaves gaps before membership changes', () => {
  const storage = new Map([['subhub.source-card-layout.v2.default', JSON.stringify({ groups: ['同名', '空'], assignments: { a: '同名' } })]]);
  const view = fixture({ localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a' }, { id: 'b', group: '同名' }, { id: 'c', group: '第三' }];
  view.api.update(box, sources, { now });
  const panel = view.body.querySelector('.source-card-comparison');
  assert.match(panel.textContent, /都没有已评估的来源/);
  assert.equal(panel.querySelector('svg'), null);
  assert.equal(panel.querySelector('[data-source-card-compare="custom:空"]'), null);
  for (const source of sources) source.last_sync = now;
  view.api.update(box, sources, { now: now + 60000 });
  const select = box.querySelector('[data-id="c"]').querySelector('[data-source-card-group-select]');
  select.value = '同名';
  select.dispatch('change');
  assert.equal(panel.querySelector('[data-source-card-series="custom:同名"]').querySelector('path').getAttribute('d'), 'M 216.0 8.0');
  assert.match(panel.textContent, /同名 · 自定义.*缺测 → 100%/);
  assert.match(panel.textContent, /同名 · 自动.*待评估 → 100%/);
  view.api.update(box, [sources[0]], { now: now + 120000 });
  assert.equal(panel.querySelector('svg'), null);
  assert.match(panel.textContent, /有来源的分组不足两个/);
});

function trendDownloads(options = {}) {
  const files = [];
  const revoked = [];
  const urls = new Map();
  const view = fixture({
    Blob,
    URL: {
      createObjectURL(blob) {
        const url = `blob:test-${urls.size}`;
        urls.set(url, blob);
        return url;
      },
      revokeObjectURL(url) { revoked.push(url); },
    },
    setTimeout: callback => callback(),
    ...options,
  });
  const create = view.document.createElement;
  view.document.createElement = tag => {
    const element = create(tag);
    if (tag === 'a') {
      element.download = '';
      element.click = () => {
        if (options.blocked) throw new Error('private-browser-error');
        files.push({ name: element.download, blob: urls.get(element.href), connected: element.isConnected });
      };
    }
    return element;
  };
  const button = format => view.body.querySelector(`[data-source-card-export="${format}"]`);
  return { ...view, files, revoked, button };
}

test('single group JSON follows the selected window, preserves zero and unknown health, and omits private details', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['internal-source']);
  const now = Date.parse('2026-12-15T00:00:00.123Z');
  const source = { id: 'internal-source', name: 'private-name', group: '日常', url: 'https://private.example/secret', node_count: 54321 };
  const updated = { last_sync: now - 16 * 60000 };
  for (const [minutes, evidence] of [[16, updated], [15, {}], [0, { traffic: { total: 123456, upload: 123456, download: 0 } }], [0, updated]]) {
    view.api.update(box, [{ ...source, ...evidence }], { now: now - minutes * 60000, user: 'private-user' });
  }
  const panel = view.body.querySelector('.source-card-comparison');
  const window = panel.querySelector('[data-source-card-window]');
  window.value = '15';
  window.dispatch('change');
  assert.equal(panel.querySelector('svg'), null);
  const button = view.button('json');
  const scope = panel.querySelector('.source-card-trend-export').querySelector('span');
  assert.equal(button.getAttribute('aria-describedby'), scope.id);
  assert.match(scope.textContent, /日常 · 自动.*近 15 分钟 · 3 次快照（UTC）.*不含来源和节点明细/);
  button.focus();
  button.click();
  assert.equal(view.document.activeElement, button);
  assert.match(panel.querySelector('[role="status"]').textContent, /已发起 JSON 下载/);
  assert.equal(view.body.querySelector('a'), null);
  assert.deepEqual(view.revoked, ['blob:test-0']);
  const [{ name, blob, connected }] = view.files;
  assert.equal(name, 'subhub-group-health-trend.json');
  assert.equal(connected, true);
  assert.equal(blob.type, 'application/json;charset=utf-8');
  const text = await blob.text();
  assert.doesNotMatch(text, /private|internal-source|secret|54321|123456|membership|version|url/i);
  const data = JSON.parse(text);
  assert.equal(data.window, '近 15 分钟');
  assert.match(data.metric, /健康来源数除以已评估来源数.*0–100%.*待评估不计入分母/);
  assert.match(data.sampling, /本页最近 7 次刷新/);
  assert.deepEqual(data.samples.map(point => [point.sample_index, point.observed_at_utc, point.status, point.health_percent]), [
    [1, '2026-12-14T23:45:00.123Z', '待评估', null],
    [2, '2026-12-15T00:00:00.123Z', '已评估', 0],
    [3, '2026-12-15T00:00:00.123Z', '已评估', 100],
  ]);
  assert.deepEqual(data.samples.map(point => [point.healthy_sources, point.assessed_sources, point.unknown_sources]), [[0, 0, 1], [0, 1, 0], [1, 1, 0]]);
  const input = panel.querySelector('[data-source-card-compare]');
  input.checked = false;
  input.dispatch('change');
  assert.equal(panel.querySelector('[role="status"]').textContent, '');
  assert.match(panel.textContent, /勾选至少一个/);
  for (const format of ['csv', 'json']) {
    assert.equal(view.button(format).disabled, true);
    view.button(format).click();
  }
  assert.equal(view.files.length, 1);
});

test('trend exports use the current selection and align namesakes across missing and partially assessed refreshes', async () => {
  const layout = JSON.stringify({ groups: ['常用', '空组'], assignments: { a: '常用' } });
  const view = trendDownloads({ localStorage: { getItem: () => layout } });
  const box = sourceRows(view, ['a', 'b', 'c', 'd', 'e']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a' }, { id: 'b', group: '未选中' }, { id: 'c', group: '常用' }];
  view.api.update(box, sources, { now });
  view.api.update(box, [
    ...sources, { id: 'd', group: '常用', last_sync: now }, { id: 'e', group: '常用', last_sync: now - 10 * 86400000 },
  ], { now: now + 60000 });
  const panel = view.body.querySelector('.source-card-comparison');
  for (const key of ['auto:未选中', 'auto:常用']) {
    const input = panel.querySelector(`[data-source-card-compare="${key}"]`);
    input.checked = !input.checked;
    input.dispatch('change');
  }
  assert.match(panel.textContent, /缺测 → 50%/);
  assert.match(panel.textContent, /所选 2 组 · 本页全部快照 · 2 次快照/);
  view.button('json').click();
  view.button('csv').click();
  const text = await view.files[0].blob.text();
  assert.doesNotMatch(text, /空组|未选中/);
  const { samples } = JSON.parse(text);
  assert.deepEqual(samples.map(point => [point.group, point.group_type, point.sample_index, point.status, point.health_percent]), [
    ['常用', '自定义', 1, '待评估', null], ['常用', '自定义', 2, '待评估', null],
    ['常用', '自动', 1, '缺测', null], ['常用', '自动', 2, '已评估', 50],
  ]);
  assert.equal(samples[2].observed_at_utc, samples[0].observed_at_utc);
  assert.deepEqual(samples.slice(2).map(point => [point.healthy_sources, point.assessed_sources, point.unknown_sources]), [[null, null, null], [1, 2, 1]]);
  const csv = await view.files[1].blob.text();
  assert.doesNotMatch(csv, /空组|未选中/);
  assert.match(csv, /"待评估",0,0,1,,"本页全部快照"/);
  assert.match(csv, /"缺测",,,,,"本页全部快照"/);
  assert.match(csv, /"已评估",1,2,1,50,"本页全部快照"/);
});

test('CSV quotes special names and neutralizes spreadsheet prefixes without dropping all-unknown groups', async () => {
  const view = trendDownloads();
  const groups = ['\u202e\u200b =SUM("1",2)', '+中文\n名称', '-1', '@测试'];
  const ids = groups.map((group, index) => `source-${index}`);
  const box = sourceRows(view, ids);
  view.api.update(box, groups.map((group, index) => ({ id: ids[index], group, url: 'https://private.example' })));
  const panel = view.body.querySelector('.source-card-comparison');
  for (const input of panel.querySelectorAll('[data-source-card-compare]').slice(2)) {
    input.checked = true;
    input.dispatch('change');
  }
  assert.match(panel.textContent, /都没有已评估的来源/);
  view.button('csv').click();
  const [{ name, blob }] = view.files;
  assert.equal(name, 'subhub-group-health-trend.csv');
  assert.equal(blob.type, 'text/csv;charset=utf-8');
  const csv = Buffer.from(await blob.arrayBuffer()).toString('utf8');
  assert.match(csv, /^\ufeffgroup,group_type,sample_index,observed_at_utc,status,/);
  assert.doesNotMatch(csv, /[\u202e\u200b]|private|source-/);
  const rows = csv.split('\r\n');
  assert.equal(rows.length, 6);
  assert.equal(rows.at(-1), '');
  assert.ok(rows[1].startsWith(`"'=SUM(""1"",2)",`));
  assert.ok(rows[2].startsWith(`"'+中文名称",`));
  assert.ok(rows[3].startsWith(`"'-1",`));
  assert.ok(rows[4].startsWith(`"'@测试",`));
});

test('trend download failures are contained, clean up URLs and allow retry without moving focus', () => {
  const options = { blocked: true };
  const view = trendDownloads(options);
  const box = sourceRows(view, ['a']);
  view.api.update(box, [{ id: 'a' }]);
  const panel = view.body.querySelector('.source-card-comparison');
  const button = view.button('csv');
  button.focus();
  button.click();
  assert.match(panel.textContent, /导出失败.*重试/);
  assert.doesNotMatch(panel.textContent, /private-browser-error/);
  assert.equal(view.body.querySelector('a'), null);
  assert.equal(view.document.activeElement, button);
  assert.equal(view.files.length, 0);
  options.blocked = false;
  button.click();
  assert.match(panel.textContent, /已发起 CSV 下载/);
  assert.deepEqual(view.revoked, ['blob:test-0', 'blob:test-1']);
  const unsupported = fixture();
  unsupported.api.update(sourceRows(unsupported, ['a']), [{ id: 'a' }]);
  unsupported.body.querySelector('[data-source-card-export]').click();
  assert.match(unsupported.body.textContent, /当前浏览器不支持文件下载/);
});

test('trend export restores focus after refresh and rejects detached controls after updates, account changes and logout', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['a']);
  const sources = [{ id: 'a', group: '日常' }];
  view.api.update(box, sources, { user: 'alice' });
  view.body.querySelector('[data-source-card-overview]').open = true;
  const old = view.button('json');
  old.focus();
  view.api.update(box, sources, { user: 'alice' });
  const previous = view.button('json');
  assert.equal(view.document.activeElement, previous);
  old.click();
  view.api.update(box, sources, { user: 'bob' });
  previous.click();
  const current = view.button('json');
  current.click();
  view.api.clear();
  current.click();
  assert.equal(view.button('json'), null);
  assert.equal(view.files.length, 1);
  const data = JSON.parse(await view.files[0].blob.text());
  assert.equal(data.samples.length, 1);
});

function trendReader(view) {
  const control = kind => view.body.querySelector(`[data-source-card-read="${kind}"]`);
  const read = async file => {
    const input = control('file');
    input.files = [file];
    input.dispatch('change');
    await new Promise(resolve => setImmediate(resolve));
  };
  const select = (kind, index) => {
    const field = control(kind);
    field.value = String(index);
    field.dispatch('change');
  };
  const rows = () => view.body.querySelector('.source-card-trend-reader')
    .querySelector('[data-source-card-read="trend-reader-comparison-rows"]').querySelectorAll('li');
  return { control, read, select, rows };
}

test('JSON readback compares two selectable snapshots in refresh order and respects current selections and time windows', async () => {
  const storage = new Map();
  const view = trendDownloads({ localStorage: { setItem: (key, value) => storage.set(key, value) } });
  const box = sourceRows(view, ['a']);
  const reader = trendReader(view);
  const now = Date.parse('2026-12-15T00:00:00.123Z');
  const source = { id: 'a', group: '日常' };
  const update = (extra, time) => view.api.update(box, [{ ...source, ...extra }], { now: time, user: 'alice' });
  update({}, now);
  update({ traffic: { total: 10, upload: 10, download: 0 } }, now);
  view.button('json').click();
  update({ last_sync: now }, now + 20 * 60000);
  await reader.read(view.files[0].blob);
  assert.match(view.body.textContent, /已读取 1 组、2 次快照/);
  assert.equal(reader.control('baseline').value, '2');
  assert.equal(reader.control('current').value, '3');
  assert.equal(reader.control('baseline').disabled, false);
  assert.equal(reader.control('current').disabled, false);
  assert.match(reader.control('baseline').textContent, /第 1 次 · 2026-12-15 00:00:00.123 UTC.*第 2 次 · 2026-12-15 00:00:00.123 UTC/);
  const value = () => reader.rows()[0].textContent;
  assert.match(value(), /日常 · 自动.*文件 · 0%.*本页 · 100%.*健康率 \+100 个百分点 · 健康 \+1 · 已评估 0 · 待评估 0/);
  reader.select('current', 2);
  assert.match(value(), /健康率 0 个百分点/);
  reader.select('baseline', 1);
  assert.match(value(), /文件 · 待评估.*健康率待评估 · 健康 0 · 已评估 \+1 · 待评估 -1/);
  const period = view.body.querySelector('[data-source-card-window]');
  period.value = '15';
  period.dispatch('change');
  assert.equal(reader.control('current').children.length, 1);
  assert.equal(reader.control('current').disabled, true);
  assert.equal(reader.control('baseline').value, '1');
  assert.match(value(), /本页 · 100%/);
  period.value = '0';
  period.dispatch('change');
  assert.equal(reader.control('current').children.length, 3);
  assert.equal(reader.control('current').disabled, false);
  period.value = '15';
  period.dispatch('change');
  const pick = view.body.querySelector('[data-source-card-compare]');
  pick.checked = false;
  pick.dispatch('change');
  assert.equal(reader.control('current').disabled, true);
  assert.match(reader.control('current').textContent, /请先勾选分组/);
  assert.match(value(), /勾选本页对应分组后可对比/);
  period.value = '0';
  period.dispatch('change');
  assert.equal(reader.control('current').disabled, true);
  pick.checked = true;
  pick.dispatch('change');
  assert.equal(reader.control('current').children.length, 3);
  assert.equal(reader.control('current').disabled, false);
  period.value = '15';
  period.dispatch('change');
  assert.equal(reader.control('current').children.length, 1);
  assert.equal(reader.control('current').disabled, true);
  assert.match(value(), /本页 · 100%/);
  view.body.querySelector('[data-source-card-overview]').open = true;
  reader.control('baseline').focus();
  update({}, now + 21 * 60000);
  assert.equal(view.document.activeElement, reader.control('baseline'));
  assert.match(value(), /本页 · 待评估/);
  reader.control('clear').click();
  assert.equal(reader.rows().length, 0);
  assert.equal(view.document.activeElement, reader.control('file'));
  assert.equal(reader.control('clear').hidden, true);
  assert.equal(storage.size, 0);
});

test('CSV readback accepts escaped group names and separates absent samples from unknown counts and real zero', async () => {
  const group = '=SUM("1",2)';
  const layout = JSON.stringify({ groups: [group], assignments: { a: group } });
  const view = trendDownloads({ localStorage: { getItem: () => layout } });
  const box = sourceRows(view);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a' }, { id: 'b', group, last_sync: now }];
  view.api.update(box, sources, { now });
  view.api.update(box, [...sources, { id: 'c', group }], { now: now + 60000 });
  view.button('csv').click();
  view.api.update(box, [{ id: 'a' }, { id: 'b', group, last_sync: now - 10 * 86400000 }, { id: 'c', group }], { now: now + 120000 });
  const reader = trendReader(view);
  await reader.read(view.files[0].blob);
  assert.equal(reader.rows().length, 2);
  assert.match(reader.rows()[0].textContent, /自定义.*文件 · 待评估.*本页 · 待评估/);
  assert.ok(reader.rows()[1].textContent.includes(`${group} · 自动`));
  assert.match(reader.rows()[1].textContent, /文件 · 100%.*本页 · 0%.*健康率 -100 个百分点/);
  reader.select('baseline', 1);
  assert.match(reader.rows()[1].textContent, /文件 · 缺测.*缺少快照/);
  assert.doesNotMatch(reader.rows()[1].textContent, /百分点/);
  reader.select('baseline', 2);
  reader.select('current', 1);
  assert.match(reader.rows()[1].textContent, /本页 · 缺测.*缺少快照/);
});

test('CSV group collisions never guess a match, and JSON names stay distinct even as groups disappear', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['a', 'b']);
  const first = { id: 'a', group: '+测试' };
  const second = { id: 'b', group: "'+测试" };
  view.api.update(box, [first]);
  view.button('csv').click();
  view.button('json').click();
  view.api.update(box, [first, second]);
  const reader = trendReader(view);
  await reader.read(view.files[0].blob);
  assert.match(reader.rows()[0].textContent, /CSV 组名有歧义.*JSON/);
  await reader.read(view.files[1].blob);
  assert.match(reader.rows()[0].textContent, /本页 · 待评估/);
  view.api.update(box, [second]);
  assert.match(reader.rows()[0].textContent, /没有同名同类型分组/);
});

test('trend readback accepts a valid empty-group sample with zero assessed and unknown sources', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['a']);
  view.api.update(box, [{ id: 'a', group: '空组' }]);
  view.button('json').click();
  const data = JSON.parse(await view.files[0].blob.text());
  assert.equal(data.samples[0].status, '待评估');
  data.samples[0] = { ...data.samples[0], healthy_sources: 0, assessed_sources: 0, unknown_sources: 0 };

  const reader = trendReader(view);
  await reader.read(new Blob([JSON.stringify(data)]));
  assert.match(view.body.textContent, /已读取 1 组、1 次快照/);
  assert.equal(reader.control('baseline').children.length, 1);
  assert.equal(reader.control('current').children.length, 1);
  assert.equal(reader.control('baseline').disabled, true);
  assert.equal(reader.control('current').disabled, true);
  assert.match(reader.rows()[0].textContent, /文件 · 待评估（健康 0 \/ 已评估 0，待评估 0）/);
  const report = reader.control('report-json');
  assert.equal(report.disabled, false);
  report.click();
  assert.equal(view.files.length, 2);
  assert.equal(view.files[1].name, 'subhub-group-health-comparison.json');
  const exported = JSON.parse(await view.files[1].blob.text());
  assert.equal(exported.schema, 'subhub.group-health-comparison.v1');
  assert.equal(exported.groups.length, 1);
  assert.equal(exported.groups[0].status, '待评估');
  assert.equal(reader.control('baseline').disabled, true);
  assert.equal(reader.control('current').disabled, true);
});

test('readback rejects malformed, inconsistent, duplicate or oversized input without replacing a valid comparison', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['a', 'b']);
  const now = Date.parse('2026-12-15T00:00:00Z');
  view.api.update(box, [{ id: 'a', group: '一', last_sync: now }, { id: 'b', group: '二' }], { now });
  view.button('json').click();
  view.button('csv').click();
  const reader = trendReader(view);
  await reader.read(view.files[0].blob);
  const original = JSON.parse(await view.files[0].blob.text());
  const csv = await view.files[1].blob.text();
  const [first, second] = original.samples;
  const values = [
    { ...original, schema: 'not-this-module' }, { ...original, metric: 'other' }, { ...original, samples: [] },
    { ...original, samples: [first, first] }, { ...original, samples: new Array(29).fill(first) },
    { ...original, samples: [first, { ...second, observed_at_utc: new Date(now + 1).toISOString() }] },
    ...[{ health_percent: 72 }, { assessed_sources: -1 }, { unknown_sources: Number.MAX_SAFE_INTEGER }, { status: '缺测' },
      { sample_index: 2 }, { observed_at_utc: '2026-02-30T00:00:00.000Z' }, { group_type: '未知' }, { group: 'x'.repeat(161) }]
      .map(changes => ({ ...original, samples: [{ ...first, ...changes }] })),
  ];
  for (const invalid of ['{', 'secret-filename,山', csv.replace('"一"', '"一'), csv.replace(',100,', ',99,'), ...values.map(value => JSON.stringify(value))]) {
    await reader.read(new Blob([invalid]));
    assert.match(view.body.textContent, /趋势文件格式不符.*仍显示上次读取的文件/);
    assert.doesNotMatch(view.body.textContent, /secret-filename/);
    assert.equal(reader.rows().length, 2);
  }
  let reads = 0;
  for (const size of [0, 65537]) {
    await reader.read({ size, text: () => reads++ });
    assert.match(view.body.textContent, /非空且不超过 64 KiB/);
  }
  assert.equal(reads, 0);
  await reader.read({ size: 200, text: async () => { throw new Error('sensitive-detail'); } });
  assert.match(view.body.textContent, /读取失败/);
  assert.doesNotMatch(view.body.textContent, /sensitive-detail/);
  assert.equal(reader.rows().length, 2);
});

test('late file reads cannot overwrite a replacement, survive clearing, cross account changes or repopulate a closed session', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['a']);
  const update = user => view.api.update(box, [{ id: 'a', group: user }], { user });
  update('alice');
  view.button('json').click();
  const text = await view.files[0].blob.text();
  const reader = trendReader(view);
  const pending = async () => {
    const request = Promise.withResolvers();
    await reader.read({ size: text.length, text: () => request.promise });
    return async () => { request.resolve(text); await request.promise; };
  };
  const replaced = await pending();
  await reader.read(new Blob([text.replace('alice', 'new-group')]));
  await replaced();
  assert.match(reader.rows()[0].textContent, /new-group/);
  const cleared = await pending();
  reader.control('clear').click();
  await cleared();
  assert.equal(reader.rows().length, 0);
  const refreshed = await pending();
  update('alice');
  await refreshed();
  assert.equal(reader.rows().length, 0);
  await reader.read(view.files[0].blob);
  assert.equal(reader.rows().length, 1);
  const changed = await pending();
  update('bob');
  await changed();
  assert.equal(reader.rows().length, 0);
  assert.doesNotMatch(view.body.textContent, /alice/);
  const signedOut = await pending();
  view.api.clear();
  await signedOut();
  assert.equal(reader.control('file'), null);
  assert.equal(view.body.querySelector('.source-card-comparison').textContent, '');
});

test('comparison report follows the selected snapshots and time window without exporting source data or unrelated observations', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['private-id']);
  const reader = trendReader(view);
  const now = Date.parse('2026-12-15T00:00:00.123Z');
  const source = { id: 'private-id', group: '工作', name: 'private-name', url: 'https://private.example', node_count: 98765 };
  const update = (extra, minutes) => view.api.update(box, [{ ...source, ...extra }], { now: now + minutes * 60000, user: 'private-user' });
  update({ last_sync: now }, 0);
  update({}, 5);
  view.button('json').click();
  update({ traffic: { total: 99000, upload: 99000, download: 0 } }, 30);
  const button = reader.control('report-json');
  const actions = view.body.querySelector('.source-card-trend-report');
  assert.equal(actions.hidden, true);
  assert.equal(button.disabled, true);
  assert.equal(button.getAttribute('aria-describedby'), actions.querySelector('span').id);
  const original = JSON.parse(await view.files[0].blob.text());
  await reader.read(new Blob([JSON.stringify({ ...original, private_note: 'private-content' })]));
  assert.equal(actions.hidden, false);
  reader.select('current', 1);
  button.click();
  const first = JSON.parse(await view.files[1].blob.text());
  assert.equal(first.file.sample_index, 2);
  assert.equal(first.current.sample_index, 1);
  assert.equal(first.groups[0].status, '待评估');
  assert.deepEqual(first.groups[0].delta, { healthy_sources: 1, assessed_sources: 1, unknown_sources: -1, health_percentage_points: null });
  reader.select('baseline', 1);
  const period = view.body.querySelector('[data-source-card-window]');
  period.value = '15';
  period.dispatch('change');
  assert.match(actions.textContent, /文件第 1 次 → 本页第 1 次.*1 组可计算数量差/);
  assert.doesNotMatch(actions.textContent, /已发起/);
  button.focus();
  button.click();
  assert.equal(view.document.activeElement, button);
  assert.match(actions.textContent, /已发起 JSON 对比报告下载/);
  const { name, blob } = view.files[2];
  assert.equal(name, 'subhub-group-health-comparison.json');
  assert.equal(blob.type, 'application/json;charset=utf-8');
  const text = await blob.text();
  assert.doesNotMatch(text, /private|98765|99000|00:05:00|membership|samples/);
  const report = JSON.parse(text);
  assert.equal(report.schema, 'subhub.group-health-comparison.v1');
  assert.equal(report.direction, '本页减文件');
  assert.deepEqual(report.file, { format: 'json', window: '本页全部快照', sample_index: 1, observed_at_utc: new Date(now).toISOString() });
  assert.deepEqual(report.current, { window: '近 15 分钟', sample_index: 1, observed_at_utc: new Date(now + 30 * 60000).toISOString() });
  assert.deepEqual(report.groups, [{
    group: '工作', group_type: '自动', status: '已评估',
    file: { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 0, health_percent: 100 },
    current: { status: '已评估', healthy_sources: 0, assessed_sources: 1, unknown_sources: 0, health_percent: 0 },
    delta: { healthy_sources: -1, assessed_sources: 0, unknown_sources: 0, health_percentage_points: -100 },
  }]);
  await reader.read(blob);
  assert.match(view.body.textContent, /趋势文件格式不符.*仍显示上次读取/);
  assert.equal(button.disabled, false);
});

test('comparison report templates preview fields, filter risk and changes, and preserve selected scope', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['private-id']);
  const reader = trendReader(view);
  const now = Date.parse('2026-12-15T00:00:00.123Z');
  const source = { id: 'private-id', group: '工作', name: 'private-name', url: 'https://private.example' };
  const update = (extra, minutes) => view.api.update(box, [{ ...source, ...extra }], { now: now + minutes * 60000, user: 'private-user' });
  update({ last_sync: now }, 0);
  update({ traffic: { total: 10, upload: 10, download: 0 } }, 5);
  view.button('json').click();
  update({ traffic: { total: 20, upload: 20, download: 0 } }, 30);
  await reader.read(view.files[0].blob);
  const template = reader.control('report-template');
  assert.doesNotMatch(stylesheet, /\.source-card-report-template(?![\w-])/);
  assert.equal(template.getAttribute('data-source-card-report-template'), 'true');
  assert.equal(template.className, 'input source-card-layout-select');
  assert.deepEqual(template.children.map(option => option.value), ['full', 'summary', 'risk', 'changes']);
  assert.equal(template.value, 'full');
  reader.select('baseline', 1);
  reader.select('current', 2);
  const preview = view.body.querySelector('.source-card-trend-report').querySelector('details');
  assert.match(preview.textContent, /group.*delta_healthy_sources/);
  template.value = 'summary';
  template.dispatch('change');
  assert.match(preview.textContent, /current_health_percent/);
  assert.match(view.body.textContent, /精简摘要.*不含来源明细/);
  const summaryButton = reader.control('report-json');
  summaryButton.focus();
  summaryButton.click();
  assert.equal(view.document.activeElement, summaryButton);
  const summaryFile = view.files.at(-1);
  assert.equal(summaryFile.name, 'subhub-group-health-comparison-summary.json');
  const summary = JSON.parse(await summaryFile.blob.text());
  assert.equal(summary.schema, 'subhub.group-health-comparison-template.v1');
  assert.equal(summary.template, 'summary');
  assert.equal(summary.groups.length, 1);
  assert.equal(summary.groups[0].file, undefined);
  assert.deepEqual(Object.keys(summary.groups[0]).filter(key => key.startsWith('file_')).sort(),
    ['file_format', 'file_health_percent', 'file_observed_at_utc', 'file_sample_index', 'file_status', 'file_window']);
  assert.equal(summary.groups[0].delta_health_percentage_points, -100);
  assert.doesNotMatch(await summaryFile.blob.text(), /private|traffic|healthy_sources|assessed_sources|unknown_sources/);
  template.value = 'risk';
  template.dispatch('change');
  assert.match(preview.textContent, /risk_reason/);
  reader.control('report-csv').click();
  const riskFile = view.files.at(-1);
  assert.equal(riskFile.name, 'subhub-group-health-comparison-risk.csv');
  const riskCsv = await riskFile.blob.text();
  assert.match(riskCsv, /risk_reason/);
  assert.match(riskCsv, /本页有非健康来源/);
  template.value = 'changes';
  template.dispatch('change');
  assert.match(preview.textContent, /delta_healthy_sources/);
  reader.control('report-json').click();
  const changes = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(changes.template, 'changes');
  assert.equal(changes.groups.length, 1);
  assert.deepEqual({ healthy_sources: changes.groups[0].delta_healthy_sources,
    assessed_sources: changes.groups[0].delta_assessed_sources,
    unknown_sources: changes.groups[0].delta_unknown_sources,
    health_percentage_points: changes.groups[0].delta_health_percentage_points },
  { healthy_sources: -1, assessed_sources: 0, unknown_sources: 0, health_percentage_points: -100 });
  const pick = view.body.querySelector('[data-source-card-compare]');
  pick.checked = false;
  pick.dispatch('change');
  assert.equal(summaryButton.disabled, true);
  assert.equal(template.disabled, true);
  assert.match(view.body.textContent, /请先勾选分组/);
});

test('report template switching is local, account scoped and safe during pending reads', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['a']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'a', group: '工作', last_sync: Date.now() }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const template = reader.control('report-template');
  template.value = 'changes';
  template.dispatch('change');
  assert.equal(template.value, 'changes');
  const pending = Promise.withResolvers();
  const oldReport = reader.control('report-json');
  oldReport.focus();
  const file = { size: 12, text: () => pending.promise };
  const read = reader.read(file);
  assert.equal(template.disabled, true);
  assert.equal(oldReport.disabled, true);
  template.value = 'risk';
  template.dispatch('change');
  oldReport.dispatch('click');
  pending.resolve('{"schema":"invalid"}');
  await read;
  assert.equal(reader.control('report-template').value, 'changes');
  view.api.clear();
  assert.equal(view.body.querySelector('[data-source-card-read="report-template"]'), null);
  assert.deepEqual(view.files.length, 1);
});

test('report template share codes preview and apply only validated configuration without carrying report data', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['private-source-id']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'private-source-id', group: 'private-group', name: 'private-name' }], { user: 'private-account' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const template = reader.control('report-template');
  template.value = 'summary';
  template.dispatch('change');
  const createButton = reader.control('share-template-create');
  createButton.focus();
  createButton.click();
  const codeField = reader.control('share-template-code');
  const code = codeField.value;
  assert.ok(code.startsWith('subhub-report-template.v1:'));
  assert.ok(code.length <= 2048);
  assert.equal(view.document.activeElement, codeField);
  assert.doesNotMatch(code, /private-source-id|private-group|private-name|private-account/);
  const payload = JSON.parse(decodeURIComponent(code.slice('subhub-report-template.v1:'.length)));
  assert.equal(payload.schema, 'subhub.report-template-share.v1');
  assert.equal(payload.template, 'summary');
  assert.ok(payload.columns.includes('current_health_percent'));
  assert.doesNotMatch(Object.keys(payload).join(','), /source|node|account|sample|report/i);

  template.value = 'risk';
  template.dispatch('change');
  const importCode = reader.control('share-template-import-code');
  importCode.value = code;
  const previewButton = reader.control('share-template-preview');
  previewButton.focus();
  previewButton.click();
  assert.match(reader.control('share-template-preview-result').textContent, /精简摘要.*列.*不包含报告数据/);
  const applyButton = reader.control('share-template-apply');
  assert.equal(applyButton.disabled, false);
  applyButton.focus();
  applyButton.click();
  assert.equal(template.value, 'summary');
  assert.equal(view.document.activeElement, applyButton);
  assert.match(reader.control('share-template-preview-result').textContent, /已应用.*按当前快照和分组重新计算/);
  assert.equal(importCode.value, '');

  const forged = { ...payload, columns: [...payload.columns, 'account_id'] };
  importCode.value = `subhub-report-template.v1:${encodeURIComponent(JSON.stringify(forged))}`;
  previewButton.click();
  assert.equal(applyButton.disabled, true);
  assert.equal(template.value, 'summary');
  assert.match(reader.control('share-template-preview-result').textContent, /无效.*未更改/);
  importCode.value = 'x'.repeat(2049);
  previewButton.click();
  assert.equal(applyButton.disabled, true);
  assert.match(reader.control('share-template-preview-result').textContent, /内容超限/);
  importCode.value = 'subhub-report-template.v1:%';
  previewButton.click();
  assert.equal(applyButton.disabled, true);
  assert.doesNotMatch(view.body.textContent, /private-account|private-name|private-source-id/);
});

test('report share registry manages issued codes locally and makes clear that local disable is not remote revocation', async () => {
  const storage = new Map();
  const copied = [];
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage, navigator: { clipboard: { writeText: async value => copied.push(value) } } });
  const box = sourceRows(view, ['private-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'private-source', group: '工作组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  assert.equal(view.body.querySelector('.source-card-share-registry').querySelector('summary').textContent, '分享码管理 · 0/12');

  const name = reader.control('share-registry-name');
  name.value = '早班模板';
  name.dispatch('input');
  reader.control('share-template-create').click();
  const code = reader.control('share-template-code').value;
  const registryKey = `subhub.report-share-registry.v1.${accountKey('alice')}`;
  const add = reader.control('share-registry-add');
  assert.equal(add.disabled, false);
  add.click();
  let stored = JSON.parse(storage.get(registryKey));
  assert.equal(stored.schema, 'subhub.report-share-registry.v1');
  assert.deepEqual(stored.entries.map(({ name, source, inactive }) => ({ name, source, inactive })), [
    { name: '早班模板', source: 'sent', inactive: false },
  ]);
  assert.doesNotMatch(JSON.stringify(stored), /private-source|private-account|工作组/);
  assert.match(reader.control('share-registry-status').textContent, /已收录.*本机生成/);

  const agedRegistry = { ...stored, entries: stored.entries.map(entry => ({
    ...entry, saved_at_utc: new Date(Date.now() - 31 * 86400000).toISOString(),
  })) };
  storage.set(registryKey, JSON.stringify(agedRegistry));
  reader.control('share-registry-refresh').click();
  const registryList = reader.control('share-registry-list');
  registryList.value = '早班模板';
  registryList.dispatch('change');
  assert.match(registryList.children[1].textContent, /留存 31 天（需核实，非到期判断）/);
  assert.match(reader.control('share-registry-expiry-notice').textContent, /没有服务端过期或撤回能力/);
  reader.control('share-registry-copy').click();
  assert.equal(copied.length, 0, 'old locally collected code asks for confirmation before copying');
  assert.match(reader.control('share-registry-copy').textContent, /再次确认复制旧分享码/);
  assert.match(reader.control('share-registry-status').textContent, /再次确认复制/);
  reader.control('share-registry-copy').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copied, [code]);
  assert.match(reader.control('share-registry-status').textContent, /这不是到期判定/);

  const expiryDate = reader.control('share-registry-expiry-date');
  const reminderDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  expiryDate.value = reminderDate;
  expiryDate.dispatch('input');
  const saveExpiry = reader.control('share-registry-expiry-save');
  const registryBeforeExpiry = storage.get(registryKey);
  saveExpiry.click();
  assert.equal(storage.get(registryKey), registryBeforeExpiry, 'the first click only previews the local reminder change');
  assert.match(reader.control('share-registry-status').textContent, /本机提醒日期.*再次确认/);
  saveExpiry.click();
  stored = JSON.parse(storage.get(registryKey));
  assert.equal(stored.entries[0].local_expiry_date_utc, reminderDate);
  assert.equal(stored.entries[0].code, code);
  assert.equal(stored.entries[0].inactive, false);
  assert.match(reader.control('share-registry-expiry-notice').textContent, /本机提醒日期.*7 日内.*不会使分享码失效/);
  assert.match(reader.control('share-registry-list').children[1].textContent, /本机提醒 .* UTC · upcoming/);
  view.api.update(box, [{ id: 'private-source', group: '工作组' }], { user: 'bob' });
  view.button('json').click();
  await reader.read(view.files.at(-1).blob);
  const bobRegistryKey = `subhub.report-share-registry.v1.${accountKey('bob')}`;
  assert.equal(storage.has(bobRegistryKey), false, 'expiry metadata must not cross account storage boundaries');
  view.api.update(box, [{ id: 'private-source', group: '工作组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files.at(-1).blob);
  const restoredRegistryList = reader.control('share-registry-list');
  restoredRegistryList.value = '早班模板';
  restoredRegistryList.dispatch('change');
  assert.equal(reader.control('share-registry-expiry-date').value, reminderDate);
  const expiryState = reader.control('share-registry-state-filter');
  expiryState.value = 'reminder-upcoming';
  expiryState.dispatch('change');
  assert.equal(reader.control('share-registry-choices').querySelectorAll('input').length, 1);
  expiryState.value = 'all';
  expiryState.dispatch('change');

  const clearExpiry = reader.control('share-registry-expiry-clear');
  clearExpiry.click();
  assert.match(reader.control('share-registry-status').textContent, /将清除.*本机提醒日期/);
  clearExpiry.click();
  stored = JSON.parse(storage.get(registryKey));
  assert.equal(Object.hasOwn(stored.entries[0], 'local_expiry_date_utc'), false);
  assert.equal(stored.entries[0].code, code);

  reader.control('share-registry-preview').click();
  assert.equal(reader.control('share-registry-expiry-notice').textContent.includes('31 天'), true);
  reader.control('share-registry-preview').click();
  assert.equal(reader.control('share-template-import-code').value, code);
  assert.match(reader.control('share-template-preview-result').textContent, /预览.*不包含报告数据/);

  const deactivate = reader.control('share-registry-deactivate');
  deactivate.click();
  assert.match(reader.control('share-registry-status').textContent,
    /再次确认仅在本机停用.*接收方已取得的副本.*接收方副本仍可使用.*没有服务端撤回操作/);
  deactivate.click();
  stored = JSON.parse(storage.get(registryKey));
  assert.equal(stored.entries[0].inactive, true);
  assert.equal(reader.control('share-registry-copy').disabled, true);
  assert.match(reader.control('share-registry-status').textContent,
    /已仅在本机停用.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);
  deactivate.click();
  deactivate.click();
  assert.equal(JSON.parse(storage.get(registryKey)).entries[0].inactive, false);

  stored = JSON.parse(storage.get(registryKey));
  storage.set(registryKey, JSON.stringify({ schema: stored.schema, entries: [{ ...stored.entries[0], name: '外部更新' }] }));
  const currentName = reader.control('share-registry-name');
  currentName.value = '本地改名';
  currentName.dispatch('input');
  reader.control('share-registry-rename').click();
  assert.match(reader.control('share-registry-status').textContent, /其他标签页更新/);
  assert.deepEqual(reader.control('share-registry-list').children.map(option => option.value), ['', '外部更新']);
  assert.equal(copied.length, 1);

  stored = JSON.parse(storage.get(registryKey));
  storage.set(registryKey, JSON.stringify({ schema: stored.schema, entries: [
    ...stored.entries, { ...stored.entries[0], name: '晚班模板', saved_at_utc: new Date().toISOString() },
  ] }));
  const registryPanel = view.body.querySelector('.source-card-share-registry');
  reader.control('share-registry-refresh').click();
  const selectAll = reader.control('share-registry-select-all');
  const bulkDelete = reader.control('share-registry-bulk-delete');
  const registrySearch = reader.control('share-registry-search');
  registrySearch.value = '晚班';
  registrySearch.dispatch('input');
  assert.equal(reader.control('share-registry-choices').querySelectorAll('input').length, 1);
  selectAll.click();
  assert.equal(reader.control('share-registry-choices').querySelectorAll('input').filter(input => input.checked).length, 1);
  registrySearch.value = '早班';
  registrySearch.dispatch('input');
  assert.equal(reader.control('share-registry-choices').querySelectorAll('input').filter(input => input.checked).length, 0);
  assert.match(reader.control('share-registry-selection-status').textContent, /已选 1 项/);
  const registryState = reader.control('share-registry-state-filter');
  registryState.value = 'inactive';
  registryState.dispatch('change');
  assert.equal(reader.control('share-registry-choices').querySelectorAll('input').length, 0);
  registryState.value = 'all';
  registryState.dispatch('change');
  registrySearch.value = '';
  registrySearch.dispatch('input');
  reader.control('share-registry-clear-selection').click();
  for (const checkbox of reader.control('share-registry-choices').querySelectorAll('input')) {
    checkbox.checked = true;
    checkbox.dispatch('change');
  }
  const bulkDeactivate = reader.control('share-registry-bulk-deactivate');
  bulkDeactivate.click();
  assert.equal(bulkDeactivate.textContent, '确认批量停用');
  assert.match(reader.control('share-registry-status').textContent,
    /再次确认仅在本机停用.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);
  bulkDeactivate.click();
  assert.equal(JSON.parse(storage.get(registryKey)).entries.every(entry => entry.inactive), true,
    JSON.stringify(JSON.parse(storage.get(registryKey)).entries.map(entry => ({ name: entry.name, inactive: entry.inactive }))));
  assert.match(reader.control('share-registry-status').textContent,
    /已仅在本机停用.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);
  registryState.value = 'inactive';
  registryState.dispatch('change');
  selectAll.click();
  const bulkActivate = reader.control('share-registry-bulk-activate');
  bulkActivate.click();
  bulkActivate.click();
  assert.equal(JSON.parse(storage.get(registryKey)).entries.every(entry => !entry.inactive), true);
  registryState.value = 'all';
  registryState.dispatch('change');
  reader.control('share-registry-clear-selection').click();
  selectAll.click();
  bulkDelete.click();
  assert.equal(bulkDelete.textContent, '确认批量删除所选');
  assert.match(reader.control('share-registry-status').textContent,
    /再次确认仅从本机删除.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);
  assert.equal(JSON.parse(storage.get(registryKey)).entries.length, 2);
  registryPanel.dispatch('keydown', { key: 'Escape' });
  assert.match(reader.control('share-registry-status').textContent, /已取消本机确认操作/);
  assert.equal(JSON.parse(storage.get(registryKey)).entries.length, 2);
  selectAll.click();
  bulkDelete.click();
  bulkDelete.click();
  assert.deepEqual(JSON.parse(storage.get(registryKey)).entries, []);
  assert.match(reader.control('share-registry-status').textContent,
    /已仅从本机删除 2 个分享码.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);

  const other = trendDownloads({ localStorage });
  const otherBox = sourceRows(other, ['private-source']);
  other.api.update(otherBox, [{ id: 'private-source', group: '工作组' }], { user: 'bob' });
  assert.deepEqual(other.body.querySelector('[data-source-card-read="share-registry-list"]').children.map(option => option.value), ['']);
});

test('share registry batch rename previews conflicts and rechecks selection and storage before commit', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['rename-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'rename-source', group: '组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  let registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  reader.control('share-template-create').click();
  const code = reader.control('share-template-code').value;
  const key = 'subhub.report-share-registry.v1.11ht1wn';
  const entries = ['Alpha', 'Beta', 'Outside'].map((name, index) => ({ name, source: 'sent', code,
    saved_at_utc: `2026-12-1${index + 1}T00:00:00.000Z`, inactive: false }));
  storage.set(key, JSON.stringify({ schema: 'subhub.report-share-registry.v1', entries }));
  control('refresh').click();
  control('search').value = 'Alpha Beta';
  control('search-mode').value = 'any';
  control('search-mode').dispatch('change');
  control('select-all').click();
  control('search').value = 'Outside';
  control('search').dispatch('input');
  assert.match(control('selection-status').textContent, /已选 2 项/);

  control('rename-prefix').value = 'Team-';
  control('rename-prefix').dispatch('input');
  control('rename-start').value = '1';
  control('rename-start').dispatch('input');
  const preview = control('rename-preview');
  preview.click();
  assert.equal(control('rename-rows').children.length, 2);
  assert.match(control('rename-rows').textContent, /Alpha → Team-1.*Beta → Team-2/);
  assert.equal(view.document.activeElement, control('rename-confirm'));
  const external = JSON.parse(storage.get(key));
  external.entries[2].name = 'Team-2';
  storage.set(key, JSON.stringify(external));
  control('rename-confirm').click();
  assert.deepEqual(JSON.parse(storage.get(key)).entries.map(entry => entry.name), ['Alpha', 'Beta', 'Team-2']);
  assert.match(control('status').textContent, /其他标签页更新/);

  control('refresh').click();
  control('rename-prefix').value = 'Team-';
  control('rename-start').value = '1';
  control('rename-prefix').dispatch('input');
  preview.click();
  assert.match(control('rename-rows').textContent, /重名/);
  assert.equal(control('rename-confirm').disabled, true);
  control('rename-cancel').click();
  assert.match(control('rename-status').textContent, /已取消.*备注未更改/);

  control('rename-prefix').value = 'Shift-';
  control('rename-start').value = '1';
  control('rename-start').dispatch('input');
  preview.click();
  control('rename-confirm').click();
  const renamed = JSON.parse(storage.get(key)).entries;
  assert.deepEqual(renamed.map(entry => entry.name), ['Shift-1', 'Shift-2', 'Team-2']);
  assert.ok(renamed.every((entry, index) => entry.code === code && entry.saved_at_utc === entries[index].saved_at_utc));
  assert.match(control('rename-status').textContent, /没有更改分享码、收录时间或远端副本/);
});

test('comparison history saves bounded per-account summaries and compares stored health snapshots after reload', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-source']);
  const reader = trendReader(view);
  const now = Date.parse('2026-12-15T00:00:00.000Z');
  const update = (source, time) => view.api.update(box, [source], { user: 'alice', now: time });
  update({ id: 'private-source', group: '工作组', last_sync: now }, now);
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const historyName = reader.control('comparison-history-name');
  historyName.value = '健康基准';
  historyName.dispatch('input');
  reader.control('comparison-history-save').click();

  update({ id: 'private-source', group: '工作组', last_sync: now, traffic: { total: 100, upload: 100, download: 0 } }, now + 60000);
  const laterHistoryName = reader.control('comparison-history-name');
  laterHistoryName.value = '配额耗尽';
  laterHistoryName.dispatch('input');
  reader.control('comparison-history-save').click();
  const historyKey = `subhub.group-health-comparison-history.v1.${accountKey('alice')}`;
  assert.ok(storage.has(historyKey), reader.control('comparison-history-status').textContent);
  let saved = JSON.parse(storage.get(historyKey));
  assert.equal(saved.schema, 'subhub.group-health-comparison-history.v1');
  assert.equal(saved.entries.length, 2);
  assert.deepEqual(saved.entries.map(entry => entry.name), ['健康基准', '配额耗尽']);
  assert.equal(saved.entries[0].groups[0].current.health_percent, 100);
  assert.equal(saved.entries[1].groups[0].current.health_percent, 0);
  assert.doesNotMatch(JSON.stringify(saved), /private-source|private-account/);
  assert.match(JSON.stringify(saved), /工作组/);

  const restored = trendDownloads({ localStorage });
  const restoredBox = sourceRows(restored, ['private-source']);
  restored.api.update(restoredBox, [{ id: 'private-source', group: '工作组' }], { user: 'alice' });
  const history = restored.body.querySelector('.source-card-comparison-history');
  const select = kind => history.querySelector(`[data-source-card-read="comparison-history-${kind}"]`);
  assert.deepEqual(select('list').children.map(option => option.value), ['', '健康基准', '配额耗尽']);
  assert.equal(history.querySelector('summary').textContent, '对比历史 · 2/8');
  assert.equal(select('baseline').value, '健康基准');
  assert.equal(select('target').value, '配额耗尽');
  select('compare').click();
  assert.match(select('result').textContent, /工作组.*100%.*0%.*健康率 -100 个百分点/);
  assert.match(select('status').textContent, /已比较“健康基准”与“配额耗尽”/);
  select('clear').click();
  assert.match(select('status').textContent, /再次确认清空/);
  history.dispatch('keydown', { key: 'Escape' });
  assert.equal(restored.document.activeElement, select('clear'));
  assert.match(select('status').textContent, /已取消删除/);

  const isolated = trendDownloads({ localStorage });
  const isolatedBox = sourceRows(isolated, ['private-source']);
  isolated.api.update(isolatedBox, [{ id: 'private-source', group: '工作组' }], { user: 'bob' });
  assert.deepEqual(isolated.body.querySelector('[data-source-card-read="comparison-history-list"]').children.map(option => option.value), ['']);

  saved.entries[0].groups[0].current.health_percent = 101;
  storage.set(historyKey, JSON.stringify(saved));
  const corrupt = trendDownloads({ localStorage });
  const corruptBox = sourceRows(corrupt, ['private-source']);
  corrupt.api.update(corruptBox, [{ id: 'private-source', group: '工作组' }], { user: 'alice' });
  assert.deepEqual(corrupt.body.querySelector('[data-source-card-read="comparison-history-list"]').children.map(option => option.value), ['']);
  assert.match(corrupt.body.querySelector('.source-card-comparison-history').textContent, /不可用/);
  assert.equal(storage.get(historyKey), JSON.stringify(saved));
});

test('health summary snapshot codes require review, omit private identifiers, and import only after preview and naming', async () => {
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const sender = trendDownloads({ localStorage });
  const senderBox = sourceRows(sender, ['private-source-id']);
  const senderReader = trendReader(sender);
  const observed = Date.parse('2026-12-01T00:00:00.000Z');
  sender.api.update(senderBox, [{ id: 'private-source-id', name: 'private-name', group: '敏感组名', last_sync: observed,
    url: 'https://secret.example/path' }], { user: 'private-account', now: observed });
  sender.button('json').click();
  await senderReader.read(sender.files[0].blob);
  const historyName = senderReader.control('comparison-history-name');
  historyName.value = '出发前健康';
  historyName.dispatch('input');
  senderReader.control('comparison-history-save').click();
  const review = senderReader.control('snapshot-review');
  const generate = senderReader.control('snapshot-generate');
  const codeField = senderReader.control('snapshot-output');
  assert.equal(generate.disabled, true);
  review.checked = true;
  review.dispatch('change');
  generate.click();
  const code = codeField.value;
  assert.ok(code.startsWith('subhub-health-snapshot.v1:'));
  assert.ok(code.length <= 48 * 1024);
  assert.doesNotMatch(code, /private-source-id|private-name|private-account|secret\.example|出发前健康/);
  const payload = JSON.parse(decodeURIComponent(code.slice('subhub-health-snapshot.v1:'.length)));
  assert.equal(payload.schema, 'subhub.group-health-snapshot.v1');
  assert.equal(payload.observed_at_utc, new Date(observed).toISOString());
  assert.equal(payload.groups[0].group, '敏感组名');
  review.checked = false;
  review.dispatch('change');
  assert.equal(codeField.value, '');
  assert.equal(senderReader.control('snapshot-copy').disabled, true);

  const receiver = trendDownloads({ localStorage });
  const receiverBox = sourceRows(receiver, ['private-source-id']);
  const receiverReader = trendReader(receiver);
  receiver.api.update(receiverBox, [{ id: 'private-source-id', group: '本地组' }], { user: 'bob' });
  const receivedCode = receiverReader.control('snapshot-input');
  const preview = receiverReader.control('snapshot-preview');
  const previewResult = receiverReader.control('snapshot-preview-result');
  const save = receiverReader.control('snapshot-import');
  const name = receiverReader.control('snapshot-name');
  assert.equal(previewResult.tabIndex, -1);
  receivedCode.value = code;
  receivedCode.dispatch('input');
  preview.click();
  assert.match(receiverReader.control('snapshot-preview-result').textContent, /敏感组名.*100%/);
  assert.equal(previewResult.tabIndex, 0);
  assert.match(receiverReader.control('snapshot-status').textContent, /请核对组名、观察时间和健康计数/);
  assert.equal(save.disabled, true);
  name.value = '收到的基准';
  name.dispatch('input');
  assert.equal(save.disabled, false);
  const key = `subhub.group-health-comparison-history.v1.${accountKey('bob')}`;
  assert.equal(storage.has(key), false);

  receivedCode.value = `${code}x`;
  receivedCode.dispatch('input');
  assert.equal(previewResult.tabIndex, -1);
  assert.equal(save.disabled, true);
  save.click();
  assert.equal(storage.has(key), false);
  receivedCode.value = code;
  receivedCode.dispatch('input');
  preview.click();
  save.click();
  const saved = JSON.parse(storage.get(key));
  assert.deepEqual(saved.entries.map(entry => entry.name), ['收到的基准']);
  assert.deepEqual(saved.entries[0].groups[0], payload.groups[0]);
  assert.doesNotMatch(JSON.stringify(saved), /private-source-id|private-account|private-name|secret\.example/);

  const forged = { ...payload, groups: [{ ...payload.groups[0], current: { ...payload.groups[0].current, health_percent: 101 } }] };
  receivedCode.value = `subhub-health-snapshot.v1:${encodeURIComponent(JSON.stringify(forged))}`;
  receivedCode.dispatch('input');
  preview.click();
  assert.match(receiverReader.control('snapshot-status').textContent, /无效/);
  assert.equal(storage.get(key), JSON.stringify(saved));
  receivedCode.value = 'x'.repeat(48 * 1024 + 1);
  receivedCode.dispatch('input');
  preview.click();
  assert.match(receiverReader.control('snapshot-status').textContent, /超过 48 KiB/);
  assert.equal(storage.get(key), JSON.stringify(saved));
});

test('saved health trends filter by UTC observation window and preserve gaps for missing assessments', async () => {
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const observedTimes = ['2026-10-01T00:00:00.000Z', '2026-10-20T00:00:00.000Z', '2026-11-01T00:00:00.000Z'];
  const values = [
    { status: '已评估', healthy_sources: 4, assessed_sources: 4, unknown_sources: 0, health_percent: 100 },
    null,
    { status: '已评估', healthy_sources: 1, assessed_sources: 3, unknown_sources: 3, health_percent: 33 },
  ];
  const entries = observedTimes.map((observed_at_utc, index) => {
    const meta = { window: '分享摘要快照', sample_index: 1, observed_at_utc };
    const current = values[index];
    return { name: `健康记录${index + 1}`, saved_at_utc: observed_at_utc, template: 'full', file: { format: 'json', ...meta },
      current: meta, omitted_groups: 0, groups: [{ group: '=危险组', group_type: '自动', status: current?.status || '缺测', current }] };
  });
  const historyKey = `subhub.group-health-comparison-history.v1.${accountKey('alice')}`;
  const storage = new Map([[historyKey,
    JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries })]]);
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-source-id']);
  view.api.update(box, [{ id: 'private-source-id', group: '当前组' }], { user: 'alice' });
  const select = kind => view.body.querySelector(`[data-source-card-read="history-trend-${kind}"]`);
  const summary = view.body.querySelector('[data-source-card-read="history-trend-summary"]');
  const chart = view.body.querySelector('.source-card-history-trend').querySelector('figure');
  const rows = view.body.querySelector('[data-source-card-read="history-trend-rows"]');
  assert.equal(select('group').value, '自动:=危险组');
  assert.match(summary.textContent, /2\/3 份有已评估数据.*首尾健康率变化 -67 个百分点/);
  assert.equal(rows.children.length, 3);
  assert.match(rows.children[1].textContent, /缺测/);
  assert.match(rows.children[2].textContent, /3\/6（50%）/);
  const path = chart.querySelector('.source-card-trend-line');
  assert.match(path.getAttribute('d'), /^M .* M /);
  assert.doesNotMatch(path.getAttribute('d'), / L /);
  select('window').value = '7';
  select('window').dispatch('change');
  assert.equal(rows.children.length, 1);
  assert.match(summary.textContent, /1\/1 份有已评估数据/);
  select('window').value = '0';
  select('window').dispatch('change');
  assert.equal(rows.children.length, 3);
  const metric = select('metric');
  metric.value = 'coverage';
  metric.dispatch('change');
  assert.match(summary.textContent, /2\/3 份有可计算来源评估覆盖率/);
  assert.match(view.body.querySelector('[data-source-card-read="history-trend-statistics"]').textContent, /最小 50% · 最大 100% · 平均 75% · 中位 75%/);
  const stateFilter = select('state-filter');
  const minimum = select('minimum-percent');
  const maximum = select('maximum-percent');
  stateFilter.value = '缺测';
  stateFilter.dispatch('change');
  assert.equal(rows.children.length, 1);
  assert.match(rows.children[0].textContent, /缺测/);
  assert.match(summary.textContent, /分析排除 2\/3/);
  assert.equal(chart.querySelector('svg'), null);
  assert.match(chart.querySelector('figcaption').textContent, /无可绘制/);
  assert.equal(select('export-json').disabled, false);
  select('export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-history-trend.v4');
  assert.deepEqual(report.filters, { coverage_state: '缺测', minimum_percent: null, maximum_percent: null,
    sample_limit: 'all', from_date_utc: null, to_date_utc: null, template: 'all' });
  assert.deepEqual(report.group, { name: '=危险组', type: '自动' });
  assert.deepEqual(report.rows.map(row => [row.coverage_state, row.metric_value]), [['缺测', null]]);
  assert.deepEqual(report.summary, {
    sample_count: 1, metric_samples: 0, sample_limit: 'all', date_template_sample_count: 3, excluded_by_sample_limit: 0,
    window_sample_count: 3, excluded_by_analysis_filters: 2,
    excluded_by_date_template_filters: 0, excluded_outside_window: 0,
    window_status_counts: { '已评估': 2, '缺测': 1 },
    evaluated_snapshots: 0, pending_snapshots: 0, missing_snapshots: 1, unobserved_snapshots: 0,
    minimum_percent: null, maximum_percent: null, mean_percent: null, median_percent: null,
    lower_quartile_percent: null, upper_quartile_percent: null, interquartile_range_percent: null,
    population_standard_deviation_percent: null, first_percent: null, last_percent: null,
    change_percentage_points: null, slope_percentage_points_per_day: null, direction: 'insufficient',
    theil_sen_slope_percentage_points_per_day: null, theil_sen_slope_mad_percentage_points_per_day: null,
    theil_sen_pair_count: 0, theil_sen_direction: 'insufficient',
    observed_change_intervals: 0, improving_intervals: 0, declining_intervals: 0, flat_intervals: 0,
    largest_increase_percentage_points: null, largest_decrease_percentage_points: null,
    average_observed_change_percentage_points_per_interval_day: null,
    mean_interval_hours: null, maximum_interval_hours: null, status_counts: { '缺测': 1 },
  });
  assert.doesNotMatch(JSON.stringify(report), /健康记录|private-source-id|alice/);
  select('export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^schema,version,group_name,group_type,metric,window_days,window_definition,coverage_definition,retained_snapshots,excluded_unknown_time_snapshots,filters_json,summary_json,sample_index,observed_at_utc,coverage_state,healthy_sources,assessed_sources,unknown_sources,health_percent,coverage_percent,metric_value\r\n/);
  assert.match(csv, /来源评估覆盖率 = 已评估来源数/);
  assert.match(csv, /"'=危险组","自动","coverage"/);
  assert.doesNotMatch(csv, /健康记录|private-source-id|alice/);
  assert.match(csv, /"\{""sample_limit"":""all"",""coverage_state"":""缺测"",""minimum_percent"":null,""maximum_percent"":null,""from_date_utc"":null,""to_date_utc"":null,""template"":""all""\}"/);
  stateFilter.value = '已评估';
  minimum.value = '60';
  maximum.value = '100';
  stateFilter.dispatch('change');
  minimum.dispatch('input');
  assert.deepEqual(rows.children.map(row => row.textContent.includes('100')), [true]);
  assert.equal(select('filter-reset').disabled, false);
  select('filter-reset').click();
  assert.equal(stateFilter.value, 'all');
  assert.equal(minimum.value, '');
  assert.equal(rows.children.length, 3);
  assert.ok(chart.querySelector('svg'));
  select('export-json').click();
  const unfilteredReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(unfilteredReport.summary, {
    sample_count: 3, metric_samples: 2, sample_limit: 'all', date_template_sample_count: 3, excluded_by_sample_limit: 0,
    window_sample_count: 3, excluded_by_analysis_filters: 0,
    excluded_by_date_template_filters: 0, excluded_outside_window: 0,
    window_status_counts: { '已评估': 2, '缺测': 1 },
    evaluated_snapshots: 2, pending_snapshots: 0, missing_snapshots: 1, unobserved_snapshots: 0,
    minimum_percent: 50, maximum_percent: 100, mean_percent: 75, median_percent: 75,
    lower_quartile_percent: 62.5, upper_quartile_percent: 87.5, interquartile_range_percent: 25,
    population_standard_deviation_percent: 25, first_percent: 100, last_percent: 50,
    change_percentage_points: -50, slope_percentage_points_per_day: -1.613, direction: 'declining',
    theil_sen_slope_percentage_points_per_day: -1.613, theil_sen_slope_mad_percentage_points_per_day: 0,
    theil_sen_pair_count: 1, theil_sen_direction: 'declining',
    observed_change_intervals: 1, improving_intervals: 0, declining_intervals: 1, flat_intervals: 0,
    largest_increase_percentage_points: null, largest_decrease_percentage_points: -50,
    average_observed_change_percentage_points_per_interval_day: -1.613,
    mean_interval_hours: 372, maximum_interval_hours: 456, status_counts: { '已评估': 2, '缺测': 1 },
  });
  const changedHistory = JSON.parse(storage.get(historyKey));
  changedHistory.entries[0].name = '另一历史名称';
  storage.set(historyKey, JSON.stringify(changedHistory));
  const downloadsBeforeStaleExport = view.files.length;
  select('export-json').click();
  assert.equal(view.files.length, downloadsBeforeStaleExport);
  assert.match(select('export-status').textContent, /本机历史已变化.*取消旧趋势下载/);
});

test('health trend chart scales UTC spacing and preserves null gaps without changing exported samples', () => {
  const evaluated = (percent, assessed = 100) => ({ status: '已评估', healthy_sources: Math.round(percent * assessed / 100),
    assessed_sources: assessed, unknown_sources: 0, health_percent: percent });
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 4, health_percent: null };
  const times = ['2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z',
    '2026-12-06T00:00:00.000Z', '2026-12-11T00:00:00.000Z'];
  const values = [evaluated(20), evaluated(80), pending, evaluated(40)];
  const entries = times.map((time, index) => savedHealthEntry(`私有历史${index}`, time,
    [{ group: '时间轴组', group_type: '自动', status: values[index].status, current: values[index] }]));
  const { view, control } = healthManagementFixture(entries);
  const group = control('history-trend-group');
  group.value = '自动:时间轴组';
  group.dispatch('change');
  const chart = view.body.querySelector('.source-card-history-trend').querySelector('figure');
  const svg = chart.querySelector('svg');
  assert.match(chart.querySelector('figcaption').textContent, /UTC 观察时刻线性缩放/);
  assert.match(svg.getAttribute('aria-label'), /2026-12-01.*2026-12-11/);
  assert.equal(svg.querySelector('.source-card-trend-line').getAttribute('d'), 'M 30.0 45.2 L 51.8 18.8 M 248.0 36.4');
  assert.equal(control('history-trend-rows').children.length, 4);
});

test('saved pending health observations retain tables and exports without an empty health chart', () => {
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 4, health_percent: null };
  const entries = [1, 2].map(index => savedHealthEntry(`待评估记录${index}`, `2026-12-0${index}T00:00:00.000Z`,
    [{ group: '待评估组', group_type: '自动', status: '待评估', current: pending }]));
  const { view, control } = healthManagementFixture(entries);
  control('history-trend-group').value = '自动:待评估组';
  control('history-trend-group').dispatch('change');
  const chart = view.body.querySelector('.source-card-history-trend').querySelector('figure');
  assert.equal(chart.querySelector('svg'), null);
  assert.match(chart.querySelector('figcaption').textContent, /无可绘制的健康率/);
  assert.equal(control('history-trend-rows').children.length, 2);
  assert.equal(control('history-trend-export-json').disabled, false);
  control('history-trend-metric').value = 'coverage';
  control('history-trend-metric').dispatch('change');
  assert.ok(chart.querySelector('svg'));
  assert.equal(chart.querySelectorAll('circle').length, 2);
});

test('health trend marks robust statistical anomalies only after five distinct evaluated observations', async () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const at = index => new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString();
  const entries = [50, 51, 49, 50, 100].map((percent, index) => savedHealthEntry(`异常样本${index}`, at(index), [
    { group: '异常组', group_type: '自动', status: '已评估', current: measured(percent) },
  ]));
  const full = healthManagementFixture(entries);
  full.control('history-trend-group').value = '自动:异常组';
  full.control('history-trend-group').dispatch('change');
  const markerStatus = full.control('history-trend-anomaly-status');
  assert.match(markerStatus.textContent, /统计异常偏离 · 1 点 · 5\/5 个不同 UTC 时刻.*修正 MAD 分数.*不是服务事故或告警/);
  assert.match(markerStatus.textContent, /绝对偏差至少 5 个百分点和标准分至少 3\.5/);
  const plottedAnomalies = full.view.body.querySelectorAll('.source-card-trend-anomaly-point');
  assert.equal(plottedAnomalies.length, 1);
  assert.match(plottedAnomalies[0].children.find(child => child.tagName === 'TITLE').textContent,
    /偏离中位数 \+50 个百分点.*修正 MAD 分数 33\.73（需至少 3\.5）/);
  const anomalyBadge = full.control('history-trend-rows').querySelector('.source-card-history-anomaly-badge');
  assert.match(anomalyBadge.textContent, /距中位数 50 个百分点（需至少 5），修正 MAD 分数 33\.73/);
  const locate = full.control('history-trend-anomaly-next');
  assert.equal(locate.disabled, false);
  locate.click();
  assert.equal(full.control('history-trend-rows').parentNode.parentNode.open, true);
  assert.equal(full.view.document.activeElement.dataset.healthTrendAnomaly, 'true');
  assert.match(markerStatus.textContent, /已定位第 1\/1 个统计偏离样本/);
  full.control('history-trend-export-json').click();
  const report = JSON.parse(await full.view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-history-trend.v4');
  assert.ok(report.rows.every(row => !Object.hasOwn(row, 'anomaly') && !Object.hasOwn(row, 'anomaly_explanation')),
    'transient UI outlier labels and explanations must not silently change the exported v4 schema');

  const duplicatesAndMissing = [50, 51, 100].map((percent, index) => savedHealthEntry(`重复样本${index}`,
    at(index), [{ group: '重复组', group_type: '自动', status: '已评估', current: measured(percent) }]));
  duplicatesAndMissing.push(savedHealthEntry('同刻异常副本', at(2), [
    { group: '重复组', group_type: '自动', status: '已评估', current: measured(100) },
  ]));
  duplicatesAndMissing.push(savedHealthEntry('待评估', at(3), [
    { group: '重复组', group_type: '自动', status: '待评估',
      current: { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 1, health_percent: null } },
  ]));
  duplicatesAndMissing.push(savedHealthEntry('缺测', at(4), [
    { group: '重复组', group_type: '自动', status: '缺测', current: null },
  ]));
  const small = healthManagementFixture(duplicatesAndMissing);
  small.control('history-trend-group').value = '自动:重复组';
  small.control('history-trend-group').dispatch('change');
  assert.match(small.control('history-trend-anomaly-status').textContent, /0 点 · 3\/5 个不同 UTC 时刻.*至少需要 5 个不同 UTC 时刻/);
  assert.equal(small.view.body.querySelectorAll('.source-card-trend-anomaly-point').length, 0);
  assert.equal(small.control('history-trend-anomaly-next').disabled, true);
  assert.equal(small.control('history-trend-rows').children.length, 6);
});

test('health anomaly thresholds validate, persist per account and leave trend v4 exports unchanged', async () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const entries = [50, 51, 49, 50, 100].map((percent, index) => savedHealthEntry(`配置样本${index}`,
    new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString(), [
      { group: '可配异常组', group_type: '自动', status: '已评估', current: measured(percent) },
    ]));
  const historyKey = 'subhub.group-health-comparison-history.v1.11ht1wn';
  const settingsKey = `${historyKey}.anomaly-settings.v1`;
  const corruptSettings = JSON.stringify({ schema: 'subhub.group-health-history-anomaly-settings.v1',
    settings: { minimumSamples: 2, minimumDeviation: 5, modifiedMadScore: 3.5, iqrMultiplier: 1.5, unsafe: true } });
  const fixture = healthManagementFixture(entries, [], { extraStorage: [[settingsKey, corruptSettings]] });
  const control = fixture.control;
  control('history-trend-group').value = '自动:可配异常组';
  control('history-trend-group').dispatch('change');
  const deviation = control('history-trend-anomaly-minimum-deviation');
  const sampleCount = control('history-trend-anomaly-minimum-samples');
  const save = control('history-trend-anomaly-save');
  const reset = control('history-trend-anomaly-reset');
  const settingsStatus = control('history-trend-anomaly-settings-status');
  assert.match(settingsStatus.textContent, /存档无效.*安全默认值/);
  assert.equal(deviation.value, '5');
  sampleCount.value = '2';
  sampleCount.dispatch('input');
  assert.equal(sampleCount.attributes['aria-invalid'], 'true');
  assert.equal(save.disabled, true);
  assert.equal(fixture.storage.get(settingsKey), corruptSettings, 'invalid drafts do not replace a corrupt record');

  reset.click();
  assert.match(settingsStatus.textContent, /恢复并保存默认/);
  assert.equal(JSON.parse(fixture.storage.get(settingsKey)).settings.minimumSamples, 5);
  assert.match(control('history-trend-anomaly-status').textContent, /统计异常偏离 · 1 点/);

  deviation.value = '51';
  deviation.dispatch('input');
  assert.equal(save.disabled, false);
  save.click();
  assert.equal(JSON.parse(fixture.storage.get(settingsKey)).settings.minimumDeviation, 51);
  assert.match(control('history-trend-anomaly-status').textContent, /统计异常偏离 · 0 点/);
  assert.match(control('history-trend-anomaly-status').textContent, /偏离中位数至少 51 个百分点/);

  control('history-trend-export-json').click();
  const report = JSON.parse(await fixture.view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-history-trend.v4');
  assert.doesNotMatch(JSON.stringify(report), /anomaly-settings|minimumDeviation|modifiedMadScore|iqrMultiplier/);

  fixture.switchUser('bob');
  assert.equal(control('history-trend-anomaly-minimum-deviation').value, '5', 'another account starts with its own defaults');
  fixture.switchUser('alice');
  assert.equal(control('history-trend-anomaly-minimum-deviation').value, '51', 'saved thresholds return only with their account');

  const activeDeviation = control('history-trend-anomaly-minimum-deviation');
  const activeSettingsStatus = control('history-trend-anomaly-settings-status');
  activeDeviation.value = '52';
  activeDeviation.dispatch('input');
  const draftMessage = activeSettingsStatus.textContent;
  control('history-trend-group').dispatch('change');
  assert.equal(activeSettingsStatus.textContent, draftMessage, 'trend redraw preserves draft feedback');
  const external = JSON.stringify({ schema: 'subhub.group-health-history-anomaly-settings.v1',
    settings: { minimumSamples: 5, minimumDeviation: 8, modifiedMadScore: 3.5, iqrMultiplier: 1.5 } });
  fixture.storage.set(settingsKey, external);
  control('history-trend-anomaly-save').click();
  assert.match(activeSettingsStatus.textContent, /其它标签页更改阈值.*未覆盖/);
  assert.equal(activeDeviation.value, '8', 'conflict reloads the external value instead of applying the draft');
  assert.equal(fixture.storage.get(settingsKey), external);
});

test('health anomaly templates load drafts, persist per account and protect cross-tab edits', () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const entries = [50, 51, 49, 50, 100].map((percent, index) => savedHealthEntry(`模板样本${index}`,
    new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString(), [
      { group: '模板异常组', group_type: '自动', status: '已评估', current: measured(percent) },
    ]));
  const fixture = healthManagementFixture(entries);
  const control = fixture.control;
  const settingsKey = `${fixture.historyKey}.anomaly-settings.v1`;
  const templatesKey = `${settingsKey}.templates.v1`;
  const versionsKey = `${templatesKey}.versions.v1`;
  control('history-trend-group').value = '自动:模板异常组';
  control('history-trend-group').dispatch('change');
  const picker = control('history-trend-anomaly-template');
  const name = control('history-trend-anomaly-template-name');
  const saveTemplate = control('history-trend-anomaly-template-save');
  const applyTemplate = control('history-trend-anomaly-template-apply');
  const deleteTemplate = control('history-trend-anomaly-template-delete');
  const sampleCount = control('history-trend-anomaly-minimum-samples');
  const deviation = control('history-trend-anomaly-minimum-deviation');
  const saveSettings = control('history-trend-anomaly-save');
  assert.deepEqual(picker.children.map(option => option.value), [
    'builtin:balanced', 'builtin:sensitive', 'builtin:conservative',
  ]);

  picker.value = 'builtin:sensitive';
  picker.dispatch('change');
  applyTemplate.click();
  assert.deepEqual([sampleCount.value, deviation.value,
    control('history-trend-anomaly-mad-score').value, control('history-trend-anomaly-iqr-multiplier').value],
  ['3', '3', '3', '1.2']);
  assert.equal(fixture.storage.has(settingsKey), false, 'applying a template only updates the draft');
  assert.equal(saveSettings.disabled, false);
  saveSettings.click();
  assert.equal(JSON.parse(fixture.storage.get(settingsKey)).settings.minimumSamples, 3);

  deviation.value = '9';
  deviation.dispatch('input');
  name.value = '值班标准';
  name.dispatch('input');
  assert.equal(saveTemplate.disabled, false);
  saveTemplate.click();
  const saved = JSON.parse(fixture.storage.get(templatesKey));
  assert.equal(saved.schema, 'subhub.group-health-history-anomaly-templates.v1');
  assert.deepEqual(saved.entries, [{ name: '值班标准', settings: {
    minimumSamples: 3, minimumDeviation: 9, modifiedMadScore: 3, iqrMultiplier: 1.2,
  } }]);
  assert.doesNotMatch(fixture.storage.get(templatesKey), /management-private-source|alice|模板异常组/);

  fixture.switchUser('bob');
  assert.deepEqual(control('history-trend-anomaly-template').children.map(option => option.value), [
    'builtin:balanced', 'builtin:sensitive', 'builtin:conservative',
  ], 'another account gets built-ins but not Alice’s custom template');
  fixture.switchUser('alice');
  assert.equal(control('history-trend-anomaly-template').children.some(option => option.value === 'custom:值班标准'), true);
  const alicePicker = control('history-trend-anomaly-template');
  const aliceDeviation = control('history-trend-anomaly-minimum-deviation');
  const aliceSampleCount = control('history-trend-anomaly-minimum-samples');
  const aliceApplyTemplate = control('history-trend-anomaly-template-apply');
  const aliceSaveSettings = control('history-trend-anomaly-save');
  const aliceDeleteTemplate = control('history-trend-anomaly-template-delete');
  alicePicker.value = 'custom:值班标准';
  alicePicker.dispatch('change');
  aliceDeviation.value = '4';
  aliceDeviation.dispatch('input');
  aliceApplyTemplate.click();
  assert.deepEqual([aliceSampleCount.value, aliceDeviation.value], ['3', '9']);
  assert.equal(JSON.parse(fixture.storage.get(settingsKey)).settings.minimumDeviation, 3,
    'loading a custom template does not apply or save the draft');
  aliceSaveSettings.click();
  assert.equal(JSON.parse(fixture.storage.get(settingsKey)).settings.minimumDeviation, 9);

  aliceDeleteTemplate.click();
  assert.match(aliceDeleteTemplate.textContent, /确认删除/);
  aliceDeleteTemplate.click();
  assert.deepEqual(JSON.parse(fixture.storage.get(templatesKey)).entries, []);
  const history = JSON.parse(fixture.storage.get(versionsKey));
  assert.equal(history.schema, 'subhub.group-health-history-anomaly-template-versions.v1');
  assert.equal(history.entries[0].name, '值班标准');
  assert.equal(history.entries[0].settings.minimumDeviation, 9);
  const versionName = control('history-trend-anomaly-template-version-name');
  const versionPicker = control('history-trend-anomaly-template-version');
  const compareVersion = control('history-trend-anomaly-template-version-compare');
  const restoreVersion = control('history-trend-anomaly-template-version-restore');
  const versionPreview = control('history-trend-anomaly-template-version-preview');
  assert.equal(versionPreview.tabIndex, -1, 'an unreviewed version hint is not a tab stop');
  versionName.value = '值班标准';
  versionName.dispatch('change');
  assert.equal(versionPicker.children.length, 2);
  assert.equal(versionName.value, '值班标准');
  versionPicker.value = versionPicker.children[1].value;
  versionPicker.dispatch('change');
  assert.notEqual(versionPicker.value, '');
  assert.equal(compareVersion.disabled, false);
  compareVersion.click();
  assert.equal(versionPreview.tabIndex, 0, 'a populated comparison becomes a tab stop');
  assert.equal(fixture.view.document.activeElement, versionPreview, 'the comparison retains focus on its result');
  assert.match(versionPreview.textContent, /当前已无“值班标准”模板；恢复将重新创建/);
  assert.equal(restoreVersion.disabled, false);
  restoreVersion.click();
  assert.match(restoreVersion.textContent, /确认恢复/);
  assert.deepEqual(JSON.parse(fixture.storage.get(templatesKey)).entries, [], 'restore waits for its second confirmation');
  restoreVersion.click();
  assert.equal(JSON.parse(fixture.storage.get(templatesKey)).entries[0].settings.minimumDeviation, 9);
  assert.match(control('history-trend-anomaly-template-status').textContent, /仍需载入草稿并保存/);
  aliceDeleteTemplate.click();
  aliceDeleteTemplate.click();
  assert.deepEqual(JSON.parse(fixture.storage.get(templatesKey)).entries, []);
  const writesBeforeConflict = fixture.writes.filter(key => key === templatesKey).length;
  const external = JSON.stringify({ schema: 'subhub.group-health-history-anomaly-templates.v1', entries: [{
    name: '外部规则', settings: { minimumSamples: 8, minimumDeviation: 8, modifiedMadScore: 4, iqrMultiplier: 2 },
  }] });
  fixture.storage.set(templatesKey, external);
  const aliceName = control('history-trend-anomaly-template-name');
  const aliceSaveTemplate = control('history-trend-anomaly-template-save');
  aliceName.value = '过期草稿';
  aliceName.dispatch('input');
  aliceSaveTemplate.click();
  assert.equal(fixture.storage.get(templatesKey), external, 'stale template drafts never overwrite a newer tab');
  assert.equal(fixture.writes.filter(key => key === templatesKey).length, writesBeforeConflict);
  assert.match(control('history-trend-anomaly-template-status').textContent, /其他标签页更改/);
  assert.equal(control('history-trend-anomaly-template').children.some(option => option.value === 'custom:外部规则'), true);
});

test('anomaly templates export portable files and import through conflict-safe validated previews', async () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const entries = [50, 51, 49, 50, 100].map((percent, index) => savedHealthEntry(`传输样本${index}`,
    new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString(), [
      { group: '传输组', group_type: '自动', status: '已评估', current: measured(percent) },
    ]));
  const sender = healthManagementFixture(entries);
  const senderControl = sender.control;
  const senderDeviation = senderControl('history-trend-anomaly-minimum-deviation');
  senderDeviation.value = '8';
  senderDeviation.dispatch('input');
  const senderName = senderControl('history-trend-anomaly-template-name');
  senderName.value = '轮值规则';
  senderName.dispatch('input');
  senderControl('history-trend-anomaly-template-save').click();
  senderControl('history-trend-anomaly-template-export').click();
  const exportCode = senderControl('history-trend-anomaly-template-export-code').value;
  const transfer = JSON.parse(exportCode);
  assert.equal(transfer.schema, 'subhub.group-health-history-anomaly-template-transfer.v1');
  assert.deepEqual(transfer.entries, [{ name: '轮值规则', settings: {
    minimumSamples: 5, minimumDeviation: 8, modifiedMadScore: 3.5, iqrMultiplier: 1.5,
  } }]);
  assert.equal(JSON.parse(await sender.view.files.at(-1).blob.text()).entries[0].name, '轮值规则');
  assert.doesNotMatch(exportCode, /传输组|传输样本|alice|management-private-source/);

  const historyKey = sender.historyKey;
  const settingsKey = `${historyKey}.anomaly-settings.v1`;
  const templatesKey = `${settingsKey}.templates.v1`;
  const versionsKey = `${templatesKey}.versions.v1`;
  const existing = { name: '轮值规则', settings: {
    minimumSamples: 5, minimumDeviation: 4, modifiedMadScore: 3, iqrMultiplier: 1.5,
  } };
  const receiver = healthManagementFixture(entries, [], { extraStorage: [[templatesKey,
    JSON.stringify({ schema: 'subhub.group-health-history-anomaly-templates.v1', entries: [existing] })]] });
  const receive = receiver.control;
  const file = receive('history-trend-anomaly-template-file');
  file.files = [{ size: Buffer.byteLength(exportCode), async text() { return exportCode; } }];
  file.dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(receive('history-trend-anomaly-template-import').value, exportCode);

  const input = receive('history-trend-anomaly-template-import');
  const conflict = receive('history-trend-anomaly-template-conflict');
  const preview = receive('history-trend-anomaly-template-preview');
  const previewResult = receive('history-trend-anomaly-template-preview-result');
  const apply = receive('history-trend-anomaly-template-import-apply');
  assert.equal(previewResult.tabIndex, -1);
  preview.click();
  assert.match(receive('history-trend-anomaly-template-preview-result').textContent, /新增 0 · 替换 0 · 保留本机 1/);
  assert.equal(apply.disabled, true);
  assert.equal(previewResult.tabIndex, 0);
  conflict.value = 'replace';
  conflict.dispatch('change');
  assert.equal(previewResult.tabIndex, -1);
  preview.click();
  assert.match(receive('history-trend-anomaly-template-preview-result').textContent, /新增 0 · 替换 1 · 保留本机 0/);
  assert.equal(apply.disabled, false);
  apply.click();
  assert.equal(previewResult.tabIndex, -1);
  assert.equal(JSON.parse(receiver.storage.get(templatesKey)).entries[0].settings.minimumDeviation, 8);
  const importedHistory = JSON.parse(receiver.storage.get(versionsKey));
  assert.equal(importedHistory.entries[0].settings.minimumDeviation, 4,
    'replacing an imported template archives its previous local settings first');
  assert.equal(receive('history-trend-anomaly-minimum-deviation').value, '5',
    'import stores a template without applying its threshold values');
  assert.equal(receiver.storage.has(settingsKey), false);
  assert.match(receive('history-trend-anomaly-template-transfer-status').textContent, /载入为草稿/);
  assert.match(receiver.view.body.querySelector('.source-card-anomaly-template-transfer').textContent,
    /不会授予账号、管理权限或服务端访问/);

  const invalid = { ...transfer, account_id: 'alice' };
  input.value = JSON.stringify(invalid);
  input.dispatch('input');
  preview.click();
  assert.match(receive('history-trend-anomaly-template-transfer-status').textContent, /无效/);
  assert.equal(apply.disabled, true);
  assert.equal(JSON.parse(receiver.storage.get(templatesKey)).entries[0].settings.minimumDeviation, 8);
  assert.equal(receiver.writes.filter(key => key === settingsKey).length, 0);
});

test('anomaly template file reads cannot replace newer pasted input or a later file selection', async () => {
  const fixture = healthManagementFixture([]);
  const control = fixture.control;
  const file = control('history-trend-anomaly-template-file');
  const input = control('history-trend-anomaly-template-import');
  let resolveFirst;
  file.files = [{ size: 12, text: () => new Promise(resolve => { resolveFirst = resolve; }) }];
  file.dispatch('change');
  input.value = '{"manual":"newer"}';
  input.dispatch('input');
  resolveFirst('{"file":"stale"}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, '{"manual":"newer"}', 'typing while a file read is pending invalidates its result');

  let resolveOlder;
  let resolveNewer;
  file.files = [{ size: 11, text: () => new Promise(resolve => { resolveOlder = resolve; }) }];
  file.dispatch('change');
  file.files = [{ size: 12, text: () => new Promise(resolve => { resolveNewer = resolve; }) }];
  file.dispatch('change');
  resolveNewer('{"file":"newer selection"}');
  await new Promise(resolve => setImmediate(resolve));
  resolveOlder('{"file":"older selection"}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, '{"file":"newer selection"}', 'a late earlier file cannot overwrite the latest selection');
  assert.match(control('history-trend-anomaly-template-transfer-status').textContent, /文件已载入编辑区/);
});

test('anomaly sample-count, MAD-score and IQR settings each affect classification', () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const createFixture = values => {
    const entries = values.map((percent, index) => savedHealthEntry(`门槛样本${index}`,
      new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString(), [
        { group: '门槛组', group_type: '自动', status: '已评估', current: measured(percent) },
      ]));
    const fixture = healthManagementFixture(entries);
    fixture.control('history-trend-group').value = '自动:门槛组';
    fixture.control('history-trend-group').dispatch('change');
    return fixture;
  };

  const madFixture = createFixture([50, 51, 49, 50, 60]);
  const madControl = madFixture.control;
  const madScore = madControl('history-trend-anomaly-mad-score');
  const minimumSamples = madControl('history-trend-anomaly-minimum-samples');
  assert.match(madControl('history-trend-anomaly-status').textContent, /统计异常偏离 · 1 点/);
  madScore.value = '7';
  madScore.dispatch('input');
  madControl('history-trend-anomaly-save').click();
  assert.match(madControl('history-trend-anomaly-status').textContent, /统计异常偏离 · 0 点/);
  minimumSamples.value = '6';
  minimumSamples.dispatch('input');
  madControl('history-trend-anomaly-save').click();
  assert.match(madControl('history-trend-anomaly-status').textContent, /至少需要 6 个不同 UTC 时刻/);

  const iqrFixture = createFixture([0, 0, 0, 1, 3]);
  const iqrControl = iqrFixture.control;
  assert.match(iqrControl('history-trend-anomaly-status').textContent, /统计异常偏离 · 1 点/);
  const multiplier = iqrControl('history-trend-anomaly-iqr-multiplier');
  multiplier.value = '3';
  multiplier.dispatch('input');
  iqrControl('history-trend-anomaly-save').click();
  assert.match(iqrControl('history-trend-anomaly-status').textContent, /统计异常偏离 · 0 点/);
});

test('health trend Theil-Sen statistics resist an outlier and exclude equal-time pairs', async () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const outlierEntries = Array.from({ length: 8 }, (_, index) => {
    const date = new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString();
    const percent = index === 7 ? 100 : 20 + index;
    return savedHealthEntry(`稳健历史${index}`, date,
      [{ group: '稳健组', group_type: '自动', status: '已评估', current: measured(percent) }]);
  });
  const outlier = healthManagementFixture(outlierEntries);
  outlier.control('history-trend-group').value = '自动:稳健组';
  outlier.control('history-trend-group').dispatch('change');
  outlier.control('history-trend-export-json').click();
  const robust = JSON.parse(await outlier.view.files.at(-1).blob.text());
  assert.equal(robust.schema, 'subhub.group-health-history-trend.v4');
  assert.equal(robust.summary.metric_samples, 8);
  assert.equal(robust.summary.theil_sen_pair_count, 28);
  assert.equal(robust.summary.theil_sen_slope_percentage_points_per_day, 1);
  assert.equal(robust.summary.theil_sen_slope_mad_percentage_points_per_day, 0);
  assert.equal(robust.summary.theil_sen_direction, 'improving');
  assert.notEqual(robust.summary.slope_percentage_points_per_day, 1);

  const duplicateTimes = ['2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z'];
  const duplicateEntries = duplicateTimes.map((date, index) => savedHealthEntry(`同刻历史${index}`,
    date, [{ group: '同刻组', group_type: '自动', status: '已评估', current: measured([20, 80, 30][index]) }]));
  const duplicate = healthManagementFixture(duplicateEntries);
  duplicate.control('history-trend-group').value = '自动:同刻组';
  duplicate.control('history-trend-group').dispatch('change');
  duplicate.control('history-trend-export-json').click();
  const paired = JSON.parse(await duplicate.view.files.at(-1).blob.text());
  assert.equal(paired.summary.theil_sen_pair_count, 2);
  assert.equal(paired.summary.theil_sen_slope_percentage_points_per_day, -20);
  assert.equal(paired.summary.theil_sen_slope_mad_percentage_points_per_day, 30);
  assert.equal(paired.summary.theil_sen_direction, 'declining');
});

test('health trend sample cap keeps the latest chronological points and records exclusions', async () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const entries = [20, 50, 80].map((percent, index) => savedHealthEntry(`私有点${index}`,
    `2026-12-0${index + 1}T00:00:00.000Z`, [{ group: '上限组', group_type: '自动', status: '已评估', current: evaluated(percent) }]));
  const { view, control } = healthManagementFixture(entries);
  control('history-trend-group').value = '自动:上限组';
  const limit = control('history-trend-sample-limit');
  limit.value = '2';
  limit.dispatch('change');
  const rows = control('history-trend-rows');
  assert.equal(rows.children.length, 2);
  assert.match(rows.children[0].textContent, /2026-12-02/);
  assert.match(rows.children[1].textContent, /2026-12-03/);
  assert.match(control('history-trend-summary').textContent, /最新样本上限 2.*样本上限排除 1/);
  control('history-trend-export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.filters.sample_limit, '2');
  assert.equal(report.summary.date_template_sample_count, 3);
  assert.equal(report.summary.window_sample_count, 2);
  assert.equal(report.summary.excluded_by_sample_limit, 1);
  assert.deepEqual(report.rows.map(row => [row.sample_index, row.metric_value]), [[2, 50], [3, 80]]);
});

test('health trend UTC date and template filters apply identically to chart rows, statistics and downloads', async () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const missing = { status: '缺测', healthy_sources: null, assessed_sources: null, unknown_sources: null, health_percent: null };
  const entries = [
    savedHealthEntry('私有日期一', '2026-12-12T00:00:00.000Z', [
      { ...evaluatedHealthGroup, current: evaluated(25) },
    ]),
    savedHealthEntry('私有日期二', '2026-12-14T00:00:00.000Z', [
      { ...evaluatedHealthGroup, current: evaluated(50) },
    ]),
    savedHealthEntry('私有日期三', '2026-12-15T00:00:00.000Z', [
      { ...evaluatedHealthGroup, status: '缺测', current: missing },
    ]),
    savedHealthEntry('私有日期四', '2026-12-16T00:00:00.000Z', [
      { ...evaluatedHealthGroup, current: evaluated(90) },
    ]),
  ];
  entries[0].template = 'full';
  entries[1].template = 'risk';
  entries[2].template = 'risk';
  entries[3].template = 'risk';
  const { view, control } = healthManagementFixture(entries);
  const trend = kind => control(`history-trend-${kind}`);
  trend('group').value = '自动:运营';
  trend('from').value = '2026-12-14';
  trend('to').value = '2026-12-15';
  trend('template').value = 'risk';
  trend('template').dispatch('change');
  assert.equal(trend('rows').children.length, 2);
  assert.match(trend('summary').textContent, /观察日期 2026-12-14 至 2026-12-15 UTC · 模板 仅风险/);
  assert.match(trend('summary').textContent, /日期\/模板排除 2、窗口外 0/);
  trend('export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-history-trend.v4');
  assert.deepEqual(report.filters, { sample_limit: 'all', coverage_state: 'all', minimum_percent: null, maximum_percent: null,
    from_date_utc: '2026-12-14', to_date_utc: '2026-12-15', template: 'risk' });
  assert.equal(report.summary.window_sample_count, 2);
  assert.equal(report.summary.theil_sen_pair_count, 0);
  assert.equal(report.summary.theil_sen_slope_percentage_points_per_day, null);
  assert.equal(report.summary.theil_sen_slope_mad_percentage_points_per_day, null);
  assert.equal(report.summary.theil_sen_direction, 'insufficient');
  assert.equal(report.summary.excluded_by_date_template_filters, 2);
  assert.equal(report.summary.excluded_outside_window, 0);
  assert.deepEqual(report.rows.map(row => [row.coverage_state, row.metric_value]), [['已评估', 50], ['缺测', null]]);
  trend('export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /"\{\"\"sample_limit\"\":\"\"all\"\",\"\"coverage_state\"\":\"\"all\"\",\"\"minimum_percent\"\":null,\"\"maximum_percent\"\":null,\"\"from_date_utc\"\":\"\"2026-12-14\"\",\"\"to_date_utc\"\":\"\"2026-12-15\"\",\"\"template\"\":\"\"risk\"\"\}\"/);
  trend('from').value = '2026-12-16';
  trend('to').value = '2026-12-15';
  trend('to').dispatch('change');
  assert.equal(trend('export-json').disabled, true);
  assert.equal(trend('from').getAttribute('aria-invalid'), 'true');
  trend('filter-reset').click();
  assert.equal(trend('from').value, '');
  assert.equal(trend('template').value, 'all');
  assert.equal(trend('rows').children.length, 4);
});

test('saved health trends compare equal UTC periods with weighted rates, coverage and explicit missing groups', () => {
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const samples = [
    ['2026-10-29T08:00:00.000Z', { status: '已评估', healthy_sources: 4, assessed_sources: 4, unknown_sources: 0, health_percent: 100 }],
    ['2026-10-31T08:00:00.000Z', { status: '已评估', healthy_sources: 2, assessed_sources: 4, unknown_sources: 0, health_percent: 50 }],
    ['2026-11-02T08:00:00.000Z', { status: '已评估', healthy_sources: 3, assessed_sources: 4, unknown_sources: 0, health_percent: 75 }],
    ['2026-11-07T08:00:00.000Z', { status: '已评估', healthy_sources: 1, assessed_sources: 2, unknown_sources: 1, health_percent: 50 }],
    ['2026-11-07T08:30:00.000Z', null],
  ];
  const entries = samples.map(([observed_at_utc, current], index) => {
    const meta = { window: '分享摘要快照', sample_index: 1, observed_at_utc };
    return { name: `记录${index + 1}`, saved_at_utc: observed_at_utc, template: 'full', file: { format: 'json', ...meta },
      current: meta, omitted_groups: 0, groups: [{ group: '运行组', group_type: '自动', status: current?.status || '缺测', current }] };
  });
  const historyKey = `subhub.group-health-comparison-history.v1.${accountKey('alice')}`;
  const localStorage = { getItem: key => key === historyKey ? JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries }) : null };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-source']);
  view.api.update(box, [{ id: 'private-source', group: '当前组' }], { user: 'alice' });
  const control = kind => view.body.querySelector(`[data-source-card-read="history-trend-period-${kind}"]`);
  const summary = control('summary');
  const rows = control('rows');
  assert.match(summary.textContent, /前一周期 2026-10-25 至 2026-10-31 UTC.*2 份有评估数据.*当前周期 2026-11-01 至 2026-11-07 UTC.*2 份有评估数据.*健康率 -8 个百分点.*覆盖率 -14 个百分点/);
  assert.match(summary.textContent, /1 份该组缺测\/未包含/);
  assert.match(rows.textContent, /75% → 67%（-8%）/);
  assert.match(rows.textContent, /100% → 86%（-14%）/);
  const window = control('window');
  window.value = '30';
  window.dispatch('change');
  assert.match(summary.textContent, /前后各 30 个 UTC 日/);
  assert.doesNotMatch(summary.textContent, /NaN|Infinity/);
});

test('saved template history shows a UTC retention trend and exports only daily template counts', async () => {
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const dates = ['2026-10-30T08:00:00.000Z', '2026-11-02T09:00:00.000Z', '2026-11-03T10:00:00.000Z'];
  const entries = dates.map((observed_at_utc, index) => {
    const meta = { window: '分享摘要快照', sample_index: 1, observed_at_utc };
    const current = { status: '已评估', healthy_sources: index, assessed_sources: 2,
      unknown_sources: 0, health_percent: index * 50 };
    const template = ['risk', 'summary', 'risk'][index];
    return { name: `私有历史${index + 1}`, saved_at_utc: observed_at_utc, template,
      file: { format: 'json', ...meta }, current: meta, omitted_groups: 0,
      groups: [{ group: '私有组', group_type: '自动', status: '已评估', current }] };
  });
  const historyKey = `subhub.group-health-comparison-history.v1.${accountKey('alice')}`;
  const localStorage = { getItem: key => key === historyKey ? JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries }) : null };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-source']);
  view.api.update(box, [{ id: 'private-source', group: '当前组' }], { user: 'alice' });
  const control = kind => view.body.querySelector(`[data-source-card-read="template-trend-${kind}"]`);
  const rows = control('rows');
  assert.equal(rows.children.length, 7);
  assert.match(rows.children[2].textContent, /2026-10-30 UTC.*完整报告 0.*精简摘要 0.*仅风险 1.*仅差异 0/);
  assert.match(rows.children[4].textContent, /2026-11-01 UTC.*0 份/);
  assert.match(control('status').textContent, /2026-10-28 至 2026-11-03 UTC.*窗口内 3 份，窗口外 0 份/);

  control('filter').value = 'risk';
  control('filter').dispatch('change');
  assert.match(rows.children[2].textContent, /仅风险 1/);
  control('json').click();
  const json = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(json.schema, 'subhub.report-template-retention-trend.v4');
  assert.equal(json.version, 4);
  assert.equal(json.template, 'risk');
  assert.equal(json.included_snapshots, 2);
  assert.equal(json.rows.length, 7);
  assert.equal(json.rows.find(row => row.date_utc === '2026-10-30').risk, 1);
  assert.doesNotMatch(JSON.stringify(json), /alice|私有历史|私有组|private-source|健康/);
  control('csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv, /^template,window_days,series_summary_json,date_utc,full,summary,risk,changes,total,rolling_window_days,rolling_7_day_average,/);
  assert.match(csv, /"2026-10-30",0,0,1,0,1,3,0\.33,/);
  assert.doesNotMatch(csv, /私有历史|私有组|private-source/);

  const window = control('window');
  window.value = '30';
  window.dispatch('change');
  assert.equal(rows.children.length, 30);
  assert.match(control('status').textContent, /2026-10-05 至 2026-11-03 UTC/);
});

test('trend statistics exclude pending samples and export quartiles, dispersion and evaluated-point slope privately', async () => {
  const view = trendDownloads();
  const ids = ['private-a', 'private-b', 'private-c', 'private-d'];
  const box = sourceRows(view, ids);
  const now = Date.parse('2026-12-15T00:00:00.000Z');
  const update = (healthyCount, timestamp) => {
    const sources = ids.map((id, index) => ({
      id, name: `private-name-${id}`, group: '运营', url: 'https://private.example',
      ...(healthyCount === null ? {} : { last_sync: index < healthyCount ? timestamp : timestamp - 3 * 86400000 }),
    }));
    view.api.update(box, sources, { now: timestamp, user: 'alice' });
  };
  [1, 4, 0, 2].forEach((healthyCount, index) => update(healthyCount, now + [0, 1, 3, 4][index] * 86400000));
  update(null, now + 5 * 86400000);
  const panel = view.body.querySelector('.source-card-comparison');
  const button = panel.querySelector('[data-source-card-export="statistics-json"]');
  assert.equal(button.disabled, false);
  button.click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.group-health-trend-statistics.v4');
  assert.equal(data.sample_count, 5);
  assert.equal(data.quantile_method, '线性插值（R-7）');
  assert.equal(data.standard_deviation_method, '总体标准差');
  assert.match(data.slope_method, /按观测日.*待评估、缺测.*不拟合/);
  assert.deepEqual(data.groups.map(row => [row.group, row.samples, row.evaluated_samples, row.pending_samples,
    row.missing_samples, row.minimum_percent, row.maximum_percent, row.average_percent, row.median_percent,
    row.lower_quartile_percent, row.upper_quartile_percent, row.interquartile_range_percent,
    row.median_absolute_deviation_percent, row.population_standard_deviation_percent,
    row.evaluated_coverage_percent, row.longest_evaluated_streak, row.observation_span_days,
    row.maximum_evaluated_gap_days, row.evaluated_interval_count, row.improving_intervals, row.declining_intervals,
    row.stable_intervals, row.median_interval_slope_percentage_points_per_utc_day,
    row.median_absolute_interval_slope_deviation_percentage_points_per_utc_day, row.direction_consistency_percent,
    row.direction, row.slope_percentage_points_per_utc_day]), [[
    '运营', 5, 4, 1, 0, 0, 100, 43.8, 37.5, 18.8, 62.5, 43.8, 25, 37, 80, 4, 4, 2,
    3, 2, 1, 0, 50, 25, 33.3, 'declining', -5,
  ]]);
  assert.doesNotMatch(JSON.stringify(data), /private-[a-d]|private-name|private\.example|alice/);
  const csvButton = panel.querySelector('[data-source-card-export="statistics-csv"]');
  csvButton.click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv.replace(/^\ufeff/, ''), /^window,sample_count,group,group_type,samples,evaluated_samples,evaluated_coverage_percent,pending_samples,missing_samples,minimum_percent,maximum_percent,average_percent,median_percent,lower_quartile_percent,upper_quartile_percent,interquartile_range_percent,median_absolute_deviation_percent,population_standard_deviation_percent,longest_evaluated_streak,observation_span_days,maximum_evaluated_gap_days,evaluated_interval_count,improving_intervals,declining_intervals,stable_intervals,median_interval_slope_percentage_points_per_utc_day,median_absolute_interval_slope_deviation_percentage_points_per_utc_day,direction_consistency_percent,first_percent,last_percent,change_percent,slope_percentage_points_per_utc_day,direction,/);
  assert.match(csv, /"运营","自动",5,4,80,1,0,0,100,43\.8,37\.5,18\.8,62\.5,43\.8,25,37,4,4,2,3,2,1,0,50,25,33\.3,25,50,25,-5,"declining"/);
  assert.doesNotMatch(csv, /private-[a-d]|private-name|private\.example|alice/);
});

test('trend statistics treat duplicate UTC observations as insufficient slope and break evaluated streaks', async () => {
  const view = trendDownloads();
  const box = sourceRows(view, ['private-repeat']);
  const now = Date.parse('2026-12-15T00:00:00.000Z');
  const update = lastSync => {
    const source = { id: 'private-repeat', name: 'private-name', group: '运营', url: 'https://private.example' };
    if (lastSync !== undefined) source.last_sync = lastSync;
    view.api.update(box, [source], { now, user: 'alice' });
  };
  update(now);
  update(undefined);
  update(now - 3 * 86400000);

  const button = view.body.querySelector('.source-card-comparison').querySelector('[data-source-card-export="statistics-json"]');
  button.click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  const [row] = report.groups;
  assert.equal(row.samples, 3);
  assert.equal(row.evaluated_samples, 2);
  assert.equal(row.pending_samples, 1);
  assert.equal(row.longest_evaluated_streak, 1);
  assert.equal(row.observation_span_days, 0);
  assert.equal(row.maximum_evaluated_gap_days, 0);
  assert.equal(row.slope_percentage_points_per_utc_day, null);
  assert.equal(row.direction, 'insufficient');
  assert.doesNotMatch(JSON.stringify(report), /private-repeat|private-name|private\.example|alice/);
});

test('comparison history exports a bounded UTC range without names or account identifiers', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-id']);
  const reader = trendReader(view);
  const now = Date.now() - 60000;
  const update = (lastSync, timestamp) => view.api.update(box, [{ id: 'private-id', group: '运营', name: 'private-name',
    url: 'https://private.example', ...(lastSync ? { last_sync: lastSync } : {}) }], { user: 'alice', now: timestamp });
  update(now, now);
  update(now, now + 60000);
  view.button('json').click();
  update(now, now + 120000);
  await reader.read(view.files[0].blob);
  const history = view.body.querySelector('.source-card-comparison-history');
  const control = kind => history.querySelector(`[data-source-card-read="comparison-history-${kind}"]`);
  control('name').value = '私有一';
  control('name').dispatch('input');
  control('save').click();
  assert.match(control('status').textContent, /已保存/);
  assert.equal(JSON.parse([...storage.values()].find(value => value.includes('group-health-comparison-history'))).entries[0].groups.length, 1);
  reader.select('baseline', 1);
  reader.select('current', 2);
  control('name').value = '私有二';
  control('name').dispatch('input');
  control('save').click();
  assert.match(control('status').textContent, /已保存/);
  const jsonButton = history.querySelector('[data-source-card-read="comparison-history-export-json"]');
  jsonButton.click();
  assert.match(control('status').textContent, /已发起历史 JSON 下载/);
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.equal(data.version, 7);
  assert.equal(data.retained_entries, 2);
  assert.equal(data.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(data), /私有一|私有二|alice|private-id|private-name|private\.example/);
  const window = history.querySelector('[data-source-card-read="comparison-history-export-window"]');
  window.value = '7';
  window.dispatch('change');
  history.querySelector('[data-source-card-read="comparison-history-export-csv"]').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv.replace(/^\ufeff/, ''), /^window_days,from_date_utc,to_date_utc,retained_entries,saved_at_utc,observed_at_utc,template,omitted_groups,/);
  assert.match(csv, /^7,"[0-9-]+","[0-9-]+",2,/m);
});

test('comparison history builds a bounded multi-series matrix and private-safe statistics export', async () => {
  const userKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const key = `subhub.group-health-comparison-history.v1.${userKey('alice')}`;
  const observed = index => new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 86400000).toISOString();
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent,
    assessed_sources: 100, unknown_sources: 0, health_percent: percent });
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 1, health_percent: null };
  const missing = { status: '缺测', healthy_sources: null, assessed_sources: null, unknown_sources: null, health_percent: null };
  const groups = values => values.map(([group, group_type, current]) => ({ group, group_type, status: current.status, current }));
  const entries = [
    [['工作组', '自动', evaluated(100)], ['=危险组', '自定义', evaluated(50)]],
    [['工作组', '自动', pending], ['=危险组', '自定义', evaluated(60)]],
    [['新组', '自动', evaluated(75)], ['=危险组', '自定义', evaluated(70)]],
    [['工作组', '自动', missing], ['=危险组', '自定义', evaluated(80)]],
    [['工作组', '自动', evaluated(0)], ['=危险组', '自定义', evaluated(90)]],
  ].map((items, index) => ({
    name: `私有历史 ${index + 1}`,
    saved_at_utc: observed(index),
    template: 'full',
    file: { format: 'json', window: '全部', sample_index: index + 1, observed_at_utc: observed(index) },
    current: { window: '全部', sample_index: index + 1, observed_at_utc: observed(index) },
    omitted_groups: 0,
    groups: groups(items),
  }));
  const storage = new Map([[key, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries })]]);
  const view = trendDownloads({ localStorage: { getItem: name => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value) } });
  const box = sourceRows(view, ['runtime']);
  view.api.update(box, [{ id: 'runtime', group: '当前组' }], { user: 'alice' });
  const reader = trendReader(view);
  view.button('json').click();
  await reader.read(view.files.at(-1).blob);
  const history = view.body.querySelector('.source-card-comparison-history');
  const control = kind => history.querySelector(`[data-source-card-read="comparison-history-series-${kind}"]`);
  const choices = view.body.querySelector('[data-source-card-read="comparison-history-series-choices"]');
  assert.ok(choices, 'multi-series choices should be rendered');
  const picks = choices.querySelectorAll('input');
  assert.equal(picks.length, 5);
  for (let index = 0; index < 4; index++) {
    const checkbox = choices.querySelectorAll('input')[index];
    checkbox.checked = true;
    checkbox.dispatch('change');
  }
  const fifth = choices.querySelectorAll('input')[4];
  fifth.checked = true;
  fifth.dispatch('change');
  assert.equal(choices.querySelectorAll('input')[4].checked, false);
  assert.equal(choices.querySelectorAll('input').filter(input => input.checked).length, 4);
  assert.equal(control('compare').disabled, false);
  control('compare').click();
  assert.match(control('result').textContent, /工作组.*100%.*待评估.*未包含.*缺测/);
  assert.match(control('result').textContent, /至少一侧未评估，不计算/);

  control('json').click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.group-health-history-matrix.v1');
  assert.equal(data.alignment, 'group_type_and_name');
  assert.equal(data.missing_policy, 'null_not_zero');
  assert.deepEqual(data.series.map(item => item.position), [1, 2, 3, 4]);
  const automatic = data.rows.find(row => row.group === '工作组' && row.group_type === '自动');
  assert.deepEqual(automatic.samples.map(sample => sample.status), ['已评估', '待评估', '未包含', '缺测']);
  assert.equal(automatic.samples[2].health_percent, null);
  assert.equal(automatic.first_to_last_health_percentage_points, null);
  const custom = data.rows.find(row => row.group === '=危险组' && row.group_type === '自定义');
  assert.equal(custom.first_to_last_health_percentage_points, 30);
  assert.doesNotMatch(JSON.stringify(data), /私有历史|alice/);

  control('csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^series_position,saved_at_utc,observed_at_utc,template,omitted_groups,group,group_type,/);
  assert.match(csv, /"'=危险组","自定义"/);
  assert.doesNotMatch(csv, /私有历史|alice/);
});

test('report template library saves, updates, previews, copies and deletes account-scoped entries safely', async () => {
  const storage = new Map();
  const copied = [];
  const userKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  storage.set(`subhub.report-template-library.v1.${userKey('bob')}`, JSON.stringify({
    schema: 'subhub.report-template-library.v1', entries: [{ name: '仅 Bob', template: 'full' }],
  }));
  const view = trendDownloads({
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
  });
  const box = sourceRows(view, ['library-source']);
  const reader = trendReader(view);
  const source = { id: 'library-source', group: '工作组' };
  view.api.update(box, [source], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);

  const list = reader.control('share-template-library');
  const name = reader.control('share-template-name');
  const save = reader.control('share-template-save');
  assert.equal(list.children.length, 1);
  name.value = 'Weekly Check';
  name.dispatch('input');
  assert.equal(save.disabled, false);
  save.click();
  assert.match(reader.control('share-template-library-status').textContent, /已收藏“Weekly Check”/);
  assert.equal(list.value, 'Weekly Check');

  const template = reader.control('report-template');
  template.value = 'risk';
  template.dispatch('change');
  name.value = ' weekly check ';
  name.dispatch('input');
  save.click();
  assert.match(list.textContent, /仅风险/);
  const storedKey = `subhub.report-template-library.v1.${userKey('alice')}`;
  assert.ok(storedKey);
  let stored = JSON.parse(storage.get(storedKey));
  assert.deepEqual(stored.entries, [{ name: 'weekly check', template: 'risk' }]);

  const createButton = reader.control('share-template-create');
  template.value = 'summary';
  template.dispatch('change');
  createButton.click();
  const code = reader.control('share-template-code').value;
  const importCode = reader.control('share-template-import-code');
  importCode.value = code;
  reader.control('share-template-preview').click();
  name.value = '导入摘要';
  name.dispatch('input');
  const saveImport = reader.control('share-template-import-save');
  assert.equal(saveImport.disabled, false);
  saveImport.click();
  stored = JSON.parse(storage.get(storedKey));
  assert.deepEqual(stored.entries.map(entry => entry.name), ['weekly check', '导入摘要']);
  assert.equal(stored.entries[1].template, 'summary');

  list.value = '导入摘要';
  list.dispatch('change');
  reader.control('share-template-library-apply').click();
  assert.equal(reader.control('report-template').value, 'summary');
  reader.control('report-template').value = 'full';
  reader.control('report-template').dispatch('change');
  reader.control('share-template-library-copy').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copied.length, 1);
  assert.equal(JSON.parse(decodeURIComponent(copied[0].slice('subhub-report-template.v1:'.length))).template, 'summary');
  assert.equal(reader.control('report-template').value, 'full');

  storage.set(storedKey, JSON.stringify({ schema: 'subhub.report-template-library.v1', entries: [{ name: '外部更新', template: 'full' }] }));
  list.value = 'weekly check';
  list.dispatch('change');
  reader.control('share-template-library-copy').click();
  assert.match(view.body.textContent, /本机模板库已更改.*操作已取消/);
  assert.equal(copied.length, 1);

  list.value = '外部更新';
  list.dispatch('change');
  const remove = reader.control('share-template-library-delete');
  remove.click();
  assert.match(view.body.textContent, /确定删除“外部更新”/);
  reader.control('share-template-library-cancel').click();
  assert.match(view.body.textContent, /已取消删除/);
  remove.click();
  reader.control('share-template-library').dispatch('keydown', { key: 'Escape' });
  assert.match(view.body.textContent, /已取消删除/);
  remove.click();
  remove.click();
  stored = JSON.parse(storage.get(storedKey));
  assert.deepEqual(stored.entries, []);

  view.api.update(box, [source], { user: 'bob' });
  const bobList = view.body.querySelector('[data-source-card-read="share-template-library"]');
  assert.deepEqual(bobList.children.map(option => option.value), ['', '仅 Bob']);
  view.api.update(box, [source], { user: 'alice' });
  const aliceList = view.body.querySelector('[data-source-card-read="share-template-library"]');
  assert.deepEqual(aliceList.children.map(option => option.value), ['']);
});

async function templateLibraryFixture(entries, denyWrites = false, crypto = webcrypto, ClockDate = Date, browser = {}) {
  const schema = 'subhub.report-template-library.v1';
  const key = `${schema}.11ht1wn`;
  const storage = new Map();
  const replace = next => storage.set(key, JSON.stringify({ schema, entries: next }));
  const stored = () => JSON.parse(storage.get(key)).entries;
  replace(entries);
  const copied = [];
  const writes = [];
  const localStorage = {
    getItem: name => storage.get(name) ?? null,
    setItem(name, value) {
      if (name === key) writes.push(value);
      if (denyWrites && name === key) throw new Error('quota');
      storage.set(name, value);
    },
    removeItem: name => storage.delete(name),
  };
  const downloadOptions = {
    localStorage,
    crypto,
    Date: ClockDate,
    navigator: browser.navigator || { clipboard: { writeText: async value => { copied.push(value); } } },
  };
  const view = trendDownloads(downloadOptions);
  const box = sourceRows(view, ['library-source']);
  const reader = trendReader(view);
  const switchUser = user => view.api.update(box, [{ id: 'library-source', group: '工作组' }], { user });
  switchUser('alice');
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const control = kind => reader.control(`share-template-${kind}`);
  return { view, reader, control, switchUser, stored, replace, copied, writes, localStorage, downloadOptions, storage };
}

test('template library backup exports only portable settings and restores with explicit conflict choices', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([
    { name: '本机收藏', template: 'risk', favorite: true, group: '本地组' },
    { name: '日报', template: 'full' },
  ]);
  const key = 'subhub.report-template-library.v1.11ht1wn';
  const original = JSON.parse(localStorage.getItem(key));
  control('backup-export').click();
  const exported = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(exported.schema, 'subhub.report-template-library-backup.v1');
  assert.equal(exported.version, 1);
  assert.deepEqual(exported.entries, original.entries);
  assert.doesNotMatch(JSON.stringify(exported), /alice|移动|报告数据|moveId/);
  const exportHistoryKey = 'subhub.report-template-library-export-history.v1.11ht1wn';
  const exportHistory = JSON.parse(localStorage.getItem(exportHistoryKey));
  assert.equal(exportHistory.schema, 'subhub.report-template-library-export-history.v1');
  assert.equal(exportHistory.entries.length, 1);
  assert.equal(exportHistory.entries[0].template_count, 2);
  assert.doesNotMatch(JSON.stringify(exportHistory), /本机收藏|日报|alice|报告数据/);
  const exportHistoryList = control('backup-export-history-list');
  assert.match(exportHistoryList.textContent, /发起下载 2 个模板设置/);
  assert.match(exportHistoryList.textContent, /不代表文件已保存/);
  const exportHistoryClear = control('backup-export-history-clear');
  exportHistoryClear.click();
  assert.match(control('backup-export-history-status').textContent, /再次确认清除/);
  const deleteReview = control('backup-export-history-delete-review');
  assert.equal(deleteReview.hidden, false);
  assert.equal(deleteReview.open, true);
  assert.equal(exportHistoryClear.getAttribute('aria-describedby'), deleteReview.children[1].id);
  assert.equal(control('backup-export-history-delete-review').children[2].children.length, 1);
  assert.match(deleteReview.textContent, /2 个模板设置/);
  exportHistoryClear.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(exportHistoryKey)).entries, []);
  assert.match(control('backup-export-history-status').textContent, /已下载的文件不会删除/);
  const recoverExportHistory = control('backup-export-history-undo');
  assert.equal(recoverExportHistory.hidden, false);
  const undoReview = control('backup-export-history-undo-review');
  assert.equal(undoReview.hidden, false);
  assert.equal(recoverExportHistory.getAttribute('aria-describedby'), undoReview.children[1].id);
  assert.equal(undoReview.children[2].children.length, 1);
  assert.match(undoReview.textContent, /2 个模板设置/);
  recoverExportHistory.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(exportHistoryKey)), exportHistory);
  assert.equal(recoverExportHistory.hidden, true);
  exportHistoryClear.click();
  exportHistoryClear.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(exportHistoryKey)).entries, []);

  const input = control('backup-input');
  const mode = control('backup-mode');
  const preview = control('backup-preview');
  const apply = control('backup-apply');
  const status = control('backup-status');
  const backup = {
    schema: exported.schema, version: 1,
    entries: [
      { name: '日报', template: 'summary', favorite: true, group: '新组' },
      { name: '外部报告', template: 'changes' },
    ],
  };
  input.value = JSON.stringify(backup);
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, false);
  assert.equal(localStorage.getItem(key), JSON.stringify(original));
  assert.match(control('backup-diff').textContent, /日报.*保留本机同名项.*外部报告.*新增/);
  apply.click();
  let stored = JSON.parse(localStorage.getItem(key));
  assert.deepEqual(stored.entries.map(entry => entry.name), ['本机收藏', '日报', '外部报告']);
  assert.equal(stored.entries[1].template, 'full');
  assert.match(status.textContent, /已恢复 2 项模板设置/);

  backup.entries[0].template = 'risk';
  input.value = JSON.stringify(backup);
  input.dispatch('input');
  mode.value = 'merge-replace';
  mode.dispatch('change');
  preview.click();
  assert.match(control('backup-diff').textContent, /日报.*以备份替换同名项/);
  apply.click();
  stored = JSON.parse(localStorage.getItem(key));
  assert.equal(stored.entries.find(entry => entry.name === '日报').template, 'risk');
  assert.ok(stored.entries.some(entry => entry.name === '本机收藏'));

  backup.entries = [{ name: '仅远端', template: 'summary' }];
  input.value = JSON.stringify(backup);
  input.dispatch('input');
  mode.value = 'replace';
  mode.dispatch('change');
  preview.click();
  assert.match(control('backup-diff').textContent, /本机收藏.*将从本机库移除/);
  apply.click();
  stored = JSON.parse(localStorage.getItem(key));
  assert.deepEqual(stored.entries.map(entry => entry.name), ['仅远端']);
  assert.equal(stored.moves, undefined);
});

test('single template transfer package copies only one portable entry across isolated accounts', async () => {
  const { view, reader, control, switchUser, stored, storage } = await templateLibraryFixture([
    { name: '跨账号日报', template: 'summary', favorite: true, group: '运营组' },
    { name: '另一个私用模板', template: 'risk' },
  ]);
  const aliceBefore = stored();
  const library = control('library');
  library.value = '跨账号日报';
  library.dispatch('change');
  control('backup-copy-selected').click();

  const packageText = control('backup-input').value;
  const portable = JSON.parse(packageText);
  assert.equal(portable.schema, 'subhub.report-template-library-copy.v1');
  assert.equal(portable.version, 1);
  assert.deepEqual(portable.entries, [{ name: '跨账号日报', template: 'summary', favorite: true, group: '运营组' }]);
  assert.doesNotMatch(packageText, /alice|报告内容|另一个私用模板/);
  assert.match(control('backup-status').textContent, /目标账号粘贴、预览并确认/);

  switchUser('bob');
  view.button('json').click();
  await reader.read(view.files.at(-1).blob);
  const bobKey = 'subhub.report-template-library.v1.11e8lhw';
  assert.equal(storage.has(bobKey), false);
  const input = control('backup-input');
  input.value = packageText;
  input.dispatch('input');
  assert.equal(input.disabled, false, control('backup-status').textContent);
  assert.equal(control('backup-preview').disabled, false, control('backup-status').textContent);
  control('backup-preview').click();
  assert.match(control('backup-diff').textContent, /跨账号日报.*新增/);
  assert.equal(storage.has(bobKey), false, 'preview must not write the target account');
  control('backup-apply').click();
  assert.deepEqual(JSON.parse(storage.get(bobKey)).entries, portable.entries);
  assert.deepEqual(stored(), aliceBefore, 'the source account remains unchanged');
});

test('template backup rejects malformed, over-capacity and stale restores without overwriting local updates', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([{ name: '本机模板', template: 'risk' }]);
  const key = 'subhub.report-template-library.v1.11ht1wn';
  const input = control('backup-input');
  const preview = control('backup-preview');
  const apply = control('backup-apply');
  const status = control('backup-status');
  const backup = { schema: 'subhub.report-template-library-backup.v1', version: 1, entries: [{ name: '导入模板', template: 'summary' }] };
  input.value = JSON.stringify({ ...backup, entries: [{ ...backup.entries[0], secret: true }] });
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, true);
  assert.match(status.textContent, /字段或模板条目无效/);
  input.value = JSON.stringify({ ...backup, extra: true });
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, true);
  assert.match(status.textContent, /字段或模板条目无效/);
  input.value = JSON.stringify({ ...backup, entries: [...backup.entries, ...backup.entries] });
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, true, 'duplicate case-insensitive template names are rejected');
  input.value = JSON.stringify({ schema: 'subhub.report-template-library-copy.v1', version: 1,
    entries: [{ name: '复制一', template: 'full' }, { name: '复制二', template: 'risk' }] });
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, true, 'a single-template copy package cannot carry multiple entries');
  const oversizedUtf8 = JSON.stringify({ ...backup, padding: '界'.repeat(2800) });
  assert.ok(oversizedUtf8.length < 8192, 'test input is under the UTF-16 character cap');
  input.value = oversizedUtf8;
  input.dispatch('input');
  preview.click();
  assert.match(status.textContent, /UTF-8 8 KiB/);
  input.value = 'x'.repeat(8193);
  input.dispatch('input');
  preview.click();
  assert.match(status.textContent, /超过 UTF-8 8 KiB/);
  assert.equal(JSON.parse(localStorage.getItem(key)).entries[0].name, '本机模板');

  input.value = JSON.stringify(backup);
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, false);
  const concurrent = { schema: 'subhub.report-template-library.v1', entries: [{ name: '另一个标签页', template: 'full' }] };
  localStorage.setItem(key, JSON.stringify(concurrent));
  apply.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), concurrent);
  assert.equal(apply.disabled, true);
  assert.match(control('library-status').textContent, /本机模板库已更改，操作已取消/);
});

test('template backup resolves same-name conflicts item by item and can keep a renamed copy', async () => {
  const { control, localStorage } = await templateLibraryFixture([
    { name: '晨报', template: 'full' },
    { name: '夜报', template: 'risk', favorite: true },
  ]);
  const key = 'subhub.report-template-library.v1.11ht1wn';
  const input = control('backup-input');
  const mode = control('backup-mode');
  const preview = control('backup-preview');
  const apply = control('backup-apply');
  input.value = JSON.stringify({ schema: 'subhub.report-template-library-backup.v1', version: 1, entries: [
    { name: '晨报', template: 'summary', favorite: true, group: '新组' },
    { name: '夜报', template: 'changes' },
    { name: '周报', template: 'risk' },
  ] });
  input.dispatch('input');
  mode.value = 'merge-select';
  mode.dispatch('change');
  preview.click();

  let choices = control('backup-diff').querySelectorAll('[data-source-card-read="share-template-backup-conflict-choice"]');
  assert.equal(choices.length, 2, `${control('backup-status').textContent} ${control('backup-diff').textContent}`);
  choices[0].value = 'replace';
  choices[0].dispatch('change');
  choices = control('backup-diff').querySelectorAll('[data-source-card-read="share-template-backup-conflict-choice"]');
  choices[1].value = 'copy';
  choices[1].dispatch('change');

  assert.match(control('backup-diff').textContent, /晨报.*以备份替换同名项/);
  assert.match(control('backup-diff').textContent, /夜报.*另存为导入副本.*夜报（导入副本）/);
  assert.match(control('backup-diff').textContent, /周报.*新增/);
  assert.equal(apply.disabled, false);
  apply.click();

  const saved = JSON.parse(localStorage.getItem(key)).entries;
  assert.equal(saved.find(entry => entry.name === '晨报').template, 'summary');
  assert.equal(saved.find(entry => entry.name === '夜报').template, 'risk');
  assert.equal(saved.find(entry => entry.name === '夜报（导入副本）').template, 'changes');
  assert.equal(saved.find(entry => entry.name === '周报').template, 'risk');
});

test('template conflict choices can be saved and reused locally while unmatched conflicts keep the local version', async () => {
  const { control, localStorage } = await templateLibraryFixture([
    { name: '晨报', template: 'full' },
    { name: '夜报', template: 'risk', favorite: true },
    { name: '周报', template: 'full' },
  ]);
  const key = 'subhub.report-template-library.v1.11ht1wn';
  const presetKey = 'subhub.report-template-backup-conflict-presets.v1.11ht1wn';
  const input = control('backup-input');
  const mode = control('backup-mode');
  const preview = control('backup-preview');
  const apply = control('backup-apply');
  const presetName = control('backup-conflict-preset-name');
  const savePreset = control('backup-conflict-preset-save');
  const applyPreset = control('backup-conflict-preset-apply');
  const choicesFor = entries => JSON.stringify({
    schema: 'subhub.report-template-library-backup.v1', version: 1, entries,
  });

  input.value = choicesFor([
    { name: '晨报', template: 'summary' },
    { name: '夜报', template: 'changes' },
  ]);
  input.dispatch('input');
  mode.value = 'merge-select';
  mode.dispatch('change');
  preview.click();
  let choices = control('backup-diff').querySelectorAll('[data-source-card-read="share-template-backup-conflict-choice"]');
  choices[0].value = 'replace';
  choices[0].dispatch('change');
  choices = control('backup-diff').querySelectorAll('[data-source-card-read="share-template-backup-conflict-choice"]');
  choices[1].value = 'copy';
  choices[1].dispatch('change');
  presetName.value = '周报取舍';
  presetName.dispatch('input');
  assert.equal(savePreset.disabled, false);
  savePreset.click();

  const savedPreset = JSON.parse(localStorage.getItem(presetKey));
  assert.equal(savedPreset.schema, 'subhub.report-template-backup-conflict-presets.v1');
  assert.deepEqual(savedPreset.entries, [{ name: '周报取舍', choices: [
    { template_name: '晨报', choice: 'replace' },
    { template_name: '夜报', choice: 'copy' },
  ] }]);
  assert.doesNotMatch(JSON.stringify(savedPreset), /alice|private|report-data|backup-content/i);

  input.value = choicesFor([
    { name: '晨报', template: 'summary', favorite: true },
    { name: '周报', template: 'risk', favorite: true, group: '导入组' },
  ]);
  input.dispatch('input');
  assert.equal(applyPreset.disabled, false);
  applyPreset.click();
  assert.match(control('backup-conflict-preset-status').textContent, /匹配 1\/2 项当前冲突/);
  assert.match(control('backup-diff').textContent, /晨报.*以备份替换同名项/);
  assert.match(control('backup-diff').textContent, /周报.*保留本机同名项/);
  assert.equal(apply.disabled, false);
  apply.click();
  const restored = JSON.parse(localStorage.getItem(key)).entries;
  assert.equal(restored.find(entry => entry.name === '晨报').template, 'summary');
  assert.equal(restored.find(entry => entry.name === '周报').template, 'full');

  const deletePreset = control('backup-conflict-preset-delete');
  const external = { schema: 'subhub.report-template-backup-conflict-presets.v1', entries: [
    { name: '外部方案', choices: [{ template_name: '晨报', choice: 'keep' }] },
  ] };
  deletePreset.click();
  localStorage.setItem(presetKey, JSON.stringify(external));
  deletePreset.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(presetKey)), external);
  assert.match(control('backup-conflict-preset-status').textContent, /其他标签页已更改/);
});

test('template backup export history filters only the visible list and reset preserves records', async () => {
  const { control, localStorage } = await templateLibraryFixture([{ name: '本机模板', template: 'risk' }]);
  const historyKey = 'subhub.report-template-library-export-history.v1.11ht1wn';
  const now = Date.now();
  const records = { schema: 'subhub.report-template-library-export-history.v1', entries: [
    { exported_at_utc: new Date(now).toISOString(), template_count: 2 },
    { exported_at_utc: new Date(now - 9 * 86400000).toISOString(), template_count: 5 },
    { exported_at_utc: new Date(now - 45 * 86400000).toISOString(), template_count: 10 },
  ] };
  localStorage.setItem(historyKey, JSON.stringify(records));
  control('backup-export-history-refresh').click();
  const rows = control('backup-export-history-list');
  const count = control('backup-export-history-count');
  const window = control('backup-export-history-window');
  const reset = control('backup-export-history-reset');
  assert.equal(rows.children.length, 3);

  count.value = '4-8';
  count.dispatch('change');
  assert.equal(rows.children.length, 1);
  assert.match(rows.textContent, /发起下载 5 个模板设置/);
  window.value = '7';
  window.dispatch('change');
  assert.equal(rows.children.length, 0);
  assert.match(control('backup-export-history-status').textContent, /筛选命中 0\/3 条/);
  assert.match(control('backup-export-history-status').textContent, /清除记录会移除全部条目/);

  reset.click();
  assert.equal(rows.children.length, 3);
  assert.deepEqual(JSON.parse(localStorage.getItem(historyKey)), records);
  count.value = '9+';
  count.dispatch('change');
  assert.equal(rows.children.length, 1);
  const clear = control('backup-export-history-clear');
  clear.click();
  assert.match(control('backup-export-history-status').textContent, /包括筛选隐藏项/);
  clear.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(historyKey)).entries, []);
});

test('template export history removes selected records only after a snapshot-bound confirmation', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([{ name: '本机模板', template: 'risk' }]);
  const historyKey = 'subhub.report-template-library-export-history.v1.11ht1wn';
  const records = { schema: 'subhub.report-template-library-export-history.v1', entries: [
    { exported_at_utc: '2026-12-17T10:00:00.000Z', template_count: 2 },
    { exported_at_utc: '2026-12-16T10:00:00.000Z', template_count: 5 },
    { exported_at_utc: '2026-12-15T10:00:00.000Z', template_count: 1 },
  ] };
  localStorage.setItem(historyKey, JSON.stringify(records));
  control('backup-export-history-refresh').click();
  const historyRows = control('backup-export-history-list');
  const queryAll = historyRows.querySelectorAll.bind(historyRows);
  historyRows.querySelectorAll = selector => {
    const nodes = queryAll(selector);
    const nodeList = {
      length: nodes.length,
      item: index => nodes[index] ?? null,
      forEach: (callback, thisArg) => nodes.forEach(callback, thisArg),
      [Symbol.iterator]: function* () { yield* nodes; },
    };
    nodes.forEach((node, index) => Object.defineProperty(nodeList, index, { value: node, enumerable: true }));
    return nodeList;
  };
  let picks = control('backup-export-history-list').querySelectorAll('[data-source-card-read="share-template-backup-export-history-pick"]');
  picks[0].checked = true;
  picks[0].dispatch('change');
  assert.equal(view.document.activeElement?.value, '0', 'focus returns to the equivalent checkbox after rerender');
  picks = control('backup-export-history-list').querySelectorAll('[data-source-card-read="share-template-backup-export-history-pick"]');
  picks[2].checked = true;
  picks[2].dispatch('change');
  assert.match(control('backup-export-history-status').textContent, /已选 2 条，选择跨筛选保留/);

  const count = control('backup-export-history-count');
  count.value = '4-8';
  count.dispatch('change');
  assert.equal(control('backup-export-history-list').children.length, 1);
  const original = localStorage.getItem(historyKey);
  const remove = control('backup-export-history-delete-selected');
  remove.click();
  assert.equal(localStorage.getItem(historyKey), original);
  assert.match(control('backup-export-history-status').textContent, /只清除已选 2 条.*确认前不会写入/);
  const deleteReview = control('backup-export-history-delete-review');
  assert.equal(deleteReview.hidden, false);
  assert.equal(remove.getAttribute('aria-describedby'), deleteReview.children[1].id);
  assert.equal(deleteReview.children[2].children.length, 2);
  assert.match(deleteReview.textContent, /2026-12-17.*2 个模板设置/);
  assert.match(deleteReview.textContent, /2026-12-15.*1 个模板设置/);
  remove.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(historyKey)).entries, [records.entries[1]]);
  assert.match(control('backup-export-history-status').textContent, /已清除 2 条.*已下载文件不会删除/);
});

test('template export cleanup undo rejects clock rollback and the exact five-minute deadline', async () => {
  const makeClockFixture = async () => {
    let clock = Date.parse('2026-12-17T10:00:00.000Z');
    class ClockDate extends Date { static now() { return clock; } }
    const fixture = await templateLibraryFixture([{ name: '模板', template: 'risk' }], false, webcrypto, ClockDate);
    const key = 'subhub.report-template-library-export-history.v1.11ht1wn';
    const clear = () => {
      fixture.control('backup-export-history-clear').click();
      fixture.control('backup-export-history-clear').click();
    };
    fixture.control('backup-export').click();
    clear();
    return { ...fixture, key, clear, get clock() { return clock; }, set clock(value) { clock = value; } };
  };

  const rollback = await makeClockFixture();
  const rollbackSnapshot = rollback.localStorage.getItem(rollback.key);
  rollback.clock -= 1;
  rollback.control('backup-export-history-undo').click();
  assert.equal(rollback.localStorage.getItem(rollback.key), rollbackSnapshot);
  assert.match(rollback.control('backup-export-history-status').textContent, /恢复窗口结束/);
  assert.equal(rollback.control('backup-export-history-undo').hidden, true);

  const exact = await makeClockFixture();
  const exactSnapshot = exact.localStorage.getItem(exact.key);
  exact.clock += 5 * 60 * 1000;
  exact.control('backup-export-history-undo').click();
  assert.equal(exact.localStorage.getItem(exact.key), exactSnapshot);
  assert.match(exact.control('backup-export-history-status').textContent, /恢复窗口结束/);
});

test('template filter presets persist named filters, apply group and favorite state, and protect cross-tab edits', async () => {
  const entries = [
    { name: '日报', template: 'risk', favorite: true, group: '工作' },
    { name: '周报', template: 'summary', favorite: true, group: '工作' },
    { name: '私用', template: 'full', favorite: false },
  ];
  const { control, localStorage, switchUser } = await templateLibraryFixture(entries);
  const search = control('search');
  const favorite = control('favorites-only');
  const group = control('group-filter');
  const picker = control('filter-preset');
  const name = control('filter-preset-name');
  const save = control('filter-preset-save');
  const status = control('filter-preset-status');
  const presetKey = 'subhub.report-filter-presets.v1.11ht1wn';
  search.value = '日报';
  search.dispatch('input');
  favorite.click();
  group.value = 'group:工作';
  group.dispatch('change');
  name.value = '工作日报';
  name.dispatch('input');
  assert.equal(save.disabled, false);
  assert.equal(picker.getAttribute('aria-describedby'), status.id);
  save.click();
  const saved = JSON.parse(localStorage.getItem(presetKey));
  assert.equal(saved.schema, 'subhub.report-filter-presets.v1');
  assert.deepEqual(saved.entries, [{ name: '工作日报', values: { search: '日报', favorites: true, group: 'group:工作', template: 'all' } }]);
  const presetSearch = control('filter-preset-search');
  const presetSearchResults = control('filter-preset-search-results');
  presetSearch.value = '不存在';
  presetSearch.dispatch('input');
  assert.match(presetSearchResults.textContent, /搜索结果 0\/1 套/);
  assert.deepEqual(picker.children.map(option => option.value), ['', '工作日报']);
  assert.match(picker.children[1].textContent, /已选，不匹配搜索/);
  presetSearch.value = '';
  presetSearch.dispatch('input');
  name.value = '晨会';
  name.dispatch('input');
  save.click();
  const presetSort = control('filter-preset-sort');
  presetSort.value = 'name';
  presetSort.dispatch('change');
  assert.deepEqual(picker.children.map(option => option.value).slice(1),
    ['晨会', '工作日报'].sort((left, right) => left.localeCompare(right, 'zh-CN')));
  assert.match(presetSearchResults.textContent, /显示全部 2 套预设/);

  search.value = '';
  search.dispatch('input');
  favorite.click();
  group.value = '';
  group.dispatch('change');
  picker.value = '工作日报';
  picker.dispatch('change');
  assert.equal(search.value, '');
  assert.equal(group.value, '');
  assert.equal(favorite.getAttribute('aria-pressed'), 'false');
  const previewPreset = control('filter-preset-preview');
  const applyPreset = control('filter-preset-apply');
  assert.equal(applyPreset.disabled, true);
  previewPreset.click();
  assert.equal(applyPreset.disabled, false);
  assert.match(control('filter-preset-preview-result').textContent, /搜索词 · 不限 → “日报”/);
  assert.equal(search.value, '');
  picker.parentNode.parentNode.dispatch('keydown', { key: 'Escape' });
  assert.equal(applyPreset.disabled, true);
  assert.match(status.textContent, /已取消预览/);
  assert.equal(search.value, '');
  previewPreset.click();
  applyPreset.click();
  assert.equal(search.value, '日报');
  assert.equal(favorite.getAttribute('aria-pressed'), 'true');
  assert.equal(group.value, 'group:工作');
  assert.match(status.textContent, /已应用/);

  localStorage.setItem(presetKey, JSON.stringify({ schema: saved.schema, entries: [{ ...saved.entries[0], name: '另一个标签页' }] }));
  name.value = '新筛选';
  name.dispatch('input');
  save.click();
  assert.match(status.textContent, /其他标签页已修改/);
  assert.equal(JSON.parse(localStorage.getItem(presetKey)).entries[0].name, '另一个标签页');
  control('filter-preset-refresh').click();
  assert.deepEqual(picker.children.map(option => option.value), ['', '另一个标签页']);

  picker.value = '另一个标签页';
  picker.dispatch('change');
  name.value = '新名称';
  name.dispatch('input');
  control('filter-preset-rename').click();
  assert.equal(JSON.parse(localStorage.getItem(presetKey)).entries[0].name, '新名称');
  picker.value = '新名称';
  picker.dispatch('change');
  const presetPanel = picker.parentNode.parentNode.parentNode;
  const remove = control('filter-preset-delete');
  remove.click();
  assert.match(status.textContent, /按 Esc 取消/);
  presetPanel.open = true;
  presetPanel.dispatch('keydown', { key: 'Escape' });
  assert.match(status.textContent, /已取消删除/);
  remove.click();
  remove.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(presetKey)).entries, []);

  switchUser('bob');
  assert.equal(control('filter-preset-save').disabled, true);
});

test('template library type filters compose with favorites and clear without deleting saved filters', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([
    { name: '风险收藏', template: 'risk', favorite: true, group: '值班' },
    { name: '摘要收藏', template: 'summary', favorite: true, group: '值班' },
    { name: '完整模板', template: 'full', favorite: false },
  ]);
  const type = control('type-filter');
  const list = control('library');
  const favorite = control('favorites-only');
  type.value = 'risk';
  type.dispatch('change');
  assert.deepEqual(list.children.map(option => option.value), ['', '风险收藏']);
  favorite.click();
  type.value = 'summary';
  type.dispatch('change');
  assert.deepEqual(list.children.map(option => option.value), ['', '摘要收藏']);
  control('filter-preset-name').value = '摘要筛选';
  control('filter-preset-name').dispatch('input');
  control('filter-preset-save').click();
  const presetKey = 'subhub.report-filter-presets.v1.11ht1wn';
  assert.deepEqual(JSON.parse(localStorage.getItem(presetKey)).entries[0].values,
    { search: '', favorites: true, group: '', template: 'summary' });

  type.value = 'all';
  type.dispatch('change');
  control('filter-preset').value = '摘要筛选';
  control('filter-preset').dispatch('change');
  control('filter-preset-preview').click();
  control('filter-preset-apply').click();
  assert.equal(type.value, 'summary');
  control('filters-clear').click();
  assert.equal(type.value, 'all');
  assert.equal(favorite.getAttribute('aria-pressed'), 'false');
  assert.equal(list.children.length, 4);
  assert.equal(JSON.parse(localStorage.getItem(presetKey)).entries.length, 1);
  assert.equal(view.document.activeElement, control('search'));
});

test('filter preset analytics ranks current matches and exports only preset metadata', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true, group: '工作' },
  ]);
  const search = control('search');
  const name = control('filter-preset-name');
  const save = control('filter-preset-save');
  search.value = '日报';
  search.dispatch('input');
  name.value = '命中日报';
  name.dispatch('input');
  save.click();
  search.value = '周报';
  search.dispatch('input');
  name.value = '周报预设';
  name.dispatch('input');
  save.click();
  const panel = view.body.querySelector('[data-source-card-read="share-template-library-filter-presets"]') ||
    view.body.querySelector('.source-card-filter-presets');
  const sort = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-sort"]');
  const rows = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-rows"]');
  assert.equal(rows.children.length, 2);
  sort.value = 'match';
  sort.dispatch('change');
  assert.match(rows.children[0].textContent, /周报预设.*完全命中当前筛选/);
  const exportJson = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]');
  exportJson.click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.report-filter-preset-analytics.v1');
  assert.equal(data.version, 6);
  assert.equal(data.kind, 'library');
  assert.deepEqual(data.filters, { sort: 'match', match: 'all', usage: 'all', recency: 'all', minimum_applications: null,
    maximum_applications: null, changed_field: 'all' });
  assert.deepEqual(data.rows.map(row => row.name), ['周报预设', '命中日报']);
  assert.deepEqual(data.rows.map(row => row.matches_current), [true, false]);
  assert.deepEqual(data.rows.map(row => [row.use_count, row.last_applied_utc, row.changed_field_labels.length]), [[0, null, 0], [0, null, 1]]);
  assert.deepEqual(data.summary, {
    available_presets: 2, filtered_presets: 2, exact_matches: 1, used_presets: 0, total_applications: 0,
    average_applications: 0, median_applications: 0, p90_applications: 0, maximum_applications: 0,
    field_distribution: [
      { field: '搜索词', changed_presets: 1, changed_preset_share_percent: 50, applications_on_changed_presets: 0 },
      { field: '仅看收藏', changed_presets: 0, changed_preset_share_percent: 0, applications_on_changed_presets: 0 },
      { field: '分组', changed_presets: 0, changed_preset_share_percent: 0, applications_on_changed_presets: 0 },
      { field: '类型', changed_presets: 0, changed_preset_share_percent: 0, applications_on_changed_presets: 0 },
    ],
    difference_patterns: [
      { changed_field_labels: ['完全命中'], preset_count: 1, applications: 0, preset_share_percent: 50 },
      { changed_field_labels: ['搜索词'], preset_count: 1, applications: 0, preset_share_percent: 50 },
    ],
    recency_distribution: [
      { bucket: '7d', label: '最近 7 日', presets: 0, applications: 0 },
      { bucket: '30d', label: '最近 8–30 日', presets: 0, applications: 0 },
      { bucket: 'older', label: '超过 30 日', presets: 0, applications: 0 },
      { bucket: 'never', label: '从未应用', presets: 2, applications: 0 },
      { bucket: 'future', label: '未来时间', presets: 0, applications: 0 },
    ],
    usage_distribution: [
      { bucket: '0', label: '0 次', presets: 2 },
      { bucket: '1-2', label: '1–2 次', presets: 0 },
      { bucket: '3-5', label: '3–5 次', presets: 0 },
      { bucket: '6-10', label: '6–10 次', presets: 0 },
      { bucket: '11+', label: '11 次以上', presets: 0 },
    ],
  });
  const patterns = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-pattern-rows"]');
  assert.deepEqual([...patterns.children].map(item => item.textContent), [
    '完全命中 · 1/2 套（50%） · 本机应用 0 次', '搜索词 · 1/2 套（50%） · 本机应用 0 次',
  ]);
  assert.doesNotMatch(JSON.stringify(data), /alice|报告数据|private/);
  panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-csv"]').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv.replace(/^\ufeff/, ''), /^schema,version,kind,filter_sort,filter_match,filter_usage,filter_recency,filter_changed_field,filter_minimum_applications,filter_maximum_applications,generated_at_utc,summary_available_presets,summary_filtered_presets,summary_exact_matches,summary_used_presets,summary_total_applications,summary_average_applications,summary_median_applications,summary_p90_applications,summary_maximum_applications,summary_field_distribution_json,summary_difference_patterns_json,summary_recency_distribution_json,summary_usage_distribution_json,name,order,changed_fields,field_count,matches_current,changed_field_labels,use_count,last_applied_utc\r\n/);
  assert.match(csv, /"命中日报",1,/);
  assert.match(csv, /"命中日报",1,1,4,false,"搜索词",0,\r?\n/);
  const matchFilter = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-match"]');
  const fieldFilter = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-field"]');
  matchFilter.value = 'changed';
  matchFilter.dispatch('change');
  assert.equal(rows.children.length, 1);
  assert.match(rows.children[0].textContent, /命中日报.*差异字段：搜索词/);
  fieldFilter.value = '搜索词';
  fieldFilter.dispatch('change');
  panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]').click();
  const filtered = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(filtered.rows.map(row => row.name), ['命中日报']);
  assert.deepEqual(filtered.filters, { sort: 'match', match: 'changed', usage: 'all', recency: 'all', minimum_applications: null,
    maximum_applications: null, changed_field: '搜索词' });
  assert.equal(filtered.summary.filtered_presets, 1);
  assert.equal(filtered.summary.exact_matches, 0);
  assert.deepEqual(filtered.summary.field_distribution[0], {
    field: '搜索词', changed_presets: 1, changed_preset_share_percent: 100, applications_on_changed_presets: 0,
  });
  const selectAnalytics = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-select-visible"]');
  const clearAnalyticsSelection = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-clear-selection"]');
  selectAnalytics.click();
  const shareBundle = panel.querySelector('.source-card-filter-preset-share-bundle');
  assert.equal(shareBundle.open, true);
  const shareBundleChoices = shareBundle.querySelectorAll('[data-source-card-read="share-template-filter-preset-share-bundle-choice"]');
  assert.deepEqual(shareBundleChoices.filter(input => input.checked).map(input => input.value), ['命中日报']);
  assert.equal(shareBundleChoices.find(input => input.value === '周报预设').checked, false);
  assert.equal(panel.querySelector('[data-source-card-read="share-template-filter-preset-share-bundle-delete-selected"]').disabled, false);
  assert.match(panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-selection-status"]').textContent, /已选择 1 套/);
  clearAnalyticsSelection.click();
  assert.equal(panel.querySelector('[data-source-card-read="share-template-filter-preset-share-bundle-delete-selected"]').disabled, true);
  assert.match(panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-selection-status"]').textContent, /已清空批量选择/);
  matchFilter.value = 'match';
  matchFilter.dispatch('change');
  assert.equal(rows.children.length, 0);
  assert.equal(panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]').disabled, true);
  matchFilter.value = 'all';
  fieldFilter.value = 'all';
  matchFilter.dispatch('change');
  localStorage.setItem('subhub.report-filter-presets.v1.11ht1wn', JSON.stringify({
    schema: 'subhub.report-filter-presets.v1', entries: [{ name: '其他标签', values: { search: '', favorites: false, group: '' } }],
  }));
  const staleButton = panel.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]');
  const filesBefore = view.files.length;
  staleButton.click();
  assert.equal(view.files.length, filesBefore);
  assert.match(view.body.textContent, /其他标签页已修改|无法核对本机预设/);
});

test('preset analytics filters usage and exports current use metadata after case-only rename', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([{ name: '来源', template: 'full' }]);
  const save = name => {
    control('search').value = name;
    control('search').dispatch('input');
    control('filter-preset-name').value = name;
    control('filter-preset-name').dispatch('input');
    control('filter-preset-save').click();
  };
  save('alpha');
  save('beta');
  const picker = control('filter-preset');
  picker.value = 'alpha';
  picker.dispatch('change');
  control('filter-preset-preview').click();
  control('filter-preset-apply').click();
  picker.value = 'alpha';
  picker.dispatch('change');
  control('filter-preset-name').value = 'Alpha';
  control('filter-preset-name').dispatch('input');
  control('filter-preset-rename').click();

  const usageKey = 'subhub.report-filter-presets.v1.11ht1wn.usage.v1';
  assert.deepEqual(JSON.parse(localStorage.getItem(usageKey)).entries.map(entry => [entry.name, entry.count]), [['Alpha', 1]]);
  const analytics = view.body.querySelector('.source-card-filter-presets');
  const usage = analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-usage"]');
  usage.value = 'used';
  usage.dispatch('change');
  const recency = analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-recency"]');
  recency.value = '7d';
  recency.dispatch('change');
  const minimumUses = analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-minimum-uses"]');
  const maximumUses = analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-maximum-uses"]');
  minimumUses.value = '1';
  maximumUses.value = '1';
  minimumUses.dispatch('input');
  const rows = analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-rows"]');
  assert.equal(rows.children.length, 1);
  assert.match(rows.textContent, /Alpha.*使用 1 次/);
  analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(report.filters, { sort: 'saved', match: 'all', usage: 'used', recency: '7d', minimum_applications: 1,
    maximum_applications: 1, changed_field: 'all' });
  assert.deepEqual(report.rows.map(row => [row.name, row.use_count]), [['Alpha', 1]]);
  assert.equal(report.summary.average_applications, 1);
  assert.equal(report.summary.median_applications, 1);
  assert.equal(report.summary.maximum_applications, 1);
  minimumUses.value = '2';
  minimumUses.dispatch('input');
  assert.equal(analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]').disabled, true);
  assert.match(analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-status"]').textContent, /应用次数范围无效/);
  minimumUses.value = '1';
  minimumUses.dispatch('input');
  analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-csv"]').click();
  assert.match(await view.files.at(-1).blob.text(), /"Alpha",1,0,4,true,"",1,"\d{4}-\d\d-\d\dT/);

  usage.value = 'unused';
  usage.dispatch('change');
  recency.value = 'all';
  recency.dispatch('change');
  minimumUses.value = '';
  maximumUses.value = '';
  minimumUses.dispatch('input');
  assert.deepEqual([...rows.children].map(row => row.querySelector('strong').textContent), ['beta']);
  usage.value = 'all';
  usage.dispatch('change');
  recency.value = 'all';
  recency.dispatch('change');
  const sort = analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-sort"]');
  sort.value = 'uses';
  sort.dispatch('change');
  assert.deepEqual([...rows.children].map(row => row.querySelector('strong').textContent), ['Alpha', 'beta']);
  analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-json"]').click();
  const usageSorted = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(usageSorted.filters.sort, 'uses');
  assert.deepEqual(usageSorted.rows.map(row => row.name), ['Alpha', 'beta']);
  sort.value = 'recent';
  sort.dispatch('change');
  assert.deepEqual([...rows.children].map(row => row.querySelector('strong').textContent), ['Alpha', 'beta']);
  analytics.querySelector('[data-source-card-read="share-template-filter-preset-analytics-export-csv"]').click();
  assert.match((await view.files.at(-1).blob.text()).replace(/^\ufeff/, ''), /^schema,version,kind,filter_sort,/);
});

test('preset bundle selections support keyboard-cancelable bulk deletion without touching current filters', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([{ name: '来源', template: 'full' }]);
  for (const name of ['alpha', 'beta']) {
    control('search').value = name;
    control('search').dispatch('input');
    control('filter-preset-name').value = name;
    control('filter-preset-name').dispatch('input');
    control('filter-preset-save').click();
  }
  const presetPanel = view.body.querySelector('.source-card-filter-presets');
  const choice = name => presetPanel.querySelectorAll('[data-source-card-read="share-template-filter-preset-share-bundle-choice"]')
    .find(input => input.value === name);
  const alpha = choice('alpha');
  alpha.checked = true;
  alpha.dispatch('change');
  control('filter-preset-share-bundle-delete-selected').click();
  assert.match(control('filter-preset-bundle-status').textContent, /将从本机删除 1 套预设（alpha）/);
  presetPanel.dispatch('keydown', { key: 'Escape' });
  assert.equal(JSON.parse(localStorage.getItem('subhub.report-filter-presets.v1.11ht1wn')).entries.length, 2);
  assert.match(control('filter-preset-bundle-status').textContent, /已取消批量删除/);

  choice('alpha').checked = true;
  choice('alpha').dispatch('change');
  control('filter-preset-share-bundle-delete-selected').click();
  const confirm = control('filter-preset-share-bundle-delete-confirm');
  assert.equal(confirm.disabled, false);
  confirm.click();
  assert.deepEqual(JSON.parse(localStorage.getItem('subhub.report-filter-presets.v1.11ht1wn')).entries.map(item => item.name), ['beta']);
  assert.equal(control('search').value, 'beta');
  assert.match(control('filter-preset-bundle-status').textContent, /已从本机删除 1 套预设/);
});

test('preset usage tracking never recreates a cross-tab-deleted usage record', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([{ name: '来源', template: 'full' }]);
  control('filter-preset-name').value = 'alpha';
  control('filter-preset-name').dispatch('input');
  control('filter-preset-save').click();
  const picker = control('filter-preset');
  const apply = () => {
    picker.value = 'alpha';
    picker.dispatch('change');
    control('filter-preset-preview').click();
    control('filter-preset-apply').click();
  };
  apply();
  const usageKey = 'subhub.report-filter-presets.v1.11ht1wn.usage.v1';
  assert.notEqual(localStorage.getItem(usageKey), null);
  localStorage.removeItem(usageKey);
  apply();
  assert.equal(localStorage.getItem(usageKey), null);
  assert.match(view.body.querySelector('[data-source-card-read="share-template-filter-preset-usage-summary"]').textContent,
    /其他标签页删除或更新了使用记录/);
});

test('filter preset applications can be undone once without overwriting later filter edits', async () => {
  const { control } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true, group: '工作' },
  ]);
  const search = control('search');
  const favorite = control('favorites-only');
  const group = control('group-filter');
  const name = control('filter-preset-name');
  const picker = control('filter-preset');
  const save = control('filter-preset-save');
  const preview = control('filter-preset-preview');
  const apply = control('filter-preset-apply');
  const undo = control('filter-preset-undo-apply');
  search.value = '目标';
  search.dispatch('input');
  favorite.click();
  group.value = 'group:工作';
  group.dispatch('change');
  name.value = '工作筛选';
  name.dispatch('input');
  save.click();

  search.value = '临时选择';
  search.dispatch('input');
  favorite.click();
  group.value = '';
  group.dispatch('change');
  picker.value = '工作筛选';
  picker.dispatch('change');
  preview.click();
  apply.click();
  assert.equal(search.value, '目标');
  assert.equal(favorite.getAttribute('aria-pressed'), 'true');
  assert.equal(group.value, 'group:工作');
  assert.equal(undo.disabled, false);

  undo.click();
  assert.equal(search.value, '临时选择');
  assert.equal(favorite.getAttribute('aria-pressed'), 'false');
  assert.equal(group.value, '');
  assert.equal(undo.disabled, true);

  picker.value = '工作筛选';
  picker.dispatch('change');
  preview.click();
  apply.click();
  search.value = '用户后来选择';
  search.dispatch('input');
  undo.click();
  assert.equal(search.value, '用户后来选择');
  assert.match(control('filter-preset-status').textContent, /撤销已失效.*没有恢复旧筛选/);
  assert.equal(undo.disabled, true);
});

test('filter preset bundles export portable data and preview merge choices without applying filters', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const key = 'subhub.report-filter-presets.v1.11ht1wn';
  const search = control('search');
  const name = control('filter-preset-name');
  search.value = '本页当前搜索';
  search.dispatch('input');
  name.value = '本机日报';
  name.dispatch('input');
  control('filter-preset-save').click();

  control('filter-preset-bundle-export').click();
  const archive = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(archive.schema, 'subhub.report-filter-presets-transfer.v1');
  assert.equal(archive.version, 1);
  assert.equal(archive.kind, 'library');
  assert.deepEqual(archive.entries, [{ name: '本机日报', values: { search: '本页当前搜索', favorites: false, group: '', template: 'all' } }]);
  assert.doesNotMatch(JSON.stringify(archive), /alice|节点|日报.*risk|报告/);

  const input = control('filter-preset-bundle-input');
  const mode = control('filter-preset-bundle-mode');
  const preview = control('filter-preset-bundle-preview');
  const apply = control('filter-preset-bundle-apply');
  const status = control('filter-preset-bundle-status');
  const remote = {
    schema: archive.schema,
    version: 1,
    kind: 'library',
    entries: [
      { name: '本机日报', values: { search: '外部搜索', favorites: true, group: '' } },
      { name: '外部周报', values: { search: '', favorites: false, group: '' } },
    ],
  };
  input.value = JSON.stringify(remote);
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, false);
  assert.match(control('filter-preset-bundle-preview-result').textContent, /本机日报.*保留本机同名项.*外部周报.*新增/);
  assert.equal(JSON.parse(localStorage.getItem(key)).entries.length, 1);
  assert.equal(search.value, '本页当前搜索');
  apply.click();
  let stored = JSON.parse(localStorage.getItem(key));
  assert.deepEqual(stored.entries.map(entry => entry.name), ['本机日报', '外部周报']);
  assert.equal(stored.entries[0].values.search, '本页当前搜索');
  assert.equal(search.value, '本页当前搜索');
  assert.match(status.textContent, /当前筛选保持不变/);

  remote.entries[0].values.search = '明确替换';
  input.value = JSON.stringify(remote);
  input.dispatch('input');
  mode.value = 'merge-replace';
  mode.dispatch('change');
  preview.click();
  assert.match(control('filter-preset-bundle-preview-result').textContent, /本机日报.*替换本机同名项/);
  apply.click();
  stored = JSON.parse(localStorage.getItem(key));
  assert.equal(stored.entries[0].values.search, '明确替换');
  assert.equal(search.value, '本页当前搜索');

  remote.entries = [{ name: '整库替换', values: { search: '不会套用', favorites: false, group: '' } }];
  input.value = JSON.stringify(remote);
  input.dispatch('input');
  mode.value = 'replace';
  mode.dispatch('change');
  preview.click();
  assert.match(control('filter-preset-bundle-preview-result').textContent, /本机日报.*将从本机移除/);
  apply.click();
  stored = JSON.parse(localStorage.getItem(key));
  assert.deepEqual(stored.entries.map(entry => entry.name), ['整库替换']);
  assert.equal(search.value, '本页当前搜索');
});

test('filter preset bundle imports validate scope and abort stale cross-tab snapshots', async () => {
  const { control, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();
  const exportFilter = control('bulk-history-undo-exports-filter');
  exportFilter.value = 'json';
  exportFilter.dispatch('change');
  const exportName = control('bulk-history-undo-exports-filter-preset-name');
  exportName.value = 'JSON 导出';
  exportName.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();
  const key = 'subhub.report-filter-presets.v1.11ht1wn.exports';
  const initial = JSON.parse(localStorage.getItem(key));
  const input = control('bulk-history-undo-exports-filter-preset-bundle-input');
  const preview = control('bulk-history-undo-exports-filter-preset-bundle-preview');
  const apply = control('bulk-history-undo-exports-filter-preset-bundle-apply');
  const status = control('bulk-history-undo-exports-filter-preset-bundle-status');
  const bundle = { schema: 'subhub.report-filter-presets-transfer.v1', version: 1, kind: 'library', entries: [] };
  input.value = JSON.stringify(bundle);
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, true);
  assert.match(status.textContent, /只能导入导出历史预设/);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), initial);

  bundle.kind = 'exports';
  bundle.entries = [{ name: '其他 JSON', values: { format: 'json', result: '', from: '', to: '' } }];
  input.value = JSON.stringify(bundle);
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, false);
  localStorage.setItem(key, JSON.stringify({ schema: 'subhub.report-filter-presets.v1', entries: [{ name: '另一标签', values: { format: 'csv', result: '', from: '', to: '' } }] }));
  apply.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(key)).entries.map(entry => entry.name), ['另一标签']);
  assert.equal(apply.disabled, true);
  assert.match(control('bulk-history-undo-exports-filter-preset-status').textContent, /无法核对本机预设或其他标签页已修改/);
});

test('template filter presets share only filter values through a reviewed, stale-safe code', async () => {
  const { control, copied, view, downloadOptions } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const search = control('search');
  search.value = 'private search';
  search.dispatch('input');
  const name = control('filter-preset-name');
  name.value = '私人预设名称';
  name.dispatch('input');
  control('filter-preset-save').click();
  const picker = control('filter-preset');
  picker.value = '私人预设名称';
  picker.dispatch('change');

  const generate = control('filter-preset-share-generate');
  generate.click();
  const code = control('filter-preset-share-output').value;
  const prefix = 'subhub-filter-preset.v1:';
  assert.ok(code.startsWith(prefix));
  assert.deepEqual(JSON.parse(decodeURIComponent(code.slice(prefix.length))), {
    kind: 'library', values: { search: 'private search', favorites: false, group: '', template: 'all' },
  });
  assert.doesNotMatch(code, /alice|私人预设名称|日报/);
  control('filter-preset-share-copy').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copied, [code]);
  downloadOptions.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied'); };
  control('filter-preset-share-copy').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.document.activeElement, control('filter-preset-share-output'));
  assert.match(control('filter-preset-share-status').textContent, /剪贴板不可用，请手动复制/);

  const input = control('filter-preset-share-input');
  const preview = control('filter-preset-share-preview');
  const apply = control('filter-preset-share-apply');
  search.value = '=1+1';
  input.value = code;
  input.dispatch('input');
  preview.click();
  assert.equal(apply.disabled, false);
  assert.match(control('filter-preset-share-status').textContent, /已预览/);
  control('filter-preset-share-export-json').click();
  const comparison = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(comparison.schema, 'subhub.filter-preset-comparison.v1');
  assert.equal(comparison.kind, 'library');
  assert.deepEqual(comparison.fields[0], { field: '搜索词', current: '=1+1', shared: 'private search', changed: true });
  assert.doesNotMatch(JSON.stringify(comparison), /alice|私人预设名称|日报/);
  control('filter-preset-share-export-csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv, /"搜索词","'=1\+1","private search",true/);
  assert.match(control('filter-preset-share-status').textContent, /可能含搜索词或分组名称/);
  search.value = 'changed after preview';
  apply.dispatch('click');
  assert.equal(search.value, 'changed after preview');
  assert.equal(apply.disabled, true);
  assert.match(control('filter-preset-share-status').textContent, /已变化，请重新预览/);

  input.value = code;
  input.dispatch('input');
  preview.click();
  apply.click();
  assert.equal(search.value, 'private search');
  assert.match(control('filter-preset-share-status').textContent, /已套用分享筛选/);
  assert.equal(control('filter-preset-share-input').value, '');
});

test('filter preset sharing selects a portable subset and requires a receiver-side merge preview', async () => {
  const sender = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const savePreset = (presetName, query) => {
    sender.control('search').value = query;
    sender.control('search').dispatch('input');
    sender.control('filter-preset-name').value = presetName;
    sender.control('filter-preset-name').dispatch('input');
    sender.control('filter-preset-save').click();
  };
  savePreset('每日检查', 'private daily');
  savePreset('周末检查', 'private weekly');
  const marker = '[data-source-card-read="share-template-filter-preset-share-bundle-choice"]';
  const bundleControl = kind => sender.control(`filter-preset-share-bundle-${kind}`);
  const choices = () => sender.view.body.querySelectorAll(marker);
  const shareSearch = bundleControl('search');
  const selectionStatus = bundleControl('selection-status');
  shareSearch.value = '每日';
  shareSearch.dispatch('input');
  assert.equal(choices().length, 1);
  assert.match(selectionStatus.textContent, /搜索命中 1\/2 套 · 已选 0 套/);
  bundleControl('select-visible').click();
  assert.equal(choices()[0].checked, true);
  assert.match(selectionStatus.textContent, /已选 1 套 · 分享码约 \d+ \/ 32,768 字符/);
  shareSearch.value = '没有匹配';
  shareSearch.dispatch('input');
  assert.equal(choices().length, 0);
  assert.match(selectionStatus.textContent, /搜索命中 0\/2 套 · 已选 1 套/);
  shareSearch.value = '';
  shareSearch.dispatch('input');
  bundleControl('clear-selection').click();
  assert.match(selectionStatus.textContent, /已选 0 套/);
  assert.equal(bundleControl('generate').disabled, true);
  shareSearch.value = '检查';
  shareSearch.dispatch('input');
  bundleControl('select-visible').click();
  assert.equal(choices().length, 2);
  assert.ok(choices().every(choice => choice.checked));
  assert.match(selectionStatus.textContent, /已选 2 套 · 分享码约 \d+ \/ 32,768 字符/);
  sender.control('filter-preset-share-bundle-generate').click();
  const code = sender.control('filter-preset-share-bundle-output').value;
  const prefix = 'subhub-filter-preset-bundle.v1:';
  assert.ok(code.startsWith(prefix));
  const payload = JSON.parse(decodeURIComponent(code.slice(prefix.length)));
  assert.equal(payload.schema, 'subhub.report-filter-presets-transfer.v1');
  assert.equal(payload.kind, 'library');
  assert.deepEqual(payload.entries.map(entry => [entry.name, entry.values.search]), [
    ['每日检查', 'private daily'], ['周末检查', 'private weekly'],
  ]);
  assert.doesNotMatch(code, /alice|subhub\.report-template-library/);
  assert.match(sender.control('filter-preset-bundle-status').textContent, /包含名称和筛选值/);

  const receiver = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const input = receiver.control('filter-preset-share-bundle-input');
  input.value = code;
  input.dispatch('input');
  const preview = receiver.control('filter-preset-share-bundle-preview');
  const apply = receiver.control('filter-preset-share-bundle-apply');
  preview.click();
  assert.equal(apply.disabled, false);
  assert.match(receiver.control('filter-preset-share-bundle-preview-result').textContent, /每日检查.*新增.*周末检查.*新增/);
  assert.equal(receiver.control('search').value, '');
  const key = 'subhub.report-filter-presets.v1.11ht1wn';
  assert.equal(receiver.localStorage.getItem(key), null);
  apply.click();
  const imported = JSON.parse(receiver.localStorage.getItem(key));
  assert.deepEqual(imported.entries.map(entry => entry.name), ['每日检查', '周末检查']);
  assert.equal(receiver.control('search').value, '');
  assert.match(receiver.control('filter-preset-bundle-status').textContent, /当前筛选保持不变/);

  input.value = code;
  input.dispatch('input');
  preview.click();
  const replacement = JSON.stringify({ schema: imported.schema, entries: [{ name: '外部并发项', values: { search: '', favorites: false, group: '' } }] });
  receiver.localStorage.setItem(key, replacement);
  apply.click();
  assert.equal(receiver.localStorage.getItem(key), replacement);
  assert.match(receiver.control('filter-preset-bundle-status').textContent, /预设库或分享预览已变化/);
});

test('late filter preset copy results cannot report a replaced share code as copied', async () => {
  for (const reject of [false, true]) {
    let resolveCopy, rejectCopy;
    const clipboard = new Promise((resolve, rejectPromise) => { resolveCopy = resolve; rejectCopy = rejectPromise; });
    const sender = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }], false, webcrypto, Date,
      { navigator: { clipboard: { writeText: () => clipboard } } });
    const savePreset = (name, search) => {
      sender.control('search').value = search;
      sender.control('search').dispatch('input');
      sender.control('filter-preset-name').value = name;
      sender.control('filter-preset-name').dispatch('input');
      sender.control('filter-preset-save').click();
    };
    savePreset('每日检查', 'private daily');
    savePreset('周末检查', 'private weekly');
    const marker = '[data-source-card-read="share-template-filter-preset-share-bundle-choice"]';
    const control = kind => sender.control(`filter-preset-share-bundle-${kind}`);
    control('search').value = '检查';
    control('search').dispatch('input');
    control('select-visible').click();
    control('generate').click();
    const firstCode = control('output').value;
    const copyPending = control('copy').events.click();
    const firstChoice = sender.view.body.querySelectorAll(marker)[0];
    firstChoice.checked = false;
    firstChoice.dispatch('change');
    control('generate').click();
    assert.notEqual(control('output').value, firstCode);
    if (reject) rejectCopy(new Error('clipboard denied')); else resolveCopy();
    await copyPending;
    const status = sender.control('filter-preset-bundle-status').textContent;
    assert.doesNotMatch(status, /已复制多预设分享码/);
    assert.match(status, /已生成 1 套/);
  }
});

test('filter preset share codes reject malformed, oversized and cross-kind values without changing filters', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const presetName = control('filter-preset-name');
  presetName.value = '共享';
  presetName.dispatch('input');
  control('filter-preset-save').click();
  const preset = control('filter-preset');
  preset.value = '共享';
  preset.dispatch('change');
  control('filter-preset-share-generate').click();
  const libraryCode = control('filter-preset-share-output').value;
  const input = control('filter-preset-share-input');
  const preview = control('filter-preset-share-preview');
  for (const invalid of [
    'subhub-filter-preset.v2:{}',
    'subhub-filter-preset.v1:%not-json',
    `subhub-filter-preset.v1:${encodeURIComponent(JSON.stringify({ kind: 'library', values: { search: 'x'.repeat(81), favorites: false, group: '' } }))}`,
    `subhub-filter-preset.v1:${'x'.repeat(2049)}`,
  ]) {
    input.value = invalid;
    input.dispatch('input');
    preview.click();
    assert.equal(control('filter-preset-share-apply').disabled, true);
    assert.match(control('filter-preset-share-status').textContent, /版本、长度和筛选条件/);
  }

  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();
  const exportFilter = control('bulk-history-undo-exports-filter');
  const exportName = control('bulk-history-undo-exports-filter-preset-name');
  exportFilter.value = 'json';
  exportFilter.dispatch('change');
  exportName.value = 'JSON 记录';
  exportName.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();
  const exportPreset = control('bulk-history-undo-exports-filter-preset');
  exportPreset.value = 'JSON 记录';
  exportPreset.dispatch('change');
  control('bulk-history-undo-exports-filter-preset-share-generate').click();
  const exportCode = control('bulk-history-undo-exports-filter-preset-share-output').value;
  const prefix = 'subhub-filter-preset.v1:';
  assert.deepEqual(JSON.parse(decodeURIComponent(exportCode.slice(prefix.length))), {
    kind: 'exports', values: { format: 'json', result: '', window: 'custom', from: '', to: '', minRestored: '', maxRestored: '', minSkipped: '', maxSkipped: '',
      minBatches: '', maxBatches: '', trendWindow: '7', trendMetric: 'total', search: '' },
  });
  const exportInput = control('bulk-history-undo-exports-filter-preset-share-input');
  exportInput.value = libraryCode;
  exportInput.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-share-preview').click();
  assert.equal(control('bulk-history-undo-exports-filter-preset-share-apply').disabled, true);
  assert.match(control('bulk-history-undo-exports-filter-preset-share-status').textContent, /版本、长度和筛选条件/);
  assert.equal(exportFilter.value, 'json');
  assert.doesNotMatch(JSON.stringify(JSON.parse(localStorage.getItem('subhub.report-filter-presets.v1.11ht1wn'))), /日报|alice|归档/);
  assert.ok(view.files.length > 0);
});

test('undo export-history filter presets save only filter fields and do not include export records', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();
  const panel = control('bulk-history-undo-exports');
  const format = control('bulk-history-undo-exports-filter');
  const preset = control('bulk-history-undo-exports-filter-preset');
  const name = control('bulk-history-undo-exports-filter-preset-name');
  format.value = 'json';
  format.dispatch('change');
  name.value = 'JSON 撤销';
  name.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();
  const stored = JSON.parse(localStorage.getItem('subhub.report-filter-presets.v1.11ht1wn.exports'));
  assert.deepEqual(stored.entries, [{ name: 'JSON 撤销', values: {
    format: 'json', result: '', window: 'custom', from: '', to: '', minRestored: '', maxRestored: '', minSkipped: '', maxSkipped: '',
    minBatches: '', maxBatches: '', trendWindow: '7', trendMetric: 'total', search: '',
  } }]);
  format.value = '';
  format.dispatch('change');
  preset.value = 'JSON 撤销';
  preset.dispatch('change');
  assert.equal(format.value, '');
  control('bulk-history-undo-exports-filter-preset-preview').click();
  assert.match(control('bulk-history-undo-exports-filter-preset-preview-result').textContent, /格式 · 不限 → JSON 撤销结果/);
  control('bulk-history-undo-exports-filter-preset-apply').click();
  assert.equal(format.value, 'json');
  assert.equal(panel.querySelector('[data-source-card-read="share-template-bulk-history-undo-exports-list"]').children.length, 1);
  assert.doesNotMatch(JSON.stringify(stored), /日报|归档|alice|template/);
  assert.ok(view.files.length > 0);
});

test('legacy undo export presets migrate with open batch limits and default trend context', async () => {
  const { control, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();
  const key = 'subhub.report-filter-presets.v1.11ht1wn.exports';
  const schema = 'subhub.report-filter-presets.v1';
  localStorage.setItem(key, JSON.stringify({ schema, entries: [{ name: '旧版预设', values: {
    format: 'json', result: '', from: '', to: '', minRestored: '0', maxRestored: '', minSkipped: '', maxSkipped: '',
  } }] }));
  control('bulk-history-undo-exports-filter-preset-refresh').click();
  const picker = control('bulk-history-undo-exports-filter-preset');
  picker.value = '旧版预设';
  picker.dispatch('change');
  control('bulk-history-undo-exports-filter-preset-preview').click();
  control('bulk-history-undo-exports-filter-preset-apply').click();
  assert.equal(control('bulk-history-undo-exports-filter').value, 'json');
  assert.equal(control('bulk-history-undo-exports-batches-min').value, '');
  assert.equal(control('bulk-history-undo-exports-batches-max').value, '');
  assert.equal(control('bulk-history-undo-exports-trend-window').value, '7');
  assert.equal(control('bulk-history-undo-exports-trend-metric').value, 'total');
});

test('template search matches normalized names and built-in types, clears by keyboard and protects hidden selections', async () => {
  const entries = [{ name: 'Café Ops', template: 'risk' }, { name: '周报', template: 'summary' }];
  const { view, reader, control, stored, copied } = await templateLibraryFixture(entries);
  const search = control('search');
  const clear = control('search-clear');
  const results = control('results');
  const list = control('library');
  const name = control('name');
  const remove = control('library-delete');
  const options = () => list.children.map(option => option.value);
  const filter = query => {
    search.value = query;
    search.dispatch('input');
  };
  assert.equal(search.type, 'search');
  assert.equal(search.getAttribute('aria-describedby'), results.id);
  assert.equal(results.getAttribute('aria-live'), 'polite');
  assert.equal(clear.disabled, true);
  filter('  CAFE\u0301  ');
  assert.deepEqual(options(), ['', 'Café Ops']);
  assert.match(results.textContent, /1\/2/);
  search.focus();
  search.dispatch('keydown', { key: 'Enter', isComposing: true });
  assert.equal(view.document.activeElement, search);
  search.dispatch('keydown', { key: 'Enter' });
  assert.equal(view.document.activeElement, list);
  list.value = 'Café Ops';
  list.dispatch('change');
  remove.click();
  assert.equal(remove.textContent, '确认删除');
  filter('RISK');
  assert.equal(list.value, 'Café Ops');
  assert.equal(remove.textContent, '删除所选模板');
  remove.click();
  search.dispatch('keydown', { key: 'Escape' });
  assert.equal(search.value, 'RISK');
  assert.equal(control('library-cancel').hidden, true);
  filter('摘要');
  assert.deepEqual(options(), ['', '周报']);
  assert.equal(list.value, '');
  assert.equal(name.value, '');
  list.value = 'Café Ops';
  list.dispatch('change');
  for (const action of ['library-apply', 'library-copy', 'library-favorite', 'library-delete']) {
    assert.equal(control(action).disabled, true);
    control(action).click();
  }
  name.value = 'café ops';
  name.dispatch('input');
  assert.equal(control('save').disabled, true);
  assert.match(view.body.textContent, /同名模板已被隐藏/);
  assert.equal(reader.control('report-template').value, 'full');
  assert.deepEqual(copied, []);
  filter('不存在的名称');
  assert.deepEqual(options(), ['']);
  assert.equal(list.disabled, true);
  assert.match(results.textContent, /没有匹配/);
  clear.click();
  assert.equal(view.document.activeElement, search);
  assert.equal(search.value, '');
  assert.equal(list.value, '');
  assert.deepEqual(options(), ['', 'Café Ops', '周报']);
  filter('周报');
  search.dispatch('keydown', { key: 'Escape' });
  assert.equal(search.value, '');
  assert.deepEqual(stored(), entries);
});

test('stars persist per account through same-name saves and preview updates without changing share codes', async () => {
  const other = { name: '另一项', template: 'risk' };
  const { view, reader, control, switchUser, stored, copied } = await templateLibraryFixture([{ name: 'Daily', template: 'full' }, other]);
  const list = control('library');
  const favorite = control('library-favorite');
  const only = control('favorites-only');
  const search = control('search');
  const template = reader.control('report-template');
  list.value = 'Daily';
  list.dispatch('change');
  assert.equal(favorite.getAttribute('aria-pressed'), 'false');
  control('library-delete').click();
  favorite.click();
  assert.equal(control('library-cancel').hidden, true);
  assert.equal(favorite.getAttribute('aria-pressed'), 'true');
  assert.match(list.textContent, /★ Daily/);
  assert.deepEqual(stored(), [{ name: 'Daily', template: 'full', favorite: true }, other]);
  only.click();
  assert.equal(only.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(list.children.map(option => option.value), ['', 'Daily']);
  template.value = 'summary';
  template.dispatch('change');
  control('name').value = ' daily ';
  control('name').dispatch('input');
  control('save').click();
  assert.deepEqual(stored(), [{ name: 'daily', template: 'summary', favorite: true }, other]);
  template.value = 'changes';
  template.dispatch('change');
  control('create').click();
  const code = control('code').value;
  control('import-code').value = code;
  control('preview').click();
  control('import-save').click();
  assert.deepEqual(stored(), [{ name: 'daily', template: 'changes', favorite: true }, other]);
  control('library-copy').click();
  assert.deepEqual(copied, [code]);
  assert.doesNotMatch(decodeURIComponent(code), /daily|favorite|★/i);
  search.value = '风险';
  search.dispatch('input');
  assert.equal(list.disabled, true);
  assert.equal(favorite.disabled, true);
  switchUser('bob');
  assert.equal(control('search').value, '');
  assert.equal(control('favorites-only').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(control('library').children.map(option => option.value), ['']);
  switchUser('alice');
  await reader.read(view.files[0].blob);
  const restored = control('library');
  assert.match(restored.textContent, /★ daily · 仅差异/);
  restored.value = 'daily';
  restored.dispatch('change');
  control('favorites-only').click();
  control('library-favorite').click();
  assert.deepEqual(stored(), [{ name: 'daily', template: 'changes' }, other]);
  assert.equal(restored.value, '');
  assert.equal(control('name').value, '');
  assert.equal(control('library-apply').disabled, true);
  assert.equal(view.document.activeElement, control('favorites-only'));
  assert.match(control('results').textContent, /暂无星标收藏/);
  control('favorites-only').click();
  assert.deepEqual(restored.children.map(option => option.value), ['', 'daily', '另一项']);
});

test('star changes reject invalid records, stale storage and failed writes without overwriting templates', async () => {
  const entry = { name: '日报', template: 'full' };
  for (const invalid of [{ ...entry, favorite: 'true' }, { ...entry, favorite: true, extra: 1 }]) {
    const { control, stored } = await templateLibraryFixture([invalid]);
    assert.equal(control('search').disabled, true);
    assert.equal(control('library-favorite').disabled, true);
    assert.equal(control('save').disabled, true);
    assert.deepEqual(stored(), [invalid]);
  }
  const { view, control, stored, replace } = await templateLibraryFixture([entry], true);
  const list = control('library');
  list.value = entry.name;
  list.dispatch('change');
  control('library-favorite').click();
  assert.match(view.body.textContent, /无法写入本机模板库/);
  assert.equal(control('library-favorite').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(stored(), [entry]);
  replace([{ ...entry, favorite: true }]);
  control('library-favorite').click();
  assert.match(view.body.textContent, /本机模板库已更改.*操作已取消/);
  assert.equal(list.value, '');
  assert.match(list.textContent, /★ 日报/);
  assert.deepEqual(stored(), [{ ...entry, favorite: true }]);
});

test('favorite groups reuse normalized names, survive updates and stay out of other accounts and share codes', async () => {
  const daily = { name: 'Daily', template: 'full' };
  const weekly = { name: '周报', template: 'summary', favorite: true };
  const { view, reader, control, switchUser, stored, copied } = await templateLibraryFixture([daily, weekly]);
  const list = control('library');
  const group = control('group-name');
  const assign = control('library-group');
  list.value = daily.name;
  list.dispatch('change');
  assert.equal(group.disabled, true);
  control('library-favorite').click();
  assert.equal(group.disabled, false);
  group.value = '  Cafe\u0301 Ops  ';
  group.dispatch('input');
  assign.click();
  assert.equal(group.value, 'Café Ops');
  assert.equal(view.document.activeElement, group);
  assert.equal(assign.disabled, true);
  assert.match(list.textContent, /★ Daily · 完整报告 · Café Ops/);
  list.value = weekly.name;
  list.dispatch('change');
  assert.equal(group.value, '');
  group.value = 'CAFÉ OPS';
  group.dispatch('input');
  assign.click();
  assert.deepEqual(control('group-filter').children.map(item => item.value), ['', 'ungrouped', 'group:Café Ops']);
  assert.deepEqual(stored(), [{ ...daily, favorite: true, group: 'Café Ops' }, { ...weekly, group: 'Café Ops' }]);
  group.value = '无效\u200b';
  group.dispatch('input');
  assert.equal(assign.disabled, true);
  assert.match(view.body.textContent, /组名，不能包含控制字符/);
  group.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(group.value, '无效\u200b');
  group.dispatch('keydown', { key: 'Escape' });
  assert.equal(group.value, 'Café Ops');
  control('save').click();
  assert.deepEqual(stored()[1], { ...weekly, template: 'full', group: 'Café Ops' });
  const template = reader.control('report-template');
  template.value = 'risk';
  template.dispatch('change');
  control('create').click();
  const code = control('code').value;
  control('import-code').value = code;
  control('preview').click();
  control('import-save').click();
  assert.deepEqual(stored()[1], { ...weekly, template: 'risk', group: 'Café Ops' });
  control('library-copy').click();
  assert.deepEqual(copied, [code]);
  assert.doesNotMatch(decodeURIComponent(code), /Café Ops|周报|favorite/i);
  switchUser('bob');
  assert.doesNotMatch(view.body.textContent, /Café Ops/);
  assert.equal(control('group-name').value, '');
  switchUser('alice');
  await reader.read(view.files[0].blob);
  assert.match(control('group-filter').textContent, /Café Ops/);
  assert.equal(control('group-filter').value, '');
});

test('group filters intersect with search and clear selections when moving, ungrouping or removing stars', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '工作' };
  const weekly = { name: '周报', template: 'summary', favorite: true, group: '工作' };
  const other = { name: '其他', template: 'risk' };
  const { view, control, stored } = await templateLibraryFixture([daily, weekly, other]);
  const list = control('library');
  const group = control('group-filter');
  const options = () => list.children.map(item => item.value);
  list.value = other.name;
  list.dispatch('change');
  group.value = 'group:工作';
  group.dispatch('change');
  assert.equal(control('favorites-only').getAttribute('aria-pressed'), 'true');
  assert.equal(list.value, '');
  assert.deepEqual(options(), ['', daily.name, weekly.name]);
  control('name').value = other.name;
  control('name').dispatch('input');
  assert.equal(control('save').disabled, true);
  control('search').value = '风险';
  control('search').dispatch('input');
  assert.deepEqual(options(), ['', daily.name]);
  list.value = daily.name;
  list.dispatch('change');
  control('library-delete').click();
  control('library-ungroup').click();
  assert.equal(control('library-cancel').hidden, true);
  assert.deepEqual(stored()[0], { name: daily.name, template: 'risk', favorite: true });
  assert.equal(list.disabled, true);
  assert.equal(control('group-name').value, '');
  assert.equal(view.document.activeElement, group);
  list.value = daily.name;
  list.dispatch('change');
  assert.equal(control('library-group').disabled, true);
  assert.equal(control('library-ungroup').disabled, true);
  group.value = 'ungrouped';
  group.dispatch('change');
  assert.deepEqual(options(), ['', daily.name]);
  list.value = daily.name;
  list.dispatch('change');
  control('group-name').value = '个人';
  control('group-name').dispatch('input');
  control('library-group').click();
  assert.equal(stored()[0].group, '个人');
  assert.equal(list.value, '');
  control('search-clear').click();
  group.value = 'group:工作';
  group.dispatch('change');
  list.value = weekly.name;
  list.dispatch('change');
  control('library-favorite').click();
  assert.deepEqual(stored()[1], { name: weekly.name, template: 'summary' });
  assert.deepEqual(group.children.map(item => item.value), ['', 'ungrouped', 'group:个人']);
  assert.equal(group.value, '');
  assert.equal(list.value, '');
  assert.deepEqual(options(), ['', daily.name]);
  group.value = 'group:个人';
  group.dispatch('change');
  control('favorites-only').click();
  assert.equal(group.value, '');
  assert.deepEqual(options(), ['', daily.name, weekly.name, other.name]);
});

test('group edits protect invalid, read-only and concurrently changed libraries', async () => {
  const entry = { name: '周报', template: 'summary', favorite: true, group: '工作' };
  for (const invalid of [{ ...entry, favorite: false }, { ...entry, group: '' }, { ...entry, group: 'a'.repeat(41) }, { ...entry, group: 42 }]) {
    const { control, stored } = await templateLibraryFixture([invalid]);
    assert.equal(control('group-filter').disabled, true);
    assert.equal(control('save').disabled, true);
    assert.deepEqual(stored(), [invalid]);
  }
  const { view, control, stored, replace } = await templateLibraryFixture([entry], true);
  const list = control('library');
  list.value = entry.name;
  list.dispatch('change');
  control('library-ungroup').click();
  assert.match(view.body.textContent, /无法写入本机模板库/);
  assert.equal(control('group-name').value, entry.group);
  assert.deepEqual(stored(), [entry]);
  const changed = { ...entry, group: '另一页' };
  replace([changed]);
  control('library-ungroup').click();
  assert.equal(list.value, '');
  assert.equal(control('group-name').value, '');
  assert.match(control('group-filter').textContent, /另一页/);
  assert.match(view.body.textContent, /本机模板库已更改.*操作已取消/);
  assert.deepEqual(stored(), [changed]);
});

test('bulk grouping previews only visible favorites, skips unchanged entries and commits once without changing share codes', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '工作' };
  const weekly = { name: '周报', template: 'summary', favorite: true };
  const monthly = { name: '月报', template: 'full', favorite: true, group: 'Café Ops' };
  const hidden = { ...daily, name: '其他' };
  const ordinary = { name: '简报', template: 'full' };
  const entries = [daily, weekly, monthly, hidden, ordinary];
  const { view, control, stored, writes } = await templateLibraryFixture(entries);
  control('create').click();
  const code = control('code').value;
  control('search').value = '报';
  control('search').dispatch('input');
  const picks = view.body.querySelectorAll('[data-source-card-read="share-template-bulk-pick"]');
  assert.deepEqual(picks.map(pick => pick.value), ['日报', '周报', '月报']);
  assert.ok(picks.every(pick => pick.type === 'checkbox' && pick.closest('label').textContent.includes(pick.value)));
  const group = control('bulk-group-name');
  const assign = control('bulk-group');
  const preview = control('bulk-preview');
  const confirm = control('bulk-confirm');
  assert.equal(group.getAttribute('list'), control('group-name').getAttribute('list'));
  assert.equal(confirm.getAttribute('aria-describedby'), preview.id);
  assert.equal(confirm.disabled, true);
  control('bulk-all').click();
  assert.ok(picks.every(pick => pick.checked));
  assert.equal(view.document.activeElement, control('bulk-clear'));
  control('bulk-clear').click();
  assert.ok(picks.every(pick => !pick.checked));
  assert.equal(control('bulk-ungroup').disabled, true);
  picks[0].checked = true;
  picks[0].dispatch('change');
  assert.match(control('bulk-count').textContent, /1\/3/);
  group.value = '  Cafe\u0301 OPS  ';
  group.dispatch('input');
  assign.click();
  assert.match(preview.textContent, /1 项收藏移入“Café Ops”.*日报/);
  assert.doesNotMatch(preview.textContent, /周报|月报|其他|简报|空组/);
  assert.equal(view.document.activeElement, confirm);
  confirm.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(confirm.hidden, false);
  confirm.dispatch('keydown', { key: 'Escape' });
  assert.equal(view.document.activeElement, assign);
  assert.equal(confirm.hidden, true);
  assert.equal(picks[0].checked, true);
  control('bulk-all').click();
  assign.click();
  assert.match(preview.textContent, /2 项收藏移入“Café Ops”.*日报.*周报.*跳过 1 项/);
  assert.doesNotMatch(preview.textContent, /空组/);
  assert.equal(writes.length, 0);
  confirm.click();
  confirm.click();
  assert.equal(writes.length, 1);
  assert.deepEqual(stored(), [{ ...daily, group: monthly.group }, { ...weekly, group: monthly.group }, monthly, hidden, ordinary]);
  assert.equal(control('library').value, '');
  assert.equal(group.value, '');
  assert.match(control('bulk-count').textContent, /0\/3/);
  control('bulk-all').click();
  group.value = monthly.group;
  group.dispatch('input');
  assert.equal(assign.disabled, true);
  assert.equal(control('code').value, code);
  assert.doesNotMatch(decodeURIComponent(code), /Café|日报|favorite|工作/);
});

test('bulk moves invalidate changed selections and filters, preview empty groups and retain stars when ungrouping', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true };
  const weekly = { name: '周报', template: 'summary', favorite: true };
  const other = { name: '待定', template: 'full', favorite: true };
  const entries = [{ ...daily, group: '工作' }, { ...weekly, group: '工作' }, other];
  const { view, control, stored, writes } = await templateLibraryFixture(entries);
  const filter = control('group-filter');
  const all = control('bulk-all');
  const group = control('bulk-group-name');
  const assign = control('bulk-group');
  const ungroup = control('bulk-ungroup');
  const confirm = control('bulk-confirm');
  const preview = control('bulk-preview');
  all.click();
  ungroup.click();
  filter.value = 'group:工作';
  filter.dispatch('change');
  assert.match(control('bulk-count').textContent, /0\/2/);
  assert.equal(confirm.hidden, true);
  all.click();
  ungroup.click();
  const stalePick = control('bulk-pick');
  control('search').value = '摘要';
  control('search').dispatch('input');
  stalePick.checked = true;
  stalePick.dispatch('change');
  confirm.click();
  assert.match(control('bulk-count').textContent, /0\/1/);
  assert.equal(ungroup.disabled, true);
  control('search-clear').click();
  all.click();
  for (const invalid of ['   ', '错误\u200b', 'a'.repeat(41)]) {
    group.value = invalid;
    group.dispatch('input');
    assert.equal(assign.disabled, true);
    assert.match(view.body.textContent, /组名，不能包含控制字符/);
  }
  group.value = '研发';
  group.dispatch('input');
  assign.click();
  group.value = '  新分组  ';
  group.dispatch('input');
  assert.equal(confirm.hidden, true);
  assign.click();
  assert.match(preview.textContent, /2 项收藏移入“新分组”.*“工作”将成为空组/);
  control('bulk-cancel').click();
  assert.equal(preview.textContent, '');
  assert.equal(writes.length, 0);
  assign.click();
  confirm.click();
  assert.equal(filter.value, '');
  assert.match(view.body.textContent, /已解除分组筛选/);
  assert.deepEqual(stored(), [{ ...daily, group: '新分组' }, { ...weekly, group: '新分组' }, other]);
  all.click();
  ungroup.click();
  const first = control('bulk-pick');
  first.checked = false;
  first.dispatch('change');
  assert.equal(confirm.disabled, true);
  assert.equal(preview.textContent, '');
  all.click();
  ungroup.click();
  assert.match(preview.textContent, /2 项收藏移回未分组.*跳过 1 项/);
  confirm.click();
  assert.deepEqual(stored(), [daily, weekly, other]);
  assert.equal(writes.length, 2);
  assert.deepEqual(filter.children.map(option => option.value), ['', 'ungrouped']);
  all.click();
  assert.equal(ungroup.disabled, true);
});

test('bulk confirmation rejects stale filters, changed or damaged storage, detached accounts and failed writes', async () => {
  const daily = { name: '日报', template: 'full', favorite: true, group: '原组' };
  const weekly = { ...daily, name: '周报' };
  const entries = [daily, weekly];
  const { view, control, switchUser, stored, replace, writes } = await templateLibraryFixture(entries);
  const confirm = control('bulk-confirm');
  const preview = () => {
    control('bulk-all').click();
    control('bulk-ungroup').click();
    assert.equal(confirm.disabled, false);
  };
  preview();
  control('search').value = '日报';
  confirm.click();
  assert.equal(writes.length, 0);
  assert.match(view.body.textContent, /请重新预览/);
  control('search-clear').click();
  preview();
  const changed = [{ ...daily, group: '其他标签页' }, weekly];
  replace(changed);
  confirm.click();
  assert.deepEqual(stored(), changed);
  assert.match(view.body.textContent, /本机模板库已更改.*操作已取消/);
  assert.match(control('group-filter').textContent, /其他标签页/);
  assert.equal(confirm.hidden, true);
  preview();
  switchUser('bob');
  confirm.click();
  assert.equal(writes.length, 0);
  assert.deepEqual(stored(), changed);
  assert.doesNotMatch(view.body.textContent, /日报|周报|其他标签页/);
  const denied = await templateLibraryFixture(entries, true);
  denied.control('bulk-all').click();
  denied.control('bulk-ungroup').click();
  denied.control('bulk-confirm').click();
  assert.equal(denied.writes.length, 1);
  assert.equal(denied.control('bulk-history-list').children.length, 0);
  assert.deepEqual(denied.stored(), entries);
  assert.match(denied.view.body.textContent, /无法写入本机模板库/);
  assert.match(denied.control('bulk-count').textContent, /2\/2/);
  assert.equal(denied.control('bulk-confirm').hidden, true);
  denied.control('bulk-ungroup').click();
  denied.replace([{ ...daily, favorite: false }]);
  denied.control('bulk-confirm').click();
  assert.equal(denied.writes.length, 1);
  assert.equal(denied.control('bulk-all').disabled, true);
  assert.equal(denied.control('bulk-group-name').disabled, true);
  assert.equal(denied.control('bulk-pick'), null);
  assert.match(denied.view.body.textContent, /格式无效，已锁定/);
});

const historySchema = 'subhub.report-template-bulk-history.v1';
const historyKey = `${historySchema}.11ht1wn`;

function moveAllFavorites(control, target) {
  control('bulk-all').click();
  if (target) {
    control('bulk-group-name').value = target;
    control('bulk-group-name').dispatch('input');
  }
  control(target ? 'bulk-group' : 'bulk-ungroup').click();
  control('bulk-confirm').click();
}

test('bulk history keeps only successful changes with timestamps, original groups and skip counts, isolated from reports and other accounts', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '原组' };
  const weekly = { name: '周报', template: 'summary', favorite: true };
  const skipped = { name: '未移动', template: 'full', favorite: true, group: 'Café' };
  const { view, reader, control, switchUser, localStorage } = await templateLibraryFixture([daily, weekly, skipped]);
  const history = control('bulk-history');
  const list = control('bulk-history-list');
  assert.match(history.textContent, /暂无批量移动记录/);
  assert.equal(control('bulk-history-clear').disabled, true);
  control('bulk-all').click();
  control('bulk-ungroup').click();
  control('bulk-cancel').click();
  assert.equal(localStorage.getItem(historyKey), null);
  moveAllFavorites(control, '  Cafe\u0301  ');
  control('bulk-confirm').click();
  assert.equal(list.children.length, 1);
  const timestamp = list.querySelector('time').dateTime;
  assert.match(timestamp, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const [id, weeklyId, skippedId] = JSON.parse(localStorage.getItem('subhub.report-template-library.v1.11ht1wn')).moves;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(weeklyId, id);
  assert.equal(skippedId, null);
  const initial = { id, at: Date.parse(timestamp), to: 'Café', skipped: 1, items: [
    { name: '日报', from: '原组', template: 'risk' }, { name: '周报', from: '', template: 'summary' },
  ] };
  assert.deepEqual(JSON.parse(localStorage.getItem(historyKey)), { schema: historySchema, records: [initial] });
  assert.match(list.textContent, /UTC.*移动 2 项至“Café”，跳过 1 项.*日报.*从“原组”移至“Café”.*周报.*从未分组移至“Café”/);
  assert.doesNotMatch(list.textContent, /未移动|工作组|library-source|alice/);
  control('create').click();
  reader.control('report-json').click();
  assert.doesNotMatch(decodeURIComponent(control('code').value), /日报|周报|原组|Café|history/);
  assert.doesNotMatch(await view.files.at(-1).blob.text(), /日报|周报|原组|Café|history/);
  assert.equal(decodeURIComponent(control('code').value).includes(id), false);
  assert.equal((await view.files.at(-1).blob.text()).includes(id), false);
  moveAllFavorites(control, '');
  assert.match(list.children[0].textContent, /移动 3 项至未分组，跳过 0 项.*从“Café”移至未分组/);
  const saved = localStorage.getItem(historyKey);
  assert.deepEqual(JSON.parse(saved).records[1], initial);
  const stale = control('bulk-history-clear');
  stale.click();
  switchUser('bob');
  stale.click();
  assert.doesNotMatch(view.body.textContent, /日报|周报|原组|Café/);
  assert.equal(localStorage.getItem(historyKey), saved);
  switchUser('alice');
  assert.equal(control('bulk-history-list').children.length, 2);
  assert.match(control('bulk-history-list').textContent, /从“原组”移至“Café”/);
  view.api.clear();
  assert.doesNotMatch(view.body.textContent, /日报|周报|原组|Café/);
});

test('bulk history previews and restores the selected older move across filters, preserving unrelated groups and original history', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '原组' };
  const weekly = { name: '周报', template: 'summary', favorite: true };
  const other = { name: '其他', template: 'changes', favorite: true, group: '其他组' };
  const { view, reader, control, stored, writes, localStorage, switchUser } = await templateLibraryFixture([daily, weekly, other]);
  const filter = value => {
    control('search').value = value;
    control('search').dispatch('input');
  };
  filter('报');
  moveAllFavorites(control, '合并组');
  filter('其他');
  moveAllFavorites(control, '');
  const saved = localStorage.getItem(historyKey);
  switchUser('bob');
  switchUser('alice');
  await reader.read(view.files[0].blob);
  const group = control('group-filter');
  group.value = 'group:合并组';
  group.dispatch('change');
  filter('日报');
  const row = control('bulk-history-list').children[1];
  row.open = true;
  const undo = row.querySelector('[data-source-card-read="share-template-bulk-history-undo"]');
  undo.click();
  const cancel = control('bulk-history-undo-cancel');
  assert.equal(view.document.activeElement, cancel);
  assert.equal(cancel.getAttribute('aria-describedby'), row.querySelector('[role="status"]').id);
  assert.match(row.textContent, /将恢复 2 项收藏，跳过 0 项.*日报.*从“合并组”恢复到“原组”.*周报.*恢复到未分组/s);
  const stale = control('bulk-history-undo-confirm');
  cancel.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(cancel.isConnected, true);
  cancel.dispatch('keydown', { key: 'Escape' });
  assert.equal(view.document.activeElement, undo);
  assert.equal(cancel.isConnected, false);
  undo.click();
  stale.click();
  control('bulk-history-undo-cancel').click();
  assert.equal(view.document.activeElement, undo);
  assert.match(row.textContent, /已取消撤销/);
  assert.equal(writes.length, 2);
  undo.click();
  const confirm = control('bulk-history-undo-confirm');
  confirm.click();
  confirm.click();
  assert.equal(view.document.activeElement, undo);
  assert.match(row.textContent, /已恢复 2 项收藏，跳过 0 项.*日报.*恢复到“原组”.*周报.*恢复到未分组/s);
  assert.equal(group.value, '');
  assert.match(group.textContent, /原组/);
  assert.equal(control('search').value, '日报');
  assert.equal(localStorage.getItem(historyKey), saved);
  assert.deepEqual(stored(), [daily, weekly, { name: '其他', template: 'changes', favorite: true }]);
  undo.click();
  assert.match(row.textContent, /没有可恢复的收藏/);
  assert.equal(control('bulk-history-undo-confirm'), null);
  assert.equal(writes.length, 3);
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  assert.deepEqual(stored(), [daily, weekly, other]);
  assert.equal(writes.length, 4);
});

test('bulk undo uses random bytes when UUID generation is unavailable and explains untracked moves without browser crypto', async () => {
  const entry = { name: '日报', template: 'full', favorite: true };
  const fallback = await templateLibraryFixture([entry], false, { getRandomValues: bytes => webcrypto.getRandomValues(bytes) });
  moveAllFavorites(fallback.control, '归档');
  fallback.control('bulk-history-undo').click();
  fallback.control('bulk-history-undo-confirm').click();
  assert.deepEqual(fallback.stored(), [entry]);
  const unavailable = await templateLibraryFixture([entry], false, null);
  moveAllFavorites(unavailable.control, '归档');
  assert.deepEqual(unavailable.stored(), [{ ...entry, group: '归档' }]);
  assert.equal(unavailable.control('bulk-history-undo'), null);
  assert.match(unavailable.view.body.textContent, /本次移动不可撤销/);
});

test('bulk undo skips later edits, unstars, deletions, same-name replacements and moves away and back, showing actual groups', async () => {
  const entries = ['保留', '更新', '移走', '取消星标', '删除', '替换', '改类型'].map(name => ({ name, template: 'full', favorite: true, group: 'OPS' }));
  const { control, reader, stored } = await templateLibraryFixture(entries);
  moveAllFavorites(control, '新组');
  const select = value => {
    control('library').value = value;
    control('library').dispatch('change');
  };
  const assign = value => {
    control('group-name').value = value;
    control('group-name').dispatch('input');
    control('library-group').click();
  };
  select('更新');
  control('save').click();
  assign('ops');
  select('移走');
  assign('第三组');
  assign('新组');
  select('取消星标');
  control('library-favorite').click();
  for (const name of ['删除', '替换']) {
    select(name);
    control('library-delete').click();
    control('library-delete').click();
  }
  control('name').value = '替换';
  control('name').dispatch('input');
  control('save').click();
  control('library-favorite').click();
  assign('新组');
  select('改类型');
  reader.control('report-template').value = 'risk';
  reader.control('report-template').dispatch('change');
  control('save').click();
  const before = stored();
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const result = control('bulk-history-list').querySelector('[role="status"]').textContent;
  assert.match(result, /已恢复 1 项收藏，跳过 6 项.*“保留”从“新组”恢复到“ops”/);
  assert.match(result, /“移走”已更新、被替换或再次移动/);
  assert.match(result, /“替换”已更新、被替换或再次移动/);
  assert.match(result, /“删除”已删除或改名/);
  assert.match(result, /“取消星标”已取消星标/);
  assert.match(result, /“改类型”模板类型已变/);
  assert.deepEqual(stored(), [{ ...entries[0], group: 'ops' }, ...before.slice(1)]);
});

test('undo cancels on stale history, changed library, pending clear, filtering and account changes', async () => {
  const daily = { name: '日报', template: 'full', favorite: true };
  const { view, control, stored, localStorage, replace, switchUser, writes } = await templateLibraryFixture([daily]);
  moveAllFavorites(control, '一组');
  const panel = control('bulk-history');
  const preview = () => {
    control('bulk-history-undo').click();
    return control('bulk-history-undo-confirm');
  };
  const first = preview();
  control('bulk-history-clear').click();
  first.click();
  const second = preview();
  assert.equal(control('bulk-history-cancel').hidden, true);
  control('search').dispatch('input');
  second.click();
  assert.equal(control('bulk-history-undo-confirm'), null);
  const third = preview();
  const saved = localStorage.getItem(historyKey);
  const changed = saved.replace('一组', '外部分组');
  localStorage.setItem(historyKey, changed);
  third.click();
  assert.match(panel.textContent, /历史已更改，已取消撤销/);
  assert.equal(view.document.activeElement, panel.querySelector('summary'));
  assert.equal(localStorage.getItem(historyKey), changed);
  localStorage.setItem(historyKey, saved);
  panel.open = true;
  panel.dispatch('toggle');
  const fourth = preview();
  replace(stored());
  fourth.click();
  assert.match(panel.textContent, /本机模板库已更改或不可用，已取消撤销/);
  assert.deepEqual(stored(), [{ ...daily, group: '一组' }]);
  control('bulk-history-undo').click();
  assert.equal(control('bulk-history-undo-confirm'), null);
  assert.equal(writes.length, 1);
  moveAllFavorites(control, '二组');
  const detached = preview();
  switchUser('bob');
  detached.click();
  assert.deepEqual(stored(), [{ ...daily, group: '二组' }]);
  assert.doesNotMatch(view.body.textContent, /日报|一组|二组/);
  assert.equal(writes.length, 2);
});

test('undo commits only the library and remains retryable after failed writes without changing legacy or original history', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '工作' };
  const { control, stored, localStorage } = await templateLibraryFixture([daily]);
  const legacy = { at: Date.now(), to: '', skipped: 0, items: [{ name: daily.name, from: '旧组' }] };
  localStorage.setItem(historyKey, JSON.stringify({ schema: historySchema, records: [legacy] }));
  moveAllFavorites(control, '');
  const rows = control('bulk-history-list').children;
  assert.match(rows[1].textContent, /旧组.*仅供查看/);
  assert.equal(rows[1].querySelector('button'), null);
  const saved = localStorage.getItem(historyKey);
  assert.deepEqual(JSON.parse(saved).records[1], legacy);
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('private-error'); };
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  assert.match(rows[0].textContent, /无法写入本机模板库，撤销未执行/);
  assert.doesNotMatch(rows[0].textContent, /private-error|已恢复/);
  assert.deepEqual(stored(), [{ name: daily.name, template: daily.template, favorite: true }]);
  const keys = [];
  localStorage.setItem = (key, value) => { keys.push(key); write(key, value); };
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  assert.deepEqual(keys, ['subhub.report-template-library.v1.11ht1wn']);
  assert.equal(localStorage.getItem(historyKey), saved);
  assert.deepEqual(stored(), [daily]);
  assert.match(rows[0].textContent, /已恢复 1 项收藏/);
});

test('bulk undo statistics count committed full and partial restores, excluding original move skips and failed attempts', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true };
  const weekly = { ...daily, name: '周报' };
  const skipped = { ...daily, name: '留在原组', group: '目标' };
  const { control, localStorage } = await templateLibraryFixture([daily, weekly, skipped]);
  const stats = control('bulk-history-undo-stats');
  const list = control('bulk-history-list');
  const undo = () => control('bulk-history-undo').click();
  moveAllFavorites(control, '目标');
  const saved = localStorage.getItem(historyKey);
  undo();
  control('bulk-history-undo-cancel').click();
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('quota'); };
  undo();
  control('bulk-history-undo-confirm').click();
  assert.match(stats.textContent, /共 0 批.*实际恢复 0 项，撤销时跳过 0 项/);
  assert.equal(control('bulk-history-undo-stats-json').disabled, true);
  assert.equal(control('bulk-history-undo-stats-csv').disabled, true);
  assert.equal(list.querySelectorAll('time').length, 1);
  localStorage.setItem = write;
  undo();
  const confirm = control('bulk-history-undo-confirm');
  const before = Date.now();
  confirm.click();
  confirm.click();
  undo();
  const outcome = list.querySelector('.source-card-template-undo-result');
  const at = Date.parse(outcome.querySelector('time').dateTime);
  assert.ok(at >= before && at <= Date.now());
  assert.match(outcome.textContent, /UTC.*完整撤销，恢复 2 项，跳过 0 项/);
  assert.match(stats.textContent, /共 1 批，完整撤销 1 批，部分撤销 0 批，实际恢复 2 项，撤销时跳过 0 项/);
  assert.equal(localStorage.getItem(historyKey), saved);
  moveAllFavorites(control, '目标');
  control('library').value = weekly.name;
  control('library').dispatch('change');
  control('library-favorite').click();
  undo();
  control('bulk-history-undo-confirm').click();
  const panel = control('bulk-history');
  panel.open = true;
  panel.dispatch('toggle');
  assert.match(stats.textContent, /共 2 批，完整撤销 1 批，部分撤销 1 批，实际恢复 3 项，撤销时跳过 1 项/);
  assert.match(list.children[0].textContent, /部分撤销，恢复 1 项，跳过 1 项/);
  assert.match(list.children[1].textContent, /完整撤销，恢复 2 项，跳过 0 项/);
});

test('undo trend groups retained successful restores by UTC day, filters metrics and exports private summaries', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '工作' };
  const weekly = { ...daily, name: '周报' };
  const { view, control, localStorage } = await templateLibraryFixture([daily, weekly]);
  const days = control('bulk-history-trend-days');
  const metric = control('bulk-history-trend-metric');
  const format = control('bulk-history-trend-format');
  const exportTrend = control('bulk-history-trend-export');
  const rows = control('bulk-history-trend-status').parentNode.querySelector('.source-card-undo-trend-rows');
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  assert.match(control('bulk-history-trend-status').textContent, /7 天 UTC · 撤销批次 · 共 1/);
  const today = new Date().toISOString().slice(0, 10);
  assert.match(rows.textContent, new RegExp(`${today} UTC.*1 批 · 恢复 2 · 跳过 0`));
  const threshold = control('bulk-history-trend-threshold');
  const reminder = control('bulk-history-trend-reminder');
  const locate = control('bulk-history-trend-locate');
  const acknowledge = control('bulk-history-trend-acknowledge');
  threshold.value = '1';
  threshold.dispatch('change');
  assert.match(reminder.textContent, new RegExp(`趋势提醒.*单日 ≥ 1.*今日 UTC 1.*${today}`));
  assert.equal(acknowledge.disabled, false);
  locate.click();
  assert.match(view.document.activeElement.textContent, new RegExp(`${today} UTC`));
  acknowledge.click();
  assert.match(reminder.textContent, /已读/);
  assert.equal(acknowledge.hidden, true);
  metric.value = 'restored';
  metric.dispatch('change');
  assert.match(control('bulk-history-trend-status').textContent, /恢复项目 · 共 2/);
  days.value = '30';
  days.dispatch('change');
  format.value = 'json';
  format.dispatch('change');
  exportTrend.click();
  const json = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(json.schema, 'subhub.report-template-undo-trend.v1');
  assert.equal(json.windowDays, 30);
  assert.equal(json.metric, 'restored');
  assert.equal(json.rows.find(row => row.date === today).restored, 2);
  assert.doesNotMatch(JSON.stringify(json), /日报|周报|工作|admin|account/i);
  format.value = 'csv';
  format.dispatch('change');
  exportTrend.click();
  const csvBlob = view.files.at(-1).blob;
  assert.deepEqual([...new Uint8Array(await csvBlob.arrayBuffer()).slice(0, 3)], [239, 187, 191]);
  assert.match(await csvBlob.text(), /^date_utc,batches,restored_items,skipped_items\r\n/);
  const saved = localStorage.getItem(historyKey);
  localStorage.setItem(historyKey, saved.replace('归档', '外部变更'));
  const downloads = view.files.length;
  exportTrend.click();
  assert.equal(view.files.length, downloads);
  assert.match(control('bulk-history').textContent, /历史已更改，已取消导出/);
});

test('undo trend reminders require a consecutive UTC-day streak within the selected window', async () => {
  let clock = Date.parse('2026-12-14T12:00:00Z');
  class ClockDate extends Date {
    static now() { return clock; }
  }
  const { control, localStorage } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true },
    { name: '周报', template: 'summary', favorite: true },
  ], false, webcrypto, ClockDate);
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  const trend = kind => control(`bulk-history-trend-${kind}`);
  const reminder = trend('reminder');
  const preferences = kind => trend(`preferences-${kind}`);
  moveAllFavorites(control, '归档');
  undo();
  clock += 86400000;
  moveAllFavorites(control, '归档');
  undo();
  trend('metric').value = 'batches';
  trend('metric').dispatch('change');
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  assert.match(reminder.textContent, /趋势提醒.*单日 ≥ 1/);
  trend('streak').value = '2';
  trend('streak').dispatch('change');
  assert.match(reminder.textContent, /连续条件 2 日.*连续达标日期 2026-12-14、2026-12-15/);
  assert.equal(trend('acknowledge').disabled, false);
  const key = 'subhub.report-template-undo-reminders.v1.11ht1wn';
  preferences('save').click();
  assert.equal(JSON.parse(localStorage.getItem(key)).streak, '2');
  trend('acknowledge').click();
  assert.match(reminder.textContent, /已读/);
  trend('streak').value = '3';
  trend('streak').dispatch('change');
  assert.match(reminder.textContent, /范围内最长连续 2 日，尚未满足提醒条件/);
  assert.equal(trend('acknowledge').hidden, true);

  clock += 86400000;
  trend('format').dispatch('change');
  assert.match(reminder.textContent, /范围内最长连续 2 日，尚未满足提醒条件/);
  assert.equal(trend('acknowledge').hidden, true);
  assert.equal(trend('snooze').hidden, true);

  trend('period').value = 'today';
  trend('period').dispatch('change');
  assert.equal(trend('streak').value, '1');
  assert.equal(trend('streak').disabled, true);
  preferences('save').click();
  assert.equal(JSON.parse(localStorage.getItem(key)).streak, '1');
});

test('undo trend reminder snooze is scoped to the matching alert and expires on the next redraw', async () => {
  let clock = Date.now();
  class ClockDate extends Date {
    static now() { return clock; }
  }
  const { control, localStorage, storage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }], false, webcrypto, ClockDate);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const trend = kind => control(`bulk-history-trend-${kind}`);
  const reminder = control('bulk-history-trend-reminder');
  const snooze = trend('snooze');
  const restore = trend('snooze-restore');
  const duration = trend('snooze-duration');
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  assert.match(reminder.textContent, /趋势提醒/);
  snooze.click();
  assert.match(reminder.textContent, /已暂缓至/);
  assert.equal(restore.hidden, false);
  assert.equal(trend('acknowledge').hidden, true);
  assert.ok(![...storage.keys()].some(key => key.includes('snooze')));
  duration.value = '21600000';
  duration.dispatch('change');
  assert.match(snooze.textContent, /调整暂缓/);
  snooze.click();
  assert.match(reminder.textContent, /剩余约 360 分钟/);
  assert.match(reminder.textContent, /从现在重新计时/);

  trend('metric').value = 'restored';
  trend('metric').dispatch('change');
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  assert.match(reminder.textContent, /趋势提醒/);
  trend('metric').value = 'batches';
  trend('metric').dispatch('change');
  assert.match(reminder.textContent, /趋势提醒/);

  assert.deepEqual(duration.children.map(item => item.value), ['3600000', '21600000', '86400000', '259200000', '604800000']);
  duration.value = '3600000';
  duration.dispatch('change');
  assert.match(snooze.textContent, /1 小时/);
  snooze.click();
  assert.match(reminder.textContent, /已暂缓至/);
  const exactExpiry = new Date(clock + 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  assert.match(reminder.textContent, new RegExp(exactExpiry));
  clock += 60 * 60 * 1000;
  trend('format').dispatch('change');
  assert.match(reminder.textContent, /趋势提醒/);
  assert.equal(restore.hidden, true);
  assert.equal(snooze.hidden, false);
});

test('reminder history detects cross-tab edits and reloads without overwriting them', async () => {
  const { control, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const trend = kind => control(`bulk-history-trend-${kind}`);
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  const activityKey = 'subhub.report-template-undo-reminder-activity.v1.11ht1wn';
  const external = JSON.parse(localStorage.getItem(activityKey));
  external.entries[0].operation = 'acknowledged';
  const externalValue = JSON.stringify(external);
  localStorage.setItem(activityKey, externalValue);

  trend('snooze').click();
  assert.equal(localStorage.getItem(activityKey), externalValue);
  assert.match(trend('reminder-statistics-status').textContent, /其他标签页已更改本机提醒历史/);
  trend('reminder-statistics-reload').click();
  assert.equal(localStorage.getItem(activityKey), externalValue);
  assert.equal(trend('reminder-statistics-log').children.length, 1);
  assert.match(trend('reminder-statistics-log').textContent, /已读/);
  assert.match(trend('reminder-statistics-totals').textContent, /新提醒 0 · 已读 1 · 暂缓 0/);
});

test('undo trend reminder statistics count transitions, export private-safe summaries and clear independently', async () => {
  const { view, control, localStorage } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true, group: '工作' },
    { name: '周报', template: 'summary', favorite: true, group: '工作' },
  ]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const trend = kind => control(`bulk-history-trend-${kind}`);
  const stats = kind => control(`bulk-history-trend-reminder-statistics-${kind}`);
  assert.equal(stats('log').tabIndex, -1);
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  assert.match(stats('totals').textContent, /新提醒 1 · 已读 0 · 暂缓 0 · 手动恢复 0/);
  assert.match(stats('metrics').textContent, /撤销批次 · 单日 ≥ 1 · 连续条件 1 日 · 范围内最长连续 1 日 · 1 日达标.*恢复项目 · 提醒关闭.*跳过项目 · 提醒关闭/);

  trend('snooze').click();
  assert.match(stats('totals').textContent, /新提醒 1 · 已读 0 · 暂缓 1/);
  trend('snooze-restore').click();
  assert.match(stats('totals').textContent, /新提醒 1 · 已读 0 · 暂缓 1 · 手动恢复 1/);
  trend('acknowledge').click();
  assert.match(stats('totals').textContent, /新提醒 1 · 已读 1 · 暂缓 1 · 手动恢复 1/);
  assert.equal(stats('log').children.length, 4);
  assert.equal(stats('log').tabIndex, 0);
  assert.match(stats('log').textContent, /已读.*手动恢复.*暂缓.*新提醒/);
  assert.doesNotMatch(stats('log').textContent, /日报|周报|工作|alice|template/);

  const today = new Date().toISOString().slice(0, 10);
  stats('filter-operation').value = 'presented';
  stats('filter-metric').value = 'batches';
  stats('filter-from').value = today;
  stats('filter-to').value = today;
  for (const kind of ['operation', 'metric', 'from', 'to']) stats(`filter-${kind}`).dispatch('change');
  assert.equal(stats('log').children.length, 1);
  assert.match(stats('totals').textContent, /新提醒 1 · 已读 0 · 暂缓 0 · 手动恢复 0/);
  stats('export-csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.ok(csv.startsWith('at_utc,operation,metric,threshold,required_streak,consecutive_days,matched_days,period,window_days,limits,streak_dates\r\n'));
  assert.equal(csv.trim().split('\r\n').length, 2);
  assert.match(csv, /,"presented","batches",/);
  assert.doesNotMatch(csv, /日报|周报|工作|alice|account/i);
  stats('export').click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.undo-reminder-statistics.v1');
  assert.equal(data.version, 2);
  assert.deepEqual(data.filters, { operation: 'presented', metric: 'batches', period: 'all', start_date_utc: today, end_date_utc: today });
  assert.deepEqual(data.activity_retention, { scope: '当前账号本机浏览器', limit: 30, persisted: true });
  assert.deepEqual(data.counts, { presented: 1, acknowledged: 0, snoozed: 0, resumed: 0 });
  assert.equal(data.recent_events.length, 1);
  assert.deepEqual(Object.keys(data.recent_events[0]), ['at_utc', 'operation', 'metric', 'threshold', 'required_streak', 'consecutive_days', 'matched_days', 'streak_dates', 'period', 'window_days', 'limits']);
  assert.equal(data.recent_events[0].period, 'window');
  assert.equal(data.recent_events[0].window_days, 7);
  assert.deepEqual(data.recent_events[0].limits, { batches: '1', restored: '0', skipped: '0' });
  assert.doesNotMatch(JSON.stringify(data), /日报|周报|工作|alice|account|group|moveId/i);

  const activityKey = 'subhub.report-template-undo-reminder-activity.v1.11ht1wn';
  const persisted = localStorage.getItem(activityKey);
  const reloaded = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  reloaded.localStorage.setItem(activityKey, persisted);
  reloaded.control('bulk-history-trend-reminder-statistics-reload').click();
  assert.equal(reloaded.control('bulk-history-trend-reminder-statistics-log').children.length, 4);
  assert.match(reloaded.control('bulk-history-trend-reminder-statistics-totals').textContent, /新提醒 1 · 已读 1 · 暂缓 1 · 手动恢复 1/);
  assert.match(reloaded.control('bulk-history-trend-reminder-statistics-log').textContent, /近 7 日窗口/);

  stats('filter-to').value = '2000-01-01';
  stats('filter-to').dispatch('change');
  assert.equal(stats('log').children.length, 0);
  assert.equal(stats('log').tabIndex, -1);
  assert.equal(stats('export').disabled, true);
  stats('filter-reset').click();
  assert.equal(stats('filter-operation').value, 'all');
  assert.equal(stats('filter-metric').value, 'all');
  assert.equal(stats('filter-period').value, 'all');
  assert.equal(stats('log').children.length, 4);
  assert.equal(stats('log').tabIndex, 0);
  stats('filter-period').value = 'today';
  stats('filter-period').dispatch('change');
  assert.equal(stats('log').children.length, 0);
  assert.equal(stats('export').disabled, true);
  stats('filter-period').value = 'window';
  stats('filter-period').dispatch('change');
  assert.equal(stats('log').children.length, 4);

  stats('clear').click();
  assert.match(stats('status').textContent, /再次点击清空/);
  stats('clear').click();
  assert.equal(stats('log').children.length, 0);
  assert.equal(stats('log').tabIndex, -1);
  assert.match(stats('totals').textContent, /新提醒 0 · 已读 0 · 暂缓 0 · 手动恢复 0/);
  assert.equal(stats('export').disabled, true);
  assert.equal(localStorage.getItem('subhub.report-template-undo-reminders.v1.11ht1wn'), null);
  assert.equal(localStorage.getItem(activityKey), null);
  assert.equal(trend('threshold').value, '1');
  assert.match(trend('reminder').textContent, /已读/);

  const historyKey = 'subhub.report-template-bulk-history.v1.11ht1wn';
  assert.notEqual(localStorage.getItem(historyKey), null);
  localStorage.removeItem(historyKey);
  control('bulk-history').dispatch('toggle');
  assert.equal(stats('log').children.length, 0);
  assert.equal(stats('clear').disabled, true);
  view.api.clear();
  assert.equal(stats('log'), null);
});

test('reminder statistics render zero-filled UTC daily trends and export the active filtered window', async () => {
  let clock = Date.parse('2026-12-10T12:00:00Z');
  class ClockDate extends Date {
    static now() { return clock; }
  }
  const { view, control } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true, group: '工作' },
    { name: '周报', template: 'summary', favorite: true, group: '工作' },
  ], false, webcrypto, ClockDate);
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  const trend = kind => control(`bulk-history-trend-${kind}`);
  const stats = kind => control(`bulk-history-trend-reminder-statistics-${kind}`);
  moveAllFavorites(control, '归档');
  undo();
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  assert.match(stats('daily-status').textContent, /2026-12-04 至 2026-12-10 UTC.*1 条筛选内流水/);
  assert.equal(stats('daily-rows').children.length, 7);
  assert.match(stats('daily-rows').children.at(-1).textContent, /2026-12-10 UTC.*新提醒 1/);

  clock += 86400000;
  moveAllFavorites(control, '归档');
  undo();
  trend('snooze').click();
  stats('filter-operation').value = 'snoozed';
  stats('filter-operation').dispatch('change');
  stats('filter-from').value = '2026-12-11';
  stats('filter-to').value = '2026-12-11';
  stats('filter-from').dispatch('change');
  stats('filter-to').dispatch('change');
  stats('daily-metric').value = 'snoozed';
  stats('daily-metric').dispatch('change');
  assert.equal(stats('log').children.length, 1);
  assert.equal(stats('daily-rows').children.length, 7);
  assert.match(stats('daily-rows').children.at(-1).textContent, /2026-12-11 UTC.*1 次 · 新提醒 0 · 已读 0 · 暂缓 1/);
  assert.match(stats('daily-status').textContent, /1 条筛选内流水.*按暂缓绘图/);

  stats('daily-window').value = '30';
  stats('daily-window').dispatch('change');
  assert.equal(stats('daily-rows').children.length, 30);
  stats('daily-json').click();
  const json = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(json.schema, 'subhub.undo-reminder-daily-trend.v1');
  assert.equal(json.window_days, 30);
  assert.equal(json.anchor_date_utc, '2026-12-11');
  assert.equal(json.metric, 'snoozed');
  assert.deepEqual(json.filters, { operation: 'snoozed', metric: 'all', period: 'all', start_date_utc: '2026-12-11', end_date_utc: '2026-12-11' });
  assert.equal(json.rows.length, 30);
  assert.deepEqual(json.rows.at(-1), {
    date_utc: '2026-12-11', events: 1, presented: 0, acknowledged: 0, snoozed: 1, resumed: 0,
  });
  assert.doesNotMatch(JSON.stringify(json), /日报|周报|工作|alice|account|group|batchId/i);

  stats('daily-csv').click();
  const csv = Buffer.from(await view.files.at(-1).blob.arrayBuffer()).toString('utf8');
  assert.ok(csv.startsWith('\ufeffdate_utc,events,presented,acknowledged,snoozed,resumed\r\n'));
  assert.equal(csv.trim().split('\r\n').length, 31);
  assert.match(csv, /"2026-12-11","1","0","0","1","0"\r\n$/);

  stats('filter-from').value = '2026-12-12';
  stats('filter-from').dispatch('change');
  assert.equal(stats('daily-json').disabled, true);
  assert.equal(stats('daily-rows').children.length, 0);
});

test('undo trend reminder preferences persist by account, detect cross-tab edits and preserve corrupt data', async () => {
  const { control, localStorage, switchUser } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const key = 'subhub.report-template-undo-reminders.v1.11ht1wn';
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const trend = kind => control(`bulk-history-trend-${kind}`);
  const settings = kind => control(`bulk-history-trend-preferences-${kind}`);
  assert.equal(settings('save').disabled, true);
  trend('metric').value = 'batches';
  trend('metric').dispatch('change');
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  trend('period').value = 'today';
  trend('period').dispatch('change');
  settings('save').click();
  let stored = JSON.parse(localStorage.getItem(key));
  assert.deepEqual(stored, {
    schema: 'subhub.report-template-undo-reminders.v1',
    period: 'today', streak: '1', limits: { batches: '1', restored: '0', skipped: '0' },
  });

  trend('threshold').value = '3';
  trend('threshold').dispatch('change');
  localStorage.setItem(key, JSON.stringify({
    schema: stored.schema, period: 'window', limits: { batches: '5', restored: '2', skipped: '0' },
  }));
  settings('save').click();
  assert.match(settings('status').textContent, /其他标签页已修改偏好，未覆盖/);
  assert.equal(JSON.parse(localStorage.getItem(key)).limits.batches, '5');
  settings('reload').click();
  assert.equal(trend('threshold').value, '5');
  assert.equal(trend('period').value, 'window');

  settings('defaults').click();
  assert.equal(trend('threshold').value, '0');
  settings('save').click();
  assert.equal(JSON.parse(localStorage.getItem(key)).period, 'window');
  assert.deepEqual(JSON.parse(localStorage.getItem(key)).limits, { batches: '0', restored: '0', skipped: '0' });

  const invalid = '{"schema":"subhub.report-template-undo-reminders.v1","period":"today","limits":{"batches":"1","restored":"0","skipped":"0"},"private":"preserve"}';
  localStorage.setItem(key, invalid);
  settings('reload').click();
  assert.match(settings('status').textContent, /格式无效/);
  assert.equal(localStorage.getItem(key), invalid);
  assert.equal(settings('save').disabled, true);

  switchUser('bob');
  settings('save').click();
  assert.equal(localStorage.getItem(key), invalid);
});

test('undo reminder preferences sync through reviewed portable codes without implicit writes', async () => {
  const { control, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const trend = kind => control(`bulk-history-trend-${kind}`);
  const setting = kind => control(`bulk-history-trend-preferences-${kind}`);
  const syncControl = kind => control(`bulk-history-trend-preference-${kind}`);
  trend('threshold').value = '2';
  trend('threshold').dispatch('change');
  trend('period').value = 'today';
  trend('period').dispatch('change');
  syncControl('export').click();
  const code = syncControl('output').value;
  assert.ok(code.startsWith('subhub-undo-reminder.v1:'));
  assert.doesNotMatch(code, /alice|account|history|归档/);
  const key = 'subhub.report-template-undo-reminders.v1.11ht1wn';
  assert.equal(localStorage.getItem(key), null);

  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  trend('period').value = 'window';
  trend('period').dispatch('change');
  const input = syncControl('input');
  input.value = code;
  input.dispatch('input');
  syncControl('preview').click();
  assert.match(syncControl('status').textContent, /已预览同步差异/);
  assert.equal(syncControl('apply').disabled, false);
  assert.match(syncControl('preview-result').textContent, /当前趋势范围 → 检查范围 · 仅今日 UTC/);

  trend('threshold').value = '3';
  trend('threshold').dispatch('change');
  syncControl('apply').click();
  assert.match(syncControl('status').textContent, /本页草稿已变化，请重新预览/);
  assert.equal(trend('threshold').value, '3');
  assert.equal(localStorage.getItem(key), null);

  syncControl('preview').click();
  syncControl('apply').click();
  assert.equal(trend('threshold').value, '2');
  assert.equal(trend('period').value, 'today');
  assert.equal(localStorage.getItem(key), null);
  assert.match(syncControl('status').textContent, /应用同步偏好到本页草稿/);
  setting('save').click();
  const stored = JSON.parse(localStorage.getItem(key));
  assert.equal(stored.period, 'today');
  assert.deepEqual(stored.limits, { batches: '2', restored: '0', skipped: '0' });

  input.value = 'subhub-undo-reminder.v1:%';
  input.dispatch('input');
  syncControl('preview').click();
  assert.match(syncControl('status').textContent, /版本、长度或阈值无效/);
  assert.equal(trend('threshold').value, '2');
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), stored);
});

test('late reminder-code clipboard results cannot describe or refocus an edited draft', async () => {
  for (const reject of [false, true]) {
    let resolveCopy, rejectCopy;
    const clipboard = new Promise((resolve, rejectPromise) => { resolveCopy = resolve; rejectCopy = rejectPromise; });
    const { control, view } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }], false, webcrypto, Date,
      { navigator: { clipboard: { writeText: () => clipboard } } });
    moveAllFavorites(control, '归档');
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
    const trend = kind => control(`bulk-history-trend-${kind}`);
    const syncControl = kind => control(`bulk-history-trend-preference-${kind}`);
    syncControl('export').click();
    const output = syncControl('output');
    const status = syncControl('status');
    syncControl('copy').focus();
    syncControl('copy').click();
    trend('threshold').value = '2';
    trend('threshold').dispatch('change');
    view.document.activeElement = view.document.body;
    if (reject) rejectCopy(new Error('clipboard denied'));
    else resolveCopy();
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotMatch(status.textContent, reject ? /无法自动复制/ : /已复制同步码/);
    assert.equal(view.document.activeElement, view.document.body);
  }
});

test('bulk undo statistics follow retained history, successful clearing and the current account panel', async () => {
  const { control, localStorage, switchUser } = await templateLibraryFixture([{ name: '日报', template: 'full', favorite: true }]);
  const stats = () => control('bulk-history-undo-stats').textContent;
  const moveAndUndo = () => {
    moveAllFavorites(control, '归档');
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  moveAndUndo();
  for (let index = 1; index <= 9; index++) moveAllFavorites(control, `第${index}组`);
  assert.match(stats(), /共 1 批/);
  moveAllFavorites(control, '第十组');
  assert.match(stats(), /共 0 批/);
  assert.equal(control('bulk-history-undo-stats-json').disabled, true);
  moveAndUndo();
  const clear = control('bulk-history-clear');
  clear.click();
  control('bulk-history-cancel').click();
  const remove = localStorage.removeItem;
  localStorage.removeItem = () => { throw new Error('denied'); };
  clear.click();
  clear.click();
  assert.match(stats(), /共 1 批/);
  localStorage.removeItem = remove;
  clear.click();
  clear.click();
  assert.match(stats(), /共 0 批/);
  assert.equal(control('bulk-history-undo-stats-csv').disabled, true);
  moveAndUndo();
  assert.match(stats(), /共 1 批/);
  switchUser('bob');
  assert.match(stats(), /共 0 批/);
  switchUser('alice');
  assert.match(stats(), /共 0 批/);
  assert.equal(control('bulk-history-list').children.length, 1);
});

test('bulk undo exports match panel totals and UTC outcomes without identifiers, private fields or storage writes', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '原组' };
  const weekly = { ...daily, name: '周报' };
  const skipped = { ...daily, name: '未移动', group: '归档' };
  const { view, control, localStorage } = await templateLibraryFixture([daily, weekly, skipped]);
  const stats = control('bulk-history-undo-stats');
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  moveAllFavorites(control, '归档');
  undo();
  moveAllFavorites(control, '归档');
  control('library').value = weekly.name;
  control('library').dispatch('change');
  control('library-favorite').click();
  undo();
  moveAllFavorites(control, '未撤销');
  const outcomes = control('bulk-history-list').querySelectorAll('.source-card-template-undo-result');
  const partial = outcomes[1].querySelector('time').dateTime;
  const full = outcomes[2].querySelector('time').dateTime;
  assert.match(stats.textContent, /共 2 批，完整撤销 1 批，部分撤销 1 批，实际恢复 3 项，撤销时跳过 1 项/);
  const changes = [];
  localStorage.setItem = localStorage.removeItem = key => changes.push(key);
  for (const format of ['json', 'csv']) {
    const button = control(`bulk-history-undo-stats-${format}`);
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute('aria-describedby'), stats.querySelector('span').id);
    button.focus();
    button.click();
    assert.equal(view.document.activeElement, button);
    assert.match(stats.querySelector('[role="status"]').textContent, new RegExp(`已发起 ${format.toUpperCase()} 撤销统计下载`));
    assert.equal(view.files.at(-1).name, `subhub-report-template-undo-stats.${format}`);
  }
  assert.deepEqual(changes, []);
  const [, json, csv] = view.files;
  assert.equal(json.blob.type, 'application/json;charset=utf-8');
  assert.deepEqual(JSON.parse(await json.blob.text()), {
    schema: 'subhub.report-template-undo-stats.v1',
    totals: { total_batches: 2, full_batches: 1, partial_batches: 1, total_restored_items: 3, total_skipped_items: 1 },
    batches: [
      { undone_at_utc: partial, status: '部分撤销', restored_items: 1, skipped_items: 1 },
      { undone_at_utc: full, status: '完整撤销', restored_items: 2, skipped_items: 0 },
    ],
  });
  assert.equal(csv.blob.type, 'text/csv;charset=utf-8');
  assert.deepEqual(Buffer.from(await csv.blob.arrayBuffer()).toString('utf8').split('\r\n'), [
    '\ufeffundone_at_utc,status,restored_items,skipped_items,total_batches,full_batches,partial_batches,total_restored_items,total_skipped_items',
    `"${partial}","部分撤销",1,1,2,1,1,3,1`, `"${full}","完整撤销",2,0,2,1,1,3,1`, '',
  ]);
});

test('bulk undo export rechecks history, drops replaced batches and disables empty or unreadable results', async () => {
  const { view, control, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const button = control('bulk-history-undo-stats-json');
  const exports = control('bulk-history-undo-exports-list');
  assert.equal(button.disabled, true);
  button.dispatch('click');
  for (const group of ['第一组', '第二组']) {
    moveAllFavorites(control, group);
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  }
  const changed = localStorage.getItem(historyKey).replace('第一组', '另一组');
  localStorage.setItem(historyKey, changed);
  button.click();
  assert.equal(view.files.length, 1);
  assert.equal(exports.children.length, 0);
  assert.match(control('bulk-history').textContent, /历史已更改，已取消导出/);
  assert.match(control('bulk-history-undo-stats').textContent, /共 1 批/);
  assert.equal(localStorage.getItem(historyKey), changed);
  button.click();
  assert.equal(JSON.parse(await view.files[1].blob.text()).batches.length, 1);
  localStorage.setItem(historyKey, '{invalid');
  button.click();
  assert.equal(button.disabled, true);
  assert.match(control('bulk-history-undo-stats').textContent, /暂不可用/);
  assert.equal(localStorage.getItem(historyKey), '{invalid');
  assert.equal(view.files.length, 2);
  assert.equal(exports.children.length, 1);
});

test('bulk undo export retries failed downloads and blocks pending reads, detached controls and other accounts', async () => {
  const { view, control, reader, switchUser, downloadOptions } = await templateLibraryFixture([{ name: '日报', template: 'full', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const button = control('bulk-history-undo-stats-csv');
  const stats = control('bulk-history-undo-stats');
  const exports = control('bulk-history-undo-exports-list');
  downloadOptions.blocked = true;
  button.focus();
  button.click();
  assert.match(stats.textContent, /撤销统计导出失败.*重试/);
  assert.doesNotMatch(stats.textContent, /private-browser-error/);
  assert.equal(exports.children.length, 0);
  assert.equal(view.document.activeElement, button);
  assert.equal(view.body.querySelector('a'), null);
  downloadOptions.blocked = false;
  button.click();
  assert.match(stats.textContent, /已发起 CSV 撤销统计下载/);
  assert.deepEqual(view.revoked, ['blob:test-0', 'blob:test-1', 'blob:test-2']);
  const request = Promise.withResolvers();
  await reader.read({ size: 10, text: () => request.promise });
  button.dispatch('click');
  assert.equal(exports.children.length, 1);
  request.resolve('invalid');
  await new Promise(resolve => setImmediate(resolve));
  reader.control('clear').click();
  button.dispatch('click');
  assert.equal(exports.children.length, 1);
  for (const user of ['bob', 'alice', '']) {
    switchUser(user);
    await reader.read(view.files[0].blob);
    button.dispatch('click');
    const current = control('bulk-history-undo-stats-csv');
    assert.equal(current.disabled, true);
    current.dispatch('click');
    assert.equal(control('bulk-history-undo-exports-list').children.length, 0);
  }
  view.api.clear();
  button.dispatch('click');
  assert.equal(view.files.length, 2);
});

test('undo export history keeps ten newest UTC summaries, independent of current totals and format filters', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '原组' };
  const { view, control, localStorage } = await templateLibraryFixture([daily, { ...daily, name: '周报' }]);
  const panel = control('bulk-history-undo-exports');
  const list = control('bulk-history-undo-exports-list');
  const filter = control('bulk-history-undo-exports-filter');
  const status = panel.querySelector('[role="status"]');
  assert.match(panel.textContent, /最近 10 次.*无法确认文件是否已保存.*刷新.*切换账号.*暂无撤销统计导出记录/);
  assert.equal(filter.disabled, true);
  assert.equal(filter.getAttribute('aria-describedby'), status.id);
  assert.equal(control('bulk-history-undo-exports-clear').disabled, true);
  const select = value => {
    filter.value = value;
    filter.dispatch('change');
  };
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  moveAllFavorites(control, '归档');
  undo();
  const before = Date.now();
  control('bulk-history-undo-stats-json').click();
  const timestamp = Date.parse(list.querySelector('time').dateTime);
  assert.ok(timestamp >= before && timestamp <= Date.now());
  assert.equal(filter.disabled, false);
  select('csv');
  assert.equal(list.children.length, 0);
  assert.match(status.textContent, /此格式暂无导出记录/);
  moveAllFavorites(control, '归档');
  control('library').value = '周报';
  control('library').dispatch('change');
  control('library-favorite').click();
  undo();
  const changes = [];
  localStorage.setItem = localStorage.removeItem = key => changes.push(key);
  control('bulk-history-undo-stats-csv').click();
  assert.match(status.textContent, /显示 1\/2 条/);
  select('');
  assert.match(list.children[0].textContent, /CSV.*UTC.*共 2 批，完整撤销 1 批，部分撤销 1 批，实际恢复 3 项，撤销时跳过 1 项/);
  assert.match(list.children[1].textContent, /JSON.*UTC.*共 1 批.*实际恢复 2 项，撤销时跳过 0 项/);
  for (let index = 0; index < 9; index++) control('bulk-history-undo-stats-json').click();
  assert.equal(list.children.length, 10);
  assert.match(list.children.at(-1).textContent, /CSV/);
  assert.doesNotMatch(panel.textContent, /共 1 批|日报|周报|原组|归档|工作组|library-source|alice|risk|subhub-report-template|[\da-f-]{36}/);
  select('json');
  assert.equal(list.children.length, 9);
  assert.deepEqual(changes, []);
  assert.equal(view.files.length, 12);
});

test('undo export history combines UTC date and outcome filters, handles invalid ranges and resets with keyboard-safe controls', async () => {
  const daily = { name: '日报', template: 'risk', favorite: true, group: '原组' };
  const weekly = { ...daily, name: '周报' };
  const { view, control } = await templateLibraryFixture([daily, weekly]);
  const panel = control('bulk-history-undo-exports');
  const list = control('bulk-history-undo-exports-list');
  const result = control('bulk-history-undo-exports-result');
  const from = control('bulk-history-undo-exports-from');
  const to = control('bulk-history-undo-exports-to');
  const reset = control('bulk-history-undo-exports-reset');
  const status = panel.querySelector('[role="status"]');
  const today = new Date().toISOString().slice(0, 10);
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  moveAllFavorites(control, '归档');
  undo();
  control('bulk-history-undo-stats-json').click();
  moveAllFavorites(control, '归档');
  control('library').value = weekly.name;
  control('library').dispatch('change');
  control('library-favorite').click();
  undo();
  control('bulk-history-undo-stats-csv').click();
  assert.equal(list.children.length, 2);
  result.value = 'partial';
  result.dispatch('change');
  assert.equal(list.children.length, 1);
  assert.match(list.textContent, /CSV/);
  assert.match(status.textContent, /显示 1\/2 条/);
  from.value = today;
  from.dispatch('change');
  to.value = today;
  to.dispatch('change');
  assert.equal(list.children.length, 1);
  from.value = '2099-01-01';
  to.value = '2099-01-01';
  from.dispatch('change');
  assert.equal(list.children.length, 0);
  assert.match(status.textContent, /当前筛选暂无/);
  from.value = 'not-a-date';
  from.dispatch('change');
  assert.match(status.textContent, /日期范围无效/);
  from.value = today;
  to.value = '2020-01-01';
  to.dispatch('change');
  assert.match(status.textContent, /日期范围无效/);
  reset.focus();
  reset.click();
  assert.equal(view.document.activeElement, reset);
  assert.equal(result.value, '');
  assert.equal(from.value, '');
  assert.equal(to.value, '');
  assert.equal(list.children.length, 2);
  assert.match(status.textContent, /已重置导出筛选/);
});

test('undo export rolling UTC windows filter at exact boundaries and round-trip through saved presets', async () => {
  let clock = Date.parse('2026-12-16T12:00:00Z');
  class ClockDate extends Date { static now() { return clock; } }
  const { control, view, localStorage } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true },
    { name: '周报', template: 'summary', favorite: true },
  ], false, webcrypto, ClockDate);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();

  const window = control('bulk-history-undo-exports-time-window');
  const list = control('bulk-history-undo-exports-list');
  const exportJson = control('bulk-history-undo-exports-json');
  const exportCsv = control('bulk-history-undo-exports-csv');
  window.value = '24h';
  window.dispatch('change');
  assert.equal(list.children.length, 1);
  exportJson.click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.filters.time_window, '24h');
  assert.equal(report.filters.window_start_utc, new Date(clock - 86400000).toISOString());
  assert.equal(report.filters.window_end_utc, new Date(clock).toISOString());
  assert.equal(report.filtered_totals.records, 1);
  assert.equal(report.filtered_totals.partial_rate_percent, 0);

  exportCsv.click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^schema,version,filter_format,filter_result,filter_from_utc,filter_to_utc,filter_time_window,filter_window_start_utc,filter_window_end_utc,/);
  assert.match(csv, /,"24h","2026-12-15T12:00:00\.000Z","2026-12-16T12:00:00\.000Z",,,,,,,false,1,1,1,0,2,0,0,1,2,0,"\d{4}-\d\d-\d\dT.*","json","full",1,1,0,2,0\r\n/);

  const presetName = control('bulk-history-undo-exports-filter-preset-name');
  presetName.value = '滚动一天';
  presetName.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();
  const presetKey = 'subhub.report-filter-presets.v1.11ht1wn.exports';
  assert.equal(JSON.parse(localStorage.getItem(presetKey)).entries[0].values.window, '24h');

  clock += 25 * 3600000;
  window.value = '30d';
  window.dispatch('change');
  assert.equal(list.children.length, 1);
  const picker = control('bulk-history-undo-exports-filter-preset');
  picker.value = '滚动一天';
  picker.dispatch('change');
  control('bulk-history-undo-exports-filter-preset-preview').click();
  control('bulk-history-undo-exports-filter-preset-apply').click();
  assert.equal(window.value, '24h');
  assert.equal(list.children.length, 0);
  assert.equal(exportJson.disabled, true);
});

test('undo export rolling window includes its exact endpoints and moves the lower boundary continuously', async () => {
  const start = Date.parse('2026-12-15T12:00:00Z');
  let clock = start;
  class ClockDate extends Date { static now() { return clock; } }
  const { control, view } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true },
  ], false, webcrypto, ClockDate);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const statsExport = control('bulk-history-undo-stats-json');
  statsExport.click();
  clock += 24 * 60 * 60 * 1000;
  statsExport.click();

  const panel = control('bulk-history-undo-exports');
  const window = control('bulk-history-undo-exports-time-window');
  const from = control('bulk-history-undo-exports-from');
  const to = control('bulk-history-undo-exports-to');
  const list = control('bulk-history-undo-exports-list');
  const exportJson = control('bulk-history-undo-exports-json');
  window.value = '24h';
  window.dispatch('change');
  assert.equal(list.children.length, 2);
  assert.equal(from.disabled, true);
  assert.equal(to.disabled, true);

  clock += 1;
  window.dispatch('change');
  assert.equal(list.children.length, 1);
  exportJson.click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.filters.window_start_utc, new Date(start + 1).toISOString());
  assert.equal(report.filters.window_end_utc, new Date(start + 24 * 60 * 60 * 1000 + 1).toISOString());
  assert.equal(report.filtered_totals.records, 1);
  assert.equal(report.records.length, 1);
  assert.equal(report.records[0].exported_at_utc, new Date(start + 24 * 60 * 60 * 1000).toISOString());
  assert.match(panel.querySelector('[role="status"]').textContent, /最近 24 小时/);
});

test('undo export filters constrain restored and skipped counts, report totals and persist count presets', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true },
    { name: '周报', template: 'summary', favorite: true },
  ]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();
  const list = control('bulk-history-undo-exports-list');
  const minimum = control('bulk-history-undo-exports-restored-min');
  const maximum = control('bulk-history-undo-exports-restored-max');
  const skipped = control('bulk-history-undo-exports-skipped-max');
  const batchesMin = control('bulk-history-undo-exports-batches-min');
  const batchesMax = control('bulk-history-undo-exports-batches-max');
  const status = control('bulk-history-undo-exports').querySelector('[role="status"]');
  minimum.value = '2';
  skipped.value = '0';
  batchesMin.value = '0';
  batchesMax.value = '2';
  minimum.dispatch('change');
  skipped.dispatch('change');
  batchesMin.dispatch('change');
  batchesMax.dispatch('change');
  assert.equal(list.children.length, 1);
  assert.match(status.textContent, /显示 1\/1 条.*恢复 2 项.*跳过 0 项/);
  control('bulk-history-undo-exports-json').click();
  const filtered = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(filtered.filters, {
    format: 'all', result: 'all', from_utc: null, to_utc: null,
    min_restored_items: 2, max_restored_items: null, min_skipped_items: null, max_skipped_items: 0,
    min_total_batches: 0, max_total_batches: 2, search_applied: false,
  });
  assert.deepEqual(filtered.filtered_totals, {
    records: 1, total_batches: 1, full_batches: 1, partial_batches: 0, restored_items: 2, skipped_items: 0,
    partial_rate_percent: 0, average_batches_per_record: 1, average_restored_items_per_record: 2, average_skipped_items_per_record: 0,
  });
  control('bulk-history-undo-exports-csv').click();
  const exportCsv = await view.files.at(-1).blob.text();
  assert.match(exportCsv.replace(/^\ufeff/, ''), /^schema,version,filter_format,filter_result,filter_from_utc,filter_to_utc,filter_time_window,filter_window_start_utc,filter_window_end_utc,filter_min_restored,filter_max_restored,filter_min_skipped,filter_max_skipped,filter_min_batches,filter_max_batches,filter_search_applied,filtered_records,filtered_total_batches,filtered_full_batches,filtered_partial_batches,filtered_restored_items,filtered_skipped_items,filtered_partial_rate_percent,filtered_average_batches_per_record,filtered_average_restored_items_per_record,filtered_average_skipped_items_per_record,generated_at_utc,format,result,total_batches,full_batches,partial_batches,total_restored_items,total_skipped_items\r\n/);
  assert.match(exportCsv, /,1,1,0,2,0,0,1,2,0,"\d{4}-\d\d-\d\dT.*","json","full",1,1,0,2,0\r\n$/);

  const presetName = control('bulk-history-undo-exports-filter-preset-name');
  const trendWindowControl = control('bulk-history-undo-exports-trend-window');
  const trendMetricControl = control('bulk-history-undo-exports-trend-metric');
  trendWindowControl.value = '30';
  trendWindowControl.dispatch('change');
  trendMetricControl.value = 'skipped_items';
  trendMetricControl.dispatch('change');
  presetName.value = '数量边界';
  presetName.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();
  const presets = JSON.parse(localStorage.getItem('subhub.report-filter-presets.v1.11ht1wn.exports'));
  assert.deepEqual(presets.entries[0].values, {
    format: '', result: '', window: 'custom', from: '', to: '', minRestored: '2', maxRestored: '', minSkipped: '', maxSkipped: '0',
    minBatches: '0', maxBatches: '2', trendWindow: '30', trendMetric: 'skipped_items', search: '',
  });

  minimum.value = '3';
  batchesMin.value = '3';
  minimum.dispatch('change');
  batchesMin.dispatch('change');
  assert.equal(list.children.length, 0);
  const picker = control('bulk-history-undo-exports-filter-preset');
  picker.value = '数量边界';
  picker.dispatch('change');
  control('bulk-history-undo-exports-filter-preset-preview').click();
  control('bulk-history-undo-exports-filter-preset-apply').click();
  assert.equal(minimum.value, '2');
  assert.equal(skipped.value, '0');
  assert.equal(batchesMin.value, '0');
  assert.equal(batchesMax.value, '2');
  assert.equal(trendWindowControl.value, '30');
  assert.equal(trendMetricControl.value, 'skipped_items');
  assert.equal(list.children.length, 1);

  maximum.value = '1';
  maximum.dispatch('change');
  assert.equal(list.children.length, 0);
  assert.equal(control('bulk-history-undo-exports-json').disabled, true);
  assert.match(status.textContent, /最小值不大于最大值/);
  control('bulk-history-undo-exports-reset').click();
  assert.equal(minimum.value, '');
  assert.equal(maximum.value, '');
  assert.equal(skipped.value, '');
  assert.equal(batchesMin.value, '');
  assert.equal(batchesMax.value, '');
  assert.equal(list.children.length, 1);
});

test('retained undo exports can be downloaded safely and summarized as zero-filled UTC daily trends', async () => {
  let clock = Date.parse('2026-12-16T12:00:00Z');
  class ClockDate extends Date {
    static now() { return clock; }
  }
  const daily = { name: '私有日报', template: 'risk', favorite: true, group: '机密组' };
  const weekly = { ...daily, name: '私有周报' };
  const { control, view } = await templateLibraryFixture([daily, weekly], false, webcrypto, ClockDate);
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  moveAllFavorites(control, '私有归档');
  undo();
  control('bulk-history-undo-stats-json').click();
  clock += 86400000;
  moveAllFavorites(control, '私有归档');
  control('library').value = weekly.name;
  control('library').dispatch('change');
  control('library-favorite').click();
  undo();
  control('bulk-history-undo-stats-csv').click();

  const filter = control('bulk-history-undo-exports-filter');
  filter.value = 'json';
  filter.dispatch('change');
  assert.equal(control('bulk-history-undo-exports-compare-json').disabled, true);
  const exportHistoryJson = control('bulk-history-undo-exports-json');
  exportHistoryJson.focus();
  exportHistoryJson.click();
  const history = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(history.schema, 'subhub.report-template-undo-export-history.v3');
  assert.equal(history.version, 3);
  assert.equal(history.retention_limit, 10);
  assert.equal(history.records.length, 1);
  assert.equal(history.records[0].format, 'json');
  assert.equal(history.records[0].result, 'full');
  assert.equal(history.records[0].total_restored_items, 2);
  assert.doesNotMatch(JSON.stringify(history), /alice|私有日报|私有周报|私有组|私有归档/);
  assert.equal(view.document.activeElement, exportHistoryJson);

  filter.value = 'csv';
  control('bulk-history-undo-exports-result').value = 'partial';
  filter.dispatch('change');
  const exportHistoryCsv = control('bulk-history-undo-exports-csv');
  exportHistoryCsv.click();
  const historyCsv = Buffer.from(await view.files.at(-1).blob.arrayBuffer()).toString('utf8');
  assert.match(historyCsv, /^\ufeffschema,version,filter_format,filter_result,filter_from_utc,filter_to_utc,filter_time_window,filter_window_start_utc,filter_window_end_utc,filter_min_restored,filter_max_restored,filter_min_skipped,filter_max_skipped,filter_min_batches,filter_max_batches,filter_search_applied,filtered_records,filtered_total_batches,filtered_full_batches,filtered_partial_batches,filtered_restored_items,filtered_skipped_items,filtered_partial_rate_percent,filtered_average_batches_per_record,filtered_average_restored_items_per_record,filtered_average_skipped_items_per_record,generated_at_utc,format,result,total_batches,full_batches,partial_batches,total_restored_items,total_skipped_items\r\n/);
  assert.match(historyCsv, /"csv","partial",2,1,1,3,1\r\n$/);
  assert.doesNotMatch(historyCsv, /私有日报|私有周报|私有组|私有归档/);

  control('bulk-history-undo-exports-reset').click();
  const compareBase = control('bulk-history-undo-exports-compare-base');
  const compareTarget = control('bulk-history-undo-exports-compare-target');
  const compareStatus = control('bulk-history-undo-exports-compare-status');
  const compareJson = control('bulk-history-undo-exports-compare-json');
  const compareRows = control('bulk-history-undo-exports-compare-results');
  assert.equal(compareBase.children.length, 2);
  assert.equal(compareTarget.children.length, 2);
  assert.match(compareRows.textContent, /恢复项目.*2 → 3（\+1）/);
  assert.match(compareRows.textContent, /跳过项目.*0 → 1（\+1）/);
  assert.match(compareStatus.textContent, /差值为“对比 − 基准”/);
  compareJson.click();
  const comparison = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(comparison.schema, 'subhub.report-template-undo-export-comparison.v1');
  assert.deepEqual(comparison.delta, {
    total_batches: 1, full_batches: 0, partial_batches: 1, total_restored_items: 1, total_skipped_items: 1,
  });
  assert.doesNotMatch(JSON.stringify(comparison), /alice|私有日报|私有周报|私有组|私有归档|batchId|moveId/i);

  const trendWindow = control('bulk-history-undo-exports-trend-window');
  const trendRows = control('bulk-history-undo-exports-trend-rows');
  const trendStatus = control('bulk-history-undo-exports-trend-status');
  assert.equal(trendRows.children.length, 7);
  assert.match(trendRows.children[5].textContent, /2026-12-16 UTC.*1 次 · JSON 1 · CSV 0 · 完整 1/);
  assert.match(trendRows.children[6].textContent, /2026-12-17 UTC.*1 次 · JSON 0 · CSV 1 · 完整 0 · 含跳过 1/);
  assert.match(trendStatus.textContent, /2026-12-11 至 2026-12-17 UTC.*最多保留 10 次/);
  trendWindow.value = '30';
  trendWindow.dispatch('change');
  assert.equal(trendRows.children.length, 30);
  const trendMetric = control('bulk-history-undo-exports-trend-metric');
  trendMetric.value = 'skipped_items';
  trendMetric.dispatch('change');
  assert.equal(trendRows.children[28].children[2].style.width, '0%');
  assert.equal(trendRows.children[29].children[2].style.width, '100%');
  assert.match(trendStatus.textContent, /当前按跳过项绘图/);

  const trendJsonButton = control('bulk-history-undo-exports-trend-json');
  trendJsonButton.click();
  const trend = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(trend.schema, 'subhub.report-template-undo-export-trend.v3');
  assert.equal(trend.version, 3);
  assert.equal(trend.window_days, 30);
  assert.equal(trend.anchor_date_utc, '2026-12-17');
  assert.equal(trend.metric, 'skipped_items');
  assert.equal(trend.retained_records, 2);
  assert.deepEqual(trend.rows.slice(-2).map(row => [row.date_utc, row.json, row.csv, row.full, row.partial, row.total]), [
    ['2026-12-16', 1, 0, 1, 0, 1], ['2026-12-17', 0, 1, 0, 1, 1],
  ]);
  assert.equal(trend.rows.length, 30);
  assert.doesNotMatch(JSON.stringify(trend), /alice|私有日报|私有周报|私有组|私有归档/);
  const trendCsvButton = control('bulk-history-undo-exports-trend-csv');
  trendCsvButton.click();
  const trendCsv = Buffer.from(await view.files.at(-1).blob.arrayBuffer()).toString('utf8');
  assert.match(trendCsv, /^\ufeffschema,version,window_days,anchor_date_utc,filter_format,filter_result,filter_from_utc,filter_to_utc,filter_time_window,filter_window_start_utc,filter_window_end_utc,filter_min_restored,filter_max_restored,filter_min_skipped,filter_max_skipped,filter_min_batches,filter_max_batches,filter_search_applied,metric,date_utc,json,csv,full,partial,total,restored_items,skipped_items\r\n/);
  assert.match(trendCsv, /"2026-12-17",0,1,0,1,1,3,1/);

  const historySearch = control('bulk-history-undo-exports-search');
  const historySort = control('bulk-history-undo-exports-sort');
  const historyList = control('bulk-history-undo-exports-list');
  const searchTerms = control('bulk-history-undo-exports-search-terms');
  const searchClear = control('bulk-history-undo-exports-search-clear');
  historySort.value = 'oldest';
  historySort.dispatch('change');
  assert.equal(historyList.children[0].children[1].textContent, '2026-12-16 12:00:00.000 UTC');
  assert.equal(historyList.children[1].children[1].textContent, '2026-12-17 12:00:00.000 UTC');
  historySearch.value = 'json full 2026-12-16';
  historySearch.dispatch('input');
  assert.equal(historyList.children.length, 1);
  assert.equal(historyList.children[0].children[1].textContent, '2026-12-16 12:00:00.000 UTC');
  assert.deepEqual(searchTerms.children.map(button => button.textContent), ['json ×', 'full ×', '2026-12-16 ×']);
  searchTerms.children[1].click();
  assert.equal(historySearch.value, 'json 2026-12-16');
  assert.equal(historyList.children.length, 1);
  assert.equal(view.document.activeElement, historySearch);
  control('bulk-history-undo-exports-json').click();
  const searchedHistory = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(searchedHistory.schema, 'subhub.report-template-undo-export-history.v3');
  assert.equal(searchedHistory.version, 3);
  assert.equal(searchedHistory.filters.search_applied, true);
  assert.equal(searchedHistory.records.length, 1);
  assert.equal(searchedHistory.records[0].format, 'json');
  assert.doesNotMatch(JSON.stringify(searchedHistory.filters), /2026-12-16/);

  const presetName = control('bulk-history-undo-exports-filter-preset-name');
  presetName.value = '定位日';
  presetName.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();
  historySearch.value = 'csv';
  historySearch.dispatch('input');
  const presetPicker = control('bulk-history-undo-exports-filter-preset');
  presetPicker.value = '定位日';
  presetPicker.dispatch('change');
  control('bulk-history-undo-exports-filter-preset-preview').click();
  control('bulk-history-undo-exports-filter-preset-apply').click();
  assert.equal(historySearch.value, 'json 2026-12-16');
  assert.equal(historySort.value, 'newest');
  assert.equal(historyList.children.length, 1);
  searchClear.click();
  assert.equal(historySearch.value, '');
  assert.equal(historyList.children.length, 2);
  assert.equal(searchClear.disabled, true);
  assert.equal(view.document.activeElement, historySearch);
  assert.match(control('bulk-history-undo-exports-status').textContent, /其他筛选条件保持不变/);
});

test('undo export analytics compare adjacent UTC periods, persist named comparisons and compare complete statistics presets', async () => {
  let clock = Date.parse('2026-12-01T12:00:00Z');
  class ClockDate extends Date { static now() { return clock; } }
  const entries = [{ name: '日报', template: 'risk', favorite: true }, { name: '周报', template: 'summary', favorite: true }];
  const { control, view, localStorage } = await templateLibraryFixture(entries, false, webcrypto, ClockDate);
  const undo = () => {
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  const exportUndo = format => control(`bulk-history-undo-stats-${format}`).click();
  moveAllFavorites(control, '归档');
  undo();
  exportUndo('json');
  const historyFilter = control('bulk-history-undo-exports-filter');
  historyFilter.value = 'json';
  historyFilter.dispatch('change');
  const name = control('bulk-history-undo-exports-filter-preset-name');
  name.value = '仅 JSON';
  name.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();

  const trendWindow = control('bulk-history-undo-exports-trend-window');
  const trendMetric = control('bulk-history-undo-exports-trend-metric');
  trendWindow.value = '30';
  trendWindow.dispatch('change');
  trendMetric.value = 'skipped_items';
  trendMetric.dispatch('change');
  clock = Date.parse('2026-12-10T12:00:00Z');
  moveAllFavorites(control, '归档');
  undo();
  exportUndo('csv');
  historyFilter.value = 'csv';
  historyFilter.dispatch('change');
  name.value = '仅 CSV';
  name.dispatch('input');
  control('bulk-history-undo-exports-filter-preset-save').click();

  const presets = JSON.parse(localStorage.getItem('subhub.report-filter-presets.v1.11ht1wn.exports'));
  assert.equal(presets.entries.length, 2);
  assert.equal(presets.entries[1].values.trendWindow, '30');
  assert.equal(presets.entries[1].values.trendMetric, 'skipped_items');
  const presetBase = control('bulk-history-undo-exports-preset-compare-base');
  const presetTarget = control('bulk-history-undo-exports-preset-compare-target');
  presetBase.value = `preset:${encodeURIComponent('仅 JSON')}`;
  presetTarget.value = `preset:${encodeURIComponent('仅 CSV')}`;
  presetBase.dispatch('change');
  presetTarget.dispatch('change');
  const presetRows = control('bulk-history-undo-exports-preset-compare-results');
  assert.match(presetRows.textContent, /符合条件的记录.*1 → 1（0）/);
  control('bulk-history-undo-exports-preset-compare-json').click();
  const presetReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(presetReport.baseline.records, 1);
  assert.equal(presetReport.comparison.records, 1);
  assert.equal(presetReport.delta.records, 0);
  assert.doesNotMatch(JSON.stringify(presetReport), /仅 JSON|仅 CSV|alice|日报|周报|归档/);
  control('bulk-history-undo-exports-preset-compare-csv').click();
  const presetCsv = Buffer.from(await view.files.at(-1).blob.arrayBuffer()).toString('utf8');
  assert.match(presetCsv, /^\ufeffschema,version,baseline_source,comparison_source,metric,baseline,comparison,delta,baseline_filter_json,comparison_filter_json,retention_limit\r\n/);
  assert.doesNotMatch(presetCsv, /仅 JSON|仅 CSV|alice|日报|周报|归档/);

  historyFilter.value = 'csv';
  historyFilter.dispatch('change');
  presetBase.value = 'current-filter';
  presetTarget.value = `preset:${encodeURIComponent('仅 JSON')}`;
  presetBase.dispatch('change');
  control('bulk-history-undo-exports-preset-compare-json').click();
  const currentPresetReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(currentPresetReport.schema, 'subhub.report-template-undo-export-preset-comparison.v2');
  assert.equal(currentPresetReport.baseline_source, 'current');
  assert.equal(currentPresetReport.comparison_source, 'preset');
  assert.equal(currentPresetReport.baseline.records, 1);
  assert.equal(currentPresetReport.comparison.records, 1);
  assert.doesNotMatch(JSON.stringify(currentPresetReport), /仅 JSON|仅 CSV|alice|归档/);
  assert.match(control('bulk-history-undo-exports-preset-compare-status').textContent, /已发起统计条件对照 JSON 下载/);

  historyFilter.value = '';
  historyFilter.dispatch('change');
  control('bulk-history-undo-exports-breakdown-json').click();
  const breakdown = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(breakdown.schema, 'subhub.report-template-undo-export-breakdown.v2');
  assert.equal(breakdown.version, 2);
  assert.equal(breakdown.filtered_records, 2);
  assert.equal(breakdown.retained_records_total, 2);
  assert.equal(breakdown.rows.length, 4);
  assert.deepEqual(breakdown.rows.map(row => [row.format, row.result, row.records]), [
    ['json', 'full', 1], ['json', 'partial', 0], ['csv', 'full', 1], ['csv', 'partial', 0],
  ]);
  assert.equal(breakdown.daily_summary.date_basis, 'exported_at_utc');
  assert.equal(breakdown.daily_summary.observed_days, 2);
  assert.equal(breakdown.daily_summary.span_days, 10);
  assert.equal(breakdown.daily_summary.average_records_per_observed_day, 1);
  assert.deepEqual(breakdown.daily_breakdown.map(day => day.records), [1, 1]);
  assert.doesNotMatch(JSON.stringify(breakdown), /alice|日报|周报|归档|batchId|moveId/i);
  control('bulk-history-undo-exports-breakdown-csv').click();
  const breakdownCsv = Buffer.from(await view.files.at(-1).blob.arrayBuffer()).toString('utf8');
  assert.match(breakdownCsv, /^\ufeffschema,version,format,result,records,filtered_share_percent,format_share_percent,total_batches,total_restored_items,total_skipped_items,average_batches_per_record,average_restored_items_per_record,average_skipped_items_per_record,summary_json,filters_json,daily_summary_json,daily_breakdown_json,filtered_records,retained_records_total,retention_limit\r\n/);
  assert.match(breakdownCsv, /"csv","full",1,/);
  assert.doesNotMatch(breakdownCsv, /alice|日报|周报|归档|batchId|moveId/i);
  trendWindow.value = '7';
  trendWindow.dispatch('change');
  trendMetric.value = 'total';
  trendMetric.dispatch('change');
  const periodRows = control('bulk-history-undo-exports-period-compare-results');
  assert.match(periodRows.textContent, /前一周期.*2026-11-27 至 2026-12-03 UTC/);
  const periodStatus = control('bulk-history-undo-exports-period-compare-status');
  assert.match(periodStatus.textContent, /不表示未保留历史/);
  control('bulk-history-undo-exports-period-compare-json').click();
  const periodReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(periodReport.window_days, 7);
  assert.equal(periodReport.previous_period.from_utc, '2026-11-27');
  assert.equal(periodReport.previous_period.to_utc, '2026-12-03');
  assert.equal(periodReport.previous_period.records, 1);
  assert.equal(periodReport.current_period.from_utc, '2026-12-04');
  assert.equal(periodReport.current_period.records, 1);
  assert.equal(periodReport.comparison.metric_value.delta, 0);
  assert.match(periodReport.sampling, /不表示未保留历史/);
  control('bulk-history-undo-exports-period-compare-csv').click();
  const periodCsv = Buffer.from(await view.files.at(-1).blob.arrayBuffer()).toString('utf8');
  assert.match(periodCsv, /^\ufeffschema,version,window_days,metric,period,from_utc,to_utc,measure,previous,current,delta,filter_format,filter_result,filter_from_utc,filter_to_utc,filter_time_window,filter_window_start_utc,filter_window_end_utc,filter_min_restored,filter_max_restored,filter_min_skipped,filter_max_skipped,filter_min_batches,filter_max_batches,filter_search_applied,retention_note\r\n/);
  assert.match(periodCsv, /"all","all",,,"","","",/);

  const comparisonBase = control('bulk-history-undo-exports-compare-base');
  const comparisonTarget = control('bulk-history-undo-exports-compare-target');
  comparisonBase.value = '1';
  comparisonTarget.value = '0';
  comparisonBase.dispatch('change');
  comparisonTarget.dispatch('change');
  const savedName = control('bulk-history-undo-exports-saved-compare-name');
  savedName.value = '十二月阶段';
  savedName.dispatch('input');
  control('bulk-history-undo-exports-saved-compare-save').click();
  const storeKey = 'subhub.report-filter-presets.v1.11ht1wn.exports.saved-comparisons.v1';
  const saved = JSON.parse(localStorage.getItem(storeKey));
  assert.equal(saved.schema, 'subhub.report-template-undo-export-saved-comparisons.v1');
  assert.equal(saved.entries.length, 1);
  assert.equal(saved.entries[0].name, '十二月阶段');
  assert.doesNotMatch(JSON.stringify(saved), /alice|日报|周报|归档|batchId|moveId/i);
  const remoteSnapshot = JSON.stringify({ schema: saved.schema, entries: saved.entries }, null, 2);
  localStorage.setItem(storeKey, remoteSnapshot);
  savedName.value = '不可覆盖';
  savedName.dispatch('input');
  control('bulk-history-undo-exports-saved-compare-rename').click();
  assert.equal(localStorage.getItem(storeKey), remoteSnapshot);
  assert.match(control('bulk-history-undo-exports-saved-compare-status').textContent, /其他标签页更改/);
  control('bulk-history-undo-exports-saved-compare-refresh').click();

  const historyClear = control('bulk-history-undo-exports-clear');
  historyClear.click();
  historyClear.click();
  assert.equal(JSON.parse(localStorage.getItem(storeKey)).entries.length, 1);
  historyFilter.value = '';
  historyFilter.dispatch('change');
  const savedPicker = control('bulk-history-undo-exports-saved-compare-picker');
  savedPicker.value = '十二月阶段';
  savedPicker.dispatch('change');
  const savedRows = control('bulk-history-undo-exports-saved-compare-results');
  assert.match(savedRows.textContent, /恢复项目/);
  savedName.value = '阶段对照';
  savedName.dispatch('input');
  control('bulk-history-undo-exports-saved-compare-rename').click();
  assert.equal(JSON.parse(localStorage.getItem(storeKey)).entries[0].name, '阶段对照');
  const deleteButton = control('bulk-history-undo-exports-saved-compare-delete');
  deleteButton.click();
  assert.match(control('bulk-history-undo-exports-saved-compare-status').textContent, /按一次确认删除/);
  deleteButton.click();
  assert.equal(JSON.parse(localStorage.getItem(storeKey)).entries.length, 0);
});

test('saved undo-export comparison picker recovers across empty, populated, storage and session boundaries', async () => {
  const { control, view, reader, switchUser, localStorage } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true },
  ]);
  const prefix = 'bulk-history-undo-exports-saved-compare-';
  const storeKey = 'subhub.report-filter-presets.v1.11ht1wn.exports.saved-comparisons.v1';
  const picker = control(prefix + 'picker');
  const name = control(prefix + 'name');
  const choose = selection => {
    picker.value = selection;
    picker.dispatch('change');
  };
  const save = value => {
    name.value = value;
    name.dispatch('input');
    control(prefix + 'save').click();
  };
  const remove = () => {
    control(prefix + 'delete').click();
    control(prefix + 'delete').click();
  };
  const choices = () => picker.children.map(option => option.value);
  const savedNames = () => JSON.parse(localStorage.getItem(storeKey)).entries.map(entry => entry.name);
  view.body.querySelector('[data-source-card-overview]').open = true;
  view.body.querySelector('.source-card-trend-reader').open = true;
  control('bulk-history').open = true;
  control('bulk-history-undo-exports').open = true;
  control(prefix + 'refresh').click();
  assert.equal(picker.isConnected, true);
  assert.equal(picker.closest('[hidden]'), null);
  assert.deepEqual(choices(), ['']);
  assert.match(picker.textContent, /暂无已保存对比/);
  assert.equal(picker.disabled, true);

  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  control('bulk-history-undo-stats-json').click();
  control('bulk-history-undo-stats-csv').click();
  control('bulk-history-undo-exports-compare-base').value = '1';
  control('bulk-history-undo-exports-compare-target').value = '0';
  control('bulk-history-undo-exports-compare-base').dispatch('change');
  control('bulk-history-undo-exports-compare-target').dispatch('change');
  save('首份对比');
  assert.deepEqual(savedNames(), ['首份对比']);
  assert.deepEqual(choices(), ['', '首份对比']);
  assert.equal(picker.disabled, false);
  choose('');
  assert.equal(control(prefix + 'delete').disabled, true);
  assert.equal(control(prefix + 'results').children.length, 0);
  choose('首份对比');
  assert.equal(name.value, '首份对比');
  assert.equal(control(prefix + 'delete').disabled, false);
  assert.match(control(prefix + 'results').textContent, /恢复项目/);

  save('第二份对比');
  assert.deepEqual(savedNames(), ['第二份对比', '首份对比']);
  assert.deepEqual(choices(), ['', '第二份对比', '首份对比']);
  assert.equal(picker.disabled, false);
  remove();
  assert.deepEqual(savedNames(), ['首份对比']);
  assert.equal(picker.disabled, false);
  choose('首份对比');
  remove();
  assert.deepEqual(savedNames(), []);
  assert.deepEqual(choices(), ['']);
  assert.equal(picker.disabled, true);
  save('保留对比');
  assert.equal(picker.disabled, false);

  const saved = localStorage.getItem(storeKey);
  localStorage.setItem(storeKey, '{damaged');
  control(prefix + 'refresh').click();
  assert.equal(picker.disabled, true);
  assert.equal(control(prefix + 'save').disabled, true);
  assert.deepEqual(choices(), ['']);
  assert.equal(localStorage.getItem(storeKey), '{damaged');
  localStorage.setItem(storeKey, saved);
  control(prefix + 'refresh').click();
  assert.equal(picker.disabled, false);
  assert.deepEqual(choices(), ['', '保留对比']);

  const oldRefresh = control(prefix + 'refresh');
  switchUser('bob');
  name.value = '旧会话不得写入';
  name.dispatch('input');
  assert.equal(picker.disabled, true);
  assert.deepEqual(choices(), []);
  oldRefresh.click();
  choose('保留对比');
  assert.equal(localStorage.getItem(storeKey), saved);
  await reader.read(view.files[0].blob);
  control(prefix + 'refresh').click();
  assert.equal(control(prefix + 'picker').disabled, true);
  assert.deepEqual(control(prefix + 'picker').children.map(option => option.value), ['']);
  switchUser('alice');
  await reader.read(view.files[0].blob);
  control(prefix + 'refresh').click();
  const restored = control(prefix + 'picker');
  assert.notEqual(restored, picker);
  assert.equal(restored.disabled, false);
  assert.deepEqual(restored.children.map(option => option.value), ['', '保留对比']);
  restored.value = '保留对比';
  restored.dispatch('change');
  assert.match(control(prefix + 'results').textContent, /恢复项目/);
  assert.equal(localStorage.getItem(storeKey), saved);
});

test('undo export clearing confirms all formats, resets stale prompts and leaves undo statistics and stored history intact', async () => {
  const { control, view, localStorage } = await templateLibraryFixture([{ name: '日报', template: 'full', favorite: true }]);
  moveAllFavorites(control, '归档');
  control('bulk-history-undo').click();
  control('bulk-history-undo-confirm').click();
  const panel = control('bulk-history-undo-exports');
  const list = control('bulk-history-undo-exports-list');
  const filter = control('bulk-history-undo-exports-filter');
  const from = control('bulk-history-undo-exports-from');
  const clear = control('bulk-history-undo-exports-clear');
  const cancel = control('bulk-history-undo-exports-cancel');
  const json = control('bulk-history-undo-stats-json');
  const saved = localStorage.getItem(historyKey);
  json.click();
  clear.click();
  assert.equal(view.document.activeElement, cancel);
  assert.equal(cancel.getAttribute('aria-describedby'), panel.querySelector('[role="status"]').id);
  cancel.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(cancel.hidden, false);
  cancel.dispatch('keydown', { key: 'Escape' });
  assert.equal(view.document.activeElement, clear);
  assert.equal(list.children.length, 1);
  clear.click();
  control('bulk-history-undo-stats-csv').click();
  assert.equal(cancel.hidden, true);
  clear.click();
  filter.value = 'json';
  filter.dispatch('change');
  assert.equal(cancel.hidden, true);
  clear.click();
  assert.match(panel.textContent, /确定清空全部 2 条导出历史.*包含被筛选隐藏的记录/);
  from.value = new Date().toISOString().slice(0, 10);
  from.dispatch('change');
  assert.equal(cancel.hidden, true);
  clear.click();
  assert.match(panel.textContent, /确定清空全部 2 条导出历史.*包含被筛选隐藏的记录/);
  clear.click();
  assert.equal(view.document.activeElement, panel.querySelector('summary'));
  assert.equal(clear.disabled, true);
  assert.equal(filter.value, '');
  assert.equal(list.children.length, 0);
  assert.equal(localStorage.getItem(historyKey), saved);
  assert.match(control('bulk-history-undo-stats').textContent, /共 1 批/);
  json.click();
  const clearHistory = control('bulk-history-clear');
  clearHistory.click();
  control('bulk-history-cancel').click();
  const remove = localStorage.removeItem;
  localStorage.removeItem = () => { throw new Error('denied'); };
  clearHistory.click();
  clearHistory.click();
  assert.equal(list.children.length, 1);
  localStorage.removeItem = remove;
  clearHistory.click();
  clearHistory.click();
  assert.equal(list.children.length, 0);
  assert.equal(json.disabled, true);
});

test('history clearing requires fresh confirmation and handles cancellation, storage conflicts and removal failures independently', async () => {
  const entry = { name: '日报', template: 'summary', favorite: true };
  const { view, control, localStorage, stored, writes } = await templateLibraryFixture([entry]);
  moveAllFavorites(control, '第一组');
  const panel = control('bulk-history');
  const clear = control('bulk-history-clear');
  const cancel = control('bulk-history-cancel');
  const saved = localStorage.getItem(historyKey);
  clear.click();
  assert.match(panel.textContent, /确定清空当前账号的 1 条历史.*无法撤销/);
  assert.equal(view.document.activeElement, cancel);
  cancel.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(cancel.hidden, false);
  cancel.dispatch('keydown', { key: 'Escape' });
  assert.equal(cancel.hidden, true);
  assert.equal(view.document.activeElement, clear);
  assert.equal(localStorage.getItem(historyKey), saved);
  clear.click();
  const changed = saved.replace('第一组', '另一标签页');
  localStorage.setItem(historyKey, changed);
  clear.click();
  assert.equal(localStorage.getItem(historyKey), changed);
  assert.match(panel.textContent, /另一标签页.*历史已更改，已取消清空/);
  const remove = localStorage.removeItem;
  localStorage.removeItem = () => { throw new Error('private-error'); };
  clear.click();
  clear.click();
  assert.match(panel.textContent, /无法清空历史/);
  assert.doesNotMatch(panel.textContent, /private-error/);
  assert.equal(localStorage.getItem(historyKey), changed);
  localStorage.removeItem = remove;
  clear.click();
  clear.click();
  assert.equal(localStorage.getItem(historyKey), null);
  assert.equal(clear.disabled, true);
  assert.equal(view.document.activeElement, panel.querySelector('summary'));
  assert.equal(control('bulk-history-list').children.length, 0);
  assert.deepEqual(stored(), [{ ...entry, group: '第一组' }]);
  assert.equal(writes.length, 1);
});

test('bulk history caps retention and preserves earlier data when saving a successful move fails', async () => {
  const entry = { name: '日报', template: 'summary', favorite: true };
  const { view, control, localStorage, stored } = await templateLibraryFixture([entry]);
  for (let index = 1; index <= 11; index++) moveAllFavorites(control, `第${index}组`);
  const saved = localStorage.getItem(historyKey);
  const records = JSON.parse(saved).records;
  assert.equal(records.length, 10);
  assert.equal(records[0].to, '第11组');
  assert.equal(records.at(-1).to, '第2组');
  const write = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key === historyKey) throw new Error('private-error');
    write(key, value);
  };
  moveAllFavorites(control, '第12组');
  assert.deepEqual(stored(), [{ ...entry, group: '第12组' }]);
  assert.match(view.body.textContent, /移动成功，但历史未保存/);
  assert.doesNotMatch(control('bulk-history').textContent, /private-error|第12组/);
  assert.equal(localStorage.getItem(historyKey), saved);
});

test('invalid or oversized history is neither displayed nor overwritten and does not lock template edits', async () => {
  const entry = { name: '日报', template: 'risk', favorite: true };
  const { control, localStorage, stored } = await templateLibraryFixture([entry]);
  const item = { name: '异常记录', from: '旧组' };
  const record = { at: Date.now(), to: '新组', items: [item], skipped: 0 };
  const invalid = [{ ...record, extra: 1 }, { ...record, at: -1 }, { ...record, skipped: 12 }, { ...record, items: [item, item] },
    { ...record, to: item.from }, { ...record, to: '新组\u200b' }, { ...record, items: [{ ...item, template: 'risk' }] }];
  const raws = invalid.map(value => JSON.stringify({ schema: historySchema, records: [value] }));
  raws.push('{invalid', ' '.repeat(24 * 1024) + JSON.stringify({ schema: historySchema, records: [record] }));
  for (const [index, raw] of raws.entries()) {
    localStorage.setItem(historyKey, raw);
    moveAllFavorites(control, `目标${index}`);
    assert.equal(stored()[0].group, `目标${index}`);
    assert.equal(localStorage.getItem(historyKey), raw);
    assert.equal(control('bulk-history-clear').disabled, true);
    assert.match(control('bulk-history').textContent, /格式无效/);
    assert.doesNotMatch(control('bulk-history').textContent, /异常记录/);
  }
});

test('report template library fails closed on invalid storage and keeps saved codes selectable when clipboard access fails', async () => {
  const invalidView = trendDownloads({ localStorage: { getItem: () => '{invalid', setItem() { assert.fail('invalid data must not be overwritten'); } } });
  const invalidBox = sourceRows(invalidView, ['invalid-library-source']);
  const invalidReader = trendReader(invalidView);
  invalidView.api.update(invalidBox, [{ id: 'invalid-library-source', group: '工作组' }], { user: 'alice' });
  invalidView.button('json').click();
  await invalidReader.read(invalidView.files[0].blob);
  assert.equal(invalidReader.control('share-template-save').disabled, true);
  assert.match(invalidView.body.querySelector('.source-card-template-library').textContent, /格式无效，已锁定/);

  const storage = new Map();
  let rejectCopy, copyCalls = 0;
  const deniedView = trendDownloads({
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    navigator: { clipboard: { writeText: () => {
      copyCalls++;
      if (copyCalls === 1) return Promise.reject(new Error('clipboard denied'));
      return new Promise((resolve, reject) => { rejectCopy = reject; });
    } } },
  });
  const box = sourceRows(deniedView, ['copy-source']);
  const reader = trendReader(deniedView);
  deniedView.api.update(box, [{ id: 'copy-source', group: '工作组' }], { user: 'alice' });
  deniedView.button('json').click();
  await reader.read(deniedView.files[0].blob);
  const name = reader.control('share-template-name');
  name.value = '备用模板';
  name.dispatch('input');
  reader.control('share-template-save').click();
  reader.control('share-template-library-copy').click();
  await new Promise(resolve => setImmediate(resolve));
  const codeField = reader.control('share-template-code');
  assert.ok(codeField.value.startsWith('subhub-report-template.v1:'));
  assert.equal(deniedView.document.activeElement, codeField);
  assert.match(reader.control('share-template-copy').parentNode.textContent, /无法自动复制，请手动复制已选中的模板码/);
  const copyButton = reader.control('share-template-copy');
  copyButton.focus();
  const pendingCopy = copyButton.events.click();
  name.focus();
  rejectCopy(new Error('clipboard denied'));
  await pendingCopy;
  assert.equal(deniedView.document.activeElement, name, 'template fallback preserves focus moved during clipboard failure');
});

test('comparison CSV neutralizes formula-like group names and distinguishes zero from unknown or missing samples', async () => {
  const group = '=SUM("1",2)';
  const layout = JSON.stringify({ groups: [group], assignments: { a: group } });
  const view = trendDownloads({ localStorage: { getItem: () => layout } });
  const box = sourceRows(view);
  const now = Date.parse('2026-12-15T00:00:00Z');
  const sources = [{ id: 'a' }, { id: 'b', group, last_sync: now }];
  view.api.update(box, sources, { now });
  view.api.update(box, [...sources, { id: 'c', group }], { now: now + 60000 });
  view.button('csv').click();
  const reader = trendReader(view);
  await reader.read(view.files[0].blob);
  reader.select('baseline', 1);
  reader.control('report-csv').click();
  const { name, blob } = view.files[1];
  assert.equal(name, 'subhub-group-health-comparison.csv');
  assert.equal(blob.type, 'text/csv;charset=utf-8');
  const [header, custom, automatic, end] = Buffer.from(await blob.arrayBuffer()).toString('utf8').split('\r\n');
  assert.match(header, /^\ufeffgroup,group_type,comparison_status,file_format,file_window,file_sample_index,file_observed_at_utc/);
  assert.match(header, /current_health_percent,delta_healthy_sources,delta_assessed_sources,delta_unknown_sources,delta_health_percentage_points,direction$/);
  assert.ok(custom.startsWith(`"'=SUM(""1"",2)","自定义","待评估","csv",`));
  assert.ok(custom.endsWith('"待评估",0,0,1,,0,0,0,,"本页减文件"'));
  assert.ok(automatic.startsWith(`"'=SUM(""1"",2)","自动","缺测","csv",`));
  assert.ok(automatic.includes('"缺测",,,,,"本页全部快照",2,'));
  assert.ok(automatic.endsWith('"已评估",1,1,1,100,,,,,"本页减文件"'));
  assert.equal(end, '');
  reader.control('report-json').click();
  const { groups } = JSON.parse(await view.files[2].blob.text());
  assert.equal(groups[1].status, '缺测');
  assert.equal(groups[1].file.health_percent, null);
  assert.equal(groups[1].delta, null);
});

test('reports describe ambiguous, unmatched and unselected groups without filling in hidden page data', async () => {
  const view = trendDownloads();
  const box = sourceRows(view);
  const first = { id: 'a', group: '+测试' };
  const second = { id: 'b', group: "'+测试" };
  const third = { id: 'c', group: '其他' };
  view.api.update(box, [first, third]);
  view.button('csv').click();
  view.button('json').click();
  view.api.update(box, [first, second, third]);
  const reader = trendReader(view);
  const download = async () => {
    reader.control('report-json').click();
    return JSON.parse(await view.files.at(-1).blob.text()).groups;
  };
  await reader.read(view.files[0].blob);
  const [collision] = await download();
  assert.equal(collision.status, '组名歧义');
  assert.equal(collision.current, null);
  assert.equal(collision.delta, null);
  await reader.read(view.files[1].blob);
  const pick = view.body.querySelector('[data-source-card-compare="auto:+测试"]');
  pick.checked = false;
  pick.dispatch('change');
  const [unselected, paired] = await download();
  assert.equal(unselected.status, '未勾选');
  assert.equal(unselected.current, null);
  assert.equal(unselected.delta, null);
  assert.equal(paired.group, '其他');
  view.api.update(box, [third]);
  const [unmatched] = await download();
  assert.equal(unmatched.status, '未匹配');
  assert.equal(unmatched.current, null);
  assert.equal(unmatched.delta, null);
  const last = view.body.querySelector('[data-source-card-compare]');
  last.checked = false;
  last.dispatch('change');
  assert.equal(reader.control('report-json').disabled, true);
  assert.equal(reader.control('report-csv').disabled, true);
  assert.match(view.body.textContent, /请先勾选本页分组，再导出对比报告/);
});

test('report controls block pending reads and detached sessions, preserve focus on refresh and allow download retries', async () => {
  const options = {};
  const view = trendDownloads(options);
  const box = sourceRows(view, ['a']);
  const update = user => view.api.update(box, [{ id: 'a', group: '工作' }], { user });
  update('alice');
  view.button('json').click();
  const reader = trendReader(view);
  const file = view.files[0].blob;
  await reader.read(file);
  const old = reader.control('report-csv');
  options.blocked = true;
  old.click();
  assert.match(view.body.textContent, /对比报告导出失败.*重试/);
  assert.doesNotMatch(view.body.textContent, /private-browser-error/);
  assert.equal(view.body.querySelector('a'), null);
  assert.deepEqual(view.revoked, ['blob:test-0', 'blob:test-1']);
  options.blocked = false;
  const request = Promise.withResolvers();
  await reader.read({ size: file.size, text: () => request.promise });
  assert.equal(old.disabled, true);
  old.dispatch('click');
  assert.equal(view.files.length, 1);
  request.resolve('invalid');
  await new Promise(resolve => setImmediate(resolve));
  old.click();
  assert.equal(view.files.length, 2);
  view.body.querySelector('[data-source-card-overview]').open = true;
  old.focus();
  update('alice');
  const refreshed = reader.control('report-csv');
  assert.equal(view.document.activeElement, refreshed);
  old.click();
  reader.control('clear').click();
  refreshed.dispatch('click');
  assert.equal(view.files.length, 2);
  await reader.read(file);
  update('bob');
  refreshed.click();
  const current = reader.control('report-csv');
  assert.equal(current.disabled, true);
  await reader.read(file);
  view.api.clear();
  current.click();
  assert.equal(view.files.length, 2);
});

test('share registry filters by template type and inclusive UTC capture dates', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['share-filter-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'share-filter-source', group: '运营' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const template = reader.control('report-template');
  const issue = (kind, nameValue) => {
    template.value = kind;
    template.dispatch('change');
    reader.control('share-template-create').click();
    const name = reader.control('share-registry-name');
    name.value = nameValue;
    name.dispatch('input');
    reader.control('share-registry-add').click();
  };
  issue('summary', '摘要码');
  issue('risk', '风险码');
  const key = 'subhub.report-share-registry.v1.11ht1wn';
  const saved = JSON.parse(storage.get(key));
  saved.entries[0].saved_at_utc = '2026-12-01T00:00:00.000Z';
  saved.entries[1].saved_at_utc = '2026-12-05T00:00:00.000Z';
  storage.set(key, JSON.stringify(saved));
  reader.control('share-registry-refresh').click();
  let registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  const templateFilter = control('template-filter');
  templateFilter.value = 'summary';
  templateFilter.dispatch('change');
  assert.equal(control('choices').querySelectorAll('input').length, 1);
  assert.equal(control('choices').querySelector('input').value, '摘要码');
  control('from-date').value = '2026-12-01';
  control('to-date').value = '2026-12-01';
  control('to-date').dispatch('change');
  assert.equal(control('choices').querySelectorAll('input').length, 1);
  assert.equal(control('choices').querySelector('input').value, '摘要码');
  const dateWindow = control('date-window');
  dateWindow.value = '7d';
  dateWindow.dispatch('change');
  assert.equal(control('from-date').value, '2026-11-29');
  assert.equal(control('to-date').value, '2026-12-05');
  assert.equal(control('choices').querySelectorAll('input').length, 1);
  assert.equal(control('choices').querySelector('input').value, '摘要码');
  assert.match(control('filter-summary').textContent, /最新收录日起 7 个 UTC 日/);
  control('from-date').value = '2026-12-01';
  control('to-date').value = '2026-11-30';
  control('to-date').dispatch('change');
  assert.match(control('status').textContent, /日期范围无效/);
  assert.equal(control('choices').querySelectorAll('input').length, 0);
  assert.equal(control('bulk-delete').disabled, true);
});

test('share registry stores structural filter views per account and omits search text and share codes', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['saved-view-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'saved-view-source', group: '运营' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const issue = (template, nameValue) => {
    const templatePicker = reader.control('report-template');
    templatePicker.value = template;
    templatePicker.dispatch('change');
    reader.control('share-template-create').click();
    reader.control('share-registry-name').value = nameValue;
    reader.control('share-registry-name').dispatch('input');
    reader.control('share-registry-add').click();
  };
  issue('summary', 'private-summary-code');
  issue('risk', 'private-risk-code');
  let registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  const viewKey = 'subhub.report-share-registry.v1.11ht1wn.filter-views.v1';
  control('search').value = 'private-summary-code';
  control('search').dispatch('input');
  control('source-filter').value = 'sent';
  control('source-filter').dispatch('change');
  control('template-filter').value = 'summary';
  control('template-filter').dispatch('change');
  control('from-date').value = '2026-12-01';
  control('to-date').value = '2026-12-02';
  control('to-date').dispatch('change');
  control('filter-view-name').value = '本机来源视图';
  control('filter-view-name').dispatch('input');
  control('filter-view-save').click();
  let stored = JSON.parse(storage.get(viewKey));
  assert.equal(stored.schema, 'subhub.report-share-registry-filter-views.v1');
  assert.deepEqual(stored.entries, [{ name: '本机来源视图', filters: {
    source: 'sent', state: 'all', template: 'summary', group: 'all', selection: 'all', sort: 'saved', search_mode: 'all',
    from_date_utc: '2026-12-01', to_date_utc: '2026-12-02',
  } }]);
  assert.doesNotMatch(JSON.stringify(stored), /private-summary-code|private-risk-code|subhub-report-template\.v1:/);
  control('filter-view-picker').value = '本机来源视图';
  control('filter-view-picker').dispatch('change');
  control('filter-view-transfer-export').click();
  const transfer = control('filter-view-transfer');
  const portable = JSON.parse(transfer.value);
  assert.equal(portable.schema, 'subhub.report-share-filter-view.v1');
  assert.equal(portable.name, '本机来源视图');
  assert.deepEqual(Object.keys(portable).sort(), ['filters', 'name', 'schema']);
  assert.doesNotMatch(transfer.value, /sensitive-term|private-summary-code|private-risk-code|alice/);
  transfer.value = JSON.stringify({ ...portable, name: '接收的视图' });
  transfer.dispatch('input');
  control('filter-view-transfer-preview').click();
  assert.match(control('filter-view-transfer-status').textContent, /添加为新的本机视图/);
  const transfersBeforeImport = JSON.parse(storage.get(viewKey)).entries.length;
  assert.equal(transfersBeforeImport, 1);
  assert.equal(control('filter-view-transfer-apply').disabled, false);
  control('filter-view-transfer-apply').click();
  assert.equal(JSON.parse(storage.get(viewKey)).entries.length, transfersBeforeImport + 1);
  assert.match(control('filter-view-transfer-status').textContent, /已导入“接收的视图”/);
  transfer.value = JSON.stringify({ ...portable, name: '接收的视图', filters: { ...portable.filters, sort: 'newest' } });
  transfer.dispatch('input');
  control('filter-view-transfer-preview').click();
  assert.equal(control('filter-view-transfer-apply').disabled, true);
  assert.equal(JSON.parse(storage.get(viewKey)).entries.find(entry => entry.name === '接收的视图').filters.sort, 'saved');
  const mode = control('filter-view-transfer-mode');
  mode.value = 'replace';
  mode.dispatch('change');
  control('filter-view-transfer-preview').click();
  assert.equal(control('filter-view-transfer-apply').disabled, false);
  registry.dispatch('keydown', { key: 'Escape' });
  assert.match(control('filter-view-transfer-status').textContent, /已取消筛选视图导入预览/);
  assert.equal(JSON.parse(storage.get(viewKey)).entries.find(entry => entry.name === '接收的视图').filters.sort, 'saved');
  control('filter-view-transfer-preview').click();
  control('filter-view-transfer-apply').click();
  assert.equal(JSON.parse(storage.get(viewKey)).entries.find(entry => entry.name === '接收的视图').filters.sort, 'newest');

  control('search').value = 'sensitive-term';
  control('search').dispatch('input');
  control('source-filter').value = 'received';
  control('source-filter').dispatch('change');
  control('template-filter').value = 'risk';
  control('template-filter').dispatch('change');
  control('filter-view-picker').value = '本机来源视图';
  control('filter-view-picker').dispatch('change');
  assert.match(control('filter-view-preview').textContent, /来源 本机生成.*模板 精简摘要.*备注搜索词不包含/);
  control('filter-view-apply').click();
  assert.equal(control('search').value, '');
  assert.equal(control('source-filter').value, 'sent');
  assert.equal(control('template-filter').value, 'summary');
  assert.equal(control('from-date').value, '2026-12-01');
  assert.equal(control('to-date').value, '2026-12-02');
  assert.match(control('filter-view-status').textContent, /隐藏的批量选择仍保留/);
  const sort = control('sort');
  const updateView = control('filter-view-update');
  sort.value = 'name';
  sort.dispatch('change');
  updateView.click();
  assert.match(updateView.textContent, /确认更新/);
  assert.match(control('filter-view-preview').textContent, /更新预览“本机来源视图”.*收录顺序 → 备注名称/);
  sort.value = 'saved';
  sort.dispatch('change');
  assert.match(control('filter-view-status').textContent, /更新预览已取消/);
  assert.equal(JSON.parse(storage.get(viewKey)).entries[0].filters.sort, 'saved');
  sort.value = 'newest';
  sort.dispatch('change');
  updateView.click();
  updateView.click();
  assert.equal(JSON.parse(storage.get(viewKey)).entries[0].filters.sort, 'newest');
  assert.match(control('filter-view-status').textContent, /已更新“本机来源视图”/);

  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  view.api.update(box, [{ id: 'saved-view-source', group: '运营' }], { user: 'bob' });
  registry = view.body.querySelector('.source-card-share-registry');
  assert.equal(control('filter-view-picker').children.length, 1);
  view.api.update(box, [{ id: 'saved-view-source', group: '运营' }], { user: 'alice' });
  registry = view.body.querySelector('.source-card-share-registry');
  assert.equal(control('filter-view-picker').children.length, 3);

  control('filter-view-picker').value = '本机来源视图';
  control('filter-view-picker').dispatch('change');
  control('filter-view-delete').click();
  assert.match(control('filter-view-delete').textContent, /再次确认/);
  registry.dispatch('keydown', { key: 'Escape' });
  assert.match(control('filter-view-status').textContent, /已取消删除/);
  assert.equal(JSON.parse(storage.get(viewKey)).entries.length, 2);

  storage.set(viewKey, JSON.stringify({ schema: stored.schema, entries: [] }));
  control('filter-view-apply').click();
  assert.match(control('filter-view-status').textContent, /其他标签页更新筛选视图/);
  assert.equal(control('search').value, '');
  assert.equal(control('filter-view-picker').children.length, 1);

  const bobViewKey = `subhub.report-share-registry.v1.${accountKey('bob')}.filter-views.v1`;
  const legacy = JSON.stringify({ schema: stored.schema, entries: [{ name: '旧版视图', filters: {
    source: 'all', state: 'all', template: 'all', selection: 'all', sort: 'saved', search_mode: 'all',
    from_date_utc: '', to_date_utc: '',
  } }] });
  storage.set(bobViewKey, legacy);
  view.api.update(box, [{ id: 'saved-view-source', group: '运营' }], { user: 'bob' });
  registry = view.body.querySelector('.source-card-share-registry');
  assert.equal(control('filter-view-picker').children.length, 2);
  control('filter-view-picker').value = '旧版视图';
  control('filter-view-picker').dispatch('change');
  control('filter-view-apply').click();
  assert.equal(control('group-filter').value, 'all');

  const invalidGroup = JSON.stringify({ schema: stored.schema, entries: [{ name: '空分组视图', filters: {
    source: 'all', state: 'all', template: 'all', group: null, selection: 'all', sort: 'saved', search_mode: 'all',
    from_date_utc: '', to_date_utc: '',
  } }] });
  storage.set(bobViewKey, invalidGroup);
  control('filter-view-refresh').click();
  assert.match(control('filter-view-status').textContent, /存档无效.*锁定写入/);
  assert.equal(storage.get(bobViewKey), invalidGroup);
  control('filter-view-transfer').value = '{"schema":"invalid"}';
  control('filter-view-transfer').dispatch('input');
  assert.equal(control('filter-view-transfer').disabled, true);
  assert.equal(control('filter-view-transfer-mode').disabled, true);
  assert.equal(control('filter-view-transfer-preview').disabled, true);

  const corrupt = '{"schema":"subhub.report-share-registry-filter-views.v1","entries":[{"name":"坏视图","filters":{"search":"敏感词"}}]}';
  storage.set(bobViewKey, corrupt);
  view.api.update(box, [{ id: 'saved-view-source', group: '运营' }], { user: 'bob' });
  registry = view.body.querySelector('.source-card-share-registry');
  assert.equal(control('filter-view-picker').children.length, 1);
  assert.equal(control('filter-view-save').disabled, true);
  assert.match(control('filter-view-status').textContent, /存档无效.*锁定写入/);
  control('filter-view-save').click();
  assert.equal(storage.get(bobViewKey), corrupt);
});

test('share filter breakdown intersects active filters and multi-view packages require item-level review', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['filter-package-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'filter-package-source', group: '私有组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  const codeByTemplate = new Map();
  for (const template of ['full', 'risk']) {
    reader.control('report-template').value = template;
    reader.control('report-template').dispatch('change');
    reader.control('share-template-create').click();
    codeByTemplate.set(template, reader.control('share-template-code').value);
  }
  const registryKey = 'subhub.report-share-registry.v1.11ht1wn';
  storage.set(registryKey, JSON.stringify({ schema: 'subhub.report-share-registry.v1', entries: [
    { name: '私有甲', source: 'sent', code: codeByTemplate.get('risk'), saved_at_utc: '2026-12-01T00:00:00.000Z', inactive: false },
    { name: '私有乙', source: 'received', code: codeByTemplate.get('risk'), saved_at_utc: '2026-12-02T00:00:00.000Z', inactive: true },
    { name: '私有丙', source: 'sent', code: codeByTemplate.get('full'), saved_at_utc: '2026-12-03T00:00:00.000Z', inactive: true },
  ] }));
  const registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  control('refresh').click();
  control('template-filter').value = 'risk';
  control('template-filter').dispatch('change');
  control('source-filter').value = 'sent';
  control('source-filter').dispatch('change');
  control('state-filter').value = 'active';
  control('state-filter').dispatch('change');
  const breakdown = control('filter-breakdown-rows');
  assert.equal(breakdown.children.length, 16);
  assert.equal(breakdown.children.filter(row => row.textContent.endsWith('：1')).length, 1);
  assert.match(breakdown.textContent, /仅风险 · 本机生成 · 有效：1/);
  assert.match(breakdown.textContent, /完整报告 · 收到 · 已停用：0/);
  assert.doesNotMatch(breakdown.textContent, /私有甲|私有乙|alice|filter-package-source/);

  control('template-filter').value = 'all';
  control('template-filter').dispatch('change');
  control('source-filter').value = 'sent';
  control('source-filter').dispatch('change');
  control('search').value = 'sensitive-term';
  control('search').dispatch('input');
  const saveView = (name, source, template) => {
    control('source-filter').value = source;
    control('source-filter').dispatch('change');
    control('template-filter').value = template;
    control('template-filter').dispatch('change');
    control('filter-view-name').value = name;
    control('filter-view-name').dispatch('input');
    control('filter-view-save').click();
  };
  saveView('迁移甲', 'sent', 'risk');
  saveView('迁移乙', 'received', 'full');
  const bundleKey = `${registryKey}.filter-views.v1`;
  const bundleSelections = registry.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-export-pick"]');
  assert.equal(bundleSelections.length, 2);
  control('filter-bundle-select-all').click();
  control('filter-bundle-export').click();
  const bundleText = await view.files.at(-1).blob.text();
  const bundle = JSON.parse(bundleText);
  assert.equal(bundle.schema, 'subhub.report-share-filter-view-bundle.v1');
  assert.equal(bundle.version, 1);
  assert.deepEqual(bundle.entries.map(entry => entry.name), ['迁移甲', '迁移乙']);
  assert.ok(bundle.entries.every(entry => !Object.hasOwn(entry.filters, 'search')));
  assert.doesNotMatch(bundleText, /sensitive-term|私有甲|alice|subhub-report-template\.v1:/);

  const currentEntries = [
    { ...bundle.entries[0], filters: { ...bundle.entries[0].filters, source: 'received' } },
    { name: '本机保留', filters: { ...bundle.entries[0].filters, source: 'all' } },
  ];
  const stored = () => JSON.parse(storage.get(bundleKey));
  storage.set(bundleKey, JSON.stringify({ schema: 'subhub.report-share-registry-filter-views.v1', entries: currentEntries }));
  control('filter-view-refresh').click();
  const input = control('filter-bundle-input');
  input.value = bundleText;
  input.dispatch('input');
  control('filter-bundle-preview').click();
  const preview = registry.querySelectorAll('[role="region"]')
    .find(region => region.getAttribute('aria-label') === '筛选视图迁移包逐项导入预览');
  assert.ok(preview);
  assert.match(preview.textContent, /迁移甲 · 保留本机同名项/);
  assert.match(preview.textContent, /迁移乙 · 新增/);
  assert.equal(control('filter-bundle-apply').disabled, false);
  registry.dispatch('keydown', { key: 'Escape' });
  assert.equal(control('filter-bundle-apply').disabled, true);
  assert.match(control('filter-bundle-status').textContent, /已取消多视图迁移包预览/);
  assert.equal(view.document.activeElement, control('filter-bundle-preview'));
  control('filter-bundle-preview').click();
  const mode = control('filter-bundle-mode');
  mode.value = 'replace';
  mode.dispatch('change');
  assert.equal(control('filter-bundle-apply').disabled, true);
  control('filter-bundle-preview').click();
  let picks = preview.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-import-pick"]');
  assert.deepEqual(picks.map(item => item.value), ['迁移甲', '迁移乙']);
  picks[1].checked = false;
  picks[1].dispatch('change');
  picks = preview.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-import-pick"]');
  assert.equal(picks[0].checked, true);
  assert.equal(picks[1].checked, false);
  control('filter-bundle-apply').click();
  assert.deepEqual(stored().entries.map(entry => entry.name), ['迁移甲', '本机保留']);
  assert.equal(stored().entries[0].filters.source, 'sent');
  assert.match(control('filter-bundle-status').textContent, /已导入 1 个视图/);

  input.value = bundleText;
  input.dispatch('input');
  control('filter-bundle-preview').click();
  const external = JSON.stringify({ schema: 'subhub.report-share-registry-filter-views.v1', entries: [
    { ...bundle.entries[0], filters: { ...bundle.entries[0].filters, source: 'all' } },
  ] });
  storage.set(bundleKey, external);
  control('filter-bundle-apply').click();
  assert.equal(storage.get(bundleKey), external);
  assert.match(control('filter-view-status').textContent, /其他标签页更新筛选视图/);
  assert.match(control('filter-bundle-status').textContent, /旧预览取消/);

  const fullEntries = Array.from({ length: 8 }, (_, index) => ({
    name: `已有${index}`, filters: { ...bundle.entries[0].filters, source: 'all' },
  }));
  storage.set(bundleKey, JSON.stringify({ schema: 'subhub.report-share-registry-filter-views.v1', entries: fullEntries }));
  control('filter-view-refresh').click();
  const oneNew = JSON.stringify({ schema: 'subhub.report-share-filter-view-bundle.v1', version: 1,
    entries: [{ ...bundle.entries[1], name: '新增超限' }] });
  input.value = oneNew;
  input.dispatch('input');
  control('filter-bundle-preview').click();
  assert.equal(control('filter-bundle-apply').disabled, true);
  assert.match(control('filter-bundle-status').textContent, /超过 8 项/);
  assert.equal(JSON.parse(storage.get(bundleKey)).entries.length, 8);
});

test('history export filters template and status and supports summary granularity metadata', async () => {
  const userKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const observed = ['2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'];
  const evaluated = { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 0, health_percent: 100 };
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 1, health_percent: null };
  const entry = (name, template, current, at, group) => ({ name, saved_at_utc: at, template,
    file: { format: 'json', window: '全部', sample_index: 1, observed_at_utc: at },
    current: { window: '全部', sample_index: 1, observed_at_utc: at }, omitted_groups: 0,
    groups: [{ group, group_type: '自动', status: current.status, current }] });
  const historyKey = `subhub.group-health-comparison-history.v1.${userKey('alice')}`;
  const storage = new Map([[historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: [
    entry('日报', 'risk', evaluated, observed[0], '风险组'), entry('周报', 'summary', pending, observed[1], '待评估组'),
  ] })]]);
  const view = trendDownloads({ localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  const box = sourceRows(view, ['history-export-source']);
  view.api.update(box, [{ id: 'history-export-source', group: '当前组' }], { user: 'alice' });
  const history = view.body.querySelector('.source-card-comparison-history');
  const control = kind => history.querySelector(`[data-source-card-read="comparison-history-${kind}"]`);
  const template = control('export-template');
  template.value = 'risk';
  template.dispatch('change');
  control('export-json').click();
  let data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.filters.template, 'risk');
  assert.equal(data.matched_entries, 1);
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].group, '风险组');
  control('export-template').value = 'all';
  control('export-template').dispatch('change');
  control('export-status').value = 'all';
  control('export-status').dispatch('change');
  control('export-granularity').value = 'group';
  control('export-granularity').dispatch('change');
  control('export-minimum-health').value = '90';
  control('export-maximum-health').value = '100';
  control('export-minimum-health').dispatch('input');
  control('export-maximum-health').dispatch('input');
  control('export-json').click();
  data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.deepEqual(data.filters, { template: 'all', status: 'all', coverage: 'all', group: null,
    minimum_health_percent: 90, maximum_health_percent: 100 });
  assert.equal(data.matched_entries, 1);
  assert.deepEqual(data.rows.map(row => row.group), ['风险组']);
  control('export-csv').click();
  const boundedCsv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(boundedCsv, /^window_days,from_date_utc,to_date_utc,retained_entries,saved_at_utc,observed_at_utc,template,omitted_groups,/);
  assert.match(boundedCsv, /minimum_health_percent,maximum_health_percent,matched_entries/);
  assert.match(boundedCsv, /,90,100,1,/);
  control('export-minimum-health').value = '101';
  control('export-minimum-health').dispatch('input');
  assert.equal(control('export-json').disabled, true);
  assert.match(control('export-minimum-health').getAttribute('aria-invalid'), /true/);
  control('export-minimum-health').value = '';
  control('export-maximum-health').value = '';
  control('export-minimum-health').dispatch('input');
  control('export-maximum-health').dispatch('input');
  control('export-granularity').value = 'summary';
  control('export-granularity').dispatch('change');
  control('export-template').value = 'all';
  control('export-template').dispatch('change');
  control('export-status').value = '待评估';
  control('export-status').dispatch('change');
  control('export-json').click();
  data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.granularity, 'summary');
  assert.equal(data.filters.status, '待评估');
  assert.equal(data.filters.coverage, 'all');
  assert.deepEqual(data.rows[0], {
    saved_at_utc: observed[1], observed_at_utc: observed[1], template: 'summary', omitted_groups: 0,
    group_count: 1, evaluated_groups: 0, pending_groups: 1, missing_groups: 0, snapshot_coverage_state: 'pending',
    snapshot_group_coverage_percent: 0, snapshot_source_coverage_percent: 0, average_health_percent: null,
  });
});

test('history coverage filters, batch deletion and account-local trend presets stay private and conflict-safe', async () => {
  const userKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const dates = ['2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z',
    '2026-12-03T00:00:00.000Z', '2026-12-04T00:00:00.000Z'];
  const evaluated = { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 0, health_percent: 100 };
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null };
  const entry = (name, at, groups, omitted = 0) => ({ name, saved_at_utc: at, template: 'risk',
    file: { format: 'json', window: '全部', sample_index: 1, observed_at_utc: at },
    current: { window: '全部', sample_index: 1, observed_at_utc: at }, omitted_groups: omitted, groups });
  const group = (name, status, current) => ({ group: name, group_type: '自动', status, current });
  const historyKey = `subhub.group-health-comparison-history.v1.${userKey('alice')}`;
  const presetKey = `${historyKey}.trend-presets.v1`;
  const storage = new Map([[historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: [
    entry('完整私有名', dates[0], [group('完整组', '已评估', evaluated)]),
    entry('部分私有名', dates[1], [group('已评估组', '已评估', evaluated), group('缺测组', '缺测', null)]),
    entry('待评估私有名', dates[2], [group('待评估组', '待评估', pending)]),
    entry('未知私有名', dates[3], [group('未知组', '缺测', null)]),
  ] })]]);
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-source']);
  view.api.update(box, [{ id: 'private-source', group: '当前组' }], { user: 'alice' });
  const history = view.body.querySelector('.source-card-comparison-history');
  const control = kind => history.querySelector(`[data-source-card-read="comparison-history-${kind}"]`);
  assert.match(control('coverage').textContent, /完整评估 1 份 · 部分评估 1 份 · 仅待评估 1 份 · 无已评估组 1 份/);
  assert.match(control('coverage').textContent, /3\/5 组有观测 · 2 组已评估 · 1 组待评估 · 2 组缺测或未存档/);

  control('export-coverage').value = 'partial';
  control('export-coverage').dispatch('change');
  control('export-granularity').value = 'summary';
  control('export-granularity').dispatch('change');
  control('export-json').click();
  const filtered = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(filtered.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.deepEqual(filtered.filters, { template: 'all', status: 'all', coverage: 'partial', group: null,
    minimum_health_percent: null, maximum_health_percent: null });
  assert.deepEqual(filtered.coverage_definition, {
    group_assessment: '已评估留存组数 / 存档组总数（含省略组）',
    group_source_assessment: '已留存组中已评估来源之和 /（已留存组中已评估来源 + 待评估来源）之和；不跨组或跨快照去重；省略组无来源明细，不计入来源覆盖',
  });
  assert.match(filtered.daily_definition, /日期省略，不代表零活动/);
  assert.deepEqual(filtered.coverage_summary, {
    complete_entries: 0, partial_entries: 1, pending_entries: 0, unobserved_entries: 0,
    total_groups: 2, observed_groups: 1, evaluated_groups: 1, pending_groups: 0, missing_groups: 1,
    assessed_sources: 1, unknown_sources: 0, group_coverage_percent: 50, source_coverage_percent: 100, overflowed: false,
  });
  assert.equal(filtered.rows[0].snapshot_coverage_state, 'partial');
  assert.equal(filtered.rows[0].snapshot_group_coverage_percent, 50);
  assert.doesNotMatch(JSON.stringify(filtered), /完整私有名|部分私有名|未知私有名|alice|private-source/);
  control('export-csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv, /snapshot_coverage_state,snapshot_group_coverage_percent,snapshot_source_coverage_percent/);
  assert.match(csv, /coverage_definition_json,group_scope_definition,daily_definition,coverage_summary_json/);
  assert.match(csv, /"partial",50,100/);
  assert.doesNotMatch(csv, /完整私有名|部分私有名|未知私有名|private-source/);

  const trendControl = kind => view.body.querySelector(`[data-source-card-read="template-trend-${kind}"]`);
  const healthGroup = view.body.querySelector('[data-source-card-read="history-trend-group"]');
  healthGroup.value = '自动:已评估组';
  healthGroup.dispatch('change');
  const healthMetric = view.body.querySelector('[data-source-card-read="history-trend-metric"]');
  healthMetric.value = 'coverage';
  healthMetric.dispatch('change');
  view.body.querySelector('[data-source-card-read="history-trend-window"]').value = '30';
  view.body.querySelector('[data-source-card-read="history-trend-period-window"]').value = '30';
  trendControl('window').value = '30';
  trendControl('filter').value = 'risk';
  const presetName = trendControl('preset-name');
  presetName.value = '长期风险趋势';
  presetName.dispatch('input');
  trendControl('preset-save').click();
  let savedPresets = JSON.parse(storage.get(presetKey));
  assert.equal(savedPresets.schema, 'subhub.group-health-history-trend-presets.v1');
  assert.deepEqual(savedPresets.entries[0], {
    name: '长期风险趋势', group: '自动:已评估组', window: '30', period: '30', templateWindow: '30', template: 'risk', metric: 'coverage',
  });
  assert.doesNotMatch(storage.get(presetKey), /完整私有名|部分私有名|alice|private-source/);
  const competingPresets = { ...savedPresets, entries: [...savedPresets.entries,
    { name: '外部趋势', group: '自动:未知组', window: '7', period: '7', templateWindow: '7', template: 'all' }] };
  const competingSerialized = JSON.stringify(competingPresets);
  storage.set(presetKey, competingSerialized);
  presetName.value = '竞争写入';
  presetName.dispatch('input');
  trendControl('preset-save').click();
  assert.equal(storage.get(presetKey), competingSerialized);
  assert.match(trendControl('preset-status').textContent, /其他标签页更改/);
  savedPresets = JSON.parse(storage.get(presetKey));
  assert.equal(savedPresets.entries.length, 2);
  const trendWindow = view.body.querySelector('[data-source-card-read="history-trend-window"]');
  const periodWindow = view.body.querySelector('[data-source-card-read="history-trend-period-window"]');
  trendWindow.value = '7';
  trendWindow.dispatch('change');
  periodWindow.value = '7';
  periodWindow.dispatch('change');
  trendControl('window').value = '7';
  trendControl('window').dispatch('change');
  trendControl('filter').value = 'all';
  trendControl('filter').dispatch('change');
  const picker = trendControl('preset-picker');
  picker.value = '长期风险趋势';
  picker.dispatch('change');
  trendControl('preset-apply').click();
  assert.equal(trendControl('window').value, '30');
  assert.equal(trendControl('filter').value, 'risk');
  assert.equal(view.body.querySelector('[data-source-card-read="history-trend-metric"]').value, 'coverage');
  assert.equal(view.body.querySelector('[data-source-card-read="history-trend-window"]').value, '30');
  assert.equal(view.body.querySelector('[data-source-card-read="history-trend-period-window"]').value, '30');
  trendControl('preset-delete').click();
  assert.match(trendControl('preset-status').textContent, /再次确认删除/);
  trendControl('preset-delete').click();
  savedPresets = JSON.parse(storage.get(presetKey));
  assert.deepEqual(savedPresets.entries.map(item => item.name), ['外部趋势']);

  const management = kind => history.querySelector(`[data-source-card-read="comparison-history-manage-${kind}"]`);
  management('select-all').click();
  assert.equal(history.querySelectorAll('[data-source-card-read="comparison-history-manage-pick"]').filter(item => item.checked).length, 4);
  assert.match(management('status').textContent, /已选择当前筛选的 4 份历史/);
  management('delete').click();
  assert.match(management('status').textContent, /将删除 4 份/);
  history.dispatch('keydown', { key: 'Escape' });
  assert.equal(JSON.parse(storage.get(historyKey)).entries.length, 4);
  assert.equal(view.document.activeElement, management('delete'));
  management('delete').click();
  management('delete').click();
  assert.equal(JSON.parse(storage.get(historyKey)).entries.length, 0);
  assert.deepEqual(JSON.parse(storage.get(presetKey)).entries.map(item => item.name), ['外部趋势']);
});

test('health trend presets share portable conditions with conflict review and missing-group recovery', async () => {
  const userKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const makeHistory = (user, group) => {
    const observedAt = '2026-12-15T00:00:00.000Z';
    const meta = { window: '分享摘要快照', sample_index: 1, observed_at_utc: observedAt };
    const current = { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 0, health_percent: 100 };
    return [`subhub.group-health-comparison-history.v1.${userKey(user)}`, JSON.stringify({
      schema: 'subhub.group-health-comparison-history.v1', entries: [{ name: `私有历史-${user}`, saved_at_utc: observedAt,
        template: 'full', file: { format: 'json', ...meta }, current: meta, omitted_groups: 0,
        groups: [{ group, group_type: '自动', status: '已评估', current }] }],
    })];
  };
  const createStorage = initial => {
    const values = new Map(initial);
    return { values, localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } };
  };
  const sharedEntries = [
    { name: '周趋势', group: '自动:远端组', window: '7', period: '7', templateWindow: '7', template: 'risk', metric: 'coverage' },
    { name: '月趋势', group: '自动:待确认组', window: '30', period: '30', templateWindow: '30', template: 'summary', metric: 'health' },
  ];
  const [senderHistoryKey, senderHistory] = makeHistory('alice', '远端组');
  const senderPresetKey = `${senderHistoryKey}.trend-presets.v1`;
  const sender = createStorage([[senderHistoryKey, senderHistory], [senderPresetKey,
    JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: sharedEntries })]]);
  const senderView = trendDownloads({ localStorage: sender.localStorage });
  const senderBox = sourceRows(senderView, ['private-source-alice']);
  senderView.api.update(senderBox, [{ id: 'private-source-alice', group: '当前' }], { user: 'alice' });
  const shareAll = senderView.body.querySelector('[data-source-card-read="template-trend-share-all"]');
  shareAll.click();
  const code = senderView.body.querySelector('[data-source-card-read="template-trend-share-output"]').value;
  assert.match(code, /^subhub-health-trend-presets\.v1:/);
  const decoded = JSON.parse(decodeURIComponent(code.slice('subhub-health-trend-presets.v1:'.length)));
  assert.equal(decoded.schema, 'subhub.group-health-history-trend-share.v1');
  assert.deepEqual(decoded.entries, sharedEntries);
  assert.doesNotMatch(code, /私有历史|private-source-alice|alice/);

  const [receiverHistoryKey, receiverHistory] = makeHistory('bob', '本地组');
  const receiverPresetKey = `${receiverHistoryKey}.trend-presets.v1`;
  const localPreset = { name: '周趋势', group: '自动:本地组', window: '7', period: '30', templateWindow: '7', template: 'full', metric: 'health' };
  const receiver = createStorage([[receiverHistoryKey, receiverHistory], [receiverPresetKey,
    JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: [localPreset] })]]);
  const receiverView = trendDownloads({ localStorage: receiver.localStorage });
  const receiverBox = sourceRows(receiverView, ['private-source-bob']);
  receiverView.api.update(receiverBox, [{ id: 'private-source-bob', group: '当前' }], { user: 'bob' });
  const trendControl = kind => receiverView.body.querySelector(`[data-source-card-read="template-trend-share-${kind}"]`);
  const input = trendControl('input');
  input.value = code;
  input.dispatch('input');
  const mode = trendControl('mode');
  mode.value = 'keep';
  const preview = trendControl('preview');
  const apply = trendControl('apply');
  preview.click();
  assert.match(trendControl('preview-result').textContent,
    /周趋势 · 保留本机同名项 · 分享条件：分组 自动:远端组 · 指标 来源评估覆盖率.*本机条件：分组 自动:本地组 · 指标 健康率.*分组未在本机历史中/);
  assert.match(trendControl('status').textContent, /组键可能敏感/);
  assert.equal(apply.disabled, false);
  const chooseNone = trendControl('select-none');
  chooseNone.click();
  assert.equal(apply.disabled, true);
  assert.ok(receiverView.body.querySelectorAll('[data-source-card-read="template-trend-share-choice"]').every(choice => !choice.checked));
  const monthlyChoice = receiverView.body.querySelectorAll('[data-source-card-read="template-trend-share-choice"]')
    .find(choice => choice.value === '月趋势');
  monthlyChoice.checked = true;
  monthlyChoice.dispatch('change');
  assert.match(trendControl('preview-result').textContent, /选择导入 1\/2 份/);
  assert.equal(apply.disabled, false);
  assert.equal(receiverView.body.querySelector('[data-source-card-read="template-trend-share-select-all"]').disabled, false);
  trendControl('select-all').click();
  assert.equal(apply.disabled, false);

  const external = JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: [localPreset,
    { name: '别页趋势', group: '自动:本地组', window: '7', period: '7', templateWindow: '7', template: 'all' }] });
  receiver.values.set(receiverPresetKey, external);
  apply.click();
  assert.equal(receiver.values.get(receiverPresetKey), external);
  assert.match(receiverView.body.querySelector('[data-source-card-read="template-trend-preset-status"]').textContent, /其他标签页更改/);

  preview.click();
  chooseNone.click();
  const refreshedMonthlyChoice = receiverView.body.querySelectorAll('[data-source-card-read="template-trend-share-choice"]')
    .find(choice => choice.value === '月趋势');
  refreshedMonthlyChoice.checked = true;
  refreshedMonthlyChoice.dispatch('change');
  apply.click();
  let stored = JSON.parse(receiver.values.get(receiverPresetKey));
  assert.deepEqual(stored.entries.map(item => item.name), ['周趋势', '别页趋势', '月趋势']);
  assert.deepEqual(stored.entries[0], localPreset);
  const picker = receiverView.body.querySelector('[data-source-card-read="template-trend-preset-picker"]');
  picker.value = '月趋势';
  picker.dispatch('change');
  receiverView.body.querySelector('[data-source-card-read="template-trend-preset-apply"]').click();
  assert.match(receiverView.body.querySelector('[data-source-card-read="template-trend-preset-status"]').textContent,
    /原分组已不在留存历史中；已回退到可用分组/);
  assert.equal(receiverView.body.querySelector('[data-source-card-read="history-trend-group"]').value, '自动:本地组');
  assert.equal(receiverView.body.querySelector('[data-source-card-read="history-trend-metric"]').value, 'health');

  input.value = code;
  input.dispatch('input');
  mode.value = 'replace';
  mode.dispatch('change');
  preview.click();
  assert.match(trendControl('preview-result').textContent, /周趋势 · 替换本机同名项 · 分享条件：/);
  apply.click();
  stored = JSON.parse(receiver.values.get(receiverPresetKey));
  assert.deepEqual(stored.entries.find(item => item.name === '周趋势'), sharedEntries[0]);
  assert.equal(stored.entries.find(item => item.name === '别页趋势').template, 'all');
  assert.equal(stored.entries.find(item => item.name === '月趋势').metric, 'health');
  const beforeMalformed = receiver.values.get(receiverPresetKey);
  input.value = 'subhub-health-trend-presets.v1:%ZZ';
  input.dispatch('input');
  preview.click();
  assert.match(trendControl('status').textContent, /分享码版本或内容无效/);
  assert.equal(receiver.values.get(receiverPresetKey), beforeMalformed);
  assert.doesNotMatch(receiver.values.get(receiverHistoryKey), /待确认组|月趋势/);
});

test('filter preset usage records persist application count and drive recent sorting', async () => {
  const { control, localStorage, view } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const search = control('search');
  const name = control('filter-preset-name');
  const save = control('filter-preset-save');
  const picker = control('filter-preset');
  const preview = control('filter-preset-preview');
  const apply = control('filter-preset-apply');
  const add = (value, nameValue) => {
    search.value = value;
    search.dispatch('input');
    name.value = nameValue;
    name.dispatch('input');
    save.click();
  };
  add('日报', '日报常用');
  add('周报', '周报偶尔');
  const use = nameValue => {
    picker.value = nameValue;
    picker.dispatch('change');
    preview.click();
    apply.click();
  };
  search.value = '临时';
  search.dispatch('input');
  use('日报常用');
  search.value = '再次临时';
  search.dispatch('input');
  use('日报常用');
  search.value = '第三次';
  search.dispatch('input');
  use('周报偶尔');
  const usageKey = 'subhub.report-filter-presets.v1.11ht1wn.usage.v1';
  const usage = JSON.parse(localStorage.getItem(usageKey));
  assert.equal(usage.schema, 'subhub.report-filter-preset-usage.v1');
  assert.deepEqual(usage.entries.map(entry => [entry.name, entry.count]), [['日报常用', 2], ['周报偶尔', 1]]);
  const sort = control('filter-preset-sort');
  sort.value = 'uses';
  sort.dispatch('change');
  assert.deepEqual(picker.children.map(option => option.value), ['', '日报常用', '周报偶尔']);
  assert.match(view.body.querySelector('[data-source-card-read="share-template-filter-preset-usage-summary"]').textContent, /2\/2 套有应用时间/);
  assert.match(view.body.textContent, /累计应用 3 次/);
});

test('reminder threshold segments render consecutive UTC ranges and export safely', async () => {
  let clock = Date.parse('2026-12-14T12:00:00.000Z');
  class ClockDate extends Date { static now() { return clock; } }
  const { view, control } = await templateLibraryFixture([
    { name: '日报', template: 'risk', favorite: true }, { name: '周报', template: 'summary', favorite: true },
  ], false, webcrypto, ClockDate);
  const moveAndUndo = () => {
    moveAllFavorites(control, '归档');
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
  };
  moveAndUndo();
  clock += 86400000;
  moveAndUndo();
  const trend = kind => control(`bulk-history-trend-${kind}`);
  trend('threshold').value = '1';
  trend('threshold').dispatch('change');
  const rows = trend('reminder-segments');
  assert.match(rows.textContent, /撤销批次.*连续段 2026-12-14 至 2026-12-15 UTC.*2 天/);
  trend('reminder-segments-json').click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.undo-reminder-threshold-segments.v1');
  assert.equal(data.version, 2);
  assert.equal(data.period, 'window');
  assert.equal(data.streak, 1);
  assert.equal(data.window_days, 7);
  assert.equal(data.anchor_date_utc, '2026-12-15');
  assert.deepEqual(data.thresholds, { batches: '1', restored: '0', skipped: '0' });
  assert.deepEqual(data.rows, [{ metric: 'batches', threshold: 1, required_streak: 1, qualifies: true, segment_index: 1,
    start_date_utc: '2026-12-14', end_date_utc: '2026-12-15', days: 2, peak: 1 }]);
  assert.doesNotMatch(JSON.stringify(data), /日报|周报|归档|account|template/i);

  trend('streak').value = '3';
  trend('streak').dispatch('change');
  assert.match(rows.textContent, /短于 3 日提醒条件/);
  assert.match(trend('reminder-segments-status').textContent, /其中 0 段满足提醒连续条件/);
  trend('reminder-segments-json').click();
  const shortSegment = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(shortSegment.streak, 3);
  assert.equal(shortSegment.rows[0].qualifies, false);
});

test('share registry multiword matching and removable filters retain hidden selections and reject invalid modes', async () => {
  const storage = new Map();
  const view = trendDownloads({ localStorage: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
  } });
  const box = sourceRows(view, ['registry-private-source']);
  view.api.update(box, [{ id: 'registry-private-source', group: '运营' }], { user: 'alice' });
  const reader = trendReader(view);
  view.button('json').click();
  await reader.read(view.files[0].blob);
  reader.control('share-template-create').click();
  const code = reader.control('share-template-code').value;
  const key = 'subhub.report-share-registry.v1.11ht1wn';
  const entries = [
    { name: '日常 风险', source: 'sent', inactive: false },
    { name: '日常 完整', source: 'received', inactive: false },
    { name: '月末 风险', source: 'received', inactive: true },
  ].map(entry => ({ ...entry, code, saved_at_utc: '2026-12-15T00:00:00.000Z' }));
  const saved = JSON.stringify({ schema: 'subhub.report-share-registry.v1', entries });
  storage.set(key, saved);
  reader.control('share-registry-refresh').click();
  const registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  control('select-all').click();
  control('search').value = '风险 日常';
  control('search').dispatch('input');
  assert.deepEqual(control('choices').querySelectorAll('input').map(input => input.value), ['日常 风险']);
  assert.match(control('selection-status').textContent, /已选 3 项/);
  assert.match(control('filter-summary').textContent, /命中 1\/3.*本机生成 1.*收到 0.*有效 1.*停用 0/);
  control('search-mode').value = 'any';
  control('search-mode').dispatch('change');
  assert.equal(control('choices').querySelectorAll('input').length, 3);
  assert.match(control('filter-summary').textContent, /任一匹配/);
  control('state-filter').value = 'inactive';
  control('state-filter').dispatch('change');
  assert.equal(control('choices').querySelector('input').value, '月末 风险');
  const chips = control('filter-chips').querySelectorAll('button');
  assert.equal(chips.length, 4);
  chips[0].click();
  assert.equal(control('search').value, '日常');
  assert.equal(view.document.activeElement, control('search'));
  assert.equal(control('choices').querySelectorAll('input').length, 0);
  control('clear-filters').click();
  assert.equal(control('search-mode').value, 'all');
  assert.equal(control('choices').querySelectorAll('input').filter(input => input.checked).length, 3);
  assert.equal(control('clear-filters').disabled, true);
  control('clear-selection').click();
  const selectionFilter = control('selection-filter');
  selectionFilter.value = 'unselected';
  selectionFilter.dispatch('change');
  assert.equal(control('choices').querySelectorAll('input').length, 3);
  const firstPick = control('choices').querySelector('input');
  firstPick.checked = true;
  firstPick.dispatch('change');
  assert.equal(control('choices').querySelectorAll('input').length, 2);
  assert.match(control('filter-summary').textContent, /仅看未选.*全部分组 · 全部收录日期（总选择 1）/);
  selectionFilter.value = 'selected';
  selectionFilter.dispatch('change');
  assert.deepEqual(control('choices').querySelectorAll('input').map(input => input.value), ['日常 风险']);
  assert.equal(control('filter-summary').textContent.match(/筛选命中 1\/3/)?.[0], '筛选命中 1/3');
  control('distribution-json').click();
  const selectedDistribution = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(selectedDistribution.filtered_entries, 1);
  assert.equal(selectedDistribution.selected_scope, 'selected');
  assert.equal(selectedDistribution.filters_applied, true);
  control('clear-filters').click();
  assert.equal(selectionFilter.value, 'all');
  control('clear-selection').click();
  control('select-all').click();
  assert.equal(storage.get(key), saved);
  control('distribution-json').click();
  const distribution = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(distribution.schema, 'subhub.report-share-registry-distribution.v4');
  assert.equal(distribution.version, 4);
  assert.equal(distribution.selected_scope, 'all');
  assert.equal(distribution.scope, 'current_visible_local_entries');
  assert.equal(distribution.filtered_entries, 3);
  assert.deepEqual(distribution.rows, [
    { template: 'full', source: 'sent', state: 'active', count: 1 },
    { template: 'full', source: 'received', state: 'active', count: 1 },
    { template: 'full', source: 'received', state: 'inactive', count: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(distribution), /alice|日常 风险|private-share-source|subhub-report-template\.v1:/);
  control('clear-selection').click();
  const inactiveBucket = registry.querySelectorAll('[data-source-card-read="share-registry-distribution-select"]')
    .find(button => button.getAttribute('aria-label').includes('停用：'));
  inactiveBucket.click();
  assert.equal(control('selection-status').textContent.match(/已选 1 项/)?.[0], '已选 1 项');
  assert.equal(control('choices').querySelectorAll('input').filter(input => input.checked).length, 1);
  control('state-filter').value = 'inactive';
  control('state-filter').dispatch('change');
  control('distribution-csv').click();
  const distributionCsv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(distributionCsv, /^schema,version,scope,filtered_entries,retained_entries,filters_applied,selected_scope,counts_only,daily_summary_json,row_type,template,source,state,count,date_utc,/);
  assert.match(distributionCsv, /"full","received","inactive",1/);
  assert.doesNotMatch(distributionCsv, /日常 风险|private-share-source|alice/);
  control('source-filter').value = 'forged';
  control('source-filter').dispatch('change');
  assert.equal(control('bulk-delete').disabled, true);
  assert.equal(control('bulk-deactivate').disabled, true);
  assert.match(control('filter-summary').textContent, /筛选无效/);
  control('clear-filters').click();
  const stale = control('clear-filters');
  view.api.update(box, [{ id: 'registry-private-source', group: '运营' }], { user: 'bob' });
  stale.click();
  assert.equal(storage.get(key), saved);
  assert.doesNotMatch(view.body.textContent, /日常 风险|月末 风险/);
});

function savedHealthEntry(name, at, groups, omitted = 0) {
  const meta = { window: '全部', sample_index: 1, observed_at_utc: at };
  return { name, saved_at_utc: at, template: 'full', file: { format: 'json', ...meta },
    current: { ...meta }, omitted_groups: omitted, groups };
}

test('history comparison explains template and missing-group scope without treating unknown groups as zero', () => {
  const evaluated = (group, percent) => ({ group, group_type: '自动', status: '已评估',
    current: { status: '已评估', healthy_sources: percent, assessed_sources: 100,
      unknown_sources: 0, health_percent: percent } });
  const baseline = savedHealthEntry('全量基准', '2026-12-10T00:00:00.000Z', [
    evaluated('共同组', 70), evaluated('仅基准组', 40),
  ], 1);
  baseline.template = 'full';
  const target = savedHealthEntry('风险目标', '2026-12-11T00:00:00.000Z', [
    evaluated('共同组', 90), evaluated('仅目标组', 50),
  ]);
  target.template = 'risk';
  const { control, view } = healthManagementFixture([baseline, target]);
  control('comparison-history-baseline').value = '全量基准';
  control('comparison-history-target').value = '风险目标';
  control('comparison-history-compare').click();

  const output = control('comparison-history-result');
  const scope = output.querySelector('[data-source-card-read="comparison-history-scope"]');
  assert.match(scope.textContent, /范围提示.*完整报告.*另省略 1 组.*仅风险.*共同已存档组 1.*基准独有 1.*目标独有 1/);
  const common = output.querySelectorAll('li').find(item => item.textContent.includes('共同组'));
  assert.match(common.textContent, /\+20 个百分点/);
  assert.match(common.textContent, /两模板范围不同/);
  const baselineOnly = output.querySelectorAll('li').find(item => item.textContent.includes('仅基准组'));
  assert.match(baselineOnly.textContent, /目标侧没有该组.*不按零值计算/);
  assert.match(baselineOnly.textContent, /原因不可区分/);
  assert.match(output.textContent, /未保存组名无法对齐/);
  assert.match(control('comparison-history-status').textContent, /不能据此推断未存档组/);
  assert.doesNotMatch(view.body.textContent, /<script>/);
});

function healthManagementFixture(entries, presets = [], options = {}) {
  const historyKey = 'subhub.group-health-comparison-history.v1.11ht1wn';
  const presetKey = `${historyKey}.trend-presets.v1`;
  const storage = new Map([
    [historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries })],
    [presetKey, JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: presets })],
    ...(options.extraStorage || []),
  ]);
  const writes = [];
  const view = trendDownloads({ ...options, localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem(key, value) { writes.push(key); storage.set(key, value); },
  } });
  const box = sourceRows(view, ['management-private-source']);
  const switchUser = user => view.api.update(box, [{ id: 'management-private-source', group: '当前' }], { user });
  switchUser('alice');
  const control = kind => view.body.querySelector(`[data-source-card-read="${kind}"]`);
  return { view, storage, writes, control, historyKey, presetKey, switchUser };
}

const evaluatedHealthGroup = { group: '运营', group_type: '自动', status: '已评估',
  current: { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 1, health_percent: 100 } };

test('empty history previews stay outside Tab order and selected snapshots rejoin only with content', () => {
  const empty = healthManagementFixture([]);
  for (const kind of ['comparison-history-review-favorite-import-preview-result', 'snapshot-selected',
    'snapshot-preview-result', 'comparison-history-archive-preview-result', 'history-trend-anomaly-template-preview-result',
    'template-trend-rows']) {
    const container = empty.control(kind);
    assert.equal(container.textContent, '', kind);
    assert.equal(container.tabIndex, -1, kind);
  }
  const entry = savedHealthEntry('样本', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]);
  const populated = healthManagementFixture([entry]);
  const picker = populated.control('comparison-history-list');
  const snapshot = populated.control('snapshot-selected');
  assert.equal(populated.control('template-trend-rows').tabIndex, 0);
  picker.value = entry.name;
  picker.dispatch('change');
  assert.equal(snapshot.tabIndex, 0);
  picker.value = '';
  picker.dispatch('change');
  assert.equal(snapshot.textContent, '');
  assert.equal(snapshot.tabIndex, -1);
});

test('health trend group selector recalculates across empty, single, many, clear and restore states', async () => {
  const first = savedHealthEntry('状态一', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]);
  const second = savedHealthEntry('状态二', '2026-12-11T00:00:00.000Z', [
    { ...evaluatedHealthGroup, group: '研发' },
  ]);
  const { view, storage, control, historyKey } = healthManagementFixture([]);
  const group = control('history-trend-group');
  const metric = control('history-trend-metric');
  const minimum = control('history-trend-minimum-percent');
  const exportJson = control('history-trend-export-json');
  const reload = entries => {
    storage.set(historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries }));
    control('comparison-history-archive-input').value = '{}';
    control('comparison-history-archive-input').dispatch('input');
    control('comparison-history-archive-preview').click();
  };
  const filters = ['window', 'sample-limit', 'period-window', 'metric', 'state-filter', 'minimum-percent', 'maximum-percent',
    'from', 'to', 'template'];
  assert.equal(group.disabled, true);
  assert.equal(group.children.length, 0);
  assert.equal(exportJson.disabled, true);
  for (const kind of filters) assert.equal(control(`history-trend-${kind}`).disabled, true, kind);

  reload([first]);
  assert.equal(group.disabled, true);
  assert.equal(group.children.length, 1);
  assert.equal(group.value, '自动:运营');
  for (const kind of filters) assert.equal(control(`history-trend-${kind}`).disabled, false, kind);
  metric.value = 'coverage';
  metric.dispatch('change');
  minimum.value = '51';
  minimum.dispatch('input');
  assert.equal(control('history-trend-rows').children.length, 0);
  assert.equal(exportJson.disabled, true);
  minimum.value = '50';
  minimum.dispatch('input');
  assert.equal(exportJson.disabled, false);
  exportJson.click();
  const singleReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(singleReport.rows.length, 1);
  assert.equal(singleReport.metric, 'coverage');
  assert.deepEqual(singleReport.group, { name: '运营', type: '自动' });
  assert.equal(singleReport.filters.minimum_percent, 50);

  reload([first, second]);
  assert.equal(group.disabled, false);
  assert.equal(group.children.length, 2);
  group.value = '自动:研发';
  group.dispatch('change');
  exportJson.click();
  const selectedReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(selectedReport.group, { name: '研发', type: '自动' });
  assert.equal(selectedReport.rows.length, 1);
  control('comparison-history-list').value = second.name;
  control('comparison-history-list').dispatch('change');
  control('comparison-history-delete').click();
  control('comparison-history-delete').click();
  assert.equal(group.disabled, true);
  assert.equal(group.children.length, 1);
  assert.equal(group.value, '自动:运营');
  assert.equal(exportJson.disabled, false);
  control('comparison-history-clear').click();
  control('comparison-history-clear').click();
  assert.equal(group.disabled, true);
  assert.equal(group.children.length, 0);
  assert.equal(exportJson.disabled, true);
  for (const kind of filters) assert.equal(control(`history-trend-${kind}`).disabled, true, kind);
  const undo = control('comparison-history-manage-undo');
  undo.click();
  undo.click();
  assert.equal(group.disabled, true);
  assert.equal(group.children.length, 1);
  assert.equal(exportJson.disabled, false);
  for (const kind of filters) assert.equal(control(`history-trend-${kind}`).disabled, false, kind);
});

test('history review export packages selected snapshots, scope, group differences and unavailable reasons', async () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null };
  const baseline = savedHealthEntry('私有基准', '2026-12-10T00:00:00.000Z', [
    { group: '共同组', group_type: '自动', status: '已评估', current: evaluated(70) },
    { group: '仅基准组', group_type: '自定义', status: '已评估', current: evaluated(20) },
    { group: '待评估组', group_type: '自动', status: '待评估', current: pending },
  ], 1);
  const target = savedHealthEntry('私有目标', '2026-12-11T00:00:00.000Z', [
    { group: '共同组', group_type: '自动', status: '已评估', current: evaluated(85) },
    { group: '仅目标组', group_type: '自定义', status: '已评估', current: evaluated(55) },
    { group: '待评估组', group_type: '自动', status: '已评估', current: evaluated(80) },
  ]);
  const fixture = healthManagementFixture([baseline, target]);
  const control = fixture.control;
  control('comparison-history-baseline').value = '私有基准';
  control('comparison-history-target').value = '私有目标';
  const jsonButton = control('comparison-history-review-json');
  const csvButton = control('comparison-history-review-csv');
  assert.equal(jsonButton.disabled, false);
  jsonButton.click();
  const report = JSON.parse(await fixture.view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-history-review.v2');
  assert.equal(report.version, 2);
  assert.deepEqual([report.baseline.name, report.target.name], ['私有基准', '私有目标']);
  assert.deepEqual([report.scope.shared_stored_group_count, report.scope.baseline_only_stored_group_count,
    report.scope.target_only_stored_group_count, report.scope.omitted_groups_are_unaligned], [2, 1, 1, true]);
  const common = report.rows.find(row => row.group === '共同组');
  assert.equal(common.changes.health_percentage_points.delta, 15);
  const baselineOnly = report.rows.find(row => row.group === '仅基准组');
  assert.equal(baselineOnly.changes.health_percentage_points.delta, null);
  assert.match(baselineOnly.changes.health_percentage_points.unavailable_reason, /不按零值计算/);
  const pendingRow = report.rows.find(row => row.group === '待评估组');
  assert.equal(pendingRow.changes.health_percentage_points.delta, null);
  assert.match(pendingRow.changes.health_percentage_points.unavailable_reason, /待评估或缺测/);
  assert.match(report.definitions.difference, /不补零/);
  assert.doesNotMatch(JSON.stringify(report), /management-private-source|alice|private\.example/);
  assert.match(JSON.stringify(report), /私有基准|共同组/);

  csvButton.click();
  const csv = (await fixture.view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^baseline_name,target_name,baseline_template,target_template,/);
  assert.match(csv, /共同组/);
  assert.match(csv, /不按零值计算/);

  const changed = { ...target, template: 'risk' };
  fixture.storage.set(fixture.historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: [baseline, changed] }));
  const downloadsBeforeStaleExport = fixture.view.files.length;
  jsonButton.click();
  assert.equal(fixture.view.files.length, downloadsBeforeStaleExport);
  assert.match(control('comparison-history-review-status').textContent, /历史已变化|过期复盘包/);
  control('comparison-history-review-json').click();
  const differentTemplate = JSON.parse(await fixture.view.files.at(-1).blob.text());
  assert.equal(differentTemplate.scope.same_template, false);
  assert.equal(differentTemplate.rows.find(row => row.group === '共同组').changes.health_percentage_points.delta, null);
  assert.match(differentTemplate.rows.find(row => row.group === '共同组').changes.health_percentage_points.unavailable_reason, /模板不同/);
});

test('history review filters share one scoped result across preview, JSON and CSV', async () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0,
    unknown_sources: 2, health_percent: null };
  const baseline = savedHealthEntry('筛选基准', '2026-12-10T00:00:00.000Z', [
    { group: '自动共同', group_type: '自动', status: '已评估', current: evaluated(50) },
    { group: '基准独有', group_type: '自定义', status: '已评估', current: evaluated(20) },
    { group: '等待组', group_type: '自动', status: '待评估', current: pending },
    { group: '搜索目标组', group_type: '自定义', status: '已评估', current: evaluated(35) },
    { group: '归属待处理', group_type: '自动', status: '未匹配', current: null },
  ]);
  const target = savedHealthEntry('筛选目标', '2026-12-11T00:00:00.000Z', [
    { group: '自动共同', group_type: '自动', status: '已评估', current: evaluated(70) },
    { group: '目标独有', group_type: '自定义', status: '已评估', current: evaluated(55) },
    { group: '等待组', group_type: '自动', status: '待评估', current: pending },
    { group: '搜索目标组', group_type: '自定义', status: '已评估', current: evaluated(45) },
    { group: '归属待处理', group_type: '自动', status: '未匹配', current: null },
  ]);
  const fixture = healthManagementFixture([baseline, target]);
  const control = fixture.control;
  control('comparison-history-baseline').value = '筛选基准';
  control('comparison-history-baseline').dispatch('change');
  control('comparison-history-target').value = '筛选目标';
  control('comparison-history-target').dispatch('change');
  const output = control('comparison-history-result');
  control('comparison-history-compare').click();
  assert.equal(output.children.length, 7, 'scope row plus six aligned groups');

  const groupType = control('comparison-history-review-group-type');
  const availability = control('comparison-history-review-availability');
  const state = control('comparison-history-review-state');
  state.value = 'pending';
  state.dispatch('change');
  assert.match(output.textContent, /等待组/);
  assert.match(output.textContent, /归属待处理/);
  assert.match(control('comparison-history-review-state').children.find(option => option.value === 'pending').textContent,
    /至少一侧非已评估/);
  state.value = 'all';
  state.dispatch('change');
  groupType.value = '自定义';
  groupType.dispatch('change');
  availability.value = 'unavailable';
  availability.dispatch('change');
  state.value = 'missing';
  state.dispatch('change');
  assert.equal(output.children.length, 3, 'scope row plus both one-sided groups');
  assert.match(control('comparison-history-review-filter-status').textContent, /2\/6 组/);
  assert.match(output.textContent, /基准独有/);
  assert.match(output.textContent, /目标独有/);
  assert.doesNotMatch(output.textContent, /自动共同|等待组|搜索目标组/);

  const search = control('comparison-history-review-search');
  search.value = '目标独有';
  search.dispatch('input');
  assert.equal(output.children.length, 2);
  control('comparison-history-review-json').click();
  const report = JSON.parse(await fixture.view.files.at(-1).blob.text());
  assert.equal(report.scope.unfiltered_aligned_stored_group_count, 6);
  assert.equal(report.scope.filtered_group_count, 1);
  assert.deepEqual(report.filters, { query: '目标独有', group_type: '自定义', availability: 'unavailable', state: 'missing' });
  assert.deepEqual(report.rows.map(row => row.group), ['目标独有']);
  assert.match(report.rows[0].changes.health_percentage_points.unavailable_reason, /不按零值计算/);

  control('comparison-history-review-csv').click();
  const csv = (await fixture.view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /filtered_group_count,unfiltered_aligned_stored_group_count,filter_group_type,filter_availability,filter_state,filter_group_query/);
  assert.match(csv, /目标独有/);
  assert.doesNotMatch(csv, /基准独有|自动共同|等待组|搜索目标组/);

  control('comparison-history-review-reset').click();
  assert.equal(search.value, '');
  assert.equal(groupType.value, 'all');
  assert.equal(availability.value, 'all');
  assert.equal(state.value, 'all');
  assert.equal(output.children.length, 7);
  assert.equal(fixture.writes.length, 0, 'review filters do not mutate local history');
});

test('history review favorites preserve account-local pair and filters with conflict-safe writes', () => {
  const measured = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const baseline = savedHealthEntry('收藏基准', '2026-12-10T00:00:00.000Z', [
    { group: '共同组', group_type: '自动', status: '已评估', current: measured(40) },
    { group: '自定义组', group_type: '自定义', status: '已评估', current: measured(25) },
  ]);
  const target = savedHealthEntry('收藏目标', '2026-12-11T00:00:00.000Z', [
    { group: '共同组', group_type: '自动', status: '已评估', current: measured(70) },
    { group: '自定义组', group_type: '自定义', status: '已评估', current: measured(50) },
  ]);
  const fixture = healthManagementFixture([baseline, target]);
  const control = fixture.control;
  const favoriteKey = `${fixture.historyKey}.review-favorites.v1`;
  const baselineSelect = control('comparison-history-baseline');
  const targetSelect = control('comparison-history-target');
  const search = control('comparison-history-review-search');
  const groupType = control('comparison-history-review-group-type');
  const availability = control('comparison-history-review-availability');
  const state = control('comparison-history-review-state');
  const name = control('comparison-history-review-favorite-name');
  const list = control('comparison-history-review-favorite-list');
  const save = control('comparison-history-review-favorite-save');
  const apply = control('comparison-history-review-favorite-apply');
  const remove = control('comparison-history-review-favorite-delete');
  baselineSelect.value = '收藏基准';
  baselineSelect.dispatch('change');
  targetSelect.value = '收藏目标';
  targetSelect.dispatch('change');
  search.value = '共同';
  search.dispatch('input');
  groupType.value = '自动';
  groupType.dispatch('change');
  availability.value = 'available';
  availability.dispatch('change');
  state.value = 'evaluated';
  state.dispatch('change');
  name.value = '工作复盘';
  name.dispatch('input');
  assert.equal(save.disabled, false);
  const historyBefore = fixture.storage.get(fixture.historyKey);
  save.click();
  const saved = JSON.parse(fixture.storage.get(favoriteKey));
  assert.equal(saved.schema, 'subhub.group-health-history-review-favorites.v1');
  assert.deepEqual(saved.entries, [{ name: '工作复盘', baseline: '收藏基准', target: '收藏目标', filters: {
    query: '共同', group_type: '自动', availability: 'available', state: 'evaluated',
  } }]);
  assert.doesNotMatch(fixture.storage.get(favoriteKey), /共同组|40|70|alice|management-private-source/);
  assert.equal(fixture.storage.get(fixture.historyKey), historyBefore);
  assert.deepEqual(fixture.writes, [favoriteKey]);
  assert.equal(name.value, '');

  search.value = '';
  search.dispatch('input');
  groupType.value = 'all';
  groupType.dispatch('change');
  availability.value = 'all';
  availability.dispatch('change');
  state.value = 'all';
  state.dispatch('change');
  list.value = '工作复盘';
  list.dispatch('change');
  assert.equal(apply.disabled, false);
  apply.click();
  assert.deepEqual([baselineSelect.value, targetSelect.value, search.value, groupType.value,
    availability.value, state.value], ['收藏基准', '收藏目标', '共同', '自动', 'available', 'evaluated']);
  assert.match(control('comparison-history-result').textContent, /共同组/);

  fixture.switchUser('bob');
  assert.equal(control('comparison-history-review-favorite-list').children.length, 1,
    'Bob does not see Alice’s private favorites');
  assert.equal(fixture.storage.has(`${fixture.historyKey}.review-favorites.v1`), true);
  fixture.switchUser('alice');
  assert.equal(control('comparison-history-review-favorite-list').children.some(option => option.value === '工作复盘'), true);

  const aliceName = control('comparison-history-review-favorite-name');
  const aliceSave = control('comparison-history-review-favorite-save');
  const aliceList = control('comparison-history-review-favorite-list');
  const aliceRemove = control('comparison-history-review-favorite-delete');
  const external = JSON.stringify({ schema: 'subhub.group-health-history-review-favorites.v1', entries: [
    { name: '外部复盘', baseline: '收藏基准', target: '收藏目标', filters: {
      query: '', group_type: 'all', availability: 'all', state: 'all',
    } },
  ] });
  fixture.storage.set(favoriteKey, external);
  aliceName.value = '本地过期草稿';
  aliceName.dispatch('input');
  aliceSave.click();
  assert.equal(fixture.storage.get(favoriteKey), external, 'a stale local snapshot never overwrites another tab');
  assert.equal(fixture.writes.length, 1);
  assert.match(control('comparison-history-review-favorite-status').textContent, /其他标签页更改/);

  aliceList.value = '外部复盘';
  aliceList.dispatch('change');
  aliceRemove.click();
  assert.match(aliceRemove.textContent, /确认删除/);
  aliceRemove.click();
  assert.deepEqual(JSON.parse(fixture.storage.get(favoriteKey)).entries, []);
  assert.equal(fixture.writes.length, 2);
  assert.equal(fixture.storage.get(fixture.historyKey), historyBefore, 'favorite edits never mutate saved history');
});

test('review favorite share packages require privacy review and merge only after a reference-safe preview', () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const baseline = savedHealthEntry('可分享基准', '2026-12-10T00:00:00.000Z', [
    { group: '共同组', group_type: '自动', status: '已评估', current: evaluated(50) },
  ]);
  const target = savedHealthEntry('可分享目标', '2026-12-11T00:00:00.000Z', [
    { group: '共同组', group_type: '自动', status: '已评估', current: evaluated(70) },
  ]);
  const sender = healthManagementFixture([baseline, target]);
  const senderControl = sender.control;
  const favoriteTransfer = sender.view.body.querySelector('.source-card-history-review-transfer');
  assert.match(favoriteTransfer.textContent, /任何拿到分享 JSON 的人都能读取收藏名称/);
  assert.match(favoriteTransfer.textContent, /分享包不是访问授权/);
  assert.match(favoriteTransfer.textContent, /不会登录、跨设备同步或自动授予权限/);
  senderControl('comparison-history-baseline').value = baseline.name;
  senderControl('comparison-history-target').value = target.name;
  senderControl('comparison-history-compare').click();
  const search = senderControl('comparison-history-review-search');
  search.value = '共同组';
  search.dispatch('input');
  const name = senderControl('comparison-history-review-favorite-name');
  name.value = '团队复盘';
  name.dispatch('input');
  senderControl('comparison-history-review-favorite-save').click();
  const acknowledge = senderControl('comparison-history-review-favorite-share-review');
  const share = senderControl('comparison-history-review-favorite-share');
  assert.equal(share.disabled, true);
  acknowledge.checked = true;
  acknowledge.dispatch('change');
  share.click();
  const code = senderControl('comparison-history-review-favorite-share-code').value;
  const packageData = JSON.parse(code);
  assert.equal(packageData.schema, 'subhub.group-health-history-review-favorites-share.v1');
  assert.equal(packageData.entries[0].filters.query, '共同组');
  assert.doesNotMatch(code, /management-private-source|private\.example|healthy_sources|health_percent|alice/);

  const nextFavoriteName = senderControl('comparison-history-review-favorite-name');
  nextFavoriteName.value = '后续收藏';
  nextFavoriteName.dispatch('input');
  senderControl('comparison-history-review-favorite-save').click();
  assert.equal(acknowledge.checked, false, 'changing favorites invalidates the previous privacy acknowledgement');
  assert.equal(senderControl('comparison-history-review-favorite-share-code').value, '', 'old share text is cleared after a favorite mutation');
  assert.equal(share.disabled, true);

  const receiver = healthManagementFixture([baseline, target]);
  const receive = receiver.control;
  receive('comparison-history-baseline').value = baseline.name;
  receive('comparison-history-target').value = target.name;
  receive('comparison-history-compare').click();
  receive('comparison-history-review-search').value = '本机条件';
  receive('comparison-history-review-search').dispatch('input');
  receive('comparison-history-review-favorite-name').value = '团队复盘';
  receive('comparison-history-review-favorite-name').dispatch('input');
  receive('comparison-history-review-favorite-save').click();
  const imported = receive('comparison-history-review-favorite-import');
  imported.value = code;
  imported.dispatch('input');
  const preview = receive('comparison-history-review-favorite-import-preview');
  const previewResult = receive('comparison-history-review-favorite-import-preview-result');
  const apply = receive('comparison-history-review-favorite-import-apply');
  assert.equal(previewResult.tabIndex, -1);
  preview.click();
  assert.match(receive('comparison-history-review-favorite-import-preview-result').textContent, /新增 0 · 替换 0 · 保留本机 1/);
  assert.equal(apply.disabled, true, 'keeping an identical local name does not cause a write');
  assert.equal(previewResult.tabIndex, 0);
  const conflict = receive('comparison-history-review-favorite-import-conflict');
  conflict.value = 'replace';
  conflict.dispatch('change');
  assert.equal(previewResult.tabIndex, -1);
  preview.click();
  assert.match(receive('comparison-history-review-favorite-import-preview-result').textContent, /新增 0 · 替换 1 · 保留本机 0/);
  assert.equal(apply.disabled, false);
  apply.click();
  assert.equal(previewResult.tabIndex, -1);
  const favoritesKey = `${receiver.historyKey}.review-favorites.v1`;
  const stored = JSON.parse(receiver.storage.get(favoritesKey));
  assert.equal(stored.entries[0].filters.query, '共同组');
  assert.match(receive('comparison-history-review-transfer-status').textContent, /需载入对应历史后手动应用/);
  assert.equal(receiver.writes.filter(key => key === receiver.historyKey).length, 0,
    'imported favorites never write or replace health history');

  const missingHistory = healthManagementFixture([baseline]);
  const missingControl = missingHistory.control;
  missingControl('comparison-history-review-favorite-import').value = code;
  missingControl('comparison-history-review-favorite-import').dispatch('input');
  missingControl('comparison-history-review-favorite-import-preview').click();
  assert.match(missingControl('comparison-history-review-transfer-status').textContent, /先导入对应历史归档/);
  assert.equal(missingControl('comparison-history-review-favorite-import-apply').disabled, true);
  assert.equal(missingHistory.writes.length, 0);
});

test('full history archive export requires review and contains only validated local history data', async () => {
  const group = { group: '敏感组名', group_type: '自动', status: '已评估',
    current: { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 0, health_percent: 100 } };
  const entry = savedHealthEntry('敏感历史名', '2026-12-10T00:00:00.000Z', [group]);
  const fixture = healthManagementFixture([entry]);
  const control = fixture.control;
  const acknowledge = control('comparison-history-archive-export-review');
  const exportButton = control('comparison-history-archive-export');
  assert.equal(exportButton.disabled, true);
  acknowledge.checked = true;
  acknowledge.dispatch('change');
  exportButton.click();
  assert.match(control('comparison-history-archive-status').textContent, /已发起完整历史归档下载/);
  const archive = JSON.parse(await fixture.view.files.at(-1).blob.text());
  assert.equal(archive.schema, 'subhub.group-health-comparison-history-archive.v1');
  assert.equal(archive.version, 1);
  assert.equal(archive.entries[0].name, '敏感历史名');
  assert.equal(archive.entries[0].groups[0].group, '敏感组名');
  assert.doesNotMatch(JSON.stringify(archive), /management-private-source|alice|private\.example|password|account_id/);
  assert.equal(Object.keys(archive).length, 4);
});

test('history archive import validates and previews merge choices before one snapshot-safe write', () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const local = savedHealthEntry('共享名称', '2026-12-01T00:00:00.000Z', [
    { group: '本机组', group_type: '自动', status: '已评估', current: evaluated(40) },
  ]);
  const incoming = savedHealthEntry('共享名称', '2026-12-02T00:00:00.000Z', [
    { group: '归档组', group_type: '自动', status: '已评估', current: evaluated(80) },
  ]);
  const added = savedHealthEntry('新历史', '2026-12-03T00:00:00.000Z', [
    { group: '新增组', group_type: '自定义', status: '已评估', current: evaluated(90) },
  ]);
  const archive = { schema: 'subhub.group-health-comparison-history-archive.v1', version: 1,
    exported_at_utc: '2026-12-17T00:00:00.000Z', entries: [incoming, added] };
  const fixture = healthManagementFixture([local]);
  const control = fixture.control;
  const input = control('comparison-history-archive-input');
  const preview = control('comparison-history-archive-preview');
  const previewResult = control('comparison-history-archive-preview-result');
  const apply = control('comparison-history-archive-apply');
  assert.equal(previewResult.tabIndex, -1);
  const setArchive = value => { input.value = JSON.stringify(value); input.dispatch('input'); };
  const previewArchive = () => preview.click();
  setArchive(archive);
  assert.equal(apply.disabled, true);
  previewArchive();
  assert.equal(previewResult.tabIndex, 0);
  assert.match(previewResult.textContent, /新增 1 · 替换 0 · 保留本机 1/);
  assert.match(previewResult.textContent, /保留本机 · 归档候选差异/);
  assert.match(previewResult.textContent, /移除组：本机组/);
  assert.match(previewResult.textContent, /新增组：归档组/);
  assert.equal(apply.disabled, false);
  assert.equal(JSON.parse(fixture.storage.get(fixture.historyKey)).entries.length, 1, 'preview does not write');
  apply.click();
  assert.equal(previewResult.tabIndex, -1);
  let saved = JSON.parse(fixture.storage.get(fixture.historyKey));
  assert.deepEqual(saved.entries.map(item => item.name), ['共享名称', '新历史']);
  assert.equal(saved.entries[0].groups[0].group, '本机组');
  assert.equal(fixture.writes.filter(key => key === fixture.historyKey).length, 1);

  setArchive(archive);
  const conflict = control('comparison-history-archive-conflict');
  conflict.value = 'replace';
  conflict.dispatch('change');
  previewArchive();
  assert.match(previewResult.textContent, /新增 0 · 替换 2 · 保留本机 0/);
  assert.match(previewResult.textContent, /替换差异/);
  assert.match(previewResult.textContent, /健康率 40%.*健康率 80%/);
  assert.equal(JSON.parse(fixture.storage.get(fixture.historyKey)).entries[0].groups[0].group, '本机组', 'replacement waits for confirmation');
  apply.click();
  saved = JSON.parse(fixture.storage.get(fixture.historyKey));
  assert.equal(saved.entries[0].groups[0].group, '归档组');
  assert.equal(fixture.writes.filter(key => key === fixture.historyKey).length, 2);

  const staleArchive = { ...archive, entries: [savedHealthEntry('较新外部项', '2026-12-04T00:00:00.000Z', [
    { group: '外部组', group_type: '自动', status: '已评估', current: evaluated(30) },
  ])] };
  setArchive(staleArchive);
  previewArchive();
  const external = [...saved.entries, savedHealthEntry('其他标签页', '2026-12-05T00:00:00.000Z', [
    { group: '外部组', group_type: '自动', status: '已评估', current: evaluated(50) },
  ])];
  const externalSnapshot = JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: external });
  fixture.storage.set(fixture.historyKey, externalSnapshot);
  const writesBeforeConflict = fixture.writes.length;
  apply.click();
  assert.equal(fixture.storage.get(fixture.historyKey), externalSnapshot);
  assert.equal(fixture.writes.length, writesBeforeConflict);
  assert.match(control('comparison-history-archive-status').textContent, /预览后发生变化|历史已变化/);

  setArchive({ ...archive, account_id: 'alice' });
  previewArchive();
  assert.match(control('comparison-history-archive-status').textContent, /校验失败/);
  assert.equal(fixture.storage.get(fixture.historyKey), externalSnapshot);
});

test('history archive preview allows independent keep or replace decisions per name', () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const local = ['甲组历史', '乙组历史'].map((name, index) => savedHealthEntry(name,
    `2026-12-0${index + 1}T00:00:00.000Z`, [
      { group: `本机${name}`, group_type: '自动', status: '已评估', current: evaluated(30 + index) },
    ]));
  const incoming = ['甲组历史', '乙组历史'].map((name, index) => savedHealthEntry(name,
    `2026-12-0${index + 3}T00:00:00.000Z`, [
      { group: `归档${name}`, group_type: '自动', status: '已评估', current: evaluated(80 + index) },
    ]));
  const archive = { schema: 'subhub.group-health-comparison-history-archive.v1', version: 1,
    exported_at_utc: '2026-12-17T00:00:00.000Z', entries: incoming };
  const fixture = healthManagementFixture(local);
  const control = fixture.control;
  const input = control('comparison-history-archive-input');
  const preview = control('comparison-history-archive-preview');
  input.value = JSON.stringify(archive);
  input.dispatch('input');
  control('comparison-history-archive-conflict').value = 'keep';
  control('comparison-history-archive-conflict').dispatch('change');
  preview.click();
  let choices = fixture.view.body.querySelectorAll('[data-source-card-read="comparison-history-archive-conflict-choice"]');
  assert.equal(choices.length, 2);
  assert.equal(choices[0].value, 'keep');
  choices[0].value = 'replace';
  choices[0].dispatch('change');
  choices = fixture.view.body.querySelectorAll('[data-source-card-read="comparison-history-archive-conflict-choice"]');
  const result = control('comparison-history-archive-preview-result');
  assert.match(result.textContent, /新增 0 · 替换 1 · 保留本机 1/);
  assert.match(result.textContent, /替换差异/);
  assert.match(result.textContent, /保留本机 · 归档候选差异/);
  assert.equal(control('comparison-history-archive-apply').disabled, false);
  assert.equal(JSON.parse(fixture.storage.get(fixture.historyKey)).entries[0].groups[0].group, '本机甲组历史');
  control('comparison-history-archive-apply').click();
  const merged = JSON.parse(fixture.storage.get(fixture.historyKey)).entries;
  assert.equal(merged.find(item => item.name === '甲组历史').groups[0].group, '归档甲组历史');
  assert.equal(merged.find(item => item.name === '乙组历史').groups[0].group, '本机乙组历史');
  assert.equal(fixture.writes.filter(key => key === fixture.historyKey).length, 1,
    'per-item choices are still committed in one snapshot-safe write');
});

test('history archive diff exports only the current preview after explicit privacy review', async () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const local = savedHealthEntry('History', '2026-12-01T00:00:00.000Z', [
    { group: '本机组', group_type: '自动', status: '已评估', current: evaluated(40) },
  ]);
  const incoming = savedHealthEntry('history', '2026-12-02T00:00:00.000Z', [
    { group: '=共享组', group_type: '自动', status: '已评估', current: evaluated(80) },
  ]);
  const archive = { schema: 'subhub.group-health-comparison-history-archive.v1', version: 1,
    exported_at_utc: '2026-12-17T00:00:00.000Z', entries: [incoming] };
  const fixture = healthManagementFixture([local]);
  const control = fixture.control;
  const input = control('comparison-history-archive-input');
  input.value = JSON.stringify(archive);
  input.dispatch('input');
  control('comparison-history-archive-preview').click();
  const acknowledge = control('comparison-history-archive-diff-review');
  const json = control('comparison-history-archive-diff-json');
  const csv = control('comparison-history-archive-diff-csv');
  assert.equal(json.disabled, true);
  acknowledge.checked = true;
  acknowledge.dispatch('change');
  assert.equal(json.disabled, false, 'diff export can inspect a valid keep-local preview without importing it');
  json.click();
  const report = JSON.parse(await fixture.view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-comparison-history-diff.v1');
  assert.deepEqual(report.counts, { added: 0, replaced: 0, kept: 1 });
  assert.equal(report.decisions[0].name, 'history');
  assert.ok(report.decisions[0].changes.some(change => change.includes('历史名称：History → history')));
  assert.ok(report.decisions[0].changes.some(change => change.includes('本机组')));
  assert.ok(report.decisions[0].changes.some(change => change.includes('=共享组')));
  assert.doesNotMatch(JSON.stringify(report), /management-private-source|private\.example|healthy_sources|account_id/);
  csv.click();
  const text = (await fixture.view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(text, /^archive_decision,history_name,change_index,change/);
  assert.match(text, /新增组：=共享组/);

  input.value = '{"invalid":true}';
  input.dispatch('input');
  assert.equal(acknowledge.checked, false);
  assert.equal(json.disabled, true, 'editing the archive invalidates both preview and privacy acknowledgement');
  assert.equal(fixture.writes.filter(key => key === fixture.historyKey).length, 0,
    'diff downloads never mutate the history snapshot');
});

test('history archive byte validation rejects multibyte text over the UTF-8 cap without writing', () => {
  const evaluated = { status: '已评估', healthy_sources: 1, assessed_sources: 1,
    unknown_sources: 0, health_percent: 100 };
  const entries = Array.from({ length: 5 }, (_, entryIndex) => savedHealthEntry(`大字符历史${entryIndex}`,
    `2026-12-${String(entryIndex + 1).padStart(2, '0')}T00:00:00.000Z`, Array.from({ length: 32 }, (_, groupIndex) => ({
      group: `${entryIndex}-${groupIndex}-${'界'.repeat(145)}`, group_type: '自定义', status: '已评估', current: evaluated,
    }))));
  const text = JSON.stringify({ schema: 'subhub.group-health-comparison-history-archive.v1', version: 1,
    exported_at_utc: '2026-12-17T00:00:00.000Z', entries });
  assert.ok(text.length < 64 * 1024, 'UTF-16 length remains under the limit');
  assert.ok(Buffer.byteLength(text, 'utf8') > 64 * 1024, 'UTF-8 bytes exceed the file limit');
  const fixture = healthManagementFixture([savedHealthEntry('本机基准', '2026-12-17T00:00:00.000Z', [
    { group: '本机组', group_type: '自动', status: '已评估', current: evaluated },
  ])]);
  const control = fixture.control;
  const input = control('comparison-history-archive-input');
  input.value = text;
  input.dispatch('input');
  control('comparison-history-archive-preview').click();
  assert.match(control('comparison-history-archive-status').textContent, /超过 64 KiB UTF-8/);
  assert.equal(control('comparison-history-archive-apply').disabled, true);
  assert.equal(fixture.writes.length, 0);
  assert.equal(JSON.parse(fixture.storage.get(fixture.historyKey)).entries[0].name, '本机基准');
});

test('history archive file reads enforce byte boundaries before and after decoding', async () => {
  const evaluated = { status: '已评估', healthy_sources: 1, assessed_sources: 1,
    unknown_sources: 0, health_percent: 100 };
  const entry = savedHealthEntry('文件归档历史', '2026-12-17T00:00:00.000Z', [
    { group: '文件归档组', group_type: '自动', status: '已评估', current: evaluated },
  ]);
  const text = JSON.stringify({ schema: 'subhub.group-health-comparison-history-archive.v1', version: 1,
    exported_at_utc: '2026-12-17T00:00:00.000Z', entries: [entry] });
  const fixture = healthManagementFixture([savedHealthEntry('本机基准', '2026-12-17T00:00:00.000Z', [
    { group: '本机组', group_type: '自动', status: '已评估', current: evaluated },
  ])]);
  const control = fixture.control;
  const fileInput = control('comparison-history-archive-file');
  let oversizedRead = false;
  fileInput.files = [{ size: 64 * 1024 + 1, async text() { oversizedRead = true; return text; } }];
  fileInput.dispatch('change');
  assert.equal(oversizedRead, false, 'oversized files are rejected before reading');
  assert.match(control('comparison-history-archive-status').textContent, /超过 64 KiB.*未读取/);

  fileInput.files = [{ size: 64 * 1024, async text() { return text; } }];
  fileInput.dispatch('change');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(control('comparison-history-archive-input').value, text, 'the exact file-size cap remains allowed');
  assert.match(control('comparison-history-archive-status').textContent, /已载入编辑区/);
  assert.equal(fixture.writes.length, 0);
});

test('daily history export aggregates only filtered UTC dates and omits private snapshot labels', async () => {
  const dailyEvaluated = { ...evaluatedHealthGroup, current: { ...evaluatedHealthGroup.current, health_percent: 60 } };
  const pendingGroup = { group: '不导出的待评估组', group_type: '自动', status: '待评估',
    current: { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null } };
  const missingGroup = { group: '不导出的缺测组', group_type: '自定义', status: '缺测',
    current: { status: '缺测', healthy_sources: null, assessed_sources: null, unknown_sources: null, health_percent: null } };
  const entries = [
    savedHealthEntry('敏感历史甲', '2026-12-01T00:00:00.000Z', [dailyEvaluated]),
    savedHealthEntry('敏感历史乙', '2026-12-01T23:59:59.999Z', [pendingGroup]),
    savedHealthEntry('敏感历史丙', '2026-12-03T00:00:00.000Z', [missingGroup]),
  ];
  const { view, control } = healthManagementFixture(entries);
  const exportControl = kind => control(`comparison-history-${kind}`);
  exportControl('export-granularity').value = 'daily';
  exportControl('export-granularity').dispatch('change');
  exportControl('export-json').click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.equal(data.version, 7);
  assert.equal(data.granularity, 'daily');
  assert.deepEqual(data.rows, [
    { date_utc: '2026-12-01', snapshot_count: 2, complete_snapshots: 1, partial_snapshots: 0,
      pending_snapshots: 1, unobserved_snapshots: 0, total_groups: 2, observed_groups: 2,
      evaluated_groups: 1, pending_groups: 1, missing_groups: 0, assessed_sources: 1, unknown_sources: 3,
      group_coverage_percent: 50, source_coverage_percent: 25, filtered_group_count: 2,
      filtered_evaluated_group_count: 1, filtered_pending_group_count: 1, filtered_missing_group_count: 0,
      filtered_other_status_group_count: 0, filtered_assessed_sources: 1, filtered_unknown_sources: 3,
      filtered_group_coverage_percent: 50, filtered_source_coverage_percent: 25,
      filtered_coverage_overflowed: false, average_health_percent: 60 },
    { date_utc: '2026-12-03', snapshot_count: 1, complete_snapshots: 0, partial_snapshots: 0,
      pending_snapshots: 0, unobserved_snapshots: 1, total_groups: 1, observed_groups: 0,
      evaluated_groups: 0, pending_groups: 0, missing_groups: 1, assessed_sources: 0, unknown_sources: 0,
      group_coverage_percent: 0, source_coverage_percent: null, filtered_group_count: 1,
      filtered_evaluated_group_count: 0, filtered_pending_group_count: 0, filtered_missing_group_count: 1,
      filtered_other_status_group_count: 0, filtered_assessed_sources: 0, filtered_unknown_sources: 0,
      filtered_group_coverage_percent: 0, filtered_source_coverage_percent: null,
      filtered_coverage_overflowed: false, average_health_percent: null },
  ]);
  assert.match(data.daily_definition, /日期省略，不代表零活动/);
  assert.doesNotMatch(JSON.stringify(data), /敏感历史|不导出|运营|alice/);
  exportControl('export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^window_days,from_date_utc,to_date_utc,retained_entries,date_utc,snapshot_count,complete_snapshots,/);
  assert.match(csv, /"2026-12-01",2,1,0,1,0,2,2,1,1,0,1,3,50,25,2,1,1,0,0,1,3,50,25,false,60/);
  assert.doesNotMatch(csv, /敏感历史|不导出|alice/);
});

test('daily history export separates full-snapshot coverage from filtered retained-group coverage', async () => {
  const evaluated = { group: '运营', group_type: '自动', status: '已评估',
    current: { status: '已评估', healthy_sources: 1, assessed_sources: 1, unknown_sources: 1, health_percent: 100 } };
  const pending = { group: '待评估私有组', group_type: '自定义', status: '待评估',
    current: { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null } };
  const entry = savedHealthEntry('私有历史名', '2026-12-01T08:00:00.000Z', [evaluated, pending], 1);
  const { view, control } = healthManagementFixture([entry]);
  control('comparison-history-export-granularity').value = 'daily';
  control('comparison-history-export-granularity').dispatch('change');
  const groupFilter = control('comparison-history-export-group');
  groupFilter.value = '运营';
  groupFilter.dispatch('input');
  control('comparison-history-export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.equal(report.matched_entries, 1);
  assert.match(report.group_scope_definition, /完整快照范围（含省略组）.*原 assessed_sources.*只能汇总.*已留存组.*只统计.*已留存组/);
  assert.deepEqual(report.rows[0], {
    date_utc: '2026-12-01', snapshot_count: 1, complete_snapshots: 0, partial_snapshots: 1,
    pending_snapshots: 0, unobserved_snapshots: 0, total_groups: 3, observed_groups: 2,
    evaluated_groups: 1, pending_groups: 1, missing_groups: 1, assessed_sources: 1, unknown_sources: 3,
    group_coverage_percent: 33, source_coverage_percent: 25, filtered_group_count: 1,
    filtered_evaluated_group_count: 1, filtered_pending_group_count: 0, filtered_missing_group_count: 0,
    filtered_other_status_group_count: 0, filtered_assessed_sources: 1, filtered_unknown_sources: 1,
    filtered_group_coverage_percent: 100, filtered_source_coverage_percent: 50,
    filtered_coverage_overflowed: false, average_health_percent: 100,
  });
  assert.doesNotMatch(JSON.stringify(report), /私有历史名|待评估私有组/);
  control('comparison-history-export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /filtered_group_count,filtered_evaluated_group_count,filtered_pending_group_count/);
  assert.match(csv, /,33,25,1,1,0,0,0,1,1,100,50,false,100,/);
  assert.match(csv, /完整快照范围/);
  assert.doesNotMatch(csv, /私有历史名|待评估私有组/);
});

test('weekly history export buckets Monday through Sunday using the active history filters', async () => {
  const evaluated = { ...evaluatedHealthGroup, group: '本周评估组', current: {
    ...evaluatedHealthGroup.current, health_percent: 80,
  } };
  const pending = { group: '本周待评估组', group_type: '自定义', status: '待评估',
    current: { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null } };
  const missing = { group: '下周缺测组', group_type: '自动', status: '缺测', current: {
    status: '缺测', healthy_sources: null, assessed_sources: null, unknown_sources: null, health_percent: null,
  } };
  const entries = [
    savedHealthEntry('私有周一', '2026-12-07T08:00:00.000Z', [evaluated]),
    savedHealthEntry('私有周日', '2026-12-13T23:00:00.000Z', [pending]),
    savedHealthEntry('私有下周一', '2026-12-14T00:00:00.000Z', [missing]),
  ];
  const { view, control } = healthManagementFixture(entries);
  control('comparison-history-export-granularity').value = 'weekly';
  control('comparison-history-export-granularity').dispatch('change');
  control('comparison-history-export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.equal(report.version, 7);
  assert.equal(report.granularity, 'weekly');
  assert.match(report.weekly_definition, /周一至周日为 UTC 周界.*缺少的周省略/);
  assert.deepEqual(report.rows.map(row => [row.week_start_utc, row.week_end_utc, row.snapshot_count,
    row.complete_snapshots, row.pending_snapshots, row.unobserved_snapshots, row.total_groups,
    row.evaluated_groups, row.pending_groups, row.missing_groups, row.group_coverage_percent,
    row.source_coverage_percent, row.average_health_percent]), [
    ['2026-12-07', '2026-12-13', 2, 1, 1, 0, 2, 1, 1, 0, 50, 25, 80],
    ['2026-12-14', '2026-12-20', 1, 0, 0, 1, 1, 0, 0, 1, 0, null, null],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /私有周|本周评估组|本周待评估组|下周缺测组|alice/);

  control('comparison-history-export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^window_days,from_date_utc,to_date_utc,retained_entries,week_start_utc,week_end_utc,snapshot_count,/);
  assert.match(csv, /weekly_definition,coverage_summary_json/);
  assert.match(csv, /"2026-12-07","2026-12-13",2,1,0,1,0,2,2,1,1,0,1,3,50,25/);
  assert.doesNotMatch(csv, /私有周|本周评估组|本周待评估组|alice/);
});

test('history exports and longitudinal group statistics use inclusive UTC dates and selected date basis', async () => {
  const evaluated = percent => ({ status: '已评估', healthy_sources: percent, assessed_sources: 100,
    unknown_sources: 0, health_percent: percent });
  const pending = { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null };
  const missing = { status: '缺测', healthy_sources: null, assessed_sources: null, unknown_sources: null, health_percent: null };
  const group = (name, current) => ({ group: name, group_type: '自动', status: current.status, current });
  const entries = [
    savedHealthEntry('私有旧名一', '2026-12-10T00:00:00.000Z', [group('工作组', evaluated(40)), group('待评估组', pending)]),
    savedHealthEntry('私有旧名二', '2026-12-11T00:00:00.000Z', [group('工作组', evaluated(80)), group('缺测组', missing)]),
    savedHealthEntry('私有窗外', '2026-12-12T00:00:00.000Z', [group('工作组', evaluated(100))]),
  ];
  entries[0].template = 'risk';
  entries[1].template = 'risk';
  entries[2].template = 'summary';
  entries[0].current.observed_at_utc = '2026-12-15T23:59:59.999Z';
  entries[1].current.observed_at_utc = '2026-12-16T00:00:00.000Z';
  entries[2].current.observed_at_utc = '2026-12-17T00:00:00.000Z';
  const { view, control } = healthManagementFixture(entries);
  const exportControl = kind => control(`comparison-history-export-${kind}`);
  exportControl('window').value = 'custom';
  exportControl('window').dispatch('change');
  assert.equal(exportControl('from').disabled, false);
  exportControl('date-basis').value = 'observed_at_utc';
  exportControl('date-basis').dispatch('change');
  exportControl('from').value = '2026-12-15';
  exportControl('to').value = '2026-12-16';
  exportControl('to').dispatch('change');
  exportControl('json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.group-health-comparison-history-export.v7');
  assert.equal(report.version, 7);
  assert.equal(report.date_basis, 'observed_at_utc');
  assert.deepEqual([report.from_date_utc, report.to_date_utc], ['2026-12-15', '2026-12-16']);
  assert.equal(report.retained_entries, 2);
  assert.equal(report.matched_entries, 2);
  assert.deepEqual(report.rows.map(row => row.group), ['工作组', '待评估组', '工作组', '缺测组']);

  control('comparison-history-statistics-json').click();
  const statistics = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(statistics.schema, 'subhub.group-health-history-statistics.v2');
  assert.equal(statistics.date_basis, 'observed_at_utc');
  assert.deepEqual(statistics.filters, { template: 'all', status: 'all', coverage: 'all', group: null,
    minimum_health_percent: null, maximum_health_percent: null, date_basis: 'observed_at_utc',
    from_date_utc: '2026-12-15', to_date_utc: '2026-12-16' });
  const work = statistics.rows.find(row => row.group === '工作组');
  assert.deepEqual([work.evaluated_samples, work.minimum_health_percent, work.median_health_percent,
    work.mean_health_percent, work.maximum_health_percent, work.first_health_percent,
    work.last_health_percent, work.change_percentage_points], [2, 40, 60, 60, 80, 40, 80, 40]);
  const pendingStatistics = statistics.rows.find(row => row.group === '待评估组');
  assert.equal(pendingStatistics.pending_samples, 1);
  assert.equal(pendingStatistics.not_present_in_retained_group_rows, 1);
  assert.equal(pendingStatistics.mean_health_percent, null);
  assert.equal(statistics.rows.find(row => row.group === '缺测组').missing_samples, 1);
  assert.deepEqual(statistics.daily_rows.map(row => [row.date_utc, row.snapshots, row.evaluated_groups,
    row.pending_groups, row.missing_groups, row.source_coverage_percent, row.mean_health_percent]), [
    ['2026-12-15', 1, 1, 1, 0, 98, 40], ['2026-12-16', 1, 1, 0, 1, 100, 80],
  ]);
  assert.deepEqual(statistics.daily_rows.map(row => [row.previous_date_utc, row.snapshot_change,
    row.health_change_percentage_points, row.source_coverage_change_percentage_points]), [
    [null, null, null, null], ['2026-12-15', 0, 40, 2],
  ]);
  assert.equal(control('comparison-history-statistics-timeline-rows').children.length, 2);
  assert.doesNotMatch(JSON.stringify(statistics), /私有旧名|alice/);
  control('comparison-history-statistics-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^schema,version,date_basis,from_date_utc,to_date_utc,matched_snapshots,window_snapshots,excluded_unknown_date_entries,definition,filters_json,row_type,group_group,/);
  assert.match(csv, /"2026-12-15",1,1,1,0,100,2,98,40/);
  assert.match(csv, /"observed_at_utc","2026-12-15","2026-12-16"/);

  const before = view.files.length;
  exportControl('from').value = '2026-12-17';
  exportControl('to').value = '2026-12-16';
  exportControl('to').dispatch('input');
  assert.equal(exportControl('json').disabled, true);
  assert.equal(exportControl('from').getAttribute('aria-invalid'), 'true');
  exportControl('json').click();
  assert.equal(view.files.length, before);
});

test('history daily statistics do not compare across missing UTC dates', async () => {
  const group = { group: '工作组', group_type: '自动', status: '已评估', current: {
    status: '已评估', healthy_sources: 8, assessed_sources: 10, unknown_sources: 0, health_percent: 80,
  } };
  const entries = [
    savedHealthEntry('私有日期一', '2026-12-15T12:00:00.000Z', [group]),
    savedHealthEntry('私有日期二', '2026-12-17T12:00:00.000Z', [group]),
  ];
  const { view, control } = healthManagementFixture(entries);
  const exportControl = kind => control(`comparison-history-export-${kind}`);
  exportControl('window').value = 'custom';
  exportControl('window').dispatch('change');
  exportControl('from').value = '2026-12-15';
  exportControl('to').value = '2026-12-17';
  exportControl('to').dispatch('change');
  control('comparison-history-statistics-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(report.daily_rows.map(row => [row.date_utc, row.previous_date_utc,
    row.snapshot_change, row.health_change_percentage_points, row.source_coverage_change_percentage_points]), [
    ['2026-12-15', null, null, null, null], ['2026-12-17', null, null, null, null],
  ]);
  assert.equal(control('comparison-history-statistics-timeline-rows').children.length, 2);
});

test('coverage comparison includes both UTC endpoints with weighted denominators and exports no private labels', async () => {
  const pending = { group: '待评估组', group_type: '自动', status: '待评估',
    current: { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 2, health_percent: null } };
  const missing = { group: '缺测组', group_type: '自动', status: '缺测', current: null };
  const entries = [
    savedHealthEntry('私有窗外', '2026-12-13T23:59:59.999Z', [evaluatedHealthGroup]),
    savedHealthEntry('私有前期', '2026-12-14T00:00:00.000Z', [pending, missing]),
    savedHealthEntry('私有开始', '2026-12-15T00:00:00.000Z', [evaluatedHealthGroup]),
    savedHealthEntry('私有结束', '2026-12-15T23:59:59.999Z', [missing], 1),
    savedHealthEntry('私有次日', '2026-12-16T00:00:00.000Z', [evaluatedHealthGroup]),
  ];
  entries[3].current.observed_at_utc = null;
  const { view, control, storage, historyKey } = healthManagementFixture(entries);
  const coverage = kind => control(`comparison-history-coverage-${kind}`);
  coverage('window').value = 'custom';
  coverage('window').dispatch('change');
  coverage('from').value = coverage('to').value = '2026-12-15';
  coverage('to').dispatch('change');
  assert.match(coverage('comparison-rows').textContent, /2026-12-14 至 2026-12-14.*1 份快照.*组覆盖 0%.*2026-12-15 至 2026-12-15.*2 份快照.*组覆盖 33%.*来源覆盖 50%/);
  coverage('json').click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.group-health-coverage-comparison.v1');
  assert.equal(data.date_basis, 'saved_at_utc');
  assert.equal(data.window_days, 1);
  assert.equal(data.previous.snapshots, 1);
  assert.equal(data.current.snapshots, 2);
  assert.equal(data.current.total_groups, 3);
  assert.equal(data.current.evaluated_groups, 1);
  assert.equal(data.current.missing_groups, 2);
  assert.equal(data.current.assessed_sources, 1);
  assert.equal(data.current.unknown_sources, 1);
  assert.equal(data.current.days_without_retained_snapshots, 0);
  assert.deepEqual(data.changes, { snapshots: 1, group_coverage_percentage_points: 33, source_coverage_percentage_points: 50 });
  assert.doesNotMatch(JSON.stringify(data), /私有|运营|待评估组|缺测组|alice|management-private-source/);
  coverage('csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.equal(csv.trim().split('\r\n').length, 3);
  assert.match(csv, /days_without_retained_snapshots,complete_entries/);
  assert.match(csv, /"previous","2026-12-14","2026-12-14"/);
  assert.match(csv, /"current","2026-12-15","2026-12-15"/);
  coverage('from').value = coverage('to').value = '2026-12-17';
  coverage('to').dispatch('change');
  coverage('json').click();
  const empty = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(empty.current.snapshots, 0);
  assert.equal(empty.current.group_coverage_percent, null);
  assert.equal(empty.current.source_coverage_percent, null);
  assert.equal(empty.changes.source_coverage_percentage_points, null);
  assert.equal(empty.current.days_without_retained_snapshots, 1);
  const count = view.files.length;
  storage.set(historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: entries.slice(0, 1) }));
  coverage('json').click();
  assert.equal(view.files.length, count);
  assert.match(control('comparison-history-status').textContent, /历史已变化/);
});

test('coverage comparison rejects invalid or excessive dates and empty windows without fabricated zero downloads', () => {
  const { view, control } = healthManagementFixture([
    savedHealthEntry('只保留一份', '2026-12-15T00:00:00.000Z', [evaluatedHealthGroup]),
  ]);
  const coverage = kind => control(`comparison-history-coverage-${kind}`);
  coverage('window').value = 'custom';
  coverage('window').dispatch('change');
  for (const [from, to] of [['2026-12-16', '2026-12-15'], ['2026-02-30', '2026-12-15'],
    ['2025-01-01', '2026-12-15'], ['', '2026-12-15']]) {
    coverage('from').value = from;
    coverage('to').value = to;
    coverage('to').dispatch('change');
    assert.equal(coverage('json').disabled, true);
    assert.equal(coverage('from').getAttribute('aria-invalid'), 'true');
    coverage('json').click();
  }
  assert.equal(view.files.length, 0);
  coverage('from').value = '2027-01-01';
  coverage('to').value = '2027-01-02';
  coverage('to').dispatch('change');
  assert.equal(coverage('json').disabled, true);
  assert.match(coverage('comparison-status').textContent, /不可计算.*不可计算/);
  coverage('window').value = '7';
  coverage('window').dispatch('change');
  assert.equal(coverage('from').disabled, true);
  assert.equal(coverage('json').disabled, false);
});

test('trend preset comparison includes health and retention windows without mutating current controls', async () => {
  const groupFor = (status, healthy, assessed, unknown) => ({ group: '运营', group_type: '自动', status, current: {
    status, healthy_sources: healthy, assessed_sources: assessed, unknown_sources: unknown,
    health_percent: status === '已评估' && assessed ? Math.round(healthy * 100 / assessed) : null,
  } });
  const entries = [
    savedHealthEntry('隐私一', '2026-12-10T00:00:00.000Z', [groupFor('已评估', 1, 2, 2)]),
    savedHealthEntry('隐私二', '2026-12-12T00:00:00.000Z', [groupFor('已评估', 3, 4, 0)]),
    savedHealthEntry('隐私三', '2026-12-15T00:00:00.000Z', [groupFor('待评估', 0, 0, 2)]),
  ];
  entries[1].template = 'risk';
  const presets = [
    { name: '健康周', group: '自动:运营', metric: 'health', window: '7', period: '7', templateWindow: '7', template: 'full' },
    { name: '覆盖月', group: '自动:运营', metric: 'coverage', window: '30', period: '30', templateWindow: '30', template: 'risk' },
    { name: '缺失分组', group: '自动:不存在', metric: 'health', window: '7', period: '7', templateWindow: '7', template: 'all' },
  ];
  const { control, storage, historyKey, view } = healthManagementFixture(entries, presets);
  const trend = kind => control(`template-trend-preset-${kind}`);
  const choose = names => {
    for (const preset of presets) {
      const checkbox = control('template-trend-preset-compare-choices')
        .querySelectorAll('[data-source-card-read="template-trend-preset-compare-pick"]')
        .find(item => item.value === preset.name);
      const shouldBeChecked = names.includes(preset.name);
      if (checkbox.checked !== shouldBeChecked) {
        checkbox.checked = shouldBeChecked;
        checkbox.dispatch('change');
      }
    }
  };
  const window = control('history-trend-window');
  const period = control('history-trend-period-window');
  const sampleLimit = control('history-trend-sample-limit');
  const metric = control('history-trend-metric');
  const templateWindow = control('template-trend-window');
  const templateFilter = control('template-trend-filter');
  window.value = '30';
  period.value = '30';
  sampleLimit.value = '2';
  metric.value = 'coverage';
  templateWindow.value = '30';
  templateFilter.value = 'risk';
  choose(['健康周', '覆盖月']);
  trend('compare-run').click();
  const rows = control('template-trend-preset-compare-results');
  const filterSearch = control('template-trend-preset-compare-search');
  const filterMetric = control('template-trend-preset-compare-metric');
  const filterDirection = control('template-trend-preset-compare-direction');
  const filterMinimum = control('template-trend-preset-compare-minimum');
  const changeMinimum = control('template-trend-preset-compare-change-minimum');
  const changeMaximum = control('template-trend-preset-compare-change-maximum');
  filterSearch.value = '覆盖月';
  filterSearch.dispatch('input');
  assert.equal(rows.children.length, 1);
  assert.match(rows.textContent, /覆盖月/);
  filterMetric.value = 'health';
  filterMetric.dispatch('change');
  assert.equal(rows.children.length, 0);
  filterMetric.value = 'coverage';
  filterMetric.dispatch('change');
  filterDirection.value = 'declining';
  filterDirection.dispatch('change');
  filterMinimum.value = '1';
  filterMinimum.dispatch('input');
  assert.equal(rows.children.length, 1, `${control('template-trend-preset-compare-status').textContent} ${rows.textContent}`);
  assert.match(control('template-trend-preset-compare-status').textContent, /稳健方向 下降 · 至少 1 个有效指标点 · 变化 不限 至 不限 个百分点/);
  changeMinimum.value = '-100';
  changeMaximum.value = '-1';
  changeMaximum.dispatch('input');
  assert.equal(rows.children.length, 1, 'a signed change range retains the matching declining row');
  changeMinimum.value = '0';
  changeMinimum.dispatch('input');
  assert.equal(rows.children.length, 0, 'zero-to-positive excludes a declining change');
  changeMinimum.value = '20';
  changeMaximum.value = '-20';
  changeMaximum.dispatch('change');
  assert.equal(rows.children.length, 0);
  assert.equal(changeMinimum.getAttribute('aria-invalid'), 'true');
  assert.equal(changeMaximum.getAttribute('aria-invalid'), 'true');
  changeMinimum.value = '';
  changeMinimum.validity.badInput = true;
  changeMaximum.value = '';
  changeMaximum.validity.badInput = false;
  changeMinimum.dispatch('input');
  assert.equal(rows.children.length, 0, 'an incomplete signed number is not treated as an unset bound');
  assert.match(control('template-trend-preset-compare-status').textContent, /百分点变化范围/);
  assert.equal(changeMinimum.getAttribute('aria-invalid'), 'true');
  changeMinimum.validity.badInput = false;
  changeMinimum.value = '-100';
  changeMaximum.value = '-1';
  changeMaximum.dispatch('input');
  filterMinimum.value = '-1';
  filterMinimum.dispatch('input');
  assert.equal(rows.children.length, 0);
  assert.equal(filterMinimum.getAttribute('aria-invalid'), 'true');
  control('template-trend-preset-compare-filter-clear').click();
  assert.equal(filterSearch.value, '');
  assert.equal(filterMetric.value, 'all');
  assert.equal(filterDirection.value, 'all');
  assert.equal(filterMinimum.value, '0');
  assert.equal(changeMinimum.value, '');
  assert.equal(changeMaximum.value, '');
  assert.match(rows.textContent, /健康率 · 7 日/);
  assert.match(rows.textContent, /来源评估覆盖率 · 30 日/);
  assert.match(rows.textContent, /按 UTC 观察日：健康 不可计算% → 67%/);
  assert.match(rows.textContent, /按 UTC 保存日 完整报告：0 → 2/);
  assert.match(rows.textContent, /按 UTC 保存日 仅风险：0 → 1/);
  assert.match(rows.textContent, /待评估 1/);
  assert.doesNotMatch(rows.textContent, /隐私一|隐私二|隐私三|alice|management-private-source/);
  assert.equal(window.value, '30');
  assert.equal(period.value, '30');
  assert.equal(sampleLimit.value, '2');
  assert.equal(metric.value, 'coverage');
  assert.equal(templateWindow.value, '30');
  assert.equal(templateFilter.value, 'risk');
  const exportReview = control('template-trend-preset-compare-export-review');
  const exportJson = control('template-trend-preset-compare-export-json');
  const exportCsv = control('template-trend-preset-compare-export-csv');
  assert.equal(exportReview.disabled, false);
  assert.equal(exportJson.disabled, true);
  exportReview.checked = true;
  exportReview.dispatch('change');
  assert.equal(exportJson.disabled, false);
  exportJson.click();
  const comparisonExport = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(comparisonExport.schema, 'subhub.report-health-trend-preset-comparison.v1');
  assert.equal(comparisonExport.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(comparisonExport), /隐私一|隐私二|隐私三|运营|alice/);
  exportCsv.click();
  const comparisonCsv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(comparisonCsv, /^schema,version,generated_at_utc,filter_json,preset_name,metric_key,/);
  assert.doesNotMatch(comparisonCsv, /隐私一|隐私二|隐私三|运营|alice/);

  choose(['健康周', '缺失分组']);
  trend('compare-run').click();
  assert.match(rows.textContent, /不可计算/);
  assert.match(rows.textContent, /预设分组在留存历史中不可用/);
  assert.doesNotMatch(rows.textContent, /缺失分组 · 不存在.*0.*0/);

  choose(['健康周', '覆盖月']);
  const from = control('history-trend-from');
  from.value = '2026-02-30';
  from.dispatch('input');
  trend('compare-run').click();
  assert.equal(rows.children.length, 0);
  assert.match(control('template-trend-preset-compare-status').textContent, /筛选无效/);

  from.value = '';
  from.dispatch('input');
  trend('compare-run').click();
  assert.ok(rows.children.length > 0);
  storage.set(historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: entries.slice(0, 2) }));
  trend('compare-run').click();
  assert.equal(rows.children.length, 0);
});

test('trend preset rename and reviewed updates preserve history and cancel stale conditions or storage conflicts', () => {
  const preset = { name: '日常预设', group: '自动:运营', metric: 'health', window: '0', period: '7', templateWindow: '7', template: 'all' };
  const other = { ...preset, name: '不可覆盖' };
  const { control, storage, writes, presetKey, historyKey, view } = healthManagementFixture([
    savedHealthEntry('私有历史', '2026-12-15T00:00:00.000Z', [evaluatedHealthGroup]),
  ], [preset, other]);
  const trend = kind => control(`template-trend-preset-${kind}`);
  const history = storage.get(historyKey);
  trend('picker').value = preset.name;
  trend('picker').dispatch('change');
  assert.equal(trend('update').disabled, true);
  trend('name').value = other.name;
  trend('name').dispatch('input');
  assert.equal(trend('rename').disabled, true);
  trend('name').value = '重命名预设';
  trend('name').dispatch('input');
  trend('rename').click();
  assert.equal(trend('picker').value, '重命名预设');
  assert.equal(view.document.activeElement, trend('picker'));
  assert.deepEqual(JSON.parse(storage.get(presetKey)).entries[0], { ...preset, name: '重命名预设' });
  const metric = control('history-trend-metric');
  metric.value = 'coverage';
  metric.dispatch('change');
  trend('update').click();
  assert.match(trend('edit-preview').textContent, /趋势指标：health → coverage（将更改）/);
  assert.equal(view.document.activeElement, trend('confirm-update'));
  assert.equal(writes.length, 1);
  trend('confirm-update').dispatch('keydown', { key: 'Escape' });
  assert.equal(trend('confirm-update').hidden, true);
  assert.equal(trend('edit-preview').textContent, '');
  assert.equal(view.document.activeElement, trend('update'));
  trend('update').click();
  metric.value = 'health';
  trend('confirm-update').click();
  assert.equal(writes.length, 1);
  assert.match(trend('status').textContent, /条件已变化.*取消/);
  metric.value = 'coverage';
  metric.dispatch('change');
  trend('update').click();
  trend('confirm-update').click();
  assert.equal(writes.length, 2);
  assert.equal(JSON.parse(storage.get(presetKey)).entries[0].metric, 'coverage');
  assert.equal(storage.get(historyKey), history);
  metric.value = 'health';
  metric.dispatch('change');
  trend('update').click();
  const external = JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: [other] });
  storage.set(presetKey, external);
  trend('confirm-update').click();
  assert.equal(storage.get(presetKey), external);
  assert.equal(writes.length, 2);
  assert.equal(trend('confirm-update').hidden, true);
  assert.match(trend('status').textContent, /其他标签页更改.*取消/);
});

test('trend management compares without applying and duplicates into a distinct checked preset', () => {
  const preset = { name: '周趋势', group: '自动:运营', metric: 'health', window: '7', period: '7', templateWindow: '7', template: 'all' };
  const { control, storage, writes, presetKey, historyKey, view } = healthManagementFixture([
    savedHealthEntry('不导出的历史名', '2026-12-15T00:00:00.000Z', [evaluatedHealthGroup]),
  ], [preset]);
  const trend = kind => control(`template-trend-preset-${kind}`);
  const history = storage.get(historyKey);
  trend('picker').value = preset.name;
  trend('picker').dispatch('change');
  trend('name').value = '周趋势副本';
  trend('name').dispatch('input');
  assert.equal(trend('duplicate').disabled, false);
  trend('duplicate').click();
  assert.equal(trend('picker').value, '周趋势副本');
  assert.equal(view.document.activeElement, trend('picker'));
  const saved = JSON.parse(storage.get(presetKey)).entries;
  assert.deepEqual(saved, [{ ...preset, name: '周趋势副本' }, preset]);
  assert.equal(storage.get(historyKey), history);
  assert.equal(writes.length, 1);

  trend('picker').value = '周趋势';
  trend('picker').dispatch('change');
  const metric = control('history-trend-metric');
  metric.value = 'coverage';
  metric.dispatch('change');
  trend('compare').click();
  assert.match(trend('compare-preview').textContent, /2 项不同.*仅供比较/);
  assert.match(trend('compare-preview').textContent, /已存“健康率” · 当前“来源评估覆盖率” · 不同/);
  assert.equal(view.document.activeElement, trend('compare-preview'));
  assert.equal(writes.length, 1);
  control('history-trend-window').value = '30';
  control('history-trend-window').dispatch('change');
  assert.equal(trend('compare-preview').textContent, '');
  assert.equal(writes.length, 1);
  const stalePresets = JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: [preset] });
  storage.set(presetKey, stalePresets);
  trend('compare').click();
  assert.equal(trend('compare-preview').textContent, '');
  assert.match(trend('status').textContent, /其他标签页更改趋势预设/);
  assert.equal(storage.get(presetKey), stalePresets);
});

test('trend preset selected or full JSON exports round-trip with review while CSV escapes formula names', async () => {
  const preset = { name: '=敏感名称', group: '自动:运营', metric: 'coverage', window: '7', period: '7', templateWindow: '7', template: 'all' };
  const other = { ...preset, name: '另一个预设', metric: 'health' };
  const entries = [savedHealthEntry('不能导出的历史名', '2026-12-15T00:00:00.000Z', [evaluatedHealthGroup])];
  const { control, view, storage, presetKey, switchUser } = healthManagementFixture(entries, [preset, other]);
  const trend = kind => control(`template-trend-preset-${kind}`);
  assert.equal(trend('export-json').disabled, true);
  trend('picker').value = preset.name;
  trend('picker').dispatch('change');
  trend('export-json').click();
  const json = await view.files.at(-1).blob.text();
  const data = JSON.parse(json);
  assert.deepEqual(data, { schema: 'subhub.group-health-history-trend-share.v1', version: 1, entries: [preset] });
  assert.doesNotMatch(json, /不能导出的历史名|healthy_sources|saved_at_utc|alice|management-private-source/);
  trend('export-csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv, /schema,version,name,group,metric,window,period,templateWindow,template/);
  assert.match(csv, /"'=敏感名称","自动:运营","coverage","7","7","7","all"/);
  trend('export-scope').value = 'all';
  trend('export-scope').dispatch('change');
  trend('export-json').click();
  assert.deepEqual(JSON.parse(await view.files.at(-1).blob.text()).entries, [preset, other]);
  const receiving = healthManagementFixture(entries);
  const incoming = kind => receiving.control(`template-trend-share-${kind}`);
  incoming('input').value = json;
  incoming('input').dispatch('input');
  incoming('preview').click();
  assert.equal(receiving.writes.length, 0);
  assert.match(incoming('preview-result').textContent, /=敏感名称 · 新增/);
  incoming('apply').click();
  assert.deepEqual(JSON.parse(receiving.storage.get(receiving.presetKey)).entries, [preset]);
  const before = view.files.length;
  storage.set(presetKey, JSON.stringify({ schema: 'subhub.group-health-history-trend-presets.v1', entries: [other] }));
  trend('export-json').click();
  assert.equal(view.files.length, before);
  assert.match(trend('status').textContent, /其他标签页.*取消旧文件下载/);
  const stale = trend('export-json');
  switchUser('bob');
  stale.click();
  assert.equal(view.files.length, before);
});

test('filter preset favorites are account-local, survive rename and can filter the management list', async () => {
  const { control, localStorage, switchUser } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const save = (nameValue, query) => {
    control('search').value = query;
    control('search').dispatch('input');
    control('filter-preset-name').value = nameValue;
    control('filter-preset-name').dispatch('input');
    control('filter-preset-save').click();
  };
  save('Alpha', 'alpha query');
  save('Beta', 'beta query');
  const picker = control('filter-preset');
  const favoritesKey = 'subhub.report-filter-presets.v1.11ht1wn.favorites.v1';
  picker.value = 'Alpha';
  picker.dispatch('change');
  const toggle = control('filter-preset-favorite-toggle');
  toggle.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(favoritesKey)), {
    schema: 'subhub.report-filter-preset-favorites.v1', entries: ['Alpha'],
  });
  assert.match([...picker.children].find(option => option.value === 'Alpha').textContent, /★ Alpha/);

  picker.value = 'Beta';
  picker.dispatch('change');
  const onlyFavorites = control('filter-preset-favorites-only');
  onlyFavorites.click();
  assert.equal(picker.value, '');
  assert.deepEqual([...picker.children].map(option => option.value), ['', 'Alpha']);
  assert.equal(onlyFavorites.getAttribute('aria-pressed'), 'true');
  onlyFavorites.click();
  assert.deepEqual([...picker.children].map(option => option.value), ['', 'Alpha', 'Beta']);

  picker.value = 'Alpha';
  picker.dispatch('change');
  control('filter-preset-name').value = 'Renamed';
  control('filter-preset-name').dispatch('input');
  control('filter-preset-rename').click();
  assert.deepEqual(JSON.parse(localStorage.getItem(favoritesKey)).entries, ['Renamed']);
  picker.value = 'Renamed';
  picker.dispatch('change');
  const remove = control('filter-preset-delete');
  remove.click();
  remove.click();
  assert.deepEqual(JSON.parse(localStorage.getItem(favoritesKey)).entries, []);

  switchUser('bob');
  assert.equal(control('filter-preset-save').disabled, true);
  assert.deepEqual(JSON.parse(localStorage.getItem(favoritesKey)).entries, []);
});

test('undo export history supports cross-filter batch selection, selected export and confirmed removal', async () => {
  const { control, view } = await templateLibraryFixture([{ name: '日报', template: 'risk', favorite: true }]);
  const createExport = (group, format) => {
    moveAllFavorites(control, group);
    control('bulk-history-undo').click();
    control('bulk-history-undo-confirm').click();
    control(`bulk-history-undo-stats-${format}`).click();
  };
  createExport('第一组', 'json');
  createExport('第二组', 'csv');
  const list = control('bulk-history-undo-exports-list');
  const filter = control('bulk-history-undo-exports-filter');
  assert.equal(list.children.length, 2);

  filter.value = 'json';
  filter.dispatch('change');
  assert.equal(list.children.length, 1);
  const firstChoice = list.children[0].querySelector('input');
  firstChoice.checked = true;
  firstChoice.dispatch('change');
  filter.value = 'csv';
  filter.dispatch('change');
  assert.equal(list.children.length, 1);
  const secondChoice = list.children[0].querySelector('input');
  secondChoice.checked = true;
  secondChoice.dispatch('change');
  assert.match(control('bulk-history-undo-exports-selection-status').textContent, /已选 2\/2 条.*当前筛选内 1 条/);

  control('bulk-history-undo-exports-export-selected-json').click();
  const selected = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(selected.filters.selection_scope, 'manual');
  assert.equal(selected.records.length, 2);
  assert.deepEqual(selected.records.map(record => record.format).sort(), ['csv', 'json']);
  assert.doesNotMatch(JSON.stringify(selected), /alice|日报|第一组|第二组|batchId|moveId/i);

  const remove = control('bulk-history-undo-exports-remove-selected');
  const confirm = control('bulk-history-undo-exports-confirm-remove-selected');
  const cancelRemove = control('bulk-history-undo-exports-cancel-remove-selected');
  remove.click();
  assert.equal(confirm.hidden, false);
  control('bulk-history-undo-exports-clear').click();
  assert.equal(confirm.hidden, true);
  assert.equal(cancelRemove.hidden, true);
  control('bulk-history-undo-exports-cancel').click();
  assert.equal(list.children.length, 1);
  assert.match(control('bulk-history-undo-exports-selection-status').textContent, /已选 2\/2 条/);
  remove.click();
  assert.equal(confirm.hidden, false);
  control('bulk-history-undo-exports').dispatch('keydown', { key: 'Escape' });
  assert.equal(confirm.hidden, true);
  remove.click();
  confirm.click();
  assert.equal(list.children.length, 0);
  assert.match(control('bulk-history-undo-exports-selection-status').textContent, /已移除 2 条本页历史.*下载文件未更改/);
});

test('share registry activity history stores only a bounded redacted event allowlist', async () => {
  const storage = new Map();
  const copied = [];
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage, navigator: { clipboard: { writeText: async value => copied.push(value) } } });
  const box = sourceRows(view, ['private-share-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'private-share-source', group: '私有组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  reader.control('share-template-create').click();
  const code = reader.control('share-template-code').value;
  const name = reader.control('share-registry-name');
  name.value = '私人备注';
  name.dispatch('input');
  reader.control('share-registry-add').click();
  reader.control('share-registry-copy').click();
  await new Promise(resolve => setImmediate(resolve));
  reader.control('share-registry-preview').click();
  const deactivate = reader.control('share-registry-deactivate');
  deactivate.click();
  deactivate.click();
  deactivate.click();
  deactivate.click();
  const remove = reader.control('share-registry-delete');
  remove.click();
  assert.match(reader.control('share-registry-status').textContent,
    /再次确认仅从本机删除.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);
  remove.click();
  assert.match(reader.control('share-registry-status').textContent,
    /已仅从本机删除.*接收方已取得的副本仍可使用.*没有服务端撤回操作/);

  const historyKey = `subhub.report-share-registry.v1.events.${accountKey('alice')}`;
  const history = JSON.parse(storage.get(historyKey));
  assert.equal(history.schema, 'subhub.report-share-event-history.v1');
  assert.deepEqual(new Set(history.entries.map(entry => entry.action)), new Set(['collect', 'copy', 'preview', 'deactivate', 'activate', 'delete']));
  assert.ok(history.entries.every(entry => Object.keys(entry).sort().join(',') === 'action,at_utc,source,template'));
  assert.doesNotMatch(JSON.stringify(history), /alice|私人备注|private-share-source|私有组|subhub-report-template\.v1|source_id/i);
  assert.deepEqual(copied, [code]);

  const historyList = reader.control('share-registry-history-list');
  const action = reader.control('share-registry-history-action');
  assert.equal(action.value, 'all');
  assert.equal(reader.control('share-registry-history-source').value, 'all');
  const historyTemplate = reader.control('share-registry-history-template');
  const historyFrom = reader.control('share-registry-history-from');
  const historyTo = reader.control('share-registry-history-to');
  const historySearch = reader.control('share-registry-history-search');
  action.value = 'copy';
  action.dispatch('change');
  assert.equal(historyList.children.length, history.entries.length);
  reader.control('share-registry-history-apply').click();
  assert.equal(historyList.children.length, 1);
  assert.match(reader.control('share-registry-history-status').textContent, /已明确应用历史筛选/);
  const copiedEvent = history.entries.find(entry => entry.action === 'copy');
  const copiedDate = copiedEvent.at_utc.slice(0, 10);
  historyTemplate.value = copiedEvent.template;
  historyFrom.value = historyTo.value = copiedDate;
  historySearch.value = '复制';
  for (const input of [historyTemplate, historyFrom, historyTo, historySearch]) input.dispatch('input');
  reader.control('share-registry-history-apply').click();
  assert.equal(historyList.children.length, 1);
  assert.match(reader.control('share-registry-history-status').textContent, /已明确应用历史筛选/);
  historyFrom.value = '2026-12-17';
  historyTo.value = '2026-12-16';
  reader.control('share-registry-history-apply').click();
  assert.match(reader.control('share-registry-history-from').getAttribute('aria-invalid'), /true/);
  reader.control('share-registry-history-reset').click();
  assert.equal(historyTemplate.value, 'all');
  assert.equal(historySearch.value, '');
  assert.equal(historyList.children.length, history.entries.length);
  const clear = reader.control('share-registry-history-clear');
  clear.click();
  assert.match(reader.control('share-registry-history-status').textContent, /再次按“确认清空历史”/);
  view.body.querySelector('.source-card-share-registry-history').dispatch('keydown', { key: 'Escape' });
  assert.equal(JSON.parse(storage.get(historyKey)).entries.length, history.entries.length);
  clear.click();
  clear.click();
  assert.deepEqual(JSON.parse(storage.get(historyKey)).entries, []);

  const bob = trendDownloads({ localStorage });
  const bobBox = sourceRows(bob, ['private-share-source']);
  bob.api.update(bobBox, [{ id: 'private-share-source', group: '私有组' }], { user: 'bob' });
  assert.equal(bob.body.querySelector('[data-source-card-read="share-registry-history-list"]').children.length, 0);
});

test('filter management adds current visible presets while preserving hidden bulk selections', async () => {
  const { control, view } = await templateLibraryFixture([]);
  const savePreset = (nameValue, searchValue) => {
    control('search').value = searchValue;
    control('search').dispatch('input');
    control('filter-preset-name').value = nameValue;
    control('filter-preset-name').dispatch('input');
    control('filter-preset-save').click();
  };
  savePreset('日报', '日报');
  savePreset('周报', '周报');
  savePreset('月报', '月报');
  const bundleSearch = control('filter-preset-share-bundle-search');
  bundleSearch.value = '月';
  bundleSearch.dispatch('input');
  control('filter-preset-share-bundle-select-visible').click();
  const presetSearch = control('filter-preset-search');
  presetSearch.value = '日报';
  presetSearch.dispatch('input');
  const selectCurrentFilters = control('filter-preset-select-visible');
  assert.equal(selectCurrentFilters.disabled, false);
  selectCurrentFilters.click();
  assert.equal(view.body.querySelector('.source-card-filter-preset-share-bundle').open, true);
  assert.match(control('filter-preset-share-bundle-selection-status').textContent,
    /已选 2 套.*搜索隐藏项不会取消已选状态/);
  bundleSearch.value = '';
  bundleSearch.dispatch('input');
  const selectedNames = view.body.querySelector('.source-card-filter-preset-share-choices').querySelectorAll('input')
    .filter(input => input.checked).map(input => input.value).sort();
  assert.deepEqual(selectedNames, ['日报', '月报']);
  assert.match(control('filter-preset-bundle-status').textContent, /筛选隐藏的既有选择保留/);
});

test('share activity history exports only applied matches and redacts search text and private data', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-activity-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'private-activity-source', group: '私有活动组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  reader.control('share-template-create').click();
  reader.control('share-registry-name').value = '私有备注';
  reader.control('share-registry-name').dispatch('input');
  reader.control('share-registry-add').click();
  const search = reader.control('share-registry-history-search');
  search.value = '收录';
  search.dispatch('input');
  reader.control('share-registry-history-apply').click();
  const exportJson = reader.control('share-registry-history-export-json');
  assert.equal(exportJson.disabled, false, reader.control('share-registry-history-status').textContent);
  exportJson.click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.report-share-activity-history-export.v3');
  assert.equal(report.version, 3);
  assert.equal(report.filter.search_applied, true);
  assert.equal(report.filter.search_terms_exported, false);
  assert.equal(report.matched_events, 1);
  assert.deepEqual(report.summary, { action_counts: { collect: 1, rename: 0, copy: 0, preview: 0, deactivate: 0, activate: 0, group: 0, delete: 0 },
    source_counts: { sent: 1, received: 0 }, template_counts: { full: 1, summary: 0, risk: 0, changes: 0 },
    daily_counts: [{ date_utc: report.rows[0].at_utc.slice(0, 10), events: 1 }] });
  assert.deepEqual(report.rows.map(({ action, source }) => [action, source]), [['collect', 'sent']]);
  assert.ok(report.rows.every(row => Object.keys(row).sort().join(',') === 'action,at_utc,source,template'));
  assert.doesNotMatch(JSON.stringify(report), /收录|私有备注|alice|private-activity-source|私有活动组|subhub-report-template\.v1:/);
  reader.control('share-registry-history-export-csv').click();
  const csv = await view.files.at(-1).blob.text();
  assert.match(csv.replace(/^\ufeff/, ''), /^schema,version,filter_json,summary_json,retained_events,matched_events,action,source,template,at_utc/);
  assert.match(csv, /"collect","sent","full"/);
  assert.doesNotMatch(csv, /收录|私有备注|alice|private-activity-source|私有活动组|subhub-report-template\.v1:/);

  search.value = '收录 私有查询词';
  reader.control('share-registry-history-match').value = 'any';
  reader.control('share-registry-history-apply').click();
  const granularity = reader.control('share-registry-history-export-granularity');
  granularity.value = 'daily';
  granularity.dispatch('change');
  reader.control('share-registry-history-export-json').click();
  const daily = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(daily.schema, 'subhub.report-share-activity-history-export.v4');
  assert.equal(daily.version, 4);
  assert.equal(daily.granularity, 'daily');
  assert.equal(daily.matched_events, 1);
  assert.deepEqual(daily.rows, [{ date_utc: daily.summary.daily_counts[0].date_utc, events: 1,
    action_counts: { collect: 1, rename: 0, copy: 0, preview: 0, deactivate: 0, activate: 0, group: 0, delete: 0 },
    source_counts: { sent: 1, received: 0 }, template_counts: { full: 1, summary: 0, risk: 0, changes: 0 } }]);
  assert.doesNotMatch(JSON.stringify(daily), /T\d{2}:\d{2}|私有查询词|私有备注|alice|private-activity-source|私有活动组/);
  reader.control('share-registry-history-export-csv').click();
  const dailyCsv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(dailyCsv, /^schema,version,granularity,filter_json,summary_json,retained_events,matched_events,date_utc,events,action_counts_json,source_counts_json,template_counts_json/);
  assert.doesNotMatch(dailyCsv, /at_utc|T\d{2}:\d{2}|私有查询词|私有备注|alice|private-activity-source/);

  granularity.value = 'categories';
  granularity.dispatch('change');
  reader.control('share-registry-history-export-json').click();
  const categories = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(categories.granularity, 'categories');
  assert.equal(categories.rows.find(row => row.dimension === 'action' && row.category === 'collect').events, 1);
  assert.equal(categories.rows.find(row => row.dimension === 'source' && row.category === 'sent').events, 1);
  assert.equal(categories.rows.find(row => row.dimension === 'template' && row.category === 'full').events, 1);
  assert.ok(categories.rows.every(row => !Object.hasOwn(row, 'at_utc')));
  assert.doesNotMatch(JSON.stringify(categories), /T\d{2}:\d{2}|私有查询词|私有备注|alice|private-activity-source|私有活动组/);
});

test('share activity quick UTC windows stay draft until apply and sort exports consistently', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  storage.set('subhub.report-share-registry.v1.events.11ht1wn', JSON.stringify({
    schema: 'subhub.report-share-event-history.v1', entries: [
      { action: 'collect', source: 'sent', template: 'full', at_utc: '2026-12-01T08:00:00.000Z' },
      { action: 'copy', source: 'received', template: 'risk', at_utc: '2026-12-10T08:00:00.000Z' },
      { action: 'preview', source: 'sent', template: 'summary', at_utc: '2026-12-15T08:00:00.000Z' },
    ],
  }));
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['activity-window-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'activity-window-source', group: '私有组' }], { user: 'alice' });
  const rows = reader.control('share-registry-history-list');
  assert.equal(reader.control('share-registry-history-daily-rows').children.length, 3);
  const window = reader.control('share-registry-history-window');
  window.value = '7';
  window.dispatch('change');
  assert.equal(reader.control('share-registry-history-from').value, '2026-12-09');
  assert.equal(reader.control('share-registry-history-to').value, '2026-12-15');
  assert.equal(rows.children.length, 3);
  assert.match(reader.control('share-registry-history-status').textContent, /点击“应用历史筛选”后生效/);
  reader.control('share-registry-history-apply').click();
  assert.equal(rows.children.length, 2);
  const sort = reader.control('share-registry-history-sort');
  sort.value = 'oldest';
  sort.dispatch('change');
  reader.control('share-registry-history-apply').click();
  assert.match(rows.children[0].textContent, /2026-12-10 08:00/);
  assert.match(rows.children[1].textContent, /2026-12-15 08:00/);
  reader.control('share-registry-history-export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.report-share-activity-history-export.v3');
  assert.equal(report.filter.sort, 'oldest');
  assert.deepEqual(report.rows.map(row => row.at_utc), ['2026-12-10T08:00:00.000Z', '2026-12-15T08:00:00.000Z']);
  assert.doesNotMatch(JSON.stringify(report), /activity-window-source|私有组|alice/);
  const dailyFilter = reader.control('share-registry-history-daily-filter');
  assert.equal(dailyFilter.dataset.utcDate, '2026-12-10');
  dailyFilter.click();
  assert.equal(reader.control('share-registry-history-from').value, '2026-12-10');
  assert.equal(reader.control('share-registry-history-to').value, '2026-12-10');
  assert.equal(rows.children.length, 2);
  const search = reader.control('share-registry-history-search');
  const match = reader.control('share-registry-history-match');
  search.value = '复制 不存在';
  match.value = 'any';
  reader.control('share-registry-history-apply').click();
  assert.equal(rows.children.length, 1);
  assert.match(reader.control('share-registry-history-status').textContent, /查找词匹配任一项/);
  assert.match(reader.control('share-registry-history-daily-summary').textContent, /1 个有命中活动的 UTC 日期 · 1 条/);
  reader.control('share-registry-history-export-json').click();
  const anyWordReport = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(anyWordReport.filter.match_mode, 'any');
  assert.equal(anyWordReport.matched_events, 1);
});

test('share activity adjacent windows use UTC inclusive day boundaries and mark capacity truncation', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const userKey = '11ht1wn';
  const eventKey = `subhub.report-share-registry.v1.events.${userKey}`;
  const events = [
    { action: 'collect', source: 'sent', template: 'full', at_utc: '2026-12-02T23:59:59.999Z' },
    { action: 'collect', source: 'sent', template: 'full', at_utc: '2026-12-03T00:00:00.000Z' },
    { action: 'copy', source: 'received', template: 'risk', at_utc: '2026-12-09T23:59:59.999Z' },
    { action: 'preview', source: 'sent', template: 'summary', at_utc: '2026-12-10T00:00:00.000Z' },
    { action: 'delete', source: 'received', template: 'risk', at_utc: '2026-12-16T23:59:59.999Z' },
  ];
  storage.set(eventKey, JSON.stringify({ schema: 'subhub.report-share-event-history.v1', entries: events.slice(1) }));
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['activity-period-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'activity-period-source', group: '私有组' }], { user: 'alice' });
  reader.control('share-template-create').click();
  const registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  const summary = control('history-period-summary');
  assert.match(summary.textContent, /锚点 2026-12-16 UTC · 最近 7 日 2026-12-10 至 2026-12-16（2 条） · 前一 7 日 2026-12-03 至 2026-12-09（2 条）/);
  assert.match(control('history-period-rows').textContent, /动作 · 收录：最近 0 \/ 前期 1 条本机留存（差 -1）/);
  const window = control('history-period-window');
  window.value = '30';
  window.dispatch('change');
  assert.match(summary.textContent, /最近 30 日 2026-11-17 至 2026-12-16（4 条） · 前一 30 日 2026-10-18 至 2026-11-16（0 条）/);
  assert.match(summary.textContent, /不代表远端送达、打开或使用次数/);
  assert.doesNotMatch(control('history-period-rows').textContent, /私有组|alice|activity-period-source/);

  const clipped = Array.from({ length: 30 }, (_, index) => ({ action: 'copy', source: 'sent', template: 'full',
    at_utc: new Date(Date.parse('2026-12-15T00:00:00.000Z') + index * 60000).toISOString() }));
  storage.set(eventKey, JSON.stringify({ schema: 'subhub.report-share-event-history.v1', entries: clipped }));
  control('history-refresh').click();
  window.value = '7';
  window.dispatch('change');
  assert.match(summary.textContent, /容量已触及两个窗口/);
  assert.match(control('history-period-rows').textContent, /差 不可完整对照/);
});

test('share activity window capacity boundary does not mark an exact UTC start as clipped', () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const eventKey = 'subhub.report-share-registry.v1.events.11ht1wn';
  const eventsFrom = start => Array.from({ length: 30 }, (_, index) => ({ action: 'copy', source: 'sent', template: 'full',
    at_utc: new Date(index === 29 ? Date.parse('2026-12-16T12:00:00.000Z') : start + index * 60000).toISOString() }));
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['activity-capacity-boundary-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'activity-capacity-boundary-source', group: '私有组' }], { user: 'alice' });
  reader.control('share-template-create').click();
  const registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  const window = control('history-period-window');
  const refreshWith = start => {
    storage.set(eventKey, JSON.stringify({ schema: 'subhub.report-share-event-history.v1', entries: eventsFrom(Date.parse(start)) }));
    control('history-refresh').click();
  };
  refreshWith('2026-12-10T00:00:00.000Z');
  assert.match(control('history-period-summary').textContent, /容量已触及前一窗口/);
  assert.doesNotMatch(control('history-period-summary').textContent, /已触及当前窗口/);
  refreshWith('2026-12-03T00:00:00.000Z');
  assert.doesNotMatch(control('history-period-summary').textContent, /容量已触及/);
  refreshWith('2026-12-03T00:00:00.001Z');
  assert.match(control('history-period-summary').textContent, /容量已触及前一窗口/);
  window.value = '30';
  window.dispatch('change');
  assert.match(control('history-period-summary').textContent, /容量已触及两个窗口/);
});

test('share registry groups support confirmed cross-filter organization and reusable local views', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const accountKey = user => {
    let hash = 2166136261;
    for (let index = 0; index < user.length; index++) {
      hash ^= user.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['private-group-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'private-group-source', group: '私有组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  reader.control('share-template-create').click();
  for (const label of ['第一份', '第二份']) {
    reader.control('share-registry-name').value = label;
    reader.control('share-registry-name').dispatch('input');
    reader.control('share-registry-add').click();
  }
  const registry = view.body.querySelector('.source-card-share-registry');
  const choices = reader.control('share-registry-choices');
  const registryKey = `subhub.report-share-registry.v1.${accountKey('alice')}`;
  assert.equal(JSON.parse(storage.get(registryKey)).entries.length, 2);
  const first = choices.querySelectorAll('input')[0];
  first.checked = true;
  first.dispatch('change');
  const groupName = reader.control('share-registry-group-name');
  groupName.value = '季度分析';
  groupName.dispatch('input');
  const assign = reader.control('share-registry-group-assign');
  assign.click();
  assert.match(assign.textContent, /确认分组整理/);
  assign.click();
  const stored = JSON.parse(storage.get(registryKey));
  assert.equal(stored.entries[0].group, '季度分析');
  assert.equal(stored.entries[1].group, undefined);
  const groupFilter = reader.control('share-registry-group-filter');
  groupFilter.value = '季度分析';
  groupFilter.dispatch('change');
  assert.equal(choices.querySelectorAll('input').length, 1);
  assert.equal(choices.querySelectorAll('input')[0].value, '第一份');
  const viewName = reader.control('share-registry-filter-view-name');
  viewName.value = '季度视图';
  viewName.dispatch('input');
  reader.control('share-registry-filter-view-save').click();
  const viewKey = `${registryKey}.filter-views.v1`;
  const savedView = JSON.parse(storage.get(viewKey)).entries[0];
  assert.equal(savedView.filters.group, '季度分析');
  groupFilter.value = 'all';
  groupFilter.dispatch('change');
  reader.control('share-registry-filter-view-picker').value = '季度视图';
  reader.control('share-registry-filter-view-picker').dispatch('change');
  reader.control('share-registry-filter-view-apply').click();
  assert.equal(groupFilter.value, '季度分析');
  assert.equal(choices.querySelectorAll('input').length, 1);
  groupFilter.value = 'all';
  groupFilter.dispatch('change');
  const removeGroup = reader.control('share-registry-group-clear');
  removeGroup.click();
  assert.match(removeGroup.textContent, /确认移出分组/);
  removeGroup.click();
  assert.equal(JSON.parse(storage.get(registryKey)).entries[0].group, undefined);
  assert.match(registry.textContent, /分组整理/);
  const activity = JSON.parse(storage.get(`subhub.report-share-registry.v1.events.${accountKey('alice')}`));
  assert.ok(activity.entries.some(entry => entry.action === 'group'));

  const storedRegistry = JSON.parse(storage.get(registryKey));
  storedRegistry.entries[0].unrecognized = 'must remain protected';
  const invalidRegistry = JSON.stringify(storedRegistry);
  storage.set(registryKey, invalidRegistry);
  reader.control('share-registry-refresh').click();
  assert.match(reader.control('share-registry-status').textContent, /本机分享码库不可用/);
  assert.equal(storage.get(registryKey), invalidRegistry);
});

test('health history export presets preview, restore compound filters and stay account-local', () => {
  const entry = savedHealthEntry('敏感历史名', '2026-12-15T00:00:00.000Z', [evaluatedHealthGroup]);
  const { control, storage, historyKey } = healthManagementFixture([entry]);
  const name = control('share-template-comparison-history-export-filter-preset-name');
  name.value = '高健康率日报';
  name.dispatch('input');
  control('comparison-history-export-minimum-health').value = '90';
  control('comparison-history-export-granularity').value = 'daily';
  control('share-template-comparison-history-export-filter-preset-save').click();
  assert.match(control('share-template-comparison-history-export-filter-preset-status').textContent, /已保存/);
  const stored = JSON.parse(storage.get(`${historyKey}.export-filter-presets.v1`));
  assert.equal(stored.entries[0].values.minimumHealth, '90');
  assert.equal(stored.entries[0].values.granularity, 'daily');
  control('comparison-history-export-minimum-health').value = '';
  control('comparison-history-export-granularity').value = 'group';
  const picker = control('share-template-comparison-history-export-filter-preset');
  picker.value = '高健康率日报';
  picker.dispatch('change');
  control('share-template-comparison-history-export-filter-preset-preview').click();
  assert.match(control('share-template-comparison-history-export-filter-preset-preview-result').textContent,
    /健康率 · 不限–不限% → 90–不限%/);
  control('share-template-comparison-history-export-filter-preset-apply').click();
  assert.equal(control('comparison-history-export-minimum-health').value, '90');
  assert.equal(control('comparison-history-export-granularity').value, 'daily');
  assert.equal(control('comparison-history-export-json').disabled, false);
  assert.doesNotMatch(JSON.stringify(stored), /敏感历史名|alice|private/);
});

test('share registry analytics exports UTC retained-date trends for the exact filtered subset', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['share-trend-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'share-trend-source', group: '私有组' }], { user: 'alice' });
  view.button('json').click();
  await reader.read(view.files[0].blob);
  reader.control('share-template-create').click();
  const code = reader.control('share-template-code').value;
  const key = 'subhub.report-share-registry.v1.11ht1wn';
  const templateCodes = new Map();
  for (const template of ['full', 'risk', 'summary']) {
    reader.control('report-template').value = template;
    reader.control('report-template').dispatch('change');
    reader.control('share-template-create').click();
    templateCodes.set(template, reader.control('share-template-code').value);
  }
  const entries = [
    { name: '秘密甲', template: 'full', source: 'sent', inactive: false, saved_at_utc: '2026-12-01T01:00:00.000Z' },
    { name: '秘密乙', template: 'risk', source: 'received', inactive: true, saved_at_utc: '2026-12-02T02:00:00.000Z' },
    { name: '秘密丙', template: 'summary', source: 'sent', inactive: false, saved_at_utc: '2026-12-02T20:00:00.000Z' },
    { name: '秘密丁', template: 'full', source: 'sent', inactive: true, saved_at_utc: '2026-12-03T03:00:00.000Z' },
  ].map(({ template, ...entry }) => ({ ...entry, code: templateCodes.get(template) }));
  entries[0].group = '季度归档';
  storage.set(key, JSON.stringify({ schema: 'subhub.report-share-registry.v1', entries }));
  reader.control('share-registry-refresh').click();
  const registry = view.body.querySelector('.source-card-share-registry');
  const control = kind => registry.querySelector(`[data-source-card-read="share-registry-${kind}"]`);
  control('distribution-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.report-share-registry-distribution.v4');
  assert.deepEqual(report.daily_summary, { retained_dates: 3, from_date_utc: '2026-12-01', to_date_utc: '2026-12-03',
    included_entries: 4, peak_per_retained_date: 2, peak_dates_utc: ['2026-12-02'],
    average_per_retained_date: 1.33, missing_dates_omitted: true });
  assert.deepEqual(report.daily_rows.map(({ date_utc, full, summary, risk, sent, received, active, inactive, total }) =>
    ({ date_utc, full, summary, risk, sent, received, active, inactive, total })), [
    { date_utc: '2026-12-01', full: 1, summary: 0, risk: 0, sent: 1, received: 0, active: 1, inactive: 0, total: 1 },
    { date_utc: '2026-12-02', full: 0, summary: 1, risk: 1, sent: 1, received: 1, active: 1, inactive: 1, total: 2 },
    { date_utc: '2026-12-03', full: 1, summary: 0, risk: 0, sent: 1, received: 0, active: 0, inactive: 1, total: 1 },
  ]);
  assert.deepEqual(report.daily_rows.map(({ date_utc, previous_retained_date_utc, change_from_previous_retained_date }) =>
    ({ date_utc, previous_retained_date_utc, change_from_previous_retained_date })), [
    { date_utc: '2026-12-01', previous_retained_date_utc: null, change_from_previous_retained_date: null },
    { date_utc: '2026-12-02', previous_retained_date_utc: '2026-12-01', change_from_previous_retained_date: 1 },
    { date_utc: '2026-12-03', previous_retained_date_utc: '2026-12-02', change_from_previous_retained_date: -1 },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /秘密|私有组|alice|subhub-report-template\.v1:/);
  const groupFilter = control('group-filter');
  groupFilter.value = '季度归档';
  groupFilter.dispatch('change');
  control('distribution-json').click();
  const grouped = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(grouped.filters_applied, true);
  assert.equal(grouped.filtered_entries, 1);
  assert.doesNotMatch(JSON.stringify(grouped), /季度归档/);
  groupFilter.value = 'all';
  groupFilter.dispatch('change');
  const stateFilter = control('state-filter');
  stateFilter.value = 'inactive';
  stateFilter.dispatch('change');
  control('distribution-json').click();
  const inactive = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(inactive.daily_rows.map(row => [row.date_utc, row.total]), [['2026-12-02', 1], ['2026-12-03', 1]]);
  control('distribution-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^schema,version,scope,filtered_entries,retained_entries,filters_applied,selected_scope,counts_only,daily_summary_json,row_type,/);
  assert.match(csv, /daily_retention.*2026-12-02/);
  assert.doesNotMatch(csv, /秘密|private-source|alice|subhub-report-template\.v1:/);
  assert.match(control('distribution-trend-summary').textContent, /2 个有留存日期.*峰值 1 份/);
  const firstDate = control('distribution-day');
  assert.equal(firstDate.dataset.utcDate, '2026-12-02');
  firstDate.click();
  assert.equal(control('from-date').value, '2026-12-02');
  assert.equal(control('to-date').value, '2026-12-02');
  assert.match(control('status').textContent, /已将分享码列表下钻到 2026-12-02 UTC/);
});

test('history management filters dates, coverage and names while retaining hidden selections safely', () => {
  const pending = { group: '待评估组', group_type: '自动', status: '待评估',
    current: { status: '待评估', healthy_sources: 0, assessed_sources: 0, unknown_sources: 1, health_percent: null } };
  const missing = { group: '缺测组', group_type: '自动', status: '缺测', current: null };
  const first = savedHealthEntry('日报Alpha', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]);
  first.current.observed_at_utc = '2026-12-01T00:00:00.000Z';
  first.file.observed_at_utc = first.current.observed_at_utc;
  const second = savedHealthEntry('风险Beta', '2026-12-11T00:00:00.000Z', [pending]);
  second.template = 'risk';
  second.current.observed_at_utc = null;
  second.file.observed_at_utc = null;
  const third = savedHealthEntry('周报Gamma', '2026-12-12T00:00:00.000Z', [missing]);
  third.template = 'summary';
  const { control, view } = healthManagementFixture([first, second, third]);
  const history = view.body.querySelector('.source-card-comparison-history');
  const choices = control('comparison-history-manage-choices');
  const visibleNames = () => choices.querySelectorAll('input').map(input => input.value);
  const filterSummary = control('comparison-history-manage-filter-summary');
  const dateBasis = control('comparison-history-manage-date-basis');
  dateBasis.value = 'observed_at_utc';
  dateBasis.dispatch('change');
  control('comparison-history-manage-from').value = '2026-12-01';
  control('comparison-history-manage-to').value = '2026-12-01';
  control('comparison-history-manage-to').dispatch('change');
  assert.deepEqual(visibleNames(), ['日报Alpha']);
  assert.match(filterSummary.textContent, /1\/3 份.*1 份观察时间未知/);
  control('comparison-history-manage-select-all').click();
  assert.match(control('comparison-history-manage-status').textContent, /筛选隐藏的既有选择保留/);
  const search = control('comparison-history-manage-search');
  search.value = '日报';
  search.dispatch('input');
  assert.deepEqual(visibleNames(), ['日报Alpha']);
  control('comparison-history-manage-coverage').value = 'unobserved';
  control('comparison-history-manage-coverage').dispatch('change');
  assert.deepEqual(visibleNames(), []);
  assert.match(filterSummary.textContent, /显示 0\/3/);
  control('comparison-history-manage-clear-filters').click();
  assert.deepEqual(visibleNames().sort(), ['日报Alpha', '周报Gamma', '风险Beta'].sort());
  assert.equal(choices.querySelectorAll('input').filter(input => input.checked).length, 1);
  const groupStatus = control('comparison-history-manage-group-status');
  groupStatus.value = '已评估';
  groupStatus.dispatch('change');
  assert.deepEqual(visibleNames(), ['日报Alpha']);
  const minimumHealth = control('comparison-history-manage-minimum-health');
  minimumHealth.value = '101';
  minimumHealth.dispatch('input');
  assert.equal(visibleNames().length, 0);
  assert.equal(minimumHealth.getAttribute('aria-invalid'), 'true');
  minimumHealth.value = '100';
  control('comparison-history-manage-maximum-health').value = '100';
  control('comparison-history-manage-maximum-health').dispatch('input');
  assert.deepEqual(visibleNames(), ['日报Alpha']);
  assert.match(filterSummary.textContent, /组健康率 100–100%/);
  control('comparison-history-manage-clear-filters').click();
  assert.deepEqual(visibleNames().sort(), ['日报Alpha', '周报Gamma', '风险Beta'].sort());
  const from = control('comparison-history-manage-from');
  const to = control('comparison-history-manage-to');
  from.value = '2026-12-13';
  to.value = '2026-12-01';
  to.dispatch('change');
  assert.equal(visibleNames().length, 0);
  assert.match(from.getAttribute('aria-invalid'), /true/);
  assert.equal(control('comparison-history-manage-select-all').disabled, true);
  assert.equal(control('comparison-history-manage-delete').disabled, true);
  control('comparison-history-manage-clear-filters').click();
  assert.equal(control('comparison-history-manage-search').value, '');
  assert.deepEqual(visibleNames().sort(), ['日报Alpha', '周报Gamma', '风险Beta'].sort());
  const filterPreset = kind => history.querySelector(`[data-source-card-read="share-template-comparison-history-manage-filter-preset${kind ? `-${kind}` : ''}"]`);
  search.value = '风险';
  search.dispatch('input');
  control('comparison-history-manage-template').value = 'risk';
  control('comparison-history-manage-template').dispatch('change');
  filterPreset('name').value = '风险日期视图';
  filterPreset('name').dispatch('input');
  filterPreset('save').click();
  assert.match(filterPreset('status').textContent, /已保存/);
  control('comparison-history-manage-clear-filters').click();
  filterPreset('').value = '风险日期视图';
  filterPreset('').dispatch('change');
  filterPreset('preview').click();
  assert.match(filterPreset('preview-result').textContent, /名称\/组查找.*含本机搜索词.*模板 · 全部模板 → 仅风险/);
  filterPreset('apply').click();
  assert.equal(search.value, '风险');
  assert.equal(control('comparison-history-manage-template').value, 'risk');
  assert.deepEqual(visibleNames(), ['风险Beta']);
});

test('history management inverts only visible selections and restores them on a second invert', () => {
  const entries = [
    savedHealthEntry('alpha', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]),
    savedHealthEntry('beta', '2026-12-11T00:00:00.000Z', [evaluatedHealthGroup]),
    savedHealthEntry('gamma', '2026-12-12T00:00:00.000Z', [evaluatedHealthGroup]),
  ];
  const { control } = healthManagementFixture(entries);
  const choices = control('comparison-history-manage-choices');
  const picked = () => choices.querySelectorAll('input').filter(input => input.checked).map(input => input.value);
  const search = control('comparison-history-manage-search');
  const invert = control('comparison-history-manage-invert');
  control('comparison-history-manage-select-all').click();
  search.value = 'alpha';
  search.dispatch('input');
  assert.deepEqual(picked(), ['alpha']);
  invert.click();
  assert.deepEqual(picked(), []);
  assert.match(control('comparison-history-manage-filter-summary').textContent, /已选择 2 份（可见 0、筛选隐藏 2）/);
  assert.match(control('comparison-history-manage-status').textContent, /筛选隐藏的选择保持不变/);
  invert.click();
  assert.deepEqual(picked(), ['alpha']);
  assert.match(control('comparison-history-manage-filter-summary').textContent, /已选择 3 份（可见 1、筛选隐藏 2）/);
  const from = control('comparison-history-manage-from');
  const to = control('comparison-history-manage-to');
  from.value = '2026-12-13';
  to.value = '2026-12-01';
  to.dispatch('change');
  assert.equal(invert.disabled, true);
  assert.deepEqual(picked(), []);
  control('comparison-history-manage-clear-filters').click();
  assert.deepEqual(picked().sort(), ['alpha', 'beta', 'gamma']);
});

test('comparison history deletion undo restores only an unchanged local snapshot', () => {
  const entries = [
    savedHealthEntry('撤销甲', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]),
    savedHealthEntry('撤销乙', '2026-12-11T00:00:00.000Z', [evaluatedHealthGroup]),
  ];
  const { control, storage, writes, historyKey } = healthManagementFixture(entries);
  const original = storage.get(historyKey);
  const manage = kind => control(`comparison-history-manage-${kind}`);
  manage('select-all').click();
  manage('delete').click();
  assert.match(manage('status').textContent, /再次确认/);
  manage('delete').click();
  assert.deepEqual(JSON.parse(storage.get(historyKey)).entries, []);
  assert.equal(manage('undo').disabled, false);
  assert.match(manage('undo').textContent, /撤销最近删除（2 份）/);
  manage('undo').click();
  assert.match(manage('status').textContent, /将恢复最近一次成功删除的 2 份历史/);
  assert.equal(manage('undo-cancel').hidden, false);
  manage('undo').click();
  assert.equal(storage.get(historyKey), original);
  assert.deepEqual(JSON.parse(storage.get(historyKey)).entries.map(entry => entry.name), ['撤销甲', '撤销乙']);
  assert.equal(manage('undo').disabled, true);
  assert.equal(writes.length, 2);

  manage('select-all').click();
  manage('delete').click();
  manage('delete').click();
  const deletedSnapshot = storage.get(historyKey);
  manage('undo').click();
  const externalSnapshot = JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: [entries[0]] });
  storage.set(historyKey, externalSnapshot);
  manage('undo').click();
  assert.equal(storage.get(historyKey), externalSnapshot);
  assert.match(manage('status').textContent, /其他标签页或操作更改.*撤销记录已作废/);
  assert.notEqual(storage.get(historyKey), original);
  assert.notEqual(deletedSnapshot, externalSnapshot);
});

test('history bulk-delete confirmation lists visible and cross-filter hidden records before exact deletion', () => {
  const entries = [
    savedHealthEntry('留存甲', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]),
    savedHealthEntry('留存乙', '2026-12-11T00:00:00.000Z', [evaluatedHealthGroup]),
    savedHealthEntry('留存丙', '2026-12-12T00:00:00.000Z', [evaluatedHealthGroup]),
  ];
  const { control, storage, historyKey } = healthManagementFixture(entries);
  const manage = kind => control(`comparison-history-manage-${kind}`);
  const original = storage.get(historyKey);
  manage('select-all').click();
  manage('search').value = '留存甲';
  manage('search').dispatch('input');
  manage('delete').click();

  const preview = manage('delete-preview');
  assert.equal(preview.hidden, false);
  assert.match(preview.textContent, /再次确认删除 3 份本机历史/);
  assert.match(preview.textContent, /被当前筛选隐藏的选择也会删除/);
  assert.match(preview.textContent, /留存乙.*当前筛选隐藏，仍会删除/);
  assert.equal(preview.querySelectorAll('li').length, 3);
  assert.equal(storage.get(historyKey), original);
  manage('cancel').click();
  assert.equal(preview.hidden, true);
  assert.equal(storage.get(historyKey), original, 'cancel keeps every original entry');

  manage('delete').click();
  manage('delete').click();
  assert.deepEqual(JSON.parse(storage.get(historyKey)).entries, []);
  assert.equal(preview.hidden, true);
  assert.match(manage('status').textContent, /已批量删除所选历史/);
});

test('history management exports summaries for all cross-filter selected records without group details', async () => {
  const first = savedHealthEntry('历史Alpha', '2026-12-10T00:00:00.000Z', [evaluatedHealthGroup]);
  const second = savedHealthEntry('历史Beta', '2026-12-11T00:00:00.000Z', [evaluatedHealthGroup]);
  second.groups[0].group = '不能导出的私有组';
  const { view, control } = healthManagementFixture([first, second]);
  const dateWindow = control('comparison-history-manage-date-window');
  dateWindow.value = '7';
  dateWindow.dispatch('change');
  assert.equal(control('comparison-history-manage-from').value, '2026-12-05');
  assert.equal(control('comparison-history-manage-to').value, '2026-12-11');
  control('comparison-history-manage-select-all').click();
  const search = control('comparison-history-manage-search');
  search.value = 'Alpha';
  search.dispatch('input');
  assert.match(control('comparison-history-manage-filter-summary').textContent, /已选择 2 份（可见 1、筛选隐藏 1）/);
  control('comparison-history-manage-export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.report-comparison-history-selected-summary.v1');
  assert.equal(report.selected_entries, 2);
  assert.equal(report.hidden_selections_included, true);
  assert.deepEqual(report.records.map(row => row.name), ['历史Alpha', '历史Beta']);
  assert.ok(report.records.every(row => row.group_coverage_percent === 100 && row.evaluated_groups === 1));
  assert.doesNotMatch(JSON.stringify(report), /不能导出的私有组|management-private-source|alice/);
  control('comparison-history-manage-export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^schema,version,scope,selected_entries,retained_entries,hidden_selections_included,name,template,/);
  assert.match(csv, /历史Alpha/);
  assert.match(csv, /历史Beta/);
  assert.doesNotMatch(csv, /不能导出的私有组|management-private-source/);
});

test('history difference export sorts selected records, protects template boundaries and marks unknown deltas', async () => {
  const evaluated = (healthy, assessed, unknown = 0) => ({ group: '不可导出的组', group_type: '自动', status: '已评估',
    current: { status: '已评估', healthy_sources: healthy, assessed_sources: assessed, unknown_sources: unknown,
      health_percent: Math.round(healthy * 100 / assessed) } });
  const early = savedHealthEntry('=早期', '2026-12-10T00:00:00.000Z', [evaluated(1, 1)]);
  early.template = 'risk';
  early.current.observed_at_utc = null;
  early.file.observed_at_utc = null;
  const firstTie = savedHealthEntry('同日甲', '2026-12-11T00:00:00.000Z', [evaluated(1, 2)], 1);
  const secondTie = savedHealthEntry('同日乙', '2026-12-11T00:00:00.000Z', [evaluated(2, 2)]);
  const latest = savedHealthEntry('最新不可算', '2026-12-12T00:00:00.000Z', []);
  const { view, control, historyKey, storage } = healthManagementFixture([latest, early, firstTie, secondTie]);
  const manage = kind => control(`comparison-history-manage-${kind}`);
  manage('select-all').click();
  manage('search').value = '=早期';
  manage('search').dispatch('input');
  assert.match(manage('filter-summary').textContent, /已选择 4 份（可见 1、筛选隐藏 3）/);
  assert.equal(manage('diff-export-json').disabled, false);
  manage('diff-export-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.report-comparison-history-selected-deltas.v1');
  assert.equal(report.scope, 'adjacent_explicitly_selected_local_history');
  assert.equal(report.hidden_selections_included, true);
  assert.deepEqual(report.records.map(row => [row.previous.name, row.current.name]), [
    ['=早期', '同日甲'], ['同日甲', '同日乙'], ['同日乙', '最新不可算'],
  ]);
  assert.equal(report.records[0].comparable, false);
  assert.equal(report.records[0].changes.group_coverage_percent.delta, null);
  assert.equal(report.records[0].changes.group_coverage_percent.unavailable_reason, '模板不同，指标语义不可直接比较');
  assert.equal(report.records[1].comparable, true);
  assert.equal(report.records[1].changes.group_coverage_percent.delta, 50);
  assert.equal(report.records[2].changes.group_coverage_percent.delta_available, false);
  assert.equal(report.records[2].changes.group_coverage_percent.unavailable_reason, '至少一侧不可计算或超出安全整数范围');
  assert.equal(report.records[0].previous.observed_at_utc, null);
  assert.match(report.continuity, /不代表连续观测/);
  assert.doesNotMatch(JSON.stringify(report), /不可导出的组|alice|management-private-source/);
  manage('diff-export-csv').click();
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^schema,version,scope,selected_entries,comparison_index,date_basis,previous_name,current_name,/);
  assert.match(csv, /模板不同，指标语义不可直接比较/);
  assert.match(csv, /"'=早期"/);
  assert.doesNotMatch(csv, /不可导出的组|management-private-source/);
  const fileCount = view.files.length;
  storage.set(historyKey, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: [early] }));
  manage('diff-export-json').click();
  assert.equal(view.files.length, fileCount);
  assert.match(manage('status').textContent, /本机历史已变化或不可用/);
});

test('template retention trend exports adjacent equal UTC periods with zero-baseline safeguards', async () => {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const key = 'subhub.group-health-comparison-history.v1.11ht1wn';
  const entries = [
    ['历史全一', 'full', '2026-12-05T00:00:00.000Z'],
    ['历史险一', 'risk', '2026-12-08T00:00:00.000Z'],
    ['当前全一', 'full', '2026-12-12T00:00:00.000Z'],
    ['当前全二', 'full', '2026-12-14T00:00:00.000Z'],
    ['当前摘要', 'summary', '2026-12-16T00:00:00.000Z'],
  ].map(([name, template, at], index) => savedHealthEntry(name, at, [evaluatedHealthGroup], 0));
  entries.forEach((entry, index) => {
    entry.template = ['full', 'risk', 'full', 'full', 'summary'][index];
  });
  storage.set(key, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries }));
  const view = trendDownloads({ localStorage });
  const box = sourceRows(view, ['trend-period-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'trend-period-source', group: '运营' }], { user: 'alice' });
  const trendStatus = reader.control('template-trend-status');
  assert.match(trendStatus.textContent, /相邻等长周期.*变化 \+1 份（\+50%）.*缺失留存日不补零/);
  reader.control('template-trend-json').click();
  const data = JSON.parse(await view.files.at(-1).blob.text());
  assert.equal(data.schema, 'subhub.report-template-retention-trend.v4');
  assert.equal(data.version, 4);
  assert.deepEqual(data.period_comparison.previous, {
    from_date_utc: '2026-12-03', to_date_utc: '2026-12-09', retained_snapshots: 2, retained_dates: 2,
    dates_without_retained_snapshots: 5, template_counts: { full: 1, summary: 0, risk: 1, changes: 0 },
    template_share_percentages: { full: 50, summary: 0, risk: 50, changes: 0 }, total: 2,
  });
  assert.deepEqual(data.period_comparison.current, {
    from_date_utc: '2026-12-10', to_date_utc: '2026-12-16', retained_snapshots: 3, retained_dates: 3,
    dates_without_retained_snapshots: 4, template_counts: { full: 2, summary: 1, risk: 0, changes: 0 },
    template_share_percentages: { full: 66.67, summary: 33.33, risk: 0, changes: 0 }, total: 3,
  });
  assert.deepEqual(data.period_comparison.changes, { total: 1, percentage: 50,
    template_counts: { full: 1, summary: 1, risk: -1, changes: 0 },
    template_percentage_changes: { full: 100, summary: null, risk: -100, changes: null },
    template_share_percentage_point_changes: { full: 16.67, summary: 33.33, risk: -50, changes: 0 } });
  assert.equal(data.series_summary.calendar_days, 7);
  assert.equal(data.series_summary.latest_rolling_window_days, 7);
  assert.equal(data.series_summary.latest_rolling_7_day_average, 0.43);
  assert.equal(data.series_summary.included_snapshots, 3);
  assert.doesNotMatch(JSON.stringify(data), /历史全一|当前摘要|运营|alice|trend-period-source/);
  reader.control('template-trend-csv').click();
  assert.match(trendStatus.textContent, /最近 7 日滚动均值 0\.43/);
  const csv = (await view.files.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csv, /^template,window_days,series_summary_json,date_utc,full,summary,risk,changes,total,rolling_window_days,rolling_7_day_average,/);
  assert.match(csv, /previous_template_share_percentages_json/);
  assert.match(csv, /template_share_percentage_point_changes_json/);
  assert.match(csv, /"2026-12-03","2026-12-09",2,2,5,"\{""full"":1/);
  assert.doesNotMatch(csv, /历史全一|当前摘要|alice|trend-period-source/);
});

test('template retention trend leaves percentage shares null when either period has no denominator', async () => {
  const storage = new Map();
  const key = 'subhub.group-health-comparison-history.v1.11ht1wn';
  const entry = savedHealthEntry('近期', '2026-12-16T00:00:00.000Z', [evaluatedHealthGroup], 0);
  storage.set(key, JSON.stringify({ schema: 'subhub.group-health-comparison-history.v1', entries: [entry] }));
  const view = trendDownloads({ localStorage: {
    getItem: keyValue => storage.get(keyValue) ?? null,
    setItem: (keyValue, value) => storage.set(keyValue, value),
  } });
  const box = sourceRows(view, ['trend-zero-share-source']);
  const reader = trendReader(view);
  view.api.update(box, [{ id: 'trend-zero-share-source', group: '运营' }], { user: 'alice' });
  assert.match(reader.control('template-trend-status').textContent, /模板份额.*不可计算/);
  reader.control('template-trend-json').click();
  const report = JSON.parse(await view.files.at(-1).blob.text());
  assert.deepEqual(report.period_comparison.previous.template_share_percentages,
    { full: null, summary: null, risk: null, changes: null });
  assert.deepEqual(report.period_comparison.current.template_share_percentages,
    { full: 100, summary: 0, risk: 0, changes: 0 });
  assert.deepEqual(report.period_comparison.changes.template_share_percentage_point_changes,
    { full: null, summary: null, risk: null, changes: null });
});

function historyArchiveFocusFixture() {
  const fixture = healthManagementFixture([]);
  const file = fixture.control('comparison-history-archive-file');
  const input = fixture.control('comparison-history-archive-input');
  const disclosure = input.closest('.source-card-history-archive');
  for (let ancestor = input.parentNode; ancestor; ancestor = ancestor.parentNode) if (ancestor.tagName === 'DETAILS') ancestor.open = true;
  input.getClientRects = () => {
    for (let ancestor = input; ancestor; ancestor = ancestor.parentNode) {
      if (ancestor.hidden || ancestor.attributes.hidden !== undefined || ancestor.attributes.inert !== undefined ||
        ancestor.attributes['aria-hidden'] === 'true' || ancestor.tagName === 'DETAILS' && !ancestor.open) return [];
    }
    return [{}];
  };
  let resolve, reject;
  const request = new Promise((done, fail) => { resolve = done; reject = fail; });
  file.files = [{ size: 2, text: () => request }];
  return { ...fixture, file, input, disclosure, resolve, reject };
}

test('history archive file completion restores its own focused file action on success and failure', async () => {
  for (const result of ['resolve', 'reject']) {
    const fixture = historyArchiveFocusFixture();
    fixture.file.focus(); fixture.file.dispatch('change');
    fixture[result]('{}'); await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(fixture.view.document.activeElement === fixture.input, true, result);
    assert.equal(fixture.writes.length, 0);
  }
});

test('history archive file completion never takes externally moved or unrelated focus', async () => {
  for (const result of ['resolve', 'reject']) for (const focusedAtStart of [true, false]) {
    const fixture = historyArchiveFocusFixture();
    const external = fixture.view.document.createElement('input'); fixture.view.body.appendChild(external);
    if (focusedAtStart) fixture.file.focus(); else external.focus();
    fixture.file.dispatch('change');
    if (focusedAtStart) external.focus();
    fixture[result]('{}'); await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(fixture.view.document.activeElement === external, true, result + ' / ' + focusedAtStart);
    assert.equal(fixture.writes.length, 0);
  }
});

test('history archive file completion never focuses hidden, folded or background controls', async () => {
  for (const mode of ['hidden', 'inert', 'aria-hidden', 'folded', 'no-rect', 'document-hidden', 'document-visibility']) {
    const fixture = historyArchiveFocusFixture();
    fixture.file.focus(); fixture.file.dispatch('change');
    if (['hidden', 'inert', 'aria-hidden'].includes(mode)) fixture.disclosure.setAttribute(mode, mode === 'aria-hidden' ? 'true' : '');
    if (mode === 'folded') fixture.disclosure.open = false;
    if (mode === 'no-rect') fixture.input.getClientRects = () => [];
    if (mode === 'document-hidden') fixture.view.document.hidden = true;
    if (mode === 'document-visibility') fixture.view.document.visibilityState = 'hidden';
    fixture.resolve('{}'); await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(fixture.view.document.activeElement === fixture.file, true, mode);
    assert.equal(fixture.writes.length, 0);
  }
});

test('history archive file focus and content cannot cross clears, account changes or replacement reads', async () => {
  for (const mode of ['clear', 'account', 'replacement']) {
    const fixture = historyArchiveFocusFixture();
    fixture.file.focus(); fixture.file.dispatch('change');
    const external = fixture.view.document.createElement('input'); fixture.view.body.appendChild(external); external.focus();
    if (mode === 'clear') fixture.view.api.clear();
    if (mode === 'account') fixture.switchUser('bob');
    if (mode === 'replacement') {
      fixture.file.files = [{ size: 2, async text() { return '[]'; } }];
      fixture.file.dispatch('change');
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    fixture.resolve('{}'); await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(fixture.view.document.activeElement === external, true, mode);
    assert.equal(fixture.input.value, mode === 'replacement' ? '[]' : '', mode);
    assert.equal(fixture.writes.length, 0);
  }
});
