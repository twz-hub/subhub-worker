import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

test('deferred panel modules mount only through guarded callbacks', () => {
  const callbacks = new Map(), mounted = [], updates = [], bound = new Map();
  const context = { state: { nodes: [], selected: new Set(), tokens: [], subs: ['source'] }, authEpoch: 7,
    api() {}, post() {}, copyText() {}, downloadPanelText() {}, openDialogFocus() {}, closeDialogFocus() {}, countryLabel: value => value, isAdmin: () => true,
    goto() {},
    SubHubPanelDeferredAssets: { register(name, mount, guard) { callbacks.set(name, { mount, guard }); } },
  };
  for (const name of ['SubHubPanelObservations', 'SubHubSignedLinks', 'SubHubHealthAlertRules', 'SubHubSourceSyncStatus', 'SubHubHealthTrends', 'SubHubPanelRegions', 'SubHubPanelWeeklyReport', 'SubHubPanelDataWizard', 'SubHubPanelHealthCalendar', 'SubHubPanelSubscriptionTraffic', 'SubHubPanelSettingsBackup', 'SubHubNodeFavorites', 'SubHubPanelSyncTimeline', 'SubHubPanelChartPng', 'SubHubPanelBatchSpeed', 'SubHubPanelShareCard', 'SubHubPanelKeyboardMacros']) {
    context[name] = { bind(value) { bound.set(name, value); }, mount(parent) { mounted.push(parent); }, update(values) { updates.push(values); } };
  }
  const source = app.slice(app.indexOf("globalThis.SubHubPanelDeferredAssets?.register('observations'"), app.indexOf('globalThis.SubHubI18n?.bind({ onChange:'));
  for (const name of ['SubHubPanelSubTemplates', 'SubHubPanelPerformanceBudget', 'SubHubPanelSharePageV2', 'SubHubPanelDashboardV2', 'SubHubNodeCompareV2', 'SubHubPanelShortcutsV2']) {
    context[name] = { bind(value) { bound.set(name, value); }, mount(parent) { mounted.push(parent); } };
  }
  for (const name of ['SubHubPanelNodeMap', 'SubHubPanelSubHealth', 'SubHubPanelNodeTags', 'SubHubPanelPwa', 'SubHubPanelSubCalendar', 'SubHubPanelBatchExport', 'SubHubPanelThemeEditor']) {
    context[name] = { bind(value) { bound.set(name, value); }, mount(parent) { mounted.push(parent); } };
  }
  context.SubHubPanelLayout = { bind(value) { bound.set('SubHubPanelLayout', value); }, mount(parent) { mounted.push(parent); } };
  runInNewContext(source, context);
  assert.equal(mounted.length, 0);
  assert.equal(callbacks.size, 31);
  for (const [name, entry] of callbacks) {
    assert.equal(entry.guard.authorized(), true);
    assert.equal(entry.guard.epoch(), 7);
    entry.mount(name);
  }
  assert.equal(mounted.length, 31);
  assert.deepEqual(updates, [context.state.subs]);
  assert.deepEqual(bound.get('SubHubPanelHealthCalendar').getNodes(), []);
  assert.deepEqual(bound.get('SubHubPanelSubscriptionTraffic').getSubs(), ['source']);
  assert.equal(bound.get('SubHubPanelSettingsBackup').authorized(), true);
  assert.equal(bound.get('SubHubPanelSettingsBackup').epoch(), 7);
  assert.equal(bound.get('SubHubPanelSettingsBackup').copyText, context.copyText);
});

test('shared dialog focus includes native disclosure summaries in its tab cycle', () => {
  const listeners = new Map();
  const document = { activeElement: null,
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const mask = { id: 'testDialog', style: {}, hidden: false, inert: false, parentElement: null,
    contains(node) { return controls.includes(node); } };
  const control = name => ({ name, tabIndex: 0, getClientRects: () => [1], closest: () => null,
    focus() { document.activeElement = this; } });
  const summary = control('summary'), button = control('button'), controls = [summary, button];
  const context = { document, authEpoch: 1,
    $$(selector) { return selector.split(', ').includes('summary') ? controls : [button]; },
  };
  const source = app.slice(app.indexOf('const dialogFocusStack ='), app.indexOf('/* 带输入框的弹窗'));
  runInNewContext(source, context);
  context.openDialogFocus(mask, summary);
  assert.equal(document.activeElement, summary);
  let prevented = false;
  listeners.get('keydown')({ key: 'Tab', shiftKey: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(document.activeElement, button);
  context.closeDialogFocus(mask);
  assert.equal(listeners.size, 0);
});
