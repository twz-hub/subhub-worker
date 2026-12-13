import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../static/import-preview-v2.js', import.meta.url), 'utf8');
const componentSource = readFileSync(new URL('../static/panel-components.js', import.meta.url), 'utf8');
class Element { constructor(tag, document) { this.tagName = tag; this.ownerDocument = document; this.children = []; this.attributes = {}; this.classList = { add: value => { this.className = (this.className || '') + ' ' + value; } }; this.events = {}; this._text = ''; } set textContent(value) { this._text = String(value); this.children = []; } get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); } append(...items) { items.forEach(item => this.appendChild(item)); } appendChild(item) { this.children.push(item); return item; } replaceChildren(...items) { this.children = []; this.append(...items); } setAttribute(key, value) { this.attributes[key] = String(value); } addEventListener(key, fn) { this.events[key] = fn; } focus() { this.ownerDocument.activeElement = this; } click() { this.events.click?.(); } }
function createApi(withComponents = false) { const document = { createElement: tag => new Element(tag, document) }; const window = {}; const context = { document, window, globalThis: window, SubHubI18n: { getLang: () => 'zh' } }; if (withComponents) runInNewContext(componentSource, context); runInNewContext(source, context); return { api: window.SubHubImportPreviewV2, document }; }
const flatten = node => node.textContent;
test('normalize bounds fields, flags partial API item lists and does not invent rename or removal data', () => { const { api } = createApi(); const value = api.normalize({ kind: 'x', count: 132, new_count: 132, dup_count: 0, errors: ['bad', '<img>'], items: [{ name: '<x>', type: 'vless', server: 'safe.invalid', port: 443, dup: true }] }); assert.equal(value.countsKnown, true); assert.equal(value.truncated, true); assert.equal(value.items[0].name, '<x>'); assert.equal(value.items[0].duplicate, true); assert.equal('renamed' in value, false); assert.equal('removed' in value, false); });
test('inconsistent parsed, new, and duplicate totals remain unknown', () => { const { api } = createApi(); const value = api.normalize({ count: 3, new_count: 1, dup_count: 1, items: [] }); assert.equal(value.countsKnown, false); });
test('render uses text nodes, reports unknown counts, protocol sample and filters duplicates', () => { const { api, document } = createApi(); const parent = new Element('main', document); const view = api.render(parent, { count: null, errors: ['<img onerror=x>'], items: [{ name: '<script>', type: 'vless', server: 'safe.invalid', port: 443, dup: true }, { name: 'new', type: 'ss', server: 'new.invalid', port: 8443, dup: false }] }); assert.match(flatten(parent), /计数缺失或新增与重复之和不一致/); assert.match(flatten(parent), /已列跳过原因/); assert.match(flatten(parent), /不是跳过总数/); assert.match(flatten(parent), /协议构成（仅当前最多 60 项预览）/); assert.match(flatten(parent), /vless: 1/); assert.match(flatten(parent), /<script>/); assert.equal(parent.querySelector, undefined); view.setFilter('duplicate'); assert.match(flatten(view.list), /<script>/); assert.doesNotMatch(flatten(view.list), /new/); });
test('invalid payload is inert', () => { const { api, document } = createApi(); const parent = new Element('main', document); assert.equal(api.render(parent, null), null); assert.equal(parent.children.length, 0); });
test('render reuses the shared bounded metric components when available', () => { const { api, document } = createApi(true); const parent = new Element('main', document); api.render(parent, { count: 1, new_count: 1, dup_count: 0, errors: [], items: [] }); const metrics = parent.children.find(child => child.className === 'panel-ui-metrics'); assert.ok(metrics); assert.equal(metrics.children.length, 4); assert.match(flatten(metrics), /不是跳过总数/); });
test('server addresses are hidden by default and revealed only by explicit accessible toggle', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 1, new_count: 1, dup_count: 0, items: [{ name: 'edge', type: 'vless', server: 'private.example', port: 443 }] });
  assert.doesNotMatch(flatten(view.list), /private\.example/);
  const toggle = parent.children.flatMap(node => node.children).find(child => child.textContent.includes('服务器地址'));
  assert.equal(toggle.attributes['aria-pressed'], 'false');
  toggle.click();
  assert.equal(toggle.attributes['aria-pressed'], 'true');
  assert.match(flatten(view.list), /private\.example:443/);
  toggle.click();
  assert.doesNotMatch(flatten(view.list), /private\.example/);
});
test('revealed IPv6 endpoints bracket the host before appending the port', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 1, items: [{ name: 'ipv6', type: 'vless', server: '2001:db8::7', port: 443 }] });
  const toggle = parent.children.flatMap(node => node.children).find(child => child.className?.includes('address-toggle'));
  toggle.click();
  assert.match(flatten(view.list), /\[2001:db8::7\]:443/);
});
test('local name and protocol search composes with status filters without changing import scope', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 3, new_count: 2, dup_count: 1, items: [
    { name: 'Tokyo edge', type: 'vless', server: 'one.invalid', port: 443, dup: true },
    { name: 'Osaka exit', type: 'ss', server: 'two.invalid', port: 8443 },
    { name: 'Kyoto relay', type: 'vless', server: 'three.invalid', port: 443 },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const count = parent.children.find(child => child.className === 'import-preview-v2-result-count');
  assert.equal(view.list.attributes.role, 'list');
  assert.equal(view.list.attributes['aria-label'], '预览节点列表');
  assert.ok(view.list.children.every(row => row.attributes.role === 'listitem'));
  assert.equal(view.list.attributes['aria-live'], undefined);
  assert.equal(count.attributes.role, 'status');
  assert.equal(search.type, 'search');
  assert.equal(search.maxLength, 80);
  assert.equal(search.attributes['aria-label'], '按名称、协议或地区查找预览节点');
  const filterButtons = controls.children.filter(child => child.tagName === 'button' && child.className === 'btn btn-ghost');
  assert.deepEqual(filterButtons.map(button => button.textContent), ['全部 (3)', '新增 (2)', '重复 (1)']);
  assert.equal(filterButtons[2].textContent, '重复 (1)');
  search.value = 'VLESS'; search.events.input();
  assert.match(flatten(view.list), /Tokyo edge/); assert.match(flatten(view.list), /Kyoto relay/);
  assert.doesNotMatch(flatten(view.list), /Osaka exit/);
  assert.match(count.textContent, /显示 2 \/ 3 个预览节点/);
  assert.match(count.textContent, /筛选不改变导入范围/);
  controls.children.find(child => child.textContent.startsWith('重复')).click();
  assert.match(flatten(view.list), /Tokyo edge/); assert.doesNotMatch(flatten(view.list), /Kyoto relay/);
  assert.match(count.textContent, /显示 1 \/ 3 个预览节点/);
  search.value = 'Osaka'; search.events.input();
  assert.match(flatten(view.list), /当前筛选没有可展示的节点/);
  assert.equal(view.list.attributes.role, 'group');
  assert.equal(view.list.children[0].attributes.role, undefined);
  assert.match(count.textContent, /显示 0 \/ 3 个预览节点/);
});
test('local import preview search includes normalized region without revealing hidden addresses', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [
    { name: 'edge-a', type: 'vless', country: 'JP', server: 'secret-a.invalid', port: 443 },
    { name: 'edge-b', type: 'ss', country: 'US', server: 'secret-b.invalid', port: 443 },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  search.value = 'jp'; search.events.input();
  assert.match(flatten(view.list), /edge-a/);
  assert.doesNotMatch(flatten(view.list), /edge-b|secret-a/);
});
test('unordered preview keywords must all match the same name, protocol and region sample', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 4, items: [
    { name: 'Tokyo edge', type: 'vless', country: 'JP', server: 'private.invalid', port: 8443, dup: true },
    { name: 'Tokyo exit', type: 'ss', country: 'JP' },
    { name: 'Tokyo relay', type: 'vless', country: 'US' },
    { name: 'Osaka exit', type: 'vless', country: 'JP' },
  ] }, { language: 'en' });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children).find(child => child.tagName === 'input');
  assert.match(search.placeholder, /keywords/);
  search.value = ' JP  \t tokYo　VLESS '; search.events.input();
  assert.equal(view.list.children.length, 1);
  assert.match(view.list.textContent, /Tokyo edge/);
  assert.doesNotMatch(view.list.textContent, /private/);
  view.setFilter('new');
  assert.match(view.list.textContent, /No nodes match/);
  view.setFilter('duplicate');
  controls.children.find(child => child.className?.includes('address-toggle')).click();
  assert.match(view.list.textContent, /private.invalid:8443/);
  for (const term of ['private.invalid', '8443']) {
    search.value = 'Tokyo ' + term; search.events.input();
    assert.match(view.list.textContent, /No nodes match/);
  }
});

