import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/node-window.js', import.meta.url), 'utf8');
function fixture() {
  const document = { activeElement: null, createElement: () => new Element() };
  class Element {
    children = []; dataset = {}; attributes = {}; events = {}; disabled = false; textContent = '';
    ownerDocument = document; classList = { add() {} };
    replaceChildren() { this.children = []; }
    appendChild(child) { this.children.push(child); return child; }
    contains(child) { return this.children.includes(child); }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(name, callback) { this.events[name] = callback; }
    focus() { document.activeElement = this; }
  }
  const window = {};
  runInNewContext(script, { window, document, fetch() { assert.fail('node windows must remain local'); } });
  return { api: window.SubHubNodeWindow, container: new Element(), document };
}

test('five thousand nodes use bounded continuous-scroll windows covering the inventory', () => {
  const { api } = fixture();
  const seen = new Set();
  const heights = Array(5001).fill(0).map((_, index) => index * 160);
  for (let scroll = 0; scroll < 5000 * 160; scroll += 500) {
    const range = api.range(5000, scroll, 800, 160, 8, heights);
    assert.ok(range.end - range.start <= 22);
    for (let index = range.start; index < range.end; index++) seen.add(index);
  }
  assert.equal(seen.size, 5000);
  assert.equal(api.range(5000, 0, 800, 160, 8).top, 0);
  assert.equal(api.range(5000, 0, 800, 160, 8).bottom > 0, true);
});

test('range clamps invalid measurements while preserving spacer accounting', () => {
  const { api } = fixture();
  const range = api.range(200, 1e9, NaN, 0, 1000);
  assert.equal(range.end, 200);
  assert.equal(range.bottom, 0);
  assert.ok(range.end - range.start <= 200);
  assert.equal(api.range(-1).total, 0);
});

test('variable measured row heights determine visible range and spacer totals', () => {
  const { api } = fixture();
  const heights = [20, 100, 30, 70, 40];
  const range = api.range(heights.length, 20, 100, 50, 0, index => heights[index]);
  assert.equal(range.start, 1);
  assert.equal(range.end, 2);
  assert.equal(range.top, 20);
  assert.equal(range.bottom, 140);
  assert.equal(range.top + heights.slice(range.start, range.end).reduce((sum, height) => sum + height, 0) + range.bottom, 260);
});

test('empty, invalid and extreme page arguments clamp to valid ranges and maximum size', () => {
  const { api } = fixture();
  assert.equal(api.plan(0).page, 0); assert.equal(api.plan(0).next, null);
  assert.equal(api.plan(201, 999).offset, 200); assert.equal(api.plan(201, 999).end, 201);
  assert.equal(api.plan(5000, 123, 100).offset, 100);
  assert.equal(api.plan(5000, 0, 9999).size, 200);
  for (const invalid of [-1, NaN, Infinity, '100']) {
    assert.equal(api.plan(invalid).total, 0);
    assert.equal(api.plan(5000, invalid).offset, 0);
    assert.equal(api.plan(5000, 0, invalid).size, 100);
  }
});

test('controls invoke only current local page callbacks and explain selection scope', () => {
  const view = fixture(), offsets = [];
  view.api.renderControls(view.container, { total: 5000, offset: 0, onPage: offset => offsets.push(offset) });
  const [previous, next, message] = view.container.children;
  assert.equal(previous.disabled, true); assert.equal(next.disabled, false);
  assert.match(message.textContent, /1–100 \/ 5000/); assert.match(message.textContent, /跨页选择保留/);
  assert.equal(message.attributes['aria-live'], 'polite');
  next.events.click(); assert.deepEqual(offsets, [100]);
  view.api.clear(view.container); next.events.click(); assert.deepEqual(offsets, [100]);
});

test('redraw retains keyboard focus on a reachable page control at the final boundary', () => {
  const view = fixture();
  view.api.renderControls(view.container, { total: 201, offset: 100 });
  view.document.activeElement = view.container.children[1];
  view.api.renderControls(view.container, { total: 201, offset: 200 });
  assert.equal(view.document.activeElement, view.container.children[0]);
  assert.equal(view.container.children[1].disabled, true);
});
