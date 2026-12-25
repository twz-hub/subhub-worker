import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { TextEncoder } from 'node:util';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-subscription-traffic.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/panel-subscription-traffic.css', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; hidden = false; content = ''; style = {}; classes = new Set();
  classList = { add: value => this.classes.add(value) };
  constructor(tag, ownerDocument = null) { this.tag = tag; this.ownerDocument = ownerDocument; }
  set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classes].join(' '); }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...values) { this.children.push(...values); }
  appendChild(value) { this.children.push(value); return value; }
  contains(node) { return this === node || this.children.some(child => child.contains?.(node)); }
  replaceChildren(...values) {
    if (this.ownerDocument?.activeElement && this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    this.children = values; this.content = '';
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, value) { this.events[key] = value; }
  focus() { this.focused = true; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  remove() {}
}

test('coarse-pointer subscription history actions keep 44px touch targets', () => {
  assert.match(stylesheet, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.panel-subscription-traffic-history-actions button\s*\{\s*min-height:\s*44px;/);
});

function fixture(subs = [], options = {}) {
  const storage = options.storage || new Map();
  const localStorage = {
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };
  const window = {}, document = { activeElement: null }, context = {
    window,
    document,
    localStorage,
    crypto: options.crypto || webcrypto,
    TextEncoder,
    confirm: () => options.confirmed !== false,
    fetch() { assert.fail('traffic panel must not fetch'); },
  };
  document.body = new Element('body', document);
  document.createElement = tag => new Element(tag, document);
  runInNewContext(timeSource, context); runInNewContext(script, context);
  let authorized = true, epoch = 1, accountId = options.accountId || 'admin-account';
  const api = window.SubHubPanelSubscriptionTraffic;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => accountId, getSubs: () => subs,
    confirm: message => { assert.match(message, /清除|Clear/); return options.confirmed !== false; } });
  const parent = new Element('main', document), root = api.mount(parent);
  return { api, root, parent, storage, setSubs(value) { subs = value; },
    setAccount(value) { accountId = value; epoch++; api.update(); },
    logout() { authorized = false; epoch++; api.clear(); }, changeAccount() { epoch++; api.update(); }, context, document };
}
function gatedCrypto() {
  const gates = [];
  let immediate = true;
  return {
    crypto: { subtle: { digest(...args) {
      if (immediate) return webcrypto.subtle.digest(...args);
      return new Promise(resolve => gates.push({ release: () => resolve(webcrypto.subtle.digest(...args)) }));
    } } },
    gates,
    pause() { immediate = false; },
    resume() { immediate = true; },
  };
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
const waitFor = async predicate => {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.fail('timed out waiting for local-history UI');
};
const DAY = 86400000;
const clock = Date.parse('2026-12-12T00:00:00Z');
const current = new Date(clock - DAY).toISOString();

test('aggregates only complete safe quota snapshots and excludes identity fields', () => {
  const api = fixture().api;
  const data = api.aggregate([
    { name: 'PRIVATE_NAME', url: 'https://secret.invalid/key', id: 'PRIVATE_ID', traffic: { total: 1000, upload: 200, download: 300, expire: Math.floor((clock + DAY) / 1000) }, traffic_updated: current },
    { traffic: { total: 100, upload: 150, download: 10 }, traffic_updated: current },
    { traffic: { total: 50, upload: 1 }, traffic_updated: current },
    { traffic: { total: Number.MAX_SAFE_INTEGER + 1, upload: 0, download: 0 }, traffic_updated: current },
  ], clock);
  assert.equal(data.totalSources, 4);
  assert.equal(data.known, 2);
  assert.equal(data.unknown, 2);
  assert.equal(data.quotaTotal, 1100);
  assert.equal(data.usedTotal, 660);
  assert.equal(data.remainingTotal, 500);
  assert.equal(data.sources[0].percent, 50);
  assert.equal(data.sources[1].overQuota, true);
  assert.equal(data.sources[1].percent, 100);
  assert.equal(data.sources[0].expiryState, 'active');
  assert.equal(data.sources[2].updateState, 'fresh');
  const projection = JSON.stringify(data);
  assert.doesNotMatch(projection, /PRIVATE_NAME|PRIVATE_ID|secret\.invalid/);
});

test('freshness and expiry distinguish absent, stale, future, and expired evidence', () => {
  const data = fixture().api.aggregate([
    { traffic: { total: 10, upload: 1, download: 1 }, traffic_updated: new Date(clock - 48 * 60 * 60 * 1000 - 1).toISOString(), last_sync: current },
    { traffic: { total: 10, upload: 1, download: 1, expire: Math.floor((clock - 1) / 1000) }, traffic_updated: new Date(clock + 1).toISOString() },
    { traffic: { total: 10, upload: 1, download: 1 }, last_sync: current },
  ], clock);
  assert.equal(data.sources[0].updateState, 'stale');
  assert.equal(data.sources[0].expiryState, 'unknown');
  assert.equal(data.sources[1].updateState, 'future');
  assert.equal(data.sources[1].expiryState, 'expired');
  assert.equal(data.sources[2].updateState, 'unknown');
  assert.equal(data.freshness.unknown, 2);
});

test('impossible calendar dates do not make traffic timestamps look fresh', () => {
  const now = Date.parse('2026-03-03T12:00:00Z');
  const data = fixture().api.aggregate([{
    traffic: { total: 100, upload: 10, download: 20 },
    traffic_updated: '2026-02-30T12:00:00Z',
  }], now);
  assert.equal(data.sources[0].updateState, 'unknown');
  assert.equal(data.freshness.unknown, 1);
  assert.equal(data.freshness.fresh, 0);
  assert.equal(data.freshness.stale, 0);
});

test('empty, malformed, and overlarge data degrade safely with explicit unknown state', () => {
  const empty = fixture();
  assert.equal(empty.api.aggregate(null, clock).sources.length, 0);
  assert.match(empty.root.textContent, /暂无已加载订阅来源/);
  const unknown = fixture([null, 'bad', { traffic: { total: 12, upload: -1, download: Infinity } }]);
  assert.equal(unknown.api.aggregate([null, 'bad', { traffic: { total: 12, upload: -1, download: Infinity } }], clock).totalSources, 1);
  assert.equal(unknown.api.aggregate([{ traffic: { total: 12, upload: -1, download: Infinity } }], clock).known, 0);
  assert.match(unknown.root.textContent, /配额字段均缺失或无效/);
  assert.match(unknown.root.textContent, /更新时间未知/);
  assert.equal(unknown.api.aggregate(Array.from({ length: 150 }, () => ({ traffic: { total: 100, upload: 0, download: 0 } })), clock).totalSources, 100);
});

test('rendering is anonymized, text-equivalent, and clears on logout', () => {
  const view = fixture([{ name: 'PRIVATE_NAME', traffic: { total: 100, upload: 25, download: 25 }, traffic_updated: current }]);
  assert.match(view.root.textContent, /来源 1/);
  assert.match(view.root.textContent, /50 B \/ 100 B · 50%/);
  assert.match(view.root.textContent, /不是历史用量趋势/);
  assert.doesNotMatch(view.root.textContent, /PRIVATE_NAME/);
  const chart = descendants(view.root).find(node => node.attributes.role === 'list');
  assert.equal(chart.attributes['aria-label'], '订阅流量配额快照');
  assert.equal(descendants(view.root).filter(node => node.classes.has('panel-subscription-traffic-fill')).length, 1);
  view.logout();
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.children[1].children.length, 0);
});

