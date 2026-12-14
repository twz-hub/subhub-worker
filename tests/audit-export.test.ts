import assert from 'node:assert/strict';
import test from 'node:test';
import { auditExport } from '../src/audit-export';
import { appendAuditLog } from '../src/audit-log';

test('audit export bounds evidence, strips secrets and emits parseable JSON and NDJSON', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/users/delete', status: 403 }, now);
  const input = { ...state, entries: state.entries.map(entry => ({ ...entry, password: 'PRIVATE_PASSWORD' })) };
  const json = JSON.parse(auditExport(input, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(json.count, 2);
  assert.deepEqual(json.summary.longestFailureRunByAction, []);
  assert.deepEqual(json.summary.longestFailureRunElapsedByAction, []);
  assert.deepEqual(json.summary.failureRunOutcomesByAction, []);
  assert.equal(json.completeHistory, false);
  assert.deepEqual(json.timeRange, { from: new Date(now - 1000).toISOString(), through: new Date(now).toISOString() });
  assert.deepEqual(json.timeRangeAgeMs, { oldest: 1000, newest: 0 });
  assert.equal(json.largestGapMs, 1000);
  assert.deepEqual(json.ageDistribution, { underOneHour: 2, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 });
  assert.equal(json.medianAgeMs, 500);
  assert.equal(json.p90AgeMs, 1000);
  assert.deepEqual(json.summary.byOutcome, { success: 1, rejected: 1, failed: 0 });
  assert.deepEqual(json.summary.byStatus, [{ status: 200, count: 1 }, { status: 403, count: 1 }]);
  assert.deepEqual(json.summary.byUtcDay, [{ day: '2026-12-12', count: 2, byOutcome: { success: 1, rejected: 1, failed: 0 } }]);
  assert.deepEqual(json.summary.byAction, [
    { action: 'POST /api/nodes/import', count: 1 },
    { action: 'POST /api/users/delete', count: 1 },
  ]);
  assert.deepEqual(json.summary.byActionOutcome, [
    { action: 'POST /api/nodes/import', success: 1, rejected: 0, failed: 0, total: 1 },
    { action: 'POST /api/users/delete', success: 0, rejected: 1, failed: 0, total: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(json), /PRIVATE_PASSWORD|password/);
  const lines = auditExport(input, new URL('https://panel.invalid/api/audit/export?format=ndjson&since=2026-12-12T12%3A00%3A00.000Z'), now)
    .text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].type, 'metadata');
  assert.equal(lines[1].action, 'POST /api/users/delete');
});

test('audit export summary follows since filter and remains bounded and deterministic', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  const result = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?since=2026-12-12T12%3A00%3A00.000Z'), now).text);
  assert.equal(result.count, 1);
  assert.deepEqual(result.timeRange, { from: new Date(now).toISOString(), through: new Date(now).toISOString() });
  assert.deepEqual(result.timeRangeAgeMs, { oldest: 0, newest: 0 });
  assert.equal(result.largestGapMs, null);
  assert.deepEqual(result.ageDistribution, { underOneHour: 1, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 });
  assert.deepEqual(result.summary, {
    byAction: [{ action: 'POST /api/restore', count: 1 }],
    byActionOutcome: [{ action: 'POST /api/restore', success: 0, rejected: 0, failed: 1, total: 1 }],
    longestFailureRunByAction: [{ action: 'POST /api/restore', count: 1,
      from: new Date(now).toISOString(), through: new Date(now).toISOString() }],
    longestFailureRunElapsedByAction: [{ action: 'POST /api/restore', count: 1, elapsedMs: 0,
      from: new Date(now).toISOString(), through: new Date(now).toISOString() }],
    failureRunOutcomesByAction: [{ action: 'POST /api/restore', followedBySuccess: 0, followedByRejection: 0,
      trailing: { count: 1, from: new Date(now).toISOString(), through: new Date(now).toISOString() } }],
    byStatus: [{ status: 500, count: 1 }],
    byOutcome: { success: 0, rejected: 0, failed: 1 },
    byUtcDay: [{ day: '2026-12-12', count: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } }],
    longestFailureRun: { count: 1, from: new Date(now).toISOString(), through: new Date(now).toISOString() },
  });
  assert.ok(result.summary.byAction.length <= 200);
});

test('audit export applies exact fixed action and outcome filters to entries and summaries', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  const result = JSON.parse(auditExport(state, new URL(
    'https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings&outcome=rejected'), now).text);
  assert.equal(result.count, 1);
  assert.deepEqual(result.filters, { since: null, action: 'POST /api/settings', outcome: 'rejected' });
  assert.deepEqual(result.summary.byOutcome, { success: 0, rejected: 1, failed: 0 });
  assert.deepEqual(result.summary.byStatus, [{ status: 403, count: 1 }]);
  assert.deepEqual(result.summary.byAction, [{ action: 'POST /api/settings', count: 1 }]);
  assert.deepEqual(result.summary.byActionOutcome, [
    { action: 'POST /api/settings', success: 0, rejected: 1, failed: 0, total: 1 },
  ]);
  assert.deepEqual(result.summary.byUtcDay, [{ day: '2026-12-12', count: 1, byOutcome: { success: 0, rejected: 1, failed: 0 } }]);
});

