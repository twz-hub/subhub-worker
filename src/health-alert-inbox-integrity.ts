import { HEALTH_ALERT_INBOX_LIMITS, readHealthAlertInbox, type HealthAlertInboxState } from './health-alert-inbox';
import { PublicError, textEncoder } from './util';

export type HealthAlertInboxIntegrity = 'verified' | 'partial' | 'invalid';
export type HealthAlertInboxIntegrityFormat = 'json' | 'ndjson' | 'csv';

export const HEALTH_ALERT_INBOX_INTEGRITY_REASONS = Object.freeze([
  'INCIDENT_HISTORY_TRUNCATED', 'AUDIT_HISTORY_TRUNCATED', 'STATE_SCHEMA_INVALID',
  'STATE_CAPACITY_EXCEEDED', 'STATE_SEQUENCE_INVALID', 'STATE_VALIDATION_FAILED',
  'INCIDENT_REVISION_INVALID', 'AUDIT_TIME_ORDER_INVALID', 'AUDIT_STATUS_MISMATCH',
  'AUDIT_INDEX_INVALID', 'CURSOR_REVISION_INVALID',
] as const);
export type HealthAlertInboxIntegrityReason = typeof HEALTH_ALERT_INBOX_INTEGRITY_REASONS[number];

export interface HealthAlertInboxIntegrityReport {
  version: 1;
  scope: 'health_alert_inbox_integrity';
  generatedAt: number;
  integrity: HealthAlertInboxIntegrity;
  partial: boolean;
  revision: number | null;
  sequence: number | null;
  retainedIncidents: number;
  retainedAuditEvents: number;
  reasons: HealthAlertInboxIntegrityReason[];
  checks: {
    state: { schema: 'v1' | 'v2' | 'empty' | 'invalid'; migrated: boolean; bytes: number | null; maxBytes: number };
    sequence: { expected: number | null; observed: number; retained: number; contiguous: boolean; truncated: boolean };
    revisions: { stateRevision: number | null; checked: number; invalid: number; cursorConsistent: boolean };
    audit: { checked: number; incidentsChecked: number; truncatedIncidents: number; timeOrdered: boolean;
      statusAligned: boolean; indexContinuous: boolean };
  };
}

export interface HealthAlertInboxIntegrityQuery { format: HealthAlertInboxIntegrityFormat | null }

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const validReason = (value: unknown): value is HealthAlertInboxIntegrityReason =>
  typeof value === 'string' && (HEALTH_ALERT_INBOX_INTEGRITY_REASONS as readonly string[]).includes(value);

function encodedSize(value: unknown): number | null {
  const maximum = HEALTH_ALERT_INBOX_LIMITS.bytes;
  let exceeded = false;
  const seen = new WeakSet<object>();
  const replacer = (_key: string, nested: unknown): unknown => {
    if (typeof nested === 'string' && nested.length > maximum) {
      exceeded = true;
      return nested.slice(0, maximum + 1);
    }
    if (!nested || typeof nested !== 'object') return nested;
    if (seen.has(nested)) {
      exceeded = true;
      return '[重复或循环状态]';
    }
    seen.add(nested);
    const arrayLimit = _key === 'audit' ? HEALTH_ALERT_INBOX_LIMITS.auditEvents + 1 :
      HEALTH_ALERT_INBOX_LIMITS.incidents + 1;
    if (Array.isArray(nested) && nested.length > arrayLimit) {
      exceeded = true;
      return nested.slice(0, arrayLimit);
    }
    if (!Array.isArray(nested)) {
      const keys = Object.keys(nested);
      if (keys.length > 256) {
        exceeded = true;
        const bounded: Record<string, unknown> = {};
        for (const key of keys.slice(0, 256)) bounded[key] = (nested as Record<string, unknown>)[key];
        return bounded;
      }
    }
    return nested;
  };
  try {
    const serialized = JSON.stringify(value, replacer);
    if (exceeded || typeof serialized !== 'string') return exceeded ? maximum + 1 : null;
    const bytes = textEncoder.encode(serialized).byteLength;
    return bytes > maximum ? maximum + 1 : bytes;
  } catch { return null; }
}

function emptyReport(nowMs: number): HealthAlertInboxIntegrityReport {
  return { version: 1, scope: 'health_alert_inbox_integrity', generatedAt: nowMs, integrity: 'verified', partial: false,
    revision: 0, sequence: 0, retainedIncidents: 0, retainedAuditEvents: 0, reasons: [],
    checks: { state: { schema: 'empty', migrated: false, bytes: 0, maxBytes: HEALTH_ALERT_INBOX_LIMITS.bytes },
      sequence: { expected: 0, observed: 0, retained: 0, contiguous: true, truncated: false },
      revisions: { stateRevision: 0, checked: 0, invalid: 0, cursorConsistent: true },
      audit: { checked: 0, incidentsChecked: 0, truncatedIncidents: 0, timeOrdered: true, statusAligned: true, indexContinuous: true } } };
}

