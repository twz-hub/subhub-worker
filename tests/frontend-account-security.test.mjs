import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../static/account-security.js', import.meta.url), 'utf8');

function fixture() {
  const elements = new Map();
  const document = { hidden: false, visibilityState: 'visible' };
  class Element {
    constructor(tag, id = '') { this.tagName = tag; this.id = id; this.hidden = false; this.value = ''; this.text = ''; this.children = []; this.parentNode = null; this.attributes = {}; this.handlers = new Map(); this.focusCalls = 0; this._disabled = false; }
    get isConnected() { return this.tagName === 'html' || this.parentNode?.isConnected === true; }
    get disabled() { return this._disabled; }
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; }
    get textContent() { return this.text + this.children.map(child => child.textContent || '').join(''); }
    set textContent(value) { this.replaceChildren(); this.text = String(value); }
    replaceChildren(...children) { for (const child of this.children) child.parentNode = null; this.children = []; this.text = ''; this.append(...children); }
    append(...children) { for (const child of children) { child.parentNode = this; this.children.push(child); } }
    appendChild(child) { this.append(child); return child; }
    addEventListener(type, callback) { this.handlers.set(type, callback); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    closest() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.inert || node.attributes['aria-hidden'] === 'true') return node; return null; }
    getClientRects() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.cssHidden) return []; return this.isConnected ? [{}] : []; }
    focus() { this.focusCalls++; if (!this.disabled && !this.closest() && this.getClientRects().length) document.activeElement = this; }
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; if (document.activeElement === this) document.activeElement = document.body; }
    click() { return this.disabled ? undefined : this.handlers.get('click')?.({ target: this }); }
    change() { return this.handlers.get('change')?.({ target: this }); }
  }
  document.documentElement = new Element('html');
  document.body = new Element('body');
  document.documentElement.appendChild(document.body);
  document.activeElement = document.body;
  for (const id of ['accountSecurity', 'accountSecurityMetrics', 'accountSecurityUser', 'accountSecurityStatus',
    'btnRefreshAccountSecurity', 'btnRevokeAccountSessions']) {
    elements.set(id, new Element(id.startsWith('btn') ? 'button' : id === 'accountSecurityUser' ? 'select' : 'div', id));
  }
  const parent = new Element('main');
  document.body.appendChild(parent);
  parent.appendChild(elements.get('accountSecurity'));
  elements.get('accountSecurity').append(...[...elements.values()].slice(1));
  document.getElementById = id => elements.get(id);
  document.createElement = tag => new Element(tag);
  function Option(text, value) { this.textContent = text; this.value = value; }
  const window = {};
  runInNewContext(source, { document, window, Option, Intl, Promise, Number, String });
  return { elements, document, parent, security: window.SubHubAccountSecurity };
}

async function focusFixture(action) {
  const view = fixture(), requests = [];
  const state = { admin: true, epoch: 1, visible: true, pending: false, confirmationTarget: null, accepted: true };
  const modal = view.document.createElement('button'); view.document.body.appendChild(modal);
  view.security.bind({
    isAdmin: () => state.admin, epoch: () => state.epoch, shouldShow: () => state.visible,
    api: path => path === '/api/security/summary'
      ? state.pending && action === 'refresh' ? new Promise((resolve, reject) => requests.push({ resolve, reject })) : Promise.resolve({ accounts: {}, protections: {} })
      : Promise.resolve(path === '/api/users' ? { users: [{ id: 'reader', username: 'reader', role: 'user' }] } : { id: 'admin' }),
    post: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
    confirmModal: async () => {
      const origin = view.document.activeElement;
      modal.focus();
      await Promise.resolve();
      (state.confirmationTarget || origin).focus();
      return state.accepted;
    },
  });
  await view.security.refresh();
  const select = view.elements.get('accountSecurityUser'); select.value = 'reader'; select.change();
  state.pending = true;
  return { ...view, state, requests, select, button: view.elements.get(action === 'refresh' ? 'btnRefreshAccountSecurity' : 'btnRevokeAccountSessions') };
}

