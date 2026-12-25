import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-observations.js', import.meta.url), 'utf8');
const timeSource = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; hidden = false; value = ''; text = ''; parentNode = null; _disabled = false;
  constructor(tag, document) { this.tag = tag; this.ownerDocument = document; }
  get isConnected() { return this.tag === 'body' || this.parentNode?.isConnected === true; }
  get disabled() { return this._disabled; }
  set disabled(value) { this._disabled = value; if (value && this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  set textContent(value) { this.replaceChildren(); this.text = String(value); }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(' '); }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) { node.parentNode = this; this.children.push(node); return node; }
  replaceChildren() { for (const node of this.children) node.remove(); this.children = []; this.text = ''; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { this.events[name] = handler; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  closest() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.inert || node.attributes['aria-hidden'] === 'true') return node; return null; }
  getClientRects() { for (let node = this; node; node = node.parentNode) if (node.hidden || node.cssHidden) return []; return this.isConnected ? [{}] : []; }
  focus() { if (!this.disabled && this.isConnected && !this.closest() && this.getClientRects().length) this.ownerDocument.activeElement = this; }
  remove() { if (this.contains(this.ownerDocument?.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; }
}
const audit = () => ({ scope: 'this_coordinator_admin_operations', entries: [{ id: 1, at: new Date().toISOString(), actor: 'admin', action: 'POST /api/settings', status: 200, outcome: 'success', token: 'PRIVATE' }], nextCursor: 'PRIVATE_CURSOR' });
function fixture() {
  let admin = true, epoch = 1, handler = async () => audit(), clock = Date.now();
  const requests = [], window = {};
  class Clock extends Date { static now() { return clock; } }
  const document = { hidden: false, visibilityState: 'visible' };
  document.body = new Element('body', document); document.activeElement = document.body;
  document.createElement = tag => new Element(tag, document);
  const context = { window, Date: Clock, document, setInterval() { assert.fail('no polling'); } };
  runInNewContext(timeSource, context); runInNewContext(source, context);
  const api = window.SubHubPanelObservations;
  api.bind({ authorized: () => admin, epoch: () => epoch, api: path => { requests.push(path); return handler(); }, getNodes: () => [{ id: 'PRIVATE_NODE' }] });
  const parent = document.createElement('main'); document.body.appendChild(parent);
  const root = api.mount(parent);
  const select = root.children[1].children[0].children[0];
  return { api, root, parent, document, requests, select, handler(value) { handler = value; }, logout() { admin = false; epoch++; api.sync(); }, login() { admin = true; epoch++; api.sync(); }, advance(value) { clock += value; }, changeEpoch() { epoch++; }, deny() { admin = false; } };
}

test('manual audit reads cache and strict projection hides arbitrary payload fields', async () => {
  const view = fixture(); assert.equal(view.requests.length, 0);
  assert.equal(await view.api.refresh(), true); assert.deepEqual(view.requests, ['/api/audit?limit=50']);
  assert.match(view.root.textContent, /POST \/api\/settings/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  assert.match(view.root.textContent, /HTTP 成功不保证/);
  await view.api.refresh(); assert.equal(view.requests.length, 1);
  view.advance(60001); await view.api.refresh(); assert.equal(view.requests.length, 2);
});

test('audit unknown actions and contradictory outcomes reject without exposing data', async () => {
  for (const change of [value => { value.entries[0].action = 'POST /PRIVATE'; }, value => { value.entries[0].outcome = 'failed'; }]) {
    const view = fixture(), value = audit(); change(value); view.handler(async () => value);
    assert.equal(await view.api.refresh(), false); assert.match(view.root.textContent, /暂不可用/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  }
});

test('audit rejects impossible calendar dates', async () => {
  const view = fixture(), value = audit();
  value.entries[0].at = '2026-02-30T12:00:00Z';
  view.handler(async () => value);
  assert.equal(await view.api.refresh(), false);
  assert.match(view.root.textContent, /暂不可用/);
});

test('labels show safe free text with anonymous numbers and reject credential-like URLs', async () => {
  const view = fixture(); view.select.value = 'labels'; view.select.events.change();
  view.handler(async () => ({ labels: [{ id: 'PRIVATE', group: '<img onerror=x>', tags: ['生产'], updatedAt: Date.now() - 1000 }] }));
  assert.equal(await view.api.refresh(), true); assert.match(view.root.textContent, /<img onerror=x>/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  assert.deepEqual(view.requests, ['/api/subs/labels']);
  view.api.clear(); view.handler(async () => ({ labels: [{ group: 'https://PRIVATE/token', tags: [], updatedAt: null }] }));
  assert.equal(await view.api.refresh(), false); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
});

test('regional observations remain explicitly unverified and unknown is not failure', async () => {
  const view = fixture(); view.select.value = 'regional'; view.select.events.change();
  view.handler(async () => ({ version: 1, scope: 'admin_reported_unverified_regional_observations', generatedAt: new Date().toISOString(), nodes: [{ nodeId: 'PRIVATE', regions: [{ region: 'jp', samples: 1, measuredSamples: 0, unknownSamples: 1, successRatePercent: null, latestAt: new Date().toISOString(), latestStatus: 'unknown', latestLatencyMs: null, stale: true }] }] }));
  assert.equal(await view.api.refresh(), true); assert.match(view.requests[0], /^\/api\/health\/regional\?ids=/);
  assert.match(view.root.textContent, /不是 Cloudflare 多地区实测/); assert.match(view.root.textContent, /过期，当前未知/); assert.doesNotMatch(view.root.textContent, /PRIVATE|0%/);
});

test('missing endpoint errors and late requests never leak or cross accounts', async () => {
  const view = fixture(); view.handler(async () => { throw new Error('PRIVATE upstream 404'); });
  assert.equal(await view.api.refresh(), false); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  let finish; view.handler(() => new Promise(resolve => { finish = resolve; })); const pending = view.api.refresh();
  view.logout(); finish(audit()); assert.equal(await pending, false); assert.equal(view.root.hidden, true); assert.equal(view.root.children[3].textContent, '');
  view.login(); assert.equal(view.root.hidden, false); assert.equal(view.requests.length, 2);
});

test('focused observation reads restore their action after success or failure releases focus', async () => {
  for (const outcome of ['success', 'failure']) {
    const view = fixture();
    let finish, reject;
    view.handler(() => new Promise((resolve, fail) => { finish = resolve; reject = fail; }));
    const button = view.root.children[1].children[1];
    button.focus();
    const reading = button.events.click();
    assert.equal(button.disabled, true, outcome);
    assert.equal(view.document.activeElement, view.document.body, outcome);
    if (outcome === 'failure') reject(new Error('network')); else finish(audit());
    assert.equal(await reading, outcome === 'success', outcome);
    assert.equal(button.disabled, false, outcome);
    assert.equal(view.document.activeElement, button, outcome);
  }
});

test('observation read completions never restore external, hidden, replaced or stale-session focus', async () => {
  for (const scenario of ['external', 'unfocused', 'retained', 'clear', 'remount', 'epoch', 'unauthorized', 'hidden-root', 'hidden-parent', 'inert', 'aria-hidden', 'css-hidden', 'hidden-page', 'disconnected']) for (const outcome of ['success', 'failure']) {
    const view = fixture();
    let finish, reject;
    view.handler(() => new Promise((resolve, fail) => { finish = resolve; reject = fail; }));
    const button = view.root.children[1].children[1];
    const outside = view.document.createElement('input'); view.document.body.appendChild(outside);
    if (scenario === 'unfocused') outside.focus(); else button.focus();
    const reading = button.events.click();
    if (scenario === 'external') outside.focus();
    else if (scenario === 'retained') view.document.activeElement = button;
    else if (scenario === 'clear') view.api.clear();
    else if (scenario === 'remount') view.api.mount(view.parent);
    else if (scenario === 'epoch') view.changeEpoch();
    else if (scenario === 'unauthorized') view.deny();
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
