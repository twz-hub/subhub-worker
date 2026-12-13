import { PublicError } from './util';

const checkOrder = ['archive_authentication', 'backup_integrity', 'business_restore',
  'account_retention', 'transaction_rollback'] as const;
type RecoveryCheck = typeof checkOrder[number];
const dependencies: Record<RecoveryCheck, RecoveryCheck[]> = {
  archive_authentication: [],
  backup_integrity: ['archive_authentication'],
  business_restore: ['backup_integrity'],
  account_retention: ['business_restore'],
  transaction_rollback: ['business_restore'],
};
const checkpointId = 'target_checkpoint';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function buildRecoveryPlan(input: unknown) {
  const invalid = () => new PublicError('恢复演练计划参数无效');
  if (!isRecord(input) || Object.keys(input).some(key => !['version', 'checks', 'failAt'].includes(key)) ||
      input.version !== 1) throw invalid();
  let requested: RecoveryCheck[];
  if (input.checks === undefined) requested = [...checkOrder];
  else {
    if (!Array.isArray(input.checks) || input.checks.length < 1 || input.checks.length > checkOrder.length ||
        input.checks.some(check => typeof check !== 'string' || !checkOrder.includes(check as RecoveryCheck)) ||
        new Set(input.checks).size !== input.checks.length) throw invalid();
    requested = input.checks as RecoveryCheck[];
  }
  const selected = new Set<RecoveryCheck>();
  const include = (check: RecoveryCheck) => {
    for (const dependency of dependencies[check]) include(dependency);
    selected.add(check);
  };
  for (const check of requested) include(check);
  const orderedChecks = checkOrder.filter(check => selected.has(check));
  if (input.failAt !== undefined && (typeof input.failAt !== 'string' || !orderedChecks.includes(input.failAt as RecoveryCheck))) throw invalid();
  const failAt = input.failAt as RecoveryCheck | undefined;
  const includesRestore = selected.has('business_restore');
  const planSteps: Array<{ id: string; dependsOn: string[]; operation: string; failureRollbackPoint: string }> = orderedChecks.map(check => ({ id: check, dependsOn: dependencies[check].filter(item => selected.has(item)),
    operation: check === 'business_restore' ? 'restore_synthetic_target' : 'verify',
    failureRollbackPoint: check === 'business_restore' ? 'restore_transaction' :
      ['account_retention', 'transaction_rollback'].includes(check) ? 'before_synthetic_restore' : 'none' }));
  if (includesRestore) {
    const restoreIndex = planSteps.findIndex(step => step.id === 'business_restore');
    planSteps.splice(restoreIndex, 0, { id: checkpointId, dependsOn: ['backup_integrity'],
      operation: 'capture_synthetic_target_checkpoint', failureRollbackPoint: 'none' });
    planSteps.find(step => step.id === 'business_restore')!.dependsOn.push(checkpointId);
  }
  const failIndex = failAt ? planSteps.findIndex(step => step.id === failAt) : -1;
  return { version: 1, dryRun: true, scope: 'synthetic_isolated_memory_sqlite',
    steps: planSteps.map((step, index) => ({ ...step,
      status: failIndex >= 0 && index > failIndex ? 'not_reached' : 'planned',
      order: index + 1 })),
    checkpoints: includesRestore ? [{ id: 'before_synthetic_restore', afterStep: checkpointId,
      protects: 'synthetic_target_business_inventory' }] : [],
    failure: failAt ? { atStepId: failAt, stopAfterStep: true,
      rollbackPoint: planSteps[failIndex].failureRollbackPoint } : null,
    mutationsPerformed: false, externalAccess: false };
}
