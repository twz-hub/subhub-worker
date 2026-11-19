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

test('refreshPreview ignores an older response that resolves after a newer request', async () => {
  type Preview = { info: { proxy_count: number; countries: string[]; group_count: number }; groups: Array<{ type: string; name: string; count: number }> };
  const pending: Array<ReturnType<typeof deferred<Preview>>> = [];
  const elements = new Map([
    ['#pkgNodes', { textContent: '' }],
    ['#pkgGroups', { textContent: '' }],
    ['#groupPreview', { innerHTML: '' }],
  ]);
  const previewSource = section('async function refreshPreview() {', "\n$('#btnRefreshPreview').addEventListener");
  const refreshPreview = runInNewContext('(() => { let previewRequest = 0; ' + previewSource + ' return refreshPreview; })()', {
    api: () => { const next = deferred<Preview>(); pending.push(next); return next.promise; },
    state: { summary: null },
    $: (selector: string) => elements.get(selector),
    esc: (value: string) => value,
  }) as () => Promise<void>;
  const response = (name: string): Preview => ({
    info: { proxy_count: 1, countries: ['US'], group_count: 1 },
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
});
