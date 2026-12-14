import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSourceSla, evaluateSourceSla, validateSourceSlaPolicy } from '../src/source-sla';
import { normalizeSyncObservations, recordSourceSync } from '../src/sync-observations';

const now = Date.UTC(2026, 11, 12);
const success = (attempts: number, successes: number, lastSyncAt = now) => ({ attempts, successes,
  lastHashHit: 0, lastSyncAt, lastAttemptAt: now, lastHashHitAt: null, observedSince: now - 1000, lastError: null });

test('policy preview compares the same observations and includes changes in reasons even without a status change', () => {
  const policy = { version: 1, minimumAttempts: 2, maximumFailureRate: 0.25, staleAfterMs: 60_000 };
  const rows = [
    { id: 'unchanged', enabled: true, observation: success(8, 6, now - 60_000) },
    { id: 'disabled', enabled: false, observation: success(5, 1) },
    { id: 'missing', enabled: true, observation: { attempts: 3, successes: 3, url: 'PRIVATE' } },
    { id: 'breach', enabled: true, observation: success(5, 1, now - 60_001) },
    { id: 'threshold', enabled: true, observation: success(10, 5) },
  ];
  const preview = compareSourceSla(rows, policy, now);
  const failure = 'SLA_SYNC_FAILURE_RATE_EXCEEDED';
  assert.equal(preview.enabledSources, 4);
  assert.deepEqual(preview.changes.map(row => row.sourceId), ['breach', 'missing', 'threshold']);
  assert.deepEqual(preview.changes[0].before.findingCodes, [failure]);
  assert.deepEqual(preview.changes[0].after.findingCodes, [failure, 'SLA_SYNC_SUCCESS_STALE']);
  assert.deepEqual(preview.changes[0].introducedFindings, ['SLA_SYNC_SUCCESS_STALE']);
  assert.deepEqual(preview.changes[0].clearedFindings, []);
  assert.deepEqual(preview.changes[0].relevantPolicyDimensions, ['staleAfterMs']);
  assert.equal(preview.changes[1].before.unknownReason, 'insufficient_attempts');
  assert.equal(preview.changes[1].after.unknownReason, 'missing_success_timestamp');
  assert.deepEqual(preview.changes[1].relevantPolicyDimensions, ['minimumAttempts']);
  assert.equal(preview.changes[2].before.status, 'within_sla');
  assert.equal(preview.changes[2].after.status, 'breached');
  assert.deepEqual(preview.changes[2].introducedFindings, ['SLA_SYNC_FAILURE_RATE_EXCEEDED']);
  assert.deepEqual(preview.changes[2].relevantPolicyDimensions, ['maximumFailureRate']);
  assert.equal(preview.baseline.breached, 1);
  assert.deepEqual(preview.candidate, { policy, breached: 2, withinSla: 1, unknown: 2 });
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|disabled|unchanged/);
  assert.deepEqual(compareSourceSla(rows.reverse(), policy, now), preview);
  assert.deepEqual(compareSourceSla(rows, preview.baseline.policy, now).changes, []);
});

test('relaxing a policy can resolve breaches or leave a source without sufficient evidence', () => {
  const policy = { version: 1, minimumAttempts: 6, maximumFailureRate: 0.9, staleAfterMs: 30 * 86_400_000 };
  const preview = compareSourceSla([{ id: 'rate', enabled: true, observation: success(5, 1) },
    { id: 'stale', enabled: true, observation: success(8, 7, now - 8 * 86_400_000) }], policy, now);
  assert.deepEqual(preview.changes.map(row => [row.before.status, row.after.status]),
    [['breached', 'unknown'], ['breached', 'within_sla']]);
  assert.deepEqual(preview.changes[0].clearedFindings, ['SLA_SYNC_FAILURE_RATE_EXCEEDED']);
  assert.deepEqual(preview.changes[0].relevantPolicyDimensions, ['minimumAttempts', 'maximumFailureRate']);
  assert.deepEqual(preview.changes[1].clearedFindings, ['SLA_SYNC_SUCCESS_STALE']);
  assert.deepEqual(preview.changes[1].relevantPolicyDimensions, ['staleAfterMs']);
  assert.deepEqual(compareSourceSla([], policy, now).changes, []);
});

test('policy preview can identify multiple independently relevant dimensions', () => {
  const candidate = { version: 1, minimumAttempts: 2, maximumFailureRate: 0.25, staleAfterMs: 60_000 };
  const preview = compareSourceSla([{ id: 'joint', enabled: true, observation: success(3, 2, now - 60_001) }], candidate, now);
  assert.equal(preview.changes[0].before.status, 'unknown');
  assert.equal(preview.changes[0].after.status, 'breached');
  assert.deepEqual(preview.changes[0].introducedFindings, ['SLA_SYNC_FAILURE_RATE_EXCEEDED', 'SLA_SYNC_SUCCESS_STALE']);
  assert.deepEqual(preview.changes[0].relevantPolicyDimensions, ['staleAfterMs', 'minimumAttempts']);
});

test('source SLA keeps insufficient and disabled sources unknown and reports threshold breaches', () => {
  const result = evaluateSourceSla([
    { id: 'few', enabled: true, observation: success(2, 1) },
    { id: 'disabled', enabled: false, observation: success(10, 0) },
    { id: 'met', enabled: true, observation: success(10, 8) },
    { id: 'failed', enabled: true, observation: success(10, 2) },
    { id: 'stale', enabled: true, observation: success(10, 9, now - 8 * 86_400_000) },
  ], undefined, now);
  assert.equal(result.sources.find(row => row.sourceId === 'few')?.status, 'unknown');
  assert.equal(result.sources.find(row => row.sourceId === 'few')?.attemptsBelowMinimum, 3);
  assert.equal(result.sources.find(row => row.sourceId === 'few')?.failureRateMarginPercentagePoints, 0);
  assert.equal(result.sources.find(row => row.sourceId === 'disabled')?.status, 'unknown');
  assert.equal(result.sources.find(row => row.sourceId === 'met')?.status, 'within_sla');
  assert.deepEqual(result.sources.find(row => row.sourceId === 'failed')?.findings.map(row => row.code), ['SLA_SYNC_FAILURE_RATE_EXCEEDED']);
  assert.deepEqual(result.sources.find(row => row.sourceId === 'stale')?.findings.map(row => row.code), ['SLA_SYNC_SUCCESS_STALE']);
  assert.equal(result.summary.breached, 2);
  assert.equal(result.sources.find(row => row.sourceId === 'met')?.attemptsBelowMinimum, 0);
  assert.equal(result.sources.find(row => row.sourceId === 'met')?.failureRateMarginPercentagePoints, 30);
  assert.equal(result.sources.find(row => row.sourceId === 'failed')?.failureRateMarginPercentagePoints, -30);
});

