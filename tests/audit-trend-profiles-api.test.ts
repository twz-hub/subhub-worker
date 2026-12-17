import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types';
import { appendAuditLog, type AdminAuditEvent } from '../src/audit-log';
import { auditTrendProfileBatchStatistics, auditTrendProfileBundleExport, auditTrendProfileStatistics, readAuditTrendProfiles,
  updateAuditTrendProfiles } from '../src/audit-trend-profiles';
import { auditTrendProfileComparison } from '../src/audit-trend-profile-comparison';
import { findAuditTrendComparison, listAuditTrendComparisons, manageAuditTrendComparisons } from '../src/audit-trend-comparison-management';
import { auditTrendDownload, auditTrendReport } from '../src/audit-trends';
import { FINGERPRINT_VERSION } from '../src/parser';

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
const { SubHubCoordinator } = await import('../src/coordinator');

const secret = 'synthetic-audit-trend-profiles-secret-at-least-32-characters';
const now = Date.now() - 60_000;

function fixture(role: 'admin' | 'user') {
  let state: unknown;
  let comparisonState: unknown;
  let log = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, now - 1000);
  const events: AdminAuditEvent[] = [];
  const env = { SESSION_SECRET: secret, CLOUD: {
    auditTrendProfiles: async () => readAuditTrendProfiles(state, now),
    auditTrendProfileStatistics: async () => auditTrendProfileStatistics(state, log, now),
    auditTrendProfileBatchStatistics: async (profileIds: string[] | null, days: number) =>
      auditTrendProfileBatchStatistics(state, log, { profileIds, days, format: null }, now),
    auditTrendProfileComparison: async (query: Parameters<typeof auditTrendProfileComparison>[2]) => {
      const comparison = query.comparisonId === undefined ? null : findAuditTrendComparison(comparisonState, query.comparisonId, now);
      return auditTrendProfileComparison(state, log, comparison === null ? query : {
        ...query, leftId: comparison.leftId, rightId: comparison.rightId,
      }, now);
    },
    auditTrendProfileComparisons: async (query: Parameters<typeof listAuditTrendComparisons>[1]) =>
      listAuditTrendComparisons(comparisonState, query, now),
    manageAuditTrendComparisons: async (command: unknown) => {
      const change = manageAuditTrendComparisons(comparisonState, command, now);
      if (change.changed) comparisonState = structuredClone(change.state);
      return change;
    },
    updateAuditTrendProfiles: async (command: unknown) => {
      const change = updateAuditTrendProfiles(state, command, now);
      if (change) state = structuredClone(change.state);
      return change;
    },
    auditTrends: async (query: Parameters<typeof auditTrendReport>[1]) => auditTrendReport(log, query, now),
    downloadAuditTrends: async (query: Parameters<typeof auditTrendDownload>[1], format: 'json' | 'ndjson' | 'csv') =>
      auditTrendDownload(log, query, format, now),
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
  return { events, request, read };
}

test('trend profile API is admin-only, applies immutable saved filters, and exports profile results', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  assert.equal((await admin.read('/api/audit/trends/profiles', false)).status, 401);
  assert.equal((await user.read('/api/audit/trends/profiles')).status, 403);
  assert.equal((await user.request('/api/audit/trends/profiles', {})).status, 403);

  const created = await admin.request('/api/v1/audit/trends/profiles', { action: 'create', expectedStateRevision: 0,
    id: 'failed-imports', name: 'Failed imports', query: { bucket: 'day', periods: 2, outcome: 'rejected',
      action: 'POST /api/nodes/import' } });
  assert.equal(created.status, 200);
  assert.equal(((await created.json() as any).state.revision), 1);
  assert.deepEqual(admin.events, [{ action: 'POST /api/audit/trends/profiles', status: 200 }]);
  const profileList = await admin.read('/api/audit/trends/profiles');
  assert.equal(((await profileList.json() as any).state.profiles[0].query.periods), 2);
  const configuredDimensions = await admin.read('/api/audit/trends/profiles?requires=action,outcome&excludes=status');
  assert.deepEqual(((await configuredDimensions.json() as any).state.profiles.map((profile: any) => profile.id)), ['failed-imports']);
  assert.equal((await admin.read('/api/audit/trends/profiles?requires=action&excludes=action')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles?unexpected=1')).status, 400);
  assert.equal((await user.read('/api/audit/trends/profiles/statistics')).status, 403);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?raw=1')).status, 400);
  const statisticsResponse = await admin.read('/api/audit/trends/profiles/statistics');
  assert.equal(statisticsResponse.status, 200);
  const statistics = await statisticsResponse.json() as any;
  assert.equal(statistics.statistics[0].id, 'failed-imports');
  assert.equal(statistics.statistics[0].matchingEntries, 1);
  assert.deepEqual(statistics.statistics[0].byOutcome, { success: 0, rejected: 1, failed: 0 });
  assert.equal(statistics.statistics[0].failureRatePercentage, 0);
  assert.equal(statistics.statistics[0].dailyTrend.window.periods, 7);
  assert.equal(statistics.statistics[0].dailyTrend.series.length, 7);
  assert.equal(statistics.statistics[0].dailyTrend.totals.total, 1);
  assert.equal(statistics.statistics[0].lastMatch.action, 'POST /api/nodes/import');
  assert.doesNotMatch(JSON.stringify(statistics), /private|session|cookie/i);
  const oneDayStatistics = await admin.read('/api/audit/trends/profiles/statistics?days=1');
  assert.equal(oneDayStatistics.status, 200);
  const oneDay = await oneDayStatistics.json() as any;
  assert.equal(oneDay.statistics[0].dailyTrend.window.periods, 1);
  assert.equal(oneDay.statistics[0].dailyTrend.series.length, 1);
  assert.equal(oneDay.statistics[0].dailyTrend.totals.total, 1);
  const selectedStatisticsResponse = await admin.read(
    '/api/audit/trends/profiles/statistics?days=2&profileId=failed-imports&profileId=missing&minMatchingEntries=1');
  assert.equal(selectedStatisticsResponse.status, 200);
  const selectedStatistics = await selectedStatisticsResponse.json() as any;
  assert.deepEqual(selectedStatistics.statistics.map((item: any) => item.id), ['failed-imports']);
  assert.equal(selectedStatistics.total, 1);
  assert.deepEqual([selectedStatistics.offset, selectedStatistics.limit, selectedStatistics.nextOffset], [0, 32, null]);
  assert.deepEqual(selectedStatistics.filters, { days: 2, profileIds: ['failed-imports', 'missing'],
    minMatchingEntries: 1, maxMatchingEntries: null, minSuccessEntries: null, minRejectedEntries: null,
    minFailedEntries: null, minFailureRatePercentage: null, minReliabilityScore: null, statusClass: null,
    minStatusEntries: null, partial: null,
    trendDirection: null, thresholdPercentagePoints: null, trendMetric: null, trendMethod: 'endpoints',
    anomalyDirection: null, anomalyOutcome: 'failed', anomalyThresholdPercentagePoints: 20, anomalyMinEntries: 5,
    minAnomalies: null, minCompleteDays: null, dailyRateOutcome: null, dailyRateMinPercentage: null, dailyRateMinDays: null,
    sortBy: null, order: null,
    offset: 0, limit: 32, view: null });
  const scoreFiltered = await admin.read('/api/audit/trends/profiles/statistics?days=2&minReliabilityScore=0');
  assert.equal(scoreFiltered.status, 200);
  const scoreFilteredReport = await scoreFiltered.json() as any;
  assert.equal(scoreFilteredReport.filters.minReliabilityScore, 0);
  assert.deepEqual(scoreFilteredReport.statistics, []);
  const coverageFiltered = await admin.read('/api/audit/trends/profiles/statistics?days=2&minCompleteDays=2');
  assert.equal(coverageFiltered.status, 200);
  const coverageReport = await coverageFiltered.json() as any;
  assert.equal(coverageReport.filters.minCompleteDays, 2);
  assert.deepEqual(coverageReport.statistics.map((item: any) => item.id), ['failed-imports']);
  const dailyRateResponse = await admin.read('/api/audit/trends/profiles/statistics?days=2&dailyRateOutcome=rejected&dailyRateMinPercentage=50&dailyRateMinDays=1');
  assert.equal(dailyRateResponse.status, 200);
  const dailyRateReport = await dailyRateResponse.json() as any;
  assert.deepEqual([dailyRateReport.filters.dailyRateOutcome, dailyRateReport.filters.dailyRateMinPercentage,
    dailyRateReport.filters.dailyRateMinDays], ['rejected', 50, 1]);
  assert.deepEqual(dailyRateReport.statistics, []);
  const dailyRateCsv = await admin.read(
    '/api/audit/trends/profiles/statistics?days=2&dailyRateOutcome=rejected&dailyRateMinPercentage=50&dailyRateMinDays=1&format=csv&view=daily');
  assert.equal(dailyRateCsv.status, 200);
  assert.match(await dailyRateCsv.text(), /dailyRateOutcome/);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?dailyRateOutcome=failed')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?days=2&dailyRateOutcome=failed&dailyRateMinPercentage=50&dailyRateMinDays=3')).status, 400);
  const zeroCoverageThreshold = await admin.read('/api/audit/trends/profiles/statistics?days=2&minCompleteDays=0');
  assert.equal(zeroCoverageThreshold.status, 200);
  assert.deepEqual(((await zeroCoverageThreshold.json() as any).statistics.map((item: any) => item.id)), ['failed-imports']);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?days=1&minCompleteDays=2')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?minCompleteDays=8')).status, 400);
  const analyzedStatistics = await admin.read('/api/audit/trends/profiles/statistics?minRejectedEntries=1&statusClass=4xx&sortBy=name&order=asc&limit=1');
  assert.equal(analyzedStatistics.status, 200);
  const analyzed = await analyzedStatistics.json() as any;
  assert.equal(analyzed.total, 1);
  assert.deepEqual(analyzed.statistics.map((item: any) => item.id), ['failed-imports']);
  const rateStatisticsResponse = await admin.read(
    '/api/audit/trends/profiles/statistics?minFailureRatePercentage=0&sortBy=failureRate&order=desc');
  assert.equal(rateStatisticsResponse.status, 200);
  const rateStatistics = await rateStatisticsResponse.json() as any;
  assert.deepEqual(rateStatistics.statistics.map((item: any) => [item.id, item.failureRatePercentage]), [['failed-imports', 0]]);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?minFailureRatePercentage=101')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?minStatusEntries=1')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?sortBy=name&offset=32')).status, 200);
  const emptyPage = await (await admin.read('/api/audit/trends/profiles/statistics?sortBy=name&offset=32')).json() as any;
  assert.equal(emptyPage.statistics.length, 0);
  assert.equal(emptyPage.total, 1);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?profileId=failed-imports&profileId=failed-imports')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?minMatchingEntries=201')).status, 400);
  const partialFilter = selectedStatistics.statistics[0].partial ? 'partial' : 'complete';
  const integrityFiltered = await admin.read(`/api/audit/trends/profiles/statistics?partial=${partialFilter}`);
  assert.equal(integrityFiltered.status, 200);
  assert.ok(((await integrityFiltered.json() as any).statistics as any[]).every(profile =>
    profile.partial === (partialFilter === 'partial')));
  assert.equal((await user.read('/api/audit/trends/profiles/statistics?format=csv')).status, 403);
  const statisticsCsv = await admin.read('/api/audit/trends/profiles/statistics?profileId=failed-imports&format=csv');
  assert.equal(statisticsCsv.status, 200);
  assert.match(statisticsCsv.headers.get('Content-Disposition') || '', /subhub-audit-trend-profile-statistics\.csv/);
  assert.match(statisticsCsv.headers.get('X-Subhub-Audit-Trend-Profile-Statistics-SHA256') || '', /^[0-9a-f]{64}$/);
  const statisticsCsvBytes = await statisticsCsv.arrayBuffer();
  assert.equal(statisticsCsv.headers.get('X-Subhub-Audit-Trend-Profile-Statistics-Bytes'),
    String(statisticsCsvBytes.byteLength));
  assert.equal(statisticsCsv.headers.get('X-Subhub-Audit-Trend-Profile-Statistics-SHA256'),
    createHash('sha256').update(Buffer.from(statisticsCsvBytes)).digest('hex'));
  assert.match(Buffer.from(statisticsCsvBytes).toString('utf8'), /failure_rate_percentage/);
  assert.match(Buffer.from(statisticsCsvBytes).toString('utf8'), /failed-imports/);
  const compactCsv = await admin.read('/api/audit/trends/profiles/statistics?profileId=failed-imports&format=csv&view=summary');
  assert.equal(compactCsv.status, 200);
  const compactCsvText = await compactCsv.text();
  assert.match(compactCsvText, /""dailyRows"":0/);
  assert.doesNotMatch(compactCsvText, /\r\ndaily,/);
  const changesNdjson = await admin.read('/api/audit/trends/profiles/statistics?format=ndjson&view=changes');
  assert.equal(changesNdjson.status, 200);
  const changesLines = (await changesNdjson.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(changesLines[0].exportManifest.view, 'changes');
  assert.ok(changesLines.some((line: any) => line.type === 'profile' && line.id === 'failed-imports'));
  assert.equal(changesLines.at(-1).type, 'change');
  assert.match(changesNdjson.headers.get('X-Subhub-Audit-Trend-Profile-Statistics-SHA256') || '', /^[0-9a-f]{64}$/);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?view=summary')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?format=csv&view=compact')).status, 400);
  const metricStatistics = await admin.read('/api/audit/trends/profiles/statistics?trendMetric=success');
  assert.equal(metricStatistics.status, 200);
  assert.equal(((await metricStatistics.json() as any).statistics[0].trendEvaluation.outcome), 'success');
  const splitAverageStatistics = await admin.read('/api/audit/trends/profiles/statistics?trendMetric=failed&trendMethod=split-average');
  assert.equal(splitAverageStatistics.status, 200);
  const splitAverageReport = await splitAverageStatistics.json() as any;
  assert.equal(splitAverageReport.filters.trendMethod, 'split-average');
  assert.equal(splitAverageReport.statistics[0].trendEvaluation.method, 'split-average');
  assert.ok(Object.hasOwn(splitAverageReport.statistics[0].trendEvaluation, 'baselineRatePercentage'));
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?trendMethod=bogus')).status, 400);
  const anomalyStatistics = await admin.read('/api/audit/trends/profiles/statistics?days=7&anomalyDirection=any&anomalyOutcome=failed&anomalyThresholdPercentagePoints=40&anomalyMinEntries=1&minAnomalies=1');
  assert.equal(anomalyStatistics.status, 200);
  const anomalyReport = await anomalyStatistics.json() as any;
  assert.deepEqual({ direction: anomalyReport.filters.anomalyDirection, outcome: anomalyReport.filters.anomalyOutcome,
    threshold: anomalyReport.filters.anomalyThresholdPercentagePoints, minEntries: anomalyReport.filters.anomalyMinEntries,
    minAnomalies: anomalyReport.filters.minAnomalies },
  { direction: 'any', outcome: 'failed', threshold: 40, minEntries: 1, minAnomalies: 1 });
  assert.deepEqual(anomalyReport.statistics, []);
  assert.equal(anomalyReport.total, 0);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?minAnomalies=1')).status, 400);
  const statisticsJson = await admin.read('/api/audit/trends/profiles/statistics?format=json');
  assert.equal(statisticsJson.status, 200);
  assert.match(statisticsJson.headers.get('Content-Disposition') || '', /subhub-audit-trend-profile-statistics\.json/);
  assert.equal((await statisticsJson.json() as any).scope, 'retained_audit_trend_profile_statistics');
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?format=xml')).status, 400);
  const statisticsNdjson = await admin.read('/api/audit/trends/profiles/statistics?format=ndjson');
  assert.equal(statisticsNdjson.status, 200);
  const statisticsLines = (await statisticsNdjson.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(statisticsLines[0].type, 'metadata');
  assert.equal(statisticsLines[0].filters.days, 7);
  assert.ok(statisticsLines.some((line: any) => line.type === 'profile' && line.id === 'failed-imports'));
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?days=0')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?days=1&days=2')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?unknown=1')).status, 400);
  const unknownTrend = await admin.read('/api/audit/trends/profiles/statistics?days=7&trendDirection=unknown&thresholdPercentagePoints=5');
  assert.equal(unknownTrend.status, 200);
  assert.deepEqual(((await unknownTrend.json() as any).statistics.map((item: any) => item.id)), ['failed-imports']);
  const noFallingProfiles = await admin.read('/api/audit/trends/profiles/statistics?trendDirection=falling');
  assert.equal(noFallingProfiles.status, 200);
  assert.deepEqual(((await noFallingProfiles.json() as any).statistics), []);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?thresholdPercentagePoints=5')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/statistics?trendDirection=falling&thresholdPercentagePoints=101')).status, 400);
  const batch = await admin.read('/api/audit/trends/profiles/batch-statistics?days=2&profileId=failed-imports');
  assert.equal(batch.status, 200);
  const batchReport = await batch.json() as any;
  assert.equal(batchReport.semantics, 'distinct_audit_entry_union');
  assert.equal(batchReport.selection.profileCount, 1);
  assert.equal(batchReport.totals.total, 1);
  const batchNdjson = await admin.read('/api/audit/trends/profiles/batch-statistics?format=ndjson&profileId=failed-imports');
  assert.equal(batchNdjson.status, 200);
  assert.match(batchNdjson.headers.get('X-Subhub-Audit-Trend-Profile-Batch-SHA256') || '', /^[0-9a-f]{64}$/);
  const batchLines = (await batchNdjson.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(batchLines[0].type, 'metadata');
  assert.ok(batchLines.some((line: any) => line.type === 'daily' && line.total === 1));
  const batchSummary = await admin.read('/api/audit/trends/profiles/batch-statistics?format=json&view=summary&profileId=failed-imports');
  assert.equal(batchSummary.status, 200);
  const batchSummaryReport = await batchSummary.json() as any;
  assert.equal(batchSummaryReport.series, undefined);
  assert.equal(batchSummaryReport.totals.total, 1);
  assert.equal(batchSummaryReport.exportManifest.view, 'summary');
  const batchDaily = await admin.read('/api/audit/trends/profiles/batch-statistics?format=json&view=daily&profileId=failed-imports');
  assert.equal((await batchDaily.json() as any).totals, undefined);
  assert.equal((await admin.read('/api/audit/trends/profiles/batch-statistics?view=summary')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/batch-statistics?days=8')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/batch-statistics?profileId=bad%20id')).status, 400);
  assert.equal((await user.read('/api/audit/trends/profiles/batch-statistics')).status, 403);

  const applied = await admin.read('/api/audit/trends?profileId=failed-imports');
  assert.equal(applied.status, 200);
  const report = await applied.json() as any;
  assert.equal(report.window.periods, 2);
  assert.equal(report.filters.action, 'POST /api/nodes/import');
  assert.equal(report.totals.total, 1);
  assert.equal((await admin.read('/api/audit/trends?profileId=failed-imports&periods=1')).status, 400);
  assert.equal((await admin.read('/api/audit/trends?profileId=missing')).status, 404);
  assert.equal((await admin.read('/api/audit/trends?profileId=failed-imports&profileId=failed-imports')).status, 400);
  const attachment = await admin.read('/api/audit/trends?profileId=failed-imports&format=json');
  assert.equal(attachment.status, 200);
  assert.match(attachment.headers.get('Content-Disposition') || '', /subhub-audit-trends\.json/);
  assert.ok(attachment.headers.get('X-Subhub-Audit-Trend-SHA256'));

  const conflict = await admin.request('/api/audit/trends/profiles', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Updated imports' });
  assert.equal(conflict.status, 200);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 2, id: 'failed-imports' })).status, 409);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'failed-imports' })).status, 200);
  assert.equal((await admin.read('/api/audit/trends?profileId=failed-imports')).status, 404);
});

