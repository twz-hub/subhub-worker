import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_OPERATIONS_POLICY, normalizeOperationsPolicy, normalizeOperationsState, operationsObservabilityView,
  recordOperationObservation } from '../src/operations-observability.ts';
import { READ_SOFT_LIMIT, WRITE_SOFT_LIMIT } from '../src/cloud-runtime.ts';

const knownRoute = (path: string) => ['/api/nodes', '/api/settings'].includes(path);

test('operation history retains bounded route-level latency samples and aggregates failures', () => {
  let state = normalizeOperationsState(null, knownRoute);
  for (let index = 0; index < 520; index++) state = recordOperationObservation(state, {
    at: 1_800_000_000_000 + index, method: 'GET', path: '/api/nodes/' + 'a'.repeat(32), status: index === 519 ? 503 : 200,
    durationMs: index === 519 ? 800 : 20,
  }, knownRoute);
  assert.equal(state.recent.length, 512);
  assert.equal(state.total, 520);
  assert.equal(state.failed, 1);
  assert.equal(state.slow, 1);
  assert.equal(state.recent.at(-1)?.path, '/{unknown}');
});

test('capacity alerts use configurable thresholds and report slow route samples without request data', () => {
  const now = 1_800_000_000_000;
  let state = normalizeOperationsState({ version: 1, policy: { slowMs: 500, warningPercent: 50, criticalPercent: 90 } }, knownRoute);
  state = recordOperationObservation(state, { at: now - 100, method: 'POST', path: '/api/settings', status: 500, durationMs: 900 }, knownRoute);
  const report = operationsObservabilityView(state, { day: '2026-12-01', rows_read: 2_100_000, rows_written: 43_000 }, now);
  assert.equal(report.window.observedRequests, 1);
  assert.equal(report.window.errorRequests, 1);
  assert.equal(report.window.slowRequests, 1);
  assert.equal(report.capacity.resources.find(row => row.id === 'd1_reads')?.level, 'warning');
  assert.equal(report.capacity.resources.find(row => row.id === 'd1_writes')?.level, 'critical');
  assert.equal(report.window.slowSamples[0].path, '/api/settings');
  assert.deepEqual(report.window.latencyMs, { p50: 900, p95: 900, max: 900 });
});

test('exact quota boundaries and bounded slow samples survive normalization without persisting arbitrary paths', () => {
  const now = 1_800_000_000_000;
  const row = { at: now, method: 'GET', status: 200, durationMs: 800 };
  let state = normalizeOperationsState({ version: 1, recent: [{ ...row, path: '/sub/sk-private-token' },
    { ...row, path: '/api/nodes?private=value', method: 'private' }] }, knownRoute);
  assert.deepEqual(state.recent.map(item => item.path), ['/sub/{token}', '/{unknown}']);
  assert.doesNotMatch(JSON.stringify(state), /private/);
  for (let index = 0; index < 100; index++) state = recordOperationObservation(state,
    { ...row, path: '/sub/sk-private-token', durationMs: 1000 + index }, knownRoute);
  const usage = { day: '2026-12-01', rows_read: READ_SOFT_LIMIT * 0.8, rows_written: WRITE_SOFT_LIMIT * 0.95 };
  const below = operationsObservabilityView(state, { ...usage, rows_read: usage.rows_read - 1, rows_written: usage.rows_written - 1 }, now);
  assert.deepEqual(below.capacity.resources.map(resource => resource.level), ['normal', 'warning']);
  const report = operationsObservabilityView(state, usage, now);
  assert.deepEqual(report.capacity.resources.map(resource => resource.level), ['warning', 'critical']);
  assert.equal(report.window.slowRequests, 102);
  assert.equal(report.window.slowSamples.length, 50);
  assert.equal(report.window.slowSamples[0].durationMs, 1099);
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test('threshold policy rejects coercion and invalid warning ordering', () => {
  assert.deepEqual(normalizeOperationsState({ policy: null }, knownRoute).policy, DEFAULT_OPERATIONS_POLICY);
  for (const policy of [
    undefined, null, [], { ...DEFAULT_OPERATIONS_POLICY, extra: true },
    { slowMs: '500', warningPercent: 80, criticalPercent: 95 },
    { slowMs: 99, warningPercent: 80, criticalPercent: 95 },
    { slowMs: 500, warningPercent: 90, criticalPercent: 90 },
  ]) assert.throws(() => normalizeOperationsPolicy(policy), /operations_policy_invalid/);
});
