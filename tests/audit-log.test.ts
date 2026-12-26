import assert from 'node:assert/strict';
import test from 'node:test';
import { auditExport } from '../src/audit-export.ts';
import { appendAuditLog, auditActionCoverage, auditLogPage, normalizeAuditLog, AUDIT_RETENTION_MS, isAuditedAction } from '../src/audit-log.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const recentWindow = { since: '2026-12-11T12:00:00.000Z', until: '2026-12-12T12:00:00.000Z' };
const noRecentActivity = { ...recentWindow, entries: 0, byOutcome: { success: 0, rejected: 0, failed: 0 }, byAction: [] };

test('administrator mutation audit coverage includes every fixed retention and subscription change route', () => {
  const expected = [
    'POST /api/rate-limits/alerts/report-subscriptions/retry-policy',
    'POST /api/rate-limits/alerts/report-subscriptions',
    'POST /api/export/plans/history/retention-alerts/batch',
    'POST /api/export/plans/history/retention-alert-strategies',
    'POST /api/export/plans/history/retention-alert-strategies/apply',
    'POST /api/export/plans/history/retention-integrity/scheduler',
    'POST /api/export/plans/history/retention-integrity/run',
    'POST /api/export/plans/history/retention-integrity/recover',
    'POST /api/audit/filter-presets/restore',
    'POST /api/subs/sync/preview',
  ];
  for (const action of expected) assert.equal(isAuditedAction(action), true, action);
  const coverage = auditActionCoverage(now);
  assert.equal(coverage.scope, 'admin_audit_action_coverage');
  assert.equal(coverage.generatedAt, new Date(now).toISOString());
  assert.equal(coverage.totalActions, coverage.actions.length);
  assert.equal(coverage.mutationActions + coverage.readActions, coverage.totalActions);
  assert.ok(coverage.actions.some(entry => entry.action === expected[0] && entry.kind === 'mutation'));
  assert.ok(coverage.actions.some(entry => entry.action === 'POST /api/backups/compare/evidence/attestation/verify' && entry.kind === 'read'));
  assert.deepEqual(coverage.guarantees, {
    statusRecordedOnSuccessAndFailure: true,
    queryAndRequestBodyExcluded: true,
    aliasesShareCanonicalAction: true,
    rateLimitDenialsCanBeRecorded: true,
    retention: { maxEntries: 200, maxAgeDays: 7 },
  });
});

test('backup comparison attestation exports and checks are auditable actions', () => {
  assert.equal(isAuditedAction('GET /api/backups/compare/evidence/attestation'), true);
  assert.equal(isAuditedAction('GET /api/backups/compare/evidence/attestation/keys'), true);
  assert.equal(isAuditedAction('POST /api/backups/compare/evidence/attestation/verify'), true);
});

test('recovery-point listing records the fixed route but excludes pagination values', () => {
  const action = 'GET /api/backups';
  assert.equal(isAuditedAction(action), true);
  const state = appendAuditLog(null, { action, status: 200 }, now);
  assert.deepEqual(state.entries.map(({ action: recordedAction, status }) => ({ action: recordedAction, status })),
    [{ action, status: 200 }]);
});

test('recovery drill timeline downloads are auditable', () => {
  assert.equal(isAuditedAction('GET /api/backups/recovery-drill/events'), true);
});

test('backup protection reads and changes are fixed-path audit actions', () => {
  const read = 'GET /api/backups/protections';
  const change = 'POST /api/backups/protections';
  assert.equal(isAuditedAction(read), true);
  assert.equal(isAuditedAction(change), true);
  const state = appendAuditLog(null, { action: change, status: 409 }, now);
  assert.deepEqual(state.entries.map(({ action, status, outcome }) => ({ action, status, outcome })),
    [{ action: change, status: 409, outcome: 'rejected' }]);
});

test('staged sync history export records only its fixed route action', () => {
  const action = 'GET /api/subs/sync/staged/history/export';
  assert.equal(isAuditedAction(action), true);
  const state = appendAuditLog(null, { action, status: 429 }, now);
  assert.deepEqual(state.entries.map(({ action: recordedAction, status, outcome }) =>
    ({ action: recordedAction, status, outcome })), [{ action, status: 429, outcome: 'rejected' }]);
});

test('audit retention is bounded, ordered, paginated and expiry removes old entries', () => {
  let state = normalizeAuditLog(undefined, now);
  for (let index = 0; index < 205; index++) state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now + index);
  assert.equal(state.entries.length, 200);
  assert.equal(state.entries[0].id, 6);
  const first = auditLogPage(JSON.parse(JSON.stringify(state)), new URL('https://panel.invalid/api/audit?limit=2'), now + 205);
  assert.deepEqual(first.retention, { maxEntries: 200, maxAgeDays: 7, retainedEntries: 200, capacityPercent: 100,
    sequenceGaps: { adjacentGapCount: 0, omittedIdCount: 0, largestGap: null },
    expiringWithin24Hours: 0, expiringByOutcome: { success: 0, rejected: 0, failed: 0 }, expiringByAction: [],
    recentActivity: { since: '2026-12-11T12:00:00.205Z', until: '2026-12-12T12:00:00.205Z',
      entries: 200, byOutcome: { success: 200, rejected: 0, failed: 0 },
      byAction: [{ action: 'POST /api/settings', count: 200 }] },
    expiryByAction: [{ action: 'POST /api/settings', retained: 200, expiringWithin24Hours: 0,
      nextExpiryAt: new Date(now + AUDIT_RETENTION_MS + 5).toISOString() }],
    expiringThrough: null, nextExpiryAt: null, oldestEntryAgeMs: 200 });
  assert.deepEqual(first.entries.map(entry => entry.id), [205, 204]);
  assert.equal(first.matchingEntries, 200);
  assert.equal(first.nextCursor, '204');
  const second = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=2&before=204'), now + 205);
  assert.deepEqual(second.entries.map(entry => entry.id), [203, 202]);
  const full = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=1'), now + 205 + 6 * 86_400_000);
  assert.equal(full.retention.expiringWithin24Hours, 200);
  assert.deepEqual(full.retention.expiringByAction, [{ action: 'POST /api/settings', count: 200 }]);
  assert.deepEqual(full.retention.expiryByAction, [{ action: 'POST /api/settings', retained: 200,
    expiringWithin24Hours: 200, nextExpiryAt: new Date(now + AUDIT_RETENTION_MS + 5).toISOString() }]);
  assert.equal(full.retention.expiringThrough, new Date(now + 204).toISOString());
  assert.equal(normalizeAuditLog(state, now + AUDIT_RETENTION_MS + 300).entries.length, 0);
});

