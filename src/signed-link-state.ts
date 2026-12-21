import { PublicError } from './util';
import { SIGNED_LINK_MAX_TTL_SECONDS, SIGNED_LINK_MIN_TTL_SECONDS, type SignedSubscriptionClaims } from './signed-subscriptions';
import type { SubscriptionTarget } from './subscription-distribution';

export const SIGNED_LINK_CAPACITY = 1024;
export const SIGNED_LINK_STATE_MAX_BYTES = 262_144;
export type SignedLinkTarget = SubscriptionTarget;
export interface SignedLinkRecord {
  expiresAt: number;
  target: SignedLinkTarget | null;
  tokenSha256: string | null;
  issuedAt: number | null;
}
export interface SignedLinksState { version: 2; revision: number; active: Record<string, SignedLinkRecord> }
export interface SignedLinkRevocationPreview {
  version: 1;
  scope: 'signed_subscription_link_revocation';
  stateRevision: number;
  activeCount: number;
  byTarget: Record<SignedLinkTarget, number>;
  earliestExpiresAt: number | null;
  latestExpiresAt: number | null;
  unattributedLegacyActiveCount: number;
}
export interface SignedLinkRevocationApplied {
  conflict: false;
  changed: boolean;
  revoked: number;
  stateRevision: number;
  preview: SignedLinkRevocationPreview;
  state: SignedLinksState;
}
export type SignedLinkRevocationResult = SignedLinkRevocationApplied | { conflict: true; preview: SignedLinkRevocationPreview };
export type SignedLinkRevocationResponse = { conflict: true; preview: SignedLinkRevocationPreview } |
  Omit<SignedLinkRevocationApplied, 'state'>;

export class SignedLinksStorageCorruptionError extends PublicError {
  constructor() { super('签名订阅状态损坏，拒绝读写'); }
}

const validNonce = (value: string) => /^[a-f0-9]{32}$/.test(value);
const validDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const targets = new Set<SubscriptionTarget>(['clash', 'singbox', 'base64', 'links']);
const encoder = new TextEncoder();

function invalid(): never { throw new SignedLinksStorageCorruptionError(); }

function validTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function validateRecord(value: unknown, nowMs: number): SignedLinkRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'expiresAt,issuedAt,target,tokenSha256' || !validTime(record.expiresAt)) return null;
  if (record.expiresAt > nowMs + SIGNED_LINK_MAX_TTL_SECONDS * 1000) return null;
  const legacy = record.target === null && record.tokenSha256 === null && record.issuedAt === null;
  const bound = typeof record.target === 'string' && targets.has(record.target as SubscriptionTarget) &&
    validDigest(record.tokenSha256) && validTime(record.issuedAt) && Number(record.issuedAt) <= nowMs &&
    Number(record.expiresAt) > Number(record.issuedAt) &&
    Number(record.expiresAt) - Number(record.issuedAt) >= SIGNED_LINK_MIN_TTL_SECONDS * 1000 - 999 &&
    Number(record.expiresAt) - Number(record.issuedAt) <= SIGNED_LINK_MAX_TTL_SECONDS * 1000;
  if (!legacy && !bound) return null;
  return legacy ? { expiresAt: Number(record.expiresAt), target: null, tokenSha256: null, issuedAt: null }
    : { expiresAt: Number(record.expiresAt), target: record.target as SignedLinkTarget,
      tokenSha256: record.tokenSha256 as string, issuedAt: Number(record.issuedAt) };
}

function stateContainer(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  let serialized: string;
  try { serialized = JSON.stringify(input); } catch { return invalid(); }
  if (typeof serialized !== 'string' || encoder.encode(serialized).byteLength > SIGNED_LINK_STATE_MAX_BYTES) return invalid();
  return input as Record<string, unknown>;
}

function emptyState(): SignedLinksState {
  return { version: 2, revision: 0, active: Object.create(null) as Record<string, SignedLinkRecord> };
}

export function normalizeSignedLinks(input: unknown, nowMs = Date.now()): SignedLinksState {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return invalid();
  if (input === undefined) return emptyState();
  const raw = stateContainer(input);
  const state = emptyState();
  if (raw.version === 1) {
    if (Object.keys(raw).sort().join(',') !== 'active,version' || !raw.active || typeof raw.active !== 'object' || Array.isArray(raw.active)) return invalid();
    const entries = Object.entries(raw.active as Record<string, unknown>);
    if (entries.length > SIGNED_LINK_CAPACITY) return invalid();
    let expiredCount = 0;
    for (const [nonce, expiry] of entries) {
      if (!validNonce(nonce) || !validTime(expiry) || Number(expiry) > nowMs + SIGNED_LINK_MAX_TTL_SECONDS * 1000) return invalid();
      if (Number(expiry) > nowMs) state.active[nonce] = { expiresAt: Number(expiry), target: null, tokenSha256: null, issuedAt: null };
      else expiredCount++;
    }
    state.revision = expiredCount;
    return state;
  }
  if (raw.version !== 2 || Object.keys(raw).sort().join(',') !== 'active,revision,version' ||
      !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 0 || !raw.active ||
      typeof raw.active !== 'object' || Array.isArray(raw.active)) return invalid();
  const entries = Object.entries(raw.active as Record<string, unknown>);
  if (entries.length > SIGNED_LINK_CAPACITY) return invalid();
  state.revision = Number(raw.revision);
  let expiredCount = 0;
  for (const [nonce, inputRecord] of entries) {
    if (!validNonce(nonce)) return invalid();
    const record = validateRecord(inputRecord, nowMs);
    if (!record) return invalid();
    if (record.expiresAt > nowMs) state.active[nonce] = record;
    else expiredCount++;
  }
  if (state.revision > Number.MAX_SAFE_INTEGER - expiredCount) return invalid();
  state.revision += expiredCount;
  return state;
}