test('explicit observations persist hashed local-only identities within account and remain bounded', async () => {
  const source = { id: 'PRIVATE_SOURCE_ID', name: 'PRIVATE_SOURCE_NAME', url: 'https://secret.invalid/token',
    traffic: { total: 1000, upload: 200, download: 300 }, traffic_updated: current };
  const storage = new Map();
  const first = fixture([source], { accountId: 'PRIVATE_ACCOUNT', storage });
  const saved = await first.api.capture(clock);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.saved, true);
  assert.equal(saved.sourceCount, 1);
  assert.equal(first.storage.size, 2);
  const [storageKey, storedValue] = [...first.storage.entries()].find(([key]) => key.startsWith('subhub:subscription-traffic-history:v1:'));
  assert.match(storageKey, /^subhub:subscription-traffic-history:v1:[a-f0-9]{64}$/);
  assert.doesNotMatch(storageKey + storedValue, /PRIVATE_ACCOUNT|PRIVATE_SOURCE_ID|PRIVATE_SOURCE_NAME|secret\.invalid/);
  const history = JSON.parse(storedValue);
  assert.equal(history.version, 1);
  assert.equal(history.snapshots.length, 1);
  assert.equal(history.snapshots[0].sources.length, 1);
  assert.match(history.snapshots[0].sources[0].key, /^[a-f0-9]{64}$/);
  assert.equal((await first.api.capture(clock + 1)).state, 'duplicate');

  const second = fixture([source], { accountId: 'OTHER_ACCOUNT', storage });
  assert.equal((await second.api.capture(clock)).state, 'saved');
  assert.equal(second.storage.size, 3);
  const firstKey = await first.api.storageKey('PRIVATE_ACCOUNT');
  const secondKey = await second.api.storageKey('OTHER_ACCOUNT');
  assert.notEqual(firstKey, secondKey);
  assert.equal(first.storage.get(firstKey), storedValue);
  assert.equal((await second.api.clearHistory()).cleared, true);
  assert.equal(first.storage.get(firstKey), storedValue);
});

