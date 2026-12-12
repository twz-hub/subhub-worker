import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../static/import-preview-v2.js', import.meta.url), 'utf8');
const componentSource = readFileSync(new URL('../static/panel-components.js', import.meta.url), 'utf8');
class Element { constructor(tag, document) { this.tagName = tag; this.ownerDocument = document; this.children = []; this.attributes = {}; this.classList = { add: value => { this.className = (this.className || '') + ' ' + value; } }; this.events = {}; this._text = ''; } set textContent(value) { this._text = String(value); this.children = []; } get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); } append(...items) { items.forEach(item => this.appendChild(item)); } appendChild(item) { this.children.push(item); return item; } replaceChildren(...items) { this.children = []; this.append(...items); } setAttribute(key, value) { this.attributes[key] = String(value); } addEventListener(key, fn) { this.events[key] = fn; } click() { this.events.click?.(); } }
function createApi(withComponents = false) { const document = { createElement: tag => new Element(tag, document) }; const window = {}; const context = { document, window, globalThis: window, SubHubI18n: { getLang: () => 'zh' } }; if (withComponents) runInNewContext(componentSource, context); runInNewContext(source, context); return { api: window.SubHubImportPreviewV2, document }; }
const flatten = node => node.textContent;
test('normalize bounds fields, flags partial API item lists and does not invent rename or removal data', () => { const { api } = createApi(); const value = api.normalize({ kind: 'x', count: 132, new_count: 132, dup_count: 0, errors: ['bad', '<img>'], items: [{ name: '<x>', type: 'vless', server: 'safe.invalid', port: 443, dup: true }] }); assert.equal(value.countsKnown, true); assert.equal(value.truncated, true); assert.equal(value.items[0].name, '<x>'); assert.equal(value.items[0].duplicate, true); assert.equal('renamed' in value, false); assert.equal('removed' in value, false); });
test('render uses text nodes, reports unknown counts, protocol sample and filters duplicates', () => { const { api, document } = createApi(); const parent = new Element('main', document); const view = api.render(parent, { count: null, errors: ['<img onerror=x>'], items: [{ name: '<script>', type: 'vless', server: 'safe.invalid', port: 443, dup: true }, { name: 'new', type: 'ss', server: 'new.invalid', port: 8443, dup: false }] }); assert.match(flatten(parent), /部分计数未由接口提供/); assert.match(flatten(parent), /已列跳过原因/); assert.match(flatten(parent), /不是跳过总数/); assert.match(flatten(parent), /协议构成（仅当前最多 60 项预览）/); assert.match(flatten(parent), /vless: 1/); assert.match(flatten(parent), /<script>/); assert.equal(parent.querySelector, undefined); view.setFilter('duplicate'); assert.match(flatten(view.list), /<script>/); assert.doesNotMatch(flatten(view.list), /new/); });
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
