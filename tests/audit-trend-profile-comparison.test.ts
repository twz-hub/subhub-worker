import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types';
import { appendAuditLog } from '../src/audit-log';
import { auditTrendProfileComparison, auditTrendProfileComparisonDownload,
  parseAuditTrendProfileComparisonQuery } from '../src/audit-trend-profile-comparison';
import { updateAuditTrendProfiles } from '../src/audit-trend-profiles';
import { FINGERPRINT_VERSION } from '../src/parser';

const now = Date.UTC(2026, 5, 3, 12);
const apiSecret = 'synthetic-comparison-export-secret-at-least-32-characters';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

function comparisonApiFixture(role: 'admin' | 'user') {
  const payload = Buffer.from(JSON.stringify({ id: 'synthetic-user', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', apiSecret).update(payload).digest('hex')}`;
  const env = { SESSION_SECRET: apiSecret,
    CLOUD: { auditTrendProfileComparison: async (query: ReturnType<typeof parseAuditTrendProfileComparisonQuery>) =>
      auditTrendProfileComparison(createProfiles(), createAuditLog(), query, now) },
    DB: { prepare(sql: string) {
      const statement = { bind(..._values: unknown[]) { return statement; }, async first() {
        if (sql.startsWith('SELECT id,username,role,session_version FROM users')) {
          return { id: 'synthetic-user', username: 'synthetic-user', role, session_version: 'v1' };
        }
        if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
        if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
        throw new Error('UNEXPECTED_D1');
      } };
      return statement;
    } },
  } as unknown as Env;
  const read = (path: string, authenticated = true) => applicationFetch(new Request(`https://panel.invalid${path}`, {
    headers: authenticated ? { Cookie: cookie } : {},
  }), env);
  return { read };
}

function createProfiles(includeEmpty = false) {
  let state: any = null;
  const definitions = [
    { id: 'imports', name: '=Left, "CSV"', query: { bucket: 'hour', periods: 3, compare: 'previous',
      deltaDirection: 'increase', minDelta: 1, action: 'POST /api/nodes/import' } },
    { id: 'deletes', name: 'Deletes', query: { bucket: 'week', periods: 2, action: 'POST /api/nodes/delete' } },
    ...(includeEmpty ? [{ id: 'empty', name: 'No matches', query: { bucket: 'day', periods: 2,
      action: 'POST /api/nodes/import', status: 418 } }] : []),
  ];
  for (const definition of definitions) {
    state = updateAuditTrendProfiles(state, { action: 'create', expectedStateRevision: state?.revision ?? 0,
      id: definition.id, name: definition.name, query: definition.query }, now)!.state;
  }
  return state;
}

function createAuditLog() {
  let audit: any = null;
  const rows: Array<[number, string, number]> = [
    [1, 'POST /api/nodes/import', 500],
    [1, 'POST /api/nodes/delete', 200],
    [2, 'POST /api/nodes/import', 200],
    [2, 'POST /api/nodes/delete', 503],
    [2, 'POST /api/nodes/import', 400],
    [3, 'POST /api/nodes/import', 500],
    [3, 'POST /api/nodes/delete', 500],
  ];
  const times = [
    Date.UTC(2026, 5, 1, 23, 59, 59, 999), Date.UTC(2026, 5, 1, 23, 59, 59, 999),
    Date.UTC(2026, 5, 2, 0, 0, 0), Date.UTC(2026, 5, 2, 0, 0, 0),
    Date.UTC(2026, 5, 2, 23, 59, 59, 999), Date.UTC(2026, 5, 3, 11, 59, 59, 999),
    Date.UTC(2026, 5, 3, 11, 59, 59, 999),
  ];
  rows.forEach(([day, action, status], index) => {
    assert.ok(day > 0);
    audit = appendAuditLog(audit, { action, status }, times[index]);
  });
  return audit;
}

function parseCsvRow(line: string): string[] {
  const values: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (quoted && character === '"' && line[index + 1] === '"') {
      value += '"';
      index++;
    } else if (character === '"') quoted = !quoted;
    else if (character === ',' && !quoted) {
      values.push(value);
      value = '';
    } else value += character;
  }
  values.push(value);
  return values;
}

test('comparison query strictly binds two distinct profiles to one bounded metric and export format', () => {
  assert.deepEqual(parseAuditTrendProfileComparisonQuery(new URLSearchParams('leftId=imports&rightId=deletes')),
    { leftId: 'imports', rightId: 'deletes', days: 7, metric: 'failed', groupBy: null, groupMetric: 'count', groupKeys: null, minGroupCount: null,
      thresholdPercentagePoints: 0, format: 'json', view: 'full' });
  assert.deepEqual(parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&metric=rejected&thresholdPercentagePoints=12&format=csv')),
  { leftId: 'imports', rightId: 'deletes', days: 3, metric: 'rejected', groupBy: null, groupMetric: 'count', groupKeys: null, minGroupCount: null,
    thresholdPercentagePoints: 12, format: 'csv', view: 'full' });
  assert.deepEqual(parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-02&throughDay=2026-06-03&groupBy=outcome')),
  { leftId: 'imports', rightId: 'deletes', days: 3, fromDay: '2026-06-02', throughDay: '2026-06-03',
    metric: 'failed', groupBy: 'outcome', groupMetric: 'count', groupKeys: null, minGroupCount: null, thresholdPercentagePoints: 0, format: 'json', view: 'full' });
  assert.deepEqual(parseAuditTrendProfileComparisonQuery(new URLSearchParams('comparisonId=weekly-errors&days=2')),
    { comparisonId: 'weekly-errors', days: 2, metric: 'failed', groupBy: null, groupMetric: 'count', groupKeys: null, minGroupCount: null,
      thresholdPercentagePoints: 0, format: 'json', view: 'full' });
  assert.deepEqual(parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&groupBy=status&groupKeys=200,503&minGroupCount=4')).groupKeys, ['200', '503']);
  assert.equal(parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&groupBy=status&groupMetric=rate')).groupMetric, 'rate');
  for (const search of [
    'leftId=imports&rightId=imports', 'leftId=bad%2Fid&rightId=deletes',
    'leftId=imports&rightId=deletes&days=8', 'leftId=imports&rightId=deletes&metric=all',
    'leftId=imports&rightId=deletes&thresholdPercentagePoints=101',
    'leftId=imports&rightId=deletes&format=xml', 'leftId=imports&rightId=deletes&days=2&days=3',
    'leftId=imports&rightId=deletes&fromDay=2026-06-02',
    'leftId=imports&rightId=deletes&throughDay=2026-06-03',
    'leftId=imports&rightId=deletes&fromDay=2026-06-02&throughDay=2026-06-02&fromDay=2026-06-03',
    'leftId=imports&rightId=deletes&fromDay=2026-6-02&throughDay=2026-06-03',
    'leftId=imports&rightId=deletes&fromDay=2026-02-29&throughDay=2026-03-01',
    'leftId=imports&rightId=deletes&fromDay=2026-06-03&throughDay=2026-06-02',
    'leftId=imports&rightId=deletes&groupMetric=weighted', 'leftId=imports&rightId=deletes&groupMetric=rate',
    'leftId=imports&rightId=deletes&groupBy=status&groupMetric=rate&groupMetric=count',
    'leftId=imports&rightId=deletes&unexpected=1', 'rightId=deletes', 'comparisonId=weekly-errors&leftId=imports&rightId=deletes',
    'comparisonId=bad%2Fid', 'comparisonId=one&comparisonId=two',
    'leftId=imports&rightId=deletes&groupBy=actor',
    'leftId=imports&rightId=deletes&groupKeys=success',
    'leftId=imports&rightId=deletes&groupBy=outcome&groupKeys=success,success',
    'leftId=imports&rightId=deletes&groupBy=status&groupKeys=099',
    'leftId=imports&rightId=deletes&groupBy=action&groupKeys=POST%20%2Fapi%2Fprivate',
    'leftId=imports&rightId=deletes&groupBy=outcome&minGroupCount=0',
    'leftId=imports&rightId=deletes&minGroupCount=1',
    'leftId=imports&rightId=deletes&groupBy=outcome&minGroupCount=201',
    'leftId=imports&rightId=deletes&view=compact',
    'leftId=imports&rightId=deletes&view=summary&view=periods',
  ]) assert.throws(() => parseAuditTrendProfileComparisonQuery(new URLSearchParams(search)));
});

test('profile comparison shares UTC bucket boundaries, metric, and per-day denominator', () => {
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&metric=failed&thresholdPercentagePoints=10'));
  const report = auditTrendProfileComparison(createProfiles(), createAuditLog(), query, now);
  assert.equal(report.scope, 'retained_audit_trend_profile_comparison');
  assert.deepEqual(report.window, { bucket: 'day', days: 3,
    from: '2026-06-01T00:00:00.000Z', through: '2026-06-03T23:59:59.999Z', timezone: 'UTC' });
  assert.deepEqual(report.series.map(period => [period.period, period.left.total, period.left.metricCount,
    period.right.total, period.right.metricCount, period.deltaPercentagePoints]), [
    ['2026-06-01', 1, 1, 1, 0, 100],
    ['2026-06-02', 2, 0, 1, 1, -100],
    ['2026-06-03', 1, 1, 1, 1, 0],
  ]);
  assert.equal(report.summary.deltaPercentagePoints, -16.67);
  assert.equal(report.summary.comparableDays, 3);
  assert.equal(report.sides.left.profile.filters.action, 'POST /api/nodes/import');
  assert.equal('bucket' in report.sides.left.profile.filters, false);
  assert.equal(report.sides.left.trendEvaluation.direction, 'stable');
  assert.equal(report.sides.right.trendEvaluation.direction, 'rising');
  assert.equal(report.partial, false);
  assert.deepEqual(report.profileDiff, { identical: false, differences: [
    { field: 'bucket', category: 'window', appliedDuringComparison: false,
      relation: 'changed', leftValue: 'hour', rightValue: 'week' },
    { field: 'periods', category: 'window', appliedDuringComparison: false,
      relation: 'changed', leftValue: 3, rightValue: 2 },
    { field: 'action', category: 'action', appliedDuringComparison: true,
      relation: 'changed', leftValue: 'POST /api/nodes/import', rightValue: 'POST /api/nodes/delete' },
    { field: 'compare', category: 'comparison', appliedDuringComparison: false,
      relation: 'left_only', leftValue: 'previous', rightValue: null },
    { field: 'deltaDirection', category: 'comparison', appliedDuringComparison: false,
      relation: 'left_only', leftValue: 'increase', rightValue: null },
    { field: 'minDelta', category: 'comparison', appliedDuringComparison: false,
      relation: 'left_only', leftValue: 1, rightValue: null },
  ] });
});

test('profile comparison applies the active one-day audit TTL before calculating deltas', () => {
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=2'));
  const report = auditTrendProfileComparison(createProfiles(), createAuditLog(), query, now, 86_400_000);
  assert.equal(report.partial, true);
  const expiredDay = report.series.find(period => period.period === '2026-06-02');
  assert.equal(expiredDay?.partial.either, true);
  assert.equal(expiredDay?.deltaCount, null);
  assert.equal(report.sides.left.coverage.partial, true);
});

test('profile difference explains set membership and distinguishes active filters from comparison overrides', () => {
  let state = createProfiles();
  const left = state.profiles.find(profile => profile.id === 'imports')!;
  const right = state.profiles.find(profile => profile.id === 'deletes')!;
  const leftUpdated = updateAuditTrendProfiles(state, { action: 'update', id: left.id,
    expectedStateRevision: state.revision, expectedRevision: left.revision,
    query: { ...left.query, action: null, actions: ['POST /api/nodes/delete', 'POST /api/nodes/import'] } }, now);
  assert.ok(leftUpdated);
  state = leftUpdated.state;
  const currentRight = state.profiles.find(profile => profile.id === right.id)!;
  const rightUpdated = updateAuditTrendProfiles(state, { action: 'update', id: currentRight.id,
    expectedStateRevision: state.revision, expectedRevision: currentRight.revision,
    query: { ...currentRight.query, action: null, actions: ['POST /api/nodes/clear', 'POST /api/nodes/delete'] } }, now);
  assert.ok(rightUpdated);
  state = rightUpdated.state;

  const report = auditTrendProfileComparison(state, createAuditLog(),
    parseAuditTrendProfileComparisonQuery(new URLSearchParams('leftId=imports&rightId=deletes&days=3')), now);
  assert.deepEqual(report.profileDiff.differences.find(difference => difference.field === 'actions'), {
    field: 'actions', category: 'action', appliedDuringComparison: true, relation: 'set_membership',
    leftValue: ['POST /api/nodes/delete', 'POST /api/nodes/import'],
    rightValue: ['POST /api/nodes/clear', 'POST /api/nodes/delete'],
    leftOnly: ['POST /api/nodes/import'], rightOnly: ['POST /api/nodes/clear'],
    shared: ['POST /api/nodes/delete'],
  });
  assert.equal(report.profileDiff.identical, false);
  assert.equal(report.profileDiff.differences.some(difference => difference.appliedDuringComparison), true);
  assert.equal(report.profileDiff.differences.filter(difference => !difference.appliedDuringComparison).length, 5);
});

test('optional comparison statistics group outcome, status, or action counts and gate deltas on completeness', () => {
  const outcomeQuery = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-01&groupBy=outcome'));
  const outcomeReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), outcomeQuery, now);
  assert.deepEqual(outcomeReport.series[0].groups, [
    { key: 'failed', leftCount: 1, rightCount: 0, deltaCount: 1 },
    { key: 'rejected', leftCount: 0, rightCount: 0, deltaCount: 0 },
    { key: 'success', leftCount: 0, rightCount: 1, deltaCount: -1 },
  ]);

  const statusQuery = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-01&groupBy=status'));
  const statusReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), statusQuery, now);
  assert.deepEqual(statusReport.series[0].groups, [
    { key: '200', leftCount: 0, rightCount: 1, deltaCount: -1 },
    { key: '500', leftCount: 1, rightCount: 0, deltaCount: 1 },
  ]);

  const actionQuery = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-01&groupBy=action'));
  const actionReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), actionQuery, now);
  assert.deepEqual(actionReport.series[0].groups, [
    { key: 'POST /api/nodes/delete', leftCount: 0, rightCount: 1, deltaCount: -1 },
    { key: 'POST /api/nodes/import', leftCount: 1, rightCount: 0, deltaCount: 1 },
  ]);

  const damagedAudit = createAuditLog();
  const gap = { ...damagedAudit, entries: damagedAudit.entries.filter((entry: { id: number }) => entry.id !== 1) };
  const incomplete = auditTrendProfileComparison(createProfiles(), gap, statusQuery, now);
  assert.equal(incomplete.series[0].comparable, false);
  assert.ok(incomplete.series[0].groups?.every(group => group.deltaCount === null));
  assert.ok(incomplete.series[0].groups?.some(group => group.leftCount > 0 || group.rightCount > 0));
});

