import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/node-detail.js', import.meta.url), 'utf8');
function fixture() {
  const document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) };
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.ownerDocument = document; this._text = ''; }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.append(child); return child; }
    replaceChildren(...children) { this._text = ''; this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, callback) { this.listeners[key] = callback; }
  }
  const window = {};
  runInNewContext(script, { window, document });
  return { api: window.SubHubNodeDetail, container: new Element('div') };
}
const descendants = root => [root, ...root.children.flatMap(descendants)];
const node = { id: 'n1', type: 'vless', server: 'safe.invalid', port: 443, source: 'https://secret.invalid/token', group: '', detail: { password: 'private-secret' }, history: [
  { t: '2026-01-01T00:00:00Z', ok: 1, ms: 50 }, { t: '2026-01-02T00:00:00Z', ok: 0 }, { t: '2026-01-03T00:00:00Z', ok: 1, ms: 30 },
] };

test('detail renders safe metadata and bounded health evidence without requests or provider identifiers', () => {
  const { api, container } = fixture();
  api.render(container, node);
  assert.match(container.textContent, /最近 3 条有效记录，2 次存活/);
  assert.doesNotMatch(container.textContent, /secret.invalid|private-secret/);
  const svg = descendants(container).find(item => item.tagName === 'svg');
  assert.equal(svg.attributes.role, 'img');
  assert.equal(descendants(svg).filter(item => item.tagName === 'circle').length, 3);
  const path = descendants(svg).find(item => item.tagName === 'path');
  assert.equal(path.attributes.d.match(/M/g).length, 2, 'failure breaks latency line');
  const many = Array.from({ length: 40 }, () => node.history[0]);
  assert.equal(descendants(api.buildHistorySvg(many)).filter(item => item.tagName === 'circle').length, 14);
});

test('empty and single history downgrade honestly and unsafe metadata remains text', () => {
  const { api, container } = fixture();
  api.render(container, { ...node, server: '<img onerror=alert(1)>', history: [{ ok: 0, reason: 'dns', t: '2026-01-01T00:00:00Z' }] });
  assert.match(container.textContent, /暂无有效测活历史/);
  assert.match(container.textContent, /<img onerror/);
  assert.equal(descendants(container).filter(item => item.tagName === 'img').length, 0);
  const svg = api.buildHistorySvg([node.history[0]]);
  assert.equal(descendants(svg).find(item => item.tagName === 'circle').attributes.cx, '280');
});

test('copy and sensitive previews are authorized and stale async copy cannot repaint a replacement node', async () => {
  const { api, container } = fixture();
  let finish;
  let allowed = true;
  const pending = new Promise(resolve => { finish = resolve; });
  api.render(container, node, { authorized: () => allowed, linkResult: 'vless://private@safe.invalid', copyText: () => pending });
  assert.match(container.textContent, /private-secret/);
  const button = descendants(container).find(item => item.tagName === 'button');
  const copy = button.listeners.click();
  api.clear(container);
  allowed = false;
  finish(); await copy;
  assert.equal(container.textContent, '');
  api.render(container, node, { authorized: false, linkResult: 'secret' });
  assert.doesNotMatch(container.textContent, /private-secret|vless:\/\//);
});

test('clipboard false is actionable failure and subscription ownership is anonymized', async () => {
  const { api, container } = fixture();
  api.render(container, { ...node, source: 'sub:private-provider-id' }, {
    authorized: true, linkResult: 'vless://private@safe.invalid', copyText: async () => false,
  });
  const button = descendants(container).find(item => item.tagName === 'button');
  await button.listeners.click();
  assert.match(container.textContent, /订阅来源/);
  assert.match(container.textContent, /复制未完成.*手动复制/);
  assert.doesNotMatch(container.textContent, /private-provider-id|分享链接已复制/);
});

test('detail quick actions are keyboard-native and stale endpoint copy cannot repaint a cleared drawer', async () => {
  const { api, container } = fixture();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const copied = [];
  api.render(container, node, { copyText: value => { copied.push(value); return pending; } });
  const actionGroup = descendants(container).find(item => item.attributes.role === 'group');
  assert.equal(actionGroup.attributes['aria-label'], '节点快捷操作');
  const actionButtons = descendants(actionGroup).filter(item => item.tagName === 'button');
  assert.equal(actionButtons.length, 2);
  const button = actionButtons[0];
  assert.equal(button.type, 'button');
  const details = descendants(container).find(item => item.tagName === 'details' && item.attributes['aria-label']);
  assert.ok(details, 'history has a native keyboard-operable disclosure');
  assert.equal(descendants(details).find(item => item.tagName === 'summary').textContent, '查看每次测活的时间与延迟');
  const pendingCopy = button.listeners.click();
  assert.deepEqual(copied, ['safe.invalid:443']);
  api.clear(container);
  finish();
  await pendingCopy;
  assert.equal(container.textContent, '');
});
