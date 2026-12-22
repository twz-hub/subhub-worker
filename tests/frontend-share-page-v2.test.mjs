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
  getAttribute(key) { return this.attributes[key] ?? null; }
  contains(target) { return this === target || this.children.some(child => child.contains(target)); }
  addEventListener(name, callback) { this.events[name] = callback; }
  focus() { this.document.activeElement = this; }
  remove() { this.removed = true; }
}

function fixture(options = {}) {
  const document = { activeElement: null, createElement: tag => new Element(tag, document) };
  const context = { document, SubHubI18n: { getLang: () => options.language || 'zh-CN' } };
  context.window = context;
  runInNewContext(source, context);
  let authorized = true, epoch = 1, clock = 1000, subs = options.subs || [{ name: 'private', url: 'https://secret.invalid/token', node_count: 4, traffic: { total: 100, upload: 2, download: 3 } }];
  const copied = [], scheduled = [];
  context.SubHubPanelSharePageV2.bind({ authorized: () => authorized, epoch: () => epoch, getSubs: () => subs,
    copyText: options.copyText || (async value => { copied.push(value); return options.copyResult ?? true; }),
    downloadText: options.downloadText || (async () => true), now: () => clock,
    schedule: (callback, delay) => { const task = { callback, delay, cancelled: false }; scheduled.push(task); return task; },
    cancelSchedule: task => { task.cancelled = true; } });
  const root = context.SubHubPanelSharePageV2.mount(new Element('main', document));
  return { api: context.SubHubPanelSharePageV2, root, copied, scheduled, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; }, setClock: value => { clock = value; }, setSubs: value => { subs = value; } };
}

