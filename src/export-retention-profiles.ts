import { EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { EXPORT_EXECUTION_HISTORY_LIMITS, readExportExecutionHistory, type ExportExecutionHistoryState } from './export-execution-history';
import { PublicError } from './util';

export interface ExportHistoryRetentionPolicy {
  maxAgeDays?: number;
  maxEntries?: number;
}

export interface ExportRetentionSpikeThreshold {
  minimumRemovals: number;
  minimumDelta: number;
  increasePercent: number;
}

export const EXPORT_RETENTION_SPIKE_THRESHOLD_DEFAULT: Readonly<ExportRetentionSpikeThreshold> = Object.freeze({
  minimumRemovals: 5,
  minimumDelta: 5,
  increasePercent: 50,
});

export interface ExportRetentionProfile {
  id: string;
  name: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  policy: ExportHistoryRetentionPolicy;
  spikeThreshold?: ExportRetentionSpikeThreshold;
}

export interface ExportRetentionProfileState {
  schema: 'subhub.export-retention-profiles.v1';
  version: 1;
  revision: number;
  nextId: number;
  profiles: ExportRetentionProfile[];
}

export interface ExportRetentionFormatImpact {
  format: ExportCompatibilityFormat;
  currentCount: number;
  removeCount: number;
  retainedCount: number;
}

export interface ExportRetentionProfileEvaluation {
  profileId: string;
  profileName: string;
  profileRevision: number;
  policy: ExportHistoryRetentionPolicy;
  spikeThreshold?: ExportRetentionSpikeThreshold;
  historySequence: number;
  partial: boolean;
  currentCount: number;
  removeCount: number;
  retainedCount: number;
  throughId: number;
  byFormat: ExportRetentionFormatImpact[];
  trend: null | {
    previousDay: string;
    previousProfileRevision: number;
    removeCountDelta: number;
    retainedCountDelta: number;
  };
}

export interface ExportRetentionEvaluationDay {
  day: string;
  asOf: number;
  profiles: ExportRetentionProfileEvaluation[];
}

export interface ExportRetentionEvaluationState {
  schema: 'subhub.export-retention-evaluations.v1';
  version: 1;
  reports: ExportRetentionEvaluationDay[];
}

export interface ExportRetentionProfileQuery {
  days: number;
  format: 'json' | 'ndjson' | 'csv';
}

export interface ExportRetentionEvaluationTrendQuery extends ExportRetentionProfileQuery {
  profileId: string;
}

export const EXPORT_RETENTION_PROFILE_LIMITS = Object.freeze({
  profiles: 32,
  nameLength: 80,
  profileBytes: 32 * 1024,
  evaluationDays: 30,
  evaluationBytes: 128 * 1024,
});

const formats = [...EXPORT_COMPATIBILITY_FORMATS];
const profileSchema = 'subhub.export-retention-profiles.v1' as const;
const evaluationSchema = 'subhub.export-retention-evaluations.v1' as const;
const emptyProfiles = (): ExportRetentionProfileState => ({ schema: profileSchema, version: 1, revision: 0, nextId: 1, profiles: [] });
const emptyEvaluations = (): ExportRetentionEvaluationState => ({ schema: evaluationSchema, version: 1, reports: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isNonNegativeInteger = (value: unknown): value is number => isSafeInteger(value) && Number(value) >= 0;
const isPositiveInteger = (value: unknown): value is number => isSafeInteger(value) && Number(value) > 0;
const profileIdPattern = /^retention-[1-9a-z][0-9a-z]{0,12}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const profileFields = ['id', 'name', 'revision', 'createdAt', 'updatedAt', 'policy'];
const profileFieldsWithThreshold = [...profileFields, 'spikeThreshold'];

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

function encodedSize(value: unknown) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function normalizedName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC').trim();
  const length = [...name].length;
  if (!length || length > EXPORT_RETENTION_PROFILE_LIMITS.nameLength || /[\u0000-\u001f\u007f]/u.test(name)) return null;
  return name;
}

function nameKey(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('en-US');
}

export function isExportHistoryRetentionPolicy(value: unknown): value is ExportHistoryRetentionPolicy {
  if (!isRecord(value) || Object.keys(value).some(key => key !== 'maxAgeDays' && key !== 'maxEntries') ||
      !Object.keys(value).length) return false;
  const hasAge = Object.hasOwn(value, 'maxAgeDays');
  const hasCount = Object.hasOwn(value, 'maxEntries');
  return (!hasAge || isNonNegativeInteger(value.maxAgeDays) && value.maxAgeDays >= 1 &&
      value.maxAgeDays <= EXPORT_EXECUTION_HISTORY_LIMITS.days) &&
    (!hasCount || isNonNegativeInteger(value.maxEntries) && value.maxEntries <= EXPORT_EXECUTION_HISTORY_LIMITS.entries);
}

export function normalizeExportHistoryRetentionPolicy(value: ExportHistoryRetentionPolicy): ExportHistoryRetentionPolicy {
  return { ...(value.maxAgeDays === undefined ? {} : { maxAgeDays: value.maxAgeDays }),
    ...(value.maxEntries === undefined ? {} : { maxEntries: value.maxEntries }) };
}

export function isExportRetentionSpikeThreshold(value: unknown): value is ExportRetentionSpikeThreshold {
  return isRecord(value) && exactKeys(value, ['minimumRemovals', 'minimumDelta', 'increasePercent']) &&
    isPositiveInteger(value.minimumRemovals) && value.minimumRemovals <= EXPORT_EXECUTION_HISTORY_LIMITS.entries &&
    isPositiveInteger(value.minimumDelta) && value.minimumDelta <= EXPORT_EXECUTION_HISTORY_LIMITS.entries &&
    isPositiveInteger(value.increasePercent) && value.increasePercent <= 1000;
}

export function normalizeExportRetentionSpikeThreshold(value?: ExportRetentionSpikeThreshold): ExportRetentionSpikeThreshold {
  return value ? { minimumRemovals: value.minimumRemovals, minimumDelta: value.minimumDelta,
    increasePercent: value.increasePercent } : { ...EXPORT_RETENTION_SPIKE_THRESHOLD_DEFAULT };
}

export function decideExportRetentionSpike(removeCount: number, delta: number | null,
  thresholdInput?: ExportRetentionSpikeThreshold) {
  const threshold = normalizeExportRetentionSpikeThreshold(thresholdInput);
  const previousRemoveCount = delta === null ? 0 : removeCount - delta;
  const requiredDelta = delta === null ? null : Math.max(threshold.minimumDelta,
    Math.ceil(Math.max(0, previousRemoveCount) * threshold.increasePercent / 100));
  return { threshold, requiredDelta, spike: delta !== null && removeCount >= threshold.minimumRemovals &&
    requiredDelta !== null && delta >= requiredDelta };
}

function validNow(nowMs: number) {
  return isNonNegativeInteger(nowMs) && nowMs <= 8_640_000_000_000_000;
}

function validProfile(value: unknown, nowMs: number): value is ExportRetentionProfile {
  if (!isRecord(value) || !(exactKeys(value, profileFields) || exactKeys(value, profileFieldsWithThreshold)) ||
      typeof value.id !== 'string' || !profileIdPattern.test(value.id) || typeof value.name !== 'string' ||
      normalizedName(value.name) !== value.name ||
      !isPositiveInteger(value.revision) || !isNonNegativeInteger(value.createdAt) || value.createdAt > nowMs ||
      !isNonNegativeInteger(value.updatedAt) || value.updatedAt < value.createdAt || value.updatedAt > nowMs ||
      !isExportHistoryRetentionPolicy(value.policy) || Object.hasOwn(value, 'spikeThreshold') &&
        !isExportRetentionSpikeThreshold(value.spikeThreshold)) return false;
  return true;
}

export function readExportRetentionProfiles(input: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs)) return { state: emptyProfiles(), degraded: true };
  if (input === undefined) return { state: emptyProfiles(), degraded: false };
  if (input === null) return { state: emptyProfiles(), degraded: true };
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'revision', 'nextId', 'profiles']) ||
      input.schema !== profileSchema || input.version !== 1 || !isNonNegativeInteger(input.revision) ||
      !isPositiveInteger(input.nextId) || !Array.isArray(input.profiles) ||
      input.profiles.length > EXPORT_RETENTION_PROFILE_LIMITS.profiles ||
      encodedSize(input) > EXPORT_RETENTION_PROFILE_LIMITS.profileBytes) {
    return { state: emptyProfiles(), degraded: true };
  }
  const profiles = input.profiles as unknown[];
  const ids = new Set<string>();
  const names = new Set<string>();
  let highestId = 0;
  for (const candidate of profiles) {
    if (!validProfile(candidate, nowMs) || ids.has(candidate.id) || names.has(nameKey(candidate.name)) ||
        candidate.revision > input.revision) return { state: emptyProfiles(), degraded: true };
    ids.add(candidate.id);
    names.add(nameKey(candidate.name));
    highestId = Math.max(highestId, Number.parseInt(candidate.id.slice('retention-'.length), 36));
  }
  if (input.nextId <= highestId || input.revision === 0 && profiles.length > 0) {
    return { state: emptyProfiles(), degraded: true };
  }
  return { state: { schema: profileSchema, version: 1 as const, revision: input.revision, nextId: input.nextId,
    profiles: profiles.map(candidate => {
      const profile = candidate as ExportRetentionProfile;
      return { ...profile, policy: normalizeExportHistoryRetentionPolicy(profile.policy) };
    }) }, degraded: false };
}

