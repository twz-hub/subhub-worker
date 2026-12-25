import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/command-palette.js', import.meta.url), 'utf8');
function fixture(useFocusHelpers = false, storedRecent = null, clock = null) {
  let authorized = true, epoch = 1, modal = false, lang = 'zh-CN';
  let nodes = [];
  const calls = [], listeners = new Map();
  const storage = new Map();
  if (storedRecent) storage.set('subhub_command_recent_v2', JSON.stringify(storedRecent));
  const localStorage = {
    getItem(key) { return storage.get(key) ?? null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };
  const document = { activeElement: null };
  class Element {
    constructor(tagName = 'div') { this.tagName = tagName; }
    children = []; events = {}; attributes = {}; hidden = false; value = ''; _text = ''; isConnected = true;
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(node => node.textContent).join(' '); }
    append(...nodes) { this.children.push(...nodes); for (const node of nodes) node.parent = this; }
    appendChild(node) { this.append(node); }
    replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(name, callback) { this.events[name] = callback; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    closest() { let node = this; while (node) { if (node.hidden || node.inert) return node; node = node.parent; } return null; }
    getClientRects() { return this.closest() ? [] : [1]; }
    focus() { document.activeElement = this; }
    click() { return this.events.click?.({ target: this }); }
  }
  Object.assign(document, { body: new Element('body'), createElement: tag => new Element(tag),
    querySelectorAll: () => modal ? [new Element()] : [], addEventListener: (name, callback) => listeners.set(name, callback) });
  const context = { window: {}, document, localStorage, SubHubI18n: { getLang: () => lang }, fetch() { assert.fail('palette must not request'); } };
  if (clock !== null) context.Date = class extends Date { static now() { return clock; } };
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(script, context);
  const api = context.window.SubHubCommandPalette;
  const dependencies = { authorized: () => authorized, epoch: () => epoch, getNodes: () => nodes,
    goto: id => calls.push(['goto', id]), onNode: id => calls.push(['node', id]) };
  let closeTop;
  if (useFocusHelpers) {
    let focusOrigin;
    dependencies.openDialogFocus = (mask, input, origin, close) => { calls.push(['open']); focusOrigin = origin; closeTop = close; input.focus(); };
    dependencies.closeDialogFocus = () => { calls.push(['close']); closeTop = null; if (focusOrigin?.isConnected) focusOrigin.focus(); };
  }
  api.bind(dependencies);
  const parent = new Element(); api.mount(parent);
  const mask = document.body.children[0], dialog = mask.children[0];
  const [, input, results, status, close] = dialog.children;
  const key = (key, extra = {}) => {
    const event = { key, target: document.activeElement, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...extra };
    if (closeTop && key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeTop(); }
    listeners.get('keydown')(event); return event;
  };
  return { api, parent, mask, dialog, input, results, status, close, document, calls, key,
    storage,
    setNodes(value) { nodes = value; }, setSession(value, nextEpoch = epoch + 1) { authorized = value; epoch = nextEpoch; },
    setModal(value) { modal = value; }, setLang(value) { lang = value; },
    search(value) { input.value = value; input.events.input({ target: input }); } };
}

test('global Ctrl+K and Meta+K open local navigation and keyboard execution', () => {
  const view = fixture();
  view.parent.focus();
  assert.equal(view.key('k', { ctrlKey: true }).defaultPrevented, true);
  assert.equal(view.api.isOpen(), true); assert.equal(view.document.activeElement, view.input);
  view.search('settings'); assert.equal(view.results.children.length, 1);
  view.key('Enter'); assert.deepEqual(view.calls, [['goto', 'settings']]);
  assert.equal(view.api.isOpen(), false);
  assert.equal(view.document.activeElement, view.parent);
  view.key('K', { metaKey: true }); assert.equal(view.api.isOpen(), true);
  view.key('Tab'); assert.equal(view.document.activeElement, view.close);
  view.key('Tab', { shiftKey: true }); assert.equal(view.document.activeElement, view.input);
  view.key('Escape'); assert.equal(view.mask.hidden, true);
});

test('advanced local filters parse latency ranges and freshness without network access', () => {
  const view = fixture();
  const parsed = view.api.parseQuery('type:ss region:us score:good latency:100-500 fresh:recent');
  assert.equal(parsed.terms.length, 0);
  assert.equal(parsed.filters.type, 'ss');
  assert.equal(parsed.filters.score, 'good');
  assert.equal(parsed.filters.latency.operator, 'range');
  assert.equal(parsed.filters.latency.min, 100);
  assert.equal(parsed.filters.latency.max, 500);
  assert.equal(parsed.filters.fresh, 'recent');
  assert.match(view.api.parseQuery('latency:500-100').error, /范围|range/);
  assert.match(view.api.parseQuery('score:gold').error, /无效|Invalid/);
  assert.match(view.api.parseQuery('unknown:value').error, /支持|Use/);
});

test('advanced node filters enforce latency and freshness boundaries', () => {
  const view = fixture();
  const query = view.api.parseQuery('latency:100-500 fresh:recent');
  const current = new Date().toISOString();
  assert.equal(view.api.nodeMatchScore({ id: 'a', name: 'A', latency_ms: 100, last_check: current }, query), 0);
  assert.equal(view.api.nodeMatchScore({ id: 'b', name: 'B', latency_ms: 501, last_check: current }, query), -1);
  assert.equal(view.api.nodeMatchScore({ id: 'c', name: 'C', latency_ms: 200, last_check: '2020-01-01T00:00:00Z' }, query), -1);
  assert.equal(view.api.nodeMatchScore({ id: 'd', name: 'D', latency_ms: 200 }, view.api.parseQuery('fresh:missing')), 0);
});

test('freshness filters distinguish impossible dates from real recent checks', () => {
  const { api } = fixture(false, null, Date.parse('2026-03-02T13:00:00Z'));
  const match = (last_check, filter) => api.nodeMatchScore({ id: 'test-node', name: 'test', last_check }, api.parseQuery(filter));
  assert.equal(match('2026-03-02T12:00:00Z', 'fresh:recent'), 0);
  assert.equal(match('2026-02-30T12:00:00Z', 'fresh:recent'), -1);
  assert.equal(match('2026-02-30T12:00:00Z', 'fresh:missing'), 0);
});

test('freshness filters read zone-less checks in Shanghai time', () => {
  const { api } = fixture(false, null, Date.parse('2026-03-02T13:00:00Z'));
  const query = api.parseQuery('fresh:recent');
  const match = last_check => api.nodeMatchScore({ id: 'test-node', name: 'test', last_check }, query);
  assert.equal(match('2026-03-02 20:00:00'), 0);
  assert.equal(match('2026-03-02T20:00:00Z'), -1);
  assert.equal(match('2026-03-01 21:00:00'), 0);
  assert.equal(match('2026-03-01 20:59:59'), -1);
});

test('latency filters accept each comparison operator and reject malformed combinations', () => {
  const view = fixture();
  for (const [prefix, operator] of [['<', 'lt'], ['<=', 'lte'], ['>', 'gt'], ['>=', 'gte']]) {
    const parsed = view.api.parseQuery('latency:' + prefix + '300');
    assert.equal(parsed.error, undefined, prefix);
    assert.equal(parsed.filters.latency.operator, operator, prefix);
    assert.equal(parsed.filters.latency.value, 300, prefix);
  }
  for (const value of ['<', '<=', '>', '>=', '<100-300', '>=100-300', '=>300', '-1', 'Infinity']) {
    assert.match(view.api.parseQuery('latency:' + value).error, /无效|Invalid/, value);
  }
});

test('latency comparison filters keep their inclusive and exclusive boundaries in search results', () => {
  const view = fixture();
  view.setNodes([299, 300, 301].map(latency => ({ id: 'node-' + latency, name: 'Latency ' + latency, latency_ms: latency })));
  view.api.open();
  for (const [prefix, names] of [['<', ['Latency 299']], ['<=', ['Latency 299', 'Latency 300']], ['>', ['Latency 301']], ['>=', ['Latency 300', 'Latency 301']]]) {
    view.search('latency:' + prefix + '300');
    assert.deepEqual(view.results.children.map(row => row.children[0].textContent), names, prefix);
  }
});

test('latency filters exclude missing and invalid measurements without excluding a measured zero', () => {
  const view = fixture();
  for (const queryText of ['latency:300', 'latency:0-300', 'latency:<300', 'latency:<=300', 'latency:>0', 'latency:>=0']) {
    const query = view.api.parseQuery(queryText);
    for (const latency of [undefined, null, '', false, true, '10', -1, NaN, Infinity, {}]) {
      assert.equal(view.api.nodeMatchScore({ id: 'invalid', name: 'Invalid', latency_ms: latency }, query), -1, queryText + ': ' + String(latency));
    }
  }
  view.setNodes([{ id: 'missing', name: 'Missing', latency_ms: null }, { id: 'measured', name: 'Measured zero', latency_ms: 0 }]);
  view.api.open(); view.search('latency:300');
  assert.deepEqual(view.results.children.map(row => row.children[0].textContent), ['Measured zero']);
});

test('global search shortcut leaves editable controls and contenteditable regions alone', () => {
  const view = fixture();
  for (const tagName of ['input', 'textarea', 'select']) {
    const target = new (view.parent.constructor)(tagName);
    target.tagName = tagName.toUpperCase();
    view.document.activeElement = target;
    assert.equal(view.key('k', { ctrlKey: true }).defaultPrevented, undefined);
    assert.equal(view.api.isOpen(), false);
  }
  const editor = new (view.parent.constructor)(); editor.isContentEditable = true;
  view.document.activeElement = editor;
  assert.equal(view.key('k', { metaKey: true }).defaultPrevented, undefined);
  assert.equal(view.api.isOpen(), false);
  view.parent.focus();
  assert.equal(view.key('k', { ctrlKey: true }).defaultPrevented, true);
  assert.equal(view.api.isOpen(), true);
});

test('Escape clears an active search before closing the palette', () => {
  const view = fixture();
  view.setNodes([{ id: 'tokyo', name: 'Tokyo edge' }]);
  view.api.open(); view.search('Tokyo');
  assert.equal(view.results.children.length, 1);
  view.key('Escape');
  assert.equal(view.api.isOpen(), true);
  assert.equal(view.input.value, '');
  assert.ok(view.results.children.length > 0);
  assert.equal(view.document.activeElement, view.input);
  view.key('Escape');
  assert.equal(view.api.isOpen(), false);
});

test('the shared dialog Escape callback clears the query and focuses search before closing', () => {
  const view = fixture(true);
  view.parent.focus(); view.api.open(); view.search('settings'); view.close.focus();
  view.key('Escape');
  assert.equal(view.input.value, '');
  assert.equal(view.document.activeElement, view.input);
  assert.ok(view.results.children.length > 1);
  assert.equal(view.api.isOpen(), true);
  assert.deepEqual(view.calls, [['open']]);
  view.key('Escape');
  assert.equal(view.document.activeElement, view.parent);
  assert.equal(view.api.isOpen(), false);
  assert.deepEqual(view.calls, [['open'], ['close']]);
});

test('listbox options contain no nested interactive controls and remain pointer-selectable', () => {
  const view = fixture();
  view.setNodes([{ id: 'tokyo', name: 'Tokyo edge' }]);
  view.api.open(); view.search('Tokyo');
  const option = view.results.children[0];
  assert.equal(option.attributes.role, 'option');
  assert.equal(option.children.some(child => child.tagName === 'button' || child.attributes.role === 'button'), false);
  assert.equal(option.children[0].className, 'command-result-name');
  option.click();
  assert.deepEqual(view.calls, [['node', 'tokyo']]);
});

test('search only reads safe node fields, bounds results and scans, and renders hostile text safely', () => {
  const view = fixture();
  view.setNodes(Array.from({ length: 5001 }, (_, index) => ({ id: 'n' + index,
    name: index === 5000 ? 'beyond-window' : index === 0 ? '<img onerror=alert(1)> match' : 'match ' + index,
    server: 'secret-server', source: 'secret-provider', detail: { password: 'secret-password' } })));
  view.api.open(); view.search('<img'); assert.equal(view.results.children.length, 1);
  assert.match(view.status.textContent, /本次仅扫描前 5000 个；结果可能不完整/);
  assert.match(view.results.textContent, /<img onerror/);
  assert.doesNotMatch(view.results.textContent, /secret-server|secret-provider|secret-password/);
  view.search('match'); assert.equal(view.results.children.length, 20);
  view.key('ArrowDown'); view.key('Enter'); assert.deepEqual(view.calls, [['node', 'n2']]);
  view.api.open(); view.search('secret-server'); assert.equal(view.results.children.length, 0);
  assert.match(view.status.textContent, /结果可能不完整/);
  view.search('beyond-window'); assert.equal(view.results.children.length, 0);
  view.setNodes([{ id: 'ordinary', name: 'ordinary' }]); view.search('ordinary');
  assert.doesNotMatch(view.status.textContent, /结果可能不完整/);
});

test('multiword search and explicit type, region, and health filters use safe loaded fields', () => {
  const view = fixture();
  view.setNodes([
    { id: 'tokyo-vless', name: 'Tokyo edge', type: 'vless', country: 'JP', status: 'alive', server: 'hidden-server', source: 'hidden-source' },
    { id: 'osaka-vmess', name: 'Osaka edge', type: 'vmess', country: 'jp', status: 'alive' },
    { id: 'tokyo-dead', name: 'Tokyo backup', type: 'vless', country: 'us', status: 'dead' },
  ]);
  view.api.open();
  view.search('tokyo vless region:jp status:alive');
  assert.equal(view.results.children.length, 1);
  assert.match(view.results.textContent, /Tokyo edge/);
  view.search('type:vmess region:jp');
  assert.match(view.results.textContent, /Osaka edge/);
  assert.doesNotMatch(view.results.textContent, /Tokyo/);
  view.search('tokyo dead');
  assert.match(view.results.textContent, /Tokyo backup/);
  assert.doesNotMatch(view.results.textContent, /Tokyo edge/);
  view.search('hidden-server');
  assert.equal(view.results.children.length, 0);
  view.search('hidden-source');
  assert.equal(view.results.children.length, 0);
});

test('group filters support quoted multiword group names using the loaded group field only', () => {
  const view = fixture();
  view.setNodes([
    { id: 'work', name: 'Berlin backup', group: 'Work VPN', server: 'hidden-server' },
    { id: 'home', name: 'Berlin backup', group: 'Home VPN' },
  ]);
  view.api.open();
  view.search('group:"Work VPN" "Berlin backup"');
  assert.equal(view.results.children.length, 1);
  assert.match(view.results.textContent, /Berlin backup/);
  view.search('group:"Missing VPN"');
  assert.equal(view.results.children.length, 0);
  view.search('hidden-server');
  assert.equal(view.results.children.length, 0);
  assert.match(view.input.attributes['aria-label'], /分组筛选/);
});

test('quoted phrases stay together and unclosed quotes fail closed', () => {
  const view = fixture();
  view.setNodes([
    { id: 'phrase', name: 'Tokyo edge backup', type: 'vless', country: 'jp', status: 'alive' },
    { id: 'split', name: 'Tokyo northern edge', type: 'vless', country: 'jp', status: 'alive' },
  ]);
  view.api.open();
  view.search('"Tokyo edge" status:alive');
  assert.equal(view.results.children.length, 1);
  assert.match(view.results.textContent, /Tokyo edge backup/);
  view.search('"Tokyo edge');
  assert.equal(view.results.children.length, 0);
  assert.match(view.status.textContent, /引号中的短语尚未闭合/);
});

test('Unicode canonical equivalents match names and filter values without changing displayed text', () => {
  const view = fixture();
  view.setNodes([
    { id: 'cafe', name: 'Cafe\u0301 edge', type: 'vless', group: 'Re\u0301seau prive\u0301' },
  ]);
  view.api.open();
  view.search('"Café edge" group:"Réseau privé"');
  assert.equal(view.results.children.length, 1);
  assert.equal(view.results.children[0].children[0].textContent, 'Cafe\u0301 edge');
});

test('query relevance ranks exact node names ahead of earlier partial matches', () => {
  const view = fixture();
  view.setNodes([
    ...Array.from({ length: 25 }, (_, index) => ({ id: 'partial-' + index, name: 'Tokyo edge ' + index })),
    { id: 'exact', name: 'Tokyo' },
  ]);
  view.api.open(); view.search('Tokyo');
  assert.equal(view.results.children.length, 20);
  view.key('Enter'); assert.deepEqual(view.calls, [['node', 'exact']]);
});

test('multiword names rank first even when filters split the terms and partial matches fill the list', () => {
  const view = fixture();
  view.setNodes([
    { id: 'excluded', name: 'Tokyo Edge West', country: 'US' },
    ...Array.from({ length: 25 }, (_, index) => ({ id: 'partial-' + index, name: 'Tokyo Edge West ' + index, country: 'JP' })),
    { id: 'exact', name: 'Tokyo Edge West', country: 'JP' },
  ]);
  view.api.open(); view.search('TOKYO  region:jp  "edge west"');
  assert.equal(view.results.children.length, 20);
  assert.equal(view.results.children[0].children[0].textContent, 'Tokyo Edge West');
  assert.equal(view.results.children[1].children[0].textContent, 'Tokyo Edge West 0');
  view.key('Enter'); assert.deepEqual(view.calls, [['node', 'exact']]);
});

test('invalid or unknown query filters explain errors and do not search broadly', () => {
  const view = fixture();
  view.setNodes([{ id: 'one', name: 'ordinary node', type: 'vless', country: 'jp', status: 'alive' }]);
  view.api.open();
  for (const [query, feedback] of [['type:', /type:.*填写筛选值/], ['status:bad', /无效的 status/], ['owner:admin', /未知筛选条件：owner/], ['type:vless type:vmess', /只能指定一个值/]]) {
    view.search(query);
    assert.equal(view.results.children.length, 0, query);
    assert.match(view.status.textContent, feedback, query);
    assert.equal(view.input.attributes['aria-activedescendant'], undefined, query);
  }
});

test('filtered results remain keyboard navigable and stale click targets cannot execute', () => {
  const view = fixture();
  view.setNodes([{ id: 'one', name: 'Tokyo edge', type: 'vless', country: 'jp', status: 'alive' }]);
  view.api.open(); view.search('region:jp status:alive');
  const stale = view.results.children[0];
  view.key('Enter');
  assert.deepEqual(view.calls, [['node', 'one']]);
  view.api.open(); view.search('region:jp');
  const oldTarget = view.results.children[0];
  view.search('region:us');
  oldTarget.click();
  assert.deepEqual(view.calls, [['node', 'one']]);
  stale.click();
  assert.deepEqual(view.calls, [['node', 'one']]);
});

test('refreshing results explains that a new keyboard choice is needed if the active item disappears', () => {
  const view = fixture();
  view.setNodes([
    { id: 'first', name: 'Tokyo primary' },
    { id: 'selected', name: 'Tokyo selected' },
  ]);
  view.api.open();
  view.search('Tokyo');
  view.key('ArrowDown');
  assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-1');

  view.setNodes([{ id: 'first', name: 'Tokyo primary' }]);
  view.api.sync();
  assert.equal(view.input.attributes['aria-activedescendant'], undefined);
  assert.match(view.status.textContent, /原选项已不在结果中/);
  view.key('Enter');
  assert.deepEqual(view.calls, []);
  view.key('ArrowDown');
  assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-0');
  view.key('Enter');
  assert.deepEqual(view.calls, [['node', 'first']]);
});

test('refresh follows the selected node across reordering and translation even if its id matches a page', () => {
  const view = fixture();
  const first = { id: 'one', name: 'Settings A' }, second = { id: 'settings', name: 'Settings B' };
  view.setNodes([first, second]); view.api.open(); view.search('settings');
  view.key('End');
  const stale = view.results.children[2];
  view.setNodes([{ ...second, name: 'Settings renamed' }, first]); view.setLang('en'); view.api.sync();
  stale.click();
  assert.deepEqual(view.calls, []);
  assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-1');
  assert.match(view.results.children[1].textContent, /Settings renamed.*Node details/);
  assert.equal(view.results.children[1].attributes['aria-selected'], 'true');
  view.key('Enter');
  assert.deepEqual(view.calls, [['node', 'settings']]);
});

test('a removed selection requires a new choice before Enter and a new query resets to the first result', () => {
  const remaining = [{ id: 'one', name: 'Tokyo A' }, { id: 'two', name: 'Tokyo B' }];
  for (const [key, expected] of [['ArrowDown', 0], ['ArrowUp', 1]]) {
    const view = fixture();
    view.setNodes([...remaining, { id: 'old', name: 'Tokyo C' }]);
    view.api.open(); view.search('Tokyo'); view.key('End');
    view.setNodes(remaining); view.api.sync(); view.api.sync();
    assert.equal(view.input.attributes['aria-activedescendant'], undefined);
    assert.ok(view.results.children.every(row => row.attributes['aria-selected'] === 'false'));
    view.key('Enter');
    assert.deepEqual(view.calls, []);
    view.key(key);
    assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-' + expected);
    view.search('Tok');
    assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-0');
    view.key('Enter');
    assert.deepEqual(view.calls, [['node', 'one']]);
  }
});

test('Home and End move the active result to the first or last option without moving focus', () => {
  const view = fixture();
  view.setNodes(Array.from({ length: 30 }, (_, index) => ({ id: 'node-' + index, name: 'Tokyo ' + index })));
  view.api.open(); view.search('Tokyo');
  const focused = view.input; view.document.activeElement = focused;
  view.key('End');
  assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-19');
  assert.equal(view.results.children[19].attributes['aria-selected'], 'true');
  assert.equal(view.document.activeElement, focused);
  view.key('Home');
  assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-0');
  assert.equal(view.results.children[0].attributes['aria-selected'], 'true');
  assert.equal(view.document.activeElement, focused);
  view.search('no-match');
  view.key('End');
  assert.equal(view.input.attributes['aria-activedescendant'], undefined);
});

test('keyboard selection scrolls only the result list and a new search starts at the top', () => {
  const view = fixture();
  view.setNodes(Array.from({ length: 20 }, (_, index) => ({ id: String(index), name: 'Tokyo ' + index })));
  view.api.open(); view.search('Tokyo');
  const list = view.results;
  list.clientHeight = 100; list.scrollHeight = 1000;
  list.getBoundingClientRect = () => ({ top: 80, bottom: 180 });
  for (const [index, row] of list.children.entries()) {
    row.getBoundingClientRect = () => {
      const top = 80 + index * 50 - list.scrollTop;
      return { top, bottom: top + 50, height: 50 };
    };
  }
  view.key('ArrowDown'); assert.equal(list.scrollTop, 0);
  view.key('ArrowDown'); assert.equal(list.scrollTop, 50);
  view.key('End'); assert.equal(list.scrollTop, 900);
  view.key('ArrowDown'); assert.equal(list.scrollTop, 0);
  view.key('ArrowUp'); assert.equal(list.scrollTop, 900);
  assert.equal(view.document.activeElement, view.input);
  view.search('no-match'); assert.equal(list.scrollTop, 0);
});

test('result navigation leaves modified editing keys and the close button alone', () => {
  const view = fixture(); view.api.open();
  for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey']) {
    assert.equal(view.key('End', { [modifier]: true }).defaultPrevented, undefined);
  }
  view.close.focus();
  assert.equal(view.key('ArrowDown').defaultPrevented, undefined);
  assert.equal(view.input.attributes['aria-activedescendant'], 'commandResult-0');
});

