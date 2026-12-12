import type { SourceSyncObservation, SyncObservationsState } from './sync-observations';

export const SOURCE_QUALITY_VERSION = 1;
export const SOURCE_QUALITY_LIMITS = Object.freeze({ maxSources: 100, staleAfterMs: 7 * 86_400_000 });

export type SourceQualityStatus = 'healthy' | 'degraded' | 'unknown';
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
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const integer = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
const time = (value: unknown, nowMs: number) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= nowMs ? Number(value) : null;

function observation(value: unknown, nowMs: number): SourceSyncObservation {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const attempts = integer(raw.attempts), successes = Math.min(attempts, integer(raw.successes));
  return {
    attempts, successes, lastHashHit: Math.min(successes, integer(raw.lastHashHit)),
    lastSyncAt: time(raw.lastSyncAt, nowMs), lastAttemptAt: time(raw.lastAttemptAt, nowMs),
    lastHashHitAt: time(raw.lastHashHitAt, nowMs), observedSince: time(raw.observedSince, nowMs), lastError: null,
  };
}

export function predictSourceQuality(sourceId: string, input: unknown, nowMs = Date.now()): SourceQualityPrediction {
  const value = observation(input, nowMs), attempts = value.attempts, successes = value.successes;
  const failures = Math.max(0, attempts - successes);
  const failureRate = attempts ? failures / attempts : null;
  const hashHitRate = successes ? value.lastHashHit / successes : null;
  const lastSuccessAt = value.lastSyncAt;
  const freshness = lastSuccessAt === null ? 'unknown' : nowMs - lastSuccessAt <= SOURCE_QUALITY_LIMITS.staleAfterMs ? 'fresh' : 'stale';
  if (!attempts) return { sourceId, status: 'unknown', score: null, confidence: 'none', attempts, successes,
    failureRate, hashHitRate, lastAttemptAt: value.lastAttemptAt, lastSuccessAt, freshness };
  const recency = freshness === 'fresh' ? 1 : freshness === 'stale' ? 0.35 : 0.5;
  const score = Math.max(0, Math.min(100, Math.round((1 - (failureRate || 0)) * 100 * recency)));
  const confidence = attempts >= 10 ? 'high' : attempts >= 3 ? 'medium' : 'low';
  return { sourceId, status: score >= 80 ? 'healthy' : 'degraded', score, confidence, attempts, successes,
    failureRate, hashHitRate, lastAttemptAt: value.lastAttemptAt, lastSuccessAt, freshness };
}

export function sourceQualityReport(input: SyncObservationsState | unknown, nowMs = Date.now()) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const sources = raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources) ? raw.sources as Record<string, unknown> : {};
  const rows = Object.keys(sources).filter(validId).sort().slice(0, SOURCE_QUALITY_LIMITS.maxSources)
    .map(sourceId => predictSourceQuality(sourceId, sources[sourceId], nowMs));
  return { version: SOURCE_QUALITY_VERSION, scope: 'bounded_source_sync_quality_prediction', generatedAt: nowMs,
    staleAfterMs: SOURCE_QUALITY_LIMITS.staleAfterMs, sources: rows };
}
