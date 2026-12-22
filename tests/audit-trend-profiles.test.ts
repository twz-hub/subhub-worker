import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIT_TREND_PROFILE_LIMITS, auditTrendProfileBatchStatistics, auditTrendProfileBundleExport, auditTrendProfileQueryParams,
  auditTrendProfileStatistics, filterAuditTrendProfiles, evaluateAuditTrendProfileDailyTrend,
  limitAuditTrendProfileStatisticsDays, normalizeAuditTrendProfileQuery, parseAuditTrendProfileBatchStatisticsQuery,
  parseAuditTrendProfileBundle, parseAuditTrendProfileBundleExportQuery, parseAuditTrendProfileListQuery,
  parseAuditTrendProfileStatisticsDays, parseAuditTrendProfileStatisticsQuery, previewAuditTrendProfileBundleImport,
  readAuditTrendProfiles, selectAuditTrendProfileStatistics, updateAuditTrendProfiles } from '../src/audit-trend-profiles';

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

test('trend profiles preserve comparison delta filters through bundles, execution params and profile search', () => {
  const query = { bucket: 'day', periods: 3, compare: 'previous', deltaDirection: 'increase', minDelta: 2 };
  const profile = updateAuditTrendProfiles(null, create({ id: 'delta-increases', name: 'Delta increases', query }), now)!;
  const stored = profile.result.profile;
  const params = auditTrendProfileQueryParams(stored);
  assert.equal(params.get('deltaDirection'), 'increase');
  assert.equal(params.get('minDelta'), '2');
  assert.deepEqual(normalizeAuditTrendProfileQuery(stored.query, now), stored.query);
  const portable = parseAuditTrendProfileBundle({ version: 1, scope: 'audit_trend_profile_definitions',
    profiles: [{ id: stored.id, name: stored.name, query: stored.query }] }, now);
  assert.deepEqual(portable.profiles[0].query, stored.query);

  const listQuery = parseAuditTrendProfileListQuery(new URLSearchParams(
    'compare=previous&deltaDirection=increase&minDelta=2'));
  assert.deepEqual(filterAuditTrendProfiles([stored], listQuery).profiles.map(item => item.id), ['delta-increases']);
  assert.deepEqual(filterAuditTrendProfiles([stored], parseAuditTrendProfileListQuery(new URLSearchParams(
    'compare=previous&deltaDirection=decrease'))).profiles, []);
  assert.throws(() => parseAuditTrendProfileListQuery(new URLSearchParams('deltaDirection=increase')), /比较筛选无效/);
  assert.throws(() => parseAuditTrendProfileListQuery(new URLSearchParams('compare=previous&minDelta=2')), /比较筛选无效/);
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

test('bulk trend profile updates and deletes validate every target before a single revision commit', () => {
  let state: any = updateAuditTrendProfiles(null, create({ id: 'alpha', name: 'Alpha' }), now)!.state;
  state = updateAuditTrendProfiles(state, create({ action: 'create', expectedStateRevision: 1,
    id: 'beta', name: 'Beta' }), now + 1)!.state;
  const beforeConflict = structuredClone(state);
  assert.throws(() => updateAuditTrendProfiles(state, { action: 'update-many', expectedStateRevision: 2,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 1, name: 'Alpha changed' },
      { id: 'beta', expectedRevision: 2, name: 'Beta changed' }] }, now + 2), /版本冲突/);
  assert.deepEqual(state, beforeConflict);

  const updated = updateAuditTrendProfiles(state, { action: 'update-many', expectedStateRevision: 2,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 1, name: 'Alpha changed' },
      { id: 'beta', expectedRevision: 1, query: { bucket: 'hour', periods: 4 } }] }, now + 2)!;
  assert.equal(updated.state.revision, 3);
  assert.deepEqual(updated.result.updated.map((profile: any) => [profile.id, profile.revision]), [['alpha', 2], ['beta', 2]]);
  assert.deepEqual(updated.state.profiles.map((profile: any) => [profile.id, profile.name, profile.query.bucket]), [
    ['alpha', 'Alpha changed', 'day'], ['beta', 'Beta', 'hour'],
  ]);

  const beforeDeleteConflict = structuredClone(updated.state);
  assert.throws(() => updateAuditTrendProfiles(updated.state, { action: 'delete-many', expectedStateRevision: 3,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 2 }, { id: 'beta', expectedRevision: 1 }] }, now + 3), /版本冲突/);
  assert.deepEqual(updated.state, beforeDeleteConflict);
  const deleted = updateAuditTrendProfiles(updated.state, { action: 'delete-many', expectedStateRevision: 3,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 2 }, { id: 'beta', expectedRevision: 2 }] }, now + 3)!;
  assert.equal(deleted.state.revision, 4);
  assert.deepEqual(deleted.state.profiles, []);
  assert.deepEqual(deleted.result.deleted.map((profile: any) => profile.id), ['alpha', 'beta']);
  assert.throws(() => updateAuditTrendProfiles(state, { action: 'delete-many', expectedStateRevision: 2,
    confirmed: false, profiles: [{ id: 'alpha', expectedRevision: 1 }] }, now + 4), /确认/);
  assert.throws(() => updateAuditTrendProfiles(state, { action: 'update-many', expectedStateRevision: 2,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 1, name: 'Same' },
      { id: 'alpha', expectedRevision: 1, name: 'Duplicate' }] }, now + 4), /重复编号/);
});

test('bulk trend profile creation confirms and validates the whole batch before one state revision', () => {
  const initial = updateAuditTrendProfiles(null, create({ id: 'existing', name: 'Existing' }), now)!.state;
  const requests = [
    { id: 'new-one', name: 'New one', query: { bucket: 'day', periods: 2 } },
    { id: 'new-two', name: 'New, "two"', query: { bucket: 'hour', periods: 4, statusClass: '5xx' } },
  ];
  const beforeFailure = structuredClone(initial);
  assert.throws(() => updateAuditTrendProfiles(initial, { action: 'create-many', expectedStateRevision: 1,
    confirmed: false, profiles: requests }, now + 1), /必须确认/);
  assert.throws(() => updateAuditTrendProfiles(initial, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: [requests[0], { ...requests[1], id: 'existing' }] }, now + 1), /编号已存在/);
  assert.throws(() => updateAuditTrendProfiles(initial, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: [requests[0], { ...requests[1], id: 'new-one' }] }, now + 1), /重复编号/);
  assert.throws(() => updateAuditTrendProfiles(initial, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: [requests[0], { ...requests[1], query: { bucket: 'day', periods: 99 } }] }, now + 1));
  assert.deepEqual(initial, beforeFailure);

  const created = updateAuditTrendProfiles(initial, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: requests }, now + 1)!;
  assert.equal(created.state.revision, 2);
  assert.deepEqual(created.result.created.map((profile: any) => [profile.id, profile.revision]), [
    ['new-one', 1], ['new-two', 1],
  ]);
  assert.equal(created.state.profiles.length, 3);
  assert.equal(created.state.profiles[2].createdAt, now + 1);
  assert.throws(() => updateAuditTrendProfiles(created.state, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: [{ id: 'stale', name: 'Stale', query: { bucket: 'day', periods: 1 } }] }, now + 2), /状态版本冲突/);

  const fullBatch = Array.from({ length: 32 }, (_value, index) => ({ id: `profile-${index}`,
    name: `Profile ${index}`, query: { bucket: 'day', periods: 1 } }));
  const full = updateAuditTrendProfiles(null, { action: 'create-many', expectedStateRevision: 0,
    confirmed: true, profiles: fullBatch }, now)!;
  assert.equal(full.state.profiles.length, 32);
  assert.throws(() => updateAuditTrendProfiles(full.state, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: [{ id: 'overflow', name: 'Overflow', query: { bucket: 'day', periods: 1 } }] }, now + 1), /数量已达上限/);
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
    'actions=POST%20/api/nodes/import&actions=POST%20/api/nodes/delete',
    'actions=POST%20/api/nodes/import,POST%20/api/nodes/import',
    'outcomes=success,unknown',
    'statuses=200,200',
    'actionPrefix=POST%20/api/private',
    'status=099',
    'periods=8&bucket=day',
    'periodsMin=0',
    'periodsMax=25',
    'periodsMin=01',
    'periodsMin=5&periodsMax=2',
    'periods=3&periodsMin=2',
    'periodsMax=8&bucket=day',
    'compare=now',
    'seriesLimit=2',
    'seriesBy=actor',
    'seriesBy=status&seriesLimit=13',
    'seriesLimitMin=0&seriesBy=status',
    'seriesLimitMax=13&seriesBy=status',
    'seriesLimitMin=01&seriesBy=status',
    'seriesLimitMin=5&seriesLimitMax=2&seriesBy=status',
    'seriesLimitMin=2',
    'periodsMin=1&periodsMin=2',
  ]) assert.throws(() => parseAuditTrendProfileListQuery(new URLSearchParams(value)));
});

test('trend profile list ranges use inclusive normalized query bounds and series defaults', () => {
  const profiles = [
    makeProfile('period-short', 'Short', { bucket: 'day', periods: 2 }, now),
    makeProfile('period-mid', 'Middle', { bucket: 'day', periods: 4 }, now),
    makeProfile('period-long', 'Long', { bucket: 'day', periods: 7 }, now),
    makeProfile('series-default', 'Default series limit', { bucket: 'day', periods: 1, seriesBy: 'status' }, now),
    makeProfile('series-small', 'Small series limit', { bucket: 'day', periods: 1, seriesBy: 'status', seriesLimit: 2 }, now),
    makeProfile('series-other', 'Other dimension', { bucket: 'day', periods: 1, seriesBy: 'action', seriesLimit: 8 }, now),
    makeProfile('series-unset', 'No series dimension', { bucket: 'day', periods: 1 }, now),
  ];
  delete profiles[3].query.seriesLimit;

  const periodRange = filterAuditTrendProfiles(profiles,
    parseAuditTrendProfileListQuery(new URLSearchParams('periodsMin=3&periodsMax=4')));
  assert.deepEqual(periodRange.profiles.map(profile => profile.id), ['period-mid']);
  const exactPeriod = filterAuditTrendProfiles(profiles,
    parseAuditTrendProfileListQuery(new URLSearchParams('periods=2')));
  assert.deepEqual(exactPeriod.profiles.map(profile => profile.id), ['period-short']);

  const defaultSeriesLimit = filterAuditTrendProfiles(profiles,
    parseAuditTrendProfileListQuery(new URLSearchParams('seriesBy=status&seriesLimitMin=8&seriesLimitMax=8')));
  assert.deepEqual(defaultSeriesLimit.profiles.map(profile => profile.id), ['series-default']);
  const seriesRange = filterAuditTrendProfiles(profiles,
    parseAuditTrendProfileListQuery(new URLSearchParams('seriesBy=status&seriesLimitMin=2&seriesLimitMax=8')));
  assert.deepEqual(seriesRange.profiles.map(profile => profile.id), ['series-default', 'series-small']);
});

