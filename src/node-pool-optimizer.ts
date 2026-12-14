import { PublicError } from './util';

export const NODE_POOL_LIMITS = Object.freeze({ nodes: 5000, maxBatch: 100 });
const priorityReasons = ['never_checked', 'pinned', 'oldest_check'] as const;
const maxAgeLimit = 43_200;
type NodePoolPriority = typeof priorityReasons[number];
type NodePoolStrategy = 'priority' | 'age_first';
type PinnedFilter = 'only' | 'exclude' | null;
type CheckAtRange = { oldest: number; newest: number } | null;
type DeferredPageRanges = Record<NodePoolPriority, { first: number; last: number } | null>;
type AgeEligibilityForecast = { nextAt: number; inMs: number; nodes: number; byPriority: Record<NodePoolPriority, number> } | null;

function addCheckAt(range: CheckAtRange, timestamp: number): CheckAtRange {
  return range === null ? { oldest: timestamp, newest: timestamp } : {
    oldest: Math.min(range.oldest, timestamp), newest: Math.max(range.newest, timestamp),
  };
}

export interface NodePoolCandidate {
  id: string;
  lastCheckAt: number | null;
  pinned: boolean;
}

export interface NodePoolBatchPlan {
  version: 1;
  order: 'never-checked,pinned,oldest,cursor-id' | 'never-checked,oldest,pinned-tiebreak,cursor-id';
  wrap: boolean;
  filter?: { priority: NodePoolPriority | null; pinned?: Exclude<PinnedFilter, null>; maxAgeMinutes?: number; cutoffAt?: number;
    maxStaleMinutes?: number; maxStaleCutoffAt?: number; matchingNodes: number; excludedNodes: number };
  cursorStatus: 'initial' | 'continued' | 'stale_restart';
  candidates: Array<NodePoolCandidate & { selectionReason: NodePoolPriority; cursorWrapped: boolean }>;
  nextCursorId: string | null;
  metrics: { inventorySize: number; examined: number; retained: number; deferredCount: number; deferredInventoryPercent: number | null; maxBatch: number; limitReached: boolean; cursorWrappedSelected: number;
    cursorWrappedPercent: number | null;
    selectedInventoryPercent: number | null;
    cursorEligibleAfter: number | null; cursorEligibleBefore: number | null;
    remainingAfterPage: number | null;
    remainingTraversal: { pages: number; byPriority: Record<NodePoolPriority, number> } | null;
    nextPage: { byPriority: Record<NodePoolPriority, number>; cursorWrappedSelected: number } | null;
    nextPageOverlap: { repeatedNodes: number; newNodes: number } | null;
    nextDeferredPriority: NodePoolPriority | null;
    ageEligibilityForecast: AgeEligibilityForecast;
    deferredPageRanges: DeferredPageRanges;
    deferredPriorityBuckets: number;
    priorityBuckets: Array<{ reason: NodePoolPriority; eligible: number; selected: number;
      deferred: number; selectedPercent: number | null; deferredPercent: number | null; selectedBatchPercent: number | null;
      deferredInventoryPercent: number | null; checkAtRanges: { eligible: CheckAtRange; selected: CheckAtRange; deferred: CheckAtRange } }> };
}

const invalid = () => new PublicError('节点池计划输入无效');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

export function parseNodePoolPriority(input: string | null): NodePoolPriority | null {
  if (input === null) return null;
  const priority = priorityReasons.find(reason => reason === input);
  if (!priority) throw invalid();
  return priority;
}

export function parseNodePoolPinned(input: string | null): PinnedFilter {
  if (input === null || input === 'any') return null;
  if (input === 'only') return 'only';
  if (input === 'exclude') return 'exclude';
  throw invalid();
}

export function parseNodePoolStrategy(input: string | null): NodePoolStrategy {
  if (input === null || input === 'priority') return 'priority';
  if (input === 'age_first') return 'age_first';
  throw invalid();
}

export function parseNodePoolMaxAge(input: string | null): number | null {
  if (input === null) return null;
  if (typeof input !== 'string' || !/^[1-9]\d{0,4}$/.test(input) || Number(input) > maxAgeLimit) throw invalid();
  return Number(input);
}

