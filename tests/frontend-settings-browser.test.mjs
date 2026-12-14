import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/settings-browser.js', import.meta.url), 'utf8');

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

  focus(options) { this.ownerDocument.activeElement = this; this.focusOptions = options; }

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

function fixture() {
  const windowEvents = new Map();
  const document = {
    activeElement: null,
    createElement(tag) { return new Element(tag, document); },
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
  let admin = true;
  let scheduleDirty = false;
  const context = {
    document,
    window: {
      addEventListener(name, callback) { windowEvents.set(name, callback); },
      removeEventListener(name) { windowEvents.delete(name); },
    },
    isAdmin: () => admin,
    authEpoch: 1,
    scheduleBaseline: { epoch: 1, settings: { check_interval_min: 5 } },
    scheduleDraft: null,
    scheduleChanges: () => scheduleDirty ? { check_interval_min: 10 } : {},
    state: { settings: { clash_api_url: '', clash_sync_min: 0 } },
    scheduleFields: {},
    setSettingsCategory(category) { context.SubHubSettingsBrowser.filter(category, true); },
    SubHubKeyboardShortcuts: { hasDraft: () => false },
  };
  runInNewContext(source, context);
  context.SubHubSettingsBrowser.mount();
  return {
    ...context, page, search, filter, pending, pendingText, windowEvents, elements,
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
