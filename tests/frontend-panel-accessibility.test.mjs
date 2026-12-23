import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-accessibility.js', import.meta.url), 'utf8');
function fixture(options = {}) {
  const element = () => ({ hidden: false, isConnected: true, children: [], attributes: {}, events: {}, dataset: {}, textContent: '', id: '',
    setAttribute(key, value) { this.attributes[key] = value; }, removeAttribute(key) { delete this.attributes[key]; }, closest() { return this.ancestorHidden || this.ancestorAriaHidden || this.ancestorInert ? {} : null; }, getClientRects() { return this.cssHidden ? [] : [1]; },
    replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); }, prepend(child) { this.children.unshift(child); },
    addEventListener(key, callback) { this.events[key] = callback; }, focus() { document.activeElement = this; }, remove() { this.isConnected = false; } });
  const heading = element(), section = element(), body = element(); section.querySelector = () => heading;
  let authorized = true, epoch = 1, page = 'nodes', language = 'zh-CN'; const dialogs = [];
  const html = element();
  const storage = new Map(options.saved);
  let writes = 0;
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { writes++; if (options.failWrites) throw new Error('storage denied'); storage.set(key, value); },
    removeItem: key => { writes++; storage.delete(key); } };
  const document = { body, documentElement: html, activeElement: null, createElement: element, getElementById: id => id === 'page-nodes' ? section : null, querySelectorAll: () => dialogs };
  const media = element(); media.matches = options.reduceMotion === true;
  if (options.legacyMediaListener) {
    media.addEventListener = undefined;
    media.addListener = callback => { media.events.change = callback; };
  }
  const listeners = {};
  const context = { document, window: { matchMedia: query => query === '(prefers-reduced-motion: reduce)' ? media : null,
    addEventListener(key, callback) { listeners[key] = callback; } }, localStorage, SubHubI18n: { getLang: () => language }, fetch() { assert.fail('no requests'); } };
  runInNewContext(source, context);
  const api = context.window.SubHubPanelAccessibility;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getPage: () => page }); api.mount(body);
  return { api, body, section, heading, document, dialogs, element, storage, media, get writes() { return writes; },
    storageChange(key, value) { if (value === null) storage.delete(key); else storage.set(key, value); listeners.storage({ storageArea: localStorage, key, newValue: value }); },
    clearStorage() { storage.clear(); listeners.storage({ storageArea: localStorage, key: null, newValue: null }); },
    setAllowed(value) { authorized = value; }, setEpoch(value) { epoch = value; }, setPage(value) { page = value; }, setLanguage(value) { language = value; } };
}

test('skip navigation focuses visible current heading only on explicit action', () => {
  const view = fixture(), root = view.body.children[0];
  assert.equal(view.document.activeElement, null);
  assert.match(root.children[1].textContent, /节点工作区/);
  root.children[0].events.click();
  assert.equal(view.document.activeElement, view.heading);
  assert.equal(view.heading.attributes.tabindex, '-1');
  assert.equal(root.children[0].attributes['aria-controls'], 'page-nodes');
});

test('personal workspace routes announce the current page in both languages and skip to its content', () => {
  const view = fixture(), root = view.body.children[0], [skip, status] = root.children;
  for (const [route, chinese, english] of [
    ['my-home', '个人总览', 'Personal overview'], ['my-nodes', '线路状态', 'Route status'],
    ['my-tools', '连接工具', 'Connection tools'], ['my-account', '账户中心', 'Account center'],
  ]) {
    const section = view.element(), heading = view.element();
    view.document.getElementById = id => id === `page-${route}` ? section : null;
    view.setPage(route); view.setLanguage('zh-CN');
    assert.equal(view.api.update(), true);
    assert.equal(root.hidden, false);
    assert.equal(skip.attributes['aria-controls'], `page-${route}`);
    assert.equal(status.textContent, `当前页面：${chinese}`);
    skip.events.click();
    assert.equal(view.document.activeElement, section);
    section.querySelector = () => heading;
    view.setLanguage('en'); view.api.update();
    assert.equal(status.textContent, `Current page: ${english}`);
    assert.equal(view.document.activeElement, section);
    skip.events.click();
    assert.equal(view.document.activeElement, heading);
  }
});

