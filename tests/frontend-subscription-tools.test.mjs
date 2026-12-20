import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/subscription-tools.js', import.meta.url), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

function fixture({ bind = true } = {}) {
  const elements = [];
  const downloads = [];
  const objectUrls = [];
  const requests = [];
  const clipboardCalls = [];
  const signedOut = [];
  const copied = [];
  const windowEvents = new Map();
  const requestTimeouts = [];
  let clipboardError = false;
  let clipboardGate = null;
  let session = { epoch: 1, id: 'admin-a', admin: true };
  let observer;
  let document;
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.handlers = new Map(); this._value = ''; this.textContent = ''; this.disabled = false; this.hidden = false; this.checked = false; }
    get value() { return this._value; }
    set value(value) { this._value = value; }
    append(...children) {
      this.children.push(...children);
      if (this.tag === 'select' && !this._value) this._value = children[0]?.value || '';
    }
    replaceChildren(...children) {
      this.children = children;
      if (this.tag === 'select') this._value = children[0]?.value || '';
    }
    setAttribute(name, value) { this[name] = value; }
    focus() { document.activeElement = this; }
    addEventListener(type, callback) { this.handlers.set(type, callback); }
    click() {
      if (this.tag === 'a') downloads.push({ href: this.href, name: this.download });
      return this.handlers.get('click')?.({ target: this, detail: 1 });
    }
    dispatch(type, event = {}) { return this.handlers.get(type)?.({ target: this, ...event }); }
    remove() {}
  }
  const page = { hidden: true };
  const section = { before(panel) { this.panel = panel; } };
  const sourceList = { closest: () => section };
  const body = new Element('body');
  document = {
    activeElement: null,
    body,
    getElementById: id => id === 'subSourceList' ? sourceList : id === 'page-import' ? page : null,
    createElement(tag) { const node = new Element(tag); elements.push(node); return node; },
  };
  const window = { addEventListener(type, callback) { windowEvents.set(type, callback); } };
  runInNewContext(script, {
    window, AbortController, URLSearchParams,
    navigator: { clipboard: { async writeText(text) {
      clipboardCalls.push(text);
      if (clipboardGate) await clipboardGate.promise;
      if (clipboardError) throw new Error('Clipboard denied');
      copied.push(text);
    } } },
    setTimeout(callback, delay) {
      if (delay === 30000) {
        const timeout = { callback, cleared: false };
        requestTimeouts.push(timeout);
        return timeout;
      }
      return setTimeout(callback, delay === 1000 ? 0 : delay);
    },
    clearTimeout(timeout) {
      if (timeout && typeof timeout === 'object') timeout.cleared = true;
      else clearTimeout(timeout);
    },
    URL: { createObjectURL(blob) { objectUrls.push(blob); return 'blob:synthetic-' + objectUrls.length; }, revokeObjectURL() {} },
    MutationObserver: class {
      constructor(callback) { observer = callback; }
      observe() {}
    },
    document,
    fetch(url, options) {
      const result = deferred();
      requests.push({ url, options, ...result });
      return result.promise;
    },
  });
  const tools = window.SubHubSubscriptionTools;
  if (bind) tools.bind({
    getSession: () => session,
    signedOut(setup) { signedOut.push(setup); session = { epoch: session.epoch + 1, id: '', admin: false }; tools.clear(); },
  });
  const selects = elements.filter(item => item.tag === 'select');
  const buttons = elements.filter(item => item.tag === 'button');
  return { tools, requests, downloads, objectUrls, signedOut, copied, clipboardCalls, panel: section.panel, page, observer, document,
    forget: buttons[4], windowEvents,
    set clipboardError(value) { clipboardError = value; },
    source: selects[0], target: selects[1], download: buttons[0], copy: buttons[1], refresh: buttons[2], retry: buttons[3],
    batchDetails: elements.find(item => item.tag === 'details'),
    batchSearch: elements.find(item => item.getAttribute?.('aria-label') === '筛选批量导出的订阅来源' || item['aria-label'] === '筛选批量导出的订阅来源'),
    batchChoices: elements.find(item => item.className === 'source-export-batch-choices'),
    batchSelectVisible: buttons.find(item => item.textContent === '全选当前结果'),
    batchClearSelection: buttons.find(item => item.textContent === '清空选择'),
    batchStart: buttons.find(item => item.textContent === '开始批量下载'),
    batchCancel: buttons.find(item => item.textContent === '取消后续导出'),
    batchRetryFailed: buttons.find(item => item.textContent === '仅重试失败来源'),
    batchPreview: elements.find(item => item.className?.includes('source-export-batch-preview')),
    batchStatus: elements.find(item => item.className?.includes('source-export-batch-status')),
    batchResults: elements.find(item => item.className?.includes('source-export-batch-results')),
    batchInputs() { return (this.batchChoices?.children || []).flatMap(row => row.children.filter(item => item.className === 'source-export-batch-checkbox')); },
    hint: elements.find(item => item.className === 'source-export-format-hint'),
    safety: elements.find(item => item.className === 'source-export-safety'),
    status: elements.find(item => item.tag === 'p'),
    expireRequest() { requestTimeouts.at(-1).callback(); },
    set clipboardGate(value) { clipboardGate = value; },
    setSession(value, synchronize = true) { session = value; if (synchronize) tools.sync(); },
  };
}

