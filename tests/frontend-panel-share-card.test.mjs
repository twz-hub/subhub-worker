import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function fixture(copyText = async () => true) {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.textContent = ''; }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute() {}
    addEventListener(name, callback) { this.events[name] = callback; }
    remove() {}
  }
  const context = { document: { createElement: tag => new Element(tag) } };
  runInNewContext(readFileSync(new URL('../static/panel-share-card.js', import.meta.url), 'utf8'), context);
  const api = context.SubHubPanelShareCard;
  let authorized = true, epoch = 1;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => [{ name: 'SECRET', url: 'https://secret/token', token: 'BEARER', node_count: 4, traffic: { total: 100, upload: 2, download: 3 } }], copyText });
  const root = api.mount(new Element('main'));
  return { api, root, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; } };
}

test('summary aggregation contains only safe anonymous counts and complete quota bytes', () => {
  const { api } = fixture();
  const rows = api.aggregate([{ id: 'secret', name: 'secret', node_count: -1, traffic: { total: 100, upload: 1, download: null } }, { node_count: 0, traffic: { total: 100, upload: 80, download: 40 } }]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ number: 1, nodes: null, total: null, used: null }, { number: 2, nodes: 0, total: 100, used: 120 }]);
  assert.equal(api.aggregate(Array.from({ length: 101 }, () => ({}))).length, 100);
});

test('copy is explicit after preview and excludes link, name and credential data', async () => {
  const calls = [], view = fixture(async value => { calls.push(value); return true; });
  const actions = view.root.children[1].children[1], [generate, copy] = actions.children;
  assert.equal(copy.disabled, true); assert.equal(calls.length, 0);
  generate.events.click(); assert.equal(copy.disabled, false);
  await copy.events.click(); assert.equal(calls.length, 1);
  assert.match(calls[0], /不是订阅链接/); assert.match(calls[0], /5\/100/);
  assert.doesNotMatch(calls[0], /SECRET|BEARER|https|token/);
});

test('stale callbacks and clipboard completions cannot revive cleared data', async () => {
  let resolve;
  const view = fixture(() => new Promise(done => { resolve = done; }));
  const [generate, copy] = view.root.children[1].children[1].children;
  generate.events.click(); const pending = copy.events.click();
  view.api.clear(); resolve(true); await pending;
  assert.equal(view.root.hidden, true); assert.equal(view.root.children[1].children.length, 0);
  generate.events.click(); assert.equal(view.root.children[1].children.length, 0);
});

test('copy failure retains manual preview and authorization loss clears the card', async () => {
  const view = fixture(async () => false), body = view.root.children[1];
  const [generate, copy] = body.children[1].children;
  generate.events.click(); await copy.events.click();
  assert.match(view.root.children[2].textContent, /手动复制/);
  assert.match(body.children[2].textContent, /匿名摘要/);
  view.setAuth(false); view.api.update(); assert.equal(view.root.hidden, true);
});
