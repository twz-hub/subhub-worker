import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('async function loadSettings() {');
const end = app.indexOf('\nfunction updateClashChip() {', start);
assert.ok(start >= 0 && end > start, 'settings loader must remain present');
const source = app.slice(start, end);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type PendingRequest = ReturnType<typeof deferred<unknown>>;
type Element = { value: string; textContent: string | number; checked: boolean; placeholder: string };
type Settings = ReturnType<typeof response>['settings'];

function response(interval: number) {
  return {
    settings: {
      check_interval_min: interval, check_timeout_s: 3, auto_disable_n: 0, auto_sync_min: 0,
      exclude_dead_in_sub: false, clash_dns: false, auto_backup: false, panel_protected: true,
      clash_api_url: '', clash_secret_set: false, clash_sync_min: 0, last_clash_sync: '',
    },
    runtime: { check_interval_min: interval },
  };
}

function harness() {
  const requests = new Map<string, PendingRequest[]>();
  const arrivals = new Map<string, ReturnType<typeof deferred<PendingRequest>>>();
  const elements = new Map<string, Element>();
  const state = { settings: null as Settings | null, summary: { total: 72, tokens: 1 } };
  const messages: Array<{ text: string; type: string }> = [];
  const runtimes: unknown[] = [];
  let admin = true;
  let userLoads = 0;
  let chipUpdates = 0;
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: 'untouched', textContent: 'untouched', checked: false, placeholder: 'untouched',
    });
    return elements.get(selector)!;
  };
  const context = {
    authEpoch: 0,
    isAdmin: () => admin,
    state,
    $: element,
    api: (path: string) => {
      assert.ok(['/api/settings', '/api/subs'].includes(path), 'unexpected settings request');
      const queue = requests.get(path) || [];
      const request = deferred<unknown>();
      queue.push(request);
      requests.set(path, queue);
      arrivals.get(path + ':' + (queue.length - 1))?.resolve(request);
      return request.promise;
    },
    renderRuntime: (runtime: unknown) => { runtimes.push(runtime); },
    loadUsers: () => { userLoads++; },
    updateClashChip: () => { chipUpdates++; },
    toast: (text: string, type: string) => { messages.push({ text, type }); },
  };
  const loadSettings = runInNewContext('(() => { let settingsLoadRequest = 0; ' + source +
    '\nreturn loadSettings; })()', context) as () => Promise<void>;
  const request = (path: string, index = 0): Promise<PendingRequest> => {
    const existing = requests.get(path)?.[index];
    if (existing) return Promise.resolve(existing);
    const key = path + ':' + index;
    let arrival = arrivals.get(key);
    if (!arrival) { arrival = deferred<PendingRequest>(); arrivals.set(key, arrival); }
    return arrival.promise;
  };

  return { loadSettings, request, state, element, messages, runtimes, context,
    setAdmin: (value: boolean) => { admin = value; },
    get userLoads() { return userLoads; }, get chipUpdates() { return chipUpdates; } };
}

test('loadSettings ignores an older settings response after a newer load finishes', async () => {
  const view = harness();
  const older = view.loadSettings();
  const newer = view.loadSettings();
  (await view.request('/api/settings', 1)).resolve(response(60));
  (await view.request('/api/subs')).resolve({ subs: [{ id: 'synthetic-new-sub' }] });
  await newer;
  (await view.request('/api/settings')).resolve(response(10));
  await older;

  assert.equal(view.state.settings?.check_interval_min, 60);
  assert.equal(view.element('#setInterval').value, '60');
  assert.equal(view.element('#dbSubs').textContent, 1);
  assert.equal(view.userLoads, 1);
  assert.equal(view.chipUpdates, 1);
  assert.equal(view.runtimes.length, 1);
  assert.deepEqual(view.messages, []);
});

