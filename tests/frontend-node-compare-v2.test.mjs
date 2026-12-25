import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-compare-v2.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
function fixture(language = 'zh-CN', clipboard) {
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.hidden = false; this._disabled = false; this.parent = null; this.text = ''; this.focusCalls = 0; this.rendered = true; }
    get disabled() { return this._disabled; }
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; }
    get isConnected() { return this === document.documentElement || this.parent?.isConnected === true; }
    set textContent(value) { this.replaceChildren(); this.text = String(value); }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    append(...items) { items.forEach(item => { item.remove(); item.parent = this; this.children.push(item); }); }
    appendChild(item) { this.append(item); return item; }
    replaceChildren(...items) { for (const child of [...this.children]) child.remove(); this.text = ''; this.append(...items); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    addEventListener(name, callback) { this.events ||= {}; this.events[name] = callback; }
    querySelector(tag) { return descendants(this).find(node => node.tagName === tag) ?? null; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    remove() {
      if (!this.parent) return;
      if (this.contains(document.activeElement)) document.activeElement = document.body;
      this.parent.children = this.parent.children.filter(item => item !== this); this.parent = null;
    }
    focus() { this.focusCalls++; if (!this.disabled && this.isConnected && !this.closest('[hidden], [inert]') && this.getClientRects().length) document.activeElement = this; }
    closest(selector) {
      for (let node = this; node; node = node.parent) {
        if (selector.split(',').some(item => item.trim() === '[hidden]' && node.hidden || item.trim() === '[inert]' && node.inert || item.trim() === '[aria-hidden="true"]' && node.getAttribute('aria-hidden') === 'true')) return node;
      }
      return null;
    }
    getClientRects() { for (let node = this; node; node = node.parent) if (node.hidden || !node.rendered) return []; return this.isConnected ? [{}] : []; }
  }
  const document = { activeElement: null, hidden: false, visibilityState: 'visible', createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: () => [] };
  document.documentElement = new Element('html'); document.body = new Element('body'); document.documentElement.appendChild(document.body); document.activeElement = document.body;
  const now = new Date().toISOString();
  const nodes = [
    { id: 'a', name: '<alpha>', type: 'vless', country: 'JP', status: 'alive', latency_ms: 40, history: [{ ok: 1, t: now }, { ok: 1, t: now }, { ok: 1, t: now }] },
    { id: 'b', name: 'Beta', type: 'trojan', country: 'US', status: 'dead', latency_ms: 800, history: [{ ok: 0, t: now }, { ok: 1, t: now }] },
    { id: 'c', name: 'Gamma', type: 'ss', country: 'DE', status: 'unknown', history: [] },
  ];
  const context = { document, globalThis: null, navigator: clipboard ? { clipboard } : undefined, SubHubI18n: { getLang: () => language }, SubHubNodeQuality: { scoreNodeQuality: node => ({ score: node.id === 'a' ? 95 : node.id === 'b' ? 42 : null }) }, Set, Date, Math };
  context.globalThis = context;
  context.SubHubTime = runInNewContext(timeSource + ';SubHubTime', { Date });
  runInNewContext(source, context);
  return { api: context.SubHubNodeCompareV2, nodes, document };
}

const descendants = node => [node, ...node.children.flatMap(descendants)];

function comparisonFixture(clipboard) {
  const view = fixture('zh-CN', clipboard);
  const state = { authorized: true, epoch: 1, nodes: view.nodes, selection: ['a', 'b'] };
  view.api.bind({ authorized: () => state.authorized, epoch: () => state.epoch, getSelected: () => state.selection, getNodes: () => state.nodes });
  const parent = view.document.createElement('main'); view.document.body.appendChild(parent);
  view.api.mount(parent); view.api.open();
  const elements = descendants(view.document.body);
  const panel = elements.find(node => node.className === 'modal-mask node-compare-v2-mask');
  const dialog = panel.children[0];
  const copy = elements.find(node => node.textContent === '复制对比摘要');
  const close = elements.find(node => node.textContent === '关闭');
  const status = elements.find(node => node.className === 'node-compare-v2-status');
  return { ...view, state, panel, dialog, copy, close, status };
}

test('summarize bounds fields, preserves unknown values and excludes connection metadata', () => {
  const view = fixture();
  const values = view.api.summarize(view.nodes);
  assert.equal(values.length, 3);
  assert.equal(values[0].name, '<alpha>');
  assert.equal(values[0].quality, 95);
  assert.equal(values[2].quality, null);
  assert.equal(values[0].successRate, 100);
  assert.equal(values[2].successRate, null);
  assert.equal(Object.hasOwn(values[0], 'server'), false);
  assert.equal(view.api.summarize(view.nodes.concat(view.nodes)).length, 0);
});

