import assert from 'node:assert/strict';
import test from 'node:test';
import { auditExport } from '../src/audit-export.ts';
import { appendAuditLog, auditLogPage, normalizeAuditLog, AUDIT_RETENTION_MS } from '../src/audit-log.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
test('audit retention is bounded, ordered, paginated and expiry removes old entries', () => {
  let state = normalizeAuditLog(undefined, now);
  for (let index = 0; index < 205; index++) state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now + index);
  assert.equal(state.entries.length, 200);
  assert.equal(state.entries[0].id, 6);
  const first = auditLogPage(JSON.parse(JSON.stringify(state)), new URL('https://panel.invalid/api/audit?limit=2'), now + 205);
  assert.deepEqual(first.retention, { maxEntries: 200, maxAgeDays: 7, retainedEntries: 200, capacityPercent: 100,
    expiringWithin24Hours: 0, expiringByOutcome: { success: 0, rejected: 0, failed: 0 }, nextExpiryAt: null, oldestEntryAgeMs: 200 });
  assert.deepEqual(first.entries.map(entry => entry.id), [205, 204]);
  assert.equal(first.matchingEntries, 200);
  assert.equal(first.nextCursor, '204');
  const second = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=2&before=204'), now + 205);
  assert.deepEqual(second.entries.map(entry => entry.id), [203, 202]);
  assert.equal(normalizeAuditLog(state, now + AUDIT_RETENTION_MS + 300).entries.length, 0);
});

test('audit retention reports bounded evidence expiring within one day', () => {
  const state = normalizeAuditLog({ version: 1, sequence: 3, entries: [
    { id: 1, at: new Date(now - AUDIT_RETENTION_MS + 60_000).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 2, at: new Date(now - AUDIT_RETENTION_MS + 24 * 60 * 60_000 + 60_000).toISOString(), action: 'POST /api/settings', status: 403 },
    { id: 3, at: new Date(now - AUDIT_RETENTION_MS + 24 * 60 * 60_000 + 60_000).toISOString(), action: 'POST /api/settings', status: 503 },
  ] }, now);
  const result = auditLogPage(state, new URL('https://panel.invalid/api/audit'), now);
  assert.equal(result.retention.expiringWithin24Hours, 1);
  assert.equal(result.retention.retainedEntries, 3);
  assert.equal(result.retention.oldestEntryAgeMs, AUDIT_RETENTION_MS - 60_000);
  assert.deepEqual(result.retention.expiringByOutcome, { success: 1, rejected: 0, failed: 0 });
  assert.equal(result.retention.nextExpiryAt, new Date(now + 60_000).toISOString());
});

test('empty audit retention reports unknown oldest-entry age', () => {
  const result = auditLogPage(undefined, new URL('https://panel.invalid/api/audit'), now);
  assert.equal(result.matchingEntries, 0);
  assert.equal(result.retention.oldestEntryAgeMs, null);
  assert.equal(result.retention.nextExpiryAt, null);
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
  url.searchParams.delete('before');
  url.searchParams.set('since', new Date(now).toISOString());
  assert.equal(auditLogPage(state, url, now).matchingEntries, 1);
});

test('audit query and export reject noncanonical, duplicate or future since values with fixed errors', () => {
  const valid = new Date(now).toISOString();
  for (const query of ['since=', 'since=PRIVATE_VALUE', `since=${valid}&since=${valid}`, `since=${new Date(now + 1).toISOString()}`,
    'since=2026-02-30T00:00:00.000Z', 'since=2026-12-10T24:00:00.000Z', 'since=2026-12-12T11:59:59Z',
    'since=2026-12-12T11:59:59.000%2B00:00', 'since=2026-12-12T11:59:59.0000Z']) {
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
