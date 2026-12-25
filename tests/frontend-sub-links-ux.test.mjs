import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { subscriptionTarget } from '../src/subscription-distribution.ts';

const source = readFileSync(new URL('../static/sub-links-ux.js', import.meta.url), 'utf8');

class Element {
  children = []; attributes = {}; dataset = {}; events = {}; hidden = false; disabled = false; value = ''; _text = ''; _html = '';
  constructor(tag) { this.tag = tag; this.classList = { toggle() {} }; }
  set textContent(text) { this._text = String(text); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set innerHTML(text) { this._html = text; this.children = []; }
  get innerHTML() { return this._html; }
  append(...children) { for (const child of children) { this.children.push(child); child.parentNode = this; } }
  appendChild(child) { this.append(child); }
  replaceChildren(...children) { this._text = ''; this._html = ''; this.children = []; this.append(...children); }
  removeChild(child) { this.children = this.children.filter(item => item !== child); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, callback) { this.events[name] = callback; }
  click() { return this.events.click?.({ target: this }); }
  focus() { this.focused = true; }
}

function fixture() {
  const window = {}, parent = new Element('main');
  let admin = true, epoch = 1;
  const copies = [];
  let clipboard = async text => { copies.push(text); };
  runInNewContext(source, { window, TextEncoder, URL,
    document: { createElement: tag => new Element(tag) },
    fetch() { assert.fail('subscription UX must not request providers or QR services'); },
  });
  const api = window.SubHubSubLinksUX;
  api.bind({ authorized: () => admin, epoch: () => epoch, getOrigin: () => 'https://panel.invalid', copyText: text => clipboard(text) });
  const root = api.mount(parent);
  return { api, root, copies, setAuth(value) { admin = value; epoch++; }, setClipboard(value) { clipboard = value; } };
}

test('multi-format URLs follow existing subscription contract and reject unsafe origins', () => {
  const { api } = fixture();
  const urls = api.buildUrls('https://panel.invalid', 'abc+123');
  const browser = 'Mozilla/5.0 (X11; Linux x86_64; rv:137.0) Gecko/20100101 Firefox/137.0';
  for (const target of ['clash', 'singbox', 'base64']) {
    assert.equal(subscriptionTarget(new URL(urls[target]), browser), target);
    assert.equal(urls[target], 'https://panel.invalid/sub/abc%2B123?target=' + target);
  }
  for (const origin of ['javascript:alert(1)', 'https://user:pass@panel.invalid', 'https://panel.invalid/path', 'https://panel.invalid/?secret=1']) {
    assert.equal(api.buildUrls(origin, 'token'), null);
  }
});

test('local QR byte-mode matrices match independently generated level-L mask-0 reference vectors', () => {
  const { api } = fixture();
  const vectors = [
    [1, 'c8b94007197ad57de04587d88c0bc0ef98b3138bb8e37461a0f2d207ddb68736'],
    [30, '8f9722f01ca98b69fda7aad487265f5e20b6b39ddb91e6e7e83eb1a847a20fb3'],
    [50, '712e72f82373017d57126fea3ddcea6f8e6f24375bec3bcf34ae9a0ecfd98120'],
    [60, 'df2f12425af912eb3be760293056afcec07bca53302fea0b5f560eaefd69e29e'],
    [100, '08b1037f605352b401d9784813b4aaa8db6d2c318e6ee0f844eb838e6a4d1bd4'],
    [120, 'a3eb4c4cfc6240e65416dd9b6a946d371e8eb8c3571294af5d09942fc147a594'],
    [140, '1e979526d3eb6bb281156b2e0ae78ad56fe4baf9d3cfff0e3ca4bedcbef2af0a'],
    [170, '4ed867b5237b553330f377bedf4c9d728736992cbb4ab154244d04d3dea72bd6'],
    [210, '2be7d531f692cf4df582098e0127fbd88c502f9de6466ac453de45618258879a'],
    [250, 'fb14a04c442bc80d20cc3521a932f23be45aa9b92d7214f24268e9dc6bb71ecd'],
  ];
  for (const [length, expected] of vectors) {
    const svg = api.buildQrSvg('a'.repeat(length));
    const size = Number(svg.match(/viewBox="0 0 (\d+)/)[1]) - 8;
    const matrix = Array.from({ length: size }, () => Array(size).fill('0'));
    for (const [, horizontal, vertical] of svg.matchAll(/M(\d+),(\d+)h1/g)) matrix[Number(vertical) - 4][Number(horizontal) - 4] = '1';
    const hash = createHash('sha256').update(matrix.flat().join('')).digest('hex');
    assert.equal(hash, expected, 'QR vector length ' + length);
    assert.doesNotMatch(svg, /a{4}|https?:\/\/(?!www\.w3\.org)/);
  }
  assert.equal(api.buildQrSvg('a'.repeat(272)), null);
  assert.equal(api.buildQrSvg(''), null);
});

test('link selection, local QR and guides work without extra reads and clear removes credentials', async () => {
  const view = fixture();
  view.api.update([{ id: 'one', remark: '<unsafe>', token: 'private-one' }, { id: 'two', token: 'private-two' }]);
  const [, picker, formats, urlBox, actions, status, qr, guide] = view.root.children;
  assert.equal(urlBox.tabIndex, 0);
  assert.match(urlBox.textContent, /private-one/);
  formats.children[1].click();
  assert.match(urlBox.textContent, /target=singbox/);
  await actions.children[0].click();
  assert.equal(view.copies[0], urlBox.textContent);
  assert.match(status.textContent, /访问凭证/);
  actions.children[1].click();
  assert.match(qr.innerHTML, /^<svg/);
  assert.doesNotMatch(qr.innerHTML, /private-one/);
  picker.children[0].children[1].value = 'two';
  picker.children[0].children[1].events.change();
  assert.match(urlBox.textContent, /private-two/);
  const tabs = guide.children[1].children;
  tabs[0].events.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(tabs[1].focused, true);
  view.api.clear();
  assert.doesNotMatch(view.root.textContent + qr.innerHTML, /private-one|private-two/);
  assert.equal(qr.hidden, true);
});

test('empty token state keeps the guidance text out of the tab order', () => {
  const view = fixture();
  view.api.update([]);
  const urlBox = view.root.children[3];
  assert.equal(urlBox.tabIndex, -1);
  assert.match(urlBox.textContent, /请先在上方生成一个订阅密钥/);
  view.api.update([{ id: 'one', token: 'private-one' }]);
  assert.equal(urlBox.tabIndex, 0);
});

test('a single token picker stays disabled while links work and multiple choices restore selection', async () => {
  const view = fixture();
  const picker = view.root.children[1].children[0].children[1];
  const first = { id: 'one', token: 'private-one' };
  const second = { id: 'two', token: 'private-two' };
  view.api.update([first]);
  assert.equal(picker.children.length, 1);
  assert.equal(picker.disabled, true);
  await view.root.children[4].children[0].click();
  assert.match(view.copies[0], /private-one/);
  view.api.update([first, second]);
  assert.equal(picker.disabled, false);
  picker.value = second.id;
  picker.events.change();
  view.api.update([first, second]);
  assert.equal(picker.value, second.id);
  view.api.update([second]);
  assert.equal(picker.disabled, true);
  assert.equal(picker.value, second.id);
  view.api.update([first]);
  assert.equal(picker.disabled, true);
  assert.equal(picker.value, first.id);
  assert.match(view.root.children[3].textContent, /private-one/);
  view.api.update([]);
  assert.equal(picker.disabled, true);
  assert.equal(view.root.children[4].children[0].disabled, true);
  view.api.update([first, second]);
  assert.equal(picker.disabled, false);
  assert.equal(view.root.children[4].children[0].disabled, false);
  view.setAuth(false);
  view.api.update([first]);
  assert.equal(view.root.hidden, true);
  assert.equal(picker.children.length, 0);
});

test('late clipboard feedback cannot cross session or selected token changes', async () => {
  const view = fixture();
  let resolve;
  view.setClipboard(() => new Promise(done => { resolve = done; }));
  view.api.update([{ id: 'one', token: 'private-one' }]);
  const pending = view.root.children[4].children[0].click();
  view.setAuth(false);
  view.api.clear();
  resolve(); await pending;
  assert.equal(view.root.children[5].textContent, '');
  assert.equal(view.root.hidden, true);

  const next = fixture();
  let finish;
  next.setClipboard(() => new Promise(done => { finish = done; }));
  next.api.update([{ id: 'one', token: 'private-one' }]);
  const copying = next.root.children[4].children[0].click();
  next.api.update([{ id: 'two', token: 'private-two' }]);
  finish(); await copying;
  assert.equal(next.root.children[5].textContent, '');
  assert.match(next.root.children[3].textContent, /private-two/);
});

test('resolved false clipboard result is a failure with a manual recovery action', async () => {
  const view = fixture();
  view.setClipboard(async () => false);
  view.api.update([{ id: 'one', token: 'private-one' }]);
  await view.root.children[4].children[0].click();
  assert.match(view.root.children[5].textContent, /复制失败.*手动/);
  assert.doesNotMatch(view.root.children[5].textContent, /已复制/);
});
