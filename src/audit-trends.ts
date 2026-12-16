import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction, isAuditedActionPrefix, type AuditEntry } from './audit-log';
import { DAY_MS } from './free-policy';
import { PublicError } from './util';

const WEEK_MS = 7 * DAY_MS;
const MAX_DAILY_PERIODS = 7;
const MAX_WEEKLY_PERIODS = 4;
const HOUR_MS = 60 * 60_000;
const MAX_HOURLY_PERIODS = 24;
const OUTCOMES = ['success', 'rejected', 'failed'] as const;
const MAX_TREND_SERIES = 12;

type AuditOutcome = typeof OUTCOMES[number];
export type AuditTrendBucket = 'hour' | 'day' | 'week';
export type AuditTrendSeriesDimension = 'action' | 'outcome' | 'status';

export interface AuditTrendQuery {
  bucket: AuditTrendBucket;
  periods: number;
  compare: 'previous' | null;
  deltaDirection: 'increase' | 'decrease' | 'unchanged' | null;
  minDelta: number | null;
  minPeriodTotal: number | null;
  maxPeriodTotal: number | null;
  minFailureRatePercentage?: number | null;
  maxFailureRatePercentage?: number | null;
  action: string | null;
  actions: string[] | null;
  actionPrefix: string | null;
  outcome: AuditOutcome | null;
  outcomes: AuditOutcome[] | null;
  status: number | null;
  statuses: number[] | null;
  statusClass: '2xx' | '3xx' | '4xx' | '5xx' | null;
  seriesBy?: AuditTrendSeriesDimension;
  seriesLimit?: number;
  periodMs: number;
  from: number;
  through: number;
}

export interface AuditTrendDimension {
  key: string;
  count: number;
}

export interface AuditTrendCounts {
  total: number;
  byOutcome: { success: number; rejected: number; failed: number };
  byStatus: AuditTrendDimension[];
  byAction: AuditTrendDimension[];
}

export interface AuditTrendBucketRow extends AuditTrendCounts {
  period: string;
  from: string;
  through: string;
}

export interface AuditTrendComparisonSeriesRow {
  period: string;
  previousPeriod: string;
  current: AuditTrendBucketRow;
  previous: AuditTrendBucketRow;
  delta: AuditTrendCounts | null;
}

export interface AuditTrendComparison {
  direction: 'current_minus_previous';
  window: ReturnType<typeof windowDescriptor>;
  partial: { current: boolean; previous: boolean; either: boolean };
  current: AuditTrendCounts;
  previous: AuditTrendCounts;
  delta: AuditTrendCounts | null;
  seriesFilter?: { deltaDirection: NonNullable<AuditTrendQuery['deltaDirection']>; minDelta: number | null;
    applied: boolean; matchedPeriods: number; availablePeriods: number };
  series: AuditTrendComparisonSeriesRow[];
}

export interface AuditTrendBreakdown {
  dimension: AuditTrendSeriesDimension;
  limit: number;
  omittedKeys: number;
  series: Array<{ key: string; periods: Array<{ period: string; previousPeriod: string | null;
    count: number; previousCount: number | null; delta: number | null }> }>;
}

export interface AuditTrendReport {
  version: 1;
  scope: 'retained_admin_audit_trend';
  generatedAt: string;
  window: ReturnType<typeof windowDescriptor>;
  filters: { action: string | null; actionPrefix: string | null; outcome: AuditOutcome | null; status: number | null;
    statusClass: AuditTrendQuery['statusClass']; actions?: string[]; outcomes?: AuditOutcome[]; statuses?: number[] };
  partial: boolean;
  series: AuditTrendBucketRow[];
  periodFilter: { minTotal: number | null; maxTotal: number | null; minFailureRatePercentage?: number | null;
    maxFailureRatePercentage?: number | null; matchedPeriods: number; availablePeriods: number } | null;
  totals: AuditTrendCounts;
  coverage: { retainedEntries: number; matchedEntries: number; malformed: boolean; truncated: boolean;
    sequenceGapCount: number; sampleFrom: string | null; sampleThrough: string | null; sampleSpanMs: number | null;
    retentionDays: number; maxEntries: number };
  limits: { maxHourlyPeriods: number; maxDailyPeriods: number; maxWeeklyPeriods: number };
  breakdown: AuditTrendBreakdown | null;
  comparison: AuditTrendComparison | null;
}

interface TrendWindow {
  from: number;
  through: number;
}

interface CleanEntries {
  entries: AuditEntry[];
  malformed: boolean;
  truncated: boolean;
  tailGap: boolean;
  oldestIdAt: number | null;
  latestIdAt: number | null;
  sequenceGaps: Array<{ from: number; through: number }>;
  sequenceGapCount: number;
}

