import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-subscription-traffic.js', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; hidden = false; content = ''; style = {}; classes = new Set();
  classList = { add: value => this.classes.add(value) };
  constructor(tag) { this.tag = tag; }
  set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classes].join(' '); }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...values) { this.children.push(...values); }
  appendChild(value) { this.children.push(value); return value; }
  replaceChildren(...values) { this.children = values; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, value) { this.events[key] = value; }
  remove() {}
}
function fixture(subs = []) {
  const window = {}, context = {
    window,
    document: { createElement: tag => new Element(tag) },
    fetch() { assert.fail('traffic panel must not fetch'); },
    localStorage: { getItem() { assert.fail('traffic panel must not read storage'); }, setItem() { assert.fail('traffic panel must not write storage'); } },
  };
  runInNewContext(script, context);
  let authorized = true, epoch = 1;
  const api = window.SubHubPanelSubscriptionTraffic;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => subs });
  const parent = new Element('main'), root = api.mount(parent);
  return { api, root, parent, setSubs(value) { subs = value; }, logout() { authorized = false; epoch++; api.clear(); }, changeAccount() { epoch++; }, context };
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
const DAY = 86400000;
const clock = Date.parse('2026-12-12T00:00:00Z');
const current = new Date(clock - DAY).toISOString();

test('aggregates only complete safe quota snapshots and excludes identity fields', () => {
  const api = fixture().api;
  const data = api.aggregate([
    { name: 'PRIVATE_NAME', url: 'https://secret.invalid/key', id: 'PRIVATE_ID', traffic: { total: 1000, upload: 200, download: 300, expire: Math.floor((clock + DAY) / 1000) }, traffic_updated: current },
    { traffic: { total: 100, upload: 150, download: 10 }, traffic_updated: current },
    { traffic: { total: 50, upload: 1 }, traffic_updated: current },
    { traffic: { total: Number.MAX_SAFE_INTEGER + 1, upload: 0, download: 0 }, traffic_updated: current },
  ], clock);
  assert.equal(data.totalSources, 4);
  assert.equal(data.known, 2);
  assert.equal(data.unknown, 2);
  assert.equal(data.quotaTotal, 1100);
  assert.equal(data.usedTotal, 660);
  assert.equal(data.remainingTotal, 500);
  assert.equal(data.sources[0].percent, 50);
  assert.equal(data.sources[1].overQuota, true);
  assert.equal(data.sources[1].percent, 100);
  assert.equal(data.sources[0].expiryState, 'active');
  assert.equal(data.sources[2].updateState, 'fresh');
  const projection = JSON.stringify(data);
  assert.doesNotMatch(projection, /PRIVATE_NAME|PRIVATE_ID|secret\.invalid/);
});

test('freshness and expiry distinguish absent, stale, future, and expired evidence', () => {
  const data = fixture().api.aggregate([
    { traffic: { total: 10, upload: 1, download: 1 }, traffic_updated: new Date(clock - 48 * 60 * 60 * 1000 - 1).toISOString(), last_sync: current },
    { traffic: { total: 10, upload: 1, download: 1, expire: Math.floor((clock - 1) / 1000) }, traffic_updated: new Date(clock + 1).toISOString() },
    { traffic: { total: 10, upload: 1, download: 1 }, last_sync: current },
  ], clock);
  assert.equal(data.sources[0].updateState, 'stale');
  assert.equal(data.sources[0].expiryState, 'unknown');
  assert.equal(data.sources[1].updateState, 'future');
  assert.equal(data.sources[1].expiryState, 'expired');
  assert.equal(data.sources[2].updateState, 'unknown');
  assert.equal(data.freshness.unknown, 2);
});

test('empty, malformed, and overlarge data degrade safely with explicit unknown state', () => {
  const empty = fixture();
  assert.equal(empty.api.aggregate(null, clock).sources.length, 0);
  assert.match(empty.root.textContent, /暂无已加载订阅来源/);
  const unknown = fixture([null, 'bad', { traffic: { total: 12, upload: -1, download: Infinity } }]);
  assert.equal(unknown.api.aggregate([null, 'bad', { traffic: { total: 12, upload: -1, download: Infinity } }], clock).totalSources, 1);
  assert.equal(unknown.api.aggregate([{ traffic: { total: 12, upload: -1, download: Infinity } }], clock).known, 0);
  assert.match(unknown.root.textContent, /配额字段均缺失或无效/);
  assert.match(unknown.root.textContent, /更新时间未知/);
  assert.equal(unknown.api.aggregate(Array.from({ length: 150 }, () => ({ traffic: { total: 100, upload: 0, download: 0 } })), clock).totalSources, 100);
});

test('rendering is anonymized, text-equivalent, and clears on logout', () => {
  const view = fixture([{ name: 'PRIVATE_NAME', traffic: { total: 100, upload: 25, download: 25 }, traffic_updated: current }]);
  assert.match(view.root.textContent, /来源 1/);
  assert.match(view.root.textContent, /50 B \/ 100 B · 50%/);
  assert.match(view.root.textContent, /不是历史用量趋势/);
  assert.doesNotMatch(view.root.textContent, /PRIVATE_NAME/);
  const chart = descendants(view.root).find(node => node.attributes.role === 'list');
  assert.equal(chart.attributes['aria-label'], '订阅流量配额快照');
  assert.equal(descendants(view.root).filter(node => node.classes.has('panel-subscription-traffic-fill')).length, 1);
  view.logout();
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.children[1].children.length, 0);
});
