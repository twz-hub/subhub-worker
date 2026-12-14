import { PublicError, sha256 } from './util';

export const FAILED_NODE_CLEANUP_LIMITS = Object.freeze({ nodes: 5000, subscriptions: 100, deleteBatch: 500,
  maxAgeHours: 24 * 365, maxFailStreak: 9999 });
const DAY_MS = 86_400_000;

export interface FailedNodeCleanupPolicy {
  minFailStreak: number;
  minDeadHours: number;
  maxDeletes: number;
  includePinned: boolean;
  includeManual: boolean;
}

export interface FailedNodeCleanupNode {
  id: string;
  fingerprint: string;
  status: string;
  fail_streak: number;
  last_check: string | null;
  source: string;
  pinned: boolean | number;
}

export interface FailedNodeCleanupCandidate {
  id: string;
  snapshotKey: string;
  reason: 'stale_failed_node' | 'redundant_failed_identity';
}

export interface FailedNodeCleanupPlan {
  version: 1;
  scope: 'failed_node_cleanup_plan';
  dryRun: true;
  policy: FailedNodeCleanupPolicy;
  candidates: FailedNodeCleanupCandidate[];
  retained: Array<{ id: string; reason: 'not_failed' | 'insufficient_failures' | 'too_recent' | 'pinned' |
    'manual_source' | 'source_referenced' | 'invalid_evidence' | 'identity_keeper' | 'batch_limit' }>;
}

export interface ConfirmedFailedNodeCleanup {
  version: 1;
  expiresAt: number;
  candidates: Array<FailedNodeCleanupCandidate & { nodeSnapshot: FailedNodeCleanupNode }>;
  subscriptionSnapshot: string;
}

const invalid = () => new PublicError('失效节点清理参数无效');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const validFingerprint = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value);
const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

export function normalizeFailedNodeCleanupPolicy(input: unknown = undefined): FailedNodeCleanupPolicy {
  const raw = input === undefined ? {} : input;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).some(key => !['minFailStreak', 'minDeadHours', 'maxDeletes', 'includePinned', 'includeManual'].includes(key))) {
    throw invalid();
  }
  const value = raw as Record<string, unknown>;
  const minFailStreak = value.minFailStreak === undefined ? 3 : value.minFailStreak;
  const minDeadHours = value.minDeadHours === undefined ? 72 : value.minDeadHours;
  const maxDeletes = value.maxDeletes === undefined ? 100 : value.maxDeletes;
  for (const [number, minimum, maximum] of [[minFailStreak, 1, FAILED_NODE_CLEANUP_LIMITS.maxFailStreak],
    [minDeadHours, 1, FAILED_NODE_CLEANUP_LIMITS.maxAgeHours], [maxDeletes, 1, FAILED_NODE_CLEANUP_LIMITS.deleteBatch]] as const) {
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < minimum || number > maximum) throw invalid();
  }
  if (typeof minFailStreak !== 'number' || typeof minDeadHours !== 'number' || typeof maxDeletes !== 'number') throw invalid();
  if (Object.hasOwn(value, 'includeReferenced')) throw invalid();
  for (const flag of ['includePinned', 'includeManual'] as const) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean') throw invalid();
  }
  return { minFailStreak, minDeadHours, maxDeletes, includePinned: value.includePinned === true,
    includeManual: value.includeManual === true };
}

function validTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64 || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)?$/i.test(value)) return null;
  const text = value.replace(' ', 'T');
  const timestamp = Date.parse(text + (/(?:Z|[+-]\d\d:\d\d)$/i.test(text) ? '' : '+08:00'));
  return Number.isFinite(timestamp) ? timestamp : null;
}

