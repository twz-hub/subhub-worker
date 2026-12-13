import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected ${startMarker}`);
  return app.slice(start, end);
}
const previewData = { ok: true, count: 1, new_count: 1, dup_count: 0, kind: 'clash', errors: [], items: [] };
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  const elements = new Map<string, any>();
  const keyboardListeners = new Set<(event: any) => void>();
  const document = { activeElement: null as any,
    createElement: (_tag: string): any => ({ children: [] as any[], textContent: '', style: {},
      append(...items: any[]) { this.children.push(...items); }, appendChild(item: any) { this.children.push(item); return item; },
      replaceChildren(...items: any[]) { this.children = items; }, setAttribute() {}, get childElementCount() { return this.children.length; } }),
    addEventListener(event: string, listener: (event: any) => void) { if (event === 'keydown') keyboardListeners.add(listener); },
    removeEventListener(event: string, listener: (event: any) => void) { if (event === 'keydown') keyboardListeners.delete(listener); } };
  function element(selector: string) {
    if (!elements.has(selector)) {
      const listeners = new Map<string, (event?: any) => Promise<unknown>>();
      elements.set(selector, Object.defineProperty({ ...document.createElement('div'), ownerDocument: document, hidden: selector === '#previewMask', disabled: false, value: '', innerHTML: 'Confirm', textContent: '',
        dataset: {}, listeners, onclick: null, isConnected: true, closest: () => null,
        focus() { if (!this.disabled) document.activeElement = this; }, getClientRects: () => [1],
        contains: (candidate: any) => ['#previewGroup', '#previewCancel', '#previewConfirm'].some(id => elements.get(id) === candidate),
        hasAttribute: () => false, addEventListener: (event: string, fn: (event?: any) => Promise<unknown>) => listeners.set(event, fn) }, 'childElementCount', { get() { return this.children.length; } }));
    }
    return elements.get(selector);
  }
  document.activeElement = element('#initialFocus');
  element('#authMask').hidden = true;
  const state = { me: { authenticated: true, role: 'admin' }, selected: new Set(), nodes: [], tokens: [], subs: [], users: [],
    countries: [], summary: null, runtime: { remote_http_enabled: true }, settings: null };
  const messages: string[] = [], effects: string[] = [];
  const requests: Array<{ path: string; complete: (data?: unknown) => void }> = [];
  let automaticPreview = true;
  const context = {
    sourceSyncFeedback: new Map(),
    SubHubPanelComponents: {}, SubHubImportPreviewV2: {},
    state, $: element, $$: (_selector: string, mask: any) => mask === element('#previewMask')
      ? ['#previewGroup', '#previewCancel', '#previewConfirm'].map(element).filter(item => !item.disabled) : [], Response, AbortSignal, URL,
    document,
    SubHubPanelComponents: {}, SubHubImportPreviewV2: {},
    window: { SubHubRuntimeStatus: { clear() {} } },
    setTimeout,
    debounce: (handler: unknown) => handler,
    isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    requireRemoteHttp: () => state.me.authenticated && state.me.role === 'admin',
    applyRole() {}, applyRemoteHttpPolicy() {}, stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {}, resetScheduleForm() {},
    clearSortedNodeCache() {},
    kindName: (kind: string) => kind, esc: (value: unknown) => String(value ?? ''), iconHTML: () => '<svg></svg>',
    toast: (message: string) => messages.push(message),
    loadSubs: () => effects.push('subs'), loadCountries: () => effects.push('countries'),
    refreshSummary: () => effects.push('summary'), showNodeResults: () => effects.push('results'),
    fetch: async (path: string) => {
      if (automaticPreview && path.includes('preview-import')) return new Response(JSON.stringify(previewData));
      return new Promise<Response>(resolve => requests.push({ path, complete: (data = { ok: true, added: 1, skipped: 0 }) => resolve(new Response(JSON.stringify(data))) }));
    },
  };
  const source = `(() => {
    let authEpoch = 0, cancelImportPreview = null, cancelActiveModal = null, setupRequired = false;
    let nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    ${section('const dialogFocusStack = [];', '/* 带输入框的弹窗')}
    ${section('async function api(path, opts) {', '/* ---------------- 面板登录 ---------------- */')}
    ${section('function post(path, body) {', 'function toast(')}
    ${section('function btnBusy(', 'function remoteHttpAvailable()')}
    ${section('function setNodeFilters(next)', 'function applyNodeFilters(')}
    ${section('function showAuthMask(', 'async function tryLogin()')}
    ${section('let importPreviewOpen = false;', '\nfunction kindName(')}
    ${section("$('#importUrlForm').addEventListener", "\n$('#tokenRemark')")}
    return { previewImport, expire: showAuthMask, login() {
      state.me = { authenticated: true, role: 'admin' };
      closeDialogFocus($('#authMask'));
    },
      cancel() { cancelImportPreview?.(); } };
  })()`;
  const actions = runInNewContext(source, context) as {
    previewImport: (payload: unknown) => Promise<unknown>; expire: () => void; login: () => void; cancel: () => void;
  };
  return { ...actions, element, state, messages, effects, requests, document, keyboardListeners,
    keydown(shiftKey = false) { const event = { key: 'Tab', shiftKey, prevented: false, preventDefault() { this.prevented = true; } };
      keyboardListeners.forEach(listener => listener(event)); return event; },
    holdPreviews: () => { automaticPreview = false; },
    paste: () => element('#btnImportPaste').listeners.get('click')(),
    url: () => element('#importUrlForm').listeners.get('submit')({ preventDefault() {} }) };
}

test('import preview traps forward and backward Tab focus and removes its listener on close', async () => {
  const view = harness();
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  await flush();
  assert.equal(view.document.activeElement, view.element('#previewConfirm'));
  assert.equal(view.keydown().prevented, true);
  assert.equal(view.document.activeElement, view.element('#previewGroup'));
  assert.equal(view.keydown(true).prevented, true);
  assert.equal(view.document.activeElement, view.element('#previewConfirm'));
  view.element('#initialFocus').focus();
  assert.equal(view.keydown().prevented, true);
  assert.equal(view.document.activeElement, view.element('#previewGroup'));
  view.element('#previewCancel').onclick();
  await preview;
  assert.equal(view.keyboardListeners.size, 0);
});

test('empty import previews exclude the disabled confirm button from the focus loop', async () => {
  const view = harness();
  view.holdPreviews();
  const preview = view.previewImport({ mode: 'text', value: 'invalid synthetic input' });
  await flush();
  view.requests[0].complete({ ...previewData, count: 0, new_count: 0 });
  await flush();
  assert.equal(view.document.activeElement, view.element('#previewCancel'));
  assert.equal(view.keydown().prevented, true);
  assert.equal(view.document.activeElement, view.element('#previewGroup'));
  assert.equal(view.keydown(true).prevented, true);
  assert.equal(view.document.activeElement, view.element('#previewCancel'));
  view.cancel();
  await preview;
});

for (const mode of ['paste', 'url'] as const) {
  test(`${mode} preview restores its trigger focus after the busy button is enabled`, async () => {
    const view = harness();
    const input = mode === 'paste' ? '#pasteBox' : '#subUrl';
    const button = mode === 'paste' ? '#btnImportPaste' : '#btnImportSub';
    view.element(input).value = mode === 'paste' ? 'synthetic input' : 'https://synthetic.example.invalid/feed';
    const importing = view[mode]();
    await flush();
    assert.equal(view.element(button).disabled, true);
    view.element('#previewCancel').focus();
    view.element('#previewCancel').onclick();
    await importing;
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(view.element(button).disabled, false);
    assert.equal(view.document.activeElement, view.element(button));
  });
}

test('closing an expired preview cannot steal focus from the new session', async () => {
  const view = harness();
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  await flush();
  view.expire();
  await preview;
  view.login();
  view.element('#newSessionFocus').focus();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(view.document.activeElement, view.element('#newSessionFocus'));
  assert.equal(view.keyboardListeners.size, 0);
});

test('a late response from an expired import cannot unlock or overwrite a new confirmation', async () => {
  const view = harness();
  const oldPreview = view.previewImport({ mode: 'text', value: 'old synthetic input' });
  await flush();
  const oldConfirm = view.element('#previewConfirm').onclick();
  await flush();
  view.expire();
  await oldPreview;
  view.login();
  const currentPreview = view.previewImport({ mode: 'text', value: 'current synthetic input' });
  await flush();
  const currentConfirm = view.element('#previewConfirm').onclick();
  await flush();
  const busyLabel = view.element('#previewConfirm').innerHTML;
  view.requests[0].complete();
  await oldConfirm;
  assert.deepEqual(view.messages, []);
  assert.equal(view.element('#previewConfirm').disabled, true);
  assert.equal(view.element('#previewConfirm').innerHTML, busyLabel);
  assert.equal(view.element('#previewCancel').disabled, true);
  assert.equal(view.element('#previewGroup').disabled, true);
  assert.deepEqual(view.effects, []);
  view.requests[1].complete();
  await currentConfirm;
  await currentPreview;
  assert.equal(view.messages.length, 1);
  assert.deepEqual(view.effects, ['subs', 'countries', 'summary', 'results']);
});

test('an expired pending preview releases its slot and cannot hide the next session preview', async () => {
  const view = harness();
  view.holdPreviews();
  const oldPreview = view.previewImport({ mode: 'text', value: 'old synthetic input' });
  await flush();
  view.expire();
  view.login();
  const currentPreview = view.previewImport({ mode: 'text', value: 'current synthetic input' });
  await flush();
  assert.equal(view.requests.length, 2);
  view.requests[1].complete(previewData);
  await flush();
  assert.equal(view.element('#previewMask').hidden, false);
  view.requests[0].complete(previewData);
  assert.equal(await oldPreview, null);
  assert.equal(view.element('#previewMask').hidden, false);
  assert.deepEqual(view.messages, []);
  view.cancel();
  assert.equal(await currentPreview, null);
});

for (const mode of ['paste', 'url'] as const) {
  test(`${mode} import cleanup after login changes does not unlock a newer import or clear its input`, async () => {
    const view = harness();
    const input = mode === 'paste' ? '#pasteBox' : '#subUrl';
    const button = mode === 'paste' ? '#btnImportPaste' : '#btnImportSub';
    view.element(input).value = mode === 'paste' ? 'old synthetic input' : 'https://old.example.invalid/feed';
    const oldImport = view[mode]();
    await flush();
    view.expire();
    view.login();
    view.holdPreviews();
    const newValue = mode === 'paste' ? 'new synthetic input' : 'https://new.example.invalid/feed';
    view.element(input).value = newValue;
    const currentImport = view[mode]();
    await oldImport;
    await flush();
    assert.equal(view.requests.length, 1);
    assert.equal(view.element(button).disabled, true);
    assert.equal(view.element(input).value, newValue);
    assert.deepEqual(view.messages, []);
    view.requests[0].complete(previewData);
    await flush();
    view.cancel();
    await currentImport;
    assert.equal(view.element(button).disabled, false);
    assert.equal(view.element(input).value, newValue);
  });
}
