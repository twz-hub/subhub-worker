import { PublicError } from './util';

export interface RecoveryDrillStore {
  get<T>(key: string): Promise<T | undefined>;
  list(options: { prefix: string; limit: number }): Promise<Map<string, unknown>>;
  put(values: Record<string, unknown>): Promise<void>;
  delete?(keys: string[]): Promise<unknown>;
  transaction?<T>(work: (store: RecoveryDrillStore) => Promise<T>): Promise<T>;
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
const drillPrefix = 'recovery-drill:';
const drillId = () => crypto.randomUUID();
const DRILL_HISTORY_LIMIT = 16;
const DRILL_STORAGE_KEY_LIMIT = 1 + DRILL_HISTORY_LIMIT * 2;
const drillPhases = new Set(['awaiting_confirmation', 'ready', 'running', 'completed', 'failed']);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const drillKeys = ['id', 'requestId', 'phase', 'plan', 'nextStep', 'completedSteps', 'activeStep', 'startedAt',
  'updatedAt', 'rollbackPoint', 'errorCode'];

export interface RecoveryDrillListQuery { before: string | null; limit: number; phase: RecoveryDrillState['phase'] | null }

function isInteger(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
}

function validPlan(value: unknown): value is RecoveryDrillState['plan'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const candidate = value as Record<string, unknown>;
    if (!Array.isArray(candidate.steps) || candidate.steps.some(step => !step || typeof step !== 'object')) return false;
    const checks = candidate.steps.map((step: Record<string, unknown>) => step.id).filter(id => id !== checkpointId);
    const failAt = candidate.failure && typeof candidate.failure === 'object' && !Array.isArray(candidate.failure)
      ? (candidate.failure as Record<string, unknown>).atStepId : undefined;
    const input = { version: 1, checks, ...(failAt === undefined ? {} : { failAt }) };
    return JSON.stringify(buildRecoveryPlan(input)) === JSON.stringify(value);
  } catch { return false; }
}

function validDrill(value: unknown, expectedId?: string): value is RecoveryDrillState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  if (Object.keys(state).sort().join(',') !== [...drillKeys].sort().join(',') ||
      typeof state.id !== 'string' || !uuidPattern.test(state.id) || expectedId !== undefined && state.id !== expectedId ||
      state.requestId !== null && (typeof state.requestId !== 'string' || !uuidPattern.test(state.requestId)) ||
      typeof state.phase !== 'string' || !drillPhases.has(state.phase) || !validPlan(state.plan) ||
      !isInteger(state.nextStep, 0, (state.plan as RecoveryDrillState['plan']).steps.length) ||
      !Array.isArray(state.completedSteps) || !isInteger(state.updatedAt) ||
      state.startedAt !== null && (!isInteger(state.startedAt) || state.startedAt > Number(state.updatedAt)) ||
      state.activeStep !== null && typeof state.activeStep !== 'string' ||
      state.rollbackPoint !== null && state.rollbackPoint !== 'restore_transaction' && state.rollbackPoint !== 'before_synthetic_restore' ||
      state.errorCode !== null && state.errorCode !== 'STEP_FAILED') return false;
  const plan = state.plan as RecoveryDrillState['plan'];
  const completed = plan.steps.slice(0, Number(state.nextStep)).map(step => step.id);
  if (JSON.stringify(state.completedSteps) !== JSON.stringify(completed)) return false;
  if (state.phase === 'awaiting_confirmation' || state.phase === 'ready') {
    return state.nextStep === 0 && state.startedAt === null && state.activeStep === null &&
      state.rollbackPoint === null && state.errorCode === null;
  }
  if (state.phase === 'running') {
    const failIndex = plan.failure === null ? Number.POSITIVE_INFINITY : plan.steps.findIndex(step => step.id === plan.failure?.atStepId);
    return state.nextStep > 0 && state.nextStep < plan.steps.length && state.nextStep <= failIndex && state.startedAt !== null &&
      state.activeStep === null && state.rollbackPoint === null && state.errorCode === null;
  }
  if (state.phase === 'completed') {
    return plan.failure === null && state.nextStep === plan.steps.length && state.startedAt !== null && state.activeStep === null &&
      state.rollbackPoint === null && state.errorCode === null;
  }
  const step = plan.steps[Number(state.nextStep)];
  if (plan.failure === null || plan.failure.atStepId !== step?.id) return false;
  const rollbackPoint = step?.failureRollbackPoint === 'restore_transaction' ? 'restore_transaction' :
    step?.failureRollbackPoint === 'before_synthetic_restore' ? 'before_synthetic_restore' : null;
  return state.phase === 'failed' && !!step && state.startedAt !== null && state.activeStep === step.id &&
    state.rollbackPoint === rollbackPoint && state.errorCode === 'STEP_FAILED';
}

