import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSourceFailoverState, planSourceFailover, validateSourceFailoverPolicy } from '../src/source-failover-v2';
import { normalizeSyncObservations, recordSourceSync } from '../src/sync-observations';

const now = 1_800_000_000_000;
const policy = { version: 1 as const, enabled: true, groups: [{ id: 'main', primarySourceId: 'primary', backupSourceIds: ['backup-a', 'backup-b'] }], minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600 };
const obs = (attempts: number, successes: number, at = now - 1000, error?: string) => ({ attempts, successes, lastSyncAt: at, lastAttemptAt: at, lastError: error ? { code: error, at: now } : null });

test('failover plan recommends the first eligible backup without switching or leaking details', () => {
  const result = planSourceFailover(policy, { sources: { primary: obs(5, 1), 'backup-a': obs(4, 4), 'backup-b': obs(4, 3) } }, undefined, now);
  assert.equal(result.automaticSwitching, false);
  assert.equal(result.decisions[0].status, 'failover_recommended');
  assert.equal(result.decisions[0].selectedSourceId, 'backup-a');
  assert.equal(result.decisions[0].backupPriorityIndex, 0);
  assert.equal(result.decisions[0].eligibleBackupAlternativesAfterSelection, 1);
  assert.equal(result.decisions[0].notification, true);
  assert.equal(result.decisions[0].primary.attemptAgeMs, 1000);
  assert.equal(result.decisions[0].backups[0].attemptAgeMs, 1000);
  assert.doesNotMatch(JSON.stringify(result), /https?:\/\/|password|token/);
});

test('freshest-success backup selection overrides configured order and redirects to the next fresh fallback', () => {
  const groups = [{ id: 'main', primarySourceId: 'primary', backupSourceIds: ['older', 'newer'] }];
  const observations = { sources: {
    primary: obs(5, 1), older: obs(4, 4, now - 20 * 60_000), newer: obs(4, 4, now - 2 * 60_000),
  } };
  const configured = planSourceFailover({ ...policy, groups }, observations, undefined, now);
  assert.equal(configured.decisions[0].selectedSourceId, 'older');
  const freshest = planSourceFailover({ ...policy, groups, backupSelection: 'freshest_success' }, observations, undefined, now);
  assert.equal(freshest.decisions[0].selectedSourceId, 'newer');
  assert.equal(freshest.decisions[0].backupPriorityIndex, 1);
  assert.equal(freshest.decisions[0].status, 'failover_recommended');
  const lost = freshest.selectionLossScenarios.find(scenario => scenario.unavailableSourceId === 'newer');
  assert.equal(lost?.replacements[0].sourceId, 'older');
  assert.throws(() => validateSourceFailoverPolicy({ ...policy, backupSelection: 'unknown' }));
});

test('lowest-failure-rate selection ranks eligible backups and applies the same order after a source loss', () => {
  const groups = [{ id: 'main', primarySourceId: 'primary', backupSourceIds: ['first', 'better', 'tie'] }];
  const observations = { sources: {
    primary: obs(5, 1),
    first: obs(10, 8, now - 5 * 60_000),
    better: obs(10, 10, now - 20 * 60_000),
    tie: obs(10, 9, now - 2 * 60_000),
  } };
  const result = planSourceFailover({ ...policy, groups, backupSelection: 'lowest_failure_rate' }, observations, undefined, now);
  assert.equal(result.decisions[0].selectedSourceId, 'better');
  assert.equal(result.decisions[0].backupPriorityIndex, 1);
  const loss = result.selectionLossScenarios.find(scenario => scenario.unavailableSourceId === 'better');
  assert.equal(loss?.replacements[0].sourceId, 'tie');
  assert.throws(() => validateSourceFailoverPolicy({ ...policy, backupSelection: 'lowest-failure-rate' }));
});

test('attempt ages expose only valid non-future timestamps and do not affect eligibility', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: { ...obs(4, 2), lastAttemptAt: now - 12_345 },
    'backup-a': { ...obs(4, 4), lastAttemptAt: now + 1 },
    'backup-b': { ...obs(4, 4), lastAttemptAt: 'PRIVATE_TIMESTAMP' },
  } }, undefined, now);
  assert.equal(result.decisions[0].primary.attemptAgeMs, 12_345);
  assert.equal(result.decisions[0].backups[0].lastAttemptAt, null);
  assert.equal(result.decisions[0].backups[0].attemptAgeMs, null);
  assert.equal(result.decisions[0].backups[1].lastAttemptAt, null);
  assert.equal(result.decisions[0].backups[1].attemptAgeMs, null);
  assert.equal(result.decisions[0].backups[0].eligible, true);
});

test('failure headroom summarizes policy tolerance without changing eligibility or recommendation', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: obs(4, 1),
    'backup-a': obs(4, 2),
    'backup-b': obs(4, 4),
  } }, undefined, now);
  assert.equal(result.decisions[0].primary.failureCountHeadroom, -1);
  assert.equal(result.decisions[0].primary.failureRateMarginPercentagePoints, -25);
  assert.equal(result.decisions[0].backups[0].failureCountHeadroom, 0);
  assert.equal(result.decisions[0].backups[0].failureRateMarginPercentagePoints, 0);
  assert.equal(result.decisions[0].backups[1].failureCountHeadroom, 2);
  assert.equal(result.decisions[0].backups[1].failureRateMarginPercentagePoints, 50);
  assert.equal(result.decisions[0].status, 'failover_recommended');
  assert.equal(result.decisions[0].selectedSourceId, 'backup-a');

  const unknown = planSourceFailover(policy, { sources: {} }, undefined, now);
  assert.equal(unknown.decisions[0].primary.failureCountHeadroom, null);
  assert.equal(unknown.decisions[0].primary.failureRateMarginPercentagePoints, null);
});

