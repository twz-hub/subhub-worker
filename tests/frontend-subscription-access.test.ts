import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { subscriptionTarget } from '../src/subscription-distribution.ts';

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
  const messages: string[] = [], copies: string[] = [], downloads: any[] = [];
  const window = {} as any;
  runInNewContext(moduleSource, { window, location: { origin }, URLSearchParams, AbortController });
  const access = window.SubHubSubscriptionAccess;
  let prompt: string | null | Promise<string | null> = '';
  let confirmation: boolean | Promise<boolean> = true;
  let downloadResult: boolean | undefined = true;
  access.bind({
    $: element, getSession: () => ({ ...session }), esc: escapeHtml,
    api: (path: string) => new Promise((resolve, reject) => calls.push({ path, resolve, reject })),
    post: (path: string, body: unknown) => new Promise((resolve, reject) => calls.push({ path, body, resolve, reject })),
    iconHTML: (name: string) => '<svg data-icon="' + name + '"></svg>',
    toast: (message: string) => messages.push(message),
    promptModal: async () => prompt,
    confirmModal: async () => confirmation,
    copyText: async (text: string) => { copies.push(text); return true; },
    downloadFile: async (url: string, format: string, owner: any) => {
      downloads.push({ url, format, owner }); return downloadResult;
    },
  });
  return {
    access, element, session, calls, messages, copies, downloads,
    setPrompt: (value: typeof prompt) => { prompt = value; },
    setConfirmation: (value: boolean | Promise<boolean>) => { confirmation = value; },
    setDownloadResult: (value: boolean | undefined) => { downloadResult = value; },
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

test('link rotation requires confirmation, compares the current token and replaces all generated links', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token, updated: 'before' });
  await loading;
  view.setConfirmation(false);
  await view.event('#btnRotateMySubscription');
  assert.equal(view.calls.length, 1);
  view.setConfirmation(true);
  const rotation = view.event('#btnRotateMySubscription');
  await flush();
  assert.equal(view.calls.at(-1)!.path, '/api/my/subscription/rotate');
  assert.equal((view.calls.at(-1)!.body as any).expected_token, token);
  assert.equal(view.element('#btnCopyMySubscription').disabled, true);
  assert.equal(view.element('#btnRotateMySubscription').disabled, true);
  assert.equal(view.access.getUrl('clash'), '');
  await view.event('#btnRotateMySubscription');
  assert.equal(view.calls.length, 2);
  view.calls.at(-1)!.resolve({ token: 'uk-' + 'a'.repeat(48), updated: 'after' });
  await rotation;
  assert.match(new URL(view.element('#mySubscriptionUrl').value).pathname, /uk-a{48}$/);
  assert.equal(view.element('#mySubscriptionUpdated').textContent, 'after');
  assert.equal(view.element('#btnRotateMySubscription').disabled, false);
  assert.equal(view.element('#btnCopyMySubscription').disabled, false);
});

test('pending rotation confirmation cannot mutate after an account change', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  let confirm!: (value: boolean) => void;
  view.setConfirmation(new Promise(resolve => { confirm = resolve; }));
  const rotation = view.event('#btnRotateMySubscription');
  view.expire();
  view.session.authenticated = true;
  confirm(true);
  await rotation;
  assert.equal(view.calls.length, 1);
  assert.equal(view.element('#mySubscriptionUrl').value, '');
  assert.deepEqual(view.messages, []);
});

for (const timing of ['before rotation', 'during confirmation']) {
  test(`a subscription refresh ${timing} explains why rotation needs a retry`, async () => {
    const view = fixture();
    const loading = view.access.loadMine();
    view.respond('approved', { token });
    await loading;
    let confirm!: (value: boolean) => void;
    view.setConfirmation(new Promise(resolve => { confirm = resolve; }));
    const rotate = () => view.event('#btnRotateMySubscription');
    const first = timing === 'during confirmation' ? rotate() : null;
    const refresh = view.access.loadMine();
    const rotation = first || rotate();
    if (timing === 'before rotation') confirm(true);
    await flush();
    assert.equal(view.calls.length, 2);
    view.respond('approved', { token });
    await refresh;
    if (timing === 'during confirmation') confirm(true);
    await flush();
    assert.equal(view.calls.length, 2);
    await rotation;
    assert.match(view.messages.at(-1) || '', /刷新.*重试/);
    assert.equal(view.element('#btnRotateMySubscription').disabled, false);
    assert.equal(view.element('#btnRefreshMySubscription').disabled, false);
  });
}