test('composition, repeat, modifiers, other dialogs and unauthorized sessions suppress opening', () => {
  const view = fixture();
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { altKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
    view.key('k', { ctrlKey: true, ...options }); assert.equal(view.api.isOpen(), false);
  }
  view.setModal(true); assert.equal(view.api.open(), false);
  view.setModal(false); view.setSession(false); assert.equal(view.api.open(), false);
});

test('session invalidation clears names and query without invoking stale actions', () => {
  const view = fixture(); view.setNodes([{ id: 'one', name: 'private-node' }]);
  view.api.open(); view.search('private');
  const stale = view.results.children[0];
  view.setSession(true, 2); stale.click();
  assert.equal(view.api.isOpen(), false); assert.equal(view.results.textContent, ''); assert.equal(view.input.value, '');
  assert.deepEqual(view.calls, []);
  view.api.open(); view.search('private'); view.api.clear(); assert.equal(view.results.textContent, '');
});

test('focus helpers integrate with app dialogs and English navigation still searches Chinese', () => {
  const view = fixture(true); view.setLang('en'); view.api.open();
  assert.deepEqual(view.calls, [['open']]); assert.match(view.input.placeholder, /Search pages/);
  view.search('导入'); assert.match(view.results.textContent, /Import nodes/);
  view.results.children[0].click();
  assert.deepEqual(view.calls, [['open'], ['close'], ['goto', 'import']]);
});

