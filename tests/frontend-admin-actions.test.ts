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

function fixture() {
  const elements = new Map<string, any>(), handlers = new Map<string, (event?: any) => Promise<void>>();
  function element(selector: string) {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', hidden: true, disabled: false, textContent: '', innerHTML: '',
      addEventListener(type: string, handler: any) { handlers.set(selector + ':' + type, handler); },
    });
    return elements.get(selector);
  }
  element('#authMask').hidden = true;
  const state = { me: { id: 'admin-a', authenticated: true, role: 'admin' }, selected: new Set(),
    nodes: [], tokens: [{ id: 'token-a', remark: 'Synthetic token' }], subs: [],
    users: [{ id: 'user-a', username: 'synthetic-user' }], countries: [], summary: null, runtime: null, settings: null };
  const requests: Array<{ path: string; options: any; complete: (reply: ReturnType<typeof response>) => void }> = [];
  const dialogs: Array<ReturnType<typeof deferred<any>>> = [];
  const messages: string[] = [], effects: string[] = [];
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('function post(path, body) {', 'function toast(')}
    ${section("$('#backupList').addEventListener", "$('#setAutoSync').addEventListener")}
    ${section("$('#btnCreateToken').addEventListener", '/* ---------------- 设置 ---------------- */')}
    ${section("$('#btnCreateUser').addEventListener", '/* ---------------- 启动 ---------------- */')}
    return { api, expire: showAuthMask };
  })()`, {
    state, $: element, $$: () => [], window: {}, AbortSignal,
    fetch: (path: string, options: any) => new Promise(complete => requests.push({ path, options, complete })),
    isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    confirmModal: () => { const pending = deferred<boolean>(); dialogs.push(pending); return pending.promise; },
    promptModal: () => { const pending = deferred<string | null>(); dialogs.push(pending); return pending.promise; },
    btnBusy: (button: any, busy: boolean) => { button.disabled = busy; },
    toast: (message: string) => messages.push(message),
    loadTokens: () => effects.push('tokens'), refreshSummary: () => effects.push('summary'),
    loadUsers: () => effects.push('users'), loadSettings: () => effects.push('settings'),
    openBackupManager: () => effects.push('backups'),
    setTimeout() {}, stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {},
    resetScheduleForm() {}, setNodeFilters() {}, clearSortedNodeCache() {}, applyRole() {}, renderAuthMode() {}, iconHTML: () => '',
  });
  return { actions, state, requests, dialogs, messages, effects, element,
    click(selector: string) { return handlers.get(selector + ':click')!(); },
    row(kind: 'token' | 'backup' | 'delete-user' | 'password') {
      const [selector, attribute, value] = {
        token: ['#tokenList', 'deltoken', 'token-a'], backup: ['#backupList', 'delbackup', 'synthetic.json'],
        'delete-user': ['#userList', 'deluser', 'user-a'], password: ['#userList', 'resetpwd', 'user-a'],
      }[kind];
      const button = { dataset: { [attribute]: value }, disabled: false };
      const event = { target: { closest: (query: string) => query === `[data-${attribute}]` ? button : null } };
      return handlers.get(selector + ':click')!(event);
    },
    enterSession() {
      actions.expire();
      state.me = { id: 'admin-b', authenticated: true, role: 'admin' };
      element('#authMask').hidden = true;
    },
  };
}

for (const kind of ['token', 'backup', 'delete-user', 'password'] as const) {
  test(`${kind} confirmation cannot submit under another administrator session`, async () => {
    const view = fixture();
    const pending = view.row(kind);
    view.dialogs[0].resolve(kind === 'password' ? 'new-synthetic-password' : true);
    view.enterSession();
    await flush();
    view.requests[0]?.complete(response(200, { ok: true }));
    await pending;
    assert.equal(view.requests.length, 0, 'confirmation belongs to its original session');
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.effects, []);
  });

  for (const status of [200, 503]) {
    test(`${kind} HTTP ${status} cannot apply old feedback after switching accounts`, async () => {
      const view = fixture();
      const pending = view.row(kind);
      view.dialogs[0].resolve(kind === 'password' ? 'new-synthetic-password' : true);
      await flush();
      assert.equal(view.requests.length, 1);
      view.enterSession();
      view.requests[0].complete(response(status, status === 200 ? { ok: true } : { error: 'Old failure' }));
      await pending;
      assert.deepEqual(view.messages, []);
      assert.deepEqual(view.effects, []);
    });
  }
}

for (const [selector, field, path] of [
  ['#btnCreateToken', '#tokenRemark', '/api/tokens/create'],
  ['#btnCreateUser', '#newUsername', '/api/users/create'],
] as const) {
  function fill(view: ReturnType<typeof fixture>, value: string) {
    view.element(field).value = value;
    view.element('#newUserPwd').value = 'synthetic-password-long-enough';
    view.element('#newUserRole').value = 'user';
  }

  test(`${path} does not submit for an ordinary account`, async () => {
    const view = fixture();
    fill(view, 'synthetic-user');
    view.state.me.role = 'user';
    const pending = view.click(selector);
    await flush();
    view.requests[0]?.complete(response(200, { ok: true }));
    await pending;
    assert.equal(view.requests.length, 0);
  });

  test(`${path} suppresses duplicate clicks and preserves input edited while saving`, async () => {
    const view = fixture();
    fill(view, 'first-value');
    const pending = view.click(selector), duplicate = view.click(selector);
    await flush();
    const count = view.requests.length;
    fill(view, 'next-value');
    for (const request of view.requests) request.complete(response(200, { ok: true }));
    await Promise.all([pending, duplicate]);
    assert.equal(count, 1, 'only one in-flight creation is permitted');
    assert.equal(view.element(field).value, 'next-value');
    assert.equal(view.element(selector).disabled, false);
    assert.equal(view.messages.length, 1);
  });

  test(`${path} cleanup releases its control for a new login without old completion interference`, async () => {
    const view = fixture();
    fill(view, 'old-value');
    const older = view.click(selector);
    assert.equal(view.element(selector).disabled, true);
    view.enterSession();
    const released = !view.element(selector).disabled;
    // Continue even on the old baseline so the failure cannot leave a pending promise.
    view.element(selector).disabled = false;
    fill(view, 'current-value');
    const newer = view.click(selector);
    view.requests[0].complete(response(200, { ok: true }));
    await older;
    assert.equal(released, true, 'logout must release persistent creation controls');
    assert.equal(view.element(selector).disabled, true, 'old finally cannot enable a new request');
    assert.equal(view.element(field).value, 'current-value');
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.effects, []);
    view.requests[1].complete(response(200, { ok: true }));
    await newer;
    assert.equal(view.element(selector).disabled, false);
    assert.equal(view.messages.length, 1);
  });

  test(`${path} cannot resume between an HTTP 200 and concurrent 401 cleanup`, async () => {
    const view = fixture();
    fill(view, 'old-value');
    const saving = view.click(selector), expiring = view.actions.api('/api/settings');
    view.requests[0].complete(response(200, { ok: true }));
    view.requests[1].complete(response(401, { auth: true, error: 'Expired session' }));
    await Promise.allSettled([saving, expiring]);
    assert.equal(view.state.me.authenticated, false);
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.effects, []);
  });
}