async function readDrillIndex(store: RecoveryDrillStore): Promise<{ ids: string[]; drills: RecoveryDrillState[] }> {
  const entries = await store.list({ prefix: drillPrefix, limit: DRILL_STORAGE_KEY_LIMIT + 1 });
  if (entries.size > DRILL_STORAGE_KEY_LIMIT) throw new PublicError('恢复演练存储损坏，拒绝读取');
  const value = entries.get(drillIndexKey);
  if (value === undefined) {
    if (entries.size !== 0) throw new PublicError('恢复演练存储损坏，拒绝读取');
    return { ids: [], drills: [] };
  }
  if (!Array.isArray(value) || value.length > DRILL_HISTORY_LIMIT || value.some(id => typeof id !== 'string' || !uuidPattern.test(id)) ||
      new Set(value).size !== value.length) throw new PublicError('恢复演练存储损坏，拒绝读取');
  const drills: RecoveryDrillState[] = [];
  const expectedKeys = new Set([drillIndexKey]);
  const requestIds = new Set<string>();
  for (const id of value as string[]) {
    const stateKey = drillKey(id);
    const drill = entries.get(stateKey);
    if (!validDrill(drill, id)) throw new PublicError('恢复演练存储损坏，拒绝读取');
    expectedKeys.add(stateKey);
    if (drill.requestId) {
      const requestKey = drillRequestKey(drill.requestId);
      if (requestIds.has(drill.requestId) || entries.get(requestKey) !== id) {
        throw new PublicError('恢复演练存储损坏，拒绝读取');
      }
      requestIds.add(drill.requestId);
      expectedKeys.add(requestKey);
    }
    drills.push(drill);
  }
  if (entries.size !== expectedKeys.size || [...entries.keys()].some(key => !expectedKeys.has(key))) {
    throw new PublicError('恢复演练存储损坏，拒绝读取');
  }
  return { ids: value as string[], drills };
}

