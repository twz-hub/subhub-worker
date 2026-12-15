import assert from 'node:assert/strict';
import test from 'node:test';
import { capacityCleanupView, normalizeCapacityCleanup } from '../src/capacity-retries';
import { cleanupEffectQuery, cleanupEscalationComparison, cleanupEscalationComparisonCsv,
  cleanupEscalationEffect } from '../src/cleanup-effectiveness';
import { createTemplateShare, revokeTemplateShare, sharedTemplateQuery, templateShares } from '../src/cleanup-template-shares';
import { DAY_MS } from '../src/free-policy';
import { PublicError } from '../src/util';

const now = Date.parse('2026-12-15T01:23:45Z');
const base = { action: 'share_template', effectDays: 7, template: 'overview' };
const custom = { ...base, template: 'custom', metrics: 'recoveryMs.p95,active,timers.recoveryPercent' };

test('sharing persists only the window and template definition and preserves native CSV output on restart', () => {
  const view = capacityCleanupView(undefined, normalizeCapacityCleanup(undefined, now), now);
  for (const request of [base, { ...base, template: 'full' }, { ...base, template: 'latency' }, custom]) {
    const { state, share } = createTemplateShare(undefined, request, now);
    const { action: _action, ...definition } = request;
    assert.deepEqual(share, { version: 1, shareId: share.shareId, createdAt: now, expiresAt: now + DAY_MS, ...definition });
    const restored = JSON.parse(JSON.stringify(state));
    assert.deepEqual(templateShares(restored, now), [share]);
    const params = new URLSearchParams({ effectDays: '7', compare: 'previous', format: 'csv', template: request.template });
    if ('metrics' in request) params.set('metrics', request.metrics);
    const direct = cleanupEffectQuery(params)!;
    const shared = sharedTemplateQuery(restored, share.shareId, now + 1)!;
    assert.deepEqual(shared, direct);
    if (request.template === 'custom') assert.deepEqual(shared.metrics,
      ['recoveryMs.p95', 'active', 'timers.recoveryPercent', 'recoveryMs.samples', 'timers.decided']);
    const report = cleanupEscalationEffect(view, shared.days);
    const comparison = cleanupEscalationComparison(view, report);
    assert.equal(cleanupEscalationComparisonCsv(report, comparison, shared.metrics),
      cleanupEscalationComparisonCsv(report, comparison, direct.metrics));
  }
});

test('revocation is idempotent, persists across restart and leaves other copies active until their exact expiry', () => {
  const first = createTemplateShare(undefined, custom, now);
  const second = createTemplateShare(first.state, { ...custom, ttlMinutes: 1 }, now);
  assert.notEqual(first.share.shareId, second.share.shareId);
  assert.deepEqual(templateShares(second.state, now), [second.share, first.share]);
  const request = { action: 'revoke_template', shareId: first.share.shareId };
  const revoked = revokeTemplateShare(second.state, request, now);
  assert.equal(revoked.revoked, true);
  const restored = JSON.parse(JSON.stringify(revoked.state));
  assert.equal(sharedTemplateQuery(restored, request.shareId, now), null);
  assert.deepEqual(revokeTemplateShare(restored, request, now), { state: restored, revoked: false });
  assert.ok(sharedTemplateQuery(restored, second.share.shareId, now + 59_999));
  assert.equal(sharedTemplateQuery(restored, second.share.shareId, now + 60_000), null);
  assert.deepEqual(templateShares(restored, now + 60_000), []);
  assert.equal(second.state.shares.length, 2);
});

test('the active share cap never evicts a live template and expired slots are reusable', () => {
  const first = createTemplateShare(undefined, { ...base, ttlMinutes: 1 }, now);
  let state = first.state;
  for (let count = 1; count < 16; count++) state = createTemplateShare(state, base, now).state;
  assert.throws(() => createTemplateShare(state, base, now), /上限/);
  assert.equal(templateShares(state, now).length, 16);
  const later = now + 60_000;
  const next = createTemplateShare(state, { ...base, ttlMinutes: 10080, effectDays: 30 }, later);
  assert.equal(next.state.shares.length, 16);
  assert.equal(next.share.expiresAt, later + 7 * DAY_MS);
  assert.equal(next.state.shares.some(item => item.shareId === first.share.shareId), false);
});

test('sharing rejects invalid types, unreviewed fields, unsupported metrics and malformed revocations', () => {
  for (const patch of [{ action: 'other' }, { effectDays: '7' }, { effectDays: 0 }, { effectDays: 31 }, { effectDays: 1.2 },
    { template: 'unknown' }, { template: 'custom' }, { metrics: 'opened' }, { metrics: null }, { ttlMinutes: 0 },
    { ttlMinutes: 10081 }, { ttlMinutes: 1.5 }, { ttlMinutes: '5' }, { url: 'https://example.invalid' }, { report: {} }]) {
    assert.throws(() => createTemplateShare(undefined, { ...base, ...patch }, now), PublicError);
  }
  for (const metrics of ['opened,opened', 'unlisted', 'opened&template=full', ['opened'], 'a'.repeat(513)]) {
    assert.throws(() => createTemplateShare(undefined, { ...custom, metrics }, now), PublicError);
  }
  const { state, share } = createTemplateShare(undefined, base, now);
  for (const shareId of ['', '1', 'https://example.invalid', share.shareId + ' ']) {
    assert.throws(() => sharedTemplateQuery(state, shareId, now), PublicError);
    assert.throws(() => revokeTemplateShare(state, { action: 'revoke_template', shareId }, now), PublicError);
  }
  assert.throws(() => revokeTemplateShare(state, { action: 'revoke_template', shareId: share.shareId, extra: 1 }, now), PublicError);
});

test('invalid records and ambiguous IDs cannot produce a report or leak arbitrary state', () => {
  const { share } = createTemplateShare(undefined, custom, now);
  const other = createTemplateShare(undefined, base, now).share;
  for (const patch of [{ version: 2 }, { metrics: 'missing' }, { template: 'overview' }, { bad: 'payload' },
    { createdAt: now + 1 }, { expiresAt: now + 1 }, { expiresAt: now + 8 * DAY_MS }, { effectDays: 31 }]) {
    const raw = { version: 1, shares: [null, other, { ...share, ...patch }] };
    assert.deepEqual(templateShares(raw, now), [other]);
    assert.equal(sharedTemplateQuery(raw, share.shareId, now), null);
  }
  const duplicate = { version: 1, shares: [share, { ...share, effectDays: 2 }] };
  assert.equal(sharedTemplateQuery(duplicate, share.shareId, now), null);
  for (const raw of [{ version: 2, shares: [share] }, { version: 1, shares: {} }, { version: 1, shares: Array(17).fill(share) }]) {
    assert.deepEqual(templateShares(raw, now), []);
    assert.throws(() => createTemplateShare(raw, base, now), PublicError);
  }
});
