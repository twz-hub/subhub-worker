import type { SourceSyncOutcome } from './sync-observations';
import { PublicError } from './util';

const SOURCE_LIMIT = 100;
const FAILURE_LIMIT = 5;
const FAILURE_SUSPENSION_MS = 6 * 60 * 60_000;
const MAX_TIMESTAMP = 8_640_000_000_000_000;

interface SourceGovernanceRecord {
  attempts: number;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastOutcomeAt: number;
  lastSuccessAt: number | null;
  suspendedUntil: number | null;
  suspensionCount: number;
}

export interface SourceGovernanceState { version: 1; sources: Record<string, SourceGovernanceRecord> }

const validId = (value: string) => /^[\w-]{1,128}$/.test(value);
const validTimestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIMESTAMP;
const counter = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Math.min(1_000_000, Number(value)) : 0;
const sourceRecord = (input: unknown): SourceGovernanceRecord => {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const attempts = counter(raw.attempts), successes = Math.min(attempts, counter(raw.successes));
  return { attempts, successes, failures: Math.min(attempts - successes, counter(raw.failures)),
    consecutiveFailures: Math.min(100, counter(raw.consecutiveFailures)),
    consecutiveSuccesses: Math.min(100, counter(raw.consecutiveSuccesses)),
    lastOutcomeAt: validTimestamp(raw.lastOutcomeAt) ? raw.lastOutcomeAt : 0,
    lastSuccessAt: validTimestamp(raw.lastSuccessAt) ? raw.lastSuccessAt : null,
    suspendedUntil: validTimestamp(raw.suspendedUntil) ? raw.suspendedUntil : null,
    suspensionCount: Math.min(100_000, counter(raw.suspensionCount)) };
};

export function normalizeSourceGovernance(input: unknown): SourceGovernanceState {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const sourceInput = raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources)
    ? raw.sources as Record<string, unknown> : {};
  const entries = Object.entries(sourceInput).filter(([id]) => validId(id))
    .sort(([, a], [, b]) => sourceRecord(a).lastOutcomeAt - sourceRecord(b).lastOutcomeAt).slice(-SOURCE_LIMIT);
  const sources = Object.create(null) as Record<string, SourceGovernanceRecord>;
  for (const [id, value] of entries) Object.defineProperty(sources, id, {
    value: sourceRecord(value), writable: true, configurable: true, enumerable: true,
  });
  return { version: 1, sources };
}

export function recordSourceGovernance(input: SourceGovernanceState, sourceId: string, outcome: SourceSyncOutcome, at = Date.now()): SourceGovernanceState {
  if (!validId(sourceId) || !validTimestamp(at) || outcome === 'quota_limited') return input;
  const state = normalizeSourceGovernance(input);
  const record = Object.hasOwn(state.sources, sourceId) ? state.sources[sourceId] : sourceRecord(null);
  if (record.lastOutcomeAt > at) return input;
  const succeeded = outcome === 'changed' || outcome === 'unchanged';
  record.attempts = Math.min(1_000_000, record.attempts + 1);
  record.lastOutcomeAt = at;
  if (succeeded) {
    record.successes = Math.min(1_000_000, record.successes + 1);
    record.consecutiveSuccesses = Math.min(100, record.consecutiveSuccesses + 1);
    record.consecutiveFailures = 0;
    record.lastSuccessAt = at;
    if (record.suspendedUntil !== null && at >= record.suspendedUntil) record.suspendedUntil = null;
  } else {
    record.failures = Math.min(1_000_000, record.failures + 1);
    record.consecutiveFailures = Math.min(100, record.consecutiveFailures + 1);
    record.consecutiveSuccesses = 0;
    if (record.consecutiveFailures >= FAILURE_LIMIT) {
      record.suspendedUntil = at + FAILURE_SUSPENSION_MS;
      record.suspensionCount = Math.min(100_000, record.suspensionCount + 1);
    }
  }
  Object.defineProperty(state.sources, sourceId, { value: record, writable: true, configurable: true, enumerable: true });
  return normalizeSourceGovernance(state);
}

export function sourceGovernanceProfile(input: SourceGovernanceState, sourceId: string, nowMs = Date.now()) {
  const state = normalizeSourceGovernance(input);
  const record = state.sources[sourceId] || sourceRecord(null);
  const suspended = record.suspendedUntil !== null && record.suspendedUntil > nowMs;
  const reliability = record.attempts ? record.successes / record.attempts : null;
  const probation = !suspended && record.suspensionCount > 0 && record.consecutiveSuccesses < 3;
  const tier = suspended ? 'suspended' as const : probation ? 'probation' as const
    : record.consecutiveFailures >= 3 || reliability !== null && record.attempts >= 4 && reliability < 0.65
      ? 'degraded' as const : record.attempts >= 10 && reliability !== null && reliability >= 0.9 ? 'trusted' as const : 'normal' as const;
  const qualityWeight = tier === 'trusted' ? 1.25 : tier === 'degraded' ? 0.5 : tier === 'probation' ? 0.65 : tier === 'suspended' ? 0.2 : 1;
  const intervalMultiplier = tier === 'trusted' ? 0.75 : tier === 'degraded' ? 2 : tier === 'probation' ? 1.5 : tier === 'suspended' ? 6 : 1;
  return { tier, qualityWeight, intervalMultiplier, suspendedUntil: record.suspendedUntil,
    suspended, reliability, attempts: record.attempts, successes: record.successes, failures: record.failures,
    consecutiveFailures: record.consecutiveFailures, consecutiveSuccesses: record.consecutiveSuccesses,
    lastOutcomeAt: record.lastOutcomeAt || null, lastSuccessAt: record.lastSuccessAt,
    suspensionCount: record.suspensionCount };
}

