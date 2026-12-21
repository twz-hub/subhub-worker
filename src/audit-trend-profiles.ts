import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction, normalizeAuditLog, type AuditEntry } from './audit-log';
import { auditTrendReport, parseAuditTrendQuery, type AuditTrendBucketRow, type AuditTrendCounts, type AuditTrendQuery } from './audit-trends';
import { DAY_MS } from './free-policy';
import { PublicError } from './util';

export const AUDIT_TREND_PROFILE_LIMITS = Object.freeze({ profiles: 32, idLength: 64, nameLength: 80, bundleBytes: 65_536 });

export type AuditTrendProfileQuery = Omit<AuditTrendQuery, 'periodMs' | 'from' | 'through' | 'minPeriodTotal' | 'maxPeriodTotal'>;

export interface AuditTrendProfile {
  id: string;
  name: string;
  query: AuditTrendProfileQuery;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AuditTrendProfilesState {
  version: 1;
  revision: number;
  profiles: AuditTrendProfile[];
}

export interface AuditTrendProfilesRead {
  state: AuditTrendProfilesState;
  degraded: boolean;
}

export interface PortableAuditTrendProfile {
  id: string;
  name: string;
  query: AuditTrendProfileQuery;
}

export interface AuditTrendProfileBundle {
  version: 1;
  scope: 'audit_trend_profile_definitions';
  profiles: PortableAuditTrendProfile[];
}

export type AuditTrendProfileImportConflictStrategy = 'reject' | 'skip' | 'overwrite' | 'rename';

export interface AuditTrendProfileBundleImportOptions {
  mode: 'merge' | 'replace';
  expectedStateRevision: number;
  conflictStrategy?: AuditTrendProfileImportConflictStrategy;
  confirmed?: boolean;
}

export interface AuditTrendProfileImportPlanEntry {
  sourceId: string;
  targetId: string;
  action: 'add' | 'overwrite' | 'skip' | 'rename' | 'conflict';
}

export interface AuditTrendProfileBundleImportPreview {
  version: 1;
  scope: 'audit_trend_profile_import_preview';
  mode: 'merge' | 'replace';
  conflictStrategy: AuditTrendProfileImportConflictStrategy;
  stateRevision: number | null;
  canApply: boolean;
  issues: string[];
  incoming: PortableAuditTrendProfile[];
  plannedImports: AuditTrendProfileImportPlanEntry[];
  addedIds: string[];
  updatedIds: string[];
  skippedIds: string[];
  renamedIds: Array<{ sourceId: string; targetId: string }>;
  removedIds: string[];
  conflictingIds: string[];
}

export interface AuditTrendProfileListQuery {
  q: string | null;
  profileIds?: string[] | null;
  requires: AuditTrendProfileFilterDimension[] | null;
  excludes: AuditTrendProfileFilterDimension[] | null;
  bucket: AuditTrendProfileQuery['bucket'] | null;
  action: string | null;
  actions: string[] | null;
  actionPrefix: string | null;
  outcome: AuditTrendProfileQuery['outcome'] | null;
  outcomes: NonNullable<AuditTrendProfileQuery['outcomes']> | null;
  status: number | null;
  statuses: number[] | null;
  statusClass: AuditTrendProfileQuery['statusClass'] | null;
  periods: number | null;
  periodsMin: number | null;
  periodsMax: number | null;
  compare: 'previous' | 'none' | null;
  deltaDirection: AuditTrendProfileQuery['deltaDirection'];
  minDelta: number | null;
  seriesBy: AuditTrendProfileQuery['seriesBy'] | null;
  seriesLimit: number | null;
  seriesLimitMin: number | null;
  seriesLimitMax: number | null;
  createdFrom: number | null;
  createdThrough: number | null;
  updatedFrom: number | null;
  updatedThrough: number | null;
  revisionMin?: number | null;
  revisionMax?: number | null;
  sortBy: 'createdAt' | 'updatedAt' | 'name' | 'id';
  order: 'asc' | 'desc';
  offset: number;
  limit: number;
}

export type AuditTrendProfileFilterDimension = 'action' | 'outcome' | 'status' | 'comparison' | 'breakdown';

export interface AuditTrendProfileListResult {
  profiles: AuditTrendProfile[];
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
}

export interface AuditTrendProfileDailyTrend {
  window: { bucket: 'day'; periods: number; from: string; through: string; timezone: 'UTC' };
  series: Array<AuditTrendBucketRow & { partial: boolean }>;
  totals: AuditTrendCounts;
  partial: boolean;
  coverage: ReturnType<typeof auditTrendReport>['coverage'];
}

export type AuditTrendProfileStatisticsDirection = 'rising' | 'falling' | 'stable' | 'unknown';

export interface AuditTrendProfileStatisticsTrendFilter {
  direction: AuditTrendProfileStatisticsDirection;
  thresholdPercentagePoints: number;
}

export interface AuditTrendProfileDailyRateFilter {
  outcome: AuditTrendProfileOutcome;
  minimumPercentage: number;
  minimumDays: number;
}

export interface AuditTrendProfileStatisticsQuery {
  days: number;
  trendFilter: AuditTrendProfileStatisticsTrendFilter | null;
  trendMetric: AuditTrendProfileOutcome | null;
  trendMethod: AuditTrendProfileTrendMethod;
  anomalyDirection: AuditTrendProfileAnomalyDirection | null;
  minAnomalies: number | null;
  minCompleteDays: number | null;
  dailyRate: AuditTrendProfileDailyRateFilter | null;
  anomalyOutcome: AuditTrendProfileOutcome;
  anomalyThresholdPercentagePoints: number;
  anomalyMinEntries: number;
  profileIds: string[] | null;
  minMatchingEntries: number | null;
  maxMatchingEntries: number | null;
  minSuccessEntries: number | null;
  minRejectedEntries: number | null;
  minFailedEntries: number | null;
  minFailureRatePercentage: number | null;
  minReliabilityScore?: number | null;
  statusClass: '2xx' | '3xx' | '4xx' | '5xx' | null;
  minStatusEntries: number | null;
  partial: 'partial' | 'complete' | null;
  sortBy: 'id' | 'name' | 'matchingEntries' | 'success' | 'rejected' | 'failed' | 'failureRate' | 'reliabilityScore' | null;
  order: 'asc' | 'desc' | null;
  offset: number;
  limit: number;
  format: 'json' | 'ndjson' | 'csv' | null;
  view: 'full' | 'summary' | 'daily' | 'changes' | null;
}

export type AuditTrendProfileOutcome = 'success' | 'rejected' | 'failed';
export type AuditTrendProfileTrendMethod = 'endpoints' | 'split-average';
export type AuditTrendProfileAnomalyDirection = 'spike' | 'drop' | 'any';

export interface AuditTrendProfileAnomaly {
  previousPeriod: string;
  currentPeriod: string;
  outcome: AuditTrendProfileOutcome;
  previousEntries: number;
  currentEntries: number;
  previousRatePercentage: number;
  currentRatePercentage: number;
  changePercentagePoints: number;
  direction: 'spike' | 'drop';
}

export interface AuditTrendProfileAnomalyOptions {
  direction: AuditTrendProfileAnomalyDirection;
  outcome: AuditTrendProfileOutcome;
  thresholdPercentagePoints: number;
  minEntries: number;
}

export interface AuditTrendProfileBatchStatisticsQuery {
  days: number;
  profileIds: string[] | null;
  format: 'json' | 'ndjson' | 'csv' | null;
  view: 'full' | 'summary' | 'daily' | null;
}

export interface AuditTrendProfileBundleExportQuery {
  profileIds: string[] | null;
  q: string | null;
  format: 'json' | 'ndjson' | 'csv';
}

export interface AuditTrendProfileTrendEvaluation {
  direction: AuditTrendProfileStatisticsDirection;
  outcome: AuditTrendProfileOutcome;
  method: AuditTrendProfileTrendMethod;
  thresholdPercentagePoints: number;
  completeBuckets: number;
  from: string | null;
  through: string | null;
  firstRatePercentage: number | null;
  lastRatePercentage: number | null;
  baselineRatePercentage: number | null;
  comparisonRatePercentage: number | null;
  firstFailureRatePercentage: number | null;
  lastFailureRatePercentage: number | null;
  changePercentagePoints: number | null;
  reason: 'incomplete_bucket' | 'insufficient_complete_days' | 'no_samples' | 'zero_denominator' | null;
}

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const stateKeys = new Set(['version', 'revision', 'profiles']);
const profileKeys = new Set(['id', 'name', 'query', 'revision', 'createdAt', 'updatedAt']);
const queryKeys = new Set(['bucket', 'periods', 'compare', 'action', 'actions', 'actionPrefix', 'outcome', 'outcomes',
  'status', 'statuses', 'statusClass', 'seriesBy', 'seriesLimit', 'deltaDirection', 'minDelta']);
const bundleKeys = new Set(['version', 'scope', 'profiles']);
const portableProfileKeys = new Set(['id', 'name', 'query']);
const createKeys = new Set(['action', 'expectedStateRevision', 'id', 'name', 'query']);
const createManyKeys = new Set(['action', 'expectedStateRevision', 'confirmed', 'profiles']);
const updateKeys = new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'query']);
const deleteKeys = new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id']);
const updateManyKeys = new Set(['action', 'expectedStateRevision', 'confirmed', 'profiles']);
const deleteManyKeys = new Set(['action', 'expectedStateRevision', 'confirmed', 'profiles']);
const importKeys = new Set(['action', 'expectedStateRevision', 'mode', 'conflictStrategy', 'confirmed', 'bundle']);
const listQueryKeys = new Set(['q', 'bucket', 'action', 'actions', 'actionPrefix', 'outcome', 'outcomes', 'status', 'statuses',
  'statusClass', 'periods', 'periodsMin', 'periodsMax', 'compare', 'deltaDirection', 'minDelta', 'seriesBy', 'seriesLimit', 'seriesLimitMin', 'seriesLimitMax',
  'createdFrom', 'createdThrough', 'updatedFrom', 'updatedThrough', 'revisionMin', 'revisionMax', 'profileId', 'requires', 'excludes',
  'sortBy', 'order', 'offset', 'limit']);
const profileSortFields = new Set(['createdAt', 'updatedAt', 'name', 'id']);
const profileFilterDimensions: AuditTrendProfileFilterDimension[] = ['action', 'outcome', 'status', 'comparison', 'breakdown'];

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isItemRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
const emptyState = (): AuditTrendProfilesState => ({ version: 1, revision: 0, profiles: [] });

function onlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every(key => allowed.has(key));
}

function singleParam(params: URLSearchParams, key: string): string | null {
  const values = params.getAll(key);
  if (values.length > 1) invalid('审计趋势档案列表筛选参数无效');
  return values[0] ?? null;
}

function invalid(message = '审计趋势档案参数无效'): never {
  throw new PublicError(message);
}

function validateStatisticsDays(days: number): void {
  if (!Number.isSafeInteger(days) || days < 1 || days > 7) invalid('审计趋势档案统计窗口无效');
}

export function parseAuditTrendProfileStatisticsDays(params: URLSearchParams): number {
  let invalidParam = false;
  params.forEach((_value, key) => {
    if (key !== 'days' || params.getAll(key).length !== 1) invalidParam = true;
  });
  if (invalidParam) invalid('审计趋势档案统计参数无效');
  const value = params.get('days');
  if (value === null) return 7;
  if (!/^[1-7]$/.test(value)) invalid('审计趋势档案统计窗口无效');
  return Number(value);
}

