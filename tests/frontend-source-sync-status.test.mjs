import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/source-sync-status.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/source-sync-status.css', import.meta.url), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

class ElementStub {
  children = [];
  listeners = new Map();
  parentNode = null;
  className = '';
  hidden = false;
  disabled = false;
  attributes = new Map();
  _text = '';
  constructor(tag) { this.tagName = tag; }
  set textContent(value) { this._text = value; this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  append(...children) { for (const child of children) { child.parentNode = this; this.children.push(child); } }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.children = []; this._text = ''; this.append(...children); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  click() { return this.listeners.get('click')?.({ target: this }); }
  focus() { this.focused = true; }
  querySelector() { return this.children.find(child => child.tagName === 'button') || null; }
  removeChild(child) { this.children = this.children.filter(item => item !== child); child.parentNode = null; }
  insertBefore(child, before) { const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, child); child.parentNode = this; }
  remove() { this.parentNode?.removeChild(this); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
}

function fixture({ admin = true, loadPreviewAsset = async () => true } = {}) {
  const nodes = [];
  const parent = new ElementStub('main');
  const requests = [];
  const windowListeners = new Map();
  const documentListeners = new Map();
  const timers = new Map();
  let nextTimer = 1;
  let panelVisible = true;
  let routeObserver = null;
  let roleObserver = null;
  const previewCalls = [];
  const panelDependencies = {
    authorized: () => allowed,
    epoch: () => epoch,
    api(path) { const task = deferred(); requests.push({ path, ...task }); return task.promise; },
  };
  const previewPanel = {
    bind(value) { previewCalls.push({ type: 'bind', value }); },
    mount(target) { target.appendChild(new ElementStub('button')); previewCalls.push({ type: 'mount', target }); return target; },
    clear() { previewCalls.push({ type: 'clear' }); },
    sync() { previewCalls.push({ type: 'sync' }); },
  };
  const navigator = { onLine: true };
  const window = { addEventListener(type, callback) { windowListeners.set(type, callback); },
    clearTimeout(id) { timers.delete(id); },
    setTimeout(callback, delay) { const id = nextTimer++; timers.set(id, { callback, delay }); return id; } };
  const document = { visibilityState: 'visible', body: new ElementStub('body'), createElement: tag => { const node = new ElementStub(tag); nodes.push(node); return node; },
    addEventListener(type, callback) { documentListeners.set(type, callback); } };
  let epoch = 3;
  let allowed = admin;
  class MutationObserverStub {
    constructor(callback) { routeObserver = callback; }
    observe(target) { if (target === document.body) roleObserver = routeObserver; }
    disconnect() {}
  }
  const page = new ElementStub('section');
  const originalCreate = document.createElement;
  document.createElement = tag => {
    const node = originalCreate(tag);
    let disabled = node.disabled;
    Object.defineProperty(node, 'disabled', {
      get() { return disabled; },
      set(value) {
        disabled = value;
        if (value && document.activeElement === node) document.activeElement = document.body;
      },
    });
    node.getClientRects = () => panelVisible ? [{}] : [];
    node.closest = () => page;
    return node;
  };
  const context = { window, document, Date, navigator, MutationObserver: MutationObserverStub,
    SubHubPanelDeferredAssets: { loadAsset(name) { return loadPreviewAsset(name); } }, SubHubPanelSourceSla: previewPanel };
  runInNewContext(timeSource, context); runInNewContext(script, context);
  const panel = window.SubHubSourceSyncStatus;
  panel.bind(panelDependencies);
  const root = panel.mount(parent);
  return {
    panel, parent, root, nodes, requests, timers, document, windowListeners, documentListeners, previewCalls, panelDependencies,
    setAuth(value, nextEpoch = epoch + 1) { allowed = value; epoch = nextEpoch; },
    changeRole(value) { allowed = value; epoch++; roleObserver?.(); },
    setOnline(value) { navigator.onLine = value; windowListeners.get(value ? 'online' : 'offline')?.(); },
    setVisibility(value) { document.visibilityState = value; documentListeners.get('visibilitychange')?.(); },
    setPanelVisible(value) { panelVisible = value; routeObserver?.(); },
    async tick(id) { const item = timers.get(id); timers.delete(id); item?.callback(); await Promise.resolve(); },
  };
}

const now = Date.parse('2026-12-12T12:00:00Z');
const source = (overrides = {}) => ({
  id: 'opaque-source-id', lastSyncAt: '2026-12-10T11:59:00.000Z', lastContentChangedAt: '2026-12-10T11:58:00.000Z',
  lastAttemptAt: '2026-12-10T11:59:00.000Z', lastHashHit: 9, lastHashHitAt: '2026-12-10T11:59:00.000Z',
  attempts: 10, successes: 10, hashHitRate: 0.9, observedSince: '2026-12-01T00:00:00.000Z',
  lastError: null, nextSyncAt: '2026-12-12T11:00:00.000Z', scheduleReason: 'scheduled', observationAvailable: true, ...overrides,
});

test('mobile sync-status actions keep the 44px touch target after the narrow override', () => {
  assert.match(css, /@media \(max-width: 560px\)[\s\S]*?\.source-sync-status-heading \.btn \{ min-height: 44px; \}/);
});

test('status descriptions report contract timestamps, counters and high hash-hit rate', () => {
  const { panel } = fixture();
  const report = panel.describe(source(), now);
  assert.equal(report.warning, true);
  assert.match(report.freshness, /超过 48 小时未成功/);
  assert.match(report.hashMessage, /90%/);
  assert.match(report.hashMessage, /10 次成功/);
  assert.match(report.hashMessage, /稳定订阅常见/);
  assert.match(report.counts, /观察期尝试 10 次 · 成功 10 次/);
  assert.ok(report.details.some(value => value.includes('预计最早自动同步')));
});

test('future automatic sync estimates remain visible without accepting future history', () => {
  const { panel } = fixture();
  const report = panel.describe(source({
    nextSyncAt: '2026-12-12T13:00:00.000Z',
    lastAttemptAt: '2026-12-12T13:00:00.000Z',
  }), now);
  assert.ok(report.details.some(value => value.includes('预计最早自动同步')));
  assert.doesNotMatch(report.details.join(' · '), /最近尝试/);
  const tooFar = panel.describe(source({ nextSyncAt: '2026-12-15T12:00:00.000Z' }), now);
  assert.doesNotMatch(tooFar.details.join(' · '), /预计最早自动同步/);
});

test('impossible last-success dates remain unknown rather than creating stale status', () => {
  const { panel } = fixture();
  const report = panel.describe(source({ lastSyncAt: '2026-02-30T12:00:00Z', observedSince: null }), now);
  assert.match(report.freshness, /新鲜度未知/);
  assert.equal(report.warning, false);
});

test('unknown, disabled and quota-paused sources avoid false stale alerts', () => {
  const { panel } = fixture();
  assert.equal(panel.describe(source({ scheduleReason: 'remote_disabled' }), now).warning, false);
  assert.equal(panel.describe(source({ scheduleReason: 'quota_paused' }), now).warning, false);
  const unknown = panel.describe(source({ scheduleReason: 'scheduled', lastSyncAt: null, observedSince: null, successes: 0, hashHitRate: null }), now);
  assert.equal(unknown.warning, false);
  assert.match(unknown.freshness, /未知/);
  assert.match(unknown.hashMessage, /未知/);
  const unavailable = panel.describe(source({ observationAvailable: false, attempts: 0, successes: 0, lastHashHit: 0, hashHitRate: 0 }), now);
  assert.match(unavailable.counts, /尝试 未知 次 · 成功 未知 次/);
  assert.match(unavailable.hashMessage, /未知/);
});

test('hash-rate notices require ten valid successes and reject malformed fields', () => {
  const { panel } = fixture();
  assert.doesNotMatch(panel.describe(source({ successes: 9, hashHitRate: 0.05 }), now).hashMessage, /仅作提示/);
  assert.match(panel.describe(source({ successes: 10, hashHitRate: 0.1 }), now).hashMessage, /仅作提示/);
  const malformed = panel.describe(source({ attempts: -4, successes: 2.2, lastHashHit: 80, hashHitRate: 5, scheduleReason: '<img>' }), now);
  assert.match(malformed.counts, /尝试 未知 次 · 成功 未知 次/);
  assert.match(malformed.schedule, /字段不完整/);
  assert.doesNotMatch(malformed.hashMessage, /8000%|NaN|Infinity/);
  const contradictory = panel.describe(source({ attempts: 10, successes: 0, lastHashHit: 9, hashHitRate: 0.9 }), now);
  assert.match(contradictory.hashMessage, /未知/);
  const inherited = panel.describe(source({ lastError: { code: 'toString', at: '2099-01-01T00:00:00Z' } }), now);
  assert.equal(inherited.errorMessage, null);
  assert.doesNotMatch(inherited.details.join(' '), /2099/);
});

test('available windows without successful observations leave the hash-hit rate unknown', () => {
  const { panel } = fixture();
  for (const attempts of [0, 10]) {
    const report = panel.describe(source({ attempts, successes: 0, lastHashHit: 0, hashHitRate: 0, lastSyncAt: null, lastHashHitAt: null }), now);
    assert.equal(report.counts, '观察期尝试 ' + attempts + ' 次 · 成功 0 次');
    assert.match(report.hashMessage, /命中率未知/);
    assert.doesNotMatch(report.hashMessage, /0%|仅作提示/);
  }
});

test('successful observations with no hash hits retain a genuine zero-percent rate', () => {
  const { panel } = fixture();
  const report = panel.describe(source({ lastHashHit: 0, hashHitRate: 0, lastHashHitAt: null }), now);
  assert.match(report.hashMessage, /相同正文命中率 0%（10 次成功）/);
  assert.match(report.hashMessage, /命中率较低/);
  assert.doesNotMatch(report.hashMessage, /未知/);
});

test('GET status uses a bounded cache and renders only anonymous, whitelisted data', async () => {
  const view = fixture();
  const loading = view.panel.update([{ id: 'opaque-source-id', name: 'Do not expose', url: 'https://secret.invalid/token' }]);
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].path, '/api/subs/status');
  view.requests[0].resolve({ sources: [source({ lastError: { code: 'fetch_failed', at: '2026-12-10T12:00:00Z', message: 'https://secret.invalid/token' } })] });
  assert.equal(await loading, true);
  assert.match(view.root.textContent, /来源 1/);
  assert.match(view.root.textContent, /相同正文命中率 90%/);
  assert.match(view.root.textContent, /未能获取内容/);
  assert.doesNotMatch(view.root.textContent, /opaque-source-id|Do not expose|secret\.invalid|token/);
  await view.panel.update([{ id: 'opaque-source-id' }]);
  assert.equal(view.requests.length, 1);
});

