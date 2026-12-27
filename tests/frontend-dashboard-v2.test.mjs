import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-dashboard-v2.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/panel-dashboard-v2.css', import.meta.url), 'utf8');
const qualitySource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
let activeDocument;
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.dataset = {}; this.style = {}; this.hidden = false; this.textContent = ''; this.attributes = {}; this.events = {}; this.parentNode = null; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  appendChild(item) { if (item.parentNode) item.parentNode.children.splice(item.parentNode.children.indexOf(item), 1); this.children.push(item); item.parentNode = this; return item; }
  insertBefore(item, target) { if (item.parentNode) item.parentNode.children.splice(item.parentNode.children.indexOf(item), 1); const index = target ? this.children.indexOf(target) : -1; this.children.splice(index < 0 ? this.children.length : index, 0, item); item.parentNode = this; return item; }
  get nextSibling() { if (!this.parentNode) return null; return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] || null; }
  replaceChildren(...items) { this.children.forEach(item => { item.parentNode = null; }); this.children = []; items.forEach(item => this.appendChild(item)); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(name, callback) { this.events[name] = callback; }
  click() { this.clicked = true; this.events.click?.(); }
  querySelector(selector) {
    const value = selector.match(/data-layout-move="([^"]+)"/)?.[1];
    const all = this.children.flatMap(child => [child, ...child.children.flatMap(grandchild => [grandchild, ...grandchild.children])]);
    return all.find(child => value ? child.dataset.layoutMove === value && (!selector.includes(':not(:disabled)') || !child.disabled)
      : selector === '.panel-dashboard-v2-drag' && child.className === 'btn btn-ghost btn-sm panel-dashboard-v2-drag') || null;
  }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  focus() { this.focused = true; if (activeDocument) activeDocument.activeElement = this; }
  getBoundingClientRect() { return { top: 0, height: 100 }; }
  remove() {}
}
function fixture(getLang = () => 'zh-CN', initialStorage = new Map(), clipboard = null, fixedNow = null, browser = {}) {
  const values = new Map(initialStorage);
  let blockedStorageKey = '';
  const clock = fixedNow === null ? {} : { Date: class extends Date { static now() { return fixedNow; } } };
  const document = { activeElement: null };
  const context = { globalThis: null, SubHubI18n: { getLang }, ...clock, navigator: {
    locks: { request(_name, _options, callback) { try { return Promise.resolve(callback()); } catch (error) { return Promise.reject(error); } } },
    ...(clipboard ? { clipboard } : {}),
  },
    localStorage: { getItem: key => values.get(key) ?? null, setItem(key, value) { if (blockedStorageKey === key) throw new Error('blocked'); values.set(key, String(value)); }, removeItem: key => values.delete(key) },
    document: { ...document, createElement: tag => {
      const element = new Element(tag); browser.onElement?.(element); return element;
    }, createElementNS: () => new Element('svg') }, ...browser };
  context.globalThis = context;
  activeDocument = context.document;
  runInNewContext(qualitySource, context);
  runInNewContext(source, context);
  return { ...context.SubHubPanelDashboardV2, storage: values, document: context.document,
    blockStorageKey: key => { blockedStorageKey = key; } };
}
const now = Date.UTC(2026, 11, 12, 12);
const utcDay = offset => new Date(now + offset * 86400000).toISOString().slice(0, 10);
const walk = element => [element.textContent, ...element.children.map(walk)].join(' ');
const allElements = element => [element, ...(element.children || []).flatMap(allElements)];
const layoutProfileControl = (root, action) => allElements(root).find(item => item.dataset?.dashboardLayoutProfile === action);
const layoutProfileBatchControl = (root, name) => allElements(root).find(item =>
  item.dataset?.dashboardLayoutProfile === 'batch-item' && item.dataset.dashboardLayoutProfileName === name);
const layoutHistoryControl = (root, action) => allElements(root).find(item => item.dataset?.dashboardLayoutProfile === `history-${action}`);
const aggregateSnapshotControl = (root, action) => allElements(root).find(item => item.dataset?.dashboardAggregateSnapshot === action);
const aggregateSnapshotPointControl = (root, id, side) => allElements(root).find(item =>
  item.dataset?.dashboardAggregateSnapshotPoint === side && item.dataset.dashboardAggregateSnapshotId === id);
const dashboardGroupControl = (root, name) => allElements(root).find(item => item.dataset?.dashboardGroupComparison === name);
const dashboardGroupPanel = root => allElements(root).find(item => item.className === 'panel-dashboard-v2-group-comparison');
const dashboardGroupMetricRow = (root, key) => allElements(root).find(item => item.dataset?.dashboardGroupComparisonMetric === key);

async function queuedSnapshotFocusFixture(action) {
  const requests = [];
  let queueLocks = false;
  const api = fixture(() => 'zh-CN', new Map(), null, now, {
    navigator: { locks: { request(_name, _options, callback) {
      return queueLocks ? new Promise((resolve, reject) => requests.push({ callback, resolve, reject })) : Promise.resolve(callback());
    } } },
    onElement(element) {
      let disabled = element.disabled;
      Object.defineProperty(element, 'disabled', {
        get: () => disabled,
        set(value) {
          disabled = value;
          if (value && activeDocument?.activeElement === element) activeDocument.activeElement = activeDocument.body;
        },
      });
      element.focus = () => {
        if (!element.disabled && !element.hidden && element.isConnected !== false &&
            (element.tagName !== 'h3' || element.tabIndex === -1)) activeDocument.activeElement = element;
      };
    },
  });
  api.document.body = new Element('body');
  api.document.documentElement = new Element('html');
  api.bind({ authorized: () => true, epoch: () => 1, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const parent = new Element(), root = api.mount(parent), key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  root.closest = () => parent.hidden || parent.inert || parent.ariaHidden ? parent : null;
  await aggregateSnapshotControl(root, 'save').events.click();
  if (action === 'clear-confirm' || action === 'clear-failure') await aggregateSnapshotControl(root, 'clear').events.click();
  if (action.endsWith('failure')) api.blockStorageKey(key);
  queueLocks = true;
  const control = aggregateSnapshotControl(root, action.startsWith('save') ? 'save' : 'clear');
  return { api, root, parent, key, requests, control };
}

test('dashboard removes the unused legacy layout writer and retains guarded persistence paths', () => {
  assert.doesNotMatch(source, /\bpersistLayoutOrder\b/);
  assert.match(source, /function saveLayout\(/);
  assert.match(source, /function persistLayoutAndHistory\(/);
});

test('empty dashboard is bounded and explicitly unknown', () => {
  const api = fixture();
  const data = api.analyze(null, null, now);
  assert.equal(data.total, 0); assert.equal(data.sources, 0); assert.equal(data.availability, null); assert.equal(data.averageScore, null); assert.equal(data.remaining, null);
});

test('safe dashboard summary exposes aggregate counts without node or source details', () => {
  const api = fixture();
  const data = api.analyze([{ id: 'SECRET_NODE', host: 'private.example', status: 'alive' }], [{ name: 'SECRET_SOURCE' }], now);
  const summary = api.summaryText(data);
  assert.match(summary, /节点：1/);
  assert.match(summary, /来源：1/);
  assert.doesNotMatch(summary, /SECRET_NODE|private\.example|SECRET_SOURCE/);
});

test('pending dashboard summary copies cannot update or focus a later session', async () => {
  for (const failed of [false, true]) {
    let finish, reject, authorized = true, epoch = 1;
    const api = fixture(() => 'zh-CN', new Map(), { writeText: () => new Promise((resolve, fail) => { finish = resolve; reject = fail; }) });
    api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => 'admin', getNodes: () => [], getSubs: () => [] });
    const root = api.mount(new Element());
    root.children[2].children[1].focus();
    const pending = api.copySummary();
    authorized = false; epoch++; api.clear();
    authorized = true; api.update();
    const status = root.children[3], outside = new Element();
    status.textContent = 'New session status'; outside.focus();
    if (failed) reject(new Error('permission denied')); else finish();
    assert.equal(await pending, false);
    assert.equal(status.textContent, 'New session status');
    assert.equal(api.document.activeElement, outside);
  }
});

test('clearing the dashboard invalidates a summary copy even without an epoch change', async () => {
  let finish;
  const api = fixture(() => 'zh-CN', new Map(), { writeText: () => new Promise(resolve => { finish = resolve; }) });
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element());
  const pending = api.copySummary();
  api.clear(); api.update(); root.children[3].textContent = 'After clear';
  finish();
  assert.equal(await pending, false);
  assert.equal(root.children[3].textContent, 'After clear');
});

test('dashboard summary copies preserve focus moved elsewhere and ignore superseded failures', async () => {
  const requests = [];
  const api = fixture(() => 'zh-CN', new Map(), { writeText: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) });
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), copy = root.children[2].children[1], outside = new Element();
  copy.focus(); const first = api.copySummary(), second = api.copySummary(); outside.focus();
  requests[1].resolve(); assert.equal(await second, true);
  assert.equal(api.document.activeElement, outside);
  assert.match(root.children[3].textContent, /已复制安全摘要/);
  requests[0].reject(new Error('late failure')); assert.equal(await first, false);
  assert.match(root.children[3].textContent, /已复制安全摘要/);
  assert.equal(api.document.activeElement, outside);
});

test('dashboard summary legacy clipboard cleanup releases its temporary field after success or failure', async () => {
  for (const failed of [false, true]) {
    const document = { body: new Element('body'), execCommand() { if (failed) throw new Error('copy denied'); return true; } };
    document.createElement = tag => {
      const element = new Element(tag);
      element.select = () => { document.activeElement = element; };
      element.remove = () => {
        if (element.parentNode) element.parentNode.children.splice(element.parentNode.children.indexOf(element), 1);
        element.parentNode = null;
        if (document.activeElement === element) document.activeElement = document.body;
      };
      return element;
    };
    const api = fixture(() => 'zh-CN', new Map(), null, null, { document });
    api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [], getSubs: () => [] });
    const root = api.mount(new Element()), copy = root.children[2].children[1];
    copy.focus();
    assert.equal(await api.copySummary(), !failed);
    assert.equal(document.body.children.length, 0);
    assert.equal(document.activeElement, copy);
  }
});

test('quota snapshots format exact byte amounts with readable binary units', () => {
  const api = fixture();
  assert.equal(api.formatBytes(0), '0 B');
  assert.equal(api.formatBytes(1023), '1023 B');
  assert.equal(api.formatBytes(1024), '1.0 KiB');
  assert.equal(api.formatBytes(1048576), '1.0 MiB');
  assert.equal(api.formatBytes(1099511627776), '1.0 TiB');
  assert.equal(api.formatBytes(null), '未知');
  assert.equal(api.formatBytes(-1), '未知');
});

test('dashboard aggregates availability, quality, origins and complete quota evidence', () => {
  const api = fixture();
  const data = api.analyze([
    { status: 'alive', source: 'manual', latency_ms: 20, last_check: '2026-12-12T11:00:00Z', history: [{ t: '2026-12-12T10:00:00Z', ok: 1 }] },
    { status: 'dead', source: 'text', latency_ms: 9000, last_check: '2026-12-12T11:00:00Z' },
    { status: 'unknown', source: 'private', last_check: 'broken' },
  ], [{ last_sync: '2026-12-11T00:00:00Z', traffic: { total: 1000, upload: 100, download: 200 } }, { last_sync: '2026-10-01T00:00:00Z', traffic: { total: 100, upload: 10 } }], now);
  assert.equal(data.total, 3); assert.equal(data.alive, 1); assert.equal(data.dead, 1); assert.equal(data.unknown, 1); assert.equal(data.availability, 50);
  assert.equal(data.distribution.excellent, 1); assert.equal(data.distribution.poor, 1); assert.equal(data.distribution.unknown, 1); assert.equal(data.averageScore, 45);
  assert.equal(data.origins[0].count, 1); assert.equal(data.sourceFresh, 1); assert.equal(data.sourceStale, 1); assert.equal(data.quotaKnown, 1); assert.equal(data.remaining, 700);
});

test('dashboard quality bars use the existing base and five grade color selectors', () => {
  const api = fixture();
  api.bind({ authorized: () => true });
  const root = api.mount(new Element());
  api.render(api.analyze([{ status: 'alive', last_check: `${utcDay(0)}T11:00:00Z`, latency_ms: 20 }], [], now));
  const bars = allElements(root).filter(item => item.attributes.class?.startsWith('panel-dashboard-v2-bar '));
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  assert.deepEqual(bars.map(bar => bar.attributes.class), grades.map(grade => `panel-dashboard-v2-bar panel-dashboard-v2-${grade}`));
  assert.match(stylesheet, /\.panel-dashboard-v2-bar\s*\{[^}]*fill:/);
  for (const grade of grades) assert.match(stylesheet, new RegExp(`\\.panel-dashboard-v2-${grade}\\s*\\{[^}]*fill:`));
});

test('dashboard group aggregates use current classifications and independent probe denominators', () => {
  const api = fixture();
  const checked = `${utcDay(0)}T11:00:00Z`;
  const data = api.analyze([
    { id: 'PRIVATE_NODE_A', host: 'private-a.invalid', source: 'manual', status: 'alive', last_check: checked, latency_ms: 45,
      history: [{ t: `${utcDay(-1)}T08:00:00Z`, ok: 1 }, { t: `${utcDay(0)}T09:00:00Z`, ok: 0 }] },
    { id: 'PRIVATE_NODE_B', source: 'text', status: 'dead', last_check: checked, latency_ms: 60,
      history: [{ t: `${utcDay(0)}T10:00:00Z`, ok: 0 }] },
    { id: 'PRIVATE_NODE_C', source: 'PRIVATE_ORIGIN', status: 'pending', history: [{ t: checked, ok: 0, reason: 'dns' }] },
    { id: 'PRIVATE_NODE_D', source: 'demo', status: 'alive', last_check: checked, latency_ms: 80,
      history: [{ t: `${utcDay(0)}T09:30:00Z`, ok: 1 }] },
  ], [], now);
  const groups = data.groupComparisons;
  assert.equal(groups.source.manual.nodes, 1);
  assert.equal(groups.source.manual.samples, 2);
  assert.equal(groups.source.manual.failures, 1);
  assert.equal(groups.source.sample.nodes, 1, 'demo and sample use one safe display category');
  assert.equal(groups.source.other.nodes, 1);
  assert.equal(groups.status.alive.nodes, 2);
  assert.equal(groups.status.alive.samples, 3);
  assert.equal(groups.status.alive.failures, 1);
  assert.equal(groups.status.dead.availability, 0);
  assert.equal(groups.status.dead.failureRate, 100);
  assert.equal(groups.status.unknown.nodes, 1);
  assert.equal(groups.status.unknown.failureRate, null, 'excluded DNS history is not turned into a zero failure rate');
  assert.equal(groups.quality.unknown.nodes, 1);
  assert.equal(Object.values(groups.quality).reduce((total, group) => total + group.nodes, 0), data.total);
  assert.doesNotMatch(JSON.stringify(groups), /PRIVATE_NODE|private-a|PRIVATE_ORIGIN/);
});

test('dashboard group comparison is accessible, switchable and uses per-metric denominators', () => {
  let language = 'zh-CN';
  const api = fixture(() => language, new Map(), null, now);
  const checked = `${utcDay(0)}T11:00:00Z`;
  const nodes = [
    { id: 'HIDDEN_ALIVE', name: 'Hidden host', source: 'manual', status: 'alive', last_check: checked, latency_ms: 40,
      history: [{ t: `${utcDay(-1)}T10:00:00Z`, ok: 1 }] },
    { id: 'HIDDEN_DEAD', url: 'https://secret.invalid/key', source: 'text', status: 'dead', last_check: checked, latency_ms: 70,
      history: [{ t: `${utcDay(-1)}T10:00:00Z`, ok: 0 }] },
    { id: 'HIDDEN_UNKNOWN', source: 'PRIVATE_RAW_ORIGIN', status: 'pending' },
  ];
  const data = api.analyze(nodes, [], now);
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => nodes, getSubs: () => [], filtered: () => true });
  const root = api.mount(new Element());
  api.render(data, true);
  let panel = dashboardGroupPanel(root);
  assert.ok(panel);
  assert.equal(panel.getAttribute('aria-labelledby'), 'panel-dashboard-v2-group-comparison-title');
  const tableHost = allElements(panel).find(item => item.className === 'panel-dashboard-v2-group-comparison-table-host');
  assert.equal(tableHost.getAttribute('role'), 'region');
  assert.equal(tableHost.getAttribute('tabindex'), '0');
  assert.match(tableHost.getAttribute('aria-label'), /横向滚动|scroll horizontally/);
  tableHost.focus();
  api.update();
  const refreshedPanel = dashboardGroupPanel(root);
  const refreshedTableHost = allElements(refreshedPanel).find(item => item.className === 'panel-dashboard-v2-group-comparison-table-host');
  assert.equal(api.document.activeElement, refreshedTableHost, 'refresh keeps keyboard focus on the rebuilt scroll region');
  panel = refreshedPanel;
  assert.match(walk(panel), /当前节点筛选范围/);
  const dimension = dashboardGroupControl(panel, 'dimension');
  assert.deepEqual(dimension.children.map(option => option.value), ['source', 'status', 'quality']);
  assert.equal(dashboardGroupControl(panel, 'status').getAttribute('aria-live'), 'polite');
  assert.equal(dashboardGroupControl(panel, 'swap').tagName, 'button');
  assert.match(walk(panel), /质量评分|7 日有效 TCP 样本/);
  assert.match(walk(dashboardGroupMetricRow(panel, 'availability')), /未知|%/);
  assert.match(walk(dashboardGroupMetricRow(panel, 'failureRate')), /%|未知/);
  assert.match(walk(panel), /小样本提示/);
  assert.doesNotMatch(walk(panel), /HIDDEN_|secret\.invalid|PRIVATE_RAW_ORIGIN|Hidden host/);

  dimension.value = 'status';
  dimension.events.change();
  const statusDimension = dashboardGroupControl(panel, 'dimension');
  assert.equal(statusDimension.value, 'status');
  assert.equal(api.document.activeElement, statusDimension, 'dimension focus survives rebuilding its dependent controls');
  const left = dashboardGroupControl(panel, 'left');
  left.value = 'unknown'; left.events.change();
  assert.equal(api.document.activeElement, dashboardGroupControl(panel, 'left'));
  const right = dashboardGroupControl(panel, 'right');
  right.value = 'dead'; right.events.change();
  assert.equal(api.document.activeElement, dashboardGroupControl(panel, 'right'));
  assert.match(dashboardGroupControl(panel, 'status').textContent, /待检测.*1 个节点.*失效.*1 个节点/);
  assert.match(walk(dashboardGroupMetricRow(panel, 'availability')), /未知（无有效样本）.*0 \/ 1 · 0\.0%/);
  assert.match(walk(dashboardGroupMetricRow(panel, 'failureRate')), /未知（无有效样本）.*100\.0%/);

  dashboardGroupControl(panel, 'swap').events.click();
  assert.equal(api.document.activeElement, dashboardGroupControl(panel, 'swap'));
  assert.match(walk(panel), /失效 与 待检测/);
  api.update();
  assert.equal(api.document.activeElement, dashboardGroupControl(dashboardGroupPanel(root), 'swap'),
    'dashboard refresh preserves focus on the rebuilt comparison control');
  language = 'en';
  api.render(data, true);
  assert.match(walk(dashboardGroupPanel(root)), /Current node group comparison.*Group by.*Group A.*Group B/);
  assert.match(walk(dashboardGroupPanel(root)), /current node-filter scope/);
  assert.equal(api.document.activeElement, dashboardGroupControl(dashboardGroupPanel(root), 'swap'));
});

