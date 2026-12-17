import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, normalizeAuditLog, type AuditLogState } from './audit-log';
import { PublicError } from './util';

const DAY_MS = 86_400_000;
const MAX_DATE_MS = 8_640_000_000_000_000;
export const AUDIT_RETENTION_DAYS = [1, 3, 7] as const;
export const DEFAULT_AUDIT_RETENTION_POLICY = Object.freeze({ version: 1 as const, revision: 0, maxAgeDays: 7 as const });

export interface AuditRetentionPolicy {
  version: 1;
  revision: number;
  maxAgeDays: typeof AUDIT_RETENTION_DAYS[number];
}

export interface AuditRetentionPreview {
  policy: AuditRetentionPolicy;
  proposedMaxAgeDays: typeof AUDIT_RETENTION_DAYS[number];
  currentEntries: number;
  entriesToPrune: number;
  entriesRetainedAfterApply: number;
  expectedSequence: number;
  irreversible: boolean;
  simulation: AuditRetentionSimulation;
}

export interface AuditRetentionSimulationPoint {
  elapsedDays: number;
  at: string;
  projectedRetainedEntries: number;
  newlyExpiredEntries: number;
  cumulativeExpiredEntries: number;
}

export interface AuditRetentionSimulation {
  mode: 'existing_entries_only';
  horizonDays: number;
  proposedMaxAgeDays: typeof AUDIT_RETENTION_DAYS[number];
  startingEntries: number;
  projectedRetainedAtEnd: number;
  projectedExpiredAtEnd: number;
  points: AuditRetentionSimulationPoint[];
}

export interface AuditRetentionRead {
  policy: AuditRetentionPolicy;
  degraded: boolean;
}

export type AuditRetentionSimulationFormat = 'json' | 'ndjson' | 'csv';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isDays = (value: unknown): value is typeof AUDIT_RETENTION_DAYS[number] =>
  AUDIT_RETENTION_DAYS.includes(value as typeof AUDIT_RETENTION_DAYS[number]);

export function auditRetentionDuration(maxAgeDays: number): number {
  return maxAgeDays * DAY_MS;
}

export function readAuditRetentionPolicy(input: unknown): AuditRetentionRead {
  if (input === undefined || input === null) return { policy: { ...DEFAULT_AUDIT_RETENTION_POLICY }, degraded: false };
  if (!isRecord(input) || Object.keys(input).some(key => !['version', 'revision', 'maxAgeDays'].includes(key)) ||
      input.version !== 1 || !isRevision(input.revision) || !isDays(input.maxAgeDays)) {
    return { policy: { ...DEFAULT_AUDIT_RETENTION_POLICY }, degraded: true };
  }
  return { policy: { version: 1, revision: input.revision, maxAgeDays: input.maxAgeDays }, degraded: false };
}

export function previewAuditRetention(policyInput: unknown, logInput: unknown, proposedDays: unknown,
  nowMs = Date.now(), horizonDays = 30): AuditRetentionPreview {
  const read = readAuditRetentionPolicy(policyInput);
  if (read.degraded) throw new PublicError('审计保留策略存储损坏');
  if (!isDays(proposedDays) || !Number.isSafeInteger(nowMs) || nowMs < 0 || !Number.isInteger(horizonDays) ||
      horizonDays < 1 || horizonDays > 30 || nowMs + horizonDays * DAY_MS > MAX_DATE_MS) {
    throw new PublicError('审计保留预览参数无效');
  }
  const currentLog = normalizeAuditLog(logInput, nowMs, auditRetentionDuration(read.policy.maxAgeDays));
  const cutoff = nowMs - auditRetentionDuration(proposedDays);
  const entriesToPrune = currentLog.entries.filter(entry => Date.parse(entry.at) <= cutoff).length;
  return { policy: read.policy, proposedMaxAgeDays: proposedDays, currentEntries: currentLog.entries.length,
    entriesToPrune, entriesRetainedAfterApply: currentLog.entries.length - entriesToPrune,
    expectedSequence: currentLog.sequence, irreversible: entriesToPrune > 0,
    simulation: simulateAuditRetentionEntries(currentLog.entries, proposedDays, nowMs, horizonDays) };
}

function simulateAuditRetentionEntries(entries: AuditLogState['entries'], proposedDays: typeof AUDIT_RETENTION_DAYS[number],
  nowMs: number, horizonDays: number): AuditRetentionSimulation {
  const duration = auditRetentionDuration(proposedDays);
  let previousRetained = entries.length;
  const points: AuditRetentionSimulationPoint[] = [];
  for (let elapsedDays = 0; elapsedDays <= horizonDays; elapsedDays++) {
    const atMs = nowMs + elapsedDays * DAY_MS;
    const cutoff = atMs - duration;
    const retained = entries.reduce((count, entry) => count + Number(Date.parse(entry.at) > cutoff), 0);
    const newlyExpiredEntries = previousRetained - retained;
    points.push({ elapsedDays, at: new Date(atMs).toISOString(), projectedRetainedEntries: retained,
      newlyExpiredEntries, cumulativeExpiredEntries: entries.length - retained });
    previousRetained = retained;
  }
  const lastPoint = points.at(-1)!;
  return { mode: 'existing_entries_only', horizonDays, proposedMaxAgeDays: proposedDays, startingEntries: entries.length,
    projectedRetainedAtEnd: lastPoint.projectedRetainedEntries, projectedExpiredAtEnd: lastPoint.cumulativeExpiredEntries, points };
}

