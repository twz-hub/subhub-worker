import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const loader = readFileSync(new URL('../static/panel-deferred-assets.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const sourceSync = readFileSync(new URL('../static/source-sync-status.js', import.meta.url), 'utf8');

test('unreachable legacy assets stay removed while the current share module remains wired', () => {
  for (const file of ['panel-ux-enhancements.js', 'panel-share-page.js', 'panel-share-page.css']) {
    assert.equal(existsSync(new URL('../static/' + file, import.meta.url)), false);
    assert.equal(html.includes('/' + file), false);
  }
  assert.doesNotMatch(app, /SubHubPanelSharePage\?/);
  assert.match(loader, /sharePage: \{[^}]*script: 'panel-share-page-v2'/);
  assert.match(app, /SubHubPanelSharePageV2\?\.update\(\)/);
});

class Element {
  children = [];
  dataset = {};
  attributes = {};
  events = {};
  disabled = false;
  textContent = '';
  isConnected = true;
  parentNode = null;
  ownerDocument = null;
  onclick = null;
  focused = false;
  appendChild(child) { child.parentNode = this; child.isConnected = this.isConnected; this.children.push(child); return child; }
  addEventListener(name, handler) { this.events[name] = handler; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  focus() { this.focused = true; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  remove() {
    this.isConnected = false;
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(item => item !== this);
  }
  click() { return this.onclick?.() ?? this.events.click?.(); }
}

function fixture({ failOnce = false, failResource = null, manualResourceLoading = false, setTimeout = globalThis.setTimeout, clearTimeout = globalThis.clearTimeout } = {}) {
  const document = { head: new Element(), body: new Element(), documentElement: new Element(), activeElement: null, elements: new Map(), resources: [], failOnce, failResource };
  document.head.ownerDocument = document;
  document.body.ownerDocument = document;
  document.documentElement.ownerDocument = document;
  for (const [name, buttonId, statusId, parentId] of [
    ['nodeSavedViews', '', 'savedNodeViewStatus', ''],
    ['importTemplates', 'retryImportTemplates', 'importTemplatesLoadStatus', 'importTemplates'],
    ['settingsBrowser', 'retrySettingsBrowser', 'settingsBrowserLoadStatus', 'page-settings'],
    ['panelLayout', 'panelLayoutLoad', 'panelLayoutLoadStatus', 'panelLayoutMount'],
    ['observations', 'panelObservationsLoad', 'panelObservationsLoadStatus', 'panelObservationsMount'],
    ['signedLinks', 'signedLinksLoad', 'signedLinksLoadStatus', 'signedLinksMount'],
    ['healthAlertRules', 'healthAlertRulesLoad', 'healthAlertRulesLoadStatus', 'healthAlertRulesMount'],
    ['sourceSyncStatus', 'sourceSyncStatusLoad', 'sourceSyncStatusLoadStatus', 'sourceSyncStatusMount'],
    ['healthTrends', 'healthTrendsLoad', 'healthTrendsLoadStatus', 'healthTrendsMount'],
    ['offlinePanel', 'panelOfflineLoad', 'panelOfflineLoadStatus', 'panelOfflineMount'],
  ]) {
    const parent = new Element(), button = new Element(), status = new Element();
    button.id = buttonId; status.id = statusId; parent.id = parentId;
    document.elements.set(buttonId, button); document.elements.set(statusId, status); document.elements.set(parentId, parent);
    parent.appendChild(button); parent.appendChild(status);
  }
  const retryButton = new Element();
  retryButton.id = 'retrySavedNodeViews';
  retryButton.hidden = true;
  document.elements.set(retryButton.id, retryButton);
  const sourceCardsRetry = new Element();
  sourceCardsRetry.id = 'retrySourceCards';
  sourceCardsRetry.hidden = true;
  document.elements.set(sourceCardsRetry.id, sourceCardsRetry);
  const sourceCardsStatus = new Element();
  sourceCardsStatus.id = 'sourceCardsLoadStatus';
  document.elements.set(sourceCardsStatus.id, sourceCardsStatus);
  const sourceList = new Element();
  sourceList.id = 'subSourceList';
  document.elements.set(sourceList.id, sourceList);
  const importRetry = document.elements.get('retryImportTemplates');
  importRetry.hidden = true;
  document.elements.get('importTemplates').hidden = true;
  const importSummary = new Element();
  importSummary.id = 'importTemplatesSummary';
  document.elements.set(importSummary.id, importSummary);
  const savedViews = new Element();
  savedViews.id = 'savedNodeViews';
  document.elements.set(savedViews.id, savedViews);
  const settingsSearchBar = new Element();
  settingsSearchBar.id = 'settingsSearchBar';
  settingsSearchBar.hidden = true;
  const settingsSearch = new Element();
  settingsSearch.id = 'settingsSearch';
  settingsSearch.ownerDocument = document;
  settingsSearchBar.appendChild(settingsSearch);
  document.elements.set(settingsSearchBar.id, settingsSearchBar);
  document.elements.set(settingsSearch.id, settingsSearch);
  document.elements.get('retrySettingsBrowser').hidden = true;
  document.createElement = tag => new Element(tag);
  document.getElementById = id => document.elements.get(id) || null;
  document.querySelector = selector => {
    const match = selector.match(/^link\[data-panel-deferred-asset="([^"]+)"\]$/);
    return match ? document.head.children.find(child => child.tagName === 'link' && child.dataset.panelDeferredAsset === match[1]) || null : null;
  };
  document.head.appendChild = child => {
    child.parentNode = document.head; child.tagName = child.tagName || child.rel || 'script';
    document.head.children.push(child); document.resources.push(child);
    const resource = child.src || child.href;
    const fail = document.failOnce || document.failResource === resource;
    document.failOnce = false;
    if (document.failResource === resource) document.failResource = null;
    if (!manualResourceLoading) queueMicrotask(() => {
      if (!fail && child.src === '/panel-session.js') window.SubHubSessionBoundary = {};
      if (!fail && child.src === '/user-workspace.js') window.SubHubUserWorkspace = { bind() {}, load() {} };
      fail ? child.onerror?.() : child.onload?.();
    });
    return child;
  };
  const window = {};
  runInNewContext(loader, { window, document, setTimeout, clearTimeout });
  return { api: window.SubHubPanelDeferredAssets, document, window };
}

test('new feature assets are absent from eager HTML and exposed as accessible explicit actions', () => {
  for (const file of ['panel-observations', 'signed-links', 'health-alert-rules', 'source-sync-status', 'panel-source-sla', 'health-trends-api', 'panel-dashboard-v2', 'node-compare-v2', 'panel-share-page-v2', 'panel-shortcuts-v2', 'panel-keyboard-macros', 'panel-offline']) {
    assert.doesNotMatch(html, new RegExp(`<script[^>]+src="/${file}\\.js"`));
    assert.doesNotMatch(html, new RegExp(`<link[^>]+href="/${file}\\.css"`));
  }
  assert.doesNotMatch(html, /<script[^>]+src="\/health-analytics\.js"/);
  assert.doesNotMatch(html, /<link[^>]+href="\/health-analytics\.css"/);
  assert.match(loader, /healthAnalytics:\s*\{[^}]*script:\s*'health-analytics'/);
  assert.ok(html.indexOf('/panel-deferred-assets.js') < html.indexOf('/app.js'));
  for (const [id, label] of [['panelObservationsLoad', '运维观察'], ['signedLinksLoad', '签名链接'], ['healthAlertRulesLoad', '健康告警规则'], ['sourceSyncStatusLoad', '同步状态'], ['healthTrendsLoad', '健康趋势'], ['panelDashboardV2Load', '仪表盘二期'], ['nodeCompareV2Load', '对比二期'], ['panelSharePageLoad', '分享页二期'], ['panelShortcutsV2Load', '快捷键参考'], ['panelKeyboardMacrosLoad', '导航宏'], ['panelOfflineLoad', '加载离线参考状态']]) {
    assert.ok(html.includes(`id="${id}"`));
    assert.ok(html.includes(`aria-describedby="${id}Status"`));
    assert.ok(html.includes(label));
  }
});

test('dashboard analytics and import-preview helpers stay outside the eager application bundle', async () => {
  assert.match(app, /loadAsset\('healthAnalytics'\)/);
  assert.match(app, /page === 'dashboard'[\s\S]*?ensureHealthAnalytics\(\)/);
  assert.match(html, /<script defer src="\/app\.js"><\/script>/);
  const view = fixture();
  assert.equal(await view.api.loadAsset('healthAnalytics'), true);
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), ['/health-analytics.css', '/health-analytics.js']);
});

test('saved node views load without styles only when entering the node workspace', async () => {
  const view = fixture();
  const ready = [];
  assert.doesNotMatch(html, /<script[^>]+src="\/node-saved-views\.js"/);
  assert.match(app, /name === 'nodeSavedViews'\)[\s\S]*?SubHubNodeSavedViews\?\.bind\(/);
  await view.api.loadPage('nodes', name => ready.push(name));
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), ['/node-saved-views.js']);
  assert.deepEqual(ready, ['nodeSavedViews']);
  assert.equal(view.document.getElementById('retrySavedNodeViews').hidden, true);
});

