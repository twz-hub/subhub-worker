import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

test('wizard targets navigate once, select the intended panel and focus without submitting', () => {
  const calls = [], focused = [];
  const context = { isAdmin: () => true, goto: page => calls.push(['goto', page]),
    setSettingsCategory: category => calls.push(['category', category]),
    activateImportMode: tab => calls.push(['tab', tab.id]),
    $: selector => ({ id: selector, focus() { focused.push(selector); } }),
  };
  const source = app.slice(app.indexOf('function openDataWizardTarget('), app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('dataWizard'"));
  runInNewContext(source, context);
  assert.equal(context.openDataWizardTarget('file'), true);
  assert.deepEqual(calls, [['goto', 'import'], ['tab', '#importTabFile']]);
  assert.deepEqual(focused, ['#btnImportFile']);
  calls.length = 0;
  assert.equal(context.openDataWizardTarget('backup'), true);
  assert.deepEqual(calls, [['goto', 'settings'], ['category', 'data']]);
  assert.equal(focused.at(-1), '#btnManageBackups');
  calls.length = 0;
  assert.equal(context.openDataWizardTarget('arbitrary'), false);
  assert.deepEqual(calls, []);
  context.isAdmin = () => false;
  assert.equal(context.openDataWizardTarget('paste'), false);
  assert.deepEqual(calls, []);
});

test('wizard is deferred and session-cleared, shortcut settings share the settings center', () => {
  assert.ok(html.includes('id="panelDataWizardLoad"'));
  assert.ok(!html.includes('src="/panel-data-wizard.js"'));
  assert.ok(app.includes("SubHubKeyboardShortcuts?.mountSettings?.($('#panelShortcutSettingsMount'))"));
  const auth = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
  assert.ok(auth.includes('SubHubPanelDataWizard?.clear()'));
  const start = app.indexOf('function applyRole()');
  const role = app.slice(start, start + 2000);
  assert.ok(role.includes('SubHubPanelDataWizard?.update()'));
});