test('summarize excludes impossible dates from success-rate evidence', () => {
  const view = fixture();
  const sample = { ...view.nodes[0], history: Array.from({ length: 3 }, () => ({ t: '2026-02-30T12:00:00Z', ok: 1 })) };
  assert.equal(view.api.summarize([sample, view.nodes[1]])[0].successRate, null);
});

test('plain-text comparison summary includes bounded evidence and never includes node identifiers or endpoints', () => {
  const view = fixture();
  const summary = view.api.textSummary(view.nodes.slice(0, 2), { baselineIndex: 1 });
  assert.match(summary, /节点对比摘要/);
  assert.match(summary, /比较基准: Beta/);
  assert.match(summary, /质量评分:[\s\S]*<alpha> · 95 \/ 100 · 较基准 \+53 分/);
  assert.match(summary, /TCP 延迟:[\s\S]*<alpha> · 40 ms · 较基准低 760 ms/);
  assert.match(summary, /未知值不会被当作零/);
  assert.doesNotMatch(summary, /(?:^|\n)- [ab](?: ·|$)|server|password|uuid/);
  assert.equal(view.api.textSummary([view.nodes[0]]), '');
});

test('plain-text comparison disambiguates names that collide after control whitespace cleanup', () => {
  const view = fixture();
  const nodes = [
    { ...view.nodes[0], name: 'Edge\nWest' },
    { ...view.nodes[1], name: 'Edge West' },
  ];
  const summary = view.api.textSummary(nodes);
  assert.match(summary, /Edge West \(1\) · 95 \/ 100/);
  assert.match(summary, /Edge West \(2\) · 42 \/ 100/);
});

test('comparison labels and copied summaries neutralize bidirectional control characters', () => {
  const view = fixture();
  const nodes = [{ ...view.nodes[0], name: 'Node \u061c\u200e\u200f\u202eevil\ufeff' }, { ...view.nodes[1], name: 'Node safe' }];
  const parent = view.document.createElement('div');
  view.api.render(parent, nodes);
  const labels = descendants(parent).filter(node => node.tagName === 'th' && node.scope === 'col').map(node => node.textContent);
  assert.deepEqual(labels, ['Node evil基准', 'Node safe']);
  const summary = view.api.textSummary(nodes);
  assert.doesNotMatch(summary, /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
  assert.equal(view.api.summarize([{ ...nodes[0], name: '\u061c\u200e\u200f\u202e\u2066\ufeff' }, nodes[1]])[0].name, '未命名节点');
});

test('copy summary reports success and failure, and stale clipboard completion cannot update a reopened comparison', async () => {
  let resolveCopy, rejectCopy, copied = '';
  const clipboard = { writeText(value) { copied = value; return new Promise((resolve, reject) => { resolveCopy = resolve; rejectCopy = reject; }); } };
  const view = fixture('zh-CN', clipboard);
  view.api.bind({ authorized: () => true, epoch: () => 1, getSelected: () => ['a', 'b'], getNodes: () => view.nodes });
  view.api.mount(view.document.createElement('div'));
  view.api.open();
  let dialog = view.document.body.children[0].children[0];
  let copy = descendants(dialog).find(node => node.tagName === 'button' && node.textContent === '复制对比摘要');
  const pending = copy.events.click();
  assert.equal(copy.disabled, true);
  assert.match(copied, /节点对比摘要/);
  view.api.close(false);
  view.api.open();
  dialog = view.document.body.children[0].children[0];
  copy = descendants(dialog).find(node => node.tagName === 'button' && node.textContent === '复制对比摘要');
  resolveCopy();
  await pending;
  assert.equal(copy.disabled, false);
  assert.doesNotMatch(dialog.textContent, /对比摘要已复制/);
  const current = copy.events.click();
  rejectCopy(new Error('denied'));
  await current;
  assert.match(dialog.textContent, /复制失败；请手动选择/);
});

test('copy keeps the displayed column order and reference after the loaded list is reordered', async () => {
  const writes = [];
  const view = fixture('en', { writeText: async value => writes.push(value) });
  let nodes = view.nodes;
  view.api.bind({ authorized: () => true, getSelected: () => ['a', 'b', 'c'], getNodes: () => nodes });
  view.api.mount(view.document.createElement('div'));
  view.api.open();
  const reference = view.document.body.querySelector('select');
  reference.value = '1';
  reference.events.change();
  nodes = [{ ...nodes[1], latency_ms: 100 }, nodes[2], nodes[0]];
  view.api.update();
  const copy = descendants(view.document.body).find(node => node.textContent === 'Copy comparison summary');
  await copy.events.click();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /Reference: Beta\n/);
  assert.match(writes[0], /TCP latency:\n- <alpha> · 40 ms · 60 ms lower than reference\n- Beta · 100 ms\n- Gamma · Unknown/);
});

