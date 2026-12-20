import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/health-analytics.js', import.meta.url), 'utf8');
const scoring = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../static/health-analytics.css', import.meta.url), 'utf8');
class ElementStub {
  children: ElementStub[] = [];
  parentNode: ElementStub | null = null;
  listeners = new Map<string, () => unknown>();
  attributes = new Map<string, string>();
  className = ''; id = ''; value = ''; type = ''; selected = false; disabled = false;
  private text = '';
  constructor(readonly tagName: string) {}
  set textContent(value: string) { this.text = value; this.replaceChildren(); }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  appendChild(child: ElementStub) { child.parentNode = this; this.children.push(child); return child; }
  append(...children: ElementStub[]) { for (const child of children) this.appendChild(child); }
  replaceChildren(...children: ElementStub[]) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...children); }
  removeChild(child: ElementStub) { this.children = this.children.filter(value => value !== child); child.parentNode = null; return child; }
  addEventListener(type: string, callback: () => unknown) { this.listeners.set(type, callback); }
  click() { return this.listeners.get('click')?.(); }
  dispatch(type: string) { return this.listeners.get(type)?.(); }
}
function fixture(options: any = {}) {
  const { ClockDate = Date, ...dependencies } = options;
  const window = {} as any;
  runInNewContext(scoring + '\n' + source, { window, document: {
    createElement: (name: string) => new ElementStub(name),
    createElementNS: (_namespace: string, name: string) => new ElementStub(name),
  }, fetch: () => { throw Error('Unexpected network request'); }, Date: ClockDate });
  const analytics = window.SubHubHealthAnalytics;
  analytics.bind({ authorized: () => true, ...dependencies });
  const root = analytics.mount(new ElementStub('main')) as ElementStub;
  return { analytics, root };
}
function find(root: ElementStub, predicate: (node: ElementStub) => boolean): ElementStub | undefined {
  if (predicate(root)) return root;
  for (const child of root.children) { const result = find(child, predicate); if (result) return result; }
}
function collect(root: ElementStub, predicate: (node: ElementStub) => boolean): ElementStub[] {
  return [...(predicate(root) ? [root] : []), ...root.children.flatMap(child => collect(child, predicate))];
}
const checked = new Date().toISOString();
const healthy = { name: '<img src=x>', country: 'JP', source: 'subscription', type: 'vless', status: 'alive', latency_ms: 22,
  last_check: checked, history: Array.from({ length: 3 }, () => ({ t: checked, ok: 1, ms: 22 })) };

