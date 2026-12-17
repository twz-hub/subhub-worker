import { AUDIT_RETENTION_DAYS } from './audit-retention';
import { PublicError, sha256, textEncoder } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
export const AUDIT_RETENTION_HISTORY_LIMITS = Object.freeze({ entries: 128, page: 50 });

export interface AuditRetentionChange {
  id: number;
  at: number;
  policyRevision: number;
  previousMaxAgeDays: typeof AUDIT_RETENTION_DAYS[number];
  maxAgeDays: typeof AUDIT_RETENTION_DAYS[number];
  expectedSequence: number;
  entriesBeforeApply: number;
  prunedEntries: number;
  retainedEntries: number;
}

export interface AuditRetentionHistoryState { version: 1; sequence: number; entries: AuditRetentionChange[] }
export interface AuditRetentionHistoryQuery {
  beforeId: number | null;
  fromAt: number | null;
  throughAt: number | null;
  maxAgeDays: typeof AUDIT_RETENTION_DAYS[number] | null;
  limit: number;
}
export type AuditRetentionHistoryExportFormat = 'json' | 'ndjson' | 'csv';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number => Number.isSafeInteger(value) &&
  Number(value) >= minimum && Number(value) <= maximum;
const validDays = (value: unknown): value is typeof AUDIT_RETENTION_DAYS[number] =>
  AUDIT_RETENTION_DAYS.includes(value as typeof AUDIT_RETENTION_DAYS[number]);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const empty = (): AuditRetentionHistoryState => ({ version: 1, sequence: 0, entries: [] });

function validChange(value: unknown, nowMs: number): value is AuditRetentionChange {
  return record(value) && exactKeys(value, ['id', 'at', 'policyRevision', 'previousMaxAgeDays', 'maxAgeDays',
    'expectedSequence', 'entriesBeforeApply', 'prunedEntries', 'retainedEntries']) &&
    integer(value.id, 1) && integer(value.at, 0, nowMs) && integer(value.policyRevision, 1) &&
    validDays(value.previousMaxAgeDays) && validDays(value.maxAgeDays) && value.previousMaxAgeDays !== value.maxAgeDays &&
    integer(value.expectedSequence) && integer(value.entriesBeforeApply, 0, 200) &&
    integer(value.prunedEntries, 0, value.entriesBeforeApply) &&
    integer(value.retainedEntries, 0, value.entriesBeforeApply) &&
    value.prunedEntries + value.retainedEntries === value.entriesBeforeApply;
}

export function readAuditRetentionHistory(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true, partial: false });
  if (!integer(nowMs, 0, MAX_TIMESTAMP)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false, partial: false };
  if (!record(input) || !exactKeys(input, ['version', 'sequence', 'entries']) || input.version !== 1 ||
      !integer(input.sequence) || !Array.isArray(input.entries) || input.entries.length > AUDIT_RETENTION_HISTORY_LIMITS.entries ||
      input.entries.length > Number(input.sequence)) return fail();
  const entries: AuditRetentionChange[] = [];
  const firstId = Number(input.sequence) - input.entries.length + 1;
  let previousAt = -1;
  let previousRevision = 0;
  for (const [index, candidate] of input.entries.entries()) {
    if (!validChange(candidate, nowMs) || candidate.id !== firstId + index || candidate.at < previousAt ||
        candidate.policyRevision <= previousRevision) return fail();
    previousAt = candidate.at;
    previousRevision = candidate.policyRevision;
    entries.push({ ...candidate });
  }
  return { state: { version: 1 as const, sequence: Number(input.sequence), entries }, degraded: false,
    partial: Number(input.sequence) > entries.length };
}

export function appendAuditRetentionHistory(input: unknown, change: {
  policyRevision: number;
  previousMaxAgeDays: number;
  maxAgeDays: number;
  expectedSequence: number;
  entriesBeforeApply: number;
  prunedEntries: number;
  retainedEntries: number;
}, nowMs = Date.now()) {
  const read = readAuditRetentionHistory(input, nowMs);
  if (read.degraded) throw new PublicError('审计保留策略审计存储损坏');
  if (!integer(nowMs, 0, MAX_TIMESTAMP) || !integer(change.policyRevision, 1) ||
      !validDays(change.previousMaxAgeDays) || !validDays(change.maxAgeDays) || change.previousMaxAgeDays === change.maxAgeDays ||
      !integer(change.expectedSequence) || !integer(change.entriesBeforeApply, 0, 200) ||
      !integer(change.prunedEntries, 0, change.entriesBeforeApply) || !integer(change.retainedEntries, 0, change.entriesBeforeApply) ||
      change.prunedEntries + change.retainedEntries !== change.entriesBeforeApply ||
      read.state.sequence >= Number.MAX_SAFE_INTEGER || read.state.entries.at(-1)?.policyRevision !== undefined &&
      change.policyRevision <= read.state.entries.at(-1)!.policyRevision) {
    throw new PublicError('审计保留策略变更记录无效');
  }
  const entry: AuditRetentionChange = { id: read.state.sequence + 1, at: nowMs, ...change,
    previousMaxAgeDays: change.previousMaxAgeDays as AuditRetentionChange['previousMaxAgeDays'],
    maxAgeDays: change.maxAgeDays as AuditRetentionChange['maxAgeDays'] };
  const entries = [...read.state.entries, entry].slice(-AUDIT_RETENTION_HISTORY_LIMITS.entries);
  return { state: { version: 1 as const, sequence: entry.id, entries }, appended: { ...entry } };
}

