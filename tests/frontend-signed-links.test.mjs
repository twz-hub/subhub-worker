import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/signed-links.js', import.meta.url), 'utf8');
const token = 'sk-' + 'a'.repeat(32), nonce = 'b'.repeat(32);
function fixture() {
  class Element {
    children = []; attributes = {}; events = {}; value = ''; hidden = false; _disabled = false; text = ''; parentNode = null; rendered = true; focusCalls = 0;
    constructor(tag) { this.tag = tag; }
    set textContent(value) { this.replaceChildren(); this.text = String(value); }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
    get disabled() { return this._disabled; }
    set disabled(value) { this._disabled = value; if (value && document.activeElement === this) document.activeElement = document.body; }
    get isConnected() { return this === document.documentElement || this.parentNode?.isConnected === true; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    replaceChildren(...children) { [...this.children].forEach(child => child.remove()); this.text = ''; this.append(...children); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key]; }
    addEventListener(key, handler) { this.events[key] = handler; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    closest(selector) {
      for (let node = this; node; node = node.parentNode) {
        if (selector.split(',').some(item => item.trim() === '[hidden]' && node.hidden || item.trim() === '[inert]' && node.inert || item.trim() === '[aria-hidden="true"]' && node.getAttribute('aria-hidden') === 'true')) return node;
      }
      return null;
    }
    getClientRects() {
      if (!this.isConnected || this.closest('[hidden]')) return [];
      for (let node = this; node; node = node.parentNode) if (!node.rendered || node !== this && node.tag === 'details' && !node.open) return [];
      return [{}];
    }
    focus() {
      if (this.disabled || !this.isConnected || this.closest('[hidden], [inert]')) return;
      for (let parent = this.parentNode; parent; parent = parent.parentNode) if (parent.tag === 'details' && !parent.open) return;
      this.focusCalls++; this.focused = true; document.activeElement = this;
    }
    remove() {
      if (!this.parentNode) return;
      if (this.contains(document.activeElement)) document.activeElement = document.body;
      this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    }
  }
  let admin = true, epoch = 1, copy = async () => true;
  let tokens = [{ id: 'key-one', token, remark: '<phone>' }];
  let now = Date.now();
  const requests = [], timers = new Map();
  class Clock extends Date { static now() { return now; } }
  const response = { target: 'clash', nonce, expiresAt: Math.floor(now / 1000) * 1000 + 3600000,
    urlPath: '/sub/' + token + '?target=clash&sv=1&exp=' + (Math.floor(now / 1000) + 3600) + '&nonce=' + nonce + '&sig=' + 'c'.repeat(64) };
  let handler = async path => path.endsWith('/revoke') ? { revoked: true } : response;
  const window = { setTimeout(callback, delay) { timers.set(1, { callback, delay }); return 1; }, clearTimeout(key) { timers.delete(key); } };
  const forbidden = () => assert.fail('must not use storage or background requests');
  const document = { body: new Element('body'), documentElement: new Element('html'), hidden: false, visibilityState: 'visible', createElement: tag => new Element(tag) };
  document.documentElement.appendChild(document.body);
  document.activeElement = document.body;
  runInNewContext(source, { window, URL, Date: Clock, location: { origin: 'https://panel.invalid' }, document, localStorage: { setItem: forbidden, getItem: forbidden }, fetch: forbidden });
  const api = window.SubHubSignedLinks;
  api.bind({ authorized: () => admin, epoch: () => epoch, getTokens: () => tokens,
    post: (path, body) => { requests.push({ path, body }); return handler(path, body); }, copyText: value => copy(value) });
  const parent = document.createElement('main'); document.body.appendChild(parent);
  const root = api.mount(parent);
  const all = node => [node, ...node.children.flatMap(all)];
  return { api, root, parent, requests, response, timers, all, document, controls: root.children[2], feedback: root.children[3],
    generate: () => root.children[2].children[3].events.click(),
    setTokens(value) { tokens = value; api.update(); },
    setHandler(value) { handler = value; }, setCopy(value) { copy = value; }, advanceTime(value) { now += value; }, expire() { epoch++; }, revokeAuthorization() { admin = false; }, logout() { admin = false; epoch++; api.clear(); }, login() { admin = true; epoch++; api.update(); } };
}

function copyControls(view, root = view.root) {
  const card = root.children[4].children[0];
  const preview = view.all(card).find(node => node.tag === 'details');
  preview.open = true;
  return { card, preview, copy: view.all(preview).find(node => node.tag === 'button'), link: view.all(preview).find(node => node.tag === 'pre') };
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

test('focused issue and revoke actions recover after disabled and replacement blur', async () => {
  for (const outcome of ['success', 'failure']) {
    const view = fixture();
    let finish;
    view.setHandler(() => new Promise((resolve, reject) => { finish = outcome === 'success' ? resolve : () => reject(new Error('denied')); }));
    const generate = view.controls.children[3];
    generate.focus();
    const pending = view.generate();
    assert.equal(view.document.activeElement, view.document.body, `issue/${outcome}`);
    finish(outcome === 'success' ? view.response : undefined);
    await pending;
    assert.equal(view.document.activeElement, generate, `issue/${outcome}`);

    const revokeView = fixture();
    await revokeView.generate();
    let finishRevoke;
    revokeView.setHandler(path => path.endsWith('/revoke') ? new Promise((resolve, reject) => {
      finishRevoke = outcome === 'success' ? resolve : () => reject(new Error('denied'));
    }) : revokeView.response);
    const oldCard = revokeView.root.children[4].children[0];
    const trigger = oldCard.children.at(-1);
    trigger.focus();
    const revoking = trigger.events.click();
    assert.equal(revokeView.document.activeElement, revokeView.document.body, `revoke/${outcome}`);
    finishRevoke(outcome === 'success' ? { revoked: true } : undefined);
    await revoking;
    const expected = outcome === 'success'
      ? revokeView.controls.children[3]
      : revokeView.root.children[4].children[0].children.at(-1);
    assert.equal(revokeView.document.activeElement, expected, `revoke/${outcome}`);
  }
});

test('issue and revoke completion never steals external focus or restores hidden and stale actions', async () => {
  for (const operation of ['issue', 'revoke']) for (const boundary of ['external', 'hidden', 'new-epoch']) {
    const view = fixture();
    if (operation === 'revoke') await view.generate();
    let finish;
    view.setHandler(path => path.endsWith('/revoke') ? new Promise(resolve => { finish = resolve; }) : new Promise(resolve => { finish = resolve; }));
    const target = operation === 'issue' ? view.controls.children[3] : view.root.children[4].children[0].children.at(-1);
    target.focus();
    const pending = operation === 'issue' ? view.generate() : target.events.click();
    if (boundary === 'external') {
      const outside = view.document.createElement('input'); view.document.body.appendChild(outside); outside.focus();
    } else if (boundary === 'hidden') view.root.hidden = true;
    else view.expire();
    const active = view.document.activeElement;
    finish(operation === 'revoke' ? { revoked: true } : view.response);
    await pending;
    assert.equal(view.document.activeElement, active, `${operation}/${boundary}`);
  }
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

test('signed-link copy restores released keyboard focus on success and recovery', async () => {
  for (const outcome of ['success', 'false', 'reject']) for (const destination of ['body', 'document', 'detached']) {
    const view = fixture(); await view.generate();
    let finish, reject;
    view.setCopy(() => new Promise((resolve, rejectWrite) => { finish = resolve; reject = rejectWrite; }));
    const { copy, link } = copyControls(view);
    copy.focus();
    const pending = copy.events.click();
    const context = `${outcome}/${destination}`;
    assert.equal(copy.disabled, true, context);
    assert.equal(view.document.activeElement, view.document.body, context);
    if (destination === 'document') view.document.activeElement = view.document.documentElement;
    else if (destination === 'detached') view.document.activeElement = view.document.createElement('input');
    if (outcome === 'reject') reject(new Error('clipboard denied'));
    else finish(outcome === 'success');
    await pending;
    assert.equal(copy.disabled, false, context);
    assert.equal(view.document.activeElement, outcome === 'success' ? copy : link, context);
    assert.equal(copy.focusCalls, outcome === 'success' ? 2 : 1, context);
    assert.equal(link.focusCalls, outcome === 'success' ? 0 : 1, context);
    assert.match(view.feedback.textContent, outcome === 'success' ? /已复制/ : /复制失败.*手动复制/, context);
  }
});

test('signed-link copy never steals focus or restores hidden, detached and obsolete controls', async () => {
  const scenarios = ['external', 'unfocused', 'retained', 'closed-details', 'hidden-root', 'hidden-parent', 'inert', 'aria-hidden', 'css-hidden', 'hidden-document', 'visibility-hidden', 'disconnected', 'redraw', 'clear', 'clear-update', 'clear-remount', 'new-epoch', 'authorization-loss', 'expired', 'revoked'];
  for (const outcome of ['success', 'false', 'reject']) for (const scenario of scenarios) {
    const view = fixture(); await view.generate();
    let finish, reject;
    view.setCopy(() => new Promise((resolve, rejectWrite) => { finish = resolve; reject = rejectWrite; }));
    const { card, preview, copy, link } = copyControls(view);
    if (scenario !== 'unfocused') copy.focus();
    const pending = copy.events.click(), copyFocusCalls = copy.focusCalls, linkFocusCalls = link.focusCalls;
    if (scenario === 'external') { const outside = view.document.createElement('input'); view.document.body.appendChild(outside); outside.focus(); }
    else if (scenario === 'retained') view.document.activeElement = copy;
    else if (scenario === 'closed-details') preview.open = false;
    else if (scenario === 'hidden-root') view.root.hidden = true;
    else if (scenario === 'hidden-parent') view.parent.hidden = true;
    else if (scenario === 'inert') view.parent.inert = true;
    else if (scenario === 'aria-hidden') view.parent.setAttribute('aria-hidden', 'true');
    else if (scenario === 'css-hidden') view.parent.rendered = false;
    else if (scenario === 'hidden-document') view.document.hidden = true;
    else if (scenario === 'visibility-hidden') view.document.visibilityState = 'hidden';
    else if (scenario === 'disconnected') view.parent.remove();
    else if (scenario === 'redraw') view.api.update();
    else if (scenario === 'clear') view.api.clear();
    else if (scenario === 'clear-update') { view.api.clear(); view.api.update(); }
    else if (scenario === 'clear-remount') view.api.mount(view.parent);
    else if (scenario === 'new-epoch') view.expire();
    else if (scenario === 'authorization-loss') view.revokeAuthorization();
    else if (scenario === 'expired') view.advanceTime(3600001);
    else if (scenario === 'revoked') await card.children.at(-1).events.click();
    const active = view.document.activeElement;
    if (outcome === 'reject') reject(new Error('clipboard denied'));
    else finish(outcome === 'success');
    await pending;
    const context = `${outcome}/${scenario}`;
    assert.equal(view.document.activeElement, active, context);
    assert.equal(copy.focusCalls, copyFocusCalls, context);
    assert.equal(link.focusCalls, linkFocusCalls, context);
  }
});

test('obsolete signed-link copies cannot release or focus a replacement copy', async () => {
  for (const outcome of ['success', 'false', 'reject']) {
    const view = fixture(); await view.generate();
    let finishFirst, rejectFirst, finishSecond, writes = 0;
    const firstWrite = new Promise((resolve, reject) => { finishFirst = resolve; rejectFirst = reject; });
    const secondWrite = new Promise(resolve => { finishSecond = resolve; });
    view.setCopy(() => ++writes === 1 ? firstWrite : secondWrite);
    const previous = copyControls(view);
    previous.copy.focus();
    const obsoleteCopy = previous.copy.events.click();
    const replacementRoot = view.api.mount(view.parent);
    await replacementRoot.children[2].children[3].events.click();
    const replacement = copyControls(view, replacementRoot);
    replacement.copy.focus();
    const currentCopy = replacement.copy.events.click();
    if (outcome === 'reject') rejectFirst(new Error('clipboard denied'));
    else finishFirst(outcome === 'success');
    await obsoleteCopy;
    assert.equal(replacement.copy.disabled, true, outcome);
    assert.equal(replacement.copy.focusCalls, 1, outcome);
    assert.equal(view.document.activeElement, view.document.body, outcome);
    assert.doesNotMatch(replacementRoot.children[3].textContent, /已复制|复制失败/, outcome);
    finishSecond(true); await currentCopy;
    assert.equal(replacement.copy.disabled, false, outcome);
    assert.equal(view.document.activeElement, replacement.copy, outcome);
    assert.match(replacementRoot.children[3].textContent, /已复制/, outcome);
  }
});
