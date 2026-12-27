import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return app.slice(start, end);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  const elements = new Map<string, any>();
  const remoteIds = ['importTabUrl', 'subUrl', 'subName', 'btnImportSub', 'setAutoSync',
    'clashApiUrl', 'clashApiSecret', 'clashSyncMin', 'btnSaveClash', 'btnSyncClash'];
  for (const id of [...remoteIds, 'btnRefreshSubs', 'importTabPaste', 'importPolicyNotice', 'settingsPolicyNotice',
    'clashStatusChip', 'clashSyncResult', 'btnImportPaste', 'pasteBox', 'previewMask']) {
    const attrs = new Map<string, string>();
    if (remoteIds.includes(id)) attrs.set('data-remote-http', '');
    const listeners = new Map<string, (event?: any) => Promise<unknown>>();
    elements.set('#' + id, { id, dataset: {}, disabled: false, value: '', innerHTML: id, textContent: '', hidden: false,
      hasAttribute: (key: string) => attrs.has(key), getAttribute: (key: string) => attrs.get(key),
      setAttribute: (key: string, value: string) => attrs.set(key, value),
      addEventListener: (name: string, fn: (event?: any) => Promise<unknown>) => listeners.set(name, fn), listeners });
  }
  const sync = { dataset: { sync: 'synthetic-sub' }, disabled: false, innerHTML: '',
    hasAttribute: (key: string) => ['data-remote-http', 'data-sync'].includes(key) };
  elements.set('#source-sync', sync);
  const state = { runtime: null as any, settings: { auto_sync_min: 60, clash_api_url: 'https://controller.example.test' },
    me: { authenticated: true, role: 'admin' }, page: 'settings',
    subs: [{ id: 'synthetic-sub', name: 'Synthetic saved source', url: 'https://provider.example.test/sub' }] };
  const messages: string[] = [], requests: Array<{ path: string; data: unknown }> = [];
  const modes: string[] = [];
  const context: any = {
    state, authEpoch: 0, subActionBusy: false, subLoadRequest: 0, subPendingRequest: null,
    buttonFeedback: button => button._subhubFeedback || (button._subhubFeedback = { busy: false }),
    isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    $: (selector: string) => elements.get(selector),
    $$: (selector: string) => selector === '[data-remote-http]'
      ? [...remoteIds.map(id => elements.get('#' + id)), sync] : [],
    toast: (message: string) => messages.push(message),
    iconHTML: () => '', updateClashChip: () => {},
    activateImportMode: (tab: { id: string }) => modes.push(tab.id),
    post: async (path: string, data: unknown) => { requests.push({ path, data }); return {}; },
    loadSettings: () => {}, loadSubs: () => {}, loadNodes: () => {}, refreshSummary: () => {},
    loadCountries: () => {}, refreshPreview: () => {},
  };
  const helper = section('function btnBusy(', '/* ---------------- 页面切换 ---------------- */');
  const script = helper + '\n' +
    section("$('#btnSaveClash').addEventListener", "\n$('#optAutoBackup')") + '\n' +
    section("$('#setAutoSync').addEventListener", '\nlet tokenLoadRequest') + '\n' +
    section("$('#importUrlForm').addEventListener", "\n$('#tokenRemark')");
  const formListeners = new Map<string, (event?: any) => Promise<unknown>>();
  elements.set('#importUrlForm', { addEventListener: (name: string, fn: (event?: any) => Promise<unknown>) => formListeners.set(name, fn) });
  const exports = runInNewContext(script + '\n({ applyRemoteHttpPolicy, remoteHttpAvailable, btnBusy })', context);
  return { elements, state, context, messages, requests, modes, ...exports,
    sync, formListeners, remoteIds };
}

test('remote UI defaults closed and requires an explicit runtime boolean plus administrator', () => {
  const view = harness();
  for (const runtime of [null, {}, { remote_http_enabled: false }, { remote_http_enabled: 'true' }]) {
    view.state.runtime = runtime;
    view.applyRemoteHttpPolicy();
    assert.equal(view.remoteHttpAvailable(), false);
    for (const id of view.remoteIds) assert.equal(view.elements.get('#' + id).disabled, true, id);
    assert.equal(view.sync.disabled, true);
    assert.equal(view.elements.get('#importPolicyNotice').hidden, false);
    assert.equal(view.elements.get('#btnImportPaste').disabled, false);
  }
  view.state.runtime = { remote_http_enabled: true };
  view.applyRemoteHttpPolicy();
  assert.equal(view.remoteHttpAvailable(), true);
  assert.equal(view.elements.get('#btnImportSub').disabled, false);
  view.state.me.authenticated = false;
  view.applyRemoteHttpPolicy();
  assert.equal(view.elements.get('#btnImportSub').disabled, true);
});

