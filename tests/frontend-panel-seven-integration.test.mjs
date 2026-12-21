import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

test('seventh block preserves static copy capture and module dependency order', () => {
  const position = file => html.indexOf(`src="/${file}.js"`);
  assert.ok(position('panel-business-copy') < position('panel-i18n'));
  for (const file of ['command-palette', 'node-compare']) {
    assert.ok(position(file) >= 0 && position(file) < position('app'));
  }
  assert.ok(html.includes('href="/command-palette.css"'));
  assert.equal(position('health-trends-api'), -1);
  assert.ok(html.includes('id="healthTrendsLoad"'));
  assert.ok(app.includes("SubHubPanelDeferredAssets?.register('healthTrends'"));
});

test('node navigation loads styles once, retries them, and still fetches nodes without the deferred loader', async () => {
  assert.doesNotMatch(html, /href="\/(?:node-batch|node-compare|subscription-tools)\.css"/);
  const links = new Map(), requests = [];
  const document = {
    querySelector: selector => links.get(selector),
    createElement: tag => ({ tag, remove() { links.delete(`link[href="${this.href}"]`); } }),
    head: { appendChild(link) {
      assert.equal(link.tag, 'link');
      assert.equal(link.rel, 'stylesheet');
      requests.push(link.href);
      links.set(`link[href="${link.href}"]`, link);
    } },
  };
  const state = { me: { authenticated: true }, filters: { q: '', status: '', country: '' }, qualityCoverageFilter: 'broader', nodeQueryKey: null };
  const picker = { value: 'broader' }, reset = { hidden: false };
  let loads = 0;
  const context = { document, state, isAdmin: () => true, $$: () => [], hasFilters: () => false,
    $: selector => selector === '#qualityCoverageFilter' ? picker : reset,
    window: { scrollTo() {} }, location: {}, history: { pushState() {} }, loadNodes() { loads++; }, updateBatchBar() {}, renderNodes() {}, refreshSummary() {}, loadSubs() {},
    SubHubPanelDeferredAssets: { loadPage: () => Promise.resolve(false) } };
  runInNewContext(app.slice(app.indexOf('const VALID_PAGES'), app.indexOf('function navigateFromLocation(')), context);
  context.goto('dashboard');
  assert.deepEqual(requests, []);
  context.goto('nodes');
  context.goto('nodes');
  assert.deepEqual(requests, ['/node-batch.css', '/node-compare.css']);
  links.get('link[href="/node-compare.css"]').onerror();
  context.goto('nodes');
  assert.deepEqual(requests, ['/node-batch.css', '/node-compare.css', '/node-compare.css']);
  await Promise.resolve();
  assert.equal(loads, 3);
  assert.equal(state.qualityCoverageFilter, '');
  assert.equal(reset.hidden, true);
});

test('node data loading is independent of a pending optional enhancement asset', async () => {
  let resolvePageLoad;
  const pageLoad = new Promise(resolve => { resolvePageLoad = resolve; });
  let loads = 0, summaries = 0, renders = 0;
  const links = new Map();
  const document = {
    querySelector: selector => links.get(selector),
    createElement: () => ({ remove() {} }),
    head: { appendChild(link) { links.set(`link[href="${link.href}"]`, link); } },
  };
  const context = {
    document,
    state: { me: { authenticated: true }, filters: { q: '', status: '', country: '' }, qualityCoverageFilter: 'broader', nodeQueryKey: 'loaded' },
    isAdmin: () => true,
    hasFilters: () => true,
    $$: () => [],
    $: () => ({ value: '', hidden: false }),
    window: { scrollTo() {} },
    location: {},
    history: { pushState() {} },
    loadNodes() { loads++; },
    renderNodes() { renders++; summaries++; },
    updateBatchBar() { summaries++; },
    refreshSummary() {},
    loadSubs() {},
    SubHubPanelDeferredAssets: { loadPage() { return pageLoad; } },
  };
  runInNewContext(app.slice(app.indexOf('const VALID_PAGES'), app.indexOf('function navigateFromLocation(')), context);
  context.goto('nodes');
  assert.equal(loads, 1);
  assert.equal(summaries, 0);
  resolvePageLoad();
  await pageLoad;
  await Promise.resolve();
  assert.equal(loads, 1);
  assert.equal(context.state.qualityCoverageFilter, '');
  assert.equal(summaries, 1);
  assert.equal(renders, 1);
});

