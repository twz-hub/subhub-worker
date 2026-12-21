import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { scoreNodeQuality } from '../src/node-quality.ts';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('../static/node-workspace.js', import.meta.url), 'utf8');
function section(start: string, end: string) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a); return app.slice(a, b);
}

test('name and latency sorts order each pin tier without mutating the inventory', () => {
  const state = { sortMode: 'name', nodes: [ ['B', true, 10], ['C', false, null], ['A', true, 20], ['D', false, 30] ].map(([name,pinned,latency_ms]) => ({name,pinned,latency_ms,status:'alive'})) };
  const sort = runInNewContext(`globalThis.SubHubNodeQuality = { safeScoreNodeQuality: () => ({ grade: 'good', score: 70, deductions: [] }) };\n${workspace}\n${section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗')}\n;sortedNodes`, {state});
  const names = () => Array.from(sort(), (n: any) => n.name).join('');
  assert.equal(names(), 'ABCD'); state.sortMode = 'latency'; assert.equal(names(), 'BADC');
  assert.equal(state.nodes.map(n => n.name).join(''), 'BCAD');
});

test('authentication clears cached node references with the visible inventory', () => {
  const nodes = [{name:'Sensitive node', history:[{ok:0, ms:null}]}];
  const state = { sortMode:'default', nodes };
  const cache = runInNewContext(
    workspace + '\n' + section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗') +
      ';({ sortedNodes, clearSortedNodeCache, getCache:() => sortedNodeCache })',
    {state},
  ) as { sortedNodes: () => unknown[]; clearSortedNodeCache: () => void; getCache: () => any };

  cache.sortedNodes();
  assert.equal(cache.getCache().source, nodes);
  assert.equal(cache.getCache().nodes.length, 1);
  assert.match(section('function showAuthMask(', 'function setAuthPasswordVisible('), /clearSortedNodeCache\(\)/);
  state.nodes = [];
  cache.clearSortedNodeCache();
  assert.equal(cache.getCache().source, null);
  assert.deepEqual(Array.from(cache.getCache().nodes), []);
});

test('changing queries removes obsolete rows and selection even if the new request fails', async () => {
  const list = {innerHTML:''}, retry = {}, button = {disabled:false};
  const state = { nodeQueryKey:'status=alive', nodes:[{id:'old'}], selected:new Set(['old']), filters:{status:'dead'} };
  const load = runInNewContext(section('let nodeLoadFailNotified', 'const FAIL_REASON_LABELS') + ';loadNodes', {
    state, URLSearchParams, $:(s:string) => s === '#nodeList' ? list : s === '#retryNodes' ? retry : button,
    clearSortedNodeCache() {}, refreshNodeFacets() {}, updateBatchBar() {}, toast() {}, api:async () => { throw Error('Offline'); },
  });
  await load(true);
  assert.equal(state.selected.size, 0); assert.equal(state.nodes.length, 0); assert.equal(button.disabled, true);
  assert.equal(state.filters.status, 'dead'); assert.match(list.innerHTML, /重新加载/); assert.equal(typeof (retry as any).onclick, 'function');
});

test('reselecting the active status preserves the selection and the number of displayed rows', () => {
  const state = { filters: {q:'', status:'alive', country:'JP'}, qualityFilter:'excellent', qualityReasonFilter:'freshness', qualityCoverageFilter:'developing',
    protocolFilter:'ss', sourceFilter:'text', selected:new Set(['one']), renderLimit:500 };
  let requests = 0;
  const apply = runInNewContext(section('function setNodeFilters(next)', 'function showNodeResults(') + ';applyNodeFilters', {
    state, hasLocalNodeFilters:() => true, hasFilters: () => true, $:() => ({value:''}), $$:() => [], loadNodes:() => { requests++; },
  });
  apply({status:'alive', q:''});
  assert.deepEqual([...state.selected], ['one']);
  assert.equal(state.renderLimit, 500);
  assert.equal(requests, 0);
  apply({status:'dead', q:''});
  assert.equal(state.selected.size, 0);
  assert.equal(state.qualityFilter, 'excellent');
  assert.equal(state.qualityReasonFilter, 'freshness');
  assert.equal(state.qualityCoverageFilter, 'developing');
  assert.equal(state.protocolFilter, 'ss');
  assert.equal(state.sourceFilter, 'text');
  assert.equal(requests, 1);
});

