import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, type AuditEntry, selectAuditEntries, summarizeAuditEntries } from './audit-log';
import { PublicError, sha256, textEncoder } from './util';

export async function auditAttachmentIntegrity(text: string): Promise<{ sha256: string; bytes: number }> {
  return { sha256: await sha256(text), bytes: textEncoder.encode(text).byteLength };
}

export function auditCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function auditTimeStatistics(entries: AuditEntry[], nowMs: number) {
  const timestamps = entries.map(entry => entry.at).sort();
  const timeRange = { from: timestamps[0] ?? null, through: timestamps.at(-1) ?? null };
  const ageDistribution = { underOneHour: 0, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 };
  for (const entry of entries) {
    const ageMs = nowMs - Date.parse(entry.at);
    if (ageMs < 3_600_000) ageDistribution.underOneHour++;
    else if (ageMs < 24 * 3_600_000) ageDistribution.oneToTwentyFourHours++;
    else ageDistribution.atLeastTwentyFourHours++;
  }
  const entryAges = entries.map(entry => nowMs - Date.parse(entry.at)).sort((first, second) => first - second);
  const middleAge = Math.floor(entryAges.length / 2);
  const medianAgeMs = entryAges.length
    ? entryAges.length % 2 ? entryAges[middleAge] : Math.round((entryAges[middleAge - 1] + entryAges[middleAge]) / 2)
    : null;
  const p90AgeMs = entryAges.length ? entryAges[Math.ceil(entryAges.length * 0.9) - 1] : null;
  let largestGapMs: number | null = null;
  if (timestamps.length > 1) {
    largestGapMs = 0;
    for (let index = 1; index < timestamps.length; index++) {
      largestGapMs = Math.max(largestGapMs, Date.parse(timestamps[index]) - Date.parse(timestamps[index - 1]));
    }
  }
  return {
    timeRange,
    timeRangeAgeMs: { oldest: timeRange.from === null ? null : nowMs - Date.parse(timeRange.from),
      newest: timeRange.through === null ? null : nowMs - Date.parse(timeRange.through) },
    largestGapMs,
    ageDistribution,
    medianAgeMs,
    p90AgeMs,
  };
}

export function auditExport(input: unknown, url: URL, nowMs = Date.now()) {
  const format = url.searchParams.get('format') || 'json';
  const scope = url.searchParams.get('scope') ?? 'full';
  if (!['json', 'ndjson', 'csv'].includes(format) || !['full', 'summary', 'entries'].includes(scope)) {
    throw new PublicError('审计导出参数无效');
  }
  const { entries, filters } = selectAuditEntries(input, url, nowMs, 'export');
  const metadata = { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'retained_admin_operations',
    maxEntries: AUDIT_MAX_ENTRIES, retentionDays: AUDIT_RETENTION_MS / 86_400_000, count: entries.length, completeHistory: false,
    ...(scope === 'entries' ? {} : auditTimeStatistics(entries, nowMs)),
    filters, summary: scope === 'entries' ? undefined : summarizeAuditEntries(entries) };
  const rows = scope === 'summary' ? undefined : entries;
  if (format === 'csv') {
    const columns = ['record_type', 'version', 'generated_at', 'scope', 'count', 'complete_history', 'filters', 'summary',
      'entry_id', 'entry_at', 'action', 'status', 'actor', 'outcome'];
    const row = (values: unknown[]) => values.map(auditCsvCell).join(',') + '\r\n';
    const metadataRow = ['metadata', metadata.version, metadata.generatedAt, metadata.scope, metadata.count,
      metadata.completeHistory, metadata.filters, metadata.summary];
    const entryRows = (rows ?? []).map(entry => ['entry', null, null, null, null, null, null, null,
      entry.id, entry.at, entry.action, entry.status, entry.actor, entry.outcome]);
    const text = '\uFEFF' + row(columns) + row(metadataRow) + entryRows.map(row).join('');
    return { format, text, contentType: 'text/csv; charset=utf-8' };
  }
  return { format, text: format === 'json' ? JSON.stringify({ ...metadata, entries: rows }) :
    [JSON.stringify({ type: 'metadata', ...metadata }), ...(rows ?? []).map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n',
    contentType: format === 'json' ? 'application/json' : 'application/x-ndjson' };
}
