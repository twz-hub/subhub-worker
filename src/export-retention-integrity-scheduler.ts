import { PublicError, sha256, textEncoder } from './util';

const schema = 'subhub.export-retention-integrity-scheduler.v1' as const;
const maxTimestamp = 8_640_000_000_000_000;
const statuses = ['never', 'verified', 'invalid', 'failed'] as const;

export type ExportRetentionIntegrityInspectionStatus = typeof statuses[number];

export const EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS = Object.freeze({
  history: 32,
  stateBytes: 16 * 1024,
  minIntervalMs: 15 * 60 * 1000,
  maxIntervalMs: 7 * 24 * 60 * 60 * 1000,
  maxBackoffMs: 24 * 60 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  maxIssues: 8,
});

export interface ExportRetentionIntegrityInspectionResult {
  at: number;
  status: Exclude<ExportRetentionIntegrityInspectionStatus, 'never'>;
  digest: string | null;
  bytes: number | null;
  profileCount: number | null;
  issueCount: number;
}

export interface ExportRetentionIntegrityInspectionHistory extends ExportRetentionIntegrityInspectionResult {
  id: number;
}

export interface ExportRetentionIntegrityInspectionLease {
  id: number;
  startedAt: number;
  leaseUntil: number;
}

export interface ExportRetentionIntegritySchedulerState {
  schema: typeof schema;
  version: 1;
  revision: number;
  enabled: boolean;
  intervalMs: number;
  nextAt: number | null;
  nextId: number;
  failureStreak: number;
  active: ExportRetentionIntegrityInspectionLease | null;
  last: ExportRetentionIntegrityInspectionResult | null;
  history: ExportRetentionIntegrityInspectionHistory[];
}

export interface ExportRetentionIntegrityLeaseRecoveryPlan {
  schema: 'subhub.export-retention-integrity-recovery-plan.v1';
  version: 1;
  expectedRevision: number;
  inspectionId: number;
  startedAt: number;
  leaseUntil: number;
  asOf: number;
  enabled: boolean;
  failureStreakBefore: number;
  failureStreakAfter: number;
  nextAt: number | null;
  historyLengthBefore: number;
  historyLengthAfter: number;
  evictedHistory: boolean;
  result: {
    at: number;
    status: 'failed';
    issueCount: 1;
  };
  fingerprint: string;
}

type ExportRetentionIntegrityLeaseRecoveryPreviewCommand = {
  action: 'preview';
  expectedRevision: number;
};

type ExportRetentionIntegrityLeaseRecoveryApplyCommand = {
  action: 'apply';
  expectedRevision: number;
  asOf: number;
  inspectionId: number;
  fingerprint: string;
  confirmed: true;
};

export type ExportRetentionIntegritySchedulerCommand =
  | { action: 'configure'; expectedRevision: number; enabled: boolean; intervalMs: number }
  | { action: 'reset'; expectedRevision: number; confirmed: true }
  | { action: 'complete'; expectedRevision: number; inspectionId: number; result: ExportRetentionIntegrityInspectionResult };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, maxTimestamp);
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const status = (value: unknown): value is ExportRetentionIntegrityInspectionStatus => statuses.includes(value as ExportRetentionIntegrityInspectionStatus);

const emptyState = (): ExportRetentionIntegritySchedulerState => ({ schema, version: 1, revision: 0, enabled: false,
  intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.maxIntervalMs, nextAt: null, nextId: 1, failureStreak: 0,
  active: null, last: null, history: [] });

function validResult(value: unknown, allowNever = false): value is ExportRetentionIntegrityInspectionResult {
  if (!isRecord(value) || !exactKeys(value, ['at', 'status', 'digest', 'bytes', 'profileCount', 'issueCount']) || !timestamp(value.at) ||
      !status(value.status) || (!allowNever && value.status === 'never') ||
      (value.digest !== null && !digest(value.digest)) || (value.bytes !== null && !integer(value.bytes, 0, 1_000_000_000)) ||
      (value.profileCount !== null && !integer(value.profileCount, 0, 32)) ||
      !integer(value.issueCount, 0, EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.maxIssues)) return false;
  if (value.status === 'failed') {
    if (value.digest !== null || value.bytes !== null || value.profileCount !== null || value.issueCount < 1) return false;
  } else if (value.digest === null || value.bytes === null || value.status === 'verified' &&
      (value.profileCount === null || value.issueCount !== 0) || value.status === 'invalid' && value.issueCount < 1) return false;
  return true;
}

function validLease(value: unknown, nowMs: number): value is ExportRetentionIntegrityInspectionLease {
  return isRecord(value) && exactKeys(value, ['id', 'startedAt', 'leaseUntil']) && integer(value.id, 1) &&
    timestamp(value.startedAt) && value.startedAt <= nowMs && timestamp(value.leaseUntil) &&
    value.leaseUntil >= value.startedAt && value.leaseUntil - value.startedAt <= EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.leaseMs &&
    value.leaseUntil <= Math.min(maxTimestamp, nowMs + EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.leaseMs);
}