test('group rate comparisons normalize counts by each profile total and fail closed on empty or partial denominators', () => {
  let audit: any = null;
  const at = Date.UTC(2026, 5, 3, 9);
  const rows: Array<[string, number]> = [
    ['POST /api/nodes/import', 500], ['POST /api/nodes/import', 200],
    ['POST /api/nodes/delete', 500], ['POST /api/nodes/delete', 503],
    ['POST /api/nodes/delete', 200], ['POST /api/nodes/delete', 200],
  ];
  for (const [index, [action, status]] of rows.entries()) audit = appendAuditLog(audit, { action, status }, at + index);
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-03&throughDay=2026-06-03&metric=total&groupBy=outcome&groupMetric=rate'));
  const report = auditTrendProfileComparison(createProfiles(), audit, query, now);
  const failed = report.series[0].groups?.find(group => group.key === 'failed');
  assert.equal(report.series[0].left.total, 2);
  assert.equal(report.series[0].right.total, 4);
  assert.equal(failed?.leftCount, 1);
  assert.equal(failed?.rightCount, 2);
  assert.equal(failed?.deltaCount, null);
  assert.equal(failed?.leftRatePercentage, 50);
  assert.equal(failed?.rightRatePercentage, 50);
  assert.equal(failed?.deltaPercentagePoints, 0);
  assert.equal(report.groupMetric, 'rate');

  const zeroDenominator = auditTrendProfileComparison(createProfiles(true), audit,
    parseAuditTrendProfileComparisonQuery(new URLSearchParams(
      'leftId=empty&rightId=deletes&days=3&fromDay=2026-06-03&throughDay=2026-06-03&metric=total&groupBy=status&groupMetric=rate')),
    now);
  assert.ok(zeroDenominator.series[0].groups?.every(group => group.leftRatePercentage === null &&
    group.deltaPercentagePoints === null));

  const incomplete = auditTrendProfileComparison(createProfiles(), { ...audit,
    entries: audit.entries.filter((entry: { id: number }) => entry.id !== 1) }, query, now);
  assert.ok(incomplete.series[0].groups?.every(group => group.deltaPercentagePoints === null));
  const json = auditTrendProfileComparisonDownload(report, 'json');
  assert.deepEqual(JSON.parse(json.text), report);
  const [metadata, ...periods] = auditTrendProfileComparisonDownload(report, 'ndjson').text.trimEnd().split('\n')
    .map(line => JSON.parse(line));
  assert.equal(metadata.groupMetric, 'rate');
  assert.deepEqual(periods.map(period => period.groups), report.series.map(period => period.groups));
  const [header, csvMetadata, period] = auditTrendProfileComparisonDownload(report, 'csv').text.trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(JSON.parse(csvMetadata[header.indexOf('metadata')]).groupMetric, 'rate');
  assert.deepEqual(JSON.parse(period[header.indexOf('group_statistics')]), report.series[0].groups);
  assert.throws(() => auditTrendProfileComparison(createProfiles(), audit, { ...query, groupBy: null }, now));
  assert.throws(() => auditTrendProfileComparison(createProfiles(), audit, { ...query, groupMetric: 'weighted' as any }, now));
});