export function forgetSourceGovernance(input: SourceGovernanceState, sourceId: string): SourceGovernanceState {
  if (!validId(sourceId)) return input;
  const state = normalizeSourceGovernance(input);
  delete state.sources[sourceId];
  return state;
}

export const SOURCE_GOVERNANCE_LIMITS = Object.freeze({ sources: SOURCE_LIMIT, failureLimit: FAILURE_LIMIT,
  suspensionMs: FAILURE_SUSPENSION_MS });

export interface DuplicateSourcePlan { version: 1; expiresAt: number; keepId: string; removeId: string; keepSnapshotHash: string; removeSnapshotHash: string }

function encode(value: Uint8Array) {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function signPlan(secret: string, body: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))));
}

export function duplicateSourcePairs(rows: Array<{ id: string; name: string; url: string; node_ids: string }>) {
  const canonical = (raw: string) => {
    try {
      const url = new URL(raw);
      url.hash = '';
      if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) url.port = '';
      url.hostname = url.hostname.toLowerCase();
      return url.href;
    } catch { return ''; }
  };
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = canonical(row.url);
    if (!key) continue;
    const group = groups.get(key) || [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].flatMap(([, group]) => group.length > 1
    ? [{ sources: group.sort((a, b) => a.id.localeCompare(b.id)).map(({ id, name, node_ids }) => ({ id, name, nodeCount: parseIds(node_ids).length })) }]
    : []);
}

function parseIds(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) && value.length <= 5000 && value.every(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)) ? value : [];
  } catch { return []; }
}

function parseMembershipSnapshot(raw: unknown): string[] | null {
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || value.length > 5000 || value.some(id => typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) ||
        new Set(value).size !== value.length) return null;
    return value;
  } catch { return null; }
}

type SourceSnapshot = { id: string; url: string; node_ids: string };

async function hashSourceSnapshot(source: SourceSnapshot): Promise<string> {
  const value = JSON.stringify([source.url, source.node_ids]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sealDuplicateSourcePlan(keep: SourceSnapshot, remove: SourceSnapshot, secret: string, nowMs = Date.now()) {
  if (!secret || secret.length < 32 || !validId(keep.id) || !validId(remove.id) || keep.id === remove.id) throw new PublicError('重复来源计划无效');
  const beforeKeepIds = parseMembershipSnapshot(keep.node_ids), beforeRemoveIds = parseMembershipSnapshot(remove.node_ids);
  if (!beforeKeepIds || !beforeRemoveIds) {
    throw new PublicError('来源节点引用损坏或超限');
  }
  if (new Set([...beforeKeepIds, ...beforeRemoveIds]).size > 5000) throw new PublicError('合并后节点引用超过限制');
  const plan: DuplicateSourcePlan = { version: 1, expiresAt: nowMs + 5 * 60_000, keepId: keep.id, removeId: remove.id,
    keepSnapshotHash: await hashSourceSnapshot(keep), removeSnapshotHash: await hashSourceSnapshot(remove) };
  const body = encode(new TextEncoder().encode(JSON.stringify(plan)));
  return body + '.' + await signPlan(secret, body);
}

export async function readDuplicateSourcePlan(token: unknown, secret: string, nowMs = Date.now()): Promise<DuplicateSourcePlan> {
  if (typeof token !== 'string' || token.length > 4096 || !secret || secret.length < 32) throw new PublicError('重复来源计划无效');
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra || !await safeSignature(await signPlan(secret, body), signature)) throw new PublicError('重复来源计划签名无效');
  let plan: DuplicateSourcePlan;
  try { plan = JSON.parse(new TextDecoder().decode(decode(body))) as DuplicateSourcePlan; }
  catch { throw new PublicError('重复来源计划无效'); }
  if (plan.version !== 1 || !validTimestamp(plan.expiresAt) || plan.expiresAt <= nowMs || !validId(plan.keepId) || !validId(plan.removeId) ||
      plan.keepId === plan.removeId || !/^[a-f0-9]{64}$/.test(plan.keepSnapshotHash) || !/^[a-f0-9]{64}$/.test(plan.removeSnapshotHash)) {
    throw new PublicError('重复来源计划过期或无效');
  }
  return plan;
}

export async function resolveDuplicateSourcePlan(plan: DuplicateSourcePlan, keep: SourceSnapshot, remove: SourceSnapshot) {
  if (keep.id !== plan.keepId || remove.id !== plan.removeId) throw new PublicError('订阅来源已变化，请重新生成合并计划');
  const beforeKeepIds = parseMembershipSnapshot(keep.node_ids), beforeRemoveIds = parseMembershipSnapshot(remove.node_ids);
  if (!beforeKeepIds || !beforeRemoveIds) throw new PublicError('来源节点引用损坏或超限');
  if (await hashSourceSnapshot(keep) !== plan.keepSnapshotHash || await hashSourceSnapshot(remove) !== plan.removeSnapshotHash) {
    throw new PublicError('订阅来源已变化，请重新生成合并计划');
  }
  const mergedIds = [...new Set([...beforeKeepIds, ...beforeRemoveIds])];
  if (mergedIds.length > 5000) throw new PublicError('合并后节点引用超过限制');
  return { beforeKeep: keep.node_ids, beforeRemove: remove.node_ids, afterKeep: JSON.stringify(mergedIds) };
}

async function safeSignature(a: string, b: string) {
  try {
    if (a.length !== b.length) return false;
    const left = decode(a), right = decode(b);
    if (left.length !== right.length) return false;
    let diff = 0;
    for (let index = 0; index < left.length; index++) diff |= left[index] ^ right[index];
    return diff === 0;
  } catch { return false; }
}
