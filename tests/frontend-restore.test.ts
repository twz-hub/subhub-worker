import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf("$('#restoreFile').addEventListener('change'");
const end = app.indexOf('/* ---------------- 全局轮询 ---------------- */', start);
assert.ok(start >= 0 && end > start, 'restore upload handler must remain present');
const handler = app.slice(start, end);

function section(startMarker: string, endMarker: string) {
  const first = app.indexOf(startMarker), last = app.indexOf(endMarker, first);
  assert.ok(first >= 0 && last > first, `expected ${startMarker}`);
  return app.slice(first, last);
}
function response(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const elements = new Map<string, any>();
  function element(selector: string) {
    if (!elements.has(selector)) {
      const listeners = new Map<string, (event: any) => Promise<void>>();
      elements.set(selector, { disabled: false, value: '', hidden: true, textContent: '', innerHTML: '',
        files: [] as File[], listeners, addEventListener: (event: string, listener: any) => listeners.set(event, listener) });
    }
    return elements.get(selector);
  }
  const state = { me: { id: 'admin-a', authenticated: true, role: 'admin' }, selected: new Set(),
    nodes: [], tokens: [], subs: [], users: [], countries: [], summary: null, runtime: null, settings: null };
  const messages: string[] = [], timers: Array<{ callback: () => void; delay: number }> = [];
  const confirmations: Array<{ resolve: (yes: boolean) => void }> = [];
  const requests: Array<{ path: string; options: any; complete: (reply: ReturnType<typeof response>) => void }> = [];
  let reloads = 0;
  const actions = runInNewContext(`(() => {
    let authEpoch = 0, nodeLoadRequest = 0, subLoadRequest = 0, tokenLoadRequest = 0;
    let cancelActiveModal = null, cancelImportPreview = null;
    ${section('async function api(path, opts) {', 'let setupRequired = false;')}
    ${section('let setupRequired = false;', 'function renderAuthMode() {')}
    ${section('/* 备份恢复 */', '/* ---------------- 全局轮询 ---------------- */')}
    return { api, expire: showAuthMask, get epoch() { return authEpoch; } };
  })()`, {
    state, $: element, window: {}, AbortSignal,
    fetch: (path: string, options: unknown) => new Promise(resolve => requests.push({ path, options, complete: resolve })),
    isAdmin: () => state.me.authenticated && state.me.role === 'admin',
    confirmModal: () => new Promise(resolve => confirmations.push({ resolve })),
    toast: (message: string) => messages.push(message),
    setTimeout: (callback: () => void, delay: number) => { timers.push({ callback, delay }); return timers.length; },
    location: { reload: () => { reloads++; } },
    stopCheckPolling() {}, closeDetail() {}, closeDialogFocus() {}, resetScheduleForm() {}, btnBusy() {},
    setNodeFilters() {}, clearSortedNodeCache() {}, applyRole() {}, renderAuthMode() {}, iconHTML: () => '',
  });
  return { actions, state, requests, confirmations, messages, timers, element,
    get reloads() { return reloads; },
    change(file = new File(['{"nodes":[]}'], 'synthetic-backup.json', { type: 'application/json' })) {
      const input = element('#restoreFile');
      input.files = [file];
      input.value = file.name;
      return input.listeners.get('change')({ target: input });
    },
    enterSession() {
      actions.expire();
      state.me = { id: 'admin-b', authenticated: true, role: 'admin' };
      element('#authMask').hidden = true;
    } };
}

