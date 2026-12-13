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

export function auditLogPage(input: unknown, url: URL, nowMs = Date.now()) {
  url.searchParams.forEach((_value, key) => {
    if (!['limit', 'before', 'action', 'outcome'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new PublicError('审计查询参数无效');
  });
  const limitText = url.searchParams.get('limit') ?? '50', beforeText = url.searchParams.get('before');
  const action = url.searchParams.get('action'), selectedOutcome = url.searchParams.get('outcome');
  if (!/^(?:[1-9]|[1-9]\d|100)$/.test(limitText) || beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText) ||
      action !== null && !actions.has(action) || selectedOutcome !== null && !['success', 'rejected', 'failed'].includes(selectedOutcome)) {
    throw new PublicError('审计查询参数无效');
  }
  const before = beforeText === null ? Number.MAX_SAFE_INTEGER : Number(beforeText);
  if (!Number.isSafeInteger(before)) throw new PublicError('审计查询参数无效');
  const normalized = normalizeAuditLog(input, nowMs);
  const selected = normalized.entries.filter(entry => entry.id < before &&
    (action === null || entry.action === action) && (selectedOutcome === null || entry.outcome === selectedOutcome)).reverse();
  const entries = selected.slice(0, Number(limitText));
  const retainedEntries = normalized.entries.length;
  const expiringEntries = normalized.entries.filter(entry =>
    nowMs - Date.parse(entry.at) >= AUDIT_RETENTION_MS - 86_400_000);
  const expiringWithin24Hours = expiringEntries.length;
  const expiringByOutcome = { success: 0, rejected: 0, failed: 0 };
  for (const entry of expiringEntries) expiringByOutcome[entry.outcome]++;
  const nextExpiryAt = expiringEntries.length
    ? new Date(Math.min(...expiringEntries.map(entry => Date.parse(entry.at) + AUDIT_RETENTION_MS))).toISOString() : null;
  const oldestEntryAgeMs = normalized.entries.length
    ? Math.max(0, nowMs - Date.parse(normalized.entries[0].at)) : null;
  return { scope: 'this_coordinator_admin_operations', retention: { maxEntries: AUDIT_MAX_ENTRIES, maxAgeDays: 7,
    retainedEntries, capacityPercent: Math.round(retainedEntries * 1000 / AUDIT_MAX_ENTRIES) / 10,
    expiringWithin24Hours, expiringByOutcome, nextExpiryAt, oldestEntryAgeMs },
    filters: { action, outcome: selectedOutcome },
    entries, nextCursor: selected.length > entries.length ? String(entries[entries.length - 1].id) : null };
}
