import { ALERT_CHANNEL_CODES, type AlertChannelCode } from './alert-channels-v2';
import { PublicError, sha256, textEncoder } from './util';
import { ALERT_SUBSCRIPTION_LIMITS, type AlertSubscriptionEvent, type AlertSubscriptionSeverity,
  type matchAlertSubscriptions } from './alert-subscriptions';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
export const ALERT_SUBSCRIPTION_AUDIT_LIMITS = Object.freeze({ entries: 128, bytes: 64 * 1024, page: 50,
  eventsPerMatch: ALERT_SUBSCRIPTION_LIMITS.events });
export type AlertSubscriptionAuditFormat = 'json' | 'ndjson' | 'csv';
export type AlertSubscriptionAuditMode = 'live';

export interface AlertSubscriptionAuditDecision {
  code: AlertChannelCode;
  severity: AlertSubscriptionSeverity;
  occurrences: number;
  matchedEvents: number;
  unmatchedEvents: number;
  matchedSubscriptionIds: string[];
}

interface StoredAlertSubscriptionAuditDecision {
  code: AlertChannelCode;
  severity: AlertSubscriptionSeverity;
  occurrences: number;
  matchedEvents: number;
  unmatchedEvents: number;
  matchedSubscriptionMask: string;
}

interface StoredAlertSubscriptionAuditEntry {
  id: number;
  at: number;
  mode: AlertSubscriptionAuditMode;
  subscriptionRevision: number | null;
  degraded: boolean;
  eventCount: number;
  matchedRoutes: number;
  matchedEvents: number;
  unmatchedEvents: number;
  subscriptionIds: string[];
  decisions: StoredAlertSubscriptionAuditDecision[];
}

export interface AlertSubscriptionAuditEntry extends Omit<StoredAlertSubscriptionAuditEntry, 'subscriptionIds' | 'decisions'> {
  decisions: AlertSubscriptionAuditDecision[];
}

export interface AlertSubscriptionAuditState { version: 1; sequence: number; entries: StoredAlertSubscriptionAuditEntry[] }
export interface AlertSubscriptionAuditQuery {
  beforeId: number | null;
  fromAt: number | null;
  throughAt: number | null;
  code: AlertChannelCode | null;
  subscriptionId: string | null;
  result: 'matched' | 'unmatched' | null;
  limit: number;
}

const codes = new Set<string>(ALERT_CHANNEL_CODES);
const severities: AlertSubscriptionSeverity[] = ['notice', 'alert', 'critical'];
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number => Number.isSafeInteger(value) &&
  Number(value) >= minimum && Number(value) <= maximum;
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const empty = (): AlertSubscriptionAuditState => ({ version: 1, sequence: 0, entries: [] });
const encodedBytes = (state: AlertSubscriptionAuditState) => textEncoder.encode(JSON.stringify(state)).byteLength;
const validSubscriptionId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);

function validDecision(value: unknown, subscriptionIds: string[]): value is StoredAlertSubscriptionAuditDecision {
  return record(value) && exactKeys(value, ['code', 'severity', 'occurrences', 'matchedEvents', 'unmatchedEvents', 'matchedSubscriptionMask']) &&
    typeof value.code === 'string' && codes.has(value.code) && severities.includes(value.severity as AlertSubscriptionSeverity) &&
    integer(value.occurrences, 1, ALERT_SUBSCRIPTION_AUDIT_LIMITS.eventsPerMatch) &&
    integer(value.matchedEvents, 0, value.occurrences) && integer(value.unmatchedEvents, 0, value.occurrences) &&
    value.matchedEvents + value.unmatchedEvents === value.occurrences &&
    typeof value.matchedSubscriptionMask === 'string' && /^[a-f0-9]{8}$/.test(value.matchedSubscriptionMask) &&
    BigInt(`0x${value.matchedSubscriptionMask}`) < 1n << BigInt(subscriptionIds.length) &&
    (BigInt(`0x${value.matchedSubscriptionMask}`) !== 0n ? value.matchedEvents === value.occurrences && value.unmatchedEvents === 0
      : value.matchedEvents === 0 && value.unmatchedEvents === value.occurrences);
}

function populationCount(value: bigint): number {
  let current = value, count = 0;
  while (current) { count += Number(current & 1n); current >>= 1n; }
  return count;
}