test('trend profile list matching uses set intersection and compatible action prefixes', () => {
  const profiles = [
    makeProfile('set-profile', 'Set profile', { bucket: 'hour', periods: 3,
      actions: ['POST /api/nodes/import', 'POST /api/nodes/delete'], outcomes: ['failed', 'rejected'], statuses: [404, 503],
      compare: 'previous', seriesBy: 'status', seriesLimit: 2 }, now),
    makeProfile('prefix-profile', 'Prefix profile', { bucket: 'hour', periods: 3,
      actionPrefix: 'POST /api/nodes', statusClass: '5xx' }, now),
    makeProfile('unfiltered-profile', 'Unfiltered profile', { bucket: 'hour', periods: 3 }, now),
    makeProfile('without-compare', 'Without compare', { bucket: 'hour', periods: 3,
      action: 'POST /api/nodes/import' }, now),
  ];
  const selectedBySetIntersection = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'actions=POST%20/api/nodes/import,POST%20/api/nodes/delete&outcomes=success,failed&statuses=404,503&compare=previous&seriesBy=status&seriesLimit=2')));
  assert.deepEqual(selectedBySetIntersection.profiles.map(profile => profile.id), ['set-profile']);

  const nestedPrefix = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'actionPrefix=POST%20/api/nodes/import')));
  assert.deepEqual(nestedPrefix.profiles.map(profile => profile.id), ['prefix-profile', 'set-profile', 'without-compare']);

  const widerPrefix = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'actionPrefix=POST%20/api/')));
  assert.deepEqual(widerPrefix.profiles.map(profile => profile.id), ['prefix-profile', 'set-profile', 'without-compare']);

  const exactStatusIntersection = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams('status=404')));
  assert.deepEqual(exactStatusIntersection.profiles.map(profile => profile.id), ['set-profile']);
  const classDoesNotMatchWrongCode = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'status=404&statusClass=4xx')));
  assert.deepEqual(classDoesNotMatchWrongCode.profiles.map(profile => profile.id), ['set-profile']);

  const noComparison = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams('compare=none')));
  assert.deepEqual(noComparison.profiles.map(profile => profile.id), ['prefix-profile', 'unfiltered-profile', 'without-compare']);
});

test('trend profile lists can require and exclude configured filter dimensions', () => {
  const profiles = [
    makeProfile('complete', 'Action and outcome', { bucket: 'day', periods: 3,
      actionPrefix: 'POST /api/nodes', outcomes: ['failed', 'rejected'], statusClass: '5xx',
      compare: 'previous', seriesBy: 'status' }, now),
    makeProfile('action-only', 'Action only', { bucket: 'day', periods: 3, action: 'POST /api/nodes/import' }, now),
    makeProfile('status-only', 'Status only', { bucket: 'day', periods: 3, status: 503 }, now),
    makeProfile('status-breakdown', 'Status breakdown', { bucket: 'day', periods: 3, status: 503, seriesBy: 'status' }, now),
    makeProfile('unconstrained', 'No content filters', { bucket: 'day', periods: 3 }, now),
  ];

  const needsOutcomeAndStatus = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'requires=outcome,status')));
  assert.deepEqual(needsOutcomeAndStatus.profiles.map(profile => profile.id), ['complete']);

  const notActionOrComparison = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'excludes=action,comparison')));
  assert.deepEqual(notActionOrComparison.profiles.map(profile => profile.id), ['status-breakdown', 'status-only', 'unconstrained']);

  const both = filterAuditTrendProfiles(profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'requires=status,breakdown&excludes=action')));
  assert.deepEqual(both.profiles.map(profile => profile.id), ['status-breakdown']);

  for (const search of [
    'requires=action,action', 'requires=unknown', 'requires=', 'requires=action,status,comparison,breakdown,outcome,action',
    'excludes=status&excludes=outcome', 'requires=outcome&excludes=outcome',
  ]) assert.throws(() => parseAuditTrendProfileListQuery(new URLSearchParams(search)));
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

test('profile list selects exact IDs and revision ranges with deterministic ordering', () => {
  let state: any = updateAuditTrendProfiles(null, create({ id: 'profile-a', name: 'Alpha' }), now)!.state;
  state = updateAuditTrendProfiles(state, create({ action: 'create', expectedStateRevision: 1,
    id: 'profile-b', name: 'Beta' }), now + 1)!.state;
  state = updateAuditTrendProfiles(state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 1, id: 'profile-b', name: 'Beta revised' }, now + 2)!.state;
  const selected = parseAuditTrendProfileListQuery(new URLSearchParams(
    'profileId=profile-b&profileId=missing&revisionMin=2&revisionMax=2&sortBy=id&order=asc'));
  const selectedPage = filterAuditTrendProfiles(state.profiles, selected);
  assert.equal(selectedPage.total, 1);
  assert.deepEqual(selectedPage.profiles.map(profile => [profile.id, profile.revision]), [['profile-b', 2]]);

  const range = filterAuditTrendProfiles(state.profiles, parseAuditTrendProfileListQuery(new URLSearchParams(
    'revisionMin=1&revisionMax=2&sortBy=id&order=asc')));
  assert.deepEqual(range.profiles.map(profile => [profile.id, profile.revision]), [['profile-a', 1], ['profile-b', 2]]);
  assert.deepEqual(filterAuditTrendProfiles(state.profiles, parseAuditTrendProfileListQuery(
    new URLSearchParams('profileId=missing'))).profiles, []);

  const maximumIds = new URLSearchParams(Array.from({ length: 32 }, (_value, index) => ['profileId', `profile-${index}`]));
  assert.equal(parseAuditTrendProfileListQuery(maximumIds).profileIds?.length, 32);
  maximumIds.append('profileId', 'profile-extra');
  for (const value of [maximumIds, new URLSearchParams('profileId=bad%20id'),
    new URLSearchParams('profileId=profile-a&profileId=profile-a'), new URLSearchParams('revisionMin=0'),
    new URLSearchParams('revisionMax=9007199254740992'), new URLSearchParams('revisionMin=3&revisionMax=2'),
    new URLSearchParams('revisionMin=1&revisionMin=2')]) {
    assert.throws(() => parseAuditTrendProfileListQuery(value));
  }
});