export type ExportRetentionProfileCommand =
  | { action: 'create'; expectedStateRevision: number; name: string; policy: ExportHistoryRetentionPolicy;
      spikeThreshold?: ExportRetentionSpikeThreshold }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string; name?: string;
      policy?: ExportHistoryRetentionPolicy; spikeThreshold?: ExportRetentionSpikeThreshold | null }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string; confirmed: true };

export function parseExportRetentionProfileCommand(input: unknown): ExportRetentionProfileCommand {
  if (!isRecord(input)) throw new PublicError('导出历史保留档案参数无效');
  const action = input.action;
  const expectedStateRevision = input.expectedStateRevision;
  if (!isNonNegativeInteger(expectedStateRevision)) throw new PublicError('导出历史保留档案需要有效状态版本');
  if (action === 'create') {
    if (!(exactKeys(input, ['action', 'expectedStateRevision', 'name', 'policy']) ||
        exactKeys(input, ['action', 'expectedStateRevision', 'name', 'policy', 'spikeThreshold'])) ||
        normalizedName(input.name) === null || !isExportHistoryRetentionPolicy(input.policy) ||
        Object.hasOwn(input, 'spikeThreshold') && !isExportRetentionSpikeThreshold(input.spikeThreshold)) {
      throw new PublicError('导出历史保留档案创建参数无效');
    }
    return { action, expectedStateRevision, name: normalizedName(input.name)!,
      policy: normalizeExportHistoryRetentionPolicy(input.policy),
      ...(Object.hasOwn(input, 'spikeThreshold') ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(
        input.spikeThreshold as ExportRetentionSpikeThreshold) } : {}) };
  }
  if (action === 'update') {
    if (!exactKeys(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id',
      ...(['name', 'policy', 'spikeThreshold'].filter(key => Object.hasOwn(input, key)))]) ||
        !isPositiveInteger(input.expectedRevision) || typeof input.id !== 'string' || !profileIdPattern.test(input.id) ||
        !Object.hasOwn(input, 'name') && !Object.hasOwn(input, 'policy') && !Object.hasOwn(input, 'spikeThreshold') ||
        Object.hasOwn(input, 'name') && normalizedName(input.name) === null ||
        Object.hasOwn(input, 'policy') && !isExportHistoryRetentionPolicy(input.policy) ||
        Object.hasOwn(input, 'spikeThreshold') && input.spikeThreshold !== null &&
          !isExportRetentionSpikeThreshold(input.spikeThreshold)) {
      throw new PublicError('导出历史保留档案更新参数无效');
    }
    return { action, expectedStateRevision, expectedRevision: input.expectedRevision, id: input.id,
      ...(Object.hasOwn(input, 'name') ? { name: normalizedName(input.name)! } : {}),
      ...(Object.hasOwn(input, 'policy') ? { policy: normalizeExportHistoryRetentionPolicy(input.policy as ExportHistoryRetentionPolicy) } : {}),
      ...(Object.hasOwn(input, 'spikeThreshold') ? { spikeThreshold: input.spikeThreshold === null ? null :
        normalizeExportRetentionSpikeThreshold(input.spikeThreshold as ExportRetentionSpikeThreshold) } : {}) };
  }
  if (action === 'delete' && exactKeys(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'confirmed']) &&
      isPositiveInteger(input.expectedRevision) && typeof input.id === 'string' && profileIdPattern.test(input.id) &&
      input.confirmed === true) {
    return { action, expectedStateRevision, expectedRevision: input.expectedRevision, id: input.id, confirmed: true };
  }
  if (action === 'delete' && isRecord(input) && input.confirmed !== true) {
    throw new PublicError('删除导出历史保留档案需要显式确认');
  }
  throw new PublicError('导出历史保留档案参数无效');
}