test('trend profile bulk edits and deletions require confirmation and commit all revisions atomically', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  for (const [index, id] of ['alpha', 'beta'].entries()) {
    const response = await admin.request('/api/audit/trends/profiles', { action: 'create', expectedStateRevision: index,
      id, name: id.toUpperCase(), query: { bucket: 'day', periods: 2 } });
    assert.equal(response.status, 200);
  }
  const staleUpdate = await admin.request('/api/audit/trends/profiles', { action: 'update-many',
    expectedStateRevision: 2, confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 1, name: 'Alpha updated' },
      { id: 'beta', expectedRevision: 9, query: { bucket: 'hour', periods: 2 } }] });
  assert.equal(staleUpdate.status, 409);
  const unchanged = await (await admin.read('/api/audit/trends/profiles?sortBy=id&order=asc')).json() as any;
  assert.equal(unchanged.state.revision, 2);
  assert.deepEqual(unchanged.state.profiles.map((profile: any) => [profile.id, profile.revision, profile.query.bucket]), [
    ['alpha', 1, 'day'], ['beta', 1, 'day'],
  ]);

  const updated = await admin.request('/api/audit/trends/profiles', { action: 'update-many',
    expectedStateRevision: 2, confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 1, name: 'Alpha updated' },
      { id: 'beta', expectedRevision: 1, query: { bucket: 'hour', periods: 2 } }] });
  assert.equal(updated.status, 200);
  const updateBody = await updated.json() as any;
  assert.equal(updateBody.state.revision, 3);
  assert.deepEqual(updateBody.result.updated.map((profile: any) => [profile.id, profile.revision]), [['alpha', 2], ['beta', 2]]);
  assert.equal((await user.request('/api/audit/trends/profiles', { action: 'delete-many', expectedStateRevision: 3,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 2 }] })).status, 403);

  const staleDelete = await admin.request('/api/audit/trends/profiles', { action: 'delete-many', expectedStateRevision: 3,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 2 }, { id: 'beta', expectedRevision: 1 }] });
  assert.equal(staleDelete.status, 409);
  const stillPresent = await (await admin.read('/api/audit/trends/profiles?sortBy=id&order=asc')).json() as any;
  assert.equal(stillPresent.state.profiles.length, 2);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'delete-many', expectedStateRevision: 3,
    confirmed: false, profiles: [{ id: 'alpha', expectedRevision: 2 }] })).status, 400);
  const deleted = await admin.request('/api/audit/trends/profiles', { action: 'delete-many', expectedStateRevision: 3,
    confirmed: true, profiles: [{ id: 'alpha', expectedRevision: 2 }, { id: 'beta', expectedRevision: 2 }] });
  assert.equal(deleted.status, 200);
  assert.equal(((await deleted.json() as any).state.revision), 4);
  assert.equal(((await (await admin.read('/api/audit/trends/profiles')).json() as any).state.profiles.length), 0);
});

