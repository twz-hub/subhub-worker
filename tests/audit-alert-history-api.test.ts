import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types';
import { appendAuditAlertHistory, queryAuditAlertHistory } from '../src/audit-alert-history';
import { auditAlertHistoryDownload } from '../src/audit-alert-history-export';
import { FINGERPRINT_VERSION } from '../src/parser';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

const secret = 'synthetic-audit-alert-history-secret-at-least-32-characters';
const now = Date.now() - 60_000;
function fixture(role: 'admin' | 'user') {
  const alerts = [
    { code: 'REPEATED_ADMIN_FAILURES', severity: 'alert', count: 5, threshold: 5, windowMs: 3_600_000 },
    { code: 'ACTION_FAILURE_THRESHOLD', severity: 'notice', ruleId: 'restore-errors', action: 'POST /api/restore',
      outcome: 'failed', count: 3, threshold: 2, windowMs: 120_000 },
  ];
  const history = appendAuditAlertHistory(null, alerts, now).state;
  const env = { SESSION_SECRET: secret, CLOUD: {
    auditAlertHistory: (query: Parameters<typeof queryAuditAlertHistory>[1]) => queryAuditAlertHistory(history, query, now),
    exportAuditAlertHistory: (filters: Parameters<typeof auditAlertHistoryDownload>[1], format: Parameters<typeof auditAlertHistoryDownload>[2]) =>
      auditAlertHistoryDownload(history, filters, format, now),
  }, DB: { prepare(sql: string) {
    const statement = { bind(..._values: unknown[]) { return statement; }, async first() {
      if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'private-id', username: 'private-user', role, session_version: 'v1' };
      if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
      if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
      throw new Error('UNEXPECTED_D1');
    } };
    return statement;
  } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'private-id', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const read = (path: string, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    headers: authenticated ? { Cookie: cookie } : {},
  }), env);
  return { read };
}

test('alert history is admin-only and pages fixed retained event projections', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  assert.equal((await admin.read('/api/audit/alerts/history', false)).status, 401);
  assert.equal((await user.read('/api/audit/alerts/history')).status, 403);
  const response = await admin.read('/api/audit/alerts/history?code=ACTION_FAILURE_THRESHOLD&limit=1');
  assert.equal(response.status, 200, await response.clone().text());
  const page = await response.json() as any;
  assert.equal(page.total, 1);
  assert.deepEqual(page.entries.map((entry: { id: number }) => entry.id), [2]);
  assert.equal(page.entries[0].alert.ruleId, 'restore-errors');
  assert.equal(page.nextBefore, null);
});

test('alert history rejects duplicate, unknown, malformed and reversed selectors', async () => {
  const admin = fixture('admin');
  for (const query of [
    'unknown=1', 'limit=1&limit=2', 'beforeId=0', 'code=unknown', 'from=tomorrow',
    'from=2026-12-17T12%3A00%3A00.000Z&through=2026-12-17T11%3A00%3A00.000Z', 'limit=101',
  ]) {
    const response = await admin.read('/api/audit/alerts/history?' + query);
    assert.equal(response.status, 400, query);
  }
});

test('alert history export is admin-only, complete and integrity-stamped', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  assert.equal((await admin.read('/api/audit/alerts/history/export', false)).status, 401);
  assert.equal((await user.read('/api/audit/alerts/history/export')).status, 403);
  const response = await admin.read('/api/audit/alerts/history/export?format=json&code=ACTION_FAILURE_THRESHOLD');
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get('Content-Disposition') || '', /subhub-audit-alert-history\.json/);
  assert.equal(response.headers.get('X-Subhub-Audit-Bytes'), String(Buffer.byteLength(await response.clone().text())));
  assert.match(response.headers.get('X-Subhub-Audit-SHA256') || '', /^[a-f0-9]{64}$/);
  const body = await response.json() as any;
  assert.equal(body.total, 1);
  assert.deepEqual(body.entries.map((entry: { id: number }) => entry.id), [2]);
  for (const query of ['format=xml', 'format=json&format=csv', 'beforeId=2', 'fromAt=tomorrow']) {
    assert.equal((await admin.read('/api/audit/alerts/history/export?' + query)).status, 400, query);
  }
});