test('panel session script timeouts clear the pending request and allow a bounded retry', async () => {
  const timers = [];
  const view = fixture({ manualResourceLoading: true,
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; }, clearTimeout() {} });
  const first = view.api.loadAsset('panelSession');
  assert.equal(view.document.resources.length, 1);
  assert.equal(view.document.resources[0].src, '/panel-session.js');
  assert.equal(timers[0].delay, 5000);
  timers[0].callback();
  assert.equal(await first, false);
  assert.equal(view.document.resources[0].isConnected, false);

  const retry = view.api.loadAsset('panelSession');
  assert.equal(view.document.resources.length, 2);
  view.window.SubHubSessionBoundary = {};
  view.document.resources[1].onload();
  assert.equal(await retry, true);
});

test('late events from a timed-out session script cannot settle or disarm its retry', async () => {
  for (const event of ['onload', 'onerror']) {
    const timers = [];
    const view = fixture({ manualResourceLoading: true,
      setTimeout(callback) { timers.push(callback); return timers.length; }, clearTimeout() {} });
    const first = view.api.loadAsset('panelSession');
    const stale = view.document.resources[0];
    timers[0]();
    assert.equal(await first, false, event);
    const retry = view.api.loadAsset('panelSession');
    stale[event]();
    timers[1]();
    assert.equal(await retry, false, event);
    assert.equal(view.document.resources[1].isConnected, false, event);
    const next = view.api.loadAsset('panelSession');
    assert.equal(view.document.resources.length, 3, event);
    view.window.SubHubSessionBoundary = {};
    view.document.resources[2].onload();
    assert.equal(await next, true, event);
  }
});

