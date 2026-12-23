import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const script = readFileSync(new URL('../static/node-saved-views.js', import.meta.url), 'utf8');
const loader = readFileSync(new URL('../static/panel-deferred-assets.js', import.meta.url), 'utf8');

const key = id => 'subhub_node_views_v2:' + id;

function fixture(initial = '[]', initialUser = 'admin-a', values = new Map(), browser = {}) {
  if (initial !== null) values.set(key(initialUser), initial);
  const elements = new Map();
  const document = {
    activeElement: null,
    body: {},
    documentElement: {},
    hidden: false,
    visibilityState: 'visible',
    getElementById: id => elements.get(id),
    createElement: tag => ({ tag, value: '', textContent: '', focus() { document.activeElement = this; } }),
    querySelector: () => activeStatus,
    dispatchEvent: event => events.push(event),
  };
  const activeStatus = { dataset: { status: '' } };
  const events = [];
  for (const id of ['savedNodeViews', 'savedNodeViewName', 'savedNodeViewStatus', 'btnSaveNodeView',
    'btnApplyNodeView', 'btnUpdateNodeView', 'btnShareNodeView', 'btnDeleteNodeView', 'sortMode', 'countryFilter', 'qualityFilter', 'protocolFilter', 'sourceFilter']) {
    const handlers = new Map();
    let disabled = false;
    const control = { value: '', textContent: '', children: [], dataset: {}, isConnected: true,
      replaceChildren(...children) { this.children = children; },
      focus() { if (!this.disabled) document.activeElement = this; },
      getClientRects() { return [this]; },
      closest() { return this.hiddenAncestor || null; },
      addEventListener(type, callback) { handlers.set(type, callback); },
      dispatch(type) { handlers.get(type)?.({ target: this }); },
      click() { return handlers.get('click')?.({ target: this }); },
    };
    Object.defineProperty(control, 'disabled', {
      get: () => disabled,
      set(value) {
        disabled = Boolean(value);
        if (disabled && document.activeElement === control) document.activeElement = document.body;
      },
    });
    elements.set(id, control);
  }
  elements.get('sortMode').value = 'default';
  elements.get('countryFilter').value = '';
  const windowEvents = new Map();
  let user = initialUser;
  const window = { addEventListener(type, callback) { windowEvents.set(type, callback); } };
  runInNewContext(script, {
    window,
    URL, btoa, atob,
    location: { href: 'https://panel.invalid/', hash: '', pathname: '/', search: '' },
    navigator: browser.navigator || {},
    document,
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem(key, value) { values.set(key, value); browser.onSet?.(key, value); },
      removeItem(key) { values.delete(key); },
    },
    CustomEvent: function (type, init) { return { type, ...init }; },
  });
  window.SubHubNodeSavedViews.bind({ getUser: () => user });
  return { elements, values, activeStatus, events, document, browser, savedViews: window.SubHubNodeSavedViews,
    setUser(value, synchronize = true) { user = value; if (synchronize) window.SubHubNodeSavedViews.sync(); },
    storageChanged(changedKey) { windowEvents.get('storage')?.({ key: changedKey }); } };
}

test('saved node views expose labeled disabled controls and load on demand on the nodes page', () => {
  for (const id of ['savedNodeViews', 'savedNodeViewName', 'btnSaveNodeView', 'btnApplyNodeView', 'btnUpdateNodeView', 'btnDeleteNodeView']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc="\/node-saved-views\.js"/);
  assert.match(html, /id="savedNodeViews"[^>]*disabled/);
  assert.match(html, /id="savedNodeViewName"[^>]*disabled/);
  assert.match(html, /id="btnSaveNodeView"[^>]*disabled/);
  assert.match(loader, /nodeSavedViews:\s*\{\s*script:\s*'node-saved-views',\s*failureStatus:\s*'savedNodeViewStatus',\s*retryButton:\s*'retrySavedNodeViews',\s*successFocus:\s*'savedNodeViews'\s*\}/);
  assert.match(app, /name === 'nodeSavedViews'\)[\s\S]*?SubHubNodeSavedViews\?\.bind\(/);
});

