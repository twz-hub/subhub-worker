export interface HealthGovernanceInput {
  disabled: boolean;
  automaticProbe: boolean;
  failStreak: number;
  autoDisableAfter: number;
  history: unknown[];
  alive: boolean | null;
}

export interface HealthGovernanceDecision {
  autoDisable: boolean;
  autoRecover: boolean;
  recoverySuccesses: number;
  recoveryRequired: number;
}

export const AUTO_RECOVERY_SUCCESS_THRESHOLD = 2;

export function isAutomaticIsolation(history: unknown): boolean {
  const latest = Array.isArray(history) ? history.at(-1) : null;
  return latest?.auto_disabled === true && !latest.manual_disabled;
}

export function evaluateHealthGovernance(input: HealthGovernanceInput): HealthGovernanceDecision {
  const threshold = Number.isSafeInteger(input.autoDisableAfter) && input.autoDisableAfter > 0
    ? Math.min(99, input.autoDisableAfter) : 0;
  const autoDisable = input.alive === false && !input.disabled && threshold > 0 && input.failStreak >= threshold;
  const recovery = input.automaticProbe && input.alive === true && input.disabled && isAutomaticIsolation(input.history);
  const previous = input.history.at(-1) as { ok?: unknown; recovery_probe?: unknown } | undefined;
  const recoverySuccesses = recovery ? 1 + Number(previous?.recovery_probe === true && previous.ok === 1) : 0;
  const autoRecover = recoverySuccesses >= AUTO_RECOVERY_SUCCESS_THRESHOLD;
  return { autoDisable, autoRecover, recoverySuccesses, recoveryRequired: AUTO_RECOVERY_SUCCESS_THRESHOLD };
}
