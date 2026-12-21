import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const script = readFileSync(new URL('../static/node-saved-views.js', import.meta.url), 'utf8');
const loader = readFileSync(new URL('../static/panel-deferred-assets.js', import.meta.url), 'utf8');

const key = id => 'subhub_node_views_v2:' + id;

function fixture(initial = '[]', initialUser = 'admin-a', values = new Map(), locationValue = undefined, coverageAvailable = true) {
  if (initial !== null) values.set(key(initialUser), initial);
  const elements = new Map();
  for (const id of ['savedNodeViews', 'savedNodeViewName', 'savedNodeViewStatus', 'btnSaveNodeView',
    'btnApplyNodeView', 'btnUpdateNodeView', 'btnDeleteNodeView', 'sortMode', 'countryFilter', 'qualityFilter',
    'qualityReasonFilter', 'qualityCoverageFilter', 'protocolFilter', 'sourceFilter']) {
    const handlers = new Map();
    elements.set(id, { value: '', disabled: false, textContent: '', children: [], dataset: {},
      replaceChildren(...children) { this.children = children; },
      addEventListener(type, callback) { handlers.set(type, callback); },
      dispatch(type) { handlers.get(type)?.({ target: this }); },
      click() { handlers.get('click')?.({ target: this }); },
    });
  }
  elements.get('sortMode').value = 'default';
  elements.get('countryFilter').value = '';
  const activeStatus = { dataset: { status: '' } };
  const events = [];
  const windowEvents = new Map();
  let user = initialUser;
  const window = { addEventListener(type, callback) { windowEvents.set(type, callback); } };
  runInNewContext(script, {
    window,
    document: {
      getElementById: id => elements.get(id),
      createElement: tag => ({ tag, value: '', textContent: '' }),
      querySelector: () => activeStatus,
      dispatchEvent: event => events.push(event),
    },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem(key, value) { values.set(key, value); },
      removeItem(key) { values.delete(key); },
    },
    SubHubNodeEvidenceCoverage: coverageAvailable ? { isFilter: value => ['', 'limited', 'developing', 'broader', 'unrated', 'unknown', 'error'].includes(value) } : undefined,
    CustomEvent: function (type, init) { return { type, ...init }; },
    location: locationValue,
    history: { replaceState() { if (locationValue) locationValue.hash = ''; } },
    btoa: value => Buffer.from(value, 'binary').toString('base64'),
    atob: value => Buffer.from(value, 'base64').toString('binary'),
  });
  window.SubHubNodeSavedViews.bind({ getUser: () => user });
  return { elements, values, activeStatus, events, savedViews: window.SubHubNodeSavedViews,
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

test('views create, apply, update, and delete only bounded non-secret filters', () => {
  const view = fixture();
  const { elements, values, activeStatus, events } = view;
  elements.get('savedNodeViewName').value = 'Fast Japan';
  activeStatus.dataset.status = 'alive';
  elements.get('countryFilter').value = 'JP';
  elements.get('sortMode').value = 'latency';
  elements.get('btnSaveNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a'))), [
    { name: 'Fast Japan', status: 'alive', country: 'JP', sort: 'latency', quality: '', qualityReason: '', qualityCoverage: '', protocol: '', source: '' },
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
    name: 'Fast Japan', status: 'dead', country: 'SG', sort: 'name', quality: '', qualityReason: '', qualityCoverage: '', protocol: '', source: '',
  });

  elements.get('btnDeleteNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a'))), []);
  assert.equal(elements.get('btnApplyNodeView').disabled, true);
});

test('quality grades and ordering survive save, apply, and update', () => {
  const { elements, values, events } = fixture();
  elements.get('savedNodeViewName').value = 'Best nodes';
  elements.get('qualityFilter').value = 'excellent';
  elements.get('sortMode').value = 'quality';
  elements.get('btnSaveNodeView').click();
  assert.deepEqual(JSON.parse(values.get(key('admin-a')))[0], {
    name: 'Best nodes', status: '', country: '', sort: 'quality', quality: 'excellent', qualityReason: '', qualityCoverage: '', protocol: '', source: '',
  });
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.quality, 'excellent');
  assert.equal(events[0].detail.sort, 'quality');
  elements.get('qualityFilter').value = 'unknown';
  elements.get('btnUpdateNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].quality, 'unknown');
});

test('quality evidence reasons save, apply and share only as validated non-account filter values', () => {
  const { elements, values, events } = fixture();
  elements.get('savedNodeViewName').value = 'Stale evidence';
  elements.get('qualityReasonFilter').value = 'freshness';
  elements.get('btnSaveNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].qualityReason, 'freshness');
  elements.get('savedNodeViews').value = 'Stale evidence';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.qualityReason, 'freshness');

  elements.get('savedNodeViewName').value = 'Invalid evidence';
  elements.get('qualityReasonFilter').value = 'server-secret';
  const before = values.get(key('admin-a'));
  elements.get('btnSaveNodeView').click();
  assert.equal(elements.get('savedNodeViewStatus').textContent, '当前筛选无效');
  assert.equal(values.get(key('admin-a')), before);
});

