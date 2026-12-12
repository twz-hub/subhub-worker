import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-observations.js', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; hidden = false; value = ''; text = '';
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(' '); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  replaceChildren() { this.children = []; this.text = ''; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { this.events[name] = handler; }
  remove() {}
}
const audit = () => ({ scope: 'this_coordinator_admin_operations', entries: [{ id: 1, at: new Date().toISOString(), actor: 'admin', action: 'POST /api/settings', status: 200, outcome: 'success', token: 'PRIVATE' }], nextCursor: 'PRIVATE_CURSOR' });
function fixture() {
  let admin = true, epoch = 1, handler = async () => audit(), clock = Date.now();
  const requests = [], window = {};
  class Clock extends Date { static now() { return clock; } }
  runInNewContext(source, { window, Date: Clock, document: { createElement: tag => new Element(tag) }, setInterval() { assert.fail('no polling'); } });
  const api = window.SubHubPanelObservations;
  api.bind({ authorized: () => admin, epoch: () => epoch, api: path => { requests.push(path); return handler(); }, getNodes: () => [{ id: 'PRIVATE_NODE' }] });
  const root = api.mount(new Element('main'));
  const select = root.children[1].children[0].children[0];
  return { api, root, requests, select, handler(value) { handler = value; }, logout() { admin = false; epoch++; api.sync(); }, login() { admin = true; epoch++; api.sync(); }, advance(value) { clock += value; } };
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