export function parseAuditTrendProfileStatisticsQuery(params: URLSearchParams): AuditTrendProfileStatisticsQuery {
  const allowed = new Set(['days', 'trendDirection', 'thresholdPercentagePoints', 'trendMetric', 'profileId',
    'trendMethod', 'anomalyDirection', 'anomalyOutcome', 'anomalyThresholdPercentagePoints', 'anomalyMinEntries',
    'minAnomalies', 'minCompleteDays', 'dailyRateOutcome', 'dailyRateMinPercentage', 'dailyRateMinDays',
    'minMatchingEntries', 'maxMatchingEntries', 'minSuccessEntries', 'minRejectedEntries', 'minFailedEntries',
    'minFailureRatePercentage', 'minReliabilityScore', 'statusClass', 'minStatusEntries', 'partial', 'sortBy', 'order', 'offset', 'limit', 'format', 'view']);
  let invalidParam = false;
  params.forEach((_value, key) => {
    if (!allowed.has(key) || key !== 'profileId' && params.getAll(key).length !== 1) invalidParam = true;
  });
  if (invalidParam) invalid('审计趋势档案统计参数无效');
  const dayParams = new URLSearchParams();
  if (params.has('days')) dayParams.set('days', params.get('days')!);
  const days = parseAuditTrendProfileStatisticsDays(dayParams);
  const directionValue = params.get('trendDirection');
  const thresholdValue = params.get('thresholdPercentagePoints');
  if (directionValue === null && thresholdValue !== null || directionValue !== null &&
      !['rising', 'falling', 'stable', 'unknown'].includes(directionValue)) {
    invalid('审计趋势档案趋势方向无效');
  }
  if (thresholdValue !== null && !/^(?:0|[1-9]\d?|100)$/.test(thresholdValue)) {
    invalid('审计趋势档案趋势阈值无效');
  }
  const metricValue = params.get('trendMetric');
  if (metricValue !== null && !['success', 'rejected', 'failed'].includes(metricValue)) {
    invalid('审计趋势档案趋势指标无效');
  }
  const methodValue = params.get('trendMethod') ?? 'endpoints';
  if (methodValue !== 'endpoints' && methodValue !== 'split-average') invalid('审计趋势档案趋势分析方法无效');
  const anomalyDirectionValue = params.get('anomalyDirection');
  const anomalyOutcomeValue = params.get('anomalyOutcome') ?? 'failed';
  const anomalyThresholdValue = params.get('anomalyThresholdPercentagePoints') ?? '20';
  const anomalyMinEntriesValue = params.get('anomalyMinEntries') ?? '5';
  const minAnomaliesValue = params.get('minAnomalies');
  const minCompleteDaysValue = params.get('minCompleteDays');
  const minCompleteDays = minCompleteDaysValue === null ? null : /^(?:0|[1-7])$/.test(minCompleteDaysValue)
    ? Number(minCompleteDaysValue) : null;
  if (minCompleteDaysValue !== null && (minCompleteDays === null || minCompleteDays > days)) {
    invalid('审计趋势档案完整覆盖日筛选无效');
  }
  const dailyRateOutcomeValue = params.get('dailyRateOutcome');
  const dailyRateMinPercentageValue = params.get('dailyRateMinPercentage');
  const dailyRateMinDaysValue = params.get('dailyRateMinDays');
  const dailyRate = dailyRateOutcomeValue === null && dailyRateMinPercentageValue === null && dailyRateMinDaysValue === null
    ? null : dailyRateOutcomeValue !== null && ['success', 'rejected', 'failed'].includes(dailyRateOutcomeValue) &&
      dailyRateMinPercentageValue !== null && /^(?:0|[1-9]\d?|100)$/.test(dailyRateMinPercentageValue) &&
      dailyRateMinDaysValue !== null && /^[1-7]$/.test(dailyRateMinDaysValue) && Number(dailyRateMinDaysValue) <= days
      ? { outcome: dailyRateOutcomeValue as AuditTrendProfileOutcome, minimumPercentage: Number(dailyRateMinPercentageValue),
        minimumDays: Number(dailyRateMinDaysValue) } : undefined;
  if (dailyRate === undefined) invalid('审计趋势档案日结果率筛选无效');
  if (anomalyDirectionValue !== null && !['spike', 'drop', 'any'].includes(anomalyDirectionValue) ||
      anomalyOutcomeValue !== 'success' && anomalyOutcomeValue !== 'rejected' && anomalyOutcomeValue !== 'failed' ||
      !/^(?:[1-9]\d?|100)$/.test(anomalyThresholdValue) ||
      !/^(?:[1-9]\d{0,2})$/.test(anomalyMinEntriesValue) || Number(anomalyMinEntriesValue) > 200 ||
      anomalyDirectionValue === null && (params.has('anomalyOutcome') || params.has('anomalyThresholdPercentagePoints') ||
        params.has('anomalyMinEntries') || minAnomaliesValue !== null) ||
      minAnomaliesValue !== null && (!/^[1-6]$/.test(minAnomaliesValue) || anomalyDirectionValue === null)) {
    invalid('审计趋势档案异常筛选无效');
  }
  const profileIdValues = params.getAll('profileId');
  if (profileIdValues.length > AUDIT_TREND_PROFILE_LIMITS.profiles || profileIdValues.some(value => !idPattern.test(value)) ||
      new Set(profileIdValues).size !== profileIdValues.length) invalid('审计趋势档案统计编号筛选无效');
  const minMatchingEntriesValue = params.get('minMatchingEntries');
  if (minMatchingEntriesValue !== null && !/^(?:0|[1-9]\d{0,2})$/.test(minMatchingEntriesValue)) {
    invalid('审计趋势档案统计匹配数量无效');
  }
  const minMatchingEntries = minMatchingEntriesValue === null ? null : Number(minMatchingEntriesValue);
  if (minMatchingEntries !== null && minMatchingEntries > 200) invalid('审计趋势档案统计匹配数量无效');
  const parseCountFilter = (key: string) => {
    const value = params.get(key);
    if (value !== null && !/^(?:0|[1-9]\d{0,2})$/.test(value)) invalid('审计趋势档案统计计数筛选无效');
    const count = value === null ? null : Number(value);
    if (count !== null && count > 200) invalid('审计趋势档案统计计数筛选无效');
    return count;
  };
  const maxMatchingEntries = parseCountFilter('maxMatchingEntries');
  const minSuccessEntries = parseCountFilter('minSuccessEntries');
  const minRejectedEntries = parseCountFilter('minRejectedEntries');
  const minFailedEntries = parseCountFilter('minFailedEntries');
  const minFailureRateValue = params.get('minFailureRatePercentage');
  if (minFailureRateValue !== null && !/^(?:0|[1-9]\d?|100)$/.test(minFailureRateValue)) {
    invalid('审计趋势档案失败率筛选无效');
  }
  const minFailureRatePercentage = minFailureRateValue === null ? null : Number(minFailureRateValue);
  const minReliabilityScoreValue = params.get('minReliabilityScore');
  if (minReliabilityScoreValue !== null && !/^(?:0|[1-9]\d?|100)$/.test(minReliabilityScoreValue)) {
    invalid('审计趋势档案可靠性评分筛选无效');
  }
  const minReliabilityScore = minReliabilityScoreValue === null ? null : Number(minReliabilityScoreValue);
  if (maxMatchingEntries !== null && minMatchingEntries !== null && maxMatchingEntries < minMatchingEntries) {
    invalid('审计趋势档案统计匹配数量范围无效');
  }
  const statusClassValue = params.get('statusClass');
  if (statusClassValue !== null && !/^[2-5]xx$/.test(statusClassValue)) invalid('审计趋势档案统计状态类别无效');
  const minStatusValue = params.get('minStatusEntries');
  if (minStatusValue !== null && (!/^(?:[1-9]\d{0,2})$/.test(minStatusValue) || Number(minStatusValue) > 200 ||
      statusClassValue === null)) invalid('审计趋势档案统计状态计数筛选无效');
  const minStatusEntries = minStatusValue === null ? null : Number(minStatusValue);
  const partialValue = params.get('partial');
  if (partialValue !== null && partialValue !== 'partial' && partialValue !== 'complete') {
    invalid('审计趋势档案统计完整性筛选无效');
  }
  const sortByValue = params.get('sortBy');
  if (sortByValue !== null && !['id', 'name', 'matchingEntries', 'success', 'rejected', 'failed', 'failureRate', 'reliabilityScore'].includes(sortByValue)) {
    invalid('审计趋势档案统计排序字段无效');
  }
  const orderValue = params.get('order');
  if (orderValue !== null && orderValue !== 'asc' && orderValue !== 'desc' ||
      orderValue !== null && sortByValue === null) invalid('审计趋势档案统计排序顺序无效');
  const offset = parseBoundedInteger(params.get('offset'), 0, AUDIT_TREND_PROFILE_LIMITS.profiles, 0);
  const limit = parseBoundedInteger(params.get('limit'), AUDIT_TREND_PROFILE_LIMITS.profiles,
    AUDIT_TREND_PROFILE_LIMITS.profiles, 1);
  const formatValue = params.get('format');
  if (formatValue !== null && formatValue !== 'json' && formatValue !== 'ndjson' && formatValue !== 'csv') {
    invalid('审计趋势档案统计格式无效');
  }
  const viewValue = params.get('view');
  if (viewValue !== null && (!['full', 'summary', 'daily', 'changes'].includes(viewValue) || formatValue === null)) {
    invalid('审计趋势档案统计导出视图无效');
  }
  const thresholdPercentagePoints = thresholdValue === null ? 0 : Number(thresholdValue);
  return { days, trendFilter: directionValue === null ? null : {
    direction: directionValue as AuditTrendProfileStatisticsDirection, thresholdPercentagePoints,
  }, trendMetric: metricValue as AuditTrendProfileOutcome | null, trendMethod: methodValue as AuditTrendProfileTrendMethod,
  anomalyDirection: anomalyDirectionValue as AuditTrendProfileAnomalyDirection | null,
  minAnomalies: minAnomaliesValue === null ? null : Number(minAnomaliesValue),
  minCompleteDays,
  dailyRate,
  anomalyOutcome: anomalyOutcomeValue as AuditTrendProfileOutcome,
  anomalyThresholdPercentagePoints: Number(anomalyThresholdValue), anomalyMinEntries: Number(anomalyMinEntriesValue),
  profileIds: profileIdValues.length === 0 ? null : profileIdValues,
  minMatchingEntries, maxMatchingEntries, minSuccessEntries, minRejectedEntries, minFailedEntries, minFailureRatePercentage,
  ...(minReliabilityScore === null ? {} : { minReliabilityScore }),
  statusClass: statusClassValue as AuditTrendProfileStatisticsQuery['statusClass'], minStatusEntries,
  partial: partialValue as AuditTrendProfileStatisticsQuery['partial'], sortBy: sortByValue as AuditTrendProfileStatisticsQuery['sortBy'],
  order: orderValue as AuditTrendProfileStatisticsQuery['order'], offset, limit,
  format: formatValue as AuditTrendProfileStatisticsQuery['format'], view: viewValue as AuditTrendProfileStatisticsQuery['view'] };
}

export function parseAuditTrendProfileBatchStatisticsQuery(params: URLSearchParams): AuditTrendProfileBatchStatisticsQuery {
  const allowed = new Set(['days', 'profileId', 'format', 'view']);
  let invalidParam = false;
  params.forEach((_value, key) => {
    if (!allowed.has(key) || key !== 'profileId' && params.getAll(key).length !== 1) invalidParam = true;
  });
  if (invalidParam) invalid('审计趋势档案批量统计参数无效');
  const dayParams = new URLSearchParams();
  if (params.has('days')) dayParams.set('days', params.get('days')!);
  const days = parseAuditTrendProfileStatisticsDays(dayParams);
  const profileIdValues = params.getAll('profileId');
  if (profileIdValues.length > AUDIT_TREND_PROFILE_LIMITS.profiles || profileIdValues.some(value => !idPattern.test(value)) ||
      new Set(profileIdValues).size !== profileIdValues.length) invalid('审计趋势档案批量统计编号筛选无效');
  const formatValue = params.get('format');
  if (formatValue !== null && formatValue !== 'json' && formatValue !== 'ndjson' && formatValue !== 'csv') {
    invalid('审计趋势档案批量统计格式无效');
  }
  const viewValue = params.get('view');
  if (viewValue !== null && (!['full', 'summary', 'daily'].includes(viewValue) || formatValue === null)) {
    invalid('审计趋势档案批量统计导出视图无效');
  }
  return { days, profileIds: profileIdValues.length === 0 ? null : profileIdValues,
    format: formatValue as AuditTrendProfileBatchStatisticsQuery['format'],
    view: viewValue as AuditTrendProfileBatchStatisticsQuery['view'] };
}

export function parseAuditTrendProfileBundleExportQuery(params: URLSearchParams): AuditTrendProfileBundleExportQuery {
  let invalidParam = false;
  params.forEach((_value, key) => {
    if (!['profileId', 'q', 'format'].includes(key) || key !== 'profileId' && params.getAll(key).length !== 1) {
      invalidParam = true;
    }
  });
  if (invalidParam) invalid('审计趋势档案导出参数无效');
  const profileIds = params.getAll('profileId');
  const q = params.get('q');
  const format = params.get('format') ?? 'json';
  if (profileIds.length > AUDIT_TREND_PROFILE_LIMITS.profiles || profileIds.some(id => !idPattern.test(id)) ||
      new Set(profileIds).size !== profileIds.length ||
      q !== null && (q.length < 1 || q.length > 128 || q.trim() !== q || /[\u0000-\u001f\u007f]/.test(q)) ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv') invalid('审计趋势档案导出参数无效');
  return { profileIds: profileIds.length ? profileIds : null, q, format: format as AuditTrendProfileBundleExportQuery['format'] };
}

function parseTimestamp(value: string | null): number | null {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    invalid('审计趋势档案时间筛选必须使用 UTC ISO 时间');
  }
  const parsed = Date.parse(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || new Date(parsed).toISOString() !== value) {
    invalid('审计趋势档案时间筛选无效');
  }
  return parsed;
}

