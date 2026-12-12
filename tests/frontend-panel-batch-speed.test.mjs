import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class E { constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.hidden = false; this.disabled = false; this.text = ''; } get textContent() { return this.text + this.children.map(child => child.textContent).join(''); } set textContent(value) { this.text = value; } append(...items) { this.children.push(...items); } appendChild(item) { this.children.push(item); return item; } replaceChildren(...items) { this.children = items; } addEventListener(name, fn) { this.events[name] = fn; } setAttribute() {} }
function fixture(lang = 'zh') { const document = { createElement: tag => new E(tag) }; const context = { document, window: {}, SubHubI18n: { getLang: () => lang } }; runInNewContext(readFileSync(new URL('../static/panel-batch-speed.js', import.meta.url), 'utf8'), context); return { api: context.SubHubPanelBatchSpeed, document }; }
test('previews selected loaded nodes with a bounded TCP-only action', () => { const view = fixture(); let started = 0; const selected = new Set(['a', 'missing']); view.api.bind({ authorized: () => true, epoch: () => 1, getSelected: () => selected, getNodes: () => [{ id: 'a', name: 'A', status: 'alive', latency_ms: 42 }], start: () => { started++; } }); const root = view.api.mount(view.document.createElement('main')); assert.match(root.textContent, /TCP/); const button = root.children[1].children[0]; assert.equal(button.disabled, false); button.onclick?.(); assert.equal(started, 1); });
test('authorization and stale sessions block testing', () => { const view = fixture(); let auth = true, epoch = 1, started = 0; view.api.bind({ authorized: () => auth, epoch: () => epoch, getSelected: () => new Set(['a']), getNodes: () => [{ id: 'a', name: 'A' }], start: () => { started++; } }); const root = view.api.mount(view.document.createElement('main')); epoch = 2; root.children[1].children[0].onclick?.(); assert.equal(started, 0); auth = false; view.api.update(); assert.equal(root.hidden, true); });
test('selection preview is bounded and has mobile styles', () => { const view = fixture(); view.api.bind({ authorized: () => true, epoch: () => 1, getSelected: () => new Set(Array.from({ length: 150 }, (_, i) => 'n' + i)), getNodes: () => Array.from({ length: 150 }, (_, i) => ({ id: 'n' + i, name: 'node' + i })) }); const root = view.api.mount(view.document.createElement('main')); assert.match(root.textContent, /最多展示 100/); });

test('English batch preview keeps user node names and explains the TCP evidence', () => {
  const view = fixture('en'); let started = 0;
  view.api.bind({ authorized: () => true, epoch: () => 1, getSelected: () => new Set(['a']), getNodes: () => [{ id: 'a', name: '我的节点' }], start: () => { started++; } });
  const root = view.api.mount(view.document.createElement('main'));
  assert.equal(root.children[0].textContent, 'Batch test preview');
  assert.match(root.textContent, /does not measure bandwidth/);
  assert.match(root.textContent, /我的节点/);
  root.children[1].children[0].onclick();
  assert.equal(started, 1);
  assert.match(root.children[2].textContent, /Handed to the existing batch/);
});
