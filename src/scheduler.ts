import type { Env, Settings } from './types';
import { str, timestamp } from './util';
import { remoteHttpEnabled } from './outbound-policy';
import { selectSyncSource } from './sync-queue';
import { normalizeProbeFairness, type ProbeFairness } from './probe-fairness';
import { parseJSON } from './util';
import {
  FREE_AUTO_SYNC_MINUTES, FREE_CLASH_SYNC_MINUTES, FREE_HEALTH_DAILY_WRITES,
  HEALTH_BATCH_OVERHEAD_WRITES, HEALTH_BATCH_WRITES_PER_NODE,
  HEALTH_QUEUE_OVERHEAD_WRITES, HEALTH_QUEUE_WRITES_PER_NODE,
  getFreePolicy, nextUtcDay, utcDay,
} from './free-policy';

const PHASES = ['inventory', 'health', 'sync', 'backup', 'clash', 'cleanup'] as const;
export type SchedulerPhase = typeof PHASES[number];
const MINUTE = 60_000;
const INVENTORY_INTERVAL = 15 * MINUTE;
const IDLE_INTERVAL = 15 * MINUTE;
const HEALTH_BATCH_INTERVAL = 1_000;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;
const MAX_HEALTH_NODES = 5_000;
const CLEANUP_BATCH_SIZE = 500;
const CLEANUP_HEALTH_JOB_BATCH_SIZE = 1;

function isSchedulerTimestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIMESTAMP_MS;
}