function sourceResponse(name = 'Source A', id = 'source-a') {
  return { ok: true, status: 200, json: async () => ({ ok: true, sources: [{ id, name, node_count: 2 }] }) };
}

function sourceListResponse(sources) {
  return { ok: true, status: 200, json: async () => ({ ok: true, sources }) };
}

async function load(view, name, id) {
  const promise = view.tools.refresh();
  view.requests.at(-1).resolve(sourceResponse(name, id));
  await promise;
}

function importNavigation() {
  const view = fixture({ bind: false });
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  const assets = [], notices = [];
  const state = { me: { id: 'admin-a', authenticated: true, role: 'admin' } };
  view.page.id = 'page-import';
  const context = {
    state, authEpoch: 1, isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    $$: selector => selector === '.page' ? [view.page] : [], window: { scrollTo() {} },
    location: {}, history: { pushState() {} }, loadSubs() {}, resetFileImport() {}, refreshSummary() {},
    toast: message => notices.push(message), showAuthMask() {},
    SubHubPanelDeferredAssets: { loadAsset(name) {
      assert.equal(name, 'subscriptionTools');
      const asset = deferred();
      assets.push(asset);
      return asset.promise;
    } },
  };
  runInNewContext(app.slice(app.indexOf('const VALID_PAGES'), app.indexOf('function navigateFromLocation(')), context);
  return { ...view, assets, notices, state, goto: context.goto, async finish(loaded) {
    if (loaded) context.SubHubSubscriptionTools = view.tools;
    assets.at(-1).resolve(loaded);
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test('import retries failed assets on re-entry and binds once for concurrent visits', async () => {
  const view = importNavigation();
  view.goto('dashboard');
  assert.equal(view.assets.length, 0);
  view.goto('import');
  await view.finish(false);
  assert.match(view.notices[0], /重试/);
  view.goto('dashboard');
  view.goto('import');
  view.goto('import');
  assert.equal(view.assets.length, 2);
  assert.equal(view.requests.length, 0);
  await view.finish(true);
  assert.deepEqual(view.requests.map(request => request.url), ['/api/subs/tools']);
  view.goto('dashboard');
  view.observer();
  assert.equal(view.requests[0].options.signal.aborted, true);
  view.goto('import');
  view.observer();
  assert.equal(view.assets.length, 2);
  assert.equal(view.requests.length, 2);
});

test('late import assets do not read sources after leaving or losing admin access', async () => {
  for (const leave of [true, false]) {
    const view = importNavigation();
    view.goto('import');
    if (leave) view.goto('dashboard');
    else view.state.me.role = 'user';
    await view.finish(true);
    assert.equal(view.requests.length, 0);
    assert.equal(view.panel.hidden, true);
  }
});

test('source tools do not request or display data without an authenticated administrator', async () => {
  const view = fixture();
  view.setSession({ epoch: 2, id: '', admin: false });
  await view.tools.refresh();
  assert.equal(view.requests.length, 0);
  assert.equal(view.panel.hidden, true);
  assert.equal(view.download.disabled, true);
  view.setSession({ epoch: 2, id: 'member', admin: false });
  await view.tools.refresh();
  assert.equal(view.requests.length, 0);
});

test('source tools load and download the selected format in the current session', async () => {
  const view = fixture();
  assert.match(view.safety.textContent, /地址、端口和连接参数/);
  assert.match(view.safety.textContent, /不会删除下载文件或清空系统剪贴板/);
  assert.equal(view.download['aria-describedby'], 'sourceExportSafety sourceExportFormatHint');
  assert.equal(view.copy['aria-describedby'], 'sourceExportSafety');
  await load(view, 'Safe <source>');
  assert.match(view.hint.textContent, /Clash \/ Mihomo：YAML；sing-box：JSON 配置；Base64：节点链接文本/);
  assert.match(view.hint.textContent, /暂存上限 2 MiB；超限时仍可下载/);
  assert.equal(view.target['aria-describedby'], 'sourceExportFormatHint');
  assert.equal(view.source.children[0].textContent, 'Safe <source> · 2 节点');
  assert.equal(view.download.disabled, false);
  assert.match(view.status.textContent, /当前格式：Clash \/ Mihomo YAML/);
  view.target.value = 'singbox';
  await view.target.dispatch('change');
  assert.match(view.status.textContent, /当前格式：sing-box JSON/);
  const exporting = view.download.click();
  assert.match(view.requests.at(-1).url, /target=singbox/);
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ synthetic: true, size: 1536, text: async () => 'sensitive singbox config' }) });
  await exporting;
  assert.equal(view.downloads.length, 1);
  assert.equal(view.downloads[0].name, 'subhub-source.json');
  assert.match(view.status.textContent, /已下载/);
  assert.match(view.status.textContent, /sing-box JSON/);
  assert.match(view.status.textContent, /文件大小 1\.5 KiB/);
  assert.match(view.status.textContent, /可复制刚生成的配置正文/);
  assert.equal(view.copy.hidden, false);
  const requestCount = view.requests.length;
  await view.copy.click();
  assert.deepEqual(view.copied, ['sensitive singbox config']);
  assert.equal(view.requests.length, requestCount);
  assert.match(view.status.textContent, /含敏感连接信息/);
  assert.equal(view.status.getAttribute?.('aria-atomic') || view.status['aria-atomic'], 'true');
  assert.equal(view.source.disabled, false);
});

