import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-sub-health.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; handlers = {}; dataset = {}; hidden = false; content = ''; checked = false; parentNode = null; isConnected = true; visible = true; blocked = false;
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.replaceChildren(); this.content = String(value); }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  set disabled(value) { this.disabledValue = Boolean(value); if (this.disabledValue && this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  get disabled() { return this.disabledValue || false; }
  appendChild(child) { child.parentNode = this; child.isConnected = this.isConnected; child.ownerDocument ||= this.ownerDocument; this.children.push(child); return child; }
  replaceChildren(...children) {
    if (this.contains(this.ownerDocument?.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    this.children.forEach(child => { child.parentNode = null; child.isConnected = false; }); this.children = []; this.content = ''; children.forEach(child => this.appendChild(child));
  }
  contains(value) { return value === this || this.children.some(child => child.contains(value)); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  closest() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.inert || node.attributes['aria-hidden'] === 'true') return node; return null; }
  getClientRects() { return this.visible && !this.closest() ? [{}] : []; }
  addEventListener(type, callback) { this.handlers[type] = callback; }
  querySelectorAll(selector) {
    const matches = item => selector.startsWith('.') ? item.className === selector.slice(1)
      : selector.startsWith('[') ? item.attributes[selector.match(/^\[([^=]+)=/)[1]] === selector.match(/="([^"]+)"\]/)[1]
        : item.tag === selector;
    return this.children.flatMap(child => [child, ...child.querySelectorAll(selector)]).filter(matches);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.focused = true; if (this.ownerDocument && !this.disabled) this.ownerDocument.activeElement = this; }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; this.isConnected = false; }
}
function fixture(subs = [], updateSource) {
  const window = {}, document = { activeElement: null, createElement: tag => { const element = new Element(tag); element.ownerDocument = document; return element; } };
  document.body = document.createElement('body'); document.documentElement = document.createElement('html');
  const context = { window, document,
    fetch() { assert.fail('no network'); }, localStorage: { getItem() { assert.fail('no storage'); }, setItem() { assert.fail('no storage'); } } };
  runInNewContext(timeSource, context); runInNewContext(script, context);
  const api = window.SubHubPanelSubHealth;
  let authorized = true;
  api.bind({ authorized: () => authorized, epoch: () => 1, getSubs: () => subs, updateSource });
  const parent = document.createElement('main'); document.body.appendChild(parent);
  const root = api.mount(parent);
  return { api, root, context, document, parent, logout() { authorized = false; api.update(); } };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const DAY = 86400000, clock = Date.parse('2026-12-12T00:00:00Z');
const iso = offset => new Date(clock - offset).toISOString();
const complete = { last_sync: iso(0), traffic_updated: iso(0), node_count: 0, traffic: { total: 100, upload: 0, download: 0 } };
const descendants = root => [root, ...root.children.flatMap(descendants)];

test('missing and malformed evidence stays unrated without creation-time fallback', () => {
  const api = fixture().api;
  assert.equal(api.aggregate(null, clock).total, 0);
  const data = api.aggregate([null, [], {}, { created_at: iso(0), node_count: 2 }, { last_sync: 'broken' }], clock);
  assert.equal(data.total, 3);
  assert.equal(data.unrated, 3);
  assert.equal(data.average, null);
  assert.equal(data.sources[0].score, null);
});

test('impossible calendar dates cannot become sync or traffic evidence', () => {
  const now = Date.parse('2026-03-03T12:00:00Z');
  const data = fixture().api.aggregate([{
    ...complete,
    last_sync: '2026-02-30T12:00:00Z',
    traffic_updated: '2026-02-30T12:00:00Z',
  }], now);
  assert.equal(data.sources[0].score, null);
  assert.equal(data.sources[0].newerAttempt, false);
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

test('newer-attempt notices retain the same anonymous source number as their scorecard', () => {
  const view = fixture([{ ...complete, last_attempt: iso(0) },
    { ...complete, last_sync: iso(DAY), last_attempt: iso(0) }]);
  const anomalies = descendants(view.root).find(item => item.className === 'panel-sub-health-anomalies');
  assert.match(anomalies.textContent, /来源 2：有较新尝试/);
  assert.doesNotMatch(anomalies.textContent, /来源 1：/);
});

test('recently expired supplier snapshots are expired rather than a negative-zero day', () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const view = fixture([{ ...complete, traffic: { ...complete.traffic, expire: now / 1000 - 60 } }]);
  const data = view.api.aggregate([{ traffic: { expire: now / 1000 - 60 } }], now);
  assert.equal(data.sources[0].expiryDays, -1);
  assert.match(view.root.textContent, /已过期/);
  assert.doesNotMatch(view.root.textContent, /今天到期/);
  assert.equal(descendants(view.root).some(item => item.className === 'panel-sub-health-calendar'), false);
});

test('expiry days follow Beijing calendar dates rather than remaining hours', () => {
  const now = Date.parse('2026-12-12T15:00:00Z');
  const view = fixture([0, 3599, 3600].map(seconds => ({ traffic: { expire: now / 1000 + seconds } })));
  view.context.Date = class extends Date { static now() { return now; } };
  const data = view.api.update();
  assert.deepEqual(Array.from(data.sources, source => source.expiryDays), [-1, 0, 1]);
  const today = view.root.querySelector('.panel-sub-health-calendar').querySelectorAll('button')[0];
  assert.equal(today.disabled, false);
  today.handlers.click();
  const cards = view.root.querySelector('.panel-sub-health-cards').children;
  assert.deepEqual(cards.map(card => card.hidden), [true, false, true]);
  assert.match(cards[1].textContent, /今天到期/);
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
  const calendar = descendants(view.root).find(item => item.className === 'panel-sub-health-calendar');
  const days = descendants(calendar).filter(item => item.tag === 'button');
  assert.equal(days[0].disabled, true);
  assert.equal(days[5].disabled, false);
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

test('expiry calendar and score filters share a single selection and accurate visible count', () => {
  const now = Date.now();
  const fresh = { ...complete, last_sync: new Date(now).toISOString(), traffic_updated: new Date(now).toISOString() };
  const view = fixture([5, 10, null].map(days => ({ ...fresh,
    traffic: { ...fresh.traffic, ...(days === null ? {} : { expire: Math.floor((now + days * DAY) / 1000) }) } })));
  const calendar = view.root.querySelector('.panel-sub-health-calendar');
  const days = calendar.querySelectorAll('button');
  const controls = view.root.querySelector('.panel-sub-health-drilldown-controls').children;
  const status = view.root.querySelector('.panel-sub-health-drilldown-status');
  const cards = view.root.querySelector('.panel-sub-health-cards').children;
  days[5].handlers.click();
  assert.deepEqual(cards.map(card => card.hidden), [false, true, true]);
  assert.equal(days[5].attributes['aria-pressed'], 'true');
  assert.equal(controls[0].attributes['aria-pressed'], 'false');
  assert.match(status.textContent, /当前显示 1 \/ 3 个来源/);
  controls[0].handlers.click();
  assert.ok(cards.every(card => !card.hidden));
  assert.equal(days[5].attributes['aria-pressed'], 'false');
  assert.equal(controls[0].attributes['aria-pressed'], 'true');
  assert.match(status.textContent, /当前显示 3 \/ 3 个来源/);
  days[10].handlers.click();
  controls[2].handlers.click();
  assert.ok(cards.every(card => card.hidden));
  assert.equal(days[10].attributes['aria-pressed'], 'false');
  assert.equal(controls[2].attributes['aria-pressed'], 'true');
  assert.match(status.textContent, /当前显示 0 \/ 3 个来源/);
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

test('zero sources show only the empty-state message', () => {
  const view = fixture();
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  assert.match(view.root.textContent, /添加订阅并同步后/);
  assert.equal(nodes.some(item => item.tag === 'button' || item.tag === 'input'), false);
  assert.equal(nodes.some(item => ['panel-sub-health-batch', 'panel-sub-health-calendar', 'panel-sub-health-trend'].includes(item.className)), false);
});

test('deleted sources cannot keep bulk apply enabled after an empty-state transition', () => {
  const sources = [{ ...complete, id: 'removed', name: 'Removed' }];
  const view = fixture(sources, async () => {});
  const checkbox = descendants(view.root).find(item => item.tag === 'input' && item.type === 'checkbox');
  checkbox.checked = true; checkbox.handlers.change();
  sources.splice(0); view.api.update();
  sources.push({ ...complete, id: 'new', name: 'New' }); view.api.update();
  const controls = descendants(view.root);
  assert.equal(controls.find(item => item.tag === 'input' && item.type === 'checkbox').checked, false);
  assert.equal(controls.find(item => item.tag === 'button' && item.textContent.includes('应用批量')).disabled, true);
});

test('current evidence does not render a fabricated seven-day trend or empty expiry calendar', () => {
  const view = fixture([{ ...complete, id: 'one', name: 'Alpha' }], async () => {});
  const descendants = root => [root, ...root.children.flatMap(descendants)];
  const nodes = descendants(view.root);
  assert.equal(nodes.some(item => item.className === 'panel-sub-health-trend'), false);
  assert.equal(nodes.some(item => item.className === 'panel-sub-health-calendar'), false);
  assert.doesNotMatch(view.root.textContent, /Seven-day evidence trend|近 7 天来源健康证据变化/);
});

test('a stale batch save cannot release or redraw a later account operation', async () => {
  const oldRequest = deferred(), newRequest = deferred();
  const old = fixture([{ ...complete, id: 'old', name: 'Old' }], () => oldRequest.promise);
  const oldNodes = descendants(old.root);
  const oldCheckbox = oldNodes.find(item => item.tag === 'input' && item.type === 'checkbox');
  oldCheckbox.checked = true; oldCheckbox.handlers.change();
  oldNodes.find(item => item.tag === 'input' && item.type === 'text').value = 'Old - ';
  const oldApply = oldNodes.find(item => item.tag === 'button' && item.textContent.includes('应用批量'));
  oldApply.focus();
  const staleSave = oldApply.handlers.click();

  const newSources = [{ ...complete, id: 'new', name: 'New' }];
  old.api.bind({ authorized: () => true, epoch: () => 2, getSubs: () => newSources, updateSource: () => newRequest.promise });
  const newParent = old.document.createElement('main'); old.document.body.appendChild(newParent);
  const newRoot = old.api.mount(newParent);
  const newNodes = descendants(newRoot);
  const newCheckbox = newNodes.find(item => item.tag === 'input' && item.type === 'checkbox');
  newCheckbox.checked = true; newCheckbox.handlers.change();
  newNodes.find(item => item.tag === 'input' && item.type === 'text').value = 'New - ';
  const newApply = newNodes.find(item => item.tag === 'button' && item.textContent.includes('应用批量'));
  newApply.focus();
  const currentSave = newApply.handlers.click();

  oldRequest.resolve();
  await staleSave;
  assert.equal(newApply.disabled, true);
  assert.equal(newRoot.textContent.includes('正在逐项保存'), true);
  assert.equal(old.document.activeElement, old.document.body);
  assert.equal(newRoot.querySelector('.panel-sub-health-batch-status').focused, undefined);

  newRequest.resolve();
  await currentSave;
  assert.match(newRoot.textContent, /已逐项保存 1 个来源/);
  assert.equal(old.document.activeElement, newRoot.querySelector('.panel-sub-health-batch-status'));
});

test('a source refresh restores focus to the batch status after rebuilding the panel', () => {
  const sources = [{ ...complete, id: 'one', name: 'Alpha' }];
  const view = fixture(sources, async () => {});
  const status = view.root.querySelector('.panel-sub-health-batch-status');
  status.focus();
  view.api.update();
  const replacement = view.root.querySelector('.panel-sub-health-batch-status');
  assert.notEqual(replacement, status);
  assert.equal(replacement.focused, true);
});

function pendingBatch() {
  const request = deferred();
  const view = fixture([{ ...complete, id: 'one', name: 'Alpha' }], () => request.promise);
  const controls = descendants(view.root);
  const checkbox = controls.find(item => item.tag === 'input' && item.type === 'checkbox');
  checkbox.checked = true; checkbox.handlers.change();
  controls.find(item => item.tag === 'input' && item.type === 'text').value = 'Work - ';
  const apply = controls.find(item => item.tag === 'button' && item.textContent.includes('应用批量'));
  return { ...view, request, apply };
}

test('batch completion restores only the focused initiating action after disabled blur', async () => {
  for (const result of ['resolve', 'reject']) {
    const view = pendingBatch();
    view.apply.focus();
    const saving = view.apply.handlers.click();
    assert.equal(view.document.activeElement, view.document.body);
    view.request[result](); await saving;
    assert.equal(view.document.activeElement, view.root.querySelector('.panel-sub-health-batch-status'));
  }
});

test('successful and failed batch completion do not steal externally moved or unrelated focus', async () => {
  for (const result of ['resolve', 'reject']) for (const initiatedWithFocus of [true, false]) {
    const view = pendingBatch();
    const external = view.document.createElement('input'); view.document.body.appendChild(external);
    if (initiatedWithFocus) view.apply.focus(); else external.focus();
    const saving = view.apply.handlers.click();
    if (initiatedWithFocus) external.focus();
    view.request[result](); await saving;
    assert.equal(view.document.activeElement === external, true, result + ' / ' + initiatedWithFocus);
    assert.equal(view.root.querySelector('.panel-sub-health-batch-status').focused, undefined);
  }
});

test('detached external focus remains external and is not replaced by completion feedback', async () => {
  const view = pendingBatch();
  view.apply.focus();
  const external = view.document.createElement('input'); view.document.body.appendChild(external);
  const saving = view.apply.handlers.click();
  external.isConnected = false;
  view.document.activeElement = external;
  view.request.resolve(); await saving;
  assert.equal(view.document.activeElement, external);
  assert.equal(view.root.querySelector('.panel-sub-health-batch-status').focused, undefined);
});

test('batch completion never focuses a hidden, blocked or background panel', async () => {
  for (const mode of ['hidden', 'inert', 'aria-hidden', 'no-rect', 'document-hidden', 'document-visibility']) {
    const view = pendingBatch();
    view.apply.focus();
    const saving = view.apply.handlers.click();
    if (mode === 'hidden') view.parent.hidden = true;
    if (mode === 'inert') view.parent.inert = true;
    if (mode === 'aria-hidden') view.parent.setAttribute('aria-hidden', 'true');
    if (mode === 'no-rect') view.root.visible = false;
    if (mode === 'document-hidden') view.document.hidden = true;
    if (mode === 'document-visibility') view.document.visibilityState = 'hidden';
    view.request.resolve(); await saving;
    assert.equal(view.document.activeElement === view.document.body, true, mode);
    assert.equal(view.root.querySelector('.panel-sub-health-batch-status').focused, undefined);
  }
});
