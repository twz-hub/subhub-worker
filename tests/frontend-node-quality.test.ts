import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');

function section(start: string, end: string) {
  const first = app.indexOf(start), last = app.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return app.slice(first, last);
}

function inventory() {
  const checked = new Date().toISOString();
  const history = Array.from({ length: 3 }, () => ({ t: checked, ok: 1, ms: 30 }));
  return [
    { id: 'poor', name: 'Poor', pinned: false, status: 'dead', latency_ms: 4000, last_check: checked, history: [] },
    { id: 'unknown', name: 'Unknown', pinned: false, status: 'unknown', latency_ms: null, history: [] },
    { id: 'excellent', name: 'Excellent', pinned: false, status: 'alive', latency_ms: 30, last_check: checked, history },
    { id: 'pinned-poor', name: 'Pinned poor', pinned: true, status: 'dead', latency_ms: 4000, last_check: checked, history: [] },
    { id: 'good', name: 'Good', pinned: false, status: 'alive', latency_ms: 800, last_check: checked, history },
  ];
}

const sorting = section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗');

test('quality ordering keeps pin tiers and puts unmeasured nodes last without changing inventory', () => {
  const nodes = inventory();
  const state = { nodes, sortMode: 'quality', qualityFilter: '' };
  const sort = runInNewContext(quality + '\n' + sorting + ';sortedNodes', { state });
  const ids = () => Array.from(sort(), (node: any) => node.id);
  assert.deepEqual(ids(), ['pinned-poor', 'excellent', 'good', 'poor', 'unknown']);
  assert.deepEqual(nodes.map(node => node.id), ['poor', 'unknown', 'excellent', 'pinned-poor', 'good']);
  state.qualityFilter = 'poor';
  assert.deepEqual(ids(), ['pinned-poor', 'poor']);
  state.qualityFilter = 'unknown';
  assert.deepEqual(ids(), ['unknown']);
  state.qualityFilter = 'fair';
  assert.deepEqual(ids(), []);
});

test('quality changes reuse loaded inventory, clear selection and reset pagination without a request', () => {
  const state = { nodes: inventory(), sortMode: 'quality', qualityFilter: '', renderLimit: 500,
    nodeQueryKey: '', selected: new Set(['poor']), filters: { q: '', status: '', country: '' } };
  let change!: (event: { target: { value: string } }) => void;
  let requests = 0;
  const rendered: string[][] = [];
  const reset = { hidden: true };
  const nodes = state.nodes;
  const code = quality + '\n' + sorting + '\n' +
    section("$('#qualityFilter').addEventListener", '/* 批量操作 */');
  const context = {
    state, api() { requests++; }, loadNodes() { requests++; },
    $: (selector: string) => selector === '#qualityFilter'
      ? { addEventListener(_event: string, handler: typeof change) { change = handler; } } : reset,
    renderNodes() {},
  };
  runInNewContext(code + '\nrenderNodes = () => record(sortedNodes().map(node => node.id));', {
    ...context, record: (ids: string[]) => rendered.push(Array.from(ids)),
  });
  change({ target: { value: 'excellent' } });
  assert.deepEqual(rendered, [['excellent']]);
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  assert.equal(reset.hidden, false);
  assert.equal(state.nodes, nodes);
  assert.equal(requests, 0);
  change({ target: { value: '' } });
  assert.equal(rendered[1].length, nodes.length);
  assert.equal(reset.hidden, true);
  assert.equal(requests, 0);
});

test('quality changes preserve a pending or failed list instead of rendering stale rows', () => {
  const state = { qualityFilter: '', renderLimit: 500, nodeQueryKey: null,
    selected: new Set(['stale']), filters: { q: '', status: '', country: '' } };
  let change!: (event: { target: { value: string } }) => void;
  let renders = 0;
  runInNewContext(section("$('#qualityFilter').addEventListener", '/* 批量操作 */'), {
    state, renderNodes() { renders++; },
    $: (selector: string) => selector === '#qualityFilter'
      ? { addEventListener(_event: string, handler: typeof change) { change = handler; } } : {},
  });
  change({ target: { value: 'good' } });
  assert.equal(state.qualityFilter, 'good');
  assert.equal(state.selected.size, 0);
  assert.equal(renders, 0);
});

test('select all and current-list checks only target the visible quality grade', async () => {
  const state = { nodes: inventory(), sortMode: 'quality', qualityFilter: 'excellent', selected: new Set() };
  const handlers = new Map<string, (event?: any) => any>();
  const writes: Array<{ path: string; payload: { ids: string[] } }> = [];
  let polls = 0;
  runInNewContext([
    quality, sorting,
    section("$('#cbAll').addEventListener", "$('#btnClearSelection').addEventListener"),
    section("$('#btnTestVisible').addEventListener", '/* 排序 */'),
  ].join('\n'), {
    state, authEpoch: 0, isAdmin: () => true,
    $: (selector: string) => ({ addEventListener(_event: string, handler: (event?: any) => any) { handlers.set(selector, handler); } }),
    $$: () => [], updateBatchBar() {}, toast() {},
    post: async (path: string, payload: { ids: string[] }) => {
      writes.push({ path, payload: JSON.parse(JSON.stringify(payload)) });
    },
    startCheckPolling() { polls++; },
  });
  handlers.get('#cbAll')!({ target: { checked: true } });
  assert.deepEqual([...state.selected], ['excellent']);
  await handlers.get('#btnTestVisible')!();
  assert.deepEqual(writes, [{ path: '/api/nodes/test', payload: { ids: ['excellent'] } }]);
  assert.equal(polls, 1);
  state.qualityFilter = 'fair';
  await handlers.get('#btnTestVisible')!();
  assert.equal(writes.length, 1);
  handlers.get('#cbAll')!({ target: { checked: false } });
  assert.equal(state.selected.size, 0);
});
