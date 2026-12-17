import assert from 'node:assert/strict';
import test from 'node:test';
import { auditExportTemplateExecutionUrl, AUDIT_EXPORT_TEMPLATE_LIMITS, diffAuditExportTemplateRevisions,
  planAuditExportTemplateRollback, readAuditExportTemplates, resolveAuditExportTemplate,
  updateAuditExportTemplates } from '../src/audit-export-templates';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const output = { format: 'json', scope: 'statistics', groupBy: ['action'], includeOutcomeRates: true };
const create = (overrides: Record<string, unknown> = {}) => ({ action: 'create', expectedStateRevision: 0,
  id: 'failed-imports', name: 'Failed imports', output, filters: { action: 'POST /api/nodes/import', outcome: 'rejected',
    lookbackDays: 3 }, ...overrides });

test('export templates use bounded optimistic state and item revisions', () => {
  assert.deepEqual(readAuditExportTemplates(null, now), {
    state: { version: 1, revision: 0, templates: [] }, degraded: false,
  });
  const created = updateAuditExportTemplates(null, create(), now)!;
  assert.equal(created.state.revision, 1);
  assert.equal(created.result.template.revision, 1);
  assert.equal(resolveAuditExportTemplate(created.state, 'failed-imports', now)?.name, 'Failed imports');
  assert.equal(readAuditExportTemplates(created.state, now).degraded, false);
  assert.throws(() => updateAuditExportTemplates(created.state, create({ id: 'stale' }), now), /状态版本冲突/);
  assert.throws(() => updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 2, id: 'failed-imports', name: 'Recent imports' }, now), /版本冲突/);
  const updated = updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent failed imports' }, now + 1)!;
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.result.template.revision, 2);
  const deleted = updateAuditExportTemplates(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'failed-imports' }, now + 2)!;
  assert.deepEqual(deleted.state.templates, []);
  assert.equal(deleted.state.revision, 3);
});

test('template revisions retain bounded immutable definitions and restore as a new revision', () => {
  const created = updateAuditExportTemplates(null, create({ output: { format: 'csv', scope: 'summary', groupBy: null,
    includeOutcomeRates: false }, filters: { statusClass: '5xx' } }), 1000)!;
  const updated = updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Weekly', filters: { statusClass: '4xx' } }, 2000)!;
  assert.equal(updated.result.template.history.length, 1);
  assert.equal(updated.result.template.history[0].revision, 1);
  assert.equal(updated.result.template.history[0].name, 'Failed imports');
  assert.equal(updated.result.template.history[0].filters?.statusClass, '5xx');
  const restored = updateAuditExportTemplates(updated.state, { action: 'restore', expectedStateRevision: 2,
    expectedRevision: 2, targetRevision: 1, id: 'failed-imports' }, 3000)!;
  assert.equal(restored.result.action, 'restored');
  assert.equal(restored.result.restoredFromRevision, 1);
  assert.equal(restored.result.template.revision, 3);
  assert.equal(restored.result.template.name, 'Failed imports');
  assert.equal(restored.result.template.filters?.statusClass, '5xx');
  assert.deepEqual(restored.result.template.history.map(item => item.revision), [1, 2]);
  assert.throws(() => updateAuditExportTemplates(restored.state, { action: 'restore', expectedStateRevision: 3,
    expectedRevision: 3, targetRevision: 9, id: 'failed-imports' }, 4000), /历史版本不存在/);
  assert.throws(() => updateAuditExportTemplates(restored.state, { action: 'restore', expectedStateRevision: 3,
    expectedRevision: 3, targetRevision: 1, id: 'failed-imports' }, 4000), /没有任何变更/);
  assert.throws(() => updateAuditExportTemplates(restored.state, { action: 'restore', expectedStateRevision: 2,
    expectedRevision: 2, targetRevision: 1, id: 'failed-imports' }, 4000), /状态版本冲突/);
});