test('window groups aggregate selected days before deriving count and rate differences', () => {
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-02&metric=total&' +
      'groupBy=outcome&groupMetric=rate&groupKeys=failed,rejected,success&minGroupCount=2'));
  const report = auditTrendProfileComparison(createProfiles(), createAuditLog(), query, now);
  assert.deepEqual(report.groupFilter, { keys: ['failed', 'rejected', 'success'], minCount: 2 });
  assert.deepEqual(report.series.map(period => period.groups), [[], []]);
  assert.deepEqual(report.windowGroups, [
    { key: 'failed', leftCount: 1, rightCount: 1, deltaCount: null,
      leftRatePercentage: 33.33, rightRatePercentage: 50, deltaPercentagePoints: -16.67 },
    { key: 'success', leftCount: 1, rightCount: 1, deltaCount: null,
      leftRatePercentage: 33.33, rightRatePercentage: 50, deltaPercentagePoints: -16.67 },
  ]);

  const countQuery = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-02&metric=total&groupBy=outcome'));
  const countReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), countQuery, now);
  assert.deepEqual(countReport.windowGroups?.map(group => [group.key, group.leftCount, group.rightCount, group.deltaCount]), [
    ['failed', 1, 1, 0], ['rejected', 1, 0, 1], ['success', 1, 1, 0],
  ]);

  const audit = createAuditLog();
  const incomplete = auditTrendProfileComparison(createProfiles(), { ...audit,
    entries: audit.entries.filter((entry: { id: number }) => entry.id !== 2) }, query, now);
  assert.ok(incomplete.windowGroups?.every(group => group.deltaCount === null && group.deltaPercentagePoints === null));
  assert.ok(incomplete.windowGroups?.some(group => group.leftCount > 0 || group.rightCount > 0));
  const json = JSON.parse(auditTrendProfileComparisonDownload(report, 'json').text);
  assert.deepEqual(json.windowGroups, report.windowGroups);
  const [metadata] = auditTrendProfileComparisonDownload(report, 'ndjson').text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(metadata.windowGroups, report.windowGroups);
  const [header, csvMetadata] = auditTrendProfileComparisonDownload(report, 'csv').text.trimEnd().split('\r\n').map(parseCsvRow);
  assert.deepEqual(JSON.parse(csvMetadata[header.indexOf('group_statistics')]), report.windowGroups);
});