test('audit export daily buckets use UTC dates and deterministic ordering across midnight', () => {
  const now = Date.parse('2026-12-13T00:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, Date.parse('2026-12-12T23:59:59.000Z'));
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, Date.parse('2026-12-13T00:00:00.000Z'));
  const result = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.deepEqual(result.summary.byUtcDay, [
    { day: '2026-12-12', count: 1, byOutcome: { success: 1, rejected: 0, failed: 0 } },
    { day: '2026-12-13', count: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } },
  ]);
});

test('audit export can select all retained entries expiring within the next day', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now);
  state.entries[0].at = new Date(now - 5 * 86400000).toISOString();
  state.entries[1].at = new Date(now - 6 * 86400000).toISOString();
  state.entries[2].at = new Date(now - 7 * 86400000 + 1).toISOString();
  const result = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export?expiring=24h'), now).text);
  assert.equal(result.count, 2);
  assert.deepEqual(result.filters, { since: null, action: null, outcome: null, expiring: '24h' });
  assert.deepEqual(result.entries.map((entry: any) => entry.id), [2, 3]);
  assert.deepEqual(result.summary.byOutcome, { success: 0, rejected: 1, failed: 1 });
  assert.throws(() => auditExport(state, new URL('https://panel.invalid/api/audit/export?expiring=7d'), now),
    /^PublicError: 审计导出参数无效$/);
});

test('audit export summarizes the longest consecutive failed-operation run within filtered evidence', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 500 }, now - 5000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 502 }, now - 4000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 3000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 503 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 1000);
  const result = JSON.parse(auditExport(state, new URL(
    'https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.deepEqual(result.summary.longestFailureRun, {
    count: 2, from: new Date(now - 5000).toISOString(), through: new Date(now - 4000).toISOString(),
  });
  assert.deepEqual(result.summary.longestFailureRunByAction, [{ action: 'POST /api/settings', ...result.summary.longestFailureRun }]);
  const ndjson = auditExport(state, new URL('https://panel.invalid/api/audit/export?format=ndjson'), now);
  const metadata = JSON.parse(ndjson.text.split('\n')[0]);
  assert.deepEqual(metadata.summary.failureRunOutcomesByAction, [
    { action: 'POST /api/restore', followedBySuccess: 0, followedByRejection: 0,
      trailing: { count: 1, from: new Date(now - 1000).toISOString(), through: new Date(now - 1000).toISOString() } },
    { action: 'POST /api/settings', followedBySuccess: 1, followedByRejection: 0,
      trailing: { count: 1, from: new Date(now - 2000).toISOString(), through: new Date(now - 2000).toISOString() } },
  ]);
  assert.deepEqual(result.summary.failureRunOutcomesByAction, metadata.summary.failureRunOutcomesByAction.slice(1));
  assert.deepEqual(metadata.summary.longestFailureRunByAction, [
    { action: 'POST /api/restore', count: 1, from: new Date(now - 1000).toISOString(), through: new Date(now - 1000).toISOString() },
    ...result.summary.longestFailureRunByAction,
  ]);
  const empty = JSON.parse(auditExport(null, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(empty.summary.longestFailureRun, null);
});

test('audit export rejects invalid filters without reflecting values', () => {
  for (const query of ['format=csv', 'format=json&format=ndjson', 'since=private', 'since=2026-02-30T00:00:00.000Z',
    'action=POST%20%2Fapi%2Flogin', 'outcome=unknown', 'token=secret']) {
    assert.throws(() => auditExport(null, new URL('https://panel.invalid/api/audit/export?' + query)), /^PublicError: 审计导出参数无效$/);
  }
});

test('audit export uses a null time range when filters select no retained entries', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const result = JSON.parse(auditExport(null,
    new URL('https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.equal(result.count, 0);
  assert.deepEqual(result.timeRange, { from: null, through: null });
  assert.deepEqual(result.timeRangeAgeMs, { oldest: null, newest: null });
  assert.equal(result.largestGapMs, null);
  assert.deepEqual(result.ageDistribution, { underOneHour: 0, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 });
  assert.equal(result.medianAgeMs, null);
  assert.equal(result.p90AgeMs, null);
});

test('audit export reports the median age of only filtered retained entries', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/restore', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now - 300);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 100);
  const result = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.equal(result.count, 2);
  assert.equal(result.medianAgeMs, 200);
  assert.equal(result.p90AgeMs, 300);
});

test('audit export p90 age uses nearest rank over filtered retained evidence', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 5000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 4000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 3000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 1000);
  const result = JSON.parse(auditExport(state, new URL(
    'https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings&since=2026-12-12T11%3A59%3A56.000Z'), now).text);
  assert.equal(result.p90AgeMs, 4000);
});

test('audit export summarizes entry ages in fixed buckets over filtered retained evidence', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 500 }, now - 30 * 3_600_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 2 * 3_600_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 30 * 60_000);
  const result = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.deepEqual(result.ageDistribution, { underOneHour: 1, oneToTwentyFourHours: 1, atLeastTwentyFourHours: 1 });
});

test('audit export reports the largest timestamp gap only within filtered retained evidence', () => {
  const now = Date.parse('2026-12-12T12:00:10.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 10_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 5_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now);
  const result = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.equal(result.count, 2);
  assert.equal(result.largestGapMs, 10_000);
  assert.equal(result.entries.every((entry: { action: string }) => entry.action === 'POST /api/settings'), true);
});

test('audit export retains only the bounded seven-day evidence window', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 8 * 86400000);
  for (let index = 0; index < 205; index++) state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 205 + index);
  const exported = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(exported.entries.length, 200);
  assert.equal(exported.count, 200);
  assert.equal(exported.entries[0].id, 7);
});