test('hidden pages, invalid routes and visible dialogs block skip focus', () => {
  const view = fixture(); view.section.hidden = true;
  assert.equal(view.api.jump(), false);
  view.section.hidden = false; view.dialogs.push(view.element());
  assert.equal(view.api.jump(), false);
  view.dialogs[0].hidden = true;
  assert.equal(view.api.jump(), true);
  view.document.activeElement = null; view.setPage('../secret'); view.api.update();
  assert.equal(view.api.jump(), false);
  assert.equal(view.document.activeElement, null);
  assert.equal(view.body.children[0].hidden, true);
  assert.equal(view.body.children[0].children[0].attributes['aria-controls'], undefined);
});

test('skip navigation stays within an active alert dialog', () => {
  const view = fixture(), alert = view.element();
  alert.setAttribute('role', 'alertdialog');
  view.document.querySelectorAll = selector => selector.includes('[role="alertdialog"]') ? [alert] : [];
  assert.equal(view.api.jump(), false);
  assert.equal(view.document.activeElement, null);
  alert.hidden = true;
  assert.equal(view.api.jump(), true);
  assert.equal(view.document.activeElement, view.heading);
});

test('session loss clears context and stale skip handlers cannot focus new account', () => {
  const view = fixture(), root = view.body.children[0], previous = root.children[0];
  view.setEpoch(2); previous.events.click(); assert.equal(view.document.activeElement, null);
  view.api.update(); previous.events.click(); assert.equal(view.document.activeElement, null);
  view.setAllowed(false); view.api.update();
  assert.equal(root.children.length, 0); assert.equal(root.hidden, true);
  assert.equal(view.api.jump(), false);
});

test('language update announces translated page without moving focus or replacing active skip control', () => {
  const view = fixture(), root = view.body.children[0], button = root.children[0];
  view.document.activeElement = button; view.setLanguage('en'); view.api.update();
  assert.equal(view.document.activeElement, button);
  assert.equal(root.children[0], button);
  assert.match(button.textContent, /Skip navigation/);
  assert.equal(root.children[1].textContent, 'Current page: Node workspace');
  view.heading.hidden = true; view.api.jump(); assert.equal(view.document.activeElement, view.section);
});

test('skip navigation rejects CSS-hidden targets and falls back only to a visible page container', () => {
  const view = fixture();
  view.heading.cssHidden = true;
  assert.equal(view.api.jump(), true);
  assert.equal(view.document.activeElement, view.section);
  view.document.activeElement = null;
  view.section.cssHidden = true;
  assert.equal(view.api.jump(), false);
  assert.equal(view.document.activeElement, null);
});

test('skip navigation never focuses content hidden from assistive technology', () => {
  const view = fixture();
  view.heading.ancestorAriaHidden = true;
  assert.equal(view.api.jump(), true);
  assert.equal(view.document.activeElement, view.section);
  view.document.activeElement = null;
  view.section.ancestorAriaHidden = true;
  assert.equal(view.api.jump(), false);
  assert.equal(view.document.activeElement, null);
});

