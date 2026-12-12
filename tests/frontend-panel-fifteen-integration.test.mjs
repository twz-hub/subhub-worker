import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
const app = read('app.js'), html = read('index.html'), loader = read('panel-deferred-assets.js');

test('fifteenth-block optional tools load explicitly and clear with authentication and role', () => {
  for (const [name, global, file] of [
    ['subCalendar', 'SubHubPanelSubCalendar', 'panel-sub-calendar'],
    ['batchExport', 'SubHubPanelBatchExport', 'panel-batch-export'],
    ['themeEditor', 'SubHubPanelThemeEditor', 'panel-theme-editor'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.ok(app.includes(`register('${name}'`));
    assert.ok(!html.includes(`src="/${file}.js"`));
    assert.ok(!html.includes(`href="/${file}.css"`));
    assert.equal(app.split(`${global}?.clear()`).length - 1, 2);
  }
});

test('batch export downloads only the exact selected CSV through the existing safe serializer', () => {
  let binding, exported = [];
  const selected = ['node-a', 'node-b'];
  const context = { state: { nodes: [], selected: new Set(selected) }, authEpoch: 3, isAdmin: () => true,
    SubHubPanelDeferredAssets: { register(name, callback) { callback({}); } },
    SubHubPanelBatchExport: { bind(value) { binding = value; }, mount() {} },
    SubHubNodeBatch: { selectedIds: () => selected,
      toCsv(ids) { exported.push([...ids]); return 'safe-csv'; },
      downloadCsv(csv, count) { exported.push([csv, count]); return true; } } };
  const start = app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('batchExport'");
  const end = app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('themeEditor'", start);
  runInNewContext(app.slice(start, end), context);
  assert.equal(binding.onExport({ format: 'clash', ids: selected }), false);
  assert.equal(binding.onExport({ format: 'csv', ids: ['node-a'] }), false);
  assert.equal(binding.onExport({ format: 'csv', ids: ['node-a', 'node-a'] }), false);
  assert.deepEqual(exported, []);
  assert.equal(binding.onExport({ format: 'csv', ids: selected }), true);
  assert.deepEqual(exported, [selected, ['safe-csv', 2]]);
  context.isAdmin = () => false;
  assert.equal(binding.onExport({ format: 'csv', ids: selected }), false);
});

test('navigation cancels touch gestures and updates accessibility without triggering synthetic actions', () => {
  const navigate = app.slice(app.indexOf('function goto('), app.indexOf('function navigateFromLocation('));
  assert.match(navigate, /SubHubMobileUX\?\.cancel\(\)/);
  assert.match(navigate, /SubHubPanelAccessibility\?\.update\(\)/);
  assert.ok(html.indexOf('src="/panel-accessibility.js"') < html.indexOf('src="/app.js"'));
  assert.match(app, /SubHubPanelAccessibility\?\.bind\(\{ getPage: \(\) => state.page/);
});
