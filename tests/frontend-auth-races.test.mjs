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
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', hidden: true, disabled: false, textContent: '' });
    return elements.get(selector);
  };
  const state = { authMode: 'login' };
  let initCalls = 0;
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, setupRequired = true, authMaskCalls = 0;
    function showAuthMask(setup = false) {
      authMaskCalls++;
      authEpoch++;
      setupRequired = setup;
      $('#authMask').hidden = false;
    }
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('async function tryLogin() {', "$('#authGo').addEventListener")}
    return { api, tryLogin, get epoch() { return authEpoch; }, get authMaskCalls() { return authMaskCalls; } };
  })()`, {
    state, $: element, fetch: fetcher, AbortSignal,
    btnBusy() {}, setAuthPasswordVisible() {}, renderAuthMode() {},
    closeDialogFocus(mask) { mask.hidden = true; },
    toast() {}, init: async () => { initCalls++; },
  });
  return { actions, element, get initCalls() { return initCalls; } };
}

test('an old startup 401 cannot invalidate an in-flight successful setup', async () => {
  const staleResponse = deferred(), setupResponse = deferred(), setupStarted = deferred();
  const view = fixture(path => {
    if (path === '/api/me') return staleResponse.promise;
    if (path === '/api/setup') {
      setupStarted.resolve();
      return setupResponse.promise;
    }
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
  assert.equal(view.actions.authMaskCalls, 0);
  assert.equal(view.initCalls, 1);
});
