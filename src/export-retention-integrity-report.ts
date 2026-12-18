import { readExportRetentionIntegrityScheduler,
  type ExportRetentionIntegrityInspectionHistory, type ExportRetentionIntegrityInspectionStatus } from './export-retention-integrity-scheduler';
import { PublicError, sha256, textEncoder } from './util';

const maxTimestamp = 8_640_000_000_000_000;
const schema = 'subhub.export-retention-integrity-report.v1' as const;
const scope = 'export_retention_integrity_scheduler' as const;
const statuses = new Set<ExportRetentionIntegrityInspectionStatus>(['verified', 'invalid', 'failed']);

export const EXPORT_RETENTION_INTEGRITY_REPORT_LIMITS = Object.freeze({
  page: 32,
  outputBytes: 256 * 1024,
});

export type ExportRetentionIntegrityReportFormat = 'json' | 'ndjson' | 'csv';
export type ExportRetentionIntegrityReportStatus = Exclude<ExportRetentionIntegrityInspectionStatus, 'never'>;

export interface ExportRetentionIntegrityReportQuery {
  beforeId: number | null;
  fromAt: number | null;
  throughAt: number | null;
  status: ExportRetentionIntegrityReportStatus | null;
  limit: number;
}

export interface ExportRetentionIntegrityReportRow {
  id: number;
  at: number;
  status: Exclude<ExportRetentionIntegrityInspectionStatus, 'never'>;
  digest: string | null;
  bytes: number | null;
  profileCount: number | null;
  issueCount: number;
}

export interface ExportRetentionIntegrityReportView {
  version: 1;
  schema: typeof schema;
  scope: typeof scope;
  sequence: number;
  generatedAt: number;
  degraded: false;
  partial: boolean;
  total: number;
  filters: {
    status: ExportRetentionIntegrityReportStatus | null;
    from: string | null;
    through: string | null;
  };
  counts: {
    verified: number;
    invalid: number;
    failed: number;
  };
  latest: ExportRetentionIntegrityReportRow | null;
  rows: ExportRetentionIntegrityReportRow[];
  nextBefore: number | null;
}

const isInteger = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const isTimestamp = (value: unknown): value is number => isInteger(value, 0, maxTimestamp);
const isFormat = (value: string): value is ExportRetentionIntegrityReportFormat =>
  value === 'json' || value === 'ndjson' || value === 'csv';

function validateQuery(query: ExportRetentionIntegrityReportQuery, nowMs: number, exporting: boolean): void {
  if (!query || typeof query !== 'object' || !isTimestamp(nowMs) ||
      (query.beforeId !== null && !isInteger(query.beforeId, 1)) ||
      (query.fromAt !== null && !isTimestamp(query.fromAt)) ||
      (query.throughAt !== null && !isTimestamp(query.throughAt)) ||
      (query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt) ||
      (query.status !== null && !statuses.has(query.status)) ||
      !isInteger(query.limit, 1, EXPORT_RETENTION_INTEGRITY_REPORT_LIMITS.page) ||
      exporting && (query.beforeId !== null || query.limit > EXPORT_RETENTION_INTEGRITY_REPORT_LIMITS.page)) {
    throw new PublicError('保留包完整性巡检报告查询无效');
  }
}

function parsePositive(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^[1-9]\d{0,15}$/u.test(value)) return undefined;
  const parsed = Number(value);
  return isInteger(parsed, 1) ? parsed : undefined;
}

function parseTime(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return undefined;
  const parsed = Date.parse(value);
  return isTimestamp(parsed) && new Date(parsed).toISOString() === value ? parsed : undefined;
}

