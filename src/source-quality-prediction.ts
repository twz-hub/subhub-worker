import type { SourceSyncErrorCode, SourceSyncObservation, SyncObservationsState } from './sync-observations';

export const SOURCE_QUALITY_VERSION = 1;
export const SOURCE_QUALITY_LIMITS = Object.freeze({ maxSources: 100, staleAfterMs: 7 * 86_400_000 });

export type SourceQualityStatus = 'healthy' | 'degraded' | 'unknown';
type QualityReason = 'no_observations' | 'limited_observations' | 'stale_success' | 'missing_success_time' |
  'attempt_after_last_success' | 'observed_failures' | 'active_sync_error';
export interface SourceQualityPrediction {
  sourceId: string;
  status: SourceQualityStatus;
  score: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  attempts: number;
  successes: number;
  failureRate: number | null;
  hashHitRate: number | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  assessment: {
    method: 'wilson_95_lower_bound_with_recency';
    conservativeScore: number | null;
    reliabilityLowerBoundPercent: number | null;
    recencyMultiplier: number;
    activeSyncError: SourceSyncErrorCode | null;
    unresolvedFailureMultiplier: number;
    reasons: QualityReason[];
  };
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const integer = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
const time = (value: unknown, nowMs: number) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= nowMs ? Number(value) : null;

function observation(value: unknown, nowMs: number): SourceSyncObservation {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const attempts = integer(raw.attempts), successes = Math.min(attempts, integer(raw.successes));
  const rawError = raw.lastError && typeof raw.lastError === 'object' && !Array.isArray(raw.lastError)
    ? raw.lastError as Record<string, unknown> : {};
  const lastError = ['parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed'].includes(String(rawError.code)) &&
    Number.isSafeInteger(rawError.at) && Number(rawError.at) >= 0 && Number(rawError.at) <= nowMs
    ? { code: rawError.code as SourceSyncErrorCode, at: Number(rawError.at) } : null;
  return {
    attempts, successes, lastHashHit: Math.min(successes, integer(raw.lastHashHit)),
    lastSyncAt: time(raw.lastSyncAt, nowMs), lastAttemptAt: time(raw.lastAttemptAt, nowMs),
    lastHashHitAt: time(raw.lastHashHitAt, nowMs), observedSince: time(raw.observedSince, nowMs), lastError,
  };
}

function assessment(value: SourceSyncObservation, freshness: SourceQualityPrediction['freshness']) {
  const reasons: QualityReason[] = [];
  const activeSyncError = value.lastError && (value.lastSyncAt === null || value.lastError.at > value.lastSyncAt)
    ? value.lastError.code : null;
  if (!value.attempts) reasons.push('no_observations');
  else if (value.attempts < 10) reasons.push('limited_observations');
  if (freshness === 'stale') reasons.push('stale_success');
  if (value.successes && freshness === 'unknown') reasons.push('missing_success_time');
  if (value.attempts > value.successes) reasons.push('observed_failures');
  if (value.lastAttemptAt !== null && value.lastSyncAt !== null && value.lastAttemptAt > value.lastSyncAt) reasons.push('attempt_after_last_success');
  if (activeSyncError !== null) reasons.push('active_sync_error');
  const recencyMultiplier = freshness === 'fresh' ? 1 : freshness === 'stale' ? 0.35 : 0.5;
  const unresolvedFailureMultiplier = activeSyncError === null ? 1 : 0.5;
  const attempts = value.attempts, proportion = attempts ? value.successes / attempts : 0;
  const zSquared = 1.96 ** 2;
  const lower = attempts ? Math.max(0, (proportion + zSquared / (2 * attempts) -
    1.96 * Math.sqrt(proportion * (1 - proportion) / attempts + zSquared / (4 * attempts ** 2))) / (1 + zSquared / attempts)) : null;
  return { method: 'wilson_95_lower_bound_with_recency' as const,
    conservativeScore: lower === null ? null : Math.floor(lower * 100 * recencyMultiplier * unresolvedFailureMultiplier),
    reliabilityLowerBoundPercent: lower === null ? null : Math.floor(lower * 1000) / 10,
    recencyMultiplier, activeSyncError, unresolvedFailureMultiplier, reasons };
}

export function predictSourceQuality(sourceId: string, input: unknown, nowMs = Date.now()): SourceQualityPrediction {
  const value = observation(input, nowMs), attempts = value.attempts, successes = value.successes;
  const failures = Math.max(0, attempts - successes);
  const failureRate = attempts ? failures / attempts : null;
  const hashHitRate = successes ? value.lastHashHit / successes : null;
  const lastSuccessAt = value.lastSyncAt;
  const freshness = lastSuccessAt === null ? 'unknown' : nowMs - lastSuccessAt <= SOURCE_QUALITY_LIMITS.staleAfterMs ? 'fresh' : 'stale';
  const evidence = assessment(value, freshness);
  if (!attempts) return { sourceId, status: 'unknown', score: null, confidence: 'none', attempts, successes,
    failureRate, hashHitRate, lastAttemptAt: value.lastAttemptAt, lastSuccessAt, freshness, assessment: evidence };
  const recency = freshness === 'fresh' ? 1 : freshness === 'stale' ? 0.35 : 0.5;
  const score = Math.max(0, Math.min(100, Math.round((1 - (failureRate || 0)) * 100 * recency)));
  const confidence = attempts >= 10 ? 'high' : attempts >= 3 ? 'medium' : 'low';
  return { sourceId, status: score >= 80 ? 'healthy' : 'degraded', score, confidence, attempts, successes,
    failureRate, hashHitRate, lastAttemptAt: value.lastAttemptAt, lastSuccessAt, freshness, assessment: evidence };
}

export function sourceQualityReport(input: SyncObservationsState | unknown, nowMs = Date.now()) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const sources = raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources) ? raw.sources as Record<string, unknown> : {};
  const rows = Object.keys(sources).filter(validId).sort().slice(0, SOURCE_QUALITY_LIMITS.maxSources)
    .map(sourceId => predictSourceQuality(sourceId, sources[sourceId], nowMs));
  return { version: SOURCE_QUALITY_VERSION, scope: 'bounded_source_sync_quality_prediction', generatedAt: nowMs,
    staleAfterMs: SOURCE_QUALITY_LIMITS.staleAfterMs, sources: rows };
}