test('backup availability summary is bounded and does not change first-eligible selection', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: obs(4, 1),
    'backup-a': obs(4, 4),
    'backup-b': obs(4, 1),
  } }, undefined, now);
  assert.equal(result.decisions[0].eligibleBackupCount, 1);
  assert.equal(result.decisions[0].eligibleBackupPercent, 50);
  assert.equal(result.decisions[0].selectedSourceId, 'backup-a');
  assert.equal(result.decisions[0].status, 'failover_recommended');

  const noneConfigured = planSourceFailover({ ...policy,
    groups: [{ id: 'main', primarySourceId: 'primary', backupSourceIds: [] }],
  }, { sources: { primary: obs(4, 1) } }, undefined, now);
  assert.equal(noneConfigured.decisions[0].eligibleBackupCount, 0);
  assert.equal(noneConfigured.decisions[0].eligibleBackupPercent, null);
  assert.deepEqual(noneConfigured.decisions[0].backupBlockerCounts, {
    INSUFFICIENT_ATTEMPTS: 0, NO_SUCCESS: 0, FAILURE_RATE_EXCEEDED: 0,
    SUCCESS_TIME_UNKNOWN: 0, SUCCESS_STALE: 0, ACTIVE_SYNC_ERROR: 0,
  });
});

test('backup blocker counts exclude the primary and count overlapping reasons independently per group', () => {
  const groups = [policy.groups[0], { id: 'other', primarySourceId: 'primary', backupSourceIds: ['backup-c', 'backup-d'] }];
  const observations = { sources: {
    primary: obs(4, 1),
    'backup-a': { attempts: 1, successes: 0, lastError: { code: 'sync_failed', at: now } },
    'backup-b': obs(4, 1, now - 3_600_001),
    'backup-c': obs(3, 3, now + 1),
    'backup-d': obs(4, 2, now - 3_600_000),
  } };
  const result = planSourceFailover({ ...policy, groups }, observations, undefined, now);
  const [blocked, mixed] = result.decisions;
  assert.deepEqual(blocked.backupBlockerCounts, {
    INSUFFICIENT_ATTEMPTS: 1, NO_SUCCESS: 1, FAILURE_RATE_EXCEEDED: 2,
    SUCCESS_TIME_UNKNOWN: 0, SUCCESS_STALE: 1, ACTIVE_SYNC_ERROR: 1,
  });
  assert.equal(blocked.status, 'no_eligible_backup');
  assert.equal(blocked.notification, false);
  assert.deepEqual(mixed.backupBlockerCounts, {
    INSUFFICIENT_ATTEMPTS: 0, NO_SUCCESS: 0, FAILURE_RATE_EXCEEDED: 0,
    SUCCESS_TIME_UNKNOWN: 1, SUCCESS_STALE: 0, ACTIVE_SYNC_ERROR: 0,
  });
  assert.equal(mixed.eligibleBackupCount, 1);
  assert.equal(mixed.selectedSourceId, 'backup-d');
  assert.equal(mixed.status, 'failover_recommended');
  assert.equal(mixed.notification, true);
  const repeated = planSourceFailover({ ...policy, groups }, observations, result.state, now);
  assert.deepEqual(repeated.decisions[1].backupBlockerCounts, mixed.backupBlockerCounts);
  assert.equal(repeated.decisions[1].status, 'cooldown');
  assert.equal(repeated.decisions[1].notification, false);
  assert.deepEqual(repeated.state, result.state);
});

test('success stale countdown is bounded and remains diagnostic only', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: obs(4, 4, now - 1_000),
    'backup-a': obs(4, 4, now - 3_599_000),
    'backup-b': obs(4, 4, now - 3_601_000),
  } }, undefined, now);
  assert.equal(result.decisions[0].primary.successStaleRemainingMs, 3_599_000);
  assert.equal(result.decisions[0].primary.successStaleOverdueMs, 0);
  assert.equal(result.decisions[0].primary.successStaleAt, now + 3_599_000);
  assert.equal(result.decisions[0].backups[0].successStaleRemainingMs, 1_000);
  assert.equal(result.decisions[0].backups[0].successStaleAt, now + 1_000);
  assert.equal(result.decisions[0].backups[0].successStaleOverdueMs, 0);
  assert.equal(result.decisions[0].backups[0].eligible, true);
  assert.equal(result.decisions[0].backups[1].successStaleRemainingMs, 0);
  assert.equal(result.decisions[0].backups[1].successStaleOverdueMs, 1_000);
  assert.equal(result.decisions[0].backups[1].eligible, false);

  const unknown = planSourceFailover(policy, { sources: {
    primary: { ...obs(4, 1), lastSyncAt: now + 1 },
  } }, undefined, now);
  assert.equal(unknown.decisions[0].primary.successStaleAt, null);
  assert.equal(unknown.decisions[0].primary.successStaleRemainingMs, null);
  assert.equal(unknown.decisions[0].primary.successStaleOverdueMs, null);
});