export function parseRecoveryDrillListQuery(params: URLSearchParams): RecoveryDrillListQuery {
  let invalid = false;
  params.forEach((_value, key) => { if (!['before', 'limit', 'phase'].includes(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeText = params.get('before');
  const before = beforeText === null ? null : uuidPattern.test(beforeText) ? beforeText : undefined;
  const limitText = params.get('limit') ?? String(DRILL_HISTORY_LIMIT);
  const limit = /^(?:[1-9]|1[0-6])$/.test(limitText) ? Number(limitText) : undefined;
  const phaseText = params.get('phase');
  const phase = phaseText === null ? null : drillPhases.has(phaseText) ? phaseText as RecoveryDrillState['phase'] : undefined;
  if (invalid || before === undefined || limit === undefined || phase === undefined) throw new PublicError('恢复演练查询参数无效');
  return { before, limit, phase };
}

export async function listRecoveryDrills(store: RecoveryDrillStore, query: RecoveryDrillListQuery) {
  if (!query || ![...drillPhases, null].includes(query.phase) || !isInteger(query.limit, 1, DRILL_HISTORY_LIMIT) ||
      query.before !== null && (typeof query.before !== 'string' || !uuidPattern.test(query.before))) {
    throw new PublicError('恢复演练查询参数无效');
  }
  const read = async (transactionStore: RecoveryDrillStore) => {
    const { ids, drills } = await readDrillIndex(transactionStore);
    const cursor = query.before === null ? -1 : ids.indexOf(query.before);
    if (query.before !== null && cursor < 0) throw new PublicError('恢复演练分页游标已过期，请重新读取');
    const selected = drills.map((drill, index) => ({ drill, index }))
      .filter(({ drill }) => query.phase === null || drill.phase === query.phase);
    const eligible = selected.filter(({ index }) => query.before === null || index < cursor);
    const page = eligible.slice(-query.limit).reverse();
    return { version: 1 as const, scope: 'retained_backup_recovery_drills' as const, retained: ids.length,
      phase: query.phase, limit: query.limit, total: selected.length, entries: page.map(({ drill }) => drill),
      nextBefore: eligible.length > page.length ? page.at(-1)?.drill.id ?? null : null };
  };
  return store.transaction ? store.transaction(read) : read(store);
}

export async function createRecoveryDrill(store: RecoveryDrillStore, input: unknown, requestIdOrNow?: unknown, now = Date.now()) {
  const plan = buildRecoveryPlan(input);
  if (requestIdOrNow !== undefined && typeof requestIdOrNow !== 'string' && typeof requestIdOrNow !== 'number') {
    throw new PublicError('恢复演练请求编号无效');
  }
  const requestId = typeof requestIdOrNow === 'string' ? requestIdOrNow : undefined;
  if (typeof requestIdOrNow === 'number') now = requestIdOrNow;
  if (!isInteger(now)) throw new PublicError('恢复演练时间无效');
  if (requestId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) {
    throw new PublicError('恢复演练请求编号无效');
  }
  const create = async (transactionStore: RecoveryDrillStore) => {
    const snapshot = await readDrillIndex(transactionStore);
    if (typeof requestId === 'string') {
      const existingId = await transactionStore.get<unknown>(drillRequestKey(requestId));
      if (existingId) {
        if (typeof existingId !== 'string' || !snapshot.ids.includes(existingId)) {
          throw new PublicError('恢复演练存储损坏，拒绝覆盖');
        }
        const existing = snapshot.drills.find(drill => drill.id === existingId);
        if (!existing) throw new PublicError('恢复演练存储损坏，拒绝覆盖');
        if (JSON.stringify(existing.plan) === JSON.stringify(plan)) return existing;
        throw new PublicError('恢复演练请求编号已用于其他计划');
      }
    }
    const state: RecoveryDrillState = { id: drillId(), requestId: typeof requestId === 'string' ? requestId : null, phase: 'awaiting_confirmation',
      plan, nextStep: 0, completedSteps: [], activeStep: null, startedAt: null, updatedAt: now,
      rollbackPoint: null, errorCode: null };
    const { ids: previous } = snapshot;
    const ids = [...previous.filter(value => value !== state.id), state.id].slice(-DRILL_HISTORY_LIMIT);
    const removed = previous.filter(value => !ids.includes(value));
    if (removed.length && transactionStore.delete) {
      const keys = removed.map(drillKey);
      for (const removedId of removed) {
        const old = await transactionStore.get<RecoveryDrillState>(drillKey(removedId));
        if (old?.requestId) keys.push(drillRequestKey(old.requestId));
      }
      await transactionStore.delete(keys);
    }
    await transactionStore.put({ [drillIndexKey]: ids, [drillKey(state.id)]: state,
      ...(state.requestId ? { [drillRequestKey(state.requestId)]: state.id } : {}) });
    return state;
  };
  return store.transaction ? store.transaction(create) : create(store);
}

export async function getRecoveryDrill(store: RecoveryDrillStore, id: string) {
  if (!uuidPattern.test(id)) throw new PublicError('恢复演练编号无效');
  const read = async (transactionStore: RecoveryDrillStore) => {
    const snapshot = await readDrillIndex(transactionStore);
    return snapshot.drills.find(drill => drill.id === id) ?? null;
  };
  return store.transaction ? store.transaction(read) : read(store);
}

export async function confirmRecoveryDrill(store: RecoveryDrillStore, id: string, confirmed: unknown, now = Date.now()) {
  if (!uuidPattern.test(id) || !isInteger(now)) throw new PublicError('恢复演练确认参数无效');
  const confirm = async (transactionStore: RecoveryDrillStore) => {
    const { drills } = await readDrillIndex(transactionStore);
    const state = drills.find(drill => drill.id === id);
    if (!state) throw new PublicError('恢复演练不存在');
    if (confirmed !== true || state.phase !== 'awaiting_confirmation' || now < state.updatedAt) throw new PublicError('恢复演练确认无效');
    const next = { ...state, phase: 'ready' as const, updatedAt: now };
    await transactionStore.put({ [drillKey(id)]: next });
    return next;
  };
  return store.transaction ? store.transaction(confirm) : confirm(store);
}

export async function advanceRecoveryDrill(store: RecoveryDrillStore, id: string, now = Date.now()) {
  if (!uuidPattern.test(id) || !isInteger(now)) throw new PublicError('恢复演练推进参数无效');
  const advance = async (transactionStore: RecoveryDrillStore) => {
    const { drills } = await readDrillIndex(transactionStore);
    const state = drills.find(drill => drill.id === id);
    if (!state) throw new PublicError('恢复演练不存在');
    if (state.phase !== 'ready' && state.phase !== 'running') throw new PublicError('恢复演练尚未确认或已结束');
    if (now < state.updatedAt) throw new PublicError('恢复演练推进时间无效');
    const steps = state.plan.steps;
    const step = steps[state.nextStep];
    if (!step) throw new PublicError('恢复演练步骤状态无效');
    const startedAt = state.startedAt ?? now;
    let next: RecoveryDrillState;
    try {
      await runSyntheticRecoveryStep(step.id, state.plan.failure?.atStepId === step.id);
      const nextStep = state.nextStep + 1;
      const complete = nextStep === steps.length;
      next = { ...state, phase: complete ? 'completed' : 'running',
        nextStep, completedSteps: [...state.completedSteps, step.id], activeStep: null,
        startedAt, updatedAt: now, errorCode: null };
    } catch {
      next = { ...state, phase: 'failed', activeStep: step.id, startedAt, updatedAt: now,
        rollbackPoint: step.failureRollbackPoint === 'restore_transaction' ? 'restore_transaction' :
          step.failureRollbackPoint === 'before_synthetic_restore' ? 'before_synthetic_restore' : null,
        errorCode: 'STEP_FAILED' };
    }
    await transactionStore.put({ [drillKey(id)]: next });
    return next;
  };
  return store.transaction ? store.transaction(advance) : advance(store);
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