test('failed or stale rotation clears uncertain links and preserves a newer session', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  const rotation = view.event('#btnRotateMySubscription');
  await flush();
  view.calls.at(-1)!.reject(new Error('network result unknown'));
  await rotation;
  assert.equal(view.element('#mySubscriptionUrl').value, '');
  assert.equal(view.access.getUrl('clash'), '');
  assert.equal(view.element('#mySubscriptionError').hidden, false);
  const reloaded = view.access.loadMine();
  view.respond('approved', { token });
  await reloaded;
  const oldRotation = view.event('#btnRotateMySubscription');
  await flush();
  const pending = view.calls.at(-1)!;
  view.expire();
  view.session.authenticated = true;
  const newer = view.access.loadMine();
  view.respond('approved', { token: 'new-session' });
  await newer;
  pending.resolve({ token: 'old-session', updated: 'old' });
  await oldRotation;
  assert.match(new URL(view.element('#mySubscriptionUrl').value).pathname, /new-session$/);
  assert.equal(view.element('#btnRotateMySubscription').disabled, false);
});

test('tool bridge downloads only approved formats and links of the active session', async () => {
  const view = fixture();
  assert.equal(view.access.getUrl('clash'), '');
  assert.equal(await view.access.download('clash'), false);
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  assert.equal(view.access.getUrl('invalid'), '');
  assert.equal(await view.access.download('invalid'), false);
  assert.equal(await view.access.copy('singbox'), true);
  assert.match(view.copies.at(-1)!, /target=singbox$/);
  assert.equal(await view.access.download('base64'), true);
  assert.equal(view.downloads.length, 1);
  assert.match(view.downloads[0].url, /target=base64&download=1$/);
  assert.equal(view.downloads[0].owner.current(), true);
  view.expire();
  assert.equal(view.downloads[0].owner.current(), false);
  assert.equal(view.access.getUrl('clash'), '');
  assert.equal(await view.access.copy('clash'), false);
});

test('personal download reports an unavailable download module and permits retry', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  const click = () => view.event('#btnDownloadMySubscription', 'click', { preventDefault() {} });
  for (const result of [false, undefined]) {
    view.setDownloadResult(result);
    assert.equal(await click(), false);
    assert.match(view.messages.pop() || '', /下载失败.*重试/);
  }
  view.setDownloadResult(true);
  assert.equal(await click(), true);
  assert.match(view.messages.pop() || '', /已开始下载/);
  assert.equal(view.messages.length, 0);
});

test('aborted and expired downloads do not report missing-module failures', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  view.setDownloadResult(false);
  const aborted = view.access.download();
  view.downloads[0].owner.controller.abort();
  assert.equal(await aborted, false);
  const expired = view.access.download();
  view.expire();
  assert.equal(await expired, false);
  assert.equal(view.downloads.length, 2);
  assert.equal(view.messages.length, 0);
});

