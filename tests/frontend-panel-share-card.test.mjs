import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function fixture(copyText = async () => true) {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.textContent = ''; this.attributes = {}; this.checked = false; this.disabled = false; }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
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
  const body = view.root.children[1], quota = body.children[1].children[0], actions = body.children[3], [generate, copy] = actions.children;
  assert.equal(quota.checked, false);
  assert.equal(quota.attributes['aria-describedby'], body.children[2].id);
  assert.equal(copy.disabled, true); assert.equal(calls.length, 0);
  assert.equal(body.children[4].tabIndex, -1);
  generate.events.click(); assert.equal(copy.disabled, false);
  assert.equal(body.children[4].tabIndex, 0);
  await copy.events.click(); assert.equal(calls.length, 1);
  assert.match(calls[0], /不是订阅链接/);
  assert.doesNotMatch(calls[0], /已用\/配额字节/);
  assert.doesNotMatch(calls[0], /SECRET|BEARER|https|token/);
  quota.checked = true; quota.events.change();
  assert.equal(copy.disabled, true);
  assert.equal(body.children[4].textContent, '');
  assert.equal(body.children[4].tabIndex, -1);
  generate.events.click();
  assert.equal(body.children[4].tabIndex, 0);
  assert.match(body.children[4].textContent, /已用\/配额字节/);
  assert.match(body.children[4].textContent, /5\/100/);
});

test('stale callbacks and clipboard completions cannot revive cleared data', async () => {
  let resolve;
  const view = fixture(() => new Promise(done => { resolve = done; }));
  const [generate, copy] = view.root.children[1].children[3].children;
  generate.events.click(); const pending = copy.events.click();
  view.api.clear(); resolve(true); await pending;
  assert.equal(view.root.hidden, true); assert.equal(view.root.children[1].children.length, 0);
  generate.events.click(); assert.equal(view.root.children[1].children.length, 0);
});

test('changing privacy scope or regenerating identical text retires pending clipboard feedback', async () => {
  for (const regenerate of [false, true]) {
    const requests = [];
    const view = fixture(() => new Promise(done => requests.push(done)));
    const body = view.root.children[1], quota = body.children[1].children[0], feedback = view.root.children[2];
    const [generate, copy] = body.children[3].children;
    generate.events.click();
    const first = copy.events.click();
    let second;
    if (regenerate) {
      generate.events.click();
      second = copy.events.click();
    } else {
      quota.checked = true; quota.events.change();
    }
    const expected = feedback.textContent;
    requests[0](regenerate); await first;
    assert.equal(feedback.textContent, expected);
    assert.equal(copy.disabled, true);
    if (regenerate) {
      requests[1](true); await second;
      assert.match(feedback.textContent, /已复制/);
      assert.equal(copy.disabled, false);
    }
  }
});

test('copy failure retains manual preview and authorization loss clears the card', async () => {
  const view = fixture(async () => false), body = view.root.children[1];
  const [generate, copy] = body.children[3].children;
  generate.events.click(); await copy.events.click();
  assert.match(view.root.children[2].textContent, /手动复制/);
  assert.match(body.children[4].textContent, /匿名摘要/);
  view.setAuth(false); view.api.update(); assert.equal(view.root.hidden, true);
});
