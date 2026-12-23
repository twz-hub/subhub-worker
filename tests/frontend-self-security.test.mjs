import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/self-security.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const fieldIds = ['selfOldPassword', 'selfNewPassword', 'selfConfirmPassword'];

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fixture() {
  const elements = new Map();
  const dialogOrigins = new Map();
  const body = { isConnected: true };
  const root = { isConnected: true };
  let activeElement = body;
  for (const id of ['selfSecurityMask', ...fieldIds, 'selfSecurityError', 'btnSelfPassword',
    'btnSelfRevokeAll', 'topAccountSecurity', 'selfPasswordForm', 'selfSecurityClose']) {
    const handlers = new Map();
    const element = { id, value: '', hidden: id === 'selfSecurityMask' || id === 'selfSecurityError', textContent: '', isConnected: true,
      get disabled() { return this._disabled || false; },
      set disabled(value) { this._disabled = value; if (value && activeElement === this) activeElement = body; },
      focus() { if (!this.disabled && !this.hidden && !this.closest('[hidden], [inert], [aria-hidden="true"]')) activeElement = this; },
      closest(selector) {
        const inDialog = id !== 'topAccountSecurity' && id !== 'selfSecurityMask';
        const mask = elements.get('selfSecurityMask');
        return inDialog && ((selector.includes('[hidden]') && mask.hidden) ||
          (selector.includes('[inert]') && mask.inert) ||
          (selector.includes('[aria-hidden="true"]') && mask.getAttribute?.('aria-hidden') === 'true')) ? mask : null;
      },
      getClientRects() {
        const inDialog = id !== 'topAccountSecurity' && id !== 'selfSecurityMask';
        return this.hidden || (inDialog && elements.get('selfSecurityMask').hidden) ? [] : [{}];
      },
      addEventListener(type, listener) { handlers.set(type, listener); },
      fire(type = 'click', event = {}) { return handlers.get(type)?.({ target: element, preventDefault() {}, ...event }); },
    };
    elements.set(id, element);
  }
  activeElement = elements.get('topAccountSecurity');
  const document = { get activeElement() { return activeElement; }, hidden: false, visibilityState: 'visible',
    documentElement: root, body, getElementById: id => elements.get(id) };
  const window = {};
  runInNewContext(source, { document, window, Error });
  const state = { epoch: 1, authenticated: true, signedOut: 0 };
  const calls = [], confirmations = [], focus = [];
  window.SubHubSelfSecurity.bind({
    epoch: () => state.epoch, authenticated: () => state.authenticated,
    openDialogFocus(mask, initial, previous, close) {
      focus.push({ mask, initial, previous, close });
      dialogOrigins.set(mask, previous);
      initial.focus();
    },
    closeDialogFocus(mask) {
      const wasOpen = !mask.hidden;
      mask.hidden = true;
      const origin = dialogOrigins.get(mask);
      dialogOrigins.delete(mask);
      if (wasOpen) activeElement = origin?.isConnected !== false ? origin : body;
    },
    signedOut() { state.signedOut++; state.epoch++; state.authenticated = false; },
    post(path, body) { const waiting = deferred(); calls.push({ path, body, ...waiting }); return waiting.promise; },
    confirmModal(...args) { const waiting = deferred(); confirmations.push({ args, ...waiting }); return waiting.promise; },
  });
  const element = id => elements.get(id);
  const fill = (oldPassword = '  old secret  ', password = '  new synthetic secret  ', confirmation = password) => {
    fieldIds.forEach((id, index) => { element(id).value = [oldPassword, password, confirmation][index]; });
  };
  const secrets = () => fieldIds.map(id => element(id).value);
  return { element, document, state, calls, confirmations, focus, fill, secrets, security: window.SubHubSelfSecurity,
    setActive: id => element(id).focus(),
    active: () => activeElement,
    open: () => element('topAccountSecurity').fire(),
    submit: () => element('selfPasswordForm').fire('submit'),
    revoke: () => element('btnSelfRevokeAll').fire(),
    close: () => element('selfSecurityClose').fire(),
  };
}

