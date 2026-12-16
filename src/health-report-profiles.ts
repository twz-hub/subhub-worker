import { PublicError } from './util';

export const HEALTH_REPORT_PROFILE_LIMITS = Object.freeze({ profiles: 24, idLength: 64, nameLength: 80, ids: 100, groupLength: 40 });

export interface HealthReportProfileQuery {
  days: 1 | 7 | 14 | 30 | null;
  from: string | null;
  through: string | null;
  limit: number | null;
  ids: string[] | null;
  country: string | null;
  group: string | null;
  disabled: boolean | null;
}

export interface HealthReportProfile {
  id: string;
  name: string;
  query: HealthReportProfileQuery;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface HealthReportProfilesState {
  version: 1;
  revision: number;
  profiles: HealthReportProfile[];
}

export interface HealthReportProfilesRead {
  state: HealthReportProfilesState;
  degraded: boolean;
}

export interface HealthReportProfileListQuery {
  q: string | null;
  sortBy: 'id' | 'name' | 'createdAt' | 'updatedAt';
  order: 'asc' | 'desc';
  offset: number;
  limit: number;
  days: 1 | 7 | 14 | 30 | null;
  country: string | null;
  group: string | null;
  disabled: boolean | null;
}

type HealthReportProfileCommand =
  | { action: 'create'; expectedStateRevision: number; id: string; name: string; query: unknown }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string; name?: string; query?: unknown }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string }
  | { action: 'import'; expectedStateRevision: number; mode: 'merge' | 'replace'; bundle: unknown };

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const queryKeys = new Set(['days', 'from', 'through', 'limit', 'ids', 'country', 'group', 'disabled']);
const stateKeys = new Set(['version', 'revision', 'profiles']);
const profileKeys = new Set(['id', 'name', 'query', 'revision', 'createdAt', 'updatedAt']);
const commands: Record<HealthReportProfileCommand['action'], Set<string>> = {
  create: new Set(['action', 'expectedStateRevision', 'id', 'name', 'query']),
  update: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'query']),
  delete: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id']),
  import: new Set(['action', 'expectedStateRevision', 'mode', 'bundle']),
};
const sortFields = new Set(['id', 'name', 'createdAt', 'updatedAt']);
const emptyState = (): HealthReportProfilesState => ({ version: 1, revision: 0, profiles: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

function invalid(message = '健康报告档案参数无效'): never {
  throw new PublicError(message);
}

function exactKeys(value: Record<string, unknown>, keys: Set<string>): boolean {
  return Object.keys(value).every(key => keys.has(key));
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= HEALTH_REPORT_PROFILE_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseUtcDate(value: unknown, nowMs: number): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= Math.floor(nowMs / 86_400_000) * 86_400_000 &&
    new Date(parsed).toISOString().slice(0, 10) === value ? value : null;
}

export function normalizeHealthReportProfileQuery(value: unknown, nowMs = Date.now()): HealthReportProfileQuery | null {
  if (!isRecord(value) || !exactKeys(value, queryKeys) || !safeInteger(nowMs) || nowMs < 0 ||
      nowMs > 8_640_000_000_000_000) return null;
  const from = value.from === undefined || value.from === null ? null : parseUtcDate(value.from, nowMs);
  const through = value.through === undefined || value.through === null ? null : parseUtcDate(value.through, nowMs);
  const explicitRange = value.from !== undefined && value.from !== null || value.through !== undefined && value.through !== null;
  if (explicitRange && (from === null || through === null || value.days !== null && value.days !== undefined)) return null;
  if (from !== null && through !== null) {
    const fromMs = Date.parse(`${from}T00:00:00.000Z`);
    const throughMs = Date.parse(`${through}T00:00:00.000Z`);
    const rangeDays = (throughMs - fromMs) / 86_400_000 + 1;
    if (fromMs > throughMs || rangeDays > 30) return null;
  }
  const days = explicitRange ? null : value.days === undefined ? 7 : value.days;
  if (!explicitRange && ![1, 7, 14, 30].includes(Number(days))) return null;
  const limit = value.limit === undefined || value.limit === null ? null : value.limit;
  if (limit !== null && (!safeInteger(limit) || limit < 1 || limit > 100)) return null;
  const country = value.country === undefined || value.country === null ? null : value.country;
  const group = value.group === undefined || value.group === null ? null : value.group;
  const disabled = value.disabled === undefined || value.disabled === null ? null : value.disabled;
  if (country !== null && (typeof country !== 'string' || !/^(?:[A-Z]{2}|OTHER)$/.test(country)) ||
      group !== null && (typeof group !== 'string' || group.length > HEALTH_REPORT_PROFILE_LIMITS.groupLength ||
        group.trim() !== group || /[\u0000-\u001f\u007f]/.test(group)) ||
      disabled !== null && typeof disabled !== 'boolean') return null;
  let ids: string[] | null = null;
  if (value.ids !== undefined && value.ids !== null) {
    if (!Array.isArray(value.ids) || value.ids.length < 1 || value.ids.length > HEALTH_REPORT_PROFILE_LIMITS.ids ||
        value.ids.some(id => typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) ||
        new Set(value.ids).size !== value.ids.length || limit !== null) return null;
    ids = [...value.ids].sort((left, right) => left.localeCompare(right, 'en'));
  }
  if (explicitRange) return { days: null, from, through, limit, ids, country, group, disabled };
  return { days: days as HealthReportProfileQuery['days'], from: null, through: null, limit, ids, country, group, disabled };
}

function parseStoredProfile(value: unknown, stateRevision: number, nowMs: number): HealthReportProfile | null {
  if (!isRecord(value) || !exactKeys(value, profileKeys) || typeof value.id !== 'string' || !idPattern.test(value.id) ||
      !validName(value.name) || !safeInteger(value.revision) || value.revision < 1 || value.revision > stateRevision ||
      !safeInteger(value.createdAt) || value.createdAt < 0 || value.createdAt > nowMs ||
      !safeInteger(value.updatedAt) || value.updatedAt < value.createdAt || value.updatedAt > nowMs) return null;
  const query = normalizeHealthReportProfileQuery(value.query, nowMs);
  if (!query) return null;
  return { id: value.id, name: value.name, query, revision: value.revision,
    createdAt: value.createdAt, updatedAt: value.updatedAt };
}

export function readHealthReportProfiles(input: unknown, nowMs = Date.now()): HealthReportProfilesRead {
  if (!safeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    return { state: emptyState(), degraded: true };
  }
  if (input === null || input === undefined) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, stateKeys) || input.version !== 1 || !safeInteger(input.revision) ||
      input.revision < 0 || !Array.isArray(input.profiles) || input.profiles.length > HEALTH_REPORT_PROFILE_LIMITS.profiles) {
    return { state: emptyState(), degraded: true };
  }
  const profiles: HealthReportProfile[] = [];
  for (const candidate of input.profiles) {
    const profile = parseStoredProfile(candidate, input.revision, nowMs);
    if (!profile || profiles.some(item => item.id === profile.id)) return { state: emptyState(), degraded: true };
    profiles.push(profile);
  }
  return { state: { version: 1, revision: input.revision, profiles }, degraded: false };
}

