import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/node-detail.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
function fixture() {
  const document = { activeElement: null, visibilityState: 'visible' };
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.ownerDocument = document; this._text = ''; this.parentNode = null; }
    set textContent(value) { this.replaceChildren(); this._text = String(value); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
    get disabled() { return this._disabled === true; }
    set disabled(value) { this._disabled = Boolean(value); if (this._disabled && document.activeElement === this) document.activeElement = document.body; }
    get isConnected() { return this === document.documentElement || this.parentNode?.isConnected === true; }
    append(...children) { children.forEach(child => { child.parentNode = this; }); this.children.push(...children); }
    appendChild(child) { this.append(child); return child; }
    replaceChildren(...children) { this._text = ''; this.children.forEach(child => { child.parentNode = null; }); this.children = []; this.append(...children); }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, callback) { this.listeners[key] = callback; }
    closest() { return this.hidden || this.inert ? this : this.parentNode?.closest() || null; }
    getClientRects() { return this.isConnected && !this.closest() && this.rendered !== false && (!this.parentNode || this.parentNode.getClientRects().length) ? [{}] : []; }
    focus() { this.focusCalls = (this.focusCalls || 0) + 1; if (this.disabled || !this.getClientRects().length) return; document.activeElement = this; this.focused = true; }
  }
  document.documentElement = new Element('html');
  document.body = new Element('body');
  document.documentElement.appendChild(document.body);
  document.activeElement = document.body;
  document.createElement = tag => new Element(tag);
  document.createElementNS = (_namespace, tag) => new Element(tag);
  const window = {};
  const context = { window, document };
  runInNewContext(timeSource, context); runInNewContext(script, context);
  const container = new Element('div');
  document.body.appendChild(container);
  return { api: window.SubHubNodeDetail, container, document };
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
const node = { id: 'n1', type: 'vless', server: 'safe.invalid', port: 443, source: 'https://secret.invalid/token', group: '', detail: { password: 'private-secret' }, history: [
  { t: '2026-01-01T00:00:00Z', ok: 1, ms: 50 }, { t: '2026-01-02T00:00:00Z', ok: 0 }, { t: '2026-01-03T00:00:00Z', ok: 1, ms: 30 },
  { t: '2026-02-30T12:00:00Z', ok: 1, ms: 20 },
] };

test('detail renders safe metadata and bounded health evidence without requests or provider identifiers', () => {
  const { api, container, document } = fixture();
  api.render(container, node);
  assert.match(container.textContent, /最近 3 条有效记录，2 次存活/);
  assert.doesNotMatch(container.textContent, /secret.invalid|private-secret/);
  const svg = descendants(container).find(item => item.tagName === 'svg');
  assert.equal(svg.attributes.role, 'img');
  assert.equal(descendants(svg).filter(item => item.tagName === 'circle').length, 3);
  const path = descendants(svg).find(item => item.tagName === 'path');
  assert.equal(path.attributes.d.match(/M/g).length, 2, 'failure breaks latency line');
  const many = Array.from({ length: 40 }, () => node.history[0]);
  assert.equal(descendants(api.buildHistorySvg(many)).filter(item => item.tagName === 'circle').length, 14);
});

test('empty and single history downgrade honestly and unsafe metadata remains text', () => {
  const { api, container, document } = fixture();
  api.render(container, { ...node, server: '<img onerror=alert(1)>', history: [{ ok: 0, reason: 'dns', t: '2026-01-01T00:00:00Z' }] });
  assert.match(container.textContent, /暂无有效测活历史/);
  assert.match(container.textContent, /<img onerror/);
  assert.equal(descendants(container).filter(item => item.tagName === 'img').length, 0);
  const svg = api.buildHistorySvg([node.history[0]]);
  assert.equal(descendants(svg).find(item => item.tagName === 'circle').attributes.cx, '280');
});

