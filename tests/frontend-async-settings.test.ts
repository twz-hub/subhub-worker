import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker);
  const end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'expected ' + startMarker + ' section');
  return app.slice(start, end);
}

type SettingResponse = { settings: { exclude_dead_in_sub?: boolean; clash_dns?: boolean } };

function checkboxHarness() {
  const elements = new Map<string, {
    checked: boolean;
    listeners: Record<string, (event: { target: unknown }) => Promise<void>>;
    addEventListener: (type: string, handler: (event: { target: unknown }) => Promise<void>) => void;
  }>();
  for (const selector of ['#optExcludeDead', '#optClashDns']) {
    const element = { checked: false, listeners: {} as Record<string, (event: { target: unknown }) => Promise<void>>,
      addEventListener(type: string, handler: (event: { target: unknown }) => Promise<void>) { this.listeners[type] = handler; } };
    elements.set(selector, element);
  }
  const pending: Array<ReturnType<typeof deferred<SettingResponse>>> = [];
  const calls: Array<{ path: string; body: unknown }> = [];
  const messages: string[] = [];
  let authEpoch = 0;
  let previews = 0;
  const context = {
    authEpoch,
    state: { settings: { exclude_dead_in_sub: false, clash_dns: false } },
    $: (selector: string) => elements.get(selector),
    isAdmin: () => true,
    post: (path: string, body: unknown) => {
      const next = deferred<SettingResponse>();
      calls.push({ path, body });
      pending.push(next);
      return next.promise;
    },
    toast: (message: string) => messages.push(message),
    refreshPreview: () => { previews++; },
  };
  const source = section("$('#optExcludeDead').addEventListener", "\n$('#btnSaveClash'");
  runInNewContext('(() => { ' + section('let settingsLoadRequest = 0;', 'let scheduleBaseline = null;') + source + ' })()', context);
  return {
    element: (selector: string) => elements.get(selector)!, pending, messages,
    context, calls, get authEpoch() { return authEpoch; }, set authEpoch(value: number) { authEpoch = value; context.authEpoch = value; },
    get previews() { return previews; },
  };
}

test('checkbox setting responses are fenced when toggle requests resolve out of order', async () => {
  const view = checkboxHarness();
  const input = view.element('#optExcludeDead');
  input.checked = true;
  const older = input.listeners.change({ target: input });
  input.checked = false;
  const newer = input.listeners.change({ target: input });

  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls.map(call => call.body))), [{ exclude_dead_in_sub: true }]);
  view.pending[0].resolve({ settings: { exclude_dead_in_sub: true } });
  await older;
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls.map(call => call.body))), [
    { exclude_dead_in_sub: true }, { exclude_dead_in_sub: false },
  ]);
  view.pending[1].resolve({ settings: { exclude_dead_in_sub: false } });
  await newer;

  assert.equal(view.context.state.settings.exclude_dead_in_sub, false);
  assert.equal(input.checked, false);
  assert.deepEqual(view.messages, ['打包时包含全部节点']);
  assert.equal(view.previews, 1);
});

test('Clash DNS toggle ignores stale failures and login-epoch responses', async () => {
  const view = checkboxHarness();
  const input = view.element('#optClashDns');
  input.checked = true;
  const pending = input.listeners.change({ target: input });
  await new Promise<void>(resolve => setImmediate(resolve));
  view.authEpoch = 1;
  view.pending[0].resolve({ settings: { clash_dns: true } });
  await pending;

  assert.equal(view.context.state.settings.clash_dns, false);
  assert.equal(input.checked, true);
  assert.deepEqual(view.messages, []);
  assert.equal(view.previews, 0);

  const current = checkboxHarness();
  const currentInput = current.element('#optClashDns');
  currentInput.checked = true;
  const currentRequest = currentInput.listeners.change({ target: currentInput });
  await new Promise<void>(resolve => setImmediate(resolve));
  current.pending[0].reject(new Error('setting rejected'));
  await currentRequest;
  assert.equal(currentInput.checked, false);
  assert.deepEqual(current.messages, ['setting rejected']);
});

