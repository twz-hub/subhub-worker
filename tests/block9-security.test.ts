import assert from 'node:assert/strict';
import test from 'node:test';
import { subscriptionAnomalyReport } from '../src/subscription-anomalies';
import { buildNodeHistoryReplay, nodeHistoryReplay } from '../src/node-history-replay';
import { previewSyncConflicts } from '../src/sync-conflicts';
import type { Env } from '../src/types';

const now = Date.parse('2026-12-12T12:00:00Z');

test('malformed source observations remain unknown without exposing attacker-controlled fields', () => {
  for (const observation of [null, 1, 'PRIVATE_TOKEN', [], true]) {
    const report = subscriptionAnomalyReport([{ id: '__proto__', observation }], now);
    assert.equal(report.sources[0].state, 'unknown');
    assert.equal(report.sources[0].attempts, 0);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_TOKEN/);
  }
});

test('replay rejects normalized midnight overflow and impossible calendar input before querying', async () => {
  const env = { DB: { prepare() { assert.fail('invalid replay selection must not read inventory'); } } } as unknown as Env;
  for (const at of ['2026-12-11T24:00:00Z', '2026-12-11T23:60:00Z', '2026-12-11T23:59:60Z', '2026-02-30T12:00:00Z', '2026-12-13T00:00:00Z']) {
    await assert.rejects(nodeHistoryReplay(env, new URL('https://example.invalid/?at=' + encodeURIComponent(at)), now), /历史回放/);
  }
});

test('retained replay evidence excludes future and invalid clocks and hides unknown properties', () => {
  const result = buildNodeHistoryReplay([{ id: 'constructor', history: [
    { t: '2026-12-11T24:00:00Z', ok: 1, ms: 1 },
    { t: '2026-12-13T00:00:00Z', ok: 1, ms: 1 },
    { t: '2026-12-12T10:00:00Z', ok: 1, ms: 25, password: 'PRIVATE_PASSWORD', reason: 'PRIVATE_REASON' },
  ] }], now - 7 * 86_400_000, now, now);
  assert.equal(result[0].samples.length, 1);
  assert.equal(result[0].coverage.invalidSamples, 2);
  assert.equal(result[0].stateAt?.latencyMs, 25);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_PASSWORD|PRIVATE_REASON|password/);
});

test('conflict preview rejects pathological membership budgets and SQL-truncated payloads', async () => {
  const ids = Array.from({ length: 5000 }, (_, index) => 'node-' + index);
  for (const sources of [
    [{ id: 'constructor', node_ids: null }],
    [{ id: '__proto__', node_ids: '{"password":"PRIVATE_PASSWORD"}' }],
    Array.from({ length: 5 }, (_, index) => ({ id: 'source-' + index, node_ids: JSON.stringify(ids) })),
  ]) {
    const env = { DB: { prepare(query: string) {
      assert.ok(/^SELECT /.test(query));
      return { all: async () => ({ results: query.includes('FROM subscriptions') ? sources : [] }) };
    } } } as unknown as Env;
    await assert.rejects(previewSyncConflicts(env, new URL('https://example.invalid/')), error => {
      assert.doesNotMatch(String(error), /PRIVATE_PASSWORD|password/);
      return /同步冲突|订阅源/.test(String(error));
    });
  }
});
