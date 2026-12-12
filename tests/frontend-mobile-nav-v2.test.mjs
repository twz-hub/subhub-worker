import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../static/mobile-ux.css', import.meta.url), 'utf8');
const baseCss = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

test('mobile navigation uses safe areas, clearer active selection and visible focus', () => {
  assert.match(css, /safe-area-inset-left/);
  assert.match(css, /safe-area-inset-right/);
  assert.match(css, /\.nav-item:focus-visible[^}]*outline: 3px/s);
  assert.match(css, /\.nav-item, \.nav-item\.active[^}]*min-height: 48px/s);
  assert.match(baseCss, /\.nav-item\.active/);
  assert.match(app, /setAttribute\('aria-current', 'page'\)/);
});

test('narrow navigation wraps labels and retains separate user-role layout', () => {
  assert.match(css, /\.nav-item \.nav-label \{ display: block; max-width: 100%; line-height: 1\.15; text-align: center; \}/);
  assert.match(css, /body\.role-user \.nav \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /@media \(max-width: 380px\)/);
});
