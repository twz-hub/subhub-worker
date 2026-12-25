import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class Element {
  children = []; events = {}; attributes = {}; hidden = false; content = ''; parentNode = null; focused = false;
  constructor(tag, document) { this.tag = tag; this.document = document; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...values) { values.forEach(value => { value.parentNode = this; }); this.children.push(...values); }
  appendChild(value) { this.append(value); return value; }
  replaceChildren(...values) {
    if (this.contains(this.document?.activeElement)) this.document.activeElement = this.document.body;
    this.children.forEach(child => { child.parentNode = null; }); this.children = []; this.content = ''; this.append(...values);
  }
  contains(value) { return this === value || this.children.some(child => child.contains(value)); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(key, value) { this.events[key] = value; }
  focus() { this.focused = true; if (this.document) this.document.activeElement = this; }
  remove() {}
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
function fixture(withDocument = false) {
  const document = { activeElement: null };
  document.body = new Element('body', document);
  document.createElement = tag => new Element(tag, document);
  const context = { window: {}, document, fetch() { assert.fail('calendar must not fetch'); } };
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(readFileSync(new URL('../static/panel-health-calendar.js', import.meta.url), 'utf8'), context);
  const api = context.window.SubHubPanelHealthCalendar;
  return withDocument ? { api, document } : api;
}
const now = Date.parse('2026-12-12T04:00:00Z');
const entry = (t, ok = 1, reason) => ({ t, ok, reason });

test('health calendar includes Beijing date edges, skips invalid, skipped and future observations', () => {
  const api = fixture();
  const result = api.aggregate([{ history: [entry('2026-12-11T16:00:00Z'), entry('2026-12-11 23:59:59', 0), entry('2026-12-12T04:00:01Z'), entry('2026-12-12T03:00:00Z', 0, 'dns'), entry('bad'), entry('2026-12-12', true), entry('2026-11-14T15:59:59Z')] }], now);
  assert.equal(result.days.length, 28);
  assert.equal(result.days[0].date, '2026-11-15');
  assert.equal(result.days[27].samples, 1);
  assert.equal(result.days[27].successRate, 100);
  assert.equal(result.days[26].failures, 1);
  assert.equal(result.days[26].successRate, 0);
  assert.equal(result.samples, 2);
});

test('health calendar skips impossible calendar dates instead of counting rollover samples', () => {
  const api = fixture();
  const result = api.aggregate([{ history: [entry('2026-02-30T12:00:00Z')] }], Date.parse('2026-03-03T12:00:00Z'));
  assert.equal(result.samples, 0);
  assert.ok(result.days.every(day => day.samples === 0));
});

test('health calendar bounds loaded nodes and retained entries, distinguishes unknown', () => {
  const api = fixture(), history = Array.from({ length: 20 }, () => entry('2026-12-12 10:00:00'));
  assert.equal(api.aggregate(Array.from({ length: 5001 }, () => ({ history })), now).samples, 70000);
  for (const value of [undefined, null, {}, [null, 2, {}]]) {
    const result = api.aggregate(value, now);
    assert.equal(result.samples, 0);
    assert.ok(result.days.every(day => day.successRate === null));
  }
});

test('health calendar omits empty date controls and text tables without valid samples', () => {
  for (const nodes of [[], [{ history: [] }], [{ history: [entry('invalid'), entry(new Date().toISOString(), 0, 'dns')] }]]) {
    const api = fixture();
    api.bind({ getNodes: () => nodes, authorized: () => true, epoch: () => 1 });
    const root = api.mount(new Element('main'));
    assert.match(root.textContent, /暂无窗口内有效历史/);
    assert.equal(descendants(root).some(element => ['button', 'table', 'details'].includes(element.tag)), false);
  }
});

test('health calendar is anonymous, keyboard accessible, and rejects stale day callbacks', () => {
  const api = fixture(); let authorized = true, epoch = 1;
  api.bind({ getNodes: () => [{ name: 'SECRET-NAME', server: 'PRIVATE-SERVER', history: [entry(new Date(Date.now() - 1000).toISOString(), 0)] }], authorized: () => authorized, epoch: () => epoch });
  const root = api.mount(new Element('main'));
  const buttons = descendants(root).filter(element => element.tag === 'button');
  assert.equal(buttons.length, 28);
  assert.deepEqual(buttons.filter(button => button.tabIndex === 0), [buttons[0]]);
  assert.ok(buttons.slice(1).every(button => button.tabIndex === -1));
  assert.equal(root.textContent.includes('SECRET'), false);
  assert.equal(root.textContent.includes('PRIVATE'), false);
  const status = descendants(root).find(element => element.attributes.role === 'status');
  buttons[27].events.click();
  assert.deepEqual(buttons.filter(button => button.tabIndex === 0), [buttons[27]]);
  assert.match(status.textContent, /失败 1/);
  assert.equal(buttons[27].attributes['aria-pressed'], 'true');
  buttons[27].events.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(buttons[26].focused, true);
  assert.deepEqual(buttons.filter(button => button.tabIndex === 0), [buttons[26]]);
  assert.equal(buttons[27].tabIndex, -1);
  epoch++; status.textContent = 'unchanged'; buttons[0].events.click();
  assert.equal(status.textContent, 'unchanged');
  api.update(); buttons[0].events.click();
  assert.equal(status.textContent, 'unchanged');
  authorized = false; api.update();
  assert.equal(root.hidden, true);
  assert.equal(root.children[1].children.length, 0);
  buttons[27].events.click();
  assert.equal(status.textContent, 'unchanged');
});

test('node refresh restores a focused date or falls back to the panel heading when evidence disappears', () => {
  const { api, document } = fixture(true);
  let nodes = [{ history: [entry(new Date(Date.now() - 1000).toISOString(), 1)] }];
  api.bind({ getNodes: () => nodes, authorized: () => true, epoch: () => 1 });
  const root = api.mount(new Element('main', document));
  const buttons = descendants(root).filter(element => element.tag === 'button');
  buttons[0].focus();
  buttons[0].events.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(document.activeElement, buttons[1]);
  assert.deepEqual(buttons.filter(button => button.tabIndex === 0), [buttons[1]]);
  api.update();
  const refreshedButtons = descendants(root).filter(element => element.tag === 'button');
  const refreshed = refreshedButtons[1];
  assert.notEqual(refreshed, buttons[1]);
  assert.equal(document.activeElement, refreshed);
  assert.equal(refreshed.tabIndex, 0);
  assert.equal(refreshedButtons[0].tabIndex, -1);
  assert.deepEqual(refreshedButtons.filter(button => button.tabIndex === 0), [refreshed]);

  const external = new Element('input', document);
  external.focus(); api.update();
  assert.equal(document.activeElement, external);

  descendants(root).find(element => element.tag === 'button').focus(); nodes = []; api.update();
  assert.equal(document.activeElement, root.children[0]);
  assert.equal(root.children[0].tabIndex, -1);
});
