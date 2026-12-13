import assert from 'node:assert/strict';
import test from 'node:test';
import { predictSourceQuality, sourceQualityReport } from '../src/source-quality-prediction';

test('quality prediction is bounded, conservative and exposes no source content', () => {
  const now = 1_800_000_000_000;
  const healthy = predictSourceQuality('source-a', { attempts: 12, successes: 12, lastHashHit: 8, lastSyncAt: now - 1000, lastAttemptAt: now - 1000 }, now);
  assert.equal(healthy.status, 'healthy'); assert.equal(healthy.score, 100); assert.equal(healthy.confidence, 'high');
  const degraded = predictSourceQuality('source-b', { attempts: 4, successes: 1, lastSyncAt: now - 1000 }, now);
  assert.equal(degraded.status, 'degraded'); assert.equal(degraded.score, 25); assert.equal(degraded.confidence, 'medium');
  assert.doesNotMatch(JSON.stringify(healthy), /url|password|token|PRIVATE/);
});

test('unknown, stale and malformed observations never fabricate confidence', () => {
  const now = 1_800_000_000_000;
  assert.equal(predictSourceQuality('empty', {}, now).score, null);
  assert.equal(predictSourceQuality('stale', { attempts: 1, successes: 1, lastSyncAt: now - 8 * 86_400_000 }, now).freshness, 'stale');
  const report = sourceQualityReport({ sources: Object.fromEntries(Array.from({ length: 130 }, (_, i) => ['s' + i, { attempts: 1, successes: 1 }])) }, now);
  assert.equal(report.sources.length, 100);
  assert.equal(report.sources[0].confidence, 'low');
});

test('phase three assessment distinguishes sparse perfection from sustained evidence without changing legacy scores', () => {
  const now = 1_800_000_000_000;
  const sparse = predictSourceQuality('sparse', { attempts: 1, successes: 1, lastSyncAt: now }, now);
  const sustained = predictSourceQuality('sustained', { attempts: 100, successes: 100, lastSyncAt: now }, now);
  assert.equal(sparse.score, 100);
  assert.equal(sustained.score, 100);
  assert.equal(sparse.assessment.conservativeScore, 20);
  assert.equal(sparse.assessment.conservativeHealthyMarginPoints, -60);
  assert.equal(sustained.assessment.conservativeScore, 96);
  assert.equal(sustained.assessment.conservativeHealthyMarginPoints, 16);
  assert.ok(sparse.assessment.sampleUncertaintyPoints! > sustained.assessment.sampleUncertaintyPoints!);
  assert.deepEqual(sparse.assessment.reasons, ['limited_observations']);
  assert.deepEqual(sustained.assessment.reasons, []);
  const stale = predictSourceQuality('stale', { attempts: 100, successes: 100, lastSyncAt: now - 8 * 86_400_000 }, now);
  assert.equal(stale.assessment.conservativeScore, 33);
  assert.deepEqual(stale.assessment.reasons, ['stale_success']);
});

test('phase three evidence normalizes malformed counters and never exposes raw errors', () => {
  const now = 1_800_000_000_000;
  const unknown = predictSourceQuality('empty', null, now);
  assert.equal(unknown.assessment.conservativeScore, null);
  assert.equal(unknown.assessment.conservativeHealthyMarginPoints, null);
  assert.equal(unknown.assessment.reliabilityLowerBoundPercent, null);
  assert.equal(unknown.assessment.sampleUncertaintyPoints, null);
  assert.deepEqual(unknown.assessment.reasons, ['no_observations']);
  const failed = predictSourceQuality('failed', { attempts: 20, successes: 10, lastSyncAt: now - 1000,
    lastAttemptAt: now, lastError: 'PRIVATE_PASSWORD' }, now);
  assert.deepEqual(failed.assessment.reasons, ['observed_failures', 'attempt_after_last_success']);
  assert.ok(failed.assessment.conservativeScore! < failed.score!);
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_PASSWORD|lastError/);
  for (const input of [[], 'bad', { attempts: Infinity }, { attempts: -1 }, { attempts: 1, successes: 100 },
    { attempts: Number.MAX_SAFE_INTEGER, successes: Number.MAX_SAFE_INTEGER }]) {
    const result = predictSourceQuality('malformed', input, now);
    assert.ok(result.assessment.conservativeScore === null ||
      (Number.isFinite(result.assessment.conservativeScore) && result.assessment.conservativeScore >= 0 && result.assessment.conservativeScore <= 100));
  }
});

test('phase four exposes an unresolved fixed sync error and discounts only the conservative score', () => {
  const now = 1_800_000_000_000;
  const active = predictSourceQuality('source', { attempts: 20, successes: 18, lastSyncAt: now - 1000,
    lastAttemptAt: now, lastError: { code: 'fetch_failed', at: now } }, now);
  const aged = predictSourceQuality('source', { attempts: 20, successes: 18, lastSyncAt: now - 300,
    lastAttemptAt: now - 100, lastError: { code: 'fetch_failed', at: now - 250 } }, now);
  const cleared = predictSourceQuality('source', { attempts: 21, successes: 19, lastSyncAt: now,
    lastAttemptAt: now, lastError: null }, now);
  assert.equal(active.assessment.activeSyncError, 'fetch_failed');
  assert.equal(active.assessment.activeSyncErrorAgeMs, 0);
  assert.equal(aged.assessment.activeSyncErrorAgeMs, 250);
  assert.equal(active.assessment.unresolvedFailureMultiplier, 0.5);
  assert.ok(active.assessment.reasons.includes('active_sync_error'));
  assert.equal(active.score, 90);
  assert.equal(active.assessment.conservativeScore, 34);
  assert.equal(cleared.assessment.activeSyncError, null);
  assert.equal(cleared.assessment.activeSyncErrorAgeMs, null);
  assert.equal(cleared.assessment.unresolvedFailureMultiplier, 1);
  assert.ok(!cleared.assessment.reasons.includes('active_sync_error'));
  const invalid = predictSourceQuality('source', { attempts: 1, successes: 1, lastSyncAt: now,
    lastError: { code: 'PRIVATE_TOKEN', at: now } }, now);
  assert.equal(invalid.assessment.activeSyncError, null);
  assert.equal(invalid.assessment.activeSyncErrorAgeMs, null);
  assert.doesNotMatch(JSON.stringify([active, invalid]), /PRIVATE_TOKEN|lastError/);
});

