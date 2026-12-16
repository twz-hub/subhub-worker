import assert from 'node:assert/strict';
import test from 'node:test';
import { auditTrendProfileBatchStatisticsDownload, auditTrendProfileStatisticsDownload } from '../src/audit-trend-profile-statistics-export';
import { auditTrendProfileBatchStatistics, auditTrendProfileStatistics, updateAuditTrendProfiles } from '../src/audit-trend-profiles';

const now = Date.parse('2026-12-16T12:00:00.000Z');

function report() {
  const state = updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0,
    id: 'share-profile', name: '=Injected profile', query: { bucket: 'day', periods: 2 } }, now - 1000)!.state;
  const audit = { version: 1, sequence: 2, entries: [
    { id: 1, at: '2026-12-15T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 422, outcome: 'rejected' },
    { id: 2, at: '2026-12-16T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 503, outcome: 'failed' },
  ] };
  const statistics = auditTrendProfileStatistics(state, audit, now);
  return { ...statistics, filters: { days: 2, profileIds: ['share-profile'], partial: null } };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (quoted && character === '"' && source[index + 1] === '"') {
      field += '"';
      index++;
    } else if (character === '"') quoted = !quoted;
    else if (!quoted && character === ',') {
      row.push(field);
      field = '';
    } else if (!quoted && character === '\r' && source[index + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      index++;
    } else field += character;
  }
  return rows;
}

test('trend profile statistics JSON, NDJSON and CSV preserve selected profile and daily evidence', () => {
  const input = report();
  const json = JSON.parse(auditTrendProfileStatisticsDownload(input, 'json').text);
  const ndjson = auditTrendProfileStatisticsDownload(input, 'ndjson').text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0], { type: 'metadata', ...Object.fromEntries(Object.entries(json).filter(([key]) => key !== 'statistics')) });
  const exportedProfile = ndjson.find(row => row.type === 'profile');
  assert.equal(exportedProfile.id, json.statistics[0].id);
  assert.equal(exportedProfile.dailyTrend.series, undefined);
  assert.deepEqual(ndjson.filter(row => row.type === 'daily').map(({ type: _type, profileId: _profileId, ...row }) => row),
    json.statistics[0].dailyTrend.series);
  assert.equal(ndjson.length, 1 + 1 + json.statistics[0].dailyTrend.series.length);

  const csvText = auditTrendProfileStatisticsDownload(input, 'csv').text;
  const rows = parseCsv(csvText);
  assert.ok(csvText.startsWith('\uFEFF'));
  assert.equal(rows.length, 3 + json.statistics[0].dailyTrend.series.length);
  assert.ok(rows.every(row => row.length === rows[0].length));
  assert.equal(rows[0][0], 'record_type');
  assert.equal(rows[1][0], 'metadata');
  assert.equal(rows[2][0], 'profile');
  assert.equal(rows[2][9], "'=Injected profile");
  assert.equal(rows.filter(row => row[0] === 'daily').length, json.statistics[0].dailyTrend.series.length);
});

test('trend profile statistics exporter rejects malformed and oversized projections', () => {
  assert.throws(() => auditTrendProfileStatisticsDownload(null, 'json'), /导出内容无效/);
  assert.throws(() => auditTrendProfileStatisticsDownload({ ...report(), statistics: Array(33).fill({}) }, 'json'), /导出内容无效/);
  assert.throws(() => auditTrendProfileStatisticsDownload(report(), 'xml' as 'json'), /导出内容无效/);
});

