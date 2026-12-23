import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

let activeElement = null;
class Element {
  children = []; attributes = {}; events = {}; hidden = false; content = ''; selectionStart = 0; selectionEnd = 0; selectionDirection = 'none';
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map(child => child.textContent).join(' '); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this.content = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(key, value) { this.events[key] = value; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  focus() { if (!this.disabled) { this.focused = true; activeElement = this; } }
  setSelectionRange(start, end, direction = 'none') { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; }
  remove() {}
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
function fixture(options = {}) {
  activeElement = null;
  const document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), get activeElement() { return activeElement; } };
  const context = { window: {}, document, SubHubNodeQuality: { scoreNodeQuality: node => ({ score: node.score }) }, fetch() { assert.fail('map must not request data'); } };
  if (options.language) context.SubHubI18n = { getLang: options.language };
  if (options.realQuality) runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  runInNewContext(readFileSync(new URL('../static/panel-node-map.js', import.meta.url), 'utf8'), context);
  return context.window.SubHubPanelNodeMap;
}

test('map aggregates loaded labels, preserves zero quality and separates unknown/unmapped', () => {
  const api = fixture();
  const result = api.aggregate([{ country: 'US', status: 'alive', score: 0 }, { country: 'US', score: null }, { country: 'ZZ', status: 'dead', score: 90 }, { country: 'us' }, null, []]);
  assert.equal(result.count, 4);
  assert.equal(result.unknown, 1);
  assert.equal(result.unmapped, 1);
  assert.equal(result.visible.length, 1);
  assert.equal(result.visible[0].averageScore, 0);
  assert.equal(result.visible[0].coverage, 50);
  assert.equal(result.visible[0].alive, 1);
  assert.equal(result.visible[0].unknown, 1);
  assert.equal(result.bands.excellent, 1); assert.equal(result.bands.good, 0);
  assert.equal(result.bands.watch, 1); assert.equal(result.bands.unknown, 2);
  assert.equal(api.aggregate(Array.from({ length: 6000 }, () => ({ country: 'US' }))).count, 5000);
});

test('map uses the production scorer and updates headings when language changes', () => {
  let language = 'zh';
  const api = fixture({ language: () => language, realQuality: true });
  const nodes = [{ country: 'US', status: 'alive', latency_ms: 30, last_check: new Date().toISOString(), history: [] }, { country: 'US' }];
  const data = api.aggregate(nodes);
  assert.equal(data.regions[0].averageScore, 90);
  assert.equal(data.regions[0].coverage, 50);
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(new Element('main'));
  assert.match(root.children[0].textContent, /节点地区示意地图/);
  language = 'en'; api.update();
  assert.equal(root.children[0].textContent, 'Schematic node region map');
});

test('map region labels and local search follow the active display language', () => {
  let language = 'zh';
  const api = fixture({ language: () => language }), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => [{ country: 'JP' }, { country: 'US' }] });
  const root = api.mount(parent), find = () => descendants(root);
  assert.match(root.textContent, /日本 \(JP\)/);
  assert.match(root.textContent, /美国 \(US\)/);
  let search = find().find(element => element.tag === 'input');
  assert.equal(search.maxLength, 40);
  assert.match(search.placeholder, /日本/);
  search.value = '日本'; search.events.input();
  assert.match(root.textContent, /1 \/ 2/);
  assert.doesNotMatch(root.textContent, /美国/);
  search = find().find(element => element.tag === 'input');
  search.value = ''; search.events.input();
  language = 'en'; api.update();
  assert.match(root.textContent, /Japan \(JP\)/);
  assert.match(root.textContent, /United States \(US\)/);
  const englishSearch = find().find(element => element.tag === 'input');
  englishSearch.value = 'united states'; englishSearch.events.input();
  assert.match(root.textContent, /1 \/ 2/);
  assert.doesNotMatch(root.textContent, /Japan \(JP\)/);
});

test('map limits anchored points to twenty and accounts for omitted nodes', () => {
  const api = fixture();
  const codes = ['US','CA','MX','BR','AR','CL','GB','FR','DE','NL','ES','IT','CH','SE','NO','FI','PL','UA','RU','TR','IL','AE'];
  const result = api.aggregate(codes.map(country => ({ country })));
  assert.equal(result.visible.length, 20);
  assert.equal(result.omitted, 2);
  assert.equal(result.count, result.visible.reduce((sum, row) => sum + row.total, 0) + result.omitted + result.unmapped + result.unknown);
});

