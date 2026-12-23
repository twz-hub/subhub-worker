import { PublicError } from './util';

export const SUBSCRIPTION_ACCESS_LEDGER_LIMITS = Object.freeze({ entries: 256, page: 50, maxPage: 100, maxBytes: 131072 });

export const SUBSCRIPTION_ACCESS_EVENTS = Object.freeze(['requested', 'reapplied', 'approved', 'rejected', 'disabled', 'rotated'] as const);
export type SubscriptionAccessEventCode = typeof SUBSCRIPTION_ACCESS_EVENTS[number];
export type SubscriptionAccessStatus = 'pending' | 'approved' | 'rejected' | 'disabled';
export type SubscriptionAccessRole = 'user' | 'admin';

export interface SubscriptionAccessLedgerEvent {
  revision: number;
  userId: string;
  event: SubscriptionAccessEventCode;
  previousStatus: SubscriptionAccessStatus | null;
  status: SubscriptionAccessStatus;
  actorId: string;
  actorRole: SubscriptionAccessRole;
  at: string;
}

export interface SubscriptionAccessHistoryQuery {
  userId: string | null;
  event: SubscriptionAccessEventCode | null;
  beforeRevision: number | null;
  limit: number;
  format: 'json' | 'ndjson' | 'csv';
}

export interface SubscriptionAccessLedgerMeta { sequence: number; retainedCount: number }
export interface SubscriptionAccessLedgerWrite {
  userId: string;
  event: SubscriptionAccessEventCode;
  previousStatus: SubscriptionAccessStatus | null;
  status: SubscriptionAccessStatus;
  actorId: string;
  actorRole: SubscriptionAccessRole;
  at: string;
}
export interface SubscriptionAccessLedgerRead {
  degraded: boolean;
  sequence: number;
  partial: boolean;
  firstRevision: number | null;
  events: SubscriptionAccessLedgerEvent[];
}

const eventSet = new Set<string>(SUBSCRIPTION_ACCESS_EVENTS);
const statusSet = new Set<string>(['pending', 'approved', 'rejected', 'disabled']);
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const timestamp = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const parsed = Date.parse(value.replace(' ', 'T') + '+08:00');
  return Number.isFinite(parsed) && new Date(parsed + 8 * 60 * 60_000).toISOString().slice(0, 19).replace('T', ' ') === value;
};

function ledgerValid(maximumEntries: number) {
  return `(
    (SELECT COUNT(*) FROM user_subscription_access_events) <= ${maximumEntries}
    AND COALESCE((SELECT MAX(revision) FROM user_subscription_access_events),0) =
      COALESCE((SELECT seq FROM sqlite_sequence WHERE name='user_subscription_access_events'),0)
    AND ((SELECT COUNT(*) FROM user_subscription_access_events)=0 OR
      (SELECT MIN(revision) FROM user_subscription_access_events) =
        (SELECT MAX(revision) FROM user_subscription_access_events) - (SELECT COUNT(*) FROM user_subscription_access_events) + 1)
    AND NOT EXISTS (SELECT 1 FROM user_subscription_access_events WHERE schema_version<>1 OR
      length(user_id)<1 OR length(user_id)>128 OR user_id GLOB '*[^A-Za-z0-9_-]*' OR
      length(actor_id)<1 OR length(actor_id)>128 OR actor_id GLOB '*[^A-Za-z0-9_-]*' OR
      event_code NOT IN ('requested','reapplied','approved','rejected','disabled','rotated') OR
      status NOT IN ('pending','approved','rejected','disabled') OR actor_role NOT IN ('user','admin') OR
      occurred_at NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]' OR
      strftime('%Y-%m-%d %H:%M:%S',occurred_at) IS NOT occurred_at OR
      NOT ((event_code='requested' AND previous_status IS NULL AND status='pending' AND actor_role='user') OR
        (event_code='reapplied' AND previous_status IN ('rejected','disabled') AND status='pending' AND actor_role='user') OR
        (event_code='approved' AND previous_status='pending' AND status='approved' AND actor_role='admin') OR
        (event_code='rejected' AND previous_status='pending' AND status='rejected' AND actor_role='admin') OR
        (event_code='disabled' AND previous_status='approved' AND status='disabled' AND actor_role='admin') OR
        (event_code='rotated' AND previous_status='approved' AND status='approved' AND actor_role='user')))
  )`;
}

export const SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID = ledgerValid(SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries);
const ledgerValidAfterAppend = ledgerValid(SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries + 1);

export function subscriptionAccessLedgerGuardStatement(db: D1Database) {
  return db.prepare(`SELECT CASE WHEN ${SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID} THEN 1 ELSE 0 END AS valid`);
}

