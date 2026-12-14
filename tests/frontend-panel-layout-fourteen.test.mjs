import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');

test('administrator overview cards use two columns on narrow screens after desktop grid overrides', () => {
  const desktopGrid = css.indexOf('.stat-grid { grid-template-columns: repeat(6, minmax(0, 1fr))');
  const narrowGrid = css.lastIndexOf('@media (max-width: 560px)');
  assert.ok(narrowGrid > desktopGrid);
  assert.match(css.slice(narrowGrid), /\.stat-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
});

test('personal overview keeps its three-card row on narrow screens', () => {
  assert.match(css, /body\.role-user \.stat-grid \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
});
