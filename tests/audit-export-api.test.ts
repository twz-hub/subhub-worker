import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import { appendAuditLog, type AdminAuditEvent } from '../src/audit-log';
import type { Env } from '../src/types';
import { auditExport } from '../src/audit-export';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

const secret = 'synthetic-audit-export-secret-at-least-32-characters';
function fixture(role: 'admin' | 'user') {
  let log = appendAuditLog(null, { action: 'POST /api/retention', status: 200 }, Date.now() - 1000);
  const events: AdminAuditEvent[] = [];
  const db = { prepare(sql: string) {
    const statement = { bind(..._values: unknown[]) { return statement; }, async first() {
      if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'account', username: 'private', role, session_version: 'v1' };
      if (sql === 'SELECT value FROM settings WHERE key=?') return { value: '2' };
      if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
      throw new Error('UNEXPECTED_D1');
    }, async all() { throw new Error('UNEXPECTED_D1'); } }; return statement;
  } };
  const env = { SESSION_SECRET: secret, DB: db, CLOUD: {
    adminAuditLog: () => ({ scope: 'retained_admin_operations', entries: log.entries }),
    exportAdminAudit: (url: URL) => {
      return auditExport(log, url);
    },
    recordAdminAudit: (event: AdminAuditEvent) => { events.push(event); log = appendAuditLog(log, event); },
  } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'account', version: 'v1', exp: Date.now() + 60000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const request = (path: string, auth = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    method: 'GET', headers: auth ? { Cookie: cookie } : {},
  }), env);
  return { request, env, events, log };
}

test('audit export requires admin, is bounded and returns download headers without D1 writes', async () => {
  const admin = fixture('admin');
  const response = await admin.request('/api/audit/export?format=ndjson');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type') || '', /^application\/x-ndjson/);
  assert.match(response.headers.get('Content-Disposition') || '', /subhub-audit\.ndjson/);
  const body = await response.text();
  assert.match(body, /retained_admin_operations/);
  assert.doesNotMatch(body, /private|password|cookie|PRIVATE/);
  assert.deepEqual(admin.events, [{ action: 'GET /api/audit/export', status: 200 }]);
  assert.equal((await fixture('user').request('/api/audit/export')).status, 403);
  assert.equal((await admin.request('/api/audit/export', false)).status, 401);
});

test('audit export rejects unknown and duplicate filters with fixed errors', async () => {
  const admin = fixture('admin');
  for (const query of ['format=xml', 'format=json&format=ndjson', 'since=bad', 'secret=token', 'scope=token', 'scope=full&scope=entries']) {
    const response = await admin.request('/api/audit/export?' + query);
    assert.equal(response.status, 400);
    assert.equal(response.headers.has('X-Subhub-Audit-SHA256'), false);
    assert.doesNotMatch(await response.text(), /csv|bad|token/);
  }
});

test('audit download integrity headers match the actual projected attachment bytes', async () => {
  for (const format of ['json', 'ndjson', 'csv']) {
    for (const scope of ['full', 'summary', 'entries']) {
      const admin = fixture('admin');
      const response = await admin.request(`/api/audit/export?format=${format}&scope=${scope}`);
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get('X-Subhub-Audit-SHA256'), createHash('sha256').update(bytes).digest('hex'));
      assert.equal(response.headers.get('X-Subhub-Audit-Bytes'), String(bytes.length));
      if (format === 'csv') {
        assert.match(response.headers.get('Content-Type') || '', /^text\/csv/);
        assert.match(response.headers.get('Content-Disposition') || '', /subhub-audit\.csv/);
        const text = bytes.toString('utf8');
        assert.ok(text.startsWith('\uFEFF"record_type"'));
        assert.ok(text.includes('"metadata"'));
        assert.equal((text.match(/"entry"/g) || []).length, scope === 'summary' ? 0 : 1);
      } else {
        const [metadata, ...rows] = bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
        assert.equal(metadata.count, 1);
        assert.equal('summary' in metadata, scope !== 'entries');
        assert.equal(format === 'json' ? 'entries' in metadata : rows.length === 1, scope !== 'summary');
      }
      assert.deepEqual(admin.events, [{ action: 'GET /api/audit/export', status: 200 }]);
    }
  }
});
