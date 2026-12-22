import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing ${startMarker}`);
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

test('clear-all availability uses inventory totals when the active node filter is empty', () => {
  const hasAnyNode = runInNewContext(section('function hasAnyNode()', 'function renderNodeSummary(') + ';hasAnyNode', {
    state: { nodeTotal: 0, summary: { total: 3 }, nodes: [] },
  }) as () => boolean;
  assert.equal(hasAnyNode(), true);
});

for (const selector of ['#btnClearAll', '#btnWipe']) {
  test(`${selector} still offers inventory-wide confirmation when the filtered result is empty`, async () => {
    const view = fixture();
    Object.assign(view.state, { nodeTotal: 0, summary: { total: 3 }, nodes: [] });
    const pending = view.click(selector);
    assert.equal(view.dialogs.length, 1);
    view.dialogs[0].resolve(false);
    await pending;
    assert.equal(view.requests.length, 0);
    assert.deepEqual(view.messages, []);
  });
}

function fixture(pauseSummary = false) {
  const elements = new Map<string, any>(), handlers = new Map<string, (event?: any) => Promise<void>>();
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', hidden: true, disabled: false, textContent: '', innerHTML: '',
      id: selector.slice(1), attributes: new Map<string, string>(),
      setAttribute(name: string, value: string) { this.attributes.set(name, value); },
      removeAttribute(name: string) { this.attributes.delete(name); },
      addEventListener(type: string, handler: any) { handlers.set(selector + ':' + type, handler); },
    });
    return elements.get(selector);
  };
  element('#authMask').hidden = true;
  const node = { id: 'node-a', name: 'Synthetic node', disabled: false, pinned: false };
  const state = { me: { id: 'admin-a', authenticated: true, role: 'admin' }, selected: new Set(['node-a']),
    nodes: [node], tokens: [], subs: [], users: [], countries: [], summary: null, runtime: null, settings: null, page: 'nodes' };
  const requests: Array<{ path: string; options: any; complete: (reply: ReturnType<typeof response>) => void }> = [];
  const dialogs: Array<ReturnType<typeof deferred<any>>> = [];
  const summaryWait = deferred<void>();
  const messages: string[] = [], effects: string[] = [], renders: any[] = [];
  let rowButton: any = null;
  let timer = 0;
  const timers = new Map<number, { handler: () => Promise<void>; delay: number }>();
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('function post(path, body) {', 'function toast(')}
    ${section('function hasAnyNode()', 'function renderNodeSummary(')}
    ${section("$('#nodeList').addEventListener('click'", "$('#nodeList').addEventListener('change'")}
    ${section('let detailNodeId = null;', 'async function openDetail(nodeId) {')}
    ${section("for (const [selector, action] of [['#detailSaveGroup'", "\n$('#detailClose').addEventListener")}
    ${section("$('#btnTestSelected').addEventListener", '/* 排序 */')}
    ${section("$('#btnWipe').addEventListener", '/* 备份恢复 */')}
    ${section('async function requestNodeTest(', 'async function runTestAll() {')}
    ${section('async function runTestAll() {', '/* ---------------- 导入 ---------------- */')}
    return { api, expire: showAuthMask, runTestAll, ensureCheckPolling, pollChecks,
      setDetail(id) { detailNodeId = id; detailRequest++; }, closeDetail,
      get polling() { return checkPolling; }, get busy() { return !!checkPollBusy; } };
  })()`, {
    state, $: element, $$: () => [], window: {}, AbortSignal, document: { hidden: false },
    fetch: (path: string, options: any) => new Promise(complete => requests.push({ path, options, complete })),
    isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    confirmModal: () => { const pending = deferred<boolean>(); dialogs.push(pending); return pending.promise; },
    promptModal: () => { const pending = deferred<string | null>(); dialogs.push(pending); return pending.promise; },
    btnBusy: (button: any, busy: boolean) => {
      button.disabled = busy;
      if (busy) button.setAttribute?.('aria-busy', 'true');
      else button.removeAttribute?.('aria-busy');
    },
    toast: (message: string) => messages.push(message),
    loadNodes: async () => { effects.push('nodes'); }, loadCountries: () => effects.push('countries'),
    refreshSummary: async () => { effects.push('summary'); if (pauseSummary) await summaryWait.promise; },
    refreshPreview: () => effects.push('preview'),
    startCheckPolling: () => { effects.push('poll'); state.runtime = { ...(state.runtime || {}), checking: true }; },
    renderRuntime: (runtime: any) => { renders.push(runtime); state.runtime = runtime; },
    sortedNodes: () => state.nodes,
    setTimeout(handler: () => Promise<void>, delay: number) { timers.set(++timer, { handler, delay }); return timer; },
    clearTimeout(id: number) { timers.delete(id); }, summaryFetchedAt: 0, nodesFetchedAt: 0,
    closeDetail() {}, closeDialogFocus() {}, resetScheduleForm() {}, setNodeFilters() {},
    clearSortedNodeCache() {}, applyRole() {}, renderAuthMode() {}, iconHTML: () => '',
  });
  return { actions, state, requests, dialogs, messages, effects, renders, timers, element, summaryWait,
    poll() {
      const next = [...timers.entries()].find(([, timer]) => timer.delay === 50 || timer.delay === 5000);
      assert.ok(next, 'poll timer must be scheduled');
      timers.delete(next[0]);
      return next[1].handler();
    },
    click(selector: string) { return handlers.get(selector + ':click')!({ currentTarget: element(selector) }); },
    row(kind: 'rename' | 'delete' | 'toggle' | 'test') {
      const attribute = { rename: 'rename', delete: 'del', toggle: 'toggle', test: 'test' }[kind];
      const button = rowButton = { dataset: { [attribute]: 'node-a' }, disabled: false,
        attributes: new Map<string, string>(), setAttribute(name: string, value: string) { this.attributes.set(name, value); },
        removeAttribute(name: string) { this.attributes.delete(name); } };
      return this.clickRow(kind, button);
    },
    clickRow(kind: 'rename' | 'delete' | 'toggle' | 'test', button = rowButton) {
      const attribute = { rename: 'rename', delete: 'del', toggle: 'toggle', test: 'test' }[kind];
      return handlers.get('#nodeList:click')!({ target: {
        closest: (query: string) => query === `[data-${attribute}]` ? button : null,
      } });
    },
    get rowButton() { return rowButton; },
    enterSession() {
      actions.expire();
      state.me = { id: 'admin-b', authenticated: true, role: 'admin' };
      state.nodes = [node]; state.selected = new Set(['node-a']);
      element('#authMask').hidden = true;
    },
  };
}