test('dashboard group grade differences use percentage points and absent score averages stay unknown', () => {
  const api = fixture();
  const data = api.analyze([{ status: 'alive', source: 'manual' }, { status: 'dead', source: 'text' }], [], now);
  const gradeGroup = (excellent, good) => ({
    nodes: 10, alive: 10, dead: 0, unknown: 0, stale: 0, scored: 10, averageScore: 80,
    scoreCoverage: 100, grades: { excellent, good, fair: 0, poor: 0, unknown: 10 - excellent - good },
    availability: 100, sampledNodes: 0, sampleCoverage: 0, samples: 0, failures: 0, failureRate: null,
  });
  data.groupComparisons.quality.excellent = gradeGroup(6, 4);
  data.groupComparisons.quality.good = gradeGroup(2, 8);
  api.bind({ authorized: () => true });
  const root = api.mount(new Element());
  api.render(data);
  const panel = dashboardGroupPanel(root);
  const dimension = dashboardGroupControl(panel, 'dimension');
  dimension.value = 'quality'; dimension.events.change();
  const excellentRow = dashboardGroupMetricRow(panel, 'grade:excellent');
  assert.match(walk(excellentRow), /6 \/ 10 · 60%.*2 \/ 10 · 20%.*−40 个百分点/);

  data.groupComparisons = {};
  api.render(data);
  const emptyPanel = dashboardGroupPanel(root);
  const emptyDimension = dashboardGroupControl(emptyPanel, 'dimension');
  emptyDimension.value = 'quality'; emptyDimension.events.change();
  const averageScoreRow = dashboardGroupMetricRow(emptyPanel, 'averageScore');
  assert.match(walk(averageScoreRow), /未知（无评分节点）/);
  assert.doesNotMatch(walk(averageScoreRow), /undefined\s*\/ 100/);
});

test('dashboard group comparison marks empty denominators unknown and reports truncation bounds', () => {
  const api = fixture();
  const data = api.analyze([{ source: 'manual', status: 'alive' }, { source: 'unknown-private', status: 'pending' }], [], now);
  api.bind({ authorized: () => true });
  const root = api.mount(new Element());
  api.render(data);
  const panel = dashboardGroupPanel(root);
  const dimension = dashboardGroupControl(panel, 'dimension');
  dimension.value = 'source'; dimension.events.change();
  const left = dashboardGroupControl(panel, 'left'), right = dashboardGroupControl(panel, 'right');
  left.value = 'url'; left.events.change();
  dashboardGroupControl(panel, 'right').value = 'manual'; dashboardGroupControl(panel, 'right').events.change();
  assert.match(walk(dashboardGroupMetricRow(panel, 'availability')), /未知（无有效样本）/);
  assert.match(walk(dashboardGroupMetricRow(panel, 'failureRate')), /未知（无有效样本）/);
  assert.match(walk(panel), /未知（无节点）/);

  const many = Array.from({ length: 5001 }, (_, index) => ({ status: 'alive', source: index < 5000 ? 'manual' : 'private-outside-bound' }));
  const bounded = api.analyze(many, [], now);
  assert.equal(bounded.nodesTruncated, true);
  assert.equal(bounded.groupComparisons.source.manual.nodes, 5000);
  assert.equal(bounded.groupComparisons.source.other.nodes, 0);
});

test('quota coverage separates exhausted snapshots from missing fields, even without loaded nodes', () => {
  let language = 'zh-CN';
  const api = fixture(() => language);
  const sources = [
    { total: 1024, upload: 100, download: 924 },
    { total: 100, upload: 0, download: 120 },
    { total: 4096, upload: 1024, download: 2048 },
    { total: 800, upload: 1 },
    { total: 0, upload: 0, download: 0 },
  ].map(traffic => ({ name: 'PRIVATE_SOURCE', traffic, last_sync: '2026-12-12T11:00:00Z' }));
  api.bind({ authorized: () => true });
  const root = api.mount(new Element());
  const data = api.analyze(null, sources, now);
  assert.equal(data.quotaExhausted, 2);
  assert.equal(data.remaining, 1024);
  api.render(data);
  assert.match(walk(root), /供应商剩余配额快照合计 1.0 KiB 3 \/ 5 个来源字段完整/);
  assert.match(walk(root), /优先关注.*配额已用尽的来源数为 2/);
  assert.doesNotMatch(walk(root), /PRIVATE_SOURCE/);
  language = 'en'; api.render(data);
  assert.match(walk(root), /3 \/ 5 complete source snapshots/);
  assert.match(walk(root), /Sources with exhausted quota in the snapshot: 2/);
  api.render(api.analyze(null, sources.slice(3), now));
  assert.match(walk(root.children[4]), /Unknown 0 \/ 2 complete source snapshots/);
  assert.doesNotMatch(walk(root.children[4]), /exhausted quota|safe numeric range/);
});

test('remaining quota overflow never presents a partial sum as a total', () => {
  const api = fixture();
  api.bind({ authorized: () => true });
  const root = api.mount(new Element());
  const sources = [Number.MAX_SAFE_INTEGER, 1, 5].map(total => ({ traffic: { total, upload: 0, download: 0 } }));
  for (const ordered of [sources, [...sources].reverse()]) {
    const data = api.analyze([], ordered, now);
    assert.equal(data.quotaKnown, 3);
    assert.equal(data.remaining, null);
    api.render(data);
    assert.match(walk(root), /未知 3 \/ 3 个来源字段完整。合计超出安全计算范围/);
  }
});

test('stale status follows scoring freshness when history exists without last_check and rejects far-future checks', () => {
  const api = fixture();
  const data = api.analyze([
    { status: 'alive', latency_ms: 20, history: [{ t: '2026-12-12T11:00:00Z', ok: 1 }] },
    { status: 'alive', latency_ms: 20, last_check: '2026-12-12T12:30:00Z', history: [{ t: '2026-12-12T11:00:00Z', ok: 1 }] },
  ], [], now);
  assert.equal(data.stale, 1);
  assert.equal(data.distribution.unknown, 0);
});

test('only opening the deferred dashboard reads local data, and only manual refresh announces counts', () => {
  const api = fixture(); let reads = 0;
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => { reads++; return []; }, getSubs: () => [] });
  assert.equal(reads, 0);
  const parent = new Element(); const root = api.mount(parent); assert.equal(root.hidden, false); assert.equal(reads, 1);
  const status = root.children[3], content = root.children[4];
  assert.equal(content.getAttribute('aria-busy'), 'false'); assert.match(walk(content), /暂无面板数据/);
  assert.equal(status.textContent, '');
  const data = api.refresh(); assert.equal(data.total, 0); assert.equal(reads, 2);
  assert.equal(status.getAttribute('role'), 'status'); assert.equal(status.getAttribute('aria-live'), 'polite'); assert.equal(status.getAttribute('aria-atomic'), 'true');
  assert.equal(content.getAttribute('aria-live'), null);
  root.children[2].events.click(); assert.match(status.textContent, /仪表盘已刷新，包含 0 个节点和 0 个来源/);
  api.bind({ authorized: () => false, epoch: () => 2, getNodes: () => [], getSubs: () => [] }); api.update(); assert.equal(root.hidden, true);
  assert.equal(status.textContent, '');
});

test('dashboard reloads local scope on return and as pending node and source lists arrive', async () => {
  let mount, language = 'zh-CN';
  const api = fixture(() => language);
  const state = { me: { authenticated: true }, page: 'dashboard', nodeQueryKey: null, nodes: [], subs: [],
    filters: { q: 'PRIVATE_QUERY' }, selected: new Set() };
  const requests = [];
  const context = { state, authEpoch: 1, isAdmin: () => true, SubHubPanelDashboardV2: api,
    SubHubPanelDeferredAssets: { register(name, callback) { assert.equal(name, 'dashboardV2'); mount = callback; } },
    window: { scrollTo() {} }, location: {}, history: { pushState() {} }, URLSearchParams,
    $: () => ({}), $$: () => [], clearSortedNodeCache() {}, updateBatchBar() {}, refreshNodeFacets() {},
    renderNodes() {}, renderSubs() {}, renderTraffic() {}, refreshSummary() {}, api: path => new Promise(resolve => requests.push({ path, resolve })) };
  const section = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
  runInNewContext([
    section('const VALID_PAGES', 'function navigateFromLocation('),
    section('let nodeLoadFailNotified', 'const FAIL_REASON_LABELS'),
    section('let subLoadRequest', "$('#btnRefreshSubs').addEventListener"),
    section("globalThis.SubHubPanelDeferredAssets?.register('dashboardV2'", "globalThis.SubHubPanelDeferredAssets?.register('nodeCompareV2'"),
  ].join('\n'), context);
  const parent = new Element();
  mount(parent);
  const root = parent.children[0], status = root.children[3];
  assert.equal(requests.length, 0);
  assert.match(walk(root), /节点列表尚未加载/);
  assert.match(walk(root), /来源列表尚未加载/);
  assert.doesNotMatch(walk(root), /暂无面板数据|节点总数|无来源/);
  root.children[2].events.click();
  assert.doesNotMatch(status.textContent, /0 个节点|0 个来源/);
  const nodes = context.loadNodes(), subs = context.loadSubs();
  assert.deepEqual(requests.map(request => request.path), ['/api/nodes?q=PRIVATE_QUERY', '/api/subs']);
  requests[0].resolve({ total: 0, nodes: [] });
  await nodes;
  assert.match(walk(root), /没有符合筛选的节点/);
  assert.doesNotMatch(walk(root), /PRIVATE_QUERY|暂无面板数据|无来源/);
  requests[1].resolve({ subs: [{ name: 'PRIVATE_SOURCE' }] });
  await subs;
  assert.match(walk(root), /来源状态 0 \/ 1/);
  assert.doesNotMatch(walk(root), /尚未加载|PRIVATE/);
  assert.equal(status.textContent, '');
  state.page = 'nodes';
  const reload = context.loadNodes();
  requests[2].resolve({ total: 1, nodes: [{ id: 'PRIVATE_ID', status: 'alive' }] });
  await reload;
  assert.match(walk(root), /没有符合筛选的节点/);
  context.goto('dashboard');
  assert.match(walk(root), /节点总数 1/);
  assert.match(walk(root), /仅汇总筛选后的节点/);
  assert.doesNotMatch(walk(root), /PRIVATE|没有符合筛选的节点/);
  root.children[2].events.click();
  assert.match(status.textContent, /1 个节点和 1 个来源/);
  language = 'en'; api.update();
  assert.equal(status.textContent, '');
  assert.equal(root.getAttribute('aria-label'), 'Dashboard overview');
  assert.match(walk(root), /Panel dashboard.*Refresh dashboard.*Filtered nodes only/);
  state.nodeQueryKey = ''; api.update();
  assert.doesNotMatch(walk(root), /Filtered nodes only|尚未加载|PRIVATE/);
  assert.equal(requests.length, 3);
});

test('seven-day dashboard evidence excludes skipped, invalid, future and out-of-window history', () => {
  const api = fixture();
  const data = api.analyze([{ history: [
    { t: `${utcDay(-6)}T00:00:00Z`, ok: 1 },
    { t: `${utcDay(0)}T11:00:00Z`, ok: 0 },
    { t: `${utcDay(0)}T11:30:00Z`, ok: 1 },
    { t: `${utcDay(0)}T13:00:00Z`, ok: 0 },
    { t: `${utcDay(-7)}T23:59:59Z`, ok: 0 },
    { t: `${utcDay(0)}T11:00:00Z`, ok: 0, reason: 'dns' },
    { t: `${utcDay(0)}T11:00:00Z`, ok: 0, reason: 'udp_unsupported' },
    { t: `${utcDay(0)}T11:00:00Z`, ok: 0, reason: 'platform_restricted' },
    { t: 'bad', ok: 0 },
    { t: `${utcDay(0)}T11:00:00Z`, ok: false },
  ] }], [], now);
  assert.equal(data.recentTrend.length, 7);
  assert.equal(data.recentTrend[0].day, utcDay(-6));
  assert.equal(data.recentTrend[0].samples, 1);
  assert.equal(data.recentTrend[6].samples, 2);
  assert.equal(data.recentTrend[6].failures, 1);
  assert.equal(data.recentTrend[1].samples, 0);
  assert.equal(data.recentEvidence.completeDays, 1);
  assert.equal(data.recentEvidence.sampledDays, 2);
  assert.equal(data.recentEvidence.samples, 3);
  assert.equal(data.recentEvidence.failures, 1);
  assert.equal(data.recentEvidence.partialSamples, 2);
  assert.equal(data.recentEvidence.partialFailures, 1);
  assert.equal(data.recentEvidence.failureRate, 33.3);
});

test('seven-day dashboard evidence excludes impossible calendar dates', () => {
  const api = fixture();
  const invalid = '2026-02-30T12:00:00Z';
  const result = api.analyze([{ history: [{ t: invalid, ok: 1 }] }], [{ last_sync: invalid }], Date.parse('2026-03-03T12:00:00Z'));
  assert.equal(result.sources, 1);
  assert.ok(result.recentTrend.every(day => day.samples === 0));
  assert.equal(result.sourceFresh, 0);
  assert.equal(result.sourceStale, 1);
});

test('rare failures remain visible on cards, daily evidence and the distribution legend', () => {
  const api = fixture();
  api.bind({ authorized: () => true });
  const root = api.mount(new Element());
  const checked = `${utcDay(-1)}T23:00:00Z`;
  const healthy = { source: 'manual', status: 'alive', last_check: checked, latency_ms: 20, history: [{ t: checked, ok: 1 }] };
  const failed = { source: 'text', status: 'dead', last_check: checked, history: [{ t: checked, ok: 0 }] };
  api.render(api.analyze([...Array(2000).fill(healthy), failed], [], now));
  const output = walk(root);
  assert.match(output, /可用率 >99\.9% 2000 存活/);
  assert.match(output, /7 日测活失败率 <0\.1% 1 \/ 2001/);
  assert.match(output, new RegExp(`最近完整 UTC 日 ${utcDay(-1)}：1 / 2001 次失败 · <0\\.1%`));
  assert.match(output, new RegExp(`样本日失败比例最高：${utcDay(-1)} · 1 / 2001 · <0\\.1%`));
  assert.match(output, new RegExp(`${utcDay(-1)} 1 / 2001 · <0\\.1%`));
  assert.match(output, /较差: 1 \/ 2001 · <0\.1%/);
  assert.match(output, /手动添加: 2000 \/ 2001 · >99\.9%/);
  const failureCard = () => root.children[4].children[0].children[1].children.find(card => card.children[0].textContent === '7 日测活失败率');
  assert.match(failureCard().className, /is-warn/);
  api.render(api.analyze([healthy], [], now));
  assert.match(walk(root), /可用率 100%.*7 日测活失败率 0%/);
  assert.match(failureCard().className, /is-good/);
});

test('dashboard widget order supports keyboard moves, drag drops, persistence and reset', () => {
  const api = fixture(); const parent = new Element();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(parent), content = root.children[4], reset = root.children[5];
  const order = () => content.children.map(widget => widget.dataset.dashboardWidget);
  assert.deepEqual(order().slice(0, 4), ['metrics', 'attention', 'generated', 'distribution']);
  const before = content.children[1];
  before.querySelector('[data-layout-move="earlier"]').events.click();
  assert.deepEqual(order().slice(0, 3), ['attention', 'metrics', 'generated']);
  assert.match(root.children[3].textContent, /优先关注 已移至第 1 项，共 6 项/);
  assert.equal(before.querySelector('[data-layout-move="earlier"]').disabled, true);
  assert.equal(api.document.activeElement, before.querySelector('[data-layout-move="later"]'),
    'moving to the first position restores focus to the available opposite move button');
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')), ['scope-nodes', 'scope-sources', 'empty', 'attention', 'limit', 'metrics', 'generated', 'distribution', 'evidence', 'origins']);

  const first = content.children[0], target = content.children[2];
  first.children[0].children[0].events.dragstart({ dataTransfer: { setData() {}, effectAllowed: '' } });
  target.events.drop({ preventDefault() {}, clientY: 90, dataTransfer: { getData: () => first.dataset.dashboardWidget } });
  assert.equal(order()[2], 'attention');
  assert.match(root.children[3].textContent, /优先关注 已移至第 3 项，共 6 项/);
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')), ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'generated', 'attention', 'distribution', 'evidence', 'origins']);
  reset.events.click();
  assert.deepEqual(order(), ['metrics', 'attention', 'generated', 'distribution', 'evidence', 'origins']);
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')), ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins']);
  assert.equal(reset.disabled, true);
  assert.equal(api.document.activeElement, root.children[2].children[0],
    'reset returns focus to the available refresh action instead of its now-disabled button');
});