test('empty saved-view picker stays disabled without blocking creation', () => {
  const view = fixture();
  const list = view.elements.get('savedNodeViews');
  assert.equal(list.disabled, true);
  assert.equal(view.elements.get('btnSaveNodeView').disabled, false);
  view.elements.get('savedNodeViewName').value = 'First view';
  view.elements.get('btnSaveNodeView').click();
  assert.equal(list.disabled, false);
  list.value = 'First view';
  view.elements.get('btnDeleteNodeView').focus();
  view.elements.get('btnDeleteNodeView').click();
  assert.equal(list.disabled, true);
  assert.equal(view.elements.get('btnSaveNodeView').disabled, false);
  assert.equal(view.document.activeElement, view.elements.get('savedNodeViewName'));
});

test('deleting a saved view transfers focus to the remaining list then the name field', () => {
  const initial = JSON.stringify([
    { name: 'Alpha', status: '', country: '', sort: 'default' },
    { name: 'Beta', status: '', country: '', sort: 'default' },
  ]);
  const view = fixture(initial);
  const list = view.elements.get('savedNodeViews');
  const remove = view.elements.get('btnDeleteNodeView');
  const name = view.elements.get('savedNodeViewName');

  list.value = 'Alpha';
  list.dispatch('change');
  remove.focus();
  remove.click();
  assert.deepEqual(JSON.parse(view.values.get(key('admin-a'))).map(saved => saved.name), ['Beta']);
  assert.equal(remove.disabled, true);
  assert.equal(view.document.activeElement, list);

  list.value = 'Beta';
  list.dispatch('change');
  remove.focus();
  remove.click();
  assert.deepEqual(JSON.parse(view.values.get(key('admin-a'))), []);
  assert.equal(view.document.activeElement, name);
});

test('delete focus restoration never steals external, hidden, detached, or stale-account focus', () => {
  for (const mode of ['external', 'hidden', 'hidden-ancestor', 'detached', 'account-change']) {
    const view = fixture(JSON.stringify([
      { name: 'Only view', status: '', country: '', sort: 'default' },
    ]));
    const external = { isConnected: true };
    view.elements.get('savedNodeViews').value = 'Only view';
    view.elements.get('savedNodeViews').dispatch('change');
    view.elements.get('btnDeleteNodeView').focus();
    view.browser.onSet = () => {
      if (mode === 'external') view.document.activeElement = external;
      else if (mode === 'hidden') view.document.hidden = true;
      else if (mode === 'hidden-ancestor') view.elements.get('savedNodeViewName').hiddenAncestor = {};
      else if (mode === 'detached') view.elements.get('savedNodeViewName').isConnected = false;
      else view.setUser('admin-b', false);
    };
    view.elements.get('btnDeleteNodeView').click();
    assert.equal(view.document.activeElement, mode === 'external' ? external : view.document.body, mode);
  }
});

test('views create, apply, update, and delete only bounded non-secret filters', () => {
  const view = fixture();
  const { elements, values, activeStatus, events } = view;
  elements.get('savedNodeViewName').value = 'Fast Japan';
  activeStatus.dataset.status = 'alive';
  elements.get('countryFilter').value = 'JP';
  elements.get('sortMode').value = 'latency';
  elements.get('btnSaveNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a'))), [
    { name: 'Fast Japan', status: 'alive', country: 'JP', sort: 'latency', quality: '', protocol: '', source: '' },
  ]);
  assert.equal(elements.get('savedNodeViewStatus').textContent, '已保存（搜索关键词不保存）');

  elements.get('savedNodeViews').value = 'Fast Japan';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].type, 'subhub:apply-node-view');
  assert.equal(events[0].detail.name, 'Fast Japan');

  activeStatus.dataset.status = 'dead';
  elements.get('countryFilter').value = 'SG';
  elements.get('sortMode').value = 'name';
  elements.get('btnUpdateNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a')))[0], {
    name: 'Fast Japan', status: 'dead', country: 'SG', sort: 'name', quality: '', protocol: '', source: '',
  });

  elements.get('btnDeleteNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a'))), []);
  assert.equal(elements.get('btnApplyNodeView').disabled, true);
});

