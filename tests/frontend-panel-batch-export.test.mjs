import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.hidden = false; this.text = ''; this.attributes = {}; this.dataset = {}; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.text = String(value); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, handler) { this.events[key] = handler; }
  focus() { this.document.activeElement = this; }
  remove() {}
}
function fixture(language = 'zh') {
  const document = { createElement: tag => { const element = new Element(tag); element.document = document; return element; } }, context = { document, SubHubI18n: { getLang: () => language } };
  runInNewContext(readFileSync(new URL('../static/panel-batch-export.js', import.meta.url), 'utf8'), context);
  let epoch = 1, authorized = true, selected = new Set(['a']), calls = [];
  const nodes = [{ id: 'a', name: 'Tokyo edge', type: 'vless', server: 'secret.invalid' }, { id: 'b', name: 'Osaka exit', type: 'ss', server: 'other.invalid' }];
  const api = context.SubHubPanelBatchExport;
  const dependencies = { authorized: () => authorized, epoch: () => epoch, getNodes: () => nodes, getSelected: () => selected, onExport: value => { calls.push(value); return true; } };
  api.bind(dependencies); const root = api.mount(document.createElement('main'));
  return { api, root, nodes, calls, dependencies, document, setEpoch(value) { epoch = value; }, setAuth(value) { authorized = value; }, setSelected(value) { selected = value; } };
}
test('selected export previews only loaded unique IDs and explicitly offers CSV inventory', async () => {
  const view = fixture('en'); view.setSelected(new Set(['a', 'missing']));
  assert.equal(view.api.preview('clash'), false); assert.equal(view.api.preview(), true);
  assert.match(view.root.textContent, /Clash, sing-box and Base64/);
  assert.match(view.root.textContent, /Connection secrets and subscription credentials are excluded/);
  assert.equal(view.calls.length, 0); assert.equal(await view.api.confirm(), true);
  assert.equal(view.calls[0].format, 'csv'); assert.deepEqual([...view.calls[0].ids], ['a']);
});
test('the fixed CSV format is informational and preview controls still export the selection', async () => {
  for (const language of ['zh', 'en']) {
    const view = fixture(language);
    const descendants = element => [element, ...element.children.flatMap(descendants)];
    assert.match(view.root.textContent, language === 'en' ? /Export format: CSV node inventory/ : /导出格式：CSV 节点清单/);
    assert.equal(descendants(view.root).some(element => element.tag === 'select' || element.dataset.exportAction === 'format'), false);
    const preview = view.root.children.find(child => child.dataset.exportAction === 'preview');
    preview.focus(); preview.events.click();
    assert.equal(view.document.activeElement.dataset.exportAction, 'confirm');
    view.document.activeElement.events.click();
    await Promise.resolve();
    assert.equal(view.calls.length, 1);
    assert.equal(view.calls[0].format, 'csv');
    assert.deepEqual([...view.calls[0].ids], ['a']);
  }
});
test('an empty selection has no meaningless format control and cannot preview an export', () => {
  const view = fixture();
  view.setSelected(new Set()); view.api.update();
  const descendants = element => [element, ...element.children.flatMap(descendants)];
  assert.equal(descendants(view.root).some(element => element.tag === 'select' || element.dataset.exportAction === 'format'), false);
  const preview = view.root.children.find(child => child.dataset.exportAction === 'preview');
  assert.equal(preview.disabled, true);
  preview.events.click();
  assert.equal(view.calls.length, 0);
  assert.equal(view.api.preview(), false);
});
test('selection changes and old detached controls cannot export a new scope', async () => {
  const view = fixture(); view.api.preview();
  const oldButton = view.root.children.find(child => child.tag === 'button');
  view.setSelected(new Set(['b'])); assert.equal(await view.api.confirm(), false); assert.equal(view.calls.length, 0);
  view.api.update(); oldButton.events.click(); assert.equal(view.calls.length, 0);
  assert.match(view.root.textContent, /选择已变化/);
});
test('confirmation previews a bounded set of selected names without exposing server addresses', () => {
  const view = fixture();
  view.api.preview();
  assert.match(view.root.textContent, /Tokyo edge/);
  assert.match(view.root.textContent, /服务器地址/);
  assert.doesNotMatch(view.root.textContent, /secret\.invalid/);
  view.setSelected(new Set(['a', 'b'])); view.api.update(); view.api.preview();
  assert.match(view.root.textContent, /Osaka exit/);
});
test('logout and stale asynchronous export never show success in another session', async () => {
  const view = fixture(); let resolve;
  view.dependencies.onExport = () => new Promise(done => { resolve = done; });
  view.api.preview(); const request = view.api.confirm(); view.setEpoch(2); view.api.update(); resolve(true);
  assert.equal(await request, false); assert.doesNotMatch(view.root.textContent, /已交给浏览器/);
  view.setAuth(false); view.api.update(); assert.equal(view.root.hidden, true); assert.equal(view.api.preview(), false);
});
test('pending export does not clear the preview after the selected scope changes', async () => {
  const view = fixture(); let resolve;
  view.dependencies.onExport = () => new Promise(done => { resolve = done; });
  view.api.preview();
  const request = view.api.confirm();
  view.setSelected(new Set(['b']));
  view.api.update();
  resolve(true);
  assert.equal(await request, false);
  assert.match(view.root.textContent, /选择已变化/);
  assert.doesNotMatch(view.root.textContent, /已交给浏览器/);
});
test('download failure is actionable and the same explicit preview can retry', async () => {
  const view = fixture(); let attempts = 0;
  view.dependencies.onExport = () => ++attempts > 1;
  view.api.preview(); assert.equal(await view.api.confirm(), false); assert.match(view.root.textContent, /下载权限/);
  assert.equal(await view.api.confirm(), true); assert.equal(attempts, 2);
});
test('confirmation controls from an earlier preview cannot confirm a later preview', async () => {
  const view = fixture(); view.api.preview();
  const previous = view.root.children.find(child => child.tag === 'button');
  view.api.preview(); previous.events.click();
  assert.equal(view.calls.length, 0);
  assert.equal(await view.api.confirm(), true);
});
test('empty and oversized inventories are bounded without requests or persistence', () => {
  const view = fixture(); view.setSelected(new Set()); assert.equal(view.api.preview(), false);
  assert.match(view.root.textContent, /5000/);
  view.nodes.splice(0, view.nodes.length, ...Array.from({ length: 5100 }, (_, index) => ({ id: 'n' + index, type: 'ss' })));
  view.setSelected(new Set(view.nodes.map(node => node.id))); view.api.update(); view.api.preview();
  assert.match(view.root.textContent, /CSV，5000/);
  const source = readFileSync(new URL('../static/panel-batch-export.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bfetch\(|localStorage|sessionStorage/);
});

test('keyboard focus follows preview and confirmation redraws', async () => {
  const view = fixture();
  const preview = view.root.children.find(child => child.dataset.exportAction === 'preview');
  preview.focus(); preview.events.click();
  assert.equal(view.document.activeElement.dataset.exportAction, 'confirm');
  await view.api.confirm();
  assert.equal(view.document.activeElement.dataset.exportAction, 'preview');
});