export function parseHealthReportProfileListQuery(params: URLSearchParams): HealthReportProfileListQuery {
  const allowed = new Set(['q', 'sortBy', 'order', 'offset', 'limit', 'days', 'country', 'group', 'disabled']);
  let invalidQuery = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalidQuery = true; });
  const q = params.get('q');
  const sortBy = params.get('sortBy') ?? 'updatedAt';
  const order = params.get('order') ?? 'desc';
  const offsetText = params.get('offset') ?? '0';
  const limitText = params.get('limit') ?? String(HEALTH_REPORT_PROFILE_LIMITS.profiles);
  const daysText = params.get('days');
  const country = params.get('country');
  const group = params.get('group');
  const disabledText = params.get('disabled');
  const days = daysText === null ? null : [1, 7, 14, 30].includes(Number(daysText)) && String(Number(daysText)) === daysText
    ? Number(daysText) as 1 | 7 | 14 | 30 : undefined;
  const disabled = disabledText === null ? null : disabledText === 'true' ? true : disabledText === 'false' ? false : undefined;
  const offset = /^(?:0|[1-9]\d?)$/.test(offsetText) ? Number(offsetText) : null;
  const limit = /^(?:[1-9]\d?)$/.test(limitText) ? Number(limitText) : null;
  if (invalidQuery || q !== null && (q.length < 1 || q.length > 80 || q.trim() !== q || /[\u0000-\u001f\u007f]/.test(q)) ||
      !sortFields.has(sortBy) || order !== 'asc' && order !== 'desc' || offset === null ||
      offset > HEALTH_REPORT_PROFILE_LIMITS.profiles || limit === null || limit > HEALTH_REPORT_PROFILE_LIMITS.profiles ||
      days === undefined || country !== null && !/^(?:[A-Z]{2}|OTHER)$/.test(country) ||
      group !== null && (group.length > HEALTH_REPORT_PROFILE_LIMITS.groupLength || group.trim() !== group ||
        /[\u0000-\u001f\u007f]/.test(group)) || disabled === undefined) {
    invalid('健康报告档案列表查询参数无效');
  }
  return { q, sortBy: sortBy as HealthReportProfileListQuery['sortBy'], order: order as HealthReportProfileListQuery['order'],
    offset, limit, days, country, group, disabled };
}