export function updateExportRetentionProfiles(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  const command = parseExportRetentionProfileCommand(commandInput);
  const read = readExportRetentionProfiles(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝写入');
  const current = read.state;
  if (command.expectedStateRevision !== current.revision) throw new PublicError('导出历史保留档案版本冲突，请重新读取');
  if (command.action === 'create') {
    if (current.profiles.length >= EXPORT_RETENTION_PROFILE_LIMITS.profiles) throw new PublicError('导出历史保留档案数量已达上限');
    if (current.profiles.some(profile => nameKey(profile.name) === nameKey(command.name))) {
      throw new PublicError('导出历史保留档案名称已存在');
    }
    if (current.nextId >= Number.MAX_SAFE_INTEGER || current.revision >= Number.MAX_SAFE_INTEGER) {
      throw new PublicError('导出历史保留档案版本已达上限');
    }
    const id = `retention-${current.nextId.toString(36)}`;
    const profile: ExportRetentionProfile = { id, name: command.name, revision: 1, createdAt: nowMs, updatedAt: nowMs,
      policy: command.policy, ...('spikeThreshold' in command ? { spikeThreshold: command.spikeThreshold } : {}) };
    const state = { ...current, revision: current.revision + 1, nextId: current.nextId + 1,
      profiles: [...current.profiles, profile] };
    if (encodedSize(state) > EXPORT_RETENTION_PROFILE_LIMITS.profileBytes) throw new PublicError('导出历史保留档案容量已达上限');
    return { state, changed: true, result: { action: command.action, stateRevision: state.revision, profile } };
  }
  const index = current.profiles.findIndex(profile => profile.id === command.id);
  if (index < 0) throw new PublicError('导出历史保留档案不存在');
  const prior = current.profiles[index]!;
  if (prior.revision !== command.expectedRevision) throw new PublicError('导出历史保留档案版本冲突，请重新读取');
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('导出历史保留档案版本已达上限');
  if (command.action === 'delete') {
    const profiles = current.profiles.filter(profile => profile.id !== command.id);
    const state = { ...current, revision: current.revision + 1, profiles };
    return { state, changed: true, result: { action: command.action, stateRevision: state.revision, id: prior.id,
      deletedRevision: prior.revision } };
  }
  const name = command.name ?? prior.name;
  const policy = command.policy ?? prior.policy;
  const spikeThreshold = command.spikeThreshold === undefined ? prior.spikeThreshold : command.spikeThreshold ?? undefined;
  if (current.profiles.some(profile => profile.id !== prior.id && nameKey(profile.name) === nameKey(name))) {
    throw new PublicError('导出历史保留档案名称已存在');
  }
  if (prior.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('导出历史保留档案版本已达上限');
  if (name === prior.name && JSON.stringify(policy) === JSON.stringify(prior.policy) &&
      JSON.stringify(spikeThreshold) === JSON.stringify(prior.spikeThreshold)) {
    throw new PublicError('导出历史保留档案没有任何变更');
  }
  const profile = { ...prior, name, policy: normalizeExportHistoryRetentionPolicy(policy),
    revision: prior.revision + 1, updatedAt: nowMs };
  if (spikeThreshold === undefined) delete profile.spikeThreshold;
  else profile.spikeThreshold = spikeThreshold;
  const profiles = current.profiles.map(item => item.id === prior.id ? profile : item);
  const state = { ...current, revision: current.revision + 1, profiles };
  if (encodedSize(state) > EXPORT_RETENTION_PROFILE_LIMITS.profileBytes) throw new PublicError('导出历史保留档案容量已达上限');
  return { state, changed: true, result: { action: command.action, stateRevision: state.revision, profile } };
}

export function exportRetentionPolicySimulation(state: ExportExecutionHistoryState, policyInput: ExportHistoryRetentionPolicy,
  asOf: number) {
  const policy = normalizeExportHistoryRetentionPolicy(policyInput);
  const ageCutoffBefore = policy.maxAgeDays === undefined ? null : Math.max(0, asOf - policy.maxAgeDays * 86_400_000);
  let ageEligibleCount = 0;
  if (ageCutoffBefore !== null) {
    for (const entry of state.entries) {
      if (entry.at >= ageCutoffBefore) break;
      ageEligibleCount++;
    }
  }
  const countEligibleCount = policy.maxEntries === undefined ? 0 : Math.max(0, state.entries.length - policy.maxEntries);
  const requestedThroughId = Math.max(state.entries[ageEligibleCount - 1]?.id ?? 0,
    state.entries[countEligibleCount - 1]?.id ?? 0);
  const removeCount = state.entries.filter(entry => entry.id <= requestedThroughId).length;
  const byFormat = formats.map(format => {
    const currentCount = state.entries.filter(entry => entry.format === format).length;
    const formatRemoveCount = state.entries.filter(entry => entry.format === format && entry.id <= requestedThroughId).length;
    return { format, currentCount, removeCount: formatRemoveCount, retainedCount: currentCount - formatRemoveCount };
  });
  return { policy, evaluatedAt: asOf, ageCutoffBefore, ageEligibleCount, countEligibleCount,
    requestedThroughId, currentCount: state.entries.length, removeCount, retainedCount: state.entries.length - removeCount,
    byFormat };
}

function validDay(value: unknown) {
  if (typeof value !== 'string' || !dayPattern.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isSafeInteger(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function validImpact(value: unknown): value is ExportRetentionFormatImpact {
  return isRecord(value) && exactKeys(value, ['format', 'currentCount', 'removeCount', 'retainedCount']) &&
    formats.includes(value.format as ExportCompatibilityFormat) && isNonNegativeInteger(value.currentCount) &&
    isNonNegativeInteger(value.removeCount) && isNonNegativeInteger(value.retainedCount) &&
    value.removeCount + value.retainedCount === value.currentCount;
}

function validTrend(value: unknown, day: string): value is NonNullable<ExportRetentionProfileEvaluation['trend']> {
  return isRecord(value) && exactKeys(value, ['previousDay', 'previousProfileRevision', 'removeCountDelta', 'retainedCountDelta']) &&
    typeof value.previousDay === 'string' && validDay(value.previousDay) && value.previousDay < day &&
    isPositiveInteger(value.previousProfileRevision) &&
    isSafeInteger(value.removeCountDelta) && isSafeInteger(value.retainedCountDelta) &&
    Math.abs(value.removeCountDelta) <= EXPORT_EXECUTION_HISTORY_LIMITS.entries &&
    Math.abs(value.retainedCountDelta) <= EXPORT_EXECUTION_HISTORY_LIMITS.entries;
}

function validTrendBaseline(value: unknown, day: string, removeCount: number, retainedCount: number) {
  if (value === null) return true;
  if (!validTrend(value, day)) return false;
  const previousRemoveCount = removeCount - value.removeCountDelta;
  const previousRetainedCount = retainedCount - value.retainedCountDelta;
  return previousRemoveCount >= 0 && previousRemoveCount <= EXPORT_EXECUTION_HISTORY_LIMITS.entries &&
    previousRetainedCount >= 0 && previousRetainedCount <= EXPORT_EXECUTION_HISTORY_LIMITS.entries &&
    previousRemoveCount + previousRetainedCount <= EXPORT_EXECUTION_HISTORY_LIMITS.entries;
}

function validEvaluation(value: unknown, day: string, nowMs: number): value is ExportRetentionEvaluationDay {
  if (!isRecord(value) || !exactKeys(value, ['day', 'asOf', 'profiles']) || value.day !== day ||
      !isNonNegativeInteger(value.asOf) || value.asOf > nowMs || new Date(value.asOf).toISOString().slice(0, 10) !== day ||
      !Array.isArray(value.profiles) || value.profiles.length > EXPORT_RETENTION_PROFILE_LIMITS.profiles) return false;
  const profileIds = new Set<string>();
  for (const candidate of value.profiles) {
    if (!isRecord(candidate) || !(exactKeys(candidate, ['profileId', 'profileName', 'profileRevision', 'policy', 'historySequence',
      'partial', 'currentCount', 'removeCount', 'retainedCount', 'throughId', 'byFormat', 'trend']) ||
      exactKeys(candidate, ['profileId', 'profileName', 'profileRevision', 'policy', 'spikeThreshold', 'historySequence',
        'partial', 'currentCount', 'removeCount', 'retainedCount', 'throughId', 'byFormat', 'trend'])) ||
        typeof candidate.profileId !== 'string' || !profileIdPattern.test(candidate.profileId) ||
        profileIds.has(candidate.profileId) || typeof candidate.profileName !== 'string' ||
        normalizedName(candidate.profileName) !== candidate.profileName ||
        !isPositiveInteger(candidate.profileRevision) || !isExportHistoryRetentionPolicy(candidate.policy) ||
        Object.hasOwn(candidate, 'spikeThreshold') && !isExportRetentionSpikeThreshold(candidate.spikeThreshold) ||
        !isNonNegativeInteger(candidate.historySequence) || typeof candidate.partial !== 'boolean' ||
        !isNonNegativeInteger(candidate.currentCount) || !isNonNegativeInteger(candidate.removeCount) ||
        !isNonNegativeInteger(candidate.retainedCount) || candidate.removeCount + candidate.retainedCount !== candidate.currentCount ||
        candidate.currentCount > EXPORT_EXECUTION_HISTORY_LIMITS.entries ||
        candidate.partial !== (candidate.historySequence > candidate.currentCount) ||
        candidate.removeCount > candidate.historySequence || !isNonNegativeInteger(candidate.throughId) ||
        candidate.throughId > candidate.historySequence ||
        !Array.isArray(candidate.byFormat) || candidate.byFormat.length !== formats.length ||
        !candidate.byFormat.every(validImpact) || candidate.byFormat.some((impact, index) => impact.format !== formats[index]) ||
        !validTrendBaseline(candidate.trend, day, candidate.removeCount, candidate.retainedCount)) return false;
    const formatCurrent = (candidate.byFormat as ExportRetentionFormatImpact[]).reduce((total, impact) => total + impact.currentCount, 0);
    const formatRemove = (candidate.byFormat as ExportRetentionFormatImpact[]).reduce((total, impact) => total + impact.removeCount, 0);
    if (formatCurrent !== candidate.currentCount || formatRemove !== candidate.removeCount) return false;
    profileIds.add(candidate.profileId);
  }
  return true;
}

export function readExportRetentionEvaluations(input: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs)) return { state: emptyEvaluations(), degraded: true };
  if (input === undefined) return { state: emptyEvaluations(), degraded: false };
  if (input === null) return { state: emptyEvaluations(), degraded: true };
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'reports']) || input.schema !== evaluationSchema ||
      input.version !== 1 || !Array.isArray(input.reports) || input.reports.length > EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays ||
      encodedSize(input) > EXPORT_RETENTION_PROFILE_LIMITS.evaluationBytes) return { state: emptyEvaluations(), degraded: true };
  const reports = input.reports as unknown[];
  let priorDay = '';
  for (const report of reports) {
    if (!isRecord(report) || !validEvaluation(report, String(report.day), nowMs) || report.day <= priorDay) {
      return { state: emptyEvaluations(), degraded: true };
    }
    priorDay = String(report.day);
  }
  return { state: { schema: evaluationSchema, version: 1 as const, reports: structuredClone(reports) as ExportRetentionEvaluationDay[] }, degraded: false };
}