test('source SLA recommends a bounded next action from the actual evaluation state', () => {
  const result = evaluateSourceSla([
    { id: 'disabled', enabled: false, observation: success(10, 10) },
    { id: 'insufficient', enabled: true, observation: success(2, 2) },
    { id: 'missing-time', enabled: true, observation: { attempts: 5, successes: 4 } },
    { id: 'stale', enabled: true, observation: success(5, 5, now - 8 * 86_400_000) },
    { id: 'failures', enabled: true, observation: success(5, 1) },
    { id: 'both', enabled: true, observation: success(5, 1, now - 8 * 86_400_000) },
    { id: 'healthy', enabled: true, observation: success(5, 5) },
  ], undefined, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row.recommendedAction]));
  assert.deepEqual(byId.get('disabled'), { code: 'review_sync_configuration', consecutiveSuccessesToRecover: null });
  assert.deepEqual(byId.get('insufficient'), { code: 'collect_minimum_attempts', consecutiveSuccessesToRecover: null });
  assert.deepEqual(byId.get('missing-time'), { code: 'verify_success_observation', consecutiveSuccessesToRecover: null });
  assert.deepEqual(byId.get('stale'), { code: 'sync_stale_source', consecutiveSuccessesToRecover: 1 });
  assert.deepEqual(byId.get('failures'), { code: 'continue_successful_syncs', consecutiveSuccessesToRecover: 3 });
  assert.deepEqual(byId.get('both'), { code: 'sync_and_review_failures', consecutiveSuccessesToRecover: 3 });
  assert.deepEqual(byId.get('healthy'), { code: 'continue_monitoring', consecutiveSuccessesToRecover: null });
  assert.doesNotMatch(JSON.stringify(result), /https?:|password|private/i);
});

test('source SLA policy preview applies strict per-source overrides and attributes the changed threshold', () => {
  const rows = [
    { id: 'critical', enabled: true, observation: success(5, 5, now - 60_001) },
    { id: 'ordinary', enabled: true, observation: success(5, 5, now - 60_001) },
  ];
  const policy = { version: 1 as const, staleAfterMs: 7 * 86_400_000, minimumAttempts: 5,
    maximumFailureRate: 0.5, sourceOverrides: { critical: { staleAfterMs: 60_000 } } };
  const candidate = evaluateSourceSla(rows, policy, now);
  assert.equal(candidate.sources.find(source => source.sourceId === 'critical')?.status, 'breached');
  assert.equal(candidate.sources.find(source => source.sourceId === 'ordinary')?.status, 'within_sla');
  assert.deepEqual(candidate.policy, policy);

  const preview = compareSourceSla(rows, policy, now);
  assert.deepEqual(preview.changes.map(change => change.sourceId), ['critical']);
  assert.deepEqual(preview.changes[0].introducedFindings, ['SLA_SYNC_SUCCESS_STALE']);
  assert.deepEqual(preview.changes[0].relevantPolicyDimensions, ['staleAfterMs']);
  assert.equal(preview.baseline.withinSla, 2);
  assert.equal(preview.candidate.breached, 1);
});

test('source SLA overrides are strict, bounded and must reference a supplied source', () => {
  const valid = JSON.parse('{"version":1,"staleAfterMs":60000,"minimumAttempts":5,"maximumFailureRate":0.5,"sourceOverrides":{"__proto__":{"minimumAttempts":1}}}');
  const normalized = validateSourceSlaPolicy(valid);
  assert.equal(normalized.sourceOverrides?.['__proto__']?.minimumAttempts, 1);
  assert.throws(() => evaluateSourceSla([], normalized, now), /未知来源/);
  assert.throws(() => validateSourceSlaPolicy({ ...valid, sourceOverrides: { source: {} } }), /策略无效/);
  assert.throws(() => validateSourceSlaPolicy({ ...valid, sourceOverrides: { source: { staleAfterMs: 0 } } }), /策略无效/);
  assert.throws(() => validateSourceSlaPolicy({ ...valid, sourceOverrides: { source: { minimumAttempts: 101 } } }), /策略无效/);
  assert.throws(() => validateSourceSlaPolicy({ ...valid, sourceOverrides: { source: { maximumFailureRate: 1.1 } } }), /策略无效/);
  assert.throws(() => validateSourceSlaPolicy({ ...valid, sourceOverrides: { source: { attempts: 1 } } }), /策略无效/);
  assert.throws(() => validateSourceSlaPolicy({ ...valid, sourceOverrides: Object.fromEntries(
    Array.from({ length: 101 }, (_, index) => [`source-${index}`, { minimumAttempts: 1 }])) }), /策略无效/);
});

test('source SLA exposes failure-rate margin as diagnostic headroom only', () => {
  const result = evaluateSourceSla([
    { id: 'no-attempts', enabled: true, observation: {} },
    { id: 'exact-boundary', enabled: true, observation: success(4, 2) },
    { id: 'over-boundary', enabled: true, observation: success(4, 1) },
  ], { version: 1, staleAfterMs: 7 * 86_400_000, minimumAttempts: 1, maximumFailureRate: 0.5 }, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('no-attempts')?.failureRateMarginPercentagePoints, null);
  assert.equal(byId.get('no-attempts')?.failureCountHeadroom, null);
  assert.equal(byId.get('exact-boundary')?.failureRateMarginPercentagePoints, 0);
  assert.equal(byId.get('exact-boundary')?.failureCountHeadroom, 0);
  assert.equal(byId.get('exact-boundary')?.status, 'within_sla');
  assert.equal(byId.get('over-boundary')?.failureRateMarginPercentagePoints, -25);
  assert.equal(byId.get('over-boundary')?.failureCountHeadroom, -1);
  assert.equal(byId.get('over-boundary')?.status, 'breached');
});

test('source SLA reports the bounded share of successful syncs that were hash hits', () => {
  const result = evaluateSourceSla([
    { id: 'no-successes', enabled: true, observation: { attempts: 2, successes: 0, lastHashHit: 1 } },
    { id: 'half-hits', enabled: true, observation: { attempts: 10, successes: 8, lastHashHit: 4 } },
    { id: 'all-hits', enabled: true, observation: { attempts: 5, successes: 5, lastHashHit: 5 } },
    { id: 'invalid-hit-count', enabled: true, observation: { attempts: 5, successes: 2, lastHashHit: 9 } },
  ], undefined, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('no-successes')?.hashHitPercent, null);
  assert.equal(byId.get('half-hits')?.hashHitPercent, 50);
  assert.equal(byId.get('all-hits')?.hashHitPercent, 100);
  assert.equal(byId.get('invalid-hit-count')?.hashHitPercent, 100);
  assert.ok(result.sources.every(row => row.hashHitPercent === null || row.hashHitPercent >= 0 && row.hashHitPercent <= 100));
});

