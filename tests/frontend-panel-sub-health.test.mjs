import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-sub-health.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; hidden = false; content = '';
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  remove() {}
}
function fixture(subs = []) {
  const window = {}, context = { window, document: { createElement: tag => new Element(tag) },
    fetch() { assert.fail('no network'); }, localStorage: { getItem() { assert.fail('no storage'); }, setItem() { assert.fail('no storage'); } } };
  runInNewContext(script, context);
  const api = window.SubHubPanelSubHealth;
  let authorized = true;
  api.bind({ authorized: () => authorized, epoch: () => 1, getSubs: () => subs });
  const root = api.mount(new Element('main'));
  return { api, root, context, logout() { authorized = false; api.update(); } };
}
const DAY = 86400000, clock = Date.parse('2026-12-12T00:00:00Z');
const iso = offset => new Date(clock - offset).toISOString();
const complete = { last_sync: iso(0), traffic_updated: iso(0), node_count: 0, traffic: { total: 100, upload: 0, download: 0 } };

test('missing and malformed evidence stays unrated without creation-time fallback', () => {
  const api = fixture().api;
  assert.equal(api.aggregate(null, clock).total, 0);
  const data = api.aggregate([null, [], {}, { created_at: iso(0), node_count: 2 }, { last_sync: 'broken' }], clock);
  assert.equal(data.total, 3);
  assert.equal(data.unrated, 3);
  assert.equal(data.average, null);
  assert.equal(data.sources[0].score, null);
});

test('rubric separates fresh evidence, stale windows and missing dimensions', () => {
  const api = fixture().api;
  const data = api.aggregate([complete, { ...complete, last_sync: iso(2 * DAY), traffic_updated: iso(2 * DAY) },
    { ...complete, last_sync: iso(2 * DAY + 1), traffic_updated: iso(2 * DAY + 1) },
    { ...complete, last_sync: iso(7 * DAY + 1) }, { last_sync: iso(0) }], clock);
  assert.deepEqual(Array.from(data.sources, source => source.score), [100, 100, 75, 65, 60]);
  assert.equal(data.sources[0].nodeCount, 0);
  assert.equal(data.sources[4].deductions.reduce((sum, reason) => sum + reason.points, 0), 40);
});

test('future, overflow and unsafe fields do not fabricate evidence', () => {
  const data = fixture().api.aggregate([
    { ...complete, last_sync: iso(-1), traffic_updated: iso(-1), node_count: -1 },
    { ...complete, node_count: Infinity, traffic: { total: 100, upload: Number.MAX_SAFE_INTEGER, download: 1 } },
    { ...complete, traffic: { total: 0, upload: 0, download: 0 } },
  ], clock);
  assert.equal(data.sources[0].score, null);
  assert.equal(data.sources[1].score, 60);
  assert.equal(data.sources[1].nodeCount, null);
  assert.equal(data.sources[2].score, 75);
});

test('legacy timestamps use UTC+8, newer attempts are not interpreted as failures', () => {
  const data = fixture().api.aggregate([{ ...complete, last_sync: '2026-12-10 08:00:00', last_attempt: iso(0) }], clock);
  assert.equal(data.sources[0].score, 100);
  assert.equal(data.sources[0].newerAttempt, true);
});

test('projections are anonymous, bounded and omit raw errors and secrets', () => {
  const data = fixture().api.aggregate(Array.from({ length: 1000 }, () => ({ ...complete, id: 'SECRET_ID', name: '<secret>', url: 'https://secret/key', error: 'SECRET_ERROR' })), clock);
  assert.equal(data.total, 100);
  assert.doesNotMatch(JSON.stringify(data), /SECRET|secret|https/);
});

test('render supports English, native disclosures and clears private snapshots on logout', () => {
  const view = fixture([{ ...complete, name: '<secret>' }]);
  assert.match(view.root.textContent, /订阅证据评分卡/);
  assert.doesNotMatch(view.root.textContent, /secret/);
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  assert.equal(descendants(view.root).filter(element => element.tag === 'summary').length, 1);
  view.context.SubHubI18n = { getLang: () => 'en' };
  view.api.update();
  assert.match(view.root.textContent, /Subscription evidence scorecards/);
  assert.equal(view.root.attributes['aria-label'], 'Subscription evidence scores');
  assert.match(view.root.textContent, /not node technical health/);
  view.logout();
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.textContent, '');
});