test('map exposes aggregate text, native filter buttons and session-safe callbacks', () => {
  const api = fixture(), parent = new Element('main');
  let owner = 1, allowed = true;
  const selected = [];
  api.bind({ authorized: () => allowed, epoch: () => owner, getNodes: () => [{ country: 'JP', name: 'SECRET-NODE', server: 'secret.example', status: 'alive', score: 80 }], onCountry: code => selected.push(code) });
  const root = api.mount(parent);
  assert.match(root.textContent, /不是实际定位/);
  assert.doesNotMatch(root.textContent, /SECRET|secret\.example/);
  const button = descendants(root).find(element => element.tag === 'button' && element.className.includes('btn-sm'));
  assert.equal(button.type, 'button');
  button.events.click(); assert.deepEqual(selected, ['JP']);
  owner++; button.events.click(); assert.equal(selected.length, 1);
  api.update();
  const fresh = descendants(root).find(element => element.tag === 'button');
  api.update(); fresh.events.click(); assert.equal(selected.length, 1);
  const latest = descendants(root).find(element => element.tag === 'button');
  allowed = false; latest.events.click(); assert.equal(selected.length, 1);
  api.update(); assert.equal(root.hidden, true);
});

test('empty and unscored map states remain usable and CSS supports touch/focus', () => {
  const api = fixture(), parent = new Element('main');
  let nodes = [];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(parent);
  assert.match(root.textContent, /暂无节点/);
  nodes = [{ country: 'OTHER' }]; api.update();
  assert.match(root.textContent, /未知地区/);
  assert.match(root.textContent, /—/);
  assert.equal(descendants(root).some(element => element.tag === 'svg'), false);
  assert.match(root.textContent, /没有地图锚点/);
  assert.ok(descendants(root).some(element => element.tag === 'caption'));
  assert.ok(descendants(root).some(element => element.attributes.role === 'list'));
  const css = readFileSync(new URL('../static/panel-node-map.css', import.meta.url), 'utf8');
  assert.match(css, /min-height:44px/); assert.match(css, /:focus-visible/); assert.match(css, /overflow-x:auto/);
  assert.match(css, /\.panel-node-map-point:focus-visible/);
});

test('unmapped results retain their table and comparison controls without an empty map, then restore anchored points', () => {
  const api = fixture();
  let nodes = [{ country: 'OTHER' }, { country: 'ZZ' }];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(new Element('main'));
  const find = () => descendants(root);
  assert.equal(find().some(element => element.tag === 'svg'), false);
  assert.equal(find().filter(element => element.tag === 'caption').length, 1);
  assert.equal(find().filter(element => element.getAttribute('data-map-compare-action') === 'toggle').length, 2);
  assert.doesNotMatch(root.textContent, /圆点大小表示/);

  nodes.push({ country: 'JP' }); api.update();
  assert.equal(find().filter(element => element.tag === 'svg').length, 1);
  assert.equal(find().filter(element => element.getAttribute('data-map-kind') === 'point').length, 1);
  const search = find().find(element => element.type === 'search');
  search.value = 'ZZ'; search.events.input();
  assert.equal(find().some(element => element.tag === 'svg'), false);
  assert.match(root.textContent, /没有地图锚点/);
  assert.equal(find().filter(element => element.tag === 'caption').length, 1);
  const filteredSearch = find().find(element => element.type === 'search');
  filteredSearch.value = ''; filteredSearch.events.input();
  assert.equal(find().filter(element => element.getAttribute('data-map-kind') === 'point').length, 1);

  nodes = []; api.update();
  assert.equal(find().some(element => element.tag === 'svg'), false);
});

