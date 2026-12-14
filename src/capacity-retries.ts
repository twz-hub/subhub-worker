import type { CapacityAction, capacityAlertView } from './capacity-alerts';
import { DAY_MS } from './free-policy';
import { PublicError, sha256 } from './util';

export type CapacityReport = Omit<ReturnType<typeof capacityAlertView>, 'state'>;
export interface CapacityRetryIdentity {
  keyHash: string;
  requestHash: string;
}

interface CapacityReceipt extends CapacityRetryIdentity {
  slot: number;
  expiresAt: number;
  responseHash: string;
}

export const CAPACITY_RETRY_LIMIT = 32;
export const CAPACITY_RETRY_INDEX = 'capacity-retry-index';
export const CAPACITY_CLEANUP_METRICS = 'capacity-cleanup-metrics';
type CleanupTrigger = 'alarm' | 'request';
interface CleanupTotals { completed: number; failures: number; expired: number }
export interface CapacityCleanupMetrics {
  version: 1;
  alarm: CleanupTotals;
  request: CleanupTotals;
  consecutiveFailures: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastTrigger: CleanupTrigger | null;
  lastExpired: number;
  maxDelayMs: number;
}
const responseKey = (slot: number) => `capacity-retry-response:${slot}`;
const validDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export class CapacityKeyConflict extends PublicError {
  constructor() { super('幂等键已用于其他容量处置，请核对请求'); }
}

export async function capacityRetryIdentity(owner: string, header: string | null, bodyKey: unknown,
  action: CapacityAction, id: string, value: unknown, expectedRevision?: number): Promise<CapacityRetryIdentity | undefined> {
  if (header === null && bodyKey === undefined) return;
  const key = header ?? bodyKey;
  if (header !== null && bodyKey !== undefined || typeof key !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{7,127}$/.test(key)) {
    throw new PublicError('容量处置幂等键无效或重复');
  }
  const keyHash = await sha256(JSON.stringify(['capacity-retry', owner, key]));
  const requestHash = await sha256(JSON.stringify([action, id, value, expectedRevision]));
  return { keyHash, requestHash };
}

function readIndex(input: unknown): CapacityReceipt[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > CAPACITY_RETRY_LIMIT) throw new Error('INVALID_CAPACITY_RETRY_INDEX');
  const slots = new Set<number>();
  const keys = new Set<string>();
  for (const record of input) {
    if (!record || !Number.isSafeInteger(record.slot) || record.slot < 0 || record.slot >= CAPACITY_RETRY_LIMIT ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= 0 || record.expiresAt > 8_640_000_000_000_000 || !validDigest(record.keyHash) ||
        !validDigest(record.requestHash) || !validDigest(record.responseHash) || slots.has(record.slot) || keys.has(record.keyHash)) {
      throw new Error('INVALID_CAPACITY_RETRY_INDEX');
    }
    slots.add(record.slot);
    keys.add(record.keyHash);
  }
  return input;
}

export function nextCapacityExpiry(input: unknown) {
  if (input === undefined) return Infinity;
  try {
    const records = readIndex(input);
    return records.length ? Math.min(...records.map(record => record.expiresAt)) : 0;
  } catch {
    return 0;
  }
}

export function normalizeCapacityCleanup(input: unknown, nowMs = Date.now()): CapacityCleanupMetrics {
  const raw = input as Partial<CapacityCleanupMetrics> | undefined;
  const state: Partial<CapacityCleanupMetrics> = raw?.version === 1 ? raw : {};
  const counter = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
  const timestamp = (value: unknown) => counter(value) && counter(value) <= nowMs ? Number(value) : null;
  const totals = (value?: CleanupTotals) => ({ completed: counter(value?.completed), failures: counter(value?.failures),
    expired: counter(value?.expired) });
  return { version: 1, alarm: totals(state.alarm), request: totals(state.request), consecutiveFailures: counter(state.consecutiveFailures),
    lastSuccessAt: timestamp(state.lastSuccessAt), lastFailureAt: timestamp(state.lastFailureAt),
    lastTrigger: state.lastTrigger === 'alarm' || state.lastTrigger === 'request' ? state.lastTrigger : null,
    lastExpired: Math.min(CAPACITY_RETRY_LIMIT, counter(state.lastExpired)), maxDelayMs: counter(state.maxDelayMs) };
}

