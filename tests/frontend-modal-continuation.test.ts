import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(start: string, end: string) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return app.slice(a, b);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const previewData = { count: 1, new_count: 1, dup_count: 0, kind: 'links', items: [], errors: [] };

function harness() {
  const keydown = new Set<(event: any) => void>();
  const focusin = new Set<(event: any) => void>();
  const document = {
    activeElement: null as any,
    createElement: (tag: string) => node('generated-' + tag),
    addEventListener(type: string, callback: any) { (type === 'keydown' ? keydown : focusin).add(callback); },
    removeEventListener(type: string, callback: any) { (type === 'keydown' ? keydown : focusin).delete(callback); },
  };
  const nodes = new Map<string, any>();
  function node(id: string, parentElement: any = null) {
    const handlers = new Map<string, (event: any) => any>();
    const item: any = {
      id, ownerDocument: document, parentElement, children: [], hidden: false, inert: false, disabled: false, style: { zIndex: '' },
      append(...children: any[]) { item.children.push(...children); }, appendChild(child: any) { item.children.push(child); return child; },
      replaceChildren(...children: any[]) { item.children = children; }, setAttribute() {}, get childElementCount() { return item.children.length; },
      isConnected: true, value: '', textContent: '', innerHTML: '',
      addEventListener(type: string, callback: any) { handlers.set(type, callback); },
      click() { if (!item.closest() && !item.disabled) return item.onclick?.() ?? handlers.get('click')?.({ target: item }); },
      closest() {
        for (let p: any = item; p; p = p.parentElement) if (p.hidden || p.inert) return p;
        return null;
      },
      getClientRects() { return item.closest() ? [] : [1]; },
      contains(target: any) {
        for (let p = target; p; p = p.parentElement) if (p === item) return true;
        return false;
      },
      focus() {
        if (item.closest() || item.disabled) return;
        document.activeElement = item;
        for (const callback of [...focusin]) callback({ target: item });
      },
      select() {},
    };
    parentElement?.children.push(item);
    nodes.set('#' + id, item);
    return item;
  }
  const body = node('body'), main = node('main', body);
  (document as any).body = body;
  const list = node('nodeList', main), row = node('nodeRow', list);
  row.dataset = { id: 'synthetic-node' };
  row.querySelector = (selector: string) => selector === '.node-name' ? row.children[0] : null;
  const opener = node('opener', row);
  for (const id of ['modalMask', 'detailMask', 'previewMask', 'backupMask', 'authMask']) {
    node(id, body).hidden = true;
  }
  for (const id of ['detailClose', 'detailTitle', 'detailPre', 'detailGroup', 'detailTogglePin',
    'detailCopyJson', 'detailCopy', 'detailSaveGroup']) node(id, nodes.get('#detailMask'));
  for (const id of ['backupClose', 'backupList']) node(id, nodes.get('#backupMask'));
  node('btnManageBackups', main);
  node('pasteBox', main); node('pasteResult', main);
  for (const id of ['previewTitle', 'previewSummary', 'previewErrors', 'previewList', 'previewGroup',
    'previewCancel', 'previewConfirm']) node(id, nodes.get('#previewMask'));
  for (const id of ['modalTitle', 'modalBody', 'modalOk', 'modalCancel', 'modalInputRow']) node(id, nodes.get('#modalMask'));
  node('modalInput', nodes.get('#modalInputRow'));
  const controlIds = new Set(['detailClose', 'detailGroup', 'detailTogglePin', 'detailCopyJson', 'detailCopy',
    'detailSaveGroup', 'backupClose', 'previewGroup', 'previewCancel', 'previewConfirm', 'modalOk', 'modalCancel', 'modalInput']);
  const element = (id: string) => nodes.get(id);
  const backup = deferred<any>(), detail = deferred<any>(), link = deferred<any>(), preview = deferred<any>(), importing = deferred<any>();
  let linkDeferred = false;
  const syntheticNode = { id: 'synthetic-node', name: 'Synthetic', type: 'ss', server: 'example.com',
    port: 443, status: 'alive', history: [], detail: {} };
  const messages: string[] = [];
  const context = {
    authEpoch: 0, cancelActiveModal: null, cancelImportPreview: null, document, $: element,
    $$: (selector: string, mask: any) => selector === '#nodeList .node-row' ? [row] :
      [...nodes.values()].filter(item => controlIds.has(item.id) && mask.contains(item) && !item.disabled && !item.closest()),
    state: { me: { authenticated: true }, nodes: [syntheticNode] },
    isAdmin: () => true, FAIL_REASON_LABELS: {}, countryLabel: String, kindName: String, iconHTML: () => '',
    api: (path: string) => path === '/api/backups' ? backup.promise :
      path.includes('/full?') ? detail.promise :
        path.includes('/link?') && linkDeferred ? link.promise : Promise.resolve({ link: 'ss://synthetic' }),
    post: (path: string) => path.includes('preview-import') ? preview.promise : importing.promise,
    btnBusy: (button: any, busy: boolean) => { button.disabled = busy; },
    toast: (message: string) => messages.push(message), fmtBytes: String, esc: String,
    loadSubs() {}, loadCountries() {}, refreshSummary() {}, showNodeResults() {},
    setTimeout, clearTimeout,
    debounce: (handler: unknown) => handler,
  };
  const actions = runInNewContext(
    section('function confirmModal(', 'async function copyText(') +
    section('let detailNodeId = null;', 'function trendBars(') +
    section('let importPreviewOpen = false;', "$('#btnImportPaste').addEventListener") +
    section('let backupRequest = 0;', "$('#backupList').addEventListener") +
    section('/* Escape only closes the top dialog', 'setInterval(() => {') +
    ';({ openDetail, openBackupManager, closeDetail, closeDialogFocus, previewImport, confirmModal, promptModal })', context);
  opener.focus();
  return { ...actions, main, element, document, context, messages, keydown, focusin,
    deferLink() { linkDeferred = true; },
    replaceOpener() {
      opener.isConnected = false;
      opener.parentElement = null;
      row.children = [];
      return node('replacementOpener', row);
    },
    resolveBackup: () => backup.resolve({ backups: [] }), resolveDetail: () => detail.resolve({ node: syntheticNode }),
    rejectLink: (error: Error) => link.reject(error),
    resolvePreview: () => preview.resolve(previewData), resolveImport: () => importing.resolve({ added: 1, skipped: 0 }),
    key(key: string, shiftKey = false, overrides = {}) {
      const event = { key, shiftKey, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...overrides };
      document.activeElement?.onkeydown?.(event);
      for (const callback of [...keydown]) if (keydown.has(callback)) callback(event);
      return event;
    },
    escape() { return this.key('Escape'); },
  };
}

