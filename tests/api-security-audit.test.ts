import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Context, Env } from '../src/types.ts';
import { AppSignal, PublicError, sha256, textEncoder } from '../src/util.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { apiRoutes } = await import('../src/api.ts');
const { preauthorizeApplicationRequest, prepareApplicationRequestBody } = await import('../src/application.ts');
const { errorResponse } = await import('../src/error-response.ts');

function context(path: string, data: Record<string, unknown>, retry: number | null = null) {
  let admissions = 0;
  const env = {
    REMOTE_HTTP_ENABLED: 'false',
    DB: { prepare: () => { throw new Error('unexpected database access'); } },
    CLOUD: { dataWriteSerialized: true, admitSourceMutation: () => { admissions++; return retry; } },
  } as unknown as Env;
  const url = new URL(path, 'https://panel.example.invalid');
  return { ctx: { env, url, request: new Request(url), data } as Context, admissions: () => admissions };
}

test('all import and preview modes consume admission before parsing, database reads or remote fetching', async () => {
  for (const path of ['/api/nodes/import', '/api/nodes/preview-import']) {
    for (const data of [
      { mode: 'sub', value: 'https://source.example.invalid/?token=synthetic-secret' },
      { mode: 'text', value: 'invalid feed' },
      { value: 'invalid feed', source_url: 'https://source.example.invalid/' },
    ]) {
      const fixture = context(path, data, 17);
      const response = await apiRoutes['POST ' + path](fixture.ctx);
      assert.equal(response.status, 429);
      assert.equal(response.headers.get('Retry-After'), '17');
      assert.match(response.headers.get('Cache-Control') || '', /no-store/);
      assert.deepEqual(await response.json(), { ok: false, error: '手动同步请求过于频繁，请稍后重试', retry_after: 17 });
      assert.equal(fixture.admissions(), 1);
    }
  }
});

test('import inputs reject coercion and unknown modes before database access', async () => {
  for (const path of ['/api/nodes/import', '/api/nodes/preview-import']) {
    for (const data of [
      { mode: 'unexpected', value: 'synthetic-secret' }, { mode: {}, value: 'synthetic-secret' },
      { value: {} }, { value: ['synthetic-secret'] }, { value: 123 }, {},
    ]) {
      const fixture = context(path, data);
      await assert.rejects(apiRoutes['POST ' + path](fixture.ctx), PublicError);
      assert.equal(fixture.admissions(), 1);
    }
  }
});

test('omitted mode remains compatible with pasted text and remote mode retains disabled egress', async () => {
  const legacy = context('/api/nodes/preview-import', { value: 'invalid feed' });
  legacy.ctx.env.DB = { prepare: () => ({ all: async () => ({ results: [] }) }) } as unknown as Env['DB'];
  assert.equal((await apiRoutes['POST /api/nodes/preview-import'](legacy.ctx)).status, 200);
  const remote = context('/api/nodes/preview-import', { mode: 'sub', value: 'https://source.example.invalid/' });
  await assert.rejects(apiRoutes['POST /api/nodes/preview-import'](remote.ctx),
    (error: unknown) => error instanceof AppSignal && error.code === 'REMOTE_HTTP_DISABLED');
});

test('cross-origin and unsupported-content requests are rejected before authentication reads', async () => {
  const env = context('/api/nodes/import', {}).ctx.env;
  for (const [headers, status] of [
    [{ 'Content-Type': 'application/json', Origin: 'https://attacker.example.invalid' }, 403],
    [{ 'Content-Type': 'text/plain' }, 415],
  ] as const) {
    const response = await preauthorizeApplicationRequest(new Request('https://panel.example.invalid/api/nodes/import', {
      method: 'POST', headers, body: '{}',
    }), env);
    assert.equal(response?.status, status);
  }
});

