import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');

test('very narrow node workspaces stack filters and saved views into readable columns', () => {
  const breakpoint = css.lastIndexOf('@media (max-width: 380px)');
  const tabletRules = css.lastIndexOf('@media (max-width: 700px)');
  assert.ok(breakpoint >= 0);
  assert.ok(tabletRules >= 0 && breakpoint > tabletRules, 'narrow-screen overrides must follow tablet grid rules');
  const rules = css.slice(breakpoint, css.indexOf('\n}', breakpoint) + 2);
  assert.match(rules, /\.node-filters, \.node-saved-views \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(rules, /\.node-filter-footer \{ grid-column: 1; \}/);
});
