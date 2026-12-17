import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types';
import { auditExport } from '../src/audit-export';
import { auditExportTemplateExecutionUrl, diffAuditExportTemplateRevisions, planAuditExportTemplateRollback, readAuditExportTemplates, resolveAuditExportTemplate,
  updateAuditExportTemplates } from '../src/audit-export-templates';
import { appendAuditLog, type AdminAuditEvent } from '../src/audit-log';
import { FINGERPRINT_VERSION } from '../src/parser';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

const secret = 'synthetic-audit-export-templates-secret-at-least-32-characters';
const now = Date.now() - 60_000;
function fixture(role: 'admin' | 'user') {
  let state: unknown;
  let log = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, now - 1000);
  const events: AdminAuditEvent[] = [];
  const env = { SESSION_SECRET: secret, CLOUD: {
    auditExportTemplates: async () => readAuditExportTemplates(state, now),
    auditExportTemplateDiff: async (id: string, fromRevision: number, toRevision: number) =>
      diffAuditExportTemplateRevisions(state, id, fromRevision, toRevision, now),
    auditExportTemplateRollback: async (request: unknown) => {
      const plan = await planAuditExportTemplateRollback(state, request, now);
      if (plan.state) state = structuredClone(plan.state);
      return plan.result;
    },
    updateAuditExportTemplates: async (command: unknown) => {
      const change = updateAuditExportTemplates(state, command, now);
      if (change) state = structuredClone(change.state);
      return change;
    },
    executeAuditExportTemplate: async (url: URL, role: 'admin' | 'user' = 'admin') => {
      const templateId = url.searchParams.get('id') || '';
      const revisionText = url.searchParams.get('revision');
      const templateRevision = revisionText === null ? resolveAuditExportTemplate(state, templateId, now)?.revision ?? 0 : Number(revisionText);
      return { ...auditExport(log, auditExportTemplateExecutionUrl(url, state, now, role), now), templateId, templateRevision };
    },
    recordAdminAudit: (event: AdminAuditEvent) => { events.push(event); log = appendAuditLog(log, event, now); },
  }, DB: { prepare(sql: string) {
    const statement = { bind(..._values: unknown[]) { return statement; }, async first() {
      if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'private-id', username: 'private-user', role, session_version: 'v1' };
      if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
      if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
      throw new Error('UNEXPECTED_D1');
    } }; return statement;
  } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'private-id', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const request = (path: string, data: unknown, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://panel.invalid', ...(authenticated ? { Cookie: cookie } : {}) },
    body: JSON.stringify(data),
  }), env);
  const read = (path: string, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    headers: authenticated ? { Cookie: cookie } : {},
  }), env);
  return { env, events, request, read, seed: (value: unknown) => { state = structuredClone(value); } };
}

test('export templates are admin-only and downloaded with immutable settings and integrity headers', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  assert.equal((await admin.read('/api/audit/export-templates', false)).status, 401);
  assert.equal((await user.read('/api/audit/export-templates')).status, 403);
  assert.equal((await user.request('/api/audit/export-templates', {})).status, 403);

  const created = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'failed-imports', name: 'Failed imports', output: { format: 'json', scope: 'statistics', groupBy: ['action'],
      includeOutcomeRates: true }, filters: { action: 'POST /api/nodes/import', outcome: 'rejected', lookbackDays: 3 } });
  assert.equal(created.status, 200, await created.clone().text());
  const state = (await created.json() as any).state;
  user.seed(state);
  assert.equal(state.revision, 1);
  assert.equal((await user.read('/api/audit/export-templates/execute?id=failed-imports')).status, 403);

  const download = await admin.read('/api/audit/export-templates/execute?id=failed-imports&statusClass=4xx');
  assert.equal(download.status, 200);
  assert.match(download.headers.get('Content-Disposition') || '', /subhub-audit-failed-imports\.json/);
  assert.equal(download.headers.get('X-Subhub-Audit-Bytes'), String(Buffer.byteLength(await download.clone().text())));
  assert.match(download.headers.get('X-Subhub-Audit-SHA256') || '', /^[a-f0-9]{64}$/);
  assert.equal(download.headers.get('X-Subhub-Audit-Template-Id'), 'failed-imports');
  assert.equal(download.headers.get('X-Subhub-Audit-Template-Revision'), '1');
  const report = await download.json() as any;
  assert.equal(report.scope, 'retained_admin_operations');
  assert.deepEqual(report.filters, { action: 'POST /api/nodes/import', outcome: 'rejected', since: new Date(now - 3 * 86_400_000).toISOString(),
    statusClass: '4xx' });
  assert.ok(admin.events.some(event => event.action === 'POST /api/audit/export-templates' && event.status === 200));
  assert.ok(admin.events.some(event => event.action === 'GET /api/audit/export-templates/execute' && event.status === 200));
});

