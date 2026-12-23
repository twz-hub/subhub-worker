import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction, normalizeAuditLog, type AuditLogState } from './audit-log';
import { PublicError } from './util';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const AUDIT_ALERT_LIMITS = Object.freeze({ maxWindowMs: 7 * DAY_MS, maxTrendWindowMs: AUDIT_RETENTION_MS / 2,
  maxSuppressMs: 7 * DAY_MS, maxEvents: AUDIT_MAX_ENTRIES,
  maxTrendEntriesPerWindow: Math.floor(AUDIT_MAX_ENTRIES / 2), maxActionRules: 8, maxRuleIdLength: 32 });

export interface AuditAlertActionRule {
  id: string;
  action: string;
  outcome: 'rejected' | 'failed';
  threshold: number;
  windowMs: number;
  severity: 'notice' | 'alert';
}

export interface AuditAlertPolicy {
  version: 1;
  enabled: boolean;
  windowMs: number;
  failureThreshold: number;
  destructiveThreshold: number;
  suppressMs: number;
  trendWindowMs: number;
  trendThresholdPercentagePoints: number;
  trendMinimumEntries: number;
  actionRules: AuditAlertActionRule[];
}

export interface AuditAlertSuppression { version: 1; suppressedUntil: Partial<Record<AuditAlertCode, number>>;
  actionRules: Record<string, number> }
export type AuditAlertCode = 'REPEATED_ADMIN_FAILURES' | 'REPEATED_DESTRUCTIVE_OPERATIONS' | 'FAILED_RATE_SPIKE' |
  'ACTION_FAILURE_THRESHOLD';
type BuiltInAuditAlertCode = Exclude<AuditAlertCode, 'ACTION_FAILURE_THRESHOLD'>;

const DEFAULT_POLICY: AuditAlertPolicy = Object.freeze({ version: 1, enabled: false, windowMs: HOUR_MS,
  failureThreshold: 5, destructiveThreshold: 3, suppressMs: HOUR_MS, trendWindowMs: 0,
  trendThresholdPercentagePoints: 20, trendMinimumEntries: 10, actionRules: [] });
const codes: BuiltInAuditAlertCode[] = ['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS', 'FAILED_RATE_SPIKE'];
const destructiveActions = new Set([
  'POST /api/nodes/delete', 'POST /api/nodes/clear', 'POST /api/subs/delete', 'POST /api/tokens/delete',
  'POST /api/restore', 'POST /api/backups/restore', 'POST /api/users/delete', 'POST /api/users/wipe', 'POST /api/backups/delete',
]);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const legacyPolicyKeys = ['version', 'enabled', 'windowMs', 'failureThreshold', 'destructiveThreshold', 'suppressMs'];
const policyKeys = [...legacyPolicyKeys, 'trendWindowMs', 'trendThresholdPercentagePoints', 'trendMinimumEntries', 'actionRules'];
const actionRuleId = /^[A-Za-z0-9_-]{1,32}$/;

function validateActionRules(input: unknown): AuditAlertActionRule[] {
  if (!Array.isArray(input) || input.length > AUDIT_ALERT_LIMITS.maxActionRules) throw new PublicError('审计告警策略无效');
  const rules: AuditAlertActionRule[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PublicError('审计告警策略无效');
    const value = raw as Record<string, unknown>;
    if (Object.keys(value).length !== 6 || !['id', 'action', 'outcome', 'threshold', 'windowMs', 'severity']
      .every(key => Object.hasOwn(value, key)) || typeof value.id !== 'string' || !actionRuleId.test(value.id) ||
        typeof value.action !== 'string' || !isAuditedAction(value.action) ||
        value.outcome !== 'rejected' && value.outcome !== 'failed' || !integer(value.threshold) ||
        value.threshold < 1 || value.threshold > AUDIT_ALERT_LIMITS.maxEvents || !integer(value.windowMs) ||
        value.windowMs < 60_000 || value.windowMs > AUDIT_ALERT_LIMITS.maxWindowMs ||
        value.severity !== 'notice' && value.severity !== 'alert' || rules.some(rule => rule.id === value.id)) {
      throw new PublicError('审计告警策略无效');
    }
    rules.push({ id: value.id, action: value.action, outcome: value.outcome, threshold: value.threshold,
      windowMs: value.windowMs, severity: value.severity });
  }
  return rules.sort((first, second) => first.id.localeCompare(second.id, 'en'));
}