test('load and export failures offer safe retry actions with useful guidance', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: '服务暂不可用' }) });
  await loading;
  assert.match(view.status.textContent, /服务暂不可用/);
  assert.match(view.status.textContent, /管理员权限或网络后重试/);
  assert.equal(view.retry.hidden, false);

  await load(view);
  const requestCount = view.requests.length;
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: false, status: 500, json: async () => ({ error: '格式生成失败' }) });
  await exporting;
  assert.match(view.status.textContent, /格式生成失败/);
  assert.match(view.status.textContent, /检查来源仍可用/);
  assert.equal(view.retry.hidden, false);
  const retrying = view.retry.click();
  assert.match(view.requests.at(-1).url, /\/api\/subs\/export/);
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ synthetic: true, text: async () => 'retry config' }) });
  await retrying;
  assert.equal(view.downloads.length, 1);
});

test('successful manual retries move focus away from controls that become hidden', async () => {
  const view = fixture();
  const failedLoad = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: '暂时无法连接' }) });
  await failedLoad;
  view.retry.focus();
  const retriedLoad = view.retry.click();
  view.requests.at(-1).resolve(sourceResponse());
  await retriedLoad;
  assert.equal(view.retry.hidden, true);
  assert.equal(view.document.activeElement, view.source);

  const failedExport = view.download.click();
  view.requests.at(-1).resolve({ ok: false, status: 500, json: async () => ({ error: '格式生成失败' }) });
  await failedExport;
  view.retry.focus();
  const retriedExport = view.retry.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'retry config' }) });
  await retriedExport;
  assert.equal(view.retry.hidden, true);
  assert.equal(view.document.activeElement, view.download);
});

test('failed source refresh keeps stale inventory warnings and a retry across option changes', async () => {
  const view = fixture();
  await load(view, 'Source A');
  const refreshing = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: '暂时无法连接' }) });
  await refreshing;
  assert.equal(view.retry.hidden, false);
  assert.match(view.status.textContent, /上次成功读取的结果，节点数量可能已变化/);

  view.target.value = 'singbox';
  await view.target.dispatch('change');
  assert.equal(view.retry.hidden, false);
  assert.match(view.status.textContent, /暂时无法连接/);
  assert.match(view.status.textContent, /上次成功读取的结果，节点数量可能已变化/);
  const retrying = view.retry.click();
  assert.match(view.requests.at(-1).url, /\/api\/subs\/tools/);
  view.requests.at(-1).resolve({ ok: true, status: 200, json: async () => ({ ok: true, sources: [
    { id: 'source-a', name: 'Source A', node_count: 3 },
  ] }) });
  await retrying;
  assert.equal(view.retry.hidden, true);
  assert.match(view.status.textContent, /3 个已关联节点可导出/);
  assert.doesNotMatch(view.status.textContent, /上次成功读取的结果/);
});

test('server failure messages are control-free and bounded before live announcement', async () => {
  const view = fixture(), sourceError = '服务暂不可用\u0000\n' + '诊断'.repeat(200);
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: sourceError }) });
  await loading;
  const sourceMessage = view.status.textContent.split(' 可检查管理员权限')[0];
  assert.match(sourceMessage, /服务暂不可用 诊断/);
  assert.match(sourceMessage, /…$/);
  assert.equal(sourceMessage.length, 240);
  assert.doesNotMatch(sourceMessage, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);

  await load(view);
  const exporting = view.download.click();
  const exportError = '格式生成失败\u202e\u0000' + 'x'.repeat(400);
  view.requests.at(-1).resolve({ ok: false, status: 500, json: async () => ({ error: exportError }) });
  await exporting;
  const exportMessage = view.status.textContent.split(' 请检查来源仍可用')[0];
  assert.match(exportMessage, /格式生成失败/);
  assert.match(exportMessage, /…$/);
  assert.equal(exportMessage.length, 240);
  assert.doesNotMatch(exportMessage, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
});

test('failure messages keep exactly 240 code points and never split a surrogate pair', async () => {
  const view = fixture();
  const prefix = '字'.repeat(238) + '🔔';
  for (const [error, expected] of [[prefix + '末', prefix + '末'], [prefix + '末尾', prefix + '…'], ['\u202e\n', '订阅来源加载失败']]) {
    const loading = view.tools.refresh();
    view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error }) });
    await loading;
    assert.equal(view.status.textContent.split(' 可检查管理员权限')[0], expected);
  }
});

test('source request timeouts explain that waiting stopped and can be retried', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.expireRequest();
  const timeout = new Error('The operation was aborted');
  timeout.name = 'AbortError';
  view.requests.at(-1).reject(timeout);
  await loading;
  assert.match(view.status.textContent, /超过 30 秒.*停止等待.*检查网络后重试/);
  assert.equal(view.retry.hidden, false);
  assert.equal(view.downloads.length, 0);
});