test('rate group filters preserve full denominators and round the fraction difference only once', () => {
  let audit: any = null;
  const at = Date.UTC(2026, 5, 3, 9);
  for (const [action, total] of [['POST /api/nodes/import', 3], ['POST /api/nodes/delete', 6]] as const) {
    for (let index = 0; index < total; index++) audit = appendAuditLog(audit,
      { action, status: index === 0 ? 500 : 200 }, at + (audit?.sequence ?? 0));
  }
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=1&groupBy=outcome&groupMetric=rate&groupKeys=failed&minGroupCount=2'));
  const report = auditTrendProfileComparison(createProfiles(), audit, query, now);
  assert.deepEqual(report.series[0].groups, [{ key: 'failed', leftCount: 1, rightCount: 1,
    deltaCount: null, leftRatePercentage: 33.33, rightRatePercentage: 16.67, deltaPercentagePoints: 16.67 }]);
  assert.equal(report.sides.left.totals.total, 3);
  assert.equal(report.sides.right.totals.total, 6);
  const hidden = auditTrendProfileComparison(createProfiles(), audit, { ...query, minGroupCount: 3 }, now);
  assert.deepEqual(hidden.series[0].groups, []);
  assert.deepEqual(hidden.sides, report.sides);
  assert.deepEqual(hidden.summary, report.summary);
});