test('local analytics shares quality scores, renders accessible text and never requests data', () => {
  let requests = 0;
  const navigated: string[] = [];
  const { analytics, root } = fixture({ getNodes: () => [healthy], api: () => { requests++; },
    countryLabel: () => '日本', onCountry: (country: string) => navigated.push(country) });
  assert.equal(requests, 0);
  assert.equal(root.attributes.get('aria-labelledby'), 'healthAnalyticsTitle');
  assert.match(root.textContent, /当前已加载列表 1 个节点/);
  for (const text of ['质量分布', '优秀1 个', '协议构成', 'vless', '来源构成', '订阅来源', '22 ms', '<img src=x>', '每节点最多 14 条', '日本']) assert.ok(root.textContent.includes(text), text);
  assert.doesNotMatch(source, /\.innerHTML\s*=|insertAdjacentHTML|\bfetch\s*\(|\/api\//);
  find(root, node => node.className.includes('health-analytics-action') && node.textContent.startsWith('日本'))?.click();
  assert.deepEqual(navigated, ['JP']);
  analytics.refresh(); assert.equal(requests, 0);
});

test('high-latency actions open the exact node id even when visible names collide', () => {
  const opened: string[] = [];
  const { analytics, root } = fixture({ onNode: (id: string) => opened.push(id) });
  const matching = [
    { ...healthy, id: 'node-first', name: 'Same visible name', latency_ms: 900 },
    { ...healthy, id: 'node-second', name: 'Same visible name', latency_ms: 800 },
  ];
  analytics.updateNodes(matching);
  const actions = collect(root, node => node.className.includes('health-analytics-action') && node.textContent.includes('Same visible name'));
  assert.equal(actions.length, 2);
  assert.match(actions[0].textContent, /Same visible name900 ms/);
  actions[0].click(); actions[1].click();
  assert.deepEqual(opened, ['node-first', 'node-second']);
  assert.doesNotMatch(root.textContent, /node-first|node-second/);
});

test('high-latency rows without a usable id remain descriptive and do not navigate', () => {
  let navigations = 0;
  const { analytics, root } = fixture({ onNode: () => navigations++ });
  analytics.updateNodes([{ ...healthy, name: 'No stable id' }]);
  const row = find(root, node => node.className.includes('health-analytics-row') && node.textContent.includes('No stable id'));
  assert.equal(row?.tagName, 'div');
  assert.equal(row?.className.includes('health-analytics-action'), false);
  row?.click();
  assert.equal(navigations, 0);
});

test('dashboard health-analysis action passes the stable id to the detail opener', async () => {
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function ensureHealthAnalytics()');
  const end = app.indexOf('function pageFromLocation()', start);
  assert.ok(start >= 0 && end > start);
  let bindings: any;
  const opened: string[] = [];
  const context: any = {
    healthAnalyticsStarted: false, healthAnalyticsRequest: null, authEpoch: 7,
    state: { nodes: [healthy] }, isAdmin: () => true, countryLabel: () => 'Japan',
    openDetail: (id: string) => opened.push(id), $: () => ({}),
    globalThis: { SubHubPanelDeferredAssets: { loadAsset: async () => true },
      SubHubHealthAnalytics: { bind: (value: unknown) => { bindings = value; }, mount() {}, updateNodes() {} } },
  };
  runInNewContext(app.slice(start, end) + '\nthis.runEnsure = ensureHealthAnalytics;', context);
  await context.runEnsure();
  bindings.onNode('node-second');
  assert.deepEqual(opened, ['node-second']);
});

test('empty and all-unmeasured nodes show honest compact states without a fake trend', () => {
  const { analytics, root } = fixture({ getNodes: () => [] });
  assert.match(root.textContent, /当前列表没有节点/);
  analytics.updateNodes([{ type: 'hysteria2', status: 'unknown', history: [], source: 'https://secret.invalid/token' }]);
  assert.match(root.textContent, /全部节点待评估/);
  assert.match(root.textContent, /所选窗口内暂无有效测活历史/);
  assert.match(root.textContent, /其他来源/);
  assert.doesNotMatch(root.textContent, /secret.invalid|token|NaN|Infinity/);
  assert.equal(find(root, node => node.tagName === 'svg'), undefined);
  assert.equal(find(root, node => node.className === 'health-analytics-drilldown'), undefined);
});

test('authorization loss and epoch changes clear cached nodes and block old navigation controls', () => {
  let allowed = true, epoch = 1, navigations = 0;
  const { analytics, root } = fixture({ authorized: () => allowed, epoch: () => epoch,
    getNodes: () => [{ ...healthy, id: 'protected-node' }], onNode: () => navigations++ });
  const old = find(root, node => node.className.includes('health-analytics-action') && node.textContent.includes('<img'));
  epoch++; old?.click(); assert.equal(navigations, 0);
  analytics.render([healthy]); assert.match(root.textContent, /分析暂不可用/);
  analytics.updateNodes([{ ...healthy, id: 'replacement-node', name: 'New session' }]); old?.click(); assert.equal(navigations, 0);
  allowed = false; analytics.updateNodes([healthy]); analytics.refresh();
  assert.match(root.textContent, /分析暂不可用/);
  assert.doesNotMatch(root.textContent, /<img|22 ms/);
});

test('trend aggregates only the last fourteen valid samples and matches skipped-record semantics', () => {
  const { analytics } = fixture();
  const now = Date.parse('2026-12-12T12:00:00Z');
  const report = analytics.analyze([{ ...healthy, history: [
    { t: '2026-12-10 20:00:00', ok: 0 },
    ...Array.from({ length: 10 }, () => ({ t: '2026-12-12 20:00:00', ok: 1 })),
    { t: '2026-12-12 20:00:00', ok: 0, reason: 'dns' },
    { t: '2026-12-12 20:00:00', ok: 0, reason: 'udp_unsupported' },
    { t: '2099-01-01T00:00:00Z', ok: 0 },
    { t: 'bad', ok: 0 },
  ] }], now, 14);
  assert.equal(report.trend.length, 14);
  assert.equal(report.trend[0].day, '2026-11-29');
  assert.equal(report.trend.at(-1).day, '2026-12-12');
  const active = report.trend.find((point: any) => point.day === '2026-12-12');
  assert.equal(active?.checks, 10);
  assert.equal(active?.failures, 0);
  assert.deepEqual(Array.from(report.trendDetails.find((point: any) => point.day === '2026-12-12')?.failedNodes || []), []);
});

test('trend fills each selected calendar window while keeping sample-free days disconnected', () => {
  const { analytics } = fixture();
  const now = Date.parse('2026-12-12T12:00:00Z');
  const node = { ...healthy, history: [
    { t: '2026-12-01 20:00:00', ok: 0 },
    { t: '2026-12-12 20:00:00', ok: 1 },
  ] };
  for (const [period, firstDay] of [[7, '2026-12-06'], [14, '2026-11-29'], [30, '2026-11-13']] as const) {
    const report = analytics.analyze([node], now, period);
    assert.equal(report.trend.length, period);
    assert.equal(report.trend[0].day, firstDay);
    assert.equal(report.trend.at(-1).day, '2026-12-12');
    assert.equal(report.trend.find((point: any) => point.day === '2026-12-11')?.checks, 0);
    assert.equal(report.trend.find((point: any) => point.day === '2026-12-12')?.checks, 1);
    assert.equal(report.trend.reduce((sum: number, point: any) => sum + point.checks, 0), period === 7 ? 1 : 2);
  }
});

test('single-node history displays an SVG point and keyboard-accessible daily sample details', () => {
  const { analytics, root } = fixture(); analytics.updateNodes([healthy]);
  const svg = find(root, node => node.tagName === 'svg');
  assert.equal(svg?.attributes.get('role'), 'img');
  assert.ok(find(root, node => node.tagName === 'circle'));
  assert.ok(find(root, node => node.tagName === 'summary' && node.textContent.includes('查看每日样本')));
  assert.ok(find(root, node => node.tagName === 'title' && node.textContent.includes('0/3 次失败')));
});

test('daily sample details, chart and peak preserve partial failure rates near zero and one hundred', () => {
  const { analytics, root } = fixture();
  for (const [failures, checks, share] of [[1, 2001, '<0.1%'], [2000, 2001, '>99.9%'], [1, 3, '33.3%'], [3, 3, '100%'], [0, 3, '0%']] as const) {
    const history = Array.from({ length: checks }, (_, index) => ({ t: checked, ok: index < failures ? 0 : 1 }));
    const nodes = [];
    for (let index = 0; index < history.length; index += 14) nodes.push({ ...healthy, history: history.slice(index, index + 14) });
    analytics.updateNodes(nodes);
    const label = `${failures}/${checks} 次失败（${share}）`;
    const details = find(root, node => node.className === 'health-analytics-trend-list');
    assert.ok(details?.children.some(row => row.textContent.endsWith(label)), label);
    assert.ok(details?.children.some(row => row.textContent.endsWith('无样本')));
    assert.ok(find(root, node => node.tagName === 'title' && node.textContent.endsWith(label)));
    const peak = find(root, node => node.className === 'health-analytics-trend-summary');
    assert.ok(peak?.textContent.includes(failures ? label : '未记录失败'));
  }
});

test('local aggregation bounds history work for five thousand nodes and does not mutate inventory', () => {
  const { analytics } = fixture();
  const nodes = Array.from({ length: 5000 }, (_, index) => ({ ...healthy, name: 'Node ' + index }));
  const original = JSON.stringify(nodes[0]);
  const report = analytics.analyze(nodes);
  assert.equal(report.total, 5000);
  assert.equal(report.quality.excellent, 5000);
  assert.equal(report.trend.reduce((total: number, point: any) => total + point.checks, 0), 15000);
  assert.equal(JSON.stringify(nodes[0]), original);
});

test('source comparison keeps quality coverage separate from checked-node availability', () => {
  const { analytics, root } = fixture();
  const nodes = [healthy, { ...healthy, name: 'Unchecked', status: 'unknown', latency_ms: null, last_check: null, history: [] },
    { ...healthy, source: 'manual', status: 'dead' }];
  const report = analytics.analyze(nodes);
  const subscription = report.sourceHealth.find((entry: any) => entry.key === '订阅来源');
  assert.equal(subscription.count, 2);
  assert.equal(subscription.checked, 1);
  assert.equal(subscription.alive, 1);
  assert.equal(subscription.scored, 1);
  assert.equal(subscription.quality.unknown, 1);
  analytics.updateNodes(nodes);
  assert.match(root.textContent, /来源类型健康对比/);
  assert.match(root.textContent, /有效评分覆盖 50%/);
  assert.match(root.textContent, /当前已检测存活率 100%（1\/1）/);
  assert.match(root.textContent, /非供应商排名/);
});

test('source comparison anonymizes arbitrary legacy origins and includes empty quality evidence', () => {
  const { analytics, root } = fixture();
  analytics.updateNodes([{ source: 'https://private.invalid/secret', status: 'unknown', type: 'vless' }]);
  assert.match(root.textContent, /其他来源 · 1 个节点/);
  assert.match(root.textContent, /有效评分覆盖 0%/);
  assert.match(root.textContent, /尚无已检测节点/);
  assert.doesNotMatch(root.textContent, /private.invalid|secret|NaN|Infinity/);
});

test('failure trend includes accessible sample totals and decorative sample-volume bars', () => {
  const { analytics, root } = fixture();
  analytics.updateNodes([healthy]);
  assert.match(root.textContent, /窗口内 3 次有效记录，0 次失败/);
  assert.match(root.textContent, /所选窗口的有效历史未记录失败/);
  assert.match(root.textContent, /不代表完整每日可用率/);
  const volume = find(root, node => node.className === 'health-analytics-volumes');
  assert.equal(volume?.attributes.get('aria-hidden'), 'true');
  assert.equal(volume?.children.length, 14);
});

test('failure trend names the highest observed failure day and explains sample limits', () => {
  const now = Date.parse('2026-12-16T12:00:00.000Z');
  class ClockDate extends Date {
    static now() { return now; }
  }
  const { analytics, root } = fixture({ ClockDate });
  const secondSample = now - 30 * 60 * 1000;
  const firstSample = secondSample - 30 * 60 * 1000;
  const day = new Date(secondSample + 8 * 3600000).toISOString().slice(0, 10);
  analytics.updateNodes([{ ...healthy, history: [
    { t: new Date(firstSample).toISOString(), ok: 0 }, { t: new Date(secondSample).toISOString(), ok: 1 },
  ] }]);
  assert.match(root.textContent, new RegExp(`样本内失败比例最高：${day} · 1/2 次失败（50%）`));
  assert.match(root.textContent, /样本数量有限，不代表长期可用率/);
  analytics.updateNodes([{ ...healthy, history: [] }]);
  assert.match(root.textContent, /所选窗口内暂无有效测活历史/);
});

test('daily failure drilldown aggregates nodes, keeps no-failure dates explicit and navigates by stable id', () => {
  const now = Date.parse('2026-12-21T12:00:00.000Z');
  class ClockDate extends Date { static now() { return now; } }
  const opened: string[] = [];
  const { analytics, root } = fixture({ ClockDate, onNode: (id: string) => opened.push(id) });
  const nodes = [
    { ...healthy, id: 'private-node-a', name: 'Repeated node label', history: [
      { t: '2026-12-20T09:00:00.000Z', ok: 0 }, { t: '2026-12-20T10:00:00.000Z', ok: 0 },
      { t: '2026-12-21T09:00:00.000Z', ok: 1 },
    ] },
    { ...healthy, id: 'private-node-b', name: 'No failure today', history: [
      { t: '2026-12-20T11:00:00.000Z', ok: 1 }, { t: '2026-12-21T10:00:00.000Z', ok: 1 },
    ] },
    { ...healthy, id: '', name: 'No stable id', history: [{ t: '2026-12-20T12:00:00.000Z', ok: 0 }] },
  ];
  const report = analytics.analyze(nodes, now, 14);
  const failedDay = report.trendDetails.find((item: any) => item.day === '2026-12-20');
  assert.equal(failedDay.checks, 4);
  assert.equal(failedDay.failures, 3);
  assert.deepEqual(Array.from(failedDay.failedNodes, (item: any) => [item.id, item.failures]), [
    ['private-node-a', 2], [null, 1],
  ]);

  analytics.updateNodes(nodes);
  const select = find(root, node => node.tagName === 'select' && node.attributes.get('aria-label') === '选择日期查看失败节点');
  const list = find(root, node => node.className === 'health-analytics-drilldown-list');
  const status = find(root, node => node.className === 'health-analytics-drilldown-status');
  assert.ok(select); assert.ok(list); assert.ok(status);
  assert.equal(status?.attributes.get('role'), 'status');
  assert.equal(status?.attributes.get('aria-live'), 'polite');
  assert.equal(select?.children.length, 2);
  assert.match(status?.textContent || '', /2026-12-21 · 0\/2 次失败（0%）.*涉及 0 个失败节点/);
  assert.match(list?.textContent || '', /该日有效样本没有失败节点/);
  select!.value = '2026-12-20'; select!.dispatch('change');
  assert.match(status?.textContent || '', /2026-12-20 · 3\/4 次失败（75%）.*涉及 2 个失败节点/);
  const actions = collect(list!, node => node.className.includes('health-analytics-drilldown-action'));
  assert.equal(actions.length, 1);
  assert.equal(actions[0].tagName, 'button');
  assert.match(actions[0].attributes.get('aria-label') || '', /Repeated node label，2 次失败/);
  assert.match(list?.textContent || '', /No stable id/);
  assert.doesNotMatch(root.textContent, /private-node-a|private-node-b/);
  actions[0].click();
  assert.deepEqual(opened, ['private-node-a']);
});

test('failure drilldown clears old account data and rejects detached actions after an epoch change', () => {
  const now = Date.parse('2026-12-21T12:00:00.000Z');
  class ClockDate extends Date { static now() { return now; } }
  let epoch = 1, currentNodes = [{ ...healthy, id: 'account-a-id', name: 'Private account A', history: [{ t: '2026-12-21T09:00:00.000Z', ok: 0 }] }];
  const opened: string[] = [];
  const { analytics, root } = fixture({ ClockDate, epoch: () => epoch, getNodes: () => currentNodes,
    onNode: (id: string) => opened.push(id) });
  const stale = find(root, node => node.className.includes('health-analytics-drilldown-action'));
  assert.ok(stale);
  epoch = 2;
  currentNodes = [{ ...healthy, id: 'account-b-id', name: 'Private account B', history: [{ t: '2026-12-21T10:00:00.000Z', ok: 0 }] }];
  stale!.click();
  assert.deepEqual(opened, []);
  analytics.refresh();
  assert.match(root.textContent, /Private account B/);
  assert.doesNotMatch(root.textContent, /Private account A|account-a-id/);
  const current = find(root, node => node.className.includes('health-analytics-drilldown-action'));
  current?.click();
  assert.deepEqual(opened, ['account-b-id']);
});

test('failed local snapshot reads clear stale analysis, hide raw errors and recover by retry', () => {
  let unavailable = false;
  let currentNodes = [{ ...healthy, id: 'old-node', name: 'Private previous snapshot' }];
  const opened: string[] = [];
  const { analytics, root } = fixture({ getNodes: () => {
    if (unavailable) throw new Error('private address and token');
    return currentNodes;
  }, onNode: (id: string) => opened.push(id) });
  const oldAction = find(root, node => node.className.includes('health-analytics-action') && node.textContent.includes('Private previous snapshot'));
  assert.ok(oldAction);
  assert.match(root.textContent, /Private previous snapshot/);
  unavailable = true;
  analytics.refresh();
  oldAction!.click();
  assert.deepEqual(opened, []);
  assert.match(root.textContent, /健康分析读取失败/);
  assert.match(root.textContent, /无法读取当前节点列表/);
  assert.doesNotMatch(root.textContent, /Private previous snapshot|private address|token/);
  const recalculate = find(root, node => node.tagName === 'button' && node.textContent.includes('重算当前列表'));
  assert.equal(recalculate?.disabled, false);

  unavailable = false;
  currentNodes = [{ ...healthy, id: 'new-node', name: 'Recovered current snapshot' }];
  recalculate?.click();
  assert.match(root.textContent, /Recovered current snapshot/);
  assert.doesNotMatch(root.textContent, /Private previous snapshot|private address/);
  find(root, node => node.className.includes('health-analytics-action') && node.textContent.includes('Recovered current snapshot'))?.click();
  assert.deepEqual(opened, ['new-node']);
});

test('failure drilldown bounds keyboard actions to fifty nodes and reports the remainder', () => {
  const now = Date.parse('2026-12-21T12:00:00.000Z');
  class ClockDate extends Date { static now() { return now; } }
  const opened: string[] = [];
  const { analytics, root } = fixture({ ClockDate, onNode: (id: string) => opened.push(id) });
  const nodes = Array.from({ length: 52 }, (_, index) => ({ ...healthy,
    id: 'private-overflow-' + index, name: 'Failed node ' + String(index).padStart(2, '0'),
    history: [{ t: '2026-12-20T09:00:00.000Z', ok: 0 }],
  }));
  analytics.updateNodes(nodes);
  const list = find(root, node => node.className === 'health-analytics-drilldown-list');
  const status = find(root, node => node.className === 'health-analytics-drilldown-status');
  assert.ok(list); assert.ok(status);
  const actions = collect(list!, node => node.className.includes('health-analytics-drilldown-action'));
  assert.equal(actions.length, 50);
  assert.equal(actions.every(node => node.tagName === 'button' && node.type === 'button'), true);
  assert.match(status!.textContent, /涉及 52 个失败节点/);
  assert.match(list!.textContent, /仅显示前 50 个节点；2 个节点未展开/);
  assert.match(list!.textContent, /Failed node 00/);
  assert.doesNotMatch(list!.textContent, /Failed node 51|private-overflow/);
  actions[0].click(); actions.at(-1)!.click();
  assert.deepEqual(opened, ['private-overflow-0', 'private-overflow-49']);
});

test('health report export is explicit, aggregate-only, and keeps a fixed JSON and CSV contract', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  class ClockDate extends Date { static now() { return now; } }
  const downloads: any[] = [];
  let networkCalls = 0;
  const { analytics, root } = fixture({ ClockDate, downloadFile: (payload: unknown) => downloads.push(payload), api: () => networkCalls++ });
  const privateNode = { ...healthy, id: 'private-node-id', name: 'Private display label', type: 'vless',
    source: 'https://private.invalid/secret-token', server: 'edge.private.invalid', password: 'private-credential',
    status: 'alive', latency_ms: 22, last_check: '2026-12-20T11:00:00.000Z',
    history: [{ t: '2026-12-20T09:00:00.000Z', ok: 1 }, { t: '2026-12-20T10:00:00.000Z', ok: 0 },
      { t: '2026-12-20T11:00:00.000Z', ok: 1 }] };
  analytics.updateNodes([privateNode]);
  const disclosure = find(root, node => node.tagName === 'details' && node.className === 'health-analytics-export');
  const jsonButton = find(root, node => node.attributes.get('aria-label') === '下载匿名健康分析 JSON 汇总');
  const csvButton = find(root, node => node.attributes.get('aria-label') === '下载匿名健康分析 CSV 汇总');
  const status = find(root, node => node.className === 'health-analytics-export-status');
  assert.ok(disclosure); assert.equal(disclosure.children[0].tagName, 'summary');
  assert.equal(jsonButton?.tagName, 'button'); assert.equal(csvButton?.tagName, 'button');
  assert.equal(jsonButton?.disabled, false); assert.equal(csvButton?.disabled, false);
  assert.equal(status?.attributes.get('role'), 'status'); assert.equal(status?.attributes.get('aria-live'), 'polite');
  assert.match(status?.textContent || '', /UTC\+08:00/);
  assert.equal(downloads.length, 0);
  jsonButton?.click(); csvButton?.click();
  assert.equal(downloads.length, 2); assert.equal(networkCalls, 0);
  const json = downloads[0]; const report = JSON.parse(json.content);
  assert.equal(json.filename, 'health-analysis-2026-12-20.json');
  assert.equal(report.schema, 'subhub.health-analysis.aggregate.v1');
  assert.deepEqual(Object.keys(report), ['schema', 'generated_at_utc', 'scope', 'window', 'summary', 'daily']);
  assert.deepEqual(report.scope, { kind: 'current_loaded_node_list', node_count: 1 });
  assert.deepEqual(report.window, { days: 14, day_timezone: 'UTC+08:00', per_node_history_limit: 14 });
  assert.equal(report.summary.checked_nodes, 1); assert.equal(report.summary.alive_nodes, 1);
  assert.equal(report.summary.average_tcp_latency_ms, 22);
  assert.equal(report.summary.history_samples, 3); assert.equal(report.summary.history_failures, 1);
  assert.equal(report.summary.history_failure_rate_percent, 33.3);
  assert.deepEqual(Object.keys(report.summary.quality_counts), ['excellent', 'good', 'fair', 'poor', 'unknown']);
  assert.deepEqual(Object.keys(report.daily[0]), ['day', 'samples', 'failures', 'failure_rate_percent']);
  assert.equal(report.daily.find((point: any) => point.day === '2026-12-20').failure_rate_percent, 33.3);
  for (const secret of ['private-node-id', 'Private display label', 'private.invalid', 'secret-token', 'private-credential', 'edge.private.invalid']) {
    assert.equal(json.content.includes(secret), false);
    assert.equal(downloads[1].content.includes(secret), false);
  }
  assert.equal(downloads[1].filename, 'health-analysis-2026-12-20.csv');
  const csvLines = downloads[1].content.split('\r\n');
  assert.equal(csvLines[0], 'record_type,generated_at_utc,window_days,loaded_nodes,checked_nodes,alive_nodes,alive_rate_percent,average_tcp_latency_ms,quality_excellent,quality_good,quality_fair,quality_poor,quality_unknown,history_samples,history_failures,history_failure_rate_percent,daily_date,daily_samples,daily_failures,daily_failure_rate_percent');
  assert.equal(csvLines.length, 16);
  assert.match(csvLines[1], /^summary,2026-12-20T12:00:00\.000Z,14,1,1,1,100,22,/);
  assert.ok(csvLines.some(line => line.endsWith('2026-12-20,3,1,33.3')));
  assert.match(status?.textContent || '', /CSV 汇总已交给浏览器下载/);
});

test('health report export preserves unknown values and permits a quality-only report without history', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  class ClockDate extends Date { static now() { return now; } }
  const downloads: any[] = [];
  const { analytics, root } = fixture({ ClockDate, downloadFile: (payload: unknown) => downloads.push(payload) });
  analytics.updateNodes([{ type: 'vless', source: 'manual', status: 'unknown', latency_ms: null, last_check: null, history: [] }]);
  const jsonButton = find(root, node => node.attributes.get('aria-label') === '下载匿名健康分析 JSON 汇总');
  const status = find(root, node => node.className === 'health-analytics-export-status');
  assert.equal(jsonButton?.disabled, false);
  assert.match(status?.textContent || '', /无有效测活历史/);
  jsonButton?.click();
  const report = JSON.parse(downloads[0].content);
  assert.equal(report.summary.alive_rate_percent, null);
  assert.equal(report.summary.average_tcp_latency_ms, null);
  assert.equal(report.summary.history_samples, 0);
  assert.equal(report.summary.history_failures, 0);
  assert.equal(report.summary.history_failure_rate_percent, null);
  assert.deepEqual(report.daily, []);
});