test('self account dialog masks passwords and opens with current-password focus', () => {
  for (const [id, autocomplete] of [['selfOldPassword', 'current-password'],
    ['selfNewPassword', 'new-password'], ['selfConfirmPassword', 'new-password']]) {
    const input = html.match(new RegExp('<input\\b[^>]*\\bid="' + id + '"[^>]*>'))?.[0];
    assert.ok(input, id);
    assert.match(input, /type="password"/);
    assert.ok(input.includes('autocomplete="' + autocomplete + '"'));
  }
  assert.ok(html.indexOf('/self-security.js') < html.indexOf('/app.js'));
  const view = fixture();
  view.fill();
  view.open();
  assert.equal(view.element('selfSecurityMask').hidden, false);
  assert.deepEqual(view.secrets(), ['', '', '']);
  assert.equal(view.focus[0].initial.id, 'selfOldPassword');
  assert.equal(view.focus[0].previous.id, 'topAccountSecurity');
});

test('password submission sends exact spaces, clears fields immediately and signs out after success', async () => {
  const view = fixture();
  view.open();
  view.fill();
  const request = view.submit();
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].path, '/api/me/password');
  assert.equal(view.calls[0].body.old_password, '  old secret  ');
  assert.equal(view.calls[0].body.password, '  new synthetic secret  ');
  assert.deepEqual(view.secrets(), ['', '', '']);
  assert.equal(view.element('btnSelfPassword').disabled, true);
  assert.equal(view.element('btnSelfRevokeAll').disabled, true);
  await view.submit();
  assert.equal(view.calls.length, 1);
  view.calls[0].resolve({ ok: true });
  await request;
  assert.equal(view.state.signedOut, 1);
  assert.equal(view.element('selfSecurityMask').hidden, true);
  assert.equal(view.element('btnSelfPassword').disabled, false);
});

test('invalid passwords and mismatched confirmation never submit credentials', async () => {
  const view = fixture();
  view.open();
  for (const values of [['', 'long-enough-new-password'], ['x'.repeat(257), 'long-enough-new-password'],
    ['old-password', 'short'], ['old-password', 'x'.repeat(257)],
    ['old-password', 'long-enough-new-password', 'different-password']]) {
    view.fill(...values);
    await view.submit();
    assert.equal(view.calls.length, 0);
    assert.equal(view.element('selfSecurityError').hidden, false);
  }
});

test('password failure retains no secrets and restores the submit controls', async () => {
  const view = fixture();
  view.open();
  view.fill();
  const request = view.submit();
  view.calls[0].reject(new Error('当前密码不正确'));
  await request;
  assert.deepEqual(view.secrets(), ['', '', '']);
  assert.equal(view.element('selfSecurityError').textContent, '当前密码不正确');
  assert.equal(view.element('selfSecurityError').hidden, false);
  assert.equal(view.element('selfSecurityMask').hidden, false);
  assert.equal(view.element('btnSelfPassword').disabled, false);
  assert.equal(view.element('btnSelfRevokeAll').disabled, false);
  assert.equal(view.state.signedOut, 0);
});

test('password failure restores focus to the submit action that it disabled', async () => {
  const view = fixture();
  view.open();
  view.fill();
  view.setActive('btnSelfPassword');
  const request = view.submit();
  assert.equal(view.active(), view.document.body);
  view.calls[0].reject(new Error('当前密码不正确'));
  await request;
  assert.equal(view.active(), view.element('btnSelfPassword'));
});

test('confirmed revoke failure restores focus to its action after confirmation closes', async () => {
  const view = fixture();
  view.open();
  view.setActive('btnSelfRevokeAll');
  const request = view.revoke();
  view.confirmations[0].resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.active(), view.document.body);
  view.calls[0].reject(new Error('revoke failed'));
  await request;
  assert.equal(view.active(), view.element('btnSelfRevokeAll'));
});

