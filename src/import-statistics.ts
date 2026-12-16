import { PublicError, sha256 } from './util';

export const IMPORT_STATISTICS_LIMITS = Object.freeze({ entries: 512, days: 90, maxAgeMs: 90 * 86_400_000 });
const IMPORT_STATISTICS_PAGE_LIMIT = 100;

export type ImportKind = 'base64' | 'clash' | 'clash-base64' | 'empty' | 'html' | 'links' | 'singbox' | 'unknown';
export type ImportSourceType = 'manual' | 'subscription';
export type ImportOutcome = 'clean' | 'skipped' | 'errors';

export interface ImportStatistic {
  id: number;
  at: number;
  kind: ImportKind;
  sourceType: ImportSourceType;
  added: number;
  skipped: number;
  total: number;
  errorCount: number;
}

export interface ImportStatisticsState {
  version: 1;
  sequence: number;
  entries: ImportStatistic[];
}

export interface ImportStatisticsQuery {
  days: number;
  from: string;
  through: string;
  kind: ImportKind | null;
  sourceType: ImportSourceType | null;
  outcome: ImportOutcome | null;
  compare?: 'previous' | null;
  offset: number;
  limit: number;
  cursor?: string;
  format: 'json' | 'ndjson' | 'csv';
  download: boolean;
}

export type ImportStatisticsPruneCommand = { action: 'preview'; throughId: number } |
  { action: 'apply'; throughId: number; expectedSequence: number; fingerprint: string; confirmed: true };

export interface ImportStatisticsPrunePlan {
  version: 1;
  scope: 'import_statistics_prune';
  throughId: number;
  expectedSequence: number;
  removeCount: number;
  retainedCount: number;
  fingerprint: string;
}

const kinds = new Set<ImportKind>(['base64', 'clash', 'clash-base64', 'empty', 'html', 'links', 'singbox', 'unknown']);
const outcomes = ['clean', 'skipped', 'errors'] as const satisfies readonly ImportOutcome[];
const DAY_MS = 86_400_000;
const utcDayPattern = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const legacyImportStatisticsCursorKeys = new Set(['version', 'from', 'through', 'kind', 'sourceType', 'outcome', 'limit',
  'snapshotSequence', 'snapshotFirstId', 'afterId']);
const importStatisticsCursorKeys = new Set([...legacyImportStatisticsCursorKeys, 'compare']);
const IMPORT_STATISTICS_CURSOR_MAX_LENGTH = 512;
const stateKeys = new Set(['version', 'sequence', 'entries']);
const entryKeys = new Set(['id', 'at', 'kind', 'sourceType', 'added', 'skipped', 'total', 'errorCount']);
const emptyState = (): ImportStatisticsState => ({ version: 1, sequence: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isSafeNonNegativeInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function invalid(message = '导入统计查询参数无效'): never {
  throw new PublicError(message);
}

function validEntry(value: unknown, nowMs: number): value is ImportStatistic {
  return isRecord(value) && Object.keys(value).every(key => entryKeys.has(key)) &&
    isSafeNonNegativeInteger(value.id) && value.id > 0 && isSafeNonNegativeInteger(value.at) && value.at <= nowMs &&
    typeof value.kind === 'string' && kinds.has(value.kind as ImportKind) &&
    (value.sourceType === 'manual' || value.sourceType === 'subscription') &&
    isSafeNonNegativeInteger(value.added) && value.added <= 5000 &&
    isSafeNonNegativeInteger(value.skipped) && value.skipped <= 5000 &&
    isSafeNonNegativeInteger(value.total) && value.total === value.added + value.skipped && value.total <= 5000 &&
    isSafeNonNegativeInteger(value.errorCount) && value.errorCount <= 50;
}

export function readImportStatistics(input: unknown, nowMs = Date.now()) {
  const degraded = () => ({ state: emptyState(), degraded: true });
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) return degraded();
  if (input === null || input === undefined) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || Object.keys(input).some(key => !stateKeys.has(key)) || input.version !== 1 ||
      !isSafeNonNegativeInteger(input.sequence) || !Array.isArray(input.entries) ||
      input.entries.length > IMPORT_STATISTICS_LIMITS.entries) return degraded();
  const entries: ImportStatistic[] = [];
  let previousId = 0;
  for (const candidate of input.entries) {
    if (!validEntry(candidate, nowMs) || candidate.id <= previousId || candidate.id > Number(input.sequence)) return degraded();
    previousId = candidate.id;
    if (candidate.at > nowMs - IMPORT_STATISTICS_LIMITS.maxAgeMs) entries.push({ ...candidate });
  }
  return { state: { version: 1 as const, sequence: Number(input.sequence), entries }, degraded: false };
}

