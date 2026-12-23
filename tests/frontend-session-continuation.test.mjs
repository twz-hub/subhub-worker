import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker), end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Missing source section: ${startMarker}`);
  return source.slice(start, end);
}

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

function summary(total = 123, checking = false) {
  return { total, subs: 2, tokens: 3, runtime: { checking } };
}

function identity(id = 'admin-a', role = 'admin') {
  return { id, authenticated: true, username: id, role, protected: true };
}

function fixture() {
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) {
      let html = '', text = '';
      elements.set(selector, {
        value: '', hidden: true, disabled: false,
        get innerHTML() { return html; },
        set innerHTML(value) { html = value; text = ''; },
        get textContent() { return text; },
        set textContent(value) { text = value; html = ''; },
      });
    }
    return elements.get(selector);
  }
  element('#authMask').hidden = true;
  const state = {
    me: identity(), selected: new Set(), nodes: [], tokens: [], subs: [], users: [], countries: [],
    summary: null, runtime: null, settings: null, page: 'dashboard', filters: {},
  };
  const requests = [], summaryRenders = [], tokenRenders = [], appliedRoles = [], effects = [];
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    let subsLoaded = false, subPendingRequest = null;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    function post(path, body) { return api(path, { method: 'POST', body: JSON.stringify(body) }); }
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('let summaryRequest = null;', "$('#btnRefreshSummary').addEventListener")}
    ${section('async function loadMe() {', '\nfunction applyRole() {')}
    ${section('async function loadTokens() {', '\nfunction renderTokens() {')}
    ${section('async function loadSample() {', "$('#btnSample').addEventListener")}
    ${section('function isAdmin() {', '\nasync function loadMe() {')}
    ${section('async function init() {', '\nwindow.SubHubSubscriptionAccess?.bind')}
    return { api, refreshSummary, loadMe, loadTokens, loadSample, init, expire: showAuthMask,
      get epoch() { return authEpoch; } };
  })()`, {
    state, $: element, $$: () => [], window: {}, AbortSignal, SubHubSessionBoundary: { check: () => true }, SubHubAuth: { ready: () => true, unauthenticated() {}, failed() {} },
    fetch: path => new Promise(complete => requests.push({ path, complete })),
    setTimeout() {}, stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {},
    resetScheduleForm() {}, btnBusy() {}, setNodeFilters() {}, renderAuthMode() {}, clearSortedNodeCache() {},
    applyRole() { appliedRoles.push({ ...state.me }); },
    renderSummary(data) { summaryRenders.push(data); },
    renderTokens() { tokenRenders.push(state.tokens.slice()); },
    ensureCheckPolling() { effects.push('poll'); },
    toast() { effects.push('toast'); }, iconHTML: () => '<svg></svg>',
    applyTheme() {}, pageFromLocation: () => 'dashboard',
    goto() { effects.push('goto'); },
    loadCountries: async () => { effects.push('countries'); },
    loadNodes() { effects.push('nodes'); },
    refreshPreview() { effects.push('preview'); },
    loadSubs() { effects.push('subs'); },
    loadSettings() { effects.push('settings'); },
  });
  return {
    actions, state, requests, summaryRenders, tokenRenders, appliedRoles, effects, element,
    enterSession(id = 'admin-b', role = 'admin') {
      actions.expire();
      state.me = identity(id, role);
      element('#authMask').hidden = true;
    },
  };
}

async function expireAtCallerBoundary(view, method, payload) {
  const loading = view.actions[method]();
  const expiring = view.actions.api('/api/settings');
  assert.equal(view.requests.length, 2);
  // The 200 passes api's epoch check before the concurrent 401 cleans up;
  // its caller only resumes after that cleanup, in the next microtask.
  view.requests[0].complete(response(200, payload));
  view.requests[1].complete(response(401, { auth: true, error: 'Synthetic expired session' }));
  const results = await Promise.allSettled([loading, expiring]);
  assert.equal(results[1].status, 'rejected');
  assert.equal(view.actions.epoch, 1);
  assert.equal(view.element('#authMask').hidden, false);
  return results[0];
}

