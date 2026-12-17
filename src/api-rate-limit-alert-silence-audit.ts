import { API_RATE_LIMITS } from './api-rate-limits';
import { readApiRateLimitAlertConfig } from './api-rate-limit-alerts';
import type { ApiRateLimitReportCategory } from './api-rate-limit-reports';
import { PublicError, sha256 } from './util';

const LIMIT = 128;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const categories = Object.keys(API_RATE_LIMITS).filter(category => category !== 'external_auth');

export interface ApiRateLimitSilenceAuditEntry {
  id: number;
  at: number;
  configRevision: number;
  ruleId: string;
  category: ApiRateLimitReportCategory;
  previousUntil: number | null;
  silenceUntil: number | null;
}

export interface ApiRateLimitSilenceAuditState {
  version: 1;
  sequence: number;
  entries: ApiRateLimitSilenceAuditEntry[];
}

export interface ApiRateLimitSilenceAuditQuery {
  beforeId: number | null;
  ruleId: string | null;
  category: ApiRateLimitReportCategory | null;
  fromAt: number | null;
  throughAt: number | null;
  limit: number;
}

export interface ApiRateLimitSilenceAuditReportQuery {
  ruleId: string | null;
  category: ApiRateLimitReportCategory | null;
  fromAt: number | null;
  throughAt: number | null;
  granularity: 'day' | 'week';
  format?: 'json' | 'ndjson' | 'csv';
}

export interface ApiRateLimitSilenceAuditReport {
  version: 1;
  scope: 'api_rate_limit_alert_silence_report';
  generatedAt: number;
  degraded: boolean;
  partial: boolean;
  granularity: 'day' | 'week';
  filters: { ruleId: string | null; category: ApiRateLimitReportCategory | null; from: string | null; through: string | null };
  coverage: { sequence: number; retainedChanges: number; retainedFromId: number | null; retainedThroughId: number | null };
  totals: { changes: number; started: number; extended: number; ended: number; requestedSilenceMs: number };
  groups: Array<{ period: string; ruleId: string; category: ApiRateLimitReportCategory; changes: number; started: number;
    extended: number; ended: number; requestedSilenceMs: number; lastAt: number; lastSilenceUntil: number | null }>;
}

const empty = (): ApiRateLimitSilenceAuditState => ({ version: 1, sequence: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const validRuleId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function parseEntry(value: unknown, expectedId: number, previousAt: number, nowMs: number): ApiRateLimitSilenceAuditEntry | null {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'configRevision', 'ruleId', 'category', 'previousUntil', 'silenceUntil']) ||
      value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      !integer(value.configRevision, 1) || !validRuleId(value.ruleId) || !categories.includes(String(value.category)) ||
      value.previousUntil !== null && !timestamp(value.previousUntil) ||
      value.silenceUntil !== null && !timestamp(value.silenceUntil) || value.previousUntil === value.silenceUntil) return null;
  return { id: expectedId, at: value.at, configRevision: value.configRevision, ruleId: value.ruleId,
    category: value.category as ApiRateLimitReportCategory, previousUntil: value.previousUntil as number | null,
    silenceUntil: value.silenceUntil as number | null };
}

export function readApiRateLimitSilenceAudit(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true, partial: false });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false, partial: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'sequence', 'entries']) || input.version !== 1 ||
      !integer(input.sequence) || !Array.isArray(input.entries) || input.entries.length > LIMIT || input.entries.length > input.sequence) return fail();
  const firstId = Number(input.sequence) - input.entries.length + 1;
  const entries: ApiRateLimitSilenceAuditEntry[] = [];
  for (const [index, raw] of input.entries.entries()) {
    const entry = parseEntry(raw, firstId + index, entries.at(-1)?.at ?? 0, nowMs);
    if (!entry) return fail();
    entries.push(entry);
  }
  return { state: { version: 1 as const, sequence: Number(input.sequence), entries }, degraded: false,
    partial: Number(input.sequence) > entries.length };
}

