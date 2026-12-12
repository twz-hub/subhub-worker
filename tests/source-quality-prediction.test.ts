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
