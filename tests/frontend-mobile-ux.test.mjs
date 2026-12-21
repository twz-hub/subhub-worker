import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/mobile-ux.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/mobile-ux.css', import.meta.url), 'utf8');

function fixture(options = {}) {
  const listeners = new Map();
  const networkListeners = new Map();
  const documentListeners = new Map();
  const makeElement = () => ({ hidden: false, disabled: false, isConnected: true, attributes: {}, dataset: {}, children: [], events: {}, textContent: '', classNames: new Set(),
    classList: { add(name) { this.owner.classNames.add(name); }, contains(name) { return this.owner.classNames.has(name); } },
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); },
    addEventListener(name, callback) { this.events[name] = callback; },
    focus() { document.activeElement = this; } });
  let banner;
  const actions = makeElement();
  const batch = makeElement(), checkbox = makeElement();
  batch.prepend = child => batch.children.unshift(child);
  let observeBatch, observeNav;
  class MutationObserver {
    constructor(callback) { this.callback = callback; }
    observe(node, options) {
      if (node === batch) {
        assert.deepEqual([...options.attributeFilter], ['data-selected']);
        observeBatch = this.callback;
      } else if (node === nav) {
        assert.deepEqual([...options.attributeFilter], ['class', 'hidden', 'disabled']);
        observeNav = this.callback;
      } else assert.fail('unexpected mutation observer target');
    }
  }
  const nav = makeElement();
  nav.classList.owner = nav;
  nav.classList.add = name => nav.classNames.add(name);
  nav.setAttribute = (name, value) => { nav.attributes[name] = value; };
  nav.buttons = Array.from({ length: 5 }, () => makeElement());
  nav.buttons.forEach(button => { button.classList.owner = button; });
  nav.buttons.forEach(button => { button.focus = () => { document.activeElement = button; }; });
  nav.querySelectorAll = () => nav.buttons;
  const refresh = makeElement();
  refresh.focus = () => { document.activeElement = refresh; };
  refresh.closest = selector => options.refreshHidden && selector.includes('[hidden]') ? {} : null;
  const pageButtons = { previous: { disabled: false, clicks: 0, click() { this.clicks++; }, focus() { document.activeElement = this; } }, next: { disabled: false, clicks: 0, click() { this.clicks++; }, focus() { document.activeElement = this; } } };
  const controls = { isConnected: true, ariaHidden: false, closest(selector) { return this.ariaHidden && selector.includes('[aria-hidden="true"]') ? {} : null; }, querySelector: selector => pageButtons[selector.includes('next') ? 'next' : 'previous'] };
  const statusTarget = { closest: selector => selector === '.node-window-status' ? statusTarget : selector === '#nodeWindowControls' ? controls : null };
  const target = { closest: selector => selector === '#nodeWindowControls' ? controls : selector === '.node-window-status' ? statusTarget : null };
  const dialogs = [];
  const document = { visibilityState: 'visible', activeElement: null, createElement: makeElement, getElementById: id => ({ nodeBatch: batch, cbAll: checkbox })[id], body: { prepend(element) { banner = element; } },
    querySelector: selector => selector === '#nav' ? nav : selector === '#nodeWindowControls' ? controls : selector === '#btnRefreshNodes' ? refresh : actions, querySelectorAll: () => dialogs, addEventListener(name, callback, options) { documentListeners.set(name, { callback, options }); } };
  const navigator = { onLine: true, ...options };
  if (navigator.connection) navigator.connection.addEventListener = (name, callback) => networkListeners.set(name, callback);
  const window = { innerWidth: options.wide ? 1200 : 390, matchMedia: query => ({ matches: query.includes('pointer: coarse') ? options.coarse === true : options.wide !== true }), addEventListener: (name, callback) => listeners.set(name, callback) };
  let language = 'zh-CN';
  runInNewContext(source, {
    document, MutationObserver,
    navigator, window, SubHubI18n: { getLang: () => language },
    fetch() { assert.fail('network notices must not fetch'); },
    setInterval() { assert.fail('network notices must not poll'); },
  });
  const touch = (x, y = 0, identifier = 1) => ({ clientX: x, clientY: y, identifier });
  const fire = (name, touches, changedTouches = [], startTarget = target) => documentListeners.get(name).callback({ touches, changedTouches, target: startTarget,
    preventDefault() { assert.fail('gesture listeners must preserve native scrolling'); } });
  return { banner, navigator, listeners, networkListeners, actions, nav, pageButtons, controls, documentListeners, document, touch, fire, dialogs,
    batch, checkbox, refresh, select(value) { batch.dataset.selected = String(value); observeBatch(); },
    sync: window.SubHubMobileUX.sync, cancel: window.SubHubMobileUX.cancel, language: value => { language = value; }, observeNav() { observeNav?.(); }, window };
}

