import { PublicError, textEncoder } from './util';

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
    timestamp(value.startedAt) && timestamp(value.leaseUntil) && value.leaseUntil >= value.startedAt &&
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
  if (input.nextId <= previousId || input.active && input.active.id !== input.nextId - 1 ||
      last && last.at > nowMs || input.enabled && input.nextAt === null && input.active === null ||
      input.history.length === 0 && last !== null || input.history.length > 0 && last === null ||
      latestResult && JSON.stringify(last) !== JSON.stringify(latestResult) ||
      last?.status === 'failed' && input.failureStreak === 0 ||
      last && last.status !== 'failed' && input.failureStreak !== 0) return fail();
  return { state: structuredClone(input) as unknown as ExportRetentionIntegritySchedulerState, degraded: false };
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
  const current = read.state;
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
  if (command.result.at < current.active.startedAt || command.result.at > nowMs) throw new PublicError('保留包完整性巡检时间无效');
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