test('trend profile statistics apply persisted filters to retained audit evidence', () => {
  const profiles = [
    makeProfile('rejected-imports', 'Rejected imports', { bucket: 'day', periods: 3,
      action: 'POST /api/nodes/import', outcome: 'rejected' }, now - 10_000),
    makeProfile('node-errors', 'Node failures', { bucket: 'day', periods: 1,
      actionPrefix: 'POST /api/nodes/', statusClass: '5xx' }, now - 9_000),
  ];
  const state = { version: 1, revision: 2, profiles };
  const audit = { version: 1, sequence: 4, entries: [
    { id: 1, at: '2026-12-15T18:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 400, outcome: 'rejected' },
    { id: 2, at: '2026-12-16T01:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 200, outcome: 'success' },
    { id: 3, at: '2026-12-16T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 503, outcome: 'failed' },
    { id: 4, at: '2026-12-16T11:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 204, outcome: 'success' },
  ] };

  const result = auditTrendProfileStatistics(state, audit, now);
  assert.equal(result.stateRevision, 2);
  assert.equal(result.degraded, false);
  assert.equal(result.auditRetainedEntries, 4);
  assert.deepEqual(result.statistics.map(item => item.id), ['rejected-imports', 'node-errors']);
  assert.equal(result.statistics[0].matchingEntries, 1);
  assert.deepEqual(result.statistics[0].byOutcome, { success: 0, rejected: 1, failed: 0 });
  assert.deepEqual(result.statistics[0].byStatus, [{ key: '400', count: 1 }]);
  assert.deepEqual(result.statistics[0].lastMatch,
    { id: 1, at: '2026-12-15T18:00:00.000Z', action: 'POST /api/nodes/import', status: 400, outcome: 'rejected' });
  assert.equal(result.statistics[1].matchingEntries, 1);
  assert.deepEqual(result.statistics[1].byOutcome, { success: 0, rejected: 0, failed: 1 });
  assert.deepEqual(result.statistics[1].lastMatch,
    { id: 3, at: '2026-12-16T10:00:00.000Z', action: 'POST /api/nodes/delete', status: 503, outcome: 'failed' });
  assert.equal(result.statistics[0].partial, false);
  assert.doesNotMatch(JSON.stringify(result), /server|password|requestBody/i);
});

test('profile trend coverage reports the active audit retention window', () => {
  const state = { version: 1, revision: 1, profiles: [
    makeProfile('recent-imports', 'Recent imports', { bucket: 'day', periods: 3 }, now - 1_000),
  ] };
  const audit = { version: 1, sequence: 1, entries: [
    { id: 1, at: '2026-12-15T01:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 200, outcome: 'success' },
  ] };
  const result = auditTrendProfileStatistics(state, audit, now, 86_400_000);
  assert.equal(result.statistics[0].coverage.retentionDays, 1);
  assert.equal(result.statistics[0].partial, true);
  assert.equal(result.statistics[0].dailyTrend.partial, true);
  assert.equal(result.auditRetainedEntries, 0);
});

test('trend profile statistics mark sequence gaps and malformed audit evidence partial', () => {
  const state = { version: 1, revision: 1, profiles: [
    makeProfile('all-current', 'Current audit', { bucket: 'day', periods: 1 }, now - 1_000),
  ] };
  const audit = { version: 1, sequence: 5, entries: [
    { id: 1, at: '2026-12-16T08:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 200, outcome: 'success' },
    { id: 3, at: '2026-12-16T09:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 500, outcome: 'failed' },
    { id: 5, at: '2026-12-16T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 500, outcome: 'failed', body: 'SENSITIVE' },
  ] };

  const result = auditTrendProfileStatistics(state, audit, now);
  assert.equal(result.statistics[0].matchingEntries, 2);
  assert.equal(result.statistics[0].partial, true);
  assert.equal(result.statistics[0].coverage.truncated, true);
  assert.ok(result.statistics[0].coverage.sequenceGapCount > 0);
  assert.deepEqual(result.statistics[0].lastMatch,
    { id: 3, at: '2026-12-16T09:00:00.000Z', action: 'POST /api/nodes/delete', status: 500, outcome: 'failed' });
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE/);
});

test('trend profile statistics expose filtered UTC daily buckets and crop them consistently', () => {
  const state = { version: 1, revision: 1, profiles: [
    makeProfile('rejected-imports', 'Rejected imports', { bucket: 'hour', periods: 1,
      action: 'POST /api/nodes/import', outcome: 'rejected' }, now - 1_000),
  ] };
  const audit = { version: 1, sequence: 3, entries: [
    { id: 1, at: '2026-12-10T09:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 400, outcome: 'rejected' },
    { id: 2, at: '2026-12-12T09:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 200, outcome: 'success' },
    { id: 3, at: '2026-12-16T09:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 422, outcome: 'rejected' },
  ] };

  const result = auditTrendProfileStatistics(state, audit, now);
  const trend = result.statistics[0].dailyTrend;
  assert.equal(trend.window.bucket, 'day');
  assert.equal(trend.window.periods, 7);
  assert.equal(trend.series.length, 7);
  assert.equal(trend.totals.total, 2);
  assert.deepEqual(trend.series.filter(row => row.total > 0).map(row => [row.period, row.total]), [
    ['2026-12-10', 1], ['2026-12-16', 1],
  ]);
  assert.equal(trend.series.every(row => typeof row.partial === 'boolean'), true);

  const recent = limitAuditTrendProfileStatisticsDays(result, 3).statistics[0].dailyTrend;
  assert.equal(recent.window.periods, 3);
  assert.equal(recent.window.from, '2026-12-14T00:00:00.000Z');
  assert.equal(recent.window.through, '2026-12-16T23:59:59.999Z');
  assert.equal(recent.series.length, 3);
  assert.equal(recent.totals.total, 1);
  assert.equal(recent.coverage.matchedEntries, 1);
  assert.throws(() => limitAuditTrendProfileStatisticsDays(result, 0), /窗口无效/);
});

test('trend profile statistics day query is strict and defaults to retention maximum', () => {
  assert.equal(parseAuditTrendProfileStatisticsDays(new URLSearchParams()), 7);
  assert.equal(parseAuditTrendProfileStatisticsDays(new URLSearchParams('days=2')), 2);
  for (const value of ['days=0', 'days=8', 'days=01', 'days=1&days=2', 'unexpected=1']) {
    assert.throws(() => parseAuditTrendProfileStatisticsDays(new URLSearchParams(value)));
  }
});

test('trend profile statistics query validates a bounded failure-rate direction filter', () => {
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams()), { days: 7, trendFilter: null,
    trendMetric: null, trendMethod: 'endpoints', anomalyDirection: null, anomalyOutcome: 'failed',
    anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5, minAnomalies: null, minCompleteDays: null, dailyRate: null,
    profileIds: null, minMatchingEntries: null, maxMatchingEntries: null, minSuccessEntries: null,
    minRejectedEntries: null, minFailedEntries: null, minFailureRatePercentage: null, statusClass: null, minStatusEntries: null, partial: null,
    sortBy: null, order: null, offset: 0, limit: 32, format: null, view: null });
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'days=3&trendDirection=rising&thresholdPercentagePoints=25')),
  { days: 3, trendFilter: { direction: 'rising', thresholdPercentagePoints: 25 },
    trendMetric: null, trendMethod: 'endpoints', anomalyDirection: null, anomalyOutcome: 'failed',
    anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5, minAnomalies: null, minCompleteDays: null, dailyRate: null,
    profileIds: null, minMatchingEntries: null, maxMatchingEntries: null, minSuccessEntries: null,
    minRejectedEntries: null, minFailedEntries: null, minFailureRatePercentage: null, statusClass: null, minStatusEntries: null, partial: null,
    sortBy: null, order: null, offset: 0, limit: 32, format: null, view: null });
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('trendDirection=unknown')),
    { days: 7, trendFilter: { direction: 'unknown', thresholdPercentagePoints: 0 },
      trendMetric: null, trendMethod: 'endpoints', anomalyDirection: null, anomalyOutcome: 'failed',
      anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5, minAnomalies: null, minCompleteDays: null, dailyRate: null,
      profileIds: null, minMatchingEntries: null, maxMatchingEntries: null, minSuccessEntries: null,
      minRejectedEntries: null, minFailedEntries: null, minFailureRatePercentage: null, statusClass: null, minStatusEntries: null, partial: null,
      sortBy: null, order: null, offset: 0, limit: 32, format: null, view: null });
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'profileId=profile_a&profileId=profile-b&minMatchingEntries=0&partial=partial&format=ndjson&trendDirection=falling&thresholdPercentagePoints=10')),
  { days: 7, trendFilter: { direction: 'falling', thresholdPercentagePoints: 10 },
    trendMetric: null, trendMethod: 'endpoints', anomalyDirection: null, anomalyOutcome: 'failed',
    anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5, minAnomalies: null, minCompleteDays: null, dailyRate: null,
    profileIds: ['profile_a', 'profile-b'], minMatchingEntries: 0, maxMatchingEntries: null,
    minSuccessEntries: null, minRejectedEntries: null, minFailedEntries: null, statusClass: null, minStatusEntries: null,
    minFailureRatePercentage: null,
    partial: 'partial', sortBy: null, order: null, offset: 0, limit: 32, format: 'ndjson', view: null });
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('trendMetric=success&format=csv&view=summary')),
    { days: 7, trendFilter: null, trendMetric: 'success', trendMethod: 'endpoints', anomalyDirection: null,
      anomalyOutcome: 'failed', anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5, minAnomalies: null,
      minCompleteDays: null, dailyRate: null, profileIds: null, minMatchingEntries: null,
      maxMatchingEntries: null, minSuccessEntries: null, minRejectedEntries: null, minFailedEntries: null,
      minFailureRatePercentage: null, statusClass: null, minStatusEntries: null, partial: null, sortBy: null, order: null, offset: 0, limit: 32,
      format: 'csv', view: 'summary' });
  assert.equal(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('format=ndjson&view=changes')).view, 'changes');
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('trendMetric=failed&trendMethod=split-average')),
    { days: 7, trendFilter: null, trendMetric: 'failed', trendMethod: 'split-average', anomalyDirection: null,
      anomalyOutcome: 'failed', anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5, minAnomalies: null, profileIds: null,
      minCompleteDays: null, dailyRate: null,
      minMatchingEntries: null, maxMatchingEntries: null, minSuccessEntries: null, minRejectedEntries: null,
      minFailedEntries: null, statusClass: null, minStatusEntries: null, partial: null, sortBy: null, order: null,
      minFailureRatePercentage: null,
      offset: 0, limit: 32, format: null, view: null });
  assert.equal(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('minMatchingEntries=200&partial=complete&format=csv'))
    .minMatchingEntries, 200);
  assert.equal(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('anomalyDirection=spike&minAnomalies=3'))
    .minAnomalies, 3);
  assert.equal(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('days=4&minCompleteDays=0')).minCompleteDays, 0);
  assert.equal(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('days=4&minCompleteDays=4')).minCompleteDays, 4);
  assert.deepEqual(parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'days=4&dailyRateOutcome=failed&dailyRateMinPercentage=50&dailyRateMinDays=2')).dailyRate,
  { outcome: 'failed', minimumPercentage: 50, minimumDays: 2 });
  for (const value of ['trendDirection=up', 'thresholdPercentagePoints=1', 'trendDirection=stable&thresholdPercentagePoints=101',
    'trendDirection=rising&trendDirection=falling', 'days=2&days=3', 'raw=1',
    'profileId=', 'profileId=bad%20id', 'profileId=profile-a&profileId=profile-a',
    'minMatchingEntries=-1', 'minMatchingEntries=201', 'minMatchingEntries=01',
    'minFailureRatePercentage=-1', 'minFailureRatePercentage=101', 'minFailureRatePercentage=01',
    'minReliabilityScore=-1', 'minReliabilityScore=101', 'minReliabilityScore=01',
    'maxMatchingEntries=2&minMatchingEntries=3', 'minFailedEntries=201', 'minStatusEntries=1',
    'statusClass=6xx', 'statusClass=4xx&minStatusEntries=201', 'order=desc', 'sortBy=unknown',
    'offset=33', 'limit=0',
    'partial=unknown', 'format=xml', 'format=json&format=csv', 'trendMetric=timeout', 'trendMethod=invalid',
    'anomalyDirection=rise', 'anomalyOutcome=unexpected', 'anomalyThresholdPercentagePoints=0',
    'anomalyThresholdPercentagePoints=101', 'anomalyMinEntries=0', 'anomalyMinEntries=201',
    'anomalyOutcome=success', 'anomalyMinEntries=2', 'anomalyDirection=spike&anomalyDirection=drop',
    'minAnomalies=1', 'anomalyDirection=any&minAnomalies=0', 'anomalyDirection=any&minAnomalies=7',
    'minCompleteDays=-1', 'minCompleteDays=01', 'minCompleteDays=8', 'days=3&minCompleteDays=4',
    'dailyRateOutcome=failed', 'dailyRateMinPercentage=20', 'dailyRateMinDays=1',
    'dailyRateOutcome=unknown&dailyRateMinPercentage=20&dailyRateMinDays=1',
    'dailyRateOutcome=failed&dailyRateMinPercentage=101&dailyRateMinDays=1',
    'dailyRateOutcome=failed&dailyRateMinPercentage=20&dailyRateMinDays=0',
    'days=2&dailyRateOutcome=failed&dailyRateMinPercentage=20&dailyRateMinDays=3',
    'dailyRateOutcome=failed&dailyRateOutcome=success&dailyRateMinPercentage=20&dailyRateMinDays=1',
    'trendMethod=endpoints&trendMethod=split-average', 'view=summary', 'view=changes', 'format=csv&view=compact']) {
    assert.throws(() => parseAuditTrendProfileStatisticsQuery(new URLSearchParams(value)));
  }
  const maximumProfileIds = new URLSearchParams(Array.from({ length: 32 }, (_value, index) => ['profileId', `profile-${index}`]));
  assert.equal(parseAuditTrendProfileStatisticsQuery(maximumProfileIds).profileIds?.length, 32);
  maximumProfileIds.append('profileId', 'profile-extra');
  assert.throws(() => parseAuditTrendProfileStatisticsQuery(maximumProfileIds));
});

