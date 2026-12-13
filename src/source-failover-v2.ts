import { normalizeSyncObservations, type SourceSyncObservation, type SyncObservationsState } from './sync-observations';
import { PublicError } from './util';

export const SOURCE_FAILOVER_LIMITS = Object.freeze({
  groups: 100, backupsPerGroup: 8, sourceIdLength: 128,
  minAttempts: 1, maxAttempts: 1000, minStaleSeconds: 60, maxStaleSeconds: 30 * 86_400,
  minCooldownSeconds: 60, maxCooldownSeconds: 86_400,
});

type SourceFailoverReason = 'PRIMARY_HEALTHY' | 'PRIMARY_UNKNOWN' | 'PRIMARY_QUOTA_LIMITED' |
  'PRIMARY_PARSE_FAILED' | 'PRIMARY_FETCH_FAILED' | 'PRIMARY_SYNC_FAILED' | 'PRIMARY_DEGRADED' | 'PRIMARY_STALE' |
  'BACKUP_NOT_ELIGIBLE' | 'FAILOVER_RECOMMENDED' | 'FAILOVER_COOLDOWN';
export type SourceFailoverStatus = 'disabled' | 'primary_healthy' | 'unknown' | 'held' | 'failover_recommended' | 'cooldown' | 'no_eligible_backup';

export interface SourceFailoverGroup {
  id: string;
  primarySourceId: string;
  backupSourceIds: string[];
}

export interface SourceFailoverPolicy {
  version: 1;
  enabled: boolean;
  backupSelection?: 'configured_order' | 'freshest_success' | 'lowest_failure_rate';
  groups: SourceFailoverGroup[];
  minAttempts: number;
  maxFailureRate: number;
  maxStaleSeconds: number;
  cooldownSeconds: number;
}

export interface SourceFailoverStateEntry {
  lastRecommendedSourceId: string | null;
  lastRecommendedAt: number | null;
}

export interface SourceFailoverState {
  version: 1;
  groups: Record<string, SourceFailoverStateEntry>;
}

export interface SourceFailoverDecision {
  groupId: string;
  primarySourceId: string;
  status: SourceFailoverStatus;
  reason: SourceFailoverReason;
  primaryReason: SourceFailoverReason;
  selectedSourceId: string | null;
  backupPriorityIndex: number | null;
  cooldownRemainingMs: number | null;
  eligibleBackupCount: number;
  eligibleBackupPercent: number | null;
  eligibleBackupAlternativesAfterSelection: number | null;
  cooldownEndProjection: { afterMs: number; selectedBackupFresh: boolean; eligibleAlternatives: number } | null;
  backupBlockerCounts: Record<SourceFailoverEligibilityReason, number>;
  primary: SourceFailoverHealth;
  backups: SourceFailoverHealth[];
  notification: boolean;
}

export interface SourceFailoverHealth {
  sourceId: string;
  attempts: number;
  attemptsBelowMinimum: number;
  successes: number;
  failureRate: number | null;
  failureRateMarginPercentagePoints: number | null;
  failureCountHeadroom: number | null;
  lastAttemptAt: number | null;
  attemptAgeMs: number | null;
  timestampOrder: 'consistent' | 'attempt_before_success' | 'unknown';
  lastSuccessAt: number | null;
  successAgeMs: number | null;
  successStaleAt: number | null;
  successStaleRemainingMs: number | null;
  successStaleOverdueMs: number | null;
  lastErrorAgeMs: number | null;
  eligible: boolean;
  consecutiveSuccessesToEligibility: number | null;
  eligibilityRecoveryUnavailableReason: 'failure_rate_zero' | 'counter_limit' | null;
  eligibilityReasons: SourceFailoverEligibilityReason[];
  activeError: 'parse_failed' | 'fetch_failed' | 'quota_limited' | 'sync_failed' | null;
}

export type SourceFailoverEligibilityReason = 'INSUFFICIENT_ATTEMPTS' | 'NO_SUCCESS' | 'FAILURE_RATE_EXCEEDED' |
  'SUCCESS_TIME_UNKNOWN' | 'SUCCESS_STALE' | 'ACTIVE_SYNC_ERROR';

