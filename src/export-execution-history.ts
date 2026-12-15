import { EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { PublicError } from './util';

export const EXPORT_EXECUTION_HISTORY_LIMITS = Object.freeze({
  entries: 512,
  bytes: 128 * 1024,
  maxAgeMs: 90 * 86_400_000,
  days: 90,
  page: 100,
  selectedCount: 5000,
  outputBytes: 64 * 1024 * 1024,
  durationMs: 3_600_000,
});

export type ExportExecutionHistoryOutcome = 'ready' | 'review_required' | 'blocked' | 'empty';
export type ExportExecutionHistoryReason = 'invalid_request' | 'stale_plan' | 'blocked_plan' | 'review_required' |
  'empty_selection' | 'serialization_failed' | 'rate_limited' | 'internal_error';

export interface ExportExecutionHistoryEntry {
  id: number;
  at: number;
  format: ExportCompatibilityFormat;
  status: 'completed' | 'rejected';
  outcome: ExportExecutionHistoryOutcome;
  selectedCount: number;
  bytes: number | null;
  durationMs: number;
  reason?: ExportExecutionHistoryReason;
}

export interface ExportExecutionHistoryState {
  version: 1;
  sequence: number;
  entries: ExportExecutionHistoryEntry[];
}

export type ExportExecutionHistoryEvent = Omit<ExportExecutionHistoryEntry, 'id' | 'at'>;

export interface ExportExecutionHistoryQuery {
  days: number;
  limit: number;
  before: number | null;
  exportFormat: ExportCompatibilityFormat | null;
  status: 'completed' | 'rejected' | null;
  outcome: ExportExecutionHistoryOutcome | null;
  reason: ExportExecutionHistoryReason | null;
  minDurationMs: number | null;
  maxDurationMs: number | null;
  format: 'json' | 'ndjson' | 'csv';
  scope?: 'full' | 'summary' | 'statistics';
  compare?: 'previous';
}

const formats = new Set<ExportCompatibilityFormat>(EXPORT_COMPATIBILITY_FORMATS);
const outcomes = new Set<ExportExecutionHistoryOutcome>(['ready', 'review_required', 'blocked', 'empty']);
const reasons = new Set<ExportExecutionHistoryReason>(['invalid_request', 'stale_plan', 'blocked_plan', 'review_required',
  'empty_selection', 'serialization_failed', 'rate_limited', 'internal_error']);
const entryKeys = new Set(['id', 'at', 'format', 'status', 'outcome', 'selectedCount', 'bytes', 'durationMs', 'reason']);
const empty = (): ExportExecutionHistoryState => ({ version: 1, sequence: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function validNow(nowMs: number) {
  return Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000;
}

function validEntry(value: unknown, nowMs: number): value is ExportExecutionHistoryEntry {
  if (!isRecord(value) || Object.keys(value).some(key => !entryKeys.has(key)) || !isInteger(value.id) || value.id < 1 ||
      !isInteger(value.at) || value.at > nowMs || !formats.has(value.format as ExportCompatibilityFormat) ||
      value.status !== 'completed' && value.status !== 'rejected' || !outcomes.has(value.outcome as ExportExecutionHistoryOutcome) ||
      !isInteger(value.selectedCount) || value.selectedCount > EXPORT_EXECUTION_HISTORY_LIMITS.selectedCount ||
      !isInteger(value.durationMs) || value.durationMs > EXPORT_EXECUTION_HISTORY_LIMITS.durationMs) return false;
  if (value.status === 'completed') {
    return value.outcome === 'ready' && value.selectedCount > 0 && isInteger(value.bytes) &&
      value.bytes <= EXPORT_EXECUTION_HISTORY_LIMITS.outputBytes && value.reason === undefined;
  }
  return value.outcome !== 'ready' && value.bytes === null && reasons.has(value.reason as ExportExecutionHistoryReason);
}

function encodedSize(value: unknown) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function copyEntry(entry: ExportExecutionHistoryEntry): ExportExecutionHistoryEntry {
  return { id: entry.id, at: entry.at, format: entry.format, status: entry.status, outcome: entry.outcome,
    selectedCount: entry.selectedCount, bytes: entry.bytes, durationMs: entry.durationMs,
    ...(entry.reason ? { reason: entry.reason } : {}) };
}

function emptyRead(degraded: boolean) {
  return { state: empty(), degraded, partial: false };
}

export function readExportExecutionHistory(input: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs)) return emptyRead(true);
  if (input === undefined || input === null) return emptyRead(false);
  if (!isRecord(input) || Object.keys(input).some(key => !['version', 'sequence', 'entries'].includes(key)) ||
      input.version !== 1 || !isInteger(input.sequence) || !Array.isArray(input.entries) ||
      input.entries.length > EXPORT_EXECUTION_HISTORY_LIMITS.entries || encodedSize(input) > EXPORT_EXECUTION_HISTORY_LIMITS.bytes) {
    return emptyRead(true);
  }

  const entries: ExportExecutionHistoryEntry[] = [];
  let previousId = 0;
  let previousAt = 0;
  for (const candidate of input.entries) {
    if (!validEntry(candidate, nowMs) || candidate.id <= previousId || candidate.id > Number(input.sequence) ||
        previousId !== 0 && candidate.id !== previousId + 1 || candidate.at < previousAt) return emptyRead(true);
    previousId = candidate.id;
    previousAt = candidate.at;
    if (candidate.at > nowMs - EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs) entries.push(copyEntry(candidate));
  }
  if (previousId > Number(input.sequence) || Number(input.sequence) > 0 && previousId === 0 && input.entries.length > 0) {
    return emptyRead(true);
  }
  const state = { version: 1 as const, sequence: Number(input.sequence), entries };
  const partial = state.sequence > state.entries.length;
  return { state, degraded: false, partial };
}

export function appendExportExecutionHistory(input: unknown, event: ExportExecutionHistoryEvent, nowMs = Date.now()) {
  const read = readExportExecutionHistory(input, nowMs);
  if (read.degraded || !validNow(nowMs) || read.state.sequence >= Number.MAX_SAFE_INTEGER) {
    return { ...read, appended: false };
  }
  const latest = read.state.entries.at(-1);
  if (latest && latest.at > nowMs) {
    return { ...read, appended: false };
  }
  const candidate = { ...event, id: read.state.sequence + 1, at: nowMs };
  if (!validEntry(candidate, nowMs) || read.state.entries.length > 0 && candidate.at < read.state.entries.at(-1)!.at) {
    return { ...read, appended: false };
  }
  const entries = [...read.state.entries, copyEntry(candidate)];
  let next: ExportExecutionHistoryState = { version: 1, sequence: candidate.id, entries };
  while (entries.length > EXPORT_EXECUTION_HISTORY_LIMITS.entries || encodedSize(next) > EXPORT_EXECUTION_HISTORY_LIMITS.bytes) {
    if (entries.length <= 1) return { ...read, appended: false };
    entries.shift();
    next = { version: 1, sequence: candidate.id, entries };
  }
  return { state: next, degraded: false, partial: next.sequence > next.entries.length, appended: true };
}

function rejectQuery(): never {
  throw new PublicError('导出执行记录查询无效');
}

export function parseExportExecutionHistoryQuery(params: URLSearchParams): ExportExecutionHistoryQuery {
  const allowed = new Set(['days', 'limit', 'before', 'exportFormat', 'status', 'outcome', 'reason',
    'minDurationMs', 'maxDurationMs', 'format', 'scope', 'compare']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const daysText = params.get('days') ?? '30';
  const limitText = params.get('limit') ?? '50';
  const beforeText = params.get('before');
  const exportFormat = params.get('exportFormat');
  const status = params.get('status');
  const outcome = params.get('outcome');
  const reason = params.get('reason');
  const minDurationText = params.get('minDurationMs');
  const maxDurationText = params.get('maxDurationMs');
  const format = params.get('format') ?? 'json';
  const scope = params.get('scope');
  const compare = params.get('compare');
  if (invalid || !/^(?:[1-9]|[1-8]\d|90)$/.test(daysText) || !/^(?:[1-9]|[1-9]\d|100)$/.test(limitText) ||
      beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText) ||
      beforeText !== null && !Number.isSafeInteger(Number(beforeText)) ||
      exportFormat !== null && !formats.has(exportFormat as ExportCompatibilityFormat) ||
      status !== null && status !== 'completed' && status !== 'rejected' ||
      outcome !== null && !outcomes.has(outcome as ExportExecutionHistoryOutcome) ||
      reason !== null && !reasons.has(reason as ExportExecutionHistoryReason) ||
      minDurationText !== null && !/^(?:0|[1-9]\d{0,6})$/.test(minDurationText) ||
      maxDurationText !== null && !/^(?:0|[1-9]\d{0,6})$/.test(maxDurationText) ||
      minDurationText !== null && Number(minDurationText) > EXPORT_EXECUTION_HISTORY_LIMITS.durationMs ||
      maxDurationText !== null && Number(maxDurationText) > EXPORT_EXECUTION_HISTORY_LIMITS.durationMs ||
      minDurationText !== null && maxDurationText !== null && Number(minDurationText) > Number(maxDurationText) ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv' ||
      scope !== null && scope !== 'full' && scope !== 'summary' && scope !== 'statistics' ||
      compare !== null && compare !== 'previous' || compare !== null && beforeText !== null) return rejectQuery();
  return { days: Number(daysText), limit: Number(limitText), before: beforeText === null ? null : Number(beforeText),
    exportFormat: exportFormat as ExportCompatibilityFormat | null, status: status as 'completed' | 'rejected' | null,
    outcome: outcome as ExportExecutionHistoryOutcome | null, reason: reason as ExportExecutionHistoryReason | null,
    minDurationMs: minDurationText === null ? null : Number(minDurationText),
    maxDurationMs: maxDurationText === null ? null : Number(maxDurationText),
    format: format as ExportExecutionHistoryQuery['format'],
    ...(scope === null ? {} : { scope: scope as ExportExecutionHistoryQuery['scope'] }),
    ...(compare === null ? {} : { compare: compare as 'previous' }) };
}

function validQuery(query: ExportExecutionHistoryQuery) {
  return isRecord(query) && Object.keys(query).every(key => ['days', 'limit', 'before', 'exportFormat', 'status', 'outcome',
    'reason', 'minDurationMs', 'maxDurationMs', 'format', 'scope', 'compare'].includes(key)) &&
    Number.isSafeInteger(query.days) && query.days >= 1 && query.days <= EXPORT_EXECUTION_HISTORY_LIMITS.days &&
    Number.isSafeInteger(query.limit) && query.limit >= 1 && query.limit <= EXPORT_EXECUTION_HISTORY_LIMITS.page &&
    (query.before === null || Number.isSafeInteger(query.before) && query.before > 0) &&
    (query.exportFormat === null || formats.has(query.exportFormat)) &&
    (query.status === null || query.status === 'completed' || query.status === 'rejected') &&
    (query.outcome === null || outcomes.has(query.outcome)) &&
    (query.reason === null || reasons.has(query.reason)) &&
    (query.minDurationMs === null || Number.isSafeInteger(query.minDurationMs) && query.minDurationMs >= 0 &&
      query.minDurationMs <= EXPORT_EXECUTION_HISTORY_LIMITS.durationMs) &&
    (query.maxDurationMs === null || Number.isSafeInteger(query.maxDurationMs) && query.maxDurationMs >= 0 &&
      query.maxDurationMs <= EXPORT_EXECUTION_HISTORY_LIMITS.durationMs) &&
    (query.minDurationMs === null || query.maxDurationMs === null || query.minDurationMs <= query.maxDurationMs) &&
    (query.format === 'json' || query.format === 'ndjson' || query.format === 'csv') &&
    (query.scope === undefined || query.scope === 'full' || query.scope === 'summary' || query.scope === 'statistics') &&
    (query.compare === undefined || query.compare === 'previous');
}

function dayStamp(time: number) {
  return new Date(time).toISOString().slice(0, 10);
}

interface TrendBucket {
  day: string;
  format: ExportCompatibilityFormat;
  attempts: number;
  completed: number;
  rejected: number;
  selectedCount: number;
  bytes: number;
  durationTotal: number;
}

function trendRow(bucket: TrendBucket) {
  return { day: bucket.day, format: bucket.format, attempts: bucket.attempts, completed: bucket.completed,
    rejected: bucket.rejected, selectedCount: bucket.selectedCount, bytes: bucket.bytes,
    averageDurationMs: bucket.attempts ? Math.round(bucket.durationTotal / bucket.attempts) : 0 };
}

type ExecutionTotals = { attempts: number; completed: number; rejected: number; selectedCount: number; bytes: number; durationTotal: number };

function emptyExecutionTotals(): ExecutionTotals {
  return { attempts: 0, completed: 0, rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 };
}

function executionTotals(entries: ExportExecutionHistoryEntry[]): ExecutionTotals {
  const totals = emptyExecutionTotals();
  for (const entry of entries) {
    totals.attempts++;
    totals[entry.status]++;
    totals.selectedCount += entry.selectedCount;
    totals.bytes += entry.bytes ?? 0;
    totals.durationTotal += entry.durationMs;
  }
  return totals;
}

function executionSummary(totals: ExecutionTotals) {
  return { attempts: totals.attempts, completed: totals.completed, rejected: totals.rejected,
    selectedCount: totals.selectedCount, bytes: totals.bytes,
    averageDurationMs: totals.attempts ? Math.round(totals.durationTotal / totals.attempts) : 0 };
}

function executionDelta(current: ReturnType<typeof executionSummary>, previous: ReturnType<typeof executionSummary>) {
  return Object.fromEntries(Object.keys(current).map(key => [key,
    Number(current[key as keyof typeof current]) - Number(previous[key as keyof typeof previous])])) as ReturnType<typeof executionSummary>;
}

function filterExecutionEntries(entries: ExportExecutionHistoryEntry[], query: ExportExecutionHistoryQuery,
  fromAt: number, throughAt: number) {
  return entries.filter(entry => entry.at >= fromAt && entry.at <= throughAt &&
    (query.exportFormat === null || entry.format === query.exportFormat) &&
    (query.status === null || entry.status === query.status) &&
    (query.outcome === null || entry.outcome === query.outcome) &&
    (query.reason === null || entry.reason === query.reason) &&
    (query.minDurationMs === null || entry.durationMs >= query.minDurationMs) &&
    (query.maxDurationMs === null || entry.durationMs <= query.maxDurationMs)).sort((left, right) => left.id - right.id);
}

export function exportExecutionHistoryView(input: unknown, query: ExportExecutionHistoryQuery, nowMs = Date.now()) {
  if (!validQuery(query) || !validNow(nowMs)) rejectQuery();
  const read = readExportExecutionHistory(input, nowMs);
  const through = dayStamp(nowMs);
  const throughAt = Date.parse(`${through}T00:00:00.000Z`);
  const from = dayStamp(throughAt - (query.days - 1) * 86_400_000);
  const fromAt = Date.parse(`${from}T00:00:00.000Z`);
  const matching = filterExecutionEntries(read.state.entries, query, fromAt, nowMs);
  const older = matching.filter(entry => query.before === null || entry.id < query.before);
  const entries = older.slice(-query.limit).reverse();
  const nextBefore = older.length > entries.length && entries.length ? String(entries.at(-1)!.id) : null;
  const totals = emptyExecutionTotals();
  const formatBuckets = new Map<ExportCompatibilityFormat, TrendBucket>();
  const dailyBuckets = new Map<string, TrendBucket>();
  for (const format of EXPORT_COMPATIBILITY_FORMATS) {
    formatBuckets.set(format, { day: '', format, attempts: 0, completed: 0, rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 });
  }
  for (let dayOffset = 0; dayOffset < query.days; dayOffset++) {
    const day = dayStamp(fromAt + dayOffset * 86_400_000);
    for (const format of EXPORT_COMPATIBILITY_FORMATS) {
      if (query.exportFormat !== null && query.exportFormat !== format) continue;
      dailyBuckets.set(`${day}\0${format}`, { day, format, attempts: 0, completed: 0, rejected: 0,
        selectedCount: 0, bytes: 0, durationTotal: 0 });
    }
  }
  for (const entry of matching) {
    const formatBucket = formatBuckets.get(entry.format)!;
    const dailyBucket = dailyBuckets.get(`${dayStamp(entry.at)}\0${entry.format}`);
    if (!dailyBucket) continue;
    totals.attempts++;
    totals[entry.status]++;
    totals.selectedCount += entry.selectedCount;
    totals.bytes += entry.bytes ?? 0;
    totals.durationTotal += entry.durationMs;
    for (const bucket of [formatBucket, dailyBucket]) {
      bucket.attempts++;
      bucket[bucketKey(entry.status)]++;
      bucket.selectedCount += entry.selectedCount;
      bucket.bytes += entry.bytes ?? 0;
      bucket.durationTotal += entry.durationMs;
    }
  }
  const summary = executionSummary(totals);
  const byFormat = [...formatBuckets.values()].filter(bucket => query.exportFormat === null || bucket.format === query.exportFormat)
    .map(bucket => ({ format: bucket.format, attempts: bucket.attempts, completed: bucket.completed, rejected: bucket.rejected,
      selectedCount: bucket.selectedCount, bytes: bucket.bytes,
      averageDurationMs: bucket.attempts ? Math.round(bucket.durationTotal / bucket.attempts) : 0 }));
  const daily = [...dailyBuckets.values()].sort((left, right) => left.day.localeCompare(right.day) ||
    EXPORT_COMPATIBILITY_FORMATS.indexOf(left.format) - EXPORT_COMPATIBILITY_FORMATS.indexOf(right.format)).map(trendRow);
  const reportScope = query.scope ?? 'full';
  const previousFromAt = fromAt - query.days * 86_400_000;
  const previousThroughAt = fromAt - 1;
  const previousEntries = query.compare === 'previous'
    ? filterExecutionEntries(read.state.entries, query, previousFromAt, previousThroughAt) : [];
  const hasHistoryGap = read.state.sequence > read.state.entries.length;
  const windowComplete = (windowFrom: number) => windowFrom >= nowMs - EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs &&
    (!hasHistoryGap || read.state.entries.length > 0 && read.state.entries[0].at <= windowFrom);
  const previousComplete = query.compare !== 'previous' || windowComplete(fromAt) && windowComplete(previousFromAt);
  const previousSummary = executionSummary(executionTotals(previousEntries));
  const comparison = query.compare === 'previous' ? {
    mode: 'previous' as const, complete: previousComplete, current: summary, previous: previousSummary,
    delta: previousComplete ? executionDelta(summary, previousSummary) : null,
  } : null;
  return { version: 1 as const, scope: 'export_execution_history' as const, reportScope,
    generatedAt: new Date(nowMs).toISOString(),
    window: { from, through, days: query.days }, degraded: read.degraded, partial: read.partial,
    retention: { maxEntries: EXPORT_EXECUTION_HISTORY_LIMITS.entries,
      maxAgeDays: EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs / 86_400_000, retainedEntries: read.state.entries.length },
    filters: { exportFormat: query.exportFormat, status: query.status, outcome: query.outcome, reason: query.reason,
      minDurationMs: query.minDurationMs, maxDurationMs: query.maxDurationMs }, matchingEntries: matching.length,
    summary, comparison,
    byFormat: reportScope === 'summary' ? [] : byFormat,
    daily: reportScope === 'summary' ? [] : daily,
    entries: reportScope === 'full' ? entries : [], nextBefore: reportScope === 'full' ? nextBefore : null };
}

function bucketKey(status: 'completed' | 'rejected'): 'completed' | 'rejected' {
  return status;
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function exportExecutionHistoryDownload(input: unknown, query: ExportExecutionHistoryQuery, nowMs = Date.now()) {
  const view = exportExecutionHistoryView(input, query, nowMs);
  const base = 'subhub-export-execution-history';
  if (query.format === 'json') return { format: query.format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(view), nextBefore: view.nextBefore };
  if (query.format === 'ndjson') return { format: query.format, filename: `${base}.ndjson`,
    contentType: 'application/x-ndjson; charset=utf-8',
    text: [JSON.stringify({ type: 'metadata', ...view, entries: undefined, daily: undefined, byFormat: undefined }),
      ...view.entries.map(entry => JSON.stringify({ type: 'entry', ...entry })),
      ...view.daily.map(row => JSON.stringify({ type: 'daily', ...row })),
      ...view.byFormat.map(row => JSON.stringify({ type: 'format', ...row }))].join('\n') + '\n', nextBefore: view.nextBefore };
  const columns = ['record_type', 'id', 'at', 'export_format', 'status', 'outcome', 'selected_count', 'bytes',
    'duration_ms', 'reason', 'attempts', 'completed', 'rejected', 'average_duration_ms', 'filters', 'report_scope', 'comparison'];
  const row = (values: unknown[]) => `${values.map(csvCell).join(',')}\r\n`;
  const text = '\uFEFF' + row(columns) + row(['metadata', null, view.generatedAt, null, null, null,
    view.summary.selectedCount, view.summary.bytes, null, null, view.summary.attempts,
    view.summary.completed, view.summary.rejected, view.summary.averageDurationMs, view.filters, view.reportScope, view.comparison]) +
    view.entries.map(entry => row(['entry', entry.id, new Date(entry.at).toISOString(), entry.format, entry.status,
      entry.outcome, entry.selectedCount, entry.bytes, entry.durationMs, entry.reason, null, null, null, null, null])).join('') +
    view.daily.map(item => row(['daily', null, item.day, item.format, null, null, item.selectedCount, item.bytes,
      null, null, item.attempts, item.completed, item.rejected, item.averageDurationMs, null])).join('') +
    view.byFormat.map(item => row(['format', null, null, item.format, null, null, item.selectedCount, item.bytes,
      null, null, item.attempts, item.completed, item.rejected, item.averageDurationMs, null])).join('');
  return { format: query.format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text,
    nextBefore: view.nextBefore };
}