export function parseNodePoolMaxStale(input: string | null, maxAgeMinutes: number | null): number | null {
  if (input === null) return null;
  if (maxAgeMinutes === null || !Number.isInteger(maxAgeMinutes) || maxAgeMinutes < 1 || maxAgeMinutes > maxAgeLimit ||
      typeof input !== 'string' || !/^[1-9]\d{0,4}$/.test(input) || Number(input) > maxAgeLimit ||
      Number(input) <= maxAgeMinutes) throw invalid();
  return Number(input);
}

function selectionReason(row: NodePoolCandidate): NodePoolPriority {
  return row.lastCheckAt === null ? 'never_checked' : row.pinned ? 'pinned' : 'oldest_check';
}

function priority(candidate: NodePoolCandidate, strategy: NodePoolStrategy): readonly [number, number, number, string] {
  return strategy === 'age_first'
    ? [candidate.lastCheckAt === null ? 0 : 1, candidate.lastCheckAt ?? 0, candidate.pinned ? 0 : 1, candidate.id]
    : [candidate.lastCheckAt === null ? 0 : 1, candidate.pinned ? 0 : 1, candidate.lastCheckAt ?? 0, candidate.id];
}

function compareBase(left: NodePoolCandidate, right: NodePoolCandidate, strategy: NodePoolStrategy): number {
  const a = priority(left, strategy), b = priority(right, strategy);
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== b[2]) return a[2] - b[2];
  return a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;
}

function compare(left: NodePoolCandidate, right: NodePoolCandidate, cursor: NodePoolCandidate | null, strategy: NodePoolStrategy): number {
  if (!cursor) return compareBase(left, right, strategy);
  const leftRank = compareBase(left, cursor, strategy) > 0 ? 0 : 1;
  const rightRank = compareBase(right, cursor, strategy) > 0 ? 0 : 1;
  if (leftRank !== rightRank) return leftRank - rightRank;
  return compareBase(left, right, strategy);
}

function candidate(input: unknown): NodePoolCandidate {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const raw = input as Record<string, unknown>;
  if (!validId(raw.id) || typeof raw.pinned !== 'boolean' || raw.lastCheckAt !== null &&
      (!Number.isSafeInteger(raw.lastCheckAt) || Number(raw.lastCheckAt) < 0 || Number(raw.lastCheckAt) > 8_640_000_000_000_000)) throw invalid();
  return { id: raw.id, lastCheckAt: raw.lastCheckAt as number | null, pinned: raw.pinned };
}

function heapPush(heap: NodePoolCandidate[], value: NodePoolCandidate, cursor: NodePoolCandidate | null, strategy: NodePoolStrategy): void {
  heap.push(value);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (compare(heap[parent], heap[index], cursor, strategy) >= 0) break;
    [heap[parent], heap[index]] = [heap[index], heap[parent]];
    index = parent;
  }
}

function heapReplaceRoot(heap: NodePoolCandidate[], value: NodePoolCandidate, cursor: NodePoolCandidate | null, strategy: NodePoolStrategy): void {
  heap[0] = value;
  let index = 0;
  while (true) {
    const left = index * 2 + 1, right = left + 1;
    let largest = index;
    if (left < heap.length && compare(heap[left], heap[largest], cursor, strategy) > 0) largest = left;
    if (right < heap.length && compare(heap[right], heap[largest], cursor, strategy) > 0) largest = right;
    if (largest === index) break;
    [heap[index], heap[largest]] = [heap[largest], heap[index]];
    index = largest;
  }
}

function projectPage(matching: Record<NodePoolPriority, number>,
  matchingNodes: number, offset: number, limit: number, wrap: boolean) {
  const byPriority = { never_checked: 0, pinned: 0, oldest_check: 0 };
  const end = Math.min(offset + limit, matchingNodes);
  const cursorWrappedSelected = wrap ? Math.min(limit, matchingNodes) - (end - offset) : 0;
  let bucketStart = 0;
  for (const reason of priorityReasons) {
    const bucketEnd = bucketStart + matching[reason];
    const afterCursor = Math.max(0, Math.min(bucketEnd, end) - Math.max(bucketStart, offset));
    const wrapped = Math.max(0, Math.min(bucketEnd, cursorWrappedSelected) - bucketStart);
    byPriority[reason] = afterCursor + wrapped;
    bucketStart = bucketEnd;
  }
  return { byPriority, cursorWrappedSelected };
}

