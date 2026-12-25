import assert from 'node:assert/strict';
import test from 'node:test';
import { failedNodeCleanupMatchesSnapshot, normalizeFailedNodeCleanupPolicy, planFailedNodeCleanup } from '../src/failed-node-cleanup';
import { buildDedupPolicyV2 } from '../src/dedup-policy-v2';
import { scoreNodeQuality } from '../src/node-quality';
import { createImportSource } from '../src/source-groups';

const now = Date.parse('2026-12-14T12:00:00Z');
const old = '2026-12-01T00:00:00.000Z';
const fp = 'a'.repeat(64);
const node = (id: string, patch: Record<string, unknown> = {}) => ({ id, fingerprint: fp, status: 'dead', fail_streak: 6,
  last_check: old, source: 'sub:feed', pinned: false, ...patch });

test('dirty dedup data keeps exact duplicates separate from same-endpoint protocol conflicts', () => {
  const nodes = [
    { id: 'vless-good', fingerprint: '1'.repeat(64), endpointFingerprint: fp, source: 'sub:provider-a', type: 'vless', server: 'endpoint-secret', port: 443, uuid: 'credential-a', country: 'JP' },
    { id: 'vless-duplicate', fingerprint: '1'.repeat(64), endpointFingerprint: fp, source: 'sub:provider-b', type: 'vless', server: 'endpoint-secret', port: 443, uuid: 'credential-a' },
    { id: 'trojan-conflict', fingerprint: '2'.repeat(64), endpointFingerprint: fp, source: 'sub:provider-a', type: 'trojan', server: 'endpoint-secret', port: 443, password: 'credential-b' },
    { id: 'malformed-identity', fingerprint: '3'.repeat(64), endpointFingerprint: fp, source: 'manual', type: 'vless', server: '', port: -1 },
  ];
  const plan = buildDedupPolicyV2(nodes, { keeperPriority: 'most-complete-first' });
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups[0].keeperId, 'vless-good');
  assert.deepEqual(plan.groups[0].duplicateIds, ['vless-duplicate']);
  assert.equal(plan.conflicts[0].identityCount, 3);
  assert.deepEqual(plan.conflicts[0].ids, ['malformed-identity', 'trojan-conflict', 'vless-duplicate', 'vless-good']);
  assert.doesNotMatch(JSON.stringify(plan), /endpoint-secret|credential-a|credential-b/);
});

test('quality scoring distinguishes dirty successful history from latest dead evidence and ignores malformed rows', () => {
  const result = scoreNodeQuality({ status: 'dead', latency_ms: null, fail_streak: 4, last_check: old,
    history: [{ t: old, ok: 1, ms: 100 }, { t: 'bad', ok: 0 }, { t: old, ok: 0, ms: null },
      { t: '2026-12-20T00:00:00Z', ok: 0 }, { t: old, ok: '0' }] }, now);
  assert.equal(result.score, 0);
  assert.equal(result.samples, 2);
  assert.deepEqual(result.deductions.map(item => item.code), ['unavailable', 'latency_missing', 'samples', 'stability', 'fail_streak', 'freshness']);
  assert.equal(scoreNodeQuality({ status: 'unknown', latency_ms: null, history: [{ t: old, ok: 0, reason: 'udp_unsupported' }] }, now).score, null);
});

