import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');

function section(start: string, end: string) {
  const first = app.indexOf(start), last = app.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `missing ${start}`);
  return app.slice(first, last);
}

function inventory() {
  const checked = new Date().toISOString();
  const healthy = { status: 'alive', latency_ms: 20, last_check: checked,
    history: Array.from({ length: 3 }, () => ({ t: checked, ok: 1, ms: 20 })) };
  return [
    { ...healthy, id: 'ss-text', name: 'SS text', type: 'ss', source: 'text' },
    { ...healthy, id: 'ss-sub', name: 'SS subscription', type: 'ss', source: 'subscription' },
    { ...healthy, id: 'vless-sub', name: 'VLESS subscription', type: 'vless', source: 'subscription' },
    { ...healthy, id: 'ss-dead', name: 'Dead subscription', type: 'ss', source: 'subscription', status: 'dead', latency_ms: null },
    { id: 'ss-unknown', name: 'Unknown subscription', type: 'ss', source: 'subscription', status: 'unknown', latency_ms: null, history: [] },
  ];
}

const sorting = section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗');
const facets = section('function applyLocalNodeFacet(', "$('#protocolFilter').addEventListener");

test('protocol, source and quality are intersected and each facet invalidates the cached result', () => {
  const nodes = inventory();
  const state = { nodes, sortMode: 'default', qualityFilter: '', protocolFilter: '', sourceFilter: '' };
  const sorted = runInNewContext(quality + '\n' + sorting + ';sortedNodes', { state });
  const ids = () => Array.from(sorted(), (node: any) => node.id);
  assert.equal(ids().length, 5);
  state.protocolFilter = 'ss';
  assert.deepEqual(ids(), ['ss-text', 'ss-sub', 'ss-dead', 'ss-unknown']);
  state.sourceFilter = 'subscription';
  assert.deepEqual(ids(), ['ss-sub', 'ss-dead', 'ss-unknown']);
  state.qualityFilter = 'excellent';
  assert.deepEqual(ids(), ['ss-sub']);
  state.protocolFilter = 'vless';
  assert.deepEqual(ids(), ['vless-sub']);
  state.sourceFilter = 'text';
  assert.deepEqual(ids(), []);
  assert.deepEqual(nodes.map(node => node.id), ['ss-text', 'ss-sub', 'vless-sub', 'ss-dead', 'ss-unknown']);
});

test('local facet changes reset selection and pagination without loading or changing the inventory', () => {
  const state = { nodes: inventory(), sortMode: 'default', qualityFilter: 'excellent', qualityReasonFilter: '', protocolFilter: '', sourceFilter: '',
    nodeQueryKey: '', filters: { q: '', status: '', country: '' }, selected: new Set(['vless-sub']), renderLimit: 800 };
  const reset = { hidden: true };
  let requests = 0;
  const renders: string[][] = [];
  const original = state.nodes;
  const apply = runInNewContext([quality, sorting, facets, ';applyLocalNodeFacet'].join('\n'), {
    state, SubHubNodeQuality: { isFilterReason: (value: string) => ['', 'freshness'].includes(value) }, $: () => reset,
    SubHubNodeWorkspace: { validFacet: (field: string, value: string) => field === 'qualityReasonFilter'
      ? ['', 'freshness'].includes(value) : ['protocolFilter', 'sourceFilter'].includes(field) && typeof value === 'string' && !/[^a-zA-Z0-9:_-]/.test(value) },
    api() { requests++; }, loadNodes() { requests++; },
    renderNodes() { renders.push(state.nodes.filter(node => !state.protocolFilter || node.type === state.protocolFilter).map(node => node.id)); },
  });
  apply('protocolFilter', 'ss');
  assert.equal(state.protocolFilter, 'ss');
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  assert.equal(reset.hidden, false);
  assert.equal(renders.length, 1);
  assert.equal(state.nodes, original);
  assert.equal(requests, 0);
  state.selected.add('ss-text'); state.renderLimit = 500;
  apply('sourceFilter', 'subscription');
  assert.equal(state.sourceFilter, 'subscription');
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  assert.equal(requests, 0);
  apply('qualityReasonFilter', 'freshness');
  assert.equal(state.qualityReasonFilter, 'freshness');
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  apply('qualityReasonFilter', 'not-a-reason');
  assert.equal(state.qualityReasonFilter, 'freshness');
  apply('sourceFilter', ''); apply('protocolFilter', '');
  assert.equal(state.qualityFilter, 'excellent');
  assert.equal(state.qualityReasonFilter, 'freshness');
  assert.equal(reset.hidden, false);
});

test('pending and failed inventory keeps its loading state while local filters change', () => {
  const state = { protocolFilter: '', sourceFilter: '', qualityFilter: '', selected: new Set(['stale']), renderLimit: 900,
    nodeQueryKey: null, filters: { q: '', status: '', country: '' } };
  let renders = 0;
  const apply = runInNewContext(facets + ';applyLocalNodeFacet', {
    state, SubHubNodeQuality: { isFilterReason: (value: string) => ['', 'text'].includes(value) },
    SubHubNodeWorkspace: { validFacet: (field: string, value: string) => field === 'qualityReasonFilter'
      ? ['', 'text'].includes(value) : ['protocolFilter', 'sourceFilter'].includes(field) && typeof value === 'string' && !/[^a-zA-Z0-9:_-]/.test(value) },
    hasLocalNodeFilters: () => !!(state.qualityFilter || state.qualityReasonFilter || state.protocolFilter || state.sourceFilter),
    $: () => ({}), renderNodes() { renders++; },
  });
  apply('sourceFilter', 'text');
  assert.equal(state.sourceFilter, 'text');
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  assert.equal(renders, 0);
  apply('sortMode', 'name');
  apply('sourceFilter', '<script>');
  apply('protocolFilter', {});
  assert.equal(state.sourceFilter, 'text');
  assert.equal(state.protocolFilter, '');
});

test('select all and current-list probing use the exact protocol-source-quality intersection', async () => {
  const state = { nodes: inventory(), sortMode: 'default', qualityFilter: 'excellent', protocolFilter: 'ss',
    sourceFilter: 'subscription', selected: new Set<string>() };
  const handlers = new Map<string, (event?: any) => any>();
  const posts: any[] = [];
  let polls = 0;
  runInNewContext([
    quality, sorting,
    section("$('#cbAll').addEventListener", "$('#btnClearSelection').addEventListener"),
    section("$('#btnTestVisible').addEventListener", '/* 排序 */'),
  ].join('\n'), {
    state, authEpoch: 0, isAdmin: () => true,
    $: (selector: string) => ({ addEventListener(_type: string, handler: (event?: any) => any) { handlers.set(selector, handler); } }),
    $$: () => [], updateBatchBar() {}, toast() {},
    post: async (path: string, payload: unknown) => posts.push(JSON.parse(JSON.stringify({ path, payload }))),
    startCheckPolling() { polls++; },
  });
  handlers.get('#cbAll')!({ target: { checked: true } });
  assert.deepEqual([...state.selected], ['ss-sub']);
  await handlers.get('#btnTestVisible')!();
  assert.deepEqual(posts, [{ path: '/api/nodes/test', payload: { ids: ['ss-sub'] } }]);
  assert.equal(polls, 1);
  state.sourceFilter = 'manual';
  await handlers.get('#btnTestVisible')!();
  assert.equal(posts.length, 1);
  handlers.get('#cbAll')!({ target: { checked: false } });
  assert.equal(state.selected.size, 0);
});
