import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/signed-links.js', import.meta.url), 'utf8');
const token = 'sk-' + 'a'.repeat(32), nonce = 'b'.repeat(32);
function fixture() {
  class Element {
    children = []; attributes = {}; events = {}; value = ''; hidden = false; disabled = false; text = ''; parentNode = null;
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    append(...children) { children.forEach(child => { child.parentNode = this; }); this.children.push(...children); }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    replaceChildren(...children) { this.children.forEach(child => { child.parentNode = null; }); this.children = children; this.text = ''; children.forEach(child => { child.parentNode = this; }); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key]; }
    addEventListener(key, handler) { this.events[key] = handler; }
    focus() {
      for (let parent = this.parentNode; parent; parent = parent.parentNode) if (parent.tag === 'details' && !parent.open) return;
      this.focused = true; if (this.document) this.document.activeElement = this;
    }
    remove() {}
  }
  let admin = true, epoch = 1, copy = async () => true;
  let tokens = [{ id: 'key-one', token, remark: '<phone>' }];
  const now = Date.now(), requests = [], timers = new Map();
  const response = { target: 'clash', nonce, expiresAt: Math.floor(now / 1000) * 1000 + 3600000,
    urlPath: '/sub/' + token + '?target=clash&sv=1&exp=' + (Math.floor(now / 1000) + 3600) + '&nonce=' + nonce + '&sig=' + 'c'.repeat(64) };
  let handler = async path => path.endsWith('/revoke') ? { revoked: true } : response;
  const window = { setTimeout(callback, delay) { timers.set(1, { callback, delay }); return 1; }, clearTimeout(key) { timers.delete(key); } };
  const forbidden = () => assert.fail('must not use storage or background requests');
  const document = { body: new Element('body'), createElement: tag => { const element = new Element(tag); element.document = document; return element; } };
  runInNewContext(source, { window, URL, location: { origin: 'https://panel.invalid' }, document, localStorage: { setItem: forbidden, getItem: forbidden }, fetch: forbidden });
  const api = window.SubHubSignedLinks;
  api.bind({ authorized: () => admin, epoch: () => epoch, getTokens: () => tokens,
    post: (path, body) => { requests.push({ path, body }); return handler(path, body); }, copyText: value => copy(value) });
  const root = api.mount(new Element('main'));
  const all = node => [node, ...node.children.flatMap(all)];
  return { api, root, requests, response, timers, all, document, controls: root.children[2], feedback: root.children[3],
    generate: () => root.children[2].children[3].events.click(),
    setTokens(value) { tokens = value; api.update(); },
    setHandler(value) { handler = value; }, setCopy(value) { copy = value; }, logout() { admin = false; epoch++; api.clear(); }, login() { admin = true; epoch++; api.update(); } };
}

test('issues only on explicit action, enforces fixed formats/expiry, retains credentials in current page only', async () => {
  const view = fixture();
  assert.equal(view.requests.length, 0);
  assert.match(view.root.textContent, /撤销签名不会撤销原密钥/);
  view.controls.children[2].children[1].value = '59';
  await view.generate(); assert.equal(view.requests.length, 0);
  view.controls.children[2].children[1].value = '3600';
  await view.generate();
  assert.equal(view.requests.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(view.requests[0].body)), { token, target: 'clash', ttlSeconds: 3600 });
  assert.match(view.root.textContent, /https:\/\/panel.invalid\/sub\/sk-/);
  assert.equal(view.timers.size, 1);
  view.logout(); assert.doesNotMatch(view.root.textContent, /sk-|sig=|本页签名链接 1/); assert.equal(view.root.hidden, true); assert.equal(view.timers.size, 0);
});

test('response validation prevents arbitrary paths, origins, format changes and contradictory signatures', () => {
  const view = fixture();
  assert.ok(view.api.normalize(view.response, token, 'clash'));
  for (const patch of [{ urlPath: 'https://evil.invalid/sub/' + token }, { urlPath: view.response.urlPath + '&secret=1' }, { nonce: 'bad' }, { expiresAt: Date.now() - 1 }, { target: 'singbox' }, { urlPath: view.response.urlPath + '#secret' }]) {
    assert.equal(view.api.normalize({ ...view.response, ...patch }, token, 'clash'), null);
  }
});

