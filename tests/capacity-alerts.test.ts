import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCapacityAction, capacityAlertView, capacityLimits, capacityResources, capacitySuggestions, normalizeCapacityAlertState, refreshCapacityAlerts } from '../src/capacity-alerts.ts';
import { D1UsageGuard, DEFAULT_D1_LIMITS, MAX_D1_LIMITS } from '../src/cloud-runtime.ts';
import type { OperationsPolicy } from '../src/operations-observability.ts';

const policy: OperationsPolicy = { slowMs: 750, warningPercent: 80, criticalPercent: 95 };
const usage = { day: '2026-12-14', rows_read: 3_600_000, rows_written: 40_500 };
const rollup = { version: 1 as const, days: [
  { day: '2026-12-12', requests: 10, rows_read: 2_800_000, rows_written: 35_000 },
  { day: '2026-12-13', requests: 10, rows_read: 3_200_000, rows_written: 39_000 },
  { day: '2026-12-14', requests: 10, rows_read: 3_600_000, rows_written: 40_500 },
] };

test('capacity resources open incidents and retain a bounded daily history', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const first = refreshCapacityAlerts(undefined, capacityResources(usage, policy), now);
  assert.equal(first.incidents.length, 2);
  assert.deepEqual(first.incidents.map(row => row.level), ['warning', 'warning']);
  assert.equal(first.history.length, 2);
  const stable = refreshCapacityAlerts(first, capacityResources(usage, policy), now + 60_000);
  assert.equal(stable.incidents.length, 2);
  assert.equal(stable.incidents[0].openedAt, now);
  assert.equal(stable.history[0].warningCount, 1);
  const clear = refreshCapacityAlerts(stable, capacityResources({ ...usage, rows_read: 10, rows_written: 10 }, policy), now + 120_000);
  assert.equal(clear.incidents.filter(row => row.resolvedAt === null).length, 0);
  assert.equal(clear.incidents.filter(row => row.resolvedAt !== null).length, 2);
});

test('acknowledge, silence and resume enforce incident state and reject stale actions', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const state = refreshCapacityAlerts(undefined, capacityResources(usage, policy), now);
  const id = state.incidents[0].id;
  const acknowledged = applyCapacityAction(state, 'acknowledge', id, undefined, now + 1);
  assert.equal(acknowledged.incidents[0].acknowledgedAt, now + 1);
  assert.throws(() => applyCapacityAction(acknowledged, 'acknowledge', id, undefined, now + 2), /已经确认/);
  const silenced = applyCapacityAction(acknowledged, 'silence', id, 15, now + 2);
  assert.equal(silenced.incidents[0].silencedUntil, now + 15 * 60_000 + 2);
  const resumed = applyCapacityAction(silenced, 'resume', id, undefined, now + 3);
  assert.equal(resumed.incidents[0].silencedUntil, null);
  assert.throws(() => applyCapacityAction(resumed, 'silence', id, 0, now), /时长无效/);
  assert.throws(() => applyCapacityAction(resumed, 'resume', id, undefined, now + 4), /未静默/);
});

test('capacity actions carry a monotonic revision and reject concurrent stale writes', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const opened = capacityAlertView(undefined, usage, rollup, policy, now);
  assert.ok(opened.revision >= opened.state.executionSequence);
  const id = opened.incidents[0].id;
  const acknowledged = applyCapacityAction(opened.state, 'acknowledge', id, undefined, now + 1, opened.revision);
  assert.ok(acknowledged.revision > opened.revision);
  assert.throws(() => applyCapacityAction(acknowledged, 'silence', id, 10, now + 2, opened.revision), /版本冲突/);
  const silenced = applyCapacityAction(acknowledged, 'silence', id, 10, now + 2, acknowledged.revision);
  assert.ok(silenced.revision > acknowledged.revision);
  const restored = normalizeCapacityAlertState(JSON.parse(JSON.stringify(silenced)), now + 3);
  assert.equal(restored.revision, silenced.revision);
  assert.throws(() => applyCapacityAction(restored, 'resume', id, undefined, now + 3, acknowledged.revision), /版本冲突/);
  const resumed = applyCapacityAction(restored, 'resume', id, undefined, now + 3, silenced.revision);
  const elevated = capacityAlertView(resumed, { ...usage, rows_read: 3_900_000 }, rollup, policy, now + 4);
  assert.ok(elevated.revision > resumed.executionSequence);
  assert.throws(() => applyCapacityAction(elevated.state, 'rollback', resumed.executions.at(-1)!.id, undefined,
    now + 5, resumed.revision), /版本冲突/);
});