test('source picker discloses when its bounded list omits additional sources', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  const sources = Array.from({ length: 101 }, (_, index) => ({ id: 'source-' + index, name: 'Source ' + index, node_count: 1 }));
  view.requests.at(-1).resolve({ ok: true, status: 200, json: async () => ({ ok: true, sources }) });
  await loading;
  assert.equal(view.source.children.length, 100);
  assert.equal(view.source.children[99].value, 'source-99');
  assert.match(view.status.textContent, /来源列表超过 100 项，仅显示前 100 项/);
  assert.match(view.batchPreview.textContent, /仅载入前 100 项/);
  await view.source.dispatch('change');
  assert.match(view.status.textContent, /来源列表超过 100 项，仅显示前 100 项/);
});

test('batch export is an accessible bounded source picker with explicit empty and oversized states', async () => {
  const view = fixture();
  assert.equal(view.batchDetails.tag, 'details');
  assert.equal(view.batchPreview['aria-live'], 'polite');
  assert.equal(view.batchStatus['aria-live'], 'polite');
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'empty', name: 'Empty source', node_count: 0 },
    { id: 'at-limit', name: 'Maximum source', node_count: 5000 },
    { id: 'over-limit', name: 'Oversized source', node_count: 5001 },
  ]));
  await loading;
  assert.match(view.batchPreview.textContent, /请选择至少一个/);
  const [empty, maximum, oversized] = view.batchInputs();
  assert.equal(empty.disabled, true);
  assert.equal(maximum.disabled, false);
  assert.equal(oversized.disabled, true);
  assert.match(view.batchChoices.children[0].children[2].textContent, /没有已关联节点/);
  assert.match(view.batchChoices.children[2].children[2].textContent, /超过单来源上限 5000 个/);
  view.batchSelectVisible.click();
  assert.equal(view.batchInputs()[1].checked, true);
  assert.match(view.batchPreview.textContent, /已选 1 个来源、5000 个关联节点/);
  assert.equal(view.batchStart.disabled, false);
  view.batchClearSelection.click();
  assert.equal(view.batchStart.disabled, true);
  assert.equal(view.batchInputs().some(input => input.checked), false);

  const filtering = view.batchSearch.dispatch('input');
  view.batchSearch.value = 'missing';
  view.batchSearch.dispatch('input');
  assert.match(view.batchChoices.children[0].textContent, /没有匹配的来源/);
  void filtering;
});

test('batch export runs sequentially, previews totals, and downloads uniquely named safe files', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'first', name: '../Private\\Name\u0000', node_count: 2 },
    { id: 'second', name: 'Second source', node_count: 3 },
  ]));
  await loading;
  view.batchSelectVisible.click();
  assert.match(view.batchPreview.textContent, /已选 2 个来源、5 个关联节点/);
  const running = view.batchStart.click();
  assert.match(view.requests.at(-1).url, /id=first/);
  assert.equal(view.requests.filter(request => request.url.includes('/api/subs/export')).length, 1);
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({ secret: 'not retained' }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(view.requests.at(-1).url, /id=second/);
  assert.equal(view.requests.filter(request => request.url.includes('/api/subs/export')).length, 2);
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({ config: true }) });
  await running;
  assert.equal(view.downloads.length, 2);
  assert.equal(new Set(view.downloads.map(item => item.name)).size, 2);
  assert.match(view.downloads[0].name, /^subhub-001-Private-Name\.yaml$/);
  assert.match(view.downloads[1].name, /^subhub-002-Second source\.yaml$/);
  assert.match(view.batchStatus.textContent, /下载 2 个，失败 0 个/);
  assert.equal(view.batchResults.children.length, 2);
});

test('batch export keeps partial success visible and retries only failed sources', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'success', name: 'Successful', node_count: 1 },
    { id: 'failure', name: 'Retry me', node_count: 2 },
    { id: 'later', name: 'Later', node_count: 3 },
  ]));
  await loading;
  view.batchSelectVisible.click();
  const running = view.batchStart.click();
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({}) });
  await new Promise(resolve => setImmediate(resolve));
  view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: 'source unavailable' }) });
  await new Promise(resolve => setImmediate(resolve));
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({}) });
  await running;
  assert.equal(view.downloads.length, 2);
  assert.equal(view.batchResults.children.length, 3);
  assert.match(view.batchResults.children[1].textContent, /导出失败/);
  assert.match(view.batchStatus.textContent, /下载 2 个，失败 1 个/);

  const retrying = view.batchRetryFailed.click();
  assert.match(view.requests.at(-1).url, /id=failure/);
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({}) });
  await retrying;
  assert.equal(view.downloads.length, 3);
  assert.match(view.batchStatus.textContent, /下载 3 个，失败 0 个/);
  assert.ok(view.batchResults.children.every(row => !row.className.includes('is-failed')));
});

test('canceling a batch aborts its active request and never starts remaining sources', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'active', name: 'Active', node_count: 1 },
    { id: 'not-started', name: 'Not started', node_count: 1 },
  ]));
  await loading;
  view.batchSelectVisible.click();
  view.batchStart.focus();
  view.batchStart.dispatch('keydown', { key: 'Enter' });
  const running = view.batchStart.click();
  const request = view.requests.at(-1);
  assert.equal(view.batchCancel.hidden, false);
  assert.equal(view.document.activeElement, view.batchCancel);
  view.batchCancel.dispatch('keydown', { key: 'Enter' });
  view.batchCancel.click();
  assert.equal(request.options.signal.aborted, true);
  const aborted = new Error('aborted'); aborted.name = 'AbortError';
  request.reject(aborted);
  await running;
  assert.equal(view.requests.filter(item => item.url.includes('/api/subs/export')).length, 1);
  assert.match(view.batchStatus.textContent, /已取消后续导出/);
  assert.equal(view.document.activeElement, view.batchStart);
});