test('trend profile bulk creation is admin-only, confirmed, and atomically preflights identifiers and capacity', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const profiles = [
    { id: 'alpha', name: 'Alpha', query: { bucket: 'day', periods: 2 } },
    { id: 'beta', name: 'Beta', query: { bucket: 'hour', periods: 3, statusClass: '5xx' } },
  ];
  assert.equal((await user.request('/api/audit/trends/profiles', { action: 'create-many', expectedStateRevision: 0,
    confirmed: true, profiles })).status, 403);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'create-many', expectedStateRevision: 0,
    confirmed: false, profiles })).status, 400);
  const created = await admin.request('/api/audit/trends/profiles', { action: 'create-many', expectedStateRevision: 0,
    confirmed: true, profiles });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.state.revision, 1);
  assert.deepEqual(createdBody.result.created.map((profile: any) => [profile.id, profile.revision]), [['alpha', 1], ['beta', 1]]);

  const collision = await admin.request('/api/audit/trends/profiles', { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, profiles: [{ ...profiles[0], id: 'gamma' }, profiles[1]] });
  assert.equal(collision.status, 409);
  const afterCollision = await (await admin.read('/api/audit/trends/profiles?sortBy=id&order=asc')).json() as any;
  assert.equal(afterCollision.state.revision, 1);
  assert.deepEqual(afterCollision.state.profiles.map((profile: any) => profile.id), ['alpha', 'beta']);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'create-many', expectedStateRevision: 0,
    confirmed: true, profiles: [profiles[0]] })).status, 409);
});

