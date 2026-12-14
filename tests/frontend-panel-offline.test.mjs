import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-offline.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/panel-offline.css', import.meta.url), 'utf8');
function fixture(refresh, sources) {
  let admin = true, epoch = 1, now = Date.parse('2026-12-12T12:00:00Z');
  let language = 'zh';
  const events = new Map();
  const timers = new Map();
  let timerId = 0;
  class Element {
    children = []; hidden = false; dataset = {}; attributes = {}; textContent = ''; className = '';
    appendChild(child) { this.children.push(child); return child; }
    contains(child) { return descendants(this).includes(child); }
    replaceChildren() { this.children = []; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(name, callback) { this.events ||= {}; this.events[name] = callback; }
    querySelector(selector) { return descendants(this).find(child => child.className.includes(selector.slice(1))) || null; }
    querySelectorAll(selector) { return descendants(this).filter(child => child.tagName === selector); }
    focus() { document.activeElement = this; }
    remove() {}
  }
  const window = { addEventListener(name, callback) { events.set(name, callback); },
    setTimeout(callback, delay) { const key = ++timerId; timers.set(key, { callback, delay }); return key; },
    clearTimeout(key) { timers.delete(key); } };
  const navigator = { onLine: true };
  const FakeDate = class extends Date { static now() { return now; } };
  const forbidden = () => assert.fail('snapshots must not use requests, storage or polling');
  const document = { activeElement: null, visibilityState: 'visible', createElement: tagName => Object.assign(new Element(), { tagName }),
    addEventListener(name, callback) { events.set('document:' + name, callback); } };
  runInNewContext(source, { window, navigator, Date: FakeDate,
    document, fetch: forbidden, setInterval: forbidden,
    localStorage: { getItem: forbidden, setItem: forbidden }, sessionStorage: { getItem: forbidden, setItem: forbidden } });
  const api = window.SubHubPanelOffline;
  api.bind({ authorized: () => admin, epoch: () => epoch, getLanguage: () => language, refresh, sources });
  const root = api.mount(new Element());
  const text = () => descendants(root).map(node => node.textContent).join(' ');
  return { api, root, text, navigator, events, timers, document, setAuth(nextAdmin, nextEpoch) { admin = nextAdmin; epoch = nextEpoch; }, setLanguage(value) { language = value; }, advance(ms) { now += ms; } };
}
const summary = { total: 10, alive: 5, dead: 2, unknown: 3 };
const descendants = node => [node, ...(node.children || []).flatMap(descendants)];

test('snapshot retains only copied aggregate counters with local capture time', () => {
  const view = fixture();
  const input = { ...summary, nodes: [{ server: 'secret.invalid', password: 'secret-password' }], tokens: ['secret-token'], source: 'https://secret.invalid' };
  assert.equal(view.api.update(input), true);
  input.alive = 0;
  view.events.get('offline')();
  assert.match(view.text(), /节点 10 · 存活 5/);
  assert.match(view.text(), /本机保存时间/);
  assert.doesNotMatch(view.text(), /secret|password|https:/);
  const status = view.root.children.find(node => node.className.includes('offline-snapshot-status'));
  assert.equal(view.root.attributes['aria-live'], undefined);
  assert.equal(status.attributes.role, 'status');
  assert.equal(status.attributes['aria-live'], 'polite');
  assert.equal(status.attributes['aria-atomic'], 'true');
  assert.equal(view.root.attributes['aria-label'], '当前会话脱敏参考快照');
  view.setLanguage('en'); view.api.sync();
  assert.equal(view.root.attributes['aria-label'], 'Redacted reference snapshot for this session');
});

test('invalid counters do not replace valid evidence and old snapshots expire', () => {
  const view = fixture();
  assert.equal(view.api.update({ ...summary, alive: -1 }), false);
  assert.match(view.text(), /暂无可用快照/);
  view.api.update(summary);
  assert.equal(view.api.update({ ...summary, unknown: 2 }), false);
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
  assert.equal(view.root.children.find(node => node.className.includes('offline-snapshot-time')).attributes['data-freshness'], 'stale');
  assert.equal(view.timers.size, 1);
  const second = [...view.timers.values()][0];
  assert.equal(second.delay, 55 * 60 * 1000);
  view.advance(second.delay); second.callback();
  assert.match(view.text(), /超过 1 小时/);
  assert.equal(view.root.children.find(node => node.className.includes('offline-snapshot-time')).attributes['data-freshness'], 'very-stale');
  assert.equal([...view.timers.values()][0].delay, (24 * 60 - 60) * 60 * 1000 + 1);
  view.api.clear();
  assert.equal(view.timers.size, 0);
});

test('snapshot focus follows the forget control on timer and data updates until expiry', () => {
  const view = fixture(); view.api.update(summary);
  const forget = () => view.root.querySelector('.offline-forget');
  const original = forget(); original.focus();
  const timer = [...view.timers.values()][0];
  view.advance(timer.delay); timer.callback();
  original.onclick();
  assert.ok(forget());
  assert.equal(view.document.activeElement, forget());
  view.api.update({ ...summary, alive: 6, dead: 1 });
  assert.equal(view.document.activeElement, forget());
  view.advance(24 * 60 * 60 * 1000 + 1); view.api.sync();
  assert.equal(forget(), null);
  assert.equal(view.document.activeElement, view.root);
});

test('programmatically focused snapshot container keeps a visible keyboard focus indicator', () => {
  assert.match(stylesheet, /\.offline-snapshot:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--accent\)/);
  assert.match(stylesheet, /\.offline-snapshot:focus-visible\s*\{[^}]*outline-offset:\s*3px/);
});