export function parseAuditRetentionHistoryQuery(params: URLSearchParams): AuditRetentionHistoryQuery {
  const allowed = new Set(['beforeId', 'from', 'through', 'maxAgeDays', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => {
    if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true;
  });
  const parsePositive = (text: string | null) => text === null ? null : /^[1-9]\d{0,15}$/.test(text) &&
    Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  const parseTime = (text: string | null) => {
    if (text === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) return undefined;
    const value = Date.parse(text);
    return integer(value, 0, MAX_TIMESTAMP) && new Date(value).toISOString() === text ? value : undefined;
  };
  const beforeId = parsePositive(params.get('beforeId'));
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const daysText = params.get('maxAgeDays');
  const maxAgeDays = daysText === null ? null : /^(?:1|3|7)$/.test(daysText) ? Number(daysText) : undefined;
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  if (invalid || beforeId === undefined || fromAt === undefined || throughAt === undefined || maxAgeDays === undefined ||
      limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt) {
    throw new PublicError('审计保留策略审计查询无效');
  }
  return { beforeId, fromAt, throughAt, maxAgeDays: maxAgeDays as AuditRetentionHistoryQuery['maxAgeDays'], limit };
}

export function queryAuditRetentionHistory(input: unknown, query: AuditRetentionHistoryQuery, nowMs = Date.now()) {
  return retentionHistoryView(input, query, nowMs, false);
}

function retentionHistoryView(input: unknown, query: AuditRetentionHistoryQuery, nowMs: number, exporting: boolean) {
  if (!query || typeof query !== 'object' || !integer(nowMs, 0, MAX_TIMESTAMP) ||
      query.beforeId !== null && !integer(query.beforeId, 1) || query.fromAt !== null && !integer(query.fromAt, 0, MAX_TIMESTAMP) ||
      query.throughAt !== null && !integer(query.throughAt, 0, MAX_TIMESTAMP) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      query.maxAgeDays !== null && !validDays(query.maxAgeDays) || !integer(query.limit, 1, AUDIT_RETENTION_HISTORY_LIMITS.page) ||
      exporting && query.beforeId !== null) {
    throw new PublicError('审计保留策略审计查询无效');
  }
  const read = readAuditRetentionHistory(input, nowMs);
  const selected = read.state.entries.filter(entry => (query.maxAgeDays === null || entry.maxAgeDays === query.maxAgeDays) &&
    (query.fromAt === null || entry.at >= query.fromAt) && (query.throughAt === null || entry.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const entries = exporting ? before : before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'audit_retention_policy_changes', sequence: read.state.sequence,
    generatedAt: nowMs, degraded: read.degraded, partial: read.partial, total: selected.length,
    filters: { maxAgeDays: query.maxAgeDays, from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    entries: read.degraded ? [] : entries, nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function parseAuditRetentionHistoryExportQuery(params: URLSearchParams): {
  format: AuditRetentionHistoryExportFormat;
  query: AuditRetentionHistoryQuery;
} {
  const format = params.get('format') ?? 'json';
  if ((format !== 'json' && format !== 'ndjson' && format !== 'csv') || params.getAll('format').length > 1 ||
      params.has('beforeId') || params.has('limit')) throw new PublicError('审计保留策略账本导出参数无效');
  const filters = new URLSearchParams(params);
  filters.delete('format');
  try {
    return { format, query: parseAuditRetentionHistoryQuery(filters) };
  } catch (error) {
    if (error instanceof PublicError) throw new PublicError('审计保留策略账本导出参数无效');
    throw error;
  }
}

export async function exportAuditRetentionHistory(input: unknown, query: AuditRetentionHistoryQuery,
  format: AuditRetentionHistoryExportFormat, nowMs = Date.now()) {
  if (!['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('审计保留策略账本导出格式无效');
  const view = retentionHistoryView(input, query, nowMs, true);
  let text: string, contentType: string, extension: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
    extension = 'json';
  } else if (format === 'ndjson') {
    const manifest = { version: view.version, scope: view.scope, sequence: view.sequence, generatedAt: view.generatedAt,
      degraded: view.degraded, partial: view.partial, total: view.total, filters: view.filters };
    text = [JSON.stringify({ type: 'manifest', ...manifest }), ...view.entries.map(entry => JSON.stringify({ type: 'change', ...entry }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
    extension = 'ndjson';
  } else {
    const columns = ['record_type', 'version', 'scope', 'sequence', 'generated_at', 'degraded', 'partial', 'total',
      'max_age_days', 'from', 'through', 'id', 'at', 'policy_revision', 'previous_max_age_days', 'max_age_days_after',
      'expected_sequence', 'entries_before_apply', 'pruned_entries', 'retained_entries'];
    const rows: unknown[][] = [columns, ['manifest', view.version, view.scope, view.sequence, new Date(view.generatedAt).toISOString(),
      view.degraded, view.partial, view.total, view.filters.maxAgeDays, view.filters.from, view.filters.through,
      ...Array(columns.length - 11).fill(null)]];
    for (const entry of view.entries) rows.push(['change', view.version, view.scope, view.sequence, new Date(view.generatedAt).toISOString(),
      view.degraded, view.partial, view.total, view.filters.maxAgeDays, view.filters.from, view.filters.through, entry.id,
      new Date(entry.at).toISOString(), entry.policyRevision, entry.previousMaxAgeDays, entry.maxAgeDays, entry.expectedSequence,
      entry.entriesBeforeApply, entry.prunedEntries, entry.retainedEntries]);
    text = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
    extension = 'csv';
  }
  return { ...view, format, text, contentType, filename: `audit-retention-policy-history.${extension}`,
    bytes: textEncoder.encode(text).byteLength, sha256: await sha256(text) };
}
