import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction } from './audit-log';
import { auditTrendReport, parseAuditTrendQuery, type AuditTrendBucketRow, type AuditTrendCounts } from './audit-trends';
import { auditTrendProfileQueryParams, evaluateAuditTrendProfileDailyTrend, readAuditTrendProfiles,
  type AuditTrendProfile, type AuditTrendProfileDailyTrend, type AuditTrendProfileOutcome,
  type AuditTrendProfileTrendEvaluation } from './audit-trend-profiles';
import { PublicError } from './util';

const PROFILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const COMPARISON_DAYS = 7;
const FORMATS = ['json', 'ndjson', 'csv'] as const;
const VIEWS = ['full', 'summary', 'periods'] as const;
export type AuditTrendProfileComparisonMetric = AuditTrendProfileOutcome | 'total';
export type AuditTrendProfileComparisonGroupBy = 'outcome' | 'status' | 'action';
export type AuditTrendProfileComparisonGroupMetric = 'count' | 'rate';
export type AuditTrendProfileComparisonView = typeof VIEWS[number];

export interface AuditTrendProfileComparisonQuery {
  leftId?: string;
  rightId?: string;
  comparisonId?: string;
  days: number;
  fromDay?: string;
  throughDay?: string;
  metric: AuditTrendProfileComparisonMetric;
  groupBy?: AuditTrendProfileComparisonGroupBy | null;
  groupMetric?: AuditTrendProfileComparisonGroupMetric;
  groupKeys?: string[] | null;
  minGroupCount?: number | null;
  thresholdPercentagePoints: number;
  format: typeof FORMATS[number];
  view?: AuditTrendProfileComparisonView;
}

interface ComparisonSide {
  profile: { id: string; name: string; revision: number;
    filters: Omit<AuditTrendProfile['query'], 'bucket' | 'periods' | 'compare' | 'deltaDirection' | 'minDelta' | 'seriesBy' | 'seriesLimit'> };
  totals: AuditTrendCounts;
  trendEvaluation: AuditTrendProfileTrendEvaluation | null;
  coverage: { partial: boolean; incompleteDays: number; sampleDays: number };
}

interface ComparisonPeriod {
  period: string;
  from: string;
  through: string;
  partial: { left: boolean; right: boolean; either: boolean };
  left: { total: number; metricCount: number; ratePercentage: number | null };
  right: { total: number; metricCount: number; ratePercentage: number | null };
  deltaCount: number | null;
  deltaPercentagePoints: number | null;
  groups: ComparisonGroup[] | null;
  comparable: boolean;
  reason: 'incomplete_both' | 'incomplete_left' | 'incomplete_right' | 'no_samples_both' | 'no_samples_left' | 'no_samples_right' | null;
}

type ComparisonGroup = { key: string; leftCount: number; rightCount: number; deltaCount: number | null;
  leftRatePercentage?: number | null; rightRatePercentage?: number | null; deltaPercentagePoints?: number | null };

type ProfileDifferenceField = keyof AuditTrendProfile['query'];
type ProfileDifferenceCategory = 'window' | 'action' | 'outcome' | 'status' | 'comparison' | 'breakdown';
type ProfileDifference = { field: ProfileDifferenceField; category: ProfileDifferenceCategory;
  appliedDuringComparison: boolean; relation: 'left_only' | 'right_only' | 'changed' | 'set_membership';
  leftValue: unknown; rightValue: unknown; leftOnly?: unknown[]; rightOnly?: unknown[]; shared?: unknown[] };

const PROFILE_DIFFERENCE_FIELDS: Array<{ field: ProfileDifferenceField; category: ProfileDifferenceCategory;
  appliedDuringComparison: boolean }> = [
  { field: 'bucket', category: 'window', appliedDuringComparison: false },
  { field: 'periods', category: 'window', appliedDuringComparison: false },
  { field: 'action', category: 'action', appliedDuringComparison: true },
  { field: 'actions', category: 'action', appliedDuringComparison: true },
  { field: 'actionPrefix', category: 'action', appliedDuringComparison: true },
  { field: 'outcome', category: 'outcome', appliedDuringComparison: true },
  { field: 'outcomes', category: 'outcome', appliedDuringComparison: true },
  { field: 'status', category: 'status', appliedDuringComparison: true },
  { field: 'statuses', category: 'status', appliedDuringComparison: true },
  { field: 'statusClass', category: 'status', appliedDuringComparison: true },
  { field: 'compare', category: 'comparison', appliedDuringComparison: false },
  { field: 'deltaDirection', category: 'comparison', appliedDuringComparison: false },
  { field: 'minDelta', category: 'comparison', appliedDuringComparison: false },
  { field: 'seriesBy', category: 'breakdown', appliedDuringComparison: false },
  { field: 'seriesLimit', category: 'breakdown', appliedDuringComparison: false },
];