export function filterHealthReportProfiles(input: unknown, query: HealthReportProfileListQuery, nowMs = Date.now()) {
  const read = readHealthReportProfiles(input, nowMs);
  if (read.degraded) return { ...read, total: 0, offset: query.offset, limit: query.limit, nextOffset: null };
  const needle = query.q?.toLocaleLowerCase('en-US') ?? null;
  const matching = read.state.profiles.filter(profile => (needle === null || profile.id.toLocaleLowerCase('en-US').includes(needle) ||
    profile.name.toLocaleLowerCase('en-US').includes(needle)) &&
    (query.days === null || profile.query.days === query.days) &&
    (query.country === null || profile.query.country === query.country) &&
    (query.group === null || profile.query.group === query.group) &&
    (query.disabled === null || profile.query.disabled === query.disabled));
  const direction = query.order === 'asc' ? 1 : -1;
  matching.sort((left, right) => {
    const leftValue = left[query.sortBy];
    const rightValue = right[query.sortBy];
    const comparison = typeof leftValue === 'number' && typeof rightValue === 'number'
      ? leftValue - rightValue : String(leftValue).localeCompare(String(rightValue), 'en');
    return comparison * direction || left.id.localeCompare(right.id, 'en');
  });
  const profiles = matching.slice(query.offset, query.offset + query.limit);
  return { ...read, state: { ...read.state, profiles }, total: matching.length, offset: query.offset,
    limit: query.limit, nextOffset: query.offset + profiles.length < matching.length ? query.offset + profiles.length : null };
}

function expectedRevision(value: unknown, allowZero: boolean): number {
  if (!safeInteger(value) || Number(value) < (allowZero ? 0 : 1)) invalid('健康报告档案版本无效');
  return Number(value);
}

function validCommandAction(value: unknown): value is HealthReportProfileCommand['action'] {
  return value === 'create' || value === 'update' || value === 'delete' || value === 'import';
}

