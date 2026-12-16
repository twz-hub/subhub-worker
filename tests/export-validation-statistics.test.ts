import assert from 'node:assert/strict';
import test from 'node:test';
import { appendExportValidationStatistic, exportValidationStatistics, parseExportValidationStatisticsQuery,
  readExportValidationStatistics, EXPORT_VALIDATION_STATISTICS_LIMITS } from '../src/export-validation-statistics';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const event = (overrides: Record<string, unknown> = {}) => ({ ruleId: 'strict-rule', ruleRevision: 2, format: 'links' as const,
  valid: false, violations: [{ code: 'RULE_DUPLICATE_REJECTED' as const, count: 2 }], ...overrides });

test('validation statistics retain only bounded, privacy-safe rule evidence', () => {
  let state: unknown;
  for (let index = 0; index < EXPORT_VALIDATION_STATISTICS_LIMITS.entries + 1; index++) {
    const appended = appendExportValidationStatistic(state, event(), now + index);
    assert.equal(appended.appended, true);
    state = appended.state;
  }
  const read = readExportValidationStatistics(state, now + EXPORT_VALIDATION_STATISTICS_LIMITS.entries);
  assert.equal(read.degraded, false);
  assert.equal(read.state.sequence, EXPORT_VALIDATION_STATISTICS_LIMITS.entries + 1);
  assert.equal(read.state.entries.length, EXPORT_VALIDATION_STATISTICS_LIMITS.entries);
  assert.equal(read.state.entries[0].id, 2);
  assert.doesNotMatch(JSON.stringify(read.state), /body|password|server|endpoint|credential/i);
  assert.equal(appendExportValidationStatistic(state, event(), now + EXPORT_VALIDATION_STATISTICS_LIMITS.entries + 1).appended, true);
});

test('validation statistics discard expired events and fail closed on malformed state', () => {
  const oneDay = 86_400_000;
  let state: unknown = { version: 1, sequence: 1, entries: [{ ...event(), id: 1,
    at: now - EXPORT_VALIDATION_STATISTICS_LIMITS.maxAgeMs - 1 }] };
  state = appendExportValidationStatistic(state, event({ valid: true, violations: [] }), now - oneDay).state;
  const read = readExportValidationStatistics(state, now);
  assert.equal(read.degraded, false);
  assert.deepEqual(read.state.entries.map(entry => entry.id), [2]);
  const corrupt = { version: 1, sequence: 2, entries: [{ ...read.state.entries[0], address: 'private.invalid' }] };
  assert.equal(readExportValidationStatistics(corrupt, now).degraded, true);
  assert.deepEqual(readExportValidationStatistics(corrupt, now).state.entries, []);
  const report = JSON.parse(exportValidationStatistics(corrupt, { days: 7, ruleId: null, format: 'json' }, now).text);
  assert.equal(report.degraded, true);
  assert.equal(report.partial, true);
  assert.doesNotMatch(JSON.stringify(report), /private\.invalid/);
  assert.equal(appendExportValidationStatistic(corrupt, event(), now).appended, false);
});

