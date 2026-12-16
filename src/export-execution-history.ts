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
export type ExportExecutionHistoryGroupDimension = 'status' | 'outcome' | 'day' | 'format' | 'reason' |
  'durationBand' | 'byteBand' | 'selectedCountBand';
export type ExportExecutionHistoryGroupBy = ExportExecutionHistoryGroupDimension |
  `${ExportExecutionHistoryGroupDimension},${ExportExecutionHistoryGroupDimension}` |
  `${ExportExecutionHistoryGroupDimension},${ExportExecutionHistoryGroupDimension},${ExportExecutionHistoryGroupDimension}`;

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
  fromAt?: number;
  throughAt?: number;
  idFrom?: number;
  idThrough?: number;
  limit: number;
  before: number | null;
  exportFormat: ExportCompatibilityFormat | null;
  exportFormats?: ExportCompatibilityFormat[];
  status: 'completed' | 'rejected' | null;
  outcome: ExportExecutionHistoryOutcome | null;
  reason: ExportExecutionHistoryReason | null;
  minDurationMs: number | null;
  maxDurationMs: number | null;
  minSelectedCount?: number | null;
  maxSelectedCount?: number | null;
  minBytes?: number | null;
  maxBytes?: number | null;
  format: 'json' | 'ndjson' | 'csv';
  scope?: 'full' | 'summary' | 'statistics';
  compare?: 'previous';
  groupBy?: ExportExecutionHistoryGroupBy;
}

const formats = new Set<ExportCompatibilityFormat>(EXPORT_COMPATIBILITY_FORMATS);
const groupDimensions: ExportExecutionHistoryGroupDimension[] = ['status', 'outcome', 'day', 'format', 'reason',
  'durationBand', 'byteBand', 'selectedCountBand'];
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

function normalizeGroupBy(value: string | null): ExportExecutionHistoryGroupBy | null {
  if (value === null) return null;
  const requested = value.split(',');
  if (requested.length < 1 || requested.length > 3 || requested.some(dimension => !groupDimensions.includes(
    dimension as ExportExecutionHistoryGroupDimension)) || new Set(requested).size !== requested.length) return null;
  return groupDimensions.filter(dimension => requested.includes(dimension)).join(',') as ExportExecutionHistoryGroupBy;
}

function validGroupBy(value: string): value is ExportExecutionHistoryGroupBy {
  return normalizeGroupBy(value) === value;
}

function parseUtcInstant(value: string | null): number | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isSafeInteger(at) && new Date(at).toISOString() === value ? at : null;
}

