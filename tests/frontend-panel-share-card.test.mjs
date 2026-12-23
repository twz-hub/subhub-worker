import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function fixture(copyText = async () => true) {
  const document = { hidden: false, visibilityState: 'visible', activeElement: null };
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.parentNode = null; this.events = {}; this.textContent = ''; this.attributes = {}; this.checked = false; this.hidden = false; this._disabled = false; this.focusCalls = 0; this.rendered = true; }
    get disabled() { return this._disabled; }
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; }
    get isConnected() { return this === document.documentElement || this.parentNode?.isConnected === true; }
    appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    append(...children) { for (const child of children) this.appendChild(child); }
    replaceChildren(...children) { for (const child of [...this.children]) child.remove(); this.append(...children); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    addEventListener(name, callback) { this.events[name] = callback; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    closest(selector) {
      for (let node = this; node; node = node.parentNode) {
        if (selector.split(',').some(item => item.trim() === '[hidden]' && node.hidden || item.trim() === '[inert]' && node.inert || item.trim() === '[aria-hidden="true"]' && node.getAttribute('aria-hidden') === 'true')) return node;
      }
      return null;
    }
    getClientRects() {
      if (!this.isConnected || this.closest('[hidden]')) return [];
      for (let node = this; node; node = node.parentNode) if (!node.rendered) return [];
      return [{}];
    }
    focus() { if (this.disabled || !this.isConnected || this.closest('[hidden], [inert]')) return; this.focusCalls++; document.activeElement = this; }
    remove() {
      if (!this.parentNode) return;
      if (this.contains(document.activeElement)) document.activeElement = document.body;
      this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    }
  }
  document.createElement = tag => new Element(tag);
  document.documentElement = document.createElement('html');
  document.body = document.createElement('body');
  document.documentElement.appendChild(document.body);
  document.activeElement = document.body;
  const context = { document };
  runInNewContext(readFileSync(new URL('../static/panel-share-card.js', import.meta.url), 'utf8'), context);
  const api = context.SubHubPanelShareCard;
  let authorized = true, epoch = 1;
  let subscriptions = [{ name: 'SECRET', url: 'https://secret/token', token: 'BEARER', node_count: 4, traffic: { total: 100, upload: 2, download: 3 } }];
  api.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => subscriptions, copyText });
  const parent = document.createElement('main'); document.body.appendChild(parent);
  const root = api.mount(parent);
  return { api, root, parent, document, setSubs: value => { subscriptions = value; }, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; } };
}

function controls(root) {
  const body = root.children[1], [generate, copy] = body.children[3].children;
  return { generate, copy, output: body.children[4], quota: body.children[1].children[0], feedback: root.children[2] };
}

test('summary aggregation contains only safe anonymous counts and complete quota bytes', () => {
  const { api } = fixture();
  const rows = api.aggregate([{ id: 'secret', name: 'secret', node_count: -1, traffic: { total: 100, upload: 1, download: null } }, { node_count: 0, traffic: { total: 100, upload: 80, download: 40 } }]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ number: 1, nodes: null, total: null, used: null }, { number: 2, nodes: 0, total: 100, used: 120 }]);
  assert.equal(api.aggregate(Array.from({ length: 101 }, () => ({}))).length, 100);
});

test('copy is explicit after preview and excludes link, name and credential data', async () => {
  const calls = [], view = fixture(async value => { calls.push(value); return true; });
  const body = view.root.children[1], quota = body.children[1].children[0], actions = body.children[3], [generate, copy] = actions.children;
  assert.equal(quota.checked, false);
  assert.equal(quota.attributes['aria-describedby'], body.children[2].id);
  assert.equal(copy.disabled, true); assert.equal(calls.length, 0);
  assert.equal(body.children[4].tabIndex, -1);
  generate.events.click(); assert.equal(copy.disabled, false);
  assert.equal(body.children[4].tabIndex, 0);
  await copy.events.click(); assert.equal(calls.length, 1);
  assert.match(calls[0], /不是订阅链接/);
  assert.doesNotMatch(calls[0], /已用\/配额字节/);
  assert.doesNotMatch(calls[0], /SECRET|BEARER|https|token/);
  quota.checked = true; quota.events.change();
  assert.equal(copy.disabled, true);
  assert.equal(body.children[4].textContent, '');
  assert.equal(body.children[4].tabIndex, -1);
  generate.events.click();
  assert.equal(body.children[4].tabIndex, 0);
  assert.match(body.children[4].textContent, /已用\/配额字节/);
  assert.match(body.children[4].textContent, /5\/100/);
});

