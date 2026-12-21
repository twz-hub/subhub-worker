import type { SourceChangeCounts, SourceSyncOutcome } from './sync-observations';
import { normalizeChangeCounts } from './sync-observations';
import { PublicError, textEncoder } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;
const outcomes = new Set<SourceSyncOutcome>(['changed', 'unchanged', 'parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed']);
const validSourceId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIMESTAMP;
const integer = (value: unknown, minimum: number, maximum: number): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export const SOURCE_SYNC_HISTORY_LIMITS = Object.freeze({ entries: 256, page: 64, defaultPage: 32, bytes: 96 * 1024 });

export interface SourceSyncHistoryEntry {
  id: number;
  sourceId: string;
  outcome: SourceSyncOutcome;
  at: number;
  counts?: SourceChangeCounts;
}

export interface SourceSyncHistoryState {
  version: 1;
  sequence: number;
  truncated: boolean;
  legacyCoverageUnknown: boolean;
  entries: SourceSyncHistoryEntry[];
}

export interface SourceSyncHistoryQuery {
  sourceId: string | null;
  outcome: SourceSyncOutcome | null;
  from: number | null;
  through: number | null;
  beforeId: number | null;
  limit: number;
}

export type SourceSyncHistoryFormat = 'json' | 'ndjson' | 'csv';
export interface SourceSyncHistoryExportQuery extends SourceSyncHistoryQuery { format: SourceSyncHistoryFormat }

export class SourceSyncHistoryCursorError extends PublicError {
  constructor() { super('订阅同步历史游标已失效或不匹配筛选'); }
}

export class SourceSyncHistoryStorageCorruptionError extends PublicError {
  constructor() { super('订阅同步历史存储损坏，拒绝操作'); }
}

export function emptySourceSyncHistory(legacyCoverageUnknown = false): SourceSyncHistoryState {
  return { version: 1, sequence: 0, truncated: false, legacyCoverageUnknown, entries: [] };
}

function validEntry(value: unknown): value is SourceSyncHistoryEntry {
  if (!record(value) || Object.keys(value).some(key => !['id', 'sourceId', 'outcome', 'at', 'counts'].includes(key)) ||
      !integer(value.id, 1, MAX_SEQUENCE) || !validSourceId(value.sourceId) || !outcomes.has(value.outcome as SourceSyncOutcome) ||
      !timestamp(value.at)) return false;
  if (value.counts === undefined) return true;
  return value.outcome === 'changed' && normalizeChangeCounts(value.counts) !== null &&
    JSON.stringify(normalizeChangeCounts(value.counts)) === JSON.stringify(value.counts);
}

export function readSourceSyncHistory(input: unknown, legacyCoverageUnknown = false): SourceSyncHistoryState {
  if (input === undefined) return emptySourceSyncHistory(legacyCoverageUnknown);
  if (!record(input) || Object.keys(input).some(key => !['version', 'sequence', 'truncated', 'legacyCoverageUnknown', 'entries'].includes(key)) ||
      input.version !== 1 || !integer(input.sequence, 0, MAX_SEQUENCE) || typeof input.truncated !== 'boolean' ||
      typeof input.legacyCoverageUnknown !== 'boolean' || !Array.isArray(input.entries) ||
      input.entries.length > SOURCE_SYNC_HISTORY_LIMITS.entries || Object.keys(input.entries).length !== input.entries.length ||
      input.entries.some(entry => !validEntry(entry)) ||
      new Set(input.entries.map(entry => (entry as SourceSyncHistoryEntry).id)).size !== input.entries.length) {
    throw new SourceSyncHistoryStorageCorruptionError();
  }
  const entries = input.entries as SourceSyncHistoryEntry[];
  for (let index = 0; index < entries.length; index++) {
    if (entries[index].id > input.sequence || index === 0 && entries[index].id !== input.sequence ||
        index > 0 && entries[index - 1].id !== entries[index].id + 1) {
      throw new SourceSyncHistoryStorageCorruptionError();
    }
  }
  if (input.truncated !== (input.sequence > entries.length)) throw new SourceSyncHistoryStorageCorruptionError();
  let serialized: string;
  try { serialized = JSON.stringify(input); } catch { throw new SourceSyncHistoryStorageCorruptionError(); }
  if (textEncoder.encode(serialized).byteLength > SOURCE_SYNC_HISTORY_LIMITS.bytes) throw new SourceSyncHistoryStorageCorruptionError();
  return { version: 1, sequence: input.sequence, truncated: input.truncated,
    legacyCoverageUnknown: input.legacyCoverageUnknown, entries: entries.map(entry => ({ ...entry,
      ...(entry.counts ? { counts: normalizeChangeCounts(entry.counts)! } : {}) })) };
}