test('trend profile statistics selection combines count, HTTP-class, completeness and stable page filters', () => {
  const profiles = [
    { id: 'beta', name: 'Beta', matchingEntries: 4, partial: false,
      byOutcome: { success: 1, rejected: 2, failed: 1 }, byStatus: [{ key: '422', count: 2 }, { key: '503', count: 2 }],
      anomalies: [{ direction: 'spike' as const }, { direction: 'drop' as const }],
      dailyTrend: { series: [{ partial: false }, { partial: true }, { partial: false }] } },
    { id: 'alpha', name: 'Alpha', matchingEntries: 4, partial: true,
      byOutcome: { success: 0, rejected: 1, failed: 3 }, byStatus: [{ key: '503', count: 3 }],
      anomalies: [{ direction: 'drop' as const }], dailyTrend: { series: [{ partial: false }, { partial: true }] } },
    { id: 'quiet', name: 'Quiet', matchingEntries: 0, partial: false,
      byOutcome: { success: 0, rejected: 0, failed: 0 }, byStatus: [], anomalies: [],
      dailyTrend: { series: [{ partial: false }, { partial: false }, { partial: false }] } },
  ];
  const query = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'minMatchingEntries=2&maxMatchingEntries=4&minFailedEntries=1&statusClass=5xx&minStatusEntries=2&sortBy=failed&order=desc&limit=1'));
  const selected = selectAuditTrendProfileStatistics(profiles, query);
  assert.equal(selected.total, 2);
  assert.equal(selected.offset, 0);
  assert.equal(selected.nextOffset, 1);
  assert.deepEqual(selected.statistics.map(profile => profile.id), ['alpha']);
  const next = selectAuditTrendProfileStatistics(profiles, { ...query, offset: 1 });
  assert.deepEqual(next.statistics.map(profile => profile.id), ['beta']);
  const completeOnly = selectAuditTrendProfileStatistics(profiles,
    parseAuditTrendProfileStatisticsQuery(new URLSearchParams('partial=complete&minSuccessEntries=1')));
  assert.deepEqual(completeOnly.statistics.map(profile => profile.id), ['beta']);
  const failureRateQuery = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'minFailureRatePercentage=50&sortBy=failureRate&order=desc'));
  const rates = selectAuditTrendProfileStatistics(profiles, failureRateQuery);
  assert.deepEqual(rates.statistics.map(profile => profile.id), ['alpha']);
  assert.equal(selectAuditTrendProfileStatistics(profiles,
    { ...failureRateQuery, minFailureRatePercentage: 100 }).total, 0);
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles,
    { ...failureRateQuery, minFailureRatePercentage: null }).statistics.map(profile => profile.id), ['alpha', 'beta', 'quiet']);
  const spikeQuery = parseAuditTrendProfileStatisticsQuery(new URLSearchParams('anomalyDirection=spike'));
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, spikeQuery).statistics.map(profile => profile.id), ['beta']);
  const repeatedAnomalyQuery = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'anomalyDirection=any&minAnomalies=2&limit=1'));
  const repeatedAnomalies = selectAuditTrendProfileStatistics(profiles, repeatedAnomalyQuery);
  assert.equal(repeatedAnomalies.total, 1);
  assert.equal(repeatedAnomalies.nextOffset, null);
  assert.deepEqual(repeatedAnomalies.statistics.map(profile => profile.id), ['beta']);
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles,
    { ...spikeQuery, minAnomalies: 2 }).statistics.map(profile => profile.id), []);
  const coverageQuery = parseAuditTrendProfileStatisticsQuery(new URLSearchParams('days=3&minCompleteDays=2'));
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, coverageQuery).statistics.map(profile => profile.id), ['beta', 'quiet']);
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles,
    { ...coverageQuery, minCompleteDays: 0 }).statistics.map(profile => profile.id), ['beta', 'alpha', 'quiet']);
  assert.throws(() => selectAuditTrendProfileStatistics(profiles, { ...coverageQuery, minCompleteDays: 4 }), /完整覆盖日/);
});

test('reliability score filtering and sorting exclude profiles without a complete sample', () => {
  const profiles = [
    { id: 'high', name: 'High', matchingEntries: 30, partial: false, byOutcome: { success: 28, rejected: 1, failed: 1 },
      byStatus: [], reliabilityScore: { score: 96.5, sampleEntries: 20, completeDays: 4, confidence: 'medium',
        reason: null, from: '2026-12-10', through: '2026-12-14' } },
    { id: 'low', name: 'Low', matchingEntries: 20, partial: false, byOutcome: { success: 5, rejected: 5, failed: 10 },
      byStatus: [], reliabilityScore: { score: 50, sampleEntries: 20, completeDays: 4, confidence: 'medium',
        reason: null, from: '2026-12-10', through: '2026-12-14' } },
    { id: 'unknown', name: 'Unknown', matchingEntries: 8, partial: true, byOutcome: { success: 8, rejected: 0, failed: 0 },
      byStatus: [], reliabilityScore: { score: null, sampleEntries: 8, completeDays: 2, confidence: 'insufficient',
        reason: 'insufficient_complete_days', from: '2026-12-10', through: '2026-12-11' } },
  ];
  const query = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'minReliabilityScore=80&sortBy=reliabilityScore&order=desc'));
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, query).statistics.map(profile => profile.id), ['high']);
  const allScores = selectAuditTrendProfileStatistics(profiles,
    parseAuditTrendProfileStatisticsQuery(new URLSearchParams('sortBy=reliabilityScore&order=asc')));
  assert.deepEqual(allScores.statistics.map(profile => profile.id), ['low', 'high', 'unknown']);
  assert.equal(parseAuditTrendProfileStatisticsQuery(new URLSearchParams('minReliabilityScore=0')).minReliabilityScore, 0);
});

test('profile reliability scores use only ended complete UTC days and disclose sample confidence', () => {
  const scoreNow = Date.parse('2026-12-17T12:00:00.000Z');
  const state = updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'reliability',
    name: 'Reliability', query: { bucket: 'day', periods: 7 } }, scoreNow - 1000)!.state;
  const rows: Array<{ id: number; at: string; actor: 'admin'; action: string; status: number; outcome: string }> = [];
  let id = 1;
  for (const [day, statuses] of [
    ['2026-12-14', [200, 200, 200, 403]],
    ['2026-12-15', [200, 200, 200, 500]],
    ['2026-12-16', [200, 200, 200, 200]],
  ] as Array<[string, number[]]>) for (const status of statuses) {
    rows.push({ id: id++, at: `${day}T12:00:00.000Z`, actor: 'admin', action: 'POST /api/nodes/import', status,
      outcome: status < 400 ? 'success' : status < 500 ? 'rejected' : 'failed' });
  }
  const computed = auditTrendProfileStatistics(state, { version: 1, sequence: rows.length, entries: rows }, scoreNow);
  const scored = limitAuditTrendProfileStatisticsDays(computed, 7, null, null, 'endpoints', null, scoreNow).statistics[0];
  assert.deepEqual(scored.reliabilityScore, { score: 83.33, sampleEntries: 12, completeDays: 6,
    confidence: 'medium', reason: null, from: '2026-12-11', through: '2026-12-16' });
  assert.equal(selectAuditTrendProfileStatistics([scored],
    parseAuditTrendProfileStatisticsQuery(new URLSearchParams('minReliabilityScore=84')), scoreNow).total, 0);

  const young = limitAuditTrendProfileStatisticsDays(auditTrendProfileStatistics(state, { version: 1, sequence: 1,
    entries: [{ id: 1, at: '2026-12-17T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import',
      status: 200, outcome: 'success' }] }, scoreNow), 7, null, null, 'endpoints', null, scoreNow).statistics[0];
  assert.equal(young.reliabilityScore.score, null);
  assert.equal(young.reliabilityScore.reason, 'no_samples');
});