const emptyOutcome = (): { success: number; rejected: number; failed: number } => ({ success: 0, rejected: 0, failed: 0 });
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validNow(nowMs: number): boolean {
  return Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000;
}

function invalid(message = '审计趋势查询参数无效'): never {
  throw new PublicError(message);
}

function validateUniqueParams(params: URLSearchParams): void {
  const allowed = new Set(['bucket', 'periods', 'compare', 'deltaDirection', 'minDelta', 'minPeriodTotal', 'maxPeriodTotal',
    'minFailureRatePercentage', 'maxFailureRatePercentage', 'action', 'actions', 'actionPrefix',
    'outcome', 'outcomes', 'status', 'statuses', 'statusClass', 'seriesBy', 'seriesLimit']);
  params.forEach((_value, key) => {
    if (!allowed.has(key) || params.getAll(key).length !== 1) invalid();
    allowed.delete(key);
  });
}

function mondayStart(dayStart: number): number {
  const dayIndex = Math.floor(dayStart / DAY_MS);
  const daysSinceMonday = (dayIndex + 3) % 7;
  return (dayIndex - daysSinceMonday) * DAY_MS;
}

function periodStart(nowMs: number, bucket: AuditTrendBucket): number {
  if (bucket === 'hour') return Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  return bucket === 'day' ? dayStart : mondayStart(dayStart);
}

function periodKey(at: number, bucket: AuditTrendBucket): string {
  const iso = new Date(at).toISOString();
  return bucket === 'hour' ? `${iso.slice(0, 13)}:00:00.000Z` : iso.slice(0, 10);
}

function parseStatus(value: string | null): number | null {
  if (value === null) return null;
  if (!/^[1-5]\d\d$/.test(value)) invalid();
  return Number(value);
}

function parseActionPrefix(value: string | null): string | null {
  if (value === null) return null;
  if (!/^(?:GET|POST|ALARM) \/api\/[A-Za-z0-9/_-]{0,120}$/.test(value) || !isAuditedActionPrefix(value)) invalid('审计趋势动作前缀无效');
  return value;
}

function parseStatusClass(value: string | null): AuditTrendQuery['statusClass'] {
  if (value === null) return null;
  if (!/^[2-5]xx$/.test(value)) invalid('审计趋势状态类别无效');
  return value as AuditTrendQuery['statusClass'];
}

function parseFilterSet(value: string | null, maximum: number, valid: (item: string) => boolean): string[] | null {
  if (value === null) return null;
  const items = value.split(',', maximum + 1);
  if (items.length > maximum || new Set(items).size !== items.length || items.some(item => !valid(item))) {
    invalid('审计趋势集合筛选无效');
  }
  return items;
}