test('template revision diff returns ordered field changes across retained and current definitions', () => {
  const created = updateAuditExportTemplates(null, create({ output: { format: 'json', scope: 'statistics', groupBy: ['action'],
    includeOutcomeRates: false }, filters: { statusClass: '5xx' } }), now)!;
  const updated = updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent failures',
    output: { format: 'csv', scope: 'statistics', groupBy: ['status'], includeOutcomeRates: false },
    filters: { statusClass: '4xx' }, access: 'authenticated-summary' }, now + 1)!;
  const before = structuredClone(updated.state);
  const diff = diffAuditExportTemplateRevisions(updated.state, 'failed-imports', 1, 2, now + 2);
  assert.deepEqual(diff, { version: 1, scope: 'audit_export_template_revision_diff', generatedAt: now + 2,
    id: 'failed-imports', fromRevision: 1, toRevision: 2, changed: true, changes: [
      { field: 'name', before: 'Failed imports', after: 'Recent failures' },
      { field: 'filters', before: { action: null, actionPrefix: null, outcome: null, status: null, statusClass: '5xx', lookbackDays: null },
        after: { action: null, actionPrefix: null, outcome: null, status: null, statusClass: '4xx', lookbackDays: null } },
      { field: 'output', before: { format: 'json', scope: 'statistics', groupBy: ['action'], includeOutcomeRates: false },
        after: { format: 'csv', scope: 'statistics', groupBy: ['status'], includeOutcomeRates: false } },
      { field: 'access', before: 'admin', after: 'authenticated-summary' },
    ] });
  const outputChange = diff.changes.find(change => change.field === 'output');
  if (outputChange?.field === 'output') outputChange.after.groupBy?.push('hour');
  assert.deepEqual(updated.state, before);
  assert.deepEqual(diffAuditExportTemplateRevisions(updated.state, 'failed-imports', 2, 2, now + 2).changes, []);
  assert.equal(diffAuditExportTemplateRevisions(updated.state, 'failed-imports', 2, 2, now + 2).changed, false);
});

test('template revision diff validates identifiers, time, retained revisions and degraded storage', () => {
  const created = updateAuditExportTemplates(null, create(), now)!;
  const updated = updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Changed' }, now + 1)!;
  assert.throws(() => diffAuditExportTemplateRevisions(updated.state, 'bad/id', 1, 2, now + 2), /参数无效/);
  assert.throws(() => diffAuditExportTemplateRevisions(updated.state, 'failed-imports', 0, 2, now + 2), /参数无效/);
  assert.throws(() => diffAuditExportTemplateRevisions(updated.state, 'failed-imports', 1, 2, -1), /参数无效/);
  assert.throws(() => diffAuditExportTemplateRevisions(updated.state, 'missing', 1, 2, now + 2), /模板不存在/);
  assert.throws(() => diffAuditExportTemplateRevisions(updated.state, 'failed-imports', 1, 99, now + 2), /历史版本不存在/);
  const corrupt = { ...updated.state, templates: [{ ...updated.state.templates[0], output: { ...output, extra: true } }] };
  assert.throws(() => diffAuditExportTemplateRevisions(corrupt, 'failed-imports', 1, 2, now + 2), /存储损坏/);
  const legacy = { version: 1, revision: 2, templates: [{ id: 'legacy', name: 'Legacy', filters: null,
    output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false }, revision: 2,
    createdAt: now, updatedAt: now + 1 }] };
  assert.equal(diffAuditExportTemplateRevisions(legacy, 'legacy', 2, 2, now + 2).changed, false);
  assert.throws(() => diffAuditExportTemplateRevisions(legacy, 'legacy', 1, 2, now + 2), /历史版本不存在/);
});

const rollback = { action: 'preview', id: 'failed-imports', targetRevision: 1 };

function rollbackState(scope = 'summary') {
  const created = updateAuditExportTemplates(null, create({ access: 'authenticated-summary', filters: null }), now)!;
  return updateAuditExportTemplates(created.state, { action: 'update', id: rollback.id, expectedStateRevision: 1,
    expectedRevision: 1, name: 'Weekly', filters: { statusClass: '4xx' }, access: 'admin',
    output: { format: 'csv', scope, groupBy: null, includeOutcomeRates: false } }, now + 1)!.state;
}

