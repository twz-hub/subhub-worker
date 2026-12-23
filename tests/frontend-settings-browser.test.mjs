import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/settings-browser.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/settings-browser.css', import.meta.url), 'utf8');

class TextNode {
  constructor(text) { this.nodeType = 3; this.textContent = text; }
}

class Element {
  constructor(tag, document) {
    this.ownerDocument = document;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.events = {};
    this.hidden = false;
    this.value = '';
    this.id = '';
    this.text = '';
    this.className = '';
  }

  set textContent(value) {
    this.text = String(value);
    this.children = [];
    this.childNodes = [new TextNode(this.text)];
  }

  get textContent() {
    return this.text + this.children.map(child => child.textContent).join('');
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      node.parentNode = this;
      if (node.nodeType === 3) this.childNodes.push(node);
      else { this.children.push(node); this.childNodes.push(node); }
    }
  }

  appendChild(node) { this.append(node); return node; }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(node => node !== this);
    this.parentNode.childNodes = this.parentNode.childNodes.filter(node => node !== this);
    this.parentNode = null;
  }

  insertBefore(node, sibling) {
    node.parentNode = this;
    this.children.splice(this.children.indexOf(sibling), 0, node);
    this.childNodes.splice(this.childNodes.indexOf(sibling), 0, node);
    return node;
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.childNodes = [];
    this.text = '';
    this.append(...nodes);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }

  getAttribute(name) { return this.attributes[name]; }

  addEventListener(name, callback) { this.events[name] = callback; }

  dispatch(name, event = {}) {
    event.target ||= this;
    this.events[name]?.(event);
    if (!event.cancelBubble && this.parentNode) this.parentNode.dispatch(name, event);
  }

  focus(options) { if (!this.disabled) { this.ownerDocument.activeElement = this; this.focusOptions = options; } }

  select() { this.selected = true; }

  contains(node) {
    return node === this || this.children.some(child => child.contains(node));
  }

  matches(selector) {
    selector = selector.trim();
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
    const attr = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attr) {
      const value = attr[1].startsWith('data-')
        ? this.dataset[attr[1].slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())]
        : this.getAttribute(attr[1]);
      return value !== undefined && (attr[2] === undefined || value === attr[2]);
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  closest(selector) {
    if (this.matches(selector)) return this;
    return this.parentNode?.closest(selector) || null;
  }

  querySelectorAll(selector) {
    const output = [];
    const visit = node => {
      for (const child of node.children) {
        if (child.matches(selector)) output.push(child);
        visit(child);
      }
    };
    visit(this);
    return output;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function section(document, id, category, labels) {
  const root = document.createElement('div');
  root.id = id;
  root.dataset.settingsSection = category;
  for (const [tag, text] of labels) {
    const child = document.createElement(tag);
    child.className = tag === 'h3' ? 'card-title' : '';
    child.textContent = text;
    root.appendChild(child);
  }
  return root;
}

function fixture(options = {}) {
  const windowEvents = new Map();
  const downloads = [], blobs = new Map();
  const document = {
    activeElement: null,
    createElement(tag) {
      const element = new Element(tag, document);
      if (tag === 'a') element.click = () => downloads.push({ name: element.download, blob: blobs.get(element.href) });
      return element;
    },
    getElementById(id) { return elements.get(id) || null; },
  };
  const page = document.createElement('main'); page.id = 'page-settings';
  const searchBar = document.createElement('div'); searchBar.id = 'settingsSearchBar';
  const search = document.createElement('input'); search.id = 'settingsSearch'; searchBar.appendChild(search);
  const reset = document.createElement('button'); reset.id = 'settingsReset'; searchBar.appendChild(reset);
  const matches = document.createElement('output'); matches.id = 'settingsMatches'; searchBar.appendChild(matches);
  const filter = document.createElement('div'); filter.id = 'settingsFilter';
  const categories = ['all', 'runtime', 'data', 'access'];
  for (const category of categories) {
    const button = document.createElement('button'); button.dataset.category = category;
    button.setAttribute('data-category', category); button.setAttribute('aria-pressed', String(category === 'all'));
    filter.appendChild(button);
  }
  const pending = document.createElement('div'); pending.id = 'settingsPending'; pending.hidden = true;
  const pendingText = document.createElement('strong'); pendingText.id = 'settingsPendingText'; pending.appendChild(pendingText);
  for (const key of ['schedule', 'shortcuts', 'clash']) {
    const button = document.createElement('button'); button.dataset.review = key; button.setAttribute('data-review', key); pending.appendChild(button);
  }
  const clashUrl = document.createElement('input'); clashUrl.id = 'clashApiUrl';
  const clashSecret = document.createElement('input'); clashSecret.id = 'clashApiSecret';
  const clashSync = document.createElement('select'); clashSync.id = 'clashSyncMin'; clashSync.value = '0';
  page.append(
    section(document, 'preferences', 'all', [['h3', '语言与布局'], ['button', '主题']]),
    section(document, 'schedule', 'runtime', [['h3', '定时测活'], ['label', '检查间隔'], ['label', '超时']]),
    section(document, 'data', 'data', [['h3', '数据与备份'], ['button', '导出备份']]),
    section(document, 'access', 'access', [['h3', '用户与审批'], ['button', '账号安全']]),
  );
  const elements = new Map([
    ['page-settings', page], ['settingsSearchBar', searchBar], ['settingsSearch', search],
    ['settingsReset', reset], ['settingsMatches', matches], ['settingsFilter', filter],
    ['settingsPending', pending], ['settingsPendingText', pendingText],
    ['clashApiUrl', clashUrl], ['clashApiSecret', clashSecret], ['clashSyncMin', clashSync],
  ]);
  const audit = document.createElement('section');
  const list = document.createElement('ol');
  const status = document.createElement('p');
  const auditSelect = document.createElement('select');
  auditSelect.value = 'all';
  const download = document.createElement('button');
  const count = document.createElement('span');
  const alerts = document.createElement('p');
  audit.append(auditSelect, download, count, alerts, list, status);
  elements.set('settingsAuditAlerts', alerts);
  elements.set('settingsAuditFilter', auditSelect);
  elements.set('settingsAuditExport', download);
  elements.set('settingsAuditMatches', count);
  elements.set('settingsAudit', audit);
  elements.set('settingsAuditList', list);
  elements.set('settingsAuditStatus', status);
  const policy = document.createElement('details');
  const summary = document.createElement('summary');
  const capacity = document.createElement('span');
  const days = document.createElement('select');
  const applyPolicy = document.createElement('button');
  const preview = document.createElement('p');
  const notice = document.createElement('p');
  summary.append(capacity);
  policy.append(summary, days, applyPolicy, preview);
  elements.set('settingsAuditPolicy', policy);
  elements.set('settingsAuditCapacity', capacity);
  elements.set('settingsAuditDays', days);
  elements.set('settingsAuditApply', applyPolicy);
  elements.set('settingsAuditPolicyPreview', preview);
  elements.set('settingsAuditNotice', notice);
  const preferences = document.createElement('details');
  elements.set('settingsAuditPreferences', preferences);
  const preferenceField = (tag, suffix) => {
    const control = document.createElement(tag);
    control.id = `settingsAudit${suffix}`;
    preferences.appendChild(control);
    elements.set(control.id, control);
    return control;
  };
  const alertSummary = preferenceField('span', 'PreferenceSummary');
  const alertStatus = preferenceField('p', 'PreferenceStatus');
  const threshold = preferenceField('input', 'Threshold');
  const quiet = preferenceField('input', 'Quiet');
  const start = preferenceField('input', 'Start');
  const end = preferenceField('input', 'End');
  const saveAlerts = preferenceField('button', 'SavePreferences');
  const resetAlerts = preferenceField('button', 'ResetPreferences');
  const timers = new Map();
  let now = options.now ?? Date.UTC(2026, 4, 1);
  class Clock extends Date {
    static now() { return now; }
    constructor(value = now) { super(value); }
  }
  let admin = true;
  let scheduleDirty = false;
  const context = {
    document, Blob, Date: Clock, localStorage: options.storage, setTimeout: callback => callback(),
    URL: {
      createObjectURL(blob) { blobs.set('blob:audit', blob); return 'blob:audit'; },
      revokeObjectURL(url) { blobs.delete(url); },
    },
    window: {
      addEventListener(name, callback) { windowEvents.set(name, callback); },
      removeEventListener(name) { windowEvents.delete(name); },
      setTimeout(callback, delay) { timers.set(callback, now + delay); return callback; },
      clearTimeout(callback) { timers.delete(callback); },
    },
    isAdmin: () => admin,
    authEpoch: 1,
    scheduleBaseline: { epoch: 1, settings: { check_interval_min: 5 } },
    scheduleDraft: null,
    scheduleChanges: () => scheduleDirty ? { check_interval_min: 10 } : {},
    state: { me: { id: options.user ?? 'admin one' }, settings: { clash_api_url: '', clash_sync_min: 0 } },
    scheduleFields: {},
    setSettingsCategory(category) { context.SubHubSettingsBrowser.filter(category, true); },
    SubHubKeyboardShortcuts: { hasDraft: () => false },
  };
  runInNewContext(source, context);
  context.SubHubSettingsBrowser.mount();
  return {
    ...context, context, page, search, filter, pending, pendingText, windowEvents, elements, audit, list, status,
    downloads, blobs, download, auditSelect, count, alerts,
    policy, capacity, days, applyPolicy, preview, notice, timers,
    preferences, alertSummary, alertStatus, threshold, quiet, start, end, saveAlerts, resetAlerts,
    setThreshold(value) { threshold.value = String(value); threshold.dispatch('input'); },
    setQuiet(from, until) {
      quiet.checked = true;
      quiet.dispatch('change');
      start.value = from;
      end.value = until;
      end.dispatch('input');
    },
    chooseDays(value) { days.value = String(value); days.dispatch('change'); },
    advance(elapsed, fire = true) {
      now += elapsed;
      if (fire) for (const [callback, due] of [...timers]) if (due <= now) callback();
    },
    chooseField(value) { auditSelect.value = value; auditSelect.dispatch('change'); },
    setAdmin(value) { admin = value; },
    setScheduleDirty(value) { scheduleDirty = value; },
    group(key) { return page.querySelectorAll('.settings-group').find(group => group.querySelector('button')?.textContent.startsWith({ all: '外观', runtime: '运行', data: '数据', access: '用户' }[key])); },
  };
}

test('mount creates four keyboard-accessible groups and preserves collapse state', () => {
  const view = fixture();
  const groups = view.page.querySelectorAll('.settings-group');
  assert.equal(groups.length, 4);
  for (const group of groups) {
    const button = group.querySelector('button');
    const content = group.querySelector('div');
    assert.equal(button.getAttribute('aria-controls'), content.id);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
  }
  const runtime = view.group('runtime');
  const toggle = runtime.querySelector('button');
  toggle.focus(); toggle.dispatch('click');
  assert.equal(view.document.activeElement, toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(runtime.querySelector('div').hidden, true);
  toggle.dispatch('click');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
});

test('category filter and multi-word search expose only matching settings', () => {
  const view = fixture();
  view.SubHubSettingsBrowser.filter('runtime');
  const groups = view.page.querySelectorAll('.settings-group');
  assert.equal(view.group('runtime').hidden, false);
  assert.equal(groups.filter(group => group.hidden).length, 3);
  view.search.value = '运行 间隔';
  view.search.dispatch('input');
  assert.equal(view.group('runtime').hidden, false);
  assert.match(view.pendingText.textContent, /^$/);
  assert.match(view.elements.get('settingsMatches').textContent, /共 1 个设置区块/);
  view.search.value = '不存在';
  view.search.dispatch('input');
  assert.equal(view.group('runtime').hidden, true);
  assert.match(view.elements.get('settingsMatches').textContent, /未找到匹配/);
});

test('dirty schedule state adds a beforeunload guard and clear removes it', () => {
  const view = fixture();
  view.setScheduleDirty(true);
  view.SubHubSettingsBrowser.changes();
  assert.equal(view.pending.hidden, false);
  assert.equal(view.pending.querySelector('[data-review="schedule"]').hidden, false);
  assert.equal(view.windowEvents.has('beforeunload'), true);
  const event = { preventDefault() { this.prevented = true; } };
  view.windowEvents.get('beforeunload')(event);
  assert.equal(event.prevented, true);
  assert.equal(event.returnValue, true);
  view.setScheduleDirty(false);
  view.SubHubSettingsBrowser.changes();
  assert.equal(view.pending.hidden, true);
  assert.equal(view.windowEvents.has('beforeunload'), false);
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.search.value, '');
  assert.equal(view.windowEvents.has('beforeunload'), false);
});

test('unauthorized state does not reveal draft warnings and clash draft is tracked safely', () => {
  const view = fixture();
  view.setAdmin(false);
  view.setScheduleDirty(true);
  view.SubHubSettingsBrowser.changes();
  assert.equal(view.pending.hidden, true);
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.pending.hidden, true);
  view.setAdmin(true);
  view.elements.get('clashApiUrl').value = 'https://clash.example';
  view.SubHubSettingsBrowser.savedClash({ clash_api_url: '', clash_sync_min: 0 });
  assert.equal(view.SubHubSettingsBrowser.keepClash(), true);
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.SubHubSettingsBrowser.keepClash(), false);
});

function auditFixture(setup) {
  const view = fixture(setup);
  const apply = runInNewContext(app.slice(app.indexOf('function applySettings('), app.indexOf('const inlineSettingQueues')) + ';applySettings', view.context);
  const calls = [], messages = [];
  const options = {
    apply, pending: () => false, remote: () => true,
    confirm: async (title, description) => { messages.push({ title, description }); return true; },
    api: async path => { calls.push({ path }); return { settings: { ...view.state.settings } }; },
    post: async (path, patch) => {
      calls.push({ path, patch: { ...patch } });
      return { settings: { ...view.state.settings, ...patch } };
    },
    refresh: async response => { calls.push({ refresh: response.settings }); },
  };
  view.SubHubSettingsBrowser.mount(options);
  view.state.settings = { auto_backup: true, check_interval_min: 5, clash_api_url: '', clash_secret_set: false, auto_sync_min: 0 };
  const save = changes => apply(Object.keys(changes), { ...view.state.settings, ...changes });
  return { ...view, save, calls, messages, options, restore: () => view.list.querySelector('button').events.click() };
}

function auditStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, value); },
    removeItem(key) { data.delete(key); },
    read() { return JSON.parse(data.get('subhub.settings-audit.v1.admin%20one') ?? 'null'); },
  };
}

test('audit preferences persist per account, re-evaluate existing entries and never opt into saving the audit log', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  assert.equal(view.preferences.hidden, false);
  assert.equal(view.threshold.value, '3');
  assert.equal(view.start.disabled, true);
  view.save({ check_interval_min: 10 });
  view.save({ check_interval_min: 15 });
  view.setThreshold(2);
  assert.equal(view.alerts.hidden, true);
  assert.match(view.alertStatus.textContent, /尚未保存/);
  view.saveAlerts.dispatch('click');
  assert.match(view.alerts.textContent, /检查间隔 2 次/);
  assert.equal(view.document.activeElement, view.threshold);
  assert.equal(storage.read(), null);
  assert.deepEqual(JSON.parse([...storage.data.values()][0]), { threshold: 2, quiet: false, start: '22:00', end: '07:00' });
  const reload = auditFixture({ storage });
  assert.equal(reload.threshold.value, '2');
  assert.equal(reload.audit.hidden, true);
  assert.equal(auditFixture({ storage, user: 'someone else' }).threshold.value, '3');
  view.resetAlerts.dispatch('click');
  assert.equal(view.threshold.value, '3');
  assert.equal(view.alerts.hidden, false);
  view.saveAlerts.dispatch('click');
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.timers.size, 0);
  assert.equal(storage.data.size, 0);
  assert.deepEqual(view.calls, []);
});

test('overnight quiet hours pause the warning at start and restore it on time while preserving masked sensitive labels', () => {
  const storage = auditStorage();
  const minute = 60000;
  const view = auditFixture({ storage, now: new Date(2026, 4, 1, 23, 57).getTime() });
  view.chooseDays(7);
  view.applyPolicy.dispatch('click');
  view.setQuiet('23:58', '00:02');
  assert.match(view.alertStatus.textContent, /持续到次日/);
  view.saveAlerts.dispatch('click');
  for (const check_interval_min of [10, 12, 14]) view.save({ check_interval_min, clash_api_url: 'PRIVATE_' + check_interval_min });
  const entries = storage.read();
  assert.equal(view.timers.size, 1);
  assert.match(view.alerts.textContent, /检查间隔 3 次/);
  view.advance(minute - 1);
  assert.equal(view.alerts.hidden, false);
  view.advance(1);
  assert.match(view.alertSummary.textContent, /静默中/);
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.alerts.textContent, '');
  assert.doesNotMatch(view.list.textContent, /PRIVATE|频繁变更/);
  assert.equal(view.list.querySelectorAll('.settings-audit-sensitive').length, 3);
  const reload = auditFixture({ storage, now: view.Date.now() + minute });
  assert.equal(reload.quiet.checked, true);
  assert.equal(reload.end.value, '00:02');
  assert.equal(reload.alerts.hidden, true);
  assert.equal(reload.timers.size, 1);
  reload.setThreshold(8);
  reload.advance(3 * minute - 1);
  assert.equal(reload.alerts.hidden, true);
  reload.advance(1);
  assert.doesNotMatch(reload.alertSummary.textContent, /静默中/);
  assert.match(reload.alerts.textContent, /检查间隔 3 次/);
  assert.equal(reload.threshold.value, '8');
  assert.equal(reload.timers.size, 1);
  reload.advance(5 * minute);
  assert.doesNotMatch(reload.alerts.textContent, /频繁变更/);
  assert.match(reload.alerts.textContent, /敏感项/);
  assert.deepEqual(storage.read(), entries);
  assert.doesNotMatch([...storage.data.values()].join(''), /PRIVATE/);
  reload.SubHubSettingsBrowser.clear();
  assert.equal(reload.timers.size, 0);
  assert.equal(reload.preferences.hidden, true);
  assert.equal(reload.alertSummary.textContent, '');
  assert.equal(reload.quiet.checked, false);
});

test('daytime quiet hours expire independently of audit cleanup and never revive expired records', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage, now: new Date(2026, 5, 9, 10, 5).getTime() });
  view.chooseDays(1);
  view.applyPolicy.dispatch('click');
  view.setQuiet('10:00', '11:00');
  view.saveAlerts.dispatch('click');
  view.save({ clash_secret_set: true });
  assert.equal(view.alerts.hidden, true);
  view.advance(55 * 60000);
  assert.match(view.alerts.textContent, /敏感项/);
  view.advance(23 * 3600000);
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.list.children.length, 1);
  assert.equal(view.timers.size, 1);
  view.advance(5 * 60000);
  assert.equal(view.audit.hidden, true);
  assert.deepEqual(storage.read().entries, []);
  view.advance(55 * 60000);
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.list.children.length, 0);
  assert.equal(view.timers.size, 0);
});

test('audit preferences reject invalid drafts, damaged storage, stale sessions, writes from other tabs and quota errors', () => {
  const storage = auditStorage();
  const key = 'subhub.settings-audit-alerts.v1.admin%20one';
  storage.setItem(key, JSON.stringify({ threshold: 100, quiet: true, start: '25:00', end: '25:00' }));
  const view = auditFixture({ storage });
  assert.equal(view.threshold.value, '3');
  assert.equal(view.quiet.checked, false);
  assert.match(view.alertStatus.textContent, /默认值/);
  view.saveAlerts.dispatch('click');
  assert.equal(storage.data.size, 0);
  for (const count of [1, 2.5, 21, '']) {
    view.setThreshold(count);
    assert.equal(view.saveAlerts.disabled, true);
    view.saveAlerts.dispatch('click');
    assert.equal(storage.data.size, 0);
  }
  view.setThreshold(20);
  for (const time of ['', '00:00', '24:00', '9:12']) {
    view.setQuiet(time, '00:00');
    assert.equal(view.saveAlerts.disabled, true);
    view.saveAlerts.dispatch('click');
    assert.equal(storage.data.size, 0);
  }
  view.setQuiet('10:00', '11:00');
  const other = auditFixture({ storage });
  other.setThreshold(4);
  other.saveAlerts.dispatch('click');
  view.saveAlerts.dispatch('click');
  assert.match(view.alertStatus.textContent, /其他页面/);
  assert.equal(JSON.parse(storage.getItem(key)).threshold, 4);
  other.context.authEpoch++;
  other.setThreshold(5);
  other.saveAlerts.dispatch('click');
  assert.equal(JSON.parse(storage.getItem(key)).threshold, 4);
  const quota = auditFixture({ storage: { ...storage, setItem() { throw Error('quota'); } } });
  quota.setThreshold(2);
  quota.saveAlerts.dispatch('click');
  assert.match(quota.alertStatus.textContent, /无法保存/);
  assert.match(quota.alertSummary.textContent, /≥ 4 次/);
});

test('audit flags repeated saves per field in a rolling window and drops the warning at the deadline', () => {
  const view = auditFixture();
  const minute = 60000;
  view.save({ check_interval_min: 10, auto_sync_min: 20, auto_backup: false });
  view.advance(minute);
  view.save({ check_interval_min: 15 });
  view.save({ auto_sync_min: 30 });
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.list.querySelectorAll('.settings-audit-flag').length, 0);
  view.save({ check_interval_min: 20 });
  assert.equal(view.alerts.hidden, false);
  assert.match(view.alerts.textContent, /最近 10 分钟频繁变更：检查间隔 3 次/);
  assert.doesNotMatch(view.alerts.textContent, /同步|备份/);
  assert.equal(view.list.querySelectorAll('.settings-audit-frequent').length, 3);
  assert.equal(view.list.querySelectorAll('.settings-audit-flag').length, 3);
  assert.equal(view.timers.size, 1);
  view.list.querySelector('button').focus();
  view.advance(9 * minute - 1);
  assert.equal(view.alerts.hidden, false);
  view.advance(1);
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.alerts.textContent, '');
  assert.equal(view.list.querySelectorAll('.settings-audit-flag').length, 0);
  assert.equal(view.document.activeElement, view.list.querySelector('button'));
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.calls, []);
});

test('audit flags sensitive changes even on secret replacement, and scopes mixed-entry warnings to the selected field', async () => {
  const view = auditFixture();
  for (const check_interval_min of [10, 20, 30]) {
    view.save({ check_interval_min, clash_api_url: `PRIVATE_${check_interval_min}`, clash_secret_set: true, clash_api_secret: 'PRIVATE_KEY' });
  }
  assert.equal(view.list.querySelectorAll('.settings-audit-sensitive').length, 3);
  assert.match(view.alerts.textContent, /有 3 条涉及敏感项/);
  assert.match(view.alerts.textContent, /Clash 访问密钥 3 次/);
  assert.match(view.list.querySelector('.settings-audit-flag').textContent, /敏感项变更 · 频繁变更/);
  assert.doesNotMatch(view.audit.textContent, /PRIVATE|clash_api_secret/);
  view.chooseField('check_interval_min');
  assert.equal(view.list.querySelectorAll('.settings-audit-frequent').length, 3);
  assert.doesNotMatch(view.list.textContent + view.alerts.textContent, /敏感项|密钥|接口地址/);
  view.chooseField('auto_backup');
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.timers.size, 0);
  view.chooseField('clash_secret_set');
  assert.equal(view.list.querySelector('button'), null);
  assert.equal(view.timers.size, 1);
  view.advance(600000);
  assert.match(view.alerts.textContent, /有 3 条涉及敏感项/);
  assert.doesNotMatch(view.alerts.textContent, /频繁/);
  assert.equal(view.list.querySelectorAll('.settings-audit-sensitive').length, 3);
  view.download.dispatch('click');
  const json = await view.downloads[0].blob.text();
  assert.doesNotMatch(json, /PRIVATE|密钥|敏感项|check_interval_min|clash_api_url/);
  assert.deepEqual(JSON.parse(json).entries[0].changes, { clash_secret_set: { before: true, after: true } });
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.alerts.textContent, '');
});

test('audit alert deadlines reuse the retention timer and do not alter the persisted history', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  view.chooseDays(1);
  view.applyPolicy.dispatch('click');
  for (const auto_sync_min of [10, 20, 30]) view.save({ auto_sync_min });
  const before = storage.read();
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.timers.size, 0);
  const other = auditFixture({ storage, user: 'someone else' });
  assert.equal(other.alerts.hidden, true);
  const reload = auditFixture({ storage });
  assert.match(reload.alerts.textContent, /订阅自动同步 3 次/);
  assert.equal(reload.timers.size, 1);
  reload.advance(600000);
  assert.equal(reload.alerts.hidden, true);
  assert.equal(reload.timers.size, 1);
  assert.deepEqual(storage.read(), before);
  reload.advance(86400000 - 600000);
  assert.equal(reload.timers.size, 0);
  assert.equal(reload.audit.hidden, true);
  assert.deepEqual(storage.read().entries, []);
});

test('alert log snapshots the triggering event, stays stable across preference and clock changes and locates the original', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const log = view.audit.querySelector('.settings-alert-log');
  const list = log.querySelector('ol');
  assert.equal(view.audit.querySelectorAll('.settings-alert-log').length, 1);
  view.save({ check_interval_min: 10 });
  view.save({ check_interval_min: 12 });
  assert.equal(list.children.length, 0);
  view.save({ check_interval_min: 15, auto_backup: false });
  assert.equal(list.children.length, 1);
  assert.match(list.textContent, /#3.*已触发.*频繁变更.*检查间隔 3 次（阈值 3 次）/);
  assert.doesNotMatch(list.textContent, /备份|12 → 15/);
  const locate = list.querySelector('button');
  locate.focus();
  view.advance(600000);
  assert.equal(view.alerts.hidden, true);
  assert.equal(view.document.activeElement, list.querySelector('button'));
  view.setThreshold(6);
  view.saveAlerts.dispatch('click');
  assert.match(list.textContent, /阈值 3 次/);
  view.save({ auto_backup: true });
  list.querySelector('button').dispatch('click');
  const located = view.list.querySelector('[data-audit-record="3"]');
  assert.equal(view.document.activeElement, located);
  assert.equal(located.tabIndex, -1);
  assert.deepEqual(view.calls, []);
  assert.equal(storage.read(), null);
  view.chooseField('auto_backup');
  assert.equal(list.children.length, 0);
  assert.match(log.textContent, /没有告警历史/);
  view.chooseField('all');
  assert.equal(list.children.length, 1);
  view.download.dispatch('click');
  assert.doesNotMatch(await view.downloads[0].blob.text(), /threshold|counts|alert|muted/);
});

test('alert history separates quiet changes and filters mixed fields without retaining or exposing sensitive values', () => {
  const storage = auditStorage();
  const start = new Date(2026, 4, 1, 23, 0).getTime();
  const view = auditFixture({ storage, now: start });
  view.chooseDays(1);
  view.applyPolicy.dispatch('click');
  view.setThreshold(2);
  view.setQuiet('22:00', '07:00');
  view.saveAlerts.dispatch('click');
  for (const check_interval_min of [15, 18]) {
    view.save({ check_interval_min, clash_api_url: `PRIVATE_${check_interval_min}`, clash_api_secret: 'PRIVATE', clash_secret_set: true });
  }
  assert.equal(view.alerts.hidden, true);
  assert.deepEqual(storage.read().entries[1].alert, {
    threshold: 2, muted: true, counts: { check_interval_min: 2, clash_api_url: 2, clash_secret_set: 2 },
  });
  const reload = auditFixture({ storage, now: start + 9 * 3600000 });
  reload.save({ clash_secret_set: true });
  const log = reload.audit.querySelector('.settings-alert-log');
  const list = log.querySelector('ol');
  const category = log.querySelector('select');
  const choose = kind => { category.value = kind; category.dispatch('change'); };
  assert.equal(list.children.length, 3);
  assert.match(list.children[0].textContent, /#3.*已触发.*敏感项变更/);
  choose('muted');
  assert.equal(list.children.length, 2);
  assert.match(list.children[0].textContent, /#2.*静默留痕.*敏感项变更.*频繁变更/);
  assert.doesNotMatch(list.textContent + JSON.stringify(storage.read()), /PRIVATE|clash_api_secret/);
  choose('frequent');
  assert.equal(list.children.length, 1);
  reload.chooseField('check_interval_min');
  assert.doesNotMatch(list.textContent, /敏感项|Clash|接口|密钥/);
  choose('sensitive');
  assert.equal(list.children.length, 0);
  reload.chooseField('clash_secret_set');
  assert.equal(list.children.length, 3);
  assert.doesNotMatch(list.textContent, /检查间隔|接口地址/);
  reload.advance(15 * 3600000);
  assert.equal(list.children.length, 1);
  assert.match(list.textContent, /#3/);
  const previous = list.querySelector('button');
  reload.SubHubSettingsBrowser.clear();
  assert.equal(category.value, 'all');
  assert.equal(list.textContent, '');
  assert.equal(log.open, false);
  previous.dispatch('click');
  assert.deepEqual(reload.calls, []);
  const other = auditFixture({ storage, user: 'other' });
  assert.equal(other.audit.querySelector('.settings-alert-log ol')?.textContent ?? '', '');
});

test('legacy and invalid alert snapshots keep the masked audit entry but never fabricate frequency history', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  view.chooseDays(7);
  view.applyPolicy.dispatch('click');
  for (const check_interval_min of [10, 11, 12]) view.save({ check_interval_min, clash_secret_set: true });
  const raw = storage.read();
  delete raw.entries[0].alert;
  raw.entries[1].alert = { threshold: 3, muted: false, counts: { check_interval_min: 21 } };
  raw.entries[2].alert = { threshold: 2, muted: true, counts: { PRIVATE: 2 } };
  storage.setItem('subhub.settings-audit.v1.admin%20one', JSON.stringify(raw));
  const next = auditFixture({ storage });
  const log = next.audit.querySelector('.settings-alert-log');
  assert.equal(next.list.children.length, 3);
  assert.match(log.querySelector('ol').textContent, /旧记录，静默状态未知/);
  assert.doesNotMatch(log.querySelector('ol').textContent, /PRIVATE|频繁变更|静默留痕/);
  assert.match(next.alerts.textContent, /检查间隔 3 次/);
  next.chooseField('check_interval_min');
  assert.equal(log.querySelector('ol').children.length, 0);
});

test('overview counts each alert once per category and affected field, then drills into the same records', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage, now: new Date(2026, 4, 1, 23, 0).getTime() });
  const overview = view.audit.querySelector('.settings-alert-overview');
  const log = view.audit.querySelector('.settings-alert-log');
  const metric = kind => overview.querySelector(`[data-alert-stat="${kind}"]`);
  assert.equal(overview.textContent, '');
  view.setThreshold(2);
  view.setQuiet('22:00', '07:00');
  view.saveAlerts.dispatch('click');
  view.save({ auto_sync_min: 21 });
  assert.equal(metric('all').disabled, true);
  view.save({ check_interval_min: 10, clash_api_url: 'PRIVATE_A', clash_secret_set: true });
  view.save({ check_interval_min: 20, clash_api_url: 'PRIVATE_B', clash_secret_set: true, auto_backup: false });
  view.advance(9 * 3600000);
  view.save({ clash_secret_set: true });
  assert.match(overview.textContent, /4 条本机记录中有 3 条告警/);
  assert.doesNotMatch(overview.textContent, /PRIVATE|备份|订阅自动同步|已设置|→/);
  assert.match(metric('all').textContent, /全部告警 · 3 条/);
  assert.match(metric('frequent').textContent, /频繁变更 · 1 条/);
  assert.match(metric('muted').textContent, /静默期间 · 2 条/);
  assert.match(metric('sensitive').textContent, /敏感项变更 · 3 条/);
  assert.match(metric('clash_secret_set').textContent, /访问密钥 · 3 条/);
  assert.match(metric('clash_api_url').textContent, /接口地址 · 2 条/);
  const stale = metric('clash_api_url');
  metric('muted').dispatch('click');
  assert.equal(log.open, true);
  assert.equal(log.querySelector('select').value, 'muted');
  assert.equal(log.querySelector('ol').children.length, 2);
  assert.equal(metric('muted').getAttribute('aria-pressed'), 'true');
  assert.equal(view.document.activeElement, log.querySelector('select'));
  metric('check_interval_min').dispatch('click');
  assert.equal(view.auditSelect.value, 'check_interval_min');
  assert.equal(log.querySelector('select').value, 'all');
  assert.equal(log.querySelector('ol').children.length, 1);
  assert.match(overview.textContent, /检查间隔.*2 条本机记录中有 1 条告警/);
  assert.doesNotMatch(overview.textContent + log.querySelector('ol').textContent, /Clash|PRIVATE/);
  assert.equal(metric('sensitive').disabled, true);
  stale.dispatch('click');
  assert.equal(view.auditSelect.value, 'check_interval_min');
  assert.equal(storage.read(), null);
  assert.deepEqual(view.calls, []);
  view.SubHubSettingsBrowser.clear();
  assert.equal(overview.textContent, '');
});