test('account security UI uses aggregate fields and permits revoking only another account', async () => {
  assert.match(html, /id="accountSecurity"/);
  const view = fixture();
  let admin = true, epoch = 3;
  const sent = [], confirmations = [];
  view.security.bind({
    isAdmin: () => admin, epoch: () => epoch,
    api: async path => path === '/api/security/summary'
      ? { accounts: { total: 3, administrators: 1, pbkdf2_passwords: 2, legacy_sha256_passwords: 1 },
        protections: { password_min_length: 12, password_max_length: 256, pbkdf2_iterations: 100000,
          session_lifetime_days: 7, login_lockout_minutes: 5, locked_login_ips: 1, locked_login_pairs: 3, registration_throttles: 2 } }
      : path === '/api/users'
        ? { users: [{ id: 'admin-id', username: 'admin', role: 'admin' },
          { id: 'reader-id', username: '<img src=x onerror=alert(1)>', role: 'user' }] }
        : { id: 'admin-id' },
    post: async (path, body) => { sent.push({ path, body }); },
    confirmModal: async (title, message) => { confirmations.push({ title, message }); return true; },
  });
  await view.security.refresh();

  const { accountSecurity, accountSecurityMetrics: metrics, accountSecurityUser: select,
    btnRefreshAccountSecurity: refresh, btnRevokeAccountSessions: revoke } = Object.fromEntries(view.elements);
  assert.equal(accountSecurity.hidden, false);
  assert.equal(metrics.children.length, 11);
  assert.ok(metrics.children.some(item => item.children[1].textContent === '1'));
  assert.equal(select.children.length, 2);
  assert.equal(select.children[0].value, '');
  assert.equal(select.children[1].textContent, '<img src=x onerror=alert(1)> · 普通用户');
  assert.equal(refresh.disabled, false);

  select.value = 'reader-id';
  select.change();
  assert.equal(revoke.disabled, false);
  await revoke.click();
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ path: '/api/security/revoke-sessions', body: { user_id: 'reader-id' } }]);
  assert.equal(confirmations.length, 1);
  assert.match(view.elements.get('accountSecurityStatus').textContent, /登录会话已撤销/);

  admin = false;
  view.security.clear();
  assert.equal(accountSecurity.hidden, true);
  assert.equal(metrics.children.length, 0);
});

test('target account selector is disabled when no other account can be selected', async () => {
  const view = fixture();
  view.security.bind({
    isAdmin: () => true, epoch: () => 1,
    api: async path => path === '/api/security/summary' ? { accounts: {}, protections: {} }
      : path === '/api/users' ? { users: [] } : { id: 'admin' },
    post: async () => {}, confirmModal: async () => true,
  });
  await view.security.refresh();
  assert.equal(view.elements.get('accountSecurityUser').children.length, 1);
  assert.equal(view.elements.get('accountSecurityUser').disabled, true);
  assert.equal(view.elements.get('btnRevokeAccountSessions').disabled, true);
});

test('in-flight security summaries cannot repaint a different login session', async () => {
  const view = fixture();
  let epoch = 1, finishSummary;
  view.security.bind({
    isAdmin: () => true, epoch: () => epoch,
    api: path => path === '/api/security/summary' ? new Promise(resolve => { finishSummary = resolve; })
      : Promise.resolve(path === '/api/users' ? { users: [] } : { id: 'admin' }),
    post: async () => {}, confirmModal: async () => true,
  });
  const pending = view.security.refresh();
  epoch++;
  finishSummary({ accounts: {}, protections: {} });
  await pending;
  assert.equal(view.elements.get('accountSecurityMetrics').children.length, 0);
  assert.equal(view.elements.get('accountSecurityStatus').textContent, '正在读取安全状态');
});

