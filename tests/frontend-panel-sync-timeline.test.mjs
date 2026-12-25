import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-sync-timeline.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');

function fixture(options = {}) {
  let now = Date.parse('2026-12-12T12:00:00Z'), authorized = true, epoch = 3;
  const calls = [], listeners = {};
  class FakeDate extends Date { static now() { return now; } }
  const document = { hidden: false, visibilityState: 'visible' };
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.hidden = false; this._disabled = false; this.text = ''; this.parentNode = null; }
    get isConnected() { return this.tagName === 'body' || this.parentNode?.isConnected === true; }
    get disabled() { return this._disabled; }
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; }
    set textContent(value) { this.replaceChildren(); this.text = String(value); }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...children) { for (const child of children) this.appendChild(child); }
    replaceChildren(...children) { for (const child of this.children) child.remove(); this.children = []; this.text = ''; for (const child of children) this.appendChild(child); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener(name, callback) { this.events[name] = callback; }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    closest() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.inert || node.attributes['aria-hidden'] === 'true') return node; return null; }
    getClientRects() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.cssHidden) return []; return this.isConnected ? [{}] : []; }
    focus() { if (!this.disabled && this.isConnected && !this.closest() && this.getClientRects().length) document.activeElement = this; }
    remove() { if (this.contains(document.activeElement)) document.activeElement = document.body; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; }
  }
  document.createElement = tag => new Element(tag); document.body = new Element('body'); document.activeElement = document.body;
  const window = {};
  const context = { window, document, Date: FakeDate };
  runInNewContext(timeSource, context); runInNewContext(source, context);
  const api = window.SubHubPanelSyncTimeline;
  api.bind({ authorized: () => authorized, epoch: () => epoch, api: async path => { calls.push(path); return options.response; } });
  const parent = new Element('main');
  document.body.appendChild(parent);
  const root = api.mount(parent);
  return { api, root, parent, calls, document, setAuthorized: value => { authorized = value; }, setEpoch: value => { epoch = value; }, setNow: value => { now = value; }, setApi(fn) { api.bind({ authorized: () => authorized, epoch: () => epoch, api: fn }); }, listeners };
}

const audit = (overrides = {}) => ({ scope: 'this_coordinator_admin_operations', entries: [
  { at: '2026-12-12T10:00:00Z', action: 'POST /api/subs/sync', status: 200, outcome: 'success', actor: 'admin', source_id: 'do-not-render', source_name: 'private name', error: 'private body' },
  { at: '2026-12-12T11:00:00Z', action: 'POST /api/subs/sync', status: 503, outcome: 'failed', actor: 'admin' },
  { at: '2026-12-12T11:30:00Z', action: 'POST /api/nodes/delete', status: 200, outcome: 'success', actor: 'admin' },
], ...overrides });

test('normalizer filters only valid manual subscription sync audit rows and sorts newest first', () => {
  const view = fixture({ response: audit() });
  const value = view.api.normalize(audit());
  assert.equal(JSON.stringify(value.events.map(event => [event.at, event.status, event.outcome])), JSON.stringify([
    ['2026-12-12T11:00:00.000Z', 503, 'failed'],
    ['2026-12-12T10:00:00.000Z', 200, 'completed'],
  ]));
  assert.equal(view.api.normalize(audit({ scope: 'all_operations' })), null);
  assert.equal(view.api.normalize(audit({ entries: Array(51).fill(audit().entries[0]) })), null);
  assert.equal(view.api.normalize(audit({ entries: [{ ...audit().entries[0], outcome: 'failed' }] })), null);
  assert.equal(view.api.normalize(audit({ entries: [{ ...audit().entries[0], at: '2027-01-01T00:00:00Z' }] })), null);
});

test('normalizer rejects impossible calendar dates in audit timestamps', () => {
  const view = fixture({ response: audit() });
  assert.equal(view.api.normalize(audit({ entries: [{
    ...audit().entries[0], at: '2026-02-30T12:00:00Z',
  }] })), null);
});

