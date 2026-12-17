import { API_RATE_LIMITS, API_RATE_WINDOW_MS, apiRateLimitView, type ApiRateClass } from './api-rate-limits';
import { PublicError, sha256, textEncoder } from './util';

const REPORT_LIMIT = 128;
const PAGE_LIMIT = 50;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const categories = Object.keys(API_RATE_LIMITS) as Array<Exclude<ApiRateClass, 'external_auth'>>;
const formats = ['json', 'ndjson', 'csv'] as const;

export type ApiRateLimitReportFormat = typeof formats[number];
export type ApiRateLimitReportCategory = typeof categories[number];

export interface ApiRateLimitReportClass {
  category: ApiRateLimitReportCategory;
  count: number;
  globalLimit: number;
  perOwnerLimit: number;
  remaining: number;
  utilizationPercent: number;
  globalPressure: 'normal' | 'fairness' | 'exhausted';
  resetAt: number | null;
  windowStartedAt: number | null;
  activeOwners: number;
  allowedActiveOwners: number;
  blockedByGlobal: number;
  blockedByOwner: number;
  blockedByFairness: number;
  fairnessReserved: number;
  fairnessStartsAtGlobalCount: number | null;
  fairnessPerOwnerThreshold: number | null;
  fairnessGatedOwners: number;
  ownerCappedOwners: number;
  ownerRemainingRequests: number;
  maxOwnerUtilizationPercent: number | null;
}

export interface ApiRateLimitReportEntry {
  id: number;
  capturedAt: number;
  windowMs: number;
  activeOwners: number;
  maxOwners: number;
  ownerSlotsRemaining: number;
  classes: ApiRateLimitReportClass[];
}

export interface ApiRateLimitReportState {
  version: 1;
  sequence: number;
  entries: ApiRateLimitReportEntry[];
}

export interface ApiRateLimitReportQuery {
  beforeId: number | null;
  fromAt: number | null;
  throughAt: number | null;
  category: ApiRateLimitReportCategory | null;
  limit: number;
}

export interface ApiRateLimitReportTrendQuery {
  fromAt: number | null;
  throughAt: number | null;
  category: ApiRateLimitReportCategory | null;
  bucketMinutes: 15 | 60 | 360 | 1440;
}

const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const validCategory = (value: unknown): value is ApiRateLimitReportCategory => categories.includes(value as ApiRateLimitReportCategory);
const emptyState = (): ApiRateLimitReportState => ({ version: 1, sequence: 0, entries: [] });