test('preview search waits for IME commit without consuming Escape or repeating the redraw', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [{ name: '东京' }, { name: '大阪' }] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children).find(child => child.tagName === 'input');
  const initial = view.list.children[0];
  search.events.compositionstart();
  search.value = 'dong'; search.events.input();
  search.events.keydown({ key: 'Escape', preventDefault() { assert.fail('IME owns Escape'); } });
  assert.equal(search.value, 'dong');
  assert.equal(view.list.children[0], initial);
  search.value = '东京'; search.events.compositionend();
  assert.equal(view.list.children.length, 1);
  const committed = view.list.children[0];
  assert.match(committed.textContent, /东京/);
  search.events.input();
  assert.equal(view.list.children[0], committed);
});

test('Escape clears import preview search while preserving the selected status filter', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [
    { name: 'edge-a', type: 'ss', dup: true },
    { name: 'edge-b', type: 'vless' },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const duplicate = controls.children.find(child => child.textContent.startsWith('重复'));
  duplicate.click(); search.focus(); search.value = 'missing'; search.events.input();
  assert.match(view.list.textContent, /当前筛选没有可展示/);
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    search.events.keydown({ key: 'Escape', ...composing, preventDefault() { assert.fail('IME owns Escape'); } });
    assert.equal(search.value, 'missing');
  }
  let prevented = 0, stopped = 0;
  search.events.keydown({ key: 'Escape', preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(search.value, ''); assert.equal(document.activeElement, search);
  assert.equal(prevented, 1); assert.equal(stopped, 1);
  assert.equal(view.list.attributes.role, 'list');
  assert.equal(view.list.children[0].attributes.role, 'listitem');
  assert.match(view.list.textContent, /edge-a/); assert.doesNotMatch(view.list.textContent, /edge-b/);
  search.events.keydown({ key: 'Escape', preventDefault() { assert.fail('empty search should not consume Escape'); } });
});
test('local search never searches or reveals server-address data', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 1, new_count: 1, dup_count: 0, items: [{ name: 'edge', type: 'vless', server: 'private.example', port: 443 }] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const addressToggle = controls.children.find(child => child.className?.includes('import-preview-v2-address-toggle'));
  search.value = 'private.example'; search.events.input();
  assert.match(flatten(view.list), /没有可展示/);
  assert.equal(addressToggle.attributes['aria-pressed'], 'false');
  search.value = 'edge'; search.events.input();
  assert.match(flatten(view.list), /edge/);
  assert.doesNotMatch(flatten(view.list), /private\.example/);
  addressToggle.click();
  assert.match(flatten(view.list), /private\.example/);
});
test('stale preview controls and destroy cannot alter a later render', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const oldView = api.render(parent, { count: 1, items: [{ name: 'old', type: 'ss', dup: true }] });
  const oldControls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const oldSearch = oldControls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const newView = api.render(parent, { count: 1, items: [{ name: 'current', type: 'vless' }] });
  oldView.setFilter('duplicate'); oldSearch.value = 'old'; oldSearch.events.input(); oldView.destroy();
  assert.match(flatten(newView.list), /current/);
  assert.equal(parent.children.find(child => child.className === 'import-preview-v2-result-count').textContent, '显示 1 / 1 个预览节点；筛选不改变导入范围。');
  newView.destroy();
  oldSearch.events.input();
  assert.equal(parent.children.length, 0);
});

