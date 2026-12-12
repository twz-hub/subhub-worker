import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-preferences.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-preferences.css', import.meta.url), 'utf8');

function fixture(values = new Map(), blocked = false) {
  const listeners = new Map();
  const makeElement = () => ({ children: [], attributes: {}, value: '', textContent: '', events: {}, parentNode: null,
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    append(...children) { for (const child of children) this.appendChild(child); },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(key, handler) { this.events[key] = handler; },
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; },
  });
  const buttons = [makeElement(), makeElement()];
  const classes = new Set();
  const body = { dataset: {}, classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); } } };
  const document = { body, documentElement: { style: {} }, querySelectorAll: () => buttons, createElement: makeElement };
  const window = { addEventListener(key, handler) { listeners.set(key, handler); } };
  const localStorage = {
    getItem(key) { if (blocked) throw new Error('blocked'); return values.get(key); },
    setItem(key, value) { if (blocked) throw new Error('blocked'); values.set(key, value); },
  };
  runInNewContext(source, { window, document, localStorage });
  const api = window.SubHubPanelPreferences;
  api.bind({ iconHTML: name => name });
  const parent = makeElement();
  const root = api.mount(parent);
  return { api, body, classes, buttons, root, parent, values, listeners };
}

test('preferences reuse the existing theme key and persist density without storing account data', () => {
  const values = new Map([['subhub_theme', 'light'], ['subhub_density', 'compact']]);
  const view = fixture(values);
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.body.dataset.density, 'compact');
  assert.equal(view.buttons[0].textContent, '');
  assert.equal(view.buttons[0].innerHTML, 'sun');
  assert.equal(view.buttons[0].attributes['aria-label'], '切换为深色主题');
  view.api.toggleTheme();
  view.api.setDensity('comfortable');
  assert.equal(values.get('subhub_theme'), 'dark');
  assert.equal(values.get('subhub_density'), 'comfortable');
  const restored = fixture(values);
  assert.equal(restored.classes.has('light'), false);
  assert.equal(restored.body.dataset.density, 'comfortable');
});

test('unavailable storage keeps theme and density usable for the current page', () => {
  const view = fixture(new Map(), true);
  view.api.setTheme('light');
  view.api.setDensity('compact');
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.body.dataset.density, 'compact');
  assert.match(view.root.children[2].textContent, /无法保存/);
  assert.equal(view.api.setTheme('injected'), false);
  assert.equal(view.api.setDensity('tiny'), false);
});

test('external preference changes update controls and invalid persisted values use safe defaults', () => {
  const values = new Map([['subhub_theme', '<img>'], ['subhub_density', 'smallest']]);
  const view = fixture(values);
  assert.equal(view.body.dataset.density, 'comfortable');
  values.set('subhub_theme', 'light');
  values.set('subhub_density', 'compact');
  view.listeners.get('storage')({ key: 'subhub_theme' });
  assert.equal(view.classes.has('light'), true);
  assert.equal(view.root.children[1].children[0].children[1].value, 'light');
  assert.equal(view.body.dataset.density, 'compact');
  view.values.clear();
  view.listeners.get('storage')({ key: null });
  assert.equal(view.classes.has('light'), false);
  assert.equal(view.body.dataset.density, 'comfortable');
});

test('the module mounts into a caller-selected settings location without duplicating controls', () => {
  const view = fixture();
  const previous = view.root;
  const next = view.api.mount(view.parent);
  assert.notEqual(previous, next);
  assert.equal(view.parent.children.length, 1);
  assert.equal(next.children[0].textContent, '外观与列表密度');
});

test('density styling preserves 44px touch controls and labeled preference controls', () => {
  const view = fixture();
  assert.equal(view.root.attributes['aria-labelledby'], 'panelPreferencesTitle');
  assert.equal(view.root.children[2].attributes['aria-live'], 'polite');
  assert.match(css, /body\[data-density\] \.node-check \{ min-height: 44px; min-width: 44px; \}/);
  assert.match(css, /select \{ min-height: 44px/);
});