test('missing history and failing network requests stay actionable without leaking errors', async () => {
  const view = fixture();
  const refreshing = view.panel.update([{ id: 'opaque-source-id' }]);
  view.requests[0].reject(new Error('https://vendor.invalid/?token=secret'));
  assert.equal(await refreshing, false);
  assert.match(view.root.textContent, /状态暂时不可用/);
  assert.doesNotMatch(view.root.textContent, /vendor\.invalid|secret/);
  const retry = view.nodes.find(node => node.tagName === 'button');
  assert.equal(retry.hidden, false);
  const next = retry.click();
  assert.equal(view.requests.length, 2);
  view.requests[1].resolve({ sources: [] });
  await next;
});

test('unauthorized users make no status request and logout invalidates late responses', async () => {
  const member = fixture({ admin: false });
  assert.equal(member.requests.length, 0);
  assert.match(member.root.textContent, /需要管理员登录/);
  member.setAuth(true);
  const view = fixture();
  const loading = view.panel.update([{ id: 'opaque-source-id' }]);
  view.setAuth(false);
  view.panel.clear();
  view.requests[0].resolve({ sources: [source()] });
  assert.equal(await loading, false);
  assert.doesNotMatch(view.root.textContent, /相同正文命中率/);
});

test('automatic polling is bounded by exponential backoff and stops after five failures', async () => {
  const view = fixture();
  const first = view.panel.update([{ id: 'opaque-source-id' }]);
  view.requests[0].resolve({ sources: [source()] });
  await first;
  let timer = [...view.timers.entries()][0];
  assert.equal(timer[1].delay, 60000);
  await view.tick(timer[0]);
  assert.equal(view.requests.length, 2);
  view.requests[1].reject(new Error('temporary failure'));
  await Promise.resolve(); await Promise.resolve();
  timer = [...view.timers.entries()][0];
  assert.equal(timer[1].delay, 120000);
  for (let failure = 1; failure < 4; failure++) {
    await view.tick(timer[0]);
    const request = view.requests.at(-1);
    request.reject(new Error('temporary failure'));
    await Promise.resolve(); await Promise.resolve();
    timer = [...view.timers.entries()][0];
    assert.equal(timer[1].delay, Math.min(900000, 60000 * 2 ** (failure + 1)));
  }
  assert.equal(timer[1].delay, 900000);
  await view.tick(timer[0]);
  view.requests.at(-1).reject(new Error('temporary failure'));
  await Promise.resolve(); await Promise.resolve();
  assert.equal(view.timers.size, 0);
  assert.match(view.root.textContent, /自动更新已停止/);
});