test('a concurrent 401 cannot repopulate summary state or restart polling after cleanup', async () => {
  const view = fixture();
  const result = await expireAtCallerBoundary(view, 'refreshSummary', summary(123, true));
  assert.equal(result.value, false);
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.state.summary, null);
  assert.equal(view.state.runtime, null);
  assert.equal(view.summaryRenders.length, 0);
  assert.deepEqual(view.effects, []);
});

test('a concurrent 401 cannot restore a stale identity or reapply its role', async () => {
  const view = fixture();
  const result = await expireAtCallerBoundary(view, 'loadMe', identity());
  assert.equal(result.value, false);
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.state.me.role, 'user');
  assert.equal(view.appliedRoles.length, 1, 'only login cleanup may apply a role');
  assert.equal(view.appliedRoles[0].authenticated, false);
});

test('startup stops after a stale identity response and cannot launch administrator work', async () => {
  const view = fixture();
  await expireAtCallerBoundary(view, 'init', identity());
  assert.equal(view.state.me.authenticated, false);
  assert.deepEqual(view.effects, []);
  assert.equal(view.requests.length, 2);
});

test('a late summary cannot repaint an explicitly switched account', async () => {
  const view = fixture();
  const loading = view.actions.refreshSummary();
  view.enterSession();
  const current = summary(222);
  view.state.summary = current;
  view.state.runtime = current.runtime;
  view.requests[0].complete(response(200, summary(111, true)));
  assert.equal(await loading, false);
  assert.equal(view.state.summary, current);
  assert.equal(view.state.runtime, current.runtime);
  assert.equal(view.state.me.id, 'admin-b');
  assert.equal(view.summaryRenders.length, 0);
  assert.deepEqual(view.effects, []);
});

for (const status of [200, 503]) {
  test(`late identity HTTP ${status} from an old session cannot apply the new session's role`, async () => {
    const view = fixture();
    const loading = view.actions.loadMe();
    view.enterSession('reader-b', 'user');
    const appliedBeforeReply = view.appliedRoles.length;
    view.requests[0].complete(response(status, status === 200 ? identity() : { error: 'Old failure' }));
    assert.equal(await loading, false);
    assert.equal(view.state.me.id, 'reader-b');
    assert.equal(view.state.me.role, 'user');
    assert.equal(view.appliedRoles.length, appliedBeforeReply);
  });
}

test('an old summary failure leaves the current session message unchanged', async () => {
  const view = fixture();
  const loading = view.actions.refreshSummary(true);
  view.enterSession();
  view.element('#overviewStatus').textContent = 'Current account';
  view.requests[0].complete(response(503, { error: 'Old failure' }));
  assert.equal(await loading, false);
  assert.equal(view.element('#overviewStatus').textContent, 'Current account');
  assert.deepEqual(view.effects, []);
});

test('a current summary failure still provides retry feedback', async () => {
  const view = fixture();
  const loading = view.actions.refreshSummary(true);
  view.requests[0].complete(response(503, { error: 'Current failure' }));
  assert.equal(await loading, false);
  assert.equal(view.element('#overviewStatus').textContent, '暂时无法读取运行状态，请刷新重试');
  assert.deepEqual(view.effects, ['toast']);
});

test('current administrator summaries succeed and concurrent callers share one request', async () => {
  const view = fixture();
  const first = view.actions.refreshSummary(), duplicate = view.actions.refreshSummary();
  assert.equal(view.requests.length, 1);
  const payload = summary(7, true);
  view.requests[0].complete(response(200, payload));
  assert.deepEqual(await Promise.all([first, duplicate]), [true, true]);
  assert.equal(view.state.summary, payload);
  assert.equal(view.summaryRenders.length, 1);
  assert.deepEqual(view.effects, ['subs', 'poll']);
});

