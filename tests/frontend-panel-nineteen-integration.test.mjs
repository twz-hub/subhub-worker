import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = file => readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
const app = read('app.js'), loader = read('panel-deferred-assets.js'), html = read('index.html');

test('nineteenth-block modules are lazily mounted with current in-memory dependencies', () => {
  for (const [name, global, file] of [
    ['dashboardV2', 'SubHubPanelDashboardV2', 'panel-dashboard-v2'],
    ['nodeCompareV2', 'SubHubNodeCompareV2', 'node-compare-v2'],
    ['sharePage', 'SubHubPanelSharePageV2', 'panel-share-page-v2'],
    ['shortcutsV2', 'SubHubPanelShortcutsV2', 'panel-shortcuts-v2'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.match(app, new RegExp("register\\('" + name + "',[\\s\\S]{0,500}" + global + "\\?\\.bind"));
    assert.doesNotMatch(html, new RegExp(`<script[^>]+src="/${file}\\.js"`));
    assert.doesNotMatch(html, new RegExp(`<link[^>]+href="/${file}\\.css"`));
  }
  assert.match(app, /getNodes: \(\) => state\.nodes, getSubs: \(\) => state\.subs/);
  assert.match(app, /getSelected: \(\) => state\.selected/);
  assert.match(app, /copyText: value => copyText\(value\), downloadText: downloadPanelText/);
  assert.match(app, /getPreferences: \(\) => globalThis\.SubHubKeyboardShortcuts\?\.snapshot\?\.\(\)/);
  assert.match(app, /SubHubPanelDashboardV2\?\.clear\(\)/);
  assert.match(app, /SubHubNodeCompareV2\?\.clear\(\)/);
  assert.match(app, /SubHubPanelShortcutsV2\?\.clear\(\)/);
});