test('timestamp order diagnostics identify contradictory clocks without changing health eligibility', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: { ...obs(4, 4), lastAttemptAt: now - 2_000, lastSyncAt: now - 1_000 },
    'backup-a': { ...obs(4, 4), lastAttemptAt: now + 1, lastSyncAt: now - 1_000 },
    'backup-b': { ...obs(4, 4), lastAttemptAt: null },
  } }, undefined, now);
  assert.equal(result.decisions[0].primary.timestampOrder, 'attempt_before_success');
  assert.equal(result.decisions[0].primary.eligible, true);
  assert.equal(result.decisions[0].backups[0].timestampOrder, 'unknown');
  assert.equal(result.decisions[0].backups[0].eligible, true);
  assert.equal(result.decisions[0].backups[1].timestampOrder, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|https?:\/\//);
});

test('healthy primary, unknown, quota and parse failures are held conservatively', () => {
  assert.equal(planSourceFailover(policy, { sources: { primary: obs(4, 4) } }, undefined, now).decisions[0].status, 'primary_healthy');
  assert.equal(planSourceFailover(policy, { sources: { primary: obs(1, 0), 'backup-a': obs(4, 4) } }, undefined, now).decisions[0].status, 'held');
  assert.equal(planSourceFailover(policy, { sources: { primary: obs(4, 2, now - 1000, 'quota_limited'), 'backup-a': obs(4, 4) } }, undefined, now).decisions[0].reason, 'PRIMARY_QUOTA_LIMITED');
  assert.equal(planSourceFailover(policy, { sources: { primary: obs(4, 2, now - 1000, 'parse_failed'), 'backup-a': obs(4, 4) } }, undefined, now).decisions[0].reason, 'PRIMARY_PARSE_FAILED');
});

test('active fetch and sync failures expose distinct fixed primary reasons', () => {
  const fetchFailure = planSourceFailover(policy, { sources: {
    primary: obs(4, 2, now - 1000, 'fetch_failed'), 'backup-a': obs(4, 4),
  } }, undefined, now).decisions[0];
  assert.equal(fetchFailure.primaryReason, 'PRIMARY_FETCH_FAILED');
  assert.equal(fetchFailure.status, 'failover_recommended');
  const syncFailure = planSourceFailover(policy, { sources: {
    primary: obs(4, 2, now - 1000, 'sync_failed'), 'backup-a': obs(4, 4),
  } }, undefined, now).decisions[0];
  assert.equal(syncFailure.primaryReason, 'PRIMARY_SYNC_FAILED');
  assert.equal(syncFailure.status, 'failover_recommended');
  assert.doesNotMatch(JSON.stringify([fetchFailure, syncFailure]), /PRIVATE_URL|password|token/);
});

test('eligibility diagnostics explain bounded backup blockers using fixed codes only', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: obs(4, 1),
    'backup-a': { attempts: 1, successes: 0, lastSyncAt: null, lastAttemptAt: now, lastError: { code: 'parse_failed', at: now, message: 'PRIVATE_URL' } },
    'backup-b': obs(4, 4, now - 7_200_000),
  } }, undefined, now);
  assert.deepEqual(result.decisions[0].backups.map(backup => backup.eligibilityReasons), [
    ['INSUFFICIENT_ATTEMPTS', 'NO_SUCCESS', 'FAILURE_RATE_EXCEEDED', 'ACTIVE_SYNC_ERROR'],
    ['SUCCESS_STALE'],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_URL|message|password|token/);
});

test('attempt gap quantifies the configured eligibility gate without changing selection', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: obs(2, 1),
    'backup-a': obs(1, 1),
    'backup-b': obs(4, 4),
  } }, undefined, now);
  assert.equal(result.decisions[0].primary.attemptsBelowMinimum, 1);
  assert.equal(result.decisions[0].backups[0].attemptsBelowMinimum, 2);
  assert.equal(result.decisions[0].backups[0].eligible, false);
  assert.equal(result.decisions[0].backups[1].attemptsBelowMinimum, 0);
  assert.equal(result.decisions[0].selectedSourceId, 'backup-b');
});

test('backup priority index identifies which ordered fallback was selected', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: obs(4, 1),
    'backup-a': obs(4, 1),
    'backup-b': obs(4, 4),
  } }, undefined, now);
  assert.equal(result.decisions[0].selectedSourceId, 'backup-b');
  assert.equal(result.decisions[0].backupPriorityIndex, 1);
  assert.equal(result.decisions[0].eligibleBackupAlternativesAfterSelection, 0);

  const healthy = planSourceFailover(policy, { sources: { primary: obs(4, 4) } }, undefined, now);
  assert.equal(healthy.decisions[0].backupPriorityIndex, null);
  assert.equal(healthy.decisions[0].eligibleBackupAlternativesAfterSelection, null);

  const unavailable = planSourceFailover(policy, { sources: { primary: obs(1, 0) } }, undefined, now);
  assert.equal(unavailable.decisions[0].backupPriorityIndex, null);
  assert.equal(unavailable.decisions[0].eligibleBackupAlternativesAfterSelection, null);
});