export function subscriptionAccessLedgerInsertStatement(db: D1Database, event: SubscriptionAccessLedgerWrite) {
  return db.prepare(`INSERT INTO user_subscription_access_events(schema_version,user_id,event_code,previous_status,status,actor_id,actor_role,occurred_at)
    SELECT 1,?,?,?,?,?,?,? WHERE changes()=1 AND ${SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID}`)
    .bind(event.userId, event.event, event.previousStatus, event.status, event.actorId, event.actorRole, event.at);
}

export function subscriptionAccessLedgerPruneStatement(db: D1Database) {
  return db.prepare(`DELETE FROM user_subscription_access_events WHERE changes()=1 AND ${ledgerValidAfterAppend} AND revision IN (
    SELECT revision FROM user_subscription_access_events ORDER BY revision DESC LIMIT -1 OFFSET ${SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries}
  )`);
}

export function subscriptionAccessLedgerGuardIsValid(result: unknown): boolean {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  const rows = (result as { results?: unknown }).results;
  return Array.isArray(rows) && rows.length === 1 && !!rows[0] && typeof rows[0] === 'object' &&
    (rows[0] as Record<string, unknown>).valid === 1;
}

export function subscriptionAccessLedgerReturnedRow(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const rows = (result as { results?: unknown }).results;
  return Array.isArray(rows) && rows.length === 1 && rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0])
    ? rows[0] as Record<string, unknown> : null;
}

function isEventTransition(event: unknown, previousStatus: unknown, status: unknown, actorRole: unknown): boolean {
  switch (event) {
    case 'requested': return previousStatus === null && status === 'pending' && actorRole === 'user';
    case 'reapplied': return ['rejected', 'disabled'].includes(String(previousStatus)) && status === 'pending' && actorRole === 'user';
    case 'approved': return previousStatus === 'pending' && status === 'approved' && actorRole === 'admin';
    case 'rejected': return previousStatus === 'pending' && status === 'rejected' && actorRole === 'admin';
    case 'disabled': return previousStatus === 'approved' && status === 'disabled' && actorRole === 'admin';
    case 'rotated': return previousStatus === 'approved' && status === 'approved' && actorRole === 'user';
    default: return false;
  }
}

function readEvent(value: unknown): SubscriptionAccessLedgerEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const previousStatus = row.previous_status ?? null;
  if (!Number.isSafeInteger(row.revision) || Number(row.revision) < 1 || !identifier(row.user_id) || !eventSet.has(String(row.event_code)) ||
      previousStatus !== null && !statusSet.has(String(previousStatus)) || !statusSet.has(String(row.status)) ||
      !identifier(row.actor_id) || !['user', 'admin'].includes(String(row.actor_role)) || !timestamp(row.occurred_at) ||
      !isEventTransition(row.event_code, previousStatus, row.status, row.actor_role)) return null;
  return { revision: Number(row.revision), userId: row.user_id, event: row.event_code as SubscriptionAccessEventCode,
    previousStatus: previousStatus as SubscriptionAccessStatus | null, status: row.status as SubscriptionAccessStatus,
    actorId: row.actor_id, actorRole: row.actor_role as SubscriptionAccessRole, at: row.occurred_at };
}

export function readSubscriptionAccessLedger(metaInput: unknown, rowInputs: unknown[]): SubscriptionAccessLedgerRead {
  const invalid = (): SubscriptionAccessLedgerRead => ({ degraded: true, sequence: 0, partial: false, firstRevision: null, events: [] });
  if (!metaInput || typeof metaInput !== 'object' || Array.isArray(metaInput) || !Array.isArray(rowInputs)) return invalid();
  const meta = metaInput as Record<string, unknown>;
  const sequence = meta.sequence, retainedCount = meta.retainedCount;
  if (!Number.isSafeInteger(sequence) || Number(sequence) < 0 || !Number.isSafeInteger(retainedCount) || Number(retainedCount) < 0 ||
      Number(retainedCount) > SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries || rowInputs.length !== Number(retainedCount)) return invalid();
  if (rowInputs.length > SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries) return invalid();
  const events = rowInputs.map(readEvent);
  if (events.some(event => event === null)) return invalid();
  const verified = events as SubscriptionAccessLedgerEvent[];
  if (new TextEncoder().encode(JSON.stringify(verified)).byteLength > SUBSCRIPTION_ACCESS_LEDGER_LIMITS.maxBytes) return invalid();
  if (verified.length === 0) {
    if (Number(sequence) !== 0) return invalid();
    return { degraded: false, sequence: 0, partial: false, firstRevision: null, events: [] };
  }
  const firstRevision = verified[0].revision;
  for (let index = 0; index < verified.length; index++) {
    if (verified[index].revision !== firstRevision + index) return invalid();
  }
  if (verified.at(-1)!.revision !== Number(sequence) || firstRevision !== Number(sequence) - verified.length + 1) return invalid();
  return { degraded: false, sequence: Number(sequence), partial: firstRevision > 1, firstRevision, events: verified };
}