test('overview keeps keyboard focus and trigger-time counts as live thresholds change, including legacy alerts', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  view.chooseDays(7);
  view.applyPolicy.dispatch('click');
  for (const check_interval_min of [10, 11, 12]) view.save({ check_interval_min, clash_secret_set: true });
  const data = storage.read();
  delete data.entries[0].alert;
  storage.setItem('subhub.settings-audit.v1.admin%20one', JSON.stringify(data));
  const next = auditFixture({ storage });
  const overview = next.audit.querySelector('.settings-alert-overview');
  const metric = kind => overview.querySelector(`[data-alert-stat="${kind}"]`);
  metric('frequent').focus();
  next.advance(600000);
  assert.equal(next.document.activeElement, metric('frequent'));
  next.setThreshold(9);
  next.saveAlerts.dispatch('click');
  assert.equal(metric('muted').disabled, true);
  assert.match(metric('sensitive').textContent, /3 条/);
  assert.match(metric('frequent').textContent, /1 条/);
  assert.deepEqual(storage.read(), data);
  next.advance(7 * 86400000);
  assert.equal(overview.textContent, '');
});

function alertTrend(view) {
  const section = view.audit.querySelector('.settings-alert-trend');
  const log = view.audit.querySelector('.settings-alert-log');
  const [axis, range] = section.querySelectorAll('select');
  const result = section.querySelector('[role="status"]');
  const reset = section.querySelector('button');
  const comparison = section.querySelector('.settings-alert-comparison');
  const bars = () => section.querySelectorAll('[data-alert-time]');
  const values = () => bars().map(bar => bar.querySelector('strong').textContent);
  return { section, result, axis, range, log, reset, comparison,
    baseline: comparison.querySelector('select'), difference: comparison.querySelector('[role="status"]'),
    periods: () => comparison.querySelectorAll('[data-alert-period]'), bars, values, list: log.querySelector('ol') };
}