export function parseAuditTrendQuery(params: URLSearchParams, nowMs = Date.now()): AuditTrendQuery {
  if (!validNow(nowMs)) invalid('审计趋势时间无效');
  validateUniqueParams(params);
  const bucketValue = params.get('bucket') ?? 'day';
  if (bucketValue !== 'hour' && bucketValue !== 'day' && bucketValue !== 'week') invalid();
  const bucket = bucketValue as AuditTrendBucket;
  const maxPeriods = bucket === 'hour' ? MAX_HOURLY_PERIODS : bucket === 'day' ? MAX_DAILY_PERIODS : MAX_WEEKLY_PERIODS;
  const defaultPeriods = bucket === 'day' ? '7' : '1';
  const periodsText = params.get('periods') ?? defaultPeriods;
  if (!new RegExp(`^[1-9]\\d{0,1}$`).test(periodsText)) invalid('审计趋势窗口无效');
  const periods = Number(periodsText);
  if (periods < 1 || periods > maxPeriods) invalid('审计趋势窗口无效');
  const compare = params.get('compare');
  if (compare !== null && compare !== 'previous') invalid('审计趋势对比方式无效');
  const deltaDirection = params.get('deltaDirection');
  const minDeltaText = params.get('minDelta');
  const minDelta = minDeltaText === null ? null : /^(?:[1-9]\d{0,3})$/.test(minDeltaText) ? Number(minDeltaText) : null;
  const minPeriodTotalText = params.get('minPeriodTotal');
  const maxPeriodTotalText = params.get('maxPeriodTotal');
  const minPeriodTotal = minPeriodTotalText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(minPeriodTotalText)
    ? Number(minPeriodTotalText) : null;
  const maxPeriodTotal = maxPeriodTotalText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(maxPeriodTotalText)
    ? Number(maxPeriodTotalText) : null;
  const minFailureRateText = params.get('minFailureRatePercentage');
  const maxFailureRateText = params.get('maxFailureRatePercentage');
  const minFailureRatePercentage = minFailureRateText === null ? null : /^(?:0|[1-9]\d?|100)$/.test(minFailureRateText)
    ? Number(minFailureRateText) : null;
  const maxFailureRatePercentage = maxFailureRateText === null ? null : /^(?:0|[1-9]\d?|100)$/.test(maxFailureRateText)
    ? Number(maxFailureRateText) : null;
  if (deltaDirection !== null && !['increase', 'decrease', 'unchanged'].includes(deltaDirection) ||
      minDeltaText !== null && (minDelta === null || minDelta > AUDIT_MAX_ENTRIES) ||
      compare !== 'previous' && (deltaDirection !== null || minDeltaText !== null) ||
      minDelta !== null && (deltaDirection === null || deltaDirection === 'unchanged') ||
      minPeriodTotalText !== null && (minPeriodTotal === null || minPeriodTotal > AUDIT_MAX_ENTRIES) ||
      maxPeriodTotalText !== null && (maxPeriodTotal === null || maxPeriodTotal > AUDIT_MAX_ENTRIES) ||
      minPeriodTotal !== null && maxPeriodTotal !== null && minPeriodTotal > maxPeriodTotal ||
      minFailureRateText !== null && minFailureRatePercentage === null ||
      maxFailureRateText !== null && maxFailureRatePercentage === null ||
      minFailureRatePercentage !== null && maxFailureRatePercentage !== null &&
        minFailureRatePercentage > maxFailureRatePercentage) {
    invalid('审计趋势比较筛选无效');
  }
  const action = params.get('action');
  if (action !== null && !isAuditedAction(action)) invalid('审计趋势动作无效');
  const actions = parseFilterSet(params.get('actions'), 8, isAuditedAction)?.sort((left, right) => left.localeCompare(right)) ?? null;
  const actionPrefix = parseActionPrefix(params.get('actionPrefix'));
  const outcomeValue = params.get('outcome');
  if (outcomeValue !== null && !OUTCOMES.includes(outcomeValue as AuditOutcome)) invalid('审计趋势结果无效');
  const outcomeSet = parseFilterSet(params.get('outcomes'), OUTCOMES.length, item => OUTCOMES.includes(item as AuditOutcome));
  const outcomes = outcomeSet === null ? null : OUTCOMES.filter(item => outcomeSet.includes(item));
  const status = parseStatus(params.get('status'));
  const statuses = parseFilterSet(params.get('statuses'), 10, item => /^[1-5]\d\d$/.test(item))
    ?.map(Number).sort((left, right) => left - right) ?? null;
  const statusClass = parseStatusClass(params.get('statusClass'));
  const seriesBy = params.get('seriesBy');
  const seriesLimitText = params.get('seriesLimit');
  if (seriesBy !== null && !['action', 'outcome', 'status'].includes(seriesBy) ||
      seriesLimitText !== null && (!/^(?:[1-9]|1[0-2])$/.test(seriesLimitText) || seriesBy === null)) {
    invalid('审计趋势分解参数无效');
  }
  if (action !== null && actions !== null || outcomeValue !== null && outcomes !== null || status !== null && statuses !== null) {
    invalid('审计趋势单值与集合筛选不能并用');
  }
  const periodMs = bucket === 'hour' ? HOUR_MS : bucket === 'day' ? DAY_MS : WEEK_MS;
  const currentStart = periodStart(nowMs, bucket);
  const from = currentStart - (periods - 1) * periodMs;
  return { bucket, periods, compare, deltaDirection: deltaDirection as AuditTrendQuery['deltaDirection'], minDelta,
    minPeriodTotal, maxPeriodTotal,
    ...(minFailureRatePercentage === null ? {} : { minFailureRatePercentage }),
    ...(maxFailureRatePercentage === null ? {} : { maxFailureRatePercentage }),
    action, actions, actionPrefix, outcome: outcomeValue as AuditOutcome | null, outcomes,
    status, statuses, statusClass, periodMs,
    ...(seriesBy === null ? {} : { seriesBy: seriesBy as AuditTrendSeriesDimension,
      seriesLimit: seriesLimitText === null ? 8 : Number(seriesLimitText) }),
    from, through: currentStart + periodMs - 1 };
}

