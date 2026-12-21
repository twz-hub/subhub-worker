import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(startMarker, endMarker) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return app.slice(start, end);
}

const renderSource = app.includes('function captureNodeListFocus(')
  ? section('function captureNodeListFocus(', 'function hasAnyNode()')
  : section('function renderNodes() {', 'function hasAnyNode()');

function fixture() {
  const document = { activeElement: null };
  const state = {
    nodes: [{ id: 'node-a' }],
    selected: new Set(),
    filters: { q: '', status: '', country: '' },
    renderLimit: 200,
    runtime: { checking: false },
  };
  const selectors = {
    '.node-name': 'name',
    '[data-check]': 'check',
    '[data-country]': 'country',
    '[data-test]': 'test',
    '[data-rename]': 'rename',
    '[data-toggle]': 'toggle',
    '[data-del]': 'delete',
  };
  let rows = [];
  const focusCalls = [];
  const search = {
    focus(options) {
      focusCalls.push({ id: 'nodeSearch', action: 'search', options });
      document.activeElement = this;
    },
  };
  function makeControl(row, id, action) {
    const dataKey = { check: 'check', country: 'country', test: 'test', rename: 'rename',
      toggle: 'toggle', delete: 'del' }[action];
    return {
      parentElement: row,
      dataset: dataKey ? { [dataKey]: id } : {},
      disabled: action === 'test' && !!state.runtime?.checking,
      matches(selector) { return selectors[selector] === action; },
      hasAttribute(name) { return name.startsWith('data-') && dataKey === name.slice(5); },
      closest(selector) {
        if (selector === '.node-row') return row;
        return this.matches(selector) ? this : null;
      },
      focus(options) {
        focusCalls.push({ id, action, options });
        if (!this.disabled) document.activeElement = this;
      },
    };
  }
  function makeRow(node) {
    const row = { dataset: { id: node.id }, controls: new Map(), querySelector(selector) {
      return this.controls.get(selectors[selector]) || null;
    } };
    for (const action of Object.values(selectors)) {
      row.controls.set(action, makeControl(row, node.id, action));
    }
    return row;
  }
  const list = {
    html: '',
    contains(target) { return rows.some(row => row === target || [...row.controls.values()].includes(target)); },
    querySelectorAll(selector) { return selector === '.node-row' ? rows : []; },
    set innerHTML(value) {
      const hadListFocus = this.contains(document.activeElement);
      this.html = value;
      rows = state.nodes.map(makeRow);
      if (hadListFocus) document.activeElement = null;
    },
    get innerHTML() { return this.html; },
  };
  const render = runInNewContext(`let nodeVirtualScrollOnly = false; let nodeVirtualStart = -1; let nodeVirtualRowSize = 160; ${renderSource};renderNodes`, {
    state, document,
    $: selector => selector === '#nodeList' ? list : selector === '#nodeSearch' ? search : null,
    hasFilters: () => false,
    hasLocalNodeFilters: () => false,
    sortedNodes: () => state.nodes,
    renderNodeRows: nodes => nodes.map(node => node.id).join(','),
    bindRenderMoreButton() {},
    updateBatchBar() {},
    isAdmin: () => true,
    iconHTML: () => '',
    loadSample() {},
  });
  return { state, document, list, search, rows: () => rows, render, focusCalls };
}

test('node list redraw restores the same row control without scrolling', () => {
  const view = fixture();
  view.render();
  const previous = view.rows()[0].controls.get('rename');
  previous.focus();
  view.focusCalls.length = 0;

  view.render();

  const current = view.rows()[0].controls.get('rename');
  assert.notEqual(current, previous);
  assert.equal(view.document.activeElement, current);
  assert.deepEqual(JSON.parse(JSON.stringify(view.focusCalls)),
    [{ id: 'node-a', action: 'rename', options: { preventScroll: true } }]);
});

test('a focused test action moves to its row name when polling disables the action', () => {
  const view = fixture();
  view.render();
  view.rows()[0].controls.get('test').focus();
  view.focusCalls.length = 0;
  view.state.runtime = { checking: true };

  view.render();

  assert.equal(view.rows()[0].controls.get('test').disabled, true);
  assert.equal(view.document.activeElement, view.rows()[0].controls.get('name'));
});

test('node list redraw does not steal focus from outside the list', () => {
  const view = fixture();
  view.render();
  const outside = { focus() { view.document.activeElement = this; } };
  outside.focus();
  view.focusCalls.length = 0;

  view.render();

  assert.equal(view.document.activeElement, outside);
  assert.deepEqual(view.focusCalls, []);
});

test('node list redraw does not focus a replacement row when the original node disappeared', () => {
  const view = fixture();
  view.render();
  view.rows()[0].controls.get('rename').focus();
  view.focusCalls.length = 0;
  view.state.nodes = [{ id: 'node-b' }];

  view.render();

  assert.equal(view.document.activeElement, view.search);
  assert.equal(view.rows()[0].dataset.id, 'node-b');
  assert.deepEqual(JSON.parse(JSON.stringify(view.focusCalls)),
    [{ id: 'nodeSearch', action: 'search', options: { preventScroll: true } }]);
});

test('node list redraw moves focus to search when the final focused node disappears', () => {
  const view = fixture();
  view.render();
  view.rows()[0].controls.get('rename').focus();
  view.focusCalls.length = 0;
  view.state.nodes = [];

  view.render();

  assert.equal(view.rows().length, 0);
  assert.equal(view.document.activeElement, view.search);
  assert.deepEqual(JSON.parse(JSON.stringify(view.focusCalls)),
    [{ id: 'nodeSearch', action: 'search', options: { preventScroll: true } }]);
});