test('source SLA exposes only the minimum-attempt gap without affecting disabled or breach state', () => {
  const result = evaluateSourceSla([
    { id: 'sparse-failure', enabled: true, observation: { attempts: 2, successes: 0 } },
    { id: 'disabled-sparse', enabled: false, observation: { attempts: 1, successes: 1 } },
    { id: 'eligible-failure', enabled: true, observation: { attempts: 5, successes: 0 } },
  ], undefined, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('sparse-failure')?.attemptsBelowMinimum, 3);
  assert.equal(byId.get('disabled-sparse')?.attemptsBelowMinimum, 4);
  assert.equal(byId.get('eligible-failure')?.attemptsBelowMinimum, 0);
  assert.equal(byId.get('sparse-failure')?.status, 'unknown');
  assert.equal(byId.get('disabled-sparse')?.status, 'unknown');
  assert.equal(byId.get('eligible-failure')?.status, 'breached');
});

test('source SLA bounds policy, rows, timestamps and exposes no source metadata', () => {
  const policy = { version: 1, staleAfterMs: 60_000, minimumAttempts: 1, maximumFailureRate: 0.25 };
  assert.deepEqual(validateSourceSlaPolicy(policy), policy);
  for (const invalid of [null, { ...policy, secret: 'x' }, { ...policy, staleAfterMs: 1 },
    { ...policy, minimumAttempts: 101 }, { ...policy, maximumFailureRate: 2 }]) {
    assert.throws(() => validateSourceSlaPolicy(invalid));
  }
  assert.throws(() => evaluateSourceSla(Array(101).fill({ id: 'x' }), undefined, now));
  assert.throws(() => evaluateSourceSla([{ id: '__proto__' }, { id: '__proto__' }], undefined, now));
  const result = evaluateSourceSla([{ id: 'source-1', enabled: true, observation: { attempts: 5, successes: 4,
    lastSyncAt: now + 10_000, url: 'https://private/token', lastError: 'secret' } }], undefined, now);
  const text = JSON.stringify(result);
  assert.ok(!text.includes('private') && !text.includes('secret'));
  assert.equal(result.sources[0].lastSuccessAt, null);
});

test('source SLA does not label success history with unusable timestamps healthy', () => {
  const result = evaluateSourceSla([
    { id: 'missing-time', enabled: true, observation: { attempts: 10, successes: 8, lastSyncAt: null } },
    { id: 'future-time', enabled: true, observation: success(10, 8, now + 1) },
    { id: 'failure-still-breaches', enabled: true, observation: { attempts: 10, successes: 2, lastSyncAt: null } },
  ], undefined, now);
  assert.equal(result.sources.find(row => row.sourceId === 'missing-time')?.status, 'unknown');
  assert.equal(result.sources.find(row => row.sourceId === 'missing-time')?.dataQuality, 'missing_success_timestamp');
  assert.equal(result.sources.find(row => row.sourceId === 'future-time')?.status, 'unknown');
  assert.equal(result.sources.find(row => row.sourceId === 'failure-still-breaches')?.status, 'breached');
});

