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
    constructor(tag) { this.tag = tag; this.children = []; this.handlers = new Map(); this._value = ''; this.textContent = ''; this.disabled = false; this.hidden = false; this.isConnected = true; this.focusCount = 0; }
    get disabled() { return this._disabled; }
    set disabled(value) {
      this._disabled = value;
      if (value && document?.activeElement === this) document.activeElement = document.body;
    }
    get value() { return this._value; }
    set value(value) { this._value = value; }
    append(...children) {
      this.children.push(...children);
      for (const child of children) child.parentElement = this;
      if (this.tag === 'select' && !this._value) this._value = children[0]?.value || '';
    }
    replaceChildren(...children) {
      this.children = children;
      for (const child of children) child.parentElement = this;
      if (this.tag === 'select') this._value = children[0]?.value || '';
    }
    setAttribute(name, value) { this[name] = value; }
    closest() {
      for (let node = this; node; node = node.parentElement) {
        if (node.hidden || node.inert || node['aria-hidden'] === 'true') return node;
      }
      return null;
    }
    getClientRects() { return this.rendered === false ? [] : [{}]; }
    focus() { if (!this.disabled && !this.hidden) { this.focusCount++; document.activeElement = this; } }
    addEventListener(type, callback) { this.handlers.set(type, callback); }
    click() {
      if (this.tag === 'a') downloads.push({ href: this.href, name: this.download });
      return this.handlers.get('click')?.({ target: this });
    }
    dispatch(type) { return this.handlers.get(type)?.({ target: this }); }
    remove() {}
  }
  const page = { hidden: true };
  const section = { before(panel) { this.panel = panel; } };
  const sourceList = { closest: () => section };
  const body = new Element('body');
  document = {
    activeElement: null,
    body,
    documentElement: new Element('html'),
    hidden: false,
    visibilityState: 'visible',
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

async function load(view, name, id) {
  const promise = view.tools.refresh();
  view.requests.at(-1).resolve(sourceResponse(name, id));
  await promise;
}

async function generateConfig(view, text = 'private config') {
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ size: text.length, text: async () => text }) });
  await exporting;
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
  view.requests.at(-1).resolve({ ok: true, status: 200, headers: new Headers({ 'X-Subhub-Proxy-Count': '1' }),
    blob: async () => ({ synthetic: true, size: 1536, text: async () => 'test config' }) });
  await exporting;
  assert.equal(view.downloads.length, 1);
  assert.equal(view.downloads[0].name, 'subhub-source.json');
  assert.match(view.status.textContent, /已下载/);
  assert.match(view.status.textContent, /1 个节点/);
  assert.doesNotMatch(view.status.textContent, /2 个/);
  assert.match(view.status.textContent, /sing-box JSON/);
  assert.match(view.status.textContent, /文件大小 1\.5 KiB/);
  assert.match(view.status.textContent, /可复制刚生成的配置正文/);
  assert.equal(view.copy.hidden, false);
  const requestCount = view.requests.length;
  await view.copy.click();
  assert.deepEqual(view.copied, ['test config']);
  assert.equal(view.requests.length, requestCount);
  assert.match(view.status.textContent, /含敏感连接信息/);
  assert.equal(view.status.getAttribute?.('aria-atomic') || view.status['aria-atomic'], 'true');
  assert.equal(view.source.disabled, true);
});

