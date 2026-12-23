import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

const script = readFileSync(new URL('../static/panel-pwa.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../static/panel-offline-worker.js', import.meta.url), 'utf8');
class Element {
  children = []; content = ''; listeners = {}; attributes = {}; dataset = {}; parentNode = null;
  constructor(document) { this.ownerDocument = document; }
  set textContent(value) { this.replaceChildren(); this.content = String(value); }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  replaceChildren(...children) {
    if (this.contains(this.ownerDocument?.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    this.children.forEach(child => { child.parentNode = null; }); this.children = []; this.content = '';
    children.forEach(child => this.appendChild(child));
  }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  focus() { if (!this.disabled && this.ownerDocument) this.ownerDocument.activeElement = this; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(name, callback) { this.listeners[name] = callback; }
}
function ui(overrides = {}) {
  let epoch = 1, allowed = true;
  const calls = [], window = {}, registration = { active: { scriptURL: 'https://panel.test/panel-offline-worker.js' }, async unregister() { calls.push('unregister'); return true; } };
  const document = {};
  document.body = new Element(document); document.activeElement = document.body;
  document.createElement = () => new Element(document);
  const context = { window, URL, location: { origin: 'https://panel.test' }, isSecureContext: true, document,
    caches: { async delete(name) { calls.push(['delete', name]); return true; } },
    navigator: { serviceWorker: { async getRegistration() { return undefined; }, async register(path, options) { calls.push(['register', path, options]); return registration; }, ...overrides } } };
  runInNewContext(script, context);
  const api = window.SubHubPanelPwa;
  api.bind({ authorized: () => allowed, epoch: () => epoch });
  const root = api.mount(document.body);
  return { api, calls, root, registration, context, logout() { allowed = false; epoch++; api.clear(); } };
}
function service() {
  const listeners = {}, writes = [], reads = [], fetched = [];
  let fallback = { offline: true }, fail = false, tampered = false;
  const context = { URL, Request, Response, crypto: webcrypto,
    self: { location: { origin: 'https://panel.test' }, addEventListener(name, callback) { listeners[name] = callback; } },
    caches: { async open(name) { reads.push(name); return { async put(path) { writes.push(path); }, async match(path) { return path === '/offline.html' ? fallback : undefined; } }; } },
    async fetch(request) {
      fetched.push(request); if (fail) throw new Error('offline');
      const url = typeof request === 'string' ? request : request.url;
      const path = new URL(url).pathname;
      if (['/offline.html', '/offline.css', '/panel-offline-icon.svg'].includes(path)) {
        const response = new Response(tampered ? 'unexpected login page' : readFileSync(new URL('../static' + path, import.meta.url)));
        Object.defineProperty(response, 'url', { value: url });
        return response;
      }
      return { ok: true, type: 'basic', url };
    } };
  runInNewContext(worker, context);
  return { listeners, writes, reads, fetched, fail() { fail = true; }, noFallback() { fallback = undefined; }, tamper() { tampered = true; } };
}

test('offline registration is explicit, secure-context guarded and never stores business data', async () => {
  const view = ui();
  assert.deepEqual(view.calls, []);
  assert.match(view.root.textContent, /不缓存/);
  assert.equal(await view.api.enable(), true);
  assert.equal(view.calls[0][0], 'register');
  assert.equal(view.calls[0][1], '/panel-offline-worker.js');
  assert.equal(view.calls[0][2].scope, '/');
  view.context.isSecureContext = false;
  assert.equal(await view.api.disable(), false);
});

test('foreign worker is not overwritten or removed; errors are actionable', async () => {
  const view = ui({ async getRegistration() { return { active: { scriptURL: 'https://panel.test/other.js' } }; } });
  assert.equal(await view.api.enable(), false);
  assert.equal(await view.api.disable(), false);
  assert.deepEqual(view.calls, []);
  assert.match(view.root.textContent, /未覆盖/);
  view.context.navigator.serviceWorker.getRegistration = async () => ({ active: { scriptURL: 'https://panel.test/panel-offline-worker.js' }, waiting: { scriptURL: 'https://panel.test/other.js' } });
  assert.equal(await view.api.enable(), false);
  assert.deepEqual(view.calls, []);
  const broken = ui({ async getRegistration() { throw new Error('permission denied'); } });
  assert.equal(await broken.api.enable(), false);
  assert.match(broken.root.textContent, /权限后重试/);
});

test('disable clears only this feature registration and named cache', async () => {
  const view = ui();
  view.context.navigator.serviceWorker.getRegistration = async () => view.registration;
  assert.equal(await view.api.disable(), true);
  assert.deepEqual(view.calls, ['unregister', ['delete', 'subhub-public-offline-v1']]);
});

test('logout invalidates pending enable and stale controls', async () => {
  let finish;
  const view = ui({ getRegistration: () => new Promise(resolve => { finish = resolve; }) });
  const button = view.root.children[3].children[0];
  const pending = view.api.enable();
  view.logout(); finish(undefined);
  assert.equal(await pending, false);
  button.listeners.click();
  assert.deepEqual(view.calls, []);
  assert.equal(view.root.hidden, true);
});

test('offline-help controls expose polite status and busy lifecycle to assistive technology', async () => {
  let finish;
  const view = ui({ getRegistration: () => new Promise(resolve => { finish = resolve; }) });
  const status = () => view.root.children.find(child => child.attributes.role === 'status');
  assert.equal(status().attributes['aria-live'], 'polite');
  assert.equal(status().attributes['aria-atomic'], 'true');
  const pending = view.api.enable();
  assert.equal(view.root.attributes['aria-busy'], 'true');
  finish(undefined); await pending;
  assert.equal(view.root.attributes['aria-busy'], 'false');
});

test('keyboard offline-help actions restore their replacement control after success or failure', async () => {
  for (const action of ['enable', 'disable']) for (const failed of [false, true]) {
    let finish, reject;
    const view = ui({ getRegistration: () => new Promise((resolve, fail) => { finish = resolve; reject = fail; }) });
    const index = action === 'enable' ? 0 : 1;
    const button = view.root.children[3].children[index];
    button.focus(); button.listeners.click();
    assert.equal(view.context.document.activeElement, view.context.document.body);
    if (failed) reject(new Error('permission denied')); else finish(action === 'disable' ? view.registration : undefined);
    await new Promise(resolve => setImmediate(resolve));
    const replacement = view.root.children[3].children[index];
    assert.notEqual(replacement, button);
    assert.equal(view.context.document.activeElement, replacement);
    assert.equal(replacement.disabled, false);
  }
});

test('pending offline-help actions do not steal focus moved outside the tool', async () => {
  let finish;
  const view = ui({ getRegistration: () => new Promise(resolve => { finish = resolve; }) });
  const button = view.root.children[3].children[0];
  button.focus(); button.listeners.click();
  const outside = view.context.document.createElement('button');
  view.context.document.body.appendChild(outside); outside.focus();
  finish(undefined); await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.context.document.activeElement, outside);
});

test('clearing an offline-help operation prevents stale focus restoration', async () => {
  let finish;
  const view = ui({ getRegistration: () => new Promise(resolve => { finish = resolve; }) });
  view.root.children[3].children[0].focus();
  const pending = view.api.enable();
  view.logout(); finish(undefined);
  assert.equal(await pending, false);
  assert.equal(view.context.document.activeElement, view.context.document.body);
  assert.equal(view.root.hidden, true);
});

test('stale registration completion cannot unregister a newer session service or delete its cache', async () => {
  let finish;
  const view = ui({ register: () => new Promise(resolve => { finish = resolve; }) });
  const pending = view.api.enable();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  view.logout();
  finish(view.registration);
  assert.equal(await pending, false);
  assert.deepEqual(view.calls, []);
  assert.equal(view.root.hidden, true);
});

test('worker installs only three public assets without cookies or redirect acceptance', async () => {
  const view = service(); let install;
  view.listeners.install({ waitUntil(promise) { install = promise; } });
  await install;
  assert.deepEqual(view.writes.sort(), ['/offline.css', '/offline.html', '/panel-offline-icon.svg'].sort());
  assert.equal(view.fetched.length, 3);
  for (const request of view.fetched) { assert.equal(request.credentials, 'omit'); assert.equal(request.redirect, 'error'); }
  assert.doesNotMatch(worker, /skipWaiting|clients\.claim|localStorage/);
});

test('worker ignores APIs, subscriptions, queries, cross-origin and non-GET requests', () => {
  const view = service();
  for (const [path, mode, method] of [['/api/nodes', 'navigate', 'GET'], ['/sub/token', 'navigate', 'GET'], ['/?token=secret', 'navigate', 'GET'], ['/app.js', 'cors', 'GET'], ['https://else.test/', 'navigate', 'GET'], ['/', 'navigate', 'POST']]) {
    view.listeners.fetch({ request: { url: new URL(path, 'https://panel.test').href, mode, method }, respondWith() { assert.fail(path); } });
  }
  assert.deepEqual(view.reads, []);
});

test('a server fallback or modified response cannot enter the public cache', async () => {
  const view = service(); view.tamper(); let install;
  view.listeners.install({ waitUntil(promise) { install = promise; } });
  await assert.rejects(install, /differs from public content/);
  assert.deepEqual(view.writes, []);
});

test('navigation fails over to public help without caching authenticated response', async () => {
  const view = service(); let response;
  const request = { url: 'https://panel.test/', method: 'GET', mode: 'navigate' };
  view.listeners.fetch({ request, respondWith(promise) { response = promise; } });
  assert.equal((await response).url, request.url);
  assert.deepEqual(view.writes, []);
  view.fail();
  view.listeners.fetch({ request, respondWith(promise) { response = promise; } });
  assert.equal((await response).offline, true);
  view.noFallback();
  view.listeners.fetch({ request, respondWith(promise) { response = promise; } });
  assert.equal((await response).status, 503);
});
