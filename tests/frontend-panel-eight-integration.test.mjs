import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
test('eighth-block modules load only after an accessible explicit action', () => {
  const cleanup = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
  for (const [file, name] of [['panel-observations', 'SubHubPanelObservations'], ['signed-links', 'SubHubSignedLinks'], ['health-alert-rules', 'SubHubHealthAlertRules']]) {
    assert.doesNotMatch(html, new RegExp(`<script[^>]+src="/${file}\\.js"`));
    assert.doesNotMatch(html, new RegExp(`<link[^>]+href="/${file}\\.css"`));
    assert.ok(cleanup.includes(`${name}?.clear()`));
    assert.ok(!app.includes(`${name}?.refresh(`));
  }
  assert.ok(html.indexOf('src="/panel-deferred-assets.js"') < html.indexOf('src="/app.js"'));
  assert.ok(app.includes("SubHubPanelDeferredAssets?.register('observations'"));
  assert.ok(app.includes("SubHubPanelDeferredAssets?.register('signedLinks'"));
  assert.ok(app.includes("SubHubPanelDeferredAssets?.register('healthAlertRules'"));
  for (const id of ['panelObservationsLoad', 'signedLinksLoad', 'healthAlertRulesLoad']) {
    assert.ok(html.includes(`id="${id}"`));
    assert.ok(html.includes(`aria-describedby="${id}Status"`));
  }
  assert.doesNotMatch(html, /<script[^>]+src="\/node-window\.js"/);
  assert.match(readFileSync(new URL('../static/panel-deferred-assets.js', import.meta.url), 'utf8'), /nodeWindow:\s*\{\s*script:\s*'node-window',\s*style:\s*'node-window'\s*\}/);
});

test('five thousand rows use bounded scroll windows and retain selections', () => {
  const nodes = Array.from({ length: 5000 }, (_, index) => ({ id: String(index) }));
  const selected = new Set(['0', '4999']);
  const state = { nodeOffset: 0, renderLimit: 200, selected };
  const windowModule = readFileSync(new URL('../static/node-window.js', import.meta.url), 'utf8');
  const window = { scrollY: 0, innerHeight: 800 };
  const list = { innerHTML: '', getBoundingClientRect: () => ({ top: -window.scrollY }), querySelector: () => null }, controls = { replaceChildren() {} };
  let heightOrder = null, heightPrefix = null;
  const context = { window, nodeVirtualStart: -1, nodeVirtualRowSize: 160, nodeVirtualScrollOnly: false,
    nodeVirtualRowHeights: new Map(), nodeVirtualHeightOrder: null, nodeVirtualHeightPrefix: null,
    buildNodeVirtualHeightPrefix(values) {
      if (heightOrder !== values) {
        heightOrder = values;
        heightPrefix = Array.from({ length: values.length + 1 }, (_, index) => index * 160);
      }
      return heightPrefix;
    }, state, document: { activeElement: null },
    $: selector => selector === '#nodeList' ? list : controls,
    sortedNodes: () => nodes, captureNodeListFocus: () => null, restoreNodeListFocus() {}, updateBatchBar() {},
    $$: () => [],
    renderNodeRows: values => values.map(value => `[${value.id}]`).join(''),
  };
  runInNewContext(windowModule, context);
  context.SubHubNodeWindow = context.window.SubHubNodeWindow;
  const render = app.slice(app.indexOf('function renderNodes()'), app.indexOf('function hasAnyNode()'));
  runInNewContext(render + ';renderNodes()', context);
  assert.equal((list.innerHTML.match(/\[\d+\]/g) || []).length, 13);
  assert.ok(list.innerHTML.includes('[0]') && !list.innerHTML.includes('[100]'));
  window.scrollY = 8000;
  runInNewContext('nodeVirtualScrollOnly = true;' + render + ';renderNodes()', context);
  assert.equal((list.innerHTML.match(/\[\d+\]/g) || []).length, 13);
  assert.ok(list.innerHTML.includes('[42]') && !list.innerHTML.includes('[0]'));
  assert.equal(state.selected, selected);
  assert.deepEqual([...selected], ['0', '4999']);
  const focusedRow = {};
  list.contains = row => row === focusedRow;
  context.document.activeElement = { closest: () => focusedRow };
  const focusedMarkup = list.innerHTML;
  window.scrollY = 16000;
  runInNewContext('nodeVirtualScrollOnly = true;' + render + ';renderNodes()', context);
  assert.equal(list.innerHTML, focusedMarkup, 'scroll-only updates must keep the focused row mounted');
  context.document.activeElement = null;
  runInNewContext('nodeVirtualScrollOnly = true;' + render + ';renderNodes()', context);
  assert.ok(list.innerHTML.includes('[92]'), 'after focus leaves, the scrolled window catches up');
  assert.match(app, /\$\('#nodeList'\)\??\.addEventListener\??\.\('focusout'/);
});

test('changing a local facet returns to the first window without a server request', () => {
  const state = { nodeOffset: 4900, renderLimit: 200, selected: new Set(['4999']), filters: {}, nodeQueryKey: 'loaded' };
  let rendered = 0;
  const context = { state, $: () => ({}), renderNodes() { rendered++; },
    hasFilters: () => true,
    hasNodeFilters: () => !!(state.qualityFilter || state.qualityReasonFilter || state.qualityCoverageFilter || state.protocolFilter || state.sourceFilter || state.filters.q || state.filters.status || state.filters.country),
    SubHubNodeWorkspace: { validFacet: (field, value) => field === 'protocolFilter' && value === 'vless' } };
  const facet = app.slice(app.indexOf('function applyLocalNodeFacet('), app.indexOf("$('#protocolFilter').addEventListener"));
  runInNewContext(facet + ';applyLocalNodeFacet("protocolFilter", "vless")', context);
  assert.equal(state.nodeOffset, 0);
  assert.equal(state.protocolFilter, 'vless');
  assert.equal(state.selected.size, 0);
  assert.equal(rendered, 1);
});