export function parseExportExecutionHistoryQuery(params: URLSearchParams): ExportExecutionHistoryQuery {
  const allowed = new Set(['days', 'from', 'through', 'limit', 'before', 'exportFormat', 'status', 'outcome', 'reason',
    'exportFormats',
    'idFrom', 'idThrough',
    'minDurationMs', 'maxDurationMs', 'minSelectedCount', 'maxSelectedCount', 'minBytes', 'maxBytes',
    'format', 'scope', 'compare', 'groupBy']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const daysText = params.get('days') ?? '30';
  const fromText = params.get('from');
  const throughText = params.get('through');
  const fromAt = parseUtcInstant(fromText);
  const throughAt = parseUtcInstant(throughText);
  const idFromText = params.get('idFrom');
  const idThroughText = params.get('idThrough');
  const idFrom = idFromText === null ? null : Number(idFromText);
  const idThrough = idThroughText === null ? null : Number(idThroughText);
  const exactWindow = fromText !== null || throughText !== null;
  const exactDays = exactWindow && fromAt !== null && throughAt !== null
    ? Math.floor(throughAt / 86_400_000) - Math.floor(fromAt / 86_400_000) + 1 : null;
  const limitText = params.get('limit') ?? '50';
  const beforeText = params.get('before');
  const exportFormat = params.get('exportFormat');
  const exportFormatsText = params.get('exportFormats');
  const exportFormats = exportFormatsText === null ? undefined : parseExportFormats(exportFormatsText);
  const status = params.get('status');
  const outcome = params.get('outcome');
  const reason = params.get('reason');
  const minDurationText = params.get('minDurationMs');
  const maxDurationText = params.get('maxDurationMs');
  const minSelectedCountText = params.get('minSelectedCount');
  const maxSelectedCountText = params.get('maxSelectedCount');
  const minBytesText = params.get('minBytes');
  const maxBytesText = params.get('maxBytes');
  const format = params.get('format') ?? 'json';
  const scope = params.get('scope');
  const compare = params.get('compare');
  const groupByValue = params.get('groupBy');
  const groupBy = normalizeGroupBy(groupByValue);
  if (invalid || exactWindow && (fromAt === null || throughAt === null || params.has('days') || fromAt > throughAt ||
      throughAt - fromAt + 1 > EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs || exactDays === null ||
      exactDays < 1 || exactDays > EXPORT_EXECUTION_HISTORY_LIMITS.days) ||
      !exactWindow && !/^(?:[1-9]|[1-8]\d|90)$/.test(daysText) || !/^(?:[1-9]|[1-9]\d|100)$/.test(limitText) ||
      beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText) ||
      beforeText !== null && !Number.isSafeInteger(Number(beforeText)) ||
      exportFormat !== null && !formats.has(exportFormat as ExportCompatibilityFormat) ||
      exportFormatsText !== null && exportFormats === null ||
      exportFormat !== null && exportFormatsText !== null ||
      status !== null && status !== 'completed' && status !== 'rejected' ||
      outcome !== null && !outcomes.has(outcome as ExportExecutionHistoryOutcome) ||
      reason !== null && !reasons.has(reason as ExportExecutionHistoryReason) ||
      minDurationText !== null && !/^(?:0|[1-9]\d{0,6})$/.test(minDurationText) ||
      maxDurationText !== null && !/^(?:0|[1-9]\d{0,6})$/.test(maxDurationText) ||
      minDurationText !== null && Number(minDurationText) > EXPORT_EXECUTION_HISTORY_LIMITS.durationMs ||
      maxDurationText !== null && Number(maxDurationText) > EXPORT_EXECUTION_HISTORY_LIMITS.durationMs ||
      minDurationText !== null && maxDurationText !== null && Number(minDurationText) > Number(maxDurationText) ||
      minSelectedCountText !== null && !/^(?:0|[1-9]\d{0,3})$/.test(minSelectedCountText) ||
      maxSelectedCountText !== null && !/^(?:0|[1-9]\d{0,3})$/.test(maxSelectedCountText) ||
      minSelectedCountText !== null && Number(minSelectedCountText) > EXPORT_EXECUTION_HISTORY_LIMITS.selectedCount ||
      maxSelectedCountText !== null && Number(maxSelectedCountText) > EXPORT_EXECUTION_HISTORY_LIMITS.selectedCount ||
      minSelectedCountText !== null && maxSelectedCountText !== null && Number(minSelectedCountText) > Number(maxSelectedCountText) ||
      minBytesText !== null && !/^(?:0|[1-9]\d{0,7})$/.test(minBytesText) ||
      maxBytesText !== null && !/^(?:0|[1-9]\d{0,7})$/.test(maxBytesText) ||
      minBytesText !== null && Number(minBytesText) > EXPORT_EXECUTION_HISTORY_LIMITS.outputBytes ||
      maxBytesText !== null && Number(maxBytesText) > EXPORT_EXECUTION_HISTORY_LIMITS.outputBytes ||
      minBytesText !== null && maxBytesText !== null && Number(minBytesText) > Number(maxBytesText) ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv' ||
      scope !== null && scope !== 'full' && scope !== 'summary' && scope !== 'statistics' ||
    compare !== null && compare !== 'previous' || compare !== null && beforeText !== null ||
      groupByValue !== null && groupBy === null ||
      groupBy !== null && scope !== 'statistics' ||
      (idFromText === null) !== (idThroughText === null) ||
      idFromText !== null && (!/^[1-9]\d{0,15}$/.test(idFromText) || !Number.isSafeInteger(idFrom)) ||
      idThroughText !== null && (!/^[1-9]\d{0,15}$/.test(idThroughText) || !Number.isSafeInteger(idThrough)) ||
      idFrom !== null && idThrough !== null && idFrom > idThrough) return rejectQuery();
  return { days: exactWindow ? exactDays! : Number(daysText),
    ...(exactWindow ? { fromAt: fromAt!, throughAt: throughAt! } : {}),
    ...(idFrom === null ? {} : { idFrom: idFrom!, idThrough: idThrough! }),
    limit: Number(limitText), before: beforeText === null ? null : Number(beforeText),
    exportFormat: exportFormat as ExportCompatibilityFormat | null, status: status as 'completed' | 'rejected' | null,
    outcome: outcome as ExportExecutionHistoryOutcome | null, reason: reason as ExportExecutionHistoryReason | null,
    minDurationMs: minDurationText === null ? null : Number(minDurationText),
    maxDurationMs: maxDurationText === null ? null : Number(maxDurationText),
    format: format as ExportExecutionHistoryQuery['format'],
    ...(exportFormats === undefined || exportFormats === null ? {} : { exportFormats }),
    ...(minSelectedCountText === null ? {} : { minSelectedCount: Number(minSelectedCountText) }),
    ...(maxSelectedCountText === null ? {} : { maxSelectedCount: Number(maxSelectedCountText) }),
    ...(minBytesText === null ? {} : { minBytes: Number(minBytesText) }),
    ...(maxBytesText === null ? {} : { maxBytes: Number(maxBytesText) }),
    ...(scope === null ? {} : { scope: scope as ExportExecutionHistoryQuery['scope'] }),
    ...(compare === null ? {} : { compare: compare as 'previous' }),
    ...(groupBy === null ? {} : { groupBy }) };
}