test('a completed script without a session boundary is a retryable loading failure', async () => {
  const view = fixture({ manualResourceLoading: true });
  const failed = view.api.loadAsset('panelSession');
  view.document.resources[0].onload();
  assert.equal(await failed, false);
  assert.equal(view.document.resources[0].isConnected, false);

  const retry = view.api.loadAsset('panelSession');
  assert.equal(view.document.resources.length, 2);
  view.window.SubHubSessionBoundary = {};
  view.document.resources[1].onload();
  assert.equal(await retry, true);
});

test('a loaded user-workspace script without its API stays retryable', async () => {
  const view = fixture({ manualResourceLoading: true });
  const failed = view.api.loadAsset('userWorkspace');
  view.document.resources[0].onload();
  await Promise.resolve();
  assert.equal(view.document.resources[1].src, '/user-workspace.js');
  view.document.resources[1].onload();
  assert.equal(await failed, false);
  assert.equal(view.document.resources[1].isConnected, false);

  const retry = view.api.loadAsset('userWorkspace');
  await Promise.resolve();
  assert.equal(view.document.resources.length, 3);
  view.window.SubHubUserWorkspace = { bind() {}, load() {} };
  view.document.resources[2].onload();
  assert.equal(await retry, true);
});

test('a hung user-workspace style times out and a late event cannot block retry', async () => {
  const timers = [];
  const view = fixture({ manualResourceLoading: true,
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; }, clearTimeout() {} });
  const failedStyle = view.api.loadAsset('userWorkspace');
  assert.equal(view.document.resources[0].href, '/user-workspace.css');
  timers[0].callback();
  assert.equal(await failedStyle, false);
  assert.equal(view.document.resources[0].isConnected, false);

  const styleRetry = view.api.loadAsset('userWorkspace');
  const staleStyle = view.document.resources[0];
  staleStyle.onload();
  timers[1].callback();
  assert.equal(await Promise.race([styleRetry.then(() => true, () => true),
    new Promise(resolve => globalThis.setTimeout(() => resolve(false), 0))]), true,
    'the prior style event must not disarm the active retry timeout');
  assert.equal(await styleRetry, false, 'a late event from a timed-out style cannot settle a retry');
  assert.equal(view.document.resources[1].isConnected, false);

  const retry = view.api.loadAsset('userWorkspace');
  const activeStyle = view.document.resources[2];
  activeStyle.onload();
  await Promise.resolve();
  assert.equal(view.document.resources[3].src, '/user-workspace.js');
  view.window.SubHubUserWorkspace = { bind() {}, load() {} };
  view.document.resources[3].onload();
  assert.equal(await retry, true);
});

test('a hung user-workspace script times out and can be retried', async () => {
  const timers = [];
  const view = fixture({ manualResourceLoading: true,
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; }, clearTimeout() {} });
  const failed = view.api.loadAsset('userWorkspace');
  view.document.resources[0].onload();
  await Promise.resolve();
  assert.equal(view.document.resources[1].src, '/user-workspace.js');
  timers[1].callback();
  assert.equal(await failed, false);
  assert.equal(view.document.resources[1].isConnected, false);

  const retry = view.api.loadAsset('userWorkspace');
  await Promise.resolve();
  assert.equal(view.document.resources.length, 3);
  assert.equal(view.document.resources[2].src, '/user-workspace.js');
  view.window.SubHubUserWorkspace = { bind() {}, load() {} };
  view.document.resources[2].onload();
  assert.equal(await retry, true);
});

