import { PublicError } from './util';

export const AUDIT_MAX_ENTRIES = 200;
export const AUDIT_RETENTION_MS = 7 * 86_400_000;
const actions = new Set([
  'POST /api/nodes/tag-rules', 'POST /api/audit/alerts/policy',
  'POST /api/distribution/template', 'POST /api/config/rollback',
  'POST /api/distribution/groups',
  'POST /api/nodes/import', 'POST /api/nodes/delete', 'POST /api/nodes/clear', 'POST /api/nodes/test',
  'POST /api/nodes/rename', 'POST /api/nodes/set-group', 'POST /api/nodes/batch-group', 'POST /api/nodes/batch-disable',
  'POST /api/nodes/toggle-pin', 'POST /api/nodes/pin', 'POST /api/nodes/toggle-disable',
  'POST /api/subs/sync', 'POST /api/subs/update', 'POST /api/subs/delete', 'POST /api/settings',
  'POST /api/tokens/create', 'POST /api/tokens/delete', 'POST /api/restore', 'POST /api/backups/delete',
  'POST /api/clash/sync', 'POST /api/sample/load', 'POST /api/users/create', 'POST /api/users/password',
  'POST /api/users/delete', 'POST /api/users/wipe', 'POST /api/security/revoke-sessions',
  'POST /api/subscription-requests/review', 'POST /api/subscriptions/signed-link', 'POST /api/subscriptions/signed-link/revoke',
  'POST /api/me/password', 'POST /api/me/sessions/revoke-all', 'GET /api/backup', 'GET /api/backups/download',
  'POST /api/subs/labels', 'POST /api/health/regional',
  'POST /api/health/scores/snapshot', 'POST /api/me/sessions/revoke',
  'POST /api/distribution/order', 'POST /api/retention',
  'POST /api/subs/sync/staged', 'POST /api/subs/sync/staged/cancel', 'GET /api/audit/export',
]);

export interface AdminAuditEvent { action: string; status: number }
export interface AuditEntry extends AdminAuditEvent {
  id: number; at: string; actor: 'admin'; outcome: 'success' | 'rejected' | 'failed';
}
export interface AuditLogState { version: 1; sequence: number; entries: AuditEntry[] }
export function isAuditedAction(action: string): boolean { return actions.has(action); }
const validStatus = (status: unknown): status is number => Number.isInteger(status) && Number(status) >= 100 && Number(status) <= 599;
const outcome = (status: number) => status < 400 ? 'success' as const : status < 500 ? 'rejected' as const : 'failed' as const;

export function normalizeAuditLog(input: unknown, nowMs = Date.now()): AuditLogState {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const entries: AuditEntry[] = [];
  let sequence = Number.isSafeInteger(raw.sequence) && Number(raw.sequence) >= 0 ? Number(raw.sequence) : 0;
  if (raw.version === 1 && Array.isArray(raw.entries)) for (const value of raw.entries.slice(-AUDIT_MAX_ENTRIES)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>, at = typeof entry.at === 'string' ? Date.parse(entry.at) : NaN;
    if (!Number.isSafeInteger(entry.id) || Number(entry.id) < 1 || entries.some(previous => previous.id === entry.id) ||
        typeof entry.action !== 'string' || !actions.has(entry.action) || !validStatus(entry.status) ||
        !Number.isFinite(at) || at > nowMs || at <= nowMs - AUDIT_RETENTION_MS) continue;
    entries.push({ id: Number(entry.id), at: new Date(at).toISOString(), action: entry.action, status: entry.status,
      actor: 'admin', outcome: outcome(entry.status) });
    sequence = Math.max(sequence, Number(entry.id));
  }
  entries.sort((first, second) => first.id - second.id);
  return { version: 1, sequence, entries };
}

