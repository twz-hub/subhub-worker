import { DAY_MS, utcDay } from './free-policy';
import { normalizeChangeCounts, type SourceChangeNotice } from './sync-observations';
import { PublicError } from './util';

const MAX_DAYS = 30;
const MAX_NOTICES = 100;
const sourcePattern = /^[\w-]{1,128}$/;

export interface ConflictTrendQuery {
  days: number;
  sourceId: string | null;
  format: 'csv' | 'jsonl' | null;
  compare: 'previous' | null;
  from: number;
  through: number;
}

type TrendCounts = {
  changes: number;
  conflicts: number;
  added: number;
  removed: number;
  renamed: number;
  retained: number;
  linked: number;
  unlinked: number;
  conflictRate: number | null;
};

const emptyCounts = (): TrendCounts => ({ changes: 0, conflicts: 0, added: 0, removed: 0, renamed: 0,
  retained: 0, linked: 0, unlinked: 0, conflictRate: null });

function addCounts(target: TrendCounts, notice: SourceChangeNotice) {
  target.changes++;
  target.conflicts += notice.counts.nameConflicts;
  target.added += notice.counts.added;
  target.removed += notice.counts.removed;
  target.renamed += notice.counts.renamed;
  target.retained += notice.counts.retained;
  target.linked += notice.counts.linked;
  target.unlinked += notice.counts.unlinked;
}

function finishCounts(value: TrendCounts): TrendCounts {
  return { ...value, conflictRate: value.changes ? Math.round(value.conflicts * 10_000 / value.changes) / 100 : null };
}

function parseDays(value: string | null) {
  if (value === null) return 7;
  if (!/^(?:[1-9]|[12]\d|30)$/.test(value)) throw new PublicError('冲突趋势窗口无效');
  return Number(value);
}

export function parseConflictTrendQuery(params: URLSearchParams, nowMs = Date.now()): ConflictTrendQuery {
  const allowed = new Set(['days', 'sourceId', 'format', 'compare']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('冲突趋势查询参数无效'); });
  if (params.getAll('days').length > 1 || params.getAll('sourceId').length > 1 || params.getAll('format').length > 1 ||
      params.getAll('compare').length > 1) {
    throw new PublicError('冲突趋势查询参数无效');
  }
  const days = parseDays(params.get('days'));
  const sourceId = params.get('sourceId');
  if (sourceId !== null && !sourcePattern.test(sourceId)) throw new PublicError('冲突趋势来源无效');
  const format = params.get('format');
  if (format !== null && format !== 'csv' && format !== 'jsonl') throw new PublicError('冲突趋势导出格式无效');
  const compare = params.get('compare');
  if (compare !== null && compare !== 'previous') throw new PublicError('冲突趋势对比方式无效');
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('冲突趋势时间无效');
  const through = Math.floor(nowMs / DAY_MS) * DAY_MS + DAY_MS - 1;
  const from = through - (days - 1) * DAY_MS - DAY_MS + 1;
  return { days, sourceId, format, compare, from, through };
}

function safeNotice(value: SourceChangeNotice, nowMs: number): value is SourceChangeNotice {
  const candidate = value as unknown as Record<string, unknown>;
  return typeof candidate.sourceId === 'string' && sourcePattern.test(candidate.sourceId) && candidate.type === 'source_content_changed' &&
    Number.isSafeInteger(candidate.at) && Number(candidate.at) >= 0 && Number(candidate.at) <= nowMs &&
    normalizeChangeCounts(candidate.counts) !== null;
}

type TrendWindow = { from: number; through: number };

function windowIsPartial(malformedNotices: boolean, truncated: boolean, oldestRetained: SourceChangeNotice | undefined,
  window: TrendWindow) {
  return malformedNotices || truncated && (!oldestRetained || oldestRetained.at >= window.from);
}