function validEntry(value: unknown, nowMs: number): value is StoredAlertSubscriptionAuditEntry {
  const decisions = record(value) && Array.isArray(value.decisions) ? value.decisions as StoredAlertSubscriptionAuditDecision[] : [];
  return record(value) && exactKeys(value, ['id', 'at', 'mode', 'subscriptionRevision', 'degraded', 'eventCount', 'matchedRoutes',
    'matchedEvents', 'unmatchedEvents', 'subscriptionIds', 'decisions']) && integer(value.id, 1) && integer(value.at, 0, nowMs) && value.mode === 'live' &&
    (value.subscriptionRevision === null || integer(value.subscriptionRevision)) && typeof value.degraded === 'boolean' &&
    (value.degraded ? value.subscriptionRevision === null : integer(value.subscriptionRevision)) &&
    integer(value.eventCount, 0, ALERT_SUBSCRIPTION_AUDIT_LIMITS.eventsPerMatch) &&
    integer(value.matchedRoutes, 0, value.eventCount * ALERT_SUBSCRIPTION_LIMITS.subscriptions) && integer(value.matchedEvents, 0, value.eventCount) &&
    integer(value.unmatchedEvents, 0, value.eventCount) && value.matchedEvents + value.unmatchedEvents === value.eventCount &&
    Array.isArray(value.subscriptionIds) && value.subscriptionIds.length <= ALERT_SUBSCRIPTION_LIMITS.subscriptions && value.subscriptionIds.every(validSubscriptionId) &&
    new Set(value.subscriptionIds).size === value.subscriptionIds.length &&
    [...value.subscriptionIds].sort((first, second) => first.localeCompare(second, 'en')).join(',') === value.subscriptionIds.join(',') &&
    Array.isArray(value.decisions) && decisions.length <= ALERT_CHANNEL_CODES.length * severities.length &&
    decisions.every(decision => validDecision(decision, value.subscriptionIds as string[])) &&
    new Set(decisions.map(decision => `${decision.code}:${decision.severity}`)).size === decisions.length &&
    decisions.reduce((sum, decision) => sum + decision.occurrences, 0) === value.eventCount &&
    decisions.reduce((sum, decision) => sum + decision.matchedEvents, 0) === value.matchedEvents &&
    decisions.reduce((sum, decision) => sum + decision.unmatchedEvents, 0) === value.unmatchedEvents &&
    decisions.reduce((sum, decision) => sum + decision.occurrences * populationCount(BigInt(`0x${decision.matchedSubscriptionMask}`)), 0) === value.matchedRoutes &&
    value.subscriptionIds.every((_id, index) => decisions.some(decision =>
      (BigInt(`0x${decision.matchedSubscriptionMask}`) & (1n << BigInt(index))) !== 0n)) &&
    (!value.degraded || value.subscriptionRevision === null && value.matchedRoutes === 0 && value.matchedEvents === 0 &&
      value.unmatchedEvents === value.eventCount && value.subscriptionIds.length === 0);
}

export function readAlertSubscriptionAudit(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true, partial: false });
  if (!integer(nowMs, 0, MAX_TIMESTAMP)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false, partial: false };
  if (!record(input) || !exactKeys(input, ['version', 'sequence', 'entries']) || input.version !== 1 || !integer(input.sequence) ||
      !Array.isArray(input.entries) || input.entries.length > ALERT_SUBSCRIPTION_AUDIT_LIMITS.entries || input.entries.length > Number(input.sequence)) return fail();
  const entries: StoredAlertSubscriptionAuditEntry[] = [];
  const firstId = Number(input.sequence) - input.entries.length + 1;
  let previousAt = -1;
  for (const [index, candidate] of input.entries.entries()) {
    if (!validEntry(candidate, nowMs) || candidate.id !== firstId + index || candidate.at < previousAt) return fail();
    previousAt = candidate.at;
    entries.push({ ...candidate, subscriptionIds: [...candidate.subscriptionIds],
      decisions: candidate.decisions.map(decision => ({ ...decision })) });
  }
  const state: AlertSubscriptionAuditState = { version: 1, sequence: input.sequence, entries };
  if (state.sequence > 0 && !entries.length || encodedBytes(state) > ALERT_SUBSCRIPTION_AUDIT_LIMITS.bytes) return fail();
  return { state, degraded: false, partial: state.sequence > entries.length };
}