test('eligible backup alternatives after selection measure ordered fallback depth only when a backup is selected', () => {
  const observations = { sources: {
    primary: obs(4, 1), 'backup-a': obs(4, 4), 'backup-b': obs(4, 4),
  } };
  const recommended = planSourceFailover(policy, observations, undefined, now);
  assert.equal(recommended.decisions[0].eligibleBackupAlternativesAfterSelection, 1);
  assert.equal(recommended.decisions[0].status, 'failover_recommended');
  const cooling = planSourceFailover(policy, observations, recommended.state, now + 1000);
  assert.equal(cooling.decisions[0].eligibleBackupAlternativesAfterSelection, 1);
  assert.equal(cooling.decisions[0].status, 'cooldown');

  const lastEligible = planSourceFailover(policy, { sources: {
    primary: obs(4, 1), 'backup-a': obs(1, 0), 'backup-b': obs(4, 4),
  } }, undefined, now);
  assert.equal(lastEligible.decisions[0].backupPriorityIndex, 1);
  assert.equal(lastEligible.decisions[0].eligibleBackupAlternativesAfterSelection, 0);

  const plans = [
    planSourceFailover({ ...policy, enabled: false }, observations, undefined, now),
    planSourceFailover({ ...policy, groups: [{ id: 'main', primarySourceId: 'primary', backupSourceIds: [] }] },
      { sources: { primary: obs(4, 1) } }, undefined, now),
    planSourceFailover(policy, { sources: { primary: obs(4, 4) } }, undefined, now),
    planSourceFailover(policy, { sources: { primary: obs(1, 0), 'backup-a': obs(4, 4) } }, undefined, now),
    planSourceFailover(policy, { sources: { primary: obs(4, 1), 'backup-a': obs(1, 1) } }, undefined, now),
  ];
  for (const plan of plans) for (const decision of plan.decisions) {
    assert.equal(decision.eligibleBackupAlternativesAfterSelection, null);
    assert.equal(decision.cooldownEndProjection, null);
  }
  assert.doesNotMatch(JSON.stringify(recommended), /https?:\/\/|password|token|fingerprint/);
});

test('cooldown projection uses the remaining interval, excludes blocked sources and keeps exact freshness ties', () => {
  const groups = [{ id: 'main', primarySourceId: 'primary', backupSourceIds: ['blocked', 'first', 'expired-soon', 'boundary'] }];
  const observations = { sources: {
    primary: obs(4, 1), blocked: obs(1, 1), first: obs(4, 4, now - 3_000_001),
    'expired-soon': obs(4, 4, now - 3_000_002), boundary: obs(4, 4, now - 3_000_000),
  } };
  const first = planSourceFailover({ ...policy, groups }, observations, undefined, now);
  const selected = first.decisions[0];
  assert.equal(selected.selectedSourceId, 'first');
  assert.equal(selected.eligibleBackupAlternativesAfterSelection, 2);
  assert.deepEqual(selected.cooldownEndProjection, { afterMs: 600_000, selectedBackupFresh: false, eligibleAlternatives: 1 });
  const suppressed = planSourceFailover({ ...policy, groups }, observations, first.state, now + 599_998);
  assert.equal(suppressed.decisions[0].status, 'cooldown');
  assert.deepEqual(suppressed.decisions[0].cooldownEndProjection, { afterMs: 2, selectedBackupFresh: false, eligibleAlternatives: 1 });
  assert.deepEqual(suppressed.state, first.state);
  const end = planSourceFailover({ ...policy, groups }, observations, first.state, now + 600_000).decisions[0];
  assert.equal(end.selectedSourceId, 'boundary');
  assert.equal(end.eligibleBackupAlternativesAfterSelection, 0);
  assert.deepEqual(end.cooldownEndProjection, { afterMs: 600_000, selectedBackupFresh: false, eligibleAlternatives: 0 });
});

test('eligible backup alternatives stay within the configured eight-backup bound', () => {
  const backupSourceIds = Array.from({ length: 8 }, (_, index) => `backup-${index}`);
  const observations = Object.fromEntries([
    ['primary', obs(4, 1)],
    ...backupSourceIds.map(sourceId => [sourceId, obs(4, 4)]),
  ]);
  const plan = planSourceFailover({ ...policy, groups: [{ id: 'main', primarySourceId: 'primary', backupSourceIds }] },
    { sources: observations }, undefined, now);
  assert.equal(plan.decisions[0].eligibleBackupCount, 8);
  assert.equal(plan.decisions[0].eligibleBackupAlternativesAfterSelection, 7);
  assert.deepEqual(plan.decisions[0].cooldownEndProjection, { afterMs: 600_000, selectedBackupFresh: true, eligibleAlternatives: 7 });
});