function countWindow(notices: SourceChangeNotice[], query: ConflictTrendQuery, window: TrendWindow) {
  const selected = notices.filter(notice => notice.at >= window.from && notice.at <= window.through &&
    (query.sourceId === null || notice.sourceId === query.sourceId));
  const series = new Map<string, TrendCounts>();
  for (let day = 0; day < query.days; day++) series.set(utcDay(window.from + day * DAY_MS), emptyCounts());
  const bySource = new Map<string, TrendCounts>();
  for (const notice of selected) {
    const dayCounts = series.get(utcDay(notice.at));
    if (dayCounts) addCounts(dayCounts, notice);
    const sourceCounts = bySource.get(notice.sourceId) ?? emptyCounts();
    addCounts(sourceCounts, notice);
    bySource.set(notice.sourceId, sourceCounts);
  }
  const totals = [...series.values()].reduce((total, value) => {
    for (const key of ['changes', 'conflicts', 'added', 'removed', 'renamed', 'retained', 'linked', 'unlinked'] as const) {
      total[key] += value[key];
    }
    return total;
  }, emptyCounts());
  return { selected, series, bySource, totals: finishCounts(totals) };
}

function countDelta(current: TrendCounts, previous: TrendCounts): TrendCounts {
  return {
    changes: current.changes - previous.changes,
    conflicts: current.conflicts - previous.conflicts,
    added: current.added - previous.added,
    removed: current.removed - previous.removed,
    renamed: current.renamed - previous.renamed,
    retained: current.retained - previous.retained,
    linked: current.linked - previous.linked,
    unlinked: current.unlinked - previous.unlinked,
    conflictRate: current.conflictRate === null || previous.conflictRate === null ? null :
      Math.round((current.conflictRate - previous.conflictRate) * 100) / 100,
  };
}

export function conflictTrendReport(raw: unknown, query: ConflictTrendQuery, nowMs = Date.now()) {
  const rawNotices = Array.isArray(raw) ? raw : [];
  const allNotices = rawNotices.filter((value): value is SourceChangeNotice =>
    !!value && typeof value === 'object' && safeNotice(value as SourceChangeNotice, nowMs));
  allNotices.sort((left, right) => left.at - right.at);
  const truncated = allNotices.length > MAX_NOTICES;
  const notices = allNotices.slice(-MAX_NOTICES);
  const oldestRetained = notices[0];
  const malformedNotices = !Array.isArray(raw) || rawNotices.length !== allNotices.length;
  const currentWindow = { from: query.from, through: query.through };
  const current = countWindow(notices, query, currentWindow);
  const currentPartial = windowIsPartial(malformedNotices, truncated, oldestRetained, currentWindow);
  const report = {
    version: 1 as const,
    scope: 'source_subscription_conflict_trend' as const,
    generatedAt: nowMs,
    window: { days: query.days, from: new Date(query.from).toISOString(), through: new Date(query.through).toISOString() },
    sourceId: query.sourceId,
    partial: currentPartial,
    series: [...current.series].map(([day, counts]) => ({ day, ...finishCounts(counts) })),
    bySource: [...current.bySource].sort(([left], [right]) => left.localeCompare(right))
      .map(([sourceId, counts]) => ({ sourceId, ...finishCounts(counts) })),
    totals: current.totals,
    limits: { maxDays: MAX_DAYS, maxNotices: MAX_NOTICES },
  };
  if (query.compare !== 'previous') return report;
  const previousWindow = { from: query.from - query.days * DAY_MS, through: query.from - 1 };
  const previous = countWindow(notices, query, previousWindow);
  const previousPartial = windowIsPartial(malformedNotices, truncated, oldestRetained, previousWindow);
  const complete = !currentPartial && !previousPartial;
  return { ...report, comparison: {
    direction: 'current_minus_previous' as const,
    window: { days: query.days, from: new Date(previousWindow.from).toISOString(), through: new Date(previousWindow.through).toISOString() },
    partial: { current: currentPartial, previous: previousPartial, either: !complete },
    sampleChanges: { current: current.totals.changes, previous: previous.totals.changes },
    current: current.totals,
    previous: previous.totals,
    delta: complete ? countDelta(current.totals, previous.totals) : null,
  } };
}