test('pending copy cannot report an old summary after comparison refresh rerenders', async () => {
  let finish;
  const clipboard = { writeText() { return new Promise(resolve => { finish = resolve; }); } };
  const view = fixture('zh-CN', clipboard);
  let nodes = view.nodes;
  view.api.bind({ authorized: () => true, epoch: () => 1, getSelected: () => ['a', 'b'], getNodes: () => nodes });
  view.api.mount(view.document.createElement('div'));
  view.api.open();
  const dialog = view.document.body.children[0].children[0];
  const copy = descendants(dialog).find(node => node.tagName === 'button' && node.textContent === '复制对比摘要');
  const pending = copy.events.click();
  assert.equal(copy.disabled, true);
  nodes = [{ ...nodes[1], latency_ms: 100 }, nodes[0]];
  view.api.update();
  assert.equal(copy.disabled, false);
  const status = descendants(dialog).find(node => node.className === 'node-compare-v2-status');
  assert.doesNotMatch(status.textContent, /对比摘要已复制/);
  finish();
  await pending;
  assert.equal(copy.disabled, false);
  assert.doesNotMatch(status.textContent, /对比摘要已复制/);
});

test('copy rejects a changed selection or lost access before the next update', async () => {
  for (const changeSelection of [true, false]) {
    const writes = [];
    const view = fixture('en', { writeText: async value => writes.push(value) });
    let selection = ['a', 'b'], allowed = true;
    view.api.bind({ authorized: () => allowed, getSelected: () => selection, getNodes: () => view.nodes });
    view.api.mount(view.document.createElement('div'));
    view.api.open();
    const copy = descendants(view.document.body).find(node => node.textContent === 'Copy comparison summary');
    if (changeSelection) selection = ['a', 'c'];
    else allowed = false;
    await copy.events.click();
    assert.equal(writes.length, 0);
    assert.equal(view.document.body.children[0].hidden, true);
  }
});

test('comparison copy restores released keyboard focus after success and rejection', async () => {
  for (const outcome of ['success', 'reject']) for (const destination of ['body', 'document', 'detached', 'null']) {
    let resolveCopy, rejectCopy;
    const write = new Promise((resolve, reject) => { resolveCopy = resolve; rejectCopy = reject; });
    const view = comparisonFixture({ writeText: () => write });
    view.copy.focus();
    const pending = view.copy.events.click();
    const context = `${outcome}/${destination}`;
    assert.equal(view.copy.disabled, true, context);
    assert.equal(view.document.activeElement === view.document.body, true, context);
    if (destination === 'document') view.document.activeElement = view.document.documentElement;
    else if (destination === 'detached') view.document.activeElement = view.document.createElement('input');
    else if (destination === 'null') view.document.activeElement = null;
    if (outcome === 'reject') rejectCopy(new Error('clipboard denied'));
    else resolveCopy();
    await pending;
    assert.equal(view.copy.disabled, false, context);
    assert.equal(view.document.activeElement === view.copy, true, context);
    assert.equal(view.copy.focusCalls, 2, context);
    assert.match(view.status.textContent, outcome === 'success' ? /对比摘要已复制/ : /复制失败/, context);
  }
});

test('comparison copy falls back to a visible dialog control when its button becomes unavailable', async () => {
  for (const outcome of ['success', 'reject']) for (const unavailable of ['hidden', 'inert', 'aria-hidden', 'css-hidden', 'disconnected', 'close-unavailable']) {
    let resolveCopy, rejectCopy;
    const write = new Promise((resolve, reject) => { resolveCopy = resolve; rejectCopy = reject; });
    const view = comparisonFixture({ writeText: () => write });
    view.copy.focus();
    const pending = view.copy.events.click();
    if (unavailable === 'hidden' || unavailable === 'close-unavailable') view.copy.hidden = true;
    else if (unavailable === 'inert') view.copy.inert = true;
    else if (unavailable === 'aria-hidden') view.copy.setAttribute('aria-hidden', 'true');
    else if (unavailable === 'css-hidden') view.copy.rendered = false;
    else view.copy.remove();
    if (unavailable === 'close-unavailable') view.close.disabled = true;
    if (outcome === 'reject') rejectCopy(new Error('clipboard denied'));
    else resolveCopy();
    await pending;
    const target = unavailable === 'close-unavailable' ? view.dialog.querySelector('div') : view.close;
    assert.equal(view.document.activeElement === target, true, `${outcome}/${unavailable}`);
    assert.equal(view.copy.focusCalls, 1, `${outcome}/${unavailable}`);
  }
});