export function validateAuditAlertPolicy(input: unknown = DEFAULT_POLICY): AuditAlertPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PublicError('审计告警策略无效');
  const value = input as Record<string, unknown>;
  const legacy = legacyPolicyKeys.every(key => Object.hasOwn(value, key));
  if (Object.keys(value).some(key => !policyKeys.includes(key)) || !legacy ||
      value.version !== 1 || typeof value.enabled !== 'boolean' || !integer(value.windowMs) ||
      value.windowMs < 60_000 || value.windowMs > AUDIT_ALERT_LIMITS.maxWindowMs ||
      !integer(value.failureThreshold) || value.failureThreshold < 2 || value.failureThreshold > AUDIT_ALERT_LIMITS.maxEvents ||
      !integer(value.destructiveThreshold) || value.destructiveThreshold < 2 || value.destructiveThreshold > AUDIT_ALERT_LIMITS.maxEvents ||
      !integer(value.suppressMs) || value.suppressMs > AUDIT_ALERT_LIMITS.maxSuppressMs) throw new PublicError('审计告警策略无效');
  const trendWindowMs = value.trendWindowMs === undefined ? 0 : value.trendWindowMs;
  const trendThresholdPercentagePoints = value.trendThresholdPercentagePoints === undefined
    ? DEFAULT_POLICY.trendThresholdPercentagePoints : value.trendThresholdPercentagePoints;
  const trendMinimumEntries = value.trendMinimumEntries === undefined ? DEFAULT_POLICY.trendMinimumEntries : value.trendMinimumEntries;
  const actionRules = value.actionRules === undefined ? [] : validateActionRules(value.actionRules);
  if (!integer(trendWindowMs) || trendWindowMs !== 0 && (trendWindowMs < 60_000 || trendWindowMs > AUDIT_ALERT_LIMITS.maxTrendWindowMs) ||
      !integer(trendThresholdPercentagePoints) || trendThresholdPercentagePoints < 1 || trendThresholdPercentagePoints > 100 ||
      !integer(trendMinimumEntries) || trendMinimumEntries < 2 || trendMinimumEntries > AUDIT_ALERT_LIMITS.maxTrendEntriesPerWindow) {
    throw new PublicError('审计告警策略无效');
  }
  return { version: 1, enabled: value.enabled, windowMs: value.windowMs, failureThreshold: value.failureThreshold,
    destructiveThreshold: value.destructiveThreshold, suppressMs: value.suppressMs, trendWindowMs,
    trendThresholdPercentagePoints, trendMinimumEntries, actionRules };
}

export function normalizeAuditAlertSuppression(input: unknown, nowMs = Date.now(), ruleIds?: string[]): AuditAlertSuppression {
  const state: AuditAlertSuppression = { version: 1, suppressedUntil: {}, actionRules: {} };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 || !raw.suppressedUntil || typeof raw.suppressedUntil !== 'object' || Array.isArray(raw.suppressedUntil)) return state;
  for (const code of codes) {
    const until = (raw.suppressedUntil as Record<string, unknown>)[code];
    if (integer(until) && until > nowMs && until <= nowMs + AUDIT_ALERT_LIMITS.maxSuppressMs) state.suppressedUntil[code] = until;
  }
  const rawRules = raw.actionRules;
  if (rawRules && typeof rawRules === 'object' && !Array.isArray(rawRules)) {
    for (const [id, until] of Object.entries(rawRules as Record<string, unknown>).slice(0, AUDIT_ALERT_LIMITS.maxActionRules)) {
      if (actionRuleId.test(id) && (!ruleIds || ruleIds.includes(id)) && integer(until) && until > nowMs &&
          until <= nowMs + AUDIT_ALERT_LIMITS.maxSuppressMs) Object.defineProperty(state.actionRules, id,
            { value: until, enumerable: true, writable: true, configurable: true });
    }
  }
  return state;
}