test('phase five reports fixed data-quality flags for clamped counters and contradictory timestamps', () => {
  const now = 1_800_000_000_000;
  const result = predictSourceQuality('source', { attempts: 2, successes: 3, lastHashHit: 4,
    lastAttemptAt: now - 2_000, lastSyncAt: now - 1_000 }, now);
  assert.equal(result.attempts, 2);
  assert.equal(result.successes, 2);
  assert.equal(result.hashHitRate, 1);
  assert.deepEqual(result.assessment.dataQuality, [
    'successes_exceed_attempts', 'hash_hits_exceed_successes', 'attempt_before_success',
  ]);
  assert.deepEqual(result.assessment.reasons.slice(-2), ['inconsistent_counters', 'inconsistent_timestamps']);
  assert.doesNotMatch(JSON.stringify(result), /lastError|PRIVATE|password|url/i);
});

test('phase five leaves valid observation scores and quality flags unchanged', () => {
  const now = 1_800_000_000_000;
  const result = predictSourceQuality('valid', { attempts: 10, successes: 9, lastHashHit: 4,
    lastAttemptAt: now, lastSyncAt: now - 1_000 }, now);
  assert.deepEqual(result.assessment.dataQuality, []);
  assert.equal(result.score, 90);
  assert.ok(!result.assessment.reasons.includes('inconsistent_counters'));
  assert.ok(!result.assessment.reasons.includes('inconsistent_timestamps'));
});

test('phase seven flags contradictions against observation start and latest error ordering', () => {
  const now = 1_800_000_000_000;
  const result = predictSourceQuality('source', { attempts: 4, successes: 3,
    observedSince: now - 100, lastSyncAt: now - 200, lastAttemptAt: now - 300,
    lastError: { code: 'fetch_failed', at: now - 250 } }, now);
  assert.deepEqual(result.assessment.dataQuality, [
    'attempt_before_success', 'success_before_observation_start', 'error_after_last_attempt',
  ]);
  assert.ok(result.assessment.reasons.includes('inconsistent_timestamps'));
  assert.equal(result.score, 75);
  assert.equal(result.assessment.conservativeScore !== null, true);
  assert.doesNotMatch(JSON.stringify(result), /password|token|url|PRIVATE/i);
});

test('phase eight flags hash-hit timestamps newer than all recorded attempts without changing score', () => {
  const now = 1_800_000_000_000;
  const result = predictSourceQuality('source', { attempts: 10, successes: 8, lastHashHit: 3,
    lastAttemptAt: now - 200, lastSyncAt: now - 300, lastHashHitAt: now - 100 }, now);
  assert.deepEqual(result.assessment.dataQuality, ['hash_hit_after_last_attempt']);
  assert.ok(result.assessment.reasons.includes('inconsistent_timestamps'));
  assert.equal(result.score, 80);
  assert.doesNotMatch(JSON.stringify(result), /password|token|url|PRIVATE/i);
});

test('phase nine exposes bounded attempt and success ages while preserving unknown timestamps', () => {
  const now = 1_800_000_000_000;
  const result = predictSourceQuality('source', { attempts: 4, successes: 3,
    lastAttemptAt: now - 250, lastSyncAt: now - 1000 }, now);
  assert.equal(result.attemptAgeMs, 250);
  assert.equal(result.successAgeMs, 1000);
  const missing = predictSourceQuality('unknown', { attempts: 1, successes: 0,
    lastAttemptAt: now + 1, lastSyncAt: now + 1 }, now);
  assert.equal(missing.attemptAgeMs, null);
  assert.equal(missing.successAgeMs, null);
  assert.equal(missing.lastAttemptAt, null);
  assert.equal(missing.lastSuccessAt, null);
});

test('phase ten exposes attempts remaining to the next confidence tier without changing score', () => {
  const now = 1_800_000_000_000;
  const none = predictSourceQuality('none', {}, now);
  const low = predictSourceQuality('low', { attempts: 1, successes: 1, lastSyncAt: now }, now);
  const medium = predictSourceQuality('medium', { attempts: 3, successes: 2, lastSyncAt: now }, now);
  const high = predictSourceQuality('high', { attempts: 10, successes: 9, lastSyncAt: now }, now);
  assert.equal(none.attemptsToNextConfidence, 3);
  assert.equal(none.attemptsToHighConfidence, 10);
  assert.equal(low.attemptsToNextConfidence, 2);
  assert.equal(low.attemptsToHighConfidence, 9);
  assert.equal(medium.attemptsToNextConfidence, 7);
  assert.equal(medium.attemptsToHighConfidence, 7);
  assert.equal(high.attemptsToNextConfidence, null);
  assert.equal(high.attemptsToHighConfidence, 0);
  assert.equal(low.score, 100);
  assert.equal(medium.score, 67);
  assert.equal(high.score, 90);
});
