import { parseAuditTrendQuery, type AuditTrendQuery } from './audit-trends';
import { PublicError } from './util';

export const AUDIT_TREND_PROFILE_LIMITS = Object.freeze({ profiles: 32, idLength: 64, nameLength: 80 });

export type AuditTrendProfileQuery = Omit<AuditTrendQuery, 'periodMs' | 'from' | 'through'>;

export interface AuditTrendProfile {
  id: string;
  name: string;
  query: AuditTrendProfileQuery;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AuditTrendProfilesState {
  version: 1;
  revision: number;
  profiles: AuditTrendProfile[];
}

export interface AuditTrendProfilesRead {
  state: AuditTrendProfilesState;
  degraded: boolean;
}

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const stateKeys = new Set(['version', 'revision', 'profiles']);
const profileKeys = new Set(['id', 'name', 'query', 'revision', 'createdAt', 'updatedAt']);
const queryKeys = new Set(['bucket', 'periods', 'compare', 'action', 'actions', 'actionPrefix', 'outcome', 'outcomes',
  'status', 'statuses', 'statusClass']);
const createKeys = new Set(['action', 'expectedStateRevision', 'id', 'name', 'query']);
const updateKeys = new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'query']);
const deleteKeys = new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id']);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isItemRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
const emptyState = (): AuditTrendProfilesState => ({ version: 1, revision: 0, profiles: [] });

function onlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every(key => allowed.has(key));
}

function invalid(message = '审计趋势档案参数无效'): never {
  throw new PublicError(message);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= AUDIT_TREND_PROFILE_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function profileQueryParams(value: unknown): URLSearchParams {
  if (!isRecord(value) || !onlyKeys(value, queryKeys)) invalid('审计趋势档案筛选参数无效');
  const params = new URLSearchParams();
  const stringKeys = ['bucket', 'compare', 'action', 'actionPrefix', 'outcome', 'statusClass'] as const;
  for (const key of stringKeys) {
    const item = value[key];
    if (item === undefined || item === null && key !== 'bucket') continue;
    if (typeof item !== 'string') invalid('审计趋势档案筛选参数无效');
    params.set(key, item);
  }
  const numberKeys = ['periods', 'status'] as const;
  for (const key of numberKeys) {
    const item = value[key];
    if (item === undefined || item === null && key === 'status') continue;
    if (!Number.isSafeInteger(item)) invalid('审计趋势档案筛选参数无效');
    params.set(key, String(item));
  }
  for (const key of ['actions', 'outcomes'] as const) {
    const items = value[key];
    if (items === undefined || items === null) continue;
    if (!Array.isArray(items) || items.some(item => typeof item !== 'string')) invalid('审计趋势档案筛选参数无效');
    params.set(key, items.join(','));
  }
  const statuses = value.statuses;
  if (statuses !== undefined && statuses !== null) {
    if (!Array.isArray(statuses) || statuses.some(item => !Number.isSafeInteger(item))) {
      invalid('审计趋势档案筛选参数无效');
    }
    params.set('statuses', statuses.join(','));
  }
  return params;
}

export function normalizeAuditTrendProfileQuery(value: unknown, nowMs = Date.now()): AuditTrendProfileQuery {
  const query = parseAuditTrendQuery(profileQueryParams(value), nowMs);
  const { periodMs: _periodMs, from: _from, through: _through, ...stableQuery } = query;
  return stableQuery;
}

export function auditTrendProfileQueryParams(profile: AuditTrendProfile): URLSearchParams {
  const params = new URLSearchParams();
  const query = profile.query;
  params.set('bucket', query.bucket);
  params.set('periods', String(query.periods));
  if (query.compare) params.set('compare', query.compare);
  if (query.action) params.set('action', query.action);
  if (query.actions) params.set('actions', query.actions.join(','));
  if (query.actionPrefix) params.set('actionPrefix', query.actionPrefix);
  if (query.outcome) params.set('outcome', query.outcome);
  if (query.outcomes) params.set('outcomes', query.outcomes.join(','));
  if (query.status !== null) params.set('status', String(query.status));
  if (query.statuses) params.set('statuses', query.statuses.join(','));
  if (query.statusClass) params.set('statusClass', query.statusClass);
  return params;
}

function parseStoredProfile(value: unknown, nowMs: number): AuditTrendProfile | null {
  if (!isRecord(value) || !onlyKeys(value, profileKeys) || typeof value.id !== 'string' ||
      value.id.length > AUDIT_TREND_PROFILE_LIMITS.idLength || !idPattern.test(value.id) || !validName(value.name) ||
      !isItemRevision(value.revision) || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) < 0 ||
      Number(value.createdAt) > nowMs || !Number.isSafeInteger(value.updatedAt) ||
      Number(value.updatedAt) < Number(value.createdAt) || Number(value.updatedAt) > nowMs) return null;
  try {
    return { id: value.id, name: value.name, query: normalizeAuditTrendProfileQuery(value.query, nowMs),
      revision: Number(value.revision), createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt) };
  } catch {
    return null;
  }
}