test('primary and backups report the minimum consecutive successes needed to become eligible', () => {
  const report = planSourceFailover(policy, { sources: {
    primary: obs(5, 1),
    'backup-a': { attempts: 4, successes: 4, lastSyncAt: null, lastAttemptAt: null, lastError: { code: 'fetch_failed', at: now } },
    'backup-b': obs(4, 4),
  } }, undefined, now);
  const [decision] = report.decisions;
  assert.equal(decision.primary.consecutiveSuccessesToEligibility, 3);
  assert.equal(decision.backups[0].consecutiveSuccessesToEligibility, 1);
  assert.equal(decision.backups[0].activeError, 'fetch_failed');
  assert.equal(decision.backups[1].consecutiveSuccessesToEligibility, 0);
  assert.deepEqual(report.recoverySummary, { alreadyEligible: 1, oneSuccess: 1, multipleSuccesses: 1, failureRateZero: 0, counterLimit: 0 });
  assert.equal(decision.status, 'failover_recommended');
  assert.equal(decision.selectedSourceId, 'backup-b');
  assert.equal(report.automaticSwitching, false);
});

test('success recovery projections match real consecutive sync observations at eligibility boundaries', () => {
  const variants = [
    { observation: { attempts: 5, successes: 1, lastSyncAt: now - 10_000, lastError: { code: 'fetch_failed', at: now } }, expected: 3 },
    { observation: { attempts: 4, successes: 2, lastSyncAt: now - 3_600_001 }, expected: 1 },
    { observation: { attempts: 1, successes: 1 }, expected: 2 },
  ];
  for (const [index, variant] of variants.entries()) {
    let state = normalizeSyncObservations({ sources: { source: variant.observation } });
    const original = structuredClone(state);
    const report = planSourceFailover({ ...policy, groups: [{ ...policy.groups[0], primarySourceId: 'source' }] }, state, undefined, now);
    const projection = report.decisions[0].primary.consecutiveSuccessesToEligibility;
    assert.equal(projection, variant.expected);
    for (let added = 1; added <= projection!; added++) {
      state = recordSourceSync(state, 'source', 'unchanged', now + index);
      const actual = planSourceFailover({ ...policy, groups: [{ ...policy.groups[0], primarySourceId: 'source' }] },
        state, undefined, now + index).decisions[0].primary.eligible;
      assert.equal(actual, added === projection, `variant ${index}, added ${added}, projected ${projection}`);
    }
    assert.deepEqual(state.sources.source.attempts, original.sources.source.attempts + projection!);
  }
});

test('zero failure tolerance and bounded cumulative counters explain unreachable recovery without changing state', () => {
  const strict = { ...policy, maxFailureRate: 0 };
  const observations = { sources: {
    primary: obs(1, 0), 'backup-a': { attempts: Number.MAX_SAFE_INTEGER, successes: Number.MAX_SAFE_INTEGER - 1 },
    'backup-b': obs(4, 4),
  } };
  const report = planSourceFailover(strict, observations, undefined, now);
  const [decision] = report.decisions;
  assert.equal(decision.primary.consecutiveSuccessesToEligibility, null);
  assert.equal(decision.primary.eligibilityRecoveryUnavailableReason, 'failure_rate_zero');
  assert.equal(decision.backups[0].consecutiveSuccessesToEligibility, null);
  assert.equal(decision.backups[0].eligibilityRecoveryUnavailableReason, 'failure_rate_zero');
  assert.equal(decision.backups[1].consecutiveSuccessesToEligibility, 0);
  assert.deepEqual(report.recoverySummary, { alreadyEligible: 1, oneSuccess: 0, multipleSuccesses: 0, failureRateZero: 2, counterLimit: 0 });
  assert.equal(report.decisions[0].selectedSourceId, null);
  assert.deepEqual(observations.sources.primary, obs(1, 0));
  const bounded = planSourceFailover({ ...policy, maxFailureRate: 1e-18 }, { sources: {
    primary: { attempts: Number.MAX_SAFE_INTEGER, successes: Number.MAX_SAFE_INTEGER - 1 },
    'backup-a': obs(4, 4), 'backup-b': obs(4, 4),
  } }, undefined, now).decisions[0].primary;
  assert.equal(bounded.consecutiveSuccessesToEligibility, null);
  assert.equal(bounded.eligibilityRecoveryUnavailableReason, 'counter_limit');
});

test('error ages expose only valid non-future timestamps and never change eligibility', () => {
  const result = planSourceFailover(policy, { sources: {
    primary: { ...obs(4, 2), lastSyncAt: now - 4000, lastError: { code: 'fetch_failed', at: now - 3210 } },
    'backup-a': { ...obs(4, 4), lastError: { code: 'sync_failed', at: now + 1 } },
    'backup-b': obs(4, 4),
  } }, undefined, now);
  assert.equal(result.decisions[0].primary.lastErrorAgeMs, 3210);
  assert.equal(result.decisions[0].primary.eligible, false);
  assert.equal(result.decisions[0].backups[0].lastErrorAgeMs, null);
  assert.equal(result.decisions[0].backups[0].eligible, false);
  assert.equal(result.decisions[0].backups[1].lastErrorAgeMs, null);
  assert.equal(result.decisions[0].backups[1].eligible, true);
});

