import { isExportHistoryRetentionPolicy, normalizeExportHistoryRetentionPolicy,
  EXPORT_RETENTION_PROFILE_LIMITS, isExportRetentionSpikeThreshold, normalizeExportRetentionSpikeThreshold,
  readExportRetentionProfiles,
  type ExportHistoryRetentionPolicy, type ExportRetentionProfile, type ExportRetentionSpikeThreshold,
  type ExportRetentionProfileState } from './export-retention-profiles';
import { PublicError, textEncoder } from './util';

export type ExportRetentionProfileHistorySource = 'baseline' | 'create' | 'update' | 'delete' | 'import' | 'rollback';
export type ExportRetentionProfileHistoryField = 'baseline' | 'created' | 'deleted' | 'metadata' | 'name' |
  'policy' | 'rollback' | 'spikeThreshold';

export interface ExportRetentionProfileSnapshot {
  id: string;
  name: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  policy: ExportHistoryRetentionPolicy;
  spikeThreshold?: ExportRetentionSpikeThreshold;
}

export interface ExportRetentionProfileHistoryEntry {
  sequence: number;
  profileId: string;
  profileRevision: number;
  at: number;
  source: ExportRetentionProfileHistorySource;
  deleted: boolean;
  changedFields: ExportRetentionProfileHistoryField[];
  snapshot: ExportRetentionProfileSnapshot;
}

export interface ExportRetentionProfileHistoryState {
  schema: 'subhub.export-retention-profile-history.v1';
  version: 1;
  revision: number;
  entries: ExportRetentionProfileHistoryEntry[];
}

export interface ExportRetentionProfileHistoryQuery {
  id: string;
  limit: number;
  before?: number;
  compareSequence?: number;
}

export interface ExportRetentionProfileRollbackCommand {
  action: 'rollback';
  confirmed: true;
  id: string;
  sequence: number;
  expectedStateRevision: number;
  expectedHistoryRevision: number;
  expectedRevision: number | null;
}

export const EXPORT_RETENTION_PROFILE_HISTORY_LIMITS = Object.freeze({
  entries: 256,
  versionsPerProfile: 16,
  pageSize: 50,
  bytes: 128 * 1024,
});

const schema = 'subhub.export-retention-profile-history.v1' as const;
const sources = new Set<ExportRetentionProfileHistorySource>(['baseline', 'create', 'update', 'delete', 'import', 'rollback']);
const fields = new Set<ExportRetentionProfileHistoryField>(['baseline', 'created', 'deleted', 'metadata', 'name', 'policy',
  'rollback', 'spikeThreshold']);
