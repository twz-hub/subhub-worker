import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('let previewRequest = 0;');
const end = app.indexOf("\n$('#btnRefreshPreview').addEventListener", start);
assert.ok(start >= 0 && end > start);
const response = (name = 'current group') => ({ info: { proxy_count: 4, countries: ['US'], group_count: 1 },
  groups: [{ type: 'select', name, count: 4 }] });

function harness() {
  const elements = new Map<string, any>();
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, { textContent: 'old count', innerHTML: 'old group' });
    return elements.get(selector);
  };
  const pending: Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }> = [];
  const state = { summary: null, me: { authenticated: true } };
  const actions = runInNewContext(`(() => {
    let authEpoch = 0;
    ${app.slice(start, end)}
    return { refreshPreview, expire() { authEpoch++; state.me.authenticated = false; },
      login() { state.me.authenticated = true; } };
  })()`, {
    state, $: element,
    api: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    esc: (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
      char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!)),
  }) as { refreshPreview: () => Promise<void>; expire: () => void; login: () => void };
  return { ...actions, element, pending };
}

test('preview failures clear old counts and groups, escape the error, and allow retry', async () => {
  const view = harness();
  const failed = view.refreshPreview();
  view.pending[0].reject(new Error('upstream <unavailable>'));
  await failed;
  for (const id of ['pkgNodes', 'pkgGroups', 'pkgSingboxSkipped', 'pkgLinksSkipped']) {
    assert.equal(view.element('#' + id).textContent, '—');
  }
  assert.match(view.element('#groupPreview').innerHTML, /预览加载失败/);
  assert.match(view.element('#groupPreview').innerHTML, /upstream &lt;unavailable&gt;/);
  assert.doesNotMatch(view.element('#groupPreview').innerHTML, /old group|<unavailable>/);

  const retry = view.refreshPreview();
  view.pending[1].resolve(response());
  await retry;
  assert.equal(view.element('#pkgNodes').textContent, '4 个（1 个节点组）');
  assert.match(view.element('#groupPreview').innerHTML, /current group/);
  assert.doesNotMatch(view.element('#groupPreview').innerHTML, /预览加载失败/);
});

test('an older preview failure cannot erase a newer successful preview', async () => {
  const view = harness();
  const old = view.refreshPreview(), current = view.refreshPreview();
  view.pending[1].resolve(response('new group'));
  await current;
  view.pending[0].reject(new Error('old failure'));
  await old;
  assert.equal(view.element('#pkgNodes').textContent, '4 个（1 个节点组）');
  assert.match(view.element('#groupPreview').innerHTML, /new group/);
  assert.doesNotMatch(view.element('#groupPreview').innerHTML, /old failure/);
});

for (const outcome of ['success', 'failure'] as const) {
  test(`a preview ${outcome} arriving after logout cannot overwrite the next session`, async () => {
    const view = harness();
    const old = view.refreshPreview();
    view.expire();
    view.login();
    view.element('#pkgNodes').textContent = 'next session';
    view.element('#groupPreview').innerHTML = 'next session';
    if (outcome === 'success') view.pending[0].resolve(response('previous private group'));
    else view.pending[0].reject(new Error('previous private failure'));
    await old;
    assert.equal(view.element('#pkgNodes').textContent, 'next session');
    assert.equal(view.element('#groupPreview').innerHTML, 'next session');
  });
}