test('comparison rejects plan changes, resets, repeated provider times, and timestamp regressions', () => {
  const api = fixture().api;
  const previous = { total: 1000, used: 500, providerAt: clock - DAY };
  assert.equal(api.compareObservations(previous, { total: 1000, used: 650, providerAt: clock }).state, 'increased');
  assert.equal(api.compareObservations(previous, { total: 1000, used: 650, providerAt: clock }).delta, 150);
  assert.equal(api.compareObservations(previous, { total: 2000, used: 650, providerAt: clock }).state, 'quota-changed');
  assert.equal(api.compareObservations(previous, { total: 1000, used: 300, providerAt: clock }).state, 'counter-reset');
  assert.equal(api.compareObservations(previous, { total: 1000, used: 650, providerAt: previous.providerAt }).state, 'same-provider-snapshot');
  assert.equal(api.compareObservations(previous, { total: 1000, used: 650, providerAt: previous.providerAt - 1 }).state, 'time-regressed');
  assert.equal(api.compareObservations(previous, { total: 1000, used: 500, providerAt: clock }).state, 'unchanged');
});

test('captures only complete identified observations with valid provider times', async () => {
  const view = fixture([
    { id: 'valid-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current },
    { id: 'missing-time', traffic: { total: 100, upload: 1, download: 2 } },
    { name: 'no-stable-id', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current },
    { id: 'future-time', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: new Date(clock + 10 * DAY).toISOString() },
    { id: 'bad-counters', traffic: { total: 100, upload: 1, download: Number.MAX_SAFE_INTEGER }, traffic_updated: current },
  ]);
  const saved = await view.api.capture(clock);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.sourceCount, 1);
  const key = await view.api.storageKey();
  const history = JSON.parse(view.storage.get(key));
  assert.equal(history.snapshots[0].sources.length, 1);

  const invalid = fixture([{ traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current }]);
  const result = await invalid.api.capture(clock);
  assert.equal(result.state, 'no-valid-samples');
  assert.equal(invalid.storage.size, 0);
});

test('invalid history is preserved until explicit account-scoped clearing', async () => {
  const storage = new Map();
  const view = fixture([], { accountId: 'PRIVATE_ACCOUNT', storage });
  const key = await view.api.storageKey();
  storage.set(key, '{broken json');
  assert.equal((await view.api.capture(clock)).state, 'corrupt');
  assert.equal(storage.get(key), '{broken json');
  storage.set(key, 'x'.repeat(192 * 1024 + 1));
  assert.equal((await view.api.capture(clock)).state, 'corrupt');
  assert.equal(storage.get(key).length, 192 * 1024 + 1);
  storage.set(key, '{broken json');
  const cleared = await view.api.clearHistory();
  assert.equal(cleared.cleared, true);
  assert.equal(storage.has(key), false);
});

