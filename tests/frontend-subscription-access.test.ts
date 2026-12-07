import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const moduleSource = readFileSync(new URL('../static/subscription-access.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const origin = 'https://panel.example.invalid';
const token = 'synthetic token/one';
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
  char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
const flush = () => new Promise(resolve => setImmediate(resolve));

function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'expected ' + startMarker);
  return app.slice(start, end);
}

function fixture(admin = false) {
  const elements = new Map<string, any>();
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', textContent: '', innerHTML: '', href: '', hidden: false, disabled: false,
      dataset: {}, listeners: {} as Record<string, Function>,
      removeAttribute(attribute: string) { delete this[attribute]; },
      addEventListener(event: string, listener: Function) { this.listeners[event] = listener; },
    });
    return elements.get(selector);
  };
  const session = { epoch: 0, authenticated: true, admin };
  const calls: Array<{ path: string; body?: unknown; resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  const messages: string[] = [], copies: string[] = [];
  const window = {} as any;
  runInNewContext(moduleSource, { window, location: { origin }, URLSearchParams });
  const access = window.SubHubSubscriptionAccess;
  let prompt: string | null = '';
  access.bind({
    $: element, getSession: () => ({ ...session }), esc: escapeHtml,
    api: (path: string) => new Promise((resolve, reject) => calls.push({ path, resolve, reject })),
    post: (path: string, body: unknown) => new Promise((resolve, reject) => calls.push({ path, body, resolve, reject })),
    iconHTML: (name: string) => '<svg data-icon="' + name + '"></svg>',
    toast: (message: string) => messages.push(message),
    promptModal: async () => prompt,
    copyText: async (text: string) => { copies.push(text); return true; },
  });
  return {
    access, element, session, calls, messages, copies,
    setPrompt: (value: string | null) => { prompt = value; },
    expire() { session.epoch++; session.authenticated = false; access.clear(); },
    event: (selector: string, event = 'click', payload = {}) => element(selector).listeners[event](payload),
    respond(status: string, extra = {}) { calls.at(-1)!.resolve({ subscription: { status, ...extra } }); },
  };
}

test('personal access renders every state and exposes URLs only after approval', async () => {
  const view = fixture();
  for (const status of ['none', 'pending', 'approved', 'rejected', 'disabled']) {
    const loading = view.access.loadMine();
    assert.equal(view.calls.at(-1)!.path, '/api/my/subscription');
    view.respond(status, { token, request_note: '<img>', review_note: 'Review reason', updated: '2026-11-29' });
    await loading;
    assert.equal(view.element('#mySubscriptionForm').hidden, ['pending', 'approved'].includes(status));
    assert.equal(view.element('#mySubscriptionApproved').hidden, status !== 'approved');
    assert.equal(view.element('#mySubscriptionUrl').value.includes('/sub/'), status === 'approved');
    assert.equal(view.element('#btnCopyMySubscription').disabled, status !== 'approved');
    assert.equal(!!view.element('#btnDownloadMySubscription').href, status === 'approved');
    assert.equal(view.element('#mySubscriptionRequestNote').textContent, '<img>');
    assert.equal(view.element('#mySubscriptionReviewNote').textContent, 'Review reason');
  }
});

test('personal links use the public origin and selected format for copy and download', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  for (const [target, suffix] of [['clash', ''], ['singbox', '?target=singbox'], ['base64', '?target=base64']]) {
    view.event('#mySubscriptionTarget', 'change', { target: { value: target } });
    const url = origin + '/sub/' + encodeURIComponent(token) + suffix;
    assert.equal(view.element('#mySubscriptionUrl').value, url);
    assert.equal(view.element('#btnDownloadMySubscription').href, url + (suffix ? '&' : '?') + 'download=1');
    await view.event('#btnCopyMySubscription');
    assert.equal(view.copies.at(-1), url);
  }
  assert.match(view.element('#mySubscriptionFormatNote').textContent, /不保留分组/);
  view.event('#mySubscriptionTarget', 'change', { target: { value: 'other' } });
  assert.equal(view.element('#mySubscriptionTarget').value, 'clash');
});

