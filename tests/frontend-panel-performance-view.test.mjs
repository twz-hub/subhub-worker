import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-performance-budget.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; listeners = {}; hidden = false; content = '';
  constructor(tag, document) { this.tag = tag; this.document = document; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  contains(target) { return target === this || this.children.some(child => child.contains(target)); }
  focus() { this.document.activeElement = this; }
  remove() {}
}
function fixture() {
  let epoch = 1, authorized = true, language = 'zh-CN', reads = 0, rows = 100, nodes = Array(5000).fill({});
  const entries = { resource: [], navigation: [] }, document = { activeElement: null,
    createElement: tag => new Element(tag, document), querySelectorAll: () => Array(rows).fill({}) };
  const context = { window: {}, document, performance: { getEntriesByType(type) { reads++; return entries[type]; } },
    SubHubI18n: { getLang: () => language }, fetch() { assert.fail('no requests'); },
    localStorage: { getItem() { assert.fail('no storage'); }, setItem() { assert.fail('no storage'); } } };
  runInNewContext(script, context); const api = context.window.SubHubPanelPerformanceBudget;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getNodes: () => nodes });
  const root = api.mount(new Element('main', document));
  return { api, root, entries, document, context, reads: () => reads,
    setEpoch(value) { epoch = value; }, setAllowed(value) { authorized = value; }, setLanguage(value) { language = value; }, setRows(value) { rows = value; } };
}

test('mount and update do not read timing data and missing measurements stay unknown', () => {
  const view = fixture(); view.api.update(); assert.equal(view.reads(), 0);
  assert.equal(view.api.sample(), true); assert.equal(view.reads(), 2);
  assert.match(view.root.textContent, /未知 \/ 未提供/);
  assert.match(view.root.textContent, /100 \/ 5000/);
  assert.match(view.root.textContent, /不是 D1/);
});

test('samples only numeric aggregates with a bounded resource window and no resource identifiers', () => {
  const view = fixture();
  const resource = { transferSize: 20, encodedBodySize: 10 };
  Object.defineProperty(resource, 'name', { get() { assert.fail('resource names must not be read'); } });
  view.entries.resource = Array(501).fill(resource);
  view.entries.navigation = [{ loadEventEnd: 12, duration: 11 }];
  view.api.sample();
  assert.match(view.root.textContent, /10000 B \(500 \/ 500\)/);
  assert.match(view.root.textContent, /5000 B \(500 \/ 500\)/);
  assert.match(view.root.textContent, /已截断/);
  assert.match(view.root.textContent, /11 ms/);
  assert.doesNotMatch(view.root.textContent, /https?:|\/api\//);
});

test('zero, malformed and unfinished timing values are not fabricated as zero cost', () => {
  const view = fixture(); view.setLanguage('en'); view.setRows(101);
  view.entries.resource = [{ transferSize: 0, encodedBodySize: Infinity }, { transferSize: -1, encodedBodySize: NaN }];
  view.entries.navigation = [{ loadEventEnd: 0, duration: 100 }];
  view.api.sample();
  assert.match(view.root.textContent, /Unknown \/ unavailable/);
  assert.match(view.root.textContent, /Over 100 rows/);
  assert.match(view.root.textContent, /not zero cost/);
});

test('session changes clear snapshots and reject detached sample controls', () => {
  const view = fixture(); const button = view.root.children.find(child => child.tag === 'button');
  view.setEpoch(2); button.listeners.click(); assert.equal(view.reads(), 0);
  view.api.update(); view.api.sample(); assert.equal(view.reads(), 2);
  view.setAllowed(false); view.api.update(); assert.equal(view.root.hidden, true); assert.equal(view.root.textContent, '');
  assert.equal(view.api.sample(), false);
});

test('unavailable timing reports retry guidance and sampling preserves keyboard focus', () => {
  const view = fixture(); const button = view.root.children.find(child => child.tag === 'button'); button.focus();
  view.context.performance.getEntriesByType = () => { throw new Error('sensitive URL must not appear'); };
  assert.equal(view.api.sample(), false); assert.match(view.root.textContent, /未提供性能数据/);
  assert.doesNotMatch(view.root.textContent, /sensitive URL/);
  assert.equal(view.document.activeElement.tag, 'button');
});

test('optional module counts remain anonymous and are read only on explicit sampling', () => {
  const view = fixture(); let reads = 0;
  view.context.SubHubPanelDeferredAssets = { snapshot() { reads++; return { registered: 25, loaded: 3, loading: 1, failed: 2 }; } };
  view.api.update(); assert.equal(reads, 0);
  view.api.sample(); assert.equal(reads, 1);
  assert.match(view.root.textContent, /25 \/ 3 \/ 1 \/ 2/);
  view.api.clear(); assert.equal(view.root.textContent, '');
});

test('malformed or unavailable module counters do not fail timing sampling or expose errors', () => {
  const view = fixture(); view.setLanguage('en');
  for (const counters of [{ registered: 1, loaded: 2, loading: 0, failed: 0 }, { registered: 1, loaded: 0, loading: NaN, failed: 0 }]) {
    view.context.SubHubPanelDeferredAssets = { snapshot: () => counters };
    assert.equal(view.api.sample(), true);
    assert.match(view.root.textContent, /Optional modules: registered \/ loaded \/ loading \/ failed Unknown \/ unavailable/);
  }
  view.context.SubHubPanelDeferredAssets = { snapshot() { throw new Error('private identifier'); } };
  assert.equal(view.api.sample(), true);
  assert.doesNotMatch(view.root.textContent, /private identifier/);
});