test('daily outcome-rate selection counts only complete sampled days and applies exact percentage bounds', () => {
  const asOf = Date.parse('2026-12-16T12:00:00.000Z');
  const profiles = [
    { id: 'enough', name: 'Enough', matchingEntries: 6, partial: false,
      byOutcome: { success: 3, rejected: 0, failed: 3 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-12-13', partial: false, total: 2, byOutcome: { success: 1, rejected: 0, failed: 1 } },
        { period: '2026-12-14', partial: true, total: 100, byOutcome: { success: 0, rejected: 0, failed: 100 } },
        { period: '2026-12-15', partial: false, total: 4, byOutcome: { success: 2, rejected: 0, failed: 2 } },
      ] } },
    { id: 'one-day', name: 'One day', matchingEntries: 4, partial: false,
      byOutcome: { success: 2, rejected: 0, failed: 2 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-12-13', partial: false, total: 2, byOutcome: { success: 1, rejected: 0, failed: 1 } },
        { period: '2026-12-14', partial: true, total: 20, byOutcome: { success: 0, rejected: 0, failed: 20 } },
        { period: '2026-12-15', partial: false, total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } },
      ] } },
    { id: 'empty', name: 'Empty', matchingEntries: 0, partial: false,
      byOutcome: { success: 0, rejected: 0, failed: 0 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-12-13', partial: false, total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } },
        { period: '2026-12-14', partial: false, total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } },
        { period: '2026-12-15', partial: false, total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } },
      ] } },
    { id: 'third', name: 'Third', matchingEntries: 3, partial: false,
      byOutcome: { success: 2, rejected: 0, failed: 1 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-12-15', partial: false, total: 3, byOutcome: { success: 2, rejected: 0, failed: 1 } },
      ] } },
    { id: 'current-day', name: 'Current day', matchingEntries: 1, partial: false,
      byOutcome: { success: 0, rejected: 0, failed: 1 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-12-16', partial: false, total: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } },
      ] } },
    { id: 'invalid-day', name: 'Invalid day', matchingEntries: 1, partial: false,
      byOutcome: { success: 0, rejected: 0, failed: 1 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-02-30', partial: false, total: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } },
        { partial: false, total: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } },
      ] } },
    { id: 'mismatched-through', name: 'Mismatched through', matchingEntries: 1, partial: false,
      byOutcome: { success: 0, rejected: 0, failed: 1 }, byStatus: [], dailyTrend: { series: [
        { period: '2026-12-15', through: '2026-12-15T12:00:00.000Z', partial: false, total: 1,
          byOutcome: { success: 0, rejected: 0, failed: 1 } },
      ] } },
  ];
  const twoDays = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'days=3&dailyRateOutcome=failed&dailyRateMinPercentage=50&dailyRateMinDays=2&sortBy=name&order=asc'));
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, twoDays, asOf).statistics.map(profile => profile.id), ['enough']);
  const exactBoundary = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'days=3&dailyRateOutcome=success&dailyRateMinPercentage=50&dailyRateMinDays=1'));
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, exactBoundary, asOf).statistics.map(profile => profile.id),
    ['enough', 'one-day', 'third']);
  const zeroThreshold = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'days=3&dailyRateOutcome=failed&dailyRateMinPercentage=0&dailyRateMinDays=1'));
  const selected = selectAuditTrendProfileStatistics(profiles, zeroThreshold, asOf);
  assert.deepEqual(selected.statistics.map(profile => profile.id), ['enough', 'one-day', 'third']);
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, { ...zeroThreshold, offset: 0, limit: 1 }, asOf), {
    statistics: [profiles[0]], total: 3, offset: 0, limit: 1, nextOffset: 1,
  });
  const belowExactBoundary = parseAuditTrendProfileStatisticsQuery(new URLSearchParams(
    'days=3&dailyRateOutcome=failed&dailyRateMinPercentage=34&dailyRateMinDays=1'));
  assert.deepEqual(selectAuditTrendProfileStatistics(profiles, belowExactBoundary, asOf).statistics.map(profile => profile.id), ['enough', 'one-day']);
  assert.throws(() => selectAuditTrendProfileStatistics(profiles, { ...twoDays, dailyRate: { outcome: 'failed',
    minimumPercentage: 50, minimumDays: 4 } }), /日结果率筛选无效/);
});

test('batch statistics query strictly bounds profile selection and export formats', () => {
  assert.deepEqual(parseAuditTrendProfileBatchStatisticsQuery(new URLSearchParams()),
    { days: 7, profileIds: null, format: null, view: null });
  assert.deepEqual(parseAuditTrendProfileBatchStatisticsQuery(new URLSearchParams(
    'days=3&profileId=profile_a&profileId=profile-b&format=ndjson')),
  { days: 3, profileIds: ['profile_a', 'profile-b'], format: 'ndjson', view: null });
  assert.deepEqual(parseAuditTrendProfileBatchStatisticsQuery(new URLSearchParams('format=csv&view=summary')),
    { days: 7, profileIds: null, format: 'csv', view: 'summary' });
  for (const value of ['days=0', 'days=8', 'format=xml', 'profileId=', 'profileId=a&profileId=a', 'raw=1',
    'view=summary', 'format=csv&view=compact', 'format=csv&view=summary&view=daily']) {
    assert.throws(() => parseAuditTrendProfileBatchStatisticsQuery(new URLSearchParams(value)));
  }
  const maximumProfileIds = new URLSearchParams(Array.from({ length: 32 }, (_value, index) => ['profileId', `profile-${index}`]));
  assert.equal(parseAuditTrendProfileBatchStatisticsQuery(maximumProfileIds).profileIds?.length, 32);
  maximumProfileIds.append('profileId', 'profile-extra');
  assert.throws(() => parseAuditTrendProfileBatchStatisticsQuery(maximumProfileIds));
});

test('failure-rate evaluation requires complete sampled endpoints and classifies threshold changes', () => {
  const rows = [
    { period: '2026-12-15', total: 10, byOutcome: { success: 10, rejected: 0, failed: 0 }, byStatus: [], byAction: [],
      from: '2026-12-15T00:00:00.000Z', through: '2026-12-15T23:59:59.999Z', partial: false },
    { period: '2026-12-16', total: 10, byOutcome: { success: 0, rejected: 0, failed: 10 }, byStatus: [], byAction: [],
      from: '2026-12-16T00:00:00.000Z', through: '2026-12-16T23:59:59.999Z', partial: false },
  ];
  const dailyTrend = { window: { bucket: 'day' as const, periods: 2, from: rows[0].from, through: rows[1].through, timezone: 'UTC' as const },
    series: rows, totals: { total: 20, byOutcome: { success: 10, rejected: 0, failed: 10 }, byStatus: [], byAction: [] },
    partial: false, coverage: {} as ReturnType<typeof auditTrendProfileStatistics>['statistics'][number]['dailyTrend']['coverage'] };
  const rising = evaluateAuditTrendProfileDailyTrend(dailyTrend, 10);
  assert.deepEqual({ direction: rising.direction, change: rising.changePercentagePoints, from: rising.from, through: rising.through,
    reason: rising.reason, completeBuckets: rising.completeBuckets },
  { direction: 'rising', change: 100, from: '2026-12-15', through: '2026-12-16', reason: null, completeBuckets: 2 });
  assert.equal(evaluateAuditTrendProfileDailyTrend(dailyTrend, 100).direction, 'stable');
  const successDecline = evaluateAuditTrendProfileDailyTrend(dailyTrend, 0, 'success');
  assert.equal(successDecline.direction, 'falling');
  assert.equal(successDecline.outcome, 'success');
  assert.equal(successDecline.firstRatePercentage, 100);
  assert.equal(successDecline.lastRatePercentage, 0);
  assert.equal(successDecline.firstFailureRatePercentage, 0);
  assert.equal(successDecline.lastFailureRatePercentage, 100);
  const incomplete = evaluateAuditTrendProfileDailyTrend({ ...dailyTrend,
    series: [{ ...rows[0], partial: true }, rows[1]] }, 0);
  assert.equal(incomplete.direction, 'unknown');
  assert.equal(incomplete.reason, 'incomplete_bucket');
  const empty = evaluateAuditTrendProfileDailyTrend({ ...dailyTrend,
    series: rows.map(row => ({ ...row, total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } })) }, 0);
  assert.equal(empty.reason, 'no_samples');
  const zeroEndpoint = evaluateAuditTrendProfileDailyTrend({ ...dailyTrend,
    series: [{ ...rows[0], total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } }, rows[1]] }, 0);
  assert.equal(zeroEndpoint.reason, 'zero_denominator');
  assert.throws(() => evaluateAuditTrendProfileDailyTrend(dailyTrend, 101));
});

test('split-average trend compares sample-weighted halves and tolerates empty endpoint days', () => {
  const splitRows = [
    { period: '2026-12-13', total: 10, byOutcome: { success: 10, rejected: 0, failed: 0 },
      byStatus: [], byAction: [], from: '2026-12-13T00:00:00.000Z', through: '2026-12-13T23:59:59.999Z', partial: false },
    { period: '2026-12-14', total: 90, byOutcome: { success: 0, rejected: 0, failed: 90 }, byStatus: [], byAction: [],
      from: '2026-12-14T00:00:00.000Z', through: '2026-12-14T23:59:59.999Z', partial: false },
    { period: '2026-12-15', total: 90, byOutcome: { success: 90, rejected: 0, failed: 0 }, byStatus: [], byAction: [],
      from: '2026-12-15T00:00:00.000Z', through: '2026-12-15T23:59:59.999Z', partial: false },
    { period: '2026-12-16', total: 10, byOutcome: { success: 0, rejected: 0, failed: 10 }, byStatus: [], byAction: [],
      from: '2026-12-16T00:00:00.000Z', through: '2026-12-16T23:59:59.999Z', partial: false },
  ];
  const trend = { window: { bucket: 'day' as const, periods: 4, from: splitRows[0].from,
    through: splitRows.at(-1)!.through, timezone: 'UTC' as const }, series: splitRows,
    totals: { total: 200, byOutcome: { success: 100, rejected: 0, failed: 100 }, byStatus: [], byAction: [] },
    partial: false, coverage: {} as ReturnType<typeof auditTrendProfileStatistics>['statistics'][number]['dailyTrend']['coverage'] };
  const endpoints = evaluateAuditTrendProfileDailyTrend(trend, 0);
  const splitAverage = evaluateAuditTrendProfileDailyTrend(trend, 0, 'failed', 'split-average');
  assert.equal(endpoints.changePercentagePoints, 100);
  assert.equal(splitAverage.method, 'split-average');
  assert.equal(splitAverage.baselineRatePercentage, 90);
  assert.equal(splitAverage.comparisonRatePercentage, 10);
  assert.equal(splitAverage.changePercentagePoints, -80);
  assert.equal(splitAverage.direction, 'falling');

  const emptyEndpoints = { ...trend, totals: { ...trend.totals, total: 180,
    byOutcome: { success: 90, rejected: 0, failed: 90 } }, series: [
      { ...splitRows[0], total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } }, splitRows[1], splitRows[2],
      { ...splitRows[3], total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } },
    ] };
  assert.equal(evaluateAuditTrendProfileDailyTrend(emptyEndpoints, 0).reason, 'zero_denominator');
  const splitWithEmptyEndpoints = evaluateAuditTrendProfileDailyTrend(emptyEndpoints, 0, 'failed', 'split-average');
  assert.equal(splitWithEmptyEndpoints.direction, 'falling');
  assert.equal(splitWithEmptyEndpoints.firstRatePercentage, null);
  assert.equal(splitWithEmptyEndpoints.lastRatePercentage, null);
});

