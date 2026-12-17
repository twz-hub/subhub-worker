import { PublicError } from './util';

const HISTORY_LIMIT = 256;
const GROUP_LIMIT = 32;
const MEMBERS_PER_GROUP_LIMIT = 100;
const MAX_TIMESTAMP = 8_640_000_000_000_000;

export interface ApiRateLimitAlertReportGroupPermission {
  groupId: string;
  userIds: string[];
  updatedAt: number;
}

export interface ApiRateLimitAlertReportGroupPermissionEvent {
  id: number;
  at: number;
  revision: number;
  actorId: string;
  groupId: string;
  userId: string;
  action: 'granted' | 'revoked';
}

export interface ApiRateLimitAlertReportGroupPermissionState {
  version: 1;
  revision: number;
  groups: ApiRateLimitAlertReportGroupPermission[];
  sequence: number;
  events: ApiRateLimitAlertReportGroupPermissionEvent[];
}

export interface ApiRateLimitAlertReportGroupPermissionAuditQuery {
  groupId: string | null;
  userId: string | null;
  beforeId: number | null;
  limit: number;
  format?: 'json' | 'ndjson' | 'csv';
}

const empty = (): ApiRateLimitAlertReportGroupPermissionState => ({ version: 1, revision: 0, groups: [], sequence: 0, events: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const validGroupId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const validUserId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function parseGroup(value: unknown, nowMs: number): ApiRateLimitAlertReportGroupPermission | null {
  if (!isRecord(value) || !exactKeys(value, ['groupId', 'userIds', 'updatedAt']) || !validGroupId(value.groupId) ||
      !timestamp(value.updatedAt) || value.updatedAt > nowMs || !Array.isArray(value.userIds) ||
      value.userIds.length < 1 || value.userIds.length > MEMBERS_PER_GROUP_LIMIT ||
      !value.userIds.every(validUserId) || new Set(value.userIds).size !== value.userIds.length) return null;
  return { groupId: value.groupId, userIds: [...value.userIds as string[]].sort(), updatedAt: Number(value.updatedAt) };
}

function parseEvent(value: unknown, expectedId: number, previousAt: number, revision: number, nowMs: number):
  ApiRateLimitAlertReportGroupPermissionEvent | null {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'revision', 'actorId', 'groupId', 'userId', 'action']) ||
      value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      !integer(value.revision, 1, revision) || !validUserId(value.actorId) || !validGroupId(value.groupId) ||
      !validUserId(value.userId) || value.action !== 'granted' && value.action !== 'revoked') return null;
  return { id: expectedId, at: Number(value.at), revision: Number(value.revision), actorId: value.actorId,
    groupId: value.groupId, userId: value.userId, action: value.action };
}

export function readApiRateLimitAlertReportGroupPermissionState(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'groups', 'sequence', 'events']) || input.version !== 1 ||
      !integer(input.revision) || !Array.isArray(input.groups) || input.groups.length > GROUP_LIMIT ||
      !integer(input.sequence) || !Array.isArray(input.events) || input.events.length > HISTORY_LIMIT ||
      input.events.length > input.sequence) return fail();
  const groups: ApiRateLimitAlertReportGroupPermission[] = [];
  for (const candidate of input.groups) {
    const group = parseGroup(candidate, nowMs);
    if (!group || groups.some(existing => existing.groupId === group.groupId)) return fail();
    groups.push(group);
  }
  groups.sort((left, right) => left.groupId.localeCompare(right.groupId, 'en'));
  const firstId = Number(input.sequence) - input.events.length + 1;
  const events: ApiRateLimitAlertReportGroupPermissionEvent[] = [];
  for (const [index, candidate] of input.events.entries()) {
    const event = parseEvent(candidate, firstId + index, events.at(-1)?.at ?? 0, Number(input.revision), nowMs);
    if (!event || event.revision <= (events.at(-1)?.revision ?? 0)) return fail();
    events.push(event);
  }
  return { state: { version: 1 as const, revision: Number(input.revision), groups, sequence: Number(input.sequence), events },
    degraded: false };
}

