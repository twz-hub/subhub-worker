import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('function applyTheme() {');
const end = app.indexOf("\ndocument.addEventListener('keydown'", start);
assert.ok(start >= 0 && end > start);

function fixture(preference) {
  const storage = new Map(preference === undefined ? [] : [['subhub_theme', preference]]);
  const classes = new Set();
  const buttons = ['btnTheme', 'btnAuthTheme'].map(id => ({
    id, innerHTML: '', actions: {},
    addEventListener(event, action) { this.actions[event] = action; },
  }));
  const actions = runInNewContext(`(() => {
    ${app.slice(start, end)}
    return { applyTheme };
  })()`, {
    localStorage: { getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value) },
    document: { body: { classList: { toggle(name, enabled) {
      if (enabled) classes.add(name); else classes.delete(name);
    } } } },
    $$: selector => {
      assert.equal(selector, '#btnTheme, #btnAuthTheme');
      return buttons;
    },
    iconHTML: name => `<svg>${name}</svg>`,
  });
  actions.applyTheme();
  return { buttons, storage, classes };
}

test('authentication and navigation theme buttons share the default preference', () => {
  const view = fixture();
  assert.equal(view.classes.has('light'), false);
  assert.ok(view.buttons.every(button => button.innerHTML === '<svg>moon</svg>'));
  assert.equal(view.storage.has('subhub_theme'), false);
});

for (const index of [0, 1]) {
  test(`theme button ${index} updates both icons and persists across initialization`, () => {
    const view = fixture('dark');
    view.storage.set('unrelated-setting', 'keep');
    view.buttons[index].actions.click();
    assert.equal(view.classes.has('light'), true);
    assert.ok(view.buttons.every(button => button.innerHTML === '<svg>sun</svg>'));
    assert.equal(view.storage.get('subhub_theme'), 'light');
    const reloaded = fixture(view.storage.get('subhub_theme'));
    assert.equal(reloaded.classes.has('light'), true);
    assert.ok(reloaded.buttons.every(button => button.innerHTML === '<svg>sun</svg>'));
    view.buttons[1 - index].actions.click();
    assert.equal(view.classes.has('light'), false);
    assert.ok(view.buttons.every(button => button.innerHTML === '<svg>moon</svg>'));
    assert.equal(view.storage.get('subhub_theme'), 'dark');
    assert.equal(view.storage.get('unrelated-setting'), 'keep');
  });
}
