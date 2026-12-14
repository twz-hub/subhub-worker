import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCapacityAction, capacityAlertView, capacityResources, capacitySuggestions, normalizeCapacityAlertState, refreshCapacityAlerts } from '../src/capacity-alerts.ts';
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
  assert.throws(() => applyCapacityAction(resumed, 'resume', id, undefined, now), /未静默/);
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