function validEntry(value: unknown, nowMs: number, retentionMs: number): value is AuditEntry {
  if (!isRecord(value) || Object.keys(value).some(key => !['id', 'at', 'action', 'status', 'actor', 'outcome'].includes(key))) return false;
  if (!Number.isSafeInteger(value.id) || Number(value.id) < 1 || typeof value.at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.at)) return false;
  const at = Date.parse(value.at);
  if (!Number.isFinite(at) || at > nowMs || at <= nowMs - retentionMs || new Date(at).toISOString() !== value.at) return false;
  if (typeof value.action !== 'string' || !isAuditedAction(value.action) || value.actor !== 'admin') return false;
  if (!Number.isSafeInteger(value.status) || Number(value.status) < 100 || Number(value.status) > 599) return false;
  const expectedOutcome: AuditOutcome = Number(value.status) < 400 ? 'success' : Number(value.status) < 500 ? 'rejected' : 'failed';
  return value.outcome === expectedOutcome;
}

function cleanEntries(raw: unknown, nowMs: number, retentionMs: number): CleanEntries {
  const envelope = isRecord(raw) && Object.keys(raw).every(key => ['version', 'sequence', 'entries'].includes(key))
    ? raw : null;
  const values = envelope && envelope.version === 1 && Number.isSafeInteger(envelope.sequence) && Number(envelope.sequence) >= 0 &&
    Array.isArray(envelope.entries) ? envelope.entries : Array.isArray(raw) ? raw : null;
  if (!values) return { entries: [], malformed: true, truncated: false, tailGap: false, oldestIdAt: null, latestIdAt: null,
    sequenceGaps: [], sequenceGapCount: 0 };
  const sequence = envelope && values === envelope.entries ? Number(envelope.sequence) : null;
  const valid: AuditEntry[] = [];
  let malformed = false;
  const ids = new Set<number>();
  const candidates = values.slice(-AUDIT_MAX_ENTRIES);
  for (const value of candidates) {
    if (!validEntry(value, nowMs, retentionMs)) {
      malformed = true;
      continue;
    }
    if (ids.has(value.id)) {
      malformed = true;
      continue;
    }
    ids.add(value.id);
    valid.push({ ...value });
  }
  valid.sort((left, right) => left.id - right.id || Date.parse(left.at) - Date.parse(right.at));
  const entries = valid;
  const maximumId = entries.length ? entries[entries.length - 1].id : 0;
  const tailGap = sequence !== null && maximumId < sequence;
  const truncated = values.length >= AUDIT_MAX_ENTRIES || tailGap ||
    entries.length > 0 && entries[0].id > 1;
  const sequenceGaps: Array<{ from: number; through: number }> = [];
  let sequenceGapCount = entries.length ? Math.max(0, entries[0].id - 1) + (sequence === null ? 0 : Math.max(0, sequence - maximumId)) : sequence ?? 0;
  for (let index = 1; index < entries.length; index++) {
    const previous = entries[index - 1];
    const current = entries[index];
    const gap = current.id - previous.id - 1;
    if (gap <= 0) continue;
    sequenceGapCount += gap;
    const previousAt = Date.parse(previous.at), currentAt = Date.parse(current.at);
    sequenceGaps.push({ from: Math.min(previousAt, currentAt), through: Math.max(previousAt, currentAt) });
  }
  return { entries, malformed, truncated, tailGap, oldestIdAt: entries.length ? Date.parse(entries[0].at) : null,
    latestIdAt: entries.length ? Date.parse(entries[entries.length - 1].at) : null, sequenceGaps, sequenceGapCount };
}

function addCount(map: Map<string, number>, key: string): void;
function addCount(map: Map<number, number>, key: number): void;
function addCount(map: Map<string, number> | Map<number, number>, key: string | number): void {
  if (typeof key === 'string') {
    const stringMap = map as Map<string, number>;
    stringMap.set(key, (stringMap.get(key) ?? 0) + 1);
  } else {
    const numberMap = map as Map<number, number>;
    numberMap.set(key, (numberMap.get(key) ?? 0) + 1);
  }
}

function finishCounts(total: number, outcomes: { success: number; rejected: number; failed: number },
  statuses: Map<number, number>, actions: Map<string, number>): AuditTrendCounts {
  return { total, byOutcome: { ...outcomes },
    byStatus: [...statuses].sort(([left], [right]) => left - right).map(([key, count]) => ({ key: String(key), count })),
    byAction: [...actions].sort(([left], [right]) => left.localeCompare(right)).map(([key, count]) => ({ key, count })) };
}

function countEntries(entries: AuditEntry[]): AuditTrendCounts {
  const outcomes = emptyOutcome();
  const statuses = new Map<number, number>();
  const actions = new Map<string, number>();
  for (const entry of entries) {
    outcomes[entry.outcome]++;
    addCount(statuses, entry.status);
    addCount(actions, entry.action);
  }
  return finishCounts(entries.length, outcomes, statuses, actions);
}