test('clearing cancels a capture waiting on its account fingerprint', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const seed = fixture([source], { accountId: 'race-account', storage });
  assert.equal((await seed.api.capture(clock)).saved, true);
  const delayed = gatedCrypto();
  const view = fixture([source], { accountId: 'race-account', storage, crypto: delayed.crypto });
  await waitFor(() => descendants(view.root).some(node => node.tag === 'button' && node.textContent.includes('记录当前快照') && !node.disabled));
  delayed.pause();
  const capturing = view.api.capture(clock + DAY);
  await waitFor(() => delayed.gates.length === 1);
  const clearing = view.api.clearHistory();
  await waitFor(() => delayed.gates.length === 2);
  delayed.gates[0].release();
  assert.equal((await capturing).state, 'operation-cancelled');
  delayed.resume();
  delayed.gates[1].release();
  assert.equal((await clearing).cleared, true);
  assert.equal([...storage.keys()].some(key => key.startsWith('subhub:subscription-traffic-history:v1:')), false);
});

test('clearing while source fingerprints are pending prevents stale UI writes and permits a fresh capture', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const seed = fixture([source], { accountId: 'race-account', storage });
  assert.equal((await seed.api.capture(clock)).saved, true);
  const delayed = gatedCrypto();
  const view = fixture([source], { accountId: 'race-account', storage, crypto: delayed.crypto });
  const findCapture = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('记录当前快照'));
  const findClear = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('清除本账号历史'));
  await waitFor(() => findCapture() && !findCapture().disabled && !findClear().hidden);
  delayed.pause();
  const captureClick = findCapture().events.click();
  await waitFor(() => delayed.gates.length === 1);
  delayed.gates[0].release();
  await waitFor(() => delayed.gates.length === 2);
  const clearClick = findClear().events.click();
  await waitFor(() => delayed.gates.length === 3);
  delayed.gates[1].release();
  await captureClick;
  assert.match(view.root.textContent, /正在读取本账号的本机历史/);
  assert.equal(findCapture().disabled, true);
  assert.equal(findClear().disabled, true);
  delayed.resume();
  delayed.gates[2].release();
  await clearClick;
  await waitFor(() => findClear().hidden && !findCapture().disabled);
  assert.equal([...storage.keys()].some(key => key.startsWith('subhub:subscription-traffic-history:v1:')), false);

  const replacement = { ...source, traffic: { total: 200, upload: 10, download: 20 } };
  view.setSubs([replacement]);
  assert.equal((await view.api.capture(clock + DAY)).saved, true);
  const key = await view.api.storageKey('race-account');
  const history = JSON.parse(storage.get(key));
  assert.equal(history.snapshots.length, 1);
  assert.equal(history.snapshots[0].sources[0].used, 30);
});

test('a failed clear releases a capture button disabled by the superseded capture', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const seed = fixture([source], { accountId: 'race-account', storage });
  assert.equal((await seed.api.capture(clock)).saved, true);
  const delayed = gatedCrypto();
  const view = fixture([source], { accountId: 'race-account', storage, crypto: delayed.crypto });
  const findCapture = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('记录当前快照'));
  const findClear = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('清除本账号历史'));
  await waitFor(() => findCapture() && !findCapture().disabled && !findClear().hidden);
  delayed.pause();
  const captureClick = findCapture().events.click();
  await waitFor(() => delayed.gates.length === 1);
  delayed.gates[0].release();
  await waitFor(() => delayed.gates.length === 2);
  const clearClick = findClear().events.click();
  await waitFor(() => delayed.gates.length === 3);
  delayed.gates[1].release();
  await captureClick;
  const removeItem = view.context.localStorage.removeItem;
  view.context.localStorage.removeItem = () => { throw new Error('storage unavailable'); };
  delayed.resume();
  delayed.gates[2].release();
  await clearClick;
  assert.equal(findCapture().disabled, false);
  assert.equal(findClear().disabled, false);
  assert.match(view.root.textContent, /本机存储或安全摘要不可用/);
  view.context.localStorage.removeItem = removeItem;
  view.setSubs([{ ...source, traffic: { total: 100, upload: 3, download: 4 } }]);
  await findCapture().events.click();
  const key = await view.api.storageKey('race-account');
  assert.equal(JSON.parse(storage.get(key)).snapshots.length, 2);
});

