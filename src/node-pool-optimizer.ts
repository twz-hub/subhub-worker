import { PublicError } from './util';

export const NODE_POOL_LIMITS = Object.freeze({ nodes: 5000, maxBatch: 100 });

export interface NodePoolCandidate {
  id: string;
  lastCheckAt: number | null;
  pinned: boolean;
}

export interface NodePoolBatchPlan {
  version: 1;
  order: 'never-checked,pinned,oldest,id';
  candidates: NodePoolCandidate[];
  metrics: { inventorySize: number; examined: number; retained: number; maxBatch: number };
}

const invalid = () => new PublicError('节点池计划输入无效');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

function priority(candidate: NodePoolCandidate): readonly [number, number, number, string] {
  return [candidate.lastCheckAt === null ? 0 : 1, candidate.pinned ? 0 : 1,
    candidate.lastCheckAt ?? 0, candidate.id];
}

function compare(left: NodePoolCandidate, right: NodePoolCandidate): number {
  const a = priority(left), b = priority(right);
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== b[2]) return a[2] - b[2];
  return a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;
}

function candidate(input: unknown): NodePoolCandidate {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const raw = input as Record<string, unknown>;
  if (!validId(raw.id) || typeof raw.pinned !== 'boolean' || raw.lastCheckAt !== null &&
      (!Number.isSafeInteger(raw.lastCheckAt) || Number(raw.lastCheckAt) < 0 || Number(raw.lastCheckAt) > 8_640_000_000_000_000)) throw invalid();
  return { id: raw.id, lastCheckAt: raw.lastCheckAt as number | null, pinned: raw.pinned };
}

function heapPush(heap: NodePoolCandidate[], value: NodePoolCandidate): void {
  heap.push(value);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (compare(heap[parent], heap[index]) >= 0) break;
    [heap[parent], heap[index]] = [heap[index], heap[parent]];
    index = parent;
  }
}

function heapReplaceRoot(heap: NodePoolCandidate[], value: NodePoolCandidate): void {
  heap[0] = value;
  let index = 0;
  while (true) {
    const left = index * 2 + 1, right = left + 1;
    let largest = index;
    if (left < heap.length && compare(heap[left], heap[largest]) > 0) largest = left;
    if (right < heap.length && compare(heap[right], heap[largest]) > 0) largest = right;
    if (largest === index) break;
    [heap[index], heap[largest]] = [heap[largest], heap[index]];
    index = largest;
  }
}

export function planNodePoolBatch(input: unknown, limit = 3): NodePoolBatchPlan {
  if (!Array.isArray(input) || input.length > NODE_POOL_LIMITS.nodes || !Number.isSafeInteger(limit) ||
      limit < 1 || limit > NODE_POOL_LIMITS.maxBatch) throw invalid();
  const seen = new Set<string>(), heap: NodePoolCandidate[] = [];
  for (const value of input) {
    const row = candidate(value);
    if (seen.has(row.id)) throw invalid();
    seen.add(row.id);
    if (heap.length < limit) heapPush(heap, row);
    else if (compare(row, heap[0]) < 0) heapReplaceRoot(heap, row);
  }
  const candidates = heap.sort(compare);
  return { version: 1, order: 'never-checked,pinned,oldest,id', candidates,
    metrics: { inventorySize: input.length, examined: input.length, retained: candidates.length, maxBatch: limit } };
}