export interface SourceFailoverPlan {
  version: 1;
  scope: 'advisory_source_failover_plan';
  generatedAt: number;
  automaticSwitching: false;
  decisions: SourceFailoverDecision[];
  selectionDependencies: Array<{ sourceId: string; selectedAsPrimary: number; selectedAsBackup: number; groupsWithoutAlternative: number }>;
  selectionLossScenarios: Array<{ unavailableSourceId: string; groupsWithoutAlternative: number;
    replacements: Array<{ sourceId: string; redirectedGroups: number; totalSelectedGroups: number; deepestBackupPriorityIndex: number }>;
    projectedSelectionCoverage: { unselectedGroups: number; singleSourceGroups: number; redundantGroups: number };
    worstAdditionalLoss: { sourceId: string; additionalUnselectedGroups: number; tiedSources: number } | null;
    projectedSelectionConcentration: SourceFailoverPlan['selectionConcentration'] }>;
  selectionConcentration: { selectedGroups: number; distinctSelectedSources: number; largestSourceSharePercent: number | null;
    herfindahlIndex: number | null };
  recoverySummary: { alreadyEligible: number; oneSuccess: number; multipleSuccesses: number;
    failureRateZero: number; counterLimit: number };
  state: SourceFailoverState;
}

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const sourceId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const finiteTimestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIMESTAMP;
const integerIn = (value: unknown, minimum: number, maximum: number): value is number => Number.isInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const invalid = (message = '来源故障转移配置无效') => new PublicError(message);

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

export function validateSourceFailoverPolicy(input: unknown): SourceFailoverPolicy {
  if (!record(input) || !exactKeys(input, ['version', 'enabled', 'groups', 'minAttempts', 'maxFailureRate', 'maxStaleSeconds', 'cooldownSeconds',
        ...(Object.hasOwn(input, 'backupSelection') ? ['backupSelection'] : [])]) ||
      input.version !== 1 || typeof input.enabled !== 'boolean' || !Array.isArray(input.groups) || input.groups.length > SOURCE_FAILOVER_LIMITS.groups ||
      input.backupSelection !== undefined && input.backupSelection !== 'configured_order' && input.backupSelection !== 'freshest_success' &&
        input.backupSelection !== 'lowest_failure_rate' ||
      !integerIn(input.minAttempts, SOURCE_FAILOVER_LIMITS.minAttempts, SOURCE_FAILOVER_LIMITS.maxAttempts) ||
      typeof input.maxFailureRate !== 'number' || !Number.isFinite(input.maxFailureRate) || input.maxFailureRate < 0 || input.maxFailureRate > 1 ||
      !integerIn(input.maxStaleSeconds, SOURCE_FAILOVER_LIMITS.minStaleSeconds, SOURCE_FAILOVER_LIMITS.maxStaleSeconds) ||
      !integerIn(input.cooldownSeconds, SOURCE_FAILOVER_LIMITS.minCooldownSeconds, SOURCE_FAILOVER_LIMITS.maxCooldownSeconds)) throw invalid();
  const enabled = input.enabled as boolean;
  const minAttempts = input.minAttempts as number;
  const maxFailureRate = input.maxFailureRate as number;
  const maxStaleSeconds = input.maxStaleSeconds as number;
  const cooldownSeconds = input.cooldownSeconds as number;
  const ids = new Set<string>();
  const groups = input.groups.map(value => {
    if (!record(value) || !exactKeys(value, ['id', 'primarySourceId', 'backupSourceIds']) || !sourceId(value.id) || ids.has(value.id) ||
        !sourceId(value.primarySourceId) || !Array.isArray(value.backupSourceIds) || value.backupSourceIds.length > SOURCE_FAILOVER_LIMITS.backupsPerGroup) throw invalid();
    const groupId = value.id as string, primarySourceId = value.primarySourceId as string;
    const backupSourceIds = value.backupSourceIds as unknown[];
    if (backupSourceIds.some(item => !sourceId(item) || item === primarySourceId) || new Set(backupSourceIds).size !== backupSourceIds.length) throw invalid();
    ids.add(groupId);
    return { id: groupId, primarySourceId, backupSourceIds: backupSourceIds as string[] };
  });
  return { version: 1, enabled, groups, minAttempts, maxFailureRate, maxStaleSeconds, cooldownSeconds,
    backupSelection: input.backupSelection === 'lowest_failure_rate' ? 'lowest_failure_rate'
      : input.backupSelection === 'freshest_success' ? 'freshest_success' : 'configured_order' };
}