test('source SLA reports the latest observed attempt without changing cumulative SLA status', () => {
  const result = evaluateSourceSla([
    { id: 'last-success', enabled: true, observation: success(3, 3) },
    { id: 'last-failure', enabled: true, observation: { ...success(3, 2, now - 1000), lastAttemptAt: now,
      lastError: { code: 'fetch_failed', at: now } } },
    { id: 'unknown-attempt', enabled: true, observation: { attempts: 3, successes: 2, lastAttemptAt: now - 10 } },
    { id: 'future-attempt', enabled: true, observation: { ...success(3, 3), lastAttemptAt: now + 1 } },
  ], { version: 1, staleAfterMs: 7 * 86_400_000, minimumAttempts: 5, maximumFailureRate: 0.5 }, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.deepEqual(byId.get('last-success')?.latestAttempt, { at: now, ageMs: 0, outcome: 'success', errorCode: null });
  assert.deepEqual(byId.get('last-failure')?.latestAttempt, { at: now, ageMs: 0, outcome: 'failure', errorCode: 'fetch_failed' });
  assert.deepEqual(byId.get('unknown-attempt')?.latestAttempt, { at: now - 10, ageMs: 10, outcome: 'unknown', errorCode: null });
  assert.deepEqual(byId.get('future-attempt')?.latestAttempt, { at: null, ageMs: null, outcome: 'unknown', errorCode: null });
  assert.equal(byId.get('last-failure')?.status, 'unknown');
  assert.equal(byId.get('last-success')?.status, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /fetch_failed.*private|lastError|url/);
});

test('source SLA reports a bounded cumulative observation age without changing eligibility', () => {
  const result = evaluateSourceSla([
    { id: 'known-window', enabled: true, observation: { ...success(5, 4), observedSince: now - 123_456 } },
    { id: 'missing-window', enabled: true, observation: { ...success(5, 4), observedSince: null } },
    { id: 'future-window', enabled: true, observation: { ...success(5, 4), observedSince: now + 1 } },
  ], undefined, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('known-window')?.observationWindowMs, 123_456);
  assert.equal(byId.get('missing-window')?.observationWindowMs, null);
  assert.equal(byId.get('future-window')?.observationWindowMs, null);
  assert.ok(result.sources.every(row => row.status === 'within_sla'));
});

test('source SLA reports time remaining to the stale threshold without changing findings', () => {
  const policy = { version: 1, staleAfterMs: 60_000, minimumAttempts: 1, maximumFailureRate: 1 };
  const result = evaluateSourceSla([
    { id: 'fresh', enabled: true, observation: success(1, 1, now - 10_000) },
    { id: 'at-boundary', enabled: true, observation: success(1, 1, now - 60_000) },
    { id: 'stale', enabled: true, observation: success(1, 1, now - 60_001) },
    { id: 'no-success-time', enabled: true, observation: { attempts: 1, successes: 0 } },
  ], policy, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('fresh')?.staleInMs, 50_000);
  assert.equal(byId.get('fresh')?.staleOverdueMs, 0);
  assert.equal(byId.get('fresh')?.staleThresholdAt, now + 50_000);
  assert.equal(byId.get('at-boundary')?.staleInMs, 0);
  assert.equal(byId.get('at-boundary')?.staleOverdueMs, 0);
  assert.equal(byId.get('at-boundary')?.staleThresholdAt, now);
  assert.equal(byId.get('at-boundary')?.status, 'within_sla');
  assert.equal(byId.get('stale')?.staleInMs, 0);
  assert.equal(byId.get('stale')?.staleOverdueMs, 1);
  assert.equal(byId.get('stale')?.status, 'breached');
  assert.equal(result.summary.staleSuccesses, 1);
  assert.equal(byId.get('no-success-time')?.staleInMs, null);
  assert.equal(byId.get('no-success-time')?.staleOverdueMs, null);
  assert.equal(byId.get('no-success-time')?.staleThresholdAt, null);
  assert.equal(byId.get('fresh')?.successAgeMs, 10_000);
  assert.equal(byId.get('no-success-time')?.successAgeMs, null);
});

test('source SLA reports age of the latest hash hit without changing SLA findings', () => {
  const result = evaluateSourceSla([
    { id: 'recent-hit', enabled: true, observation: { ...success(5, 5), lastHashHit: 2, lastHashHitAt: now - 1234 } },
    { id: 'missing-hit-time', enabled: true, observation: { attempts: 5, successes: 5, lastHashHit: 1 } },
    { id: 'future-hit-time', enabled: true, observation: { ...success(5, 5), lastHashHit: 1, lastHashHitAt: now + 1 } },
  ], undefined, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('recent-hit')?.lastHashHitAgeMs, 1234);
  assert.equal(byId.get('missing-hit-time')?.lastHashHitAgeMs, null);
  assert.equal(byId.get('future-hit-time')?.lastHashHitAgeMs, null);
  assert.equal(byId.get('recent-hit')?.status, 'within_sla');
  assert.equal(byId.get('missing-hit-time')?.status, 'unknown');
  assert.equal(byId.get('future-hit-time')?.status, 'within_sla');
});

test('source SLA summary counts stale-success breaches separately from other breaches', () => {
  const result = evaluateSourceSla([
    { id: 'stale', enabled: true, observation: success(1, 1, now - 60_001) },
    { id: 'failure-rate', enabled: true, observation: { attempts: 2, successes: 0 } },
    { id: 'healthy', enabled: true, observation: success(5, 5, now - 1000) },
  ], { version: 1, staleAfterMs: 60_000, minimumAttempts: 1, maximumFailureRate: 0.5 }, now);
  assert.equal(result.summary.breached, 2);
  assert.equal(result.summary.staleSuccesses, 1);
  assert.equal(result.summary.failureRateBreaches, 1);
});

test('source SLA summary counts unusable success timestamps without changing findings or status', () => {
  const result = evaluateSourceSla([
    { id: 'complete', enabled: true, observation: success(5, 4) },
    { id: 'missing', enabled: true, observation: { attempts: 5, successes: 4, lastSyncAt: null } },
    { id: 'future', enabled: true, observation: success(5, 4, now + 1) },
    { id: 'disabled', enabled: false, observation: { attempts: 5, successes: 3 } },
    { id: 'sparse', enabled: true, observation: { attempts: 1, successes: 1 } },
    { id: 'breach', enabled: true, observation: { attempts: 5, successes: 1 } },
    { id: 'failed', enabled: true, observation: { attempts: 5, successes: 0, lastSyncAt: null } },
  ], undefined, now);
  const byId = new Map(result.sources.map(row => [row.sourceId, row]));
  assert.equal(result.summary.sourcesMissingSuccessTimestamp, 5);
  assert.equal(result.summary.failureRateBreaches, 2);
  assert.equal(byId.get('complete')?.status, 'within_sla');
  assert.equal(byId.get('missing')?.status, 'unknown');
  assert.equal(byId.get('future')?.status, 'unknown');
  assert.equal(byId.get('disabled')?.status, 'unknown');
  assert.equal(byId.get('sparse')?.status, 'unknown');
  assert.equal(byId.get('breach')?.status, 'breached');
  assert.equal(byId.get('failed')?.status, 'breached');
  assert.deepEqual(byId.get('failed')?.findings.map(finding => finding.code), ['SLA_SYNC_FAILURE_RATE_EXCEEDED']);
});

test('source SLA attributes each unknown once and keeps independent breaches ahead of missing evidence', () => {
  const report = evaluateSourceSla([
    { id: 'disabled', enabled: false, observation: { attempts: 1, successes: 1 } },
    { id: 'no-observations', enabled: true },
    { id: 'sparse-missing', enabled: true, observation: { attempts: 4, successes: 2 } },
    { id: 'future', enabled: true, observation: success(5, 5, now + 1) },
    { id: 'sparse-stale', enabled: true, observation: success(1, 1, now - 7 * 86_400_000 - 1) },
    { id: 'failure-missing', enabled: true, observation: { attempts: 5, successes: 1 } },
    { id: 'healthy', enabled: true, observation: success(5, 5) },
  ], undefined, now);
  const byId = new Map(report.sources.map(row => [row.sourceId, row]));
  assert.deepEqual(report.summary.unknownReasons, { disabled: 1, insufficient_attempts: 2, missing_success_timestamp: 1 });
  assert.equal(Object.values(report.summary.unknownReasons).reduce((sum, count) => sum + count, 0), report.summary.unknown);
  assert.equal(report.summary.sourcesMissingSuccessTimestamp, 4);
  assert.equal(byId.get('disabled')?.unknownReason, 'disabled');
  assert.equal(byId.get('no-observations')?.unknownReason, 'insufficient_attempts');
  assert.equal(byId.get('sparse-missing')?.unknownReason, 'insufficient_attempts');
  assert.equal(byId.get('future')?.unknownReason, 'missing_success_timestamp');
  assert.equal(byId.get('sparse-stale')?.status, 'breached');
  assert.deepEqual(byId.get('sparse-stale')?.findings.map(finding => finding.code), ['SLA_SYNC_SUCCESS_STALE']);
  assert.equal(byId.get('failure-missing')?.status, 'breached');
  assert.equal(byId.get('healthy')?.status, 'within_sla');
  assert.ok(report.sources.every(row => (row.unknownReason !== null) === (row.status === 'unknown')));
});

test('source SLA forecasts only currently healthy successes that become strictly stale within 24 hours', () => {
  const day = 86_400_000;
  const atThreshold = (offset: number) => success(5, 5, now - 7 * day + offset);
  const rows = [
    { id: 'already-stale', enabled: true, observation: atThreshold(-1) },
    { id: 'current-boundary', enabled: true, observation: atThreshold(0) },
    { id: 'almost-day', enabled: true, observation: atThreshold(day - 1) },
    { id: 'end-boundary', enabled: true, observation: atThreshold(day) },
    { id: 'later', enabled: true, observation: atThreshold(day + 1) },
    { id: 'disabled', enabled: false, observation: atThreshold(100) },
    { id: 'too-few', enabled: true, observation: success(3, 3, now - 7 * day + 100) },
    { id: 'breached', enabled: true, observation: success(5, 1, now - 7 * day + 100) },
  ];
  const current = evaluateSourceSla(rows, undefined, now);
  assert.equal(current.summary.staleWithin24Hours, 2);
  assert.equal(current.summary.nextStaleThresholdAt, now);
  const next = evaluateSourceSla(rows, undefined, now + 1);
  assert.equal(next.summary.staleWithin24Hours, 2);
  assert.equal(next.summary.nextStaleThresholdAt, now + day - 1);
  assert.equal(next.summary.staleSuccesses, current.summary.staleSuccesses + 1);
});

test('source SLA counts overlapping failure and freshness risks once per compliant source', () => {
  const day = 86_400_000;
  const boundary = now - 7 * day;
  const rows = [
    { id: 'both', enabled: true, observation: success(6, 3, boundary) },
    { id: 'failure', enabled: true, observation: success(6, 3, boundary + day) },
    { id: 'freshness', enabled: true, observation: success(5, 3, boundary + day - 1) },
    { id: 'freshness-again', enabled: true, observation: success(5, 5, boundary) },
    { id: 'neither', enabled: true, observation: success(5, 3) },
    { id: 'disabled', enabled: false, observation: success(6, 3, boundary) },
    { id: 'insufficient', enabled: true, observation: success(4, 2, boundary) },
    { id: 'already-stale', enabled: true, observation: success(6, 3, boundary - 1) },
    { id: 'already-failed', enabled: true, observation: success(6, 2, boundary) },
  ];
  const { summary } = evaluateSourceSla(rows, undefined, now);
  const risk = summary.withinSlaRisk;
  assert.deepEqual(risk, { oneFailureOnly: 1, staleWithin24HoursOnly: 2, both: 1, neither: 1 });
  assert.equal(Object.values(risk).reduce((sum, count) => sum + count, 0), summary.withinSla);
  assert.equal(risk.oneFailureOnly + risk.both, summary.withinSlaOneFailureFromBreach);
  assert.equal(risk.staleWithin24HoursOnly + risk.both, summary.staleWithin24Hours);
  assert.deepEqual(evaluateSourceSla(rows.reverse(), undefined, now).summary.withinSlaRisk, risk);
  assert.deepEqual(evaluateSourceSla(rows, undefined, now + 1).summary.withinSlaRisk,
    { oneFailureOnly: 0, staleWithin24HoursOnly: 1, both: 1, neither: 1 });
});

test('SLA distance summary partitions compliant sources by consecutive failures to breach', () => {
  const policy = { version: 1, staleAfterMs: 30 * 86_400_000, minimumAttempts: 5, maximumFailureRate: 0.5 };
  const report = evaluateSourceSla([
    { id: 'one', enabled: true, observation: success(6, 3) },
    { id: 'two', enabled: true, observation: success(5, 3) },
    { id: 'many', enabled: true, observation: success(5, 5) },
    { id: 'counter-limit', enabled: true, observation: success(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) },
    { id: 'breached', enabled: true, observation: success(5, 2) },
    { id: 'disabled', enabled: false, observation: success(5, 0) },
  ], policy, now);
  assert.equal(report.summary.withinSla, 4);
  assert.deepEqual(report.summary.withinSlaFailureBreachDistance,
    { oneFailure: 1, twoFailures: 1, threeOrMoreFailures: 1, noFiniteBreach: 0, counterLimit: 1 });
  assert.equal(Object.values(report.summary.withinSlaFailureBreachDistance).reduce((sum, count) => sum + count, 0),
    report.summary.withinSla);
  assert.deepEqual(evaluateSourceSla([
    { id: 'unbounded-rate', enabled: true, observation: success(5, 5) },
  ], { ...policy, maximumFailureRate: 1 }, now).summary.withinSlaFailureBreachDistance,
  { oneFailure: 0, twoFailures: 0, threeOrMoreFailures: 0, noFiniteBreach: 1, counterLimit: 0 });
});

test('SLA recovery window separates risk intersections, uses the first stale millisecond, and omits unusable successes', () => {
  const day = 86_400_000, staleAfterMs = 30 * day;
  const firstAt = (offset: number) => now + offset;
  const lastSuccessForFirstStaleAt = (at: number) => at - staleAfterMs - 1;
  const report = evaluateSourceSla([
    { id: 'both', enabled: true, observation: success(5, 3, lastSuccessForFirstStaleAt(firstAt(day - 1))) },
    { id: 'stale-only', enabled: true, observation: success(5, 5, lastSuccessForFirstStaleAt(firstAt(day - 1))) },
    { id: 'failure-only', enabled: true, observation: success(5, 3, now) },
    { id: 'horizon-boundary', enabled: true, observation: success(5, 5, lastSuccessForFirstStaleAt(firstAt(day))) },
    { id: 'horizon-plus-one', enabled: true, observation: success(5, 5, lastSuccessForFirstStaleAt(firstAt(day + 1))) },
    { id: 'beyond-horizon', enabled: true, observation: success(5, 5, lastSuccessForFirstStaleAt(firstAt(day + 2))) },
    { id: 'missing-time', enabled: true, observation: { attempts: 5, successes: 5 } },
    { id: 'stale-already', enabled: true, observation: success(5, 5, now - staleAfterMs - 1) },
  ], { version: 1, staleAfterMs, minimumAttempts: 1, maximumFailureRate: 0.4 }, now);
  assert.deepEqual(report.summary.withinSlaRecoveryWindow, { failureOnly: 1, staleOnly: 3, both: 1, neither: 1 });
  assert.equal(report.summary.recoveryWindowEligibleSources, 6);
  assert.equal(Object.values(report.summary.withinSlaRecoveryWindow).reduce((sum, value) => sum + value, 0),
    report.summary.recoveryWindowEligibleSources);
  assert.equal(report.summary.firstStaleAt, now + day - 1);
  assert.equal(report.summary.firstStaleInMs, day - 1);
  const atBoundary = evaluateSourceSla([
    { id: 'boundary', enabled: true, observation: success(5, 5, lastSuccessForFirstStaleAt(firstAt(day))) },
  ], { version: 1, staleAfterMs, minimumAttempts: 1, maximumFailureRate: 0.4 }, now);
  assert.deepEqual(atBoundary.summary.withinSlaRecoveryWindow, { failureOnly: 0, staleOnly: 1, both: 0, neither: 0 });
  assert.equal(atBoundary.summary.firstStaleAt, now + day);
  assert.equal(atBoundary.summary.firstStaleInMs, day);
});

test('source SLA omits stale forecasts without recorded successes or a representable breach instant', () => {
  const policy = { version: 1, staleAfterMs: 60_000, minimumAttempts: 1, maximumFailureRate: 1 };
  const zero = evaluateSourceSla([
    { id: 'inconsistent', enabled: true, observation: success(1, 0) },
    { id: 'no-time', enabled: true, observation: { attempts: 1, successes: 0 } },
  ], policy, now);
  assert.equal(zero.summary.withinSla, 2);
  assert.equal(zero.summary.withinSlaRisk.neither, 2);
  assert.equal(zero.summary.staleWithin24Hours, 0);
  assert.equal(zero.summary.nextStaleThresholdAt, null);
  const last = 8_640_000_000_000_000;
  const capped = evaluateSourceSla([{ id: 'max', enabled: true, observation: success(1, 1, last - 60_000) }], policy, last);
  assert.equal(capped.summary.staleWithin24Hours, 0);
  assert.equal(capped.summary.nextStaleThresholdAt, null);
});

test('source SLA keeps fixed unknown counters and a bounded forecast on empty and full inventories', () => {
  const empty = evaluateSourceSla([], undefined, now);
  assert.deepEqual(empty.summary.unknownReasons, { disabled: 0, insufficient_attempts: 0, missing_success_timestamp: 0 });
  assert.equal(empty.summary.staleWithin24Hours, 0);
  assert.deepEqual(empty.summary.withinSlaRisk, { oneFailureOnly: 0, staleWithin24HoursOnly: 0, both: 0, neither: 0 });
  assert.deepEqual(empty.summary.withinSlaFailureBreachDistance,
    { oneFailure: 0, twoFailures: 0, threeOrMoreFailures: 0, noFiniteBreach: 0, counterLimit: 0 });
  assert.equal(empty.summary.nextStaleThresholdAt, null);
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: `source-${index}`, enabled: true,
    observation: success(5, 5, now - 7 * 86_400_000 + 100 - index) }));
  const full = evaluateSourceSla(rows, undefined, now);
  assert.equal(full.summary.staleWithin24Hours, 100);
  assert.equal(full.summary.withinSlaRisk.staleWithin24HoursOnly, 100);
  assert.equal(full.summary.nextStaleThresholdAt, now + 1);
  assert.deepEqual(full.summary.unknownReasons, empty.summary.unknownReasons);
});

