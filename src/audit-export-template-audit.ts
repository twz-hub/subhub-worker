import { PublicError, sha256, textEncoder } from './util';

const LIMIT = 256;
const PAGE_LIMIT = 50;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const actions = ['create', 'update', 'delete', 'rollback'] as const;
const fields = ['name', 'filters', 'output', 'access'] as const;
const formats = ['json', 'ndjson', 'csv'] as const;
const accessModes = ['admin', 'authenticated-summary'] as const;

export type AuditExportTemplateAuditAction = typeof actions[number];
export type AuditExportTemplateAuditField = typeof fields[number];
export type AuditExportTemplateAuditFormat = typeof formats[number];

export interface AuditExportTemplateAuditEntry {
  id: number;
  at: number;
  action: AuditExportTemplateAuditAction;
  templateId: string;
  previousRevision: number | null;
  revision: number | null;
  targetRevision: number | null;
  stateRevision: number;
  changedFields: AuditExportTemplateAuditField[];
  accessBefore?: typeof accessModes[number] | null;
  accessAfter?: typeof accessModes[number] | null;
}

export interface AuditExportTemplateAuditState { version: 1; sequence: number; entries: AuditExportTemplateAuditEntry[] }

export interface AuditExportTemplateAuditQuery {
  beforeId: number | null;
  fromAt: number | null;
  throughAt: number | null;
  templateId: string | null;
  action: AuditExportTemplateAuditAction | null;
  accessBefore?: typeof accessModes[number] | 'none' | null;
  accessAfter?: typeof accessModes[number] | 'none' | null;
  permissionChanged?: boolean | null;
  limit: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const exact = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const validAction = (value: unknown): value is AuditExportTemplateAuditAction => actions.includes(value as AuditExportTemplateAuditAction);
const validField = (value: unknown): value is AuditExportTemplateAuditField => fields.includes(value as AuditExportTemplateAuditField);
const validTemplateId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const empty = (): AuditExportTemplateAuditState => ({ version: 1, sequence: 0, entries: [] });

function normalizeEntry(value: unknown, expectedId: number, nowMs: number): AuditExportTemplateAuditEntry | null {
  if (!isRecord(value) || !exact(value, ['id', 'at', 'action', 'templateId', 'previousRevision', 'revision',
    'targetRevision', 'stateRevision', 'changedFields', ...(Object.hasOwn(value, 'accessBefore') ? ['accessBefore'] : []),
    ...(Object.hasOwn(value, 'accessAfter') ? ['accessAfter'] : [])]) || value.id !== expectedId || !integer(value.at, 0, nowMs) ||
      !validAction(value.action) || !validTemplateId(value.templateId) ||
      value.previousRevision !== null && !integer(value.previousRevision, 1) ||
      value.revision !== null && !integer(value.revision, 1) ||
      value.targetRevision !== null && !integer(value.targetRevision, 1) || !integer(value.stateRevision, 1) ||
      !Array.isArray(value.changedFields) || value.changedFields.length < 1 || value.changedFields.length > fields.length ||
      value.changedFields.some(field => !validField(field)) || new Set(value.changedFields).size !== value.changedFields.length) return null;
  const rawChangedFields = value.changedFields as unknown[];
  if (value.action === 'create' && (value.previousRevision !== null || value.revision !== 1 || value.targetRevision !== null ||
      value.changedFields.length !== fields.length) || value.action === 'delete' &&
      (!integer(value.previousRevision, 1) || value.revision !== null || value.targetRevision !== null || value.changedFields.length !== fields.length) ||
      (value.action === 'update' || value.action === 'rollback') &&
      (!integer(value.previousRevision, 1) || value.revision !== Number(value.previousRevision) + 1 ||
        (value.action === 'update' && value.targetRevision !== null) || (value.action === 'rollback' && !integer(value.targetRevision, 1)))) return null;
  const changedFields = fields.filter(field => rawChangedFields.includes(field));
  if (changedFields.length !== rawChangedFields.length) return null;
  const hasAccessBefore = Object.hasOwn(value, 'accessBefore'), hasAccessAfter = Object.hasOwn(value, 'accessAfter');
  if (hasAccessBefore !== hasAccessAfter) return null;
  if (hasAccessBefore) {
    const before = value.accessBefore, after = value.accessAfter;
    const validAccess = (access: unknown) => access === null || accessModes.includes(access as typeof accessModes[number]);
    if (!validAccess(before) || !validAccess(after) || !changedFields.includes('access') || before === after ||
        value.action === 'create' && (before !== null || after === null) ||
        value.action === 'delete' && (before === null || after !== null) ||
        (value.action === 'update' || value.action === 'rollback') && (before === null || after === null)) return null;
  }
  return { id: expectedId, at: Number(value.at), action: value.action, templateId: value.templateId,
    previousRevision: value.previousRevision as number | null, revision: value.revision as number | null,
    targetRevision: value.targetRevision as number | null, stateRevision: Number(value.stateRevision), changedFields,
    ...(hasAccessBefore ? { accessBefore: value.accessBefore as AuditExportTemplateAuditEntry['accessBefore'],
      accessAfter: value.accessAfter as AuditExportTemplateAuditEntry['accessAfter'] } : {}) };
}

export function readAuditExportTemplateAudit(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true, partial: false });
  if (!integer(nowMs, 0, MAX_TIMESTAMP)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false, partial: false };
  if (!isRecord(input) || !exact(input, ['version', 'sequence', 'entries']) || input.version !== 1 || !integer(input.sequence) ||
      !Array.isArray(input.entries) || input.entries.length > LIMIT || input.entries.length > input.sequence) return fail();
  const firstId = input.sequence - input.entries.length + 1;
  const entries: AuditExportTemplateAuditEntry[] = [];
  let previousAt = -1, previousStateRevision = 0;
  for (const [index, candidate] of input.entries.entries()) {
    const entry = normalizeEntry(candidate, firstId + index, nowMs);
    if (!entry || entry.at < previousAt || entry.stateRevision <= previousStateRevision) return fail();
    entries.push(entry);
    previousAt = entry.at;
    previousStateRevision = entry.stateRevision;
  }
  return { state: { version: 1 as const, sequence: input.sequence, entries }, degraded: false,
    partial: input.sequence > entries.length };
}