test('source exports never download or stage a zero-node config or a legacy empty body', async () => {
  for (const format of ['clash', 'singbox', 'base64']) {
    const view = fixture();
    await load(view);
    view.target.value = format;
    await view.target.dispatch('change');
    const exporting = view.download.click();
    const headers = format === 'base64' ? new Headers() : new Headers({ 'X-Subhub-Proxy-Count': '0' });
    view.requests.at(-1).resolve({ ok: true, headers, blob: async () => new Blob([format === 'base64' ? '' : 'empty config wrapper']) });
    await exporting;
    assert.equal(view.objectUrls.length, 0);
    assert.equal(view.downloads.length, 0);
    assert.equal(view.copy.hidden, true);
    assert.match(view.status.textContent, /没有可导出的节点/);
    assert.equal(view.retry.hidden, false);
  }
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
  assert.doesNotMatch(view.status.textContent, /2 个/);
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
  assert.equal(view.source.disabled, true);
  assert.equal(view.target.disabled, false);
  assert.equal(view.document.activeElement, view.target);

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

test('successful source retries restore enabled pickers for multiple or empty sources', async () => {
  for (const sources of [[], [
    { id: 'source-a', name: 'Source A', node_count: 2 },
    { id: 'source-b', name: 'Source B', node_count: 3 },
  ]]) {
    const view = fixture();
    const failedLoad = view.tools.refresh();
    view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: '暂时无法连接' }) });
    await failedLoad;
    view.retry.focus();
    const retrying = view.retry.click();
    assert.equal(view.source.disabled, true);
    assert.equal(view.target.disabled, true);
    assert.equal(view.refresh.disabled, true);
    view.requests.at(-1).resolve({ ok: true, status: 200, json: async () => ({ ok: true, sources }) });
    await retrying;
    assert.equal(view.retry.hidden, true);
    assert.equal(view.source.disabled, sources.length === 0);
    assert.equal(view.target.disabled, false);
    assert.equal(view.refresh.disabled, false);
    assert.equal(view.document.activeElement, sources.length ? view.source : view.target);
  }
});