function materializeEntry(entry: StoredAlertSubscriptionAuditEntry): AlertSubscriptionAuditEntry {
  return { id: entry.id, at: entry.at, mode: entry.mode, subscriptionRevision: entry.subscriptionRevision,
    degraded: entry.degraded, eventCount: entry.eventCount, matchedRoutes: entry.matchedRoutes,
    matchedEvents: entry.matchedEvents, unmatchedEvents: entry.unmatchedEvents,
    decisions: entry.decisions.map(decision => {
      const mask = BigInt(`0x${decision.matchedSubscriptionMask}`);
      return { code: decision.code, severity: decision.severity, occurrences: decision.occurrences,
        matchedEvents: decision.matchedEvents, unmatchedEvents: decision.unmatchedEvents,
        matchedSubscriptionIds: entry.subscriptionIds.filter((_id, index) => (mask & (1n << BigInt(index))) !== 0n) };
    }) };
}

function eventKey(event: AlertSubscriptionEvent): string { return `${event.code}:${event.severity}`; }

function decisionIncludesSubscription(entry: StoredAlertSubscriptionAuditEntry, decision: StoredAlertSubscriptionAuditDecision,
  subscriptionId: string): boolean {
  const index = entry.subscriptionIds.indexOf(subscriptionId);
  return index >= 0 && (BigInt(`0x${decision.matchedSubscriptionMask}`) & (1n << BigInt(index))) !== 0n;
}

export function appendAlertSubscriptionMatchAudit(input: unknown, eventsInput: AlertSubscriptionEvent[],
  match: ReturnType<typeof matchAlertSubscriptions>, nowMs = Date.now()) {
  const read = readAlertSubscriptionAudit(input, nowMs);
  if (read.degraded) throw new PublicError('告警订阅匹配审计存储损坏');
  if (!integer(nowMs, 0, MAX_TIMESTAMP) || !Array.isArray(eventsInput) || eventsInput.length > ALERT_SUBSCRIPTION_AUDIT_LIMITS.eventsPerMatch ||
      !match || typeof match !== 'object' || !Array.isArray(match.routes) || match.eventCount !== eventsInput.length ||
      typeof match.degraded !== 'boolean' || match.matched !== match.routes.length ||
      (match.subscriptionRevision !== null && !integer(match.subscriptionRevision))) throw new PublicError('告警订阅匹配审计输入无效');
  if (nowMs < (read.state.entries.at(-1)?.at ?? 0)) throw new PublicError('告警订阅匹配审计时间不能倒退');
  const events = eventsInput.map(event => {
    if (!record(event) || !exactKeys(event, ['code', 'severity']) || typeof event.code !== 'string' || !codes.has(event.code) ||
        !severities.includes(event.severity as AlertSubscriptionSeverity)) throw new PublicError('告警订阅匹配审计事件无效');
    return { code: event.code as AlertChannelCode, severity: event.severity as AlertSubscriptionSeverity };
  });
  const subscriptionsByEvent = events.map(() => new Set<string>());
  const allIds = new Set<string>();
  for (const route of match.routes) {
    if (!record(route) || !validSubscriptionId(route.subscriptionId) || !integer(route.eventIndex, 0, Math.max(0, events.length - 1)) ||
        !events[route.eventIndex] || route.code !== events[route.eventIndex].code || route.severity !== events[route.eventIndex].severity) {
      throw new PublicError('告警订阅匹配审计路由无效');
    }
    const subscribers = subscriptionsByEvent[route.eventIndex];
    if (subscribers.has(route.subscriptionId)) throw new PublicError('告警订阅匹配审计路由无效');
    subscribers.add(route.subscriptionId);
    allIds.add(route.subscriptionId);
    if (allIds.size > ALERT_SUBSCRIPTION_LIMITS.subscriptions) throw new PublicError('告警订阅匹配审计路由无效');
  }
  const subscriptionIds = [...allIds].sort((first, second) => first.localeCompare(second, 'en'));
  const grouped = new Map<string, StoredAlertSubscriptionAuditDecision>();
  let matchedEvents = 0;
  for (const [index, event] of events.entries()) {
    const key = eventKey(event);
    const subscribers = subscriptionsByEvent[index];
    const mask = subscriptionIds.reduce((bits, id, position) => subscribers.has(id) ? bits | (1n << BigInt(position)) : bits, 0n);
    const matchedSubscriptionMask = mask.toString(16).padStart(8, '0');
    const decision = grouped.get(key) ?? { ...event, occurrences: 0, matchedEvents: 0, unmatchedEvents: 0, matchedSubscriptionMask };
    if (decision.matchedSubscriptionMask !== matchedSubscriptionMask) throw new PublicError('告警订阅匹配审计结果不一致');
    decision.occurrences++;
    if (subscribers.size) {
      decision.matchedEvents++;
      matchedEvents++;
    } else decision.unmatchedEvents++;
    grouped.set(key, decision);
  }
  const decisions = [...grouped.values()].sort((first, second) => first.code.localeCompare(second.code, 'en') ||
    severities.indexOf(first.severity) - severities.indexOf(second.severity));
  const entry: StoredAlertSubscriptionAuditEntry = { id: read.state.sequence + 1, at: nowMs, mode: 'live',
    subscriptionRevision: match.subscriptionRevision, degraded: match.degraded, eventCount: events.length,
    matchedRoutes: match.matched, matchedEvents, unmatchedEvents: events.length - matchedEvents,
    subscriptionIds, decisions };
  if (!validEntry(entry, nowMs)) throw new PublicError('告警订阅匹配审计结果无效');
  const entries = [...read.state.entries, entry].slice(-ALERT_SUBSCRIPTION_AUDIT_LIMITS.entries);
  const state: AlertSubscriptionAuditState = { version: 1, sequence: entry.id, entries };
  let bytes = encodedBytes(state);
  while (bytes > ALERT_SUBSCRIPTION_AUDIT_LIMITS.bytes) {
    if (entries.length === 1) throw new PublicError('告警订阅匹配审计记录过大');
    bytes -= textEncoder.encode(JSON.stringify(entries.shift())).byteLength + 1;
  }
  return { state, appended: materializeEntry(entry) };
}

