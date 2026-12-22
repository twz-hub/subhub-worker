import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(start: string, end: string) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return app.slice(a, b);
}
function deferred() {
  let resolve!: (value: any) => void, reject!: (error: Error) => void;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const original = { check_interval_min: 30, check_timeout_s: 5, auto_disable_n: 10,
  exclude_dead_in_sub: false, clash_dns: false, auto_backup: false, auto_sync_min: 0 };
const fields = [
  ['exclude_dead_in_sub', '#optExcludeDead', 'checked', true, false],
  ['clash_dns', '#optClashDns', 'checked', true, false],
  ['auto_backup', '#optAutoBackup', 'checked', true, false],
  ['auto_sync_min', '#setAutoSync', 'value', 15, 60],
] as const;
function harness() {
  const elements = new Map<string, any>();
  const handlers = new Map<string, (event: any) => Promise<void>>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, { value: '', checked: false, hidden: false,
      addEventListener: (_: string, action: any) => handlers.set(id, action), focus() {}, getClientRects: () => [1] });
    return elements.get(id);
  };
  const reads: ReturnType<typeof deferred>[] = [], writes: any[] = [], messages: string[] = [];
  const context = { authEpoch: 0, state: { page: 'sub', settings: { ...original } },
    $: element, document: { activeElement: null }, isAdmin: () => true,
    requireRemoteHttp: () => true, remoteHttpAvailable: () => true,
    api: (path: string) => {
      if (path !== '/api/settings') return Promise.resolve({ subs: [] });
      const request = deferred(); reads.push(request); return request.promise;
    },
    post: (_: string, payload: any) => { const request = deferred(); writes.push({ ...request, payload }); return request.promise; },
    renderRuntime() {}, loadUsers() {}, updateClashChip() {}, refreshPreview() {}, loadSubs() {},
    toast: (message: string) => messages.push(message),
  };
  const loadSettings = runInNewContext(section('let settingsLoadRequest = 0;', 'function updateClashChip()') +
    section("$('#optExcludeDead').addEventListener", "$('#btnSaveClash').addEventListener") +
    section("$('#optAutoBackup').addEventListener", '/* ---------------- 自动备份管理') +
    section("$('#setAutoSync').addEventListener", 'let tokenLoadRequest') + ';loadSettings', context);
  return { context, reads, writes, messages, element, loadSettings,
    change(id: string, property: string, value: any) {
      const input = element(id); input[property] = property === 'value' ? String(value) : value;
      return handlers.get(id)!({ target: input });
    } };
}
for (const [key, id, property, first, second] of fields) {
  test('old settings GET preserves a later committed ' + key + ' and fresh unrelated fields', async () => {
    const view = harness(), load = view.loadSettings();
    const save = view.change(id, property, first);
    await flush();
    view.writes[0].resolve({ settings: { ...original, [key]: first } });
    await save;
    view.reads[0].resolve({ settings: { ...original, check_timeout_s: 7 } });
    await load;
    assert.equal(view.context.state.settings[key], first);
    assert.equal(view.element(id)[property], property === 'value' ? String(first) : first);
    assert.equal(view.context.state.settings.check_timeout_s, 7);
  });
  test('settings GET started during pending ' + key + ' cannot undo it after save completes', async () => {
    const view = harness();
    const save = view.change(id, property, first);
    await flush();
    const load = view.loadSettings();
    view.writes[0].resolve({ settings: { ...original, [key]: first } });
    await save;
    view.reads[0].resolve({ settings: { ...original } });
    await load;
    assert.equal(view.context.state.settings[key], first);
    assert.equal(view.element(id)[property], property === 'value' ? String(first) : first);
  });
  test('pending ' + key + ' intent survives GET; failed queued save restores committed value', async () => {
    const view = harness(), load = view.loadSettings();
    const a = view.change(id, property, first), b = view.change(id, property, second);
    await flush();
    assert.equal(view.writes.length, 1);
    view.reads[0].resolve({ settings: { ...original } });
    await load;
    assert.equal(view.element(id)[property], property === 'value' ? String(second) : second);
    view.writes[0].resolve({ settings: { ...original, [key]: first } });
    await a;
    await flush();
    assert.equal(view.writes.length, 2);
    view.writes[1].reject(new Error('synthetic final failure'));
    await b;
    assert.equal(view.context.state.settings[key], first);
    assert.equal(view.element(id)[property], property === 'value' ? String(first) : first);
    assert.deepEqual(view.messages, ['synthetic final failure']);
  });
}
for (const [key, id, property, first, second] of fields.slice(2)) {
  test(key + ' late responses and queued writes cannot cross an account change', async () => {
    const view = harness();
    const a = view.change(id, property, first), b = view.change(id, property, second);
    await flush();
    view.context.authEpoch++;
    view.context.state.settings = { ...original };
    view.writes[0].resolve({ settings: { ...original, [key]: first } });
    await Promise.all([a, b]);
    assert.equal(view.writes.length, 1);
    assert.equal(view.context.state.settings[key], original[key]);
    assert.deepEqual(view.messages, []);
  });
}
test('subscription expiration respects the timestamp boundary, including the last second', () => {
  const now = 1_800_000_000_000;
  const trafficBar = runInNewContext(section('function trafficBar(t)', 'function renderSubs()') + ';trafficBar',
    { Date: { now: () => now }, fmtBytes: String, esc: String });
  for (const milliseconds of [1, 1000, 6 * 3600000, 86399999]) {
    const html = trafficBar({ total: 1024, expire: (now + milliseconds) / 1000 });
    assert.match(html, /剩余不足一天/);
    assert.doesNotMatch(html, /已到期/);
  }
  assert.match(trafficBar({ total: 1024, expire: (now + 86400000) / 1000 }), /剩 1 天/);
  for (const milliseconds of [0, -1000]) assert.match(trafficBar({ total: 1024, expire: (now + milliseconds) / 1000 }), /已到期/);
  assert.doesNotMatch(trafficBar({ total: 1024 }), /已到期|剩余|剩.*天/);
});