test('prompt input ignores composition, repeated and handled keys before a fresh Escape closes the top dialog', async () => {
  const view = harness();
  const prompt = view.promptModal('分组', '设置分组', '分组名称', '草稿');
  const input = view.element('#modalInput');
  assert.equal(view.document.activeElement, input);
  for (const key of ['Escape', 'Enter']) {
    for (const overrides of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }]) {
      view.key(key, false, overrides);
      assert.equal(view.element('#modalMask').hidden, false);
      assert.equal(input.value, '草稿');
    }
  }
  assert.equal(view.key('Tab').defaultPrevented, true);
  assert.equal(view.document.activeElement, view.element('#modalOk'));
  view.key('Tab', true);
  assert.equal(view.document.activeElement, input);
  assert.equal(view.escape().defaultPrevented, true);
  assert.equal(await prompt, null);
  assert.equal(input.value, '');
  assert.equal(view.document.activeElement, view.element('#opener'));
});

test('closing detail restores focus to the same node after a background list refresh replaces its button', async () => {
  const view = harness();
  const detail = view.openDetail('synthetic-node');
  view.resolveDetail();
  await detail;
  const replacement = view.replaceOpener();
  assert.equal(view.document.activeElement, view.element('#detailClose'));
  view.escape();
  assert.equal(view.element('#detailMask').hidden, true);
  assert.equal(view.main.inert, false);
  assert.equal(view.document.activeElement?.id, replacement.id);
  assert.equal(view.focusin.size, 0);
});