test('a late user-workspace script event cannot disarm an active retry', async () => {
  const timers = [];
  const view = fixture({ manualResourceLoading: true,
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; }, clearTimeout() {} });
  const first = view.api.loadAsset('userWorkspace');
  view.document.resources[0].onload();
  await Promise.resolve();
  const staleScript = view.document.resources[1];
  timers[1].callback();
  assert.equal(await first, false);

  const retry = view.api.loadAsset('userWorkspace');
  await Promise.resolve();
  view.window.SubHubUserWorkspace = { bind() {}, load() {} };
  staleScript.onload();
  timers[2].callback();
  assert.equal(await Promise.race([retry.then(() => true, () => true),
    new Promise(resolve => globalThis.setTimeout(() => resolve(false), 0))]), true,
    'the stale script event must not disarm the active retry timeout');
  assert.equal(await retry, false);

  const finalRetry = view.api.loadAsset('userWorkspace');
  await Promise.resolve();
  assert.equal(view.document.resources[3].src, '/user-workspace.js');
  view.document.resources[3].onload();
  assert.equal(await finalRetry, true);
});

test('failed node-view loading offers an accessible in-place retry without leaving the node page', async () => {
  const view = fixture({ failOnce: true });
  const status = view.document.getElementById('savedNodeViewStatus');
  const retry = view.document.getElementById('retrySavedNodeViews');
  const savedViews = view.document.getElementById('savedNodeViews');
  const ready = [];
  assert.match(html, /id="retrySavedNodeViews"[^>]+aria-describedby="savedNodeViewStatus"[^>]+hidden/);
  await view.api.loadPage('nodes', name => ready.push(name));
  assert.equal(retry.hidden, false);
  assert.match(status.textContent, /可在此重试/);
  assert.deepEqual(ready, []);
  view.document.activeElement = retry;
  const retryRequest = retry.click();
  assert.equal(retry.disabled, true);
  assert.equal(retry.attributes['aria-busy'], 'true');
  assert.match(status.textContent, /正在重试/);
  await retryRequest;
  assert.deepEqual(ready, ['nodeSavedViews']);
  assert.equal(retry.hidden, true);
  assert.equal(retry.disabled, false);
  assert.equal(retry.attributes['aria-busy'], undefined);
  assert.equal(savedViews.focused, true);
  assert.equal(status.textContent, '筛选视图已加载。');
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), [
    '/node-saved-views.js', '/node-saved-views.js',
  ]);
});

test('failed import template assets expose an in-place retry and return focus to the library', async () => {
  const view = fixture({ failOnce: true });
  const status = view.document.getElementById('importTemplatesLoadStatus');
  const retry = view.document.getElementById('retryImportTemplates');
  const summary = view.document.getElementById('importTemplatesSummary');
  const ready = [];
  assert.match(html, /id="retryImportTemplates"[^>]+aria-describedby="importTemplatesLoadStatus"[^>]+hidden/);
  assert.match(html, /id="importTemplatesLoadStatus"[^>]+role="status"[^>]+aria-live="polite"/);
  assert.match(loader, /importTemplates:\s*\{[^}]*failureStatus:\s*'importTemplatesLoadStatus'[^}]*retryButton:\s*'retryImportTemplates'/);
  await view.api.loadPage('import', name => ready.push(name));
  assert.equal(retry.hidden, false);
  assert.match(status.textContent, /模板库加载失败；可在此重试/);
  assert.deepEqual(ready, ['sourceCards']);
  view.document.activeElement = retry;
  const pending = retry.click();
  assert.equal(retry.disabled, true);
  assert.equal(retry.attributes['aria-busy'], 'true');
  assert.match(status.textContent, /正在重试/);
  assert.equal(retry.click(), undefined);
  await pending;
  assert.deepEqual(ready, ['sourceCards', 'importTemplates']);
  assert.equal(retry.hidden, true);
  assert.equal(retry.disabled, false);
  assert.equal(retry.attributes['aria-busy'], undefined);
  assert.equal(summary.focused, true);
  assert.equal(status.textContent, '导入模板库已加载；可展开使用。');
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), [
    '/import-templates.css', '/source-cards.css', '/source-cards.js', '/import-templates.css', '/import-templates.js',
  ]);
});

