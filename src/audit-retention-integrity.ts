import { readAuditRetentionPolicy, type AuditRetentionPolicy } from './audit-retention';
import { AUDIT_RETENTION_HISTORY_LIMITS, readAuditRetentionHistory, type AuditRetentionHistoryState } from './audit-retention-history';
import { PublicError, sha256 } from './util';

type IntegrityIssue = 'INVALID_POLICY' | 'INVALID_LEDGER' | 'MISSING_HISTORY' | 'TRUNCATED_HISTORY' |
  'BROKEN_TRANSITION' | 'POLICY_MISMATCH' | 'MISSING_CHECKSUM' | 'CHECKSUM_MISMATCH';

export interface AuditRetentionIntegrity {
  integrity: 'empty' | 'unsealed' | 'verified' | 'invalid';
  issue: IntegrityIssue | null;
  sequence: number;
  retainedEntries: number;
  partial: boolean;
  policyRevision: number;
  sha256: string | null;
}

function ledgerDigest(state: AuditRetentionHistoryState, policy: AuditRetentionPolicy) {
  const rows = state.entries.map(entry => [entry.id, entry.at, entry.policyRevision, entry.previousMaxAgeDays,
    entry.maxAgeDays, entry.expectedSequence, entry.entriesBeforeApply, entry.prunedEntries, entry.retainedEntries]);
  return sha256(JSON.stringify(['subhub-retention-ledger-v2', policy.revision, policy.maxAgeDays, state.sequence, rows]));
}

function checkTransitions(state: AuditRetentionHistoryState, policy: AuditRetentionPolicy): IntegrityIssue | null {
  if (state.sequence !== policy.revision || state.entries.length !== Math.min(state.sequence, AUDIT_RETENTION_HISTORY_LIMITS.entries)) {
    return state.entries.length !== Math.min(state.sequence, AUDIT_RETENTION_HISTORY_LIMITS.entries) ? 'TRUNCATED_HISTORY' : 'POLICY_MISMATCH';
  }
  let previous: AuditRetentionHistoryState['entries'][number] | undefined;
  for (const entry of state.entries) {
    if (entry.policyRevision !== entry.id || previous && (entry.policyRevision !== previous.policyRevision + 1 ||
        entry.previousMaxAgeDays !== previous.maxAgeDays || entry.expectedSequence < previous.expectedSequence)) {
      return 'BROKEN_TRANSITION';
    }
    previous = entry;
  }
  if (previous && (previous.policyRevision !== policy.revision || previous.maxAgeDays !== policy.maxAgeDays)) {
    return 'POLICY_MISMATCH';
  }
  return null;
}

export async function sealAuditRetentionLedger(state: AuditRetentionHistoryState, policy: AuditRetentionPolicy) {
  if (!state.entries.length || checkTransitions(state, policy)) throw new PublicError('审计保留策略账本存储损坏');
  return { ledger: { ...state, version: 2 as const }, checksum: await ledgerDigest(state, policy) };
}

export async function verifyAuditRetentionLedger(input: unknown, policyInput: unknown, checksum: unknown, nowMs = Date.now()) {
  const { policy, degraded } = readAuditRetentionPolicy(policyInput);
  const sealed = !!input && typeof input === 'object' && !Array.isArray(input) && 'version' in input && input.version === 2;
  const read = readAuditRetentionHistory(sealed ? { ...input, version: 1 } : input, nowMs);
  const { state } = read;
  const report: AuditRetentionIntegrity = { integrity: 'invalid', issue: null, sequence: state.sequence,
    retainedEntries: state.entries.length, partial: read.partial, policyRevision: policy.revision, sha256: null };
  const invalid = (issue: IntegrityIssue) => ({ report: { ...report, issue }, state: null });
  if (degraded) return invalid('INVALID_POLICY');
  if (read.degraded) return invalid('INVALID_LEDGER');
  if (!state.sequence && (checksum !== undefined || sealed)) return invalid('MISSING_HISTORY');
  const issue = checkTransitions(state, policy);
  if (issue) return invalid(issue);
  if (!sealed && checksum === undefined) {
    report.integrity = state.sequence || policy.revision ? 'unsealed' : 'empty';
    return { report, state };
  }
  if (checksum === undefined) return invalid('MISSING_CHECKSUM');
  if (!sealed || typeof checksum !== 'string' || checksum !== await ledgerDigest(state, policy)) return invalid('CHECKSUM_MISMATCH');
  report.integrity = 'verified';
  report.sha256 = checksum;
  return { report, state };
}
