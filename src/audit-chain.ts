import type { AuditEntry } from './audit-log';

export const AUDIT_CHAIN_GENESIS = '0'.repeat(64);
export const AUDIT_CHAIN_VERIFY_SEGMENT_SIZE = 64;

export interface ChainedAuditEntry extends AuditEntry { previousHash: string; hash: string }

export interface AuditChainRangeVerification {
  fromIndex: number;
  throughIndex: number;
  prefixVerified: boolean;
  globalHeadChecked: boolean;
  globalHeadMatches: boolean;
  selectedEntries: number;
  verifiedPrefixEntries: number;
}

export interface AuditChainVerificationRange { fromId: number; throughId: number }

export interface AuditChainVerificationReport {
  integrity: 'verified' | 'partial' | 'invalid';
  chainEntries: number;
  retainedEntries: number;
  head: string;
  rangeIntegrity?: 'verified' | 'invalid';
  globalHeadChecked?: boolean;
  range?: AuditChainVerificationRange & { entries: number };
  verifiedPrefixEntries?: number;
  retainedMatches?: boolean;
}

function canonical(entry: AuditEntry) {
  return JSON.stringify([entry.id, entry.at, entry.action, entry.status, entry.actor, entry.outcome]);
}

async function digest(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashAuditEntry(entry: AuditEntry, previousHash: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(previousHash)) throw new TypeError('invalid audit chain predecessor');
  return digest(`subhub-audit-chain-v1\n${previousHash}\n${canonical(entry)}`);
}

export async function appendChainedAuditEntry(entries: ChainedAuditEntry[], entry: AuditEntry,
  anchorHash = AUDIT_CHAIN_GENESIS): Promise<ChainedAuditEntry> {
  const previousHash = entries.at(-1)?.hash ?? anchorHash;
  if (!/^[a-f0-9]{64}$/.test(previousHash)) throw new TypeError('invalid audit chain head');
  return { ...entry, previousHash, hash: await hashAuditEntry(entry, previousHash) };
}

export async function verifyAuditChain(entries: ChainedAuditEntry[], expectedHead?: string,
  anchorHash = AUDIT_CHAIN_GENESIS): Promise<boolean> {
  if (!Array.isArray(entries) || !/^[a-f0-9]{64}$/.test(anchorHash) ||
      expectedHead !== undefined && !/^[a-f0-9]{64}$/.test(expectedHead)) return false;
  let previousHash = anchorHash;
  let previousId = 0;
  try {
    for (let segmentStart = 0; segmentStart < entries.length; segmentStart += AUDIT_CHAIN_VERIFY_SEGMENT_SIZE) {
      const segmentEnd = Math.min(entries.length, segmentStart + AUDIT_CHAIN_VERIFY_SEGMENT_SIZE);
      for (let index = segmentStart; index < segmentEnd; index++) {
        const entry = entries[index];
        if (!entry || !Number.isSafeInteger(entry.id) || entry.id <= previousId ||
            entry.previousHash !== previousHash || !/^[a-f0-9]{64}$/.test(entry.hash)) return false;
        previousId = entry.id;
        const computed = await hashAuditEntry(entry, previousHash);
        if (computed !== entry.hash) return false;
        previousHash = entry.hash;
      }
      if (segmentEnd < entries.length) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } catch {
    return false;
  }
  return expectedHead === undefined || expectedHead === previousHash;
}

export async function verifyAuditChainRange(entries: ChainedAuditEntry[], expectedHead: string,
  anchorHash: string, fromId: number, throughId: number, maximumEntries: number): Promise<AuditChainRangeVerification | null> {
  if (!Array.isArray(entries) || !Number.isSafeInteger(fromId) || fromId < 1 ||
      !Number.isSafeInteger(throughId) || throughId < fromId || !Number.isSafeInteger(maximumEntries) || maximumEntries < 1) {
    return null;
  }
  const fromIndex = entries.findIndex(entry => Boolean(entry && typeof entry === 'object' && entry.id === fromId));
  const throughIndex = entries.findIndex(entry => Boolean(entry && typeof entry === 'object' && entry.id === throughId));
  if (fromIndex < 0 || throughIndex < fromIndex) return null;
  const prefix = entries.slice(0, throughIndex + 1);
  const prefixHead = prefix.at(-1)?.hash;
  const prefixVerified = entries.length <= maximumEntries && typeof prefixHead === 'string' &&
    await verifyAuditChain(prefix, prefixHead, anchorHash);
  const globalHeadChecked = throughIndex === entries.length - 1;
  return { fromIndex, throughIndex, prefixVerified,
    globalHeadChecked, globalHeadMatches: globalHeadChecked && prefixHead === expectedHead,
    selectedEntries: throughIndex - fromIndex + 1, verifiedPrefixEntries: throughIndex + 1 };
}
