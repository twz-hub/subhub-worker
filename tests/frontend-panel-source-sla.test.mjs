import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-source-sla.js', import.meta.url), 'utf8');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.events = {};
    this.hidden = false;
    this.disabled = false;
    this.parentNode = null;
    this.value = '';
    this.textContent = '';
  }
  append(...items) { items.forEach(item => this.appendChild(item)); }
  appendChild(item) {
    if (item.parentNode) item.parentNode.children.splice(item.parentNode.children.indexOf(item), 1);
    item.parentNode = this;
    this.children.push(item);
    return item;
  }
  replaceChildren(...items) { this.children.forEach(item => { item.parentNode = null; }); this.children = []; this.textContent = ''; this.append(...items); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(name, callback) { this.events[name] = callback; }
  focus() { this.focused = true; }
  remove() { this.removed = true; }
  insertBefore(item, before) {
    item.parentNode = this;
    const index = this.children.indexOf(before);
    this.children.splice(index < 0 ? this.children.length : index, 0, item);
  }
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

function fixture({ admin = true } = {}) {
  const parent = new Element('main');
  const calls = [];
  let allowed = admin;
  let owner = 4;
  const document = { createElement: tag => new Element(tag) };
  const context = { globalThis: null, document, Date };
  context.globalThis = context;
  runInNewContext(script, context);
  const panel = context.SubHubPanelSourceSla;
  panel.bind({
    authorized: () => allowed,
    epoch: () => owner,
    api(path, options) {
      const task = deferred();
      calls.push({ path, options, ...task });
      return task.promise;
    },
  });
  let root = panel.mount(parent);
  const all = () => [root, ...root.children.flatMap(walkChildren)];
  return {
    panel, parent, get root() { return root; }, calls, all,
    control(name) { return all().find(item => item.dataset.sourceSlaInput === name); },
    button(label) { return all().find(item => item.tagName === 'button' && item.textContent === label); },
    setAuth(value) { allowed = value; owner++; },
    setOwner(value) { owner = value; },
    remount(nextParent = parent) { root = panel.mount(nextParent); return root; },
  };
}

function walkChildren(node) { return [node, ...(node.children || []).flatMap(walkChildren)]; }
const walk = node => [node.textContent, ...(node.children || []).map(walk)].join(' ');

const policy = { version: 1, staleAfterMs: 7 * 86400000, minimumAttempts: 5, maximumFailureRate: 0.5 };
const rawReport = {
  version: 1,
  generatedAt: Date.parse('2026-12-18T00:00:00.000Z'),
  policy,
  sources: [
    { sourceId: 'opaque-a', enabled: true, status: 'within_sla', unknownReason: null, attempts: 10, successes: 9,
      successAgeMs: 60000, staleInMs: 7 * 86400000 - 60000, findings: [] },
    { sourceId: 'opaque-b', enabled: true, status: 'breached', unknownReason: null, attempts: 10, successes: 2,
      successAgeMs: 2 * 86400000, staleInMs: 5 * 86400000,
      findings: [{ code: 'SLA_SYNC_FAILURE_RATE_EXCEEDED', severity: 'breach' }] },
    { sourceId: 'opaque-c', enabled: false, status: 'unknown', unknownReason: 'disabled', attempts: 0, successes: 0,
      successAgeMs: null, staleInMs: null, findings: [] },
  ],
  summary: { sourceCount: 3, enabledSources: 2, withinSla: 1, breached: 1, unknown: 1 },
};

function rawPreview(candidatePolicy = { ...policy, maximumFailureRate: 0.25 }) {
  return {
    version: 1,
    dryRun: true,
    sourceCount: 3,
    baseline: { policy, withinSla: 1, breached: 1, unknown: 1 },
    candidate: { policy: candidatePolicy, withinSla: 1, breached: 2, unknown: 0 },
    changes: [{ sourceId: 'opaque-c', before: { status: 'unknown', unknownReason: 'disabled', findingCodes: [] },
      after: { status: 'breached', unknownReason: null, findingCodes: ['SLA_SYNC_SUCCESS_STALE'] },
      introducedFindings: ['SLA_SYNC_SUCCESS_STALE'], clearedFindings: [], relevantPolicyDimensions: ['staleAfterMs'] }],
  };
}

test('mount is administrator gated and performs no implicit API request', async () => {
  const member = fixture({ admin: false });
  assert.equal(member.calls.length, 0);
  assert.equal(member.root.hidden, true);
  assert.equal(await member.panel.refresh(), false);
  assert.equal(await member.panel.preview(), false);
});

test('manual evidence load renders anonymous, bounded and accessible source rows', async () => {
  const view = fixture();
  assert.equal(view.calls.length, 0);
  const refresh = view.button('读取当前证据');
  assert.ok(refresh);
  const loading = refresh.events.click();
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].path, '/api/subs/sla');
  view.calls[0].resolve(rawReport);
  assert.equal(await loading, true);
  const output = walk(view.root);
  assert.match(output, /累计保留的来源同步观察/);
  assert.match(output, /门槛内/);
  assert.match(output, /超出门槛/);
  assert.match(output, /同步停用，保持未知/);
  assert.match(output, /来源 1/);
  assert.match(output, /9 \/ 10 次成功/);
  assert.match(output, /最近成功 1 分钟前/);
  assert.match(output, /最近成功时间未知/);
  assert.match(output, /首次保留记录以来的累计值/);
  assert.doesNotMatch(output, /opaque-a|opaque-b|opaque-c/);
  assert.equal(view.root.getAttribute('aria-labelledby'), 'panel-source-sla-title');
  const headings = view.all().find(item => item.id === 'panel-source-sla-title');
  assert.equal(headings.textContent, '同步证据门槛预演台');
  const feedback = view.all().find(item => item.getAttribute('aria-live') === 'polite');
  assert.equal(feedback.getAttribute('role'), 'status');
});

