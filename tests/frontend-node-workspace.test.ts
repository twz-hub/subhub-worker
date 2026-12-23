import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { scoreNodeQuality } from '../src/node-quality.ts';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(start: string, end: string) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a); return app.slice(a, b);
}

test('node row trends include only valid TCP observations and do not invent latency', () => {
  const trendBars = runInNewContext(section('function trendBars(node)', 'function hasAnyNode()') + ';trendBars', {
    esc: (value: unknown) => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!)),
  }) as (node: unknown) => string;
  const bars = trendBars({ history: [
    { t: 'skipped', ok: 0, reason: 'udp_unsupported' },
    { t: 'measured', ok: 1, ms: 50 },
    { t: 'unmeasured', ok: 1, ms: null },
    { t: 'failed', ok: 0, ms: null },
    { t: 'malformed', ok: 3, ms: 9000 },
  ] });
  assert.match(bars, /最近一次：failed · 失效/);
  assert.doesNotMatch(bars, /skipped|malformed/);
  assert.equal((bars.match(/<i\b/g) || []).length, 3);
  assert.match(bars, /height:4px/);
  assert.match(bars, /title="存活，延迟未知"/);
  assert.doesNotMatch(bars, /height:9px[^>]*><\/i>.*height:9px/);

  const noEvidence = trendBars({ history: [{ t: 'skipped', ok: 0, reason: 'dns' }, { t: 'malformed', ok: null }] });
  assert.match(noEvidence, /暂无有效测活记录/);
  assert.doesNotMatch(noEvidence, /class="fail"/);
});

test('name and latency sorts order each pin tier without mutating the inventory', () => {
  const state = { sortMode: 'name', nodes: [ ['B', true, 10], ['C', false, null], ['A', true, 20], ['D', false, 30] ].map(([name,pinned,latency_ms]) => ({name,pinned,latency_ms,status:'alive'})) };
  const sort = runInNewContext(section('let sortedNodeCache =', 'let detailNodeId = null;') + ';sortedNodes', {state});
  const names = () => Array.from(sort(), (n: any) => n.name).join('');
  assert.equal(names(), 'ABCD'); state.sortMode = 'latency'; assert.equal(names(), 'BADC');
  assert.equal(state.nodes.map(n => n.name).join(''), 'BCAD');
});

test('authentication clears cached node references with the visible inventory', () => {
  const nodes = [{name:'Sensitive node', history:[{ok:0, ms:null}]}];
  const state = { sortMode:'default', nodes };
  const cache = runInNewContext(
    section('let sortedNodeCache =', 'let detailNodeId = null;') +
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
    clearSortedNodeCache() {}, updateBatchBar() {}, toast() {}, api:async () => { throw Error('Offline'); },
  });
  await load(true);
  assert.equal(state.selected.size, 0); assert.equal(state.nodes.length, 0); assert.equal(button.disabled, true);
  assert.equal(state.filters.status, 'dead'); assert.match(list.innerHTML, /重新加载/); assert.equal(typeof (retry as any).onclick, 'function');
});

test('reselecting the active status preserves the selection and the number of displayed rows', () => {
  const state = { filters: {q:'', status:'alive', country:'JP'}, selected:new Set(['one']), renderLimit:500 };
  let requests = 0;
  const apply = runInNewContext(section('function setNodeFilters(next)', 'function showNodeResults(') + ';applyNodeFilters', {
    state, $:() => ({value:''}), $$:() => [], loadNodes:() => { requests++; },
  });
  apply({status:'alive', q:''});
  assert.deepEqual([...state.selected], ['one']);
  assert.equal(state.renderLimit, 500);
  assert.equal(requests, 0);
  apply({status:'dead', q:''});
  assert.equal(state.selected.size, 0);
  assert.equal(requests, 1);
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
    section('let sortedNodeCache =', 'let detailNodeId = null;'),
    section('let nodeLoadFailNotified', 'const FAIL_REASON_LABELS'),
    section("$('#sortMode').addEventListener", 'function activateImportMode('),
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
  const document = { activeElement:null as unknown, body:{}, documentElement:{}, hidden:false, visibilityState:'visible' };
  let buttonDisabled = false;
  const button: any = {
    textContent:'', onclick:null as null | (() => void), setAttribute() {}, removeAttribute() {},
    get isConnected() { return footerVisible; }, getClientRects:() => footerVisible ? [{}] : [], closest:() => null,
    focus() { document.activeElement = this; },
    get disabled() { return buttonDisabled; },
    set disabled(value: boolean) { buttonDisabled = value; if (value && document.activeElement === this) document.activeElement = null; },
  };
  const lastName = { isConnected:true, getClientRects:() => [{}], closest:() => null, focus() { focused = this; } };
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
    isConnected:true, getClientRects:() => [{}], closest:() => null,
    set innerHTML(value: string) {
      html = value;
      renderedRows = value.match(/class="node-row/g)?.length || 0;
      footerVisible = value.includes('id="nodeRenderFooter"');
    },
    get innerHTML() { return html; },
    querySelector() { return lastName; },
  };
  const element = (selector: string) => selector === '#nodeList' ? list
    : selector === '#nodeRenderFooter' ? (footerVisible ? footer : null)
    : selector === '#btnRenderMore' ? (footerVisible ? button : null) : {};
  const render = runInNewContext([
    section('let sortedNodeCache =', 'let detailNodeId = null;'),
    section('function trendBars(node)', 'function hasAnyNode()'),
    ';renderNodes',
  ].join('\n'),
    { state, document, nodeVirtualScrollOnly: false, SubHubNodeQuality: { scoreNodeQuality }, updateBatchBar() {}, isAdmin:() => false,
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
    document.activeElement = button;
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
