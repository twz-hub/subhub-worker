import { AppSignal, PublicError, randomHex, textEncoder } from './util';
import type { SubscriptionTarget } from './subscription-distribution';

export const SIGNED_LINK_MIN_TTL_SECONDS = 60;
export const SIGNED_LINK_MAX_TTL_SECONDS = 86_400;
const formats = ['clash', 'singbox', 'base64', 'links'];
const tokenPattern = /^(?:uk-[a-f0-9]{48}|sk-[\w-]{16,128})$/;
const signatureKeys = ['sv', 'exp', 'nonce', 'sig'];

export interface SignedSubscriptionClaims { nonce: string; expiresAt: number; target: SubscriptionTarget }
export interface IssuedSignedSubscription extends SignedSubscriptionClaims { urlPath: string }

async function signingKey(secret: string | undefined) {
  if (!secret || secret.length < 32 || secret.startsWith('replace-')) throw new AppSignal('CONFIG_SESSION_SECRET');
  return crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function message(token: string, target: string, exp: string, nonce: string): ArrayBuffer {
  return textEncoder.encode(['subhub:signed-subscription:v1', token, target, exp, nonce].join('\n')).buffer as ArrayBuffer;
}

export function isSignedSubscriptionRequest(url: URL): boolean {
  return signatureKeys.some(key => url.searchParams.has(key));
}

export async function issueSignedSubscription(secret: string | undefined, token: string, target: SubscriptionTarget,
  ttlSeconds: number, nowMs = Date.now()): Promise<IssuedSignedSubscription> {
  if (!tokenPattern.test(token) || !formats.includes(target) || !Number.isInteger(ttlSeconds) ||
      ttlSeconds < SIGNED_LINK_MIN_TTL_SECONDS || ttlSeconds > SIGNED_LINK_MAX_TTL_SECONDS ||
      !Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('签名订阅参数无效');
  const exp = String(Math.floor(nowMs / 1000) + ttlSeconds), nonce = randomHex(16);
  const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), message(token, target, exp, nonce));
  const sig = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
  const query = new URLSearchParams({ target, sv: '1', exp, nonce, sig });
  return { target, nonce, expiresAt: Number(exp) * 1000, urlPath: '/sub/' + token + '?' + query };
}

export async function verifySignedSubscription(secret: string | undefined, token: string, url: URL,
  nowMs = Date.now()): Promise<SignedSubscriptionClaims | null> {
  if (!tokenPattern.test(token) || !Number.isSafeInteger(nowMs) || nowMs < 0) return null;
  let invalid = false;
  url.searchParams.forEach((_value, key) => {
    if (!['target', ...signatureKeys].includes(key) || url.searchParams.getAll(key).length !== 1) invalid = true;
  });
  const target = url.searchParams.get('target') || '', exp = url.searchParams.get('exp') || '';
  const nonce = url.searchParams.get('nonce') || '', sig = url.searchParams.get('sig') || '';
  if (invalid || url.searchParams.get('sv') !== '1' || !formats.includes(target) || !/^[1-9]\d{0,12}$/.test(exp) ||
      !/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(sig)) return null;
  const expiresAt = Number(exp) * 1000;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowMs || expiresAt > nowMs + SIGNED_LINK_MAX_TTL_SECONDS * 1000) return null;
  const signature = Uint8Array.from(sig.match(/../g)!, byte => parseInt(byte, 16));
  const valid = await crypto.subtle.verify('HMAC', await signingKey(secret), signature.buffer as ArrayBuffer, message(token, target, exp, nonce));
  return valid ? { target: target as SubscriptionTarget, nonce, expiresAt } : null;
}