function selectEligibleBackup(backups: SourceFailoverHealth[], selection: SourceFailoverPolicy['backupSelection'], excludedSourceId?: string) {
  return backups.filter(backup => backup.eligible && backup.sourceId !== excludedSourceId)
    .sort((first, second) => selection === 'freshest_success'
      ? (second.successStaleRemainingMs ?? -1) - (first.successStaleRemainingMs ?? -1) ||
        backups.indexOf(first) - backups.indexOf(second)
      : selection === 'lowest_failure_rate'
        ? (first.failureRate ?? Infinity) - (second.failureRate ?? Infinity) ||
          (second.successStaleRemainingMs ?? -1) - (first.successStaleRemainingMs ?? -1) ||
          backups.indexOf(first) - backups.indexOf(second)
        : backups.indexOf(first) - backups.indexOf(second))[0];
}

export function normalizeSourceFailoverState(input: unknown, nowMs = Date.now()): SourceFailoverState {
  const groups: Record<string, SourceFailoverStateEntry> = Object.create(null);
  if (!record(input) || input.version !== 1 || !record(input.groups) || !finiteTimestamp(nowMs)) return { version: 1, groups };
  for (const id of Object.keys(input.groups).sort().slice(0, SOURCE_FAILOVER_LIMITS.groups)) {
    if (!sourceId(id) || !record(input.groups[id])) continue;
    const entry = input.groups[id];
    if (!exactKeys(entry, ['lastRecommendedSourceId', 'lastRecommendedAt']) ||
        (entry.lastRecommendedSourceId === null) !== (entry.lastRecommendedAt === null) ||
        (entry.lastRecommendedSourceId !== null && !sourceId(entry.lastRecommendedSourceId)) ||
        (entry.lastRecommendedAt !== null && (!finiteTimestamp(entry.lastRecommendedAt) || entry.lastRecommendedAt > nowMs))) continue;
    Object.defineProperty(groups, id, { value: { lastRecommendedSourceId: entry.lastRecommendedSourceId, lastRecommendedAt: entry.lastRecommendedAt }, enumerable: true, writable: true, configurable: true });
  }
  return { version: 1, groups };
}

function sourceObservation(input: unknown): SyncObservationsState {
  if (record(input) && record(input.sources)) return normalizeSyncObservations(input);
  return normalizeSyncObservations({ sources: input });
}