function parseBoundedInteger(value: string | null, fallback: number, maximum: number, minimum: number): number {
  if (value === null) return fallback;
  if (!/^(?:0|[1-9]\d{0,2})$/.test(value)) invalid('审计趋势档案分页参数无效');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) invalid('审计趋势档案分页参数无效');
  return parsed;
}

function parseInclusiveRangeBound(value: string | null, maximum: number, message: string): number | null {
  if (value === null) return null;
  if (!/^[1-9]\d?$/.test(value)) invalid(message);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > maximum) invalid(message);
  return parsed;
}

export function parseAuditTrendProfileListQuery(params: URLSearchParams): AuditTrendProfileListQuery {
  let invalidParam = false;
  params.forEach((_value, key) => {
    if (!listQueryKeys.has(key) || key !== 'profileId' && params.getAll(key).length !== 1) invalidParam = true;
  });
  if (invalidParam) invalid('审计趋势档案列表筛选参数无效');
  const q = singleParam(params, 'q');
  if (q !== null && (q.length < 1 || q.length > 128 || q.trim() !== q || /[\u0000-\u001f\u007f]/.test(q))) {
    invalid('审计趋势档案关键词无效');
  }
  const profileIds = params.getAll('profileId');
  if (profileIds.length > AUDIT_TREND_PROFILE_LIMITS.profiles || profileIds.some(id => !idPattern.test(id)) ||
      new Set(profileIds).size !== profileIds.length) invalid('审计趋势档案编号筛选无效');
  const parseRevisionBound = (value: string | null) => {
    if (value === null) return null;
    if (!/^[1-9]\d{0,15}$/.test(value)) invalid('审计趋势档案版本范围无效');
    const revision = Number(value);
    if (!Number.isSafeInteger(revision)) invalid('审计趋势档案版本范围无效');
    return revision;
  };
  const revisionMin = parseRevisionBound(singleParam(params, 'revisionMin'));
  const revisionMax = parseRevisionBound(singleParam(params, 'revisionMax'));
  if (revisionMin !== null && revisionMax !== null && revisionMin > revisionMax) invalid('审计趋势档案版本范围无效');
  const requires = parseProfileFilterDimensions(singleParam(params, 'requires'), '必需');
  const excludes = parseProfileFilterDimensions(singleParam(params, 'excludes'), '排除');
  if (requires !== null && excludes !== null && requires.some(dimension => excludes.includes(dimension))) {
    invalid('审计趋势档案筛选维度不能同时必需和排除');
  }
  const bucket = singleParam(params, 'bucket');
  if (bucket !== null && bucket !== 'hour' && bucket !== 'day' && bucket !== 'week') {
    invalid('审计趋势档案时间粒度无效');
  }
  const periodText = singleParam(params, 'periods');
  const periods = parseBoundedInteger(periodText, 1, 24, 1);
  const periodsMinText = singleParam(params, 'periodsMin');
  const periodsMaxText = singleParam(params, 'periodsMax');
  const periodsMin = parseInclusiveRangeBound(periodsMinText, 24, '审计趋势档案窗口筛选无效');
  const periodsMax = parseInclusiveRangeBound(periodsMaxText, 24, '审计趋势档案窗口筛选无效');
  if (periodText !== null && (periodsMinText !== null || periodsMaxText !== null)) {
    invalid('审计趋势档案精确窗口与范围筛选不能并用');
  }
  if (periodsMin !== null && periodsMax !== null && periodsMin > periodsMax) invalid('审计趋势档案窗口范围无效');
  const compare = singleParam(params, 'compare');
  if (compare !== null && compare !== 'previous' && compare !== 'none') invalid('审计趋势档案比较筛选无效');
  const deltaDirection = singleParam(params, 'deltaDirection');
  const minDeltaText = singleParam(params, 'minDelta');
  const minDelta = minDeltaText === null ? null : /^(?:[1-9]\d{0,3})$/.test(minDeltaText) ? Number(minDeltaText) : null;
  if (deltaDirection !== null && !['increase', 'decrease', 'unchanged'].includes(deltaDirection) ||
      minDeltaText !== null && (minDelta === null || minDelta > AUDIT_MAX_ENTRIES) ||
      compare !== 'previous' && (deltaDirection !== null || minDeltaText !== null) ||
      minDelta !== null && (deltaDirection === null || deltaDirection === 'unchanged')) {
    invalid('审计趋势档案比较筛选无效');
  }
  const seriesLimitText = singleParam(params, 'seriesLimit');
  const seriesLimit = parseBoundedInteger(seriesLimitText, 1, 12, 1);
  const seriesLimitMinText = singleParam(params, 'seriesLimitMin');
  const seriesLimitMaxText = singleParam(params, 'seriesLimitMax');
  const seriesLimitMin = parseInclusiveRangeBound(seriesLimitMinText, 12, '审计趋势档案分解数量筛选无效');
  const seriesLimitMax = parseInclusiveRangeBound(seriesLimitMaxText, 12, '审计趋势档案分解数量筛选无效');
  if (seriesLimitMin !== null && seriesLimitMax !== null && seriesLimitMin > seriesLimitMax) {
    invalid('审计趋势档案分解数量范围无效');
  }
  const seriesByValue = singleParam(params, 'seriesBy');
  if ((seriesLimitText !== null || seriesLimitMinText !== null || seriesLimitMaxText !== null) && seriesByValue === null) {
    invalid('审计趋势档案分解数量筛选缺少维度');
  }
  const filterParams = new URLSearchParams();
  if (bucket !== null) filterParams.set('bucket', bucket);
  for (const key of ['action', 'actions', 'actionPrefix', 'outcome', 'outcomes', 'status', 'statuses',
    'statusClass'] as const) {
    const value = singleParam(params, key);
    if (value !== null) filterParams.set(key, value);
  }
  if (seriesByValue !== null) filterParams.set('seriesBy', seriesByValue);
  if (compare === 'previous') filterParams.set('compare', compare);
  if (deltaDirection !== null) filterParams.set('deltaDirection', deltaDirection);
  if (minDeltaText !== null) filterParams.set('minDelta', minDeltaText);
  if (seriesLimitText !== null && filterParams.has('seriesBy')) filterParams.set('seriesLimit', seriesLimitText);
  let normalizedFilters: AuditTrendQuery;
  try {
    normalizedFilters = parseAuditTrendQuery(filterParams, 0);
  } catch {
    invalid('审计趋势档案内容筛选无效');
  }
  const maximumPeriods = bucket === null || bucket === 'hour' ? 24 : bucket === 'day' ? 7 : 4;
  if (periodText !== null && periods > maximumPeriods || periodsMin !== null && periodsMin > maximumPeriods ||
      periodsMax !== null && periodsMax > maximumPeriods) invalid('审计趋势档案窗口筛选无效');
  if (seriesLimitText !== null && !/^(?:[1-9]|1[0-2])$/.test(seriesLimitText)) {
    invalid('审计趋势档案分解数量筛选无效');
  }
  const action = normalizedFilters.action;
  const outcome = normalizedFilters.outcome;
  const statusClass = normalizedFilters.statusClass;
  const createdFrom = parseTimestamp(singleParam(params, 'createdFrom'));
  const createdThrough = parseTimestamp(singleParam(params, 'createdThrough'));
  const updatedFrom = parseTimestamp(singleParam(params, 'updatedFrom'));
  const updatedThrough = parseTimestamp(singleParam(params, 'updatedThrough'));
  if (createdFrom !== null && createdThrough !== null && createdFrom > createdThrough ||
      updatedFrom !== null && updatedThrough !== null && updatedFrom > updatedThrough) {
    invalid('审计趋势档案时间范围无效');
  }
  const sortBy = singleParam(params, 'sortBy') ?? 'updatedAt';
  const order = singleParam(params, 'order') ?? 'desc';
  if (!profileSortFields.has(sortBy) || order !== 'asc' && order !== 'desc') invalid('审计趋势档案排序参数无效');
  const offset = parseBoundedInteger(singleParam(params, 'offset'), 0, AUDIT_TREND_PROFILE_LIMITS.profiles, 0);
  const limit = parseBoundedInteger(singleParam(params, 'limit'), AUDIT_TREND_PROFILE_LIMITS.profiles,
    AUDIT_TREND_PROFILE_LIMITS.profiles, 1);
  return { q, requires, excludes, bucket: bucket as AuditTrendProfileListQuery['bucket'], action, actions: normalizedFilters.actions,
    actionPrefix: normalizedFilters.actionPrefix, outcome: outcome as AuditTrendProfileListQuery['outcome'],
    outcomes: normalizedFilters.outcomes, status: normalizedFilters.status, statuses: normalizedFilters.statuses,
    statusClass: statusClass as AuditTrendProfileListQuery['statusClass'], periods: periodText === null ? null : periods,
    periodsMin, periodsMax,
    compare: compare as AuditTrendProfileListQuery['compare'],
    deltaDirection: normalizedFilters.deltaDirection, minDelta: normalizedFilters.minDelta,
    seriesBy: normalizedFilters.seriesBy ?? null, seriesLimit: seriesLimitText === null ? null : seriesLimit,
    seriesLimitMin, seriesLimitMax,
    createdFrom, createdThrough, updatedFrom, updatedThrough,
    ...(profileIds.length === 0 ? {} : { profileIds }),
    ...(revisionMin === null ? {} : { revisionMin }), ...(revisionMax === null ? {} : { revisionMax }),
    sortBy: sortBy as AuditTrendProfileListQuery['sortBy'], order: order as AuditTrendProfileListQuery['order'], offset, limit };
}

function parseProfileFilterDimensions(value: string | null, label: string): AuditTrendProfileFilterDimension[] | null {
  if (value === null) return null;
  const requested = value.split(',');
  if (requested.length < 1 || requested.length > profileFilterDimensions.length ||
      requested.some(dimension => !profileFilterDimensions.includes(dimension as AuditTrendProfileFilterDimension)) ||
      new Set(requested).size !== requested.length) {
    invalid(`审计趋势档案${label}筛选维度无效`);
  }
  const selected = new Set(requested as AuditTrendProfileFilterDimension[]);
  return profileFilterDimensions.filter(dimension => selected.has(dimension));
}

function profileHasFilterDimension(profile: AuditTrendProfile, dimension: AuditTrendProfileFilterDimension): boolean {
  const query = profile.query;
  if (dimension === 'action') return query.action !== null || query.actions !== null || query.actionPrefix !== null;
  if (dimension === 'outcome') return query.outcome !== null || query.outcomes !== null;
  if (dimension === 'status') return query.status !== null || query.statuses !== null || query.statusClass !== null;
  if (dimension === 'comparison') return query.compare === 'previous';
  return query.seriesBy !== undefined;
}

function profileHasActionConstraint(query: AuditTrendProfileQuery): boolean {
  return query.action !== null || query.actions !== null || query.actionPrefix !== null;
}

function profileAllowsAction(query: AuditTrendProfileQuery, action: string): boolean {
  return (query.action === null || query.action === action) &&
    (query.actions === null || query.actions.includes(action)) &&
    (query.actionPrefix === null || action.startsWith(query.actionPrefix));
}

function profileMatchesAction(profile: AuditTrendProfile, filter: AuditTrendProfileListQuery): boolean {
  const query = profile.query;
  if (filter.action === null && filter.actions === null && filter.actionPrefix === null) return true;
  if (!profileHasActionConstraint(query)) return false;
  const requestedActions = filter.action === null ? filter.actions : [filter.action];
  if (requestedActions !== null) {
    return requestedActions.some(action => (filter.actionPrefix === null || action.startsWith(filter.actionPrefix)) &&
      profileAllowsAction(query, action));
  }
  const prefix = filter.actionPrefix!;
  if (query.action !== null) return query.action.startsWith(prefix) && profileAllowsAction(query, query.action);
  if (query.actions !== null) return query.actions.some(action => action.startsWith(prefix) && profileAllowsAction(query, action));
  return query.actionPrefix !== null &&
    (query.actionPrefix.startsWith(prefix) || prefix.startsWith(query.actionPrefix));
}

function profileMatchesOutcome(profile: AuditTrendProfile, outcome: NonNullable<AuditTrendProfileQuery['outcome']>): boolean {
  const query = profile.query;
  return query.outcome === outcome || query.outcomes?.includes(outcome) === true;
}

function profileMatchesStatusClass(profile: AuditTrendProfile, statusClass: NonNullable<AuditTrendProfileQuery['statusClass']>): boolean {
  const query = profile.query;
  const prefix = statusClass[0];
  return (query.statusClass !== null || query.status !== null || query.statuses !== null) &&
    (query.statusClass === null || query.statusClass === statusClass) &&
    (query.status === null || String(query.status).startsWith(prefix)) &&
    (query.statuses === null || query.statuses.some(status => String(status).startsWith(prefix)));
}

