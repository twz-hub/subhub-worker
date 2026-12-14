import type { HealthProbeCandidate } from './health-probe-scheduler';

const lanes = ['pinned', 'recovery', 'ordinary', 'isolated'] as const;
type Lane = typeof lanes[number];
type SourceQuota = { sourceId: string | null; due: number; selected: number; recoveryDeferred: number; weight: number };
type ProbePick = { sourceId: string | null; nodeId: string; lane: Lane };
interface ProbeDecision {
  at: number;
  budget: number;
  recoveryLimit: number;
  sources: number;
  selected: number;
  quotas: SourceQuota[];
  picks: ProbePick[];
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
export const PROBE_STARVATION_ROUND_LIMIT = 3;
export const PROBE_STARVATION_AGE_MS = 24 * 60 * 60_000;
const MAX_WEIGHT = PROBE_STARVATION_ROUND_LIMIT + 1;
const weightOrDefault = (weight: number) => Number.isInteger(weight) && weight >= 1 && weight <= MAX_WEIGHT ? weight : 1;

function schedulingWeight(previous: ProbeSourceLedger | undefined, nowMs: number) {
  if (!previous || previous.firstDeferredAt === null) return 1;
  const ageSteps = Math.floor((nowMs - previous.firstDeferredAt) / (PROBE_STARVATION_AGE_MS / PROBE_STARVATION_ROUND_LIMIT));
  return Math.min(MAX_WEIGHT, 1 + Math.max(previous.consecutiveDeferredRounds, ageSteps));
}

export function normalizeProbeFairness(input: unknown): ProbeFairness {
  const raw = input as Partial<ProbeFairness> | undefined;
  const recent: ProbeDecision[] = [];
  if (Array.isArray(raw?.recent)) for (const item of raw.recent.slice(-HISTORY_LIMIT)) {
    if (!validTime(item?.at) || ![item.budget, item.recoveryLimit, item.sources, item.selected].every(validCount) ||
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
    }).map(({ sourceId, due, selected, recoveryDeferred, weight }) => ({ sourceId, due, selected, recoveryDeferred,
      weight: weightOrDefault(weight) }));
    const picks = item.picks.slice(0, NODE_SAMPLE_LIMIT).filter(row => row && (row.sourceId === null || validId(row.sourceId)) &&
      validId(row.nodeId) && lanes.includes(row.lane)).map(({ sourceId, nodeId, lane }) => ({ sourceId, nodeId, lane }));
    recent.push({ at: item.at, budget: item.budget, selected: item.selected, sources: item.sources, recoveryLimit: item.recoveryLimit,
      quotas, picks });
  }
  const cursors = Object.fromEntries(Object.entries(raw?.cursors ?? {}).filter(([key, value]) => validKey(key) &&
    Number.isInteger(value) && value >= 0 && value < lanes.length).slice(0, SOURCE_LEDGER_LIMIT));
  const sourceLedger: ProbeSourceLedger[] = [];
  const ledgerSources = new Set<string>();
  if (Array.isArray(raw?.sourceLedger)) for (const item of raw.sourceLedger.slice(0, SOURCE_LEDGER_LIMIT)) {
    if (!item || typeof item !== 'object' || !(item.sourceId === null || validId(item.sourceId)) ||
        item.firstDeferredAt !== null && !validTime(item.firstDeferredAt) ||
        item.lastSelectedAt !== null && !validTime(item.lastSelectedAt) ||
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
      deferredNodes: item.deferredNodes, weight: weightOrDefault(item.weight) });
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

export function allocateProbes(due: HealthProbeCandidate[], budget: number, nowMs: number, previous?: ProbeFairness) {
  const state = normalizeProbeFairness(previous);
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
  const sources = rotate(keys, Math.max(0, start)).map(key => {
    const queues = groups.get(key)!.map(queue => rotate(queue, Math.floor(nowMs / 60_000))
      .sort((left, right) => left.checkedAtMs - right.checkedAtMs));
    const prior = priorLedger.get(key);
    const quota: SourceQuota = { sourceId: key || null, due: queues.reduce((sum, queue) => sum + queue.length, 0),
      selected: 0, recoveryDeferred: queues[1].length, weight: schedulingWeight(prior, nowMs) };
    return { key, queues, quota, waitingSince: prior?.firstDeferredAt ?? nowMs,
      cursor: Object.hasOwn(state.cursors, key) ? state.cursors[key] : 0, offsets: [0, 0, 0, 0] };
  }).sort((left, right) => right.quota.weight - left.quota.weight || left.waitingSince - right.waitingSince);
  const recoveryLimit = budget === 0 ? 0 : Math.max(1, Math.floor(budget / 10));
  const selected: HealthProbeCandidate[] = [], picks: ProbePick[] = [];
  let recoverySelected = 0, lastSource = state.lastSource;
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
    pass = active.length && pass < active[0].quota.weight ? pass + 1 : 1;
  }
  if (sources.length && sources.every(source => source.quota.selected)) lastSource = keys[Math.max(0, start)];
  const decision: ProbeDecision = { at: nowMs, budget, recoveryLimit, sources: sources.length, selected: selected.length,
    quotas: sources.slice(0, SOURCE_SAMPLE_LIMIT).map(source => source.quota), picks };
  const cursors = Object.fromEntries(sources.map(source => [source.key, source.cursor]));
  const sourceLedger = sources.slice(0, SOURCE_LEDGER_LIMIT).map(source => {
    const previousRow = priorLedger.get(source.key);
    const selectedCount = source.quota.selected;
    const deferred = source.quota.due - selectedCount;
    const wasDeferred = selectedCount === 0;
    return { ...source.quota,
      firstDeferredAt: wasDeferred ? previousRow?.firstDeferredAt ?? nowMs : null,
      lastSelectedAt: selectedCount ? nowMs : previousRow?.lastSelectedAt ?? null,
      consecutiveDeferredRounds: wasDeferred ? Math.min(1_000_000, (previousRow?.consecutiveDeferredRounds ?? 0) + 1) : 0,
      serviceRounds: Math.min(1_000_000, (previousRow?.serviceRounds ?? 0) + Number(selectedCount > 0)),
      deferredNodes: Math.min(1_000_000, (previousRow?.deferredNodes ?? 0) + deferred) };
  });
  const fairness = normalizeProbeFairness({ lastSource, cursors, recent: [...state.recent, decision], sourceLedger });
  return { selected, recoverySelected, fairness };
}