test('audit retention reports bounded evidence expiring within one day', () => {
  const state = normalizeAuditLog({ version: 1, sequence: 3, entries: [
    { id: 1, at: new Date(now - AUDIT_RETENTION_MS + 60_000).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 2, at: new Date(now - AUDIT_RETENTION_MS + 24 * 60 * 60_000 + 60_000).toISOString(), action: 'POST /api/settings', status: 403 },
    { id: 3, at: new Date(now - AUDIT_RETENTION_MS + 24 * 60 * 60_000 + 60_000).toISOString(), action: 'POST /api/restore', status: 503 },
  ] }, now);
  const result = auditLogPage(state, new URL('https://panel.invalid/api/audit'), now);
  assert.equal(result.retention.expiringWithin24Hours, 1);
  assert.equal(result.retention.retainedEntries, 3);
  assert.deepEqual(result.retention.recentActivity, noRecentActivity);
  assert.equal(result.retention.oldestEntryAgeMs, AUDIT_RETENTION_MS - 60_000);
  assert.deepEqual(result.retention.expiringByOutcome, { success: 1, rejected: 0, failed: 0 });
  assert.equal(result.retention.nextExpiryAt, new Date(now + 60_000).toISOString());
  assert.deepEqual(result.retention.expiringByAction, [{ action: 'POST /api/settings', count: 1 }]);
  assert.deepEqual(result.retention.expiryByAction, [
    { action: 'POST /api/restore', retained: 1, expiringWithin24Hours: 0, nextExpiryAt: new Date(now + 86_460_000).toISOString() },
    { action: 'POST /api/settings', retained: 2, expiringWithin24Hours: 1, nextExpiryAt: new Date(now + 60_000).toISOString() },
  ]);
  assert.equal(result.retention.expiringThrough, state.entries[0].at);
});

test('expiring actions cover all retained evidence independently of pagination and reproduce the export at the 24-hour boundary', () => {
  const expiry = (remainingMs: number) => new Date(now - AUDIT_RETENTION_MS + remainingMs).toISOString();
  const state = { version: 1, entries: [
    { id: 1, at: expiry(0), action: 'POST /api/restore', status: 500 },
    { id: 2, at: expiry(86_400_000), action: 'POST /api/settings', status: 200 },
    { id: 3, at: expiry(86_400_001), action: 'POST /api/settings', status: 500 },
    { id: 4, at: expiry(1), action: 'POST /api/settings', status: 403 },
    { id: 5, at: expiry(86_400_000), action: 'GET /api/backup', status: 503 },
    { id: 6, at: expiry(30), action: 'PRIVATE_ACTION', status: 200 },
  ] };
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?outcome=failed&before=3&limit=1'), now);
  assert.deepEqual(page.entries, []);
  assert.equal(page.matchingEntries, 2);
  const { retention } = page;
  assert.equal(retention.retainedEntries, 4);
  assert.deepEqual(retention.recentActivity, noRecentActivity);
  assert.equal(retention.expiringWithin24Hours, 3);
  assert.equal(retention.nextExpiryAt, new Date(now + 1).toISOString());
  assert.equal(retention.expiringThrough, expiry(86_400_000));
  assert.deepEqual(retention.expiringByAction, [{ action: 'GET /api/backup', count: 1 }, { action: 'POST /api/settings', count: 2 }]);
  assert.deepEqual(retention.expiryByAction, [
    { action: 'GET /api/backup', retained: 1, expiringWithin24Hours: 1, nextExpiryAt: new Date(now + 86_400_000).toISOString() },
    { action: 'POST /api/settings', retained: 3, expiringWithin24Hours: 2, nextExpiryAt: new Date(now + 1).toISOString() },
  ]);
  assert.deepEqual(retention.expiringByOutcome, { success: 1, rejected: 1, failed: 1 });
  const query = new URLSearchParams({ until: retention.expiringThrough });
  const result = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}`), now);
  assert.deepEqual(result.filters, { until: retention.expiringThrough, action: null, outcome: null });
  assert.deepEqual(result.entries.map(entry => entry.id), [5, 4, 2]);
  const url = new URL(`https://panel.invalid/api/audit/export?${query}`);
  const exported = JSON.parse(auditExport(state, url, now).text);
  assert.equal(exported.count, retention.expiringWithin24Hours);
  assert.deepEqual(exported.filters, { since: null, ...result.filters });
  assert.deepEqual(exported.summary.byAction, retention.expiringByAction);
  assert.deepEqual(exported.summary.byOutcome, retention.expiringByOutcome);
  assert.deepEqual(exported.entries, [...result.entries].reverse());
  url.searchParams.set('format', 'ndjson');
  const [metadata, ...rows] = auditExport(state, url, now).text.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(metadata.filters, exported.filters);
  assert.deepEqual(metadata.summary, exported.summary);
  assert.deepEqual(rows, exported.entries.map((entry: object) => ({ type: 'entry', ...entry })));
});

test('empty audit retention reports unknown oldest-entry age', () => {
  const result = auditLogPage(undefined, new URL('https://panel.invalid/api/audit'), now);
  assert.equal(result.matchingEntries, 0);
  assert.deepEqual(result.matchingSummary, { byAction: [], byStatus: [], byUtcDay: [],
    byActionOutcome: [], byOutcome: { success: 0, rejected: 0, failed: 0 }, longestFailureRun: null,
    longestFailureRunByAction: [], longestFailureRunElapsedByAction: [], failureRunOutcomesByAction: [] });
  assert.equal(result.retention.oldestEntryAgeMs, null);
  assert.equal(result.retention.nextExpiryAt, null);
  assert.deepEqual(result.retention.expiringByAction, []);
  assert.deepEqual(result.retention.expiryByAction, []);
  assert.deepEqual(result.retention.recentActivity, noRecentActivity);
  assert.equal(result.retention.expiringThrough, null);
});

