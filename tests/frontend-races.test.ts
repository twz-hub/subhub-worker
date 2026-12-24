import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker);
  const end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'expected ' + startMarker + ' section');
  return app.slice(start, end).trim();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('unknown DNS probe results are shown as skipped with their reason', () => {
  const labelsStart = app.indexOf('const FAIL_REASON_LABELS = {');
  const labelsEnd = app.indexOf('\n};', labelsStart) + 3;
  assert.ok(labelsStart >= 0 && labelsEnd > labelsStart);
  const labels = app.slice(labelsStart, labelsEnd);
  const badge = section('function statusBadge(n) {', '\nfunction sortedNodes() {');
  const statusBadge = runInNewContext('(() => { ' + labels + ' ' + badge + ' return statusBadge; })()') as (node: unknown) => string;
  const html = statusBadge({ status: 'unknown', fail_reason: 'dns' });
  assert.match(html, /已跳过/);
  assert.match(html, /解析失败/);
});

test('loadTokens ignores an older response that resolves after a newer request', async () => {
  const pending: Array<ReturnType<typeof deferred<{ tokens: string[] }>>> = [];
  const state = { tokens: [] as string[] };
  let renders = 0;
  const loadSource = section('async function loadTokens() {', '\nfunction renderTokens() {');
  const loadTokens = runInNewContext('(() => { let tokenLoadRequest = 0; ' + loadSource + ' return loadTokens; })()', {
    api: () => { const next = deferred<{ tokens: string[] }>(); pending.push(next); return next.promise; },
    state,
    authEpoch: 0,
    isAdmin: () => true,
    renderTokens: () => { renders++; },
  }) as () => Promise<void>;

  const older = loadTokens();
  const newer = loadTokens();
  pending[1].resolve({ tokens: ['new'] });
  await newer;
  pending[0].resolve({ tokens: ['old'] });
  await older;

  assert.deepEqual(state.tokens, ['new']);
  assert.equal(renders, 1);
});

test('loadUsers ignores an older response that resolves after a newer request', async () => {
  type User = { id: string; username: string; role: 'admin' | 'user' };
  const pending: Array<ReturnType<typeof deferred<{ users: User[] }>>> = [];
  const state = { users: [] as User[] };
  const userList = { innerHTML: '' };
  const loadSource = section('async function loadUsers() {', "\n$('#btnCreateUser').addEventListener");
  const loadUsers = runInNewContext('(() => { let userLoadRequest = 0; ' + loadSource + ' return loadUsers; })()', {
    isAdmin: () => true,
    api: () => { const next = deferred<{ users: User[] }>(); pending.push(next); return next.promise; },
    state,
    $: () => userList,
    iconHTML: (name: string) => '<' + name + '>',
    esc: (value: string) => value,
    authEpoch: 0,
  }) as () => Promise<void>;

  const older = loadUsers();
  const newer = loadUsers();
  pending[1].resolve({ users: [{ id: 'new-id', username: 'new-user', role: 'user' }] });
  await newer;
  pending[0].resolve({ users: [{ id: 'old-id', username: 'old-user', role: 'user' }] });
  await older;

  assert.equal(state.users[0]?.username, 'new-user');
  assert.match(userList.innerHTML, /new-user/);
  assert.doesNotMatch(userList.innerHTML, /old-user/);
});

for (const [loader, path, label, source] of [
  ['loadTokens', '/api/tokens', '密钥', section('let tokenLoadRequest = 0;', '\nfunction renderTokens() {')],
  ['loadUsers', '/api/users', '用户', section('let userLoadRequest = 0;', "\n$('#btnCreateUser').addEventListener")],
]) {
  test(`${loader} reports only the current administrator's latest request failure`, async () => {
    const requests: string[] = [], messages: string[][] = [];
    let admin = true;
    const context = {
      authEpoch: 0, isAdmin: () => admin,
      api: async (url: string) => { requests.push(url); throw new Error(`failure ${requests.length}`); },
      toast: (message: string, type: string) => messages.push([message, type]),
    };
    const load = runInNewContext(`${source}\n${loader}`, context) as () => Promise<void>;
    await Promise.all([load(), load()]);
    assert.deepEqual(messages, [[`${label}列表加载失败：failure 2`, 'err']]);
    const expired = load();
    context.authEpoch++;
    await expired;
    const demoted = load();
    admin = false;
    await demoted;
    assert.deepEqual(requests, [path, path, path, path]);
    assert.deepEqual(messages, [[`${label}列表加载失败：failure 2`, 'err']]);
  });
}