test('cancel during delayed blob reading prevents the current download and later requests', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'delayed', name: 'Delayed', node_count: 1 },
    { id: 'later', name: 'Later', node_count: 1 },
  ]));
  await loading;
  view.batchSelectVisible.click();
  const running = view.batchStart.click();
  const request = view.requests.at(-1);
  const blobGate = deferred();
  const blobStarted = deferred();
  request.resolve({ ok: true, blob: async () => {
    blobStarted.resolve();
    return blobGate.promise;
  } });
  await blobStarted.promise;

  view.batchCancel.click();
  assert.equal(request.options.signal.aborted, true);
  blobGate.resolve({ sensitive: true });
  await running;

  assert.equal(view.downloads.length, 0);
  assert.equal(view.requests.filter(item => item.url.includes('/api/subs/export')).length, 1);
  assert.match(view.batchStatus.textContent, /已取消后续导出/);
});

test('mouse-started batch does not steal focus while keyboard-started batch hands focus to cancel', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([{ id: 'only', name: 'Only', node_count: 1 }]));
  await loading;
  view.batchSelectVisible.click();

  const mouseRun = view.batchStart.click();
  assert.notEqual(view.document.activeElement, view.batchCancel);
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({}) });
  await mouseRun;

  view.batchStart.focus();
  view.batchStart.dispatch('keydown', { key: ' ' });
  const keyboardRun = view.batchStart.click();
  assert.equal(view.document.activeElement, view.batchCancel);
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({}) });
  await keyboardRun;
  assert.equal(view.document.activeElement, view.batchStart);
});

test('batch completion leaves focus alone after the user moves away from queue controls', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([{ id: 'only', name: 'Only', node_count: 1 }]));
  await loading;
  view.batchSelectVisible.click();
  view.batchStart.focus();
  view.batchStart.dispatch('keydown', { key: 'Enter' });
  const running = view.batchStart.click();
  const outsideControl = { id: 'global-navigation' };
  view.document.activeElement = outsideControl;
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({}) });
  await running;
  assert.equal(view.document.activeElement, outsideControl);
});

test('session changes clear batch choices, abort active work, and ignore delayed blobs', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'private-a', name: 'Private A', node_count: 1 },
  ]));
  await loading;
  view.batchSelectVisible.click();
  const running = view.batchStart.click();
  const request = view.requests.at(-1);
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  assert.equal(request.options.signal.aborted, true);
  assert.equal(view.batchChoices.children.length, 0);
  assert.equal(view.batchStatus.textContent, '');
  request.resolve({ ok: true, blob: async () => ({ secret: true }) });
  await running;
  assert.equal(view.downloads.length, 0);
  assert.equal(view.batchSelected?.size, undefined);
});

test('leaving the import view or a batch timeout never carries its queue into a later visit', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve(sourceListResponse([
    { id: 'one', name: 'One', node_count: 1 },
    { id: 'two', name: 'Two', node_count: 1 },
  ]));
  await loading;
  view.batchSelectVisible.click();
  const running = view.batchStart.click();
  const request = view.requests.at(-1);
  view.page.hidden = true;
  view.observer();
  assert.equal(request.options.signal.aborted, true);
  assert.equal(view.batchChoices.children.length, 0);
  request.resolve({ ok: true, blob: async () => ({ stale: true }) });
  await running;
  assert.equal(view.downloads.length, 0);

  view.page.hidden = false;
  view.observer();
  view.requests.at(-1).resolve(sourceListResponse([{ id: 'one', name: 'One', node_count: 1 }]));
  await new Promise(resolve => setImmediate(resolve));
  view.batchInputs()[0].checked = true;
  await view.batchInputs()[0].dispatch('change');
  const timed = view.batchStart.click();
  const timedRequest = view.requests.at(-1);
  view.expireRequest();
  const timeout = new Error('The operation was aborted'); timeout.name = 'AbortError';
  timedRequest.reject(timeout);
  await timed;
  assert.match(view.batchStatus.textContent, /失败 1 个/);
  assert.match(view.batchResults.children[0].textContent, /超过 30 秒/);
  assert.equal(view.batchRetryFailed.hidden, false);
});