test('statistics day limiting applies direction filter and returns per-profile evaluation', () => {
  let nextId = 1;
  const entries: Array<{ id: number; at: string; actor: 'admin'; action: string; status: number; outcome: string }> = [];
  const actions = ['POST /api/settings', 'POST /api/restore', 'POST /api/nodes/import', 'POST /api/nodes/delete'];
  const profiles = actions.map((action, index) => makeProfile(`trend-${index}`, `Trend ${index}`, {
    bucket: 'day', periods: 1, action, ...(index === 3 ? { outcome: 'rejected' } : {}),
  }, now));
  for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
    for (let profileIndex = 0; profileIndex < 3; profileIndex++) {
      const action = actions[profileIndex];
      const failed = profileIndex === 0 ? dayIndex === 6 : profileIndex === 1 ? dayIndex === 0 : true;
      const status = failed ? 500 : 200;
      const at = Date.parse(`2026-12-${String(10 + dayIndex).padStart(2, '0')}T09:00:00.000Z`);
      entries.push({ id: nextId++, at: new Date(at).toISOString(), actor: 'admin', action, status,
        outcome: failed ? 'failed' : 'success' });
    }
  }
  const stored = { version: 1, revision: profiles.length, profiles };
  const audit = { version: 1, sequence: entries.length, entries };
  const statistics = auditTrendProfileStatistics(stored, audit, now);
  const rising = limitAuditTrendProfileStatisticsDays(statistics, 7, { direction: 'rising', thresholdPercentagePoints: 20 });
  assert.deepEqual(rising.statistics.map(profile => profile.id), ['trend-0']);
  assert.equal(rising.statistics[0].trendEvaluation?.changePercentagePoints, 100);
  assert.equal(rising.statistics[0].trendEvaluation?.direction, 'rising');
  const unknown = limitAuditTrendProfileStatisticsDays(statistics, 7, { direction: 'unknown', thresholdPercentagePoints: 0 });
  assert.deepEqual(unknown.statistics.map(profile => profile.id), ['trend-3']);
  assert.equal(unknown.statistics[0].trendEvaluation?.reason, 'no_samples');
  assert.equal(limitAuditTrendProfileStatisticsDays(statistics, 2, { direction: 'rising', thresholdPercentagePoints: 100 }).statistics.length, 0);
  const successMetric = limitAuditTrendProfileStatisticsDays(statistics, 7, null, 'success');
  assert.equal(successMetric.statistics.length, 4);
  assert.equal(successMetric.statistics[0].trendEvaluation?.outcome, 'success');
  assert.equal(successMetric.statistics[0].trendEvaluation?.direction, 'falling');
});

test('adjacent-day anomaly analysis requires complete full-day evidence and enough samples', () => {
  const state = updateAuditTrendProfiles(null, create({ query: { bucket: 'day', periods: 7 } }), now)!.state;
  const base = auditTrendProfileStatistics(state, { version: 1, sequence: 0, entries: [] }, now);
  const row = (day: number, failed: number, total = 10, partial = false) => {
    const period = `2026-12-${String(day).padStart(2, '0')}`;
    return { period, from: `${period}T00:00:00.000Z`, through: `${period}T23:59:59.999Z`, total,
      byOutcome: { success: total - failed, rejected: 0, failed }, byStatus: [], byAction: [], partial };
  };
  const analyze = (series: ReturnType<typeof row>[], options = { direction: 'any' as const, outcome: 'failed' as const,
    thresholdPercentagePoints: 50, minEntries: 5 }) => limitAuditTrendProfileStatisticsDays({ ...base,
    statistics: base.statistics.map(profile => ({ ...profile, dailyTrend: { ...profile.dailyTrend,
      window: { ...profile.dailyTrend.window, periods: series.length, from: series[0].from,
        through: series.at(-1)!.through }, series } })) }, series.length, null, null, 'endpoints', options, now);

  const evaluated = analyze([row(12, 0), row(13, 10), row(14, 0), row(15, 0), row(16, 10)]);
  assert.deepEqual(evaluated.statistics[0].anomalies?.map(anomaly => [anomaly.previousPeriod, anomaly.currentPeriod,
    anomaly.direction, anomaly.changePercentagePoints]), [
    ['2026-12-12', '2026-12-13', 'spike', 100], ['2026-12-13', '2026-12-14', 'drop', -100],
  ]);
  assert.deepEqual(evaluated.statistics[0].anomalyAssessment, { direction: 'any', outcome: 'failed',
    thresholdPercentagePoints: 50, minEntries: 5, evaluatedPairs: 3,
    skippedPairs: { missingDay: 0, incompleteEvidence: 1, insufficientSamples: 0 } });
  assert.equal(analyze([row(12, 0), row(13, 10)], { direction: 'spike', outcome: 'failed',
    thresholdPercentagePoints: 50, minEntries: 5 }).statistics[0].anomalies?.length, 1);

  const incomplete = analyze([row(12, 0, 10, true), row(13, 10)]).statistics[0];
  assert.deepEqual(incomplete.anomalies, []);
  assert.equal(incomplete.anomalyAssessment?.skippedPairs.incompleteEvidence, 1);
  const missing = analyze([row(12, 0), row(14, 10)]).statistics[0];
  assert.equal(missing.anomalies?.length, 0);
  assert.equal(missing.anomalyAssessment?.skippedPairs.missingDay, 1);
  const insufficient = analyze([row(12, 0, 4), row(13, 4)]).statistics[0];
  assert.equal(insufficient.anomalies?.length, 0);
  assert.equal(insufficient.anomalyAssessment?.skippedPairs.insufficientSamples, 1);
});

