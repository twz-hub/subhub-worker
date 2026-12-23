import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSourceSla, validateSourceSlaPolicy } from '../src/source-sla';
import { applyNodeTagRules, validateNodeTagPolicy } from '../src/node-tag-rules';
import { buildNodeExportManifest, diffNodeExportManifests, pageExportManifest } from '../src/export-incremental';
import { auditAlertPolicyDefaults, evaluateAuditAlerts } from '../src/audit-alerts';
import { compareConfigSnapshots } from '../src/config-snapshot-diff';
import { normalizeDistributionOrderPolicy } from '../src/distribution-order';
import { normalizeSmartGroupsPolicy } from '../src/smart-groups';
import { normalizeRetentionPolicy } from '../src/retention-policy';
import { normalizeExportTemplatePolicy } from '../src/export-templates';

const policies = () => ({ distributionOrder: normalizeDistributionOrderPolicy({ version: 1, enabled: false, nodeAffinities: {} }),
  smartGroups: normalizeSmartGroupsPolicy({ version: 1, enabled: false, dimension: 'country' }), retention: normalizeRetentionPolicy(),
  exportTemplate: normalizeExportTemplatePolicy(null) });

test('SLA evaluator contains malformed history and never reflects source metadata', () => {
  const now = Date.now();
  for (const observation of [null, 1, 'PRIVATE', [], { attempts: Number.MAX_SAFE_INTEGER, successes: -1, lastSyncAt: now + 1 }]) {
    const report = evaluateSourceSla([{ id: '__proto__', observation, enabled: true }], undefined, now);
    assert.equal(report.sources[0].sourceId, '__proto__');
    assert.ok(['unknown', 'within_sla', 'breached'].includes(report.sources[0].status));
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|password|url|endpoint/);
  }
  assert.throws(() => validateSourceSlaPolicy({ version: 1, staleAfterMs: Infinity, minimumAttempts: 5, maximumFailureRate: 0.5 }));
});

test('tag rules reject markup and preserve credentials, endpoints and user grouping', () => {
  const node: any = { id: 'node-1', name: '<script>alert(1)</script>', detail: { password: 'PRIVATE' }, server: 'hidden.invalid',
    type: 'vless', country: 'US', status: 'alive', latency_ms: 10, pinned: false, source: 'manual', node_group: 'mine' };
  for (const tag of ['<script>', 'private.invalid', 'javascript:', 'x'.repeat(33)]) {
    assert.throws(() => validateNodeTagPolicy({ version: 1, enabled: true, rules: [{ id: 'r', tag, match: { country: 'US' } }] }));
  }
  const policy = validateNodeTagPolicy({ version: 1, enabled: true, rules: [{ id: 'fast', tag: 'fast', match: { country: 'US' } }] });
  const result = applyNodeTagRules([node], policy)[0];
  assert.deepEqual(result.rule_tags, ['fast']);
  assert.equal(result.node_group, 'mine');
  assert.deepEqual(result.detail, { password: 'PRIVATE' });
});

test('incremental manifest rejects oversized or deeply nested node fields without exposing secrets', async () => {
  const node: any = { id: 'node-a', detail: { password: 'PRIVATE', server: 'hidden.invalid' }, type: 'vless' };
  let deep = node.detail;
  for (let index = 0; index < 20; index++) deep = deep.next = {};
  await assert.rejects(buildNodeExportManifest([node], 'clash'), /导出增量清单无效/);
  await assert.rejects(buildNodeExportManifest([{ id: 'node-a', detail: 'x'.repeat(70_000) }], 'clash'), /导出增量清单无效/);
  const baseline = await buildNodeExportManifest([{ id: 'node-a', type: 'vless', name: 'redacted' }], 'clash');
  const altered = await buildNodeExportManifest([{ id: 'node-a', type: 'vless', name: 'secret marker' }], 'clash');
  assert.equal(diffNodeExportManifests(baseline, altered).updated[0], 'node-a');
  assert.doesNotMatch(JSON.stringify(pageExportManifest(altered)), /secret marker|PRIVATE|hidden.invalid/);
});

test('audit and config comparisons discard arbitrary payload and reject secret policy extensions', () => {
  const now = Date.now(), policy = { ...auditAlertPolicyDefaults(), enabled: true };
  const state = { version: 1, sequence: 3, entries: [{ id: 1, at: new Date(now).toISOString(), action: 'POST /api/nodes/delete',
    status: 500, outcome: 'failed', identity: 'PRIVATE', body: 'SECRET' }] };
  const alerts = evaluateAuditAlerts(state, policy, undefined, now);
  assert.doesNotMatch(JSON.stringify(alerts), /PRIVATE|SECRET|identity|body/);
  const before = policies(), after = structuredClone(before);
  (after.exportTemplate as any).secret = 'PRIVATE';
  assert.throws(() => compareConfigSnapshots(before, after));
  assert.doesNotMatch(JSON.stringify(compareConfigSnapshots(before, policies())), /PRIVATE|SECRET|password|token/);
});
