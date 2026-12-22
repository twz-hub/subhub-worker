import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

test('sixth-block modules load before application and mount once in the intended surfaces', () => {
  for (const [file, mount] of [['panel-i18n', 'panelLanguageMount'], ['node-detail', 'nodeDetailMount'],
    ['sub-links-ux', 'subLinksUxMount']]) {
    assert.ok(html.indexOf(`src="/${file}.js"`) < html.indexOf('src="/app.js"'));
    assert.equal(html.split(`id="${mount}"`).length - 1, 1);
    assert.match(html, new RegExp(`href="/${file}\\.css"`));
  }
  assert.doesNotMatch(html, /(?:src|href)="\/panel-offline\.(?:js|css)"/);
  assert.match(html, /id="panelOfflineLoad"/);
  assert.match(app, /register\('offlinePanel'/);
  assert.match(app, /ensure\('offlinePanel'\)/);
  const cleanup = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
  for (const module of ['SubHubNodeDetail', 'SubHubSubLinksUX', 'SubHubPanelOffline']) assert.ok(cleanup.includes(`${module}?.clear(`));
});

test('token rendering propagates empty and populated snapshots to link management', () => {
  const updates = [], box = {};
  const context = { state: { tokens: [], summary: null }, $: () => box,
    location: { hostname: 'panel.invalid', origin: 'https://panel.invalid' },
    subscriptionUrl: token => 'https://panel.invalid/sub/' + token, esc: String, iconHTML: () => '',
    SubHubSubLinksUX: { update: tokens => updates.push(tokens.map(item => item.id)) } };
  runInNewContext(app.slice(app.indexOf('function renderTokens()'), app.indexOf("$('#btnCreateToken').addEventListener")) + ';renderTokens()', context);
  assert.deepEqual(updates, [[]]);
  context.state.tokens = [{ id: 'one', token: 'synthetic', remark: 'phone' }];
  runInNewContext('renderTokens()', context);
  assert.deepEqual(updates, [[], ['one']]);
});

test('closing node details clears both enhanced and legacy sensitive DOM', () => {
  const elements = new Map(['#nodeDetailMount', '#detailMask', '#detailCopyJson', '#detailCopy', '#detailPre', '#detailGroup', '#detailSaveGroup', '#detailTogglePin']
    .map(key => [key, { textContent: 'sensitive', value: 'private', onclick() {} }]));
  let cleared;
  runInNewContext(app.slice(app.indexOf('let detailNodeId = null;'), app.indexOf('async function openDetail(')) + ';closeDetail()', {
    $: key => elements.get(key), closeDialogFocus() {}, SubHubNodeDetail: { clear: node => { cleared = node; } },
  });
  assert.equal(cleared, elements.get('#nodeDetailMount'));
  assert.equal(elements.get('#detailPre').textContent, '');
  assert.equal(elements.get('#detailGroup').value, '');
  assert.equal(elements.get('#detailCopy').onclick, null);
});