export interface AuditTrendProfileComparisonReport {
  version: 1;
  scope: 'retained_audit_trend_profile_comparison';
  generatedAt: string;
  direction: 'left_minus_right';
  metric: AuditTrendProfileComparisonMetric;
  groupBy: AuditTrendProfileComparisonGroupBy | null;
  groupMetric: AuditTrendProfileComparisonGroupMetric;
  groupFilter: { keys: string[] | null; minCount: number | null } | null;
  thresholdPercentagePoints: number;
  window: { bucket: 'day'; days: number; from: string; through: string; timezone: 'UTC' };
  stateRevision: number;
  partial: boolean;
  sides: { left: ComparisonSide; right: ComparisonSide };
  profileDiff: { identical: boolean; differences: ProfileDifference[] };
  summary: { comparableDays: number; incomparableDays: number; deltaCount: number | null;
    deltaPercentagePoints: number | null; reason: ComparisonPeriod['reason'] };
  windowGroups: ComparisonGroup[] | null;
  series: ComparisonPeriod[];
}

function invalid(message = '审计趋势档案比较参数无效'): never {
  throw new PublicError(message);
}

function utcDayTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isSafeInteger(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

export function parseAuditTrendProfileComparisonQuery(params: URLSearchParams): AuditTrendProfileComparisonQuery {
  const allowed = new Set(['leftId', 'rightId', 'comparisonId', 'days', 'fromDay', 'throughDay', 'metric', 'groupBy',
    'groupMetric', 'groupKeys', 'minGroupCount', 'thresholdPercentagePoints', 'format', 'view']);
  params.forEach((_value, key) => {
    if (!allowed.delete(key)) invalid();
  });
  const leftValues = params.getAll('leftId');
  const rightValues = params.getAll('rightId');
  const comparisonIdValues = params.getAll('comparisonId');
  const comparisonId = comparisonIdValues[0];
  let leftId: string | undefined;
  let rightId: string | undefined;
  const savedComparison = comparisonIdValues.length === 1 && leftValues.length === 0 && rightValues.length === 0 &&
    comparisonId !== undefined && PROFILE_ID.test(comparisonId);
  const directComparison = comparisonIdValues.length === 0 && leftValues.length === 1 && rightValues.length === 1;
  if (directComparison) {
    leftId = leftValues[0];
    rightId = rightValues[0];
    if (!PROFILE_ID.test(leftId) || !PROFILE_ID.test(rightId) || leftId === rightId) invalid('比较档案编号无效');
  } else if (!savedComparison) invalid('必须提供已保存的比较编号或两个不同档案编号');
  const daysText = params.get('days') ?? '7';
  if (!/^[1-7]$/.test(daysText)) invalid('比较窗口无效');
  const metricValue = params.get('metric') ?? 'failed';
  if (!['success', 'rejected', 'failed', 'total'].includes(metricValue)) invalid('趋势指标无效');
  const groupByValue = params.get('groupBy');
  if (groupByValue !== null && !['outcome', 'status', 'action'].includes(groupByValue)) invalid('比较统计维度无效');
  const groupMetricValue = params.get('groupMetric') ?? 'count';
  if (groupMetricValue !== 'count' && groupMetricValue !== 'rate' || groupMetricValue === 'rate' && groupByValue === null) {
    invalid('比较分组指标无效');
  }
  const groupKeysText = params.get('groupKeys');
  const groupKeys = groupKeysText === null ? null : groupKeysText.split(',');
  const minGroupCountText = params.get('minGroupCount');
  const minGroupCount = minGroupCountText === null ? null : /^(?:[1-9]\d{0,2})$/.test(minGroupCountText)
    ? Number(minGroupCountText) : null;
  const validGroupKey = (key: string) => groupByValue === 'outcome' ? ['success', 'rejected', 'failed'].includes(key) :
    groupByValue === 'status' ? /^[1-5]\d\d$/.test(key) : groupByValue === 'action' && isAuditedAction(key);
  if (groupKeys !== null && (groupByValue === null || groupKeys.length < 1 || groupKeys.length > 24 ||
      groupKeys.some(key => !validGroupKey(key)) || new Set(groupKeys).size !== groupKeys.length) ||
      minGroupCountText !== null && (minGroupCount === null || minGroupCount > AUDIT_MAX_ENTRIES) ||
      groupByValue === null && minGroupCountText !== null) invalid('比较分组筛选无效');
  const thresholdText = params.get('thresholdPercentagePoints') ?? '0';
  if (!/^(?:0|[1-9]\d{0,2})$/.test(thresholdText) || Number(thresholdText) > 100) invalid('趋势阈值无效');
  const formatValue = params.get('format') ?? 'json';
  if (!FORMATS.includes(formatValue as typeof FORMATS[number])) invalid('比较导出格式无效');
  const viewValue = params.get('view') ?? 'full';
  if (!VIEWS.includes(viewValue as AuditTrendProfileComparisonView)) invalid('比较导出视图无效');
  const fromDay = params.get('fromDay');
  const throughDay = params.get('throughDay');
  if ((fromDay === null) !== (throughDay === null)) invalid('比较日期范围无效');
  if (fromDay !== null && throughDay !== null &&
      (utcDayTimestamp(fromDay) === null || utcDayTimestamp(throughDay) === null || fromDay > throughDay)) {
    invalid('比较日期范围无效');
  }
  return { ...(leftId === undefined ? { comparisonId } : { leftId, rightId }), days: Number(daysText), metric: metricValue as AuditTrendProfileComparisonMetric,
    groupBy: groupByValue as AuditTrendProfileComparisonGroupBy | null,
    groupMetric: groupMetricValue as AuditTrendProfileComparisonGroupMetric, groupKeys,
    minGroupCount,
    ...(fromDay === null ? {} : { fromDay, throughDay: throughDay! }),
    thresholdPercentagePoints: Number(thresholdText), format: formatValue as typeof FORMATS[number],
    view: viewValue as AuditTrendProfileComparisonView };
}

function comparisonQuery(profile: AuditTrendProfile, days: number, nowMs: number) {
  const params = auditTrendProfileQueryParams(profile);
  params.set('bucket', 'day');
  params.set('periods', String(days));
  params.delete('compare');
  params.delete('deltaDirection');
  params.delete('minDelta');
  params.delete('seriesBy');
  params.delete('seriesLimit');
  return parseAuditTrendQuery(params, nowMs);
}

function metricCount(row: AuditTrendBucketRow, metric: AuditTrendProfileComparisonMetric): number {
  return metric === 'total' ? row.total : row.byOutcome[metric];
}

function comparisonGroups(left: Pick<AuditTrendCounts, 'total' | 'byOutcome' | 'byStatus' | 'byAction'>,
  right: Pick<AuditTrendCounts, 'total' | 'byOutcome' | 'byStatus' | 'byAction'>,
  groupBy: AuditTrendProfileComparisonGroupBy | null, comparable: boolean, groupKeys: string[] | null,
  minGroupCount: number | null, groupMetric: AuditTrendProfileComparisonGroupMetric): ComparisonGroup[] | null {
  if (groupBy === null) return null;
  const counts = (row: Pick<AuditTrendCounts, 'total' | 'byOutcome' | 'byStatus' | 'byAction'>) => {
    if (groupBy === 'outcome') return Object.entries(row.byOutcome);
    const dimensions = groupBy === 'status' ? row.byStatus : row.byAction;
    return dimensions.map(item => [item.key, item.count] as [string, number]);
  };
  const leftCounts = new Map(counts(left));
  const rightCounts = new Map(counts(right));
  const keys = [...new Set([...leftCounts.keys(), ...rightCounts.keys()])].sort((first, second) =>
    groupBy === 'status' ? Number(first) - Number(second) : first.localeCompare(second));
  return keys.filter(key => groupKeys === null || groupKeys.includes(key)).map(key => {
    const leftCount = leftCounts.get(key) ?? 0;
    const rightCount = rightCounts.get(key) ?? 0;
    if (groupMetric === 'count') return { key, leftCount, rightCount, deltaCount: comparable ? leftCount - rightCount : null };
    const leftRatePercentage = ratePercentage(leftCount, left.total);
    const rightRatePercentage = ratePercentage(rightCount, right.total);
    const ratesComparable = comparable && leftRatePercentage !== null && rightRatePercentage !== null;
    return { key, leftCount, rightCount, leftRatePercentage, rightRatePercentage,
      deltaCount: null,
      deltaPercentagePoints: ratesComparable
        ? roundedPercentagePoints((leftCount * right.total - rightCount * left.total) * 100 / (left.total * right.total)) : null };
  }).filter(group => minGroupCount === null || group.leftCount + group.rightCount >= minGroupCount);
}

function isValidComparisonGroupKey(value: unknown, groupBy: AuditTrendProfileComparisonGroupBy | null): boolean {
  if (typeof value !== 'string') return false;
  if (groupBy === 'outcome') return ['success', 'rejected', 'failed'].includes(value);
  if (groupBy === 'status') return /^[1-5]\d\d$/.test(value);
  return groupBy === 'action' && isAuditedAction(value);
}

function ratePercentage(count: number, total: number): number | null {
  return total > 0 ? Math.round(count * 10_000 / total) / 100 : null;
}

function roundedPercentagePoints(value: number): number {
  return Math.round(value * 100) / 100;
}

function profileDefinitionDiff(left: AuditTrendProfile, right: AuditTrendProfile) {
  const differences: ProfileDifference[] = [];
  for (const field of PROFILE_DIFFERENCE_FIELDS) {
    const leftValue = left.query[field.field] ?? null;
    const rightValue = right.query[field.field] ?? null;
    if (JSON.stringify(leftValue) === JSON.stringify(rightValue)) continue;
    if (leftValue === null) {
      differences.push({ ...field, relation: 'right_only', leftValue, rightValue });
    } else if (rightValue === null) {
      differences.push({ ...field, relation: 'left_only', leftValue, rightValue });
    } else if (Array.isArray(leftValue) && Array.isArray(rightValue)) {
      const leftItems: unknown[] = leftValue;
      const rightItems: unknown[] = rightValue;
      const leftSet = new Set<unknown>(leftItems);
      const rightSet = new Set<unknown>(rightItems);
      differences.push({ ...field, relation: 'set_membership', leftValue, rightValue,
        leftOnly: leftItems.filter(value => !rightSet.has(value)),
        rightOnly: rightItems.filter(value => !leftSet.has(value)),
        shared: leftItems.filter(value => rightSet.has(value)) });
    } else {
      differences.push({ ...field, relation: 'changed', leftValue, rightValue });
    }
  }
  return { identical: differences.length === 0, differences };
}

function summarizeCounts(rows: Array<AuditTrendBucketRow & { partial: boolean }>): AuditTrendCounts {
  const counts: AuditTrendCounts = { total: 0, byOutcome: { success: 0, rejected: 0, failed: 0 }, byStatus: [], byAction: [] };
  const statuses = new Map<string, number>();
  const actions = new Map<string, number>();
  for (const row of rows) {
    counts.total += row.total;
    counts.byOutcome.success += row.byOutcome.success;
    counts.byOutcome.rejected += row.byOutcome.rejected;
    counts.byOutcome.failed += row.byOutcome.failed;
    for (const item of row.byStatus) statuses.set(item.key, (statuses.get(item.key) ?? 0) + item.count);
    for (const item of row.byAction) actions.set(item.key, (actions.get(item.key) ?? 0) + item.count);
  }
  counts.byStatus = [...statuses].sort(([left], [right]) => Number(left) - Number(right)).map(([key, count]) => ({ key, count }));
  counts.byAction = [...actions].sort(([left], [right]) => left.localeCompare(right)).map(([key, count]) => ({ key, count }));
  return counts;
}

function dailyTrend(rows: Array<AuditTrendBucketRow & { partial: boolean }>,
  coverage: AuditTrendProfileDailyTrend['coverage']): AuditTrendProfileDailyTrend {
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) invalid('比较窗口无效');
  const totals = summarizeCounts(rows);
  return { window: { bucket: 'day', periods: rows.length, from: first.from, through: last.through, timezone: 'UTC' },
    series: rows, totals, partial: rows.some(row => row.partial), coverage: { ...coverage, matchedEntries: totals.total } };
}