test('unsupported connection API leaves healthy online users without speculative weak-network warnings', () => {
  const view = fixture();
  assert.equal(view.banner.hidden, true);
  assert.equal(view.banner.attributes.role, 'status');
  assert.equal(view.banner.attributes['aria-live'], 'polite');
  assert.equal(view.banner.attributes['aria-atomic'], 'true');
});

test('offline and restored notices never promise server availability or automatically replay mutations', () => {
  const view = fixture({ onLine: false });
  assert.equal(view.banner.hidden, false);
  assert.equal(view.banner.dataset.state, 'offline');
  assert.match(view.banner.children[0].textContent, /先刷新核对/);
  view.navigator.onLine = true;
  view.listeners.get('online')();
  assert.equal(view.banner.dataset.state, 'restored');
  assert.match(view.banner.children[0].textContent, /不代表服务器已可用/);
  assert.match(view.banner.children[0].textContent, /没有自动重放/);
  view.banner.children[1].events.click();
  assert.equal(view.banner.hidden, true);
  view.navigator.onLine = false;
  view.listeners.get('offline')();
  assert.equal(view.banner.hidden, false);
});

test('dismissed notices stay hidden through same-state network updates and reappear on a new condition', () => {
  const view = fixture({ connection: { effectiveType: '2g' } });
  const [message, dismiss] = view.banner.children;
  dismiss.events.click();
  view.navigator.connection.effectiveType = 'slow-2g';
  view.networkListeners.get('change')();
  view.listeners.get('online')();
  assert.equal(view.banner.hidden, true);
  view.language('en');
  view.sync();
  assert.equal(view.banner.hidden, true);
  assert.match(message.textContent, /slow connection/);
  view.navigator.onLine = false;
  view.listeners.get('offline')();
  assert.equal(view.banner.hidden, false);
  assert.match(message.textContent, /device is offline/);
  dismiss.events.click();
  view.networkListeners.get('change')();
  assert.equal(view.banner.hidden, true);
  view.navigator.onLine = true;
  view.listeners.get('online')();
  assert.equal(view.banner.hidden, false);
  assert.match(message.textContent, /slow connection/);
});

test('a past disconnection does not reappear as a stale recovery after a later slow connection', () => {
  const view = fixture({ onLine: false, connection: { effectiveType: '4g' } });
  view.navigator.onLine = true;
  view.listeners.get('online')();
  assert.equal(view.banner.dataset.state, 'restored');
  view.banner.children[1].events.click();
  view.networkListeners.get('change')();
  assert.equal(view.banner.hidden, true);
  view.navigator.connection.effectiveType = '2g';
  view.networkListeners.get('change')();
  assert.equal(view.banner.hidden, false);
  view.navigator.connection.effectiveType = '4g';
  view.networkListeners.get('change')();
  assert.equal(view.banner.dataset.state, 'online');
  assert.equal(view.banner.hidden, true);
});

test('weak-network and data-saver notices use only supported browser signals', () => {
  const view = fixture({ connection: { effectiveType: '2g' } });
  assert.equal(view.banner.dataset.state, 'slow');
  assert.match(view.banner.children[0].textContent, /浏览器报告/);
  view.navigator.connection.effectiveType = '4g';
  view.navigator.connection.saveData = true;
  view.networkListeners.get('change')();
  assert.equal(view.banner.dataset.state, 'save-data');
  view.navigator.connection.saveData = false;
  view.networkListeners.get('change')();
  assert.equal(view.banner.hidden, true);
});

