import assert from 'node:assert/strict';
import test from 'node:test';
import { capacityCleanupView, normalizeCapacityCleanup } from '../src/capacity-retries';
import { cleanupEffectQuery, cleanupEscalationComparison, cleanupEscalationComparisonCsv,
  cleanupEscalationEffect } from '../src/cleanup-effectiveness';
import { createTemplateShare, recordTemplateShareAccess, revokeTemplateShare, sharedTemplateQuery, templateShareStats,
  templateShares, updateTemplateShares } from '../src/cleanup-template-shares';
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

test('share management filters, extends, rotates and batch revokes with optimistic expiry checks', () => {
  const first = createTemplateShare(undefined, { ...base, ttlMinutes: 30 }, now);
  const { share: second, state } = createTemplateShare(first.state, { ...custom, ttlMinutes: 120 }, now);
  const filtered = templateShares(state, now, new URLSearchParams('shares=1&template=overview'));
  assert.deepEqual(filtered.map(share => share.shareId), [first.share.shareId]);
  const expiring = templateShares(state, now, new URLSearchParams('shares=1&expiringMinutes=31'));
  assert.deepEqual(expiring.map(share => share.shareId), [first.share.shareId]);
  assert.deepEqual(templateShares(state, now, new URLSearchParams('shares=1&expiringMinutes=120')), [first.share, second]);
  const extended = updateTemplateShares(state,
    { action: 'extend_template', shareId: first.share.shareId, expectedExpiresAt: first.share.expiresAt, extendMinutes: 30 }, now)!;
  assert.equal('share' in extended.result && extended.result.share.expiresAt, now + 60 * 60_000);
  assert.equal(updateTemplateShares(extended.state, { action: 'extend_template', shareId: first.share.shareId,
    expectedExpiresAt: first.share.expiresAt, extendMinutes: 30 }, now), null);
  const rotated = updateTemplateShares(extended.state, { action: 'rotate_template', shareId: first.share.shareId,
    expectedExpiresAt: now + 60 * 60_000 }, now)!;
  assert.ok('share' in rotated.result && rotated.result.share.shareId !== first.share.shareId);
  const batch = updateTemplateShares(rotated.state, { action: 'revoke_templates',
    targets: [{ shareId: second.shareId, expectedExpiresAt: second.expiresAt },
      { shareId: rotated.result.share.shareId, expectedExpiresAt: rotated.result.share.expiresAt }], confirmed: true }, now)!;
  assert.deepEqual(batch.result, { revokedCount: 2 });
  assert.deepEqual(batch.state?.shares, []);
});

test('share filters and mutations reject mixed selectors, ambiguous targets and unconfirmed batches', () => {
  const { share, state } = createTemplateShare(undefined, base, now);
  for (const extra of ['expiringMinutes=01', 'expiringMinutes=0', 'expiringMinutes=10081', 'expiringMinutes=1&expiringMinutes=2',
    'template=other', 'template=full&template=full', 'shares=1', `shareId=${share.shareId}`, 'format=csv']) {
    assert.throws(() => templateShares(state, now, new URLSearchParams('shares=1&' + extra)), PublicError);
  }
  const target = { shareId: share.shareId, expectedExpiresAt: share.expiresAt };
  const batch = { action: 'revoke_templates', targets: [target], confirmed: true };
  for (const patch of [{ confirmed: false }, { confirmed: 1 }, { targets: [] }, { targets: [target, target] },
    { targets: [null] }, { targets: [{ ...target, extra: 'bad' }] }, { targets: [target, { shareId: share.shareId }] },
    { targets: Array(17).fill(target) }, { action: 'preview_revoke_templates' }, { shareId: share.shareId }]) {
    assert.throws(() => updateTemplateShares(state, { ...batch, ...patch }, now), PublicError);
  }
  for (const patch of [{ expectedExpiresAt: '1' }, { expectedExpiresAt: 1.1 }, { extendMinutes: 1 }, { shareId: 'abc' }]) {
    assert.throws(() => updateTemplateShares(state, { action: 'rotate_template', ...target, ...patch }, now), PublicError);
  }
  assert.deepEqual(templateShares(state, now), [share]);
});