/** Parse the bounded history query used by both the JSON view and downloads. */
export function parseExportRetentionIntegrityReportQuery(params: URLSearchParams,
  exporting = false): ExportRetentionIntegrityReportQuery {
  const allowed = new Set(['beforeId', 'from', 'through', 'status', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => {
    if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true;
  });
  if (exporting && (params.has('beforeId') || params.has('limit'))) invalid = true;
  const beforeId = parsePositive(params.get('beforeId'));
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const statusValue = params.get('status');
  const status = statusValue === null ? null : statuses.has(statusValue as ExportRetentionIntegrityReportStatus)
    ? statusValue as ExportRetentionIntegrityReportStatus : undefined;
  const limitValue = params.get('limit') ?? String(EXPORT_RETENTION_INTEGRITY_REPORT_LIMITS.page);
  const limit = /^(?:[1-9]|[12]\d|3[0-2])$/u.test(limitValue) ? Number(limitValue) : undefined;
  if (invalid || beforeId === undefined || fromAt === undefined || throughAt === undefined || status === undefined ||
      limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt) {
    throw new PublicError('保留包完整性巡检报告查询无效');
  }
  return { beforeId, fromAt, throughAt, status, limit };
}

export function parseExportRetentionIntegrityReportExportQuery(params: URLSearchParams): {
  format: ExportRetentionIntegrityReportFormat;
  query: ExportRetentionIntegrityReportQuery;
} {
  const formatValue = params.get('format') ?? 'json';
  if (!isFormat(formatValue) || params.getAll('format').length > 1) {
    throw new PublicError('保留包完整性巡检报告导出参数无效');
  }
  const filters = new URLSearchParams(params);
  filters.delete('format');
  try {
    return { format: formatValue, query: parseExportRetentionIntegrityReportQuery(filters, true) };
  } catch (error) {
    if (error instanceof PublicError) throw new PublicError('保留包完整性巡检报告导出参数无效');
    throw error;
  }
}

function rowFromHistory(entry: ExportRetentionIntegrityInspectionHistory): ExportRetentionIntegrityReportRow {
  return { id: entry.id, at: entry.at, status: entry.status, digest: entry.digest, bytes: entry.bytes,
    profileCount: entry.profileCount, issueCount: entry.issueCount };
}

function sourcePartial(history: ExportRetentionIntegrityInspectionHistory[], sequence: number): boolean {
  if (history.length === 0) return sequence > 0;
  if (history[0].id > 1 || history.at(-1)!.id < sequence) return true;
  return history.some((entry, index) => index > 0 && entry.id !== history[index - 1]!.id + 1);
}

function viewFor(input: unknown, query: ExportRetentionIntegrityReportQuery, nowMs: number,
  exporting: boolean): ExportRetentionIntegrityReportView {
  validateQuery(query, nowMs, exporting);
  const read = readExportRetentionIntegrityScheduler(input, nowMs);
  if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝读取报告');
  const state = read.state;
  const history = state.history.map(rowFromHistory);
  const selected = history.filter(row => (query.status === null || row.status === query.status) &&
    (query.fromAt === null || row.at >= query.fromAt) && (query.throughAt === null || row.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(row => row.id < query.beforeId!);
  const rows = exporting ? before : before.slice(-query.limit).reverse();
  const counts = { verified: 0, invalid: 0, failed: 0 };
  for (const row of selected) counts[row.status] += 1;
  const sequence = state.nextId - 1;
  const latest = state.history.at(-1) ? rowFromHistory(state.history.at(-1)!) : null;
  return { version: 1, schema, scope, sequence, generatedAt: nowMs, degraded: false,
    partial: sourcePartial(state.history, sequence), total: selected.length,
    filters: { status: query.status, from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() }, counts, latest, rows,
    nextBefore: !exporting && before.length > rows.length ? rows.at(-1)?.id ?? null : null };
}

export function queryExportRetentionIntegrityReport(input: unknown, query: ExportRetentionIntegrityReportQuery,
  nowMs = Date.now()): ExportRetentionIntegrityReportView {
  return viewFor(input, query, nowMs, false);
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[=+\-@]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function csvRow(values: unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

function assertOutputSize(text: string): number {
  const bytes = textEncoder.encode(text).byteLength;
  if (bytes > EXPORT_RETENTION_INTEGRITY_REPORT_LIMITS.outputBytes) {
    throw new PublicError('保留包完整性巡检报告导出超出大小限制');
  }
  return bytes;
}

export async function exportExportRetentionIntegrityReport(input: unknown,
  query: ExportRetentionIntegrityReportQuery, format: ExportRetentionIntegrityReportFormat,
  nowMs = Date.now()) {
  if (!isFormat(format)) throw new PublicError('保留包完整性巡检报告导出格式无效');
  const view = viewFor(input, query, nowMs, true);
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    const manifest = { version: view.version, schema: view.schema, scope: view.scope, sequence: view.sequence,
      generatedAt: view.generatedAt, degraded: view.degraded, partial: view.partial, total: view.total,
      filters: view.filters, counts: view.counts, latest: view.latest };
    text = [JSON.stringify({ type: 'manifest', ...manifest }),
      ...view.rows.map(row => JSON.stringify({ type: 'inspection', ...row }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'schema', 'scope', 'sequence', 'generated_at', 'degraded', 'partial',
      'total', 'status_filter', 'from', 'through', 'counts_json', 'latest_json', 'id', 'at', 'status', 'digest', 'bytes',
      'profile_count', 'issue_count'];
    const metadata = ['manifest', view.version, view.schema, view.scope, view.sequence,
      new Date(view.generatedAt).toISOString(), view.degraded, view.partial, view.total, view.filters.status,
      view.filters.from, view.filters.through, view.counts, view.latest, ...Array(columns.length - 14).fill(null)];
    const rows = [columns, metadata, ...view.rows.map(row => ['inspection', view.version, view.schema, view.scope,
      view.sequence, new Date(view.generatedAt).toISOString(), view.degraded, view.partial, view.total,
      view.filters.status, view.filters.from, view.filters.through, null, null, row.id, new Date(row.at).toISOString(),
      row.status, row.digest, row.bytes, row.profileCount, row.issueCount])];
    text = rows.map(csvRow).join('');
    contentType = 'text/csv; charset=utf-8';
  }
  const bytes = assertOutputSize(text);
  return { ...view, format, text, contentType,
    filename: `subhub-export-retention-integrity-report.${format}`, bytes, sha256: await sha256(text) };
}