test('stale callbacks and clipboard completions cannot revive cleared data', async () => {
  let resolve;
  const view = fixture(() => new Promise(done => { resolve = done; }));
  const [generate, copy] = view.root.children[1].children[3].children;
  generate.events.click(); const pending = copy.events.click();
  view.api.clear(); resolve(true); await pending;
  assert.equal(view.root.hidden, true); assert.equal(view.root.children[1].children.length, 0);
  generate.events.click(); assert.equal(view.root.children[1].children.length, 0);
});

test('changing privacy scope or regenerating identical text retires pending clipboard feedback', async () => {
  for (const regenerate of [false, true]) {
    const requests = [];
    const view = fixture(() => new Promise(done => requests.push(done)));
    const body = view.root.children[1], quota = body.children[1].children[0], feedback = view.root.children[2];
    const [generate, copy] = body.children[3].children;
    generate.events.click();
    const first = copy.events.click();
    let second;
    if (regenerate) {
      generate.events.click();
      second = copy.events.click();
    } else {
      quota.checked = true; quota.events.change();
    }
    const expected = feedback.textContent;
    requests[0](regenerate); await first;
    assert.equal(feedback.textContent, expected);
    assert.equal(copy.disabled, true);
    if (regenerate) {
      requests[1](true); await second;
      assert.match(feedback.textContent, /已复制/);
      assert.equal(copy.disabled, false);
    }
  }
});

test('copy failure retains manual preview and authorization loss clears the card', async () => {
  const view = fixture(async () => false), body = view.root.children[1];
  const [generate, copy] = body.children[3].children;
  generate.events.click(); await copy.events.click();
  assert.match(view.root.children[2].textContent, /手动复制/);
  assert.match(body.children[4].textContent, /匿名摘要/);
  view.setAuth(false); view.api.update(); assert.equal(view.root.hidden, true);
});

