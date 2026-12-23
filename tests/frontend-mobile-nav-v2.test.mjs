import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const css = readFileSync(new URL('../static/mobile-ux.css', import.meta.url), 'utf8');
const baseCss = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

test('mobile navigation uses safe areas, clearer active selection and visible focus', () => {
  assert.match(css, /safe-area-inset-left/);
  assert.match(css, /safe-area-inset-right/);
  assert.match(css, /\.nav-item:focus-visible[^}]*outline: 3px/s);
  assert.doesNotMatch(css, /\.nav\.mobile-bottom-nav \.nav-item\[tabindex="-1"\]\s*\{\s*outline:\s*none;/);
  assert.match(css, /\.nav-item, \.nav-item\.active[^}]*min-height: 48px/s);
  assert.match(baseCss, /\.nav-item\.active/);
  assert.match(app, /setAttribute\('aria-current', 'page'\)/);
});

test('narrow navigation wraps labels and retains separate user-role layout', () => {
  assert.match(css, /\.nav-item \.nav-label \{ display: block; max-width: 100%; line-height: 1\.15; text-align: center; \}/);
  assert.match(css, /body\.role-user \.nav \{ grid-template-columns: repeat\(5, minmax\(0, 1fr\)\); \}/);
  assert.doesNotMatch(css, /body\.role-user \.nav \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /@media \(max-width: 380px\)/);
});

test('narrow navigation wraps arrow focus without activating routes', () => {
  const source = readFileSync(new URL('../static/mobile-ux.js', import.meta.url), 'utf8');
  const listeners = {};
  const buttons = Array.from({ length: 6 }, (_, index) => ({ hidden: index === 1, disabled: false, isConnected: true, attributes: {}, active: false,
    classList: { contains(name) { return name === 'active' && this.owner.active; } }, setAttribute(name, value) { this.attributes[name] = value; },
    getClientRects() { return index === 4 ? [] : [{}]; },
    closest(selector) { return index === 5 && selector.includes('[inert]') ? {} : null; },
    focus() { document.activeElement = this; } }));
  const nav = { addEventListener: (name, handler) => { listeners[name] = handler; }, querySelectorAll: () => buttons.filter(button => !button.hidden && !button.disabled) };
  nav.setAttribute = (name, value) => { nav[name] = value; };
  buttons.forEach(button => { button.classList.owner = button; });
  const document = { activeElement: buttons[0], body: { prepend() {} }, createElement: () => ({ hidden: false, dataset: {}, append() {}, setAttribute() {}, addEventListener() {} }),
    querySelector: selector => selector === '#nav' ? nav : null, addEventListener() {} };
  const window = { innerWidth: 400, addEventListener() {} };
  runInNewContext(source, { document, window, navigator: { onLine: true }, SubHubI18n: { getLang: () => 'en' } });
  const event = key => ({ key, prevented: false, preventDefault() { this.prevented = true; } });
  let action = event('ArrowRight'); listeners.keydown(action);
  assert.equal(action.prevented, true); assert.equal(document.activeElement === buttons[2], true);
  action = event('ArrowRight'); listeners.keydown(action);
  assert.equal(document.activeElement === buttons[3], true);
  action = event('ArrowRight'); listeners.keydown(action);
  assert.equal(document.activeElement === buttons[0], true);
  action = event('End'); listeners.keydown(action);
  assert.equal(action.prevented, true); assert.equal(document.activeElement, buttons[3]);
  action = event('Home'); listeners.keydown(action);
  assert.equal(action.prevented, true); assert.equal(document.activeElement, buttons[0]);
  for (const unavailable of [buttons[4], buttons[5]]) {
    document.activeElement = unavailable;
    action = event('ArrowRight'); listeners.keydown(action);
    assert.equal(action.prevented, false);
    assert.equal(document.activeElement, unavailable);
  }
  document.activeElement = buttons[0];
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
    action = { ...event('End'), ...extra }; listeners.keydown(action);
    assert.equal(action.prevented, false);
    assert.equal(document.activeElement, buttons[0]);
  }
});