test('hidden/offline panels pause timers; visibility and connectivity restore polling', async () => {
  const view = fixture();
  const initial = view.panel.update([{ id: 'opaque-source-id' }]);
  view.requests[0].resolve({ sources: [source()] }); await initial;
  assert.equal(view.timers.size, 1);
  view.setVisibility('hidden');
  assert.equal(view.timers.size, 0);
  view.setVisibility('visible');
  assert.equal(view.timers.size, 1);
  view.setOnline(false);
  assert.equal(view.timers.size, 0);
  view.setOnline(true);
  assert.equal(view.timers.size, 1);
});

test('pause control, manual retry and logout clear pending automatic reads', async () => {
  const view = fixture();
  const loading = view.panel.update([{ id: 'opaque-source-id' }]);
  view.requests[0].resolve({ sources: [source()] }); await loading;
  const pause = view.nodes.find(node => node.tagName === 'button' && node.textContent.includes('暂停自动更新'));
  pause.click();
  assert.equal(view.timers.size, 0);
  assert.equal(pause.attributes.get('aria-pressed'), 'false');
  pause.click();
  assert.equal(view.timers.size, 1);
  view.setAuth(false);
  view.panel.clear();
  assert.equal(view.timers.size, 0);
  assert.match(view.root.textContent, /已停止/);
});

