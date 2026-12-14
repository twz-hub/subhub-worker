export const API_SECURITY_ANOMALY_LIMITS = Object.freeze({
  maxPrincipals: 128,
  observationWindowMs: 120_000,
  blockDurationMs: 300_000,
  threshold: 5,
});

export interface ApiSecurityObservation { at: number; status: number }
export interface ApiSecurityPrincipal { key: string; observations: ApiSecurityObservation[]; blockedUntil: number }
export interface ApiSecurityState { version: 1; principals: ApiSecurityPrincipal[] }

const validKey = (key: unknown): key is string => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);
const suspiciousStatuses = new Set([401, 403, 404]);

export function normalizeApiSecurityState(input: unknown, nowMs = Date.now()): ApiSecurityState {
  const result: ApiSecurityState = { version: 1, principals: [] };
  if (!input || typeof input !== 'object' || (input as ApiSecurityState).version !== 1 ||
      !Array.isArray((input as ApiSecurityState).principals)) return result;
  const seen = new Set<string>();
  for (const candidate of (input as ApiSecurityState).principals.slice(-API_SECURITY_ANOMALY_LIMITS.maxPrincipals)) {
    if (!candidate || !validKey(candidate.key) || seen.has(candidate.key) || !Array.isArray(candidate.observations) ||
        !Number.isSafeInteger(candidate.blockedUntil) || candidate.blockedUntil < 0) continue;
    seen.add(candidate.key);
    const observations = candidate.observations.filter(item => item && Number.isSafeInteger(item.at) && item.at >= 0 && item.at <= nowMs &&
      nowMs - item.at < API_SECURITY_ANOMALY_LIMITS.observationWindowMs && Number.isInteger(item.status) && suspiciousStatuses.has(item.status))
      .slice(-API_SECURITY_ANOMALY_LIMITS.threshold).map(item => ({ at: item.at, status: item.status }));
    result.principals.push({ key: candidate.key, observations,
      blockedUntil: Number.isSafeInteger(candidate.blockedUntil) && candidate.blockedUntil > nowMs ? candidate.blockedUntil : 0 });
  }
  return result;
}

export function admitSecurityPrincipal(input: unknown, key: string, nowMs = Date.now()) {
  const state = normalizeApiSecurityState(input, nowMs);
  const principal = state.principals.find(item => item.key === key);
  return { state, allowed: !principal || principal.blockedUntil <= nowMs,
    retryAfterSeconds: principal && principal.blockedUntil > nowMs ? Math.max(1, Math.ceil((principal.blockedUntil - nowMs) / 1000)) : 0 };
}

export function recordApiSecurityOutcome(input: unknown, key: string, status: number, nowMs = Date.now()) {
  const state = normalizeApiSecurityState(input, nowMs);
  if (!validKey(key) || !Number.isSafeInteger(nowMs) || nowMs < 0 || !Number.isInteger(status) || status < 100 || status > 599) {
    return { state, anomalous: false, blockedUntil: 0 };
  }
  let principal = state.principals.find(item => item.key === key);
  if (!principal) {
    if (state.principals.length >= API_SECURITY_ANOMALY_LIMITS.maxPrincipals) state.principals.shift();
    principal = { key, observations: [], blockedUntil: 0 };
    state.principals.push(principal);
  }
  if (suspiciousStatuses.has(status)) {
    principal.observations.push({ at: nowMs, status });
    principal.observations = principal.observations.filter(item => nowMs - item.at < API_SECURITY_ANOMALY_LIMITS.observationWindowMs)
      .slice(-API_SECURITY_ANOMALY_LIMITS.threshold);
  } else if (status < 400) {
    principal.observations = [];
  }
  if (principal.observations.length >= API_SECURITY_ANOMALY_LIMITS.threshold) {
    principal.blockedUntil = nowMs + API_SECURITY_ANOMALY_LIMITS.blockDurationMs;
    principal.observations = [];
  }
  return { state, anomalous: principal.blockedUntil > nowMs,
    blockedUntil: principal.blockedUntil > nowMs ? principal.blockedUntil : 0 };
}
