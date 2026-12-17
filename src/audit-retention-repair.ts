import { readAuditRetentionPolicy, type AuditRetentionPolicy } from './audit-retention';
import { verifyAuditRetentionLedger } from './audit-retention-integrity';
import type { AuditRetentionHistoryState } from './audit-retention-history';
import { PublicError, sha256 } from './util';

const REPAIR_CHECKPOINT_VERSION = 1;
const MAX_FINGERPRINT_BYTES = 256 * 1024;
const RETENTION_DAYS = [1, 3, 7] as const;
const CHECKPOINT_KEYS = ['ledger', 'checksum', 'policyRevision', 'maxAgeDays'];

export type AuditRetentionLedgerV2 = Omit<AuditRetentionHistoryState, 'version'> & { version: 2 };

export interface AuditRetentionLedgerCheckpoint {
  ledger: AuditRetentionLedgerV2;
  checksum: string;
  policyRevision: number;
  maxAgeDays: typeof RETENTION_DAYS[number];
}

export interface AuditRetentionLedgerRepairPreview {
  dryRun: true;
  repairable: boolean;
  reason: 'ACTIVE_POLICY_INVALID' | 'PRIMARY_ALREADY_VERIFIED' | 'CHECKPOINT_MISSING' | 'CHECKPOINT_INVALID' |
    'CHECKPOINT_POLICY_MISMATCH' | 'VERIFIED_CHECKPOINT_AVAILABLE';
  expectedPolicyRevision: number | null;
  fingerprint: string;
  restoredEntries: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isRetentionDays = (value: unknown): value is typeof RETENTION_DAYS[number] =>
  RETENTION_DAYS.includes(value as typeof RETENTION_DAYS[number]);
const hasExactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function canonicalValue(value: unknown, seen: Set<object>, depth: number): unknown {
  if (depth > 24) throw new PublicError('审计留存修复状态超过安全校验上限');
  if (value === undefined) return ['undefined'];
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : ['number', String(value)];
  if (typeof value !== 'object') return [typeof value, String(value)];
  if (seen.has(value)) throw new PublicError('审计留存修复状态无法安全指纹化');
  seen.add(value);
  try {
    if (Array.isArray(value)) return Array.from({ length: value.length }, (_unused, index) =>
      canonicalValue(value[index], seen, depth + 1));
    if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
        Object.getOwnPropertySymbols(value).length) throw new PublicError('审计留存修复状态无法安全指纹化');
    return Object.keys(value).sort().map(key => [key, canonicalValue(value[key], seen, depth + 1)]);
  } finally {
    seen.delete(value);
  }
}

async function repairFingerprint(primary: unknown, primaryChecksum: unknown, activePolicy: unknown, checkpoint: unknown) {
  const encoded = JSON.stringify(['audit_retention_repair_v1', REPAIR_CHECKPOINT_VERSION,
    canonicalValue(primary, new Set(), 0), canonicalValue(primaryChecksum, new Set(), 0),
    canonicalValue(activePolicy, new Set(), 0), canonicalValue(checkpoint, new Set(), 0)]);
  if (new TextEncoder().encode(encoded).byteLength > MAX_FINGERPRINT_BYTES) {
    throw new PublicError('审计留存修复状态超过安全校验上限');
  }
  return sha256(encoded);
}

async function readCheckpoint(input: unknown, nowMs: number) {
  if (!isRecord(input) || !hasExactKeys(input, CHECKPOINT_KEYS) || !isRevision(input.policyRevision) ||
      !isRetentionDays(input.maxAgeDays) || typeof input.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(input.checksum)) return null;
  const policy: AuditRetentionPolicy = { version: 1, revision: input.policyRevision, maxAgeDays: input.maxAgeDays };
  const verified = await verifyAuditRetentionLedger(input.ledger, policy, input.checksum, nowMs);
  if (verified.report.integrity !== 'verified' || !verified.state) return null;
  return { policy, state: verified.state, ledger: { ...verified.state, version: 2 as const }, checksum: input.checksum };
}

