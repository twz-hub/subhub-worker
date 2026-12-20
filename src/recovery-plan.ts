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
  timeline?: RecoveryDrillTimeline;
}

export interface RecoveryDrillTimelineEvent {
  sequence: number;
  at: number;
  action: 'created' | 'confirmed' | 'step_succeeded' | 'step_failed';
  phase: RecoveryDrillState['phase'];
  stepId: string | null;
  rollbackPoint: 'restore_transaction' | 'before_synthetic_restore' | null;
}

export interface RecoveryDrillTimeline {
  version: 1;
  complete: boolean;
  events: RecoveryDrillTimelineEvent[];
}

export type RecoveryDrillTimelineFormat = 'json' | 'ndjson' | 'csv';

const drillKey = (id: string) => `recovery-drill:${id}`;
const drillRequestKey = (id: string) => `recovery-drill:request:${id}`;
const drillIndexKey = 'recovery-drill:index';
const drillPrefix = 'recovery-drill:';
const drillId = () => crypto.randomUUID();
const DRILL_HISTORY_LIMIT = 16;
const DRILL_STORAGE_KEY_LIMIT = 1 + DRILL_HISTORY_LIMIT * 2;
const DRILL_TIMELINE_EVENT_LIMIT = 8;
const drillPhases = new Set(['awaiting_confirmation', 'ready', 'running', 'completed', 'failed']);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const legacyDrillKeys = ['id', 'requestId', 'phase', 'plan', 'nextStep', 'completedSteps', 'activeStep', 'startedAt',
  'updatedAt', 'rollbackPoint', 'errorCode'];
const drillKeys = [...legacyDrillKeys, 'timeline'];
const timelineActions = new Set(['created', 'confirmed', 'step_succeeded', 'step_failed']);

export interface RecoveryDrillListQuery { before: string | null; limit: number; phase: RecoveryDrillState['phase'] | null }
export interface RecoveryDrillTimelineQuery { id: string; format: RecoveryDrillTimelineFormat }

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