test('failed source-card styles expose an accessible retry and restore focus to the source list', async () => {
  const view = fixture({ failResource: '/source-cards.css' });
  const status = view.document.getElementById('sourceCardsLoadStatus');
  const retry = view.document.getElementById('retrySourceCards');
  const sourceList = view.document.getElementById('subSourceList');
  const ready = [];
  assert.match(html, /id="retrySourceCards"[^>]+aria-describedby="sourceCardsLoadStatus"[^>]+hidden/);
  assert.match(html, /id="sourceCardsLoadStatus"[^>]+role="status"[^>]+aria-live="polite"/);
  assert.match(loader, /sourceCards:\s*\{[^}]*failureStatus:\s*'sourceCardsLoadStatus'[^}]*retryButton:\s*'retrySourceCards'[^}]*successFocus:\s*'subSourceList'/);
  assert.match(html, /id="subSourceList"[^>]*tabindex="-1"/);
  assert.match(readFileSync(new URL('../static/style.css', import.meta.url), 'utf8'), /\.source-cards-load-recovery\s*\{[^}]*flex-wrap:\s*wrap/s);
  await view.api.loadPage('import', name => ready.push(name));
  assert.deepEqual(ready, ['importTemplates']);
  assert.equal(retry.hidden, false);
  assert.match(status.textContent, /增强加载失败；订阅源列表仍可使用，可在此重试/);
  const failedResources = view.document.resources.length;
  await view.api.loadPage('import', name => ready.push(name));
  assert.deepEqual(ready.filter(name => name === 'sourceCards'), []);
  assert.equal(view.document.resources.length, failedResources);
  ready.length = 0;
  view.document.activeElement = retry;
  const pending = retry.click();
  assert.equal(retry.disabled, true);
  assert.equal(retry.attributes['aria-busy'], 'true');
  assert.match(status.textContent, /正在重试加载订阅源卡片增强/);
  await pending;
  assert.deepEqual(ready, ['sourceCards']);
  assert.equal(retry.hidden, true);
  assert.equal(retry.disabled, false);
  assert.equal(retry.attributes['aria-busy'], undefined);
  assert.equal(status.textContent, '订阅源卡片增强已加载。');
  assert.equal(sourceList.focused, true);
  assert.equal(view.document.resources.filter(resource => (resource.href || resource.src) === '/source-cards.css').length, 2);
  assert.equal(view.document.resources.filter(resource => (resource.href || resource.src) === '/source-cards.js').length, 1);
});

test('failed source-card scripts retry without reloading their successful stylesheet', async () => {
  const view = fixture({ failResource: '/source-cards.js' });
  const retry = view.document.getElementById('retrySourceCards');
  const status = view.document.getElementById('sourceCardsLoadStatus');
  const ready = [];
  await view.api.loadPage('import', name => ready.push(name));
  assert.deepEqual(ready, ['importTemplates']);
  assert.equal(retry.hidden, false);
  assert.match(status.textContent, /订阅源卡片增强加载失败/);
  view.document.activeElement = retry;
  await retry.click();
  assert.deepEqual(ready, ['importTemplates', 'sourceCards']);
  assert.equal(retry.hidden, true);
  assert.equal(status.textContent, '订阅源卡片增强已加载。');
  assert.equal(view.document.resources.filter(resource => (resource.href || resource.src) === '/source-cards.css').length, 1);
  assert.equal(view.document.resources.filter(resource => (resource.href || resource.src) === '/source-cards.js').length, 2);
});

test('failed settings search assets expose an in-place retry and restore focus after mounting', async () => {
  const view = fixture({ failOnce: true });
  const status = view.document.getElementById('settingsBrowserLoadStatus');
  const retry = view.document.getElementById('retrySettingsBrowser');
  const searchBar = view.document.getElementById('settingsSearchBar');
  const search = view.document.getElementById('settingsSearch');
  const ready = [];
  assert.match(html, /id="retrySettingsBrowser"[^>]+aria-describedby="settingsBrowserLoadStatus"[^>]+hidden/);
  assert.match(html, /id="settingsBrowserLoadStatus"[^>]+role="status"[^>]+aria-live="polite"/);
  assert.match(readFileSync(new URL('../static/style.css', import.meta.url), 'utf8'), /\.settings-browser-load\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/s);
  assert.match(loader, /settingsBrowser:\s*\{[^}]*failureStatus:\s*'settingsBrowserLoadStatus'[^}]*retryButton:\s*'retrySettingsBrowser'[^}]*successFocus:\s*'settingsSearch'/);
  assert.match(app, /name === 'settingsBrowser'\)[\s\S]*?SubHubSettingsBrowser\?\.mount\(/);
  await view.api.loadPage('settings', name => {
    ready.push(name);
    searchBar.hidden = false;
  });
  assert.equal(retry.hidden, false);
  assert.match(status.textContent, /全部设置仍可使用，可在此重试/);
  assert.deepEqual(ready, []);
  view.document.activeElement = retry;
  const pending = retry.click();
  assert.equal(retry.disabled, true);
  assert.equal(retry.attributes['aria-busy'], 'true');
  assert.match(status.textContent, /正在重试加载设置搜索与分组/);
  view.document.activeElement = view.document.body;
  await pending;
  assert.deepEqual(ready, ['settingsBrowser']);
  assert.equal(retry.hidden, true);
  assert.equal(retry.disabled, false);
  assert.equal(retry.attributes['aria-busy'], undefined);
  assert.equal(searchBar.hidden, false);
  assert.equal(search.focused, true);
  assert.equal(view.document.activeElement, search);
  assert.equal(status.textContent, '设置搜索与分组已加载。');
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), [
    '/settings-browser.css', '/settings-browser.css', '/settings-browser.js',
  ]);
});

