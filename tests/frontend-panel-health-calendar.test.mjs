import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class Element {
  children = []; events = {}; attributes = {}; hidden = false; content = '';
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...values) { this.children.push(...values); }
  appendChild(value) { this.children.push(value); return value; }
  replaceChildren(...values) { this.children = values; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, value) { this.events[key] = value; }
  focus() { this.focused = true; }
  remove() {}
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
function fixture() {
  const context = { window: {}, document: { createElement: tag => new Element(tag) }, fetch() { assert.fail('calendar must not fetch'); } };
  runInNewContext(readFileSync(new URL('../static/panel-health-calendar.js', import.meta.url), 'utf8'), context);
  return context.window.SubHubPanelHealthCalendar;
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