test('execution rejects attempts to override a template or broaden its filters', async () => {
  const admin = fixture('admin');
  const created = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'failed-imports', name: 'Failed imports', output: { format: 'csv', scope: 'summary', groupBy: null,
      includeOutcomeRates: false }, filters: { status: 422 } });
  assert.equal(created.status, 200, await created.clone().text());
  assert.equal((await admin.read('/api/audit/export-templates/execute?id=failed-imports&format=json')).status, 400);
  assert.equal((await admin.read('/api/audit/export-templates/execute?id=failed-imports&status=500')).status, 400);
  assert.equal((await admin.read('/api/audit/export-templates/execute?id=failed-imports&groupBy=action')).status, 400);
  assert.equal((await admin.read('/api/audit/export-templates/execute?id=missing')).status, 404);
  assert.equal((await admin.read('/api/audit/export-templates/execute?id=failed-imports&id=failed-imports')).status, 400);
});

test('template CRUD returns stale revisions as conflicts', async () => {
  const admin = fixture('admin');
  const body = { action: 'create', expectedStateRevision: 0, id: 'report', name: 'Report',
    output: { format: 'csv', scope: 'summary', groupBy: null, includeOutcomeRates: false } };
  const created = await admin.request('/api/audit/export-templates', body);
  assert.equal(created.status, 200, await created.clone().text());
  assert.equal((await admin.request('/api/audit/export-templates', { ...body, id: 'stale' })).status, 409);
  assert.equal((await admin.request('/api/audit/export-templates', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 2, id: 'report', name: 'Stale report' })).status, 409);
});

test('template revision diff API is admin-only and reports immutable field-level changes', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const first = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'diffable', name: 'First', output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false },
    filters: { statusClass: '5xx' } });
  assert.equal(first.status, 200);
  const second = await admin.request('/api/audit/export-templates', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'diffable', name: 'Second', access: 'authenticated-summary',
    filters: { statusClass: '4xx' } });
  assert.equal(second.status, 200);
  const path = '/api/audit/export-templates/diff?id=diffable&fromRevision=1&toRevision=2';
  assert.equal((await admin.read(path, false)).status, 401);
  assert.equal((await user.read(path)).status, 403);
  const response = await admin.read(path);
  assert.equal(response.status, 200, await response.clone().text());
  const diff = await response.json() as any;
  assert.equal(diff.scope, 'audit_export_template_revision_diff');
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.changes.map((change: any) => change.field), ['name', 'filters', 'access']);
  assert.equal(diff.changes[1].before.statusClass, '5xx');
  assert.equal(diff.changes[1].after.statusClass, '4xx');
  assert.equal((await admin.read('/api/audit/export-templates/diff?id=diffable&fromRevision=1&toRevision=9')).status, 404);
  assert.equal((await admin.read('/api/audit/export-templates/diff?id=diffable&fromRevision=1')).status, 400);
});

