import { canonicalApiPath } from './api-version';

export type ApiRateClass = 'read' | 'write' | 'heavy' | 'alert_match' | 'recovery' | 'public_read' | 'external_auth';
type ManagedClass = Exclude<ApiRateClass, 'external_auth'>;
interface RateWindow { at: number; count: number }
interface OwnerWindows { key: string; windows: Partial<Record<ManagedClass, RateWindow>> }
export interface ApiRateLimitState {
  version: 1;
  global: Partial<Record<ManagedClass, RateWindow>>;
  owners: OwnerWindows[];
}
export const API_RATE_WINDOW_MS = 60_000;
export const API_RATE_OWNER_LIMIT = 128;
export const API_RATE_LIMITS = Object.freeze({
  read: { owner: 240, global: 1200 }, write: { owner: 60, global: 300 },
  heavy: { owner: 20, global: 100 }, alert_match: { owner: 12, global: 120 }, recovery: { owner: 30, global: 120 },
  public_read: { owner: 120, global: 600 },
});
const FAIRNESS_RESERVE_PERCENT: Partial<Record<ManagedClass, number>> = Object.freeze({
  read: 0.1, write: 0.2, heavy: 0.2, alert_match: 0.2,
});
const FAIRNESS_BURST_ALLOWANCE: Partial<Record<ManagedClass, number>> = Object.freeze({
  read: 12, write: 3, heavy: 2, alert_match: 1,
});
const externalAuth = new Set(['/api/login', '/api/register', '/api/setup', '/api/me/password', '/api/users/password', '/api/users/create']);
const protectedExternalAuth = new Set(['/api/me/password', '/api/users/password', '/api/users/create']);
const recovery = new Set(['/api/logout', '/api/me/sessions', '/api/me/sessions/revoke', '/api/me/sessions/revoke-all',
  '/api/backups/recovery-drill', '/api/backups/recovery-drill/events', '/api/ops/consistency-repair',
  '/api/health/alerts/inbox/audit', '/api/health/alerts/inbox/audit/export', '/api/health/alerts/inbox/export',
  '/api/health/alerts/inbox/integrity',
  '/api/subs/sync/staged/history/export',
  '/api/subs/sync/history/export',
  '/api/subs/sync/circuit/repair',
  '/api/subscriptions/signed-link/revoke-token',
  '/api/health/probe-fairness/emergency-recovery',
  '/api/nodes/failed-cleanup',
  '/api/security/revoke-sessions', '/api/security/summary', '/api/tokens/delete', '/api/subs/sync/staged/cancel']);
const heavy = new Set(['/api/export/manifest', '/api/nodes/tag-rules/preview', '/api/config/compare', '/api/audit/alerts', '/api/nodes/import', '/api/nodes/import/statistics', '/api/nodes/preview-import', '/api/subs/sync', '/api/subs/sync/preview', '/api/subs/sync/staged',
  '/api/subscription-requests/history',
  '/api/nodes/dedup-preview', '/api/nodes/dedup-plan-v2', '/api/nodes/pool-plan', '/api/export/compatibility', '/api/subs/failover/preview', '/api/alerts/channels/preview',
  '/api/rate-limits/report/export', '/api/rate-limits/report/trends', '/api/health/scores/snapshot-delta-alerts/evaluate',
  '/api/rate-limits/alerts/history', '/api/rate-limits/alerts/escalations/report',
  '/api/audit/export/verify', '/api/audit/export/verify/batch',
  '/api/nodes/history/replay', '/api/analytics/probes', '/api/health/report', '/api/health/trends',
  '/api/audit/trends/profiles/statistics', '/api/audit/trends/profiles/batch-statistics',
  '/api/audit/trends/profiles/compare',
  '/api/health/alerts', '/api/health/alerts/preview', '/api/subs/conflicts/preview',
  '/api/subs/preflight', '/api/my/subscription/check', '/api/nodes/test', '/api/health/advance', '/api/health/scores/snapshot',
  '/api/health/scores/snapshot-comparison', '/api/audit/retention-policy/audit/verify',
  '/api/restore', '/api/backup', '/api/backups', '/api/backups/download', '/api/backups/refresh', '/api/backups/recovery-plan', '/api/ops/consistency-audit',
  '/api/backups/restore-preview', '/api/backups/restore', '/api/subs/sla/preview',
  '/api/backups/compare/evidence/verify',
  '/api/backups/compare/evidence/attestation', '/api/backups/compare/evidence/attestation/keys',
  '/api/backups/compare/evidence/attestation/verify',
  '/api/backups/protections',
  '/api/ops/capacity-alerts',
  '/api/nodes/pool-fairness', '/api/alerts/dedup/preview', '/api/preview', '/api/sample/load', '/api/clash/sync', '/api/audit/export']);