function validTimeline(value: unknown, state: RecoveryDrillState): value is RecoveryDrillTimeline {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const timeline = value as Record<string, unknown>;
  if (Object.keys(timeline).sort().join(',') !== 'complete,events,version' || timeline.version !== 1 ||
      typeof timeline.complete !== 'boolean' || !Array.isArray(timeline.events) || timeline.events.length < 1 ||
      timeline.events.length > DRILL_TIMELINE_EVENT_LIMIT) return false;
  const events = timeline.events as unknown[];
  if ((events.at(-1) as { at?: unknown })?.at !== state.updatedAt) return false;
  let previousAt = 0;
  for (let index = 0; index < events.length; index++) {
    const raw = events[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const event = raw as Record<string, unknown>;
    if (Object.keys(event).sort().join(',') !== 'action,at,phase,rollbackPoint,sequence,stepId' ||
        !isInteger(event.sequence, 1, DRILL_TIMELINE_EVENT_LIMIT) || event.sequence !== index + 1 ||
        !isInteger(event.at) || event.at < previousAt || event.at > state.updatedAt ||
        typeof event.action !== 'string' || !timelineActions.has(event.action) ||
        typeof event.phase !== 'string' || !drillPhases.has(event.phase) ||
        event.rollbackPoint !== null && event.rollbackPoint !== 'restore_transaction' && event.rollbackPoint !== 'before_synthetic_restore') return false;
    const step = (state.plan as RecoveryDrillState['plan']).steps.find(candidate => candidate.id === event.stepId);
    if (event.action === 'created' || event.action === 'confirmed') {
      if (event.stepId !== null || event.rollbackPoint !== null ||
          event.action === 'created' && event.phase !== 'awaiting_confirmation' ||
          event.action === 'confirmed' && event.phase !== 'ready') return false;
    } else if (!step || event.action === 'step_succeeded' && (event.phase !== 'running' && event.phase !== 'completed' || event.rollbackPoint !== null) ||
        event.action === 'step_failed' && (event.phase !== 'failed' ||
          event.rollbackPoint !== (step.failureRollbackPoint === 'restore_transaction' ? 'restore_transaction' :
            step.failureRollbackPoint === 'before_synthetic_restore' ? 'before_synthetic_restore' : null))) return false;
    previousAt = Number(event.at);
  }
  const first = events[0] as RecoveryDrillTimelineEvent;
  if (timeline.complete ? first.action !== 'created' : first.action === 'created') return false;
  const knownSuccesses = events.filter(event => (event as RecoveryDrillTimelineEvent).action === 'step_succeeded').length;
  let nextStep = timeline.complete || first.action === 'confirmed' ? 0 : state.nextStep - knownSuccesses;
  if (nextStep < 0) return false;
  let phase: RecoveryDrillState['phase'] = timeline.complete || first.action === 'confirmed' ? 'awaiting_confirmation' :
    nextStep === 0 ? 'ready' : 'running';
  let startedAt: number | null = nextStep > 0 ? state.startedAt : null;
  if (nextStep > 0 && (startedAt === null || startedAt > first.at)) return false;
  let activeStep: string | null = null;
  let rollbackPoint: RecoveryDrillState['rollbackPoint'] = null;
  let errorCode: RecoveryDrillState['errorCode'] = null;
  for (let index = 0; index < events.length; index++) {
    const event = events[index] as RecoveryDrillTimelineEvent;
    if (index === 0 && timeline.complete && event.action === 'created') {
      phase = 'awaiting_confirmation';
    } else if (phase === 'awaiting_confirmation' && event.action === 'confirmed') {
      phase = 'ready';
    } else if ((phase === 'ready' || phase === 'running') &&
        (event.action === 'step_succeeded' || event.action === 'step_failed')) {
      const step = state.plan.steps[nextStep];
      if (!step || event.stepId !== step.id) return false;
      startedAt ??= event.at;
      activeStep = event.action === 'step_failed' ? step.id : null;
      if (event.action === 'step_failed') {
        if (state.plan.failure?.atStepId !== step.id) return false;
        phase = 'failed';
        rollbackPoint = event.rollbackPoint;
        errorCode = 'STEP_FAILED';
      } else {
        if (state.plan.failure?.atStepId === step.id) return false;
        nextStep++;
        phase = nextStep === state.plan.steps.length ? 'completed' : 'running';
      }
    } else return false;
    if (event.phase !== phase) return false;
  }
  return phase === state.phase && nextStep === state.nextStep && startedAt === state.startedAt &&
    activeStep === state.activeStep && rollbackPoint === state.rollbackPoint && errorCode === state.errorCode;
}

function appendTimelineEvent(previous: RecoveryDrillState | null, next: RecoveryDrillState,
  action: RecoveryDrillTimelineEvent['action'], at: number, stepId: string | null = null): RecoveryDrillState {
  const current = previous?.timeline ?? { version: 1 as const, complete: previous === null, events: [] };
  if (current.events.length >= DRILL_TIMELINE_EVENT_LIMIT) throw new PublicError('恢复演练时间线存储损坏，拒绝写入');
  const event: RecoveryDrillTimelineEvent = { sequence: current.events.length + 1, at, action, phase: next.phase,
    stepId, rollbackPoint: action === 'step_failed' ? next.rollbackPoint as RecoveryDrillTimelineEvent['rollbackPoint'] : null };
  return { ...next, timeline: { ...current, events: [...current.events, event] } };
}

function validDrill(value: unknown, expectedId?: string): value is RecoveryDrillState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  const keys = Object.keys(state).sort().join(',');
  if (keys !== [...legacyDrillKeys].sort().join(',') && keys !== [...drillKeys].sort().join(',') ||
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
  let validPhase = false;
  if (state.phase === 'awaiting_confirmation' || state.phase === 'ready') {
    validPhase = state.nextStep === 0 && state.startedAt === null && state.activeStep === null &&
      state.rollbackPoint === null && state.errorCode === null;
  }
  if (state.phase === 'running') {
    const failIndex = plan.failure === null ? Number.POSITIVE_INFINITY : plan.steps.findIndex(step => step.id === plan.failure?.atStepId);
    validPhase = state.nextStep > 0 && state.nextStep < plan.steps.length && state.nextStep <= failIndex && state.startedAt !== null &&
      state.activeStep === null && state.rollbackPoint === null && state.errorCode === null;
  }
  if (state.phase === 'completed') {
    validPhase = plan.failure === null && state.nextStep === plan.steps.length && state.startedAt !== null && state.activeStep === null &&
      state.rollbackPoint === null && state.errorCode === null;
  }
  if (state.phase === 'failed') {
    const step = plan.steps[Number(state.nextStep)];
    if (plan.failure === null || plan.failure.atStepId !== step?.id) return false;
    const rollbackPoint = step?.failureRollbackPoint === 'restore_transaction' ? 'restore_transaction' :
      step?.failureRollbackPoint === 'before_synthetic_restore' ? 'before_synthetic_restore' : null;
    validPhase = !!step && state.startedAt !== null && state.activeStep === step.id &&
      state.rollbackPoint === rollbackPoint && state.errorCode === 'STEP_FAILED';
  }
  return validPhase && (!Object.hasOwn(state, 'timeline') || validTimeline(state.timeline, state as unknown as RecoveryDrillState));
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
    const initial: RecoveryDrillState = { id: drillId(), requestId: typeof requestId === 'string' ? requestId : null, phase: 'awaiting_confirmation',
      plan, nextStep: 0, completedSteps: [], activeStep: null, startedAt: null, updatedAt: now,
      rollbackPoint: null, errorCode: null };
    const state = appendTimelineEvent(null, initial, 'created', now);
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

export function parseRecoveryDrillTimelineQuery(params: URLSearchParams): RecoveryDrillTimelineQuery {
  let invalid = false;
  params.forEach((_value, key) => { if (!['id', 'format'].includes(key) || params.getAll(key).length !== 1) invalid = true; });
  const id = params.get('id');
  const formatText = params.get('format') ?? 'json';
  if (invalid || id === null || !uuidPattern.test(id) || !['json', 'ndjson', 'csv'].includes(formatText)) {
    throw new PublicError('恢复演练时间线查询参数无效');
  }
  return { id, format: formatText as RecoveryDrillTimelineFormat };
}

function recoveryDrillTimelineReport(state: RecoveryDrillState) {
  const events = state.timeline?.events ?? [];
  return { version: 1 as const, scope: 'synthetic_backup_recovery_drill_timeline' as const, drillId: state.id,
    currentPhase: state.phase, completeness: state.timeline?.complete === true ? 'complete' as const : 'partial' as const,
    eventCount: events.length, events: events.map(event => ({ ...event })) };
}

function quoteRecoveryDrillCsvCell(value: string | number | null) {
  const text = value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function recoveryDrillTimelineCsv(report: ReturnType<typeof recoveryDrillTimelineReport>) {
  const columns = ['recordType', 'version', 'scope', 'drillId', 'currentPhase', 'completeness', 'eventCount', 'sequence', 'at', 'action', 'phase', 'stepId', 'rollbackPoint'];
  const rows = [columns, ['summary', report.version, report.scope, report.drillId, report.currentPhase, report.completeness, report.eventCount, null, null, null, null, null, null],
    ...report.events.map(event => ['event', report.version, report.scope, report.drillId, report.currentPhase, report.completeness, report.eventCount, event.sequence,
      event.at, event.action, event.phase, event.stepId, event.rollbackPoint])];
  return rows.map(row => row.map(value => quoteRecoveryDrillCsvCell(value)).join(',')).join('\r\n') + '\r\n';
}

export async function exportRecoveryDrillTimeline(store: RecoveryDrillStore, query: RecoveryDrillTimelineQuery) {
  if (!query || !uuidPattern.test(query.id) || !['json', 'ndjson', 'csv'].includes(query.format)) {
    throw new PublicError('恢复演练时间线查询参数无效');
  }
  const state = await getRecoveryDrill(store, query.id);
  if (!state) return null;
  const report = recoveryDrillTimelineReport(state);
  const { events, ...summary } = report;
  const text = query.format === 'json' ? JSON.stringify(report) : query.format === 'ndjson'
    ? [{ type: 'summary', ...summary }, ...events.map(event => ({ type: 'event', drillId: report.drillId, ...event }))]
      .map(record => JSON.stringify(record)).join('\n') + '\n'
    : recoveryDrillTimelineCsv(report);
  const extension = query.format === 'ndjson' ? 'ndjson' : query.format;
  return { text, contentType: query.format === 'ndjson' ? 'application/x-ndjson' :
    query.format === 'csv' ? 'text/csv' : 'application/json', filename: `recovery-drill-${state.id}-timeline.${extension}` };
}

export async function confirmRecoveryDrill(store: RecoveryDrillStore, id: string, confirmed: unknown, now = Date.now()) {
  if (!uuidPattern.test(id) || !isInteger(now)) throw new PublicError('恢复演练确认参数无效');
  const confirm = async (transactionStore: RecoveryDrillStore) => {
    const { drills } = await readDrillIndex(transactionStore);
    const state = drills.find(drill => drill.id === id);
    if (!state) throw new PublicError('恢复演练不存在');
    if (confirmed !== true || state.phase !== 'awaiting_confirmation' || now < state.updatedAt) throw new PublicError('恢复演练确认无效');
    const next = appendTimelineEvent(state, { ...state, phase: 'ready', updatedAt: now }, 'confirmed', now);
    await transactionStore.put({ [drillKey(id)]: next });
    return next;
  };
  return store.transaction ? store.transaction(confirm) : confirm(store);
}

export async function advanceRecoveryDrill(store: RecoveryDrillStore, id: string, now = Date.now(), expectedNextStep?: number) {
  if (!uuidPattern.test(id) || !isInteger(now)) throw new PublicError('恢复演练推进参数无效');
  if (expectedNextStep !== undefined && !isInteger(expectedNextStep, 0, 6)) {
    throw new PublicError('恢复演练步骤游标无效');
  }
  const advance = async (transactionStore: RecoveryDrillStore) => {
    const { drills } = await readDrillIndex(transactionStore);
    const state = drills.find(drill => drill.id === id);
    if (!state) throw new PublicError('恢复演练不存在');
    if (expectedNextStep !== undefined) {
      const expectedStep = state.plan.steps[expectedNextStep];
      const lastEvent = state.timeline?.events.at(-1);
      const alreadyApplied = expectedStep !== undefined && lastEvent?.stepId === expectedStep.id &&
        (lastEvent.action === 'step_succeeded' && state.nextStep === expectedNextStep + 1 ||
          lastEvent.action === 'step_failed' && state.nextStep === expectedNextStep && state.phase === 'failed');
      if (alreadyApplied) return state;
      if (expectedNextStep !== state.nextStep) {
        throw new PublicError('恢复演练步骤游标冲突，请读取当前 nextStep 后重试');
      }
    }
    if (state.phase !== 'ready' && state.phase !== 'running') throw new PublicError('恢复演练尚未确认或已结束');
    if (now < state.updatedAt) throw new PublicError('恢复演练推进时间无效');
    const steps = state.plan.steps;
    const step = steps[state.nextStep];
    if (!step) throw new PublicError('恢复演练步骤状态无效');
    const startedAt = state.startedAt ?? now;
    let syntheticFailure = false;
    try { await runSyntheticRecoveryStep(step.id, state.plan.failure?.atStepId === step.id); }
    catch { syntheticFailure = true; }
    let next: RecoveryDrillState;
    if (syntheticFailure) {
      next = appendTimelineEvent(state, { ...state, phase: 'failed', activeStep: step.id, startedAt, updatedAt: now,
        rollbackPoint: step.failureRollbackPoint === 'restore_transaction' ? 'restore_transaction' :
          step.failureRollbackPoint === 'before_synthetic_restore' ? 'before_synthetic_restore' : null,
        errorCode: 'STEP_FAILED' }, 'step_failed', now, step.id);
    } else {
      const nextStep = state.nextStep + 1;
      const complete = nextStep === steps.length;
      next = appendTimelineEvent(state, { ...state, phase: complete ? 'completed' : 'running',
        nextStep, completedSteps: [...state.completedSteps, step.id], activeStep: null,
        startedAt, updatedAt: now, errorCode: null }, 'step_succeeded', now, step.id);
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