test('comparison copy completion never steals focus or revives an invisible dialog', async () => {
  const scenarios = ['external', 'unfocused', 'retained', 'hidden-panel', 'hidden-dialog', 'inert', 'aria-hidden', 'css-hidden', 'hidden-document', 'visibility-hidden', 'disconnected'];
  for (const outcome of ['success', 'reject']) for (const scenario of scenarios) {
    let resolveCopy, rejectCopy;
    const write = new Promise((resolve, reject) => { resolveCopy = resolve; rejectCopy = reject; });
    const view = comparisonFixture({ writeText: () => write });
    if (scenario !== 'unfocused') view.copy.focus();
    const pending = view.copy.events.click();
    if (scenario === 'external') {
      const outside = view.document.createElement('input'); view.document.body.appendChild(outside); outside.focus();
    } else if (scenario === 'retained') view.document.activeElement = view.copy;
    else if (scenario === 'hidden-panel') view.panel.hidden = true;
    else if (scenario === 'hidden-dialog') view.dialog.hidden = true;
    else if (scenario === 'inert') view.dialog.inert = true;
    else if (scenario === 'aria-hidden') view.dialog.setAttribute('aria-hidden', 'true');
    else if (scenario === 'css-hidden') view.dialog.rendered = false;
    else if (scenario === 'hidden-document') view.document.hidden = true;
    else if (scenario === 'visibility-hidden') view.document.visibilityState = 'hidden';
    else if (scenario === 'disconnected') view.panel.remove();
    const active = view.document.activeElement, focusCalls = view.copy.focusCalls;
    if (outcome === 'reject') rejectCopy(new Error('clipboard denied'));
    else resolveCopy();
    await pending;
    assert.equal(view.document.activeElement === active, true, `${outcome}/${scenario}`);
    assert.equal(view.copy.focusCalls, focusCalls, `${outcome}/${scenario}`);
  }
});

test('comparison copy completion ignores changed evidence, selection, authorization and operation owners', async () => {
  const scenarios = ['clear', 'clear-reopen', 'close-reopen', 'refresh', 'filter', 'reference', 'selection', 'selection-refresh', 'data', 'data-refresh', 'authorization', 'epoch'];
  for (const outcome of ['success', 'reject']) for (const scenario of scenarios) {
    let resolveCopy, rejectCopy;
    const write = new Promise((resolve, reject) => { resolveCopy = resolve; rejectCopy = reject; });
    const view = comparisonFixture({ writeText: () => write });
    view.copy.focus();
    const pending = view.copy.events.click();
    if (scenario === 'clear' || scenario === 'clear-reopen') view.api.clear();
    if (scenario === 'clear-reopen') view.api.open();
    else if (scenario === 'close-reopen') { view.api.close(false); view.api.open(); }
    else if (scenario === 'refresh') view.api.update();
    else if (scenario === 'filter') {
      const filter = view.dialog.querySelector('input'); filter.checked = true; filter.events.change();
    } else if (scenario === 'reference') {
      const reference = view.dialog.querySelector('select'); reference.value = '1'; reference.events.change();
    } else if (scenario.startsWith('selection')) {
      view.state.selection = ['b', 'c']; if (scenario === 'selection-refresh') view.api.update();
    } else if (scenario.startsWith('data')) {
      view.state.nodes = [{ ...view.nodes[0], latency_ms: 100 }, ...view.nodes.slice(1)]; if (scenario === 'data-refresh') view.api.update();
    } else if (scenario === 'authorization') view.state.authorized = false;
    else if (scenario === 'epoch') view.state.epoch++;
    const active = view.document.activeElement, focusCalls = view.copy.focusCalls, status = view.status.textContent;
    if (outcome === 'reject') rejectCopy(new Error('clipboard denied'));
    else resolveCopy();
    await pending;
    const context = `${outcome}/${scenario}`;
    assert.equal(view.document.activeElement === active, true, context);
    assert.equal(view.copy.focusCalls, focusCalls, context);
    assert.equal(view.status.textContent, status, context);
    assert.equal(view.copy.disabled, ['selection', 'data', 'authorization', 'epoch'].includes(scenario), context);
  }
});

