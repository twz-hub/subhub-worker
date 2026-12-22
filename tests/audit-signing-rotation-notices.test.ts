import assert from 'node:assert/strict';
import test from 'node:test';
import { claimAuditSigningRotationNotices, enqueueAuditSigningRotationNotices,
  acknowledgeAuditSigningRotationNotice, previewAuditSigningRotationNotices, readAuditSigningRotationNoticeSchedule,
  readAuditSigningRotationNoticeState, settleAuditSigningRotationNotice } from '../src/audit-signing-rotation-notices.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const graceKey = 'fedcba9876543210';
const schedule = (expiresAt = now + 12 * 60 * 60_000) => ({ version: 1, warningBeforeMs: 86_400_000,
  grace: [{ keyId: graceKey, expiresAt }] });

test('rotation notice scheduling is idempotent and exposes no key material', () => {
  const future = schedule(now + 30 * 86_400_000);
  const preview = previewAuditSigningRotationNotices(future, now);
  assert.equal(preview.notices[0].status, 'scheduled');
  assert.equal(preview.notices[0].notifyAt, now + 29 * 86_400_000);
  const notDue = enqueueAuditSigningRotationNotices(null, future, now);
  assert.equal(notDue.changed, false);
  assert.deepEqual(notDue.due, []);

  const first = enqueueAuditSigningRotationNotices(null, schedule(), now);
  assert.equal(first.changed, true);
  assert.equal(first.state.notices.length, 1);
  assert.equal(first.state.notices[0].status, 'pending');
  assert.deepEqual(first.due.map(item => item.idempotencyKey), [`${graceKey}:${now + 12 * 60 * 60_000}`]);
  assert.equal(JSON.stringify(first).includes('secret'), false);
  assert.equal(JSON.stringify(first).includes('private-key-material'), false);
  const duplicate = enqueueAuditSigningRotationNotices(JSON.parse(JSON.stringify(first.state)), schedule(), now);
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.state.sequence, first.state.sequence);
});

test('expired grace keys are recorded without creating a notification', () => {
  const expiredSchedule = schedule(now - 1);
  const preview = previewAuditSigningRotationNotices(expiredSchedule, now);
  assert.equal(preview.notices[0].status, 'expired');
  const result = enqueueAuditSigningRotationNotices(null, expiredSchedule, now);
  assert.equal(result.state.notices[0].status, 'expired');
  assert.deepEqual(result.due, []);
  assert.equal(readAuditSigningRotationNoticeState(JSON.parse(JSON.stringify(result.state)), now).degraded, false);
});

test('due rotation inbox notices can be acknowledged once and survive state validation', () => {
  const queued = enqueueAuditSigningRotationNotices(null, schedule(), now);
  const notice = queued.state.notices[0]!;
  const acknowledged = acknowledgeAuditSigningRotationNotice(queued.state, notice.id, now + 1);
  assert.equal(acknowledged.changed, true);
  assert.equal(acknowledged.notice.status, 'acknowledged');
  assert.equal(acknowledged.notice.sentAt, now + 1);
  assert.equal(acknowledgeAuditSigningRotationNotice(acknowledged.state, notice.id, now + 2).changed, false);
  assert.equal(readAuditSigningRotationNoticeState(JSON.parse(JSON.stringify(acknowledged.state)), now + 2).degraded, false);
  assert.throws(() => acknowledgeAuditSigningRotationNotice(acknowledged.state, 999, now + 2), /不存在/);
});