function confirm(view) {
  const checkbox = view.root.children[0].children[7].children[0];
  checkbox.checked = true; checkbox.events.change();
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

test('UTF-8 size accounting matches browser encoding for ASCII, Unicode, emoji and malformed surrogates', () => {
  const view = fixture();
  for (const value of ['', 'ASCII', '节点', '🛡️', '\ud800']) {
    assert.equal(view.api.utf8Bytes(value), new TextEncoder().encode(value).byteLength);
  }
});

test('json format is explicit anonymous metadata and quota is opt-in', () => {
  const view = fixture();
  const checkbox = view.root.children[0].children[2].children[1].children[0];
  const privacy = view.root.children[0].children[6];
  assert.equal(checkbox.attributes['aria-describedby'], privacy.id);
  assert.match(privacy.textContent, /无法撤回|cannot be revoked/);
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
  assert.equal(content.children[4].tabIndex, -1);
  await actions[1].events.click();
  assert.equal(view.copied.length, 0);
  actions[0].events.click();
  assert.equal(content.children[4].tabIndex, 0);
  assert.match(content.children[5].textContent, /1 个已加载来源.*个字符，UTF-8 \d+ 字节。计数只代表当前预览/);
  assert.equal(content.children[4].textContent.length, Number(content.children[5].textContent.match(/；(\d+) 个字符/)[1]));
  assert.equal(new TextEncoder().encode(content.children[4].textContent).byteLength,
    Number(content.children[5].textContent.match(/UTF-8 (\d+) 字节/)[1]));
  confirm(view);
  await actions[1].events.click();
  assert.equal(view.copied.length, 1);
  assert.match(view.root.children[1].textContent, /手动复制|manually/);
});

test('generating without valid sources clears prior review and guides users to load sources', async () => {
  for (const [language, format, message] of [['zh-CN', 'text', /「导入」加载订阅来源/], ['en', 'json', /Open Import to load subscription sources/]]) {
    const view = fixture({ language, subs: [], downloadText: () => assert.fail('empty download') });
    const [content, status] = view.root.children;
    const select = content.children[2].children[0].children[0];
    const [generate, copy, download, clear] = content.children[3].children;
    const review = content.children[7].children[0];
    select.value = format; select.events.change();
    assert.equal(content.children[4].tabIndex, -1);
    generate.events.click();
    assert.equal(content.children[4].tabIndex, -1);
    assert.match(status.textContent, message);
    assert.equal(review.disabled, true);
    assert.equal(view.scheduled.length, 0);
    view.setSubs([{ node_count: 0 }]);
    generate.events.click(); confirm(view);
    assert.equal(content.children[4].tabIndex, 0);
    assert.equal(copy.disabled, false);
    assert.equal(download.disabled, false);
    await copy.events.click();
    assert.equal(view.copied.length, 1);
    view.setSubs([null, [], false]);
    generate.events.click();
    assert.equal(content.children[4].textContent, '');
    assert.equal(content.children[4].tabIndex, -1);
    assert.equal(content.children[5].textContent, '');
    assert.equal(review.checked, false);
    for (const control of [review, copy, download, clear]) assert.equal(control.disabled, true);
    await copy.events.click(); await download.events.click();
    assert.equal(view.copied.length, 1);
    assert.equal(view.scheduled.length, 1);
    view.setClock(601000); view.scheduled[0].callback();
    assert.match(status.textContent, message);
  }
});

test('session changes hide the tool and do not leak stale copy completion', async () => {
  let resolve;
  const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
  const content = view.root.children[0];
  content.children[3].children[0].events.click();
  confirm(view);
  const pending = content.children[3].children[1].events.click();
  view.setAuth(false); view.api.update(); resolve(true); await pending;
  assert.equal(view.root.hidden, true);
});

test('export in progress locks review options and clearing preview until the operation settles', async () => {
  let resolveCopy;
  const view = fixture({ copyText: () => new Promise(resolve => { resolveCopy = resolve; }) });
  const content = view.root.children[0], controls = content.children[2], actions = content.children[3];
  actions.children[0].events.click(); confirm(view);
  const review = content.children[7].children[0];
  const pending = actions.children[1].events.click();
  assert.equal(controls.children[0].children[0].disabled, true);
  assert.equal(controls.children[1].children[0].disabled, true);
  assert.equal(review.disabled, true);
  assert.equal(actions.children[0].disabled, true);
  assert.equal(actions.children[2].disabled, true);
  assert.equal(actions.children[3].disabled, true);
  actions.children[3].events.click();
  assert.notEqual(content.children[4].textContent, '');
  resolveCopy(true); await pending;
  assert.equal(controls.children[0].children[0].disabled, false);
  assert.equal(controls.children[1].children[0].disabled, false);
  assert.equal(review.disabled, false);
  assert.equal(actions.children[1].disabled, false);
  assert.equal(actions.children[3].disabled, false);
});

test('source contains no network or persistent storage access', () => {
  assert.doesNotMatch(source, /fetch\s*\(|localStorage|sessionStorage|URL\s*\(/);
});

test('sharing requires review and changed options reset confirmation', async () => {
  const view = fixture(), content = view.root.children[0], actions = content.children[3].children;
  actions[0].events.click();
  assert.equal(actions[1].disabled, true);
  confirm(view); assert.equal(actions[1].disabled, false);
  const format = content.children[2].children[0].children[0];
  format.value = 'json'; format.events.change();
  assert.equal(actions[1].disabled, true);
  assert.equal(content.children[7].children[0].checked, false);
  assert.equal(content.children[5].textContent, '');
  assert.match(content.children[6].textContent, /无法撤回|cannot be revoked/);
});

test('rerendering after source changes restores focus to the equivalent share control', () => {
  const view = fixture(), content = view.root.children[0];
  const format = content.children[2].children[0].children[0];
  format.focus();
  view.setSubs([{ node_count: 8 }]);
  view.api.update();
  const replacement = view.root.children[0].children[2].children[0].children[0];
  assert.equal(view.root.children[0].children[4].textContent, '');
  assert.equal(view.root.children[0].children[4].tabIndex, -1);
  assert.equal(replacement.getAttribute('data-share-v2-focus'), 'format');
  assert.equal(replacement.document.activeElement, replacement);
});

test('rerendering after source changes moves focus off a disabled review control', () => {
  const view = fixture(), content = view.root.children[0], actions = content.children[3].children;
  actions[0].events.click(); confirm(view);
  const review = content.children[7].children[0]; review.focus();
  view.setSubs([{ node_count: 99 }]); view.api.update();
  const updated = view.root.children[0];
  assert.equal(updated.children[7].children[0].disabled, true);
  assert.equal(updated.children[3].children[0].document.activeElement, updated.children[3].children[0]);
});

test('expired or changed previews cannot be exported without renewed review', async () => {
  for (const change of [view => view.setClock(601000), view => view.setSubs([{ node_count: 99 }]), view => view.setClock(0)]) {
    const view = fixture(), actions = view.root.children[0].children[3].children;
    actions[0].events.click(); confirm(view); change(view); await actions[1].events.click();
    assert.equal(view.copied.length, 0);
    assert.equal(actions[1].disabled, true);
    assert.match(view.root.children[1].textContent, /重新生成|Regenerate/);
  }
});

test('review confirmation expires in the interface and requires a new checked preview', () => {
  const view = fixture(), content = view.root.children[0], actions = content.children[3].children;
  actions[0].events.click(); confirm(view);
  const expiration = view.scheduled.at(-1);
  assert.equal(expiration.delay, 10 * 60 * 1000);
  view.setClock(601000);
  expiration.callback();
  assert.equal(content.children[7].children[0].checked, false);
  assert.equal(content.children[7].children[0].disabled, true);
  assert.equal(actions[1].disabled, true);
  assert.equal(actions[2].disabled, true);
  assert.match(view.root.children[1].textContent, /审核窗口已过期|review window expired/);
  assert.notEqual(content.children[4].textContent, '');
  actions[0].events.click(); confirm(view);
  assert.equal(actions[1].disabled, false);
});

test('preview expiry timer is cancelled when replaced, rerendered, cleared or unmounted', () => {
  const view = fixture(), actions = view.root.children[0].children[3].children;
  actions[0].events.click();
  const first = view.scheduled[0];
  actions[0].events.click();
  const second = view.scheduled[1];
  assert.equal(first.cancelled, true);
  view.api.update();
  assert.equal(second.cancelled, true);
  view.root.children[0].children[3].children[0].events.click();
  const third = view.scheduled[2];
  view.root.children[0].children[3].children[3].events.click();
  assert.equal(third.cancelled, true);
  view.root.children[0].children[3].children[0].events.click();
  const fourth = view.scheduled[3];
  view.api.clear();
  assert.equal(fourth.cancelled, true);
});

test('expiry returns focus to generation only when the focused control becomes disabled', () => {
  for (const target of ['review', 'copy', 'download', 'preview', 'clear', 'outside']) {
    const view = fixture(), content = view.root.children[0];
    const [generate, copy, download, clear] = content.children[3].children;
    generate.events.click(); confirm(view);
    const focused = { review: content.children[7].children[0], copy, download, clear,
      preview: content.children[4], outside: generate.document.createElement('button') }[target];
    focused.focus();
    view.setClock(601000);
    view.scheduled[0].callback();
    assert.equal(generate.document.activeElement, focused.disabled ? generate : focused, target);
    assert.equal(generate.document.activeElement.disabled, false);
  }
});

test('source changes during review or export return focus to generation without copying or downloading', async () => {
  for (const target of ['review', 'copy', 'download']) {
    const view = fixture({ downloadText: () => assert.fail('stale download') });
    const content = view.root.children[0], review = content.children[7].children[0];
    const [generate, copy, download] = content.children[3].children;
    generate.events.click();
    if (target !== 'review') confirm(view);
    const focused = { review, copy, download }[target];
    focused.focus();
    view.setSubs([{ node_count: 99 }]);
    if (target === 'review') confirm(view);
    else await focused.events.click();
    assert.equal(view.copied.length, 0);
    assert.equal(focused.disabled, true);
    assert.equal(generate.document.activeElement, generate);
    assert.equal(content.children[4].textContent, '');
  }
});

test('old expiry callbacks leave cleared and regenerated previews alone, even with identical content', () => {
  const view = fixture(), actions = view.root.children[0].children[3].children, status = view.root.children[1];
  actions[0].events.click();
  actions[3].events.click();
  const cleared = status.textContent;
  view.setClock(601000);
  view.scheduled[0].callback();
  assert.equal(status.textContent, cleared);
  actions[0].events.click();
  view.setClock(611000);
  actions[0].events.click(); confirm(view);
  view.setClock(1201000);
  view.scheduled[1].callback();
  assert.equal(view.scheduled.length, 3);
  assert.equal(actions[1].disabled, false);
  view.setClock(1211000);
  view.scheduled[2].callback();
  assert.equal(actions[1].disabled, true);
  assert.match(status.textContent, /审核窗口已过期/);
});

test('review expiry releases the busy state and retires outstanding copy results', async () => {
  for (const success of [true, false]) {
    let resolve;
    const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
    const [content, status] = view.root.children, actions = content.children[3], review = content.children[7].children[0];
    const [generate, copy, download] = actions.children;
    generate.events.click(); confirm(view);
    view.setClock(600999);
    const pending = copy.events.click();
    assert.equal(actions.attributes['aria-busy'], 'true');
    view.setClock(601000);
    view.scheduled[0].callback();
    const expired = status.textContent;
    assert.match(expired, /审核窗口已过期/);
    assert.equal(actions.attributes['aria-busy'], 'false');
    assert.equal(generate.disabled, false);
    assert.equal(review.checked, false);
    assert.equal(review.disabled, true);
    resolve(success); await pending;
    assert.equal(status.textContent, expired);
    assert.equal(copy.disabled, true);
    assert.equal(download.disabled, true);
  }
});

test('review confirmation rejects expired or changed previews before enabling export', () => {
  for (const change of [view => view.setClock(601000), view => view.setSubs([{ node_count: 99 }])]) {
    const view = fixture(), content = view.root.children[0], actions = content.children[3].children;
    actions[0].events.click();
    change(view);
    confirm(view);
    assert.equal(content.children[7].children[0].checked, false);
    assert.equal(content.children[7].children[0].disabled, true);
    assert.equal(actions[1].disabled, true);
    assert.match(view.root.children[1].textContent, /尚未确认|Nothing was confirmed/);
  }
});

test('clear removes the local preview and restores keyboard focus', () => {
  const view = fixture(), content = view.root.children[0], actions = content.children[3].children;
  actions[0].events.click(); confirm(view); actions[3].events.click();
  assert.equal(content.children[4].textContent, '');
  assert.equal(actions[1].disabled, true);
  assert.equal(actions[0].document.activeElement, actions[0]);
  assert.match(view.root.children[1].textContent, /不会被撤回|not revoked/);
});

test('copy and download share a busy lock and announce progress until completion', async () => {
  let resolve;
  const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
  const content = view.root.children[0], actionGroup = content.children[3], actions = actionGroup.children;
  actions[0].events.click(); confirm(view);
  const pending = actions[1].events.click();
  assert.equal(actions[1].disabled, true);
  assert.equal(actions[2].disabled, true);
  assert.equal(actions[3].disabled, true);
  assert.equal(actionGroup.attributes['aria-busy'], 'true');
  assert.match(view.root.children[1].textContent, /正在复制|Copying/);
  resolve(true); await pending;
  assert.equal(actionGroup.attributes['aria-busy'], 'false');
  assert.equal(actions[1].disabled, false);
  assert.match(view.root.children[1].textContent, /已复制|copied/);
});

test('an old completion cannot repaint after refreshed data invalidates the operation', async () => {
  let resolve;
  const view = fixture({ copyText: () => new Promise(done => { resolve = done; }) });
  const content = view.root.children[0], actionGroup = content.children[3], actions = actionGroup.children;
  actions[0].events.click(); confirm(view);
  const pending = actions[1].events.click();
  view.setSubs([{ node_count: 12 }]); view.api.update();
  assert.equal(actions[1].disabled, true);
  assert.match(view.root.children[1].textContent, /尚未生成|No snapshot generated/);
  resolve(true); await pending;
  assert.doesNotMatch(view.root.children[1].textContent, /已复制|copied/);
});
