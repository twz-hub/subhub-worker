import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/keyboard-shortcuts.js', import.meta.url), 'utf8');
function fixture(focusHelpers = {}) {
  let identity = { admin: true, epoch: 1 }, page = true, modal = false;
  const listeners = new Map();
  const document = { activeElement: null };
  function element() {
    return { hidden: false, disabled: false, checked: false, children: [], attributes: {}, events: {},
      getClientRects() { return this.hidden ? [] : [1]; },
      closest() { return null; }, contains(node) { return this.children.includes(node) || this.children.some(child => child.contains?.(node)); },
      setAttribute(name, value) { this.attributes[name] = value; },
      append(...nodes) { this.children.push(...nodes); }, appendChild(node) { this.children.push(node); },
      addEventListener(name, callback) { this.events[name] = callback; },
      focus() { document.activeElement = this; }, click() { this.checked = !this.checked; this.events.click?.({ target: this }); },
    };
  }
  const list = Array.from({ length: 3 }, () => {
    const row = element(), name = element(), checkbox = element();
    name.closest = query => query === '.node-row' ? row : null;
    row.querySelector = query => query === '.node-name' ? name : checkbox;
    row.name = name; row.checkbox = checkbox; return row;
  });
  list[2].hidden = true;
  const search = element(), parent = element();
  Object.assign(document, { body: element(), createElement: element,
    addEventListener(name, callback) { listeners.set(name, callback); },
    getElementById: () => search,
    querySelectorAll(query) { return query === '#nodeList .node-row' ? list : modal ? [element()] : []; },
  });
  const context = { document };
  runInNewContext(script, context);
  const api = context.SubHubKeyboardShortcuts;
  api.bind({ getSession: () => identity, isNodePage: () => page, ...focusHelpers }); api.mount(parent);
  function key(key, options = {}) {
    const event = { key, target: document.activeElement, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...options };
    listeners.get('keydown')(event); return event;
  }
  return { api, list, search, document, parent, key, listeners, mask: document.body.children[0],
    setSession(value) { identity = value; }, setPage(value) { page = value; }, setModal(value) { modal = value; } };
}

test('list navigation and selection only use rendered visible nodes and no write action', () => {
  const view = fixture();
  view.key('ArrowDown'); assert.equal(view.document.activeElement, view.list[0].name);
  view.key('j'); assert.equal(view.document.activeElement, view.list[1].name);
  view.key('j'); assert.equal(view.document.activeElement, view.list[1].name);
  view.key('x'); assert.equal(view.list[1].checkbox.checked, true);
  view.key('a'); assert.equal(view.list[0].checkbox.checked, true);
  assert.equal(view.list[2].checkbox.checked, false);
  view.key('a'); assert.equal(view.list[0].checkbox.checked, false);
  view.key('/'); assert.equal(view.document.activeElement, view.search);
});

test('help fallback makes the background inert and returns escaped programmatic focus', () => {
  const view = fixture();
  const background = { inert: false };
  view.document.body.children.unshift(background);
  view.search.focus(); view.api.open();
  const close = view.document.activeElement;
  assert.equal(background.inert, true);
  view.search.focus(); view.listeners.get('focusin')({ target: view.search });
  assert.equal(view.document.activeElement, close);
  view.key('Escape');
  assert.equal(background.inert, false);
  assert.equal(view.document.activeElement, view.search);
});

test('help uses the shared focus stack and invalidation cannot restore old account focus', () => {
  let captured, closed = 0;
  const view = fixture({
    openDialogFocus(mask, initial, origin, close) { captured = { mask, initial, origin, close }; initial.focus(); },
    closeDialogFocus() { closed++; if (captured.origin.isConnected) captured.origin.focus(); },
  });
  view.search.focus(); view.api.open();
  assert.equal(captured.mask, view.mask);
  assert.equal(captured.origin.isConnected, true);
  view.setSession({ admin: true, epoch: 2 });
  view.api.clear();
  assert.equal(closed, 1);
  assert.notEqual(view.document.activeElement, view.search);
  assert.equal(captured.origin.isConnected, false);
});

test('typing, composition, modifiers, modals and other pages suppress shortcuts', () => {
  const view = fixture();
  for (const options of [{ isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { target: { closest: () => ({}) } }]) {
    assert.equal(view.key('/', options).prevented, undefined);
  }
  view.setModal(true); assert.equal(view.key('/').prevented, undefined);
  view.setModal(false); view.setPage(false); assert.equal(view.key('/').prevented, undefined);
  view.setSession({ admin: false, epoch: 2 }); assert.equal(view.key('?').prevented, undefined);
});

test('help traps focus, closes with Escape and avoids restoring another account focus', () => {
  const view = fixture();
  assert.equal(view.api.isOpen(), false);
  view.search.focus(); view.key('?'); assert.equal(view.mask.hidden, false);
  assert.equal(view.api.isOpen(), true);
  const close = view.document.activeElement;
  assert.equal(view.key('Tab').prevented, true); assert.equal(view.document.activeElement, close);
  view.key('Escape'); assert.equal(view.mask.hidden, true); assert.equal(view.document.activeElement, view.search);
  assert.equal(view.api.isOpen(), false);
  view.key('?'); view.setSession({ admin: true, epoch: 2 }); view.key('Escape');
  assert.equal(view.mask.hidden, true); assert.equal(view.document.activeElement, close);
});

test('existing page number shortcuts pause while help, editing, composition or modifier keys are active', () => {
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('/* 数字键 1-5');
  const end = app.indexOf('/* Escape only', start);
  const actions = [];
  let handle;
  let helpOpen = false;
  runInNewContext(app.slice(start, end), {
    document: { addEventListener(_name, callback) { handle = callback; } },
    SubHubKeyboardShortcuts: { isOpen: () => helpOpen },
    $: () => ({ hidden: true }), isAdmin: () => true, ADMIN_PAGES: new Set(),
    goto: page => actions.push(page),
  });
  const key = options => handle({ key: '2', target: { closest: () => null }, ...options });
  helpOpen = true; key();
  helpOpen = false; key({ isComposing: true }); key({ ctrlKey: true }); key({ defaultPrevented: true });
  key({ target: { closest: () => ({}) } });
  assert.deepEqual(actions, []);
  key(); assert.deepEqual(actions, ['nodes']);
});