function parseExportFormats(value: string): ExportCompatibilityFormat[] | null {
  const requested = value.split(',');
  if (requested.length < 1 || requested.length > EXPORT_COMPATIBILITY_FORMATS.length ||
      requested.some(format => !formats.has(format as ExportCompatibilityFormat)) || new Set(requested).size !== requested.length) {
    return null;
  }
  const selected = new Set(requested as ExportCompatibilityFormat[]);
  return EXPORT_COMPATIBILITY_FORMATS.filter(format => selected.has(format));
}

function selectedExportFormats(query: ExportExecutionHistoryQuery): readonly ExportCompatibilityFormat[] {
  return query.exportFormats ?? (query.exportFormat === null ? EXPORT_COMPATIBILITY_FORMATS : [query.exportFormat]);
}

function validQuery(query: ExportExecutionHistoryQuery) {
  return isRecord(query) && Object.keys(query).every(key => ['days', 'limit', 'before', 'exportFormat', 'status', 'outcome',
    'exportFormats', 'fromAt', 'throughAt', 'idFrom', 'idThrough', 'reason', 'minDurationMs', 'maxDurationMs', 'minSelectedCount', 'maxSelectedCount', 'minBytes', 'maxBytes',
    'format', 'scope', 'compare', 'groupBy'].includes(key)) &&
    Object.hasOwn(query, 'fromAt') === Object.hasOwn(query, 'throughAt') &&
    Object.hasOwn(query, 'idFrom') === Object.hasOwn(query, 'idThrough') &&
    (!Object.hasOwn(query, 'idFrom') || Number.isSafeInteger(query.idFrom) && query.idFrom! > 0 &&
      Number.isSafeInteger(query.idThrough) && query.idThrough! >= query.idFrom!) &&
    (!Object.hasOwn(query, 'fromAt') || Number.isSafeInteger(query.fromAt) && Number.isSafeInteger(query.throughAt) &&
      query.fromAt! <= query.throughAt! && query.throughAt! - query.fromAt! + 1 <= EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs &&
      Math.floor(query.throughAt! / 86_400_000) - Math.floor(query.fromAt! / 86_400_000) + 1 === query.days) &&
    Number.isSafeInteger(query.days) && query.days >= 1 && query.days <= EXPORT_EXECUTION_HISTORY_LIMITS.days &&
    Number.isSafeInteger(query.limit) && query.limit >= 1 && query.limit <= EXPORT_EXECUTION_HISTORY_LIMITS.page &&
    (query.before === null || Number.isSafeInteger(query.before) && query.before > 0) &&
    (query.exportFormat === null || formats.has(query.exportFormat)) &&
    (query.exportFormats === undefined || Array.isArray(query.exportFormats) && query.exportFormats.length > 0 &&
      query.exportFormats.length <= EXPORT_COMPATIBILITY_FORMATS.length && query.exportFormats.every((format, index) =>
        formats.has(format) && query.exportFormats!.indexOf(format) === index &&
        EXPORT_COMPATIBILITY_FORMATS.filter(candidate => query.exportFormats!.includes(candidate))[index] === format)) &&
    (query.exportFormats === undefined || query.exportFormat === null) &&
    (query.status === null || query.status === 'completed' || query.status === 'rejected') &&
    (query.outcome === null || outcomes.has(query.outcome)) &&
    (query.reason === null || reasons.has(query.reason)) &&
    (query.minDurationMs === null || Number.isSafeInteger(query.minDurationMs) && query.minDurationMs >= 0 &&
      query.minDurationMs <= EXPORT_EXECUTION_HISTORY_LIMITS.durationMs) &&
    (query.maxDurationMs === null || Number.isSafeInteger(query.maxDurationMs) && query.maxDurationMs >= 0 &&
      query.maxDurationMs <= EXPORT_EXECUTION_HISTORY_LIMITS.durationMs) &&
    (query.minDurationMs === null || query.maxDurationMs === null || query.minDurationMs <= query.maxDurationMs) &&
    (query.minSelectedCount === undefined || query.minSelectedCount === null || Number.isSafeInteger(query.minSelectedCount) &&
      query.minSelectedCount >= 0 && query.minSelectedCount <= EXPORT_EXECUTION_HISTORY_LIMITS.selectedCount) &&
    (query.maxSelectedCount === undefined || query.maxSelectedCount === null || Number.isSafeInteger(query.maxSelectedCount) &&
      query.maxSelectedCount >= 0 && query.maxSelectedCount <= EXPORT_EXECUTION_HISTORY_LIMITS.selectedCount) &&
    (query.minSelectedCount === undefined || query.minSelectedCount === null || query.maxSelectedCount === undefined ||
      query.maxSelectedCount === null || query.minSelectedCount <= query.maxSelectedCount) &&
    (query.minBytes === undefined || query.minBytes === null || Number.isSafeInteger(query.minBytes) &&
      query.minBytes >= 0 && query.minBytes <= EXPORT_EXECUTION_HISTORY_LIMITS.outputBytes) &&
    (query.maxBytes === undefined || query.maxBytes === null || Number.isSafeInteger(query.maxBytes) &&
      query.maxBytes >= 0 && query.maxBytes <= EXPORT_EXECUTION_HISTORY_LIMITS.outputBytes) &&
    (query.minBytes === undefined || query.minBytes === null || query.maxBytes === undefined ||
      query.maxBytes === null || query.minBytes <= query.maxBytes) &&
    (query.format === 'json' || query.format === 'ndjson' || query.format === 'csv') &&
    (query.scope === undefined || query.scope === 'full' || query.scope === 'summary' || query.scope === 'statistics') &&
    (query.compare === undefined || query.compare === 'previous') &&
    (query.groupBy === undefined || query.scope === 'statistics' && validGroupBy(query.groupBy));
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

interface StatisticsBucket {
  key: string;
  dimensions?: Record<string, string>;
  attempts: number;
  completed: number;
  rejected: number;
  selectedCount: number;
  bytes: number;
  durationTotal: number;
}

function statisticsRow(bucket: StatisticsBucket) {
  return { key: bucket.key, ...(bucket.dimensions === undefined ? {} : { dimensions: { ...bucket.dimensions } }),
    attempts: bucket.attempts, completed: bucket.completed,
    rejected: bucket.rejected, selectedCount: bucket.selectedCount, bytes: bucket.bytes,
    averageDurationMs: bucket.attempts ? Math.round(bucket.durationTotal / bucket.attempts) : 0 };
}

function durationBand(durationMs: number): string {
  if (durationMs < 10) return '0-9ms';
  if (durationMs < 50) return '10-49ms';
  if (durationMs < 100) return '50-99ms';
  if (durationMs < 500) return '100-499ms';
  if (durationMs < 1_000) return '500-999ms';
  if (durationMs < 5_000) return '1-4s';
  if (durationMs < 60_000) return '5-59s';
  return '60s+';
}

function byteBand(bytes: number | null): string {
  if (bytes === null) return 'unavailable';
  if (bytes < 1_024) return '0-1023B';
  if (bytes < 16_384) return '1-15KiB';
  if (bytes < 65_536) return '16-63KiB';
  if (bytes < 262_144) return '64-255KiB';
  if (bytes < 1_048_576) return '256-1023KiB';
  if (bytes < 16_777_216) return '1-15MiB';
  return '16MiB+';
}

function selectedCountBand(selectedCount: number): string {
  if (selectedCount === 0) return '0';
  if (selectedCount < 10) return '1-9';
  if (selectedCount < 50) return '10-49';
  if (selectedCount < 100) return '50-99';
  if (selectedCount < 500) return '100-499';
  if (selectedCount < 1_000) return '500-999';
  return '1000-5000';
}

function addStatistics(bucket: StatisticsBucket, entry: ExportExecutionHistoryEntry) {
  bucket.attempts++;
  bucket[entry.status]++;
  bucket.selectedCount += entry.selectedCount;
  bucket.bytes += entry.bytes ?? 0;
  bucket.durationTotal += entry.durationMs;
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

interface ComparisonDailySlice {
  period: number;
  current: { from: string; through: string; summary: ReturnType<typeof executionSummary> };
  previous: { from: string; through: string; summary: ReturnType<typeof executionSummary> };
  delta: ReturnType<typeof executionSummary> | null;
}

function daySlices(fromAt: number, throughAt: number, days: number) {
  return Array.from({ length: days }, (_value, index) => {
    const dayStart = Date.parse(`${dayStamp(fromAt + index * 86_400_000)}T00:00:00.000Z`);
    const dayEnd = dayStart + 86_400_000 - 1;
    const sliceFrom = Math.max(fromAt, dayStart);
    const sliceThrough = Math.min(throughAt, dayEnd);
    return { fromAt: sliceFrom, throughAt: sliceThrough };
  });
}

function comparisonDailySlices(currentFromAt: number, currentThroughAt: number, previousFromAt: number,
  previousThroughAt: number, days: number, currentEntries: ExportExecutionHistoryEntry[],
  previousEntries: ExportExecutionHistoryEntry[], complete: boolean): ComparisonDailySlice[] {
  const currentSlices = daySlices(currentFromAt, currentThroughAt, days);
  const offset = previousFromAt - currentFromAt;
  return currentSlices.map((currentSlice, index) => {
    const previousSlice = { fromAt: currentSlice.fromAt + offset, throughAt: currentSlice.throughAt + offset };
    if (previousSlice.fromAt < previousFromAt || previousSlice.throughAt > previousThroughAt) {
      throw new PublicError('导出执行记录比较窗口无效');
    }
    const currentSummary = executionSummary(executionTotals(currentEntries.filter(entry =>
      entry.at >= currentSlice.fromAt && entry.at <= currentSlice.throughAt)));
    const previousSummary = executionSummary(executionTotals(previousEntries.filter(entry =>
      entry.at >= previousSlice.fromAt && entry.at <= previousSlice.throughAt)));
    return { period: index + 1,
      current: { from: new Date(currentSlice.fromAt).toISOString(), through: new Date(currentSlice.throughAt).toISOString(), summary: currentSummary },
      previous: { from: new Date(previousSlice.fromAt).toISOString(), through: new Date(previousSlice.throughAt).toISOString(), summary: previousSummary },
      delta: complete ? executionDelta(currentSummary, previousSummary) : null };
  });
}

function comparisonFormatBreakdown(currentEntries: ExportExecutionHistoryEntry[], previousEntries: ExportExecutionHistoryEntry[],
  complete: boolean, selectedFormats: readonly ExportCompatibilityFormat[]) {
  return selectedFormats.map(format => {
    const current = executionSummary(executionTotals(currentEntries.filter(entry => entry.format === format)));
    const previous = executionSummary(executionTotals(previousEntries.filter(entry => entry.format === format)));
    return { format, current, previous, delta: complete ? executionDelta(current, previous) : null };
  });
}

function filterExecutionEntries(entries: ExportExecutionHistoryEntry[], query: ExportExecutionHistoryQuery,
  fromAt: number, throughAt: number) {
  const selectedFormats = selectedExportFormats(query);
  return entries.filter(entry => entry.at >= fromAt && entry.at <= throughAt &&
    (query.idFrom === undefined || entry.id >= query.idFrom && entry.id <= query.idThrough!) &&
    selectedFormats.includes(entry.format) &&
    (query.status === null || entry.status === query.status) &&
    (query.outcome === null || entry.outcome === query.outcome) &&
    (query.reason === null || entry.reason === query.reason) &&
    (query.minDurationMs === null || entry.durationMs >= query.minDurationMs) &&
    (query.maxDurationMs === null || entry.durationMs <= query.maxDurationMs) &&
    (query.minSelectedCount === undefined || query.minSelectedCount === null || entry.selectedCount >= query.minSelectedCount) &&
    (query.maxSelectedCount === undefined || query.maxSelectedCount === null || entry.selectedCount <= query.maxSelectedCount) &&
    (query.minBytes === undefined || query.minBytes === null || entry.bytes !== null && entry.bytes >= query.minBytes) &&
    (query.maxBytes === undefined || query.maxBytes === null || entry.bytes !== null && entry.bytes <= query.maxBytes)).sort((left, right) => left.id - right.id);
}

export function exportExecutionHistoryView(input: unknown, query: ExportExecutionHistoryQuery, nowMs = Date.now()) {
  if (!validQuery(query) || !validNow(nowMs)) rejectQuery();
  if (query.throughAt !== undefined && query.throughAt > nowMs) rejectQuery();
  const read = readExportExecutionHistory(input, nowMs);
  const calendarThroughAt = Date.parse(`${dayStamp(nowMs)}T00:00:00.000Z`);
  const fromAt = query.fromAt ?? calendarThroughAt - (query.days - 1) * 86_400_000;
  const throughAt = query.throughAt ?? nowMs;
  const from = dayStamp(fromAt);
  const through = dayStamp(throughAt);
  const matching = filterExecutionEntries(read.state.entries, query, fromAt, throughAt);
  const older = matching.filter(entry => query.before === null || entry.id < query.before);
  const entries = older.slice(-query.limit).reverse();
  const nextBefore = older.length > entries.length && entries.length ? String(entries.at(-1)!.id) : null;
  const totals = emptyExecutionTotals();
  const formatBuckets = new Map<ExportCompatibilityFormat, TrendBucket>();
  const dailyBuckets = new Map<string, TrendBucket>();
  const statusBuckets = new Map<string, StatisticsBucket>();
  const outcomeBuckets = new Map<string, StatisticsBucket>();
  const statisticsDayBuckets = new Map<string, StatisticsBucket>();
  const groupedBuckets = new Map<string, StatisticsBucket>();
  const selectedGroupDimensions = query.groupBy?.split(',') as ExportExecutionHistoryGroupDimension[] | undefined;
  const selectedFormats = selectedExportFormats(query);
  for (const format of EXPORT_COMPATIBILITY_FORMATS) {
    formatBuckets.set(format, { day: '', format, attempts: 0, completed: 0, rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 });
  }
  for (let dayOffset = 0; dayOffset < query.days; dayOffset++) {
    const day = dayStamp(fromAt + dayOffset * 86_400_000);
    for (const format of EXPORT_COMPATIBILITY_FORMATS) {
      if (!selectedFormats.includes(format)) continue;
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
    const statusBucket = statusBuckets.get(entry.status) ?? { key: entry.status, attempts: 0, completed: 0,
      rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 };
    addStatistics(statusBucket, entry);
    statusBuckets.set(entry.status, statusBucket);
    const outcomeBucket = outcomeBuckets.get(entry.outcome) ?? { key: entry.outcome, attempts: 0, completed: 0,
      rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 };
    addStatistics(outcomeBucket, entry);
    outcomeBuckets.set(entry.outcome, outcomeBucket);
    const statisticsDay = dayStamp(entry.at);
    const dayBucket = statisticsDayBuckets.get(statisticsDay) ?? { key: statisticsDay, attempts: 0, completed: 0,
      rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 };
    addStatistics(dayBucket, entry);
    statisticsDayBuckets.set(statisticsDay, dayBucket);
    if (selectedGroupDimensions !== undefined) {
      const dimensionValues = Object.fromEntries(selectedGroupDimensions.map(dimension => [dimension,
        dimension === 'status' ? entry.status : dimension === 'outcome' ? entry.outcome :
          dimension === 'day' ? statisticsDay : dimension === 'format' ? entry.format : entry.reason ?? 'completed'])) as
        Record<string, string>;
      for (const dimension of selectedGroupDimensions) {
        if (dimension === 'durationBand') dimensionValues[dimension] = durationBand(entry.durationMs);
        if (dimension === 'byteBand') dimensionValues[dimension] = byteBand(entry.bytes);
        if (dimension === 'selectedCountBand') dimensionValues[dimension] = selectedCountBand(entry.selectedCount);
      }
      const key = selectedGroupDimensions.length === 1 ? dimensionValues[selectedGroupDimensions[0]] :
        JSON.stringify(dimensionValues);
      const grouped = groupedBuckets.get(key) ?? { key,
        ...(selectedGroupDimensions.length === 1 ? {} : { dimensions: dimensionValues }), attempts: 0,
        completed: 0, rejected: 0, selectedCount: 0, bytes: 0, durationTotal: 0 };
      addStatistics(grouped, entry);
      groupedBuckets.set(key, grouped);
    }
    for (const bucket of [formatBucket, dailyBucket]) {
      bucket.attempts++;
      bucket[bucketKey(entry.status)]++;
      bucket.selectedCount += entry.selectedCount;
      bucket.bytes += entry.bytes ?? 0;
      bucket.durationTotal += entry.durationMs;
    }
  }
  const summary = executionSummary(totals);
  const statistics = {
    byStatus: query.groupBy === undefined
      ? [...statusBuckets.values()].sort((left, right) => left.key.localeCompare(right.key)).map(statisticsRow) : [],
    byOutcome: query.groupBy === undefined
      ? [...outcomeBuckets.values()].sort((left, right) => left.key.localeCompare(right.key)).map(statisticsRow) : [],
    byDay: query.groupBy === undefined
      ? [...statisticsDayBuckets.values()].sort((left, right) => left.key.localeCompare(right.key)).map(statisticsRow) : [],
    ...(query.groupBy === undefined ? {} : { groupBy: query.groupBy,
      groups: [...groupedBuckets.values()].sort((left, right) => left.key.localeCompare(right.key)).map(statisticsRow) }),
  };
  const byFormat = [...formatBuckets.values()].filter(bucket => selectedFormats.includes(bucket.format))
    .map(bucket => ({ format: bucket.format, attempts: bucket.attempts, completed: bucket.completed, rejected: bucket.rejected,
      selectedCount: bucket.selectedCount, bytes: bucket.bytes,
      averageDurationMs: bucket.attempts ? Math.round(bucket.durationTotal / bucket.attempts) : 0 }));
  const daily = [...dailyBuckets.values()].sort((left, right) => left.day.localeCompare(right.day) ||
    EXPORT_COMPATIBILITY_FORMATS.indexOf(left.format) - EXPORT_COMPATIBILITY_FORMATS.indexOf(right.format)).map(trendRow);
  const reportScope = query.scope ?? 'full';
  const previousDurationMs = query.fromAt === undefined ? query.days * 86_400_000 : throughAt - fromAt + 1;
  const previousFromAt = fromAt - previousDurationMs;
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
    byFormat: comparisonFormatBreakdown(matching, previousEntries, previousComplete, selectedFormats),
    daily: comparisonDailySlices(fromAt, throughAt, previousFromAt, previousThroughAt, query.days,
      matching, previousEntries, previousComplete),
  } : null;
  return { version: 1 as const, scope: 'export_execution_history' as const, reportScope,
    generatedAt: new Date(nowMs).toISOString(),
    window: { from, through, days: query.days, ...(query.fromAt === undefined ? {} : {
      fromAt: new Date(query.fromAt).toISOString(), throughAt: new Date(query.throughAt!).toISOString() }) },
    degraded: read.degraded, partial: read.partial,
    retention: { maxEntries: EXPORT_EXECUTION_HISTORY_LIMITS.entries,
      maxAgeDays: EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs / 86_400_000, retainedEntries: read.state.entries.length },
    filters: { exportFormat: query.exportFormat, ...(query.exportFormats === undefined ? {} : { exportFormats: [...query.exportFormats] }),
      ...(query.idFrom === undefined ? {} : { idFrom: query.idFrom, idThrough: query.idThrough }),
      status: query.status, outcome: query.outcome, reason: query.reason,
      minDurationMs: query.minDurationMs, maxDurationMs: query.maxDurationMs,
      ...(query.minSelectedCount === undefined ? {} : { minSelectedCount: query.minSelectedCount }),
      ...(query.maxSelectedCount === undefined ? {} : { maxSelectedCount: query.maxSelectedCount }),
      ...(query.minBytes === undefined ? {} : { minBytes: query.minBytes }),
      ...(query.maxBytes === undefined ? {} : { maxBytes: query.maxBytes }) }, matchingEntries: matching.length,
    summary, statistics, comparison,
    byFormat: reportScope === 'summary' || reportScope === 'statistics' ? [] : byFormat,
    daily: reportScope === 'summary' || reportScope === 'statistics' ? [] : daily,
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
  const statisticsRows = view.statistics.groupBy === undefined
    ? [...view.statistics.byStatus.map(row => ({ dimension: 'status', row })),
      ...view.statistics.byOutcome.map(row => ({ dimension: 'outcome', row })),
      ...view.statistics.byDay.map(row => ({ dimension: 'day', row }))]
    : (view.statistics.groups ?? []).map(row => ({ dimension: view.statistics.groupBy!, row }));
  if (query.format === 'json') return { format: query.format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(view), nextBefore: view.nextBefore };
  if (query.format === 'ndjson') return { format: query.format, filename: `${base}.ndjson`,
    contentType: 'application/x-ndjson; charset=utf-8',
    text: [JSON.stringify({ type: 'metadata', ...view, entries: undefined, daily: undefined, byFormat: undefined, statistics: undefined }),
      ...view.entries.map(entry => JSON.stringify({ type: 'entry', ...entry })),
      ...view.daily.map(row => JSON.stringify({ type: 'daily', ...row })),
      ...view.byFormat.map(row => JSON.stringify({ type: 'format', ...row })),
      ...statisticsRows.map(({ dimension, row }) => JSON.stringify({ type: 'statistic', dimension, ...row }))].join('\n') + '\n', nextBefore: view.nextBefore };
  const columns = ['record_type', 'id', 'at', 'export_format', 'status', 'outcome', 'selected_count', 'bytes',
    'duration_ms', 'reason', 'attempts', 'completed', 'rejected', 'average_duration_ms', 'filters', 'report_scope', 'comparison',
    'statistic_dimension', 'statistic_key', 'statistic_dimensions'];
  const row = (values: unknown[]) => `${values.map(csvCell).join(',')}\r\n`;
  const text = '\uFEFF' + row(columns) + row(['metadata', null, view.generatedAt, null, null, null,
    view.summary.selectedCount, view.summary.bytes, null, null, view.summary.attempts,
    view.summary.completed, view.summary.rejected, view.summary.averageDurationMs, view.filters, view.reportScope, view.comparison,
    null, null, null]) +
    view.entries.map(entry => row(['entry', entry.id, new Date(entry.at).toISOString(), entry.format, entry.status,
      entry.outcome, entry.selectedCount, entry.bytes, entry.durationMs, entry.reason, null, null, null, null, null, null, null, null, null, null])).join('') +
    view.daily.map(item => row(['daily', null, item.day, item.format, null, null, item.selectedCount, item.bytes,
      null, null, item.attempts, item.completed, item.rejected, item.averageDurationMs, null, null, null, null, null, null])).join('') +
    view.byFormat.map(item => row(['format', null, null, item.format, null, null, item.selectedCount, item.bytes,
      null, null, item.attempts, item.completed, item.rejected, item.averageDurationMs, null, null, null, null, null, null])).join('') +
    statisticsRows.map(({ dimension, row: item }) => row(['statistic', null, null, null, null, null,
      (item as ReturnType<typeof statisticsRow>).selectedCount, (item as ReturnType<typeof statisticsRow>).bytes, null, null,
      (item as ReturnType<typeof statisticsRow>).attempts, (item as ReturnType<typeof statisticsRow>).completed,
      (item as ReturnType<typeof statisticsRow>).rejected, (item as ReturnType<typeof statisticsRow>).averageDurationMs,
      null, null, null, dimension, (item as ReturnType<typeof statisticsRow>).key,
      (item as ReturnType<typeof statisticsRow>).dimensions ?? null])).join('');
  return { format: query.format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text,
    nextBefore: view.nextBefore };
}
