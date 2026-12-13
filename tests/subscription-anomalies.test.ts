import assert from 'node:assert/strict';
import test from 'node:test';
import { subscriptionAnomalyReport } from '../src/subscription-anomalies';

const now = 1_800_000_000_000, week = 7 * 86_400_000;

test('subscription anomalies distinguish insufficient data, failure alerts and hash notices', () => {
  const report = subscriptionAnomalyReport([
    { id: 'empty' }, { id: 'sparse', observation: { attempts: 4, successes: 1 } },
    { id: 'failed', observation: { attempts: 6, successes: 3 } },
    { id: 'high', observation: { attempts: 20, successes: 20, lastHashHit: 19 } },
    { id: 'low', observation: { attempts: 20, successes: 20, lastHashHit: 1 } },
    { id: 'clear', observation: { attempts: 6, successes: 5, lastHashHit: 2 } },
  ], now);
  const sources = Object.fromEntries(report.sources.map(row => [row.sourceId, row]));
  assert.equal(sources.empty.state, 'unknown');
  assert.equal(sources.sparse.state, 'unknown');
  assert.deepEqual(sources.failed.findings, [{ code: 'SYNC_FAILURE_RATE_HIGH', severity: 'alert' }]);
  assert.equal(sources.high.state, 'notice');
  assert.equal(sources.low.findings[0].code, 'SYNC_HASH_HIT_LOW');
  assert.equal(sources.clear.state, 'clear');
  assert.deepEqual(report.summary, { sourceCount: 6, alerts: 1, notices: 2, unknown: 2 });
});

test('staleness applies only to automatic sources and requires elapsed observed time', () => {
  const observation = { attempts: 5, successes: 5, lastSyncAt: now - week, observedSince: now - week };
  const rows = subscriptionAnomalyReport([
    { id: 'enabled', observation, autoSyncEnabled: true },
    { id: 'disabled', observation, autoSyncEnabled: false },
    { id: 'never', observation: { attempts: 1, observedSince: now - week }, autoSyncEnabled: true },
    { id: 'future', observation: { attempts: 1, observedSince: now + week }, autoSyncEnabled: true },
  ], now).sources;
  assert.equal(rows.find(row => row.sourceId === 'enabled')?.findings[0].code, 'SYNC_SUCCESS_STALE');
  assert.equal(rows.find(row => row.sourceId === 'disabled')?.state, 'clear');
  assert.equal(rows.find(row => row.sourceId === 'never')?.findings[0].code, 'SYNC_NEVER_SUCCEEDED');
  assert.equal(rows.find(row => row.sourceId === 'future')?.state, 'unknown');
});

test('anomaly projection clamps corrupt counters, hides secrets and safely handles prototype IDs', () => {
  const input = [{ id: '__proto__', observation: { attempts: 5, successes: 50, lastHashHit: 100,
    url: 'PRIVATE', password: 'SECRET', lastError: { code: 'fetch_failed', message: 'TOKEN' } } }];
  const before = structuredClone(input), report = subscriptionAnomalyReport(input, now);
  assert.equal(report.sources[0].successes, 5);
  assert.equal(report.sources[0].hashHits, 5);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|SECRET|TOKEN|lastError|password/);
  assert.deepEqual(input, before);
  assert.equal(subscriptionAnomalyReport([{ id: 'bad', observation: { attempts: Infinity, successes: -1 } }], now).sources[0].state, 'unknown');
  for (const value of [null, Array(101).fill({ id: 'a' }), [{ id: '../secret' }], [{ id: 'same' }, { id: 'same' }],
    [{ id: 'a', autoSyncEnabled: 'true' }]]) assert.throws(() => subscriptionAnomalyReport(value as any, now), /订阅异常/);
});