test('recent audit activity covers the inclusive 24-hour window independently of filters and pagination', () => {
  const state = { version: 1, sequence: 5, entries: [
    { id: 1, at: new Date(now - 86_400_001).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 2, at: new Date(now - 86_400_000).toISOString(), action: 'POST /api/settings', status: 403 },
    { id: 3, at: new Date(now - 60_000).toISOString(), action: 'POST /api/restore', status: 503 },
    { id: 4, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 5, at: new Date(now + 1).toISOString(), action: 'POST /api/settings', status: 200 },
  ] };
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?action=POST%20%2Fapi%2Fsettings&before=4&limit=1'), now);
  assert.deepEqual(page.entries.map(entry => entry.id), [2]);
  assert.deepEqual(page.retention.recentActivity, { ...recentWindow, entries: 3, byOutcome: { success: 1, rejected: 1, failed: 1 },
    byAction: [{ action: 'POST /api/restore', count: 1 }, { action: 'POST /api/settings', count: 2 }] });
});

test('retained sequence gaps use audit ID order, ignore the unobserved prefix, and stay exact at safe integer limits', () => {
  const state = { version: 1, sequence: Number.MAX_SAFE_INTEGER, entries: [
    { id: 10, at: new Date(now - 3).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: Number.MAX_SAFE_INTEGER, at: new Date(now - 1).toISOString(), action: 'POST /api/restore', status: 500 },
    { id: 12, at: new Date(now - 2).toISOString(), action: 'POST /api/settings', status: 200 },
  ] };
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=1&action=POST%20%2Fapi%2Frestore'), now);
  assert.deepEqual(page.entries.map(entry => entry.id), [Number.MAX_SAFE_INTEGER]);
  assert.deepEqual(page.retention.sequenceGaps, {
    adjacentGapCount: 2,
    omittedIdCount: Number.MAX_SAFE_INTEGER - 12,
    largestGap: Number.MAX_SAFE_INTEGER - 12,
  });
  const first = auditLogPage({ version: 1, entries: [
    { id: 3, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200 },
  ] }, new URL('https://panel.invalid/api/audit'), now);
  assert.deepEqual(first.retention.sequenceGaps, { adjacentGapCount: 0, omittedIdCount: 0, largestGap: null });
  const empty = auditLogPage(undefined, new URL('https://panel.invalid/api/audit'), now);
  assert.deepEqual(empty.retention.sequenceGaps, { adjacentGapCount: 0, omittedIdCount: 0, largestGap: null });
});

test('audit normalization rejects rolled calendar dates instead of recording a different day', () => {
  const checkedAt = Date.parse('2026-03-03T12:00:00.000Z');
  for (const at of ['2026-02-29T12:00:00.000Z', '2026-02-30T12:00:00.000Z',
    '2026-02-30T20:00:00.000+08:00', '2026-02-30T04:00:00.000-08:00']) {
    const state = normalizeAuditLog({ version: 1, sequence: 1, entries: [
      { id: 1, at, action: 'POST /api/settings', status: 200 },
    ] }, checkedAt);
    assert.deepEqual(state.entries, [], at);
    assert.equal(state.sequence, 1);
  }
});

test('audit normalization preserves leap days, milliseconds and offsets crossing UTC dates', () => {
  for (const [at, expected, checkedAt] of [
    ['2024-02-29T20:00:00.123+08:00', '2024-02-29T12:00:00.123Z', '2024-03-02T12:00:00.000Z'],
    ['2026-02-28T23:30:00.000-02:00', '2026-03-01T01:30:00.000Z', '2026-03-03T12:00:00.000Z'],
    ['2026-02-28T24:00:00.000Z', '2026-03-01T00:00:00.000Z', '2026-03-03T12:00:00.000Z'],
  ]) {
    const state = normalizeAuditLog({ version: 1, sequence: 1, entries: [
      { id: 1, at, action: 'POST /api/settings', status: 200 },
    ] }, Date.parse(checkedAt));
    assert.deepEqual(state.entries.map(entry => entry.at), [expected], at);
  }
});

test('audit normalization strips arbitrary payload and only retains fixed actions and result metadata', () => {
  const state = normalizeAuditLog({ version: 1, sequence: 5, entries: [
    { id: 2, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 403, actor: 'PRIVATE_USERNAME', detail: 'PRIVATE_PASSWORD' },
    { id: 3, at: new Date(now).toISOString(), action: 'PRIVATE_URL', status: 200 },
    { id: 4, at: new Date(now + 1).toISOString(), action: 'POST /api/settings', status: 200 },
  ] }, now);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].outcome, 'rejected');
  assert.equal(state.entries[0].actor, 'admin');
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE/);
  assert.deepEqual(appendAuditLog(state, { action: 'POST /api/login', status: 200 }, now), state);
  assert.equal(appendAuditLog(state, { action: 'POST /api/settings', status: 503 }, now).entries[1].outcome, 'failed');
  for (const query of ['limit=0', 'limit=101', 'before=0', 'before=9007199254740999', 'limit=1&limit=2', 'unknown=x']) {
    assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?' + query), now), /审计/);
  }
});

test('audit pagination filters by fixed action and outcome before applying its cursor', () => {
  let state = normalizeAuditLog(undefined, now);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now + 1);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now + 2);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now + 3);
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=1&action=POST%20%2Fapi%2Fsettings&outcome=rejected'), now + 4);
  assert.deepEqual(page.entries.map(entry => entry.id), [4]);
  assert.equal(page.matchingEntries, 2);
  assert.deepEqual(page.filters, { action: 'POST /api/settings', outcome: 'rejected' });
  const next = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=1&before=4&action=POST%20%2Fapi%2Fsettings&outcome=rejected'), now + 4);
  assert.deepEqual(next.entries.map(entry => entry.id), [3]);
  assert.equal(next.matchingEntries, 2);
  for (const query of ['action=POST%20%2Fapi%2Flogin', 'outcome=unknown', 'action=POST%20%2Fapi%2Fsettings&action=POST%20%2Fapi%2Frestore']) {
    assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?' + query), now + 3), /审计/);
  }
});