function normalizeClass(input: unknown): ApiRateLimitReportClass | null {
  if (!isRecord(input) || !exactKeys(input, ['category', 'count', 'globalLimit', 'perOwnerLimit', 'remaining',
    'utilizationPercent', 'globalPressure', 'resetAt', 'windowStartedAt', 'activeOwners', 'allowedActiveOwners',
    'blockedByGlobal', 'blockedByOwner', 'blockedByFairness', 'fairnessReserved', 'fairnessStartsAtGlobalCount',
    'fairnessPerOwnerThreshold', 'fairnessGatedOwners', 'ownerCappedOwners', 'ownerRemainingRequests',
    'maxOwnerUtilizationPercent']) || !validCategory(input.category)) return null;
  const limits = API_RATE_LIMITS[input.category];
  const nullableInteger = (value: unknown) => value === null || integer(value, 0, MAX_TIMESTAMP);
  if (!integer(input.count, 0, limits.global) || input.globalLimit !== limits.global || input.perOwnerLimit !== limits.owner ||
      !integer(input.remaining, 0, limits.global) || input.remaining !== limits.global - input.count ||
      typeof input.utilizationPercent !== 'number' || !Number.isFinite(input.utilizationPercent) ||
      input.utilizationPercent < 0 || input.utilizationPercent > 100 ||
      !['normal', 'fairness', 'exhausted'].includes(String(input.globalPressure)) ||
      !nullableInteger(input.resetAt) || !nullableInteger(input.windowStartedAt) ||
      input.resetAt !== null && input.windowStartedAt === null || input.windowStartedAt !== null && input.resetAt !== input.windowStartedAt + API_RATE_WINDOW_MS ||
      !integer(input.activeOwners, 0, 128) || !integer(input.allowedActiveOwners, 0, 128) ||
      !integer(input.blockedByGlobal, 0, 128) || !integer(input.blockedByOwner, 0, 128) ||
      !integer(input.blockedByFairness, 0, 128) ||
      input.allowedActiveOwners + input.blockedByGlobal + input.blockedByOwner + input.blockedByFairness !== input.activeOwners ||
      !integer(input.fairnessReserved, 0, limits.global) ||
      input.fairnessStartsAtGlobalCount !== null && !integer(input.fairnessStartsAtGlobalCount, 0, limits.global) ||
      input.fairnessPerOwnerThreshold !== null && !integer(input.fairnessPerOwnerThreshold, 0, limits.owner) ||
      !integer(input.fairnessGatedOwners, 0, 128) || !integer(input.ownerCappedOwners, 0, 128) ||
      !integer(input.ownerRemainingRequests, 0, limits.owner * 128) ||
      input.maxOwnerUtilizationPercent !== null && (typeof input.maxOwnerUtilizationPercent !== 'number' ||
        !Number.isFinite(input.maxOwnerUtilizationPercent) || input.maxOwnerUtilizationPercent < 0 || input.maxOwnerUtilizationPercent > 100)) return null;
  return { category: input.category, count: input.count, globalLimit: input.globalLimit, perOwnerLimit: input.perOwnerLimit,
    remaining: input.remaining, utilizationPercent: input.utilizationPercent, globalPressure: input.globalPressure as ApiRateLimitReportClass['globalPressure'],
    resetAt: input.resetAt as number | null, windowStartedAt: input.windowStartedAt as number | null,
    activeOwners: input.activeOwners, allowedActiveOwners: input.allowedActiveOwners, blockedByGlobal: input.blockedByGlobal,
    blockedByOwner: input.blockedByOwner, blockedByFairness: input.blockedByFairness, fairnessReserved: input.fairnessReserved,
    fairnessStartsAtGlobalCount: input.fairnessStartsAtGlobalCount as number | null,
    fairnessPerOwnerThreshold: input.fairnessPerOwnerThreshold as number | null,
    fairnessGatedOwners: input.fairnessGatedOwners, ownerCappedOwners: input.ownerCappedOwners,
    ownerRemainingRequests: input.ownerRemainingRequests,
    maxOwnerUtilizationPercent: input.maxOwnerUtilizationPercent as number | null };
}

function normalizeEntry(input: unknown, expectedId: number, nowMs: number): ApiRateLimitReportEntry | null {
  if (!isRecord(input) || !exactKeys(input, ['id', 'capturedAt', 'windowMs', 'activeOwners', 'maxOwners',
    'ownerSlotsRemaining', 'classes']) || input.id !== expectedId || !integer(input.capturedAt, 0, nowMs) ||
      input.windowMs !== API_RATE_WINDOW_MS || !integer(input.activeOwners, 0, 128) || input.maxOwners !== 128 ||
      !integer(input.ownerSlotsRemaining, 0, 128) || input.ownerSlotsRemaining !== input.maxOwners - input.activeOwners ||
      !Array.isArray(input.classes) || input.classes.length !== categories.length) return null;
  const classes = input.classes.map(normalizeClass);
  if (classes.some(item => !item) || new Set(classes.map(item => item!.category)).size !== categories.length ||
      classes.some(item => item!.activeOwners > Number(input.activeOwners))) return null;
  return { id: expectedId, capturedAt: input.capturedAt, windowMs: input.windowMs, activeOwners: input.activeOwners,
    maxOwners: input.maxOwners, ownerSlotsRemaining: input.ownerSlotsRemaining,
    classes: classes as ApiRateLimitReportClass[] };
}