test('obsolete comparison copy cannot release or focus a replacement request', async () => {
  for (const outcome of ['success', 'reject']) for (const replacement of ['refresh', 'clear', 'close']) {
    let resolveFirst, rejectFirst, resolveSecond, writes = 0;
    const firstWrite = new Promise((resolve, reject) => { resolveFirst = resolve; rejectFirst = reject; });
    const secondWrite = new Promise(resolve => { resolveSecond = resolve; });
    const view = comparisonFixture({ writeText: () => ++writes === 1 ? firstWrite : secondWrite });
    view.copy.focus();
    const first = view.copy.events.click();
    if (replacement === 'refresh') view.api.update();
    else { if (replacement === 'clear') view.api.clear(); else view.api.close(false); view.api.open(); }
    view.copy.focus();
    const second = view.copy.events.click();
    const context = `${outcome}/${replacement}`, status = view.status.textContent, focusCalls = view.copy.focusCalls;
    if (outcome === 'reject') rejectFirst(new Error('clipboard denied'));
    else resolveFirst();
    await first;
    assert.equal(view.copy.disabled, true, context);
    assert.equal(view.document.activeElement === view.document.body, true, context);
    assert.equal(view.copy.focusCalls, focusCalls, context);
    assert.equal(view.status.textContent, status, context);
    resolveSecond(); await second;
    assert.equal(view.copy.disabled, false, context);
    assert.equal(view.document.activeElement === view.copy, true, context);
    assert.match(view.status.textContent, /对比摘要已复制/, context);
  }
});

test('render creates accessible side-by-side table and marks known best values', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  const rendered = view.api.render(parent, view.nodes.slice(0, 2));
  assert.equal(rendered.tagName, 'div');
  assert.equal(parent.children.length, 1);
  assert.match(parent.textContent, /<alpha>/);
  assert.match(parent.textContent, /质量评分/);
  assert.match(parent.textContent, /95 \/ 100/);
  assert.doesNotMatch(parent.textContent, /95%/);
  assert.equal(descendants(parent).some(node => node.attributes['aria-label']?.includes('当前最佳')), true);
  assert.equal(descendants(parent).some(node => node.tagName === 'IMG'), false);
  const table = descendants(parent).find(node => node.tagName === 'table');
  assert.equal(table.attributes['aria-label'], '节点并排比较');
});

test('render explains visual best and unknown markers for quick scanning', () => {
  const view = fixture('en');
  const parent = view.document.createElement('div');
  view.api.render(parent, view.nodes.slice(0, 2));
  const legend = descendants(parent).find(node => node.className === 'node-compare-v2-legend');
  assert.ok(legend);
  assert.match(legend.textContent, /Best available/);
  assert.match(legend.textContent, /Unknown/);
  assert.ok(descendants(parent).some(node => node.className === 'node-compare-v2-best-badge'));
});

test('duplicate node names receive distinct labels in columns, baseline and coverage', () => {
  const view = fixture(), parent = view.document.createElement('div');
  const nodes = [{ ...view.nodes[0], name: 'Same' }, { ...view.nodes[1], name: 'Same' }];
  const rendered = view.api.render(parent, nodes, { baselineIndex: 1 });
  const select = descendants(rendered).find(node => node.tagName === 'select');
  assert.deepEqual(select.children.map(option => option.textContent), ['Same (1)', 'Same (2)']);
  assert.match(rendered.textContent, /Same \(2\).*基准/);
  const headers = descendants(rendered).filter(node => node.tagName === 'th' && node.scope === 'col');
  assert.deepEqual(headers.map(header => header.textContent), ['Same (1)', 'Same (2)基准']);
  const coverage = descendants(rendered).find(node => node.className === 'node-compare-v2-coverage');
  assert.deepEqual(coverage.children[2].children.map(item => item.children[0].textContent), ['Same (1)', 'Same (2)']);
});