test('audit query and export apply an exact HTTP status filter before pagination', () => {
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 3);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 201 }, now - 2);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 1);
  const query = new URLSearchParams({ action: 'POST /api/settings', status: '200' });
  const page = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&limit=1`), now);
  const exported = JSON.parse(auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now).text);
  assert.equal(page.matchingEntries, 1);
  assert.deepEqual(page.entries.map(entry => entry.id), [1]);
  assert.deepEqual(page.filters, { action: 'POST /api/settings', outcome: null, status: 200 });
  assert.equal(exported.count, page.matchingEntries);
  assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [1]);
  assert.deepEqual(exported.filters, { since: null, action: 'POST /api/settings', outcome: null, status: 200 });
  for (const status of ['', '99', '099', '600', '200.0', '+200', '2e2', 'PRIVATE']) {
    assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?status=${encodeURIComponent(status)}`), now),
      /^PublicError: 审计查询参数无效$/);
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?status=${encodeURIComponent(status)}`), now),
      /^PublicError: 审计导出参数无效$/);
  }
  assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?status=200&status=200'), now),
    /^PublicError: 审计查询参数无效$/);
  assert.throws(() => auditExport(state, new URL('https://panel.invalid/api/audit/export?status=200&status=200'), now),
    /^PublicError: 审计导出参数无效$/);
});

test('audit query and export intersect bounded OR filters before pagination', () => {
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 6);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now - 5);
  state = appendAuditLog(state, { action: 'POST /api/nodes/import', status: 500 }, now - 4);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 503 }, now - 3);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 200 }, now - 2);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 404 }, now - 1);

  const query = new URLSearchParams({ actions: 'POST /api/restore,POST /api/settings',
    outcomes: 'rejected,success', statuses: '404,200,403' });
  const page = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&limit=2`), now);
  assert.equal(page.matchingEntries, 4);
  assert.deepEqual(page.entries.map(entry => entry.id), [6, 5]);
  assert.deepEqual(page.filters, { action: null, actions: ['POST /api/restore', 'POST /api/settings'], outcome: null,
    outcomes: ['success', 'rejected'], statuses: [200, 403, 404] });

  const exported = JSON.parse(auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now).text);
  assert.equal(exported.count, 4);
  assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [1, 2, 5, 6]);
  assert.deepEqual(exported.filters, { since: null, ...page.filters });

  const intersected = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&statusClass=2xx`), now);
  assert.deepEqual(intersected.entries.map(entry => entry.id), [5, 1]);
  for (const invalidQuery of [
    'actions=', 'actions=POST%20%2Fapi%2Fsettings,POST%20%2Fapi%2Fsettings', 'actions=POST%20%2Fapi%2Fprivate',
    'actions=POST%20%2Fapi%2Fsettings&actions=POST%20%2Fapi%2Frestore',
    'action=POST%20%2Fapi%2Fsettings&actions=POST%20%2Fapi%2Fsettings',
    'outcomes=success,success', 'outcomes=unknown', 'outcome=success&outcomes=success,rejected',
    'statuses=200,200', 'statuses=99', 'statuses=200&status=200', 'statuses=200,',
  ]) {
    assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?${invalidQuery}`), now),
      /^PublicError: 审计查询参数无效$/);
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?${invalidQuery}`), now),
      /^PublicError: 审计导出参数无效$/);
  }
});

test('audit method filter applies to entries, summaries and export metadata before pagination', () => {
  const state = [
    { action: 'GET /api/backup', status: 200 },
    { action: 'POST /api/nodes/import', status: 422 },
    { action: 'ALARM /api/retention', status: 500 },
    { action: 'POST /api/nodes/delete', status: 204 },
  ].reduce((log, event, index) => appendAuditLog(log, event, now + index), null as unknown);
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?method=POST&limit=1'), now + 10);
  assert.deepEqual(page.entries.map(entry => entry.id), [4]);
  assert.equal(page.matchingEntries, 2);
  assert.deepEqual(page.filters, { method: 'POST', action: null, outcome: null });
  const exported = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export?method=ALARM'), now + 10).text);
  assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [3]);
  assert.equal(exported.filters.method, 'ALARM');
  assert.equal(exported.count, 1);
  for (const method of ['PATCH', 'GET,POST', '']) {
    assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?method=${encodeURIComponent(method)}`), now + 10), /查询参数无效/);
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?method=${encodeURIComponent(method)}`), now + 10), /导出参数无效/);
  }
  assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?method=GET&method=POST'), now + 10), /查询参数无效/);
});

test('inclusive history ID bounds intersect audit filters before pagination and neighborhood selection', () => {
  const state = { version: 1, sequence: 6, entries: [200, 500, 500, 503, 500, 500].map((status, index) => ({
    id: index + 1, at: new Date(now - 6 + index).toISOString(), status,
    action: index === 2 ? 'POST /api/restore' : 'POST /api/settings',
  })) };
  const query = new URLSearchParams({ idFrom: '2', idThrough: '5', actionPrefix: 'POST /api/settings', outcome: 'failed' });
  const first = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&limit=1`), now);
  assert.deepEqual(first.entries.map(entry => entry.id), [5]);
  assert.equal(first.nextCursor, '5');
  assert.equal(first.matchingEntries, 3);
  assert.equal(first.retention.retainedEntries, 6);
  assert.deepEqual(first.filters, { action: null, actionPrefix: 'POST /api/settings', outcome: 'failed', idFrom: 2, idThrough: 5 });
  assert.deepEqual(first.matchingSummary.byOutcome, { success: 0, rejected: 0, failed: 3 });
  const second = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&limit=1&before=5&after=2`), now);
  assert.deepEqual(second.entries.map(entry => entry.id), [4]);
  assert.equal(second.matchingEntries, 3);
  assert.deepEqual(second.matchingSummary, first.matchingSummary);
  const around = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&around=4&limit=3`), now);
  assert.deepEqual(around.entries.map(entry => entry.id), [5, 4, 2]);
  assert.equal(around.nextCursor, null);
  assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&around=6`), now),
    /^PublicError: 审计查询参数无效$/);
  const exported = JSON.parse(auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now).text);
  assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [2, 4, 5]);
  assert.deepEqual(exported.filters, { since: null, ...first.filters });
  assert.deepEqual(exported.summary, first.matchingSummary);
});

test('audit gap filters locate retained entries adjacent to internal sequence gaps only', () => {
  const state = { version: 1, sequence: 8, entries: [
    { id: 2, at: new Date(now - 4).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 3, at: new Date(now - 3).toISOString(), action: 'POST /api/settings', status: 403 },
    { id: 7, at: new Date(now - 2).toISOString(), action: 'POST /api/restore', status: 500 },
    { id: 8, at: new Date(now - 1).toISOString(), action: 'POST /api/settings', status: 200 },
  ] };
  const before = auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=before'), now);
  const after = auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=after'), now);
  const either = auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=either&action=POST%20%2Fapi%2Frestore'), now);
  assert.deepEqual(before.entries.map(entry => entry.id), [3]);
  assert.deepEqual(after.entries.map(entry => entry.id), [7]);
  assert.deepEqual(either.entries.map(entry => entry.id), [7]);
  assert.deepEqual(either.filters, { action: 'POST /api/restore', outcome: null, gap: 'either' });
  assert.equal(before.retention.sequenceGaps.omittedIdCount, 3);
  const threshold = auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=either&gapMinMissing=3&limit=1'), now);
  assert.deepEqual(threshold.entries.map(entry => entry.id), [7]);
  assert.equal(threshold.matchingEntries, 2);
  assert.equal(threshold.nextCursor, '7');
  assert.equal(threshold.filters.gapMinMissing, 3);
  const next = auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=either&gapMinMissing=3&before=7&limit=1'), now);
  assert.deepEqual(next.entries.map(entry => entry.id), [3]);
  assert.equal(next.matchingEntries, 2);
  assert.deepEqual(auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=either&gapMinMissing=4'), now).entries, []);

  const noInternalGap = { version: 1, sequence: 20, entries: state.entries.slice(0, 2) };
  assert.deepEqual(auditLogPage(noInternalGap, new URL('https://panel.invalid/api/audit?gap=either'), now).entries, []);
  assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=unknown'), now), /审计查询参数无效/);
});

test('gap size gates each side independently before applying audit filters, bounds, and neighborhood pagination', () => {
  const state = { version: 1, sequence: 20, entries: [2, 4, 9, 10].map(id => ({
    id, at: new Date(now - 20 + id).toISOString(), action: 'POST /api/settings', status: id === 4 ? 500 : 200,
  })) };
  for (const [side, ids] of [['before', [4]], ['after', [9]], ['either', [9, 4]]] as const) {
    const page = auditLogPage(state, new URL(`https://panel.invalid/api/audit?gap=${side}&gapMinMissing=4`), now);
    assert.deepEqual(page.entries.map(entry => entry.id), ids);
  }
  const maximumOnly = auditLogPage(state, new URL('https://panel.invalid/api/audit?gap=before&gapMaxMissing=1'), now);
  assert.deepEqual(maximumOnly.entries.map(entry => entry.id), [2]);
  const boundedRange = auditLogPage(state,
    new URL('https://panel.invalid/api/audit?gap=either&gapMinMissing=1&gapMaxMissing=1'), now);
  assert.deepEqual(boundedRange.entries.map(entry => entry.id), [4, 2]);
  assert.deepEqual(boundedRange.filters, { action: null, outcome: null, gap: 'either', gapMinMissing: 1, gapMaxMissing: 1 });
  const boundedExport = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?gap=after&gapMinMissing=2&gapMaxMissing=4'), now).text);
  assert.deepEqual(boundedExport.entries.map((entry: { id: number }) => entry.id), [9]);
  assert.equal(boundedExport.filters.gapMaxMissing, 4);
  const query = 'gap=either&gapMinMissing=4&idFrom=4&idThrough=4&outcome=failed';
  const page = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&around=4&limit=1`), now);
  assert.deepEqual(page.entries.map(entry => entry.id), [4]);
  assert.equal(page.retention.retainedEntries, 4);
  for (const format of ['json', 'ndjson', 'csv']) {
    const result = auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}&format=${format}`), now);
    if (format === 'json') {
      const report = JSON.parse(result.text);
      assert.deepEqual(report.entries, page.entries);
      assert.deepEqual(report.summary, page.matchingSummary);
      assert.deepEqual(report.filters, { since: null, ...page.filters });
    } else if (format === 'ndjson') {
      const [metadata, ...entries] = result.text.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(metadata.filters.gapMinMissing, 4);
      assert.deepEqual(entries.map(entry => entry.id), [4]);
    } else {
      assert.match(result.text, /gapMinMissing/);
      assert.doesNotMatch(result.text, /2026-12-12T11:59:59\.989Z/);
    }
  }
  for (const query of ['gap=', 'gap=before&gap=after', 'gapMinMissing=1', 'gap=either&gapMinMissing=0',
    'gap=either&gapMinMissing=-1', 'gap=either&gapMinMissing=01', 'gap=either&gapMinMissing=1.0',
    'gap=either&gapMinMissing=9007199254740992', 'gap=either&gapMinMissing=1&gapMinMissing=2',
    'gapMaxMissing=2', 'gap=either&gapMaxMissing=0', 'gap=either&gapMinMissing=4&gapMaxMissing=3',
    'gap=either&gapMaxMissing=9007199254740992', 'gap=either&gapMaxMissing=2&gapMaxMissing=3']) {
    assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}`), now), /审计查询参数无效/);
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now), /审计导出参数无效/);
  }
});

test('history ID bounds allow single-sided, empty and maximum-safe-integer selections without rounding', () => {
  const state = { version: 1, sequence: Number.MAX_SAFE_INTEGER, entries: [1, 2, Number.MAX_SAFE_INTEGER].map(id => ({
    id, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200,
  })) };
  for (const [query, expected] of [
    ['idFrom=2', [Number.MAX_SAFE_INTEGER, 2]],
    ['idThrough=2', [2, 1]],
    ['idFrom=2&idThrough=2', [2]],
    ['idFrom=3&idThrough=4', []],
    [`idFrom=${Number.MAX_SAFE_INTEGER}&idThrough=${Number.MAX_SAFE_INTEGER}`, [Number.MAX_SAFE_INTEGER]],
  ] as const) {
    const result = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}`), now);
    assert.deepEqual(result.entries.map(entry => entry.id), expected);
    assert.equal(result.matchingEntries, expected.length);
    const exported = JSON.parse(auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now).text);
    assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [...expected].reverse());
    assert.equal(exported.count, expected.length);
  }
});

