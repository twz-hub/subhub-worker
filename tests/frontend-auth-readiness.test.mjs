import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const readinessSource = readFileSync(new URL('../static/auth-readiness.js', import.meta.url), 'utf8');
const authUxSource = readFileSync(new URL('../static/auth-ux.js', import.meta.url), 'utf8');
const loadMe = section(app, 'async function loadMe() {', '\nfunction applyRole() {');
const init = section(app, 'async function init() {', '\nwindow.SubHubSubscriptionAccess?.bind');

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker), end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return source.slice(start, end);
}

function readinessFixture({ online = true, onRetry = () => {}, now = () => 1000, setTimeout, clearTimeout, autoLoadScripts = true, deferredAssets, installReadiness = true } = {}) {
  const listeners = new Map();
  const document = { body: { dataset: {}, attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } }, activeElement: null };
  const appendedScripts = [];
  const scripts = [];
  const makeElement = id => ({
    id, hidden: false, disabled: false, textContent: '', attributes: {}, dataset: {}, handlers: {}, isConnected: true,
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    removeEventListener(type) { delete this.handlers[type]; },
    focus() { document.activeElement = this; },
  });
  const elements = new Map(['panelTopbar', 'panelShell', 'authBootPanel', 'authBootTitle', 'authBootMessage', 'authBootElapsed',
    'authBootNetwork', 'authBootRetry', 'btnTheme'].map(id => [id, makeElement(id)]));
  document.getElementById = id => elements.get(id) || null;
  document.createElement = tag => { const element = { tagName: tag.toUpperCase(), src: '', onload: null, onerror: null }; scripts.push(element); return element; };
  document.head = { appendChild(script) { appendedScripts.push(script.src); if (autoLoadScripts) script.onload?.(); } };
  const browser = {
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const storage = new Map();
  const localStorage = { getItem: key => storage.has(key) ? storage.get(key) : null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
  let sessionRequest = null;
  const schedule = setTimeout || globalThis.setTimeout;
  const cancel = clearTimeout || globalThis.clearTimeout;
  const sessionBoundary = {
    check: () => true,
    ready() {
      if (sessionRequest) return sessionRequest;
      sessionRequest = new Promise(resolve => {
        const script = document.createElement('script');
        script.src = '/mobile-ux.js';
        let timer;
        const finish = () => {
          if (timer !== undefined) cancel(timer);
          resolve(true);
        };
        script.onload = finish;
        script.onerror = finish;
        if (typeof schedule === 'function') timer = schedule(finish, 5000);
        document.head.appendChild(script);
      });
      return sessionRequest;
    },
  };
  const context = { document, window: browser, navigator: { onLine: online }, localStorage, setTimeout, clearTimeout, Date: { now }, SubHubPanelDeferredAssets: deferredAssets,
    SubHubSessionBoundary: sessionBoundary,
    SubHubPanelApp: { init: onRetry } };
  if (installReadiness) runInNewContext(readinessSource, context);
  const controller = context.SubHubAuth;
  return { controller, context, document, elements, listeners, appendedScripts, scripts };
}

function appFixture(response, { installReadiness = true, installFallback = false, deferredAssets } = {}) {
  let appActions;
  const view = readinessFixture({ onRetry: () => appActions?.init(), installReadiness, deferredAssets });
  const panelAssets = deferredAssets ? { ...deferredAssets, loadAsset: deferredAssets.loadAsset || (async () => true) } : { loadAsset: async () => true };
  const authMask = { hidden: true };
  const state = { me: { id: '', authenticated: false, username: '', role: 'user' } };
  const controls = new Map([['#authMask', authMask]]);
  const context = {
    state, document: view.document, SubHubAuth: view.controller, SubHubPanelDeferredAssets: panelAssets,
    SubHubSessionBoundary: view.context.SubHubSessionBoundary,
    SubHubPanelSession: { ready: async () => true },
    $: selector => controls.get(selector) || { hidden: false },
    $$: () => [], api: async () => response(), applyTheme() {}, flagSVG() { return ''; },
    applyRole() {}, goto() {}, pageFromLocation: () => 'my-subscription', isAdmin: () => false,
    closeDialogFocus(mask) { mask.hidden = true; },
  };
  Object.assign(context, { window: view.context.window, navigator: view.context.navigator, localStorage: view.context.localStorage,
    SubHubPanelApp: { init: () => appActions?.init() } });
  if (installFallback) {
    runInNewContext(authUxSource, context);
  }
  const actions = runInNewContext(`(() => {
    let authEpoch = 0;
    function showAuthMask() { authEpoch++; SubHubAuth.unauthenticated(); authMask.hidden = false; }
    const authMask = $('#authMask');
    ${loadMe}
    ${init}
    return { init, state, getAuthEpoch: () => authEpoch };
  })()`, context);
  appActions = actions;
  return { ...view, ...actions, controller: context.SubHubAuth, authMask };
}

test('the static first paint keeps the protected shell hidden behind a neutral status', () => {
  assert.match(html, /<body data-auth-state="checking">/);
  assert.match(html, /<header class="topbar" id="panelTopbar" hidden>/);
  assert.match(html, /<main class="container" id="panelShell" hidden>/);
  assert.match(html, /<section class="auth-boot-panel" id="authBootPanel"/);
  assert.match(html, /id="authBootMessage" role="status" aria-live="polite"/);
  assert.match(html, /id="authBootElapsed" aria-live="off" hidden/);
  assert.match(html, /<button class="btn btn-primary auth-boot-retry" id="authBootRetry" type="button" hidden>/);
  assert.match(html, /<script defer src="\/auth-readiness\.js"><\/script>/);
  assert.doesNotMatch(html, /<script defer src="\/mobile-ux\.js"><\/script>/);
  const style = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
  assert.match(style, /body\[data-auth-state="unauthenticated"\] > :not\(#authMask\)/);
  assert.match(style, /\.auth-boot-panel\[data-phase="checking"\] \.auth-boot-mark/);
});

test('the readiness gate exposes the shell only in the authenticated phase', async () => {
  const view = readinessFixture();
  const { controller, elements, document } = view;
  assert.equal(document.body.dataset.authState, 'checking');
  assert.equal(elements.get('authBootPanel').dataset.phase, 'checking');
  assert.equal(elements.get('panelTopbar').hidden, true);
  assert.equal(elements.get('panelShell').hidden, true);
  assert.equal(elements.get('authBootPanel').hidden, false);
  assert.equal(elements.get('authBootMessage').textContent, '正在安全检查登录状态…');
  assert.equal(elements.get('authBootPanel').attributes['aria-busy'], 'true');

  controller.unavailable();
  assert.equal(document.body.dataset.authState, 'unavailable');
  assert.equal(elements.get('authBootPanel').dataset.phase, 'unavailable');
  assert.equal(elements.get('authBootTitle').textContent, '暂时无法连接');
  assert.equal(elements.get('authBootRetry').hidden, false);
  assert.equal(elements.get('panelShell').hidden, true);

  controller.unauthenticated();
  assert.equal(document.body.dataset.authState, 'unauthenticated');
  assert.equal(elements.get('authBootPanel').hidden, true);
  assert.equal(elements.get('panelTopbar').hidden, true);
  assert.equal(elements.get('panelShell').hidden, true);

  await controller.authenticated();
  assert.equal(document.body.dataset.authState, 'authenticated');
  assert.equal(elements.get('authBootPanel').hidden, true);
  assert.equal(elements.get('panelTopbar').hidden, false);
  assert.equal(elements.get('panelShell').hidden, false);
  assert.deepEqual(view.appendedScripts, ['/mobile-ux.js']);
});

test('retry is single-flight and preserves the authorized result', async () => {
  let completeRetry, attempts = 0, controller;
  const view = readinessFixture({ onRetry: () => {
    attempts++;
    return new Promise(resolve => { completeRetry = () => { controller.authenticated().then(resolve); }; });
  } });
  controller = view.controller;
  controller.unavailable();

  const pending = controller.retry();
  assert.equal(attempts, 1);
  assert.equal(controller.snapshot().phase, 'checking');
  assert.equal(view.document.activeElement, view.elements.get('authBootTitle'));
  assert.equal(await controller.retry(), false);
  completeRetry();
  assert.equal(await pending, true);
  assert.equal(controller.snapshot().phase, 'authenticated');
  assert.equal(view.elements.get('panelShell').hidden, false);
  assert.equal(view.elements.get('authBootRetry').disabled, true);
});

test('offline state blocks retry until connectivity returns without auto-submitting', async () => {
  let attempts = 0;
  const view = readinessFixture({ online: false, onRetry: async () => { attempts++; } });
  const retry = view.elements.get('authBootRetry');
  view.controller.unavailable();
  assert.equal(retry.disabled, true);
  assert.match(view.elements.get('authBootNetwork').textContent, /离线/);
  assert.equal(await view.controller.retry(), false);
  assert.equal(attempts, 0);

  view.listeners.get('online')();
  assert.equal(retry.disabled, false);
  assert.match(view.elements.get('authBootNetwork').textContent, /已联网/);
  assert.equal(attempts, 0, 'online only enables an explicit retry');
  view.listeners.get('offline')();
  assert.equal(retry.disabled, true);
});

test('connectivity wording does not infer session validity and retry exposes its next step', async () => {
  let finishRetry;
  const view = readinessFixture({ onRetry: () => new Promise(resolve => { finishRetry = resolve; }) });
  const { controller, elements, listeners } = view;
  const retry = elements.get('authBootRetry');

  controller.unavailable();
  assert.match(elements.get('authBootNetwork').textContent, /不代表会话失效/);
  assert.equal(retry.attributes['aria-describedby'], 'authBootMessage authBootNetwork');

  const pending = controller.retry();
  assert.equal(controller.snapshot().phase, 'checking');
  assert.match(elements.get('authBootMessage').textContent, /手动重查（1 次）/);
  assert.match(elements.get('authBootMessage').textContent, /不会重发密码/);
  assert.equal(retry.attributes['aria-describedby'], 'authBootMessage');
  listeners.get('offline')();
  assert.equal(controller.snapshot().online, false);
  assert.match(elements.get('authBootMessage').textContent, /不会重发密码/);

  finishRetry();
  assert.equal(await pending, false);
  assert.equal(controller.snapshot().phase, 'unavailable');
  assert.equal(retry.textContent, '重新检查（手动 1 次）');
});

test('failed retry returns focus to its control and keeps the shell concealed', async () => {
  const view = readinessFixture({ onRetry: async () => { throw new Error('private transport detail'); } });
  view.controller.unavailable();
  assert.equal(await view.controller.retry(), false);
  assert.equal(view.controller.snapshot().phase, 'unavailable');
  assert.equal(view.document.activeElement, view.elements.get('authBootRetry'));
  assert.equal(view.elements.get('authBootMessage').textContent.includes('private'), false);
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('slow checks explain the wait without revealing the protected shell', () => {
  let currentTime = 0, delayedCheck;
  const view = readinessFixture({
    now: () => currentTime,
    setTimeout(callback, delay) { assert.equal(delay, 8000); delayedCheck = callback; return 1; },
    clearTimeout() {},
  });
  currentTime = 9000;
  delayedCheck();
  assert.match(view.elements.get('authBootMessage').textContent, /已等待 9 秒/);
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('failed retries preserve a bounded, non-sensitive attempt count and elapsed hint', async () => {
  let currentTime = 1000;
  const view = readinessFixture({ now: () => currentTime, onRetry: async () => { currentTime += 2400; throw new Error('secret'); } });
  view.controller.unavailable();
  await view.controller.retry();
  assert.equal(view.elements.get('authBootRetry').textContent, '重新检查（手动 1 次）');
  assert.match(view.elements.get('authBootElapsed').textContent, /本次检查耗时 2 秒/);
  assert.doesNotMatch(view.elements.get('authBootElapsed').textContent, /secret/);
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('a check that starts at the zero clock still reports its elapsed time', async () => {
  let currentTime = 0;
  const view = readinessFixture({
    now: () => currentTime,
    onRetry: async () => { currentTime = 1200; throw new Error('private'); },
  });
  view.controller.unavailable();
  await view.controller.retry();
  assert.match(view.elements.get('authBootElapsed').textContent, /本次检查耗时 1 秒/);
  assert.doesNotMatch(view.elements.get('authBootElapsed').textContent, /private/);
});

test('startup reveals the shell only after /api/me confirms an authenticated session', async () => {
  const authorized = appFixture(async () => ({ id: 'owner', authenticated: true, username: 'owner', role: 'user' }));
  await authorized.init();
  assert.equal(authorized.document.body.dataset.authState, 'authenticated');
  assert.equal(authorized.elements.get('panelTopbar').hidden, false);
  assert.equal(authorized.elements.get('panelShell').hidden, false);

  const unauthenticated = appFixture(async () => ({ id: '', authenticated: false, role: 'user', setup_required: false }));
  await unauthenticated.init();
  assert.equal(unauthenticated.document.body.dataset.authState, 'unauthenticated');
  assert.equal(unauthenticated.authMask.hidden, false);
  assert.equal(unauthenticated.elements.get('panelTopbar').hidden, true);
  assert.equal(unauthenticated.elements.get('panelShell').hidden, true);
});

test('an obsolete authenticated enhancement load cannot reopen a signed-out shell', async () => {
  const view = readinessFixture({ autoLoadScripts: false });
  const pending = view.controller.authenticated();
  assert.equal(view.elements.get('panelShell').hidden, true);
  assert.deepEqual(view.appendedScripts, ['/mobile-ux.js']);

  view.controller.unauthenticated();
  view.scripts[0].onload();

  assert.equal(await pending, false);
  assert.equal(view.controller.snapshot().phase, 'unauthenticated');
  assert.equal(view.elements.get('panelTopbar').hidden, true);
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('a pending mobile enhancement cannot block an authenticated shell indefinitely', async () => {
  const timers = new Map();
  let nextTimer = 0;
  const view = readinessFixture({
    autoLoadScripts: false,
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  const pending = view.controller.authenticated();
  const assetTimer = [...timers.values()].find(timer => timer.delay === 5000);
  assert.ok(assetTimer, 'the optional asset wait has a bounded timeout');
  assetTimer.callback();

  assert.equal(await pending, true);
  assert.equal(view.controller.snapshot().phase, 'authenticated');
  assert.equal(view.elements.get('panelShell').hidden, false);
  assert.equal(view.appendedScripts.length, 1, 'a timed-out script is not duplicated while it may still load');

  view.controller.unauthenticated();
  view.scripts[0].onload();
  assert.equal(view.controller.snapshot().phase, 'unauthenticated');
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('signing out resets deferred asset triggers', () => {
  let resets = 0;
  const view = readinessFixture({ deferredAssets: { reset() { resets++; } } });
  view.controller.unauthenticated();
  assert.equal(resets, 1);
});

test('mobile enhancement load errors do not block reveal and shared loads stay single-flight', async () => {
  const failed = readinessFixture({ autoLoadScripts: false });
  const failedReveal = failed.controller.authenticated();
  failed.scripts[0].onerror();
  assert.equal(await failedReveal, true);
  assert.equal(failed.controller.snapshot().phase, 'authenticated');
  assert.equal(failed.elements.get('panelShell').hidden, false);

  const shared = readinessFixture({ autoLoadScripts: false });
  const earlierReveal = shared.controller.authenticated();
  const latestReveal = shared.controller.authenticated();
  assert.equal(shared.appendedScripts.length, 1);
  shared.scripts[0].onload();
  assert.equal(await earlierReveal, false, 'a superseded phase generation does not publish readiness');
  assert.equal(await latestReveal, true);
  assert.equal(shared.controller.snapshot().phase, 'authenticated');
  assert.equal(shared.elements.get('panelShell').hidden, false);
});

test('startup network errors offer explicit recheck instead of revealing a skeleton', async () => {
  const view = appFixture(async () => { throw new Error('offline'); });
  await view.init();
  assert.equal(view.controller.snapshot().phase, 'unavailable');
  assert.equal(view.elements.get('authBootRetry').hidden, false);
  assert.equal(view.elements.get('panelTopbar').hidden, true);
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('auth UX keeps the first paint gated and recoverable when readiness fails to load', async () => {
  const authorized = appFixture(async () => ({ id: 'owner', authenticated: true, username: 'owner', role: 'user' }),
    { installReadiness: false, installFallback: true });
  await authorized.init();
  assert.equal(authorized.document.body.dataset.authState, 'authenticated');
  assert.equal(authorized.elements.get('panelTopbar').hidden, false);
  assert.equal(authorized.elements.get('panelShell').hidden, false);
  const unauthenticated = appFixture(async () => ({ id: '', authenticated: false, role: 'user', setup_required: false }),
    { installReadiness: false, installFallback: true });
  await unauthenticated.init();
  assert.equal(unauthenticated.document.body.dataset.authState, 'unauthenticated');
  assert.equal(unauthenticated.elements.get('panelTopbar').hidden, true);
  assert.equal(unauthenticated.elements.get('panelShell').hidden, true);

  const unavailable = appFixture(async () => { throw Object.assign(new Error('network detail'), { status: 503 }); },
    { installReadiness: false, installFallback: true });
  await unavailable.init();
  assert.equal(unavailable.document.body.dataset.authState, 'unavailable');
  assert.equal(unavailable.elements.get('authBootRetry').hidden, false);
  assert.equal(unavailable.elements.get('panelTopbar').hidden, true);
  assert.equal(unavailable.elements.get('panelShell').hidden, true);

  let checks = 0;
  const retry = appFixture(async () => {
    if (++checks === 1) throw new Error('offline');
    return { id: 'owner', authenticated: true, username: 'owner', role: 'user' };
  }, { installReadiness: false, installFallback: true });
  await retry.init();
  assert.equal(await retry.controller.retry(), true);
  assert.equal(retry.document.body.dataset.authState, 'authenticated');
  assert.equal(retry.elements.get('panelShell').hidden, false);
  assert.equal(retry.document.activeElement, retry.elements.get('btnTheme'));
});

test('fallback auth controller resets deferred triggers on sign-out', async () => {
  let resets = 0;
  const view = appFixture(async () => ({ id: 'owner', authenticated: true, username: 'owner', role: 'user' }),
    { installReadiness: false, installFallback: true, deferredAssets: { reset() { resets++; } } });
  await view.init();
  view.controller.unauthenticated();
  assert.equal(resets, 1);
});

test('fallback retry does not focus protected controls after an unauthenticated result', async () => {
  let attempts = 0;
  const view = appFixture(async () => {
    if (++attempts === 1) throw new Error('offline');
    return { id: '', authenticated: false, role: 'user', setup_required: false };
  }, { installReadiness: false, installFallback: true });
  await view.init();
  view.document.activeElement = { id: 'authUsername' };
  assert.equal(await view.controller.retry(), false);
  assert.notEqual(view.document.activeElement, view.elements.get('btnTheme'));
  assert.equal(view.elements.get('panelShell').hidden, true);
});

test('a missing readiness controller cannot throw or reveal the protected shell', async () => {
  const unavailable = appFixture(async () => { throw new Error('private transport detail'); },
    { installReadiness: false });
  unavailable.elements.get('panelTopbar').hidden = true;
  unavailable.elements.get('panelShell').hidden = true;
  await assert.doesNotReject(unavailable.init());
  assert.equal(unavailable.elements.get('panelTopbar').hidden, true);
  assert.equal(unavailable.elements.get('panelShell').hidden, true);
});

test('startup failures distinguish network, timeout and service states without exposing errors or auto-retrying', async () => {
  const failures = [
    { message: '网络错误：offline', title: '暂时无法连接' },
    { message: '请求超时（30 秒）', title: '检查超时' },
    { status: 503, title: '服务暂不可用' },
  ];
  for (const failure of failures) {
    let calls = 0;
    const view = appFixture(async () => {
      calls++;
      throw Object.assign(new Error('private upstream response'), failure);
    });
    await view.init();
    assert.equal(calls, 1, 'startup does not retry automatically');
    assert.equal(view.elements.get('authBootTitle').textContent, failure.title);
    assert.match(view.elements.get('authBootNetwork').textContent, /已联网但服务未响应/);
    assert.match(view.elements.get('authBootMessage').textContent, /无法确认登录状态/);
    assert.doesNotMatch(view.elements.get('authBootMessage').textContent, /private upstream/);
    assert.doesNotMatch(view.elements.get('authBootNetwork').textContent, /private upstream/);
    assert.equal(view.elements.get('authBootRetry').hidden, false);
    assert.equal(view.elements.get('authBootRetry').attributes['aria-describedby'], 'authBootMessage authBootNetwork');
    assert.equal(view.elements.get('panelTopbar').hidden, true);
    assert.equal(view.elements.get('panelShell').hidden, true);
  }
});