export function hasLegacySourceSyncObservations(input: unknown): boolean {
  if (!record(input) || !record(input.sources)) return false;
  return Object.values(input.sources).some(source => record(source) && integer(source.attempts, 1, MAX_SEQUENCE));
}

export function appendSourceSyncHistory(input: SourceSyncHistoryState, sourceId: string, outcome: SourceSyncOutcome,
  at: number, counts?: SourceChangeCounts): SourceSyncHistoryState {
  const state = readSourceSyncHistory(input);
  if (!validSourceId(sourceId) || !outcomes.has(outcome) || !timestamp(at) ||
      counts !== undefined && (outcome !== 'changed' || normalizeChangeCounts(counts) === null)) return state;
  if (state.sequence >= MAX_SEQUENCE) throw new SourceSyncHistoryStorageCorruptionError();
  const entry: SourceSyncHistoryEntry = { id: state.sequence + 1, sourceId, outcome, at,
    ...(counts ? { counts: normalizeChangeCounts(counts)! } : {}) };
  const entries = [entry, ...state.entries].slice(0, SOURCE_SYNC_HISTORY_LIMITS.entries);
  let truncated = state.truncated || state.sequence + 1 > entries.length;
  let next = { version: 1 as const, sequence: entry.id, truncated,
    legacyCoverageUnknown: state.legacyCoverageUnknown, entries };
  while (textEncoder.encode(JSON.stringify(next)).byteLength > SOURCE_SYNC_HISTORY_LIMITS.bytes && entries.length > 1) {
    entries.pop();
    truncated = true;
    next = { ...next, truncated, entries };
  }
  if (textEncoder.encode(JSON.stringify(next)).byteLength > SOURCE_SYNC_HISTORY_LIMITS.bytes) throw new SourceSyncHistoryStorageCorruptionError();
  return next;
}

const invalidQuery = () => new PublicError('订阅同步历史查询参数无效');

function parseQuery(params: URLSearchParams, includeFormat: boolean): SourceSyncHistoryQuery | SourceSyncHistoryExportQuery {
  const allowed = new Set(['sourceId', 'outcome', 'from', 'through', 'beforeId', 'limit', ...(includeFormat ? ['format'] : [])]);
  const values = new Map<string, string>();
  params.forEach((value, key) => {
    if (!allowed.delete(key)) throw invalidQuery();
    values.set(key, value);
  });
  const sourceId = values.get('sourceId');
  const outcomeText = values.get('outcome');
  const fromText = values.get('from');
  const throughText = values.get('through');
  const beforeText = values.get('beforeId');
  const limitText = values.get('limit') ?? String(SOURCE_SYNC_HISTORY_LIMITS.defaultPage);
  const format = values.get('format') ?? 'json';
  const parseTimestamp = (value: string | undefined): number | null | undefined => value === undefined ? null
    : /^(?:0|[1-9]\d{0,15})$/.test(value) && timestamp(Number(value)) ? Number(value) : undefined;
  const from = parseTimestamp(fromText), through = parseTimestamp(throughText);
  const beforeId = beforeText === undefined ? null : /^(?:[1-9]\d{0,15})$/.test(beforeText) && integer(Number(beforeText), 1, MAX_SEQUENCE)
    ? Number(beforeText) : undefined;
  const limit = /^(?:[1-9]|[1-5]\d|6[0-4])$/.test(limitText) ? Number(limitText) : undefined;
  if (sourceId !== undefined && !validSourceId(sourceId) || outcomeText !== undefined && !outcomes.has(outcomeText as SourceSyncOutcome) ||
      from === undefined || through === undefined || beforeId === undefined || limit === undefined ||
      from !== null && through !== null && from > through || includeFormat && !['json', 'ndjson', 'csv'].includes(format)) throw invalidQuery();
  const query: SourceSyncHistoryQuery = { sourceId: sourceId ?? null, outcome: outcomeText as SourceSyncOutcome | undefined ?? null,
    from, through, beforeId, limit };
  return includeFormat ? { ...query, format: format as SourceSyncHistoryFormat } : query;
}