test('sample breadth saves, shares, and applies only allowlisted values inside each account view', () => {
  const view = fixture();
  const { elements, values, events } = view;
  elements.get('savedNodeViewName').value = 'Broader evidence';
  elements.get('qualityCoverageFilter').value = 'broader';
  elements.get('btnSaveNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].qualityCoverage, 'broader');
  elements.get('savedNodeViews').value = 'Broader evidence';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.qualityCoverage, 'broader');

  view.setUser('admin-b');
  elements.get('savedNodeViewName').value = 'Limited evidence';
  elements.get('qualityCoverageFilter').value = 'limited';
  elements.get('btnSaveNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].qualityCoverage, 'broader');
  assert.equal(JSON.parse(values.get(key('admin-b')))[0].qualityCoverage, 'limited');

  elements.get('qualityCoverageFilter').value = 'account-secret';
  const before = values.get(key('admin-b'));
  elements.get('btnSaveNodeView').click();
  assert.equal(elements.get('savedNodeViewStatus').textContent, '当前筛选无效');
  assert.equal(values.get(key('admin-b')), before);
});

test('shared quality filters restore through the existing safe allowlist without account data', () => {
  const share = { version: 1, view: { status: '', country: '', sort: 'quality', quality: 'poor',
    qualityReason: 'fail_streak', qualityCoverage: 'limited', protocol: '', source: '' } };
  const token = Buffer.from(JSON.stringify(share), 'utf8').toString('base64url');
  const location = { hash: '#node-view=' + token, pathname: '/', search: '', href: 'https://panel.invalid/' };
  const view = fixture('[]', 'admin-a', new Map(), location);
  assert.equal(view.events.length, 1);
  assert.equal(view.events[0].detail.qualityReason, 'fail_streak');
  assert.equal(view.events[0].detail.quality, 'poor');
  assert.equal(view.events[0].detail.qualityCoverage, 'limited');
  assert.equal(location.hash, '');
  assert.doesNotMatch(JSON.stringify(view.events[0].detail), /admin-a|account|secret/i);
});

test('saved and shared views drop only sample coverage when the optional helper is unavailable', () => {
  const stored = JSON.stringify([{ name: 'Coverage', status: '', country: '', sort: 'name', quality: 'good', qualityCoverage: 'broader' }]);
  const saved = fixture(stored, 'admin-a', new Map(), undefined, false);
  saved.elements.get('savedNodeViews').value = 'Coverage';
  saved.elements.get('btnApplyNodeView').click();
  assert.equal(saved.events[0].detail.quality, 'good');
  assert.equal(saved.events[0].detail.qualityCoverage, '');

  const share = { version: 1, view: { status: '', country: '', sort: 'quality', quality: 'poor', qualityCoverage: 'limited' } };
  const token = Buffer.from(JSON.stringify(share), 'utf8').toString('base64url');
  const location = { hash: '#node-view=' + token, pathname: '/', search: '', href: 'https://panel.invalid/' };
  const shared = fixture('[]', 'admin-a', new Map(), location, false);
  assert.equal(shared.events[0].detail.quality, 'poor');
  assert.equal(shared.events[0].detail.qualityCoverage, '');
});

test('legacy views default to all grades while invalid stored and current grades are rejected', () => {
  const view = fixture(JSON.stringify([
    { name: 'Legacy', status: '', country: '', sort: 'name' },
    { name: 'Legacy reason', status: '', country: '', sort: 'name', qualityReason: 'stability' },
    { name: 'Invalid reason', status: '', country: '', sort: 'name', qualityReason: 'account-secret' },
    { name: 'Invalid coverage', status: '', country: '', sort: 'quality', qualityCoverage: 'account-secret' },
    { name: 'Invalid', status: '', country: '', sort: 'quality', quality: 'admin' },
    { name: 'Null', status: '', country: '', sort: 'quality', quality: null },
  ]));
  const { elements, values, events } = view;
  assert.equal(elements.get('savedNodeViews').children.length, 3);
  elements.get('savedNodeViews').value = 'Legacy';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[0].detail.quality, '');
  assert.equal(events[0].detail.qualityCoverage, '');
  elements.get('savedNodeViews').value = 'Legacy reason';
  elements.get('savedNodeViews').dispatch('change');
  elements.get('btnApplyNodeView').click();
  assert.equal(events[1].detail.qualityReason, 'stability');
  elements.get('savedNodeViewName').value = 'Bad grade';
  elements.get('qualityFilter').value = 'admin';
  const before = values.get(key('admin-a'));
  elements.get('btnSaveNodeView').click();
  assert.equal(elements.get('savedNodeViewStatus').textContent, '当前筛选无效');
  assert.equal(values.get(key('admin-a')), before);

  assert.equal(elements.get('savedNodeViews').children.length, 3);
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
  elements.get('qualityReasonFilter').value = 'freshness';
  elements.get('btnSaveNodeView').click();
  view.setUser('admin-b');
  assert.equal(elements.get('savedNodeViews').children.length, 1);
  assert.equal(elements.get('savedNodeViewName').value, '');
  assert.equal(elements.get('savedNodeViewStatus').textContent, '');
  elements.get('savedNodeViewName').value = 'Private B';
  elements.get('countryFilter').value = 'group:private-b';
  elements.get('qualityReasonFilter').value = 'fail_streak';
  elements.get('btnSaveNodeView').click();
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].name, 'Private A');
  assert.equal(JSON.parse(values.get(key('admin-b')))[0].name, 'Private B');
  assert.equal(JSON.parse(values.get(key('admin-a')))[0].qualityReason, 'freshness');
  assert.equal(JSON.parse(values.get(key('admin-b')))[0].qualityReason, 'fail_streak');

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
  });
  assert.equal(await loadMe(), true);
  assert.equal(state.me.id, 'admin-stable-id');
  assert.deepEqual(applied, ['admin-stable-id']);
});

