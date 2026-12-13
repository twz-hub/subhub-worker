import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types.ts';
import { FINGERPRINT_VERSION } from '../src/parser.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');
const secret = 'synthetic-health-trend-session-secret';

function fixture(role: 'admin' | 'user') {
  let healthReads = 0;
  const statements: string[] = [];
  const env = { SESSION_SECRET: secret, DB: { prepare(sql: string) {
    statements.push(sql);
    const statement = { bind(...values: unknown[]) { return statement; },
      async first() {
        if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'account', username: 'account', role, session_version: 'v1' };
        if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
        if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
        throw new Error('Unexpected query');
      },
      async all() {
        assert.match(sql, /^SELECT id,CASE WHEN length\(history\)/);
        healthReads++;
        return { results: [{ id: 'node-a', history: JSON.stringify([{ t: new Date(Date.now() - 1000).toISOString(), ok: 1, ms: 10 }]),
          history_oversized: 0, detail: { password: 'PRIVATE_PASSWORD' }, server: 'PRIVATE_HOST', name: 'PRIVATE_NAME' }] };
      } };
    return statement;
  } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'account', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('hex');
  const cookie = `__Host-subhub_panel=${payload}.${signature}`;
  return { env, cookie, reads: () => healthReads, statements };
}

test('health trends application route rejects anonymous and ordinary users before health reads', async () => {
  for (const authorized of [false, true]) {
    const view = fixture('user');
    const response = await applicationFetch(new Request('https://panel.example.invalid/api/health/trends', {
      headers: authorized ? { Cookie: view.cookie } : {},
    }), view.env);
    assert.equal(response.status, authorized ? 403 : 401);
    assert.equal(view.reads(), 0);
    assert.doesNotMatch(await response.text(), /PRIVATE/);
  }
});

test('administrator health trends route returns only the bounded public contract without writes', async () => {
  const view = fixture('admin');
  const response = await applicationFetch(new Request('https://panel.example.invalid/api/health/trends?ids=node-a', {
    headers: { Cookie: view.cookie },
  }), view.env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control') || '', /no-store/);
  const body = await response.text();
  assert.doesNotMatch(body, /PRIVATE|password|server|name|detail/);
  const report = JSON.parse(body);
  assert.equal(report.ok, true);
  assert.equal(report.nodes[0].id, 'node-a');
  assert.equal(report.nodes[0].score, null);
  assert.equal(report.nodes[0].coverage.state, 'insufficient');
  assert.equal(view.reads(), 1);
  assert.ok(view.statements.every(sql => sql.startsWith('SELECT ')));
});
