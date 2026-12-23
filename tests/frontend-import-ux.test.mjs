import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('function importCount(');
const end = app.indexOf("$('#btnImportPaste')", start);
assert.ok(start >= 0 && end > start);
const source = app.slice(start, end);

class Element {
  constructor(tag, document) {
    this.tagName = tag;
    this.ownerDocument = document;
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.textContent = '';
    this.onclick = null;
    this.parentElement = null;
  }
  append(...items) { for (const item of items) this.appendChild(item); }
  appendChild(item) { item.parentElement = this; this.children.push(item); return item; }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, handler) { this['on' + name] = handler; }
  get childElementCount() { return this.children.length; }
  focus() { if (!this.disabled) this.ownerDocument.activeElement = this; }
  getClientRects() { return [1]; }
  contains(item) { return this === item || this.children.some(child => child.contains(item)); }
}

function harness(replies, preview) {
  const document = {
    activeElement: null,
    createElement(tag) { return new Element(tag, document); },
    addEventListener() {}, removeEventListener() {},
  };
  const ids = ['previewTitle', 'previewSummary', 'previewErrors', 'previewList', 'previewMask',
    'previewConfirm', 'previewCancel', 'previewGroup', 'pasteBox', 'pasteResult'];
  const elements = new Map(ids.map(id => [id, new Element('div', document)]));
  elements.get('previewMask').hidden = true;
  elements.get('previewErrors').hidden = true;
  const calls = [];
  const messages = [];
  const previewImport = runInNewContext(`(() => { let importPreviewOpen = false, importPreviewOwner = null;
    let authEpoch = 0, cancelImportPreview = null, cancelActiveModal = null;
    ${source}
    return previewImport;
  })()`, {
    document, AbortController, URLSearchParams, SubHubImportPreviewV2: preview,
    $: selector => elements.get(selector.replace(/^#/, '')),
    isAdmin: () => true, requireRemoteHttp: () => true,
    post: async (path, payload) => { calls.push({ path, payload }); const reply = replies.shift(); return typeof reply === 'function' ? reply() : reply; },
    kindName: value => value || '未知格式', fmtBytes: value => `${value} B`,
    btnBusy(button, busy) { button.disabled = busy; }, toast: message => messages.push(message),
    loadSubs() {}, loadCountries() {}, refreshSummary() {}, showNodeResults() {},
    openDialogFocus(_mask, initial) { initial.focus(); },
    closeDialogFocus(mask) { mask.hidden = true; },
    setTimeout() {},
    debounce: handler => handler,
  });
  return { elements, calls, messages, previewImport };
}

const flatten = node => [node.textContent || '', ...(node.children || []).map(flatten)].join(' ');

test('only confirmation submits resolved lines with the chosen group and failure keeps choices for retry', async () => {
  const preview = runInNewContext(readFileSync(new URL('../static/import-preview-v2.js', import.meta.url), 'utf8') + '\nSubHubImportPreviewV2');
  const lines = ['vless://example#First', 'vless://example#Replacement', 'vless://other#Skip'];
  const payload = { mode: 'text', value: lines.join('\n') };
  const data = { kind: 'links', count: 3, new_count: 1, dup_count: 2, errors: [], items: [
    { name: 'First', dup: false }, { name: 'Replacement', dup: true }, { name: 'Skip', dup: true },
  ] };
  let rejectAttempt;
  const view = harness([data, () => new Promise((resolve, reject) => { rejectAttempt = reject; }), { added: 1, skipped: 0 }], preview);
  const pending = view.previewImport(payload);
  await new Promise(resolve => setImmediate(resolve));
  const list = view.elements.get('previewList');
  const rows = list.children.find(node => node.className === 'import-preview-v2-list').children;
  const replace = rows[1].children.at(-1), skip = rows[2].children.at(-1);
  replace.value = 'overwrite'; replace.onchange(); skip.value = 'skip'; skip.onchange();
  view.elements.get('previewGroup').value = ' New group ';
  const confirm = view.elements.get('previewConfirm');
  assert.equal(view.calls.length, 1);
  skip.focus();
  const first = confirm.onclick();
  assert.equal(list.inert, true);
  assert.equal(replace.disabled, true);
  assert.equal(skip.disabled, true);
  assert.equal(view.calls[1].payload.value, lines[1]);
  assert.equal(view.calls[1].payload.group, 'New group');
  assert.equal(payload.value, lines.join('\n'));
  rejectAttempt(new Error('try again')); await first;
  assert.equal(list.inert, false);
  assert.equal(replace.disabled, false);
  assert.equal(skip.disabled, false);
  assert.equal(confirm.ownerDocument.activeElement, confirm);
  await confirm.onclick();
  assert.equal((await pending).added, 1);
  assert.equal(view.calls[2].payload.value, lines[1]);
  assert.equal(list.children.length, 0);
});

test('preview explains exact counts and unavailable rename/removal diff without inventing values', async () => {
  const view = harness([{ kind: 'clash', count: 4, new_count: 2, dup_count: 2,
    errors: ['第 1 项格式无效'], items: [{ name: 'same', type: 'vless', server: 'safe.invalid', port: 443, dup: true }] }]);
  const pending = view.previewImport({ mode: 'text', value: 'sample' });
  await new Promise(resolve => setImmediate(resolve));
  const summary = flatten(view.elements.get('previewSummary'));
  assert.match(summary, /4 解析成功/);
  assert.match(summary, /2 新增/);
  assert.match(summary, /2 重复/);
  assert.match(summary, /更名或删除差异/);
  assert.match(flatten(view.elements.get('previewErrors')), /第 1 项格式无效/);
  assert.equal(view.elements.get('previewSummary').attributes['aria-live'], 'polite');
  assert.equal(view.calls.length, 1);
  view.elements.get('previewCancel').onclick();
  assert.equal(await pending, null);
  assert.equal(view.calls.length, 1);
});

test('import traffic preview does not invent zero usage for partial counters', async () => {
  const cases = [
    [{ total: 100, upload: 0, download: 0 }, /已用 0 B \/ 100 B/],
    [{ total: 1024 }, /流量用量未知 \/ 1024 B/],
    [{ total: 1024, download: 0 }, /流量用量未知 \/ 1024 B/],
    [{ total: 1024, upload: 0 }, /流量用量未知 \/ 1024 B/],
    [{ total: 1024, upload: -1, download: 0 }, /流量用量未知 \/ 1024 B/],
    [{ total: 1024, upload: Number.MAX_SAFE_INTEGER, download: 1 }, /流量用量未知 \/ 1024 B/],
  ];
  for (const [traffic, expected] of cases) {
    const view = harness([{ count: 0, new_count: 0, dup_count: 0, errors: [], items: [], traffic }]);
    const pending = view.previewImport({ mode: 'text', value: 'sample' });
    await new Promise(resolve => setImmediate(resolve));
    const summary = flatten(view.elements.get('previewSummary'));
    assert.match(summary, expected);
    view.elements.get('previewCancel').onclick();
    await pending;
  }
});

test('fallback preview hides endpoints and enhanced preview receives the original data without intermediate rows', async () => {
  const data = { count: 2, new_count: 1, dup_count: 1, items: [
    { name: 'edge', type: 'ss', server: 'private.invalid', port: 8443, dup: true },
    { name: 'relay', type: 'vless', server: '2001:db8::1', port: 443 },
  ] };
  for (const enhanced of [false, true]) {
    const renders = [];
    const view = harness([data], enhanced ? { render(list, payload) {
      renders.push({ initialRows: list.childElementCount, payload });
    } } : undefined);
    const pending = view.previewImport({ mode: 'text', value: 'sample' });
    await new Promise(resolve => setImmediate(resolve));
    const list = view.elements.get('previewList');
    assert.doesNotMatch(flatten(list), /private\.invalid|2001:db8|443/);
    if (enhanced) {
      assert.deepEqual(renders, [{ initialRows: 0, payload: data }]);
    } else {
      assert.match(flatten(list), /ss edge 地址已隐藏 重复.*vless relay 地址已隐藏 新增/);
    }
    view.elements.get('previewCancel').onclick();
    assert.equal(await pending, null);
    assert.equal(view.calls.length, 1);
  }
});

test('untrusted parser errors and node names remain text and failures include a correction path', async () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const view = harness([{ kind: 'clash', count: 1, new_count: 1, dup_count: 0,
    errors: [hostile], items: [{ name: hostile, type: 'vless', server: 'node.invalid', port: 443 }] }]);
  const pending = view.previewImport({ mode: 'text', value: 'sample' });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(flatten(view.elements.get('previewErrors')), /<img src=x onerror=alert\(1\)>/);
  assert.match(flatten(view.elements.get('previewList')), /<img src=x onerror=alert\(1\)>/);
  assert.equal(view.elements.get('previewErrors').children[1].children[0].tagName, 'li');
  assert.equal(view.elements.get('previewList').children[0].children[1].tagName, 'span');
  view.elements.get('previewCancel').onclick();
  assert.equal(await pending, null);
});

test('confirmed import reports returned added/skipped counts and failed attempts remain retryable', async () => {
  const view = harness([
    { kind: 'base64', count: 3, new_count: 3, dup_count: 0, errors: [], items: [] },
    () => Promise.reject(new Error('database busy')),
    { added: 2, skipped: 1, kind: 'base64' },
  ]);
  const pending = view.previewImport({ mode: 'text', value: 'sample' });
  await new Promise(resolve => setImmediate(resolve));
  const confirm = view.elements.get('previewConfirm');
  confirm.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(flatten(view.elements.get('previewErrors')), /未能确认导入结果/);
  assert.match(flatten(view.elements.get('previewErrors')), /预览内容仍保留.*先刷新节点核对，再重试/);
  assert.equal(confirm.disabled, false);
  confirm.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(view.messages.at(-1), /新增 2 个节点，跳过重复 1 个/);
  const result = await pending;
  assert.deepEqual(result, { added: 2, skipped: 1, kind: 'base64' });
  assert.deepEqual(view.calls.map(call => call.path), ['/api/nodes/preview-import', '/api/nodes/import', '/api/nodes/import']);
});

test('paste identification is a local hint and never fetches a subscription URL', () => {
  const begin = app.indexOf('function classifyPasteContent(');
  const finish = app.indexOf("$('#pasteBox').addEventListener", begin);
  let requests = 0;
  const identify = runInNewContext(app.slice(begin, finish) + ';classifyPasteContent', {
    fetch() { requests++; }, post() { requests++; },
  });
  assert.equal(identify('').kind, 'empty');
  const url = identify('https://provider.invalid/subscription?token=private');
  assert.equal(url.kind, 'url');
  assert.match(url.message, /不会自动远程抓取/);
  assert.equal(identify('vless://synthetic@example.invalid:443').kind, 'links');
  assert.equal(identify('proxies:\n  - name: sample').kind, 'clash');
  assert.equal(identify('{"outbounds":[]}').kind, 'json');
  assert.equal(requests, 0);
});

test('sync feedback preserves unknown optional counts and separates attempts from successful sync time', () => {
  const countBegin = app.indexOf('function importCount(');
  const countFinish = app.indexOf('function classifyPasteContent(', countBegin);
  const begin = app.indexOf('function formatSyncResult(');
  const finish = app.indexOf('function showSourceFeedback(', begin);
  const format = runInNewContext(app.slice(countBegin, countFinish) + app.slice(begin, finish) + ';formatSyncResult');
  assert.equal(format({ added: 0, removed: 2, skipped: 3 }), '新增 0 · 移除 2 · 跳过 3 · 更名 未提供');
  assert.equal(format({ added: -1, removed: '2', skipped: Infinity, renamed: null }), '新增 未提供 · 移除 未提供 · 跳过 未提供 · 更名 未提供');
  const box = { innerHTML: '' }, count = { textContent: '' };
  const renderBegin = app.indexOf('function renderSubs()');
  const renderFinish = app.indexOf('const sourceSyncFeedback', renderBegin);
  const render = runInNewContext(app.slice(renderBegin, renderFinish) + ';renderSubs', {
    state: { subs: [{ id: 'source', name: 'Source', url: 'https://provider.invalid', node_count: 1,
      last_sync: 'SUCCESS_TIME', last_attempt: 'ATTEMPT_TIME' }] },
    $: selector => selector === '#subSourceList' ? box : count,
    esc: String, iconHTML: () => '', trafficBar: () => '', remoteHttpAvailable: () => false,
    sourceSyncFeedback: new Map(), authEpoch: 0,
  });
  render();
  assert.match(box.innerHTML, /上次同步 SUCCESS_TIME/);
  assert.match(box.innerHTML, /最近尝试：ATTEMPT_TIME/);
  assert.match(box.innerHTML, /远程同步已暂停/);
  assert.doesNotMatch(box.innerHTML, /progressbar|\d+%/);
});
