import { AUDIT_ALERT_HISTORY_LIMITS, readAuditAlertHistory, type AuditAlertHistoryEntry,
  type AuditAlertHistoryQuery } from './audit-alert-history';
import type { AuditAlertCode } from './audit-alerts';
import { PublicError } from './util';

export const AUDIT_ALERT_HISTORY_EXPORT_LIMITS = Object.freeze({ outputBytes: 256 * 1024 });

export type AuditAlertHistoryExportFormat = 'json' | 'ndjson' | 'csv';
export type AuditAlertHistoryExportFilters = Pick<AuditAlertHistoryQuery, 'code' | 'fromAt' | 'throughAt'>;

const alertCodes = new Set<AuditAlertCode>(['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS',
  'FAILED_RATE_SPIKE', 'ACTION_FAILURE_THRESHOLD']);
const csvColumns = ['record_type', 'id', 'at', 'alert_code', 'severity', 'count', 'threshold', 'window_ms', 'rule_id',
  'action', 'outcome', 'previous_entries', 'current_entries', 'previous_failed', 'current_failed',
  'previous_rate_percentage', 'current_rate_percentage', 'increase_percentage_points',
  'threshold_percentage_points', 'generated_at', 'scope', 'sequence', 'total', 'partial', 'filters'];
const isInteger = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;

function validFilters(value: unknown): value is AuditAlertHistoryExportFilters {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const filters = value as Record<string, unknown>;
  return Object.keys(filters).length === 3 && ['code', 'fromAt', 'throughAt'].every(key => Object.hasOwn(filters, key)) &&
    (filters.code === null || alertCodes.has(filters.code as AuditAlertCode)) &&
    (filters.fromAt === null || isInteger(filters.fromAt, 0, 8_640_000_000_000_000)) &&
    (filters.throughAt === null || isInteger(filters.throughAt, 0, 8_640_000_000_000_000)) &&
    (filters.fromAt === null || filters.throughAt === null || Number(filters.fromAt) <= Number(filters.throughAt));
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function csvRow(values: unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

function entryCsvRow(entry: AuditAlertHistoryEntry): string {
  const alert = entry.alert;
  return csvRow(['entry', entry.id, new Date(entry.at).toISOString(), alert.code, alert.severity,
    'count' in alert ? alert.count : null, 'threshold' in alert ? alert.threshold : null,
    alert.windowMs, 'ruleId' in alert ? alert.ruleId : null, 'action' in alert ? alert.action : null,
    'outcome' in alert ? alert.outcome : null, 'previousEntries' in alert ? alert.previousEntries : null,
    'currentEntries' in alert ? alert.currentEntries : null, 'previousFailed' in alert ? alert.previousFailed : null,
    'currentFailed' in alert ? alert.currentFailed : null,
    'previousRatePercentage' in alert ? alert.previousRatePercentage : null,
    'currentRatePercentage' in alert ? alert.currentRatePercentage : null,
    'increasePercentagePoints' in alert ? alert.increasePercentagePoints : null,
    'thresholdPercentagePoints' in alert ? alert.thresholdPercentagePoints : null,
    null, null, null, null, null, null]);
}

function assertOutputSize(text: string): void {
  if (new TextEncoder().encode(text).byteLength > AUDIT_ALERT_HISTORY_EXPORT_LIMITS.outputBytes) {
    throw new PublicError('审计告警历史导出超出大小限制');
  }
}

export function auditAlertHistoryDownload(input: unknown, filters: AuditAlertHistoryExportFilters,
  format: AuditAlertHistoryExportFormat, nowMs = Date.now()) {
  if (!validFilters(filters) || !['json', 'ndjson', 'csv'].includes(format) || !isInteger(nowMs, 0, 8_640_000_000_000_000)) {
    throw new PublicError('审计告警历史导出参数无效');
  }
  const read = readAuditAlertHistory(input, nowMs);
  if (read.degraded) throw new PublicError('审计告警历史状态损坏，拒绝导出');
  const entries = read.state.entries.filter(entry => (filters.code === null || entry.alert.code === filters.code) &&
    (filters.fromAt === null || entry.at >= filters.fromAt) &&
    (filters.throughAt === null || entry.at <= filters.throughAt));
  const view = { version: 1 as const, scope: 'retained_admin_alert_events' as const, generatedAt: nowMs,
    sequence: read.state.sequence, degraded: false, partial: read.partial, total: entries.length, filters: { ...filters }, entries };
  const base = 'subhub-audit-alert-history';
  if (format === 'json') {
    const text = JSON.stringify(view);
    assertOutputSize(text);
    return { format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8', text };
  }
  if (format === 'ndjson') {
    const metadata = { type: 'metadata', ...view, entries: undefined };
    const text = [JSON.stringify(metadata), ...entries.map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n';
    assertOutputSize(text);
    return { format, filename: `${base}.ndjson`, contentType: 'application/x-ndjson; charset=utf-8', text };
  }
  const generatedAt = new Date(nowMs).toISOString();
  const text = '\uFEFF' + csvRow(csvColumns) + csvRow(['metadata', null, null, null, null, null, null, null, null,
    null, null, null, null, null, null, null, null, null, null, generatedAt, view.scope, view.sequence,
    view.total, view.partial, view.filters]) + entries.map(entryCsvRow).join('');
  assertOutputSize(text);
  return { format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text };
}