test('reset recovers an empty filtered preview, hides addresses and returns focus to search', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { count: 2, items: [
    { name: 'edge-a', type: 'ss', server: 'secret.invalid', dup: true },
    { name: 'edge-b', type: 'vless' },
  ] };
  const view = api.render(parent, payload);
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const toggle = controls.children.find(child => child.className?.includes('address-toggle'));
  const reset = controls.children.find(child => child.className?.includes('preview-v2-reset'));
  toggle.click(); view.setFilter('duplicate'); search.value = 'missing'; search.events.input();
  assert.match(view.list.textContent, /没有可展示/);
  reset.click();
  assert.equal(search.value, ''); assert.equal(toggle.attributes['aria-pressed'], 'false');
  assert.equal(document.activeElement, search);
  assert.match(view.list.textContent, /edge-a/); assert.match(view.list.textContent, /edge-b/);
  assert.doesNotMatch(view.list.textContent, /secret\.invalid/);
  const filters = controls.children.filter(child => child.className === 'btn btn-ghost');
  assert.deepEqual(filters.map(button => button.attributes['aria-pressed']), ['true', 'false', 'false']);
  const next = api.render(parent, { count: 1, items: [{ name: 'replacement', type: 'ss' }] });
  reset.click();
  assert.match(next.list.textContent, /replacement/);
  assert.doesNotMatch(next.list.textContent, /edge-a/);
});
