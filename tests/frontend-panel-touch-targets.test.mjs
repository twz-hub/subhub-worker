import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const files = {
  style: readFileSync(new URL('../static/style.css', import.meta.url), 'utf8'),
  mobile: readFileSync(new URL('../static/mobile-ux.css', import.meta.url), 'utf8'),
  batch: readFileSync(new URL('../static/node-batch.css', import.meta.url), 'utf8'),
  onboarding: readFileSync(new URL('../static/panel-onboarding-stats.css', import.meta.url), 'utf8'),
  templates: readFileSync(new URL('../static/import-templates.css', import.meta.url), 'utf8'),
  settings: readFileSync(new URL('../static/settings-browser.css', import.meta.url), 'utf8'),
  dashboard: readFileSync(new URL('../static/panel-dashboard-v2.css', import.meta.url), 'utf8'),
  sourceCards: readFileSync(new URL('../static/source-cards.css', import.meta.url), 'utf8'),
  sharePage: readFileSync(new URL('../static/panel-share-page-v2.css', import.meta.url), 'utf8'),
  shortcuts: readFileSync(new URL('../static/panel-shortcuts-v2.css', import.meta.url), 'utf8'),
  subHealth: readFileSync(new URL('../static/panel-sub-health.css', import.meta.url), 'utf8'),
  layout: readFileSync(new URL('../static/panel-layout.css', import.meta.url), 'utf8'),
  userWorkspace: readFileSync(new URL('../static/user-workspace.css', import.meta.url), 'utf8'),
  healthCalendar: readFileSync(new URL('../static/panel-health-calendar.css', import.meta.url), 'utf8'),
  subCalendar: readFileSync(new URL('../static/panel-sub-calendar.css', import.meta.url), 'utf8'),
  sourceSla: readFileSync(new URL('../static/panel-source-sla.css', import.meta.url), 'utf8'),
};

function coarseRules(css) {
  return [...css.matchAll(/@media\s*\(pointer:\s*coarse\)\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)]
    .flatMap(match => [...match[1].matchAll(/([^{}]+)\{([^{}]*)\}/g)])
    .map(match => [match[1].trim(), match[2]]);
}

function ruleHas(filesToCheck, selector, property, value) {
  return filesToCheck.some(file => coarseRules(files[file]).some(([selectors, declarations]) =>
    selectors.split(',').some(item => item.trim() === selector) &&
    new RegExp(`(?:^|;)\\s*${property}:\\s*${value}(?:px)?\\s*(?:;|$)`).test(declarations)));
}

test('coarse-pointer interactive panel controls meet the 44px target size', () => {
  for (const [selector, filesToCheck, property = 'min-height'] of [
    ['.auth-modes button', ['style']],
    ['.link-btn', ['style']],
    ['#page-nodes .link-btn', ['style']],
    ['.inventory-maintenance summary', ['style']],
    ['.dist-row', ['style']],
    ['.switch-row', ['style']],
    ['.detail-legacy > summary', ['style']],
    ['.nav-item.active', ['style']],
    ['#page-nodes .input', ['style']],
    ['#page-nodes .btn', ['style']],
    ['#page-nodes .choice-strip .chip', ['style']],
    ['#nodeBatch .cb-label', ['style']],
    ['.choice-strip .chip', ['style']],
    ['.top-user .icon-btn', ['style'], 'min-width'],
    ['.top-user .icon-btn', ['style'], 'min-height'],
    ['.top-user .icon-btn', ['style'], 'width'],
    ['.top-user .icon-btn', ['style'], 'height'],
    ['.hero-actions > .icon-btn', ['style'], 'min-width'],
    ['.hero-actions > .icon-btn', ['style'], 'min-height'],
    ['.hero-actions > .icon-btn', ['style'], 'width'],
    ['.hero-actions > .icon-btn', ['style'], 'height'],
    ['.pw-toggle', ['style'], 'width'],
    ['.pw-toggle', ['style'], 'height'],
    ['.batch-undo-history > summary', ['batch']],
    ['.onboarding-stats summary', ['onboarding']],
    ['.import-templates summary', ['templates']],
    ['.template-share-registry summary', ['templates']],
    ['.template-transfer input::file-selector-button', ['templates']],
    ['.settings-group > h3 button', ['settings']],
    ['.settings-decision-preview summary', ['settings']],
    ['.settings-share-batch summary', ['settings']],
    ['.settings-alert-template summary', ['settings']],
    ['.panel-dashboard-v2-actions .btn', ['dashboard']],
    ['.panel-dashboard-v2-trend li > button', ['dashboard']],
    ['.panel-dashboard-v2-widget-controls button', ['dashboard'], 'min-width'],
    ['.panel-dashboard-v2-profile-version-actions button', ['dashboard'], 'min-width'],
    ['.panel-dashboard-v2-profile-transfer-actions button', ['dashboard'], 'min-width'],
    ['.panel-dashboard-v2-widget-controls button', ['dashboard']],
    ['.panel-dashboard-v2-profile-version-actions button', ['dashboard']],
    ['.panel-dashboard-v2-profile-transfer-actions button', ['dashboard']],
    ['.source-card-group-name', ['sourceCards']],
    ['.source-card-trend-reader input::file-selector-button', ['sourceCards']],
    ['.source-card-template-trend-share-choice', ['sourceCards']],
    ['.source-card-comparison-history label:has(> input[type="checkbox"])', ['sourceCards']],
    ['.source-card-undo-exports > ol > li > input[type="checkbox"]', ['sourceCards'], 'min-width'],
    ['.source-card-undo-exports > ol > li > input[type="checkbox"]', ['sourceCards']],
    ['.panel-share-v2-actions .btn', ['sharePage']],
    ['.panel-shortcuts-v2 button', ['shortcuts']],
    ['.panel-sub-health-drilldown-controls .btn', ['subHealth']],
    ['.panel-sub-health-batch > .btn', ['subHealth']],
    ['.panel-sub-health-batch-prefix input', ['subHealth']],
    ['.panel-layout-library-item input[type="checkbox"]', ['layout']],
    ['.user-country-row', ['userWorkspace']],
    ['.panel-source-sla-consent', ['sourceSla']],
    ['.panel-source-sla-import-include', ['sourceSla']],
  ]) {
    assert.ok(ruleHas(filesToCheck, selector, property, 44), `${selector} must have ${property}: 44px in a coarse-pointer rule`);
  }
  assert.match(files.mobile, /@media \(max-width: 760px\), \(pointer: coarse\) \{[^{}]*\.nav-item\s*\{[^}]*min-height: 44px;/s);
  for (const [file, selector] of [['healthCalendar', '.panel-health-calendar-grid'], ['subCalendar', '.sub-calendar-days']]) {
    const rule = coarseRules(files[file]).find(([selectors]) => selectors.split(',').some(item => item.trim() === selector));
    assert.ok(rule, `${selector} must retain a coarse-pointer rule`);
    assert.match(rule[1], /grid-template-columns:\s*repeat\(7,\s*minmax\(44px,\s*1fr\)\)/);
    assert.match(rule[1], /overflow-x:\s*auto/);
  }
});