test('narrow navigation synchronization retains only the available focused tab without stealing focus', () => {
  const source = readFileSync(new URL('../static/mobile-ux.js', import.meta.url), 'utf8');
  const listeners = {}, windowListeners = {};
  let mutation;
  const buttons = Array.from({ length: 4 }, (_, index) => ({
    active: index === 0, hidden: false, disabled: false, isConnected: true, visible: true, blocked: false,
    attributes: {}, focusCalls: 0,
    classList: { contains(name) { return name === 'active' && this.owner.active; } },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    getClientRects() { return this.visible ? [{}] : []; },
    closest() { return this.blocked ? {} : null; },
    focus() { this.focusCalls++; document.activeElement = this; },
  }));
  buttons.forEach(button => { button.classList.owner = button; });
  const nav = { addEventListener: (name, value) => { listeners[name] = value; }, setAttribute() {},
    querySelectorAll: selector => selector.includes(':not') ? buttons.filter(button => !button.hidden && !button.disabled) : buttons };
  const document = { activeElement: buttons[0], body: { prepend() {} },
    createElement: () => ({ hidden: false, dataset: {}, append() {}, setAttribute() {}, addEventListener() {} }),
    querySelector: selector => selector === '#nav' ? nav : null, addEventListener() {} };
  const window = { innerWidth: 400, addEventListener: (name, value) => { windowListeners[name] = value; } };
  class Observer { constructor(callback) { mutation = callback; } observe() {} }
  runInNewContext(source, { document, window, MutationObserver: Observer,
    navigator: { onLine: true }, SubHubI18n: { getLang: () => 'en' } });

  listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(document.activeElement, buttons[1]);
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', '0', '-1', '-1']);
  window.innerWidth = 500;
  windowListeners.resize();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', '0', '-1', '-1']);
  buttons[0].active = false;
  buttons[2].active = true;
  mutation();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', '0', '-1', '-1']);
  assert.equal(document.activeElement, buttons[1]);
  assert.equal(buttons[1].focusCalls, 1);

  const external = {};
  document.activeElement = external;
  mutation();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', '-1', '0', '-1']);
  assert.equal(document.activeElement, external);

  for (const [attribute, unavailable] of [['hidden', true], ['disabled', true], ['isConnected', false], ['visible', false], ['blocked', true]]) {
    document.activeElement = buttons[1];
    mutation();
    assert.equal(buttons[1].attributes.tabindex, '0');
    const available = buttons[1][attribute];
    buttons[1][attribute] = unavailable;
    mutation();
    assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', undefined, '0', '-1']);
    assert.equal(document.activeElement, buttons[1]);
    assert.equal(buttons[1].focusCalls, 1);
    buttons[1][attribute] = available;
  }

  document.activeElement = external;
  buttons[2].active = false;
  windowListeners.resize();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['0', '-1', '-1', '-1']);
  assert.equal(document.activeElement, external);
  window.innerWidth = 1024;
  windowListeners.resize();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), [undefined, undefined, undefined, undefined]);
  assert.equal(document.activeElement, external);
});

test('desktop navigation leaves arrow key behavior to the browser', () => {
  const source = readFileSync(new URL('../static/mobile-ux.js', import.meta.url), 'utf8');
  const listeners = {}, windowListeners = {};
  let mutation;
  const buttons = Array.from({ length: 4 }, (_, index) => ({
    active: index === 0,
    hidden: false,
    disabled: false,
    isConnected: true,
    attributes: {},
    focusCalls: 0,
    classList: { contains(name) { return name === 'active' && this.owner.active; } },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    getClientRects() { return [{}]; },
    closest() { return null; },
    focus() { this.focusCalls++; document.activeElement = this; },
  }));
  buttons.forEach(button => { button.classList.owner = button; });
  const nav = { addEventListener: (name, value) => { listeners[name] = value; }, querySelectorAll: () => buttons, setAttribute() {} };
  const document = { body: { prepend() {} }, createElement: () => ({ hidden: false, dataset: {}, append() {}, setAttribute() {}, addEventListener() {} }),
    querySelector: selector => selector === '#nav' ? nav : null, addEventListener() {} };
  const window = { innerWidth: 1024, addEventListener: (name, value) => { windowListeners[name] = value; } };
  class Observer { constructor(callback) { mutation = callback; } observe() {} }
  runInNewContext(source, { document, window, MutationObserver: Observer,
    navigator: { onLine: true }, SubHubI18n: { getLang: () => 'zh-CN' } });

  assert.deepEqual(buttons.map(button => button.attributes.tabindex), [undefined, undefined, undefined, undefined]);
  listeners.click({ target: { closest: () => buttons[2] } });
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), [undefined, undefined, undefined, undefined]);
  assert.equal(buttons[2].focusCalls, 0);
  buttons[0].active = false;
  buttons[2].active = true;
  mutation();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), [undefined, undefined, undefined, undefined]);
  let prevented = false;
  listeners.keydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);

  window.innerWidth = 400;
  windowListeners.resize();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', '-1', '0', '-1']);
  document.activeElement = buttons[2];
  prevented = false;
  listeners.keydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(document.activeElement, buttons[3]);
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), ['-1', '-1', '-1', '0']);

  window.innerWidth = 1024;
  windowListeners.resize();
  assert.deepEqual(buttons.map(button => button.attributes.tabindex), [undefined, undefined, undefined, undefined]);
});