test('SLA recovery accounts for minimum attempts, missing evidence, staleness and simultaneous breaches', () => {
  const stale = now - 7 * 86_400_000 - 1;
  const report = evaluateSourceSla([
    { id: 'disabled', enabled: false, observation: success(6, 3) },
    { id: 'met', enabled: true, observation: success(6, 3) },
    { id: 'empty', enabled: true },
    { id: 'missing', enabled: true, observation: { attempts: 6, successes: 3 } },
    { id: 'future', enabled: true, observation: success(5, 4, now + 1) },
    { id: 'stale', enabled: true, observation: success(5, 5, stale) },
    { id: 'few-stale', enabled: true, observation: success(1, 1, stale) },
    { id: 'few-failed', enabled: true, observation: { attempts: 4, successes: 0 } },
    { id: 'both', enabled: true, observation: success(5, 1, stale) },
  ], undefined, now);
  assert.deepEqual(Object.fromEntries(report.sources.map(row => [row.sourceId, row.consecutiveSuccessesToMeetSla])), {
    disabled: null, met: 0, empty: 5, missing: 1, future: 1, stale: 1, 'few-stale': 4, 'few-failed': 4, both: 3,
  });
  assert.equal(report.sources.find(row => row.sourceId === 'both')?.findings.length, 2);
  assert.equal(report.sources.find(row => row.sourceId === 'few-stale')?.status, 'breached');
  assert.ok(report.sources.every(row => row.recoveryUnavailableReason === (row.enabled ? null : 'disabled')));
  assert.deepEqual(report.summary.recovery, { oneSuccess: 3, multipleSuccesses: 4, zeroFailureTolerance: 0, counterLimit: 0 });
  assert.equal(Object.values(report.summary.recovery).reduce((sum, count) => sum + count, 0),
    report.summary.enabledSources - report.summary.withinSla);
});

