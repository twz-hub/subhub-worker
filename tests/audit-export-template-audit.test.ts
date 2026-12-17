import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditExportTemplateAudit, exportAuditExportTemplateAudit, parseAuditExportTemplateAuditQuery,
  queryAuditExportTemplateAudit, readAuditExportTemplateAudit } from '../src/audit-export-template-audit.ts';
import { PublicError, sha256 } from '../src/util.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');

function seed() {
  const created = appendAuditExportTemplateAudit(undefined, { action: 'create', templateId: 'weekly', previousRevision: null,
    revision: 1, targetRevision: null, stateRevision: 3, changedFields: ['name', 'filters', 'output', 'access'] }, now);
  return appendAuditExportTemplateAudit(created.state, { action: 'rollback', templateId: 'weekly', previousRevision: 1,
    revision: 2, targetRevision: 1, stateRevision: 4, changedFields: ['name', 'filters'] }, now + 1000).state;
}

test('template audit keeps only version and changed-field metadata with strict filters', async () => {
  const state = seed();
  const read = readAuditExportTemplateAudit(state, now + 2000);
  assert.equal(read.degraded, false);
  assert.equal(read.state.sequence, 2);
  assert.deepEqual(read.state.entries[1].changedFields, ['name', 'filters']);
  assert.doesNotMatch(JSON.stringify(read), /password|templateBody|privateName/);

  const parsed = parseAuditExportTemplateAuditQuery(new URLSearchParams('templateId=weekly&action=rollback&limit=1'));
  const page = queryAuditExportTemplateAudit(state, parsed.query, now + 2000);
  assert.deepEqual(page.entries.map(entry => [entry.action, entry.revision, entry.targetRevision]), [['rollback', 2, 1]]);
  for (const input of ['action=unknown', 'templateId=../private', 'limit=51', 'action=create&action=delete', 'unexpected=1']) {
    assert.throws(() => parseAuditExportTemplateAuditQuery(new URLSearchParams(input)), PublicError);
  }
  assert.throws(() => parseAuditExportTemplateAuditQuery(new URLSearchParams('format=xml'), true), PublicError);
});

test('template audit exports all selected records with stable formats and integrity metadata', async () => {
  const state = seed();
  const { format, query } = parseAuditExportTemplateAuditQuery(new URLSearchParams('action=create&format=json'), true);
  const output = await exportAuditExportTemplateAudit(state, query, format!, now + 2000);
  assert.equal(output.total, 1);
  assert.equal(output.entries[0].action, 'create');
  assert.equal(output.sha256, await sha256(output.text));
  assert.equal(output.bytes, new TextEncoder().encode(output.text).byteLength);
  const csv = await exportAuditExportTemplateAudit(state, query, 'csv', now + 2000);
  assert.match(csv.text, /changed_fields/);
  assert.match(csv.text, /name\|filters\|output\|access/);

  const corrupt = structuredClone(state);
  corrupt.entries[0].changedFields = ['access', 'unexpected'];
  const damaged = readAuditExportTemplateAudit(corrupt, now + 2000);
  assert.equal(damaged.degraded, true);
  assert.deepEqual(queryAuditExportTemplateAudit(corrupt, query, now + 2000).entries, []);
  assert.throws(() => appendAuditExportTemplateAudit(corrupt, { action: 'delete', templateId: 'weekly', previousRevision: 2,
    revision: null, targetRevision: null, stateRevision: 5, changedFields: ['name', 'filters', 'output', 'access'] }, now + 3000), /存储损坏/);
});

