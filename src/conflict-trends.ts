import { DAY_MS, utcDay } from './free-policy';
import { normalizeChangeCounts, type SourceChangeNotice } from './sync-observations';
import { PublicError } from './util';

const MAX_DAYS = 30;
const MAX_NOTICES = 100;
const sourcePattern = /^[\w-]{1,128}$/;

export interface ConflictTrendQuery {
  days: number;
  sourceId: string | null;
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
  const allowed = new Set(['days', 'sourceId']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('冲突趋势查询参数无效'); });
  if (params.getAll('days').length > 1 || params.getAll('sourceId').length > 1) {
    throw new PublicError('冲突趋势查询参数无效');
  }
  const days = parseDays(params.get('days'));
  const sourceId = params.get('sourceId');
  if (sourceId !== null && !sourcePattern.test(sourceId)) throw new PublicError('冲突趋势来源无效');
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('冲突趋势时间无效');
  const through = Math.floor(nowMs / DAY_MS) * DAY_MS + DAY_MS - 1;
  const from = through - (days - 1) * DAY_MS - DAY_MS + 1;
  return { days, sourceId, from, through };
}

function safeNotice(value: SourceChangeNotice, nowMs: number): value is SourceChangeNotice {
  const candidate = value as unknown as Record<string, unknown>;
  return typeof candidate.sourceId === 'string' && sourcePattern.test(candidate.sourceId) && candidate.type === 'source_content_changed' &&
    Number.isSafeInteger(candidate.at) && Number(candidate.at) >= 0 && Number(candidate.at) <= nowMs &&
    normalizeChangeCounts(candidate.counts) !== null;
}

export function conflictTrendReport(raw: unknown, query: ConflictTrendQuery, nowMs = Date.now()) {
  const rawNotices = Array.isArray(raw) ? raw : [];
  const allNotices = rawNotices.filter((value): value is SourceChangeNotice =>
    !!value && typeof value === 'object' && safeNotice(value as SourceChangeNotice, nowMs));
  allNotices.sort((left, right) => left.at - right.at);
  const truncated = allNotices.length > MAX_NOTICES;
  const notices = allNotices.slice(-MAX_NOTICES);
  const selected = notices.filter(notice => notice.at >= query.from && notice.at <= query.through &&
    (query.sourceId === null || notice.sourceId === query.sourceId));
  const series = new Map<string, TrendCounts>();
  for (let day = 0; day < query.days; day++) series.set(utcDay(query.from + day * DAY_MS), emptyCounts());
  const bySource = new Map<string, TrendCounts>();
  for (const notice of selected) {
    const day = utcDay(notice.at);
    const dayCounts = series.get(day);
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
  const oldestRetained = notices[0];
  const malformedNotices = !Array.isArray(raw) || rawNotices.length !== allNotices.length;
  const partial = malformedNotices || truncated && (!oldestRetained || oldestRetained.at >= query.from);
  return {
    version: 1 as const,
    scope: 'source_subscription_conflict_trend' as const,
    generatedAt: nowMs,
    window: { days: query.days, from: new Date(query.from).toISOString(), through: new Date(query.through).toISOString() },
    sourceId: query.sourceId,
    partial,
    series: [...series].map(([day, counts]) => ({ day, ...finishCounts(counts) })),
    bySource: [...bySource].sort(([left], [right]) => left.localeCompare(right))
      .map(([sourceId, counts]) => ({ sourceId, ...finishCounts(counts) })),
    totals: finishCounts(totals),
    limits: { maxDays: MAX_DAYS, maxNotices: MAX_NOTICES },
  };
}
