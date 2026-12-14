import { normalizeSyncObservations, type SourceSyncObservation } from './sync-observations';
import { PublicError } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
export const SOURCE_SLA_LIMITS = Object.freeze({ sources: 100, maxStaleAfterMs: 30 * 86_400_000, minStaleAfterMs: 60_000,
  maxMinimumAttempts: 100, maxFailureRate: 1 });

export interface SourceSlaPolicy {
  version: 1;
  staleAfterMs: number;
  minimumAttempts: number;
  maximumFailureRate: number;
  sourceOverrides?: Record<string, Partial<SourceSlaThresholds>>;
}

export interface SourceSlaThresholds {
  staleAfterMs: number;
  minimumAttempts: number;
  maximumFailureRate: number;
}

export interface SourceSlaInput { id: string; observation?: unknown; enabled?: boolean }

const defaultPolicy = (): SourceSlaPolicy => ({ version: 1, staleAfterMs: 7 * 86_400_000, minimumAttempts: 5, maximumFailureRate: 0.5 });
const emptyFindingCounts = () => ({ SLA_SYNC_FAILURE_RATE_EXCEEDED: 0, SLA_SYNC_SUCCESS_STALE: 0 });
const invalid = () => new PublicError('订阅源 SLA 策略无效');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

export function validateSourceSlaPolicy(input?: unknown): SourceSlaPolicy {
  if (input === undefined) return defaultPolicy();
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const value = input as Record<string, unknown>;
  if ((Object.keys(value).length !== 4 && Object.keys(value).length !== 5) ||
      !['version', 'staleAfterMs', 'minimumAttempts', 'maximumFailureRate'].every(key => Object.hasOwn(value, key)) ||
      value.version !== 1 || !Number.isSafeInteger(value.staleAfterMs) || Number(value.staleAfterMs) < SOURCE_SLA_LIMITS.minStaleAfterMs ||
      Number(value.staleAfterMs) > SOURCE_SLA_LIMITS.maxStaleAfterMs || !Number.isSafeInteger(value.minimumAttempts) ||
      Number(value.minimumAttempts) < 1 || Number(value.minimumAttempts) > SOURCE_SLA_LIMITS.maxMinimumAttempts ||
      typeof value.maximumFailureRate !== 'number' || !Number.isFinite(value.maximumFailureRate) ||
      value.maximumFailureRate < 0 || value.maximumFailureRate > SOURCE_SLA_LIMITS.maxFailureRate ||
      Object.keys(value).length === 5 && !Object.hasOwn(value, 'sourceOverrides')) throw invalid();
  const sourceOverrides: Record<string, Partial<SourceSlaThresholds>> = {};
  if (Object.hasOwn(value, 'sourceOverrides')) {
    const overrides = value.sourceOverrides;
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
        Object.keys(overrides).length > SOURCE_SLA_LIMITS.sources) throw invalid();
    for (const sourceId of Object.keys(overrides).sort()) {
      const inputOverride = (overrides as Record<string, unknown>)[sourceId];
      if (!validId(sourceId) || !inputOverride || typeof inputOverride !== 'object' || Array.isArray(inputOverride)) throw invalid();
      const override = inputOverride as Record<string, unknown>;
      const keys = Object.keys(override);
      if (!keys.length || keys.some(key => !['staleAfterMs', 'minimumAttempts', 'maximumFailureRate'].includes(key))) throw invalid();
      const normalized: Partial<SourceSlaThresholds> = {};
      if (Object.hasOwn(override, 'staleAfterMs')) {
        if (!Number.isSafeInteger(override.staleAfterMs) || Number(override.staleAfterMs) < SOURCE_SLA_LIMITS.minStaleAfterMs ||
            Number(override.staleAfterMs) > SOURCE_SLA_LIMITS.maxStaleAfterMs) throw invalid();
        normalized.staleAfterMs = override.staleAfterMs as number;
      }
      if (Object.hasOwn(override, 'minimumAttempts')) {
        if (!Number.isSafeInteger(override.minimumAttempts) || Number(override.minimumAttempts) < 1 ||
            Number(override.minimumAttempts) > SOURCE_SLA_LIMITS.maxMinimumAttempts) throw invalid();
        normalized.minimumAttempts = override.minimumAttempts as number;
      }
      if (Object.hasOwn(override, 'maximumFailureRate')) {
        if (typeof override.maximumFailureRate !== 'number' || !Number.isFinite(override.maximumFailureRate) ||
            override.maximumFailureRate < 0 || override.maximumFailureRate > SOURCE_SLA_LIMITS.maxFailureRate) throw invalid();
        normalized.maximumFailureRate = override.maximumFailureRate;
      }
      Object.defineProperty(sourceOverrides, sourceId, { value: normalized, enumerable: true, configurable: true, writable: true });
    }
  }
  return { version: 1, staleAfterMs: value.staleAfterMs as number,
    minimumAttempts: value.minimumAttempts as number, maximumFailureRate: value.maximumFailureRate,
    ...(Object.hasOwn(value, 'sourceOverrides') ? { sourceOverrides } : {}) };
}