test('sharing without a clipboard API exposes a generated link rather than claiming a copy', async () => {
  const view = fixture();
  view.elements.get('savedNodeViewName').value = 'Local view';
  view.elements.get('btnSaveNodeView').click();
  await view.elements.get('btnShareNodeView').click();
  assert.match(view.elements.get('savedNodeViewStatus').textContent, /^分享链接已生成：https:\/\/panel\.invalid\/#node-view=/);
  assert.doesNotMatch(view.elements.get('savedNodeViewStatus').textContent, /已复制/);
});

test('late sharing results cannot repopulate status across logout or account changes', async () => {
  for (const nextAccount of [null, 'admin-b']) {
    for (const reject of [false, true]) {
      let resolve, fail;
      const request = new Promise((done, rejected) => { resolve = done; fail = rejected; });
      const view = fixture('[]', 'admin-a', new Map(), { navigator: { clipboard: { writeText: () => request } } });
      view.elements.get('savedNodeViewName').value = 'Private A';
      view.elements.get('countryFilter').value = 'group:private-a';
      view.elements.get('btnSaveNodeView').click();
      const pending = view.elements.get('btnShareNodeView').click();
      view.setUser(nextAccount);
      if (reject) fail(new Error('private failure')); else resolve();
      await pending;
      assert.equal(view.elements.get('savedNodeViewStatus').textContent, '');
      assert.equal(view.elements.get('savedNodeViewName').value, '');
    }
  }
});

test('quality grades and ordering survive save, apply, and update', () => {
  const { elements, values, events } = fixture();
  elements.get('savedNodeViewName').value = 'Best nodes';
  elements.get('qualityFilter').value = 'excellent';
  elements.get('sortMode').value = 'quality';
  elements.get('btnSaveNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a')))[0], {
    name: 'Best nodes', status: '', country: '', sort: 'quality', quality: 'excellent', protocol: '', source: '',
  });
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.quality, 'excellent');
  assert.equal(events[0].detail.sort, 'quality');
  elements.get('qualityFilter').value = 'unknown';
  elements.get('btnUpdateNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].quality, 'unknown');
});

test('legacy views default to all grades while invalid stored and current grades are rejected', () => {
  const { elements, values, events } = fixture(JSON.stringify([
    { name: 'Legacy', status: '', country: '', sort: 'name' },
    { name: 'Invalid', status: '', country: '', sort: 'quality', quality: 'admin' },
    { name: 'Null', status: '', country: '', sort: 'quality', quality: null },
  ]));
  assert.equal(elements.get('savedNodeViews').children.length, 2);
  elements.get('savedNodeViews').value = 'Legacy';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.quality, '');
  elements.get('savedNodeViewName').value = 'Bad grade';
  elements.get('qualityFilter').value = 'admin';
  const before = values.get(key('admin-a'));
  elements.get('btnSaveNodeView').click();
  assert.equal(elements.get('savedNodeViewStatus').textContent, '当前筛选无效');
  assert.equal(values.get(key('admin-a')), before);
});

test('protocol and source facets survive save, apply, and update without losing other filters', () => {
  const { elements, values, events } = fixture();
  elements.get('savedNodeViewName').value = 'Provider protocol';
  elements.get('protocolFilter').value = 'hysteria2';
  elements.get('sourceFilter').value = 'subscription';
  elements.get('qualityFilter').value = 'good';
  elements.get('btnSaveNodeView').click();
  const saved = JSON.parse(values.get(key('admin-a')))[0];
  assert.equal(saved.protocol, 'hysteria2');
  assert.equal(saved.source, 'subscription');
  assert.equal(saved.quality, 'good');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.protocol, 'hysteria2');
  assert.equal(events[0].detail.source, 'subscription');
  elements.get('protocolFilter').value = 'ss';
  elements.get('sourceFilter').value = '';
  elements.get('btnUpdateNodeView').click();
  const updated = JSON.parse(values.get(key('admin-a')))[0];
  assert.equal(updated.protocol, 'ss');
  assert.equal(updated.source, '');
  assert.equal(updated.quality, 'good');
});

test('legacy facet fields default to all while malformed facet tokens cannot be stored or applied', () => {
  const { elements, values, events } = fixture(JSON.stringify([
    { name: 'Legacy', status: '', country: '', sort: 'default' },
    { name: 'URL', status: '', country: '', sort: 'default', source: 'https://private.invalid' },
    { name: 'Null', status: '', country: '', sort: 'default', protocol: null },
    { name: 'Long', status: '', country: '', sort: 'default', protocol: 'a'.repeat(129) },
    { name: 'Newline', status: '', country: '', sort: 'default', protocol: 'ss\n' },
  ]));
  assert.equal(elements.get('savedNodeViews').children.length, 2);
  elements.get('savedNodeViews').value = 'Legacy';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.protocol, '');
  assert.equal(events[0].detail.source, '');
  const before = values.get(key('admin-a'));
  for (const [field, value] of [['protocolFilter', 'ss<script>'], ['sourceFilter', 'https://private.invalid'], ['protocolFilter', 'ss\n'], ['sourceFilter', 'text\n']]) {
    elements.get('savedNodeViewName').value = 'Rejected';
    elements.get(field).value = value;
    elements.get('btnSaveNodeView').click();
    assert.equal(elements.get('savedNodeViewStatus').textContent, '当前筛选无效');
    assert.equal(values.get(key('admin-a')), before);
    elements.get(field).value = '';
  }
});