for (const scenario of ['external focus', 'an initially unfocused action', 'a hidden document', 'a hidden dialog']) {
  test('security action failure does not steal focus when ' + scenario, async () => {
    const view = fixture();
    view.open();
    view.fill();
    if (scenario !== 'an initially unfocused action') view.setActive('btnSelfPassword');
    const request = view.submit();
    if (scenario === 'external focus') view.setActive('topAccountSecurity');
    if (scenario === 'a hidden document') view.document.hidden = true;
    if (scenario === 'a hidden dialog') view.element('selfSecurityMask').hidden = true;
    const expected = scenario === 'external focus'
      ? view.element('topAccountSecurity')
      : scenario === 'an initially unfocused action'
        ? view.element('selfOldPassword')
        : view.document.body;
    view.calls[0].reject(new Error('request failed'));
    await request;
    assert.equal(view.active(), expected);
  });
}

test('a failed action after same-session close and reopen does not restore its old focus', async () => {
  const view = fixture();
  view.open();
  view.fill();
  view.setActive('btnSelfPassword');
  const request = view.submit();
  view.close();
  view.open();
  view.calls[0].reject(new Error('old dialog failure'));
  await request;
  assert.equal(view.active(), view.element('selfOldPassword'));
});

test('successful password submission never restores the disabled action after sign-out', async () => {
  const view = fixture();
  view.open();
  view.fill();
  view.setActive('btnSelfPassword');
  const request = view.submit();
  view.calls[0].resolve({ ok: true });
  await request;
  assert.equal(view.state.signedOut, 1);
  assert.notEqual(view.active(), view.element('btnSelfPassword'));
});

test('successful revoke never restores the disabled action after sign-out', async () => {
  const view = fixture();
  view.open();
  view.setActive('btnSelfRevokeAll');
  const request = view.revoke();
  view.confirmations[0].resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  view.calls[0].resolve({ ok: true });
  await request;
  assert.equal(view.state.signedOut, 1);
  assert.notEqual(view.active(), view.element('btnSelfRevokeAll'));
});

test('closing and reopening the dialog preserves a pending same-session security operation lock', async () => {
  const view = fixture();
  view.open();
  view.fill();
  const request = view.submit();
  view.close();
  view.open();
  view.fill('same session password', 'another new password');
  assert.equal(view.element('btnSelfPassword').disabled, true);
  assert.equal(view.element('btnSelfRevokeAll').disabled, true);
  await view.submit();
  await view.revoke();
  assert.equal(view.calls.length, 1);
  assert.equal(view.confirmations.length, 0);

  view.calls[0].reject(new Error('old dialog failure'));
  await request;
  assert.equal(view.element('selfSecurityError').hidden, true);
  assert.equal(view.element('btnSelfPassword').disabled, false);
  assert.equal(view.element('btnSelfRevokeAll').disabled, false);
  const next = view.submit();
  assert.equal(view.calls.length, 2);
  view.calls[1].resolve({ ok: true });
  await next;
  assert.equal(view.state.signedOut, 1);
});

test('an old security request cannot release the pending lock of a new login session', async () => {
  const view = fixture();
  view.open();
  view.fill();
  view.setActive('btnSelfPassword');
  const previous = view.submit();
  view.state.authenticated = false;
  view.state.epoch++;
  view.security.clear();
  view.state.authenticated = true;
  view.open();
  view.fill('new session old password', 'new session password');
  assert.equal(view.active(), view.element('selfOldPassword'));
  const current = view.submit();
  assert.equal(view.calls.length, 2);

  view.calls[0].reject(new Error('previous session failure'));
  await previous;
  assert.equal(view.active(), view.element('selfOldPassword'));
  assert.equal(view.element('btnSelfPassword').disabled, true);
  assert.equal(view.element('btnSelfRevokeAll').disabled, true);
  assert.equal(view.element('selfSecurityError').hidden, true);
  view.calls[1].reject(new Error('current request failed'));
  await current;
  assert.equal(view.element('btnSelfPassword').disabled, false);
  assert.equal(view.element('selfSecurityError').textContent, 'current request failed');
});