function normalizeNode(value: unknown): FailedNodeCleanupNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const node = value as Record<string, unknown>;
  if (!validId(node.id) || !validFingerprint(node.fingerprint) || typeof node.status !== 'string' || node.status.length > 32 ||
      !Number.isSafeInteger(node.fail_streak) || Number(node.fail_streak) < 0 || Number(node.fail_streak) > FAILED_NODE_CLEANUP_LIMITS.maxFailStreak ||
      node.last_check !== null && node.last_check !== undefined && (typeof node.last_check !== 'string' || node.last_check.length > 64) ||
      typeof node.source !== 'string' || node.source.length > 256 || ![true, false, 0, 1].includes(node.pinned as boolean | number)) throw invalid();
  return { id: node.id, fingerprint: node.fingerprint.toLowerCase(), status: node.status,
    fail_streak: Number(node.fail_streak), last_check: (node.last_check ?? null) as string | null,
    source: node.source, pinned: node.pinned as boolean | number };
}

export async function planFailedNodeCleanup(input: unknown, policyInput?: unknown, nowMs = Date.now()): Promise<FailedNodeCleanupPlan> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some(key => !['nodes', 'subscriptions'].includes(key)) || !Array.isArray(raw.nodes) ||
      raw.nodes.length > FAILED_NODE_CLEANUP_LIMITS.nodes || !Array.isArray(raw.subscriptions) ||
      raw.subscriptions.length > FAILED_NODE_CLEANUP_LIMITS.subscriptions || !Number.isSafeInteger(nowMs) || nowMs < 0) throw invalid();
  const policy = normalizeFailedNodeCleanupPolicy(policyInput);
  const nodes = raw.nodes.map(normalizeNode), ids = new Set<string>();
  for (const node of nodes) { if (ids.has(node.id)) throw invalid(); ids.add(node.id); }
  const references = new Set<string>();
  for (const subscription of raw.subscriptions) {
    if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription) ||
        !Array.isArray((subscription as Record<string, unknown>).node_ids) ||
        ((subscription as Record<string, unknown>).node_ids as unknown[]).length > FAILED_NODE_CLEANUP_LIMITS.nodes) throw invalid();
    const nodeIds = (subscription as Record<string, unknown>).node_ids as unknown[];
    if (nodeIds.some(id => !validId(id))) throw invalid();
    for (const id of nodeIds) references.add(id as string);
  }

  const retained: FailedNodeCleanupPlan['retained'] = [], eligible: Array<{ node: FailedNodeCleanupNode; reason: FailedNodeCleanupCandidate['reason'];
    checkedAt: number }> = [];
  for (const node of nodes) {
    const at = validTimestamp(node.last_check);
    let reason: FailedNodeCleanupPlan['retained'][number]['reason'] | null = null;
    if (node.status !== 'dead') reason = 'not_failed';
    else if (node.fail_streak < policy.minFailStreak) reason = 'insufficient_failures';
    else if (at === null) reason = 'invalid_evidence';
    else if (at > nowMs || nowMs - at < policy.minDeadHours * 3_600_000) reason = 'too_recent';
    else if (node.pinned && !policy.includePinned) reason = 'pinned';
    else if (node.source === 'manual' && !policy.includeManual) reason = 'manual_source';
    else if (references.has(node.id)) reason = 'source_referenced';
    if (reason) { retained.push({ id: node.id, reason }); continue; }
    eligible.push({ node, reason: 'stale_failed_node', checkedAt: at! });
  }

  const allByIdentity = new Map<string, FailedNodeCleanupNode[]>();
  for (const node of nodes) {
    const group = allByIdentity.get(node.fingerprint) || [];
    group.push(node); allByIdentity.set(node.fingerprint, group);
  }
  const eligibleById = new Map(eligible.map(row => [row.node.id, row]));
  for (const members of allByIdentity.values()) {
    if (members.length < 2 || !members.every(member => eligibleById.has(member.id))) continue;
    const keeper = [...members].sort((left, right) => left.fail_streak - right.fail_streak ||
      (validTimestamp(right.last_check) ?? 0) - (validTimestamp(left.last_check) ?? 0) || compare(left.id, right.id))[0];
    eligibleById.delete(keeper.id);
    retained.push({ id: keeper.id, reason: 'identity_keeper' });
  }

  const candidates = [...eligibleById.values()].sort((left, right) => left.checkedAt - right.checkedAt || compare(left.node.id, right.node.id))
    .slice(0, policy.maxDeletes);
  const selectedIds = new Set(candidates.map(row => row.node.id));
  for (const row of eligible) if (!selectedIds.has(row.node.id) && !retained.some(item => item.id === row.node.id)) {
    retained.push({ id: row.node.id, reason: 'batch_limit' });
  }
  const plans = await Promise.all(candidates.map(async ({ node }) => ({ id: node.id,
    reason: (allByIdentity.get(node.fingerprint)?.some(member => member.id !== node.id) ? 'redundant_failed_identity' : 'stale_failed_node') as FailedNodeCleanupCandidate['reason'],
    snapshotKey: await sha256(JSON.stringify([node.id, node.fingerprint, node.status, node.fail_streak, node.last_check,
      node.source, !!node.pinned])) })));
  return { version: 1, scope: 'failed_node_cleanup_plan', dryRun: true, policy, candidates: plans,
    retained: retained.sort((left, right) => compare(left.id, right.id)) };
}

