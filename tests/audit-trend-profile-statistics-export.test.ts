import assert from 'node:assert/strict';
import test from 'node:test';
import { auditTrendProfileStatisticsDownload } from '../src/audit-trend-profile-statistics-export';
import { auditTrendProfileStatistics, updateAuditTrendProfiles } from '../src/audit-trend-profiles';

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
  assert.equal(rows[2][8], "'=Injected profile");
  assert.equal(rows.filter(row => row[0] === 'daily').length, json.statistics[0].dailyTrend.series.length);
});

test('trend profile statistics exporter rejects malformed and oversized projections', () => {
  assert.throws(() => auditTrendProfileStatisticsDownload(null, 'json'), /导出内容无效/);
  assert.throws(() => auditTrendProfileStatisticsDownload({ ...report(), statistics: Array(33).fill({}) }, 'json'), /导出内容无效/);
  assert.throws(() => auditTrendProfileStatisticsDownload(report(), 'xml' as 'json'), /导出内容无效/);
});
