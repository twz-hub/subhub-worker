import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction, normalizeAuditLog,
  type AuditEntry } from './audit-log';
import { PublicError, validCalendarDate } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_BATCH_ITEMS = 20;
const MAX_BATCH_BYTES = 128 * 1024;
const knownEntryKeys = new Set(['id', 'at', 'action', 'status', 'actor', 'outcome']);

export interface AuditExportEvidenceRange { from: number; through: number }

export interface AuditExportEvidenceReport {
  version: 1;
  scope: 'admin_audit_export_evidence';
  generatedAt: number;
  integrity: 'verified' | 'partial' | 'invalid';
  expectedSequence: number | null;
  observedSequence: number | null;
  retainedEntries: number;
  retainedRange: AuditExportEvidenceRange | null;
  missingRanges: AuditExportEvidenceRange[];
  invalidRetainedEntries: number;
  invalidEntryIds: Array<number | null>;
  expiredEntries: number;
}

export interface AuditExportEvidenceBatchReport {
  version: 1;
  scope: 'admin_audit_export_evidence_batch';
  generatedAt: number;
  retentionWindowMs: number;
  total: number;
  verified: number;
  partial: number;
  invalid: number;
  entries: Array<{ id: string; report: AuditExportEvidenceReport }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInteger(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
}

function rangesForIds(ids: number[], sequence: number): AuditExportEvidenceRange[] {
  const ranges: AuditExportEvidenceRange[] = [];
  let expected = 1;
  for (const id of ids) {
    if (id > expected) ranges.push({ from: expected, through: id - 1 });
    expected = id + 1;
  }
  if (expected <= sequence) ranges.push({ from: expected, through: sequence });
  return ranges;
}

function validRawEntry(value: unknown, nowMs: number, retentionMs: number): {
  entry: AuditEntry | null;
  expired: boolean;
  reason: 'invalid_shape' | 'invalid_id' | 'invalid_timestamp' | 'future_timestamp' | 'invalid_action' |
    'invalid_status' | 'unexpected_fields' | 'invalid_actor' | 'invalid_outcome' | null;
} {
  if (!isRecord(value)) return { entry: null, expired: false, reason: 'invalid_shape' };
  if (typeof value.at !== 'string' || !validCalendarDate(value.at)) return { entry: null, expired: false, reason: 'invalid_timestamp' };
  const at = Date.parse(value.at);
  if (!Number.isFinite(at)) return { entry: null, expired: false, reason: 'invalid_timestamp' };
  if (at > nowMs) return { entry: null, expired: false, reason: 'future_timestamp' };
  if (at <= nowMs - retentionMs) return { entry: null, expired: true, reason: null };
  const id = value.id;
  if (!isInteger(id, 1)) return { entry: null, expired: false, reason: 'invalid_id' };
  if (Object.keys(value).some(key => !knownEntryKeys.has(key))) return { entry: null, expired: false, reason: 'unexpected_fields' };
  if (typeof value.action !== 'string' || !isAuditedAction(value.action)) {
    return { entry: null, expired: false, reason: 'invalid_action' };
  }
  if (!isInteger(value.status, 100, 599)) return { entry: null, expired: false, reason: 'invalid_status' };
  if (Object.hasOwn(value, 'actor') && value.actor !== 'admin') return { entry: null, expired: false, reason: 'invalid_actor' };
  const derivedOutcome = value.status < 400 ? 'success' : value.status < 500 ? 'rejected' : 'failed';
  if (Object.hasOwn(value, 'outcome') && value.outcome !== derivedOutcome) {
    return { entry: null, expired: false, reason: 'invalid_outcome' };
  }
  return { entry: { id, at: new Date(at).toISOString(), action: value.action, status: value.status,
    actor: 'admin', outcome: derivedOutcome }, expired: false, reason: null };
}

export function verifyAuditExportEvidence(input: unknown, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS): AuditExportEvidenceReport {
  if (!isInteger(nowMs, 0, MAX_TIMESTAMP) || !isInteger(retentionMs, 1, MAX_TIMESTAMP)) {
    throw new TypeError('invalid audit evidence verification bounds');
  }
  const empty = (): AuditExportEvidenceReport => ({ version: 1, scope: 'admin_audit_export_evidence', generatedAt: nowMs,
    integrity: 'verified', expectedSequence: 0, observedSequence: 0, retainedEntries: 0, retainedRange: null,
    missingRanges: [], invalidRetainedEntries: 0, invalidEntryIds: [], expiredEntries: 0 });
  if (input === null || input === undefined) return empty();
  if (!isRecord(input) || Object.keys(input).length !== 3 || !Object.hasOwn(input, 'version') ||
      !Object.hasOwn(input, 'sequence') || !Object.hasOwn(input, 'entries') || input.version !== 1 ||
      !isInteger(input.sequence) || !Array.isArray(input.entries)) {
    return { ...empty(), integrity: 'invalid', expectedSequence: null, observedSequence: null, invalidRetainedEntries: 1,
      invalidEntryIds: [null] };
  }

  const sequence = input.sequence;
  const candidates = input.entries as unknown[];
  const inspectedCandidates = candidates.slice(-AUDIT_MAX_ENTRIES);
  const invalidEntryIds: Array<number | null> = [];
  const seenIds = new Set<number>();
  const validRetained: AuditEntry[] = [];
  let expiredEntries = 0;
  let invalidRetainedEntries = 0;
  let sequenceInvalid = false;
  for (const candidate of inspectedCandidates) {
    const parsed = validRawEntry(candidate, nowMs, retentionMs);
    if (parsed.expired) {
      expiredEntries++;
      continue;
    }
    if (parsed.reason !== null || parsed.entry === null) {
      invalidRetainedEntries++;
      invalidEntryIds.push(isRecord(candidate) && isInteger(candidate.id, 1) ? candidate.id : null);
      continue;
    }
    if (seenIds.has(parsed.entry.id)) {
      invalidRetainedEntries++;
      invalidEntryIds.push(parsed.entry.id);
      continue;
    }
    seenIds.add(parsed.entry.id);
    if (parsed.entry.id > sequence) sequenceInvalid = true;
    validRetained.push(parsed.entry);
  }

  const normalized = normalizeAuditLog(input, nowMs, retentionMs);
  const normalizedIds = normalized.entries.map(entry => entry.id);
  validRetained.sort((first, second) => first.id - second.id);
  const validatedIds = validRetained.map(entry => entry.id);
  const normalizationMismatch = normalizedIds.length !== validatedIds.length ||
    normalizedIds.some((id, index) => id !== validatedIds[index]);
  const overRetainedLimit = candidates.length > AUDIT_MAX_ENTRIES;
  if (overRetainedLimit) {
    invalidRetainedEntries += candidates.length - AUDIT_MAX_ENTRIES;
    invalidEntryIds.push(null);
  }
  if (sequence < (normalized.entries.at(-1)?.id ?? 0) || sequence < (validRetained.at(-1)?.id ?? 0) || normalizationMismatch) {
    sequenceInvalid = true;
  }
  const ids = normalized.entries.map(entry => entry.id);
  const missingRanges = rangesForIds(ids, sequence);
  const integrity = sequenceInvalid || invalidRetainedEntries > 0 || overRetainedLimit ? 'invalid' :
    missingRanges.length > 0 || sequence > ids.length ? 'partial' : 'verified';
  return { version: 1, scope: 'admin_audit_export_evidence', generatedAt: nowMs, integrity,
    expectedSequence: sequence, observedSequence: normalized.sequence, retainedEntries: normalized.entries.length,
    retainedRange: ids.length ? { from: ids[0], through: ids.at(-1)! } : null, missingRanges,
    invalidRetainedEntries, invalidEntryIds: invalidEntryIds.slice(0, AUDIT_MAX_ENTRIES), expiredEntries };
}

export function auditExportEvidenceSummary(report: AuditExportEvidenceReport) {
  return { integrity: report.integrity, expectedSequence: report.expectedSequence, observedSequence: report.observedSequence,
    retainedEntries: report.retainedEntries, retainedRange: report.retainedRange, missingRanges: report.missingRanges,
    invalidRetainedEntries: report.invalidRetainedEntries, expiredEntries: report.expiredEntries };
}

export function verifyAuditExportEvidenceBatch(input: unknown, nowMs = Date.now(),
  retentionMs = AUDIT_RETENTION_MS): AuditExportEvidenceBatchReport {
  if (!isInteger(nowMs, 0, MAX_TIMESTAMP) || !isInteger(retentionMs, 1, MAX_TIMESTAMP)) {
    throw new TypeError('invalid audit evidence verification bounds');
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    throw new PublicError('审计证据批量校验请求无效');
  }
  if (typeof serialized !== 'string' || serialized.length > MAX_BATCH_BYTES ||
      new TextEncoder().encode(serialized).byteLength > MAX_BATCH_BYTES) {
    throw new PublicError('审计证据批量校验请求超过 128 KiB 限制');
  }
  if (!isRecord(input) || Object.keys(input).length !== 1 || !Array.isArray(input.items) ||
      input.items.length < 1 || input.items.length > MAX_BATCH_ITEMS) {
    throw new PublicError('审计证据批量校验请求必须包含 1–20 项 items');
  }
  const ids = new Set<string>();
  const entries: AuditExportEvidenceBatchReport['entries'] = [];
  const totals = { verified: 0, partial: 0, invalid: 0 };
  for (const candidate of input.items) {
    if (!isRecord(candidate) || Object.keys(candidate).length !== 2 ||
        !Object.hasOwn(candidate, 'id') || !Object.hasOwn(candidate, 'log') ||
        typeof candidate.id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(candidate.id) || ids.has(candidate.id)) {
      throw new PublicError('审计证据批量校验项目编号或字段无效');
    }
    ids.add(candidate.id);
    const report = verifyAuditExportEvidence(candidate.log, nowMs, retentionMs);
    totals[report.integrity]++;
    entries.push({ id: candidate.id, report });
  }
  return { version: 1, scope: 'admin_audit_export_evidence_batch', generatedAt: nowMs,
    retentionWindowMs: retentionMs, total: entries.length, ...totals, entries };
}
