import assert from 'node:assert/strict';
import test from 'node:test';
import { forecastSourceHealth, sourceHealthForecastReport } from '../src/source-health-forecast';
import { planNodePoolBatch } from '../src/node-pool-optimizer';

test('source outlook ignores future evidence and never returns arbitrary observation fields', () => {
  const now = 1_800_000_000_000;
  const report = forecastSourceHealth('__proto__', { attempts: 10, successes: 10, lastSyncAt: now + 1,
    lastAttemptAt: now + 1, lastError: { code: 'fetch_failed', at: now + 1, text: 'PRIVATE_CREDENTIAL' },
    url: 'https://private.invalid/SECRET' }, now);
  assert.equal(report.lastSuccessAt, null);
  assert.equal(report.lastAttemptAt, null);
  assert.equal(report.successAgeMs, null);
  assert.equal(report.findings.length, 0);
  assert.equal(report.lastErrorAgeMs, null);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|private\.invalid|SECRET|fetch_failed|url/);
  for (const input of [null, 1, 'bad', [], { attempts: Infinity, successes: -1 }]) {
    assert.equal(forecastSourceHealth('constructor', input, now).risk, 'unknown');
  }
});

test('source outlook rejects hostile identifiers and invalid clock bounds with fixed public errors', () => {
  for (const sourceId of ['../private', '', 'x'.repeat(129), '<script>']) {
    assert.throws(() => forecastSourceHealth(sourceId, {}), /来源健康预测输入无效/);
  }
  for (const now of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => sourceHealthForecastReport([], now), /来源健康预测范围无效/);
  }
  assert.throws(() => sourceHealthForecastReport([{ id: '__proto__' }, { id: '__proto__' }]), /来源健康预测标识无效/);
});

test('pool selections are stable, bounded, detached and omit arbitrary candidate secrets', () => {
  const candidates = Array.from({ length: 100 }, (_, index) => ({ id: 'node-' + String(index).padStart(3, '0'),
    lastCheckAt: index % 3 ? index : null, pinned: index % 5 === 0, server: 'private.invalid', password: 'PRIVATE_PASSWORD' }));
  const snapshot = structuredClone(candidates);
  const first = planNodePoolBatch(candidates, 7);
  assert.deepEqual(first, planNodePoolBatch([...candidates].reverse(), 7));
  assert.equal(first.candidates.length, 7);
  assert.equal(first.metrics.retained, 7);
  assert.deepEqual(candidates, snapshot);
  assert.doesNotMatch(JSON.stringify(first), /server|password|private\.invalid|PRIVATE_PASSWORD/);
  first.candidates[0].pinned = !first.candidates[0].pinned;
  assert.deepEqual(candidates, snapshot);
});

test('pool validator rejects unbounded ranges, coercions and duplicated prototype-shaped IDs', () => {
  for (const lastCheckAt of [undefined, '1', -1, NaN, Infinity, 8_640_000_000_000_001]) {
    assert.throws(() => planNodePoolBatch([{ id: 'safe', lastCheckAt, pinned: false }]), /节点池计划输入无效/);
  }
  assert.throws(() => planNodePoolBatch([{ id: 'safe', lastCheckAt: null, pinned: 'false' }]), /节点池计划输入无效/);
  assert.throws(() => planNodePoolBatch(Array(2).fill({ id: '__proto__', lastCheckAt: null, pinned: false })), /节点池计划输入无效/);
  for (const limit of [-1, 0, 101, Infinity, 1.5]) assert.throws(() => planNodePoolBatch([], limit), /节点池计划输入无效/);
});
