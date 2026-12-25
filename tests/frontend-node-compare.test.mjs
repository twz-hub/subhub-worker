import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/node-compare.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
function fixture(dependencies = {}) {
  class Element {
    children = []; attributes = {}; events = {}; hidden = false; text = ''; _disabled = false; focusCalls = 0; rendered = true;
    constructor(tag) { this.tag = tag; }
    get disabled() { return this._disabled; }
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; }
    get isConnected() { return this === document.documentElement || this.parent?.isConnected === true; }
    set textContent(value) { this.replaceChildren(); this.text = String(value); }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    append(...children) { for (const child of children) { child.remove(); child.parent = this; this.children.push(child); } }
    appendChild(child) { this.append(child); return child; }
    replaceChildren() { for (const child of [...this.children]) child.remove(); this.text = ''; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(name, callback) { this.events[name] = callback; }
    contains(child) { return child === this || this.children.some(item => item.contains(child)); }
    closest(selector) {
      for (let node = this; node; node = node.parent) {
        if (selector.split(',').some(item => item.trim() === '[hidden]' && node.hidden || item.trim() === '[inert]' && node.inert || item.trim() === '[aria-hidden="true"]' && node.getAttribute('aria-hidden') === 'true')) return node;
      }
      return null;
    }
    getClientRects() { for (let node = this; node; node = node.parent) if (node.hidden || !node.rendered) return []; return this.isConnected ? [{}] : []; }
    focus() { this.focusCalls++; if (!this.disabled && this.isConnected && !this.closest('[hidden], [inert]') && this.getClientRects().length) document.activeElement = this; }
    remove() {
      if (!this.parent) return;
      if (this.contains(document.activeElement)) document.activeElement = document.body;
      this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null;
    }
  }
  const document = { createElement: tag => new Element(tag), createElementNS: (namespace, tag) => new Element(tag), activeElement: null, hidden: false, visibilityState: 'visible', querySelectorAll: () => [] };
  document.documentElement = new Element('html'); document.body = new Element('body'); document.documentElement.appendChild(document.body); document.activeElement = document.body;
  const parent = new Element('div');
  let admin = true, epoch = 1, selected = ['one', 'two'], language = 'zh-CN';
  const now = new Date().toISOString();
  const nodes = ['one', 'two', 'three', 'four', 'five'].map(id => ({ id, name: 'Node ' + id, country: 'JP', type: 'vless', status: 'alive', latency_ms: 32, last_check: now,
    source: 'secret-source', server: 'secret-address', detail: { password: 'secret-password' }, history: [{ ok: 1, ms: 32, t: now }, { ok: 0, t: now }, { ok: 0, reason: 'dns', t: now }] }));
  const window = {};
  const context = { window, document, Set, SubHubI18n: { getLang: () => language }, fetch() { assert.fail('comparison must stay local'); } };
  runInNewContext(quality, context); runInNewContext(script, context);
  const api = window.SubHubNodeCompare;
  api.bind({ authorized: () => admin, epoch: () => epoch, getNodes: () => nodes, getSelected: () => selected, countryLabel: () => '日本', ...dependencies });
  const trigger = api.mount(parent);
  const mask = document.body.children[0];
  document.body.appendChild(parent);
  return { api, trigger, mask, nodes, document, context, select(value) { selected = value; api.update(); }, auth(value) { admin = value; epoch++; }, language(value) { language = value; } };
}

test('comparison uses only 2–4 selected loaded nodes and never silently truncates', () => {
  const view = fixture();
  assert.equal(view.trigger.disabled, false);
  assert.equal(view.api.open(), true);
  assert.match(view.mask.textContent, /Node one.*Node two/);
  assert.doesNotMatch(view.mask.textContent, /Node three|secret/);
  assert.match(view.mask.textContent, /1 存活 \/ 2 次/);
  assert.match(view.mask.textContent, /所选中评分位置.*第 1 \/ 2/);
  view.select(['one']); assert.equal(view.mask.hidden, true); assert.equal(view.trigger.disabled, true);
  view.select(['one', 'two', 'three', 'four', 'five']); assert.equal(view.api.open(), false);
  view.select(['one', 'missing']); assert.equal(view.api.open(), false);
  view.select(['one', 'two', 'three', 'four']); assert.equal(view.api.open(), true);
});

