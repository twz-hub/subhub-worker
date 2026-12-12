import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRegionalProbes, normalizeRegionalProbes, parseRegionalProbeBatch, regionalProbeReport } from '../src/regional-probes.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const observation = (patch: Record<string, unknown> = {}) => ({ nodeId: 'node-a', region: 'asia-east', observedAt: now - 1000,
  status: 'alive', latencyMs: 12, ...patch });

test('regional results validate only bounded admin-reported fields without coercion', () => {
  assert.equal(parseRegionalProbeBatch([observation()], now).length, 1);
  for (const input of [[], Array(51).fill(observation()), [observation({ endpoint: 'PRIVATE' })],
    [observation({ region: '../secret' })], [observation({ nodeId: 'bad id' })], [observation({ observedAt: now + 60_001 })],
    [observation({ observedAt: now - 7 * 86_400_000 - 1 })], [observation({ status: 'dead' })],
    [observation({ latencyMs: '12' })], [observation({ status: 'unsupported', latencyMs: null })],
    [observation({ status: { toString: () => 'unknown' }, latencyMs: null })],
    [observation(), observation()]]) assert.throws(() => parseRegionalProbeBatch(input, now), /地区探针/);
  assert.equal(parseRegionalProbeBatch([observation({ status: 'unknown', latencyMs: null })], now)[0].latencyMs, null);
});

test('aggregation distinguishes unknown, measured and stale results without changing TCP state', () => {
  const state = applyRegionalProbes({ version: 1, observations: [] }, [observation(),
    observation({ observedAt: now - 2000, status: 'dead', latencyMs: null }),
    observation({ observedAt: now - 3000, status: 'unknown', latencyMs: null }),
    observation({ region: 'europe-west', observedAt: now - 3_600_001 }),
  ], now);
  const report = regionalProbeReport(state, ['node-a', 'missing'], now);
  assert.equal(report.scope, 'admin_reported_unverified_regional_observations');
  assert.equal(report.nodes[0].regions[0].successRatePercent, 50);
  assert.equal(report.nodes[0].regions[0].unknownSamples, 1);
  assert.equal(report.nodes[0].regions[1].latestStatus, 'unknown');
  assert.equal(report.nodes[0].regions[1].latestLatencyMs, null);
  assert.equal(report.nodes[1].coverage, 'unknown');
  assert.doesNotMatch(JSON.stringify(report), /password|endpoint|history|server|PRIVATE/);
});

test('exact retries are idempotent, conflicting timestamps reject atomically and restart retains bounds', () => {
  const state = applyRegionalProbes({ version: 1, observations: [] }, [observation()], now);
  assert.deepEqual(applyRegionalProbes(state, [observation()], now), state);
  assert.throws(() => applyRegionalProbes(state, [observation({ latencyMs: 20 })], now), /冲突/);
  assert.equal(state.observations[0].latencyMs, 12);
  assert.deepEqual(normalizeRegionalProbes(JSON.parse(JSON.stringify(state)), now), state);
  assert.deepEqual(normalizeRegionalProbes(state, now + 8 * 86_400_000).observations, []);
  assert.deepEqual(normalizeRegionalProbes({ version: 1, observations: Array(501).fill(observation()) }, now).observations, []);
});

test('node and region capacities reject growth while history retains only the latest twenty samples', () => {
  let state = applyRegionalProbes({ version: 1, observations: [] }, Array.from({ length: 30 }, (_, index) => observation({ observedAt: now - index })), now);
  assert.equal(state.observations.length, 20);
  assert.equal(state.observations[19].observedAt, now - 19);
  state = applyRegionalProbes(state, Array.from({ length: 7 }, (_, index) => observation({ region: 'region-' + index })), now);
  assert.throws(() => applyRegionalProbes(state, [observation({ region: 'ninth' })], now), /容量/);
  const full = normalizeRegionalProbes({ version: 1, observations: Array.from({ length: 100 }, (_, index) => observation({ nodeId: 'node-' + index })) }, now);
  assert.throws(() => applyRegionalProbes(full, [observation({ nodeId: 'node-101' })], now), /容量/);
  assert.throws(() => regionalProbeReport(state, ['node-a', 'node-a'], now), /选择/);
  const corrupt = normalizeRegionalProbes({ version: 1, observations: [observation({ reason: 'PRIVATE' }), observation()] }, now);
  assert.equal(corrupt.observations.length, 1);
});