function profileAllowsStatus(profile: AuditTrendProfile, status: number): boolean {
  const query = profile.query;
  return (query.status !== null || query.statuses !== null || query.statusClass !== null) &&
    (query.status === null || query.status === status) &&
    (query.statuses === null || query.statuses.includes(status)) &&
    (query.statusClass === null || query.statusClass === `${Math.floor(status / 100)}xx`);
}

export function filterAuditTrendProfiles(profiles: AuditTrendProfile[], query: AuditTrendProfileListQuery): AuditTrendProfileListResult {
  if (!Array.isArray(profiles) || profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles ||
      !Number.isSafeInteger(query.offset) || query.offset < 0 || query.offset > AUDIT_TREND_PROFILE_LIMITS.profiles ||
      !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > AUDIT_TREND_PROFILE_LIMITS.profiles) {
    invalid('审计趋势档案列表筛选参数无效');
  }
  const needle = query.q?.toLowerCase() ?? null;
  const matching = profiles.filter(profile => {
    if (query.profileIds !== undefined && query.profileIds !== null && !query.profileIds.includes(profile.id)) return false;
    if (query.revisionMin !== undefined && query.revisionMin !== null && profile.revision < query.revisionMin ||
        query.revisionMax !== undefined && query.revisionMax !== null && profile.revision > query.revisionMax) return false;
    if (query.requires !== null && query.requires.some(dimension => !profileHasFilterDimension(profile, dimension)) ||
        query.excludes !== null && query.excludes.some(dimension => profileHasFilterDimension(profile, dimension))) return false;
    if (needle !== null && !profile.id.toLowerCase().includes(needle) && !profile.name.toLowerCase().includes(needle)) return false;
    if (query.bucket !== null && profile.query.bucket !== query.bucket) return false;
    if (!profileMatchesAction(profile, query)) return false;
    if (query.outcome !== null && !profileMatchesOutcome(profile, query.outcome) ||
        query.outcomes !== null && (profile.query.outcome === null && profile.query.outcomes === null ||
          !query.outcomes.some(outcome => profileMatchesOutcome(profile, outcome)))) return false;
    if (query.status !== null && !profileAllowsStatus(profile, query.status)) return false;
    if (query.statuses !== null && !query.statuses.some(status => profileAllowsStatus(profile, status))) return false;
    if (query.statusClass !== null && !profileMatchesStatusClass(profile, query.statusClass)) return false;
    if (query.periods !== null && profile.query.periods !== query.periods) return false;
    if (query.periodsMin !== null && profile.query.periods < query.periodsMin ||
        query.periodsMax !== null && profile.query.periods > query.periodsMax) return false;
    if (query.compare !== null && profile.query.compare !== (query.compare === 'none' ? null : query.compare)) return false;
    if (query.deltaDirection !== null && profile.query.deltaDirection !== query.deltaDirection ||
        query.minDelta !== null && profile.query.minDelta !== query.minDelta) return false;
    if (query.seriesBy !== null && profile.query.seriesBy !== query.seriesBy) return false;
    if (query.seriesLimit !== null || query.seriesLimitMin !== null || query.seriesLimitMax !== null) {
      if (query.seriesBy === null || profile.query.seriesBy === undefined || profile.query.seriesBy !== query.seriesBy) return false;
      const profileSeriesLimit = profile.query.seriesLimit ?? 8;
      if (query.seriesLimit !== null && profileSeriesLimit !== query.seriesLimit ||
          query.seriesLimitMin !== null && profileSeriesLimit < query.seriesLimitMin ||
          query.seriesLimitMax !== null && profileSeriesLimit > query.seriesLimitMax) return false;
    }
    if (query.createdFrom !== null && profile.createdAt < query.createdFrom ||
        query.createdThrough !== null && profile.createdAt > query.createdThrough ||
        query.updatedFrom !== null && profile.updatedAt < query.updatedFrom ||
        query.updatedThrough !== null && profile.updatedAt > query.updatedThrough) return false;
    return true;
  });
  const direction = query.order === 'asc' ? 1 : -1;
  matching.sort((left, right) => {
    const leftValue = left[query.sortBy];
    const rightValue = right[query.sortBy];
    const primary = typeof leftValue === 'number' && typeof rightValue === 'number'
      ? leftValue - rightValue : String(leftValue).localeCompare(String(rightValue), 'en');
    return primary * direction || left.id.localeCompare(right.id);
  });
  const result = matching.slice(query.offset, query.offset + query.limit);
  const nextOffset = query.offset + result.length < matching.length ? query.offset + result.length : null;
  return { profiles: result, total: matching.length, offset: query.offset, limit: query.limit, nextOffset };
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= AUDIT_TREND_PROFILE_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function profileQueryParams(value: unknown): URLSearchParams {
  if (!isRecord(value) || !onlyKeys(value, queryKeys)) invalid('审计趋势档案筛选参数无效');
  const params = new URLSearchParams();
  const stringKeys = ['bucket', 'compare', 'action', 'actionPrefix', 'outcome', 'statusClass', 'seriesBy', 'deltaDirection'] as const;
  for (const key of stringKeys) {
    const item = value[key];
    if (item === undefined || item === null && key !== 'bucket') continue;
    if (typeof item !== 'string') invalid('审计趋势档案筛选参数无效');
    params.set(key, item);
  }
  const numberKeys = ['periods', 'status', 'seriesLimit', 'minDelta'] as const;
  for (const key of numberKeys) {
    const item = value[key];
    if (item === undefined || item === null) continue;
    if (!Number.isSafeInteger(item)) invalid('审计趋势档案筛选参数无效');
    params.set(key, String(item));
  }
  for (const key of ['actions', 'outcomes'] as const) {
    const items = value[key];
    if (items === undefined || items === null) continue;
    if (!Array.isArray(items) || items.some(item => typeof item !== 'string')) invalid('审计趋势档案筛选参数无效');
    params.set(key, items.join(','));
  }
  const statuses = value.statuses;
  if (statuses !== undefined && statuses !== null) {
    if (!Array.isArray(statuses) || statuses.some(item => !Number.isSafeInteger(item))) {
      invalid('审计趋势档案筛选参数无效');
    }
    params.set('statuses', statuses.join(','));
  }
  return params;
}

export function normalizeAuditTrendProfileQuery(value: unknown, nowMs = Date.now()): AuditTrendProfileQuery {
  const query = parseAuditTrendQuery(profileQueryParams(value), nowMs);
  const { periodMs: _periodMs, from: _from, through: _through, minPeriodTotal: _minPeriodTotal,
    maxPeriodTotal: _maxPeriodTotal, ...stableQuery } = query;
  return stableQuery;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function canonicalQuery(value: unknown, nowMs: number): AuditTrendProfileQuery {
  const normalized = normalizeAuditTrendProfileQuery(value, nowMs);
  return Object.fromEntries(Object.keys(normalized).sort().map(key => [key, normalized[key as keyof AuditTrendProfileQuery]])) as
    unknown as AuditTrendProfileQuery;
}

function portableProfile(value: unknown, nowMs: number): PortableAuditTrendProfile {
  if (!isRecord(value) || !onlyKeys(value, portableProfileKeys) || typeof value.id !== 'string' ||
      value.id.length > AUDIT_TREND_PROFILE_LIMITS.idLength || !idPattern.test(value.id) || !validName(value.name)) {
    invalid('审计趋势档案包条目无效');
  }
  return { id: value.id, name: value.name, query: canonicalQuery(value.query, nowMs) };
}

function encodedBundleBytes(value: unknown): number {
  try {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== 'string') invalid('审计趋势档案包无效');
    return utf8Bytes(encoded);
  } catch {
    invalid('审计趋势档案包无效');
  }
}

function parsePortableCsvRows(input: string): string[][] {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let quoteClosed = false;
  let recordStarted = false;
  const finishField = () => {
    row.push(field);
    field = '';
    quoteClosed = false;
  };
  const finishRecord = () => {
    finishField();
    rows.push(row);
    row = [];
    recordStarted = false;
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else field += character;
      continue;
    }
    if (quoteClosed) {
      if (character === ',') finishField();
      else if (character === '\n') finishRecord();
      else if (character === '\r' && text[index + 1] === '\n') {
        index++;
        finishRecord();
      } else invalid('审计趋势档案 CSV 引号或记录边界无效');
      continue;
    }
    if (character === '"') {
      if (field.length !== 0) invalid('审计趋势档案 CSV 引号位置无效');
      inQuotes = true;
      recordStarted = true;
    } else if (character === ',') {
      finishField();
      recordStarted = true;
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index++;
      else if (character === '\r') invalid('审计趋势档案 CSV 换行无效');
      if (!recordStarted && row.length === 0 && field.length === 0) invalid('审计趋势档案 CSV 不允许空记录');
      finishRecord();
    } else {
      field += character;
      recordStarted = true;
    }
  }
  if (inQuotes) invalid('审计趋势档案 CSV 引号未闭合');
  if (recordStarted || row.length > 0 || field.length > 0 || quoteClosed) finishRecord();
  return rows;
}

function parsePortableCsvBundle(input: string): unknown {
  const rows = parsePortableCsvRows(input);
  if (!rows.length || rows[0].length !== 3 || rows[0][0] !== 'id' || rows[0][1] !== 'name' || rows[0][2] !== 'query_json' ||
      rows.length > AUDIT_TREND_PROFILE_LIMITS.profiles + 1 || rows.some(row => row.length !== 3)) {
    invalid('审计趋势档案 CSV 表头或列数无效');
  }
  const profiles = rows.slice(1).map(([id, name, queryText]) => {
    let query: unknown;
    try {
      query = JSON.parse(queryText) as unknown;
    } catch {
      invalid('审计趋势档案 CSV 筛选 JSON 无效');
    }
    return { id, name, query };
  });
  return { version: 1, scope: 'audit_trend_profile_definitions', profiles };
}

export function parseAuditTrendProfileBundle(input: unknown, nowMs = Date.now()): AuditTrendProfileBundle {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) invalid('审计趋势档案包时间无效');
  let value = input;
  if (typeof input === 'string') {
    if (utf8Bytes(input) > AUDIT_TREND_PROFILE_LIMITS.bundleBytes) invalid('审计趋势档案包超过大小上限');
    let parseAsNdjson = false;
    try {
      value = JSON.parse(input) as unknown;
      parseAsNdjson = isRecord(value) && value.type === 'metadata';
    } catch {
      const csvInput = input.startsWith('\uFEFF') ? input.slice(1) : input;
      if (csvInput.startsWith('id,name,query_json\r\n') || csvInput.startsWith('id,name,query_json\n')) {
        value = parsePortableCsvBundle(input);
      } else parseAsNdjson = true;
    }
    if (parseAsNdjson) {
      const lines = input.split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      if (lines.length < 1 || lines.length > AUDIT_TREND_PROFILE_LIMITS.profiles + 1 || lines.some(line => !line)) {
        invalid('审计趋势档案包 NDJSON 无效');
      }
      const records = lines.map(line => {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          invalid('审计趋势档案包 NDJSON 无效');
        }
      });
      const metadata = records[0];
      if (!isRecord(metadata) || !onlyKeys(metadata, new Set(['type', 'version', 'scope'])) ||
          metadata.type !== 'metadata' || metadata.version !== 1 || metadata.scope !== 'audit_trend_profile_definitions') {
        invalid('审计趋势档案包 NDJSON 元数据无效');
      }
      const profiles = records.slice(1).map(record => {
        if (!isRecord(record) || !onlyKeys(record, new Set(['type', 'id', 'name', 'query'])) || record.type !== 'profile') {
          invalid('审计趋势档案包 NDJSON 条目无效');
        }
        return { id: record.id, name: record.name, query: record.query };
      });
      value = { version: 1, scope: 'audit_trend_profile_definitions', profiles };
    }
  } else if (encodedBundleBytes(input) > AUDIT_TREND_PROFILE_LIMITS.bundleBytes) {
    invalid('审计趋势档案包超过大小上限');
  }
  if (!isRecord(value) || !onlyKeys(value, bundleKeys) || value.version !== 1 ||
      value.scope !== 'audit_trend_profile_definitions' || !Array.isArray(value.profiles) ||
      value.profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles) {
    invalid('审计趋势档案包格式或数量无效');
  }
  const profiles = Array.from(value.profiles, profile => portableProfile(profile, nowMs));
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) invalid('审计趋势档案包包含重复编号');
  profiles.sort((left, right) => left.id.localeCompare(right.id, 'en'));
  const bundle: AuditTrendProfileBundle = { version: 1, scope: 'audit_trend_profile_definitions', profiles };
  if (encodedBundleBytes(bundle) > AUDIT_TREND_PROFILE_LIMITS.bundleBytes) invalid('审计趋势档案包超过大小上限');
  return bundle;
}

