import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/health-alert-rules.js', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; _text = ''; value = ''; checked = false; hidden = false;
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this._text = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, callback) { this.events[key] = callback; }
  remove() {}
}
const rule = { id: 'low-rate', metric: 'success-rate-below', threshold: 70, minSamples: 6, suppressSeconds: 900 };
const payload = () => ({ enabled: true, evaluatedAt: new Date().toISOString(), scope: 'selected_nodes_retained_tcp_observations', nodeCount: 12,
  active: [{ ruleId: 'private-rule', code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 3, suppressed: false, notify: true }], notifications: ['HEALTH_SUCCESS_RATE_LOW'] });
function fixture() {
  let admin = true, epoch = 1, handler = async () => payload(), language = 'zh-CN', clock = Date.now(), copy = async () => true;
  const requests = [], copies = [], window = {}, Clock = class extends Date { static now() { return clock; } };
  const context = { window, Date: Clock, document: { createElement: tag => new Element(tag) },
    SubHubI18n: { getLang: () => language }, fetch() { assert.fail('all requests must use injected API'); },
    localStorage: { setItem() { assert.fail('draft must not persist'); } }, navigator: {} };
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(script, context);
  const api = window.SubHubHealthAlertRules;
  api.bind({ authorized: () => admin, epoch: () => epoch, api: path => { requests.push(path); return handler(); }, copyText: text => { copies.push(text); return copy(text); } });
  const root = api.mount(new Element('main'));
  return { api, root, requests, copies, setHandler(value) { handler = value; }, advance(ms) { clock += ms; }, auth(value) { admin = value; epoch++; api.sync(); }, language(value) { language = value; }, copyWith(value) { copy = value; } };
}

test('alert reports reject impossible evaluation dates', () => {
  const { api } = fixture();
  assert.ok(api.normalizeReport({ ...payload(), evaluatedAt: '2024-02-29T12:00:00Z' }));
  assert.equal(api.normalizeReport({ ...payload(), evaluatedAt: '2026-02-30T12:00:00Z' }), null);
});

test('rules validate backend boundaries, duplicate IDs and strict known fields without changing inputs', () => {
  const { api } = fixture();
  assert.equal(api.normalize({ enabled: false, rules: [] }).enabled, false);
  const input = { enabled: true, rules: [rule] };
  const normalized = api.normalize(input); assert.notEqual(normalized.rules[0], rule); assert.equal(input.rules[0].threshold, 70);
  for (const bad of [null, { ...input, extra: 1 }, { ...input, enabled: 1 }, { enabled: true, rules: [rule, rule] },
    ...[{ id: 'Bad' }, { threshold: NaN }, { threshold: 101 }, { minSamples: 2 }, { suppressSeconds: 59 }, { extra: true },
      { metric: 'decline-at-least', threshold: 0 }, { metric: 'decline-at-least', minSamples: 3 }].map(change => ({ enabled: true, rules: [{ ...rule, ...change }] }))]) assert.equal(api.normalize(bad), null);
  assert.ok(api.normalize({ enabled: true, rules: [{ ...rule, metric: 'latency-above', threshold: 120000, minSamples: 40, suppressSeconds: 86400 }] }));
});

test('draft creation, JSON preview and copying stay local and explicitly do not save server settings', async () => {
  const view = fixture(); assert.equal(view.requests.length, 0);
  assert.match(view.root.textContent, /未保存或启用云端/);
  assert.equal(view.root.children[5].hidden, true);
  const form = view.root.children[2];
  form.children[1].events.click();
  const json = view.api.preview(); assert.equal(JSON.parse(json).health_alert_rules.rules.length, 1);
  assert.equal(await view.api.copyDraft(), true); assert.equal(view.copies[0], json);
  assert.equal(view.requests.length, 0);
  view.copyWith(async () => false); assert.equal(await view.api.copyDraft(), false);
  assert.match(view.root.textContent, /复制未完成/);
  assert.match(view.root.textContent, /消费 DO 抑制窗口/);
});