test('personal links use the public origin and selected format for copy and download', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('approved', { token });
  await loading;
  const browser = 'Mozilla/5.0 (X11; Linux x86_64; rv:137.0) Gecko/20100101 Firefox/137.0';
  for (const target of ['clash', 'singbox', 'base64']) {
    view.event('#mySubscriptionTarget', 'change', { target: { value: target } });
    await view.event('#btnDownloadMySubscription', 'click', { preventDefault() {} });
    const download = view.downloads.at(-1);
    assert.equal(subscriptionTarget(new URL(download.url), browser), target);
    assert.equal(download.format, target);
    const url = origin + '/sub/' + encodeURIComponent(token) + '?target=' + target;
    assert.equal(view.element('#mySubscriptionUrl').value, url);
    assert.equal(download.url, url + '&download=1');
    assert.equal(view.element('#btnDownloadMySubscription').href, download.url);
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

test('an unconfirmed application keeps the draft and does not leave a dead submit button', async () => {
  const view = fixture();
  const loading = view.access.loadMine();
  view.respond('none');
  await loading;
  const submit = () => view.event('#mySubscriptionForm', 'submit', { preventDefault() {} });
  view.element('#mySubscriptionNote').value = 'Draft';
  for (const subscription of [undefined, { status: 'unknown' }, { status: 'none' }]) {
    const before = view.calls.length;
    const pending = submit();
    assert.equal(view.calls.length, before + 1);
    view.calls.at(-1)!.resolve({ ok: true, subscription });
    await pending;
    assert.match(view.messages.at(-1) || '', /刷新/);
    assert.equal(view.element('#mySubscriptionNote').value, 'Draft');
    assert.equal(view.element('#btnRequestSubscription').disabled, false);
  }
  const retry = submit();
  view.respond('pending');
  await retry;
  assert.equal(view.element('#mySubscriptionForm').hidden, true);
  assert.equal(view.element('#mySubscriptionNote').value, '');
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

test('a failed or malformed review list is not displayed as a successful empty result', async () => {
  const view = fixture(true);
  const loading = view.access.loadRequests();
  view.calls.at(-1)!.resolve({ requests: [{ user_id: 'u1', username: 'alice', status: 'pending' }] });
  await loading;
  assert.match(view.element('#subscriptionRequestList').innerHTML, /alice/);
  for (const failure of ['offline', 'malformed']) {
    const refresh = view.event('#btnRefreshSubscriptionRequests');
    if (failure === 'offline') view.calls.at(-1)!.reject(new Error('offline'));
    else view.calls.at(-1)!.resolve({ ok: true });
    await refresh;
    assert.equal(view.element('#subscriptionRequestCount').textContent, '');
    assert.equal(view.element('#subscriptionRequestList').innerHTML, '');
    assert.equal(view.element('#subscriptionRequestsError').hidden, false);
    assert.match(view.element('#subscriptionRequestsError').textContent, /offline|刷新/);
    assert.equal(view.element('#btnRefreshSubscriptionRequests').disabled, false);
  }
  const retry = view.event('#btnRefreshSubscriptionRequests');
  view.calls.at(-1)!.resolve({ requests: [] });
  await retry;
  assert.match(view.element('#subscriptionRequestCount').textContent, /0 条待审核/);
  assert.match(view.element('#subscriptionRequestList').innerHTML, /暂无订阅申请/);
  assert.equal(view.element('#subscriptionRequestsError').hidden, true);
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
    view.calls.at(-1)!.resolve({ ok: true, subscription: { user_id: item.user_id, status } });
    await flush();
    assert.match(view.messages.at(-1) || '', /成功/);
    assert.equal(view.calls.at(-1)!.path, '/api/subscription-requests');
    view.calls.at(-1)!.resolve({ requests: [{ ...item, status }] });
    await reviewing;
    assert.equal(view.element('#btnRefreshSubscriptionRequests').disabled, false);
  }
});

test('an unconfirmed review reloads the list without reporting a successful decision', async () => {
  const view = fixture(true);
  const item = { user_id: 'u1', username: 'alice', status: 'pending' };
  const loading = view.access.loadRequests();
  view.calls[0].resolve({ requests: [item] });
  await loading;
  for (const subscription of [undefined, { ...item, user_id: 'u2', status: 'rejected' }, item]) {
    const review = view.event('#subscriptionRequestList', 'click', {
      target: { closest: () => ({ dataset: { reviewUser: item.user_id, reviewAction: 'reject' } }) },
    });
    await flush();
    view.calls.at(-1)!.resolve({ ok: true, subscription });
    await flush();
    assert.equal(view.calls.at(-1)!.path, '/api/subscription-requests');
    view.calls.at(-1)!.resolve({ requests: [item] });
    await review;
    assert.match(view.messages.at(-1) || '', /未能确认/);
    assert.equal(view.element('#btnRefreshSubscriptionRequests').disabled, false);
  }
});

for (const timing of ['before review', 'during confirmation']) {
  test(`an admin list refresh ${timing} prevents reviewing a replaced request`, async () => {
    const view = fixture(true);
    const item = { user_id: 'u1', username: 'alice', status: 'pending', request_note: 'first' };
    const loading = view.access.loadRequests();
    view.calls[0].resolve({ requests: [item] });
    await loading;
    let confirm!: (note: string) => void;
    view.setPrompt(new Promise<string>(resolve => { confirm = resolve; }));
    const review = () => view.event('#subscriptionRequestList', 'click', {
      target: { closest: () => ({ dataset: { reviewUser: item.user_id, reviewAction: 'approve' } }) },
    });
    const first = timing === 'during confirmation' ? review() : null;
    const refresh = view.access.loadRequests();
    const reviewing = first || review();
    if (timing === 'before review') assert.match(view.messages.at(-1) || '', /重试/);
    view.calls[1].resolve({ requests: [{ ...item, request_note: 'replacement' }] });
    await refresh;
    confirm('');
    await flush();
    assert.equal(view.calls.length, 2);
    await reviewing;
    assert.match(view.element('#subscriptionRequestList').innerHTML, /replacement/);
    assert.equal(view.element('#btnRefreshSubscriptionRequests').disabled, false);
    assert.match(view.messages.at(-1) || '', /重试/);
  });
}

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

test('ordinary users have five routes and administrator paths resolve to their overview', () => {
  const state = { page: 'dashboard', me: { authenticated: true }, runtime: null };
  const calls: string[] = [];
  const location = { hash: '#nodes' };
  const navigation = runInNewContext('(() => {' + section('const VALID_PAGES = ', '\nfunction navigateFromLocation()') +
    section('let userWorkspaceLoading', '\ninit();') +
    '; return { goto, pageFromLocation }; })()', {
    state, location, isAdmin: () => false, $$: () => [], bindUserWorkspace() {},
    history: { replaceState: (_state: unknown, _title: unknown, hash: string) => { location.hash = hash; } },
    window: { scrollTo() {}, SubHubSubscriptionAccess: { loadMine: () => calls.push('mine') },
      SubHubUserWorkspace: { load: (page: string) => calls.push(page) } },
    loadNodes: () => calls.push('nodes'), refreshSummary: () => calls.push('summary'),
    refreshPreview: () => calls.push('preview'), loadTokens: () => calls.push('tokens'),
    loadSubs: () => calls.push('subs'), loadSettings: () => calls.push('settings'),
  });
  for (const page of ['dashboard', 'nodes', 'import', 'sub', 'settings', 'invalid']) navigation.goto(page, { push: false });
  assert.equal(state.page, 'my-home');
  assert.equal(location.hash, '#my-home');
  assert.deepEqual(calls, Array(6).fill('my-home'));
  for (const page of ['my-home', 'my-subscription', 'my-nodes', 'my-tools', 'my-account']) {
    navigation.goto(page, { push: false });
    assert.equal(state.page, page);
    assert.ok(html.includes('data-page="' + page + '"'), page);
  }
  assert.deepEqual(calls.slice(-5), ['my-home', 'mine', 'my-nodes', 'my-tools', 'my-account']);
});

test('ordinary user role loading preserves a requested personal route without adding a history entry', () => {
  for (const page of ['my-home', 'my-subscription', 'my-nodes', 'my-tools', 'my-account']) {
    const location = { hash: '#' + page }, pushes: string[] = [], loads: string[] = [];
    const element = () => ({ hidden: true, textContent: '', title: '' });
    const run = runInNewContext('(() => {' +
      section('const VALID_PAGES = ', '\nfunction navigateFromLocation()') +
      section('let userWorkspaceLoading', '\ninit();') +
      section('function applyRole() {', "\n$('#topLogout').addEventListener") +
      '; return applyRole; })()', {
      state: { page: 'dashboard', runtime: null, me: { authenticated: true, username: 'member' } },
      location, isAdmin: () => false, $: element, $$: () => [], bindUserWorkspace() {},
      history: { replaceState: (_state: unknown, _title: unknown, hash: string) => { location.hash = hash; },
        pushState: (_state: unknown, _title: unknown, hash: string) => { pushes.push(hash); location.hash = hash; } },
      window: { scrollTo() {}, SubHubSubscriptionAccess: { loadMine: () => loads.push('mine') },
        SubHubUserWorkspace: { load: (name: string) => loads.push(name) } },
      document: { body: { classList: { toggle() {} } } },
      renderNodes() {}, applyRemoteHttpPolicy() {},
    });
    run();
    assert.equal(location.hash, '#' + page);
    assert.deepEqual(pushes, []);
    assert.deepEqual(loads, [page === 'my-subscription' ? 'mine' : page]);
  }
});

test('a personal workspace script that arrives after logout binds once on the next ordinary session', async () => {
  const state = { page: 'dashboard', me: { id: '', authenticated: false } };
  const bindings: string[] = [], loads: string[] = [], assets: string[] = [];
  let finish!: (loaded: boolean) => void, session: (() => { id: string }) | undefined;
  const pending = new Promise<boolean>(resolve => { finish = resolve; });
  const context = {
    state, authEpoch: 0, location: { hash: '#my-home' }, history: { replaceState() {} },
    isAdmin: () => state.me.id === 'admin', window: { scrollTo() {} }, refreshSummary() {},
    SubHubPanelDeferredAssets: { loadAsset(name: string) { assets.push(name); return pending; } },
    $() {}, $$: () => [], api() {}, post() {}, esc() {}, iconHTML() {}, toast() {}, copyText() {},
    countryLabel() {}, timeAgo() {}, confirmModal() {},
  };
  const navigate = runInNewContext('(() => {' + section('const VALID_PAGES = ', '\nfunction navigateFromLocation()') +
    section('function bindUserWorkspace() {', '\ninit();') +
    '; return page => goto(page, { push: false }); })()', context);
  navigate('my-home');
  assert.deepEqual(assets, []);
  state.me = { id: 'first', authenticated: true };
  navigate('my-home');
  context.authEpoch++;
  state.me = { id: '', authenticated: false };
  Object.assign(context.window, { SubHubUserWorkspace: {
    bind(deps: { getSession: () => { id: string } }) { session = deps.getSession; bindings.push(session().id); },
    load(page: string) { loads.push(`${session?.().id}:${page}`); },
  } });
  finish(true);
  await flush();
  state.me = { id: 'admin', authenticated: true };
  navigate('my-home');
  assert.deepEqual([bindings, loads], [[], []]);
  state.me = { id: 'second', authenticated: true };
  navigate('my-home');
  navigate('my-account');
  assert.deepEqual(assets, ['userWorkspace']);
  assert.deepEqual(bindings, ['second']);
  assert.deepEqual(loads, ['second:my-home', 'second:my-account']);
});

test('failed personal workspace loading reports a retry and clears its pending lock', async () => {
  const state = { page: 'my-home', me: { id: 'member', authenticated: true } };
  const attempts: string[] = [], messages: string[] = [], loads: string[] = [];
  const replies: Array<() => Promise<boolean>> = [async () => false, async () => { throw new Error('script_unavailable'); }, async () => true];
  const context = {
    state, authEpoch: 0, isAdmin: () => false, window: { scrollTo() {} },
    SubHubPanelDeferredAssets: { loadAsset: (name: string) => { attempts.push(name); return replies.shift()?.(); } },
    $() {}, $$() { return []; }, api() {}, post() {}, esc() {}, iconHTML() {}, toast: (message: string) => messages.push(message),
    copyText() {}, goto() {}, countryLabel() {}, timeAgo() {}, confirmModal() {},
  };
  const ensure = runInNewContext('(() => { const USER_PAGES = new Set(["my-home", "my-nodes", "my-tools", "my-account"]);' +
    section('function bindUserWorkspace() {', '\ninit();') +
    '; return ensureUserWorkspace; })()', context);

  ensure();
  await flush();
  assert.deepEqual(attempts, ['userWorkspace']);
  assert.match(messages[0], /个人工作区加载失败/);

  state.page = 'my-tools';
  ensure();
  await flush();
  assert.deepEqual(attempts, ['userWorkspace', 'userWorkspace'], 'a rejected loader must release the lock');
  assert.equal(messages.length, 2);

  context.window.SubHubUserWorkspace = { bind() {}, load: (page: string) => loads.push(page) };
  state.page = 'my-nodes';
  ensure();
  await flush();
  assert.deepEqual(loads, ['my-nodes']);
  assert.equal(messages.length, 2);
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
    SubHubSessionBoundary: {},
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