test('malformed storage is filtered, names are unique, and saved views are capped', () => {
  const unsafe = JSON.stringify([
    { name: '<img src=x onerror=alert(1)>', status: '', country: '', sort: 'default' },
    { name: 'bad', status: 'admin', country: '', sort: 'default' },
    ...Array.from({ length: 21 }, (_, index) => ({ name: 'View ' + index, status: '', country: '', sort: 'default' })),
  ]);
  const view = fixture(unsafe);
  assert.equal(view.elements.get('savedNodeViews').children.length, 21);
  assert.ok(view.elements.get('savedNodeViews').children.every(child => child.tag === 'option'));
  assert.equal(view.elements.get('savedNodeViews').children[1].textContent, '<img src=x onerror=alert(1)>');
  view.elements.get('savedNodeViewName').value = 'view 0';
  view.elements.get('btnSaveNodeView').click();
  assert.equal(view.elements.get('savedNodeViewStatus').textContent, '名称已存在');
  view.elements.get('savedNodeViewName').value = 'Another';
  view.elements.get('btnSaveNodeView').click();
  assert.equal(view.elements.get('savedNodeViewStatus').textContent, '最多保存 20 个视图');
});

test('saved views never load legacy device-wide labels or render account metadata while signed out', () => {
  const values = new Map([['subhub_node_views_v1', JSON.stringify([
    { name: 'Private project', status: '', country: 'group:private', sort: 'default' },
  ])]]);
  const view = fixture(null, null, values);
  assert.equal(values.has('subhub_node_views_v1'), false);
  assert.equal(view.elements.get('savedNodeViews').children.length, 1);
  for (const id of ['savedNodeViews', 'savedNodeViewName', 'btnSaveNodeView', 'btnApplyNodeView', 'btnUpdateNodeView', 'btnDeleteNodeView']) {
    assert.equal(view.elements.get(id).disabled, true);
  }
  view.elements.get('savedNodeViewName').value = 'Attempt';
  view.elements.get('btnSaveNodeView').click();
  assert.equal(values.size, 0);
  view.setUser('admin-a');
  assert.equal(view.elements.get('savedNodeViews').children.length, 1);
  assert.equal(view.elements.get('btnSaveNodeView').disabled, false);
});

