import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-weekly-report.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
class Element {
  constructor(tagName = 'div') { this.tagName = tagName.toUpperCase(); }
  children = []; textContent = ''; events = {}; hidden = false;
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  addEventListener(name, callback) { this.events[name] = callback; }
  remove() {}
}
function fixture(language = 'zh-CN') {
  let admin = true, epoch = 1, copy = async () => true, reads = 0;
  let nodes = [], subs = [];
  const context = { window: {}, SubHubI18n: { getLang: () => language }, document: { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) },
    fetch() { assert.fail('local reports cannot fetch'); } };
  runInNewContext(quality, context); runInNewContext(script, context);
  const api = context.window.SubHubPanelWeeklyReport;
  api.bind({ authorized: () => admin, epoch: () => epoch, getNodes: () => { reads++; return nodes; }, getSubs: () => subs, copyText: text => copy(text) });
  const root = api.mount(new Element());
  return { api, root, get reads() { return reads; }, setNodes(value) { nodes = value; }, setSubs(value) { subs = value; }, copy(value) { copy = value; }, logout() { admin = false; epoch++; api.clear(); } };
}
const now = Date.parse('2026-12-12T12:00:00Z');
const history = (t, ok, reason) => ({ t, ok, reason });
const descendants = node => [node, ...node.children.flatMap(descendants)];
const visibleText = node => descendants(node).map(item => item.textContent).join(' ');

test('empty and missing data remain unknown and report only on explicit generation', () => {
  const view = fixture();
  assert.equal(view.reads, 0);
  assert.equal(view.root.children[2].children[1].disabled, true);
  assert.equal(view.root.children[2].children[2].disabled, true);
  assert.equal(view.root.children[4].hidden, true);
  const result = view.api.analyze(null, undefined, now);
  assert.equal(result.total, 0); assert.equal(result.successRate, null); assert.equal(result.trafficRemaining, null);
  assert.match(view.api.format(result), /未知（无样本）/);
  assert.ok(result.trend.every(bucket => bucket.samples === 0));
  view.api.generate(); assert.equal(view.reads, 1);
  assert.equal(view.root.children[2].children[1].disabled, false);
  assert.equal(view.root.children[2].children[2].disabled, false);
  assert.equal(view.root.children[4].hidden, false);
  view.api.update(); assert.equal(view.reads, 1);
  assert.equal(view.root.children[2].children[1].disabled, true);
  assert.equal(view.root.children[2].children[2].disabled, true);
  assert.equal(view.root.children[4].hidden, true);
});

test('seven-day retained TCP evidence uses the same skipped reasons and last-fourteen limit as quality', () => {
  const { api } = fixture();
  const entries = [history('2026-12-05T11:59:59Z', 0), history('2026-12-05T12:00:00Z', 1),
    history('2026-12-12T12:00:00Z', 0), history('2026-12-12T12:00:01Z', 0),
    history('2026-12-11 20:00:00', 1), history('broken', 0),
    ...['dns', 'platform_restricted', 'udp_unsupported'].map(reason => history('2026-12-11T12:00:00Z', 0, reason))];
  const result = api.analyze([{ status: 'alive', latency_ms: 15, history: entries, last_check: '2026-12-12T12:00:00Z' }], [], now);
  assert.equal(result.samples, 3); assert.equal(result.failures, 1); assert.equal(result.successRate, 66.7);
  assert.equal(result.scored, 1); assert.equal(result.alive, 1);
  const bounded = api.analyze([{ history: Array.from({ length: 30 }, () => history('2026-12-11T12:00:00Z', 1)) }], [], now);
  assert.equal(bounded.samples, 14);
});

test('impossible calendar dates do not count as weekly health or sync evidence', () => {
  const { api } = fixture();
  const now = Date.parse('2026-03-03T12:00:00Z');
  const result = api.analyze([{ history: [history('2026-02-30T12:00:00Z', 1)] }], [
    { last_sync: '2026-02-30T12:00:00Z' },
  ], now);
  assert.equal(result.samples, 0);
  assert.equal(result.syncKnown, 0);
  assert.equal(result.syncRecent, 0);
});

test('safe aggregate projection never includes arbitrary names, IDs, endpoints or origin values', () => {
  const { api } = fixture();
  const result = api.analyze([{ id: 'PRIVATE-ID', name: 'PRIVATE-NAME', server: 'PRIVATE-IP', source: 'PRIVATE-SOURCE', country: 'PRIVATE-COUNTRY', status: 'unknown', clash_latency_ms: 1 }],
    [{ name: 'PRIVATE-SUB', id: 'PRIVATE-SUB-ID', url: 'PRIVATE-URL', last_sync: 'broken' }], now);
  const text = api.format(result);
  assert.doesNotMatch(text, /PRIVATE/); assert.equal(result.quality.unknown, 1); assert.equal(result.scored, 0);
  assert.equal(result.syncKnown, 0); assert.equal(result.trafficKnown, 0);
});

test('source freshness and traffic are countable only with complete valid evidence', () => {
  const { api } = fixture();
  const result = api.analyze([], [
    { last_sync: '2026-12-11T12:00:00Z', traffic: { total: 100, upload: 10, download: 30 } },
    { last_sync: '2026-11-01T12:00:00Z', traffic: { total: 100, upload: 60, download: 60 } },
    { last_sync: '2099-01-01T12:00:00Z', traffic: { total: 100, download: 20 } },
    { traffic: { total: Infinity, upload: 0, download: 0 } },
  ], now);
  assert.equal(result.sources, 4); assert.equal(result.syncKnown, 2); assert.equal(result.syncRecent, 1);
  assert.equal(result.trafficKnown, 2); assert.equal(result.trafficRemaining, 60);
  assert.match(api.format(result), /并非本周流量或平台额度/);
});

