import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const pause = () => new Promise<void>(resolve => setImmediate(resolve));
const file = (data: string | Uint8Array) => new File([data as BlobPart], 'synthetic.txt', { type: 'application/octet-stream' });

function section(from: string, to: string) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `missing ${from}`);
  return app.slice(start, end);
}

function harness() {
  const elements = new Map<string, any>();
  const document: any = { activeElement: null as any, addEventListener() {}, removeEventListener() {},
    createElement(tag: string) { return makeNode(tag, tag); } };
  function makeNode(id: string, tagName = 'div') {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, (event: any) => unknown>();
    return { id, tagName: tagName.toUpperCase(), ownerDocument: document, dataset: {}, value: '', textContent: '', innerHTML: '',
      hidden: false, disabled: false, files: [], style: {}, children: [], listeners, clicks: 0,
      classList: { toggle() {} }, getClientRects: () => [1], contains: () => false,
      get childElementCount() { return this.children.length; },
      append(...children: any[]) { this.children.push(...children); },
      appendChild(child: any) { this.children.push(child); return child; },
      replaceChildren(...children: any[]) { this.children = children; },
      focus() { document.activeElement = this; }, click() { this.clicks++; return listeners.get('click')?.({ target: this, currentTarget: this }); },
      getAttribute: (key: string) => attrs.get(key), setAttribute: (key: string, value: string) => attrs.set(key, value),
      addEventListener: (key: string, fn: (event: any) => unknown) => listeners.set(key, fn) };
  }
  function el(selector: string) {
    if (!elements.has(selector)) {
      elements.set(selector, makeNode(selector.slice(1)));
    }
    return elements.get(selector);
  }
  const modes = ['Url', 'Paste', 'File'].map(id => {
    const tab = el('#importTab' + id);
    tab.dataset.importMode = id.toLowerCase();
    return tab;
  });
  const state = { page: 'import', role: 'admin' };
  const requests: Array<{ path: string; data: any }> = [], messages: string[] = [];
  const result = runInNewContext(`(() => {
    let authEpoch = 0, cancelImportPreview = null, cancelActiveModal = null;
    ${section('function activateImportMode(', "$('#importUrlForm').addEventListener")}
    ${section('let importPreviewOpen = false;', '\nfunction kindName(')}
    return { activateImportMode, expire() { authEpoch++; cancelImportPreview?.(); } };
  })()`, {
    state, document, TextDecoder, TextEncoder, Blob, $: el, $$: () => modes, debounce: (fn: () => unknown) => fn,
    isAdmin: () => state.role === 'admin', remoteHttpAvailable: () => false, requireRemoteHttp: () => false,
    post: async (path: string, data: unknown) => {
      requests.push({ path, data: JSON.parse(JSON.stringify(data)) });
      if (path === '/api/nodes/preview-import') return { count: 1, new_count: 1, dup_count: 0, items: [], errors: [] };
      assert.equal(path, '/api/nodes/import');
      return { added: 1, skipped: 0 };
    },
    btnBusy: (btn: any, busy: boolean) => { btn.disabled = busy; }, toast: (msg: string) => messages.push(msg),
    openDialogFocus: (_mask: unknown, initial: any) => initial.focus(),
    closeDialogFocus: (mask: any) => { mask.hidden = true; },
    kindName: () => 'text', esc: String, setTimeout() {}, loadImportPreviewEnhancements: async () => false,
    loadSubs() {}, loadCountries() {}, refreshSummary() {}, showNodeResults() {},
  });
  el('#importTabUrl').disabled = true;
  el('#previewMask').hidden = true;
  result.activateImportMode(el('#importTabFile'));
  const input = el('#importFile');
  const select = (item?: { size: number; arrayBuffer(): Promise<ArrayBuffer> }) => {
    input.files = item ? [item] : [];
    input.value = item ? 'C:\\fakepath\\synthetic.txt' : '';
    return input.listeners.get('change')({ target: input, currentTarget: input });
  };
  return { state, el, document, select, messages, requests, ...result };
}

test('file panel is a local single-file picker distinct from remote import and backup restore', () => {
  const tag = (id: string) => html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))?.[0] ?? '';
  assert.match(tag('importTabFile'), /role="tab"/);
  assert.match(tag('importTabFile'), /aria-controls="importPanelFile"/);
  assert.doesNotMatch(tag('importTabFile'), /data-remote-http/);
  assert.match(tag('importPanelFile'), /aria-labelledby="importTabFile"/);
  assert.match(tag('importFile'), /type="file"/);
  assert.doesNotMatch(tag('importFile'), /multiple|data-remote-http/);
  assert.match(tag('restoreFile'), /type="file"/);
});

