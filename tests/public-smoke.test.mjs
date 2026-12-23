import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { normalizeTarget, parseArguments, runPublicSmoke, main } from '../scripts/public-smoke.mjs';

const headers = {
  'content-security-policy': "default-src 'self'",
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'set-cookie': 'SENTINEL_PRIVATE_COOKIE=do-not-report',
};
const assets = { 'index.html': '<!doctype html><h1>synthetic</h1>', 'app.js': 'console.log("synthetic");', 'style.css': 'body { color: black; }' };

function fixtureFetch(mutate = value => value) {
  const calls = [];
  const fetch = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ url: String(url), options });
    let status = 200, body;
    if (path === '/' || Object.hasOwn(assets, path.slice(1))) body = assets[path === '/' ? 'index.html' : path.slice(1)];
    else if (path === '/api/panel/status') body = JSON.stringify({ ok: true, protected: true, setup_required: false });
    else if (path === '/api/me') { status = 401; body = JSON.stringify({ ok: false, auth: true, authenticated: false, protected: true, setup_required: false }); }
    else if (path === '/api/nodes') { status = 401; body = JSON.stringify({ ok: false, auth: true, setup_required: false }); }
    else { status = 404; body = JSON.stringify({ ok: false, error: 'SENTINEL_PRIVATE_ERROR' }); }
    const result = mutate({ path, status, body, headers: { ...headers } });
    return new Response(result.body, { status: result.status, headers: result.headers });
  };
  return { calls, fetch };
}

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'subhub-public-smoke-'));
  t.after(async () => {
    assert.equal(dirname(directory), tmpdir());
    assert.match(basename(directory), /^subhub-public-smoke-/);
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test('public smoke accepts only a root HTTPS origin or literal HTTP loopback', () => {
  assert.equal(normalizeTarget('https://panel.example.invalid'), 'https://panel.example.invalid');
  assert.equal(normalizeTarget('http://127.0.0.1:8800/'), 'http://127.0.0.1:8800');
  assert.equal(normalizeTarget('http://[::1]:8800'), 'http://[::1]:8800');
  for (const value of ['http://example.com', 'http://localhost', 'https://user:pass@example.com',
    'https://example.com/?token=secret', 'https://example.com/#private', 'https://example.com/path',
    'file:///tmp/a', 'https://example.com/../', 'https://example.com/?', ' https://example.com']) {
    assert.throws(() => normalizeTarget(value), /INVALID_TARGET/);
  }
});

test('public smoke arguments reject unknown, duplicated and missing options', () => {
  assert.deepEqual(parseArguments(['--help']), { help: true });
  assert.deepEqual(parseArguments(['--url', 'https://panel.example.invalid', '--timeout-ms', '3000']),
    { url: 'https://panel.example.invalid', timeoutMs: 3000 });
  for (const args of [[], ['--url'], ['--url', 'https://x', '--url', 'https://y'], ['--cookie', 'private'],
    ['--url', 'https://x', '--timeout-ms', 'NaN'], ['--url', 'https://x', '--timeout-ms', '1'],
    ['--url', 'https://x', '--timeout-ms', '30001'], ['--help', '--url', 'https://x']]) {
    assert.throws(() => parseArguments(args), /INVALID_ARGUMENTS/);
  }
});

test('public smoke checks eight fixed GET paths without credentials or redirects', async () => {
  const view = fixtureFetch();
  const report = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: view.fetch });
  assert.equal(report.healthy, true);
  assert.equal(report.total, 8);
  assert.equal(report.passed, 8);
  assert.deepEqual(view.calls.map(call => new URL(call.url).pathname),
    ['/', '/index.html', '/app.js', '/style.css', '/api/panel/status', '/api/me', '/api/nodes', '/api/public-smoke-missing']);
  for (const { options } of view.calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, { Accept: 'application/json, text/html, */*' });
  }
  assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE|do-not-report|console\.log|synthetic<|set-cookie/i);
});