test('managed statistics views produce deterministic redacted and daily-only projections', () => {
  const input = report();
  const summaryJson = JSON.parse(auditTrendProfileStatisticsDownload(input, 'json', 'summary').text);
  assert.deepEqual(summaryJson.exportManifest, { schemaVersion: 1, view: 'summary', profileCount: 1,
    matchingProfiles: 1, offset: 0, limit: 1, dailyRows: 0, records: 1, omitsEventDetails: true });
  assert.equal(summaryJson.statistics[0].lastMatch, undefined);
  assert.equal(summaryJson.statistics[0].dailyTrend.series, undefined);
  const summaryLines = auditTrendProfileStatisticsDownload(input, 'ndjson', 'summary').text.trimEnd().split('\n')
    .map(line => JSON.parse(line));
  assert.equal(summaryLines[0].exportManifest.view, 'summary');
  assert.equal(summaryLines.some(row => row.type === 'daily'), false);
  const dailyJson = JSON.parse(auditTrendProfileStatisticsDownload(input, 'json', 'daily').text);
  assert.equal(dailyJson.statistics[0].lastMatch, undefined);
  assert.equal(dailyJson.statistics[0].matchingEntries, undefined);
  assert.equal(dailyJson.statistics[0].dailyTrend.series.length, 7);
  assert.equal(dailyJson.exportManifest.dailyRows, 7);
  const dailyCsv = auditTrendProfileStatisticsDownload(input, 'csv', 'daily').text;
  assert.match(dailyCsv, /""view"":""daily""/);
  assert.equal(parseCsv(dailyCsv).filter(row => row[0] === 'daily').length, 7);
  assert.throws(() => auditTrendProfileStatisticsDownload(input, 'json', 'compact' as 'full'), /导出内容无效/);
});

test('reliability assessments survive each profile export projection', () => {
  const base = report();
  const reliabilityScore = { score: null, sampleEntries: 7, completeDays: 3, confidence: 'insufficient',
    reason: 'insufficient_samples', from: '2026-12-10', through: '2026-12-12' };
  const input = { ...base, statistics: base.statistics.map(profile => ({ ...profile, reliabilityScore })) };
  for (const view of ['full', 'summary', 'daily', 'changes'] as const) {
    const json = JSON.parse(auditTrendProfileStatisticsDownload(input, 'json', view).text);
    assert.deepEqual(json.statistics[0].reliabilityScore, reliabilityScore);
    const ndjson = auditTrendProfileStatisticsDownload(input, 'ndjson', view).text.trimEnd().split('\n')
      .map(line => JSON.parse(line));
    assert.deepEqual(ndjson.find(row => row.type === 'profile').reliabilityScore, reliabilityScore);
    const csv = parseCsv(auditTrendProfileStatisticsDownload(input, 'csv', view).text);
    const columns = csv[0];
    const profileRow = csv.find(row => row[0] === 'profile')!;
    assert.equal(profileRow[columns.indexOf('score_confidence')], 'insufficient');
    assert.equal(profileRow[columns.indexOf('score_reason')], 'insufficient_samples');
    assert.ok(csv.every(row => row.length === columns.length));
  }
  assert.throws(() => auditTrendProfileStatisticsDownload({ ...input, statistics: input.statistics.map(profile => ({
    ...profile, reliabilityScore: { ...reliabilityScore, score: 101 },
  })) }, 'json'), /导出内容无效/);
});

test('anomaly assessments remain visible in JSON, NDJSON and CSV statistics views', () => {
  const base = report();
  const anomaly = { previousPeriod: '2026-12-14', currentPeriod: '2026-12-15', outcome: 'failed',
    previousEntries: 10, currentEntries: 10, previousRatePercentage: 0, currentRatePercentage: 80,
    changePercentagePoints: 80, direction: 'spike' };
  const assessment = { direction: 'any', outcome: 'failed', thresholdPercentagePoints: 50,
    minEntries: 5, evaluatedPairs: 1,
    skippedPairs: { missingDay: 0, incompleteEvidence: 1, insufficientSamples: 2 } };
  const input = { ...base, statistics: base.statistics.map(profile => ({ ...profile,
    anomalies: [anomaly], anomalyAssessment: assessment })) };
  const formats = ['json', 'ndjson', 'csv'] as const;
  for (const view of ['full', 'summary', 'daily'] as const) {
    const expectedProfile = JSON.parse(auditTrendProfileStatisticsDownload(input, 'json', view).text).statistics[0];
    assert.deepEqual(expectedProfile.anomalies, [anomaly]);
    assert.deepEqual(expectedProfile.anomalyAssessment, assessment);
    for (const format of formats) {
      const download = auditTrendProfileStatisticsDownload(input, format, view);
      if (format === 'json') continue;
      if (format === 'ndjson') {
        const profile = download.text.trimEnd().split('\n').map(line => JSON.parse(line))
          .find(record => record.type === 'profile');
        assert.deepEqual(profile.anomalies, expectedProfile.anomalies);
        assert.deepEqual(profile.anomalyAssessment, expectedProfile.anomalyAssessment);
        continue;
      }
      const rows = parseCsv(download.text);
      const profileRow = rows.find(row => row[0] === 'profile')!;
      const columns = rows[0];
      assert.deepEqual(JSON.parse(profileRow[columns.indexOf('anomalies')]), expectedProfile.anomalies);
      assert.deepEqual(JSON.parse(profileRow[columns.indexOf('anomaly_assessment')]), expectedProfile.anomalyAssessment);
    }
  }
});