test('mount is inert; explicit read renders redacted text and never paginates automatically', async () => {
  const response = audit({ nextCursor: 'opaque-cursor' });
  const view = fixture({ response });
  assert.equal(view.calls.length, 0);
  const button = view.root.children[2];
  assert.equal(button.textContent, '读取同步日志');
  await view.api.refresh();
  assert.deepEqual(view.calls, ['/api/audit?limit=50']);
  const content = view.root.children[4].textContent;
  assert.match(content, /HTTP 503/);
  assert.match(content, /HTTP 200/);
  assert.match(content, /最新 50 条/);
  assert.doesNotMatch(content, /do-not-render|private name|private body|opaque-cursor/);
  assert.match(view.root.children[3].textContent, /UTC/);
});

test('manual refresh reuses a fresh in-memory snapshot unless explicitly forced', async () => {
  const view = fixture({ response: audit() });
  await view.api.refresh();
  await view.api.refresh();
  assert.equal(view.calls.length, 1);
  view.setNow(Date.parse('2026-12-12T12:02:00Z'));
  await view.api.refresh();
  assert.equal(view.calls.length, 2);
});

test('permission or session changes invalidate stale results and clear cached timeline', async () => {
  const view = fixture();
  let finish;
  view.setApi(() => new Promise(resolve => { finish = resolve; }));
  const result = view.api.refresh();
  view.setEpoch(4);
  view.api.update();
  finish(audit());
  assert.equal(await result, false);
  assert.doesNotMatch(view.root.children[4].textContent, /HTTP 200/);
  view.setAuthorized(false);
  assert.equal(view.api.update(), false);
  assert.equal(view.root.hidden, true);
});

test('service failures show a generic retry hint without raw response details', async () => {
  const view = fixture();
  view.setApi(async () => { throw new Error('secret upstream response'); });
  assert.equal(await view.api.refresh(), false);
  assert.match(view.root.children[4].textContent, /手动重试/);
  assert.doesNotMatch(view.root.children[4].textContent, /secret upstream response/);
});

test('focused timeline reads restore their action after success or failure releases focus', async () => {
  for (const outcome of ['success', 'failure']) {
    const view = fixture();
    let finish, reject;
    view.setApi(() => new Promise((resolve, fail) => { finish = resolve; reject = fail; }));
    const button = view.root.children[2]; button.focus();
    const reading = view.api.refresh(true);
    assert.equal(button.disabled, true, outcome);
    assert.equal(view.document.activeElement, view.document.body, outcome);
    if (outcome === 'failure') reject(new Error('network')); else finish(audit());
    assert.equal(await reading, outcome === 'success', outcome);
    assert.equal(button.disabled, false, outcome);
    assert.equal(view.document.activeElement, button, outcome);
  }
});

test('timeline read completions never restore external, hidden, replaced or stale-session focus', async () => {
  for (const scenario of ['external', 'unfocused', 'retained', 'clear', 'remount', 'epoch', 'unauthorized', 'hidden-root', 'hidden-parent', 'inert', 'aria-hidden', 'css-hidden', 'hidden-page', 'disconnected']) for (const outcome of ['success', 'failure']) {
    const view = fixture();
    let finish, reject;
    view.setApi(() => new Promise((resolve, fail) => { finish = resolve; reject = fail; }));
    const button = view.root.children[2];
    const outside = view.document.createElement('input'); view.document.body.appendChild(outside);
    if (scenario === 'unfocused') outside.focus(); else button.focus();
    const reading = view.api.refresh(true);
    if (scenario === 'external') outside.focus();
    else if (scenario === 'retained') view.document.activeElement = button;
    else if (scenario === 'clear') view.api.clear();
    else if (scenario === 'remount') view.api.mount(view.parent);
    else if (scenario === 'epoch') view.setEpoch(4);
    else if (scenario === 'unauthorized') view.setAuthorized(false);
    else if (scenario === 'hidden-root') view.root.hidden = true;
    else if (scenario === 'hidden-parent') view.parent.hidden = true;
    else if (scenario === 'inert') view.parent.inert = true;
    else if (scenario === 'aria-hidden') view.parent.setAttribute('aria-hidden', 'true');
    else if (scenario === 'css-hidden') view.parent.cssHidden = true;
    else if (scenario === 'hidden-page') { view.document.hidden = true; view.document.visibilityState = 'hidden'; }
    else if (scenario === 'disconnected') view.root.remove();
    const active = view.document.activeElement, context = `${scenario}/${outcome}`;
    if (outcome === 'failure') reject(new Error('network')); else finish(audit());
    await reading;
    assert.equal(view.document.activeElement, active, context);
    if (scenario === 'remount') assert.equal(view.root.isConnected, false, context);
  }
});