export function cleanupFailed(state: CapacityCleanupMetrics, trigger: CleanupTrigger, nowMs: number): CapacityCleanupMetrics {
  const total = state[trigger];
  return { ...state, [trigger]: { ...total, failures: total.failures + 1 }, lastTrigger: trigger, lastExpired: 0,
    consecutiveFailures: state.consecutiveFailures + 1, lastFailureAt: nowMs };
}

export function cleanupAlarmAt(expiry: number, metrics: CapacityCleanupMetrics) {
  if (!metrics.consecutiveFailures || metrics.lastFailureAt === null) return expiry;
  const delay = Math.min(60, 2 ** (metrics.consecutiveFailures - 1)) * 60_000;
  return Math.max(expiry, metrics.lastFailureAt + delay);
}

export function capacityCleanupView(index: unknown, metrics: CapacityCleanupMetrics, nowMs = Date.now()) {
  const expiry = nextCapacityExpiry(index);
  const nextAlarm = cleanupAlarmAt(expiry, metrics);
  let active: number | null = null, overdue: number | null = null;
  try {
    const records = readIndex(index);
    overdue = records.filter(item => item.expiresAt <= nowMs).length;
    active = records.length - overdue;
  } catch {}
  return { ...metrics, generatedAt: nowMs, indexValid: active !== null, active, overdue,
    oldestOverdueMs: overdue ? nowMs - expiry : null, nextExpiryAt: expiry && Number.isFinite(expiry) ? expiry : null,
    nextCleanupAt: Number.isFinite(nextAlarm) ? Math.max(nowMs, nextAlarm) : null };
}

export async function pruneCapacityRetries(storage: Pick<DurableObjectStorage, 'transaction'>, nowMs: number,
  trigger: CleanupTrigger, metrics: CapacityCleanupMetrics) {
  return storage.transaction(async transaction => {
    const index = await transaction.get(CAPACITY_RETRY_INDEX);
    const receipts = readIndex(index);
    const active = receipts.filter(item => item.expiresAt > nowMs);
    const expired = receipts.filter(item => item.expiresAt <= nowMs);
    const total = metrics[trigger];
    const updated: CapacityCleanupMetrics = { ...metrics, [trigger]: { ...total, completed: total.completed + 1,
      expired: total.expired + expired.length }, consecutiveFailures: 0, lastSuccessAt: nowMs, lastTrigger: trigger,
      lastExpired: expired.length, maxDelayMs: Math.max(metrics.maxDelayMs, ...expired.map(item => nowMs - item.expiresAt)) };
    const writes: Record<string, unknown> = { [CAPACITY_CLEANUP_METRICS]: updated };
    if (!active.length && index !== undefined) {
      const slots = Array.from({ length: CAPACITY_RETRY_LIMIT }, (_, index) => responseKey(index));
      await transaction.delete([CAPACITY_RETRY_INDEX, ...slots]);
    } else if (expired.length) {
      await transaction.delete(expired.map(item => responseKey(item.slot)));
      writes[CAPACITY_RETRY_INDEX] = active;
    }
    await transaction.put(writes);
    return { nextExpiry: Math.min(...active.map(item => item.expiresAt)), metrics: updated };
  });
}

export async function prepareCapacityRetry(storage: Pick<DurableObjectStorage, 'get'>, identity: CapacityRetryIdentity, nowMs: number,
  cleanup: () => Promise<void>) {
  const receipts = readIndex(await storage.get(CAPACITY_RETRY_INDEX));
  const active = receipts.filter(item => item.expiresAt > nowMs);
  const existing = active.find(item => item.keyHash === identity.keyHash);
  if (existing) {
    if (existing.requestHash !== identity.requestHash) throw new CapacityKeyConflict();
    const text = await storage.get<string>(responseKey(existing.slot));
    if (typeof text !== 'string' || await sha256(text) !== existing.responseHash) throw new Error('INVALID_CAPACITY_RETRY_RESPONSE');
    return { replay: JSON.parse(text) as CapacityReport };
  }
  return { async writes(report: CapacityReport) {
    if (active.length !== receipts.length) await cleanup();
    const retained = active.length === CAPACITY_RETRY_LIMIT ? active.slice(1) : active;
    const used = new Set(retained.map(item => item.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const text = JSON.stringify(report);
    const receipt: CapacityReceipt = { ...identity, slot, expiresAt: nowMs + DAY_MS, responseHash: await sha256(text) };
    return { [CAPACITY_RETRY_INDEX]: [...retained, receipt], [responseKey(slot)]: text };
  } };
}