test('named dashboard layout profiles save, rename, apply and delete local widget orders', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const parent = new Element(), root = api.mount(parent), content = root.children[4];
  const order = () => content.children.map(widget => widget.dataset.dashboardWidget);
  const completeOrder = () => {
    const visible = order(), visibleSet = new Set(visible);
    let nextVisible = 0;
    return ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins']
      .map(id => visibleSet.has(id) ? visible[nextVisible++] : id);
  };
  const key = 'subhub_dashboard_layout_profiles_v1:alice';
  const list = layoutProfileControl(root, 'list');
  const name = layoutProfileControl(root, 'name');
  const save = layoutProfileControl(root, 'save');
  const apply = layoutProfileControl(root, 'apply');
  const update = layoutProfileControl(root, 'update');
  const remove = layoutProfileControl(root, 'delete');
  const previewSummary = layoutProfileControl(root, 'preview-summary');

  assert.equal(list.disabled, true, 'an empty profile selector is not an action target');
  name.value = '运维看板'; name.events.input();
  save.events.click();
  let stored = JSON.parse(api.storage.get(key));
  assert.equal(stored.schema, 'subhub.dashboard-layout-profiles.v3');
  assert.equal(stored.version, 3);
  assert.deepEqual(stored.profiles[0], { name: '运维看板', order: completeOrder(), versions: [], tags: [], favorite: false });
  assert.equal(list.disabled, false, 'saving the first profile restores the selector');
  const initialOrder = stored.profiles[0].order;
  assert.equal(list.value, '运维看板');
  assert.equal(apply.disabled, false);

  const metrics = content.children.find(widget => widget.dataset.dashboardWidget === 'metrics');
  metrics.querySelector('[data-layout-move="later"]').events.click();
  const changedOrder = completeOrder();
  assert.notDeepEqual(changedOrder, stored.profiles[0].order);
  name.value = '每日巡检'; name.events.input();
  update.events.click();
  stored = JSON.parse(api.storage.get(key));
  assert.deepEqual(stored.profiles[0].name, '每日巡检');
  assert.deepEqual(stored.profiles[0].order, changedOrder);
  assert.deepEqual(stored.profiles[0].versions[0].order, initialOrder);
  assert.equal(stored.profiles[0].versions[0].reason, 'update');
  assert.equal(list.value, '每日巡检');

  name.value = '每日巡检'; name.events.input();
  assert.equal(save.disabled, true, 'a case-insensitive duplicate cannot be saved as a new profile');
  api.resetLayout();
  assert.notDeepEqual(order(), changedOrder);
  assert.match(previewSummary.textContent, /将调整 2 个组件的位置/);
  const preview = layoutProfileControl(root, 'preview');
  const previewItems = allElements(preview).filter(item => item.dataset?.dashboardLayoutPreviewItem);
  assert.deepEqual(previewItems.map(item => item.dataset.dashboardLayoutPreviewItem), ['attention', 'metrics']);
  assert.match(walk(preview), /优先关注.*当前看板第 6 项 → 应用后第 4 项/);
  assert.match(walk(preview), /关键指标.*当前看板第 4 项 → 应用后第 6 项/);
  apply.events.click();
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')), changedOrder, 'applying a profile restores all widget positions including currently hidden widgets');
  assert.deepEqual(order(), changedOrder.filter(id => order().includes(id)));
  assert.match(previewSummary.textContent, /与当前看板顺序一致/);
  const beforeDeleteOrder = order();
  remove.events.click();
  assert.match(remove.textContent, /再次确认删除/);
  assert.equal(JSON.parse(api.storage.get(key)).profiles.length, 1);
  remove.events.click();
  assert.deepEqual(JSON.parse(api.storage.get(key)).profiles, []);
  assert.deepEqual(order(), beforeDeleteOrder, 'deleting a profile does not change the active layout');
  assert.equal(list.disabled, true, 'deleting the final profile disables the empty selector');
  assert.equal(api.document.activeElement, name, 'deleting the final profile restores focus to the usable name field');
});

test('layout profile tags normalize, search, favorite-pin, and survive updates', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element());
  const name = layoutProfileControl(root, 'name'), tags = layoutProfileControl(root, 'tags');
  const save = layoutProfileControl(root, 'save'), list = layoutProfileControl(root, 'list');
  const search = layoutProfileControl(root, 'search');
  assert.equal(search.getAttribute('aria-keyshortcuts'), '/ Escape ArrowDown Enter');
  assert.equal(search.getAttribute('aria-describedby'), layoutProfileControl(root, 'search-status').id);
  name.value = 'Morning board'; name.events.input(); tags.value = 'Ops, ops'; tags.events.input();
  assert.equal(save.disabled, true, 'case-insensitive duplicate labels cannot be saved');
  save.events.click();
  assert.equal(api.storage.has('subhub_dashboard_layout_profiles_v1:alice'), false, 'invalid labels do not create a partial profile');
  for (const value of ['one,two,three,four,five,six,seven', 'x'.repeat(25), 'bad\u0001label']) {
    tags.value = value; tags.events.input();
    assert.equal(save.disabled, true, 'tag count, length, and control-character limits are enforced before save');
    save.events.click();
    assert.equal(api.storage.has('subhub_dashboard_layout_profiles_v1:alice'), false);
  }
  tags.value = '  Cafe\u0301 , 运维  '; tags.events.input();
  save.events.click();
  let archive = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  assert.equal(archive.schema, 'subhub.dashboard-layout-profiles.v3');
  assert.deepEqual(archive.profiles[0].tags, ['Café', '运维']);
  assert.equal(archive.profiles[0].favorite, false);

  name.value = 'Night board'; name.events.input(); tags.value = 'nightly'; tags.events.input(); save.events.click();
  search.value = 'CAFÉ'; search.events.input();
  assert.deepEqual(list.children.map(option => option.value), ['', 'Morning board'], 'search is case-insensitive and includes NFC-normalized tags');
  assert.match(layoutProfileControl(root, 'search-status').textContent, /匹配 1 \/ 2/);
  search.value = 'name:morning tag:运维'; search.events.input();
  assert.deepEqual(list.children.map(option => option.value), ['', 'Morning board'], 'scoped terms narrow by name and tag together');
  search.value = 'name:"morning board" tag:运维'; search.events.input();
  assert.deepEqual(list.children.map(option => option.value), ['', 'Morning board'], 'quoted multi-word name terms stay together while other filters still compose');
  search.value = 'name:"morning board'; search.events.input();
  assert.deepEqual(list.children.map(option => option.value), [''], 'an unmatched quote fails closed instead of silently broadening the search');
  search.value = 'name:'; search.events.input();
  assert.deepEqual(list.children.map(option => option.value), [''], 'an empty recognized field filter fails closed instead of showing every profile');
  search.value = 'missing'; search.events.input();
  assert.equal(list.children.length, 1, 'no-match search keeps only the placeholder');
  assert.match(layoutProfileControl(root, 'search-status').textContent, /没有匹配/);

  search.value = ''; search.events.input();
  list.value = 'Night board'; list.events.change();
  const favorite = layoutProfileControl(root, 'favorite');
  favorite.events.click();
  assert.deepEqual(list.children.map(option => option.value), ['', 'Night board', 'Morning board'], 'favorites are pinned ahead of ordinary profiles');
  archive = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  assert.equal(archive.profiles[1].favorite, true);

  list.value = 'Morning board'; list.events.change();
  name.value = 'Daily board'; name.events.input(); tags.value = 'health, work'; tags.events.input();
  layoutProfileControl(root, 'update').events.click();
  archive = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  assert.equal(archive.profiles[0].name, 'Daily board');
  assert.deepEqual(archive.profiles[0].tags, ['health', 'work']);
  assert.equal(archive.profiles[0].favorite, false);
  assert.deepEqual(archive.profiles[0].versions.length, 0, 'metadata edits do not create fake widget-order versions');
});

test('layout profile sorting is local, keyboard-operable, and keeps favorites above alphabetical order', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name'), save = layoutProfileControl(root, 'save');
  for (const value of ['Zeta', 'Alpha']) {
    name.value = value; name.events.input(); save.events.click();
  }
  const list = layoutProfileControl(root, 'list'), sort = layoutProfileControl(root, 'sort');
  sort.value = 'name'; sort.events.change();
  assert.deepEqual(list.children.map(option => option.value), ['', 'Alpha', 'Zeta']);
  list.value = 'Zeta'; list.events.change();
  layoutProfileControl(root, 'favorite').events.click();
  assert.deepEqual(list.children.map(option => option.value), ['', 'Zeta', 'Alpha'], 'favorite pins take precedence over alphabetical sorting');
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice')).profiles.map(profile => profile.name), ['Zeta', 'Alpha'],
    'view sorting does not rewrite the saved library order');
});

test('profile search, selected tags, and staged share data clear on account change', async () => {
  let user = 'alice';
  const copied = [];
  const api = fixture(() => 'zh-CN', new Map(), { async writeText(value) { copied.push(value); } });
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name'), tags = layoutProfileControl(root, 'tags');
  name.value = 'Alice profile'; name.events.input(); tags.value = 'private-tag'; tags.events.input(); layoutProfileControl(root, 'save').events.click();
  layoutProfileControl(root, 'share').events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copied.length, 1);
  const search = layoutProfileControl(root, 'search'); search.value = 'private-tag'; search.events.input();
  user = 'bob'; api.update();
  assert.equal(search.value, '');
  assert.equal(tags.value, '');
  assert.equal(layoutProfileControl(root, 'list').value, '');
  assert.equal(api.storage.has('subhub_dashboard_layout_profiles_v1:bob'), false, 'search and account switches do not copy local profiles');
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice')).profiles[0].tags, ['private-tag']);
});

test('layout search keyboard navigation selects results, clears, and exits without trapping focus', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element());
  const search = layoutProfileControl(root, 'search'), name = layoutProfileControl(root, 'name');
  const save = layoutProfileControl(root, 'save');
  name.value = 'First'; name.events.input(); save.events.click();
  name.value = 'Second'; name.events.input(); save.events.click();
  const panel = allElements(root).find(item => item.className === 'panel-dashboard-v2-profiles');
  const summary = panel.children[0];
  let prevented = false;
  panel.events.keydown({ key: '/', target: summary, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(panel.open, true);
  assert.equal(api.document.activeElement, search);

  search.value = 'Second'; search.events.input();
  search.events.keydown({ key: 'ArrowDown', preventDefault() { prevented = true; } });
  assert.equal(layoutProfileControl(root, 'list').value, 'Second');
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'list'));
  search.focus();
  search.events.keydown({ key: 'Enter', preventDefault() {} });
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'apply'));

  search.focus(); search.events.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(search.value, '');
  assert.equal(api.document.activeElement, search);
  search.events.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(panel.open, false);
  assert.equal(api.document.activeElement, summary);
});

test('filtered batch selection preserves hidden checks and deletes only confirmed exact names', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  const tags = layoutProfileControl(root, 'tags'), search = layoutProfileControl(root, 'search');
  const save = value => { name.value = value; name.events.input(); tags.value = value.toLowerCase(); tags.events.input(); saveProfile(); };
  const saveProfile = () => layoutProfileControl(root, 'save').events.click();
  save('Alpha'); save('Beta'); save('Gamma');

  search.value = 'alpha'; search.events.input();
  const selectVisible = layoutProfileControl(root, 'batch-all');
  selectVisible.checked = true; selectVisible.events.change();
  assert.equal(layoutProfileBatchControl(root, 'Alpha').checked, true);
  assert.equal(layoutProfileBatchControl(root, 'Beta'), undefined, 'non-matching profiles are omitted from the filtered checklist');

  search.value = 'beta'; search.events.input();
  layoutProfileControl(root, 'batch-all').checked = true;
  layoutProfileControl(root, 'batch-all').events.change();
  search.value = 'gamma'; search.events.input();
  assert.match(layoutProfileControl(root, 'batch-summary').textContent, /已选择 2 份方案.*隐藏选择仍会计入/);
  const batchDelete = layoutProfileControl(root, 'batch-delete');
  batchDelete.events.click();
  assert.equal(JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice')).profiles.length, 3, 'first activation only previews all matching and hidden selections');
  batchDelete.events.click();
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice')).profiles.map(profile => profile.name), ['Gamma']);
});

test('version 2 layout profile archives migrate only on a successful write', () => {
  const order = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const key = 'subhub_dashboard_layout_profiles_v1:alice';
  const raw = JSON.stringify({ schema: 'subhub.dashboard-layout-profiles.v2', version: 2,
    profiles: [{ name: 'Version Two', order, versions: [] }] });
  const api = fixture(() => 'zh-CN', new Map([[key, raw]]));
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), list = layoutProfileControl(root, 'list');
  assert.equal(api.storage.get(key), raw, 'reading v2 does not rewrite the local archive');
  list.value = 'Version Two'; list.events.change();
  layoutProfileControl(root, 'update').events.click();
  const migrated = JSON.parse(api.storage.get(key));
  assert.equal(migrated.schema, 'subhub.dashboard-layout-profiles.v3');
  assert.deepEqual(migrated.profiles[0].tags, []);
  assert.equal(migrated.profiles[0].favorite, false);
});

test('layout share copies tagged allowlisted JSON and keeps a manual-copy fallback', async () => {
  const copied = [];
  const api = fixture(() => 'zh-CN', new Map(), { async writeText(value) { copied.push(value); } });
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ id: 'PRIVATE_NODE' }], getSubs: () => [{ name: 'PRIVATE_SOURCE' }] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name'), tags = layoutProfileControl(root, 'tags');
  name.value = 'Shareable'; name.events.input(); tags.value = 'team, health'; tags.events.input(); layoutProfileControl(root, 'save').events.click();
  layoutProfileControl(root, 'share').events.click();
  await new Promise(resolve => setImmediate(resolve));
  const payload = JSON.parse(copied[0]);
  assert.equal(payload.schema, 'subhub.dashboard-layout-profile-transfer.v2');
  assert.deepEqual(Object.keys(payload.profile).sort(), ['name', 'order', 'tags']);
  assert.deepEqual(payload.profile.tags, ['team', 'health']);
  assert.doesNotMatch(copied[0], /alice|PRIVATE_NODE|PRIVATE_SOURCE/);
  assert.match(layoutProfileControl(root, 'status').textContent, /已复制.*不含账号或面板数据/);

  const fallback = fixture();
  fallback.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const fallbackRoot = fallback.mount(new Element()), fallbackName = layoutProfileControl(fallbackRoot, 'name');
  fallbackName.value = 'Manual copy'; fallbackName.events.input(); layoutProfileControl(fallbackRoot, 'save').events.click();
  const fallbackJson = layoutProfileControl(fallbackRoot, 'json');
  let selected = false;
  fallbackJson.select = () => { selected = true; };
  layoutProfileControl(fallbackRoot, 'share').focus();
  layoutProfileControl(fallbackRoot, 'share').events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(layoutProfileControl(fallbackRoot, 'status').textContent, /剪贴板不可用.*手动复制/);
  assert.equal(JSON.parse(layoutProfileControl(fallbackRoot, 'json').value).profile.name, 'Manual copy');
  assert.equal(fallback.document.activeElement, fallbackJson);
  assert.equal(selected, true);
});

test('layout share clipboard completions preserve focus moved to another control', async () => {
  for (const failed of [false, true]) {
    let finish, reject;
    const api = fixture(() => 'zh-CN', new Map(), { writeText: () => new Promise((resolve, fail) => { finish = resolve; reject = fail; }) });
    api.bind({ authorized: () => true, epoch: () => 1, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
    const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
    name.value = 'Shareable'; name.events.input(); layoutProfileControl(root, 'save').events.click();
    const share = layoutProfileControl(root, 'share'), outside = new Element();
    share.focus(); share.events.click(); outside.focus();
    if (failed) reject(new Error('permission denied')); else finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(api.document.activeElement, outside);
    assert.match(layoutProfileControl(root, 'status').textContent, failed ? /剪贴板不可用.*手动复制/ : /已复制.*不含账号或面板数据/);
    assert.doesNotMatch(layoutProfileControl(root, 'status').textContent, /并选中/);
  }
});

test('layout share completions cannot report an older profile after selection changes', async () => {
  let finish;
  const api = fixture(() => 'zh-CN', new Map(), { writeText: () => new Promise(resolve => { finish = resolve; }) });
  api.bind({ authorized: () => true, epoch: () => 1, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  const save = layoutProfileControl(root, 'save');
  name.value = 'First'; name.events.input(); save.events.click();
  name.value = 'Second'; name.events.input(); save.events.click();
  const list = layoutProfileControl(root, 'list'); list.value = 'First'; list.events.change();
  const share = layoutProfileControl(root, 'share'); share.focus(); share.events.click();
  list.value = 'Second'; list.events.change();
  const status = layoutProfileControl(root, 'status');
  assert.match(status.textContent, /已选择本机布局方案/);
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /已选择本机布局方案/);
  assert.doesNotMatch(status.textContent, /已复制/);
});

test('layout share clipboard completions cannot write status or steal focus after same-account re-login', async () => {
  for (const failed of [false, true]) {
    let finish, reject, authorized = true, epoch = 1;
    const api = fixture(() => 'zh-CN', new Map(), { writeText: () => new Promise((resolve, fail) => { finish = resolve; reject = fail; }) });
    api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
    const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
    name.value = 'Shareable'; name.events.input(); layoutProfileControl(root, 'save').events.click();
    const share = layoutProfileControl(root, 'share');
    share.focus(); share.events.click();
    authorized = false; epoch++; api.clear();
    authorized = true; epoch++; api.update();
    const status = layoutProfileControl(root, 'status'), outside = new Element();
    status.textContent = 'New session status'; outside.focus();
    if (failed) reject(new Error('permission denied')); else finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(status.textContent, 'New session status');
    assert.equal(api.document.activeElement, outside);
  }
});

test('dashboard layout profiles preserve hidden widget slots when visible widgets are reordered', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [], filtered: () => true });
  const root = api.mount(new Element()), content = root.children[4];
  const visibleOrder = () => content.children.map(widget => widget.dataset.dashboardWidget);
  assert.deepEqual(visibleOrder(), ['scope-nodes', 'metrics', 'generated']);
  content.children[2].querySelector('[data-layout-move="earlier"]').events.click();
  assert.deepEqual(visibleOrder(), ['scope-nodes', 'generated', 'metrics']);

  const name = layoutProfileControl(root, 'name');
  const save = layoutProfileControl(root, 'save');
  name.value = '稀疏视图'; name.events.input(); save.events.click();
  const stored = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  assert.deepEqual(stored.profiles[0].order, ['scope-nodes', 'scope-sources', 'empty', 'generated', 'limit', 'attention', 'metrics', 'distribution', 'evidence', 'origins']);

  api.resetLayout();
  const preview = layoutProfileControl(root, 'preview');
  const previewItems = allElements(preview).filter(item => item.dataset?.dashboardLayoutPreviewItem);
  assert.deepEqual(previewItems.map(item => item.dataset.dashboardLayoutPreviewItem), ['generated', 'metrics']);
  assert.doesNotMatch(walk(preview), /统计范围|优先关注/);
  assert.doesNotMatch(walk(preview), /当前未显示/);
});