export function probeFairnessAudit(input: unknown, nowMs = Date.now()) {
  const state = normalizeProbeFairness(input);
  const latest = state.recent.at(-1);
  const quotas = state.sourceLedger.length ? state.sourceLedger : latest?.quotas ?? [];
  const complete = quotas.length === (latest?.sources ?? 0);
  const serviceRates = quotas.filter(row => row.due > 0).map(row => row.selected / row.due);
  const serviceTotal = serviceRates.reduce((sum, rate) => sum + rate, 0);
  const squareTotal = serviceRates.reduce((sum, rate) => sum + rate * rate, 0);
  const fairnessIndex = serviceTotal > 0 && squareTotal > 0 ? Math.round(serviceTotal * serviceTotal /
    (serviceRates.length * squareTotal) * 10_000) / 10_000 : serviceRates.length ? 0 : null;
  const waiting = state.sourceLedger.filter(row => row.consecutiveDeferredRounds > 0 && row.firstDeferredAt !== null)
    .map(row => ({ sourceId: row.sourceId, due: row.due, selected: row.selected, deferredNodes: row.deferredNodes,
      consecutiveDeferredRounds: row.consecutiveDeferredRounds, firstDeferredAt: row.firstDeferredAt,
      waitMs: Math.max(0, nowMs - row.firstDeferredAt!) }));
  const alerts = waiting.filter(row => row.consecutiveDeferredRounds >= PROBE_STARVATION_ROUND_LIMIT ||
    row.waitMs >= PROBE_STARVATION_AGE_MS).map(row => ({ code: 'PROBE_SOURCE_STARVATION', sourceId: row.sourceId,
    reason: row.consecutiveDeferredRounds >= PROBE_STARVATION_ROUND_LIMIT ? 'deferred_round_limit' : 'wait_age_limit',
    consecutiveDeferredRounds: row.consecutiveDeferredRounds, waitMs: row.waitMs, due: row.due }));
  const dueTotal = quotas.reduce((sum, row) => sum + row.due, 0);
  return { version: 1, generatedAt: nowMs, strategy: 'source_round_robin', weighting: 'adaptive_starvation',
    thresholds: { deferredRounds: PROBE_STARVATION_ROUND_LIMIT, waitMs: PROBE_STARVATION_AGE_MS },
    metrics: { decisionsRetained: state.recent.length, activeSources: latest?.sources ?? quotas.length, complete,
      servicedSources: quotas.filter(row => row.selected > 0).length,
      deferredSources: quotas.filter(row => row.due > row.selected).length,
      dueNodes: complete ? dueTotal : null, selectedNodes: latest?.selected ?? 0,
      fairnessIndex: complete ? fairnessIndex : null,
      maxConsecutiveDeferredRounds: waiting.reduce((max, row) => Math.max(max, row.consecutiveDeferredRounds), 0),
      maxWaitMs: waiting.reduce((max, row) => Math.max(max, row.waitMs), 0) },
    sources: quotas.map(row => ({ ...row,
      serviceRate: row.due ? Math.round(row.selected / row.due * 10_000) / 10_000 : null,
      dueShare: complete && dueTotal ? Math.round(row.due / dueTotal * 10_000) / 10_000 : null })),
    waiting, alerts };
}