function rawShapeReasons(input: unknown): HealthAlertInboxIntegrityReason[] {
  if (!record(input)) return ['STATE_SCHEMA_INVALID'];
  const reasons: HealthAlertInboxIntegrityReason[] = [];
  const version = input.version;
  const stateRevision = integer(input.revision) ? Number(input.revision) : null;
  if (version !== 1 && version !== 2) reasons.push('STATE_SCHEMA_INVALID');
  if (!integer(input.revision) || !integer(input.sequence) || !Array.isArray(input.entries)) reasons.push('STATE_SCHEMA_INVALID');
  const entries = Array.isArray(input.entries) ? input.entries : [];
  const encoded = encodedSize(input);
  if (entries.length > HEALTH_ALERT_INBOX_LIMITS.incidents || encoded !== null && encoded > HEALTH_ALERT_INBOX_LIMITS.bytes) {
    reasons.push('STATE_CAPACITY_EXCEEDED');
  }
  if (integer(input.sequence) && ((input.sequence === 0) !== (entries.length === 0) ||
      entries.length > 0 && record(entries.at(-1)) && entries.at(-1)!.id !== input.sequence)) reasons.push('STATE_SEQUENCE_INVALID');
  let previousId = 0;
  const scanEntries = Math.min(entries.length, HEALTH_ALERT_INBOX_LIMITS.incidents + 1);
  for (let entryIndex = 0; entryIndex < scanEntries; entryIndex++) {
    const raw = entries[entryIndex];
    if (entryIndex >= HEALTH_ALERT_INBOX_LIMITS.incidents) continue;
    if (!record(raw)) {
      reasons.push('STATE_VALIDATION_FAILED');
      continue;
    }
    if (!integer(raw.id, 1) || Number(raw.id) <= previousId || integer(input.sequence) && Number(raw.id) > Number(input.sequence)) {
      reasons.push('STATE_SEQUENCE_INVALID');
    }
    if (integer(raw.id, 1)) previousId = Number(raw.id);
    if (stateRevision === null || !integer(raw.revision, 1, stateRevision)) {
      reasons.push('INCIDENT_REVISION_INVALID', 'CURSOR_REVISION_INVALID');
    }
    if (!Array.isArray(raw.audit)) {
      reasons.push('STATE_VALIDATION_FAILED');
      continue;
    }
    if (raw.audit.length > HEALTH_ALERT_INBOX_LIMITS.auditEvents) {
      reasons.push('STATE_CAPACITY_EXCEEDED');
      continue;
    }
    let previousAt = timestamp(raw.firstSeenAt) ? Number(raw.firstSeenAt) : null;
    let lastAction: string | null = null;
    const scanAudit = Math.min(raw.audit.length, HEALTH_ALERT_INBOX_LIMITS.auditEvents + 1);
    for (let index = 0; index < scanAudit; index++) {
      if (index >= HEALTH_ALERT_INBOX_LIMITS.auditEvents) continue;
      const event = raw.audit[index];
      if (!record(event) || typeof event.action !== 'string' || !timestamp(event.at) ||
          previousAt !== null && Number(event.at) < previousAt) {
        reasons.push('AUDIT_TIME_ORDER_INVALID');
      } else {
        previousAt = Number(event.at);
        lastAction = event.action;
      }
    }
    if (lastAction !== null && typeof raw.status === 'string' && statusForAudit(lastAction) !== raw.status) {
      reasons.push('AUDIT_STATUS_MISMATCH');
    }
  }
  return [...new Set(reasons.length ? reasons : ['STATE_VALIDATION_FAILED' as const])] as HealthAlertInboxIntegrityReason[];
}

function statusForAudit(action: string): string {
  if (action === 'opened' || action === 'reopened') return 'open';
  if (action === 'acknowledged') return 'acknowledged';
  if (action === 'snoozed') return 'snoozed';
  if (action === 'recovered') return 'recovered';
  if (action === 'resolved') return 'resolved';
  return 'policy_changed';
}

function auditChecks(state: HealthAlertInboxState) {
  let checked = 0;
  let incidentsChecked = 0;
  let truncatedIncidents = 0;
  let timeOrdered = true;
  let statusAligned = true;
  let indexContinuous = true;
  for (const incident of state.entries) {
    incidentsChecked++;
    if (incident.audit.length >= HEALTH_ALERT_INBOX_LIMITS.auditEvents) truncatedIncidents++;
    let previousAt = incident.firstSeenAt;
    incident.audit.forEach((event, index) => {
      checked++;
      if (!timestamp(event.at) || event.at < previousAt) timeOrdered = false;
      if (index + 1 < 1 || index + 1 > HEALTH_ALERT_INBOX_LIMITS.auditEvents) indexContinuous = false;
      previousAt = event.at;
    });
    const last = incident.audit.at(-1);
    if (!last || statusForAudit(last.action) !== incident.status) statusAligned = false;
  }
  return { checked, incidentsChecked, truncatedIncidents, timeOrdered, statusAligned, indexContinuous };
}

