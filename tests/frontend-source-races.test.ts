import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return app.slice(start, end);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function response(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const source = (id: string) => ({ id, name: 'Source ' + id, url: 'https://synthetic.example.invalid/' + id });

function fixture() {
  const elements = new Map<string, any>();
  function element(selector: string) {
    if (!elements.has(selector)) {
      const listeners = new Map<string, (event: any) => Promise<void>>();
      elements.set(selector, { disabled: false, value: '', textContent: '', innerHTML: '', hidden: true,
        listeners, addEventListener: (event: string, listener: any) => listeners.set(event, listener) });
    }
    return elements.get(selector);
  }
  let buttons: any[] = [];
  function renderSources(id: string) {
    state.subs = [source(id)];
    buttons = ['editsub', 'sync', 'delsub'].map(action => ({ disabled: false, busy: false,
      dataset: { [action]: id }, hasAttribute: (attribute: string) => attribute === 'data-' + action }));
  }
  const state = { me: { id: 'admin-a', authenticated: true, role: 'admin' }, subs: [] as ReturnType<typeof source>[],
    selected: new Set(), nodes: [], tokens: [], users: [], countries: [], summary: null, runtime: null, settings: null };
  renderSources('source-a');
  element('#authMask').hidden = false;
  const messages: string[] = [], effects: string[] = [], renders: unknown[] = [];
  const requests: Array<{ path: string; options: any; complete: (reply: ReturnType<typeof response>) => void }> = [];
  const prompts: Array<{ title: string; value: string; resolve: (value: string | null) => void }> = [];
  const confirmations: Array<ReturnType<typeof deferred<boolean>>> = [];
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, tokenLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('function post(path, body) {', 'function toast(')}
    ${section('function importCount(value)', '\nfunction classifyPasteContent(')}
    ${section('/* 订阅源列表 */', 'function fmtBytes(')}
    ${section('const sourceSyncFeedback = new Map();', "$('#subSourceList').addEventListener")}
    ${section("$('#subSourceList').addEventListener", '/* ---------------- 订阅生成 ---------------- */')}
    return { api, loadSubs, expire: showAuthMask,
      get epoch() { return authEpoch; }, get busy() { return subActionBusy; },
      get loaded() { return subsLoaded; }, get failed() { return subsLoadFailed; } };
  })()`, {
    state, $: element,
    $$: (selector: string) => selector === '#subSourceList button, #btnRefreshSubs'
      ? [...buttons, element('#btnRefreshSubs')] : [],
    window: {}, AbortSignal,
    fetch: (path: string, options: unknown) => new Promise(resolve => requests.push({ path, options, complete: resolve })),
    promptModal: (title: string, _hint: string, _placeholder: string, value: string) => {
      const pending = deferred<string | null>();
      prompts.push({ title, value, resolve: pending.resolve });
      return pending.promise;
    },
    confirmModal: () => { const pending = deferred<boolean>(); confirmations.push(pending); return pending.promise; },
    btnBusy: (button: any, busy: boolean) => { button.disabled = busy; button.busy = busy; },
    buttonFeedback: (button: any) => ({ busy: Boolean(button.busy) }),
    isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    requireRemoteHttp: () => true, applyRemoteHttpPolicy() {},
    loadNodes: () => effects.push('nodes'), loadCountries: () => effects.push('countries'),
    refreshPreview: () => effects.push('preview'), refreshSummary: () => effects.push('summary'),
    renderSubs: () => renders.push(state.subs), toast: (message: string) => messages.push(message),
    renderTraffic() {},
    setTimeout() {}, stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {},
    resetScheduleForm() {}, setNodeFilters() {}, clearSortedNodeCache() {}, applyRole() {}, renderAuthMode() {}, iconHTML: () => '',
  });
  return { actions, state, messages, effects, renders, requests, prompts, confirmations, element,
    button: (action: string) => buttons.find(button => button.dataset[action]),
    refresh: () => element('#btnRefreshSubs').listeners.get('click')({ currentTarget: element('#btnRefreshSubs') }),
    click(action: string) {
      return element('#subSourceList').listeners.get('click')({ target: { closest: () => this.button(action) } });
    },
    enterSession() {
      actions.expire();
      state.me = { id: 'admin-b', authenticated: true, role: 'admin' };
      element('#authMask').hidden = true;
      renderSources('source-b');
    } };
}

test('source editing stops before its second prompt if the first prompt resumes after logout', async () => {
  const view = fixture();
  const editing = view.click('editsub');
  view.prompts[0].resolve('Renamed source');
  view.actions.expire();
  await flush();
  view.prompts[1]?.resolve(null);
  await editing;
  assert.equal(view.prompts.length, 1, 'the old source URL must not be shown after logout');
  assert.equal(view.requests.length, 0);
  assert.deepEqual(view.messages, []);
});

test('an old URL prompt cannot submit a source edit with a different administrator session', async () => {
  const view = fixture();
  const editing = view.click('editsub');
  view.prompts[0].resolve('Renamed source');
  await flush();
  assert.equal(view.prompts[1].value, source('source-a').url);
  view.prompts[1].resolve('https://synthetic.example.invalid/edited');
  view.enterSession();
  await flush();
  view.requests[0]?.complete(response(200, { ok: true }));
  await editing;
  assert.equal(view.requests.length, 0);
  assert.deepEqual(view.messages, []);
  assert.deepEqual(view.effects, []);
});

test('a source deletion confirmation cannot continue after switching administrators', async () => {
  const view = fixture();
  const deleting = view.click('delsub');
  view.confirmations[0].resolve(true);
  view.enterSession();
  await flush();
  view.requests[0]?.complete(response(200, { ok: true }));
  await deleting;
  assert.equal(view.requests.length, 0);
  assert.deepEqual(view.messages, []);
});

for (const status of [200, 503]) {
  test(`an old source HTTP ${status} cannot unlock a newer operation or show old feedback`, async () => {
    const view = fixture();
    const older = view.click('sync');
    assert.equal(view.requests.length, 1);
    assert.equal(view.element('#btnRefreshSubs').disabled, true);
    view.enterSession();
    assert.equal(view.element('#btnRefreshSubs').disabled, false, 'login cleanup must release the persistent refresh button');
    const newer = view.click('sync');
    assert.equal(view.requests.length, 2, 'a new administrator must not wait for the old action');
    const owner = view.actions.busy;
    view.requests[0].complete(response(status, status === 200 ? { added: 1, removed: 0, skipped: 0 } : { error: 'Old failure' }));
    await older;
    assert.equal(view.actions.busy, owner);
    assert.equal(view.element('#btnRefreshSubs').disabled, true);
    assert.equal(view.button('sync').disabled, true);
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.effects, []);
    view.requests[1].complete(response(200, { added: 2, removed: 0, skipped: 0 }));
    await newer;
    assert.equal(Boolean(view.actions.busy), false);
    assert.equal(view.element('#btnRefreshSubs').disabled, false);
    assert.equal(view.messages.length, 1);
    assert.deepEqual(view.effects, ['nodes', 'countries', 'preview', 'summary']);
    assert.equal(view.requests[2].path, '/api/subs');
    view.requests[2].complete(response(200, { subs: [source('source-b')] }));
    await flush();
  });
}

test('a current source edit posts its confirmed name and URL, then refreshes the list', async () => {
  const view = fixture();
  const editing = view.click('editsub');
  view.prompts[0].resolve('Updated name');
  await flush();
  view.prompts[1].resolve('https://synthetic.example.invalid/current');
  await flush();
  assert.equal(view.requests[0].path, '/api/subs/update');
  assert.deepEqual(JSON.parse(view.requests[0].options.body), {
    id: 'source-a', name: 'Updated name', url: 'https://synthetic.example.invalid/current',
  });
  view.requests[0].complete(response(200, { ok: true }));
  await editing;
  assert.equal(view.messages.length, 1);
  assert.deepEqual(view.effects, ['summary']);
  view.requests[1].complete(response(200, { subs: [source('source-a')] }));
  await flush();
  assert.equal(view.renders.length, 1);
});

for (const action of ['editsub', 'delsub']) {
  for (const replyBeforeCancel of [false, true]) {
    test(`canceling ${action} resumes its invalidated source read (reply before cancel: ${replyBeforeCancel})`, async () => {
      const view = fixture();
      const reading = view.actions.loadSubs();
      const acting = view.click(action);
      if (replyBeforeCancel) {
        view.requests[0].complete(response(200, { subs: [source('stale')] }));
        assert.equal(await reading, false);
      }
      if (action === 'editsub') view.prompts[0].resolve(null);
      else view.confirmations[0].resolve(false);
      await acting;
      assert.deepEqual(view.requests.map(request => request.path), ['/api/subs', '/api/subs']);
      if (!replyBeforeCancel) {
        view.requests[0].complete(response(200, { subs: [source('stale')] }));
        assert.equal(await reading, false);
      }
      view.requests[1].complete(response(200, { subs: [source('fresh')] }));
      await flush();
      assert.equal(view.actions.loaded, true);
      assert.equal(view.actions.failed, false);
      assert.equal(view.state.subs[0].id, 'fresh');
      assert.equal(view.renders.length, 1);
    });
  }
}

for (const action of ['editsub', 'delsub']) {
  test(`a manual source refresh unlocks after a canceled ${action}`, async () => {
    const view = fixture();
    const refreshing = view.refresh();
    const acting = view.click(action);
    assert.equal(view.element('#btnRefreshSubs').disabled, true);
    if (action === 'editsub') view.prompts[0].resolve(null);
    else view.confirmations[0].resolve(false);
    await acting;
    assert.equal(view.element('#btnRefreshSubs').disabled, true, 'an active refresh keeps ownership of its button');
    assert.equal(view.requests.length, 2, 'the invalidated refresh is followed by a fresh source read');
    view.requests[0].complete(response(200, { subs: [source('stale')] }));
    await refreshing;
    assert.equal(view.element('#btnRefreshSubs').disabled, false);
    view.requests[1].complete(response(200, { subs: [source('fresh')] }));
    await flush();
    assert.equal(view.element('#btnRefreshSubs').disabled, false);
    assert.equal(view.state.subs[0].id, 'fresh');
  });

  test(`a completed source refresh remains disabled until the canceled ${action} releases it`, async () => {
    const view = fixture();
    const refreshing = view.refresh();
    const acting = view.click(action);
    view.requests[0].complete(response(200, { subs: [source('stale')] }));
    await refreshing;
    assert.equal(view.element('#btnRefreshSubs').disabled, true);
    if (action === 'editsub') view.prompts[0].resolve(null);
    else view.confirmations[0].resolve(false);
    await acting;
    assert.equal(view.element('#btnRefreshSubs').disabled, false);
    assert.equal(view.requests.length, 2, 'the invalidated refresh is followed by a fresh source read');
    view.requests[1].complete(response(200, { subs: [source('fresh')] }));
    await flush();
    assert.equal(view.state.subs[0].id, 'fresh');
  });
}

test('a read requested during a canceled source edit is resumed and reports a real read failure', async () => {
  const view = fixture(), acting = view.click('editsub');
  assert.equal(await view.actions.loadSubs(), false);
  assert.equal(view.requests.length, 0);
  view.prompts[0].resolve(null);
  await acting;
  assert.equal(view.requests.length, 1);
  view.requests[0].complete(response(503, { error: 'Source read failed' }));
  await flush();
  assert.equal(view.actions.loaded, false);
  assert.equal(view.actions.failed, true);
});

test('canceling a source edit without a pending read does not invent a refresh', async () => {
  const view = fixture(), acting = view.click('editsub');
  view.prompts[0].resolve(null);
  await acting;
  assert.equal(view.requests.length, 0);
});

test('an expired action does not block the next session from reading its saved sources', async () => {
  const view = fixture();
  const editing = view.click('editsub');
  view.enterSession();
  const reading = view.actions.loadSubs(true);
  assert.equal(view.requests.length, 1);
  view.requests[0].complete(response(200, { subs: [source('source-b')] }));
  assert.equal(await reading, true);
  view.prompts[0].resolve(null);
  await editing;
  assert.equal(view.renders.length, 1);
});

test('a concurrent 401 cannot render a saved-source response after session cleanup', async () => {
  const view = fixture();
  const reading = view.actions.loadSubs(true);
  const expiring = view.actions.api('/api/me');
  view.requests[0].complete(response(200, { subs: [source('source-a')] }));
  view.requests[1].complete(response(401, { auth: true, error: 'Synthetic expiry' }));
  const results = await Promise.allSettled([reading, expiring]);
  assert.equal(results[1].status, 'rejected');
  assert.equal(view.actions.epoch, 1);
  assert.equal(view.state.subs.length, 0);
  assert.equal(view.renders.length, 0);
  assert.deepEqual(view.messages, []);
});

for (const action of ['refresh', 'sync']) {
  test(`an old source refresh cannot unlock the next administrator's ${action}`, async () => {
    const view = fixture();
    const older = view.refresh();
    view.enterSession();
    const newer = action === 'refresh' ? view.refresh() : view.click('sync');
    assert.equal(view.requests.length, 2);
    assert.equal(view.element('#btnRefreshSubs').disabled, true);
    view.requests[0].complete(response(200, { subs: [source('source-a')] }));
    await older;
    assert.equal(view.element('#btnRefreshSubs').disabled, true,
      'the previous session refresh must leave the new operation disabled');
    if (action === 'refresh') assert.equal(view.element('#btnRefreshSubs').busy, true);
    assert.equal(view.renders.length, 0);
    assert.deepEqual(view.messages, []);
    view.requests[1].complete(response(200, action === 'refresh'
      ? { subs: [source('source-b')] } : { added: 2, removed: 0, skipped: 0 }));
    await newer;
    assert.equal(view.element('#btnRefreshSubs').disabled, false,
      'the current operation must release the refresh button normally');
    assert.equal(view.element('#btnRefreshSubs').busy, false);
    if (action === 'sync') {
      view.requests[2].complete(response(200, { subs: [source('source-b')] }));
      await flush();
    }
    assert.equal(view.renders.length, 1);
    assert.equal(view.state.subs[0].id, 'source-b');
  });
}