function policyForSource(policy: SourceSlaPolicy, id: string): SourceSlaThresholds {
  const override = policy.sourceOverrides?.[id];
  return { staleAfterMs: override?.staleAfterMs ?? policy.staleAfterMs,
    minimumAttempts: override?.minimumAttempts ?? policy.minimumAttempts,
    maximumFailureRate: override?.maximumFailureRate ?? policy.maximumFailureRate };
}

function cleanObservation(input: unknown, id: string): SourceSyncObservation {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return normalizeSyncObservations({ sources: { [id]: value } }).sources[id] || {
    attempts: 0, successes: 0, lastHashHit: 0, lastSyncAt: null, lastAttemptAt: null,
    lastHashHitAt: null, observedSince: null, lastError: null,
  };
}

export function compareSourceSla(rows: SourceSlaInput[], candidatePolicy: SourceSlaPolicy, nowMs = Date.now()) {
  const baseline = evaluateSourceSla(rows, undefined, nowMs);
  const candidate = evaluateSourceSla(rows, candidatePolicy, nowMs);
  const state = (source: typeof baseline.sources[number]) => ({ status: source.status, unknownReason: source.unknownReason,
    findingCodes: source.findings.map(finding => finding.code) });
  const changes = baseline.sources.flatMap((source, index) => {
    const before = state(source), after = state(candidate.sources[index]);
    const changed = (status: typeof before.status, unknownReason: string | null, codes: typeof before.findingCodes) =>
      status !== before.status || unknownReason !== before.unknownReason ||
      codes.length !== before.findingCodes.length || codes.some(code => !before.findingCodes.includes(code));
    if (!changed(after.status, after.unknownReason, after.findingCodes)) return [];
    const introducedFindings = after.findingCodes.filter(code => !before.findingCodes.includes(code));
    const clearedFindings = before.findingCodes.filter(code => !after.findingCodes.includes(code));
    const baselineSourcePolicy = policyForSource(baseline.policy, source.sourceId);
    const candidateSourcePolicy = policyForSource(candidate.policy, source.sourceId);
    const changedDimensions = (['staleAfterMs', 'minimumAttempts', 'maximumFailureRate'] as const)
      .filter(key => baselineSourcePolicy[key] !== candidateSourcePolicy[key]);
    const relevantDimensions = changedDimensions.filter(key => {
      const isolated = evaluateSlaState(source.enabled, source.attempts, source.successes, source.lastSuccessAt, nowMs,
        { ...baselineSourcePolicy, [key]: candidateSourcePolicy[key] });
      return changed(isolated.status, isolated.unknownReason, isolated.findings);
    });
    return [{ sourceId: source.sourceId, before, after,
      introducedFindings, clearedFindings, relevantPolicyDimensions: relevantDimensions }];
  });
  const totals = ({ policy, summary }: typeof baseline) => ({ policy, withinSla: summary.withinSla,
    breached: summary.breached, unknown: summary.unknown });
  return { version: 1, dryRun: true, generatedAt: nowMs, sourceCount: rows.length, enabledSources: baseline.summary.enabledSources,
    baseline: totals(baseline), candidate: totals(candidate), changes };
}

