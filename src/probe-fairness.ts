import type { HealthProbeCandidate } from './health-probe-scheduler';

const lanes = ['pinned', 'recovery', 'ordinary', 'isolated'] as const;
type Lane = typeof lanes[number];
type SourceQuota = { sourceId: string | null; due: number; selected: number; recoveryDeferred: number; weight: number; targetWeight: number };
type ProbePick = { sourceId: string | null; nodeId: string; lane: Lane };
type ProbeWeighting = 'adaptive_starvation' | 'equal_surplus';
interface WeightEffect {
  weighting: ProbeWeighting;
  appliedFairnessIndex: number | null;
  equalFairnessIndex: number | null;
  adaptiveShadowFairnessIndex: number | null;
  regressionRounds: number;
  rollbackRoundsRemaining: number;
  rollbackCooldownUntil: number;
  shadowRecoveryRounds: number;
  emergencyApprovedAt?: number;
}
interface SourcePlan {
  key: string;
  queues: HealthProbeCandidate[][];
  quota: SourceQuota;
  cursor: number;
}
interface WeightEvaluation {
  sourceTransitions: number;
  targetMovement: number;
  appliedMovement: number;
  waitingTransitions: number;
  waitingServed: number;
}
interface ProbeDecision {
  at: number;
  budget: number;
  recoveryLimit: number;
  sources: number;
  selected: number;
  quotas: SourceQuota[];
  picks: ProbePick[];
  evaluation?: WeightEvaluation;
  weightEffect?: WeightEffect;
}

interface ProbeSourceLedger extends SourceQuota {
  firstDeferredAt: number | null;
  lastSelectedAt: number | null;
  consecutiveDeferredRounds: number;
  serviceRounds: number;
  deferredNodes: number;
}