test('selective rollback canonicalizes fields, restores null filters and preserves a reversible revision', async () => {
  const state = { ...rollbackState(), revision: 7 };
  const before = structuredClone(state);
  const preview = await planAuditExportTemplateRollback(state, { ...rollback, fields: ['filters', 'name'] }, now + 2);
  assert.equal(preview.state, null);
  const { fingerprint } = preview.result;
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(preview.result, { dryRun: true, id: rollback.id, targetRevision: 1, fields: ['name', 'filters'],
    changes: [{ field: 'name', before: 'Weekly', after: 'Failed imports' },
      { field: 'filters', before: state.templates[0].filters, after: null }],
    expectedStateRevision: 7, expectedRevision: 2, expandsAccess: false, fingerprint });
  const apply = { ...rollback, action: 'apply', fields: ['name', 'filters'], confirmed: true, fingerprint };
  const applied = await planAuditExportTemplateRollback(state, apply, now + 3);
  assert.deepEqual(state, before);
  assert.ok(applied.state);
  const template = applied.state.templates[0];
  assert.deepEqual(applied.result, { ...preview.result, dryRun: false, newStateRevision: 8, newRevision: 3, template });
  assert.equal(applied.result.dryRun, false);
  applied.result.template.history[1].name = 'Detached';
  assert.equal(template.history[1].name, 'Weekly');
  assert.equal(template.name, 'Failed imports');
  assert.equal(template.filters, null);
  assert.equal(template.access, 'admin');
  assert.deepEqual(template.output, before.templates[0].output);
  assert.deepEqual(template.history.map(item => item.revision), [1, 2]);
  await assert.rejects(planAuditExportTemplateRollback(applied.state, apply, now + 4), /预览已变更/);
  const reversed = updateAuditExportTemplates(applied.state, { action: 'restore', id: rollback.id,
    targetRevision: 2, expectedStateRevision: 8, expectedRevision: 3 }, now + 4)!;
  assert.equal(diffAuditExportTemplateRevisions(reversed.state, rollback.id, 2, 4, now + 4).changed, false);
});

test('full rollback requires separate consent for expanding access and validates partial output changes', async () => {
  const state = rollbackState('entries');
  await assert.rejects(planAuditExportTemplateRollback(state, { ...rollback, fields: ['access'] }, now + 2), /汇总范围/);
  const preview = await planAuditExportTemplateRollback(state, rollback, now + 2);
  assert.equal(preview.result.expandsAccess, true);
  assert.deepEqual(preview.result.fields, ['name', 'filters', 'output', 'access']);
  assert.deepEqual(preview.result.changes, diffAuditExportTemplateRevisions(state, rollback.id, 2, 1, now + 2).changes);
  const apply = { ...rollback, action: 'apply', confirmed: true, fingerprint: preview.result.fingerprint };
  await assert.rejects(planAuditExportTemplateRollback(state, apply, now + 3), /扩大访问权限/);
  await assert.rejects(planAuditExportTemplateRollback(state, { ...apply, allowAccessExpansion: false }, now + 3), /扩大访问权限/);
  const applied = await planAuditExportTemplateRollback(state, { ...apply, allowAccessExpansion: true }, now + 3);
  assert.equal(applied.state?.templates[0].access, 'authenticated-summary');
  assert.equal(diffAuditExportTemplateRevisions(applied.state, rollback.id, 1, 3, now + 3).changed, false);
  await assert.rejects(planAuditExportTemplateRollback(applied.state, rollback, now + 4), /没有任何变更/);
  await assert.rejects(planAuditExportTemplateRollback(applied.state,
    { ...rollback, targetRevision: 2, fields: ['output'] }, now + 4), /汇总范围/);
});

test('rollback fingerprints bind the selection, state revision and both complete definitions', async () => {
  const state = rollbackState();
  const selector = { ...rollback, fields: ['name'] };
  const { result } = await planAuditExportTemplateRollback(state, selector, now + 2);
  const apply = { ...selector, action: 'apply', confirmed: true, fingerprint: result.fingerprint };
  const template = state.templates[0];
  const history = [{ ...template.history[0], access: 'admin' }];
  for (const changed of [{ ...state, revision: 3 }, { ...state, templates: [{ ...template, filters: null }] },
    { ...state, templates: [{ ...template, history }] }]) {
    await assert.rejects(planAuditExportTemplateRollback(changed, apply, now + 3), /预览已变更/);
  }
  await assert.rejects(planAuditExportTemplateRollback(state, { ...apply, fields: ['name', 'output'] }, now + 3), /预览已变更/);
  await assert.rejects(planAuditExportTemplateRollback(state, { ...apply, fingerprint: '0'.repeat(64) }, now + 3), /预览已变更/);
});