test('partial subscription traffic never invents zero usage', () => {
  const trafficBar = runInNewContext(section('function trafficBar(t)', 'function renderSubs()') + ';trafficBar',
    { Date, fmtBytes: value => value + ' bytes', esc: String });
  const partial = trafficBar({ total: 1024, upload: 12 });
  assert.match(partial, /流量用量未知 \/ 1024 bytes/);
  assert.doesNotMatch(partial, /traffic-bar|0 bytes|0%/);
  const measuredZero = trafficBar({ total: 1024, upload: 0, download: 0 });
  assert.match(measuredZero, /0 bytes \/ 1024 bytes · 0%/);
  assert.match(trafficBar({ total: 1024, upload: Number.MAX_SAFE_INTEGER, download: 1 }), /流量用量未知/);
});

test('nested modal becomes interactive, traps focus and restores the underlying modal and opener', () => {
  const listeners = new Map<string, Set<(event: any) => void>>();
  const document = { activeElement: null as any,
    addEventListener(type: string, fn: any) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); },
    removeEventListener(type: string, fn: any) { listeners.get(type)?.delete(fn); } };
  function node(id: string, parentElement: any = null): any {
    const item = { id, parentElement, children: [] as any[], hidden: false, inert: false, isConnected: true,
      focus() { if (!item.closest('[hidden], [inert]')) document.activeElement = item; },
      closest(_selector: string) { for (let p: any = item; p; p = p.parentElement) if (p.hidden || p.inert) return p; return null; },
      getClientRects: () => [1], contains(target: any) { for (let p = target; p; p = p.parentElement) if (p === item) return true; return false; } };
    parentElement?.children.push(item);
    return item;
  }
  const body = node('body'), main = node('main', body), backup = node('backup', body), modal = node('modal', body);
  const opener = node('opener', main), backupButton = node('backupButton', backup), backupLast = node('backupLast', backup);
  const confirm = node('confirm', modal), cancel = node('cancel', modal);
  document.activeElement = opener;
  const context = { authEpoch: 0, document, $$: (_selector: string, mask: any) => mask.children };
  const actions = runInNewContext(section('const dialogFocusStack = [];', '/* 带输入框的弹窗') + ';({ openDialogFocus, closeDialogFocus })', context);
  actions.openDialogFocus(backup, backupButton);
  assert.equal(document.activeElement, backupButton);
  assert.equal(main.inert, true);
  assert.equal(modal.inert, true);
  actions.openDialogFocus(modal, confirm);
  assert.equal(modal.inert, false, 'a sibling modal was previously part of the inert background');
  assert.equal(backup.inert, true);
  assert.equal(document.activeElement, confirm);
  cancel.focus();
  const event = { key: 'Tab', shiftKey: false, prevented: false, preventDefault() { this.prevented = true; } };
  for (const listener of listeners.get('keydown')!) listener(event);
  assert.ok(event.prevented);
  assert.equal(document.activeElement, confirm);
  actions.closeDialogFocus(modal);
  assert.equal(document.activeElement, backupButton);
  assert.equal(backup.inert, false);
  assert.equal(main.inert, true);
  backupButton.focus();
  event.shiftKey = true;
  for (const listener of listeners.get('keydown')!) listener(event);
  assert.equal(document.activeElement, backupLast);
  actions.closeDialogFocus(backup);
  assert.equal(document.activeElement, opener);
  assert.equal(main.inert, false);
  assert.equal(modal.inert, false);
  assert.equal(listeners.get('keydown')!.size, 0);
  assert.equal(listeners.get('focusin')!.size, 0);
});