for (const [status, location] of [[307, '/'], [308, 'https://panel.example.invalid/']]) {
  test(`public smoke accepts ${status} index canonicalization without following it`, async t => {
    const root = await temporary(t);
    for (const [name, body] of Object.entries(assets)) await writeFile(join(root, name), body);
    const view = fixtureFetch(value => value.path === '/index.html' ?
      { ...value, status, body: '', headers: { ...value.headers, location } } : value);
    const report = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: view.fetch, assetsFrom: root });
    assert.equal(report.healthy, true);
    assert.equal(view.calls.length, 8);
    assert.equal(report.checks.find(check => check.path === '/index.html').canonicalRoot, true);
    assert.equal(report.checks.find(check => check.path === '/').matchesLocal, true);
  });
}

for (const location of ['https://elsewhere.invalid/', '/other', '/?token=SENTINEL_PRIVATE', '/#SENTINEL_PRIVATE',
  'https://user:pass@panel.example.invalid/', '//elsewhere.invalid/', '/other/../', '/?', '/#', '']) {
  test(`public smoke rejects noncanonical index redirects: ${location || 'missing location'}`, async () => {
    const view = fixtureFetch(value => value.path === '/index.html' ?
      { ...value, status: 307, body: '', headers: { ...value.headers, location } } : value);
    const report = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: view.fetch });
    assert.equal(report.healthy, false);
    assert.equal(report.checks.find(check => check.path === '/index.html').code, 'HTTP_STATUS');
    assert.equal(view.calls.length, 8);
    assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE|user:pass/);
  });
}

test('public smoke still detects a wrong home page when index canonicalization succeeds', async t => {
  const root = await temporary(t);
  for (const [name, body] of Object.entries(assets)) await writeFile(join(root, name), body);
  const view = fixtureFetch(value => value.path === '/' ? { ...value, body: 'wrong home page' } :
    value.path === '/index.html' ? { ...value, status: 307, body: '', headers: { ...value.headers, location: '/' } } : value);
  const report = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: view.fetch, assetsFrom: root });
  assert.equal(report.healthy, false);
  assert.equal(report.checks.find(check => check.path === '/').code, 'ASSET_MISMATCH');
  assert.equal(report.checks.find(check => check.path === '/index.html').passed, true);
});

for (const [name, mutate, code] of [
  ['unexpected successful anonymous access', value => value.path === '/api/nodes' ? { ...value, status: 200 } : value, 'HTTP_STATUS'],
  ['missing security headers', value => ({ ...value, headers: {} }), 'SECURITY_HEADERS'],
  ['uninitialized application', value => value.path === '/api/panel/status' ? { ...value, body: '{"ok":true,"protected":true,"setup_required":true}' } : value, 'API_SHAPE'],
  ['non-JSON API body', value => value.path === '/api/me' ? { ...value, body: 'SENTINEL_PRIVATE_BACKEND_DUMP' } : value, 'API_SHAPE'],
  ['anonymous flag missing', value => value.path === '/api/nodes' ? { ...value, body: '{"ok":false}' } : value, 'API_SHAPE'],
  ['redirect', value => value.path === '/app.js' ? { ...value, status: 302, headers: { ...value.headers, location: 'https://private.invalid/token=SENTINEL_PRIVATE' } } : value, 'HTTP_STATUS'],
  ['over-limit response', value => value.path === '/api/me' ? { ...value, body: 'SENTINEL_PRIVATE'.repeat(5000) } : value, 'BODY_LIMIT'],
]) {
  test(`public smoke fails closed for ${name} and redacts response content`, async () => {
    const report = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: fixtureFetch(mutate).fetch });
    assert.equal(report.healthy, false);
    assert.ok(report.checks.some(check => check.code === code));
    assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE|BACKEND_DUMP|private\.invalid/);
  });
}

test('public smoke bounds hanging requests and body reads without leaking errors', async () => {
  const timeout = await runPublicSmoke({ url: 'https://panel.example.invalid', timeoutMs: 250,
    fetch: async () => new Promise(() => {}) });
  assert.equal(timeout.passed, 0);
  assert.ok(timeout.checks.every(check => check.code === 'TIMEOUT'));
  const streaming = await runPublicSmoke({ url: 'https://panel.example.invalid', timeoutMs: 250,
    fetch: async () => new Response(new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() {} }), { headers }) });
  assert.ok(streaming.checks.every(check => check.code === 'TIMEOUT'));
  const rejected = await runPublicSmoke({ url: 'https://panel.example.invalid',
    fetch: async () => { throw new Error('SENTINEL_PRIVATE_NETWORK_CREDENTIAL'); } });
  assert.ok(rejected.checks.every(check => check.code === 'REQUEST_FAILED'));
  assert.doesNotMatch(JSON.stringify(rejected), /SENTINEL_PRIVATE/);
});

