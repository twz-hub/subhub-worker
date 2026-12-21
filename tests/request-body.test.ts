import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareSmallJsonRequest, SMALL_JSON_BODY_LIMIT, SMALL_JSON_BODY_TIMEOUT_MS } from '../src/request-body';
import { SECURITY_CSP } from '../src/util';

const origin = 'https://panel.example.invalid';
function request(path: string, body: BodyInit | null = '{}', headers: HeadersInit = {}, method = 'POST') {
  return new Request(origin + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  });
}
async function rejected(value: Promise<Request | Response>, status: number) {
  const response = await value;
  assert.ok(response instanceof Response);
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Content-Security-Policy'), SECURITY_CSP);
  assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  return response;
}

test('small public and user bodies are buffered with their headers and JSON intact', async () => {
  for (const path of ['/api/login', '/api/register?source=panel', '/api/setup', '/api/my/subscription/request', '/api/my/subscription/rotate', '/api/users/password', '/api/logout',
    '/api/me/password', '/api/me/sessions/revoke-all', '/api/me/sessions/revoke', '/api/users/create', '/api/security/revoke-sessions',
    '/api/subscriptions/signed-link/revoke-token']) {
    const text = JSON.stringify({ username: 'synthetic-user', password: 'synthetic-password', note: '\u4e2d' });
    const incoming = request(path, text, {
      'Content-Length': '1', 'CF-Connecting-IP': '198.51.100.19', Cookie: 'synthetic-cookie=value',
    });
    const prepared = await prepareSmallJsonRequest(incoming);
    assert.ok(prepared instanceof Request);
    assert.notEqual(prepared, incoming);
    assert.equal(prepared.url, incoming.url);
    assert.equal(prepared.method, 'POST');
    assert.equal(prepared.headers.get('Origin'), origin);
    assert.equal(prepared.headers.get('CF-Connecting-IP'), '198.51.100.19');
    assert.equal(prepared.headers.get('Cookie'), 'synthetic-cookie=value');
    assert.equal(prepared.headers.get('Content-Length'), null);
    assert.equal(await prepared.text(), text);
  }
});

test('administrator bulk bodies and non-POST routes are left unread for their existing authorization', async () => {
  for (const path of ['/api/nodes/import', '/api/restore', '/api/login/']) {
    const incoming = request(path, '{}');
    assert.equal(await prepareSmallJsonRequest(incoming), incoming);
    assert.equal(incoming.bodyUsed, false);
  }
  const get = request('/api/login', null, {}, 'GET');
  assert.equal(await prepareSmallJsonRequest(get), get);
});

test('empty bodies retain the established empty-object behavior', async () => {
  const prepared = await prepareSmallJsonRequest(request('/api/login', null));
  assert.ok(prepared instanceof Request);
  assert.deepEqual(await prepared.json(), {});
});

test('bad origins and content types reject and cancel without awaiting the source', async () => {
  for (const [headers, status] of [
    [{ Origin: 'https://other.example.invalid' }, 403],
    [{ Origin: 'null' }, 403],
    [{ 'Content-Type': 'text/plain' }, 415],
  ] as const) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; return new Promise(() => {}); } });
    await rejected(prepareSmallJsonRequest(request('/api/register', body, headers)), status);
    assert.equal(cancelled, true);
  }
});

test('declared and streamed authentication bodies cannot exceed the byte limit', async () => {
  await rejected(prepareSmallJsonRequest(request('/api/setup', '{}', { 'Content-Length': String(SMALL_JSON_BODY_LIMIT + 1) })), 413);
  const exact = JSON.stringify({ note: 'a'.repeat(SMALL_JSON_BODY_LIMIT - 11) });
  assert.equal(Buffer.byteLength(exact), SMALL_JSON_BODY_LIMIT);
  assert.ok(await prepareSmallJsonRequest(request('/api/login', exact)) instanceof Request);
  await rejected(prepareSmallJsonRequest(request('/api/login', exact + ' ', {
    'Content-Length': '1', 'X-Subhub-Prepared': 'true',
  })), 413);
  const unicode = JSON.stringify({ note: '\u4e2d'.repeat(3000) });
  assert.ok(unicode.length < SMALL_JSON_BODY_LIMIT);
  await rejected(prepareSmallJsonRequest(request('/api/login', unicode)), 413);
});

test('malformed JSON and non-object authentication payloads reject before queuing', async () => {
  for (const body of ['{', 'null', '[]', '"text"', '12', 'true']) {
    await rejected(prepareSmallJsonRequest(request('/api/login', body)), 400);
  }
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.error(new Error('SYNTHETIC_PRIVATE_DETAIL')); } });
  const response = await rejected(prepareSmallJsonRequest(request('/api/login', body)), 400);
  assert.doesNotMatch(await response.text(), /SYNTHETIC_PRIVATE_DETAIL/);
});

test('small JSON bodies enforce structural depth and strict UTF-8 decoding', async () => {
  let nested = '0';
  for (let index = 0; index < 33; index++) nested = `{"a":${nested}}`;
  await rejected(prepareSmallJsonRequest(request('/api/login', nested)), 400);
  const malformed = new Uint8Array([123, 34, 110, 111, 116, 101, 34, 58, 34, 0xc3, 0x28, 34, 125]);
  await rejected(prepareSmallJsonRequest(request('/api/login', malformed)), 400);
});

test('unfinished public bodies time out and cancel without waiting for cancel hooks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; return new Promise(() => {}); } });
  const pending = prepareSmallJsonRequest(request('/api/login', body));
  t.mock.timers.tick(SMALL_JSON_BODY_TIMEOUT_MS);
  await rejected(pending, 408);
  assert.equal(cancelled, true);
});

test('aborted public requests do not wait for the authentication body deadline', async () => {
  const controller = new AbortController();
  const body = new ReadableStream<Uint8Array>();
  const incoming = new Request(origin + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal, duplex: 'half',
  } as RequestInit);
  const pending = prepareSmallJsonRequest(incoming);
  controller.abort();
  await rejected(pending, 408);
});