test('a capture started after a pending clear wins without losing the existing history', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const seed = fixture([source], { accountId: 'race-account', storage });
  assert.equal((await seed.api.capture(clock)).saved, true);
  const delayed = gatedCrypto();
  const view = fixture([source], { accountId: 'race-account', storage, crypto: delayed.crypto });
  await waitFor(() => descendants(view.root).some(node => node.tag === 'button' && node.textContent.includes('记录当前快照') && !node.disabled));
  delayed.pause();
  const clearing = view.api.clearHistory();
  await waitFor(() => delayed.gates.length === 1);
  view.setSubs([{ ...source, traffic: { total: 100, upload: 3, download: 4 }, traffic_updated: new Date(clock).toISOString() }]);
  const capturing = view.api.capture(clock + DAY);
  await waitFor(() => delayed.gates.length === 2);
  delayed.gates[0].release();
  assert.equal((await clearing).state, 'operation-cancelled');
  delayed.resume();
  delayed.gates[1].release();
  assert.equal((await capturing).saved, true);
  const key = await view.api.storageKey('race-account');
  const history = JSON.parse(storage.get(key));
  assert.equal(history.snapshots.length, 2);
  assert.equal(history.snapshots[0].capturedAt, clock);
  assert.equal(history.snapshots[1].capturedAt, clock + DAY);
});

for (const change of ['clear', 'replace', 'new account']) {
  test(`capture respects another tab's ${change} during source fingerprinting`, async () => {
    const storage = new Map();
    const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
    const seed = fixture([source], { accountId: 'race-account', storage });
    if (change !== 'new account') assert.equal((await seed.api.capture(clock)).saved, true);
    const delayed = gatedCrypto();
    const pendingSource = { ...source, traffic: { ...source.traffic, upload: 4 }, traffic_updated: new Date(clock).toISOString() };
    const tabA = fixture([pendingSource], { accountId: 'race-account', storage, crypto: delayed.crypto });
    const tabB = fixture([{ ...pendingSource, traffic: { ...source.traffic, upload: 8 } }], {
      accountId: change === 'new account' ? 'another-account' : 'race-account', storage,
    });
    const findCapture = () => descendants(tabA.root).find(node => node.tag === 'button' && node.textContent.includes('记录当前快照'));
    await waitFor(() => !findCapture().disabled);
    delayed.pause();
    const capturing = findCapture().events.click();
    await waitFor(() => delayed.gates.length === 1);
    delayed.gates[0].release();
    await waitFor(() => delayed.gates.length === 2);
    if (change === 'clear') assert.equal((await tabB.api.clearHistory()).cleared, true);
    else assert.equal((await tabB.api.capture(clock + DAY)).saved, true);
    const latest = new Map(storage);
    delayed.resume();
    delayed.gates[1].release();
    await capturing;
    if (change === 'new account') {
      const index = JSON.parse(storage.get('subhub:subscription-traffic-history:index:v1'));
      const accountKeys = [...storage.keys()].filter(key => key.startsWith('subhub:subscription-traffic-history:v1:'));
      assert.equal(accountKeys.length, 2);
      assert.deepEqual(index.accounts.sort(), accountKeys.map(key => key.slice(key.lastIndexOf(':') + 1)).sort());
    } else {
      assert.deepEqual(storage, latest, 'a stale capture cannot restore deleted history or overwrite newer snapshots');
      await waitFor(() => !findCapture().disabled);
      assert.match(tabA.root.textContent, /其他标签页.*重试/);
    }
  });
}