test('legacy layout profiles are read unchanged and archived as v3 on the next update', () => {
  const key = 'subhub_dashboard_layout_profiles_v1:alice';
  const order = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const legacy = JSON.stringify({ schema: 'subhub.dashboard-layout-profiles.v1', version: 1, profiles: [{ name: 'Legacy', order }] });
  const api = fixture(() => 'zh-CN', new Map([[key, legacy]]));
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), list = layoutProfileControl(root, 'list');
  assert.equal(api.storage.get(key), legacy, 'reading v1 does not rewrite a local archive');
  list.value = 'Legacy'; list.events.change();
  api.moveWidget('metrics', 1);
  layoutProfileControl(root, 'update').events.click();
  const upgraded = JSON.parse(api.storage.get(key));
  assert.equal(upgraded.schema, 'subhub.dashboard-layout-profiles.v3');
  assert.deepEqual(upgraded.profiles[0].tags, []);
  assert.equal(upgraded.profiles[0].favorite, false);
  assert.deepEqual(upgraded.profiles[0].versions[0].order, order);
  assert.equal(upgraded.profiles[0].versions[0].reason, 'update');
});

test('layout profile versions are bounded, comparable and restorable without applying live order', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  name.value = '巡检'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  for (let index = 0; index < 7; index++) {
    api.moveWidget('metrics', index % 2 === 0 ? 1 : -1);
    layoutProfileControl(root, 'update').events.click();
  }
  let stored = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  assert.equal(stored.profiles[0].versions.length, 5);
  const liveOrder = JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice'));
  const versionList = layoutProfileControl(root, 'version-list');
  versionList.value = '4'; versionList.events.change();
  assert.equal(layoutProfileControl(root, 'version-restore').disabled, true, 'a version must be previewed before it can be restored');
  layoutProfileControl(root, 'version-preview').events.click();
  assert.equal(layoutProfileControl(root, 'version-restore').disabled, false);
  assert.equal(layoutProfileControl(root, 'apply').disabled, true, 'the live apply button cannot contradict the historical comparison');
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /历史版本 5.*组件位置不同/);
  assert.ok(allElements(root).some(item => item.dataset?.dashboardLayoutPreviewItem));

  layoutProfileControl(root, 'version-restore').events.click();
  stored = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  assert.deepEqual(stored.profiles[0].order, stored.profiles[0].versions.at(-2).order);
  assert.equal(stored.profiles[0].versions.at(-1).reason, 'restore');
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')), liveOrder,
    'restoring a saved profile version does not silently apply it to the live dashboard');
  assert.equal(versionList.value, '');
});

test('layout profile history compares any two saved versions and the current profile accessibly', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  name.value = '比较方案'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  api.moveWidget('metrics', 1); layoutProfileControl(root, 'update').events.click();
  api.moveWidget('metrics', 1); layoutProfileControl(root, 'update').events.click();
  api.moveWidget('metrics', -1); layoutProfileControl(root, 'update').events.click();

  const baseline = layoutProfileControl(root, 'version-list');
  const target = layoutProfileControl(root, 'version-compare-list');
  const compare = layoutProfileControl(root, 'version-compare');
  baseline.value = '0'; baseline.events.change();
  target.value = 'history:1'; target.events.change();
  assert.equal(compare.disabled, false);
  compare.events.click();
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /历史版本 1 与 历史版本 2 有/);
  assert.ok(allElements(root).some(item => item.dataset?.dashboardLayoutPreviewItem === 'metrics'));
  assert.equal(layoutProfileControl(root, 'apply').disabled, true, 'a history comparison cannot be confused with applying the selected profile');
  assert.equal(api.document.activeElement, compare, 'comparison returns focus to its initiating control');

  target.value = 'current'; target.events.change(); compare.events.click();
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /历史版本 1 与 当前方案 有/);
  target.value = 'history:0'; target.events.change();
  assert.equal(compare.disabled, true, 'the same version cannot be selected as both comparison sides');
  assert.equal(layoutProfileControl(root, 'preview').getAttribute('aria-labelledby'), 'panel-dashboard-v2-profile-preview-title');
  assert.equal(layoutProfileControl(root, 'preview-summary').getAttribute('aria-live'), 'polite');
});

test('layout profile batch deletion is exact, confirmed, account-scoped and focus-safe', () => {
  let user = 'alice';
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  const key = 'subhub_dashboard_layout_profiles_v1:alice';
  const saveProfile = value => { name.value = value; name.events.input(); layoutProfileControl(root, 'save').events.click(); };
  saveProfile('运维'); saveProfile('巡检'); saveProfile('紧凑');
  const liveBefore = api.storage.get('subhub_dashboard_layout_v1:alice');
  const operations = layoutProfileBatchControl(root, '运维');
  const compact = layoutProfileBatchControl(root, '紧凑');
  operations.checked = true; operations.events.change();
  compact.checked = true; compact.events.change();
  const batchDelete = layoutProfileControl(root, 'batch-delete');
  assert.equal(batchDelete.disabled, false);
  assert.match(layoutProfileControl(root, 'batch-summary').textContent, /已选择 2 \/ 3/);
  batchDelete.events.click();
  assert.match(batchDelete.textContent, /再次确认删除 2 份方案/);
  assert.equal(JSON.parse(api.storage.get(key)).profiles.length, 3, 'first activation only previews the exact deletion');
  batchDelete.events.click();
  assert.deepEqual(JSON.parse(api.storage.get(key)).profiles.map(profile => profile.name), ['巡检']);
  assert.equal(api.storage.get('subhub_dashboard_layout_v1:alice'), liveBefore, 'batch management does not change the current dashboard order');
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'list'), 'focus returns to the profile selector after deletion');
  assert.match(layoutProfileControl(root, 'batch-summary').textContent, /已选择 0 \/ 1/);

  const selectAll = layoutProfileControl(root, 'batch-all');
  selectAll.checked = true; selectAll.events.change();
  assert.equal(layoutProfileBatchControl(root, '巡检').checked, true);
  selectAll.checked = false; selectAll.events.change();
  assert.equal(layoutProfileControl(root, 'batch-delete').disabled, true);
  user = 'bob'; api.update();
  assert.match(layoutProfileControl(root, 'batch-summary').textContent, /已选择 0 \/ 0/);
  user = 'alice'; api.update();
  assert.deepEqual(JSON.parse(api.storage.get(key)).profiles.map(profile => profile.name), ['巡检']);
});

test('layout batch confirmation expires on selection or cross-tab storage changes', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  name.value = 'A'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  name.value = 'B'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  const first = layoutProfileBatchControl(root, 'A'), remove = layoutProfileControl(root, 'batch-delete');
  first.checked = true; first.events.change(); remove.events.click();
  first.checked = false; first.events.change();
  assert.doesNotMatch(remove.textContent, /再次确认/);
  first.checked = true; first.events.change(); remove.events.click();

  const key = 'subhub_dashboard_layout_profiles_v1:alice';
  const snapshot = JSON.parse(api.storage.get(key));
  snapshot.profiles.push({ name: '外部标签', order: snapshot.profiles[0].order, versions: [], tags: [], favorite: false });
  api.storage.set(key, JSON.stringify(snapshot));
  remove.events.click();
  assert.equal(JSON.parse(api.storage.get(key)).profiles.length, 3, 'a stale confirmation never deletes from a changed archive');
  assert.match(layoutProfileControl(root, 'status').textContent, /其他标签页已更改/);
  assert.match(layoutProfileControl(root, 'batch-summary').textContent, /已选择 0 \/ 3/);
});

test('dashboard layout profiles isolate accounts and reject stale or malformed local storage', () => {
  let user = 'alice';
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element());
  const keyFor = id => 'subhub_dashboard_layout_profiles_v1:' + id;
  const list = layoutProfileControl(root, 'list');
  const name = layoutProfileControl(root, 'name');
  const save = layoutProfileControl(root, 'save');
  const profileNames = () => JSON.parse(api.storage.get(keyFor(user)) || '{"profiles":[]}').profiles.map(item => item.name);

  name.value = 'Alice'; name.events.input(); save.events.click();
  assert.deepEqual(profileNames(), ['Alice']);
  user = 'bob'; api.update();
  assert.equal(list.value, '');
  assert.deepEqual(profileNames(), []);
  name.value = 'Bob'; name.events.input(); save.events.click();
  assert.deepEqual(profileNames(), ['Bob']);
  assert.equal(JSON.parse(api.storage.get(keyFor('alice'))).profiles[0].name, 'Alice');

  user = 'alice'; api.update();
  assert.deepEqual(profileNames(), ['Alice']);
  const aliceData = JSON.parse(api.storage.get(keyFor('alice')));
  const externalData = { ...aliceData, profiles: [...aliceData.profiles, { name: '外部标签', order: aliceData.profiles[0].order, versions: [], tags: [], favorite: false }] };
  const externalRaw = JSON.stringify(externalData);
  api.storage.set(keyFor('alice'), externalRaw);
  name.value = '不应覆盖'; name.events.input(); save.events.click();
  assert.equal(api.storage.get(keyFor('alice')), externalRaw);
  assert.match(layoutProfileControl(root, 'status').textContent, /其他标签页已更改/);

  const corrupted = fixture();
  corrupted.storage.set(keyFor('alice'), JSON.stringify({ schema: 'subhub.dashboard-layout-profiles.v1', version: 1,
    profiles: [{ name: '错误顺序', order: ['metrics'] }] }));
  corrupted.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const damagedRoot = corrupted.mount(new Element());
  assert.match(layoutProfileControl(damagedRoot, 'status').textContent, /存档损坏/);
  assert.equal(layoutProfileControl(damagedRoot, 'save').disabled, true);
  assert.equal(layoutProfileControl(damagedRoot, 'list').disabled, true);

  const invalidVersion = fixture();
  invalidVersion.storage.set(keyFor('alice'), JSON.stringify({ schema: 'subhub.dashboard-layout-profiles.v2', version: 2,
    profiles: [{ name: '错误历史', order: aliceData.profiles[0].order,
      versions: [{ order: aliceData.profiles[0].order, reason: 'unknown', savedAt: '2026-12-01T00:00:00.000Z' }] }] }));
  invalidVersion.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const invalidRoot = invalidVersion.mount(new Element());
  assert.match(layoutProfileControl(invalidRoot, 'status').textContent, /存档损坏/);
  assert.equal(layoutProfileControl(invalidRoot, 'update').disabled, true);

  const invalidTags = fixture();
  invalidTags.storage.set(keyFor('alice'), JSON.stringify({ schema: 'subhub.dashboard-layout-profiles.v3', version: 3,
    profiles: [{ name: '重复标签', order: aliceData.profiles[0].order, versions: [], tags: ['same', 'SAME'], favorite: false }] }));
  invalidTags.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const invalidTagsRoot = invalidTags.mount(new Element());
  assert.match(layoutProfileControl(invalidTagsRoot, 'status').textContent, /存档损坏/);
  assert.equal(layoutProfileControl(invalidTagsRoot, 'save').disabled, true, 'invalid v3 metadata locks writes rather than replacing the archive');
});

test('dashboard layout JSON reports actual download dispatch, preserves the copy fallback and releases URLs', () => {
  for (const mode of ['unavailable', 'create-failed', 'no-click', 'click-failed', 'started']) {
    const revoked = [], downloads = [];
    const browser = mode === 'unavailable' ? {} : {
      Blob, URL: {
        createObjectURL() {
          if (mode === 'create-failed') throw new Error('test-create-failed');
          return 'blob:test-layout';
        },
        revokeObjectURL: url => revoked.push(url),
      },
      setTimeout: callback => callback(),
      onElement(element) {
        if (element.tagName !== 'a') return;
        element.click = mode === 'no-click' ? undefined : () => {
          if (mode === 'click-failed') throw new Error('test-click-failed');
          downloads.push([element.href, element.download]);
        };
      },
    };
    const panel = fixture(() => 'zh-CN', new Map(), null, null, browser);
    panel.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
    const root = panel.mount(new Element());
    const control = kind => layoutProfileControl(root, kind);
    control('name').value = '测试布局'; control('name').events.input();
    control('save').events.click();
    const started = mode === 'started';
    assert.equal(control('export').events.click(), started, mode);
    assert.equal(JSON.parse(control('json').value).profile.name, '测试布局');
    assert.match(control('status').textContent, started ? /已发起.*下载/ : /未能发起布局 JSON 下载.*复制/, mode);
    assert.deepEqual(downloads, started ? [['blob:test-layout', 'subhub-dashboard-layout.json']] : [], mode);
    assert.deepEqual(revoked, ['unavailable', 'create-failed'].includes(mode) ? [] : ['blob:test-layout'], mode);
  }
});

test('dashboard layout JSON export is allowlisted and import previews then resolves case-insensitive conflicts', () => {
  const exporter = fixture();
  exporter.bind({ authorized: () => true, getUser: () => 'alice',
    getNodes: () => [{ id: 'PRIVATE_NODE', host: 'private.example', status: 'alive' }],
    getSubs: () => [{ name: 'PRIVATE_SOURCE', url: 'https://secret.invalid/token' }] });
  const exportRoot = exporter.mount(new Element());
  const exportName = layoutProfileControl(exportRoot, 'name');
  exportName.value = '运维布局'; exportName.events.input();
  layoutProfileControl(exportRoot, 'save').events.click();
  layoutProfileControl(exportRoot, 'export').events.click();
  const raw = layoutProfileControl(exportRoot, 'json').value;
  const payload = JSON.parse(raw);
  assert.deepEqual(Object.keys(payload).sort(), ['profile', 'schema', 'version']);
  assert.equal(payload.schema, 'subhub.dashboard-layout-profile-transfer.v2');
  assert.deepEqual(Object.keys(payload.profile).sort(), ['name', 'order', 'tags']);
  assert.equal(payload.profile.name, '运维布局');
  assert.doesNotMatch(raw, /alice|PRIVATE_NODE|private\.example|PRIVATE_SOURCE|secret\.invalid/);

  const imported = { ...payload, profile: { ...payload.profile, name: '运维布局', order: [...payload.profile.order].reverse() } };
  const receiver = fixture();
  receiver.bind({ authorized: () => true, getUser: () => 'bob', getNodes: () => [], getSubs: () => [] });
  const root = receiver.mount(new Element()), textarea = layoutProfileControl(root, 'json');
  textarea.value = JSON.stringify(imported);
  const beforeOrder = root.children[4].children.map(widget => widget.dataset.dashboardWidget);
  assert.equal(layoutProfileControl(root, 'import-preview').events.click(), true);
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /导入预览.*将调整/);
  assert.equal(receiver.storage.has('subhub_dashboard_layout_profiles_v1:bob'), false, 'preview does not mutate storage');
  assert.deepEqual(root.children[4].children.map(widget => widget.dataset.dashboardWidget), beforeOrder);
  layoutProfileControl(root, 'import-apply').events.click();
  const saved = JSON.parse(receiver.storage.get('subhub_dashboard_layout_profiles_v1:bob'));
  assert.deepEqual(saved.profiles, [{ ...imported.profile, versions: [], favorite: false }]);
  assert.deepEqual(root.children[4].children.map(widget => widget.dataset.dashboardWidget), beforeOrder,
    'import stores a profile but does not apply its widget order');
  assert.equal(layoutProfileControl(root, 'list').value, '运维布局');
});

test('dashboard profile import supports rename, overwrite and skip without cross-account writes', () => {
  const api = fixture();
  let user = 'alice';
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element());
  const name = layoutProfileControl(root, 'name');
  const tags = layoutProfileControl(root, 'tags');
  name.value = 'Existing'; name.events.input(); tags.value = 'local-only'; tags.events.input(); layoutProfileControl(root, 'save').events.click();
  const originalRaw = api.storage.get('subhub_dashboard_layout_profiles_v1:alice');
  const originalOrder = JSON.parse(originalRaw).profiles[0].order;
  const incomingOrder = [...originalOrder].reverse();
  const incoming = JSON.stringify({ schema: 'subhub.dashboard-layout-profile-transfer.v1', version: 1,
    profile: { name: 'existing', order: incomingOrder } });
  const json = layoutProfileControl(root, 'json');

  json.value = incoming; layoutProfileControl(root, 'import-preview').events.click();
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /导入冲突.*位置不同/);
  layoutProfileControl(root, 'import-skip').events.click();
  assert.equal(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'), originalRaw);

  json.value = incoming; layoutProfileControl(root, 'import-preview').events.click();
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /导入冲突.*位置不同/);
  name.value = 'Renamed'; name.events.input();
  layoutProfileControl(root, 'import-rename').events.click();
  let entries = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice')).profiles;
  assert.deepEqual(entries.map(item => item.name), ['Existing', 'Renamed']);
  assert.deepEqual(entries[1].order, incomingOrder);
  assert.deepEqual(entries[1].tags, [], 'legacy transfer without tags creates an untagged renamed profile');
  assert.deepEqual(entries[0].versions, [], 'rename leaves the existing conflict untouched');

  json.value = incoming; layoutProfileControl(root, 'import-preview').events.click();
  layoutProfileControl(root, 'import-apply').events.click();
  entries = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice')).profiles;
  assert.deepEqual(entries.map(item => item.name), ['Existing', 'Renamed']);
  assert.deepEqual(entries[0].order, incomingOrder, 'overwrite is case-insensitive and preserves the local display name');
  assert.deepEqual(entries[0].tags, ['local-only'], 'legacy transfer without tags preserves local profile metadata');
  assert.deepEqual(entries[0].versions[0].order, originalOrder, 'overwrite archives the previous local order');
  assert.equal(entries[0].versions[0].reason, 'import-overwrite');

  user = 'bob'; api.update();
  const bobProfilesBefore = api.storage.get('subhub_dashboard_layout_profiles_v1:bob');
  json.value = incoming; layoutProfileControl(root, 'import-preview').events.click();
  layoutProfileControl(root, 'import-apply').events.click();
  const aliceSaved = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:alice'));
  const bobSaved = JSON.parse(api.storage.get('subhub_dashboard_layout_profiles_v1:bob'));
  assert.equal(aliceSaved.schema, 'subhub.dashboard-layout-profiles.v3');
  assert.deepEqual(aliceSaved.profiles, entries);
  assert.deepEqual(bobSaved.profiles, [{ name: 'existing', order: incomingOrder, versions: [], tags: [], favorite: false }]);
  assert.notEqual(api.storage.get('subhub_dashboard_layout_profiles_v1:bob'), bobProfilesBefore);
});

