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
const INDEX_KEY = 'capacity-retry-index';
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
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= 0 || !validDigest(record.keyHash) ||
        !validDigest(record.requestHash) || !validDigest(record.responseHash) || slots.has(record.slot) || keys.has(record.keyHash)) {
      throw new Error('INVALID_CAPACITY_RETRY_INDEX');
    }
    slots.add(record.slot);
    keys.add(record.keyHash);
  }
  return input;
}

async function activeReceipts(storage: Pick<DurableObjectStorage, 'get'>, nowMs: number) {
  const stored = readIndex(await storage.get(INDEX_KEY));
  const active = stored.filter(item => item.expiresAt > nowMs);
  const expired = stored.filter(item => item.expiresAt <= nowMs);
  const cleanup: Record<string, unknown> = {};
  for (const item of expired) cleanup[responseKey(item.slot)] = null;
  return { active, cleanup };
}

export async function pruneCapacityRetries(storage: Pick<DurableObjectStorage, 'get' | 'put'>, nowMs: number) {
  const { active, cleanup } = await activeReceipts(storage, nowMs);
  if (Object.keys(cleanup).length) await storage.put({ ...cleanup, [INDEX_KEY]: active });
}

export async function prepareCapacityRetry(storage: Pick<DurableObjectStorage, 'get'>, identity: CapacityRetryIdentity, nowMs: number) {
  const { active, cleanup } = await activeReceipts(storage, nowMs);
  const existing = active.find(item => item.keyHash === identity.keyHash);
  if (existing) {
    if (existing.requestHash !== identity.requestHash) throw new CapacityKeyConflict();
    const text = await storage.get<string>(responseKey(existing.slot));
    if (typeof text !== 'string' || await sha256(text) !== existing.responseHash) throw new Error('INVALID_CAPACITY_RETRY_RESPONSE');
    return { replay: JSON.parse(text) as CapacityReport };
  }
  return { async writes(report: CapacityReport) {
    const retained = active.length === CAPACITY_RETRY_LIMIT ? active.slice(1) : active;
    const used = new Set(retained.map(item => item.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const text = JSON.stringify(report);
    const receipt: CapacityReceipt = { ...identity, slot, expiresAt: nowMs + DAY_MS, responseHash: await sha256(text) };
    return { ...cleanup, [INDEX_KEY]: [...retained, receipt], [responseKey(slot)]: text };
  } };
}