function firstMatchingCount(lower: number, upper: number, matches: (count: number) => boolean) {
  if (lower > upper || !matches(upper)) return null;
  if (matches(lower)) return lower;
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    if (matches(middle)) upper = middle;
    else lower = middle + 1;
  }
  return lower;
}

function failureHeadroom(attempts: number, failures: number, maximumFailureRate: number) {
  if (!attempts) return null;
  const firstExcess = firstMatchingCount(1, attempts, count => count / attempts > maximumFailureRate);
  return (firstExcess === null ? attempts : firstExcess - 1) - failures;
}

function recoveryEstimate(enabled: boolean, withinSla: boolean, attempts: number, failures: number, policy: SourceSlaThresholds) {
  if (!enabled) return { consecutiveSuccessesToMeetSla: null, recoveryUnavailableReason: 'disabled' } as const;
  if (withinSla) return { consecutiveSuccessesToMeetSla: 0, recoveryUnavailableReason: null } as const;
  if (failures && policy.maximumFailureRate === 0) {
    return { consecutiveSuccessesToMeetSla: null, recoveryUnavailableReason: 'zero_failure_tolerance' } as const;
  }
  const minimum = Math.max(1, policy.minimumAttempts - attempts);
  const consecutiveSuccessesToMeetSla = firstMatchingCount(minimum, Number.MAX_SAFE_INTEGER - attempts,
    extra => failures / (attempts + extra) <= policy.maximumFailureRate);
  return { consecutiveSuccessesToMeetSla, recoveryUnavailableReason: consecutiveSuccessesToMeetSla === null ? 'counter_limit' : null } as const;
}

function failureProjection(enabled: boolean, attempts: number, failures: number, policy: SourceSlaThresholds) {
  if (!enabled) return { consecutiveFailuresToBreach: null, failureProjectionUnavailableReason: 'disabled' } as const;
  if (policy.maximumFailureRate === 1) {
    return { consecutiveFailuresToBreach: null, failureProjectionUnavailableReason: 'no_finite_breach' } as const;
  }
  const minimum = Math.max(0, policy.minimumAttempts - attempts);
  const consecutiveFailuresToBreach = firstMatchingCount(minimum, Number.MAX_SAFE_INTEGER - attempts,
    extra => (failures + extra) / (attempts + extra) > policy.maximumFailureRate);
  return { consecutiveFailuresToBreach,
    failureProjectionUnavailableReason: consecutiveFailuresToBreach === null ? 'counter_limit' : null } as const;
}

function evaluateSlaState(enabled: boolean, attempts: number, successes: number, lastSuccessAt: number | null,
  nowMs: number, policy: SourceSlaThresholds) {
  const failures = attempts - successes;
  const failureRate = attempts ? failures / attempts : null;
  const findings: Array<'SLA_SYNC_FAILURE_RATE_EXCEEDED' | 'SLA_SYNC_SUCCESS_STALE'> = [];
  if (enabled && attempts >= policy.minimumAttempts && failureRate !== null && failureRate > policy.maximumFailureRate) {
    findings.push('SLA_SYNC_FAILURE_RATE_EXCEEDED');
  }
  if (enabled && successes > 0 && lastSuccessAt !== null && nowMs - lastSuccessAt > policy.staleAfterMs) {
    findings.push('SLA_SYNC_SUCCESS_STALE');
  }
  const unknownReason = findings.length ? null : !enabled ? 'disabled'
    : attempts < policy.minimumAttempts ? 'insufficient_attempts'
      : successes > 0 && lastSuccessAt === null ? 'missing_success_timestamp' : null;
  return { findings, unknownReason, status: findings.length ? 'breached' as const
    : unknownReason !== null ? 'unknown' as const : 'within_sla' as const };
}