test('dashboard import respects the eight-profile cap while allowing an exact-name overwrite', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  name.value = 'Base'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  for (let index = 1; index < 8; index++) {
    name.value = 'Profile ' + index; name.events.input(); layoutProfileControl(root, 'save').events.click();
  }
  const profilesKey = 'subhub_dashboard_layout_profiles_v1:alice';
  const original = api.storage.get(profilesKey);
  const order = ['scope-nodes', 'scope-sources', 'empty', 'attention', 'limit', 'metrics', 'generated', 'distribution', 'evidence', 'origins'];
  const transfer = profileName => JSON.stringify({ schema: 'subhub.dashboard-layout-profile-transfer.v1', version: 1,
    profile: { name: profileName, order } });
  const json = layoutProfileControl(root, 'json');
  json.value = transfer('Ninth'); layoutProfileControl(root, 'import-preview').events.click();
  assert.equal(layoutProfileControl(root, 'import-apply').disabled, true);
  assert.equal(layoutProfileControl(root, 'import-rename').disabled, true);
  assert.equal(api.storage.get(profilesKey), original);

  json.value = transfer('base'); layoutProfileControl(root, 'import-preview').events.click();
  assert.equal(layoutProfileControl(root, 'import-apply').disabled, false);
  layoutProfileControl(root, 'import-apply').events.click();
  const saved = JSON.parse(api.storage.get(profilesKey));
  assert.equal(saved.profiles.length, 8);
  assert.equal(saved.profiles[0].name, 'Base');
  assert.deepEqual(saved.profiles[0].order, order);
});

test('failed profile application rolls its history write back and keeps the active layout unchanged', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  name.value = 'Default'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  api.moveWidget('metrics', 1);
  name.value = 'Moved'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  api.resetLayout();
  const before = [...api.storage.entries()];
  api.blockStorageKey('subhub_dashboard_layout_v1:alice');
  layoutProfileControl(root, 'apply').events.click();
  assert.deepEqual([...api.storage.entries()], before, 'a history write is rolled back if the layout write fails');
  assert.match(layoutProfileControl(root, 'status').textContent, /无法保存当前看板或撤销记录/);
  assert.deepEqual(root.children[4].children.map(widget => widget.dataset.dashboardWidget),
    ['metrics', 'attention', 'generated', 'distribution', 'evidence', 'origins']);
});

test('invalid, oversized, multibyte oversized and unknown-field layout imports make zero storage changes', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), json = layoutProfileControl(root, 'json');
  const before = [...api.storage.entries()];
  const order = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const base = { schema: 'subhub.dashboard-layout-profile-transfer.v1', version: 1, profile: { name: 'Safe', order } };
  const invalidValues = [
    '{broken',
    JSON.stringify({ ...base, extra: 'rejected' }),
    JSON.stringify({ ...base, profile: { name: 'Safe', order: order.slice(1) } }),
    JSON.stringify({ ...base, profile: { name: 7, order } }),
    JSON.stringify({ schema: 'subhub.dashboard-layout-profile-transfer.v2', version: 2,
      profile: { name: 'Safe', order, tags: ['same', 'SAME'] } }),
    ' '.repeat(8193),
    JSON.stringify({ ...base, profile: { name: '界'.repeat(3000), order } }),
  ];
  for (const value of invalidValues) {
    json.value = value;
    layoutProfileControl(root, 'import-preview').events.click();
    assert.match(layoutProfileControl(root, 'status').textContent, /JSON 无效/);
    assert.deepEqual([...api.storage.entries()], before);
  }
});

test('layout file import rejects declared and actual UTF-8 size before storage changes and cancels across accounts', async () => {
  let user = 'alice';
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), fileInput = layoutProfileControl(root, 'file');
  const before = [...api.storage.entries()];
  let reads = 0;
  fileInput.files = [{ size: 8193, text() { reads++; return ''; } }];
  fileInput.events.change();
  assert.equal(reads, 0, 'File.size is checked before reading');
  assert.match(layoutProfileControl(root, 'status').textContent, /文件超过 8 KiB/);
  assert.deepEqual([...api.storage.entries()], before);

  fileInput.files = [{ size: 1, text: () => '界'.repeat(3000) }];
  fileInput.events.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(layoutProfileControl(root, 'status').textContent, /实际 UTF-8 内容超过 8 KiB/);
  assert.deepEqual([...api.storage.entries()], before);

  const transfer = name => JSON.stringify({ schema: 'subhub.dashboard-layout-profile-transfer.v1', version: 1,
    profile: { name, order: ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'] } });
  fileInput.files = [{ size: Buffer.byteLength(transfer('Alice draft')), text: () => transfer('Alice draft') }];
  fileInput.events.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /导入预览/);
  assert.deepEqual([...api.storage.entries()], before, 'a valid file is previewed without committing it');

  let resolveFile;
  fileInput.files = [{ size: Buffer.byteLength(transfer('Alice pending')), text: () => new Promise(resolve => { resolveFile = resolve; }) }];
  fileInput.events.change();
  await Promise.resolve();
  user = 'bob'; api.update();
  const bobDraft = transfer('Bob draft');
  const json = layoutProfileControl(root, 'json');
  json.value = bobDraft; json.events.input();
  layoutProfileControl(root, 'import-preview').events.click();
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /Bob draft/);
  resolveFile(transfer('Alice pending'));
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(layoutProfileControl(root, 'status').textContent, /账号已切换/,
    'a stale file completion does not report over the new account');
  assert.equal(json.value, bobDraft, 'a stale file completion does not clear the new account’s draft');
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /Bob draft/,
    'a stale file completion does not cancel the new account’s staged preview');
  assert.equal(api.storage.has('subhub_dashboard_layout_profiles_v1:alice'), false);
  assert.equal(api.storage.has('subhub_dashboard_layout_profiles_v1:bob'), false);
  assert.deepEqual([...api.storage.entries()].filter(([key]) => key.startsWith('subhub_dashboard_layout_profiles_v1:')), []);
});

test('newer file, pasted data and account changes invalidate older pending reads', async () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element()), fileInput = layoutProfileControl(root, 'file'), json = layoutProfileControl(root, 'json');
  const order = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const transfer = name => JSON.stringify({ schema: 'subhub.dashboard-layout-profile-transfer.v1', version: 1, profile: { name, order } });
  let resolveOld, resolveNewest;
  fileInput.files = [{ size: Buffer.byteLength(transfer('Old')), text: () => new Promise(resolve => { resolveOld = resolve; }) }];
  fileInput.events.change(); await Promise.resolve();
  fileInput.files = [{ size: Buffer.byteLength(transfer('Newest')), text: () => new Promise(resolve => { resolveNewest = resolve; }) }];
  fileInput.events.change(); await Promise.resolve();
  resolveOld(transfer('Old')); await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(layoutProfileControl(root, 'preview-summary').textContent, /Old/);
  resolveNewest(transfer('Newest')); await new Promise(resolve => setImmediate(resolve));
  assert.match(layoutProfileControl(root, 'preview-summary').textContent, /Newest/);
  assert.equal(json.value, transfer('Newest'));

  let resolveSuperseded;
  fileInput.files = [{ size: Buffer.byteLength(transfer('Superseded')), text: () => new Promise(resolve => { resolveSuperseded = resolve; }) }];
  fileInput.events.change(); await Promise.resolve();
  json.value = transfer('Pasted'); json.events.input();
  resolveSuperseded(transfer('Superseded')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(json.value, transfer('Pasted'));
  assert.doesNotMatch(layoutProfileControl(root, 'preview-summary').textContent, /Superseded/);
});

test('applied profile undo and redo persist across refresh and remain account scoped', () => {
  let user = 'alice';
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), order = () => root.children[4].children.map(widget => widget.dataset.dashboardWidget);
  const name = layoutProfileControl(root, 'name');
  name.value = 'Default'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  api.moveWidget('metrics', 1);
  name.value = 'Moved'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  const moved = order();
  api.resetLayout();
  layoutProfileControl(root, 'apply').events.click();
  assert.deepEqual(order(), moved);
  assert.equal(layoutProfileControl(root, 'undo').disabled, false);
  api.update();
  layoutProfileControl(root, 'undo').events.click();
  assert.deepEqual(order(), ['metrics', 'attention', 'generated', 'distribution', 'evidence', 'origins']);
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'redo'));
  api.update();
  assert.equal(layoutProfileControl(root, 'redo').disabled, false);
  layoutProfileControl(root, 'redo').events.click();
  assert.deepEqual(order(), moved);
  const aliceOrder = api.storage.get('subhub_dashboard_layout_v1:alice');
  const aliceHistory = api.storage.get('subhub_dashboard_layout_history_v1:alice');
  assert.equal(JSON.parse(aliceHistory).undo.length, 1);

  user = 'bob'; api.update();
  assert.deepEqual(order(), ['metrics', 'attention', 'generated', 'distribution', 'evidence', 'origins']);
  assert.equal(layoutProfileControl(root, 'undo').disabled, true);
  assert.equal(api.storage.has('subhub_dashboard_layout_v1:bob'), false);
  assert.equal(api.storage.get('subhub_dashboard_layout_v1:alice'), aliceOrder);
  assert.equal(api.storage.get('subhub_dashboard_layout_history_v1:alice'), aliceHistory);
  user = 'alice'; api.update();
  assert.deepEqual(order(), moved);
  assert.equal(layoutProfileControl(root, 'undo').disabled, false);
});

test('layout apply undo and redo stacks recover after independent dashboard remounts', () => {
  const first = fixture();
  first.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const firstRoot = first.mount(new Element()), firstOrder = () => firstRoot.children[4].children.map(widget => widget.dataset.dashboardWidget);
  const name = layoutProfileControl(firstRoot, 'name');
  name.value = 'Default'; name.events.input(); layoutProfileControl(firstRoot, 'save').events.click();
  first.moveWidget('metrics', 1);
  name.value = 'Moved'; name.events.input(); layoutProfileControl(firstRoot, 'save').events.click();
  const movedOrder = firstOrder();
  first.resetLayout();
  layoutProfileControl(firstRoot, 'apply').events.click();
  assert.deepEqual(firstOrder(), movedOrder);

  const afterRefresh = fixture(() => 'zh-CN', new Map(first.storage));
  afterRefresh.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const refreshedRoot = afterRefresh.mount(new Element());
  assert.equal(layoutProfileControl(refreshedRoot, 'undo').disabled, false, 'a new module instance restores the persisted undo stack');
  layoutProfileControl(refreshedRoot, 'undo').events.click();
  assert.deepEqual(refreshedRoot.children[4].children.map(widget => widget.dataset.dashboardWidget),
    ['metrics', 'attention', 'generated', 'distribution', 'evidence', 'origins']);

  const afterSecondRefresh = fixture(() => 'zh-CN', new Map(afterRefresh.storage));
  afterSecondRefresh.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const secondRoot = afterSecondRefresh.mount(new Element());
  assert.equal(layoutProfileControl(secondRoot, 'redo').disabled, false, 'a subsequent refresh restores the persisted redo stack');
  layoutProfileControl(secondRoot, 'redo').events.click();
  assert.deepEqual(secondRoot.children[4].children.map(widget => widget.dataset.dashboardWidget), movedOrder);
});

test('undo reloads an externally changed layout without overwriting its history', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), order = () => root.children[4].children.map(widget => widget.dataset.dashboardWidget);
  const name = layoutProfileControl(root, 'name');
  name.value = 'Default'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  api.moveWidget('metrics', 1);
  name.value = 'Moved'; name.events.input(); layoutProfileControl(root, 'save').events.click();
  api.resetLayout();
  layoutProfileControl(root, 'apply').events.click();
  const historyKey = 'subhub_dashboard_layout_history_v1:alice';
  const historyBeforeExternalChange = api.storage.get(historyKey);
  const externalOrder = ['attention', 'generated', 'metrics', 'distribution', 'evidence', 'origins'];
  api.storage.set('subhub_dashboard_layout_v1:alice', JSON.stringify(externalOrder));

  layoutProfileControl(root, 'undo').events.click();

  assert.deepEqual(order(), externalOrder);
  assert.equal(layoutProfileControl(root, 'undo').disabled, true);
  assert.equal(api.storage.get(historyKey), historyBeforeExternalChange);
  assert.match(layoutProfileControl(root, 'status').textContent, /其他标签页已更改当前布局/);
  assert.equal(layoutHistoryControl(root, 'list').children.length, 2, 'a stale endpoint stays visible for inspection');
  assert.equal(layoutProfileControl(root, 'undo').disabled, true, 'a mismatched current order cannot be overwritten');
  assert.match(layoutHistoryControl(root, 'status').textContent, /历史仍可查看/);
});

test('layout history timeline explains bounded changes and history-point jumps are undoable', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), order = () => root.children[4].children.map(widget => widget.dataset.dashboardWidget);
  const name = layoutProfileControl(root, 'name'), list = layoutProfileControl(root, 'list');
  const save = value => { name.value = value; name.events.input(); layoutProfileControl(root, 'save').events.click(); };
  const apply = value => { list.value = value; list.events.change(); layoutProfileControl(root, 'apply').events.click(); };
  save('Default');
  api.moveWidget('metrics', 1);
  const moved = order();
  save('Moved');
  api.resetLayout();
  apply('Moved');
  apply('Default');

  const historyList = layoutHistoryControl(root, 'list'), historyStatus = layoutHistoryControl(root, 'status');
  assert.equal(historyList.tagName, 'ol');
  assert.equal(historyList.attributes['aria-label'], '按时间排列的布局历史状态');
  assert.equal(historyStatus.attributes['aria-live'], 'polite');
  assert.match(historyStatus.textContent, /保留 2 步布局变更；当前位置 2\/2/);
  assert.equal(historyList.children.length, 3, 'the baseline and two retained transitions render as distinct states');
  assert.equal(historyList.children.filter(item => item.attributes['aria-current'] === 'step').length, 1);
  assert.equal(historyList.children[2].attributes['aria-current'], 'step');
  assert.match(historyList.children[1].children[0].textContent, /应用布局方案/);
  assert.match(historyList.children[1].children[2].textContent, /\d{4}/, 'the action timestamp is visible');
  assert.match(historyList.children[1].children[3].textContent, /个组件位置变化/);
  const stored = JSON.parse(api.storage.get('subhub_dashboard_layout_history_v1:alice'));
  assert.equal(stored.schema, 'subhub.dashboard-layout-history.v2');
  assert.equal(stored.undo.length, 2);
  assert.equal(stored.undo.every(item => item.action === 'apply' && Number.isFinite(Date.parse(item.at))), true);

  const jump = historyList.children[1].children.find(item => item.dataset.dashboardLayoutHistoryPoint === '1');
  assert.equal(jump.disabled, false);
  assert.match(jump.attributes['aria-label'], /跳转到“Moved”之后/);
  jump.events.click();
  assert.deepEqual(order(), moved);
  assert.match(layoutHistoryControl(root, 'list').children.at(-1).children[0].textContent, /历史点跳转/);
  assert.equal(layoutHistoryControl(root, 'list').children.at(-1).attributes['aria-current'], 'step');
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'undo'), 'a successful jump returns focus to its available undo action');
  assert.match(historyStatus.textContent, /位置 .*。跳转会作为一步新历史/);

  layoutProfileControl(root, 'undo').events.click();
  assert.deepEqual(order(), ['metrics', 'attention', 'generated', 'distribution', 'evidence', 'origins']);
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'redo'), 'undo moves focus to the now-available redo action');
  assert.equal(layoutHistoryControl(root, 'list').children[2].attributes['aria-current'], 'step');
  layoutProfileControl(root, 'redo').events.click();
  assert.deepEqual(order(), moved);
  assert.equal(api.document.activeElement, layoutProfileControl(root, 'undo'), 'redo moves focus to the now-available undo action');
  assert.equal(layoutHistoryControl(root, 'list').children.at(-1).attributes['aria-current'], 'step');
});

test('jumping from a partially undone timeline clears the redo branch and can itself be undone', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name'), list = layoutProfileControl(root, 'list');
  const save = value => { name.value = value; name.events.input(); layoutProfileControl(root, 'save').events.click(); };
  const apply = value => { list.value = value; list.events.change(); layoutProfileControl(root, 'apply').events.click(); };
  save('Default'); api.moveWidget('metrics', 1); save('Moved'); api.resetLayout();
  apply('Moved'); apply('Default');
  layoutProfileControl(root, 'undo').events.click();
  assert.equal(layoutProfileControl(root, 'redo').disabled, false);

  const start = layoutHistoryControl(root, 'list').children[0].children.find(item => item.dataset.dashboardLayoutHistoryPoint === '0');
  start.events.click();
  const persisted = JSON.parse(api.storage.get('subhub_dashboard_layout_history_v1:alice'));
  assert.equal(persisted.undo.length, 2);
  assert.equal(persisted.undo.at(-1).action, 'jump');
  assert.equal(persisted.redo.length, 0, 'jumping to a different branch invalidates future redo actions');
  assert.equal(layoutProfileControl(root, 'redo').disabled, true);
  assert.equal(layoutHistoryControl(root, 'list').children.at(-1).attributes['aria-current'], 'step');

  layoutProfileControl(root, 'undo').events.click();
  assert.equal(layoutProfileControl(root, 'redo').disabled, false, 'undoing the jump offers exactly that branch as redo');
  assert.equal(JSON.parse(api.storage.get('subhub_dashboard_layout_history_v1:alice')).redo.at(-1).action, 'jump');
});

