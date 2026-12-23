import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker), end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Missing source section: ${startMarker}`);
  return source.slice(start, end);
}

function response(status = 200) {
  return { status, ok: status === 200, json: async () => ({ matched: 1, failed: 0, unmatched: 0 }),
    text: async () => 'synthetic exported nodes' };
}

function fixture() {
  const elements = new Map(), requests = [], messages = [], copied = [];
  const element = selector => {
    if (!elements.has(selector)) {
      const attributes = new Map();
      if (selector === '#btnSyncClash') attributes.set('data-remote-http', '');
      elements.set(selector, {
        disabled: false, hidden: false, value: '', textContent: '', innerHTML: selector, dataset: {}, handlers: {},
        hasAttribute: name => attributes.has(name), getAttribute: name => attributes.get(name) ?? null,
        setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
        addEventListener(name, handler) { this.handlers[name] = handler; },
      });
    }
    return elements.get(selector);
  };
  const state = { me: { authenticated: true, role: 'admin' }, selected: new Set(),
    nodes: [], tokens: [], subs: [], users: [], runtime: { remote_http_enabled: true }, page: 'sub' };
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null, subActionBusy = null;
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('function post(path, body) {', '\nfunction toast(')}
    ${section('function btnBusy(', '/* ---------------- 页面切换 ---------------- */')}
    function isAdmin() { return state.me.authenticated && state.me.role === 'admin'; }
    function applyRole() { applyRemoteHttpPolicy(); }
    function refreshSummary() { return api('/api/summary').catch(() => false); }
    ${section("$('#btnRefreshSummary').addEventListener", '\nfunction renderSummary(')}
    ${section("$('#btnCopyLinks').addEventListener", "\n$('#optExcludeDead')")}
    ${section("$('#btnSyncClash').addEventListener", "\n$('#optAutoBackup')")}
    return { expire: showAuthMask, applyRemoteHttpPolicy };
  })()`, {
    state, $: element, $$: selector => selector === '[data-remote-http]' ? [element('#btnSyncClash')] : [],
    window: {}, AbortSignal, fetch: path => new Promise((complete, fail) => requests.push({ path, complete, fail })),
    stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {}, resetScheduleForm() {},
    clearSortedNodeCache() {}, setNodeFilters() {}, renderAuthMode() {}, updateClashChip() {},
    activateImportMode() {}, iconHTML: () => '<svg></svg>', toast: message => messages.push(message),
    copyText: async text => { copied.push(text); }, loadNodes() {},
  });
  return { element, state, requests, messages, copied,
    click(id) { const button = element('#' + id); return button.handlers.click({ currentTarget: button }); },
    enterSession() {
      actions.expire();
      state.me = { authenticated: true, role: 'admin' };
      state.runtime = { remote_http_enabled: true };
      element('#authMask').hidden = true;
      actions.applyRemoteHttpPolicy();
    },
  };
}

for (const id of ['btnRefreshSummary', 'btnCopyLinks', 'btnSyncClash']) {
  for (const outcome of ['success', 'failure']) {
    test(`${id} resets on sign-out and stale ${outcome} cannot release another session action`, async () => {
      const view = fixture(), button = view.element('#' + id);
      const stale = view.click(id);
      assert.equal(button.disabled, true);
      view.enterSession();
      assert.equal(button.disabled, false);
      assert.equal(button.getAttribute('aria-busy'), null);
      const current = view.click(id);
      assert.equal(view.requests.length, 2);
      if (outcome === 'success') view.requests[0].complete(response());
      else view.requests[0].fail(new Error('Old failure'));
      await stale;
      assert.equal(button.disabled, true);
      assert.equal(button.getAttribute('aria-busy'), 'true');
      assert.deepEqual(view.messages, []);
      assert.deepEqual(view.copied, []);
      view.requests[1].complete(response());
      await current;
      assert.equal(button.disabled, false);
      assert.equal(button.getAttribute('aria-busy'), null);
    });
  }

  test(`${id} suppresses duplicate clicks and unauthorized requests`, async () => {
    const view = fixture();
    const pending = view.click(id);
    await view.click(id);
    assert.equal(view.requests.length, 1);
    view.requests[0].complete(response());
    await pending;
    view.state.me.authenticated = false;
    await view.click(id);
    assert.equal(view.requests.length, 1);
  });
}
