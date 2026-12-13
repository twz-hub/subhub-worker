import type { SourceSyncErrorCode, SourceSyncObservation, SyncObservationsState } from './sync-observations';

export const SOURCE_QUALITY_VERSION = 1;
export const SOURCE_QUALITY_LIMITS = Object.freeze({ maxSources: 100, staleAfterMs: 7 * 86_400_000 });

export type SourceQualityStatus = 'healthy' | 'degraded' | 'unknown';
type QualityReason = 'no_observations' | 'limited_observations' | 'stale_success' | 'missing_success_time' |
  'attempt_after_last_success' | 'observed_failures' | 'active_sync_error' | 'inconsistent_counters' | 'inconsistent_timestamps';
type SourceDataQuality = 'successes_exceed_attempts' | 'hash_hits_exceed_successes' | 'attempt_before_success' |
  'success_before_observation_start' | 'error_after_last_attempt' | 'hash_hit_after_last_attempt';
export interface SourceQualityPrediction {
  sourceId: string;
  status: SourceQualityStatus;
  score: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  attemptsToNextConfidence: number | null;
  attemptsToHighConfidence: number;
  attempts: number;
  successes: number;
  failureRate: number | null;
  hashHitRate: number | null;
  lastAttemptAt: number | null;
  attemptAgeMs: number | null;
  lastSuccessAt: number | null;
  successAgeMs: number | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  assessment: {
    method: 'wilson_95_lower_bound_with_recency';
    conservativeScore: number | null;
    conservativeHealthyMarginPoints: number | null;
    reliabilityLowerBoundPercent: number | null;
    sampleUncertaintyPoints: number | null;
    recencyMultiplier: number;
    activeSyncError: SourceSyncErrorCode | null;
    activeSyncErrorAgeMs: number | null;
    unresolvedFailureMultiplier: number;
    dataQuality: SourceDataQuality[];
    reasons: QualityReason[];
  };
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const integer = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
const time = (value: unknown, nowMs: number) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= nowMs ? Number(value) : null;

function observation(value: unknown, nowMs: number): { value: SourceSyncObservation; dataQuality: SourceDataQuality[] } {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const rawAttempts = integer(raw.attempts), rawSuccesses = integer(raw.successes);
  const rawHashHits = integer(raw.lastHashHit);
  const dataQuality: SourceDataQuality[] = [];
  if (rawSuccesses > rawAttempts) dataQuality.push('successes_exceed_attempts');
  if (rawHashHits > rawSuccesses) dataQuality.push('hash_hits_exceed_successes');
  const rawError = raw.lastError && typeof raw.lastError === 'object' && !Array.isArray(raw.lastError)
    ? raw.lastError as Record<string, unknown> : {};
  const lastError = ['parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed'].includes(String(rawError.code)) &&
    Number.isSafeInteger(rawError.at) && Number(rawError.at) >= 0 && Number(rawError.at) <= nowMs
    ? { code: rawError.code as SourceSyncErrorCode, at: Number(rawError.at) } : null;
  const attempts = rawAttempts, successes = Math.min(attempts, rawSuccesses);
  const lastSyncAt = time(raw.lastSyncAt, nowMs), lastAttemptAt = time(raw.lastAttemptAt, nowMs);
  const lastHashHitAt = time(raw.lastHashHitAt, nowMs);
  if (lastAttemptAt !== null && lastSyncAt !== null && lastAttemptAt < lastSyncAt) dataQuality.push('attempt_before_success');
  if (lastAttemptAt !== null && lastHashHitAt !== null && lastHashHitAt > lastAttemptAt) dataQuality.push('hash_hit_after_last_attempt');
  const observedSince = time(raw.observedSince, nowMs);
  if (observedSince !== null && lastSyncAt !== null && lastSyncAt < observedSince) dataQuality.push('success_before_observation_start');
  if (lastAttemptAt !== null && lastError !== null && lastError.at > lastAttemptAt) dataQuality.push('error_after_last_attempt');
  return { value: {
    attempts, successes, lastHashHit: Math.min(successes, rawHashHits),
    lastSyncAt, lastAttemptAt,
    lastHashHitAt, observedSince, lastError,
  }, dataQuality };
}

function assessment(value: SourceSyncObservation, freshness: SourceQualityPrediction['freshness'], dataQuality: SourceDataQuality[], nowMs: number) {
  const reasons: QualityReason[] = [];
  const activeSyncError = value.lastError && (value.lastSyncAt === null || value.lastError.at > value.lastSyncAt)
    ? value.lastError.code : null;
  const activeSyncErrorAgeMs = activeSyncError !== null && value.lastError !== null
    ? Math.max(0, nowMs - value.lastError.at) : null;
  if (!value.attempts) reasons.push('no_observations');
  else if (value.attempts < 10) reasons.push('limited_observations');
  if (freshness === 'stale') reasons.push('stale_success');
  if (value.successes && freshness === 'unknown') reasons.push('missing_success_time');
  if (value.attempts > value.successes) reasons.push('observed_failures');
  if (value.lastAttemptAt !== null && value.lastSyncAt !== null && value.lastAttemptAt > value.lastSyncAt) reasons.push('attempt_after_last_success');
  if (activeSyncError !== null) reasons.push('active_sync_error');
  if (dataQuality.includes('successes_exceed_attempts') || dataQuality.includes('hash_hits_exceed_successes')) reasons.push('inconsistent_counters');
  if (dataQuality.some(code => code === 'attempt_before_success' || code === 'success_before_observation_start' ||
    code === 'error_after_last_attempt' || code === 'hash_hit_after_last_attempt')) reasons.push('inconsistent_timestamps');
  const recencyMultiplier = freshness === 'fresh' ? 1 : freshness === 'stale' ? 0.35 : 0.5;
  const unresolvedFailureMultiplier = activeSyncError === null ? 1 : 0.5;
  const attempts = value.attempts, proportion = attempts ? value.successes / attempts : 0;
  const zSquared = 1.96 ** 2;
  const lower = attempts ? Math.max(0, (proportion + zSquared / (2 * attempts) -
    1.96 * Math.sqrt(proportion * (1 - proportion) / attempts + zSquared / (4 * attempts ** 2))) / (1 + zSquared / attempts)) : null;
  const conservativeScore = lower === null ? null : Math.floor(lower * 100 * recencyMultiplier * unresolvedFailureMultiplier);
  return { method: 'wilson_95_lower_bound_with_recency' as const,
    conservativeScore, conservativeHealthyMarginPoints: conservativeScore === null ? null : conservativeScore - 80,
    reliabilityLowerBoundPercent: lower === null ? null : Math.floor(lower * 1000) / 10,
    sampleUncertaintyPoints: lower === null ? null : Math.round((proportion * 100 - lower * 100) * 10) / 10,
    recencyMultiplier, activeSyncError, activeSyncErrorAgeMs, unresolvedFailureMultiplier, dataQuality, reasons };
}

export function predictSourceQuality(sourceId: string, input: unknown, nowMs = Date.now()): SourceQualityPrediction {
  const normalized = observation(input, nowMs), value = normalized.value, attempts = value.attempts, successes = value.successes;
  const failures = Math.max(0, attempts - successes);
  const failureRate = attempts ? failures / attempts : null;
  const hashHitRate = successes ? value.lastHashHit / successes : null;
  const lastSuccessAt = value.lastSyncAt;
  const attemptAgeMs = value.lastAttemptAt === null ? null : nowMs - value.lastAttemptAt;
  const successAgeMs = lastSuccessAt === null ? null : nowMs - lastSuccessAt;
  const freshness = lastSuccessAt === null ? 'unknown' : nowMs - lastSuccessAt <= SOURCE_QUALITY_LIMITS.staleAfterMs ? 'fresh' : 'stale';
  const evidence = assessment(value, freshness, normalized.dataQuality, nowMs);
  if (!attempts) return { sourceId, status: 'unknown', score: null, confidence: 'none', attemptsToNextConfidence: 3,
    attemptsToHighConfidence: 10, attempts, successes,
    failureRate, hashHitRate, lastAttemptAt: value.lastAttemptAt, attemptAgeMs, lastSuccessAt, successAgeMs, freshness, assessment: evidence };
  const recency = freshness === 'fresh' ? 1 : freshness === 'stale' ? 0.35 : 0.5;
  const score = Math.max(0, Math.min(100, Math.round((1 - (failureRate || 0)) * 100 * recency)));
  const confidence = attempts >= 10 ? 'high' : attempts >= 3 ? 'medium' : 'low';
  const attemptsToNextConfidence = attempts >= 10 ? null : attempts < 3 ? 3 - attempts : 10 - attempts;
  return { sourceId, status: score >= 80 ? 'healthy' : 'degraded', score, confidence, attemptsToNextConfidence,
    attemptsToHighConfidence: Math.max(0, 10 - attempts), attempts, successes,
    failureRate, hashHitRate, lastAttemptAt: value.lastAttemptAt, attemptAgeMs, lastSuccessAt, successAgeMs, freshness, assessment: evidence };
}

export function sourceQualityReport(input: SyncObservationsState | unknown, nowMs = Date.now()) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const sources = raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources) ? raw.sources as Record<string, unknown> : {};
  const rows = Object.keys(sources).filter(validId).sort().slice(0, SOURCE_QUALITY_LIMITS.maxSources)
    .map(sourceId => predictSourceQuality(sourceId, sources[sourceId], nowMs));
  return { version: SOURCE_QUALITY_VERSION, scope: 'bounded_source_sync_quality_prediction', generatedAt: nowMs,
    staleAfterMs: SOURCE_QUALITY_LIMITS.staleAfterMs, sources: rows };
}