function nextAttemptProjection(enabled: boolean, attempts: number, successes: number, lastSuccessAt: number | null,
  nowMs: number, policy: SourceSlaThresholds) {
  if (!enabled) return { nextAttemptProjection: null, nextAttemptProjectionUnavailableReason: 'disabled' } as const;
  if (attempts >= Number.MAX_SAFE_INTEGER) {
    return { nextAttemptProjection: null, nextAttemptProjectionUnavailableReason: 'counter_limit' } as const;
  }
  const projected = (successCount: number, projectedLastSuccessAt: number | null) => {
    const state = evaluateSlaState(enabled, attempts + 1, successCount, projectedLastSuccessAt, nowMs, policy);
    return { status: state.status, findingCodes: state.findings };
  };
  return { nextAttemptProjection: {
    success: projected(successes + 1, nowMs),
    failure: projected(successes, lastSuccessAt),
  }, nextAttemptProjectionUnavailableReason: null } as const;
}

function recommendSourceAction(enabled: boolean, status: 'within_sla' | 'breached' | 'unknown',
  unknownReason: 'disabled' | 'insufficient_attempts' | 'missing_success_timestamp' | null,
  findings: Array<'SLA_SYNC_FAILURE_RATE_EXCEEDED' | 'SLA_SYNC_SUCCESS_STALE'>,
  consecutiveSuccessesToMeetSla: number | null) {
  if (!enabled) return { code: 'review_sync_configuration' as const, consecutiveSuccessesToRecover: null };
  if (unknownReason === 'insufficient_attempts') return { code: 'collect_minimum_attempts' as const, consecutiveSuccessesToRecover: null };
  if (unknownReason === 'missing_success_timestamp') return { code: 'verify_success_observation' as const, consecutiveSuccessesToRecover: null };
  const stale = findings.includes('SLA_SYNC_SUCCESS_STALE');
  const failureRate = findings.includes('SLA_SYNC_FAILURE_RATE_EXCEEDED');
  if (stale && failureRate) return { code: 'sync_and_review_failures' as const,
    consecutiveSuccessesToRecover: consecutiveSuccessesToMeetSla };
  if (stale) return { code: 'sync_stale_source' as const,
    consecutiveSuccessesToRecover: consecutiveSuccessesToMeetSla };
  if (failureRate) return { code: consecutiveSuccessesToMeetSla === null
    ? 'review_failure_tolerance' as const : 'continue_successful_syncs' as const,
    consecutiveSuccessesToRecover: consecutiveSuccessesToMeetSla };
  return { code: status === 'within_sla' ? 'continue_monitoring' as const : 'verify_observations' as const,
    consecutiveSuccessesToRecover: null };
}