test('candidate inputs send no request until explicit preview and show row-level changes', async () => {
  const view = fixture();
  const read = view.button('读取当前证据');
  const reading = read.events.click();
  view.calls[0].resolve(rawReport);
  await reading;
  view.control('maximumFailureRate').value = '25';
  view.control('maximumFailureRate').events.input();
  assert.equal(view.calls.length, 1, 'editing is local and cannot call the rate-limited preview endpoint');
  const previewButton = view.button('手动预演');
  const loading = previewButton.events.click();
  assert.equal(view.calls.length, 2);
  assert.equal(view.control('staleAfterHours').disabled, true, 'candidate inputs stay fixed while the preview request is in flight');
  assert.equal(view.calls[1].path, '/api/subs/sla/preview');
  assert.deepEqual(JSON.parse(view.calls[1].options.body), {
    version: 1, staleAfterMs: 7 * 86400000, minimumAttempts: 5, maximumFailureRate: 0.25,
  });
  view.calls[1].resolve(rawPreview());
  assert.equal(await loading, true);
  assert.equal(view.control('staleAfterHours').disabled, false);
  const output = walk(view.root);
  assert.match(output, /候选门槛/);
  assert.match(output, /来源 3/);
  assert.match(output, /未知.*超出门槛/);
  assert.match(output, /最近成功时间超过候选新鲜度门槛/);
  assert.doesNotMatch(output, /opaque-c/);
});

test('editing a candidate threshold clears stale previews and invalid inputs do not POST', async () => {
  const view = fixture();
  const reading = view.button('读取当前证据').events.click();
  view.calls[0].resolve(rawReport);
  await reading;
  const run = view.button('手动预演');
  const previewing = run.events.click();
  view.calls[1].resolve(rawPreview());
  assert.equal(await previewing, true);
  const before = view.calls.length;
  view.control('minimumAttempts').value = '101';
  view.control('minimumAttempts').events.input();
  assert.equal(view.calls.length, before);
  assert.match(walk(view.root), /旧预演已清除/);
  const invalid = await view.button('手动预演').events.click();
  assert.equal(invalid, false);
  assert.equal(view.calls.length, before);
  view.control('minimumAttempts').value = '5';
  view.control('maximumFailureRate').value = '';
  assert.equal(await view.button('手动预演').events.click(), false);
  assert.equal(view.calls.length, before, 'an empty zero-capable field must not silently become a zero-percent threshold');
  assert.equal(view.control('maximumFailureRate').focused, true, 'invalid numeric input receives focus');
});

test('malformed replies and network errors never leak raw errors or stale output', async () => {
  const view = fixture();
  const first = view.button('读取当前证据').events.click();
  view.calls[0].resolve({ ...rawReport, sources: [{ ...rawReport.sources[0], sourceId: 'https://secret.invalid/token' }] });
  assert.equal(await first, false);
  assert.match(walk(view.root), /响应不完整或请求失败/);
  assert.doesNotMatch(walk(view.root), /secret\.invalid|token/);
  const retry = view.button('读取当前证据').events.click();
  view.calls[1].reject(new Error('https://secret.invalid/token'));
  assert.equal(await retry, false);
  assert.doesNotMatch(walk(view.root), /secret\.invalid|token/);
});

test('logout invalidates late source and preview replies and clears private data', async () => {
  const view = fixture();
  const first = view.button('读取当前证据').events.click();
  view.setAuth(false);
  view.panel.clear();
  view.calls[0].resolve(rawReport);
  assert.equal(await first, false);
  assert.doesNotMatch(walk(view.root), /来源 1|opaque-a/);

  view.setAuth(true);
  view.panel.bind({ authorized: () => true, epoch: () => 6,
    api(path, options) { const task = deferred(); view.calls.push({ path, options, ...task }); return task.promise; } });
  view.remount(new Element('main'));
  const reading = view.button('读取当前证据').events.click();
  view.calls.at(-1).resolve(rawReport);
  await reading;
  const previewing = view.button('手动预演').events.click();
  view.setOwner(7);
  view.panel.clear();
  view.calls.at(-1).resolve(rawPreview());
  assert.equal(await previewing, false);
  assert.doesNotMatch(walk(view.root), /候选门槛：|来源 3/);
});
