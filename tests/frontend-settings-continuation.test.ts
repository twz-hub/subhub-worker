import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(start: string, end: string) {
  const first = app.indexOf(start), last = app.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return app.slice(first, last);
}
function deferred() {
  let resolve!: (value: any) => void, reject!: (error: Error) => void;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const baseline = { check_interval_min: 30, check_timeout_s: 5, auto_disable_n: 10,
  exclude_dead_in_sub: false, clash_dns: false, auto_backup: false, auto_sync_min: 0 };
const fields = [
  ['exclude_dead_in_sub', '#optExcludeDead', 'checked', true, true],
  ['clash_dns', '#optClashDns', 'checked', true, true],
  ['auto_backup', '#optAutoBackup', 'checked', true, true],
  ['auto_sync_min', '#setAutoSync', 'value', 15, 60],
] as const;

function harness(initial: typeof baseline | null) {
  const elements = new Map<string, any>(), handlers = new Map<string, (event: any) => Promise<void>>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, { value: '', checked: false, hidden: false,
      addEventListener: (_: string, handler: any) => handlers.set(id, handler),
      focus() {}, getClientRects: () => [1] });
    return elements.get(id);
  };
  const read = deferred(), write = deferred();
  const context = { authEpoch: 0, state: { page: 'settings', settings: initial },
    $: element, document: { activeElement: null }, isAdmin: () => true,
    remoteHttpAvailable: () => true, requireRemoteHttp: () => true,
    api: (path: string) => path === '/api/settings' ? read.promise : Promise.resolve({ subs: [] }),
    post: () => write.promise, renderRuntime() {}, loadUsers() {}, updateClashChip() {},
    refreshPreview() {}, loadSubs() {}, toast() {},
  };
  const loadSettings = runInNewContext(section('let settingsLoadRequest = 0;', 'function updateClashChip()') +
    section("$('#optExcludeDead').addEventListener", "$('#btnSaveClash').addEventListener") +
    section("$('#optAutoBackup').addEventListener", '/* ---------------- 自动备份管理') +
    section("$('#setAutoSync').addEventListener", 'let tokenLoadRequest') + ';loadSettings', context);
  return { context, read, write, element, loadSettings,
    change(id: string, property: string, value: any) {
      const input = element(id);
      input[property] = property === 'value' ? String(value) : value;
      return handlers.get(id)!({ target: input });
    } };
}

for (const [key, id, property, serverValue, attemptedValue] of fields) {
  for (const initiallyLoaded of [false, true]) {
    test((initiallyLoaded ? 'refresh' : 'initial hydration') + ' supplies the rollback baseline for a failed pending ' + key, async () => {
      const view = harness(initiallyLoaded ? { ...baseline } : null);
      const loading = view.loadSettings();
      const saving = view.change(id, property, attemptedValue);
      await new Promise(resolve => setImmediate(resolve));
      view.read.resolve({ settings: { ...baseline, [key]: serverValue } });
      await loading;
      assert.equal(view.element(id)[property], property === 'value' ? String(attemptedValue) : attemptedValue,
        'the fresh read must preserve the pending control value');
      view.write.reject(new Error('synthetic failure before sending the write'));
      await saving;
      assert.equal(view.context.state.settings?.[key], serverValue,
        'the successful settings read remains the last confirmed server value');
      assert.equal(view.element(id)[property], property === 'value' ? String(serverValue) : serverValue,
        'the failed write must restore the server value rather than an uninitialized or stale baseline');
    });
  }
  test('a settings GET completing after the failed ' + key + ' can restore the confirmed server value', async () => {
    const view = harness({ ...baseline });
    const loading = view.loadSettings();
    const saving = view.change(id, property, attemptedValue);
    await new Promise(resolve => setImmediate(resolve));
    view.write.reject(new Error('synthetic failure before sending the write'));
    await saving;
    view.read.resolve({ settings: { ...baseline, [key]: serverValue } });
    await loading;
    assert.equal(view.context.state.settings?.[key], serverValue);
    assert.equal(view.element(id)[property], property === 'value' ? String(serverValue) : serverValue);
  });
  test('a successful ' + key + ' write still supersedes an older settings GET', async () => {
    const view = harness({ ...baseline });
    const loading = view.loadSettings();
    const saving = view.change(id, property, attemptedValue);
    await new Promise(resolve => setImmediate(resolve));
    view.write.resolve({ settings: { ...baseline, [key]: attemptedValue } });
    await saving;
    view.read.resolve({ settings: { ...baseline } });
    await loading;
    assert.equal(view.context.state.settings?.[key], attemptedValue);
    assert.equal(view.element(id)[property], property === 'value' ? String(attemptedValue) : attemptedValue);
  });
}
