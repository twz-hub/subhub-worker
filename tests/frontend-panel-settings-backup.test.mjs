import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-settings-backup.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/panel-settings-backup.css', import.meta.url), 'utf8');

function createLockManager() {
  let tail = Promise.resolve();
  return { request(name, options, callback) {
    const result = tail.then(() => callback({ name, mode: options.mode }));
    tail = result.then(() => undefined, () => undefined);
    return result;
  } };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function fixture(options = {}) {
  const storage = options.storage || new Map(options.initialStorage || []), events = {};
  const makeElement = () => {
    let disabled = false;
    return { children: [], attributes: {}, events: {}, dataset: {}, parentNode: null, value: '', textContent: '', checked: false,
    get disabled() { return disabled; },
    set disabled(value) { disabled = Boolean(value); if (disabled && document.activeElement === this) document.activeElement = document.body; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    append(...children) { for (const child of children) this.appendChild(child); },
    replaceChildren(...children) { this.children = []; for (const child of children) this.appendChild(child); },
    addEventListener(name, callback) { this.events[name] = callback; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    focus() { if (!this.disabled && !this.hidden) document.activeElement = this; },
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; },
  }; };
  const document = { createElement: makeElement, activeElement: null };
  document.body = makeElement(); document.activeElement = document.body;
  let authorized = true, epoch = 1;
  const appearance = { version: 2, preferences: { theme: 'dark', density: 'comfortable', language: 'zh-CN', motion: 'system' } };
  const shortcuts = { enabled: true, keys: { search: '/', next: 'j', previous: 'k', select: 'x', all: 'a' } };
  const calls = { appearance: [], shortcuts: [] };
  const normalizeAppearance = value => value && value.version === 2 && Object.keys(value).length === 2 &&
    value.preferences && Object.keys(value.preferences).length === 4 && ['dark', 'light', 'system'].includes(value.preferences.theme) &&
    ['comfortable', 'compact'].includes(value.preferences.density) && ['zh-CN', 'en'].includes(value.preferences.language) &&
    ['system', 'reduce'].includes(value.preferences.motion) ? value : null;
  const normalizeShortcuts = value => value && typeof value.enabled === 'boolean' && value.keys && Object.keys(value).length === 2 &&
    Object.keys(value.keys).length === 5 && ['search', 'next', 'previous', 'select', 'all'].every(key => typeof value.keys[key] === 'string' && /^[a-z/]$/.test(value.keys[key])) &&
    new Set(Object.values(value.keys)).size === 5 ? value : null;
  let pendingAppearance = null;
  const prefs = { snapshot: () => appearance, normalize: normalizeAppearance,
    previewImport(value) { calls.appearance.push(['preview', value]); pendingAppearance = normalizeAppearance(JSON.parse(value)); return pendingAppearance; },
    applyImport() {
      calls.appearance.push(['apply']);
      if (!pendingAppearance) return false;
      Object.assign(appearance.preferences, pendingAppearance.preferences);
      language = pendingAppearance.preferences.language;
      pendingAppearance = null;
      return true;
    } };
  const keys = { snapshot: () => shortcuts, normalize: normalizeShortcuts, configure(value) {
    calls.shortcuts.push(value);
    if (options.failShortcuts || !normalizeShortcuts(value)) return false;
    shortcuts.enabled = value.enabled; Object.assign(shortcuts.keys, value.keys); return true;
  } };
  let language = 'zh-CN';
  const window = { SubHubPanelPreferences: prefs, SubHubKeyboardShortcuts: keys,
    SubHubI18n: { getLang: () => language, setLang(value) { language = value; } } };
  const localStorage = { getItem(key) { return storage.get(key) ?? null; }, setItem(key, value) { if (options.blocked) throw new Error('blocked'); storage.set(key, value); }, removeItem(key) { if (options.blocked) throw new Error('blocked'); storage.delete(key); } };
  const lockManager = Object.hasOwn(options, 'lockManager') ? options.lockManager : createLockManager();
  const context = { window, document, localStorage, navigator: { locks: lockManager } };
  runInNewContext(source, context);
  const api = context.SubHubPanelSettingsBackup;
  const bind = () => api.bind({ authorized: () => authorized, epoch: () => epoch, copyText: options.copyText });
  bind();
  const parent = makeElement(), root = api.mount(parent);
  document.body.appendChild(parent);
  return { api, root, parent, storage, localStorage, calls, document, makeElement, appearance, shortcuts,
    bind, setAuth: value => { authorized = value; }, setEpoch: value => { epoch = value; }, getLanguage: () => language };
}
const descendants = element => [element, ...(element.children || []).flatMap(descendants)];
const checkpointControl = (root, name) => descendants(root).find(element => element.dataset?.settingsCheckpointControl === name);
const checkpointSection = (root, name) => descendants(root).find(element => element.dataset?.settingsCheckpointSection === name);
const remount = (view, epoch = 2) => {
  view.setAuth(false); view.api.clear(); view.setEpoch(epoch); view.setAuth(true); view.bind();
  view.root = view.api.mount(view.parent);
};

test('backup accepts only a bounded appearance-and-shortcuts envelope and confirms before applying', async () => {
  const view = fixture(), value = view.api.capture();
  const output = view.root.children[4];
  assert.equal(output.tabIndex, -1);
  assert.equal(view.api.normalize({ ...value, token: 'secret' }), null);
  assert.equal(view.api.normalize({ ...value, nodes: [] }), null);
  assert.equal(view.api.normalize({ ...value, appearance: { ...value.appearance, preferences: { ...value.appearance.preferences, token: 'secret' } } }), null);
  assert.equal(view.api.normalize({ ...value, shortcuts: { ...value.shortcuts, keys: { ...value.shortcuts.keys, all: 'j' } } }), null);
  assert.equal(view.api.preview(JSON.stringify({ ...value, credential: 'secret' })), null);
  assert.equal(view.api.preview('x'.repeat(8193)), null);
  const serialized = JSON.stringify(value);
  assert.ok(view.api.preview(serialized));
  assert.equal(output.tabIndex, 0);
  assert.equal(view.calls.appearance.length, 0);
  assert.equal(await view.api.restore(), true);
  assert.equal(view.calls.appearance[0][0], 'preview');
  assert.equal(view.calls.appearance[1][0], 'apply');
  assert.equal(view.calls.shortcuts.length, 1);
  assert.equal(view.root.children[3].children.at(-1).disabled, true);
});

test('local snapshot is whitelisted, checkpoints are bounded separately, and deletion is explicitly confirmed', async () => {
  const view = fixture();
  assert.equal(await view.api.saveLocal(), true);
  assert.deepEqual([...view.storage.keys()].sort(), ['subhub_panel_backup_history_v1', 'subhub_panel_backup_v1']);
  const history = JSON.parse(view.storage.get('subhub_panel_backup_history_v1'));
  assert.equal(history.schema, 'subhub.settings-backup-history.v1');
  assert.equal(history.checkpoints.length, 1);
  assert.ok(view.api.loadLocal());
  assert.equal(await view.api.clearLocal(), false);
  assert.equal(view.storage.size, 2);
  assert.equal(await view.api.clearLocal(), true);
  assert.equal(view.storage.size, 0);
});

test('editing, session change, or authorization loss prevents applying a stale preview', async () => {
  const view = fixture(), serialized = JSON.stringify(view.api.capture());
  view.api.preview(serialized);
  const output = view.root.children[4];
  assert.equal(output.tabIndex, 0);
  const input = view.root.children[2].children[0];
  input.events.input();
  assert.equal(output.textContent, '');
  assert.equal(output.tabIndex, -1);
  view.api.preview(serialized);
  view.setEpoch(2);
  assert.equal(await view.api.restore(), false);
  assert.equal(view.calls.appearance.length, 0);
  view.setEpoch(1); view.api.preview(serialized); view.setAuth(false);
  assert.equal(await view.api.restore(), false);
  assert.equal(view.calls.appearance.length, 0);
});

test('mount guards handlers against stale epochs and storage errors are actionable', async () => {
  const view = fixture({ blocked: true });
  assert.equal(await view.api.saveLocal(), false);
  assert.match(view.root.children[5].textContent, /写入未完成且无法核实回滚/);
  const buttons = view.root.children[3].children;
  view.setEpoch(2);
  await buttons[0].events.click();
  assert.equal(view.storage.size, 0);
  view.api.clear();
  assert.equal(view.parent.children.length, 0);
  view.setEpoch(3);
  const remounted = view.api.mount(view.parent);
  assert.notEqual(remounted, view.root);
  assert.equal(view.parent.children.length, 1);
});

test('checkpoint history is a strict five-entry UTF-8-bounded archive', async () => {
  const view = fixture();
  const shortcutKeys = ['b', 'c', 'd', 'e', 'f', 'g', 'h'];
  for (const [index, next] of shortcutKeys.entries()) {
    view.appearance.preferences.theme = ['light', 'system', 'dark'][index % 3];
    view.shortcuts.keys.next = next;
    assert.equal(await view.api.saveLocal(), true);
  }
  const serialized = view.storage.get('subhub_panel_backup_history_v1');
  const archive = JSON.parse(serialized);
  assert.equal(archive.checkpoints.length, 5);
  assert.ok(Buffer.byteLength(serialized) <= 24576);
  assert.deepEqual(Object.keys(archive).sort(), ['checkpoints', 'schema', 'version']);
  assert.ok(archive.checkpoints.every(item => Object.keys(item).sort().join(',') === 'at,backup'));
  assert.doesNotMatch(serialized, /account|node|token|credential/i);
});

test('checkpoint diff can restore appearance only and snapshots the live state first', async () => {
  const view = fixture();
  await view.api.saveLocal();
  view.appearance.preferences.theme = 'light';
  view.shortcuts.keys.next = 'b';
  await view.api.saveLocal();
  view.appearance.preferences.theme = 'system';
  view.shortcuts.keys.next = 'c';

  const select = checkpointControl(view.root, 'select');
  select.value = '1'; select.events.change();
  const restoreAppearance = checkpointSection(view.root, 'appearance');
  const restoreShortcuts = checkpointSection(view.root, 'shortcuts');
  restoreShortcuts.checked = false; restoreShortcuts.events.change();
  const restore = checkpointControl(view.root, 'restore');
  await restore.events.click();
  const panel = descendants(view.root).find(element => element.className === 'panel-settings-backup-checkpoints');
  assert.match(panel.children[6].textContent, /当前设置有 .* 项差异/);
  assert.match(descendants(panel).map(item => item.textContent).join(' '), /theme: system → dark/);
  assert.equal(view.calls.appearance.length, 0, 'preview does not apply settings');
  assert.equal(view.calls.shortcuts.length, 0);

  await restore.events.click();
  assert.deepEqual(view.calls.appearance.map(call => call[0]), ['preview', 'apply']);
  assert.equal(view.calls.shortcuts.length, 0, 'unchecked shortcut section is untouched');
  const checkpoints = JSON.parse(view.storage.get('subhub_panel_backup_history_v1')).checkpoints;
  assert.equal(checkpoints.length, 3);
  assert.equal(checkpoints[0].backup.appearance.preferences.theme, 'system', 'pre-restore live appearance remains recoverable');
  assert.equal(checkpoints[0].backup.shortcuts.keys.next, 'c');
  assert.equal(view.storage.get('subhub_panel_backup_v1'), JSON.stringify({ version: 1,
    appearance: { version: 2, preferences: { theme: 'light', density: 'comfortable', language: 'zh-CN', motion: 'system' } },
    shortcuts: { enabled: true, keys: { search: '/', next: 'b', previous: 'k', select: 'x', all: 'a' } } }, null, 2),
  'automatic recovery point does not silently replace the explicit latest backup');
  assert.equal(restoreAppearance.checked, true);
});

test('checkpoint preview expires when live settings change before confirmation', async () => {
  const view = fixture();
  await view.api.saveLocal();
  view.appearance.preferences.theme = 'light'; await view.api.saveLocal();
  const select = checkpointControl(view.root, 'select'); select.value = '1'; select.events.change();
  const restore = checkpointControl(view.root, 'restore'); restore.events.click();
  view.appearance.preferences.theme = 'system';
  await restore.events.click();
  assert.equal(view.calls.appearance.length, 0);
  assert.equal(view.calls.shortcuts.length, 0);
  assert.match(view.root.children[5].textContent, /当前设置或恢复分区已变化/);
});

test('checkpoint restore can select shortcuts only and focuses the available selector after success', async () => {
  const view = fixture();
  await view.api.saveLocal();
  view.shortcuts.enabled = false;
  view.shortcuts.keys.next = 'b';
  await view.api.saveLocal();
  view.shortcuts.enabled = true;
  view.shortcuts.keys.next = 'c';
  const select = checkpointControl(view.root, 'select'); select.value = '1'; select.events.change();
  checkpointSection(view.root, 'appearance').checked = false;
  checkpointSection(view.root, 'appearance').events.change();
  const restore = checkpointControl(view.root, 'restore');
  restore.focus();
  restore.events.click(); await restore.events.click();
  assert.equal(view.calls.appearance.length, 0);
  assert.equal(view.calls.shortcuts.length, 1);
  assert.equal(restore.disabled, true);
  assert.equal(select.disabled, false);
  assert.equal(view.document.activeElement, select);
  assert.match(view.root.children[5].textContent, /已恢复快捷键/);
});

for (const section of ['appearance', 'both']) {
  test(`successful ${section} checkpoint restore does not focus a disabled action`, async () => {
    const view = fixture();
    await view.api.saveLocal();
    view.appearance.preferences.theme = 'light'; view.shortcuts.keys.next = 'b';
    const select = checkpointControl(view.root, 'select'); select.value = '0'; select.events.change();
    if (section === 'appearance') {
      const shortcutChoice = checkpointSection(view.root, 'shortcuts');
      shortcutChoice.checked = false; shortcutChoice.events.change();
    }
    const restore = checkpointControl(view.root, 'restore'); restore.focus();
    restore.events.click(); await restore.events.click();
    assert.equal(view.appearance.preferences.theme, 'dark');
    assert.equal(restore.disabled, true);
    assert.equal(view.document.activeElement, select);
    assert.equal(view.document.activeElement.disabled, false);
  });
}

test('deleting the final checkpoint focuses saving rather than the now-disabled selector', async () => {
  const view = fixture(); await view.api.saveLocal();
  const select = checkpointControl(view.root, 'select'); select.value = '0'; select.events.change();
  const remove = checkpointControl(view.root, 'remove'); remove.focus();
  await remove.events.click(); await remove.events.click();
  assert.equal(select.disabled, true);
  assert.equal(remove.disabled, true);
  assert.equal(view.document.activeElement, view.root.children[3].children[0]);
  assert.equal(view.document.activeElement.disabled, false);
});

test('checkpoint completion does not steal focus moved outside while waiting for its lock', async () => {
  const lockManager = createLockManager(), view = fixture({ lockManager });
  await view.api.saveLocal(); view.shortcuts.keys.next = 'b';
  const select = checkpointControl(view.root, 'select'); select.value = '0'; select.events.change();
  const restore = checkpointControl(view.root, 'restore'); restore.focus(); restore.events.click();
  const holder = deferred();
  const held = lockManager.request('subhub.panel-settings-backup.v1', { mode: 'exclusive' }, () => holder.promise);
  const restoring = restore.events.click();
  const outside = view.makeElement(); view.document.body.appendChild(outside); outside.focus();
  holder.resolve(); await held; assert.equal(await restoring, true);
  assert.equal(view.document.activeElement, outside);
});

test('partial checkpoint restore reports exactly which section completed and keeps recovery state', async () => {
  const view = fixture({ failShortcuts: true });
  await view.api.saveLocal();
  view.appearance.preferences.theme = 'light'; view.shortcuts.keys.next = 'b'; await view.api.saveLocal();
  const select = checkpointControl(view.root, 'select'); select.value = '1'; select.events.change();
  const restore = checkpointControl(view.root, 'restore'); restore.events.click();
  assert.equal(await view.api.restore(), false);
  assert.equal(view.calls.appearance.at(-1)[0], 'apply');
  assert.equal(view.calls.shortcuts.length, 1);
  assert.match(view.root.children[5].textContent, /外观已应用，但快捷键未完成.*检查点已保存/);
  assert.equal(JSON.parse(view.storage.get('subhub_panel_backup_history_v1')).checkpoints.length, 2);
});

test('checkpoint confirmation expires on authorization epoch change', async () => {
  const view = fixture();
  await view.api.saveLocal(); view.appearance.preferences.theme = 'light'; await view.api.saveLocal();
  const select = checkpointControl(view.root, 'select'); select.value = '1'; select.events.change();
  checkpointControl(view.root, 'restore').events.click();
  const result = view.api.restore();
  view.setEpoch(2);
  assert.equal(await result, false);
  assert.equal(view.calls.appearance.length, 0);
  assert.equal(view.calls.shortcuts.length, 0);
});

test('checkpoint deletion is exact, confirmed, and expires after a cross-tab change', async () => {
  const view = fixture();
  view.appearance.preferences.theme = 'light'; await view.api.saveLocal();
  view.appearance.preferences.theme = 'dark'; await view.api.saveLocal();
  const select = checkpointControl(view.root, 'select'); select.value = '1'; select.events.change();
  const remove = checkpointControl(view.root, 'remove');
  assert.equal(await remove.events.click(), false);
  assert.equal(remove.textContent, '再次确认删除检查点');
  assert.equal(view.storage.has('subhub_panel_backup_history_v1'), true);
  remove.focus();
  await remove.events.click();
  assert.match(view.root.children[5].textContent, /所选检查点已删除/);
  assert.equal(JSON.parse(view.storage.get('subhub_panel_backup_history_v1')).checkpoints.length, 1);
  assert.equal(view.document.activeElement, select);
  assert.equal(view.storage.get('subhub_panel_backup_v1') !== null, true, 'deleting history preserves the latest standalone backup');

  const second = fixture(); await second.api.saveLocal();
  const latest = JSON.parse(second.storage.get('subhub_panel_backup_history_v1'));
  latest.checkpoints.push(...latest.checkpoints);
  second.storage.set('subhub_panel_backup_history_v1', JSON.stringify(latest));
  assert.equal(await second.api.saveLocal(), false);
  assert.equal(JSON.parse(second.storage.get('subhub_panel_backup_history_v1')).checkpoints.length, 2,
    'an externally changed and invalid archive is preserved without truncation');
});

test('manual v1 import creates a recoverable current checkpoint without replacing its source backup', async () => {
  const view = fixture();
  await view.api.saveLocal();
  const previous = view.storage.get('subhub_panel_backup_v1');
  view.appearance.preferences.theme = 'light';
  const imported = JSON.stringify({ version: 1,
    appearance: { version: 2, preferences: { theme: 'dark', density: 'comfortable', language: 'zh-CN', motion: 'system' } },
    shortcuts: view.shortcuts });
  view.api.preview(imported);
  assert.equal(await view.api.restore(), true);
  assert.equal(view.storage.get('subhub_panel_backup_v1'), previous, 'manual migration does not overwrite the explicit backup file');
  assert.equal(JSON.parse(view.storage.get('subhub_panel_backup_history_v1')).checkpoints[0].backup.appearance.preferences.theme, 'light');
});

test('manual import confirmation expires when current settings change after preview', async () => {
  const view = fixture();
  const imported = JSON.stringify({ version: 1,
    appearance: { version: 2, preferences: { theme: 'light', density: 'comfortable', language: 'en', motion: 'reduce' } },
    shortcuts: { enabled: false, keys: { search: 's', next: 'n', previous: 'p', select: 'x', all: 'a' } } });
  assert.ok(view.api.preview(imported));
  view.appearance.preferences.theme = 'system';
  assert.equal(await view.api.restore(), false);
  assert.equal(view.calls.appearance.length, 0);
  assert.equal(view.calls.shortcuts.length, 0);
  assert.match(view.root.children[5].textContent, /预览后当前设置已变化/);
  assert.equal(view.storage.size, 0, 'expired confirmation does not create recovery history');
});

test('cross-tab saves serialize under one origin lock and stale tabs cannot overwrite', async () => {
  const storage = new Map(), lockManager = createLockManager();
  const first = fixture({ storage, lockManager });
  const second = fixture({ storage, lockManager });
  first.appearance.preferences.theme = 'light';
  second.appearance.preferences.theme = 'system';
  const [firstSaved, secondSaved] = await Promise.all([first.api.saveLocal(), second.api.saveLocal()]);
  assert.equal(firstSaved, true);
  assert.equal(secondSaved, false);
  const latest = JSON.parse(storage.get('subhub_panel_backup_v1'));
  assert.equal(latest.appearance.preferences.theme, 'light');
  const archive = JSON.parse(storage.get('subhub_panel_backup_history_v1'));
  assert.equal(archive.checkpoints.length, 1);
  assert.equal(archive.checkpoints[0].backup.appearance.preferences.theme, 'light');
  assert.match(second.root.children[5].textContent, /其他标签页更改了本地备份与检查点/);
});

for (const nextEpoch of [1, 2]) {
  test(`a queued save cannot write into a remounted panel with epoch ${nextEpoch}`, async () => {
    const lockManager = createLockManager(), view = fixture({ lockManager });
    await view.api.saveLocal();
    const holder = deferred();
    const held = lockManager.request('subhub.panel-settings-backup.v1', { mode: 'exclusive' }, () => holder.promise);
    const saving = view.api.saveLocal();
    remount(view, nextEpoch); view.appearance.preferences.theme = 'light';
    view.api.preview(JSON.stringify(view.api.capture()));
    const previousStorage = [...view.storage], message = view.root.children[5].textContent;
    holder.resolve(); await held;
    assert.equal(await saving, false);
    assert.deepEqual([...view.storage], previousStorage);
    assert.equal(view.root.children[3].children.at(-1).disabled, false);
    assert.equal(view.root.children[5].textContent, message);
  });
}

for (const operation of ['backup', 'checkpoint']) {
  test(`an old queued ${operation} deletion cannot confirm the new session's first click`, async () => {
    const lockManager = createLockManager(), view = fixture({ lockManager });
    await view.api.saveLocal();
    const selectCheckpoint = () => {
      const select = checkpointControl(view.root, 'select'); select.value = '0'; select.events.change();
    };
    if (operation === 'checkpoint') selectCheckpoint();
    const remove = () => operation === 'backup' ? view.api.clearLocal() : checkpointControl(view.root, 'remove').events.click();
    const holder = deferred();
    const held = lockManager.request('subhub.panel-settings-backup.v1', { mode: 'exclusive' }, () => holder.promise);
    const oldRemoval = remove();
    remount(view);
    if (operation === 'checkpoint') selectCheckpoint();
    const previousStorage = [...view.storage], newRemoval = remove();
    holder.resolve(); await held;
    assert.equal(await oldRemoval, false);
    assert.equal(await newRemoval, false);
    assert.deepEqual([...view.storage], previousStorage);
    assert.match(view.root.children[5].textContent, operation === 'backup' ? /再次点击/ : /再次确认前不会写入/);
  });
}

test('an old queued restore cannot invalidate a new session preview', async () => {
  const lockManager = createLockManager(), view = fixture({ lockManager });
  const oldPreview = JSON.stringify(view.api.capture()); view.api.preview(oldPreview);
  const holder = deferred();
  const held = lockManager.request('subhub.panel-settings-backup.v1', { mode: 'exclusive' }, () => holder.promise);
  const restoring = view.api.restore();
  remount(view); view.appearance.preferences.theme = 'light';
  view.api.preview(JSON.stringify(view.api.capture()));
  const message = view.root.children[5].textContent, preview = view.root.children[4].textContent;
  holder.resolve(); await held;
  assert.equal(await restoring, false);
  assert.equal(view.root.children[3].children.at(-1).disabled, false);
  assert.equal(view.root.children[4].textContent, preview);
  assert.equal(view.root.children[5].textContent, message);
  assert.equal(view.calls.appearance.length, 0);
});

test('a replaced same-session preview survives an older queued restore', async () => {
  const lockManager = createLockManager(), view = fixture({ lockManager });
  view.api.preview(JSON.stringify(view.api.capture()));
  const holder = deferred();
  const held = lockManager.request('subhub.panel-settings-backup.v1', { mode: 'exclusive' }, () => holder.promise);
  const restoring = view.api.restore();
  view.appearance.preferences.theme = 'light'; view.api.preview(JSON.stringify(view.api.capture()));
  holder.resolve(); await held;
  assert.equal(await restoring, false);
  assert.equal(view.root.children[3].children.at(-1).disabled, false);
  assert.equal(view.calls.appearance.length, 0);
});

test('a rejected old lock does not overwrite the new panel status', async () => {
  const request = deferred(), view = fixture({ lockManager: { request: () => request.promise } });
  const saving = view.api.saveLocal();
  remount(view); view.api.preview(JSON.stringify(view.api.capture()));
  const message = view.root.children[5].textContent;
  request.reject(new Error('lock-unavailable'));
  assert.equal(await saving, false);
  assert.equal(view.root.children[3].children.at(-1).disabled, false);
  assert.equal(view.root.children[5].textContent, message);
});

test('a valid current-session operation still runs after waiting for the storage lock', async () => {
  const lockManager = createLockManager(), view = fixture({ lockManager }), holder = deferred();
  const held = lockManager.request('subhub.panel-settings-backup.v1', { mode: 'exclusive' }, () => holder.promise);
  view.appearance.preferences.theme = 'light'; const saving = view.api.saveLocal();
  holder.resolve(); await held;
  assert.equal(await saving, true);
  assert.equal(JSON.parse(view.storage.get('subhub_panel_backup_v1')).appearance.preferences.theme, 'light');
});

test('writes fail closed when cross-tab locks are unavailable', async () => {
  const view = fixture({ lockManager: null });
  assert.equal(await view.api.saveLocal(), false);
  assert.equal(view.storage.size, 0);
  assert.match(view.root.children[5].textContent, /不支持跨标签安全锁/);
});

test('storage failure rolls back the newly written history and keeps the last backup', async () => {
  const view = fixture();
  await view.api.saveLocal();
  const previous = view.storage.get('subhub_panel_backup_v1');
  const history = view.storage.get('subhub_panel_backup_history_v1');
  view.appearance.preferences.theme = 'light';
  const blockedKey = 'subhub_panel_backup_v1';
  const originalSet = view.storage.set.bind(view.storage);
  view.storage.set = (key, value) => { if (key === blockedKey) throw new Error('quota'); return originalSet(key, value); };
  assert.equal(await view.api.saveLocal(), false);
  assert.equal(view.storage.get('subhub_panel_backup_v1'), previous);
  assert.equal(view.storage.get('subhub_panel_backup_history_v1'), history);
});

test('failed history rollback disables history and reports uncertain storage accurately', async () => {
  const view = fixture();
  await view.api.saveLocal();
  const previous = view.storage.get('subhub_panel_backup_v1');
  const oldHistory = view.storage.get('subhub_panel_backup_history_v1');
  view.appearance.preferences.theme = 'light';
  const originalSetItem = view.localStorage.setItem;
  view.localStorage.setItem = (storageKey, value) => {
    if (storageKey === 'subhub_panel_backup_v1' || storageKey === 'subhub_panel_backup_history_v1' && value === oldHistory) throw new Error('quota');
    return originalSetItem(storageKey, value);
  };
  assert.equal(await view.api.saveLocal(), false);
  assert.equal(view.storage.get('subhub_panel_backup_v1'), previous);
  assert.notEqual(view.storage.get('subhub_panel_backup_history_v1'), oldHistory);
  assert.match(view.root.children[5].textContent, /无法核实回滚/);
  assert.equal(checkpointControl(view.root, 'restore').disabled, true);
});

test('corrupt history is retained and blocks writes; external edits invalidate a preview', async () => {
  const raw = JSON.stringify({ schema: 'subhub.settings-backup-history.v1', version: 1, checkpoints: [], secret: 'untouched' });
  const blocked = fixture({ initialStorage: [['subhub_panel_backup_history_v1', raw]] });
  assert.equal(await blocked.api.saveLocal(), false);
  assert.equal(blocked.storage.get('subhub_panel_backup_history_v1'), raw);
  assert.equal(checkpointControl(blocked.root, 'restore').disabled, true);

  const view = fixture(); await view.api.saveLocal();
  const stored = JSON.parse(view.storage.get('subhub_panel_backup_history_v1'));
  stored.checkpoints[0].at = '2025-01-01T00:00:00.000Z';
  const external = JSON.stringify(stored);
  view.storage.set('subhub_panel_backup_history_v1', external);
  await checkpointControl(view.root, 'restore').events.click();
  assert.equal(view.storage.get('subhub_panel_backup_history_v1'), external);
  assert.match(view.root.children[5].textContent, /其他标签页更改了检查点历史/);
  assert.equal(view.calls.appearance.length, 0);
});

test('checkpoint history panel exposes live regions, keyboard buttons, and a mobile layout', () => {
  const view = fixture();
  const section = descendants(view.root).find(element => element.className === 'panel-settings-backup-checkpoints');
  assert.ok(section);
  assert.equal(checkpointControl(view.root, 'select').attributes['aria-label'], '要比较或恢复的本机检查点');
  assert.equal(descendants(section).some(element => element.attributes?.['aria-live'] === 'polite'), true);
  assert.match(css, /panel-settings-backup-checkpoint-list/);
  assert.match(css, /max-width: 480px/);
  assert.match(css, /:focus-visible/);
});

test('backup component provides narrow-screen and visible keyboard focus styles', () => {
  assert.match(css, /max-width: 480px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /overflow-wrap: anywhere/);
});

test('backup manager discloses when older backups fall beyond the first page', () => {
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  assert.match(app, /d\.nextBefore \? '<div class=empty-mini>仅显示最近 ' \+ d\.backups\.length \+ ' 个，共 ' \+ d\.retained \+ ' 个备份<\/div>' : ''/);
});
