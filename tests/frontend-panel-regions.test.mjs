import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-regions.js', import.meta.url), 'utf8');
const scoring = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; hidden = false; value = ''; content = ''; parentNode = null; focused = false;
  constructor(tag, document) { this.tag = tag; this.document = document; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...values) { values.forEach(value => { value.parentNode = this; }); this.children.push(...values); }
  appendChild(value) { this.append(value); return value; }
  replaceChildren(...values) {
    if (this.contains(this.document?.activeElement)) this.document.activeElement = this.document.body;
    this.children.forEach(child => { child.parentNode = null; }); this.children = []; this.content = ''; this.append(...values);
  }
  contains(value) { return this === value || this.children.some(child => child.contains(value)); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(key, value) { this.events[key] = value; }
  focus() { this.focused = true; if (this.document) this.document.activeElement = this; }
  remove() {}
}
function fixture(initialNodes = []) {
  const document = { activeElement: null };
  document.body = new Element('body', document);
  const window = {}, context = { window, document, fetch() { assert.fail('local module must not fetch'); } };
  document.createElement = tag => new Element(tag, document);
  document.createElementNS = (_namespace, tag) => new Element(tag, document);
  runInNewContext(scoring, context); runInNewContext(script, context);
  let authorized = true, epoch = 1, nodes = initialNodes;
  const filters = [], api = window.SubHubPanelRegions;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getNodes: () => nodes, countryLabel: code => code, onCountry: code => filters.push(code) });
  const root = api.mount(new Element('main', document));
  return { api, root, filters, document, setNodes(value) { nodes = value; }, logout() { authorized = false; epoch++; api.clear(); }, changeAccount() { epoch++; }, context };
}
const descendants = root => [root, ...root.children.flatMap(descendants)];

test('local aggregate separates tested availability, score coverage and unknown labels', () => {
  const view = fixture();
  const data = view.api.aggregate([
    { country: 'JP', status: 'alive', latency_ms: 40 },
    { country: 'JP', status: 'unknown' },
    { country: '<PRIVATE>', status: 'dead', latency_ms: null },
    null, 8,
  ]);
  assert.equal(data.count, 3); assert.equal(data.unknownRegion, 1);
  const japan = data.regions[0];
  assert.equal(japan.total, 2); assert.equal(japan.successRate, 100);
  assert.equal(japan.scored, 1); assert.equal(japan.coverage, 50);
  assert.equal(typeof japan.averageScore, 'number');
  assert.equal(data.regions[1].code, 'OTHER');
});

test('empty, single node and all unevaluated states retain readable evidence boundaries', () => {
  assert.match(fixture().root.textContent, /暂无已加载节点/);
  const single = fixture([{ country: 'US', status: 'unknown', server: 'PRIVATE_SERVER' }]);
  assert.match(single.root.textContent, /地区来自节点标签/);
  assert.match(single.root.textContent, /不计作零分/);
  assert.doesNotMatch(single.root.textContent, /PRIVATE_SERVER/);
  const row = single.api.aggregate([{ country: 'US', status: 'unknown' }]).regions[0];
  assert.equal(row.successRate, null); assert.equal(row.averageScore, null); assert.equal(row.coverage, 0);
  assert.equal(descendants(single.root).filter(node => node.tag === 'svg').length, 1);
});

test('region links are keyboard buttons and stale callbacks cannot cross sessions', () => {
  const view = fixture([{ country: 'JP', status: 'alive' }]);
  const first = descendants(view.root).find(node => node.tag === 'button');
  assert.equal(first.attributes['aria-label'], '筛选地区：JP');
  first.events.click(); assert.deepEqual(view.filters, ['JP']);
  view.changeAccount(); first.events.click(); assert.deepEqual(view.filters, ['JP']);
  view.api.update(); const second = descendants(view.root).find(node => node.tag === 'button');
  view.logout(); second.events.click(); assert.deepEqual(view.filters, ['JP']);
  assert.equal(view.root.hidden, true); assert.equal(view.root.children[1].children.length, 0);
});

test('many labels use a top twelve chart with counted remainder and 5000-node scope', () => {
  const nodes = Array.from({ length: 26 }, (_, index) => ({ country: 'A' + String.fromCharCode(65 + index), status: 'unknown' }));
  const view = fixture(nodes);
  assert.equal(descendants(view.root).filter(node => node.tag === 'svg').length, 12);
  assert.match(view.root.textContent, /其余地区：14 个，合计 14 个节点/);
  assert.equal(view.api.aggregate(Array.from({ length: 6000 }, () => ({ country: 'JP' }))).count, 5000);
});

test('quality aggregate uses the shared scoring engine without accepting invalid scores', () => {
  const view = fixture();
  const now = Date.now(), node = { country: 'JP', status: 'alive', latency_ms: 50 };
  const expected = view.context.SubHubNodeQuality.scoreNodeQuality(node, now).score;
  assert.equal(view.api.aggregate([node], now).regions[0].averageScore, expected);
  view.context.SubHubNodeQuality = { scoreNodeQuality: () => ({ score: Infinity }) };
  assert.equal(view.api.aggregate([node]).regions[0].averageScore, null);
});

test('external refresh restores the focused region or moves focus to the panel heading when it disappears', () => {
  const view = fixture([{ country: 'JP', status: 'alive' }]);
  const button = descendants(view.root).find(node => node.tag === 'button');
  button.focus(); view.api.update();
  const refreshed = descendants(view.root).find(node => node.tag === 'button');
  assert.notEqual(refreshed, button);
  assert.equal(view.document.activeElement, refreshed);

  refreshed.focus(); view.setNodes([]); view.api.update();
  assert.equal(view.document.activeElement, view.root.children[0]);
  assert.equal(view.root.children[0].tabIndex, -1);
});