test('untrusted node names remain text and no connection metadata enters comparison', () => {
  const view = fixture(); view.nodes[0].name = '<img onerror=alert(1)>';
  view.api.open();
  assert.match(view.mask.textContent, /<img onerror/);
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  assert.equal(descendants(view.mask).some(node => node.tag === 'img'), false);
  assert.doesNotMatch(view.mask.textContent, /secret-source|secret-address|secret-password/);
});

test('comparison card labels neutralize bidi and control characters', () => {
  const view = fixture(); view.nodes[0].name = 'Node \u061c\u200e\u200f\u202eevil\ufeff\nWest';
  view.api.open();
  assert.match(view.mask.textContent, /Node evil West/);
  assert.doesNotMatch(view.mask.textContent, /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
});

test('account changes clear evidence and English reopening updates comparison text', () => {
  const view = fixture(); view.api.open(); view.auth(false); view.api.update();
  assert.equal(view.mask.hidden, true); assert.doesNotMatch(view.mask.textContent, /Node one/);
  assert.equal(view.trigger.hidden, true); assert.equal(view.api.open(), false);
  view.auth(true); view.language('en'); view.api.update();
  assert.match(view.trigger.textContent, /Compare selected/); view.api.open();
  assert.match(view.mask.textContent, /Retained evidence|successful/);
  view.api.clear(); assert.doesNotMatch(view.mask.textContent, /Node one/);
});

test('comparison delegates dialog focus lifecycle and suppresses competing dialogs', () => {
  const view = fixture();
  let opened = 0, closed = 0;
  view.api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => view.nodes, getSelected: () => ['one', 'two'],
    openDialogFocus(mask, button) { opened++; button.focus(); }, closeDialogFocus() { closed++; } });
  assert.equal(view.api.open(), true); assert.equal(opened, 1);
  view.mask.events.keydown({ key: 'Escape', preventDefault() {} }); assert.equal(closed, 1);
  view.document.querySelectorAll = () => [{ closest: () => null }];
  assert.equal(view.api.open(), false);
});

test('comparison dialog exposes a live description for status updates and keyboard close control', () => {
  const view = fixture();
  view.api.open();
  const dialog = view.mask.children[0];
  assert.equal(dialog.attributes.role, 'dialog');
  assert.equal(dialog.attributes['aria-modal'], 'true');
  assert.equal(dialog.attributes['aria-labelledby'], 'nodeCompareTitle');
  assert.equal(dialog.attributes['aria-describedby'], 'nodeCompareStatus');
  const status = dialog.children.find(item => item === dialog.children[2]);
  assert.equal(status.attributes['aria-live'], 'polite');
  assert.equal(status.attributes['aria-atomic'], 'true');
  assert.equal(view.document.activeElement, dialog.children.at(-1));
});

test('radar preserves unknown axes and bounds latency and retained TCP evidence', () => {
  const view = fixture();
  const empty = view.api.radarData({ latency_ms: NaN, history: [] });
  assert.deepEqual(Array.from(empty, axis => axis.value), [null, null, null]);
  const now = new Date().toISOString();
  const sample = { ok: 1, t: now };
  const extreme = view.api.radarData({ latency_ms: Number.MAX_VALUE, history: Array(20).fill(sample) });
  assert.deepEqual(Array.from(extreme, axis => axis.value), [0, 100, 100]);
  const skipped = view.api.radarData({ latency_ms: -1, history: [{ ok: 0, reason: 'dns', t: now }, { ok: 1, t: 'invalid' }, { ok: 1, t: '2099-01-01T00:00:00Z' }, { ok: 1, t: '2026-02-30T12:00:00Z' }] });
  assert.deepEqual(Array.from(skipped, axis => axis.value), [null, null, null]);
  const mixed = view.api.radarData(view.nodes[0]);
  assert.equal(mixed[0].value, 96.8);
  assert.equal(mixed[1].value, 50);
  assert.equal(mixed[2].value, 2 / 14 * 100);
});

test('comparison explains latency against a bounded selected-set median without inventing missing values', () => {
  const view = fixture();
  view.nodes[0].latency_ms = 20;
  view.nodes[1].latency_ms = 40;
  view.nodes[2].latency_ms = 100;
  assert.equal(view.api.medianLatency([view.nodes[0], view.nodes[1], view.nodes[2]]), 40);
  assert.equal(view.api.medianLatency([{ latency_ms: NaN }, { latency_ms: -1 }]), null);
  view.select(['one', 'two', 'three']); view.api.open();
  assert.match(view.mask.textContent, /较所选中位数快 20 ms/);
  assert.match(view.mask.textContent, /与中位数相同/);
  assert.match(view.mask.textContent, /较所选中位数慢 60 ms/);
  assert.match(view.mask.textContent, /延迟基准仅取当前所选/);
  view.nodes[1].latency_ms = NaN;
  view.api.update();
  assert.match(view.mask.textContent, /相对所选节点中位数 未知/);
});