test('node-link request errors are not mislabeled as unsupported share links', async () => {
  for (const failure of [
    { message: 'synthetic timeout', status: undefined },
    { message: 'synthetic unauthorized response', status: 401 },
  ]) {
    const view = harness();
    view.deferLink();
    const detail = view.openDetail('synthetic-node');
    view.resolveDetail();
    await flush();
    const error = Object.assign(new Error(failure.message), { status: failure.status });
    view.rejectLink(error);
    await detail;
    assert.equal(view.element('#detailMask').hidden, false);
    assert.match(view.messages.join(' '), new RegExp(failure.message));
    assert.doesNotMatch(view.messages.join(' '), /该节点类型不支持分享链接/);
    await view.element('#detailCopy').onclick();
    assert.doesNotMatch(view.messages.join(' '), /该节点类型不支持分享链接/);
  }
});

test('node-link 404 retains the unsupported share-link feedback', async () => {
  const view = harness();
  view.deferLink();
  const detail = view.openDetail('synthetic-node');
  view.resolveDetail();
  await flush();
  view.rejectLink(Object.assign(new Error('synthetic not found'), { status: 404 }));
  await detail;
  assert.deepEqual(view.messages, []);
  await view.element('#detailCopy').onclick();
  assert.match(view.messages.join(' '), /该节点类型不支持分享链接/);
});

test('a refreshed detail opener cannot receive focus while its page is hidden', async () => {
  const view = harness();
  const detail = view.openDetail('synthetic-node');
  view.resolveDetail();
  await detail;
  const replacement = view.replaceOpener();
  view.main.hidden = true;
  view.escape();
  assert.notEqual(view.document.activeElement?.id, replacement.id);
  assert.equal(view.focusin.size, 0);
});

test('a refreshed detail opener cannot steal focus after the login epoch changes', async () => {
  const view = harness();
  const detail = view.openDetail('synthetic-node');
  view.resolveDetail();
  await detail;
  const replacement = view.replaceOpener();
  view.context.authEpoch++;
  view.document.activeElement = view.element('#authMask');
  view.closeDetail();
  assert.equal(view.document.activeElement?.id, 'authMask');
  assert.notEqual(view.document.activeElement?.id, replacement.id);
  assert.equal(view.focusin.size, 0);
});

test('late backup is visually above detail and Escape closes one dialog at a time', async () => {
  const view = harness();
  const pendingBackup = view.openBackupManager();
  const pendingDetail = view.openDetail('synthetic-node');
  view.resolveDetail();
  await pendingDetail;
  view.resolveBackup();
  await pendingBackup;
  assert.ok(Number(view.element('#backupMask').style.zIndex) > Number(view.element('#detailMask').style.zIndex));
  assert.equal(view.element('#detailMask').inert, true);
  view.escape();
  assert.equal(view.element('#backupMask').hidden, true);
  assert.equal(view.element('#detailMask').hidden, false);
  assert.equal(view.element('#detailMask').inert, false);
  assert.equal(view.document.activeElement, view.element('#detailClose'));
  view.escape();
  assert.equal(view.element('#detailMask').hidden, true);
  assert.equal(view.main.inert, false, 'no closed dialog may leave the page inert');
  assert.equal(view.element('#backupMask').style.zIndex, '');
  assert.equal(view.element('#detailMask').style.zIndex, '');
});

test('late detail stacks above import preview and returns focus and Tab navigation after closing', async () => {
  const view = harness();
  const detail = view.openDetail('synthetic-node');
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  view.resolvePreview();
  await flush();
  view.resolveDetail();
  await detail;
  assert.ok(Number(view.element('#detailMask').style.zIndex) > Number(view.element('#previewMask').style.zIndex));
  assert.equal(view.element('#previewMask').inert, true);
  assert.equal(view.document.activeElement, view.element('#detailClose'));
  view.escape();
  assert.equal(view.element('#previewMask').hidden, false);
  assert.equal(view.element('#previewMask').inert, false);
  assert.equal(view.document.activeElement, view.element('#previewConfirm'));
  assert.equal(view.key('Tab').defaultPrevented, true);
  assert.equal(view.document.activeElement, view.element('#previewGroup'));
  assert.equal(view.key('Tab', true).defaultPrevented, true);
  assert.equal(view.document.activeElement, view.element('#previewConfirm'));
  view.escape();
  assert.equal(await preview, null);
  assert.equal(view.main.inert, false);
  assert.equal(view.keydown.size, 1, 'only the application Escape listener remains');
  assert.equal(view.focusin.size, 0);
});

