import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-share-page-v2.js', import.meta.url), 'utf8');

class Element {
  constructor(tag, document) { this.tagName = tag; this.document = document; this.children = []; this.events = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.disabled = false; this.checked = false; this.value = ''; this.type = ''; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
  focus() { this.document.activeElement = this; }
  remove() { this.removed = true; }
}

function fixture(options = {}) {
  const document = { activeElement: null, createElement: tag => new Element(tag, document) };
  const context = { document, SubHubI18n: { getLang: () => options.language || 'zh-CN' } };
  context.window = context;
  runInNewContext(source, context);
  let authorized = true, epoch = 1, subs = options.subs || [{ name: 'private', url: 'https://secret.invalid/token', node_count: 4, traffic: { total: 100, upload: 2, download: 3 } }];
  const copied = [];
  context.SubHubPanelSharePageV2.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => subs,
    copyText: options.copyText || (async value => { copied.push(value); return options.copyResult ?? true; }),
    downloadText: options.downloadText || (async () => true) });
  const root = context.SubHubPanelSharePageV2.mount(new Element('main', document));
  return { api: context.SubHubPanelSharePageV2, root, copied, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; } };
}

test('aggregate and text serialization are bounded and redact source identity', () => {
  const view = fixture();
  const data = view.api.aggregate([{ name: 'secret', url: 'https://secret.invalid', node_count: 3, traffic: { total: 10, upload: 2, download: 1 } }, ...Array.from({ length: 101 }, () => ({ node_count: 1 }))]);
  assert.equal(data.rows.length, 100);
  assert.equal(data.truncated, true);
  const output = view.api.serialize(data, 'text', true);
  assert.match(output, /匿名订阅快照|Anonymous subscription snapshot/);
  assert.match(output, /3\/10/);
  assert.doesNotMatch(output, /secret|https|token/);
});

test('json format is explicit anonymous metadata and quota is opt-in', () => {
  const view = fixture();
  const data = view.api.aggregate([{ node_count: 2, traffic: { total: 100, upload: 4, download: 5 } }]);
  const hidden = JSON.parse(view.api.serialize(data, 'json', false));
  assert.equal(hidden.quotaIncluded, false);
  assert.equal('quota' in hidden.sources[0], false);
  const shown = JSON.parse(view.api.serialize(data, 'json', true));
  assert.equal(shown.sources[0].quota.usedBytes, 9);
  assert.equal(shown.kind, 'anonymous_subscription_snapshot');
});

test('preview must be generated before copy and copy failure is actionable', async () => {
  const view = fixture({ copyResult: false });
  const content = view.root.children[0];
  const actions = content.children[3].children;
  await actions[1].events.click();
  assert.equal(view.copied.length, 0);
  actions[0].events.click();
  await actions[1].events.click();
  assert.equal(view.copied.length, 1);
  assert.match(view.root.children[1].textContent, /手动复制|manually/);
});

test('session changes hide the tool and do not leak stale copy completion', async () => {
  let resolve;
  const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
  const content = view.root.children[0];
  content.children[3].children[0].events.click();
  const pending = content.children[3].children[1].events.click();
  view.setAuth(false); view.api.update(); resolve(true); await pending;
  assert.equal(view.root.hidden, true);
});

test('source contains no network or persistent storage access', () => {
  assert.doesNotMatch(source, /fetch\s*\(|localStorage|sessionStorage|URL\s*\(/);
});