export function parseSubscriptionAccessHistoryQuery(params: URLSearchParams): SubscriptionAccessHistoryQuery {
  const allowed = new Set(['userId', 'event', 'beforeRevision', 'limit', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.has(key) || params.getAll(key).length !== 1) invalid = true; });
  if (invalid) throw new PublicError('订阅授权历史筛选参数无效');
  const userId = params.get('userId'), event = params.get('event'), rawBefore = params.get('beforeRevision');
  const rawLimit = params.get('limit'), format = params.get('format') ?? 'json';
  if (userId !== null && !identifier(userId) || event !== null && !eventSet.has(event) ||
      rawBefore !== null && !/^[1-9]\d{0,15}$/.test(rawBefore) || rawLimit !== null && !/^(?:0|[1-9]\d*)$/.test(rawLimit) ||
      !['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('订阅授权历史筛选参数无效');
  const beforeRevision = rawBefore === null ? null : Number(rawBefore), limit = rawLimit === null ? SUBSCRIPTION_ACCESS_LEDGER_LIMITS.page : Number(rawLimit);
  if (beforeRevision !== null && !Number.isSafeInteger(beforeRevision) || !Number.isSafeInteger(limit) ||
      limit < 1 || limit > SUBSCRIPTION_ACCESS_LEDGER_LIMITS.maxPage) throw new PublicError('订阅授权历史筛选参数无效');
  return { userId, event: event as SubscriptionAccessEventCode | null, beforeRevision, limit,
    format: format as SubscriptionAccessHistoryQuery['format'] };
}

export function querySubscriptionAccessLedger(read: SubscriptionAccessLedgerRead, query: SubscriptionAccessHistoryQuery) {
  if (read.degraded) throw new PublicError('订阅授权历史账本损坏，拒绝读取');
  let matched = read.events.filter(event => (!query.userId || event.userId === query.userId) && (!query.event || event.event === query.event));
  if (query.beforeRevision !== null) {
    const cursor = read.events.find(event => event.revision === query.beforeRevision);
    if (!cursor || query.userId && cursor.userId !== query.userId || query.event && cursor.event !== query.event) {
      throw new SubscriptionAccessHistoryCursorError();
    }
  }
  const total = matched.length;
  if (query.beforeRevision !== null) matched = matched.filter(event => event.revision < query.beforeRevision!);
  matched = matched.slice().reverse();
  const hasMore = matched.length > query.limit;
  const entries = matched.slice(0, query.limit);
  return { version: 1 as const, scope: 'subscription_access_history' as const, sequence: read.sequence, partial: read.partial,
    coverage: 'since_ledger_migration' as const, total, filters: { userId: query.userId, event: query.event }, entries,
    nextBeforeRevision: hasMore ? entries.at(-1)?.revision ?? null : null };
}

export class SubscriptionAccessHistoryCursorError extends Error {
  constructor() { super('订阅授权历史游标已失效或与筛选不匹配'); }
}

function csv(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function serializeSubscriptionAccessHistory(result: ReturnType<typeof querySubscriptionAccessLedger>, format: 'json' | 'ndjson' | 'csv', generatedAt: string) {
  const summary = { version: result.version, scope: result.scope, generatedAt, sequence: result.sequence,
    partial: result.partial, coverage: result.coverage, total: result.total, filters: result.filters,
    nextBeforeRevision: result.nextBeforeRevision };
  if (format === 'json') return { body: JSON.stringify({ ok: true, ...summary, entries: result.entries }),
    contentType: 'application/json; charset=utf-8', filename: 'subscription-access-history.json' };
  if (format === 'ndjson') return { body: [JSON.stringify({ type: 'summary', ok: true, ...summary }),
    ...result.entries.map(entry => JSON.stringify({ type: 'event', ...entry }))].join('\n') + '\n',
    contentType: 'application/x-ndjson; charset=utf-8', filename: 'subscription-access-history.ndjson' };
  const columns = ['record_type', 'version', 'scope', 'generated_at', 'sequence', 'partial', 'coverage', 'total',
    'filter_user_id', 'filter_event', 'next_before_revision', 'revision', 'user_id', 'event', 'previous_status', 'status', 'actor_id', 'actor_role', 'at'];
  const rows: unknown[][] = [columns,
    ['summary', summary.version, summary.scope, summary.generatedAt, summary.sequence, summary.partial, summary.coverage, summary.total,
      summary.filters.userId, summary.filters.event, summary.nextBeforeRevision, ...Array(8).fill(null)],
    ...result.entries.map(entry => ['event', null, null, null, null, null, null, null, null, null, null,
      entry.revision, entry.userId, entry.event, entry.previousStatus, entry.status, entry.actorId, entry.actorRole, entry.at])];
  return { body: rows.map(row => row.map(csv).join(',')).join('\r\n') + '\r\n',
    contentType: 'text/csv; charset=utf-8', filename: 'subscription-access-history.csv' };
}