test('settings retry does not steal focus moved elsewhere before loading completes', async () => {
  const view = fixture({ failOnce: true });
  const retry = view.document.getElementById('retrySettingsBrowser');
  const search = view.document.getElementById('settingsSearch');
  await view.api.loadPage('settings', () => {});
  view.document.activeElement = retry;
  const pending = retry.click();
  const otherControl = new Element();
  view.document.activeElement = otherControl;
  await pending;
  assert.equal(search.focused, false);
  assert.equal(view.document.activeElement, otherControl);
});

test('source evidence preview assets remain deferred until an explicit administrator action', async () => {
  assert.doesNotMatch(app, /SubHubPanelSourceSla/);
  assert.match(loader, /sourceSlaPreview:\s*\{\s*script:\s*'panel-source-sla',\s*style:\s*'panel-source-sla'\s*\}/);
  assert.match(sourceSync, /loadAsset\('sourceSlaPreview'\)/);
  assert.match(sourceSync, /加载同步证据门槛预演台/);
  const view = fixture();
  assert.equal(await view.api.loadAsset('sourceSlaPreview'), true);
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), [
    '/panel-source-sla.css', '/panel-source-sla.js',
  ]);
});

test('personal workspace and download assets can be loaded on demand without eager HTML requests', async () => {
  const view = fixture();
  assert.doesNotMatch(html, /(?:user-workspace|personal-download)\.(?:js|css)/);
  assert.equal(await view.api.loadAsset('userWorkspace'), true);
  assert.equal(await view.api.loadAsset('personalDownload'), true);
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), [
    '/user-workspace.css', '/user-workspace.js', '/user-workspace.css', '/personal-download.js',
  ]);
});

test('subscription tools retry failed styles and reuse successful assets across visits', async () => {
  const view = fixture({ failOnce: true });
  assert.equal(await view.api.loadAsset('subscriptionTools'), false);
  assert.equal(await view.api.loadAsset('subscriptionTools'), true);
  assert.equal(await view.api.loadAsset('subscriptionTools'), true);
  assert.deepEqual(view.document.resources.map(resource => resource.src || resource.href), [
    '/subscription-tools.css', '/subscription-tools.css', '/subscription-tools.js',
  ]);
});

test('authorization and epoch guards prevent mounting after account changes', async () => {
  const view = fixture();
  let authorized = false, epoch = 1, mounted = 0;
  view.api.register('sourceSyncStatus', () => { mounted++; }, { authorized: () => authorized, epoch: () => epoch });
  assert.equal(await view.api.ensure('sourceSyncStatus'), false);
  assert.equal(view.document.resources.length, 0);
  authorized = true;
  const pending = view.api.ensure('sourceSyncStatus');
  epoch++;
  assert.equal(await pending, false);
  assert.equal(mounted, 0);
  assert.equal(view.document.getElementById('sourceSyncStatusLoad').disabled, false);
  assert.equal(await view.api.ensure('sourceSyncStatus'), true);
  assert.equal(mounted, 1);
  assert.equal(view.document.resources.length, 2);
});

test('a successful mount transfers trigger focus without stealing focus moved during loading', async () => {
  for (const moved of [false, true]) {
    const view = fixture();
    const parent = view.document.getElementById('healthTrendsMount');
    const button = view.document.getElementById('healthTrendsLoad');
    let focused = 0;
    parent.querySelectorAll = () => [{ focus() { focused++; } }];
    view.document.activeElement = button;
    view.api.register('healthTrends', () => {});
    const pending = view.api.ensure('healthTrends');
    if (moved) view.document.activeElement = {};
    assert.equal(await pending, true);
    assert.equal(focused, moved ? 0 : 1);
  }
});

test('empty deferred panels keep keyboard focus on their heading instead of hidden controls', async () => {
  for (const moved of [false, true]) {
    const view = fixture();
    const parent = view.document.getElementById('healthTrendsMount');
    const button = view.document.getElementById('healthTrendsLoad');
    const heading = new Element(), hiddenControl = new Element();
    heading.ownerDocument = hiddenControl.ownerDocument = view.document;
    hiddenControl.closest = () => ({});
    parent.querySelectorAll = () => [hiddenControl];
    parent.querySelector = () => heading;
    view.document.activeElement = button;
    view.api.register('healthTrends', () => {});
    const pending = view.api.ensure('healthTrends');
    if (moved) view.document.activeElement = view.document.body;
    assert.equal(await pending, true);
    assert.equal(hiddenControl.focused, false);
    assert.equal(heading.focused, !moved);
    assert.equal(heading.attributes.tabindex, moved ? undefined : '-1');
  }
});

test('deferred mounts without headings focus their container only while it is visible', async () => {
  for (const hidden of [false, true]) {
    const view = fixture();
    const parent = view.document.getElementById('healthTrendsMount');
    parent.ownerDocument = view.document;
    parent.getClientRects = () => hidden ? [] : [{}];
    view.document.activeElement = view.document.getElementById('healthTrendsLoad');
    view.api.register('healthTrends', () => {});
    assert.equal(await view.api.ensure('healthTrends'), true);
    assert.equal(parent.focused, !hidden);
    assert.equal(parent.attributes.tabindex, hidden ? undefined : '-1');
  }
});