test('token picker disables a single effective key but restores choices without blocking issuance', async () => {
  const view = fixture();
  const picker = view.controls.children[0].children[1];
  assert.equal(picker.children.length, 1);
  assert.equal(picker.disabled, true);
  assert.equal(view.controls.children[3].disabled, false);
  await view.generate();
  assert.equal(view.requests[0].body.token, token);

  const second = { id: 'key-two', token: 'sk-' + 'd'.repeat(32), remark: 'Tablet' };
  const first = { id: 'key-one', token, remark: '<phone>' };
  view.setTokens([first, second]);
  assert.equal(picker.disabled, false);
  picker.value = second.id;
  view.api.update();
  assert.equal(picker.value, second.id);
  view.setTokens([second, { id: 'invalid', token: 'invalid' }]);
  assert.equal(picker.disabled, true);
  assert.equal(picker.value, second.id);
  view.setTokens([first]);
  assert.equal(picker.value, first.id);
  assert.equal(picker.disabled, true);
  view.setTokens([]);
  assert.equal(picker.disabled, true);
  assert.equal(view.controls.children[3].disabled, true);
  view.setTokens([first, second]);
  assert.equal(picker.disabled, false);
  assert.equal(view.controls.children[3].disabled, false);
  view.logout();
  view.api.update();
  assert.equal(view.root.hidden, true);
  assert.equal(picker.children.length, 0);
});

test('copy false reports recovery and revoke clears URL without claiming key revocation', async () => {
  const view = fixture(); await view.generate(); view.setCopy(async () => false);
  const card = view.root.children[4].children[0];
  const copy = view.all(card).find(node => node.tag === 'button');
  await copy.events.click(); assert.match(view.feedback.textContent, /复制失败.*手动复制/);
  await card.children.at(-1).events.click();
  assert.equal(view.requests[1].path, '/api/subscriptions/signed-link/revoke');
  assert.match(view.feedback.textContent, /原始订阅密钥仍可使用/);
  assert.doesNotMatch(view.root.children[4].textContent, /sig=|sk-/);
});

test('copy fallback exposes a keyboard-selectable link and restores focus after the button blurs', async () => {
  const view = fixture(); await view.generate(); view.setCopy(async () => false);
  const card = view.root.children[4].children[0];
  const copy = view.all(card).find(node => node.tag === 'button');
  const preview = view.all(card).find(node => node.tag === 'details');
  const linkPreview = view.all(card).find(node => node.tag === 'pre');
  assert.equal(linkPreview.tabIndex, 0);
  preview.open = true;
  copy.focus();
  const copying = copy.events.click();
  view.document.activeElement = view.document.body;
  await copying;
  assert.equal(preview.open, true);
  assert.equal(linkPreview.focused, true);
  assert.equal(view.document.activeElement, linkPreview);
  assert.match(linkPreview.getAttribute('aria-label'), /手动选择/);
});

test('failed and stale mutations never leak server errors or repaint another session', async () => {
  const view = fixture(); view.setHandler(async () => { throw new Error('PRIVATE upstream'); });
  await view.generate(); assert.match(view.feedback.textContent, /生成未确认/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  let finish; view.setHandler(() => new Promise(resolve => { finish = resolve; }));
  const pending = view.generate(); view.logout(); view.login(); finish(view.response); await pending;
  assert.doesNotMatch(view.root.textContent, /sig=|sk-|本页签名链接 1/);
  assert.equal(view.controls.children[3].disabled, false);
});

test('late clipboard completion cannot overwrite signature revocation feedback', async () => {
  const view = fixture(); await view.generate();
  let finish; view.setCopy(() => new Promise(resolve => { finish = resolve; }));
  const card = view.root.children[4].children[0];
  const button = view.all(card).find(node => node.tag === 'button');
  const copying = button.events.click();
  await card.children.at(-1).events.click();
  finish(true); await copying;
  assert.match(view.feedback.textContent, /此签名已撤销/);
  assert.doesNotMatch(view.feedback.textContent, /已复制/);
});