test('batch statistics unions overlapping profile filters without double-counting audit entries', () => {
  let state: any = null;
  state = updateAuditTrendProfiles(state, { action: 'create', expectedStateRevision: 0, id: 'node-ops', name: 'Node operations',
    query: { bucket: 'day', periods: 2, actionPrefix: 'POST /api/nodes' } }, now)!.state;
  state = updateAuditTrendProfiles(state, { action: 'create', expectedStateRevision: 1, id: 'imports', name: 'Imports',
    query: { bucket: 'day', periods: 2, action: 'POST /api/nodes/import' } }, now)!.state;
  const audit = { version: 1, sequence: 3, entries: [
    { id: 1, at: '2026-12-15T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 200, outcome: 'success' },
    { id: 2, at: '2026-12-16T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 422, outcome: 'rejected' },
    { id: 3, at: '2026-12-16T11:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 503, outcome: 'failed' },
  ] };
  const result = auditTrendProfileBatchStatistics(state, audit,
    { days: 2, profileIds: ['node-ops', 'imports', 'missing'], format: null }, now);
  assert.equal(result.semantics, 'distinct_audit_entry_union');
  assert.equal(result.selection.profileCount, 2);
  assert.deepEqual(result.selection.missingProfileIds, ['missing']);
  assert.equal(result.totals.total, 3);
  assert.deepEqual(result.totals.byOutcome, { success: 1, rejected: 1, failed: 1 });
  assert.equal(result.series.length, 2);
  assert.equal(result.series.reduce((total, row) => total + row.total, 0), 3);
  assert.equal(result.coverage.matchedEntries, 3);
});

test('trend profile v1 bundles export canonical JSON, NDJSON and CSV and round-trip imports', () => {
  const buildState = (ids: string[]) => {
    let state: any = null;
    for (const id of ids) {
      const revision = state?.revision ?? 0;
      state = updateAuditTrendProfiles(state, { action: 'create', expectedStateRevision: revision, id,
        name: `Profile ${id}`, query: { bucket: 'day', periods: 2, outcomes: ['failed', 'rejected'] } }, now)!.state;
    }
    return state;
  };
  const first = buildState(['z-last', 'a-first']);
  const second = buildState(['a-first', 'z-last']);
  const json = auditTrendProfileBundleExport(first, 'json', now);
  const sameJson = auditTrendProfileBundleExport(second, 'json', now);
  const ndjson = auditTrendProfileBundleExport(first, 'ndjson', now);
  const sameNdjson = auditTrendProfileBundleExport(second, 'ndjson', now);
  const csv = auditTrendProfileBundleExport(first, 'csv', now);
  const sameCsv = auditTrendProfileBundleExport(second, 'csv', now);
  assert.equal(json.text, sameJson.text);
  assert.equal(ndjson.text, sameNdjson.text);
  assert.equal(csv.text, sameCsv.text);
  assert.equal(json.filename, 'subhub-audit-trend-profiles.json');
  assert.equal(ndjson.contentType, 'application/x-ndjson; charset=utf-8');
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  assert.equal(json.selectedCount, 2);
  assert.equal(ndjson.text.trimEnd().split('\n').length, 3);
  assert.ok(csv.text.startsWith('\uFEFFid,name,query_json\r\n'));
  assert.doesNotMatch(json.text, /revision|createdAt|updatedAt|generatedAt|matchingEntries/);
  const bundle = parseAuditTrendProfileBundle(json.text, now);
  assert.deepEqual(parseAuditTrendProfileBundle(ndjson.text, now), bundle);
  assert.deepEqual(bundle.profiles.map(profile => profile.id), ['a-first', 'z-last']);
  assert.deepEqual(parseAuditTrendProfileBundle(csv.text, now), bundle);
  assert.deepEqual(Object.keys(bundle.profiles[0]), ['id', 'name', 'query']);
  const selectedQuery = parseAuditTrendProfileBundleExportQuery(new URLSearchParams('profileId=z-last&q=Profile'));
  assert.deepEqual(selectedQuery, { profileIds: ['z-last'], q: 'Profile', format: 'json' });
  const selectedExport = auditTrendProfileBundleExport(first, selectedQuery.format, now,
    { profileIds: selectedQuery.profileIds, q: selectedQuery.q });
  assert.equal(selectedExport.selectedCount, 1);
  assert.deepEqual(parseAuditTrendProfileBundle(selectedExport.text, now).profiles.map(profile => profile.id), ['z-last']);
  const nameExport = auditTrendProfileBundleExport(first, 'json', now, { profileIds: null, q: 'first' });
  assert.deepEqual(parseAuditTrendProfileBundle(nameExport.text, now).profiles.map(profile => profile.id), ['a-first']);
  assert.throws(() => auditTrendProfileBundleExport(first, 'json', now, { profileIds: ['missing'], q: null }), /编号不存在/);
  for (const value of ['format=xml', 'profileId=bad%20id', 'profileId=z-last&profileId=z-last']) {
    assert.throws(() => parseAuditTrendProfileBundleExportQuery(new URLSearchParams(value)));
  }
  assert.equal(parseAuditTrendProfileBundleExportQuery(new URLSearchParams('format=ndjson')).format, 'ndjson');
  assert.throws(() => parseAuditTrendProfileBundle([
    JSON.stringify({ type: 'metadata', version: 1, scope: 'audit_trend_profile_definitions' }),
    JSON.stringify({ type: 'profile', id: 'bad', name: 'Bad', query: {}, injected: true }),
  ].join('\n'), now), /NDJSON 条目无效/);
  const tooManyIds = new URLSearchParams(Array.from({ length: 33 }, (_value, index) => ['profileId', `profile-${index}`]));
  assert.throws(() => parseAuditTrendProfileBundleExportQuery(tooManyIds));
  assert.deepEqual(Object.keys(bundle), ['version', 'scope', 'profiles']);
  assert.equal(bundle.version, 1);
  const imported = updateAuditTrendProfiles(null, { action: 'import', mode: 'merge', expectedStateRevision: 0, bundle }, now + 1)!;
  assert.equal(imported.state.revision, 1);
  assert.deepEqual(imported.state.profiles.map(profile => [profile.id, profile.revision, profile.createdAt, profile.updatedAt]), [
    ['a-first', 1, now + 1, now + 1], ['z-last', 1, now + 1, now + 1],
  ]);
  const importedNdjson = updateAuditTrendProfiles(null, { action: 'import', mode: 'merge', expectedStateRevision: 0,
    bundle: ndjson.text }, now + 1)!;
  assert.deepEqual(importedNdjson.state.profiles.map(profile => profile.id), ['a-first', 'z-last']);
  const importedCsv = updateAuditTrendProfiles(null, { action: 'import', mode: 'merge', expectedStateRevision: 0,
    bundle: csv.text }, now + 1)!;
  assert.deepEqual(importedCsv.state.profiles.map(profile => [profile.id, profile.name]), [
    ['a-first', 'Profile a-first'], ['z-last', 'Profile z-last'],
  ]);
});

test('trend profile CSV prefixes formula-like user names as text', () => {
  const formulaName = '=HYPERLINK("https://example.invalid")';
  const state = updateAuditTrendProfiles(null, create({ id: 'formula', name: formulaName }), now)!.state;
  const csv = auditTrendProfileBundleExport(state, 'csv', now).text;
  assert.ok(csv.includes(`"'${formulaName.replaceAll('"', '""')}"`));
});

test('trend profile CSV archives reject malformed headers, quoting, records and filters', () => {
  const invalidArchives = [
    '\uFEFFidentity,name,query_json\r\n',
    '\uFEFFid,name,query_json\r\n"one","One"\r\n',
    '\uFEFFid,name,query_json\r\n"one","One","{bad}"\r\n',
    '\uFEFFid,name,query_json\r\n"one","One","{}"extra\r\n',
    '\uFEFFid,name,query_json\r\n\r\n',
    '\uFEFFid,name,query_json\r\n"one","One","{\"bucket\":\"day\",\"periods\":2}"\r\n',
  ];
  for (const archive of invalidArchives) assert.throws(() => parseAuditTrendProfileBundle(archive, now));
});

test('empty trend profile NDJSON remains a valid importable archive', () => {
  const exported = auditTrendProfileBundleExport(null, 'ndjson', now);
  assert.deepEqual(parseAuditTrendProfileBundle(exported.text, now), {
    version: 1, scope: 'audit_trend_profile_definitions', profiles: [],
  });
  const preview = previewAuditTrendProfileBundleImport(null, exported.text,
    { mode: 'merge', expectedStateRevision: 0, conflictStrategy: 'skip' }, now);
  assert.equal(preview.canApply, false);
  assert.deepEqual(preview.issues, ['no_changes']);
});

test('trend profile v1 bundle parsing validates size, quantity, identities, and query fields', () => {
  const valid = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'one', name: 'One', query: { bucket: 'day', periods: 2, actionPrefix: 'POST /api/' } },
  ] };
  assert.deepEqual(parseAuditTrendProfileBundle(JSON.stringify(valid), now).profiles[0].query.actionPrefix, 'POST /api/');
  for (const bundle of [
    { ...valid, version: 2 },
    { ...valid, unexpected: true },
    { ...valid, profiles: [{ ...valid.profiles[0], revision: 1 }] },
    { ...valid, profiles: [{ ...valid.profiles[0], query: { bucket: 'day', periods: 2, raw: true } }] },
    { ...valid, profiles: [{ ...valid.profiles[0], query: { bucket: 'day', periods: 99 } }] },
    { ...valid, profiles: [valid.profiles[0], valid.profiles[0]] },
    { ...valid, profiles: Array.from({ length: 33 }, (_value, index) => ({ id: `p${index}`, name: 'P', query: { bucket: 'day', periods: 1 } })) },
  ]) assert.throws(() => parseAuditTrendProfileBundle(bundle, now));
  assert.throws(() => parseAuditTrendProfileBundle(' '.repeat(65_537), now), /大小上限/);
  assert.throws(() => parseAuditTrendProfileBundle({ ...valid, profiles: [{ id: 'bad id', name: 'Bad', query: { bucket: 'day', periods: 1 } }] }, now));
});

test('trend profile merge preview reports collisions and import rejects the whole batch', () => {
  const current = updateAuditTrendProfiles(null, create(), now)!.state;
  const bundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'failed-imports', name: 'Collision', query: { bucket: 'day', periods: 1 } },
    { id: 'new-profile', name: 'New profile', query: { bucket: 'week', periods: 2 } },
  ] };
  const preview = previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'merge', expectedStateRevision: current.revision }, now + 1);
  assert.equal(preview.canApply, false);
  assert.deepEqual(preview.issues, ['merge_id_collision']);
  assert.deepEqual(preview.conflictingIds, ['failed-imports']);
  assert.deepEqual(preview.addedIds, ['new-profile']);
  assert.throws(() => updateAuditTrendProfiles(current, { action: 'import', mode: 'merge',
    expectedStateRevision: current.revision, bundle }, now + 1), /编号与现有档案冲突/);
  assert.deepEqual(current.profiles.map(profile => profile.id), ['failed-imports']);

  const uniqueBundle = { ...bundle, profiles: [bundle.profiles[1]] };
  const merged = updateAuditTrendProfiles(current, { action: 'import', mode: 'merge',
    expectedStateRevision: current.revision, bundle: uniqueBundle }, now + 2)!;
  assert.equal(merged.state.revision, current.revision + 1);
  assert.deepEqual((merged.result as { action: 'import'; addedIds: string[] }).addedIds, ['new-profile']);
  assert.equal(merged.state.profiles.find(profile => profile.id === 'failed-imports')?.revision, 1);
  const added = merged.state.profiles.find(profile => profile.id === 'new-profile')!;
  assert.equal(added.revision, 1);
  assert.equal(added.createdAt, now + 2);
  assert.equal(added.updatedAt, now + 2);
  assert.deepEqual(added.query, normalizeAuditTrendProfileQuery(uniqueBundle.profiles[0].query, now + 2));
});

