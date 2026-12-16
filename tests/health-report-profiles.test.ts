import assert from 'node:assert/strict';
import test from 'node:test';
import { exportHealthReportProfiles, filterHealthReportProfiles, healthReportProfileQueryParams, normalizeHealthReportProfileQuery,
  parseHealthReportProfileListQuery, readHealthReportProfiles, updateHealthReportProfiles } from '../src/health-report-profiles';

const now = Date.parse('2026-12-16T12:00:00.000Z');

test('health report profiles normalize bounded stable queries and reject unstable selections', () => {
  assert.deepEqual(normalizeHealthReportProfileQuery({ days: 14, limit: 20 }, now),
    { days: 14, from: null, through: null, limit: 20, ids: null, country: null, group: null, disabled: null });
  assert.deepEqual(normalizeHealthReportProfileQuery({ from: '2026-12-10', through: '2026-12-12', ids: ['node-b', 'node-a'] }, now),
    { days: null, from: '2026-12-10', through: '2026-12-12', limit: null, ids: ['node-a', 'node-b'],
      country: null, group: null, disabled: null });
  assert.deepEqual(normalizeHealthReportProfileQuery({ days: 7, country: 'JP', group: 'edge-east', disabled: false }, now),
    { days: 7, from: null, through: null, limit: null, ids: null, country: 'JP', group: 'edge-east', disabled: false });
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
    { country: 'japan' },
    { group: ' edge ' },
    { disabled: 'false' },
  ]) assert.equal(normalizeHealthReportProfileQuery(query, now), null);
});

test('health report profiles use optimistic state and item revisions for CRUD', () => {
  const created = updateHealthReportProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'weekly',
    name: 'Weekly report', query: { days: 7, limit: 10 } }, now)!;
  assert.deepEqual(created.result, { action: 'create', profile: { id: 'weekly', name: 'Weekly report',
    query: { days: 7, from: null, through: null, limit: 10, ids: null, country: null, group: null, disabled: null },
    revision: 1, createdAt: now, updatedAt: now } });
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
  const filtered = filterHealthReportProfiles(next.state, parseHealthReportProfileListQuery(new URLSearchParams('days=1')), now + 1);
  assert.deepEqual(filtered.state.profiles.map(profile => profile.id), ['daily']);
});

test('profile query parameters reapply only stable report selection', () => {
  const changed = updateHealthReportProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'selected',
    name: 'Selected nodes', query: { from: '2026-12-12', through: '2026-12-12', ids: ['node-2', 'node-1'],
      country: 'JP', group: 'edge', disabled: false } }, now)!;
  assert.equal(healthReportProfileQueryParams(changed.result.profile).toString(),
    'from=2026-12-12&through=2026-12-12&ids=node-1%2Cnode-2&country=JP&group=edge&disabled=false');
});

test('profile import is validated and committed atomically with explicit merge or replace modes', () => {
  const source = updateHealthReportProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'jp', name: 'Japan',
    query: { days: 7, country: 'JP', disabled: false } }, now)!;
  const bundle = exportHealthReportProfiles(source.state, now);
  assert.deepEqual(bundle, { schema: 'subhub.health-report-profiles.v1', version: 1,
    profiles: [{ id: 'jp', name: 'Japan', query: { days: 7, from: null, through: null, limit: null, ids: null,
      country: 'JP', group: null, disabled: false } }] });
  const merged = updateHealthReportProfiles(null, { action: 'import', expectedStateRevision: 0, mode: 'merge', bundle }, now + 1)!;
  assert.equal(merged.state.revision, 1);
  assert.equal(merged.state.profiles[0].revision, 1);
  assert.equal(merged.state.profiles[0].updatedAt, now + 1);
  assert.throws(() => updateHealthReportProfiles(merged.state, { action: 'import', expectedStateRevision: 1,
    mode: 'merge', bundle }, now + 2), /编号冲突/);
  const replacement = updateHealthReportProfiles(merged.state, { action: 'import', expectedStateRevision: 1,
    mode: 'replace', bundle: { schema: bundle.schema, version: 1, profiles: [] } }, now + 2)!;
  assert.deepEqual(replacement.state.profiles, []);
  for (const invalidBundle of [
    { schema: bundle.schema, version: 2, profiles: [] },
    { schema: bundle.schema, version: 1, profiles: [{ id: 'bad', name: 'Bad', query: { days: 7, unknown: true } }] },
    { schema: bundle.schema, version: 1, profiles: [{ id: 'jp', name: 'A', query: { days: 7 } },
      { id: 'jp', name: 'B', query: { days: 1 } }] },
    { schema: bundle.schema, version: 1, profiles: [], extra: true },
  ]) assert.throws(() => updateHealthReportProfiles(null, { action: 'import', expectedStateRevision: 0,
    mode: 'replace', bundle: invalidBundle }, now), /导入包/);
});