test('region search and sorting are local, bounded, accessible and preserve control focus', () => {
  const api = fixture(), parent = new Element('main');
  const nodes = [
    ...Array.from({ length: 3 }, (_, index) => ({ country: 'JP', score: 90 - index, status: 'alive' })),
    { country: 'US', score: 40, status: 'dead' },
    { country: 'ZZ', score: 70 },
    { score: 80 },
  ];
  api.bind({ authorized: () => true, getNodes: () => nodes, onCountry() { assert.fail('filtering and sorting do not select a region'); } });
  const root = api.mount(parent);
  const find = () => descendants(root);
  let search = find().find(element => element.tag === 'input');
  assert.equal(search.type, 'search');
  assert.match(search.attributes['aria-label'], /查找地区标签/);
  assert.match(find().find(element => element.tag === 'select').attributes['aria-label'], /地区排序/);
  search.value = 'unknown'; search.events.input();
  assert.equal(find().find(element => element.tag === 'input').focused, true);
  assert.match(root.textContent, /未知地区|Unknown region/);
  assert.match(root.textContent, /1 \/ 4/);
  assert.doesNotMatch(root.textContent, /JP/);
  const sort = find().find(element => element.tag === 'select');
  sort.value = 'quality'; sort.events.change(); assert.equal(find().find(element => element.tag === 'select').focused, true);
  const tableButtons = find().filter(element => element.tag === 'button' && element.className.includes('btn-sm'));
  assert.equal(tableButtons.length, 1);
  assert.equal(tableButtons[0].textContent, '未知地区');
  search = find().find(element => element.tag === 'input'); search.value = 'not-a-region'; search.events.input();
  assert.match(root.textContent, /没有匹配地区|No matching region/);
  assert.match(root.textContent, /0 \/ 4/);
});

test('map points act as accessible keyboard and pointer region filters', () => {
  const api = fixture(), parent = new Element('main');
  let owner = 1;
  const selected = [];
  api.bind({ authorized: () => true, epoch: () => owner, getNodes: () => [{ country: 'JP', status: 'alive' }], onCountry: code => selected.push(code) });
  const root = api.mount(parent);
  const point = descendants(root).find(element => element.getAttribute('data-map-kind') === 'point');
  assert.equal(point.attributes.role, 'button');
  assert.equal(point.attributes.tabindex, '0');
  assert.match(point.attributes['aria-label'], /筛选地区：日本 \(JP\)/);
  let prevented = false;
  point.events.keydown({ type: 'keydown', key: 'Enter', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  point.events.click({ type: 'click' });
  assert.deepEqual(selected, ['JP', 'JP']);
  point.events.keydown({ type: 'keydown', key: 'Enter', repeat: true, preventDefault() {} });
  point.events.keydown({ type: 'keydown', key: ' ', preventDefault() {} });
  assert.equal(selected.length, 2);
  point.events.keydown({ type: 'keydown', key: ' ', repeat: true, preventDefault() {} });
  point.events.keyup({ type: 'keyup', key: ' ', preventDefault() {} });
  assert.deepEqual(selected, ['JP', 'JP', 'JP']);
  point.events.keydown({ type: 'keydown', key: ' ', preventDefault() {} });
  point.events.blur();
  point.events.keyup({ type: 'keyup', key: ' ', preventDefault() {} });
  assert.equal(selected.length, 3);
  owner++;
  point.events.click({ type: 'click' });
  assert.equal(selected.length, 3);
});

test('coarse-pointer map hit targets preserve visual points and reject stale session clicks', () => {
  const api = fixture(), selected = [];
  let allowed = true, epoch = 1;
  api.bind({ authorized: () => allowed, epoch: () => epoch,
    getNodes: () => [{ country: 'JP', status: 'alive' }, { country: 'KR', status: 'alive' }], onCountry: code => selected.push(code) });
  const root = api.mount(new Element('main'));
  const find = className => descendants(root).find(element => element.getAttribute('class') === className);
  const point = descendants(root).find(element => element.getAttribute('data-map-kind') === 'point');
  const hit = find('panel-node-map-hit');
  const map = descendants(root).find(element => element.tag === 'svg');
  const hitLayer = map.children.find(element => element.tag === 'g');
  assert.equal(hitLayer.children.length, 2);
  assert.ok(hitLayer.children.includes(hit));
  assert.ok(map.children.filter(element => element.getAttribute('data-map-kind') === 'point')
    .every(element => map.children.indexOf(element) > map.children.indexOf(hitLayer)));
  assert.equal(point.getAttribute('r'), '10');
  for (const attribute of ['cx', 'cy', 'r']) assert.equal(hit.getAttribute(attribute), point.getAttribute(attribute));
  assert.equal(hit.getAttribute('aria-hidden'), 'true');
  assert.equal(hit.getAttribute('focusable'), 'false');
  assert.equal(hit.getAttribute('tabindex'), null);
  assert.equal(hit.getAttribute('role'), null);
  hit.events.click();
  assert.deepEqual(selected, ['JP']);
  epoch++;
  hit.events.click();
  assert.deepEqual(selected, ['JP']);
  api.update();
  const currentHit = find('panel-node-map-hit');
  hit.events.click();
  currentHit.events.click();
  assert.deepEqual(selected, ['JP', 'JP']);
  allowed = false;
  currentHit.events.click();
  assert.deepEqual(selected, ['JP', 'JP']);
  const css = readFileSync(new URL('../static/panel-node-map.css', import.meta.url), 'utf8');
  assert.match(css, /\.panel-node-map-hit\{[^}]*fill:transparent;[^}]*stroke:transparent;[^}]*stroke-width:44px;[^}]*vector-effect:non-scaling-stroke;[^}]*pointer-events:none;[^}]*forced-color-adjust:none\}/);
  assert.match(css, /@media\(pointer:coarse\)\{\.panel-node-map-hit\{pointer-events:all\}\.panel-node-map-svg\{overflow:visible\}\}/);
  assert.match(css, /\.panel-node-map-label\{[^}]*pointer-events:none\}/);
});