test('failed-node cleanup is dry-run, configurable, snapshot-fenced and never strands a referenced node', async () => {
  assert.deepEqual(normalizeFailedNodeCleanupPolicy(), { minFailStreak: 3, minDeadHours: 72, maxDeletes: 100,
    includePinned: false, includeManual: false });
  const rows = [node('stale-a', { fingerprint: '1'.repeat(64) }), node('stale-b', { fingerprint: '2'.repeat(64) }),
    node('recent', { fingerprint: '3'.repeat(64), last_check: '2026-12-14T10:00:00Z' }),
    node('not-dead', { fingerprint: '4'.repeat(64), status: 'alive' }), node('weak-streak', { fingerprint: '5'.repeat(64), fail_streak: 2 }),
    node('pinned', { fingerprint: '6'.repeat(64), pinned: true }), node('manual', { fingerprint: '7'.repeat(64), source: 'manual' }),
    node('referenced', { fingerprint: '8'.repeat(64) })];
  const plan = await planFailedNodeCleanup({ nodes: rows, subscriptions: [{ node_ids: ['referenced'] }] }, undefined, now);
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.candidates.map(candidate => candidate.id), ['stale-a', 'stale-b']);
  assert.deepEqual(plan.retained.map(row => [row.id, row.reason]), [
    ['manual', 'manual_source'], ['not-dead', 'not_failed'], ['pinned', 'pinned'], ['recent', 'too_recent'],
    ['referenced', 'source_referenced'], ['weak-streak', 'insufficient_failures'],
  ]);
  const candidate = plan.candidates[0];
  assert.equal(await failedNodeCleanupMatchesSnapshot(rows[0], candidate), true);
  assert.equal(await failedNodeCleanupMatchesSnapshot({ ...rows[0], fail_streak: 7 }, candidate), false);
  const custom = await planFailedNodeCleanup({ nodes: [node('manual', { fingerprint: '8'.repeat(64), source: 'manual' }),
    node('pinned', { fingerprint: '9'.repeat(64), pinned: true })],
    subscriptions: [] }, { minFailStreak: 5, minDeadHours: 48, maxDeletes: 1, includeManual: true, includePinned: true }, now);
  assert.equal(custom.candidates.length, 1);
  assert.equal(custom.retained[0].reason, 'batch_limit');
  assert.throws(() => normalizeFailedNodeCleanupPolicy({ maxDeletes: 501 }), /失效节点清理参数无效/);
  await assert.rejects(planFailedNodeCleanup({ nodes: [node('bad')], subscriptions: [{ node_ids: ['../node'] }] }, undefined, now),
    /失效节点清理参数无效/);
});

test('failed exact duplicates retain one stable keeper while protocol conflicts remain independent', async () => {
  const duplicate = [node('duplicate-a'), node('duplicate-b')];
  const plan = await planFailedNodeCleanup({ nodes: duplicate, subscriptions: [] }, undefined, now);
  assert.equal(plan.candidates.length, 1);
  assert.equal(plan.candidates[0].reason, 'redundant_failed_identity');
  assert.equal(plan.retained[0].reason, 'identity_keeper');
  const protocols = await planFailedNodeCleanup({ nodes: [node('vless', { fingerprint: 'b'.repeat(64) }),
    node('trojan', { fingerprint: 'c'.repeat(64) })], subscriptions: [] }, undefined, now);
  assert.equal(protocols.candidates.length, 2);
});

test('failed-node cleanup never treats a normalized invalid calendar date as deletion evidence', async () => {
  const dates = ['2026-02-29T00:00:00Z', '2026-02-30 00:00:00', '2026-01-10T24:00:00+08:00', '2024-02-29 12:00:00'];
  const nodes = dates.map((last_check, index) => node(`row-${index}`, { last_check, fingerprint: String(index).repeat(64) }));
  const plan = await planFailedNodeCleanup({ nodes, subscriptions: [] }, undefined, now);
  assert.deepEqual(plan.candidates.map(candidate => candidate.id), ['row-3']);
  assert.deepEqual(plan.retained, nodes.slice(0, 3).map(row => ({ id: row.id, reason: 'invalid_evidence' })));
});

test('failed-node cleanup protects current and legacy manual ownership unless explicitly included', async () => {
  const manualSources = ['manual', 'text', 'url', 'restore', createImportSource()];
  const rows = manualSources.map((source, index) => node('manual-' + index, {
    fingerprint: String(index + 1).repeat(64), source,
  }));
  rows.push(node('orphaned-subscription', { fingerprint: 'f'.repeat(64), source: 'sub:removed-feed' }));
  const plan = await planFailedNodeCleanup({ nodes: rows, subscriptions: [] }, undefined, now);
  assert.deepEqual(plan.candidates.map(candidate => candidate.id), ['orphaned-subscription']);
  assert.deepEqual(plan.retained.map(entry => [entry.id, entry.reason]),
    manualSources.map((_source, index) => ['manual-' + index, 'manual_source']));
  const explicit = await planFailedNodeCleanup({ nodes: rows, subscriptions: [] }, { includeManual: true }, now);
  assert.deepEqual(explicit.candidates.map(candidate => candidate.id), rows.map(row => row.id));
  assert.deepEqual(explicit.retained, []);
});
