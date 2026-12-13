import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

test('seventh block preserves static copy capture and module dependency order', () => {
  const position = file => html.indexOf(`src="/${file}.js"`);
  assert.ok(position('panel-business-copy') < position('panel-i18n'));
  for (const file of ['command-palette', 'node-compare']) {
    assert.ok(position(file) >= 0 && position(file) < position('app'));
    assert.ok(html.includes(`href="/${file}.css"`));
  }
  assert.equal(position('health-trends-api'), -1);
  assert.ok(html.includes('id="healthTrendsLoad"'));
  assert.ok(app.includes("SubHubPanelDeferredAssets?.register('healthTrends'"));
});

test('new modules are cleared on authentication loss and read-only trends are never auto-refreshed', () => {
  const cleanup = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
  for (const name of ['SubHubHealthTrends', 'SubHubCommandPalette', 'SubHubNodeCompare']) assert.ok(cleanup.includes(`${name}?.clear()`));
  assert.ok(app.includes('SubHubHealthTrends?.sync()'));
  assert.ok(!app.includes('SubHubHealthTrends?.refresh('));
  assert.ok(app.includes('SubHubCommandPalette?.isOpen()'));
  assert.ok(app.includes('SubHubNodeCompare?.update()'));
  assert.ok(app.includes('SubHubI18n?.translateQuality(rawQuality)'));
});
