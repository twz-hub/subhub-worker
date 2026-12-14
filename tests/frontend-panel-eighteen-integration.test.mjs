import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const app = read('static/app.js');
const index = read('static/index.html');
const loader = read('static/panel-deferred-assets.js');

test('health trends remain explicitly deferred and no endpoint is requested before activation', () => {
  assert.match(index, /id="healthTrendsLoad"/);
  assert.doesNotMatch(index, /<script[^>]+src="\/health-trends-api\.js"/);
  assert.doesNotMatch(index, /<link[^>]+href="\/health-trends-api\.css"/);
  assert.match(loader, /healthTrends:\s*\{[^}]*script:\s*'health-trends-api'/);
  assert.match(app, /register\('healthTrends',[\s\S]{0,300}getNodes:\s*\(\)\s*=>\s*state\.nodes/);
});

test('import enhancements load only from explicit import actions and retain the existing API contract', () => {
  assert.match(app, /load\('link', '\/import-preview-v2\.css'/);
  assert.match(app, /load\('script', '\/import-preview-v2\.js'/);
  assert.doesNotMatch(index, /<script[^>]+src="\/import-preview-v2\.js"/);
  assert.doesNotMatch(index, /<link[^>]+href="\/import-preview-v2\.css"/);
  assert.equal((app.match(/await loadImportPreviewEnhancements\(\)/g) || []).length, 3);
  assert.match(app, /\/api\/nodes\/preview-import/);
  assert.match(app, /SubHubImportPreviewV2\.render\(list, d/);
  assert.match(app, /预览仅提供更名或删除差异|不提供更名或删除差异/);
});

test('the shared panel component library stays a bounded text-only helper', () => {
  const source = read('static/panel-components.js');
  assert.match(source, /new Set\(\['article', 'button', 'div', 'h3', 'p', 'section', 'span', 'strong'\]\)/);
  assert.match(source, /const limit = 12/);
  assert.match(source, /node\.textContent = asText\(value\)/);
  assert.doesNotMatch(source, /innerHTML|fetch\(|localStorage/);
});
