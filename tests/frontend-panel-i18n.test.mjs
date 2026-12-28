import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-i18n.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-i18n.css', import.meta.url), 'utf8');

function fixture(values = new Map(), blocked = false) {
  const nodes = [], listeners = new Map();
  const make = () => {
    const node = { children: [], attributes: {}, textContent: '', value: '', parentNode: null, events: {},
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      append(...children) { for (const child of children) this.appendChild(child); },
      getAttribute(name) { return this.attributes[name] ?? null; }, setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, handler) { this.events[name] = handler; },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); },
      matches() { return !!(this.attributes['data-i18n'] || this.attributes['data-i18n-attr']); }, querySelectorAll() { return []; },
    }; nodes.push(node); return node;
  };
  const document = { documentElement: {}, createElement: make, querySelectorAll: () => nodes.filter(node => node.matches()) };
  const changes = [];
  const window = { addEventListener: (name, handler) => listeners.set(name, handler) };
  const localStorage = {
    getItem(key) { if (blocked) throw new Error('blocked'); return values.get(key); },
    setItem(key, value) { if (blocked) throw new Error('blocked'); values.set(key, value); },
  };
  runInNewContext(script, { window, document, localStorage });
  const api = window.SubHubI18n;
  api.bind({ onChange: value => changes.push(value) });
  const parent = make(); const root = api.mount(parent);
  return { api, make, document, nodes, listeners, changes, values, parent, root, localStorage };
}

test('Chinese is the default, dictionaries have matching keys and language persists without account data', () => {
  const view = fixture();
  assert.equal(view.api.getLang(), 'zh-CN'); assert.equal(view.document.documentElement.lang, 'zh-CN');
  assert.deepEqual(Object.keys(view.api.dict.en).sort(), Object.keys(view.api.dict['zh-CN']).sort());
  view.api.toggleLang(); assert.equal(view.api.t('nav.nodes'), 'Nodes');
  assert.equal(view.values.get('subhub_lang'), 'en'); assert.equal(view.document.documentElement.lang, 'en');
  assert.deepEqual([...view.values.keys()], ['subhub_lang']);
  assert.equal(fixture(view.values).api.getLang(), 'en');
  assert.equal(view.api.setLang('constructor'), false);
});

test('translation and DOM application interpolate safely and restrict translated attributes', () => {
  const view = fixture(); view.api.setLang('en');
  assert.equal(view.api.t('nodes.details', { name: '<img onerror=alert(1)>' }), 'View node details: <img onerror=alert(1)>');
  assert.equal(view.api.t('nodes.selectedCount', { count: 0 }), '0 nodes selected');
  assert.equal(view.api.t('missing.key', {}, 'Fallback'), 'Fallback');
  assert.equal(view.api.t('toString'), 'toString');
  const node = view.make(); node.setAttribute('data-i18n', 'nodes.title');
  node.setAttribute('data-i18n-attr', 'aria-label:nodes.search;placeholder:nodes.searchPlaceholder;onclick:nav.nodes;href:nav.nodes');
  view.api.apply(node);
  assert.equal(node.textContent, 'Node workspace');
  assert.equal(node.attributes['aria-label'], 'Search nodes');
  assert.equal(node.attributes.placeholder, 'Name, address, region or group');
  assert.equal(node.attributes.onclick, undefined); assert.equal(node.attributes.href, undefined);
  const unknown = view.make(); unknown.textContent = 'Preserve'; unknown.setAttribute('data-i18n', 'unknown');
  view.api.apply(unknown); assert.equal(unknown.textContent, 'Preserve');
});

test('storage failure keeps in-page switching usable and external language resets synchronize', () => {
  const unavailable = fixture(new Map(), true); unavailable.api.setLang('en');
  assert.equal(unavailable.api.getLang(), 'en'); assert.match(unavailable.root.children[2].textContent, /cannot save/);
  const view = fixture(new Map([['subhub_lang', 'en']]));
  view.values.set('subhub_lang', 'zh-CN'); view.listeners.get('storage')({ key: 'subhub_lang', storageArea: view.localStorage });
  assert.equal(view.api.getLang(), 'zh-CN'); assert.deepEqual(view.changes, ['zh-CN']);
  view.values.clear(); view.listeners.get('storage')({ key: null, storageArea: view.localStorage }); assert.equal(view.api.getLang(), 'zh-CN');
});

test('language controls can remount, have live feedback and preserve touch focus affordances', () => {
  const view = fixture(); view.api.mount(view.parent); assert.equal(view.parent.children.length, 1);
  assert.equal(view.root.children[2].attributes['aria-live'], 'polite');
  assert.match(css, /select \{ min-height: 44px/); assert.match(css, /focus-visible.*outline: 3px/);
});