function validHistory(value: unknown, nowMs: number): value is ExportRetentionIntegrityInspectionHistory {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'status', 'digest', 'bytes', 'profileCount', 'issueCount']) ||
      !integer(value.id, 1)) return false;
  const { id: _id, ...result } = value;
  return validResult(result, false) && (value as { at: number }).at <= nowMs;
}

export function readExportRetentionIntegrityScheduler(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyState(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'revision', 'enabled', 'intervalMs', 'nextAt', 'nextId',
    'failureStreak', 'active', 'last', 'history']) || input.schema !== schema || input.version !== 1 || !integer(input.revision) ||
      typeof input.enabled !== 'boolean' || !integer(input.intervalMs, EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs,
        EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.maxIntervalMs) ||
      (input.nextAt !== null && !timestamp(input.nextAt)) || !integer(input.nextId, 1) ||
      !integer(input.failureStreak, 0, 32) || (input.active !== null && !validLease(input.active, nowMs)) ||
      (input.last !== null && !validResult(input.last, false)) || !Array.isArray(input.history) ||
      input.history.length > EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.history ||
      textEncoder.encode(JSON.stringify(input)).byteLength > EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.stateBytes) return fail();
  const history = input.history as unknown[];
  let previousId = 0;
  let previousAt = 0;
  for (const entry of history) {
    if (!validHistory(entry, nowMs) || entry.id <= previousId || entry.at < previousAt) return fail();
    previousId = entry.id; previousAt = entry.at;
  }
  const last = input.last as ExportRetentionIntegrityInspectionResult | null;
  const latestHistory = history.at(-1) as ExportRetentionIntegrityInspectionHistory | undefined;
  const latestResult = latestHistory ? { at: latestHistory.at, status: latestHistory.status, digest: latestHistory.digest,
    bytes: latestHistory.bytes, profileCount: latestHistory.profileCount, issueCount: latestHistory.issueCount } : null;
  if (input.nextId <= previousId || input.active && (input.active.id !== input.nextId - 1 || previousId >= input.active.id) ||
      last && last.at > nowMs || input.enabled && input.nextAt === null && input.active === null ||
      input.history.length === 0 && (last !== null || input.failureStreak !== 0) || input.history.length > 0 && last === null ||
      latestResult && !sameResult(last, latestResult) ||
      last?.status === 'failed' && input.failureStreak === 0 ||
      last && last.status !== 'failed' && input.failureStreak !== 0) return fail();
  return { state: structuredClone(input) as unknown as ExportRetentionIntegritySchedulerState, degraded: false };
}

function sameResult(left: unknown, right: ExportRetentionIntegrityInspectionResult | null): boolean {
  if (!isRecord(left) || right === null) return left === right;
  return left.at === right.at && left.status === right.status && left.digest === right.digest &&
    left.bytes === right.bytes && left.profileCount === right.profileCount && left.issueCount === right.issueCount;
}

function failedRecoveryState(current: ExportRetentionIntegritySchedulerState, asOf: number) {
  if (!timestamp(asOf) || !current.active || current.active.leaseUntil > asOf) {
    throw new PublicError('没有可回收的过期保留包完整性巡检租约');
  }
  if (current.history.at(-1)?.at !== undefined && current.history.at(-1)!.at > asOf) {
    throw new PublicError('保留包完整性巡检租约回收时间无效');
  }
  if (current.revision >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('保留包完整性巡检调度版本已达上限');
  }
  const result: ExportRetentionIntegrityInspectionResult = {
    at: asOf, status: 'failed', digest: null, bytes: null, profileCount: null, issueCount: 1,
  };
  const failureStreak = Math.min(32, current.failureStreak + 1);
  const delay = Math.min(EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.maxBackoffMs,
    current.intervalMs * 2 ** Math.min(6, Math.max(0, failureStreak - 1)));
  const history = [...current.history, { id: current.active.id, ...result }].slice(-EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.history);
  const state = saveChecked({ ...current, revision: current.revision + 1, active: null, failureStreak,
    last: result, nextAt: current.enabled ? Math.min(maxTimestamp, asOf + delay) : null, history });
  return { state, result, evictedHistory: history.length === current.history.length &&
    current.history.length >= EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.history };
}