test('refresh never silently changes an unavailable source selection to another export target', async () => {
  const view = fixture();
  await load(view, 'Chosen source', 'chosen');
  const refreshing = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: true, status: 200, json: async () => ({ ok: true, sources: [
    { id: 'replacement', name: 'Replacement source', node_count: 4 },
  ] }) });
  await refreshing;

  assert.equal(view.source.value, '');
  assert.equal(view.source.children[0].textContent, '原来源已不可用，请重新选择');
  assert.equal(view.download.disabled, true);
  assert.match(view.status.textContent, /上次选择的订阅来源已不在刷新结果中/);
  const requestCount = view.requests.length;
  await view.download.click();
  assert.equal(view.requests.length, requestCount);

  await load(view, 'Replacement source', 'replacement');
  assert.equal(view.source.value, '');
  assert.equal(view.download.disabled, true);
  view.page.hidden = true; view.observer();
  view.page.hidden = false; view.observer();
  view.requests.at(-1).resolve({ ok: true, json: async () => ({ ok: true, sources: [
    { id: '', name: 'Invalid source', node_count: 1 },
    { id: 'replacement', name: 'Replacement source', node_count: 4 },
  ] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.source.value, '');
  assert.equal(view.download.disabled, true);
  assert.equal(view.source.children.length, 2);
  view.source.value = 'replacement';
  await view.source.dispatch('change');
  assert.equal(view.download.disabled, false);
  assert.match(view.status.textContent, /4 个已关联节点可导出/);
  await load(view, 'Replacement source', 'replacement');
  assert.equal(view.source.value, 'replacement');
  assert.equal(view.source.children.length, 1);
});

test('an empty refresh preserves the need to reselect only for the current session', async () => {
  const view = fixture();
  await load(view);
  const refreshing = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: true, json: async () => ({ ok: true, sources: [] }) });
  await refreshing;
  assert.match(view.status.textContent, /没有可导出的订阅来源/);
  await load(view, 'Other source', 'other');
  assert.equal(view.source.value, '');
  assert.equal(view.download.disabled, true);
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  await load(view, 'New source', 'new');
  assert.equal(view.source.value, 'new');
  assert.equal(view.download.disabled, false);
});

test('source export skips empty and oversized sources but permits the server limit', async () => {
  const view = fixture();
  const loading = view.tools.refresh();
  view.requests.at(-1).resolve({ ok: true, json: async () => ({ ok: true, sources: [
    { id: 'empty', name: 'Empty', node_count: 0 },
    { id: 'max', name: 'Maximum', node_count: 5000 },
    { id: 'over', name: 'Over limit', node_count: 5001 },
  ] }) });
  await loading;
  assert.equal(view.download.disabled, true);
  assert.match(view.status.textContent, /没有已关联节点.*刷新来源列表/);
  await view.download.click();
  assert.equal(view.requests.length, 1);
  view.source.value = 'max';
  view.source.dispatch('change');
  assert.equal(view.download.disabled, false);
  const exporting = view.download.click();
  assert.match(view.requests.at(-1).url, /id=max/);
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({ text: async () => 'maximum config' }) });
  await exporting;
  assert.equal(view.downloads.length, 1);

  view.source.value = 'over';
  view.source.dispatch('change');
  assert.equal(view.download.disabled, true);
  assert.equal(view.copy.hidden, true);
  assert.match(view.status.textContent, /5001 个.*超过单次导出上限 5000 个.*减少关联节点/);
  const requestCount = view.requests.length;
  await view.download.click();
  assert.equal(view.requests.length, requestCount);
});

test('generated config copy clears on source and format change and does not survive logout', async () => {
  const view = fixture();
  await load(view);
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'temporary secret' }) });
  await exporting;
  assert.equal(view.copy.hidden, false);
  view.source.value = 'other-source';
  await view.source.dispatch('change');
  assert.equal(view.copy.hidden, true);
  assert.match(view.status.textContent, /旧的来源或格式.*重新下载/);
  view.source.value = 'source-a';
  await view.source.dispatch('change');

  const exportAgain = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'format-sensitive config' }) });
  await exportAgain;
  assert.equal(view.copy.hidden, false);
  view.target.value = 'base64';
  await view.target.dispatch('change');
  assert.equal(view.copy.hidden, true);
  assert.match(view.status.textContent, /旧的来源或格式.*重新下载/);
  assert.match(view.status.textContent, /选择来源后|关联节点/);

  view.target.value = 'clash';
  const second = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'another secret' }) });
  await second;
  assert.equal(view.copy.hidden, false);
  view.setSession({ epoch: 2, id: '', admin: false });
  assert.equal(view.copy.hidden, true);
  assert.equal(view.copy.disabled, true);
  assert.deepEqual(view.copied, []);
});

test('clipboard rejection clears generated text and gives a safe recovery instruction', async () => {
  const view = fixture();
  await load(view);
  const requestCount = view.requests.length;
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'private config' }) });
  await exporting;
  view.clipboardError = true;
  await view.copy.click();
  assert.equal(view.copy.hidden, true);
  assert.match(view.status.textContent, /复制失败.*重新下载/);
  assert.equal(view.downloads.length, 1);
  assert.equal(view.requests.length, requestCount + 1);
});

test('copy disables during a pending clipboard write and duplicate activation is ignored', async () => {
  const view = fixture();
  await load(view);
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'one generated config' }) });
  await exporting;
  const gate = deferred(); view.clipboardGate = gate;
  const firstCopy = view.copy.click();
  assert.equal(view.copy.disabled, true);
  assert.equal(view.copy['aria-busy'], 'true');
  assert.match(view.copy.textContent, /正在复制/);
  assert.match(view.status.textContent, /正在复制配置正文/);
  await view.copy.click();
  assert.equal(view.clipboardCalls.length, 1);
  gate.resolve(); await firstCopy;
  assert.deepEqual(view.copied, ['one generated config']);
  assert.equal(view.copy.disabled, false);
  assert.equal(view.copy['aria-busy'], 'false');
  assert.equal(view.copy.textContent, '复制刚生成配置');
});

