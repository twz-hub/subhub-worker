import assert from 'node:assert/strict';
import test from 'node:test';
import { filterHealthReportProfiles, healthReportProfileQueryParams, normalizeHealthReportProfileQuery,
  parseHealthReportProfileListQuery, readHealthReportProfiles, updateHealthReportProfiles } from '../src/health-report-profiles';

const now = Date.parse('2026-12-16T12:00:00.000Z');

test('health report profiles normalize bounded stable queries and reject unstable selections', () => {
  assert.deepEqual(normalizeHealthReportProfileQuery({ days: 14, limit: 20 }, now),
    { days: 14, from: null, through: null, limit: 20, ids: null });
  assert.deepEqual(normalizeHealthReportProfileQuery({ from: '2026-12-10', through: '2026-12-12', ids: ['node-b', 'node-a'] }, now),
    { days: null, from: '2026-12-10', through: '2026-12-12', limit: null, ids: ['node-a', 'node-b'] });
  for (const query of [
    { from: '2026-12-10' },
    { from: '2026-12-10', through: '2026-12-10', days: 7 },
    { from: '2026-11-01', through: '2026-12-10' },
    { from: '2026-12-17', through: '2026-12-17' },
    { days: 2 },
    { days: 7, unknown: true },
    { ids: ['node-a', 'node-a'] },
    { ids: ['node-a'], limit: 10 },
    { limit: 101 },
  ]) assert.equal(normalizeHealthReportProfileQuery(query, now), null);
});

test('health report profiles use optimistic state and item revisions for CRUD', () => {
  const created = updateHealthReportProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'weekly',
    name: 'Weekly report', query: { days: 7, limit: 10 } }, now)!;
  assert.deepEqual(created.result, { action: 'create', profile: { id: 'weekly', name: 'Weekly report',
    query: { days: 7, from: null, through: null, limit: 10, ids: null }, revision: 1, createdAt: now, updatedAt: now } });
  const updated = updateHealthReportProfiles(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'weekly', query: { from: '2026-12-10', through: '2026-12-12' } }, now + 1)!;
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.state.profiles[0].revision, 2);
  assert.equal(updated.state.profiles[0].query.days, null);
  assert.throws(() => updateHealthReportProfiles(updated.state, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 2, id: 'weekly' }, now + 2), /状态版本冲突/);
  assert.throws(() => updateHealthReportProfiles(updated.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 1, id: 'weekly', name: 'Stale update' }, now + 2), /版本冲突/);
  const deleted = updateHealthReportProfiles(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'weekly' }, now + 3)!;
  assert.deepEqual(deleted.state.profiles, []);
  assert.equal(deleted.state.revision, 3);
});

test('health report profile storage fails closed and list queries are deterministic', () => {
  const created = updateHealthReportProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'monthly',
    name: 'Monthly report', query: { days: 30 } }, now)!;
  const next = updateHealthReportProfiles(created.state, { action: 'create', expectedStateRevision: 1, id: 'daily',
    name: 'Daily report', query: { days: 1 } }, now + 1)!;
  const query = parseHealthReportProfileListQuery(new URLSearchParams('q=report&sortBy=id&order=asc&limit=1'));
  const page = filterHealthReportProfiles(next.state, query, now + 1);
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  assert.deepEqual(page.state.profiles.map(profile => profile.id), ['daily']);
  assert.equal(readHealthReportProfiles({ ...next.state, profiles: [{ ...next.state.profiles[0], extra: true }] }, now + 1).degraded, true);
  assert.throws(() => parseHealthReportProfileListQuery(new URLSearchParams('limit=1&limit=2')), /查询参数无效/);
});

test('profile query parameters reapply only stable report selection', () => {
  const changed = updateHealthReportProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'selected',
    name: 'Selected nodes', query: { from: '2026-12-12', through: '2026-12-12', ids: ['node-2', 'node-1'] } }, now)!;
  assert.equal(healthReportProfileQueryParams(changed.result.profile).toString(),
    'from=2026-12-12&through=2026-12-12&ids=node-1%2Cnode-2');
});