export function registerSignedLink(input: SignedLinksState, claims: SignedSubscriptionClaims, tokenSha256: string,
  nowMs = Date.now()): SignedLinksState {
  const state = normalizeSignedLinks(input, nowMs);
  if (!validNonce(claims.nonce) || !validTime(claims.expiresAt) || claims.expiresAt <= nowMs ||
      claims.expiresAt > nowMs + SIGNED_LINK_MAX_TTL_SECONDS * 1000 || !targets.has(claims.target) || !validDigest(tokenSha256)) {
    throw new PublicError('签名订阅参数无效');
  }
  if (Object.hasOwn(state.active, claims.nonce) || Object.keys(state.active).length >= SIGNED_LINK_CAPACITY) {
    throw new PublicError('签名订阅容量已满，请撤销或等待已有链接到期');
  }
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new SignedLinksStorageCorruptionError();
  state.active[claims.nonce] = { expiresAt: claims.expiresAt, target: claims.target, tokenSha256, issuedAt: nowMs };
  state.revision++;
  return state;
}

export function revokeSignedLink(input: SignedLinksState, nonce: string, nowMs = Date.now()): SignedLinksState {
  if (!validNonce(nonce)) throw new PublicError('签名订阅标识无效');
  const state = normalizeSignedLinks(input, nowMs);
  if (Object.hasOwn(state.active, nonce)) {
    if (state.revision >= Number.MAX_SAFE_INTEGER) throw new SignedLinksStorageCorruptionError();
    delete state.active[nonce];
    state.revision++;
  }
  return state;
}

export function previewSignedLinkRevocation(input: SignedLinksState, tokenSha256: string,
  nowMs = Date.now()): SignedLinkRevocationPreview {
  if (!validDigest(tokenSha256)) throw new PublicError('签名订阅令牌摘要无效');
  const state = normalizeSignedLinks(input, nowMs);
  const entries = Object.entries(state.active);
  const matched = entries.filter(([, record]) => record.tokenSha256 === tokenSha256 && record.target !== null && record.issuedAt !== null);
  const expiries = matched.map(([, record]) => record.expiresAt).sort((left, right) => left - right);
  const byTarget: Record<SignedLinkTarget, number> = { clash: 0, singbox: 0, base64: 0, links: 0 };
  for (const [, record] of matched) byTarget[record.target!]++;
  return { version: 1, scope: 'signed_subscription_link_revocation', stateRevision: state.revision,
    activeCount: matched.length, byTarget,
    earliestExpiresAt: expiries[0] ?? null, latestExpiresAt: expiries.at(-1) ?? null,
    unattributedLegacyActiveCount: entries.filter(([, record]) => record.tokenSha256 === null).length };
}

export function revokeSignedLinksForToken(input: SignedLinksState, tokenSha256: string, expectedRevision: number,
  expectedCount: number, nowMs = Date.now()): SignedLinkRevocationResult {
  const state = normalizeSignedLinks(input, nowMs);
  const preview = previewSignedLinkRevocation(state, tokenSha256, nowMs);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !Number.isSafeInteger(expectedCount) || expectedCount < 0 ||
      preview.stateRevision !== expectedRevision || preview.activeCount !== expectedCount) return { conflict: true, preview };
  const next = { ...state, active: Object.assign(Object.create(null), state.active) as Record<string, SignedLinkRecord> };
  for (const [nonce, record] of Object.entries(next.active)) if (record.tokenSha256 === tokenSha256) delete next.active[nonce];
  const changed = preview.activeCount > 0;
  if (changed) {
    if (next.revision >= Number.MAX_SAFE_INTEGER) throw new SignedLinksStorageCorruptionError();
    next.revision++;
  }
  return { conflict: false, changed, revoked: preview.activeCount, stateRevision: next.revision,
    preview: previewSignedLinkRevocation(next, tokenSha256, nowMs), state: next };
}

export function isSignedLinkActive(state: SignedLinksState, claims: SignedSubscriptionClaims, nowMs = Date.now()): boolean {
  if (!validNonce(claims.nonce)) return false;
  const normalized = normalizeSignedLinks(state, nowMs);
  const record = normalized.active[claims.nonce];
  return Boolean(record && record.expiresAt === claims.expiresAt && record.expiresAt > nowMs);
}