test('late preview stacks above detail and cancellation restores the detail dialog', async () => {
  const view = harness();
  const detail = view.openDetail('synthetic-node');
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  view.resolveDetail();
  await detail;
  view.resolvePreview();
  await flush();
  assert.ok(Number(view.element('#previewMask').style.zIndex) > Number(view.element('#detailMask').style.zIndex));
  assert.equal(view.element('#detailMask').inert, true);
  assert.equal(view.document.activeElement, view.element('#previewConfirm'));
  view.element('#previewCancel').onclick();
  assert.equal(await preview, null);
  assert.equal(view.element('#detailMask').inert, false);
  assert.equal(view.document.activeElement, view.element('#detailClose'));
  view.escape();
  assert.equal(view.main.inert, false);
});

test('late backup stacks above preview and importing blocks Escape until confirmation finishes', async () => {
  const view = harness();
  const backup = view.openBackupManager();
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  view.resolvePreview();
  await flush();
  view.resolveBackup();
  await backup;
  assert.ok(Number(view.element('#backupMask').style.zIndex) > Number(view.element('#previewMask').style.zIndex));
  assert.equal(view.element('#previewMask').inert, true);
  view.escape();
  assert.equal(view.element('#previewMask').inert, false);
  const confirmation = view.element('#previewConfirm').onclick();
  view.escape();
  assert.equal(view.element('#previewMask').hidden, false, 'an import cannot be dismissed while its write is in flight');
  view.resolveImport();
  await confirmation;
  assert.equal((await preview).added, 1);
  assert.equal(view.main.inert, false);
  assert.equal(view.focusin.size, 0);
  assert.equal(view.messages.length, 1);
});

test('confirmation above preview closes only the confirmation and restores preview interaction', async () => {
  const view = harness();
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  view.resolvePreview();
  await flush();
  const confirmation = view.confirmModal('Synthetic confirmation', 'Synthetic body');
  assert.equal(view.element('#previewMask').inert, true);
  view.escape();
  assert.equal(await confirmation, null);
  assert.equal(view.element('#previewMask').hidden, false);
  assert.equal(view.element('#previewMask').inert, false);
  assert.equal(view.document.activeElement, view.element('#previewConfirm'));
  view.escape();
  await preview;
  assert.equal(view.main.inert, false);
  assert.equal(view.focusin.size, 0);
});

test('a late backup above a confirmation closes before the lower confirmation', async () => {
  const view = harness();
  const backup = view.openBackupManager();
  const confirmation = view.confirmModal('Synthetic confirmation', 'Synthetic body');
  view.resolveBackup();
  await backup;
  assert.ok(Number(view.element('#backupMask').style.zIndex) > Number(view.element('#modalMask').style.zIndex));
  view.escape();
  assert.equal(view.element('#backupMask').hidden, true);
  assert.equal(view.element('#modalMask').hidden, false);
  assert.equal(view.document.activeElement, view.element('#modalOk'));
  view.escape();
  assert.equal(await confirmation, null);
  assert.equal(view.main.inert, false);
});

test('login expiry cleans preview and nested confirmation focus state without stealing new focus', async () => {
  const view = harness();
  const preview = view.previewImport({ mode: 'text', value: 'synthetic input' });
  view.resolvePreview();
  await flush();
  const confirmation = view.confirmModal('Synthetic confirmation', 'Synthetic body');
  view.context.authEpoch++;
  view.context.state.me.authenticated = false;
  (view.context.cancelActiveModal as (() => void) | null)?.();
  (view.context.cancelImportPreview as (() => void) | null)?.();
  view.closeDetail();
  view.closeDialogFocus(view.element('#backupMask'));
  assert.equal(await confirmation, null);
  assert.equal(await preview, null);
  view.element('#opener').focus();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(view.document.activeElement, view.element('#opener'));
  assert.equal(view.main.inert, false);
  assert.equal(view.keydown.size, 1);
  assert.equal(view.focusin.size, 0);
});