test('clearing or changing session while copy is pending does not repaint stale feedback', async () => {
  const view = fixture();
  await load(view);
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'temporary config' }) });
  await exporting;
  const gate = deferred(); view.clipboardGate = gate;
  const copying = view.copy.click();
  view.tools.clear();
  gate.resolve(); await copying;
  assert.equal(view.panel.hidden, true);
  assert.equal(view.status.textContent, '');
});

test('a delayed clipboard failure cannot clear a newer generated config', async () => {
  const view = fixture();
  await load(view);
  const firstExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'old config' }) });
  await firstExport;

  const gate = deferred();
  view.clipboardGate = gate;
  const staleCopy = view.copy.click();
  await Promise.resolve();
  view.target.value = 'base64';
  await view.target.dispatch('change');
  view.target.value = 'clash';
  await view.target.dispatch('change');

  const secondExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'new config' }) });
  await secondExport;
  const freshStatus = view.status.textContent;
  assert.equal(view.copy.hidden, false);

  view.clipboardGate = null;
  gate.reject(new Error('Clipboard denied'));
  await staleCopy;
  assert.equal(view.copy.hidden, false);
  assert.equal(view.status.textContent, freshStatus);

  await view.copy.click();
  assert.equal(view.copied.at(-1), 'new config');
});

test('a replacement export can be copied while an earlier clipboard request is pending', async () => {
  const view = fixture();
  await load(view);
  const generate = async text => {
    const exporting = view.download.click();
    view.requests.at(-1).resolve({ ok: true, blob: async () => ({ text: async () => text }) });
    await exporting;
  };
  await generate('old config');
  const firstGate = deferred(); view.clipboardGate = firstGate;
  const first = view.copy.click();
  view.forget.click();
  await generate('new config');
  assert.equal(view.copy.disabled, false);
  assert.equal(view.copy['aria-busy'], 'false');
  const secondGate = deferred(); view.clipboardGate = secondGate;
  const second = view.copy.click();
  const pending = view.status.textContent;
  firstGate.reject(new Error('Old write denied')); await first;
  assert.equal(view.copy.disabled, true);
  assert.equal(view.copy['aria-busy'], 'true');
  assert.equal(view.status.textContent, pending);
  secondGate.resolve(); await second;
  assert.deepEqual(view.copied, ['new config']);
  assert.equal(view.requests.length, 3);
});

test('leaving the import page clears staged text and aborts late downloads while preserving the format', async () => {
  const view = fixture();
  view.page.hidden = false;
  await load(view);
  view.target.value = 'singbox'; view.target.dispatch('change');
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({ text: async () => 'old config' }) });
  await exporting;
  view.page.hidden = true; view.observer();
  assert.equal(view.copy.hidden, true);
  assert.equal(view.forget.hidden, true);
  assert.equal(view.status.textContent, '');
  assert.equal(view.requests.length, 2);
  view.page.hidden = false;
  view.observer();
  assert.equal(view.requests.length, 3);
  view.requests.at(-1).resolve({ ok: true, json: async () => ({ ok: true, sources: [
    { id: 'source-b', name: 'Source B', node_count: 1 }, { id: 'source-a', name: 'Source A', node_count: 2 },
  ] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.source.value, 'source-a');
  assert.equal(view.target.value, 'singbox');
  assert.equal(view.copy.hidden, true);
  const pending = view.download.click();
  const request = view.requests.at(-1);
  const blob = deferred();
  request.resolve({ ok: true, blob: () => blob.promise });
  await Promise.resolve();
  view.page.hidden = true; view.observer();
  assert.equal(request.options.signal.aborted, true);
  blob.resolve({ text: async () => 'stale config' }); await pending;
  assert.equal(view.objectUrls.length, 1);
  assert.equal(view.downloads.length, 1);
  assert.equal(view.copy.hidden, true);
  assert.equal(view.status.textContent, '');
});

test('leaving during a source refresh ignores a late response after returning', async () => {
  const view = fixture();
  view.page.hidden = false; view.observer();
  const first = view.requests[0];
  view.page.hidden = true; view.observer();
  assert.equal(first.options.signal.aborted, true);
  assert.equal(view.panel.hidden, true);
  view.page.hidden = false; view.observer();
  assert.equal(view.requests.length, 2);
  view.requests[1].resolve(sourceResponse('Current', 'current'));
  await new Promise(resolve => setImmediate(resolve));
  first.resolve(sourceResponse('Stale', 'stale'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.source.value, 'current');
  assert.equal(view.panel.hidden, false);
  assert.equal(view.download.disabled, false);
  assert.equal(view.retry.hidden, true);
});

test('operator can clear the in-page sensitive export and pagehide clears it too', async () => {
  const view = fixture();
  await load(view);
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'private config' }) });
  await exporting;
  assert.equal(view.copy.hidden, false);
  assert.equal(view.forget.hidden, false);
  view.forget.click();
  assert.equal(view.copy.hidden, true);
  assert.match(view.status.textContent, /暂存配置正文已从当前页面清除/);
  assert.equal(view.download.disabled, false);

  const second = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ text: async () => 'second config' }) });
  await second;
  view.windowEvents.get('pagehide')();
  assert.equal(view.copy.hidden, true);
  assert.equal(view.panel.hidden, true);
});