test('retry focus follows translations, falls back offline and never takes focus from other controls', () => {
  const view = fixture(() => assert.fail('no automatic retry'));
  view.api.update(summary); view.api.markUnavailable();
  const retry = () => view.root.querySelector('.offline-retry');
  retry().focus();
  view.setLanguage('en'); view.api.sync();
  assert.equal(view.document.activeElement, retry());
  assert.equal(retry().textContent, 'Retry overview');
  view.navigator.onLine = false; view.events.get('offline')();
  assert.equal(retry(), null);
  assert.equal(view.document.activeElement, view.root);
  const outside = new view.root.constructor(); outside.focus();
  view.navigator.onLine = true; view.events.get('online')();
  assert.ok(retry());
  assert.equal(view.document.activeElement, outside);
});

test('user can explicitly forget the in-memory snapshot and retain the manual retry path', () => {
  const view = fixture();
  view.api.bind({ authorized: () => true, epoch: () => 1, refresh: async () => false });
  const root = view.api.mount(new view.root.constructor());
  view.api.update(summary); view.api.markUnavailable();
  const forget = root.children.find(node => node.className.includes('offline-forget'));
  assert.ok(forget);
  assert.match(forget.attributes['aria-label'], /内存/);
  forget.onclick();
  const rendered = root.children.map(node => node.textContent).join(' ');
  assert.doesNotMatch(rendered, /节点 10/);
  assert.match(rendered, /本机参考快照已清除/);
  assert.equal(view.document.activeElement, root);
  assert.ok(root.children.some(node => node.className.includes('offline-retry')));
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

test('first overview failure in a new session restores manual retry without retaining prior evidence', async () => {
  for (const clearFirst of [true, false]) {
    let attempts = 0;
    const view = fixture(async () => { attempts++; return false; });
    view.api.update(summary);
    view.api.markUnavailable();
    const oldRetry = view.root.querySelector('.offline-retry');
    if (clearFirst) view.api.clear();
    view.setAuth(true, 2);
    view.api.markUnavailable();
    assert.equal(view.root.hidden, false);
    assert.equal(view.root.dataset.state, 'unavailable');
    assert.match(view.text(), /暂无可用快照/);
    assert.doesNotMatch(view.text(), /节点 10/);
    assert.equal(view.timers.size, 0);
    await oldRetry.onclick();
    assert.equal(attempts, 0);
    await view.root.querySelector('.offline-retry').onclick();
    assert.equal(attempts, 1);
    view.setAuth(false, 3);
    view.api.markUnavailable();
    assert.equal(view.root.hidden, true);
    assert.equal(view.text(), '');
  }
});

test('retry reports pending and failed states, can be retried, and returns focus', async () => {
  const view = fixture();
  let attempts = 0;
  let finishFirst;
  view.api.bind({ authorized: () => true, epoch: () => 1, refresh: () => {
    view.api.update(summary);
    if (++attempts === 1) { view.api.markUnavailable(); return new Promise(resolve => { finishFirst = resolve; }); }
    return Promise.resolve(true);
  } });
  const root = view.api.mount(new view.root.constructor());
  view.api.markUnavailable();
  const retry = () => root.children.find(node => node.className.includes('offline-retry'));
  retry().focus();
  const failed = retry().onclick();
  assert.equal(root.attributes['aria-busy'], 'true');
  assert.equal(retry().attributes['aria-disabled'], 'true');
  assert.ok(!retry().disabled);
  await retry().onclick();
  assert.equal(attempts, 1);
  assert.equal(root.querySelector('.offline-retry'), view.document.activeElement);
  assert.match(root.children.map(node => node.textContent).join(' '), /正在手动读取最新总览/);
  finishFirst(false);
  await failed;
  assert.equal(root.attributes['aria-busy'], 'false');
  assert.match(root.children.map(node => node.textContent).join(' '), /重试未能读取最新总览/);
  assert.equal(root.querySelector('.offline-retry'), retry());
  assert.equal(view.document.activeElement, retry());
  const succeeded = retry().onclick();
  await succeeded;
  assert.equal(attempts, 2);
  assert.equal(root.querySelector('.offline-retry'), null);
  assert.equal(view.document.activeElement, root);
  assert.equal(root.dataset.state, 'online');
});

test('cleared same-epoch controls cannot start work and pending retries cannot repaint after clear', async () => {
  const view = fixture();
  let attempts = 0, finish;
  const bind = () => view.api.bind({ authorized: () => true, epoch: () => 1, refresh: () => { attempts++; return new Promise(resolve => { finish = resolve; }); } });
  bind();
  const root = view.api.mount(new view.root.constructor());
  view.api.markUnavailable();
  const staleButton = root.querySelector('.offline-retry');
  view.api.clear();
  bind(); view.api.mount(new view.root.constructor());
  await staleButton.onclick();
  assert.equal(attempts, 0);
  view.api.markUnavailable();
  const pendingRoot = view.api.mount(new view.root.constructor());
  view.api.markUnavailable();
  const pending = pendingRoot.querySelector('.offline-retry').onclick();
  view.api.clear();
  finish(true);
  await pending;
  assert.equal(pendingRoot.hidden, true);
  assert.equal(pendingRoot.children.length, 0);
});

test('retry does not steal focus if the user moves elsewhere while it is pending', async () => {
  const view = fixture();
  let finish;
  view.api.bind({ authorized: () => true, epoch: () => 1, refresh: () => new Promise(resolve => { finish = resolve; }) });
  const root = view.api.mount(new view.root.constructor()); view.api.markUnavailable();
  const button = root.querySelector('.offline-retry'); button.focus();
  const pending = button.onclick();
  const otherControl = {};
  view.document.activeElement = otherControl;
  finish(false); await pending;
  assert.equal(view.document.activeElement, otherControl);
});

test('overview and source reads are deduplicated, wait for explicit retry and keep per-task focus', async () => {
  let attempts = 0, finish;
  const view = fixture(() => assert.fail('wrong task'), () => { attempts++; return new Promise(resolve => { finish = resolve; }); });
  const find = (action, task) => descendants(view.root).find(node => node.dataset.queueAction === action && node.dataset.queueId === task);
  view.navigator.onLine = false; view.events.get('offline')();
  const add = find('add', 'refresh');
  add.onclick(); add.onclick();
  find('add', 'sources').onclick();
  assert.equal(find('add', 'refresh').disabled, true);
  assert.equal(find('retry', 'sources').disabled, true);
  assert.match(view.text(), /待手动读取 2 项/);
  await find('retry', 'sources').onclick();
  view.navigator.onLine = true; view.events.get('online')();
  assert.equal(attempts, 0);
  const retry = find('retry', 'sources'); retry.focus();
  const pending = retry.onclick();
  await retry.onclick();
  assert.equal(attempts, 1);
  assert.match(view.text(), /正在读取订阅来源列表/);
  finish(true); await pending;
  assert.equal(view.document.activeElement, find('add', 'sources'));
  assert.match(view.text(), /待手动读取 1 项/);
  const remove = find('remove', 'refresh'); remove.focus(); remove.onclick();
  assert.equal(view.document.activeElement, find('add', 'refresh'));
  assert.match(view.text(), /待手动读取 0 项/);
});

test('queued refresh runs only on explicit retry and retains a safe failure reason until success', async () => {
  let attempts = 0;
  const view = fixture(async () => {
    attempts++;
    if (attempts === 1) return false;
    view.api.update(summary);
    return true;
  });
  const all = node => [node, ...node.children.flatMap(all)];
  const find = className => all(view.root).find(node => node.className.includes(className));
  find('offline-queue-add').onclick();
  assert.equal(attempts, 0);
  await find('offline-queue-retry').onclick();
  assert.equal(attempts, 1);
  assert.match(view.text(), /上次手动尝试未成功/);
  assert.doesNotMatch(view.text(), /secret|https:|password/i);
  await find('offline-queue-retry').onclick();
  assert.equal(attempts, 2);
  assert.equal(all(view.root).some(node => node.className.includes('offline-queue-item')), false);
});

test('a successful overview refresh clears its queued reminder and restores the matching add control', () => {
  const view = fixture(() => assert.fail('queue reminder must not trigger a read'));
  const find = (action, task) => descendants(view.root).find(node => node.dataset.queueAction === action && node.dataset.queueId === task);
  find('add', 'refresh').onclick();
  const retry = find('retry', 'refresh');
  retry.focus();
  assert.match(view.text(), /待手动读取 1 项/);
  view.api.update(summary);
  assert.match(view.text(), /待手动读取 0 项/);
  assert.equal(find('retry', 'refresh'), undefined);
  assert.equal(view.document.activeElement, find('add', 'refresh'));
});

test('failed queue reads and passive redraws keep keyboard retry away from removal', async () => {
  let attempts = 0;
  const view = fixture(async () => {
    if (++attempts === 1) throw new Error('secret error');
    return true;
  });
  const retry = () => view.root.querySelector('.offline-queue-retry');
  const add = view.root.querySelector('.offline-queue-add');
  add.focus(); add.onclick();
  assert.equal(view.document.activeElement, retry());
  await retry().onclick();
  assert.equal(view.document.activeElement, retry());
  assert.match(view.text(), /上次手动尝试未成功/);
  assert.doesNotMatch(view.text(), /secret/);
  view.setLanguage('en'); view.api.sync();
  assert.equal(view.document.activeElement, retry());
  assert.equal(retry().textContent, 'Retry');
  assert.match(view.text(), /page is hidden/);
  view.api.update(summary);
  assert.equal(retry(), null);
  assert.equal(view.document.activeElement, view.root.querySelector('.offline-queue-add'));
  assert.equal(attempts, 1);
});

test('offline queue controls never move focus to removal implicitly', () => {
  const view = fixture(() => assert.fail('no automatic read'));
  view.navigator.onLine = false; view.events.get('offline')();
  const add = view.root.querySelector('.offline-queue-add');
  add.focus(); add.onclick();
  assert.equal(view.document.activeElement, view.root);
  assert.match(view.text(), /页面隐藏/);
  view.navigator.onLine = true; view.events.get('online')();
  view.root.querySelector('.offline-queue-retry').focus();
  view.navigator.onLine = false; view.events.get('offline')();
  assert.equal(view.document.activeElement, view.root);
  view.root.querySelector('.offline-queue-remove').focus();
  view.api.sync();
  assert.equal(view.document.activeElement, view.root.querySelector('.offline-queue-remove'));
});

test('queue controls reference their manual-only safety instructions for assistive technology', () => {
  const view = fixture(() => assert.fail('no automatic reads'), () => assert.fail('no automatic reads'));
  const note = descendants(view.root).find(node => node.id === 'offline-queue-note');
  assert.ok(note);
  assert.match(note.textContent, /不会自动读取/);
  const add = view.root.querySelector('.offline-queue-add');
  assert.equal(add.attributes['aria-describedby'], note.id);
  add.onclick();
  const retry = view.root.querySelector('.offline-queue-retry');
  assert.equal(retry.attributes['aria-describedby'], note.id);
  view.setLanguage('en'); view.api.sync();
  assert.match(descendants(view.root).find(node => node.id === 'offline-queue-note').textContent, /manual reads only/);
});

test('pending source reads lock competing controls and restore them after failure', async () => {
  let finish, overviewReads = 0;
  const view = fixture(() => { overviewReads++; }, () => new Promise(resolve => { finish = resolve; }));
  view.api.update(summary); view.api.markUnavailable();
  const find = (action, task) => descendants(view.root).find(node => node.dataset.queueAction === action && node.dataset.queueId === task);
  find('add', 'sources').onclick();
  const retry = find('retry', 'sources'); retry.focus();
  const pending = retry.onclick();
  assert.equal(retry.attributes['aria-disabled'], 'true');
  assert.equal(retry.disabled, false);
  for (const control of [find('add', 'refresh'), find('remove', 'sources'), view.root.querySelector('.offline-retry'), view.root.querySelector('.offline-forget')]) {
    assert.equal(control.disabled, true);
    await control.onclick();
  }
  assert.equal(overviewReads, 0);
  finish(false); await pending;
  assert.equal(find('add', 'refresh').disabled, false);
  assert.equal(find('remove', 'sources').disabled, false);
  assert.equal(view.document.activeElement, find('retry', 'sources'));
  assert.match(view.text(), /待手动读取 1 项/);
  assert.match(view.text(), /节点 10/);
});

test('a successful overview update clears only its reminder during a pending source read', async () => {
  let finish;
  const view = fixture(() => {}, () => new Promise(resolve => { finish = resolve; }));
  const find = (action, task) => descendants(view.root).find(node => node.dataset.queueAction === action && node.dataset.queueId === task);
  find('add', 'refresh').onclick();
  find('add', 'sources').onclick();
  const pending = find('retry', 'sources').onclick();
  assert.equal(view.api.update(summary), true);
  finish(false);
  await pending;
  assert.match(view.text(), /待手动读取 1 项/);
  assert.equal(find('retry', 'refresh'), undefined);
  assert.ok(find('retry', 'sources'));
  assert.ok(find('add', 'refresh'));
});

test('refresh reminders clear on account change, page hide and document hiding without automatic requests', () => {
  let attempts = 0;
  const view = fixture(async () => { attempts++; return true; });
  const all = node => [node, ...node.children.flatMap(all)];
  view.root.querySelector('.offline-queue-add').onclick();
  view.setAuth(true, 2); view.api.markUnavailable();
  assert.equal(all(view.root).some(node => node.className.includes('offline-queue-item')), false);
  view.root.querySelector('.offline-queue-add').onclick();
  view.events.get('pagehide')();
  assert.equal(view.text(), '');
  view.api.markUnavailable();
  view.root.querySelector('.offline-queue-add').onclick();
  view.api.update(summary);
  view.document.visibilityState = 'hidden';
  view.events.get('document:visibilitychange')();
  assert.equal(view.root.hidden, true);
  assert.equal(view.text(), '');
  view.document.visibilityState = 'visible';
  view.events.get('document:visibilitychange')();
  assert.equal(view.text(), '');
  assert.equal(attempts, 0);
});

test('manual source read outcomes stay explicit after queue removal and translate without exposing errors', async () => {
  let attempts = 0;
  const view = fixture(() => assert.fail('no overview read'), async () => {
    if (++attempts === 1) throw new Error('secret-source-token');
    return true;
  });
  const find = (action, task) => descendants(view.root).find(node => node.dataset.queueAction === action && node.dataset.queueId === task);
  find('add', 'sources').onclick();
  await find('retry', 'sources').onclick();
  assert.match(view.root.querySelector('.offline-snapshot-status').textContent, /订阅来源列表手动读取未成功/);
  assert.doesNotMatch(view.text(), /secret-source-token/);
  await find('retry', 'sources').onclick();
  assert.equal(find('retry', 'sources'), undefined);
  assert.match(view.root.querySelector('.offline-snapshot-status').textContent, /订阅来源列表手动读取已完成/);
  view.setLanguage('en'); view.api.sync();
  assert.match(view.text(), /Subscription sources manual read completed/);
  view.navigator.onLine = false; view.events.get('offline')();
  assert.match(view.text(), /Device is offline/);
  assert.equal(attempts, 2);
  view.api.markUnavailable();
  assert.doesNotMatch(view.text(), /manual read completed/);
  view.navigator.onLine = true; view.events.get('online')();
  find('add', 'sources').onclick();
  await find('retry', 'sources').onclick();
  assert.match(view.text(), /manual read completed/);
  view.api.update(summary);
  assert.doesNotMatch(view.text(), /manual read completed/);
});

test('new manual attempts and session clearing discard the previous read outcome', async () => {
  let finish;
  const view = fixture(async () => true, () => new Promise(resolve => { finish = resolve; }));
  const find = (action, task) => descendants(view.root).find(node => node.dataset.queueAction === action && node.dataset.queueId === task);
  find('add', 'refresh').onclick();
  await find('retry', 'refresh').onclick();
  assert.match(view.text(), /总览手动读取已完成/);
  find('add', 'sources').onclick();
  const pending = find('retry', 'sources').onclick();
  assert.doesNotMatch(view.text(), /总览手动读取已完成/);
  assert.match(view.text(), /正在读取订阅来源列表/);
  view.api.clear();
  finish(true); await pending;
  view.api.markUnavailable();
  assert.doesNotMatch(view.text(), /手动读取已完成/);
});
