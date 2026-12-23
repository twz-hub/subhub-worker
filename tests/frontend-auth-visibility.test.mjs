import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const start = app.indexOf('let setupRequired = false;');
const end = app.indexOf('\nfunction post(', start);
assert.ok(start >= 0 && end > start);

function fixture() {
  const elements = new Map(), requests = [];
  const document = { activeElement: null };
  let focused = null, initialized = 0;
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', type: selector === '#authPassword' ? 'password' : 'text', hidden: true,
      disabled: false, innerHTML: '', textContent: '', title: '', ariaLabel: '',
      classList: { add() {}, remove() {} }, handlers: {},
      focus() { focused = selector; document.activeElement = this; },
      addEventListener(event, action) { this.handlers[event] = action; },
    });
    return elements.get(selector);
  };
  const state = { authMode: 'login', selected: new Set(), me: {} };
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${app.slice(start, end)}
    return { showAuthMask, switchAuthMode, tryLogin };
  })()`, {
    state, $: element, window: {}, document, AbortSignal, SubHubSessionBoundary: {},
    setTimeout() {}, stopCheckPolling() {}, closeDetail() {},
    clearSortedNodeCache() {},
    closeDialogFocus(mask) { mask.hidden = true; mask.dialogCleanup?.(); },
    resetScheduleForm() {}, setNodeFilters() {}, applyRole() {}, toast() {},
    openDialogFocus(mask, initial) {
      mask.dialogCleanup ||= () => { mask.dialogCleanup = null; };
      initial.focus();
    },
    iconHTML: name => `<svg>${name}</svg>`,
    btnBusy: (button, busy) => { button.disabled = busy; },
    init: async () => { initialized++; },
    fetch: (path, options) => new Promise((resolve, reject) => requests.push({
      path, payload: JSON.parse(options.body), reject,
      reply: (ok = true, data = {}) => resolve({ ok, json: async () => ({ ok, error: 'Synthetic rejection', ...data }) }),
    })),
  });
  return { ...actions, document, element, state, requests,
    get focused() { return focused; }, get initialized() { return initialized; },
    toggle() { element('#authTogglePw').handlers.click(); },
    fill() {
      element('#authUsername').value = 'visual_qa';
      element('#authPassword').value = '  synthetic-password  ';
      element('#authConfirmPassword').value = '  synthetic-password  ';
    },
  };
}

function assertVisibility(view, visible) {
  assert.equal(view.element('#authPassword').type, visible ? 'text' : 'password');
  assert.equal(view.element('#authTogglePw').innerHTML, `<svg>${visible ? 'eye-off' : 'eye'}</svg>`);
  assert.equal(view.element('#authTogglePw').ariaLabel, visible ? '\u9690\u85cf\u5bc6\u7801' : '\u663e\u793a\u5bc6\u7801');
  assert.equal(view.element('#authTogglePw').title, view.element('#authTogglePw').ariaLabel);
}

test('password visibility button declares its target and initial action', () => {
  const button = html.match(/<button\b[^>]*id="authTogglePw"[^>]*>/)?.[0] ?? '';
  assert.match(button, /type="button"/);
  assert.match(button, /aria-controls="authPassword"/);
  assert.match(button, /aria-label="\u663e\u793a\u5bc6\u7801"/);
});

test('password reveal and conceal synchronize labels without changing the value or input focus', () => {
  const view = fixture();
  view.showAuthMask();
  view.fill();
  for (const visible of [true, false]) {
    view.toggle();
    assertVisibility(view, visible);
    assert.equal(view.element('#authPassword').value, '  synthetic-password  ');
    assert.equal(view.focused, '#authPassword');
  }
});

test('logout clears and disables the now-empty country selector', () => {
  const view = fixture();
  const countryFilter = view.element('#countryFilter');
  countryFilter.disabled = false;
  countryFilter.innerHTML = '<option value="">Country</option><option value="CA">Canada</option>';
  view.showAuthMask();
  assert.equal(countryFilter.innerHTML, '<option value="">不限地区或分组</option>');
  assert.equal(countryFilter.disabled, true);
});

test('switching either authentication mode clears both passwords and restores concealment', () => {
  const view = fixture();
  view.showAuthMask();
  for (const mode of ['register', 'register', 'login', 'login']) {
    view.fill();
    view.toggle();
    view.switchAuthMode(mode);
    assertVisibility(view, false);
    assert.equal(view.element('#authPassword').value, '');
    assert.equal(view.element('#authConfirmPassword').value, '');
    assert.equal(view.state.authMode, mode);
  }
  assert.equal(view.requests.length, 0);
});

for (const setup of [false, true]) {
  test(`reopening authentication with setup=${setup} resets a previously revealed password`, () => {
    const view = fixture();
    view.showAuthMask();
    view.fill();
    view.toggle();
    view.showAuthMask(setup);
    assertVisibility(view, false);
    assert.equal(view.element('#authPassword').value, '');
    assert.equal(view.element('#authConfirmPassword').value, '');
  });
}

for (const mode of ['login', 'register', 'setup']) {
  test(`successful ${mode} conceals and clears passwords while sending their exact value`, async () => {
    const view = fixture();
    view.showAuthMask(mode === 'setup');
    if (mode === 'register') view.switchAuthMode(mode);
    view.fill();
    view.toggle();
    const pending = view.tryLogin();
    assert.equal(view.requests[0].path, '/api/' + mode);
    assert.equal(view.requests[0].payload.password, '  synthetic-password  ');
    view.requests[0].reply();
    await pending;
    assertVisibility(view, false);
    assert.equal(view.element('#authPassword').value, '');
    assert.equal(view.element('#authConfirmPassword').value, '');
    assert.equal(view.initialized, mode === 'register' ? 0 : 1);
    view.showAuthMask();
    assert.equal(view.element('#authGo').disabled, false);
    assert.equal(view.element('#authModeLogin').disabled, false);
    assert.equal(view.element('#authModeRegister').disabled, false);
  });
}

test('a setup-required response releases the old login controls before opening initialization', async () => {
  const view = fixture();
  view.showAuthMask();
  view.fill();
  const pending = view.tryLogin();
  view.requests[0].reply(false, { setup_required: true });
  await pending;
  assert.equal(view.element('#authSetupRow').hidden, false);
  assert.equal(view.element('#authGo').disabled, false);
  assert.equal(view.element('#authModeLogin').disabled, false);
  assert.equal(view.element('#authModeRegister').disabled, false);
  assert.equal(view.focused, '#authSetupToken');
});

test('registration submitted from the confirmation field restores focus to login password', async () => {
  const view = fixture();
  view.showAuthMask();
  view.switchAuthMode('register');
  view.fill();
  view.element('#authConfirmPassword').focus();
  view.element('#authConfirmPassword').handlers.keydown({
    key: 'Enter',
    preventDefault() {},
  });
  assert.equal(view.requests[0].path, '/api/register');
  view.requests[0].reply();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(view.state.authMode, 'login');
  assert.equal(view.document.activeElement, view.element('#authPassword'));
});

for (const failure of ['server', 'network']) {
  test(`${failure} failure preserves the current visibility choice for correction`, async () => {
    const view = fixture();
    view.showAuthMask();
    view.fill();
    view.toggle();
    const pending = view.tryLogin();
    if (failure === 'network') view.requests[0].reject(new Error('Synthetic offline'));
    else view.requests[0].reply(false);
    await pending;
    assertVisibility(view, true);
    assert.equal(view.element('#authPassword').value, '  synthetic-password  ');
  });
}

test('a stale successful response does not alter visibility chosen in a new authentication session', async () => {
  const view = fixture();
  view.showAuthMask();
  view.fill();
  const pending = view.tryLogin();
  view.showAuthMask();
  view.fill();
  view.toggle();
  view.requests[0].reply();
  await pending;
  assertVisibility(view, true);
  assert.equal(view.element('#authPassword').value, '  synthetic-password  ');
  assert.equal(view.initialized, 0);
});

test('a stale login finally cannot release the current session submit control', async () => {
  const view = fixture();
  view.showAuthMask();
  view.fill();
  const stale = view.tryLogin();
  view.showAuthMask();
  view.fill();
  const current = view.tryLogin();
  assert.equal(view.element('#authGo').disabled, true);
  view.requests[0].reply();
  await stale;
  assert.equal(view.element('#authGo').disabled, true);
  view.requests[1].reply(false);
  await current;
  assert.equal(view.element('#authGo').disabled, false);
});