test('rate group API downloads preserve their normalized statistics and strict validation', async () => {
  const admin = comparisonApiFixture('admin');
  const base = '/api/audit/trends/profiles/compare?leftId=imports&rightId=deletes&days=3' +
    '&fromDay=2026-06-01&throughDay=2026-06-02&groupBy=outcome&groupMetric=rate&groupKeys=failed,success&minGroupCount=1';
  let expectedGroups: unknown;
  let expectedWindowGroups: unknown;
  for (const format of ['json', 'ndjson', 'csv']) {
    const response = await admin.read(`${base}&format=${format}`);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.headers.get('X-Subhub-Audit-Trend-Profile-Comparison-SHA256'),
      createHash('sha256').update(bytes).digest('hex'));
    assert.equal(response.headers.get('X-Subhub-Audit-Trend-Profile-Comparison-Bytes'), String(bytes.byteLength));
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    if (format === 'json') {
      const report = JSON.parse(text);
      expectedGroups = report.series[0].groups;
      expectedWindowGroups = report.windowGroups;
      assert.equal(report.groupMetric, 'rate');
      assert.equal(report.series[1].groups[1].leftRatePercentage, 50);
      assert.deepEqual(report.windowGroups, [
        { key: 'failed', leftCount: 1, rightCount: 1, deltaCount: null,
          leftRatePercentage: 33.33, rightRatePercentage: 50, deltaPercentagePoints: -16.67 },
        { key: 'success', leftCount: 1, rightCount: 1, deltaCount: null,
          leftRatePercentage: 33.33, rightRatePercentage: 50, deltaPercentagePoints: -16.67 },
      ]);
    } else if (format === 'ndjson') {
      const [metadata, period] = text.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(metadata.groupMetric, 'rate');
      assert.deepEqual(metadata.windowGroups, expectedWindowGroups);
      assert.deepEqual(period.groups, expectedGroups);
    } else {
      const [header, metadata, period] = text.trimEnd().split('\r\n').map(parseCsvRow);
      assert.equal(JSON.parse(metadata[header.indexOf('metadata')]).groupMetric, 'rate');
      assert.deepEqual(JSON.parse(metadata[header.indexOf('group_statistics')]), expectedWindowGroups);
      assert.deepEqual(JSON.parse(period[header.indexOf('group_statistics')]), expectedGroups);
    }
  }
  for (const query of ['groupMetric=rate', 'groupBy=outcome&groupMetric=unknown',
    'groupBy=outcome&groupMetric=rate&groupMetric=count']) {
    assert.equal((await admin.read(`/api/audit/trends/profiles/compare?leftId=imports&rightId=deletes&${query}`)).status, 400);
  }
});

