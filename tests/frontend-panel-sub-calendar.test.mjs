import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-sub-calendar.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; handlers = {}; hidden = false; content = ''; parentNode = null; focused = false;
  constructor(tag, document) { this.tag = tag; this.document = document; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  replaceChildren(...children) {
    if (this.contains(this.document?.activeElement)) this.document.activeElement = this.document.body;
    this.children.forEach(child => { child.parentNode = null; }); this.children = []; this.content = '';
    children.forEach(child => { child.parentNode = this; }); this.children.push(...children);
  }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(key, callback) { this.handlers[key] = callback; }
  focus() { this.focused = true; if (this.document) this.document.activeElement = this; }
  remove() {}
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
function fixture(subs = []) {
  const document = { activeElement: null };
  document.body = new Element('body', document);
  document.createElement = tag => new Element(tag, document);
  const window = {}, context = { window, document,
    fetch() { assert.fail('no network'); }, localStorage: { getItem() { assert.fail('no storage'); } } };
  runInNewContext(script, context);
  const api = window.SubHubPanelSubCalendar;
  let authorized = true, epoch = 1;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => subs });
  const root = api.mount(new Element('main', document));
  return { api, root, context, document, setSubs(value) { subs = value; }, logout() { authorized = false; epoch++; api.update(); }, changeEpoch() { epoch++; } };
}
const clock = Date.parse('2026-12-12T00:00:00Z');

test('calendar aggregates only latest valid metadata with Shanghai date boundaries and seconds expiry', () => {
  const { api } = fixture();
  const result = api.aggregate([{ last_sync: '2026-12-11 23:00:00', last_attempt: '2026-12-11T23:00:00Z', traffic: { expire: Date.parse('2027-01-01T00:00:00Z') / 1000 } }], clock);
  assert.deepEqual(Array.from(result.events, event => [event.kind, event.day]), [['sync', '2026-12-11'], ['attempt', '2026-12-12'], ['expiry', '2027-01-01']]);
  assert.equal(result.today, '2026-12-12');
});

test('missing, malformed and future observations do not fabricate history', () => {
  const { api } = fixture();
  const result = api.aggregate([null, [], {}, { last_sync: '2026-02-30 12:00:00', last_attempt: '2026-12-13T00:00:00Z', traffic: { expire: -1 } }, { last_sync: 'broken', traffic: { expire: Number.MAX_SAFE_INTEGER } }, { traffic: { expire: '12345' } }], clock);
  assert.equal(result.sources, 4); assert.equal(result.events.length, 0);
  assert.equal(api.aggregate(undefined, clock).events.length, 0);
});

test('projection stays anonymous and bounds sources without leaking names or raw errors', () => {
  const { api } = fixture();
  const result = api.aggregate(Array.from({ length: 500 }, () => ({ last_sync: '2026-12-11T00:00:00Z', name: 'SECRET', url: 'https://secret', error: 'SECRET' })), clock);
  assert.equal(result.sources, 100); assert.equal(result.events.length, 100);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|secret|https/);
});

test('empty states omit navigation and dates without any snapshot evidence', () => {
  const view = fixture();
  assert.match(view.root.textContent, /暂无来源/);
  view.context.SubHubI18n = { getLang: () => 'en' }; view.api.update();
  assert.match(view.root.textContent, /Subscription snapshot calendar/);
  assert.match(view.root.textContent, /not complete history/);
  assert.match(view.root.textContent, /No sources/);
  assert.equal(descendants(view.root).some(element => ['button', 'details'].includes(element.tag)), false);
  const unknown = fixture([{}, { last_sync: 'invalid' }]);
  assert.match(unknown.root.textContent, /暂无可展示的有效快照事件/);
  assert.equal(descendants(unknown.root).some(element => ['button', 'details'].includes(element.tag)), false);
});

