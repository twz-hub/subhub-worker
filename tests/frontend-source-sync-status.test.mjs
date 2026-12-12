import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/source-sync-status.js', import.meta.url), 'utf8');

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
  removeChild(child) { this.children = this.children.filter(item => item !== child); child.parentNode = null; }
  insertBefore(child, before) { const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, child); child.parentNode = this; }
}

function fixture({ admin = true } = {}) {
  const nodes = [];
  const parent = new ElementStub('main');
  const requests = [];
  const window = {};
  let epoch = 3;
  let allowed = admin;
  runInNewContext(script, { window, document: { createElement: tag => { const node = new ElementStub(tag); nodes.push(node); return node; } }, Date });
  const panel = window.SubHubSourceSyncStatus;
  panel.bind({
    authorized: () => allowed,
    epoch: () => epoch,
    api(path) { const task = deferred(); requests.push({ path, ...task }); return task.promise; },
  });
  const root = panel.mount(parent);
  // debug
  // console.error('mounted', root?.children.length, root?.textContent, requests.length);
  return {
    panel, parent, root, nodes, requests,
    setAuth(value, nextEpoch = epoch + 1) { allowed = value; epoch = nextEpoch; },
  };
}

const now = Date.parse('2026-12-12T12:00:00Z');
const source = (overrides = {}) => ({
  id: 'opaque-source-id', lastSyncAt: '2026-12-10T11:59:00.000Z', lastContentChangedAt: '2026-12-10T11:58:00.000Z',
  lastAttemptAt: '2026-12-10T11:59:00.000Z', lastHashHit: 9, lastHashHitAt: '2026-12-10T11:59:00.000Z',
  attempts: 10, successes: 10, hashHitRate: 0.9, observedSince: '2026-12-01T00:00:00.000Z',
  lastError: null, nextSyncAt: '2026-12-12T11:00:00.000Z', scheduleReason: 'scheduled', observationAvailable: true, ...overrides,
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
