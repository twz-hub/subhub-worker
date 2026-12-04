import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('let settingsLoadRequest = 0;');
const end = app.indexOf('\nfunction updateClashChip() {', start);
assert.ok(start >= 0 && end > start, 'settings loader must remain present');
const source = app.slice(start, end);
const saveSource = app.slice(app.indexOf("$('#btnRetrySchedule').addEventListener"), app.indexOf("$('#btnWipe').addEventListener"));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type PendingRequest = ReturnType<typeof deferred<unknown>>;
type Element = { value: string; textContent: string | number; checked: boolean; placeholder: string;
  disabled: boolean; hidden: boolean; addEventListener(event: string, listener: () => Promise<void>): void;
  focus(): void; getClientRects(): number[] };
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
  const state = { page: 'settings', settings: null as Settings | null, summary: { total: 72, tokens: 1 } };
  const clicks = new Map<string, () => Promise<void>>();
  const document = { activeElement: null as Element | null };
  const writes: { body: Record<string, number>; pending: PendingRequest }[] = [];
  const messages: Array<{ text: string; type: string }> = [];
  const runtimes: unknown[] = [];
  let admin = true;
  let userLoads = 0;
  let chipUpdates = 0;
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: 'untouched', textContent: 'untouched', checked: false, placeholder: 'untouched', disabled: false, hidden: false,
      addEventListener(event, listener) { assert.equal(event, 'click'); clicks.set(selector, listener); },
      focus() { document.activeElement = this; }, getClientRects: () => [1],
    });
    return elements.get(selector)!;
  };
  const context = {
    authEpoch: 0,
    isAdmin: () => admin,
    state, document,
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
    post: (path: string, body: Record<string, number>) => {
      assert.equal(path, '/api/settings');
      const pending = deferred<unknown>();
      writes.push({ body: { ...body }, pending });
      return pending.promise;
    },
    btnBusy: (button: Element, busy: boolean) => { button.disabled = busy; },
    refreshSummary: () => {},
    loadUsers: () => { userLoads++; },
    updateClashChip: () => { chipUpdates++; },
    toast: (text: string, type: string) => { messages.push({ text, type }); },
  };
  const { loadSettings, resetScheduleForm } = runInNewContext('(() => { ' + source + saveSource +
    '\nreturn { loadSettings, resetScheduleForm }; })()', context) as { loadSettings(): Promise<void>; resetScheduleForm(): void };
  const request = (path: string, index = 0): Promise<PendingRequest> => {
    const existing = requests.get(path)?.[index];
    if (existing) return Promise.resolve(existing);
    const key = path + ':' + index;
    let arrival = arrivals.get(key);
    if (!arrival) { arrival = deferred<PendingRequest>(); arrivals.set(key, arrival); }
    return arrival.promise;
  };

  return { loadSettings, resetScheduleForm, request, state, element, messages, runtimes, context, writes, document,
    click: (id: string) => clicks.get(id)!(),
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

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const controls = ['setInterval', 'setTimeout', 'setAutoDisable', 'btnSaveSettings'];
const persisted = () => ({ settings: { ...response(30).settings, check_timeout_s: 5, auto_disable_n: 10 } });

async function hydrate(view: ReturnType<typeof harness>) {
  const load = view.loadSettings();
  (await view.request('/api/settings')).resolve(persisted());
  (await view.request('/api/subs')).resolve({ subs: [] });
  await load;
}

test('schedule shortcut cannot save placeholders or a malformed settings response; retry submits only an edited interval', async () => {
  const view = harness();
  for (const id of controls) assert.match(html, new RegExp('id="' + id + '"[^>]*\\bdisabled\\b'));
  view.element('#scheduleTitle').focus();
  const load = view.loadSettings();
  assert.ok(controls.every(id => view.element('#' + id).disabled));
  await view.click('#btnSaveSettings');
  (await view.request('/api/settings')).resolve({ settings: { check_interval_min: 30 } });
  await load;
  assert.equal(view.element('#btnRetrySchedule').hidden, false);
  assert.equal(view.document.activeElement, view.element('#btnRetrySchedule'));
  await view.click('#btnSaveSettings');
  assert.equal(view.writes.length, 0);

  await view.click('#btnRetrySchedule');
  (await view.request('/api/settings', 1)).resolve(persisted());
  (await view.request('/api/subs')).resolve({ subs: [] });
  assert.equal(view.document.activeElement, view.element('#setInterval'));
  assert.ok(controls.every(id => !view.element('#' + id).disabled));
  assert.equal(view.element('#setTimeout').value, '5');
  assert.equal(view.element('#setAutoDisable').value, '10');
  view.element('#setInterval').value = '15';
  const save = view.click('#btnSaveSettings');
  assert.deepEqual(view.writes.map(w => w.body), [{ check_interval_min: 15 }]);
  await view.click('#btnSaveSettings');
  assert.equal(view.writes.length, 1);
  view.writes[0].pending.resolve({ settings: { ...persisted().settings, check_interval_min: 15 } });
  await save;
  assert.equal(view.element('#setTimeout').value, '5');
  assert.equal(view.element('#setAutoDisable').value, '10');
});

test('overlapping settings refreshes preserve local edits and adopt new untouched values', async () => {
  const view = harness();
  await hydrate(view);
  view.element('#setInterval').value = '15';
  const a = view.loadSettings();
  const b = view.loadSettings();
  (await view.request('/api/settings', 2)).resolve({ settings: { ...persisted().settings, auto_disable_n: 3 } });
  (await view.request('/api/subs', 1)).resolve({ subs: [] });
  await b;
  view.element('#setTimeout').value = '2';
  (await view.request('/api/settings', 1)).resolve(response(60));
  await a;
  assert.deepEqual(controls.slice(0, 3).map(id => view.element('#' + id).value), ['15', '2', '3']);
  const save = view.click('#btnSaveSettings');
  assert.deepEqual(view.writes[0].body, { check_interval_min: 15, check_timeout_s: 2 });
  view.writes[0].pending.resolve({ settings: { ...persisted().settings, ...view.writes[0].body, auto_disable_n: 3 } });
  await save;
});

test('logout discards pending schedule writes and drafts before another account loads', async () => {
  const view = harness();
  await hydrate(view);
  view.element('#setInterval').value = '15';
  const save = view.click('#btnSaveSettings');
  const oldLoad = view.loadSettings();
  view.context.authEpoch++;
  view.resetScheduleForm();
  const newLoad = view.loadSettings();
  (await view.request('/api/settings', 1)).resolve(response(60));
  (await view.request('/api/subs', 1)).resolve({ subs: [] });
  await newLoad;
  view.writes[0].pending.resolve({ settings: { ...persisted().settings, check_interval_min: 15 } });
  await Promise.all([save, oldLoad]);
  assert.equal(view.element('#setInterval').value, '60');
  assert.equal(view.state.settings?.check_interval_min, 60);
  assert.equal(view.element('#btnSaveSettings').disabled, false);
  assert.deepEqual(view.messages, []);
});