test('file tab and picker are accessible by keyboard even when URL import is disabled', () => {
  const v = harness(), tab = v.el('#importTabFile'), paste = v.el('#importTabPaste');
  v.activateImportMode(paste);
  paste.focus();
  v.el('#importModeTabs').listeners.get('keydown')({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(v.document.activeElement, tab);
  assert.equal(tab.getAttribute('aria-selected'), 'true');
  assert.equal(v.el('#importPanelFile').hidden, false);
  assert.equal(v.el('#importPanelPaste').hidden, true);
  assert.equal(v.el('#importPanelUrl').hidden, true);
  v.el('#btnImportFile').click();
  assert.equal(v.el('#importFile').clicks, 1);
  v.el('#importModeTabs').listeners.get('keydown')({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(v.document.activeElement, paste);
});

test('file content is previewed without writing or overwriting paste, cancel allows the same file again', async () => {
  const v = harness(), value = 'trojan://demo@synthetic.example.invalid:443#test';
  const item = file('\uFEFF' + value);
  v.el('#pasteBox').value = 'unsaved paste';
  await v.select();
  assert.deepEqual(v.requests, []);
  const first = v.select(item);
  await pause();
  assert.deepEqual(v.requests, [{ path: '/api/nodes/preview-import', data: { mode: 'text', value } }]);
  assert.equal(v.el('#previewMask').hidden, false);
  v.el('#previewCancel').onclick();
  await first;
  assert.equal(v.requests.length, 1);
  assert.equal(v.el('#importFile').value, '');
  const retry = v.select(item);
  await pause();
  v.el('#previewGroup').value = 'QA batch';
  await v.el('#previewConfirm').onclick();
  await retry;
  assert.deepEqual(v.requests.map(({ path }: { path: string }) => path), [
    '/api/nodes/preview-import', '/api/nodes/preview-import', '/api/nodes/import',
  ]);
  assert.deepEqual(v.requests.at(-1).data, { mode: 'text', value, group: 'QA batch' });
  assert.equal(v.el('#pasteBox').value, 'unsaved paste');
});

test('oversized, unreadable, blank and invalid UTF-8 files cannot reach preview', async () => {
  const v = harness();
  let readOversized = false;
  for (const bad of [
    { size: 8 * 1024 * 1024 + 1, async arrayBuffer() { readOversized = true; return new ArrayBuffer(0); } },
    { size: 12, async arrayBuffer(): Promise<ArrayBuffer> { throw new Error('disk read error'); } },
    file(''), file(' \n\t '), file(new Uint8Array([0xc3, 0x28])), file('PK\u0000ZIP'),
    file(('中' + '"').repeat(1800000)),
  ]) {
    const count = v.messages.length;
    await v.select(bad);
    assert.ok(v.messages.length > count);
    assert.equal(v.el('#importFile').value, '');
    assert.equal(v.el('#btnImportFile').disabled, false);
  }
  assert.equal(readOversized, false);
  assert.deepEqual(v.requests, []);
});

test('a pending file read from a previous session cannot trigger a preview after login', async () => {
  const v = harness();
  let resolve!: (data: ArrayBuffer) => void;
  const loading = v.select({ size: 8, arrayBuffer: () => new Promise<ArrayBuffer>(done => { resolve = done; }) });
  v.expire();
  resolve(new TextEncoder().encode('previous session content').buffer);
  await loading;
  assert.deepEqual(v.requests, []);
  assert.deepEqual(v.messages, []);
});

test('a new selection supersedes a slow read and leaving the file tab dismisses only its preview', async () => {
  const v = harness();
  let resolve!: (data: ArrayBuffer) => void;
  const old = v.select({ size: 8, arrayBuffer: () => new Promise<ArrayBuffer>(done => { resolve = done; }) });
  const latest = v.select(file('latest file'));
  await pause();
  resolve(new TextEncoder().encode('old file').buffer);
  await old;
  assert.deepEqual(v.requests.map(({ data }: { data: any }) => data.value), ['latest file']);
  assert.equal(v.el('#btnImportFile').disabled, true);
  assert.equal(v.el('#previewMask').hidden, false);
  v.activateImportMode(v.el('#importTabPaste'));
  await latest;
  assert.equal(v.el('#previewMask').hidden, true);
  assert.equal(v.el('#btnImportFile').disabled, false);
  assert.equal(v.requests.length, 1);
});

test('no file is read from an inactive panel or a non-admin session', async () => {
  const v = harness();
  const item = { size: 4, async arrayBuffer(): Promise<ArrayBuffer> { throw new Error('unexpected read'); } };
  v.activateImportMode(v.el('#importTabPaste'));
  await v.select(item);
  v.activateImportMode(v.el('#importTabFile'));
  v.state.role = 'user';
  await v.select(item);
  assert.deepEqual(v.messages, []);
  assert.deepEqual(v.requests, []);
});