test('history writes share an exclusive lock and check the session after waiting for it', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const waiting = [];
  const locks = { request(name, options, task) {
    return new Promise(resolve => waiting.push({ name, mode: options.mode, run: () => resolve(task()) }));
  } };
  const tabA = fixture([source], { accountId: 'race-account', storage });
  const tabB = fixture([source], { accountId: 'another-account', storage });
  assert.equal((await tabB.api.capture(clock)).saved, true);
  const latest = new Map(storage);
  tabA.context.navigator = tabB.context.navigator = { locks };
  const capturing = tabA.api.capture(clock);
  await waitFor(() => waiting.length === 1);
  const clearing = tabB.api.clearHistory();
  await waitFor(() => waiting.length === 2);
  assert.equal(waiting[0].name, waiting[1].name);
  assert.deepEqual(waiting.map(request => request.mode), ['exclusive', 'exclusive']);
  assert.deepEqual(storage, latest, 'nothing is written while waiting for the lock');
  tabA.logout();
  tabB.logout();
  waiting.forEach(request => request.run());
  assert.equal((await capturing).state, 'operation-cancelled');
  assert.equal((await clearing).state, 'operation-cancelled');
  assert.deepEqual(storage, latest);
});

test('account history slots cap at eight and a cleared slot can be reused', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  for (let index = 0; index < 8; index++) {
    const account = fixture([source], { accountId: 'account-' + index, storage });
    assert.equal((await account.api.capture(clock)).state, 'saved');
  }
  const ninth = fixture([source], { accountId: 'account-8', storage });
  assert.equal((await ninth.api.capture(clock)).state, 'account-limit');
  const first = fixture([source], { accountId: 'account-0', storage });
  assert.equal((await first.api.clearHistory()).cleared, true);
  assert.equal((await ninth.api.capture(clock)).state, 'saved');
});

test('damaged or missing account index is rebuilt from validated account histories', async () => {
  const storage = new Map();
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const view = fixture([source], { accountId: 'recoverable-account', storage });
  assert.equal((await view.api.capture(clock)).state, 'saved');
  storage.set('subhub:subscription-traffic-history:index:v1', '{invalid');
  view.setSubs([{ ...source, traffic: { total: 100, upload: 2, download: 3 }, traffic_updated: new Date(clock).toISOString() }]);
  assert.equal((await view.api.capture(clock + DAY)).state, 'saved');
  const index = JSON.parse(storage.get('subhub:subscription-traffic-history:index:v1'));
  assert.equal(index.version, 1);
  assert.equal(index.accounts.length, 1);
});

test('history validator enforces schema, time order, count, and storage-size bounds', () => {
  const api = fixture().api;
  const valid = { version: 1, snapshots: [{ capturedAt: clock, sources: [{ key: 'a'.repeat(64), total: 100, used: 50, providerAt: clock - 1 }] }] };
  assert.ok(api.validateHistory(valid));
  assert.equal(api.validateHistory({ ...valid, extra: true }), null);
  assert.equal(api.validateHistory({ version: 1, snapshots: [valid.snapshots[0], valid.snapshots[0]] }), null);
  assert.equal(api.validateHistory({ version: 1, snapshots: Array.from({ length: 13 }, (_, index) => ({ capturedAt: clock + index, sources: [] })) }), null);
  assert.equal(api.validateHistory({ version: 1, snapshots: [{ capturedAt: clock, sources: [{ ...valid.snapshots[0].sources[0], providerAt: clock + 1 }] }] }), null);
});

test('accessible controls record and render only a qualified provider-counter delta', async () => {
  const source = { id: 'source-private', name: 'hidden name', traffic: { total: 1000, upload: 100, download: 100 }, traffic_updated: current };
  const view = fixture([source]);
  const findCapture = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('记录当前快照'));
  await waitFor(() => findCapture() && !findCapture().disabled);
  const firstCapture = findCapture();
  assert.equal(firstCapture.type, 'button');
  const historyStatus = descendants(view.root).find(node => node.id === 'panel-subscription-traffic-history-status');
  assert.equal(historyStatus.attributes['aria-live'], 'polite');
  firstCapture.focus();
  await firstCapture.events.click();
  assert.equal(view.storage.size, 2);
  const focusedCapture = findCapture();
  await waitFor(() => focusedCapture?.focused === true);

  view.setSubs([{ ...source, traffic: { total: 1000, upload: 180, download: 170 }, traffic_updated: new Date(clock).toISOString() }]);
  view.api.update();
  await waitFor(() => findCapture() && !findCapture().disabled);
  await findCapture().events.click();
  await waitFor(() => view.root.textContent.includes('记录间增加 150 B'));
  assert.doesNotMatch(view.root.textContent, /source-private|hidden name/);
  assert.match(view.root.textContent, /不是速率/);
});

