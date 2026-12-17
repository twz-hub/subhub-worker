import assert from 'node:assert/strict';
import test from 'node:test';
import { completeApiRateLimitAlertDeliveryDeadLetterRetry, discardApiRateLimitAlertDeliveryDeadLetter,
  parseApiRateLimitAlertDeliveryDeadLetterQuery, queryApiRateLimitAlertDeliveryDeadLetterAudit,
  queryApiRateLimitAlertDeliveryDeadLetters, readApiRateLimitAlertDeliveryDeadLetters,
  recordApiRateLimitAlertDeliveryDeadLetter, requestApiRateLimitAlertDeliveryDeadLetterRetry }
  from '../src/api-rate-limit-alert-delivery-dead-letters.ts';

const start = Date.parse('2026-12-17T12:00:00.000Z');
const record = (input: unknown, scheduledAt = start - 60_000, failureKind: 'attempts_exhausted' | 'poison_payload' | 'delivery_rejected' = 'attempts_exhausted') =>
  recordApiRateLimitAlertDeliveryDeadLetter(input, { subscriptionId: 'daily', groupId: 'ops', scheduledAt,
    attempts: 8, failureKind }, start);

test('dead-letter records are idempotent by scheduled report and isolate poison payloads', () => {
  const first = record(null);
  assert.equal(first.changed, true);
  assert.equal(first.entry.status, 'pending');
  assert.equal(first.entry.id, 1);
  assert.equal(first.state.audit[0]?.action, 'dead_lettered');
  const duplicate = record(JSON.parse(JSON.stringify(first.state)));
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.entry.id, first.entry.id);
  assert.throws(() => record(first.state, start - 60_000, 'delivery_rejected'), /重复记录冲突/);

  const poisoned = record(first.state, start - 30_000, 'poison_payload');
  assert.equal(poisoned.entry.status, 'quarantined');
  assert.throws(() => requestApiRateLimitAlertDeliveryDeadLetterRetry(poisoned.state,
    { id: poisoned.entry.id, expectedRevision: poisoned.state.revision,
      expectedEntryRevision: poisoned.entry.revision, actorId: 'admin' }, start), /毒丸/);
  const discarded = discardApiRateLimitAlertDeliveryDeadLetter(poisoned.state,
    { id: poisoned.entry.id, expectedRevision: poisoned.state.revision,
      expectedEntryRevision: poisoned.entry.revision, actorId: 'admin' }, start + 1);
  assert.equal(discarded.entry.status, 'discarded');
  assert.equal(discarded.state.audit.at(-1)?.action, 'discarded');
  assert.equal(discarded.state.audit.at(-1)?.actorId, 'admin');
  assert.equal(readApiRateLimitAlertDeliveryDeadLetters(JSON.parse(JSON.stringify(discarded.state)), start + 2).degraded, false);
});

