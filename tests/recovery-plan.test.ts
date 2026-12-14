import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceRecoveryDrill, buildRecoveryPlan, confirmRecoveryDrill, createRecoveryDrill,
  getRecoveryDrill } from '../src/recovery-plan.ts';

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

test('recovery drill requires confirmation and advances one persisted synthetic step at a time', async () => {
  const entries = new Map<string, unknown>();
  const store = { async get<T>(key: string) { return entries.get(key) as T | undefined; },
    async put(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) entries.set(key, value); } };
  const dryRun = await createRecoveryDrill(store, { version: 1, checks: ['backup_integrity'] }, 100);
  assert.equal(dryRun.phase, 'awaiting_confirmation');
  assert.equal(dryRun.plan.mutationsPerformed, false);
  await assert.rejects(advanceRecoveryDrill(store, dryRun.id), /恢复演练尚未确认或已结束/);
  await assert.rejects(confirmRecoveryDrill(store, dryRun.id, false), /恢复演练确认无效/);
  const ready = await confirmRecoveryDrill(store, dryRun.id, true, 101);
  assert.equal(ready.phase, 'ready');
  const first = await advanceRecoveryDrill(store, dryRun.id, 102);
  assert.equal(first.phase, 'running');
  assert.equal(first.nextStep, 1);
  assert.deepEqual(first.completedSteps, ['archive_authentication']);
  assert.equal(first.startedAt, 102);
  assert.equal((await getRecoveryDrill(store, dryRun.id))?.nextStep, 1);
  const second = await advanceRecoveryDrill(store, dryRun.id, 103);
  assert.equal(second.phase, 'completed');
  assert.deepEqual(second.completedSteps, ['archive_authentication', 'backup_integrity']);
  await assert.rejects(advanceRecoveryDrill(store, dryRun.id), /恢复演练尚未确认或已结束/);
});

test('failed recovery step stops execution and records the modeled rollback point', async () => {
  const entries = new Map<string, unknown>();
  const store = { async get<T>(key: string) { return entries.get(key) as T | undefined; },
    async put(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) entries.set(key, value); } };
  const dryRun = await createRecoveryDrill(store, { version: 1, checks: ['account_retention'], failAt: 'business_restore' });
  await confirmRecoveryDrill(store, dryRun.id, true);
  for (let index = 0; index < 3; index++) await advanceRecoveryDrill(store, dryRun.id);
  const failed = await advanceRecoveryDrill(store, dryRun.id);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.rollbackPoint, 'restore_transaction');
  assert.equal(failed.errorCode, 'STEP_FAILED');
  assert.equal(failed.activeStep, 'business_restore');
  await assert.rejects(advanceRecoveryDrill(store, dryRun.id), /恢复演练尚未确认或已结束/);
});