for (const kind of ['rename', 'delete', 'selected', 'clear'] as const) {
  test(`${kind} node confirmation cannot submit under a different account`, async () => {
    const view = fixture();
    const pending = kind === 'selected' ? view.click('#btnDelSelected') : kind === 'clear'
      ? view.click('#btnClearAll') : view.row(kind);
    view.dialogs[0].resolve(kind === 'rename' ? 'New node name' : true);
    view.enterSession();
    await flush();
    view.requests[0]?.complete(response(200, { ok: true, deleted: 1 }));
    await pending;
    assert.equal(view.requests.length, 0);
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.effects, []);
  });
}

test('bulk deletion posts the captured confirmed selection instead of a later selection', async () => {
  const view = fixture();
  const pending = view.click('#btnDelSelected');
  view.state.selected = new Set(['different-node']);
  view.dialogs[0].resolve(true);
  await flush();
  const ids = JSON.parse(view.requests[0].options.body).ids;
  view.requests[0].complete(response(200, { ok: true, deleted: 1 }));
  await pending;
  assert.deepEqual(ids, ['node-a']);
  assert.deepEqual([...view.state.selected], ['different-node'], 'a later selection is preserved');
});

test('single-node probing suppresses duplicate clicks and unlocks after a current failure', async () => {
  const view = fixture();
  const pending = view.row('test');
  const button = view.rowButton;
  const duplicate = view.clickRow('test', button);
  await flush();
  assert.equal(view.requests.length, 1);
  assert.equal(button.disabled, true);
  assert.equal(button.attributes.get('aria-busy'), 'true');
  view.requests[0].complete(response(500, { error: 'probe failed' }));
  await Promise.all([pending, duplicate]);
  assert.equal(button.disabled, false);
  assert.equal(button.attributes.has('aria-busy'), false);
  assert.deepEqual(view.messages, ['probe failed']);
});

test('single-node probing clears request busy after success but stays disabled during polling', async () => {
  const view = fixture();
  const pending = view.row('test');
  const button = view.rowButton;
  await flush();
  view.requests[0].complete(response(200, { ok: true }));
  await pending;
  assert.equal(view.requests.length, 1);
  assert.equal(button.disabled, true);
  assert.equal(button.attributes.has('aria-busy'), false);
  assert.equal(view.state.runtime?.checking, true);
  assert.deepEqual(view.messages, ['测活任务已开始，正在检测节点…']);
  await view.clickRow('test', button);
  assert.equal(view.requests.length, 1);
});