test('changes view exports only adjacent complete UTC-day deltas in every format', () => {
  const base = report();
  const dailyRow = (period: string, partial: boolean, total: number, byOutcome: Record<string, number>,
    byStatus: Array<{ key: string; count: number }>, byAction: Array<{ key: string; count: number }>) => ({
    period, from: `${period}T00:00:00.000Z`, through: `${period}T23:59:59.999Z`, partial, total,
    byOutcome, byStatus, byAction,
  });
  const statistics = base.statistics.map(profile => ({ ...profile, dailyTrend: { ...profile.dailyTrend,
    series: [
      dailyRow('2026-12-13', false, 5, { success: 4, rejected: 1, failed: 0 },
        [{ key: '200', count: 4 }, { key: '422', count: 1 }],
        [{ key: 'GET /api/nodes', count: 4 }, { key: 'POST /api/nodes/import', count: 1 }]),
      dailyRow('2026-12-14', false, 6, { success: 3, rejected: 1, failed: 2 },
        [{ key: '200', count: 3 }, { key: '422', count: 1 }, { key: '503', count: 2 }],
        [{ key: 'DELETE /api/nodes', count: 2 }, { key: 'GET /api/nodes', count: 3 },
          { key: 'POST /api/nodes/import', count: 1 }]),
      dailyRow('2026-12-15', true, 9, { success: 9, rejected: 0, failed: 0 },
        [{ key: '200', count: 9 }], [{ key: 'GET /api/nodes', count: 9 }]),
      dailyRow('2026-12-17', false, 2, { success: 0, rejected: 0, failed: 2 },
        [{ key: '503', count: 2 }], [{ key: 'DELETE /api/nodes', count: 2 }]),
    ] } }));
  const input = { ...base, statistics };
  const json = JSON.parse(auditTrendProfileStatisticsDownload(input, 'json', 'changes').text);
  assert.deepEqual(json.exportManifest, { schemaVersion: 1, view: 'changes', profileCount: 1,
    matchingProfiles: 1, offset: 0, limit: 1, dailyRows: 1, records: 2, omitsEventDetails: true });
  const profile = json.statistics[0];
  assert.deepEqual(Object.keys(profile).sort(), ['changes', 'id', 'name', 'revision']);
  assert.deepEqual(profile.changes, [{ previousPeriod: '2026-12-13', currentPeriod: '2026-12-14',
    previousTotal: 5, currentTotal: 6, deltaTotal: 1,
    deltaByOutcome: { success: -1, rejected: 0, failed: 2 },
    deltaByStatus: [{ key: '200', delta: -1 }, { key: '503', delta: 2 }],
    deltaByAction: [{ key: 'DELETE /api/nodes', delta: 2 }, { key: 'GET /api/nodes', delta: -1 }] }]);

  const ndjson = auditTrendProfileStatisticsDownload(input, 'ndjson', 'changes').text.trimEnd().split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(ndjson.map(row => row.type), ['metadata', 'profile', 'change']);
  assert.deepEqual(Object.keys(ndjson[1]).sort(), ['id', 'name', 'revision', 'type']);
  assert.equal(ndjson[2].profileId, profile.id);
  assert.deepEqual(ndjson[2].deltaByStatus, profile.changes[0].deltaByStatus);

  const csv = parseCsv(auditTrendProfileStatisticsDownload(input, 'csv', 'changes').text);
  assert.deepEqual(csv.slice(1).map(row => row[0]), ['metadata', 'profile', 'change']);
  const columns = csv[0];
  const changeRow = csv.find(row => row[0] === 'change')!;
  assert.equal(changeRow[columns.indexOf('delta_total')], '1');
  assert.deepEqual(JSON.parse(changeRow[columns.indexOf('delta_by_outcome')]), profile.changes[0].deltaByOutcome);
  assert.deepEqual(JSON.parse(changeRow[columns.indexOf('delta_by_action')]), profile.changes[0].deltaByAction);
});

