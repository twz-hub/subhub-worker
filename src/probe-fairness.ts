import type { HealthProbeCandidate } from './health-probe-scheduler';

const lanes = ['pinned', 'recovery', 'ordinary', 'isolated'] as const;
type Lane = typeof lanes[number];
type SourceQuota = { sourceId: string | null; due: number; selected: number; recoveryDeferred: number };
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

export interface ProbeFairness {
  lastSource: string;
  cursors: Record<string, number>;
  recent: ProbeDecision[];
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const validKey = (value: unknown): value is string => value === '' || validId(value);
const validCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 5000;
const HISTORY_LIMIT = 4;
const SOURCE_SAMPLE_LIMIT = 32;
const NODE_SAMPLE_LIMIT = 16;

export function normalizeProbeFairness(input: unknown): ProbeFairness {
  const raw = input as Partial<ProbeFairness> | undefined;
  const recent: ProbeDecision[] = [];
  if (Array.isArray(raw?.recent)) for (const item of raw.recent.slice(-HISTORY_LIMIT)) {
    if (!Number.isSafeInteger(item?.at) || item.at < 0 || ![item.budget, item.recoveryLimit, item.sources, item.selected].every(validCount) ||
        !Array.isArray(item.quotas) || !Array.isArray(item.picks)) continue;
    const quotas = item.quotas.slice(0, SOURCE_SAMPLE_LIMIT).filter(row => row && (row.sourceId === null || validId(row.sourceId)) &&
      [row.due, row.selected, row.recoveryDeferred].every(validCount)).map(({ sourceId, due, selected, recoveryDeferred }) =>
      ({ sourceId, due, selected, recoveryDeferred }));
    const picks = item.picks.slice(0, NODE_SAMPLE_LIMIT).filter(row => row && (row.sourceId === null || validId(row.sourceId)) &&
      validId(row.nodeId) && lanes.includes(row.lane)).map(({ sourceId, nodeId, lane }) => ({ sourceId, nodeId, lane }));
    recent.push({ at: item.at, budget: item.budget, selected: item.selected, sources: item.sources, recoveryLimit: item.recoveryLimit,
      quotas, picks });
  }
  const cursors = Object.fromEntries(Object.entries(raw?.cursors ?? {}).filter(([key, value]) => validKey(key) &&
    Number.isInteger(value) && value >= 0 && value < lanes.length).slice(0, 257));
  return { lastSource: validKey(raw?.lastSource) ? raw.lastSource : '', cursors, recent };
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
  const sources = rotate(keys, Math.max(0, start)).map(key => {
    const queues = groups.get(key)!.map(queue => rotate(queue, Math.floor(nowMs / 60_000))
      .sort((left, right) => left.checkedAtMs - right.checkedAtMs));
    const quota: SourceQuota = { sourceId: key || null, due: queues.reduce((sum, queue) => sum + queue.length, 0),
      selected: 0, recoveryDeferred: queues[1].length };
    return { key, queues, quota, cursor: Object.hasOwn(state.cursors, key) ? state.cursors[key] : 0, offsets: [0, 0, 0, 0] };
  });
  const recoveryLimit = budget === 0 ? 0 : Math.max(1, Math.floor(budget / 10));
  const selected: HealthProbeCandidate[] = [], picks: ProbePick[] = [];
  let recoverySelected = 0, lastSource = state.lastSource;
  let active = sources;
  while (active.length && selected.length < budget) {
    const pending: typeof sources = [];
    for (const source of active) {
      if (selected.length === budget) break;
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
  }
  if (sources.length && sources.every(source => source.quota.selected)) lastSource = sources[0].key;
  const decision: ProbeDecision = { at: nowMs, budget, recoveryLimit, sources: sources.length, selected: selected.length,
    quotas: sources.slice(0, SOURCE_SAMPLE_LIMIT).map(source => source.quota), picks };
  const cursors = Object.fromEntries(sources.map(source => [source.key, source.cursor]));
  const fairness = normalizeProbeFairness({ lastSource, cursors, recent: [...state.recent, decision] });
  return { selected, recoverySelected, fairness };
}