test('rollback rejects malformed commands, missing revisions and corrupt storage', async () => {
  const state = rollbackState();
  const apply = { ...rollback, action: 'apply', fingerprint: '0'.repeat(64), confirmed: true };
  for (const invalid of [null, { ...rollback, action: 'restore' }, { ...rollback, id: 'bad/id' },
    { ...rollback, targetRevision: 0 }, { ...rollback, fields: [] }, { ...rollback, fields: ['name', 'name'] },
    { ...rollback, fields: ['history'] }, { ...rollback, fields: 'name' }, { ...rollback, confirmed: true },
    { ...rollback, allowAccessExpansion: true }, { ...apply, fingerprint: 'bad' }, { ...apply, confirmed: false },
    { ...apply, allowAccessExpansion: 'true' }, { ...apply, expectedRevision: 2 }]) {
    await assert.rejects(planAuditExportTemplateRollback(state, invalid, now + 2), /无效|显式确认/);
  }
  await assert.rejects(planAuditExportTemplateRollback(state, rollback, -1), /参数无效/);
  await assert.rejects(planAuditExportTemplateRollback(null, rollback, now + 2), /模板不存在/);
  await assert.rejects(planAuditExportTemplateRollback(state, { ...rollback, targetRevision: 8 }, now + 2), /历史版本不存在/);
  await assert.rejects(planAuditExportTemplateRollback(state, { ...rollback, targetRevision: 2 }, now + 2), /没有任何变更/);
  await assert.rejects(planAuditExportTemplateRollback({ ...state, revision: 1 }, apply, now + 2), /存储损坏/);
});

test('legacy templates normalize without history and malformed revision snapshots degrade safely', () => {
  const legacyOutput = { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false };
  const legacy = { version: 1, revision: 2, templates: [{ id: 'legacy', name: 'Legacy', filters: null,
    output: legacyOutput, revision: 2, createdAt: 1000, updatedAt: 2000 }] };
  const migrated = readAuditExportTemplates(legacy, 3000);
  assert.equal(migrated.degraded, false);
  assert.deepEqual(migrated.state.templates[0].history, []);
  const corrupt = readAuditExportTemplates({ ...legacy, templates: [{ ...legacy.templates[0], history: [
    { revision: 2, name: 'same', filters: null, output: legacyOutput, updatedAt: 1500 },
  ] }] }, 3000);
  assert.equal(corrupt.degraded, true);
});

test('template revision history stays capped and returned definitions are detached copies', () => {
  let current = updateAuditExportTemplates(null, create(), now)!;
  for (let revision = 1; revision <= 20; revision++) {
    current = updateAuditExportTemplates(current.state, { action: 'update', expectedStateRevision: revision,
      expectedRevision: revision, id: 'failed-imports', name: `Revision ${revision}` }, now + revision)!;
  }
  assert.equal(current.result.template.history.length, 16);
  assert.deepEqual(current.result.template.history.map(item => item.revision), Array.from({ length: 16 }, (_, index) => index + 5));
  current.result.template.history[0].name = 'mutated response';
  current.result.template.output.groupBy?.push('hour');
  assert.equal(readAuditExportTemplates(current.state, now + 20).state.templates[0].history[0].name, 'Revision 4');
  assert.deepEqual(readAuditExportTemplates(current.state, now + 20).state.templates[0].output.groupBy, ['action']);
});

test('execution can pin a retained template revision without weakening the current access grant', () => {
  const created = updateAuditExportTemplates(null, create({ access: 'authenticated-summary',
    output: { format: 'csv', scope: 'summary', groupBy: null, includeOutcomeRates: false },
    filters: { statusClass: '5xx' } }), now)!;
  const updated = updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', output: { format: 'json', scope: 'statistics', groupBy: ['action'],
      includeOutcomeRates: true }, filters: { statusClass: '4xx' } }, now + 1)!;
  const older = auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&revision=1'),
    updated.state, now + 1, 'user');
  assert.equal(older.searchParams.get('format'), 'csv');
  assert.equal(older.searchParams.get('scope'), 'summary');
  assert.equal(older.searchParams.get('statusClass'), '5xx');
  const latest = auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&revision=2'),
    updated.state, now + 1, 'user');
  assert.equal(latest.searchParams.get('format'), 'json');
  assert.equal(latest.searchParams.get('groupBy'), 'action');
  assert.throws(() => auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&revision=9'),
    updated.state, now + 1), /历史版本不存在/);
  const revoked = updateAuditExportTemplates(updated.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, id: 'failed-imports', access: 'admin' }, now + 2)!;
  assert.throws(() => auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&revision=1'),
    revoked.state, now + 2, 'user'), /权限不足/);
});

test('corrupt template state is visible but cannot be overwritten', () => {
  const malformed = { version: 1, revision: 4, templates: [{ id: 'bad', name: 'Bad', filters: {}, output,
    revision: 1, createdAt: now, updatedAt: now, extra: true }] };
  assert.equal(readAuditExportTemplates(malformed, now).degraded, true);
  assert.throws(() => updateAuditExportTemplates(malformed, create({ expectedStateRevision: 4 }), now), /存储损坏/);
});