export function appendImportStatistic(input: unknown, event: Omit<ImportStatistic, 'id' | 'at'>, nowMs = Date.now()) {
  const read = readImportStatistics(input, nowMs);
  if (read.degraded || read.state.sequence >= Number.MAX_SAFE_INTEGER || !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !event || !isRecord(event) || Object.keys(event).some(key => !['kind', 'sourceType', 'added', 'skipped', 'total', 'errorCount'].includes(key))) {
    return { ...read, appended: false };
  }
  const candidate = { ...event, id: read.state.sequence + 1, at: nowMs };
  if (!validEntry(candidate, nowMs) || candidate.at <= nowMs - IMPORT_STATISTICS_LIMITS.maxAgeMs) {
    return { ...read, appended: false };
  }
  const entries = [...read.state.entries, candidate];
  if (entries.length > IMPORT_STATISTICS_LIMITS.entries) entries.splice(0, entries.length - IMPORT_STATISTICS_LIMITS.entries);
  return { state: { version: 1 as const, sequence: candidate.id, entries }, degraded: false, appended: true };
}

function parseUtcDay(value: string | null) {
  if (value === null || !utcDayPattern.test(value)) return null;
  const at = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isSafeInteger(at) || new Date(at).toISOString().slice(0, 10) !== value) return null;
  return at;
}

function formatUtcDay(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

function outcomeOf(entry: Pick<ImportStatistic, 'skipped' | 'errorCount'>): ImportOutcome {
  if (entry.errorCount > 0) return 'errors';
  return entry.skipped > 0 ? 'skipped' : 'clean';
}

interface ImportStatisticsCursorPayload {
  version: 1;
  from: string;
  through: string;
  kind: ImportKind | null;
  sourceType: ImportSourceType | null;
  outcome: ImportOutcome | null;
  compare: 'previous' | null;
  limit: number;
  snapshotSequence: number;
  snapshotFirstId: number;
  afterId: number;
}

function cursorChecksum(value: string): string {
  let checksum = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) checksum = Math.imul(checksum ^ value.charCodeAt(index), 0x01000193);
  return (checksum >>> 0).toString(16).padStart(8, '0');
}