test('SLA recovery matches the first compliant real sync across decimal policy boundaries', () => {
  for (const [maximumFailureRate, attempts, failures, needed] of [
    [0.29, 98, 29, 2], [11 / 15, 14, 11, 1], [1 / 3, 12, 5, 3], [0.5, 4, 4, 4], [0, 0, 0, 5], [1, 5, 5, 0],
  ]) {
    const policy = { ...validateSourceSlaPolicy(), maximumFailureRate };
    const observation = { attempts, successes: attempts - failures, lastSyncAt: now - 1 };
    const original = structuredClone(observation);
    let state = normalizeSyncObservations({ sources: { example: observation } });
    for (let added = 0; added <= needed; added++) {
      const report = evaluateSourceSla([{ id: 'example', enabled: true, observation: state.sources.example }], policy, now);
      const source = report.sources[0];
      assert.equal(source.consecutiveSuccessesToMeetSla, needed - added);
      assert.equal(source.status === 'within_sla', added === needed);
      if (added === needed) assert.equal(source.failureCountHeadroom, 0);
      else state = recordSourceSync(state, 'example', added % 2 ? 'changed' : 'unchanged', now);
    }
    assert.deepEqual(observation, original);
  }
});

test('SLA recovery distinguishes zero failure tolerance from unsafe projected counters', () => {
  const limit = Number.MAX_SAFE_INTEGER;
  const zeroTolerance = { ...validateSourceSlaPolicy(), maximumFailureRate: 0 };
  const rows = [
    { id: 'disabled', enabled: false, observation: success(5, 1) },
    { id: 'zero', enabled: true, observation: success(1, 0) },
    { id: 'missing', enabled: true, observation: { attempts: limit, successes: limit } },
    { id: 'healthy', enabled: true, observation: success(limit, limit) },
    { id: 'last', enabled: true, observation: { attempts: limit - 1, successes: limit - 1 } },
  ];
  const report = evaluateSourceSla(rows, zeroTolerance, now);
  const projections = Object.fromEntries(report.sources.map(row => [row.sourceId,
    [row.consecutiveSuccessesToMeetSla, row.recoveryUnavailableReason]]));
  assert.deepEqual(projections, { disabled: [null, 'disabled'], zero: [null, 'zero_failure_tolerance'],
    missing: [null, 'counter_limit'], healthy: [0, null], last: [1, null] });
  assert.deepEqual(report.summary.recovery, { oneSuccess: 1, multipleSuccesses: 0, zeroFailureTolerance: 1, counterLimit: 1 });
  const project = (maximumFailureRate: number) => evaluateSourceSla([rows[1]], { ...zeroTolerance, maximumFailureRate }, now).sources[0];
  const boundary = 1 / limit;
  assert.equal(1 / (limit - 1), boundary);
  assert.ok(1 / (limit - 2) > boundary);
  assert.equal(project(boundary).consecutiveSuccessesToMeetSla, limit - 2);
  for (const attempts of [limit - 2, limit - 1, limit]) {
    const status = evaluateSourceSla([{ id: 'edge', enabled: true, observation: success(attempts, attempts - 1) }],
      { ...zeroTolerance, maximumFailureRate: boundary }, now).sources[0].status;
    assert.equal(status, attempts === limit - 2 ? 'breached' : 'within_sla');
  }
  assert.equal(project(Number.MIN_VALUE).recoveryUnavailableReason, 'counter_limit');
  assert.equal(project(Number.MIN_VALUE).consecutiveSuccessesToMeetSla, null);
  assert.deepEqual(evaluateSourceSla([], undefined, now).summary.recovery,
    { oneSuccess: 0, multipleSuccesses: 0, zeroFailureTolerance: 0, counterLimit: 0 });
});

