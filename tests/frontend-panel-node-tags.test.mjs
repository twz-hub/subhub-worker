import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-node-tags.js', import.meta.url), 'utf8');
function fixture(blocked = false) {
  class Element {
    children = []; events = {}; attributes = {}; value = ''; text = '';
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    replaceChildren() { this.children = []; this.text = ''; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, callback) { this.events[key] = callback; }
    focus() { document.activeElement = this; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  }
  const storage = new Map(), document = { createElement: tag => new Element(tag) };
  let user = 'one', epoch = 1, authorized = true, selected = ['n1', 'n2'], lang = 'zh';
  const nodes = [{ id: 'n1', name: 'secret-name', server: 'secret-server' }, { id: 'n2' }];
  const context = { document, SubHubI18n: { getLang: () => lang }, localStorage: {
    getItem(key) { if (blocked) throw Error('blocked'); return storage.get(key) || null; },
    setItem(key, value) { if (blocked) throw Error('blocked'); storage.set(key, value); },
  } };
  runInNewContext(source, context);
  const api = context.SubHubPanelNodeTags;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getUser: () => user, getNodes: () => nodes, getSelected: () => selected });
  const root = api.mount(new Element('div'));
  return { api, root, storage, changeUser(value) { user = value; epoch++; api.update(); },
    selected(value, refresh = true) { selected = value; if (refresh) api.update(); },
    logout() { authorized = false; epoch++; api.update(); }, english() { lang = 'en'; api.update(); } };
}
function descendants(node) { return [node, ...node.children.flatMap(descendants)]; }
test('node labels enforce bounded versioned identifier-only storage and label validation', () => {
  const { api } = fixture();
  assert.ok(api.normalize({ version: 1, entries: [['n1', ['工作', 'work']]] }));
  for (const entries of [[['n1', ['https://x']]], [['n1', ['bad\n']]], [['n1', ['a', 'a']]], [['n1', Array(9).fill('a')]], [['bad/id', ['a']]], [['n1', ['a']], ['n1', ['b']]]]) assert.equal(api.normalize({ version: 1, entries }), null);
  assert.equal(api.normalize({ version: 1, entries: [], extra: 1 }), null);
  assert.equal(api.normalize({ version: 1, entries: Array(5001).fill(['n1', ['a']]) }), null);
  assert.equal(api.preview('add', 'a'.repeat(25)), false);
});
test('batch labels require preview and explicit confirm, save no endpoints, and remove cleanly', () => {
  const view = fixture();
  assert.equal(view.api.commit(), false);
  assert.equal(view.api.preview('add', '工作'), true);
  assert.equal(view.storage.size, 0);
  assert.match(view.root.textContent, /将更改 2/);
  assert.equal(view.api.commit(), true);
  const saved = view.storage.get('subhub_node_tags_v1:one');
  assert.doesNotMatch(saved, /secret|server|name/);
  assert.deepEqual(JSON.parse(saved), { version: 1, entries: [['n1', ['工作']], ['n2', ['工作']]] });
  view.selected(['n1']); view.api.preview('remove', '工作'); view.api.commit();
  assert.deepEqual(JSON.parse(view.storage.get('subhub_node_tags_v1:one')).entries, [['n2', ['工作']]]);
});
test('account switch, selection change, redraw and logout invalidate stale confirmations', () => {
  const view = fixture();
  view.api.preview('add', 'work');
  const stale = descendants(view.root).find(node => node.tagFocusKey === 'confirm');
  view.changeUser('two'); stale.events.click(); assert.equal(view.storage.size, 0);
  view.api.preview('add', 'work'); view.selected(['n1'], false);
  assert.equal(view.api.commit(), false);
  view.api.preview('add', 'work'); view.api.update(); assert.equal(view.api.commit(), false);
  view.api.preview('add', 'work'); view.api.commit();
  assert.ok(view.storage.has('subhub_node_tags_v1:two'));
  view.changeUser('one'); assert.doesNotMatch(view.root.textContent, /work/);
  view.api.preview('add', 'work'); view.logout(); assert.equal(view.api.commit(), false);
  assert.equal(view.root.hidden, true); assert.equal(view.root.textContent.includes('work'), false);
});
test('capacity is reported, blocked storage remains actionable, English and native controls work', () => {
  const view = fixture(true);
  for (let index = 0; index < 8; index++) { view.api.preview('add', 'tag' + index); view.api.commit(); }
  view.api.preview('add', 'overflow'); assert.match(view.root.textContent, /超出容量跳过 2/);
  assert.match(view.root.textContent, /存储不可用/);
  view.english(); assert.match(view.root.textContent, /Browser storage unavailable/);
  assert.match(view.root.textContent, /Batch local labels/);
  assert.doesNotMatch(view.root.textContent, /批量本地标签/);
  const input = descendants(view.root).find(node => node.tag === 'input');
  assert.equal(input.maxLength, 24);
  input.value = 'new'; input.events.input();
  const add = descendants(view.root).find(node => node.tagFocusKey === 'add');
  assert.equal(add.type, 'button'); add.events.click(); assert.match(view.root.textContent, /skipped due to limits 2/);
});

test('multiple labels update as a unit per node and reusable labels show selection counts', () => {
  const view = fixture();
  const control = key => descendants(view.root).find(node => node.tagFocusKey === key);
  const type = value => { const input = control('input'); input.value = value; input.events.input(); };
  view.selected(['n1']);
  for (let index = 0; index < 7; index++) { view.api.preview('add', 'tag' + index); view.api.commit(); }
  view.selected(['n1', 'n2']);
  type('alpha'); control('stage').events.click();
  type('beta'); control('add').events.click();
  assert.match(view.root.textContent, /将更改 1，超出容量跳过 1/);
  control('confirm').events.click();
  const saved = () => JSON.parse(view.storage.get('subhub_node_tags_v1:one')).entries;
  assert.equal(saved()[0][1].length, 7);
  assert.deepEqual(saved()[1], ['n2', ['alpha', 'beta']]);
  assert.match(control('reuse:alpha').textContent, /所选 1 \/ 全部 1/);
  control('reuse:alpha').events.click(); control('reuse:beta').events.click();
  control('remove').events.click();
  control('confirm').events.click();
  assert.equal(saved().length, 1);
});