for (const selector of ['#btnTestSelected', '#btnTestVisible', '#btnTestAll', '#btnQuickTest']) {
  test(`${selector} suppresses duplicate probe submissions while the request is pending`, async () => {
    const view = fixture();
    const first = view.click(selector);
    const duplicate = view.click(selector);
    await flush();
    if (selector === '#btnTestSelected') {
      assert.equal(view.dialogs.length, 1);
      view.dialogs[0].resolve(true);
      await flush();
    }
    assert.equal(view.requests.length, 1);
    assert.equal(view.state.nodeTestEpoch, 0);
    view.requests[0].complete(response(500, { error: 'probe failed' }));
    await Promise.all([first, duplicate]);
    assert.equal(view.requests.length, 1);
    assert.equal(view.state.nodeTestEpoch, null);
    assert.deepEqual(view.messages, ['probe failed']);
    const retry = view.click(selector);
    await flush();
    if (selector === '#btnTestSelected') {
      assert.equal(view.dialogs.length, 2);
      view.dialogs[1].resolve(true);
      await flush();
    }
    assert.equal(view.requests.length, 2);
    view.requests[1].complete(response(500, { error: 'probe failed again' }));
    await retry;
    assert.equal(view.state.nodeTestEpoch, null);
    assert.deepEqual(view.messages, ['probe failed', 'probe failed again']);
  });
}

for (const kind of ['rename', 'delete', 'toggle', 'test', 'selected-test', 'visible-test', 'all-test', 'pin', 'clear', 'wipe'] as const) {
  test(`${kind} completion cannot mutate another session after concurrent 401 cleanup`, async () => {
    const view = fixture();
    const pending = kind === 'all-test' ? view.actions.runTestAll() : kind === 'selected-test'
      ? view.click('#btnTestSelected') : kind === 'visible-test' ? view.click('#btnTestVisible')
      : kind === 'pin' ? view.click('#btnPinSelected') : kind === 'clear' ? view.click('#btnClearAll')
        : kind === 'wipe' ? view.click('#btnWipe') : view.row(kind);
    if (view.dialogs[0]) {
      view.dialogs[0].resolve(kind === 'rename' ? 'New node name' : true);
      await flush();
    }
    const expiring = view.actions.api('/api/settings');
    view.requests[0].complete(response(200, { ok: true, updated: 1, deleted: 1 }));
    view.requests[1].complete(response(401, { auth: true, error: 'Expired session' }));
    await Promise.allSettled([pending, expiring]);
    assert.equal(view.state.me.authenticated, false);
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.effects, []);
    assert.equal(view.renders.length, 0);
    assert.equal(view.actions.polling, false);
  });
}

test('detail pin rejects duplicate clicks while its captured request is pending', async () => {
  const view = fixture();
  view.actions.setDetail('node-a');
  const first = view.click('#detailTogglePin');
  const duplicate = view.click('#detailTogglePin');
  await flush();
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].path, '/api/nodes/toggle-pin');
  assert.equal(view.element('#detailTogglePin').disabled, true);
  view.requests[0].complete(response(200, { pinned: true }));
  await Promise.all([first, duplicate]);
  assert.deepEqual(view.effects, ['nodes', 'preview']);
});

test('detail group save blocks repeated saves and pinning until failure unlocks both actions', async () => {
  const view = fixture();
  view.actions.setDetail('node-a');
  view.element('#detailGroup').value = 'first';
  const saving = view.click('#detailSaveGroup');
  view.element('#detailGroup').value = 'second';
  await view.click('#detailSaveGroup');
  await view.click('#detailTogglePin');
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].path, '/api/nodes/set-group');
  assert.deepEqual(JSON.parse(view.requests[0].options.body), { id: 'node-a', group: 'first' });
  for (const selector of ['#detailSaveGroup', '#detailTogglePin']) assert.equal(view.element(selector).disabled, true);
  view.requests[0].complete(response(500, { error: 'save failed' }));
  await saving;
  for (const selector of ['#detailSaveGroup', '#detailTogglePin']) assert.equal(view.element(selector).disabled, false);
  const retry = view.click('#detailSaveGroup');
  view.requests[1].complete(response(200, { ok: true }));
  await retry;
  assert.deepEqual(view.messages, ['save failed', '分组已保存']);
  assert.deepEqual(view.effects, ['countries', 'summary', 'nodes', 'preview']);
});

for (const staleFailure of [false, true]) {
  test(`a stale group ${staleFailure ? 'failure' : 'success'} cannot affect a newly opened detail action`, async () => {
    const view = fixture();
    view.actions.setDetail('node-a');
    const older = view.click('#detailSaveGroup');
    view.actions.closeDetail();
    view.actions.setDetail('node-b');
    const newer = view.click('#detailSaveGroup');
    view.requests[0].complete(response(staleFailure ? 500 : 200, staleFailure ? { error: 'old save failed' } : { ok: true }));
    await older;
    for (const selector of ['#detailSaveGroup', '#detailTogglePin']) assert.equal(view.element(selector).disabled, true);
    assert.deepEqual(view.messages, staleFailure ? [] : ['分组已保存']);
    assert.deepEqual(view.effects, staleFailure ? [] : ['countries', 'summary', 'nodes', 'preview']);
    view.requests[1].complete(response(200, { ok: true }));
    await newer;
    assert.deepEqual(view.messages, staleFailure ? ['分组已保存'] : ['分组已保存', '分组已保存']);
  });
}

