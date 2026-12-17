import { readExportRetentionAlertActionState } from './export-retention-alert-actions';
import { PublicError, sha256, textEncoder } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const schema = 'subhub.export-retention-audit.v1' as const;
const scope = 'export_retention_alert_actions' as const;

export const EXPORT_RETENTION_AUDIT_LIMITS = Object.freeze({
  page: 50,
  outputBytes: 256 * 1024,
  integrityIssues: 8,
  integritySchemaLength: 128,
  integrityScopeLength: 128,
});

export type ExportRetentionAuditFormat = 'json' | 'ndjson' | 'csv';
export type ExportRetentionAuditOperation = 'resolve' | 'rollback';

export interface ExportRetentionAuditIntegritySnapshot {
  schema: string | null;
  version: number | null;
  scope: string | null;
  integrity: 'verified' | 'invalid' | 'failed';
  sha256: string | null;
  bytes: number | null;
  profileCount: number | null;
  issues: string[];
}

export interface ExportRetentionAuditRow {
  id: number;
  at: number;
  operation: ExportRetentionAuditOperation;
  selectionCount: number;
  beforeIncidentCount: number;
  afterIncidentCount: number;
  beforeFailures: number;
  afterFailures: number;
}

export interface ExportRetentionAuditQuery {
  beforeId: number | null;
  fromAt: number | null;
  throughAt: number | null;
  operation: ExportRetentionAuditOperation | null;
  limit: number;
}