function baseHealth(id: string, observation: SourceSyncObservation, nowMs: number, policy: SourceFailoverPolicy): SourceFailoverHealth {
  const attempts = observation.attempts, successes = observation.successes;
  const failureRate = attempts ? Math.max(0, attempts - successes) / attempts : null;
  const failureRateMarginPercentagePoints = failureRate === null ? null
    : Math.round((policy.maxFailureRate - failureRate) * 10_000) / 100;
  const failureCountHeadroom = attempts ? Math.floor(policy.maxFailureRate * attempts) - Math.max(0, attempts - successes) : null;
  const lastAttemptAt = finiteTimestamp(observation.lastAttemptAt) && observation.lastAttemptAt <= nowMs ? observation.lastAttemptAt : null;
  const attemptAgeMs = lastAttemptAt === null ? null : Math.max(0, nowMs - lastAttemptAt);
  const lastSuccessAt = finiteTimestamp(observation.lastSyncAt) && observation.lastSyncAt <= nowMs ? observation.lastSyncAt : null;
  const successAgeMs = lastSuccessAt === null ? null : Math.max(0, nowMs - lastSuccessAt);
  const successStaleAt = lastSuccessAt === null ? null : lastSuccessAt + policy.maxStaleSeconds * 1000;
  const successStaleRemainingMs = successAgeMs === null ? null : Math.max(0, policy.maxStaleSeconds * 1000 - successAgeMs);
  const successStaleOverdueMs = successAgeMs === null ? null : Math.max(0, successAgeMs - policy.maxStaleSeconds * 1000);
  const lastErrorAt = observation.lastError && finiteTimestamp(observation.lastError.at) && observation.lastError.at <= nowMs
    ? observation.lastError.at : null;
  const lastErrorAgeMs = lastErrorAt === null ? null : Math.max(0, nowMs - lastErrorAt);
  const timestampOrder = lastAttemptAt === null || lastSuccessAt === null ? 'unknown' :
    lastAttemptAt >= lastSuccessAt ? 'consistent' : 'attempt_before_success';
  const activeError = observation.lastError && (lastSuccessAt === null || observation.lastError.at > lastSuccessAt) ? observation.lastError.code : null;
  const eligibilityReasons: SourceFailoverEligibilityReason[] = [];
  if (attempts < policy.minAttempts) eligibilityReasons.push('INSUFFICIENT_ATTEMPTS');
  if (successes === 0) eligibilityReasons.push('NO_SUCCESS');
  if (failureRate !== null && failureRate > policy.maxFailureRate) eligibilityReasons.push('FAILURE_RATE_EXCEEDED');
  if (successes > 0 && lastSuccessAt === null) eligibilityReasons.push('SUCCESS_TIME_UNKNOWN');
  if (successAgeMs !== null && successAgeMs > policy.maxStaleSeconds * 1000) eligibilityReasons.push('SUCCESS_STALE');
  if (activeError !== null) eligibilityReasons.push('ACTIVE_SYNC_ERROR');
  return { sourceId: id, attempts, attemptsBelowMinimum: Math.max(0, policy.minAttempts - attempts), successes, failureRate,
    failureRateMarginPercentagePoints,
    failureCountHeadroom,
    lastAttemptAt, attemptAgeMs, timestampOrder, lastSuccessAt, successAgeMs, successStaleAt, successStaleRemainingMs,
    successStaleOverdueMs, lastErrorAgeMs,
    eligible: eligibilityReasons.length === 0, consecutiveSuccessesToEligibility: null,
    eligibilityRecoveryUnavailableReason: null, eligibilityReasons, activeError };
}

function health(id: string, observation: SourceSyncObservation, nowMs: number, policy: SourceFailoverPolicy): SourceFailoverHealth {
  const current = baseHealth(id, observation, nowMs, policy);
  if (current.eligible) return { ...current, consecutiveSuccessesToEligibility: 0 };
  if (policy.maxFailureRate === 0 && current.attempts > current.successes) {
    return { ...current, consecutiveSuccessesToEligibility: null, eligibilityRecoveryUnavailableReason: 'failure_rate_zero' };
  }
  const maximumAdditional = Number.MAX_SAFE_INTEGER - current.attempts;
  const reachesEligibility = (additional: number) => baseHealth(id, {
    ...observation,
    attempts: current.attempts + additional,
    successes: current.successes + additional,
    lastSyncAt: nowMs,
    lastAttemptAt: nowMs,
    lastError: null,
  }, nowMs, policy).eligible;
  if (maximumAdditional < 1 || !reachesEligibility(maximumAdditional)) {
    return { ...current, consecutiveSuccessesToEligibility: null, eligibilityRecoveryUnavailableReason: 'counter_limit' };
  }
  let lower = Math.max(1, current.attemptsBelowMinimum), upper = maximumAdditional;
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    if (reachesEligibility(middle)) upper = middle;
    else lower = middle + 1;
  }
  return { ...current, consecutiveSuccessesToEligibility: lower };
}