test('leases prevent concurrent delivery and retries use stable idempotency keys', () => {
  const queued = enqueueAuditSigningRotationNotices(null, schedule(), now);
  const claimed = claimAuditSigningRotationNotices(queued.state, now, 60_000, 'lease-token-00001');
  assert.equal(claimed.leases.length, 1);
  assert.equal(claimed.state.notices[0].status, 'leased');
  assert.equal(claimed.leases[0].idempotencyKey, `${graceKey}:${now + 12 * 60 * 60_000}`);
  const concurrent = claimAuditSigningRotationNotices(claimed.state, now + 1, 60_000, 'lease-token-00002');
  assert.deepEqual(concurrent.leases, []);

  const failed = settleAuditSigningRotationNotice(claimed.state, claimed.leases[0].id,
    claimed.leases[0].deliveryToken, { delivered: false, failureCode: 'timeout' }, now + 1);
  assert.equal(failed.notice.status, 'pending');
  assert.equal(failed.notice.attempts, 1);
  assert.equal(failed.notice.nextAttemptAt, now + 60_001);
  assert.throws(() => settleAuditSigningRotationNotice(failed.state, failed.notice.id,
    claimed.leases[0].deliveryToken, { delivered: true }, now + 2), /租约已失效/);
  const beforeRetry = claimAuditSigningRotationNotices(failed.state, now + 60_000, 60_000, 'lease-token-00003');
  assert.deepEqual(beforeRetry.leases, []);
  const retry = claimAuditSigningRotationNotices(failed.state, now + 60_001, 60_000, 'lease-token-00004');
  assert.equal(retry.leases.length, 1);
  assert.equal(retry.leases[0].idempotencyKey, claimed.leases[0].idempotencyKey);
  const sent = settleAuditSigningRotationNotice(retry.state, retry.leases[0].id,
    retry.leases[0].deliveryToken, { delivered: true }, now + 60_002);
  assert.equal(sent.notice.status, 'sent');
  assert.equal(sent.notice.sentAt, now + 60_002);
  assert.equal(claimAuditSigningRotationNotices(sent.state, now + 60_003, 60_000, 'lease-token-00005').leases.length, 0);
});

test('settlement rejects a delivery token after its lease or notice expires', () => {
  const queued = enqueueAuditSigningRotationNotices(null, schedule(), now);
  const claimed = claimAuditSigningRotationNotices(queued.state, now, 60_000, 'lease-token-00006');
  assert.throws(() => settleAuditSigningRotationNotice(claimed.state, claimed.leases[0].id,
    claimed.leases[0].deliveryToken, { delivered: true }, now + 60_000), /租约已失效/);
  const nearExpiry = enqueueAuditSigningRotationNotices(null, schedule(now + 1_000), now);
  const expiringClaim = claimAuditSigningRotationNotices(nearExpiry.state, now, 60_000, 'lease-token-00007');
  assert.throws(() => settleAuditSigningRotationNotice(expiringClaim.state, expiringClaim.leases[0].id,
    expiringClaim.leases[0].deliveryToken, { delivered: true }, now + 1_000), /租约已失效/);
});

test('expired leases are reclaimed, schedule removal cancels, and re-adding requeues', () => {
  const queued = enqueueAuditSigningRotationNotices(null, schedule(), now);
  const claimed = claimAuditSigningRotationNotices(queued.state, now, 10_000, 'lease-token-00011');
  const reclaimed = claimAuditSigningRotationNotices(claimed.state, now + 10_000, 10_000, 'lease-token-00012');
  assert.equal(reclaimed.leases.length, 1);
  assert.equal(reclaimed.leases[0].id, claimed.leases[0].id);

  const cancelled = enqueueAuditSigningRotationNotices(reclaimed.state, { version: 1,
    warningBeforeMs: 86_400_000, grace: [] }, now + 10_001);
  assert.equal(cancelled.state.notices[0].status, 'cancelled');
  const requeued = enqueueAuditSigningRotationNotices(cancelled.state, schedule(), now + 10_002);
  assert.equal(requeued.state.notices[0].status, 'pending');
  assert.deepEqual(requeued.due.map(item => item.id), [reclaimed.leases[0].id]);
});

test('invalid schedules, stale revisions and corrupted notice state fail closed', () => {
  assert.throws(() => readAuditSigningRotationNoticeSchedule({ version: 1, warningBeforeMs: 0, grace: [] }), /计划无效/);
  assert.throws(() => readAuditSigningRotationNoticeSchedule({ version: 1, warningBeforeMs: 60_000,
    grace: [{ keyId: 'bad', expiresAt: now }] }), /计划无效/);
  const queued = enqueueAuditSigningRotationNotices(null, schedule(), now);
  const damaged = { ...queued.state, notices: [{ ...queued.state.notices[0], keyId: 'not-a-key-id' }] };
  assert.equal(readAuditSigningRotationNoticeState(damaged, now).degraded, true);
  assert.throws(() => enqueueAuditSigningRotationNotices(damaged, schedule(), now), /状态损坏/);
});