test('legacy v1 layout history displays unknown times and migrates only on a successful write', () => {
  const before = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const after = ['metrics', 'scope-nodes', 'scope-sources', 'empty', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const historyKey = 'subhub_dashboard_layout_history_v1:alice';
  const legacy = JSON.stringify({ schema: 'subhub.dashboard-layout-history.v1', version: 1,
    undo: [{ name: 'Legacy apply', before, after }], redo: [] });
  const initial = new Map([['subhub_dashboard_layout_v1:alice', JSON.stringify(after)], [historyKey, legacy]]);
  let user = 'alice';
  const api = fixture(() => 'zh-CN', initial);
  api.bind({ authorized: () => true, getUser: () => user, getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element());
  assert.equal(layoutHistoryControl(root, 'list').children.length, 2);
  assert.match(walk(layoutHistoryControl(root, 'list')), /时间未记录/);
  assert.equal(api.storage.get(historyKey), legacy, 'reading a legacy archive does not eagerly rewrite it');
  assert.equal(layoutProfileControl(root, 'undo').disabled, false);

  layoutProfileControl(root, 'undo').events.click();
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')), before);
  const upgraded = JSON.parse(api.storage.get(historyKey));
  assert.equal(upgraded.schema, 'subhub.dashboard-layout-history.v2');
  assert.equal(upgraded.version, 2);
  assert.equal(upgraded.redo[0].action, 'apply');
  assert.equal(upgraded.redo[0].at, null, 'legacy records stay explicitly undated during migration');
  assert.equal(layoutHistoryControl(root, 'list').children[1].children[2].textContent, '时间未记录');

  user = 'bob'; api.update();
  assert.equal(layoutHistoryControl(root, 'list').children.length, 0, 'a different account cannot see Alice’s history');
  assert.equal(layoutProfileControl(root, 'undo').disabled, true);
  assert.equal(api.storage.has('subhub_dashboard_layout_history_v1:bob'), false);
  user = 'alice'; api.update();
  assert.equal(layoutHistoryControl(root, 'list').children.length, 2, 'returning to the owner reloads only that owner’s timeline');
  assert.equal(api.storage.get(historyKey), JSON.stringify(upgraded));
});

test('damaged layout history remains untouched and disables all history writes', () => {
  const historyKey = 'subhub_dashboard_layout_history_v1:alice';
  const damaged = JSON.stringify({ schema: 'subhub.dashboard-layout-history.v2', version: 2,
    undo: [{ name: 'Bad', before: [], after: [], action: 'apply', at: 'not-a-date', extra: true }], redo: [] });
  const api = fixture(() => 'zh-CN', new Map([[historyKey, damaged]]));
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const root = api.mount(new Element());
  assert.match(layoutHistoryControl(root, 'status').textContent, /历史存档损坏或不可读取/);
  assert.equal(layoutHistoryControl(root, 'list').children.length, 0);
  assert.equal(layoutProfileControl(root, 'undo').disabled, true);
  assert.equal(layoutProfileControl(root, 'redo').disabled, true);
  assert.equal(api.storage.get(historyKey), damaged, 'invalid bytes are not normalized or deleted');

  const base = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const moved = ['metrics', 'scope-nodes', 'scope-sources', 'empty', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const disconnected = JSON.stringify({ schema: 'subhub.dashboard-layout-history.v2', version: 2, redo: [], undo: [
    { name: 'First', before: base, after: moved, action: 'apply', at: '2026-12-17T00:00:00.000Z' },
    { name: 'Second', before: base, after: moved, action: 'jump', at: '2026-12-17T00:01:00.000Z' },
  ] });
  const chainApi = fixture(() => 'zh-CN', new Map([
    [historyKey, disconnected], ['subhub_dashboard_layout_v1:alice', JSON.stringify(moved)],
  ]));
  chainApi.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [], getSubs: () => [] });
  const chainRoot = chainApi.mount(new Element());
  assert.match(layoutHistoryControl(chainRoot, 'status').textContent, /历史存档损坏或不可读取/);
  assert.equal(layoutHistoryControl(chainRoot, 'list').children.length, 0, 'disconnected snapshots are not presented as a valid timeline');
  assert.equal(chainApi.storage.get(historyKey), disconnected, 'the invalid transition chain stays byte-for-byte intact');
});

test('profile application history retains only the latest five snapshots', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), name = layoutProfileControl(root, 'name');
  for (let index = 0; index < 7; index++) {
    name.value = 'Layout ' + index; name.events.input(); layoutProfileControl(root, 'save').events.click();
    api.moveWidget('metrics', index % 2 === 0 ? 1 : -1);
  }
  const list = layoutProfileControl(root, 'list'), apply = layoutProfileControl(root, 'apply');
  for (let index = 0; index < 7; index++) {
    list.value = 'Layout ' + index; list.events.change(); apply.events.click();
  }
  const history = JSON.parse(api.storage.get('subhub_dashboard_layout_history_v1:alice'));
  assert.equal(history.undo.length, 5);
  for (let index = 0; index < 5; index++) layoutProfileControl(root, 'undo').events.click();
  assert.equal(JSON.parse(api.storage.get('subhub_dashboard_layout_history_v1:alice')).undo.length, 0);
  assert.equal(layoutProfileControl(root, 'undo').disabled, true);
});

test('keyboard widget reordering supports focus, movement, confirmation, cancellation and live announcements', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), content = root.children[4];
  const order = () => content.children.map(widget => widget.dataset.dashboardWidget);
  const initial = order();
  const widget = content.children.find(item => item.dataset.dashboardWidget === 'metrics');
  const handle = widget.querySelector('.panel-dashboard-v2-drag');
  assert.equal(handle.attributes['aria-keyshortcuts'], 'Enter Space ArrowUp ArrowDown Escape');
  assert.match(handle.attributes['aria-label'], /Enter 开始.*方向键移动.*Escape 取消/);
  const key = (value) => {
    let prevented = false;
    handle.events.keydown({ key: value, preventDefault() { prevented = true; } });
    return prevented;
  };
  assert.equal(key('Enter'), true);
  assert.equal(handle.attributes['aria-pressed'], 'true');
  assert.equal(key('ArrowDown'), true);
  assert.notDeepEqual(order(), initial);
  assert.equal(api.storage.has('subhub_dashboard_layout_v1:alice'), false, 'movement remains a draft until confirmed');
  assert.match(root.children[3].textContent, /Enter 确认或 Escape 取消/);
  assert.equal(key('Escape'), true);
  assert.deepEqual(order(), initial);
  assert.equal(handle.attributes['aria-pressed'], 'false');
  assert.equal(api.storage.has('subhub_dashboard_layout_v1:alice'), false);
  assert.equal(api.document.activeElement, handle);

  assert.equal(key('Enter'), true);
  assert.equal(key('ArrowDown'), true);
  assert.equal(key('Enter'), true);
  assert.equal(handle.attributes['aria-pressed'], 'false');
  assert.notDeepEqual(order(), initial);
  assert.deepEqual(JSON.parse(api.storage.get('subhub_dashboard_layout_v1:alice')),
    ['scope-nodes', 'scope-sources', 'empty', 'attention', 'limit', 'metrics', 'generated', 'distribution', 'evidence', 'origins']);
  assert.equal(api.document.activeElement, handle);
  assert.equal(root.children[3].getAttribute('aria-live'), 'polite');
});

test('dashboard data refresh restores the same widget reorder control without stealing external focus', () => {
  const api = fixture();
  api.bind({ authorized: () => true, getNodes: () => [{ status: 'alive' }], getSubs: () => [] });
  const root = api.mount(new Element()), content = root.children[4];
  const widget = content.children.find(item => item.querySelector('[data-layout-move="later"]') &&
    !item.querySelector('[data-layout-move="later"]').disabled);
  const oldButton = widget.querySelector('[data-layout-move="later"]');
  oldButton.focus();
  api.update();
  const replacement = content.children.find(item => item.dataset.dashboardWidget === widget.dataset.dashboardWidget)
    .querySelector('[data-layout-move="later"]');
  assert.notEqual(replacement, oldButton);
  assert.equal(api.document.activeElement, replacement);

  const outside = new Element('button');
  outside.focus();
  api.update();
  assert.equal(api.document.activeElement, outside);
});

test('dashboard data refresh moves focus to layout reset if its focused widget disappears', () => {
  const api = fixture(); let nodes = [{ status: 'alive' }];
  api.bind({ authorized: () => true, getNodes: () => nodes, getSubs: () => [] });
  const parent = new Element(), root = api.mount(parent), content = root.children[4], reset = root.children[5];
  const widget = content.children.find(item => item.dataset.dashboardWidget === 'metrics');
  const focused = widget.querySelector('[data-layout-move="later"]');
  focused.focus();
  nodes = [];
  api.update();
  assert.equal(content.children.some(item => item.dataset.dashboardWidget === 'metrics'), false);
  assert.equal(api.document.activeElement, reset);
});

test('dashboard marks a missing seven-day probe window unknown rather than zero percent', () => {
  const api = fixture();
  const data = api.analyze([{ status: 'alive', history: [{ t: '2026-12-12T11:00:00Z', ok: 0, reason: 'dns' }] }], [], now);
  assert.equal(data.recentEvidence.samples, 0);
  assert.equal(data.recentEvidence.failureRate, null);
});

test('dashboard omits empty evidence controls but retains current group metrics without historical samples', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now);
  const nodes = [{ source: 'manual', status: 'alive', history: [] }, { source: 'text', status: 'dead', history: [] }];
  api.bind({ authorized: () => true, getNodes: () => nodes, getSubs: () => [] });
  const root = api.mount(new Element());
  const elements = allElements(root);
  assert.match(walk(root), /所选窗口内没有有效测活样本/);
  assert.match(walk(root), /未知不按零失败计算/);
  assert.equal(elements.some(item => item.className === 'panel-dashboard-v2-trend'), false);
  assert.equal(elements.some(item => item.className === 'panel-dashboard-v2-evidence-source-matrix'), false);
  assert.equal(elements.some(item => item.dataset?.dashboardEvidenceSourceSelect || item.dataset?.dashboardEvidenceCompare || item.dataset?.dashboardEvidenceExport), false);
  const groups = dashboardGroupPanel(root);
  assert.ok(groups);
  const availability = walk(dashboardGroupMetricRow(groups, 'availability'));
  assert.match(availability, /1 \/ 1 · 100\.0%/);
  assert.match(availability, /0 \/ 1 · 0\.0%/);
  assert.match(walk(dashboardGroupMetricRow(groups, 'failureRate')), /未知（无有效样本）/);
});

test('dashboard separates the latest complete UTC day from today partial evidence', () => {
  const api = fixture();
  const data = api.analyze([{ history: [
    { t: `${utcDay(-1)}T01:00:00Z`, ok: 0 },
    { t: `${utcDay(-1)}T02:00:00Z`, ok: 1 },
    { t: `${utcDay(0)}T11:00:00Z`, ok: 0 },
  ] }], [], now);
  assert.deepEqual(JSON.parse(JSON.stringify(data.latestCompleteEvidence)), {
    day: utcDay(-1), samples: 2, failures: 1, failureRate: 50,
  });

  const parent = new Element();
  api.bind({ authorized: () => true, getNodes: () => [{ history: [] }], getSubs: () => [] });
  api.mount(parent);
  api.render(api.analyze([{ history: [] }], [], now));
  assert.ok(walk(parent).includes(`最近完整 UTC 日 ${utcDay(-1)}：无有效样本`));
});

test('dashboard summarizes the highest sampled-day failure share with its sample limit', () => {
  const clock = Date.UTC(2026, 11, 12, 12);
  const dayAt = offset => new Date(clock + offset * 86400000).toISOString().slice(0, 10);
  const api = fixture(() => 'zh-CN', new Map(), null, clock); const parent = new Element();
  const nodes = [{ history: [
    { t: `${dayAt(-2)}T01:00:00Z`, ok: 0 }, { t: `${dayAt(-2)}T02:00:00Z`, ok: 1 },
    { t: `${dayAt(-1)}T01:00:00Z`, ok: 0 }, { t: `${dayAt(0)}T01:00:00Z`, ok: 1 },
  ] }];
  api.bind({ authorized: () => true, getNodes: () => nodes, getSubs: () => [] });
  api.mount(parent);
  assert.ok(walk(parent).includes(`样本日失败比例最高：${dayAt(-1)} · 1 / 1 · 100%`));
  assert.match(walk(parent), /样本有限，不代表 SLA/);
});

test('dashboard peak trend summary stays honest for all-success and unsampled windows', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now);
  const root = new Element(); let nodes = [{ history: [{ t: `${utcDay(-1)}T01:00:00Z`, ok: 1 }] }];
  api.bind({ authorized: () => true, getNodes: () => nodes, getSubs: () => [] });
  api.mount(root);
  assert.match(walk(root), /有样本日期均未记录失败/);
  nodes = [{ history: [] }]; api.update();
  assert.match(walk(root), /所选窗口内没有有效测活样本/);
});

test('dashboard trend exposes a metric switch and per-day expandable evidence', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now); const parent = new Element();
  api.bind({ authorized: () => true, getNodes: () => [{ history: [
    { t: `${utcDay(-1)}T01:00:00Z`, ok: 0 }, { t: `${utcDay(-1)}T02:00:00Z`, ok: 1 },
  ] }], getSubs: () => [] });
  const root = api.mount(parent);
  const output = walk(root);
  assert.match(output, /图表指标/);
  assert.match(output, /失败比例/);
  assert.match(output, /样本数量/);
  assert.match(output, /点击日期查看该日样本详情/);
  assert.match(output, /查看详情/);
  const trend = [...root.children[4].children].find(widget => widget.dataset.dashboardWidget === 'evidence');
  assert.ok(trend);
  const all = node => [node, ...(node.children || []).flatMap(all)];
  const details = all(trend).find(item => item.className === 'panel-dashboard-v2-trend-detail');
  assert.ok(details);
});

test('dashboard groups daily sample density per node without retaining identities', () => {
  const api = fixture();
  const selectedDay = utcDay(-2);
  const history = (count, failedAt = -1) => Array.from({ length: count }, (_, index) => ({
    t: `${selectedDay}T${String(index + 1).padStart(2, '0')}:00:00Z`, ok: index === failedAt ? 0 : 1,
  }));
  const data = api.analyze([
    { id: 'PRIVATE_SPARSE', history: history(1) },
    { id: 'PRIVATE_STEADY', history: history(3, 0) },
    { id: 'PRIVATE_DENSE', history: history(6, 5) },
  ], [], now);
  const day = data.recentTrend.find(item => item.day === selectedDay);
  assert.deepEqual(JSON.parse(JSON.stringify(day)), {
    day: selectedDay, samples: 10, failures: 2, measuredNodes: 3, sparseNodes: 1, steadyNodes: 1, denseNodes: 1,
    maxSamplesPerNode: 6, medianSamplesPerNode: 3, meanSamplesPerNode: 3.3,
  });
  assert.doesNotMatch(JSON.stringify(day), /PRIVATE/);
});

test('dashboard evidence partitions current source categories with isolated daily denominators', () => {
  const api = fixture();
  const baselineDay = utcDay(-3), targetDay = utcDay(-2);
  const data = api.analyze([
    { id: 'PRIVATE_MANUAL', source: 'manual', history: [
      { t: `${baselineDay}T01:00:00Z`, ok: 1 }, { t: `${baselineDay}T02:00:00Z`, ok: 0 },
      { t: `${targetDay}T01:00:00Z`, ok: 1 },
    ] },
    { id: 'PRIVATE_TEXT', source: 'text', history: [
      { t: `${baselineDay}T01:00:00Z`, ok: 1 }, { t: `${targetDay}T01:00:00Z`, ok: 0 },
    ] },
    { id: 'PRIVATE_UNKNOWN', source: 'untrusted-origin-secret', history: [
      { t: `${targetDay}T01:00:00Z`, ok: 1 },
    ] },
  ], [], now);
  const bySource = data.recentTrendBySource;
  assert.equal(bySource.manual.find(day => day.day === baselineDay).samples, 2);
  assert.equal(bySource.manual.find(day => day.day === baselineDay).measuredNodes, 1);
  assert.equal(bySource.text.find(day => day.day === baselineDay).samples, 1);
  assert.equal(bySource.text.find(day => day.day === baselineDay).failures, 0);
  assert.equal(bySource.other.find(day => day.day === targetDay).samples, 1);
  assert.equal(bySource.other.find(day => day.day === targetDay).measuredNodes, 1);
  assert.equal(data.origins.find(item => item.key === 'other').count, 1);
  assert.equal(data.recentTrend.find(day => day.day === targetDay).samples,
    ['manual', 'text', 'other'].reduce((sum, source) => sum + bySource[source].find(day => day.day === targetDay).samples, 0));
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_|untrusted-origin-secret/);
});

test('dashboard source matrix scopes trend, complete-day comparison and redacted exports together', () => {
  const downloads = [];
  const browser = {
    Blob: class { constructor(parts, options) { this.parts = parts; this.options = options; } },
    URL: { createObjectURL(blob) { downloads.push(blob); return `blob:source-${downloads.length}`; }, revokeObjectURL() {} },
    setTimeout(callback) { callback(); },
  };
  const api = fixture(() => 'zh-CN', new Map(), null, now, browser);
  const parent = new Element();
  const baselineDay = utcDay(-3), targetDay = utcDay(-2);
  const nodes = [
    { id: 'PRIVATE_MANUAL', source: 'manual', history: [
      { t: `${baselineDay}T01:00:00Z`, ok: 0 }, { t: `${targetDay}T01:00:00Z`, ok: 1 },
    ] },
    { id: 'PRIVATE_MANUAL_SECOND', source: 'manual', history: [{ t: `${targetDay}T01:00:00Z`, ok: 1 }] },
    { id: 'PRIVATE_TEXT', source: 'text', history: [
      { t: `${baselineDay}T01:00:00Z`, ok: 1 }, { t: `${targetDay}T01:00:00Z`, ok: 0 },
      { t: `${targetDay}T02:00:00Z`, ok: 0 },
    ] },
  ];
  api.bind({ authorized: () => true, getNodes: () => nodes, getSubs: () => [] });
  const root = api.mount(parent);
  const all = allElements(root);
  const sourceSelect = all.find(item => item.dataset?.dashboardEvidenceSourceSelect);
  const baseline = all.find(item => item.dataset?.dashboardEvidenceCompare === 'baseline');
  const target = all.find(item => item.dataset?.dashboardEvidenceCompare === 'target');
  assert.ok(sourceSelect && baseline && target);
  assert.equal(sourceSelect.getAttribute('aria-label'), '筛选测活来源类型');
  assert.equal(sourceSelect.children[0].value, '');

  sourceSelect.value = 'manual';
  sourceSelect.events.change();
  baseline.value = baselineDay;
  target.value = targetDay;
  target.events.change();
  let output = walk(root);
  assert.match(output, /手动添加：完整 UTC 日有样本/);
  assert.match(output, /1 \/ 2 个节点有样本/);
  const comparisonTitle = allElements(root).find(item => item.id === 'panel-dashboard-v2-evidence-comparison-title');
  assert.match(comparisonTitle.textContent, /手动添加/);

  const jsonButton = allElements(root).find(item => item.dataset?.dashboardEvidenceExport === 'json');
  jsonButton.events.click();
  const report = JSON.parse(downloads[0].parts.join(''));
  assert.equal(report.schema, 'subhub.dashboard-evidence-comparison.v2');
  assert.equal(report.source_type, 'manual');
  assert.equal(report.comparison.baseline.source_type, 'manual');
  assert.equal(report.comparison.baseline.loaded_node_count, 2);
  assert.equal(report.comparison.baseline.failure_rate_percent, 100);
  assert.equal(report.comparison.delta_target_minus_baseline.node_coverage_percentage_points, 50);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|untrusted-origin-secret|node_id|account_id/);
  allElements(root).find(item => item.dataset?.dashboardEvidenceExport === 'csv').events.click();
  const csv = downloads[1].parts.join('');
  assert.match(csv, /"source_type","manual","manual",""/);
  assert.match(csv, /"loaded_node_count","2","2","0"/);
  assert.doesNotMatch(csv, /PRIVATE_|untrusted-origin-secret/);

  const textSource = allElements(root).find(item => item.dataset?.dashboardEvidenceSource === 'text');
  textSource.events.click();
  assert.equal(sourceSelect.value, 'text');
  assert.match(walk(root), /粘贴导入：完整 UTC 日有样本/);
  assert.match(comparisonTitle.textContent, /粘贴导入/);
  assert.equal(textSource.getAttribute('aria-pressed'), 'true');
  assert.equal(allElements(root).find(item => item.dataset?.dashboardEvidenceSource === '').getAttribute('aria-pressed'), 'false');
  const trend = allElements(root).find(item => item.className === 'panel-dashboard-v2-trend');
  assert.equal(trend.children.find(item => item.dataset.dashboardEvidenceDay === targetDay).children[1].textContent, '2 / 2 · 100%');
  assert.doesNotMatch(walk(root), /PRIVATE_|untrusted-origin-secret/);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|untrusted-origin-secret/);
});