test('share-card copy restores lost keyboard focus on success and to manual preview on failure', async () => {
  for (const outcome of ['success', 'false', 'reject']) for (const destination of ['body', 'document', 'detached']) {
    let resolveWrite, rejectWrite;
    const write = new Promise((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
    const view = fixture(() => write), fields = controls(view.root);
    fields.generate.events.click(); fields.copy.focus();
    const pending = fields.copy.events.click(), context = `${outcome}/${destination}`;
    assert.equal(fields.copy.disabled, true, context);
    assert.equal(view.document.activeElement, view.document.body, context);
    if (destination === 'document') view.document.activeElement = view.document.documentElement;
    else if (destination === 'detached') view.document.activeElement = view.document.createElement('input');
    if (outcome === 'reject') rejectWrite(new Error('clipboard denied'));
    else resolveWrite(outcome === 'success');
    await pending;
    assert.equal(fields.copy.disabled, false, context);
    assert.equal(view.document.activeElement, outcome === 'success' ? fields.copy : fields.output, context);
    assert.match(fields.feedback.textContent, outcome === 'success' ? /已复制/ : /手动复制/, context);
    assert.equal(fields.output.tabIndex, 0, context);
  }
});

test('share-card copy never steals external focus or revives hidden and obsolete controls', async () => {
  const scenarios = ['external', 'unfocused', 'retained', 'hidden-root', 'hidden-parent', 'inert', 'aria-hidden', 'css-hidden', 'hidden-document', 'visibility-hidden', 'disconnected', 'clear', 'clear-update', 'clear-remount', 'update', 'source-update', 'source-mutates', 'new-epoch', 'authorization-loss', 'quota-change', 'regenerate'];
  for (const outcome of ['success', 'false', 'reject']) for (const scenario of scenarios) {
    let resolveWrite, rejectWrite;
    const write = new Promise((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
    const view = fixture(() => write), fields = controls(view.root);
    fields.generate.events.click();
    if (scenario !== 'unfocused') fields.copy.focus();
    const pending = fields.copy.events.click();
    if (scenario === 'external') {
      const outside = view.document.createElement('input'); view.document.body.appendChild(outside); outside.focus();
    } else if (scenario === 'retained') view.document.activeElement = fields.copy;
    else if (scenario === 'hidden-root') view.root.hidden = true;
    else if (scenario === 'hidden-parent') view.parent.hidden = true;
    else if (scenario === 'inert') view.parent.inert = true;
    else if (scenario === 'aria-hidden') view.parent.setAttribute('aria-hidden', 'true');
    else if (scenario === 'css-hidden') view.parent.rendered = false;
    else if (scenario === 'hidden-document') view.document.hidden = true;
    else if (scenario === 'visibility-hidden') view.document.visibilityState = 'hidden';
    else if (scenario === 'disconnected') view.parent.remove();
    else if (scenario === 'clear') view.api.clear();
    else if (scenario === 'clear-update') { view.api.clear(); view.api.update(); }
    else if (scenario === 'clear-remount') { view.api.clear(); view.api.mount(view.parent); }
    else if (scenario === 'update') view.api.update();
    else if (scenario === 'source-update') { view.setSubs([]); view.api.update(); }
    else if (scenario === 'source-mutates') view.setSubs([]);
    else if (scenario === 'new-epoch') view.setEpoch(2);
    else if (scenario === 'authorization-loss') view.setAuth(false);
    else if (scenario === 'quota-change') { fields.quota.checked = true; fields.quota.events.change(); }
    else if (scenario === 'regenerate') fields.generate.events.click();
    const active = view.document.activeElement, copyFocus = fields.copy.focusCalls, outputFocus = fields.output.focusCalls;
    if (outcome === 'reject') rejectWrite(new Error('clipboard denied'));
    else resolveWrite(outcome === 'success');
    await pending;
    const context = `${outcome}/${scenario}`;
    assert.equal(view.document.activeElement, active, context);
    assert.equal(fields.copy.focusCalls, copyFocus, context);
    assert.equal(fields.output.focusCalls, outputFocus, context);
  }
});

test('an obsolete share-card copy cannot release or focus a replacement operation', async () => {
  for (const outcome of ['success', 'false', 'reject']) {
    let resolveFirst, rejectFirst, resolveSecond, writes = 0;
    const firstWrite = new Promise((resolve, reject) => { resolveFirst = resolve; rejectFirst = reject; });
    const secondWrite = new Promise(resolve => { resolveSecond = resolve; });
    const view = fixture(() => ++writes === 1 ? firstWrite : secondWrite);
    const previous = controls(view.root);
    previous.generate.events.click(); previous.copy.focus();
    const obsoleteCopy = previous.copy.events.click();
    const replacement = controls(view.api.mount(view.parent));
    replacement.generate.events.click(); replacement.copy.focus();
    const currentCopy = replacement.copy.events.click(), context = outcome;
    assert.equal(view.document.activeElement, view.document.body, context);
    const feedback = replacement.feedback.textContent;
    if (outcome === 'reject') rejectFirst(new Error('clipboard denied'));
    else resolveFirst(outcome === 'success');
    await obsoleteCopy;
    assert.equal(replacement.copy.disabled, true, context);
    assert.equal(replacement.feedback.textContent, feedback, context);
    assert.equal(view.document.activeElement, view.document.body, context);
    resolveSecond(true); await currentCopy;
    assert.equal(replacement.copy.disabled, false, context);
    assert.equal(view.document.activeElement, replacement.copy, context);
    assert.match(replacement.feedback.textContent, /已复制/, context);
  }
});