export function isValidSchedulerTimestamp(value: unknown): value is number {
  return isSchedulerTimestamp(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Existing backup names and last_backup_date use the application's Shanghai
// calendar. Quota windows above use UTC independently.
function backupDate(nowMs: number): string { return new Date(nowMs + 8 * 60 * MINUTE).toISOString().slice(0, 10); }
function nextBackupDay(nowMs: number): number { return nextUtcDay(nowMs + 8 * 60 * MINUTE) - 8 * 60 * MINUTE; }

export interface SchedulerState {
  version: 1;
  cursor: number;
  due: Record<SchedulerPhase, number>;
  nodeCount: number;
  inventoryRefreshedAt: number;
  day: string;
  healthWrites: number;
  healthPausedUntil: number;
  quotaPausedUntil: number;
  failures: Partial<Record<SchedulerPhase, number>>;
  lastPhase?: SchedulerPhase;
  lastError?: { phase: SchedulerPhase; code: string; at: number };
  syncAttempts?: Record<string, number>;
  syncSelections?: Record<string, number>;
  probeFairness?: ProbeFairness;
  backupStatus?: { lastSuccessAt?: number; lastError?: { code: string; at: number } };
}

export interface SchedulerDependencies {
  settings(env: Env): Promise<Settings>;
  inventory(env: Env): Promise<number>;
  runningHealth(env: Env): Promise<{ total: number; done: number } | null>;
  queueHealth(env: Env, ids?: string[]): Promise<{ queued: boolean; checking: boolean }>;
  planHealth?(env: Env, intervalMinutes: number, nowMs: number, budgetSlots: number, previous?: ProbeFairness): Promise<{
    ids: string[]; due: number; selected: number; deferredByBudget: number; isolated: number; recovery: number;
    nextDueAt: number | null; fairness?: ProbeFairness }>;
  advanceHealth(env: Env): Promise<{ advanced: boolean; progress?: { done: number; total: number } | null }>;
  sync(env: Env, intervalMin: number, nowMs: number, attempts?: Record<string, number>, selections?: Record<string, number>): Promise<{ nextAt: number; changed: boolean }>;
  backup(env: Env): Promise<void>;
  clash(env: Env): Promise<void>;
  cleanup(env: Env, nowMs: number): Promise<void | boolean>;
}

const productionDependencies: SchedulerDependencies = {
  async settings(env) { return (await import('./store')).getSettings(env); },
  async inventory(env) {
    const { withDataLock } = await import('./api');
    const { migrateIdentity } = await import('./identity');
    return withDataLock(env, async () => {
      await migrateIdentity(env);
      const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM nodes').first<{ n: number }>();
      return Number(row?.n || 0);
    });
  },
  async runningHealth(env) {
    return env.DB.prepare("SELECT total,done FROM health_jobs WHERE state='running' LIMIT 1")
      .first<{ total: number; done: number }>();
  },
  async queueHealth(env, ids) {
    const { withDataLock } = await import('./api');
    const { queueChecks, queueScheduledHealthChecks } = await import('./health');
    return withDataLock(env, () => ids ? queueScheduledHealthChecks(env, ids) : queueChecks(env, 'auto'));
  },
  async planHealth(env, intervalMinutes, nowMs, budgetSlots, previous) {
    return (await import('./health')).planScheduledHealthChecks(env, intervalMinutes, nowMs, budgetSlots, previous);
  },
  async advanceHealth(env) { return (await import('./health')).advanceChecks(env); },
  async sync(env, intervalMin, nowMs, attempts = {}, selections = {}) {
    const settings = await (await import('./store')).getSettings(env);
    const subscriptions = (await env.DB.prepare('SELECT * FROM subscriptions ORDER BY id').all<Record<string, any>>()).results;
    const ids = new Set(subscriptions.map(sub => str(sub.id)));
    for (const subId of Object.keys(attempts)) if (!ids.has(subId)) delete attempts[subId];
    for (const subId of Object.keys(selections)) if (!ids.has(subId)) delete selections[subId];
    const lastAttempt = (sub: Record<string, any>) => {
      const attemptedAt = Object.hasOwn(attempts, str(sub.id)) ? attempts[str(sub.id)] : 0;
      return Math.max(timestamp(str(sub.last_attempt || sub.last_sync)) * 1000 || 0, Number.isSafeInteger(attemptedAt) ? attemptedAt : 0);
    };
    const queued = selectSyncSource(subscriptions.map(sub => {
      const nodeIds = parseJSON<unknown>(sub.node_ids, null);
      const id = str(sub.id), governance = env.CLOUD?.sourceGovernanceStatus?.(id);
      return { id, lastAttemptAt: lastAttempt(sub), nodeCount: Array.isArray(nodeIds) ? nodeIds.length : 5000,
        qualityWeight: governance?.qualityWeight, intervalMultiplier: governance?.intervalMultiplier,
        suspendedUntil: governance?.suspendedUntil };
    }), intervalMin, nowMs, env.CLOUD?.syncWriteBudget?.(), settings.pool_fairness_policy as import('./sync-queue').SyncFairnessPolicy, selections);
    const resumableId = await env.CLOUD?.resumableSyncSourceId?.();
    const resumable = resumableId ? subscriptions.find(sub => str(sub.id) === resumableId) : undefined;
    if (resumableId && !resumable) await env.CLOUD?.discardResumableSyncSource?.(resumableId);
    const due = resumable || subscriptions.find(sub => str(sub.id) === queued.sourceId);
    if (!due) return { nextAt: queued.nextAt, changed: false };
    const { withDataLock } = await import('./api');
    const { syncSubscription } = await import('./store');
    Object.defineProperty(attempts, str(due.id), { value: nowMs, enumerable: true, writable: true, configurable: true });
    const selectionKey = str(due.id);
    const previousSelection = Object.hasOwn(selections, selectionKey) && Number.isSafeInteger(selections[selectionKey])
      ? selections[selectionKey] : 0;
    Object.defineProperty(selections, selectionKey, { value: Math.min(1_000_000, previousSelection + 1), enumerable: true, writable: true, configurable: true });
    let changed = false;
    await withDataLock(env, async leaseToken => {
      const result = env.CLOUD?.syncSubscriptionResumable
        ? await env.CLOUD.syncSubscriptionResumable(env, due)
        : await syncSubscription(env, due, leaseToken || undefined);
      changed = syncResultChanged(result);
    }, true);
    // Selection is ordered by last attempt; give the next subscription its turn.
    return { nextAt: nowMs + MINUTE, changed };
  },
  async backup(env) {
    const { withDataLock } = await import('./api');
    const { saveAutoBackup } = await import('./backups');
    await withDataLock(env, () => saveAutoBackup(env));
  },
  async clash(env) {
    const { withDataLock } = await import('./api');
    const { syncClash } = await import('./clash');
    await withDataLock(env, () => syncClash(env));
  },
  async cleanup(env, nowMs) { return cleanupExpiredRows(env, nowMs); },
};

export async function cleanupExpiredRows(env: Env, nowMs: number): Promise<boolean> {
  const current = Math.floor(nowMs / 1000);
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM login_attempts WHERE rowid IN (
      SELECT rowid FROM login_attempts
      WHERE (username LIKE 'register-attempt:%' AND locked_until <= ?)
        OR (username NOT LIKE 'register-attempt:%' AND updated_at < ?)
      ORDER BY updated_at, username LIMIT ?)`)
      .bind(current, current - 3600, CLEANUP_BATCH_SIZE),
    env.DB.prepare(`DELETE FROM health_jobs WHERE rowid IN (
      SELECT rowid FROM health_jobs WHERE state!='running' AND updated_at < ?
      ORDER BY updated_at, id LIMIT ?)`)
      .bind(current - 86400, CLEANUP_HEALTH_JOB_BATCH_SIZE),
  ]);
  return Number(results[0].meta.changes) >= CLEANUP_BATCH_SIZE ||
    Number(results[1].meta.changes) >= CLEANUP_HEALTH_JOB_BATCH_SIZE;
}

export function createSchedulerState(nowMs = Date.now()): SchedulerState {
  return {
    version: 1, cursor: 0,
    due: Object.fromEntries(PHASES.map(phase => [phase, nowMs])) as Record<SchedulerPhase, number>,
    nodeCount: 0, inventoryRefreshedAt: 0, day: utcDay(nowMs), healthWrites: 0,
    healthPausedUntil: 0, quotaPausedUntil: 0, failures: {}, syncAttempts: {}, syncSelections: {},
  };
}

/**
 * Makes persisted scheduler state safe to use after a restart. Missing or
 * invalid due dates become immediately eligible; valid pause dates remain in
 * force so repairing one field cannot bypass a recorded allowance pause.
 */
export function normalizeSchedulerState(input: unknown, nowMs = Date.now()): SchedulerState {
  const now = isSchedulerTimestamp(nowMs) ? nowMs : Date.now();
  if (input === undefined) return createSchedulerState(now);
  const raw = isRecord(input) ? input : {};
  const rawDue = isRecord(raw.due) ? raw.due : {};
  const rawFailures = isRecord(raw.failures) ? raw.failures : {};
  const due = Object.fromEntries(PHASES.map(phase => [
    phase, isSchedulerTimestamp(rawDue[phase]) ? rawDue[phase] : now,
  ])) as Record<SchedulerPhase, number>;
  const dayValid = typeof raw.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) &&
    !Number.isNaN(Date.parse(`${raw.day}T00:00:00.000Z`)) &&
    new Date(`${raw.day}T00:00:00.000Z`).toISOString().slice(0, 10) === raw.day && raw.day <= utcDay(now);
  const versionValid = raw.version === 1;
  const trustedBudgetState = dayValid && versionValid;
  const day = dayValid ? raw.day as string : utcDay(now);
  const nextReset = nextUtcDay(now);
  const pause = (value: unknown) => {
    const persisted = isSchedulerTimestamp(value) ? value : 0;
    return trustedBudgetState
      ? (isSchedulerTimestamp(value) ? persisted : nextReset)
      : Math.max(persisted, nextReset);
  };
  const healthWrites = trustedBudgetState && Number.isSafeInteger(raw.healthWrites) && Number(raw.healthWrites) >= 0
    ? Math.min(FREE_HEALTH_DAILY_WRITES, Number(raw.healthWrites))
    : FREE_HEALTH_DAILY_WRITES;
  const nodeCount = Number.isSafeInteger(raw.nodeCount) && Number(raw.nodeCount) >= 0
    ? Math.min(MAX_HEALTH_NODES, Number(raw.nodeCount)) : 0;
  const inventoryRefreshedAt = isSchedulerTimestamp(raw.inventoryRefreshedAt) ? raw.inventoryRefreshedAt : 0;
  const cursor = Number.isInteger(raw.cursor) && Number(raw.cursor) >= 0 && Number(raw.cursor) < PHASES.length
    ? Number(raw.cursor) : 0;
  const failures: SchedulerState['failures'] = {};
  const syncAttempts: Record<string, number> = {};
  const syncSelections: Record<string, number> = {};
  if (isRecord(raw.syncAttempts)) for (const [subId, attemptedAt] of Object.entries(raw.syncAttempts)) {
    if (/^[\w-]{1,128}$/.test(subId) && isSchedulerTimestamp(attemptedAt)) {
      Object.defineProperty(syncAttempts, subId, { value: attemptedAt, enumerable: true, writable: true, configurable: true });
    }
  }
  if (isRecord(raw.syncSelections)) for (const [subId, count] of Object.entries(raw.syncSelections)) {
    if (/^[\w-]{1,128}$/.test(subId) && Number.isSafeInteger(count) && Number(count) >= 0) {
      Object.defineProperty(syncSelections, subId, { value: Math.min(1_000_000, Number(count)), enumerable: true, writable: true, configurable: true });
    }
  }
  for (const phase of PHASES) {
    const count = rawFailures[phase];
    if (Number.isInteger(count) && Number(count) > 0) failures[phase] = Math.min(8, Number(count));
  }

  const lastPhase = PHASES.includes(raw.lastPhase as SchedulerPhase) ? raw.lastPhase as SchedulerPhase : undefined;
  const errorRecord = isRecord(raw.lastError) ? raw.lastError : undefined;
  const errorPhase = errorRecord && PHASES.includes(errorRecord.phase as SchedulerPhase)
    ? errorRecord.phase as SchedulerPhase : undefined;
  const errorCodes = ['daily_quota', 'data_busy', 'task_failed', 'scheduler_failed'];
  const lastError = errorPhase && typeof errorRecord?.code === 'string' && errorCodes.includes(errorRecord.code)
    ? { phase: errorPhase, code: errorRecord.code, at: isSchedulerTimestamp(errorRecord.at) ? errorRecord.at : now }
    : undefined;
  const rawBackup = isRecord(raw.backupStatus) ? raw.backupStatus : {};
  const backupError = isRecord(rawBackup.lastError) ? rawBackup.lastError : {};
  const backupStatus: NonNullable<SchedulerState['backupStatus']> = {};
  if (isSchedulerTimestamp(rawBackup.lastSuccessAt)) backupStatus.lastSuccessAt = rawBackup.lastSuccessAt;
  if (typeof backupError.code === 'string' && errorCodes.includes(backupError.code) && isSchedulerTimestamp(backupError.at)) {
    backupStatus.lastError = { code: backupError.code, at: backupError.at };
  }

  return {
    version: 1, cursor, due, nodeCount, inventoryRefreshedAt, day, healthWrites,
    healthPausedUntil: pause(raw.healthPausedUntil), quotaPausedUntil: pause(raw.quotaPausedUntil),
    failures, syncAttempts, syncSelections, ...(lastPhase ? { lastPhase } : {}), ...(lastError ? { lastError } : {}),
    ...(isRecord(raw.probeFairness) ? { probeFairness: normalizeProbeFairness(raw.probeFairness, now) } : {}),
    ...(Object.keys(backupStatus).length ? { backupStatus } : {}),
  };
}

/** Keeps timestamps passed to Durable Object storage in the JS Date range. */
export function safeAlarmTimestamp(value: unknown, nowMs = Date.now(), fallbackDelayMs = 60_000): number {
  const now = isSchedulerTimestamp(nowMs) ? nowMs : Date.now();
  const minimum = Math.min(MAX_TIMESTAMP_MS, now + 1_000);
  const fallback = isSchedulerTimestamp(now + fallbackDelayMs) ? now + fallbackDelayMs : minimum;
  const requested = isSchedulerTimestamp(value) ? value : fallback;
  return Math.max(minimum, requested);
}

export function extendQuotaPause(current: unknown, resetAt: number): number {
  const safeReset = isSchedulerTimestamp(resetAt) ? resetAt : nextUtcDay();
  const safeCurrent = isSchedulerTimestamp(current) ? current : safeReset;
  return Math.max(safeCurrent, safeReset);
}

/** Selects the alarm to restore from normalized persisted state. */
export function schedulerRecoveryAlarmAt(input: unknown, nowMs = Date.now()): number {
  const now = isSchedulerTimestamp(nowMs) ? nowMs : Date.now();
  const state = normalizeSchedulerState(input, now);
  if (state.quotaPausedUntil > now) return safeAlarmTimestamp(state.quotaPausedUntil, now);
  const due = PHASES.map(phase => phase === 'health'
    ? Math.max(state.due[phase], state.healthPausedUntil) : state.due[phase]);
  return safeAlarmTimestamp(Math.min(...due), now);
}

export function schedulerAlarmRepairAt(input: unknown, currentAlarm: unknown, nowMs = Date.now()): number | null {
  const expected = schedulerRecoveryAlarmAt(input, nowMs);
  return !isSchedulerTimestamp(currentAlarm) || currentAlarm > expected ? expected : null;
}

function copyState(input: SchedulerState, nowMs: number): SchedulerState {
  const normalized = normalizeSchedulerState(input, nowMs);
  const state: SchedulerState = {
    ...normalized, due: { ...normalized.due }, failures: { ...normalized.failures },
  };
  if (state.day !== utcDay(nowMs)) {
    state.day = utcDay(nowMs); state.healthWrites = 0;
    if (state.healthPausedUntil <= nowMs) {
      if (state.healthPausedUntil) state.due.health = nowMs;
      state.healthPausedUntil = 0;
    }
    if (state.quotaPausedUntil <= nowMs) {
      if (state.quotaPausedUntil) for (const phase of PHASES) state.due[phase] = nowMs;
      state.quotaPausedUntil = 0;
    }
  }
  return state;
}

export function invalidateSchedulerInventory(input: SchedulerState, nowMs = Date.now()): SchedulerState {
  const state = copyState(input, nowMs);
  state.due.inventory = nowMs;
  // Settings and membership may have changed since the last wakeup.
  for (const phase of ['health', 'sync', 'backup', 'clash'] as const) {
    state.due[phase] = Math.min(state.due[phase], nowMs);
  }
  return state;
}

export interface HealthReservation {
  state: SchedulerState;
  allowed: boolean;
  nextAvailableMs: number;
  estimatedWrites: number;
}

function reserveHealth(input: SchedulerState, writes: number, nowMs: number): HealthReservation {
  const state = copyState(input, nowMs);
  const allowed = state.quotaPausedUntil <= nowMs && state.healthPausedUntil <= nowMs &&
    state.healthWrites + writes <= FREE_HEALTH_DAILY_WRITES;
  if (allowed) state.healthWrites += writes;
  else state.healthPausedUntil = Math.max(state.healthPausedUntil, state.quotaPausedUntil, nextUtcDay(nowMs));
  return { state, allowed, nextAvailableMs: allowed ? nowMs : state.healthPausedUntil, estimatedWrites: writes };
}

// The DO persists this reservation before a manually requested queue is written.
// It is intentionally not refunded on uncertainty: double charging is safer
// than allowing retries to exceed the application's daily allowance.
export function reserveHealthQueue(input: SchedulerState, count: number, nowMs = Date.now()): HealthReservation {
  const nodes = Math.max(0, Math.min(5000, Math.ceil(Number(count) || 0)));
  return reserveHealth(input, nodes * HEALTH_QUEUE_WRITES_PER_NODE + HEALTH_QUEUE_OVERHEAD_WRITES, nowMs);
}

export function isQuotaError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /FREE_D1_(?:BUDGET|QUOTA)|D1[^\n]*(?:daily|quota|read limit|write limit)|daily[^\n]*(?:limit|quota)/i.test(text);
}

export function syncResultChanged(result: unknown): boolean {
  return isRecord(result) && Object.hasOwn(result, 'change');
}

function nextAlarm(state: SchedulerState, nowMs: number): number {
  if (state.quotaPausedUntil > nowMs) return state.quotaPausedUntil;
  const due = PHASES.map(phase => phase === 'health'
    ? Math.max(state.due[phase], state.healthPausedUntil) : state.due[phase]);
  return Math.max(nowMs + 1000, Math.min(...due));
}

function persistedTimestampMs(value: unknown, nowMs: number): number {
  const parsed = timestamp(str(value)) * 1000;
  return parsed > nowMs ? 0 : parsed;
}

export interface ScheduledStepResult {
  state: SchedulerState;
  nextAlarmMs: number;
  changed: boolean;
  phase: SchedulerPhase | null;
  error?: string;
}

/** Performs one bounded phase. The owning Durable Object stores state and alarm. */
export async function runScheduledStep(
  env: Env, input: SchedulerState,
  options: { nowMs?: number; dependencies?: SchedulerDependencies } = {},
): Promise<ScheduledStepResult> {
  const nowMs = options.nowMs ?? Date.now();
  const deps = options.dependencies || productionDependencies;
  let state = copyState(input, nowMs);
  const allowRemoteHttp = remoteHttpEnabled(env);
  if (!allowRemoteHttp) {
    // Deployment policy pauses these jobs before any stored URL or settings
    // are read. Do not keep reporting an upstream failure for a stopped job.
    state.failures.sync = 0;
    state.failures.clash = 0;
    if (state.lastError?.phase === 'sync' || state.lastError?.phase === 'clash') delete state.lastError;
  }
  if (state.quotaPausedUntil > nowMs) return { state, nextAlarmMs: state.quotaPausedUntil, changed: false, phase: null };
  let phase: SchedulerPhase | null = null;
  for (let offset = 0; offset < PHASES.length; offset++) {
    const index = (state.cursor + offset) % PHASES.length;
    const candidate = PHASES[index];
    if (state.due[candidate] <= nowMs && (candidate !== 'health' || state.healthPausedUntil <= nowMs)) {
      phase = candidate; state.cursor = (index + 1) % PHASES.length; break;
    }
  }
  if (!phase) return { state, nextAlarmMs: nextAlarm(state, nowMs), changed: false, phase: null };
  state.lastPhase = phase;
  let changed = false;
  try {
    if (phase === 'inventory') {
      state.nodeCount = await deps.inventory(env);
      state.inventoryRefreshedAt = nowMs;
      state.due.inventory = nowMs + INVENTORY_INTERVAL;
    } else if (phase === 'cleanup') {
      const more = await deps.cleanup(env, nowMs);
      state.due.cleanup = nowMs + (more ? MINUTE : 6 * 60 * MINUTE);
    } else if (!allowRemoteHttp && (phase === 'sync' || phase === 'clash')) {
      state.due[phase] = nowMs + IDLE_INTERVAL;
    } else {
      const settings = await deps.settings(env);
      if (phase === 'health') {
        const policy = getFreePolicy(state.nodeCount, settings.check_interval_min, settings.check_concurrency);
        const job = await deps.runningHealth(env);
        if (job) {
          const batchSize = Math.min(3, Math.max(1, Number(settings.check_concurrency) || 1), Math.max(1, job.total - job.done));
          const reserved = reserveHealth(state, batchSize * HEALTH_BATCH_WRITES_PER_NODE + HEALTH_BATCH_OVERHEAD_WRITES, nowMs);
          state = reserved.state;
          if (!reserved.allowed) state.due.health = reserved.nextAvailableMs;
          else {
            const result = await deps.advanceHealth(env);
            changed = result.advanced;
            state.due.health = nowMs + (result.advanced ? HEALTH_BATCH_INTERVAL : 15_000);
            if (result.progress && result.progress.done >= result.progress.total) {
              state.due.health = Math.max(nowMs + HEALTH_BATCH_INTERVAL,
                persistedTimestampMs(settings.last_check, nowMs) + policy.effective_check_interval_min * MINUTE);
            }
          }
        } else {
          const dueAt = persistedTimestampMs(settings.last_check, nowMs) + policy.effective_check_interval_min * MINUTE;
          if (!policy.effective_check_interval_min || !state.nodeCount) state.due.health = nowMs + IDLE_INTERVAL;
          else if (dueAt > nowMs) state.due.health = dueAt;
          else {
            const maxNodes = Math.max(0, Math.min(state.nodeCount,
              Math.floor(Math.max(0, FREE_HEALTH_DAILY_WRITES - state.healthWrites - HEALTH_QUEUE_OVERHEAD_WRITES) / HEALTH_QUEUE_WRITES_PER_NODE)));
            if (!maxNodes) {
              const reserved = reserveHealthQueue(state, 1, nowMs);
              state = reserved.state;
              state.due.health = reserved.allowed ? nowMs + IDLE_INTERVAL : reserved.nextAvailableMs;
              state.failures[phase] = 0;
              return { state, nextAlarmMs: nextAlarm(state, nowMs), changed: false, phase };
            }
            const plan = deps.planHealth ? await deps.planHealth(env, policy.effective_check_interval_min, nowMs, maxNodes, state.probeFairness) : null;
            if (plan && !plan.ids.length) {
              if (plan.fairness) state.probeFairness = plan.fairness;
              state.due.health = plan.nextDueAt && plan.nextDueAt > nowMs ? plan.nextDueAt : nowMs + IDLE_INTERVAL;
              state.failures[phase] = 0;
              return { state, nextAlarmMs: nextAlarm(state, nowMs), changed: false, phase };
            }
            const plannedIds = plan?.ids;
            const plannedCount = plannedIds?.length ?? state.nodeCount;
            const reserved = reserveHealthQueue(state, plannedCount, nowMs);
            state = reserved.state;
            if (!reserved.allowed) state.due.health = reserved.nextAvailableMs;
            else {
              const result = await deps.queueHealth(env, plannedIds);
              changed = result.queued;
              if (result.queued && plan?.fairness) state.probeFairness = plan.fairness;
              state.due.health = nowMs + HEALTH_BATCH_INTERVAL;
            }
          }
        }
      } else if (phase === 'sync') {
        if (settings.auto_sync_min > 0) {
          const result = await deps.sync(env, Math.max(FREE_AUTO_SYNC_MINUTES, settings.auto_sync_min), nowMs, state.syncAttempts ||= {}, state.syncSelections ||= {});
          changed = result.changed; state.due.sync = Math.max(nowMs + MINUTE, result.nextAt);
          if (changed) state.due.inventory = nowMs;
        } else state.due.sync = nowMs + IDLE_INTERVAL;
      } else if (phase === 'backup') {
        if (settings.auto_backup && str(settings.last_backup_date) !== backupDate(nowMs)) {
          await deps.backup(env); changed = true;
          state.backupStatus = { lastSuccessAt: nowMs };
        }
        state.due.backup = nextBackupDay(nowMs);
      } else if (phase === 'clash') {
        const intervalMin = Math.max(FREE_CLASH_SYNC_MINUTES, Number(settings.clash_sync_min) || 0);
        const dueAt = persistedTimestampMs(settings.last_clash_sync, nowMs) + intervalMin * MINUTE;
        if (!settings.clash_api_url || !settings.clash_sync_min) state.due.clash = nowMs + IDLE_INTERVAL;
        else if (dueAt > nowMs) state.due.clash = dueAt;
        else { await deps.clash(env); changed = true; state.due.clash = nowMs + intervalMin * MINUTE; }
      }
    }
    state.failures[phase] = 0;
    if (state.lastError?.phase === phase) delete state.lastError;
  } catch (error) {
    let code: string;
    if (isQuotaError(error)) {
      code = 'daily_quota'; state.quotaPausedUntil = nextUtcDay(nowMs);
    } else if (error instanceof Error && error.message === 'BUSY_DATA_WRITE') {
      code = 'data_busy'; state.due[phase] = nowMs + 15_000;
    } else {
      code = 'task_failed';
      const failures = Math.min(8, (state.failures[phase] || 0) + 1);
      state.failures[phase] = failures;
      state.due[phase] = nowMs + Math.min(60 * MINUTE, MINUTE * 2 ** (failures - 1));
    }
    // Never retain an upstream URL, authorization value or raw exception text.
    state.lastError = { phase, code, at: nowMs };
    if (phase === 'backup') state.backupStatus = { ...state.backupStatus, lastError: { code, at: nowMs } };
    return { state, nextAlarmMs: nextAlarm(state, nowMs), changed, phase, error: code };
  }
  return { state, nextAlarmMs: nextAlarm(state, nowMs), changed, phase };
}