test('cooldown suppresses duplicate recommendation and state is bounded', () => {
  const first = planSourceFailover(policy, { sources: { primary: obs(4, 1), 'backup-a': obs(4, 4) } }, undefined, now);
  assert.equal(first.decisions[0].cooldownRemainingMs, null);
  const second = planSourceFailover(policy, { sources: { primary: obs(4, 1), 'backup-a': obs(4, 4) } }, first.state, now + 1000);
  assert.equal(second.decisions[0].status, 'cooldown');
  assert.equal(second.decisions[0].notification, false);
  assert.equal(second.decisions[0].eligibleBackupAlternativesAfterSelection, 0);
  assert.equal(second.decisions[0].cooldownRemainingMs, 599_000);
  const expired = planSourceFailover(policy, { sources: { primary: obs(4, 1), 'backup-a': obs(4, 4) } }, first.state, now + 600_000);
  assert.equal(expired.decisions[0].cooldownRemainingMs, null);
  const hostile = JSON.parse('{"version":1,"groups":{"__proto__":{"lastRecommendedSourceId":"x","lastRecommendedAt":1800000000000}}}');
  assert.equal(normalizeSourceFailoverState(hostile, now).groups['__proto__'].lastRecommendedSourceId, 'x');
});

test('strict policy validation rejects duplicate or unsafe groups and disabled policy stays advisory', () => {
  assert.throws(() => validateSourceFailoverPolicy({ ...policy, groups: [{ ...policy.groups[0], backupSourceIds: ['backup-a', 'backup-a'] }] }));
  assert.throws(() => validateSourceFailoverPolicy({ ...policy, maxFailureRate: 2 }));
  const disabled = planSourceFailover({ ...policy, enabled: false }, { sources: {} }, undefined, now);
  assert.equal(disabled.decisions[0].status, 'disabled');
});

test('shared selections count both roles and isolate groups losing their last option even in cooldown', () => {
  const groups = [
    { id: 'healthy', primarySourceId: 'shared', backupSourceIds: ['blocked'] },
    { id: 'only', primarySourceId: 'bad', backupSourceIds: ['blocked', 'shared'] },
    { id: 'spare', primarySourceId: 'bad', backupSourceIds: ['shared', 'other'] },
    { id: 'other', primarySourceId: 'other', backupSourceIds: ['shared'] },
    { id: 'held', primarySourceId: 'unknown', backupSourceIds: ['shared'] },
    { id: 'none', primarySourceId: 'bad', backupSourceIds: ['blocked'] },
  ];
  const observations = { sources: { shared: obs(4, 4), bad: obs(4, 1), blocked: obs(1, 1), other: obs(4, 3) } };
  const report = planSourceFailover({ ...policy, groups }, observations, undefined, now);
  assert.deepEqual(report.selectionDependencies, [
    { sourceId: 'shared', selectedAsPrimary: 1, selectedAsBackup: 2, groupsWithoutAlternative: 2 },
    { sourceId: 'other', selectedAsPrimary: 1, selectedAsBackup: 0, groupsWithoutAlternative: 0 },
  ]);
  assert.deepEqual(report.selectionConcentration, {
    selectedGroups: 4, distinctSelectedSources: 2, largestSourceSharePercent: 75, herfindahlIndex: 6250,
  });
  assert.deepEqual(report.selectionLossScenarios, [
    { unavailableSourceId: 'shared', groupsWithoutAlternative: 2,
      replacements: [{ sourceId: 'other', redirectedGroups: 1, totalSelectedGroups: 2, deepestBackupPriorityIndex: 1 }],
      projectedSelectionCoverage: { unselectedGroups: 2, singleSourceGroups: 2, redundantGroups: 0 },
      worstAdditionalLoss: { sourceId: 'other', additionalUnselectedGroups: 2, tiedSources: 1 },
      projectedSelectionConcentration: { selectedGroups: 2, distinctSelectedSources: 1, largestSourceSharePercent: 100, herfindahlIndex: 10_000 } },
    { unavailableSourceId: 'other', groupsWithoutAlternative: 0,
      replacements: [{ sourceId: 'shared', redirectedGroups: 1, totalSelectedGroups: 4, deepestBackupPriorityIndex: 0 }],
      projectedSelectionCoverage: { unselectedGroups: 0, singleSourceGroups: 4, redundantGroups: 0 },
      worstAdditionalLoss: { sourceId: 'shared', additionalUnselectedGroups: 4, tiedSources: 1 },
      projectedSelectionConcentration: { selectedGroups: 4, distinctSelectedSources: 1, largestSourceSharePercent: 100, herfindahlIndex: 10_000 } },
  ]);
  const cooling = planSourceFailover({ ...policy, groups }, observations, report.state, now + 1);
  assert.equal(cooling.decisions[1].status, 'cooldown');
  assert.deepEqual(cooling.selectionDependencies, report.selectionDependencies);
  assert.deepEqual(cooling.selectionLossScenarios, report.selectionLossScenarios);
  assert.deepEqual(cooling.state, report.state);
  const disabled = planSourceFailover({ ...policy, groups, enabled: false }, observations, undefined, now);
  assert.deepEqual(disabled.selectionDependencies, []);
  assert.deepEqual(disabled.selectionLossScenarios, []);
  assert.deepEqual(disabled.selectionConcentration, {
    selectedGroups: 0, distinctSelectedSources: 0, largestSourceSharePercent: null, herfindahlIndex: null,
  });
});

