import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/mobile-ux.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/mobile-ux.css', import.meta.url), 'utf8');

function fixture(options = {}) {
  const listeners = new Map();
  const networkListeners = new Map();
  const makeElement = () => ({ hidden: false, attributes: {}, dataset: {}, children: [], events: {}, textContent: '',
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); },
    addEventListener(name, callback) { this.events[name] = callback; } });
  let banner;
  const navigator = { onLine: true, ...options };
  if (navigator.connection) navigator.connection.addEventListener = (name, callback) => networkListeners.set(name, callback);
  runInNewContext(source, {
    document: { createElement: makeElement, body: { prepend(element) { banner = element; } } },
    navigator, window: { addEventListener: (name, callback) => listeners.set(name, callback) },
    fetch() { assert.fail('network notices must not fetch'); },
    setInterval() { assert.fail('network notices must not poll'); },
  });
  return { banner, navigator, listeners, networkListeners };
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
  assert.match(css, /\.node-actions \.icon-btn[^}]*min-height: 44px/s);
  assert.match(css, /\.icon-btn[^}]*width: 44px; height: 44px/s);
  assert.match(css, /summary:focus-visible[^}]*outline: 2px/s);
  assert.match(css, /\.toolbar-batch \{ position: static; flex-wrap: wrap; \}/);
  assert.match(css, /@media \(max-width: 380px\)/);
  assert.doesNotMatch(css, /body[^}]*overflow-x:\s*hidden/s);
});