test('history ID bounds reject ambiguous, repeated, reversed and unsafe values without reflecting them', () => {
  const queries = ['idFrom=2&idThrough=1', 'idFrom=1&idFrom=2', 'idThrough=1&idThrough=1'];
  for (const key of ['idFrom', 'idThrough']) for (const value of [
    '', '0', '-1', '+1', '01', '1.0', '1e2', ' 1', '1 ', '9007199254740992', '10000000000000000', 'PRIVATE',
  ]) queries.push(new URLSearchParams({ [key]: value }).toString());
  for (const query of queries) {
    assert.throws(() => auditLogPage(null, new URL(`https://panel.invalid/api/audit?${query}`), now),
      /^PublicError: 审计查询参数无效$/);
    assert.throws(() => auditExport(null, new URL(`https://panel.invalid/api/audit/export?${query}`), now),
      /^PublicError: 审计导出参数无效$/);
  }
});

test('after cursor retrieves newer matching audit IDs and composes with before without changing totals', () => {
  let state = normalizeAuditLog(undefined, now);
  for (const status of [200, 500, 403, 503, 200]) {
    state = appendAuditLog(state, { action: 'POST /api/settings', status }, now + state.sequence);
  }
  const first = auditLogPage(state, new URL('https://panel.invalid/api/audit?after=2&limit=2'), now + 10);
  assert.deepEqual(first.entries.map(entry => entry.id), [5, 4]);
  assert.equal(first.matchingEntries, 5);
  assert.equal(first.nextCursor, '4');
  const next = auditLogPage(state, new URL('https://panel.invalid/api/audit?after=2&before=4&limit=2'), now + 10);
  assert.deepEqual(next.entries.map(entry => entry.id), [3]);
  assert.equal(next.matchingEntries, 5);
  for (const query of ['after=0', 'after=9007199254740992', 'after=4&before=4', 'after=5&before=4', 'after=1&after=2']) {
    assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?' + query), now + 10), /审计/);
  }
});