test('skip control has visible focus, touch dimensions and reduced-motion support', () => {
  const css = readFileSync(new URL('../static/panel-accessibility.css', import.meta.url), 'utf8');
  assert.match(css, /min-height:44px/); assert.match(css, /:focus\{transform:none/); assert.match(css, /prefers-reduced-motion/);
});

test('skip visibility uses focus but its outlines require focus-visible, including forced colors', () => {
  const css = readFileSync(new URL('../static/panel-accessibility.css', import.meta.url), 'utf8');
  assert.match(css, /\.panel-accessibility-skip:focus\{transform:none\}/);
  assert.match(css, /\.panel-accessibility-skip:focus-visible\{outline:3px solid/);
  assert.match(css, /@media\(forced-colors:active\)\{[^@]*\.panel-accessibility-skip:focus-visible[^{}]*\{outline:2px solid Highlight/);
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/(?:^|;)\s*outline(?:-[\w-]+)?\s*:/.test(rule[2])) assert.doesNotMatch(rule[1], /:focus(?![\w-])/);
  }
});

test('shared input and textarea rings require focus-visible instead of bare focus', () => {
  const css = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.input:focus-visible\s*\{[^}]*box-shadow/);
  assert.match(css, /\.textarea:focus-visible\s*\{[^}]*box-shadow/);
  assert.doesNotMatch(css, /\.input:focus\s*\{/);
  assert.doesNotMatch(css, /\.textarea:focus\s*\{/);
});

test('source group hover retains feedback without drawing a keyboard focus outline', () => {
  const sourceCardsCss = readFileSync(new URL('../static/source-cards.css', import.meta.url), 'utf8');
  assert.match(sourceCardsCss, /\.source-card-group-title:hover[^{}]*\{[^}]*background/);
  assert.match(sourceCardsCss, /\.source-card-menu-item:hover[^{}]*\{[^}]*background/);
  assert.match(sourceCardsCss, /\.source-card-group-title:focus-visible\s*\{[^}]*outline/);
  assert.match(sourceCardsCss, /\.source-card-menu-item:focus-visible\s*\{[^}]*outline/);
  assert.doesNotMatch(sourceCardsCss, /\.source-card-group-title:hover[^{}]*\{[^}]*\boutline\s*:/);
  assert.doesNotMatch(sourceCardsCss, /\.source-card-menu-item:hover[^{}]*\{[^}]*\boutline\s*:/);
});

test('programmatically focused panel targets only show outlines for keyboard focus', () => {
  const accessibilityCss = readFileSync(new URL('../static/panel-accessibility.css', import.meta.url), 'utf8');
  const settingsCss = readFileSync(new URL('../static/settings-browser.css', import.meta.url), 'utf8');
  const sourceCardsCss = readFileSync(new URL('../static/source-cards.css', import.meta.url), 'utf8');
  assert.match(accessibilityCss, /\.page h1\[tabindex="-1"\]:focus-visible/);
  assert.match(accessibilityCss, /\.page h2\[tabindex="-1"\]:focus-visible/);
  assert.match(accessibilityCss, /\.page\[tabindex="-1"\]:focus-visible/);
  assert.match(settingsCss, /\.settings-audit-item:focus-visible\s*\{/);
  assert.match(sourceCardsCss, /\.source-card-history-anomaly-row:focus-visible\s*\{/);
  assert.doesNotMatch(accessibilityCss, /\.page h[12]\[tabindex="-1"\]:focus\s*[,\{]/);
  assert.doesNotMatch(settingsCss, /\.settings-audit-item:focus\s*\{/);
  assert.doesNotMatch(sourceCardsCss, /\.source-card-history-anomaly-row:focus\s*\{/);
});

test('high contrast preference toggles, persists locally and exposes pressed state', () => {
  const view = fixture(), root = view.body.children[0], contrast = root.children[2];
  assert.equal(contrast.attributes['aria-pressed'], 'false');
  assert.equal(contrast.attributes['aria-describedby'], root.children[3].id);
  assert.match(root.children[3].textContent, /仅保存在此浏览器/);
  contrast.events.click();
  assert.equal(view.body.dataset.panelContrast, 'high');
  assert.equal(contrast.attributes['aria-pressed'], 'true');
  assert.equal([...view.storage.values()][0], 'true');
  view.setLanguage('en'); view.api.update();
  assert.equal(view.document.activeElement, null);
  assert.match(contrast.textContent, /Turn off high contrast/);
  assert.match(root.children[3].textContent, /saved only in this browser/);
});

test('high contrast storage failure is announced while the local-page setting remains active', () => {
  const view = fixture({ failWrites: true }), root = view.body.children[0], contrast = root.children[2], note = root.children[3];
  assert.equal(note.attributes.role, 'status');
  assert.equal(note.attributes['aria-live'], 'polite');
  contrast.events.click();
  assert.equal(view.body.dataset.panelContrast, 'high');
  assert.equal(contrast.attributes['aria-pressed'], 'true');
  assert.match(note.textContent, /浏览器无法保存更改/);
  view.setLanguage('en'); view.api.update();
  assert.match(note.textContent, /could not save the change/);
  assert.doesNotMatch(note.textContent, /storage denied/);
});

test('reduced-motion preference is locally persisted, described and system reduction remains supported', () => {
  const view = fixture(), root = view.body.children[0], motion = root.children[4], note = root.children[5];
  assert.equal(motion.attributes['aria-pressed'], 'false');
  assert.equal(motion.attributes['aria-describedby'], note.id);
  assert.match(note.textContent, /系统的减少动态效果偏好始终生效/);
  motion.events.click();
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  assert.equal(motion.attributes['aria-pressed'], 'true');
  assert.equal(view.storage.get('subhub_a11y_motion_v1'), 'true');
  view.setLanguage('en'); view.api.update();
  assert.match(root.children[4].textContent, /Turn off reduced motion/);
  const css = readFileSync(new URL('../static/panel-accessibility.css', import.meta.url), 'utf8');
  assert.match(css, /data-panel-motion="reduced"/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{html body/);
});

test('manual reduced-motion override can return to system settings without losing keyboard focus', () => {
  const view = fixture(), root = view.body.children[0], motion = root.children[4], note = root.children[5], reset = root.children[6];
  assert.equal(reset.hidden, true);
  motion.events.click();
  assert.equal(view.storage.get('subhub_a11y_motion_v1'), 'true');
  assert.equal(reset.hidden, false);
  assert.equal(reset.attributes['aria-describedby'], note.id);
  assert.match(note.textContent, /已手动设置/);
  reset.focus();
  const writes = view.writes;
  view.media.matches = true;
  view.media.events.change({ matches: true });
  assert.equal(reset.hidden, false);
  reset.events.click();
  assert.equal(view.storage.has('subhub_a11y_motion_v1'), false);
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  assert.equal(view.document.activeElement, motion);
  assert.equal(reset.hidden, true);
  assert.equal(view.writes, writes + 1);
  view.setLanguage('en'); view.api.update();
  assert.match(note.textContent, /Motion follows your system settings/);
});

test('removing the motion preference in another tab resumes system tracking', () => {
  const view = fixture();
  view.body.children[0].children[4].events.click();
  view.media.matches = true;
  view.storageChange('subhub_a11y_motion_v1', null);
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  view.media.matches = false;
  view.media.events.change({ matches: false });
  assert.equal(view.body.dataset.panelMotion, undefined);
  assert.equal(view.storage.has('subhub_a11y_motion_v1'), false);
});

test('reduced-motion control reflects the system default until the user chooses an override', () => {
  const view = fixture({ reduceMotion: true }), root = view.body.children[0], motion = root.children[4];
  assert.equal(motion.attributes['aria-pressed'], 'true');
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  assert.equal(view.storage.has('subhub_a11y_motion_v1'), false);
  motion.events.click();
  assert.equal(motion.attributes['aria-pressed'], 'false');
  assert.equal(view.storage.get('subhub_a11y_motion_v1'), 'false');
});

test('live system changes track motion without moving focus or persisting an override', () => {
  const view = fixture(), motion = view.body.children[0].children[4];
  motion.focus();
  view.media.events.change({ matches: true });
  assert.equal(motion.attributes['aria-pressed'], 'true');
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  view.media.events.change({ matches: false });
  assert.equal(motion.attributes['aria-pressed'], 'false');
  assert.equal(view.body.dataset.panelMotion, undefined);
  assert.equal(view.document.activeElement, motion);
  assert.equal(view.storage.size, 0);
  motion.events.click();
  view.media.events.change({ matches: false });
  assert.equal(view.body.dataset.panelMotion, 'reduced');
});

test('system motion changes use the legacy media-query listener when needed', () => {
  const view = fixture({ legacyMediaListener: true }), motion = view.body.children[0].children[4];
  view.media.events.change({ matches: true });
  assert.equal(motion.attributes['aria-pressed'], 'true');
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  view.media.events.change({ matches: false });
  assert.equal(motion.attributes['aria-pressed'], 'false');
  assert.equal(view.body.dataset.panelMotion, undefined);
  assert.equal(view.storage.size, 0);
});

test('cross-tab preference updates refresh controls without moving focus or writing back', () => {
  const view = fixture(), root = view.body.children[0], contrast = root.children[2], motion = root.children[4];
  motion.focus();
  const writes = view.writes;
  view.storageChange('subhub_a11y_display_v1', 'true');
  view.storageChange('subhub_a11y_motion_v1', 'true');
  assert.equal(view.body.dataset.panelContrast, 'high');
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  assert.equal(contrast.attributes['aria-pressed'], 'true');
  assert.equal(motion.attributes['aria-pressed'], 'true');
  assert.equal(view.document.activeElement, motion);
  assert.equal(view.writes, writes);
});

test('removing stored preferences restores defaults and system motion following', () => {
  const view = fixture({ saved: [['subhub_a11y_display_v1', 'true'], ['subhub_a11y_motion_v1', 'false']] });
  const root = view.body.children[0], contrast = root.children[2], motion = root.children[4];
  view.media.matches = true;
  view.clearStorage();
  assert.equal(view.body.dataset.panelContrast, undefined);
  assert.equal(view.body.dataset.panelMotion, 'reduced');
  assert.equal(contrast.attributes['aria-pressed'], 'false');
  assert.equal(motion.attributes['aria-pressed'], 'true');
  view.media.matches = false;
  view.media.events.change({ matches: false });
  assert.equal(view.body.dataset.panelMotion, undefined);
});

test('an invalid preference does not discard the other saved setting', () => {
  const contrast = 'subhub_a11y_display_v1', motion = 'subhub_a11y_motion_v1';
  const first = fixture({ saved: [[contrast, 'true'], [motion, '{']], reduceMotion: true });
  assert.equal(first.body.dataset.panelContrast, 'high');
  assert.equal(first.body.dataset.panelMotion, 'reduced');
  const second = fixture({ saved: [[contrast, '{'], [motion, 'true']] });
  second.media.events.change({ matches: false });
  assert.equal(second.body.dataset.panelMotion, 'reduced');
});

test('saved accessibility preferences restore and stale controls cannot change a later session', () => {
  const view = fixture(), stale = view.body.children[0].children[2];
  stale.events.click();
  assert.equal(view.body.dataset.panelContrast, 'high');
  view.setEpoch(2); stale.events.click();
  assert.equal(view.body.dataset.panelContrast, 'high');
  view.api.update();
  const fresh = view.body.children[0].children[2];
  assert.equal(fresh.attributes['aria-pressed'], 'true');
  view.setAllowed(false); view.api.clear();
  assert.equal(view.body.children[0].hidden, true);
});

test('high contrast preference and touch-sized control have style support', () => {
  const css = readFileSync(new URL('../static/panel-accessibility.css', import.meta.url), 'utf8');
  assert.match(css, /data-panel-contrast="high"/);
  assert.match(css, /--text-faint:#fff/);
  assert.match(css, /--panel-strong:#101010/);
  assert.match(css, /panel-accessibility-setting\{[^}]*min-height:44px/);
  assert.match(css, /max-width:560px\)\{\.panel-accessibility-setting\{min-height:48px/);
  assert.match(css, /forced-colors:active/);
  assert.match(css, /outline:2px solid Highlight/);
});