test('statistics aggregate real rule checks by UTC day and export deterministic JSON, NDJSON and CSV', () => {
  let state: unknown;
  state = appendExportValidationStatistic(state, event(), now - 86_400_000).state;
  state = appendExportValidationStatistic(state, event({ format: 'clash', valid: true, violations: [] }), now - 1000).state;
  state = appendExportValidationStatistic(state, event({ ruleId: 'second-rule', ruleRevision: 1, valid: true, violations: [] }), now).state;
  const query = { days: 2, ruleId: null, format: 'json' as const };
  const json = exportValidationStatistics(state, query, now);
  const report = JSON.parse(json.text);
  assert.equal(report.scope, 'export_validation_statistics');
  assert.equal(report.matchingEntries, 3);
  assert.equal(report.daily.length, 3);
  assert.deepEqual(report.daily.map((row: any) => [row.day, row.ruleId, row.format, row.checks, row.valid, row.invalid]), [
    ['2026-12-15', 'strict-rule', 'links', 1, 0, 1],
    ['2026-12-16', 'second-rule', 'links', 1, 1, 0],
    ['2026-12-16', 'strict-rule', 'clash', 1, 1, 0],
  ]);
  const filtered = exportValidationStatistics(state, { ...query, ruleId: 'strict-rule' }, now);
  assert.equal(JSON.parse(filtered.text).matchingEntries, 2);
  const invalidOnly = JSON.parse(exportValidationStatistics(state, { ...query, valid: 'invalid' }, now).text);
  assert.equal(invalidOnly.matchingEntries, 1);
  assert.deepEqual(invalidOnly.filters, { ruleId: null, valid: 'invalid', violation: null });
  assert.deepEqual(invalidOnly.issues, [{ code: 'RULE_DUPLICATE_REJECTED', count: 2, entries: 1 }]);
  assert.deepEqual(invalidOnly.nextActions, [{ code: 'RULE_DUPLICATE_REJECTED', action: 'deduplicate_nodes',
    instruction: '先合并重复连接身份再导出' }]);
  const focused = JSON.parse(exportValidationStatistics(state,
    { ...query, violation: 'RULE_DUPLICATE_REJECTED' }, now).text);
  assert.equal(focused.matchingEntries, 1);
  assert.equal(focused.issues[0].code, 'RULE_DUPLICATE_REJECTED');

  const ndjson = exportValidationStatistics(state, { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n');
  assert.equal(JSON.parse(ndjson[0]).type, 'metadata');
  assert.equal(ndjson.filter(line => JSON.parse(line).type === 'entry').length, 3);
  assert.equal(ndjson.filter(line => JSON.parse(line).type === 'daily').length, 3);
  const csv = exportValidationStatistics(state, { ...query, format: 'csv' }, now).text;
  assert.ok(csv.startsWith('\uFEFF"record_type","id","at","rule_id"'));
  assert.ok(csv.includes('\r\n'));
  assert.equal(csv.split('\r\n').length, 9);
});

test('validation reports compare aligned windows and suppress deltas when retained coverage is incomplete', () => {
  let state: unknown;
  state = appendExportValidationStatistic(state, event({ valid: true, violations: [] }), now - 2 * 86_400_000).state;
  state = appendExportValidationStatistic(state, event(), now - 86_400_000).state;
  state = appendExportValidationStatistic(state, event({ valid: true, violations: [] }), now - 1000).state;
  const query = parseExportValidationStatisticsQuery(new URLSearchParams('days=1&compare=previous&format=json'));
  const report = JSON.parse(exportValidationStatistics(state, query, now).text);
  assert.deepEqual(report.summary, { checks: 1, valid: 1, invalid: 0, violations: 0 });
  assert.equal(report.comparison.complete, true);
  assert.deepEqual(report.comparison.previous, { checks: 1, valid: 0, invalid: 1, violations: 2 });
  assert.deepEqual(report.comparison.delta, { checks: 0, valid: 1, invalid: -1, violations: -2 });
  const incomplete = JSON.parse(exportValidationStatistics(state, { ...query, days: 30 }, now).text);
  assert.equal(incomplete.comparison.complete, false);
  assert.equal(incomplete.comparison.delta, null);
  assert.throws(() => parseExportValidationStatisticsQuery(new URLSearchParams('compare=yesterday')),
    /查询无效/);
});

test('comparison treats a first-ever validation sample as complete history for its window', () => {
  const state = { version: 1, sequence: 1, entries: [{ ...event({ valid: true, violations: [] }), id: 1, at: now - 1000 }] };
  const query = parseExportValidationStatisticsQuery(new URLSearchParams('days=1&compare=previous'));
  const report = JSON.parse(exportValidationStatistics(state, query, now).text);
  assert.equal(report.comparison.complete, true);
  assert.deepEqual(report.comparison.previous, { checks: 0, valid: 0, invalid: 0, violations: 0 });
  assert.deepEqual(report.comparison.delta, { checks: 1, valid: 1, invalid: 0, violations: 0 });
});

test('exact UTC window, format and rule revision filters constrain current, previous and all download formats', () => {
  const fromAt = Date.parse('2026-12-16T10:00:00.000Z');
  const throughAt = Date.parse('2026-12-16T11:00:00.000Z');
  let state: unknown;
  state = appendExportValidationStatistic(state, event({ format: 'clash', valid: false,
    violations: [{ code: 'RULE_DUPLICATE_REJECTED', count: 2 }] }), fromAt - 45 * 60_000).state;
  state = appendExportValidationStatistic(state, event({ format: 'links', valid: false,
    violations: [{ code: 'RULE_DUPLICATE_REJECTED', count: 3 }] }), fromAt - 30 * 60_000).state;
  state = appendExportValidationStatistic(state, event({ format: 'clash', ruleRevision: 2, valid: false,
    violations: [{ code: 'RULE_NODE_LIMIT', count: 1 }] }), fromAt + 30 * 60_000).state;
  state = appendExportValidationStatistic(state, event({ format: 'clash', ruleRevision: 3, valid: false,
    violations: [{ code: 'RULE_DUPLICATE_REJECTED', count: 4 }] }), throughAt).state;

  const query = parseExportValidationStatisticsQuery(new URLSearchParams(
    'from=2026-12-16T10%3A00%3A00.000Z&through=2026-12-16T11%3A00%3A00.000Z&exportFormat=clash&ruleRevision=2&compare=previous'));
  assert.deepEqual(query, { days: 1, fromAt, throughAt, ruleId: null, ruleRevision: 2, exportFormat: 'clash',
    valid: 'all', violation: null, format: 'json', compare: 'previous' });

  const jsonText = exportValidationStatistics(state, query, now).text;
  const json = JSON.parse(jsonText);
  assert.equal(json.matchingEntries, 1);
  assert.deepEqual(json.summary, { checks: 1, valid: 0, invalid: 1, violations: 1 });
  assert.deepEqual(json.filters, { ruleId: null, ruleRevision: 2, exportFormat: 'clash', valid: 'all', violation: null });
  assert.deepEqual(json.window, { from: '2026-12-16', through: '2026-12-16', fromAt: new Date(fromAt).toISOString(),
    throughAt: new Date(throughAt).toISOString(), durationMs: throughAt - fromAt + 1 });
  assert.deepEqual(json.issues, [{ code: 'RULE_NODE_LIMIT', count: 1, entries: 1 }]);
  assert.equal(json.daily.length, 1);
  assert.equal(json.comparison.previous.checks, 1);
  assert.deepEqual(json.comparison.previous, { checks: 1, valid: 0, invalid: 1, violations: 2 });
  assert.deepEqual(json.comparison.delta, { checks: 0, valid: 0, invalid: 0, violations: -1 });

  const ndjson = exportValidationStatistics(state, { ...query, format: 'ndjson' }, now).text.trimEnd()
    .split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].filters, json.filters);
  assert.equal(ndjson.filter(row => row.type === 'entry').length, 1);
  assert.equal(ndjson.filter(row => row.type === 'daily').length, 1);
  const csv = exportValidationStatistics(state, { ...query, format: 'csv' }, now).text;
  assert.ok(csv.includes(JSON.stringify(json.filters).replaceAll('"', '""')));
  assert.ok(csv.includes('RULE_NODE_LIMIT'));

  for (const invalid of [
    'from=2026-12-16T10%3A00%3A00.000Z',
    'through=2026-12-16T11%3A00%3A00.000Z',
    'from=2026-12-16T10%3A00%3A00.000Z&through=2026-12-16T11%3A00%3A00.000Z&days=1',
    'from=2026-12-16T10%3A00%3A00Z&through=2026-12-16T11%3A00%3A00.000Z',
    'from=2026-12-16T11%3A00%3A00.000Z&through=2026-12-16T10%3A00%3A00.000Z',
    'exportFormat=xml', 'ruleRevision=0', 'ruleRevision=01',
  ]) assert.throws(() => parseExportValidationStatisticsQuery(new URLSearchParams(invalid)), /查询无效/);
  assert.throws(() => exportValidationStatistics(state, { ...query, throughAt: now + 1 }, now), /查询无效/);
});

test('validation statistics query rejects duplicate, unknown and unbounded parameters', () => {
  assert.deepEqual(parseExportValidationStatisticsQuery(new URLSearchParams(
    'days=30&ruleId=rule_1&valid=invalid&violation=RULE_NODE_LIMIT&format=csv')),
    { days: 30, ruleId: 'rule_1', valid: 'invalid', violation: 'RULE_NODE_LIMIT', format: 'csv' });
  for (const value of ['days=0', 'days=31', 'days=01', 'format=xml', 'ruleId=bad%2Fid', 'valid=maybe',
    'violation=NOPE', 'days=1&days=2', 'unknown=1']) {
    assert.throws(() => parseExportValidationStatisticsQuery(new URLSearchParams(value)), /查询无效/);
  }
  assert.throws(() => exportValidationStatistics(null, { days: 0, ruleId: null, format: 'json' }, now), /查询无效/);
});