function recoveryPlanPayload(current: ExportRetentionIntegritySchedulerState,
  recovered: ReturnType<typeof failedRecoveryState>, asOf: number) {
  const active = current.active!;
  return {
    schema: 'subhub.export-retention-integrity-recovery-plan.v1' as const,
    version: 1 as const,
    expectedRevision: current.revision,
    inspectionId: active.id,
    startedAt: active.startedAt,
    leaseUntil: active.leaseUntil,
    asOf,
    enabled: current.enabled,
    failureStreakBefore: current.failureStreak,
    failureStreakAfter: recovered.state.failureStreak,
    nextAt: recovered.state.nextAt,
    historyLengthBefore: current.history.length,
    historyLengthAfter: recovered.state.history.length,
    evictedHistory: recovered.evictedHistory,
    result: { at: recovered.result.at, status: 'failed' as const, issueCount: 1 as const },
  };
}

function parseRecoveryCommand(input: unknown): ExportRetentionIntegrityLeaseRecoveryPreviewCommand |
  ExportRetentionIntegrityLeaseRecoveryApplyCommand {
  if (!isRecord(input) || typeof input.action !== 'string' || !integer(input.expectedRevision)) {
    throw new PublicError('保留包完整性巡检租约回收命令无效');
  }
  if (input.action === 'preview' && exactKeys(input, ['action', 'expectedRevision'])) {
    return { action: 'preview', expectedRevision: input.expectedRevision };
  }
  if (input.action === 'apply' && exactKeys(input, ['action', 'expectedRevision', 'asOf', 'inspectionId', 'fingerprint', 'confirmed']) &&
      timestamp(input.asOf) && integer(input.inspectionId, 1) && typeof input.fingerprint === 'string' &&
      /^[a-f0-9]{64}$/u.test(input.fingerprint) && input.confirmed === true) {
    return { action: 'apply', expectedRevision: input.expectedRevision, asOf: input.asOf,
      inspectionId: input.inspectionId, fingerprint: input.fingerprint, confirmed: true };
  }
  throw new PublicError('保留包完整性巡检租约回收命令无效');
}

/** Build a deterministic preview for an expired inspection lease without mutating storage. */
export async function previewExportRetentionIntegrityLeaseRecovery(input: unknown, commandInput: unknown,
  nowMs = Date.now()): Promise<ExportRetentionIntegrityLeaseRecoveryPlan> {
  const command = parseRecoveryCommand(commandInput);
  if (command.action !== 'preview') throw new PublicError('保留包完整性巡检租约回收预览命令无效');
  const read = readExportRetentionIntegrityScheduler(input, nowMs);
  if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝回收');
  if (command.expectedRevision !== read.state.revision) throw new PublicError('保留包完整性巡检调度版本冲突，请重新读取');
  const recovered = failedRecoveryState(read.state, nowMs);
  const payload = recoveryPlanPayload(read.state, recovered, nowMs);
  return { ...payload, fingerprint: await sha256(JSON.stringify(payload)) };
}

/** Apply a matching lease-recovery preview in one revision-guarded state transition. */
export async function applyExportRetentionIntegrityLeaseRecovery(input: unknown, commandInput: unknown,
  nowMs = Date.now()) {
  const command = parseRecoveryCommand(commandInput);
  if (command.action !== 'apply') throw new PublicError('保留包完整性巡检租约回收应用命令无效');
  if (command.asOf > nowMs) throw new PublicError('保留包完整性巡检租约回收时间无效');
  const read = readExportRetentionIntegrityScheduler(input, nowMs);
  if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝回收');
  if (command.expectedRevision !== read.state.revision) throw new PublicError('保留包完整性巡检调度版本冲突，请重新读取');
  if (!read.state.active || read.state.active.id !== command.inspectionId) throw new PublicError('保留包完整性巡检租约已变更');
  const recovered = failedRecoveryState(read.state, command.asOf);
  const payload = recoveryPlanPayload(read.state, recovered, command.asOf);
  const fingerprint = await sha256(JSON.stringify(payload));
  if (fingerprint !== command.fingerprint) throw new PublicError('保留包完整性巡检租约回收预览已变更，请重新预览');
  return { state: recovered.state, result: { action: 'apply' as const,
    inspectionId: command.inspectionId, fingerprint, status: 'failed' as const,
    nextAt: recovered.state.nextAt, failureStreak: recovered.state.failureStreak } };
}

function parseCommand(input: unknown): ExportRetentionIntegritySchedulerCommand {
  if (!isRecord(input) || !integer(input.expectedRevision)) throw new PublicError('保留包完整性巡检调度命令无效');
  if (input.action === 'configure' && exactKeys(input, ['action', 'expectedRevision', 'enabled', 'intervalMs']) &&
      typeof input.enabled === 'boolean' && integer(input.intervalMs, EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs,
        EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.maxIntervalMs)) {
    return { action: 'configure', expectedRevision: input.expectedRevision, enabled: input.enabled, intervalMs: input.intervalMs };
  }
  if (input.action === 'reset' && exactKeys(input, ['action', 'expectedRevision', 'confirmed']) && input.confirmed === true) {
    return { action: 'reset', expectedRevision: input.expectedRevision, confirmed: true };
  }
  if (input.action === 'complete' && exactKeys(input, ['action', 'expectedRevision', 'inspectionId', 'result']) &&
      integer(input.inspectionId, 1) && validResult(input.result, false)) {
    return { action: 'complete', expectedRevision: input.expectedRevision, inspectionId: input.inspectionId,
      result: input.result as ExportRetentionIntegrityInspectionResult };
  }
  throw new PublicError('保留包完整性巡检调度命令无效');
}