export function auditTrendProfileBundle(input: unknown, nowMs = Date.now()): AuditTrendProfileBundle {
  const stored = readAuditTrendProfiles(input, nowMs);
  if (stored.degraded) throw new PublicError('审计趋势档案存储损坏，拒绝导出');
  return parseAuditTrendProfileBundle({ version: 1, scope: 'audit_trend_profile_definitions',
    profiles: stored.state.profiles.map(profile => ({ id: profile.id, name: profile.name, query: profile.query })) }, nowMs);
}

export function auditTrendProfileBundleExport(input: unknown, format: 'json' | 'ndjson' | 'csv' = 'json', nowMs = Date.now(),
  query?: Omit<AuditTrendProfileBundleExportQuery, 'format'>) {
  if (format !== 'json' && format !== 'ndjson' && format !== 'csv') invalid('审计趋势档案导出格式无效');
  let bundle = auditTrendProfileBundle(input, nowMs);
  if (query !== undefined) {
    if (!isRecord(query) || !onlyKeys(query, new Set(['profileIds', 'q'])) || query.q !== null &&
        (typeof query.q !== 'string' || query.q.length < 1 || query.q.length > 128 || query.q.trim() !== query.q ||
          /[\u0000-\u001f\u007f]/.test(query.q)) || query.profileIds !== null &&
        (!validStatisticsProfileIds(query.profileIds) || query.profileIds.length > AUDIT_TREND_PROFILE_LIMITS.profiles)) {
      invalid('审计趋势档案导出筛选无效');
    }
    const byId = new Map(bundle.profiles.map(profile => [profile.id, profile]));
    if (query.profileIds !== null) {
      const missing = query.profileIds.filter(id => !byId.has(id));
      if (missing.length) throw new PublicError('审计趋势档案编号不存在');
    }
    const ids = query.profileIds === null ? null : new Set(query.profileIds);
    const needle = query.q?.toLocaleLowerCase('en-US') ?? null;
    bundle = { ...bundle, profiles: bundle.profiles.filter(profile => (ids === null || ids.has(profile.id)) &&
      (needle === null || profile.id.toLocaleLowerCase('en-US').includes(needle) ||
        profile.name.toLocaleLowerCase('en-US').includes(needle))) };
  }
  let text: string;
  if (format === 'json') text = JSON.stringify(bundle);
  else if (format === 'ndjson') {
    text = [JSON.stringify({ type: 'metadata', version: bundle.version, scope: bundle.scope }),
      ...bundle.profiles.map(profile => JSON.stringify({ type: 'profile', ...profile }))].join('\n') + '\n';
  } else {
    const cell = (value: string) => {
      const safe = /^[\s]*[=+@-]/u.test(value) ? `'${value}` : value;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    text = '\uFEFF' + ['id,name,query_json', ...bundle.profiles.map(profile =>
      [profile.id, profile.name, JSON.stringify(profile.query)].map(cell).join(','))].join('\r\n') + '\r\n';
  }
  if (utf8Bytes(text) > AUDIT_TREND_PROFILE_LIMITS.bundleBytes) invalid('审计趋势档案导出超过大小上限');
  return { filename: `subhub-audit-trend-profiles.${format}`,
    contentType: format === 'json' ? 'application/json; charset=utf-8' :
      format === 'ndjson' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8',
    selectedCount: bundle.profiles.length, text };
}

function renamedAuditTrendProfileId(sourceId: string, reservedIds: Set<string>): string {
  for (let attempt = 1; attempt <= AUDIT_TREND_PROFILE_LIMITS.profiles * 2 + 1; attempt++) {
    const suffix = `-import-${attempt}`;
    const candidate = `${sourceId.slice(0, Math.max(1, AUDIT_TREND_PROFILE_LIMITS.idLength - suffix.length))}${suffix}`;
    if (!reservedIds.has(candidate)) {
      reservedIds.add(candidate);
      return candidate;
    }
  }
  throw new PublicError('导入档案无法分配唯一编号');
}

function planAuditTrendProfileImports(state: AuditTrendProfilesState, incoming: PortableAuditTrendProfile[],
  mode: 'merge' | 'replace', conflictStrategy: AuditTrendProfileImportConflictStrategy): AuditTrendProfileImportPlanEntry[] {
  const existingIds = new Set(state.profiles.map(profile => profile.id));
  const reservedIds = new Set([...existingIds, ...incoming.map(profile => profile.id)]);
  return incoming.map(profile => {
    if (!existingIds.has(profile.id)) return { sourceId: profile.id, targetId: profile.id, action: 'add' };
    if (mode === 'replace' || conflictStrategy === 'overwrite') {
      return { sourceId: profile.id, targetId: profile.id, action: 'overwrite' };
    }
    if (mode === 'merge' && conflictStrategy === 'skip') {
      return { sourceId: profile.id, targetId: profile.id, action: 'skip' };
    }
    if (mode === 'merge' && conflictStrategy === 'rename') {
      return { sourceId: profile.id, targetId: renamedAuditTrendProfileId(profile.id, reservedIds), action: 'rename' };
    }
    return { sourceId: profile.id, targetId: profile.id, action: 'conflict' };
  });
}

export function previewAuditTrendProfileBundleImport(
  stateInput: unknown, bundleInput: unknown, options: AuditTrendProfileBundleImportOptions, nowMs = Date.now(),
): AuditTrendProfileBundleImportPreview {
  if (!isRecord(options) || !onlyKeys(options, new Set(['mode', 'expectedStateRevision', 'confirmed', 'conflictStrategy'])) ||
      options.mode !== 'merge' && options.mode !== 'replace' || !isRevision(options.expectedStateRevision) ||
      options.confirmed !== undefined && typeof options.confirmed !== 'boolean') invalid('审计趋势档案导入选项无效');
  const conflictStrategy = options.conflictStrategy ?? 'reject';
  if (!['reject', 'skip', 'overwrite', 'rename'].includes(conflictStrategy) ||
      options.mode === 'replace' && conflictStrategy !== 'reject') invalid('审计趋势档案冲突策略无效');
  const bundle = parseAuditTrendProfileBundle(bundleInput, nowMs);
  const stored = readAuditTrendProfiles(stateInput, nowMs);
  if (stored.degraded) return { version: 1, scope: 'audit_trend_profile_import_preview', mode: options.mode,
    conflictStrategy, stateRevision: null, canApply: false, issues: ['stored_state_degraded'], incoming: bundle.profiles,
    plannedImports: [], addedIds: [], updatedIds: [], skippedIds: [], renamedIds: [], removedIds: [], conflictingIds: [] };
  const state = stored.state;
  const incoming = bundle.profiles;
  const existing = new Map(state.profiles.map(profile => [profile.id, profile]));
  const incomingById = new Map(incoming.map(profile => [profile.id, profile]));
  const plannedImports = planAuditTrendProfileImports(state, incoming, options.mode, conflictStrategy);
  const addedIds = plannedImports.filter(item => item.action === 'add' || item.action === 'rename').map(item => item.targetId);
  const updatedIds = plannedImports.filter(item => item.action === 'overwrite').map(item => item.targetId);
  const skippedIds = plannedImports.filter(item => item.action === 'skip').map(item => item.sourceId);
  const renamedIds = plannedImports.filter(item => item.action === 'rename')
    .map(item => ({ sourceId: item.sourceId, targetId: item.targetId }));
  const conflictingIds = incoming.filter(profile => existing.has(profile.id)).map(profile => profile.id);
  const removedIds = options.mode === 'replace'
    ? state.profiles.filter(profile => !incomingById.has(profile.id)).map(profile => profile.id).sort((a, b) => a.localeCompare(b, 'en')) : [];
  const issues: string[] = [];
  if (options.expectedStateRevision !== state.revision) issues.push('state_revision_conflict');
  if (options.mode === 'replace' && options.confirmed !== true) issues.push('replace_confirmation_required');
  if (options.mode === 'merge' && options.confirmed !== undefined) invalid('merge 不接受 replace 确认字段');
  if (options.mode === 'merge' && conflictStrategy === 'reject' && conflictingIds.length) issues.push('merge_id_collision');
  if (plannedImports.some(item => item.action === 'overwrite' && existing.get(item.targetId)!.revision >= Number.MAX_SAFE_INTEGER)) {
    issues.push('item_revision_limit');
  }
  const nextCount = options.mode === 'replace' ? incoming.length : state.profiles.length + addedIds.length;
  if (nextCount > AUDIT_TREND_PROFILE_LIMITS.profiles) issues.push('profile_limit');
  if (state.revision >= Number.MAX_SAFE_INTEGER) issues.push('state_revision_limit');
  const hasChanges = options.mode === 'replace' ? state.profiles.length > 0 || incoming.length > 0 :
    plannedImports.some(item => item.action === 'add' || item.action === 'overwrite' || item.action === 'rename');
  if (!hasChanges) issues.push('no_changes');
  return { version: 1, scope: 'audit_trend_profile_import_preview', mode: options.mode, conflictStrategy,
    stateRevision: state.revision, canApply: issues.length === 0, issues, incoming, plannedImports,
    addedIds, updatedIds, skippedIds, renamedIds, removedIds, conflictingIds };
}

export function auditTrendProfileQueryParams(profile: AuditTrendProfile): URLSearchParams {
  const params = new URLSearchParams();
  const query = profile.query;
  params.set('bucket', query.bucket);
  params.set('periods', String(query.periods));
  if (query.compare) params.set('compare', query.compare);
  if (query.deltaDirection) params.set('deltaDirection', query.deltaDirection);
  if (query.minDelta !== null) params.set('minDelta', String(query.minDelta));
  if (query.action) params.set('action', query.action);
  if (query.actions) params.set('actions', query.actions.join(','));
  if (query.actionPrefix) params.set('actionPrefix', query.actionPrefix);
  if (query.outcome) params.set('outcome', query.outcome);
  if (query.outcomes) params.set('outcomes', query.outcomes.join(','));
  if (query.status !== null) params.set('status', String(query.status));
  if (query.statuses) params.set('statuses', query.statuses.join(','));
  if (query.statusClass) params.set('statusClass', query.statusClass);
  if (query.seriesBy) params.set('seriesBy', query.seriesBy);
  if (query.seriesLimit !== undefined) params.set('seriesLimit', String(query.seriesLimit));
  return params;
}

function auditEntryMatchesProfile(entry: AuditEntry, query: AuditTrendQuery): boolean {
  return (query.action === null || entry.action === query.action) &&
    (query.actions === null || query.actions.includes(entry.action)) &&
    (query.actionPrefix === null || entry.action.startsWith(query.actionPrefix)) &&
    (query.outcome === null || entry.outcome === query.outcome) &&
    (query.outcomes === null || query.outcomes.includes(entry.outcome)) &&
    (query.status === null || entry.status === query.status) &&
    (query.statuses === null || query.statuses.includes(entry.status)) &&
    (query.statusClass === null || `${Math.floor(entry.status / 100)}xx` === query.statusClass);
}

function auditEntrySignature(entry: Pick<AuditEntry, 'id' | 'at' | 'action' | 'status' | 'outcome'>): string {
  return JSON.stringify([entry.id, entry.at, entry.action, entry.status, entry.outcome]);
}

function verifiedAuditEntrySignatures(input: unknown, nowMs: number, retentionMs: number): Set<string> {
  const envelope = isRecord(input) && Object.keys(input).every(key => ['version', 'sequence', 'entries'].includes(key)) &&
    input.version === 1 && Number.isSafeInteger(input.sequence) && Number(input.sequence) >= 0 && Array.isArray(input.entries);
  const values = envelope ? (input as { entries: unknown[] }).entries : Array.isArray(input) ? input : [];
  const allowedKeys = new Set(['id', 'at', 'action', 'status', 'actor', 'outcome']);
  const verified = new Set<string>();
  for (const value of values) {
    if (!isRecord(value) || Object.keys(value).some(key => !allowedKeys.has(key)) ||
        !Number.isSafeInteger(value.id) || Number(value.id) < 1 || typeof value.at !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.at) ||
        !Number.isSafeInteger(value.status) || Number(value.status) < 100 || Number(value.status) > 599 ||
        typeof value.action !== 'string' || !isAuditedAction(value.action) || value.actor !== 'admin') continue;
    const at = Date.parse(value.at);
    const expectedOutcome = Number(value.status) < 400 ? 'success' : Number(value.status) < 500 ? 'rejected' : 'failed';
    if (!Number.isFinite(at) || at > nowMs || at <= nowMs - retentionMs ||
        new Date(at).toISOString() !== value.at || value.outcome !== expectedOutcome) continue;
    verified.add(auditEntrySignature({ id: Number(value.id), at: value.at, action: value.action,
      status: Number(value.status), outcome: value.outcome as AuditEntry['outcome'] }));
  }
  return verified;
}