export function evaluateSourceSla(rows: SourceSlaInput[], policyInput?: unknown, nowMs = Date.now()) {
  const policy = validateSourceSlaPolicy(policyInput);
  if (!Array.isArray(rows) || rows.length > SOURCE_SLA_LIMITS.sources || !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      nowMs > MAX_TIMESTAMP) throw new PublicError('订阅源 SLA 查询范围无效');
  const unknownReasons = { disabled: 0, insufficient_attempts: 0, missing_success_timestamp: 0 };
  const seen = new Set<string>();
  const sources = rows.map(row => {
    if (!row || typeof row !== 'object' || !validId(row.id) || seen.has(row.id) ||
        row.enabled !== undefined && typeof row.enabled !== 'boolean') throw new PublicError('订阅源 SLA 来源标识无效');
    seen.add(row.id);
    const observation = cleanObservation(row.observation, row.id);
    const effectivePolicy = policyForSource(policy, row.id);
    const attempts = observation.attempts, successes = observation.successes, failures = attempts - successes;
    const failureRate = attempts ? failures / attempts : null;
    const hashHitPercent = successes ? Math.round(observation.lastHashHit * 1000 / successes) / 10 : null;
    const failureRateMarginPercentagePoints = failureRate === null ? null
      : Math.round((effectivePolicy.maximumFailureRate - failureRate) * 1000) / 10;
    const failureCountHeadroom = failureHeadroom(attempts, failures, effectivePolicy.maximumFailureRate);
    const lastSuccessAt = typeof observation.lastSyncAt === 'number' && observation.lastSyncAt <= nowMs ? observation.lastSyncAt : null;
    const successAgeMs = lastSuccessAt === null ? null : Math.max(0, nowMs - lastSuccessAt);
    const lastAttemptAt = typeof observation.lastAttemptAt === 'number' && observation.lastAttemptAt <= nowMs
      ? observation.lastAttemptAt : null;
    const lastHashHitAt = typeof observation.lastHashHitAt === 'number' && observation.lastHashHitAt <= nowMs
      ? observation.lastHashHitAt : null;
    const observedSince = typeof observation.observedSince === 'number' && observation.observedSince <= nowMs
      ? observation.observedSince : null;
    const observationWindowMs = observedSince === null ? null : Math.max(0, nowMs - observedSince);
    const lastHashHitAgeMs = lastHashHitAt === null ? null : Math.max(0, nowMs - lastHashHitAt);
    const lastError = observation.lastError && observation.lastError.at <= nowMs ? observation.lastError : null;
    const latestAttempt = lastAttemptAt === null ? { at: null, ageMs: null, outcome: 'unknown' as const, errorCode: null }
      : lastSuccessAt === lastAttemptAt ? { at: lastAttemptAt, outcome: 'success' as const, errorCode: null }
        : lastError?.at === lastAttemptAt ? { at: lastAttemptAt, outcome: 'failure' as const, errorCode: lastError.code }
          : { at: lastAttemptAt, outcome: 'unknown' as const, errorCode: null };
    if (latestAttempt.at !== null) Object.assign(latestAttempt, { ageMs: Math.max(0, nowMs - latestAttempt.at) });
    const dataQuality = observation.successes > 0 && lastSuccessAt === null ? 'missing_success_timestamp' : 'complete';
    const staleMs = lastSuccessAt === null ? null : Math.max(0, nowMs - lastSuccessAt);
    const staleInMs = staleMs === null ? null : Math.max(0, effectivePolicy.staleAfterMs - staleMs);
    const staleOverdueMs = staleMs === null ? null : Math.max(0, staleMs - effectivePolicy.staleAfterMs);
    const staleThresholdAt = lastSuccessAt === null ? null : lastSuccessAt + effectivePolicy.staleAfterMs;
    const enabled = row.enabled === true;
    const state = evaluateSlaState(enabled, attempts, successes, lastSuccessAt, nowMs, effectivePolicy);
    const findings = state.findings.map(code => ({ code, severity: 'breach' as const }));
    const unknownReason = state.unknownReason as keyof typeof unknownReasons | null;
    const status = state.status;
    const recovery = recoveryEstimate(enabled, status === 'within_sla', attempts, failures, effectivePolicy);
    return { sourceId: row.id, enabled, status, unknownReason,
      ...recovery,
      recommendedAction: recommendSourceAction(enabled, status, unknownReason, state.findings,
        recovery.consecutiveSuccessesToMeetSla),
      ...failureProjection(enabled, attempts, failures, effectivePolicy),
      ...nextAttemptProjection(enabled, attempts, successes, lastSuccessAt, nowMs, effectivePolicy),
      attempts, successes, failures, failureRate, hashHitPercent,
      failureRateMarginPercentagePoints,
      failureCountHeadroom,
      attemptsBelowMinimum: Math.max(0, effectivePolicy.minimumAttempts - attempts), latestAttempt, observationWindowMs,
      lastSuccessAt, successAgeMs, staleMs, staleInMs, staleOverdueMs, staleThresholdAt, lastHashHitAgeMs, dataQuality, findings };
  }).sort((left, right) => left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0);
  if (policy.sourceOverrides && Object.keys(policy.sourceOverrides).some(sourceId => !seen.has(sourceId))) {
    throw new PublicError('订阅源 SLA 策略引用了未知来源');
  }
  const staleHorizon = Math.min(nowMs + 86_400_000, MAX_TIMESTAMP);
  const firstStaleHorizon = Math.min(nowMs + 86_400_001, MAX_TIMESTAMP);
  const recovery = { oneSuccess: 0, multipleSuccesses: 0, zeroFailureTolerance: 0, counterLimit: 0 };
  const nextAttempt = { successWouldMeetSla: 0, failureWouldBreach: 0, counterLimit: 0 };
  const nextAttemptProjections = {
    success: { projectedSources: 0, unavailable: { disabled: 0, counterLimit: 0 },
      byStatus: { within_sla: 0, breached: 0, unknown: 0 },
      byFinding: emptyFindingCounts() },
    failure: { projectedSources: 0, unavailable: { disabled: 0, counterLimit: 0 },
      byStatus: { within_sla: 0, breached: 0, unknown: 0 },
      byFinding: emptyFindingCounts() },
  };
  const nextAttemptFindingChanges = {
    success: { introduced: emptyFindingCounts(), cleared: emptyFindingCounts() },
    failure: { introduced: emptyFindingCounts(), cleared: emptyFindingCounts() },
  };
  const withinSlaRisk = { oneFailureOnly: 0, staleWithin24HoursOnly: 0, both: 0, neither: 0 };
  const withinSlaFailureBreachDistance = { oneFailure: 0, twoFailures: 0, threeOrMoreFailures: 0,
    noFiniteBreach: 0, counterLimit: 0 };
  let nextStaleThresholdAt: number | null = null;
  const withinSlaRecoveryWindow = { failureOnly: 0, staleOnly: 0, both: 0, neither: 0 };
  let recoveryWindowEligibleSources = 0, firstRecoveryWindowStaleAt: number | null = null;
  for (const source of sources) {
    if (source.unknownReason !== null) unknownReasons[source.unknownReason]++;
    if (source.consecutiveSuccessesToMeetSla === 1) recovery.oneSuccess++;
    else if (source.consecutiveSuccessesToMeetSla !== null && source.consecutiveSuccessesToMeetSla > 1) recovery.multipleSuccesses++;
    else if (source.recoveryUnavailableReason === 'zero_failure_tolerance') recovery.zeroFailureTolerance++;
    else if (source.recoveryUnavailableReason === 'counter_limit') recovery.counterLimit++;
    if (source.nextAttemptProjectionUnavailableReason === 'counter_limit') nextAttempt.counterLimit++;
    else if (source.nextAttemptProjection !== null) {
      if (source.nextAttemptProjection.success.status === 'within_sla' && source.status !== 'within_sla') nextAttempt.successWouldMeetSla++;
      if (source.nextAttemptProjection.failure.status === 'breached' && source.status !== 'breached') nextAttempt.failureWouldBreach++;
    }
    for (const scenario of ['success', 'failure'] as const) {
      const projection = source.nextAttemptProjection?.[scenario];
      if (projection === undefined) {
        nextAttemptProjections[scenario].unavailable[source.nextAttemptProjectionUnavailableReason === 'disabled' ? 'disabled' : 'counterLimit']++;
      } else {
        const summary = nextAttemptProjections[scenario];
        summary.projectedSources++;
        summary.byStatus[projection.status]++;
        const changes = nextAttemptFindingChanges[scenario];
        for (const code of projection.findingCodes) {
          summary.byFinding[code]++;
          if (!source.findings.some(finding => finding.code === code)) changes.introduced[code]++;
        }
        for (const { code } of source.findings) {
          if (!projection.findingCodes.includes(code)) changes.cleared[code]++;
        }
      }
    }
    if (source.status !== 'within_sla') continue;
    if (source.consecutiveFailuresToBreach === 1) withinSlaFailureBreachDistance.oneFailure++;
    else if (source.consecutiveFailuresToBreach === 2) withinSlaFailureBreachDistance.twoFailures++;
    else if (source.consecutiveFailuresToBreach !== null) withinSlaFailureBreachDistance.threeOrMoreFailures++;
    else if (source.failureProjectionUnavailableReason === 'no_finite_breach') withinSlaFailureBreachDistance.noFiniteBreach++;
    else withinSlaFailureBreachDistance.counterLimit++;
    const oneFailure = source.consecutiveFailuresToBreach === 1;
    const threshold = source.staleThresholdAt;
    if (source.successes > 0 && threshold !== null && threshold < staleHorizon) {
      withinSlaRisk[oneFailure ? 'both' : 'staleWithin24HoursOnly']++;
      if (nextStaleThresholdAt === null || threshold < nextStaleThresholdAt) nextStaleThresholdAt = threshold;
    } else {
      withinSlaRisk[oneFailure ? 'oneFailureOnly' : 'neither']++;
    }
    if (source.successes > 0 && source.lastSuccessAt !== null) {
      const firstStaleAt = source.lastSuccessAt + policyForSource(policy, source.sourceId).staleAfterMs + 1;
      if (Number.isSafeInteger(firstStaleAt) && firstStaleAt <= MAX_TIMESTAMP) {
        recoveryWindowEligibleSources++;
        const staleWithinWindow = firstStaleAt > nowMs && firstStaleAt <= firstStaleHorizon;
        const failureWithinWindow = source.consecutiveFailuresToBreach === 1;
        withinSlaRecoveryWindow[failureWithinWindow ? staleWithinWindow ? 'both' : 'failureOnly'
          : staleWithinWindow ? 'staleOnly' : 'neither']++;
        if (staleWithinWindow && (firstRecoveryWindowStaleAt === null || firstStaleAt < firstRecoveryWindowStaleAt)) {
          firstRecoveryWindowStaleAt = firstStaleAt;
        }
      }
    }
  }
  const latestAttemptOutcomesByStatus = {
    within_sla: { success: 0, failure: 0, unknown: 0 },
    breached: { success: 0, failure: 0, unknown: 0 },
    unknown: { success: 0, failure: 0, unknown: 0 },
  };
  for (const source of sources) latestAttemptOutcomesByStatus[source.status][source.latestAttempt.outcome]++;
  return { version: 1, scope: 'bounded_cumulative_source_sync_observations', generatedAt: nowMs,
    policy, limitations: { observationWindow: 'since_first_retained_observation', disabledSources: 'unknown',
      noObservationHistory: true, action: 'report_only' }, sources,
    summary: { sourceCount: sources.length, enabledSources: sources.filter(row => row.enabled).length, recovery, nextAttempt,
      nextAttemptProjections, nextAttemptFindingChanges,
      withinSla: sources.filter(row => row.status === 'within_sla').length,
      withinSlaRisk, withinSlaOneFailureFromBreach: withinSlaRisk.oneFailureOnly + withinSlaRisk.both,
      withinSlaFailureBreachDistance,
      withinSlaRecoveryWindow, recoveryWindowEligibleSources,
      firstStaleAt: firstRecoveryWindowStaleAt,
      firstStaleInMs: firstRecoveryWindowStaleAt === null ? null : firstRecoveryWindowStaleAt - nowMs,
      latestAttemptOutcomesByStatus,
      breached: sources.filter(row => row.status === 'breached').length,
      unknown: sources.filter(row => row.status === 'unknown').length, unknownReasons,
      staleWithin24Hours: withinSlaRisk.staleWithin24HoursOnly + withinSlaRisk.both, nextStaleThresholdAt,
      staleSuccesses: sources.filter(row => row.findings.some(finding => finding.code === 'SLA_SYNC_SUCCESS_STALE')).length,
      failureRateBreaches: sources.filter(row => row.findings.some(finding => finding.code === 'SLA_SYNC_FAILURE_RATE_EXCEEDED')).length,
      sourcesMissingSuccessTimestamp: sources.filter(row => row.dataQuality === 'missing_success_timestamp').length } };
}