test('around cursor returns a bounded chronological neighborhood containing the anchor', () => {
  let state = normalizeAuditLog(undefined, now);
  for (let status = 200; status < 210; status++) state = appendAuditLog(state, { action: 'POST /api/settings', status }, now + state.sequence);
  const middle = auditLogPage(state, new URL('https://panel.invalid/api/audit?around=6&limit=5'), now + 20);
  assert.deepEqual(middle.entries.map(entry => entry.id), [8, 7, 6, 5, 4]);
  assert.equal(middle.nextCursor, '4');
  assert.equal(middle.matchingEntries, 10);
  const edge = auditLogPage(state, new URL('https://panel.invalid/api/audit?around=1&limit=5'), now + 20);
  assert.deepEqual(edge.entries.map(entry => entry.id), [5, 4, 3, 2, 1]);
  assert.equal(edge.nextCursor, null);
  for (const query of ['around=999', 'around=1&before=2', 'around=2&after=1', 'around=0']) {
    assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?' + query), now + 20), /审计/);
  }
});

test('interleaved operations preserve per-action failure runs before pagination and break ties in ID order', () => {
  const settings = 'POST /api/settings', restore = 'POST /api/restore';
  const at = (age: number) => new Date(now - age).toISOString();
  const state = { version: 1, entries: [
    { id: 3, at: at(8), action: settings, status: 503 },
    { id: 1, at: at(6), action: settings, status: 500 },
    { id: 2, at: at(7), action: restore, status: 200 },
    { id: 4, at: at(5), action: settings, status: 403 },
    { id: 5, at: at(4), action: settings, status: 500 },
    { id: 6, at: at(3), action: restore, status: 500 },
    { id: 7, at: at(2), action: settings, status: 502 },
    { id: 8, at: at(1), action: settings, status: 200 },
    { id: 9, at: at(0), action: settings, status: 500 },
  ] };
  const url = new URL('https://panel.invalid/api/audit?before=1&limit=1');
  const page = auditLogPage(state, url, now);
  assert.deepEqual(page.entries, []);
  assert.deepEqual(page.matchingSummary.longestFailureRun, { count: 3, from: at(4), through: at(2) });
  assert.deepEqual(page.matchingSummary.longestFailureRunByAction, [
    { action: restore, count: 1, from: at(3), through: at(3) },
    { action: settings, count: 2, from: at(6), through: at(8) },
  ]);
  url.searchParams.set('action', settings);
  url.searchParams.set('outcome', 'failed');
  const filtered = auditLogPage(state, url, now).matchingSummary;
  assert.deepEqual(filtered.longestFailureRunByAction, [{ action: settings, count: 5, from: at(6), through: at(0) }]);
  url.searchParams.set('outcome', 'rejected');
  assert.deepEqual(auditLogPage(state, url, now).matchingSummary.longestFailureRunByAction, []);
});

test('failure runs count the next same-action outcome once and retain an unfinished tail in the selected window', () => {
  const settings = 'POST /api/settings', restore = 'POST /api/restore';
  const at = (id: number) => new Date(now - id).toISOString();
  const entries = [500, 503, 200, 403, 200, 502, 200, 500, 500, 200].map((status, index) => ({
    id: index + 1, at: at(index + 1), status, action: index === 2 || index === 9 ? restore : settings,
  }));
  const state = { version: 1, entries: entries.reverse() };
  const url = new URL('https://panel.invalid/api/audit?before=1');
  const outcomes = () => auditLogPage(state, url, now).matchingSummary.failureRunOutcomesByAction;
  assert.deepEqual(outcomes(), [{ action: settings, followedBySuccess: 1, followedByRejection: 1,
    trailing: { count: 2, from: at(8), through: at(9) } }]);
  url.searchParams.set('since', at(7));
  assert.deepEqual(outcomes(), [{ action: settings, followedBySuccess: 1, followedByRejection: 1, trailing: null }]);
  url.searchParams.set('outcome', 'failed');
  assert.deepEqual(outcomes(), [{ action: settings, followedBySuccess: 0, followedByRejection: 0,
    trailing: { count: 3, from: at(1), through: at(6) } }]);
  url.searchParams.set('outcome', 'success');
  assert.deepEqual(outcomes(), []);
});

test('longest timed failure runs report elapsed span in chronological time despite event-time disorder', () => {
  const action = 'POST /api/settings';
  const state = { version: 1, entries: [
    { id: 1, at: new Date(now - 9_000).toISOString(), action, status: 500 },
    { id: 2, at: new Date(now - 2_000).toISOString(), action, status: 503 },
    { id: 3, at: new Date(now - 8_000).toISOString(), action, status: 502 },
    { id: 4, at: new Date(now - 1_000).toISOString(), action, status: 200 },
    { id: 5, at: new Date(now - 20_000).toISOString(), action, status: 500 },
  ] };
  const result = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=1'), now);
  assert.deepEqual(result.matchingSummary.longestFailureRunElapsedByAction, [{ action, count: 3,
    from: new Date(now - 9_000).toISOString(), through: new Date(now - 2_000).toISOString(), elapsedMs: 7_000 }]);
  assert.deepEqual(result.matchingSummary.longestFailureRunByAction, [{ action, count: 3,
    from: new Date(now - 9_000).toISOString(), through: new Date(now - 8_000).toISOString() }]);
});

