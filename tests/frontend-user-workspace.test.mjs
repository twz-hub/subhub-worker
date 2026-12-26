import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/user-workspace.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/user-workspace.css', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

class Element {
  children = [];
  attributes = new Map();
  listeners = new Map();
  id = '';
  className = '';
  hidden = false;
  disabled = false;
  checked = false;
  value = '';
  text = '';
  dataset = {};
  ownerDocument = null;
  constructor(tagName = 'div') { this.tagName = tagName; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.text = ''; this.children = children; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  focus() { this.ownerDocument.activeElement = this; }
  querySelector(selector) {
    const id = selector.match(/^\[data-favorite-id="([\w-]+)"\]$/)?.[1];
    return id ? find(this, item => item.attributes.get('data-favorite-id') === id) : undefined;
  }
  async fire(name = 'click', values = {}) {
    return this.listeners.get(name)?.({ target: this, preventDefault() {}, ...values });
  }
}

function find(root, predicate) {
  if (predicate(root)) return root;
  for (const child of root.children) { const match = find(child, predicate); if (match) return match; }
}

function fixture(initial = {}, suppliedStorage = new Map(), locks) {
  const roots = new Map(['my-home', 'my-nodes', 'my-tools', 'my-account'].map(page => ['page-' + page, new Element('section')]));
  const session = { epoch: 1, id: 'alice', username: 'alice', authenticated: true, admin: false, ...initial };
  const calls = [], messages = [], navigations = [], actions = [], timers = new Map();
  const document = { activeElement: null };
  let currentPage = '', timerNumber = 0, security = 0, storageFails = false, confirmation = async () => true, subscriptionLoad = async () => ({ status: 'approved' });
  const element = id => roots.get(id) || [...roots.values()].map(root => find(root, item => item.id === id)).find(Boolean);
  const localStorage = {
    getItem(key) { if (storageFails) throw new Error('storage blocked'); return suppliedStorage.get(key) ?? null; },
    setItem(key, value) { if (storageFails) throw new Error('storage blocked'); suppliedStorage.set(key, value); },
  };
  const window = { addEventListener(name, listener) { if (name === 'storage') this.storage = listener; } };
  Object.assign(document, { getElementById: element, createElement: tag => {
    const created = new Element(tag); created.ownerDocument = document; return created;
  } });
  const context = { window, document, navigator: { locks },
    localStorage, URLSearchParams, Intl, Date,
    setTimeout(fn) { const id = ++timerNumber; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  async function runTimers() {
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
    await flush();
  }
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(source, context);
  const workspace = window.SubHubUserWorkspace;
  workspace.bind({
    api: path => new Promise((resolve, reject) => calls.push({ path, resolve, reject })),
    getSession: () => ({ ...session }), iconHTML: name => '<svg data-icon="' + name + '"></svg>',
    getPage: () => currentPage, goto: page => navigations.push(page), toast: (text, kind) => messages.push({ text, kind }),
    countryLabel: country => ({ JP: '日本', US: '美国' }[country] || country || '其他'),
    timeAgo: value => value ? '最近检测' : '未检测',
    openSecurity: () => { security++; },
    confirmModal: (...args) => confirmation(...args),
    subscription: {
      load: () => subscriptionLoad(),
      copy: async target => { actions.push({ action: 'copy', target }); return true; },
      download: async target => { actions.push({ action: 'download', target }); return true; },
    },
  });
  return { workspace, roots, element, session, calls, messages, navigations, actions, suppliedStorage, document,
    storageEvent(key, storageArea = localStorage) { window.storage({ key, storageArea }); },
    security: () => security,
    setPage(value) { currentPage = value; },
    setStorageFailure(value) { storageFails = value; },
    setConfirmation(value) { confirmation = value; },
    setSubscriptionLoad(value) { subscriptionLoad = value; },
    respond(body) { calls.at(-1).resolve(body); },
    runTimers,
    async search(value) {
      element('userNodeSearch').value = value;
      await element('userNodeSearch').fire('input');
      await runTimers();
    },
  };
}

const summary = { total: 45, alive: 25, dead: 3, unknown: 16, checking: 1,
  countries: [{ country: 'JP', count: 30 }, { country: 'US', count: 15 }], types: [{ type: 'ss', count: 45 }],
  last_check: '2026-12-12 12:00:00' };
const node = (id, name = id) => ({ id, name, type: 'ss', country: 'JP', status: 'alive', latency_ms: 26, last_check: '2026-12-12 12:00:00' });
const overview = (status = 'approved', extra = {}) => ({ ok: true,
  profile: { id: 'alice', username: 'alice', role: 'user', created: '2026-12-01 13:45:00' },
  subscription: { status, request_note: '工作需要', review_note: '', updated: '2026-12-12 12:00:00' },
  inventory: status === 'approved' ? summary : null, ...extra });
const nodes = (items = [node('line-1')], extra = {}) => ({ ok: true, nodes: items, total: 45, filtered: 45, offset: 0, limit: 20, summary, ...extra });
const check = (target = 'clash', extra = {}) => ({ ok: true, check: { target, eligible: 45, exported: 42, skipped: 3,
  groups: 5, ready: true, checked_at: '2026-12-12T05:00:00Z', issues: ['3 个节点不支持此格式'], ...extra } });

test('workspace does not show a rolled last check for impossible dates', async () => {
  const view = fixture();
  const loading = view.workspace.load('my-home');
  view.respond(overview('approved', { inventory: { ...summary, last_check: '2026-02-30 12:00:00' } }));
  await loading;
  assert.equal(view.element('userHomeInventory').hidden, false);
  assert.equal(view.element('userHomeLastCheck').textContent, '最近检测：时间暂不可用');
});

test('mobile workspace controls override compact desktop touch sizes', () => {
  assert.doesNotMatch(stylesheet, /\.user-line-table-head\s*\{[^}]*display:\s*none/);
  assert.match(stylesheet, /\.user-line-table-head\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\)/);
  assert.match(stylesheet, /@media\s*\(max-width:\s*760px\),\s*\(pointer:\s*coarse\)[\s\S]*?\.user-page-head \.icon-btn\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*flex-basis:\s*44px;/);
  assert.match(stylesheet, /@media\s*\(max-width:\s*760px\),\s*\(pointer:\s*coarse\)[\s\S]*?\.user-line-pager \.select\s*\{[^}]*min-height:\s*44px;/);
  assert.match(stylesheet, /@media\s*\(max-width:\s*760px\),\s*\(pointer:\s*coarse\)[\s\S]*?\.user-favorite-toggle\s*\{[^}]*min-height:\s*44px;/);
  assert.match(stylesheet, /@media\s*\(max-width:\s*760px\),\s*\(pointer:\s*coarse\)[\s\S]*?\.user-favorite-button\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/);
  assert.match(stylesheet, /@media\s*\(min-width:\s*761px\) and \(pointer:\s*coarse\)[\s\S]*?\.user-line-table-head,\s*\.user-line-row\s*\{\s*grid-template-columns:\s*44px/);
});

test('workspace makes no personal requests for an anonymous visitor or administrator', async () => {
  for (const initial of [{ authenticated: false }, { admin: true }, { id: '' }]) {
    const f = fixture(initial);
    for (const page of ['my-home', 'my-nodes', 'my-tools', 'my-account']) await f.workspace.load(page);
    assert.equal(f.calls.length, 0);
  }
});

test('home renders actual account and published inventory and gates every unapproved state', async () => {
  const f = fixture();
  for (const status of ['none', 'pending', 'rejected', 'disabled', 'approved']) {
    const loading = f.workspace.load('my-home');
    assert.equal(f.calls.at(-1).path, '/api/my/overview');
    f.respond(overview(status));
    await loading;
    assert.equal(f.element('userHomeBody').hidden, false);
    assert.equal(f.element('userHomeInventory').hidden, status !== 'approved');
    if (status === 'approved') {
      assert.equal(f.element('userHomePublishedCount').textContent, '45');
      assert.equal(f.element('userHomeAliveCount').textContent, '25');
      assert.equal(f.element('userHomeCountriesCount').textContent, '2');
    }
  }
  const country = find(f.roots.get('page-my-home'), item => item.attributes.get('data-country') === 'JP');
  await country.fire();
  assert.equal(f.navigations.at(-1), 'my-nodes');
  assert.equal(f.element('userNodeCountry').value, 'JP');
});

test('home uses native text nodes for usernames and review notes', async () => {
  const f = fixture();
  const loading = f.workspace.load('my-home');
  f.respond(overview('rejected', { profile: { id: 'alice', username: '<img src=x>', created: '2026-12-01' },
    subscription: { status: 'rejected', review_note: '<script>bad()</script>' } }));
  await loading;
  assert.match(f.element('userHomeGreeting').textContent, /<img src=x>/);
  assert.match(f.element('userHomeReview').textContent, /<script>bad\(\)<\/script>/);
  assert.equal(find(f.roots.get('page-my-home'), item => item.tagName === 'script' || item.tagName === 'img'), undefined);
});

test('published regions have readable names without accessing the administrator country directory', async () => {
  const f = fixture();
  const loading = f.workspace.load('my-home');
  f.respond(overview('approved', { inventory: { ...summary, countries: [{ country: 'FR', count: 2 }] } }));
  await loading;
  assert.match(f.element('userHomeCountryList').textContent, /法国/);
  assert.deepEqual(f.calls.map(call => call.path), ['/api/my/overview']);
});

test('line search filters, sorting and pagination use server queries over the full published catalog', async () => {
  const f = fixture();
  const loading = f.workspace.load('my-nodes');
  const initial = new URL('https://panel.invalid' + f.calls.at(-1).path);
  assert.equal(initial.searchParams.get('limit'), '20');
  f.respond(nodes()); await loading;
  let changing = f.element('userNodeNext').fire();
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('offset'), '20');
  f.respond(nodes([node('line-21')], { offset: 20 })); await changing;
  assert.match(f.element('userNodeCount').textContent, /21/);
  f.element('userNodeCountry').value = 'JP';
  changing = f.element('userNodeCountry').fire('change');
  let query = new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams;
  assert.equal(query.get('country'), 'JP'); assert.equal(query.get('offset'), '0');
  f.respond(nodes()); await changing;
  f.element('userNodeSort').value = 'latency';
  changing = f.element('userNodeSort').fire('change');
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('sort'), 'latency');
  f.respond(nodes()); await changing;
  await f.search(' Tokyo & work ');
  query = new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams;
  assert.equal(query.get('q'), 'Tokyo & work');
  f.respond(nodes([node('line-5', '<svg onload=bad()>')], { filtered: 1 })); await flush();
  assert.match(f.element('userNodeList').textContent, /<svg onload=bad\(\)>/);
  assert.equal(f.element('userNodeNext').disabled, true);
  assert.equal(find(f.element('userNodeList'), item => item.tagName === 'svg'), undefined);
});

test('a queued line search clears stale counts and holds refresh until the result arrives', async () => {
  const view = fixture();
  const lines = view.workspace.load('my-nodes'); view.respond(nodes()); await lines;
  assert.match(view.element('userNodeCount').textContent, /45/);
  view.element('userNodeSearch').value = 'Tokyo';
  await view.element('userNodeSearch').fire('input');
  assert.equal(view.element('userNodesRefresh').disabled, true);
  assert.equal(view.element('userNodeCount').textContent, '');
  await view.runTimers();
  assert.equal(view.calls.length, 2);
  assert.equal(view.element('userNodesRefresh').disabled, true);
  view.respond(nodes([node('tokyo')], { filtered: 1 })); await flush();
  assert.equal(view.element('userNodesRefresh').disabled, false);
  assert.match(view.element('userNodeCount').textContent, /1-1 \/ 1 /);
});

test('reopening lines consumes the pending search without a second request', async () => {
  const view = fixture();
  const lines = view.workspace.load('my-nodes'); view.respond(nodes()); await lines;
  view.element('userNodeSearch').value = 'Tokyo';
  await view.element('userNodeSearch').fire('input');
  const reopened = view.workspace.load('my-nodes');
  assert.match(view.calls[1].path, /q=Tokyo/);
  await view.runTimers();
  assert.equal(view.calls.length, 2);
  view.respond(nodes()); await reopened;
  assert.equal(view.element('userNodesRefresh').disabled, false);
});

test('switching to my subscription before search runs does not fetch lines in the background', async () => {
  const view = fixture();
  const lines = view.workspace.load('my-nodes'); view.respond(nodes()); await lines;
  view.element('userNodeSearch').value = 'Tokyo';
  await view.element('userNodeSearch').fire('input');
  view.setPage('my-subscription');
  await view.runTimers();
  assert.equal(view.calls.length, 1);
});

test('home region shortcuts start a fresh line query rather than retain unrelated filters', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  f.element('userNodeStatus').value = 'dead';
  loading = f.element('userNodeStatus').fire('change'); f.respond(nodes()); await loading;
  await f.search('old-search'); f.respond(nodes()); await flush();
  loading = f.workspace.load('my-home'); f.respond(overview()); await loading;
  const country = find(f.roots.get('page-my-home'), item => item.attributes.get('data-country') === 'US');
  await country.fire();
  assert.equal(f.element('userNodeCountry').value, 'US');
  assert.equal(f.element('userNodeStatus').value, '');
  assert.equal(f.element('userNodeSearch').value, '');
  loading = f.workspace.load('my-nodes');
  const params = new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams;
  assert.equal(params.get('country'), 'US');
  assert.equal(params.has('q'), false); assert.equal(params.has('status'), false);
  f.respond(nodes()); await loading;
});