function encodeImportStatisticsCursor(payload: ImportStatisticsCursorPayload): string {
  const encoded = btoa(JSON.stringify(payload)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const cursor = `${encoded}.${cursorChecksum(`subhub-import-statistics-cursor-v1.${encoded}`)}`;
  if (cursor.length > IMPORT_STATISTICS_CURSOR_MAX_LENGTH) invalid('导入统计分页游标超出大小限制');
  return cursor;
}

function decodeImportStatisticsCursor(value: string): ImportStatisticsCursorPayload | null {
  if (value.length < 10 || value.length > IMPORT_STATISTICS_CURSOR_MAX_LENGTH ||
      !/^[A-Za-z0-9_-]+\.[0-9a-f]{8}$/.test(value)) return null;
  const separator = value.lastIndexOf('.');
  const encoded = value.slice(0, separator);
  if (value.slice(separator + 1) !== cursorChecksum(`subhub-import-statistics-cursor-v1.${encoded}`)) return null;
  try {
    const base64 = encoded.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - encoded.length % 4) % 4);
    const text = atob(base64);
    if (btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') !== encoded) return null;
    const payload: unknown = JSON.parse(text);
    if (!isRecord(payload) || Object.keys(payload).length !== importStatisticsCursorKeys.size &&
        Object.keys(payload).length !== legacyImportStatisticsCursorKeys.size ||
        Object.keys(payload).some(key => !importStatisticsCursorKeys.has(key)) || payload.version !== 1 ||
        typeof payload.from !== 'string' || parseUtcDay(payload.from) === null ||
        typeof payload.through !== 'string' || parseUtcDay(payload.through) === null ||
        payload.kind !== null && (typeof payload.kind !== 'string' || !kinds.has(payload.kind as ImportKind)) ||
        payload.sourceType !== null && payload.sourceType !== 'manual' && payload.sourceType !== 'subscription' ||
        payload.outcome !== null && (typeof payload.outcome !== 'string' || !outcomes.includes(payload.outcome as ImportOutcome)) ||
        payload.compare !== undefined && payload.compare !== null && payload.compare !== 'previous' ||
        !Number.isSafeInteger(payload.limit) || Number(payload.limit) < 1 || Number(payload.limit) > IMPORT_STATISTICS_PAGE_LIMIT ||
        !isSafeNonNegativeInteger(payload.snapshotSequence) || !isSafeNonNegativeInteger(payload.snapshotFirstId) ||
        !isSafeNonNegativeInteger(payload.afterId) || Number(payload.snapshotFirstId) < 1 || Number(payload.afterId) < Number(payload.snapshotFirstId) ||
        Number(payload.afterId) > Number(payload.snapshotSequence) ||
        (parseUtcDay(payload.through) as number) < (parseUtcDay(payload.from) as number)) return null;
    const days = ((parseUtcDay(payload.through) as number) - (parseUtcDay(payload.from) as number)) / 86_400_000 + 1;
    if (!Number.isSafeInteger(days) || days < 1 || days > IMPORT_STATISTICS_LIMITS.days) return null;
    return { ...payload, compare: payload.compare ?? null } as unknown as ImportStatisticsCursorPayload;
  } catch {
    return null;
  }
}

function cursorMatchesQuery(payload: ImportStatisticsCursorPayload, query: ImportStatisticsQuery): boolean {
  return payload.from === query.from && payload.through === query.through && payload.kind === query.kind &&
    payload.sourceType === query.sourceType && payload.outcome === query.outcome &&
    payload.compare === (query.compare ?? null) && payload.limit === query.limit;
}