function revisionChecks(state: HealthAlertInboxState) {
  let invalid = 0;
  for (const incident of state.entries) {
    if (!integer(incident.revision, 1, state.revision)) invalid++;
  }
  const cursorConsistent = integer(state.revision) && state.entries.every(incident =>
    integer(incident.id, 1) && integer(incident.revision, 1, state.revision));
  return { stateRevision: state.revision, checked: state.entries.length, invalid, cursorConsistent };
}

function reportFromState(input: unknown, state: HealthAlertInboxState, migrated: boolean, nowMs: number): HealthAlertInboxIntegrityReport {
  const bytes = encodedSize(input);
  const audit = auditChecks(state);
  const revisions = revisionChecks(state);
  const truncated = state.sequence > state.entries.length;
  const reasons: HealthAlertInboxIntegrityReason[] = [];
  if (truncated) reasons.push('INCIDENT_HISTORY_TRUNCATED');
  if (audit.truncatedIncidents > 0) reasons.push('AUDIT_HISTORY_TRUNCATED');
  if (revisions.invalid > 0) reasons.push('INCIDENT_REVISION_INVALID');
  if (!revisions.cursorConsistent) reasons.push('CURSOR_REVISION_INVALID');
  if (!audit.timeOrdered) reasons.push('AUDIT_TIME_ORDER_INVALID');
  if (!audit.statusAligned) reasons.push('AUDIT_STATUS_MISMATCH');
  if (!audit.indexContinuous) reasons.push('AUDIT_INDEX_INVALID');
  const invalid = reasons.some(reason => !['INCIDENT_HISTORY_TRUNCATED', 'AUDIT_HISTORY_TRUNCATED'].includes(reason));
  const integrity = invalid ? 'invalid' : reasons.length ? 'partial' : 'verified';
  return { version: 1, scope: 'health_alert_inbox_integrity', generatedAt: nowMs, integrity, partial: integrity === 'partial',
    revision: state.revision, sequence: state.sequence, retainedIncidents: state.entries.length,
    retainedAuditEvents: audit.checked, reasons, checks: { state: { schema: migrated ? 'v1' : 'v2', migrated,
      bytes, maxBytes: HEALTH_ALERT_INBOX_LIMITS.bytes }, sequence: { expected: state.sequence, observed: state.sequence,
      retained: state.entries.length, contiguous: !truncated, truncated }, revisions, audit } };
}

export function buildHealthAlertInboxIntegrityReport(input: unknown, nowMs = Date.now()): HealthAlertInboxIntegrityReport {
  if (!integer(nowMs, 0, MAX_TIMESTAMP)) throw new PublicError('健康告警收件箱完整性校验时间无效');
  if (input === undefined) return emptyReport(nowMs);
  const read = readHealthAlertInbox(input, nowMs);
  if (read.degraded) {
    const reasons = rawShapeReasons(input);
    const raw = record(input) ? input : null;
    const revision = raw && integer(raw.revision) ? raw.revision : null;
    const sequence = raw && integer(raw.sequence) ? raw.sequence : null;
    const entries = raw && Array.isArray(raw.entries) ? raw.entries : [];
    const bytes = encodedSize(input);
    const retainedIncidents = Math.min(entries.length, HEALTH_ALERT_INBOX_LIMITS.incidents + 1);
    let retainedAuditEvents = 0;
    let truncatedIncidents = 0;
    const auditScanEntries = Math.min(entries.length, HEALTH_ALERT_INBOX_LIMITS.incidents + 1);
    for (let index = 0; index < auditScanEntries && retainedAuditEvents < HEALTH_ALERT_INBOX_LIMITS.incidents * HEALTH_ALERT_INBOX_LIMITS.auditEvents; index++) {
      const value = entries[index];
      if (!record(value) || !Array.isArray(value.audit)) continue;
      if (value.audit.length > HEALTH_ALERT_INBOX_LIMITS.auditEvents) truncatedIncidents++;
      retainedAuditEvents += Math.min(value.audit.length, HEALTH_ALERT_INBOX_LIMITS.auditEvents);
    }
    retainedAuditEvents = Math.min(retainedAuditEvents,
      HEALTH_ALERT_INBOX_LIMITS.incidents * HEALTH_ALERT_INBOX_LIMITS.auditEvents);
    return { version: 1, scope: 'health_alert_inbox_integrity', generatedAt: nowMs, integrity: 'invalid', partial: false,
      revision, sequence, retainedIncidents, retainedAuditEvents, reasons,
      checks: { state: { schema: raw?.version === 1 ? 'v1' : raw?.version === 2 ? 'v2' : 'invalid', migrated: false,
        bytes, maxBytes: HEALTH_ALERT_INBOX_LIMITS.bytes }, sequence: { expected: sequence, observed: sequence ?? 0,
        retained: retainedIncidents, contiguous: false, truncated: entries.length > HEALTH_ALERT_INBOX_LIMITS.incidents }, revisions: { stateRevision: revision,
        checked: retainedIncidents, invalid: retainedIncidents, cursorConsistent: false }, audit: { checked: retainedAuditEvents,
        incidentsChecked: retainedIncidents, truncatedIncidents: Math.min(truncatedIncidents, HEALTH_ALERT_INBOX_LIMITS.incidents + 1),
        timeOrdered: false, statusAligned: false, indexContinuous: false } } };
  }
  return reportFromState(input, read.state, read.migrated, nowMs);
}

