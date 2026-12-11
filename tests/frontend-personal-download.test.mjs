import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('async function downloadPersonalFile(');
assert.ok(start >= 0);

function fixture(fetcher) {
  const state = { active: true }, saved = [], revoked = [], timers = [], auth = [];
  let created = 0;
  const download = runInNewContext(app.slice(start) + '\ndownloadPersonalFile;', {
    AbortSignal, Error,
    fetch: fetcher,
    URL: { createObjectURL() { created++; return 'blob:synthetic'; }, revokeObjectURL: value => revoked.push(value) },
    document: {
      createElement: () => ({ click() { saved.push({ href: this.href, filename: this.download }); }, remove() {} }),
      body: { appendChild() {} },
    },
    setTimeout: callback => timers.push(callback),
    showAuthMask: setup => { auth.push(setup); state.active = false; },
  });
  const owner = { current: () => state.active, controller: new AbortController() };
  return { state, saved, revoked, timers, auth, owner, download, get created() { return created; } };
}

test('personal downloads validate each format and use fixed filenames before revoking blob URLs', async () => {
  for (const [format, mime, extension] of [['clash', 'text/yaml', 'yaml'],
    ['singbox', 'application/json', 'json'], ['base64', 'text/plain', 'txt']]) {
    const view = fixture(async () => new Response('synthetic configuration', {
      headers: { 'Content-Type': mime + '; charset=utf-8', 'Content-Disposition': 'attachment; filename="untrusted.exe"' },
    }));
    assert.equal(await view.download('/sub/synthetic', format, view.owner), true);
    assert.deepEqual(view.saved, [{ href: 'blob:synthetic', filename: 'wz-proxy-' + format + '.' + extension }]);
    assert.equal(view.created, 1);
    view.timers[0]();
    assert.deepEqual(view.revoked, ['blob:synthetic']);
  }
});

test('authorization and HTML error responses cannot be saved as subscription configurations', async () => {
  for (const [status, mime, content] of [[403, 'application/json', JSON.stringify({ error: '订阅已停用' })],
    [200, 'text/html', '<html>upstream error</html>']]) {
    const view = fixture(async () => new Response(content, { status, headers: { 'Content-Type': mime } }));
    await assert.rejects(view.download('/sub/synthetic', 'clash', view.owner), /订阅已停用|响应格式异常/);
    assert.equal(view.created, 0);
    assert.equal(view.saved.length, 0);
  }
});

test('an expired download prompts authentication and never writes a file', async () => {
  const view = fixture(async () => new Response(JSON.stringify({ error: '请先登录', auth: true }), {
    status: 401, headers: { 'Content-Type': 'application/json' },
  }));
  await assert.rejects(view.download('/sub/synthetic', 'singbox', view.owner), /请先登录/);
  assert.deepEqual(view.auth, [false]);
  assert.equal(view.created, 0);
});

test('session changes during either response headers or body reading prevent download side effects', async () => {
  for (const boundary of ['headers', 'body']) {
    let complete;
    const pending = new Promise(resolve => { complete = resolve; });
    const view = fixture(() => boundary === 'headers' ? pending : Promise.resolve({
      ok: true, headers: new Headers({ 'Content-Type': 'text/yaml' }), blob: () => pending,
    }));
    const result = view.download('/sub/synthetic', 'clash', view.owner);
    await Promise.resolve();
    view.state.active = false;
    complete(boundary === 'headers'
      ? new Response('config', { headers: { 'Content-Type': 'text/yaml' } }) : new Blob(['config']));
    assert.equal(await result, false);
    assert.equal(view.saved.length, 0);
    assert.equal(view.created, 0);
  }
});

test('download cancellation reaches fetch and an empty export produces actionable feedback', async () => {
  let signal;
  const view = fixture((_url, options) => new Promise((_resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  const download = view.download('/sub/synthetic', 'clash', view.owner);
  view.owner.controller.abort();
  await assert.rejects(download, /取消或超时/);
  assert.equal(signal.aborted, true);
  assert.equal(view.created, 0);
  const empty = fixture(async () => new Response('', { headers: { 'Content-Type': 'text/plain' } }));
  await assert.rejects(empty.download('/sub/synthetic', 'base64', empty.owner), /暂无可导出/);
  assert.equal(empty.created, 0);
});
