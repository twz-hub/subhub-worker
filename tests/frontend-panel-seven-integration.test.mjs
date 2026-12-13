import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

test('seventh block preserves static copy capture and module dependency order', () => {
  const position = file => html.indexOf(`src="/${file}.js"`);
  assert.ok(position('panel-business-copy') < position('panel-i18n'));
  for (const file of ['command-palette', 'node-compare']) {
    assert.ok(position(file) >= 0 && position(file) < position('app'));
  }
  assert.ok(html.includes('href="/command-palette.css"'));
  assert.equal(position('health-trends-api'), -1);
  assert.ok(html.includes('id="healthTrendsLoad"'));
  assert.ok(app.includes("SubHubPanelDeferredAssets?.register('healthTrends'"));
});

test('node navigation loads batch and comparison styles once and retries failed styles on re-entry', () => {
  assert.doesNotMatch(html, /href="\/node-(?:batch|compare)\.css"/);
  const links = new Map(), requests = [];
  const document = {
    querySelector: selector => links.get(selector),
    createElement: tag => ({ tag, remove() { links.delete(`link[href="${this.href}"]`); } }),
    head: { appendChild(link) {
      assert.equal(link.tag, 'link');
      assert.equal(link.rel, 'stylesheet');
      requests.push(link.href);
      links.set(`link[href="${link.href}"]`, link);
    } },
  };
  const context = { document, state: { me: { authenticated: true } }, isAdmin: () => true, $$: () => [],
    window: { scrollTo() {} }, location: {}, history: { pushState() {} }, loadNodes() {}, refreshSummary() {} };
  runInNewContext(app.slice(app.indexOf('const VALID_PAGES'), app.indexOf('function navigateFromLocation(')), context);
  context.goto('dashboard');
  assert.deepEqual(requests, []);
  context.goto('nodes');
  context.goto('nodes');
  assert.deepEqual(requests, ['/node-batch.css', '/node-compare.css']);
  links.get('link[href="/node-compare.css"]').onerror();
  context.goto('nodes');
  assert.deepEqual(requests, ['/node-batch.css', '/node-compare.css', '/node-compare.css']);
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