test('trend profile conflict strategies produce bounded plans and atomically match import results', () => {
  let current: any = updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0, id: 'shared',
    name: 'Shared label', query: { bucket: 'day', periods: 1 } }, now)!.state;
  current = updateAuditTrendProfiles(current, { action: 'create', expectedStateRevision: current.revision,
    id: 'shared-import-1', name: 'Reserved label', query: { bucket: 'week', periods: 2 } }, now + 1)!.state;
  const bundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'shared-import-2', name: 'Shared label', query: { bucket: 'hour', periods: 1 } },
    { id: 'shared', name: 'Imported shared', query: { bucket: 'week', periods: 3, outcome: 'failed' } },
    { id: 'free-profile', name: 'Shared label', query: { bucket: 'day', periods: 4 } },
  ] };

  const skipPreview = previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'skip' }, now + 2);
  assert.equal(skipPreview.canApply, true);
  assert.deepEqual(skipPreview.conflictingIds, ['shared']);
  assert.deepEqual(skipPreview.skippedIds, ['shared']);
  assert.deepEqual(skipPreview.addedIds, ['free-profile', 'shared-import-2']);
  assert.deepEqual(skipPreview.plannedImports.map(item => [item.sourceId, item.targetId, item.action]), [
    ['free-profile', 'free-profile', 'add'], ['shared', 'shared', 'skip'], ['shared-import-2', 'shared-import-2', 'add'],
  ]);
  const skipped = updateAuditTrendProfiles(current, { action: 'import', mode: 'merge', expectedStateRevision: current.revision,
    conflictStrategy: 'skip', bundle }, now + 2)!;
  assert.deepEqual((skipped.result as any).skippedIds, skipPreview.skippedIds);
  assert.deepEqual((skipped.result as any).addedIds, skipPreview.addedIds);
  assert.deepEqual(skipped.state.profiles.find((profile: any) => profile.id === 'shared'), current.profiles[0]);

  const overwritePreview = previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'overwrite' }, now + 3);
  assert.equal(overwritePreview.canApply, true);
  assert.deepEqual(overwritePreview.updatedIds, ['shared']);
  assert.deepEqual(overwritePreview.skippedIds, []);
  const overwritten = updateAuditTrendProfiles(current, { action: 'import', mode: 'merge', expectedStateRevision: current.revision,
    conflictStrategy: 'overwrite', bundle }, now + 3)!;
  const updated = overwritten.state.profiles.find(profile => profile.id === 'shared')!;
  assert.equal(updated.name, 'Imported shared');
  assert.equal(updated.createdAt, current.profiles[0].createdAt);
  assert.equal(updated.updatedAt, now + 3);
  assert.equal(updated.revision, current.profiles[0].revision + 1);
  assert.deepEqual((overwritten.result as any).updatedIds, overwritePreview.updatedIds);

  const renamePreview = previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'rename' }, now + 4);
  assert.equal(renamePreview.canApply, true);
  assert.deepEqual(renamePreview.renamedIds, [{ sourceId: 'shared', targetId: 'shared-import-3' }]);
  assert.deepEqual(renamePreview.addedIds, ['free-profile', 'shared-import-3', 'shared-import-2']);
  assert.deepEqual(renamePreview.plannedImports.find(item => item.sourceId === 'shared'), {
    sourceId: 'shared', targetId: 'shared-import-3', action: 'rename',
  });
  const renamed = updateAuditTrendProfiles(current, { action: 'import', mode: 'merge', expectedStateRevision: current.revision,
    conflictStrategy: 'rename', bundle }, now + 4)!;
  assert.deepEqual((renamed.result as any).renamedIds, renamePreview.renamedIds);
  assert.deepEqual((renamed.result as any).addedIds, renamePreview.addedIds);
  assert.equal(renamed.state.profiles.find(profile => profile.id === 'shared')?.name, 'Shared label');
  assert.equal(renamed.state.profiles.find(profile => profile.id === 'shared-import-3')?.name, 'Imported shared');
  assert.equal(renamed.state.profiles.filter(profile => profile.name === 'Shared label').length, 3);
  assert.equal(new Set(renamed.state.profiles.map(profile => profile.id)).size, renamed.state.profiles.length);

  const roundTrip = auditTrendProfileBundleExport(renamed.state, 'json', now + 4);
  const portable = parseAuditTrendProfileBundle(roundTrip.text, now + 4);
  assert.equal(portable.profiles.filter(profile => profile.name === 'Shared label').length, 3);
  assert.deepEqual(portable.profiles.map(profile => profile.id), ['free-profile', 'shared', 'shared-import-1', 'shared-import-2', 'shared-import-3']);
});

test('rename strategy stays within ID bounds and is invalid for replace or unknown strategies', () => {
  const longId = 'x'.repeat(AUDIT_TREND_PROFILE_LIMITS.idLength);
  const current = updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0, id: longId,
    name: 'Long identifier', query: { bucket: 'day', periods: 1 } }, now)!.state;
  const bundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: longId, name: 'Imported long identifier', query: { bucket: 'week', periods: 2 } },
  ] };
  const preview = previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'rename' }, now + 1);
  const targetId = preview.renamedIds[0].targetId;
  assert.ok(targetId.length <= AUDIT_TREND_PROFILE_LIMITS.idLength);
  assert.match(targetId, /^[A-Za-z0-9_-]+$/);
  assert.throws(() => previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'copy' as any }, now + 1), /冲突策略无效/);
  assert.throws(() => previewAuditTrendProfileBundleImport(current, bundle,
    { mode: 'replace', expectedStateRevision: current.revision, conflictStrategy: 'skip' }, now + 1), /冲突策略无效/);
});

test('conflict strategies preflight capacity without partial changes and allow full-capacity overwrite', () => {
  let current: any = null;
  for (let index = 0; index < AUDIT_TREND_PROFILE_LIMITS.profiles; index++) {
    current = updateAuditTrendProfiles(current, { action: 'create', expectedStateRevision: index,
      id: `limit-${String(index).padStart(2, '0')}`, name: `Existing ${index}`,
      query: { bucket: 'day', periods: 1 } }, now + index)!.state;
  }
  const collisionBundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'limit-00', name: 'Updated at capacity', query: { bucket: 'week', periods: 2 } },
  ] };
  const overwritePreview = previewAuditTrendProfileBundleImport(current, collisionBundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'overwrite' }, now + 40);
  assert.equal(overwritePreview.canApply, true);
  assert.equal(overwritePreview.addedIds.length, 0);
  assert.deepEqual(overwritePreview.updatedIds, ['limit-00']);
  const overwritten = updateAuditTrendProfiles(current, { action: 'import', mode: 'merge',
    expectedStateRevision: current.revision, conflictStrategy: 'overwrite', bundle: collisionBundle }, now + 40)!;
  assert.equal(overwritten.state.profiles.length, AUDIT_TREND_PROFILE_LIMITS.profiles);
  assert.equal(overwritten.state.profiles[0].name, 'Updated at capacity');

  const overCapacityBundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    ...collisionBundle.profiles,
    { id: 'one-too-many', name: 'Over capacity', query: { bucket: 'hour', periods: 1 } },
  ] };
  const skipPreview = previewAuditTrendProfileBundleImport(current, overCapacityBundle,
    { mode: 'merge', expectedStateRevision: current.revision, conflictStrategy: 'skip' }, now + 41);
  assert.equal(skipPreview.canApply, false);
  assert.deepEqual(skipPreview.skippedIds, ['limit-00']);
  assert.deepEqual(skipPreview.addedIds, ['one-too-many']);
  assert.ok(skipPreview.issues.includes('profile_limit'));
  assert.throws(() => updateAuditTrendProfiles(current, { action: 'import', mode: 'merge',
    expectedStateRevision: current.revision, conflictStrategy: 'skip', bundle: overCapacityBundle }, now + 41), /数量已达上限/);
  assert.equal(current.profiles.length, AUDIT_TREND_PROFILE_LIMITS.profiles);
  assert.equal(current.profiles[0].name, 'Existing 0');
});

test('trend profile replace import requires confirmation and resets timestamps in one revision', () => {
  let current: any = updateAuditTrendProfiles(null, create({ id: 'keep', name: 'Old keep' }), now)!.state;
  current = updateAuditTrendProfiles(current, { action: 'create', expectedStateRevision: current.revision,
    id: 'remove-me', name: 'Remove me', query: { bucket: 'hour', periods: 2 } }, now + 1)!.state;
  const bundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'keep', name: 'New keep', query: { bucket: 'week', periods: 3 } },
    { id: 'added', name: 'Added', query: { bucket: 'day', periods: 1 } },
  ] };
  const options = { mode: 'replace' as const, expectedStateRevision: current.revision };
  const unconfirmed = previewAuditTrendProfileBundleImport(current, bundle, options, now + 10);
  assert.equal(unconfirmed.canApply, false);
  assert.deepEqual(unconfirmed.issues, ['replace_confirmation_required']);
  assert.deepEqual(unconfirmed.addedIds, ['added']);
  assert.deepEqual(unconfirmed.updatedIds, ['keep']);
  assert.deepEqual(unconfirmed.removedIds, ['remove-me']);
  assert.throws(() => updateAuditTrendProfiles(current, { action: 'import', ...options, bundle }, now + 10), /显式确认/);
  assert.throws(() => updateAuditTrendProfiles(current, { action: 'import', mode: 'replace', confirmed: true,
    expectedStateRevision: current.revision - 1, bundle }, now + 10), /状态版本冲突/);

  const changed = updateAuditTrendProfiles(current, { action: 'import', ...options, confirmed: true, bundle }, now + 10)!;
  assert.equal(changed.state.revision, current.revision + 1);
  assert.deepEqual(changed.result, { action: 'import', mode: 'replace', addedIds: ['added'],
    updatedIds: ['keep'], removedIds: ['remove-me'], stateRevision: current.revision + 1 });
  assert.deepEqual(changed.state.profiles.map(profile => [profile.id, profile.revision, profile.createdAt, profile.updatedAt]), [
    ['added', 1, now + 10, now + 10], ['keep', 1, now + 10, now + 10],
  ]);
});

test('trend profile bundle preview and import fail closed on corrupt stored state', () => {
  const corrupt = { version: 1, revision: 4, profiles: [{ id: 'broken', name: 'Broken', query: { bucket: 'day', periods: 90 },
    revision: 1, createdAt: now, updatedAt: now }] };
  const bundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'fresh', name: 'Fresh', query: { bucket: 'day', periods: 1 } },
  ] };
  const preview = previewAuditTrendProfileBundleImport(corrupt, bundle, { mode: 'merge', expectedStateRevision: 4 }, now);
  assert.equal(preview.canApply, false);
  assert.deepEqual(preview.issues, ['stored_state_degraded']);
  assert.equal(preview.stateRevision, null);
  assert.throws(() => updateAuditTrendProfiles(corrupt, { action: 'import', mode: 'merge',
    expectedStateRevision: 4, bundle }, now), /存储损坏/);
  assert.throws(() => auditTrendProfileBundleExport(corrupt, 'json', now), /存储损坏/);
});