test('ordinary users cannot access administrative mutations and source observability', async () => {
  const sessionSecret = 'synthetic-test-session-secret-only';
  const payload = Buffer.from(JSON.stringify({ id: 'reader', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const signature = createHmac('sha256', sessionSecret).update(payload).digest('hex');
  const env = { SESSION_SECRET: sessionSecret, DB: { prepare: () => ({ bind: () => ({
    first: async () => ({ id: 'reader', username: 'reader', role: 'user', session_version: 'v1' }),
  }) }) } } as unknown as Env;
  for (const [method, path] of [['POST', '/api/nodes/import'], ['POST', '/api/restore'], ['GET', '/api/subs/status'], ['GET', '/api/health/trends']]) {
    const response = await preauthorizeApplicationRequest(new Request('https://panel.example.invalid' + path, {
      method, headers: { 'Content-Type': 'application/json', Cookie: `__Host-subhub_panel=${payload}.${signature}` },
      ...(method === 'POST' ? { body: '{}' } : {}),
    }), env);
    assert.equal(response?.status, 403);
  }
});

test('oversized and structurally invalid JSON is rejected at the input boundary', async () => {
  const oversized = await prepareApplicationRequestBody(new Request('https://panel.example.invalid/api/nodes/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': String(8 * 1024 * 1024 + 1) }, body: '{}',
  }));
  assert.equal(oversized?.status, 413);
  for (const body of ['[]', 'null', '{"value":']) {
    const response = await prepareApplicationRequestBody(new Request('https://panel.example.invalid/api/nodes/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    }));
    assert.equal(response?.status, 400);
  }
});

test('unexpected error logs and responses omit exception secrets', async () => {
  const entries: unknown[][] = [];
  const original = console.error;
  console.error = (...values: unknown[]) => { entries.push(values); };
  try {
    const response = errorResponse(new Error('token=synthetic-secret password=synthetic-password'));
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /synthetic|token=|password=/);
    assert.deepEqual(entries, [['application_request_failed']]);
  } finally { console.error = original; }
});

test('backup download verifies stored data and returns redacted failures for tampering', async () => {
  const body = JSON.stringify({ nodes: [], settings: { clash_api_secret: 'synthetic-backup-secret' } });
  const digest = await sha256(body);
  for (const integrity of ['sha256', 'legacy-size', 'corrupt', 'missing']) {
    const fixture = context('/api/backups/download?name=subhub-auto-test.json', {});
    fixture.ctx.env.DB = { prepare: () => ({
      bind() { return this; },
      first: async () => integrity === 'missing' ? null : {
        size: textEncoder.encode(body).byteLength, sha256: integrity === 'legacy-size' ? null : digest,
      },
      all: async () => ({ results: [{ part: 0, body: integrity === 'corrupt' ? body.replace('secret', 'SECRET') : body, sha256: null }] }),
    }) } as unknown as Env['DB'];
    if (integrity === 'corrupt') {
      const response = await apiRoutes['GET /api/backups/download'](fixture.ctx).catch(errorResponse);
      assert.equal(response.status, 400);
      assert.doesNotMatch(await response.text(), /synthetic|clash_api|SECRET|secret/);
    } else {
      const response = await apiRoutes['GET /api/backups/download'](fixture.ctx);
      assert.equal(response.status, integrity === 'missing' ? 404 : 200);
      if (integrity !== 'missing') {
        assert.equal(response.headers.get('X-Backup-Integrity'), integrity);
        assert.equal(await response.text(), body);
      }
    }
  }
});

test('direct read selectors reject duplicate parameters before accessing stored data', async () => {
  const cases = [
    ['GET /api/nodes/full', '/api/nodes/full?id=first&id=second'],
    ['GET /api/nodes/link', '/api/nodes/link?id=first&id=second'],
    ['GET /api/preview', '/api/preview?target=clash&target=base64'],
    ['GET /api/export/links', '/api/export/links?format=links&format=base64'],
    ['GET /api/backups/download', '/api/backups/download?name=subhub-first.json&name=subhub-second.json'],
  ] as const;
  for (const [route, path] of cases) {
    const fixture = context(path, {});
    await assert.rejects(apiRoutes[route](fixture.ctx), PublicError);
  }
});