test('statistics export rejects malformed daily evidence before producing a changes projection', () => {
  const input = report();
  const profile = input.statistics[0];
  const first = profile.dailyTrend.series[0];
  const malformed = { ...input, statistics: [{ ...profile, dailyTrend: { ...profile.dailyTrend,
    series: [{ ...first, total: -1 }] } }] };
  assert.throws(() => auditTrendProfileStatisticsDownload(malformed, 'json', 'changes'), /导出内容无效/);
  assert.throws(() => auditTrendBatchView('changes'), /批量统计导出内容无效/);
});

function auditTrendBatchView(view: 'changes') {
  const state = updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0,
    id: 'batch-view', name: 'Batch view', query: { bucket: 'day', periods: 2 } }, now - 1000)!.state;
  const audit = { version: 1, sequence: 0, entries: [] };
  return auditTrendProfileBatchStatisticsDownload(auditTrendProfileBatchStatistics(state, audit,
    { days: 2, profileIds: ['batch-view'], format: null }, now), 'json', view as never);
}

test('batch statistics exports preserve the distinct-event union and integrity projection', () => {
  const state = updateAuditTrendProfiles(null, { action: 'create', expectedStateRevision: 0,
    id: 'batch-profile', name: 'Batch profile', query: { bucket: 'day', periods: 2 } }, now - 1000)!.state;
  const audit = { version: 1, sequence: 2, entries: [
    { id: 1, at: '2026-12-15T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/import', status: 422, outcome: 'rejected' },
    { id: 2, at: '2026-12-16T10:00:00.000Z', actor: 'admin', action: 'POST /api/nodes/delete', status: 503, outcome: 'failed' },
  ] };
  const input = auditTrendProfileBatchStatistics(state, audit, { days: 2, profileIds: ['batch-profile'], format: null }, now);
  const json = JSON.parse(auditTrendProfileBatchStatisticsDownload(input, 'json').text);
  assert.equal(json.exportManifest.schemaVersion, 1);
  assert.equal(json.exportManifest.records, 2);
  assert.equal(json.exportManifest.view, 'full');
  assert.equal(json.totals.total, 2);
  const ndjson = auditTrendProfileBatchStatisticsDownload(input, 'ndjson').text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjson[0].type, 'metadata');
  assert.equal(ndjson[0].exportManifest.matchedEntries, 2);
  assert.equal(ndjson.filter(row => row.type === 'daily').length, 2);
  const csv = auditTrendProfileBatchStatisticsDownload(input, 'csv').text;
  assert.equal(parseCsv(csv).filter(row => row[0] === 'daily').length, 2);
  const summary = JSON.parse(auditTrendProfileBatchStatisticsDownload(input, 'json', 'summary').text);
  assert.equal(summary.exportManifest.dailyRows, 0);
  assert.equal(summary.series, undefined);
  assert.equal(summary.totals.total, 2);
  const summaryNdjson = auditTrendProfileBatchStatisticsDownload(input, 'ndjson', 'summary').text.trimEnd()
    .split('\n').map(line => JSON.parse(line));
  assert.equal(summaryNdjson.length, 1);
  assert.equal(summaryNdjson[0].type, 'metadata');
  const daily = JSON.parse(auditTrendProfileBatchStatisticsDownload(input, 'json', 'daily').text);
  assert.equal(daily.totals, undefined);
  assert.equal(daily.series.length, 2);
  const dailyCsv = parseCsv(auditTrendProfileBatchStatisticsDownload(input, 'csv', 'daily').text);
  assert.equal(dailyCsv[1][7], '');
  assert.equal(dailyCsv.filter(row => row[0] === 'daily').length, 2);
  assert.throws(() => auditTrendProfileBatchStatisticsDownload(null, 'json'), /导出内容无效/);
  assert.throws(() => auditTrendProfileBatchStatisticsDownload(input, 'json', 'compact' as 'full'), /导出内容无效/);
});
