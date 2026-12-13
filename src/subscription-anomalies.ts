import { normalizeSyncObservations } from './sync-observations';
import { PublicError } from './util';

export const SUBSCRIPTION_ANOMALY_LIMITS = Object.freeze({ maxSources: 100, staleAfterMs: 7 * 86_400_000,
  failureMinimumAttempts: 5, failureRate: 0.5, hashMinimumSuccesses: 10, highHashRate: 0.95, lowHashRate: 0.05 });
export type SubscriptionAnomalyCode = 'SYNC_FAILURE_RATE_HIGH' | 'SYNC_SUCCESS_STALE' | 'SYNC_NEVER_SUCCEEDED' |
  'SYNC_HASH_HIT_HIGH' | 'SYNC_HASH_HIT_LOW';
export interface SubscriptionAnomalyFinding { code: SubscriptionAnomalyCode; severity: 'notice' | 'alert' }
export interface SubscriptionAnomalyInput { id: string; observation?: unknown; autoSyncEnabled?: boolean }

export function subscriptionAnomalyReport(input: SubscriptionAnomalyInput[], nowMs = Date.now()) {
  if (!Array.isArray(input) || input.length > SUBSCRIPTION_ANOMALY_LIMITS.maxSources ||
      !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) throw new PublicError('订阅异常查询范围无效');
  const seen = new Set<string>();
  const sources = input.map(row => {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !/^[\w-]{1,128}$/.test(row.id) || seen.has(row.id) ||
        row.autoSyncEnabled !== undefined && typeof row.autoSyncEnabled !== 'boolean') throw new PublicError('订阅异常来源标识无效');
    seen.add(row.id);
    const observation = row.observation && typeof row.observation === 'object' && !Array.isArray(row.observation) ? row.observation : {};
    const normalized = normalizeSyncObservations({ sources: { [row.id]: observation } }).sources[row.id];
    const attempts = normalized.attempts, successes = normalized.successes, failures = attempts - successes;
    const findings: SubscriptionAnomalyFinding[] = [];
    const failureRate = attempts ? failures / attempts : null;
    const hashHitRate = successes ? normalized.lastHashHit / successes : null;
    if (attempts >= SUBSCRIPTION_ANOMALY_LIMITS.failureMinimumAttempts && failureRate! >= SUBSCRIPTION_ANOMALY_LIMITS.failureRate) {
      findings.push({ code: 'SYNC_FAILURE_RATE_HIGH', severity: 'alert' });
    }
    const validPast = (value: number | null) => value !== null && value <= nowMs ? value : null;
    const lastSuccess = validPast(normalized.lastSyncAt), observedSince = validPast(normalized.observedSince);
    if (row.autoSyncEnabled === true && attempts > 0) {
      if (lastSuccess !== null && nowMs - lastSuccess >= SUBSCRIPTION_ANOMALY_LIMITS.staleAfterMs) {
        findings.push({ code: 'SYNC_SUCCESS_STALE', severity: 'alert' });
      } else if (successes === 0 && observedSince !== null && nowMs - observedSince >= SUBSCRIPTION_ANOMALY_LIMITS.staleAfterMs) {
        findings.push({ code: 'SYNC_NEVER_SUCCEEDED', severity: 'alert' });
      }
    }
    if (successes >= SUBSCRIPTION_ANOMALY_LIMITS.hashMinimumSuccesses) {
      if (hashHitRate! >= SUBSCRIPTION_ANOMALY_LIMITS.highHashRate) findings.push({ code: 'SYNC_HASH_HIT_HIGH', severity: 'notice' });
      else if (hashHitRate! <= SUBSCRIPTION_ANOMALY_LIMITS.lowHashRate) findings.push({ code: 'SYNC_HASH_HIT_LOW', severity: 'notice' });
    }
    const state = findings.some(finding => finding.severity === 'alert') ? 'alert' : findings.length ? 'notice' :
      attempts >= SUBSCRIPTION_ANOMALY_LIMITS.failureMinimumAttempts ? 'clear' : 'unknown';
    return { sourceId: row.id, state, attempts, successes, failures, hashHits: normalized.lastHashHit,
      failureRate, hashHitRate, findings };
  }).sort((left, right) => left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0);
  return { version: 1, scope: 'bounded_retained_source_sync_observations', generatedAt: nowMs,
    rules: { ...SUBSCRIPTION_ANOMALY_LIMITS }, sources,
    summary: { sourceCount: sources.length, alerts: sources.filter(row => row.state === 'alert').length,
      notices: sources.filter(row => row.state === 'notice').length, unknown: sources.filter(row => row.state === 'unknown').length } };
}