test('favorites store only bounded opaque IDs and work beyond the currently displayed page', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-nodes'); f.respond(nodes([node('line-1'), node('line-2')])); await loading;
  let favorite = find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2');
  favorite.focus();
  await favorite.fire();
  favorite = find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2');
  assert.equal(f.document.activeElement, favorite, 're-rendering a favorite keeps focus on its replacement control');
  assert.equal(favorite.attributes.get('aria-pressed'), 'true');
  const [key, saved] = [...f.suppliedStorage][0];
  assert.match(key, /alice/); assert.deepEqual(JSON.parse(saved), ['line-2']);
  assert.doesNotMatch(saved, /last_check|country|token|server|password|name/);
  f.element('userNodeFavorites').checked = true;
  loading = f.element('userNodeFavorites').fire('change');
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('ids'), 'line-2');
  f.respond(nodes([node('line-2')], { filtered: 1 })); await loading;
  favorite = find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2');
  favorite.focus();
  loading = favorite.fire();
  await flush();
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('ids'), '');
  assert.equal(f.document.activeElement, f.element('userNodeSearch'), 'removing the focused row returns focus to search');
  f.respond(nodes([], { filtered: 0 })); await loading;
  assert.match(f.element('userNodeList').textContent, /暂无收藏/);
});

test('favorites are separated by account and reject invalid or oversized local records', async () => {
  const storage = new Map([
    ['subhub:user-favorites:v1:alice', JSON.stringify(['line-1', 'https://credential.invalid', { token: 'private' }])],
    ['subhub:user-favorites:v1:bob', JSON.stringify(['line-b'])],
  ]);
  const f = fixture({}, storage);
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  f.element('userNodeFavorites').checked = true;
  loading = f.element('userNodeFavorites').fire('change');
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('ids'), 'line-1');
  f.respond(nodes()); await loading;
  f.session.epoch++; f.session.id = 'bob'; f.session.username = 'bob'; f.workspace.clear();
  loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  f.element('userNodeFavorites').checked = true;
  loading = f.element('userNodeFavorites').fire('change');
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('ids'), 'line-b');
  f.respond(nodes()); await loading;
  assert.equal(storage.has('subhub:user-favorites:v1:alice'), true);
});

