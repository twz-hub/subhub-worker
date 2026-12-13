import { normalizeSyncObservations, type SourceSyncObservation } from './sync-observations';
import { PublicError } from './util';

export const SOURCE_HEALTH_FORECAST_LIMITS = Object.freeze({ sources: 100, minAttempts: 3, staleAfterMs: 7 * 86_400_000,
  severeStaleAfterMs: 14 * 86_400_000, elevatedFailureRate: 0.25, highFailureRate: 0.5 });

export type SourceForecastRisk = 'unknown' | 'low' | 'moderate' | 'high';
export type SourceForecastTrend = 'insufficient' | 'stable' | 'deteriorating';

export interface SourceHealthForecastInput { id: string; observation?: unknown }

function emptyObservation(): SourceSyncObservation {
  return { attempts: 0, successes: 0, lastHashHit: 0, lastSyncAt: null, lastAttemptAt: null,
    lastHashHitAt: null, observedSince: null, lastError: null };
}

function safeObservation(input: unknown, id: string): SourceSyncObservation {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return normalizeSyncObservations({ sources: { [id]: value } }).sources[id] || emptyObservation();
}

function successesToClearRate(attempts: number, failures: number, threshold: number) {
  if (!attempts) return null;
  const minimumAttempts = Math.floor(failures / threshold) + 1;
  return Number.isSafeInteger(minimumAttempts) ? Math.max(0, minimumAttempts - attempts) : null;
}

function assessRisk(attempts: number, failures: number, lastSuccessAt: number | null, lastErrorAt: number | null, nowMs: number) {
  const failureRate = attempts ? failures / attempts : null;
  const recentFailure = lastErrorAt !== null && (lastSuccessAt === null || lastErrorAt > lastSuccessAt);
  const successAgeMs = lastSuccessAt === null ? null : nowMs - lastSuccessAt;
  const stale = successAgeMs !== null && successAgeMs > SOURCE_HEALTH_FORECAST_LIMITS.staleAfterMs;
  const severeStale = successAgeMs !== null && successAgeMs > SOURCE_HEALTH_FORECAST_LIMITS.severeStaleAfterMs;
  let risk: SourceForecastRisk = 'unknown';
  if (attempts >= SOURCE_HEALTH_FORECAST_LIMITS.minAttempts && failureRate !== null) {
    risk = failureRate >= SOURCE_HEALTH_FORECAST_LIMITS.highFailureRate || severeStale || recentFailure
      ? 'high' : failureRate >= SOURCE_HEALTH_FORECAST_LIMITS.elevatedFailureRate || stale ? 'moderate' : 'low';
  }
  return { risk, failureRate, recentFailure, successAgeMs, stale };
}