const profileIdPattern = /^retention-[1-9a-z][0-9a-z]{0,12}$/;
const emptyHistory = (): ExportRetentionProfileHistoryState => ({ schema, version: 1, revision: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length &&
  Object.keys(value).every(key => keys.includes(key));
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isNonNegativeInteger = (value: unknown): value is number => isSafeInteger(value) && Number(value) >= 0;
const isPositiveInteger = (value: unknown): value is number => isSafeInteger(value) && Number(value) > 0;

function encodedSize(value: unknown) {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? Number.POSITIVE_INFINITY : textEncoder.encode(text).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function normalizeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC').trim();
  if (!name || [...name].length > EXPORT_RETENTION_PROFILE_LIMITS.nameLength || /[\u0000-\u001f\u007f]/u.test(name)) return null;
  return name;
}

function nameKey(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('en-US');
}

function validSnapshot(value: unknown, nowMs: number): value is ExportRetentionProfileSnapshot {
  return isRecord(value) && (exactKeys(value, ['id', 'name', 'revision', 'createdAt', 'updatedAt', 'policy']) ||
      exactKeys(value, ['id', 'name', 'revision', 'createdAt', 'updatedAt', 'policy', 'spikeThreshold'])) &&
    typeof value.id === 'string' && profileIdPattern.test(value.id) && typeof value.name === 'string' &&
    normalizeName(value.name) === value.name &&
    isPositiveInteger(value.revision) && isNonNegativeInteger(value.createdAt) && value.createdAt <= nowMs &&
    isNonNegativeInteger(value.updatedAt) && value.updatedAt >= value.createdAt && value.updatedAt <= nowMs &&
    isExportHistoryRetentionPolicy(value.policy) && (!Object.hasOwn(value, 'spikeThreshold') ||
      isExportRetentionSpikeThreshold(value.spikeThreshold));
}

function validEntry(value: unknown, priorSequence: number, nowMs: number): value is ExportRetentionProfileHistoryEntry {
  if (!isRecord(value) || !exactKeys(value, ['sequence', 'profileId', 'profileRevision', 'at', 'source', 'deleted',
    'changedFields', 'snapshot']) || !isPositiveInteger(value.sequence) || value.sequence <= priorSequence ||
      typeof value.profileId !== 'string' || !profileIdPattern.test(value.profileId) ||
      !isPositiveInteger(value.profileRevision) || !isNonNegativeInteger(value.at) || value.at > nowMs ||
      !sources.has(value.source as ExportRetentionProfileHistorySource) || typeof value.deleted !== 'boolean' ||
      !Array.isArray(value.changedFields) || !value.changedFields.length ||
      !value.changedFields.every(field => fields.has(field as ExportRetentionProfileHistoryField)) ||
      new Set(value.changedFields).size !== value.changedFields.length || !validSnapshot(value.snapshot, nowMs) ||
      value.snapshot.id !== value.profileId || value.snapshot.revision !== value.profileRevision ||
      value.at < value.snapshot.updatedAt || value.source === 'delete' && !value.deleted ||
      value.deleted && !['delete', 'import'].includes(String(value.source)) || value.source === 'create' && value.deleted ||
      value.source === 'rollback' && value.deleted || value.source === 'baseline' &&
        (value.deleted || value.changedFields.length !== 1 || value.changedFields[0] !== 'baseline') ||
      value.source === 'delete' && (value.changedFields.length !== 1 || value.changedFields[0] !== 'deleted') ||
      value.source === 'rollback' && !value.changedFields.includes('rollback')) return false;
  return true;
}

export function readExportRetentionProfileHistory(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyHistory(), degraded: true });
  if (!isNonNegativeInteger(nowMs) || nowMs > 8_640_000_000_000_000) return fail();
  if (input === undefined) return { state: emptyHistory(), degraded: false };
  if (input === null) return fail();
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'revision', 'entries']) || input.schema !== schema ||
      input.version !== 1 || !isNonNegativeInteger(input.revision) || !Array.isArray(input.entries) ||
      input.entries.length > EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.entries ||
      encodedSize(input) > EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.bytes) return fail();
  const entries = input.entries as unknown[];
  let sequence = 0;
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (!validEntry(entry, sequence, nowMs) || entry.sequence > input.revision) return fail();
    sequence = entry.sequence;
    counts.set(entry.profileId, (counts.get(entry.profileId) ?? 0) + 1);
    if (counts.get(entry.profileId)! > EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.versionsPerProfile) return fail();
  }
  if (input.revision !== sequence || input.revision === 0 && entries.length > 0) return fail();
  return { state: structuredClone(input) as unknown as ExportRetentionProfileHistoryState, degraded: false };
}

function snapshot(profile: ExportRetentionProfile): ExportRetentionProfileSnapshot {
  return { id: profile.id, name: profile.name, revision: profile.revision, createdAt: profile.createdAt,
    updatedAt: profile.updatedAt, policy: normalizeExportHistoryRetentionPolicy(profile.policy),
    ...(profile.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(profile.spikeThreshold) } : {}) };
}

function profileMap(state: ExportRetentionProfileState) {
  return new Map(state.profiles.map(profile => [profile.id, profile]));
}

function ensureProfileHistoryMatchesState(profiles: ExportRetentionProfileState, history: ExportRetentionProfileHistoryState) {
  const currentById = profileMap(profiles);
  const latestById = new Map<string, ExportRetentionProfileHistoryEntry>();
  for (const entry of history.entries) latestById.set(entry.profileId, entry);
  for (const [id, entry] of latestById) {
    const current = currentById.get(id);
    if (entry.deleted) {
      if (current) throw new PublicError('导出历史保留档案版本历史存储损坏或状态不一致，拒绝继续');
      continue;
    }
    if (!current || JSON.stringify(snapshot(current)) !== JSON.stringify(entry.snapshot)) {
      throw new PublicError('导出历史保留档案版本历史存储损坏或状态不一致，拒绝继续');
    }
  }
}