test('SLA forecasts consecutive failures needed to trigger the gated rate breach', () => {
  const policy = { ...validateSourceSlaPolicy(), minimumAttempts: 5, maximumFailureRate: 0.5 };
  const report = evaluateSourceSla([
    { id: 'disabled', enabled: false, observation: success(5, 5) },
    { id: 'no-history', enabled: true },
    { id: 'below-gate', enabled: true, observation: { attempts: 3, successes: 3 } },
    { id: 'reaches-boundary', enabled: true, observation: success(5, 3) },
    { id: 'one-away', enabled: true, observation: success(6, 3) },
    { id: 'missing', enabled: true, observation: { attempts: 6, successes: 3 } },
    { id: 'already-breached', enabled: true, observation: { attempts: 5, successes: 1 } },
    { id: 'stale-only', enabled: true, observation: success(5, 5, now - 8 * 86_400_000) },
  ], policy, now);
  const byId = new Map(report.sources.map(row => [row.sourceId, row]));
  assert.deepEqual(Object.fromEntries([...byId].map(([id, row]) => [id,
    [row.consecutiveFailuresToBreach, row.failureProjectionUnavailableReason]])), {
    disabled: [null, 'disabled'], 'no-history': [5, null], 'below-gate': [4, null],
    'reaches-boundary': [2, null], 'one-away': [1, null], missing: [1, null],
    'already-breached': [0, null], 'stale-only': [6, null],
  });
  assert.equal(byId.get('reaches-boundary')?.status, 'within_sla');
  assert.equal(byId.get('one-away')?.status, 'within_sla');
  assert.equal(byId.get('missing')?.status, 'unknown');
  assert.equal(report.summary.withinSlaOneFailureFromBreach, 1);
  assert.equal(byId.get('already-breached')?.status, 'breached');
  assert.equal(byId.get('stale-only')?.findings[0]?.code, 'SLA_SYNC_SUCCESS_STALE');
});

test('SLA failure projections count down to the first real rate finding even on decimal boundaries', () => {
  for (const [maximumFailureRate, attempts, failures, needed] of [
    [0.29, 99, 28, 2], [11 / 15, 14, 10, 2], [1 / 3, 11, 3, 2], [0.5, 4, 4, 1], [0, 0, 0, 5],
  ]) {
    const policy = { ...validateSourceSlaPolicy(), maximumFailureRate };
    let state = normalizeSyncObservations({ sources: { example: success(attempts, attempts - failures) } });
    for (let added = 0; added <= needed; added++) {
      const row = { id: 'example', enabled: true, observation: state.sources.example };
      const source = evaluateSourceSla([row], policy, now).sources[0];
      assert.equal(source.consecutiveFailuresToBreach, needed - added);
      assert.equal(source.findings.some(finding => finding.code === 'SLA_SYNC_FAILURE_RATE_EXCEEDED'), added === needed);
      if (added < needed) state = recordSourceSync(state, 'example', 'fetch_failed', now);
    }
  }
});

test('SLA failure projection handles impossible and unsafe counter bounds', () => {
  const base = { ...validateSourceSlaPolicy(), minimumAttempts: 1 };
  const impossible = evaluateSourceSla([{ id: 'never', enabled: true, observation: success(1, 1) }],
    { ...base, maximumFailureRate: 1 }, now).sources[0];
  assert.equal(impossible.consecutiveFailuresToBreach, null);
  assert.equal(impossible.failureProjectionUnavailableReason, 'no_finite_breach');
  const exhausted = evaluateSourceSla([{ id: 'full', enabled: true, observation: success(Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER) }], { ...base, maximumFailureRate: 0 }, now).sources[0];
  assert.equal(exhausted.consecutiveFailuresToBreach, null);
  assert.equal(exhausted.failureProjectionUnavailableReason, 'counter_limit');
  assert.equal(exhausted.status, 'within_sla');
  const limit = Number.MAX_SAFE_INTEGER;
  const policy = { ...base, maximumFailureRate: 0 };
  const last = evaluateSourceSla([{ id: 'last', enabled: true, observation: success(limit - 1, limit - 1) },
    { id: 'over', enabled: true, observation: success(limit, limit - 1) }], policy, now);
  assert.deepEqual(last.sources.map(source => source.consecutiveFailuresToBreach), [1, 0]);
  assert.equal(last.summary.withinSlaOneFailureFromBreach, 1);
});

test('SLA projects one success or failure using existing gates, freshness and failure precedence', () => {
  const stale = now - 7 * 86_400_000 - 1;
  const observations = [
    { id: 'below-gate', enabled: true, observation: success(4, 2) },
    { id: 'missing-time', enabled: true, observation: { attempts: 5, successes: 3 } },
    { id: 'stale', enabled: true, observation: success(5, 5, stale) },
    { id: 'rate-breach', enabled: true, observation: { attempts: 5, successes: 1 } },
    { id: 'disabled', enabled: false, observation: success(4, 2) },
  ];
  const original = structuredClone(observations);
  const report = evaluateSourceSla(observations, undefined, now);
  const byId = new Map(report.sources.map(row => [row.sourceId, row]));
  assert.deepEqual(byId.get('below-gate')?.nextAttemptProjection, {
    success: { status: 'within_sla', findingCodes: [] },
    failure: { status: 'breached', findingCodes: ['SLA_SYNC_FAILURE_RATE_EXCEEDED'] },
  });
  assert.deepEqual(byId.get('missing-time')?.nextAttemptProjection, {
    success: { status: 'within_sla', findingCodes: [] },
    failure: { status: 'unknown', findingCodes: [] },
  });
  assert.equal(byId.get('missing-time')?.nextAttemptProjection?.failure.status, 'unknown');
  assert.deepEqual(byId.get('stale')?.nextAttemptProjection, {
    success: { status: 'within_sla', findingCodes: [] },
    failure: { status: 'breached', findingCodes: ['SLA_SYNC_SUCCESS_STALE'] },
  });
  assert.equal(byId.get('rate-breach')?.status, 'breached');
  assert.equal(byId.get('rate-breach')?.nextAttemptProjection?.success.status, 'breached');
  assert.deepEqual(byId.get('disabled')?.nextAttemptProjection, null);
  assert.equal(byId.get('disabled')?.nextAttemptProjectionUnavailableReason, 'disabled');
  assert.deepEqual(report.summary.nextAttempt, { successWouldMeetSla: 3, failureWouldBreach: 1, counterLimit: 0 });
  assert.deepEqual(observations, original);
  assert.doesNotMatch(JSON.stringify(report), /lastError|url|private/i);
});

test('SLA next-attempt projection declines exhausted counters and follows strict threshold boundaries', () => {
  const policy = { ...validateSourceSlaPolicy(), minimumAttempts: 1, maximumFailureRate: 0.5 };
  const limit = Number.MAX_SAFE_INTEGER;
  const report = evaluateSourceSla([
    { id: 'limit', enabled: true, observation: success(limit, limit) },
    { id: 'exact', enabled: true, observation: success(1, 1) },
  ], policy, now);
  const byId = new Map(report.sources.map(row => [row.sourceId, row]));
  assert.equal(byId.get('limit')?.nextAttemptProjection, null);
  assert.equal(byId.get('limit')?.nextAttemptProjectionUnavailableReason, 'counter_limit');
  assert.deepEqual(byId.get('exact')?.nextAttemptProjection, {
    success: { status: 'within_sla', findingCodes: [] },
    failure: { status: 'within_sla', findingCodes: [] },
  });
  assert.deepEqual(report.summary.nextAttempt, { successWouldMeetSla: 0, failureWouldBreach: 0, counterLimit: 1 });
});