export interface ExportRetentionAuditView {
  version: 1;
  schema: typeof schema;
  scope: typeof scope;
  sequence: number;
  generatedAt: number;
  degraded: boolean;
  partial: boolean;
  total: number;
  filters: {
    operation: ExportRetentionAuditOperation | null;
    from: string | null;
    through: string | null;
  };
  integritySnapshot: ExportRetentionAuditIntegritySnapshot | null;
  rows: ExportRetentionAuditRow[];
  nextBefore: number | null;
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const operations = new Set<ExportRetentionAuditOperation>(['resolve', 'rollback']);
const issueCodes = new Set([
  'input_not_string', 'invalid_json', 'invalid_size', 'invalid_structure', 'duplicate_profile',
  'invalid_profile', 'limit_exceeded', 'invalid_bundle', 'inspection_failed',
]);

function validTimestamp(value: unknown): value is number {
  return integer(value, 0, MAX_TIMESTAMP);
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[=+\-@]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function csvRow(values: unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

function assertOutputSize(text: string): void {
  if (textEncoder.encode(text).byteLength > EXPORT_RETENTION_AUDIT_LIMITS.outputBytes) {
    throw new PublicError('导出历史告警审计导出超出大小限制');
  }
}

function normalizeIntegritySnapshot(input: unknown): ExportRetentionAuditIntegritySnapshot | null {
  if (input === undefined || input === null) return null;
  if (!record(input) || !exactKeys(input, ['schema', 'version', 'scope', 'integrity', 'sha256', 'bytes', 'profileCount', 'issues']) ||
      (input.schema !== null && (typeof input.schema !== 'string' || input.schema.length > EXPORT_RETENTION_AUDIT_LIMITS.integritySchemaLength)) ||
      (input.version !== null && !integer(input.version, 1, 100)) ||
      (input.scope !== null && (typeof input.scope !== 'string' || input.scope.length > EXPORT_RETENTION_AUDIT_LIMITS.integrityScopeLength)) ||
      (input.integrity !== 'verified' && input.integrity !== 'invalid' && input.integrity !== 'failed') ||
      (input.sha256 !== null && (typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256))) ||
      (input.bytes !== null && !integer(input.bytes, 0, 32 * 1024)) ||
      (input.profileCount !== null && !integer(input.profileCount, 0, 32)) ||
      !Array.isArray(input.issues) || input.issues.length > EXPORT_RETENTION_AUDIT_LIMITS.integrityIssues ||
      input.issues.some(issue => typeof issue !== 'string' || issue.length > 64 || !issueCodes.has(issue))) {
    throw new PublicError('导出历史告警完整性快照无效');
  }
  return {
    schema: input.schema as string | null,
    version: input.version as number | null,
    scope: input.scope as string | null,
    integrity: input.integrity,
    sha256: input.sha256 as string | null,
    bytes: input.bytes as number | null,
    profileCount: input.profileCount as number | null,
    issues: [...input.issues] as string[],
  };
}

function rowFromAction(recordInput: unknown): ExportRetentionAuditRow {
  if (!record(recordInput) || !exactKeys(recordInput, ['id', 'at', 'operation', 'selection', 'before', 'after']) ||
      !integer(recordInput.id, 1) || !validTimestamp(recordInput.at) || !operations.has(recordInput.operation as ExportRetentionAuditOperation) ||
      !Array.isArray(recordInput.selection) || !record(recordInput.before) || !record(recordInput.after) ||
      !exactKeys(recordInput.before, ['consecutiveFailures', 'incidents']) || !exactKeys(recordInput.after, ['consecutiveFailures', 'incidents']) ||
      !integer(recordInput.before.consecutiveFailures) || !integer(recordInput.after.consecutiveFailures) ||
      !Array.isArray(recordInput.before.incidents) || !Array.isArray(recordInput.after.incidents)) {
    throw new PublicError('导出历史告警审计记录无效');
  }
  return {
    id: recordInput.id,
    at: recordInput.at,
    operation: recordInput.operation as ExportRetentionAuditOperation,
    selectionCount: recordInput.selection.length,
    beforeIncidentCount: recordInput.before.incidents.length,
    afterIncidentCount: recordInput.after.incidents.length,
    beforeFailures: recordInput.before.consecutiveFailures,
    afterFailures: recordInput.after.consecutiveFailures,
  };
}

function stateRows(input: unknown, nowMs: number) {
  const read = readExportRetentionAlertActionState(input, nowMs);
  if (read.degraded) return { rows: [] as ExportRetentionAuditRow[], sequence: 0, degraded: true, partial: false };
  try {
    const rows = read.state.history.map(rowFromAction);
    return { rows, sequence: read.state.nextId - 1, degraded: false,
      partial: read.state.revision > rows.length };
  } catch {
    return { rows: [] as ExportRetentionAuditRow[], sequence: 0, degraded: true, partial: false };
  }
}

function validateQuery(query: ExportRetentionAuditQuery, nowMs: number, exporting: boolean): void {
  if (!query || typeof query !== 'object' || !validTimestamp(nowMs) ||
      (query.beforeId !== null && !integer(query.beforeId, 1)) ||
      (query.fromAt !== null && !validTimestamp(query.fromAt)) ||
      (query.throughAt !== null && !validTimestamp(query.throughAt)) ||
      (query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt) ||
      (query.operation !== null && !operations.has(query.operation)) ||
      !integer(query.limit, 1, EXPORT_RETENTION_AUDIT_LIMITS.page) || exporting && query.beforeId !== null) {
    throw new PublicError('导出历史告警审计查询无效');
  }
}

export function parseExportRetentionAuditQuery(params: URLSearchParams): ExportRetentionAuditQuery {
  const allowed = new Set(['beforeId', 'from', 'through', 'operation', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const parsePositive = (value: string | null) => value === null ? null : /^[1-9]\d{0,15}$/u.test(value) && integer(Number(value), 1) ? Number(value) : undefined;
  const parseTime = (value: string | null) => {
    if (value === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return undefined;
    const parsed = Date.parse(value);
    return validTimestamp(parsed) && new Date(parsed).toISOString() === value ? parsed : undefined;
  };
  const beforeId = parsePositive(params.get('beforeId'));
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const operationValue = params.get('operation');
  const operation = operationValue === null ? null : operations.has(operationValue as ExportRetentionAuditOperation) ? operationValue as ExportRetentionAuditOperation : undefined;
  const limitValue = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/u.test(limitValue) ? Number(limitValue) : undefined;
  if (invalid || beforeId === undefined || fromAt === undefined || throughAt === undefined || operation === undefined || limit === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt) throw new PublicError('导出历史告警审计查询无效');
  return { beforeId, fromAt, throughAt, operation, limit };
}

export function parseExportRetentionAuditExportQuery(params: URLSearchParams): { format: ExportRetentionAuditFormat; query: ExportRetentionAuditQuery } {
  const formatValue = params.get('format') ?? 'json';
  if ((formatValue !== 'json' && formatValue !== 'ndjson' && formatValue !== 'csv') || params.getAll('format').length > 1 ||
      params.has('beforeId') || params.has('limit')) throw new PublicError('导出历史告警审计导出参数无效');
  const filters = new URLSearchParams(params);
  filters.delete('format');
  try {
    return { format: formatValue, query: parseExportRetentionAuditQuery(filters) };
  } catch (error) {
    if (error instanceof PublicError) throw new PublicError('导出历史告警审计导出参数无效');
    throw error;
  }
}

function viewFor(input: unknown, query: ExportRetentionAuditQuery, integrityInput: unknown, nowMs: number, exporting: boolean): ExportRetentionAuditView {
  validateQuery(query, nowMs, exporting);
  const integritySnapshot = normalizeIntegritySnapshot(integrityInput);
  const source = stateRows(input, nowMs);
  const selected = source.rows.filter(row => (query.operation === null || row.operation === query.operation) &&
    (query.fromAt === null || row.at >= query.fromAt) && (query.throughAt === null || row.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(row => row.id < query.beforeId!);
  const rows = exporting ? before : before.slice(-query.limit).reverse();
  return { version: 1, schema, scope, sequence: source.sequence, generatedAt: nowMs, degraded: source.degraded,
    partial: source.partial, total: selected.length, filters: { operation: query.operation,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() }, integritySnapshot,
    rows: source.degraded ? [] : rows, nextBefore: !source.degraded && before.length > rows.length ? rows.at(-1)?.id ?? null : null };
}

export function queryExportRetentionAudit(input: unknown, query: ExportRetentionAuditQuery, integrityInput: unknown = null, nowMs = Date.now()): ExportRetentionAuditView {
  return viewFor(input, query, integrityInput, nowMs, false);
}

export async function exportExportRetentionAudit(input: unknown, query: ExportRetentionAuditQuery,
  format: ExportRetentionAuditFormat, integrityInput: unknown = null, nowMs = Date.now()) {
  if (!['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('导出历史告警审计导出格式无效');
  const view = viewFor(input, query, integrityInput, nowMs, true);
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    const manifest = { version: view.version, schema: view.schema, scope: view.scope, sequence: view.sequence,
      generatedAt: view.generatedAt, degraded: view.degraded, partial: view.partial, total: view.total,
      filters: view.filters, integritySnapshot: view.integritySnapshot };
    text = [JSON.stringify({ type: 'manifest', ...manifest }), ...view.rows.map(row => JSON.stringify({ type: 'action', ...row }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'schema', 'scope', 'sequence', 'generated_at', 'degraded', 'partial', 'total',
      'operation_filter', 'from', 'through', 'integrity_snapshot_json', 'id', 'at', 'operation', 'selection_count',
      'before_incident_count', 'after_incident_count', 'before_failures', 'after_failures'];
    const metadata = ['manifest', view.version, view.schema, view.scope, view.sequence, new Date(view.generatedAt).toISOString(),
      view.degraded, view.partial, view.total, view.filters.operation, view.filters.from, view.filters.through,
      view.integritySnapshot, ...Array(columns.length - 13).fill(null)];
    const rows = [columns, metadata, ...view.rows.map(row => ['action', view.version, view.schema, view.scope, view.sequence,
      new Date(view.generatedAt).toISOString(), view.degraded, view.partial, view.total, view.filters.operation, view.filters.from,
      view.filters.through, null, row.id, new Date(row.at).toISOString(), row.operation, row.selectionCount,
      row.beforeIncidentCount, row.afterIncidentCount, row.beforeFailures, row.afterFailures])];
    text = rows.map(csvRow).join('');
    contentType = 'text/csv; charset=utf-8';
  }
  assertOutputSize(text);
  return { ...view, format, text, contentType, filename: `subhub-export-retention-audit.${format}`,
    bytes: textEncoder.encode(text).byteLength, sha256: await sha256(text) };
}