export function evaluateAuditAlerts(logInput: unknown, policyInput: unknown = DEFAULT_POLICY,
  suppressionInput?: unknown, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS) {
  if (!integer(nowMs) || nowMs > 8_640_000_000_000_000) throw new PublicError('审计告警时间无效');
  const policy = validateAuditAlertPolicy(policyInput), log: AuditLogState = normalizeAuditLog(logInput, nowMs, retentionMs);
  const suppression = normalizeAuditAlertSuppression(suppressionInput, nowMs, policy.actionRules.map(rule => rule.id));
  if (!policy.enabled) return { version: 1 as const, scope: 'bounded_admin_audit_alerts', generatedAt: nowMs,
    enabled: false, alerts: [], suppression, trendAssessment: null };
  const cutoff = nowMs - policy.windowMs;
  const entries = log.entries.filter(entry => Date.parse(entry.at) >= cutoff && Date.parse(entry.at) <= nowMs);
  const failureCount = entries.filter(entry => entry.outcome === 'failed' || entry.outcome === 'rejected').length;
  const destructiveCount = entries.filter(entry => destructiveActions.has(entry.action)).length;
  const counts: Record<BuiltInAuditAlertCode, number> = { REPEATED_ADMIN_FAILURES: failureCount,
    REPEATED_DESTRUCTIVE_OPERATIONS: destructiveCount, FAILED_RATE_SPIKE: 0 };
  const thresholds: Record<BuiltInAuditAlertCode, number> = { REPEATED_ADMIN_FAILURES: policy.failureThreshold,
    REPEATED_DESTRUCTIVE_OPERATIONS: policy.destructiveThreshold, FAILED_RATE_SPIKE: policy.trendThresholdPercentagePoints };
  const alerts: Array<Record<string, unknown> & { code: AuditAlertCode; severity: 'notice' | 'alert' }> = [];
  for (const code of codes) {
    if (code === 'FAILED_RATE_SPIKE') continue;
    if (counts[code] < thresholds[code]) continue;
    const mutedUntil = suppression.suppressedUntil[code] || 0;
    if (mutedUntil > nowMs) continue;
    alerts.push({ code, severity: code === 'REPEATED_ADMIN_FAILURES' ? 'alert' : 'notice',
      count: counts[code], threshold: thresholds[code], windowMs: policy.windowMs });
    if (policy.suppressMs > 0) suppression.suppressedUntil[code] = nowMs + policy.suppressMs;
  }
  for (const rule of policy.actionRules) {
    const cutoff = nowMs - rule.windowMs;
    const count = log.entries.filter(entry => entry.action === rule.action && entry.outcome === rule.outcome &&
      Date.parse(entry.at) >= cutoff && Date.parse(entry.at) <= nowMs).length;
    const suppressedUntil = suppression.actionRules[rule.id] || 0;
    if (count < rule.threshold || suppressedUntil > nowMs) continue;
    alerts.push({ code: 'ACTION_FAILURE_THRESHOLD', severity: rule.severity, ruleId: rule.id,
      action: rule.action, outcome: rule.outcome, count, threshold: rule.threshold, windowMs: rule.windowMs });
    if (policy.suppressMs > 0) Object.defineProperty(suppression.actionRules, rule.id,
      { value: nowMs + policy.suppressMs, enumerable: true, writable: true, configurable: true });
  }
  let trendAssessment: Record<string, unknown> | null = null;
  if (policy.trendWindowMs > 0) {
    const windowMs = policy.trendWindowMs;
    const start = nowMs - 2 * windowMs;
    const middle = nowMs - windowMs;
    const complete = auditTrendEvidenceComplete(log, start, nowMs);
    const previousEntries = log.entries.filter(entry => {
      const at = Date.parse(entry.at);
      return at > start && at <= middle;
    });
    const currentEntries = log.entries.filter(entry => {
      const at = Date.parse(entry.at);
      return at > middle && at <= nowMs;
    });
    if (!complete) trendAssessment = { state: 'incomplete', windowMs, previousEntries: previousEntries.length,
      currentEntries: currentEntries.length, minimumEntries: policy.trendMinimumEntries };
    else if (previousEntries.length < policy.trendMinimumEntries || currentEntries.length < policy.trendMinimumEntries) {
      trendAssessment = { state: 'insufficient', windowMs, previousEntries: previousEntries.length,
        currentEntries: currentEntries.length, minimumEntries: policy.trendMinimumEntries };
    } else {
      const previousFailed = previousEntries.filter(entry => entry.outcome === 'failed').length;
      const currentFailed = currentEntries.filter(entry => entry.outcome === 'failed').length;
      const previousRatePercentage = Math.round(previousFailed * 10_000 / previousEntries.length) / 100;
      const currentRatePercentage = Math.round(currentFailed * 10_000 / currentEntries.length) / 100;
      const increasePercentagePoints = Math.round((currentRatePercentage - previousRatePercentage) * 100) / 100;
      const thresholdPercentagePoints = policy.trendThresholdPercentagePoints;
      const suppressedUntil = suppression.suppressedUntil.FAILED_RATE_SPIKE || 0;
      const alerting = increasePercentagePoints >= thresholdPercentagePoints;
      const suppressed = alerting && suppressedUntil > nowMs;
      trendAssessment = { state: !alerting ? 'stable' : suppressed ? 'suppressed' : 'alert', windowMs,
        previousEntries: previousEntries.length, currentEntries: currentEntries.length,
        previousFailed, currentFailed, previousRatePercentage, currentRatePercentage, increasePercentagePoints,
        thresholdPercentagePoints, minimumEntries: policy.trendMinimumEntries };
      if (alerting && !suppressed) {
        alerts.push({ code: 'FAILED_RATE_SPIKE', severity: 'alert', windowMs, previousEntries: previousEntries.length,
          currentEntries: currentEntries.length, previousFailed, currentFailed, previousRatePercentage,
          currentRatePercentage, increasePercentagePoints, thresholdPercentagePoints });
        if (policy.suppressMs > 0) suppression.suppressedUntil.FAILED_RATE_SPIKE = nowMs + policy.suppressMs;
      }
    }
  }
  return { version: 1 as const, scope: 'bounded_admin_audit_alerts', generatedAt: nowMs,
    enabled: true, alerts, suppression, trendAssessment };
}

function auditTrendEvidenceComplete(log: AuditLogState, start: number, through: number): boolean {
  if (log.entries.length === 0) return log.sequence === 0;
  const oldest = log.entries[0];
  const newest = log.entries.at(-1)!;
  if (oldest.id > 1 && Date.parse(oldest.at) > start || log.sequence > newest.id) return false;
  for (let index = 1; index < log.entries.length; index++) {
    const previous = log.entries[index - 1];
    const current = log.entries[index];
    if (Date.parse(current.at) < Date.parse(previous.at) || current.id !== previous.id + 1 &&
        Date.parse(current.at) > start && Date.parse(previous.at) <= through) return false;
  }
  return true;
}

export function auditAlertPolicyDefaults(): AuditAlertPolicy { return { ...DEFAULT_POLICY }; }