function changedFields(before: ExportRetentionProfile | null, after: ExportRetentionProfile | null,
  source: ExportRetentionProfileHistorySource): ExportRetentionProfileHistoryField[] {
  if (!before) return [...['created', 'name', 'policy'] as ExportRetentionProfileHistoryField[],
    ...(after?.spikeThreshold ? ['spikeThreshold' as const] : []), ...(source === 'rollback' ? ['rollback' as const] : [])].sort();
  if (!after) return ['deleted'];
  const changed = new Set<ExportRetentionProfileHistoryField>();
  if (before.name !== after.name) changed.add('name');
  if (JSON.stringify(before.policy) !== JSON.stringify(after.policy)) changed.add('policy');
  if (JSON.stringify(before.spikeThreshold) !== JSON.stringify(after.spikeThreshold)) changed.add('spikeThreshold');
  if (before.createdAt !== after.createdAt) changed.add('created');
  if (!changed.size) changed.add('metadata');
  if (source === 'rollback') changed.add('rollback');
  return [...changed].sort();
}

function appendEntries(state: ExportRetentionProfileHistoryState, incoming: ExportRetentionProfileHistoryEntry[]) {
  const entries = [...state.entries, ...incoming];
  while (entries.length > EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.entries) entries.shift();
  for (const profileId of new Set(entries.map(entry => entry.profileId))) {
    const matching = entries.filter(entry => entry.profileId === profileId);
    const excess = matching.length - EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.versionsPerProfile;
    if (excess > 0) {
      const remove = new Set(matching.slice(0, excess).map(entry => entry.sequence));
      for (let index = entries.length - 1; index >= 0; index--) if (remove.has(entries[index]!.sequence)) entries.splice(index, 1);
    }
  }
  let next: ExportRetentionProfileHistoryState = { schema, version: 1, revision: incoming.at(-1)?.sequence ?? state.revision, entries };
  while (encodedSize(next) > EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.bytes && next.entries.length > 1) {
    next = { ...next, entries: next.entries.slice(1) };
  }
  if (encodedSize(next) > EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.bytes) {
    throw new PublicError('导出历史保留档案版本历史容量超限，拒绝写入');
  }
  return next;
}

function createEntry(sequence: number, profile: ExportRetentionProfile, at: number, source: ExportRetentionProfileHistorySource,
  deleted: boolean, changed: ExportRetentionProfileHistoryField[]): ExportRetentionProfileHistoryEntry {
  return { sequence, profileId: profile.id, profileRevision: profile.revision, at, source, deleted,
    changedFields: changed, snapshot: snapshot(profile) };
}

