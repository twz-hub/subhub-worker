import { PublicError } from './util';

export interface RecoveryDrillStore {
  get<T>(key: string): Promise<T | undefined>;
  put(values: Record<string, unknown>): Promise<void>;
  delete?(keys: string[]): Promise<unknown>;
}

export interface RecoveryDrillState {
  id: string;
  requestId: string | null;
  phase: 'awaiting_confirmation' | 'ready' | 'running' | 'completed' | 'failed';
  plan: ReturnType<typeof buildRecoveryPlan>;
  nextStep: number;
  completedSteps: string[];
  activeStep: string | null;
  startedAt: number | null;
  updatedAt: number;
  rollbackPoint: string | null;
  errorCode: string | null;
}

const drillKey = (id: string) => `recovery-drill:${id}`;
const drillRequestKey = (id: string) => `recovery-drill:request:${id}`;
const drillIndexKey = 'recovery-drill:index';
const drillId = () => crypto.randomUUID();
const DRILL_HISTORY_LIMIT = 16;

export async function createRecoveryDrill(store: RecoveryDrillStore, input: unknown, requestIdOrNow?: unknown, now = Date.now()) {
  const plan = buildRecoveryPlan(input);
  if (requestIdOrNow !== undefined && typeof requestIdOrNow !== 'string' && typeof requestIdOrNow !== 'number') {
    throw new PublicError('恢复演练请求编号无效');
  }
  const requestId = typeof requestIdOrNow === 'string' ? requestIdOrNow : undefined;
  if (typeof requestIdOrNow === 'number') now = requestIdOrNow;
  if (requestId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) {
    throw new PublicError('恢复演练请求编号无效');
  }
  if (typeof requestId === 'string') {
    const existingId = await store.get<string>(drillRequestKey(requestId));
    if (existingId) {
      const existing = await store.get<RecoveryDrillState>(drillKey(existingId));
      if (existing && JSON.stringify(existing.plan) === JSON.stringify(plan)) return existing;
      if (existing) throw new PublicError('恢复演练请求编号已用于其他计划');
    }
  }
  const state: RecoveryDrillState = { id: drillId(), requestId: typeof requestId === 'string' ? requestId : null, phase: 'awaiting_confirmation',
    plan, nextStep: 0, completedSteps: [], activeStep: null, startedAt: null, updatedAt: now,
    rollbackPoint: null, errorCode: null };
  const previous = await store.get<string[]>(drillIndexKey) ?? [];
  const ids = [...previous.filter(value => value !== state.id), state.id].slice(-DRILL_HISTORY_LIMIT);
  const removed = previous.filter(value => !ids.includes(value));
  if (removed.length && store.delete) {
    const keys = removed.map(drillKey);
    for (const removedId of removed) {
      const old = await store.get<RecoveryDrillState>(drillKey(removedId));
      if (old?.requestId) keys.push(drillRequestKey(old.requestId));
    }
    await store.delete(keys);
  }
  await store.put({ [drillIndexKey]: ids, [drillKey(state.id)]: state,
    ...(state.requestId ? { [drillRequestKey(state.requestId)]: state.id } : {}) });
  return state;
}

export async function getRecoveryDrill(store: RecoveryDrillStore, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new PublicError('恢复演练编号无效');
  return await store.get<RecoveryDrillState>(drillKey(id)) ?? null;
}

export async function confirmRecoveryDrill(store: RecoveryDrillStore, id: string, confirmed: unknown, now = Date.now()) {
  const state = await getRecoveryDrill(store, id);
  if (!state) throw new PublicError('恢复演练不存在');
  if (confirmed !== true || state.phase !== 'awaiting_confirmation') throw new PublicError('恢复演练确认无效');
  const next = { ...state, phase: 'ready' as const, updatedAt: now };
  await store.put({ [drillKey(id)]: next });
  return next;
}

export async function advanceRecoveryDrill(store: RecoveryDrillStore, id: string, now = Date.now()) {
  const state = await getRecoveryDrill(store, id);
  if (!state) throw new PublicError('恢复演练不存在');
  if (state.phase !== 'ready' && state.phase !== 'running') throw new PublicError('恢复演练尚未确认或已结束');
  const steps = state.plan.steps;
  const step = steps[state.nextStep];
  if (!step) throw new PublicError('恢复演练步骤状态无效');
  const startedAt = state.startedAt ?? now;
  try {
    await runSyntheticRecoveryStep(step.id, state.plan.failure?.atStepId === step.id);
    const nextStep = state.nextStep + 1;
    const complete = nextStep === steps.length;
    const next: RecoveryDrillState = { ...state, phase: complete ? 'completed' : 'running',
      nextStep, completedSteps: [...state.completedSteps, step.id], activeStep: null,
      startedAt, updatedAt: now, errorCode: null };
    await store.put({ [drillKey(id)]: next });
    return next;
  } catch {
    const next: RecoveryDrillState = { ...state, phase: 'failed', activeStep: step.id, startedAt, updatedAt: now,
      rollbackPoint: step.failureRollbackPoint === 'restore_transaction' ? 'restore_transaction' :
        step.failureRollbackPoint === 'before_synthetic_restore' ? 'before_synthetic_restore' : null,
      errorCode: 'STEP_FAILED' };
    await store.put({ [drillKey(id)]: next });
    return next;
  }
}

async function runSyntheticRecoveryStep(stepId: string, simulateFailure: boolean): Promise<void> {
  if (!['archive_authentication', 'backup_integrity', 'target_checkpoint', 'business_restore',
    'account_retention', 'transaction_rollback'].includes(stepId)) throw new PublicError('恢复演练步骤状态无效');
  if (simulateFailure) throw new Error('SYNTHETIC_STEP_FAILURE');
}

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