test('shared Escape respects composition, held keys and earlier handlers before calling the top dialog', () => {
  let keydown, closed = 0;
  const dialogFocusStack = [{ mask: {}, close() { assert.fail('underlying dialog must not receive Escape'); } },
    { mask: {}, close() { closed++; } }];
  const document = { addEventListener(name, handler) { assert.equal(name, 'keydown'); keydown = handler; } };
  const start = app.indexOf('/* Escape only closes the top dialog');
  runInNewContext(app.slice(start, app.indexOf('setInterval(() =>', start)), { document, dialogFocusStack });
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }]) {
    keydown({ key: 'Escape', ...extra, preventDefault() { assert.fail('this key must be ignored'); } });
  }
  assert.equal(closed, 0);
  const event = { key: 'Escape', preventDefault() { this.defaultPrevented = true; } };
  keydown(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(closed, 1);
});

test('the palette follows node query resets and accepted responses, ignoring stale loads', async () => {
  const snapshots = [], pending = [];
  const state = { page: 'nodes', nodes: [{ id: 'old' }], filters: {}, nodeQueryKey: '', selected: new Set() };
  const context = { state, URLSearchParams, $: () => ({}), api: () => new Promise(resolve => pending.push(resolve)),
    clearSortedNodeCache() {}, refreshNodeFacets() {}, updateBatchBar() {}, renderNodes() {},
    SubHubCommandPalette: { sync() { snapshots.push(state.nodes.map(node => node.id).join(',')); } } };
  runInNewContext(app.slice(app.indexOf('let nodeLoadFailNotified'), app.indexOf('const FAIL_REASON_LABELS')), context);
  const stale = context.loadNodes();
  state.filters.q = 'new';
  const current = context.loadNodes();
  assert.deepEqual(snapshots, ['']);
  pending[1]({ nodes: [{ id: 'new' }], total: 1 });
  await current;
  pending[0]({ nodes: [{ id: 'old' }], total: 1 });
  await stale;
  assert.deepEqual(snapshots, ['', 'new']);
});

test('language changes refresh empty node counts while preserving loading and retry controls', () => {
  const summary = { ownerDocument: { createElement: () => ({}) }, replaceChildren(...children) { this.children = children; } };
  const count = {}, list = { innerHTML: 'loading' };
  const elements = { '#nodeWorkspaceSummary': summary, '#nodeResultCount': count, '#nodeList': list };
  let onChange, language = 'en';
  const context = {
    state: { me: { authenticated: true }, page: 'nodes', nodes: [], nodeQueryKey: null },
    isAdmin: () => true, $: selector => elements[selector],
    SubHubI18n: { bind(options) { onChange = options.onChange; }, getLang: () => language,
      t: (key, values) => `${language} ${key} ${values.count}` },
    renderNodes() { assert.fail('must not replace the node list'); },
  };
  runInNewContext(readFileSync(new URL('../static/node-workspace.js', import.meta.url), 'utf8'), context);
  runInNewContext(app.slice(app.indexOf('function hasAnyNode()'), app.indexOf('/* 节点列表事件')), context);
  runInNewContext(app.slice(app.indexOf('globalThis.SubHubI18n?.bind({ onChange:'), app.indexOf('globalThis.SubHubI18n?.mount(')), context);
  onChange();
  assert.equal(count.textContent, 'en overview.count 0');
  assert.equal(summary.children[1].textContent, 'No node data');
  assert.equal(list.innerHTML, 'loading');
  language = 'zh-CN';
  list.innerHTML = '<button id="retryNodes">重新加载</button>';
  onChange();
  assert.equal(count.textContent, 'zh-CN overview.count 0');
  assert.equal(summary.children[1].textContent, '暂无节点数据');
  assert.match(list.innerHTML, /retryNodes/);
});

test('new modules are cleared on authentication loss and read-only trends are never auto-refreshed', () => {
  const cleanup = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
  for (const name of ['SubHubHealthTrends', 'SubHubCommandPalette', 'SubHubNodeCompare']) assert.ok(cleanup.includes(`${name}?.clear()`));
  assert.ok(app.includes('SubHubHealthTrends?.sync()'));
  assert.ok(!app.includes('SubHubHealthTrends?.refresh('));
  assert.ok(app.includes('SubHubCommandPalette?.isOpen()'));
  assert.ok(app.includes('SubHubNodeCompare?.update()'));
  assert.ok(app.includes('SubHubNodeQuality.presentQuality(rawQuality, qualityLanguage)'));
});