test('single-source loss redirects each group once to the first eligible alternative in policy order', () => {
  const groups = [
    { id: 'first', primarySourceId: 'shared', backupSourceIds: ['blocked', 'z', 'Z'] },
    { id: 'second', primarySourceId: 'bad', backupSourceIds: ['shared', 'blocked', 'z', 'Z'] },
    { id: 'third', primarySourceId: 'shared', backupSourceIds: ['__proto__', 'z'] },
    { id: 'fourth', primarySourceId: 'shared', backupSourceIds: ['Z', 'z'] },
    { id: 'fifth', primarySourceId: 'bad', backupSourceIds: ['z'] },
    { id: 'sixth', primarySourceId: 'z', backupSourceIds: [] },
  ];
  const sources = { shared: obs(4, 4), bad: obs(4, 1), blocked: obs(1, 1), z: obs(4, 4), Z: obs(4, 4), ['__proto__']: obs(4, 4) };
  const report = planSourceFailover({ ...policy, groups }, { sources }, undefined, now);
  assert.deepEqual(report.selectionLossScenarios, [
    { unavailableSourceId: 'z', groupsWithoutAlternative: 2, replacements: [],
      projectedSelectionCoverage: { unselectedGroups: 2, singleSourceGroups: 0, redundantGroups: 4 },
      worstAdditionalLoss: null,
      projectedSelectionConcentration: { selectedGroups: 4, distinctSelectedSources: 1, largestSourceSharePercent: 100, herfindahlIndex: 10_000 } },
    { unavailableSourceId: 'shared', groupsWithoutAlternative: 0, replacements: [
      { sourceId: 'z', redirectedGroups: 2, totalSelectedGroups: 4, deepestBackupPriorityIndex: 2 },
      { sourceId: 'Z', redirectedGroups: 1, totalSelectedGroups: 1, deepestBackupPriorityIndex: 0 },
      { sourceId: '__proto__', redirectedGroups: 1, totalSelectedGroups: 1, deepestBackupPriorityIndex: 0 },
    ], projectedSelectionCoverage: { unselectedGroups: 0, singleSourceGroups: 2, redundantGroups: 4 },
    worstAdditionalLoss: { sourceId: 'z', additionalUnselectedGroups: 2, tiedSources: 1 },
    projectedSelectionConcentration: { selectedGroups: 6, distinctSelectedSources: 3,
      largestSourceSharePercent: 66.7, herfindahlIndex: 5000 } },
  ]);
  const reversed = planSourceFailover({ ...policy, groups: [...groups].reverse() }, { sources }, undefined, now);
  assert.deepEqual(reversed.selectionLossScenarios, report.selectionLossScenarios);
});

test('selection dependency order prioritizes last options then frequency and ASCII ID across 100 groups', () => {
  const groups = Array.from({ length: 100 }, (_, index) => ({
    id: `group-${index}`, primarySourceId: ['z', 'Z', '__proto__', 'other'][index] ?? 'shared',
    backupSourceIds: index < 3 ? [] : ['z'],
  }));
  const sources = Object.fromEntries(['shared', 'other', '__proto__', 'Z', 'z'].map(id => [id, obs(4, 4)]));
  const report = planSourceFailover({ ...policy, groups }, { sources }, undefined, now);
  assert.deepEqual(report.selectionDependencies, [
    { sourceId: 'Z', selectedAsPrimary: 1, selectedAsBackup: 0, groupsWithoutAlternative: 1 },
    { sourceId: '__proto__', selectedAsPrimary: 1, selectedAsBackup: 0, groupsWithoutAlternative: 1 },
    { sourceId: 'z', selectedAsPrimary: 1, selectedAsBackup: 0, groupsWithoutAlternative: 1 },
    { sourceId: 'shared', selectedAsPrimary: 96, selectedAsBackup: 0, groupsWithoutAlternative: 0 },
    { sourceId: 'other', selectedAsPrimary: 1, selectedAsBackup: 0, groupsWithoutAlternative: 0 },
  ]);
  assert.deepEqual(report.selectionConcentration, {
    selectedGroups: 100, distinctSelectedSources: 5, largestSourceSharePercent: 96, herfindahlIndex: 9220,
  });
  for (const [index, scenario] of report.selectionLossScenarios.entries()) {
    const dependency = report.selectionDependencies[index];
    assert.equal(scenario.unavailableSourceId, dependency.sourceId);
    const redirected = scenario.replacements.reduce((sum, entry) => sum + entry.redirectedGroups, 0);
    assert.equal(redirected + scenario.groupsWithoutAlternative, dependency.selectedAsPrimary + dependency.selectedAsBackup);
    const coverage = scenario.projectedSelectionCoverage;
    assert.equal(coverage.unselectedGroups, scenario.groupsWithoutAlternative);
    assert.equal(coverage.unselectedGroups + coverage.singleSourceGroups + coverage.redundantGroups,
      report.selectionConcentration.selectedGroups);
    assert.equal(coverage.singleSourceGroups + coverage.redundantGroups, scenario.projectedSelectionConcentration.selectedGroups);
    assert.equal(scenario.projectedSelectionConcentration.selectedGroups,
      report.selectionConcentration.selectedGroups - scenario.groupsWithoutAlternative);
    assert.equal(scenario.projectedSelectionConcentration.distinctSelectedSources, scenario.replacements.length +
      report.selectionDependencies.filter(item => item.sourceId !== scenario.unavailableSourceId &&
        !scenario.replacements.some(replacement => replacement.sourceId === item.sourceId)).length);
  }
});