export function recordApiRateLimitSilenceChanges(input: unknown, previousConfigInput: unknown,
  nextConfigInput: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('限流预警静默审计时间无效');
  const audit = readApiRateLimitSilenceAudit(input, nowMs);
  if (audit.degraded) throw new PublicError('限流预警静默审计存储损坏');
  const previous = readApiRateLimitAlertConfig(previousConfigInput);
  if (previous.degraded) throw new PublicError('限流预警配置存储损坏');
  const next = readApiRateLimitAlertConfig(nextConfigInput);
  if (next.degraded) throw new PublicError('限流预警配置存储损坏');
  const key = (rule: { id: string; category: ApiRateLimitReportCategory }) => `${rule.id}\u0000${rule.category}`;
  const previousRules = new Map(previous.state.config.rules.map(rule => [key(rule), rule]));
  const nextRules = new Map(next.state.config.rules.map(rule => [key(rule), rule]));
  const changes: Omit<ApiRateLimitSilenceAuditEntry, 'id'>[] = [];
  for (const keyValue of [...new Set([...previousRules.keys(), ...nextRules.keys()])].sort()) {
    const before = previousRules.get(keyValue);
    const after = nextRules.get(keyValue);
    const previousUntil = before?.silenceUntil ?? null;
    const silenceUntil = after?.silenceUntil ?? null;
    if (previousUntil === silenceUntil) continue;
    const rule = after ?? before!;
    changes.push({ at: nowMs, configRevision: next.state.revision, ruleId: rule.id, category: rule.category,
      previousUntil, silenceUntil });
  }
  if (!changes.length) return { changed: false, state: audit.state, recorded: 0 };
  if (audit.state.sequence > Number.MAX_SAFE_INTEGER - changes.length) throw new PublicError('限流预警静默审计序号已达上限');
  const entries = [...audit.state.entries, ...changes.map((change, index) => ({ ...change,
    id: audit.state.sequence + index + 1 }))].slice(-LIMIT);
  return { changed: true, state: { version: 1 as const, sequence: audit.state.sequence + changes.length, entries },
    recorded: changes.length };
}