test('security refresh respects the active settings category at start and after loading', async () => {
  const view = fixture();
  let category = 'runtime', finishSummary;
  view.security.bind({
    isAdmin: () => true, shouldShow: () => category === 'all' || category === 'access', epoch: () => 1,
    api: path => path === '/api/security/summary' ? new Promise(resolve => { finishSummary = resolve; })
      : Promise.resolve(path === '/api/users' ? { users: [] } : { id: 'admin' }),
  });
  const root = view.elements.get('accountSecurity');
  const pending = view.security.refresh();
  assert.equal(root.hidden, true);
  finishSummary({ accounts: {}, protections: {} });
  await pending;
  assert.equal(root.hidden, true);
  assert.equal(view.elements.get('accountSecurityMetrics').children.length, 11);
  assert.equal(view.elements.get('btnRefreshAccountSecurity').disabled, false);

  category = 'access';
  const visiblePending = view.security.refresh();
  assert.equal(root.hidden, false);
  finishSummary({ accounts: {}, protections: {} });
  await visiblePending;
  assert.equal(root.hidden, false);
});

test('a late security response follows category changes made during the request', async () => {
  const view = fixture();
  let category = 'all', finishSummary;
  view.security.bind({
    isAdmin: () => true, shouldShow: () => category === 'all' || category === 'access', epoch: () => 1,
    api: path => path === '/api/security/summary' ? new Promise(resolve => { finishSummary = resolve; })
      : Promise.resolve(path === '/api/users' ? { users: [] } : { id: 'admin' }),
  });
  const root = view.elements.get('accountSecurity');
  const pending = view.security.refresh();
  assert.equal(root.hidden, false);
  category = 'data';
  finishSummary({ accounts: {}, protections: {} });
  await pending;
  assert.equal(root.hidden, true);

  const hiddenPending = view.security.refresh();
  assert.equal(root.hidden, true);
  category = 'access';
  finishSummary({ accounts: {}, protections: {} });
  await hiddenPending;
  assert.equal(root.hidden, false);
});

test('a failed security refresh cannot reveal a newly hidden settings category', async () => {
  const view = fixture();
  let visible = true, failSummary;
  view.security.bind({
    isAdmin: () => true, shouldShow: () => visible, epoch: () => 1,
    api: path => path === '/api/security/summary' ? new Promise((_, reject) => { failSummary = reject; })
      : Promise.resolve(path === '/api/users' ? { users: [] } : { id: 'admin' }),
  });
  const pending = view.security.refresh();
  visible = false;
  failSummary(new Error('temporary failure'));
  await pending;
  assert.equal(view.elements.get('accountSecurity').hidden, true);
  assert.equal(view.elements.get('btnRefreshAccountSecurity').disabled, false);
});

test('clear keeps security hidden when an old visible-category request completes', async () => {
  const view = fixture();
  let finishSummary;
  view.security.bind({
    isAdmin: () => true, shouldShow: () => true, epoch: () => 1,
    api: path => path === '/api/security/summary' ? new Promise(resolve => { finishSummary = resolve; })
      : Promise.resolve(path === '/api/users' ? { users: [] } : { id: 'admin' }),
  });
  const pending = view.security.refresh();
  view.security.clear();
  finishSummary({ accounts: {}, protections: {} });
  await pending;
  assert.equal(view.elements.get('accountSecurity').hidden, true);
  assert.equal(view.elements.get('accountSecurityMetrics').children.length, 0);
  assert.equal(view.elements.get('btnRefreshAccountSecurity').disabled, true);
});