test('alert trend counts each retained record once, distinguishes missing days and zeroes, and drills into masked history', () => {
  const view = auditFixture({ storage: auditStorage(), now: Date.UTC(2026, 3, 30, 23, 58) });
  const graph = alertTrend(view);
  assert.equal(graph.section.hidden, true);
  view.save({ auto_sync_min: 9 });
  view.advance(2 * 60000);
  view.save({ clash_api_url: 'PRIVATE_A', clash_secret_set: true });
  view.save({ clash_api_url: 'PRIVATE_B', clash_secret_set: true });
  view.advance(2 * 86400000);
  view.save({ clash_secret_set: true });
  assert.equal(graph.section.hidden, false);
  assert.equal(graph.section.querySelector('.settings-alert-bars').tabIndex, 0);
  assert.equal(graph.range.disabled, true);
  assert.match(graph.range.textContent, /2026-04-27 至 2026-05-03/);
  assert.deepEqual(graph.values(), ['—', '—', '—', '0', '2', '—', '1']);
  const bars = graph.bars();
  assert.equal(bars[3].disabled, true);
  assert.match(bars[3].getAttribute('aria-label'), /2026-04-30 UTC.*1 条记录.*0 条/);
  assert.match(bars[5].getAttribute('aria-label'), /没有保留记录/);
  assert.equal(bars[4].querySelector('.settings-alert-track').children[0].style.height, '100%');
  assert.equal(bars[6].querySelector('.settings-alert-track').children[0].style.height, '50%');
  assert.match(graph.result.textContent, /图中 3 条，峰值 2 条/);
  bars[4].focus();
  bars[4].dispatch('click');
  assert.equal(graph.log.open, true);
  assert.equal(view.document.activeElement, graph.bars()[4]);
  assert.equal(graph.bars()[4].getAttribute('aria-pressed'), 'true');
  assert.equal(graph.list.children.length, 2);
  assert.match(graph.result.textContent, /2026-05-01 UTC 的 2 条/);
  assert.doesNotMatch(graph.section.textContent + graph.list.textContent, /PRIVATE|已设置|#4/);
  assert.equal(view.list.children.length, 4);
  graph.list.querySelector('button').dispatch('click');
  assert.equal(view.document.activeElement, view.list.querySelector('[data-audit-record="3"]'));
  graph.reset.dispatch('click');
  assert.equal(view.document.activeElement, graph.axis);
  assert.equal(graph.list.children.length, 3);
  bars[4].dispatch('click');
  assert.equal(graph.list.children.length, 3);
  assert.deepEqual(view.calls, []);
});

test('hourly alert trend jumps across empty intervals, preserves UTC boundaries and follows category and field filters', () => {
  const view = auditFixture({ storage: auditStorage(), now: Date.UTC(2026, 1, 28, 23, 59) });
  view.setThreshold(2);
  view.saveAlerts.dispatch('click');
  view.save({ check_interval_min: 10, clash_api_url: 'PRIVATE' });
  view.advance(60000);
  view.save({ check_interval_min: 20, clash_secret_set: true });
  view.advance(30 * 3600000);
  view.save({ clash_secret_set: true });
  const graph = alertTrend(view);
  graph.axis.value = 'hours';
  graph.axis.dispatch('change');
  assert.equal(graph.range.children.length, 2);
  assert.equal(graph.range.disabled, false);
  assert.deepEqual(graph.values(), ['—', '—', '—', '—', '—', '1']);
  graph.range.value = graph.range.children[1].value;
  graph.range.dispatch('change');
  assert.deepEqual(graph.values(), ['—', '—', '—', '—', '1', '1']);
  assert.match(graph.bars()[4].title, /2026-02-28 23:00 UTC/);
  assert.match(graph.bars()[5].title, /2026-03-01 00:00 UTC/);
  graph.bars()[4].dispatch('click');
  assert.match(graph.list.textContent, /#1/);
  const category = graph.log.querySelector('select');
  category.value = 'frequent';
  category.dispatch('change');
  assert.equal(graph.reset.hidden, true);
  assert.deepEqual(graph.values(), ['—', '—', '—', '—', '0', '1']);
  assert.match(graph.list.textContent, /#2/);
  view.chooseField('clash_secret_set');
  assert.equal(graph.range.value, '');
  assert.match(graph.result.textContent, /频繁变更 · 图中 0 条/);
  view.audit.querySelector('[data-alert-stat="sensitive"]').dispatch('click');
  assert.equal(graph.list.children.length, 2);
  graph.bars()[5].dispatch('click');
  assert.equal(graph.list.children.length, 1);
  graph.bars()[5].dispatch('click');
  assert.equal(graph.list.children.length, 2);
  view.chooseField('auto_backup');
  assert.equal(graph.section.hidden, true);
  assert.deepEqual(graph.bars(), []);
  assert.equal(graph.range.children.length, 0);
});

test('trend uses retained alert snapshots, clears expired selections and cannot reopen across accounts', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  view.chooseDays(7);
  view.applyPolicy.dispatch('click');
  view.setThreshold(2);
  view.saveAlerts.dispatch('click');
  view.save({ auto_sync_min: 10 });
  view.save({ auto_sync_min: 20 });
  view.advance(86400000);
  view.save({ clash_api_url: 'PRIVATE' });
  const graph = alertTrend(view);
  graph.bars()[5].dispatch('click');
  view.setThreshold(10);
  view.saveAlerts.dispatch('click');
  assert.equal(graph.list.children.length, 1);
  assert.match(graph.list.textContent, /#2/);
  assert.equal(storage.read().entries.length, 3);
  view.advance(6 * 86400000);
  assert.equal(graph.reset.hidden, true);
  assert.equal(graph.bars()[5].disabled, true);
  assert.match(graph.list.textContent, /#3/);
  const button = graph.bars()[6];
  view.context.authEpoch++;
  view.SubHubSettingsBrowser.clear();
  assert.equal(graph.section.hidden, true);
  assert.equal(graph.range.textContent, '');
  assert.equal(graph.result.textContent, '');
  assert.deepEqual(graph.bars(), []);
  button.dispatch('click');
  assert.equal(graph.log.open, false);
  assert.deepEqual(view.calls, []);
});

test('alert comparison shows adjacent UTC periods, true zero rates, signed deltas, and period drilldown', () => {
  const view = auditFixture({ storage: auditStorage(), now: Date.UTC(2026, 3, 25, 8) });
  view.setThreshold(2);
  view.saveAlerts.dispatch('click');
  view.save({ check_interval_min: 15 });
  view.advance(6 * 86400000);
  view.save({ auto_backup: false });
  view.advance(86400000);
  view.save({ auto_sync_min: 10 });
  view.save({ auto_sync_min: 20 });

  const graph = alertTrend(view);
  const periods = graph.periods();
  assert.equal(periods.length, 2);
  assert.match(periods[0].textContent, /本期.*全部告警 1 条.*占比 33\.3%.*覆盖 2\/7 天/);
  assert.match(periods[1].textContent, /上期.*全部告警 0 条.*2026-04-19 至 2026-04-25 UTC.*占比 0%.*覆盖 1\/7 天/);
  assert.equal(periods[1].disabled, true);
  assert.match(graph.difference.textContent, /较上期：全部告警 \+1 条 · 占比 \+33\.3 个百分点/);
  assert.equal(graph.baseline.disabled, true);
  assert.match(graph.baseline.children[0].textContent, /紧邻上期/);
  assert.doesNotMatch(graph.comparison.textContent, /PRIVATE|10 → 20|#4/);
  periods[0].focus();
  periods[0].dispatch('click');
  assert.equal(graph.log.open, true);
  assert.equal(graph.list.children.length, 1);
  assert.match(graph.result.textContent, /历史仅显示本期 2026-04-26 至 2026-05-02 UTC 的 1 条/);
  assert.equal(graph.bars().at(-1).getAttribute('aria-pressed'), 'false');
  assert.equal(view.document.activeElement, graph.periods()[0]);
  assert.equal(graph.periods()[0].getAttribute('aria-pressed'), 'true');
  graph.list.querySelector('button').dispatch('click');
  const record = view.audit.querySelector('[data-audit-record="4"]');
  assert.equal(record.tabIndex, -1);
  assert.equal(view.document.activeElement, record);
  assert.deepEqual(view.calls, []);
});

test('alert comparison keeps hourly UTC windows aligned over midnight and marks empty periods', () => {
  const view = auditFixture({ storage: auditStorage(), now: Date.UTC(2026, 3, 2, 0) });
  view.setThreshold(2);
  view.saveAlerts.dispatch('click');
  view.advance(23 * 3600000);
  view.save({ clash_api_url: 'PRIVATE' });
  view.advance(9 * 3600000);
  view.save({ auto_sync_min: 10 });
  view.save({ auto_sync_min: 20 });

  const graph = alertTrend(view);
  graph.axis.value = 'hours';
  graph.axis.dispatch('change');
  const periods = graph.periods();
  assert.equal(periods.length, 2);
  assert.match(periods[0].textContent, /本期.*1 条.*2026-04-03 03:00 至 2026-04-03 08:00 UTC.*占比 50%/);
  assert.match(periods[1].textContent, /上期.*1 条.*2026-04-02 21:00 至 2026-04-03 02:00 UTC.*占比 100%/);
  assert.match(graph.difference.textContent, /占比 -50 个百分点/);
  periods[1].dispatch('click');
  assert.equal(graph.list.children.length, 1);
  assert.match(graph.list.textContent, /#1.*Clash 接口地址/);
  assert.doesNotMatch(graph.comparison.textContent + graph.list.textContent, /PRIVATE|auto_sync_min：/);

  view.advance(20 * 86400000);
  view.save({ auto_backup: false });
  graph.axis.value = 'days';
  graph.axis.dispatch('change');
  const updated = graph.periods();
  assert.match(updated[0].textContent, /本期.*全部告警 0 条.*占比 0%/);
  assert.match(updated[1].textContent, /上期.*没有保留记录.*占比 —/);
  assert.match(graph.difference.textContent, /上期没有保留记录，无法计算差值/);
  assert.equal(graph.baseline.disabled, false);
  graph.baseline.value = graph.baseline.children[1].value;
  graph.baseline.dispatch('change');
  assert.match(graph.periods()[1].textContent, /对比期.*1 条.*2026-04-03 至 2026-04-09 UTC.*占比 50%/);
  assert.match(graph.difference.textContent, /较对比期：全部告警 -1 条 · 占比 -50 个百分点/);
  assert.doesNotMatch(graph.comparison.textContent, /NaN|Infinity/);
});

test('period and bar drilldowns are exclusive, resettable and never revive a stale selection', () => {
  const view = auditFixture({ storage: auditStorage() });
  view.save({ clash_secret_set: true });
  view.save({ auto_sync_min: 10 });
  view.save({ auto_backup: false });
  view.advance(7 * 86400000);
  view.save({ clash_secret_set: true });
  view.save({ clash_secret_set: true });
  view.save({ auto_sync_min: 15 });
  const graph = alertTrend(view);
  assert.match(graph.difference.textContent, /全部告警 \+1 条 · 占比 \+33\.3 个百分点/);
  graph.bars().at(-1).dispatch('click');
  assert.equal(graph.list.children.length, 2);
  const previous = graph.periods()[1];
  previous.dispatch('click');
  assert.equal(graph.list.children.length, 1);
  assert.match(graph.list.textContent, /#1/);
  assert.equal(graph.reset.hidden, false);
  assert.equal(graph.bars().at(-1).getAttribute('aria-pressed'), 'false');
  graph.bars().at(-1).dispatch('click');
  assert.equal(graph.periods()[1].getAttribute('aria-pressed'), 'false');
  assert.equal(graph.list.children.length, 2);
  graph.periods()[1].dispatch('click');
  graph.reset.dispatch('click');
  assert.equal(view.document.activeElement, graph.axis);
  assert.equal(graph.reset.hidden, true);
  assert.equal(graph.list.children.length, 3);
  previous.dispatch('click');
  assert.equal(graph.list.children.length, 3);
  graph.periods()[1].dispatch('click');
  const category = graph.log.querySelector('select');
  category.value = 'sensitive';
  category.dispatch('change');
  assert.equal(graph.reset.hidden, true);
  assert.equal(graph.list.children.length, 3);
  assert.match(graph.difference.textContent, /敏感项变更 \+1 条/);
  const stale = graph.periods()[0];
  view.context.authEpoch++;
  view.SubHubSettingsBrowser.clear();
  stale.dispatch('click');
  assert.equal(graph.log.open, false);
  assert.equal(graph.periods().length, 0);
  assert.equal(graph.difference.textContent, '');
  assert.equal(graph.baseline.children.length, 0);
  assert.deepEqual(view.calls, []);
});

test('alert exports follow the filtered full periods even after drilling into one bar', async () => {
  const view = auditFixture({ storage: auditStorage(), now: Date.UTC(2026, 3, 25, 8) });
  view.setThreshold(2);
  view.saveAlerts.dispatch('click');
  view.save({ check_interval_min: 13, clash_api_url: 'PRIVATE' });
  view.advance(6 * 86400000);
  view.save({ check_interval_min: 15 });
  view.advance(86400000);
  view.save({ check_interval_min: 27 });
  view.save({ check_interval_min: 29, clash_secret_set: true });
  const graph = alertTrend(view);
  const buttons = graph.comparison.querySelectorAll('[data-alert-export]');
  assert.deepEqual(buttons.map(button => button.dataset.alertExport), ['json', 'csv']);
  view.chooseField('check_interval_min');
  const category = graph.log.querySelector('select');
  category.value = 'frequent';
  category.dispatch('change');
  graph.bars().at(-1).dispatch('click');
  assert.equal(graph.list.children.length, 1);
  for (const button of buttons) {
    assert.equal(button.getAttribute('aria-describedby'), 'settingsAlertExportScope');
    button.focus();
    button.dispatch('click');
    assert.equal(view.document.activeElement, button);
  }
  const [json, csv] = view.downloads;
  assert.equal(json.name, 'subhub-settings-alert-comparison-2026-05-02.json');
  assert.equal(csv.name, 'subhub-settings-alert-comparison-2026-05-02.csv');
  const content = await json.blob.text();
  assert.doesNotMatch(content, /PRIVATE|admin|Clash|secret|before|after|changes|threshold|owner|label/);
  const report = JSON.parse(content);
  assert.equal(report.schema, 'subhub.settings-alert-comparison.v1');
  assert.equal(report.field, '检查间隔');
  assert.equal(report.category, '频繁变更');
  assert.equal(report.unit, 'day');
  assert.equal(report.window_size, 7);
  assert.deepEqual(report.periods, [
    { period: '本期', start_utc: '2026-04-26T00:00:00.000Z', end_exclusive_utc: '2026-05-03T00:00:00.000Z',
      covered_units: 2, records: 3, alerts: 1, alert_percent: 33.3 },
    { period: '上期', start_utc: '2026-04-19T00:00:00.000Z', end_exclusive_utc: '2026-04-26T00:00:00.000Z',
      covered_units: 1, records: 1, alerts: 0, alert_percent: 0 },
  ]);
  assert.deepEqual(report.delta, { alerts: 1, percentage_points: 33.3 });
  assert.equal(csv.blob.type, 'text/csv;charset=utf-8');
  const lines = (await csv.blob.text()).trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /delta_alerts,delta_percentage_points$/);
  assert.match(lines[1], /^"检查间隔","频繁变更","day",7,"本期",.+,2,3,1,33\.3,1,33\.3$/);
  assert.match(lines[2], /"上期",.+,1,1,0,0,,$/);

  const template = graph.comparison.querySelectorAll('select')[1];
  const [jsonButton, csvButton] = buttons;
  template.value = 'brief';
  template.dispatch('change');
  assert.match(graph.comparison.textContent, /仅保留告警数、占比及其差值/);
  assert.match(graph.comparison.querySelector('code').textContent, /delta_alerts, delta_percentage_points$/);
  jsonButton.dispatch('click');
  csvButton.dispatch('click');
  const brief = JSON.parse(await view.downloads[2].blob.text());
  assert.equal(view.downloads[2].name, 'subhub-settings-alert-comparison-brief-2026-05-02.json');
  assert.deepEqual(brief.periods[0], { period: '本期', start_utc: '2026-04-26T00:00:00.000Z', end_exclusive_utc: '2026-05-03T00:00:00.000Z', alerts: 1, alert_percent: 33.3 });
  assert.deepEqual(brief.delta, { alerts: 1, percentage_points: 33.3 });
  assert.doesNotMatch(JSON.stringify(brief), /covered_units|records|PRIVATE|admin/);
  assert.match(await view.downloads[3].blob.text(), /^field,category,unit,window_size,period,start_utc,end_exclusive_utc,alerts,alert_percent,delta_alerts,delta_percentage_points/);

  template.value = 'coverage';
  template.dispatch('change');
  jsonButton.dispatch('click');
  csvButton.dispatch('click');
  const coverage = JSON.parse(await view.downloads[4].blob.text());
  assert.equal(view.downloads[4].name, 'subhub-settings-alert-comparison-coverage-2026-05-02.json');
  assert.deepEqual(coverage.periods[0], { period: '本期', start_utc: '2026-04-26T00:00:00.000Z', end_exclusive_utc: '2026-05-03T00:00:00.000Z', covered_units: 2, records: 3, alerts: 1 });
  assert.deepEqual(coverage.delta, { alerts: 1 });
  assert.doesNotMatch(JSON.stringify(coverage), /alert_percent|percentage_points|PRIVATE|admin/);
  assert.match(await view.downloads[5].blob.text(), /^field,category,unit,window_size,period,start_utc,end_exclusive_utc,covered_units,records,alerts,delta_alerts/);
  assert.equal(view.blobs.size, 0);
  assert.deepEqual(view.calls, []);
});

test('alert downloads distinguish missing samples from zeroes and use the selected earlier UTC window', async () => {
  const view = auditFixture({ storage: auditStorage(), now: Date.UTC(2026, 4, 2, 23, 30) });
  view.save({ clash_api_url: 'PRIVATE' });
  view.advance(13 * 3600000);
  view.save({ auto_sync_min: 10 });
  const graph = alertTrend(view);
  graph.axis.value = 'hours';
  graph.axis.dispatch('change');
  const [json, csv] = graph.comparison.querySelectorAll('[data-alert-export]');
  json.dispatch('click');
  csv.dispatch('click');
  const report = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(report.unit, 'hour');
  assert.equal(report.window_size, 6);
  assert.equal(report.periods[0].alert_percent, 0);
  assert.deepEqual(report.periods[1], {
    period: '上期', start_utc: '2026-05-03T01:00:00.000Z', end_exclusive_utc: '2026-05-03T07:00:00.000Z',
    covered_units: 0, records: 0, alerts: null, alert_percent: null,
  });
  assert.equal(report.delta, null);
  const rows = (await view.downloads[1].blob.text()).trim().split('\r\n');
  assert.match(rows[1], /,1,1,0,0,,$/);
  assert.match(rows[2], /,0,0,,,,$/);
  graph.baseline.value = graph.baseline.children[1].value;
  graph.baseline.dispatch('change');
  json.dispatch('click');
  const earlier = JSON.parse(await view.downloads[2].blob.text());
  assert.equal(earlier.periods[1].period, '对比期');
  assert.equal(earlier.periods[1].start_utc, '2026-05-02T19:00:00.000Z');
  assert.deepEqual(earlier.delta, { alerts: -1, percentage_points: -100 });
  view.chooseField('auto_backup');
  assert.deepEqual(graph.comparison.querySelectorAll('[data-alert-export]'), []);
  view.chooseField('all');
  json.dispatch('click');
  assert.equal(view.downloads.length, 3);
});

test('alert comparison exports recheck expiry, account and permissions and release failed downloads', async () => {
  const view = auditFixture({ storage: auditStorage() });
  view.chooseDays(1);
  view.applyPolicy.dispatch('click');
  view.save({ check_interval_min: 12 });
  view.advance(9 * 3600000);
  view.save({ clash_api_url: 'PRIVATE' });
  const graph = alertTrend(view);
  const button = graph.comparison.querySelector('[data-alert-export]');
  view.setAdmin(false);
  button.dispatch('click');
  view.setAdmin(true);
  view.state.me.id = 'other';
  button.dispatch('click');
  view.state.me.id = 'admin one';
  view.advance(15 * 3600000, false);
  button.dispatch('click');
  assert.match(graph.comparison.textContent, /请核对更新后的周期/);
  assert.equal(view.downloads.length, 0);
  button.dispatch('click');
  assert.equal(JSON.parse(await view.downloads[0].blob.text()).periods[0].records, 1);
  const create = view.document.createElement;
  view.document.createElement = tag => {
    const node = create(tag);
    if (tag === 'a') node.click = () => { throw Error('PRIVATE'); };
    return node;
  };
  button.dispatch('click');
  assert.equal(view.blobs.size, 0);
  assert.match(graph.comparison.textContent, /无法下载/);
  assert.doesNotMatch(graph.comparison.textContent, /PRIVATE/);
  view.document.createElement = create;
  view.context.authEpoch++;
  button.dispatch('click');
  view.SubHubSettingsBrowser.clear();
  button.dispatch('click');
  assert.equal(view.downloads.length, 1);
  assert.deepEqual(view.calls, []);
});

test('audit cleanup requires confirmation for all affected entries and keeps a cancelled preview read-only', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  view.chooseDays(30);
  view.applyPolicy.dispatch('click');
  view.save({ clash_api_url: 'PRIVATE', auto_backup: false });
  view.advance(86400000);
  view.save({ check_interval_min: 25 });
  view.chooseField('check_interval_min');
  const before = storage.read();
  view.chooseDays(1);
  const cleanup = view.policy.querySelector('.settings-audit-cleanup');
  assert.equal(cleanup.children.length, 1);
  assert.match(cleanup.textContent, /#1.*Clash 接口地址.*每日自动备份.*超过 1 天/);
  assert.doesNotMatch(cleanup.textContent, /PRIVATE|#2|已设置/);
  view.options.confirm = async (title, message) => {
    assert.equal(view.days.disabled, true);
    assert.equal(view.applyPolicy.disabled, true);
    assert.match(title, /清理审计记录/);
    assert.match(message, /涉及 #1/);
    assert.doesNotMatch(message, /PRIVATE|#2/);
    return false;
  };
  await view.applyPolicy.events.click();
  assert.equal(view.days.disabled, false);
  assert.equal(cleanup.hidden, false);
  assert.deepEqual(storage.read(), before);
  view.options.confirm = async () => true;
  await view.applyPolicy.events.click();
  assert.equal(cleanup.hidden, true);
  assert.deepEqual(storage.read().entries.map(item => item.id), [2]);
  view.chooseDays(0);
  assert.match(cleanup.textContent, /#2.*仅移除本机存档/);
  await view.applyPolicy.events.click();
  assert.equal(view.list.children.length, 1);
  assert.equal(storage.read(), null);
});

test('audit cleanup duration persists per account separately from retention and only affects new recoveries', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const duration = view.policy.querySelector('#settingsAuditDuration');
  assert.equal(view.policy.querySelectorAll('.settings-audit-duration').length, 1);
  assert.equal(duration.value, '60');
  assert.deepEqual(duration.children.map(option => option.value), ['15', '30', '60', '120', '300']);
  assert.equal(duration.getAttribute('aria-describedby'), 'settingsAuditDurationHint');
  view.save({ auto_sync_min: 22, clash_secret_set: true });
  view.advance(86400000);
  view.chooseDays(1);
  duration.value = '15';
  duration.dispatch('change');
  assert.match(view.preview.textContent, /15 秒内可撤销/);
  assert.equal(storage.read(), null);
  assert.deepEqual([...storage.data.values()], ['15']);
  assert.equal(auditFixture({ storage }).policy.querySelector('#settingsAuditDuration').value, '15');
  assert.equal(auditFixture({ storage, user: 'other' }).policy.querySelector('#settingsAuditDuration').value, '60');
  view.options.confirm = async (_title, message) => {
    assert.match(message, /15 秒内可撤销/);
    assert.equal(duration.disabled, true);
    duration.value = '300';
    duration.dispatch('change');
    assert.equal(duration.value, '15');
    return true;
  };
  await view.applyPolicy.events.click();
  assert.equal(duration.disabled, false);
  const undo = view.policy.querySelector('.settings-audit-recovery').querySelector('button');
  duration.value = '120';
  duration.dispatch('change');
  view.advance(15000, false);
  undo.dispatch('click');
  assert.equal(view.policy.querySelector('.settings-audit-recovery'), null);
  assert.deepEqual(storage.read().entries, []);
  assert.deepEqual(view.calls, []);
});

test('audit cleanup presets are accessible buttons and near-expiry reminders preserve the recovery deadline', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const duration = view.policy.querySelector('#settingsAuditDuration');
  const buttons = view.policy.querySelector('.settings-audit-presets').querySelectorAll('button');
  assert.deepEqual(buttons.map(button => button.textContent), ['快速 · 15 秒', '均衡 · 1 分钟', '从容 · 5 分钟']);
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'true');
  buttons[2].dispatch('click');
  assert.equal(duration.value, '300');
  assert.equal(buttons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(storage.getItem('subhub.audit-cleanup-seconds.v1.admin%20one'), '300');
  view.chooseDays(7);
  view.applyPolicy.dispatch('click');
  view.save({ auto_sync_min: 10 });
  view.advance(86400000);
  view.chooseDays(1);
  await view.applyPolicy.events.click();
  assert.equal(view.policy.querySelector('.settings-audit-recovery') !== null, true);
  buttons[0].dispatch('click');
  assert.equal(duration.value, '15');
  assert.equal(view.policy.querySelector('.settings-audit-recovery') !== null, true);
  view.advance(290000);
  const reminder = view.policy.querySelector('summary').querySelector('.settings-audit-reminder');
  assert.match(reminder.textContent, /即将到期/);
  assert.equal(view.policy.querySelector('.settings-audit-recovery') !== null, true);
  view.advance(10000);
  assert.equal(view.policy.querySelector('.settings-audit-recovery'), null);
  assert.match(reminder.textContent, /窗口已结束/);
  assert.equal(view.timers.size, 0);
  assert.equal(storage.read().entries.length, 0);
  assert.deepEqual(view.calls, []);
});

test('audit recovery ignores invalid preferences, tolerates quota errors and keeps long-window restoration in memory', async () => {
  const storage = auditStorage();
  const key = 'subhub.audit-cleanup-seconds.v1.admin%20one';
  storage.setItem(key, '99999');
  const save = storage.setItem;
  storage.setItem = (name, value) => {
    if (name === key) throw Error('quota');
    save(name, value);
  };
  const view = auditFixture({ storage });
  const duration = view.policy.querySelector('#settingsAuditDuration');
  assert.equal(duration.value, '60');
  duration.value = '0';
  duration.dispatch('change');
  assert.equal(duration.value, '60');
  duration.value = '300';
  duration.dispatch('change');
  assert.match(view.policy.textContent, /无法保存，时长仅本页有效/);
  view.save({ clash_secret_set: true });
  view.advance(86400000);
  view.chooseDays(1);
  await view.applyPolicy.events.click();
  assert.match(view.messages[0].description, /300 秒/);
  assert.equal(view.audit.hidden, true);
  view.advance(299999);
  view.policy.querySelector('.settings-audit-recovery').querySelector('button').dispatch('click');
  assert.equal(storage.read(), null);
  assert.match(alertTrend(view).result.textContent, /图中 1 条/);
  assert.equal(duration.value, '300');
  view.context.authEpoch++;
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.policy.querySelector('#settingsAuditDuration'), null);
  duration.value = '60';
  duration.dispatch('change');
  assert.equal(storage.getItem(key), '99999');
});

async function trimmedAudit({ days = 7, age = 86400000 } = {}) {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  if (days) {
    view.chooseDays(days);
    view.applyPolicy.dispatch('click');
  }
  view.save({ clash_api_url: 'PRIVATE', check_interval_min: 12 });
  const previous = storage.read();
  view.advance(age);
  view.chooseDays(1);
  assert.match(view.preview.textContent, /60 秒内可撤销/);
  await view.applyPolicy.events.click();
  const box = view.policy.querySelector('.settings-audit-recovery');
  return { ...view, storage, previous, box, undo: box.querySelector('button') };
}

test('audit reminder changes take effect immediately and cannot move the recovery deadline', async () => {
  const view = await trimmedAudit();
  const select = view.policy.querySelector('#settingsAuditReminder');
  const reminder = view.policy.querySelector('.settings-audit-reminder');
  const setLead = value => { select.value = value; select.dispatch('change'); };
  assert.equal(select.value, '10');
  assert.deepEqual(select.children.map(option => option.value), ['0', '5', '10', '30', '60']);
  assert.equal(select.getAttribute('aria-describedby'), 'settingsAuditReminderHint');
  const deadline = view.Date.now() + 60000;
  setLead('30');
  assert.deepEqual([...view.timers.values()], [deadline - 30000]);
  view.advance(30000);
  assert.match(reminder.textContent, /即将到期/);
  setLead('0');
  assert.equal(reminder.textContent, '');
  assert.deepEqual([...view.timers.values()], [deadline]);
  view.advance(15000);
  setLead('60');
  assert.match(reminder.textContent, /即将到期/);
  assert.match(view.policy.querySelector('#settingsAuditReminderHint').textContent, /立即提醒/);
  setLead('5');
  assert.equal(reminder.textContent, '');
  view.advance(10000);
  assert.match(reminder.textContent, /即将到期/);
  setLead('0');
  view.advance(5000);
  assert.match(reminder.textContent, /窗口已结束/);
  assert.equal(view.timers.size, 0);
  view.undo.dispatch('click');
  assert.deepEqual(view.storage.read(), { version: 1, days: 1, entries: [] });
  assert.deepEqual(view.calls, []);
});

test('audit reminder preference is per account, locked during confirmation and usable without storage', async () => {
  const key = 'subhub.audit-cleanup-reminder.v1.admin%20one';
  const storage = auditStorage();
  storage.setItem(key, '5000');
  const view = auditFixture({ storage });
  const select = view.policy.querySelector('#settingsAuditReminder');
  const setLead = value => { select.value = value; select.dispatch('change'); };
  assert.equal(select.value, '10');
  setLead('30');
  assert.equal(auditFixture({ storage }).policy.querySelector('#settingsAuditReminder').value, '30');
  assert.equal(auditFixture({ storage, user: 'other' }).policy.querySelector('#settingsAuditReminder').value, '10');
  setLead('abc');
  assert.equal(select.value, '30');
  view.save({ check_interval_min: 12 });
  view.advance(86400000);
  view.chooseDays(1);
  view.options.confirm = async () => {
    assert.equal(select.disabled, true);
    setLead('5');
    assert.equal(select.value, '30');
    return false;
  };
  await view.applyPolicy.events.click();
  assert.equal(select.disabled, false);
  setLead('10');
  assert.equal(storage.data.size, 0);
  storage.setItem = () => { throw Error('PRIVATE'); };
  setLead('0');
  assert.equal(select.value, '0');
  assert.match(view.policy.textContent, /无法保存，提醒仅本页有效/);
  assert.doesNotMatch(view.policy.textContent, /PRIVATE/);
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.policy.querySelector('#settingsAuditReminder'), null);
  setLead('10');
  assert.deepEqual(view.calls, []);
});

test('reminder preference JSON is privacy-scoped, previewed, revalidated and synchronized across tabs', async () => {
  const storage = auditStorage();
  const auditKey = 'subhub.audit-cleanup-reminder.v1.admin%20one';
  const nodeKey = 'subhub.node-cleanup-reminder.v1.admin%20one';
  storage.setItem(auditKey, '30');
  storage.setItem(nodeKey, '5');
  const view = auditFixture({ storage });
  const transfer = view.policy.querySelector('.settings-reminder-transfer');
  const exportButton = transfer.querySelector('button');
  const file = transfer.querySelectorAll('input').find(input => input.type === 'file');
  const apply = transfer.querySelectorAll('button')[1];
  exportButton.dispatch('click');
  const exported = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(view.downloads[0].name, 'subhub-panel-reminder-preferences-2026-05-01.json');
  assert.deepEqual(exported, {
    schema: 'subhub.panel-reminder-preferences.v1', version: 1,
    reminders: { auditCleanupSeconds: '30', nodeCleanupSeconds: '5' },
  });
  assert.doesNotMatch(JSON.stringify(exported), /admin|history|account|audit\.v1/);

  const incoming = JSON.stringify({ schema: 'subhub.panel-reminder-preferences.v1', version: 1,
    reminders: { auditCleanupSeconds: '60', nodeCleanupSeconds: '0' } });
  file.files = [{ size: Buffer.byteLength(incoming), text: async () => incoming }];
  await file.events.change();
  assert.match(transfer.textContent, /改名提醒 提前 5 秒 → 关闭.*审计提醒 提前 30 秒 → 提前 60 秒/);
  assert.equal(apply.disabled, false);
  storage.setItem(nodeKey, '10');
  apply.dispatch('click');
  assert.equal(apply.disabled, true);
  assert.equal(storage.getItem(auditKey), '30');
  assert.equal(storage.getItem(nodeKey), '10');
  assert.match(transfer.textContent, /本机提醒偏好已更改/);

  file.files = [{ size: Buffer.byteLength(incoming), text: async () => incoming }];
  await file.events.change();
  apply.dispatch('click');
  assert.equal(storage.getItem(auditKey), '60');
  assert.equal(storage.getItem(nodeKey), '0');
  assert.equal(view.policy.querySelector('#settingsAuditReminder').value, '60');
  assert.match(transfer.textContent, /已应用到当前账号本机/);

  storage.setItem(auditKey, '5');
  view.windowEvents.get('storage')({ key: auditKey, newValue: '5' });
  assert.equal(view.policy.querySelector('#settingsAuditReminder').value, '5');
  storage.setItem('subhub.audit-cleanup-reminder.v1.other', '30');
  view.windowEvents.get('storage')({ key: 'subhub.audit-cleanup-reminder.v1.other', newValue: '30' });
  assert.equal(view.policy.querySelector('#settingsAuditReminder').value, '5');
  storage.removeItem(auditKey);
  storage.removeItem(nodeKey);
  view.windowEvents.get('storage')({ key: null });
  assert.equal(view.policy.querySelector('#settingsAuditReminder').value, '10');

  const invalid = JSON.stringify({ schema: 'subhub.panel-reminder-preferences.v1', version: 1,
    reminders: { auditCleanupSeconds: '999', nodeCleanupSeconds: '10' }, extra: true });
  file.files = [{ size: Buffer.byteLength(invalid), text: async () => invalid }];
  await file.events.change();
  assert.equal(apply.disabled, true);
  assert.match(transfer.textContent, /文件内容无效/);
  file.files = [{ size: 8193, text: async () => incoming }];
  await file.events.change();
  assert.match(transfer.textContent, /超过 8 KiB/);
  assert.deepEqual(view.calls, []);
});

test('reminder imports resolve conflicts independently and can retain all local values without writes', async () => {
  for (const retained of ['node', 'audit', 'both']) {
    const storage = auditStorage();
    const nodeKey = 'subhub.node-cleanup-reminder.v1.admin%20one';
    const auditKey = 'subhub.audit-cleanup-reminder.v1.admin%20one';
    storage.setItem(nodeKey, '5');
    storage.setItem(auditKey, '30');
    const view = auditFixture({ storage });
    let notifications = 0;
    view.context.SubHubNodeBatchEdit = { remindersChanged() { notifications++; } };
    const transfer = view.policy.querySelector('.settings-reminder-transfer');
    const file = transfer.querySelector('input');
    const apply = transfer.querySelectorAll('button')[1];
    const resolutions = transfer.querySelector('fieldset');
    assert.equal(resolutions.hidden, true);
    const incoming = JSON.stringify({ schema: 'subhub.panel-reminder-preferences.v1', version: 1,
      reminders: { nodeCleanupSeconds: '0', auditCleanupSeconds: '60' } });
    file.files = [{ size: incoming.length, text: async () => incoming }];
    await file.events.change();
    assert.equal(resolutions.hidden, false);
    const choices = resolutions.querySelectorAll('select');
    assert.deepEqual(choices.map(choice => choice.value), ['import', 'import']);
    assert.match(resolutions.querySelectorAll('label')[0].textContent, /改名撤销提醒/);
    assert.match(resolutions.querySelectorAll('label')[1].textContent, /审计撤销提醒/);
    if (retained !== 'audit') choices[0].value = 'local';
    if (retained !== 'node') choices[1].value = 'local';
    const writes = [];
    const write = storage.setItem;
    storage.setItem = (key, value) => { writes.push(key); write(key, value); };
    apply.dispatch('click');
    assert.equal(storage.getItem(nodeKey), retained === 'audit' ? '0' : '5');
    assert.equal(storage.getItem(auditKey), retained === 'node' ? '60' : '30');
    assert.equal(view.policy.querySelector('#settingsAuditReminder').value, retained === 'node' ? '60' : '30');
    assert.equal(notifications, retained === 'audit' ? 1 : 0);
    assert.deepEqual(writes, retained === 'node' ? [auditKey] : retained === 'audit' ? [nodeKey] : []);
    assert.match(transfer.textContent, retained === 'both' ? /已保留两项本机/ : /已按逐项选择/);
    assert.equal(resolutions.hidden, true);
    assert.equal(apply.disabled, true);
    assert.deepEqual(view.calls, []);
  }
});

test('reminder conflict choices reject invalid selections and roll back a partial storage failure', async () => {
  const storage = auditStorage();
  const nodeKey = 'subhub.node-cleanup-reminder.v1.admin%20one';
  const auditKey = 'subhub.audit-cleanup-reminder.v1.admin%20one';
  storage.setItem(nodeKey, '5');
  storage.setItem(auditKey, '30');
  const view = auditFixture({ storage });
  const transfer = view.policy.querySelector('.settings-reminder-transfer');
  const file = transfer.querySelector('input');
  const apply = transfer.querySelectorAll('button')[1];
  const choices = transfer.querySelectorAll('select');
  const incoming = JSON.stringify({ schema: 'subhub.panel-reminder-preferences.v1', version: 1,
    reminders: { nodeCleanupSeconds: '0', auditCleanupSeconds: '60' } });
  file.files = [{ size: incoming.length, text: async () => incoming }];
  await file.events.change();
  choices[0].value = 'invalid';
  apply.dispatch('click');
  assert.match(transfer.textContent, /取舍选项无效/);
  assert.equal(storage.getItem(nodeKey), '5');
  await file.events.change();
  const write = storage.setItem;
  storage.setItem = (key, value) => { if (key === auditKey) throw Error('PRIVATE'); write(key, value); };
  apply.dispatch('click');
  assert.equal(storage.getItem(nodeKey), '5');
  assert.equal(storage.getItem(auditKey), '30');
  assert.equal(view.policy.querySelector('#settingsAuditReminder').value, '30');
  assert.match(transfer.textContent, /无法保存.*恢复原值/);
  assert.doesNotMatch(transfer.textContent, /PRIVATE/);
  assert.equal(transfer.querySelector('.settings-reminder-history').querySelectorAll('li').length, 0);
  assert.deepEqual(view.calls, []);
});

function reminderDecisions(view) {
  const transfer = view.policy.querySelector('.settings-reminder-transfer');
  const file = transfer.querySelector('input');
  const apply = transfer.querySelectorAll('button')[1];
  const [node, audit] = transfer.querySelector('fieldset').querySelectorAll('select');
  const history = transfer.querySelector('.settings-reminder-history');
  const [clear, cancel, retry] = history.querySelectorAll('button');
  return { history, clear, cancel, retry, apply, node, audit, filter: history.querySelector('select'),
    remember: history.querySelector('input'), items: () => history.querySelectorAll('li'),
    async preview(nodeCleanupSeconds, auditCleanupSeconds) {
      const payload = JSON.stringify({ schema: 'subhub.panel-reminder-preferences.v1', version: 1,
        reminders: { nodeCleanupSeconds, auditCleanupSeconds } });
      file.files = [{ name: 'PRIVATE.json', size: payload.length, text: async () => payload }];
      await file.events.change();
    },
  };
}

test('decision trends stack UTC days, skip empty bins by keyboard and export only the selected period', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const midnight = Date.UTC(2026, 4, 1);
  const day = 86400000;
  const rows = [
    { time: midnight + 1, field: 'audit', decision: 'local', before: '0', incoming: '10' },
    { time: midnight, field: 'node', decision: 'import', before: '10', incoming: '30' },
    { time: midnight - day - 1, field: 'node', decision: 'local', before: '10', incoming: '0' },
    { time: midnight - 6 * day, field: 'audit', decision: 'import', before: '0', incoming: '60' },
    { time: midnight - 6 * day - 1, field: 'node', decision: 'local', before: '0', incoming: '30' },
  ];
  storage.setItem(key, JSON.stringify(rows));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const bars = () => chart.querySelectorAll('[data-decision-time]');
  const [csv, json] = records.history.querySelectorAll('[data-decision-export]');
  assert.equal(chart.hidden, false);
  assert.equal(chart.querySelector('.settings-alert-bars').tabIndex, 0);
  assert.match(chart.textContent, /2026-04-25 至 2026-05-01 UTC · 图中 4\/5 项，峰值 2 项/);
  assert.equal(bars().length, 7);
  assert.equal(bars()[5].disabled, true);
  assert.match(bars()[6].getAttribute('aria-label'), /使用文件 1 · 保留本机 1/);
  assert.deepEqual(bars()[6].querySelector('.settings-alert-track').children.map(fill => fill.style.height), ['50%', '50%']);
  for (const [index, keyName, expected] of [[0, 'ArrowRight', 4], [4, 'End', 6], [6, 'ArrowLeft', 4], [4, 'Home', 0]]) {
    let prevented = false;
    bars()[index].dispatch('keydown', { key: keyName, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(view.document.activeElement, bars()[expected]);
  }
  assert.equal(records.items().length, 5);
  records.clear.dispatch('click');
  bars()[6].dispatch('click');
  assert.equal(records.cancel.hidden, true);
  assert.equal(view.document.activeElement, bars()[6]);
  assert.equal(bars()[6].getAttribute('aria-pressed'), 'true');
  assert.equal(records.items().length, 2);
  assert.match(records.history.querySelector('#settingsDecisionExportScope').textContent, /2026-05-01 UTC · 导出当前筛选的 2 项/);
  json.dispatch('click');
  const result = JSON.parse(await view.downloads[0].blob.text());
  assert.deepEqual(result.period, { start_utc: '2026-05-01T00:00:00.000Z', unit: 'day' });
  assert.deepEqual(result.entries.map(row => row.field), ['audit', 'node']);
  csv.dispatch('click');
  const lines = (await view.downloads[1].blob.text()).trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines.slice(1).every(line => line.startsWith('2026-05-01T')));
  bars()[6].dispatch('click');
  assert.equal(records.items().length, 5);
  assert.equal(chart.querySelector('button').hidden, true);
  assert.equal(storage.getItem(key), JSON.stringify(rows));
  assert.deepEqual(view.calls, []);
});

test('coarse pointers keep day-filter bars at least 44px wide without widening the page or changing fine-pointer columns', () => {
  assert.match(css, /\.settings-alert-bars\s*\{[^}]*grid-auto-columns:\s*minmax\(0,\s*1fr\)/);
  const coarse = css.match(/@media \(pointer: coarse\)\s*\{([\s\S]*?)\n\}/)?.[1];
  assert.ok(coarse);
  assert.match(coarse, /\.settings-alert-bars\s*\{[^}]*grid-auto-columns:\s*minmax\(44px,\s*1fr\)[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto[^}]*overscroll-behavior-inline:\s*contain/);
  assert.match(coarse, /\.settings-alert-bars button\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/);
});

test('hourly decision trends follow the latest filtered entry and clear drilldown on scope or storage changes', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const midnight = Date.UTC(2026, 4, 1);
  const rows = [
    { time: midnight + 60000, field: 'audit', decision: 'import', before: '10', incoming: '30' },
    { time: midnight - 1, field: 'node', decision: 'local', before: '0', incoming: '10' },
    { time: midnight - 5 * 3600000, field: 'node', decision: 'import', before: '0', incoming: '10' },
    { time: midnight - 5 * 3600000 - 1, field: 'node', decision: 'local', before: '0', incoming: '10' },
  ];
  storage.setItem(key, JSON.stringify(rows));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const bars = () => chart.querySelectorAll('[data-decision-time]');
  const axis = chart.querySelector('select');
  const reset = chart.querySelector('button');
  bars()[6].dispatch('click');
  axis.value = 'hours';
  axis.dispatch('change');
  assert.equal(records.items().length, 4);
  assert.equal(bars().length, 6);
  assert.match(chart.textContent, /2026-04-30 19:00 至 2026-05-01 00:00 UTC · 图中 3\/4 项/);
  assert.match(bars()[4].textContent, /23时/);
  bars()[0].dispatch('click');
  records.history.querySelector('[data-decision-field="node"]').dispatch('click');
  assert.equal(reset.hidden, true);
  assert.equal(records.items().length, 3);
  assert.match(chart.textContent, /2026-04-30 18:00 至 2026-04-30 23:00 UTC · 图中 3\/3 项/);
  bars()[0].dispatch('click');
  records.history.querySelector('[data-decision-export="json"]').dispatch('click');
  const file = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(file.field, 'node');
  assert.deepEqual(file.period, { start_utc: '2026-04-30T18:00:00.000Z', unit: 'hour' });
  assert.equal(file.entries.length, 1);
  reset.dispatch('click');
  assert.equal(view.document.activeElement, axis);
  assert.equal(records.items().length, 3);
  bars()[0].dispatch('click');
  records.filter.value = 'local';
  records.filter.dispatch('change');
  assert.equal(records.items().length, 2);
  assert.equal(reset.hidden, true);
  bars()[0].dispatch('click');
  storage.setItem(key, JSON.stringify(rows.slice(1)));
  view.windowEvents.get('storage')({ key });
  assert.equal(reset.hidden, true);
  assert.equal(records.items().length, 2);
  records.clear.dispatch('click');
  records.clear.dispatch('click');
  assert.equal(chart.hidden, true);
  assert.equal(bars().length, 0);
});

test('trend files preserve the entire UTC axis, both stacked counts and the selected period without individual entries', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const midnight = Date.UTC(2026, 4, 1);
  const rows = [
    { time: midnight + 12345, field: 'audit', decision: 'local', before: '0', incoming: '10' },
    { time: midnight, field: 'node', decision: 'import', before: '10', incoming: '30' },
    { time: midnight - 1, field: 'node', decision: 'local', before: '10', incoming: '0' },
    { time: midnight - 7 * 86400000, field: 'audit', decision: 'import', before: '0', incoming: '60' },
  ];
  storage.setItem(key, JSON.stringify(rows));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const [svg, csv] = chart.querySelectorAll('[data-decision-chart]');
  assert.equal(svg.getAttribute('aria-describedby'), chart.querySelector('#settingsDecisionChartScope').id);
  chart.querySelectorAll('[data-decision-time]')[5].dispatch('click');
  assert.equal(records.items().length, 1);
  csv.dispatch('click');
  svg.dispatch('click');
  assert.equal(view.downloads[0].name, 'subhub-reminder-trend-day-2026-05-01.csv');
  const lines = (await view.downloads[0].blob.text()).trim().split('\r\n');
  assert.equal(lines.length, 8);
  assert.equal(lines[0], 'field,decision,unit,start_utc,import_count,local_count,total,selected');
  assert.equal(lines[1], 'all,all,day,2026-04-25T00:00:00.000Z,0,0,0,false');
  assert.equal(lines[6], 'all,all,day,2026-04-30T00:00:00.000Z,0,1,1,true');
  assert.equal(lines[7], 'all,all,day,2026-05-01T00:00:00.000Z,1,1,2,false');
  const image = view.downloads[1];
  assert.equal(image.name, 'subhub-reminder-trend-day-2026-05-01.svg');
  assert.equal(image.blob.type, 'image/svg+xml;charset=utf-8');
  const text = await image.blob.text();
  assert.match(text, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(text, /取舍趋势 · 全部提醒 · 全部取舍/);
  assert.match(text, /2026-04-25 至 2026-05-01 UTC · 共 3 项 · 峰值 2 项/);
  assert.equal(text.match(/transform="translate/g).length, 7);
  assert.equal(text.match(/已选/g).length, 1);
  assert.match(text, /2026-05-01 UTC，使用文件 1，保留本机 1/);
  assert.doesNotMatch(text + lines.join(''), /admin|12\.345|2026-04-24|<script|href=|before_seconds|incoming_seconds/);
  assert.equal(records.items().length, 1);
  assert.equal(view.blobs.size, 0);
  assert.equal(storage.getItem(key), JSON.stringify(rows));
  assert.deepEqual(view.calls, []);
});

test('totals template previews the selected period and omits breakdowns without changing drilldown', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const midnight = Date.UTC(2026, 4, 1);
  const rows = [
    { time: midnight + 1, field: 'node', decision: 'import', before: '0', incoming: '10' },
    { time: midnight, field: 'audit', decision: 'local', before: '0', incoming: '10' },
    { time: midnight - 1, field: 'node', decision: 'local', before: '0', incoming: '10' },
  ];
  storage.setItem(key, JSON.stringify(rows));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const template = chart.querySelector('#settingsDecisionChartTemplate');
  const scope = chart.querySelector('#settingsDecisionChartScope');
  const [svg, csv] = chart.querySelectorAll('[data-decision-chart]');
  assert.equal(template.value, 'full');
  assert.equal(template.getAttribute('aria-describedby'), scope.id);
  assert.match(scope.textContent, /最近时段 2026-05-01 UTC，使用文件 1，保留本机 1/);
  chart.querySelectorAll('[data-decision-time]')[5].dispatch('click');
  template.value = 'totals';
  template.dispatch('change');
  assert.match(scope.textContent, /已选时段 2026-04-30 UTC，总数 1/);
  assert.equal(chart.querySelector('code').textContent, 'CSV 列 · field, decision, unit, start_utc, total, selected');
  csv.dispatch('click');
  svg.dispatch('click');
  assert.equal(view.downloads[0].name, 'subhub-reminder-trend-day-totals-2026-05-01.csv');
  const lines = (await view.downloads[0].blob.text()).trim().split('\r\n');
  assert.equal(lines[0], 'field,decision,unit,start_utc,total,selected');
  assert.equal(lines[6], 'all,all,day,2026-04-30T00:00:00.000Z,1,true');
  assert.equal(lines[7], 'all,all,day,2026-05-01T00:00:00.000Z,2,false');
  const image = await view.downloads[1].blob.text();
  assert.match(image, /总量简报/);
  assert.match(image, /2026-05-01 UTC，总数 2/);
  assert.match(image, /已选/);
  assert.doesNotMatch(image, /使用文件|保留本机|undefined|NaN|url\(#retained\)/);
  template.value = 'full';
  template.dispatch('change');
  assert.doesNotMatch(chart.textContent, /已请求下载/);
  assert.equal(records.items().length, 1);
  assert.equal(chart.querySelectorAll('[data-decision-time]')[5].getAttribute('aria-pressed'), 'true');
  assert.equal(storage.getItem(key), JSON.stringify(rows));
  assert.equal(view.blobs.size, 0);
});

test('percent chart exports distinguish empty hours and zero shares while respecting download guards', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const midnight = Date.UTC(2026, 4, 1);
  const rows = ['import', 'local', 'local', 'import'].map((decision, index) => ({
    time: index === 3 ? midnight - 1 : midnight, field: 'node', decision, before: '0', incoming: '10',
  }));
  storage.setItem(key, JSON.stringify(rows));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const template = chart.querySelector('#settingsDecisionChartTemplate');
  const axis = chart.querySelector('select');
  const [svg, csv] = chart.querySelectorAll('[data-decision-chart]');
  template.value = 'percent';
  template.dispatch('change');
  axis.value = 'hours';
  axis.dispatch('change');
  assert.match(chart.querySelector('#settingsDecisionChartScope').textContent, /使用文件 33.3%，保留本机 66.7%，共 3 项/);
  csv.dispatch('click');
  svg.dispatch('click');
  const lines = (await view.downloads[0].blob.text()).trim().split('\r\n');
  assert.equal(lines[0], 'field,decision,unit,start_utc,import_percent,local_percent,total,selected');
  assert.equal(lines[1], 'all,all,hour,2026-04-30T19:00:00.000Z,,,0,false');
  assert.equal(lines[5], 'all,all,hour,2026-04-30T23:00:00.000Z,100.0,0.0,1,false');
  assert.equal(lines[6], 'all,all,hour,2026-05-01T00:00:00.000Z,33.3,66.7,3,false');
  assert.equal(view.downloads[1].name, 'subhub-reminder-trend-hour-percent-2026-05-01.svg');
  const image = await view.downloads[1].blob.text();
  assert.match(image, /取舍占比/);
  assert.match(image, /33\.3% \/ 66\.7%/);
  assert.match(image, /100\.0% \/ 0\.0%/);
  assert.match(image, /2026-04-30 19:00 UTC，暂无记录/);
  assert.doesNotMatch(image, /undefined|NaN|Infinity/);
  records.clear.dispatch('click');
  template.value = 'totals';
  template.dispatch('change');
  assert.equal(csv.disabled, true);
  csv.dispatch('click');
  records.cancel.dispatch('click');
  template.value = 'unknown';
  svg.dispatch('click');
  template.value = 'percent';
  storage.setItem(key, '[]');
  svg.dispatch('click');
  assert.match(chart.textContent, /本机存档已变化/);
  view.windowEvents.get('storage')({ key });
  assert.equal(chart.querySelector('#settingsDecisionChartScope').textContent, '');
  assert.equal(view.downloads.length, 2);
  assert.deepEqual(view.calls, []);
});

test('opening a trend preview shows the exact SVG and CSV and refreshes while switching templates', async () => {
  const view = auditFixture({ storage: auditStorage() });
  const records = reminderDecisions(view);
  await records.preview('5', '60');
  records.apply.dispatch('click');
  const chart = records.history.querySelector('.settings-decision-trend');
  const preview = chart.querySelector('.settings-decision-preview');
  const template = chart.querySelector('#settingsDecisionChartTemplate');
  const [svg, csv] = chart.querySelectorAll('[data-decision-chart]');
  assert.equal(preview.querySelector('img'), null);
  preview.open = true;
  preview.dispatch('toggle');
  assert.equal(view.downloads.length, 0);
  for (const [key, label] of [['full', '完整堆叠'], ['percent', '取舍占比'], ['totals', '总量简报']]) {
    template.value = key;
    template.dispatch('change');
    const image = preview.querySelector('img');
    const table = preview.querySelector('pre');
    assert.equal(image.alt.startsWith(label), true);
    assert.match(image.src, /^data:image\/svg\+xml;charset=utf-8,/);
    assert.equal(table.tabIndex, 0);
    svg.dispatch('click');
    csv.dispatch('click');
    assert.equal(decodeURIComponent(image.src.split(',')[1]), await view.downloads.at(-2).blob.text());
    assert.equal(table.textContent, await view.downloads.at(-1).blob.text());
  }
  chart.querySelectorAll('[data-decision-time]').at(-1).dispatch('click');
  assert.match(preview.querySelector('pre').textContent, /,true\r\n/);
  preview.open = false;
  preview.dispatch('toggle');
  assert.equal(preview.querySelector('img'), null);
  assert.equal(preview.querySelector('pre'), null);
  assert.equal(view.downloads.length, 6);
  assert.deepEqual(view.calls, []);
});

function customDecisionChart(view) {
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const template = chart.querySelector('#settingsDecisionChartTemplate');
  const editor = chart.querySelector('.settings-chart-style');
  const preview = chart.querySelector('.settings-decision-preview');
  const [save, load, reset] = editor.querySelectorAll('button');
  const [svg, csv] = chart.querySelectorAll('[data-decision-chart]');
  const field = key => editor.querySelector(`[data-chart-style="${key}"]`);
  const choose = value => { template.value = value; template.dispatch('change'); };
  choose('custom');
  return { records, chart, editor, preview, save, load, reset, svg, csv, field, choose,
    change(key, value) {
      const control = field(key);
      if (control.type === 'checkbox') control.checked = value;
      else control.value = value;
      control.dispatch('change');
    },
  };
}

const chartStyleKey = 'subhub.reminder-chart-style.v1.admin%20one';

function chartSharing(templates = [], fixtureOptions = {}) {
  const storage = auditStorage();
  if (templates.length) storage.setItem('subhub.reminder-chart-template-library.v1.admin%20one', JSON.stringify(templates));
  const rows = [{ decision: 'import', time: Date.UTC(2026, 4, 1), field: 'node', before: '0', incoming: '10' }];
  storage.setItem('subhub.reminder-decisions.v1.admin%20one', JSON.stringify(rows));
  const view = auditFixture({ ...fixtureOptions, storage });
  const chart = customDecisionChart(view);
  const box = chart.editor.querySelector('.settings-chart-sharing');
  const [copy, preview, discard, apply] = box.querySelectorAll('button');
  const [output, input] = box.querySelectorAll('input');
  return { storage, view, chart, box, copy, preview, discard, apply, output, input,
    paste(code) {
      input.value = code;
      input.dispatch('input');
      preview.dispatch('click');
    },
  };
}

test('chart template codes share only five style choices and preview before applying without saving', async () => {
  const sender = chartSharing();
  const copied = [];
  sender.view.context.navigator = { clipboard: { writeText: async text => copied.push(text) } };
  sender.chart.change('mode', 'percent');
  sender.chart.change('color', 'green');
  sender.chart.change('empty', false);
  sender.chart.change('mark', false);
  sender.chart.change('newest', true);
  await sender.copy.events.click();
  assert.deepEqual(copied, ['subhub-reminder-chart.v1:percent|green|001']);
  assert.equal(sender.output.value, copied[0]);
  assert.equal(sender.output.readOnly, true);
  assert.match(sender.box.textContent, /已复制/);
  const receiver = chartSharing();
  const { view, storage, chart, box, apply } = receiver;
  const initial = [...storage.data];
  receiver.paste(` ${copied[0]}\n`);
  assert.match(box.textContent, /5 项不同/);
  assert.equal(box.querySelectorAll('li').length, 5);
  assert.match(box.textContent, /深蓝 → 墨绿/);
  assert.equal(apply.disabled, false);
  assert.equal(chart.field('color').value, 'blue');
  chart.preview.open = true;
  chart.preview.dispatch('toggle');
  apply.dispatch('click');
  assert.equal(chart.field('mode').value, 'percent');
  assert.match(chart.preview.querySelector('pre').textContent, /import_percent,local_percent,total\r/);
  assert.match(decodeURIComponent(chart.preview.querySelector('img').src), /#086353/);
  assert.equal(receiver.input.value, '');
  assert.equal(apply.disabled, true);
  assert.equal(view.document.activeElement, receiver.copy);
  assert.deepEqual([...storage.data], initial);
  receiver.paste(copied[0]);
  assert.equal(apply.disabled, true);
  assert.match(box.textContent, /五项均与当前样式一致/);
  chart.save.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(chartStyleKey)), [
    { mode: 'percent', color: 'green', empty: false, mark: false, newest: true },
  ]);
  assert.deepEqual(view.calls, []);
  assert.deepEqual(view.downloads, []);
});

test('chart sharing rejects unknown versions, extra data, invalid flags and stale comparisons', () => {
  const { paste, input, box, chart, apply, storage } = chartSharing();
  const code = 'subhub-reminder-chart.v1:totals|gray|010';
  const initial = [...storage.data];
  for (const invalid of [code.replace('v1', 'v2'), code + '|extra', code + '1', code + ' '.repeat(100),
    code.replace('gray', 'pink'), code.replace('totals', 'custom'), code.replace('010', '021'), '<svg>']) {
    paste(invalid);
    assert.match(box.textContent, /无法对照/);
    assert.equal(box.querySelectorAll('li').length, 0);
    assert.equal(apply.disabled, true);
    apply.dispatch('click');
    assert.equal(chart.field('mode').value, 'full');
  }
  paste(code);
  assert.equal(apply.disabled, false);
  input.value = code + 'extra';
  apply.dispatch('click');
  assert.match(box.textContent, /重新对照/);
  paste(code);
  chart.field('mode').value = 'percent';
  apply.dispatch('click');
  assert.match(box.textContent, /重新对照/);
  paste(code);
  chart.change('empty', false);
  assert.equal(apply.disabled, true);
  paste(code);
  chart.choose('full');
  assert.equal(input.value, '');
  assert.equal(apply.disabled, true);
  assert.equal(chart.field('mode').value, 'percent');
  assert.deepEqual([...storage.data], initial);
});

test('chart sharing handles denied or late clipboard writes and detached editors', async () => {
  const { view, chart, box, copy, input, output, discard, paste, apply } = chartSharing();
  let selected = false;
  output.select = () => { selected = true; };
  await copy.events.click();
  assert.equal(selected, true);
  assert.equal(view.document.activeElement, output);
  assert.match(box.textContent, /手动复制/);
  assert.equal(output.value, 'subhub-reminder-chart.v1:full|blue|110');
  discard.dispatch('click');
  assert.equal(output.value, '');
  let rejectCopy;
  view.context.navigator = { clipboard: { writeText: () => new Promise((resolve, reject) => { rejectCopy = reject; }) } };
  copy.focus();
  const drift = copy.events.click();
  input.focus();
  rejectCopy(new Error('clipboard denied'));
  await drift;
  assert.equal(view.document.activeElement, input, 'chart fallback preserves focus moved during clipboard failure');
  discard.dispatch('click');
  let finish;
  view.context.navigator = { clipboard: { writeText: () => new Promise(resolve => { finish = resolve; }) } };
  const pending = copy.events.click();
  box.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  finish();
  await pending;
  assert.equal(view.document.activeElement, input);
  assert.equal(output.hidden, true);
  assert.doesNotMatch(box.textContent, /已复制/);
  paste('subhub-reminder-chart.v1:totals|gray|010');
  view.SubHubSettingsBrowser.clear();
  apply.dispatch('click');
  assert.equal(chart.field('mode').value, 'full');
  assert.deepEqual(view.calls, []);
});

test('custom trend template controls order, visible periods, selection and colors in both previews and downloads', async () => {
  const storage = auditStorage();
  const midnight = Date.UTC(2026, 4, 1);
  const rows = ['local', 'import', 'import'].map((decision, index) => ({
    decision, time: index === 2 ? midnight - 1 : midnight, field: 'node', before: '0', incoming: '10',
  }));
  storage.setItem('subhub.reminder-decisions.v1.admin%20one', JSON.stringify(rows));
  const view = auditFixture({ storage });
  const { records, chart, editor, preview, choose, change, svg, csv } = customDecisionChart(view);
  assert.equal(editor.hidden, false);
  chart.querySelectorAll('[data-decision-time]')[5].dispatch('click');
  preview.open = true;
  preview.dispatch('toggle');
  change('mode', 'percent');
  change('color', 'green');
  change('empty', false);
  change('mark', false);
  change('newest', true);
  assert.match(chart.querySelector('#settingsDecisionChartScope').textContent, /导出 2 个时段，最新在前，省略空时段，隐藏选中标记/);
  assert.equal(records.items().length, 1);
  assert.equal(storage.getItem(chartStyleKey), null);
  svg.dispatch('click');
  csv.dispatch('click');
  const image = await view.downloads[0].blob.text();
  const table = await view.downloads[1].blob.text();
  assert.equal(view.downloads[0].name, 'subhub-reminder-trend-day-custom-2026-05-01.svg');
  assert.equal(decodeURIComponent(preview.querySelector('img').src.split(',')[1]), image);
  assert.match(image, /取舍占比/);
  assert.match(image, /#086353/);
  assert.doesNotMatch(image, /#1856bd|已选|undefined|NaN/);
  assert.equal(image.match(/transform="translate/g).length, 2);
  assert.equal(preview.querySelector('pre').textContent, table);
  assert.deepEqual(table.trim().split('\r\n'), [
    'field,decision,unit,start_utc,import_percent,local_percent,total',
    'all,all,day,2026-05-01T00:00:00.000Z,50.0,50.0,2',
    'all,all,day,2026-04-30T00:00:00.000Z,100.0,0.0,1',
  ]);
  choose('full');
  assert.equal(editor.hidden, true);
  assert.match(preview.querySelector('pre').textContent, /import_count,local_count,total,selected/);
  assert.equal(preview.querySelector('pre').textContent.trim().split('\r\n').length, 8);
  choose('custom');
  assert.equal(preview.querySelector('pre').textContent, table);
  assert.equal(view.blobs.size, 0);
  assert.deepEqual(view.calls, []);
});

test('chart sharing library saves per-account grouped codes, searches, previews, applies only after review and guards stale writes', () => {
  const { view, storage, chart, box } = chartSharing();
  const library = chart.editor.querySelector('.settings-chart-library');
  const [save, receive, rename, preview, copy, remove] = library.querySelectorAll('button');
  const fields = library.querySelectorAll('input, select');
  const [search, group, list, name, category] = fields;
  const status = library.querySelector('[role="status"]');
  chart.change('mode', 'totals');
  chart.change('color', 'green');
  name.value = '日报样式';
  name.dispatch('input');
  category.value = '日报';
  category.dispatch('input');
  save.dispatch('click');
  const key = 'subhub.reminder-chart-template-library.v1.admin%20one';
  const stored = JSON.parse(storage.getItem(key));
  assert.deepEqual(stored, [{
    name: '日报样式', group: '日报', code: 'subhub-reminder-chart.v1:totals|green|110',
  }]);
  assert.equal(storage.getItem(chartStyleKey), null);

  search.value = '日报';
  search.dispatch('input');
  assert.equal(list.children.length, 2);
  assert.match(list.children[1].textContent, /日报样式/);
  group.value = '日报';
  group.dispatch('change');
  assert.equal(list.children.length, 2);
  list.value = '日报样式';
  list.dispatch('change');
  chart.change('mode', 'full');
  chart.change('color', 'blue');
  list.value = '日报样式';
  list.dispatch('change');
  preview.dispatch('click');
  assert.match(box.textContent, /2 项不同/);
  assert.match(status.textContent, /已预览/);
  const apply = box.querySelectorAll('button')[3];
  apply.dispatch('click');
  assert.equal(chart.field('mode').value, 'totals');
  assert.equal(chart.field('color').value, 'green');
  assert.match(chart.editor.textContent, /模板有未保存的更改/);
  assert.equal(storage.getItem(chartStyleKey), null);
  assert.deepEqual(JSON.parse(storage.getItem(key)), stored);

  name.value = '晨报样式';
  category.value = '晨报';
  rename.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(key)), [{ ...stored[0], name: '晨报样式', group: '晨报' }]);

  remove.dispatch('click');
  assert.match(status.textContent, /再次确认/);
  remove.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(key)), []);
  assert.deepEqual(view.calls, []);
  assert.equal(receive.disabled, false);
  receive.dispatch('click');
  assert.match(status.textContent, /请先粘贴分享码/);
  assert.equal(copy.disabled, true);
});

test('chart template library disables empty selectors and restores meaningful placeholder choices across 0 to many records', () => {
  const { view, storage, chart } = chartSharing();
  const library = chart.editor.querySelector('.settings-chart-library');
  const [save, receive, , preview, copy, remove] = library.querySelectorAll('button');
  const [search, group, list, name, category] = library.querySelectorAll('input, select');
  assert.equal(!!list.disabled, true);
  assert.equal(!!group.disabled, true);
  assert.equal(save.disabled, false);
  assert.equal(receive.disabled, false);

  name.value = '未分组模板';
  save.dispatch('click');
  assert.equal(list.children.length, 2);
  assert.equal(list.disabled, false);
  assert.equal(group.children.length, 1);
  assert.equal(group.disabled, true);
  list.value = '';
  list.dispatch('change');
  assert.equal(preview.disabled, true);
  list.value = '未分组模板';
  list.dispatch('change');
  assert.equal(preview.disabled, false);
  assert.equal(copy.disabled, false);
  assert.equal(remove.disabled, false);

  name.value = '分组模板';
  category.value = '日报';
  save.dispatch('click');
  assert.equal(list.children.length, 3);
  assert.equal(list.disabled, false);
  assert.equal(group.children.length, 2);
  assert.equal(group.disabled, false);
  group.value = '日报';
  group.dispatch('change');
  assert.equal(list.children.length, 2);
  assert.equal(list.disabled, false);
  group.value = '';
  group.dispatch('change');
  assert.equal(list.children.length, 3);
  search.focus();
  search.value = '没有匹配';
  search.dispatch('input');
  assert.equal(list.children.length, 1);
  assert.equal(list.disabled, true);
  assert.equal(group.disabled, false);
  assert.equal(view.document.activeElement, search);
  search.value = '';
  search.dispatch('input');
  assert.equal(list.children.length, 3);
  assert.equal(list.disabled, false);

  list.value = '未分组模板';
  list.dispatch('change');
  remove.focus();
  remove.dispatch('click');
  remove.dispatch('click');
  assert.equal(list.children.length, 2);
  assert.equal(list.disabled, false);
  assert.equal(view.document.activeElement, list);
  list.value = '分组模板';
  list.dispatch('change');
  remove.focus();
  remove.dispatch('click');
  remove.dispatch('click');
  assert.equal(list.children.length, 1);
  assert.equal(list.disabled, true);
  assert.equal(group.disabled, true);
  assert.equal(view.document.activeElement, name);
  assert.equal(save.disabled, false);
  assert.equal(receive.disabled, false);
  assert.equal(copy.disabled, true);
  assert.equal(preview.disabled, true);
  assert.equal(remove.disabled, true);
  assert.equal(storage.getItem('subhub.reminder-chart-template-library.v1.admin%20one'), '[]');
});

test('chart template library selectors recover after malformed or unavailable storage without enabling another account', () => {
  const entry = { name: '日报', group: '报表', code: 'subhub-reminder-chart.v1:full|blue|110' };
  const { view, storage, chart } = chartSharing([entry]);
  const key = 'subhub.reminder-chart-template-library.v1.admin%20one';
  const library = chart.editor.querySelector('.settings-chart-library');
  const [save, receive] = library.querySelectorAll('button');
  const [, group, list] = library.querySelectorAll('input, select');
  const synchronize = () => view.windowEvents.get('storage')({ key });
  assert.equal(!!list.disabled, false);
  assert.equal(!!group.disabled, false);
  storage.setItem(key, '[{"name":"malformed"}]');
  synchronize();
  assert.equal(!!list.disabled, true);
  assert.equal(!!group.disabled, true);
  assert.equal(save.disabled, true);
  assert.equal(receive.disabled, true);
  assert.equal(storage.getItem(key), '[{"name":"malformed"}]');
  storage.setItem(key, JSON.stringify([entry]));
  synchronize();
  assert.equal(!!list.disabled, false);
  assert.equal(!!group.disabled, false);

  const getItem = storage.getItem;
  storage.getItem = storedKey => {
    if (storedKey === key) throw new Error('storage unavailable');
    return getItem(storedKey);
  };
  synchronize();
  assert.equal(!!list.disabled, true);
  assert.equal(!!group.disabled, true);
  storage.getItem = getItem;
  synchronize();
  assert.equal(!!list.disabled, false);
  assert.equal(!!group.disabled, false);
  assert.equal(save.disabled, false);

  const other = auditFixture({ storage, user: 'other' });
  const otherLibrary = customDecisionChart(other).editor.querySelector('.settings-chart-library');
  const [, otherGroup, otherList] = otherLibrary.querySelectorAll('input, select');
  assert.equal(!!otherList.disabled, true);
  assert.equal(!!otherGroup.disabled, true);
  assert.equal(storage.getItem('subhub.reminder-chart-template-library.v1.other'), null);
  assert.equal(storage.getItem(key), JSON.stringify([entry]));
});

test('chart template library returns newly disabled selector focus only within the visible current library', () => {
  for (const mode of ['list', 'group', 'external', 'closed', 'document-hidden', 'editor-hidden', 'hidden', 'inert', 'aria-hidden']) {
    const { view, storage, chart } = chartSharing([{ name: '日报', group: '报表', code: 'subhub-reminder-chart.v1:full|blue|110' }]);
    const library = chart.editor.querySelector('.settings-chart-library');
    const [search, group, list] = library.querySelectorAll('input, select');
    view.document.body = view.document.createElement('body');
    library.open = true;
    for (const control of [list, group]) {
      let disabled = control.disabled;
      Object.defineProperty(control, 'disabled', {
        get() { return disabled; },
        set(value) {
          disabled = value;
          if (value && view.document.activeElement === control) view.document.activeElement = view.document.body;
        },
      });
    }
    (mode === 'group' ? group : list).focus();
    if (mode === 'external') chart.field('mode').focus();
    if (mode === 'closed') library.open = false;
    if (mode === 'document-hidden') view.document.hidden = true;
    if (mode === 'editor-hidden') chart.editor.setAttribute('hidden', '');
    if (mode === 'hidden') library.setAttribute('hidden', '');
    if (mode === 'inert') library.setAttribute('inert', '');
    if (mode === 'aria-hidden') library.setAttribute('aria-hidden', 'true');
    const active = view.document.activeElement;
    const key = 'subhub.reminder-chart-template-library.v1.admin%20one';
    storage.setItem(key, '[]');
    view.windowEvents.get('storage')({ key });
    assert.equal(!!list.disabled, true, mode);
    assert.equal(!!group.disabled, true, mode);
    assert.equal(view.document.activeElement, mode === 'list' || mode === 'group' ? search : mode === 'external' ? active : view.document.body, mode);
  }
});

test('chart sharing library only collects a reviewed external code and preserves malformed or stale storage', () => {
  const { storage, chart, paste } = chartSharing();
  const library = chart.editor.querySelector('.settings-chart-library');
  const [save, receive, rename] = library.querySelectorAll('button');
  const fields = library.querySelectorAll('input, select');
  const [, , list, name, category] = fields;
  const status = library.querySelector('[role="status"]');
  name.value = '共享样式';
  category.value = '打印';
  receive.dispatch('click');
  assert.match(status.textContent, /请先粘贴分享码/);
  paste('subhub-reminder-chart.v1:percent|gray|010');
  receive.dispatch('click');
  const key = 'subhub.reminder-chart-template-library.v1.admin%20one';
  assert.deepEqual(JSON.parse(storage.getItem(key)), [{
    name: '共享样式', group: '打印', code: 'subhub-reminder-chart.v1:percent|gray|010',
  }]);
  const saved = storage.getItem(key);
  storage.setItem(key, '[{"name":"malformed"}]');
  name.value = '不得覆盖';
  save.dispatch('click');
  assert.match(status.textContent, /模板库已变化或不可用/);
  assert.equal(storage.getItem(key), '[{"name":"malformed"}]');
  storage.setItem(key, saved);
  storage.setItem = () => { throw new Error('quota'); };
  list.value = '共享样式';
  list.dispatch('change');
  name.value = '重命名';
  rename.dispatch('click');
  assert.match(status.textContent, /保存失败/);
  assert.equal(storage.getItem(key), saved);
});

function chartShareMetric(stats, label) {
  const term = stats.querySelectorAll('dt').find(item => item.textContent === label);
  return term.parentNode.querySelector('dd').textContent;
}

test('chart sharing statistics count successful actions, separate library actions and clear without changing templates', async () => {
  const { view, storage, chart, box, copy, paste } = chartSharing();
  const stats = chart.editor.querySelector('.settings-chart-share-stats');
  const clipboard = [];
  view.context.navigator = { clipboard: { writeText: async text => clipboard.push(text) } };
  await copy.events.click();
  assert.equal(chartShareMetric(stats, '分享码生成'), '1 次本页生成');
  assert.equal(chartShareMetric(stats, '复制成功'), '1 次当前样式 1 · 模板库 0');

  view.context.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied'); };
  await copy.events.click();
  assert.equal(chartShareMetric(stats, '分享码生成'), '2 次本页生成');
  assert.equal(chartShareMetric(stats, '复制成功'), '1 次当前样式 1 · 模板库 0');

  view.context.navigator.clipboard.writeText = async text => clipboard.push(text);
  paste('subhub-reminder-chart.v1:percent|green|001');
  assert.equal(chartShareMetric(stats, '成功对照'), '1 次收到的分享码 1 · 模板库 0');
  box.querySelectorAll('button')[3].dispatch('click');
  assert.equal(chartShareMetric(stats, '成功套用'), '1 次收到的分享码 1 · 模板库 0');

  paste('subhub-reminder-chart.v1:totals|gray|010');
  const library = chart.editor.querySelector('.settings-chart-library');
  const [save, receive, , previewSaved, copySaved] = library.querySelectorAll('button');
  const [, , list, name] = library.querySelectorAll('input, select');
  name.value = '收到的模板';
  receive.dispatch('click');
  assert.equal(chartShareMetric(stats, '模板收录'), '1 次当前样式 0 · 收到的分享 1');
  assert.equal(list.value, '收到的模板');
  await copySaved.events.click();
  assert.equal(chartShareMetric(stats, '复制成功'), '2 次当前样式 1 · 模板库 1');
  list.value = '收到的模板';
  list.dispatch('change');
  previewSaved.dispatch('click');
  assert.equal(chartShareMetric(stats, '成功对照'), '3 次收到的分享码 2 · 模板库 1');
  box.querySelectorAll('button')[3].dispatch('click');
  assert.equal(chartShareMetric(stats, '成功套用'), '2 次收到的分享码 1 · 模板库 1');

  name.value = '本页模板';
  save.dispatch('click');
  assert.equal(chartShareMetric(stats, '模板收录'), '2 次当前样式 1 · 收到的分享 1');
  save.dispatch('click');
  assert.equal(chartShareMetric(stats, '模板收录'), '2 次当前样式 1 · 收到的分享 1');
  const savedTemplates = storage.getItem('subhub.reminder-chart-template-library.v1.admin%20one');
  assert.ok(![...storage.data.keys()].some(key => key.includes('share-stats')));

  const clear = stats.querySelectorAll('button').find(button => button.textContent.includes('清空本页分享统计'));
  clear.dispatch('click');
  assert.match(clear.textContent, /再次确认/);
  clear.dispatch('click');
  assert.equal(chartShareMetric(stats, '分享码生成'), '0 次本页生成');
  assert.equal(chartShareMetric(stats, '复制成功'), '0 次当前样式 0 · 模板库 0');
  assert.equal(storage.getItem('subhub.reminder-chart-template-library.v1.admin%20one'), savedTemplates);
  assert.deepEqual(view.calls, []);
  assert.ok(clipboard.length >= 2);
});

test('chart share activity keeps a bounded, filterable session log and exports only operation metadata', async () => {
  const { view, chart, copy, paste } = chartSharing();
  const stats = chart.editor.querySelector('.settings-chart-share-stats');
  const activity = stats.querySelector('.settings-chart-share-activity');
  const operation = activity.querySelector('[data-chart-share-activity="operation"]');
  const source = activity.querySelector('[data-chart-share-activity="source"]');
  const startDate = activity.querySelector('[data-chart-share-activity="start-date"]');
  const endDate = activity.querySelector('[data-chart-share-activity="end-date"]');
  const rows = activity.querySelector('[data-chart-share-activity="rows"]');
  const json = activity.querySelector('[data-chart-share-activity="json"]');
  const csv = activity.querySelector('[data-chart-share-activity="csv"]');
  assert.equal(rows.tabIndex, -1);
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  paste('subhub-reminder-chart.v1:percent|green|001');
  assert.equal(rows.children.length, 3);
  assert.equal(rows.tabIndex, 0);
  assert.match(rows.textContent, /成功对照.*收到的分享码.*复制成功.*本页样式.*分享码生成.*本页样式/);
  assert.doesNotMatch(rows.textContent, /subhub-reminder-chart|admin one|green/);

  operation.value = 'compared';
  operation.dispatch('change');
  source.value = 'incoming';
  source.dispatch('change');
  assert.equal(rows.children.length, 1);
  assert.match(rows.textContent, /成功对照 · 收到的分享码/);
  json.dispatch('click');
  const report = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.chart-share-activity.v1');
  assert.deepEqual(report.filters, {
    operation: 'compared', source: 'incoming', start_date_utc: null, end_date_utc: null,
  });
  assert.equal(report.events.length, 1);
  assert.deepEqual(Object.keys(report.events[0]), ['at_utc', 'action', 'source']);
  assert.doesNotMatch(JSON.stringify(report), /subhub-reminder-chart|admin one|green|account/i);
  csv.dispatch('click');
  const csvText = (await view.downloads.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csvText, /filter_start_date_utc,filter_end_date_utc,at_utc,action,source\r\n/);
  assert.match(csvText, /"成功对照","收到的分享码"\r\n/);

  operation.value = 'all';
  operation.dispatch('change');
  source.value = 'all';
  source.dispatch('change');
  for (let index = 0; index < 20; index++) await copy.events.click();
  assert.equal(rows.children.length, 40);
  assert.match(activity.querySelector('[role="status"]').textContent, /显示 40\/40 条.*最多保留 40 条/);
  const clear = stats.querySelectorAll('button').find(button => button.textContent.includes('清空本页分享统计'));
  clear.dispatch('click');
  clear.dispatch('click');
  assert.equal(rows.children.length, 0);
  assert.equal(rows.tabIndex, -1);
  assert.equal(json.disabled, true);
  assert.equal(csv.disabled, true);
});

test('chart share activity applies inclusive UTC date filters to rows and both exports', async () => {
  const { view, chart, copy, paste } = chartSharing();
  const activity = chart.editor.querySelector('.settings-chart-share-stats').querySelector('.settings-chart-share-activity');
  const startDate = activity.querySelector('[data-chart-share-activity="start-date"]');
  const endDate = activity.querySelector('[data-chart-share-activity="end-date"]');
  const rows = activity.querySelector('[data-chart-share-activity="rows"]');
  const json = activity.querySelector('[data-chart-share-activity="json"]');
  const csv = activity.querySelector('[data-chart-share-activity="csv"]');
  const operation = activity.querySelector('[data-chart-share-activity="operation"]');
  const source = activity.querySelector('[data-chart-share-activity="source"]');
  const reset = activity.querySelector('[data-chart-share-activity="reset"]');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  paste('subhub-reminder-chart.v1:percent|green|001');

  const today = '2026-05-01';
  startDate.value = today;
  startDate.dispatch('input');
  endDate.value = today;
  endDate.dispatch('change');
  assert.equal(rows.children.length, 3);
  assert.match(activity.querySelector('[role="status"]').textContent, /首尾日期均包含/);
  json.dispatch('click');
  const report = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.deepEqual(report.filters, {
    operation: 'all', source: 'all', start_date_utc: today, end_date_utc: today,
  });
  assert.equal(report.events.length, 3);
  csv.dispatch('click');
  const lines = (await view.downloads.at(-1).blob.text()).trim().split('\r\n');
  assert.match(lines[0], /filter_start_date_utc,filter_end_date_utc,at_utc,action,source/);
  assert.equal(lines.length, 4);
  assert.ok(lines.slice(1).every(line => line.startsWith(`"${today}","${today}","`)));

  operation.value = 'compared';
  operation.dispatch('change');
  source.value = 'incoming';
  source.dispatch('change');
  assert.equal(rows.children.length, 1);
  json.dispatch('click');
  const filtered = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(filtered.events.length, 1);
  assert.equal(filtered.events[0].action, '成功对照');

  startDate.value = '2026-02-30';
  startDate.dispatch('change');
  assert.equal(startDate.getAttribute('aria-invalid'), 'true');
  assert.equal(json.disabled, true);
  assert.match(activity.querySelector('[role="status"]').textContent, /开始日期无效/);
  const beforeInvalidExport = view.downloads.length;
  json.dispatch('click');
  assert.equal(view.downloads.length, beforeInvalidExport);

  startDate.value = '2026-05-02';
  endDate.value = '2026-05-01';
  startDate.dispatch('change');
  endDate.dispatch('change');
  assert.equal(startDate.getAttribute('aria-invalid'), 'true');
  assert.equal(endDate.getAttribute('aria-invalid'), 'true');
  assert.equal(csv.disabled, true);
  assert.match(activity.querySelector('[role="status"]').textContent, /开始日期晚于结束日期/);

  startDate.value = '2000-01-01';
  endDate.value = '2000-01-01';
  startDate.dispatch('change');
  endDate.dispatch('change');
  assert.equal(rows.children.length, 0);
  assert.equal(json.disabled, true);
  assert.match(activity.querySelector('[role="status"]').textContent, /没有匹配流水/);
  const beforeEmptyExport = view.downloads.length;
  csv.dispatch('click');
  assert.equal(view.downloads.length, beforeEmptyExport);

  reset.dispatch('click');
  assert.equal(startDate.value, '');
  assert.equal(endDate.value, '');
  assert.equal(operation.value, 'all');
  assert.equal(source.value, 'all');
  assert.equal(rows.children.length, 3);
  assert.equal(view.document.activeElement, operation);
});

test('chart share activity blocks changed filters, session changes and cleared snapshots during download creation', async () => {
  const { view, chart, copy, paste } = chartSharing();
  const stats = chart.editor.querySelector('.settings-chart-share-stats');
  const activity = stats.querySelector('.settings-chart-share-activity');
  const startDate = activity.querySelector('[data-chart-share-activity="start-date"]');
  const json = activity.querySelector('[data-chart-share-activity="json"]');
  const reset = activity.querySelector('[data-chart-share-activity="reset"]');
  const clear = stats.querySelectorAll('button').find(button => button.textContent.includes('清空本页分享统计'));
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  const create = view.context.URL.createObjectURL;
  view.context.URL.createObjectURL = blob => {
    startDate.value = '2000-01-01';
    return create(blob);
  };
  json.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.match(activity.querySelector('[role="status"]').textContent, /流水或筛选已变化/);
  reset.dispatch('click');

  view.context.URL.createObjectURL = blob => {
    clear.dispatch('click');
    clear.dispatch('click');
    return create(blob);
  };
  json.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.equal(json.disabled, true);
  view.context.URL.createObjectURL = create;
  paste('subhub-reminder-chart.v1:percent|green|001');
  assert.equal(json.disabled, false);
  view.context.URL.createObjectURL = blob => {
    view.state.me.id = 'other';
    return create(blob);
  };
  json.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.match(activity.querySelector('[role="status"]').textContent, /流水或筛选已变化/);
  assert.equal(view.blobs.size, 0);
});

test('chart sharing statistics survive same-account redraws and ignore late clipboard completions after account changes', async () => {
  const { view, chart, copy } = chartSharing();
  const stats = chart.editor.querySelector('.settings-chart-share-stats');
  const finishCopies = [];
  view.context.navigator = { clipboard: { writeText: () => new Promise(resolve => { finishCopies.push(resolve); }) } };
  const pending = copy.events.click();
  assert.equal(chartShareMetric(stats, '分享码生成'), '1 次本页生成');
  view.windowEvents.get('storage')({ key: 'subhub.reminder-chart-template-library.v1.admin%20one' });
  assert.equal(chartShareMetric(stats, '分享码生成'), '1 次本页生成');
  finishCopies.shift()();
  await pending;
  assert.equal(chartShareMetric(stats, '复制成功'), '1 次当前样式 1 · 模板库 0');

  const pendingAfterSwitch = copy.events.click();
  view.state.me.id = 'other';
  view.SubHubSettingsBrowser.mount();
  const otherChart = customDecisionChart(view);
  const otherStats = otherChart.editor.querySelector('.settings-chart-share-stats');
  assert.equal(chartShareMetric(otherStats, '分享码生成'), '0 次本页生成');
  finishCopies.shift()();
  await pendingAfterSwitch;
  assert.equal(chartShareMetric(stats, '复制成功'), '1 次当前样式 1 · 模板库 0');
  assert.equal(chartShareMetric(otherStats, '复制成功'), '0 次当前样式 0 · 模板库 0');
});

test('chart sharing trend buckets successful sources in UTC hours and days', async () => {
  const { view, chart, copy, paste } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const [axis, metric] = trend.querySelectorAll('select');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  view.advance(60 * 60 * 1000, false);
  view.context.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied'); };
  await copy.events.click();
  paste('invalid');
  paste('subhub-reminder-chart.v1:percent|green|001');

  const counts = () => trend.querySelectorAll('dt').map(term => term.parentNode.querySelector('strong').textContent);
  assert.deepEqual(counts(), ['未观测；0 不代表确认零次', '未观测；0 不代表确认零次', '未观测；0 不代表确认零次',
    '未观测；0 不代表确认零次', '2 次 · 完整观测', '2 次 · 完整观测']);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /共 4 次，峰值 2 次/);
  metric.value = 'generated';
  metric.dispatch('change');
  assert.deepEqual(counts(), ['未观测；0 不代表确认零次', '未观测；0 不代表确认零次', '未观测；0 不代表确认零次',
    '未观测；0 不代表确认零次', '1 次 · 完整观测', '1 次 · 完整观测']);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /分享码生成.*共 2 次/);
  metric.value = 'compared';
  metric.dispatch('change');
  assert.deepEqual(counts(), ['未观测；0 不代表确认零次', '未观测；0 不代表确认零次', '未观测；0 不代表确认零次',
    '未观测；0 不代表确认零次', '0 次 · 完整观测', '1 次 · 完整观测']);
  metric.value = 'generated';
  metric.dispatch('change');
  axis.value = 'days';
  axis.dispatch('change');
  assert.equal(counts().length, 7);
  assert.deepEqual(counts().slice(0, 6), Array(6).fill('未观测；0 不代表确认零次'));
  assert.equal(counts()[6], '2 次 · 完整观测');
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /2026-04-25 至 2026-05-01 UTC/);
});

test('chart sharing trend compares adjacent covered UTC windows and exports privacy-safe aggregates', async () => {
  const { view, chart, copy } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const [axis, metric] = trend.querySelectorAll('select');
  const comparison = trend.querySelector('.settings-chart-share-comparison');
  const status = comparison.querySelector('[role="status"]');
  const [csv, json] = comparison.querySelectorAll('button');
  view.context.navigator = { clipboard: { writeText: async () => {} } };

  assert.equal(csv.disabled, true);
  assert.match(status.textContent, /连续开启并覆盖前一 6 个 UTC 小时窗口/);
  await copy.events.click();
  view.advance(11 * 60 * 60 * 1000, false);
  await copy.events.click();
  view.advance(60 * 60 * 1000, false);
  axis.dispatch('change');

  assert.equal(csv.disabled, false);
  assert.match(status.textContent, /前期 2026-05-01T00:00:00\.000Z 至 2026-05-01T06:00:00\.000Z/);
  json.dispatch('click');
  const hourly = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(hourly.schema, 'subhub.chart-share-period-comparison.v1');
  assert.equal(hourly.range, 'hours');
  assert.equal(hourly.previous_period.total, 2);
  assert.equal(hourly.current_period.total, 2);
  assert.deepEqual(hourly.rows.find(row => row.field === 'copiedCurrent'), {
    field: 'copiedCurrent', operation: '复制成功', source: '本页样式', previous_count: 1, current_count: 1, delta: 0,
  });
  assert.doesNotMatch(JSON.stringify(hourly), /subhub-reminder-chart|admin one|incoming|node/);

  csv.dispatch('click');
  const hourlyCsv = await view.downloads.at(-1).blob.text();
  assert.match(hourlyCsv.replace(/^\ufeff/, ''), /^schema,range,unit,window_size,metric,source_filter,source_filter_label,period,current_start_utc,current_end_exclusive_utc,previous_start_utc,previous_end_exclusive_utc,field,operation,source,previous_count,current_count,delta\r\n/);
  assert.match(hourlyCsv, /copiedCurrent,复制成功,本页样式,1,1,0\r\n/);

  metric.value = 'generated';
  metric.dispatch('change');
  const source = trend.querySelector('[data-chart-share-filter="source"]');
  source.value = 'incoming';
  source.dispatch('change');
  assert.equal(json.disabled, true);
  assert.match(status.textContent, /没有匹配操作/);

  source.value = 'all';
  source.dispatch('change');
  metric.value = 'all';
  metric.dispatch('change');
  axis.value = 'days';
  axis.dispatch('change');
  view.advance(13 * 24 * 60 * 60 * 1000, false);
  await copy.events.click();
  view.advance(12 * 60 * 60 * 1000, false);
  axis.dispatch('change');
  assert.equal(json.disabled, false);
  json.dispatch('click');
  const daily = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(daily.range, 'days');
  assert.equal(daily.previous_period.start_utc, '2026-05-01T00:00:00.000Z');
  assert.equal(daily.previous_period.end_exclusive_utc, '2026-05-08T00:00:00.000Z');
  assert.equal(daily.current_period.start_utc, '2026-05-08T00:00:00.000Z');
  assert.equal(daily.current_period.end_exclusive_utc, '2026-05-15T00:00:00.000Z');
  assert.equal(daily.rows.find(row => row.field === 'copiedCurrent').previous_count, 2);
  assert.equal(daily.rows.find(row => row.field === 'copiedCurrent').current_count, 1);
  csv.dispatch('click');
  assert.match(await view.downloads.at(-1).blob.text(), /days,day,7,all,all,全部来源,previous-vs-current,2026-05-08T00:00:00\.000Z,2026-05-15T00:00:00\.000Z,2026-05-01T00:00:00\.000Z,2026-05-08T00:00:00\.000Z/);
});

test('chart sharing trend JSON export follows the selected metric, fills empty UTC hours and contains aggregates only', async () => {
  const { view, chart, copy } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const [axis, metric] = trend.querySelectorAll('select');
  const [csv, json] = trend.querySelectorAll('button');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  metric.value = 'generated';
  metric.dispatch('change');
  assert.equal(json.disabled, false);
  json.dispatch('click');

  assert.equal(view.downloads.length, 1);
  assert.match(view.downloads[0].name, /^subhub-chart-share-trend-hours-generated-\d{4}-\d{2}-\d{2}\.json$/);
  const report = JSON.parse(await view.downloads[0].blob.text());
  assert.deepEqual(Object.keys(report), ['schema', 'version', 'range', 'metric', 'metric_label', 'timezone',
    'observed_from_utc', 'coverage_model', 'exported_at_utc', 'buckets']);
  assert.equal(report.schema, 'subhub.chart-share-trend.v2');
  assert.equal(report.version, 2);
  assert.equal(report.range, 'hours');
  assert.equal(report.metric, 'generated');
  assert.equal(report.timezone, 'UTC');
  assert.equal(report.observed_from_utc, '2026-05-01T00:00:00.000Z');
  assert.equal(report.coverage_model, 'session-start-bucket-v1');
  assert.equal(report.buckets.length, 6);
  assert.deepEqual(report.buckets.map(bucket => bucket.count), [0, 0, 0, 0, 0, 1]);
  assert.ok(report.buckets.every(bucket => Object.keys(bucket).join(',') === 'start_utc,count,coverage'));
  assert.deepEqual(report.buckets.map(bucket => bucket.coverage), ['unobserved', 'unobserved', 'unobserved', 'unobserved', 'unobserved', 'observed']);
  assert.doesNotMatch(await view.downloads[0].blob.text(), /admin one|subhub-reminder-chart|incoming|node/);
  assert.match(trend.querySelector('.settings-chart-share-export-status').textContent, /已导出.*JSON/);
  assert.equal(csv.disabled, false);
  assert.equal(axis.value, 'hours');
});

test('chart sharing trend CSV export uses the selected day range and exports zero-filled buckets', async () => {
  const { view, chart, paste } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const [axis, metric] = trend.querySelectorAll('select');
  const [csv] = trend.querySelectorAll('button');
  paste('subhub-reminder-chart.v1:percent|green|001');
  axis.value = 'days';
  axis.dispatch('change');
  metric.value = 'compared';
  metric.dispatch('change');
  csv.dispatch('click');

  assert.equal(view.downloads.length, 1);
  assert.match(view.downloads[0].name, /^subhub-chart-share-trend-days-compared-\d{4}-\d{2}-\d{2}\.csv$/);
  const report = await view.downloads[0].blob.text();
  const normalizedReport = report.replace(/^\ufeff/, '');
  assert.ok(normalizedReport.startsWith('range,metric,metric_label,timezone,start_utc,count,coverage,observed_from_utc\r\n'));
  const rows = normalizedReport.trimEnd().split('\r\n').slice(1).map(row => row.split(','));
  assert.equal(rows.length, 7);
  assert.ok(rows.every(row => row[0] === 'days' && row[1] === 'compared' && row[3] === 'UTC'));
  assert.deepEqual(rows.map(row => Number(row[5])), [0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(rows.map(row => row[6]), ['unobserved', 'unobserved', 'unobserved', 'unobserved', 'unobserved', 'unobserved', 'observed']);
  assert.ok(rows.every(row => row[7] === '2026-05-01T00:00:00.000Z'));
  assert.match(trend.querySelector('.settings-chart-share-export-status').textContent, /按日.*CSV/);
});

test('chart sharing trend filters UTC dates and minimum counts consistently across chart and downloads', async () => {
  const { view, chart, copy, paste } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const filters = trend.querySelector('.settings-chart-share-filters');
  const start = filters.querySelector('[data-chart-share-filter="start"]');
  const end = filters.querySelector('[data-chart-share-filter="end"]');
  const minimum = filters.querySelector('[data-chart-share-filter="minimum"]');
  const hideEmpty = filters.querySelector('[data-chart-share-filter="hide-empty"]');
  const [csv, json] = trend.querySelector('.settings-chart-share-exports').querySelectorAll('button');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  view.advance(60 * 60 * 1000, false);
  paste('subhub-reminder-chart.v1:percent|green|001');

  start.value = '2026-05-01';
  end.value = '2026-05-01';
  minimum.value = '2';
  hideEmpty.checked = true;
  for (const control of [start, end, minimum, hideEmpty]) control.dispatch('change');
  const bars = () => trend.querySelector('.settings-chart-share-periods').querySelectorAll('div');
  assert.equal(bars().length, 1);
  assert.equal(bars()[0].querySelector('dt').textContent, '2026-05-01 00:00');
  assert.equal(bars()[0].querySelector('strong').textContent, '2 次 · 完整观测');
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /筛选后 1\/6 个时段/);
  json.dispatch('click');
  const jsonData = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.deepEqual(jsonData.filters, {
    start_date_utc: '2026-05-01', end_date_utc: '2026-05-01', minimum_count: 2, hide_empty: true,
  });
  assert.deepEqual(jsonData.buckets.map(bucket => bucket.start_utc), ['2026-05-01T00:00:00.000Z']);

  minimum.value = '1';
  minimum.dispatch('change');
  csv.dispatch('click');
  const csvText = await view.downloads.at(-1).blob.text();
  assert.equal(csvText.trimEnd().split('\r\n').length, 3);
  assert.match(csvText, /2026-05-01T00:00:00\.000Z,2,observed,2026-05-01T00:00:00\.000Z,2026-05-01,2026-05-01,1,true,全部来源,all\r\n/);
  assert.match(csvText, /2026-05-01T01:00:00\.000Z,1,observed,2026-05-01T00:00:00\.000Z,2026-05-01,2026-05-01,1,true,全部来源,all\r\n/);

  start.value = '2026-05-02';
  start.dispatch('change');
  assert.equal(start.getAttribute('aria-invalid'), 'true');
  assert.equal(csv.disabled, true);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /筛选无效/);
  start.value = '';
  start.dispatch('change');
  start.validity = { badInput: true };
  start.dispatch('change');
  assert.equal(start.getAttribute('aria-invalid'), 'true');
  assert.equal(csv.disabled, true);
  assert.equal(json.disabled, true);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /筛选无效/);
  const beforePartialDateExport = view.downloads.length;
  csv.dispatch('click');
  json.dispatch('click');
  assert.equal(view.downloads.length, beforePartialDateExport, 'an incomplete native date input cannot export an unfiltered trend');
  start.validity = { badInput: false };
  start.dispatch('change');
  assert.equal(start.getAttribute('aria-invalid'), 'false');
  assert.equal(json.disabled, false, 'clearing the partial date restores the unfiltered result');
  end.value = '';
  end.validity = { badInput: true };
  end.dispatch('change');
  assert.equal(end.getAttribute('aria-invalid'), 'true');
  assert.equal(csv.disabled, true);
  const beforePartialEndDateExport = view.downloads.length;
  csv.dispatch('click');
  assert.equal(view.downloads.length, beforePartialEndDateExport);
  end.validity = { badInput: false };
  end.dispatch('change');
  assert.equal(end.getAttribute('aria-invalid'), 'false');
  assert.equal(csv.disabled, false, 'clearing a partial end date restores the unfiltered result');
  minimum.value = '-1';
  minimum.dispatch('change');
  assert.equal(minimum.getAttribute('aria-invalid'), 'true');
  assert.equal(json.disabled, true);

  filters.querySelector('[data-chart-share-filter="reset"]').dispatch('click');
  assert.equal(start.value, '');
  assert.equal(end.value, '');
  assert.equal(minimum.value, '');
  assert.equal(hideEmpty.checked, false);
  assert.equal(trend.querySelector('[data-chart-share-filter="coverage"]').value, 'all');
  assert.equal(bars().length, 6);
  assert.equal(json.disabled, false);
});

test('chart sharing trend filters by operation source and preserves the selection in downloads', async () => {
  const { view, chart, copy, paste } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const source = trend.querySelector('[data-chart-share-filter="source"]');
  const metric = trend.querySelectorAll('select')[1];
  const [csv, json] = trend.querySelector('.settings-chart-share-exports').querySelectorAll('button');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  paste('subhub-reminder-chart.v1:percent|green|001');

  source.value = 'incoming';
  source.dispatch('change');
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /收到的分享.*共 1 次/);
  json.dispatch('click');
  const jsonReport = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.deepEqual(jsonReport.filters, {
    start_date_utc: null, end_date_utc: null, minimum_count: 0, hide_empty: false, source: 'incoming',
  });
  assert.deepEqual(jsonReport.buckets.map(row => row.count), [0, 0, 0, 0, 0, 1]);
  assert.deepEqual(jsonReport.buckets.map(row => row.coverage), [
    'unobserved', 'unobserved', 'unobserved', 'unobserved', 'unobserved', 'observed',
  ]);

  csv.dispatch('click');
  const csvReport = (await view.downloads.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csvReport, /filter_start_date_utc,filter_end_date_utc,filter_minimum_count,filter_hide_empty,filter_source,filter_coverage/);
  const csvLines = csvReport.trim().split('\r\n');
  assert.equal(csvLines.length, 7);
  assert.ok(csvLines.slice(1).every(line => line.endsWith(',收到的分享,all')));
  assert.equal(csvLines.slice(1).filter(line => line.includes(',1,observed,2026-05-01T00:00:00.000Z,,,0,false,收到的分享,all')).length, 1);

  source.value = 'library';
  source.dispatch('change');
  assert.equal(json.disabled, true);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /没有匹配时段/);
  trend.querySelector('[data-chart-share-filter="reset"]').dispatch('click');
  assert.equal(source.value, 'all');
  assert.equal(json.disabled, false);
  metric.value = 'generated';
  metric.dispatch('change');
  source.value = 'incoming';
  source.dispatch('change');
  assert.equal(json.disabled, true);
});