test('extending from the old deadline and rotating cannot exceed the original seven day lifetime or revive expired shares', () => {
  const { share, state } = createTemplateShare(undefined, { ...custom, ttlMinutes: 1 }, now);
  const extend = { action: 'extend_template', shareId: share.shareId, expectedExpiresAt: share.expiresAt, extendMinutes: 10079 };
  for (const extendMinutes of [0, -1, 1.5, 10080, 10081, '5']) {
    assert.throws(() => updateTemplateShares(state, { ...extend, extendMinutes }, now + 1), PublicError);
  }
  const extended = updateTemplateShares(state, extend, share.expiresAt - 1)!;
  const expectedExpiresAt = now + 7 * DAY_MS;
  const rotate = { action: 'rotate_template', shareId: share.shareId, expectedExpiresAt };
  const rotated = updateTemplateShares(extended.state, rotate, expectedExpiresAt - 1)!;
  assert.ok('share' in rotated.result);
  const current = rotated.result.share;
  assert.deepEqual(current, { ...share, shareId: current.shareId, expiresAt: expectedExpiresAt });
  assert.throws(() => updateTemplateShares(rotated.state, { ...extend, shareId: current.shareId,
    expectedExpiresAt, extendMinutes: 1 }, expectedExpiresAt - 1), PublicError);
  assert.equal(updateTemplateShares(state, extend, share.expiresAt), null);
  assert.equal(updateTemplateShares(extended.state, rotate, expectedExpiresAt), null);
});

test('share access statistics persist, distinguish failed lookups and hide expired shares', () => {
  const { state, share } = createTemplateShare(undefined, { ...base, ttlMinutes: 1 }, now);
  let stats = recordTemplateShareAccess(undefined, share.shareId, true, now + 1);
  stats = recordTemplateShareAccess(stats, share.shareId, true, now + 2);
  stats = recordTemplateShareAccess(stats, share.shareId, false, now + 3);
  assert.deepEqual(templateShareStats(stats, state, now + 4, new URLSearchParams('shareStats=1')), [{
    shareId: share.shareId, views: 2, lastViewedAt: now + 2, failedViews: 1,
  }]);
  assert.deepEqual(templateShareStats(stats, state, now + 60_000, new URLSearchParams('shareStats=1')), []);
  assert.deepEqual(templateShareStats(stats, state, now + 4), [{
    shareId: share.shareId, views: 2, lastViewedAt: now + 2, failedViews: 1,
  }]);
});

test('share access trends persist UTC daily counts and mark legacy or truncated windows partial', () => {
  const { state, share } = createTemplateShare(undefined, { ...base, ttlMinutes: 10080 }, now);
  let stats: unknown = { version: 2, trackingFrom: now - 1000, truncatedThrough: null, entries: [] };
  stats = recordTemplateShareAccess(stats, share.shareId, true, now + 1);
  stats = recordTemplateShareAccess(stats, share.shareId, false, now + 2);
  const nextDay = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS + 1;
  stats = recordTemplateShareAccess(stats, share.shareId, true, nextDay);

  const report = templateShareStats(stats, state, nextDay + 10, new URLSearchParams('shareTrend=1&days=2')) as any;
  assert.equal(report.scope, 'template_share_access_trend');
  assert.equal(report.partial, true);
  assert.equal(report.shares[0].partial, true);
  assert.deepEqual(report.series.map((row: any) => [row.views, row.failedViews, row.attempts]), [[1, 1, 2], [1, 0, 1]]);
  assert.deepEqual(report.totals, { views: 2, failedViews: 1, attempts: 3 });
  assert.equal(report.shares[0].shareId, share.shareId);

  const legacy = { version: 1, entries: [{ shareId: share.shareId, views: 4, lastViewedAt: now + 1, failedViews: 0 }] };
  const legacyTrend = templateShareStats(legacy, state, nextDay, new URLSearchParams('shareTrend=1&days=2')) as any;
  assert.equal(legacyTrend.partial, true);
  for (const query of ['shareTrend=1&days=0', 'shareTrend=1&days=31', 'shareTrend=1&days=1&days=2',
    'shareTrend=1&format=csv', 'shareTrend=1&shareId=invalid']) {
    assert.throws(() => templateShareStats(stats, state, nextDay, new URLSearchParams(query)), PublicError);
  }
});