export function parseSourceSyncHistoryQuery(params: URLSearchParams): SourceSyncHistoryQuery {
  return parseQuery(params, false) as SourceSyncHistoryQuery;
}

export function parseSourceSyncHistoryExportQuery(params: URLSearchParams): SourceSyncHistoryExportQuery {
  return parseQuery(params, true) as SourceSyncHistoryExportQuery;
}

function matches(entry: SourceSyncHistoryEntry, query: SourceSyncHistoryQuery): boolean {
  return (query.sourceId === null || entry.sourceId === query.sourceId) && (query.outcome === null || entry.outcome === query.outcome) &&
    (query.from === null || entry.at >= query.from) && (query.through === null || entry.at <= query.through);
}

export function querySourceSyncHistory(input: unknown, query: SourceSyncHistoryQuery, generatedAt = Date.now()) {
  const state = readSourceSyncHistory(input);
  const matching = state.entries.filter(entry => matches(entry, query));
  if (query.beforeId !== null && !matching.some(entry => entry.id === query.beforeId)) throw new SourceSyncHistoryCursorError();
  const eligible = query.beforeId === null ? matching : matching.filter(entry => entry.id < query.beforeId!);
  const entries = eligible.slice(0, query.limit);
  const nextBeforeId = eligible.length > entries.length && entries.length ? entries[entries.length - 1].id : null;
  return { version: 1, scope: 'retained_subscription_sync_history', generatedAt, sequence: state.sequence,
    partial: state.truncated || state.legacyCoverageUnknown,
    coverage: state.legacyCoverageUnknown ? 'legacy_observations_not_reconstructed' : 'since_history_enabled',
    total: matching.length, filters: { sourceId: query.sourceId, outcome: query.outcome, from: query.from,
      through: query.through, beforeId: query.beforeId, limit: query.limit }, entries, nextBeforeId };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function sourceSyncHistoryDownload(input: unknown, query: SourceSyncHistoryExportQuery, generatedAt = Date.now()) {
  const report = querySourceSyncHistory(input, query, generatedAt);
  let text: string;
  let contentType: string;
  if (query.format === 'json') {
    text = JSON.stringify(report);
    contentType = 'application/json; charset=utf-8';
  } else if (query.format === 'ndjson') {
    const { entries, ...summary } = report;
    text = [JSON.stringify({ type: 'summary', ...summary }), ...entries.map(entry => JSON.stringify({ type: 'sync', ...entry }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['recordType', 'version', 'scope', 'generatedAt', 'sequence', 'partial', 'coverage', 'total', 'nextBeforeId',
      'sourceIdFilter', 'outcomeFilter', 'from', 'through', 'beforeId', 'limit', 'id', 'sourceId', 'outcome', 'at', 'counts'];
    const summary = ['summary', report.version, report.scope, report.generatedAt, report.sequence, report.partial, report.coverage,
      report.total, report.nextBeforeId, query.sourceId, query.outcome, query.from, query.through, query.beforeId, query.limit,
      ...Array(5).fill(null)];
    const entries = report.entries.map(entry => ['sync', report.version, report.scope, report.generatedAt, report.sequence,
      report.partial, report.coverage, report.total, report.nextBeforeId, query.sourceId, query.outcome, query.from, query.through,
      query.beforeId, query.limit, entry.id, entry.sourceId, entry.outcome, entry.at, entry.counts ? JSON.stringify(entry.counts) : null]);
    text = [columns, summary, ...entries].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
  }
  if (textEncoder.encode(text).byteLength > SOURCE_SYNC_HISTORY_LIMITS.bytes) throw new SourceSyncHistoryStorageCorruptionError();
  return { text, contentType, filename: `subscription-sync-history.${query.format}`, partial: report.partial, total: report.total };
}
