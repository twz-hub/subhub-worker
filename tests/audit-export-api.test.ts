import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import { appendAuditLog, type AdminAuditEvent } from '../src/audit-log';
import { appendChainedAuditEntry, type ChainedAuditEntry } from '../src/audit-chain';
import type { Env } from '../src/types';
import { auditExport } from '../src/audit-export';
import { auditTrendDownload, auditTrendReport } from '../src/audit-trends';
import { signAuditExportAttachment } from '../src/audit-export-signature';
import { appendSigningRotationAudit, signingRotationReport } from '../src/audit-signing-rotation';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

const secret = 'synthetic-audit-export-secret-at-least-32-characters';
function fixture(role: 'admin' | 'user', rateLimitedAction?: string) {
  let log = appendAuditLog(null, { action: 'POST /api/retention', status: 200 }, Date.now() - 1000);
  let signingRotation: unknown = null;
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
    admitApiRequest: (method: string, path: string) => method + ' ' + path === rateLimitedAction ? 17 : 0,
    adminAuditLog: () => ({ scope: 'retained_admin_operations', entries: log.entries }),
    auditTrends: (query: any) => auditTrendReport({ version: 1, sequence: log.sequence, entries: log.entries }, query),
    downloadAuditTrends: (query: any, format: 'json' | 'ndjson' | 'csv') =>
      auditTrendDownload({ version: 1, sequence: log.sequence, entries: log.entries }, query, format),
    exportAdminAudit: async (url: URL) => {
      if (url.searchParams.get('scope') !== 'proof') return auditExport(log, url);
      const chain: ChainedAuditEntry[] = [];
      for (const entry of log.entries) chain.push(await appendChainedAuditEntry(chain, entry));
      return auditExport(log, url, Date.now(), { integrity: 'verified', globalHead: chain.at(-1)?.hash ?? '0'.repeat(64),
        chainEntries: chain.length, expectedRetainedEntries: log.entries.length, entries: chain });
    },
    recordAdminAudit: (event: AdminAuditEvent) => { events.push(event); log = appendAuditLog(log, event); },
    recordAuditSigningRotationEvent: (event: any) => { signingRotation = appendSigningRotationAudit(signingRotation, event); },
    auditSigningRotationReport: (query: any) => signingRotationReport(signingRotation, query),
  } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'account', version: 'v1', exp: Date.now() + 60000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const request = (path: string, auth = true, method = 'GET', body?: unknown) => applicationFetch(new Request('https://panel.invalid' + path, {
    method, headers: { ...(auth ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
  const signature = { version: Number(response.headers.get('X-Subhub-Audit-Signature-Version')),
    algorithm: response.headers.get('X-Subhub-Audit-Signature-Algorithm'), keyId: response.headers.get('X-Subhub-Audit-Key-Id'),
    sha256: response.headers.get('X-Subhub-Audit-SHA256'), bytes: Number(response.headers.get('X-Subhub-Audit-Bytes')),
    filename: response.headers.get('X-Subhub-Audit-Filename'), signature: response.headers.get('X-Subhub-Audit-Signature') };
  assert.equal(signature.filename, 'subhub-audit.ndjson');
  assert.match(signature.signature || '', /^[A-Za-z0-9_-]{43}$/);
  const verified = await admin.request('/api/audit/export/signature/verify', true, 'POST', signature);
  assert.equal(verified.status, 200, await verified.clone().text());
  assert.deepEqual((await verified.json() as any).contentIntegrity, 'not_provided');
  const contentVerified = await admin.request('/api/audit/export/signature/verify', true, 'POST', { signature, content: body });
  const contentResult = await contentVerified.json() as any;
  assert.equal(contentResult.valid, true);
  assert.equal(contentResult.contentIntegrity, 'verified');
  const contentTampered = await admin.request('/api/audit/export/signature/verify', true, 'POST', { signature, content: body + 'x' });
  const tamperedContentResult = await contentTampered.json() as any;
  assert.equal(tamperedContentResult.valid, true);
  assert.equal(tamperedContentResult.contentIntegrity, 'mismatch');
  const tampered = await admin.request('/api/audit/export/signature/verify', true, 'POST', { ...signature, bytes: signature.bytes + 1 });
  assert.equal((await tampered.json() as any).valid, false);
  const rotationReport = await admin.request('/api/audit/export/signature/rotation-report?granularity=day');
  const rotation = await rotationReport.json() as any;
  assert.equal(rotation.totals.signed, 1);
  assert.equal(rotation.totals.verified, 4);
  assert.equal(rotation.totals.contentMismatch, 1);
  assert.equal((await fixture('user').request('/api/audit/export/signature/rotation-report')).status, 403);
  assert.deepEqual(admin.events, [{ action: 'GET /api/audit/export', status: 200 }]);
  assert.equal((await fixture('user').request('/api/audit/export')).status, 403);
  assert.equal((await fixture('user').request('/api/audit/export/signature/verify', true, 'POST', signature)).status, 403);
  assert.equal((await admin.request('/api/audit/export', false)).status, 401);
});

test('rate-limited signed-link revocation records a fixed administrator audit event', async () => {
  const admin = fixture('admin', 'POST /api/subscriptions/signed-link/revoke-token');
  const response = await admin.request('/api/subscriptions/signed-link/revoke-token', true, 'POST', {
    action: 'preview', token: 'sk-' + 'a'.repeat(32),
  });
  assert.equal(response.status, 429);
  assert.deepEqual(admin.events, [{ action: 'POST /api/subscriptions/signed-link/revoke-token', status: 429 }]);
});

test('hourly grouped audit export is available through the authenticated download route', async () => {
  const admin = fixture('admin');
  const response = await admin.request('/api/audit/export?scope=statistics&groupBy=hour&format=json');
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get('X-Subhub-Audit-SHA256'), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(response.headers.get('X-Subhub-Audit-Bytes'), String(bytes.length));
  assert.equal(response.headers.get('X-Subhub-Audit-Signature-Algorithm'), 'HMAC-SHA-256');
  const report = JSON.parse(bytes.toString('utf8'));
  const expectedHour = `${admin.log.entries[0].at.slice(0, 13)}:00:00.000Z`;
  assert.deepEqual(report.statistics, [{ dimension: 'hour', hour: expectedHour, count: 1 }]);
  assert.deepEqual(admin.events, [{ action: 'GET /api/audit/export', status: 200 }]);
});

test('grouped audit downloads expose explicitly requested outcome rates and reject invalid projections', async () => {
  const admin = fixture('admin');
  const response = await admin.request('/api/audit/export?scope=statistics&groupBy=action&includeOutcomeRates=true');
  assert.equal(response.status, 200);
  const report = JSON.parse(await response.text());
  assert.equal(report.includeOutcomeRates, true);
  assert.deepEqual(report.statistics, [{ dimension: 'action', action: 'POST /api/retention', count: 1,
    success: 1, rejected: 0, failed: 0, total: 1, successRatePercentage: 100,
    rejectedRatePercentage: 0, failedRatePercentage: 0 }]);
  assert.equal((await admin.request('/api/audit/export?scope=statistics&groupBy=outcome&includeOutcomeRates=true')).status, 400);
});

test('audit trend endpoint is admin-only, validates filters and exports integrity-checked reports', async () => {
  const admin = fixture('admin');
  const reportResponse = await admin.request('/api/audit/trends?bucket=day&periods=1&compare=previous');
  assert.equal(reportResponse.status, 200);
  const report = await reportResponse.json() as any;
  assert.equal(report.scope, 'retained_admin_audit_trend');
  assert.equal(report.series.length, 1);
  assert.equal(report.comparison.partial.either, false);
  assert.equal(report.comparison.delta.total, 1);
  const hourly = await admin.request('/api/audit/trends?bucket=hour&periods=2');
  assert.equal(hourly.status, 200);
  const hourlyReport = await hourly.json() as any;
  assert.equal(hourlyReport.window.bucket, 'hour');
  assert.equal(hourlyReport.series.length, 2);
  const download = await admin.request('/api/audit/trends?bucket=day&periods=1&format=csv');
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.match(download.headers.get('Content-Disposition') || '', /subhub-audit-trends\.csv/);
  assert.equal(download.headers.get('X-Subhub-Audit-Trend-SHA256'), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(download.headers.get('X-Subhub-Audit-Trend-Bytes'), String(bytes.length));
  assert.equal((await fixture('user').request('/api/audit/trends')).status, 403);
  assert.equal((await admin.request('/api/audit/trends?periods=91')).status, 400);
  assert.equal((await admin.request('/api/audit/trends?format=xml')).status, 400);
  assert.equal((await admin.request('/api/audit/trends?format=json&format=csv')).status, 400);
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

test('audit proof download exposes chain metadata and rejects ordinary filters', async () => {
  const admin = fixture('admin');
  const response = await admin.request('/api/v1/audit/export?scope=proof&format=ndjson');
  assert.equal(response.status, 200);
  const lines = (await response.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].scope, 'retained_admin_audit_chain_proof');
  assert.equal(lines[0].integrity, 'verified');
  assert.equal(lines[0].completeRetainedSet, true);
  assert.equal(lines[1].type, 'entry');
  assert.match(lines[1].hash, /^[a-f0-9]{64}$/);
  const invalid = await admin.request('/api/audit/export?scope=proof&outcome=success');
  assert.equal(invalid.status, 400);
});

test('audit attachment keyring rotates current keys while grace verification remains explicit', async () => {
  const admin = fixture('admin');
  const oldSecret = 'old-random-audit-export-key-material-long-enough';
  const currentSecret = 'current-random-audit-export-key-material-long-enough';
  const old = await signAuditExportAttachment('retained evidence', 'legacy.csv', oldSecret);
  const current = await signAuditExportAttachment('new evidence', 'current.csv', currentSecret);
  const keyring = { current: { id: current.keyId, secret: currentSecret },
    grace: [{ id: old.keyId, secret: oldSecret }] };
  admin.env.AUDIT_EXPORT_SIGNING_KEYS = JSON.stringify(keyring);

  const download = await admin.request('/api/audit/export?format=ndjson');
  assert.equal(download.status, 200, await download.clone().text());
  assert.equal(download.headers.get('X-Subhub-Audit-Key-Id'), current.keyId);
  const oldCheck = await admin.request('/api/audit/export/signature/verify', true, 'POST', old);
  assert.equal(oldCheck.status, 200, await oldCheck.clone().text());
  const oldCheckBody = await oldCheck.json() as any;
  assert.equal(oldCheckBody.valid, true);
  assert.equal(oldCheckBody.keyDisposition, 'grace');
  assert.equal(oldCheckBody.contentIntegrity, 'not_provided');
  admin.env.AUDIT_EXPORT_SIGNING_KEYS = JSON.stringify({ current: keyring.current, grace: [] });
  const retiredCheck = await admin.request('/api/audit/export/signature/verify', true, 'POST', old);
  const retired = await retiredCheck.json() as any;
  assert.equal(retired.valid, false);
  assert.equal(retired.keyDisposition, 'unknown');
});