test('comparison group filters select exact dimensions and suppress low-volume categories', () => {
  const selected = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-01&groupBy=outcome&groupKeys=failed,success'));
  const selectedReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), selected, now);
  assert.deepEqual(selectedReport.groupFilter, { keys: ['failed', 'success'], minCount: null });
  assert.deepEqual(selectedReport.series[0].groups?.map(group => group.key), ['failed', 'success']);

  const countFiltered = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-01&groupBy=outcome&minGroupCount=2'));
  const countReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), countFiltered, now);
  assert.deepEqual(countReport.series[0].groups, []);
  assert.deepEqual(countReport.groupFilter, { keys: null, minCount: 2 });

  const statusFiltered = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-01&throughDay=2026-06-01&groupBy=status&groupKeys=500'));
  const statusReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), statusFiltered, now);
  assert.deepEqual(statusReport.series[0].groups?.map(group => [group.key, group.leftCount, group.rightCount]), [['500', 1, 0]]);
});

test('inclusive UTC date filtering narrows both sides and recomputes comparison aggregates', () => {
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-02&throughDay=2026-06-03'));
  const report = auditTrendProfileComparison(createProfiles(), createAuditLog(), query, now);
  assert.deepEqual(report.window, { bucket: 'day', days: 2,
    from: '2026-06-02T00:00:00.000Z', through: '2026-06-03T23:59:59.999Z', timezone: 'UTC' });
  assert.deepEqual(report.series.map(period => period.period), ['2026-06-02', '2026-06-03']);
  assert.equal(report.sides.left.totals.total, 3);
  assert.equal(report.sides.left.totals.byOutcome.failed, 1);
  assert.equal(report.sides.right.totals.total, 2);
  assert.equal(report.sides.right.totals.byOutcome.failed, 2);
  assert.equal(report.sides.left.coverage.sampleDays, 2);
  assert.equal(report.sides.right.coverage.sampleDays, 2);
  assert.equal(report.summary.deltaCount, -1);
  assert.equal(report.summary.deltaPercentagePoints, -66.67);

  const outsideWindow = { ...query, fromDay: '2026-05-31' };
  assert.throws(() => auditTrendProfileComparison(createProfiles(), createAuditLog(), outsideWindow, now), /超出近期窗口/);
  const singleDay = { ...query, fromDay: '2026-06-03', throughDay: '2026-06-03' };
  const singleDayReport = auditTrendProfileComparison(createProfiles(), createAuditLog(), singleDay, now);
  assert.equal(singleDayReport.window.days, 1);
  assert.deepEqual(singleDayReport.series.map(period => period.period), ['2026-06-03']);
});

test('comparison fails closed for missing or corrupt profiles and labels empty samples', () => {
  const audit = createAuditLog();
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams('leftId=imports&rightId=deletes&days=3'));
  assert.throws(() => auditTrendProfileComparison(createProfiles(), audit,
    { ...query, rightId: 'missing' }, now), /编号不存在/);
  assert.throws(() => auditTrendProfileComparison({ version: 1, revision: 1, profiles: [{ id: 'imports' }] }, audit,
    query, now), /存储损坏/);
  const emptyQuery = { ...query, leftId: 'empty' };
  const result = auditTrendProfileComparison(createProfiles(true), audit, emptyQuery, now);
  assert.equal(result.series[0].left.total, 0);
  assert.equal(result.series[0].left.ratePercentage, null);
  assert.equal(result.series[0].deltaPercentagePoints, null);
  assert.equal(result.series[0].reason, 'no_samples_left');
  assert.equal(result.series[0].comparable, false);
  assert.equal(result.summary.deltaPercentagePoints, null);
});

test('sequence gaps and malformed audit evidence suppress affected comparison deltas', () => {
  const state = createProfiles();
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams('leftId=imports&rightId=deletes&days=3'));
  const audit = createAuditLog();
  const gap = { ...audit, entries: audit.entries.filter((entry: { id: number }) => entry.id !== 2) };
  const gapReport = auditTrendProfileComparison(state, gap, query, now);
  assert.equal(gapReport.series[0].deltaPercentagePoints, null);
  assert.equal(gapReport.series[0].reason, 'incomplete_both');
  assert.equal(gapReport.series[2].comparable, true);
  assert.equal(gapReport.partial, true);
  const completeDay = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-03&throughDay=2026-06-03'));
  const completeDayReport = auditTrendProfileComparison(state, gap, completeDay, now);
  assert.equal(completeDayReport.partial, false);
  assert.equal(completeDayReport.sides.left.coverage.incompleteDays, 0);
  assert.equal(completeDayReport.summary.comparableDays, 1);

  const damaged = structuredClone(audit);
  damaged.entries[0].status = 600;
  const damagedReport = auditTrendProfileComparison(state, damaged, query, now);
  assert.ok(damagedReport.series.every(period => period.deltaPercentagePoints === null && period.partial.either));
  assert.equal(damagedReport.summary.deltaPercentagePoints, null);
});