test('application submission prevents repeats and pending users cannot reapply', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('none');
  await loading;
  view.element('#mySubscriptionNote').value = ' My reason ';
  const submission = view.event('#mySubscriptionForm', 'submit', { preventDefault() {} });
  assert.equal(view.calls.at(-1)!.path, '/api/my/subscription/request');
  assert.equal(JSON.stringify(view.calls.at(-1)!.body), JSON.stringify({ note: 'My reason' }));
  await view.event('#mySubscriptionForm', 'submit', { preventDefault() {} });
  await view.access.loadMine();
  assert.equal(view.calls.length, 2);
  view.respond('pending', { request_note: 'My reason' });
  await submission;
  assert.equal(view.element('#mySubscriptionForm').hidden, true);
  assert.equal(view.element('#mySubscriptionNote').value, '');
  await view.event('#mySubscriptionForm', 'submit', { preventDefault() {} });
  assert.equal(view.calls.length, 2);
});

test('conflicting application reports the server error and retains the unsaved draft', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('none');
  await loading;
  view.element('#mySubscriptionNote').value = 'Unsaved application';
  const submission = view.event('#mySubscriptionForm', 'submit', { preventDefault() {} });
  view.calls.at(-1)!.reject(new Error('申请正在审核中，无法重复提交'));
  await submission;
  assert.deepEqual(view.messages, ['申请正在审核中，无法重复提交']);
  assert.equal(view.element('#mySubscriptionNote').value, 'Unsaved application');
  assert.equal(view.element('#btnRequestSubscription').disabled, false);
  assert.equal(view.element('#btnRefreshMySubscription').disabled, false);
});

test('account switching clears links and discards both stale successes and failures', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  const success = view.access.loadMine();
  const failure = view.access.loadMine();
  view.expire();
  assert.equal(view.element('#mySubscriptionUrl').value, '');
  assert.equal(view.element('#btnDownloadMySubscription').href, undefined);
  view.session.authenticated = true;
  const current = view.access.loadMine();
  view.respond('pending');
  await current;
  view.calls[1].resolve({ subscription: { status: 'approved', token: 'old-account-token' } });
  view.calls[2].reject(new Error('old account failure'));
  await Promise.all([success, failure]);
  assert.equal(view.element('#mySubscriptionStatus').textContent, '待审核');
  assert.equal(view.element('#mySubscriptionError').hidden, true);
  assert.equal(view.element('#mySubscriptionUrl').value, '');
  assert.equal(view.element('#btnRefreshMySubscription').disabled, false);
});

test('failed status refresh removes previously approved link and latest response wins', async () => {
  const view = fixture();
  const older = view.access.loadMine();
  const newer = view.access.loadMine();
  view.respond('approved', { token });
  await newer;
  view.calls[0].resolve({ subscription: { status: 'pending' } });
  await older;
  assert.equal(view.element('#mySubscriptionApproved').hidden, false);
  const failure = view.access.loadMine();
  view.calls.at(-1)!.reject(new Error('offline'));
  await failure;
  assert.equal(view.element('#mySubscriptionUrl').value, '');
  assert.equal(view.element('#mySubscriptionError').textContent, 'offline');
});

test('admin request list escapes notes and supports approval and disable with refresh', async () => {
  const view = fixture(true);
  const loading = view.access.loadRequests();
  const item = { user_id: 'u1', username: '<img>', status: 'pending', request_note: '<script>', updated: '2026-11-29' };
  view.calls.at(-1)!.resolve({ requests: [item] });
  await loading;
  assert.match(view.element('#subscriptionRequestList').innerHTML, /&lt;img&gt;/);
  assert.doesNotMatch(view.element('#subscriptionRequestList').innerHTML, /<img>|<script>/);
  for (const [action, status] of [['approve', 'approved'], ['disable', 'disabled']]) {
    const reviewing = view.event('#subscriptionRequestList', 'click', {
      target: { closest: () => ({ dataset: { reviewUser: 'u1', reviewAction: action } }) },
    });
    await flush();
    assert.equal(view.calls.at(-1)!.path, '/api/subscription-requests/review');
    assert.equal(JSON.stringify(view.calls.at(-1)!.body), JSON.stringify({ user_id: 'u1', action, note: '' }));
    view.calls.at(-1)!.resolve({ ok: true });
    await flush();
    assert.equal(view.calls.at(-1)!.path, '/api/subscription-requests');
    view.calls.at(-1)!.resolve({ requests: [{ ...item, status }] });
    await reviewing;
    assert.equal(view.element('#btnRefreshSubscriptionRequests').disabled, false);
  }
});

test('user cannot request administrator data and stale admin lists cannot repopulate after logout', async () => {
  const user = fixture();
  await user.access.loadRequests();
  assert.equal(user.calls.length, 0);
  const admin = fixture(true);
  await admin.access.loadMine();
  assert.equal(admin.calls.length, 0);
  const pending = admin.access.loadRequests();
  admin.expire();
  admin.calls[0].resolve({ requests: [{ user_id: 'private-id', username: 'private-user', status: 'pending' }] });
  await pending;
  assert.equal(admin.element('#subscriptionRequestList').textContent, '');
  assert.doesNotMatch(admin.element('#subscriptionRequestList').innerHTML, /private-user/);
});