test('recorded snapshots retain date controls and an equivalent text list', () => {
  const view = fixture([{ last_sync: new Date(Date.now() - 1000).toISOString() }]);
  assert.ok(descendants(view.root).some(element => element.tag === 'summary'));
  const buttons = descendants(view.root).filter(element => element.tag === 'button');
  assert.ok(buttons.some(element => element.attributes['aria-current'] === 'date'));
  assert.ok(buttons.filter(element => element.attributes['aria-pressed']).every(element => element.attributes['aria-label']));
  const days = buttons.filter(element => element.attributes['aria-pressed']);
  assert.deepEqual(days.filter(element => element.tabIndex === 0), days.filter(element => element.attributes['aria-pressed'] === 'true'));
  assert.ok(days.filter(element => element.attributes['aria-pressed'] === 'false').every(element => element.tabIndex === -1));
  days[0].handlers.click();
  const updated = descendants(view.root).filter(element => element.attributes['aria-pressed']);
  assert.deepEqual(updated.filter(element => element.tabIndex === 0), [updated[0]]);
});

test('month navigation is bounded and detached callbacks cannot alter new renders or sessions', () => {
  const view = fixture([{ last_sync: new Date(Date.now() - 1000).toISOString() }]);
  const previous = descendants(view.root).find(element => element.tag === 'button' && element.textContent === '上个月');
  previous.handlers.click();
  const after = view.root.textContent;
  previous.handlers.click(); assert.equal(view.root.textContent, after);
  for (let count = 0; count < 20; count++) descendants(view.root).find(element => element.tag === 'button' && element.textContent === '上个月').handlers.click();
  assert.equal(descendants(view.root).find(element => element.tag === 'button' && element.textContent === '上个月').disabled, true);
  const oldNext = descendants(view.root).find(element => element.tag === 'button' && element.textContent === '下个月');
  view.changeEpoch(); oldNext.handlers.click(); assert.equal(view.root.textContent.includes('来源'), true);
  view.logout(); assert.equal(view.root.hidden, true); assert.equal(view.root.textContent, '');
  oldNext.handlers.click(); assert.equal(view.root.textContent, '');
});

test('calendar aligns dates to Monday weeks and provides bounded keyboard date navigation', () => {
  const view = fixture([{ last_sync: new Date(Date.now() - 1000).toISOString() }]);
  const grid = descendants(view.root).find(element => element.className === 'sub-calendar-days');
  assert.equal(grid.children.filter(element => element.className === 'sub-calendar-weekday').length, 7);
  const first = grid.children.find(element => element.tag === 'button');
  const dayKey = first.attributes['aria-label'].slice(0, 10);
  const expectedOffset = (new Date(dayKey + 'T00:00:00Z').getUTCDay() + 6) % 7;
  assert.equal(grid.children.indexOf(first), 7 + expectedOffset);
  let prevented = 0;
  first.handlers.keydown({ key: 'ArrowDown', preventDefault() { prevented++; } });
  let selected = descendants(view.root).find(element => element.attributes['aria-pressed'] === 'true');
  assert.deepEqual(descendants(view.root).filter(element => element.tabIndex === 0), [selected]);
  assert.ok(descendants(view.root).filter(element => element.attributes['aria-pressed'] === 'false').every(element => element.tabIndex === -1));
  assert.ok(selected.attributes['aria-label'].startsWith(dayKey.slice(0, 8) + '08'));
  selected.handlers.keydown({ key: 'Home', preventDefault() { prevented++; } });
  selected = descendants(view.root).find(element => element.attributes['aria-pressed'] === 'true');
  assert.ok(selected.attributes['aria-label'].startsWith(dayKey));
  selected.handlers.keydown({ key: 'ArrowLeft', preventDefault() { prevented++; } });
  assert.ok(descendants(view.root).find(element => element.attributes['aria-pressed'] === 'true').attributes['aria-label'].startsWith(dayKey));
  assert.equal(prevented, 3);
  const before = view.root.textContent;
  first.handlers.keydown({ key: 'End', preventDefault() { assert.fail('stale callback'); } });
  assert.equal(view.root.textContent, before);
});

test('subscription refresh restores a focused calendar control or falls back to its heading', () => {
  const view = fixture([{ last_sync: new Date(Date.now() - 1000).toISOString() }]);
  const button = descendants(view.root).find(element => element.tag === 'button' && element.attributes['aria-pressed']);
  button.focus(); view.api.update();
  const refreshed = descendants(view.root).find(element => element.tag === 'button' && element.attributes['aria-pressed']);
  assert.notEqual(refreshed, button);
  assert.equal(view.document.activeElement, refreshed);

  refreshed.focus(); view.setSubs([]); view.api.update();
  assert.equal(view.document.activeElement, view.root.children[0].children[0]);
  assert.equal(view.root.children[0].children[0].tabIndex, -1);
});