test('template permission audit records safe access transitions without retaining template contents', async () => {
  const created = appendAuditExportTemplateAudit(undefined, { action: 'create', templateId: 'shared', previousRevision: null,
    revision: 1, targetRevision: null, stateRevision: 1, changedFields: ['name', 'filters', 'output', 'access'],
    accessBefore: null, accessAfter: 'admin' }, now);
  const granted = appendAuditExportTemplateAudit(created.state, { action: 'update', templateId: 'shared', previousRevision: 1,
    revision: 2, targetRevision: null, stateRevision: 2, changedFields: ['access'], accessBefore: 'admin',
    accessAfter: 'authenticated-summary' }, now + 1);
  const revoked = appendAuditExportTemplateAudit(granted.state, { action: 'delete', templateId: 'shared', previousRevision: 2,
    revision: null, targetRevision: null, stateRevision: 3, changedFields: ['name', 'filters', 'output', 'access'],
    accessBefore: 'authenticated-summary', accessAfter: null }, now + 2);
  const page = queryAuditExportTemplateAudit(revoked.state,
    { beforeId: null, fromAt: null, throughAt: null, templateId: 'shared', action: null, limit: 10 }, now + 3);
  assert.deepEqual(page.entries.map(entry => [entry.action, entry.accessBefore, entry.accessAfter]), [
    ['delete', 'authenticated-summary', null], ['update', 'admin', 'authenticated-summary'], ['create', null, 'admin'],
  ]);
  assert.doesNotMatch(JSON.stringify(page), /Private template name|secret filter|export body/);
  const output = await exportAuditExportTemplateAudit(revoked.state,
    { beforeId: null, fromAt: null, throughAt: null, templateId: null, action: null, limit: 25 }, 'csv', now + 3);
  assert.match(output.text, /access_before,access_after/);
  assert.match(output.text, /admin,authenticated-summary/);
  for (const invalid of [
    { action: 'update', previousRevision: 1, revision: 2, before: 'admin', after: 'admin' },
    { action: 'create', previousRevision: null, revision: 1, before: null, after: 'public' },
  ]) {
    const { action, previousRevision, revision, before, after } = invalid;
    assert.throws(() => appendAuditExportTemplateAudit(revoked.state, { action: action as any, templateId: 'bad',
      previousRevision, revision, targetRevision: null, stateRevision: 4, changedFields: ['access'],
      accessBefore: before as any, accessAfter: after as any }, now + 4), /审计事件无效/);
  }
});

test('template permission filters isolate grants, revocations and non-permission changes in pages and CSV metadata', async () => {
  const created = appendAuditExportTemplateAudit(undefined, { action: 'create', templateId: 'scope', previousRevision: null,
    revision: 1, targetRevision: null, stateRevision: 1, changedFields: ['name', 'filters', 'output', 'access'],
    accessBefore: null, accessAfter: 'admin' }, now);
  const granted = appendAuditExportTemplateAudit(created.state, { action: 'update', templateId: 'scope', previousRevision: 1,
    revision: 2, targetRevision: null, stateRevision: 2, changedFields: ['access'], accessBefore: 'admin',
    accessAfter: 'authenticated-summary' }, now + 1000);
  const renamed = appendAuditExportTemplateAudit(granted.state, { action: 'update', templateId: 'scope', previousRevision: 2,
    revision: 3, targetRevision: null, stateRevision: 3, changedFields: ['name'] }, now + 2000);
  const revoked = appendAuditExportTemplateAudit(renamed.state, { action: 'delete', templateId: 'scope', previousRevision: 3,
    revision: null, targetRevision: null, stateRevision: 4, changedFields: ['name', 'filters', 'output', 'access'],
    accessBefore: 'authenticated-summary', accessAfter: null }, now + 3000);

  const grantedQuery = parseAuditExportTemplateAuditQuery(new URLSearchParams(
    'templateId=scope&accessBefore=admin&accessAfter=authenticated-summary&permissionChanged=true'));
  const grantedPage = queryAuditExportTemplateAudit(revoked.state, grantedQuery.query, now + 4000);
  assert.deepEqual(grantedPage.entries.map(entry => [entry.action, entry.accessBefore, entry.accessAfter]), [
    ['update', 'admin', 'authenticated-summary'],
  ]);
  const nonPermission = parseAuditExportTemplateAuditQuery(new URLSearchParams('permissionChanged=false'));
  assert.deepEqual(queryAuditExportTemplateAudit(revoked.state, nonPermission.query, now + 4000).entries.map(entry => entry.id), [3]);
  const newlyGranted = parseAuditExportTemplateAuditQuery(new URLSearchParams('accessBefore=none&accessAfter=admin'));
  assert.deepEqual(queryAuditExportTemplateAudit(revoked.state, newlyGranted.query, now + 4000).entries.map(entry => entry.id), [1]);

  const exported = await exportAuditExportTemplateAudit(revoked.state, grantedQuery.query, 'csv', now + 4000);
  const [header, metadata, mutation] = exported.text.trim().split('\r\n').map(row => row.split(','));
  assert.ok(header.includes('access_before_filter'));
  assert.ok(header.includes('access_after_filter'));
  assert.ok(header.includes('permission_changed_filter'));
  assert.equal(metadata[header.indexOf('access_before_filter')], 'admin');
  assert.equal(metadata[header.indexOf('access_after_filter')], 'authenticated-summary');
  assert.equal(metadata[header.indexOf('permission_changed_filter')], 'true');
  assert.equal(mutation[header.indexOf('access_before')], 'admin');
  assert.equal(mutation[header.indexOf('access_after')], 'authenticated-summary');
  for (const input of ['accessBefore=public', 'accessAfter=admin&accessAfter=admin', 'permissionChanged=1']) {
    assert.throws(() => parseAuditExportTemplateAuditQuery(new URLSearchParams(input)), PublicError);
  }
});
