import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class Element {
  children = []; attributes = {}; events = {}; hidden = false; content = '';
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, value) { this.events[key] = value; }
  remove() {}
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
function fixture(options = {}) {
  const context = { window: {}, document: { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) }, SubHubNodeQuality: { scoreNodeQuality: node => ({ score: node.score }) }, fetch() { assert.fail('map must not request data'); } };
  if (options.language) context.SubHubI18n = { getLang: options.language };
  if (options.realQuality) runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(readFileSync(new URL('../static/panel-node-map.js', import.meta.url), 'utf8'), context);
  return context.window.SubHubPanelNodeMap;
}

test('map aggregates loaded labels, preserves zero quality and separates unknown/unmapped', () => {
  const api = fixture();
  const result = api.aggregate([{ country: 'US', status: 'alive', score: 0 }, { country: 'US', score: null }, { country: 'ZZ', status: 'dead', score: 90 }, { country: 'us' }, null, []]);
  assert.equal(result.count, 4);
  assert.equal(result.unknown, 1);
  assert.equal(result.unmapped, 1);
  assert.equal(result.visible.length, 1);
  assert.equal(result.visible[0].averageScore, 0);
  assert.equal(result.visible[0].coverage, 50);
  assert.equal(result.visible[0].alive, 1);
  assert.equal(result.visible[0].unknown, 1);
  assert.equal(result.bands.excellent, 1); assert.equal(result.bands.good, 0);
  assert.equal(result.bands.watch, 1); assert.equal(result.bands.unknown, 2);
  assert.equal(api.aggregate(Array.from({ length: 6000 }, () => ({ country: 'US' }))).count, 5000);
});

test('map uses the production scorer and updates headings when language changes', () => {
  let language = 'zh';
  const api = fixture({ language: () => language, realQuality: true });
  const nodes = [{ country: 'US', status: 'alive', latency_ms: 30, last_check: new Date().toISOString(), history: [] }, { country: 'US' }];
  const data = api.aggregate(nodes);
  assert.equal(data.regions[0].averageScore, 90);
  assert.equal(data.regions[0].coverage, 50);
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(new Element('main'));
  assert.match(root.children[0].textContent, /节点地区示意地图/);
  language = 'en'; api.update();
  assert.equal(root.children[0].textContent, 'Schematic node region map');
});

test('map limits anchored points to twenty and accounts for omitted nodes', () => {
  const api = fixture();
  const codes = ['US','CA','MX','BR','AR','CL','GB','FR','DE','NL','ES','IT','CH','SE','NO','FI','PL','UA','RU','TR','IL','AE'];
  const result = api.aggregate(codes.map(country => ({ country })));
  assert.equal(result.visible.length, 20);
  assert.equal(result.omitted, 2);
  assert.equal(result.count, result.visible.reduce((sum, row) => sum + row.total, 0) + result.omitted + result.unmapped + result.unknown);
});

test('map exposes aggregate text, native filter buttons and session-safe callbacks', () => {
  const api = fixture(), parent = new Element('main');
  let owner = 1, allowed = true;
  const selected = [];
  api.bind({ authorized: () => allowed, epoch: () => owner, getNodes: () => [{ country: 'JP', name: 'SECRET-NODE', server: 'secret.example', status: 'alive', score: 80 }], onCountry: code => selected.push(code) });
  const root = api.mount(parent);
  assert.match(root.textContent, /不是实际定位/);
  assert.doesNotMatch(root.textContent, /SECRET|secret\.example/);
  const button = descendants(root).find(element => element.tag === 'button');
  assert.equal(button.type, 'button');
  button.events.click(); assert.deepEqual(selected, ['JP']);
  owner++; button.events.click(); assert.equal(selected.length, 1);
  api.update();
  const fresh = descendants(root).find(element => element.tag === 'button');
  api.update(); fresh.events.click(); assert.equal(selected.length, 1);
  const latest = descendants(root).find(element => element.tag === 'button');
  allowed = false; latest.events.click(); assert.equal(selected.length, 1);
  api.update(); assert.equal(root.hidden, true);
});

test('empty and unscored map states remain usable and CSS supports touch/focus', () => {
  const api = fixture(), parent = new Element('main');
  let nodes = [];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(parent);
  assert.match(root.textContent, /暂无节点/);
  nodes = [{ country: 'OTHER' }]; api.update();
  assert.match(root.textContent, /未知地区/);
  assert.match(root.textContent, /—/);
  assert.ok(descendants(root).some(element => element.attributes.role === 'img'));
  assert.ok(descendants(root).some(element => element.tag === 'caption'));
  assert.ok(descendants(root).some(element => element.attributes.role === 'list'));
  const css = readFileSync(new URL('../static/panel-node-map.css', import.meta.url), 'utf8');
  assert.match(css, /min-height:44px/); assert.match(css, /:focus-visible/); assert.match(css, /overflow-x:auto/);
});
