import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-dashboard-v2.js', import.meta.url), 'utf8');
const qualitySource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.dataset = {}; this.hidden = false; this.textContent = ''; this.attributes = {}; }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); return item; }
  replaceChildren(...items) { this.children = items; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener() {}
  remove() {}
}
function fixture() {
  const context = { globalThis: null, SubHubI18n: { getLang: () => 'zh-CN' },
    document: { createElement: tag => new Element(tag), createElementNS: () => new Element('svg') } };
  context.globalThis = context;
  runInNewContext(qualitySource, context);
  runInNewContext(source, context);
  return context.SubHubPanelDashboardV2;
}
const now = Date.parse('2026-12-12T12:00:00Z');

test('empty dashboard is bounded and explicitly unknown', () => {
  const api = fixture();
  const data = api.analyze(null, null, now);
  assert.equal(data.total, 0); assert.equal(data.sources, 0); assert.equal(data.availability, null); assert.equal(data.averageScore, null); assert.equal(data.remaining, null);
});

test('dashboard aggregates availability, quality, origins and complete quota evidence', () => {
  const api = fixture();
  const data = api.analyze([
    { status: 'alive', source: 'manual', latency_ms: 20, last_check: '2026-12-12T11:00:00Z', history: [{ t: '2026-12-12T10:00:00Z', ok: 1 }] },
    { status: 'dead', source: 'text', latency_ms: 9000, last_check: '2026-12-12T11:00:00Z' },
    { status: 'unknown', source: 'private', last_check: 'broken' },
  ], [{ last_sync: '2026-12-11T00:00:00Z', traffic: { total: 1000, upload: 100, download: 200 } }, { last_sync: '2026-10-01T00:00:00Z', traffic: { total: 100, upload: 10 } }], now);
  assert.equal(data.total, 3); assert.equal(data.alive, 1); assert.equal(data.dead, 1); assert.equal(data.unknown, 1); assert.equal(data.availability, 50);
  assert.equal(data.distribution.excellent, 1); assert.equal(data.distribution.poor, 1); assert.equal(data.distribution.unknown, 1); assert.equal(data.averageScore, 45);
  assert.equal(data.origins[0].count, 1); assert.equal(data.sourceFresh, 1); assert.equal(data.sourceStale, 1); assert.equal(data.quotaKnown, 1); assert.equal(data.remaining, 700);
});

test('stale status follows scoring freshness when history exists without last_check and rejects far-future checks', () => {
  const api = fixture();
  const data = api.analyze([
    { status: 'alive', latency_ms: 20, history: [{ t: '2026-12-12T11:00:00Z', ok: 1 }] },
    { status: 'alive', latency_ms: 20, last_check: '2026-12-12T12:30:00Z', history: [{ t: '2026-12-12T11:00:00Z', ok: 1 }] },
  ], [], now);
  assert.equal(data.stale, 1);
  assert.equal(data.distribution.unknown, 0);
});

test('mount and refresh remain local, bounded and accessible', () => {
  const api = fixture(); let reads = 0;
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => { reads++; return []; }, getSubs: () => [] });
  const parent = new Element(); const root = api.mount(parent); assert.equal(root.hidden, false); assert.equal(reads, 0);
  const data = api.refresh(); assert.equal(data.total, 0); assert.equal(reads, 1); assert.equal(root.children[3].getAttribute('aria-live'), 'polite');
  api.bind({ authorized: () => false, epoch: () => 2, getNodes: () => [], getSubs: () => [] }); api.update(); assert.equal(root.hidden, true);
});
