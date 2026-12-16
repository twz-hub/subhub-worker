import assert from 'node:assert/strict';
import test from 'node:test';
import { auditTrendProfileQueryParams, normalizeAuditTrendProfileQuery, readAuditTrendProfiles,
  updateAuditTrendProfiles } from '../src/audit-trend-profiles';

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