test('duplicate labels cannot collide with another node name in the table or copied summary', () => {
  const view = fixture(), parent = view.document.createElement('div');
  const nodes = [{ ...view.nodes[0], name: 'Edge' }, { ...view.nodes[1], name: 'Edge' },
    { ...view.nodes[2], name: 'Edge (1)' }];
  const rendered = view.api.render(parent, nodes);
  const select = descendants(rendered).find(node => node.tagName === 'select');
  const names = select.children.map(option => option.textContent);
  assert.deepEqual(names, ['Edge (1) (1)', 'Edge (2)', 'Edge (1)']);
  assert.equal(new Set(names).size, 3);
  const summary = view.api.textSummary(nodes);
  assert.match(summary, /Edge \(1\) \(1\)/);
  assert.match(summary, /Edge \(2\)/);
  assert.match(summary, /Edge \(1\) ·/);
});

test('empty and one-node selections degrade without fabricating a score', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, []);
  assert.match(parent.textContent, /至少两个/);
  view.api.render(parent, [view.nodes[2]]);
  assert.match(parent.textContent, /至少两个/);
});

test('five selected loaded nodes disable comparison instead of silently taking the first four', () => {
  const view = fixture();
  const extra = [
    { id: 'd', name: 'Delta', status: 'alive' },
    { id: 'e', name: 'Epsilon', status: 'alive' },
  ];
  const nodes = view.nodes.concat(extra);
  let selection = nodes.map(node => node.id);
  const parent = view.document.createElement('div');
  view.api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => nodes, getSelected: () => selection });
  const trigger = view.api.mount(parent);
  assert.equal(trigger.disabled, true);
  assert.equal(view.api.open(), false);

  selection = nodes.slice(0, 4).map(node => node.id);
  view.api.update();
  assert.equal(trigger.disabled, false);
  assert.equal(view.api.open(), true);
  const content = descendants(view.document.body).find(node => node.className === 'node-compare-v2-content');
  assert.equal(descendants(content).filter(node => node.className === 'node-compare-v2-node').length, 4);
});

test('comparison selection guidance explains lower and upper limits without requesting data', () => {
  const view = fixture('en');
  const extra = [{ id: 'd', name: 'Delta' }, { id: 'e', name: 'Epsilon' }];
  const nodes = view.nodes.concat(extra);
  let selection = ['a'];
  let reads = 0;
  const parent = view.document.createElement('div');
  view.api.bind({ authorized: () => true, getSelected: () => selection, getNodes: () => { reads++; return nodes; } });
  const trigger = view.api.mount(parent);
  const status = parent.children[1];
  assert.equal(status.attributes.role, 'status');
  assert.equal(status.attributes['aria-live'], 'polite');
  assert.match(status.textContent, /Select 1 more loaded node/);
  assert.equal(trigger.disabled, true);

  selection = nodes.map(node => node.id);
  view.api.update();
  assert.match(status.textContent, /supports up to 4 nodes; 5 are selected/);
  assert.equal(trigger.disabled, true);

  selection = ['a', 'b'];
  view.api.update();
  assert.equal(status.hidden, true);
  assert.equal(status.textContent, '');
  assert.equal(trigger.disabled, false);
  assert.equal(reads, 1);
});

test('refresh retains column identities, reference, differences and focused control while updating evidence', () => {
  const view = fixture();
  let nodes = view.nodes;
  view.api.bind({ authorized: () => true, getNodes: () => nodes, getSelected: () => ['a', 'b', 'c'] });
  view.api.mount(view.document.createElement('div'));
  assert.equal(view.api.open(), true);
  const dialog = view.document.body;
  const reference = dialog.querySelector('select');
  reference.value = '1';
  reference.events.change();
  const filter = dialog.querySelector('input');
  filter.checked = true;
  filter.events.change();
  nodes = [{ ...nodes[1], latency_ms: 100 }, nodes[2], nodes[0]];
  view.api.update();
  assert.deepEqual(dialog.querySelector('select').children.map(option => option.textContent), ['<alpha>', 'Beta', 'Gamma']);
  assert.match(dialog.textContent, /以「Beta」为基准/);
  assert.match(dialog.textContent, /较基准低 60 ms/);
  assert.equal(dialog.querySelector('input').checked, true);
  assert.equal(view.document.activeElement, dialog.querySelector('input'));
  dialog.querySelector('select').focus();
  view.api.update();
  assert.equal(view.document.activeElement, dialog.querySelector('select'));
  dialog.querySelector('button').focus();
  view.api.update();
  assert.equal(view.document.activeElement, dialog.querySelector('button'));
});