function comparePeriodReason(leftPartial: boolean, rightPartial: boolean, leftTotal: number, rightTotal: number,
  metric: AuditTrendProfileComparisonMetric): ComparisonPeriod['reason'] {
  if (leftPartial && rightPartial) return 'incomplete_both';
  if (leftPartial) return 'incomplete_left';
  if (rightPartial) return 'incomplete_right';
  if (metric !== 'total') {
    if (leftTotal === 0 && rightTotal === 0) return 'no_samples_both';
    if (leftTotal === 0) return 'no_samples_left';
    if (rightTotal === 0) return 'no_samples_right';
  }
  return null;
}

function buildSide(profile: AuditTrendProfile, rows: Array<AuditTrendBucketRow & { partial: boolean }>,
  coverage: AuditTrendProfileDailyTrend['coverage'], metric: AuditTrendProfileComparisonMetric,
  thresholdPercentagePoints: number): ComparisonSide {
  const trend = dailyTrend(rows, coverage);
  const { bucket: storedBucket, periods: storedPeriods, compare: storedCompare, deltaDirection: storedDirection,
    minDelta: storedMinimumDelta, seriesBy: storedSeriesBy, seriesLimit: storedSeriesLimit, ...filters } = structuredClone(profile.query);
  return { profile: { id: profile.id, name: profile.name, revision: profile.revision, filters },
    totals: trend.totals,
    trendEvaluation: metric === 'total' ? null : evaluateAuditTrendProfileDailyTrend(trend, thresholdPercentagePoints, metric),
    coverage: { partial: trend.partial, incompleteDays: rows.filter(row => row.partial).length,
      sampleDays: rows.filter(row => row.total > 0).length } };
}

