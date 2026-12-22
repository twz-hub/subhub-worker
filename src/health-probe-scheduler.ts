import { allocateProbes, type ProbeFairness } from './probe-fairness';

export interface HealthProbeCandidate {
  id: string;
  sourceId?: string | null;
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
  fairness: ProbeFairness;
}

const MAX_PROBE_INTERVAL_MS = 6 * 60 * 60_000;
const RECOVERY_PROBE_INTERVAL_MS = 6 * 60 * 60_000;

function probeInterval(candidate: HealthProbeCandidate, baseIntervalMs: number): number {
  if (candidate.disabled && candidate.autoIsolated) return RECOVERY_PROBE_INTERVAL_MS;
  if (candidate.failStreak > 0 || candidate.status === 'dead') {
    return Math.min(MAX_PROBE_INTERVAL_MS, baseIntervalMs * 2 ** Math.min(4, Math.max(1, candidate.failStreak)));
  }
  return baseIntervalMs;
}

export function planHealthProbeBatch(
  candidates: HealthProbeCandidate[],
  baseIntervalMinutes: number,
  nowMs = Date.now(),
  budgetSlots = candidates.length,
  previous?: ProbeFairness,
): HealthProbePlan {
  const intervalMinutes = Math.max(1, Math.min(525600, Math.trunc(Number(baseIntervalMinutes) || 0)));
  const baseIntervalMs = intervalMinutes * 60_000;
  const limit = Math.max(0, Math.min(5000, Math.trunc(Number(budgetSlots) || 0)));
  const eligible = candidates.filter(candidate => candidate.id && Number.isFinite(candidate.checkedAtMs) &&
    Number.isSafeInteger(candidate.failStreak) && candidate.failStreak >= 0 &&
    (!candidate.disabled || candidate.autoIsolated));
  const due = eligible.filter(candidate => candidate.checkedAtMs <= 0 ||
    candidate.checkedAtMs > nowMs ||
    nowMs - candidate.checkedAtMs >= probeInterval(candidate, baseIntervalMs));
  const recoveryDue = due.filter(candidate => candidate.disabled && candidate.autoIsolated).length;
  const { selected, recoverySelected, fairness } = allocateProbes(due, limit, nowMs, previous);
  const nextDueAt = eligible.length ? Math.min(...eligible.map(candidate => candidate.checkedAtMs <= 0 || candidate.checkedAtMs > nowMs
    ? nowMs : candidate.checkedAtMs + probeInterval(candidate, baseIntervalMs))) : null;
  return { ids: selected.map(candidate => candidate.id), due: due.length, selected: selected.length,
    deferredByBudget: Math.max(0, due.length - selected.length), isolated: due.filter(candidate =>
      !candidate.disabled && (candidate.failStreak >= 3 || candidate.status === 'dead')).length,
    recovery: recoveryDue, recoverySelected, recoveryDeferred: recoveryDue - recoverySelected,
    nextDueAt, fairness };
}