export function parseAlertSubscriptionAuditQuery(params: URLSearchParams): AlertSubscriptionAuditQuery {
  const allowed = new Set(['beforeId', 'from', 'through', 'code', 'subscriptionId', 'result', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const parsePositive = (text: string | null) => text === null ? null : /^[1-9]\d{0,15}$/.test(text) &&
    Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  const parseTime = (text: string | null) => {
    if (text === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) return undefined;
    const value = Date.parse(text);
    return integer(value, 0, MAX_TIMESTAMP) && new Date(value).toISOString() === text ? value : undefined;
  };
  const beforeId = parsePositive(params.get('beforeId'));
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const codeText = params.get('code');
  const code = codeText === null ? null : codes.has(codeText) ? codeText as AlertChannelCode : undefined;
  const subscriptionText = params.get('subscriptionId');
  const subscriptionId = subscriptionText === null ? null : validSubscriptionId(subscriptionText) ? subscriptionText : undefined;
  const resultText = params.get('result');
  const result = resultText === null ? null : ['matched', 'unmatched'].includes(resultText) ? resultText as 'matched' | 'unmatched' : undefined;
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  if (invalid || beforeId === undefined || fromAt === undefined || throughAt === undefined || code === undefined ||
      subscriptionId === undefined || result === undefined || limit === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt) throw new PublicError('告警订阅匹配审计查询无效');
  return { beforeId, fromAt, throughAt, code, subscriptionId, result, limit };
}

export function queryAlertSubscriptionMatchAudit(input: unknown, query: AlertSubscriptionAuditQuery, nowMs = Date.now()) {
  return subscriptionAuditView(input, query, nowMs, false);
}

function subscriptionAuditView(input: unknown, query: AlertSubscriptionAuditQuery, nowMs: number, exporting: boolean) {
  if (!query || !integer(nowMs, 0, MAX_TIMESTAMP) || query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.fromAt !== null && !integer(query.fromAt, 0, MAX_TIMESTAMP) || query.throughAt !== null && !integer(query.throughAt, 0, MAX_TIMESTAMP) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt || query.code !== null && !codes.has(query.code) ||
      query.subscriptionId !== null && !validSubscriptionId(query.subscriptionId) || query.result !== null && !['matched', 'unmatched'].includes(query.result) ||
      !integer(query.limit, 1, ALERT_SUBSCRIPTION_AUDIT_LIMITS.page) || exporting && query.beforeId !== null) {
    throw new PublicError('告警订阅匹配审计查询无效');
  }
  const read = readAlertSubscriptionAudit(input, nowMs);
  const noDecisionFilters = query.code === null && query.subscriptionId === null && query.result === null;
  const resultFiltered = read.state.entries.filter(entry => (query.fromAt === null || entry.at >= query.fromAt) &&
    (query.throughAt === null || entry.at <= query.throughAt) && (noDecisionFilters && entry.decisions.length === 0 ||
      entry.decisions.some(decision => (!query.code || decision.code === query.code) &&
        (!query.subscriptionId || decisionIncludesSubscription(entry, decision, query.subscriptionId)) &&
        (!query.result || (query.result === 'matched' ? decision.matchedEvents > 0 : decision.unmatchedEvents > 0)))));
  const before = query.beforeId === null ? resultFiltered : resultFiltered.filter(entry => entry.id < query.beforeId!);
  const selectedEntries = exporting ? before : before.slice(-query.limit).reverse();
  const entries = selectedEntries.map(materializeEntry);
  return { version: 1 as const, scope: 'alert_subscription_match_decisions', sequence: read.state.sequence,
    generatedAt: nowMs, degraded: read.degraded, partial: read.partial, total: resultFiltered.length,
    filters: { from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString(), code: query.code,
    subscriptionId: query.subscriptionId, result: query.result }, entries,
    nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export function parseAlertSubscriptionAuditExportQuery(params: URLSearchParams) {
  const formatText = params.get('format') ?? 'json';
  const format = ['json', 'ndjson', 'csv'].includes(formatText) ? formatText as AlertSubscriptionAuditFormat : null;
  if (!format || params.getAll('format').length > 1 || params.has('beforeId') || params.has('limit')) {
    throw new PublicError('告警订阅匹配审计导出参数无效');
  }
  const queryParams = new URLSearchParams(params);
  queryParams.delete('format');
  return { format, query: parseAlertSubscriptionAuditQuery(queryParams) };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function exportAlertSubscriptionMatchAudit(input: unknown, query: AlertSubscriptionAuditQuery,
  format: AlertSubscriptionAuditFormat, nowMs = Date.now()) {
  if (!['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('告警订阅匹配审计导出格式无效');
  const view = subscriptionAuditView(input, query, nowMs, true);
  let text: string, contentType: string, extension: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n'; contentType = 'application/json; charset=utf-8'; extension = 'json';
  } else if (format === 'ndjson') {
    const manifest = { version: view.version, scope: view.scope, sequence: view.sequence, generatedAt: view.generatedAt,
      degraded: view.degraded, partial: view.partial, total: view.total, filters: view.filters };
    text = [JSON.stringify({ type: 'manifest', ...manifest }), ...view.entries.map(entry => JSON.stringify({ type: 'match', ...entry }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8'; extension = 'ndjson';
  } else {
    const columns = ['record_type', 'version', 'scope', 'sequence', 'generated_at', 'id', 'at', 'mode', 'subscription_revision',
      'degraded', 'event_count', 'matched_routes', 'matched_events', 'unmatched_events', 'code', 'severity', 'occurrences',
      'decision_matched_events', 'decision_unmatched_events', 'matched_subscription_ids', 'partial', 'total',
      'from', 'through', 'filter_code', 'filter_subscription_id', 'filter_result'];
    const metadata = [view.version, view.scope, view.sequence, new Date(view.generatedAt).toISOString()];
    const filters = [view.partial, view.total, view.filters.from, view.filters.through, view.filters.code,
      view.filters.subscriptionId, view.filters.result];
    const rows: unknown[][] = [columns, ['manifest', ...metadata, null, null, null, null, view.degraded,
      ...Array(10).fill(null), ...filters]];
    for (const entry of view.entries) {
      const match = ['match', ...metadata, entry.id, new Date(entry.at).toISOString(), entry.mode, entry.subscriptionRevision,
        entry.degraded, entry.eventCount, entry.matchedRoutes, entry.matchedEvents, entry.unmatchedEvents];
      if (!entry.decisions.length) rows.push([...match, ...Array(6).fill(null), ...filters]);
      for (const decision of entry.decisions) rows.push([...match, decision.code, decision.severity, decision.occurrences,
        decision.matchedEvents, decision.unmatchedEvents, decision.matchedSubscriptionIds.join('|'), ...filters]);
    }
    text = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8'; extension = 'csv';
  }
  return { ...view, format, text, contentType, filename: `alert-subscription-match-audit.${extension}`,
    bytes: textEncoder.encode(text).byteLength, sha256: await sha256(text) };
}