test('route-hidden panels pause reads and resume with one bounded timer', async () => {
  const view = fixture();
  const loading = view.panel.update([{ id: 'opaque-source-id' }]);
  view.requests[0].resolve({ sources: [source()] }); await loading;
  view.setPanelVisible(false);
  assert.equal(view.timers.size, 0);
  assert.equal(await view.panel.refresh(true), false);
  assert.equal(view.requests.length, 1);
  view.setPanelVisible(true);
  assert.equal(view.timers.size, 1);
  assert.equal([...view.timers.values()][0].delay, 60000);
  view.setPanelVisible(true);
  assert.equal(view.timers.size, 1);
});

test('cancelled timer and old same-session request cannot interfere after clear', async () => {
  const view = fixture();
  const initial = view.panel.update([{ id: 'opaque-source-id' }]);
  view.requests[0].resolve({ sources: [source()] }); await initial;
  const cancelled = [...view.timers.values()][0];
  view.panel.clear();
  const current = view.panel.update([{ id: 'new-source' }]);
  cancelled.callback();
  assert.equal(view.requests.length, 2);
  view.requests[1].resolve({ sources: [] }); await current;
  const previous = view.panel.refresh(true);
  view.panel.clear();
  const next = view.panel.update([{ id: 'new-source' }]);
  view.requests[2].resolve({ sources: [source()] }); await previous;
  assert.match(view.root.textContent, /正在读取/);
  assert.equal(view.timers.size, 0);
  view.requests[3].resolve({ sources: [] }); await next;
  assert.equal(view.timers.size, 1);
});

test('the SLA preview has a separate explicit lazy-load action and mounts into the shared panel', async () => {
  const assetCalls = [];
  const view = fixture({ loadPreviewAsset: async name => { assetCalls.push(name); return true; } });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  assert.ok(button);
  assert.equal(assetCalls.length, 0);
  assert.match(button.getAttribute('aria-describedby'), /PreviewStatus/);
  assert.equal(button.getAttribute('aria-busy'), 'false');
  view.document.activeElement = button;
  assert.equal(await button.click(), true);
  assert.deepEqual(assetCalls, ['sourceSlaPreview']);
  const mounting = view.previewCalls.slice(-2);
  assert.deepEqual(mounting.map(call => call.type), ['bind', 'mount']);
  assert.equal(mounting[0].value, view.panelDependencies);
  assert.equal(mounting[1].target.id, 'sourceSyncStatusPreviewMount');
  assert.equal(mounting[1].target.children[0].focused, true);
  assert.equal(button.hidden, true);
  assert.equal(button.parentNode, view.root.children.at(-1));
});

test('loaded SLA preview restores its lazy-load action after role loss and reauthentication', async () => {
  const view = fixture();
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  const status = view.nodes.find(node => node.id === 'sourceSyncStatusPreviewStatus');
  assert.equal(await button.click(), true);
  assert.equal(button.hidden, true);
  assert.equal(status.hidden, true);

  view.changeRole(false);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /管理员登录/);

  view.changeRole(true);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /手动预演/);

  view.setAuth(false);
  view.panel.clear();
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  view.setAuth(true, 9);
  view.panel.update([]);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /手动预演/);
});