test('chart share trend export templates apply one validated field list to JSON and CSV', async () => {
  const { view, chart, copy } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const [csv, json] = trend.querySelector('.settings-chart-share-exports').querySelectorAll('button');
  const template = trend.querySelector('[data-chart-share-template="mode"]');
  const fieldset = trend.querySelector('fieldset');
  const field = kind => fieldset.querySelector(`[data-chart-share-field="${kind}"]`);
  const preview = trend.querySelector('[data-chart-share-template="preview"]');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  const metric = trend.querySelectorAll('select')[1];
  metric.value = 'generated';
  metric.dispatch('change');

  template.value = 'custom';
  template.dispatch('change');
  for (const kind of ['range', 'metric', 'metric_label', 'timezone']) {
    field(kind).checked = false;
    field(kind).dispatch('change');
  }
  assert.match(preview.textContent, /start_utc, count, coverage/);
  json.dispatch('click');
  const jsonData = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(jsonData.schema, 'subhub.chart-share-trend-template.v2');
  assert.deepEqual(jsonData.fields, ['start_utc', 'count', 'coverage']);
  assert.deepEqual(Object.keys(jsonData.rows[0]), ['start_utc', 'count', 'coverage']);
  assert.equal(jsonData.rows.at(-1).count, 1);
  assert.equal(jsonData.rows.at(-1).coverage, 'observed');

  csv.dispatch('click');
  const csvText = (await view.downloads.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csvText, /^observed_from_utc,start_utc,count,coverage\r\n/);
  assert.equal(csvText.trimEnd().split('\r\n').length, 7);
  assert.match(csvText, /2026-05-01T00:00:00\.000Z,1,observed\r\n/);

  field('count').checked = false;
  field('count').dispatch('change');
  assert.match(preview.textContent, /必须同时保留 UTC 起点、次数和观测覆盖/);
  assert.equal(csv.disabled, true);
  assert.equal(json.disabled, true);
  assert.equal(view.downloads.length, 2);
  assert.equal(field('coverage').disabled, true);

  trend.querySelector('[data-chart-share-template="reset"]').dispatch('click');
  assert.equal(template.value, 'full');
  assert.equal(field('count').checked, true);
  assert.equal(field('range').checked, true);
  assert.equal(csv.disabled, false);
  assert.match(preview.textContent, /range, metric, metric_label, timezone, start_utc, count, coverage/);
  json.dispatch('click');
  assert.equal(JSON.parse(await view.downloads.at(-1).blob.text()).schema, 'subhub.chart-share-trend.v2');
});