test('rendering node summaries refreshes loaded quality reason counts in place', () => {
  const nodes = [{ id: 'loaded' }];
  const state = { nodes, filters: { q: '', status: '', country: '' }, qualityReasonFilter: 'freshness', qualityCoverageFilter: 'broader' };
  const calls: unknown[][] = [];
  const summaryCalls: unknown[][] = [];
  const elements = new Map<string, any>([
    ['#qualityReasonFilter', { value: 'freshness' }], ['#qualityCoverageFilter', { value: 'broader' }],
    ['#nodeWorkspaceSummary', {}], ['#nodeResultCount', {}],
  ]);
  const scoreNode = () => ({ score: 80, samples: 8 });
  const render = runInNewContext(section('function renderNodeSummary(', 'function updateBatchBar(') + ';renderNodeSummary', {
    state,
    hasFilters: () => true,
    nodeQuality: scoreNode,
    $: (selector: string) => elements.get(selector),
    SubHubNodeWorkspace: {
      renderQualityReasons: (...args: unknown[]) => { calls.push(args); },
      renderSummary: (...args: unknown[]) => summaryCalls.push(args),
    },
    SubHubNodeEvidenceCoverage: {
      renderPanel: (...args: unknown[]) => summaryCalls.push(args),
    },
    SubHubI18n: { t: (_key: string, values: { count: number }) => `nodes ${values.count}` },
  }) as (results: unknown[]) => void;
  const results = [{ id: 'matched' }];
  render(results);
  assert.deepEqual(calls[0], [elements.get('#qualityReasonFilter'), nodes, 'freshness']);
  assert.deepEqual(summaryCalls[0], [elements.get('#nodeWorkspaceSummary'), results, 'freshness']);
  assert.deepEqual(summaryCalls[1], [state, scoreNode, results]);
  assert.equal(elements.get('#nodeResultCount').textContent, 'nodes 1');
});

test('sort changes preserve loading and retry states and take effect when the request recovers', async () => {
  const state = { nodeQueryKey:null, nodes:[], filters:{}, selected:new Set(), sortMode:'default' };
  const list = {innerHTML:''}, retry = {onclick:null as null | (() => Promise<void>)};
  let changeSort!: (e: {target:{value:string}}) => void;
  let resolve!: (data: unknown) => void, reject!: (error: Error) => void;
  const controls = new Map<string, unknown>([
    ['#nodeList', list], ['#retryNodes', retry], ['#btnTestVisible', {}],
    ['#sortMode', {addEventListener: (_: string, fn: typeof changeSort) => { changeSort = fn; }}],
  ]);
  const load = runInNewContext([
    "globalThis.SubHubNodeQuality = { safeScoreNodeQuality: () => ({ grade: 'good', score: 70, deductions: [] }) };",
    workspace, section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗'),
    section('let nodeLoadFailNotified', 'const FAIL_REASON_LABELS'),
    section("$('#sortMode').addEventListener", '/* 回车快捷提交'),
    "function renderNodes() { list.innerHTML = sortedNodes().map(n => n.name).join(','); }",
    'loadNodes',
  ].join('\n'), {
    state, list, URLSearchParams, $:(key: string) => controls.get(key), updateBatchBar() {}, toast() {},
    clearSortedNodeCache() {}, refreshNodeFacets() {},
    api:() => new Promise((ok, fail) => { resolve = ok; reject = fail; }),
  });
  const loading = load(true);
  assert.match(list.innerHTML, /正在读取/);
  changeSort({target:{value:'latency'}});
  assert.match(list.innerHTML, /正在读取/);
  reject(Error('Offline')); await loading;
  assert.match(list.innerHTML, /重新加载/);
  changeSort({target:{value:'name'}});
  assert.match(list.innerHTML, /重新加载/);
  const retrying = retry.onclick!();
  resolve({total:2, nodes:[{name:'Z'}, {name:'A'}]}); await retrying;
  assert.equal(list.innerHTML, 'A,Z');
  changeSort({target:{value:'default'}});
  assert.equal(list.innerHTML, 'Z,A');
});