test('source comparison exports keep missing-day coverage unknown, not zero', () => {
  const downloads = [];
  const browser = {
    Blob: class { constructor(parts, options) { this.parts = parts; this.options = options; } },
    URL: { createObjectURL(blob) { downloads.push(blob); return 'blob:missing-source'; }, revokeObjectURL() {} },
    setTimeout(callback) { callback(); },
  };
  const api = fixture(() => 'zh-CN', new Map(), null, now, browser);
  api.bind({ authorized: () => true, getNodes: () => [
    { source: 'manual', id: 'PRIVATE_EMPTY' },
    { source: 'text', history: [{ t: `${utcDay(-1)}T01:00:00Z`, ok: 1 }] },
  ], getSubs: () => [] });
  const root = api.mount(new Element());
  const controls = allElements(root);
  const sourceSelect = controls.find(item => item.dataset?.dashboardEvidenceSourceSelect);
  sourceSelect.value = 'manual';
  sourceSelect.events.change();
  const baseline = controls.find(item => item.dataset?.dashboardEvidenceCompare === 'baseline');
  const target = controls.find(item => item.dataset?.dashboardEvidenceCompare === 'target');
  baseline.value = utcDay(-3);
  target.value = utcDay(-2);
  target.events.change();
  assert.match(walk(root), /缺测不按 0 计算/);
  controls.find(item => item.dataset?.dashboardEvidenceExport === 'json').events.click();
  const report = JSON.parse(downloads[0].parts.join(''));
  assert.equal(report.comparison.baseline.sample_status, 'no_samples');
  assert.equal(report.comparison.baseline.measured_nodes, null);
  assert.equal(report.comparison.baseline.node_coverage_percent, null);
  assert.equal(report.comparison.delta_target_minus_baseline, null);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_EMPTY/);
  sourceSelect.value = '';
  sourceSelect.events.change();
  assert.match(walk(root), /7 日有效样本：1/);
});

test('dashboard complete-day comparison handles coverage, missing evidence and accessible controls', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now); const parent = new Element();
  const baseDay = utcDay(-3), targetDay = utcDay(-2);
  const nodes = [
    { id: 'PRIVATE_ONE', history: [
      { t: `${baseDay}T01:00:00Z`, ok: 0 },
      { t: `${targetDay}T01:00:00Z`, ok: 0 }, { t: `${targetDay}T02:00:00Z`, ok: 1 }, { t: `${targetDay}T03:00:00Z`, ok: 1 },
    ] },
    { id: 'PRIVATE_TWO', history: [{ t: `${targetDay}T01:00:00Z`, ok: 1 }] },
  ];
  api.bind({ authorized: () => true, getNodes: () => nodes, getSubs: () => [] });
  const root = api.mount(parent);
  const all = node => [node, ...(node.children || []).flatMap(all)];
  const controls = all(root).filter(item => item.dataset?.dashboardEvidenceCompare);
  const baseline = controls.find(item => item.dataset.dashboardEvidenceCompare === 'baseline');
  const target = controls.find(item => item.dataset.dashboardEvidenceCompare === 'target');
  assert.ok(baseline && target);
  assert.equal(baseline.getAttribute('aria-label'), '基准日');
  assert.equal(target.getAttribute('aria-label'), '目标日');
  baseline.value = baseDay; target.value = targetDay;
  target.events.change();
  let output = walk(root);
  assert.match(output, /失败比例变化：-75\.0 个百分点/);
  assert.match(output, /1 \/ 2 个节点有样本/);
  assert.match(output, /1–2 次: 1 · 3–5 次: 1 · 6 次以上: 0/);
  assert.doesNotMatch(output, /PRIVATE/);
  const status = all(root).find(item => item.className === 'panel-dashboard-v2-evidence-comparison-status');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  assert.equal(status.getAttribute('role'), 'status');

  baseline.value = utcDay(-4); target.value = targetDay;
  baseline.events.change();
  assert.match(status.textContent, /没有有效样本；缺测不按 0 计算/);
  assert.doesNotMatch(status.textContent, /百分点/);

  const metric = all(root).find(item => item.getAttribute('aria-label') === '选择趋势图指标');
  metric.value = 'nodes'; metric.events.change();
  const trend = all(root).find(item => item.className === 'panel-dashboard-v2-trend');
  const targetRow = trend.children.find(item => item.getAttribute('aria-label')?.startsWith(targetDay));
  assert.match(targetRow.getAttribute('aria-label'), /2 \/ 2 个节点/);
  const toggle = targetRow.children.find(item => item.tagName === 'button');
  const detail = targetRow.children.find(item => item.className === 'panel-dashboard-v2-trend-detail');
  assert.equal(toggle.getAttribute('aria-controls'), detail.id);
  toggle.events.click();
  assert.equal(detail.hidden, false);
  assert.match(walk(detail), /样本密度用于描述覆盖/);
});

test('dashboard exports bounded aggregate day comparisons and refuses an unauthorized download', () => {
  const downloads = [], links = [];
  const browser = {
    Blob: class { constructor(parts, options) { this.parts = parts; this.options = options; } },
    URL: {
      createObjectURL(blob) { downloads.push(blob); return `blob:test-${downloads.length}`; },
      revokeObjectURL() {},
    },
    setTimeout(callback) { callback(); },
    onElement(element) { if (element.tagName === 'a') links.push(element); },
  };
  const api = fixture(() => 'zh-CN', new Map(), null, now, browser); const parent = new Element();
  const baselineDay = utcDay(-3), targetDay = utcDay(-2);
  let epoch = 4;
  api.bind({ authorized: () => true, epoch: () => epoch, getNodes: () => [{ id: 'PRIVATE_EXPORT_NODE', history: [
    { t: `${baselineDay}T01:00:00Z`, ok: 0 }, { t: `${targetDay}T01:00:00Z`, ok: 1 },
  ] }], getSubs: () => [] });
  const root = api.mount(parent);
  const all = node => [node, ...(node.children || []).flatMap(all)];
  const selects = all(root).filter(item => item.dataset?.dashboardEvidenceCompare);
  const baseline = selects.find(item => item.dataset.dashboardEvidenceCompare === 'baseline');
  const target = selects.find(item => item.dataset.dashboardEvidenceCompare === 'target');
  baseline.value = baselineDay; target.value = targetDay; target.events.change();
  const jsonButton = all(root).find(item => item.dataset?.dashboardEvidenceExport === 'json');
  const csvButton = all(root).find(item => item.dataset?.dashboardEvidenceExport === 'csv');
  assert.equal(jsonButton.disabled, false);
  assert.equal(jsonButton.events.click(), true);
  assert.equal(downloads[0].options.type, 'application/json;charset=utf-8');
  const report = JSON.parse(downloads[0].parts.join(''));
  assert.equal(report.schema, 'subhub.dashboard-evidence-comparison.v2');
  assert.equal(report.source_type, 'all');
  assert.equal(report.comparison.baseline.failure_rate_percent, 100);
  assert.equal(report.comparison.target.failure_rate_percent, 0);
  assert.equal(report.comparison.target.sample_status, 'sampled');
  assert.deepEqual(JSON.parse(JSON.stringify(report.comparison.delta_target_minus_baseline)), {
    samples: 0, failures: -1, failure_rate_percentage_points: -100, measured_nodes: 0, node_coverage_percentage_points: 0,
    nodes_with_1_to_2_samples: 0, nodes_with_3_to_5_samples: 0, nodes_with_6_or_more_samples: 0, maximum_samples_per_node: 0,
    mean_samples_per_measured_node: 0, median_samples_per_measured_node: 0,
  });
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
  assert.equal(links[0].clicked, true);
  assert.match(links[0].download, new RegExp(`${baselineDay}-${targetDay}\\.json$`));

  csvButton.events.click();
  const csv = downloads[1].parts.join('');
  assert.equal(downloads[1].options.type, 'text/csv;charset=utf-8');
  assert.ok(csv.includes('"metric","baseline","target","target_minus_baseline"'));
  assert.ok(csv.includes(`"day_utc","${baselineDay}","${targetDay}",""`));
  assert.ok(csv.includes('"node_coverage_percent","100","100","0"'));
  assert.ok(csv.includes('"failure_rate_percent","100","0","-100"'), csv);
  assert.doesNotMatch(csv, /PRIVATE/);
  assert.equal(links[1].clicked, true);

  const status = all(root).find(item => item.className === 'panel-dashboard-v2-evidence-comparison-status');
  epoch++;
  api.bind({ authorized: () => true, epoch: () => epoch });
  jsonButton.events.click();
  assert.match(status.textContent, /登录状态已变化；未生成报告/);
  assert.equal(downloads.length, 2);
});

test('dashboard reports truncation and bounds history work to the same last 14 entries as quality', () => {
  const api = fixture();
  const history = [{ t: '2026-12-12T11:00:00Z', ok: 0 }, ...Array.from({ length: 14 }, () => ({ t: '2026-12-12T11:00:00Z', ok: 1 }))];
  const data = api.analyze([{ history }, ...Array.from({ length: 5000 }, () => ({}))], Array.from({ length: 101 }, () => ({})), now);
  assert.equal(data.total, 5000); assert.equal(data.sources, 100);
  assert.equal(data.nodesTruncated, true); assert.equal(data.sourcesTruncated, true);
  assert.equal(data.recentTrend[6].samples, 14); assert.equal(data.recentTrend[6].failures, 0);
});

test('dashboard renders readable attention and trend evidence without leaking node or source secrets', () => {
  const api = fixture(); const parent = new Element();
  api.bind({ authorized: () => true, getNodes: () => [{ status: 'dead', name: 'PRIVATE_NODE', server: 'PRIVATE_HOST', history: [{ t: '2026-12-12T11:00:00Z', ok: 0 }] }], getSubs: () => [{ name: 'PRIVATE_SOURCE', url: 'https://private/token' }] });
  const root = api.mount(parent); const data = api.analyze([{ status: 'dead', history: [{ t: '2026-12-12T11:00:00Z', ok: 0 }] }, { status: 'unknown' }], [{}], now); api.render(data);
  const output = walk(root);
  assert.match(output, /优先关注/); assert.match(output, /最近 7 个 UTC 日/); assert.match(output, /无样本/); assert.match(output, /1 \/ 1 · 100%/); assert.match(output, /完整 UTC 日有样本：0 \/ 6/);
  assert.match(output, /7 日测活失败率/); assert.match(output, /1 \/ 1 个有效 TCP 样本失败；非 SLA/);
  assert.match(output, /0 存活 \/ 1 个已测活 · 1 个待检测/);
  assert.doesNotMatch(output, /PRIVATE|private\/token/);
  const content = root.children[4]; assert.equal(content.getAttribute('aria-busy'), 'false');
  api.clear(); assert.equal(content.children.length, 0); assert.equal(root.hidden, true);
});

test('quality and source shares use the loaded-node denominator and stay unknown for a source-only dashboard', () => {
  const api = fixture(); const parent = new Element();
  const checked = new Date(Date.now() - 3600000).toISOString();
  api.bind({ authorized: () => true, getNodes: () => [
    { status: 'alive', source: 'manual', latency_ms: 20, last_check: checked, history: [{ t: checked, ok: 1 }] },
    { status: 'unknown', source: 'text' },
  ], getSubs: () => [{}] });
  const root = api.mount(parent); api.refresh();
  const output = walk(root);
  assert.match(output, /占比按当前已加载节点计算/);
  assert.match(output, /优秀: 1 \/ 2 · 50%/);
  assert.match(output, /待评估: 1 \/ 2 · 50%/);
  assert.match(output, /手动添加: 1 \/ 2 · 50%/);

  api.bind({ authorized: () => true, getNodes: () => [], getSubs: () => [{}] }); api.refresh();
  assert.match(walk(root), /无节点/);
});

test('average score card shows rated nodes over the summarized-node denominator in both languages', () => {
  let language = 'zh-CN';
  const api = fixture(() => language); const parent = new Element();
  const checked = new Date(Date.now() - 3600000).toISOString();
  api.bind({ authorized: () => true, getNodes: () => [
    { status: 'alive', latency_ms: 20, last_check: checked, history: [{ t: checked, ok: 1 }] },
    { status: 'unknown' },
  ], getSubs: () => [] });
  api.mount(parent);
  assert.match(walk(parent), /平均评分 \d+ \/ 100 1 \/ 2 个当前汇总节点有评分/);
  language = 'en'; api.update();
  assert.match(walk(parent), /Average score \d+ \/ 100 1 \/ 2 currently summarized nodes rated/);
});

test('dashboard aggregate snapshots are explicit, allowlisted, account-scoped and compare unknown values safely', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now);
  const state = {
    user: 'alice', nodes: [{ id: 'PRIVATE_NODE', host: 'private.example', status: 'alive', history: [{ t: `${utcDay(-1)}T10:00:00Z`, ok: 1 }] }],
    sources: [{ name: 'PRIVATE_SOURCE', url: 'https://secret.invalid/credential', last_sync: new Date(now).toISOString() }],
  };
  api.bind({ authorized: () => true, getUser: () => state.user, getNodes: () => state.nodes, getSubs: () => state.sources });
  const root = api.mount(new Element());
  const save = aggregateSnapshotControl(root, 'save');
  const key = user => `subhub_dashboard_aggregate_snapshots_v1:${user}`;
  assert.equal(save.disabled, false);
  assert.equal(api.storage.has(key('alice')), false, 'mount and render never capture automatically');
  save.events.click();
  let raw = api.storage.get(key('alice'));
  let archive = JSON.parse(raw);
  assert.equal(archive.schema, 'subhub.dashboard-aggregate-snapshots.v1');
  assert.equal(archive.snapshots.length, 1);
  assert.deepEqual(Object.keys(archive.snapshots[0]).sort(), ['capturedAt', 'id', 'metrics', 'scope']);
  assert.equal(archive.snapshots[0].scope, 'all-loaded-unfiltered');
  assert.equal(archive.snapshots[0].metrics.evidence.latestComplete.day, utcDay(-1));
  assert.doesNotMatch(raw, /alice|PRIVATE_NODE|private\.example|PRIVATE_SOURCE|secret\.invalid|credential/);

  state.nodes = [{ id: 'SECOND_PRIVATE_NODE', status: 'dead' }];
  state.sources = [{ name: 'SECOND_PRIVATE_SOURCE' }];
  save.events.click();
  archive = JSON.parse(api.storage.get(key('alice')));
  assert.equal(archive.snapshots.length, 2);
  assert.equal(archive.snapshots[1].metrics.evidence.failureRate, null);
  assert.equal(archive.snapshots[1].metrics.evidence.latestComplete.failureRate, null);
  const aliceRaw = api.storage.get(key('alice'));
  const baseline = aggregateSnapshotControl(root, 'baseline');
  const target = aggregateSnapshotControl(root, 'target');
  assert.notEqual(baseline.value, target.value);
  assert.equal(aggregateSnapshotControl(root, 'compare').disabled, false);
  aggregateSnapshotControl(root, 'compare').events.click();
  const comparison = aggregateSnapshotControl(root, 'comparison');
  assert.match(walk(comparison), /两个本机汇总快照的目标减基准差异/);
  assert.match(walk(comparison), /缺少数据，不可比较/);
  assert.match(walk(comparison), /未知/);
  assert.doesNotMatch(walk(comparison), /PRIVATE_NODE|PRIVATE_SOURCE|secret\.invalid/);
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /这不是|只描述两次观察/);
  const changedBaseline = aggregateSnapshotControl(root, 'baseline');
  changedBaseline.value = target.value;
  changedBaseline.events.change();
  assert.doesNotMatch(walk(comparison), /目标减基准差异/);
  assert.equal(aggregateSnapshotControl(root, 'compare').disabled, true, 'the same saved observation cannot be compared with itself');

  state.user = 'bob'; api.update();
  assert.equal(aggregateSnapshotControl(root, 'list').children.length, 1, 'Bob cannot see Alice’s archived snapshots');
  aggregateSnapshotControl(root, 'save').events.click();
  assert.equal(JSON.parse(api.storage.get(key('bob'))).snapshots.length, 1);
  assert.equal(api.storage.get(key('alice')), aliceRaw, 'Bob’s save leaves Alice’s archive unchanged');
  state.user = 'alice'; api.bind({ authorized: () => false, getUser: () => state.user }); api.update();
  save.events.click();
  assert.equal(api.storage.get(key('alice')), aliceRaw, 'a stale control event after revocation cannot write');
});

