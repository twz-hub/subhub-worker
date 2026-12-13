import assert from 'node:assert/strict';
import test from 'node:test';
import { forecastSourceHealth, sourceHealthForecastReport, SOURCE_HEALTH_FORECAST_LIMITS } from '../src/source-health-forecast';

test('forecast remains unknown below minimum evidence and derives conservative risk from retained observations', () => {
  const now = 1_800_000_000_000;
  assert.equal(forecastSourceHealth('empty', {}, now).risk, 'unknown');
  const low = forecastSourceHealth('stable', { attempts: 10, successes: 10, lastSyncAt: now - 1000, lastAttemptAt: now - 500 }, now);
  assert.equal(low.risk, 'low');
  assert.equal(low.trend, 'stable');
  const moderate = forecastSourceHealth('aging', { attempts: 4, successes: 4, lastSyncAt: now - 8 * 86_400_000 }, now);
  assert.equal(moderate.risk, 'moderate');
  assert.equal(moderate.staleInMs, 0);
  const failed = forecastSourceHealth('recent-fail', { attempts: 8, successes: 6, lastSyncAt: now - 100_000,
    lastAttemptAt: now - 50_000, lastError: { code: 'fetch_failed', at: now - 50_000 } }, now);
  assert.equal(failed.risk, 'high');
  assert.equal(failed.trend, 'deteriorating');
  assert.equal(failed.lastErrorAgeMs, 50_000);
  assert.equal(failed.lastAttemptAgeMs, 50_000);
  assert.deepEqual(failed.findings, ['SYNC_FAILURE_RATE_ELEVATED', 'SYNC_FAILURE_AFTER_LAST_SUCCESS']);
});

test('forecast reports time remaining until stale evidence without changing risk thresholds', () => {
  const now = 1_800_000_000_000;
  const fresh = forecastSourceHealth('fresh', { attempts: 3, successes: 3, lastSyncAt: now - 6 * 86_400_000 }, now);
  const boundary = forecastSourceHealth('boundary', { attempts: 3, successes: 3,
    lastSyncAt: now - SOURCE_HEALTH_FORECAST_LIMITS.staleAfterMs }, now);
  const missing = forecastSourceHealth('missing', { attempts: 3, successes: 0 }, now);
  const futureError = forecastSourceHealth('future-error', { attempts: 3, successes: 0,
    lastError: { code: 'fetch_failed', at: now + 1 } }, now);
  assert.equal(fresh.staleInMs, 86_400_000);
  assert.equal(fresh.confidenceSamplesToNext, 2);
  assert.equal(boundary.staleInMs, 0);
  assert.equal(boundary.risk, 'low');
  assert.equal(missing.staleInMs, null);
  assert.equal(missing.lastErrorAgeMs, null);
  assert.equal(missing.lastAttemptAgeMs, null);
  assert.equal(futureError.lastErrorAgeMs, null);
  assert.equal(futureError.confidenceSamplesToNext, 2);
});

test('forecast reports age of the most recent valid attempt independently of success age', () => {
  const now = 1_800_000_000_000;
  const failed = forecastSourceHealth('recent', { attempts: 5, successes: 4,
    lastSyncAt: now - 60_000, lastAttemptAt: now - 5_000 }, now);
  const future = forecastSourceHealth('future', { attempts: 4, successes: 3,
    lastAttemptAt: now + 1 }, now);
  assert.equal(failed.successAgeMs, 60_000);
  assert.equal(failed.lastAttemptAgeMs, 5_000);
  assert.equal(failed.risk, 'low');
  assert.equal(future.lastAttemptAgeMs, null);
});

test('forecast reports the bounded age of its cumulative observation window', () => {
  const now = 1_800_000_000_000;
  assert.equal(forecastSourceHealth('observed', { attempts: 3, observedSince: now - 86_400_000 }, now).observationSpanMs, 86_400_000);
  assert.equal(forecastSourceHealth('now', { attempts: 1, observedSince: now + 1 }, now).observationSpanMs, null);
  assert.equal(forecastSourceHealth('missing', { attempts: 0 }, now).observationSpanMs, null);
});

test('forecast summarizes cumulative attempt cadence only when the observation span is measurable', () => {
  const now = 1_800_000_000_000;
  const observed = forecastSourceHealth('observed', { attempts: 4, observedSince: now - 2 * 86_400_000 }, now);
  assert.equal(observed.attemptsPerObservedDay, 2);
  assert.equal(forecastSourceHealth('zero-span', { attempts: 4, observedSince: now }, now).attemptsPerObservedDay, null);
  assert.equal(forecastSourceHealth('future', { attempts: 4, observedSince: now + 1 }, now).attemptsPerObservedDay, null);
  assert.equal(forecastSourceHealth('missing', { attempts: 0 }, now).attemptsPerObservedDay, null);
});