test('changing selected identities clears the comparison and incomplete selections cannot open it', () => {
  const view = fixture();
  let selection = ['a', 'b'];
  view.api.bind({ authorized: () => true, getNodes: () => view.nodes, getSelected: () => selection });
  const trigger = view.api.mount(view.document.createElement('div'));
  assert.equal(view.api.open(), true);
  selection = ['b', 'c'];
  view.api.update();
  assert.equal(view.document.body.children[0].hidden, true);
  assert.doesNotMatch(view.document.body.textContent, /<alpha>|Beta/);
  assert.equal(trigger.disabled, false);
  assert.equal(view.api.open(), true);
  assert.match(view.document.body.textContent, /以「Beta」为基准/);
  selection = ['b', 'c', 'missing'];
  view.api.update();
  assert.equal(trigger.disabled, true);
  assert.equal(view.document.body.children[0].hidden, true);
  assert.equal(view.api.open(), false);
});

test('onlyChanges option hides equal metric rows while retaining differing evidence', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, [view.nodes[0], { ...view.nodes[0], id: 'copy', name: 'Copy' }], { onlyChanges: true });
  const table = descendants(parent).find(node => node.tagName === 'table');
  assert.doesNotMatch(table.textContent, /有效样本/);
  assert.match(table.textContent, /节点并排比较|指标/);
});

test('visible difference filter rerenders only differing metrics and table scroll region is keyboard-focusable', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, [view.nodes[0], { ...view.nodes[0], name: 'Copy', latency_ms: 60 }]);
  const checkbox = descendants(parent).find(node => node.tagName === 'input');
  assert.ok(checkbox);
  assert.equal(checkbox.attributes['aria-label'], '只显示不同项');
  checkbox.checked = true;
  checkbox.events.change();
  const table = descendants(parent).find(node => node.tagName === 'table');
  assert.doesNotMatch(table.textContent, /质量评分|历史成功率|有效样本|测活状态|协议|地区/);
  assert.match(table.textContent, /TCP 延迟/);

  view.api.bind({ authorized: () => true, getSelected: () => ['a', 'b'], getNodes: () => view.nodes });
  const mount = view.document.createElement('div');
  view.api.mount(mount); view.api.open();
  const region = descendants(view.document.body).find(node => node.className === 'node-compare-v2-content');
  assert.equal(region.tabIndex, 0);
  assert.match(region.attributes['aria-label'], /横向滚动/);
});

test('reference node produces evidence-bounded metric deltas and can be switched', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, view.nodes.slice(0, 2), { baselineIndex: 1 });
  assert.match(parent.textContent, /比较基准|Reference node/);
  assert.match(parent.textContent, /较基准低 760 ms|760 ms lower than reference/);
  assert.match(parent.textContent, /较基准 \+53 分|\+53 points vs reference/);
  const reference = descendants(parent).find(node => node.tagName === 'select');
  assert.equal(reference.attributes['aria-label'], '比较基准节点');
  assert.equal(reference.value, '1');
  const table = descendants(parent).find(node => node.tagName === 'table');
  assert.equal(descendants(table).some(node => node.className === 'node-compare-v2-reference-badge'), true);
  assert.equal(view.api.delta('latency', null, 40), null);
  assert.equal(view.api.delta('latency', 800, 40), '较基准高 760 ms');
  assert.equal(view.api.delta('latency', 40, 40), '与基准相同');
  assert.equal(view.api.delta('latency', 40.04, 40), '与基准相同');
  assert.equal(view.api.delta('latency', 40.4, 40), '较基准高 0.4 ms');
  assert.equal(view.api.delta('quality', 40.4, 40), '与基准相同');
  assert.equal(view.api.delta('quality', 200, 40), '较基准 +160 分');
});

test('latency values retain the same decimal precision as comparison deltas', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  const nodes = [
    { ...view.nodes[0], latency_ms: 40.4 },
    { ...view.nodes[1], latency_ms: 40 },
  ];
  view.api.render(parent, nodes);
  assert.match(parent.textContent, /40\.4 ms/);
  assert.match(parent.textContent, /较基准低 0\.4 ms/);
  const summary = view.api.textSummary(nodes);
  assert.match(summary, /40\.4 ms\n- Beta · 40 ms · 较基准低 0\.4 ms/);
});

