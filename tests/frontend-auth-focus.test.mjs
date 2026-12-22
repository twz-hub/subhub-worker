import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const authUx = readFileSync(new URL('../static/auth-ux.js', import.meta.url), 'utf8');
const authRecovery = readFileSync(new URL('../static/auth-recovery.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
function section(startMarker, endMarker) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return app.slice(start, end);
}
const authKeyHandlers = section("$('#authSetupToken').addEventListener('keydown'", '/* 密码可见切换 */');

function fixture({ lazyRecovery = false, recoveryLoads = true } = {}) {
  const listeners = new Map();
  const intervals = new Map();
  let nextInterval = 1;
  let now = Date.now();
  function dispatchDocument(type, event) {
    for (const listener of [...(listeners.get(type) || [])]) listener(event);
  }
  const document = {
    activeElement: null,
    head: { appendChild() {} },
    createElement() { return {}; },
    getElementById(id) { return element('#' + id); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  };
  function node(id, tagName = 'div', parentElement = null, options = {}) {
    const controls = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
    const item = {
      id, tagName: tagName.toUpperCase(), parentElement, children: [],
      hidden: false, inert: false, disabled: false, isConnected: true,
      href: '', tabIndex: controls.has(tagName.toUpperCase()) || options.href ? 0 : -1, attributes: {}, dataset: {},
      classList: { add() {}, remove() {} }, style: {}, handlers: {},
      addEventListener(type, handler) { item.handlers[type] = handler; },
      setAttribute(name, value) { item.attributes[name] = String(value); },
      getAttribute(name) { return item.attributes[name] ?? null; },
      removeAttribute(name) { delete item.attributes[name]; },
      focus() {
        if (item.disabled || item.closest('[hidden], [inert]')) return;
        document.activeElement = item;
        dispatchDocument('focusin', { target: item });
      },
      matches(selector) {
        return selector.split(',').some(part => {
          const value = part.trim();
          if (value === '[hidden]') return item.hidden;
          if (value === '[inert]') return item.inert;
          if (value === ':disabled') return item.disabled;
          if (value === 'button') return item.tagName === 'BUTTON';
          if (value === 'input') return item.tagName === 'INPUT';
          if (value === 'select') return item.tagName === 'SELECT';
          if (value === 'textarea') return item.tagName === 'TEXTAREA';
          if (value === 'a[href]') return item.tagName === 'A' && !!item.href;
          if (value === '[tabindex]') return options.tabIndex !== undefined;
          return false;
        });
      },
      closest(selector) {
        for (let parent = item; parent; parent = parent.parentElement) {
          if (parent.matches(selector)) return parent;
        }
        return null;
      },
      getClientRects() {
        for (let parent = item; parent; parent = parent.parentElement) if (parent.hidden) return [];
        return [1];
      },
      contains(target) {
        for (let parent = target; parent; parent = parent.parentElement) if (parent === item) return true;
        return false;
      },
      querySelectorAll(selector) {
        const result = [];
        const visit = parent => {
          for (const child of parent.children) {
            if (child.matches(selector)) result.push(child);
            visit(child);
          }
        };
        visit(item);
        return result;
      },
    };
    if (options.disabled) item.disabled = true;
    if (options.tabIndex !== undefined) item.tabIndex = options.tabIndex;
    if (options.href) item.href = options.href;
    if (options.hidden) item.hidden = true;
    if (options.inert) item.inert = true;
    parentElement?.children.push(item);
    return item;
  }
  const body = node('body', 'body');
  const main = node('main', 'main', body), opener = node('opener', 'button', main);
  const outside = node('outside', 'button', main);
  const toastRoot = node('toastRoot', 'div', body, { inert: true });
  node('toasts', 'div', toastRoot);
  const modalMask = node('modalMask', 'div', body);
  modalMask.hidden = true;
  const mask = node('authMask', 'div', body);
  const panel = node('authPanel', 'section', mask);
  const theme = node('btnAuthTheme', 'button', panel);
  const modes = node('authModes', 'div', panel);
  const modeLogin = node('authModeLogin', 'button', modes);
  const modeRegister = node('authModeRegister', 'button', modes);
  const setupRow = node('authSetupRow', 'div', panel, { hidden: true });
  const setupToken = node('authSetupToken', 'input', setupRow);
  const username = node('authUsername', 'input', panel);
  const password = node('authPassword', 'input', panel);
  const reveal = node('authTogglePw', 'button', panel);
  const confirmRow = node('authConfirmRow', 'div', panel, { hidden: true });
  const confirmPassword = node('authConfirmPassword', 'input', confirmRow);
  const submit = node('authGo', 'button', panel);
  const capsWarning = node('authCapsLock', 'p', panel, { hidden: true });
  const disabledAction = node('disabledAction', 'button', panel, { disabled: true });
  const negativeTabindex = node('negativeTabindex', 'button', panel, { tabIndex: -1 });
  const formTitle = node('authFormTitle', 'h2', panel);
  const formSub = node('authFormSub', 'p', panel);
  const authModes = modes;
  const authErr = node('authErr', 'div', panel, { hidden: true });
  const authNotice = node('authNotice', 'p', panel, { hidden: true });
  const elements = new Map([
    ['#authMask', mask], ['#authSetupRow', setupRow], ['#authSetupToken', setupToken],
    ['#authPassword', password], ['#authUsername', username], ['#authTogglePw', reveal],
    ['#authGo', submit], ['#authConfirmRow', confirmRow], ['#authConfirmPassword', confirmPassword],
    ['#authModes', authModes], ['#authModeLogin', modeLogin], ['#authModeRegister', modeRegister],
    ['#authNotice', authNotice], ['#authErr', authErr], ['#authCapsLock', capsWarning], ['#toasts', [...toastRoot.children][0]],
    ['.auth-form-title', formTitle], ['.auth-form-sub', formSub],
  ]);
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, node(selector.replace(/^#/, ''), 'div', mask));
    return elements.get(selector);
  };
  let submits = 0;
  document.activeElement = opener;
  const state = { authMode: 'login', me: { authenticated: true, role: 'admin' }, nodes: [], tokens: [], subs: [], users: [],
    selected: new Set(), countries: [], filters: { q: '', status: '', country: '' } };
  const deferredLoads = [];
  const sandbox = {
    state, document, $: selector => selector.startsWith('.') ? element(selector) : element(selector),
    $$: (selector, root) => root.querySelectorAll(selector),
    window: {}, stopCheckPolling() {}, closeDetail() {}, resetScheduleForm() {},
    setNodeFilters() {}, applyRole() {}, setAuthPasswordVisible() {}, btnBusy() {},
    clearSortedNodeCache() {},
    setTimeout() {},
    Date: class extends Date { static now() { return now; } },
    setInterval(callback) { const id = nextInterval++; intervals.set(id, callback); return id; },
    clearInterval(id) { intervals.delete(id); },
    tryLogin() { submits++; },
    SubHubAuth: { unauthenticated() {}, checking() {} },
    SubHubPanelDeferredAssets: null,
  };
  const context = createContext(sandbox);
  if (lazyRecovery) sandbox.SubHubPanelDeferredAssets = {
    loadAsset(name) {
      deferredLoads.push(name);
      if (name !== 'authRecovery' || !recoveryLoads) return Promise.resolve(false);
      runInContext(authRecovery, context);
      return Promise.resolve(true);
    },
  };
  const actions = runInContext(`(() => {
    ${authUx}
    ${lazyRecovery ? '' : authRecovery}
    let authEpoch = 0, setupRequired = false, cancelActiveModal = null, cancelImportPreview = null;
    let nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    ${section('const dialogFocusStack = [];', '/* 带输入框的弹窗')}
    ${section('/* Escape only closes the top dialog', 'setInterval(() =>')}
    ${section('function showAuthMask(', 'function setAuthPasswordVisible(')}
    ${section('function renderAuthMode()', 'function switchAuthMode(')}
    ${authKeyHandlers}
    return { showAuthMask, closeDialogFocus, dialogFocusStack, authUx: globalThis.SubHubAuthUx, invalidateAuthEpoch: () => authEpoch++ };
  })()`, context);
  return { ...actions, document, listeners, dispatchDocument, main, opener, outside, toastRoot, modalMask,
    mask, setupRow, setupToken, password, username, reveal, submit, theme, modeLogin, modeRegister,
    confirmRow, disabledAction, negativeTabindex, capsWarning, authErr,
    authNotice, intervals, deferredLoads, advance(milliseconds) { now += milliseconds; for (const callback of [...intervals.values()]) callback(); },
    get submits() { return submits; } };
}

test('authentication overlay has a named modal dialog and traps keyboard and programmatic focus', () => {
  assert.match(html, /class="auth-panel" role="dialog" aria-modal="true" aria-labelledby="authTitle" aria-describedby="authSub"/);
  assert.match(html, /class="auth-form-title" id="authTitle"/);
  assert.match(html, /class="auth-form-sub" id="authSub"/);
  assert.ok(html.indexOf('/auth-ux.js') < html.indexOf('/app.js'), 'authentication feedback must be ready before app.js');

  const view = fixture();
  view.showAuthMask();
  assert.equal(view.mask.hidden, false);
  assert.equal(view.document.activeElement, view.username);
  assert.equal(view.main.inert, true);
  assert.equal(view.modalMask.inert, true);
  assert.equal(view.toastRoot.inert, true, 'an already-inert sibling remains inert while the dialog is open');
  assert.equal(Number(view.mask.style.zIndex), 200);
  assert.ok(Number(view.mask.style.zIndex) > 100, 'authentication must remain above toast notifications');
  assert.ok(Number(view.mask.style.zIndex) > 110, 'authentication must remain above modal notifications');

  const tab = { key: 'Tab', shiftKey: false, prevented: false, preventDefault() { this.prevented = true; } };
  view.document.activeElement = view.submit;
  view.dispatchDocument('keydown', tab);
  assert.equal(tab.prevented, true);
  assert.equal(view.document.activeElement, view.theme);

  tab.shiftKey = true;
  tab.prevented = false;
  view.document.activeElement = view.theme;
  view.dispatchDocument('keydown', tab);
  assert.equal(tab.prevented, true);
  assert.equal(view.document.activeElement, view.submit);
  assert.equal(view.disabledAction.disabled, true);
  assert.equal(view.negativeTabindex.tabIndex, -1);

  view.outside.focus();
  assert.equal(view.document.activeElement, view.submit, 'native focus cannot enter the inert background');
  view.dispatchDocument('focusin', { target: view.outside });
  assert.equal(view.document.activeElement, view.username);

  view.showAuthMask();
  assert.equal(view.document.activeElement, view.username, 'reopening an active authentication dialog restores its initial focus');

  const escape = { key: 'Escape', defaultPrevented: false, prevented: false, preventDefault() {
    this.prevented = true;
    this.defaultPrevented = true;
  } };
  view.dispatchDocument('keydown', escape);
  assert.equal(escape.prevented, true);
  assert.equal(view.mask.hidden, false, 'Escape must not dismiss authentication');
  assert.equal(view.main.inert, true, 'the protected page must remain inert');
  assert.equal(view.dialogFocusStack.length, 1);

  view.invalidateAuthEpoch();
  view.closeDialogFocus(view.mask);
  assert.equal(view.mask.hidden, true);
  assert.equal(view.main.inert, false);
  assert.equal(view.modalMask.inert, false, 'pre-existing modal inert state is restored');
  assert.equal(view.toastRoot.inert, true, 'pre-existing inert state is restored');
  assert.notEqual(view.document.activeElement, view.opener, 'a stale authentication opener must not regain focus');
  assert.equal(view.listeners.get('keydown').size, 1, 'the global Escape handler remains installed');
  assert.equal(view.listeners.get('focusin').size, 0);
});

test('setup authentication starts at the token and retains the normal login password focus', () => {
  const view = fixture();
  view.showAuthMask(true);
  assert.equal(view.setupRow.hidden, false);
  assert.equal(view.document.activeElement, view.setupToken);
  view.showAuthMask(false);
  assert.equal(view.setupRow.hidden, true);
  assert.equal(view.document.activeElement, view.username);
});

test('setup Enter advances token to username to password without submitting early', () => {
  const view = fixture();
  view.showAuthMask(true);
  const otherKey = { key: 'Tab', prevented: false, preventDefault() { this.prevented = true; } };
  view.setupToken.handlers.keydown(otherKey);
  assert.equal(otherKey.prevented, false);
  assert.equal(view.document.activeElement, view.setupToken);

  const enter = { key: 'Enter', prevented: false, preventDefault() { this.prevented = true; } };

  view.setupToken.handlers.keydown(enter);
  assert.equal(enter.prevented, true);
  assert.equal(view.document.activeElement, view.username);

  view.username.handlers.keydown({ key: 'Enter' });
  assert.equal(view.document.activeElement, view.password);
  assert.equal(view.submits, 0);

  view.password.handlers.keydown({ key: 'Enter' });
  assert.equal(view.submits, 1);
});

test('password inputs announce Caps Lock without exposing or changing credentials', () => {
  const view = fixture();
  view.showAuthMask();
  const caps = { currentTarget: view.password, getModifierState: key => key === 'CapsLock' };
  view.password.handlers.keyup(caps);
  assert.equal(view.capsWarning.hidden, false);
  assert.match(view.capsWarning.textContent, /大写锁定已开启/);

  const clear = { currentTarget: view.password, getModifierState: () => false };
  view.password.handlers.keyup(clear);
  assert.equal(view.capsWarning.hidden, true);
  view.password.value = 'not-rendered-in-warning';
  view.password.handlers.keyup(caps);
  assert.doesNotMatch(view.capsWarning.textContent, /not-rendered-in-warning/);
  view.password.handlers.blur();
  assert.equal(view.capsWarning.hidden, true);
  assert.match(html, /id="authPassword"[^>]*maxlength="256"[^>]*aria-describedby="authCapsLock authErr"/);
});

test('authentication validation marks and focuses the missing field, then clears stale errors while editing', () => {
  const view = fixture();
  view.showAuthMask();
  view.authUx.invalid('username');
  assert.equal(view.authErr.hidden, false);
  assert.equal(view.username.getAttribute('aria-invalid'), 'true');
  assert.equal(view.document.activeElement, view.username);

  view.username.handlers.input({ currentTarget: view.username });
  assert.equal(view.authErr.hidden, true);
  assert.equal(view.username.getAttribute('aria-invalid'), null);

  view.authUx.invalid('password');
  assert.equal(view.password.getAttribute('aria-invalid'), 'true');
  assert.equal(view.document.activeElement, view.password);
  assert.match(html, /id="authUsername"[^>]*aria-describedby="authErr"/);
  assert.match(html, /id="authConfirmPassword"[^>]*aria-describedby="authErr"/);
});

test('authentication recovery errors stay attached to their field and retain the username', () => {
  const view = fixture();
  view.username.value = 'named-user';
  view.showAuthMask();
  view.authUx.invalid('username');
  view.password.handlers.input({ currentTarget: view.password });
  assert.equal(view.authErr.hidden, false, 'editing an unrelated password must not clear the username error');
  assert.equal(view.username.getAttribute('aria-invalid'), 'true');

  view.username.handlers.input({ currentTarget: view.username });
  assert.equal(view.authErr.hidden, true);
  assert.equal(view.username.getAttribute('aria-invalid'), null);
  assert.equal(view.username.value, 'named-user');

  view.authUx.failure(401, { error: '用户名或密码不正确' }, { headers: { get: () => null } }, false);
  assert.equal(view.document.activeElement, view.password);
  assert.equal(view.password.getAttribute('aria-invalid'), 'true');
  assert.match(view.authNotice.textContent, /不要发送密码/);
  assert.equal(view.username.value, 'named-user');
  view.username.handlers.input({ currentTarget: view.username });
  assert.equal(view.authErr.hidden, false, 'editing the username does not silently dismiss a generic server rejection');
  view.password.handlers.input({ currentTarget: view.password });
  assert.equal(view.authErr.hidden, true);
  assert.equal(view.password.getAttribute('aria-invalid'), null);
  assert.equal(view.password.value, '');
});

test('editing credentials cannot release a pending authentication submit', () => {
  const view = fixture();
  view.showAuthMask();
  view.submit.disabled = true;
  view.submit.setAttribute('aria-busy', 'true');
  view.username.handlers.input({ currentTarget: view.username });
  view.password.handlers.input({ currentTarget: view.password });
  assert.equal(view.submit.disabled, true);
  view.submit.removeAttribute('aria-busy');
  view.authUx.afterRequest();
  assert.equal(view.submit.disabled, false);
});

test('authentication rate-limit recovery waits without auto-submitting or losing username', () => {
  const view = fixture();
  view.username.value = 'retry-user';
  view.authUx.failure(429, { retry_after: 12 }, { headers: { get: () => null } }, false);
  assert.equal(view.submit.disabled, true);
  assert.match(view.authNotice.textContent, /12 秒后可重试/);
  assert.equal(view.username.value, 'retry-user');
  assert.equal(view.submits, 0);

  view.submit.disabled = false;
  view.authUx.afterRequest();
  assert.equal(view.submit.disabled, true, 'request cleanup does not override a live cooldown');
  view.authUx.reset();
  assert.equal(view.authNotice.hidden, false, 'opening or resetting the auth dialog preserves an active cooldown');
  assert.match(view.authNotice.textContent, /12 秒后可重试/);
  view.advance(7000);
  assert.equal(view.submit.disabled, true);
  assert.match(view.authNotice.textContent, /5 秒后可重试/);
  view.advance(5000);
  assert.equal(view.submit.disabled, false);
  assert.equal(view.submit.disabled, false);
  assert.match(view.authNotice.textContent, /可以安全重试/);
  assert.equal(view.submits, 0, 'cooldown expiry never replays the previous credential request');
});

test('uninitialized authentication recovery returns focus to the setup token', () => {
  const view = fixture();
  view.showAuthMask(true);
  view.authUx.failure('setup', { error: '请先初始化管理员' }, null, false);
  assert.equal(view.document.activeElement, view.setupToken);
  assert.match(view.authErr.textContent, /初始化管理员/);
  assert.match(view.authNotice.textContent, /向站点管理员取得初始化令牌/);
});

test('authentication recovery loads on demand and loaded handlers leave retry controls enabled', async () => {
  const view = fixture({ lazyRecovery: true });
  view.username.value = 'deferred-user';
  view.authUx.failure(401, { error: '用户名或密码不正确' }, { headers: { get: () => null } }, false);
  assert.equal(view.submit.disabled, true, 'the retry action stays blocked until recovery UI is ready');
  view.submit.disabled = false;
  view.authUx.afterRequest();
  assert.equal(view.submit.disabled, true, 'request cleanup does not expose a second submit while recovery loads');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(view.deferredLoads, ['authRecovery']);
  assert.equal(view.submit.disabled, false);
  assert.equal(view.document.activeElement, view.password);
  assert.equal(view.username.value, 'deferred-user');

  view.authUx.failure(401, { error: '用户名或密码不正确' }, { headers: { get: () => null } }, false);
  assert.equal(view.submit.disabled, false, 'a later failure takes the already-loaded recovery path without getting stuck');
});

test('authentication recovery asset failure restores manual retry', async () => {
  const view = fixture({ lazyRecovery: true, recoveryLoads: false });
  view.authUx.failure(500, { error: 'temporary error' }, { headers: { get: () => null } }, false);
  assert.equal(view.submit.disabled, true);
  view.submit.disabled = false;
  view.authUx.afterRequest();
  assert.equal(view.submit.disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.submit.disabled, false);
  assert.match(view.authNotice.textContent, /恢复提示加载失败/);
  assert.deepEqual(view.deferredLoads, ['authRecovery']);
});

test('reset during recovery loading cannot leave stale errors or a disabled login action', async () => {
  const view = fixture({ lazyRecovery: true, recoveryLoads: false });
  view.authUx.failure(500, { error: 'temporary error' }, { headers: { get: () => null } }, false);
  view.authUx.reset();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.submit.disabled, false);
  assert.equal(view.authErr.hidden, true);
  assert.equal(view.authNotice.hidden, true);
});