function fairnessReserve(category: ManagedClass) {
  return Math.ceil(API_RATE_LIMITS[category].global * (FAIRNESS_RESERVE_PERCENT[category] || 0));
}

function fairnessTenantThreshold(category: ManagedClass, state: ApiRateLimitState) {
  const activeTenants = state.owners.filter(entry => (entry.windows[category]?.count || 0) > 0).length;
  if (!activeTenants) return Math.ceil(API_RATE_LIMITS[category].owner / 2);
  const fairShare = Math.ceil((state.global[category]?.count || 0) / activeTenants);
  const burstAllowance = FAIRNESS_BURST_ALLOWANCE[category] || 0;
  return Math.max(1, Math.min(Math.ceil(API_RATE_LIMITS[category].owner / 2), fairShare + burstAllowance));
}

export function apiRateLimitClass(method: string, path: string): ApiRateClass {
  path = canonicalApiPath(path) || path;
  if (method === 'POST' && externalAuth.has(path)) return 'external_auth';
  if (recovery.has(path)) return 'recovery';
  if (method === 'GET' && ['/api/panel/status', '/api/me'].includes(path)) return 'public_read';
  if (path === '/api/health/alerts' || path === '/api/health/alerts/preview') return 'alert_match';
  if (method === 'GET' && path === '/api/subs/sync/staged') return 'read';
  if (heavy.has(path) || path.startsWith('/api/export/')) return 'heavy';
  return method === 'GET' ? 'read' : 'write';
}

export function anonymousAdmissionPath(method: string, path: string): string {
  const canonicalPath = canonicalApiPath(path) || path;
  return method === 'POST' && protectedExternalAuth.has(canonicalPath) ? canonicalPath : '/api/me';
}

function windowValue(input: unknown, nowMs: number): RateWindow | undefined {
  if (!input || typeof input !== 'object') return;
  const value = input as RateWindow;
  if (!Number.isSafeInteger(value.at) || value.at < 0 || value.at > nowMs || nowMs - value.at >= API_RATE_WINDOW_MS ||
      !Number.isSafeInteger(value.count) || value.count < 0 || value.count > 1200) return;
  return { at: value.at, count: value.count };
}

function windows(input: unknown, nowMs: number) {
  const result: Partial<Record<ManagedClass, RateWindow>> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const category of Object.keys(API_RATE_LIMITS) as ManagedClass[]) {
    const value = windowValue((input as Record<string, unknown>)[category], nowMs);
    if (value) result[category] = value;
  }
  return result;
}

export function normalizeApiRateLimits(input: unknown, nowMs = Date.now()): ApiRateLimitState {
  const state: ApiRateLimitState = { version: 1, global: {}, owners: [] };
  if (!input || typeof input !== 'object' || (input as ApiRateLimitState).version !== 1) return state;
  const raw = input as ApiRateLimitState;
  state.global = windows(raw.global, nowMs);
  const seen = new Set<string>();
  if (Array.isArray(raw.owners)) for (const owner of raw.owners.slice(0, API_RATE_OWNER_LIMIT)) {
    if (!owner || !/^[a-f0-9]{64}$/.test(owner.key) || seen.has(owner.key)) continue;
    const active = windows(owner.windows, nowMs);
    if (!Object.keys(active).length) continue;
    seen.add(owner.key);
    state.owners.push({ key: owner.key, windows: active });
  }
  return state;
}

