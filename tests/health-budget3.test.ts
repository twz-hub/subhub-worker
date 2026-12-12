import assert from 'node:assert/strict';
import test from 'node:test';
import { healthBudgetReport } from '../src/health-budget-report.ts';

test('budget report is bounded, conservative and exposes daily headroom', () => {
  const report = healthBudgetReport(3000, 60, 3);
  assert.equal(report.batchesPerRound, 1000);
  assert.equal(report.roundsPerDay, 24);
  assert.equal(report.estimatedRowsPerRound, 41016);
  assert.equal(report.estimatedRowsPerDay, 984384);
  assert.equal(report.withinAllowance, false);
  assert.equal(report.headroomRows, 0);
});

test('invalid values fail safe to bounded minimums and zero inventory is free', () => {
  assert.deepEqual(healthBudgetReport(0, 0), { nodeCount: 0, intervalMinutes: 0, batchesPerRound: 0,
    roundsPerDay: 0, estimatedRowsPerRound: 0, estimatedRowsPerDay: 0, dailyAllowance: 20_000,
    headroomRows: 20_000, withinAllowance: true });
  assert.equal(healthBudgetReport(99_999, -4, 99).nodeCount, 5000);
  assert.equal(healthBudgetReport(99_999, -4, 99).batchesPerRound, 1667);
  assert.equal(healthBudgetReport(100, 0).estimatedRowsPerDay, 0);
  assert.equal(healthBudgetReport(100, 3000).roundsPerDay, 1);
  assert.equal(healthBudgetReport(100, Infinity).intervalMinutes, 0);
});