test('input caps, invalid clock and malformed history degrade without unbounded output', () => {
  const { api } = fixture();
  assert.equal(api.analyze(Array(6000).fill({}), Array(300).fill({}), now).total, 5000);
  assert.equal(api.analyze([], Array(300).fill({}), now).sources, 100);
  for (const clock of [NaN, Infinity, -1, Number.MAX_VALUE]) {
    const value = api.analyze([{ history: [null, [], {}, { t: 3, ok: 1 }] }], [], clock);
    assert.equal(value.samples, 0); assert.ok(value.trend.length <= 8);
  }
});

test('fractional traffic counters do not become valid byte evidence when their sum is an integer', () => {
  const { api } = fixture();
  const value = api.analyze([], [{ traffic: { total: 100, upload: 0.5, download: 0.5 } }], now);
  assert.equal(value.trafficKnown, 0);
  assert.equal(value.trafficRemaining, null);
});

test('copy failure remains actionable and late clipboard work cannot repaint another login', async () => {
  const view = fixture(); view.api.generate();
  view.copy(async () => false); assert.equal(await view.api.copy(), false);
  assert.match(view.root.children[3].textContent, /手动复制/);
  let finish; view.copy(() => new Promise(resolve => { finish = resolve; }));
  const pending = view.api.copy(); view.logout(); finish(true);
  assert.equal(await pending, false); assert.equal(view.root.children[3].textContent, '');
  assert.equal(view.root.children[4].textContent, ''); assert.equal(view.root.hidden, true);
  assert.equal(view.api.generate(), false);
});

test('unavailable downloads suggest copying and logout cannot export retained data', () => {
  const view = fixture(); view.api.generate();
  assert.equal(view.api.download(), false);
  assert.match(view.root.children[3].textContent, /复制下方/);
  view.logout(); assert.equal(view.api.download(), false);
});

test('weekly visualizations provide daily text equivalents and preserve unknown sample days', () => {
  const view = fixture('en');
  const value = view.api.analyze([{ status: 'unknown', history: [history('2026-12-11T12:00:00Z', 1)] }, {}], [], now);
  assert.equal(value.nodesWithSamples, 1);
  assert.equal(value.quality.unknown, 1);
  assert.match(view.api.format(value), /Nodes with window evidence: 1 \/ 2/);
  assert.match(view.api.format(value), /no samples does not mean zero availability/);
  view.setNodes([{ status: 'unknown', history: [history(new Date().toISOString(), 1)] }, {}]);
  view.api.generate();
  const visuals = view.root.children[5];
  assert.ok(visuals.children.some(child => child.textContent === 'Seven-day TCP evidence trend'));
  assert.ok(visuals.children.some(child => child.className === 'weekly-table-scroll'));
  view.api.clear(); assert.equal(visuals.children.length, 0);
});

test('weekly report omits zero-data charts and tables but keeps measured node quality', () => {
  const empty = fixture();
  empty.api.generate();
  const emptyVisuals = empty.root.children[5];
  assert.equal(descendants(emptyVisuals).some(child => child.tagName === 'SVG' || child.tagName === 'TABLE'), false);
  assert.equal(descendants(emptyVisuals).some(child => child.tagName === 'UL'), false);
  assert.match(visibleText(emptyVisuals), /尚无节点/);

  const unmeasured = fixture();
  unmeasured.setNodes([{ status: 'unknown', history: [] }, { status: 'alive', latency_ms: 20, last_check: new Date().toISOString(), history: [] }]);
  unmeasured.api.generate();
  const unmeasuredVisuals = unmeasured.root.children[5];
  assert.equal(descendants(unmeasuredVisuals).some(child => child.tagName === 'SVG' || child.tagName === 'TABLE'), false);
  assert.equal(descendants(unmeasuredVisuals).some(child => child.tagName === 'UL'), true);
  assert.match(visibleText(unmeasuredVisuals), /暂无有效 TCP 历史/);
  assert.match(visibleText(unmeasuredVisuals), /当前节点质量分布/);
});

test('source-only reports remain available for text copying without node charts', async () => {
  const view = fixture();
  view.setSubs([{ last_sync: new Date().toISOString(), traffic: { total: 100, upload: 10, download: 30 } }]);
  let copied = '';
  view.copy(async value => { copied = value; return true; });
  view.api.generate();
  assert.match(view.root.children[4].textContent, /已加载来源：1/);
  assert.equal(view.root.children[2].children[1].disabled, false);
  assert.equal(await view.api.copy(), true);
  assert.match(copied, /已知流量剩余：60 字节/);
  assert.equal(descendants(view.root.children[5]).some(child => child.tagName === 'SVG' || child.tagName === 'TABLE'), false);
});

test('detached report controls cannot read data after update or logout', () => {
  const view = fixture();
  const stale = view.root.children[2].children[0];
  view.api.update(); stale.events.click();
  assert.equal(view.reads, 0);
  const active = view.root.children[2].children[0];
  active.events.click(); assert.equal(view.reads, 1);
  view.logout(); active.events.click(); assert.equal(view.reads, 1);
});