function parsePositive(value: string | null): number | null | undefined {
  if (value === null) return null;
  return /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

function parseTime(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return timestamp(parsed) && new Date(parsed).toISOString() === value ? parsed : undefined;
}

export function parseApiRateLimitSilenceAuditQuery(params: URLSearchParams): ApiRateLimitSilenceAuditQuery {
  const allowed = new Set(['beforeId', 'ruleId', 'category', 'from', 'through', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeId = parsePositive(params.get('beforeId'));
  const ruleText = params.get('ruleId');
  const ruleId = ruleText === null ? null : validRuleId(ruleText) ? ruleText : undefined;
  const categoryText = params.get('category');
  const category = categoryText === null ? null : categories.includes(categoryText) ? categoryText as ApiRateLimitReportCategory : undefined;
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  if (invalid || beforeId === undefined || ruleId === undefined || category === undefined || fromAt === undefined ||
      throughAt === undefined || limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt) {
    throw new PublicError('限流预警静默审计查询参数无效');
  }
  return { beforeId, ruleId, category, fromAt, throughAt, limit };
}

export function parseApiRateLimitSilenceAuditReportQuery(params: URLSearchParams): ApiRateLimitSilenceAuditReportQuery {
  const allowed = new Set(['ruleId', 'category', 'from', 'through', 'granularity', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const ruleText = params.get('ruleId');
  const ruleId = ruleText === null ? null : validRuleId(ruleText) ? ruleText : undefined;
  const categoryText = params.get('category');
  const category = categoryText === null ? null : categories.includes(categoryText)
    ? categoryText as ApiRateLimitReportCategory : undefined;
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const granularity = params.get('granularity') ?? 'day';
  const formatText = params.get('format');
  const format = formatText === null ? undefined : ['json', 'ndjson', 'csv'].includes(formatText)
    ? formatText as NonNullable<ApiRateLimitSilenceAuditReportQuery['format']> : undefined;
  if (invalid || ruleId === undefined || category === undefined || fromAt === undefined || throughAt === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt || !['day', 'week'].includes(granularity) ||
      formatText !== null && format === undefined) {
    throw new PublicError('限流预警静默报表查询参数无效');
  }
  return { ruleId, category, fromAt, throughAt, granularity: granularity as 'day' | 'week', ...(format && { format }) };
}

export function queryApiRateLimitSilenceAudit(input: unknown, query: ApiRateLimitSilenceAuditQuery, nowMs = Date.now()) {
  const read = readApiRateLimitSilenceAudit(input, nowMs);
  if (!query || typeof query !== 'object' || query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.ruleId !== null && !validRuleId(query.ruleId) || query.category !== null && !categories.includes(query.category) ||
      query.fromAt !== null && !timestamp(query.fromAt) || query.throughAt !== null && !timestamp(query.throughAt) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt || !integer(query.limit, 1, 50)) {
    throw new PublicError('限流预警静默审计查询参数无效');
  }
  const selected = read.state.entries.filter(entry => (query.ruleId === null || entry.ruleId === query.ruleId) &&
    (query.category === null || entry.category === query.category) && (query.fromAt === null || entry.at >= query.fromAt) &&
    (query.throughAt === null || entry.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const entries = before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'api_rate_limit_alert_silence_audit' as const, generatedAt: nowMs,
    sequence: read.state.sequence, degraded: read.degraded, partial: read.partial, total: selected.length,
    filters: { ruleId: query.ruleId, category: query.category,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    entries: read.degraded ? [] : entries,
    nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export function apiRateLimitSilenceAuditReport(input: unknown, query: ApiRateLimitSilenceAuditReportQuery,
  nowMs = Date.now()): ApiRateLimitSilenceAuditReport {
  const read = readApiRateLimitSilenceAudit(input, nowMs);
  if (!query || typeof query !== 'object' || query.ruleId !== null && !validRuleId(query.ruleId) ||
      query.category !== null && !categories.includes(query.category) ||
      query.fromAt !== null && !timestamp(query.fromAt) || query.throughAt !== null && !timestamp(query.throughAt) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      query.granularity !== 'day' && query.granularity !== 'week' ||
      query.format !== undefined && !['json', 'ndjson', 'csv'].includes(query.format)) {
    throw new PublicError('限流预警静默报表查询参数无效');
  }
  const selected = read.state.entries.filter(entry => (query.ruleId === null || entry.ruleId === query.ruleId) &&
    (query.category === null || entry.category === query.category) && (query.fromAt === null || entry.at >= query.fromAt) &&
    (query.throughAt === null || entry.at <= query.throughAt));
  const startOfBucket = (at: number) => {
    const date = new Date(at);
    const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    if (query.granularity === 'day') return day;
    const weekday = new Date(day).getUTCDay();
    return day - ((weekday + 6) % 7) * 86_400_000;
  };
  const groups = new Map<string, { period: string; ruleId: string; category: ApiRateLimitReportCategory;
    changes: number; started: number; extended: number; ended: number; requestedSilenceMs: number;
    lastAt: number; lastSilenceUntil: number | null }>();
  for (const entry of selected) {
    const period = new Date(startOfBucket(entry.at)).toISOString().slice(0, 10);
    const key = `${period}\0${entry.ruleId}\0${entry.category}`;
    const current = groups.get(key) ?? { period, ruleId: entry.ruleId, category: entry.category,
      changes: 0, started: 0, extended: 0, ended: 0, requestedSilenceMs: 0,
      lastAt: entry.at, lastSilenceUntil: entry.silenceUntil };
    current.changes++;
    if (entry.previousUntil === null && entry.silenceUntil !== null) current.started++;
    else if (entry.previousUntil !== null && entry.silenceUntil !== null) current.extended++;
    else if (entry.previousUntil !== null && entry.silenceUntil === null) current.ended++;
    if (entry.silenceUntil !== null) current.requestedSilenceMs += Math.max(0, entry.silenceUntil - entry.at);
    if (entry.at >= current.lastAt) {
      current.lastAt = entry.at;
      current.lastSilenceUntil = entry.silenceUntil;
    }
    groups.set(key, current);
  }
  const entries = [...groups.values()].sort((left, right) => right.period.localeCompare(left.period) ||
    left.ruleId.localeCompare(right.ruleId, 'en') || left.category.localeCompare(right.category, 'en'));
  return { version: 1 as const, scope: 'api_rate_limit_alert_silence_report' as const, generatedAt: nowMs,
    degraded: read.degraded, partial: read.partial, granularity: query.granularity,
    filters: { ruleId: query.ruleId, category: query.category,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    coverage: { sequence: read.state.sequence, retainedChanges: read.state.entries.length,
      retainedFromId: read.state.entries[0]?.id ?? null, retainedThroughId: read.state.entries.at(-1)?.id ?? null },
    totals: { changes: selected.length, started: selected.filter(entry => entry.previousUntil === null && entry.silenceUntil !== null).length,
      extended: selected.filter(entry => entry.previousUntil !== null && entry.silenceUntil !== null).length,
      ended: selected.filter(entry => entry.previousUntil !== null && entry.silenceUntil === null).length,
      requestedSilenceMs: selected.reduce((sum, entry) => sum + (entry.silenceUntil === null
        ? 0 : Math.max(0, entry.silenceUntil - entry.at)), 0) },
    groups: read.degraded ? [] : entries };
}

function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@\-]/.test(text)) text = `\t${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function exportApiRateLimitSilenceAuditReport(report: ApiRateLimitSilenceAuditReport,
  format: NonNullable<ApiRateLimitSilenceAuditReportQuery['format']>) {
  if (!report || report.scope !== 'api_rate_limit_alert_silence_report' || !['json', 'ndjson', 'csv'].includes(format)) {
    throw new PublicError('限流预警静默报表导出参数无效');
  }
  const filename = `api-rate-limit-silence-report.${format}`;
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(report, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    const { groups, ...metadata } = report;
    text = [JSON.stringify({ recordType: 'manifest', ...metadata }), ...groups.map(group =>
      JSON.stringify({ recordType: 'period', ...group }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'scope', 'generated_at', 'degraded', 'partial', 'granularity', 'sequence',
      'retained_changes', 'retained_from_id', 'retained_through_id', 'filter_rule_id', 'filter_category', 'filter_from',
      'filter_through', 'period', 'rule_id', 'category', 'changes', 'started', 'extended', 'ended', 'requested_silence_ms',
      'last_at', 'last_silence_until'];
    const generatedAt = new Date(report.generatedAt).toISOString();
    const metadata = ['manifest', report.version, report.scope, generatedAt, report.degraded, report.partial, report.granularity,
      report.coverage.sequence, report.coverage.retainedChanges, report.coverage.retainedFromId,
      report.coverage.retainedThroughId, report.filters.ruleId, report.filters.category, report.filters.from,
      report.filters.through];
    const rows: unknown[][] = [columns, [...metadata, ...Array(columns.length - metadata.length).fill(null)]];
    rows.push(['totals', report.version, report.scope, generatedAt, report.degraded, report.partial, report.granularity,
      report.coverage.sequence, report.coverage.retainedChanges, report.coverage.retainedFromId,
      report.coverage.retainedThroughId, report.filters.ruleId, report.filters.category, report.filters.from,
      report.filters.through, null, null, null, report.totals.changes, report.totals.started, report.totals.extended,
      report.totals.ended, report.totals.requestedSilenceMs, null, null]);
    for (const group of report.groups) rows.push(['period', report.version, report.scope, generatedAt, report.degraded,
      report.partial, report.granularity, report.coverage.sequence, report.coverage.retainedChanges,
      report.coverage.retainedFromId, report.coverage.retainedThroughId, report.filters.ruleId,
      report.filters.category, report.filters.from, report.filters.through, group.period, group.ruleId, group.category,
      group.changes, group.started, group.extended, group.ended, group.requestedSilenceMs,
      new Date(group.lastAt).toISOString(), group.lastSilenceUntil === null ? null : new Date(group.lastSilenceUntil).toISOString()]);
    text = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
  }
  const bytes = new TextEncoder().encode(text).byteLength;
  return { format, filename, contentType, text, bytes, sha256: await sha256(text) };
}
