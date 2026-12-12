import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-shortcuts-v2.js', import.meta.url), 'utf8');
class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.events = {}; this.value = ''; this.hidden = false; this.attributes = {}; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
  remove() {}
}
function fixture() {
  const document = { createElement: tag => new Element(tag), activeElement: null };
  const context = { document }; runInNewContext(source, context);
  let epoch = 1;
  const preferences = { enabled: true, keys: { search: '/', next: 'n', previous: 'p', select: 'x', all: 'a' } };
  const api = context.SubHubPanelShortcutsV2;
  api.bind({ authorized: () => true, epoch: () => epoch, getPreferences: () => preferences });
  const root = api.mount(new Element('main'));
  return { api, root, document, preferences, expire: () => { epoch++; } };
}
test('reference uses current valid mappings and safely falls back on malformed mappings', () => {
  const view = fixture();
  assert.equal(view.api.catalog(view.preferences)[1].key, 'n');
  assert.equal(view.api.catalog({ keys: { next: '<script>' } })[1].key, 'j');
  assert.equal(view.api.catalog({ enabled: false })[0].enabled, false);
});
test('practice handles only explicit focused input and blocks propagation without executing actions', () => {
  const view = fixture(), practice = view.root.children[4], status = view.root.children[5];
  let blocked = 0;
  const event = { key: 'n', preventDefault() { blocked++; }, stopPropagation() { blocked++; } };
  practice.events.keydown(event); assert.equal(blocked, 0);
  view.document.activeElement = practice; practice.events.keydown(event);
  assert.equal(blocked, 2); assert.match(status.textContent, /仅练习/);
  view.expire(); practice.events.keydown(event); assert.equal(blocked, 2);
});
test('practice preserves modifiers, IME, repeated keys and Tab without cancelling browser behavior', () => {
  const view = fixture();
  const practice = view.root.children[4]; view.document.activeElement = practice;
  const status = view.root.children[5]; const originalStatus = status.textContent; let blocked = 0;
  const events = [
    { key: 'n', isComposing: true }, { key: 'n', keyCode: 229 }, { key: 'n', ctrlKey: true },
    { key: 'n', altKey: true }, { key: 'n', metaKey: true }, { key: 'n', shiftKey: true },
    { key: 'n', repeat: true }, { key: 'n', defaultPrevented: true }, { key: 'Tab' }, { key: 'Escape' },
  ];
  for (const event of events) practice.events.keydown({ ...event,
    preventDefault() { blocked++; }, stopPropagation() { blocked++; }, stopImmediatePropagation() { blocked++; },
  });
  assert.equal(blocked, 0);
  assert.equal(status.textContent, originalStatus);
});
test('practice consumes only listed unmodified keys and never runs actions', () => {
  const view = fixture(); const practice = view.root.children[4]; view.document.activeElement = practice;
  const status = view.root.children[5], originalStatus = status.textContent; let blocked = 0;
  practice.events.keydown({ key: 'z', preventDefault() { blocked++; }, stopPropagation() { blocked++; } });
  assert.equal(blocked, 0);
  assert.equal(status.textContent, originalStatus);
  practice.events.keydown({ key: 'n', preventDefault() { blocked++; }, stopPropagation() { blocked++; } });
  assert.equal(blocked, 2); assert.match(status.textContent, /仅练习/);
  assert.doesNotMatch(status.textContent, /已执行|删除|测活|提交/);
  assert.equal(view.api.matchPractice({ key: 'k', ctrlKey: true }, view.preferences), null);
});
test('practice leaves unlisted printable keys and reserved dialogs untouched', () => {
  const view = fixture(); const practice = view.root.children[4]; view.document.activeElement = practice;
  practice.events.keydown({ key: 'Tab', preventDefault() { assert.fail('Tab must remain native'); } });
  practice.events.keydown({ key: 'Escape', preventDefault() { assert.fail('Escape must remain native'); } });
});
test('reference filtering displays an actionable empty state and source has no global listener or storage', () => {
  const view = fixture(), search = view.root.children[2].children[0];
  search.value = 'no such action'; search.events.input();
  assert.match(view.root.children[5].textContent, /没有匹配项/);
  assert.doesNotMatch(source, /fetch\s*\(|localStorage|sessionStorage|document\.addEventListener/);
});