test('clearing during a session revocation releases busy and isolates the old request finally', async () => {
  const view = fixture();
  let admin = true, epoch = 1;
  const requests = [];
  view.security.bind({
    isAdmin: () => admin, epoch: () => epoch,
    api: async path => path === '/api/security/summary' ? { accounts: {}, protections: {} }
      : path === '/api/users' ? { users: [
        { id: 'reader-one', username: 'reader-one', role: 'user' },
        { id: 'reader-two', username: 'reader-two', role: 'user' },
      ] } : { id: 'admin-id' },
    post: (path, body) => new Promise((resolve, reject) => requests.push({ path, body, resolve, reject })),
    confirmModal: async () => true,
  });
  await view.security.refresh();
  const select = view.elements.get('accountSecurityUser');
  const revoke = view.elements.get('btnRevokeAccountSessions');

  select.value = 'reader-one';
  await select.change();
  const oldRequest = revoke.click();
  for (let attempt = 0; attempt < 50 && requests.length < 1; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(revoke.disabled, true);

  admin = false;
  epoch++;
  view.security.clear();
  admin = true;
  epoch++;
  await view.security.refresh();
  select.value = 'reader-two';
  await select.change();
  const newRequest = revoke.click();
  for (let attempt = 0; attempt < 50 && requests.length < 2; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.user_id, 'reader-two');

  requests[0].reject(new Error('old session failure'));
  await oldRequest;
  assert.equal(revoke.disabled, true);
  assert.notEqual(view.elements.get('accountSecurityStatus').textContent, 'old session failure');

  requests[1].resolve();
  await newRequest;
  assert.equal(revoke.disabled, false);
  assert.match(view.elements.get('accountSecurityStatus').textContent, /reader-two 的登录会话已撤销/);
});

for (const action of ['refresh', 'revoke']) {
  test(`focused account security ${action} restores its action after success or failure`, async () => {
    for (const outcome of ['success', 'failure']) {
      const view = await focusFixture(action);
      view.button.focus();
      const pending = view.button.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(view.requests.length, 1);
      assert.equal(view.button.disabled, true);
      assert.equal(view.document.activeElement, view.document.body);
      const before = view.button.focusCalls;
      if (outcome === 'failure') view.requests[0].reject(new Error('temporary failure'));
      else view.requests[0].resolve({ accounts: {}, protections: {} });
      await pending;
      assert.equal(view.button.disabled, false);
      assert.equal(view.document.activeElement, view.button, `${action}/${outcome}`);
      assert.equal(view.button.focusCalls, before + 1);
    }
  });

  test(`account security ${action} never restores external, hidden or stale-session focus`, async () => {
    const scenarios = ['external', 'unfocused', 'retained', 'clear', 'epoch', 'unauthorized', 'hidden-button', 'hidden-root', 'hidden-parent', 'inert', 'aria-hidden', 'css-hidden', 'hidden-page', 'hidden-visibility', 'disconnected'];
    if (action === 'refresh') scenarios.push('category');
    else scenarios.push('selection-invalid', 'confirmation-external');
    for (const scenario of scenarios) for (const outcome of ['success', 'failure']) {
      const view = await focusFixture(action);
      const outside = view.document.createElement('button'); view.document.body.appendChild(outside);
      if (scenario === 'unfocused') outside.focus(); else view.button.focus();
      if (scenario === 'confirmation-external') view.state.confirmationTarget = outside;
      const pending = view.button.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(view.requests.length, 1);
      const before = view.button.focusCalls;
      if (scenario === 'external') outside.focus();
      else if (scenario === 'retained') view.document.activeElement = view.button;
      else if (scenario === 'clear') view.security.clear();
      else if (scenario === 'epoch') view.state.epoch++;
      else if (scenario === 'unauthorized') view.state.admin = false;
      else if (scenario === 'hidden-button') view.button.hidden = true;
      else if (scenario === 'hidden-root') { view.elements.get('accountSecurity').hidden = true; view.state.visible = false; }
      else if (scenario === 'hidden-parent') view.parent.hidden = true;
      else if (scenario === 'inert') view.parent.inert = true;
      else if (scenario === 'aria-hidden') view.parent.setAttribute('aria-hidden', 'true');
      else if (scenario === 'css-hidden') view.parent.cssHidden = true;
      else if (scenario === 'hidden-page') view.document.hidden = true;
      else if (scenario === 'hidden-visibility') view.document.visibilityState = 'hidden';
      else if (scenario === 'disconnected') view.button.remove();
      else if (scenario === 'category') view.state.visible = false;
      else if (scenario === 'selection-invalid') { view.select.value = ''; view.select.change(); }
      else if (scenario === 'confirmation-external') view.document.activeElement = view.document.body;
      const expected = view.document.activeElement;
      if (outcome === 'failure') view.requests[0].reject(new Error('temporary failure'));
      else view.requests[0].resolve({ accounts: {}, protections: {} });
      await pending;
      const context = `${action}/${scenario}/${outcome}`;
      assert.equal(view.document.activeElement, expected, context);
      assert.equal(view.button.focusCalls, before, context);
    }
  });
}
