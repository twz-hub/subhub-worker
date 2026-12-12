import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-offline.js', import.meta.url), 'utf8');
function fixture() {
  let admin = true, epoch = 1, now = Date.parse('2026-12-12T12:00:00Z');
  const events = new Map();
  const timers = new Map();
  let timerId = 0;
  class Element {
    children = []; hidden = false; dataset = {}; attributes = {}; textContent = '';
    appendChild(child) { this.children.push(child); return child; }
    replaceChildren() { this.children = []; }
    setAttribute(key, value) { this.attributes[key] = value; }
    remove() {}
  }
  const window = { addEventListener(name, callback) { events.set(name, callback); },
    setTimeout(callback, delay) { const key = ++timerId; timers.set(key, { callback, delay }); return key; },
    clearTimeout(key) { timers.delete(key); } };
  const navigator = { onLine: true };
  const FakeDate = class extends Date { static now() { return now; } };
  const forbidden = () => assert.fail('snapshots must not use requests, storage or polling');
  runInNewContext(source, { window, navigator, Date: FakeDate,
    document: { createElement: () => new Element() }, fetch: forbidden, setInterval: forbidden,
    localStorage: { getItem: forbidden, setItem: forbidden }, sessionStorage: { getItem: forbidden, setItem: forbidden } });
  const api = window.SubHubPanelOffline;
  api.bind({ authorized: () => admin, epoch: () => epoch });
  const root = api.mount(new Element());
  const text = () => root.children.map(node => node.textContent).join(' ');
  return { api, root, text, navigator, events, timers, setAuth(nextAdmin, nextEpoch) { admin = nextAdmin; epoch = nextEpoch; }, advance(ms) { now += ms; } };
}
const summary = { total: 10, alive: 5, dead: 2, unknown: 3 };

test('snapshot retains only copied aggregate counters with local capture time', () => {
  const view = fixture();
  const input = { ...summary, nodes: [{ server: 'secret.invalid', password: 'secret-password' }], tokens: ['secret-token'], source: 'https://secret.invalid' };
  assert.equal(view.api.update(input), true);
  input.alive = 0;
  view.events.get('offline')();
  assert.match(view.text(), /节点 10 · 存活 5/);
  assert.match(view.text(), /本机保存时间/);
  assert.doesNotMatch(view.text(), /secret|password|https:/);
  assert.equal(view.root.attributes['aria-live'], 'polite');
});

test('invalid counters do not replace valid evidence and old snapshots expire', () => {
  const view = fixture();
  assert.equal(view.api.update({ ...summary, alive: -1 }), false);
  assert.match(view.text(), /暂无可用快照/);
  view.api.update(summary);
  assert.equal(view.api.update({ ...summary, total: 1 }), false);
  assert.equal(view.api.update({ ...summary, total: Infinity }), false);
  assert.match(view.text(), /节点 10/);
  view.advance(6 * 60 * 1000); view.events.get('offline')();
  assert.match(view.text(), /超过 5 分钟/);
  view.advance(24 * 60 * 60 * 1000); view.events.get('offline')();
  assert.match(view.text(), /暂无可用快照/);
  assert.doesNotMatch(view.text(), /节点 10/);
});

test('offline and reconnect only render advisory text without replaying operations', () => {
  const view = fixture(); view.api.update(summary);
  view.navigator.onLine = false; view.events.get('offline')();
  assert.equal(view.root.dataset.state, 'offline');
  assert.match(view.text(), /设备离线/);
  view.navigator.onLine = true; view.events.get('online')();
  assert.equal(view.root.dataset.state, 'restored');
  assert.match(view.text(), /不会自动重放/);
  assert.match(view.text(), /不代表服务器可用/);
});

test('logout, account changes and page hide clear all snapshot evidence', () => {
  const view = fixture(); view.api.update(summary);
  view.setAuth(true, 2); view.events.get('offline')();
  assert.equal(view.root.hidden, true); assert.equal(view.text(), '');
  view.api.update({ total: 1, alive: 0, dead: 0, unknown: 1 });
  assert.doesNotMatch(view.text(), /节点 10/);
  view.setAuth(false, 3); view.api.clear();
  assert.equal(view.root.hidden, true); assert.equal(view.api.update(summary), false);
  view.setAuth(true, 4); view.api.update(summary); view.events.get('pagehide')();
  assert.equal(view.text(), '');
});

test('freshness deadlines update idle pages locally and clear cancels timers', () => {
  const view = fixture(); view.api.update(summary);
  assert.equal(view.timers.size, 1);
  const first = [...view.timers.values()][0];
  assert.equal(first.delay, 5 * 60 * 1000);
  view.advance(first.delay); first.callback();
  assert.match(view.text(), /超过 5 分钟/);
  assert.equal(view.timers.size, 1);
  view.api.clear();
  assert.equal(view.timers.size, 0);
});

test('server failures expose a manual retry without queuing a request', async () => {
  const view = fixture();
  let attempts = 0;
  view.api.bind({ authorized: () => true, epoch: () => 1, refresh: async () => { attempts += 1; view.api.update(summary); } });
  const root = view.api.mount(new view.root.constructor());
  view.api.update(summary);
  view.api.markUnavailable();
  const text = () => root.children.map(node => node.textContent).join(' ');
  assert.match(text(), /暂时无法连接服务/);
  const retry = root.children.find(node => node.className === 'btn btn-ghost btn-sm offline-retry');
  assert.ok(retry, 'retry control should be keyboard reachable');
  await retry.onclick();
  assert.equal(attempts, 1);
  assert.doesNotMatch(text(), /暂时无法连接服务/);
});