export function parseImportStatisticsQuery(params: URLSearchParams, nowMs = Date.now()): ImportStatisticsQuery {
  const allowed = new Set(['days', 'from', 'through', 'kind', 'sourceType', 'outcome', 'compare', 'offset', 'limit', 'cursor',
    'format', 'download']);
  let invalidQuery = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalidQuery = true; });
  const daysText = params.get('days');
  const fromText = params.get('from');
  const throughText = params.get('through');
  const currentDay = Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000
    ? Date.parse(`${formatUtcDay(nowMs)}T00:00:00.000Z`) : null;
  const hasExplicitWindow = params.has('from') || params.has('through');
  let days: number | null = null;
  let from: string | null = null;
  let through: string | null = null;
  if (hasExplicitWindow) {
    const fromAt = parseUtcDay(fromText);
    const throughAt = parseUtcDay(throughText);
    if (daysText !== null || fromAt === null || throughAt === null || currentDay === null || throughAt > currentDay || throughAt < fromAt) {
      invalid('导入统计参数无效：UTC 日期窗口无效');
    }
    const span = (throughAt - fromAt) / 86_400_000 + 1;
    if (!Number.isSafeInteger(span) || span < 1 || span > IMPORT_STATISTICS_LIMITS.days) {
      invalid('导入统计日期范围最多为 90 天');
    }
    days = span;
    from = formatUtcDay(fromAt);
    through = formatUtcDay(throughAt);
  } else {
    const selectedDays = daysText ?? '30';
    if (!/^(?:[1-9]|[1-8]\d|90)$/.test(selectedDays) || currentDay === null) invalid('导入统计参数无效：日期窗口无效');
    days = Number(selectedDays);
    through = formatUtcDay(currentDay);
    from = formatUtcDay(currentDay - (days - 1) * 86_400_000);
  }
  const kind = params.get('kind');
  const sourceType = params.get('sourceType');
  const outcome = params.get('outcome');
  const compare = params.get('compare');
  const offsetText = params.get('offset') ?? '0';
  const limitText = params.get('limit') ?? '100';
  const cursor = params.get('cursor');
  const format = params.get('format') ?? 'json';
  const downloadText = params.get('download') ?? '0';
  const offset = /^(?:0|[1-9]\d{0,2})$/.test(offsetText) ? Number(offsetText) : null;
  const limit = /^(?:[1-9]\d{0,2})$/.test(limitText) ? Number(limitText) : null;
  if (invalidQuery || days === null || from === null || through === null ||
      kind !== null && !kinds.has(kind as ImportKind) || sourceType !== null && sourceType !== 'manual' && sourceType !== 'subscription' ||
      outcome !== null && !outcomes.includes(outcome as ImportOutcome) || compare !== null && compare !== 'previous' ||
      offset === null || offset >= IMPORT_STATISTICS_LIMITS.entries || limit === null || limit > IMPORT_STATISTICS_PAGE_LIMIT ||
      cursor !== null && (params.has('offset') || params.has('format') || downloadText === '1') ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv' || downloadText !== '0' && downloadText !== '1') {
    invalid();
  }
  const query: ImportStatisticsQuery = { days, from, through, kind: kind as ImportKind | null, sourceType: sourceType as ImportSourceType | null,
    outcome: outcome as ImportOutcome | null, compare: compare as 'previous' | null,
    offset, limit, format: format as ImportStatisticsQuery['format'], download: downloadText === '1' };
  if (cursor !== null) {
    const payload = decodeImportStatisticsCursor(cursor);
    if (!payload || !cursorMatchesQuery(payload, query)) invalid('导入统计分页游标无效或筛选条件已变更');
    query.cursor = cursor;
  }
  return query;
}

