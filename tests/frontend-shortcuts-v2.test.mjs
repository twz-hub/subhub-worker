import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-shortcuts-v2.js', import.meta.url), 'utf8');
class Element {
  constructor(tag, ownerDocument) { this.tagName = tag; this.ownerDocument = ownerDocument; this.parentNode = null; this.children = []; this.events = {}; this.value = ''; this.hidden = false; this._disabled = false; this.attributes = {}; this.selectionStart = 0; this.selectionEnd = 0; this.selectionDirection = 'none'; this.focusCalls = 0; this.rendered = true; }
  get disabled() { return this._disabled; }
  set disabled(value) {
    this._disabled = value;
    if (value && this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  get isConnected() { return this === this.ownerDocument?.documentElement || this.parentNode?.isConnected === true; }
  appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
  append(...children) { for (const child of children) this.appendChild(child); }
  replaceChildren(...children) { for (const child of [...this.children]) child.remove(); this.append(...children); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  contains(node) { return this === node || this.children.some(child => child.contains?.(node)); }
  closest(selector) {
    for (let node = this; node; node = node.parentNode) {
      if (selector.split(',').some(item => item.trim() === '[hidden]' && node.hidden || item.trim() === '[inert]' && node.inert || item.trim() === '[aria-hidden="true"]' && node.getAttribute('aria-hidden') === 'true')) return node;
    }
    return null;
  }
  getClientRects() {
    if (!this.isConnected || this.closest('[hidden]')) return [];
    for (let node = this; node; node = node.parentNode) if (!node.rendered) return [];
    return [{}];
  }
  focus() { if (this.disabled || !this.isConnected || this.closest('[hidden], [inert]')) return; this.focusCalls++; this.ownerDocument.activeElement = this; }
  setSelectionRange(start, end, direction = 'none') { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; }
  addEventListener(name, callback) { this.events[name] = callback; }
  remove() {
    if (this.parentNode) {
      if (this.contains(this.ownerDocument?.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
      this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    }
  }
}
function fixture(clipboard = { writeText: async () => {} }) {
  const document = { createElement: tag => new Element(tag, document), activeElement: null, hidden: false, visibilityState: 'visible' };
  document.documentElement = document.createElement('html');
  document.body = document.createElement('body');
  document.documentElement.appendChild(document.body);
  document.activeElement = document.body;
  const context = { document, navigator: { clipboard } }; runInNewContext(source, context);
  let epoch = 1, authorized = true;
  const preferences = { enabled: true, keys: { search: '/', next: 'n', previous: 'p', select: 'x', all: 'a' } };
  const api = context.SubHubPanelShortcutsV2;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getPreferences: () => preferences });
  const parent = document.createElement('main'); document.body.appendChild(parent);
  const root = api.mount(parent);
  return { api, root, parent, document, preferences, expire: () => { epoch++; }, revoke: () => { authorized = false; } };
}

function shortcutControls(root) {
  const actions = root.children[2].children.find(child => child.className === 'shortcut-discovery-controls');
  return { search: root.children[2].children[0], copy: actions.children[2], feedback: root.children[8] };
}
test('reference uses current valid mappings and safely falls back on malformed mappings', () => {
  const view = fixture();
  assert.equal(view.api.catalog(view.preferences)[1].key, 'n');
  assert.equal(view.api.catalog({ keys: { next: '<script>' } })[1].key, 'j');
  assert.equal(view.api.catalog({ enabled: false })[0].enabled, false);
});
test('reference redraw restores focus only to the matching control inside the panel', () => {
  const view = fixture();
  const all = node => [node, ...node.children.flatMap(all)];
  const find = (node, key) => all(node).find(item => item.getAttribute?.('data-shortcut-control') === key);
  const search = find(view.root, 'filter');
  search.value = 'next'; search.events.input();
  find(view.root, 'target').value = 'next'; find(view.root, 'target').events.change();
  find(view.root, 'scope').value = 'nodes'; find(view.root, 'scope').events.change();
  search.focus();
  view.api.update();
  const refreshedSearch = find(view.root, 'filter');
  assert.equal(view.document.activeElement, refreshedSearch);
  assert.equal(refreshedSearch.value, 'next');
  assert.equal(find(view.root, 'target').value, 'next');
  assert.equal(find(view.root, 'scope').value, 'nodes');

  const practice = find(view.root, 'practice');
  practice.focus();
  view.api.update();
  assert.equal(view.document.activeElement, find(view.root, 'practice'));

  const outside = view.document.createElement('button'); view.document.body.appendChild(outside); outside.focus();
  view.api.update();
  assert.equal(view.document.activeElement, outside);
});
test('reference redraw preserves the filter caret and selection direction', () => {
  const view = fixture();
  const all = node => [node, ...node.children.flatMap(all)];
  const findFilter = () => all(view.root).find(item => item.getAttribute?.('data-shortcut-control') === 'filter');
  const search = findFilter();
  search.value = 'next node'; search.setSelectionRange(1, 5, 'forward'); search.focus();
  view.api.update();
  const restored = findFilter();
  assert.equal(view.document.activeElement, restored);
  assert.equal(restored.selectionStart, 1);
  assert.equal(restored.selectionEnd, 5);
  assert.equal(restored.selectionDirection, 'forward');
});
test('applying a new mapping updates filtered rows and practice without losing controls or reporting a stale copy', async () => {
  let finish;
  const view = fixture({ writeText: () => new Promise(resolve => { finish = resolve; }) });
  const [, , controls, table, practice, , progress, , feedback] = view.root.children;
  const [search, targetLabel, actions] = controls.children;
  const target = targetLabel.children[0];
  search.value = '下一个节点'; search.events.input();
  view.document.activeElement = practice;
  const press = key => practice.events.keydown({ key, preventDefault() {}, stopPropagation() {} });
  press('p'); press('n');
  assert.match(progress.textContent, /2\/5/);
  target.value = 'next';
  const visibleKeys = () => table.children[2].children.map(row => row.children[0].textContent);
  assert.deepEqual(visibleKeys(), ['n']);
  const copying = actions.children[2].events.click();
  view.preferences.keys.next = 'j';
  view.api.syncPreferences();
  finish(); await copying;
  assert.equal(feedback.textContent, '');
  assert.equal(target.value, 'next');
  assert.equal(view.root.children[2], controls);
  assert.deepEqual(visibleKeys(), ['j']);
  assert.match(progress.textContent, /1\/5/);
  press('j');
  assert.match(progress.textContent, /2\/5/);
  view.api.clear(); view.api.syncPreferences();
  assert.equal(view.root.children.length, 0);
});
test('practice handles only explicit focused input and blocks propagation without executing actions', () => {
  const view = fixture(), practice = view.root.children[4], status = view.root.children[9];
  let blocked = 0;
  const event = { key: 'n', preventDefault() { blocked++; }, stopPropagation() { blocked++; } };
  practice.events.keydown(event); assert.equal(blocked, 0);
  view.document.activeElement = practice; practice.events.keydown(event);
  assert.equal(blocked, 2); assert.match(status.textContent, /仅练习/);
  view.expire(); practice.events.keydown(event); assert.equal(blocked, 2);
});
test('practice preserves modifiers, IME, repeated keys and Tab without cancelling browser behavior', () => {
  const view = fixture();
  const practice = view.root.children[4]; view.document.activeElement = practice;
  const status = view.root.children[5]; const originalStatus = status.textContent; let blocked = 0;
  const events = [
    { key: 'n', isComposing: true }, { key: 'n', keyCode: 229 }, { key: 'n', ctrlKey: true },
    { key: 'n', altKey: true }, { key: 'n', metaKey: true }, { key: 'n', shiftKey: true },
    { key: 'n', repeat: true }, { key: 'n', defaultPrevented: true }, { key: 'Tab' }, { key: 'Escape' },
  ];
  for (const event of events) practice.events.keydown({ ...event,
    preventDefault() { blocked++; }, stopPropagation() { blocked++; }, stopImmediatePropagation() { blocked++; },
  });
  assert.equal(blocked, 0);
  assert.equal(status.textContent, originalStatus);
});
test('practice recognizes the shifted question-mark help shortcut without triggering help', () => {
  const view = fixture(), practice = view.root.children[4], practiceStatus = view.root.children[9];
  view.document.activeElement = practice;
  let prevented = 0, stopped = 0;
  const event = { key: '?', shiftKey: true, preventDefault() { prevented++; }, stopPropagation() { stopped++; } };
  assert.equal(view.api.matchPractice(event, view.preferences).action, 'help');
  practice.events.keydown(event);
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
  assert.match(practiceStatus.textContent, /打开快捷键帮助：仅练习/);
  assert.doesNotMatch(practiceStatus.textContent, /已执行/);
  assert.equal(view.api.matchPractice({ key: 'n', shiftKey: true }, view.preferences), null);
});
test('practice can focus one node action and reports mismatches without executing them', () => {
  const view = fixture(), target = view.root.children[2].children[1].children[0];
  const practice = view.root.children[4], status = view.root.children[9];
  target.value = 'next'; target.events.change();
  view.document.activeElement = practice;
  let prevented = 0;
  practice.events.keydown({ key: 'x', preventDefault() { prevented++; }, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(prevented, 1);
  assert.match(status.textContent, /本次目标是“下一个节点”/);
  assert.match(status.textContent, /未执行操作/);
  practice.events.keydown({ key: 'n', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.match(status.textContent, /下一个节点：仅练习/);
  assert.match(view.root.children[6].textContent, /1\/5/);
});
test('select-all practice only accepts its current mapping and stays separate from unrestricted practice', () => {
  const view = fixture(), target = view.root.children[2].children[1].children[0];
  const [, , , , practice, , progress, , , status] = view.root.children;
  const unrestricted = target.children[0];
  const selectAll = target.children.find(option => option.textContent === '全选已渲染节点');
  assert.notEqual(selectAll.value, unrestricted.value);
  assert.equal(target.value, unrestricted.value);
  target.value = selectAll.value;
  target.events.change();
  view.document.activeElement = practice;
  const press = key => practice.events.keydown({ key, preventDefault() {}, stopPropagation() {} });
  press('n');
  assert.match(status.textContent, /本次目标是“全选已渲染节点”/);
  assert.match(progress.textContent, /0\/5/);
  press('a');
  assert.match(progress.textContent, /1\/5/);
  view.preferences.keys.all = 'g';
  view.api.syncPreferences();
  assert.equal(target.value, selectAll.value);
  press('a');
  assert.match(progress.textContent, /0\/5/);
  press('g');
  assert.match(status.textContent, /全选已渲染节点：仅练习/);
  assert.match(progress.textContent, /1\/5/);
  target.value = unrestricted.value;
  target.events.change();
  press('n');
  assert.match(progress.textContent, /2\/5/);
});
test('practice feedback does not overwrite the shortcut filter live region', () => {
  const view = fixture(), filterStatus = view.root.children[5], practiceStatus = view.root.children[9];
  const practice = view.root.children[4], search = view.root.children[2].children[0];
  search.value = '下一个节点'; search.events.input();
  const filteredAnnouncement = filterStatus.textContent;
  view.document.activeElement = practice;
  practice.events.keydown({ key: 'n', preventDefault() {}, stopPropagation() {} });
  assert.equal(filterStatus.textContent, filteredAnnouncement);
  assert.match(practiceStatus.textContent, /下一个节点：仅练习/);
  assert.equal(practiceStatus.attributes['aria-live'], 'polite');
});
test('practice consumes only listed unmodified keys and never runs actions', () => {
  const view = fixture(); const practice = view.root.children[4]; view.document.activeElement = practice;
  const status = view.root.children[5], practiceStatus = view.root.children[9], originalStatus = status.textContent; let blocked = 0;
  practice.events.keydown({ key: 'z', preventDefault() { blocked++; }, stopPropagation() { blocked++; } });
  assert.equal(blocked, 0);
  assert.equal(status.textContent, originalStatus);
  practice.events.keydown({ key: 'n', preventDefault() { blocked++; }, stopPropagation() { blocked++; } });
  assert.equal(blocked, 2); assert.match(practiceStatus.textContent, /仅练习/);
  assert.doesNotMatch(practiceStatus.textContent, /已执行|删除|测活|提交/);
  assert.equal(view.api.matchPractice({ key: 'k', ctrlKey: true }, view.preferences), null);
});
test('practice leaves unlisted printable keys and reserved dialogs untouched', () => {
  const view = fixture(); const practice = view.root.children[4]; view.document.activeElement = practice;
  practice.events.keydown({ key: 'Tab', preventDefault() { assert.fail('Tab must remain native'); } });
  practice.events.keydown({ key: 'Escape', preventDefault() { assert.fail('Escape must remain native'); } });
});
test('reference filtering displays an actionable empty state and source has no global listener or storage', () => {
  const view = fixture(), search = view.root.children[2].children[0];
  search.value = 'no such action'; search.events.input();
  assert.match(view.root.children[5].textContent, /没有匹配项/);
  assert.doesNotMatch(source, /fetch\s*\(|localStorage|sessionStorage|document\.addEventListener/);
});
test('scope and text filtering combine, and clearing restores reference without actions', () => {
  const view = fixture(), filters = view.root.children[2], controls = filters.children.find(child => child.className === 'shortcut-discovery-controls');
  const scope = controls.children[0].children[0], reset = controls.children[1];
  scope.value = 'global'; scope.events.change();
  assert.match(view.root.children[5].textContent, /4/);
  filters.children[0].value = '节点'; filters.children[0].events.input();
  assert.match(view.root.children[5].textContent, /没有匹配项/);
  reset.events.click();
  assert.equal(scope.value, 'all'); assert.equal(filters.children[0].value, '');
  assert.match(view.root.children[5].textContent, /10/);
});
test('Escape clears a nonempty shortcut filter without leaving the search field', () => {
  const view = fixture(), search = view.root.children[2].children[0], status = view.root.children[5];
  search.value = 'missing'; search.events.input();
  assert.match(status.textContent, /没有匹配项/);
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    search.events.keydown({ key: 'Escape', ...extra, preventDefault() { assert.fail('Escape is already handled'); } });
    assert.equal(search.value, 'missing');
  }
  let prevented = 0, stopped = 0;
  search.events.keydown({ key: 'Escape', preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(search.value, '');
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
  assert.match(status.textContent, /显示 10 项/);
  search.events.keydown({ key: 'Escape', preventDefault() { assert.fail('empty query should not consume Escape'); } });
});
test('practice tracks unique enabled node actions only and reset is session guarded', () => {
  const view = fixture(), practice = view.root.children[4], progress = view.root.children[6], reset = view.root.children[7];
  view.document.activeElement = practice;
  const press = key => practice.events.keydown({ key, preventDefault() {}, stopPropagation() {} });
  press('n'); press('n'); press('1');
  assert.match(progress.textContent, /1\/5/);
  view.preferences.enabled = false; press('p');
  assert.match(progress.textContent, /1\/5/);
  reset.events.click(); assert.match(progress.textContent, /0\/5/);
  view.preferences.enabled = true; press('p'); view.expire(); reset.events.click();
  assert.match(progress.textContent, /1\/5/);
  view.api.clear(); assert.equal(view.root.children.length, 0);
});

test('copy exports only the visible filtered shortcuts and reports clipboard failures actionably', async () => {
  let copied = '';
  const view = fixture({ writeText: async value => { copied = value; } });
  const controls = view.root.children[2].children.find(child => child.className === 'shortcut-discovery-controls');
  const search = view.root.children[2].children[0], copy = controls.children[2], feedback = view.root.children[8];
  search.value = '下一个节点'; search.events.input();
  await copy.events.click();
  assert.match(copied, /^n\t下一个节点\tnodes$/);
  assert.match(feedback.textContent, /已复制 1 项/);
  assert.doesNotMatch(copied, /删除|PRIVATE/);
  const unavailable = fixture({});
  await unavailable.root.children[2].children.find(child => child.className === 'shortcut-discovery-controls').children[2].events.click();
  assert.match(unavailable.root.children[8].textContent, /手动复制/);
  unavailable.api.clear();
});

test('copy blocks duplicate clipboard writes while pending and releases controls afterward', async () => {
  let finish, writes = 0;
  const view = fixture({ writeText: () => { writes++; return new Promise(resolve => { finish = resolve; }); } });
  const controls = view.root.children[2].children.find(child => child.className === 'shortcut-discovery-controls');
  const copy = controls.children[2];
  const first = copy.events.click();
  assert.equal(copy.disabled, true);
  assert.equal(copy.attributes['aria-busy'], 'true');
  await copy.events.click();
  assert.equal(writes, 1);
  finish();
  await first;
  assert.equal(copy.disabled, false);
  assert.equal(copy.attributes['aria-busy'], 'false');
  assert.match(view.root.children[8].textContent, /已复制 10 项/);
});

test('shortcut copy restores released keyboard focus after clipboard success or rejection', async () => {
  for (const outcome of ['success', 'reject']) for (const destination of ['body', 'document', 'detached']) {
    let resolveWrite, rejectWrite;
    const write = new Promise((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
    const view = fixture({ writeText: () => write });
    const { copy, feedback } = shortcutControls(view.root);
    copy.focus();
    const pending = copy.events.click();
    const context = `${outcome}/${destination}`;
    assert.equal(copy.disabled, true, context);
    assert.equal(view.document.activeElement, view.document.body, context);
    if (destination === 'document') view.document.activeElement = view.document.documentElement;
    else if (destination === 'detached') view.document.activeElement = view.document.createElement('input');
    if (outcome === 'reject') rejectWrite(new Error('clipboard denied'));
    else resolveWrite();
    await pending;
    assert.equal(copy.disabled, false, context);
    assert.equal(copy.getAttribute('aria-busy'), 'false', context);
    assert.equal(view.document.activeElement, copy, context);
    assert.equal(copy.focusCalls, 2, context);
    assert.match(feedback.textContent, outcome === 'success' ? /已复制 10 项/ : /手动复制/, context);
  }
});

test('shortcut copy falls back to search when a live preference sync removes every matching row', async () => {
  for (const outcome of ['success', 'reject']) {
    let resolveWrite, rejectWrite;
    const write = new Promise((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
    const view = fixture({ writeText: () => write });
    const { search, copy, feedback } = shortcutControls(view.root);
    view.preferences.keys.next = 'z'; view.api.syncPreferences();
    search.value = 'z'; search.events.input();
    assert.equal(copy.disabled, false, outcome);
    copy.focus();
    const pending = copy.events.click();
    assert.equal(view.document.activeElement, view.document.body, outcome);
    view.preferences.keys.next = 'n'; view.api.syncPreferences();
    assert.equal(copy.disabled, true, outcome);
    assert.match(view.root.children[5].textContent, /没有匹配项/, outcome);
    if (outcome === 'reject') rejectWrite(new Error('clipboard denied'));
    else resolveWrite();
    await pending;
    assert.equal(copy.disabled, true, outcome);
    assert.equal(view.document.activeElement, search, outcome);
    assert.equal(feedback.textContent, '', outcome);
    search.value = ''; search.events.input();
    assert.equal(copy.disabled, false, outcome);
  }
});

test('shortcut copy completion never steals external focus or revives hidden and obsolete controls', async () => {
  const scenarios = ['external', 'unfocused', 'retained', 'hidden-root', 'hidden-parent', 'inert', 'aria-hidden', 'css-hidden', 'hidden-document', 'visibility-hidden', 'disconnected', 'clear', 'clear-update', 'clear-remount', 'new-epoch', 'authorization-loss'];
  for (const outcome of ['success', 'reject']) for (const scenario of scenarios) {
    let resolveWrite, rejectWrite;
    const write = new Promise((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
    const view = fixture({ writeText: () => write });
    const { copy } = shortcutControls(view.root);
    if (scenario !== 'unfocused') copy.focus();
    const pending = copy.events.click(), focusCalls = copy.focusCalls;
    if (scenario === 'external') {
      const outside = view.document.createElement('input'); view.document.body.appendChild(outside); outside.focus();
    } else if (scenario === 'retained') view.document.activeElement = copy;
    else if (scenario === 'hidden-root') view.root.hidden = true;
    else if (scenario === 'hidden-parent') view.parent.hidden = true;
    else if (scenario === 'inert') view.parent.inert = true;
    else if (scenario === 'aria-hidden') view.parent.setAttribute('aria-hidden', 'true');
    else if (scenario === 'css-hidden') view.parent.rendered = false;
    else if (scenario === 'hidden-document') view.document.hidden = true;
    else if (scenario === 'visibility-hidden') view.document.visibilityState = 'hidden';
    else if (scenario === 'disconnected') view.parent.remove();
    else if (scenario === 'clear') view.api.clear();
    else if (scenario === 'clear-update') { view.api.clear(); view.api.update(); }
    else if (scenario === 'clear-remount') { view.api.clear(); view.api.mount(view.parent); }
    else if (scenario === 'new-epoch') view.expire();
    else if (scenario === 'authorization-loss') view.revoke();
    const active = view.document.activeElement;
    if (outcome === 'reject') rejectWrite(new Error('clipboard denied'));
    else resolveWrite();
    await pending;
    const context = `${outcome}/${scenario}`;
    assert.equal(view.document.activeElement, active, context);
    assert.equal(copy.focusCalls, focusCalls, context);
  }
});

test('an obsolete shortcut copy cannot release or focus a replacement copy after remount', async () => {
  for (const outcome of ['success', 'reject']) {
    let resolveFirst, rejectFirst, resolveSecond, writes = 0;
    const firstWrite = new Promise((resolve, reject) => { resolveFirst = resolve; rejectFirst = reject; });
    const secondWrite = new Promise(resolve => { resolveSecond = resolve; });
    const view = fixture({ writeText: () => ++writes === 1 ? firstWrite : secondWrite });
    const previous = shortcutControls(view.root);
    previous.copy.focus();
    const obsoleteCopy = previous.copy.events.click();
    view.api.clear();
    const replacement = shortcutControls(view.api.mount(view.parent));
    replacement.copy.focus();
    const currentCopy = replacement.copy.events.click();
    assert.equal(view.document.activeElement, view.document.body, outcome);
    if (outcome === 'reject') rejectFirst(new Error('clipboard denied'));
    else resolveFirst();
    await obsoleteCopy;
    assert.equal(replacement.copy.disabled, true, outcome);
    assert.equal(replacement.copy.getAttribute('aria-busy'), 'true', outcome);
    assert.equal(replacement.feedback.textContent, '', outcome);
    assert.equal(view.document.activeElement, view.document.body, outcome);
    resolveSecond(); await currentCopy;
    assert.equal(replacement.copy.disabled, false, outcome);
    assert.equal(view.document.activeElement, replacement.copy, outcome);
    assert.match(replacement.feedback.textContent, /已复制 10 项/, outcome);
  }
});
