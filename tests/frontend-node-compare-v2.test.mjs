import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-compare-v2.js', import.meta.url), 'utf8');
function fixture() {
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.hidden = false; this.disabled = false; this.parent = null; this.text = ''; this.isConnected = true; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    append(...items) { items.forEach(item => { item.parent = this; this.children.push(item); }); }
    appendChild(item) { this.append(item); return item; }
    replaceChildren(...items) { this.text = ''; this.children = []; this.append(...items); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener(name, callback) { this.events ||= {}; this.events[name] = callback; }
    remove() { this.isConnected = false; this.parent?.replaceChildren(...this.parent.children.filter(item => item !== this)); }
    focus() { document.activeElement = this; }
    closest() { return null; }
  }
  const document = { activeElement: null, body: new Element('body'), createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: () => [] };
  const now = new Date().toISOString();
  const nodes = [
    { id: 'a', name: '<alpha>', type: 'vless', country: 'JP', status: 'alive', latency_ms: 40, history: [{ ok: 1, t: now }, { ok: 1, t: now }, { ok: 1, t: now }] },
    { id: 'b', name: 'Beta', type: 'trojan', country: 'US', status: 'dead', latency_ms: 800, history: [{ ok: 0, t: now }, { ok: 1, t: now }] },
    { id: 'c', name: 'Gamma', type: 'ss', country: 'DE', status: 'unknown', history: [] },
  ];
  const context = { document, globalThis: null, SubHubI18n: { getLang: () => 'zh-CN' }, SubHubNodeQuality: { scoreNodeQuality: node => ({ score: node.id === 'a' ? 95 : node.id === 'b' ? 42 : null }) }, Set, Date, Math };
  context.globalThis = context;
  runInNewContext(source, context);
  return { api: context.SubHubNodeCompareV2, nodes, document };
}

const descendants = node => [node, ...node.children.flatMap(descendants)];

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

test('onlyChanges option hides equal metric rows while retaining differing evidence', () => {
  const view = fixture();
  const parent = view.document.createElement('div');
  view.api.render(parent, [view.nodes[0], { ...view.nodes[0], id: 'copy', name: 'Copy' }], { onlyChanges: true });
  assert.doesNotMatch(parent.textContent, /有效样本/);
  assert.match(parent.textContent, /节点并排比较|指标/);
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
  assert.doesNotMatch(parent.textContent, /质量评分|历史成功率|有效样本|测活状态|协议|地区/);
  assert.match(parent.textContent, /TCP 延迟/);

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
  assert.match(parent.textContent, /较基准 -760 ms|-760 ms vs reference/);
  assert.match(parent.textContent, /较基准 \+53 分|\+53 points vs reference/);
  const reference = descendants(parent).find(node => node.tagName === 'select');
  assert.equal(reference.attributes['aria-label'], '比较基准节点');
  assert.equal(reference.value, '1');
  const table = descendants(parent).find(node => node.tagName === 'table');
  assert.equal(descendants(table).some(node => node.className === 'node-compare-v2-reference-badge'), true);
  assert.equal(view.api.delta('latency', null, 40), null);
  assert.equal(view.api.delta('quality', 200, 40), '较基准 +160 分');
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

test('clear retains controls and later update re-enables the mounted trigger after auth returns', () => {
  const view = fixture();
  const nodes = view.nodes;
  let admin = false;
  const parent = view.document.createElement('div');
  view.api.bind({ authorized: () => admin, epoch: () => 1, getSelected: () => ['a', 'b'], getNodes: () => nodes });
  const trigger = view.api.mount(parent);
  assert.equal(trigger.hidden, true);
  view.api.clear();
  assert.equal(trigger.isConnected, true);
  assert.equal(parent.children.length, 1);
  admin = true;
  view.api.update();
  assert.equal(trigger.hidden, false);
  assert.equal(trigger.disabled, false);
});
