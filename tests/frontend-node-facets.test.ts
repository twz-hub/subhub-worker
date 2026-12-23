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

const sorting = section('let sortedNodeCache =', 'let detailNodeId = null;');
const facets = section('function applyLocalNodeFacet(', "$('#protocolFilter').addEventListener");
const refreshFacets = section('function refreshNodeFacets() {', '\nfunction applyLocalNodeFacet(');
const filterDisable = section('function setDisabled(', '\nasync function loadCountries() {');
const loadCountrySource = section('async function loadCountries() {', '\nlet nodeLoadFailNotified = false;');
const nodeTest = section('async function requestNodeTest(', 'async function runTestAll() {');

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
  const state = { nodes: inventory(), sortMode: 'default', qualityFilter: 'excellent', protocolFilter: '', sourceFilter: '',
    nodeQueryKey: '', filters: { q: '', status: '', country: '' }, selected: new Set(['vless-sub']), renderLimit: 800 };
  const reset = { hidden: true };
  let requests = 0;
  const renders: string[][] = [];
  const original = state.nodes;
  const apply = runInNewContext([quality, sorting, facets, ';applyLocalNodeFacet'].join('\n'), {
    state, $: () => reset,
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
  apply('sourceFilter', ''); apply('protocolFilter', '');
  assert.equal(state.qualityFilter, 'excellent');
  assert.equal(reset.hidden, false);
});