export async function createAuditRetentionLedgerCheckpoint(ledger: unknown, checksum: unknown,
  activePolicyInput: unknown, nowMs = Date.now()): Promise<AuditRetentionLedgerCheckpoint> {
  const { policy, degraded } = readAuditRetentionPolicy(activePolicyInput);
  if (degraded || !Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('审计留存检查点参数无效');
  const verified = await verifyAuditRetentionLedger(ledger, policy, checksum, nowMs);
  if (verified.report.integrity !== 'verified' || !verified.state || typeof checksum !== 'string') {
    throw new PublicError('审计留存检查点来源未通过完整性校验');
  }
  return { ledger: { ...verified.state, version: 2 as const }, checksum, policyRevision: policy.revision, maxAgeDays: policy.maxAgeDays };
}

export async function previewAuditRetentionLedgerRepair(primary: unknown, primaryChecksum: unknown, activePolicyInput: unknown,
  checkpointInput: unknown, nowMs = Date.now()): Promise<AuditRetentionLedgerRepairPreview> {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('审计留存修复时间无效');
  const fingerprint = await repairFingerprint(primary, primaryChecksum, activePolicyInput, checkpointInput);
  const active = readAuditRetentionPolicy(activePolicyInput);
  const base = { dryRun: true as const, expectedPolicyRevision: active.degraded ? null : active.policy.revision, fingerprint };
  if (active.degraded) return { ...base, repairable: false, reason: 'ACTIVE_POLICY_INVALID', restoredEntries: 0 };

  const primaryResult = await verifyAuditRetentionLedger(primary, active.policy, primaryChecksum, nowMs);
  if (primaryResult.report.integrity === 'verified') {
    return { ...base, repairable: false, reason: 'PRIMARY_ALREADY_VERIFIED', restoredEntries: 0 };
  }
  if (checkpointInput === undefined || checkpointInput === null) {
    return { ...base, repairable: false, reason: 'CHECKPOINT_MISSING', restoredEntries: 0 };
  }
  const checkpoint = await readCheckpoint(checkpointInput, nowMs);
  if (!checkpoint) return { ...base, repairable: false, reason: 'CHECKPOINT_INVALID', restoredEntries: 0 };
  if (checkpoint.policy.revision !== active.policy.revision || checkpoint.policy.maxAgeDays !== active.policy.maxAgeDays) {
    return { ...base, repairable: false, reason: 'CHECKPOINT_POLICY_MISMATCH', restoredEntries: 0 };
  }
  return { ...base, repairable: true, reason: 'VERIFIED_CHECKPOINT_AVAILABLE', restoredEntries: checkpoint.state.entries.length };
}

export async function applyAuditRetentionLedgerRepair(primary: unknown, primaryChecksum: unknown, activePolicyInput: unknown,
  checkpointInput: unknown, command: unknown, nowMs = Date.now()) {
  if (!isRecord(command) || !hasExactKeys(command, ['expectedPolicyRevision', 'fingerprint', 'confirmed']) ||
      !isRevision(command.expectedPolicyRevision) || typeof command.fingerprint !== 'string' ||
      !/^[0-9a-f]{64}$/.test(command.fingerprint) || command.confirmed !== true) {
    throw new PublicError('审计留存修复确认参数无效');
  }
  const preview = await previewAuditRetentionLedgerRepair(primary, primaryChecksum, activePolicyInput, checkpointInput, nowMs);
  if (preview.expectedPolicyRevision !== command.expectedPolicyRevision || preview.fingerprint !== command.fingerprint) {
    throw new PublicError('审计留存修复预览已变更，请重新预览');
  }
  if (!preview.repairable) throw new PublicError('当前审计留存账本没有可验证的修复来源');
  const checkpoint = await readCheckpoint(checkpointInput, nowMs);
  if (!checkpoint) throw new PublicError('审计留存修复检查点不可用');
  return { dryRun: false as const, repaired: true as const, reason: preview.reason,
    expectedPolicyRevision: preview.expectedPolicyRevision, fingerprint: preview.fingerprint,
    restoredEntries: preview.restoredEntries, ledger: checkpoint.ledger, checksum: checkpoint.checksum };
}