test('copy and sensitive previews are authorized and stale async copy cannot repaint a replacement node', async () => {
  const { api, container } = fixture();
  let finish;
  let allowed = true;
  const pending = new Promise(resolve => { finish = resolve; });
  api.render(container, node, { authorized: () => allowed, linkResult: 'vless://private@safe.invalid', copyText: () => pending });
  assert.match(container.textContent, /private-secret/);
  const button = descendants(container).find(item => item.tagName === 'button');
  const copy = button.listeners.click();
  api.clear(container);
  allowed = false;
  finish(); await copy;
  assert.equal(container.textContent, '');
  api.render(container, node, { authorized: false, linkResult: 'secret' });
  assert.doesNotMatch(container.textContent, /private-secret|vless:\/\//);
});

test('clipboard false is actionable failure and subscription ownership is anonymized', async () => {
  const { api, container } = fixture();
  api.render(container, { ...node, source: 'sub:private-provider-id' }, {
    authorized: true, linkResult: 'vless://private@safe.invalid', copyText: async () => false,
  });
  const button = descendants(container).find(item => item.tagName === 'button');
  await button.listeners.click();
  assert.match(container.textContent, /订阅来源/);
  assert.match(container.textContent, /复制未完成.*手动复制/);
  assert.doesNotMatch(container.textContent, /private-provider-id|分享链接已复制/);
});

test('detail quick actions are keyboard-native and stale endpoint copy cannot repaint a cleared drawer', async () => {
  const { api, container } = fixture();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const copied = [];
  api.render(container, node, { copyText: value => { copied.push(value); return pending; } });
  const actionGroup = descendants(container).find(item => item.attributes.role === 'group');
  assert.equal(actionGroup.attributes['aria-label'], '节点快捷操作');
  const actionButtons = descendants(actionGroup).filter(item => item.tagName === 'button');
  assert.ok(actionButtons.length >= 2);
  const button = actionButtons[0];
  assert.equal(button.type, 'button');
  const details = descendants(container).find(item => item.tagName === 'details' && item.attributes['aria-label']);
  assert.ok(details, 'history has a native keyboard-operable disclosure');
  assert.equal(descendants(details).find(item => item.tagName === 'summary').textContent, '查看每次测活的时间与延迟');
  const pendingCopy = button.listeners.click();
  assert.deepEqual(copied, ['safe.invalid:443']);
  api.clear(container);
  finish();
  await pendingCopy;
  assert.equal(container.textContent, '');
});

test('detail content exposes a labelled region and atomic live status for assistive technology', () => {
  const { api, container } = fixture();
  api.render(container, node);
  const region = descendants(container).find(item => item.attributes.role === 'region');
  assert.ok(region);
  assert.equal(region.attributes['aria-label'], '节点详情内容');
  assert.equal(region.attributes['aria-labelledby'], 'nodeDetailHeading');
  const status = descendants(container).find(item => item.attributes['aria-live'] === 'polite');
  assert.equal(status.attributes['aria-atomic'], 'true');
});

test('detail rendering bounds metadata, timestamps and quality text without unsafe markup', () => {
  const { api, container } = fixture();
  const longGroup = 'x'.repeat(300) + ' https://provider.invalid/private';
  api.render(container, { ...node, id: 'bounded', group: longGroup, type: 42, port: null,
    history: Array.from({ length: 40 }, (_, index) => ({ t: `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00Z`, ok: index % 2, ms: index })) });
  const metadata = descendants(container).find(item => item.tagName === 'dl');
  assert.ok(metadata);
  assert.ok(metadata.textContent.length < 1000);
  assert.doesNotMatch(container.textContent, /provider\.invalid/);
  assert.ok(descendants(container).filter(item => item.tagName === 'circle').length <= 14);
  assert.match(container.textContent, /未知/);
});

test('detail copy actions report unavailable values and keep controls enabled', async () => {
  const { api, container } = fixture();
  api.render(container, { ...node, server: '', port: null, name: '' }, { copyText: async () => true });
  const buttons = descendants(container).filter(item => item.tagName === 'button');
  assert.ok(buttons.length >= 3);
  await buttons[0].listeners.click();
  assert.match(container.textContent, /内容不可用/);
  assert.ok(!buttons[0].disabled);
  await buttons[1].listeners.click();
  assert.match(container.textContent, /内容不可用/);
});

test('health summary copy disables empty or skipped evidence and restores measured zero summaries', async () => {
  const { api, container } = fixture();
  const copied = [];
  const scenarios = [
    { name: 'empty', history: [] },
    { name: 'only skipped', history: ['dns', 'platform_restricted', 'udp_unsupported'].map(reason => ({ ...node.history[0], reason })) },
    { name: 'invalid', history: [{ ok: 1, t: 'invalid' }, { ok: 1, t: '2099-01-01T00:00:00Z' }] },
    { name: 'measured zero alive', history: [node.history[1]], expected: 'TCP 测活：0/1 次存活' },
    { name: 'empty again', history: [] },
    { name: 'measured zero latency', history: [{ ...node.history[0], ms: 0 }], expected: 'TCP 测活：1/1 次存活，平均延迟 0 ms' },
    { name: 'unknown latency', history: [{ ...node.history[0], ms: null }], expected: 'TCP 测活：1/1 次存活' },
    { name: 'multiple', history: node.history, expected: 'TCP 测活：2/3 次存活，平均延迟 40 ms' },
    { name: 'skipped again', history: [{ ...node.history[1], reason: 'dns' }] },
    { name: 'restored', history: [node.history[0]], expected: 'TCP 测活：1/1 次存活，平均延迟 50 ms' },
  ];
  for (const scenario of scenarios) {
    api.render(container, { ...node, history: scenario.history }, { copyText: async value => { copied.push(value); return true; } });
    const copy = descendants(container).find(item => item.textContent === '复制健康摘要');
    assert.equal(copy.disabled, !scenario.expected, scenario.name);
    for (const label of ['复制服务器地址', '复制节点名称']) {
      assert.equal(descendants(container).find(item => item.textContent === label).disabled, false, scenario.name);
    }
    const before = copied.length;
    await copy.listeners.click();
    assert.equal(copied.length, before + (scenario.expected ? 1 : 0), scenario.name);
    if (scenario.expected) {
      assert.equal(copied.at(-1), scenario.expected, scenario.name);
      assert.equal(copy.disabled, false, scenario.name);
      assert.match(container.textContent, /健康摘要已复制/);
    }
  }
});

test('quick copy success and failure restore only the focused available action after blank or detached focus', async () => {
  const actions = [
    { label: '复制服务器地址', value: 'safe.invalid:443' },
    { label: '复制节点名称', value: 'Node 1' },
    { label: '复制健康摘要', value: 'TCP 测活：2/3 次存活，平均延迟 40 ms' },
  ];
  for (const action of actions) for (const outcome of ['success', 'false', 'reject']) for (const destination of ['body', 'root', 'detached']) {
    const { api, container, document } = fixture();
    let resolve, reject;
    const pending = new Promise((done, fail) => { resolve = done; reject = fail; });
    const copied = [];
    api.render(container, { ...node, name: 'Node 1' }, { current: () => true, copyText: value => { copied.push(value); return pending; } });
    const copy = descendants(container).find(item => item.textContent === action.label);
    copy.focus();
    const operation = copy.listeners.click();
    const context = `${action.label}/${outcome}/${destination}`;
    assert.equal(copy.disabled, true, context);
    assert.equal(document.activeElement === document.body, true, context);
    document.activeElement = destination === 'root' ? document.documentElement : destination === 'detached' ? document.createElement('input') : document.body;
    if (outcome === 'reject') reject(new Error('clipboard denied'));
    else resolve(outcome === 'success');
    await operation;
    assert.deepEqual(copied, [action.value], context);
    assert.equal(copy.disabled, false, context);
    assert.equal(document.activeElement === copy, true, context);
    assert.equal(copy.focusCalls, 2, context);
    assert.match(container.textContent, outcome === 'success' ? /已复制/ : /复制未完成/);
  }
});

test('quick copy completion does not steal focus or restore hidden, disconnected, replaced or stale-session actions', async () => {
  const scenarios = ['external', 'unfocused', 'retained', 'clear', 'same-node-rerender', 'other-node', 'new-session', 'hidden', 'inert', 'hidden-button', 'css-hidden', 'hidden-page', 'disconnected'];
  for (const label of ['复制服务器地址', '复制节点名称', '复制健康摘要']) for (const outcome of ['success', 'false', 'reject']) for (const scenario of scenarios) {
    const { api, container, document } = fixture();
    let resolve, reject;
    let epoch = 1;
    const ownerEpoch = epoch;
    const pending = new Promise((done, fail) => { resolve = done; reject = fail; });
    api.render(container, { ...node, name: 'Node 1' }, { current: () => epoch === ownerEpoch, copyText: () => pending });
    const copy = descendants(container).find(item => item.textContent === label);
    if (scenario !== 'unfocused') copy.focus();
    const operation = copy.listeners.click();
    const focusCalls = copy.focusCalls || 0;
    if (scenario === 'external') {
      const external = document.createElement('input');
      document.body.appendChild(external);
      external.focus();
    } else if (scenario === 'retained') document.activeElement = copy;
    else if (scenario === 'clear') api.clear(container);
    else if (scenario === 'same-node-rerender') api.render(container, { ...node, name: 'Node 1' });
    else if (scenario === 'other-node') api.render(container, { ...node, id: 'n2', name: 'Node 2' });
    else if (scenario === 'new-session') epoch++;
    else if (scenario === 'hidden') container.hidden = true;
    else if (scenario === 'inert') container.inert = true;
    else if (scenario === 'hidden-button') copy.hidden = true;
    else if (scenario === 'css-hidden') container.rendered = false;
    else if (scenario === 'hidden-page') document.visibilityState = 'hidden';
    else if (scenario === 'disconnected') document.body.replaceChildren();
    const active = document.activeElement;
    if (outcome === 'reject') reject(new Error('clipboard denied'));
    else resolve(outcome === 'success');
    await operation;
    const context = `${label}/${outcome}/${scenario}`;
    assert.equal(document.activeElement === active, true, context);
    assert.equal(copy.focusCalls || 0, focusCalls, context);
    const stale = ['clear', 'same-node-rerender', 'other-node', 'new-session'].includes(scenario);
    assert.equal(copy.disabled, stale, context);
    if (['same-node-rerender', 'other-node'].includes(scenario)) {
      assert.equal(descendants(container).find(item => item.textContent === label).disabled, false, context);
      assert.doesNotMatch(container.textContent, /已复制|复制未完成/);
    }
  }
});

test('detail stale authorization suppresses sensitive export feedback', async () => {
  const { api, container } = fixture();
  let authorized = true;
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  api.render(container, node, { authorized: () => authorized, linkResult: 'secret-link', copyText: () => pending });
  const copy = descendants(container).find(item => item.textContent === '复制分享链接');
  assert.ok(copy);
  const operation = copy.listeners.click();
  authorized = false;
  resolve(true);
  await operation;
  assert.doesNotMatch(container.textContent, /分享链接已复制/);
  assert.equal(copy.disabled, true);
});

test('signature copy restores its keyboard destination after the button blurs', async () => {
  const { api, container, document } = fixture();
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  api.render(container, node, { authorized: () => true, linkResult: 'vless://private@safe.invalid', copyText: () => pending });
  const details = descendants(container).find(item => item.tagName === 'details' && item.className === 'detail-link-preview');
  const summary = descendants(details).find(item => item.tagName === 'summary');
  const pre = descendants(details).find(item => item.tagName === 'pre');
  const copy = descendants(details).find(item => item.textContent === '复制分享链接');
  details.open = true;
  assert.ok(summary);
  assert.equal(pre.tabIndex, 0);
  copy.focus();
  const operation = copy.listeners.click();
  assert.equal(copy.disabled, true);
  document.activeElement = document.body;
  resolve(false);
  await operation;
  assert.equal(document.activeElement, pre);
  assert.equal(pre.focused, true);

  let finish;
  const closingPending = new Promise(done => { finish = done; });
  api.render(container, node, { authorized: () => true, linkResult: 'vless://private@safe.invalid', copyText: () => closingPending });
  const closedDetails = descendants(container).find(item => item.tagName === 'details' && item.className === 'detail-link-preview');
  const closedSummary = descendants(closedDetails).find(item => item.tagName === 'summary');
  const closedCopy = descendants(closedDetails).find(item => item.textContent === '复制分享链接');
  closedDetails.open = true; closedCopy.focus();
  const closeOperation = closedCopy.listeners.click();
  closedDetails.open = false; document.activeElement = document.body; finish(false); await closeOperation;
  assert.equal(document.activeElement, closedSummary);
});

test('successful signature copy restores focus to its original button only when focus was lost', async () => {
  const { api, container, document } = fixture();
  api.render(container, node, { authorized: () => true, linkResult: 'vless://private@safe.invalid', copyText: async () => true });
  const details = descendants(container).find(item => item.tagName === 'details' && item.className === 'detail-link-preview');
  const copy = descendants(details).find(item => item.textContent === '复制分享链接');
  details.open = true; copy.focus();
  const operation = copy.listeners.click();
  document.activeElement = document.body;
  await operation;
  assert.equal(document.activeElement, copy);
});

test('detail history disclosure has a stable accessible label and ordered evidence', () => {
  const { api, container } = fixture();
  api.render(container, node);
  const disclosure = descendants(container).find(item => item.tagName === 'details');
  const summary = descendants(disclosure).find(item => item.tagName === 'summary');
  const list = descendants(disclosure).find(item => item.tagName === 'ol');
  assert.equal(disclosure.attributes['aria-label'], '可键盘展开的近期测活记录');
  assert.equal(summary.textContent, '查看每次测活的时间与延迟');
  assert.equal(list.children.length, 3);
  assert.match(list.children[0].textContent, /存活/);
  assert.match(list.children[1].textContent, /失败/);
});
