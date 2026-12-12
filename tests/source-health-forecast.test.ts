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
  const failed = forecastSourceHealth('recent-fail', { attempts: 8, successes: 6, lastSyncAt: now - 100_000,
    lastAttemptAt: now - 50_000, lastError: { code: 'fetch_failed', at: now - 50_000 } }, now);
  assert.equal(failed.risk, 'high');
  assert.equal(failed.trend, 'deteriorating');
  assert.deepEqual(failed.findings, ['SYNC_FAILURE_RATE_ELEVATED', 'SYNC_FAILURE_AFTER_LAST_SUCCESS']);
});

test('forecast bounds sources, contains hostile observation shapes and reveals no provider details', () => {
  const now = 1_800_000_000_000;
  const result = sourceHealthForecastReport([
    { id: 'source-a', observation: 1 },
    { id: '__proto__', observation: { attempts: 3, successes: 0, lastError: { code: 'fetch_failed', at: now, text: 'PRIVATE https://secret.invalid/token' } } },
  ], now);
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].sourceId, '__proto__');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|secret\.invalid|token|lastError/);
  assert.throws(() => sourceHealthForecastReport(Array.from({ length: SOURCE_HEALTH_FORECAST_LIMITS.sources + 1 }, (_, index) => ({ id: 's' + index }))));
  assert.throws(() => sourceHealthForecastReport([{ id: 'x' }, { id: 'x' }]));
});