export function forecastSourceHealth(sourceId: string, input: unknown, nowMs = Date.now()) {
  if (typeof sourceId !== 'string' || !/^[\w-]{1,128}$/.test(sourceId) || !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      nowMs > 8_640_000_000_000_000) throw new PublicError('来源健康预测输入无效');
  const observation = safeObservation(input, sourceId);
  const attempts = observation.attempts, successes = observation.successes, failures = Math.max(0, attempts - successes);
  const lastSuccessAt = typeof observation.lastSyncAt === 'number' && observation.lastSyncAt <= nowMs ? observation.lastSyncAt : null;
  const lastErrorAt = observation.lastError?.at != null && observation.lastError.at <= nowMs ? observation.lastError.at : null;
  const { risk, failureRate, recentFailure, successAgeMs, stale } = assessRisk(attempts, failures, lastSuccessAt, lastErrorAt, nowMs);
  const nextAttemptRisk = attempts === Number.MAX_SAFE_INTEGER ? null : {
    ifSuccess: assessRisk(attempts + 1, failures, nowMs, null, nowMs).risk,
    ifFailure: assessRisk(attempts + 1, failures + 1, lastSuccessAt, nowMs, nowMs).risk,
  };
  const failureRateToHighRiskMarginPoints = failureRate === null ? null
    : Math.round((SOURCE_HEALTH_FORECAST_LIMITS.highFailureRate - failureRate) * 1000) / 10;
  const consecutiveFailuresToElevatedRisk = attempts === 0 ? null : Math.max(0,
    Math.ceil((SOURCE_HEALTH_FORECAST_LIMITS.elevatedFailureRate * attempts - failures) /
      (1 - SOURCE_HEALTH_FORECAST_LIMITS.elevatedFailureRate)));
  const consecutiveFailuresToHighRisk = attempts === 0 ? null : Math.max(0,
    Math.ceil((SOURCE_HEALTH_FORECAST_LIMITS.highFailureRate * attempts - failures) /
      (1 - SOURCE_HEALTH_FORECAST_LIMITS.highFailureRate)));
  const lastAttemptAt = typeof observation.lastAttemptAt === 'number' && observation.lastAttemptAt <= nowMs ? observation.lastAttemptAt : null;
  const lastAttemptAgeMs = lastAttemptAt === null ? null : Math.max(0, nowMs - lastAttemptAt);
  const lastErrorAgeMs = lastErrorAt === null ? null : Math.max(0, nowMs - lastErrorAt);
  const observationSpanMs = attempts > 0 && typeof observation.observedSince === 'number' && observation.observedSince <= nowMs
    ? Math.max(0, nowMs - observation.observedSince) : null;
  const attemptsPerObservedDay = observationSpanMs !== null && observationSpanMs > 0
    ? Math.round(attempts * 86_400_000 / observationSpanMs * 100) / 100 : null;
  const trend: SourceForecastTrend = attempts < SOURCE_HEALTH_FORECAST_LIMITS.minAttempts
    ? 'insufficient' : recentFailure ? 'deteriorating' : 'stable';
  const staleInMs = successAgeMs === null ? null : Math.max(0, SOURCE_HEALTH_FORECAST_LIMITS.staleAfterMs - successAgeMs);
  const severeStaleInMs = successAgeMs === null ? null : Math.max(0, SOURCE_HEALTH_FORECAST_LIMITS.severeStaleAfterMs - successAgeMs);
  const confidenceSamplesToNext = attempts === 0 ? 1 : attempts < 5 ? 5 - attempts : attempts < 10 ? 10 - attempts : null;
  const findings: string[] = [];
  if (attempts >= SOURCE_HEALTH_FORECAST_LIMITS.minAttempts && failureRate! >= SOURCE_HEALTH_FORECAST_LIMITS.elevatedFailureRate) {
    findings.push(failureRate! >= SOURCE_HEALTH_FORECAST_LIMITS.highFailureRate ? 'SYNC_FAILURE_RATE_HIGH' : 'SYNC_FAILURE_RATE_ELEVATED');
  }
  if (stale) findings.push('SYNC_SUCCESS_STALE');
  if (recentFailure) findings.push('SYNC_FAILURE_AFTER_LAST_SUCCESS');
  return { sourceId, risk, nextAttemptRisk, trend, confidence: attempts === 0 ? 'none' : attempts < 5 ? 'low' : attempts < 10 ? 'medium' : 'high',
    attempts, successes, failures, failureRate, failureRateToHighRiskMarginPoints, consecutiveFailuresToElevatedRisk,
    consecutiveFailuresToHighRisk,
    consecutiveSuccessesToClearHighFailureRate: successesToClearRate(attempts, failures,
      SOURCE_HEALTH_FORECAST_LIMITS.highFailureRate),
    consecutiveSuccessesToClearElevatedFailureRate: successesToClearRate(attempts, failures,
      SOURCE_HEALTH_FORECAST_LIMITS.elevatedFailureRate),
    confidenceSamplesToNext, lastSuccessAt, lastAttemptAt, lastAttemptAgeMs, observationSpanMs, attemptsPerObservedDay,
    successAgeMs, lastErrorAgeMs, staleInMs,
    severeStaleInMs, findings };
}

export function sourceHealthForecastReport(rows: SourceHealthForecastInput[], nowMs = Date.now()) {
  if (!Array.isArray(rows) || rows.length > SOURCE_HEALTH_FORECAST_LIMITS.sources || !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      nowMs > 8_640_000_000_000_000) throw new PublicError('来源健康预测范围无效');
  const seen = new Set<string>();
  const sources = rows.map(row => {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !/^[\w-]{1,128}$/.test(row.id) || seen.has(row.id)) {
      throw new PublicError('来源健康预测标识无效');
    }
    seen.add(row.id);
    return forecastSourceHealth(row.id, row.observation, nowMs);
  }).sort((left, right) => left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0);
  return { version: 1, scope: 'bounded_cumulative_source_sync_health_outlook', generatedAt: nowMs,
    methodology: { kind: 'deterministic_thresholds', minAttempts: SOURCE_HEALTH_FORECAST_LIMITS.minAttempts,
      noTimeSeries: true, reportOnly: true }, sources,
    summary: { sourceCount: sources.length, unknown: sources.filter(source => source.risk === 'unknown').length,
      lowRisk: sources.filter(source => source.risk === 'low').length,
      moderateRisk: sources.filter(source => source.risk === 'moderate').length,
      highRisk: sources.filter(source => source.risk === 'high').length,
      highRiskBelowHighFailureRate: sources.filter(source => source.risk === 'high' &&
        source.consecutiveSuccessesToClearHighFailureRate === 0).length,
      highRiskClearedByOneSuccess: sources.filter(source => source.risk === 'high' &&
        (source.nextAttemptRisk?.ifSuccess === 'low' || source.nextAttemptRisk?.ifSuccess === 'moderate')).length,
      unknownRatedOnNextAttempt: sources.filter(source => source.risk === 'unknown' && source.nextAttemptRisk !== null &&
        source.nextAttemptRisk.ifSuccess !== 'unknown' && source.nextAttemptRisk.ifFailure !== 'unknown').length,
      nextAttemptUnavailable: sources.filter(source => source.nextAttemptRisk === null).length } };
}