test('saved view metadata stays with its administrator across account changes and role loss', () => {
  const view = fixture();
  const { elements, values } = view;
  elements.get('savedNodeViewName').value = 'Private A';
  elements.get('countryFilter').value = 'group:private-a';
  elements.get('btnSaveNodeView').click();
  view.setUser('admin-b');
  assert.equal(elements.get('savedNodeViews').children.length, 1);
  assert.equal(elements.get('savedNodeViewName').value, '');
  assert.equal(elements.get('savedNodeViewStatus').textContent, '');
  elements.get('savedNodeViewName').value = 'Private B';
  elements.get('countryFilter').value = 'group:private-b';
  elements.get('btnSaveNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].name, 'Private A');
  assert.equal(JSON.parse(values.get(key('admin-b')))[0].name, 'Private B');

  view.setUser(null);
  assert.equal(elements.get('savedNodeViews').children.length, 1);
  assert.equal(elements.get('savedNodeViewName').value, '');
  assert.equal(elements.get('btnSaveNodeView').disabled, true);
  view.setUser('admin-a');
  assert.equal(elements.get('savedNodeViews').children[1].textContent, 'Private A');
  assert.equal(elements.get('savedNodeViewName').value, '');
});

test('a saved-view click observes the latest account before writing or applying stale controls', () => {
  const view = fixture();
  const { elements, events, values } = view;
  elements.get('savedNodeViewName').value = 'Private A';
  elements.get('btnSaveNodeView').click();
  elements.get('savedNodeViews').value = 'Private A';
  view.setUser('admin-b', false);
  elements.get('btnApplyNodeView').click();
  assert.equal(events.length, 0);
  assert.equal(elements.get('savedNodeViewName').value, '');
  assert.equal(values.has(key('admin-b')), false);
});

test('stale cross-tab update and delete are cancelled instead of targeting a shifted array index', () => {
  const values = new Map();
  const first = fixture(null, 'admin-a', values);
  first.elements.get('savedNodeViewName').value = 'Alpha';
  first.elements.get('btnSaveNodeView').click();
  first.elements.get('savedNodeViewName').value = 'Beta';
  first.elements.get('btnSaveNodeView').click();
  first.elements.get('savedNodeViewName').value = 'Gamma';
  first.elements.get('btnSaveNodeView').click();
  const second = fixture(null, 'admin-a', values);

  first.elements.get('savedNodeViews').value = 'Beta';
  first.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('savedNodeViews').value = 'Alpha';
  second.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('btnDeleteNodeView').click();
  const afterRemoteDelete = values.get(key('admin-a'));

  first.elements.get('countryFilter').value = 'SG';
  first.elements.get('btnUpdateNodeView').click();
  assert.equal(values.get(key('admin-a')), afterRemoteDelete);
  assert.deepEqual(JSON.parse(afterRemoteDelete).map(view => view.name), ['Beta', 'Gamma']);
  assert.equal(first.elements.get('savedNodeViews').value, '');
  assert.match(first.elements.get('savedNodeViewStatus').textContent, /其他标签页已更新/);

  first.elements.get('savedNodeViews').value = 'Beta';
  first.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('savedNodeViews').value = 'Beta';
  second.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('btnDeleteNodeView').click();
  const afterSecondDelete = values.get(key('admin-a'));
  first.elements.get('btnDeleteNodeView').click();
  assert.equal(values.get(key('admin-a')), afterSecondDelete);
  assert.deepEqual(JSON.parse(afterSecondDelete).map(view => view.name), ['Gamma']);
  assert.equal(first.elements.get('savedNodeViews').value, '');
  assert.match(first.elements.get('savedNodeViewStatus').textContent, /其他标签页已更新/);
});

test('stale apply and save are cancelled until the latest cross-tab view list is selected', () => {
  const values = new Map();
  const first = fixture(null, 'admin-a', values);
  first.elements.get('savedNodeViewName').value = 'Shared';
  first.elements.get('btnSaveNodeView').click();
  const second = fixture(null, 'admin-a', values);
  first.elements.get('savedNodeViews').value = 'Shared';
  first.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('savedNodeViews').value = 'Shared';
  second.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('countryFilter').value = 'JP';
  second.elements.get('btnUpdateNodeView').click();

  first.elements.get('btnApplyNodeView').click();
  assert.equal(first.events.length, 0);
  assert.equal(first.elements.get('savedNodeViews').value, '');
  assert.match(first.elements.get('savedNodeViewStatus').textContent, /其他标签页已更新/);

  first.elements.get('savedNodeViewName').value = 'Another';
  second.elements.get('countryFilter').value = 'SG';
  second.elements.get('btnUpdateNodeView').click();
  const afterRemoteUpdate = values.get(key('admin-a'));
  first.elements.get('btnSaveNodeView').click();
  assert.equal(values.get(key('admin-a')), afterRemoteUpdate);
  assert.deepEqual(JSON.parse(afterRemoteUpdate).map(view => view.name), ['Shared']);
  assert.match(first.elements.get('savedNodeViewStatus').textContent, /其他标签页已更新/);
});

test('storage events refresh the selected view list and ignore other accounts', () => {
  const values = new Map();
  const first = fixture(null, 'admin-a', values);
  first.elements.get('savedNodeViewName').value = 'First';
  first.elements.get('btnSaveNodeView').click();
  const second = fixture(null, 'admin-a', values);
  first.elements.get('savedNodeViews').value = 'First';
  first.elements.get('savedNodeViews').dispatch('change');

  second.elements.get('savedNodeViewName').value = 'Second';
  second.elements.get('btnSaveNodeView').click();
  first.storageChanged(key('admin-a'));
  assert.deepEqual(first.elements.get('savedNodeViews').children.slice(1).map(option => option.textContent), ['First', 'Second']);
  assert.equal(first.elements.get('savedNodeViews').value, 'First');
  assert.match(first.elements.get('savedNodeViewStatus').textContent, /已同步/);

  second.elements.get('savedNodeViews').value = 'First';
  second.elements.get('savedNodeViews').dispatch('change');
  second.elements.get('btnDeleteNodeView').click();
  first.storageChanged(key('admin-a'));
  assert.equal(first.elements.get('savedNodeViews').value, '');
  assert.deepEqual(first.elements.get('savedNodeViews').children.slice(1).map(option => option.textContent), ['Second']);
  assert.match(first.elements.get('savedNodeViewStatus').textContent, /已在其他标签页删除/);

  first.setUser('admin-b');
  const accountBViews = first.elements.get('savedNodeViews').children.map(option => option.textContent);
  first.storageChanged(key('admin-a'));
  assert.deepEqual(first.elements.get('savedNodeViews').children.map(option => option.textContent), accountBViews);
  assert.equal(values.has(key('admin-b')), false);
});

test('authentication lifecycle keeps the stable user ID for saved views and deferred subscription tools', () => {
  assert.doesNotMatch(html, /src="\/node-saved-views\.js"/);
  assert.doesNotMatch(html, /src="\/subscription-tools\.js"/);
  assert.match(app, /state\.me = \{ id: typeof data\.id === 'string' \? data\.id : ''/);
  const mask = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function renderAuthMode('));
  assert.match(mask, /SubHubSubscriptionTools\?\.clear\(\)/);
  assert.match(mask, /SubHubNodeSavedViews\?\.clear\(\)/);
  const role = app.slice(app.indexOf('function applyRole('), app.indexOf("$('#topLogout')"));
  assert.match(role, /SubHubSubscriptionTools\?\.sync\(\)/);
  assert.match(role, /SubHubNodeSavedViews\?\.sync\(\)/);
});

test('loading the authenticated subject preserves its stable ID before applying account-scoped views', async () => {
  const start = app.indexOf('async function loadMe() {');
  const end = app.indexOf('\nfunction applyRole() {', start);
  assert.ok(start >= 0 && end > start);
  const state = { me: null };
  const applied = [];
  const loadMe = runInNewContext('(() => { ' + app.slice(start, end) + '; return loadMe; })()', {
    state, authEpoch: 0, api: async () => ({ id: 'admin-stable-id', authenticated: true, username: 'admin-name', role: 'admin', protected: true }),
    applyRole: () => applied.push(state.me.id),
    SubHubSessionBoundary: { check: () => true },
    SubHubAuth: { ready: () => true, failed() {} },
  });
  assert.equal(await loadMe(), true);
  assert.equal(state.me.id, 'admin-stable-id');
  assert.deepEqual(applied, ['admin-stable-id']);
});

test('app applies validated view filters, drops stale countries, and rejects invalid shapes', () => {
  const handlers = new Map();
  const sort = { value: 'default' };
  const quality = { value: '' };
  const reset = { hidden: true };
  const state = { countries: [['JP'], ['group:lab']] };
  const applied = [];
  let loads = 0;
  const start = app.indexOf("document.addEventListener('subhub:apply-node-view'");
  const end = app.indexOf("$('#nodeReset').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  runInNewContext(app.slice(start, end), {
    document: { addEventListener: (type, callback) => handlers.set(type, callback) },
    isAdmin: () => true, state,
    $: selector => selector === '#sortMode' ? sort : selector === '#qualityFilter' ? quality : reset,
    setNodeFilters: filters => applied.push(filters), loadNodes: () => { loads++; },
  });
  const apply = detail => handlers.get('subhub:apply-node-view')({ detail });
  apply({ status: 'alive', country: 'JP', sort: 'latency' });
  assert.deepEqual({ ...applied[0] }, { q: '', status: 'alive', country: 'JP' });
  assert.equal(sort.value, 'latency');
  apply({ status: 'dead', country: 'removed', sort: 'name' });
  assert.equal(applied[1].country, '');
  assert.equal(quality.value, '');
  apply({ status: '', country: '', sort: 'quality', quality: 'excellent' });
  assert.equal(sort.value, 'quality');
  assert.equal(quality.value, 'excellent');
  assert.equal(state.qualityFilter, 'excellent');
  assert.equal(reset.hidden, false);
  apply({ status: 'admin', country: '', sort: 'name' });
  apply({ status: '', country: '', sort: 'quality', quality: 'invalid' });
  apply({ status: '', country: '', sort: 'quality', quality: 90 });
  apply({ status: '', country: '', sort: 'arbitrary', quality: 'good' });
  assert.equal(applied.length, 3);
  assert.equal(loads, 3);
  assert.equal(quality.value, 'excellent');
});