test('capture and clear history do not reclaim focus moved outside during async storage work', async () => {
  const source = { id: 'focus-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const view = fixture([source]);
  const findCapture = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('记录当前快照'));
  const findClear = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('清除本账号历史'));
  await waitFor(() => findCapture() && !findCapture().disabled);
  const capture = findCapture();
  capture.focus();
  const outsideCapture = new Element('button', view.document);
  const captureWork = capture.events.click();
  outsideCapture.focus();
  await captureWork;
  await waitFor(() => findClear() && !findClear().hidden && findCapture() && !findCapture().disabled);
  assert.equal(view.document.activeElement, outsideCapture);

  const clear = findClear();
  clear.focus();
  const outsideClear = new Element('button', view.document);
  const clearWork = clear.events.click();
  outsideClear.focus();
  await clearWork;
  await waitFor(() => findClear() && findClear().hidden);
  assert.equal(view.document.activeElement, outsideClear);
});

test('capture controls require the same complete observation as storage without hiding retained history', async () => {
  const source = { id: 'stable-source', traffic: { total: 100, upload: 1, download: 2 }, traffic_updated: current };
  const view = fixture([source]);
  const findCapture = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('记录当前快照'));
  const findClear = () => descendants(view.root).find(node => node.tag === 'button' && node.textContent.includes('清除本账号历史'));
  const invalid = [
    [],
    [{ ...source, id: undefined }],
    [{ ...source, id: '\u0000invalid' }],
    [{ ...source, traffic: { total: 0, upload: 0, download: 0 } }],
    [{ ...source, traffic: { total: 100, upload: 1 } }],
    [{ ...source, traffic: { total: 100, upload: 1, download: Number.MAX_SAFE_INTEGER } }],
    [{ ...source, traffic_updated: undefined }],
    [{ ...source, traffic_updated: new Date(Date.now() + DAY).toISOString() }],
  ];
  for (const subscriptions of invalid) {
    view.setSubs(subscriptions);
    view.api.update();
    await waitFor(() => view.root.textContent.includes('没有可记录的完整快照'));
    assert.equal(findCapture().disabled, true);
    assert.equal(findClear().hidden, true);
    assert.equal(view.storage.size, 0);
  }
  view.setSubs([source]);
  view.api.update();
  await waitFor(() => !findCapture().disabled);
  assert.equal((await view.api.capture(clock)).saved, true);
  view.setSubs([]);
  view.api.update();
  await waitFor(() => view.root.textContent.includes('历史仍保留'));
  assert.equal(findCapture().disabled, true);
  assert.equal(findClear().hidden, false);
  assert.match(view.root.textContent, /本机保存 1 次快照/);
  assert.match(view.root.textContent, /没有可记录的完整快照/);
  findClear().focus();
  await findClear().events.click();
  await waitFor(() => descendants(view.root).some(node => node.tag === 'h3' && node.focused));
  assert.equal(findCapture().disabled, true);
  assert.notEqual(findCapture().focused, true);
  assert.equal(findClear().hidden, true);
  assert.equal([...view.storage.keys()].some(key => key.startsWith('subhub:subscription-traffic-history:v1:')), false);
});

test('recorded observations survive panel remount while remaining account-specific', async () => {
  const storage = new Map();
  const source = { id: 'persisted-source', traffic: { total: 500, upload: 40, download: 60 }, traffic_updated: current };
  const original = fixture([source], { accountId: 'account-with-history', storage });
  assert.equal((await original.api.capture(clock)).state, 'saved');
  const remounted = fixture([source], { accountId: 'account-with-history', storage });
  const otherAccount = fixture([source], { accountId: 'account-without-history', storage });
  for (let attempt = 0; attempt < 50 && !remounted.root.textContent.includes('只有一次记录'); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.match(remounted.root.textContent, /本机保存 1 次快照/);
  assert.match(remounted.root.textContent, /只有一次记录/);
  assert.doesNotMatch(otherAccount.root.textContent, /本机保存 1 次快照/);
});