export function readApiRateLimitReports(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyState(), degraded: true, partial: false });
  if (!integer(nowMs, 0, MAX_TIMESTAMP)) return fail();
  if (input === undefined || input === null) return { state: emptyState(), degraded: false, partial: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'sequence', 'entries']) || input.version !== 1 ||
      !integer(input.sequence) || !Array.isArray(input.entries) || input.entries.length > REPORT_LIMIT ||
      input.entries.length > input.sequence) return fail();
  const firstId = input.sequence - input.entries.length + 1;
  const entries: ApiRateLimitReportEntry[] = [];
  let previousAt = -1;
  for (const [index, candidate] of input.entries.entries()) {
    const entry = normalizeEntry(candidate, firstId + index, nowMs);
    if (!entry || entry.capturedAt < previousAt) return fail();
    entries.push(entry);
    previousAt = entry.capturedAt;
  }
  return { state: { version: 1 as const, sequence: input.sequence, entries }, degraded: false,
    partial: input.sequence > entries.length };
}

function rateLimitReportEntry(input: ReturnType<typeof apiRateLimitView>, id: number, capturedAt: number): ApiRateLimitReportEntry {
  return { id, capturedAt, windowMs: input.windowMs, activeOwners: input.activeOwners, maxOwners: input.maxOwners,
    ownerSlotsRemaining: input.ownerSlotsRemaining, classes: input.classes.map(item => ({ category: item.category,
      count: item.count, globalLimit: item.limit, perOwnerLimit: item.perOwnerLimit, remaining: item.remaining,
      utilizationPercent: item.utilizationPercent, globalPressure: item.globalPressure as ApiRateLimitReportClass['globalPressure'], resetAt: item.resetAt,
      windowStartedAt: item.windowStartedAt, activeOwners: item.activeOwners,
      allowedActiveOwners: item.activeOwnerAdmission.allowed, blockedByGlobal: item.activeOwnerAdmission.blockedByGlobal,
      blockedByOwner: item.activeOwnerAdmission.blockedByOwner, blockedByFairness: item.activeOwnerAdmission.blockedByFairness,
      fairnessReserved: item.fairnessReserved, fairnessStartsAtGlobalCount: item.fairnessStartsAtGlobalCount,
      fairnessPerOwnerThreshold: item.fairnessPerOwnerThreshold, fairnessGatedOwners: item.fairnessGatedOwners,
      ownerCappedOwners: item.ownerCappedOwners, ownerRemainingRequests: item.ownerRemainingRequests,
      maxOwnerUtilizationPercent: item.maxOwnerUtilizationPercent })) };
}