function profileDailyTrend(profile: AuditTrendProfile, auditInput: unknown, nowMs: number,
  retentionMs: number): AuditTrendProfileDailyTrend {
  const params = auditTrendProfileQueryParams(profile);
  params.set('bucket', 'day');
  params.set('periods', '7');
  params.delete('compare');
  params.delete('deltaDirection');
  params.delete('minDelta');
  const query = parseAuditTrendQuery(params, nowMs);
  const report = auditTrendReport(auditInput, query, nowMs, retentionMs);
  const series = report.series.map(row => {
    const periodQuery = { ...query, periods: 1, from: Date.parse(row.from), through: Date.parse(row.through) };
    const period = auditTrendReport(auditInput, periodQuery, nowMs, retentionMs);
    return { ...row, partial: period.partial };
  });
  return { window: { ...report.window, bucket: 'day' }, series, totals: report.totals,
    partial: series.some(row => row.partial), coverage: report.coverage };
}

export function auditTrendProfileStatistics(profileInput: unknown, auditInput: unknown, nowMs = Date.now(),
  retentionMs = AUDIT_RETENTION_MS) {
  if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) invalid('审计趋势保留时间无效');
  const profiles = readAuditTrendProfiles(profileInput, nowMs);
  const audit = normalizeAuditLog(auditInput, nowMs, retentionMs);
  const verifiedEntries = verifiedAuditEntrySignatures(auditInput, nowMs, retentionMs);
  const statistics = profiles.state.profiles.map(profile => {
    const query = parseAuditTrendQuery(auditTrendProfileQueryParams(profile), nowMs);
    const report = auditTrendReport(auditInput, query, nowMs, retentionMs);
    const matching = audit.entries.filter(entry => {
      const at = Date.parse(entry.at);
      return verifiedEntries.has(auditEntrySignature(entry)) && at >= query.from && at <= query.through &&
        auditEntryMatchesProfile(entry, query);
    });
    const last = matching.reduce<AuditEntry | null>((latest, entry) =>
      latest === null || entry.id > latest.id ? entry : latest, null);
    return { id: profile.id, name: profile.name, revision: profile.revision,
      dailyTrend: profileDailyTrend(profile, auditInput, nowMs, retentionMs),
      window: report.window, matchingEntries: report.coverage.matchedEntries,
      failureRatePercentage: report.coverage.matchedEntries === 0 ? null :
        roundedPercentage(report.totals.byOutcome.failed / report.coverage.matchedEntries * 100),
      byOutcome: report.totals.byOutcome, byStatus: report.totals.byStatus,
      lastMatch: last ? { id: last.id, at: last.at, action: last.action, status: last.status, outcome: last.outcome } : null,
      partial: report.partial, coverage: { retainedEntries: report.coverage.retainedEntries,
        matchedEntries: report.coverage.matchedEntries, malformed: report.coverage.malformed,
        truncated: report.coverage.truncated, sequenceGapCount: report.coverage.sequenceGapCount,
        sampleFrom: report.coverage.sampleFrom, sampleThrough: report.coverage.sampleThrough,
        retentionDays: report.coverage.retentionDays, maxEntries: report.coverage.maxEntries } };
  });
  return { scope: 'retained_audit_trend_profile_statistics' as const,
    generatedAt: new Date(nowMs).toISOString(), stateRevision: profiles.state.revision,
    degraded: profiles.degraded, auditRetainedEntries: audit.entries.length, statistics };
}

export function auditTrendProfileBatchStatistics(
  profileInput: unknown, auditInput: unknown, query: AuditTrendProfileBatchStatisticsQuery, nowMs = Date.now(),
  retentionMs = AUDIT_RETENTION_MS,
) {
  if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) invalid('审计趋势保留时间无效');
  validateStatisticsDays(query.days);
  if (!validStatisticsProfileIds(query.profileIds)) invalid('审计趋势档案批量统计编号筛选无效');
  const profilesRead = readAuditTrendProfiles(profileInput, nowMs);
  if (profilesRead.degraded) throw new PublicError('审计趋势档案存储损坏，拒绝批量统计');
  const requested = query.profileIds === null ? null : new Set(query.profileIds);
  const profiles = profilesRead.state.profiles.filter(profile => requested === null || requested.has(profile.id));
  const foundIds = new Set(profiles.map(profile => profile.id));
  const missingProfileIds = query.profileIds?.filter(id => !foundIds.has(id)) ?? [];
  const trendParams = new URLSearchParams({ bucket: 'day', periods: String(query.days) });
  const trendQuery = parseAuditTrendQuery(trendParams, nowMs);
  const integrity = auditTrendReport(auditInput, trendQuery, nowMs, retentionMs);
  const audit = normalizeAuditLog(auditInput, nowMs, retentionMs);
  const verified = verifiedAuditEntrySignatures(auditInput, nowMs, retentionMs);
  const profileQueries = profiles.map(profile => parseAuditTrendQuery(auditTrendProfileQueryParams(profile), nowMs));
  const matchingEntries = audit.entries.filter(entry => {
    const signature = auditEntrySignature(entry);
    if (!verified.has(signature)) return false;
    const at = Date.parse(entry.at);
    if (at < trendQuery.from || at > trendQuery.through) return false;
    return profileQueries.some(profileQuery => at >= profileQuery.from && at <= profileQuery.through &&
      auditEntryMatchesProfile(entry, profileQuery));
  });
  const union = auditTrendReport(matchingEntries, trendQuery, nowMs, retentionMs);
  const series = union.series.map(row => {
    const periodQuery = { ...trendQuery, periods: 1, from: Date.parse(row.from), through: Date.parse(row.through) };
    const integrityPeriod = auditTrendReport(auditInput, periodQuery, nowMs, retentionMs);
    return { ...row, partial: integrityPeriod.partial };
  });
  return { version: 1 as const, scope: 'retained_audit_trend_profile_batch_statistics' as const,
    generatedAt: new Date(nowMs).toISOString(), stateRevision: profilesRead.state.revision,
    window: integrity.window, semantics: 'distinct_audit_entry_union' as const,
    selection: { requestedProfileIds: query.profileIds, profileCount: profiles.length,
      profileIds: profiles.map(profile => profile.id), missingProfileIds },
    partial: integrity.partial, totals: union.totals, series,
    coverage: { ...integrity.coverage, matchedEntries: union.coverage.matchedEntries } };
}

function validStatisticsProfileIds(profileIds: string[] | null): boolean {
  return profileIds === null || Array.isArray(profileIds) && profileIds.length > 0 &&
    profileIds.length <= AUDIT_TREND_PROFILE_LIMITS.profiles &&
    profileIds.every(id => typeof id === 'string' && idPattern.test(id)) && new Set(profileIds).size === profileIds.length;
}

function totalDailyTrendRows(rows: Array<AuditTrendBucketRow & { partial: boolean }>): AuditTrendCounts {
  const byOutcome = { success: 0, rejected: 0, failed: 0 };
  const byStatus = new Map<string, number>();
  const byAction = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    total += row.total;
    byOutcome.success += row.byOutcome.success;
    byOutcome.rejected += row.byOutcome.rejected;
    byOutcome.failed += row.byOutcome.failed;
    for (const { key, count } of row.byStatus) byStatus.set(key, (byStatus.get(key) ?? 0) + count);
    for (const { key, count } of row.byAction) byAction.set(key, (byAction.get(key) ?? 0) + count);
  }
  return { total, byOutcome,
    byStatus: [...byStatus].sort(([left], [right]) => Number(left) - Number(right)).map(([key, count]) => ({ key, count })),
    byAction: [...byAction].sort(([left], [right]) => left.localeCompare(right)).map(([key, count]) => ({ key, count })) };
}

export function limitAuditTrendProfileStatisticsDays(
  statistics: ReturnType<typeof auditTrendProfileStatistics>, days: number,
  trendFilter: AuditTrendProfileStatisticsTrendFilter | null = null, trendMetric: AuditTrendProfileOutcome | null = null,
  trendMethod: AuditTrendProfileTrendMethod = 'endpoints',
  anomaly: AuditTrendProfileAnomalyOptions | null = null,
  nowMs = Date.now(),
): ReturnType<typeof auditTrendProfileStatistics> & { trendFilter?: AuditTrendProfileStatisticsTrendFilter;
  statistics: Array<ReturnType<typeof auditTrendProfileStatistics>['statistics'][number] & {
    trendEvaluation?: AuditTrendProfileTrendEvaluation;
    anomalies?: AuditTrendProfileAnomaly[];
    anomalyAssessment?: { direction: AuditTrendProfileAnomalyDirection; outcome: AuditTrendProfileOutcome;
      thresholdPercentagePoints: number; minEntries: number; evaluatedPairs: number;
      skippedPairs: { missingDay: number; incompleteEvidence: number; insufficientSamples: number } };
  }> } {
  validateStatisticsDays(days);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) invalid('审计趋势档案统计时间无效');
  if (trendFilter !== null && (!trendFilter || !['rising', 'falling', 'stable', 'unknown'].includes(trendFilter.direction) ||
      !Number.isSafeInteger(trendFilter.thresholdPercentagePoints) || trendFilter.thresholdPercentagePoints < 0 ||
      trendFilter.thresholdPercentagePoints > 100)) invalid('审计趋势档案趋势筛选无效');
  if (anomaly !== null && (!anomaly || !['spike', 'drop', 'any'].includes(anomaly.direction) ||
      !['success', 'rejected', 'failed'].includes(anomaly.outcome) ||
      !Number.isSafeInteger(anomaly.thresholdPercentagePoints) || anomaly.thresholdPercentagePoints < 1 ||
      anomaly.thresholdPercentagePoints > 100 || !Number.isSafeInteger(anomaly.minEntries) ||
      anomaly.minEntries < 1 || anomaly.minEntries > 200)) invalid('审计趋势档案异常筛选无效');
  type StatisticsEntry = ReturnType<typeof auditTrendProfileStatistics>['statistics'][number] &
    { trendEvaluation?: AuditTrendProfileTrendEvaluation };
  const evaluated: StatisticsEntry[] = statistics.statistics.map(profile => {
    const series = profile.dailyTrend.series.slice(-days);
    const totals = totalDailyTrendRows(series);
    const first = series[0];
    const last = series[series.length - 1];
    if (!first || !last) invalid('审计趋势档案统计窗口无效');
    const dailyTrend = { ...profile.dailyTrend,
      window: { ...profile.dailyTrend.window, periods: series.length, from: first.from, through: last.through },
      series, totals, partial: series.some(row => row.partial),
      coverage: { ...profile.dailyTrend.coverage, matchedEntries: totals.total } };
    const trendEvaluation = trendFilter === null && trendMetric === null && trendMethod === 'endpoints' ? undefined :
      evaluateAuditTrendProfileDailyTrend(dailyTrend, trendFilter?.thresholdPercentagePoints ?? 0,
        trendMetric ?? 'failed', trendMethod);
    const anomalies = anomaly === null ? null : evaluateAdjacentDayAnomalies(series, anomaly, nowMs);
    return { ...profile, dailyTrend, reliabilityScore: scoreAuditTrendProfileReliability(dailyTrend, nowMs),
      ...(trendEvaluation ? { trendEvaluation } : {}),
      ...(anomalies === null ? {} : { anomalies: anomalies.matches, anomalyAssessment: anomalies.assessment }) };
  });
  const result = trendFilter === null ? evaluated : evaluated.filter(profile =>
    profile.trendEvaluation?.direction === trendFilter.direction);
  return { ...statistics, ...(trendFilter === null ? {} : { trendFilter: { ...trendFilter } }), statistics: result };
}

export interface AuditTrendProfileReliabilityScore {
  score: number | null;
  sampleEntries: number;
  completeDays: number;
  confidence: 'high' | 'medium' | 'insufficient';
  reason: 'insufficient_complete_days' | 'insufficient_samples' | 'no_samples' | null;
  from: string | null;
  through: string | null;
}

function scoreAuditTrendProfileReliability(dailyTrend: AuditTrendProfileDailyTrend, nowMs: number): AuditTrendProfileReliabilityScore {
  const complete = dailyTrend.series.filter(day => {
    if (day.partial || !/^\d{4}-\d{2}-\d{2}$/.test(day.period)) return false;
    const start = Date.parse(`${day.period}T00:00:00.000Z`);
    if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== day.period) return false;
    const from = new Date(start).toISOString(), through = new Date(start + DAY_MS - 1).toISOString();
    return day.from === from && day.through === through && Date.parse(through) <= nowMs;
  });
  const totals = complete.reduce((result, day) => ({ success: result.success + day.byOutcome.success,
    entries: result.entries + day.total }), { success: 0, entries: 0 });
  const base = { sampleEntries: totals.entries, completeDays: complete.length,
    from: complete[0]?.period ?? null, through: complete.at(-1)?.period ?? null };
  if (complete.length < 3) return { ...base, score: null, confidence: 'insufficient', reason: 'insufficient_complete_days' };
  if (totals.entries === 0) return { ...base, score: null, confidence: 'insufficient', reason: 'no_samples' };
  if (totals.entries < 10) return { ...base, score: null, confidence: 'insufficient', reason: 'insufficient_samples' };
  return { ...base, score: Math.round(totals.success * 10_000 / totals.entries) / 100,
    confidence: totals.entries >= 50 ? 'high' : 'medium', reason: null };
}