test('focus helper cannot restore a captured origin after clear or role loss', () => {
  const view = fixture(true); view.parent.focus(); view.api.open();
  view.setSession(false); view.api.clear();
  assert.notEqual(view.document.activeElement, view.parent);
  view.setSession(true); view.parent.focus(); view.api.open(); view.api.clear();
  assert.notEqual(view.document.activeElement, view.parent);
});

test('lifecycle sync hides unauthorized triggers and refreshes translated controls before opening', () => {
  const view = fixture();
  const trigger = view.parent.children[0];
  assert.equal(trigger.hidden, false);
  view.setSession(false); view.api.sync();
  assert.equal(trigger.hidden, true);
  assert.equal(view.api.open(), false);
  view.setLang('en'); view.api.sync();
  assert.equal(trigger.textContent, 'Search Ctrl+K');
  assert.equal(view.dialog.children[0].textContent, 'Search and navigate');
  assert.match(view.input.placeholder, /Search pages/);
  view.setSession(true); view.api.sync();
  assert.equal(trigger.hidden, false);
  view.api.open(); view.search('节点');
  view.setLang('zh-CN'); view.api.sync();
  assert.match(view.results.textContent, /节点管理/);
  view.setSession(false); view.api.clear();
  assert.equal(trigger.hidden, true);
  assert.equal(view.results.textContent, '');
  assert.equal(view.api.isOpen(), false);
});