export function appendExportRetentionProfileHistory(historyInput: unknown, beforeInput: unknown, afterInput: unknown,
  source: Exclude<ExportRetentionProfileHistorySource, 'baseline'>, nowMs = Date.now()) {
  const before = readExportRetentionProfiles(beforeInput, nowMs);
  const after = readExportRetentionProfiles(afterInput, nowMs);
  if (before.degraded || after.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝记录版本');
  const history = readExportRetentionProfileHistory(historyInput, nowMs);
  if (history.degraded) throw new PublicError('导出历史保留档案版本历史存储损坏，拒绝覆盖');
  let state = history.state;
  if (state.entries.length) ensureProfileHistoryMatchesState(before.state, state);
  const pending: ExportRetentionProfileHistoryEntry[] = [];
  let sequence = state.revision;
  const beforeProfiles = profileMap(before.state);
  const afterProfiles = profileMap(after.state);
  const ids = [...new Set([...beforeProfiles.keys(), ...afterProfiles.keys()])].sort();
  const recordedProfiles = new Set(state.entries.map(entry => entry.profileId));
  for (const id of ids) {
    const profile = beforeProfiles.get(id);
    const next = afterProfiles.get(id);
    if (!profile || recordedProfiles.has(id) || next && JSON.stringify(profile) === JSON.stringify(next)) continue;
    if (sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('导出历史保留档案版本历史序号已达上限');
    sequence++;
    pending.push(createEntry(sequence, profile, profile.updatedAt, 'baseline', false, ['baseline']));
    recordedProfiles.add(id);
  }
  for (const id of ids) {
    const prior = beforeProfiles.get(id) ?? null;
    const next = afterProfiles.get(id) ?? null;
    if (prior && next && JSON.stringify(prior) === JSON.stringify(next)) continue;
    if (sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('导出历史保留档案版本历史序号已达上限');
    sequence++;
    const record = next ?? prior;
    if (!record) continue;
    pending.push(createEntry(sequence, record, next ? nowMs : Math.max(nowMs, prior!.updatedAt), source, !next,
      changedFields(prior, next, source)));
  }
  if (!pending.length) return { state: state, changed: false };
  state = appendEntries(state, pending);
  const verified = readExportRetentionProfileHistory(state, nowMs);
  if (verified.degraded) throw new PublicError('导出历史保留档案版本历史容量超限，拒绝写入');
  return { state: verified.state, changed: true };
}

export function parseExportRetentionProfileHistoryQuery(params: URLSearchParams): ExportRetentionProfileHistoryQuery {
  const allowed = new Set(['id', 'limit', 'before', 'compareSequence']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const id = params.get('id') ?? '';
  const limitText = params.get('limit') ?? '25';
  const beforeText = params.get('before');
  const compareText = params.get('compareSequence');
  const before = beforeText === null ? undefined : Number(beforeText);
  const compareSequence = compareText === null ? undefined : Number(compareText);
  if (invalid || params.getAll('id').length !== 1 || !profileIdPattern.test(id) || params.getAll('limit').length > 1 ||
      !/^(?:[1-9]|[1-4]\d|50)$/.test(limitText) || params.getAll('before').length > 1 ||
      beforeText !== null && (!/^[1-9]\d{0,15}$/.test(beforeText) || !isPositiveInteger(before)) ||
      params.getAll('compareSequence').length > 1 ||
      compareText !== null && (!/^[1-9]\d{0,15}$/.test(compareText) || !isPositiveInteger(compareSequence))) {
    throw new PublicError('导出历史保留档案版本查询参数无效');
  }
  return { id, limit: Number(limitText), ...(before === undefined ? {} : { before }),
    ...(compareSequence === undefined ? {} : { compareSequence }) };
}

function profileProjection(profile: ExportRetentionProfile | ExportRetentionProfileSnapshot | null) {
  if (!profile) return null;
  return { id: profile.id, name: profile.name, revision: profile.revision,
    policy: normalizeExportHistoryRetentionPolicy(profile.policy),
    ...(profile.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(profile.spikeThreshold) } : {}) };
}

export function queryExportRetentionProfileHistory(profilesInput: unknown, historyInput: unknown,
  query: ExportRetentionProfileHistoryQuery, nowMs = Date.now()) {
  const profiles = readExportRetentionProfiles(profilesInput, nowMs);
  const history = readExportRetentionProfileHistory(historyInput, nowMs);
  if (profiles.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝读取');
  if (history.degraded) throw new PublicError('导出历史保留档案版本历史存储损坏，拒绝读取');
  ensureProfileHistoryMatchesState(profiles.state, history.state);
  const retained = history.state.entries.filter(entry => entry.profileId === query.id);
  const eligible = retained.filter(entry => query.before === undefined || entry.sequence < query.before);
  const entries = eligible.slice(-query.limit).reverse();
  const oldest = entries.at(-1)?.sequence;
  const hasMore = oldest !== undefined && retained.some(entry => entry.sequence < oldest);
  let comparison: null | Record<string, unknown> = null;
  if (query.compareSequence !== undefined) {
    const target = retained.find(entry => entry.sequence === query.compareSequence && !entry.deleted);
    if (!target) throw new PublicError('导出历史保留档案版本不存在');
    const current = profiles.state.profiles.find(profile => profile.id === query.id) ?? null;
    const from = target.snapshot;
    const to = current;
    const nameChanged = to !== null && from.name !== to.name;
    const policyChanged = to !== null && JSON.stringify(from.policy) !== JSON.stringify(to.policy);
    const thresholdChanged = to !== null && JSON.stringify(from.spikeThreshold) !== JSON.stringify(to.spikeThreshold);
    comparison = { sequence: target.sequence, version: profileProjection(from), current: profileProjection(to),
      deletedSinceVersion: to === null,
      changedFields: [
        ...(nameChanged || to === null ? [{ field: 'name', from: from.name, to: to?.name ?? null }] : []),
        ...(policyChanged || to === null ? [{ field: 'policy', from: from.policy, to: to?.policy ?? null }] : []),
        ...(thresholdChanged ? [{ field: 'spikeThreshold', from: from.spikeThreshold ?? null,
          to: to?.spikeThreshold ?? null }] : []),
      ] };
  }
  return { schema, version: 1, profileId: query.id, historyRevision: history.state.revision,
    retainedVersionCount: retained.length, returnedCount: entries.length, limit: query.limit,
    hasMore, nextBefore: hasMore ? oldest : null, entries: structuredClone(entries),
    ...(comparison === null ? {} : { comparison }) };
}

export function parseExportRetentionProfileRollbackCommand(input: unknown): ExportRetentionProfileRollbackCommand {
  if (!isRecord(input) || !exactKeys(input, ['action', 'confirmed', 'id', 'sequence', 'expectedStateRevision',
    'expectedHistoryRevision', 'expectedRevision']) || input.action !== 'rollback' || input.confirmed !== true ||
      typeof input.id !== 'string' || !profileIdPattern.test(input.id) || !isPositiveInteger(input.sequence) ||
      !isNonNegativeInteger(input.expectedStateRevision) || !isNonNegativeInteger(input.expectedHistoryRevision) ||
      !(input.expectedRevision === null || isPositiveInteger(input.expectedRevision))) {
    throw new PublicError('导出历史保留档案回滚参数无效');
  }
  return input as unknown as ExportRetentionProfileRollbackCommand;
}

export function rollbackExportRetentionProfileVersion(profilesInput: unknown, historyInput: unknown, commandInput: unknown,
  nowMs = Date.now()) {
  const command = parseExportRetentionProfileRollbackCommand(commandInput);
  if (!isNonNegativeInteger(nowMs) || nowMs > 8_640_000_000_000_000) throw new PublicError('导出历史保留档案回滚时刻无效');
  const profiles = readExportRetentionProfiles(profilesInput, nowMs);
  if (profiles.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝回滚');
  const history = readExportRetentionProfileHistory(historyInput, nowMs);
  if (history.degraded) throw new PublicError('导出历史保留档案版本历史存储损坏，拒绝回滚');
  if (profiles.state.revision !== command.expectedStateRevision || history.state.revision !== command.expectedHistoryRevision) {
    throw new PublicError('导出历史保留档案回滚版本冲突，请重新读取');
  }
  const target = history.state.entries.find(entry => entry.sequence === command.sequence && entry.profileId === command.id && !entry.deleted);
  if (!target) throw new PublicError('导出历史保留档案版本不存在');
  const current = profiles.state.profiles.find(profile => profile.id === command.id) ?? null;
  if ((current?.revision ?? null) !== command.expectedRevision) throw new PublicError('导出历史保留档案条目版本冲突，请重新读取');
  if (profiles.state.revision >= Number.MAX_SAFE_INTEGER || history.state.revision >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('导出历史保留档案版本已达上限');
  }
  if (!current && profiles.state.profiles.length >= EXPORT_RETENTION_PROFILE_LIMITS.profiles) {
    throw new PublicError('导出历史保留档案数量已达上限');
  }
  const occupiedName = profiles.state.profiles.find(profile => profile.id !== command.id && nameKey(profile.name) === nameKey(target.snapshot.name));
  if (occupiedName) throw new PublicError('导出历史保留档案回滚名称已存在');
  const maximumProfileRevision = Math.max(current?.revision ?? 0,
    ...history.state.entries.filter(entry => entry.profileId === command.id).map(entry => entry.profileRevision));
  if (maximumProfileRevision >= Number.MAX_SAFE_INTEGER) throw new PublicError('导出历史保留档案版本已达上限');
  const profile: ExportRetentionProfile = { ...target.snapshot, revision: maximumProfileRevision + 1, updatedAt: nowMs,
    policy: normalizeExportHistoryRetentionPolicy(target.snapshot.policy) };
  const state: ExportRetentionProfileState = { ...profiles.state, revision: profiles.state.revision + 1,
    profiles: current ? profiles.state.profiles.map(item => item.id === current.id ? profile : item) :
      [...profiles.state.profiles, profile] };
  const historyUpdate = appendExportRetentionProfileHistory(history.state, profiles.state, state, 'rollback', nowMs);
  return { state, historyState: historyUpdate.state, changed: true,
    result: { action: 'rollback' as const, stateRevision: state.revision, historyRevision: historyUpdate.state.revision,
      profile, restoredFrom: { sequence: target.sequence, revision: target.profileRevision, source: target.source } } };
}