test('dashboard aggregate snapshot saving rejects filtered, unloaded, truncated, corrupt and oversized scopes', () => {
  const key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  const createDashboard = (overrides = {}, storage = new Map()) => {
    const api = fixture(() => 'zh-CN', storage, null, now);
    api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}], ...overrides });
    const root = api.mount(new Element());
    return { api, root, save: aggregateSnapshotControl(root, 'save') };
  };
  const filtered = createDashboard({ filtered: () => true });
  assert.equal(filtered.save.disabled, true);
  filtered.save.events.click();
  assert.equal(filtered.api.storage.has(key), false);
  assert.match(aggregateSnapshotControl(filtered.root, 'status').textContent, /筛选/);

  const unloaded = createDashboard({ getNodes: () => null });
  assert.equal(unloaded.save.disabled, true);
  unloaded.save.events.click();
  assert.equal(unloaded.api.storage.has(key), false);

  const truncated = createDashboard({ getNodes: () => Array.from({ length: 5001 }, () => ({ status: 'unknown' })) });
  assert.equal(truncated.save.disabled, true);
  truncated.save.events.click();
  assert.equal(truncated.api.storage.has(key), false);

  for (const invalid of ['{broken', 'x'.repeat(16385)]) {
    const storage = new Map([[key, invalid]]);
    const protectedArchive = createDashboard({}, storage);
    assert.equal(protectedArchive.save.disabled, true);
    assert.equal(aggregateSnapshotControl(protectedArchive.root, 'compare').disabled, true);
    protectedArchive.save.events.click();
    assert.equal(protectedArchive.api.storage.get(key), invalid, 'invalid or over-limit archive bytes remain untouched');
    assert.match(aggregateSnapshotControl(protectedArchive.root, 'status').textContent, /损坏|超限|受保护/);
  }

  const validApi = fixture(() => 'zh-CN', new Map(), null, now);
  validApi.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const validRoot = validApi.mount(new Element());
  for (let index = 0; index < 6; index++) aggregateSnapshotControl(validRoot, 'save').events.click();
  const oversizedCountArchive = JSON.parse(validApi.storage.get(key));
  const seventh = structuredClone(oversizedCountArchive.snapshots.at(-1));
  seventh.id = `${seventh.capturedAt}#99`;
  oversizedCountArchive.snapshots.push(seventh);
  const sevenItemRaw = JSON.stringify(oversizedCountArchive);
  const tooMany = createDashboard({}, new Map([[key, sevenItemRaw]]));
  assert.equal(tooMany.save.disabled, true);
  tooMany.save.events.click();
  assert.equal(tooMany.api.storage.get(key), sevenItemRaw, 'an over-count archive is never truncated or overwritten');
});

test('dashboard aggregate snapshot archive keeps only six observations and clear requires confirmation', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now);
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'unknown' }], getSubs: () => [{}] });
  const root = api.mount(new Element()), save = aggregateSnapshotControl(root, 'save');
  for (let index = 0; index < 7; index++) save.events.click();
  const key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  const archive = JSON.parse(api.storage.get(key));
  assert.equal(archive.snapshots.length, 6);
  assert.equal(archive.snapshots[0].id, `${new Date(now).toISOString()}#2`);
  assert.equal(archive.snapshots.at(-1).id, `${new Date(now).toISOString()}#7`);
  const clear = aggregateSnapshotControl(root, 'clear');
  const before = api.storage.get(key);
  clear.events.click();
  assert.equal(api.storage.get(key), before, 'first clear activation is preview only');
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /将清除本账号的 6 个/);
  clear.events.click();
  assert.equal(JSON.parse(api.storage.get(key)).snapshots.length, 0);
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /已清除本账号/);
});

test('dashboard aggregate snapshot actions reload an externally changed archive instead of overwriting it', () => {
  const api = fixture(() => 'zh-CN', new Map(), null, now);
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const root = api.mount(new Element()), save = aggregateSnapshotControl(root, 'save');
  save.events.click();
  const key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  const externalRaw = ` ${api.storage.get(key)}`;
  api.storage.set(key, externalRaw);
  save.events.click();
  assert.equal(api.storage.get(key), externalRaw, 'the stale save does not replace data from another tab');
  assert.equal(JSON.parse(api.storage.get(key)).snapshots.length, 1);
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /另一标签页更新|another tab updated/i);
});

test('dashboard aggregate snapshot writes fail closed without cross-tab locks or storage confirmation', () => {
  const noLock = fixture(() => 'zh-CN', new Map(), null, now, { navigator: {} });
  noLock.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const noLockRoot = noLock.mount(new Element());
  assert.equal(aggregateSnapshotControl(noLockRoot, 'save').disabled, true);
  aggregateSnapshotControl(noLockRoot, 'save').events.click();
  assert.equal(noLock.storage.has('subhub_dashboard_aggregate_snapshots_v1:alice'), false);

  const api = fixture(() => 'zh-CN', new Map(), null, now);
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const root = api.mount(new Element()), key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  api.blockStorageKey(key);
  aggregateSnapshotControl(root, 'save').events.click();
  assert.equal(api.storage.has(key), false);
  assert.equal(aggregateSnapshotControl(root, 'save').disabled, true);
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /保护|安全保存/);
});

test('queued dashboard snapshot saves cannot cross a clear, remount or same-account sign-in', async () => {
  for (const reset of ['clear', 'remount', 'session']) {
    for (const rejected of [false, true]) {
      const requests = [];
      let epoch = 1, authorized = true;
      const api = fixture(() => 'zh-CN', new Map(), null, now, { navigator: { locks: {
        request(_name, _options, callback) { return new Promise((resolve, reject) => requests.push({ callback, resolve, reject })); },
      } } });
      api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
      const parent = new Element();
      let root = api.mount(parent);
      const pending = aggregateSnapshotControl(root, 'save').events.click();
      if (reset === 'session') { authorized = false; epoch++; }
      else api.clear();
      authorized = true;
      if (reset === 'remount') root = api.mount(parent); else api.update();
      const status = aggregateSnapshotControl(root, 'status'), outside = new Element();
      status.textContent = 'New dashboard state'; outside.focus();
      if (rejected) requests[0].reject(new Error('late lock failure'));
      else requests[0].resolve(await requests[0].callback());
      assert.equal(await pending, false, `${reset}: stale queued save is cancelled`);
      assert.equal(api.storage.has('subhub_dashboard_aggregate_snapshots_v1:alice'), false, `${reset}: no new-session snapshot is written`);
      assert.equal(status.textContent, 'New dashboard state', `${reset}: stale completion cannot replace status`);
      assert.equal(api.document.activeElement, outside, `${reset}: stale completion cannot move focus`);
    }
  }
});

test('a queued dashboard clear cannot provide the first confirmation for a later session', async () => {
  const requests = [];
  let queueLocks = false, epoch = 1;
  const api = fixture(() => 'zh-CN', new Map(), null, now, { navigator: { locks: {
    request(_name, _options, callback) {
      return queueLocks ? new Promise((resolve, reject) => requests.push({ callback, resolve, reject })) : Promise.resolve(callback());
    },
  } } });
  api.bind({ authorized: () => true, epoch: () => epoch, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const root = api.mount(new Element()), key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  await aggregateSnapshotControl(root, 'save').events.click();
  const before = api.storage.get(key);
  queueLocks = true;
  const oldClear = aggregateSnapshotControl(root, 'clear').events.click();
  epoch++; api.clear(); api.update();
  const newClear = aggregateSnapshotControl(root, 'clear').events.click();
  requests[0].resolve(await requests[0].callback());
  assert.equal(await oldClear, false);
  requests[1].resolve(await requests[1].callback());
  assert.equal(await newClear, false, 'the later session still needs a separate confirmation');
  assert.equal(api.storage.get(key), before, 'a previous-session activation cannot confirm deletion');
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /将清除本账号的 1 个/);
});

test('current dashboard snapshot operations still execute after waiting for a lock and refreshing', async () => {
  const requests = [];
  const api = fixture(() => 'zh-CN', new Map(), null, now, { navigator: { locks: {
    request(_name, _options, callback) { return new Promise((resolve, reject) => requests.push({ callback, resolve, reject })); },
  } } });
  api.bind({ authorized: () => true, epoch: () => 1, getUser: () => 'alice', getNodes: () => [{ status: 'alive' }], getSubs: () => [{}] });
  const root = api.mount(new Element()), key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  const save = aggregateSnapshotControl(root, 'save').events.click();
  api.update();
  requests[0].resolve(await requests[0].callback());
  assert.equal(await save, true);
  assert.equal(JSON.parse(api.storage.get(key)).snapshots.length, 1);
  const clearPreview = aggregateSnapshotControl(root, 'clear').events.click();
  api.update();
  requests[1].resolve(await requests[1].callback());
  assert.equal(await clearPreview, false);
  const clear = aggregateSnapshotControl(root, 'clear').events.click();
  requests[2].resolve(await requests[2].callback());
  assert.equal(await clear, true);
  assert.equal(JSON.parse(api.storage.get(key)).snapshots.length, 0);
});

test('queued dashboard snapshot actions preserve external focus without cancelling saves or confirmed clears', async () => {
  for (const action of ['save', 'save-failure', 'clear-preview', 'clear-confirm', 'clear-failure']) {
    for (const focus of ['outside', 'nontriggered', 'hidden-parent', 'hidden-root', 'hidden-document', 'css-hidden', 'inert', 'aria-hidden', 'disconnected-root']) {
      const { api, root, parent, key, requests, control } = await queuedSnapshotFocusFixture(action);
      const outside = new Element('input');
      if (focus === 'nontriggered') outside.focus(); else control.focus();
      const pending = control.events.click();
      if (focus === 'outside') outside.focus();
      if (focus === 'hidden-parent') parent.hidden = true;
      if (focus === 'hidden-root') root.hidden = true;
      if (focus === 'hidden-document') api.document.hidden = true;
      if (focus === 'css-hidden') root.getClientRects = () => [];
      if (focus === 'inert') parent.inert = true;
      if (focus === 'aria-hidden') parent.ariaHidden = true;
      if (focus === 'disconnected-root') root.isConnected = false;
      if (!['outside', 'nontriggered'].includes(focus)) api.document.body.focus();
      const expectedFocus = api.document.activeElement;
      requests[0].resolve(await requests[0].callback());
      const succeeds = action === 'save' || action === 'clear-confirm';
      assert.equal(await pending, succeeds, `${action}/${focus}: focus does not cancel the current operation`);
      assert.equal(JSON.parse(api.storage.get(key)).snapshots.length, action === 'save' ? 2 : action === 'clear-confirm' ? 0 : 1,
        `${action}/${focus}: the storage action still completes independently of focus`);
      assert.equal(api.document.activeElement, expectedFocus, `${action}/${focus}: no focus is stolen`);
    }
  }
});

test('queued dashboard snapshot actions restore released focus only to an available action or heading', async () => {
  for (const action of ['save', 'save-failure', 'clear-preview', 'clear-confirm', 'clear-failure']) {
    for (const focus of ['origin', 'body', 'document', 'disconnected']) {
      const { api, root, requests, control } = await queuedSnapshotFocusFixture(action);
      control.focus();
      const pending = control.events.click();
      if (focus === 'body') api.document.body.focus();
      if (focus === 'document') api.document.documentElement.focus();
      if (focus === 'disconnected') { api.document.activeElement = new Element(); api.document.activeElement.isConnected = false; }
      requests[0].resolve(await requests[0].callback());
      assert.equal(await pending, action === 'save' || action === 'clear-confirm', `${action}/${focus}: expected result`);
      const expected = action.endsWith('failure')
        ? allElements(root).find(element => element.id === 'panel-dashboard-v2-aggregate-snapshots-title')
        : action === 'clear-confirm' ? aggregateSnapshotControl(root, 'save') : control;
      assert.equal(api.document.activeElement, expected, `${action}/${focus}: the target is available and belongs to the initiating action`);
      assert.equal(expected.disabled, false);
    }
  }
});

test('dashboard aggregate snapshot trend selects allowlisted metrics and keeps unknown observations visible', () => {
  let language = 'zh-CN';
  const api = fixture(() => language, new Map(), null, now);
  const state = {
    nodes: [{ status: 'alive' }],
    sources: [{ traffic: { total: 100, upload: 0, download: 0 } }],
  };
  api.bind({ authorized: () => true, getUser: () => 'alice', getNodes: () => state.nodes, getSubs: () => state.sources });
  const root = api.mount(new Element());
  const save = aggregateSnapshotControl(root, 'save');
  save.events.click();
  state.nodes = [{ status: 'dead' }, { status: 'unknown' }];
  state.sources = [{ traffic: { total: 100, upload: 100, download: 0 } }];
  save.events.click();

  const metric = aggregateSnapshotControl(root, 'trend-metric');
  assert.equal(metric.children.length, 14, 'trend choices come from the fixed allowlist');
  metric.value = 'remaining';
  metric.events.change();
  const chart = aggregateSnapshotControl(root, 'trend-chart');
  const svg = chart.children[0];
  assert.equal(svg.getAttribute('role'), 'img');
  assert.match(svg.getAttribute('aria-label'), /手动保存的观察点/);
  assert.match(walk(svg), /100 B/);
  const list = aggregateSnapshotControl(root, 'trend-list');
  assert.equal(list.children.length, 2);
  assert.match(walk(list), /100 B/);
  assert.match(walk(list), /0 B/);
  assert.match(walk(list), /-100 B 较上次/);
  assert.match(walk(list), /2026-12-12/);
  metric.value = 'evidence.failureRate';
  metric.events.change();
  assert.match(walk(aggregateSnapshotControl(root, 'trend-chart')), /未知/);
  assert.equal(walk(aggregateSnapshotControl(root, 'trend-list')).match(/未知/g)?.length, 2,
    'unsampled probe values remain unknown instead of being rendered as zero');
  assert.match(walk(chart), /未知/);
  assert.equal(allElements(chart).some(item => item.tagName === 'svg'), false);
  assert.match(walk(chart), /暂无可绘制值/);
  language = 'en';
  api.update();
  assert.equal(metric.value, 'evidence.failureRate', 'changing language preserves the chosen metric');
  assert.equal(metric.children.find(option => option.value === 'evidence.failureRate').textContent, '7-day failure share');
  assert.match(walk(aggregateSnapshotControl(root, 'trend-chart')), /No plottable values.*unknown manually saved observations/);
  assert.equal(allElements(aggregateSnapshotControl(root, 'trend-chart')).some(item => item.tagName === 'svg'), false);
  language = 'zh-CN';
  api.update();
  metric.value = 'remaining';
  metric.events.change();
  assert.ok(allElements(aggregateSnapshotControl(root, 'trend-chart')).some(item => item.tagName === 'svg'));
  assert.match(walk(aggregateSnapshotControl(root, 'trend-list')), /0 B/);

  const archive = JSON.parse(api.storage.get('subhub_dashboard_aggregate_snapshots_v1:alice'));
  const [baselineId, targetId] = archive.snapshots.map(snapshot => snapshot.id);
  const baselineButton = aggregateSnapshotPointControl(root, baselineId, 'baseline');
  baselineButton.events.click();
  assert.equal(aggregateSnapshotControl(root, 'baseline').value, baselineId);
  assert.equal(activeDocument.activeElement, aggregateSnapshotPointControl(root, baselineId, 'baseline'), 'trend point selection returns focus to its control');
  const targetButton = aggregateSnapshotPointControl(root, targetId, 'target');
  targetButton.events.click();
  assert.equal(aggregateSnapshotPointControl(root, targetId, 'target').getAttribute('aria-pressed'), 'true');
  const compare = aggregateSnapshotControl(root, 'compare');
  assert.equal(compare.disabled, false);
  compare.events.click();
  assert.match(walk(aggregateSnapshotControl(root, 'comparison')), /-100 B/);
  assert.doesNotMatch(walk(aggregateSnapshotControl(root, 'comparison')), /\+100 B/);
});

test('dashboard aggregate snapshot JSON and CSV reports are allowlisted, escaped and authorization checked', () => {
  const blobs = [], downloads = [], revoked = [];
  class BlobMock {
    constructor(parts, options) { this.parts = parts; this.type = options.type; blobs.push(this); }
  }
  const api = fixture(() => 'zh-CN', new Map(), null, now, {
    Blob: BlobMock,
    URL: {
      createObjectURL: blob => `blob:aggregate-${blobs.indexOf(blob)}`,
      revokeObjectURL: url => revoked.push(url),
    },
    setTimeout: callback => callback(),
    onElement(element) {
      if (element.tagName === 'a') element.click = () => downloads.push({ href: element.href, download: element.download });
    },
  });
  let authorized = true;
  const state = {
    user: 'alice',
    nodes: [{ id: 'PRIVATE_NODE', host: 'secret.example', status: 'alive' }],
    sources: [{ name: 'PRIVATE_SOURCE', url: 'https://secret.invalid/token', traffic: { total: 100, upload: 0, download: 0 } }],
  };
  api.bind({ authorized: () => authorized, getUser: () => state.user, getNodes: () => state.nodes, getSubs: () => state.sources });
  const root = api.mount(new Element());
  const save = aggregateSnapshotControl(root, 'save');
  save.events.click();
  state.nodes = [{ id: 'SECOND_PRIVATE_NODE', status: 'dead' }];
  state.sources = [{ name: 'SECOND_PRIVATE_SOURCE', traffic: { total: 100, upload: 100, download: 0 } }];
  save.events.click();

  const compare = aggregateSnapshotControl(root, 'compare');
  compare.events.click();
  const exportJson = aggregateSnapshotControl(root, 'export-json');
  const exportCsv = aggregateSnapshotControl(root, 'export-csv');
  assert.equal(exportJson.disabled, false);
  assert.equal(exportCsv.disabled, false);
  exportJson.events.click();
  assert.equal(blobs.length, 1);
  assert.equal(blobs[0].type, 'application/json;charset=utf-8');
  const report = JSON.parse(blobs[0].parts.join(''));
  assert.equal(report.schema, 'subhub.dashboard-aggregate-comparison.v1');
  assert.equal(report.metrics.find(item => item.metric === 'remaining_quota_bytes').delta_target_minus_baseline, -100);
  assert.equal(report.metrics.find(item => item.metric === 'availability_percent').unit, 'percentage_points');
  assert.doesNotMatch(JSON.stringify(report), /alice|PRIVATE_NODE|secret\.example|PRIVATE_SOURCE|secret\.invalid|token/);
  assert.equal(downloads[0].download, 'subhub-dashboard-aggregate-2026-12-12-2026-12-12.json');

  exportCsv.events.click();
  assert.equal(blobs.length, 2);
  assert.equal(blobs[1].type, 'text/csv;charset=utf-8');
  const csv = blobs[1].parts.join('');
  assert.match(csv, /remaining_quota_bytes/);
  assert.match(csv, /"-100"/);
  assert.match(csv, /percentage_points/);
  assert.match(csv, /subhub\.dashboard-aggregate-comparison\.v1/);
  assert.match(walk(aggregateSnapshotControl(root, 'comparison')), /-100 B/);
  assert.doesNotMatch(csv, /PRIVATE_NODE|secret\.example|PRIVATE_SOURCE|secret\.invalid|token/);
  assert.deepEqual(revoked, ['blob:aggregate-0', 'blob:aggregate-1']);

  const key = 'subhub_dashboard_aggregate_snapshots_v1:alice';
  const externalRaw = `${api.storage.get(key)} `;
  api.storage.set(key, externalRaw);
  exportCsv.events.click();
  assert.equal(blobs.length, 2, 'a stale comparison cannot export after another tab changes the archive');
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /另一标签页更新|another tab updated/i);

  authorized = false;
  api.update();
  exportJson.events.click();
  assert.equal(blobs.length, 2, 'a stale export control cannot create a download after authorization is revoked');
  assert.match(aggregateSnapshotControl(root, 'status').textContent, /授权|Authorization/);
});
