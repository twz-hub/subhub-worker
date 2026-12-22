import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../static/account-security.js', import.meta.url), 'utf8');

function fixture() {
  const elements = new Map();
  for (const id of ['accountSecurity', 'accountSecurityMetrics', 'accountSecurityUser', 'accountSecurityStatus',
    'btnRefreshAccountSecurity', 'btnRevokeAccountSessions']) {
    const handlers = new Map();
    elements.set(id, { id, hidden: false, disabled: false, value: '', textContent: '', children: [],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(type, callback) { handlers.set(type, callback); },
      click() { return handlers.get('click')?.({ target: this }); },
      change() { return handlers.get('change')?.({ target: this }); },
    });
  }
  const document = {
    getElementById: id => elements.get(id),
    createElement: tag => ({ tag, className: '', textContent: '', value: '', children: [],
      append(...children) { this.children.push(...children); }, appendChild(child) { this.children.push(child); return child; } }),
  };
  function Option(text, value) { this.textContent = text; this.value = value; }
  const window = {};
  runInNewContext(source, { document, window, Option, Intl, Promise, Number, String });
  return { elements, security: window.SubHubAccountSecurity };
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
