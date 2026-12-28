import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const app = read('static/app.js'), html = read('static/index.html'), loader = read('static/panel-deferred-assets.js');

test('regional and weekly tools are deferred and connected to existing loaded data', () => {
  for (const [name, module, file, mount] of [
    ['regions', 'SubHubPanelRegions', 'panel-regions', 'panelRegionsMount'],
    ['weeklyReport', 'SubHubPanelWeeklyReport', 'panel-weekly-report', 'panelWeeklyReportMount'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.ok(html.includes(`id="${mount}"`));
    assert.ok(!html.includes(`src="/${file}.js"`) && !html.includes(`href="/${file}.css"`));
    assert.ok(app.includes(`SubHubPanelDeferredAssets?.register('${name}'`));
    const auth = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
    assert.ok(auth.includes(`${module}?.clear()`));
    const loading = app.slice(app.indexOf('async function loadNodes('), app.indexOf('function statusBadge('));
    assert.ok(loading.includes(`${module}?.update()`));
  }
  assert.ok(app.slice(app.indexOf('function renderSubs()'), app.indexOf('const sourceSyncFeedback')).includes('SubHubPanelWeeklyReport?.update()'));
});

test('health calendar, traffic snapshots and local settings backup stay deferred and session-cleared', () => {
  for (const [name, module, file, mount] of [
    ['healthCalendar', 'SubHubPanelHealthCalendar', 'panel-health-calendar', 'panelHealthCalendarMount'],
    ['subscriptionTraffic', 'SubHubPanelSubscriptionTraffic', 'panel-subscription-traffic', 'panelSubscriptionTrafficMount'],
    ['settingsBackup', 'SubHubPanelSettingsBackup', 'panel-settings-backup', 'panelSettingsBackupMount'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.ok(loader.includes(`style: '${file}'`));
    assert.ok(html.includes(`id="${mount}"`));
    assert.ok(!html.includes(`src="/${file}.js"`) && !html.includes(`href="/${file}.css"`));
    assert.ok(app.includes(`SubHubPanelDeferredAssets?.register('${name}'`));
    const auth = app.slice(app.indexOf('function showAuthMask('), app.indexOf('function setAuthPasswordVisible('));
    assert.ok(auth.includes(`${module}?.clear()`));
    const role = app.slice(app.indexOf('function applyRole('), app.indexOf("$('#topLogout')"));
    assert.ok(role.includes(`${module}?.clear()`));
  }
  assert.ok(app.slice(app.indexOf('async function loadNodes('), app.indexOf('function statusBadge(')).includes('SubHubPanelHealthCalendar?.update()'));
  assert.ok(app.slice(app.indexOf('function renderSubs()'), app.indexOf('const sourceSyncFeedback')).includes('SubHubPanelSubscriptionTraffic?.update()'));
});

test('preferences centralize language without duplicating a visible language panel', () => {
  assert.match(html, /id="panelLanguageMount" hidden/);
  assert.ok(app.includes('SubHubPanelPreferences?.bind({ iconHTML, copyText, authorized:'));
  assert.ok(app.includes('SubHubPanelPreferences?.applyTheme()'));
});