export function appendAuditLog(input: unknown, event: AdminAuditEvent, nowMs = Date.now()): AuditLogState {
  const state = normalizeAuditLog(input, nowMs);
  if (!actions.has(event.action) || !validStatus(event.status) || state.sequence >= Number.MAX_SAFE_INTEGER) return state;
  state.sequence++;
  state.entries.push({ id: state.sequence, at: new Date(nowMs).toISOString(), actor: 'admin',
    action: event.action, status: event.status, outcome: outcome(event.status) });
  state.entries = state.entries.slice(-AUDIT_MAX_ENTRIES);
  return state;
}

export function selectAuditEntries(input: unknown, url: URL, nowMs: number, mode: 'page' | 'export') {
  const invalid = () => new PublicError(mode === 'page' ? '审计查询参数无效' : '审计导出参数无效');
  const allowed = new Set(['since', 'action', 'outcome', ...(mode === 'page' ? ['limit', 'before'] : ['format'])]);
  url.searchParams.forEach((_value, key) => {
    if (!allowed.delete(key)) throw invalid();
  });
  const since = url.searchParams.get('since'), action = url.searchParams.get('action'), outcome = url.searchParams.get('outcome');
  let sinceMs: number | null = null;
  if (since !== null) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(since)) throw invalid();
    sinceMs = Date.parse(since);
    if (!Number.isFinite(sinceMs) || sinceMs > nowMs || new Date(sinceMs).toISOString() !== since) throw invalid();
  }
  if (action !== null && !actions.has(action) || outcome !== null && !['success', 'rejected', 'failed'].includes(outcome)) throw invalid();
  const retained = normalizeAuditLog(input, nowMs).entries;
  const entries = retained.filter(entry => (sinceMs === null || Date.parse(entry.at) >= sinceMs) &&
    (action === null || entry.action === action) && (outcome === null || entry.outcome === outcome));
  return { retained, entries, filters: { since, action, outcome } };
}

export function auditLogPage(input: unknown, url: URL, nowMs = Date.now()) {
  const limitText = url.searchParams.get('limit') ?? '50', beforeText = url.searchParams.get('before');
  if (!/^(?:[1-9]|[1-9]\d|100)$/.test(limitText) || beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText)) {
    throw new PublicError('审计查询参数无效');
  }
  const before = beforeText === null ? null : Number(beforeText);
  if (before !== null && !Number.isSafeInteger(before)) throw new PublicError('审计查询参数无效');
  const { retained, entries: matching, filters } = selectAuditEntries(input, url, nowMs, 'page');
  const selected = matching.filter(entry => before === null || entry.id < before).reverse();
  const entries = selected.slice(0, Number(limitText));
  const retainedEntries = retained.length;
  let oldestAt: number | null = null, expiringWithin24Hours = 0;
  const expiringByOutcome = { success: 0, rejected: 0, failed: 0 };
  for (const entry of retained) {
    const at = Date.parse(entry.at);
    if (oldestAt === null || at < oldestAt) oldestAt = at;
    if (nowMs - at >= AUDIT_RETENTION_MS - 86_400_000) {
      expiringWithin24Hours++;
      expiringByOutcome[entry.outcome]++;
    }
  }
  const nextExpiryAt = oldestAt !== null && expiringWithin24Hours > 0
    ? new Date(oldestAt + AUDIT_RETENTION_MS).toISOString() : null;
  const oldestEntryAgeMs = oldestAt === null ? null : Math.max(0, nowMs - oldestAt);
  return { scope: 'this_coordinator_admin_operations', retention: { maxEntries: AUDIT_MAX_ENTRIES, maxAgeDays: 7,
    retainedEntries, capacityPercent: Math.round(retainedEntries * 1000 / AUDIT_MAX_ENTRIES) / 10,
    expiringWithin24Hours, expiringByOutcome, nextExpiryAt, oldestEntryAgeMs },
    filters: filters.since === null ? { action: filters.action, outcome: filters.outcome } : filters,
    matchingEntries: matching.length,
    entries, nextCursor: selected.length > entries.length ? String(entries[entries.length - 1].id) : null };
}