test('template rollback previews selected fields, requires current fingerprint and audits application', async () => {
  const admin = fixture('admin');
  const created = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'daily', name: 'Daily', output: { format: 'json', scope: 'summary', groupBy: null,
      includeOutcomeRates: false }, filters: { statusClass: '5xx' } });
  assert.equal(created.status, 200, await created.clone().text());
  const updated = await admin.request('/api/audit/export-templates', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'daily', name: 'Weekly', filters: { statusClass: '4xx' } });
  assert.equal(updated.status, 200, await updated.clone().text());
  const path = '/api/audit/export-templates/rollback-preview?id=daily&targetRevision=1&fields=name,filters';
  assert.equal((await admin.read(path, false)).status, 401);
  assert.equal((await fixture('user').read(path)).status, 403);
  const previewResponse = await admin.read(path);
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.fields, ['name', 'filters']);
  assert.equal(preview.expectedRevision, 2);
  assert.deepEqual(preview.changes.map((change: any) => change.field), ['name', 'filters']);
  const restored = await admin.request('/api/audit/export-templates/rollback', { action: 'apply', id: 'daily', targetRevision: 1,
    fields: ['name', 'filters'], fingerprint: preview.fingerprint, confirmed: true });
  assert.equal(restored.status, 200, await restored.clone().text());
  const result = await restored.json() as any;
  assert.equal(result.template.revision, 3);
  assert.equal(result.template.filters.statusClass, '5xx');
  const stale = await admin.request('/api/audit/export-templates/rollback', { action: 'apply', id: 'daily', targetRevision: 1,
    fields: ['name', 'filters'], fingerprint: preview.fingerprint, confirmed: true });
  assert.equal(stale.status, 409);
  assert.equal((await admin.request('/api/audit/export-templates', { action: 'restore', expectedStateRevision: 2,
    expectedRevision: 2, targetRevision: 1, id: 'daily' })).status, 400);
  assert.deepEqual(admin.events.filter(event => event.action === 'POST /api/audit/export-templates/rollback')
    .map(event => event.status), [200, 409]);
  for (const path of ['/api/audit/export-templates/rollback-preview?id=daily&targetRevision=1&fields=access',
    '/api/audit/export-templates/rollback-preview?id=daily&targetRevision=2']) {
    assert.ok([200, 400].includes((await admin.read(path)).status));
  }
});

test('historical template downloads pin output and expose the selected revision', async () => {
  const admin = fixture('admin');
  const created = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'versioned', name: 'Version one', output: { format: 'csv', scope: 'summary', groupBy: null,
      includeOutcomeRates: false }, filters: { statusClass: '5xx' } });
  assert.equal(created.status, 200, await created.clone().text());
  const updated = await admin.request('/api/audit/export-templates', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'versioned', name: 'Version two', output: { format: 'json', scope: 'summary', groupBy: null,
      includeOutcomeRates: false }, filters: { statusClass: '4xx' } });
  assert.equal(updated.status, 200, await updated.clone().text());
  const download = await admin.read('/api/audit/export-templates/execute?id=versioned&revision=1');
  assert.equal(download.status, 200, await download.clone().text());
  assert.equal(download.headers.get('X-Subhub-Audit-Template-Revision'), '1');
  assert.equal(download.headers.get('Content-Disposition')?.endsWith('.csv"'), true);
  assert.equal((await admin.read('/api/audit/export-templates/execute?id=versioned&revision=9')).status, 404);
});

test('authenticated users can execute only explicitly permissioned summary templates', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const created = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'shared-summary', name: 'Shared summary', access: 'authenticated-summary',
    output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false },
    filters: { action: 'POST /api/nodes/import' } });
  assert.equal(created.status, 200, await created.clone().text());
  const sharedState = (await created.json() as any).state;
  const adminOnly = await admin.request('/api/audit/export-templates', { action: 'create', expectedStateRevision: 1,
    id: 'admin-only', name: 'Admin only', output: { format: 'json', scope: 'summary', groupBy: null,
      includeOutcomeRates: false }, filters: null });
  assert.equal(adminOnly.status, 200, await adminOnly.clone().text());
  user.seed((await adminOnly.json() as any).state);
  const download = await user.read('/api/audit/export-templates/execute?id=shared-summary');
  assert.equal(download.status, 200, await download.clone().text());
  assert.equal((await download.json() as any).scope, 'retained_admin_operations');
  assert.equal((await user.read('/api/audit/export-templates/execute?id=admin-only')).status, 403);
  assert.equal((await user.read('/api/audit/export-templates')).status, 403);
});
