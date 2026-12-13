import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeHealthAlertRules } from '../src/health-alerts';
import { buildCrossDomainAudit } from '../src/cross-domain-audit';
import { buildHealthTrends } from '../src/health-trends';

const nowMs = Date.parse('2026-12-13T12:00:00Z');
const emptyBackup = { retained: 0, created: null };
const emptyRules = normalizeHealthAlertRules();
const trend = (rows: Array<{ id: string; history: string }>) => buildHealthTrends(rows, 1, nowMs).nodes;
const run = (overrides: Record<string, unknown> = {}) => buildCrossDomainAudit({ nowMs, subscriptions: [], nodes: [],
  backup: emptyBackup, alertRules: emptyRules, alertNodes: [], ...overrides } as any);

test('cross-domain audit reports aligned inventory as actionable read-only scope without findings beyond backup', () => {
  const result = run({ subscriptions: [{ id: 'source-a', enabled: false, node_ids: '["node-a"]' }],
    nodes: [{ id: 'node-a', last_check: '2026-12-13 19:59:59' }], backup: { retained: 1, created: '2026-12-13 19:00:00' },
    alertRules: normalizeHealthAlertRules({ enabled: true, rules: [{ id: 'rule', metric: 'success-rate-below', threshold: 50,
      minSamples: 10, suppressSeconds: 60 }] }) });
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.counts, { subscriptions: 1, nodes: 1, freshNodes: 1, retainedBackups: 1,
    alertRules: 1, alertNodes: 0, unsampledNodes: 1 });
});

test('cross-domain audit deduplicates each missing subscription reference and correlates SLA, pool, backup and alerts', () => {
  const result = run({ subscriptions: [
    { id: 'source-a', enabled: true, observation: { attempts: 5, successes: 0 }, node_ids: '["gone","gone"]' },
    { id: 'source-b', enabled: true, observation: { attempts: 5, successes: 5, lastSyncAt: nowMs - 1 }, node_ids: '[]' },
  ], nodes: [{ id: 'node-a', last_check: '2026-12-13 20:00:00' }, { id: 'node-b', last_check: null }],
  backup: { retained: 1, created: '2026-12-05 12:00:00' },
  alertRules: normalizeHealthAlertRules({ enabled: true,
    rules: [{ id: 'rule', metric: 'success-rate-below', threshold: 50, minSamples: 10, suppressSeconds: 60 }] }),
    alertNodes: trend([{ id: 'node-a', history: JSON.stringify(Array.from({ length: 6 }, (_, offset) => ({
    t: new Date(nowMs - offset * 60_000).toISOString(), ok: true, ms: 10,
  }))) }]) });
  assert.deepEqual(Object.fromEntries(result.findings.map(row => [row.code, row.count])), {
    SUBSCRIPTION_NODE_REFERENCE_MISSING: 1, NODE_WITHOUT_SUBSCRIPTION: 2, NODE_POOL_CHECK_STALE: 1,
    SLA_BREACH_WITHOUT_FRESH_POOL: 1, SLA_SUCCESS_WITHOUT_POOL_NODES: 1, SLA_SUCCESS_AFTER_BACKUP: 1,
    BACKUP_STALE: 1, ALERT_EVIDENCE_GAP: 1,
  });
  assert.ok(result.findings.every(row => !JSON.stringify(row).includes('source-a')));
  assert.ok(result.findings.every(row => row.suggestion.method === 'GET' || row.suggestion.body.version === 1));
});

test('cross-domain audit includes time boundaries and rejects malformed references and inventory overflow', () => {
  assert.equal(run({ nodes: [{ id: 'fresh', last_check: '2026-12-12 20:00:00' }] }).findings
    .some(row => row.code === 'NODE_POOL_CHECK_STALE'), false);
  assert.ok(run({ backup: { retained: 1, created: '2026-12-06 12:00:00' } }).findings
    .some(row => row.code === 'BACKUP_STALE'));
  assert.throws(() => run({ subscriptions: [{ id: 'bad', enabled: false, node_ids: '{' }] }), /订阅节点引用损坏/);
  assert.throws(() => run({ nodes: Array.from({ length: 5001 }, (_, index) => ({ id: String(index), last_check: null })) }), /超出库存上限/);
});

test('cross-domain audit treats invalid backup timestamps as unknown rather than missing', () => {
  const result = run({ backup: { retained: 2, created: 'invalid-time' } });
  assert.ok(result.findings.some(row => row.code === 'BACKUP_TIME_INVALID'));
  assert.equal(result.findings.some(row => row.code === 'BACKUP_NOT_FOUND'), false);
});
