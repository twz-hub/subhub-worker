export interface HealthProbeCandidate {
  id: string;
  status: string | null;
  checkedAtMs: number;
  failStreak: number;
  disabled: boolean;
  autoIsolated?: boolean;
  pinned: boolean;
}

export interface HealthProbePlan {
  ids: string[];
  due: number;
  selected: number;
  deferredByBudget: number;
  isolated: number;
  recovery: number;
  recoverySelected: number;
  recoveryDeferred: number;
  nextDueAt: number | null;
}

const MAX_PROBE_INTERVAL_MS = 6 * 60 * 60_000;
const RECOVERY_PROBE_INTERVAL_MS = 6 * 60 * 60_000;

function probeInterval(candidate: HealthProbeCandidate, baseIntervalMs: number): number {
  if (candidate.disabled && candidate.autoIsolated && candidate.status === 'dead' && candidate.failStreak > 0) return RECOVERY_PROBE_INTERVAL_MS;
  if (candidate.failStreak > 0 || candidate.status === 'dead') {
    return Math.min(MAX_PROBE_INTERVAL_MS, baseIntervalMs * 2 ** Math.min(4, Math.max(1, candidate.failStreak)));
  }
  return baseIntervalMs;
}

function rotate<T>(values: T[], offset: number): T[] {
  if (values.length < 2) return values;
  const start = offset % values.length;
  return [...values.slice(start), ...values.slice(0, start)];
}

export function planHealthProbeBatch(
  candidates: HealthProbeCandidate[],
  baseIntervalMinutes: number,
  nowMs = Date.now(),
  budgetSlots = candidates.length,
): HealthProbePlan {
  const intervalMinutes = Math.max(1, Math.min(525600, Math.trunc(Number(baseIntervalMinutes) || 0)));
  const baseIntervalMs = intervalMinutes * 60_000;
  const limit = Math.max(0, Math.min(5000, Math.trunc(Number(budgetSlots) || 0)));
  const eligible = candidates.filter(candidate => candidate.id && Number.isFinite(candidate.checkedAtMs) &&
    Number.isSafeInteger(candidate.failStreak) && candidate.failStreak >= 0 &&
    (!candidate.disabled || candidate.autoIsolated && candidate.status === 'dead'));
  const due = eligible.filter(candidate => candidate.checkedAtMs <= 0 ||
    nowMs - candidate.checkedAtMs >= probeInterval(candidate, baseIntervalMs));
  const recovery = due.filter(candidate => candidate.disabled && candidate.autoIsolated && candidate.status === 'dead' && candidate.failStreak > 0);
  const isolated = due.filter(candidate => !candidate.disabled && (candidate.failStreak >= 3 || candidate.status === 'dead'));
  const pinned = due.filter(candidate => candidate.pinned && !recovery.includes(candidate) && !isolated.includes(candidate));
  const ordinary = due.filter(candidate => !candidate.pinned && !recovery.includes(candidate) && !isolated.includes(candidate));
  const offset = Math.floor(nowMs / 60_000);
  const queues = [pinned, recovery, ordinary, isolated].map(values => rotate(values, offset));
  const priority: HealthProbeCandidate[] = [];
  const recoveryLimit = limit === 0 ? 0 : Math.max(1, Math.floor(limit / 10));
  let recoverySelected = 0;
  for (let cursor = 0; queues.some(queue => queue.length); cursor++) {
    const queue = queues[cursor % queues.length];
    if (!queue.length) continue;
    const candidate = queue[0];
    if (queue === queues[1] && recoverySelected >= recoveryLimit) {
      queue.shift();
      if (cursor + 1 >= 100_000) break;
      continue;
    }
    priority.push(queue.shift()!);
    if (queue === queues[1] || candidate.disabled && candidate.autoIsolated) recoverySelected++;
  }
  const selected = priority.slice(0, limit);
  const selectedIds = new Set(selected.map(candidate => candidate.id));
  const nextDueAt = eligible.length ? Math.min(...eligible.map(candidate => candidate.checkedAtMs <= 0
    ? nowMs : candidate.checkedAtMs + probeInterval(candidate, baseIntervalMs))) : null;
  return { ids: selected.map(candidate => candidate.id), due: due.length, selected: selected.length,
    deferredByBudget: Math.max(0, due.length - selected.length), isolated: due.filter(candidate =>
      !candidate.disabled && (candidate.failStreak >= 3 || candidate.status === 'dead')).length,
    recovery: due.filter(candidate => candidate.disabled && candidate.autoIsolated && candidate.status === 'dead' && candidate.failStreak > 0).length,
    recoverySelected: selected.filter(candidate => candidate.disabled && candidate.autoIsolated).length,
    recoveryDeferred: Math.max(0, recovery.length - selected.filter(candidate => candidate.disabled && candidate.autoIsolated).length),
    nextDueAt: selectedIds.size ? nextDueAt : null };
}