test('radar omits empty grids for unknown evidence and preserves partial axes with text equivalents', () => {
  const view = fixture();
  for (const node of view.nodes) { delete node.latency_ms; node.history = []; node.status = 'unknown'; }
  view.language('en'); view.api.open();
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  const elements = descendants(view.mask);
  assert.equal(elements.filter(node => node.tag === 'svg').length, 0);
  assert.equal(elements.some(node => node.attributes.class === 'node-radar-area'), false);
  assert.equal(elements.some(node => node.attributes.class === 'node-radar-point'), false);
  assert.equal(elements.filter(node => node.className === 'node-radar-values').length, 2);
  assert.equal(elements.filter(node => node.className === 'node-compare-values').length, 2);
  assert.match(view.mask.textContent, /Low-latency index: Unknown/);
  assert.match(view.mask.textContent, /Missing data is unknown/);
  assert.match(view.mask.textContent, /复制对比摘要/);
  view.nodes[0].latency_ms = 0;
  view.api.update();
  assert.equal(descendants(view.mask).filter(node => node.tag === 'svg').length, 1);
  assert.equal(descendants(view.mask).filter(node => node.attributes.class === 'node-radar-point').length, 1);
  assert.equal(descendants(view.mask).some(node => node.attributes.class === 'node-radar-area'), false);
  delete view.nodes[0].latency_ms;
  view.nodes[0].history = [{ ok: 0, t: new Date().toISOString() }];
  view.api.update();
  assert.equal(descendants(view.mask).filter(node => node.tag === 'svg').length, 1);
  assert.equal(descendants(view.mask).filter(node => node.attributes.class === 'node-radar-point').length, 2);
  assert.match(view.mask.textContent, /Sample success: 0%/);
  view.nodes[0].history = [];
  view.api.update();
  assert.equal(descendants(view.mask).some(node => node.tag === 'svg'), false);
  view.auth(false); view.api.update();
  assert.equal(descendants(view.mask).some(node => node.tag === 'svg'), false);
});

test('comparison trigger communicates selection constraints and remains a real button', () => {
  const view = fixture();
  assert.equal(view.trigger.type, 'button');
  assert.equal(view.trigger.attributes['aria-haspopup'], 'dialog');
  assert.match(view.trigger.text, /2–4/);
  view.select(['one']);
  assert.equal(view.trigger.disabled, true);
  assert.match(view.trigger.title, /2 至 4/);
  view.select(['one', 'two']);
  assert.equal(view.trigger.disabled, false);
});

test('comparison cards expose semantic headings, labels and unknown evidence honestly', () => {
  const view = fixture();
  view.nodes[0].latency_ms = undefined;
  view.nodes[0].history = [];
  view.api.open();
  const cards = view.mask.children[0].children.find(item => item.className === 'node-compare-grid').children;
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.equal(card.tag, 'article');
    assert.ok(card.children.some(child => child.tag === 'h3'));
    const values = card.children.find(child => child.className === 'node-compare-values');
    assert.ok(values);
    if (card === cards[0]) assert.match(values.textContent, /未知|—/);
  }
});

test('comparison keeps selected order and updates content without a network request', () => {
  const view = fixture();
  view.select(['two', 'one']);
  assert.equal(view.api.open(), true);
  const grid = view.mask.children[0].children.find(item => item.className === 'node-compare-grid');
  assert.match(grid.children[0].textContent, /Node one/);
  assert.match(grid.children[1].textContent, /Node two/);
  view.nodes[1].latency_ms = 99;
  view.api.update();
  assert.match(view.mask.textContent, /99 ms/);
});

test('comparison escape closes and restores focus through the delegated lifecycle', () => {
  const view = fixture();
  let closed = 0;
  view.api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => view.nodes,
    getSelected: () => ['one', 'two'], openDialogFocus(_mask, button) { button.focus(); },
    closeDialogFocus() { closed++; } });
  assert.equal(view.api.open(), true);
  const dialog = view.mask.children[0];
  assert.equal(view.document.activeElement, dialog.children.at(-1));
  view.mask.events.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(closed, 1);
  assert.equal(view.mask.hidden, true);
});