test('elapsed failure spans retain full runs on ties and merge only across filtered interruptions', () => {
  const action = 'POST /api/settings', other = 'POST /api/restore';
  const at = (age: number) => new Date(now - age).toISOString();
  const state = { version: 1, entries: [
    { id: 1, at: at(5), action, status: 503 }, { id: 2, at: at(4), action: other, status: 500 },
    { id: 3, at: at(8), action, status: 500 }, { id: 4, at: at(5), action, status: 400 },
    { id: 5, at: at(3), action, status: 502 }, { id: 6, at: at(0), action, status: 500 },
    { id: 7, at: at(0), action, status: 500 }, { id: 8, at: at(4), action: other, status: 503 },
  ] };
  const url = new URL('https://panel.invalid/api/audit?before=1');
  const spans = auditLogPage(state, url, now).matchingSummary.longestFailureRunElapsedByAction;
  assert.deepEqual(spans, [
    { action: other, count: 2, from: at(4), through: at(4), elapsedMs: 0 },
    { action, count: 2, from: at(8), through: at(5), elapsedMs: 3 },
  ]);
  const exported = auditExport(state, new URL('https://panel.invalid/api/audit/export?format=ndjson'), now);
  assert.deepEqual(JSON.parse(exported.text.split('\n')[0]).summary.longestFailureRunElapsedByAction, spans);
  url.searchParams.set('outcome', 'failed');
  assert.deepEqual(auditLogPage(state, url, now).matchingSummary.longestFailureRunElapsedByAction,
    [spans[0], { action, count: 5, from: at(8), through: at(0), elapsedMs: 8 }]);
});

test('audit action totals reconcile across outcomes before pagination and after filtering', () => {
  const at = new Date(now).toISOString();
  const settings = 'POST /api/settings', restore = 'POST /api/restore';
  const state = { version: 1, entries: [
    { id: 1, at, action: settings, status: 200 }, { id: 2, at, action: settings, status: 403 },
    { id: 3, at, action: restore, status: 500 }, { id: 4, at, action: settings, status: 503 },
    { id: 5, at, action: restore, status: 500 },
  ] };
  const url = new URL('https://panel.invalid/api/audit?limit=1&before=3');
  const page = auditLogPage(state, url, now);
  assert.deepEqual(page.entries.map(entry => entry.id), [2]);
  const { byAction, byActionOutcome, byOutcome } = page.matchingSummary;
  assert.deepEqual(byActionOutcome, [
    { action: restore, success: 0, rejected: 0, failed: 2, total: 2 },
    { action: settings, success: 1, rejected: 1, failed: 1, total: 3 },
  ]);
  assert.deepEqual(byActionOutcome.map(row => ({ action: row.action, count: row.total })), byAction);
  assert.equal(byActionOutcome.reduce((sum, row) => sum + row.total, 0), page.matchingEntries);
  for (const outcome of ['success', 'rejected', 'failed'] as const) {
    assert.equal(byActionOutcome.reduce((sum, row) => sum + row[outcome], 0), byOutcome[outcome]);
  }
  url.searchParams.set('action', settings);
  assert.deepEqual(auditLogPage(state, url, now).matchingSummary.byActionOutcome, [byActionOutcome[1]]);
});

test('audit since includes the exact millisecond and composes with action and outcome before ID pagination', () => {
  const action = 'POST /api/settings';
  const since = new Date(now - 1).toISOString();
  const state = { version: 1, entries: [
    { id: 1, at: new Date(now).toISOString(), action, status: 500, detail: 'PRIVATE_VALUE' },
    { id: 2, at: new Date(now - AUDIT_RETENTION_MS + 1).toISOString(), action, status: 503 },
    { id: 3, at: since, action: 'POST /api/restore', status: 500 },
    { id: 4, at: since, action, status: 403 },
    { id: 5, at: since, action, status: 503 },
    { id: 6, at: new Date(now - 2).toISOString(), action, status: 500 },
  ] };
  const filters = { since, action, outcome: 'failed' };
  const query = new URLSearchParams(filters);
  const exported = JSON.parse(auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now).text);
  const url = new URL(`https://panel.invalid/api/audit?${query}&limit=1`);
  const first = auditLogPage(state, url, now);
  assert.deepEqual(first.filters, filters);
  assert.equal(first.nextCursor, '5');
  assert.equal(first.matchingEntries, 2);
  assert.equal(first.matchingEntries, exported.count);
  assert.deepEqual(first.matchingSummary, exported.summary);
  assert.deepEqual(first.matchingSummary.longestFailureRun, { count: 2, from: new Date(now).toISOString(), through: since });
  assert.equal(first.retention.retainedEntries, 6);
  assert.equal(first.retention.oldestEntryAgeMs, AUDIT_RETENTION_MS - 1);
  assert.equal(first.retention.nextExpiryAt, new Date(now + 1).toISOString());
  url.searchParams.set('before', first.nextCursor);
  const next = auditLogPage(state, url, now);
  assert.deepEqual(next.retention, first.retention);
  assert.equal(next.matchingEntries, 2);
  assert.equal(next.nextCursor, null);
  assert.deepEqual([...first.entries, ...next.entries].map(entry => entry.id), [5, 1]);
  assert.deepEqual([...next.entries, ...first.entries], exported.entries);
  assert.doesNotMatch(JSON.stringify([first, next, exported]), /PRIVATE_VALUE/);
  url.searchParams.set('before', '1');
  const exhausted = auditLogPage(state, url, now);
  assert.equal(exhausted.matchingEntries, 2);
  assert.deepEqual(exhausted.entries, []);
  assert.deepEqual(exhausted.matchingSummary, first.matchingSummary);
  url.searchParams.delete('before');
  url.searchParams.set('since', new Date(now).toISOString());
  assert.equal(auditLogPage(state, url, now).matchingEntries, 1);
});

