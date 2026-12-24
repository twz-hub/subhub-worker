import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/auth-ux.js', import.meta.url), 'utf8');
const panelSessionSource = readFileSync(new URL('../static/panel-session.js', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const readinessSource = readFileSync(new URL('../static/auth-readiness.js', import.meta.url), 'utf8');
const deferredSource = readFileSync(new URL('../static/panel-deferred-assets.js', import.meta.url), 'utf8');
const subscriptionAccessSource = readFileSync(new URL('../static/subscription-access.js', import.meta.url), 'utf8');
const key = 'subhub_session_boundary';
const flush = () => new Promise(resolve => setImmediate(resolve));

function appSection(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return appSource.slice(start, end);
}

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => typeof body === 'function' ? body() : body };
}

function sharedBrowserState() {
  return { values: new Map([[key, 'session-a']]), cookie: 'account-a', requests: [], handler: null };
}

function browserFixture(shared = sharedBrowserState(), { autoLoadSession = true, page = 'panel' } = {}) {
  const elements = new Map();
  const scripts = [];
  const timers = new Map();
  const messages = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  let timerSequence = 0;
  const document = { hidden: false, activeElement: null };
  const element = selector => {
    if (!elements.has(selector)) {
      const attributes = new Map();
      const classes = new Set();
      elements.set(selector, {
        value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, isConnected: true,
        dataset: {}, listeners: new Map(),
        classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
        addEventListener(type, listener) { this.listeners.set(type, listener); },
        removeEventListener(type) { this.listeners.delete(type); },
        setAttribute(name, value) { attributes.set(name, String(value)); },
        getAttribute: name => attributes.get(name) ?? null,
        removeAttribute(name) { attributes.delete(name); delete this[name]; },
        focus() { document.activeElement = this; },
      });
    }
    return elements.get(selector);
  };
  document.body = element('body');
  document.getElementById = id => element('#' + id);
  document.querySelector = () => null;
  document.addEventListener = (type, listener) => documentListeners.set(type, listener);
  document.createElement = tag => ({
    tagName: tag, dataset: {}, isConnected: false,
    remove() { this.isConnected = false; },
  });
  let context;
  const completeSessionScript = script => {
    runInNewContext(panelSessionSource, context);
    script.onload?.();
  };
  document.head = { appendChild(script) {
    scripts.push(script);
    script.isConnected = true;
    if (script.src === '/panel-session.js' && autoLoadSession) queueMicrotask(() => completeSessionScript(script));
    return script;
  } };
  const state = { authMode: 'login', me: { id: '', authenticated: false, username: '', role: 'user' } };
  context = {
    document, state, $: element, navigator: { onLine: true }, AbortSignal, AbortController, URLSearchParams,
    location: { origin: 'https://panel.example.invalid' },
    localStorage: {
      getItem: name => shared.values.get(name) ?? null,
      setItem: (name, value) => shared.values.set(name, String(value)),
      removeItem: name => shared.values.delete(name),
    },
    setTimeout(callback, delay) { const timer = ++timerSequence; timers.set(timer, { callback, delay }); return timer; },
    clearTimeout: timer => timers.delete(timer),
    addEventListener: (type, listener) => windowListeners.set(type, listener),
    removeEventListener: type => windowListeners.delete(type),
    SubHubMobileUX: { sync() {} },
    btnBusy(button, busy) { button.disabled = busy; },
    setAuthPasswordVisible() {}, renderAuthMode() {}, applyRole() {},
    closeDialogFocus(mask) { mask.hidden = true; },
    toast: message => messages.push(message),
    async fetch(path, options = {}) {
      const body = options.body ? JSON.parse(options.body) : null;
      const request = { page, path, body, cookie: shared.cookie };
      shared.requests.push(request);
      let result = shared.handler?.(request);
      if (result === undefined) {
        if (path === '/api/me') result = response(200, { id: shared.cookie, username: shared.cookie, authenticated: !!shared.cookie, role: 'user' });
        else if (path === '/api/my/subscription') result = response(200, { subscription: { status: 'none' } });
        else if (path === '/api/my/subscription/request') result = response(200, { subscription: { status: 'pending', request_note: body.note } });
        else if (path === '/api/register') result = response(202, { ok: true, message: '注册请求已处理，请使用所填账号登录。' });
        else if (path === '/api/login' || path === '/api/setup') result = response(200, { ok: true, username: body.username, role: 'user' });
        else if (path === '/api/logout') result = response(200, { ok: true });
        else throw new Error('Unexpected synthetic request: ' + path);
      }
      const received = await result;
      if (received.ok && (path === '/api/login' || path === '/api/setup')) shared.cookie = body.username;
      if (received.ok && path === '/api/logout') shared.cookie = '';
      return received;
    },
  };
  context.window = context;
  runInNewContext(deferredSource, context);
  runInNewContext(readinessSource, context);
  runInNewContext(source, context);
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, setupRequired = false, masks = 0, initCalls = 0;
    function showAuthMask() {
      masks++;
      authEpoch++;
      state.me = { id: '', authenticated: false, username: '', role: 'user' };
      globalThis.SubHubAuth.unauthenticated();
      globalThis.SubHubSubscriptionAccess?.clear();
      $('#authGo').disabled = false;
      $('#authMask').hidden = false;
    }
    globalThis.showAuthMask = showAuthMask;
    ${appSection('async function api(path, opts) {', 'let setupRequired = false;')}
    ${appSection('function post(path, body) {', '\nfunction toast(')}
    ${appSection('function isAdmin() {', '\nfunction applyRole() {')}
    ${appSection('async function tryLogin() {', "\n$('#authGo').addEventListener")}
    async function init() { initCalls++; return loadMe(); }
    return { api, post, loadMe, isAdmin, tryLogin, init,
      get epoch() { return authEpoch; }, get masks() { return masks; }, get initCalls() { return initCalls; } };
  })()`, context);
  context.SubHubPanelApp = { init: actions.init };
  runInNewContext(subscriptionAccessSource, context);
  const access = context.SubHubSubscriptionAccess;
  access.bind({
    $: element, api: actions.api, post: actions.post,
    getSession: () => ({ epoch: actions.epoch, authenticated: state.me.authenticated, admin: state.me.role === 'admin' }),
    esc: value => String(value ?? ''), iconHTML: () => '', toast: message => messages.push(message),
    confirmModal: async () => false, promptModal: async () => null, copyText: async () => false,
  });
  return {
    actions, context, shared, state, access, element, scripts, timers, messages,
    completeSessionScript: index => completeSessionScript(scripts[index]),
    submit: () => element('#mySubscriptionForm').listeners.get('submit')({ preventDefault() {} }),
    login(username) {
      element('#authUsername').value = username;
      element('#authPassword').value = 'synthetic-password-long-enough';
      return actions.tryLogin();
    },
    register(username) {
      state.authMode = 'register';
      element('#authUsername').value = username;
      element('#authPassword').value = 'synthetic-password-long-enough';
      element('#authConfirmPassword').value = 'synthetic-password-long-enough';
      return actions.tryLogin();
    },
  };
}

function fixture({ failingStorage = false } = {}) {
  const values = new Map();
  const localStorage = failingStorage
    ? { getItem() { throw new Error('storage blocked'); }, setItem() { throw new Error('storage blocked'); }, removeItem() {} }
    : { getItem: name => values.has(name) ? values.get(name) : null, setItem: (name, value) => values.set(name, String(value)), removeItem: name => values.delete(name) };
  let masks = 0;
  const context = {
    localStorage,
    showAuthMask: () => { masks++; },
    document: { getElementById: () => null },
    setTimeout,
    clearTimeout,
  };
  runInNewContext(source, context);
  runInNewContext(panelSessionSource, context);
  return { context, boundary: context.SubHubSessionBoundary, values, get masks() { return masks; } };
}

function pending() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function copyFixture(writeText) {
  const view = fixture();
  const toasts = [];
  let fallbackCalls = 0;
  const button = {
    isConnected: true, disabled: false, innerHTML: '复制', copied: false,
    classList: { add() { button.copied = true; }, remove() {}, contains() { return false; } },
    setAttribute() {}, removeAttribute() {},
  };
  const document = {
    body: { appendChild() {} },
    createElement() { fallbackCalls++; return { value: '', select() {}, remove() {} }; },
    execCommand() { fallbackCalls++; return true; },
  };
  const actions = runInNewContext(`(() => {
    let authEpoch = 0;
    const feedback = new WeakMap();
    const buttonFeedback = btn => feedback.get(btn) || (feedback.set(btn, { request: 0, busy: false, timer: null, original: null }), feedback.get(btn));
    const resetButtonFeedback = () => {};
    const saveButtonFeedback = () => {};
    const buttonFeedbackLabel = () => '';
    const iconHTML = () => '';
    const toast = message => globalThis.__toasts.push(message);
    ${appSource.slice(appSource.indexOf('async function copyText(text, btn) {'), appSource.indexOf('\nfunction downloadPanelText', appSource.indexOf('async function copyText(text, btn) {')))}
    return { copyText };
  })()`, {
    ...view.context, document, navigator: { clipboard: { writeText } }, __toasts: toasts,
    setTimeout() { return 1; }, clearTimeout() {},
  });
  return { ...view, actions, button, toasts, get fallbackCalls() { return fallbackCalls; } };
}

test('failed login transactions do not publish a cross-tab marker', () => {
  const view = fixture();
  const owner = view.boundary.begin();
  assert.equal(view.values.has(key), false);
  assert.equal(view.boundary.complete(owner, false), owner);
  assert.equal(view.values.has(key), false);
  assert.equal(view.boundary.check(owner), true);
  assert.equal(view.masks, 0);
});

test('successful commit publishes a marker and stale success cannot reopen the old page', () => {
  const view = fixture();
  const owner = view.boundary.begin();
  const committed = view.boundary.complete(owner, true);
  assert.equal(typeof committed, 'string');
  assert.notEqual(view.values.get(key), null);
  view.values.set(key, 'another-tab');
  assert.equal(view.boundary.check(committed), false);
  const stale = view.boundary.complete(committed, true);
  assert.equal(stale, null);
  assert.equal(view.boundary.check(committed), false);
  assert.ok(view.masks >= 1);
});

test('a changed shared marker can be adopted only by an explicit new login attempt', () => {
  const view = fixture();
  const owner = view.boundary.begin();
  view.values.set(key, 'another-tab');
  assert.equal(view.boundary.check(owner), false);
  const loginOwner = view.boundary.beginLogin();
  assert.equal(loginOwner, 'another-tab');
  assert.equal(view.boundary.complete(loginOwner, true), view.values.get(key));
  assert.equal(view.boundary.check(), true);
  assert.equal(view.masks, 1);
});

test('cookie-changing current-session revocation is covered by the shared boundary', () => {
  const view = fixture();
  assert.equal(view.boundary.changesCookie('/api/me/sessions/revoke'), true);
  assert.equal(view.boundary.changesCookie('/api/me/sessions/revoke-all'), true);
  assert.equal(view.boundary.changesCookie('/api/me/sessions'), false);
});

test('the shared fetch boundary blocks stale API sends and stale completions', async () => {
  const response = pending();
  const values = new Map([[key, 'session-a']]);
  let calls = 0;
  const context = {
    document: { addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: name => values.has(name) ? values.get(name) : null, setItem: (name, value) => values.set(name, String(value)), removeItem: name => values.delete(name) },
    fetch() { calls++; return response.promise; },
  };
  runInNewContext(panelSessionSource, context);
  const request = context.fetch('/api/my/subscription/request', {});
  values.set(key, 'session-b');
  response.resolve({ ok: true });
  await assert.rejects(request, /登录状态已变更/);
  assert.equal(calls, 1);

  values.set(key, 'session-c');
  await assert.rejects(context.fetch('/api/my/subscription/request', {}), /登录状态(?:已变更|无法同步)/);
  assert.equal(calls, 1);
});

test('storage failure fails closed before protected requests can proceed', () => {
  const view = fixture({ failingStorage: true });
  assert.equal(view.boundary.check(), false);
  assert.throws(() => view.boundary.begin(), /登录状态无法同步/);
});

test('stale clipboard responses cannot run fallback or publish feedback', async () => {
  const fallback = copyFixture(() => Promise.reject(new Error('clipboard unavailable')));
  fallback.values.set(key, 'another-tab');
  assert.equal(await fallback.actions.copyText('secret', fallback.button), false);
  assert.equal(fallback.fallbackCalls, 0);
  assert.deepEqual(fallback.toasts, []);

  const result = pending();
  const success = copyFixture(() => result.promise);
  const copy = success.actions.copyText('secret', success.button);
  success.values.set(key, 'another-tab');
  result.resolve();
  assert.equal(await copy, true);
  assert.equal(success.button.copied, false);
  assert.deepEqual(success.toasts, []);
});

test('fallback readiness cannot reopen the shell after sign-out', async () => {
  const ids = ['panelTopbar', 'panelShell', 'authBootPanel', 'authBootTitle', 'authBootRetry'];
  const elements = new Map(ids.map(id => [id, {
    hidden: id !== 'authBootPanel',
    setAttribute() {}, addEventListener() {}, focus() {},
  }]));
  const context = {
    document: { body: { dataset: {} }, getElementById: id => elements.get(id) || null },
    window: {},
    localStorage: { getItem: () => 'session-a', setItem() {}, removeItem() {} },
  };
  runInNewContext(source, context);
  const gate = pending();
  context.SubHubSessionBoundary = { ready: () => gate.promise };
  const ready = context.SubHubAuth.ready();
  context.SubHubAuth.unauthenticated();
  gate.resolve(true);
  assert.equal(await ready, false);
  assert.equal(context.document.body.dataset.authState, 'unauthenticated');
  assert.equal(elements.get('panelTopbar').hidden, true);
  assert.equal(elements.get('panelShell').hidden, true);
});

test('fallback readiness stays closed when the shared session listener has not been installed', async () => {
  const ids = ['panelTopbar', 'panelShell', 'authBootPanel', 'authBootTitle', 'authBootRetry'];
  const elements = new Map(ids.map(id => [id, {
    hidden: id !== 'authBootPanel',
    setAttribute() {}, addEventListener() {}, focus() {},
  }]));
  const context = {
    document: { body: { dataset: {} }, getElementById: id => elements.get(id) || null },
    window: {},
  };
  let loads = 0;
  context.SubHubPanelDeferredAssets = { async loadAsset() { loads++; return true; } };
  runInNewContext(source, context);
  assert.equal(await context.SubHubAuth.ready(), false);
  assert.equal(loads, 0);
  assert.equal(elements.get('panelTopbar').hidden, true);
  assert.equal(elements.get('panelShell').hidden, true);
});

test('cold startup installs the deferred session boundary before the real account request', async () => {
  const view = browserFixture(undefined, { autoLoadSession: false });
  const startup = view.actions.loadMe();
  assert.equal(view.scripts.length, 1);
  assert.equal(view.scripts[0].src, '/panel-session.js');
  assert.equal(view.shared.requests.length, 0);
  assert.equal(view.element('#panelShell').hidden, true);
  view.completeSessionScript(0);
  assert.equal(await startup, true);
  assert.equal(view.shared.requests[0].path, '/api/me');
  assert.equal(view.state.me.id, 'account-a');
  assert.equal(view.element('#panelShell').hidden, false);
});

test('a failed session write probe with readable storage cannot enable administrator reads before retry', async () => {
  const view = browserFixture();
  view.shared.handler = request => request.path === '/api/me'
    ? response(200, { authenticated: true, id: 'admin-a', role: 'admin' }) : undefined;
  const applied = [];
  view.context.applyRole = () => applied.push(view.state.me.id);
  const write = view.context.localStorage.setItem;
  view.context.localStorage.setItem = () => { throw new Error('quota exceeded'); };

  assert.equal(await view.actions.loadMe(), false);
  assert.equal(view.context.SubHubAuth.snapshot().phase, 'unavailable');
  assert.equal(view.element('#panelShell').hidden, true);
  assert.equal(view.actions.isAdmin(), false);
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.state.me.id, '');
  assert.deepEqual(applied, []);

  view.context.localStorage.setItem = write;
  assert.equal(await view.context.SubHubAuth.retry(), true);
  assert.equal(view.actions.isAdmin(), true);
  assert.deepEqual(applied, ['admin-a']);
  assert.deepEqual(view.shared.requests.map(request => request.path), ['/api/me', '/api/me']);
});

test('personal subscription reads stay closed while session readiness is pending', async () => {
  const view = browserFixture();
  delete view.context.SubHubMobileUX;
  const startup = view.actions.loadMe();
  await flush();
  const mobile = view.scripts.at(-1);
  assert.equal(mobile.src, '/mobile-ux.js');
  assert.equal(view.element('#panelShell').hidden, true);
  await view.access.loadMine();
  assert.deepEqual(view.shared.requests.map(request => request.path), ['/api/me']);

  mobile.onload();
  assert.equal(await startup, true);
  await view.access.loadMine();
  assert.deepEqual(view.shared.requests.map(request => request.path), ['/api/me', '/api/my/subscription']);
});

test('a timed-out session asset sends no API request and explicit retry installs a fresh boundary', async () => {
  const view = browserFixture(undefined, { autoLoadSession: false });
  const startup = view.actions.loadMe();
  const assetTimer = [...view.timers.values()].find(timer => timer.delay === 5000);
  assert.ok(assetTimer);
  assetTimer.callback();
  assert.equal(Boolean(await startup), false);
  assert.equal(view.shared.requests.length, 0);
  assert.equal(view.context.SubHubAuth.snapshot().phase, 'unavailable');
  assert.equal(view.element('#panelShell').hidden, true);
  const retry = view.context.SubHubAuth.retry();
  assert.equal(view.scripts.length, 2);
  assert.equal(view.shared.requests.length, 0);
  view.completeSessionScript(1);
  assert.equal(await retry, true);
  assert.equal(view.shared.requests.length, 1);
  assert.equal(view.shared.requests[0].path, '/api/me');
  assert.equal(view.element('#panelShell').hidden, false);
});

test('a late timed-out script event cannot orphan the replacement session request', async () => {
  for (const lateEvent of ['onload', 'onerror']) {
    const view = browserFixture(undefined, { autoLoadSession: false });
    const startup = view.actions.loadMe();
    const firstTimer = [...view.timers.entries()].find(([, timer]) => timer.delay === 5000);
    assert.ok(firstTimer);
    view.timers.delete(firstTimer[0]);
    firstTimer[1].callback();
    assert.equal(Boolean(await startup), false);

    let retryFinished = false;
    const retry = view.context.SubHubAuth.retry().then(result => { retryFinished = true; return result; });
    assert.equal(view.scripts.length, 2);
    if (lateEvent === 'onload') view.completeSessionScript(0);
    else view.scripts[0].onerror();
    await flush();
    assert.equal(retryFinished, false, `late ${lateEvent} must not settle the new request`);

    const retryTimer = [...view.timers.entries()].find(([, timer]) => timer.delay === 5000);
    assert.ok(retryTimer);
    view.timers.delete(retryTimer[0]);
    retryTimer[1].callback();
    assert.equal(await retry, false, `the replacement request remains bounded after late ${lateEvent}`);
    assert.equal(view.context.SubHubAuth.snapshot().phase, 'unavailable');
    assert.equal(view.shared.requests.length, 0);

    const finalRetry = view.context.SubHubAuth.retry();
    if (lateEvent === 'onload') {
      assert.equal(view.scripts.length, 2, 'the script that executed late already installed the shared boundary');
    } else {
      assert.equal(view.scripts.length, 3);
      view.completeSessionScript(2);
    }
    assert.equal(await finalRetry, true);
    assert.equal(view.shared.requests.filter(request => request.path === '/api/me').length, 1);
  }
});

test('a cold account response cannot publish its old identity after a body-time session change', async () => {
  const shared = sharedBrowserState();
  const body = pending();
  let parsing = false;
  shared.handler = request => request.path === '/api/me' ? response(200, () => { parsing = true; return body.promise; }) : undefined;
  const view = browserFixture(shared);
  const startup = view.actions.loadMe();
  await flush();
  assert.equal(parsing, true);
  shared.cookie = 'account-b';
  shared.values.set(key, 'session-b');
  body.resolve({ id: 'account-a', username: 'account-a', authenticated: true, role: 'admin' });
  assert.equal(Boolean(await startup), false);
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.state.me.id, '');
  assert.equal(view.element('#panelShell').hidden, true);
  assert.deepEqual(shared.requests.map(request => request.path), ['/api/me']);
});

test('a real subscription submit rejects a body parsed after a shared session change', async () => {
  const shared = sharedBrowserState();
  const view = browserFixture(shared);
  await view.actions.loadMe();
  await view.access.loadMine();
  const body = pending();
  let parsing = false;
  shared.handler = request => request.path === '/api/my/subscription/request'
    ? response(200, () => { parsing = true; return body.promise; }) : undefined;
  view.element('#mySubscriptionNote').value = 'account-a private draft';
  const submission = view.submit();
  await flush();
  assert.equal(parsing, true);
  assert.equal(shared.requests.at(-1).cookie, 'account-a');
  shared.cookie = 'account-b';
  shared.values.set(key, 'session-b');
  body.resolve({ subscription: { status: 'pending', request_note: 'account-a private draft' } });
  await submission;
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.element('#mySubscriptionBody').hidden, true);
  assert.equal(view.element('#mySubscriptionRequestNote').textContent, '');
  assert.equal(view.messages.includes('订阅申请已提交'), false);
});

test('shared-cookie tabs reject a stale real form submit while the current account can submit', async () => {
  const shared = sharedBrowserState();
  const oldPage = browserFixture(shared, { page: 'old' });
  const currentPage = browserFixture(shared, { page: 'current' });
  await oldPage.actions.loadMe();
  await oldPage.access.loadMine();
  await currentPage.login('account-b');
  assert.equal(currentPage.state.me.id, 'account-b');
  assert.equal(shared.cookie, 'account-b');
  assert.equal(oldPage.state.me.authenticated, true);
  oldPage.element('#mySubscriptionNote').value = 'old account draft';
  await oldPage.submit();
  assert.equal(shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0);
  assert.equal(oldPage.state.me.authenticated, false);
  assert.equal(oldPage.messages.includes('订阅申请已提交'), false);
  await currentPage.access.loadMine();
  currentPage.element('#mySubscriptionNote').value = 'current account draft';
  await currentPage.submit();
  const submissions = shared.requests.filter(request => request.path === '/api/my/subscription/request');
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].cookie, 'account-b');
  assert.equal(submissions[0].body.note, 'current account draft');
  assert.equal(currentPage.element('#mySubscriptionNote').value, '');
});

test('real registration remains public after a cross-tab switch without adopting its session', async () => {
  const shared = sharedBrowserState();
  const oldPage = browserFixture(shared, { page: 'old' });
  const currentPage = browserFixture(shared, { page: 'current' });
  await oldPage.actions.loadMe();
  const staleOwner = oldPage.context.SubHubSessionBoundary.token();
  await currentPage.login('account-b');
  const currentMarker = shared.values.get(key);
  assert.notEqual(currentMarker, staleOwner);
  assert.equal(oldPage.context.SubHubSessionBoundary.check(), false);
  assert.equal(oldPage.state.me.authenticated, false);

  await oldPage.register('new-account');
  const registrations = shared.requests.filter(request => request.path === '/api/register');
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].page, 'old');
  assert.equal(registrations[0].body.username, 'new-account');
  assert.equal(shared.cookie, 'account-b');
  assert.equal(shared.values.get(key), currentMarker);
  assert.equal(oldPage.context.SubHubSessionBoundary.token(), staleOwner);
  assert.equal(oldPage.context.SubHubSessionBoundary.check(), false);
  assert.equal(currentPage.context.SubHubSessionBoundary.check(), true);
  assert.equal(oldPage.state.authMode, 'login');
  assert.equal(oldPage.state.me.authenticated, false);
  assert.equal(oldPage.element('#panelShell').hidden, true);
  assert.equal(oldPage.element('#authPassword').value, '');
  assert.equal(oldPage.element('#authConfirmPassword').value, '');
  assert.match(oldPage.element('#authNotice').textContent, /注册请求已处理/);
  assert.equal(oldPage.element('#authGo').disabled, false);
  assert.equal(oldPage.actions.initCalls, 0);
  await assert.rejects(oldPage.actions.post('/api/my/subscription/request', { note: 'must stay blocked' }), /登录状态/);
  assert.equal(shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0);

  await oldPage.login('new-account');
  assert.equal(oldPage.state.me.id, 'new-account');
  assert.equal(oldPage.state.me.authenticated, true);
  assert.equal(oldPage.context.SubHubSessionBoundary.check(), true);
  assert.notEqual(shared.values.get(key), currentMarker);
  await oldPage.actions.post('/api/my/subscription/request', { note: 'new explicit session' });
  assert.equal(shared.requests.at(-1).cookie, 'new-account');
  assert.equal(shared.requests.at(-1).body.note, 'new explicit session');
});

test('failed public registration can retry while the invalidated protected session stays closed', async () => {
  for (const failure of ['network', 'server']) {
    const shared = sharedBrowserState();
    const oldPage = browserFixture(shared, { page: 'old' });
    const currentPage = browserFixture(shared, { page: 'current' });
    await oldPage.actions.loadMe();
    const staleOwner = oldPage.context.SubHubSessionBoundary.token();
    await currentPage.login('account-b');
    const currentMarker = shared.values.get(key);
    assert.equal(oldPage.context.SubHubSessionBoundary.check(), false);
    const failures = [];
    oldPage.context.SubHubAuthRecovery = { failure: value => failures.push(value), refresh: () => false };
    let attempts = 0;
    shared.handler = request => {
      if (request.path !== '/api/register' || ++attempts > 1) return undefined;
      return failure === 'network' ? Promise.reject(new Error('synthetic registration network failure'))
        : response(503, { ok: false, error: '注册服务暂不可用' });
    };

    await oldPage.register('new-account');
    assert.equal(shared.requests.filter(request => request.path === '/api/register').length, 1, failure);
    assert.equal(failures.length, 1, failure);
    assert.equal(failures[0].status, failure === 'network' ? 'network' : 503, failure);
    assert.equal(failures[0].registering, true, failure);
    assert.equal(oldPage.state.authMode, 'register', failure);
    assert.equal(oldPage.element('#authGo').disabled, false, failure);
    assert.equal(oldPage.element('#authModeRegister').disabled, false, failure);
    assert.equal(oldPage.element('#authPassword').value, 'synthetic-password-long-enough', failure);
    assert.equal(shared.values.get(key), currentMarker, failure);
    assert.equal(oldPage.context.SubHubSessionBoundary.token(), staleOwner, failure);
    await assert.rejects(oldPage.actions.post('/api/my/subscription/request', { note: 'must stay blocked' }), /登录状态/);
    assert.equal(shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0, failure);

    await oldPage.register('new-account');
    assert.equal(shared.requests.filter(request => request.path === '/api/register').length, 2, failure);
    assert.equal(oldPage.state.authMode, 'login', failure);
    assert.equal(oldPage.state.me.authenticated, false, failure);
    assert.equal(shared.cookie, 'account-b', failure);
    assert.equal(shared.values.get(key), currentMarker, failure);
    assert.equal(oldPage.context.SubHubSessionBoundary.token(), staleOwner, failure);
    assert.equal(oldPage.context.SubHubSessionBoundary.check(), false, failure);
    assert.match(oldPage.element('#authNotice').textContent, /注册请求已处理/, failure);
    assert.equal(oldPage.actions.initCalls, 0, failure);
  }
});

test('public registration remains independent of unavailable storage without reopening protected APIs', async () => {
  const view = browserFixture();
  await view.actions.loadMe();
  const marker = view.shared.values.get(key);
  const owner = view.context.SubHubSessionBoundary.token();
  view.context.localStorage = {
    getItem() { throw new Error('storage blocked'); },
    setItem() { throw new Error('storage blocked'); },
    removeItem() {},
  };
  assert.equal(view.context.SubHubSessionBoundary.check(), false);
  await view.register('new-account');
  assert.equal(view.shared.requests.filter(request => request.path === '/api/register').length, 1);
  assert.equal(view.shared.values.get(key), marker);
  assert.equal(view.context.SubHubSessionBoundary.token(), owner);
  assert.equal(view.shared.cookie, 'account-a');
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.element('#panelShell').hidden, true);
  assert.equal(view.state.authMode, 'login');
  assert.equal(view.element('#authGo').disabled, false);
  await assert.rejects(view.actions.post('/api/my/subscription/request', { note: 'must stay blocked' }), /登录状态/);
  assert.equal(view.shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0);
});

test('an explicit tryLogin restores an invalidated tab without reopening its old account', async () => {
  const shared = sharedBrowserState();
  const view = browserFixture(shared);
  await view.actions.loadMe();
  await view.access.loadMine();
  shared.cookie = 'account-b';
  shared.values.set(key, 'session-b');
  await assert.rejects(view.actions.post('/api/my/subscription/request', { note: 'stale' }), /登录状态/);
  assert.equal(view.state.me.authenticated, false);
  assert.equal(shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0);
  await view.login('account-c');
  assert.equal(shared.cookie, 'account-c');
  assert.equal(view.state.me.id, 'account-c');
  assert.equal(view.state.me.authenticated, true);
  assert.equal(view.element('#panelShell').hidden, false);
  assert.equal(view.actions.initCalls, 1);
  await view.access.loadMine();
  view.element('#mySubscriptionNote').value = 'new account draft';
  await view.submit();
  assert.equal(shared.requests.at(-1).cookie, 'account-c');
  assert.equal(shared.requests.at(-1).body.note, 'new account draft');
  assert.equal(view.messages.includes('订阅申请已提交'), true);
});

test('a stale successful logout still invalidates a newer account when its cookie arrives late', async () => {
  const shared = sharedBrowserState();
  const logoutHeaders = pending();
  shared.handler = request => request.path === '/api/logout' ? logoutHeaders.promise : undefined;
  const oldPage = browserFixture(shared, { page: 'old' });
  const currentPage = browserFixture(shared, { page: 'current' });
  await oldPage.actions.loadMe();
  const logout = oldPage.actions.post('/api/logout', {}).then(() => null, error => error);
  await flush();
  await currentPage.login('account-b');
  await currentPage.access.loadMine();
  const currentMarker = shared.values.get(key);
  assert.equal(currentPage.state.me.id, 'account-b');
  logoutHeaders.resolve(response(200, { ok: true }));
  assert.match((await logout).message, /登录状态/);
  assert.equal(shared.cookie, '');
  assert.notEqual(shared.values.get(key), currentMarker);
  currentPage.element('#mySubscriptionNote').value = 'must not be sent after late logout';
  await currentPage.submit();
  assert.equal(currentPage.state.me.authenticated, false);
  assert.equal(shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0);
});

test('out-of-order successful logins cannot leave either stale page able to submit', async () => {
  const shared = sharedBrowserState();
  const firstHeaders = pending();
  const secondHeaders = pending();
  shared.handler = request => request.path === '/api/login'
    ? request.body.username === 'first-account' ? firstHeaders.promise : secondHeaders.promise : undefined;
  const firstPage = browserFixture(shared, { page: 'first' });
  const secondPage = browserFixture(shared, { page: 'second' });
  await firstPage.actions.loadMe();
  await secondPage.actions.loadMe();
  const firstLogin = firstPage.login('first-account');
  const secondLogin = secondPage.login('second-account');
  await flush();
  assert.equal(shared.requests.filter(request => request.path === '/api/login').length, 2);
  secondHeaders.resolve(response(200, { ok: true, username: 'second-account', role: 'user' }));
  await secondLogin;
  await secondPage.access.loadMine();
  assert.equal(secondPage.state.me.id, 'second-account');
  const secondMarker = shared.values.get(key);
  firstHeaders.resolve(response(200, { ok: true, username: 'first-account', role: 'user' }));
  await firstLogin;
  assert.equal(shared.cookie, 'first-account');
  assert.notEqual(shared.values.get(key), secondMarker);
  assert.equal(firstPage.state.me.authenticated, false);
  assert.equal(firstPage.actions.initCalls, 0);
  assert.equal(firstPage.element('#panelShell').hidden, true);
  secondPage.element('#mySubscriptionNote').value = 'second account draft after late first login';
  await secondPage.submit();
  assert.equal(secondPage.state.me.authenticated, false);
  assert.equal(shared.requests.filter(request => request.path === '/api/my/subscription/request').length, 0);
});