test('source retry completion does not steal focus after the user moves or the request is superseded', async () => {
  for (const action of ['move-focus', 'close', 'close-reopen', 'switch-account']) {
    const view = fixture();
    const failedLoad = view.tools.refresh();
    view.requests.at(-1).resolve({ ok: false, status: 503, json: async () => ({ error: '暂时无法连接' }) });
    await failedLoad;
    view.retry.focus();
    const retrying = view.retry.click();
    const request = view.requests.at(-1);
    const other = view.document.createElement('button');
    if (action === 'move-focus') other.focus();
    else if (action === 'switch-account') view.setSession({ epoch: 2, id: 'admin-b', admin: true });
    else {
      view.page.hidden = true;
      view.observer();
      if (action === 'close-reopen') {
        view.page.hidden = false;
        view.observer();
        view.requests.at(-1).resolve({ ok: true, status: 200, json: async () => ({ ok: true, sources: [
          { id: 'current', name: 'Current', node_count: 2 },
          { id: 'other', name: 'Other', node_count: 1 },
        ] }) });
        await new Promise(resolve => setImmediate(resolve));
      }
    }
    const focused = view.document.activeElement;
    request.resolve(sourceResponse('Stale', 'stale'));
    await retrying;
    assert.equal(view.document.activeElement, focused, action);
    if (action === 'close-reopen') assert.equal(view.source.value, 'current');
  }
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
  assert.match(view.status.textContent, /3 个已关联节点；/);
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
  assert.equal(view.source.disabled, false);
  assert.equal(view.source.children[99].value, 'source-99');
  assert.match(view.status.textContent, /来源列表超过 100 项，仅显示前 100 项/);
  await view.source.dispatch('change');
  assert.match(view.status.textContent, /来源列表超过 100 项，仅显示前 100 项/);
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
  assert.equal(view.source.disabled, false);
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
  assert.match(view.status.textContent, /4 个已关联节点；/);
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
  assert.equal(view.source.disabled, true);
  await load(view, 'Other source', 'other');
  assert.equal(view.source.value, '');
  assert.equal(view.source.disabled, false);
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

test('source refresh and export restore their focused actions after success or failure', async () => {
  for (const action of ['refresh', 'download']) {
    for (const rejected of [false, true]) {
      const view = fixture();
      await load(view);
      view[action].focus();
      const pending = view[action].click();
      assert.equal(view.document.activeElement, view.document.body);
      assert.equal(view[action].disabled, true);
      if (rejected) view.requests.at(-1).reject(new Error('network_unavailable'));
      else view.requests.at(-1).resolve(action === 'refresh' ? sourceResponse()
        : { ok: true, status: 200, blob: async () => ({ size: 4, text: async () => 'data' }) });
      await pending;
      assert.equal(view.document.activeElement, rejected ? view.retry : view[action], `${action}, rejected=${rejected}`);
      assert.equal(view[action].disabled, false);
    }
  }
});

test('source refresh and export do not restore outside, hidden or superseded focus', async () => {
  for (const action of ['refresh', 'download']) {
    for (const rejected of [false, true]) {
      for (const change of ['outside', 'unfocused', 'hidden-parent', 'inert-parent', 'aria-hidden-parent', 'css-panel', 'css-target', 'disconnected', 'document-hidden', 'visibility-hidden', 'clear', 'close-reopen', 'new-epoch', 'other-account', 'lost-role']) {
        const view = fixture();
        await load(view);
        if (change !== 'unfocused') view[action].focus();
        else view.document.activeElement = view.document.body;
        const pending = view[action].click();
        const request = view.requests.at(-1);
        const destination = rejected ? view.retry : view[action];
        if (change === 'outside') view.document.createElement('input').focus();
        if (change.endsWith('-parent')) {
          const parent = view.document.createElement('div'); parent.append(view.panel);
          if (change === 'inert-parent') parent.inert = true;
          else parent.setAttribute('aria-hidden', 'true');
        }
        if (change === 'css-panel') view.panel.rendered = false;
        if (change === 'css-target') destination.rendered = false;
        if (change === 'disconnected') view.panel.isConnected = false;
        if (change === 'document-hidden') view.document.hidden = true;
        if (change === 'visibility-hidden') view.document.visibilityState = 'hidden';
        if (change === 'clear' || change === 'close-reopen') view.tools.clear();
        if (change === 'close-reopen') await load(view, 'Replacement');
        if (change === 'new-epoch') view.setSession({ epoch: 2, id: 'admin-a', admin: true }, false);
        if (change === 'other-account') view.setSession({ epoch: 1, id: 'admin-b', admin: true }, false);
        if (change === 'lost-role') view.setSession({ epoch: 1, id: 'admin-a', admin: false }, false);
        const focused = view.document.activeElement;
        const focusCount = view[action].focusCount;
        if (rejected) request.reject(new Error('network_unavailable'));
        else request.resolve(action === 'refresh' ? sourceResponse()
          : { ok: true, status: 200, blob: async () => ({ size: 4, text: async () => 'data' }) });
        await pending;
        assert.equal(view.document.activeElement, focused, `${action}, ${change}, rejected=${rejected}`);
        assert.equal(view[action].focusCount, focusCount, `${action}, ${change}, rejected=${rejected}`);
      }
    }
  }
});

test('configuration copy restores its focused action after success or an enabled download after rejection', async () => {
  for (const rejected of [false, true]) {
    const view = fixture();
    await load(view);
    await generateConfig(view);
    view.copy.focus();
    const gate = deferred(); view.clipboardGate = gate;
    const copying = view.copy.click();
    assert.equal(view.document.activeElement, view.document.body);
    assert.equal(view.copy.disabled, true);
    if (rejected) gate.reject(new Error('clipboard_denied')); else gate.resolve();
    await copying;
    assert.equal(view.document.activeElement, rejected ? view.download : view.copy);
    assert.equal(view.copy.hidden, rejected);
    assert.equal(view.download.disabled, false);
    assert.equal(view.copy['aria-busy'], 'false');
  }
});

test('configuration copy recovers detached or document-root focus without refocusing a retained action', async () => {
  for (const destination of ['detached', 'document-root', 'retained']) {
    const view = fixture();
    await load(view);
    await generateConfig(view);
    view.copy.focus();
    const gate = deferred(); view.clipboardGate = gate;
    const copying = view.copy.click();
    view.document.activeElement = destination === 'detached' ? { isConnected: false }
      : destination === 'document-root' ? view.document.documentElement : view.copy;
    gate.resolve(); await copying;
    assert.equal(view.document.activeElement, view.copy, destination);
    assert.equal(view.copy.focusCount, destination === 'retained' ? 1 : 2, destination);
  }
});

test('configuration copy does not steal focus from another control or a hidden or replaced context', async () => {
  for (const rejected of [false, true]) {
    for (const action of ['outside', 'unfocused', 'hidden-panel', 'hidden-parent', 'inert-parent', 'aria-hidden-parent', 'css-panel', 'css-target', 'disconnected-panel', 'disconnected-target', 'document-hidden', 'visibility-hidden', 'clear', 'pagehide', 'format-change', 'new-epoch', 'other-account', 'lost-role']) {
      const view = fixture();
      await load(view);
      await generateConfig(view);
      if (action !== 'unfocused') view.copy.focus();
      else view.document.activeElement = view.document.body;
      const gate = deferred(); view.clipboardGate = gate;
      const copying = view.copy.click();
      const destination = rejected ? view.download : view.copy;
      if (action === 'outside') view.target.focus();
      if (action === 'hidden-panel') view.panel.hidden = true;
      if (action.endsWith('-parent')) {
        const parent = view.document.createElement('div'); parent.append(view.panel);
        if (action === 'hidden-parent') parent.hidden = true;
        if (action === 'inert-parent') parent.inert = true;
        if (action === 'aria-hidden-parent') parent.setAttribute('aria-hidden', 'true');
      }
      if (action === 'css-panel') view.panel.rendered = false;
      if (action === 'css-target') destination.rendered = false;
      if (action === 'disconnected-panel') view.panel.isConnected = false;
      if (action === 'disconnected-target') destination.isConnected = false;
      if (action === 'document-hidden') view.document.hidden = true;
      if (action === 'visibility-hidden') view.document.visibilityState = 'hidden';
      if (action === 'clear') view.tools.clear();
      if (action === 'pagehide') view.windowEvents.get('pagehide')();
      if (action === 'format-change') { view.target.value = 'base64'; view.target.dispatch('change'); }
      if (action === 'new-epoch') view.setSession({ epoch: 2, id: 'admin-a', admin: true }, false);
      if (action === 'other-account') view.setSession({ epoch: 1, id: 'admin-b', admin: true }, false);
      if (action === 'lost-role') view.setSession({ epoch: 1, id: 'admin-a', admin: false }, false);
      const focused = view.document.activeElement;
      const focusCount = destination.focusCount;
      if (rejected) gate.reject(new Error('clipboard_denied')); else gate.resolve();
      await copying;
      assert.equal(view.document.activeElement, focused, `${action}, rejected=${rejected}`);
      assert.equal(destination.focusCount, focusCount, `${action}, rejected=${rejected}`);
    }
  }
});

test('an old focused configuration copy cannot focus or release a replacement copy', async () => {
  for (const rejected of [false, true]) {
    const view = fixture();
    await load(view);
    await generateConfig(view, 'first config');
    view.copy.focus();
    const staleGate = deferred(); view.clipboardGate = staleGate;
    const staleCopy = view.copy.click();
    await generateConfig(view, 'second config');
    view.copy.focus();
    const currentGate = deferred(); view.clipboardGate = currentGate;
    const currentCopy = view.copy.click();
    const pendingStatus = view.status.textContent;
    if (rejected) staleGate.reject(new Error('old_clipboard_denied')); else staleGate.resolve();
    await staleCopy;
    assert.equal(view.document.activeElement, view.document.body);
    assert.equal(view.copy.disabled, true);
    assert.equal(view.copy['aria-busy'], 'true');
    assert.equal(view.status.textContent, pendingStatus);
    currentGate.resolve(); await currentCopy;
    assert.equal(view.document.activeElement, view.copy);
    assert.equal(view.copy.disabled, false);
  }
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