test('stale favorite tabs cancel overwrites and load other-tab additions and removals', async () => {
  const storage = new Map(), key = 'subhub:user-favorites:v1:alice';
  const first = fixture({}, storage), second = fixture({}, storage);
  let loading = first.workspace.load('my-nodes'); first.respond(nodes([node('line-1'), node('line-2')])); await loading;
  loading = second.workspace.load('my-nodes'); second.respond(nodes([node('line-1'), node('line-2')])); await loading;

  await find(first.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').fire();
  await find(second.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2').fire();
  assert.deepEqual(JSON.parse(storage.get(key)), ['line-1']);
  assert.match(second.messages.at(-1).text, /其他标签页已更新/);
  assert.equal(find(second.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').attributes.get('aria-pressed'), 'true');
  await find(second.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2').fire();
  assert.deepEqual(JSON.parse(storage.get(key)), ['line-1', 'line-2']);
  first.storageEvent(key, {});
  assert.equal(find(first.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2').attributes.get('aria-pressed'), 'false');
  first.storageEvent(key);
  assert.equal(find(first.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2').attributes.get('aria-pressed'), 'true');

  await find(first.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').fire();
  second.storageEvent(key);
  assert.equal(find(second.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').attributes.get('aria-pressed'), 'false');
  assert.equal(find(second.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-2').attributes.get('aria-pressed'), 'true');
});

test('queued favorites use the locked list and cannot cross a session change', async () => {
  const key = 'subhub:user-favorites:v1:alice', storage = new Map(), queue = [];
  const view = fixture({}, storage, { request(name, options, write) {
    return new Promise(resolve => queue.push({ name, mode: options.mode, release: () => resolve(write()) }));
  } });
  let loading = view.workspace.load('my-nodes'); view.respond(nodes([node('line-1'), node('line-2')])); await loading;
  const toggle = id => find(view.element('userNodeList'), item => item.attributes.get('data-favorite-id') === id).fire();
  const first = toggle('line-1'), second = toggle('line-2');
  assert.equal(queue.length, 2);
  assert.equal(queue[0].name, key);
  assert.equal(queue[0].mode, 'exclusive');
  storage.set(key, JSON.stringify(['other-tab']));
  view.storageEvent(key);
  queue.shift().release(); await first;
  queue.shift().release(); await second;
  assert.deepEqual(JSON.parse(storage.get(key)), ['other-tab', 'line-1', 'line-2']);
  const late = toggle('line-1');
  view.session.epoch++; view.session.id = 'bob'; view.workspace.clear();
  loading = view.workspace.load('my-nodes'); view.respond(nodes()); await loading;
  queue.shift().release(); await late;
  assert.deepEqual(JSON.parse(storage.get(key)), ['other-tab', 'line-1', 'line-2']);
  assert.equal(storage.has('subhub:user-favorites:v1:bob'), false);
  assert.match(view.element('userAccountFavorites').textContent, /已收藏 0 条/);
  assert.deepEqual(view.messages, []);
});

test('queued favorite toggles keep their initiated state when another tab already applied it', async () => {
  const key = 'subhub:user-favorites:v1:alice', storage = new Map(), queue = [];
  const view = fixture({}, storage, { request(_name, _options, write) {
    return new Promise(resolve => queue.push(() => resolve(write())));
  } });
  let loading = view.workspace.load('my-nodes'); view.respond(nodes([node('line-1')])); await loading;

  const adding = find(view.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').fire();
  storage.set(key, JSON.stringify(['line-1'])); view.storageEvent(key);
  queue.shift()(); await adding;
  assert.deepEqual(JSON.parse(storage.get(key)), ['line-1']);
  assert.equal(find(view.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').attributes.get('aria-pressed'), 'true');

  const removing = find(view.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').fire();
  storage.set(key, JSON.stringify([])); view.storageEvent(key);
  queue.shift()(); await removing;
  assert.deepEqual(JSON.parse(storage.get(key)), []);
  assert.equal(find(view.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').attributes.get('aria-pressed'), 'false');
});

test('unseen cross-tab writes cancel a confirmed clear without hidden node requests', async () => {
  const key = 'subhub:user-favorites:v1:alice', storage = new Map([[key, JSON.stringify(['line-1'])]]);
  const view = fixture({}, storage);
  let loading = view.workspace.load('my-nodes'); view.respond(nodes()); await loading;
  view.element('userNodeFavorites').checked = true;
  loading = view.element('userNodeFavorites').fire('change'); view.respond(nodes()); await loading;
  view.setPage('my-account');
  const clearing = view.element('userClearFavorites').fire();
  storage.set(key, JSON.stringify(['line-1', 'line-2']));
  await clearing;
  assert.match(view.messages.at(-1).text, /清空已取消/);
  assert.deepEqual(JSON.parse(storage.get(key)), ['line-1', 'line-2']);
  assert.match(view.element('userAccountFavorites').textContent, /已收藏 2 条/);
  storage.clear(); view.storageEvent(null);
  assert.match(view.element('userAccountFavorites').textContent, /已收藏 0 条/);
  assert.equal(view.calls.length, 2);
});

test('favorite capacity and unavailable browser storage produce actionable feedback', async () => {
  const storage = new Map([['subhub:user-favorites:v1:alice', JSON.stringify(Array.from({ length: 100 }, (_, i) => 'saved-' + i))]]);
  const f = fixture({}, storage);
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  await find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').fire();
  assert.match(f.messages.at(-1).text, /100/);
  assert.equal(JSON.parse(storage.get('subhub:user-favorites:v1:alice')).length, 100);
  const g = fixture();
  loading = g.workspace.load('my-nodes'); g.respond(nodes()); await loading;
  g.setStorageFailure(true);
  let favorite = find(g.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1');
  await favorite.fire();
  favorite = find(g.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1');
  assert.equal(favorite.attributes.get('aria-pressed'), 'true');
  assert.match(g.messages.at(-1).text, /当前页面|存储/);
});

test('stale line queries cannot repaint results or release newer request controls', async () => {
  const f = fixture();
  const oldLoading = f.workspace.load('my-nodes');
  const oldCall = f.calls.at(-1);
  await f.search('new');
  const newCall = f.calls.at(-1);
  oldCall.resolve(nodes([node('old-line')])); await oldLoading;
  assert.doesNotMatch(f.element('userNodeList').textContent, /old-line/);
  assert.equal(f.element('userNodeNext').disabled, true);
  newCall.resolve(nodes([node('new-line')], { filtered: 1 })); await flush();
  assert.match(f.element('userNodeList').textContent, /new-line/);
});

test('a retained favorite control from another account cannot modify the new account', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  const oldFavorite = find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1');
  f.session.epoch++; f.session.id = 'bob'; f.workspace.clear();
  loading = f.workspace.load('my-nodes'); f.respond(nodes([node('line-b')])); await loading;
  await oldFavorite.fire();
  assert.equal(f.suppliedStorage.has('subhub:user-favorites:v1:bob'), false);
  const favorite = find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-b');
  await favorite.fire();
  assert.deepEqual(JSON.parse(f.suppliedStorage.get('subhub:user-favorites:v1:bob')), ['line-b']);
});

test('node pagination recovers to the last real page after inventory shrinks', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  loading = f.element('userNodeNext').fire();
  f.respond(nodes([], { filtered: 1, offset: 20 })); await flush();
  assert.equal(new URL('https://panel.invalid' + f.calls.at(-1).path).searchParams.get('offset'), '0');
  f.respond(nodes([node('remaining')], { filtered: 1, offset: 0 })); await loading;
  assert.match(f.element('userNodeList').textContent, /remaining/);
  assert.equal(f.element('userNodePrevious').disabled, true);
  assert.equal(f.element('userNodeNext').disabled, true);
});

test('losing a session clears all personal content and discards every late response', async () => {
  const f = fixture();
  const home = f.workspace.load('my-home'), homeCall = f.calls.at(-1);
  const lines = f.workspace.load('my-nodes'), linesCall = f.calls.at(-1);
  const tools = f.workspace.load('my-tools'), toolsCall = f.calls.at(-1);
  f.session.epoch++; f.session.authenticated = false; f.workspace.clear();
  homeCall.resolve(overview()); linesCall.resolve(nodes()); toolsCall.resolve(check());
  await Promise.all([home, lines, tools]);
  assert.equal(f.element('userHomeBody').hidden, true);
  assert.equal(f.element('userToolCopy').disabled, true);
  assert.equal(f.element('userToolDownload').disabled, true);
  assert.doesNotMatch(f.element('userNodeList').textContent, /line-1/);
});

test('connection tools use actual export checks and obtain a current subscription before copy or download', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-tools');
  assert.equal(f.calls.at(-1).path, '/api/my/subscription/check?target=clash');
  f.respond(check()); await loading;
  assert.match(f.element('userToolResult').textContent, /42/);
  assert.match(f.element('userToolResult').textContent, /3 个节点不支持此格式/);
  await f.element('userToolCopy').fire();
  assert.deepEqual(f.actions, [{ action: 'copy', target: 'clash' }]);
  f.element('userToolTarget').value = 'singbox';
  loading = f.element('userToolTarget').fire('change');
  assert.equal(f.calls.at(-1).path, '/api/my/subscription/check?target=singbox');
  assert.equal(f.element('userToolDownload').disabled, true);
  f.respond(check('singbox', { exported: 45, skipped: 0, issues: [] })); await loading;
  await f.element('userToolDownload').fire();
  assert.deepEqual(f.actions.at(-1), { action: 'download', target: 'singbox' });
});

test('empty or failed compatibility checks disable config actions and clear earlier success', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-tools'); f.respond(check()); await loading;
  loading = f.element('userToolCheck').fire();
  f.calls.at(-1).reject(new Error('订阅未开通')); await loading;
  assert.match(f.element('userToolMessage').textContent, /订阅未开通/);
  assert.equal(f.element('userToolCopy').disabled, true);
  assert.doesNotMatch(f.element('userToolResult').textContent, /42/);
  loading = f.element('userToolCheck').fire();
  f.respond(check('clash', { eligible: 0, exported: 0, skipped: 0, groups: 0, ready: false, issues: [] })); await loading;
  await f.element('userToolDownload').fire();
  assert.equal(f.actions.length, 0);
});

test('a changed format or session while obtaining the subscription cancels the old config action', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-tools'); f.respond(check()); await loading;
  let finishLoad;
  f.setSubscriptionLoad(() => new Promise(resolve => { finishLoad = resolve; }));
  const copying = f.element('userToolCopy').fire();
  f.element('userToolTarget').value = 'base64';
  loading = f.element('userToolTarget').fire('change');
  finishLoad(true); await copying;
  assert.equal(f.actions.length, 0);
  assert.equal(f.element('userToolCopy').disabled, true);
  f.respond(check('base64')); await loading;
  const nextCopying = f.element('userToolCopy').fire();
  f.session.epoch++; f.session.id = 'bob'; f.workspace.clear();
  finishLoad(true); await nextCopying;
  assert.equal(f.actions.length, 0);
});

test('tools discard a successful check when a fresh subscription read reports revoked access', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-home'); f.respond(overview()); await loading;
  loading = f.workspace.load('my-tools'); f.respond(check()); await loading;
  f.setSubscriptionLoad(async () => ({ status: 'disabled' }));
  await f.element('userToolCopy').fire();
  assert.equal(f.actions.length, 0);
  assert.equal(f.element('userToolCopy').disabled, true);
  assert.equal(f.element('userToolDownload').disabled, true);
  assert.equal(f.element('userHomeInventory').hidden, true);
  assert.doesNotMatch(f.element('userToolResult').textContent, /42/);
  assert.match(f.element('userToolMessage').textContent, /停用|开通|权限/);
});

test('tools do not start a queued copy after the user navigates to another page', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-tools'); f.respond(check()); await loading;
  let finishLoad;
  f.setSubscriptionLoad(() => new Promise(resolve => { finishLoad = resolve; }));
  const copy = f.element('userToolCopy').fire();
  loading = f.workspace.load('my-account');
  finishLoad({ status: 'approved' }); await copy;
  assert.equal(f.actions.length, 0);
  f.respond(overview()); await loading;
});

test('permission denial clears published metadata and check results across workspace pages', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-home'); f.respond(overview()); await loading;
  loading = f.workspace.load('my-tools'); f.respond(check()); await loading;
  loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  loading = f.element('userNodesRefresh').fire();
  const failure = new Error('订阅权限已变化'); failure.status = 403; failure.code = 'SUBSCRIPTION_REQUIRED';
  f.calls.at(-1).reject(failure); await loading;
  assert.equal(f.element('userHomeInventory').hidden, true);
  assert.equal(f.element('userToolCopy').disabled, true);
  assert.match(f.element('userToolMessage').textContent, /停用|权限/);
  assert.doesNotMatch(f.element('userToolResult').textContent, /42/);
  assert.equal(f.element('userNodeList').children.length, 0);
  assert.equal(f.element('userNodeCountry').textContent, '全部地区');
});

test('a revoked overview replaces pending line and tool messages and ignores late successes', async () => {
  const view = fixture();
  const home = view.workspace.load('my-home');
  const lines = view.workspace.load('my-nodes');
  const tools = view.workspace.load('my-tools');
  view.calls[0].resolve(overview('disabled')); await home;
  view.calls[1].resolve(nodes()); view.calls[2].resolve(check()); await Promise.all([lines, tools]);
  assert.match(view.element('userNodeMessage').textContent, /停用|权限/);
  assert.match(view.element('userToolMessage').textContent, /停用|权限/);
  assert.equal(view.element('userHomeMessage').textContent, '');
  assert.equal(view.element('userHomeBody').hidden, false);
  assert.equal(view.element('userNodeList').children.length, 0);
  assert.equal(view.element('userToolDownload').disabled, true);
  assert.equal(view.element('userNodesRefresh').disabled, false);
  assert.equal(view.element('userToolCheck').disabled, false);
});

test('a permission denial during overview loading leaves the profile pages ready for retry', async () => {
  const view = fixture();
  const tools = view.workspace.load('my-tools');
  const account = view.workspace.load('my-account');
  view.calls[0].reject(Object.assign(new Error('订阅已停用'), { status: 403, code: 'SUBSCRIPTION_REQUIRED' }));
  await tools;
  view.calls[1].resolve(overview()); await account;
  for (const prefix of ['userHome', 'userAccount']) {
    assert.match(view.element(prefix + 'Message').textContent, /刷新/);
    assert.equal(view.element(prefix + 'Body').hidden, true);
    assert.equal(view.element(prefix + 'Refresh').disabled, false);
  }
  const retry = view.element('userAccountRefresh').fire();
  view.respond(overview('disabled')); await retry;
  assert.equal(view.element('userAccountBody').hidden, false);
  assert.equal(view.element('userAccountMessage').textContent, '');
});

test('a revoked overview cancels a queued line search instead of replacing the permission notice', async () => {
  const view = fixture();
  const home = view.workspace.load('my-home');
  const lines = view.workspace.load('my-nodes'); view.respond(nodes()); await lines;
  view.element('userNodeSearch').value = 'Tokyo';
  await view.element('userNodeSearch').fire('input');
  view.calls[0].resolve(overview('disabled')); await home;
  await view.runTimers();
  assert.equal(view.calls.length, 2);
  assert.equal(view.element('userNodesRefresh').disabled, false);
  assert.match(view.element('userNodeMessage').textContent, /停用|权限/);
});

test('revocation in the overview removes published regions and resets the next line query', async () => {
  const view = fixture();
  let loading = view.workspace.load('my-nodes'); view.respond(nodes()); await loading;
  const country = view.element('userNodeCountry');
  assert.equal(country.children.length, 3);
  country.value = 'JP';
  loading = country.fire('change'); view.respond(nodes()); await loading;
  loading = view.element('userNodeNext').fire(); view.respond(nodes()); await loading;
  assert.match(view.calls.at(-1).path, /country=JP/);
  assert.match(view.calls.at(-1).path, /offset=20/);
  loading = view.workspace.load('my-home'); view.respond(overview('disabled')); await loading;
  assert.equal(country.value, '');
  assert.equal(country.textContent, '全部地区');
  loading = view.workspace.load('my-nodes');
  assert.doesNotMatch(view.calls.at(-1).path, /country=/);
  assert.match(view.calls.at(-1).path, /offset=0/);
  view.respond(nodes()); await loading;
  assert.equal(country.children.length, 3);
});

test('line load failures remove old rows and permit retry', async () => {
  const f = fixture();
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  loading = f.element('userNodesRefresh').fire();
  f.calls.at(-1).reject(new Error('网络暂不可用')); await loading;
  assert.doesNotMatch(f.element('userNodeList').textContent, /line-1/);
  assert.match(f.element('userNodeMessage').textContent, /网络暂不可用/);
  assert.equal(f.element('userNodesRefresh').disabled, false);
  loading = f.element('userNodesRefresh').fire(); f.respond(nodes()); await loading;
  assert.match(f.element('userNodeList').textContent, /line-1/);
});

test('account shows the current profile and opens the existing security flow', async () => {
  const f = fixture();
  const loading = f.workspace.load('my-account'); f.respond(overview()); await loading;
  assert.equal(f.element('userAccountName').textContent, 'alice');
  assert.match(f.element('userAccountCreated').textContent, /2026/);
  await f.element('userAccountSecurity').fire();
  assert.equal(f.security(), 1);
  f.session.authenticated = false;
  await f.element('userAccountSecurity').fire();
  assert.equal(f.security(), 1);
});

test('failed favorites clear keeps the persisted list visible and retryable without success feedback', async () => {
  const key = 'subhub:user-favorites:v1:alice';
  const view = fixture({}, new Map([[key, JSON.stringify(['line-1'])]]));
  const loading = view.workspace.load('my-account'); view.respond(overview()); await loading;
  const clear = view.element('userClearFavorites');
  view.setStorageFailure(true);
  await clear.fire();
  assert.deepEqual(JSON.parse(view.suppliedStorage.get(key)), ['line-1']);
  assert.match(view.element('userAccountFavorites').textContent, /已收藏 1 条/);
  assert.equal(clear.disabled, false);
  assert.match(view.messages.at(-1).text, /清理失败/);
  assert.equal(view.messages.some(message => message.text.includes('已清理')), false);
  view.setStorageFailure(false);
  await clear.fire();
  assert.deepEqual(JSON.parse(view.suppliedStorage.get(key)), []);
  assert.match(view.element('userAccountFavorites').textContent, /已收藏 0 条/);
  assert.equal(clear.disabled, true);
  assert.match(view.messages.at(-1).text, /已清理/);
});

test('clear favorites confirms the captured list and preserves additions made after confirmation opened', async () => {
  const f = fixture({}, new Map([['subhub:user-favorites:v1:alice', JSON.stringify(['saved-1'])]]));
  let loading = f.workspace.load('my-nodes'); f.respond(nodes()); await loading;
  let confirm;
  f.setConfirmation(() => new Promise(resolve => { confirm = resolve; }));
  const clearing = f.element('userClearFavorites').fire();
  await find(f.element('userNodeList'), item => item.attributes.get('data-favorite-id') === 'line-1').fire();
  confirm(true); await clearing;
  assert.deepEqual(JSON.parse(f.suppliedStorage.get('subhub:user-favorites:v1:alice')), ['line-1']);
  const oldClear = f.element('userClearFavorites').fire();
  f.session.epoch++; f.session.id = 'bob'; f.workspace.clear();
  confirm(true); await oldClear;
  assert.equal(f.suppliedStorage.has('subhub:user-favorites:v1:bob'), false);
});