test('comparison update closes when an authorization epoch changes while open', () => {
  const view = fixture();
  view.api.open();
  view.auth(true);
  view.api.update();
  assert.equal(view.mask.hidden, true);
  assert.doesNotMatch(view.mask.textContent, /Node one/);
});

for (const staleResult of [true, false]) {
  test(`a late comparison copy (${staleResult}) cannot update or unlock a newly opened dialog`, async () => {
    const view = fixture(), copies = [];
    view.api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => view.nodes,
      getSelected: () => ['one', 'two'], copyText: () => new Promise(resolve => copies.push(resolve)) });
    view.api.open();
    const copyButton = view.mask.children[0].children.find(item => item.text === '复制对比摘要');
    const older = copyButton.events.click();
    view.mask.events.keydown({ key: 'Escape', preventDefault() {} });
    view.api.open();
    assert.equal(copyButton.disabled, false);
    const newer = copyButton.events.click();
    const status = view.mask.children[0].children[2], before = status.textContent;
    copies[0](staleResult);
    await older;
    assert.equal(status.textContent, before);
    assert.equal(copyButton.disabled, true);
    assert.equal(copyButton.attributes['aria-busy'], 'true');
    copies[1](true);
    await newer;
    assert.match(status.textContent, /对比摘要已复制/);
    assert.equal(copyButton.disabled, false);
  });
}

test('radar text alternatives remain synchronized with plotted evidence', () => {
  const view = fixture();
  view.api.open();
  const grid = view.mask.children[0].children.find(item => item.className === 'node-compare-grid');
  for (const card of grid.children) {
    const figure = card.children.find(child => child.className === 'node-compare-radar');
    assert.ok(figure);
    assert.ok(figure.children.some(child => child.tag === 'svg'));
    const list = figure.children.find(child => child.tag === 'ul');
    assert.ok(list && list.children.length === 3);
    assert.ok(figure.children.some(child => child.tag === 'figcaption'));
  }
});

test('comparison copy keeps same-projection refreshes pending but invalidates changed evidence', async () => {
  const writes = [], resolves = [];
  const view = fixture({ copyText: value => {
    writes.push(value);
    return new Promise(resolve => resolves.push(resolve));
  } });
  view.api.open();
  const dialog = view.mask.children[0];
  const copyButton = dialog.children.find(item => item.text === '复制对比摘要');
  const status = dialog.children[2];

  copyButton.focus();
  const unchanged = copyButton.events.click();
  assert.equal(copyButton.disabled, true);
  const outside = view.document.createElement('input'); view.document.body.appendChild(outside); outside.focus();
  view.nodes[2].latency_ms = 99;
  view.api.update();
  assert.equal(copyButton.disabled, true);
  assert.equal(view.document.activeElement, outside);
  resolves.shift()(true);
  await unchanged;
  assert.equal(copyButton.disabled, false);
  assert.match(status.textContent, /对比摘要已复制/);

  const changed = copyButton.events.click();
  assert.equal(copyButton.disabled, true);
  view.nodes[0].latency_ms = 88;
  view.api.update();
  const refreshedStatus = status.textContent;
  assert.equal(copyButton.disabled, false);
  assert.equal(view.document.activeElement, outside);
  resolves.shift()(true);
  await changed;
  assert.equal(copyButton.disabled, false);
  assert.equal(status.textContent, refreshedStatus);

  const replacement = copyButton.events.click();
  resolves.shift()(true);
  await replacement;
  assert.equal(writes.length, 3);
  assert.match(status.textContent, /对比摘要已复制/);
});

test('focused comparison copies restore their action after success or failure releases focus', async () => {
  for (const result of [true, false]) {
    const resolves = [];
    const view = fixture({ copyText: () => new Promise(resolve => resolves.push(resolve)) });
    view.api.open();
    const copyButton = view.mask.children[0].children.find(item => item.text === '复制对比摘要');
    copyButton.focus();
    const copying = copyButton.events.click();
    assert.equal(view.document.activeElement, view.document.body);
    resolves[0](result);
    await copying;
    assert.equal(view.document.activeElement, copyButton, String(result));
    assert.equal(copyButton.disabled, false, String(result));
  }
});