test('pending and failed inventory keeps its loading state while local filters change', () => {
  const state = { protocolFilter: '', sourceFilter: '', qualityFilter: '', selected: new Set(['stale']), renderLimit: 900,
    nodeQueryKey: null, filters: { q: '', status: '', country: '' } };
  let renders = 0;
  const apply = runInNewContext(facets + ';applyLocalNodeFacet', {
    state, $: () => ({}), renderNodes() { renders++; },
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

test('empty node facets disable no-op selectors but keep stale filters clearable and restore real choices', () => {
  const makeSelect = () => ({ value: '', disabled: false, children: [], replaceChildren(...children: unknown[]) { this.children = children; } });
  const state = { nodes: [], protocolFilter: '', sourceFilter: '' };
  const controls = new Map([['#protocolFilter', makeSelect()], ['#sourceFilter', makeSelect()]]);
  const refresh = runInNewContext(`${filterDisable}${refreshFacets}; refreshNodeFacets;`, {
    state,
    $: (selector: string) => controls.get(selector),
    document: { createElement: () => ({ value: '', textContent: '' }) },
    SubHubNodeWorkspace: { facets: (nodes: Array<{ type: string; source: string }>) => nodes.length
      ? { protocols: [{ value: nodes[0].type, label: nodes[0].type, count: 1 }], sources: [{ value: nodes[0].source, label: nodes[0].source, count: 1 }] }
      : { protocols: [], sources: [] } },
  }) as () => void;

  refresh();
  assert.equal(controls.get('#protocolFilter')!.disabled, true);
  assert.equal(controls.get('#sourceFilter')!.disabled, true);
  state.protocolFilter = 'ss';
  state.sourceFilter = 'text';
  refresh();
  assert.equal(controls.get('#protocolFilter')!.disabled, false);
  assert.equal(controls.get('#protocolFilter')!.value, 'ss');
  assert.equal(controls.get('#sourceFilter')!.disabled, false);
  assert.equal(controls.get('#sourceFilter')!.value, 'text');
  state.protocolFilter = '';
  state.sourceFilter = '';
  state.nodes = [{ type: 'vless', source: 'subscription' }];
  refresh();
  assert.equal(controls.get('#protocolFilter')!.disabled, false);
  assert.equal(controls.get('#sourceFilter')!.disabled, false);
  assert.equal(controls.get('#protocolFilter')!.children.length, 2);
  assert.equal(controls.get('#sourceFilter')!.children.length, 2);
});

test('empty country facet disables only the empty default and restores stale or real options', async () => {
  const state = { countries: [] as Array<[string, string, string, number]>, filters: { country: '' } };
  const select = { value: '', disabled: false, innerHTML: '' };
  let rows: Array<[string, string, string, number]> = [];
  const loadCountries = runInNewContext(`${filterDisable}${loadCountrySource}; loadCountries;`, {
    state,
    countryLoadRequest: 0,
    authEpoch: 0,
    api: async () => ({ countries: rows }),
    $: () => select,
    document: { activeElement: {}, hidden: false },
    esc: (value: string) => value,
  }) as () => Promise<void>;

  await loadCountries();
  assert.equal(select.disabled, true);
  state.filters.country = 'JP';
  await loadCountries();
  assert.equal(select.disabled, false);
  assert.match(select.innerHTML, /JP \(0\)/);
  state.filters.country = '';
  rows = [['CA', 'CA', 'Canada', 1]];
  await loadCountries();
  assert.equal(select.disabled, false);
  assert.match(select.innerHTML, /Canada/);
});

test('disabling an empty focused country facet moves focus to search without stealing external focus', async () => {
  const state = { countries: [] as Array<[string, string, string, number]>, filters: { country: '' }, page: 'nodes' };
  const document: any = { activeElement: null, hidden: false, body: {}, documentElement: {} };
  const select: any = { value: '', disabled: false, innerHTML: '', focus() { document.activeElement = this; } };
  const search = { focus() { document.activeElement = this; } };
  let rows: Array<[string, string, string, number]> = [];
  const loadCountries = runInNewContext(`${filterDisable}${loadCountrySource}; loadCountries;`, {
    state,
    countryLoadRequest: 0,
    authEpoch: 0,
    api: async () => ({ countries: rows }),
    $: (selector: string) => selector === '#countryFilter' ? select : search,
    document,
    esc: (value: string) => value,
  }) as () => Promise<void>;

  select.focus();
  await loadCountries();
  assert.equal(select.disabled, true);
  assert.equal(document.activeElement, search);

  rows = [['CA', 'CA', 'Canada', 1]];
  await loadCountries();
  const external = { focus() { document.activeElement = this; } };
  external.focus();
  rows = [];
  await loadCountries();
  assert.equal(select.disabled, true);
  assert.equal(document.activeElement, external);
});

test('failed country reads disable only an empty facet and ignore stale failures', async () => {
  const state = { countries: [] as Array<[string, string, string, number]>, filters: { country: '' } };
  const select = { value: '', disabled: false, innerHTML: '' };
  const rejects: Array<(error: Error) => void> = [];
  const context = {
    state,
    countryLoadRequest: 0,
    authEpoch: 0,
    api: () => {
      return new Promise((_resolve, reject) => { rejects.push(reject); });
    },
    $: () => select,
    document: { activeElement: {}, hidden: false },
    esc: (value: string) => value,
  };
  const loadCountries = runInNewContext(`${filterDisable}${loadCountrySource}; loadCountries;`, context) as () => Promise<void>;

  const first = loadCountries();
  rejects[0](new Error('offline'));
  await first;
  assert.equal(select.disabled, true);

  state.filters.country = 'JP';
  const stale = loadCountries();
  context.authEpoch = 1;
  select.disabled = false;
  rejects[1](new Error('stale'));
  await stale;
  assert.equal(select.disabled, false);

  const selected = loadCountries();
  rejects[2](new Error('offline'));
  await selected;
  assert.equal(select.disabled, false);
});

test('disabling an empty focused node facet moves focus to visible search but never steals external focus', () => {
  const document: any = { body: {}, documentElement: {}, hidden: false, activeElement: null,
    createElement: () => ({ value: '', textContent: '' }) };
  const makeControl = () => ({
    value: '',
    children: [] as unknown[],
    _disabled: false,
    get disabled() { return this._disabled; },
    set disabled(value: boolean) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; },
    replaceChildren(...children: unknown[]) { this.children = children; },
    focus() { document.activeElement = this; },
  });
  const controls = new Map<string, any>([['#protocolFilter', makeControl()], ['#sourceFilter', makeControl()],
    ['#nodeSearch', makeControl()], ['#page-nodes', { hidden: false }]]);
  const state = { nodes: [{ type: 'vless', source: 'subscription' }], protocolFilter: '', sourceFilter: '', page: 'nodes' };
  const refresh = runInNewContext(`${filterDisable}${refreshFacets}; refreshNodeFacets;`, {
    state,
    $: (selector: string) => controls.get(selector),
    document,
    SubHubNodeWorkspace: { facets: (nodes: Array<{ type: string; source: string }>) => nodes.length
      ? { protocols: [{ value: 'vless', label: 'vless', count: 1 }], sources: [{ value: 'subscription', label: 'subscription', count: 1 }] }
      : { protocols: [], sources: [] } },
  }) as () => void;
  const protocol = controls.get('#protocolFilter');
  const search = controls.get('#nodeSearch');
  refresh();
  protocol.focus();
  state.nodes = [];
  refresh();
  assert.equal(protocol.disabled, true);
  assert.equal(document.activeElement, search);

  state.nodes = [{ type: 'vless', source: 'subscription' }];
  refresh();
  const external = makeControl();
  external.focus();
  state.nodes = [];
  refresh();
  assert.equal(document.activeElement, external);
});

test('select all and current-list probing use the exact protocol-source-quality intersection', async () => {
  const state = { nodes: inventory(), sortMode: 'default', qualityFilter: 'excellent', protocolFilter: 'ss',
    sourceFilter: 'subscription', selected: new Set<string>() };
  const handlers = new Map<string, (event?: any) => any>();
  const posts: any[] = [];
  let polls = 0;
  runInNewContext([
    quality, sorting, nodeTest,
    section("$('#cbAll').addEventListener", "$('#btnClearSelection').addEventListener"),
    section("$('#btnTestVisible').addEventListener", "\n$('#sortMode')"),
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
