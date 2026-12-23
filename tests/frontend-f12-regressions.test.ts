import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const subscriptionAccess = readFileSync(new URL('../static/subscription-access.js', import.meta.url), 'utf8');
const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
function overviewTraffic(element: (selector: string) => any) {
  const start = subscriptionAccess.indexOf('  function renderTraffic(');
  const end = subscriptionAccess.indexOf('  function current(', start);
  assert.ok(start >= 0 && end > start);
  return runInNewContext(subscriptionAccess.slice(start, end) + ';renderTraffic', {
    deps: { $: element, esc: escapeHtml, iconHTML: () => '', getSession: () => ({ authenticated: true, admin: true }) },
  });
}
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
  for (const expire of ['invalid', '1800000000', -1, true, {}, Infinity, 253402272000]) {
    assert.doesNotMatch(trafficBar({ total: 1024, upload: 0, download: 0, expire }), /已到期|剩余|剩.*天|traffic-warn/);
  }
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

test('overview traffic waits for current sources and does not trust stale summary counts', () => {
  const box = { innerHTML: '' }, hint = { textContent: '' };
  const draw = overviewTraffic(selector => selector === '#trafficList' ? box : hint);
  const bar = runInNewContext(section('function trafficBar(t)', 'function renderSubs()') + ';trafficBar', {
    esc: escapeHtml, fmtBytes: (value: number) => value + ' B',
  });
  const render = (loaded: boolean, subs: any[]) => draw(subs, loaded, false, bar);
  render(false, []);
  assert.match(box.innerHTML, /加载中/);
  assert.doesNotMatch(box.innerHTML, /0 B|0%/);
  const freshZero = [{ name: 'source', traffic: { total: 1024, upload: 0, download: 0 } }];
  render(true, freshZero);
  assert.match(hint.textContent, /1\/1/);
  assert.match(box.innerHTML, /0 B \/ 1024 B · 0%/);
  render(true, [{ name: 'source', traffic: { total: 1024, upload: 5 } }]);
  assert.match(box.innerHTML, /流量用量未知/);
  assert.doesNotMatch(box.innerHTML, /0 B \/ 1024 B · 0%/);
  render(true, [{ name: '<img src=x onerror=alert(1)>', traffic: { total: 1024, upload: 0, download: 0 } }]);
  assert.match(box.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(box.innerHTML, /<img/);
  render(true, []);
  assert.match(box.innerHTML, /暂无订阅流量/);
  assert.match(hint.textContent, /^0\/0$/);
  render(true, [{ name: 'source' }]);
  assert.match(box.innerHTML, /暂未上报流量信息/);
  assert.match(hint.textContent, /^0\/1$/);
  const bars: any[] = [];
  const expire = Math.floor(Date.now() / 1000) + 86400;
  draw([{ name: 'invalid', traffic: { total: 1024, upload: 0, download: 0, expire: '1' } },
    { name: 'valid', traffic: { total: 1024, upload: 0, download: 0, expire } }], true, false,
  (traffic: any) => { bars.push(traffic); return ''; });
  assert.equal(bars[0].expire, expire);
  assert.equal(bars[0].total, 2048);
  assert.equal(bars[0].upload, 0);
  const barCount = bars.length;
  box.innerHTML = '';
  draw([{ name: 'large-a', traffic: { total: Number.MAX_SAFE_INTEGER, upload: 0, download: 0 } },
    { name: 'large-b', traffic: { total: 2, upload: 0, download: 0 } }], true, false,
  (traffic: any) => { bars.push(traffic); return ''; });
  assert.match(box.innerHTML, /large-a/);
  assert.match(box.innerHTML, /large-b/);
  assert.equal(bars.length, barCount + 2);
  assert.equal(bars[barCount].total, Number.MAX_SAFE_INTEGER);
  assert.equal(bars[barCount + 1].total, 2);
});

test('summary refresh never leaves stale overview traffic after source loading fails', async () => {
  for (const summaryFails of [false, true]) for (const cachedSources of [[], [{ name: 'Old source', traffic: { total: 1024, upload: 0, download: 0 } }]]) {
    const elements = new Map<string, any>();
    const element = (selector: string) => {
      if (!elements.has(selector)) elements.set(selector, { textContent: '', innerHTML: '', hidden: false });
      return elements.get(selector);
    };
    const requests: Array<{ path: string; resolve: (value: any) => void; reject: (reason: Error) => void }> = [];
    const state: any = { page: 'dashboard', me: { role: 'admin' }, subs: cachedSources, summary: summaryFails ? null : { traffic: {} }, runtime: null };
    const code = section('let summaryRequest = null;', "$('#btnRefreshSummary')") +
      section('function renderSummary(d)', 'function renderTraffic()') +
      section('function renderTraffic()', 'function renderChips(d)') +
      section('function trafficBar(t)', 'function renderSubs()') +
      section('let subLoadRequest = 0;', "$('#btnRefreshSubs')") +
      ';function renderSubs(){} ;({refreshSummary, loadSubs, get subsLoaded(){return subsLoaded}})';
    const actions = runInNewContext(code, {
      state, authEpoch: 0, summaryFetchedAt: 0,
      $: element, $$: () => [], isAdmin: () => true,
      api: (path: string) => new Promise((resolve, reject) => requests.push({ path, resolve, reject })),
      renderRuntime() {}, renderChips() {}, renderDist() {}, ensureCheckPolling() {},
      globalThis: {}, window: { SubHubSubscriptionAccess: { renderTraffic: overviewTraffic(element) } },
      iconHTML: () => '', esc: escapeHtml, fmtBytes: (value: number) => value + ' B',
    });
    const refreshing = actions.refreshSummary();
    assert.equal(requests[0].path, '/api/summary');
    if (summaryFails) requests[0].reject(new Error('Synthetic summary failure'));
    else requests[0].resolve({ total: 0, alive: 0, dead: 0, unknown: 0, countries: 0, tokens: 0,
      subs: cachedSources.length, runtime: { checking: false }, traffic: {} });
    await refreshing;
    if (summaryFails) void actions.loadSubs();
    assert.equal(requests[1].path, '/api/subs');
    assert.match(element('#trafficList').innerHTML, /加载中/);
    if (cachedSources.length) assert.doesNotMatch(element('#trafficList').innerHTML, /Old source/);
    requests[1].reject(new Error('Synthetic source failure'));
    await new Promise(resolve => setImmediate(resolve));
    assert.match(element('#trafficList').innerHTML, /订阅来源读取失败，请刷新重试/);
    assert.doesNotMatch(element('#trafficList').innerHTML, /Old source|0 B \/ 1024 B/);
    const retry = actions.loadSubs();
    assert.match(element('#trafficList').innerHTML, /加载中/);
    requests[2].resolve({ subs: [{ name: 'Fresh source', traffic: { total: 1024, upload: 0, download: 0 } }] });
    assert.equal(await retry, true);
    assert.match(element('#trafficList').innerHTML, /Fresh source|0 B \/ 1024 B/);
    assert.doesNotMatch(element('#trafficList').innerHTML, /加载中|读取失败|Old source/);
  }
});

test('a pending summary never duplicates an existing or newer explicit source refresh', async () => {
  for (const phase of ['newer', 'pending', 'completed']) {
    const request = deferred(), sourceReads: unknown[] = [], renders: unknown[] = [];
    const context = { authEpoch: 1, subLoadRequest: 1, subPendingRequest: phase === 'newer' ? null : 1, subsLoaded: false,
      state: { page: 'import', summary: null, runtime: null }, isAdmin: () => true,
      api: () => request.promise, loadSubs: (...args: unknown[]) => sourceReads.push(args),
      renderSummary: (value: unknown) => renders.push(value), ensureCheckPolling() {},
    };
    const refresh = runInNewContext(section('let summaryRequest = null;', "$('#btnRefreshSummary')") + ';refreshSummary', context);
    const refreshing = refresh();
    if (phase === 'newer') context.subLoadRequest++;
    if (phase === 'completed') { context.subPendingRequest = null; context.subsLoaded = true; }
    const data = { runtime: { checking: false } };
    request.resolve(data);
    assert.equal(await refreshing, true);
    assert.deepEqual(sourceReads, []);
    assert.deepEqual(renders, [data]);
  }
});

test('startup after summary failure preserves an existing source read or successful snapshot', async () => {
  for (const phase of ['pending', 'loaded', 'missing', 'missing-after-stale-request']) {
    const reads: unknown[] = [];
    const subPendingRequest = phase === 'pending' ? 1 : null;
    const context = { authEpoch: 1, subsLoaded: phase === 'loaded', subLoadRequest: 1,
      subPendingRequest, state: { me: { role: 'admin' } },
      applyTheme() {}, $$: () => [], loadMe: async () => true, goto() {}, pageFromLocation: () => 'import',
      isAdmin: () => true, loadCountries: async () => {}, refreshSummary: async () => false,
      loadSubs: () => reads.push('subs'), loadNodes() {}, loadTokens() {}, refreshPreview() {}, loadSettings() {},
    };
    if (phase === 'missing-after-stale-request') context.subLoadRequest++;
    const init = runInNewContext(section('async function init() {', '\nwindow.SubHubSubscriptionAccess?.bind') + ';init', context);
    await init();
    assert.deepEqual(reads, phase.startsWith('missing') ? ['subs'] : []);
  }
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
