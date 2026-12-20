import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-sub-health.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-sub-health.css', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; handlers = {}; hidden = false; content = ''; checked = false; disabled = false;
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, callback) { this.handlers[type] = callback; }
  focus() { this.focused = true; }
  remove() {}
}
function fixture(subs = [], updateSource, options = {}) {
  const window = {}, context = { window, document: { createElement: tag => new Element(tag) },
    fetch() { assert.fail('no network'); }, localStorage: { getItem() { assert.fail('no storage'); }, setItem() { assert.fail('no storage'); } } };
  runInNewContext(script, context);
  const api = window.SubHubPanelSubHealth;
  const stored = new Map();
  let authorized = true, epoch = 1, user = options.user || 'admin-1';
  const localStorage = {
    getItem(key) { if (options.blocked) throw new Error('blocked'); return stored.get(key) ?? null; },
    setItem(key, value) { if (options.blocked) throw new Error('blocked'); stored.set(key, String(value)); },
  };
  context.localStorage = localStorage;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => user, getSubs: () => subs, updateSource });
  const root = api.mount(new Element('main'));
  return { api, root, context, storage: stored, localStorage, logout() { authorized = false; epoch++; api.update(); },
    setUser(value) { user = value; epoch++; api.update(); }, setSubs(value) { subs = value; api.update(); } };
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

test('expiry reminders use only bounded provider expiry snapshots and trends link locally', () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const expired = Math.floor((now - DAY) / 1000), soon = Math.floor((now + 5 * DAY) / 1000);
  const view = fixture([{ ...complete, traffic: { ...complete.traffic, expire: expired } },
    { ...complete, traffic: { ...complete.traffic, expire: soon } },
    { ...complete, traffic: { ...complete.traffic, expire: Number.MAX_SAFE_INTEGER } }]);
  const data = view.api.aggregate([{ traffic: { expire: expired } }, { traffic: { expire: soon } },
    { traffic: { expire: Number.MAX_SAFE_INTEGER } }], now);
  assert.deepEqual(Array.from(data.sources, item => item.expiryDays), [-1, 5, null]);
  assert.match(view.root.textContent, /到期提醒（14 天内）/);
  assert.match(view.root.textContent, /已过期/);
  assert.match(view.root.textContent, /剩余 5 天/);
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  assert.equal(descendants(view.root).find(item => item.tag === 'a').href, '#healthTrendsMount');
  assert.doesNotMatch(view.root.textContent, /SECRET/);
});

test('batch name edits persist individually and report partial failures', async () => {
  const sources = [{ ...complete, id: 'one', name: 'Alpha' }, { ...complete, id: 'two', name: 'Beta' }];
  const saved = [];
  const view = fixture(sources, async (id, patch) => { saved.push([id, patch]); if (id === 'two') throw new Error('private failure'); });
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root), checkboxes = nodes.filter(item => item.tag === 'input' && item.type === 'checkbox');
  assert.equal(checkboxes.length, 2);
  checkboxes.forEach(item => { item.checked = true; item.handlers.change(); });
  const prefix = nodes.find(item => item.tag === 'input' && item.type === 'text'); prefix.value = 'Work - ';
  const apply = nodes.find(item => item.tag === 'button');
  assert.equal(apply.disabled, false);
  await apply.handlers.click();
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), [['one', { name: 'Work - Alpha' }], ['two', { name: 'Work - Beta' }]]);
  assert.match(view.root.textContent, /已保存 1 项；1 项失败/);
  assert.equal(view.root.textContent.includes('private failure'), false);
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

test('health trend stores only explicit account-scoped samples and compares real points', () => {
  const view = fixture([complete]);
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  assert.equal(view.storage.has(key), false);
  const firstAt = Date.parse('2026-12-12T00:00:00Z');
  const first = view.api.saveTrendSample([complete], firstAt);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), { ok: true, sample: { at: firstAt, score: 100, rated: 1, total: 1 } });
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const points = () => descendants(view.root).filter(item => item.attributes['data-sample-index'] !== undefined);
  assert.equal(points().length, 1);
  assert.match(view.root.textContent, /只有一个真实采样点/);
  const secondAt = firstAt + DAY;
  const stale = { ...complete, last_sync: new Date(secondAt - 8 * DAY).toISOString(), traffic_updated: new Date(secondAt).toISOString() };
  view.api.saveTrendSample([stale], secondAt);
  view.api.update();
  assert.equal(points().length, 2);
  assert.match(points()[1].attributes['aria-label'], /较前次 -35 分/);
  points()[1].handlers.click();
  assert.match(descendants(view.root).find(item => item.className === 'panel-sub-health-trend-detail').textContent, /较前次 -35 分/);
  assert.deepEqual(Object.keys(JSON.parse(view.storage.get(key))).sort(), ['samples', 'version']);
  assert.doesNotMatch(view.storage.get(key), /admin-1|SECRET|Alpha|https?:/);
  assert.equal(view.api.saveTrendSample([complete], secondAt).reason, 'clock');
  view.setUser('admin-2');
  assert.doesNotMatch(view.root.textContent, /2026-12-12/);
  assert.equal(view.api.saveTrendSample([complete], secondAt + DAY).ok, true);
  assert.ok(view.storage.has('subhub_panel_sub_health_trend_v1:admin-1'));
  assert.ok(view.storage.has('subhub_panel_sub_health_trend_v1:admin-2'));
  view.setUser('admin-1');
  assert.equal(points().length, 2);
  view.logout();
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.textContent, '');
});