test('overlapping coarse-pointer hit targets choose the nearest visible region', () => {
  const api = fixture(), selected = [];
  api.bind({ authorized: () => true, epoch: () => 1,
    getNodes: () => [{ country: 'JP', status: 'alive' }, { country: 'KR', status: 'alive' }], onCountry: code => selected.push(code) });
  const root = api.mount(new Element('main'));
  const map = descendants(root).find(element => element.tag === 'svg');
  const hits = descendants(root).filter(element => element.getAttribute('class') === 'panel-node-map-hit');
  assert.equal(hits.length, 2);
  const rect = { left: 100, top: 40, width: 1040, height: 360 };
  map.getBoundingClientRect = () => rect;
  map.createSVGPoint = () => ({ matrixTransform(matrix) { return matrix.transform(this.x, this.y); } });
  map.getScreenCTM = () => ({ inverse: () => ({ transform(x, y) { return { x: (x - rect.left - 140) * 260 / 360, y: (y - rect.top) * 260 / 360 }; } }) });
  const screen = (x, y) => ({ clientX: rect.left + 140 + x * 360 / 260, clientY: rect.top + y * 360 / 260 });
  hits[1].events.click(screen(443, 98));
  hits[0].events.click(screen(438, 99));
  assert.deepEqual(selected, ['JP', 'KR']);
});

test('coverage sorting surfaces regions with the least rated evidence first', () => {
  const api = fixture(), parent = new Element('main');
  const nodes = [
    { country: 'JP', score: 90 }, { country: 'JP', score: 80 },
    { country: 'US', score: 50 }, { country: 'US' }, { country: 'US' }, { country: 'US' },
    { country: 'FR' }, { country: 'FR' },
  ];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(parent), find = () => descendants(root);
  const sort = find().find(element => element.tag === 'select');
  assert.ok(sort.children.some(option => option.value === 'coverage'));
  sort.value = 'coverage'; sort.events.change();
  assert.equal(find().find(element => element.tag === 'select').focused, true);
  const rows = find().filter(element => element.tag === 'tr');
  assert.match(rows[1].textContent, /FR/);
  assert.match(rows[2].textContent, /US/);
  assert.match(rows[3].textContent, /JP/);
});

test('reset map view clears a no-result search, restores node order and returns focus to search', () => {
  const api = fixture(), parent = new Element('main');
  const nodes = [{ country: 'US' }, { country: 'JP' }, { country: 'FR' }];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(parent), find = () => descendants(root);
  let search = find().find(element => element.tag === 'input');
  search.value = 'absent'; search.events.input();
  assert.match(root.textContent, /没有匹配地区/);
  let sort = find().find(element => element.tag === 'select'); sort.value = 'code'; sort.events.change();
  const reset = find().find(element => element.tag === 'button' && element.className.includes('panel-node-map-reset'));
  assert.ok(reset);
  reset.events.click();
  search = find().find(element => element.tag === 'input');
  sort = find().find(element => element.tag === 'select');
  assert.equal(search.value, ''); assert.equal(search.focused, true); assert.equal(sort.value, 'nodes');
  assert.match(root.textContent, /3 \/ 3/);
  assert.deepEqual(find().filter(element => element.tag === 'tr').slice(1).map(row => row.children[0].textContent), ['法国 (FR)', '日本 (JP)', '美国 (US)']);
});