test('template execution freezes output settings and accepts only compatible narrowing filters', () => {
  const created = updateAuditExportTemplates(null, create({ filters: { actionPrefix: 'POST /api/nodes', lookbackDays: 3 } }), now)!;
  const url = auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&action=POST%20%2Fapi%2Fnodes%2Fimport&statusClass=4xx&lookbackDays=1'),
    created.state, now);
  assert.equal(url.pathname, '/api/audit/export');
  assert.equal(url.searchParams.get('format'), 'json');
  assert.equal(url.searchParams.get('scope'), 'statistics');
  assert.equal(url.searchParams.get('groupBy'), 'action');
  assert.equal(url.searchParams.get('includeOutcomeRates'), 'true');
  assert.equal(url.searchParams.get('action'), 'POST /api/nodes/import');
  assert.equal(url.searchParams.get('actionPrefix'), 'POST /api/nodes');
  assert.equal(url.searchParams.get('statusClass'), '4xx');
  assert.equal(url.searchParams.get('lookbackDays'), null);
  assert.equal(url.searchParams.get('since'), new Date(now - 86_400_000).toISOString());
  assert.throws(() => auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&action=POST%20%2Fapi%2Fsettings'),
    created.state, now), /只能进一步收窄/);
  assert.throws(() => auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&scope=entries'),
    created.state, now), /执行参数无效/);
  assert.throws(() => auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=failed-imports&id=failed-imports'),
    created.state, now), /执行参数无效/);
});

test('authenticated execution requires an explicit grant and can expose only aggregate scopes', () => {
  const created = updateAuditExportTemplates(null, create({ id: 'shared-summary', access: 'authenticated-summary',
    output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false } }), now)!;
  const request = new URL('https://panel.invalid/api/audit/export-templates/execute?id=shared-summary');
  const exportUrl = auditExportTemplateExecutionUrl(request, created.state, now, 'user');
  assert.equal(exportUrl.searchParams.get('scope'), 'summary');
  const adminOnly = updateAuditExportTemplates(created.state, { action: 'create', expectedStateRevision: 1,
    id: 'admin-only', name: 'Admin only', output: { format: 'json', scope: 'summary', groupBy: null,
      includeOutcomeRates: false } }, now)!;
  assert.throws(() => auditExportTemplateExecutionUrl(new URL('https://panel.invalid/api/audit/export-templates/execute?id=admin-only'),
    adminOnly.state, now, 'user'), /权限不足/);
  assert.throws(() => updateAuditExportTemplates(null, create({ id: 'shared-entries', access: 'authenticated-summary',
    output: { format: 'json', scope: 'entries', groupBy: null, includeOutcomeRates: false } }), now), /权限/);
  const changed = updateAuditExportTemplates(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'shared-summary', access: 'admin' }, now + 1)!;
  assert.equal(changed.result.template.access, 'admin');
  const restored = updateAuditExportTemplates(changed.state, { action: 'restore', expectedStateRevision: 2,
    expectedRevision: 2, targetRevision: 1, id: 'shared-summary' }, now + 2)!;
  assert.equal(restored.result.template.access, 'authenticated-summary');
});

test('template output validation rejects proof scope and incompatible aggregation options', () => {
  for (const invalidOutput of [
    { ...output, scope: 'proof' },
    { ...output, scope: 'full' },
    { ...output, scope: 'summary', includeOutcomeRates: false },
    { ...output, groupBy: ['action', 'action'] },
    { ...output, groupBy: ['outcome'] },
    { ...output, groupBy: ['action', 'hour', 'status', 'day'] },
  ]) {
    assert.throws(() => updateAuditExportTemplates(null, create({ output: invalidOutput }), now), /内容无效/);
  }
});

test('template count remains capped', () => {
  let state: unknown = null;
  for (let index = 0; index < AUDIT_EXPORT_TEMPLATE_LIMITS.templates; index++) {
    const change = updateAuditExportTemplates(state, { action: 'create', expectedStateRevision: index,
      id: `template-${index}`, name: `Template ${index}`, output: { format: 'csv', scope: 'summary', groupBy: null,
        includeOutcomeRates: false } }, now + index);
    assert.ok(change);
    state = change.state;
  }
  assert.throws(() => updateAuditExportTemplates(state, { action: 'create', expectedStateRevision: 24,
    id: 'over-limit', name: 'Over limit', output: { format: 'csv', scope: 'summary', groupBy: null,
      includeOutcomeRates: false } }, now + 30), /数量已达上限/);
});