test('SLA projection does not treat a stale timestamp as a success when the retained success count is zero', () => {
  const policy = { ...validateSourceSlaPolicy(), minimumAttempts: 1, maximumFailureRate: 1, staleAfterMs: 60_000 };
  const report = evaluateSourceSla([{ id: 'no-success', enabled: true,
    observation: { attempts: 1, successes: 0, lastSyncAt: now - 60_001 } }], policy, now);
  assert.equal(report.sources[0].status, 'within_sla');
  assert.deepEqual(report.sources[0].findings, []);
  assert.deepEqual(report.sources[0].nextAttemptProjection?.failure,
    { status: 'within_sla', findingCodes: [] });
});

test('SLA next-attempt summary partitions projected statuses and counts overlapping fixed findings by source', () => {
  const stale = now - 60_001;
  const policy = { ...validateSourceSlaPolicy(), minimumAttempts: 5, maximumFailureRate: 0.1, staleAfterMs: 60_000 };
  const report = evaluateSourceSla([
    { id: 'double-breach', enabled: true, observation: success(5, 5, stale) },
    { id: 'rate-breach', enabled: true, observation: success(5, 1) },
    { id: 'unknown', enabled: true },
    { id: 'disabled', enabled: false, observation: success(5, 5) },
    { id: 'counter-limit', enabled: true, observation: success(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) },
  ], policy, now);
  assert.deepEqual(report.summary.nextAttemptProjections, {
    success: { projectedSources: 3, unavailable: { disabled: 1, counterLimit: 1 },
      byStatus: { within_sla: 1, breached: 1, unknown: 1 },
      byFinding: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 1, SLA_SYNC_SUCCESS_STALE: 0 } },
    failure: { projectedSources: 3, unavailable: { disabled: 1, counterLimit: 1 },
      byStatus: { within_sla: 0, breached: 2, unknown: 1 },
      byFinding: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 2, SLA_SYNC_SUCCESS_STALE: 1 } },
  });
  for (const scenario of ['success', 'failure'] as const) {
    const summary = report.summary.nextAttemptProjections[scenario];
    assert.equal(Object.values(summary.byStatus).reduce((sum, count) => sum + count, 0), summary.projectedSources);
  }
  assert.doesNotMatch(JSON.stringify(report.summary.nextAttemptProjections), /double-breach|rate-breach/);
});

test('SLA finding changes include partial recovery and new breaches when the attempt gate opens', () => {
  const stale = now - 7 * 86_400_000 - 1;
  const report = evaluateSourceSla([
    { id: 'clear-both', enabled: true, observation: success(5, 2, stale) },
    { id: 'clear-only-stale', enabled: true, observation: success(5, 1, stale) },
    { id: 'stale-at-rate-limit', enabled: true, observation: success(6, 3, stale) },
    { id: 'gate-on-failure', enabled: true, observation: success(4, 2) },
    { id: 'gate-on-either', enabled: true, observation: success(4, 1) },
    { id: 'exact-after-failure', enabled: true, observation: success(5, 3) },
    { id: 'disabled', enabled: false, observation: success(4, 1) },
    { id: 'exhausted', enabled: true, observation: success(Number.MAX_SAFE_INTEGER, 1, stale) },
  ], undefined, now);
  const gate = report.sources.find(source => source.sourceId === 'gate-on-either');
  assert.equal(gate?.status, 'unknown');
  assert.equal(gate?.nextAttemptProjection?.success.status, 'breached');
  assert.deepEqual(report.summary.nextAttemptFindingChanges, {
    success: { introduced: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 1, SLA_SYNC_SUCCESS_STALE: 0 },
      cleared: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 1, SLA_SYNC_SUCCESS_STALE: 3 } },
    failure: { introduced: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 3, SLA_SYNC_SUCCESS_STALE: 0 },
      cleared: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 0, SLA_SYNC_SUCCESS_STALE: 0 } },
  });
  for (const scenario of ['success', 'failure'] as const) {
    const changes = report.summary.nextAttemptFindingChanges[scenario];
    for (const code of ['SLA_SYNC_FAILURE_RATE_EXCEEDED', 'SLA_SYNC_SUCCESS_STALE'] as const) {
      const current = report.sources.filter(source => source.nextAttemptProjection !== null &&
        source.findings.some(finding => finding.code === code)).length;
      assert.equal(current + changes.introduced[code] - changes.cleared[code],
        report.summary.nextAttemptProjections[scenario].byFinding[code]);
    }
  }
  const zero = { SLA_SYNC_FAILURE_RATE_EXCEEDED: 0, SLA_SYNC_SUCCESS_STALE: 0 };
  assert.deepEqual(evaluateSourceSla([], undefined, now).summary.nextAttemptFindingChanges, {
    success: { introduced: zero, cleared: zero }, failure: { introduced: zero, cleared: zero },
  });
});

test('SLA summary cross-tabulates latest attempt outcomes against cumulative status', () => {
  const report = evaluateSourceSla([
    { id: 'healthy-success', enabled: true, observation: success(5, 5) },
    { id: 'healthy-last-failure', enabled: true, observation: { ...success(5, 4, now - 1), lastAttemptAt: now,
      lastError: { code: 'fetch_failed', at: now } } },
    { id: 'stale-last-success', enabled: true, observation: success(5, 5, now - 60_001) },
    { id: 'rate-breach-last-failure', enabled: true, observation: { ...success(5, 1, now - 1), lastAttemptAt: now,
      lastError: { code: 'sync_failed', at: now } } },
    { id: 'unknown-evidence', enabled: true, observation: { attempts: 3, successes: 2, lastAttemptAt: now - 1 } },
    { id: 'disabled-last-success', enabled: false, observation: success(5, 5) },
  ], { ...validateSourceSlaPolicy(), staleAfterMs: 60_000 }, now);
  assert.deepEqual(report.summary.latestAttemptOutcomesByStatus, {
    within_sla: { success: 1, failure: 1, unknown: 0 },
    breached: { success: 0, failure: 1, unknown: 1 },
    unknown: { success: 1, failure: 0, unknown: 1 },
  });
  const sourceCountsByStatus = { within_sla: report.summary.withinSla,
    breached: report.summary.breached, unknown: report.summary.unknown };
  for (const [status, counts] of Object.entries(report.summary.latestAttemptOutcomesByStatus)) {
    assert.equal(Object.values(counts).reduce((sum, count) => sum + count, 0),
      sourceCountsByStatus[status as keyof typeof sourceCountsByStatus]);
  }
  assert.deepEqual(evaluateSourceSla([], undefined, now).summary.latestAttemptOutcomesByStatus, {
    within_sla: { success: 0, failure: 0, unknown: 0 },
    breached: { success: 0, failure: 0, unknown: 0 },
    unknown: { success: 0, failure: 0, unknown: 0 },
  });
  assert.doesNotMatch(JSON.stringify(report.summary.latestAttemptOutcomesByStatus), /healthy-success|healthy-last-failure|unknown-evidence/);
});