test('profile listing combines stored query constraints and stable pagination without changing the saved state', async () => {
  const admin = fixture('admin');
  for (const [index, id] of ['alpha', 'beta', 'gamma'].entries()) {
    assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'create', expectedStateRevision: index,
      id, name: `Imports ${id}`, query: { bucket: 'hour', periods: 2, statusClass: '4xx',
        actionPrefix: 'POST /api/nodes', seriesBy: 'status', seriesLimit: 2 } })).status, 200);
  }
  const path = '/api/v1/audit/trends/profiles?q=imports&bucket=hour&action=POST%20/api/nodes/import&statusClass=4xx&sortBy=id&order=asc&limit=1';
  const first = await (await admin.read(path)).json() as any;
  assert.equal(first.total, 3);
  assert.equal(first.nextOffset, 1);
  assert.deepEqual(first.state.profiles.map((profile: any) => profile.id), ['alpha']);
  const second = await (await admin.read(path + '&offset=1')).json() as any;
  assert.deepEqual(second.state.profiles.map((profile: any) => profile.id), ['beta']);
  assert.equal(second.state.revision, 3);
  const ranged = await (await admin.read('/api/audit/trends/profiles?periodsMin=2&periodsMax=2&seriesBy=status&seriesLimitMin=2&seriesLimitMax=2&sortBy=id&order=asc')).json() as any;
  assert.equal(ranged.total, 3);
  assert.deepEqual(ranged.state.profiles.map((profile: any) => profile.id), ['alpha', 'beta', 'gamma']);
  assert.equal((await admin.read('/api/audit/trends/profiles?periods=2&periodsMin=2')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles?seriesLimitMin=2')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles?periodsMin=3&periodsMax=2')).status, 400);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'update', expectedStateRevision: 3,
    expectedRevision: 1, id: 'gamma', name: 'Updated gamma' })).status, 200);
  const selected = await (await admin.read('/api/audit/trends/profiles?profileId=beta&profileId=gamma&revisionMin=2&revisionMax=2&sortBy=id&order=asc')).json() as any;
  assert.equal(selected.total, 1);
  assert.deepEqual(selected.state.profiles.map((profile: any) => [profile.id, profile.revision]), [['gamma', 2]]);
  assert.equal((await admin.read('/api/audit/trends/profiles?profileId=alpha&profileId=alpha')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles?revisionMin=3&revisionMax=2')).status, 400);
  const all = await (await admin.read('/api/audit/trends/profiles?sortBy=id&order=asc')).json() as any;
  assert.equal(all.state.profiles.length, 3);
  assert.equal((await admin.read('/api/audit/trends/profiles?limit=1&limit=2')).status, 400);
  const report = await (await admin.read('/api/audit/trends?profileId=alpha')).json() as any;
  assert.equal(report.breakdown.dimension, 'status');
  assert.equal(report.breakdown.limit, 2);
});

