import assert from 'node:assert/strict';
import test from 'node:test';
import { auditTrendProfileQueryParams, filterAuditTrendProfiles, normalizeAuditTrendProfileQuery,
  parseAuditTrendProfileListQuery, readAuditTrendProfiles, updateAuditTrendProfiles } from '../src/audit-trend-profiles';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const create = (overrides: Record<string, unknown> = {}) => ({ action: 'create', expectedStateRevision: 0,
  id: 'failed-imports', name: 'Failed imports', query: { bucket: 'day', periods: 3,
    actions: ['POST /api/nodes/import', 'POST /api/nodes/delete'], outcome: 'rejected' }, ...overrides });

test('trend profiles canonicalize stable filters and round-trip into executable query params', () => {
  const change = updateAuditTrendProfiles(null, create(), now)!;
  assert.equal(change.state.revision, 1);
  assert.deepEqual(change.result.profile.query.actions, ['POST /api/nodes/delete', 'POST /api/nodes/import']);
  const params = auditTrendProfileQueryParams(change.result.profile);
  assert.equal(params.get('periods'), '3');
  assert.equal(params.get('actions'), 'POST /api/nodes/delete,POST /api/nodes/import');
  assert.equal(params.get('outcome'), 'rejected');
  assert.equal(normalizeAuditTrendProfileQuery({ bucket: 'hour', periods: 4 }, now).bucket, 'hour');
  assert.equal(readAuditTrendProfiles(change.state, now).degraded, false);
});

test('trend profile mutations require current state and item revisions and reject no-ops', () => {
  const first = updateAuditTrendProfiles(null, create(), now)!;
  const update = updateAuditTrendProfiles(first.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent failures' }, now + 1)!;
  assert.equal(update.state.revision, 2);
  assert.equal(update.result.profile.revision, 2);
  assert.throws(() => updateAuditTrendProfiles(update.state, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 2, id: 'failed-imports' }, now + 2), /状态版本冲突/);
  assert.throws(() => updateAuditTrendProfiles(update.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 1, id: 'failed-imports' }, now + 2), /版本冲突/);
  assert.throws(() => updateAuditTrendProfiles(update.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, id: 'failed-imports', name: 'Recent failures' }, now + 2), /没有任何变更/);
  const deleted = updateAuditTrendProfiles(update.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'failed-imports' }, now + 2)!;
  assert.deepEqual(deleted.state.profiles, []);
  assert.equal(deleted.state.revision, 3);
});

test('trend profiles reject conflicting filters, unknown properties and corrupted state', () => {
  for (const query of [
    { action: 'POST /api/nodes/import', actions: ['POST /api/nodes/import'] },
    { statuses: [403, 403] },
    { statusClass: '6xx' },
    { compare: 'current' },
    { periods: 8 },
    { status: 200, unexpected: true },
  ]) assert.throws(() => updateAuditTrendProfiles(null, create({ query }), now));
  assert.equal(readAuditTrendProfiles({ version: 1, revision: 1, profiles: [{ id: 'x', name: 'X', query: { periods: 2 },
    revision: 1, createdAt: now, updatedAt: now, unexpected: true }] }, now).degraded, true);
  const state = updateAuditTrendProfiles(null, create(), now)!.state;
  const corrupt = structuredClone(state) as any;
  corrupt.profiles[0].query.periods = 100;
  assert.equal(readAuditTrendProfiles(corrupt, now).degraded, true);
  assert.throws(() => updateAuditTrendProfiles(corrupt, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports' }, now), /存储损坏/);
});

function makeProfile(id: string, name: string, query: Record<string, unknown>, at: number) {
  return updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0, id, name, query }, at)!.result.profile;
}

test('trend profile list query validates filters and returns stable filtered pages', () => {
  const profiles = [
    makeProfile('import-failures', 'Failed imports', { bucket: 'day', periods: 3,
      actions: ['POST /api/nodes/import', 'POST /api/nodes/delete'], outcome: 'rejected' }, now),
    makeProfile('health-hourly', 'Hourly health', { bucket: 'hour', periods: 4, statuses: [503] }, now),
    makeProfile('import-success', 'Successful imports', { bucket: 'day', periods: 2,
      actionPrefix: 'POST /api/nodes', outcome: 'success' }, now),
  ];
  const query = parseAuditTrendProfileListQuery(new URLSearchParams([
    ['q', 'IMPORT'], ['bucket', 'day'], ['action', 'POST /api/nodes/import'], ['outcome', 'rejected'],
    ['createdFrom', new Date(now).toISOString()], ['createdThrough', new Date(now).toISOString()],
    ['updatedFrom', new Date(now).toISOString()], ['updatedThrough', new Date(now).toISOString()],
    ['sortBy', 'name'], ['order', 'asc'], ['limit', '1'],
  ]));
  const result = filterAuditTrendProfiles(profiles, query);
  assert.equal(result.total, 1);
  assert.equal(result.profiles[0].id, 'import-failures');
  assert.equal(result.nextOffset, null);
  assert.deepEqual(filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'action=POST+%2Fapi%2Fnodes%2Fimport'))).profiles.map(profile => profile.id), ['import-failures', 'import-success']);
  assert.deepEqual(filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'statusClass=5xx'))).profiles.map(profile => profile.id), ['health-hourly']);
});

test('trend profile list query rejects duplicate, unknown, malformed and reversed filters', () => {
  for (const value of [
    'q=fail&q=import',
    'unknown=x',
    'bucket=minute',
    'action=POST+%2Fapi%2Fmissing',
    'createdFrom=2026-12-16',
    'updatedFrom=2026-12-16T12%3A00%3A00.001Z&updatedThrough=2026-12-16T12%3A00%3A00.000Z',
    'limit=33',
    'offset=01',
    'sortBy=revision',
  ]) assert.throws(() => parseAuditTrendProfileListQuery(new URLSearchParams(value)));
});

test('trend profile list pagination has inclusive time bounds and deterministic tie ordering', () => {
  const profiles = [
    makeProfile('profile-b', 'Same name', { bucket: 'day', periods: 1 }, now),
    makeProfile('profile-a', 'Same name', { bucket: 'day', periods: 1 }, now),
    makeProfile('profile-c', 'Other name', { bucket: 'day', periods: 1 }, now + 1),
  ];
  const bounded = parseAuditTrendProfileListQuery(new URLSearchParams(
    `createdFrom=${encodeURIComponent(new Date(now).toISOString())}&createdThrough=${encodeURIComponent(new Date(now).toISOString())}&sortBy=name&order=asc&limit=1`));
  const first = filterAuditTrendProfiles(profiles, bounded);
  assert.equal(first.total, 2);
  assert.equal(first.profiles[0].id, 'profile-a');
  assert.equal(first.nextOffset, 1);
  const second = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    `createdFrom=${encodeURIComponent(new Date(now).toISOString())}&createdThrough=${encodeURIComponent(new Date(now).toISOString())}&sortBy=name&order=asc&limit=1&offset=1`)));
  assert.equal(second.profiles[0].id, 'profile-b');
  assert.equal(second.nextOffset, null);
  assert.equal(filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    `createdFrom=${encodeURIComponent(new Date(now).toISOString())}&createdThrough=${encodeURIComponent(new Date(now).toISOString())}&sortBy=name&order=asc`))).total, 2);
});