test('backup restore posts the original File for Cloudflare-side parsing', () => {
  assert.match(handler, /file\.size\s*>\s*maxSize/);
  assert.match(handler, /const maxSize\s*=\s*32\s*\*\s*1024\s*\*\s*1024/);
  assert.match(handler, /await confirmModal\('恢复备份'/);
  assert.ok(handler.indexOf("await confirmModal('恢复备份'") < handler.indexOf("await api('/api/restore'"),
    'confirmation must precede upload');
  assert.match(handler, /await api\('\/api\/restore',\s*\{[\s\S]*?method:\s*'POST'/);
  assert.match(handler, /headers:\s*\{\s*'Content-Type':\s*'application\/json'\s*\}/);
  assert.match(handler, /body:\s*file\s*,/);
  assert.doesNotMatch(handler, /file\.text\s*\(|JSON\.parse\s*\(/);
});

test('a current restore uploads the original File and refreshes after successful feedback', async () => {
  const view = fixture();
  const file = new File(['{"nodes":[]}'], 'synthetic-backup.json', { type: 'application/json' });
  const restoring = view.change(file);
  assert.equal(view.requests.length, 0);
  view.confirmations[0].resolve(true);
  await flush();
  assert.equal(view.requests[0].path, '/api/restore');
  assert.equal(view.requests[0].options.body, file);
  view.requests[0].complete(response(200, { restored_nodes: 3, skipped_bad: 1, warnings: ['Synthetic warning'] }));
  await restoring;
  assert.equal(view.messages.length, 2);
  assert.equal(view.element('#restoreFile').value, '');
  assert.equal(view.timers.length, 1);
  assert.equal(view.timers[0].delay, 1200);
  view.timers[0].callback();
  assert.equal(view.reloads, 1);
});

test('restore confirmation cannot submit the old backup with a different administrator session', async () => {
  const view = fixture();
  const restoring = view.change();
  view.confirmations[0].resolve(true);
  view.enterSession();
  view.element('#restoreFile').value = 'current-session-backup.json';
  await flush();
  view.requests[0]?.complete(response(200, { restored_nodes: 1 }));
  await restoring;
  assert.equal(view.requests.length, 0);
  assert.equal(view.element('#restoreFile').value, 'current-session-backup.json');
  assert.deepEqual(view.messages, []);
  assert.equal(view.timers.length, 0);
});

test('a concurrent 401 cannot show restore success or schedule a refresh after cleanup', async () => {
  const view = fixture();
  const restoring = view.change();
  view.confirmations[0].resolve(true);
  await flush();
  const expiring = view.actions.api('/api/me');
  // Restore passes api's validation before the concurrent 401. Its caller
  // resumes after the 401 cleanup and must recheck its captured session.
  view.requests[0].complete(response(200, { restored_nodes: 1 }));
  view.requests[1].complete(response(401, { auth: true, error: 'Synthetic expiry' }));
  const results = await Promise.allSettled([restoring, expiring]);
  assert.equal(results[1].status, 'rejected');
  assert.equal(view.actions.epoch, 1);
  assert.deepEqual(view.messages, []);
  assert.equal(view.timers.length, 0);
});

test('a scheduled restore refresh cannot reload a different administrator session', async () => {
  const view = fixture();
  const restoring = view.change();
  view.confirmations[0].resolve(true);
  await flush();
  view.requests[0].complete(response(200, { restored_nodes: 1 }));
  await restoring;
  assert.equal(view.timers.length, 1);
  view.enterSession();
  view.timers[0].callback();
  assert.equal(view.reloads, 0);
});

for (const status of [200, 503]) {
  test(`an old restore HTTP ${status} cannot clear a newer restore input or show old feedback`, async () => {
    const view = fixture();
    const older = view.change();
    view.confirmations[0].resolve(true);
    await flush();
    view.enterSession();
    const newer = view.change(new File(['{}'], 'current-session-backup.json'));
    view.confirmations[1].resolve(true);
    await flush();
    assert.equal(view.requests.length, 2, 'the next session must not wait for the old upload');
    view.requests[0].complete(response(status, status === 200 ? { restored_nodes: 1 } : { error: 'Old failure' }));
    await older;
    assert.equal(view.element('#restoreFile').value, 'current-session-backup.json');
    assert.deepEqual(view.messages, []);
    assert.equal(view.timers.length, 0);
    view.requests[1].complete(response(200, { restored_nodes: 2 }));
    await newer;
    assert.equal(view.element('#restoreFile').value, '');
    assert.equal(view.messages.length, 1);
    assert.equal(view.timers.length, 1);
  });
}

test('ordinary and anonymous accounts cannot open a restore confirmation', async () => {
  for (const authenticated of [false, true]) {
    const view = fixture();
    view.state.me = { id: 'reader', authenticated, role: 'user' };
    const restoring = view.change();
    for (const confirmation of view.confirmations) confirmation.resolve(false);
    await restoring;
    assert.equal(view.confirmations.length, 0);
    assert.equal(view.requests.length, 0);
  }
});

test('a failed current restore releases its input and permits a retry', async () => {
  const view = fixture();
  const restoring = view.change();
  view.confirmations[0].resolve(true);
  await flush();
  view.requests[0].complete(response(503, { error: 'Current failure' }));
  await restoring;
  assert.deepEqual(view.messages, ['Current failure']);
  assert.equal(view.element('#restoreFile').value, '');
  const retrying = view.change();
  assert.equal(view.confirmations.length, 2);
  view.confirmations[1].resolve(false);
  await retrying;
  assert.equal(view.requests.length, 1);
});