test('share trend filters reject impossible dates and empty windows while compact exports keep paired time and count', async () => {
  const { view, chart, copy } = chartSharing();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const start = trend.querySelector('[data-chart-share-filter="start"]');
  const end = trend.querySelector('[data-chart-share-filter="end"]');
  const minimum = trend.querySelector('[data-chart-share-filter="minimum"]');
  const template = trend.querySelector('[data-chart-share-template="mode"]');
  const [csv, json] = trend.querySelector('.settings-chart-share-exports').querySelectorAll('button');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();

  start.value = '2026-02-30';
  start.dispatch('change');
  assert.equal(start.getAttribute('aria-invalid'), 'true');
  json.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.match(trend.querySelector('.settings-chart-share-export-status').textContent, /筛选或字段无效/);
  start.value = '2026-05-02';
  end.value = '2026-05-02';
  end.dispatch('change');
  assert.equal(start.getAttribute('aria-invalid'), 'false');
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /没有匹配时段/);
  assert.equal(csv.disabled, true);
  csv.dispatch('click');
  assert.equal(view.downloads.length, 0);

  start.value = end.value = '';
  minimum.value = '1.5';
  minimum.dispatch('change');
  assert.equal(minimum.getAttribute('aria-invalid'), 'true');
  minimum.value = '0';
  minimum.dispatch('change');
  template.value = 'compact';
  template.dispatch('change');
  assert.equal(json.disabled, false);
  json.dispatch('click');
  const report = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(report.template, 'compact');
  assert.deepEqual(report.fields, ['start_utc', 'count', 'coverage']);
  assert.equal(report.rows.length, 6);
  assert.ok(report.rows.every(row => Object.keys(row).join(',') === 'start_utc,count,coverage'));
  csv.dispatch('click');
  assert.match((await view.downloads.at(-1).blob.text()).replace(/^\ufeff/, ''), /^observed_from_utc,start_utc,count,coverage\r\n/);
});

test('chart sharing trend exports reject cleared snapshots and remain retryable after download errors', async () => {
  const { view, chart, copy } = chartSharing();
  const stats = chart.editor.querySelector('.settings-chart-share-stats');
  const trend = stats.querySelector('.settings-chart-share-trend');
  const [, json] = trend.querySelectorAll('button');
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  const originalCreate = view.context.URL.createObjectURL;
  view.context.URL.createObjectURL = blob => {
    const clear = stats.querySelectorAll('button').find(button => button.textContent.includes('清空本页分享统计'));
    clear.dispatch('click');
    clear.dispatch('click');
    return originalCreate(blob);
  };
  json.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.match(trend.querySelector('.settings-chart-share-export-status').textContent, /筛选已变化|过期数据/);
  assert.equal(json.disabled, true);

  view.context.URL.createObjectURL = () => { throw new Error('download unavailable'); };
  await copy.events.click();
  assert.equal(json.disabled, false);
  json.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.match(trend.querySelector('.settings-chart-share-export-status').textContent, /未能下载.*重试/);

  view.context.URL.createObjectURL = originalCreate;
  json.dispatch('click');
  assert.equal(view.downloads.length, 1);
  assert.match(trend.querySelector('.settings-chart-share-export-status').textContent, /已导出.*JSON/);
});

test('clearing chart sharing statistics resets trend controls and ignores pending clipboard results', async () => {
  const { view, chart, copy } = chartSharing();
  const stats = chart.editor.querySelector('.settings-chart-share-stats');
  const trend = stats.querySelector('.settings-chart-share-trend');
  const [axis, metric] = trend.querySelectorAll('select');
  const finishCopies = [];
  view.context.navigator = { clipboard: { writeText: () => new Promise(resolve => { finishCopies.push(resolve); }) } };
  const pending = copy.events.click();
  axis.value = 'days';
  axis.dispatch('change');
  metric.value = 'generated';
  metric.dispatch('change');
  const clear = stats.querySelectorAll('button').find(button => button.textContent.includes('清空本页分享统计'));
  clear.dispatch('click');
  clear.dispatch('click');
  assert.equal(chartShareMetric(stats, '分享码生成'), '0 次本页生成');
  assert.equal(chartShareMetric(stats, '复制成功'), '0 次当前样式 0 · 模板库 0');
  assert.equal(axis.value, 'hours');
  assert.equal(metric.value, 'all');
  assert.equal(trend.querySelector('.settings-chart-share-periods').children.length, 0);

  finishCopies.shift()();
  await pending;
  assert.equal(chartShareMetric(stats, '分享码生成'), '0 次本页生成');
  assert.equal(chartShareMetric(stats, '复制成功'), '0 次当前样式 0 · 模板库 0');
  assert.equal(trend.querySelector('.settings-chart-share-comparison').querySelectorAll('button').every(button => button.disabled), true);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /暂无成功操作/);
});

test('chart template library preserves drafts, isolates accounts and permits safe edits at its cap', () => {
  const templates = Array.from({ length: 12 }, (_, index) => ({
    name: `报表 ${index + 1}`, group: '日报', code: `subhub-reminder-chart.v1:totals|green|11${index % 2}`,
  }));
  const { storage, chart, box } = chartSharing(templates);
  const library = chart.editor.querySelector('.settings-chart-library');
  const [save, receive, rename, , , remove] = library.querySelectorAll('button');
  const [search, group, list, name, category] = library.querySelectorAll('input, select');
  const status = library.querySelector('[role="status"]');
  assert.match(library.querySelector('summary').textContent, /12\/12/);
  assert.equal(save.disabled, true);
  assert.equal(receive.disabled, true);
  list.value = '报表 1';
  list.dispatch('change');
  assert.equal(rename.disabled, false);
  name.value = '季度报表';
  name.dispatch('input');
  category.value = '季度';
  category.dispatch('input');
  assert.equal(name.value, '季度报表');
  assert.equal(category.value, '季度');
  rename.dispatch('click');
  const key = 'subhub.reminder-chart-template-library.v1.admin%20one';
  const saved = JSON.parse(storage.getItem(key));
  assert.equal(saved.length, 12);
  assert.deepEqual(saved[0], { ...templates[0], name: '季度报表', group: '季度' });
  assert.equal(list.value, '季度报表');
  assert.equal(save.disabled, true);

  search.value = '没有匹配';
  search.dispatch('input');
  assert.equal(list.value, '');
  assert.equal(rename.disabled, true);
  search.value = '';
  search.dispatch('input');
  list.value = '季度报表';
  list.dispatch('change');
  remove.dispatch('click');
  library.dispatch('keydown', { key: 'Escape', preventDefault() { this.defaultPrevented = true; } });
  assert.match(status.textContent, /已取消删除确认/);
  assert.equal(storage.getItem(key), JSON.stringify(saved));

  const other = auditFixture({ storage, user: 'other' });
  const otherLibrary = customDecisionChart(other).editor.querySelector('.settings-chart-library');
  assert.match(otherLibrary.querySelector('summary').textContent, /0\/12/);
  assert.equal(storage.getItem('subhub.reminder-chart-template-library.v1.other'), null);
  assert.equal(box.querySelectorAll('button')[3].disabled, true);
});

test('custom chart style persists only on request, isolates accounts and guards stale or failed writes', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const controls = customDecisionChart(view);
  await controls.records.preview('0', '60');
  controls.records.apply.dispatch('click');
  controls.change('mode', 'totals');
  controls.change('empty', false);
  controls.change('color', 'gray');
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  controls.save.dispatch('click');
  assert.match(controls.editor.textContent, /保存失败/);
  storage.setItem = write;
  controls.save.dispatch('click');
  const saved = storage.getItem(chartStyleKey);
  assert.deepEqual(JSON.parse(saved), [{ mode: 'totals', color: 'gray', empty: false, mark: true, newest: false }]);
  const restored = customDecisionChart(auditFixture({ storage }));
  assert.equal(restored.field('color').value, 'gray');
  assert.equal(restored.field('empty').checked, false);
  const other = customDecisionChart(auditFixture({ storage, user: 'bob' }));
  assert.equal(other.field('color').value, 'blue');
  controls.reset.dispatch('click');
  assert.equal(controls.field('mode').value, 'full');
  assert.equal(storage.getItem(chartStyleKey), saved);
  storage.removeItem(chartStyleKey);
  view.windowEvents.get('storage')({ key: chartStyleKey });
  assert.match(controls.editor.textContent, /其他标签页已更新模板/);
  controls.save.dispatch('click');
  assert.match(controls.editor.textContent, /本机模板已变化/);
  assert.equal(storage.getItem(chartStyleKey), null);
  controls.load.dispatch('click');
  controls.change('color', 'red"/><script>');
  controls.save.dispatch('click');
  controls.svg.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.equal(storage.getItem(chartStyleKey), null);
  controls.reset.dispatch('click');
  view.SubHubSettingsBrowser.clear();
  controls.save.dispatch('click');
  assert.equal(storage.getItem(chartStyleKey), null);
});

test('a corrupt chart style is protected without disabling temporary customization', async () => {
  const storage = auditStorage();
  const corrupt = '[{"mode":"full","color":"invalid","empty":true,"mark":true,"newest":false}]';
  storage.setItem(chartStyleKey, corrupt);
  const view = auditFixture({ storage });
  const controls = customDecisionChart(view);
  await controls.records.preview('0', '60');
  controls.records.apply.dispatch('click');
  assert.match(controls.editor.textContent, /无法读取本机模板/);
  assert.equal(controls.save.disabled, true);
  controls.change('color', 'gray');
  controls.save.dispatch('click');
  controls.svg.dispatch('click');
  assert.equal(storage.getItem(chartStyleKey), corrupt);
  assert.match(await view.downloads[0].blob.text(), /#263238/);
});

test('trend files use the current hourly filters and guard empty, pending, stale or detached downloads', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  storage.setItem(key, '[]');
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const chart = records.history.querySelector('.settings-decision-trend');
  const [svg, csv] = chart.querySelectorAll('[data-decision-chart]');
  assert.equal(svg.disabled, true);
  await records.preview('5', '60');
  records.node.value = 'local';
  records.apply.dispatch('click');
  records.filter.value = 'local';
  records.filter.dispatch('change');
  records.history.querySelector('[data-decision-field="audit"]').dispatch('click');
  assert.equal(csv.disabled, true);
  csv.dispatch('click');
  records.history.querySelector('[data-decision-field="node"]').dispatch('click');
  const axis = chart.querySelector('select');
  axis.value = 'hours';
  axis.dispatch('change');
  records.clear.dispatch('click');
  assert.equal(svg.disabled, true);
  svg.dispatch('click');
  records.cancel.dispatch('click');
  const create = view.document.createElement;
  view.document.createElement = tag => {
    const element = create(tag);
    if (tag === 'a') element.click = () => { throw new Error('PRIVATE'); };
    return element;
  };
  svg.dispatch('click');
  assert.equal(view.blobs.size, 0);
  assert.match(chart.textContent, /无法下载趋势/);
  assert.doesNotMatch(chart.textContent, /PRIVATE/);
  view.document.createElement = create;
  svg.dispatch('click');
  csv.dispatch('click');
  assert.equal(view.downloads[0].name, 'subhub-reminder-trend-hour-2026-05-01.svg');
  assert.match(await view.downloads[0].blob.text(), /取舍趋势 · 改名撤销提醒 · 保留本机/);
  const lines = (await view.downloads[1].blob.text()).trim().split('\r\n');
  assert.equal(lines.length, 7);
  assert.equal(lines[6], 'node,local,hour,2026-05-01T00:00:00.000Z,0,1,1,false');
  view.setAdmin(false);
  svg.dispatch('click');
  view.setAdmin(true);
  storage.setItem(key, '[]');
  csv.dispatch('click');
  assert.match(chart.textContent, /本机存档已变化/);
  view.windowEvents.get('storage')({ key });
  assert.equal(svg.disabled, true);
  view.SubHubSettingsBrowser.clear();
  svg.dispatch('click');
  assert.equal(view.downloads.length, 2);
});

test('preference decisions record only confirmed conflicts with before, incoming and final values', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  assert.equal(records.remember.checked, false);
  await records.preview('0', '60');
  assert.equal(records.items().length, 0);
  records.node.value = 'local';
  records.apply.dispatch('click');
  assert.equal(records.items().length, 2);
  assert.match(records.items()[0].textContent, /改名撤销提醒.*本机 提前 10 秒，文件 关闭.*保留本机.*结果为提前 10 秒/);
  assert.match(records.items()[1].textContent, /审计撤销提醒.*使用文件.*结果为提前 60 秒/);
  assert.doesNotMatch(records.history.textContent, /PRIVATE|admin/);
  assert.deepEqual([...storage.data.keys()], ['subhub.audit-cleanup-reminder.v1.admin%20one']);
  await records.preview('10', '60');
  records.apply.dispatch('click');
  assert.equal(records.items().length, 2);
  await records.preview('5', '60');
  records.node.value = records.audit.value = 'local';
  records.apply.dispatch('click');
  assert.equal(records.items().length, 3);
  assert.match(records.items()[0].textContent, /文件 提前 5 秒.*保留本机/);
  records.filter.value = 'import';
  records.filter.dispatch('change');
  assert.equal(records.items().length, 1);
  assert.match(records.history.querySelector('summary').textContent, /1\/3/);
  records.clear.dispatch('click');
  assert.match(records.history.textContent, /全部 3 项.*包含筛选外/);
  records.cancel.dispatch('click');
  assert.equal(view.document.activeElement, records.clear);
  assert.equal(records.items().length, 1);
  records.clear.dispatch('click');
  records.clear.dispatch('click');
  assert.equal(records.items().length, 0);
  assert.equal(view.document.activeElement, records.filter);
  assert.equal(storage.getItem('subhub.audit-cleanup-reminder.v1.admin%20one'), '60');
  assert.deepEqual(view.calls, []);
});

test('decision cards count confirmed differences and drill into the same outcomes used by both exports', async () => {
  const view = auditFixture({ storage: auditStorage() });
  const records = reminderDecisions(view);
  const [all, node, audit] = records.history.querySelectorAll('[data-decision-field]');
  const [csv, json] = records.history.querySelectorAll('[data-decision-export]');
  assert.equal(all.getAttribute('aria-pressed'), 'true');
  assert.equal(node.getAttribute('aria-controls'), records.history.querySelector('ol').id);
  assert.equal(all.querySelector('progress').hidden, true);
  await records.preview('0', '60');
  assert.match(all.textContent, /0 项暂无取舍/);
  records.audit.value = 'local';
  records.apply.dispatch('click');
  await records.preview('30', '10');
  records.node.value = 'local';
  records.apply.dispatch('click');
  assert.match(all.textContent, /3 项使用文件 1（33%）· 保留本机 2最终开启 1 · 关闭 2/);
  assert.match(all.textContent, /本机值保持 2 · 新启用 0 · 关闭 1 · 调整 0/);
  assert.equal(all.querySelector('progress').value, 1);
  assert.equal(all.querySelector('progress').max, 3);
  assert.match(node.textContent, /2 项使用文件 1（50%）· 保留本机 1最终开启 0 · 关闭 2/);
  assert.match(node.textContent, /本机值保持 1 · 新启用 0 · 关闭 1 · 调整 0/);
  assert.match(audit.textContent, /1 项使用文件 0（0%）· 保留本机 1最终开启 1 · 关闭 0/);
  assert.match(audit.textContent, /本机值保持 1 · 新启用 0 · 关闭 0 · 调整 0/);
  records.clear.dispatch('click');
  node.dispatch('click');
  assert.equal(records.cancel.hidden, true);
  assert.equal(node.getAttribute('aria-pressed'), 'true');
  assert.equal(all.getAttribute('aria-pressed'), 'false');
  assert.equal(records.items().length, 2);
  assert.match(records.history.querySelector('#settingsDecisionExportScope').textContent, /改名撤销提醒.*2 项记录/);
  json.dispatch('click');
  const payload = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(payload.field, 'node');
  assert.equal(payload.filter, 'all');
  assert.deepEqual(payload.entries.map(row => [row.field, row.decision, row.result_seconds]), [['node', 'local', 0], ['node', 'import', 0]]);
  records.filter.value = 'import';
  records.filter.dispatch('change');
  assert.match(node.textContent, /1 项使用文件 1（100%）/);
  csv.dispatch('click');
  const lines = (await view.downloads[1].blob.text()).trim().split('\r\n');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /,node,10,0,import,0$/);
  audit.dispatch('click');
  assert.equal(records.items().length, 0);
  assert.equal(audit.querySelector('progress').hidden, true);
  assert.equal(csv.disabled, true);
  assert.equal(json.disabled, true);
  await records.preview('30', '5');
  records.apply.dispatch('click');
  assert.equal(all.getAttribute('aria-pressed'), 'true');
  assert.equal(records.filter.value, 'all');
  assert.equal(records.items().length, 5);
  assert.deepEqual(view.calls, []);
});

test('decision totals follow bounded retained rows, storage refreshes and confirmed clearing', () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const rows = Array.from({ length: 20 }, (_, index) => ({ time: 100 - index, before: '0', incoming: '10',
    field: index < 8 ? 'audit' : 'node', decision: index < 10 ? 'import' : 'local' }));
  storage.setItem(key, JSON.stringify(rows));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const [all, node, audit] = records.history.querySelectorAll('[data-decision-field]');
  assert.match(all.textContent, /20 项使用文件 10（50%）/);
  assert.match(node.textContent, /12 项使用文件 2（17%）.*开启 2 · 关闭 10/);
  assert.match(node.textContent, /本机值保持 10 · 新启用 2 · 关闭 0 · 调整 0/);
  assert.match(audit.textContent, /8 项使用文件 8（100%）/);
  node.dispatch('click');
  storage.setItem(key, JSON.stringify(rows.slice(0, 8)));
  view.windowEvents.get('storage')({ key });
  assert.equal(records.items().length, 0);
  assert.match(all.textContent, /8 项/);
  audit.dispatch('click');
  records.clear.dispatch('click');
  records.clear.dispatch('click');
  assert.equal(all.getAttribute('aria-pressed'), 'true');
  assert.match(all.textContent, /0 项暂无取舍/);
  assert.equal(all.querySelector('progress').value, 0);
  assert.deepEqual(JSON.parse(storage.getItem(key)), []);
});

test('decision direction summaries distinguish retained, enabled, disabled and adjusted reminder values', () => {
  const storage = auditStorage();
  storage.setItem('subhub.reminder-decisions.v1.admin%20one', JSON.stringify([
    { time: 4000, before: '0', incoming: '10', field: 'node', decision: 'import' },
    { time: 3000, before: '10', incoming: '0', field: 'node', decision: 'import' },
    { time: 2000, before: '10', incoming: '30', field: 'audit', decision: 'import' },
    { time: 1000, before: '30', incoming: '60', field: 'audit', decision: 'local' },
  ]));
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const [all, , audit] = records.history.querySelectorAll('[data-decision-field]');
  assert.match(all.textContent, /4 项.*本机值保持 1 · 新启用 1 · 关闭 1 · 调整 1/);
  records.filter.value = 'import';
  records.filter.dispatch('change');
  assert.match(all.textContent, /3 项.*本机值保持 0 · 新启用 1 · 关闭 1 · 调整 1/);
  audit.dispatch('click');
  assert.match(audit.textContent, /1 项.*本机值保持 0 · 新启用 0 · 关闭 0 · 调整 1/);
  assert.deepEqual(view.calls, []);
});