export function admitApiRequest(input: unknown, method: string, path: string, owner = '', nowMs = Date.now()) {
  const state = normalizeApiRateLimits(input, nowMs);
  let category = apiRateLimitClass(method, path);
  if (category === 'external_auth') {
    const canonicalPath = canonicalApiPath(path) || path;
    if (method === 'POST' && protectedExternalAuth.has(canonicalPath)) category = 'write';
    else return { state, retrySeconds: 0 };
  }
  const limits = API_RATE_LIMITS[category], global = state.global[category] || { at: nowMs, count: 0 };
  const retry = (at: number) => Math.max(1, Math.ceil((at + API_RATE_WINDOW_MS - nowMs) / 1000));
  if (global.count >= limits.global) return { state, retrySeconds: retry(global.at) };
  let local = state.owners.find(entry => entry.key === owner);
  if (owner) {
    if (!/^[a-f0-9]{64}$/.test(owner)) return { state, retrySeconds: 60 };
    if (!local && state.owners.length >= API_RATE_OWNER_LIMIT) {
      if (category !== 'recovery') return { state, retrySeconds: 60 };
      state.global[category] = { at: global.at, count: global.count + 1 };
      return { state, retrySeconds: 0 };
    }
    const current = local?.windows[category];
    if (current && current.count >= limits.owner) return { state, retrySeconds: retry(current.at) };
    const reserve = fairnessReserve(category);
    if (reserve > 0 && global.count >= limits.global - reserve && current &&
        current.count >= fairnessTenantThreshold(category, state)) {
      return { state, retrySeconds: retry(global.at) };
    }
    if (!local) { local = { key: owner, windows: {} }; state.owners.push(local); }
    local.windows[category] = { at: current?.at ?? nowMs, count: (current?.count || 0) + 1 };
  }
  state.global[category] = { at: global.at, count: global.count + 1 };
  return { state, retrySeconds: 0 };
}