test('audit since and until can select a single millisecond before applying the ID cursor', () => {
  const action = 'POST /api/settings';
  const point = new Date(now - 1).toISOString();
  const state = { version: 1, entries: [
    { id: 1, at: new Date(now - 2).toISOString(), action, status: 500 },
    { id: 2, at: point, action, status: 503 },
    { id: 3, at: point, action, status: 200 },
    { id: 4, at: point, action: 'POST /api/restore', status: 500 },
    { id: 5, at: new Date(now).toISOString(), action, status: 500 },
    { id: 6, at: point, action, status: 500 },
  ] };
  const filters = { since: point, until: point, action, outcome: 'failed' };
  const query = new URLSearchParams(filters);
  const page = auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}&before=6&limit=1`), now);
  assert.deepEqual(page.filters, filters);
  assert.equal(page.matchingEntries, 2);
  assert.deepEqual(page.entries.map(entry => entry.id), [2]);
  const exported = JSON.parse(auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now).text);
  assert.deepEqual(exported.filters, filters);
  assert.equal(exported.count, page.matchingEntries);
  assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [2, 6]);
  assert.deepEqual(exported.timeRange, { from: point, through: point });
});

test('audit query and export reject invalid, duplicate, reversed or future time bounds with fixed errors', () => {
  const valid = new Date(now).toISOString();
  const queries = [`since=${valid}&until=${new Date(now - 1).toISOString()}`];
  for (const key of ['since', 'until']) {
    queries.push(`${key}=${valid}&${key}=${valid}`);
    for (const value of ['', 'PRIVATE_VALUE', new Date(now + 1).toISOString(), '2026-02-30T00:00:00.000Z',
      '2026-12-10T24:00:00.000Z', '2026-12-12T11:59:59Z', '2026-12-12T11:59:59.000%2B00:00', '2026-12-12T11:59:59.0000Z']) {
      queries.push(`${key}=${value}`);
    }
  }
  for (const query of queries) {
    assert.throws(() => auditLogPage(null, new URL(`https://panel.invalid/api/audit?${query}`), now), /^PublicError: 审计查询参数无效$/);
    assert.throws(() => auditExport(null, new URL(`https://panel.invalid/api/audit/export?${query}`), now), /^PublicError: 审计导出参数无效$/);
  }
});

test('the highest valid audit ID remains visible until an explicit before cursor excludes it', () => {
  const state = { version: 1, entries: [{ id: Number.MAX_SAFE_INTEGER, at: new Date(now).toISOString(),
    action: 'POST /api/settings', status: 200 }] };
  const url = new URL('https://panel.invalid/api/audit');
  assert.equal(auditLogPage(state, url, now).entries.length, 1);
  url.searchParams.set('before', String(Number.MAX_SAFE_INTEGER));
  const page = auditLogPage(state, url, now);
  assert.equal(page.matchingEntries, 1);
  assert.deepEqual(page.entries, []);
});

test('audit action-prefix and HTTP status-class filters are strict and cursor-stable', () => {
  const state = { version: 1, entries: [
    { id: 1, at: new Date(now - 5).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 2, at: new Date(now - 4).toISOString(), action: 'POST /api/settings', status: 503 },
    { id: 3, at: new Date(now - 3).toISOString(), action: 'POST /api/restore', status: 500 },
    { id: 4, at: new Date(now - 2).toISOString(), action: 'GET /api/backup', status: 404 },
    { id: 5, at: new Date(now - 1).toISOString(), action: 'POST /api/settings', status: 403 },
  ] };
  const prefix = auditLogPage(state, new URL('https://panel.invalid/api/audit?actionPrefix=POST%20%2Fapi%2Fsettings&limit=2'), now);
  assert.deepEqual(prefix.entries.map(entry => entry.id), [5, 2]);
  assert.equal(prefix.matchingEntries, 3);
  assert.deepEqual(prefix.filters, { action: null, actionPrefix: 'POST /api/settings', outcome: null });
  const failed = auditLogPage(state, new URL('https://panel.invalid/api/audit?actionPrefix=POST%20%2Fapi%2F&statusClass=5xx'), now);
  assert.deepEqual(failed.entries.map(entry => entry.id), [3, 2]);
  assert.equal(failed.matchingEntries, 2);
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?actionPrefix=POST%20%2Fapi%2F&statusClass=5xx&limit=1&before=3'), now);
  assert.deepEqual(page.entries.map(entry => entry.id), [2]);
  for (const query of [
    'actionPrefix=GET%20/api/does-not-exist', 'actionPrefix=POST%20/api%20',
    'actionPrefix=POST%20/api/&actionPrefix=POST%20/api/', 'statusClass=1xx', 'statusClass=200',
    'statusClass=5xx&statusClass=4xx', 'statusClass=PRIVATE',
  ]) {
    assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}`), now), /审计查询参数无效/);
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now), /审计导出参数无效/);
  }
});

test('audit failure-run filters select contiguous 5xx sequences before other filters and cursors', () => {
  const state = { version: 1, sequence: 8, entries: [
    { id: 1, at: new Date(now - 8).toISOString(), action: 'POST /api/settings', status: 500 },
    { id: 2, at: new Date(now - 7).toISOString(), action: 'POST /api/restore', status: 503 },
    { id: 3, at: new Date(now - 6).toISOString(), action: 'POST /api/settings', status: 403 },
    { id: 4, at: new Date(now - 5).toISOString(), action: 'POST /api/settings', status: 502 },
    { id: 5, at: new Date(now - 4).toISOString(), action: 'POST /api/settings', status: 500 },
    { id: 7, at: new Date(now - 2).toISOString(), action: 'POST /api/settings', status: 500 },
    { id: 8, at: new Date(now - 1).toISOString(), action: 'POST /api/settings', status: 500 },
  ] };
  const page = auditLogPage(state, new URL('https://panel.invalid/api/audit?failureRunMin=2&limit=2'), now);
  assert.equal(page.matchingEntries, 6);
  assert.deepEqual(page.entries.map(entry => entry.id), [8, 7]);
  assert.equal(page.nextCursor, '7');
  assert.deepEqual(page.filters, { action: null, outcome: null, failureRunMin: 2 });
  const next = auditLogPage(state, new URL('https://panel.invalid/api/audit?failureRunMin=2&limit=2&before=7'), now);
  assert.deepEqual(next.entries.map(entry => entry.id), [5, 4]);
  const exactLength = auditLogPage(state, new URL('https://panel.invalid/api/audit?failureRunMin=2&failureRunMax=2'), now);
  assert.deepEqual(exactLength.entries.map(entry => entry.id), [8, 7, 5, 4, 2, 1]);
  const exported = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export?failureRunMax=2'), now).text);
  assert.deepEqual(exported.entries.map((entry: { id: number }) => entry.id), [1, 2, 4, 5, 7, 8]);
  assert.deepEqual(exported.filters, { since: null, action: null, outcome: null, failureRunMin: 2, failureRunMax: 2 });
  for (const query of ['failureRunMin=0', 'failureRunMax=1', 'failureRunMax=201', 'failureRunMin=4&failureRunMax=3',
    'failureRunMin=2&failureRunMin=2']) {
    assert.throws(() => auditLogPage(state, new URL(`https://panel.invalid/api/audit?${query}`), now), /审计查询参数无效/);
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now), /审计导出参数无效/);
  }
});
