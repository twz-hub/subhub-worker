import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../static/mobile-ux.js', import.meta.url), 'utf8');
function gestureApi() {
  const context = { console, globalThis: {}, document: undefined };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: 'mobile-ux.js' });
  return context.SubHubMobileGesture;
}

test('mobile swipe geometry accepts intentional horizontal gestures only', () => {
  const api = gestureApi();
  assert.equal(api.direction(-60, 0, 100), 'next');
  assert.equal(api.direction(80, 10, 999), 'previous');
  for (const [x, y, elapsed] of [[-59, 0, 100], [-100, 31, 100], [-100, 60, 100], [-100, 0, 1001], [NaN, 0, 10]]) {
    assert.equal(api.direction(x, y, elapsed), null, `${x}/${y}/${elapsed}`);
  }
});

test('gesture start is restricted to the pagination explanation and honours blockers', () => {
  const api = gestureApi();
  const status = { closest: selector => selector === '.node-window-status' ? status : null };
  const button = { closest: () => null };
  assert.equal(api.startAllowed(status, true, false), true);
  assert.equal(api.startAllowed(status, false, false), false);
  assert.equal(api.startAllowed(status, true, true), false);
  assert.equal(api.startAllowed(button, true, false), false);
  assert.equal(api.startAllowed(null, true, false), false);
});

test('mobile navigation keeps a single roving tab stop and safe-area affordance', () => {
  const js = source;
  const css = fs.readFileSync(new URL('../static/mobile-ux.css', import.meta.url), 'utf8');
  assert.match(js, /setAttribute\?\.\('aria-orientation', 'horizontal'\)/);
  assert.match(js, /setAttribute\('tabindex', item === button \? '0' : '-1'\)/);
  assert.match(js, /Only the explanatory status line starts a page swipe/);
  assert.match(css, /padding-bottom: env\(safe-area-inset-bottom\)/);
  assert.match(css, /color-scheme: light/);
  assert.match(css, /data-panel-contrast="high"/);
});