export function conflictTrendCsvCell(value: string | number | boolean | null): string {
  return `"${String(value ?? '').replaceAll('"', '""')}"`;
}

function conflictTrendCsv(report: ReturnType<typeof conflictTrendReport>) {
  const comparison = 'comparison' in report ? report.comparison : null;
  const columns = ['record_type', 'version', 'scope', 'generated_at', 'window_days', 'window_from', 'window_through',
    'source_filter', 'partial', 'source_id', 'day', 'changes', 'conflicts', 'added', 'removed', 'renamed', 'retained',
    'linked', 'unlinked', 'conflict_rate', 'max_days', 'max_notices', ...(comparison ? ['comparison_from',
      'comparison_through', 'comparison_partial', 'current_sample_changes', 'previous_sample_changes', 'period'] : [])];
  const row = (values: unknown[]) => values.map(value => conflictTrendCsvCell(value as string | number | boolean | null)).join(',') + '\r\n';
  const metadata = ['metadata', report.version, report.scope, new Date(report.generatedAt).toISOString(), report.window.days,
    report.window.from, report.window.through, report.sourceId, report.partial, null, null, null, null, null, null, null,
    null, null, null, null, report.limits.maxDays, report.limits.maxNotices,
    ...(comparison ? [comparison.window.from, comparison.window.through, comparison.partial.either,
      comparison.sampleChanges.current, comparison.sampleChanges.previous, null] : [])];
  const counts = (recordType: string, sourceId: string | null, day: string | null,
    values: TrendCounts, period: string | null = null) => [recordType, null, null, null, null, null, null, null,
    report.partial, sourceId, day, values.changes, values.conflicts, values.added, values.removed, values.renamed,
    values.retained, values.linked, values.unlinked, values.conflictRate, null, null,
    ...(comparison ? [null, null, null, null, null, period] : [])];
  return '\uFEFF' + row(columns) + row(metadata) + row(counts('totals', null, null, report.totals)) +
    report.series.map(entry => row(counts('day', null, entry.day, entry))).join('') +
    report.bySource.map(entry => row(counts('source', entry.sourceId, null, entry))).join('') +
    (comparison ? row(counts('comparison-previous', null, null, comparison.previous, 'previous')) +
      (comparison.delta ? row(counts('comparison-delta', null, null, comparison.delta, 'delta')) : '') : '');
}

function conflictTrendJsonl(report: ReturnType<typeof conflictTrendReport>) {
  const comparison = 'comparison' in report ? [{ type: 'comparison', ...report.comparison }] : [];
  const records = [
    { type: 'metadata', version: report.version, scope: report.scope, generatedAt: report.generatedAt,
      window: report.window, sourceId: report.sourceId, partial: report.partial, limits: report.limits },
    { type: 'totals', ...report.totals },
    ...report.series.map(entry => ({ type: 'day', ...entry })),
    ...report.bySource.map(entry => ({ type: 'source', ...entry })),
    ...comparison,
  ];
  return records.map(record => JSON.stringify(record)).join('\n') + '\n';
}

export function conflictTrendExport(raw: unknown, query: ConflictTrendQuery, nowMs = Date.now()) {
  const report = conflictTrendReport(raw, query, nowMs);
  if (query.format === 'csv') {
    return { text: conflictTrendCsv(report), contentType: 'text/csv; charset=utf-8',
      filename: 'subhub-source-conflict-trends.csv' };
  }
  if (query.format === 'jsonl') {
    return { text: conflictTrendJsonl(report), contentType: 'application/x-ndjson; charset=utf-8',
      filename: 'subhub-source-conflict-trends.ndjson' };
  }
  throw new PublicError('冲突趋势导出格式无效');
}