export function auditTrendProfileComparison(
  profileInput: unknown,
  auditInput: unknown,
  query: AuditTrendProfileComparisonQuery,
  nowMs = Date.now(),
  retentionMs = AUDIT_RETENTION_MS,
): AuditTrendProfileComparisonReport {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 ||
      !Number.isSafeInteger(retentionMs) || retentionMs <= 0 ||
      !Number.isSafeInteger(query.days) || query.days < 1 || query.days > 7 ||
      (query.fromDay === undefined) !== (query.throughDay === undefined) ||
      query.fromDay !== undefined && query.throughDay !== undefined &&
        (utcDayTimestamp(query.fromDay) === null || utcDayTimestamp(query.throughDay) === null ||
        query.fromDay > query.throughDay) ||
      typeof query.leftId !== 'string' || typeof query.rightId !== 'string' ||
      !PROFILE_ID.test(query.leftId) || !PROFILE_ID.test(query.rightId) || query.leftId === query.rightId ||
      !['success', 'rejected', 'failed', 'total'].includes(query.metric) ||
      query.groupBy !== undefined && query.groupBy !== null && !['outcome', 'status', 'action'].includes(query.groupBy) ||
      query.groupMetric !== undefined && query.groupMetric !== 'count' && query.groupMetric !== 'rate' ||
      query.groupMetric === 'rate' && (query.groupBy === undefined || query.groupBy === null) ||
      query.groupKeys !== undefined && query.groupKeys !== null && (!Array.isArray(query.groupKeys) || query.groupKeys.length < 1 ||
        query.groupKeys.length > 24 || query.groupKeys.some(key => !isValidComparisonGroupKey(key, query.groupBy ?? null)) ||
        new Set(query.groupKeys).size !== query.groupKeys.length) ||
      query.groupKeys !== undefined && query.groupKeys !== null && (query.groupBy === undefined || query.groupBy === null) ||
      query.minGroupCount !== undefined && query.minGroupCount !== null && (!Number.isSafeInteger(query.minGroupCount) ||
        query.minGroupCount < 1 || query.minGroupCount > AUDIT_MAX_ENTRIES || query.groupBy === undefined || query.groupBy === null) ||
      !Number.isSafeInteger(query.thresholdPercentagePoints) || query.view !== undefined && !VIEWS.includes(query.view) ||
      query.thresholdPercentagePoints < 0 || query.thresholdPercentagePoints > 100 || !FORMATS.includes(query.format)) invalid();
  const stored = readAuditTrendProfiles(profileInput, nowMs);
  if (stored.degraded) throw new PublicError('审计趋势档案存储损坏，拒绝比较');
  const leftProfile = stored.state.profiles.find(profile => profile.id === query.leftId);
  const rightProfile = stored.state.profiles.find(profile => profile.id === query.rightId);
  if (!leftProfile || !rightProfile) throw new PublicError('审计趋势档案比较编号不存在');

  const leftQuery = comparisonQuery(leftProfile, query.days, nowMs);
  const rightQuery = comparisonQuery(rightProfile, query.days, nowMs);
  const leftReport = auditTrendReport(auditInput, leftQuery, nowMs, retentionMs);
  const rightReport = auditTrendReport(auditInput, rightQuery, nowMs, retentionMs);
  const fromDay = query.fromDay ?? leftReport.window.from.slice(0, 10);
  const throughDay = query.throughDay ?? leftReport.window.through.slice(0, 10);
  if (fromDay < leftReport.window.from.slice(0, 10) || throughDay > leftReport.window.through.slice(0, 10)) {
    invalid('比较日期范围超出近期窗口');
  }
  const selectedLeftRows = leftReport.series.filter(row => row.period >= fromDay && row.period <= throughDay);
  const selectedRightRows = rightReport.series.filter(row => row.period >= fromDay && row.period <= throughDay);
  if (selectedLeftRows.length === 0 || selectedLeftRows.length !== selectedRightRows.length) invalid('比较日期范围无效');
  const series = selectedLeftRows.map((left, index): ComparisonPeriod => {
    const right = selectedRightRows[index];
    const from = Date.parse(left.from);
    const through = Date.parse(left.through);
    const singleDay = (base: typeof leftQuery) => auditTrendReport(auditInput,
      { ...base, periods: 1, from, through }, nowMs, retentionMs);
    const leftPartial = singleDay(leftQuery).partial;
    const rightPartial = singleDay(rightQuery).partial;
    const reason = comparePeriodReason(leftPartial, rightPartial, left.total, right.total, query.metric);
    const leftMetric = metricCount(left, query.metric);
    const rightMetric = metricCount(right, query.metric);
    const leftRate = query.metric === 'total' ? null : ratePercentage(leftMetric, left.total);
    const rightRate = query.metric === 'total' ? null : ratePercentage(rightMetric, right.total);
    return { period: left.period, from: left.from, through: left.through,
      partial: { left: leftPartial, right: rightPartial, either: leftPartial || rightPartial },
      left: { total: left.total, metricCount: leftMetric, ratePercentage: leftRate },
      right: { total: right.total, metricCount: rightMetric, ratePercentage: rightRate },
      deltaCount: reason === null ? leftMetric - rightMetric : null,
      deltaPercentagePoints: reason === null && leftRate !== null && rightRate !== null
        ? roundedPercentagePoints(leftRate - rightRate) : null,
      groups: comparisonGroups(left, right, query.groupBy ?? null, reason === null, query.groupKeys ?? null,
        query.minGroupCount ?? null, query.groupMetric ?? 'count'),
      comparable: reason === null, reason };
  });
  const leftRows = selectedLeftRows.map(row => ({ ...row,
    partial: auditTrendReport(auditInput, { ...leftQuery, periods: 1, from: Date.parse(row.from), through: Date.parse(row.through) },
      nowMs, retentionMs).partial }));
  const rightRows = selectedRightRows.map(row => ({ ...row,
    partial: auditTrendReport(auditInput, { ...rightQuery, periods: 1, from: Date.parse(row.from), through: Date.parse(row.through) },
      nowMs, retentionMs).partial }));
  const left = buildSide(leftProfile, leftRows, leftReport.coverage, query.metric, query.thresholdPercentagePoints);
  const right = buildSide(rightProfile, rightRows, rightReport.coverage, query.metric, query.thresholdPercentagePoints);
  const comparable = series.filter(row => row.comparable);
  const leftMetric = query.metric === 'total' ? left.totals.total : left.totals.byOutcome[query.metric];
  const rightMetric = query.metric === 'total' ? right.totals.total : right.totals.byOutcome[query.metric];
  const overallReason = comparePeriodReason(left.coverage.partial, right.coverage.partial,
    left.totals.total, right.totals.total, query.metric);
  const leftRate = query.metric === 'total' ? null : ratePercentage(leftMetric, left.totals.total);
  const rightRate = query.metric === 'total' ? null : ratePercentage(rightMetric, right.totals.total);
  const window = { ...leftReport.window, periods: selectedLeftRows.length,
    from: selectedLeftRows[0].from, through: selectedLeftRows.at(-1)!.through };
  const summaryGroups = comparisonGroups(left.totals, right.totals, query.groupBy ?? null,
    overallReason === null, query.groupKeys ?? null, query.minGroupCount ?? null, query.groupMetric ?? 'count');
  return { version: 1, scope: 'retained_audit_trend_profile_comparison', generatedAt: new Date(nowMs).toISOString(),
    direction: 'left_minus_right', metric: query.metric, groupBy: query.groupBy ?? null, groupMetric: query.groupMetric ?? 'count',
    groupFilter: query.groupBy ? { keys: query.groupKeys ?? null, minCount: query.minGroupCount ?? null } : null,
    thresholdPercentagePoints: query.thresholdPercentagePoints,
    window: { bucket: 'day', days: selectedLeftRows.length, from: window.from, through: window.through, timezone: 'UTC' },
    stateRevision: stored.state.revision, partial: left.coverage.partial || right.coverage.partial,
    sides: { left, right }, profileDiff: profileDefinitionDiff(leftProfile, rightProfile),
    summary: { comparableDays: comparable.length, incomparableDays: series.length - comparable.length,
      deltaCount: overallReason === null ? leftMetric - rightMetric : null,
      deltaPercentagePoints: overallReason === null && leftRate !== null && rightRate !== null
        ? roundedPercentagePoints(leftRate - rightRate) : null, reason: overallReason }, windowGroups: summaryGroups, series };
}

function safeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[\s]*[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

type AuditTrendProfileComparisonSide = AuditTrendProfileComparisonReport['sides']['left'];
type AuditTrendProfileComparisonExportSide = Pick<AuditTrendProfileComparisonSide, 'profile'> &
  Partial<Omit<AuditTrendProfileComparisonSide, 'profile'>>;
type AuditTrendProfileComparisonExportManifest = { schemaVersion: 1; view: Exclude<AuditTrendProfileComparisonView, 'full'>;
  periodRows: number; grouped: boolean; omitsDailySeries: boolean; omitsSideTotals: boolean; omitsTrendEvaluations: boolean };
type AuditTrendProfileComparisonExportProjection = Omit<AuditTrendProfileComparisonReport, 'series' | 'sides' | 'windowGroups'> & {
  exportManifest?: AuditTrendProfileComparisonExportManifest;
  windowGroups?: AuditTrendProfileComparisonReport['windowGroups'];
  series?: AuditTrendProfileComparisonReport['series'];
  sides: { left: AuditTrendProfileComparisonExportSide; right: AuditTrendProfileComparisonExportSide };
};

function projectComparisonSide(side: AuditTrendProfileComparisonSide,
  view: AuditTrendProfileComparisonView): AuditTrendProfileComparisonExportSide {
  if (view === 'full') return side;
  if (view === 'summary') return { profile: side.profile, totals: side.totals,
    trendEvaluation: side.trendEvaluation, coverage: side.coverage };
  return { profile: side.profile };
}

function comparisonExportProjection(report: AuditTrendProfileComparisonReport,
  view: AuditTrendProfileComparisonView): AuditTrendProfileComparisonExportProjection {
  if (view === 'full') return report;
  const { series, sides, windowGroups, ...metadata } = report;
  const exportManifest = { schemaVersion: 1 as const, view, periodRows: view === 'summary' ? 0 : series.length,
    grouped: report.groupBy !== null, omitsDailySeries: view === 'summary',
    omitsSideTotals: view === 'periods', omitsTrendEvaluations: view === 'periods' };
  return { ...metadata, ...(view === 'summary' ? { windowGroups } : {}), exportManifest,
    sides: { left: projectComparisonSide(sides.left, view), right: projectComparisonSide(sides.right, view) },
    ...(view === 'periods' ? { series } : {}) };
}

export function auditTrendProfileComparisonDownload(report: AuditTrendProfileComparisonReport,
  format: AuditTrendProfileComparisonQuery['format'], view: AuditTrendProfileComparisonView = 'full') {
  if (!FORMATS.includes(format) || !VIEWS.includes(view) || report.scope !== 'retained_audit_trend_profile_comparison' ||
      !Array.isArray(report.series) || report.series.length > COMPARISON_DAYS || !report.sides?.left || !report.sides?.right) {
    invalid('比较导出报告无效');
  }
  const projected = comparisonExportProjection(report, view);
  const base = 'subhub-audit-trend-profile-comparison';
  if (format === 'json') return { format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(projected) };
  const metadata = { ...projected, series: undefined };
  if (format === 'ndjson') return { format, filename: `${base}.ndjson`, contentType: 'application/x-ndjson; charset=utf-8',
    text: [JSON.stringify({ type: 'metadata', ...metadata }), ...(projected.series ?? []).map(period =>
      JSON.stringify({ type: 'period', ...period }))].join('\n') + '\n' };
  const columns = ['record_type', 'version', 'generated_at', 'direction', 'metric', 'threshold_percentage_points',
    'window_from', 'window_through', 'days', 'timezone', 'left_profile_id', 'left_profile_name', 'left_profile_revision',
    'left_filters', 'right_profile_id', 'right_profile_name', 'right_profile_revision', 'right_filters', 'period', 'from',
    'through', 'left_partial', 'right_partial', 'left_total', 'left_metric_count', 'left_rate_percentage', 'right_total',
    'right_metric_count', 'right_rate_percentage', 'delta_count', 'delta_percentage_points', 'comparable', 'reason',
    'summary', 'trend_evaluation', 'group_by', 'group_filter', 'group_statistics', 'profile_diff', 'metadata'];
  const rows = [columns.map(safeCsvCell).join(',')];
  const leftProfile = report.sides.left.profile;
  const rightProfile = report.sides.right.profile;
  rows.push(['metadata', report.version, report.generatedAt, report.direction, report.metric, report.thresholdPercentagePoints,
    report.window.from, report.window.through, report.window.days, report.window.timezone,
    leftProfile.id, leftProfile.name, leftProfile.revision, leftProfile.filters,
    rightProfile.id, rightProfile.name, rightProfile.revision, rightProfile.filters,
    null, null, null, report.sides.left.coverage.partial, report.sides.right.coverage.partial,
    projected.sides.left.totals?.total,
    report.metric === 'total' ? projected.sides.left.totals?.total : projected.sides.left.totals?.byOutcome[report.metric], null,
    projected.sides.right.totals?.total,
    report.metric === 'total' ? projected.sides.right.totals?.total : projected.sides.right.totals?.byOutcome[report.metric], null,
    report.summary.deltaCount, report.summary.deltaPercentagePoints, report.summary.comparableDays > 0, report.summary.reason,
    report.summary, projected.sides.left.trendEvaluation === undefined && projected.sides.right.trendEvaluation === undefined
      ? null : { left: projected.sides.left.trendEvaluation, right: projected.sides.right.trendEvaluation },
    report.groupBy, report.groupFilter, projected.windowGroups, report.profileDiff, metadata].map(safeCsvCell).join(','));
  for (const period of projected.series ?? []) {
    rows.push(['period', report.version, report.generatedAt, report.direction, report.metric, report.thresholdPercentagePoints,
      report.window.from, report.window.through, report.window.days, report.window.timezone,
      leftProfile.id, leftProfile.name, leftProfile.revision, leftProfile.filters,
      rightProfile.id, rightProfile.name, rightProfile.revision, rightProfile.filters,
      period.period, period.from, period.through, period.partial.left, period.partial.right,
      period.left.total, period.left.metricCount, period.left.ratePercentage,
      period.right.total, period.right.metricCount, period.right.ratePercentage,
      period.deltaCount, period.deltaPercentagePoints, period.comparable, period.reason, null, null, report.groupBy,
      report.groupFilter, period.groups, null, null].map(safeCsvCell).join(','));
  }
  return { format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text: rows.join('\r\n') + '\r\n' };
}