test('ordinary user routes resolve to personal subscription without administrator API actions', () => {
  const state = { page: 'dashboard', me: { authenticated: true }, runtime: null };
  const calls: string[] = [];
  const location = { hash: '#nodes' };
  const navigation = runInNewContext('(() => {' + section('const VALID_PAGES = ', '\nfunction navigateFromLocation()') +
    '; return { goto, pageFromLocation }; })()', {
    state, location, isAdmin: () => false, $$: () => [],
    history: { replaceState: (_state: unknown, _title: unknown, hash: string) => { location.hash = hash; } },
    window: { scrollTo() {}, SubHubSubscriptionAccess: { loadMine: () => calls.push('mine') } },
    loadNodes: () => calls.push('nodes'), refreshSummary: () => calls.push('summary'),
    refreshPreview: () => calls.push('preview'), loadTokens: () => calls.push('tokens'),
    loadSubs: () => calls.push('subs'), loadSettings: () => calls.push('settings'),
  });
  for (const page of ['dashboard', 'nodes', 'import', 'sub', 'settings', 'invalid']) navigation.goto(page, { push: false });
  assert.equal(state.page, 'my-subscription');
  assert.equal(location.hash, '#my-subscription');
  assert.deepEqual(calls, Array(6).fill('mine'));
});

test('ordinary user initialization skips all inventory, settings and preview requests', async () => {
  const calls: string[] = [];
  const init = runInNewContext('(() => {' + section('async function init() {', '\nwindow.SubHubSubscriptionAccess?.bind') +
    '; return init; })()', {
    authEpoch: 0, applyTheme() {}, $$: () => [], isAdmin: () => false,
    loadMe: async () => true, pageFromLocation: () => 'my-subscription',
    goto: (page: string) => calls.push(page),
    loadCountries: () => calls.push('countries'), refreshSummary: () => calls.push('summary'),
    loadNodes: () => calls.push('nodes'), loadTokens: () => calls.push('tokens'),
    refreshPreview: () => calls.push('preview'), loadSubs: () => calls.push('subs'), loadSettings: () => calls.push('settings'),
  });
  await init();
  assert.deepEqual(calls, ['my-subscription']);
});

test('registration validates inputs and returns to login without treating the accepted request as a session', async () => {
  const elements = new Map<string, any>();
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, { value: '', hidden: false, disabled: false, textContent: '', focus() {} });
    return elements.get(selector);
  };
  const calls: Array<{ path: string; body: unknown }> = [];
  const state = { authMode: 'login' };
  let initialized = 0;
  const actions = runInNewContext('(() => { let setupRequired = false, authEpoch = 0; ' +
    section('function setAuthPasswordVisible(', "\n$('#authGo').addEventListener") +
    '; return { tryLogin, switchAuthMode }; })()', {
    state, $: element, AbortSignal, btnBusy: (button: any, busy: boolean) => { button.disabled = busy; },
    toast() {}, iconHTML: () => '<svg></svg>', init: async () => { initialized++; },
    fetch: async (path: string, options: RequestInit) => {
      calls.push({ path, body: JSON.parse(String(options.body)) });
      return { ok: true, json: async () => ({ ok: true, username: 'member', role: 'user' }) };
    },
  });
  element('#authUsername').value = 'member';
  actions.switchAuthMode('register');
  assert.equal(element('#authConfirmRow').hidden, false);
  element('#authPassword').value = 'short';
  await actions.tryLogin();
  assert.equal(calls.length, 0);
  element('#authPassword').value = 'long-enough-password';
  element('#authConfirmPassword').value = 'mismatch';
  await actions.tryLogin();
  assert.equal(calls.length, 0);
  element('#authConfirmPassword').value = 'long-enough-password';
  await actions.tryLogin();
  assert.equal(calls[0].path, '/api/register');
  assert.equal(element('#authConfirmPassword').value, '');
  assert.equal(initialized, 0);
  assert.equal(state.authMode, 'login');
  element('#authPassword').value = 'short';
  await actions.tryLogin();
  assert.equal(calls[1].path, '/api/login');
  assert.equal(initialized, 1);
  assert.ok(html.indexOf('/subscription-access.js') < html.indexOf('/app.js'));
});
