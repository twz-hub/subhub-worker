import { nextUtcDay } from './free-policy';

export interface SyncQueueSource { id: string; lastAttemptAt: number; nodeCount: number; qualityWeight?: number; intervalMultiplier?: number; suspendedUntil?: number | null }
export interface SyncWriteBudget { remaining: number; limit: number }
export interface SyncFairnessPolicy { strategy: 'equal_share' | 'weighted_share' | 'proportional_demand' | 'priority_first'; weights: Record<string, number> }
export type SyncSelectionCounts = Record<string, number>;
const MINUTE = 60_000;
const valueFor = (values: Record<string, number>, key: string, fallback: number) =>
  Object.hasOwn(values, key) ? values[key] : fallback;

export function estimateSyncWrites(nodeCount: number): number {
  const count = Number.isSafeInteger(nodeCount) && nodeCount >= 0 ? nodeCount : 5000;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1000, count * 8) + 64);
}

export function selectSyncSource(sources: SyncQueueSource[], intervalMin: number, nowMs: number, budget?: SyncWriteBudget,
  policy: SyncFairnessPolicy = { strategy: 'equal_share', weights: {} }, selectionCounts: SyncSelectionCounts = {}) {
  const interval = Math.max(1, Number.isFinite(intervalMin) ? intervalMin : 60) * MINUTE;
  const validBudget = !budget || Number.isSafeInteger(budget.remaining) && budget.remaining >= 0 &&
    Number.isSafeInteger(budget.limit) && budget.limit > 0 && budget.remaining <= budget.limit;
  const remaining = validBudget ? budget?.remaining ?? Infinity : 0;
  const limit = validBudget ? budget?.limit ?? Infinity : 0;
  let nextAt = Infinity, deferred = 0, oversized = 0;
  let selected: SyncQueueSource | null = null;
  for (const candidate of sources) {
    const persistedAttemptAt = Number.isSafeInteger(candidate.lastAttemptAt) && candidate.lastAttemptAt >= 0 ? candidate.lastAttemptAt : 0;
    const source = { ...candidate, lastAttemptAt: persistedAttemptAt > nowMs ? 0 : persistedAttemptAt,
      qualityWeight: Number.isFinite(candidate.qualityWeight) ? Math.max(0.1, Math.min(2, Number(candidate.qualityWeight))) : 1,
      intervalMultiplier: Number.isFinite(candidate.intervalMultiplier) ? Math.max(0.5, Math.min(12, Number(candidate.intervalMultiplier))) : 1 };
    const dueAt = Math.max(source.lastAttemptAt + interval * source.intervalMultiplier,
      Number.isSafeInteger(source.suspendedUntil) && Number(source.suspendedUntil) >= 0 ? Number(source.suspendedUntil) : 0);
    if (dueAt > nowMs) { nextAt = Math.min(nextAt, dueAt); continue; }
    const estimatedWrites = estimateSyncWrites(source.nodeCount);
    if (estimatedWrites > remaining) {
      deferred++;
      if (estimatedWrites > limit) oversized++;
      continue;
    }
    const rank = (item: SyncQueueSource) => {
      if (!Object.keys(selectionCounts).length) return item.lastAttemptAt;
      return (valueFor(selectionCounts, item.id, 0) || 0) /
        (policy.strategy === 'weighted_share' ? Math.max(1, valueFor(policy.weights, item.id, 1))
          : policy.strategy === 'proportional_demand' ? Math.max(1, item.nodeCount) : 1) /
        Math.max(0.1, Math.min(2, Number(item.qualityWeight) || 1));
    };
    const candidatePriority = policy.strategy === 'priority_first' ? Math.max(1, valueFor(policy.weights, source.id, 1)) : 0;
    const selectedPriority = selected && policy.strategy === 'priority_first' ? Math.max(1, valueFor(policy.weights, selected.id, 1)) : 0;
    if (!selected || candidatePriority > selectedPriority || candidatePriority === selectedPriority &&
      (rank(source) < rank(selected) || rank(source) === rank(selected) && source.id < selected.id)) selected = source;
  }
  if (selected) return { sourceId: selected.id, nextAt: nowMs + MINUTE, reason: 'selected' as const,
    deferred, oversized, estimatedWrites: estimateSyncWrites(selected.nodeCount) };
  return { sourceId: null, nextAt: deferred ? Math.min(nextAt, nextUtcDay(nowMs)) : Number.isFinite(nextAt) ? nextAt : nowMs + 15 * MINUTE,
    reason: deferred ? oversized === deferred ? 'oversized' as const : 'budget_deferred' as const : 'not_due' as const,
    deferred, oversized, estimatedWrites: null };
}