test('profile definitions export portably and import preview/merge/replace use optimistic revisions', async () => {
  const admin = fixture('admin');
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'create', expectedStateRevision: 0,
    id: 'portable-one', name: 'Portable one', query: { bucket: 'day', periods: 2, outcome: 'rejected' } })).status, 200);

  const exported = await admin.read('/api/audit/trends/profiles/export');
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('Content-Disposition') || '', /subhub-audit-trend-profiles\.json/);
  assert.ok(exported.headers.get('X-Subhub-Audit-Profile-Bundle-SHA256'));
  const bundle = await exported.json() as any;
  assert.deepEqual(Object.keys(bundle), ['version', 'scope', 'profiles']);
  assert.deepEqual(Object.keys(bundle.profiles[0]), ['id', 'name', 'query']);
  assert.doesNotMatch(JSON.stringify(bundle), /createdAt|updatedAt|revision|matchingEntries/);

  const importBundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'portable-two', name: 'Portable two', query: { bucket: 'week', periods: 2, actionPrefix: 'POST /api/' } },
  ] };
  const preview = await admin.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 1, bundle: importBundle });
  assert.equal(preview.status, 200);
  assert.equal(((await preview.json() as any).canApply), true);
  const merged = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 1, bundle: importBundle });
  assert.equal(merged.status, 200);
  const mergedBody = await merged.json() as any;
  assert.deepEqual(mergedBody.result.addedIds, ['portable-two']);
  assert.deepEqual(Object.keys(mergedBody.result), ['action', 'mode', 'addedIds', 'updatedIds', 'removedIds', 'stateRevision']);

  const collisionBundle = { ...importBundle, profiles: [
    { id: 'portable-one', name: 'Conflict', query: { bucket: 'day', periods: 1 } },
  ] };
  const collision = await admin.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 2, bundle: collisionBundle });
  const collisionPreview = await collision.json() as any;
  assert.equal(collisionPreview.canApply, false);
  assert.equal(collisionPreview.conflictStrategy, 'reject');
  assert.deepEqual(collisionPreview.plannedImports, [
    { sourceId: 'portable-one', targetId: 'portable-one', action: 'conflict' },
  ]);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 2, bundle: collisionBundle })).status, 409);

  const skipBundle = { ...importBundle, profiles: [
    ...collisionBundle.profiles,
    { id: 'portable-three', name: 'Portable three', query: { bucket: 'day', periods: 1 } },
  ] };
  const skipPreviewResponse = await admin.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 2, conflictStrategy: 'skip', bundle: skipBundle });
  const skipPreview = await skipPreviewResponse.json() as any;
  assert.equal(skipPreviewResponse.status, 200);
  assert.equal(skipPreview.canApply, true);
  assert.deepEqual(skipPreview.skippedIds, ['portable-one']);
  assert.deepEqual(skipPreview.addedIds, ['portable-three']);
  const skipped = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 2, conflictStrategy: 'skip', bundle: skipBundle });
  assert.equal(skipped.status, 200);
  const skippedBody = await skipped.json() as any;
  assert.deepEqual(skippedBody.result.skippedIds, skipPreview.skippedIds);
  assert.deepEqual(skippedBody.result.addedIds, skipPreview.addedIds);
  assert.equal(skippedBody.state.profiles.find((profile: any) => profile.id === 'portable-one').name, 'Portable one');

  const skipOnlyPreview = await admin.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 3, conflictStrategy: 'skip', bundle: collisionBundle });
  assert.equal(((await skipOnlyPreview.json() as any).issues).includes('no_changes'), true);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 3, conflictStrategy: 'skip', bundle: collisionBundle })).status, 400);

  const overwritePreviewResponse = await admin.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 3, conflictStrategy: 'overwrite', bundle: collisionBundle });
  const overwritePreview = await overwritePreviewResponse.json() as any;
  assert.equal(overwritePreviewResponse.status, 200);
  assert.equal(overwritePreview.canApply, true);
  assert.deepEqual(overwritePreview.updatedIds, ['portable-one']);
  const overwritten = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 3, conflictStrategy: 'overwrite', bundle: collisionBundle });
  assert.equal(overwritten.status, 200);
  const overwrittenBody = await overwritten.json() as any;
  assert.deepEqual(overwrittenBody.result.updatedIds, overwritePreview.updatedIds);
  assert.equal(overwrittenBody.state.profiles.find((profile: any) => profile.id === 'portable-one').name, 'Conflict');

  const unconfirmedReplace = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'replace',
    expectedStateRevision: 4, bundle: collisionBundle });
  assert.equal(unconfirmedReplace.status, 400);
  const replaced = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'replace', confirmed: true,
    expectedStateRevision: 4, bundle: collisionBundle });
  assert.equal(replaced.status, 200);
  assert.deepEqual(((await replaced.json() as any).result.removedIds), ['portable-three', 'portable-two']);
  assert.equal((await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'replace', confirmed: true,
    expectedStateRevision: 5, conflictStrategy: 'skip', bundle: collisionBundle })).status, 400);

  const csv = await admin.read('/api/audit/trends/profiles/export?format=csv');
  const csvText = await csv.clone().text();
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('Content-Disposition') || '', /subhub-audit-trend-profiles\.csv/);
  assert.match(csvText, /portable-one/);
  assert.ok(csv.headers.get('X-Subhub-Audit-Profile-Bundle-Bytes'));
  const ndjsonResponse = await admin.read('/api/audit/trends/profiles/export?format=ndjson');
  assert.equal(ndjsonResponse.status, 200);
  assert.match(ndjsonResponse.headers.get('Content-Disposition') || '', /subhub-audit-trend-profiles\.ndjson/);
  assert.equal(ndjsonResponse.headers.get('Content-Type'), 'application/x-ndjson; charset=utf-8');
  const ndjsonRecords = (await ndjsonResponse.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjsonRecords.map((record: any) => record.type), ['metadata', 'profile']);
  assert.equal(ndjsonRecords[0].scope, 'audit_trend_profile_definitions');
  assert.equal(ndjsonRecords[1].id, 'portable-one');
  const selectedBundle = await admin.read('/api/audit/trends/profiles/export?profileId=portable-one&format=json');
  assert.equal(selectedBundle.status, 200);
  assert.equal(selectedBundle.headers.get('X-Subhub-Audit-Profile-Bundle-Selected'), '1');
  assert.deepEqual(((await selectedBundle.json() as any).profiles.map((profile: any) => profile.id)), ['portable-one']);
  assert.equal((await admin.read('/api/audit/trends/profiles/export?profileId=missing')).status, 404);
  assert.equal((await admin.read('/api/audit/trends/profiles/export?profileId=portable-one&profileId=portable-one')).status, 400);

  const csvImport = fixture('admin');
  const csvPreview = await csvImport.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 0, bundle: csvText });
  assert.equal(csvPreview.status, 200);
  assert.equal(((await csvPreview.json() as any).canApply), true);
  const csvApplied = await csvImport.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 0, bundle: csvText });
  assert.equal(csvApplied.status, 200);
  assert.deepEqual(((await csvApplied.json() as any).state.profiles.map((profile: any) => profile.id)), ['portable-one']);
});