function projectDeferredPageRanges(matching: Record<NodePoolPriority, number>,
  matchingNodes: number, offset: number, remaining: number, limit: number): DeferredPageRanges {
  const ranges: DeferredPageRanges = { never_checked: null, pinned: null, oldest_check: null };
  const end = offset + remaining;
  for (const cycleStart of [0, matchingNodes]) {
    if (cycleStart >= end) break;
    let bucketStart = cycleStart;
    for (const reason of priorityReasons) {
      const bucketEnd = bucketStart + matching[reason];
      const first = Math.max(bucketStart, offset), afterLast = Math.min(bucketEnd, end);
      if (first < afterLast) {
        ranges[reason] = { first: ranges[reason]?.first ?? Math.floor((first - offset) / limit) + 1,
          last: Math.ceil((afterLast - offset) / limit) };
      }
      bucketStart = bucketEnd;
    }
  }
  return ranges;
}

function selectedBatchPercentages(selected: Record<NodePoolPriority, number>, selectedCount: number) {
  const percentages: Record<NodePoolPriority, number | null> = { never_checked: null, pinned: null, oldest_check: null };
  if (!selectedCount) return percentages;
  const shares = priorityReasons.map(reason => ({ reason, tenths: selected[reason] * 1000 / selectedCount }));
  let assigned = 0;
  for (const share of shares) {
    const roundedDown = Math.floor(share.tenths);
    percentages[share.reason] = roundedDown / 10;
    assigned += roundedDown;
  }
  const remainderOrder = shares.slice().sort((first, second) =>
    (second.tenths - Math.floor(second.tenths)) - (first.tenths - Math.floor(first.tenths)) ||
    priorityReasons.indexOf(first.reason) - priorityReasons.indexOf(second.reason));
  for (const share of remainderOrder.slice(0, 1000 - assigned)) {
    percentages[share.reason] = (percentages[share.reason]! * 10 + 1) / 10;
  }
  return percentages;
}

