import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
const app = read('app.js'), html = read('index.html'), loader = read('panel-deferred-assets.js');

test('sixteenth-block tools stay deferred and clear across session and role changes', () => {
  for (const [key, global, file] of [
    ['subTemplates', 'SubHubPanelSubTemplates', 'panel-sub-templates'],
    ['performanceBudget', 'SubHubPanelPerformanceBudget', 'panel-performance-budget'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.ok(app.includes(`register('${key}'`));
    assert.ok(!html.includes(`src="/${file}.js"`));
    assert.ok(!html.includes(`href="/${file}.css"`));
    assert.equal(app.split(`${global}?.clear()`).length - 1, 2);
  }
  assert.equal(app.split('SubHubNodeBatch?.clearUndo()').length - 1, 2);
});

test('template selection only changes a known export format and focuses the existing control', () => {
  let binding; const visits = [], control = { focus() { visits.push('focus'); } };
  const context = { state: {}, authEpoch: 4, isAdmin: () => true,
    EXPORT_FORMATS: { clash: {}, singbox: {}, base64: {} }, updateExportControls() { visits.push('controls'); },
    goto(page) { visits.push(page); }, $() { return control; },
    SubHubPanelDeferredAssets: { register(name, callback) { callback({}); } },
    SubHubPanelSubTemplates: { bind(value) { binding = value; }, mount() {} } };
  const start = app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('subTemplates'");
  const end = app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('batchExport'", start);
  runInNewContext(app.slice(start, end), context);
  assert.equal(binding.onChoose({ format: '__proto__' }), false);
  assert.deepEqual(visits, []);
  assert.equal(binding.onChoose({ format: 'singbox' }), true);
  assert.equal(context.state.exportTarget, 'singbox');
  assert.deepEqual(visits, ['controls', 'sub', 'focus']);
  context.isAdmin = () => false;
  assert.equal(binding.onChoose({ format: 'clash' }), false);
});