test('Escape clears a region search without resetting the selected sort', () => {
  const api = fixture(), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => [{ country: 'US' }, { country: 'JP' }, { country: 'FR' }] });
  const root = api.mount(parent), find = () => descendants(root);
  let search = find().find(element => element.tag === 'input');
  let sort = find().find(element => element.tag === 'select');
  sort.value = 'code'; sort.events.change();
  search = find().find(element => element.tag === 'input');
  search.value = 'absent'; search.events.input();
  search = find().find(element => element.tag === 'input');
  search.events.keydown({ key: 'Escape', defaultPrevented: true, preventDefault() { assert.fail('a prior handler owns Escape'); }, stopPropagation() { assert.fail('a prior handler owns Escape'); } });
  assert.equal(search.value, 'absent');
  assert.match(root.textContent, /没有匹配地区/);
  let prevented = 0, stopped = 0;
  search.events.keydown({ key: 'Escape', preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  search = find().find(element => element.tag === 'input');
  sort = find().find(element => element.tag === 'select');
  assert.equal(prevented, 1); assert.equal(stopped, 1);
  assert.equal(search.value, ''); assert.equal(search.focused, true);
  assert.equal(sort.value, 'code');
  assert.match(root.textContent, /3 \/ 3/);
});

test('map search keeps the input mounted until IME composition finishes', () => {
  const api = fixture(), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => [{ country: 'US' }, { country: 'JP' }, {}] });
  const root = api.mount(parent);
  const search = descendants(root).find(element => element.tag === 'input');
  search.value = 'wei'; search.events.input({ isComposing: true });
  assert.ok(root.contains(search));
  for (const event of [
    { key: 'Escape', isComposing: true },
    { key: 'Escape', keyCode: 229 },
  ]) {
    let prevented = 0, stopped = 0;
    search.events.keydown({ ...event, preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
    assert.equal(prevented, 0);
    assert.equal(stopped, 0);
    assert.equal(search.value, 'wei');
    assert.match(root.textContent, /3 \/ 3/);
  }
  search.value = '未知'; search.events.compositionend();
  assert.match(root.textContent, /1 \/ 3/);
  assert.equal(activeElement.value, '未知');
});

test('map search preserves the caret and selection while rerendering filtered regions', () => {
  const api = fixture(), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => [{ country: 'US' }, { country: 'JP' }, { country: 'FR' }] });
  const root = api.mount(parent), find = () => descendants(root);
  const original = find().find(element => element.tag === 'input');
  original.value = 'usjp'; original.setSelectionRange(1, 3, 'forward');
  original.events.input();
  const refreshed = find().find(element => element.tag === 'input');
  assert.notEqual(refreshed, original);
  assert.equal(refreshed.value, 'usjp');
  assert.equal(refreshed.selectionStart, 1);
  assert.equal(refreshed.selectionEnd, 3);
  assert.equal(refreshed.selectionDirection, 'forward');
  assert.equal(activeElement, refreshed);
});

test('node refresh preserves focus within the active region search and sort controls', () => {
  const api = fixture(), parent = new Element('main');
  let nodes = [{ country: 'US' }, { country: 'JP' }];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(parent), find = () => descendants(root);
  const search = find().find(element => element.tag === 'input');
  search.value = 'JP'; search.events.input();
  const activeSearch = find().find(element => element.tag === 'input');
  activeSearch.focus();
  nodes = [...nodes, { country: 'FR' }];
  api.update();
  const refreshedSearch = find().find(element => element.tag === 'input');
  assert.notEqual(refreshedSearch, activeSearch);
  assert.equal(refreshedSearch.value, 'jp');
  assert.equal(refreshedSearch.focused, true);

  const sort = find().find(element => element.tag === 'select');
  sort.focus();
  nodes = [...nodes, { country: 'CA' }];
  api.update();
  const refreshedSort = find().find(element => element.tag === 'select');
  assert.notEqual(refreshedSort, sort);
  assert.equal(refreshedSort.focused, true);
});