test('profile import rename plan is stable through the admin preview and one revision-guarded commit', async () => {
  const admin = fixture('admin');
  for (const [index, id] of ['shared', 'shared-import-1'].entries()) {
    const response = await admin.request('/api/audit/trends/profiles', { action: 'create', expectedStateRevision: index,
      id, name: 'Shared label', query: { bucket: 'day', periods: 1 } });
    assert.equal(response.status, 200);
  }
  const bundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles: [
    { id: 'shared', name: 'Imported name', query: { bucket: 'week', periods: 3, outcome: 'failed' } },
    { id: 'shared-import-2', name: 'Shared label', query: { bucket: 'hour', periods: 1 } },
  ] };
  const previewResponse = await admin.request('/api/audit/trends/profiles/import/preview', { mode: 'merge',
    expectedStateRevision: 2, conflictStrategy: 'rename', bundle });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as any;
  assert.equal(preview.canApply, true);
  assert.deepEqual(preview.renamedIds, [{ sourceId: 'shared', targetId: 'shared-import-3' }]);
  assert.deepEqual(preview.plannedImports, [
    { sourceId: 'shared', targetId: 'shared-import-3', action: 'rename' },
    { sourceId: 'shared-import-2', targetId: 'shared-import-2', action: 'add' },
  ]);

  const appliedResponse = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 2, conflictStrategy: 'rename', bundle });
  assert.equal(appliedResponse.status, 200);
  const applied = await appliedResponse.json() as any;
  assert.deepEqual(applied.result.renamedIds, preview.renamedIds);
  assert.deepEqual(applied.result.addedIds, preview.addedIds);
  assert.equal(applied.state.revision, preview.stateRevision + 1);
  assert.deepEqual(applied.state.profiles.map((profile: any) => profile.id).sort(),
    ['shared', 'shared-import-1', 'shared-import-2', 'shared-import-3']);
  assert.equal(applied.state.profiles.find((profile: any) => profile.id === 'shared-import-3').name, 'Imported name');
  assert.equal(applied.state.profiles.filter((profile: any) => profile.name === 'Shared label').length, 3);

  const stale = await admin.request('/api/audit/trends/profiles', { action: 'import', mode: 'merge',
    expectedStateRevision: 2, conflictStrategy: 'rename', bundle });
  assert.equal(stale.status, 409);
});