test('old detail pin completion cannot unlock or report over a newly opened detail', async () => {
  const view = fixture();
  view.actions.setDetail('node-a');
  const older = view.click('#detailTogglePin');
  await flush();
  view.actions.closeDetail();
  view.actions.setDetail('node-b');
  const newer = view.click('#detailTogglePin');
  await flush();
  assert.equal(view.requests.length, 2);
  view.requests[0].complete(response(200, { pinned: true }));
  await older;
  assert.equal(view.element('#detailTogglePin').disabled, true);
  assert.deepEqual(view.messages, []);
  assert.deepEqual(view.effects, []);
  view.requests[1].complete(response(200, { pinned: false }));
  await newer;
  assert.deepEqual(view.effects, ['nodes', 'preview']);
});

test('detail pin completion from a previous account cannot affect the reauthenticated detail', async () => {
  const view = fixture();
  view.actions.setDetail('node-a');
  const older = view.click('#detailTogglePin');
  await flush();
  view.actions.expire();
  view.enterSession();
  view.actions.setDetail('node-a');
  const newer = view.click('#detailTogglePin');
  await flush();
  view.requests[0].complete(response(200, { pinned: true }));
  await older;
  assert.equal(view.element('#detailTogglePin').disabled, true);
  assert.deepEqual(view.messages, []);
  assert.deepEqual(view.effects, []);
  view.requests[1].complete(response(200, { pinned: false }));
  await newer;
  assert.deepEqual(view.effects, ['nodes', 'preview']);
});

test('an old runtime poll cannot overwrite a new session or release its poll request', async () => {
  const view = fixture();
  view.actions.ensureCheckPolling();
  const older = view.poll();
  view.enterSession();
  view.actions.ensureCheckPolling();
  const newer = view.poll();
  assert.equal(view.requests.length, 2, 'new session must not wait on an old request');
  view.requests[0].complete(response(200, { runtime: { checking: false } }));
  await older;
  assert.equal(view.actions.busy, true, 'old finally cannot release the new poll');
  assert.equal(view.renders.length, 0);
  assert.deepEqual(view.messages, []);
  view.requests[1].complete(response(200, { runtime: { checking: true } }));
  await newer;
  assert.equal(view.renders.length, 1);
  assert.equal(view.actions.busy, false);
  assert.equal([...view.timers.values()].filter(timer => timer.delay === 5000).length, 1);
});

test('a poll cannot publish runtime after its HTTP 200 passes alongside a session-expiring 401', async () => {
  const view = fixture();
  view.actions.ensureCheckPolling();
  const poll = view.poll(), expiring = view.actions.api('/api/settings');
  view.requests[0].complete(response(200, { runtime: { checking: true } }));
  view.requests[1].complete(response(401, { auth: true, error: 'Expired session' }));
  await Promise.allSettled([poll, expiring]);
  assert.equal(view.state.runtime, null);
  assert.equal(view.renders.length, 0);
  assert.equal(view.timers.size, 0);
});

test('a finished poll stops after an awaited refresh changes the login session', async () => {
  const view = fixture(true);
  view.actions.ensureCheckPolling();
  const pending = view.poll();
  view.requests[0].complete(response(200, { runtime: {
    checking: false, last_summary: { alive: 1, dead: 0, skipped: 0 },
  } }));
  await flush();
  assert.deepEqual(view.effects, ['summary']);
  view.actions.expire();
  view.summaryWait.resolve();
  await pending;
  assert.equal(view.state.me.authenticated, false);
  assert.deepEqual(view.effects, ['summary']);
  assert.deepEqual(view.messages, []);
  assert.equal(view.timers.size, 0);
});

test('a completed poll cannot announce completion or release a newer round in the same session', async () => {
  const view = fixture(true);
  view.actions.ensureCheckPolling();
  const older = view.poll();
  view.requests[0].complete(response(200, { runtime: {
    checking: false, last_summary: { alive: 1, dead: 0, skipped: 0 },
  } }));
  await flush();
  assert.deepEqual(view.effects, ['summary']);
  view.actions.ensureCheckPolling();
  const newer = view.poll();
  view.summaryWait.resolve();
  await older;
  assert.deepEqual(view.messages, []);
  assert.deepEqual(view.effects, ['summary']);
  assert.equal(view.actions.busy, true);
  view.requests[1].complete(response(200, { runtime: { checking: true } }));
  await newer;
  assert.equal(view.actions.polling, true);
  assert.equal([...view.timers.values()].filter(timer => timer.delay === 5000).length, 1);
});