function evaluateAdjacentDayAnomalies(series: Array<AuditTrendBucketRow & { partial: boolean }>,
  options: AuditTrendProfileAnomalyOptions, nowMs: number) {
  const anomalies: AuditTrendProfileAnomaly[] = [];
  const skippedPairs = { missingDay: 0, incompleteEvidence: 0, insufficientSamples: 0 };
  let evaluatedPairs = 0;
  for (let index = 1; index < series.length; index++) {
    const previous = series[index - 1];
    const current = series[index];
    if (Date.parse(current.from) - Date.parse(previous.from) !== 86_400_000) {
      skippedPairs.missingDay++;
      continue;
    }
    if (previous.partial || current.partial || Date.parse(previous.through) > nowMs || Date.parse(current.through) > nowMs) {
      skippedPairs.incompleteEvidence++;
      continue;
    }
    if (previous.total < options.minEntries || current.total < options.minEntries) {
      skippedPairs.insufficientSamples++;
      continue;
    }
    evaluatedPairs++;
    const previousRate = previous.byOutcome[options.outcome] / previous.total * 100;
    const currentRate = current.byOutcome[options.outcome] / current.total * 100;
    const previousRatePercentage = roundedPercentage(previousRate);
    const currentRatePercentage = roundedPercentage(currentRate);
    const changePercentagePoints = roundedPercentage(currentRate - previousRate);
    const direction = changePercentagePoints >= options.thresholdPercentagePoints ? 'spike' :
      changePercentagePoints <= -options.thresholdPercentagePoints ? 'drop' : null;
    if (direction === null || options.direction !== 'any' && options.direction !== direction) continue;
    anomalies.push({ previousPeriod: previous.period, currentPeriod: current.period, outcome: options.outcome,
      previousEntries: previous.total, currentEntries: current.total, previousRatePercentage, currentRatePercentage,
      changePercentagePoints, direction });
  }
  return { matches: anomalies, assessment: { direction: options.direction, outcome: options.outcome,
    thresholdPercentagePoints: options.thresholdPercentagePoints, minEntries: options.minEntries,
    evaluatedPairs, skippedPairs } };
}

type SelectableTrendProfileStatistics = {
  id: string;
  name: string;
  matchingEntries: number;
  partial: boolean;
  reliabilityScore?: AuditTrendProfileReliabilityScore;
  byOutcome: { success: number; rejected: number; failed: number };
  byStatus: Array<{ key: string; count: number }>;
  anomalies?: Array<{ direction: 'spike' | 'drop' }>;
  dailyTrend?: { series: Array<{ period?: string; through?: string; partial: boolean; total?: number;
    byOutcome?: Record<string, number> }> };
};

export function selectAuditTrendProfileStatistics<Profile extends SelectableTrendProfileStatistics>(
  profiles: Profile[], query: AuditTrendProfileStatisticsQuery, nowMs = Date.now(),
) {
  if (query.anomalyDirection !== null && !['spike', 'drop', 'any'].includes(query.anomalyDirection) ||
      query.minAnomalies !== null && (!Number.isSafeInteger(query.minAnomalies) || query.minAnomalies < 1 ||
        query.minAnomalies > 6 || query.anomalyDirection === null)) {
    invalid('审计趋势档案异常筛选无效');
  }
  if (query.minCompleteDays !== null && (!Number.isSafeInteger(query.minCompleteDays) || query.minCompleteDays < 0 ||
      query.minCompleteDays > query.days)) invalid('审计趋势档案完整覆盖日筛选无效');
  if (query.dailyRate !== null && (!query.dailyRate || !['success', 'rejected', 'failed'].includes(query.dailyRate.outcome) ||
      !Number.isSafeInteger(query.dailyRate.minimumPercentage) || query.dailyRate.minimumPercentage < 0 ||
      query.dailyRate.minimumPercentage > 100 || !Number.isSafeInteger(query.dailyRate.minimumDays) ||
      query.dailyRate.minimumDays < 1 || query.dailyRate.minimumDays > query.days)) {
    invalid('审计趋势档案日结果率筛选无效');
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    invalid('审计趋势档案统计时间无效');
  }
  const completeDays = (profile: Profile) => Array.isArray(profile.dailyTrend?.series)
    ? profile.dailyTrend.series.filter(day => day.partial === false).length : 0;
  const dayHasEnded = (day: NonNullable<Profile['dailyTrend']>['series'][number]) => {
    if (typeof day.period !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.period)) return false;
    const start = Date.parse(`${day.period}T00:00:00.000Z`);
    if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== day.period) return false;
    const through = start + 86_400_000 - 1;
    if (day.through !== undefined && day.through !== new Date(through).toISOString()) return false;
    return through <= nowMs;
  };
  const matchingDailyRateDays = (profile: Profile) => (profile.dailyTrend?.series ?? []).filter(day => {
    if (day.partial !== false || !dayHasEnded(day) || !Number.isSafeInteger(day.total) || Number(day.total) <= 0 || !day.byOutcome) return false;
    const count = day.byOutcome[query.dailyRate!.outcome];
    return Number.isSafeInteger(count) && Number(count) >= 0 && Number(count) <= Number(day.total) &&
      Number(count) * 100 >= query.dailyRate!.minimumPercentage * Number(day.total);
  }).length;
  const selected = profiles.filter(profile =>
    (query.profileIds === null || query.profileIds.includes(profile.id)) &&
    (query.minMatchingEntries === null || profile.matchingEntries >= query.minMatchingEntries) &&
    (query.maxMatchingEntries === null || profile.matchingEntries <= query.maxMatchingEntries) &&
    (query.minSuccessEntries === null || profile.byOutcome.success >= query.minSuccessEntries) &&
    (query.minRejectedEntries === null || profile.byOutcome.rejected >= query.minRejectedEntries) &&
    (query.minFailedEntries === null || profile.byOutcome.failed >= query.minFailedEntries) &&
    (query.minFailureRatePercentage === null || profile.matchingEntries > 0 &&
      profile.byOutcome.failed / profile.matchingEntries * 100 >= query.minFailureRatePercentage) &&
    (query.minReliabilityScore === undefined || query.minReliabilityScore === null || profile.reliabilityScore?.score !== null &&
      profile.reliabilityScore?.score !== undefined && profile.reliabilityScore.score >= query.minReliabilityScore) &&
    (query.statusClass === null || profile.byStatus.filter(row => row.key.startsWith(query.statusClass![0]))
      .reduce((total, row) => total + row.count, 0) >= (query.minStatusEntries ?? 1)) &&
    (query.partial === null || profile.partial === (query.partial === 'partial')) &&
    (query.minCompleteDays === null || completeDays(profile) >= query.minCompleteDays) &&
    (query.dailyRate === null || matchingDailyRateDays(profile) >= query.dailyRate.minimumDays) &&
    (query.anomalyDirection === null || (profile.anomalies ?? []).filter(anomaly =>
      query.anomalyDirection === 'any' || anomaly.direction === query.anomalyDirection).length >= (query.minAnomalies ?? 1)));
  if (query.sortBy !== null) {
    const direction = query.order === 'desc' ? -1 : 1;
    selected.sort((left, right) => {
      const field = query.sortBy!;
      const leftValue = field === 'id' ? left.id : field === 'name' ? left.name : field === 'reliabilityScore' ?
        left.reliabilityScore?.score ?? null :
        field === 'matchingEntries' ? left.matchingEntries : field === 'failureRate' ?
          left.matchingEntries === 0 ? null : left.byOutcome.failed / left.matchingEntries : left.byOutcome[field];
      const rightValue = field === 'id' ? right.id : field === 'name' ? right.name : field === 'reliabilityScore' ?
        right.reliabilityScore?.score ?? null :
        field === 'matchingEntries' ? right.matchingEntries : field === 'failureRate' ?
          right.matchingEntries === 0 ? null : right.byOutcome.failed / right.matchingEntries : right.byOutcome[field];
      if (leftValue === null || rightValue === null) {
        if (leftValue === null && rightValue !== null) return 1;
        if (rightValue === null && leftValue !== null) return -1;
        return left.id.localeCompare(right.id, 'en');
      }
      const comparison = typeof leftValue === 'string' && typeof rightValue === 'string'
        ? leftValue.localeCompare(rightValue, 'en') : Number(leftValue) - Number(rightValue);
      return comparison === 0 ? left.id.localeCompare(right.id, 'en') : comparison * direction;
    });
  }
  const total = selected.length;
  const page = selected.slice(query.offset, query.offset + query.limit);
  return { statistics: page, total, offset: query.offset, limit: query.limit,
    nextOffset: query.offset + page.length < total ? query.offset + page.length : null };
}

function roundedPercentage(value: number): number {
  return Math.round(value * 10) / 10;
}

export function evaluateAuditTrendProfileDailyTrend(
  dailyTrend: AuditTrendProfileDailyTrend, thresholdPercentagePoints: number, outcome: AuditTrendProfileOutcome = 'failed',
  method: AuditTrendProfileTrendMethod = 'endpoints',
): AuditTrendProfileTrendEvaluation {
  if (!Number.isSafeInteger(thresholdPercentagePoints) || thresholdPercentagePoints < 0 || thresholdPercentagePoints > 100 ||
      !['success', 'rejected', 'failed'].includes(outcome) || !['endpoints', 'split-average'].includes(method)) {
    invalid('审计趋势档案趋势阈值无效');
  }
  const series = dailyTrend.series;
  const complete = series.filter(row => !row.partial);
  const base = { outcome, method, thresholdPercentagePoints, completeBuckets: complete.length,
    from: complete[0]?.period ?? null, through: complete.at(-1)?.period ?? null };
  const unknown = (reason: NonNullable<AuditTrendProfileTrendEvaluation['reason']>): AuditTrendProfileTrendEvaluation => ({
    direction: 'unknown', ...base, firstRatePercentage: null, lastRatePercentage: null,
    baselineRatePercentage: null, comparisonRatePercentage: null,
    firstFailureRatePercentage: null, lastFailureRatePercentage: null,
    changePercentagePoints: null, reason,
  });
  if (series.some(row => row.partial)) return unknown('incomplete_bucket');
  if (complete.length < (method === 'split-average' ? 4 : 2)) return unknown('insufficient_complete_days');
  if (complete.every(row => row.total === 0)) return unknown('no_samples');
  const first = complete[0];
  const last = complete.at(-1)!;
  if (method === 'endpoints' && (first.total === 0 || last.total === 0)) return unknown('zero_denominator');
  const dailyRate = (row: typeof first, selectedOutcome: AuditTrendProfileOutcome) => row.total === 0
    ? null : roundedPercentage(row.byOutcome[selectedOutcome] * 100 / row.total);
  const firstRate = dailyRate(first, outcome);
  const lastRate = dailyRate(last, outcome);
  const firstFailureRate = dailyRate(first, 'failed');
  const lastFailureRate = dailyRate(last, 'failed');
  const splitIndex = method === 'split-average' ? Math.floor(complete.length / 2) : complete.length - 1;
  const baselineRows = method === 'split-average' ? complete.slice(0, splitIndex) : [first];
  const comparisonRows = method === 'split-average' ? complete.slice(splitIndex) : [last];
  const rateFor = (rows: typeof complete) => {
    const total = rows.reduce((sum, row) => sum + row.total, 0);
    return total === 0 ? null : roundedPercentage(rows.reduce((sum, row) => sum + row.byOutcome[outcome], 0) * 100 / total);
  };
  const baselineRate = rateFor(baselineRows);
  const comparisonRate = rateFor(comparisonRows);
  if (baselineRate === null || comparisonRate === null) return { direction: 'unknown', ...base,
    firstRatePercentage: firstRate, lastRatePercentage: lastRate,
    baselineRatePercentage: baselineRate, comparisonRatePercentage: comparisonRate,
    firstFailureRatePercentage: firstFailureRate, lastFailureRatePercentage: lastFailureRate,
    changePercentagePoints: null, reason: 'zero_denominator' };
  const change = roundedPercentage(comparisonRate - baselineRate);
  const direction: AuditTrendProfileStatisticsDirection = change > thresholdPercentagePoints ? 'rising' :
    change < -thresholdPercentagePoints ? 'falling' : 'stable';
  return { direction, ...base, firstRatePercentage: firstRate, lastRatePercentage: lastRate,
    baselineRatePercentage: baselineRate, comparisonRatePercentage: comparisonRate,
    firstFailureRatePercentage: firstFailureRate, lastFailureRatePercentage: lastFailureRate,
    changePercentagePoints: change, reason: null };
}