export function parseHealthAlertInboxIntegrityQuery(params: URLSearchParams): HealthAlertInboxIntegrityQuery {
  const allowed = new Set(['format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const text = params.get('format');
  const format = text === null ? null : ['json', 'ndjson', 'csv'].includes(text)
    ? text as HealthAlertInboxIntegrityFormat : undefined;
  if (invalid || format === undefined) throw new PublicError('健康告警收件箱完整性报表格式无效');
  return { format };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function reportRows(report: HealthAlertInboxIntegrityReport): Array<Record<string, unknown>> {
  return [
    { recordType: 'state', ...report.checks.state },
    { recordType: 'sequence', ...report.checks.sequence },
    { recordType: 'revisions', ...report.checks.revisions },
    { recordType: 'audit', ...report.checks.audit },
    ...report.reasons.map(reason => ({ recordType: 'reason', reason })),
  ];
}

export function exportHealthAlertInboxIntegrityReport(report: HealthAlertInboxIntegrityReport,
  format: HealthAlertInboxIntegrityFormat): { text: string; contentType: string; filename: string; bytes: number } {
  if (!report || report.version !== 1 || report.scope !== 'health_alert_inbox_integrity' ||
      !integer(report.generatedAt, 0, MAX_TIMESTAMP) || !['verified', 'partial', 'invalid'].includes(report.integrity) ||
      !Array.isArray(report.reasons) || report.reasons.some(reason => !validReason(reason)) ||
      !['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('健康告警收件箱完整性报表导出参数无效');
  const rows = reportRows(report);
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(report, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    text = [JSON.stringify({ recordType: 'manifest', version: report.version, scope: report.scope,
      generatedAt: report.generatedAt, integrity: report.integrity, partial: report.partial,
      revision: report.revision, sequence: report.sequence, reasons: report.reasons }),
    ...rows.map(row => JSON.stringify(row))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'scope', 'generated_at', 'integrity', 'partial', 'revision', 'sequence',
      'reason', 'schema', 'migrated', 'bytes', 'max_bytes', 'expected', 'observed', 'retained', 'contiguous',
      'truncated', 'state_revision', 'checked', 'invalid', 'cursor_consistent', 'incidents_checked',
      'truncated_incidents', 'time_ordered', 'status_aligned', 'index_continuous'];
    const header = columns;
    const manifest = ['manifest', report.version, report.scope, new Date(report.generatedAt).toISOString(), report.integrity,
      report.partial, report.revision, report.sequence, ...Array(columns.length - 8).fill(null)];
    const records = rows.map(row => [row.recordType, report.version, report.scope, new Date(report.generatedAt).toISOString(),
      report.integrity, report.partial, report.revision, report.sequence, row.reason ?? null, row.schema ?? null,
      row.migrated ?? null, row.bytes ?? null, row.maxBytes ?? null, row.expected ?? null, row.observed ?? null,
      row.retained ?? null, row.contiguous ?? null, row.truncated ?? null, row.stateRevision ?? null,
      row.checked ?? null, row.invalid ?? null, row.cursorConsistent ?? null, row.incidentsChecked ?? null,
      row.truncatedIncidents ?? null, row.timeOrdered ?? null, row.statusAligned ?? null, row.indexContinuous ?? null]);
    text = [header, manifest, ...records].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
  }
  const bytes = textEncoder.encode(text).byteLength;
  if (bytes > HEALTH_ALERT_INBOX_LIMITS.auditOutputBytes) throw new PublicError('健康告警收件箱完整性报表超出大小限制');
  return { text, contentType, filename: `health-alert-inbox-integrity.${format}`, bytes };
}
