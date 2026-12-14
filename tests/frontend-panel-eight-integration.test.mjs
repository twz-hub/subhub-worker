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
  assert.ok(html.includes('/node-window.js'));
});

test('five thousand rows use bounded local windows and retain cross-page selections', () => {
  const nodes = Array.from({ length: 5000 }, (_, index) => ({ id: String(index) }));
  const selected = new Set(['0', '4999']);
  const state = { nodeOffset: 0, renderLimit: 200, selected };
  let focused = 0, focusedAction = null, previousButton, nextButton;
  const list = { innerHTML: '' }, controls = { querySelector: selector => selector.includes('node-window="next"') ? nextButton : previousButton,
    querySelectorAll: () => [previousButton, nextButton] };
  const windowModule = readFileSync(new URL('../static/node-window.js', import.meta.url), 'utf8');
  const context = { window: {}, state, document: { activeElement: null },
    $: selector => selector === '#nodeList' ? list : controls,
    sortedNodes: () => nodes, captureNodeListFocus: () => null, restoreNodeListFocus() {}, updateBatchBar() {},
    renderNodeRows: values => values.map(value => `[${value.id}]`).join(''),
  };
  runInNewContext(windowModule, context);
  let navigate;
  context.SubHubNodeWindow = { plan: context.window.SubHubNodeWindow.plan,
    clear() { context.document.activeElement = null; },
    renderControls(_parent, options) {
      navigate = options.onPage;
      previousButton = { dataset: { nodeWindow: 'previous' }, disabled: options.offset === 0,
        focus() { focused++; focusedAction = 'previous'; } };
      nextButton = { dataset: { nodeWindow: 'next' }, disabled: options.offset + 100 >= options.total,
        focus() { focused++; focusedAction = 'next'; } };
    } };
  const render = app.slice(app.indexOf('function renderNodes()'), app.indexOf('function hasAnyNode()'));
  runInNewContext(render + ';renderNodes()', context);
  assert.equal((list.innerHTML.match(/\[\d+\]/g) || []).length, 100);
  assert.ok(list.innerHTML.includes('[0]') && !list.innerHTML.includes('[100]'));
  context.document.activeElement = { dataset: { nodeWindow: 'next' }, closest: () => controls };
  navigate(100);
  assert.equal((list.innerHTML.match(/\[\d+\]/g) || []).length, 100);
  assert.ok(list.innerHTML.includes('[100]') && !list.innerHTML.includes('[0]'));
  assert.equal(state.selected, selected);
  assert.deepEqual([...selected], ['0', '4999']);
  assert.equal(focused, 1); assert.equal(focusedAction, 'next');
});

test('changing a local facet returns to the first window without a server request', () => {
  const state = { nodeOffset: 4900, renderLimit: 200, selected: new Set(['4999']), filters: {}, nodeQueryKey: 'loaded' };
  let rendered = 0;
  const context = { state, $: () => ({}), renderNodes() { rendered++; } };
  const facet = app.slice(app.indexOf('function applyLocalNodeFacet('), app.indexOf("$('#protocolFilter').addEventListener"));
  runInNewContext(facet + ';applyLocalNodeFacet("protocolFilter", "vless")', context);
  assert.equal(state.nodeOffset, 0);
  assert.equal(state.protocolFilter, 'vless');
  assert.equal(state.selected.size, 0);
  assert.equal(rendered, 1);
});