test('JSON, NDJSON and fixed-column CSV serialize one comparison projection with safe metadata', () => {
  const query = parseAuditTrendProfileComparisonQuery(new URLSearchParams(
    'leftId=imports&rightId=deletes&days=3&fromDay=2026-06-02&throughDay=2026-06-03&groupBy=outcome&format=csv'));
  const report = auditTrendProfileComparison(createProfiles(), createAuditLog(), query, now);
  assert.equal(report.window.days, 2);
  assert.deepEqual(report.series.map(row => row.period), ['2026-06-02', '2026-06-03']);
  const json = auditTrendProfileComparisonDownload(report, 'json');
  assert.deepEqual(JSON.parse(json.text), report);

  const ndjson = auditTrendProfileComparisonDownload(report, 'ndjson').text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjson[0].type, 'metadata');
  assert.equal(ndjson[0].window.from, report.window.from);
  assert.deepEqual(ndjson.slice(1).map(row => row.period), report.series.map(row => row.period));
  assert.deepEqual(ndjson.slice(1).map(row => row.groups), report.series.map(row => row.groups));

  const csv = auditTrendProfileComparisonDownload(report, 'csv').text.trimEnd().split('\r\n');
  const header = parseCsvRow(csv[0]);
  const metadata = parseCsvRow(csv[1]);
  assert.equal(header.at(-1), 'metadata');
  const metadataIndex = header.indexOf('metadata');
  const restoredMetadata = JSON.parse(metadata[metadataIndex]);
  assert.equal(restoredMetadata.window.from, report.window.from);
  assert.deepEqual(restoredMetadata.sides, report.sides);
  assert.deepEqual(restoredMetadata.profileDiff, report.profileDiff);
  assert.deepEqual(JSON.parse(metadata[header.indexOf('profile_diff')]), report.profileDiff);
  const groupStatisticsIndex = header.indexOf('group_statistics');
  const csvPeriod = parseCsvRow(csv[2]);
  assert.deepEqual(JSON.parse(csvPeriod[groupStatisticsIndex]), report.series[0].groups);
  assert.match(csv[1], /'=Left, ""CSV""/);
  assert.equal(csv.length, report.series.length + 2);
  assert.equal(header.length, parseCsvRow(csv.at(-1)!).length);
});

test('summary and period comparison views preserve shared metadata and omit only their promised projection', () => {
  const report = auditTrendProfileComparison(createProfiles(), createAuditLog(),
    parseAuditTrendProfileComparisonQuery(new URLSearchParams('leftId=imports&rightId=deletes&days=3&groupBy=outcome')), now);
  const full = auditTrendProfileComparisonDownload(report, 'json');
  assert.deepEqual(JSON.parse(full.text), report);

  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const summary = auditTrendProfileComparisonDownload(report, format, 'summary');
    const periods = auditTrendProfileComparisonDownload(report, format, 'periods');
    if (format === 'json') {
      const summaryReport = JSON.parse(summary.text);
      const periodReport = JSON.parse(periods.text);
      assert.deepEqual(summaryReport.exportManifest, { schemaVersion: 1, view: 'summary', periodRows: 0,
        grouped: true, omitsDailySeries: true, omitsSideTotals: false, omitsTrendEvaluations: false });
      assert.equal(Object.hasOwn(summaryReport, 'series'), false);
      assert.deepEqual(summaryReport.summary, report.summary);
      assert.deepEqual(summaryReport.profileDiff, report.profileDiff);
      assert.deepEqual(summaryReport.sides.left.totals, report.sides.left.totals);
      assert.deepEqual(periodReport.exportManifest, { schemaVersion: 1, view: 'periods', periodRows: report.series.length,
        grouped: true, omitsDailySeries: false, omitsSideTotals: true, omitsTrendEvaluations: true });
      assert.deepEqual(periodReport.series, report.series);
      assert.deepEqual(periodReport.profileDiff, report.profileDiff);
      assert.deepEqual(periodReport.sides.left.profile, report.sides.left.profile);
      assert.equal(Object.hasOwn(periodReport.sides.left, 'totals'), false);
      assert.equal(Object.hasOwn(periodReport.sides.left, 'trendEvaluation'), false);
      assert.equal(Object.hasOwn(periodReport, 'windowGroups'), false);
    } else if (format === 'ndjson') {
      const summaryLines = summary.text.trimEnd().split('\n').map(line => JSON.parse(line));
      const periodLines = periods.text.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(summaryLines.length, 1);
      assert.equal(summaryLines[0].exportManifest.view, 'summary');
      assert.equal(Object.hasOwn(summaryLines[0], 'series'), false);
      assert.equal(periodLines.length, report.series.length + 1);
      assert.equal(periodLines[0].exportManifest.periodRows, report.series.length);
      assert.equal(Object.hasOwn(periodLines[0], 'windowGroups'), false);
      assert.deepEqual(periodLines.slice(1).map(row => row), report.series.map(period => ({ type: 'period', ...period })));
    } else {
      const summaryLines = summary.text.trimEnd().slice(1).split('\r\n').map(parseCsvRow);
      const periodLines = periods.text.trimEnd().slice(1).split('\r\n').map(parseCsvRow);
      const header = parseCsvRow(periods.text.split('\r\n')[0]);
      const metadataIndex = header.indexOf('metadata');
      assert.equal(summaryLines.length, 2);
      assert.equal(JSON.parse(summaryLines[1][metadataIndex]).exportManifest.view, 'summary');
      assert.equal(periodLines.length, report.series.length + 2);
      assert.equal(JSON.parse(periodLines[1][metadataIndex]).exportManifest.periodRows, report.series.length);
      assert.equal(periodLines[1][header.indexOf('left_total')], '');
      assert.equal(periodLines[1][header.indexOf('right_metric_count')], '');
      assert.equal(periodLines[1][header.indexOf('group_statistics')], '');
      assert.deepEqual(periodLines.slice(2).map(row => row[0]), Array(report.series.length).fill('period'));
    }
  }
});

