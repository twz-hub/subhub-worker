import { normalizeAuditLog, type AuditLogState } from './audit-log';
import { PublicError } from './util';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const AUDIT_ALERT_LIMITS = Object.freeze({ maxWindowMs: 7 * DAY_MS, maxSuppressMs: 7 * DAY_MS, maxEvents: 200 });

export interface AuditAlertPolicy {
  version: 1;
  enabled: boolean;
  windowMs: number;
  failureThreshold: number;
  destructiveThreshold: number;
  suppressMs: number;
}

export interface AuditAlertSuppression { version: 1; suppressedUntil: Partial<Record<AuditAlertCode, number>> }
export type AuditAlertCode = 'REPEATED_ADMIN_FAILURES' | 'REPEATED_DESTRUCTIVE_OPERATIONS';

const DEFAULT_POLICY: AuditAlertPolicy = Object.freeze({ version: 1, enabled: false, windowMs: HOUR_MS,
  failureThreshold: 5, destructiveThreshold: 3, suppressMs: HOUR_MS });
const codes: AuditAlertCode[] = ['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS'];
const destructiveActions = new Set([
  'POST /api/nodes/delete', 'POST /api/nodes/clear', 'POST /api/subs/delete', 'POST /api/tokens/delete',
  'POST /api/restore', 'POST /api/backups/restore', 'POST /api/users/delete', 'POST /api/users/wipe', 'POST /api/backups/delete',
]);
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function validateAuditAlertPolicy(input: unknown = DEFAULT_POLICY): AuditAlertPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PublicError('审计告警策略无效');
  const value = input as Record<string, unknown>;
  if (!exact(value, ['version', 'enabled', 'windowMs', 'failureThreshold', 'destructiveThreshold', 'suppressMs']) ||
      value.version !== 1 || typeof value.enabled !== 'boolean' || !integer(value.windowMs) ||
      value.windowMs < 60_000 || value.windowMs > AUDIT_ALERT_LIMITS.maxWindowMs ||
      !integer(value.failureThreshold) || value.failureThreshold < 2 || value.failureThreshold > AUDIT_ALERT_LIMITS.maxEvents ||
      !integer(value.destructiveThreshold) || value.destructiveThreshold < 2 || value.destructiveThreshold > AUDIT_ALERT_LIMITS.maxEvents ||
      !integer(value.suppressMs) || value.suppressMs > AUDIT_ALERT_LIMITS.maxSuppressMs) throw new PublicError('审计告警策略无效');
  return { version: 1, enabled: value.enabled, windowMs: value.windowMs, failureThreshold: value.failureThreshold,
    destructiveThreshold: value.destructiveThreshold, suppressMs: value.suppressMs };
}

export function normalizeAuditAlertSuppression(input: unknown, nowMs = Date.now()): AuditAlertSuppression {
  const state: AuditAlertSuppression = { version: 1, suppressedUntil: {} };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 || !raw.suppressedUntil || typeof raw.suppressedUntil !== 'object' || Array.isArray(raw.suppressedUntil)) return state;
  for (const code of codes) {
    const until = (raw.suppressedUntil as Record<string, unknown>)[code];
    if (integer(until) && until > nowMs && until <= nowMs + AUDIT_ALERT_LIMITS.maxSuppressMs) state.suppressedUntil[code] = until;
  }
  return state;
}

export function evaluateAuditAlerts(logInput: unknown, policyInput: unknown = DEFAULT_POLICY,
  suppressionInput?: unknown, nowMs = Date.now()) {
  if (!integer(nowMs) || nowMs > 8_640_000_000_000_000) throw new PublicError('审计告警时间无效');
  const policy = validateAuditAlertPolicy(policyInput), log: AuditLogState = normalizeAuditLog(logInput, nowMs);
  const suppression = normalizeAuditAlertSuppression(suppressionInput, nowMs);
  if (!policy.enabled) return { version: 1 as const, scope: 'bounded_admin_audit_alerts', generatedAt: nowMs,
    enabled: false, alerts: [], suppression };
  const cutoff = nowMs - policy.windowMs;
  const entries = log.entries.filter(entry => Date.parse(entry.at) >= cutoff && Date.parse(entry.at) <= nowMs);
  const failureCount = entries.filter(entry => entry.outcome === 'failed' || entry.outcome === 'rejected').length;
  const destructiveCount = entries.filter(entry => destructiveActions.has(entry.action)).length;
  const counts: Record<AuditAlertCode, number> = { REPEATED_ADMIN_FAILURES: failureCount,
    REPEATED_DESTRUCTIVE_OPERATIONS: destructiveCount };
  const thresholds: Record<AuditAlertCode, number> = { REPEATED_ADMIN_FAILURES: policy.failureThreshold,
    REPEATED_DESTRUCTIVE_OPERATIONS: policy.destructiveThreshold };
  const alerts: Array<{ code: AuditAlertCode; severity: 'notice' | 'alert'; count: number; threshold: number; windowMs: number }> = [];
  for (const code of codes) {
    if (counts[code] < thresholds[code]) continue;
    const mutedUntil = suppression.suppressedUntil[code] || 0;
    if (mutedUntil > nowMs) continue;
    alerts.push({ code, severity: code === 'REPEATED_ADMIN_FAILURES' ? 'alert' : 'notice',
      count: counts[code], threshold: thresholds[code], windowMs: policy.windowMs });
    if (policy.suppressMs > 0) suppression.suppressedUntil[code] = nowMs + policy.suppressMs;
  }
  return { version: 1 as const, scope: 'bounded_admin_audit_alerts', generatedAt: nowMs,
    enabled: true, alerts, suppression };
}

export function auditAlertPolicyDefaults(): AuditAlertPolicy { return { ...DEFAULT_POLICY }; }