test('decision exports follow the visible filter, preserve zero and distinguish incoming from retained values', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const [csv, json] = records.history.querySelectorAll('[data-decision-export]');
  assert.equal(csv.disabled, true);
  assert.equal(json.disabled, true);
  assert.equal(csv.getAttribute('aria-describedby'), 'settingsDecisionExportScope');
  await records.preview('0', '60');
  records.node.value = 'local';
  records.apply.dispatch('click');
  assert.equal(csv.disabled, false);
  assert.equal(json.disabled, false);
  const original = [...storage.data];
  csv.dispatch('click');
  const table = view.downloads[0];
  assert.equal(table.name, 'subhub-reminder-decisions-2026-05-01.csv');
  assert.equal(table.blob.type, 'text/csv;charset=utf-8');
  assert.deepEqual((await table.blob.text()).trim().split('\r\n'), [
    'time_utc,field,before_seconds,incoming_seconds,decision,result_seconds',
    '2026-05-01T00:00:00.000Z,node,10,0,local,10',
    '2026-05-01T00:00:00.000Z,audit,10,60,import,60',
  ]);
  view.advance(1000);
  await records.preview('0', '60');
  records.apply.dispatch('click');
  records.filter.value = 'import';
  records.filter.dispatch('change');
  assert.match(records.history.querySelector('#settingsDecisionExportScope').textContent, /2 项记录/);
  json.dispatch('click');
  const file = view.downloads[1];
  assert.equal(file.name, 'subhub-reminder-decisions-2026-05-01.json');
  const content = await file.blob.text();
  assert.doesNotMatch(content, /PRIVATE|admin|local|account|storage/);
  assert.deepEqual(JSON.parse(content), {
    schema: 'subhub.reminder-decisions.v1', filter: 'import', exportedAt: '2026-05-01T00:00:01.000Z',
    entries: [
      { time_utc: '2026-05-01T00:00:01.000Z', field: 'node', before_seconds: 10, incoming_seconds: 0, decision: 'import', result_seconds: 0 },
      { time_utc: '2026-05-01T00:00:00.000Z', field: 'audit', before_seconds: 10, incoming_seconds: 60, decision: 'import', result_seconds: 60 },
    ],
  });
  assert.equal(view.blobs.size, 0);
  assert.deepEqual([...storage.data], [...original, ['subhub.node-cleanup-reminder.v1.admin%20one', '0']]);
  records.clear.dispatch('click');
  assert.equal(csv.disabled, true);
  csv.dispatch('click');
  records.cancel.dispatch('click');
  assert.equal(csv.disabled, false);
  assert.equal(view.downloads.length, 2);
  assert.deepEqual(view.calls, []);
});

test('decision downloads recover from denied saves and refuse stale, empty or detached scopes', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  storage.setItem(key, '[]');
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const button = records.history.querySelector('[data-decision-export="json"]');
  await records.preview('5', '10');
  records.apply.dispatch('click');
  records.filter.value = 'local';
  records.filter.dispatch('change');
  assert.equal(button.disabled, true);
  button.dispatch('click');
  records.filter.value = 'all';
  records.filter.dispatch('change');
  const create = view.document.createElement;
  view.document.createElement = tag => {
    const element = create(tag);
    if (tag === 'a') element.click = () => { throw new Error('PRIVATE'); };
    return element;
  };
  button.dispatch('click');
  assert.equal(view.blobs.size, 0);
  assert.match(records.history.textContent, /无法下载取舍记录/);
  assert.doesNotMatch(records.history.textContent, /PRIVATE/);
  view.document.createElement = create;
  button.dispatch('click');
  assert.equal(view.downloads.length, 1);
  view.setAdmin(false);
  button.dispatch('click');
  view.setAdmin(true);
  view.state.me.id = 'other';
  button.dispatch('click');
  view.state.me.id = 'admin one';
  storage.setItem(key, '[]');
  button.dispatch('click');
  assert.match(records.history.textContent, /本机存档已变化/);
  view.windowEvents.get('storage')({ key });
  assert.equal(button.disabled, true);
  view.SubHubSettingsBrowser.clear();
  button.dispatch('click');
  assert.equal(view.downloads.length, 1);
});

test('decision retention is opt-in, bounded, isolated and independent from reminder exports and audit retention', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  records.remember.checked = true;
  records.remember.dispatch('change');
  for (let index = 0; index < 11; index++) {
    await records.preview('5', '0');
    records.node.value = records.audit.value = 'local';
    records.apply.dispatch('click');
    view.advance(1000);
  }
  const saved = JSON.parse(storage.getItem(key));
  assert.equal(saved.length, 20);
  assert.deepEqual(saved[0], { time: Date.UTC(2026, 4, 1) + 10000, field: 'node', before: '10', incoming: '5', decision: 'local' });
  assert.equal(saved.at(-1).time, Date.UTC(2026, 4, 1) + 1000);
  assert.equal(storage.data.size, 1);
  const reload = reminderDecisions(auditFixture({ storage }));
  assert.equal(reload.items().length, 20);
  assert.equal(reload.remember.checked, true);
  assert.equal(reminderDecisions(auditFixture({ storage, user: 'other' })).items().length, 0);
  view.policy.querySelector('.settings-reminder-transfer').querySelector('button').dispatch('click');
  assert.doesNotMatch(await view.downloads[0].blob.text(), /decision|before|incoming|time|PRIVATE|admin/);
  reload.remember.checked = false;
  reload.remember.dispatch('change');
  assert.equal(storage.getItem(key), null);
  assert.equal(reload.items().length, 20);
  view.windowEvents.get('storage')({ key });
  assert.equal(records.items().length, 0);
  assert.equal(records.remember.checked, false);
  assert.equal(reminderDecisions(auditFixture({ storage })).items().length, 0);
});

test('unsaved decisions keep a warning across filters and retry separately from applying preferences', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const nodeKey = 'subhub.node-cleanup-reminder.v1.admin%20one';
  storage.setItem(key, '[]');
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  const write = storage.setItem;
  storage.setItem = (name, value) => {
    if (name === key) throw new Error('PRIVATE');
    write(name, value);
  };
  await records.preview('5', '10');
  records.apply.dispatch('click');
  assert.equal(storage.getItem(nodeKey), '5');
  assert.equal(storage.getItem(key), '[]');
  const exportScope = records.history.querySelector('#settingsDecisionExportScope');
  assert.match(exportScope.textContent, /含本页未保存的取舍/);
  records.history.querySelector('[data-decision-export="json"]').dispatch('click');
  const report = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(report.entries[0].result_seconds, 5);
  assert.equal(records.retry.hidden, false);
  assert.match(records.history.textContent, /未保存取舍记录/);
  assert.equal(storage.getItem(key), '[]');
  records.filter.value = 'local';
  records.filter.dispatch('change');
  assert.match(records.history.querySelector('summary').textContent, /有记录未保存/);
  assert.match(records.history.textContent, /未保存取舍记录/);
  assert.doesNotMatch(records.history.textContent, /PRIVATE/);
  records.clear.dispatch('click');
  records.history.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { this.cancelBubble = true; } });
  assert.equal(records.cancel.hidden, true);
  assert.equal(view.document.activeElement, records.clear);
  assert.equal(records.retry.hidden, false);
  storage.setItem = write;
  storage.setItem(nodeKey, '60');
  records.retry.dispatch('click');
  assert.equal(storage.getItem(nodeKey), '60');
  assert.equal(JSON.parse(storage.getItem(key))[0].incoming, '5');
  assert.equal(records.retry.hidden, true);
  assert.doesNotMatch(exportScope.textContent, /未保存/);
  assert.equal(view.document.activeElement, records.filter);
  assert.match(records.history.querySelector('summary').textContent, /本机保存/);
});

test('stale, rejected and failed decisions cannot overwrite other tabs or mark failed imports as applied', async () => {
  const storage = auditStorage();
  const key = 'subhub.reminder-decisions.v1.admin%20one';
  const nodeKey = 'subhub.node-cleanup-reminder.v1.admin%20one';
  storage.setItem(key, '[]');
  const view = auditFixture({ storage });
  const records = reminderDecisions(view);
  await records.preview('5', '30');
  records.node.value = records.audit.value = 'local';
  storage.setItem(nodeKey, '60');
  records.apply.dispatch('click');
  assert.equal(records.items().length, 0);
  await records.preview('5', '30');
  const invalid = '[{"decision":"PRIVATE"}]';
  storage.setItem(key, invalid);
  records.apply.dispatch('click');
  assert.equal(storage.getItem(nodeKey), '5');
  assert.equal(storage.getItem(key), invalid);
  assert.match(records.history.textContent, /未保存取舍记录/);
  records.retry.dispatch('click');
  assert.equal(storage.getItem(key), invalid);
  view.windowEvents.get('storage')({ key });
  assert.equal(records.remember.disabled, true);
  assert.doesNotMatch(records.history.textContent, /PRIVATE/);
  await records.preview('30', '0');
  view.setAdmin(false);
  records.apply.dispatch('click');
  assert.equal(storage.getItem(nodeKey), '5');
  assert.equal(records.items().length, 0);
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.policy.querySelector('.settings-reminder-history'), null);
});

function customAlertControls(view) {
  const graph = alertTrend(view);
  const editor = graph.comparison.querySelector('.settings-alert-custom-editor');
  const groups = editor.querySelectorAll('[role="group"]');
  const [save, reset] = editor.querySelectorAll('button');
  return { graph, editor, save, reset, picker: graph.comparison.querySelector('#settingsAlertExportTemplate'),
    fields: groups[0].querySelectorAll('input'), delta: groups[1].querySelectorAll('input'),
    notice: editor.querySelector('#settingsAlertCustomStatus'),
    exports: graph.comparison.querySelectorAll('[data-alert-export]') };
}

function alertPresets(view) {
  view.save({ check_interval_min: 12 });
  const controls = customAlertControls(view);
  controls.picker.value = 'custom';
  controls.picker.dispatch('change');
  const box = controls.editor.querySelector('.settings-alert-presets');
  const name = box.querySelector('input');
  const [apply, remove, store, cancel] = box.querySelectorAll('button');
  return { ...controls, box, name, apply, remove, store, cancel, select: box.querySelector('select'),
    setFields(fields, delta) {
      for (const input of controls.fields) input.checked = fields.includes(input.value);
      for (const input of controls.delta) input.checked = delta.includes(input.value);
      controls.fields[0].dispatch('change');
    },
    add(value) {
      name.value = value;
      name.dispatch('input');
      store.dispatch('click');
    },
  };
}

test('field preset selection disables a sole choice without blocking apply, delete or later choices', () => {
  const view = auditFixture({ storage: auditStorage() });
  const controls = alertPresets(view);
  assert.equal(controls.select.disabled, true);
  controls.add('唯一预设');
  assert.equal(controls.select.children.length, 1);
  assert.equal(controls.select.disabled, true);
  assert.equal(controls.apply.disabled, false);
  assert.equal(controls.remove.disabled, false);
  assert.equal(view.document.activeElement, controls.apply);
  controls.add('第二预设');
  assert.equal(controls.select.disabled, false);
  assert.equal(view.document.activeElement, controls.select);
  controls.remove.dispatch('click');
  controls.remove.dispatch('click');
  assert.equal(controls.select.children.length, 1);
  assert.equal(controls.select.disabled, true);
  assert.equal(view.document.activeElement, controls.apply);
  controls.add('再次新增');
  assert.equal(controls.select.disabled, false);
});

test('named field presets preview and apply reusable selections without changing the default template or exporting names', async () => {
  const storage = auditStorage();
  const key = 'subhub.settings-alert-presets.v1.admin%20one';
  const view = auditFixture({ storage });
  const controls = alertPresets(view);
  controls.setFields(['alerts', 'period'], ['alerts']);
  controls.add('  早班  ');
  controls.setFields(['records'], []);
  controls.add('记录量');
  assert.equal(controls.select.value, '记录量');
  assert.deepEqual(JSON.parse(storage.getItem(key)), [
    { name: '记录量', fields: ['records'], delta: [] }, { name: '早班', fields: ['period', 'alerts'], delta: ['alerts'] },
  ]);
  const next = auditFixture({ storage });
  const restored = alertPresets(next);
  assert.equal(restored.select.children.length, 2);
  assert.equal(restored.fields.filter(input => input.checked).length, 7);
  restored.select.value = '早班';
  restored.select.dispatch('change');
  assert.match(restored.box.querySelector('#settingsAlertPresetColumns').textContent, /period, alerts, delta_alerts$/);
  assert.equal(restored.fields.filter(input => input.checked).length, 7);
  restored.apply.dispatch('click');
  assert.deepEqual(restored.fields.filter(input => input.checked).map(input => input.value), ['period', 'alerts']);
  assert.deepEqual(restored.delta.filter(input => input.checked).map(input => input.value), ['alerts']);
  restored.exports[0].dispatch('click');
  restored.exports[1].dispatch('click');
  const json = await next.downloads[0].blob.text();
  assert.deepEqual(JSON.parse(json).periods[0], { period: '本期', alerts: 0 });
  assert.doesNotMatch(json, /早班|记录量|admin|records/);
  assert.match(await next.downloads[1].blob.text(), /^field,category,unit,window_size,period,alerts,delta_alerts\r\n/);
  assert.equal(storage.getItem('subhub.settings-alert-export-template.v1.admin%20one'), null);
  assert.equal(alertPresets(auditFixture({ storage, user: 'other' })).select.children.length, 0);
  assert.deepEqual(next.calls, []);
});

function presetSharing(view) {
  const controls = alertPresets(view);
  const sharing = controls.box.querySelector('.settings-preset-sharing');
  const [copy, read, discard, use] = sharing.querySelectorAll('button');
  const [output, input] = sharing.querySelectorAll('textarea');
  return { ...controls, copy, read, discard, use, output, input,
    preview: sharing.querySelector('#settingsPresetSharePreview'),
    paste(text) {
      input.value = text;
      input.dispatch('input');
      read.dispatch('click');
    },
  };
}

test('field preset codes share only the saved columns and require preview before adopting or saving them', async () => {
  const sender = auditFixture({ storage: auditStorage() });
  const source = presetSharing(sender);
  const clipboard = [];
  sender.context.navigator = { clipboard: { writeText: async text => clipboard.push(text) } };
  assert.equal(source.copy.disabled, true);
  source.setFields(['period', 'records'], ['alerts']);
  source.add('PRIVATE 名称');
  source.setFields(['covered_units'], ['percentage_points']);
  await source.copy.events.click();
  assert.equal(source.output.readOnly, true);
  assert.equal(source.output.hidden, false);
  assert.equal(source.output.value, 'subhub-alert-fields.v1:period,records|alerts');
  assert.deepEqual(clipboard, [source.output.value]);
  assert.match(source.preview.textContent, /已复制/);
  source.discard.dispatch('click');
  assert.equal(source.output.value, '');
  assert.equal(source.output.hidden, true);
  assert.equal(sender.document.activeElement, source.input);

  const storage = auditStorage();
  const view = auditFixture({ storage, user: 'receiver' });
  const receiver = presetSharing(view);
  receiver.setFields(['records', 'alerts'], []);
  receiver.save.dispatch('click');
  const previous = [...storage.data];
  const draft = () => receiver.fields.filter(input => input.checked).map(input => input.value);
  const scope = receiver.graph.comparison.querySelector('#settingsAlertExportScope').textContent;
  receiver.paste(`  ${clipboard[0]}\n`);
  assert.equal(receiver.use.disabled, false);
  assert.equal(receiver.use.getAttribute('aria-describedby'), receiver.preview.id);
  assert.match(receiver.preview.textContent, /新增 period, delta_alerts。移除 alerts/);
  assert.deepEqual(draft(), ['records', 'alerts']);
  assert.deepEqual([...storage.data], previous);
  receiver.use.dispatch('click');
  assert.equal(receiver.use.disabled, true);
  assert.equal(receiver.input.value, '');
  assert.equal(view.document.activeElement, receiver.name);
  assert.deepEqual(draft(), ['period', 'records']);
  assert.deepEqual(receiver.delta.filter(input => input.checked).map(input => input.value), ['alerts']);
  assert.equal(receiver.graph.comparison.querySelector('#settingsAlertExportScope').textContent, scope);
  assert.deepEqual([...storage.data], previous);
  receiver.exports[1].dispatch('click');
  assert.match(await view.downloads[0].blob.text(), /^field,category,unit,window_size,period,records,delta_alerts\r\n/);
  receiver.add('值班');
  assert.deepEqual(JSON.parse(storage.getItem('subhub.settings-alert-presets.v1.receiver')),
    [{ name: '值班', fields: ['period', 'records'], delta: ['alerts'] }]);
  assert.deepEqual(view.calls, []);
});

test('shared field preview rejects invalid or stale codes, cancels pending deletions and preserves the local draft', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const shared = presetSharing(view);
  const prefix = 'subhub-alert-fields.v1:';
  const valid = prefix + 'records|';
  shared.setFields(['alerts'], []);
  shared.add('已存');
  const before = [...storage.data];
  shared.remove.dispatch('click');
  shared.paste(valid);
  assert.equal(shared.cancel.hidden, true);
  assert.equal(shared.use.disabled, false);
  for (const suffix of ['|alerts', 'records', 'records,records|', 'period|alerts,alerts', 'bad|', 'period|period',
    'period|alerts|', 'period|<script>', 'period|' + ' '.repeat(256)]) {
    shared.paste(prefix + suffix);
    assert.equal(shared.use.disabled, true);
    assert.match(shared.preview.textContent, /分享码无效/);
    assert.doesNotMatch(shared.preview.textContent, /script/);
    shared.use.dispatch('click');
  }
  shared.paste('subhub-alert-fields.v2:records|');
  assert.equal(shared.use.disabled, true);
  shared.paste(valid);
  shared.input.value = prefix + 'period|';
  shared.use.dispatch('click');
  assert.match(shared.preview.textContent, /重新预览/);
  shared.paste(valid);
  shared.setFields(['alerts'], ['percentage_points']);
  assert.equal(shared.use.disabled, true);
  shared.paste(valid);
  view.setAdmin(false);
  shared.use.dispatch('click');
  view.setAdmin(true);
  assert.deepEqual(shared.fields.filter(input => input.checked).map(input => input.value), ['alerts']);
  view.windowEvents.get('storage')({ key: 'subhub.settings-alert-presets.v1.admin%20one' });
  assert.equal(shared.input.value, '');
  assert.equal(shared.use.disabled, true);
  assert.deepEqual([...storage.data], before);
});

test('preset clipboard failure falls back to manual copy and late completions cannot restore cleared controls', async () => {
  const view = auditFixture({ storage: auditStorage() });
  const shared = presetSharing(view);
  shared.setFields(['alerts'], []);
  shared.add('本机');
  view.context.navigator = { clipboard: { writeText: async () => { throw new Error('clipboard denied'); } } };
  let selections = 0;
  shared.output.select = () => { selections++; };
  shared.copy.focus();
  await shared.copy.events.click();
  assert.equal(selections, 1);
  assert.equal(view.document.activeElement, shared.output);
  assert.match(shared.preview.textContent, /手动复制/);
  assert.equal(shared.output.value, 'subhub-alert-fields.v1:alerts|');
  let rejectCopy;
  view.context.navigator = { clipboard: { writeText: () => new Promise((resolve, reject) => { rejectCopy = reject; }) } };
  shared.copy.focus();
  const drift = shared.copy.events.click();
  shared.input.focus();
  rejectCopy(new Error('clipboard denied'));
  await drift;
  assert.equal(view.document.activeElement, shared.input, 'preset fallback preserves focus moved during clipboard failure');
  shared.discard.dispatch('click');
  let resolveCopy;
  view.context.navigator = { clipboard: { writeText: () => new Promise(resolve => { resolveCopy = resolve; }) } };
  shared.copy.focus();
  const pending = shared.copy.events.click();
  shared.paste('subhub-alert-fields.v1:alerts|');
  assert.match(shared.preview.textContent, /与当前勾选一致/);
  view.SubHubSettingsBrowser.clear();
  resolveCopy();
  await pending;
  assert.equal(shared.preview.textContent, '');
  assert.equal(shared.output.value, '');
  assert.equal(shared.input.value, '');
  assert.equal(shared.copy.disabled, true);
  assert.equal(shared.use.disabled, true);
  assert.equal(selections, 1);
});

function sharedLibrary(view) {
  const shared = presetSharing(view);
  const shelf = shared.box.querySelector('.settings-share-library');
  const [collect, previewSaved, copySaved, forget, clear, cancelForget] = shelf.querySelectorAll('button');
  const filter = shelf.querySelector('[aria-label="按分享来源筛选"]');
  const saved = shelf.querySelector('[aria-label="已收录的字段分享码"]');
  const groups = shelf.querySelector('[aria-label="按收录分组筛选"]');
  const fieldFilter = shelf.querySelector('[aria-label="按字段筛选分享库"]');
  const fromDate = shelf.querySelector('[data-share-library-filter="from"]');
  const toDate = shelf.querySelector('[data-share-library-filter="to"]');
  const filterStatus = shelf.querySelector('.settings-share-library-filter-status');
  const resetFilters = shelf.querySelector('[data-share-library-filter="reset"]');
  const organizer = shelf.querySelector('.settings-share-groups');
  const destination = organizer.querySelector('select');
  const groupName = organizer.querySelector('input');
  const move = organizer.querySelector('button');
  return { ...shared, shelf, collect, previewSaved, copySaved, forget, clear, cancelForget, filter, saved, groups,
    fieldFilter, fromDate, toDate, filterStatus, resetFilters, organizer,
    destination, groupName, move,
    group(value) { groups.value = value; groups.dispatch('change'); },
    moveTo(value, name = '') {
      destination.value = value;
      destination.dispatch('change');
      if (value === 'new') {
        groupName.value = name;
        groupName.dispatch('input');
      }
      move.dispatch('click');
    },
    source(value) { filter.value = value; filter.dispatch('change'); },
    collectCode(text) { shared.paste(`subhub-alert-fields.v1:${text}`); collect.dispatch('click'); },
  };
}

test('collected field selectors disable a sole match and recover after additions or filter changes', () => {
  const view = auditFixture({ storage: auditStorage() });
  const library = sharedLibrary(view);
  assert.equal(library.saved.disabled, true);
  library.collectCode('period|');
  assert.equal(library.saved.children.length, 1);
  assert.equal(library.saved.disabled, true);
  assert.equal(library.previewSaved.disabled, false);
  assert.equal(library.copySaved.disabled, false);
  assert.equal(library.forget.disabled, false);
  assert.equal(view.document.activeElement, library.previewSaved);
  library.collectCode('records|');
  assert.equal(library.saved.children.length, 2);
  assert.equal(library.saved.disabled, false);
  assert.equal(view.document.activeElement, library.saved);
  library.source('generated');
  assert.equal(library.saved.children.length, 0);
  assert.equal(library.saved.disabled, true);
  library.source('received');
  assert.equal(library.saved.disabled, false);
  library.forget.dispatch('click');
  library.forget.dispatch('click');
  assert.equal(library.saved.children.length, 1);
  assert.equal(library.saved.disabled, true);
  assert.equal(library.previewSaved.disabled, false);
  library.collectCode('alerts|');
  assert.equal(library.saved.disabled, false);
});

function libraryBatch(view) {
  const library = sharedLibrary(view);
  const box = library.shelf.querySelector('.settings-share-batch');
  const [all, clear, preview, confirm, cancel] = box.querySelectorAll('button');
  const target = box.querySelector('select');
  const input = box.querySelector('[aria-label="批量新建收录分组名"]');
  const picks = () => box.querySelector('.settings-share-batch-items').querySelectorAll('input');
  const feedback = box.querySelector('#settingsShareBatchPreview');
  return { library, box, all, clear, preview, confirm, cancel, target, input, picks, feedback,
    pick(index) {
      const item = picks()[index];
      item.checked = !item.checked;
      item.dispatch('change');
    },
    prepare(value, name = '') {
      target.value = value;
      target.dispatch('change');
      if (value === 'new') {
        input.value = name;
        input.dispatch('input');
      }
      preview.dispatch('click');
    },
  };
}

const shareLibraryKey = 'subhub.settings-field-shares.v1.admin%20one';
function batchStorage() {
  const storage = auditStorage();
  storage.setItem(shareLibraryKey, JSON.stringify([
    { source: 'generated', time: 4500, fields: ['period'], delta: [], group: '甲' },
    { source: 'received', time: 3000, fields: ['period'], delta: [], group: '甲' },
    { source: 'received', time: 2000, fields: ['alerts'], delta: ['alerts'], group: '乙' },
    { source: 'received', time: 1000, fields: ['records'], delta: [] },
  ]));
  return storage;
}

test('batch group history snapshots the old fields and groups and filters by the original destination', () => {
  const storage = batchStorage();
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const { library } = batch;
  const box = library.shelf.querySelector('.settings-share-history');
  const rows = () => box.querySelectorAll('details');
  const target = box.querySelector('select');
  assert.equal(target.disabled, true);
  library.source('received');
  batch.all.dispatch('click');
  batch.prepare('group:甲');
  assert.equal(rows().length, 0);
  batch.confirm.dispatch('click');
  assert.equal(target.disabled, false);
  assert.match(rows()[0].textContent, /2026-05-01 00:00:00 UTC.*收到的分享 · 移动 2 项至组「甲」，跳过 1 项/);
  assert.deepEqual(rows()[0].querySelectorAll('li').map(item => item.textContent), [
    '收到的分享 · 组「乙」 · alerts, delta_alerts', '收到的分享 · 未分组 · records',
  ]);
  view.advance(1000);
  batch.all.dispatch('click');
  batch.prepare('new', '<汇总>');
  batch.confirm.dispatch('click');
  assert.equal(rows().length, 2);
  assert.match(rows()[0].textContent, /00:00:01 UTC.*移动 3 项至组「<汇总>」/);
  assert.equal(rows()[0].querySelector('span').children.length, 0);
  assert.match(box.textContent, /显示 2\/2 批，移动 5 项，跳过 1 项/);
  assert.doesNotMatch(box.textContent, /subhub-alert-fields|admin one|\|alerts/);
  library.source('generated');
  library.moveTo('none');
  assert.doesNotMatch(library.groups.textContent, /组「甲」/);
  assert.match(target.textContent, /组「甲」/);
  target.value = 'group:甲';
  target.dispatch('change');
  assert.equal(rows().length, 1);
  assert.match(box.textContent, /显示 1\/2 批，移动 2 项，跳过 1 项/);
  assert.equal(library.filter.value, 'generated');
  assert.equal(batch.picks().length, 1);
  const snapshot = storage.getItem(shareLibraryKey);
  const [erase, cancel] = box.querySelectorAll('button');
  erase.dispatch('click');
  assert.match(box.textContent, /全部 2 批历史，包括其他目标分组/);
  assert.equal(view.document.activeElement, cancel);
  cancel.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { this.cancelBubble = true; } });
  assert.equal(view.document.activeElement, erase);
  assert.equal(cancel.hidden, true);
  assert.equal(rows().length, 1);
  erase.dispatch('click');
  erase.dispatch('click');
  assert.equal(view.document.activeElement, box.querySelector('summary'));
  assert.equal(rows().length, 0);
  assert.equal(erase.disabled, true);
  assert.doesNotMatch(box.textContent, /汇总|组「甲」/);
  assert.equal(storage.getItem(shareLibraryKey), snapshot);
  assert.deepEqual(view.calls, []);
});

test('batch group history excludes cancelled, failed, stale, unchanged and single preset moves', () => {
  const storage = batchStorage();
  const before = storage.getItem(shareLibraryKey);
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const history = batch.library.shelf.querySelector('.settings-share-history');
  batch.pick(0);
  batch.prepare('group:甲');
  batch.confirm.dispatch('click');
  batch.prepare('none');
  batch.cancel.dispatch('click');
  batch.preview.dispatch('click');
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  batch.confirm.dispatch('click');
  storage.setItem = write;
  batch.preview.dispatch('click');
  storage.setItem(shareLibraryKey, JSON.stringify(JSON.parse(before).slice(1)));
  batch.confirm.dispatch('click');
  batch.library.moveTo('none');
  assert.equal(history.querySelectorAll('details').length, 0);
  assert.match(history.textContent, /本页暂无批量移动/);
  batch.all.dispatch('click');
  batch.prepare('none');
  batch.confirm.dispatch('click');
  assert.match(history.textContent, /移动 1 项至未分组，跳过 2 项/);
  batch.library.clear.dispatch('click');
  batch.library.clear.dispatch('click');
  assert.equal(history.querySelectorAll('details').length, 0);
  assert.equal(storage.getItem(shareLibraryKey), null);
});

test('batch group history keeps ten successful batches in this page and resets on session change', () => {
  const storage = batchStorage();
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const history = batch.library.shelf.querySelector('.settings-share-history');
  for (let index = 1; index <= 11; index++) {
    batch.all.dispatch('click');
    batch.prepare('new', `分组 ${index}`);
    batch.confirm.dispatch('click');
  }
  const rows = history.querySelectorAll('details');
  assert.equal(rows.length, 10);
  assert.match(rows[0].textContent, /移.*至组「分组 11」/);
  assert.match(rows.at(-1).textContent, /移.*至组「分组 2」/);
  assert.doesNotMatch(history.querySelector('select').textContent, /组「分组 1」/);
  const fresh = libraryBatch(auditFixture({ storage }));
  assert.equal(fresh.library.shelf.querySelector('.settings-share-history').querySelectorAll('details').length, 0);
  view.windowEvents.get('storage')({ key: shareLibraryKey });
  assert.equal(history.querySelectorAll('details').length, 10);
  view.context.authEpoch++;
  view.SubHubSettingsBrowser.clear();
  assert.equal(history.querySelectorAll('details').length, 0);
  assert.doesNotMatch(history.textContent, /分组 11|period/);
  assert.equal(history.open, false);
});

function batchUndo(batch, index = 0) {
  const box = batch.library.shelf.querySelector('.settings-share-history');
  const row = box.querySelectorAll('details')[index];
  const [trigger, confirm, cancel] = row.querySelectorAll('button');
  const preview = row.querySelector('.settings-share-undo-review');
  return { box, row, trigger, confirm, cancel, preview };
}

test('preset undo log shows successful restores in execution order with original times and filterable skips', () => {
  const storage = batchStorage();
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const log = batch.library.shelf.querySelector('.settings-share-undo-log');
  const filter = log.querySelector('select');
  const rows = () => log.querySelectorAll('details');
  assert.equal(filter.disabled, true);
  for (const name of ['第一组', '<第二组>']) {
    batch.all.dispatch('click');
    batch.prepare('new', name);
    batch.confirm.dispatch('click');
    view.advance(1000);
  }
  assert.equal(rows().length, 0);
  const second = batchUndo(batch);
  second.trigger.dispatch('click');
  second.confirm.dispatch('click');
  assert.equal(filter.disabled, false);
  assert.match(rows()[0].textContent, /00:00:02 UTC.*组「<第二组>」.*完整撤销.*00:00:01 UTC/);
  assert.equal(rows()[0].querySelector('span').children.length, 0);
  assert.equal(rows()[0].querySelectorAll('li').length, 4);
  batch.library.source('generated');
  batch.library.moveTo('none');
  const first = batchUndo(batch, 1);
  first.trigger.dispatch('click');
  first.confirm.dispatch('click');
  assert.equal(rows().length, 2);
  assert.match(rows()[0].textContent, /组「第一组」.*部分撤销，恢复 3 项，跳过 1 项.*跳过（分组已变化）/);
  assert.match(rows()[1].textContent, /组「<第二组>」.*完整撤销/);
  assert.match(log.textContent, /显示 2\/2 批，恢复 7 项，跳过 1 项/);
  assert.doesNotMatch(log.textContent, /admin one|subhub-alert-fields/);
  const snapshot = [...storage.data];
  for (const [value, expected] of [['full', /恢复 4 项，跳过 0 项/], ['partial', /恢复 3 项，跳过 1 项/]]) {
    filter.value = value;
    filter.dispatch('change');
    assert.equal(rows().length, 1);
    assert.match(log.querySelector('[role="status"]').textContent, expected);
    assert.equal(batch.library.filter.value, 'generated');
  }
  const [erase, cancel] = first.box.querySelectorAll('button');
  erase.dispatch('click');
  assert.match(first.box.textContent, /撤销记录也会清空/);
  cancel.dispatch('click');
  assert.equal(rows().length, 1);
  erase.dispatch('click');
  erase.dispatch('click');
  assert.equal(rows().length, 0);
  assert.equal(filter.value, 'all');
  assert.equal(filter.disabled, true);
  assert.deepEqual([...storage.data], snapshot);
  assert.deepEqual(view.calls, []);
});