test('no request before explicit action and shared loads deduplicate style and script', async () => {
  const view = fixture();
  let mounts = 0;
  const parent = view.document.getElementById('signedLinksMount');
  const button = view.document.getElementById('signedLinksLoad');
  assert.equal(view.document.resources.length, 0);
  assert.equal(view.api.register('signedLinks', target => { assert.equal(target, parent); mounts++; }), true);
  assert.equal(view.document.resources.length, 0);
  const first = view.api.ensure('signedLinks'), second = view.api.ensure('signedLinks');
  assert.equal(button.attributes['aria-disabled'], 'true');
  assert.equal(button.disabled, false);
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(mounts, 1);
  assert.equal(view.document.resources.length, 2);
  assert.deepEqual(view.document.resources.map(resource => resource.href || resource.src), ['/signed-links.css', '/signed-links.js']);
  assert.equal(button.isConnected, false);
  assert.equal(await view.api.ensure('signedLinks'), true);
});

test('reset preserves successful modules restored by the current page lifecycle', async () => {
  const view = fixture();
  const parent = view.document.getElementById('signedLinksMount');
  const button = view.document.getElementById('signedLinksLoad');
  const status = view.document.getElementById('signedLinksLoadStatus');
  status.textContent = '点击后加载签名链接工具；不会自动生成链接。';
  let mounts = 0;
  view.api.register('signedLinks', target => { assert.equal(target, parent); mounts++; });
  assert.equal(await view.api.ensure('signedLinks'), true);
  assert.equal(button.isConnected, false);
  view.api.reset();
  assert.equal(button.isConnected, false);
  assert.equal(status.textContent, '点击后加载签名链接工具；不会自动生成链接。');
  assert.equal(view.api.snapshot().loaded, 1);
  assert.equal(await view.api.ensure('signedLinks'), true);
  assert.equal(mounts, 1);
});

test('reset supports an explicit load trigger without a status element', async () => {
  const view = fixture();
  view.document.elements.delete('signedLinksLoadStatus');
  view.api.register('signedLinks', () => {});
  assert.equal(await view.api.ensure('signedLinks'), true);
  assert.doesNotThrow(() => view.api.reset());
  assert.equal(await view.api.ensure('signedLinks'), true);
});

test('reset preserves pending assets without letting the old load alter the new trigger state', async () => {
  const view = fixture({ manualResourceLoading: true });
  const button = view.document.getElementById('signedLinksLoad');
  const status = view.document.getElementById('signedLinksLoadStatus');
  let mounts = 0;
  view.api.register('signedLinks', () => {
    mounts++;
    assert.equal(button.attributes['aria-disabled'], 'true');
    assert.equal(button.attributes['aria-busy'], 'true');
    assert.equal(status.textContent, '正在按需加载；尚未发出 API 请求。');
  });
  const first = view.api.ensure('signedLinks');
  view.api.reset();
  const second = view.api.ensure('signedLinks');
  assert.equal(view.document.resources.length, 1, 'both sessions share the pending stylesheet');
  view.document.resources[0].onload();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.document.resources.length, 2, 'both sessions share one script execution');
  view.document.resources[1].onload();
  assert.equal(await first, false);
  assert.equal(await second, true);
  assert.equal(mounts, 1);
  assert.equal(view.api.snapshot().loaded, 1);
});

test('reset ignores stale page-ready callbacks and feedback while reusing pending assets', async () => {
  for (const failed of [false, true]) {
    const view = fixture({ manualResourceLoading: true });
    const status = view.document.getElementById('savedNodeViewStatus');
    const retry = view.document.getElementById('retrySavedNodeViews');
    const ready = [];
    const first = view.api.loadPage('nodes', name => ready.push('old:' + name));
    view.api.reset();
    const second = view.api.loadPage('nodes', name => ready.push('new:' + name));
    assert.equal(view.document.resources.length, 1);
    status.textContent = '新会话正在等待';
    const resource = view.document.resources[0];
    if (failed) resource.onerror();
    else resource.onload();
    await first;
    await second;
    assert.deepEqual(ready, failed ? [] : ['new:nodeSavedViews']);
    assert.equal(retry.hidden, !failed);
    assert.equal(status.textContent, failed ? '筛选视图加载失败；可在此重试，未发出 API 请求。' : '筛选视图已加载。');
  }
});