export function evaluateExportRetentionProfiles(historyInput: unknown, profilesInput: unknown, evaluationsInput: unknown,
  asOf = Date.now()) {
  if (!validNow(asOf)) throw new PublicError('导出历史评估时刻无效');
  const history = readExportExecutionHistory(historyInput, asOf);
  if (history.degraded) throw new PublicError('导出执行历史存储损坏，拒绝评估');
  const profiles = readExportRetentionProfiles(profilesInput, asOf);
  if (profiles.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝评估');
  const evaluations = readExportRetentionEvaluations(evaluationsInput, asOf);
  if (evaluations.degraded) throw new PublicError('导出历史评估报告存储损坏，拒绝覆盖');
  const day = new Date(asOf).toISOString().slice(0, 10);
  const previousDay = [...evaluations.state.reports].reverse().find(report => report.day < day) ?? null;
  const previousById = new Map(previousDay?.profiles.map(profile => [profile.profileId, profile]) ?? []);
  const reportProfiles = [...profiles.state.profiles].sort((left, right) => left.id.localeCompare(right.id)).map(profile => {
    const simulation = exportRetentionPolicySimulation(history.state, profile.policy, asOf);
    const previous = previousById.get(profile.id);
    return { profileId: profile.id, profileName: profile.name, profileRevision: profile.revision,
      policy: normalizeExportHistoryRetentionPolicy(profile.policy),
      spikeThreshold: normalizeExportRetentionSpikeThreshold(profile.spikeThreshold), historySequence: history.state.sequence,
      partial: history.partial, currentCount: simulation.currentCount, removeCount: simulation.removeCount,
      retainedCount: simulation.retainedCount, throughId: simulation.requestedThroughId, byFormat: simulation.byFormat,
      trend: previous ? { previousDay: previousDay!.day, previousProfileRevision: previous.profileRevision,
        removeCountDelta: simulation.removeCount - previous.removeCount,
        retainedCountDelta: simulation.retainedCount - previous.retainedCount } : null };
  });
  const report: ExportRetentionEvaluationDay = { day, asOf, profiles: reportProfiles };
  const retainedReports = evaluations.state.reports.filter(item => item.day !== day);
  retainedReports.push(report);
  retainedReports.sort((left, right) => left.day.localeCompare(right.day));
  while (retainedReports.length > EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays ||
      encodedSize({ schema: evaluationSchema, version: 1, reports: retainedReports }) > EXPORT_RETENTION_PROFILE_LIMITS.evaluationBytes) {
    if (retainedReports.length <= 1) throw new PublicError('导出历史评估报告容量超限，拒绝写入');
    retainedReports.shift();
  }
  const state: ExportRetentionEvaluationState = { schema: evaluationSchema, version: 1, reports: retainedReports };
  return { state, changed: JSON.stringify(state) !== JSON.stringify(evaluations.state), result: structuredClone(report) };
}

export function nextExportRetentionEvaluationAt(profilesInput: unknown, evaluationsInput: unknown, nowMs = Date.now(), retryAt?: number) {
  const profiles = readExportRetentionProfiles(profilesInput, nowMs);
  const evaluations = readExportRetentionEvaluations(evaluationsInput, nowMs);
  if (profiles.degraded || evaluations.degraded || profiles.state.profiles.length === 0) return Number.POSITIVE_INFINITY;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const hasToday = evaluations.state.reports.some(report => report.day === today);
  if (!hasToday) return Math.max(nowMs, Number.isFinite(retryAt) ? retryAt! : nowMs);
  const tomorrow = new Date(nowMs);
  tomorrow.setUTCHours(0, 0, 0, 0);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return tomorrow.getTime();
}

export function parseExportRetentionProfileQuery(params: URLSearchParams): ExportRetentionProfileQuery {
  const allowed = new Set(['days', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const daysText = params.get('days') ?? '30';
  const format = params.get('format') ?? 'json';
  if (invalid || params.getAll('days').length > 1 || params.getAll('format').length > 1 ||
      !/^(?:[1-9]|[12]\d|30)$/.test(daysText) || !['json', 'ndjson', 'csv'].includes(format)) {
    throw new PublicError('导出历史评估查询参数无效');
  }
  return { days: Number(daysText), format: format as ExportRetentionProfileQuery['format'] };
}

export function exportRetentionEvaluationReport(input: unknown, query: ExportRetentionProfileQuery, nowMs = Date.now()) {
  if (!isNonNegativeInteger(query.days) || query.days < 1 || query.days > EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays ||
      !['json', 'ndjson', 'csv'].includes(query.format)) throw new PublicError('导出历史评估查询参数无效');
  const read = readExportRetentionEvaluations(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史评估报告存储损坏，拒绝导出');
  const reports = read.state.reports.slice(-query.days);
  const result = { schema: evaluationSchema, version: 1, historyLimitDays: EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays,
    reportCount: reports.length, reports };
  const csvCell = (value: unknown) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const normalized = String(text ?? '');
    const safe = typeof value === 'string' && /^[\s]*[=+@-]/u.test(normalized) ? `'${normalized}` : normalized;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  if (query.format === 'json') return { ...result, text: JSON.stringify(result), contentType: 'application/json; charset=utf-8',
    filename: 'subhub-export-retention-evaluations.json' };
  if (query.format === 'ndjson') {
    const text = reports.map(report => JSON.stringify({ type: 'evaluation', schema: evaluationSchema, version: 1, ...report })).join('\n');
    return { ...result, text, contentType: 'application/x-ndjson; charset=utf-8',
      filename: 'subhub-export-retention-evaluations.ndjson' };
  }
  const headers = ['day', 'asOf', 'profileId', 'profileName', 'profileRevision', 'maxAgeDays', 'maxEntries', 'spikeThreshold', 'historySequence',
    'partial', 'currentCount', 'removeCount', 'retainedCount', 'throughId', 'previousDay', 'previousProfileRevision',
    'removeCountDelta', 'retainedCountDelta', 'byFormat'];
  const rows = [headers.map(csvCell).join(',')];
  for (const report of reports) for (const profile of report.profiles) {
    rows.push([report.day, new Date(report.asOf).toISOString(), profile.profileId, profile.profileName, profile.profileRevision,
      profile.policy.maxAgeDays ?? '', profile.policy.maxEntries ?? '', profile.spikeThreshold ?? normalizeExportRetentionSpikeThreshold(),
      profile.historySequence, profile.partial,
      profile.currentCount, profile.removeCount, profile.retainedCount, profile.throughId,
      profile.trend?.previousDay ?? '', profile.trend?.previousProfileRevision ?? '', profile.trend?.removeCountDelta ?? '',
      profile.trend?.retainedCountDelta ?? '', profile.byFormat].map(csvCell).join(','));
  }
  return { ...result, text: rows.join('\r\n'), contentType: 'text/csv; charset=utf-8',
    filename: 'subhub-export-retention-evaluations.csv' };
}

export function parseExportRetentionEvaluationTrendQuery(params: URLSearchParams): ExportRetentionEvaluationTrendQuery {
  const allowed = new Set(['profileId', 'days', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const profileId = params.get('profileId') ?? '';
  const daysText = params.get('days') ?? '30';
  const format = params.get('format') ?? 'json';
  if (invalid || params.getAll('profileId').length !== 1 || !profileIdPattern.test(profileId) ||
      params.getAll('days').length > 1 || params.getAll('format').length > 1 ||
      !/^(?:[1-9]|[12]\d|30)$/.test(daysText) || !['json', 'ndjson', 'csv'].includes(format)) {
    throw new PublicError('导出历史保留档案趋势查询参数无效');
  }
  return { profileId, days: Number(daysText), format: format as ExportRetentionEvaluationTrendQuery['format'] };
}

export function exportRetentionEvaluationTrends(input: unknown, query: ExportRetentionEvaluationTrendQuery,
  nowMs = Date.now()) {
  if (!profileIdPattern.test(query.profileId) || !isPositiveInteger(query.days) ||
      query.days > EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays || !['json', 'ndjson', 'csv'].includes(query.format)) {
    throw new PublicError('导出历史保留档案趋势查询参数无效');
  }
  const read = readExportRetentionEvaluations(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史评估报告存储损坏，拒绝导出趋势');
  const previous = new Map<string, ExportRetentionProfileEvaluation>();
  const previousDayById = new Map<string, string>();
  const points: Array<Record<string, unknown>> = [];
  const selectedDays = new Set(read.state.reports.slice(-query.days).map(report => report.day));
  for (const report of read.state.reports) {
    const profile = report.profiles.find(item => item.profileId === query.profileId);
    if (!profile) {
      previous.delete(query.profileId);
      previousDayById.delete(query.profileId);
      continue;
    }
    const prior = previous.get(profile.profileId);
    const firstRetainedDay = read.state.reports[0]?.day ?? report.day;
    const retainedTrendBaseline = !prior && profile.trend && profile.trend.previousDay < firstRetainedDay
      ? { day: profile.trend.previousDay, revision: profile.trend.previousProfileRevision,
        removeCount: profile.removeCount - profile.trend.removeCountDelta,
        retainedCount: profile.retainedCount - profile.trend.retainedCountDelta } : null;
    const priorCodes = prior ? retentionEvaluationAnomalyCodes(prior) : null;
    const anomalyCodes = retentionEvaluationAnomalyCodes(profile);
    const delta = prior ? profile.removeCount - prior.removeCount : retainedTrendBaseline
      ? profile.removeCount - retainedTrendBaseline.removeCount : null;
    const decision = decideExportRetentionSpike(profile.removeCount, delta, profile.spikeThreshold);
    const previousCodes = priorCodes ?? [];
    const point = {
      day: report.day,
      asOf: report.asOf,
      profileId: profile.profileId,
      profileRevision: profile.profileRevision,
      spikeThreshold: decision.threshold,
      currentCount: profile.currentCount,
      removeCount: profile.removeCount,
      retainedCount: profile.retainedCount,
      byFormat: profile.byFormat,
      comparison: prior || retainedTrendBaseline ? {
        previousDay: prior ? previousDayById.get(profile.profileId) ?? null : retainedTrendBaseline!.day,
        previousProfileRevision: prior?.profileRevision ?? retainedTrendBaseline!.revision,
        previousRemoveCount: prior?.removeCount ?? retainedTrendBaseline!.removeCount,
        removeCountDelta: delta,
        retainedCountDelta: prior ? profile.retainedCount - prior.retainedCount :
          profile.retainedCount - retainedTrendBaseline!.retainedCount,
        requiredSpikeDelta: decision.requiredDelta,
        spikeRule: `removeCount>=${decision.threshold.minimumRemovals} && delta>=max(${decision.threshold.minimumDelta},ceil(previousRemoveCount*${decision.threshold.increasePercent}/100))`,
        spike: decision.spike,
      } : null,
      anomalyCodes,
      anomalyCodeChanges: prior ? {
        added: anomalyCodes.filter(code => !previousCodes.includes(code)),
        cleared: previousCodes.filter(code => !anomalyCodes.includes(code)),
      } : null,
    };
    if (selectedDays.has(report.day)) points.push(point);
    previous.set(profile.profileId, profile);
    previousDayById.set(profile.profileId, report.day);
  }
  const result = { schema: 'subhub.export-retention-evaluation-trends.v1', version: 1, profileId: query.profileId,
    requestedReports: query.days, historyLimitDays: EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays,
    historyTruncated: read.state.reports.length >= EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays ||
      read.state.reports.some(report => report.profiles.some(profile => profile.profileId === query.profileId &&
        profile.trend !== null && profile.trend.previousDay < (read.state.reports[0]?.day ?? report.day))),
    spikeThreshold: (points.at(-1) as { spikeThreshold?: ExportRetentionSpikeThreshold } | undefined)?.spikeThreshold ??
      normalizeExportRetentionSpikeThreshold(),
    pointCount: points.length, points };
  const csvCell = (value: unknown) => `"${String(typeof value === 'string' ? value : JSON.stringify(value) ?? '').replaceAll('"', '""')}"`;
  if (query.format === 'json') return { ...result, text: JSON.stringify(result), contentType: 'application/json; charset=utf-8',
    filename: `subhub-export-retention-trend-${query.profileId}.json` };
  if (query.format === 'ndjson') {
    const lines = [JSON.stringify({ type: 'metadata', schema: result.schema, version: result.version, profileId: result.profileId,
      requestedReports: result.requestedReports, historyLimitDays: result.historyLimitDays,
      historyTruncated: result.historyTruncated, spikeThreshold: result.spikeThreshold })];
    lines.push(...points.map(point => JSON.stringify({ type: 'point', ...point })));
    return { ...result, text: lines.join('\n'), contentType: 'application/x-ndjson; charset=utf-8',
      filename: `subhub-export-retention-trend-${query.profileId}.ndjson` };
  }
  const headers = ['day', 'asOf', 'profileId', 'profileRevision', 'spikeThreshold', 'currentCount', 'removeCount', 'retainedCount',
    'previousDay', 'previousProfileRevision', 'previousRemoveCount', 'removeCountDelta', 'retainedCountDelta',
    'requiredSpikeDelta', 'spike', 'anomalyCodes', 'anomalyCodeChanges', 'byFormat'];
  const rows = [headers.map(csvCell).join(',')];
  for (const point of points) {
    const comparison = point.comparison as Record<string, unknown> | null;
    rows.push([point.day, new Date(Number(point.asOf)).toISOString(), point.profileId, point.profileRevision, point.spikeThreshold,
      point.currentCount, point.removeCount, point.retainedCount, comparison?.previousDay ?? '',
      comparison?.previousProfileRevision ?? '', comparison?.previousRemoveCount ?? '', comparison?.removeCountDelta ?? '',
      comparison?.retainedCountDelta ?? '', comparison?.requiredSpikeDelta ?? '', comparison?.spike ?? '', point.anomalyCodes,
      point.anomalyCodeChanges, point.byFormat].map(csvCell).join(','));
  }
  return { ...result, text: rows.join('\r\n'), contentType: 'text/csv; charset=utf-8',
    filename: `subhub-export-retention-trend-${query.profileId}.csv` };
}

function retentionEvaluationAnomalyCodes(profile: ExportRetentionProfileEvaluation) {
  const codes: string[] = [];
  if (profile.historySequence === 0) codes.push('EXPORT_RETENTION_ANOMALY:empty_history');
  if (profile.trend) {
    if (decideExportRetentionSpike(profile.removeCount, profile.trend.removeCountDelta, profile.spikeThreshold).spike) {
      codes.push('EXPORT_RETENTION_ANOMALY:remove_spike');
    }
  }
  return codes;
}