test('empty draft output stays hidden until valid preview and hides again after invalid or cleared drafts', () => {
  const view = fixture();
  const output = view.root.children[5], actions = view.root.children[3];
  assert.equal(output.hidden, true);
  actions.children[0].events.click();
  assert.equal(output.hidden, false);
  assert.equal(JSON.parse(output.textContent).health_alert_rules.rules.length, 0);
  const form = view.root.children[2];
  form.children[1].events.click();
  const idInput = form.children[1].children[1].children[1];
  idInput.value = 'Invalid'; idInput.events.change();
  actions.children[0].events.click();
  assert.equal(output.hidden, true);
  assert.equal(output.textContent, '');
  view.api.clear();
  assert.equal(output.hidden, true);
  assert.equal(output.textContent, '');
});

test('reports load manually with 60-second cache, anonymize rule IDs and expose suppression semantics', async () => {
  const view = fixture(); assert.equal(view.requests.length, 0);
  assert.equal(await view.api.refresh(), true); assert.deepEqual(view.requests, ['/api/health/alerts?days=7&limit=50']);
  assert.match(view.root.textContent, /3 个匹配节点/); assert.doesNotMatch(view.root.textContent, /private-rule/);
  assert.equal(await view.api.refresh(), true); assert.equal(view.requests.length, 1);
  view.advance(60001); assert.equal(await view.api.refresh(), true); assert.equal(view.requests.length, 2);
  assert.match(view.root.textContent, /不是全库/);
});

test('malformed, unavailable and stale reports never expose arbitrary errors or cross sessions', async () => {
  const view = fixture();
  view.setHandler(async () => { throw new Error('PRIVATE endpoint failed'); });
  assert.equal(await view.api.refresh(), false); assert.match(view.root.textContent, /暂不可用/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  const bad = payload(); bad.active[0].matchedNodes = 1000; assert.equal(view.api.normalizeReport(bad), null);
  const disabled = payload(); disabled.enabled = false; assert.equal(view.api.normalizeReport(disabled), null);
  for (const mutate of [value => { value.nodeCount = 51; }, value => { value.active[0].notify = false; },
    value => { value.active.push(value.active[0]); }, value => { value.notifications = []; },
    value => { value.notifications.push('PRIVATE'); }, value => { value.active[0].code = 'PRIVATE'; },
    value => { value.evaluatedAt = 'PRIVATE'; }, value => { value.nodeCount = 0; }]) {
    const response = payload(); mutate(response); assert.equal(view.api.normalizeReport(response), null);
  }
  let resolve; view.setHandler(() => new Promise(done => { resolve = done; })); const pending = view.api.refresh();
  view.auth(false); resolve(payload()); assert.equal(await pending, false); assert.equal(view.root.hidden, true);
  assert.doesNotMatch(view.root.textContent, /private-rule|3 个匹配节点/);
  assert.equal(view.api.preview(), null);
  view.auth(true); assert.equal(view.root.hidden, false); assert.equal(view.requests.length, 2);
});

test('language rendering and clear remove exported draft and stale clipboard feedback', async () => {
  const view = fixture(); view.language('en'); const englishRoot = view.api.mount(new Element('main'));
  assert.match(englishRoot.textContent, /Health alert rule draft/);
  const form = englishRoot.children[2];
  form.children[1].events.click();
  let resolve; view.copyWith(() => new Promise(done => { resolve = done; })); const pending = view.api.copyDraft();
  view.auth(false); resolve(true); await pending;
  assert.doesNotMatch(englishRoot.textContent, /Draft JSON copied/);
  assert.equal(englishRoot.children[5].textContent, '');
  assert.equal(englishRoot.children[5].hidden, true);
  assert.equal(view.api.normalizeReport({ ...payload(), active: [], notifications: [] }).active.length, 0);
});