export function planNodePoolBatch(input: unknown, limit = 3, cursorAfter: string | null = null, wrap = true,
  priorityFilter: NodePoolPriority | null = null, age?: { nowMs: number; maxAgeMinutes: number; maxStaleMinutes?: number },
  pinnedFilter: PinnedFilter | 'any' = null, strategy: NodePoolStrategy = 'priority'): NodePoolBatchPlan {
  if (!Array.isArray(input) || input.length > NODE_POOL_LIMITS.nodes || !Number.isSafeInteger(limit) ||
      limit < 1 || limit > NODE_POOL_LIMITS.maxBatch || cursorAfter !== null && !validId(cursorAfter) || typeof wrap !== 'boolean') throw invalid();
  const filter = parseNodePoolPriority(priorityFilter);
  const pinned = parseNodePoolPinned(pinnedFilter);
  if (strategy !== 'priority' && strategy !== 'age_first') throw invalid();
  if (age !== undefined && (!age || typeof age !== 'object' || Array.isArray(age) ||
      !Number.isSafeInteger(age.nowMs) || age.nowMs < 0 || age.nowMs > 8_640_000_000_000_000 ||
      !Number.isInteger(age.maxAgeMinutes) || age.maxAgeMinutes < 1 || age.maxAgeMinutes > maxAgeLimit ||
      age.maxStaleMinutes !== undefined && (!Number.isInteger(age.maxStaleMinutes) || age.maxStaleMinutes <= age.maxAgeMinutes || age.maxStaleMinutes > maxAgeLimit))) throw invalid();
  const ageFilter = age && { maxAgeMinutes: age.maxAgeMinutes, cutoffAt: age.nowMs - age.maxAgeMinutes * 60_000,
    ...(age.maxStaleMinutes === undefined ? {} : { maxStaleMinutes: age.maxStaleMinutes,
      maxStaleCutoffAt: age.nowMs - age.maxStaleMinutes * 60_000 }) };
  const matchesPolicy = (row: NodePoolCandidate, reason = selectionReason(row)) =>
    (filter === null || reason === filter) && (pinned === null || row.pinned === (pinned === 'only'));
  const matchesAge = (row: NodePoolCandidate) => !ageFilter || (ageFilter.maxStaleCutoffAt === undefined ||
    row.lastCheckAt !== null && row.lastCheckAt >= ageFilter.maxStaleCutoffAt) &&
    (row.lastCheckAt === null || row.lastCheckAt < ageFilter.cutoffAt);
  const cursorInput = cursorAfter === null ? undefined : input.find(value => !!value && typeof value === 'object' &&
    !Array.isArray(value) && (value as Record<string, unknown>).id === cursorAfter);
  const cursorRow = cursorInput === undefined ? null : candidate(cursorInput);
  const cursor = cursorRow && matchesPolicy(cursorRow) && matchesAge(cursorRow) ? cursorRow : null;
  const rotation = wrap ? cursor : null;
  const seen = new Set<string>(), heap: NodePoolCandidate[] = [];
  const eligible = { never_checked: 0, pinned: 0, oldest_check: 0 };
  const matching = { ...eligible };
  let ageEligibilityForecast: AgeEligibilityForecast = null;
  const eligibleCheckAtRanges: Record<NodePoolPriority, CheckAtRange> = { never_checked: null, pinned: null, oldest_check: null };
  let cursorEligibleAfter = 0, cursorEligibleBefore = 0;
  for (const value of input) {
    const row = candidate(value);
    if (seen.has(row.id)) throw invalid();
    seen.add(row.id);
    const reason = selectionReason(row);
    eligible[reason]++;
    if (row.lastCheckAt !== null) eligibleCheckAtRanges[reason] = addCheckAt(eligibleCheckAtRanges[reason], row.lastCheckAt);
    if (!matchesPolicy(row, reason)) continue;
    if (age && !matchesAge(row)) {
      if (row.lastCheckAt !== null && row.lastCheckAt >= ageFilter!.cutoffAt) {
        const nextAt = row.lastCheckAt + age.maxAgeMinutes * 60_000 + 1;
        if (nextAt > 8_640_000_000_000_000) continue;
        if (!ageEligibilityForecast || nextAt < ageEligibilityForecast.nextAt) {
          ageEligibilityForecast = { nextAt, inMs: nextAt - age.nowMs, nodes: 0,
            byPriority: { never_checked: 0, pinned: 0, oldest_check: 0 } };
        }
        if (nextAt === ageEligibilityForecast.nextAt) {
          ageEligibilityForecast.nodes++;
          ageEligibilityForecast.byPriority[reason]++;
        }
      }
      continue;
    }
    matching[reason]++;
    if (cursor !== null) {
      if (compareBase(row, cursor, strategy) > 0) cursorEligibleAfter++;
      else {
        cursorEligibleBefore++;
        if (!wrap) continue;
      }
    }
    if (heap.length < limit + 1) heapPush(heap, row, rotation, strategy);
    else if (compare(row, heap[0], rotation, strategy) < 0) heapReplaceRoot(heap, row, rotation, strategy);
  }
  const ranked = heap.sort((left, right) => compare(left, right, rotation, strategy));
  const deferred = ranked.length > limit ? ranked[limit] : null;
  const candidates = ranked.slice(0, limit).map(row => ({ ...row,
    selectionReason: selectionReason(row),
    cursorWrapped: rotation !== null && compareBase(row, rotation, strategy) <= 0 }));
  const selected = { never_checked: 0, pinned: 0, oldest_check: 0 };
  const selectedIds = new Set(candidates.map(row => row.id));
  for (const row of candidates) selected[row.selectionReason]++;
  const selectedCheckAtRanges: Record<NodePoolPriority, CheckAtRange> = { never_checked: null, pinned: null, oldest_check: null };
  const deferredCheckAtRanges: Record<NodePoolPriority, CheckAtRange> = { never_checked: null, pinned: null, oldest_check: null };
  for (const value of input) {
    const row = candidate(value);
    if (row.lastCheckAt === null) continue;
    const reason = selectionReason(row);
    if (selectedIds.has(row.id)) selectedCheckAtRanges[reason] = addCheckAt(selectedCheckAtRanges[reason], row.lastCheckAt);
    else deferredCheckAtRanges[reason] = addCheckAt(deferredCheckAtRanges[reason], row.lastCheckAt);
  }
  const batchPercentages = selectedBatchPercentages(selected, candidates.length);
  const cursorWrappedSelected = candidates.filter(row => row.cursorWrapped).length;
  const matchingNodes = matching.never_checked + matching.pinned + matching.oldest_check;
  const nextCursorId = candidates.length && (wrap || deferred !== null) ? candidates[candidates.length - 1].id : null;
  const nextOffset = cursorWrappedSelected > 0 ? cursorWrappedSelected : cursorEligibleBefore + candidates.length;
  const remainingAfterPage = wrap ? null : matchingNodes - nextOffset;
  const pendingNodes = remainingAfterPage ?? matchingNodes - candidates.length;
  const newNodes = Math.min(limit, pendingNodes);
  return { version: 1, order: strategy === 'age_first' ? 'never-checked,oldest,pinned-tiebreak,cursor-id' : 'never-checked,pinned,oldest,cursor-id', wrap,
    ...(filter === null && !ageFilter && pinned === null ? {} : { filter: { priority: filter, ...(pinned === null ? {} : { pinned }), ...ageFilter, matchingNodes, excludedNodes: input.length - matchingNodes } }),
    cursorStatus: cursorAfter === null ? 'initial' : cursor ? 'continued' : 'stale_restart', candidates,
    nextCursorId,
    metrics: { inventorySize: input.length, examined: input.length, retained: candidates.length,
      deferredCount: input.length - candidates.length,
      deferredInventoryPercent: input.length ? Math.round((input.length - candidates.length) * 1000 / input.length) / 10 : null,
      maxBatch: limit,
      limitReached: candidates.length === limit,
      cursorWrappedSelected,
      cursorWrappedPercent: candidates.length ? Math.round(cursorWrappedSelected * 1000 / candidates.length) / 10 : null,
      selectedInventoryPercent: input.length ? Math.round(candidates.length * 1000 / input.length) / 10 : null,
      cursorEligibleAfter: cursor === null ? null : cursorEligibleAfter,
      cursorEligibleBefore: cursor === null ? null : cursorEligibleBefore,
      remainingAfterPage,
      remainingTraversal: remainingAfterPage === null ? null : {
        pages: Math.ceil(remainingAfterPage / limit),
        byPriority: projectPage(matching, matchingNodes, nextOffset, remainingAfterPage, false).byPriority,
      },
      nextPage: nextCursorId === null ? null : projectPage(matching, matchingNodes, nextOffset, limit, wrap),
      nextPageOverlap: nextCursorId === null ? null : { repeatedNodes: wrap ? candidates.length - newNodes : 0, newNodes },
      nextDeferredPriority: deferred === null ? null : selectionReason(deferred),
      ageEligibilityForecast,
      deferredPageRanges: projectDeferredPageRanges(matching, matchingNodes, nextOffset, pendingNodes, limit),
      deferredPriorityBuckets: priorityReasons.filter(reason => eligible[reason] > selected[reason]).length,
      priorityBuckets: priorityReasons.map(reason => ({ reason,
        eligible: eligible[reason], selected: selected[reason], deferred: eligible[reason] - selected[reason],
        selectedPercent: eligible[reason] ? Math.round(selected[reason] * 1000 / eligible[reason]) / 10 : null,
        deferredPercent: eligible[reason] ? Math.round((eligible[reason] - selected[reason]) * 1000 / eligible[reason]) / 10 : null,
        selectedBatchPercent: batchPercentages[reason],
        deferredInventoryPercent: input.length
          ? Math.round((eligible[reason] - selected[reason]) * 1000 / input.length) / 10 : null,
        checkAtRanges: { eligible: eligibleCheckAtRanges[reason], selected: selectedCheckAtRanges[reason],
          deferred: deferredCheckAtRanges[reason] } })) } };
}