test('loadCountries ignores an older response that resolves after a newer request', async () => {
  type Country = [string, string, string, number];
  const pending: Array<ReturnType<typeof deferred<{ countries: Country[] }>>> = [];
  const state = { countries: [] as Country[], filters: { country: 'US' } };
  const countryFilter = { value: 'US', innerHTML: '' };
  const loadSource = section('function setDisabled(', '\nlet nodeLoadFailNotified = false;');
  const loadCountries = runInNewContext('(() => { let countryLoadRequest = 0; ' + loadSource + ' return loadCountries; })()', {
    api: () => { const next = deferred<{ countries: Country[] }>(); pending.push(next); return next.promise; },
    state,
    $: () => countryFilter,
    esc: (value: string) => value,
    authEpoch: 0,
  }) as () => Promise<void>;
  const country = (code: string, label: string): Country => [code, code, label, 1];

  const older = loadCountries();
  const newer = loadCountries();
  pending[1].resolve({ countries: [country('CA', 'Canada')] });
  await newer;
  pending[0].resolve({ countries: [country('US', 'United States')] });
  await older;

  assert.equal(state.countries[0]?.[0], 'CA');
  assert.match(countryFilter.innerHTML, /Canada/);
  assert.doesNotMatch(countryFilter.innerHTML, /United States/);
  assert.equal(countryFilter.value, 'US');
});

test('refreshPreview ignores an older response that resolves after a newer request', async () => {
  type Preview = { info: { proxy_count: number; countries: string[]; group_count: number; singbox_skipped: number; links_skipped: number }; groups: Array<{ type: string; name: string; count: number }> };
  const pending: Array<ReturnType<typeof deferred<Preview>>> = [];
  const elements = new Map([
    ['#pkgNodes', { textContent: '' }],
    ['#pkgGroups', { textContent: '' }],
    ['#pkgSingboxSkipped', { textContent: '' }],
    ['#pkgLinksSkipped', { textContent: '' }],
    ['#groupPreview', { innerHTML: '' }],
  ]);
  const previewSource = section('async function refreshPreview() {', "\n$('#btnRefreshPreview').addEventListener");
  const refreshPreview = runInNewContext('(() => { let previewRequest = 0; ' + previewSource + ' return refreshPreview; })()', {
    api: () => { const next = deferred<Preview>(); pending.push(next); return next.promise; },
    state: { summary: null, me: { authenticated: true } },
    authEpoch: 0,
    $: (selector: string) => elements.get(selector),
    esc: (value: string) => value,
  }) as () => Promise<void>;
  const response = (name: string): Preview => ({
    info: { proxy_count: 1, countries: ['US'], group_count: 1, singbox_skipped: 15, links_skipped: 9 },
    groups: [{ type: 'vless', name, count: 1 }],
  });

  const older = refreshPreview();
  const newer = refreshPreview();
  pending[1].resolve(response('new'));
  await newer;
  pending[0].resolve(response('old'));
  await older;

  assert.match(elements.get('#groupPreview')!.innerHTML, /new/);
  assert.doesNotMatch(elements.get('#groupPreview')!.innerHTML, /old/);
  assert.equal(elements.get('#pkgSingboxSkipped')!.textContent, '15 个');
  assert.equal(elements.get('#pkgLinksSkipped')!.textContent, '9 个');
});