test('displayed precision controls ties, difference filtering and history deltas', () => {
  const view = fixture('en');
  const parent = view.document.createElement('div');
  const nodes = [view.nodes[0], { ...view.nodes[1], latency_ms: 40.04 }];
  view.api.render(parent, nodes);
  const latency = descendants(parent).find(node => node.tagName === 'tr' && node.textContent.includes('TCP latency'));
  assert.equal(latency.children.filter(cell => cell.className === 'is-best').length, 2);
  assert.match(latency.textContent, /Same as reference/);
  view.api.render(parent, nodes, { onlyChanges: true });
  assert.doesNotMatch(parent.querySelector('table').textContent, /TCP latency/);
  assert.equal(view.api.delta('successRate', 200 / 3, 100 / 3), '+33.4 percentage points vs reference');
  assert.equal(view.api.summarize(nodes)[1].latency, 40.04);
});

test('difference-only view explains when there are no differing metrics', () => {
  const view = fixture();
  const copy = { ...view.nodes[0], name: 'Copy' };
  const parent = view.document.createElement('div');
  view.api.render(parent, [view.nodes[0], copy], { onlyChanges: true });
  assert.match(parent.textContent, /指标相同|metrics match/);
  const message = descendants(parent).find(node => node.attributes.role === 'status' && /指标相同/.test(node.textContent));
  assert.ok(message);
});

test('difference-only view keeps metrics that are unknown for every compared node', () => {
  const view = fixture();
  const first = { id: 'unknown-a', name: 'Unknown A', status: 'unknown', history: [] };
  const second = { id: 'unknown-b', name: 'Unknown B', status: 'unknown', history: [] };
  const parent = view.document.createElement('div');
  view.api.render(parent, [first, second], { onlyChanges: true });
  const table = descendants(parent).find(node => node.tagName === 'table');
  assert.match(table.textContent, /质量评分/);
  assert.match(table.textContent, /历史成功率/);
  assert.match(table.textContent, /TCP 延迟/);
  assert.equal(descendants(parent).some(node => node.attributes.role === 'status' && /指标相同/.test(node.textContent)), false);
});

test('clear retains controls and later update re-enables the mounted trigger after auth returns', () => {
  const view = fixture();
  const nodes = view.nodes;
  let admin = false;
  const parent = view.document.createElement('div');
  view.document.body.appendChild(parent);
  view.api.bind({ authorized: () => admin, epoch: () => 1, getSelected: () => ['a', 'b'], getNodes: () => nodes });
  const trigger = view.api.mount(parent);
  assert.equal(trigger.hidden, true);
  view.api.clear();
  assert.equal(trigger.isConnected, true);
  assert.equal(parent.children.length, 2);
  admin = true;
  view.api.update();
  assert.equal(trigger.hidden, false);
  assert.equal(trigger.disabled, false);
});

test('comparison coverage distinguishes available fields from evidence shared with reference', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, view.nodes);
  const coverage = descendants(parent).find(node => node.className === 'node-compare-v2-coverage');
  assert.equal(coverage.attributes['aria-label'], '比较证据覆盖');
  const entries = descendants(coverage).filter(node => node.tagName === 'li');
  assert.equal(entries.length, 3);
  assert.match(entries[0].textContent, /已知指标 3\/3/);
  assert.match(entries[1].textContent, /与基准可比 2\/3/);
  assert.match(entries[1].textContent, /证据不足：历史成功率/);
  assert.match(entries[2].textContent, /与基准可比 0\/3/);
  assert.match(coverage.textContent, /不是新评分/);
});

test('a reference with unknown fields cannot create comparable evidence or hide missing values', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, view.nodes, { baselineIndex: 2, onlyChanges: true });
  const entries = descendants(parent).filter(node => node.tagName === 'li');
  assert.match(entries[0].textContent, /与基准可比 0\/3/);
  assert.match(entries[1].textContent, /与基准可比 0\/3/);
  assert.match(entries[2].textContent, /已知指标 0\/3/);
  assert.match(parent.textContent, /未知/);
  assert.equal(descendants(parent).filter(node => node.className === 'node-compare-v2-delta').length, 0);
});

test('comparison evidence coverage is localized without changing summary data', () => {
  const view = fixture('en');
  const parent = view.document.createElement('div');
  const before = JSON.stringify(view.api.summarize(view.nodes));
  view.api.render(parent, view.nodes.slice(0, 2));
  const coverage = descendants(parent).find(node => node.className === 'node-compare-v2-coverage');
  assert.equal(coverage.attributes['aria-label'], 'Comparison evidence coverage');
  assert.match(coverage.textContent, /Known metrics 3\/3/);
  assert.match(coverage.textContent, /Comparable with reference 2\/3/);
  assert.match(coverage.textContent, /Insufficient evidence: History success/);
  assert.equal(JSON.stringify(view.api.summarize(view.nodes)), before);
});
