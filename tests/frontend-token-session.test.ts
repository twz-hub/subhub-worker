import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const token = { id: 'synthetic-admin-token', token: 'sk-' + 'a'.repeat(48), remark: 'Admin token', created: '2026-12-05' };

function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'expected ' + startMarker);
  return app.slice(start, end);
}

function response(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

function fixture() {
  const elements = new Map<string, any>();
  const element = (selector: string) => {
    if (!elements.has(selector)) {
      let html = '', text = '';
      elements.set(selector, { value: '', hidden: true, disabled: false,
        get innerHTML() { return html; },
        set innerHTML(value: string) { html = value; text = ''; },
        get textContent() { return text; },
        set textContent(value: string) { text = value; html = ''; },
      });
    }
    return elements.get(selector);
  };
  element('#authMask').hidden = true;
  const state = { me: { authenticated: true, username: 'admin', role: 'admin' },
    tokens: [] as Array<typeof token>, selected: new Set(), summary: null, exportTarget: 'clash' };
  const requests: Array<{ path: string; complete: (reply: ReturnType<typeof response>) => void }> = [];
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${section('function esc(s) {', 'function timeAgo(s) {')}
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('function subscriptionUrl(token, origin', 'function updateExportControls() {')}
    ${section('let tokenLoadRequest = 0;', "$('#btnCreateToken').addEventListener")}
    ${section('function isAdmin() {', 'async function loadMe() {')}
    ${section('async function init() {', 'window.SubHubSubscriptionAccess?.bind')}
    return { api, loadTokens, init, expire: showAuthMask, get epoch() { return authEpoch; } };
  })()`, {
    state, $: element, $$: () => [], window: {}, AbortSignal,
    location: { origin: 'https://panel.example.invalid', hostname: 'panel.example.invalid' },
    fetch: (path: string) => new Promise(resolve => requests.push({ path, complete: resolve })),
    setTimeout() {}, stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {},
    resetScheduleForm() {}, btnBusy() {}, setNodeFilters() {}, applyRole() {}, renderAuthMode() {}, clearSortedNodeCache() {},
    iconHTML: () => '<svg></svg>', applyTheme() {}, loadMe: async () => true,
    pageFromLocation: () => 'my-subscription', goto() {},
    loadCountries() {}, refreshSummary() {}, loadNodes() {}, refreshPreview() {}, loadSubs() {}, loadSettings() {},
  }) as { api(path: string): Promise<unknown>; loadTokens(): Promise<void>; init(): Promise<void>; expire(): void; epoch: number };
  return { ...actions, state, element, requests, actions,
    loginAs(role: string, authenticated = true) {
      state.me = { role, authenticated, username: role };
      element('#authMask').hidden = !authenticated;
    } };
}

async function expireBetweenApiAndTokenRender(view: ReturnType<typeof fixture>) {
  const loading = view.loadTokens();
  const expiring = view.api('/api/settings');
  assert.deepEqual(view.requests.map(request => request.path), ['/api/tokens', '/api/settings']);
  // Both JSON promises settle together: token API validation runs before the
  // 401 clears the session, and the token caller resumes after that cleanup.
  view.requests[0].complete(response(200, { tokens: [token] }));
  view.requests[1].complete(response(401, { auth: true, error: 'Expired session' }));
  const results = await Promise.allSettled([loading, expiring]);
  assert.equal(results[1].status, 'rejected');
  assert.equal(view.actions.epoch, 1);
  assert.equal(view.state.me.authenticated, false);
  assert.equal(view.element('#authMask').hidden, false);
}

test('a concurrent 401 cannot repopulate administrator tokens after login cleanup', async () => {
  const view = fixture();
  await expireBetweenApiAndTokenRender(view);
  assert.equal(view.state.tokens.length, 0);
  assert.equal(view.element('#tokenList').innerHTML, '');
});

test('ordinary user initialization after the token race leaves no administrator token in memory or DOM', async () => {
  const view = fixture();
  await expireBetweenApiAndTokenRender(view);
  view.loginAs('user');
  await view.init();
  assert.equal(view.requests.length, 2, 'ordinary initialization must not request administrator tokens');
  assert.equal(view.state.tokens.length, 0);
  assert.equal(view.element('#tokenList').innerHTML, '');
});

test('anonymous and ordinary accounts cannot start a token request', async () => {
  const view = fixture();
  view.loginAs('user');
  const ordinary = view.loadTokens();
  if (view.requests.length) view.requests[0].complete(response(200, { tokens: [token] }));
  await ordinary;
  view.loginAs('admin', false);
  const beforeAnonymous = view.requests.length;
  const anonymous = view.loadTokens();
  if (view.requests.length > beforeAnonymous) view.requests[beforeAnonymous].complete(response(200, { tokens: [token] }));
  await anonymous;
  assert.equal(view.requests.length, 0);
  assert.equal(view.state.tokens.length, 0);
  assert.equal(view.element('#tokenList').innerHTML, '');
});

test('an in-flight token response is discarded after administrator access is lost', async () => {
  const view = fixture();
  const loading = view.loadTokens();
  view.loginAs('user');
  view.requests[0].complete(response(200, { tokens: [token] }));
  await loading;
  assert.equal(view.state.tokens.length, 0);
  assert.equal(view.element('#tokenList').innerHTML, '');
});

test('a current administrator still receives usable token links', async () => {
  const view = fixture();
  const loading = view.loadTokens();
  assert.equal(view.requests[0].path, '/api/tokens');
  view.requests[0].complete(response(200, { tokens: [token] }));
  await loading;
  assert.equal(view.state.tokens[0].token, token.token);
  assert.match(view.element('#tokenList').innerHTML, new RegExp('/sub/' + token.token));
});

test('a later administrator token request wins when an older API response arrives last', async () => {
  const view = fixture();
  const older = view.loadTokens(), newer = view.loadTokens();
  const nextToken = { ...token, id: 'new-token', token: 'sk-' + 'b'.repeat(48) };
  view.requests[1].complete(response(200, { tokens: [nextToken] }));
  await newer;
  view.requests[0].complete(response(200, { tokens: [token] }));
  await older;
  assert.equal(view.state.tokens[0].token, nextToken.token);
  assert.match(view.element('#tokenList').innerHTML, new RegExp('/sub/' + nextToken.token));
  assert.ok(!view.element('#tokenList').innerHTML.includes(token.token));
});