test('a failed final toggle restores the last successful server value for both export options', async () => {
  for (const [selector, key] of [['#optExcludeDead', 'exclude_dead_in_sub'], ['#optClashDns', 'clash_dns']] as const) {
    const view = checkboxHarness();
    const input = view.element(selector);
    input.checked = true;
    const first = input.listeners.change({ target: input });
    input.checked = false;
    const last = input.listeners.change({ target: input });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(view.calls.length, 1, 'the second write must wait for the first');
    view.pending[0].resolve({ settings: { [key]: true } });
    await first;
    assert.equal(view.context.state.settings[key], true, 'retain the server-confirmed value while another save is pending');
    assert.equal(input.checked, false, 'keep the latest user intent visible while saving');
    await new Promise<void>(resolve => setImmediate(resolve));
    view.pending[1].reject(new Error('last save rejected'));
    await last;
    assert.equal(view.context.state.settings[key], true);
    assert.equal(input.checked, true, 'failed final save restores the committed server value');
    assert.deepEqual(view.messages, ['last save rejected']);
    assert.equal(view.previews, 1, 'refresh export preview after rolling back');
  }
});

test('a failed earlier toggle does not stop the next queued save', async () => {
  const view = checkboxHarness();
  const input = view.element('#optExcludeDead');
  input.checked = true;
  const first = input.listeners.change({ target: input });
  input.checked = false;
  const last = input.listeners.change({ target: input });
  await new Promise<void>(resolve => setImmediate(resolve));
  view.pending[0].reject(new Error('outdated failure'));
  await first;
  await new Promise<void>(resolve => setImmediate(resolve));
  view.pending[1].resolve({ settings: { exclude_dead_in_sub: false } });
  await last;
  assert.equal(input.checked, false);
  assert.equal(view.context.state.settings.exclude_dead_in_sub, false);
  assert.deepEqual(view.messages, ['打包时包含全部节点']);
});

function backupHarness() {
  const elements = new Map<string, { hidden: boolean; innerHTML: string }>([
    ['#backupMask', { hidden: true, innerHTML: '' }],
    ['#backupList', { hidden: false, innerHTML: '' }],
  ]);
  const request = deferred<{ backups: Array<{ name: string; size: number; mtime: string }> }>();
  const messages: string[] = [];
  let authEpoch = 0;
  let admin = true;
  const source = section('async function openBackupManager() {', "\n$('#btnManageBackups'");
  const context = {
    $: (selector: string) => elements.get(selector),
    api: () => request.promise,
    authEpoch,
    isAdmin: () => admin,
    document: { activeElement: null },
    openDialogFocus() {},
    toast: (message: string) => messages.push(message),
    esc: (value: string) => value,
    fmtBytes: (value: number) => value + ' B',
    encodeURIComponent,
  };
  const vmContext = {
    ...context,
  };
  const openBackupManager = runInNewContext('(() => { ' + source + ' return openBackupManager; })()', vmContext) as () => Promise<void>;
  return {
    openBackupManager, request, elements, messages,
    get authEpoch() { return authEpoch; }, set authEpoch(value: number) { authEpoch = value; vmContext.authEpoch = value; },
    set admin(value: boolean) { admin = value; },
  };
}

test('backup manager ignores stale responses after logout and reports current failures', async () => {
  const stale = backupHarness();
  const pending = stale.openBackupManager();
  stale.authEpoch = 1;
  stale.request.resolve({ backups: [{ name: 'old', size: 1, mtime: 'old' }] });
  await pending;
  assert.equal(stale.elements.get('#backupMask')!.hidden, true);
  assert.equal(stale.elements.get('#backupList')!.innerHTML, '');
  assert.deepEqual(stale.messages, []);

  const current = backupHarness();
  const currentRequest = current.openBackupManager();
  current.request.reject(new Error('backup unavailable'));
  await currentRequest;
  assert.deepEqual(current.messages, ['backup unavailable']);
});
