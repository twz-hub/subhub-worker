import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
const app = read('app.js'), html = read('index.html'), loader = read('panel-deferred-assets.js');

test('share summary stays explicitly deferred and clears across authorization boundaries', () => {
  assert.match(loader, /sharePage:\s*\{ mount: 'panelSharePageMount', button: 'panelSharePageLoad', label: '[^']+', script: 'panel-share-page-v2', style: 'panel-share-page-v2' \}/);
  assert.match(html, /id="panelSharePageLoad"[^>]+aria-controls="panelSharePageMount"/);
  assert.doesNotMatch(html, /(?:src|href)="\/panel-share-page(?:-v2)?\.(?:js|css)"/);
  const logout = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
  const role = app.slice(app.indexOf('function applyRole('), app.indexOf('function renderMe('));
  assert.match(logout, /SubHubPanelSharePageV2\?\.clear\(\)/);
  assert.match(role, /SubHubPanelSharePageV2\?\.clear\(\)/);

  let registered, binding, mounted;
  const parent = { id: 'panelSharePageMount' };
  const state = { subs: [{ id: 'source-a' }] };
  let epoch = 3, admin = true;
  const module = { bind(value) { binding = value; }, mount(target) { mounted = target; } };
  const copyText = () => true, downloadPanelText = () => true;
  const context = { state, authEpoch: epoch, isAdmin: () => admin, copyText, downloadPanelText,
    SubHubPanelDeferredAssets: { register(name, callback, guard) { registered = { name, callback, guard }; } },
    SubHubPanelSharePageV2: module };
  const start = app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('sharePage'");
  const end = app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('dashboardV2'", start);
  runInNewContext(app.slice(start, end), context);
  assert.equal(registered.name, 'sharePage');
  assert.equal(registered.guard.authorized(), true);
  assert.equal(registered.guard.epoch(), 3);
  registered.callback(parent);
  assert.equal(mounted, parent);
  assert.equal(binding.authorized(), true);
  assert.equal(binding.epoch(), 3);
  assert.equal(binding.getSubs(), state.subs);
  assert.notEqual(binding.copyText, copyText);
  assert.equal(binding.copyText('snapshot'), true);
  assert.equal(binding.downloadText, downloadPanelText);
  state.subs = [{ id: 'source-b' }];
  assert.equal(binding.getSubs(), state.subs);
  admin = false; epoch++; context.authEpoch = epoch;
  assert.equal(binding.authorized(), false);
  assert.equal(binding.epoch(), 4);
});

test('quality explanation is produced from the pure scorer and escaped before HTML insertion', () => {
  const start = app.indexOf('function renderNodeRow(n) {');
  const end = app.indexOf('function renderNodeRows(nodes) {', start);
  assert.notEqual(start, -1); assert.notEqual(end, -1);
  const renderer = app.slice(start, end);
  const quality = read('node-quality.js');
  assert.match(renderer, /SubHubNodeQuality\.presentQuality\(rawQuality, qualityLanguage\)/);
  assert.match(renderer, /qualityDetails/);
  assert.match(renderer, /esc\(qualityDetails\)/);
  assert.match(renderer, /Recent TCP evidence only/);
  assert.match(renderer, /基于近期 TCP 测活/);
  assert.match(quality, /const explanation = explainQuality\(result, language\)/);
  assert.match(quality, /explanation\.evidence\.maximumSamples/);
  assert.match(quality, /explanation\.calculation\?\.note/);
  assert.match(quality, /explanation\.evidence\.skipped/);
  assert.match(quality, /'Samples unknown'/);
  assert.match(quality, /' valid TCP samples'/);
  assert.match(quality, /english \? ': '/);
});

test('layout preset and shortcut recording remain local settings, without a new global recorder route', () => {
  const roleStart = app.indexOf('function applyRole(');
  const roleEnd = app.indexOf('function renderMe(', roleStart);
  const role = app.slice(roleStart, roleEnd);
  assert.match(role, /SubHubPanelLayout\?\.mount\(\$\('#panelLayoutMount'\)\)/);
  assert.match(role, /SubHubPanelLayout\?\.clear\(\)/);
  assert.ok(html.includes('id="panelLayoutMount"'));
  assert.match(app, /SubHubKeyboardShortcuts\?\.mountSettings\?\.\(\$\('#panelShortcutSettingsMount'\)\)/);
  const shortcuts = read('keyboard-shortcuts.js');
  assert.match(shortcuts, /recordButtons\[action\]/);
  assert.match(shortcuts, /document\.addEventListener\('keydown', keydown\)/);
  assert.match(shortcuts, /event\.target !== recording\.button/);
  assert.match(shortcuts, /editing\(event\.target\)/);
  assert.match(shortcuts, /点击“应用快捷键”保存|Select Apply shortcuts to save/);
  assert.doesNotMatch(shortcuts, /window\.addEventListener\(['"]keydown['"]\s*,\s*record/);
});