export async function failedNodeCleanupMatchesSnapshot(node: unknown, candidate: FailedNodeCleanupCandidate): Promise<boolean> {
  try {
    const normalized = normalizeNode(node);
    const snapshotKey = await sha256(JSON.stringify([normalized.id, normalized.fingerprint, normalized.status,
      normalized.fail_streak, normalized.last_check, normalized.source, !!normalized.pinned]));
    return normalized.id === candidate.id && snapshotKey === candidate.snapshotKey;
  } catch { return false; }
}

function encode(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function cleanupPlanKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function sealFailedNodeCleanupPlan(plan: ConfirmedFailedNodeCleanup, secret: string): Promise<string> {
  if (!secret || secret.length < 32) throw new PublicError('失效节点清理需要有效会话密钥');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cleanupPlanKey(secret),
    new TextEncoder().encode(JSON.stringify(plan)));
  return `${encode(iv)}.${encode(new Uint8Array(encrypted))}`;
}

export async function readConfirmedFailedNodeCleanupPlan(token: unknown, secret: string, nowMs = Date.now()): Promise<ConfirmedFailedNodeCleanup> {
  if (typeof token !== 'string' || token.length > 200_000 || !secret || secret.length < 32) throw invalid();
  const [encodedIv, encodedPayload] = token.split('.');
  if (!encodedIv || !encodedPayload) throw invalid();
  let plan: unknown;
  try {
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(decode(encodedIv)) },
      await cleanupPlanKey(secret), new Uint8Array(decode(encodedPayload)));
    plan = JSON.parse(new TextDecoder().decode(clear));
  } catch { throw new PublicError('失效节点清理计划签名无效'); }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw invalid();
  const value = plan as Record<string, unknown>;
  if (value.version !== 1 || !Number.isSafeInteger(value.expiresAt) || Number(value.expiresAt) <= nowMs ||
      !Array.isArray(value.candidates) || value.candidates.length > FAILED_NODE_CLEANUP_LIMITS.deleteBatch ||
      typeof value.subscriptionSnapshot !== 'string' || !/^[a-f\d]{64}$/.test(value.subscriptionSnapshot)) throw invalid();
  for (const item of value.candidates) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid();
    const candidate = item as Record<string, unknown>;
    if (!validId(candidate.id) || !validFingerprint(candidate.snapshotKey) ||
        !['stale_failed_node', 'redundant_failed_identity'].includes(String(candidate.reason)) ||
        !candidate.nodeSnapshot || typeof candidate.nodeSnapshot !== 'object' || Array.isArray(candidate.nodeSnapshot) ||
        !await failedNodeCleanupMatchesSnapshot(candidate.nodeSnapshot, candidate as unknown as FailedNodeCleanupCandidate)) throw invalid();
  }
  return value as unknown as ConfirmedFailedNodeCleanup;
}