test('exports over the local copy cap still download without retaining their body', async () => {
  const view = fixture();
  await load(view);
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ size: 2 * 1024 * 1024 + 1, text: async () => { assert.fail('oversized export must not be read into page memory'); } }) });
  await exporting;
  assert.equal(view.downloads.length, 1);
  assert.equal(view.copy.hidden, true);
  assert.equal(view.forget.hidden, true);
  assert.match(view.status.textContent, /超过 2 MiB 暂存上限/);
});

test('logout aborts a pending source list and ignores its delayed JSON', async () => {
  const view = fixture();
  const body = deferred();
  const loading = view.tools.refresh();
  const request = view.requests[0];
  request.resolve({ ok: true, status: 200, json: () => body.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: '', admin: false });
  assert.equal(request.options.signal.aborted, true);
  body.resolve({ ok: true, sources: [{ id: 'old', name: 'Private old source', node_count: 1 }] });
  await loading;
  assert.equal(view.source.children.length, 0);
  assert.equal(view.status.textContent, '');
  assert.equal(view.panel.hidden, true);
});

test('an export blob delivered after session invalidation never creates or clicks a download', async () => {
  const view = fixture();
  await load(view);
  const body = deferred();
  const exporting = view.download.click();
  const request = view.requests.at(-1);
  request.resolve({ ok: true, status: 200, blob: () => body.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  assert.equal(request.options.signal.aborted, true);
  body.resolve({ private: 'old-account-config' });
  await exporting;
  assert.equal(view.downloads.length, 0);
  assert.equal(view.objectUrls.length, 0);
  assert.equal(view.source.children.length, 0);
});

test('a delayed text read failure leaves the next account’s downloaded config available to copy', async () => {
  const view = fixture();
  await load(view);
  const reading = deferred(), oldText = deferred();
  const oldExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({ text() { reading.resolve(); return oldText.promise; } }) });
  await reading.promise;
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  await load(view, 'Source B', 'source-b');
  const nextExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, blob: async () => ({ text: async () => 'new config' }) });
  await nextExport;
  const freshStatus = view.status.textContent;
  oldText.reject(new Error('Read failed'));
  await oldExport;
  assert.equal(view.copy.hidden, false);
  assert.equal(view.status.textContent, freshStatus);
  await view.copy.click();
  assert.deepEqual(view.copied, ['new config']);
});

test('old export finally cannot release controls or replace metadata owned by the next account', async () => {
  const view = fixture();
  await load(view);
  const oldBody = deferred();
  const oldExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: () => oldBody.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  await load(view, 'Source B', 'source-b');
  const nextBody = deferred();
  const nextExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: () => nextBody.promise });
  await Promise.resolve();
  oldBody.resolve({ old: true });
  await oldExport;
  assert.equal(view.source.disabled, true);
  assert.equal(view.download.disabled, true);
  assert.equal(view.refresh.disabled, true);
  assert.equal(view.source.children[0].textContent, 'Source B · 2 节点');
  assert.equal(view.downloads.length, 0);
  nextBody.resolve({ next: true });
  await nextExport;
  assert.equal(view.downloads.length, 1);
  assert.equal(view.download.disabled, false);
});

test('a role or account change is checked after awaits even before the lifecycle hook runs', async () => {
  for (const next of [{ epoch: 1, id: 'admin-b', admin: true }, { epoch: 1, id: 'admin-a', admin: false }]) {
    const view = fixture();
    await load(view);
    const exporting = view.download.click();
    view.setSession(next, false);
    view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ old: true }) });
    await exporting;
    assert.equal(view.downloads.length, 0);
    assert.equal(view.source.children.length, 0);
    assert.equal(view.panel.hidden, true);
  }
});

test('expired export authentication signs out and forbidden responses clear old source metadata', async () => {
  for (const status of [401, 403]) {
    const view = fixture();
    await load(view);
    const exporting = view.download.click();
    view.requests.at(-1).resolve({ ok: false, status, json: async () => ({ auth: true, setup_required: false, error: 'Denied' }) });
    await exporting;
    assert.equal(view.downloads.length, 0);
    assert.equal(view.source.children.length, 0);
    assert.equal(view.panel.hidden, true);
    assert.equal(view.signedOut.length, status === 401 ? 1 : 0);
  }
});

test('a delayed authentication failure from the previous account cannot sign out the next account', async () => {
  const view = fixture();
  await load(view);
  const oldError = deferred();
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: false, status: 401, json: () => oldError.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  await load(view, 'Source B', 'source-b');
  oldError.resolve({ auth: true });
  await exporting;
  assert.equal(view.signedOut.length, 0);
  assert.equal(view.source.children[0].textContent, 'Source B · 2 节点');
});

test('source-list authorization failures clear earlier data even when the body is not JSON', async () => {
  for (const status of [401, 403]) {
    const view = fixture();
    await load(view);
    const refreshing = view.tools.refresh();
    view.requests.at(-1).resolve({ ok: false, status, json: async () => { throw new Error('Invalid JSON'); } });
    await refreshing;
    assert.equal(view.source.children.length, 0);
    assert.equal(view.panel.hidden, true);
    assert.equal(view.signedOut.length, status === 401 ? 1 : 0);
  }
});