test('trend profile comparisons are admin-only, share a window, and export integrity-checked formats', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const filters = { bucket: 'day', periods: 2, outcome: 'rejected', action: 'POST /api/nodes/import' };
  for (const [index, id] of ['left-profile', 'right-profile'].entries()) {
    const response = await admin.request('/api/audit/trends/profiles', { action: 'create',
      expectedStateRevision: index, id, name: id, query: filters });
    assert.equal(response.status, 200);
  }
  assert.equal((await user.read('/api/audit/trends/profiles/comparisons')).status, 403);
  const savedPair = await admin.request('/api/audit/trends/profiles/comparisons', { action: 'create',
    expectedStateRevision: 0, id: 'saved-pair', name: 'Saved pair', leftId: 'left-profile', rightId: 'right-profile' });
  assert.equal(savedPair.status, 200);
  assert.equal(((await savedPair.json() as any).result.revision), 1);
  assert.ok(admin.events.some(event => event.action === 'POST /api/audit/trends/profiles/comparisons' && event.status === 200));
  const savedListing = await admin.read('/api/audit/trends/profiles/comparisons?q=saved&profileId=left-profile&limit=1');
  assert.equal(savedListing.status, 200);
  const savedListingBody = await savedListing.json() as any;
  assert.equal(savedListingBody.total, 1);
  assert.equal(savedListingBody.comparisons[0].id, 'saved-pair');
  assert.equal((await admin.read('/api/audit/trends/profiles/comparisons?unexpected=1')).status, 400);
  const updatedPair = await admin.request('/api/audit/trends/profiles/comparisons', { action: 'update-many',
    expectedStateRevision: 1, confirmed: true,
    comparisons: [{ id: 'saved-pair', expectedRevision: 1, name: 'Revised saved pair' }] });
  assert.equal(updatedPair.status, 200);
  const updatedPairBody = await updatedPair.json() as any;
  assert.equal(updatedPairBody.state.revision, 2);
  assert.deepEqual(updatedPairBody.result.updated.map((comparison: any) => [comparison.id, comparison.revision]), [
    ['saved-pair', 2],
  ]);
  const stalePair = await admin.request('/api/audit/trends/profiles/comparisons', { action: 'update',
    expectedStateRevision: 0, expectedRevision: 1, id: 'saved-pair', name: 'Stale name' });
  assert.equal(stalePair.status, 409);
  const path = '/api/audit/trends/profiles/compare?leftId=left-profile&rightId=right-profile&days=2&metric=rejected';
  assert.equal((await admin.read(path, false)).status, 401);
  assert.equal((await user.read(path)).status, 403);
  const jsonResponse = await admin.read(path + '&format=json');
  assert.equal(jsonResponse.status, 200);
  assert.match(jsonResponse.headers.get('Content-Disposition') || '', /subhub-audit-trend-profile-comparison\.json/);
  const jsonBytes = await jsonResponse.arrayBuffer();
  assert.equal(jsonResponse.headers.get('X-Subhub-Audit-Trend-Profile-Comparison-Bytes'), String(jsonBytes.byteLength));
  assert.equal(jsonResponse.headers.get('X-Subhub-Audit-Trend-Profile-Comparison-SHA256'),
    createHash('sha256').update(Buffer.from(jsonBytes)).digest('hex'));
  const report = JSON.parse(Buffer.from(jsonBytes).toString('utf8'));
  assert.equal(report.scope, 'retained_audit_trend_profile_comparison');
  assert.equal(report.window.days, 2);
  assert.deepEqual(report.sides.left.profile.filters, report.sides.right.profile.filters);
  assert.equal(report.summary.deltaPercentagePoints, 0);
  assert.equal(report.summary.deltaCount, 0);
  const groupedResponse = await admin.read(path + '&groupBy=action&format=json');
  assert.equal(groupedResponse.status, 200);
  const groupedReport = await groupedResponse.json() as any;
  assert.equal(groupedReport.groupBy, 'action');
  assert.ok(groupedReport.series.every((period: any) => Array.isArray(period.groups)));
  const savedRun = await admin.read('/api/audit/trends/profiles/compare?comparisonId=saved-pair&days=2&metric=rejected&format=json');
  assert.equal(savedRun.status, 200);
  const savedRunReport = await savedRun.json() as any;
  assert.equal(savedRunReport.sides.left.profile.id, 'left-profile');
  assert.equal(savedRunReport.sides.right.profile.id, 'right-profile');
  assert.equal((await admin.read('/api/audit/trends/profiles/compare?comparisonId=saved-pair&leftId=left-profile')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/compare?comparisonId=missing')).status, 404);
  const ndjsonResponse = await admin.read(path + '&format=ndjson');
  assert.equal(ndjsonResponse.status, 200);
  const lines = (await ndjsonResponse.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].type, 'metadata');
  assert.equal(lines[0].window.from, report.window.from);
  assert.equal(lines.at(-1).type, 'period');
  const csvResponse = await admin.read(path + '&format=csv');
  assert.equal(csvResponse.status, 200);
  assert.match(csvResponse.headers.get('Content-Disposition') || '', /subhub-audit-trend-profile-comparison\.csv/);
  assert.match(await csvResponse.text(), /left_profile_id.*right_profile_id.*delta_percentage_points/);

  for (const [index, id] of ['empty-left', 'empty-right'].entries()) {
    const response = await admin.request('/api/audit/trends/profiles', { action: 'create', expectedStateRevision: index + 2,
      id, name: id, query: { bucket: 'day', periods: 2, status: 599 } });
    assert.equal(response.status, 200);
  }
  const emptyComparisonResponse = await admin.read(
    '/api/audit/trends/profiles/compare?leftId=empty-left&rightId=empty-right&days=2&metric=total');
  assert.equal(emptyComparisonResponse.status, 200);
  const emptyComparison = await emptyComparisonResponse.json() as any;
  assert.equal(emptyComparison.metric, 'total');
  assert.equal(emptyComparison.summary.reason, null);
  assert.equal(emptyComparison.summary.deltaCount, 0);
  assert.equal(emptyComparison.summary.deltaPercentagePoints, null);
  assert.ok(emptyComparison.series.every((period: any) => period.comparable && period.deltaCount === 0 &&
    period.deltaPercentagePoints === null));
  assert.equal(emptyComparison.sides.left.trendEvaluation, null);
  const emptyComparisonCsv = await admin.read(
    '/api/audit/trends/profiles/compare?leftId=empty-left&rightId=empty-right&days=2&metric=total&format=csv');
  assert.equal(emptyComparisonCsv.status, 200);
  assert.match(await emptyComparisonCsv.text(), /delta_count.*delta_percentage_points/);
  assert.equal((await admin.read('/api/audit/trends/profiles/compare?leftId=left-profile')).status, 400);
  assert.equal((await admin.read('/api/audit/trends/profiles/compare?leftId=left-profile&rightId=missing')).status, 404);

  const bulkCreatedPairs = await admin.request('/api/audit/trends/profiles/comparisons', { action: 'create-many',
    expectedStateRevision: 2, confirmed: true, comparisons: [
      { id: 'second-pair', name: 'Second pair', leftId: 'left-profile', rightId: 'right-profile' },
      { id: 'third-pair', name: 'Third pair', leftId: 'right-profile', rightId: 'left-profile' },
    ] });
  assert.equal(bulkCreatedPairs.status, 200);
  const bulkCreatedBody = await bulkCreatedPairs.json() as any;
  assert.equal(bulkCreatedBody.state.revision, 3);
  assert.deepEqual(bulkCreatedBody.result.created.map((comparison: any) => comparison.id), ['second-pair', 'third-pair']);
  const deleteCommand = { action: 'delete-many', expectedStateRevision: 3, confirmed: true,
    comparisons: [{ id: 'saved-pair', expectedRevision: 2 }, { id: 'second-pair', expectedRevision: 1 },
      { id: 'third-pair', expectedRevision: 1 }] };
  const rejectedDelete = await admin.request('/api/audit/trends/profiles/comparisons', { ...deleteCommand,
    comparisons: [{ id: 'saved-pair', expectedRevision: 2 }, { id: 'second-pair', expectedRevision: 2 },
      { id: 'third-pair', expectedRevision: 1 }] });
  assert.equal(rejectedDelete.status, 409);
  assert.equal(((await (await admin.read('/api/audit/trends/profiles/comparisons')).json() as any).total), 3);
  const unconfirmedDelete = await admin.request('/api/audit/trends/profiles/comparisons', { ...deleteCommand, confirmed: false });
  assert.equal(unconfirmedDelete.status, 400);
  const deletedComparisons = await admin.request('/api/audit/trends/profiles/comparisons', deleteCommand);
  assert.equal(deletedComparisons.status, 200);
  const deletedBody = await deletedComparisons.json() as any;
  assert.deepEqual(deletedBody.result.deleted.map((comparison: any) => comparison.id), ['saved-pair', 'second-pair', 'third-pair']);
  assert.equal(deletedBody.state.revision, 4);
  assert.equal(((await (await admin.read('/api/audit/trends/profiles/comparisons')).json() as any).total), 0);
});

