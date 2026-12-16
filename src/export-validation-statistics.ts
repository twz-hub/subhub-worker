import { EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { PublicError } from './util';

export const EXPORT_VALIDATION_STATISTICS_LIMITS = Object.freeze({ entries: 512, days: 30, maxAgeMs: 30 * 86_400_000 });

export interface ExportValidationStat {
  id: number;
  at: number;
  ruleId: string;
  ruleRevision: number;
  format: ExportCompatibilityFormat;
  valid: boolean;
  violations: Array<{ code: ExportValidationViolationCode; count: number }>;
}

export type ExportValidationViolationCode = 'RULE_DISABLED' | 'RULE_FORMAT_NOT_ALLOWED' | 'RULE_EXPECTED_REQUIRED' |
  'RULE_NODE_LIMIT' | 'RULE_LOSSY_REJECTED' | 'RULE_DUPLICATE_REJECTED';

export interface ExportValidationStatisticsState {
  version: 1;
  sequence: number;
  entries: ExportValidationStat[];
}

export interface ExportValidationStatisticsQuery {
  days: number;
  fromAt?: number;
  throughAt?: number;
  ruleId: string | null;
  ruleRevision?: number | null;
  exportFormat?: ExportCompatibilityFormat | null;
  valid?: 'all' | 'valid' | 'invalid';
  violation?: ExportValidationViolationCode | null;
  format: 'json' | 'ndjson' | 'csv';
  compare?: 'previous';
}

const formatSet = new Set<ExportCompatibilityFormat>(EXPORT_COMPATIBILITY_FORMATS);
const violationCodes = new Set<ExportValidationViolationCode>(['RULE_DISABLED', 'RULE_FORMAT_NOT_ALLOWED', 'RULE_EXPECTED_REQUIRED', 'RULE_NODE_LIMIT',
  'RULE_LOSSY_REJECTED', 'RULE_DUPLICATE_REJECTED']);
const entryKeys = new Set(['id', 'at', 'ruleId', 'ruleRevision', 'format', 'valid', 'violations']);
const empty = (): ExportValidationStatisticsState => ({ version: 1, sequence: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const validRuleId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);

function validViolations(value: unknown): value is ExportValidationStat['violations'] {
  if (!Array.isArray(value) || value.length > violationCodes.size) return false;
  const codes = new Set<string>();
  return value.every(item => isRecord(item) && Object.keys(item).every(key => key === 'code' || key === 'count') &&
    typeof item.code === 'string' && violationCodes.has(item.code as ExportValidationViolationCode) &&
    !codes.has(item.code) && codes.add(item.code) &&
    Number.isSafeInteger(item.count) && Number(item.count) > 0 && Number(item.count) <= 5000);
}

function validEntry(value: unknown, nowMs: number): value is ExportValidationStat {
  if (!isRecord(value) || Object.keys(value).some(key => !entryKeys.has(key)) || !isInteger(value.id) || value.id < 1 ||
      !isInteger(value.at) || value.at > nowMs ||
      !validRuleId(value.ruleId) || !isInteger(value.ruleRevision) || value.ruleRevision < 1 ||
      typeof value.format !== 'string' || !formatSet.has(value.format as ExportCompatibilityFormat) ||
      typeof value.valid !== 'boolean' || !validViolations(value.violations)) return false;
  return true;
}

export function readExportValidationStatistics(input: unknown, nowMs = Date.now()) {
  const degraded = () => ({ state: empty(), degraded: true });
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) return degraded();
  if (input === undefined || input === null) return { state: empty(), degraded: false };
  if (!isRecord(input) || Object.keys(input).some(key => !['version', 'sequence', 'entries'].includes(key)) ||
      input.version !== 1 || !isInteger(input.sequence) || !Array.isArray(input.entries) ||
      input.entries.length > EXPORT_VALIDATION_STATISTICS_LIMITS.entries) return degraded();
  const entries: ExportValidationStat[] = [];
  let previousId = 0;
  for (const candidate of input.entries) {
    if (!validEntry(candidate, nowMs) || candidate.id <= previousId || candidate.id > Number(input.sequence)) return degraded();
    previousId = candidate.id;
    if (candidate.at > nowMs - EXPORT_VALIDATION_STATISTICS_LIMITS.maxAgeMs) {
      entries.push({ ...candidate, violations: candidate.violations.map(violation => ({ ...violation })) });
    }
  }
  return { state: { version: 1 as const, sequence: Number(input.sequence), entries }, degraded: false };
}

export function appendExportValidationStatistic(input: unknown, event: Omit<ExportValidationStat, 'id' | 'at'>, nowMs = Date.now()) {
  const read = readExportValidationStatistics(input, nowMs);
  if (read.degraded || !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 ||
      read.state.sequence >= Number.MAX_SAFE_INTEGER) return { ...read, appended: false };
  const candidate = { ...event, id: read.state.sequence + 1, at: nowMs };
  if (candidate.at <= nowMs - EXPORT_VALIDATION_STATISTICS_LIMITS.maxAgeMs || !validEntry(candidate, nowMs)) {
    return { ...read, appended: false };
  }
  const entries = [...read.state.entries, { ...candidate, violations: candidate.violations.map(violation => ({ ...violation })) }];
  if (entries.length > EXPORT_VALIDATION_STATISTICS_LIMITS.entries) entries.splice(0, entries.length - EXPORT_VALIDATION_STATISTICS_LIMITS.entries);
  return { state: { version: 1 as const, sequence: candidate.id, entries }, degraded: false, appended: true };
}

export function parseExportValidationStatisticsQuery(params: URLSearchParams): ExportValidationStatisticsQuery {
  const allowed = new Set(['days', 'from', 'through', 'ruleId', 'ruleRevision', 'exportFormat', 'valid', 'violation', 'format', 'compare']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const daysText = params.get('days') ?? '7';
  const fromText = params.get('from');
  const throughText = params.get('through');
  const ruleId = params.get('ruleId');
  const ruleRevisionText = params.get('ruleRevision');
  const exportFormat = params.get('exportFormat');
  const valid = params.get('valid') ?? 'all';
  const violation = params.get('violation');
  const format = params.get('format') ?? 'json';
  const compare = params.get('compare');
  const fromAt = parseUtcInstant(fromText);
  const throughAt = parseUtcInstant(throughText);
  const exactWindow = fromText !== null || throughText !== null;
  const days = exactWindow && fromAt !== null && throughAt !== null
    ? Math.floor(throughAt / 86_400_000) - Math.floor(fromAt / 86_400_000) + 1 : Number(daysText);
  const ruleRevision = ruleRevisionText === null ? null : /^(?:[1-9]\d{0,8})$/.test(ruleRevisionText)
    ? Number(ruleRevisionText) : null;
  if (invalid || exactWindow && (fromAt === null || throughAt === null || fromAt > throughAt || params.has('days') ||
      throughAt - fromAt + 1 > EXPORT_VALIDATION_STATISTICS_LIMITS.maxAgeMs || days < 1 ||
      days > EXPORT_VALIDATION_STATISTICS_LIMITS.days) ||
      !exactWindow && !/^(?:[1-9]|[12]\d|30)$/.test(daysText) || ruleId !== null && !validRuleId(ruleId) ||
      ruleRevisionText !== null && ruleRevision === null ||
      exportFormat !== null && !formatSet.has(exportFormat as ExportCompatibilityFormat) ||
      valid !== 'all' && valid !== 'valid' && valid !== 'invalid' ||
      violation !== null && !violationCodes.has(violation as ExportValidationViolationCode) ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv' || compare !== null && compare !== 'previous') {
    throw new PublicError('导出校验统计查询无效');
  }
  return { days, ...(exactWindow ? { fromAt: fromAt!, throughAt: throughAt! } : {}), ruleId,
    ...(ruleRevision === null ? {} : { ruleRevision }),
    ...(exportFormat === null ? {} : { exportFormat: exportFormat as ExportCompatibilityFormat }),
    valid: valid as ExportValidationStatisticsQuery['valid'],
    violation: violation as ExportValidationViolationCode | null, format,
    ...(compare === null ? {} : { compare: compare as 'previous' }) };
}

function parseUtcInstant(value: string | null): number | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isSafeInteger(at) && new Date(at).toISOString() === value ? at : null;
}

function dayStamp(time: number) {
  return new Date(time).toISOString().slice(0, 10);
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

const validationActions: Record<ExportValidationViolationCode, { action: string; instruction: string }> = {
  RULE_DISABLED: { action: 'enable_rule', instruction: '启用该规则或改用已启用规则后重试' },
  RULE_FORMAT_NOT_ALLOWED: { action: 'allow_format', instruction: '将目标格式加入规则允许列表后重试' },
  RULE_EXPECTED_REQUIRED: { action: 'provide_expected', instruction: '提交 expected 连接身份集后重试' },
  RULE_NODE_LIMIT: { action: 'reduce_selection', instruction: '减少导出节点或提高规则节点上限' },
  RULE_LOSSY_REJECTED: { action: 'review_lossy_nodes', instruction: '移除有损节点或复核规则的有损拒绝设置' },
  RULE_DUPLICATE_REJECTED: { action: 'deduplicate_nodes', instruction: '先合并重复连接身份再导出' },
};

export function exportValidationStatistics(input: unknown, query: ExportValidationStatisticsQuery, nowMs = Date.now()) {
  const validFilter = query?.valid ?? 'all';
  const violationFilter = query?.violation ?? null;
  const revisionFilter = query?.ruleRevision ?? null;
  const formatFilter = query?.exportFormat ?? null;
  const exactWindow = query !== null && query !== undefined &&
    (Object.hasOwn(query, 'fromAt') || Object.hasOwn(query, 'throughAt'));
  const fromAt = query?.fromAt;
  const throughAt = query?.throughAt;
  if (!query || !Number.isSafeInteger(query.days) || query.days < 1 || query.days > EXPORT_VALIDATION_STATISTICS_LIMITS.days ||
      query.ruleId !== null && !validRuleId(query.ruleId) ||
      revisionFilter !== null && (!Number.isSafeInteger(revisionFilter) || revisionFilter < 1 || revisionFilter > 999_999_999) ||
      formatFilter !== null && !formatSet.has(formatFilter) ||
      exactWindow && (!Object.hasOwn(query, 'fromAt') || !Object.hasOwn(query, 'throughAt') ||
        !Number.isSafeInteger(fromAt) || !Number.isSafeInteger(throughAt) || fromAt! < 0 ||
        throughAt! < fromAt! || throughAt! > nowMs || throughAt! - fromAt! + 1 > EXPORT_VALIDATION_STATISTICS_LIMITS.maxAgeMs ||
        Math.floor(throughAt! / 86_400_000) - Math.floor(fromAt! / 86_400_000) + 1 !== query.days) ||
      validFilter !== 'all' && validFilter !== 'valid' && validFilter !== 'invalid' ||
      violationFilter !== null && !violationCodes.has(violationFilter) || !['json', 'ndjson', 'csv'].includes(query.format) ||
      query.compare !== undefined && query.compare !== 'previous' ||
      !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    throw new PublicError('导出校验统计查询无效');
  }
  const read = readExportValidationStatistics(input, nowMs);
  const endDay = dayStamp(nowMs);
  const calendarEndAt = Date.parse(`${endDay}T00:00:00.000Z`);
  const startAt = exactWindow ? fromAt! : calendarEndAt - (query.days - 1) * 86_400_000;
  const windowThroughAt = exactWindow ? throughAt! : nowMs;
  const startDay = dayStamp(startAt);
  const windowThroughDay = dayStamp(windowThroughAt);
  const matchesWindow = (from: number, through: number) => read.state.entries.filter(entry => entry.at >= from && entry.at <= through &&
    (query.ruleId === null || entry.ruleId === query.ruleId) &&
    (revisionFilter === null || entry.ruleRevision === revisionFilter) &&
    (formatFilter === null || entry.format === formatFilter) &&
    (validFilter === 'all' || validFilter === 'valid' && entry.valid || validFilter === 'invalid' && !entry.valid) &&
    (violationFilter === null || entry.violations.some(item => item.code === violationFilter)));
  const entries = matchesWindow(startAt, windowThroughAt);
  const buckets = new Map<string, { day: string; ruleId: string; format: ExportCompatibilityFormat;
    valid: number; invalid: number; checks: number; violations: Map<string, number> }>();
  for (const entry of entries) {
    const day = dayStamp(entry.at), key = `${day}\0${entry.ruleId}\0${entry.format}`;
    const bucket = buckets.get(key) ?? { day, ruleId: entry.ruleId, format: entry.format, valid: 0, invalid: 0,
      checks: 0, violations: new Map<string, number>() };
    bucket.checks++;
    if (entry.valid) bucket.valid++;
    else bucket.invalid++;
    for (const violation of entry.violations) bucket.violations.set(violation.code,
      (bucket.violations.get(violation.code) ?? 0) + violation.count);
    buckets.set(key, bucket);
  }
  const daily = [...buckets.values()].sort((left, right) => left.day < right.day ? -1 : left.day > right.day ? 1 :
    left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 :
      left.format < right.format ? -1 : left.format > right.format ? 1 : 0).map(bucket => ({
    day: bucket.day, ruleId: bucket.ruleId, format: bucket.format, checks: bucket.checks,
    valid: bucket.valid, invalid: bucket.invalid,
    violations: [...bucket.violations].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
      .map(([code, count]) => ({ code, count })),
  }));
  const issueCounts = new Map<ExportValidationViolationCode, { count: number; entries: number }>();
  for (const entry of entries) {
    for (const violation of entry.violations) {
      const issue = issueCounts.get(violation.code) ?? { count: 0, entries: 0 };
      issue.count += violation.count;
      issue.entries++;
      issueCounts.set(violation.code, issue);
    }
  }
  const issues = [...issueCounts].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
    .map(([code, value]) => ({ code, count: value.count, entries: value.entries }));
  const nextActions = issues.map(issue => ({ code: issue.code, ...validationActions[issue.code] }));
  const summary = { checks: entries.length, valid: entries.filter(entry => entry.valid).length,
    invalid: entries.filter(entry => !entry.valid).length,
    violations: issues.reduce((total, issue) => total + issue.count, 0) };
  const currentDurationMs = exactWindow ? windowThroughAt - startAt + 1 : query.days * 86_400_000;
  const previousStartAt = startAt - currentDurationMs;
  const previousThroughAt = startAt - 1;
  const previousEntries = query.compare === 'previous' ? matchesWindow(previousStartAt, previousThroughAt) : [];
  const previousSummary = { checks: previousEntries.length, valid: previousEntries.filter(entry => entry.valid).length,
    invalid: previousEntries.filter(entry => !entry.valid).length,
    violations: previousEntries.reduce((total, entry) => total + entry.violations.reduce((sum, item) => sum + item.count, 0), 0) };
  const hasHistoryGap = read.state.sequence > read.state.entries.length ||
    read.state.entries.length > 0 && read.state.entries[0].id > 1;
  const windowComplete = (windowFrom: number) => !read.degraded && windowFrom >= nowMs - EXPORT_VALIDATION_STATISTICS_LIMITS.maxAgeMs &&
    (!hasHistoryGap || read.state.entries.length > 0 && read.state.entries[0].at <= windowFrom);
  const previousComplete = query.compare !== 'previous' || windowComplete(startAt) && windowComplete(previousStartAt);
  const comparison = query.compare === 'previous' ? {
    mode: 'previous' as const, complete: previousComplete, current: summary, previous: previousSummary,
    delta: previousComplete ? Object.fromEntries(Object.keys(summary).map(key => [key,
      summary[key as keyof typeof summary] - previousSummary[key as keyof typeof previousSummary]])) : null,
  } : null;
  const report = { version: 1, scope: 'export_validation_statistics', generatedAt: new Date(nowMs).toISOString(),
    window: { from: startDay, through: windowThroughDay, ...(exactWindow ? { fromAt: new Date(startAt).toISOString(),
      throughAt: new Date(windowThroughAt).toISOString(), durationMs: currentDurationMs } : {}) }, degraded: read.degraded,
    partial: read.degraded || read.state.sequence > read.state.entries.length,
    filters: { ruleId: query.ruleId, ...(revisionFilter === null ? {} : { ruleRevision: revisionFilter }),
      ...(formatFilter === null ? {} : { exportFormat: formatFilter }), valid: validFilter, violation: violationFilter },
    retainedEntries: read.state.entries.length, matchingEntries: entries.length, summary, comparison, issues, nextActions, entries, daily };
  const filename = `subhub-export-validation-statistics.${query.format}`;
  if (query.format === 'json') return { format: query.format, filename, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(report) };
  if (query.format === 'ndjson') return { format: query.format, filename, contentType: 'application/x-ndjson; charset=utf-8',
    text: [JSON.stringify({ type: 'metadata', ...report, entries: undefined, daily: undefined }),
      ...entries.map(entry => JSON.stringify({ type: 'entry', ...entry })),
      ...daily.map(row => JSON.stringify({ type: 'daily', ...row }))].join('\n') + '\n' };
  const columns = ['record_type', 'id', 'at', 'rule_id', 'rule_revision', 'format', 'valid', 'checks', 'invalid', 'violations',
    'filters', 'issues', 'next_actions', 'summary', 'comparison'];
  const csvRow = (values: unknown[]) => values.map(csvCell).join(',') + '\r\n';
  const text = '\uFEFF' + csvRow(columns) + csvRow(['metadata', null, report.generatedAt, null, null, null, null,
    report.matchingEntries, null, { ...report.window, partial: report.partial }, report.filters, report.issues, report.nextActions,
    report.summary, report.comparison]) +
    entries.map(entry => csvRow(['entry', entry.id, new Date(entry.at).toISOString(), entry.ruleId, entry.ruleRevision,
      entry.format, entry.valid, null, null, entry.violations, null, null, null, null, null])).join('') +
    daily.map(row => csvRow(['daily', null, row.day, row.ruleId, null, row.format, null, row.checks, row.invalid,
      { valid: row.valid, violations: row.violations }, null, null, null, null, null])).join('');
  return { format: query.format, filename, contentType: 'text/csv; charset=utf-8', text };
}
