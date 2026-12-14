import { READ_SOFT_LIMIT, WRITE_SOFT_LIMIT, type Usage } from './cloud-runtime';

export interface OperationObservation {
  at: number;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

export interface OperationsPolicy {
  slowMs: number;
  warningPercent: number;
  criticalPercent: number;
}

export interface OperationsState {
  version: 1;
  policy: OperationsPolicy;
  total: number;
  failed: number;
  slow: number;
  recent: OperationObservation[];
}

export const OPERATIONS_HISTORY_LIMIT = 512;
export const DEFAULT_OPERATIONS_POLICY: OperationsPolicy = Object.freeze({ slowMs: 750, warningPercent: 80, criticalPercent: 95 });

const clampCounter = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0
  ? Math.min(Number.MAX_SAFE_INTEGER, Number(value)) : 0;

export function normalizeOperationsPolicy(input: unknown): OperationsPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
      !['slowMs', 'warningPercent', 'criticalPercent'].every(key => Object.hasOwn(input, key))) throw new TypeError('operations_policy_invalid');
  const raw = input as Record<string, unknown>;
  const slowMs = raw.slowMs;
  const warningPercent = raw.warningPercent;
  const criticalPercent = raw.criticalPercent;
  if (!Number.isSafeInteger(slowMs) || Number(slowMs) < 100 || Number(slowMs) > 60_000 ||
      !Number.isSafeInteger(warningPercent) || Number(warningPercent) < 50 || Number(warningPercent) > 95 ||
      !Number.isSafeInteger(criticalPercent) || Number(criticalPercent) < 75 || Number(criticalPercent) > 100 ||
      Number(criticalPercent) <= Number(warningPercent)) throw new TypeError('operations_policy_invalid');
  return { slowMs: Number(slowMs), warningPercent: Number(warningPercent), criticalPercent: Number(criticalPercent) };
}

type RouteLookup = (path: string) => boolean;

function safeObservation(row: OperationObservation, knownRoute: RouteLookup): OperationObservation {
  const path = row.path.startsWith('/sub/') ? '/sub/{token}' : knownRoute(row.path) ? row.path : '/{unknown}';
  const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(row.method) ? row.method : 'OTHER';
  return { at: row.at, method, path, status: row.status, durationMs: row.durationMs };
}

export function normalizeOperationsState(input: unknown, knownRoute: RouteLookup): OperationsState {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  let policy: OperationsPolicy;
  try { policy = normalizeOperationsPolicy(raw.policy); } catch { policy = { ...DEFAULT_OPERATIONS_POLICY }; }
  const recent: OperationObservation[] = [];
  if (raw.version === 1 && Array.isArray(raw.recent)) for (const item of raw.recent.slice(-OPERATIONS_HISTORY_LIMIT)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as OperationObservation;
    if (!Number.isSafeInteger(row.at) || row.at <= 0 || typeof row.path !== 'string' ||
        !Number.isSafeInteger(row.status) || row.status < 100 || row.status > 599 ||
        !Number.isSafeInteger(row.durationMs) || row.durationMs < 0 || row.durationMs > 3_600_000) continue;
    recent.push(safeObservation(row, knownRoute));
  }
  return { version: 1, policy, total: clampCounter(raw.total), failed: clampCounter(raw.failed), slow: clampCounter(raw.slow), recent };
}

export function recordOperationObservation(state: OperationsState, observation: OperationObservation, knownRoute: RouteLookup): OperationsState {
  const row = safeObservation(observation, knownRoute);
  const recent = state.recent.slice(1 - OPERATIONS_HISTORY_LIMIT);
  recent.push(row);
  return { ...state, recent, total: Math.min(Number.MAX_SAFE_INTEGER, state.total + 1),
    failed: Math.min(Number.MAX_SAFE_INTEGER, state.failed + Number(row.status >= 500)),
    slow: Math.min(Number.MAX_SAFE_INTEGER, state.slow + Number(row.durationMs >= state.policy.slowMs)) };
}

export function operationsObservabilityView(state: OperationsState, usage: Usage, nowMs = Date.now(), windowMs = 60 * 60_000) {
  const from = nowMs - Math.max(60_000, Math.min(24 * 60 * 60_000, windowMs));
  const rows = state.recent.filter(row => row.at >= from && row.at <= nowMs);
  const slow = rows.filter(row => row.durationMs >= state.policy.slowMs)
    .sort((first, second) => second.durationMs - first.durationMs || second.at - first.at);
  const durations = rows.map(row => row.durationMs).sort((first, second) => first - second);
  const percentile = (fraction: number) => durations[Math.ceil(durations.length * fraction) - 1] ?? null;
  const errors = rows.filter(row => row.status >= 500).length;
  const resources = [
    { id: 'd1_reads', observed: usage.rows_read, limit: READ_SOFT_LIMIT },
    { id: 'd1_writes', observed: usage.rows_written, limit: WRITE_SOFT_LIMIT },
  ].map(resource => {
    const usagePercent = Math.floor(resource.observed * 1000 / resource.limit) / 10;
    const level = usagePercent >= state.policy.criticalPercent ? 'critical' : usagePercent >= state.policy.warningPercent ? 'warning' : 'normal';
    return { ...resource, usagePercent, level, remaining: Math.max(0, resource.limit - resource.observed) };
  });
  return { version: 1, scope: 'this_coordinator_observed_operations_and_metered_d1', generatedAt: nowMs,
    window: { from, through: nowMs, observedRequests: rows.length, errorRequests: errors,
      latencyMs: { p50: percentile(0.5), p95: percentile(0.95), max: durations.at(-1) ?? null },
      slowRequests: slow.length, slowThresholdMs: state.policy.slowMs, slowSamples: slow.slice(0, 50) },
    totals: { observedRequests: state.total, serverErrors: state.failed, slowRequests: state.slow, retainedSamples: state.recent.length },
    capacity: { day: usage.day, policy: { ...state.policy }, resources, alerts: resources.filter(resource => resource.level !== 'normal').map(resource => ({
      code: resource.level === 'critical' ? 'CAPACITY_CRITICAL' : 'CAPACITY_WARNING', resource: resource.id,
      usagePercent: resource.usagePercent, thresholdPercent: resource.level === 'critical' ? state.policy.criticalPercent : state.policy.warningPercent,
    })) } };
}
