import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(start: string, end: string) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a); return app.slice(a, b);
}

test('name and latency sorts order each pin tier without mutating the inventory', () => {
  const state = { sortMode: 'name', nodes: [ ['B', true, 10], ['C', false, null], ['A', true, 20], ['D', false, 30] ].map(([name,pinned,latency_ms]) => ({name,pinned,latency_ms,status:'alive'})) };
  const sort = runInNewContext(section('function sortedNodes()', '/* ---------------- 节点详情') + ';sortedNodes', {state});
  const names = () => Array.from(sort(), (n: any) => n.name).join('');
  assert.equal(names(), 'ABCD'); state.sortMode = 'latency'; assert.equal(names(), 'BADC');
  assert.equal(state.nodes.map(n => n.name).join(''), 'BCAD');
});

test('changing queries removes obsolete rows and selection even if the new request fails', async () => {
  const list = {innerHTML:''}, retry = {}, button = {disabled:false};
  const state = { nodeQueryKey:'status=alive', nodes:[{id:'old'}], selected:new Set(['old']), filters:{status:'dead'} };
  const load = runInNewContext(section('let nodeLoadFailNotified', 'const FAIL_REASON_LABELS') + ';loadNodes', {
    state, URLSearchParams, $:(s:string) => s === '#nodeList' ? list : s === '#retryNodes' ? retry : button,
    updateBatchBar() {}, toast() {}, api:async () => { throw Error('Offline'); },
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
    section('function sortedNodes()', '/* ---------------- 节点详情'),
    section('let nodeLoadFailNotified', 'const FAIL_REASON_LABELS'),
    section("$('#sortMode').addEventListener", '/* 回车快捷提交'),
    "function renderNodes() { list.innerHTML = sortedNodes().map(n => n.name).join(','); }",
    'loadNodes',
  ].join('\n'), {
    state, list, URLSearchParams, $:(key: string) => controls.get(key), updateBatchBar() {}, toast() {},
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