test('regional probe availability excludes untested nodes and remains unknown without checks', () => {
  const api = fixture(), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => [
    { country: 'JP', status: 'alive' }, { country: 'JP', status: 'dead' }, { country: 'JP' },
    { country: 'US' },
  ] });
  const root = api.mount(parent), tables = descendants(root).filter(element => element.tag === 'tr');
  assert.match(tables[0].textContent, /测活可用率/);
  assert.deepEqual(tables.slice(1).map(row => row.children[3].textContent), ['50% (1/2)', '— (0 次测活)']);
  assert.match(tables[0].textContent, /测活可用率/);
});

test('refresh preserves keyboard table focus and horizontal reading position with safe fallbacks', () => {
  const api = fixture();
  let nodes = [{ country: 'US' }, { country: 'JP' }];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(new Element('main'));
  const find = predicate => descendants(root).find(predicate);
  const table = () => find(element => element.className === 'panel-node-map-table');
  table().scrollLeft = 180;
  table().focus();
  const previousTable = table();
  nodes.push({ country: 'FR' });
  api.update();
  assert.notEqual(table(), previousTable);
  assert.equal(activeElement, table());
  assert.equal(table().scrollLeft, 180);

  let search = find(element => element.tag === 'input');
  search.value = 'jp'; search.events.input();
  table().focus();
  nodes = [{ country: 'US' }];
  api.update();
  search = find(element => element.tag === 'input');
  assert.equal(activeElement, search);
  assert.equal(search.value, 'jp');

  search.value = ''; search.events.input();
  table().focus();
  nodes = []; api.update();
  assert.equal(activeElement, find(element => element.tag === 'h2'));

  const outside = new Element('button'); outside.focus();
  nodes = [{ country: 'US' }]; api.update();
  assert.equal(activeElement, outside);
});

test('regional probe availability identifies numerator and denominator in both languages', () => {
  let language = 'zh';
  const api = fixture({ language: () => language }), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => [{ country: 'JP', status: 'alive' }, { country: 'JP' }] });
  const root = api.mount(parent);
  let rows = descendants(root).filter(element => element.tag === 'tr');
  assert.equal(rows[1].children[3].textContent, '100% (1/1)');
  language = 'en'; api.update();
  rows = descendants(root).filter(element => element.tag === 'tr');
  assert.equal(rows[1].children[3].textContent, '100% (1/1)');
  assert.match(root.textContent, /Alive \/ dead \/ untested/);
});

test('map reports truncated input without fabricating geographical meaning', () => {
  const api = fixture(), parent = new Element('main');
  api.bind({ authorized: () => true, getNodes: () => Array.from({ length: 5001 }, () => ({ country: 'US' })) });
  const root = api.mount(parent);
  assert.match(root.textContent, /仅汇总前 5,000|only the first 5,000/);
  assert.match(root.textContent, /不是实际定位|not physical locations/);
  assert.match(root.textContent, /最多展示 20|up to 20/);
});

test('refresh preserves focus on the same map point or region filter button', () => {
  const api = fixture(), parent = new Element('main');
  let nodes = [{ country: 'US', status: 'alive' }, { country: 'JP', status: 'dead' }];
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => nodes });
  const root = api.mount(parent);
  assert.equal(descendants(root).find(element => element.tag === 'svg').attributes.role, 'group');
  for (const focusTarget of ['circle', 'button']) {
    const target = descendants(root).find(element => element.tag === focusTarget && element.getAttribute('data-map-region') === 'JP');
    assert.ok(target);
    target.focus();
    nodes = [{ country: 'JP', status: 'alive' }, { country: 'US', status: 'dead' }, { country: 'JP', status: 'unknown' }];
    api.update();
    const refreshed = descendants(root).find(element => element.tag === focusTarget && element.getAttribute('data-map-region') === 'JP');
    assert.ok(refreshed);
    assert.equal(activeElement, refreshed, focusTarget);
  }
});