function saveChecked(state: ExportRetentionIntegritySchedulerState) {
  if (textEncoder.encode(JSON.stringify(state)).byteLength > EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.stateBytes) {
    throw new PublicError('保留包完整性巡检调度状态容量超限');
  }
  return state;
}

export function nextExportRetentionIntegrityInspectionAt(input: unknown, nowMs = Date.now()) {
  const read = readExportRetentionIntegrityScheduler(input, nowMs);
  if (read.degraded || !read.state.enabled) return null;
  if (read.state.active) return read.state.active.leaseUntil;
  return read.state.nextAt;
}

export function claimExportRetentionIntegrityInspection(input: unknown, nowMs = Date.now(), force = false) {
  const read = readExportRetentionIntegrityScheduler(input, nowMs);
  if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝写入');
  let current = read.state;
  if (current.active && current.active.leaseUntil <= nowMs) {
    current = failedRecoveryState(current, nowMs).state;
  }
  if ((!current.enabled && !force) || !force && (current.nextAt === null || current.nextAt > nowMs)) {
    return { state: current, claimed: false, lease: null };
  }
  if (current.active && current.active.leaseUntil > nowMs) return { state: current, claimed: false, lease: null };
  if (current.nextId >= Number.MAX_SAFE_INTEGER || current.revision >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('保留包完整性巡检编号已达上限');
  }
  const lease: ExportRetentionIntegrityInspectionLease = { id: current.nextId, startedAt: nowMs,
    leaseUntil: Math.min(maxTimestamp, nowMs + EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.leaseMs) };
  const state = saveChecked({ ...current, revision: current.revision + 1, nextId: current.nextId + 1, active: lease });
  return { state, claimed: true, lease };
}

export function updateExportRetentionIntegrityScheduler(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  const command = parseCommand(commandInput);
  const read = readExportRetentionIntegrityScheduler(input, nowMs);
  if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝写入');
  const current = read.state;
  if (command.expectedRevision !== current.revision) throw new PublicError('保留包完整性巡检调度版本冲突，请重新读取');
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('保留包完整性巡检调度版本已达上限');
  if (command.action === 'configure') {
    const nextAt = command.enabled ? (current.nextAt !== null && current.nextAt > nowMs ? current.nextAt :
      Math.min(maxTimestamp, nowMs + command.intervalMs)) : null;
    const state = saveChecked({ ...current, revision: current.revision + 1, enabled: command.enabled,
      intervalMs: command.intervalMs, nextAt, active: command.enabled ? current.active : null });
    return { state, changed: true, result: { action: 'configure' as const, enabled: state.enabled, nextAt: state.nextAt } };
  }
  if (command.action === 'reset') {
    const state = saveChecked({ ...emptyState(), revision: current.revision + 1, intervalMs: current.intervalMs });
    return { state, changed: true, result: { action: 'reset' as const } };
  }
  if (!current.active || current.active.id !== command.inspectionId) throw new PublicError('保留包完整性巡检租约已失效');
  if (nowMs > current.active.leaseUntil) throw new PublicError('保留包完整性巡检租约已过期，请先回收');
  if (command.result.at < current.active.startedAt || command.result.at > nowMs ||
      current.history.at(-1)?.at !== undefined && current.history.at(-1)!.at > command.result.at) {
    throw new PublicError('保留包完整性巡检时间无效');
  }
  const failed = command.result.status === 'failed';
  const failureStreak = failed ? Math.min(32, current.failureStreak + 1) : 0;
  const multiplier = failed ? 2 ** Math.min(6, Math.max(0, failureStreak - 1)) : 1;
  const delay = Math.min(EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.maxBackoffMs, current.intervalMs * multiplier);
  const history = [...current.history, { id: command.inspectionId, ...command.result }].slice(-EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.history);
  const state = saveChecked({ ...current, revision: current.revision + 1, active: null, failureStreak,
    last: { ...command.result }, nextAt: current.enabled ? Math.min(maxTimestamp, command.result.at + delay) : null, history });
  return { state, changed: true, result: { action: 'complete' as const, inspectionId: command.inspectionId,
    nextAt: state.nextAt, failureStreak } };
}