export function readAuditTrendProfiles(input: unknown, nowMs = Date.now()): AuditTrendProfilesRead {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    return { state: emptyState(), degraded: true };
  }
  if (input === null || input === undefined) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !onlyKeys(input, stateKeys) || input.version !== 1 || !isRevision(input.revision) ||
      !Array.isArray(input.profiles) || input.profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles) {
    return { state: emptyState(), degraded: true };
  }
  const profiles: AuditTrendProfile[] = [];
  for (const value of input.profiles) {
    const profile = parseStoredProfile(value, nowMs);
    if (!profile || profile.revision > Number(input.revision) || profiles.some(item => item.id === profile.id)) {
      return { state: emptyState(), degraded: true };
    }
    profiles.push(profile);
  }
  return { state: { version: 1, revision: Number(input.revision), profiles }, degraded: false };
}

function expectedRevision(value: unknown): number {
  if (!isRevision(value)) invalid();
  return value;
}

function expectedItemRevision(value: unknown): number {
  if (!isItemRevision(value)) invalid();
  return value;
}

export function updateAuditTrendProfiles(input: unknown, command: unknown, nowMs = Date.now()) {
  const read = readAuditTrendProfiles(input, nowMs);
  if (read.degraded) throw new PublicError('审计趋势档案存储损坏，拒绝写入');
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || !isRecord(command) ||
      !['create', 'update', 'delete'].includes(String(command.action))) invalid();
  const action = command.action as 'create' | 'update' | 'delete';
  const allowed = action === 'create' ? createKeys : action === 'update' ? updateKeys : deleteKeys;
  if (!onlyKeys(command, allowed)) invalid();
  const state = read.state;
  if (expectedRevision(command.expectedStateRevision) !== state.revision) {
    throw new PublicError('审计趋势档案状态版本冲突');
  }
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计趋势档案状态版本已达上限');
  if (typeof command.id !== 'string' || command.id.length > AUDIT_TREND_PROFILE_LIMITS.idLength || !idPattern.test(command.id)) invalid();

  const current = state.profiles.find(profile => profile.id === command.id) ?? null;
  if (action === 'create') {
    if (!validName(command.name)) invalid();
    if (current) throw new PublicError('审计趋势档案编号已存在');
    if (state.profiles.length >= AUDIT_TREND_PROFILE_LIMITS.profiles) throw new PublicError('审计趋势档案数量已达上限');
    const profile: AuditTrendProfile = { id: command.id, name: command.name,
      query: normalizeAuditTrendProfileQuery(command.query, nowMs), revision: 1, createdAt: nowMs, updatedAt: nowMs };
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1, profiles: [...state.profiles, profile] };
    return { state: next, result: { action, profile } };
  }

  if (!current) return null;
  if (current.revision !== expectedItemRevision(command.expectedRevision)) {
    throw new PublicError('审计趋势档案版本冲突');
  }
  if (action === 'delete') {
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
      profiles: state.profiles.filter(profile => profile.id !== current.id) };
    return { state: next, result: { action, profile: current } };
  }

  const name = Object.hasOwn(command, 'name') ? command.name : current.name;
  const query = Object.hasOwn(command, 'query') ? normalizeAuditTrendProfileQuery(command.query, nowMs) : current.query;
  if (!validName(name) || !Object.hasOwn(command, 'name') && !Object.hasOwn(command, 'query')) invalid();
  if (name === current.name && JSON.stringify(query) === JSON.stringify(current.query)) {
    throw new PublicError('审计趋势档案没有任何变更');
  }
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计趋势档案版本已达上限');
  const profile: AuditTrendProfile = { ...current, name, query, revision: current.revision + 1, updatedAt: nowMs };
  const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
    profiles: state.profiles.map(item => item.id === profile.id ? profile : item) };
  return { state: next, result: { action, profile } };
}