test('failed preview asset loads remain retryable and do not leak error details', async () => {
  const assetCalls = [];
  const view = fixture({ loadPreviewAsset: async name => { assetCalls.push(name); return assetCalls.length > 1; } });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  assert.equal(await button.click(), false);
  const status = view.nodes.find(node => node.id === 'sourceSyncStatusPreviewStatus');
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /手动重试/);
  assert.doesNotMatch(status.textContent, /Error|stack|token/i);
  assert.equal(await button.click(), true);
  assert.deepEqual(assetCalls, ['sourceSlaPreview', 'sourceSlaPreview']);
});

test('logout invalidates pending preview asset loads and clears mounted SLA state', async () => {
  const pending = deferred();
  const view = fixture({ loadPreviewAsset: () => pending.promise });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  const loading = button.click();
  view.setAuth(false);
  view.panel.clear();
  pending.resolve(true);
  assert.equal(await loading, false);
  assert.ok(view.previewCalls.length > 0);
  assert.ok(view.previewCalls.every(call => call.type === 'clear'));
  assert.match(view.nodes.find(node => node.id === 'sourceSyncStatusPreviewStatus').textContent, /管理员登录/);
});

test('preview loading does not steal focus after the administrator moves elsewhere', async () => {
  const pending = deferred();
  const view = fixture({ loadPreviewAsset: () => pending.promise });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  view.document.activeElement = button;
  const loading = button.click();
  assert.equal(view.document.activeElement, view.document.body);
  const nextFocus = new ElementStub('input');
  view.document.activeElement = nextFocus;
  pending.resolve(true);
  assert.equal(await loading, true);
  assert.equal(nextFocus.focused, undefined);
  assert.equal(view.previewCalls.at(-1).target.children[0].focused, undefined);
});

test('preview loading transfers focus after disabling the focused loader blurs it to the body', async () => {
  const pending = deferred();
  const view = fixture({ loadPreviewAsset: () => pending.promise });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  view.document.activeElement = button;
  const loading = button.click();
  assert.equal(button.disabled, true);
  assert.equal(view.document.activeElement, view.document.body);
  pending.resolve(true);
  assert.equal(await loading, true);
  assert.equal(view.previewCalls.at(-1).target.children[0].focused, true);
  assert.equal(button.hidden, true);
});

test('preview loading does not move focus into a page hidden while the asset loads', async () => {
  const pending = deferred();
  const view = fixture({ loadPreviewAsset: () => pending.promise });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  view.document.activeElement = button;
  const loading = button.click();
  view.setPanelVisible(false);
  pending.resolve(true);
  assert.equal(await loading, true);
  assert.equal(view.previewCalls.at(-1).target.children[0].focused, undefined);
});

test('preview loading stays disabled while a resume event fires', async () => {
  const pending = deferred();
  const view = fixture({ loadPreviewAsset: () => pending.promise });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  const loading = button.click();
  assert.equal(button.disabled, true);
  view.setOnline(true);
  view.setPanelVisible(true);
  assert.equal(button.disabled, true);
  pending.resolve(true);
  assert.equal(await loading, true);
});

test('failed preview loading restores focus only when disabling released it', async () => {
  const pending = deferred();
  const view = fixture({ loadPreviewAsset: () => pending.promise });
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  view.document.activeElement = button;
  const loading = button.click();
  assert.equal(view.document.activeElement, view.document.body);
  pending.reject(new Error('network')); await loading;
  assert.equal(button.focused, true);

  const retryPending = deferred();
  const retryView = fixture({ loadPreviewAsset: () => retryPending.promise });
  const retryButton = retryView.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  retryView.document.activeElement = retryButton;
  const retry = retryButton.click();
  const external = new ElementStub('input');
  retryView.document.activeElement = external;
  retryPending.reject(new Error('network')); await retry;
  assert.equal(retryButton.focused, undefined);
});

test('role changes hide and clear the preview when access is removed, then restore its action', async () => {
  const view = fixture();
  const button = view.nodes.find(node => node.tagName === 'button' && node.textContent === '加载同步证据门槛预演台');
  view.changeRole(false);
  assert.equal(button.disabled, true);
  assert.equal(view.previewCalls.at(-1).type, 'clear');
  view.changeRole(true);
  assert.equal(button.disabled, false);
  assert.equal(view.previewCalls.at(-1).type, 'clear');
});
