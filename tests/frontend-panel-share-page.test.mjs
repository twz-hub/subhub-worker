import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-share-page.js', import.meta.url), 'utf8');

class Element {
  constructor(tag, document) { this.tagName = tag; this.document = document; this.children = []; this.events = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.disabled = false; this.checked = false; this.type = ''; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
  querySelector(selector) { return this.children.flatMap(child => [child, ...(child.children || [])]).find(child => selector === 'input[type="checkbox"]' && child.tagName === 'input' && child.type === 'checkbox') || null; }
  focus() { this.document.activeElement = this; this.focused = true; }
  remove() { this.removed = true; }
}

function fixture(options = {}) {
  const document = { activeElement: null, createElement: tag => new Element(tag, document) };
  const context = { document, SubHubI18n: { getLang: () => options.getLanguage?.() || options.language || 'zh-CN' } };
  context.window = context;
  runInNewContext(source, context);
  const api = context.SubHubPanelSharePage;
  let authorized = true, epoch = 1;
  let subs = options.subs || [{ name: 'SENSITIVE', url: 'https://secret/token', token: 'BEARER', node_count: 4, traffic: { total: 100, upload: 2, download: 3 } }];
  let reads = 0;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => { reads++; return subs; }, copyText: options.copyText || (async () => true) });
  const root = api.mount(new Element('main'));
  return { api, root, document, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; }, setSubs: value => { subs = value; }, reads: () => reads };
}

test('share preview uses anonymous bounded aggregates and hides quota by default', () => {
  const view = fixture();
  const content = view.root.children[1], label = content.children[1], toggle = label.children[0];
  assert.equal(toggle.checked, false);
  const [generate, copy] = content.children[2].children;
  assert.equal(copy.disabled, true);
  generate.events.click();
  const preview = content.children[3].textContent;
  assert.match(preview, /不是订阅链接/);
  assert.match(preview, /已加载来源：1|Loaded sources: 1/);
  assert.match(preview, /流量快照已隐藏|Traffic snapshots are hidden/);
  assert.doesNotMatch(preview, /SENSITIVE|BEARER|https|token|2\/100/);
});

test('quota inclusion requires explicit opt-in and only complete integer fields are shown', () => {
  const view = fixture({ subs: [{ node_count: 0, traffic: { total: 100, upload: 80, download: 40 } }, { node_count: 3, traffic: { total: 100, upload: 1.5, download: 2 } }] });
  const content = view.root.children[1], toggle = content.children[1].children[0];
  toggle.checked = true; toggle.events.change();
  const [generate] = content.children[2].children;
  generate.events.click();
  const preview = content.children[3].textContent;
  assert.match(preview, /120\/100/);
  assert.match(preview, /未知|Unknown/);
  assert.match(preview, /不是订阅链接/);
  assert.equal(view.api.aggregate(Array.from({ length: 101 }, () => ({ node_count: 1 }))).length, 100);
});

test('language updates the title and changing quota inclusion restores checkbox focus', () => {
  let language = 'zh-CN';
  const view = fixture({ getLanguage: () => language });
  const content = view.root.children[1], toggle = content.children[1].children[0];
  language = 'en';
  view.api.update();
  assert.match(view.root.children[0].textContent, /Subscription share summary page/);
  const newToggle = view.root.children[1].children[1].children[0];
  newToggle.checked = true;
  newToggle.events.change();
  assert.equal(view.document.activeElement?.type, 'checkbox');
});

test('copy requires preview, reports failures and never copies stale session data', async () => {
  const attempted = [];
  const view = fixture({ copyText: async value => { attempted.push(value); return false; } });
  const content = view.root.children[1];
  const [generate, copy] = content.children[2].children;
  await copy.events.click(); assert.equal(attempted.length, 0);
  generate.events.click(); await copy.events.click();
  assert.equal(attempted.length, 1);
  assert.match(view.root.children[2].textContent, /手动复制|manually/);
  view.setAuth(false); view.api.update(); assert.equal(view.root.hidden, true);
});

test('late copy completion cannot cross a session and no data is persisted', async () => {
  let resolve;
  const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
  const content = view.root.children[1];
  content.children[2].children[0].events.click();
  const pending = content.children[2].children[1].events.click();
  view.setEpoch(2); view.api.clear(); resolve(true); await pending;
  assert.equal(view.root.hidden, true);
  assert.equal(view.reads(), 1);
  assert.doesNotMatch(source, /localStorage|sessionStorage|fetch\s*\(/);
});

test('pending copy locks regeneration and privacy changes until the captured summary settles', async () => {
  let resolve;
  const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
  const content = view.root.children[1], toggle = content.children[1].children[0];
  const [generate, copy] = content.children[2].children;
  generate.events.click();
  const captured = content.children[3].textContent;
  const pending = copy.events.click();
  assert.equal(generate.disabled, true);
  assert.equal(toggle.disabled, true);
  assert.equal(copy.disabled, true);
  generate.events.click();
  assert.equal(content.children[3].textContent, captured);
  resolve(false); await pending;
  assert.equal(generate.disabled, false);
  assert.equal(toggle.disabled, false);
  assert.equal(copy.disabled, false);
  assert.match(view.root.children[2].textContent, /手动复制|manually/);
});
