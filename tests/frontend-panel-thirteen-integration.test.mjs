import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
const app = read('app.js'), html = read('index.html'), loader = read('panel-deferred-assets.js');

test('thirteenth-block tools are deferred with lifecycle cleanup and no eager assets', () => {
  for (const [name, global, file] of [
    ['nodeFavorites', 'SubHubNodeFavorites', 'node-favorites'],
    ['syncTimeline', 'SubHubPanelSyncTimeline', 'panel-sync-timeline'],
    ['chartPng', 'SubHubPanelChartPng', 'panel-chart-png'],
    ['batchSpeed', 'SubHubPanelBatchSpeed', 'panel-batch-speed'],
    ['shareCard', 'SubHubPanelShareCard', 'panel-share-card'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.ok(app.includes(`register('${name}'`));
    assert.ok(!html.includes(`src="/${file}.js"`));
    assert.ok(!html.includes(`href="/${file}.css"`));
    assert.ok(app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible(')).includes(`${global}?.clear()`));
  }
});

test('account switching hands off to existing logout, navigation macros dispatch only fixed pages', () => {
  const controls = new Map(), visited = [], bindings = {};
  const control = id => {
    if (!controls.has(id)) controls.set(id, { value: 'previous', click() { visited.push(id); }, focus() { visited.push('focus:' + id); } });
    return controls.get(id);
  };
  const context = { state: { me: { authenticated: true } }, authEpoch: 9, isAdmin: () => true,
    $: control, goto: page => visited.push(page),
    SubHubPanelAccountSwitch: { bind(value) { bindings.account = value; } },
    SubHubPanelLayout: { bind() {} },
    SubHubPanelKeyboardMacros: { bind(value) { bindings.macros = value; } },
  };
  runInNewContext(app.slice(app.indexOf('globalThis.SubHubPanelAccountSwitch?.bind('), app.indexOf('globalThis.SubHubPanelOnboarding?.bind(')), context);
  assert.equal(bindings.account.authorized(), true);
  bindings.account.onSwitch();
  assert.equal(control('#authUsername').value, '');
  assert.deepEqual(visited, ['#topLogout']);
  bindings.macros.runAction('delete');
  bindings.macros.runAction('search');
  assert.deepEqual(visited, ['#topLogout', 'nodes', 'focus:#nodeSearch']);
});

test('selection refresh updates favorites and preview without starting tests', () => {
  const source = app.slice(app.indexOf('function updateBatchBar()'), app.indexOf("$('#nodeList').addEventListener('click'"));
  assert.match(source, /SubHubNodeFavorites\?\.update\(\)/);
  assert.match(source, /SubHubPanelBatchSpeed\?\.update\(\)/);
  assert.doesNotMatch(source, /\.click\(|post\(/);
});