function deltaDimensions(current: AuditTrendDimension[], previous: AuditTrendDimension[]): AuditTrendDimension[] {
  const values = new Map<string, number>();
  for (const row of current) values.set(row.key, (values.get(row.key) ?? 0) + row.count);
  for (const row of previous) values.set(row.key, (values.get(row.key) ?? 0) - row.count);
  return [...values].filter(([, count]) => count !== 0).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, count]) => ({ key, count }));
}

export function auditTrendDelta(current: AuditTrendCounts, previous: AuditTrendCounts): AuditTrendCounts {
  return { total: current.total - previous.total,
    byOutcome: { success: current.byOutcome.success - previous.byOutcome.success,
      rejected: current.byOutcome.rejected - previous.byOutcome.rejected,
      failed: current.byOutcome.failed - previous.byOutcome.failed },
    byStatus: deltaDimensions(current.byStatus, previous.byStatus), byAction: deltaDimensions(current.byAction, previous.byAction) };
}

function windowBuckets(window: TrendWindow, query: AuditTrendQuery, entries: AuditEntry[]): AuditTrendBucketRow[] {
  return Array.from({ length: query.periods }, (_, index) => {
    const from = window.from + index * query.periodMs;
    const through = from + query.periodMs - 1;
    const matching = entries.filter(entry => {
      const at = Date.parse(entry.at);
      return at >= from && at <= through;
    });
    return { period: periodKey(from, query.bucket), from: new Date(from).toISOString(), through: new Date(through).toISOString(),
      ...countEntries(matching) };
  });
}

function matchingEntries(entries: AuditEntry[], query: AuditTrendQuery): AuditEntry[] {
  return entries.filter(entry => (query.action === null || entry.action === query.action) &&
    (query.actions == null || query.actions.includes(entry.action)) &&
    (query.actionPrefix == null || entry.action.startsWith(query.actionPrefix)) &&
    (query.outcome === null || entry.outcome === query.outcome) &&
    (query.outcomes == null || query.outcomes.includes(entry.outcome)) &&
    (query.status === null || entry.status === query.status) &&
    (query.statuses == null || query.statuses.includes(entry.status)) &&
    (query.statusClass == null || `${Math.floor(entry.status / 100)}xx` === query.statusClass));
}

function reportCountInWindow(entries: AuditEntry[], window: TrendWindow): number {
  return entries.filter(entry => {
    const at = Date.parse(entry.at);
    return at >= window.from && at <= window.through;
  }).length;
}

function windowPartial(clean: CleanEntries, window: TrendWindow, nowMs: number, retentionMs: number): boolean {
  if (clean.malformed) return true;
  if (window.from <= nowMs - retentionMs) return true;
  if (clean.truncated && (clean.oldestIdAt === null || window.from <= clean.oldestIdAt)) return true;
  if (clean.tailGap && (clean.latestIdAt === null || window.through >= clean.latestIdAt)) return true;
  if (clean.sequenceGaps.some(gap => gap.from <= window.through && gap.through >= window.from)) return true;
  return false;
}

function windowDescriptor(window: TrendWindow, query: AuditTrendQuery) {
  return { bucket: query.bucket, periods: query.periods, from: new Date(window.from).toISOString(),
    through: new Date(window.through).toISOString(), timezone: 'UTC' as const };
}

function trendBreakdown(query: AuditTrendQuery, current: AuditTrendBucketRow[], previous: AuditTrendBucketRow[] | null,
  complete: boolean): AuditTrendBreakdown | null {
  if (query.seriesBy === undefined) return null;
  const dimensionCounts = (row: AuditTrendBucketRow): AuditTrendDimension[] => query.seriesBy === 'action'
    ? row.byAction : query.seriesBy === 'status' ? row.byStatus
      : OUTCOMES.map(key => ({ key, count: row.byOutcome[key] }));
  const counts = new Map<string, number>();
  for (const row of [...current, ...previous ?? []]) {
    for (const item of dimensionCounts(row)) {
      if (item.count > 0) counts.set(item.key, (counts.get(item.key) ?? 0) + item.count);
    }
  }
  const limit = query.seriesLimit ?? 8;
  const keys = [...counts].sort(([leftKey, leftCount], [rightKey, rightCount]) => rightCount - leftCount ||
    leftKey.localeCompare(rightKey)).slice(0, limit).map(([key]) => key);
  const count = (row: AuditTrendBucketRow, key: string) => dimensionCounts(row).find(item => item.key === key)?.count ?? 0;
  return { dimension: query.seriesBy, limit, omittedKeys: Math.max(0, counts.size - keys.length),
    series: keys.map(key => ({ key, periods: current.map((row, index) => {
      const previousRow = previous?.[index];
      const currentCount = count(row, key);
      const previousCount = previousRow ? count(previousRow, key) : null;
      return { period: row.period, previousPeriod: previousRow?.period ?? null, count: currentCount, previousCount,
        delta: complete && previousCount !== null ? currentCount - previousCount : null };
    }) })) };
}