test('loadSettings ignores an older subscription count after a newer load finishes', async () => {
  const view = harness();
  const older = view.loadSettings();
  (await view.request('/api/settings')).resolve(response(10));
  const olderSubs = await view.request('/api/subs');
  const newer = view.loadSettings();
  (await view.request('/api/settings', 1)).resolve(response(60));
  (await view.request('/api/subs', 1)).resolve({ subs: [{ id: 'new-a' }, { id: 'new-b' }] });
  await newer;
  olderSubs.resolve({ subs: [{ id: 'old-only' }] });
  await older;

  assert.equal(view.state.settings?.check_interval_min, 60);
  assert.equal(view.element('#setInterval').value, '60');
  assert.equal(view.element('#dbSubs').textContent, 2);
  assert.deepEqual(view.messages, []);
});

test('loadSettings does not update state or form after the login epoch changes', async () => {
  const view = harness();
  const pending = view.loadSettings();
  view.context.authEpoch++;
  (await view.request('/api/settings')).resolve(response(60));
  await pending;

  assert.equal(view.state.settings, null);
  assert.equal(view.element('#setInterval').value, 'untouched');
  assert.equal(view.element('#dbSubs').textContent, 'untouched');
  assert.equal(view.userLoads, 0);
  assert.equal(view.chipUpdates, 0);
  assert.deepEqual(view.runtimes, []);
  assert.deepEqual(view.messages, []);
});

test('loadSettings does not repopulate counters after logout while subscriptions are pending', async () => {
  const view = harness();
  const pending = view.loadSettings();
  (await view.request('/api/settings')).resolve(response(60));
  const subs = await view.request('/api/subs');
  view.context.authEpoch++;
  view.state.settings = null;
  for (const selector of ['#dbNodes', '#dbSubs', '#dbTokens']) view.element(selector).textContent = '';
  subs.resolve({ subs: [{ id: 'stale-subscription' }] });
  await pending;

  assert.equal(view.state.settings, null);
  for (const selector of ['#dbNodes', '#dbSubs', '#dbTokens']) assert.equal(view.element(selector).textContent, '');
  assert.deepEqual(view.messages, []);
});

test('loadSettings ignores a stale error after a newer load starts', async () => {
  const view = harness();
  const older = view.loadSettings();
  const newer = view.loadSettings();
  (await view.request('/api/settings')).reject(new Error('stale settings error'));
  await older;
  assert.deepEqual(view.messages, []);

  (await view.request('/api/settings', 1)).resolve(response(60));
  (await view.request('/api/subs')).resolve({ subs: [] });
  await newer;
  assert.equal(view.state.settings?.check_interval_min, 60);
  assert.deepEqual(view.messages, []);
});

test('loadSettings suppresses stale subscription errors after the login epoch changes', async () => {
  const view = harness();
  const pending = view.loadSettings();
  (await view.request('/api/settings')).resolve(response(60));
  const subs = await view.request('/api/subs');
  view.context.authEpoch++;
  subs.reject(new Error('stale subscription error'));
  await pending;

  assert.deepEqual(view.messages, []);
  assert.equal(view.element('#dbSubs').textContent, 'untouched');
});

test('loadSettings still reports failures belonging to the current load', async () => {
  const settingsView = harness();
  const settingsLoad = settingsView.loadSettings();
  (await settingsView.request('/api/settings')).reject(new Error('current settings error'));
  await settingsLoad;
  assert.deepEqual(settingsView.messages, [{ text: 'current settings error', type: 'err' }]);

  const subsView = harness();
  const subsLoad = subsView.loadSettings();
  (await subsView.request('/api/settings')).resolve(response(60));
  (await subsView.request('/api/subs')).reject(new Error('current subscription error'));
  await subsLoad;
  assert.deepEqual(subsView.messages, [{ text: 'current subscription error', type: 'err' }]);
});

test('loadSettings stops applying an in-flight response when administrator access is lost', async () => {
  const view = harness();
  const pending = view.loadSettings();
  view.setAdmin(false);
  (await view.request('/api/settings')).resolve(response(60));
  await pending;

  assert.equal(view.state.settings, null);
  assert.equal(view.element('#setInterval').value, 'untouched');
  assert.deepEqual(view.messages, []);
});