test('explicit retry transitions are revision guarded, audited, and replayable after failure', () => {
  const added = record(null);
  const requested = requestApiRateLimitAlertDeliveryDeadLetterRetry(added.state,
    { id: added.entry.id, expectedRevision: added.state.revision,
      expectedEntryRevision: added.entry.revision, actorId: 'admin' }, start + 1);
  assert.equal(requested.entry.status, 'retrying');
  assert.equal(requested.state.audit.at(-1)?.action, 'retry_requested');
  assert.throws(() => requestApiRateLimitAlertDeliveryDeadLetterRetry(requested.state,
    { id: requested.entry.id, expectedRevision: added.state.revision,
      expectedEntryRevision: added.entry.revision, actorId: 'admin' }, start + 2), /版本无效/);

  const failed = completeApiRateLimitAlertDeliveryDeadLetterRetry(requested.state,
    { id: requested.entry.id, expectedRevision: requested.state.revision,
      expectedEntryRevision: requested.entry.revision, outcome: 'failed', failureKind: 'delivery_rejected' }, start + 3);
  assert.equal(failed.entry.status, 'pending');
  assert.equal(failed.entry.attempts, 9);
  assert.equal(failed.entry.lastAttemptAt, start + 3);
  assert.equal(failed.state.audit.at(-1)?.action, 'retry_failed');
  const redelivered = requestApiRateLimitAlertDeliveryDeadLetterRetry(failed.state,
    { id: failed.entry.id, expectedRevision: failed.state.revision,
      expectedEntryRevision: failed.entry.revision, actorId: 'admin' }, start + 4);
  const succeeded = completeApiRateLimitAlertDeliveryDeadLetterRetry(redelivered.state,
    { id: redelivered.entry.id, expectedRevision: redelivered.state.revision,
      expectedEntryRevision: redelivered.entry.revision, outcome: 'delivered' }, start + 5);
  assert.equal(succeeded.entry.status, 'resolved');
  assert.equal(succeeded.state.audit.at(-1)?.action, 'retry_succeeded');
  assert.equal(readApiRateLimitAlertDeliveryDeadLetters(JSON.parse(JSON.stringify(succeeded.state)), start + 6).degraded, false);
});

test('query supports bounded cursor pagination and rejects ambiguous or corrupt state', () => {
  let state: unknown = null;
  for (let index = 0; index < 3; index += 1) {
    state = record(state, start - 60_000 + index, index === 1 ? 'poison_payload' : 'attempts_exhausted').state;
  }
  const query = parseApiRateLimitAlertDeliveryDeadLetterQuery(new URLSearchParams('groupId=ops&limit=1'));
  const first = queryApiRateLimitAlertDeliveryDeadLetters(state, query, start);
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0]?.id, 3);
  assert.equal(first.nextBefore, 3);
  const next = queryApiRateLimitAlertDeliveryDeadLetters(state, { ...query, beforeId: first.nextBefore }, start);
  assert.equal(next.entries[0]?.id, 2);
  const poison = queryApiRateLimitAlertDeliveryDeadLetters(state, { ...query, status: 'quarantined' }, start);
  assert.equal(poison.entries[0]?.failureKind, 'poison_payload');
  assert.throws(() => parseApiRateLimitAlertDeliveryDeadLetterQuery(new URLSearchParams('status=pending&status=resolved')), /查询参数无效/);
  assert.throws(() => parseApiRateLimitAlertDeliveryDeadLetterQuery(new URLSearchParams('limit=51')), /查询参数无效/);
  const audit = queryApiRateLimitAlertDeliveryDeadLetterAudit(state,
    { beforeId: null, entryId: 2, action: 'dead_lettered', limit: 10 }, start);
  assert.equal(audit.entries.length, 1);
  assert.equal(audit.entries[0]?.entryId, 2);
  const corrupt = { ...(state as Record<string, unknown>), entries: [] };
  assert.equal(queryApiRateLimitAlertDeliveryDeadLetters(corrupt,
    { beforeId: null, subscriptionId: null, groupId: null, status: null,
      fromAt: null, throughAt: null, limit: 25 }, start).degraded, true);
  assert.throws(() => recordApiRateLimitAlertDeliveryDeadLetter(corrupt,
    { subscriptionId: 'new', groupId: 'ops', scheduledAt: start - 10, attempts: 1,
      failureKind: 'delivery_rejected' }, start), /存储损坏/);
});

test('query timestamps must be exact UTC values', () => {
  const query = parseApiRateLimitAlertDeliveryDeadLetterQuery(new URLSearchParams(
    `from=${encodeURIComponent(new Date(start - 1_000).toISOString())}&through=${encodeURIComponent(new Date(start).toISOString())}`));
  assert.equal(query.fromAt, start - 1_000);
  assert.throws(() => parseApiRateLimitAlertDeliveryDeadLetterQuery(new URLSearchParams('from=2026-12-17')), /查询参数无效/);
});