test('trend profiles persist atomically in Durable Object storage and survive coordinator restart', async () => {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  const clone = <Value>(value: Value): Value => structuredClone(value);
  const put = async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) values.set(key, clone(value));
  };
  const storage = {
    get: async (keys: string | string[]) => typeof keys === 'string' ? clone(values.get(keys)) :
      new Map(keys.filter(key => values.has(key)).map(key => [key, clone(values.get(key))])),
    put,
    delete: async (keys: string | string[]) => { for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key); },
    transaction: async <Value>(work: (transaction: { get: (key: string) => Promise<unknown>; put: typeof put }) => Promise<Value>) =>
      work({ get: async key => clone(values.get(key)), put }),
    getAlarm: async () => alarm,
    setAlarm: async (value: number) => { alarm = value; },
  };
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage } as unknown as DurableObjectState;
  const env = { DB: { prepare() { throw new Error('unexpected database access'); } }, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const open = async () => {
    const coordinator = new SubHubCoordinator(state, env);
    await (coordinator as any).ready;
    return (coordinator as any).application.CLOUD;
  };
  let cloud = await open();
  const created = await cloud.updateAuditTrendProfiles({ action: 'create', expectedStateRevision: 0,
    id: 'durable-profile', name: 'Durable profile', query: { bucket: 'week', periods: 2 } });
  assert.equal(created.state.revision, 1);
  const comparisonProfile = await cloud.updateAuditTrendProfiles({ action: 'create', expectedStateRevision: 1,
    id: 'durable-profile-two', name: 'Second durable profile', query: { bucket: 'day', periods: 2 } });
  assert.equal(comparisonProfile.state.revision, 2);
  const savedPair = await cloud.manageAuditTrendComparisons({ action: 'create', expectedStateRevision: 0,
    id: 'durable-pair', name: 'Durable pair', leftId: 'durable-profile', rightId: 'durable-profile-two' });
  assert.equal(savedPair.state.revision, 1);
  assert.equal(values.get('audit-trend-profiles') instanceof Object, true);
  assert.equal(values.get('audit-trend-comparisons') instanceof Object, true);
  cloud = await open();
  assert.deepEqual((await cloud.auditTrendProfiles()).state.profiles.map((profile: any) => profile.id),
    ['durable-profile', 'durable-profile-two']);
  const comparison = await cloud.auditTrendProfileComparison({ leftId: 'durable-profile', rightId: 'durable-profile-two',
    days: 1, metric: 'failed', groupBy: null, thresholdPercentagePoints: 0, format: 'json' });
  assert.equal(comparison.scope, 'retained_audit_trend_profile_comparison');
  assert.equal(comparison.summary.deltaPercentagePoints, null);
  const savedComparisons = await cloud.auditTrendProfileComparisons({ q: 'durable', profileId: null, offset: 0, limit: 32 });
  assert.equal(savedComparisons.comparisons[0].id, 'durable-pair');
  const savedComparison = await cloud.auditTrendProfileComparison({ comparisonId: 'durable-pair', days: 1,
    metric: 'failed', groupBy: null, thresholdPercentagePoints: 0, format: 'json' });
  assert.equal(savedComparison.sides.left.profile.id, 'durable-profile');
  const unchangedBeforeConflict = JSON.stringify(values.get('audit-trend-profiles'));
  await assert.rejects(cloud.updateAuditTrendProfiles({ action: 'delete', expectedStateRevision: 0,
    expectedRevision: 1, id: 'durable-profile' }), /状态版本冲突/);
  assert.equal(JSON.stringify(values.get('audit-trend-profiles')), unchangedBeforeConflict);
});