export function updateHealthReportProfiles(input: unknown, command: unknown, nowMs = Date.now()) {
  const read = readHealthReportProfiles(input, nowMs);
  if (read.degraded) invalid('健康报告档案存储损坏，拒绝写入');
  if (!isRecord(command) || !validCommandAction(command.action) || !exactKeys(command, commands[command.action]) ||
      !safeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) invalid();
  const state = read.state;
  if (expectedRevision(command.expectedStateRevision, true) !== state.revision) invalid('健康报告档案状态版本冲突');
  if (state.revision >= Number.MAX_SAFE_INTEGER) invalid('健康报告档案状态版本已达上限');
  const revision = state.revision + 1;
  if (command.action === 'import') {
    if (command.mode !== 'merge' && command.mode !== 'replace') invalid('健康报告档案导入模式无效');
    const imported = parseHealthReportProfileBundle(command.bundle, nowMs);
    if (command.mode === 'replace') {
      if (JSON.stringify(state.profiles.map(profile => ({ id: profile.id, name: profile.name, query: profile.query }))) ===
          JSON.stringify(imported)) invalid('健康报告档案没有任何变更');
      const profiles = imported.map(profile => ({ ...profile, revision: 1, createdAt: nowMs, updatedAt: nowMs }));
      return { state: { version: 1 as const, revision, profiles }, result: { action: command.action, mode: command.mode,
        imported: profiles.length, stateRevision: revision } };
    }
    const existingIds = new Set(state.profiles.map(profile => profile.id));
    const conflicts = imported.filter(profile => existingIds.has(profile.id)).map(profile => profile.id);
    if (conflicts.length) invalid(`健康报告档案编号冲突：${conflicts.join(',')}`);
    if (state.profiles.length + imported.length > HEALTH_REPORT_PROFILE_LIMITS.profiles) invalid('健康报告档案数量已达上限');
    if (!imported.length) invalid('健康报告档案导入包为空');
    const profiles = imported.map(profile => ({ ...profile, revision: 1, createdAt: nowMs, updatedAt: nowMs }));
    return { state: { version: 1 as const, revision, profiles: [...state.profiles, ...profiles] },
      result: { action: command.action, mode: command.mode, imported: profiles.length, stateRevision: revision } };
  }
  const id = typeof command.id === 'string' && idPattern.test(command.id) ? command.id : null;
  if (id === null) invalid();
  const index = state.profiles.findIndex(profile => profile.id === id);

  if (command.action === 'create') {
    if (!validName(command.name)) invalid();
    if (index >= 0) invalid('健康报告档案编号已存在');
    if (state.profiles.length >= HEALTH_REPORT_PROFILE_LIMITS.profiles) invalid('健康报告档案数量已达上限');
    const query = normalizeHealthReportProfileQuery(command.query, nowMs);
    if (!query) invalid('健康报告档案查询无效');
    const profile: HealthReportProfile = { id, name: command.name, query, revision: 1, createdAt: nowMs, updatedAt: nowMs };
    return { state: { version: 1 as const, revision,
      profiles: [...state.profiles, profile] }, result: { action: command.action, profile } };
  }

  if (index < 0) return null;
  const current = state.profiles[index];
  if (expectedRevision(command.expectedRevision, false) !== current.revision) invalid('健康报告档案版本冲突');
  if (command.action === 'delete') {
    return { state: { version: 1 as const, revision,
      profiles: state.profiles.filter(profile => profile.id !== id) }, result: { action: command.action, id } };
  }
  if (command.name === undefined && command.query === undefined ||
      command.name !== undefined && !validName(command.name)) invalid();
  const query = command.query === undefined ? current.query : normalizeHealthReportProfileQuery(command.query, nowMs);
  if (!query) invalid('健康报告档案查询无效');
  const name = command.name ?? current.name;
  if (name === current.name && JSON.stringify(query) === JSON.stringify(current.query)) invalid('健康报告档案没有任何变更');
  const profile = { ...current, name, query, revision: current.revision + 1, updatedAt: nowMs };
  const profiles = [...state.profiles];
  profiles[index] = profile;
  return { state: { version: 1 as const, revision, profiles }, result: { action: command.action, profile } };
}

export function healthReportProfileQueryParams(profile: HealthReportProfile): URLSearchParams {
  const params = new URLSearchParams();
  if (profile.query.days !== null) params.set('days', String(profile.query.days));
  if (profile.query.from !== null && profile.query.through !== null) {
    params.set('from', profile.query.from);
    params.set('through', profile.query.through);
  }
  if (profile.query.limit !== null) params.set('limit', String(profile.query.limit));
  if (profile.query.ids !== null) params.set('ids', profile.query.ids.join(','));
  if (profile.query.country !== null) params.set('country', profile.query.country);
  if (profile.query.group !== null) params.set('group', profile.query.group);
  if (profile.query.disabled !== null) params.set('disabled', String(profile.query.disabled));
  return params;
}

export function exportHealthReportProfiles(input: unknown, nowMs = Date.now()) {
  const read = readHealthReportProfiles(input, nowMs);
  if (read.degraded) invalid('健康报告档案存储损坏，拒绝导出');
  return { schema: 'subhub.health-report-profiles.v1', version: 1,
    profiles: read.state.profiles.map(({ id, name, query }) => ({ id, name, query })) };
}

function parseHealthReportProfileBundle(input: unknown, nowMs: number) {
  if (!isRecord(input) || !exactKeys(input, new Set(['schema', 'version', 'profiles'])) ||
      input.schema !== 'subhub.health-report-profiles.v1' || input.version !== 1 || !Array.isArray(input.profiles) ||
      input.profiles.length > HEALTH_REPORT_PROFILE_LIMITS.profiles) invalid('健康报告档案导入包无效');
  const profiles: Array<Pick<HealthReportProfile, 'id' | 'name' | 'query'>> = [];
  for (const value of input.profiles) {
    if (!isRecord(value) || !exactKeys(value, new Set(['id', 'name', 'query'])) ||
        typeof value.id !== 'string' || !idPattern.test(value.id) || !validName(value.name) ||
        profiles.some(profile => profile.id === value.id)) invalid('健康报告档案导入包包含无效或重复档案');
    const query = normalizeHealthReportProfileQuery(value.query, nowMs);
    if (!query) invalid('健康报告档案导入包查询无效');
    profiles.push({ id: value.id, name: value.name, query });
  }
  return profiles;
}