test('capacity view returns suggestions only after enough observed days and keeps actions separate', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const report = capacityAlertView(undefined, usage, rollup, policy, now);
  assert.equal(report.resources[0].level, 'warning');
  assert.equal(report.incidents.length, 2);
  assert.equal(report.suggestions.every(row => row.observedDays === 3), true);
  assert.equal(report.suggestions.every(row => row.actionable), true);
  assert.equal(report.suggestions[0].recommendedWarningPercent, 95 - 1);
  const normalized = normalizeCapacityAlertState({ version: 1, sequence: 'bad', incidents: [{ id: 'bad' }] });
  assert.deepEqual(normalized.incidents, []);
  assert.equal(normalized.version, 2);
});

test('normalization discards future events but preserves a valid incident silence TTL', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const valid = normalizeCapacityAlertState({ version: 2, sequence: 1, revision: 1, executionSequence: 1,
    incidents: [{ id: 'd1_reads-1', resource: 'd1_reads', level: 'warning', openedAt: now - 1, updatedAt: now,
      lastPercent: 90, acknowledgedAt: null, silencedUntil: now + 15 * 60_000, resolvedAt: null }], history: [],
    executions: [{ id: 'execution-1', at: now, action: 'incident_opened', incidentId: 'd1_reads-1', resource: 'd1_reads', outcome: 'opened' }], targets: [] }, now);
  assert.equal(valid.incidents[0].silencedUntil, now + 15 * 60_000);
  const future = normalizeCapacityAlertState({ version: 2, sequence: 2, revision: 1, executionSequence: 1,
    incidents: [{ id: 'd1_reads-2', resource: 'd1_reads', level: 'warning', openedAt: now + 1, updatedAt: now + 1,
      lastPercent: 90, acknowledgedAt: now + 1, silencedUntil: now + 15 * 60_000, resolvedAt: null }], history: [],
    executions: [{ id: 'execution-1', at: now + 1, action: 'incident_opened', incidentId: 'd1_reads-2', resource: 'd1_reads', outcome: 'opened' }], targets: [] }, now);
  assert.deepEqual(future.incidents, []);
  assert.deepEqual(future.executions, []);
  const futureResolved = normalizeCapacityAlertState({ version: 2, sequence: 3, revision: 1, executionSequence: 1,
    incidents: [{ id: 'd1_reads-3', resource: 'd1_reads', level: 'warning', openedAt: now - 1, updatedAt: now,
      lastPercent: 90, acknowledgedAt: null, silencedUntil: null, resolvedAt: now + 1 }], history: [], executions: [], targets: [] }, now);
  assert.deepEqual(futureResolved.incidents, []);
});

test('active capacity alerts create bounded scale-up recommendations and one durable execution record', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const first = capacityAlertView({ version: 1, sequence: 0, incidents: [], history: [] }, usage, rollup, policy, now);
  assert.equal(first.scaleRecommendations.length, 2);
  assert.equal(first.scaleRecommendations[0].recommendedApplicationLimit, 4_800_000);
  assert.equal(first.scaleRecommendations[1].recommendedApplicationLimit, 54_000);
  assert.ok(first.scaleRecommendations.every(item => item.automaticScaling === false && item.requiresOperatorReview));
  assert.equal(first.executions.filter(item => item.action === 'scale_recommendation').length, 2);
  const repeated = capacityAlertView(JSON.parse(JSON.stringify(first.state)), usage, rollup, policy, now + 60_000);
  assert.equal(repeated.executions.length, first.executions.length);
  assert.deepEqual(repeated.scaleRecommendations, first.scaleRecommendations);
});

test('scale history only affects the target after three days and changed targets are recorded exactly once', () => {
  const start = Date.parse('2026-12-14T12:00:00.000Z');
  const days = rollup.days.map((day, index) => index === 0 ? { ...day, rows_read: 4_500_000 } : day);
  const first = capacityAlertView(undefined, usage, { version: 1, days: days.slice(0, 2) }, policy, start);
  assert.equal(first.scaleRecommendations[0].basis, 'current_usage_only');
  assert.equal(first.scaleRecommendations[0].historicalP90, null);
  assert.equal(first.scaleRecommendations[0].recommendedApplicationLimit, 4_800_000);
  const changed = capacityAlertView(first.state, usage, { version: 1, days }, policy, start + 1);
  const target = changed.scaleRecommendations[0];
  assert.equal(target.historicalP90, 4_500_000);
  assert.equal(target.additionalRowsPerDay, 1_400_000);
  assert.equal(target.recommendedApplicationLimit, 5_400_000);
  assert.equal(changed.executions.length, first.executions.length + 1);
  assert.equal(changed.executions.at(-1)?.recommendedLimit, target.recommendedApplicationLimit);
  const repeated = capacityAlertView(structuredClone(changed.state), usage, { version: 1, days }, policy, start + 2);
  assert.deepEqual(repeated.executions, changed.executions);
});