test('app applies validated view filters, drops stale countries, and rejects invalid shapes', () => {
  const handlers = new Map();
  const sort = { value: 'default' };
  const quality = { value: '' };
  const qualityReason = { value: '' };
  const qualityCoverage = { value: '' };
  const reset = { hidden: true };
  const state = { countries: [['JP'], ['group:lab']], qualityReasonFilter: '', qualityCoverageFilter: '' };
  const applied = [];
  let loads = 0;
  const start = app.indexOf("document.addEventListener('subhub:apply-node-view'");
  const end = app.indexOf("$('#nodeReset').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  runInNewContext(app.slice(start, end), {
    document: { addEventListener: (type, callback) => handlers.set(type, callback) },
    isAdmin: () => true, state,
    hasFilters: () => !!(state.qualityFilter || state.qualityReasonFilter || state.qualityCoverageFilter || state.protocolFilter || state.sourceFilter || state.filters?.q || state.filters?.status || state.filters?.country),
    SubHubNodeEvidenceCoverage: { isFilter: value => ['', 'limited', 'developing', 'broader', 'unrated', 'unknown', 'error'].includes(value) },
    SubHubNodeQuality: { isFilterReason: value => ['', 'stability', 'freshness'].includes(value),
      isEvidenceCoverageFilter: value => ['', 'limited', 'developing', 'broader', 'unrated', 'unknown', 'error'].includes(value) },
    $: selector => selector === '#sortMode' ? sort : selector === '#qualityFilter' ? quality : selector === '#qualityReasonFilter' ? qualityReason : selector === '#qualityCoverageFilter' ? qualityCoverage : reset,
    setNodeFilters: filters => applied.push(filters), loadNodes: () => { loads++; },
  });
  const apply = detail => handlers.get('subhub:apply-node-view')({ detail });
  apply({ status: 'alive', country: 'JP', sort: 'latency' });
  assert.deepEqual({ ...applied[0] }, { q: '', status: 'alive', country: 'JP' });
  assert.equal(sort.value, 'latency');
  apply({ status: 'dead', country: 'removed', sort: 'name' });
  assert.equal(applied[1].country, '');
  assert.equal(quality.value, '');
  apply({ status: '', country: '', sort: 'quality', quality: 'excellent', qualityReason: 'stability', qualityCoverage: 'developing' });
  assert.equal(sort.value, 'quality');
  assert.equal(quality.value, 'excellent');
  assert.equal(qualityReason.value, 'stability');
  assert.equal(state.qualityReasonFilter, 'stability');
  assert.equal(qualityCoverage.value, 'developing');
  assert.equal(state.qualityCoverageFilter, 'developing');
  assert.equal(state.qualityFilter, 'excellent');
  assert.equal(reset.hidden, false);
  apply({ status: 'admin', country: '', sort: 'name' });
  apply({ status: '', country: '', sort: 'quality', quality: 'invalid' });
  apply({ status: '', country: '', sort: 'quality', quality: 'excellent', qualityReason: 'private-account-token' });
  apply({ status: '', country: '', sort: 'quality', quality: 'excellent', qualityCoverage: 'private-account-token' });
  apply({ status: '', country: '', sort: 'quality', quality: 'excellent', qualityCoverage: 0 });
  apply({ status: '', country: '', sort: 'quality', quality: 'excellent', qualityCoverage: false });
  apply({ status: '', country: '', sort: 'quality', quality: 90 });
  apply({ status: '', country: '', sort: 'arbitrary', quality: 'good' });
  assert.equal(applied.length, 3);
  assert.equal(loads, 3);
  assert.equal(quality.value, 'excellent');
});