test('5000 node inventory renders in bounded batches and reuses the sorted snapshot', () => {
  let sortCalls = 0;
  class MeasuredArray<T> extends Array<T> {
    sort(compare?: (a: T, b: T) => number) { sortCalls++; return super.sort(compare); }
  }
  const nodes = MeasuredArray.from(Array.from({ length: 5000 }, (_, index) => ({
    id: 'node-' + index, name: 'Node ' + index, type: 'vless', server: 'node.example.invalid', port: 443,
    country: 'US', status: 'unknown', disabled: false, pinned: false, history: [],
  })));
  const state = { nodes, selected: new Set(), filters: {q:'', status:'', country:''}, renderLimit:200,
    sortMode:'default', runtime:null };
  let html = '', renderedRows = 0, footerVisible = false, focused: unknown = null;
  const batches: number[] = [];
  const frames: Array<() => void> = [];
  const button: any = { textContent:'', disabled:false, onclick:null as null | (() => void), setAttribute() {}, removeAttribute() {} };
  const lastName = { focus() { focused = this; } };
  const footer = {
    setAttribute() {},
    insertAdjacentHTML(position: string, content: string) {
      assert.equal(position, 'beforebegin');
      const count = content.match(/class="node-row/g)?.length || 0;
      renderedRows += count; batches.push(count);
    },
    remove() { footerVisible = false; },
  };
  const list: any = {
    set innerHTML(value: string) {
      html = value;
      renderedRows = value.match(/class="node-row/g)?.length || 0;
      footerVisible = value.includes('id="nodeRenderFooter"');
    },
    get innerHTML() { return html; },
    querySelector() { return lastName; },
  };
  const document = { activeElement:null as unknown };
  const element = (selector: string) => selector === '#nodeList' ? list
    : selector === '#nodeRenderFooter' ? (footerVisible ? footer : null)
    : selector === '#btnRenderMore' ? (footerVisible ? button : null) : {};
  const render = runInNewContext([
    workspace, section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗'),
    section('function trendBars(node)', 'function hasAnyNode()'),
    ';renderNodes',
  ].join('\n'),
    { state, document, nodeVirtualScrollOnly: false, SubHubNodeQuality: { scoreNodeQuality,
      safeScoreNodeQuality: scoreNodeQuality, presentQuality: quality => ({ label: quality.label || 'Good', details: 'Scoring evidence' }) }, updateBatchBar() {}, isAdmin:() => false,
      window: { requestAnimationFrame(callback: () => void) { frames.push(callback); } },
      esc:String, flagSVG:() => '', iconHTML:() => '', countryLabel:() => 'US',
      statusBadge:() => '', trendBars:() => '', $:element });

  render();
  assert.equal(renderedRows, 200);
  assert.equal(sortCalls, 1);
  document.activeElement = button;
  button.onclick();
  assert.equal(button.disabled, true);
  button.onclick();
  assert.equal(frames.length, 1, 'repeated activation must not schedule duplicate batches');
  const flushFrame = () => {
    const next = frames.shift();
    assert.ok(next, 'a render frame should be queued');
    next();
  };
  flushFrame();
  assert.equal(renderedRows, 250);
  assert.deepEqual(batches, [50]);
  assert.match(button.textContent, /250 \/ 5000/);
  while (state.renderLimit < 500) flushFrame();
  assert.equal(renderedRows, 500);
  assert.equal(button.disabled, false);
  assert.equal(sortCalls, 1);
  assert.match(button.textContent, /500 \/ 5000/);
  while (footerVisible) {
    button.onclick();
    while (frames.length) flushFrame();
  }
  assert.equal(renderedRows, 5000);
  assert.equal(batches.length, 96);
  assert.ok(batches.every(count => count <= 50));
  assert.equal(sortCalls, 1);
  assert.equal(footerVisible, false);
  assert.equal(focused, lastName);
});
