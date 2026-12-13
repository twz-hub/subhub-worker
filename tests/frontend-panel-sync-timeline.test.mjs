import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-sync-timeline.js', import.meta.url), 'utf8');

function fixture(options = {}) {
  let now = Date.parse('2026-12-12T12:00:00Z'), authorized = true, epoch = 3;
  const calls = [], listeners = {};
  class FakeDate extends Date { static now() { return now; } }
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.hidden = false; this.disabled = false; this.text = ''; this.parentNode = null; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...children) { for (const child of children) this.appendChild(child); }
    replaceChildren(...children) { this.children = []; this.text = ''; for (const child of children) this.appendChild(child); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener(name, callback) { this.events[name] = callback; }
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; }
  }
  const document = { createElement: tag => new Element(tag) };
  const window = {};
  const context = { window, document, Date: FakeDate };
  runInNewContext(source, context);
  const api = window.SubHubPanelSyncTimeline;
  api.bind({ authorized: () => authorized, epoch: () => epoch, api: async path => { calls.push(path); return options.response; } });
  const parent = new Element('main');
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