test('programmatic remote submit and settings events send zero requests while policy is closed', async () => {
  const view = harness();
  await view.formListeners.get('submit')!({ preventDefault() {} });
  await view.elements.get('#btnSaveClash').listeners.get('click')();
  await view.elements.get('#btnSyncClash').listeners.get('click')();
  const input = view.elements.get('#setAutoSync');
  input.value = '15';
  await input.listeners.get('change')({ target: input });
  assert.equal(view.requests.length, 0);
  assert.equal(input.value, '60');
});

test('runtime refresh preserves busy state and a closed policy survives remote request cleanup', async () => {
  const view = harness();
  const pending = deferred<{ matched: number; failed: number; unmatched: number }>();
  view.context.post = async (path: string, data: unknown) => {
    view.requests.push({ path, data });
    return pending.promise;
  };
  view.state.runtime = { remote_http_enabled: true };
  view.applyRemoteHttpPolicy();
  const button = view.elements.get('#btnSyncClash');
  const running = button.listeners.get('click')();
  view.applyRemoteHttpPolicy();
  assert.equal(button.disabled, true);
  view.state.runtime = { remote_http_enabled: false };
  view.applyRemoteHttpPolicy();
  pending.resolve({ matched: 1, failed: 0, unmatched: 0 });
  await running;
  assert.equal(view.requests.length, 1);
  assert.equal(button.disabled, true);
});

test('direct URL preview cannot post through a manually re-enabled control', async () => {
  const view = harness();
  const preview = section('let importPreviewOpen = false;', "\n$('#btnImportPaste')");
  const previewImport = runInNewContext(section('function btnBusy(', '/* ---------------- 页面切换 ---------------- */') +
    '\n' + preview + '\npreviewImport', { ...view.context, debounce: (callback: unknown) => callback });
  assert.equal(await previewImport({ mode: 'sub', value: 'https://provider.example.test/sub' }), null);
  assert.equal(view.requests.length, 0);
});

test('saved source synchronization is guarded and local edits stay available after cleanup', async () => {
  const view = harness();
  let click!: (event: unknown) => Promise<void>;
  view.elements.set('#subSourceList', { addEventListener: (_name: string, fn: typeof click) => { click = fn; } });
  const edit = { dataset: { editsub: 'synthetic-sub' }, disabled: false,
    hasAttribute: (name: string) => name === 'data-editsub' };
  const buttons = [view.sync, edit];
  view.context.$$ = (selector: string) => selector === '[data-remote-http]'
    ? [...view.remoteIds.map((id: string) => view.elements.get('#' + id)), view.sync]
    : selector === '#subSourceList button, #btnRefreshSubs' ? buttons : [];
  view.context.promptModal = async (_title: string, _hint: string, _placeholder: string, value: string) => value;
  const handler = section("$('#subSourceList').addEventListener", '/* ---------------- 订阅生成 ---------------- */');
  runInNewContext(handler, view.context);

  view.sync.disabled = false; // Simulate a programmatic activation that bypasses disabled markup.
  await click({ target: { closest: () => view.sync } });
  assert.equal(view.requests.length, 0);

  await click({ target: { closest: () => edit } });
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].path, '/api/subs/update');
  assert.equal(edit.disabled, false);
  assert.equal(view.sync.disabled, true);
});

test('losing the capability returns an open URL panel to paste mode', () => {
  const view = harness();
  view.elements.get('#importTabUrl').setAttribute('aria-selected', 'true');
  view.applyRemoteHttpPolicy();
  assert.deepEqual(view.modes, ['importTabPaste']);
});

test('initial HTML opens paste mode and remote fields are disabled before runtime loads', () => {
  assert.match(html, /id="importTabPaste"[^>]*aria-selected="true"/);
  assert.match(html, /id="importPanelUrl"[^>]*hidden/);
  assert.doesNotMatch(html.match(/<div[^>]*id="importPanelPaste"[^>]*>/)?.[0] || '', /hidden/);
  for (const id of ['importTabUrl', 'subUrl', 'subName', 'btnImportSub', 'setAutoSync', 'clashApiUrl',
    'clashApiSecret', 'clashSyncMin', 'btnSaveClash', 'btnSyncClash']) {
    const tag = html.match(new RegExp('<[^>]*id="' + id + '"[^>]*>'))?.[0] || '';
    assert.match(tag, /data-remote-http/);
    assert.match(tag, /disabled/);
  }
});