test('capacity automation records escalation and UTC reset once, including a previously silenced alert', () => {
  const start = Date.parse('2026-12-14T23:59:00.000Z');
  const opened = capacityAlertView(undefined, usage, rollup, policy, start);
  const incident = opened.incidents[0];
  const silenced = applyCapacityAction(opened.state, 'silence', incident.id, 60, start + 1);
  const escalated = capacityAlertView(silenced, { ...usage, rows_read: 3_900_000 }, rollup, policy, start + 2);
  assert.equal(escalated.incidents[0].status, 'open');
  assert.equal(escalated.executions.at(-1)?.action, 'incident_escalated');
  const reset = { day: '2026-12-15', rows_read: 0, rows_written: 0 };
  const restored = capacityAlertView(escalated.state, reset, rollup, policy, start + 60_000);
  assert.deepEqual(restored.scaleRecommendations, []);
  assert.deepEqual(restored.executions.filter(row => row.incidentId === incident.id).map(row => row.action),
    ['incident_opened', 'scale_recommendation', 'silence', 'incident_escalated', 'incident_resolved']);
  assert.deepEqual(capacityAlertView(restored.state, reset, rollup, policy, start + 120_000).executions, restored.executions);
});

test('capacity execution actions survive v1 state migration and restart normalization', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const legacy = refreshCapacityAlerts({ version: 1, sequence: 1, incidents: [{ id: 'd1_reads-1', resource: 'd1_reads',
    level: 'warning', openedAt: now, updatedAt: now, lastPercent: 90, acknowledgedAt: null, silencedUntil: null, resolvedAt: null }], history: [] },
  capacityResources(usage, policy), now);
  const acted = applyCapacityAction(legacy, 'silence', 'd1_reads-1', 10, now + 1);
  const restored = normalizeCapacityAlertState(JSON.parse(JSON.stringify(acted)), now + 2);
  assert.equal(restored.version, 2);
  assert.equal(restored.incidents[0].silencedUntil, now + 10 * 60_000 + 1);
  assert.equal(restored.executions.at(-1)?.action, 'silence');
  assert.equal(restored.executions.at(-1)?.outcome, 'silenced');
});

test('only the latest disposition can be undone, preserving prior acknowledgement and absolute silence expiry', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const opened = capacityAlertView(undefined, usage, rollup, policy, now);
  const id = opened.incidents[0].id;
  const acknowledged = applyCapacityAction(opened.state, 'acknowledge', id, undefined, now + 1);
  const ackId = acknowledged.executions.at(-1)!.id;
  assert.equal(applyCapacityAction(acknowledged, 'rollback', ackId, undefined, now + 2).incidents[0].acknowledgedAt, null);
  const muted = applyCapacityAction(acknowledged, 'silence', id, 10, now + 2);
  const muteId = muted.executions.at(-1)!.id;
  assert.throws(() => applyCapacityAction(muted, 'rollback', ackId, undefined, now + 3), /已失效/);
  const restored = applyCapacityAction(structuredClone(muted), 'rollback', muteId, undefined, now + 3);
  assert.equal(restored.incidents[0].acknowledgedAt, now + 1);
  assert.equal(restored.incidents[0].silencedUntil, null);
  assert.throws(() => applyCapacityAction(restored, 'rollback', muteId, undefined, now + 4), /已失效/);
  const resumed = applyCapacityAction(muted, 'resume', id, undefined, now + 1000);
  const resumeId = resumed.executions.at(-1)!.id;
  const undone = applyCapacityAction(resumed, 'rollback', resumeId, undefined, now + 120_000);
  assert.equal(undone.incidents[0].silencedUntil, now + 600_002);
  assert.throws(() => applyCapacityAction(resumed, 'rollback', resumeId, undefined, now + 600_002), /已失效/);
  const escalated = capacityAlertView(muted, { ...usage, rows_read: 3_900_000 }, rollup, policy, now + 1000);
  assert.throws(() => applyCapacityAction(escalated.state, 'rollback', muteId, undefined, now + 2000), /已失效/);
});

