import assert from 'node:assert/strict';
import test from 'node:test';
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
  assert.deepEqual(page.filters, { action: 'POST /api/settings', outcome: 'rejected' });
  const next = auditLogPage(state, new URL('https://panel.invalid/api/audit?limit=1&before=4&action=POST%20%2Fapi%2Fsettings&outcome=rejected'), now + 4);
  assert.deepEqual(next.entries.map(entry => entry.id), [3]);
  for (const query of ['action=POST%20%2Fapi%2Flogin', 'outcome=unknown', 'action=POST%20%2Fapi%2Fsettings&action=POST%20%2Fapi%2Frestore']) {
    assert.throws(() => auditLogPage(state, new URL('https://panel.invalid/api/audit?' + query), now + 3), /审计/);
  }
});
