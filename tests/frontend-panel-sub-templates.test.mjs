import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-sub-templates.js', import.meta.url), 'utf8');
class Element {
  constructor(tag, document) { this.tag = tag; this.document = document; this.children = []; this.events = {}; this.dataset = {}; this.attributes = {}; this.text = ''; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.text = String(value); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, handler) { this.events[key] = handler; }
  focus() { this.document.activeElement = this; }
  remove() {}
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
function fixture() {
  let epoch = 1, authorized = true, language = 'zh-CN'; const calls = [];
  const document = { createElement: tag => new Element(tag, document) };
  const context = { document, SubHubI18n: { getLang: () => language } };
  runInNewContext(source, context);
  const api = context.SubHubPanelSubTemplates;
  const dependencies = { authorized: () => authorized, epoch: () => epoch, onChoose(value) { calls.push(value); return true; } };
  api.bind(dependencies); const root = api.mount(document.createElement('main'));
  return { api, root, document, dependencies, calls, setEpoch(value) { epoch = value; }, setAuth(value) { authorized = value; }, setLang(value) { language = value; } };
}
test('templates preview exact existing format choices without generating configuration', () => {
  const view = fixture();
  assert.equal(view.api.choose(), false); assert.equal(view.api.preview('unexpected'), false);
  for (const format of ['clash', 'singbox', 'base64']) {
    assert.equal(view.api.preview(format), true); assert.equal(view.calls.length, ['clash', 'singbox', 'base64'].indexOf(format));
    assert.match(view.root.textContent, /不是节点列表的选中范围/); assert.match(view.root.textContent, /凭证/);
    assert.equal(view.api.choose(), true); assert.equal(view.calls.at(-1).format, format);
    assert.deepEqual(Object.keys(view.calls.at(-1)), ['format']);
  }
  assert.doesNotMatch(source, /\bfetch\(|localStorage|sessionStorage|\/api\/|https?:\/\//);
});
test('stale controls and preview cannot navigate across session changes', () => {
  const view = fixture(); view.api.preview('clash');
  const oldConfirm = descendants(view.root).find(element => element.dataset.templateAction === 'confirm');
  view.setEpoch(2); assert.equal(view.api.choose(), false); view.api.update(); oldConfirm.events.click();
  assert.equal(view.calls.length, 0); assert.equal(view.api.choose(), false);
  view.setAuth(false); view.api.update(); assert.equal(view.root.hidden, true); assert.equal(view.api.preview('clash'), false);
});
test('preview focus and language updates preserve the active control', () => {
  const view = fixture(); view.api.preview('singbox');
  assert.equal(view.document.activeElement.dataset.templateAction, 'confirm');
  view.setLang('en'); view.api.update();
  assert.match(view.root.textContent, /Subscription scenario templates/); assert.match(view.root.textContent, /full-inventory/);
  assert.equal(view.document.activeElement.dataset.templateAction, 'confirm');
  const oldConfirm = view.document.activeElement; view.api.preview('base64'); oldConfirm.events.click(); assert.equal(view.calls.length, 0);
});
test('navigation failure keeps the selected preview and actionable retry', () => {
  const view = fixture(); let attempts = 0; view.dependencies.onChoose = () => ++attempts > 1;
  view.api.preview('base64'); assert.equal(view.api.choose(), false); assert.match(view.root.textContent, /检查登录权限/);
  assert.equal(view.api.choose(), true); assert.match(view.root.textContent, /已打开现有订阅导出/);
  view.api.clear(); assert.equal(view.root.hidden, true); assert.equal(view.root.textContent, '');
});
test('successful navigation does not steal focus back from the destination', () => {
  const view = fixture(), destination = view.document.createElement('select');
  view.dependencies.onChoose = () => { destination.focus(); return true; };
  view.api.preview('clash'); assert.equal(view.api.choose(), true);
  assert.equal(view.document.activeElement, destination);
  view.dependencies.onChoose = () => { view.setEpoch(2); return true; };
  assert.equal(view.api.choose(), false);
});