test('preset undo log excludes cancellations and write failures and expires with its original batch or account', () => {
  const storage = batchStorage();
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const log = batch.library.shelf.querySelector('.settings-share-undo-log');
  const moveAll = name => {
    batch.all.dispatch('click');
    batch.prepare('new', name);
    batch.confirm.dispatch('click');
  };
  moveAll('保留期限');
  const undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  undo.cancel.dispatch('click');
  assert.equal(log.querySelector('details'), null);
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  undo.trigger.dispatch('click');
  undo.confirm.dispatch('click');
  assert.match(undo.preview.textContent, /撤销未写入/);
  assert.equal(log.querySelector('details'), null);
  storage.setItem = write;
  undo.trigger.dispatch('click');
  undo.confirm.dispatch('click');
  assert.match(log.textContent, /保留期限/);
  const fresh = libraryBatch(auditFixture({ storage }));
  assert.doesNotMatch(fresh.library.shelf.querySelector('.settings-share-undo-log').textContent, /保留期限/);
  for (let index = 1; index <= 9; index++) moveAll(`分组 ${index}`);
  assert.match(log.textContent, /保留期限/);
  moveAll('阈值');
  assert.equal(log.querySelector('details'), null);
  assert.doesNotMatch(log.textContent, /保留期限/);
  const recent = batchUndo(batch);
  recent.trigger.dispatch('click');
  recent.confirm.dispatch('click');
  assert.match(log.textContent, /组「阈值」/);
  log.open = true;
  view.context.authEpoch++;
  view.SubHubSettingsBrowser.clear();
  assert.equal(log.open, false);
  assert.equal(log.querySelector('details'), null);
  assert.doesNotMatch(log.textContent, /阈值|分组 9/);
  assert.deepEqual(view.calls, []);
});

test('confirmed preset undo restores the original groups across filters in one write and cannot replay', () => {
  const storage = batchStorage();
  const before = JSON.parse(storage.getItem(shareLibraryKey));
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  batch.all.dispatch('click');
  batch.prepare('group:甲');
  batch.confirm.dispatch('click');
  batch.library.source('generated');
  const { box, row, trigger, confirm, preview } = batchUndo(batch);
  const writes = [];
  const write = storage.setItem;
  storage.setItem = (key, text) => { writes.push(key); write(key, text); };
  trigger.dispatch('click');
  assert.equal(view.document.activeElement, confirm);
  assert.equal(confirm.getAttribute('aria-describedby'), preview.id);
  assert.match(preview.textContent, /将恢复 2 项，跳过 0 项/);
  assert.match(preview.textContent, /收到的分享 · 组「乙」 · alerts, delta_alerts/);
  assert.match(preview.textContent, /未分组 · records/);
  assert.doesNotMatch(preview.textContent, /本机生成|period|subhub-alert/);
  confirm.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { this.cancelBubble = true; } });
  assert.equal(view.document.activeElement, trigger);
  assert.equal(confirm.disabled, true);
  confirm.dispatch('click');
  assert.deepEqual(writes, []);
  trigger.dispatch('click');
  confirm.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(shareLibraryKey)), before);
  assert.deepEqual(writes, [shareLibraryKey]);
  assert.equal(view.document.activeElement, row.querySelector('summary'));
  assert.match(row.textContent, /已完整撤销，恢复 2 项，跳过 0 项/);
  assert.equal(row.querySelector('button'), null);
  assert.equal(batch.library.filter.value, 'generated');
  assert.equal(batch.picks().length, 1);
  trigger.dispatch('click');
  confirm.dispatch('click');
  box.querySelector('select').dispatch('change');
  assert.match(box.textContent, /已完整撤销/);
  assert.deepEqual(writes, [shareLibraryKey]);
  assert.deepEqual(view.calls, []);
});

test('partial preset undo skips re-collected, manually moved back and removed entries', () => {
  const storage = batchStorage();
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  batch.all.dispatch('click');
  batch.prepare('new', '月底');
  batch.confirm.dispatch('click');
  batch.library.source('generated');
  batch.library.moveTo('none');
  batch.library.moveTo('group:月底');
  batch.library.source('received');
  batch.library.forget.dispatch('click');
  batch.library.forget.dispatch('click');
  batch.library.collectCode('alerts|alerts');
  const { row, trigger, confirm, preview } = batchUndo(batch);
  trigger.dispatch('click');
  assert.match(preview.textContent, /将恢复 1 项，跳过 3 项/);
  assert.match(preview.textContent, /跳过（预设已更新）/);
  assert.match(preview.textContent, /跳过（已移除）/);
  assert.match(preview.textContent, /跳过（已重新收录）/);
  confirm.dispatch('click');
  assert.match(row.textContent, /已部分撤销，恢复 1 项，跳过 3 项/);
  const result = JSON.parse(storage.getItem(shareLibraryKey));
  assert.deepEqual(result.map(item => item.group), ['月底', '月底', undefined]);
  assert.equal(result[0].time, Date.UTC(2026, 4, 1));
  assert.deepEqual(view.calls, []);
});

test('preset undo handles a no-longer-retained original group and permits no restore when all members changed', () => {
  const storage = batchStorage();
  const before = storage.getItem(shareLibraryKey);
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  batch.all.dispatch('click');
  batch.prepare('group:乙');
  batch.confirm.dispatch('click');
  assert.doesNotMatch(batch.library.groups.textContent, /组「甲」/);
  let undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  assert.match(undo.preview.textContent, /将恢复 3 项/);
  undo.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), before);
  assert.match(batch.library.groups.textContent, /组「甲」/);
  batch.all.dispatch('click');
  batch.prepare('new', '之后');
  batch.confirm.dispatch('click');
  batch.all.dispatch('click');
  batch.prepare('none');
  batch.confirm.dispatch('click');
  undo = batchUndo(batch, 1);
  const { trigger, confirm, preview } = undo;
  const snapshot = storage.getItem(shareLibraryKey);
  trigger.dispatch('click');
  assert.match(preview.textContent, /暂无可恢复的预设/);
  assert.match(preview.textContent, /分组已变化/);
  assert.equal(confirm.disabled, true);
  confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), snapshot);
  assert.deepEqual(view.calls, []);
});

test('successive preset undo restores the earlier move identity and protects against stale storage and failed writes', () => {
  const storage = batchStorage();
  const before = storage.getItem(shareLibraryKey);
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  for (const name of ['初次', '再次']) {
    batch.all.dispatch('click');
    batch.prepare('new', name);
    batch.confirm.dispatch('click');
  }
  let undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  const write = storage.setItem;
  const moved = storage.getItem(shareLibraryKey);
  storage.setItem = () => { throw new Error('quota'); };
  undo.confirm.dispatch('click');
  assert.match(undo.preview.textContent, /撤销未写入/);
  assert.equal(storage.getItem(shareLibraryKey), moved);
  storage.setItem = write;
  undo.trigger.dispatch('click');
  undo.confirm.dispatch('click');
  assert.ok(JSON.parse(storage.getItem(shareLibraryKey)).every(item => item.group === '初次'));
  view.windowEvents.get('storage')({ key: shareLibraryKey });
  undo = batchUndo(batch, 1);
  undo.trigger.dispatch('click');
  undo.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), before);
  batch.all.dispatch('click');
  batch.prepare('new', '陈旧');
  batch.confirm.dispatch('click');
  undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  storage.setItem(shareLibraryKey, before);
  undo.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), before);
  assert.match(batch.library.shelf.textContent, /分享库已变化/);
  undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  assert.match(undo.preview.textContent, /暂无可恢复的预设/);
  view.context.authEpoch++;
  undo.confirm.dispatch('click');
  view.SubHubSettingsBrowser.clear();
  assert.equal(undo.box.querySelectorAll('details').length, 0);
  assert.equal(storage.getItem(shareLibraryKey), before);
});

test('new moves, filtering and removal confirmations expire any pending preset undo', () => {
  const storage = batchStorage();
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  batch.all.dispatch('click');
  batch.prepare('new', '完成');
  batch.confirm.dispatch('click');
  const moved = storage.getItem(shareLibraryKey);
  let undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  batch.pick(0);
  undo.confirm.dispatch('click');
  assert.equal(undo.confirm.disabled, true);
  assert.equal(storage.getItem(shareLibraryKey), moved);
  undo.trigger.dispatch('click');
  batch.library.forget.dispatch('click');
  assert.equal(undo.confirm.disabled, true);
  undo.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), moved);
  batch.library.cancelForget.dispatch('click');
  undo.trigger.dispatch('click');
  batch.library.source('received');
  undo.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), moved);
  undo = batchUndo(batch);
  undo.trigger.dispatch('click');
  const [erase] = undo.box.querySelectorAll('button');
  erase.dispatch('click');
  undo.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), moved);
  erase.dispatch('click');
  assert.equal(undo.box.querySelectorAll('details').length, 0);
  assert.equal(storage.getItem(shareLibraryKey), moved);
});

test('batch preset moves preview only filtered shares and write one snapshot with unchanged IDs, fields and times', async () => {
  const storage = batchStorage();
  const before = JSON.parse(storage.getItem(shareLibraryKey));
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const { library } = batch;
  const writes = [];
  const write = storage.setItem;
  storage.setItem = (key, value) => { writes.push(key); write(key, value); };
  library.source('received');
  assert.equal(batch.picks().length, 3);
  batch.all.dispatch('click');
  assert.equal(batch.all.disabled, true);
  assert.equal(view.document.activeElement, batch.clear);
  batch.prepare('group:甲');
  assert.match(batch.feedback.textContent, /将 2 项移至组「甲」，跳过 1 项/);
  assert.match(batch.feedback.textContent, /alerts, delta_alerts.*records/);
  assert.doesNotMatch(batch.feedback.textContent, /本机生成|period/);
  assert.equal(view.document.activeElement, batch.confirm);
  assert.deepEqual(writes, []);
  batch.confirm.dispatch('click');
  assert.deepEqual(writes, [shareLibraryKey]);
  assert.deepEqual(JSON.parse(storage.getItem(shareLibraryKey)), before.map(item => ({ ...item, group: '甲' })));
  assert.equal(view.document.activeElement, library.saved);
  assert.match(library.saved.value, /alerts\|alerts/);
  assert.equal(library.filter.value, 'received');
  assert.doesNotMatch(library.groups.textContent, /乙/);
  assert.equal(batch.preview.disabled, true);
  library.group('group:甲');
  batch.pick(0);
  batch.pick(1);
  batch.prepare('new', '  周期 <汇总>  ');
  batch.confirm.dispatch('click');
  assert.equal(library.groups.value, 'group:周期 <汇总>');
  assert.equal(batch.picks().length, 2);
  batch.all.dispatch('click');
  batch.prepare('none');
  batch.confirm.dispatch('click');
  assert.equal(library.groups.value, 'none');
  const updated = JSON.parse(storage.getItem(shareLibraryKey));
  assert.deepEqual(updated.map(item => item.group), ['甲', undefined, undefined, '甲']);
  assert.deepEqual(writes, Array(3).fill(shareLibraryKey));
  assert.doesNotMatch(storage.getItem(shareLibraryKey), /汇总|subhub-alert/);
  assert.deepEqual(view.calls, []);
});

test('batch selection and confirmation can be cancelled and never outlive changed filters or removal requests', () => {
  const storage = batchStorage();
  const before = storage.getItem(shareLibraryKey);
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  const { library } = batch;
  library.group('group:甲');
  batch.all.dispatch('click');
  batch.prepare('group:甲');
  assert.match(batch.feedback.textContent, /无需移动/);
  assert.equal(batch.confirm.disabled, true);
  for (const name of ['甲', '', '坏\u202e名', 'a'.repeat(25)]) {
    batch.prepare('new', name);
    assert.match(batch.feedback.textContent, /请输入 1 至 24 字/);
    assert.equal(view.document.activeElement, batch.input);
    assert.equal(batch.confirm.disabled, true);
  }
  batch.prepare('none');
  batch.confirm.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { this.cancelBubble = true; } });
  assert.equal(batch.confirm.disabled, true);
  assert.equal(view.document.activeElement, batch.preview);
  assert.ok(batch.picks().every(item => item.checked));
  batch.preview.dispatch('click');
  batch.pick(0);
  assert.equal(batch.confirm.disabled, true);
  batch.preview.dispatch('click');
  batch.cancel.dispatch('click');
  assert.equal(batch.confirm.disabled, true);
  batch.preview.dispatch('click');
  library.clear.dispatch('click');
  assert.equal(batch.confirm.disabled, true);
  batch.preview.dispatch('click');
  assert.equal(library.cancelForget.hidden, true);
  assert.equal(batch.confirm.disabled, false);
  library.source('received');
  assert.equal(batch.confirm.disabled, true);
  assert.equal(batch.picks().length, 1);
  assert.ok(batch.picks().every(item => !item.checked));
  batch.confirm.dispatch('click');
  batch.all.dispatch('click');
  batch.clear.dispatch('click');
  assert.equal(batch.preview.disabled, true);
  assert.equal(view.document.activeElement, batch.all);
  assert.equal(storage.getItem(shareLibraryKey), before);
});

test('bulk presets reject stale selections and sessions, preserve checks after a quota failure and retry safely', () => {
  const storage = batchStorage();
  const before = storage.getItem(shareLibraryKey);
  const view = auditFixture({ storage });
  const batch = libraryBatch(view);
  batch.all.dispatch('click');
  batch.prepare('new', '新组');
  batch.input.value = '别组';
  batch.confirm.dispatch('click');
  assert.match(batch.feedback.textContent, /重新预览/);
  assert.equal(storage.getItem(shareLibraryKey), before);
  batch.preview.dispatch('click');
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  batch.confirm.dispatch('click');
  assert.match(batch.feedback.textContent, /未写入/);
  assert.ok(batch.picks().every(item => item.checked));
  assert.equal(batch.input.value, '别组');
  assert.equal(view.document.activeElement, batch.preview);
  storage.setItem = write;
  batch.preview.dispatch('click');
  batch.confirm.dispatch('click');
  assert.ok(JSON.parse(storage.getItem(shareLibraryKey)).every(item => item.group === '别组'));
  batch.all.dispatch('click');
  batch.prepare('none');
  storage.setItem(shareLibraryKey, before);
  batch.confirm.dispatch('click');
  assert.match(batch.library.shelf.textContent, /分享库已变化/);
  assert.equal(batch.confirm.disabled, true);
  batch.pick(0);
  batch.prepare('none');
  view.setAdmin(false);
  batch.confirm.dispatch('click');
  view.setAdmin(true);
  view.context.authEpoch++;
  batch.confirm.dispatch('click');
  assert.equal(storage.getItem(shareLibraryKey), before);
  view.SubHubSettingsBrowser.clear();
  assert.equal(batch.picks().length, 0);
  assert.equal(batch.box.hidden, true);
  assert.equal(batch.input.value, '');
});

test('collected presets keep their local group on duplicate collection and never put it in previews or copies', async () => {
  const key = 'subhub.settings-field-shares.v1.admin%20one';
  const storage = auditStorage();
  const legacy = { source: 'received', fields: ['period'], delta: ['alerts'], time: 12345 };
  storage.setItem(key, JSON.stringify([legacy]));
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  const clipboard = [];
  view.context.navigator = { clipboard: { writeText: async text => clipboard.push(text) } };
  assert.match(library.saved.textContent, /未分组/);
  assert.equal(library.move.disabled, true);
  library.group('none');
  library.moveTo('new', '  <夜班>  ');
  assert.equal(library.groups.value, 'group:<夜班>');
  assert.equal(library.saved.disabled, true);
  assert.equal(view.document.activeElement, library.previewSaved);
  assert.equal(library.saved.querySelector('option').children.length, 0);
  assert.deepEqual(JSON.parse(storage.getItem(key)), [{ ...legacy, group: '<夜班>' }]);
  view.advance(600);
  library.collectCode('period|alerts');
  assert.equal(library.groups.value, 'all');
  assert.deepEqual(JSON.parse(storage.getItem(key)), [{ ...legacy, group: '<夜班>', time: Date.UTC(2026, 4, 1) + 600 }]);
  library.previewSaved.dispatch('click');
  assert.equal(library.input.value, 'subhub-alert-fields.v1:period|alerts');
  assert.doesNotMatch(library.preview.textContent, /夜班/);
  await library.copySaved.events.click();
  assert.deepEqual(clipboard, ['subhub-alert-fields.v1:period|alerts']);
  const restored = sharedLibrary(auditFixture({ storage }));
  assert.match(restored.groups.textContent, /组「<夜班>」（1）/);
  assert.doesNotMatch(sharedLibrary(auditFixture({ storage, user: 'other' })).shelf.textContent, /夜班/);
  restored.group('group:<夜班>');
  restored.moveTo('none');
  assert.equal(restored.groups.value, 'none');
  assert.doesNotMatch(restored.groups.textContent, /夜班/);
  assert.doesNotMatch(storage.getItem(key), /group|夜班/);
  assert.deepEqual(view.calls, []);
});

test('library group counts follow source, allow moving to another group and invalidate pending removals', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  const clipboard = [];
  view.context.navigator = { clipboard: { writeText: async text => clipboard.push(text) } };
  library.setFields(['period'], []);
  library.add('导出日期');
  await library.copy.events.click();
  assert.deepEqual(clipboard, ['subhub-alert-fields.v1:period|']);
  library.collect.dispatch('click');
  library.moveTo('new', 'all');
  library.collectCode('period|');
  library.collectCode('alerts|');
  library.moveTo('new', '对账');
  library.group('group:all');
  assert.equal(library.saved.children.length, 1);
  library.source('received');
  assert.equal(library.saved.children.length, 0);
  assert.equal(library.organizer.hidden, true);
  assert.match(library.groups.textContent, /全部分组（2）.*未分组（1）.*组「all」（0）/);
  library.clear.dispatch('click');
  assert.match(library.shelf.textContent, /全部 3 项，包含其他来源和分组/);
  library.group('group:对账');
  assert.equal(library.cancelForget.hidden, true);
  assert.equal(library.organizer.hidden, false);
  const id = library.saved.value;
  library.forget.dispatch('click');
  library.moveTo('group:all');
  assert.equal(library.cancelForget.hidden, true);
  assert.equal(library.saved.value, id);
  assert.equal(library.groups.value, 'group:all');
  assert.equal(library.filter.value, 'received');
  assert.doesNotMatch(library.groups.textContent, /对账/);
  library.source('all');
  assert.equal(library.saved.children.length, 2);
  assert.match(library.groups.textContent, /组「all」（2）/);
  library.group('none');
  assert.equal(library.saved.children.length, 1);
  assert.match(library.saved.textContent, /收到的分享/);
  assert.deepEqual(view.calls, []);
});

test('group edits reject unsafe or duplicate names, keep retryable drafts and guard storage or session changes', () => {
  const key = 'subhub.settings-field-shares.v1.admin%20one';
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  library.collectCode('records|');
  library.moveTo('new', '汇总');
  library.collectCode('alerts|');
  const before = storage.getItem(key);
  for (const name of ['  ', 'a'.repeat(25), '伪\u202e装', '断\u0000行', '汇总']) {
    library.moveTo('new', name);
    assert.equal(view.document.activeElement, library.groupName);
    assert.match(library.shelf.textContent, /请输入 1 至 24 字/);
    assert.equal(storage.getItem(key), before);
  }
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  library.moveTo('new', '跟进');
  assert.equal(library.groupName.value, '跟进');
  assert.match(library.shelf.textContent, /无法写入/);
  assert.equal(storage.getItem(key), before);
  storage.setItem = write;
  library.move.dispatch('click');
  assert.equal(JSON.parse(storage.getItem(key))[0].group, '跟进');
  storage.setItem(key, before);
  library.moveTo('group:汇总');
  assert.match(library.shelf.textContent, /分享库已变化/);
  assert.equal(storage.getItem(key), before);
  const invalid = JSON.stringify([{ ...JSON.parse(before)[0], group: 'PRIVATE\u202e' }]);
  storage.setItem(key, invalid);
  view.windowEvents.get('storage')({ key });
  assert.match(library.shelf.textContent, /无法读取/);
  assert.doesNotMatch(library.shelf.textContent, /PRIVATE/);
  assert.equal(library.organizer.hidden, true);
  storage.setItem(key, before);
  view.windowEvents.get('storage')({ key });
  view.setAdmin(false);
  library.moveTo('group:汇总');
  view.setAdmin(true);
  view.context.authEpoch++;
  library.moveTo('new', '过期会话');
  assert.equal(storage.getItem(key), before);
  view.SubHubSettingsBrowser.clear();
  assert.equal(library.groupName.value, '');
  assert.doesNotMatch(library.shelf.textContent, /汇总|过期会话/);
});

test('the share library only stores explicitly collected canonical fields and separates origins per account', async () => {
  const key = 'subhub.settings-field-shares.v1.admin%20one';
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  const clipboard = [];
  view.context.navigator = { clipboard: { writeText: async text => clipboard.push(text) } };
  assert.equal(library.collect.disabled, true);
  library.setFields(['period', 'records'], ['alerts']);
  library.add('PRIVATE 本机名称');
  await library.copy.events.click();
  assert.equal(storage.getItem(key), null);
  assert.equal(library.collect.disabled, false);
  library.collect.dispatch('click');
  assert.equal(view.document.activeElement, library.previewSaved);
  assert.equal(library.saved.children.length, 1);
  assert.match(library.saved.textContent, /本机生成/);
  assert.match(library.shelf.querySelector('#settingsShareLibraryColumns').textContent, /period, records, delta_alerts/);
  library.collectCode('records,period|alerts');
  assert.equal(library.saved.children.length, 2);
  view.advance(500);
  library.collectCode('period,records|alerts');
  assert.match(library.shelf.textContent, /已更新收录时间/);
  const rows = JSON.parse(storage.getItem(key));
  assert.deepEqual(rows, [
    { source: 'received', fields: ['period', 'records'], delta: ['alerts'], time: Date.UTC(2026, 4, 1) + 500 },
    { source: 'generated', fields: ['period', 'records'], delta: ['alerts'], time: Date.UTC(2026, 4, 1) },
  ]);
  assert.doesNotMatch(storage.getItem(key), /admin|PRIVATE|subhub-alert|check_interval/);
  assert.equal(sharedLibrary(auditFixture({ storage, user: 'other' })).saved.children.length, 0);
  const restored = sharedLibrary(auditFixture({ storage }));
  assert.equal(restored.saved.children.length, 2);
  restored.source('generated');
  assert.equal(restored.saved.children.length, 1);
  assert.doesNotMatch(restored.saved.textContent, /收到的分享/);
  library.source('received');
  await library.copySaved.events.click();
  assert.deepEqual(clipboard, ['subhub-alert-fields.v1:period,records|alerts', 'subhub-alert-fields.v1:period,records|alerts']);
  assert.match(library.collect.textContent, /收到的分享/);
  assert.deepEqual(view.calls, []);
});

test('share library combines UTC collection dates and period or delta field filters without changing stored entries', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  library.collectCode('period|alerts');
  view.advance(86400000);
  library.collectCode('records|percentage_points');
  const before = storage.getItem(shareLibraryKey);
  assert.equal(library.saved.children.length, 2);

  library.fieldFilter.value = 'delta:percentage_points';
  library.fieldFilter.dispatch('change');
  assert.equal(library.saved.children.length, 1);
  assert.match(library.filterStatus.textContent, /命中 1\/2 项.*差值 · percentage_points/);
  assert.match(library.shelf.querySelector('#settingsShareLibraryColumns').textContent, /delta_percentage_points/);

  library.fromDate.value = '2026-05-02';
  library.toDate.value = '2026-05-02';
  library.fromDate.dispatch('change');
  library.toDate.dispatch('change');
  assert.equal(library.saved.children.length, 1);
  assert.match(library.filterStatus.textContent, /日期按 UTC 首尾含日/);

  library.fromDate.value = '2026-02-30';
  library.fromDate.dispatch('change');
  assert.equal(library.fromDate.getAttribute('aria-invalid'), 'true');
  assert.equal(library.saved.children.length, 0);
  assert.match(library.filterStatus.textContent, /日期范围或字段筛选无效/);

  library.resetFilters.dispatch('click');
  assert.equal(view.document.activeElement, library.filter);
  assert.equal(library.filter.value, 'all');
  assert.equal(library.fieldFilter.value, 'all');
  assert.equal(library.fromDate.value, '');
  assert.equal(library.toDate.value, '');
  assert.equal(library.saved.children.length, 2);
  assert.equal(storage.getItem(shareLibraryKey), before);
  assert.deepEqual(view.calls, []);
});

test('reopening shared fields goes through preview, and removing or clearing codes never edits presets or defaults', () => {
  const storage = auditStorage();
  const key = 'subhub.settings-field-shares.v1.admin%20one';
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  library.setFields(['alerts'], []);
  library.add('晚班');
  library.save.dispatch('click');
  const previous = [...storage.data];
  library.collectCode('period|alerts');
  library.collectCode('records|');
  library.saved.value = library.saved.children[1].value;
  library.saved.dispatch('change');
  library.previewSaved.dispatch('click');
  assert.equal(view.document.activeElement, library.use);
  assert.equal(library.input.value, 'subhub-alert-fields.v1:period|alerts');
  assert.match(library.preview.textContent, /新增 period, delta_alerts。移除 alerts/);
  assert.deepEqual(library.fields.filter(input => input.checked).map(input => input.value), ['alerts']);
  library.use.dispatch('click');
  assert.deepEqual(library.fields.filter(input => input.checked).map(input => input.value), ['period']);
  assert.equal(library.collect.disabled, true);
  library.forget.dispatch('click');
  assert.equal(library.cancelForget.hidden, false);
  library.forget.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { this.cancelBubble = true; } });
  assert.equal(view.document.activeElement, library.forget);
  assert.equal(library.cancelForget.hidden, true);
  assert.equal(JSON.parse(storage.getItem(key)).length, 2);
  library.forget.dispatch('click');
  library.forget.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(key)).map(entry => entry.fields), [['records']]);
  library.clear.dispatch('click');
  library.source('generated');
  assert.equal(library.cancelForget.hidden, true);
  assert.equal(library.previewSaved.disabled, true);
  assert.equal(library.copySaved.disabled, true);
  assert.equal(library.forget.disabled, true);
  library.clear.dispatch('click');
  assert.match(library.shelf.textContent, /全部 1 项，包含其他来源/);
  library.clear.dispatch('click');
  assert.equal(view.document.activeElement, library.filter);
  assert.equal(storage.getItem(key), null);
  assert.deepEqual([...storage.data], previous);
  assert.deepEqual(library.fields.filter(input => input.checked).map(input => input.value), ['period']);
});

test('share collection rejects invalid data and stale writes and can retry full storage without losing the selection', () => {
  const key = 'subhub.settings-field-shares.v1.admin%20one';
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  library.collectCode('not_a_column|');
  assert.equal(storage.getItem(key), null);
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  library.collectCode('period|');
  assert.match(library.shelf.textContent, /无法写入/);
  assert.equal(library.saved.children.length, 0);
  storage.setItem = write;
  library.collect.dispatch('click');
  assert.equal(library.saved.children.length, 1);
  for (const field of ['records', 'alerts', 'start_utc', 'period']) {
    for (const diff of ['', 'alerts', 'percentage_points']) library.collectCode(`${field}|${diff}`);
  }
  const before = storage.getItem(key);
  assert.equal(JSON.parse(before).length, 12);
  library.collectCode('end_exclusive_utc|');
  assert.match(library.shelf.textContent, /已满 12 项/);
  assert.equal(storage.getItem(key), before);
  library.collectCode('period|');
  assert.match(library.shelf.textContent, /更新收录时间/);
  library.clear.dispatch('click');
  storage.setItem(key, '[]');
  library.clear.dispatch('click');
  assert.equal(storage.getItem(key), '[]');
  assert.match(library.shelf.textContent, /分享库已变化/);
  assert.equal(library.cancelForget.hidden, true);
  storage.setItem(key, before);
  view.windowEvents.get('storage')({ key });
  assert.equal(library.saved.children.length, 12);
  library.previewSaved.dispatch('click');
  const bad = JSON.stringify([{ source: 'received', fields: ['PRIVATE'], delta: [], time: 1234 }]);
  storage.setItem(key, bad);
  view.windowEvents.get('storage')({ key });
  assert.equal(library.use.disabled, true);
  assert.equal(library.input.value, '');
  assert.match(library.shelf.textContent, /无法读取/);
  assert.doesNotMatch(library.shelf.textContent, /PRIVATE/);
  library.collectCode('records|');
  assert.equal(library.collect.disabled, true);
  assert.equal(library.use.disabled, false);
  assert.equal(storage.getItem(key), bad);
});

test('share management invalidates old actions across permission changes and account resets', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const library = sharedLibrary(view);
  library.collectCode('alerts|');
  library.paste('subhub-alert-fields.v1:period|');
  const before = [...storage.data];
  view.setAdmin(false);
  library.collect.dispatch('click');
  library.clear.dispatch('click');
  assert.equal(library.cancelForget.hidden, true);
  view.setAdmin(true);
  let selectCount = 0;
  library.output.select = () => { selectCount++; };
  library.copySaved.focus();
  await library.copySaved.events.click();
  assert.equal(selectCount, 1);
  assert.equal(library.output.value, 'subhub-alert-fields.v1:alerts|');
  view.context.authEpoch++;
  library.collect.dispatch('click');
  library.forget.dispatch('click');
  assert.equal(library.cancelForget.hidden, true);
  view.SubHubSettingsBrowser.clear();
  assert.equal(library.saved.children.length, 0);
  assert.equal(library.collect.disabled, true);
  assert.equal(library.output.value, '');
  assert.deepEqual([...storage.data], before);
});

test('preset replacement and deletion require confirmation and reject stale fields, invalid names and empty selections', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const controls = alertPresets(view);
  const key = 'subhub.settings-alert-presets.v1.admin%20one';
  for (const value of ['', 'bad\u200dname', 'bad\u2028name', 'bad\ud800name', 'a'.repeat(25)]) controls.add(value);
  assert.equal(storage.getItem(key), null);
  controls.setFields([], []);
  controls.add('跟踪');
  assert.equal(storage.getItem(key), null);
  assert.match(controls.box.textContent, /周期字段至少/);
  controls.setFields(['records'], []);
  controls.add('跟踪');
  controls.setFields(['period'], []);
  controls.add('跟踪');
  assert.match(controls.store.textContent, /确认覆盖/);
  controls.setFields(['alerts'], []);
  controls.store.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(key))[0].fields, ['records']);
  controls.store.dispatch('click');
  assert.deepEqual(JSON.parse(storage.getItem(key))[0].fields, ['alerts']);
  controls.remove.dispatch('click');
  controls.box.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { this.cancelBubble = true; } });
  assert.equal(view.document.activeElement, controls.remove);
  assert.equal(controls.cancel.hidden, true);
  controls.remove.dispatch('click');
  assert.notEqual(storage.getItem(key), null);
  controls.remove.dispatch('click');
  assert.equal(storage.getItem(key), null);
  assert.equal(view.document.activeElement, controls.name);
  assert.equal(controls.fields.find(input => input.value === 'alerts').checked, true);
});

test('field presets enforce limits, synchronize tabs, guard permission changes and leave malformed storage intact', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const controls = alertPresets(view);
  const key = 'subhub.settings-alert-presets.v1.admin%20one';
  for (let index = 0; index < 9; index++) controls.add('组合' + index);
  assert.equal(controls.select.children.length, 8);
  assert.match(controls.box.textContent, /预设已满/);
  controls.remove.dispatch('click');
  const competing = JSON.stringify([{ name: '另一页', fields: ['alerts'], delta: [] }]);
  storage.setItem(key, competing);
  controls.remove.dispatch('click');
  assert.equal(storage.getItem(key), competing);
  assert.equal(controls.select.value, '另一页');
  assert.match(controls.box.textContent, /已变化/);
  view.setAdmin(false);
  controls.apply.dispatch('click');
  controls.add('越权写入');
  view.setAdmin(true);
  assert.equal(controls.fields.filter(input => input.checked).length, 7);
  assert.equal(storage.getItem(key), competing);
  const corrupted = JSON.stringify([{ name: 'PRIVATE', fields: ['period', 'period'], delta: [] }]);
  storage.setItem(key, corrupted);
  view.windowEvents.get('storage')({ key });
  assert.equal(controls.store.disabled, true);
  assert.doesNotMatch(controls.box.textContent, /PRIVATE/);
  assert.equal(controls.select.children.length, 0);
  assert.match(controls.box.textContent, /无法读取/);
  controls.add('覆盖');
  assert.equal(storage.getItem(key), corrupted);
  storage.removeItem(key);
  view.windowEvents.get('storage')({ key });
  assert.equal(controls.store.disabled, false);
  storage.setItem = () => { throw Error('PRIVATE'); };
  controls.add('失败');
  assert.match(controls.box.textContent, /无法写入/);
  assert.doesNotMatch(controls.box.textContent, /PRIVATE/);
  assert.equal(controls.select.children.length, 0);
  assert.equal(storage.getItem(key), null);
});

