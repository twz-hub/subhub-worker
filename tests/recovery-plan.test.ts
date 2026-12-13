import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRecoveryPlan } from '../src/recovery-plan.ts';

test('recovery plan orders all synthetic checks with dependencies and a pre-restore checkpoint', () => {
  const plan = buildRecoveryPlan({ version: 1 });
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.steps.map(step => step.id), [
    'archive_authentication', 'backup_integrity', 'target_checkpoint', 'business_restore', 'account_retention', 'transaction_rollback',
  ]);
  assert.deepEqual(plan.steps.map(step => step.order), [1, 2, 3, 4, 5, 6]);
  assert.ok(plan.steps.every(step => step.status === 'planned'));
  for (const [index, step] of plan.steps.entries()) {
    for (const dependency of step.dependsOn) {
      assert.ok(plan.steps.slice(0, index).some(previous => previous.id === dependency));
    }
  }
  assert.deepEqual(plan.steps[3].dependsOn, ['backup_integrity', 'target_checkpoint']);
  assert.deepEqual(plan.checkpoints, [{ id: 'before_synthetic_restore', afterStep: 'target_checkpoint',
    protects: 'synthetic_target_business_inventory' }]);
  assert.equal(plan.steps[3].failureRollbackPoint, 'restore_transaction');
  assert.equal(plan.steps[4].failureRollbackPoint, 'before_synthetic_restore');
  assert.equal(plan.failure, null);
  assert.equal(plan.mutationsPerformed, false);
  assert.equal(plan.externalAccess, false);
});

test('every modeled failure stops all subsequent steps including the synthetic checkpoint', () => {
  for (const [failAt, reachedSteps, rollbackPoint] of [
    ['archive_authentication', 1, 'none'], ['backup_integrity', 2, 'none'],
    ['business_restore', 4, 'restore_transaction'], ['account_retention', 5, 'before_synthetic_restore'],
    ['transaction_rollback', 6, 'before_synthetic_restore'],
  ] as const) {
    const plan = buildRecoveryPlan({ version: 1, checks: ['transaction_rollback', 'account_retention'], failAt });
    assert.deepEqual(plan.failure, { atStepId: failAt, stopAfterStep: true, rollbackPoint });
    assert.equal(plan.steps[reachedSteps - 1].id, failAt);
    assert.equal(plan.steps[reachedSteps - 1].failureRollbackPoint, rollbackPoint);
    assert.deepEqual(plan.steps.map(step => step.status), [
      ...Array(reachedSteps).fill('planned'), ...Array(6 - reachedSteps).fill('not_reached'),
    ]);
  }
});

test('requested checks add prerequisites and omit unrelated checks', () => {
  const plan = buildRecoveryPlan({ version: 1, checks: ['account_retention'], failAt: 'account_retention' });
  assert.deepEqual(plan.steps.map(step => step.id), [
    'archive_authentication', 'backup_integrity', 'target_checkpoint', 'business_restore', 'account_retention',
  ]);
  assert.equal(plan.steps[4].status, 'planned');
  assert.equal(plan.failure?.rollbackPoint, 'before_synthetic_restore');
  assert.deepEqual(plan.failure, { atStepId: 'account_retention', stopAfterStep: true,
    rollbackPoint: 'before_synthetic_restore' });
  assert.equal(plan.checkpoints.length, 1);
});

test('pre-restore failure requires no rollback checkpoint', () => {
  const plan = buildRecoveryPlan({ version: 1, checks: ['backup_integrity'], failAt: 'backup_integrity' });
  assert.deepEqual(plan.steps.map(step => [step.id, step.status]), [
    ['archive_authentication', 'planned'], ['backup_integrity', 'planned'],
  ]);
  assert.deepEqual(plan.checkpoints, []);
  assert.deepEqual(plan.failure, { atStepId: 'backup_integrity', stopAfterStep: true, rollbackPoint: 'none' });
});

test('recovery plan rejects ambiguous or unbounded requests with a fixed error', () => {
  for (const input of [null, {}, { version: 2 }, { version: 1, extra: 'PRIVATE' },
    { version: 1, checks: [] }, { version: 1, checks: ['account_retention', 'account_retention'] },
    { version: 1, checks: ['restore'] }, { version: 1, checks: ['backup_integrity'], failAt: 'transaction_rollback' },
    { version: 1, checks: 'business_restore' }, { version: 1, checks: ['target_checkpoint'] },
    { version: 1, failAt: 'target_checkpoint' }]) {
    assert.throws(() => buildRecoveryPlan(input), /^PublicError: 恢复演练计划参数无效$/);
  }
  assert.doesNotMatch(JSON.stringify(buildRecoveryPlan({ version: 1 })), /PRIVATE|password|provider\.example/);
});