export function captureApiRateLimitReport(input: unknown, expectedSequence: unknown, rateLimits: unknown, nowMs = Date.now()) {
  if (!integer(nowMs, 0, MAX_TIMESTAMP) || !integer(expectedSequence)) throw new PublicError('限流报表捕获参数无效');
  const read = readApiRateLimitReports(input, nowMs);
  if (read.degraded) throw new PublicError('限流报表存储损坏');
  if (expectedSequence !== read.state.sequence) throw new PublicError('限流报表版本冲突');
  if (read.state.sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流报表序号已达上限');
  const id = read.state.sequence + 1;
  const entry = rateLimitReportEntry(apiRateLimitView(rateLimits, nowMs), id, nowMs);
  const entries = [...read.state.entries, entry].slice(-REPORT_LIMIT);
  return { state: { version: 1 as const, sequence: id, entries }, result: { captured: true as const,
    id, capturedAt: nowMs, classes: entry.classes.length, ownerSlotsRemaining: entry.ownerSlotsRemaining,
    retainedReports: entries.length, partial: id > entries.length } };
}

function parseTimestamp(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return integer(parsed, 0, MAX_TIMESTAMP) && new Date(parsed).toISOString() === value ? parsed : undefined;
}

function parsePositive(value: string | null): number | null | undefined {
  if (value === null) return null;
  return /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export function parseApiRateLimitReportQuery(params: URLSearchParams, exporting = false): {
  format: ApiRateLimitReportFormat | null;
  query: ApiRateLimitReportQuery;
} {
  const allowed = new Set(['beforeId', 'from', 'through', 'category', 'limit', ...(exporting ? ['format'] : [])]);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeId = parsePositive(params.get('beforeId'));
  const fromAt = parseTimestamp(params.get('from'));
  const throughAt = parseTimestamp(params.get('through'));
  const categoryValue = params.get('category');
  const category = categoryValue === null ? null : validCategory(categoryValue) ? categoryValue : undefined;
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  const formatValue = exporting ? params.get('format') ?? 'json' : null;
  if (invalid || beforeId === undefined || fromAt === undefined || throughAt === undefined || category === undefined ||
      limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt ||
      exporting && (beforeId !== null || params.has('limit') || !formats.includes(formatValue as ApiRateLimitReportFormat))) {
    throw new PublicError('限流报表查询参数无效');
  }
  return { format: formatValue as ApiRateLimitReportFormat | null, query: { beforeId, fromAt, throughAt, category, limit } };
}

export function parseApiRateLimitReportTrendQuery(params: URLSearchParams): ApiRateLimitReportTrendQuery {
  const allowed = new Set(['from', 'through', 'category', 'bucketMinutes']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const fromAt = parseTimestamp(params.get('from'));
  const throughAt = parseTimestamp(params.get('through'));
  const categoryValue = params.get('category');
  const category = categoryValue === null ? null : validCategory(categoryValue) ? categoryValue : undefined;
  const bucketText = params.get('bucketMinutes') ?? '60';
  const bucketMinutes = /^(?:15|60|360|1440)$/.test(bucketText) ? Number(bucketText) as ApiRateLimitReportTrendQuery['bucketMinutes'] : undefined;
  if (invalid || fromAt === undefined || throughAt === undefined || category === undefined || bucketMinutes === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt) throw new PublicError('限流趋势查询参数无效');
  return { fromAt, throughAt, category, bucketMinutes };
}

function reportView(input: unknown, query: ApiRateLimitReportQuery, nowMs: number, exporting: boolean) {
  if (!query || typeof query !== 'object' || !integer(nowMs, 0, MAX_TIMESTAMP) ||
      query.beforeId !== null && !integer(query.beforeId, 1) || query.fromAt !== null && !integer(query.fromAt, 0, MAX_TIMESTAMP) ||
      query.throughAt !== null && !integer(query.throughAt, 0, MAX_TIMESTAMP) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      query.category !== null && !validCategory(query.category) || !integer(query.limit, 1, PAGE_LIMIT) ||
      exporting && query.beforeId !== null) throw new PublicError('限流报表查询参数无效');
  const read = readApiRateLimitReports(input, nowMs);
  const selected = read.state.entries.filter(entry => (query.fromAt === null || entry.capturedAt >= query.fromAt) &&
    (query.throughAt === null || entry.capturedAt <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const page = exporting ? before : before.slice(-query.limit).reverse();
  const entries = read.degraded ? [] : page.map(entry => query.category === null ? entry :
    { ...entry, classes: entry.classes.filter(item => item.category === query.category) });
  return { version: 1 as const, scope: 'api_rate_limit_capture_reports', generatedAt: nowMs,
    sequence: read.state.sequence, degraded: read.degraded, partial: read.partial, total: selected.length,
    filters: { category: query.category, from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    entries, nextBefore: !read.degraded && before.length > page.length ? page.at(-1)?.id ?? null : null };
}

export function queryApiRateLimitReports(input: unknown, query: ApiRateLimitReportQuery, nowMs = Date.now()) {
  return reportView(input, query, nowMs, false);
}

export function apiRateLimitReportTrends(input: unknown, query: ApiRateLimitReportTrendQuery, nowMs = Date.now()) {
  if (!query || typeof query !== 'object' || !integer(nowMs, 0, MAX_TIMESTAMP) ||
      query.fromAt !== null && !integer(query.fromAt, 0, MAX_TIMESTAMP) ||
      query.throughAt !== null && !integer(query.throughAt, 0, MAX_TIMESTAMP) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      query.fromAt !== null && query.fromAt > nowMs || query.throughAt !== null && query.throughAt > nowMs ||
      query.category !== null && !validCategory(query.category) || ![15, 60, 360, 1440].includes(query.bucketMinutes)) {
    throw new PublicError('限流趋势查询参数无效');
  }
  const read = readApiRateLimitReports(input, nowMs);
  const selected = read.state.entries.filter(entry => (query.fromAt === null || entry.capturedAt >= query.fromAt) &&
    (query.throughAt === null || entry.capturedAt <= query.throughAt));
  const selectedCategories = query.category === null ? categories : [query.category];
  const bucketMs = query.bucketMinutes * 60_000;
  const trends = selectedCategories.map(category => {
    const buckets = new Map<number, { samples: Array<{ entry: ApiRateLimitReportEntry; metric: ApiRateLimitReportClass;
      baseline: ApiRateLimitReportClass | null }> }>();
    for (const entry of selected) {
      const index = read.state.entries.findIndex(candidate => candidate.id === entry.id);
      const previous = index > 0 ? read.state.entries[index - 1] : null;
      const metric = entry.classes.find(item => item.category === category)!;
      const baseline = previous?.classes.find(item => item.category === category) ?? null;
      const start = Math.floor(entry.capturedAt / bucketMs) * bucketMs;
      const bucket = buckets.get(start) ?? { samples: [] };
      bucket.samples.push({ entry, metric, baseline });
      buckets.set(start, bucket);
    }
    return { category, buckets: [...buckets].sort(([first], [second]) => first - second).map(([start, bucket]) => {
      const { samples } = bucket;
      const first = samples[0], last = samples.at(-1)!;
      const baseline = first.baseline;
      const windowStarts = samples.map(sample => sample.metric.windowStartedAt);
      const counterWindowReset = baseline !== null && baseline.windowStartedAt !== first.metric.windowStartedAt ||
        windowStarts.some((windowStart, index) => index > 0 && windowStart !== windowStarts[index - 1]);
      const counterBaseline = baseline ?? (samples.length > 1 ? first.metric : null);
      const sameCounterWindow = counterBaseline?.windowStartedAt !== null && counterBaseline?.windowStartedAt !== undefined &&
        counterBaseline.windowStartedAt === first.metric.windowStartedAt && !counterWindowReset;
      let pressureTransitions = 0;
      let previousPressure = baseline?.globalPressure;
      for (const sample of samples) {
        if (previousPressure !== undefined && previousPressure !== sample.metric.globalPressure) pressureTransitions++;
        previousPressure = sample.metric.globalPressure;
      }
      const utilization = samples.map(sample => sample.metric.utilizationPercent);
      const blocked = (key: 'blockedByGlobal' | 'blockedByOwner' | 'blockedByFairness') =>
        last.metric[key] - (baseline?.[key] ?? first.metric[key]);
      const ownerUtilization = samples.flatMap(sample => sample.metric.maxOwnerUtilizationPercent === null
        ? [] : [sample.metric.maxOwnerUtilizationPercent]);
      return { startAt: new Date(start).toISOString(), endAt: new Date(start + bucketMs - 1).toISOString(),
        sampleCount: samples.length, firstReportId: first.entry.id, lastReportId: last.entry.id,
        firstCapturedAt: new Date(first.entry.capturedAt).toISOString(), lastCapturedAt: new Date(last.entry.capturedAt).toISOString(),
        utilizationPercent: { average: Math.round(utilization.reduce((sum, value) => sum + value, 0) / utilization.length * 100) / 100,
          minimum: Math.min(...utilization), maximum: Math.max(...utilization),
          deltaFromPreviousSample: baseline === null && samples.length === 1 ? null :
            Math.round((last.metric.utilizationPercent - (baseline?.utilizationPercent ?? first.metric.utilizationPercent)) * 100) / 100 },
        requestCountDelta: sameCounterWindow ? last.metric.count - counterBaseline.count : null,
        counterWindowReset, globalPressure: { first: first.metric.globalPressure, last: last.metric.globalPressure, transitions: pressureTransitions },
        blockedOwnersDelta: { global: blocked('blockedByGlobal'), owner: blocked('blockedByOwner'), fairness: blocked('blockedByFairness') },
        maxOwnerUtilizationPercent: ownerUtilization.length ? Math.max(...ownerUtilization) : null };
    }) };
  });
  return { version: 1 as const, scope: 'api_rate_limit_capture_trends' as const, generatedAt: nowMs,
    sequence: read.state.sequence, degraded: read.degraded, partial: read.partial,
    filters: { category: query.category, from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString(), bucketMinutes: query.bucketMinutes },
    sampleCount: selected.length, categories: trends };
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export async function exportApiRateLimitReports(input: unknown, query: ApiRateLimitReportQuery,
  format: ApiRateLimitReportFormat, nowMs = Date.now()) {
  if (!formats.includes(format)) throw new PublicError('限流报表格式无效');
  const report = reportView(input, query, nowMs, true);
  let text: string, contentType: string;
  if (format === 'json') {
    text = JSON.stringify(report, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    const metadata = { ...report, entries: undefined };
    text = [JSON.stringify({ type: 'manifest', ...metadata }), ...report.entries.flatMap(entry => entry.classes.map(item =>
      JSON.stringify({ type: 'class', capturedAt: entry.capturedAt, id: entry.id, ...item })))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'scope', 'generated_at', 'sequence', 'degraded', 'partial', 'total',
      'category_filter', 'from', 'through', 'report_id', 'captured_at', 'window_ms', 'active_owners', 'max_owners',
      'owner_slots_remaining', 'category', 'count', 'global_limit', 'per_owner_limit', 'remaining', 'utilization_percent',
      'global_pressure', 'reset_at', 'window_started_at', 'class_active_owners', 'allowed_active_owners',
      'blocked_by_global', 'blocked_by_owner', 'blocked_by_fairness', 'fairness_reserved',
      'fairness_starts_at_global_count', 'fairness_per_owner_threshold', 'fairness_gated_owners', 'owner_capped_owners',
      'owner_remaining_requests', 'max_owner_utilization_percent'];
    const metadata = ['manifest', report.version, report.scope, new Date(report.generatedAt).toISOString(), report.sequence,
      report.degraded, report.partial, report.total, report.filters.category, report.filters.from, report.filters.through];
    const rows: unknown[][] = [columns, [...metadata, ...Array(columns.length - metadata.length).fill(null)]];
    for (const entry of report.entries) for (const item of entry.classes) rows.push(['class', report.version, report.scope,
      new Date(report.generatedAt).toISOString(), report.sequence, report.degraded, report.partial, report.total,
      report.filters.category, report.filters.from, report.filters.through, entry.id,
      new Date(entry.capturedAt).toISOString(), entry.windowMs, entry.activeOwners, entry.maxOwners,
      entry.ownerSlotsRemaining, item.category, item.count, item.globalLimit, item.perOwnerLimit, item.remaining,
      item.utilizationPercent, item.globalPressure, item.resetAt === null ? null : new Date(item.resetAt).toISOString(),
      item.windowStartedAt === null ? null : new Date(item.windowStartedAt).toISOString(), item.activeOwners,
      item.allowedActiveOwners, item.blockedByGlobal, item.blockedByOwner, item.blockedByFairness, item.fairnessReserved,
      item.fairnessStartsAtGlobalCount, item.fairnessPerOwnerThreshold, item.fairnessGatedOwners, item.ownerCappedOwners,
      item.ownerRemainingRequests, item.maxOwnerUtilizationPercent]);
    text = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
  }
  return { ...report, format, text, contentType, filename: `api-rate-limit-report.${format}`,
    bytes: textEncoder.encode(text).byteLength, sha256: await sha256(text) };
}