export function apiRateLimitView(input: unknown, nowMs = Date.now()) {
  const state = normalizeApiRateLimits(input, nowMs);
  const expiresIn = (window?: RateWindow) => window ? API_RATE_WINDOW_MS - (nowMs - window.at) : 0;
  const ownerSlotWaitMs = state.owners.length < API_RATE_OWNER_LIMIT ? 0 : Math.min(...state.owners.map(owner =>
    Math.max(...Object.values(owner.windows).map(expiresIn))));
  const ownersWithMultipleActiveClasses = state.owners.filter(owner =>
    Object.values(owner.windows).filter(window => (window?.count || 0) > 0).length > 1).length;
  const ownersCappedInAnyClass = state.owners.filter(owner =>
    (Object.keys(API_RATE_LIMITS) as ManagedClass[]).some(category =>
      (owner.windows[category]?.count || 0) >= API_RATE_LIMITS[category].owner)).length;
  return { version: 1, scope: 'coordinator_api_admission', windowMs: API_RATE_WINDOW_MS,
    activeOwners: state.owners.length, maxOwners: API_RATE_OWNER_LIMIT,
    ownersWithMultipleActiveClasses, ownersCappedInAnyClass,
    ownerSlotsRemaining: Math.max(0, API_RATE_OWNER_LIMIT - state.owners.length), ownerSlotWaitMs,
    classes: Object.entries(API_RATE_LIMITS).map(([rawCategory, limits]) => {
      const category = rawCategory as ManagedClass;
      const window = state.global[category];
      const count = window?.count || 0;
      const reserved = fairnessReserve(category);
      const fairnessStartsAtGlobalCount = reserved ? limits.global - reserved : null;
      const inReserve = fairnessStartsAtGlobalCount !== null && count >= fairnessStartsAtGlobalCount;
      const globalPressure = count >= limits.global ? 'exhausted' : inReserve ? 'fairness' : 'normal';
      const globalWaitMs = globalPressure === 'exhausted' ? expiresIn(window) : 0;
      const fairnessPerOwnerThreshold = fairnessTenantThreshold(category, state);
      const burstAllowance = FAIRNESS_BURST_ALLOWANCE[category] || 0;
      const registryWaitMs = category === 'recovery' ? 0 : ownerSlotWaitMs;
      const newOwnerAdmission = category === 'public_read' ? null : {
        state: globalWaitMs ? 'blockedByGlobal' : registryWaitMs ? 'blockedByRegistry' : 'allowed',
        waitMs: Math.max(globalWaitMs, registryWaitMs),
      } as const;
      const halfLimit = Math.ceil(limits.owner / 2), threeQuarterLimit = Math.ceil(limits.owner * 3 / 4);
      let activeOwners = 0, ownersAtHalfLimit = 0, ownersAtThreeQuarterLimit = 0, ownerCappedOwners = 0;
      let ownerRemainingRequests = 0, maxOwnerCount = 0;
      let firstWaitMs = Infinity, firstOwners = 0, allWaitMs = 0;
      for (const owner of state.owners) {
        const ownerWindow = owner.windows[category];
        if (!ownerWindow?.count) continue;
        const ownerCount = ownerWindow.count;
        activeOwners++;
        if (ownerCount >= halfLimit) ownersAtHalfLimit++;
        if (ownerCount >= threeQuarterLimit) ownersAtThreeQuarterLimit++;
        if (ownerCount >= limits.owner) ownerCappedOwners++;
        ownerRemainingRequests += Math.max(0, limits.owner - ownerCount);
        maxOwnerCount = Math.max(maxOwnerCount, ownerCount);
        const waitMs = ownerCount >= limits.owner ? Math.max(globalWaitMs, expiresIn(ownerWindow))
          : globalPressure === 'fairness' && ownerCount >= fairnessPerOwnerThreshold ? Math.min(expiresIn(window), expiresIn(ownerWindow))
          : globalWaitMs;
        if (!waitMs) continue;
        if (waitMs < firstWaitMs) {
          firstWaitMs = waitMs;
          firstOwners = 1;
        } else if (waitMs === firstWaitMs) firstOwners++;
        allWaitMs = Math.max(allWaitMs, waitMs);
      }
      const blockedOwnerRecovery = firstOwners ? { firstWaitMs, firstOwners, allWaitMs } : null;
      const fairnessGatedOwners = inReserve ? state.owners.filter(owner => {
        const ownerCount = owner.windows[category]?.count || 0;
        return ownerCount > 0 && ownerCount < limits.owner && ownerCount >= fairnessPerOwnerThreshold;
      }).length : 0;
      const activeOwnerAdmission = globalPressure === 'exhausted'
        ? { blockedByGlobal: activeOwners, blockedByOwner: 0, blockedByFairness: 0, allowed: 0 }
        : { blockedByGlobal: 0, blockedByOwner: ownerCappedOwners, blockedByFairness: fairnessGatedOwners,
          allowed: activeOwners - ownerCappedOwners - fairnessGatedOwners };
      return { category, count, limit: limits.global, perOwnerLimit: limits.owner,
        remaining: Math.max(0, limits.global - count), utilizationPercent: Math.round(count * 1000 / limits.global) / 10,
        globalPressure, activeOwners, activeOwnerAdmission, blockedOwnerRecovery, newOwnerAdmission,
        ownersAtHalfLimit,
        ownersAtThreeQuarterLimit,
        ownerRemainingRequests,
        maxOwnerUtilizationPercent: maxOwnerCount ? Math.round(maxOwnerCount * 1000 / limits.owner) / 10 : null,
        resetAt: window ? window.at + API_RATE_WINDOW_MS : null,
        windowStartedAt: window?.at ?? null,
        fairnessReserved: reserved,
        fairnessStartsAtGlobalCount,
        fairnessPerOwnerThreshold: reserved ? fairnessPerOwnerThreshold : null,
        fairnessBurstAllowance: reserved ? burstAllowance : null,
        fairnessGatedOwners, ownerCappedOwners };
    }) };
}