export interface ProbeFairness {
  lastSource: string;
  cursors: Record<string, number>;
  recent: ProbeDecision[];
  sourceLedger: ProbeSourceLedger[];
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const validKey = (value: unknown): value is string => value === '' || validId(value);
const validCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 5000;
const validLedgerCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;
const validTime = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
const HISTORY_LIMIT = 4;
const SOURCE_SAMPLE_LIMIT = 32;
const SOURCE_LEDGER_LIMIT = 257;
const NODE_SAMPLE_LIMIT = 16;
const REGRESSION_THRESHOLD_BPS = 1000;
const REGRESSION_ROUNDS = 2;
const ROLLBACK_ROUNDS = 3;
export const PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS = 30 * 60_000;
export const PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS = 2;
export const PROBE_STARVATION_ROUND_LIMIT = 3;
export const PROBE_STARVATION_AGE_MS = 24 * 60 * 60_000;
const MAX_WEIGHT = PROBE_STARVATION_ROUND_LIMIT + 1;
const validWeight = (weight: number) => Number.isInteger(weight) && weight >= 1 && weight <= MAX_WEIGHT;

function normalizeWeights(row: SourceQuota) {
  const weight = validWeight(row.weight) ? row.weight : 1;
  return { weight, targetWeight: validWeight(row.targetWeight) ? row.targetWeight : weight };
}

function schedulingWeights(previous: ProbeSourceLedger | undefined, nowMs: number) {
  if (!previous) return { targetWeight: 1, weight: 1 };
  const ageSteps = previous.firstDeferredAt === null ? 0 :
    Math.floor((nowMs - previous.firstDeferredAt) / (PROBE_STARVATION_AGE_MS / PROBE_STARVATION_ROUND_LIMIT));
  const targetWeight = Math.min(MAX_WEIGHT, 1 + Math.max(previous.consecutiveDeferredRounds, ageSteps));
  const expired = previous.selected > 0 && previous.lastSelectedAt !== null && nowMs - previous.lastSelectedAt >= PROBE_STARVATION_AGE_MS;
  if (expired || targetWeight >= previous.weight) return { targetWeight, weight: targetWeight };
  const hold = previous.weight === targetWeight + 1 && previous.targetWeight === previous.weight;
  return { targetWeight, weight: hold ? previous.weight : previous.weight - 1 };
}

function emptyEvaluation(): WeightEvaluation {
  return { sourceTransitions: 0, targetMovement: 0, appliedMovement: 0, waitingTransitions: 0, waitingServed: 0 };
}

function normalizeEvaluation(value: WeightEvaluation | undefined, sources: number) {
  if (!value) return;
  const { sourceTransitions, targetMovement, appliedMovement, waitingTransitions, waitingServed } = value;
  if (![sourceTransitions, targetMovement, appliedMovement, waitingTransitions, waitingServed].every(validCount) ||
      sourceTransitions > Math.min(sources, SOURCE_LEDGER_LIMIT) || waitingTransitions > sourceTransitions ||
      waitingServed > waitingTransitions || Math.max(targetMovement, appliedMovement) > sourceTransitions * (MAX_WEIGHT - 1)) return;
  return { sourceTransitions, targetMovement, appliedMovement, waitingTransitions, waitingServed };
}

function weightStability(recent: ProbeDecision[]) {
  const total = emptyEvaluation();
  for (const { evaluation } of recent) if (evaluation) {
    total.sourceTransitions += evaluation.sourceTransitions;
    total.targetMovement += evaluation.targetMovement;
    total.appliedMovement += evaluation.appliedMovement;
    total.waitingTransitions += evaluation.waitingTransitions;
    total.waitingServed += evaluation.waitingServed;
  }
  return { ...total, waitingServiceRate: total.waitingTransitions ?
    Math.round(total.waitingServed / total.waitingTransitions * 10_000) / 10_000 : null };
}

function serviceFairness(quotas: SourceQuota[]) {
  let total = 0, squares = 0, count = 0;
  for (const row of quotas) if (row.due > 0) {
    const rate = row.selected / row.due;
    total += rate;
    squares += rate * rate;
    count++;
  }
  return squares > 0 ? Math.round(total * total / (count * squares) * 10_000) / 10_000 : count ? 0 : null;
}

function regressed(applied: number | null, equal: number | null) {
  return applied !== null && equal !== null && Math.round((equal - applied) * 10_000) > REGRESSION_THRESHOLD_BPS;
}

function shadowQualifies(adaptive: number | null, equal: number | null) {
  return adaptive !== null && equal !== null && !regressed(adaptive, equal);
}

function emergencyEligible(effect: WeightEffect | undefined, decisionAt: number, nowMs: number) {
  return effect?.weighting === 'equal_surplus' && effect.emergencyApprovedAt === undefined &&
    effect.rollbackRoundsRemaining === 0 && effect.shadowRecoveryRounds === PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS &&
    validTime(nowMs) && decisionAt <= nowMs && nowMs < effect.rollbackCooldownUntil;
}

function normalizeWeightEffect(value: WeightEffect | undefined, decision: ProbeDecision, nowMs?: number): WeightEffect | undefined {
  if (!value) return;
  const { weighting, appliedFairnessIndex, equalFairnessIndex, regressionRounds, rollbackRoundsRemaining } = value;
  if (weighting !== 'adaptive_starvation' && weighting !== 'equal_surplus' ||
      !validCount(regressionRounds) || regressionRounds > REGRESSION_ROUNDS ||
      !validCount(rollbackRoundsRemaining) || rollbackRoundsRemaining > ROLLBACK_ROUNDS) return;
  for (const index of [appliedFairnessIndex, equalFairnessIndex]) {
    if (!decision.sources ? index !== null : index === null || !Number.isFinite(index) || index < 0 || index > 1 ||
        (!decision.selected && index !== 0)) return;
  }
  const cooldownDeadline = decision.at + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS;
  if (weighting === 'equal_surplus') {
    if (regressionRounds || appliedFairnessIndex !== equalFairnessIndex) return;
    const shadow = value.adaptiveShadowFairnessIndex;
    const adaptiveShadowFairnessIndex = decision.selected && shadow !== null && Number.isFinite(shadow) && shadow >= 0 && shadow <= 1 ? shadow : null;
    const validRecovery = validTime(value.rollbackCooldownUntil) && value.rollbackCooldownUntil > 0 &&
      value.rollbackCooldownUntil <= cooldownDeadline && validCount(value.shadowRecoveryRounds) &&
      value.shadowRecoveryRounds <= PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS;
    const rollbackCooldownUntil = validRecovery ? value.rollbackCooldownUntil : cooldownDeadline;
    const shadowRecoveryRounds = validRecovery && (!decision.selected || shadowQualifies(adaptiveShadowFairnessIndex, equalFairnessIndex))
      ? value.shadowRecoveryRounds : 0;
    const effect: WeightEffect = { weighting, appliedFairnessIndex, equalFairnessIndex, adaptiveShadowFairnessIndex,
      regressionRounds, rollbackRoundsRemaining, rollbackCooldownUntil, shadowRecoveryRounds };
    if (value.emergencyApprovedAt !== undefined && (nowMs === undefined || value.emergencyApprovedAt <= nowMs) &&
        emergencyEligible(effect, decision.at, value.emergencyApprovedAt)) {
      effect.emergencyApprovedAt = value.emergencyApprovedAt;
    }
    return effect;
  }
  const triggered = regressionRounds === REGRESSION_ROUNDS;
  if (Boolean(regressionRounds) !== regressed(appliedFairnessIndex, equalFairnessIndex) ||
      rollbackRoundsRemaining !== (triggered ? ROLLBACK_ROUNDS : 0)) return;
  return { weighting, appliedFairnessIndex, equalFairnessIndex, adaptiveShadowFairnessIndex: null,
    regressionRounds, rollbackRoundsRemaining, rollbackCooldownUntil: triggered ? cooldownDeadline : 0, shadowRecoveryRounds: 0 };
}

function nextWeighting(previous: WeightEffect | undefined, nowMs: number): ProbeWeighting {
  if (!previous) return 'adaptive_starvation';
  const approved = previous.emergencyApprovedAt !== undefined && previous.emergencyApprovedAt <= nowMs;
  if (previous.rollbackRoundsRemaining || previous.rollbackCooldownUntil > nowMs && !approved) return 'equal_surplus';
  return previous.weighting === 'equal_surplus' && previous.shadowRecoveryRounds < PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS
    ? 'equal_surplus' : 'adaptive_starvation';
}

export function authorizeProbeRecovery(input: unknown, expectedDecisionAt: number, expectedCooldownUntil: number,
  nowMs = Date.now()): ProbeFairness | null {
  const state = normalizeProbeFairness(input, nowMs);
  const latest = state.recent.at(-1);
  if (!latest?.weightEffect || latest.at !== expectedDecisionAt || latest.weightEffect.rollbackCooldownUntil !== expectedCooldownUntil ||
      !emergencyEligible(latest.weightEffect, latest.at, nowMs)) return null;
  latest.weightEffect.emergencyApprovedAt = nowMs;
  return state;
}

export function normalizeProbeFairness(input: unknown, nowMs?: number): ProbeFairness {
  const upperBound = nowMs !== undefined && validTime(nowMs) ? nowMs : null;
  const notFuture = (value: unknown) => validTime(value) && (upperBound === null || Number(value) <= upperBound);
  const raw = input as Partial<ProbeFairness> | undefined;
  const recent: ProbeDecision[] = [];
  if (Array.isArray(raw?.recent)) for (const item of raw.recent.slice(-HISTORY_LIMIT)) {
    if (!notFuture(item?.at) || ![item.budget, item.recoveryLimit, item.sources, item.selected].every(validCount) ||
        item.selected > item.budget || item.recoveryLimit > item.budget ||
        !Array.isArray(item.quotas) || !Array.isArray(item.picks)) continue;
    const quotaSources = new Set<string>();
    const quotas = item.quotas.slice(0, SOURCE_SAMPLE_LIMIT).filter(row => {
      if (!row || !(row.sourceId === null || validId(row.sourceId)) ||
          ![row.due, row.selected, row.recoveryDeferred].every(validCount) || row.selected > row.due ||
          row.recoveryDeferred > row.due) return false;
      const key = row.sourceId ?? '';
      if (quotaSources.has(key)) return false;
      quotaSources.add(key);
      return true;
    }).map(row => ({ sourceId: row.sourceId, due: row.due, selected: row.selected, recoveryDeferred: row.recoveryDeferred,
      ...normalizeWeights(row) }));
    const picks = item.picks.slice(0, NODE_SAMPLE_LIMIT).filter(row => row && (row.sourceId === null || validId(row.sourceId)) &&
      validId(row.nodeId) && lanes.includes(row.lane)).map(({ sourceId, nodeId, lane }) => ({ sourceId, nodeId, lane }));
    const evaluation = normalizeEvaluation(item.evaluation, item.sources);
    const weightEffect = normalizeWeightEffect(item.weightEffect, item, upperBound ?? undefined);
    recent.push({ at: item.at, budget: item.budget, selected: item.selected, sources: item.sources, recoveryLimit: item.recoveryLimit,
      quotas, picks, ...(evaluation ? { evaluation } : {}), ...(weightEffect ? { weightEffect } : {}) });
  }
  const cursors = Object.fromEntries(Object.entries(raw?.cursors ?? {}).filter(([key, value]) => validKey(key) &&
    Number.isInteger(value) && value >= 0 && value < lanes.length).slice(0, SOURCE_LEDGER_LIMIT));
  const sourceLedger: ProbeSourceLedger[] = [];
  const ledgerSources = new Set<string>();
  if (Array.isArray(raw?.sourceLedger)) for (const item of raw.sourceLedger.slice(0, SOURCE_LEDGER_LIMIT)) {
    if (!item || typeof item !== 'object' || !(item.sourceId === null || validId(item.sourceId)) ||
        item.firstDeferredAt !== null && !notFuture(item.firstDeferredAt) ||
        item.lastSelectedAt !== null && !notFuture(item.lastSelectedAt) ||
        ![item.consecutiveDeferredRounds, item.serviceRounds, item.deferredNodes].every(validLedgerCount) ||
        ![item.due, item.selected, item.recoveryDeferred ?? 0].every(validCount) || !item.due ||
        item.selected + (item.recoveryDeferred ?? 0) > item.due ||
        (item.firstDeferredAt !== null) !== (item.consecutiveDeferredRounds > 0) ||
        (item.selected === 0) !== (item.consecutiveDeferredRounds > 0)) continue;
    const key = item.sourceId ?? '';
    if (ledgerSources.has(key)) continue;
    ledgerSources.add(key);
    sourceLedger.push({ sourceId: item.sourceId, firstDeferredAt: item.firstDeferredAt,
      lastSelectedAt: item.lastSelectedAt, consecutiveDeferredRounds: item.consecutiveDeferredRounds,
      serviceRounds: item.serviceRounds, due: item.due, selected: item.selected, recoveryDeferred: item.recoveryDeferred ?? 0,
      deferredNodes: item.deferredNodes, ...normalizeWeights(item) });
  }
  return { lastSource: validKey(raw?.lastSource) ? raw.lastSource : '', cursors, recent, sourceLedger };
}

function laneIndex(node: HealthProbeCandidate) {
  if (node.disabled) return 1;
  if (node.failStreak >= 3 || node.status === 'dead') return 3;
  return node.pinned ? 0 : 2;
}

function rotate<Value>(values: Value[], offset: number): Value[] {
  if (values.length < 2) return values;
  const start = offset % values.length;
  return [...values.slice(start), ...values.slice(0, start)];
}

function pickProbes(plans: SourcePlan[], weighting: ProbeWeighting, budget: number, recoveryLimit: number, lastSource: string) {
  const sources = plans.map(source => ({ ...source, offsets: [0, 0, 0, 0],
    quota: { ...source.quota, weight: weighting === 'equal_surplus' ? 1 : source.quota.weight } }));
  const selected: HealthProbeCandidate[] = [], picks: ProbePick[] = [];
  let recoverySelected = 0;
  let active = sources;
  let pass = 1;
  while (active.length && selected.length < budget) {
    const pending: typeof sources = [];
    for (const source of active) {
      if (selected.length === budget) break;
      if (source.quota.weight < pass) {
        pending.push(source);
        continue;
      }
      for (let step = 0; step < lanes.length; step++) {
        const index = (source.cursor + step) % lanes.length;
        if (index === 1 && recoverySelected >= recoveryLimit) continue;
        const node = source.queues[index][source.offsets[index]];
        if (!node) continue;
        source.offsets[index]++;
        source.cursor = (index + 1) % lanes.length;
        source.quota.selected++;
        if (index === 1) { recoverySelected++; source.quota.recoveryDeferred--; }
        selected.push(node);
        lastSource = source.key;
        if (picks.length < NODE_SAMPLE_LIMIT) picks.push({ sourceId: source.key || null, nodeId: node.id, lane: lanes[index] });
        if (source.quota.selected < source.quota.due) pending.push(source);
        break;
      }
    }
    active = pending;
    pass = active.some(source => source.quota.weight > pass) ? pass + 1 : 1;
  }
  return { sources, selected, recoverySelected, picks, lastSource,
    fairnessIndex: serviceFairness(sources.map(source => source.quota)) };
}

export function allocateProbes(due: HealthProbeCandidate[], budget: number, nowMs: number, previous?: ProbeFairness) {
  const state = normalizeProbeFairness(previous, nowMs);
  const groups = new Map<string, HealthProbeCandidate[][]>();
  for (const node of due) {
    const key = validId(node.sourceId) ? node.sourceId : '';
    const queues = groups.get(key) ?? lanes.map(() => [] as HealthProbeCandidate[]);
    queues[laneIndex(node)].push(node);
    groups.set(key, queues);
  }
  const keys = [...groups.keys()].sort();
  const start = previous ? keys.findIndex(key => key > state.lastSource) : 0;
  const priorLedger = new Map(state.sourceLedger.map(row => [row.sourceId ?? '', row]));
  const plans = rotate(keys, Math.max(0, start)).map(key => {
    const queues = groups.get(key)!.map(queue => rotate(queue, Math.floor(nowMs / 60_000))
      .sort((left, right) => left.checkedAtMs - right.checkedAtMs));
    const prior = priorLedger.get(key);
    const quota: SourceQuota = { sourceId: key || null, due: queues.reduce((sum, queue) => sum + queue.length, 0),
      selected: 0, recoveryDeferred: queues[1].length, ...schedulingWeights(prior, nowMs) };
    return { key, queues, quota, waitingSince: prior?.firstDeferredAt ?? nowMs,
      cursor: Object.hasOwn(state.cursors, key) ? state.cursors[key] : 0 };
  }).sort((left, right) => right.quota.targetWeight - left.quota.targetWeight || left.waitingSince - right.waitingSince);
  const recoveryLimit = budget === 0 ? 0 : Math.max(1, Math.floor(budget / 10));
  const priorEffect = state.recent.at(-1)?.weightEffect;
  const weighting = nextWeighting(priorEffect, nowMs);
  const applied = pickProbes(plans, weighting, budget, recoveryLimit, state.lastSource);
  const { sources, selected, recoverySelected, picks, fairnessIndex: appliedFairnessIndex } = applied;
  const compare = weighting === 'adaptive_starvation' && sources.some(source => source.quota.selected > 1) &&
    plans.some(plan => plan.quota.weight !== plans[0].quota.weight);
  const equalFairnessIndex = compare ? pickProbes(plans, 'equal_surplus', budget, recoveryLimit, state.lastSource).fairnessIndex : appliedFairnessIndex;
  const regressionRounds = regressed(appliedFairnessIndex, equalFairnessIndex) ? (priorEffect?.regressionRounds ?? 0) + 1 : 0;
  const rollbackRoundsRemaining = regressionRounds === REGRESSION_ROUNDS ? ROLLBACK_ROUNDS :
    Math.max(0, (priorEffect?.rollbackRoundsRemaining ?? 0) - Number(selected.length > 0));
  const fallback = weighting === 'equal_surplus';
  const rollbackCooldownUntil = regressionRounds === REGRESSION_ROUNDS ? nowMs + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS :
    fallback ? priorEffect!.rollbackCooldownUntil : 0;
  const adaptiveShadowFairnessIndex = fallback && selected.length
    ? pickProbes(plans, 'adaptive_starvation', budget, recoveryLimit, state.lastSource).fairnessIndex : null;
  let shadowRecoveryRounds = fallback ? priorEffect!.shadowRecoveryRounds : 0;
  if (fallback && selected.length) {
    shadowRecoveryRounds = shadowQualifies(adaptiveShadowFairnessIndex, equalFairnessIndex)
      ? Math.min(PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS, shadowRecoveryRounds + 1) : 0;
  }
  const weightEffect = { weighting, appliedFairnessIndex, equalFairnessIndex, adaptiveShadowFairnessIndex,
    regressionRounds, rollbackRoundsRemaining, rollbackCooldownUntil, shadowRecoveryRounds };
  const lastSource = sources.length && sources.every(source => source.quota.selected) ? keys[Math.max(0, start)] : applied.lastSource;
  const cursors = Object.fromEntries(sources.map(source => [source.key, source.cursor]));
  const evaluation = emptyEvaluation();
  const sourceLedger = sources.slice(0, SOURCE_LEDGER_LIMIT).map(source => {
    const previousRow = priorLedger.get(source.key);
    const selectedCount = source.quota.selected;
    if (previousRow) {
      evaluation.sourceTransitions++;
      evaluation.targetMovement += Math.abs(source.quota.targetWeight - previousRow.targetWeight);
      evaluation.appliedMovement += Math.abs(source.quota.weight - previousRow.weight);
      if (!previousRow.selected) {
        evaluation.waitingTransitions++;
        if (selectedCount) evaluation.waitingServed++;
      }
    }
    const deferred = source.quota.due - selectedCount;
    const wasDeferred = selectedCount === 0;
    return { ...source.quota,
      firstDeferredAt: wasDeferred ? previousRow?.firstDeferredAt ?? nowMs : null,
      lastSelectedAt: selectedCount ? nowMs : previousRow?.lastSelectedAt ?? null,
      consecutiveDeferredRounds: wasDeferred ? Math.min(1_000_000, (previousRow?.consecutiveDeferredRounds ?? 0) + 1) : 0,
      serviceRounds: Math.min(1_000_000, (previousRow?.serviceRounds ?? 0) + Number(selectedCount > 0)),
      deferredNodes: Math.min(1_000_000, (previousRow?.deferredNodes ?? 0) + deferred) };
  });
  const decision: ProbeDecision = { at: nowMs, budget, recoveryLimit, sources: sources.length, selected: selected.length,
    quotas: sources.slice(0, SOURCE_SAMPLE_LIMIT).map(source => source.quota), picks, evaluation, weightEffect };
  const fairness = normalizeProbeFairness({ lastSource, cursors, recent: [...state.recent, decision], sourceLedger }, nowMs);
  return { selected, recoverySelected, fairness };
}

export function probeFairnessAudit(input: unknown, nowMs = Date.now()) {
  const state = normalizeProbeFairness(input, nowMs);
  const latest = state.recent.at(-1);
  const quotas = state.sourceLedger.length ? state.sourceLedger : latest?.quotas ?? [];
  const complete = quotas.length === (latest?.sources ?? 0);
  const waiting = state.sourceLedger.filter(row => row.consecutiveDeferredRounds > 0 && row.firstDeferredAt !== null)
    .map(row => ({ sourceId: row.sourceId, due: row.due, selected: row.selected, deferredNodes: row.deferredNodes,
      consecutiveDeferredRounds: row.consecutiveDeferredRounds, firstDeferredAt: row.firstDeferredAt,
      waitMs: Math.max(0, nowMs - row.firstDeferredAt!) }));
  const alerts = waiting.filter(row => row.consecutiveDeferredRounds >= PROBE_STARVATION_ROUND_LIMIT ||
    row.waitMs >= PROBE_STARVATION_AGE_MS).map(row => ({ code: 'PROBE_SOURCE_STARVATION', sourceId: row.sourceId,
    reason: row.consecutiveDeferredRounds >= PROBE_STARVATION_ROUND_LIMIT ? 'deferred_round_limit' : 'wait_age_limit',
    consecutiveDeferredRounds: row.consecutiveDeferredRounds, waitMs: row.waitMs, due: row.due }));
  const dueTotal = quotas.reduce((sum, row) => sum + row.due, 0);
  const effect = latest?.weightEffect;
  return { version: 1, generatedAt: nowMs, strategy: 'source_round_robin', weighting: effect?.weighting ?? 'adaptive_starvation',
    weightRollback: { latest: effect ?? null, decisionAt: latest?.at ?? null,
      emergencyEligible: !!latest && emergencyEligible(effect, latest.at, nowMs),
      nextWeighting: nextWeighting(effect, nowMs), regressionThresholdBps: REGRESSION_THRESHOLD_BPS,
      triggerRounds: REGRESSION_ROUNDS, fallbackRounds: ROLLBACK_ROUNDS, cooldownMs: PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS,
      requiredShadowRounds: PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS },
    weightStability: weightStability(state.recent),
    thresholds: { deferredRounds: PROBE_STARVATION_ROUND_LIMIT, waitMs: PROBE_STARVATION_AGE_MS },
    metrics: { decisionsRetained: state.recent.length, activeSources: latest?.sources ?? quotas.length, complete,
      servicedSources: quotas.filter(row => row.selected > 0).length,
      deferredSources: quotas.filter(row => row.due > row.selected).length,
      dueNodes: complete ? dueTotal : null, selectedNodes: latest?.selected ?? 0,
      fairnessIndex: complete ? serviceFairness(quotas) : null,
      maxConsecutiveDeferredRounds: waiting.reduce((max, row) => Math.max(max, row.consecutiveDeferredRounds), 0),
      maxWaitMs: waiting.reduce((max, row) => Math.max(max, row.waitMs), 0) },
    sources: quotas.map(row => ({ ...row,
      serviceRate: row.due ? Math.round(row.selected / row.due * 10_000) / 10_000 : null,
      dueShare: complete && dueTotal ? Math.round(row.due / dueTotal * 10_000) / 10_000 : null })),
    waiting, alerts };
}