test('an old summary finally cannot release the new session summary request', async () => {
  const view = fixture();
  const older = view.actions.refreshSummary();
  view.enterSession();
  const newer = view.actions.refreshSummary();
  view.requests[0].complete(response(200, summary(11)));
  assert.equal(await older, false);
  const duplicate = view.actions.refreshSummary();
  assert.equal(view.requests.length, 2, 'the newer request must remain shared');
  const payload = summary(22);
  view.requests[1].complete(response(200, payload));
  assert.deepEqual(await Promise.all([newer, duplicate]), [true, true]);
  assert.equal(view.state.summary, payload);
  assert.equal(view.summaryRenders.length, 1);

  const next = view.actions.refreshSummary();
  assert.equal(view.requests.length, 3, 'a completed current request must release its own slot');
  view.requests[2].complete(response(200, summary(33)));
  assert.equal(await next, true);
});

test('loss of administrator access suppresses a late summary and its error feedback', async () => {
  for (const status of [200, 503]) {
    const view = fixture();
    const loading = view.actions.refreshSummary(true);
    view.state.me = identity('reader-b', 'user');
    view.element('#overviewStatus').textContent = 'Current account';
    view.requests[0].complete(response(status, status === 200 ? summary(1, true) : { error: 'Old failure' }));
    assert.equal(await loading, false);
    assert.equal(view.state.summary, null);
    assert.equal(view.summaryRenders.length, 0);
    assert.equal(view.element('#overviewStatus').textContent, 'Current account');
    assert.deepEqual(view.effects, []);
  }
});

test('ordinary and anonymous accounts do not initiate summary reads', async () => {
  const view = fixture();
  view.state.me = identity('reader-b', 'user');
  const ordinary = view.actions.refreshSummary();
  if (view.requests[0]) view.requests[0].complete(response(200, summary()));
  assert.equal(await ordinary, false);
  view.actions.expire();
  const before = view.requests.length;
  const anonymous = view.actions.refreshSummary();
  if (view.requests[before]) view.requests[before].complete(response(200, summary()));
  assert.equal(await anonymous, false);
  assert.equal(view.requests.length, 0);
});

test('a current identity read still preserves its stable ID and applies the role', async () => {
  const view = fixture();
  const loading = view.actions.loadMe();
  view.requests[0].complete(response(200, identity('admin-current')));
  assert.equal(await loading, true);
  assert.equal(view.state.me.id, 'admin-current');
  assert.equal(view.appliedRoles.length, 1);
  assert.equal(view.appliedRoles[0].id, 'admin-current');
});

test('the existing token guard also blocks the same concurrent 401 continuation', async () => {
  const view = fixture();
  await expireAtCallerBoundary(view, 'loadTokens', {
    tokens: [{ id: 'synthetic-token', token: 'sk-' + 'a'.repeat(48), remark: 'Synthetic only' }],
  });
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.state.tokens.length, 0);
  assert.equal(view.tokenRenders.length, 0);
});

test('sample import cannot continue after a concurrent 401 or switched session', async () => {
  const expired = fixture();
  await expireAtCallerBoundary(expired, 'loadSample', { added: 3 });
  assert.deepEqual(expired.effects, []);

  for (const status of [200, 503]) {
    const view = fixture();
    const loading = view.actions.loadSample();
    view.enterSession();
    view.requests[0].complete(response(status, status === 200 ? { added: 3 } : { error: 'Old failure' }));
    await loading;
    assert.deepEqual(view.effects, []);
    assert.equal(view.requests.length, 1);
  }
});

test('sample import requires an administrator and current failures retain feedback', async () => {
  const reader = fixture();
  reader.state.me = identity('reader-b', 'user');
  await reader.actions.loadSample();
  assert.equal(reader.requests.length, 0);

  const current = fixture();
  const loading = current.actions.loadSample();
  current.requests[0].complete(response(503, { error: 'Current failure' }));
  await loading;
  assert.deepEqual(current.effects, ['toast']);
});
