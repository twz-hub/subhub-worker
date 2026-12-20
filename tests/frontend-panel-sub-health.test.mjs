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
  click() { this.clicked = true; }
  remove() {}
}
function fixture(subs = [], updateSource, options = {}) {
  const createdElements = [], downloads = [], document = { body: new Element('body'), createElement(tag) {
    const element = new Element(tag); createdElements.push(element); return element;
  } };
  const window = {}, context = { window, document,
    fetch() { assert.fail('no network'); }, localStorage: { getItem() { assert.fail('no storage'); }, setItem() { assert.fail('no storage'); } } };
  context.Blob = class { constructor(parts, blobOptions) { this.parts = parts; this.type = blobOptions.type; } };
  context.URL = { createObjectURL(blob) { downloads.push({ blob, revoked: false }); return 'blob:sample-export-' + downloads.length; },
    revokeObjectURL(value) { const index = Number(String(value).replace('blob:sample-export-', '')) - 1; if (downloads[index]) downloads[index].revoked = true; } };
  context.setTimeout = callback => callback();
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
  return { api, root, context, storage: stored, localStorage, createdElements, downloads, logout() { authorized = false; epoch++; api.update(); },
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
  assert.equal(descendants(view.root).filter(element => element.tag === 'summary').length, 2);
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
  assert.deepEqual(JSON.parse(JSON.stringify(first)), { ok: true, sample: { at: firstAt, score: 100, rated: 1, total: 1 }, removed: 0 });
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
  assert.deepEqual(Object.keys(JSON.parse(view.storage.get(key))).sort(), ['retentionLimit', 'samples', 'version']);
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

test('retention limits validate legacy archives and reject unsupported or over-limit policies', () => {
  const api = fixture().api;
  assert.deepEqual(JSON.parse(JSON.stringify(api.normalizeTrendArchive({ version: 1, samples: [] }))),
    { version: 1, retentionLimit: 12, samples: [] });
  for (const retentionLimit of [3, 6, 12]) {
    assert.equal(api.normalizeTrendArchive({ version: 1, retentionLimit, samples: [] }).retentionLimit, retentionLimit);
  }
  assert.equal(api.normalizeTrendArchive({ version: 1, retentionLimit: 4, samples: [] }), null);
  const firstAt = Date.now() - DAY;
  const tooMany = Array.from({ length: 4 }, (_, index) => ({ at: firstAt + index, score: 100, rated: 1, total: 1 }));
  assert.equal(api.normalizeTrendArchive({ version: 1, retentionLimit: 3, samples: tooMany }), null);
});

test('legacy trend archives retain the default limit and migrate only on the next explicit sample', () => {
  const view = fixture([complete]);
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  const firstAt = Date.now() - 2 * DAY;
  const legacy = JSON.stringify({ version: 1, samples: [{ at: firstAt, score: 100, rated: 1, total: 1 }] });
  view.storage.set(key, legacy);
  view.api.update();
  assert.equal(view.storage.get(key), legacy);
  const retentionSelect = view.createdElements.find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  assert.equal(retentionSelect.value, '12');
  assert.equal(view.api.saveTrendSample([complete], firstAt + DAY).ok, true);
  const migrated = JSON.parse(view.storage.get(key));
  assert.equal(migrated.retentionLimit, 12);
  assert.equal(migrated.samples.length, 2);
});

test('retention preview requires confirmation, prunes locally and caps future samples without changing export schema', () => {
  const view = fixture([{ ...complete, id: 'SECRET_ID', name: 'SECRET_NAME' }]);
  const firstAt = Date.now() - 10 * DAY;
  for (let index = 0; index < 6; index++) view.api.saveTrendSample([{ ...complete, id: 'SECRET_ID', name: 'SECRET_NAME' }], firstAt + index * DAY);
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  const retentionSelect = nodes.find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  const preview = nodes.find(item => item.className === 'btn btn-ghost' && item.textContent === '预览清理');
  const apply = nodes.find(item => item.className === 'btn btn-ghost' && item.textContent === '确认应用策略');
  const retentionStatus = nodes.find(item => item.className === 'panel-sub-health-retention-status');
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  const original = view.storage.get(key);
  assert.equal(retentionSelect.value, '12');
  assert.equal(preview.attributes['aria-describedby'], retentionStatus.id);
  assert.equal(apply.attributes['aria-describedby'], retentionStatus.id);
  assert.ok(retentionStatus.id);
  assert.equal(retentionStatus.attributes['aria-live'], 'polite');
  assert.match(retentionStatus.textContent, /2048 字符/);
  retentionSelect.value = '3'; retentionSelect.handlers.change();
  assert.equal(apply.disabled, true);
  preview.handlers.click();
  assert.match(retentionStatus.textContent, /保留最近 3 点，删除 3 点/);
  assert.match(retentionStatus.textContent, /再次确认后才会写入/);
  assert.equal(apply.disabled, false);
  assert.equal(view.storage.get(key), original);
  apply.handlers.click();
  const archive = JSON.parse(view.storage.get(key));
  assert.equal(archive.retentionLimit, 3);
  assert.equal(archive.samples.length, 3);
  assert.equal(archive.samples[0].at, firstAt + 3 * DAY);
  assert.equal(retentionSelect.value, '3');
  assert.equal(retentionSelect.focused, true);
  assert.match(retentionStatus.textContent, /3 \/ 3 个点/);
  const exported = JSON.parse(view.api.prepareTrendExport('json').content);
  assert.deepEqual(Object.keys(exported).sort(), ['kind', 'samples', 'version']);
  assert.doesNotMatch(view.storage.get(key), /SECRET|admin-1/);
  view.api.saveTrendSample([{ ...complete, id: 'SECRET_ID', name: 'SECRET_NAME' }], firstAt + 6 * DAY);
  const afterNextSample = JSON.parse(view.storage.get(key));
  assert.equal(afterNextSample.samples.length, 3);
  assert.equal(afterNextSample.samples[0].at, firstAt + 4 * DAY);
});

test('retention policy is account scoped and keeps each account archive independent', () => {
  const view = fixture([complete]);
  const firstAt = Date.now() - DAY;
  for (let index = 0; index < 5; index++) view.api.saveTrendSample([complete], firstAt + index * 1000);
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  const retentionSelect = nodes.find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  const preview = nodes.find(item => item.textContent === '预览清理');
  const apply = nodes.find(item => item.textContent === '确认应用策略');
  retentionSelect.value = '3'; retentionSelect.handlers.change(); preview.handlers.click(); apply.handlers.click();
  assert.equal(JSON.parse(view.storage.get('subhub_panel_sub_health_trend_v1:admin-1')).samples.length, 3);
  view.setUser('admin-2');
  let currentSelect = descendants(view.root).find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  assert.equal(currentSelect.value, '12');
  assert.equal(view.storage.has('subhub_panel_sub_health_trend_v1:admin-2'), false);
  view.setUser('admin-1');
  currentSelect = descendants(view.root).find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  assert.equal(currentSelect.value, '3');
  assert.equal(JSON.parse(view.storage.get('subhub_panel_sub_health_trend_v1:admin-1')).samples.length, 3);
});

test('retention preview is invalidated by account epoch changes and never writes into the next account', () => {
  const view = fixture([complete]);
  const firstAt = Date.now() - DAY;
  for (let index = 0; index < 5; index++) view.api.saveTrendSample([complete], firstAt + index * 1000);
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  const retentionSelect = nodes.find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  const preview = nodes.find(item => item.textContent === '预览清理');
  const apply = nodes.find(item => item.textContent === '确认应用策略');
  const original = view.storage.get('subhub_panel_sub_health_trend_v1:admin-1');
  retentionSelect.value = '3'; retentionSelect.handlers.change(); preview.handlers.click();
  view.setUser('admin-2');
  apply.handlers.click();
  assert.equal(view.storage.get('subhub_panel_sub_health_trend_v1:admin-1'), original);
  assert.equal(view.storage.has('subhub_panel_sub_health_trend_v1:admin-2'), false);
});

test('retention policy leaves oversized or damaged archives untouched and read-only', () => {
  const view = fixture([complete]);
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  const oversized = 'x'.repeat(2049);
  view.storage.set(key, oversized);
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  const retentionSelect = nodes.find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  const preview = nodes.find(item => item.textContent === '预览清理');
  const apply = nodes.find(item => item.textContent === '确认应用策略');
  assert.equal(retentionSelect.disabled, true);
  assert.equal(preview.disabled, true);
  assert.equal(apply.disabled, true);
  assert.match(view.root.textContent, /存档无法验证/);
  assert.equal(view.storage.get(key), oversized);
});

test('retention confirmation aborts when another tab changes the archive after preview', () => {
  const view = fixture([complete]);
  const firstAt = Date.now() - DAY;
  for (let index = 0; index < 5; index++) view.api.saveTrendSample([complete], firstAt + index * 1000);
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  const retentionSelect = nodes.find(item => item.attributes['aria-label'] === '选择每账号最多保留的采样点');
  const preview = nodes.find(item => item.className === 'btn btn-ghost' && item.textContent === '预览清理');
  const apply = nodes.find(item => item.className === 'btn btn-ghost' && item.textContent === '确认应用策略');
  const retentionStatus = nodes.find(item => item.className === 'panel-sub-health-retention-status');
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  const external = JSON.stringify({ version: 1, samples: [{ at: firstAt + 20 * 1000, score: 50, rated: 1, total: 1 }] });
  retentionSelect.value = '3'; retentionSelect.handlers.change(); preview.handlers.click();
  view.localStorage.setItem(key, external);
  apply.handlers.click();
  assert.equal(view.storage.get(key), external);
  assert.match(retentionStatus.textContent, /其他标签页更新了存档/);
  assert.equal(apply.disabled, true);
  assert.equal(retentionSelect.focused, true);
  assert.equal(JSON.parse(view.storage.get(key)).samples.length, 1);
});

test('sample comparison uses an ordered pair and preserves unknown scores and zero denominators', () => {
  const api = fixture().api;
  const firstAt = Date.parse('2026-12-12T00:00:00Z');
  const samples = [
    { at: firstAt, score: 25, rated: 1, total: 2 },
    { at: firstAt + DAY, score: 0, rated: 1, total: 1 },
    { at: firstAt + 2 * DAY, score: null, rated: 0, total: 0 },
  ];
  const comparison = api.compareTrendSamples(samples, 0, 1);
  assert.equal(comparison.ok, true);
  assert.equal(comparison.scoreDelta, -25);
  assert.equal(comparison.baselineCoverage, 50);
  assert.equal(comparison.laterCoverage, 100);
  assert.equal(comparison.coverageDelta, 50);
  assert.equal(comparison.ratedDelta, 0);
  assert.equal(comparison.totalDelta, -1);
  assert.equal(api.compareTrendSamples(samples, 0, 2).scoreDelta, null);
  assert.equal(api.compareTrendSamples(samples, 1, 2).baselineCoverage, 100);
  assert.equal(api.compareTrendSamples(samples, 1, 2).laterCoverage, null);
  assert.equal(api.compareTrendSamples(samples, 1, 2).coverageDelta, null);
  assert.equal(api.compareTrendSamples(samples, 1, 1).reason, 'selection');
  assert.equal(api.compareTrendSamples(samples, 2, 0).reason, 'selection');
  assert.equal(api.compareTrendSamples([samples[0], { ...samples[1], score: null, rated: 1 }], 0, 1).reason, 'sample');
});

test('trend panel compares selected points with native controls and polite results', () => {
  const view = fixture([complete]);
  const firstAt = Date.parse('2026-12-12T00:00:00Z');
  const stale = { ...complete, last_sync: new Date(firstAt + DAY - 8 * DAY).toISOString(), traffic_updated: new Date(firstAt + DAY).toISOString() };
  view.api.saveTrendSample([complete], firstAt);
  view.api.saveTrendSample([stale], firstAt + DAY);
  view.api.saveTrendSample([complete], firstAt + 2 * DAY);
  view.api.update();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  const baseline = nodes.find(item => item.attributes['aria-label'] === '选择较早的基线采样');
  const later = nodes.find(item => item.attributes['aria-label'] === '选择较晚的后续采样');
  const result = nodes.find(item => item.className === 'panel-sub-health-trend-comparison');
  assert.equal(baseline.tag, 'select');
  assert.equal(later.tag, 'select');
  assert.equal(baseline.children.length, 3);
  assert.equal(later.children.length, 3);
  assert.equal(baseline.children[0].value, '0');
  assert.equal(later.value, '2');
  assert.equal(result.attributes['aria-live'], 'polite');
  later.value = '1';
  later.handlers.change();
  assert.match(result.textContent, /平均评分变化 -35 分/);
  assert.match(result.textContent, /覆盖率 100.0% → 100.0%（0 个百分点）/);
  baseline.value = '1'; later.value = '1'; baseline.handlers.change();
  assert.match(result.textContent, /请选择较早的基线和较晚的采样/);
});

test('retention controls keep disclosure and action targets usable on narrow screens', () => {
  assert.match(css, /panel-sub-health-retention > summary \{[^}]*min-height: 44px/s);
  assert.match(css, /panel-sub-health-retention-controls \{[^}]*flex-wrap: wrap/s);
  assert.match(css, /panel-sub-health-retention-field select \{[^}]*min-height: 44px/s);
  assert.match(css, /panel-sub-health-retention-controls button \{[^}]*min-height: 44px/s);
  assert.match(css, /panel-sub-health-retention-status \{[^}]*overflow-wrap: anywhere/s);
});

test('trend export has a fixed anonymous schema and triggers explicit local downloads', () => {
  const view = fixture([complete]);
  const firstAt = Date.parse('2026-12-12T00:00:00Z');
  view.api.saveTrendSample([{ ...complete, id: 'SECRET_ID', name: 'SECRET_NAME' }], firstAt);
  view.api.saveTrendSample([{ ...complete, id: 'OTHER_ID', name: 'OTHER_NAME' }], firstAt + DAY);
  view.api.saveTrendSample([{ created_at: iso(0), id: 'UNRATED_ID' }], firstAt + 2 * DAY);
  view.api.update();
  const json = view.api.prepareTrendExport('json');
  const parsed = JSON.parse(json.content);
  assert.equal(json.ok, true);
  assert.deepEqual(Object.keys(parsed).sort(), ['kind', 'samples', 'version']);
  assert.deepEqual(Object.keys(parsed.samples[0]).sort(), ['rated', 'score', 'timestamp_utc', 'total']);
  assert.equal(parsed.samples[0].timestamp_utc, '2026-12-12T00:00:00.000Z');
  assert.equal(parsed.samples[2].score, null);
  assert.doesNotMatch(json.content, /admin-1|SECRET|OTHER|account|source_id|name|url/i);
  const csv = view.api.prepareTrendExport('csv');
  assert.match(csv.content, /^timestamp_utc,score,rated,total\r\n/);
  assert.match(csv.content, /,unrated,0,1/);
  assert.doesNotMatch(csv.content, /admin-1|SECRET|OTHER|https?:/);
  assert.equal(view.api.prepareTrendExport('xml').reason, 'format');
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const buttons = descendants(view.root).filter(item => item.className === 'btn btn-ghost');
  const csvButton = buttons.find(item => item.textContent === '下载 CSV');
  const jsonButton = buttons.find(item => item.textContent === '下载 JSON');
  assert.ok(csvButton && jsonButton);
  csvButton.handlers.click(); jsonButton.handlers.click();
  assert.deepEqual(view.downloads.map(item => item.blob.type), ['text/csv;charset=utf-8', 'application/json;charset=utf-8']);
  assert.equal(view.downloads.every(item => item.revoked), true);
  const anchors = view.createdElements.filter(item => item.tag === 'a' && item.download);
  assert.deepEqual(anchors.map(item => item.download), ['subscription-health-samples.csv', 'subscription-health-samples.json']);
  assert.equal(anchors.every(item => item.clicked), true);
  assert.match(descendants(view.root).find(item => item.className === 'panel-sub-health-trend-feedback').textContent, /未包含账号或来源明细/);
});

test('trend export refuses damaged and cross-tab stale archives before download', () => {
  const view = fixture([complete]);
  const key = 'subhub_panel_sub_health_trend_v1:admin-1';
  const firstAt = Date.parse('2026-12-12T00:00:00Z');
  assert.equal(view.api.prepareTrendExport('json').reason, 'empty');
  const damaged = '{"version":1,"samples":[{"at":1,"score":101,"rated":1,"total":1}]}';
  view.localStorage.setItem(key, damaged);
  view.api.update();
  assert.equal(view.api.prepareTrendExport('csv').reason, 'damaged');
  assert.equal(view.storage.get(key), damaged);
  view.storage.delete(key); view.api.update();
  view.api.saveTrendSample([complete], firstAt); view.api.update();
  const replacement = JSON.stringify({ version: 1, samples: [{ at: firstAt + DAY, score: 60, rated: 1, total: 1 }] });
  view.localStorage.setItem(key, replacement);
  assert.equal(view.api.prepareTrendExport('json').reason, 'conflict');
  assert.equal(view.api.prepareTrendExport('json').ok, true);
  assert.equal(view.downloads.length, 0);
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