test('an old retry completion cannot unlock a retry started after reset', async () => {
  const view = fixture({ manualResourceLoading: true });
  const status = view.document.getElementById('savedNodeViewStatus');
  const retry = view.document.getElementById('retrySavedNodeViews');
  status.textContent = '保存视图按需加载。';
  const initial = view.api.loadPage('nodes', () => {});
  view.document.resources[0].onerror();
  await initial;
  const first = retry.click();
  assert.equal(retry.disabled, true);
  view.document.resources[1].onerror();
  view.api.reset();
  assert.equal(status.textContent, '保存视图按需加载。');
  assert.equal(retry.disabled, false);
  assert.equal(retry.attributes['aria-busy'], undefined);
  retry.hidden = false;
  const ready = [];
  const page = view.api.loadPage('nodes', name => ready.push(name));
  const second = retry.click();
  assert.equal(retry.disabled, true);
  await first;
  assert.equal(retry.disabled, true, 'the stale finally cannot release the new retry');
  assert.equal(retry.attributes['aria-busy'], 'true');
  view.document.resources[2].onload();
  await page;
  await second;
  assert.equal(retry.disabled, false);
  assert.equal(retry.attributes['aria-busy'], undefined);
  assert.equal(retry.hidden, true);
  assert.deepEqual(ready, ['nodeSavedViews', 'nodeSavedViews']);
});

test('layout editor stays out of eager resources and loads only after the admin action', async () => {
  const view = fixture(); let mounts = 0;
  assert.doesNotMatch(html, /<script defer src="\/panel-layout\.js"/);
  assert.doesNotMatch(html, /<link rel="stylesheet" href="\/panel-layout\.css"/);
  assert.match(app, /register\('panelLayout',[\s\S]*?PanelLayout\?\.bind\([\s\S]*?PanelLayout\?\.mount\(parent\)/);
  view.api.register('panelLayout', () => { mounts++; });
  assert.equal(view.document.resources.length, 0);
  view.document.getElementById('panelLayoutLoad').click();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mounts, 1);
  assert.deepEqual(view.document.resources.map(resource => resource.href || resource.src), ['/panel-layout.css', '/panel-layout.js']);
});

test('failed resource loads are silent, retryable only by user, and do not expose raw errors', async () => {
  const view = fixture({ failOnce: true });
  let mounts = 0;
  const button = view.document.getElementById('healthAlertRulesLoad');
  const status = view.document.getElementById('healthAlertRulesLoadStatus');
  view.api.register('healthAlertRules', () => { mounts++; });
  button.click();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mounts, 0);
  assert.equal(button.disabled, false);
  assert.match(button.textContent, /重试/);
  assert.match(status.textContent, /手动重试/);
  assert.doesNotMatch(status.textContent, /Error|stack|token/i);
  assert.equal(view.document.resources.length, 1);
  await view.api.ensure('healthAlertRules');
  assert.equal(mounts, 1);
  assert.equal(view.document.resources.length, 3);
});

test('anonymous snapshots track deduplicated loading and successful retries without exposing resources', async () => {
  const view = fixture({ failOnce: true });
  const snapshot = () => JSON.parse(JSON.stringify(view.api.snapshot()));
  assert.deepEqual(snapshot(), { registered: 0, loaded: 0, loading: 0, failed: 0 });
  view.api.register('signedLinks', () => {});
  view.api.register('healthTrends', () => {});
  assert.equal(view.api.register('signedLinks', () => {}), false);
  assert.deepEqual(snapshot(), { registered: 2, loaded: 0, loading: 0, failed: 0 });
  const first = view.api.ensure('signedLinks'), duplicate = view.api.ensure('signedLinks');
  assert.deepEqual(snapshot(), { registered: 2, loaded: 0, loading: 1, failed: 0 });
  assert.equal(await first, false);
  assert.equal(await duplicate, false);
  assert.deepEqual(snapshot(), { registered: 2, loaded: 0, loading: 0, failed: 1 });
  const failed = view.api.snapshot();
  assert.equal(Object.isFrozen(failed), true);
  const retry = view.api.ensure('signedLinks');
  assert.deepEqual(snapshot(), { registered: 2, loaded: 0, loading: 1, failed: 0 });
  assert.equal(await retry, true);
  assert.deepEqual(snapshot(), { registered: 2, loaded: 1, loading: 0, failed: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(failed)), { registered: 2, loaded: 0, loading: 0, failed: 1 });
  assert.equal(view.document.resources.length, 3);
});

test('unauthorized and invalidated loads never count as failures or successful mounts', async () => {
  const view = fixture();
  let allowed = false, epoch = 1;
  view.api.register('healthTrends', () => {}, { authorized: () => allowed, epoch: () => epoch });
  assert.equal(await view.api.ensure('healthTrends'), false);
  assert.equal(view.api.snapshot().loading, 0);
  assert.equal(view.document.resources.length, 0);
  allowed = true;
  const pending = view.api.ensure('healthTrends');
  assert.equal(view.api.snapshot().loading, 1);
  epoch++;
  assert.equal(await pending, false);
  assert.equal(view.api.snapshot().loaded, 0);
  assert.equal(view.api.snapshot().failed, 0);
  assert.equal(view.api.snapshot().loading, 0);
  assert.equal(await view.api.ensure('healthTrends'), true);
  assert.equal(view.api.snapshot().loaded, 1);
  assert.equal(view.document.resources.length, 2);
});