test('health report export stays disabled for empty or failed reads and clears stale account snapshots', () => {
  let allowed = true, epoch = 1, throwOnRead = false;
  const downloads: any[] = [];
  const { analytics, root } = fixture({ authorized: () => allowed, epoch: () => epoch,
    getNodes: () => { if (throwOnRead) throw new Error('private endpoint token'); return []; },
    downloadFile: (payload: unknown) => downloads.push(payload) });
  const jsonButton = find(root, node => node.attributes.get('aria-label') === '下载匿名健康分析 JSON 汇总');
  const csvButton = find(root, node => node.attributes.get('aria-label') === '下载匿名健康分析 CSV 汇总');
  const status = find(root, node => node.className === 'health-analytics-export-status');
  assert.equal(jsonButton?.disabled, true); assert.equal(csvButton?.disabled, true);
  assert.match(status?.textContent || '', /没有节点/);
  throwOnRead = true; analytics.refresh();
  assert.equal(jsonButton?.disabled, true); assert.equal(csvButton?.disabled, true);
  assert.match(status?.textContent || '', /读取失败/);
  assert.doesNotMatch(root.textContent, /private endpoint token/);

  throwOnRead = false;
  let currentNodes = [{ ...healthy, id: 'account-a-private-id', name: 'Account A private node' }];
  const guarded = fixture({ authorized: () => allowed, epoch: () => epoch, getNodes: () => currentNodes,
    downloadFile: (payload: unknown) => downloads.push(payload) });
  const staleButton = find(guarded.root, node => node.attributes.get('aria-label') === '下载匿名健康分析 JSON 汇总');
  assert.equal(staleButton?.disabled, false);
  epoch++;
  staleButton?.click();
  assert.equal(downloads.length, 0);
  assert.equal(staleButton?.disabled, true);
  assert.doesNotMatch(guarded.root.textContent, /Account A private node|account-a-private-id/);
  allowed = false; analytics.refresh();
  assert.equal(jsonButton?.disabled, true); assert.equal(csvButton?.disabled, true);
});

test('health export CSV quotes and neutralizes formula-like report dates and controls have visible keyboard focus', () => {
  const { analytics, root } = fixture();
  const report = { total: 1, checked: 0, alive: 0, average: null,
    quality: { excellent: 0, good: 0, fair: 0, poor: 0, unknown: 1 },
    trend: [{ day: '=SUM("1,2")', checks: 1, failures: 1 }] };
  const csv = analytics.createExportPayload(report, 7, Date.parse('2026-12-20T12:00:00.000Z'), 'csv');
  assert.ok(csv);
  assert.match(csv.content, /"'=SUM\(""1,2""\)"/);
  const disclosure = find(root, node => node.className === 'health-analytics-export');
  assert.ok(disclosure?.children.some(node => node.tagName === 'summary'));
  assert.match(styles, /health-analytics-export > summary:focus-visible/);
  assert.match(styles, /health-analytics-export-actions button:focus-visible/);
  assert.match(styles, /health-analytics-export-actions button \{ min-height: 44px;/);
});
