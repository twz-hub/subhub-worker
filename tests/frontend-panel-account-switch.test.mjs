import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-account-switch.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-account-switch.css', import.meta.url), 'utf8');

function fixture(options = {}) {
  let owner = 3, authorized = true, activeElement = null;
  const makeElement = tag => ({ tagName: tag, children: [], attributes: {}, events: {}, className: '', hidden: false,
    isConnected: true, parentNode: null, disabled: false, textContent: '',
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    append(...children) { for (const child of children) this.appendChild(child); },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    addEventListener(event, handler) { this.events[event] = handler; },
    focus() { activeElement = this; },
    remove() { this.isConnected = false; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; },
  });
  const document = { createElement: makeElement, get activeElement() { return activeElement; } };
  const context = { document, SubHubI18n: { getLang: () => options.lang || 'zh' } };
  runInNewContext(source, context);
  const api = context.SubHubPanelAccountSwitch;
  const calls = [];
  api.bind({ authorized: () => authorized, epoch: () => owner,
    getAccount: options.getAccount || (() => ({ username: 'alice' })),
    onSwitch: options.onSwitch || (() => { calls.push('switch'); return true; }),
  });
  const parent = makeElement('div');
  const root = api.mount(parent);
  return { api, calls, document, parent, root, setOwner: value => { owner = value; }, setAuthorized: value => { authorized = value; } };
}

test('switch panel explains single-session flow and explicitly hands off to existing logout', async () => {
  const view = fixture();
  const [trigger, panel] = view.root.children;
  assert.equal(trigger.textContent, '切换账号');
  trigger.events.click();
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[2].children[0].textContent, 'alice');
  assert.match(panel.children[1].textContent, /不提供已保存账号列表、并行会话或密码记忆/);
  const [confirm, cancel] = panel.children[3].children;
  assert.equal(view.document.activeElement, confirm);
  await confirm.events.click();
  assert.deepEqual(view.calls, ['switch']);
  assert.match(panel.children[4].textContent, /退出当前账号/);
  cancel.events.click();
  assert.equal(panel.hidden, true);
  assert.equal(view.document.activeElement, trigger);
});

test('authorization or session changes invalidate pending switch actions', async () => {
  let finish;
  const view = fixture({ onSwitch: () => new Promise(resolve => { finish = resolve; }) });
  const [trigger, panel] = view.root.children;
  trigger.events.click();
  const confirm = panel.children[3].children[0];
  const pending = confirm.events.click();
  assert.equal(confirm.disabled, true);
  view.setOwner(4);
  finish(true);
  await pending;
  assert.equal(view.root.isConnected, true);
  assert.equal(confirm.disabled, true);
});

test('mount and cleanup do not persist credentials or retain duplicate UI', () => {
  const view = fixture({ getAccount: () => ({ username: '<img onerror=alert(1)>' }) });
  view.root.children[0].events.click();
  assert.equal(view.root.children[1].children[2].children[0].textContent, '<img onerror=alert(1)>');
  assert.doesNotMatch(source, /localStorage|sessionStorage|\.password|\.token/i);
  view.api.clear();
  assert.equal(view.parent.children.length, 0);
  view.api.mount(view.parent);
  assert.equal(view.parent.children.length, 1);
});

test('switch trigger has visible focus, touch-sized actions and viewport-safe panel rules', () => {
  assert.match(css, /:focus-visible/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /inset-inline-start: 0; bottom: 100%/);
  assert.match(css, /width: min\(26rem,calc\(100vw - 2rem\)\); max-height: calc\(100dvh - 2rem\); overflow: auto/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*position: fixed; inset: auto 1rem calc\(78px \+ env\(safe-area-inset-bottom\) \+ 1rem\); width: auto; max-height: calc\(100dvh - 110px\)/);
});

test('detached triggers and previous-session controls cannot open a new switch panel', () => {
  const view = fixture();
  const oldTrigger = view.root.children[0];
  view.api.mount(view.parent);
  const panel = view.parent.children[0].children[1];
  oldTrigger.events.click();
  assert.equal(panel.hidden, true);
  view.setOwner(4);
  view.parent.children[0].children[0].events.click();
  assert.equal(panel.hidden, true);
  assert.deepEqual(view.calls, []);
});

test('English account flow translates fixed labels and preserves the account name', async () => {
  const view = fixture({ lang: 'en', getAccount: () => ({ username: '中文账号' }), onSwitch: () => false });
  const [trigger, panel] = view.root.children;
  assert.equal(trigger.textContent, 'Switch account');
  trigger.events.click();
  assert.equal(panel.children[2].children[0].textContent, '中文账号');
  assert.equal(panel.children[3].children[1].textContent, 'Cancel');
  await panel.children[3].children[0].events.click();
  assert.match(panel.children[4].textContent, /Retry using the page’s sign-out button/);
});