function matchesPeriod(row: AuditTrendBucketRow, query: AuditTrendQuery): boolean {
  const minFailureRate = query.minFailureRatePercentage ?? null;
  const maxFailureRate = query.maxFailureRatePercentage ?? null;
  if ((minFailureRate !== null || maxFailureRate !== null) && row.total === 0) return false;
  const failedRateNumerator = row.byOutcome.failed * 100;
  return (query.minPeriodTotal === null || row.total >= query.minPeriodTotal) &&
    (query.maxPeriodTotal === null || row.total <= query.maxPeriodTotal) &&
    (minFailureRate === null || failedRateNumerator >= minFailureRate * row.total) &&
    (maxFailureRate === null || failedRateNumerator <= maxFailureRate * row.total);
}

export function auditTrendReport(raw: unknown, query: AuditTrendQuery, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS): AuditTrendReport {
  if (!validNow(nowMs) || !validNow(query.from) || !validNow(query.through) ||
      !Number.isSafeInteger(retentionMs) || retentionMs <= 0 ||
      query.from > query.through || query.periods < 1 || query.periodMs <= 0) invalid('审计趋势时间无效');
  if (query.compare !== null && query.compare !== 'previous' ||
      query.deltaDirection !== null && !['increase', 'decrease', 'unchanged'].includes(query.deltaDirection) ||
      query.minDelta !== null && (!Number.isSafeInteger(query.minDelta) || query.minDelta < 1 || query.minDelta > AUDIT_MAX_ENTRIES) ||
      query.minPeriodTotal !== null && (!Number.isSafeInteger(query.minPeriodTotal) || query.minPeriodTotal < 0 ||
        query.minPeriodTotal > AUDIT_MAX_ENTRIES) ||
      query.maxPeriodTotal !== null && (!Number.isSafeInteger(query.maxPeriodTotal) || query.maxPeriodTotal < 0 ||
        query.maxPeriodTotal > AUDIT_MAX_ENTRIES) ||
      query.minFailureRatePercentage !== undefined && query.minFailureRatePercentage !== null &&
        (!Number.isSafeInteger(query.minFailureRatePercentage) || query.minFailureRatePercentage < 0 ||
          query.minFailureRatePercentage > 100) ||
      query.maxFailureRatePercentage !== undefined && query.maxFailureRatePercentage !== null &&
        (!Number.isSafeInteger(query.maxFailureRatePercentage) || query.maxFailureRatePercentage < 0 ||
          query.maxFailureRatePercentage > 100) ||
      query.minPeriodTotal !== null && query.maxPeriodTotal !== null && query.minPeriodTotal > query.maxPeriodTotal ||
      (query.minFailureRatePercentage ?? null) !== null && (query.maxFailureRatePercentage ?? null) !== null &&
        query.minFailureRatePercentage! > query.maxFailureRatePercentage! ||
      query.compare !== 'previous' && (query.deltaDirection !== null || query.minDelta !== null) ||
      query.minDelta !== null && (query.deltaDirection === null || query.deltaDirection === 'unchanged')) {
    invalid('审计趋势比较筛选无效');
  }
  if (query.seriesBy !== undefined && !['action', 'outcome', 'status'].includes(query.seriesBy) ||
      query.seriesLimit !== undefined && (query.seriesBy === undefined || !Number.isSafeInteger(query.seriesLimit) ||
        query.seriesLimit < 1 || query.seriesLimit > MAX_TREND_SERIES)) invalid('审计趋势分解参数无效');
  const clean = cleanEntries(raw, nowMs, retentionMs);
  const selected = matchingEntries(clean.entries, query);
  const currentWindow = { from: query.from, through: query.through };
  const allCurrentSeries = windowBuckets(currentWindow, query, selected);
  const currentSeries = allCurrentSeries.filter(row => matchesPeriod(row, query));
  const minFailureRatePercentage = query.minFailureRatePercentage ?? null;
  const maxFailureRatePercentage = query.maxFailureRatePercentage ?? null;
  const periodFilter = query.minPeriodTotal === null && query.maxPeriodTotal === null &&
    minFailureRatePercentage === null && maxFailureRatePercentage === null ? null : {
    minTotal: query.minPeriodTotal, maxTotal: query.maxPeriodTotal,
    ...(minFailureRatePercentage === null && maxFailureRatePercentage === null ? {} : {
      minFailureRatePercentage, maxFailureRatePercentage,
    }),
    matchedPeriods: currentSeries.length, availablePeriods: allCurrentSeries.length };
  const currentPartial = windowPartial(clean, currentWindow, nowMs, retentionMs);
  const sampleFrom = clean.oldestIdAt === null ? null : new Date(clean.oldestIdAt).toISOString();
  const sampleThrough = clean.latestIdAt === null ? null : new Date(clean.latestIdAt).toISOString();
  const report = {
    version: 1 as const,
    scope: 'retained_admin_audit_trend' as const,
    generatedAt: new Date(nowMs).toISOString(),
    window: windowDescriptor(currentWindow, query),
    filters: { action: query.action ?? null, actionPrefix: query.actionPrefix ?? null, outcome: query.outcome ?? null,
      status: query.status ?? null, statusClass: query.statusClass ?? null,
      ...(minFailureRatePercentage === null ? {} : { minFailureRatePercentage }),
      ...(maxFailureRatePercentage === null ? {} : { maxFailureRatePercentage }),
      ...(query.actions == null ? {} : { actions: [...query.actions] }),
      ...(query.outcomes == null ? {} : { outcomes: [...query.outcomes] }),
      ...(query.statuses == null ? {} : { statuses: [...query.statuses] }) },
    partial: currentPartial,
    series: currentSeries,
    periodFilter,
    totals: countEntries(selected.filter(entry => { const at = Date.parse(entry.at); return at >= currentWindow.from && at <= currentWindow.through; })),
    coverage: { retainedEntries: clean.entries.length, matchedEntries: reportCountInWindow(selected, currentWindow), malformed: clean.malformed,
      truncated: clean.truncated, sequenceGapCount: clean.sequenceGapCount, sampleFrom, sampleThrough,
      sampleSpanMs: clean.oldestIdAt !== null && clean.latestIdAt !== null ? clean.latestIdAt - clean.oldestIdAt : null,
      retentionDays: retentionMs / DAY_MS, maxEntries: AUDIT_MAX_ENTRIES },
    limits: { maxHourlyPeriods: MAX_HOURLY_PERIODS, maxDailyPeriods: MAX_DAILY_PERIODS, maxWeeklyPeriods: MAX_WEEKLY_PERIODS },
  };
  if (query.compare !== 'previous') return { ...report, comparison: null,
    breakdown: trendBreakdown(query, currentSeries, null, !currentPartial) };
  const previousWindow = { from: query.from - query.periods * query.periodMs, through: query.from - 1 };
  const previousSeries = windowBuckets(previousWindow, query, selected);
  const previousPartial = windowPartial(clean, previousWindow, nowMs, retentionMs);
  const currentTotals = report.totals;
  const previousTotals = countEntries(selected.filter(entry => { const at = Date.parse(entry.at); return at >= previousWindow.from && at <= previousWindow.through; }));
  const complete = !currentPartial && !previousPartial;
  const aligned: AuditTrendComparisonSeriesRow[] = allCurrentSeries.map((current, index) => {
    const previous = previousSeries[index];
    return { period: current.period, previousPeriod: previous.period, current, previous, delta: complete ? auditTrendDelta(current, previous) : null };
  });
  const periodFiltered = aligned.filter(row => matchesPeriod(row.current, query));
  const filterRequested = query.deltaDirection !== null;
  const filteredSeries = !filterRequested || !complete ? periodFiltered : periodFiltered.filter(row => {
    const delta = row.delta!.total;
    if (query.deltaDirection === 'increase') return delta >= (query.minDelta ?? 1);
    if (query.deltaDirection === 'decrease') return delta <= -(query.minDelta ?? 1);
    return delta === 0;
  });
  const seriesFilter = filterRequested ? { deltaDirection: query.deltaDirection!, minDelta: query.minDelta,
    applied: complete, matchedPeriods: filteredSeries.length, availablePeriods: periodFiltered.length } : undefined;
  const breakdownCurrent = filteredSeries.map(row => row.current);
  const breakdownPrevious = filteredSeries.map(row => row.previous);
  return { ...report, breakdown: trendBreakdown(query, breakdownCurrent, breakdownPrevious, complete),
    comparison: { direction: 'current_minus_previous', window: windowDescriptor(previousWindow, query),
    partial: { current: currentPartial, previous: previousPartial, either: !complete },
    current: currentTotals, previous: previousTotals,
    delta: complete ? auditTrendDelta(currentTotals, previousTotals) : null, ...(seriesFilter === undefined ? {} : { seriesFilter }),
    series: filteredSeries } };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function auditTrendDownload(raw: unknown, query: AuditTrendQuery, format: 'json' | 'ndjson' | 'csv', nowMs = Date.now(),
  retentionMs = AUDIT_RETENTION_MS) {
  const report = auditTrendReport(raw, query, nowMs, retentionMs);
  const base = 'subhub-audit-trends';
  if (format === 'json') return { format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8', text: JSON.stringify(report) };
  if (format === 'ndjson') {
    const rows = (report.comparison?.series ?? report.series).map(row => JSON.stringify({ type: 'period', ...row }));
    const dimensionRows = report.breakdown?.series.flatMap(series => series.periods.map(row => JSON.stringify({
      type: 'dimension_period', dimension: report.breakdown!.dimension, key: series.key, ...row }))) ?? [];
    return { format, filename: `${base}.ndjson`, contentType: 'application/x-ndjson; charset=utf-8',
      text: [JSON.stringify({ type: 'metadata', ...report, series: undefined,
        breakdown: report.breakdown ? { ...report.breakdown, series: undefined } : null,
        comparison: report.comparison ? { ...report.comparison, series: undefined } : null }), ...rows, ...dimensionRows].join('\n') + '\n' };
  }
  const rows: string[] = [];
  const columns = ['record_type', 'generated_at', 'period', 'previous_period', 'from', 'through', 'total', 'success', 'rejected', 'failed',
    'by_status', 'by_action', 'previous_total', 'previous_success', 'previous_rejected', 'previous_failed',
    'previous_by_status', 'previous_by_action', 'delta', 'filters', 'partial', 'coverage', 'version', 'scope', 'bucket',
    'periods', 'timezone', 'previous_from', 'previous_through', 'limits', 'dimension', 'dimension_key', 'breakdown',
    'comparison_series_filter', 'period_filter'];
  rows.push(columns.map(csvCell).join(','));
  const previous = report.comparison?.previous ?? null;
  const previousWindow = report.comparison?.window ?? null;
  rows.push(['metadata', report.generatedAt, null, null, report.window.from, report.window.through,
    report.totals.total, report.totals.byOutcome.success, report.totals.byOutcome.rejected, report.totals.byOutcome.failed,
    report.totals.byStatus, report.totals.byAction, previous?.total ?? null, previous?.byOutcome.success ?? null,
    previous?.byOutcome.rejected ?? null, previous?.byOutcome.failed ?? null, previous?.byStatus ?? null,
    previous?.byAction ?? null, report.comparison?.delta ?? null, report.filters,
    report.comparison?.partial.either ?? report.partial, report.coverage, report.version, report.scope,
    report.window.bucket, report.window.periods, report.window.timezone, previousWindow?.from ?? null,
    previousWindow?.through ?? null, report.limits, report.breakdown?.dimension ?? null, null,
    report.breakdown ? { ...report.breakdown, series: undefined } : null, report.comparison?.seriesFilter ?? null,
    report.periodFilter].map(csvCell).join(','));
  const series = report.comparison?.series ?? report.series.map(row => ({ period: row.period, previousPeriod: null, current: row, previous: null, delta: null }));
  for (const row of series) {
    const current = row.current;
    const previousRow = row.previous;
    rows.push(['period', null, row.period, row.previousPeriod, current.from, current.through, current.total,
      current.byOutcome.success, current.byOutcome.rejected, current.byOutcome.failed, current.byStatus, current.byAction,
      previousRow?.total ?? null, previousRow?.byOutcome.success ?? null, previousRow?.byOutcome.rejected ?? null,
      previousRow?.byOutcome.failed ?? null, previousRow?.byStatus ?? null, previousRow?.byAction ?? null, row.delta,
      null, report.comparison?.partial.either ?? report.partial, null, null, null, null, null, null, null, null, null,
      null, null, null, null, null].map(csvCell).join(','));
  }
  for (const series of report.breakdown?.series ?? []) {
    for (const period of series.periods) {
      const values: unknown[] = Array(columns.length).fill(null);
      values[0] = 'dimension_period'; values[2] = period.period; values[3] = period.previousPeriod;
      values[6] = period.count; values[12] = period.previousCount; values[18] = period.delta;
      values[20] = report.comparison?.partial.either ?? report.partial;
      values[30] = report.breakdown!.dimension; values[31] = series.key;
      rows.push(values.map(csvCell).join(','));
    }
  }
  return { format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text: '\uFEFF' + rows.join('\r\n') + '\r\n' };
}