test('map focus follows an omitted point to its table row, then falls back when data disappears', () => {
  const api = fixture();
  let nodes = [{ country: 'US' }];
  api.bind({ authorized: () => true, getNodes: () => nodes });
  const root = api.mount(new Element('main'));
  const find = tag => descendants(root).find(element => element.tag === tag);
  const focusPoint = () => descendants(root).find(element => element.getAttribute('data-map-kind') === 'point').focus();
  focusPoint();
  const countries = ['CA', 'MX', 'BR', 'AR', 'CL', 'GB', 'FR', 'DE', 'NL', 'ES', 'IT', 'CH', 'SE', 'NO', 'FI', 'PL', 'UA', 'RU', 'TR', 'IL'];
  nodes.push(...countries.map(country => ({ country })));
  api.update();
  assert.equal(activeElement.tag, 'button');
  assert.equal(activeElement.textContent, '美国 (US)');
  assert.ok(root.contains(activeElement));
  nodes = [{ country: 'JP' }];
  api.update();
  assert.equal(activeElement, find('input'));
  find('input').value = 'jp'; find('input').events.input();
  focusPoint();
  nodes = [{ country: 'US' }];
  api.update();
  assert.equal(activeElement, find('input'));
  assert.equal(activeElement.value, 'jp');
  nodes = [];
  api.update();
  assert.equal(activeElement, find('h2'));
  assert.equal(activeElement.tabIndex, -1);
  const outside = new Element('button'); outside.focus();
  nodes = [{ country: 'JP' }];
  api.update();
  assert.equal(activeElement, outside);
});

test('region comparison helpers keep per-region denominators and escape CSV cells', () => {
  const api = fixture();
  const rows = api.aggregate([
    { country: 'JP', status: 'alive', score: 90 },
    { country: 'JP', status: 'dead', score: 40 },
    { country: 'US', status: 'alive', score: null },
  ]).regions;
  const selected = api.compareRegionRows(rows, new Set(rows.slice(0, 2).map(row => row.code)));
  assert.equal(selected.length, 2);
  const metrics = api.compareMetricRows(selected);
  assert.deepEqual(Array.from(metrics, metric => metric.key), ['nodes', 'alive-rate', 'quality', 'coverage']);
  assert.deepEqual(Array.from(metrics[1].values), [50, 100]);
  assert.equal(metrics[1].best, 100);
  assert.equal(metrics[1].spread, 50);
  const csv = api.compareText([{ ...selected[0], code: 'OTHER' }]);
  assert.match(csv, /地区|Region/);
  assert.match(csv, /Unknown region|未知地区/);
  assert.match(csv, /"/);
});

test('region comparison summary identifies winners, ranges and empty state', () => {
  const api = fixture();
  const rows = api.aggregate([
    { country: 'JP', status: 'alive', score: 90 },
    { country: 'JP', status: 'dead', score: 40 },
    { country: 'US', status: 'alive', score: 80 },
  ]).regions;
  const summary = api.compareSummary(rows);
  assert.match(summary, /节点数.*日本/);
  assert.match(summary, /范围/);
  assert.match(api.compareSummary([]), /选择地区/);
});

test('region comparison selects three groups, rejects a fourth and supports removal and clear', () => {
  const api = fixture();
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [
    { country: 'JP', status: 'alive', score: 90 }, { country: 'US', status: 'dead', score: 60 },
    { country: 'FR', status: 'alive', score: 80 }, { country: 'DE', status: 'alive', score: 70 },
  ] });
  const root = api.mount(new Element('main'));
  const find = predicate => descendants(root).find(predicate);
  const toggles = () => descendants(root).filter(element => element.attributes['data-map-compare-action'] === 'toggle');
  assert.equal(toggles().length, 4);
  for (const code of ['JP', 'US', 'FR']) {
    const toggle = find(element => element.attributes['data-map-compare'] === code && element.attributes['data-map-compare-action'] === 'toggle');
    toggle.checked = true; toggle.events.change();
  }
  assert.match(root.textContent, /已选择 3 \/ 3 个地区/);
  assert.match(root.textContent, /健康指标对比/);
  const fourth = find(element => element.attributes['data-map-compare'] === 'DE' && element.attributes['data-map-compare-action'] === 'toggle');
  fourth.checked = true; fourth.events.change();
  assert.match(root.textContent, /最多比较 3 个地区/);
  assert.equal(fourth.checked, false);
  const remove = find(element => element.attributes['data-map-compare'] === 'US' && element.attributes['data-map-compare-action'] === 'remove');
  remove.events.click();
  assert.match(root.textContent, /已选择 2 \/ 3 个地区/);
  assert.equal(activeElement.attributes['data-map-compare-action'], 'toggle');
  const clear = find(element => element.attributes['data-map-compare-action'] === 'clear');
  clear.events.click();
  assert.match(root.textContent, /已选择 0 \/ 3 个地区/);
  assert.equal(find(element => element.attributes['data-map-compare-action'] === 'clear').disabled, true);
  assert.equal(activeElement.attributes['data-map-compare-action'], 'toggle');
  assert.ok(descendants(root).includes(activeElement));
});