function primaryReason(primary: SourceFailoverHealth): SourceFailoverReason {
  if (primary.eligible) return 'PRIMARY_HEALTHY';
  if (primary.attempts < 1) return 'PRIMARY_UNKNOWN';
  if (primary.activeError === 'quota_limited') return 'PRIMARY_QUOTA_LIMITED';
  if (primary.activeError === 'parse_failed') return 'PRIMARY_PARSE_FAILED';
  if (primary.activeError === 'fetch_failed') return 'PRIMARY_FETCH_FAILED';
  if (primary.activeError === 'sync_failed') return 'PRIMARY_SYNC_FAILED';
  if (primary.attempts === 0 || primary.successes === 0) return 'PRIMARY_UNKNOWN';
  if (primary.failureRate !== null && primary.failureRate > 0) return 'PRIMARY_DEGRADED';
  return 'PRIMARY_STALE';
}

export function planSourceFailover(policyInput: unknown, observationsInput: unknown, stateInput: unknown = undefined, nowMs = Date.now()): SourceFailoverPlan {
  if (!finiteTimestamp(nowMs)) throw invalid('来源故障转移时间无效');
  const policy = validateSourceFailoverPolicy(policyInput);
  const state = normalizeSourceFailoverState(stateInput, nowMs);
  const observations = sourceObservation(observationsInput);
  const nextState = normalizeSourceFailoverState(state, nowMs);
  const decisions: SourceFailoverDecision[] = [];
  for (const group of policy.groups) {
    const primary = health(group.primarySourceId, observations.sources[group.primarySourceId] ?? {
      attempts: 0, successes: 0, lastHashHit: 0, lastSyncAt: null, lastAttemptAt: null, lastHashHitAt: null, observedSince: null, lastError: null,
    }, nowMs, policy);
    const backups = group.backupSourceIds.map(id => health(id, observations.sources[id] ?? {
      attempts: 0, successes: 0, lastHashHit: 0, lastSyncAt: null, lastAttemptAt: null, lastHashHitAt: null, observedSince: null, lastError: null,
    }, nowMs, policy));
    const backupBlockerCounts: Record<SourceFailoverEligibilityReason, number> = {
      INSUFFICIENT_ATTEMPTS: 0, NO_SUCCESS: 0, FAILURE_RATE_EXCEEDED: 0,
      SUCCESS_TIME_UNKNOWN: 0, SUCCESS_STALE: 0, ACTIVE_SYNC_ERROR: 0,
    };
    let eligibleBackupCount = 0;
    for (const backup of backups) {
      if (backup.eligible) eligibleBackupCount++;
      for (const blocker of backup.eligibilityReasons) backupBlockerCounts[blocker]++;
    }
    const eligibleBackupPercent = backups.length
      ? Math.round(eligibleBackupCount * 1000 / backups.length) / 10 : null;
    const previous = nextState.groups[group.id];
    let status: SourceFailoverStatus = 'unknown', reason: SourceFailoverReason = primaryReason(primary);
    let selectedSourceId: string | null = primary.eligible ? primary.sourceId : null;
    let backupPriorityIndex: number | null = null;
    let cooldownEndProjection: SourceFailoverDecision['cooldownEndProjection'] = null;
    let cooldownRemainingMs: number | null = null;
    let notification = false;
    if (!policy.enabled) { status = 'disabled'; reason = 'PRIMARY_UNKNOWN'; }
    else if (primary.eligible) status = 'primary_healthy';
    else if (reason === 'PRIMARY_UNKNOWN' || reason === 'PRIMARY_QUOTA_LIMITED' || reason === 'PRIMARY_PARSE_FAILED') status = 'held';
    else {
      const candidate = selectEligibleBackup(backups, policy.backupSelection);
      if (!candidate) { status = 'no_eligible_backup'; reason = 'BACKUP_NOT_ELIGIBLE'; }
      else {
        selectedSourceId = candidate.sourceId;
        backupPriorityIndex = group.backupSourceIds.indexOf(candidate.sourceId);
        const cooling = previous?.lastRecommendedSourceId === candidate.sourceId && previous.lastRecommendedAt !== null && nowMs - previous.lastRecommendedAt < policy.cooldownSeconds * 1000;
        if (cooling) {
          status = 'cooldown'; reason = 'FAILOVER_COOLDOWN';
          cooldownRemainingMs = Math.max(0, policy.cooldownSeconds * 1000 - (nowMs - previous.lastRecommendedAt!));
        }
        else {
          status = 'failover_recommended'; reason = 'FAILOVER_RECOMMENDED'; notification = true;
          Object.defineProperty(nextState.groups, group.id, { value: { lastRecommendedSourceId: candidate.sourceId, lastRecommendedAt: nowMs }, enumerable: true, writable: true, configurable: true });
        }
        const afterMs = cooldownRemainingMs ?? policy.cooldownSeconds * 1000;
        const staysFresh = (backup: SourceFailoverHealth) => backup.eligible &&
          backup.successStaleRemainingMs !== null && backup.successStaleRemainingMs >= afterMs;
        cooldownEndProjection = { afterMs, selectedBackupFresh: staysFresh(candidate),
          eligibleAlternatives: backups.filter(backup => backup !== candidate && staysFresh(backup)).length };
      }
    }
    decisions.push({ groupId: group.id, primarySourceId: group.primarySourceId, status, reason, primaryReason: primaryReason(primary),
      selectedSourceId, backupPriorityIndex, cooldownRemainingMs, eligibleBackupCount, eligibleBackupPercent,
      eligibleBackupAlternativesAfterSelection: backupPriorityIndex === null ? null : eligibleBackupCount - 1,
      cooldownEndProjection, backupBlockerCounts, primary, backups, notification });
  }
  const sourceHealth = new Map<string, SourceFailoverHealth>();
  const dependencies = new Map<string, SourceFailoverPlan['selectionDependencies'][number]>();
  const replacementCounts = new Map<string, Map<string, { groups: number; deepestBackupPriorityIndex: number }>>();
  const selectionOptions: Set<string>[] = [];
  for (const decision of decisions) {
    sourceHealth.set(decision.primary.sourceId, decision.primary);
    for (const backup of decision.backups) sourceHealth.set(backup.sourceId, backup);
    const selected = decision.selectedSourceId;
    if (decision.status === 'disabled' || selected === null) continue;
    selectionOptions.push(new Set([decision.primary, ...decision.backups]
      .filter(source => source.eligible).map(source => source.sourceId)));
    const entry = dependencies.get(selected) ?? { sourceId: selected, selectedAsPrimary: 0, selectedAsBackup: 0, groupsWithoutAlternative: 0 };
    if (decision.backupPriorityIndex === null) entry.selectedAsPrimary++;
    else entry.selectedAsBackup++;
    const replacement = selectEligibleBackup(decision.backups, policy.backupSelection, selected);
    if (!replacement) entry.groupsWithoutAlternative++;
    else {
      const counts = replacementCounts.get(selected) ?? new Map<string, { groups: number; deepestBackupPriorityIndex: number }>();
      const priorityIndex = decision.backups.indexOf(replacement);
      const prior = counts.get(replacement.sourceId);
      counts.set(replacement.sourceId, { groups: (prior?.groups ?? 0) + 1,
        deepestBackupPriorityIndex: Math.max(prior?.deepestBackupPriorityIndex ?? 0, priorityIndex) });
      replacementCounts.set(selected, counts);
    }
    dependencies.set(selected, entry);
  }
  const recovery = { alreadyEligible: 0, oneSuccess: 0, multipleSuccesses: 0, failureRateZero: 0, counterLimit: 0 };
  for (const item of sourceHealth.values()) {
    if (item.eligible) recovery.alreadyEligible++;
    else if (item.consecutiveSuccessesToEligibility === 1) recovery.oneSuccess++;
    else if (item.consecutiveSuccessesToEligibility !== null) recovery.multipleSuccesses++;
    else if (item.eligibilityRecoveryUnavailableReason === 'failure_rate_zero') recovery.failureRateZero++;
    else recovery.counterLimit++;
  }
  const selectionDependencies = [...dependencies.values()].sort((left, right) =>
    right.groupsWithoutAlternative - left.groupsWithoutAlternative ||
    (right.selectedAsPrimary + right.selectedAsBackup) - (left.selectedAsPrimary + left.selectedAsBackup) ||
    (left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0));
  const selectionCounts = new Map(selectionDependencies.map(entry =>
    [entry.sourceId, entry.selectedAsPrimary + entry.selectedAsBackup]));
  const summarizeConcentration = (counts: ReadonlyMap<string, number>) => {
    let selectedGroups = 0, largest = 0, sumOfSquares = 0;
    for (const count of counts.values()) {
      selectedGroups += count;
      largest = Math.max(largest, count);
      sumOfSquares += count * count;
    }
    return { selectedGroups, distinctSelectedSources: counts.size,
      largestSourceSharePercent: selectedGroups ? Math.round(largest * 1000 / selectedGroups) / 10 : null,
      herfindahlIndex: selectedGroups ? Math.round(sumOfSquares * 100_000 / (selectedGroups * selectedGroups)) / 10 : null };
  };
  const selectionLossScenarios = selectionDependencies.map(({ sourceId: unavailableSourceId, groupsWithoutAlternative }) => {
    const replacements = Array.from(replacementCounts.get(unavailableSourceId) ?? [], ([sourceId, replacement]) => {
      const { groups: redirectedGroups, deepestBackupPriorityIndex } = replacement;
      const current = dependencies.get(sourceId);
      const totalSelectedGroups = redirectedGroups + (current?.selectedAsPrimary ?? 0) + (current?.selectedAsBackup ?? 0);
      return { sourceId, redirectedGroups, totalSelectedGroups, deepestBackupPriorityIndex };
    }).sort((left, right) => right.redirectedGroups - left.redirectedGroups ||
      (left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0));
    const projectedCounts = new Map(selectionCounts);
    projectedCounts.delete(unavailableSourceId);
    for (const replacement of replacements) projectedCounts.set(replacement.sourceId, replacement.totalSelectedGroups);
    const projectedSelectionCoverage = { unselectedGroups: 0, singleSourceGroups: 0, redundantGroups: 0 };
    const soleSourceCounts = new Map<string, number>();
    for (const options of selectionOptions) {
      const remaining = options.size - (options.has(unavailableSourceId) ? 1 : 0);
      if (remaining === 0) projectedSelectionCoverage.unselectedGroups++;
      else if (remaining === 1) {
        projectedSelectionCoverage.singleSourceGroups++;
        for (const id of options) {
          if (id !== unavailableSourceId) soleSourceCounts.set(id, (soleSourceCounts.get(id) ?? 0) + 1);
        }
      } else projectedSelectionCoverage.redundantGroups++;
    }
    let worstAdditionalLoss: SourceFailoverPlan['selectionLossScenarios'][number]['worstAdditionalLoss'] = null;
    for (const [id, count] of soleSourceCounts) {
      if (!worstAdditionalLoss || count > worstAdditionalLoss.additionalUnselectedGroups) {
        worstAdditionalLoss = { sourceId: id, additionalUnselectedGroups: count, tiedSources: 1 };
      } else if (count === worstAdditionalLoss.additionalUnselectedGroups) {
        worstAdditionalLoss.tiedSources++;
        if (id < worstAdditionalLoss.sourceId) worstAdditionalLoss.sourceId = id;
      }
    }
    return { unavailableSourceId, groupsWithoutAlternative, replacements,
      projectedSelectionCoverage, worstAdditionalLoss,
      projectedSelectionConcentration: summarizeConcentration(projectedCounts) };
  });
  const selectionConcentration = summarizeConcentration(selectionCounts);
  return { version: 1, scope: 'advisory_source_failover_plan', generatedAt: nowMs, automaticSwitching: false,
    decisions, selectionDependencies, selectionLossScenarios, selectionConcentration, recoverySummary: recovery, state: nextState };
}
