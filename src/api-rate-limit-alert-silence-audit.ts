import { API_RATE_LIMITS } from './api-rate-limits';
import { readApiRateLimitAlertConfig } from './api-rate-limit-alerts';
import type { ApiRateLimitReportCategory } from './api-rate-limit-reports';
import { PublicError } from './util';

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