test('health trend keeps missing scores unknown and bounds retained samples', () => {
  const view = fixture();
  const firstAt = Date.parse('2026-12-12T00:00:00Z');
  assert.equal(view.api.saveTrendSample([{ created_at: iso(0) }], firstAt).sample.score, null);
  assert.equal(view.api.saveTrendSample([complete], firstAt + 1).sample.score, 100);
  for (let index = 2; index < 15; index++) view.api.saveTrendSample([complete], firstAt + index * 1000);
  const archive = JSON.parse(view.storage.get('subhub_panel_sub_health_trend_v1:admin-1'));
  assert.equal(archive.samples.length, 12);
  assert.equal(archive.samples[0].at, firstAt + 3000);
  assert.equal(archive.samples.some(item => item.score === null), false);
  assert.equal(view.api.normalizeTrendArchive({ version: 1, samples: [{ at: firstAt, score: 0, rated: 0, total: 1 }] }), null);
  assert.equal(view.api.normalizeTrendArchive({ version: 1, samples: Array(13).fill({ at: firstAt, score: 100, rated: 1, total: 1 }) }), null);
  assert.equal(view.api.saveTrendSample([complete], Date.now() + 120000).reason, 'clock');
});

test('damaged or concurrently changed trend archives are never overwritten', () => {
  const view = fixture([complete]);
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  const corrupted = '{"version":1,"samples":[{"at":1,"score":101,"rated":1,"total":1}]}';
  view.localStorage.setItem(key, corrupted);
  view.api.update();
  assert.equal(view.api.saveTrendSample([complete], Date.parse('2026-12-12T00:00:00Z')).reason, 'damaged');
  assert.equal(view.storage.get(key), corrupted);
  const oversized = 'x'.repeat(2049);
  view.localStorage.setItem(key, oversized);
  view.api.update();
  assert.equal(view.api.saveTrendSample([complete], Date.parse('2026-12-12T00:01:00Z')).reason, 'damaged');
  assert.equal(view.storage.get(key), oversized);
  view.storage.delete(key);
  view.api.update();
  view.api.saveTrendSample([complete], Date.parse('2026-12-12T00:00:00Z'));
  const external = JSON.stringify({ version: 1, samples: [{ at: Date.parse('2026-12-11T00:00:00Z'), score: 50, rated: 1, total: 1 }] });
  view.localStorage.setItem(key, external);
  assert.equal(view.api.saveTrendSample([complete], Date.parse('2026-12-13T00:00:00Z')).reason, 'conflict');
  assert.equal(view.storage.get(key), external);
});

test('trend capture is an explicit keyboard reachable action with polite state', () => {
  const view = fixture([complete]);
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const capture = descendants(view.root).find(item => item.className === 'btn btn-ghost panel-sub-health-trend-capture');
  assert.ok(capture);
  assert.equal(capture.disabled, false);
  assert.equal(capture.attributes['aria-describedby'], 'subHealthTrendDetail');
  capture.handlers.click();
  assert.equal(view.storage.has('subhub_panel_sub_health_trend_v1:admin-1'), true);
  assert.equal(capture.focused, true);
  assert.match(descendants(view.root).find(item => item.className === 'panel-sub-health-trend-feedback').textContent, /不代表连续监控/);
  assert.match(view.root.textContent, /UTC ·/);
});

test('trend storage failures fail closed and sample controls stay usable on narrow screens', () => {
  const blocked = fixture([complete], undefined, { blocked: true });
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const button = descendants(blocked.root).find(item => item.className === 'btn btn-ghost panel-sub-health-trend-capture');
  assert.equal(button.disabled, true);
  assert.equal(blocked.api.saveTrendSample([complete], Date.now()).reason, 'unavailable');
  assert.match(blocked.root.textContent, /本机存储当前不可用/);
  assert.match(css, /overflow-x: auto/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /:focus-visible/);
});