function utcDay(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

type ImportStatisticsCounts = { batches: number; added: number; skipped: number; total: number; errors: number };

function countImportEntries(entries: ImportStatistic[]): ImportStatisticsCounts {
  return entries.reduce((result, entry) => {
    result.batches++;
    result.added += entry.added;
    result.skipped += entry.skipped;
    result.total += entry.total;
    result.errors += entry.errorCount;
    return result;
  }, { batches: 0, added: 0, skipped: 0, total: 0, errors: 0 });
}

function subtractImportCounts(current: ImportStatisticsCounts, previous: ImportStatisticsCounts): ImportStatisticsCounts {
  return { batches: current.batches - previous.batches, added: current.added - previous.added,
    skipped: current.skipped - previous.skipped, total: current.total - previous.total,
    errors: current.errors - previous.errors };
}

function dailyImportCounts(entries: ImportStatistic[]) {
  const daily = new Map<string, ImportStatisticsCounts>();
  for (const entry of entries) {
    const day = utcDay(entry.at);
    const bucket = daily.get(day) ?? { batches: 0, added: 0, skipped: 0, total: 0, errors: 0 };
    bucket.batches++;
    bucket.added += entry.added;
    bucket.skipped += entry.skipped;
    bucket.total += entry.total;
    bucket.errors += entry.errorCount;
    daily.set(day, bucket);
  }
  return daily;
}

function importStatisticsWindowCoverage(entries: ImportStatistic[], snapshotSequence: number, degraded: boolean,
  startBoundary: number, throughBoundary: number, nowMs: number) {
  const firstRetained = entries[0];
  const lastRetained = entries.at(-1);
  const retainedPrefixMissing = snapshotSequence > 0 && (!firstRetained ||
    firstRetained.id > 1 && startBoundary < firstRetained.at);
  const sequenceGapOverlapsWindow = entries.some((entry, index) => {
    const previous = entries[index - 1];
    if (!previous || entry.id === previous.id + 1) return false;
    const gapStart = Math.min(previous.at, entry.at);
    const gapEnd = Math.max(previous.at, entry.at);
    return gapStart <= throughBoundary && gapEnd >= startBoundary;
  });
  const retainedTailMissing = !!lastRetained && lastRetained.id < snapshotSequence && lastRetained.at <= throughBoundary;
  const retentionWindowExpired = snapshotSequence > 0 && startBoundary <= nowMs - IMPORT_STATISTICS_LIMITS.maxAgeMs;
  const partial = degraded || retainedPrefixMissing || sequenceGapOverlapsWindow || retainedTailMissing || retentionWindowExpired;
  return { partial, coverage: { complete: !partial,
    oldestRetainedAt: firstRetained ? new Date(firstRetained.at).toISOString() : null,
    newestRetainedAt: lastRetained ? new Date(lastRetained.at).toISOString() : null,
    retainedPrefixMissing, sequenceGapOverlapsWindow, retainedTailMissing, retentionWindowExpired } };
}

type ImportStatisticsCoverage = ReturnType<typeof importStatisticsWindowCoverage>['coverage'];
type ImportStatisticsComparison = {
  mode: 'previous';
  complete: boolean;
  windows: { current: { from: string; through: string; complete: boolean; coverage: ImportStatisticsCoverage };
    previous: { from: string; through: string; complete: boolean; coverage: ImportStatisticsCoverage } };
  current: ImportStatisticsCounts | null;
  previous: ImportStatisticsCounts | null;
  delta?: ImportStatisticsCounts;
  trend: Array<{ relativeDay: number; currentDay: string; previousDay: string;
    current: ImportStatisticsCounts | null; previous: ImportStatisticsCounts | null; delta?: ImportStatisticsCounts }>;
};

export function importStatisticsView(input: unknown, query: ImportStatisticsQuery, nowMs = Date.now()) {
  const startAt = query ? parseUtcDay(query.from) : null;
  const throughAt = query ? parseUtcDay(query.through) : null;
  const span = startAt !== null && throughAt !== null
    ? (throughAt - startAt) / 86_400_000 + 1 : null;
  const cursor = typeof query?.cursor === 'string' ? decodeImportStatisticsCursor(query.cursor) : null;
  if (!query || !Number.isSafeInteger(query.days) || query.days < 1 || query.days > IMPORT_STATISTICS_LIMITS.days ||
      !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 ||
      startAt === null || throughAt === null || throughAt < startAt ||
      span !== query.days || throughAt > Date.parse(`${utcDay(nowMs)}T00:00:00.000Z`) ||
      query.kind !== null && !kinds.has(query.kind) || query.sourceType !== null && query.sourceType !== 'manual' && query.sourceType !== 'subscription' ||
      query.outcome !== null && !outcomes.includes(query.outcome) ||
      query.compare !== undefined && query.compare !== null && query.compare !== 'previous' ||
      query.cursor !== undefined && (typeof query.cursor !== 'string' || !cursor || !cursorMatchesQuery(cursor, query) ||
        query.offset !== 0 || query.format !== 'json' || query.download) ||
      !Number.isSafeInteger(query.offset) || query.offset < 0 || query.offset >= IMPORT_STATISTICS_LIMITS.entries ||
      !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > (query.download ? IMPORT_STATISTICS_LIMITS.entries : IMPORT_STATISTICS_PAGE_LIMIT) ||
      !['json', 'ndjson', 'csv'].includes(query.format) || typeof query.download !== 'boolean') invalid();
  const read = readImportStatistics(input, nowMs);
  if (cursor !== null && (cursor.snapshotSequence > read.state.sequence ||
      (read.state.entries[0]?.id ?? 0) !== cursor.snapshotFirstId ||
      !read.state.entries.some(entry => entry.id === cursor.afterId && entry.id <= cursor.snapshotSequence))) {
    invalid('导入统计分页游标已过期，请重新查询');
  }
  const snapshotSequence = cursor?.snapshotSequence ?? read.state.sequence;
  const snapshotEntries = read.state.entries.filter(entry => entry.id <= snapshotSequence);
  const startBoundary = startAt as number;
  const throughBoundary = (throughAt as number) + DAY_MS - 1;
  const matchingEntries = (from: number, through: number) => snapshotEntries.filter(entry =>
    entry.at >= from && entry.at <= through && entry.at <= nowMs &&
    (query.kind === null || entry.kind === query.kind) &&
    (query.sourceType === null || entry.sourceType === query.sourceType) &&
    (query.outcome === null || outcomeOf(entry) === query.outcome));
  const entries = matchingEntries(startBoundary, throughBoundary);
  const totals = countImportEntries(entries);
  const daily = new Map([...dailyImportCounts(entries)].map(([day, counts]) => [day,
    { day, batches: counts.batches, added: counts.added, skipped: counts.skipped, total: counts.total }]));
  const afterCursor = cursor === null ? entries : entries.filter(entry => entry.id > cursor.afterId);
  const page = cursor === null ? entries.slice(query.offset, query.offset + query.limit) : afterCursor.slice(0, query.limit);
  const hasMore = cursor === null
    ? query.offset + page.length < entries.length
    : afterCursor.length > page.length;
  const nextCursor = hasMore && page.length > 0 ? encodeImportStatisticsCursor({ version: 1,
    from: query.from, through: query.through, kind: query.kind, sourceType: query.sourceType, outcome: query.outcome,
    compare: query.compare ?? null, limit: query.limit, snapshotSequence,
    snapshotFirstId: cursor?.snapshotFirstId ?? read.state.entries[0]?.id ?? 0, afterId: page.at(-1)!.id }) : null;
  const currentCoverage = importStatisticsWindowCoverage(snapshotEntries, snapshotSequence, read.degraded,
    startBoundary, throughBoundary, nowMs);
  let comparison: ImportStatisticsComparison | undefined;
  if (query.compare === 'previous') {
    const previousStart = startBoundary - query.days * DAY_MS;
    const previousThrough = startBoundary - 1;
    if (!Number.isSafeInteger(previousStart) || previousStart < -8_640_000_000_000_000) {
      invalid('导入统计比较窗口超出日期边界');
    }
    const previousFromText = formatUtcDay(previousStart);
    const previousThroughText = formatUtcDay(previousThrough);
    if (parseUtcDay(previousFromText) === null || parseUtcDay(previousThroughText) === null) {
      invalid('导入统计比较窗口超出日期边界');
    }
    const previousEntries = matchingEntries(previousStart, previousThrough);
    const previousCoverage = importStatisticsWindowCoverage(snapshotEntries, snapshotSequence, read.degraded,
      previousStart, previousThrough, nowMs);
    const currentCounts = currentCoverage.coverage.complete ? totals : null;
    const previousCounts = previousCoverage.coverage.complete ? countImportEntries(previousEntries) : null;
    const complete = currentCounts !== null && previousCounts !== null;
    const currentDaily = dailyImportCounts(entries);
    const previousDaily = dailyImportCounts(previousEntries);
    const zeroCounts = (): ImportStatisticsCounts => ({ batches: 0, added: 0, skipped: 0, total: 0, errors: 0 });
    const trend = Array.from({ length: query.days }, (_unused, index) => {
      const currentDay = formatUtcDay(startBoundary + index * DAY_MS);
      const previousDay = formatUtcDay(previousStart + index * DAY_MS);
      const currentDayCounts = currentDaily.get(currentDay) ?? zeroCounts();
      const previousDayCounts = previousDaily.get(previousDay) ?? zeroCounts();
      return { relativeDay: index + 1, currentDay, previousDay,
        current: currentCoverage.coverage.complete ? currentDayCounts : null,
        previous: previousCoverage.coverage.complete ? previousDayCounts : null,
        ...(complete ? { delta: subtractImportCounts(currentDayCounts, previousDayCounts) } : {}) };
    });
    comparison = { mode: 'previous', complete,
      windows: { current: { from: query.from, through: query.through, complete: currentCoverage.coverage.complete,
        coverage: currentCoverage.coverage },
        previous: { from: previousFromText, through: previousThroughText, complete: previousCoverage.coverage.complete,
          coverage: previousCoverage.coverage } },
      current: currentCounts, previous: previousCounts,
      ...(complete ? { delta: subtractImportCounts(currentCounts!, previousCounts!) } : {}), trend };
  }
  const partial = currentCoverage.partial;
  const byOutcome = outcomes.map(outcome => {
    const group = entries.filter(entry => outcomeOf(entry) === outcome);
    return { outcome, batches: group.length, added: group.reduce((sum, entry) => sum + entry.added, 0),
      skipped: group.reduce((sum, entry) => sum + entry.skipped, 0), errors: group.reduce((sum, entry) => sum + entry.errorCount, 0) };
  });
  return { scope: 'successful_node_import_batches', version: 1, generatedAt: new Date(nowMs).toISOString(),
    window: { from: query.from, through: query.through, days: query.days, timezone: 'UTC' },
    filters: { kind: query.kind, sourceType: query.sourceType, outcome: query.outcome,
      ...(query.compare === 'previous' ? { compare: query.compare } : {}) },
    summary: { ...totals, byKind: [...new Set(entries.map(entry => entry.kind))].sort().map(kind => ({ kind,
      batches: entries.filter(entry => entry.kind === kind).length,
      added: entries.filter(entry => entry.kind === kind).reduce((sum, entry) => sum + entry.added, 0),
      skipped: entries.filter(entry => entry.kind === kind).reduce((sum, entry) => sum + entry.skipped, 0) })),
      bySourceType: (['manual', 'subscription'] as const).map(sourceType => ({ sourceType,
        batches: entries.filter(entry => entry.sourceType === sourceType).length,
        added: entries.filter(entry => entry.sourceType === sourceType).reduce((sum, entry) => sum + entry.added, 0),
        skipped: entries.filter(entry => entry.sourceType === sourceType).reduce((sum, entry) => sum + entry.skipped, 0) })), byOutcome },
    daily: [...daily.values()].sort((left, right) => left.day.localeCompare(right.day)),
    ...(comparison ? { comparison } : {}),
    entries: page.map(entry => ({ ...entry, atUtc: new Date(entry.at).toISOString() })),
    totalEntries: entries.length, offset: query.offset, limit: query.limit,
    nextOffset: cursor === null && hasMore ? query.offset + page.length : null, nextCursor,
    coverage: currentCoverage.coverage,
    degraded: read.degraded, partial };
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function importStatisticsDownload(input: unknown, query: ImportStatisticsQuery, nowMs = Date.now()) {
  const report = importStatisticsView(input, { ...query, offset: 0, limit: IMPORT_STATISTICS_LIMITS.entries, download: true }, nowMs);
  if (query.format === 'csv') {
    if (report.comparison) {
      const header = ['record_type', 'record_json', 'id', 'at_utc', 'kind', 'source_type', 'added', 'skipped', 'total', 'error_count'];
      const rows: unknown[][] = [
        ['metadata', JSON.stringify({ scope: report.scope, generatedAt: report.generatedAt, window: report.window,
          filters: report.filters, summary: report.summary, coverage: report.coverage, comparison: report.comparison })],
        ...report.daily.map(row => ['daily', JSON.stringify(row)]),
        ...report.entries.map(entry => ['batch', '', entry.id, entry.atUtc, entry.kind, entry.sourceType,
          entry.added, entry.skipped, entry.total, entry.errorCount]),
      ];
      return { text: '\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
        contentType: 'text/csv', filename: 'subhub-import-statistics.csv' };
    }
    const header = ['id', 'at_utc', 'kind', 'source_type', 'added', 'skipped', 'total', 'error_count'];
    const rows = report.entries.map(entry => [entry.id, entry.atUtc, entry.kind, entry.sourceType, entry.added,
      entry.skipped, entry.total, entry.errorCount]);
    return { text: '\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
      contentType: 'text/csv', filename: 'subhub-import-statistics.csv' };
  }
  if (query.format === 'ndjson') {
    const text = [JSON.stringify({ type: 'metadata', ...report }),
      ...report.entries.map(entry => JSON.stringify({ type: 'entry', entry }))].join('\n') + '\n';
    return { text, contentType: 'application/x-ndjson', filename: 'subhub-import-statistics.ndjson' };
  }
  return { text: JSON.stringify(report, null, 2) + '\n', contentType: 'application/json', filename: 'subhub-import-statistics.json' };
}

function parseImportStatisticsPruneCommand(input: unknown): ImportStatisticsPruneCommand {
  if (!isRecord(input) || input.action !== 'preview' && input.action !== 'apply') invalid('导入统计清理参数无效');
  const allowed = input.action === 'preview' ? ['action', 'throughId'] :
    ['action', 'throughId', 'expectedSequence', 'fingerprint', 'confirmed'];
  if (Object.keys(input).some(key => !allowed.includes(key)) || !isSafeNonNegativeInteger(input.throughId) || input.throughId < 1 ||
      input.action === 'apply' && (!isSafeNonNegativeInteger(input.expectedSequence) || input.confirmed !== true ||
        typeof input.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(input.fingerprint))) {
    invalid('导入统计清理需要有效边界、最新预览和显式确认');
  }
  return input as ImportStatisticsPruneCommand;
}

async function importStatisticsPrunePlan(state: ImportStatisticsState, throughId: number): Promise<ImportStatisticsPrunePlan> {
  if (throughId > state.sequence) invalid('导入统计清理边界超出当前版本');
  const removeCount = state.entries.filter(entry => entry.id <= throughId).length;
  if (!removeCount) invalid('导入统计清理范围内没有保留记录');
  return { version: 1, scope: 'import_statistics_prune', throughId, expectedSequence: state.sequence,
    removeCount, retainedCount: state.entries.length - removeCount,
    fingerprint: await sha256(JSON.stringify({ operation: 'import_statistics_prune_v1', throughId, state })) };
}

export async function manageImportStatistics(input: unknown, command: unknown, nowMs = Date.now()) {
  const request = parseImportStatisticsPruneCommand(command);
  const read = readImportStatistics(input, nowMs);
  if (read.degraded) invalid('导入统计存储损坏，拒绝清理');
  if (request.action === 'apply' && request.expectedSequence !== read.state.sequence) {
    invalid('导入统计版本冲突，请重新预览');
  }
  const plan = await importStatisticsPrunePlan(read.state, request.throughId);
  if (request.action === 'preview') return { state: read.state, changed: false,
    result: { action: request.action, plan, removedCount: 0 } };
  if (request.fingerprint !== plan.fingerprint) invalid('导入统计预览已变更，请重新预览');
  const state: ImportStatisticsState = { ...read.state,
    entries: read.state.entries.filter(entry => entry.id > request.throughId) };
  return { state, changed: true, result: { action: request.action, plan, removedCount: plan.removeCount } };
}