export function updateApiRateLimitAlertReportGroupPermission(input: unknown, command: unknown, actorId: string, nowMs = Date.now()) {
  const read = readApiRateLimitAlertReportGroupPermissionState(input, nowMs);
  if (read.degraded) throw new PublicError('限流报表分组权限审计状态损坏');
  if (!timestamp(nowMs) || !validUserId(actorId) || !isRecord(command) ||
      !exactKeys(command, ['action', 'expectedRevision', 'groupId', 'userId']) ||
      command.action !== 'grant' && command.action !== 'revoke' || !integer(command.expectedRevision) ||
      command.expectedRevision !== read.state.revision || read.state.revision >= Number.MAX_SAFE_INTEGER ||
      !validGroupId(command.groupId) || !validUserId(command.userId)) {
    throw new PublicError('限流报表分组权限版本冲突或参数无效');
  }
  const current = read.state.groups.find(group => group.groupId === command.groupId);
  const userIds = new Set(current?.userIds ?? []);
  const alreadyGranted = userIds.has(command.userId);
  const shouldGrant = command.action === 'grant';
  if (alreadyGranted === shouldGrant) return { changed: false, state: read.state };
  if (read.state.sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流报表分组权限审计序号已达上限');
  if (shouldGrant) {
    if (!current && read.state.groups.length >= GROUP_LIMIT) throw new PublicError('限流报表分组权限组数已达上限');
    if (userIds.size >= MEMBERS_PER_GROUP_LIMIT) throw new PublicError('限流报表分组成员数已达上限');
    userIds.add(command.userId);
  } else userIds.delete(command.userId);
  const revision = read.state.revision + 1;
  const groups = read.state.groups.filter(group => group.groupId !== command.groupId);
  if (userIds.size) groups.push({ groupId: command.groupId, userIds: [...userIds].sort(), updatedAt: nowMs });
  groups.sort((left, right) => left.groupId.localeCompare(right.groupId, 'en'));
  const event: ApiRateLimitAlertReportGroupPermissionEvent = { id: read.state.sequence + 1, at: nowMs, revision,
    actorId, groupId: command.groupId, userId: command.userId, action: shouldGrant ? 'granted' : 'revoked' };
  return { changed: true, state: { version: 1 as const, revision, groups, sequence: event.id,
    events: [...read.state.events, event].slice(-HISTORY_LIMIT) } };
}

export function canReadApiRateLimitAlertReportGroup(input: unknown, groupId: string, userId: string, nowMs = Date.now()) {
  if (!validGroupId(groupId) || !validUserId(userId)) return false;
  const read = readApiRateLimitAlertReportGroupPermissionState(input, nowMs);
  return !read.degraded && read.state.groups.find(group => group.groupId === groupId)?.userIds.includes(userId) === true;
}

export function apiRateLimitAlertReportGroupPermissionsView(input: unknown, nowMs = Date.now()) {
  const read = readApiRateLimitAlertReportGroupPermissionState(input, nowMs);
  return { version: 1 as const, scope: 'api_rate_limit_alert_report_group_permissions' as const, generatedAt: nowMs,
    revision: read.state.revision, sequence: read.state.sequence, degraded: read.degraded,
    groups: read.degraded ? [] : read.state.groups.map(group => ({ ...group, userIds: [...group.userIds] })) };
}

export function parseApiRateLimitAlertReportGroupPermissionAuditQuery(params: URLSearchParams):
  ApiRateLimitAlertReportGroupPermissionAuditQuery {
  const allowed = new Set(['groupId', 'userId', 'beforeId', 'limit', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const groupIdText = params.get('groupId'), userIdText = params.get('userId'), beforeText = params.get('beforeId');
  const groupId = groupIdText === null ? null : validGroupId(groupIdText) ? groupIdText : undefined;
  const userId = userIdText === null ? null : validUserId(userIdText) ? userIdText : undefined;
  const beforeId = beforeText === null ? null : /^\d+$/.test(beforeText) && integer(Number(beforeText), 1)
    ? Number(beforeText) : undefined;
  const limitText = params.get('limit') ?? '50';
  const limit = /^\d+$/.test(limitText) && integer(Number(limitText), 1, 100) ? Number(limitText) : undefined;
  const formatText = params.get('format');
  const format = formatText === null ? undefined : ['json', 'ndjson', 'csv'].includes(formatText)
    ? formatText as NonNullable<ApiRateLimitAlertReportGroupPermissionAuditQuery['format']> : undefined;
  if (invalid || groupId === undefined || userId === undefined || beforeId === undefined || limit === undefined ||
      formatText !== null && format === undefined) {
    throw new PublicError('限流报表分组权限审计查询参数无效');
  }
  return { groupId, userId, beforeId, limit, ...(format && { format }) };
}

export function queryApiRateLimitAlertReportGroupPermissionAudit(input: unknown,
  query: ApiRateLimitAlertReportGroupPermissionAuditQuery, nowMs = Date.now()) {
  const read = readApiRateLimitAlertReportGroupPermissionState(input, nowMs);
  if (!query || typeof query !== 'object' || query.groupId !== null && !validGroupId(query.groupId) ||
      query.userId !== null && !validUserId(query.userId) || query.beforeId !== null && !integer(query.beforeId, 1) ||
      !integer(query.limit, 1, 100)) throw new PublicError('限流报表分组权限审计查询参数无效');
  const selected = read.state.events.filter(event => (query.groupId === null || event.groupId === query.groupId) &&
    (query.userId === null || event.userId === query.userId));
  const before = query.beforeId === null ? selected : selected.filter(event => event.id < query.beforeId!);
  const entries = before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'api_rate_limit_alert_report_group_permission_audit' as const, generatedAt: nowMs,
    revision: read.state.revision, sequence: read.state.sequence, degraded: read.degraded,
    partial: read.state.sequence > read.state.events.length, total: selected.length,
    filter: { groupId: query.groupId, userId: query.userId, beforeId: query.beforeId, limit: query.limit },
    entries: read.degraded ? [] : entries, nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

function csvCell(value: unknown): string {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

export function exportApiRateLimitAlertReportGroupPermissionAudit(report: ReturnType<typeof queryApiRateLimitAlertReportGroupPermissionAudit>,
  format: 'json' | 'ndjson' | 'csv') {
  if (!report || report.scope !== 'api_rate_limit_alert_report_group_permission_audit' ||
      !['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('限流报表分组权限审计导出参数无效');
  const filename = `api-rate-limit-report-group-permission-audit.${format}`;
  if (format === 'json') return { format, filename, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(report, null, 2) + '\n' };
  if (format === 'ndjson') {
    const { entries, ...metadata } = report;
    return { format, filename, contentType: 'application/x-ndjson; charset=utf-8',
      text: [JSON.stringify({ recordType: 'manifest', ...metadata }), ...entries.map(entry =>
        JSON.stringify({ recordType: 'permission', ...entry }))].join('\n') + '\n' };
  }
  const columns = ['record_type', 'version', 'scope', 'generated_at', 'revision', 'sequence', 'degraded', 'partial', 'total',
    'filter_group_id', 'filter_user_id', 'before_id', 'page_limit', 'next_before', 'id', 'at', 'event_revision',
    'actor_id', 'group_id', 'user_id', 'action'];
  const metadata = ['manifest', report.version, report.scope, new Date(report.generatedAt).toISOString(), report.revision,
    report.sequence, report.degraded, report.partial, report.total, report.filter.groupId, report.filter.userId,
    report.filter.beforeId, report.filter.limit, report.nextBefore];
  const rows: unknown[][] = [columns, [...metadata, ...Array(columns.length - metadata.length).fill(null)]];
  for (const event of report.entries) rows.push(['permission', report.version, report.scope,
    new Date(report.generatedAt).toISOString(), report.revision, report.sequence, report.degraded, report.partial,
    report.total, report.filter.groupId, report.filter.userId, report.filter.beforeId, report.filter.limit,
    report.nextBefore, event.id, new Date(event.at).toISOString(), event.revision, event.actorId, event.groupId,
    event.userId, event.action]);
  return { format, filename, contentType: 'text/csv; charset=utf-8',
    text: rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n' };
}