test('closing through the close button, overlay or focus handler clears passwords', () => {
  const view = fixture();
  for (const close of [view.close, () => view.element('selfSecurityMask').fire(),
    () => view.focus.at(-1).close()]) {
    view.open();
    view.fill();
    close();
    assert.deepEqual(view.secrets(), ['', '', '']);
    assert.equal(view.element('selfSecurityMask').hidden, true);
  }
});

for (const reopen of [false, true]) {
  test('successful password request still signs out its session after the dialog is ' +
    (reopen ? 'closed and reopened' : 'closed'), async () => {
    const view = fixture();
    view.open();
    view.fill();
    view.setActive('btnSelfPassword');
    const request = view.submit();
    view.close();
    if (reopen) {
      view.open();
      view.fill('same session password', 'another new password');
    }
    view.calls[0].resolve({ ok: true });
    await request;
    assert.equal(view.state.signedOut, 1);
    assert.equal(view.element('selfSecurityMask').hidden, true);
    assert.deepEqual(view.secrets(), ['', '', '']);
    assert.notEqual(view.active(), view.element('btnSelfPassword'));
  });
}

for (const outcome of ['success', 'failure']) {
  test('stale password ' + outcome + ' cannot clear or sign out a new login session', async () => {
    const view = fixture();
    view.open();
    view.fill();
    view.setActive('btnSelfPassword');
    const request = view.submit();
    view.state.authenticated = false;
    view.state.epoch++;
    view.security.clear();
    view.state.authenticated = true;
    view.open();
    view.fill('new session old password', 'new session password');
    assert.equal(view.active(), view.element('selfOldPassword'));
    if (outcome === 'success') view.calls[0].resolve({ ok: true });
    else view.calls[0].reject(new Error('previous session error'));
    await request;
    assert.equal(view.active(), view.element('selfOldPassword'));
    assert.equal(view.state.signedOut, 0);
    assert.equal(view.element('selfSecurityMask').hidden, false);
    assert.equal(view.element('selfSecurityError').hidden, true);
    assert.deepEqual(view.secrets(), ['new session old password', 'new session password', 'new session password']);
    assert.equal(view.element('btnSelfPassword').disabled, false);
  });
}

test('revoking sessions requires confirmation and rechecks the login epoch before sending', async () => {
  for (const scenario of ['cancel', 'new-session', 'closed', 'signed-out']) {
    const view = fixture();
    view.open();
    const request = view.revoke();
    assert.equal(view.confirmations.length, 1);
    if (scenario === 'new-session') view.state.epoch++;
    if (scenario === 'closed') view.close();
    if (scenario === 'signed-out') view.state.authenticated = false;
    view.confirmations[0].resolve(scenario !== 'cancel');
    await request;
    assert.equal(view.calls.length, 0, scenario);
    assert.equal(view.state.signedOut, 0, scenario);
  }
});

test('confirmed revoke sends only the self-session command and clears passwords before signing out', async () => {
  const view = fixture();
  view.open();
  view.fill();
  const request = view.revoke();
  view.confirmations[0].resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.calls[0].path, '/api/me/sessions/revoke-all');
  assert.equal(JSON.stringify(view.calls[0].body), '{}');
  assert.deepEqual(view.secrets(), ['', '', '']);
  view.calls[0].resolve({ ok: true });
  await request;
  assert.equal(view.state.signedOut, 1);
  assert.equal(view.element('selfSecurityMask').hidden, true);
});

test('signed-out users cannot open the dialog or send password and revoke requests', async () => {
  const view = fixture();
  view.state.authenticated = false;
  view.open();
  view.fill();
  await view.submit();
  await view.revoke();
  assert.equal(view.element('selfSecurityMask').hidden, true);
  assert.equal(view.calls.length, 0);
  assert.equal(view.confirmations.length, 0);
});