test('scale guard applies only the most recent capped recommendation, restores each target independently and blocks replay', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const original = capacityAlertView(undefined, usage, rollup, policy, now);
  const increased = capacityAlertView(original.state, { ...usage, rows_read: 4_300_000, rows_written: 80_000 }, rollup, policy, now + 1);
  const [reads, writes] = increased.scaleRecommendations;
  assert.equal(reads.applicableLimit, MAX_D1_LIMITS.rows_read);
  assert.equal(writes.applicableLimit, MAX_D1_LIMITS.rows_written);
  assert.throws(() => applyCapacityAction(increased.state, 'apply_scale', original.scaleRecommendations[0].executionId,
    reads.applicableLimit, now + 2), /失效/);
  assert.throws(() => applyCapacityAction(increased.state, 'apply_scale', reads.executionId, reads.recommendedApplicationLimit, now + 2), /目标无效/);
  let state = increased.state;
  const guard = new D1UsageGuard({ ...usage, rows_read: 4_100_000, rows_written: 50_000 }, () => now, () => capacityLimits(state));
  assert.throws(() => guard.check(false), /FREE_D1_BUDGET/);
  state = applyCapacityAction(state, 'apply_scale', reads.executionId, reads.applicableLimit, now + 2);
  assert.doesNotThrow(() => guard.check(false));
  assert.throws(() => guard.check(true), /FREE_D1_BUDGET/);
  state = applyCapacityAction(state, 'apply_scale', writes.executionId, writes.applicableLimit, now + 3);
  assert.doesNotThrow(() => guard.check(true));
  const [readTarget, writeTarget] = state.targets;
  assert.throws(() => applyCapacityAction(state, 'apply_scale', reads.executionId, reads.applicableLimit, now + 4), /失效/);
  const corrupted = structuredClone(state);
  corrupted.targets[0].limit++;
  assert.equal(capacityLimits(normalizeCapacityAlertState(corrupted, now + 4)).rows_read, DEFAULT_D1_LIMITS.rows_read);
  state = applyCapacityAction(state, 'rollback', writeTarget.executionId, undefined, now + 4);
  assert.throws(() => guard.check(true), /FREE_D1_BUDGET/);
  assert.doesNotThrow(() => guard.check(false));
  assert.throws(() => applyCapacityAction(state, 'rollback', writeTarget.executionId, undefined, now + 5), /失效/);
  state = applyCapacityAction(state, 'rollback', readTarget.executionId, undefined, now + 5);
  assert.throws(() => guard.check(false), /FREE_D1_BUDGET/);
  assert.deepEqual(capacityLimits(state), DEFAULT_D1_LIMITS);
  assert.throws(() => applyCapacityAction(state, 'apply_scale', reads.executionId, reads.applicableLimit, now + 6), /失效/);
});

test('active scale can outlive its incident and execution history without losing its rollback target', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const initial = capacityAlertView(undefined, usage, rollup, policy, now);
  const recommendation = initial.scaleRecommendations[1];
  let state = applyCapacityAction(initial.state, 'apply_scale', recommendation.executionId, recommendation.applicableLimit, now + 1);
  const id = state.targets[0].executionId;
  state = capacityAlertView(state, usage, rollup, policy, now + 2).state;
  assert.equal(state.incidents.find(row => row.resource === 'd1_writes')?.resolvedAt, now + 2);
  for (let index = 0; index < 260; index++) state = applyCapacityAction(state, 'silence', initial.incidents[0].id, 5, now + 3 + index);
  state = normalizeCapacityAlertState(JSON.parse(JSON.stringify(state)), now + 300);
  assert.equal(state.executions.length, 256);
  assert.equal(state.executions.some(row => row.id === id), false);
  assert.equal(capacityLimits(state).rows_written, 54_000);
  const rollback = applyCapacityAction(state, 'rollback', id, undefined, now + 301);
  assert.deepEqual(capacityLimits(rollback), DEFAULT_D1_LIMITS);
  assert.equal(rollback.executions.at(-1)?.sourceExecutionId, id);
  assert.equal(rollback.executions.at(-1)?.toLimit, 45_000);
});

test('capacity suggestions stay provisional and respect bounded policy thresholds', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const short = capacitySuggestions({ version: 1, days: rollup.days.slice(0, 2) }, policy, now);
  assert.equal(short.every(row => row.recommendedWarningPercent === null && row.recommendedCriticalPercent === null && !row.actionable), true);

  const capped = capacitySuggestions(rollup, { ...policy, criticalPercent: 100 }, now);
  assert.equal(capped[0].recommendedWarningPercent, 95);
  assert.equal(capped[0].recommendedCriticalPercent, 100);

  const criticalOnly = capacitySuggestions({ version: 1, days: rollup.days.map(day => ({ ...day, rows_read: 3_200_000, rows_written: 36_000 })) },
    { ...policy, warningPercent: 85, criticalPercent: 90 }, now);
  assert.equal(criticalOnly[0].recommendedWarningPercent, 85);
  assert.equal(criticalOnly[0].recommendedCriticalPercent, 95);
  assert.equal(criticalOnly[0].actionable, true);
});