test('touch and narrow-screen rules retain visible focus, 44px controls and wrapping instead of clipping the page', () => {
  assert.match(css, /@media \(max-width: 760px\) \{\s*:focus-visible \{ scroll-margin-block: 5rem; \}/);
  assert.match(css, /\.node-actions \.icon-btn[^}]*min-height: 44px/s);
  assert.match(css, /\.icon-btn[^}]*width: 44px; height: 44px/s);
  assert.match(css, /summary:focus-visible[^}]*outline: 2px/s);
  assert.match(css, /\.toolbar-batch \{ position: static; flex-wrap: wrap; \}/);
  assert.match(css, /@media \(max-width: 380px\)/);
  assert.match(css, /\.connection-notice > span \{ flex-basis: 100%; max-width: none; \}/);
  assert.match(css, /\.connection-notice \{ justify-content: flex-start; \}/);
  assert.match(css, /\.connection-notice \.btn \{ flex: 1 1 100%; \}/);
  assert.doesNotMatch(css, /body[^}]*overflow-x:\s*hidden/s);
});

test('pagination gesture controls are limited to narrow or coarse-pointer devices and reset on resize', () => {
  const desktop = fixture({ wide: true });
  const [toggle, hint, status] = desktop.actions.children;
  assert.equal(toggle.hidden, true);
  assert.equal(hint.hidden, true);
  assert.equal(status.hidden, true);
  desktop.window.innerWidth = 390;
  desktop.listeners.get('resize')();
  assert.equal(toggle.hidden, false);
  toggle.focus();
  desktop.window.innerWidth = 1200;
  desktop.listeners.get('resize')();
  assert.equal(desktop.document.activeElement, desktop.pageButtons.next);
  desktop.window.innerWidth = 390;
  desktop.listeners.get('resize')();
  toggle.events.click();
  assert.equal(toggle.attributes['aria-pressed'], 'true');
  desktop.window.innerWidth = 1200;
  desktop.listeners.get('resize')();
  assert.equal(toggle.hidden, true);
  assert.equal(toggle.attributes['aria-pressed'], 'false');
  const coarse = fixture({ wide: true, coarse: true });
  assert.equal(coarse.actions.children[0].hidden, false);
});

test('hiding the focused pagination gesture toggle moves focus to an available control', () => {
  const noPaging = fixture(); const toggle = noPaging.actions.children[0];
  noPaging.pageButtons.next.disabled = true;
  noPaging.pageButtons.previous.disabled = true;
  toggle.focus(); noPaging.window.innerWidth = 1200; noPaging.listeners.get('resize')();
  assert.equal(noPaging.document.activeElement, noPaging.refresh);

  const hiddenRefresh = fixture({ refreshHidden: true }); const hiddenToggle = hiddenRefresh.actions.children[0];
  hiddenRefresh.pageButtons.next.disabled = true;
  hiddenRefresh.pageButtons.previous.disabled = true;
  hiddenToggle.focus(); hiddenRefresh.window.innerWidth = 1200; hiddenRefresh.listeners.get('resize')();
  assert.equal(hiddenRefresh.document.activeElement, hiddenRefresh.nav.buttons[0]);
});

test('opt-in swipe on pagination text invokes local page buttons with passive listeners', () => {
  const view = fixture();
  const swipe = () => { view.fire('touchstart', [view.touch(100)]); view.fire('touchend', [], [view.touch(0)]); };
  swipe();
  assert.equal(view.pageButtons.next.clicks, 0);
  const toggle = view.actions.children[0];
  assert.equal(toggle.attributes['aria-pressed'], 'false');
  toggle.events.click(); swipe();
  assert.equal(view.pageButtons.next.clicks, 1);
  view.fire('touchstart', [view.touch(0)]); view.fire('touchend', [], [view.touch(90)]);
  assert.equal(view.pageButtons.previous.clicks, 1);
  for (const event of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) assert.equal(view.documentListeners.get(event).options.passive, true);
});

test('vertical movement, multitouch, interactive starts and disabled or detached pages never navigate', () => {
  const view = fixture(); view.actions.children[0].events.click();
  view.fire('touchstart', [view.touch(100)]);
  view.fire('touchmove', [view.touch(90, 40)]);
  view.fire('touchend', [], [view.touch(0)]);
  view.fire('touchstart', [view.touch(100), view.touch(101, 0, 2)]);
  view.fire('touchend', [], [view.touch(0)]);
  view.fire('touchstart', [view.touch(100)], [], { closest: selector => selector === '#nodeWindowControls' ? view.controls : {} });
  view.fire('touchend', [], [view.touch(0)]);
  view.pageButtons.next.disabled = true;
  view.fire('touchstart', [view.touch(100)]); view.fire('touchend', [], [view.touch(0)]);
  view.pageButtons.next.disabled = false;
  view.fire('touchstart', [view.touch(100)]); view.controls.isConnected = false; view.fire('touchend', [], [view.touch(0)]);
  assert.equal(view.pageButtons.next.clicks, 0);
});

