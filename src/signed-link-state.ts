import { PublicError } from './util';
import { SIGNED_LINK_MAX_TTL_SECONDS, type SignedSubscriptionClaims } from './signed-subscriptions';

export const SIGNED_LINK_CAPACITY = 1024;
export interface SignedLinksState { version: 1; active: Record<string, number> }
const validNonce = (value: string) => /^[a-f0-9]{32}$/.test(value);

export function normalizeSignedLinks(input: unknown, nowMs = Date.now()): SignedLinksState {
  const state = { version: 1 as const, active: Object.create(null) as Record<string, number> };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 || !raw.active || typeof raw.active !== 'object' || Array.isArray(raw.active)) return state;
  const entries = Object.entries(raw.active).filter(([nonce, expiry]) => validNonce(nonce) &&
    Number.isSafeInteger(expiry) && Number(expiry) > nowMs && Number(expiry) <= nowMs + SIGNED_LINK_MAX_TTL_SECONDS * 1000);
  if (entries.length > SIGNED_LINK_CAPACITY) return state;
  for (const [nonce, expiry] of entries) state.active[nonce] = Number(expiry);
  return state;
}

export function registerSignedLink(input: SignedLinksState, claims: SignedSubscriptionClaims, nowMs = Date.now()): SignedLinksState {
  const state = normalizeSignedLinks(input, nowMs);
  if (!validNonce(claims.nonce) || !Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= nowMs ||
      claims.expiresAt > nowMs + SIGNED_LINK_MAX_TTL_SECONDS * 1000) throw new PublicError('签名订阅参数无效');
  if (Object.hasOwn(state.active, claims.nonce) || Object.keys(state.active).length >= SIGNED_LINK_CAPACITY) {
    throw new PublicError('签名订阅容量已满，请撤销或等待已有链接到期');
  }
  state.active[claims.nonce] = claims.expiresAt;
  return state;
}

export function revokeSignedLink(input: SignedLinksState, nonce: string, nowMs = Date.now()): SignedLinksState {
  if (!validNonce(nonce)) throw new PublicError('签名订阅标识无效');
  const state = normalizeSignedLinks(input, nowMs);
  delete state.active[nonce];
  return state;
}

export function isSignedLinkActive(state: SignedLinksState, claims: SignedSubscriptionClaims, nowMs = Date.now()): boolean {
  return validNonce(claims.nonce) && Object.hasOwn(state.active, claims.nonce) &&
    state.active[claims.nonce] === claims.expiresAt && claims.expiresAt > nowMs;
}