test('empty search exposes recent page and node selections without leaking fields', () => {
  const view = fixture();
  view.setNodes([{ id: 'one', name: 'Tokyo edge', type: 'vless', server: 'secret.example' }]);
  view.api.open(); view.search('Tokyo'); view.key('Enter');
  view.api.open();
  assert.match(view.results.textContent, /Tokyo edge/);
  assert.match(view.results.textContent, /最近打开/);
  view.search('secret.example'); assert.equal(view.results.children.length, 0);
  view.api.clear(); view.api.open(); assert.doesNotMatch(view.results.textContent, /最近打开/);
});

test('empty search shows a recent page once before other destinations', () => {
  const view = fixture();
  view.api.open(); view.search('settings'); view.key('Enter');
  view.api.open();
  const settings = view.results.children.filter(row => row.textContent.includes('设置'));
  assert.equal(settings.length, 1);
  assert.match(settings[0].textContent, /最近打开/);
  assert.equal(view.results.children[0], settings[0]);
});

test('recent node restoration obeys the 5000-node local search window', () => {
  const view = fixture();
  view.setNodes([{ id: 'recent-node', name: 'Recent edge' }]);
  view.api.open(); view.search('Recent'); view.key('Enter');
  view.setNodes(Array.from({ length: 5001 }, (_, index) => ({
    id: index === 5000 ? 'recent-node' : 'other-' + index,
    name: index === 5000 ? 'Recent edge' : 'Other node ' + index,
  })));
  view.api.open();
  assert.doesNotMatch(view.results.textContent, /Recent edge|最近打开/);
  assert.equal(view.results.children.some(row => row.textContent.includes('节点详情')), false);
});

test('recent selections stay in memory and legacy persisted IDs are discarded', () => {
  const view = fixture(false, [{ kind: 'node', id: 'previous-account-node' }]);
  const key = 'subhub_command_recent_v2';
  assert.equal(view.storage.has(key), false);
  view.setNodes([{ id: 'current-node', name: 'Current account node' }]);
  view.api.open(); view.search('Current account'); view.key('Enter');
  assert.equal(view.storage.has(key), false);
  view.api.open();
  assert.match(view.results.textContent, /Current account node/);
  assert.match(view.results.textContent, /最近打开/);
  view.api.clear();
  view.api.bind({ authorized: () => true, epoch: () => 2, getNodes: () => [], goto() {}, onNode() {} });
  view.api.open();
  assert.doesNotMatch(view.results.textContent, /previous-account-node|Current account node|最近打开/);
});