test('period comparison exports preserve incomplete-day observations without inventing deltas', () => {
  const audit = createAuditLog();
  const gap = { ...audit, entries: audit.entries.filter((entry: { id: number }) => entry.id !== 1) };
  const report = auditTrendProfileComparison(createProfiles(), gap,
    parseAuditTrendProfileComparisonQuery(new URLSearchParams('leftId=imports&rightId=deletes&days=3')), now);
  assert.equal(report.series[0].comparable, false);
  assert.equal(report.series[0].deltaCount, null);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const download = auditTrendProfileComparisonDownload(report, format, 'periods');
    if (format === 'json') {
      const exported = JSON.parse(download.text);
      assert.equal(exported.partial, true);
      assert.equal(exported.series[0].deltaCount, null);
      assert.equal(exported.series[0].comparable, false);
    }
    if (format === 'ndjson') {
      const rows = download.text.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(rows[1].deltaCount, null);
      assert.equal(rows[1].partial.either, true);
    }
    if (format === 'csv') {
      const [headerLine, , periodLine] = download.text.trimEnd().split('\r\n');
      const header = parseCsvRow(headerLine);
      const period = parseCsvRow(periodLine);
      assert.equal(period[header.indexOf('delta_count')], '');
      assert.equal(period[header.indexOf('comparable')], 'false');
      assert.equal(period[header.indexOf('left_partial')], 'true');
    }
  }
});

test('comparison export views stay admin-only and serve checksummed scoped downloads', async () => {
  const admin = comparisonApiFixture('admin');
  const user = comparisonApiFixture('user');
  const base = '/api/audit/trends/profiles/compare?leftId=imports&rightId=deletes&days=3';
  assert.equal((await admin.read(`${base}&view=summary`, false)).status, 401);
  assert.equal((await user.read(`${base}&view=summary`)).status, 403);
  assert.equal((await admin.read(`${base}&view=unknown`)).status, 400);

  const summaryResponse = await admin.read(`${base}&format=ndjson&view=summary`);
  const summaryText = await summaryResponse.text();
  assert.equal(summaryResponse.status, 200, summaryText);
  assert.equal(summaryResponse.headers.get('X-Subhub-Audit-Trend-Profile-Comparison-SHA256'),
    createHash('sha256').update(summaryText).digest('hex'));
  assert.equal(summaryResponse.headers.get('X-Subhub-Audit-Trend-Profile-Comparison-Bytes'),
    String(new TextEncoder().encode(summaryText).byteLength));
  const summaryRows = summaryText.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(summaryRows.length, 1);
  assert.equal(summaryRows[0].exportManifest.view, 'summary');
  assert.equal(Object.hasOwn(summaryRows[0], 'series'), false);

  const periodsResponse = await admin.read(`${base}&format=csv&view=periods`);
  assert.equal(periodsResponse.status, 200);
  const csv = (await periodsResponse.text()).trimEnd().split('\r\n');
  const header = parseCsvRow(csv[0]);
  const metadata = parseCsvRow(csv[1]);
  const metadataReport = JSON.parse(metadata[header.indexOf('metadata')]);
  assert.equal(metadataReport.exportManifest.view, 'periods');
  assert.equal(csv.length, metadataReport.exportManifest.periodRows + 2);
});