test('public smoke optionally validates exact local asset bytes and reports only digests', async t => {
  const root = await temporary(t);
  const directory = join(root, 'static');
  await mkdir(directory);
  for (const [name, body] of Object.entries(assets)) await writeFile(join(directory, name), body);
  const report = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: fixtureFetch().fetch, assetsFrom: directory });
  assert.equal(report.healthy, true);
  assert.equal(report.checks.find(check => check.path === '/app.js').sha256,
    createHash('sha256').update(assets['app.js']).digest('hex'));
  await writeFile(join(directory, 'app.js'), 'different');
  const mismatch = await runPublicSmoke({ url: 'https://panel.example.invalid', fetch: fixtureFetch().fetch, assetsFrom: directory });
  assert.equal(mismatch.healthy, false);
  assert.equal(mismatch.checks.find(check => check.path === '/app.js').code, 'ASSET_MISMATCH');
  assert.equal(mismatch.checks.find(check => check.path === '/app.js').matchesLocal, false);
});

test('public smoke validates local assets before making requests', async t => {
  const root = await temporary(t);
  const view = fixtureFetch();
  await assert.rejects(runPublicSmoke({ url: 'https://panel.example.invalid', fetch: view.fetch, assetsFrom: root }), /INVALID_ASSETS/);
  assert.equal(view.calls.length, 0);
});

test('public smoke rejects a linked static directory or parent before issuing requests', async t => {
  const root = await temporary(t);
  const directory = join(root, 'real'), child = join(directory, 'child'), linked = join(root, 'linked');
  await mkdir(child, { recursive: true });
  for (const [name, body] of Object.entries(assets)) {
    await writeFile(join(directory, name), body);
    await writeFile(join(child, name), body);
  }
  await symlink(directory, linked, process.platform === 'win32' ? 'junction' : 'dir');
  for (const assetsFrom of [linked, join(linked, 'child')]) {
    const view = fixtureFetch();
    await assert.rejects(runPublicSmoke({ url: 'https://panel.example.invalid', fetch: view.fetch, assetsFrom }), /INVALID_ASSETS/);
    assert.equal(view.calls.length, 0);
  }
});

test('public smoke CLI does not create empty report files for invalid local assets', async t => {
  const root = await temporary(t);
  const output = join(root, 'must-not-exist.json');
  const view = fixtureFetch();
  assert.equal(await main(['--url', 'https://panel.example.invalid', '--assets-from', root, '--output', output],
    { fetch: view.fetch, log: { log() {}, error() {} } }), 1);
  await assert.rejects(access(output), { code: 'ENOENT' });
  assert.equal(view.calls.length, 0);
});

test('public smoke CLI creates a private report once and refuses to overwrite', async t => {
  const root = await temporary(t);
  const output = join(root, 'report.json');
  const messages = [];
  const log = { log: message => messages.push(message), error: message => messages.push(message) };
  assert.equal(await main(['--url', 'https://panel.example.invalid', '--output', output], { fetch: fixtureFetch().fetch, log }), 0);
  assert.equal(JSON.parse(await readFile(output, 'utf8')).healthy, true);
  const view = fixtureFetch();
  assert.equal(await main(['--url', 'https://panel.example.invalid', '--output', output], { fetch: view.fetch, log }), 1);
  assert.equal(view.calls.length, 0);
  assert.match(messages.at(-1), /OUTPUT_EXISTS/);
  assert.equal(await main(['--url', 'https://panel.example.invalid'], { fetch: fixtureFetch(value => ({ ...value, status: 503 })).fetch, log }), 1);
  assert.equal(await main(['--help'], { log }), 0);
  assert.equal(await main(['--cookie', 'SENTINEL_PRIVATE'], { log }), 1);
  assert.doesNotMatch(messages.join('\n'), /SENTINEL_PRIVATE/);
});