test('forecast reports the bounded sample gap to the next confidence tier', () => {
  const now = 1_800_000_000_000;
  assert.equal(forecastSourceHealth('empty', {}, now).confidenceSamplesToNext, 1);
  assert.equal(forecastSourceHealth('low', { attempts: 4 }, now).confidenceSamplesToNext, 1);
  assert.equal(forecastSourceHealth('medium', { attempts: 5 }, now).confidenceSamplesToNext, 5);
  assert.equal(forecastSourceHealth('high', { attempts: 10 }, now).confidenceSamplesToNext, null);
});

test('forecast reports distance to the high failure-rate boundary without changing risk', () => {
  const now = 1_800_000_000_000;
  const noAttempts = forecastSourceHealth('empty', {}, now);
  const below = forecastSourceHealth('below', { attempts: 3, successes: 2 }, now);
  const at = forecastSourceHealth('at', { attempts: 4, successes: 2 }, now);
  const above = forecastSourceHealth('above', { attempts: 3, successes: 1 }, now);
  assert.equal(noAttempts.failureRateToHighRiskMarginPoints, null);
  assert.equal(below.failureRateToHighRiskMarginPoints, 16.7);
  assert.equal(below.risk, 'moderate');
  assert.equal(at.failureRateToHighRiskMarginPoints, 0);
  assert.equal(at.risk, 'high');
  assert.equal(above.failureRateToHighRiskMarginPoints, -16.7);
  assert.equal(above.risk, 'high');
});

test('forecast reports counterfactual failures to the elevated rate boundary', () => {
  const now = 1_800_000_000_000;
  assert.equal(forecastSourceHealth('empty', {}, now).consecutiveFailuresToElevatedRisk, null);
  assert.equal(forecastSourceHealth('healthy', { attempts: 4, successes: 4 }, now).consecutiveFailuresToElevatedRisk, 2);
  assert.equal(forecastSourceHealth('at', { attempts: 4, successes: 3 }, now).consecutiveFailuresToElevatedRisk, 0);
  assert.equal(forecastSourceHealth('above', { attempts: 4, successes: 2 }, now).consecutiveFailuresToElevatedRisk, 0);
});

test('forecast explains consecutive failures to the boundary without changing risk', () => {
  const now = 1_800_000_000_000;
  const empty = forecastSourceHealth('empty', {}, now);
  const below = forecastSourceHealth('below', { attempts: 5, successes: 4 }, now);
  const at = forecastSourceHealth('at', { attempts: 4, successes: 2 }, now);
  assert.equal(empty.consecutiveFailuresToHighRisk, null);
  assert.equal(below.consecutiveFailuresToHighRisk, 3);
  assert.equal(below.risk, 'low');
  assert.equal(at.consecutiveFailuresToHighRisk, 0);
  assert.equal(at.risk, 'high');
});

test('forecast reports time remaining to severe stale evidence without changing risk', () => {
  const now = 1_800_000_000_000;
  const before = forecastSourceHealth('before', { attempts: 3, successes: 3,
    lastSyncAt: now - 10 * 86_400_000 }, now);
  const boundary = forecastSourceHealth('boundary', { attempts: 3, successes: 3,
    lastSyncAt: now - SOURCE_HEALTH_FORECAST_LIMITS.severeStaleAfterMs }, now);
  const beyond = forecastSourceHealth('beyond', { attempts: 3, successes: 3,
    lastSyncAt: now - SOURCE_HEALTH_FORECAST_LIMITS.severeStaleAfterMs - 1 }, now);
  const missing = forecastSourceHealth('missing', { attempts: 3, successes: 0 }, now);
  assert.equal(before.severeStaleInMs, 4 * 86_400_000);
  assert.equal(boundary.severeStaleInMs, 0);
  assert.equal(boundary.risk, 'moderate');
  assert.equal(beyond.severeStaleInMs, 0);
  assert.equal(beyond.risk, 'high');
  assert.equal(missing.severeStaleInMs, null);
});

test('forecast bounds sources, contains hostile observation shapes and reveals no provider details', () => {
  const now = 1_800_000_000_000;
  const result = sourceHealthForecastReport([
    { id: 'source-a', observation: 1 },
    { id: '__proto__', observation: { attempts: 3, successes: 0, lastError: { code: 'fetch_failed', at: now, text: 'PRIVATE https://secret.invalid/token' } } },
  ], now);
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].sourceId, '__proto__');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|secret\.invalid|token/);
  assert.equal(result.sources[0].lastErrorAgeMs, 0);
  assert.throws(() => sourceHealthForecastReport(Array.from({ length: SOURCE_HEALTH_FORECAST_LIMITS.sources + 1 }, (_, index) => ({ id: 's' + index }))));
  assert.throws(() => sourceHealthForecastReport([{ id: 'x' }, { id: 'x' }]));
});
