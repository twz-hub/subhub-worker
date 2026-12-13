import assert from 'node:assert/strict';
import test from 'node:test';
import { compareConfigSnapshots, CONFIG_SNAPSHOT_DIFF_LIMITS } from '../src/config-snapshot-diff';
import { normalizeDistributionOrderPolicy } from '../src/distribution-order';
import { normalizeSmartGroupsPolicy } from '../src/smart-groups';
import { normalizeRetentionPolicy } from '../src/retention-policy';
import { normalizeExportTemplatePolicy } from '../src/export-templates';

const snapshot = () => ({ distributionOrder: normalizeDistributionOrderPolicy({ version: 1, enabled: false, nodeAffinities: {} }),
  smartGroups: normalizeSmartGroupsPolicy({ version: 1, enabled: false, dimension: 'country' }),
  retention: normalizeRetentionPolicy({ mode: 'standard' }),
  exportTemplate: normalizeExportTemplatePolicy({ version: 1, enabled: false, target: 'clash', includeCountries: [], includeProtocols: [], namePrefix: '' }) });

test('snapshot comparison reports only fixed policy paths and version metadata', () => {
  const before = snapshot(), after = structuredClone(before);
  after.exportTemplate = { ...after.exportTemplate, enabled: true, namePrefix: 'private marker' };
  const result = compareConfigSnapshots({ revision: 3, at: 1_800_000_000_000, policies: before },
    { revision: 5, at: 1_800_000_000_100, policies: after });
  assert.deepEqual(result.changedPolicies, ['exportTemplate']);
  assert.deepEqual(result.unchangedPolicies, ['distributionOrder', 'smartGroups', 'retention']);
  assert.equal(result.fromRevision, 3);
  assert.equal(result.toRevision, 5);
  assert.equal(JSON.stringify(result).includes('private marker'), false);
  assert.deepEqual(compareConfigSnapshots(before, structuredClone(before)).summary,
    { changedCount: 0, unchangedCount: 4, identical: true });
});

test('comparison canonicalizes object key ordering and detects only changed policy families', () => {
  const before = snapshot(), reordered = { ...before, smartGroups: { ...before.smartGroups } };
  assert.deepEqual(compareConfigSnapshots(before, reordered).changedPolicies, []);
  const after = structuredClone(before);
  after.retention = { mode: 'compact' };
  after.smartGroups = { ...after.smartGroups, enabled: true } as typeof after.smartGroups;
  assert.deepEqual(compareConfigSnapshots(before, after).changedPolicies, ['smartGroups', 'retention']);
});

test('invalid, oversized, version-mismatched and extra-field snapshots fail closed', () => {
  const base = snapshot();
  for (const value of [null, [], { ...base, unexpected: true }, { revision: 1, policies: base },
    { revision: -1, at: 10, policies: base }, { revision: 1, at: 10, policies: { ...base, token: 'secret' } },
    { ...base, exportTemplate: { ...base.exportTemplate, version: 2 } },
    { ...base, retention: { mode: 'compact', secret: 'value' } },
    { ...base, padding: 'x'.repeat(CONFIG_SNAPSHOT_DIFF_LIMITS.bytesPerSnapshot) }]) {
    assert.throws(() => compareConfigSnapshots(value, base), /配置快照比较输入无效|无效/);
  }
});