function parseStoredProfile(value: unknown, nowMs: number): AuditTrendProfile | null {
  if (!isRecord(value) || !onlyKeys(value, profileKeys) || typeof value.id !== 'string' ||
      value.id.length > AUDIT_TREND_PROFILE_LIMITS.idLength || !idPattern.test(value.id) || !validName(value.name) ||
      !isItemRevision(value.revision) || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) < 0 ||
      Number(value.createdAt) > nowMs || !Number.isSafeInteger(value.updatedAt) ||
      Number(value.updatedAt) < Number(value.createdAt) || Number(value.updatedAt) > nowMs) return null;
  try {
    return { id: value.id, name: value.name, query: normalizeAuditTrendProfileQuery(value.query, nowMs),
      revision: Number(value.revision), createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt) };
  } catch {
    return null;
  }
}

export function readAuditTrendProfiles(input: unknown, nowMs = Date.now()): AuditTrendProfilesRead {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    return { state: emptyState(), degraded: true };
  }
  if (input === null || input === undefined) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !onlyKeys(input, stateKeys) || input.version !== 1 || !isRevision(input.revision) ||
      !Array.isArray(input.profiles) || input.profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles) {
    return { state: emptyState(), degraded: true };
  }
  const profiles: AuditTrendProfile[] = [];
  for (const value of input.profiles) {
    const profile = parseStoredProfile(value, nowMs);
    if (!profile || profile.revision > Number(input.revision) || profiles.some(item => item.id === profile.id)) {
      return { state: emptyState(), degraded: true };
    }
    profiles.push(profile);
  }
  return { state: { version: 1, revision: Number(input.revision), profiles }, degraded: false };
}

function expectedRevision(value: unknown): number {
  if (!isRevision(value)) invalid();
  return value;
}

function expectedItemRevision(value: unknown): number {
  if (!isItemRevision(value)) invalid();
  return value;
}

export function updateAuditTrendProfiles(input: unknown, command: unknown, nowMs = Date.now()) {
  const read = readAuditTrendProfiles(input, nowMs);
  if (read.degraded) throw new PublicError('审计趋势档案存储损坏，拒绝写入');
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || !isRecord(command) ||
      !['create', 'create-many', 'update', 'delete', 'update-many', 'delete-many', 'import'].includes(String(command.action))) invalid();
  const action = command.action as 'create' | 'create-many' | 'update' | 'delete' | 'update-many' | 'delete-many' | 'import';
  const allowed = action === 'create' ? createKeys : action === 'create-many' ? createManyKeys : action === 'update' ? updateKeys : action === 'delete' ? deleteKeys :
    action === 'update-many' ? updateManyKeys : action === 'delete-many' ? deleteManyKeys : importKeys;
  if (!onlyKeys(command, allowed)) invalid();
  const state = read.state;
  if (expectedRevision(command.expectedStateRevision) !== state.revision) {
    throw new PublicError('审计趋势档案状态版本冲突');
  }
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计趋势档案状态版本已达上限');
  if (action === 'import') {
    if (command.mode !== 'merge' && command.mode !== 'replace') invalid('审计趋势档案导入模式无效');
    const mode = command.mode;
    const preview = previewAuditTrendProfileBundleImport(state, command.bundle, {
      mode, expectedStateRevision: Number(command.expectedStateRevision),
      ...(Object.hasOwn(command, 'conflictStrategy') ?
        { conflictStrategy: command.conflictStrategy as AuditTrendProfileImportConflictStrategy } : {}),
      ...(Object.hasOwn(command, 'confirmed') ? { confirmed: command.confirmed as boolean } : {}),
    }, nowMs);
    if (!preview.canApply) {
      const messages: Record<string, string> = { state_revision_conflict: '审计趋势档案状态版本冲突',
        replace_confirmation_required: '替换导入必须显式确认', merge_id_collision: '导入档案编号与现有档案冲突',
        item_revision_limit: '被覆盖档案版本已达上限', profile_limit: '审计趋势档案数量已达上限',
        state_revision_limit: '审计趋势档案状态版本已达上限',
        no_changes: '审计趋势档案导入没有变更' };
      throw new PublicError(messages[preview.issues[0]] ?? '审计趋势档案导入不可应用');
    }
    const incomingById = new Map(preview.incoming.map(profile => [profile.id, profile]));
    const existing = new Map(state.profiles.map(profile => [profile.id, profile]));
    let nextProfiles: AuditTrendProfile[];
    if (mode === 'replace') {
      nextProfiles = preview.incoming.map(profile => ({ ...profile, revision: 1, createdAt: nowMs, updatedAt: nowMs }));
    } else {
      const replacements = new Map<string, AuditTrendProfile>();
      const additions: AuditTrendProfile[] = [];
      for (const planned of preview.plannedImports) {
        if (planned.action === 'skip' || planned.action === 'conflict') continue;
        const source = incomingById.get(planned.sourceId)!;
        if (planned.action === 'overwrite') {
          const current = existing.get(planned.targetId)!;
          replacements.set(current.id, { ...current, name: source.name, query: source.query,
            revision: current.revision + 1, updatedAt: nowMs });
        } else {
          additions.push({ ...source, id: planned.targetId, revision: 1, createdAt: nowMs, updatedAt: nowMs });
        }
      }
      nextProfiles = [...state.profiles.map(profile => replacements.get(profile.id) ?? profile), ...additions];
    }
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1, profiles: nextProfiles };
    const result: Record<string, unknown> = { action, mode, addedIds: preview.addedIds, updatedIds: preview.updatedIds,
      removedIds: preview.removedIds, stateRevision: next.revision };
    if (Object.hasOwn(command, 'conflictStrategy')) {
      result.conflictStrategy = preview.conflictStrategy;
      result.skippedIds = preview.skippedIds;
      result.renamedIds = preview.renamedIds;
    }
    return { state: next, result };
  }
  if (action === 'create-many') {
    if (command.confirmed !== true || !Array.isArray(command.profiles) || command.profiles.length < 1 ||
        command.profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles) {
      invalid('批量创建审计趋势档案必须确认并限制在 1–32 项');
    }
    const created = command.profiles.map(value => {
      if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'name', 'query'])) || typeof value.id !== 'string' ||
          value.id.length > AUDIT_TREND_PROFILE_LIMITS.idLength || !idPattern.test(value.id) || !validName(value.name)) {
        invalid('批量创建审计趋势档案参数无效');
      }
      return { id: value.id, name: value.name,
        query: normalizeAuditTrendProfileQuery(value.query, nowMs), revision: 1, createdAt: nowMs, updatedAt: nowMs };
    });
    const createdIds = new Set(created.map(profile => profile.id));
    if (createdIds.size !== created.length) invalid('批量创建审计趋势档案包含重复编号');
    if (created.some(profile => state.profiles.some(current => current.id === profile.id))) {
      throw new PublicError('批量创建审计趋势档案编号已存在');
    }
    if (state.profiles.length + created.length > AUDIT_TREND_PROFILE_LIMITS.profiles) {
      throw new PublicError('审计趋势档案数量已达上限');
    }
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
      profiles: [...state.profiles, ...created] };
    return { state: next, result: { action, created, stateRevision: next.revision } };
  }
  if (action === 'update-many') {
    if (command.confirmed !== true || !Array.isArray(command.profiles) || command.profiles.length < 1 ||
        command.profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles) invalid('批量更新审计趋势档案必须确认并限制在 1–32 项');
    const requests = command.profiles.map(value => {
      if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'expectedRevision', 'name', 'query'])) ||
          typeof value.id !== 'string' || !idPattern.test(value.id) || !isItemRevision(value.expectedRevision) ||
          !Object.hasOwn(value, 'name') && !Object.hasOwn(value, 'query')) invalid('批量更新审计趋势档案参数无效');
      const name = Object.hasOwn(value, 'name') ? value.name : undefined;
      const query = Object.hasOwn(value, 'query') ? normalizeAuditTrendProfileQuery(value.query, nowMs) : undefined;
      if (name !== undefined && !validName(name)) invalid('批量更新审计趋势档案名称无效');
      return { id: value.id, expectedRevision: Number(value.expectedRevision), name, query };
    });
    if (new Set(requests.map(request => request.id)).size !== requests.length) {
      invalid('批量更新审计趋势档案包含重复编号');
    }
    const changed: AuditTrendProfile[] = [];
    const unchangedIds: string[] = [];
    const replacements = new Map<string, AuditTrendProfile>();
    for (const request of requests) {
      const current = state.profiles.find(profile => profile.id === request.id);
      if (!current) throw new PublicError('审计趋势档案编号不存在');
      if (current.revision !== request.expectedRevision) throw new PublicError('审计趋势档案版本冲突');
      const name = request.name === undefined ? current.name : request.name;
      const query = request.query === undefined ? current.query : request.query;
      if (name === current.name && JSON.stringify(query) === JSON.stringify(current.query)) {
        unchangedIds.push(current.id);
        continue;
      }
      if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计趋势档案版本已达上限');
      const updated: AuditTrendProfile = { ...current, name, query, revision: current.revision + 1, updatedAt: nowMs };
      changed.push(updated);
      replacements.set(updated.id, updated);
    }
    if (!changed.length) throw new PublicError('审计趋势档案没有任何变更');
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
      profiles: state.profiles.map(profile => replacements.get(profile.id) ?? profile) };
    return { state: next, result: { action, updated: changed, unchangedIds, stateRevision: next.revision } };
  }
  if (action === 'delete-many') {
    if (command.confirmed !== true || !Array.isArray(command.profiles) || command.profiles.length < 1 ||
        command.profiles.length > AUDIT_TREND_PROFILE_LIMITS.profiles) invalid('批量删除审计趋势档案必须确认并限制在 1–32 项');
    const requests = command.profiles.map(value => {
      if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'expectedRevision'])) ||
          typeof value.id !== 'string' || !idPattern.test(value.id) || !isItemRevision(value.expectedRevision)) {
        invalid('批量删除审计趋势档案参数无效');
      }
      return { id: value.id, expectedRevision: Number(value.expectedRevision) };
    });
    if (new Set(requests.map(request => request.id)).size !== requests.length) {
      invalid('批量删除审计趋势档案包含重复编号');
    }
    const deleted = requests.map(request => {
      const current = state.profiles.find(profile => profile.id === request.id);
      if (!current) throw new PublicError('审计趋势档案编号不存在');
      if (current.revision !== request.expectedRevision) throw new PublicError('审计趋势档案版本冲突');
      return current;
    });
    const deletedIds = new Set(deleted.map(profile => profile.id));
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
      profiles: state.profiles.filter(profile => !deletedIds.has(profile.id)) };
    return { state: next, result: { action, deleted, stateRevision: next.revision } };
  }
  if (typeof command.id !== 'string' || command.id.length > AUDIT_TREND_PROFILE_LIMITS.idLength || !idPattern.test(command.id)) invalid();

  const current = state.profiles.find(profile => profile.id === command.id) ?? null;
  if (action === 'create') {
    if (!validName(command.name)) invalid();
    if (current) throw new PublicError('审计趋势档案编号已存在');
    if (state.profiles.length >= AUDIT_TREND_PROFILE_LIMITS.profiles) throw new PublicError('审计趋势档案数量已达上限');
    const profile: AuditTrendProfile = { id: command.id, name: command.name,
      query: normalizeAuditTrendProfileQuery(command.query, nowMs), revision: 1, createdAt: nowMs, updatedAt: nowMs };
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1, profiles: [...state.profiles, profile] };
    return { state: next, result: { action, profile } };
  }

  if (!current) return null;
  if (current.revision !== expectedItemRevision(command.expectedRevision)) {
    throw new PublicError('审计趋势档案版本冲突');
  }
  if (action === 'delete') {
    const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
      profiles: state.profiles.filter(profile => profile.id !== current.id) };
    return { state: next, result: { action, profile: current } };
  }

  const name = Object.hasOwn(command, 'name') ? command.name : current.name;
  const query = Object.hasOwn(command, 'query') ? normalizeAuditTrendProfileQuery(command.query, nowMs) : current.query;
  if (!validName(name) || !Object.hasOwn(command, 'name') && !Object.hasOwn(command, 'query')) invalid();
  if (name === current.name && JSON.stringify(query) === JSON.stringify(current.query)) {
    throw new PublicError('审计趋势档案没有任何变更');
  }
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计趋势档案版本已达上限');
  const profile: AuditTrendProfile = { ...current, name, query, revision: current.revision + 1, updatedAt: nowMs };
  const next: AuditTrendProfilesState = { version: 1, revision: state.revision + 1,
    profiles: state.profiles.map(item => item.id === profile.id ? profile : item) };
  return { state: next, result: { action, profile } };
}
