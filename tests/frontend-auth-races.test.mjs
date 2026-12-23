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

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

function fixture(fetcher) {
  const handlers = new Map();
  const elements = new Map([
    ['#authGo', { disabled: false, textContent: '创建并登录' }],
    ['#authUsername', { value: 'synthetic-admin' }],
    ['#authPassword', { value: 'synthetic-password-long-enough' }],
    ['#authSetupToken', { value: 'synthetic-setup-token' }],
    ['#authErr', { hidden: true, textContent: '' }],
    ['#authModeLogin', { disabled: false }],
    ['#authModeRegister', { disabled: false }],
    ['#authNotice', { hidden: true, textContent: '' }],
    ['#authMask', { hidden: false }],
    ['#authConfirmPassword', { value: '' }],
  ]);
  for (const [selector, item] of elements) item.addEventListener = (type, handler) => handlers.set(selector + ':' + type, handler);
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', hidden: true, disabled: false, textContent: '', addEventListener(type, handler) { handlers.set(selector + ':' + type, handler); } });
    return elements.get(selector);
  };
  const state = { authMode: 'login', me: { authenticated: false } };
  let initCalls = 0;
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, setupRequired = true, authMaskCalls = 0, logoutPending = null;
    function showAuthMask(setup = false) {
      authMaskCalls++;
      authEpoch++;
      setupRequired = setup;
      state.me.authenticated = false;
      $('#authMask').hidden = false;
    }
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('function post(path, body) {', 'function toast(')}
    ${section('async function tryLogin() {', "$('#authGo').addEventListener")}
    ${section("$('#topLogout').addEventListener", '\nlet userLoadRequest')}
    return { api, tryLogin, logout: () => handlers.get('#topLogout:click')(), setLogoutPending(value) { logoutPending = value; },
      get epoch() { return authEpoch; }, get authMaskCalls() { return authMaskCalls; } };
  })()`, {
    state, handlers, $: element, fetch: fetcher, AbortSignal, stopCheckPolling() {}, location: { reload() {} },
    SubHubSessionBoundary: { beginLogin: () => 'session', complete: owner => owner + '-next', check: () => true, capture: () => 'session', changesCookie: () => false },
    btnBusy(button, busy) { button.disabled = busy; }, setAuthPasswordVisible() {}, renderAuthMode() {},
    closeDialogFocus(mask) { mask.hidden = true; },
    toast() {}, init: async () => { initCalls++; state.me.authenticated = true; },
  });
  return { actions, element, state, get initCalls() { return initCalls; } };
}

test('an old startup 401 cannot invalidate an in-flight successful setup', async () => {
  const staleResponse = deferred(), setupResponse = deferred(), setupStarted = deferred();
  const logoutResponse = deferred(), logoutStarted = deferred();
  const view = fixture(path => {
    if (path === '/api/me') return staleResponse.promise;
    if (path === '/api/setup') {
      setupStarted.resolve();
      return setupResponse.promise;
    }
    if (path === '/api/logout') { logoutStarted.resolve(); return logoutResponse.promise; }
    throw new Error('Unexpected synthetic request');
  });

  const startup = view.actions.api('/api/me').then(() => null, error => error);
  const setup = view.actions.tryLogin();
  await setupStarted.promise;
  staleResponse.resolve(response(401, { auth: true, setup_required: true, error: 'Synthetic stale session' }));

  const staleError = await startup;
  assert.match(staleError.message, /登录状态已变更/);
  assert.equal(view.actions.authMaskCalls, 0);
  assert.equal(view.element('#authMask').hidden, false);

  setupResponse.resolve(response(200, { ok: true, username: 'synthetic-admin', role: 'admin' }));
  await setup;
  assert.equal(view.element('#authMask').hidden, true);
  assert.equal(view.element('#authGo').disabled, false, 'successful login must release the shared logout control');
  assert.equal(view.actions.authMaskCalls, 0);
  assert.equal(view.initCalls, 1);
  const logout = view.actions.logout();
  await logoutStarted.promise;
  assert.equal(view.element('#authGo').disabled, true);
  logoutResponse.resolve(response(200, { ok: true }));
  await logout;
  assert.equal(view.state.me.authenticated, false);
});

test('login submission stays blocked while logout busy state is active', async () => {
  let requests = 0;
  const view = fixture(() => {
    requests++;
    throw new Error('login must not start while logout is pending');
  });
  view.element('#authGo').disabled = true;
  await view.actions.tryLogin();
  assert.equal(requests, 0);
  assert.equal(view.element('#authGo').disabled, true, 'busy state keeps submit disabled');
});

test('a delayed logout cannot reload over a newly started session', async () => {
  const logoutSource = section("$('#topLogout').addEventListener", '\nlet userLoadRequest');
  const loginSource = section('async function tryLogin()', "\n$('#authGo').addEventListener");
  let finishLogout;
  let reloads = 0;
  let loginRequests = 0;
  const handlers = new Map();
  const state = { me: { authenticated: true } };
  const elements = new Map([
    ['#authGo', { disabled: false, setAttribute() {}, removeAttribute() {} }],
    ['#authModeLogin', { disabled: false }], ['#authModeRegister', { disabled: false }],
    ['#authNotice', { hidden: true, textContent: '' }],
    ['#authUsername', { value: 'next-account' }], ['#authPassword', { value: 'synthetic-password' }],
    ['#authConfirmPassword', { value: '' }], ['#authErr', { hidden: true, textContent: '' }],
  ]);
  const view = runInNewContext(`(() => {
    let authEpoch = 0, setupRequired = false, logoutPending = null;
    ${loginSource}
    ${logoutSource}
    return {
      click: () => handlers.get('click')(),
      submit: tryLogin,
      enterNewSession: () => { authEpoch++; state.me.authenticated = true; },
    };
  })()`, {
    state,
    $: selector => selector === '#topLogout' ? {
      addEventListener(type, handler) { handlers.set(type, handler); },
    } : elements.get(selector),
    handlers,
    btnBusy(button, busy) { button.disabled = busy; },
    post: () => new Promise((resolve, reject) => { finishLogout = { resolve, reject }; }),
    showAuthMask: () => { state.me.authenticated = false; },
    stopCheckPolling() {},
    location: { reload() { reloads++; } },
    fetch: () => { loginRequests++; return Promise.reject(new Error('unexpected login')); },
    AbortSignal: { timeout() { return {}; } },
  });

  const pending = view.click();
  await view.submit();
  assert.equal(loginRequests, 0, 'the login guard must not submit during logout');
  view.enterNewSession();
  finishLogout.resolve({ ok: true });
  await pending;
  assert.equal(reloads, 0);

  const failedHandlers = new Map();
  const failedState = { me: { authenticated: true } };
  const failed = runInNewContext(`(() => {
    let authEpoch = 0, setupRequired = false, logoutPending = null;
    ${loginSource}
    ${logoutSource}
    return { click: () => handlers.get('click')(), submit: tryLogin };
  })()`, {
    state: failedState,
    $: selector => selector === '#topLogout' ? {
      addEventListener(type, handler) { failedHandlers.set(type, handler); },
    } : elements.get(selector),
    handlers: failedHandlers,
    btnBusy(button, busy) { button.disabled = busy; },
    post: () => new Promise((resolve, reject) => { failedLogout = { resolve, reject }; }),
    showAuthMask: () => { failedState.me.authenticated = false; },
    stopCheckPolling() {}, location: { reload() { reloads++; } },
    fetch: () => Promise.reject(new Error('unexpected login')), AbortSignal: { timeout() { return {}; } },
  });
  let failedLogout;
  elements.get('#authGo').disabled = false;
  const failedPending = failed.click();
  assert.equal(elements.get('#authGo').disabled, true);
  failedLogout.reject(new Error('network down'));
  await failedPending;
  assert.equal(elements.get('#authGo').disabled, false);
  assert.match(elements.get('#authNotice').textContent, /退出请求未完成/);
});
