import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const script = readFileSync(new URL('../static/health-trends-api.js', import.meta.url), 'utf8');
const style = readFileSync(new URL('../static/health-trends-api.css', import.meta.url), 'utf8');

test('health trend chart points expose keyboard and pointer detail interaction', () => {
  assert.match(script, /function attachPointInteraction\(svg, points, metric\)/);
  assert.match(script, /circle\.addEventListener\('focus'/);
  assert.match(script, /circle\.addEventListener\('mouseenter'/);
  assert.match(script, /event\.key === 'Enter' \|\| event\.key === ' '/);
  assert.match(script, /health-trends-point-hint/);
});

test('selected trend points have a visible focus-compatible state', () => {
  assert.match(style, /health-trends-content circle\.is-selected/);
  assert.match(style, /health-trends-point-hint/);
});