function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@\-]/.test(text)) text = `\t${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function exportAuditRetentionSimulation(preview: { dryRun: true } & AuditRetentionPreview,
  format: AuditRetentionSimulationFormat) {
  if (!preview || preview.dryRun !== true || !['json', 'ndjson', 'csv'].includes(format)) {
    throw new PublicError('审计保留模拟导出参数无效');
  }
  const report = { version: 1, scope: 'audit_retention_simulation' as const, ...preview };
  const filename = `audit-retention-simulation.${format === 'ndjson' ? 'ndjson' : format}`;
  if (format === 'json') return { format, filename, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(report, null, 2) + '\n' };
  if (format === 'ndjson') {
    const { simulation, ...summary } = report;
    const lines = [JSON.stringify({ recordType: 'summary', ...summary, simulation: { ...simulation, points: undefined } }),
      ...simulation.points.map(point => JSON.stringify({ recordType: 'projection', proposedMaxAgeDays: simulation.proposedMaxAgeDays,
        horizonDays: simulation.horizonDays, ...point }))];
    return { format, filename, contentType: 'application/x-ndjson; charset=utf-8', text: lines.join('\n') + '\n' };
  }
  const columns = ['record_type', 'mode', 'policy_revision', 'current_max_age_days', 'proposed_max_age_days', 'horizon_days',
    'current_entries', 'entries_to_prune', 'entries_retained_after_apply', 'irreversible', 'elapsed_days', 'at',
    'projected_retained_entries', 'newly_expired_entries', 'cumulative_expired_entries'];
  const summary = ['summary', report.simulation.mode, report.policy.revision, report.policy.maxAgeDays,
    report.proposedMaxAgeDays, report.simulation.horizonDays, report.currentEntries, report.entriesToPrune,
    report.entriesRetainedAfterApply, report.irreversible, '', '', '', '', ''];
  const rows = [columns, summary, ...report.simulation.points.map(point => ['projection', report.simulation.mode,
    report.policy.revision, report.policy.maxAgeDays, report.proposedMaxAgeDays, report.simulation.horizonDays,
    report.currentEntries, report.entriesToPrune, report.entriesRetainedAfterApply, report.irreversible,
    point.elapsedDays, point.at, point.projectedRetainedEntries, point.newlyExpiredEntries, point.cumulativeExpiredEntries])];
  return { format, filename, contentType: 'text/csv; charset=utf-8',
    text: rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n' };
}

export function updateAuditRetentionPolicy(policyInput: unknown, logInput: unknown, command: unknown, nowMs = Date.now()) {
  const read = readAuditRetentionPolicy(policyInput);
  if (read.degraded) throw new PublicError('审计保留策略存储损坏');
  if (!isRecord(command) || Object.keys(command).length !== 5 ||
      Object.keys(command).some(key => !['expectedRevision', 'maxAgeDays', 'expectedSequence', 'expectedPrunedEntries', 'confirmed'].includes(key)) ||
      !isRevision(command.expectedRevision) || !isDays(command.maxAgeDays) || !isRevision(command.expectedSequence) ||
      !Number.isSafeInteger(command.expectedPrunedEntries) || Number(command.expectedPrunedEntries) < 0 || command.confirmed !== true) {
    throw new PublicError('审计保留策略更新参数无效');
  }
  if (command.expectedRevision !== read.policy.revision) throw new PublicError('审计保留策略版本冲突');
  if (read.policy.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计保留策略版本已达上限');
  if (command.maxAgeDays === read.policy.maxAgeDays) throw new PublicError('审计保留策略没有任何变更');
  const preview = previewAuditRetention(read.policy, logInput, command.maxAgeDays, nowMs);
  if (command.expectedSequence !== preview.expectedSequence || command.expectedPrunedEntries !== preview.entriesToPrune) {
    throw new PublicError('审计保留预览已过期，请重新预览');
  }
  const policy: AuditRetentionPolicy = { version: 1, revision: read.policy.revision + 1,
    maxAgeDays: command.maxAgeDays };
  const auditLog: AuditLogState = normalizeAuditLog(logInput, nowMs, auditRetentionDuration(policy.maxAgeDays));
  return { policy, auditLog, result: { previousMaxAgeDays: read.policy.maxAgeDays,
    maxAgeDays: policy.maxAgeDays, prunedEntries: preview.entriesToPrune, retainedEntries: auditLog.entries.length,
    entriesBeforeApply: preview.currentEntries, expectedSequence: preview.expectedSequence,
    irreversible: preview.irreversible } };
}

export function auditRetentionStatus(policyInput: unknown, logInput: unknown, nowMs = Date.now()) {
  const read = readAuditRetentionPolicy(policyInput);
  const retentionMs = auditRetentionDuration(read.policy.maxAgeDays);
  const auditLog = normalizeAuditLog(logInput, nowMs, retentionMs);
  const oldestAt = auditLog.entries.reduce<number | null>((oldest, entry) => {
    const at = Date.parse(entry.at);
    return oldest === null || at < oldest ? at : oldest;
  }, null);
  return { ...read, status: { maxEntries: AUDIT_MAX_ENTRIES, maxAgeDays: read.policy.maxAgeDays,
    retainedEntries: auditLog.entries.length, oldestAt: oldestAt === null ? null : new Date(oldestAt).toISOString(),
    oldestExpiryAt: oldestAt === null ? null : new Date(oldestAt + retentionMs).toISOString(),
    sequence: auditLog.sequence } };
}

export { AUDIT_RETENTION_MS };