export function appendAuditExportTemplateAudit(input: unknown, event: Omit<AuditExportTemplateAuditEntry, 'id' | 'at'>,
  nowMs = Date.now()) {
  const read = readAuditExportTemplateAudit(input, nowMs);
  if (read.degraded) throw new PublicError('审计导出模板审计存储损坏');
  const candidate = { id: read.state.sequence + 1, at: nowMs, ...event };
  const normalized = normalizeEntry(candidate, candidate.id, nowMs);
  if (!normalized || read.state.sequence >= Number.MAX_SAFE_INTEGER ||
      read.state.entries.at(-1)?.stateRevision !== undefined && event.stateRevision <= read.state.entries.at(-1)!.stateRevision) {
    throw new PublicError('审计导出模板审计事件无效');
  }
  return { state: { version: 1 as const, sequence: normalized.id,
    entries: [...read.state.entries, normalized].slice(-LIMIT) }, appended: normalized };
}

function parseTimestamp(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return integer(parsed, 0, MAX_TIMESTAMP) && new Date(parsed).toISOString() === value ? parsed : undefined;
}

function parsePositive(value: string | null): number | null | undefined {
  if (value === null) return null;
  return /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export function parseAuditExportTemplateAuditQuery(params: URLSearchParams, exporting = false): {
  format: AuditExportTemplateAuditFormat | null;
  query: AuditExportTemplateAuditQuery;
} {
  const allowed = new Set(['beforeId', 'from', 'through', 'templateId', 'action', 'accessBefore', 'accessAfter',
    'permissionChanged', 'limit', ...(exporting ? ['format'] : [])]);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeId = parsePositive(params.get('beforeId'));
  const fromAt = parseTimestamp(params.get('from'));
  const throughAt = parseTimestamp(params.get('through'));
  const templateIdValue = params.get('templateId');
  const templateId = templateIdValue === null ? null : validTemplateId(templateIdValue) ? templateIdValue : undefined;
  const actionValue = params.get('action');
  const action = actionValue === null ? null : validAction(actionValue) ? actionValue : undefined;
  const accessFilter = (key: 'accessBefore' | 'accessAfter') => {
    const value = params.get(key);
    return value === null ? null : value === 'none' || accessModes.includes(value as typeof accessModes[number]) ? value : undefined;
  };
  const accessBefore = accessFilter('accessBefore');
  const accessAfter = accessFilter('accessAfter');
  const permissionChangedText = params.get('permissionChanged');
  const permissionChanged = permissionChangedText === null ? null : permissionChangedText === 'true' ? true :
    permissionChangedText === 'false' ? false : undefined;
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  const formatValue = exporting ? params.get('format') ?? 'json' : null;
  if (invalid || beforeId === undefined || fromAt === undefined || throughAt === undefined || templateId === undefined ||
      action === undefined || accessBefore === undefined || accessAfter === undefined || permissionChanged === undefined ||
      limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt ||
      exporting && (beforeId !== null || params.has('limit') || !formats.includes(formatValue as AuditExportTemplateAuditFormat))) {
    throw new PublicError('审计导出模板审计查询参数无效');
  }
  return { format: formatValue as AuditExportTemplateAuditFormat | null,
    query: { beforeId, fromAt, throughAt, templateId, action, accessBefore: accessBefore as AuditExportTemplateAuditQuery['accessBefore'],
      accessAfter: accessAfter as AuditExportTemplateAuditQuery['accessAfter'], permissionChanged, limit } };
}

function auditView(input: unknown, query: AuditExportTemplateAuditQuery, nowMs: number, exporting: boolean) {
  if (!integer(nowMs, 0, MAX_TIMESTAMP) || !query || typeof query !== 'object' ||
      query.beforeId !== null && !integer(query.beforeId, 1) || query.fromAt !== null && !integer(query.fromAt, 0, MAX_TIMESTAMP) ||
      query.throughAt !== null && !integer(query.throughAt, 0, MAX_TIMESTAMP) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      query.templateId !== null && !validTemplateId(query.templateId) || query.action !== null && !validAction(query.action) ||
      query.accessBefore !== undefined && query.accessBefore !== null && query.accessBefore !== 'none' && !accessModes.includes(query.accessBefore) ||
      query.accessAfter !== undefined && query.accessAfter !== null && query.accessAfter !== 'none' && !accessModes.includes(query.accessAfter) ||
      query.permissionChanged !== undefined && query.permissionChanged !== null && typeof query.permissionChanged !== 'boolean' ||
      !integer(query.limit, 1, PAGE_LIMIT) || exporting && query.beforeId !== null) {
    throw new PublicError('审计导出模板审计查询参数无效');
  }
  const read = readAuditExportTemplateAudit(input, nowMs);
  const accessBefore = query.accessBefore ?? null;
  const accessAfter = query.accessAfter ?? null;
  const permissionChanged = query.permissionChanged ?? null;
  const selected = read.state.entries.filter(entry => (query.templateId === null || entry.templateId === query.templateId) &&
    (query.action === null || entry.action === query.action) && (query.fromAt === null || entry.at >= query.fromAt) &&
    (query.throughAt === null || entry.at <= query.throughAt) &&
    (permissionChanged === null || entry.changedFields.includes('access') === permissionChanged) &&
    (accessBefore === null || entry.accessBefore === (accessBefore === 'none' ? null : accessBefore)) &&
    (accessAfter === null || entry.accessAfter === (accessAfter === 'none' ? null : accessAfter)));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const entries = exporting ? before : before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'audit_export_template_mutations', generatedAt: nowMs,
    sequence: read.state.sequence, degraded: read.degraded, partial: read.partial, total: selected.length,
    filters: { templateId: query.templateId, action: query.action,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString(),
      accessBefore, accessAfter, permissionChanged },
    entries: read.degraded ? [] : entries, nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export function queryAuditExportTemplateAudit(input: unknown, query: AuditExportTemplateAuditQuery, nowMs = Date.now()) {
  return auditView(input, query, nowMs, false);
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function exportAuditExportTemplateAudit(input: unknown, query: AuditExportTemplateAuditQuery,
  format: AuditExportTemplateAuditFormat, nowMs = Date.now()) {
  if (!formats.includes(format)) throw new PublicError('审计导出模板审计格式无效');
  const view = auditView(input, query, nowMs, true);
  const extension = format === 'ndjson' ? 'ndjson' : format;
  let text: string, contentType: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    const { entries, ...metadata } = view;
    text = [JSON.stringify({ type: 'manifest', ...metadata }), ...entries.map(entry => JSON.stringify({ type: 'mutation', ...entry }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'scope', 'generated_at', 'sequence', 'degraded', 'partial', 'total',
      'template_id_filter', 'action_filter', 'from', 'through', 'access_before_filter', 'access_after_filter',
      'permission_changed_filter', 'id', 'at', 'action', 'template_id',
      'previous_revision', 'revision', 'target_revision', 'state_revision', 'changed_fields', 'access_before', 'access_after'];
    const metadata = ['manifest', view.version, view.scope, new Date(view.generatedAt).toISOString(), view.sequence,
      view.degraded, view.partial, view.total, view.filters.templateId, view.filters.action, view.filters.from, view.filters.through,
      view.filters.accessBefore, view.filters.accessAfter, view.filters.permissionChanged];
    const rows: unknown[][] = [columns, [...metadata, ...Array(columns.length - metadata.length).fill(null)]];
    for (const entry of view.entries) rows.push(['mutation', view.version, view.scope, new Date(view.generatedAt).toISOString(),
      view.sequence, view.degraded, view.partial, view.total, view.filters.templateId, view.filters.action, view.filters.from,
      view.filters.through, view.filters.accessBefore, view.filters.accessAfter, view.filters.permissionChanged,
      entry.id, new Date(entry.at).toISOString(), entry.action, entry.templateId, entry.previousRevision,
      entry.revision, entry.targetRevision, entry.stateRevision, entry.changedFields.join('|'), entry.accessBefore, entry.accessAfter]);
    text = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
  }
  return { ...view, format, text, contentType, filename: `audit-export-template-audit.${extension}`,
    bytes: textEncoder.encode(text).byteLength, sha256: await sha256(text) };
}
