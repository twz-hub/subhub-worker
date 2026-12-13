import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBackup, serializeBackup } from '../src/backup-format.ts';
import { validateMetadataBackup } from '../src/metadata-backup.ts';

const now = Date.parse('2026-12-12T00:00:00Z');
const labels = { version: 1, entries: { source_1: { group: '供應商', tags: ['冷备份'], updatedAt: now - 1000 } } };
const regionalProbes = { version: 1, observations: [
  { nodeId: 'node-1', region: 'ap-east', observedAt: now - 1000, status: 'alive', latencyMs: 42 },
  { nodeId: 'node-1', region: 'ap-east', observedAt: now - 2000, status: 'unknown', latencyMs: null },
] };
const metadata = { version: 1, sourceLabels: labels, regionalProbes };

test('legacy backup round trips unchanged and optional metadata round trips validated v1 state', () => {
  const legacy = { version: 3, nodes: [], tokens: [], subs: [], settings: {} };
  assert.deepEqual(parseBackup(serializeBackup(legacy)), legacy);
  const full = { ...legacy, metadata };
  assert.deepEqual(parseBackup(serializeBackup(full)), JSON.parse(JSON.stringify({ ...legacy, metadata: validateMetadataBackup(metadata, now) })));
});

test('metadata rejects unknown versions, fields, duplicate probes and invalid values before restore', () => {
  const invalid = [
    { ...metadata, version: 2 },
    { ...metadata, secret: 'forbidden' },
    { ...metadata, sourceLabels: { ...labels, entries: { ...labels.entries, bad: { group: '', tags: ['x'], updatedAt: now, sourceUrl: 'secret' } } } },
    { ...metadata, regionalProbes: { version: 2, observations: [] } },
    { ...metadata, regionalProbes: { version: 1, observations: [regionalProbes.observations[0], regionalProbes.observations[0]] } },
    { ...metadata, regionalProbes: { version: 1, observations: [{ ...regionalProbes.observations[0], observedAt: Date.now() + 86400_000 }] } },
    { ...metadata, regionalProbes: { version: 1, observations: [{ ...regionalProbes.observations[0], password: 'leak' }] } },
  ];
  for (const value of invalid) assert.throws(() => serializeBackup({ version: 3, nodes: [], metadata: value }), /备份元数据/);
  const badInput = JSON.stringify({ version: 3, nodes: [], metadata: { version: 9 } });
  assert.throws(() => parseBackup(badInput), /备份元数据/);
});

test('old metadata backups remain valid while expired regional evidence is pruned on restore', () => {
  const old = { ...metadata, regionalProbes: { version: 1, observations: [{ ...regionalProbes.observations[0], observedAt: now - 8 * 86_400_000 }] } };
  assert.deepEqual(validateMetadataBackup(old, now).regionalProbes.observations, []);
});

test('metadata remains optional and only exposes whitelisted metadata state', () => {
  const full = parseBackup(serializeBackup({ version: 3, nodes: [], metadata }));
  assert.deepEqual(Object.keys(full.metadata), ['version', 'sourceLabels', 'regionalProbes']);
  assert.doesNotMatch(JSON.stringify(full), /token|password|secret|session|audit-log|signed-links/i);
});