test('clearing a comparison with no matching picker returns focus to region search', () => {
  const api = fixture();
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [{ country: 'JP' }] });
  const root = api.mount(new Element('main'));
  const find = predicate => descendants(root).find(predicate);
  const toggle = find(element => element.attributes['data-map-compare-action'] === 'toggle');
  toggle.checked = true; toggle.events.change();
  let search = find(element => element.type === 'search');
  search.value = 'no-such-region'; search.events.input();
  const clear = find(element => element.attributes['data-map-compare-action'] === 'clear');
  clear.focus(); clear.events.click();
  search = find(element => element.type === 'search');
  assert.equal(activeElement, search);
  assert.equal(find(element => element.attributes['data-map-compare-action'] === 'clear').disabled, true);
});

test('removing the final comparison region while filtered out returns focus to search', () => {
  const api = fixture();
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [{ country: 'JP' }, { country: 'US' }] });
  const root = api.mount(new Element('main'));
  const find = predicate => descendants(root).find(predicate);
  const toggle = find(element => element.attributes['data-map-compare'] === 'JP' && element.attributes['data-map-compare-action'] === 'toggle');
  toggle.checked = true; toggle.events.change();
  const search = find(element => element.type === 'search');
  search.value = 'no-such-region'; search.events.input();
  const remove = find(element => element.attributes['data-map-compare-action'] === 'remove');
  remove.focus(); remove.events.click();
  assert.equal(activeElement, find(element => element.type === 'search'));
  assert.equal(find(element => element.attributes['data-map-compare-action'] === 'clear').disabled, true);
});

test('comparison picker supports Home and End keyboard jumps and exposes status description', () => {
  const api = fixture();
  api.bind({ authorized: () => true, epoch: () => 1, getNodes: () => [{ country: 'JP' }, { country: 'US' }, { country: 'FR' }] });
  const root = api.mount(new Element('main'));
  const find = predicate => descendants(root).find(predicate);
  const picker = find(element => element.className === 'panel-node-map-compare-picker');
  const choices = descendants(picker).filter(element => element.attributes['data-map-compare-action'] === 'toggle');
  assert.equal(picker.attributes['aria-describedby'], 'panel-node-map-compare-status');
  picker.events.keydown({ key: 'End', preventDefault() {} });
  assert.equal(activeElement, choices.at(-1));
  picker.events.keydown({ key: 'Home', preventDefault() {} });
  assert.equal(activeElement, choices[0]);
});

test('region comparison survives local filtering, clears on authorization loss and blocks stale toggles', () => {
  let allowed = true, owner = 1;
  const api = fixture(), nodes = [{ country: 'JP' }, { country: 'US' }, { country: 'FR' }];
  api.bind({ authorized: () => allowed, epoch: () => owner, getNodes: () => nodes });
  const root = api.mount(new Element('main'));
  const find = predicate => descendants(root).find(predicate);
  let toggle = find(element => element.attributes['data-map-compare'] === 'JP' && element.attributes['data-map-compare-action'] === 'toggle');
  toggle.checked = true; toggle.events.change();
  const stale = find(element => element.attributes['data-map-compare'] === 'US' && element.attributes['data-map-compare-action'] === 'toggle');
  owner++; stale.checked = true; stale.events.change(); api.update();
  assert.match(root.textContent, /已选择 1 \/ 3 个地区/);
  let search = descendants(root).find(element => element.tag === 'input' && element.type === 'search');
  search.value = '日本'; search.events.input();
  assert.match(root.textContent, /日本/);
  assert.doesNotMatch(root.textContent, /美国 \(US\)/);
  allowed = false; api.update();
  assert.equal(root.hidden, true);
  assert.equal(root.children[1].children.length, 0);
  toggle.events.change();
  assert.equal(root.children[1].children.length, 0);
});