test('custom alert templates preview draft fields, persist per account, and export only chosen columns', async () => {
  const storage = auditStorage();
  const key = 'subhub.settings-alert-export-template.v1.admin%20one';
  const view = auditFixture({ storage });
  view.save({ check_interval_min: 12 });
  const controls = customAlertControls(view);
  assert.equal(controls.picker.children.length, 4);
  assert.equal(controls.editor.hidden, true);
  controls.picker.value = 'custom';
  controls.picker.dispatch('change');
  assert.equal(controls.editor.hidden, false);
  assert.equal(controls.editor.getAttribute('aria-describedby'), 'settingsAlertCustomHelp settingsAlertCustomStatus');
  for (const field of controls.fields) field.checked = ['period', 'alerts'].includes(field.value);
  for (const field of controls.delta) field.checked = false;
  controls.fields[0].dispatch('change');
  assert.equal(storage.getItem(key), null);
  assert.equal(controls.graph.comparison.querySelector('code').textContent, 'field, category, unit, window_size, period, alerts');
  controls.exports[0].dispatch('click');
  const draft = JSON.parse(await view.downloads[0].blob.text());
  assert.deepEqual(draft.periods[0], { period: '本期', alerts: 0 });
  assert.equal(draft.delta, null);
  controls.save.dispatch('click');
  assert.equal(view.document.activeElement, controls.save);
  assert.match(controls.notice.textContent, /已按账号保存在本机/);
  assert.deepEqual(JSON.parse(storage.getItem(key)), {
    schema: 'subhub.settings-alert-export-template.v1', version: 1, fields: ['period', 'alerts'], delta: [],
  });
  controls.exports[0].dispatch('click');
  controls.exports[1].dispatch('click');
  const report = JSON.parse(await view.downloads[1].blob.text());
  assert.equal(report.schema, 'subhub.settings-alert-comparison-custom.v1');
  assert.deepEqual(report.periods, [{ period: '本期', alerts: 0 }, { period: '上期', alerts: null }]);
  assert.match(await view.downloads[2].blob.text(), /^field,category,unit,window_size,period,alerts\r\n/);
  assert.doesNotMatch(JSON.stringify(report), /admin|secret|records|covered_units|check_interval_min|before|after/);
  const reload = auditFixture({ storage });
  reload.save({ auto_sync_min: 15 });
  assert.deepEqual(customAlertControls(reload).fields.filter(input => input.checked).map(input => input.value), ['period', 'alerts']);
  const other = auditFixture({ storage, user: 'other' });
  other.save({ auto_sync_min: 15 });
  assert.equal(customAlertControls(other).fields.filter(input => input.checked).length, 7);
  controls.reset.dispatch('click');
  assert.equal(storage.getItem(key), null);
  assert.equal(controls.fields.filter(input => input.checked).length, 7);
  assert.equal(controls.delta.filter(input => input.checked).length, 2);
  assert.match(controls.notice.textContent, /恢复完整字段/);
  assert.deepEqual(view.calls, []);
});

test('custom templates block empty fields and stale writes, synchronize tabs and reject old account controls', async () => {
  const storage = auditStorage();
  const key = 'subhub.settings-alert-export-template.v1.admin%20one';
  const view = auditFixture({ storage });
  view.save({ auto_sync_min: 10 });
  const controls = customAlertControls(view);
  controls.picker.value = 'custom';
  controls.picker.dispatch('change');
  for (const field of controls.fields) field.checked = false;
  controls.fields[0].dispatch('change');
  assert.equal(controls.exports.every(button => button.disabled), true);
  controls.exports[0].dispatch('click');
  controls.save.dispatch('click');
  assert.equal(view.downloads.length, 0);
  assert.equal(view.document.activeElement, controls.fields[0]);
  assert.match(controls.notice.textContent, /至少需要一个周期字段/);
  assert.equal(storage.getItem(key), null);
  controls.fields[0].checked = true;
  controls.fields[0].dispatch('change');
  const competing = JSON.stringify({ schema: 'subhub.settings-alert-export-template.v1', version: 1, fields: ['records'], delta: ['alerts'] });
  storage.setItem(key, competing);
  controls.save.dispatch('click');
  assert.equal(storage.getItem(key), competing);
  assert.match(controls.notice.textContent, /其他标签页已更改/);
  view.windowEvents.get('storage')({ key });
  assert.deepEqual(controls.fields.filter(field => field.checked).map(field => field.value), ['records']);
  assert.deepEqual(controls.delta.filter(field => field.checked).map(field => field.value), ['alerts']);
  assert.match(controls.notice.textContent, /已同步/);
  assert.equal(controls.exports.every(button => !button.disabled), true);
  assert.equal(controls.graph.comparison.querySelector('code').textContent, 'field, category, unit, window_size, records, delta_alerts');
  view.state.me.id = 'other';
  controls.reset.dispatch('click');
  controls.save.dispatch('click');
  controls.exports[0].dispatch('click');
  assert.equal(storage.getItem(key), competing);
  assert.equal(view.downloads.length, 0);
  assert.equal(storage.getItem('subhub.settings-alert-export-template.v1.other'), null);
  view.SubHubSettingsBrowser.clear();
  controls.reset.dispatch('click');
  assert.equal(storage.getItem(key), competing);
});

test('invalid or unavailable template storage keeps builtin exports usable and does not claim saved preferences', () => {
  for (const saved of ['{', JSON.stringify({ schema: 'subhub.settings-alert-export-template.v1', version: 1, fields: [], delta: [] })]) {
    const storage = auditStorage();
    const key = 'subhub.settings-alert-export-template.v1.admin%20one';
    storage.setItem(key, saved);
    const view = auditFixture({ storage });
    view.save({ auto_backup: false });
    const controls = customAlertControls(view);
    assert.match(controls.notice.textContent, /无法读取自定义导出模板/);
    assert.equal(controls.fields.filter(input => input.checked).length, 7);
    assert.equal(controls.exports.every(button => !button.disabled), true);
    storage.setItem = () => { throw Error('PRIVATE'); };
    controls.fields[0].checked = false;
    controls.fields[0].dispatch('change');
    controls.save.dispatch('click');
    assert.equal(storage.getItem(key), saved);
    assert.match(controls.notice.textContent, /无法保存自定义模板.*仅在当前页面生效/);
    assert.doesNotMatch(controls.notice.textContent, /PRIVATE/);
    assert.deepEqual(view.calls, []);
  }
});

test('manual audit cleanup can be undone even after removing every entry, with no new setting writes or persistence', async () => {
  for (const days of [0, 7]) {
    const view = await trimmedAudit({ days });
    assert.equal(view.document.activeElement, view.undo);
    assert.equal(view.audit.hidden, true);
    assert.equal(view.timers.size, 1);
    assert.match(view.box.textContent, /恢复 1 条记录及其告警/);
    assert.doesNotMatch(view.box.textContent, /PRIVATE|Clash|检查间隔/);
    assert.deepEqual(view.storage.read(), { version: 1, days: 1, entries: [] });
    const reload = auditFixture({ storage: view.storage, now: view.Date.now() });
    assert.equal(reload.policy.querySelector('.settings-audit-recovery'), null);
    view.advance(59999);
    view.undo.dispatch('click');
    assert.equal(view.days.value, String(days));
    assert.equal(view.audit.hidden, false);
    assert.equal(view.policy.querySelector('.settings-audit-recovery'), null);
    assert.equal(view.document.activeElement, view.days);
    assert.equal(view.timers.size, days ? 1 : 0);
    assert.match(view.notice.textContent, /恢复 1 条记录/);
    assert.match(view.audit.querySelector('.settings-alert-overview').textContent, /敏感项变更 · 1 条/);
    assert.match(view.list.textContent, /检查间隔：5 → 12/);
    assert.doesNotMatch(view.audit.textContent, /PRIVATE/);
    assert.deepEqual(view.calls, []);
    assert.deepEqual(view.storage.read(), view.previous);
    view.undo.dispatch('click');
    assert.equal(view.list.children.length, 1);
  }
});

test('audit cleanup recovery expires on schedule and never overwrites later changes, even while timers are suspended', async () => {
  for (const action of ['timeout', 'suspended', 'discard', 'tab', 'record', 'policy', 'session', 'account', 'role']) {
    const view = await trimmedAudit();
    if (action === 'timeout' || action === 'suspended') view.advance(60000, action === 'timeout');
    if (action === 'discard') view.box.querySelectorAll('button')[1].dispatch('click');
    if (action === 'tab') view.storage.removeItem('subhub.settings-audit.v1.admin%20one');
    if (action === 'record') view.save({ auto_sync_min: 15 });
    if (action === 'policy') { view.chooseDays(30); view.applyPolicy.dispatch('click'); }
    if (action === 'session') { view.context.authEpoch++; view.SubHubSettingsBrowser.clear(); }
    if (action === 'account') view.state.me.id = 'other';
    if (action === 'role') view.setAdmin(false);
    const current = view.storage.read();
    view.undo.dispatch('click');
    if (action === 'tab') assert.match(view.notice.textContent, /未覆盖/);
    else assert.equal(view.policy.querySelector('.settings-audit-recovery'), null);
    if (action === 'timeout' || action === 'discard') {
      assert.equal(view.timers.size, 0);
      assert.equal(view.document.activeElement, view.days);
    }
    assert.deepEqual(view.storage.read(), current);
    assert.doesNotMatch(view.list.textContent, /检查间隔|PRIVATE/);
    assert.deepEqual(view.calls, []);
  }
});

test('audit recovery preserves newer rows on quota errors and applies the earlier expiration date on retry', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  view.chooseDays(7);
  view.applyPolicy.dispatch('click');
  view.save({ clash_secret_set: true });
  view.advance(7 * 86400000 - 5000);
  view.save({ auto_sync_min: 30 });
  view.chooseDays(1);
  await view.applyPolicy.events.click();
  const undo = view.policy.querySelector('.settings-audit-recovery').querySelector('button');
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  undo.dispatch('click');
  assert.match(view.notice.textContent, /无法更新/);
  assert.equal(view.days.value, '1');
  assert.deepEqual(storage.read().entries.map(row => row.id), [2]);
  view.advance(5000);
  storage.setItem = write;
  undo.dispatch('click');
  assert.equal(view.days.value, '7');
  assert.deepEqual(storage.read().entries.map(row => row.id), [2]);
  assert.doesNotMatch(view.list.textContent, /密钥/);
  assert.match(view.notice.textContent, /恢复 0 条记录/);
});

test('a changed deletion set, different account, or competing tab blocks a stale audit cleanup confirmation', async () => {
  for (const change of ['time', 'account', 'tab']) {
    const storage = auditStorage();
    const view = auditFixture({ storage });
    view.chooseDays(7);
    view.applyPolicy.dispatch('click');
    view.save({ auto_sync_min: 10 });
    view.advance(2000);
    view.save({ auto_sync_min: 15 });
    view.advance(86400000 - 2000);
    const previous = storage.read();
    view.chooseDays(1);
    view.options.confirm = async () => {
      if (change === 'time') view.advance(2000, false);
      if (change === 'account') {
        view.context.authEpoch++;
        view.SubHubSettingsBrowser.clear();
      }
      if (change === 'tab') storage.removeItem('subhub.settings-audit.v1.admin%20one');
      return true;
    };
    await view.applyPolicy.events.click();
    assert.deepEqual(storage.read(), change === 'tab' ? null : previous);
    if (change === 'time') assert.match(view.notice.textContent, /重新核对清单/);
    if (change === 'account') assert.equal(view.policy.querySelector('.settings-audit-cleanup').textContent, '');
    if (change === 'tab') assert.match(view.notice.textContent, /未覆盖/);
    assert.deepEqual(view.calls, []);
  }
});

test('audit retention is opt-in, account scoped and reloads only masked, restorable fields', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  assert.equal(view.policy.hidden, false);
  assert.equal(view.days.value, '0');
  assert.match(view.capacity.textContent, /仅本页 · 0\/20/);
  view.save({ check_interval_min: 12, clash_api_url: 'PRIVATE_URL', clash_api_secret: 'PRIVATE_KEY', clash_secret_set: true });
  assert.equal(storage.data.size, 0);
  view.chooseDays(30);
  assert.match(view.preview.textContent, /本机保留 1 条/);
  assert.equal(storage.data.size, 0);
  view.applyPolicy.dispatch('click');
  assert.equal(view.document.activeElement, view.days);
  assert.equal(storage.read().days, 30);
  assert.doesNotMatch(JSON.stringify(storage.read()), /PRIVATE|clash_api_secret|admin one|authEpoch|owner/);
  assert.deepEqual(storage.read().entries[0].changes.clash_api_url, { before: false, after: true });
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.policy.hidden, true);
  assert.equal(view.timers.size, 0);
  assert.equal(view.capacity.textContent, '');
  assert.equal(view.notice.textContent, '');
  const other = auditFixture({ storage, user: 'different' });
  assert.equal(other.days.value, '0');
  assert.equal(other.list.textContent, '');
  const fresh = auditFixture({ storage });
  assert.equal(fresh.days.value, '30');
  assert.match(fresh.list.textContent, /检查间隔：5 → 12/);
  fresh.state.settings.check_interval_min = 12;
  await fresh.restore();
  assert.deepEqual(fresh.calls[1].patch, { check_interval_min: 5 });
  assert.deepEqual(storage.read().entries.map(entry => entry.id), [1, 2]);
  fresh.chooseDays(0);
  assert.match(fresh.preview.textContent, /删除本机/);
  await fresh.applyPolicy.events.click();
  assert.equal(storage.data.size, 0);
  assert.equal(fresh.list.children.length, 2);
  assert.equal(fresh.timers.size, 0);
  assert.equal(auditFixture({ storage }).audit.hidden, true);
});

test('audit policy previews global expiry and prunes on the deadline or next mount even with an empty filter', async () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const day = 86400000;
  view.chooseDays(90);
  view.applyPolicy.dispatch('click');
  view.save({ auto_backup: false });
  assert.equal(view.timers.size, 1);
  view.advance(2 * day);
  view.save({ auto_sync_min: 30 });
  view.chooseField('auto_backup');
  view.chooseDays(1);
  assert.match(view.preview.textContent, /立即清理 1 条/);
  assert.equal(storage.read().entries.length, 2);
  await view.applyPolicy.events.click();
  assert.match(view.count.textContent, /0\/1 条记录/);
  assert.equal(storage.read().entries[0].id, 2);
  view.advance(day - 1);
  assert.equal(view.timers.size, 1);
  view.advance(1);
  assert.equal(view.timers.size, 0);
  assert.equal(view.audit.hidden, true);
  assert.deepEqual(storage.read().entries, []);
  assert.match(view.notice.textContent, /自动清除 1 条/);
  view.save({ auto_backup: true });
  const reloaded = auditFixture({ storage, now: view.Date.now() + day });
  assert.equal(reloaded.audit.hidden, true);
  assert.equal(reloaded.days.value, '1');
  assert.deepEqual(storage.read().entries, []);
});

test('expired audit entries cannot be exported or restored while timers are suspended', async () => {
  for (const step of ['download', 'confirm', 'api']) {
    const view = auditFixture({ storage: auditStorage() });
    view.chooseDays(7);
    view.applyPolicy.dispatch('click');
    view.save({ auto_backup: false });
    const expire = () => view.advance(7 * 86400000, false);
    if (step === 'download') {
      expire();
      view.download.dispatch('click');
      assert.equal(view.downloads.length, 0);
    } else {
      view.options[step] = async () => {
        expire();
        return step === 'confirm' ? true : { settings: { ...view.state.settings } };
      };
      await view.restore();
    }
    assert.deepEqual(view.calls, []);
    assert.equal(view.list.children.length, 0);
    assert.equal(view.download.disabled, true);
  }
});

test('retention enforces capacity, rejects tampered values and leaves newer or unwritable storage untouched', () => {
  const storage = auditStorage();
  const view = auditFixture({ storage });
  const concurrent = auditFixture({ storage });
  view.chooseDays(30);
  view.applyPolicy.dispatch('click');
  for (let number = 1; number <= 21; number++) view.save({ auto_sync_min: number });
  assert.match(view.capacity.textContent, /20\/20 条 · 已满/);
  assert.equal(storage.read().entries[0].id, 2);
  assert.equal(storage.read().entries.length, 20);
  concurrent.chooseDays(1);
  concurrent.applyPolicy.dispatch('click');
  assert.match(concurrent.notice.textContent, /未覆盖/);
  assert.equal(storage.read().days, 30);
  const raw = storage.read();
  raw.entries[0].changes.clash_api_url = { before: false, after: 'PRIVATE_URL' };
  storage.setItem([...storage.data.keys()][0], JSON.stringify(raw));
  const corrupt = auditFixture({ storage });
  assert.equal(corrupt.audit.hidden, true);
  assert.match(corrupt.notice.textContent, /无法读取/);
  assert.doesNotMatch(corrupt.list.textContent, /PRIVATE/);
  const quota = auditFixture({ storage: { ...auditStorage(), setItem() { throw Error('quota'); } } });
  quota.save({ auto_backup: false });
  quota.chooseDays(7);
  quota.applyPolicy.dispatch('click');
  assert.match(quota.notice.textContent, /无法更新/);
  assert.match(quota.capacity.textContent, /仅本页 · 1\/20/);
  assert.equal(quota.list.children.length, 1);
});

test('settings audit restores only changed safe values after confirmation and records the actual result', async () => {
  const view = auditFixture();
  assert.equal(view.audit.hidden, true);
  view.save({ check_interval_min: 30, auto_backup: false, last_backup_date: '2026-12-15',
    clash_api_url: 'https://private.invalid', clash_api_secret: 'PRIVATE_KEY', clash_secret_set: true });
  assert.equal(view.audit.hidden, false);
  assert.match(view.list.textContent, /检查间隔：5 → 30/);
  assert.match(view.list.textContent, /2026-12-15（上海时间）/);
  assert.match(view.list.textContent, /已设置（已遮罩）/);
  assert.doesNotMatch(view.list.textContent, /private|PRIVATE_KEY|clash_api_secret/);
  const target = view.list.querySelector('button');
  target.focus();
  await view.restore();
  assert.equal(view.messages.length, 1);
  assert.match(view.messages[0].description, /检查间隔：30 → 5/);
  assert.doesNotMatch(view.messages[0].description, /private|PRIVATE_KEY/);
  assert.deepEqual(view.calls.slice(0, 2), [{ path: '/api/settings' },
    { path: '/api/settings', patch: { check_interval_min: 5, auto_backup: true } }]);
  assert.equal(view.calls[2].refresh.check_interval_min, 5);
  assert.equal(view.calls[2].refresh.clash_secret_set, true);
  assert.equal(view.list.children.length, 2);
  assert.match(view.list.children[0].textContent, /恢复历史设置.*检查间隔：30 → 5/);
  assert.match(view.status.textContent, /已恢复/);
  assert.equal(view.document.activeElement, view.list.children[1].querySelector('button'));
});

test('sensitive and malformed fields are never restorable and the history list is bounded', () => {
  const view = auditFixture();
  view.save({ clash_api_url: 'PRIVATE_URL', clash_secret_set: true, auto_backup: 'PRIVATE_VALUE', check_interval_min: 9999 });
  assert.doesNotMatch(view.list.textContent, /PRIVATE|9999/);
  assert.equal(view.list.querySelector('button'), null);
  for (let value = 1; value <= 21; value++) view.save({ auto_sync_min: value });
  assert.equal(view.list.children.length, 20);
  assert.match(view.list.children[0].textContent, /20 → 21/);
  assert.doesNotMatch(view.list.textContent, /遮罩/);
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.audit.hidden, true);
  assert.equal(view.list.textContent, '');
});

test('drafts, outstanding saves, paused remote policy, cancellation and drift block audit writes', async () => {
  const view = auditFixture();
  view.save({ auto_sync_min: 60 });
  view.setScheduleDirty(true);
  await view.restore();
  assert.match(view.status.textContent, /待保存/);
  view.setScheduleDirty(false);
  view.options.pending = () => true;
  await view.restore();
  assert.match(view.status.textContent, /待保存/);
  view.options.pending = () => false;
  view.options.remote = () => false;
  await view.restore();
  assert.match(view.status.textContent, /已暂停/);
  assert.equal(view.messages.length, 0);
  view.options.remote = () => true;
  view.options.confirm = async () => false;
  await view.restore();
  assert.deepEqual(view.calls, []);
  view.options.confirm = async () => true;
  view.options.api = async () => ({ settings: { auto_sync_min: 120 } });
  await view.restore();
  assert.match(view.status.textContent, /服务器设置已变化/);
  assert.equal(view.calls.length, 0);
  assert.equal(view.state.settings.auto_sync_min, 60);
});

test('failed writes and unexpected responses never claim a successful audit restore', async () => {
  const view = auditFixture();
  view.save({ check_interval_min: 30 });
  view.options.post = async () => { throw Error('PRIVATE_RESPONSE'); };
  await view.restore();
  assert.match(view.status.textContent, /恢复失败/);
  assert.doesNotMatch(view.status.textContent, /PRIVATE_RESPONSE/);
  assert.equal(view.SubHubSettingsBrowser.restoring(), false);
  assert.equal(view.list.children.length, 1);
  assert.equal(view.state.settings.check_interval_min, 30);
  view.options.post = async () => ({ settings: { check_interval_min: 15 } });
  await view.restore();
  assert.match(view.status.textContent, /与目标值不同/);
  assert.match(view.list.children[0].textContent, /恢复结果与目标不同.*30 → 15/);
  assert.equal(view.state.settings.check_interval_min, 15);
});

test('account changes invalidate pending confirmation, verification and save callbacks', async () => {
  for (const step of ['confirm', 'api', 'post']) {
    const view = auditFixture();
    view.save({ auto_backup: false });
    view.options[step] = async () => {
      view.context.authEpoch++;
      view.SubHubSettingsBrowser.clear();
      view.state.settings = { check_interval_min: 10 };
      return step === 'confirm' ? true : { settings: { auto_backup: step === 'post' } };
    };
    await view.restore();
    assert.deepEqual(view.state.settings, { check_interval_min: 10 });
    assert.equal(view.calls.length, step === 'post' ? 1 : 0);
    assert.equal(view.audit.hidden, true);
    assert.equal(view.list.textContent, '');
    assert.equal(view.status.textContent, '');
    assert.equal(view.SubHubSettingsBrowser.restoring(), false);
  }
});

test('audit export and restoration share the selected field even for multi-setting saves', async () => {
  const view = auditFixture();
  view.save({ check_interval_min: 30, auto_backup: false, last_backup_date: '2026-12-15', clash_secret_set: true });
  view.save({ auto_sync_min: 45 });
  view.chooseField('check_interval_min');
  assert.equal(view.count.textContent, '1/2 条记录');
  assert.match(view.list.textContent, /检查间隔：5 → 30/);
  assert.doesNotMatch(view.list.textContent, /备份|密钥|同步/);
  assert.equal(view.list.querySelector('button').getAttribute('aria-label'), '恢复变更前的值 · 检查间隔');
  view.download.dispatch('click');
  assert.equal(view.downloads.length, 1);
  assert.equal(view.blobs.size, 0);
  assert.match(view.downloads[0].name, /^subhub-settings-audit-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(view.downloads[0].blob.type, 'application/json');
  const payload = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(payload.version, 1);
  assert.equal(payload.filter, 'check_interval_min');
  assert.equal(new Date(payload.exportedAt).toISOString(), payload.exportedAt);
  assert.equal(payload.entries.length, 1);
  assert.deepEqual(payload.entries[0].changes, { check_interval_min: { before: 5, after: 30 } });
  assert.equal('backupDay' in payload.entries[0], false);
  assert.match(view.status.textContent, /导出 1 条/);
  await view.restore();
  assert.deepEqual(view.calls[1].patch, { check_interval_min: 5 });
  assert.equal(view.state.settings.auto_backup, false);
  assert.equal(view.count.textContent, '2/3 条记录');
  view.chooseField('check_timeout_s');
  assert.equal(view.list.children.length, 0);
  assert.match(view.count.textContent, /当前筛选无结果/);
  assert.equal(view.download.disabled, true);
  view.download.dispatch('click');
  assert.equal(view.downloads.length, 1);
});

test('audit downloads include only safe values and presence flags, newest first, with no account data', async () => {
  const view = auditFixture();
  view.save({ check_interval_min: 10, auto_backup: false, last_backup_date: '2026-12-15',
    clash_api_url: 'https://private.invalid', clash_api_secret: 'PRIVATE_KEY', clash_secret_set: true });
  view.save({ auto_sync_min: 15 });
  view.download.dispatch('click');
  const json = await view.downloads[0].blob.text();
  assert.doesNotMatch(json, /private|PRIVATE_KEY|clash_api_secret|owner|authEpoch/);
  const { entries } = JSON.parse(json);
  assert.deepEqual(entries.map(entry => entry.id), [2, 1]);
  assert.equal(entries[1].backupDay, '2026-12-15');
  assert.deepEqual(entries[1].changes.clash_api_url, { before: false, after: true });
  assert.deepEqual(entries[1].changes.clash_secret_set, { before: false, after: true });
  view.chooseField('clash_secret_set');
  assert.equal(view.list.querySelector('button'), null);
  view.download.dispatch('click');
  const filtered = JSON.parse(await view.downloads[1].blob.text());
  assert.deepEqual(filtered.entries[0].changes, { clash_secret_set: { before: false, after: true } });
  view.SubHubSettingsBrowser.clear();
  assert.equal(view.auditSelect.value, 'all');
  assert.equal(view.count.textContent, '');
  assert.equal(view.download.disabled, true);
});

test('audit export rejects stale or unauthorized actions and releases temporary URLs on download failure', () => {
  const view = auditFixture();
  view.save({ check_interval_min: 10 });
  const create = view.document.createElement;
  view.document.createElement = tag => {
    const element = create(tag);
    if (tag === 'a') element.click = () => { throw Error('PRIVATE_ERROR'); };
    return element;
  };
  view.download.dispatch('click');
  assert.equal(view.blobs.size, 0);
  assert.match(view.status.textContent, /无法下载/);
  assert.doesNotMatch(view.status.textContent, /PRIVATE_ERROR/);
  view.document.createElement = create;
  view.setAdmin(false);
  view.download.dispatch('click');
  view.setAdmin(true);
  view.context.authEpoch++;
  view.download.dispatch('click');
  assert.deepEqual(view.downloads, []);
  assert.deepEqual(view.calls, []);
});

test('share trends distinguish unobserved, partial and complete UTC buckets in filters and exports', async () => {
  const { view, chart, copy } = chartSharing([], { now: Date.UTC(2026, 4, 1, 0, 30) });
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  const trend = chart.editor.querySelector('.settings-chart-share-trend');
  const axis = trend.querySelectorAll('select')[0];
  axis.value = 'days';
  axis.dispatch('change');
  const bars = trend.querySelector('.settings-chart-share-periods');
  assert.equal(bars.children.length, 7);
  assert.deepEqual(bars.children.map(row => row.dataset.coverage), [
    'unobserved', 'unobserved', 'unobserved', 'unobserved', 'unobserved', 'unobserved', 'partial',
  ]);
  assert.match(bars.children[0].textContent, /未观测；0 不代表确认零次/);
  assert.match(bars.children.at(-1).textContent, /部分观测 · 2 次/);
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /本页观测始于 2026-05-01T00:30:00\.000Z/);

  const coverage = trend.querySelector('[data-chart-share-filter="coverage"]');
  const [csv, json] = trend.querySelector('.settings-chart-share-exports').querySelectorAll('button');
  coverage.value = 'unobserved';
  coverage.dispatch('change');
  assert.equal(bars.children.length, 6);
  assert.equal(json.disabled, true);
  assert.ok(bars.children.every(row => row.textContent.includes('未观测；0 不代表确认零次')));
  assert.match(trend.querySelector('.settings-chart-share-summary').textContent, /筛选后 6\/7 个时段/);

  coverage.value = 'partial';
  coverage.dispatch('change');
  assert.equal(bars.children.length, 1);
  assert.equal(json.disabled, false);
  json.dispatch('click');
  const report = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.chart-share-trend.v2');
  assert.equal(report.version, 2);
  assert.equal(report.observed_from_utc, '2026-05-01T00:30:00.000Z');
  assert.equal(report.coverage_model, 'session-start-bucket-v1');
  assert.deepEqual(report.filters, { start_date_utc: null, end_date_utc: null, minimum_count: 0,
    hide_empty: false, coverage: 'partial' });
  assert.deepEqual(report.buckets.map(row => [row.start_utc, row.count, row.coverage]), [
    ['2026-05-01T00:00:00.000Z', 2, 'partial'],
  ]);

  csv.dispatch('click');
  const csvText = await view.downloads.at(-1).blob.text();
  assert.match(csvText, /^range,metric,metric_label,timezone,start_utc,count,coverage,observed_from_utc,filter_start_date_utc,filter_end_date_utc,filter_minimum_count,filter_hide_empty,filter_source,filter_coverage\r\n/);
  assert.match(csvText, /2026-05-01T00:00:00\.000Z,2,partial,2026-05-01T00:30:00\.000Z,,,0,false,全部来源,partial\r\n/);
});

test('share activity cross-tabulation follows current filters and exports aggregates only', async () => {
  const { view, chart, copy, paste, apply } = chartSharing();
  view.context.navigator = { clipboard: { writeText: async () => {} } };
  await copy.events.click();
  paste('subhub-reminder-chart.v1:percent|green|001');
  apply.dispatch('click');

  const activity = chart.editor.querySelector('.settings-chart-share-activity');
  const source = activity.querySelector('[data-chart-share-activity="source"]');
  const rows = activity.querySelector('[data-chart-share-breakdown="rows"]');
  const status = activity.querySelector('[data-chart-share-breakdown="status"]');
  const json = activity.querySelector('[data-chart-share-breakdown="json"]');
  const csv = activity.querySelector('[data-chart-share-breakdown="csv"]');
  assert.equal(rows.querySelectorAll('dt').length, 9);

  source.value = 'incoming';
  source.dispatch('change');
  assert.equal(json.disabled, false);
  assert.match(status.textContent, /当前筛选 2\/4 条/);
  const appliedRow = [...rows.querySelectorAll('dt')].find(term => term.textContent === '成功套用 · 收到的分享码');
  assert.equal(rows.children[rows.children.indexOf(appliedRow) + 1].textContent, '1 次 · 50%');

  json.dispatch('click');
  const report = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(report.schema, 'subhub.chart-share-activity-breakdown.v1');
  assert.deepEqual(report.filters, { operation: 'all', source: 'incoming', start_date_utc: null, end_date_utc: null });
  assert.equal(report.filtered_events, 2);
  assert.equal(report.rows.find(row => row.field === 'comparedShared').count, 1);
  assert.equal(report.rows.find(row => row.field === 'appliedShared').share_percent, 50);
  assert.doesNotMatch(JSON.stringify(report), /subhub-reminder-chart|admin one|private/);

  csv.dispatch('click');
  const csvText = (await view.downloads.at(-1).blob.text()).replace(/^\ufeff/, '');
  assert.match(csvText, /^schema,version,filter_operation,filter_source,filter_start_date_utc,filter_end_date_utc,retained_events,filtered_events,generated_at_utc,field,operation,operation_label,source,source_label,count,share_percent\r\n/);
  assert.match(csvText, /comparedShared,compared,成功对照,incoming,收到的分享码,1,50/);
  assert.doesNotMatch(csvText, /subhub-reminder-chart|admin one|private/);
});
