import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/health-trends-api.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; events = {}; hidden = false; value = ''; _text = '';
  constructor(tag, ownerDocument) { this.tag = tag; this.ownerDocument = ownerDocument; }
  querySelectorAll(selector) {
    const tags = selector.split(', ');
    return this.children.flatMap(child => [...(tags.includes(child.tag) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  focus() { this.ownerDocument.activeElement = this; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this._text = ''; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(key, callback) { this.events[key] = callback; }
  remove() {}
}
function payload(empty = false, now = new Date()) {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 6 * 86400000;
  const zero = { samples: 0, successes: 0, failures: 0, successRatePercent: null, medianLatencyMs: null };
  const stats = empty ? zero : { samples: 1, successes: 1, failures: 0, successRatePercent: 100, medianLatencyMs: 25 };
  return { version: 1, scope: 'selected_nodes_retained_tcp_observations', generatedAt: now.toISOString(),
    window: { days: 7, from: new Date(start).toISOString(), through: now.toISOString(), timezone: 'UTC' },
    scoring: { method: 'retained_tcp_success_percentage', minimumSamples: 3 },
    summary: { ...stats, nodeCount: empty ? 0 : 1, skippedSamples: 0, invalidSamples: 0, oversizedHistories: 0 },
    nodes: [{ id: 'PRIVATE_NODE', server: 'PRIVATE_SERVER' }], nextCursor: 'PRIVATE_CURSOR',
    buckets: Array.from({ length: 7 }, (_, index) => ({ day: new Date(start + index * 86400000).toISOString().slice(0, 10), ...(index === 0 ? stats : zero) })) };
}
function fixture(response = payload(), getNodes) {
  let admin = true, epoch = 1, handler = async () => response;
  let clock = Date.now(), language = 'zh-CN';
  const Clock = class extends Date { static now() { return clock; } };
  const requests = [], window = {};
  const document = { activeElement: null, createElement: tag => new Element(tag, document), createElementNS: (_namespace, tag) => new Element(tag, document) };
  const context = { window, document,
    Date: Clock, SubHubI18n: { getLang: () => language }, encodeURIComponent, setInterval: () => assert.fail('no polling') };
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(script, context);
  const api = window.SubHubHealthTrends;
  api.bind({ authorized: () => admin, epoch: () => epoch, getNodes, api: path => { requests.push(path); return handler(); } });
  const root = api.mount(new Element('main'));
  return { api, root, requests, setLanguage(next) { language = next; api.sync(); }, setHandler(next) { handler = next; }, changeAccount() { epoch++; admin = false; }, login() { epoch++; admin = true; }, advance(milliseconds) { clock += milliseconds; } };
}

test('language changes translate controls and live feedback while preserving the selected window', () => {
  const view = fixture();
  const [heading, controls, status] = view.root.children;
  const select = controls.children[0].children[1];
  select.value = '14';
  select.events.change();
  view.setLanguage('en');
  assert.equal(view.root.attributes['aria-label'], 'Server retained observation trends');
  assert.equal(heading.textContent, 'Server health trends');
  assert.equal(controls.children[0].children[0].textContent, 'UTC observation window');
  assert.equal(controls.children[1].textContent, 'Load trends');
  assert.deepEqual(select.children.map(option => option.textContent), ['1 day', '7 days', '14 days', '30 days']);
  assert.equal(select.value, '14');
  assert.match(status.textContent, /Window changed/);
  assert.equal(view.requests.length, 0);
});

test('language changes preserve the expanded table and focus in the same trend snapshot', async () => {
  const view = fixture();
  const [, controls, , content] = view.root.children;
  const document = content.ownerDocument;
  await view.api.refresh();
  content.querySelector('details').open = true;
  content.querySelector('summary').focus();
  view.setLanguage('en');
  assert.equal(content.querySelector('details').open, true);
  assert.equal(document.activeElement, content.querySelector('summary'));
  assert.match(document.activeElement.textContent, /View daily samples/);
  content.querySelectorAll('circle')[1].focus();
  view.setLanguage('zh-CN');
  assert.equal(document.activeElement, content.querySelectorAll('circle')[1]);
  assert.match(document.activeElement.attributes['aria-label'], /25 ms/);
  controls.children[1].focus();
  view.setLanguage('en');
  assert.equal(document.activeElement, controls.children[1]);
  const table = content.querySelector('details');
  assert.equal(table.open, true);
  await view.api.refresh();
  assert.equal(content.querySelector('details'), table);
  assert.equal(view.requests.length, 1);
  view.advance(60001);
  await view.api.refresh();
  assert.notEqual(content.querySelector('details'), table);
  assert.ok(!content.querySelector('details').open);
});

test('language sync restores roving stops only in the focused trend chart', async () => {
  const response = payload();
  response.buckets[1] = { ...response.buckets[1], samples: 1, successes: 1, failures: 0, successRatePercent: 100, medianLatencyMs: 25 };
  response.summary = { ...response.summary, samples: 2, successes: 2, failures: 0, successRatePercent: 100 };
  const view = fixture(response);
  const content = view.root.children[3];
  const document = content.ownerDocument;
  await view.api.refresh();
  const charts = content.querySelectorAll('svg').filter(chart => chart.querySelectorAll('circle').length);
  assert.equal(charts.length, 2);
  const rateChart = charts.find(chart => /成功率/.test(chart.attributes['aria-label']));
  const latencyChart = charts.find(chart => /延迟中位数/.test(chart.attributes['aria-label']));
  assert.ok(rateChart && latencyChart);
  const ratePoints = rateChart.querySelectorAll('circle');

  ratePoints[0].events.keydown({ key: 'ArrowRight', preventDefault() {} });
  view.setLanguage('en');
  const englishCharts = content.querySelectorAll('svg').filter(chart => chart.querySelectorAll('circle').length);
  const englishRate = englishCharts.find(chart => /success rate/.test(chart.attributes['aria-label']));
  const englishLatency = englishCharts.find(chart => /latency trend/.test(chart.attributes['aria-label']));
  assert.equal(document.activeElement, englishRate.querySelectorAll('circle')[1]);
  assert.deepEqual(englishRate.querySelectorAll('circle').map(point => point.attributes.tabindex), ['-1', '0']);
  assert.deepEqual(englishLatency.querySelectorAll('circle').map(point => point.attributes.tabindex), ['0', '-1']);

  englishLatency.querySelectorAll('circle')[0].events.keydown({ key: 'ArrowRight', preventDefault() {} });
  view.setLanguage('zh-CN');
  const chineseCharts = content.querySelectorAll('svg').filter(chart => chart.querySelectorAll('circle').length);
  const chineseRate = chineseCharts.find(chart => /成功率/.test(chart.attributes['aria-label']));
  const chineseLatency = chineseCharts.find(chart => /延迟中位数/.test(chart.attributes['aria-label']));
  assert.equal(document.activeElement, chineseLatency.querySelectorAll('circle')[1]);
  assert.deepEqual(chineseRate.querySelectorAll('circle').map(point => point.attributes.tabindex), ['0', '-1']);
  assert.deepEqual(chineseLatency.querySelectorAll('circle').map(point => point.attributes.tabindex), ['-1', '0']);

  const details = content.querySelector('details'); details.open = true;
  const summary = content.querySelector('summary'); summary.focus();
  view.setLanguage('en');
  assert.equal(content.querySelector('details').open, true);
  assert.equal(document.activeElement, content.querySelector('summary'));
  const summaryCharts = content.querySelectorAll('svg').filter(chart => chart.querySelectorAll('circle').length);
  assert.deepEqual(summaryCharts.find(chart => /success rate/.test(chart.attributes['aria-label'])).querySelectorAll('circle').map(point => point.attributes.tabindex), ['0', '-1']);
  assert.deepEqual(summaryCharts.find(chart => /latency trend/.test(chart.attributes['aria-label'])).querySelectorAll('circle').map(point => point.attributes.tabindex), ['0', '-1']);

  const refreshButton = view.root.children[1].children[1]; refreshButton.focus();
  view.setLanguage('zh-CN');
  assert.equal(document.activeElement, refreshButton);
});

test('language sync never revives another scope while loading or after failure', async () => {
  let id = 'first';
  const view = fixture(payload(), () => [{ id }]);
  const [, controls, status, content] = view.root.children;
  await view.api.refresh();
  view.setLanguage('en');
  assert.match(content.textContent, /Daily TCP success rate/);
  assert.match(status.textContent, /Up to 100/);
  id = 'second';
  let reject;
  view.setHandler(() => new Promise((_resolve, fail) => { reject = fail; }));
  const pending = view.api.refresh();
  view.setLanguage('zh-CN');
  assert.equal(content.textContent, '');
  assert.match(status.textContent, /正在读取/);
  assert.equal(controls.children[1].disabled, true);
  reject(new Error('PRIVATE'));
  assert.equal(await pending, false);
  view.setLanguage('en');
  assert.match(status.textContent, /Trends are unavailable/);
  assert.equal(content.textContent, '');
  assert.equal(controls.children[1].disabled, false);
  id = 'first';
  assert.equal(await view.api.refresh(), true);
  assert.match(status.textContent, /Reusing/);
  assert.match(content.textContent, /Daily TCP success rate/);
  assert.equal(view.requests.length, 2);
});

test('trends load on demand, cache for the scope and expose only bounded aggregates', async () => {
  const view = fixture();
  assert.equal(view.requests.length, 0);
  assert.equal(await view.api.refresh(), true);
  assert.deepEqual(view.requests, ['/api/health/trends?days=7&limit=50']);
  assert.match(view.root.textContent, /非全库总计|不是全库统计/);
  assert.match(view.root.textContent, /评分口径不同/);
  assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  assert.equal(await view.api.refresh(), true);
  assert.equal(view.requests.length, 1);
  assert.ok(view.root.children[3].children.some(node => node.tag === 'svg'));
  const rateChart = view.root.children[3].children.find(node => node.tag === 'svg' && node.children.some(child => child.tag === 'circle'));
  assert.match(rateChart.attributes['aria-label'], /纵轴百分比/);
  assert.deepEqual(rateChart.children.filter(child => child.tag === 'text').map(child => child.textContent), ['100%', '50%', '0%']);
  const ratePoint = rateChart.children.find(child => child.tag === 'circle');
  assert.equal(ratePoint.attributes.tabindex, '0');
  assert.match(ratePoint.attributes['aria-label'], /1 个样本，失败 0/);
  assert.match(ratePoint.children[0].textContent, /1 个样本，失败 0/);
  assert.match(view.root.textContent, /无样本日不代表故障/);
  assert.match(view.root.textContent, /完整 UTC 日采样：0\/6 天达到 3 个样本/);
  assert.match(view.root.textContent, /最长采样空白：5 天/);
  assert.match(view.root.textContent, /（未结束）/);
});

test('trend reports reject impossible dates even when the rolled timestamp matches the window', async () => {
  const response = payload(false, new Date('2026-03-02T12:00:00Z'));
  assert.equal(await fixture(response).api.refresh(), true);
  const invalid = fixture({ ...response, generatedAt: '2026-02-30T12:00:00Z' });
  assert.equal(await invalid.api.refresh(), false);
  assert.match(invalid.root.textContent, /暂不可用/);
});

test('invalid and contradictory contracts degrade without leaking payload fields', async () => {
  for (const modify of [value => { value.summary.failures = 4; }, value => { value.buckets[0].samples = Infinity; },
    value => { value.window.timezone = 'PRIVATE'; }, value => { value.buckets[0].successRatePercent = 0; },
    value => { value.buckets[1].day = 'PRIVATE'; }, value => { value.summary.medianLatencyMs = -1; },
    value => { value.window.from = new Date(Date.parse(value.generatedAt) - 5 * 86400000).toISOString().slice(0, 10) + 'T00:00:00.000Z'; }]) {
    const response = payload(); modify(response); const view = fixture(response);
    assert.equal(await view.api.refresh(), false);
    assert.match(view.root.textContent, /暂不可用/);
    assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  }
});

test('latency chart keeps gaps, zero latency and millisecond ticks separate from success rates', async () => {
  const response = payload();
  response.buckets[2] = { ...response.buckets[2], samples: 1, successes: 1, successRatePercent: 100, medianLatencyMs: 0 };
  response.summary = { ...response.summary, samples: 2, successes: 2 };
  const view = fixture(response);
  assert.equal(await view.api.refresh(), true);
  const chart = view.root.children[3].children.find(node => node.tag === 'svg' && /延迟中位数趋势/.test(node.attributes['aria-label'] || ''));
  assert.ok(chart);
  assert.deepEqual(chart.children.filter(node => node.tag === 'text').map(node => node.textContent), ['25 ms', '0 ms']);
  const points = chart.children.filter(node => node.tag === 'circle');
  assert.deepEqual(points.map(node => node.attributes.tabindex), ['0', '-1']);
  assert.ok(points.every(node => /ms$/.test(node.attributes['aria-label'])));
  const move = { key: 'ArrowRight', prevented: false, preventDefault() { this.prevented = true; } };
  points[0].events.keydown(move);
  assert.equal(move.prevented, true);
  assert.equal(view.root.children[3].ownerDocument.activeElement, points[1]);
  assert.deepEqual(points.map(node => node.attributes.tabindex), ['-1', '0']);
  const path = chart.children.find(node => node.tag === 'path').attributes.d;
  assert.equal((path.match(/M/g) || []).length, 2);
  assert.equal(path.includes('L'), false);
  assert.equal(chart.children.filter(node => node.tag === 'circle').length, 2);
});

test('trend point groups expose one tab stop and arrow among measured days', async () => {
  const response = payload();
  response.buckets[1] = { ...response.buckets[1], samples: 1, successes: 0, failures: 1, successRatePercent: 0, medianLatencyMs: null };
  response.summary = { ...response.summary, samples: 2, successes: 1, failures: 1, successRatePercent: 50 };
  const view = fixture(response);
  assert.equal(await view.api.refresh(), true);
  const chart = view.root.children[3].children.find(node => node.tag === 'svg' && node.children.some(child => child.tag === 'circle'));
  const points = chart.children.filter(node => node.tag === 'circle');
  assert.deepEqual(points.map(node => node.attributes.tabindex), ['0', '-1']);
  const move = { key: 'ArrowRight', prevented: false, preventDefault() { this.prevented = true; } };
  points[0].events.keydown(move);
  assert.equal(move.prevented, true);
  assert.equal(view.root.children[3].ownerDocument.activeElement, points[1]);
  assert.deepEqual(points.map(node => node.attributes.tabindex), ['-1', '0']);
});

test('missing endpoints and stale sessions cannot expose errors or repaint', async () => {
  const view = fixture();
  view.setHandler(async () => { throw new Error('404 PRIVATE upstream'); });
  assert.equal(await view.api.refresh(), false);
  assert.match(view.root.textContent, /现有本地健康分析仍可使用/);
  assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  let resolve; view.setHandler(() => new Promise(done => { resolve = done; }));
  const pending = view.api.refresh();
  assert.equal(await view.api.refresh(), false);
  view.changeAccount(); view.api.clear(); resolve(payload());
  assert.equal(await pending, false);
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.children[3].textContent, '');
});

test('zero evidence is empty rather than zero availability and selection is capped', async () => {
  const view = fixture(payload(true));
  assert.equal(await view.api.refresh(), true);
  assert.match(view.root.textContent, /暂无有效 TCP 样本/);
  assert.ok(!view.root.children[3].children.some(node => node.tag === 'svg'));
  assert.doesNotMatch(view.root.textContent, /成功率 0%/);
  const selected = fixture(payload(), () => Array.from({ length: 150 }, (_, index) => ({ id: 'node-' + index })));
  await selected.api.refresh();
  const query = new URL(selected.requests[0], 'https://panel.invalid');
  assert.equal(query.searchParams.get('ids').split(',').length, 100);
  assert.equal(query.searchParams.has('limit'), false);
  assert.equal(query.searchParams.has('after'), false);
});

test('role synchronization reveals controls after login without starting a request', () => {
  const view = fixture();
  view.changeAccount(); view.api.sync();
  assert.equal(view.root.hidden, true);
  view.login(); view.api.sync();
  assert.equal(view.root.hidden, false);
  assert.equal(view.requests.length, 0);
});

test('expired request cache refreshes only after the user asks again', async () => {
  const view = fixture(); await view.api.refresh();
  view.advance(60001);
  assert.equal(view.requests.length, 1);
  assert.equal(await view.api.refresh(), true);
  assert.equal(view.requests.length, 2);
});