test('loss of the only selected source returns null concentration percentages when no group can switch', () => {
  const report = planSourceFailover({ ...policy, groups: [{ id: 'only', primarySourceId: 'primary', backupSourceIds: [] }] },
    { sources: { primary: obs(4, 4) } }, undefined, now);
  assert.deepEqual(report.selectionLossScenarios, [{ unavailableSourceId: 'primary', groupsWithoutAlternative: 1,
    replacements: [], projectedSelectionCoverage: { unselectedGroups: 1, singleSourceGroups: 0, redundantGroups: 0 },
    worstAdditionalLoss: null,
    projectedSelectionConcentration: {
      selectedGroups: 0, distinctSelectedSources: 0, largestSourceSharePercent: null, herfindahlIndex: null,
    } }]);
});

test('post-loss coverage includes groups losing an unselected standby and excludes held groups', () => {
  const groups = [
    { id: 'lost-primary', primarySourceId: 'shared', backupSourceIds: ['replacement', 'blocked'] },
    { id: 'lost-standby', primarySourceId: 'survivor', backupSourceIds: ['shared', 'blocked'] },
    { id: 'still-redundant', primarySourceId: 'survivor', backupSourceIds: ['shared', 'replacement'] },
    { id: 'held', primarySourceId: 'unknown', backupSourceIds: ['shared', 'replacement'] },
  ];
  const observations = { sources: { shared: obs(4, 4), survivor: obs(4, 4), replacement: obs(4, 4), blocked: obs(1, 1) } };
  const first = planSourceFailover({ ...policy, groups }, observations, undefined, now);
  assert.equal(first.decisions[3].selectedSourceId, null);
  const shared = first.selectionLossScenarios.find(scenario => scenario.unavailableSourceId === 'shared')!;
  assert.deepEqual(shared.projectedSelectionCoverage, { unselectedGroups: 0, singleSourceGroups: 2, redundantGroups: 1 });
  assert.deepEqual(shared.worstAdditionalLoss, { sourceId: 'replacement', additionalUnselectedGroups: 1, tiedSources: 2 });
  assert.deepEqual(shared.replacements, [{ sourceId: 'replacement', redirectedGroups: 1, totalSelectedGroups: 1, deepestBackupPriorityIndex: 0 }]);
  assert.deepEqual(planSourceFailover({ ...policy, groups }, observations, first.state, now).selectionLossScenarios,
    first.selectionLossScenarios);
  assert.deepEqual(planSourceFailover({ ...policy, groups: [...groups].reverse() }, observations, first.state, now).selectionLossScenarios,
    first.selectionLossScenarios);
});

test('replacement reports deepest backup priority index across redirected groups', () => {
  const groups = [
    { id: 'first-choice', primarySourceId: 'lost', backupSourceIds: ['replacement', 'other'] },
    { id: 'later-choice', primarySourceId: 'lost', backupSourceIds: ['blocked', 'replacement', 'other'] },
  ];
  const sources = { lost: obs(4, 1), replacement: obs(4, 4), other: obs(4, 4), blocked: obs(1, 1) };
  const report = planSourceFailover({ ...policy, groups }, { sources }, undefined, now);
  const scenario = report.selectionLossScenarios.find(item => item.unavailableSourceId === 'replacement')!;
  assert.deepEqual(scenario.replacements, [{ sourceId: 'other', redirectedGroups: 2,
    totalSelectedGroups: 2, deepestBackupPriorityIndex: 2 }]);
});

test('additional loss counts just the newly stranded groups and breaks ties by ASCII source ID', () => {
  const groups = [
    { id: 'already-lost', primarySourceId: 'first', backupSourceIds: [] },
    { id: 'independent', primarySourceId: 'other', backupSourceIds: [] },
    { id: 'redirected', primarySourceId: 'first', backupSourceIds: ['z'] },
    { id: 'unchanged', primarySourceId: 'z', backupSourceIds: ['first'] },
    { id: 'backup', primarySourceId: 'first', backupSourceIds: ['Z'] },
    { id: 'standby', primarySourceId: 'Z', backupSourceIds: ['first'] },
    { id: 'redundant', primarySourceId: 'first', backupSourceIds: ['z', 'other'] },
  ];
  const sources = Object.fromEntries(['first', 'other', 'z', 'Z'].map(id => [id, obs(4, 4)]));
  const report = planSourceFailover({ ...policy, groups }, { sources }, undefined, now);
  const scenario = report.selectionLossScenarios.find(entry => entry.unavailableSourceId === 'first')!;
  assert.deepEqual(scenario.projectedSelectionCoverage, { unselectedGroups: 1, singleSourceGroups: 5, redundantGroups: 1 });
  assert.deepEqual(scenario.worstAdditionalLoss, { sourceId: 'Z', additionalUnselectedGroups: 2, tiedSources: 2 });
  const reversed = planSourceFailover({ ...policy, groups: [...groups].reverse() }, { sources }, undefined, now);
  assert.deepEqual(reversed.selectionLossScenarios, report.selectionLossScenarios);
});