test('cancel, visibility changes and gesture toggle reset pending swipes', () => {
  const view = fixture(); const toggle = view.actions.children[0]; toggle.events.click();
  for (const action of [() => view.fire('touchcancel', []), () => view.documentListeners.get('visibilitychange').callback(), () => { toggle.events.click(); toggle.events.click(); }]) {
    view.fire('touchstart', [view.touch(100)]); action(); view.fire('touchend', [], [view.touch(0)]);
  }
  assert.equal(view.pageButtons.next.clicks, 0);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /#nodeWindowControls \{ touch-action: pan-y pinch-zoom; \}/);
});

test('mobile stylesheet omits unused status and source export selectors', () => {
  assert.doesNotMatch(css, /\.(?:mobile-nav-status|source-export-form)(?![\w-])/);
  assert.match(css, /\.source-sync-feedback, \.toolbar > \* \{ min-width: 0; \}/);
});

test('selected node actions become a safe-area-aware mobile bottom bar without duplicating controls', () => {
  assert.match(css, /main\.container \{ padding-bottom: calc\(78px \+ env\(safe-area-inset-bottom\)\); \}/);
  assert.match(css, /main\.container:has\(#page-nodes:not\(\[hidden\]\) #nodeBatch\[data-selected="true"\]\) \{ padding-bottom: calc\(90px \+ env\(safe-area-inset-bottom\) \+ min\(38dvh, 300px\)\); \}/);
  assert.match(css, /#nodeBatch\[data-selected="true"\] ~ #nodeList :focus-visible \{ scroll-margin-block-end: calc\(90px \+ env\(safe-area-inset-bottom\) \+ min\(38dvh, 300px\)\); \}/);
  const bar = css.match(/#nodeBatch\[data-selected="true"\] \{([^}]*)\}/)[1];
  for (const rule of ['position: fixed', 'bottom: calc(72px + env(safe-area-inset-bottom))', 'top: auto', 'max-height: min(38dvh, 300px)', 'overflow-y: auto']) assert.ok(bar.includes(rule));
  assert.match(css, /#nodeBatch\[data-selected="true"\] \{[^}]*padding: 10px max\(12px, env\(safe-area-inset-right\)\) 10px max\(12px, env\(safe-area-inset-left\)\)/);
  assert.match(css, /#nodeBatch\[data-selected="true"\] #selInfo \{ flex: 1 1 100%; \}/);
  assert.match(css, /padding: 10px max\(12px, env\(safe-area-inset-right\)\) 10px max\(12px, env\(safe-area-inset-left\)\)/);
  assert.match(css, /#nodeBatch\[data-selected="true"\] > :not\(\.mobile-batch-handle\) \{ box-sizing: border-box; min-width: 0; max-width: 100%; \}/);
  assert.match(css, /#nodeBatch\[data-selected="true"\] > button \{ flex: 1 1 132px; white-space: normal; overflow-wrap: anywhere; \}/);
  assert.match(css, /\.mobile-batch-handle:not\(\[hidden\]\) \{[^}]*touch-action: pan-x pinch-zoom/);
  assert.match(css, /\[data-collapsed="true"\] > :not\(\.mobile-batch-handle\) \{ display: none/);
});

test('selected mobile action bar constrains child widths at compact viewport breakpoints', () => {
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?#nodeBatch\[data-selected="true"\] \{[\s\S]*?inset-inline: 0;/);
  assert.match(css, /@media \(max-width: 380px\)[\s\S]*?#nodeBatch\[data-selected="true"\] > button \{ flex-basis: 100%; \}/);
  assert.doesNotMatch(css, /#nodeBatch\[data-selected="true"\][^{]*\{[^}]*min-width:\s*(?:[3-9]\d\d|\d{4,})px/);
});

test('selected mobile action handle toggles by click or vertical swipe, never by unrelated touch', () => {
  const view = fixture();
  const handle = view.batch.children[0];
  assert.equal(handle.hidden, true);
  view.select(true);
  assert.equal(handle.hidden, false);
  assert.equal(handle.attributes['aria-expanded'], 'true');
  view.document.activeElement = { type: 'checkbox', closest: () => ({}) };
  handle.events.click({ detail: 0 });
  assert.equal(handle.attributes['aria-expanded'], 'false');
  handle.events.click({ detail: 0 });
  assert.equal(handle.attributes['aria-expanded'], 'true');
  const swipe = (start, end) => {
    view.fire('touchstart', [view.touch(100, start)], [], handle);
    view.fire('touchend', [], [view.touch(100, end)], handle);
  };
  view.document.activeElement = { type: 'checkbox', closest: () => ({}) };
  swipe(0, 80);
  assert.equal(handle.attributes['aria-expanded'], 'false');
  view.fire('touchstart', [view.touch(100, 80)], [], handle);
  view.fire('touchend', [], [view.touch(100, 0)], handle);
  assert.equal(handle.attributes['aria-expanded'], 'true');
  handle.events.click({ detail: 1 });
  assert.equal(handle.attributes['aria-expanded'], 'true');
  swipe(10, 10);
  handle.events.click({ detail: 1 });
  assert.equal(handle.attributes['aria-expanded'], 'false');
  view.language('en'); view.sync();
  assert.match(handle.textContent, /swipe up/);
  assert.equal(view.document.activeElement, handle);
  assert.equal(view.documentListeners.get('touchstart').options.passive, true);
  assert.equal(view.documentListeners.get('touchend').options.passive, true);
});

test('Escape collapses the selected mobile action bar and keeps focus on its handle', () => {
  const view = fixture();
  const handle = view.batch.children[0];
  view.select(true);
  view.document.activeElement = handle;
  const event = { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; } };
  view.documentListeners.get('keydown').callback(event);
  assert.equal(event.prevented, true);
  assert.equal(handle.attributes['aria-expanded'], 'false');
  assert.equal(view.document.activeElement, handle);
  const unrelated = { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; } };
  view.document.activeElement = view.checkbox;
  view.documentListeners.get('keydown').callback(unrelated);
  assert.equal(unrelated.prevented, false);
});

test('returning to the handle after a drag suppresses the synthetic click but a new tap works', () => {
  const view = fixture();
  const handle = view.batch.children[0];
  view.select(true);
  for (const distance of [80, 5]) {
    view.fire('touchstart', [view.touch(100, 10)], [], handle);
    view.fire('touchmove', [view.touch(100, 10 + distance)], [], handle);
    view.fire('touchmove', [view.touch(100, 11)], [], handle);
    view.fire('touchend', [], [view.touch(100, 10)], handle);
    handle.events.click({ detail: 1 });
    assert.equal(handle.attributes['aria-expanded'], distance === 80 ? 'true' : 'false');
  }
});

test('cancelled batch-handle gestures do not suppress the next real click', () => {
  const view = fixture();
  const handle = view.batch.children[0];
  view.select(true);
  view.fire('touchstart', [view.touch(100, 10)], [], handle);
  view.fire('touchmove', [view.touch(100, 50)], [], handle);
  view.fire('touchcancel', [], [], handle);
  handle.events.click({ detail: 1 });
  assert.equal(handle.attributes['aria-expanded'], 'false');
});

test('batch handle ignores editing, multitouch, scrolling and modal states and resets selection focus', () => {
  const view = fixture();
  const handle = view.batch.children[0];
  view.select(true);
  const swipe = () => {
    view.fire('touchstart', [view.touch(100, 0)], [], handle);
    view.fire('touchend', [], [view.touch(100, 100)], handle);
  };
  view.dialogs.push({ isConnected: true }); swipe(); view.dialogs.length = 0;
  view.document.activeElement = { closest: () => ({}) }; swipe(); view.document.activeElement = null;
  view.fire('touchstart', [view.touch(100, 0), view.touch(100, 0, 2)], [], handle);
  view.fire('touchend', [], [view.touch(100, 100)], handle);
  view.fire('touchstart', [view.touch(100, 0)], [], handle);
  view.documentListeners.get('scroll').callback();
  view.fire('touchend', [], [view.touch(100, 100)], handle);
  handle.events.click({ detail: 1 });
  view.fire('touchstart', [view.touch(100, 0)], [], view.checkbox);
  view.fire('touchend', [], [view.touch(100, 100)], view.checkbox);
  assert.equal(handle.attributes['aria-expanded'], 'true');
  handle.events.click({ detail: 0 });
  view.document.activeElement = handle;
  view.select(false);
  assert.equal(handle.hidden, true);
  assert.equal(view.document.activeElement, view.checkbox);
  assert.equal(view.batch.dataset.collapsed, 'false');
});

test('modal and focused editing block gestures both before start and before completion', () => {
  const view = fixture(); view.actions.children[0].events.click();
  const swipe = () => { view.fire('touchstart', [view.touch(100)]); view.fire('touchend', [], [view.touch(0)]); };
  view.dialogs.push({ isConnected: true }); swipe();
  view.dialogs.length = 0;
  view.document.activeElement = { closest: () => ({}) }; swipe();
  view.document.activeElement = null;
  view.fire('touchstart', [view.touch(100)]);
  view.dialogs.push({ isConnected: true }); view.fire('touchend', [], [view.touch(0)]);
  assert.equal(view.pageButtons.next.clicks, 0);
  view.dialogs[0] = { closest: () => ({ hidden: true }) };
  swipe();
  assert.equal(view.pageButtons.next.clicks, 1);
});

test('alert dialogs block both pagination and batch-handle gestures', () => {
  const view = fixture();
  const handle = view.batch.children[0];
  view.select(true);
  view.actions.children[0].events.click();
  view.dialogs.push({ isConnected: true, closest: () => null, getClientRects: () => [1] });
  view.document.querySelectorAll = selector => selector.includes('[role="alertdialog"]') ? view.dialogs : [];
  view.fire('touchstart', [view.touch(100)], [], handle);
  view.fire('touchend', [], [view.touch(100, 100)], handle);
  view.fire('touchstart', [view.touch(100)]);
  view.fire('touchend', [], [view.touch(0)]);
  assert.equal(handle.attributes['aria-expanded'], 'true');
  assert.equal(view.pageButtons.next.clicks, 0);
});

test('pagination swipe ignores controls hidden from assistive technology', () => {
  const view = fixture(); view.actions.children[0].events.click();
  view.controls.ariaHidden = true;
  view.fire('touchstart', [view.touch(100)]); view.fire('touchend', [], [view.touch(0)]);
  assert.equal(view.pageButtons.next.clicks, 0);
});

test('scroll, page changes, focus and orientation cancel pending pagination without preventing default', () => {
  const view = fixture(); view.actions.children[0].events.click();
  const interruptions = [
    () => view.documentListeners.get('scroll').callback(),
    () => view.documentListeners.get('focusin').callback(),
    () => view.listeners.get('orientationchange')(),
    () => view.listeners.get('resize')(),
    () => view.listeners.get('blur')(),
    () => view.listeners.get('pagehide')(),
    view.cancel,
    () => { view.controls.textContent = 'Page 2 of 4'; },
  ];
  for (const interrupt of interruptions) {
    view.fire('touchstart', [view.touch(100)]); interrupt(); view.fire('touchend', [], [view.touch(0)]);
  }
  assert.equal(view.pageButtons.next.clicks, 0);
  assert.equal(view.documentListeners.get('scroll').options.passive, true);
  assert.equal(view.documentListeners.get('scroll').options.capture, true);
});

test('language synchronization localizes notices, gesture guidance and boundary feedback without requests', () => {
  const view = fixture({ onLine: false }); view.language('en'); view.sync();
  assert.match(view.banner.children[0].textContent, /device is offline/);
  assert.equal(view.banner.children[1].textContent, 'Dismiss notice');
  const toggle = view.actions.children[0];
  assert.equal(toggle.textContent, 'Page gestures: off');
  toggle.events.click();
  assert.equal(toggle.textContent, 'Page gestures: on');
  assert.match(view.actions.children[1].textContent, /Previous \/ Next/);
  view.pageButtons.next.disabled = true;
  view.fire('touchstart', [view.touch(100)]); view.fire('touchend', [], [view.touch(0)]);
  assert.match(view.actions.children[2].textContent, /page boundary/i);
  assert.equal(view.actions.children[2].attributes.role, 'status');
  assert.match(css, /orientation: landscape/);
  assert.match(css, /@media \(orientation: landscape\) and \(max-height: 480px\) \{\s*\.modal \{ max-height: calc\(100dvh - 16px - env\(safe-area-inset-top\) - env\(safe-area-inset-bottom\)\); \}/);
});
