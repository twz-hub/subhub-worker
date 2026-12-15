import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction, type AuditEntry, selectAuditEntries, summarizeAuditEntries } from './audit-log';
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

interface AuditStatisticsRow {
  dimension: 'action' | 'action_outcome' | 'status' | 'outcome' | 'utc_day';
  action?: string;
  status?: number;
  outcome?: string;
  day?: string;
  count?: number;
  success?: number;
  rejected?: number;
  failed?: number;
  total?: number;
}

export interface AuditChainProofExport {
  integrity: 'verified' | 'invalid';
  globalHead: string;
  chainEntries: number;
  expectedRetainedEntries: number;
  entries: unknown[];
}

const chainEntryKeys = new Set(['id', 'at', 'action', 'status', 'actor', 'outcome', 'previousHash', 'hash']);
const auditHash = /^[a-f0-9]{64}$/;
const AUDIT_PROOF_CHAIN_LIMIT = 4096;

function auditChainProofExport(format: string, proof: AuditChainProofExport, nowMs: number) {
  if (!proof || (proof.integrity !== 'verified' && proof.integrity !== 'invalid') ||
      typeof proof.globalHead !== 'string' || !Array.isArray(proof.entries) ||
      !Number.isSafeInteger(proof.chainEntries) || proof.chainEntries < 0 || proof.chainEntries > AUDIT_PROOF_CHAIN_LIMIT ||
      !Number.isSafeInteger(proof.expectedRetainedEntries) || proof.expectedRetainedEntries < 0 ||
      proof.expectedRetainedEntries > AUDIT_MAX_ENTRIES) throw new PublicError('审计链证据无效');
  const rows = proof.entries.map((candidate, index) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new PublicError('审计链证据无效');
    const entry = candidate as Record<string, unknown>;
    const expectedOutcome = Number(entry.status) < 400 ? 'success' : Number(entry.status) < 500 ? 'rejected' : 'failed';
    if (Object.keys(entry).some(key => !chainEntryKeys.has(key)) || !Number.isSafeInteger(entry.id) || Number(entry.id) < 1 ||
        typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at)) || new Date(Date.parse(entry.at)).toISOString() !== entry.at ||
        typeof entry.action !== 'string' || !isAuditedAction(entry.action) || !Number.isInteger(entry.status) ||
        Number(entry.status) < 100 || Number(entry.status) > 599 || entry.actor !== 'admin' || entry.outcome !== expectedOutcome ||
        typeof entry.previousHash !== 'string' || !auditHash.test(entry.previousHash) ||
        typeof entry.hash !== 'string' || !auditHash.test(entry.hash) ||
        proof.integrity === 'verified' && index > 0 && entry.previousHash !== (proof.entries[index - 1] as Record<string, unknown>).hash ||
        index > 0 && Number(entry.id) <= Number((proof.entries[index - 1] as Record<string, unknown>).id)) {
      throw new PublicError('审计链证据无效');
    }
    return { id: Number(entry.id), at: entry.at, action: entry.action, status: Number(entry.status), actor: 'admin' as const,
      outcome: entry.outcome as AuditEntry['outcome'], previousHash: entry.previousHash, hash: entry.hash };
  });
  if (proof.chainEntries < rows.length || proof.integrity === 'verified' && rows.length !== 0 && rows.at(-1)!.hash !== proof.globalHead ||
      rows.length === 0 && !auditHash.test(proof.globalHead)) throw new PublicError('审计链证据无效');
  const segmentAnchor = rows[0]?.previousHash ?? (auditHash.test(proof.globalHead) ? proof.globalHead : null);
  const globalHead = auditHash.test(proof.globalHead) ? proof.globalHead : null;
  const metadata = { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'retained_admin_audit_chain_proof',
    algorithm: 'SHA-256/subhub-audit-chain-v1', integrity: proof.integrity, expectedRetainedEntries: proof.expectedRetainedEntries,
    retainedEntries: rows.length, chainEntries: proof.chainEntries, completeRetainedSet: rows.length === proof.expectedRetainedEntries,
    segment: { firstId: rows[0]?.id ?? null, lastId: rows.at(-1)?.id ?? null,
      anchor: segmentAnchor, head: rows.at(-1)?.hash ?? globalHead }, globalHead };
  if (format === 'json') return { format, text: JSON.stringify({ ...metadata, entries: rows }), contentType: 'application/json; charset=utf-8' };
  if (format === 'ndjson') return { format, text: [JSON.stringify({ type: 'metadata', ...metadata }),
    ...rows.map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n',
  contentType: 'application/x-ndjson; charset=utf-8' };
  const columns = ['record_type', 'version', 'generated_at', 'integrity', 'algorithm', 'expected_retained_entries',
    'retained_entries', 'chain_entries', 'complete_retained_set', 'first_id', 'last_id', 'segment_anchor', 'segment_head',
    'global_head', 'entry_id', 'entry_at', 'action', 'status', 'actor', 'outcome', 'previous_hash', 'hash'];
  const row = (values: unknown[]) => values.map(auditCsvCell).join(',') + '\r\n';
  return { format, text: '\uFEFF' + row(columns) + row(['metadata', metadata.version, metadata.generatedAt, metadata.integrity,
    metadata.algorithm, metadata.expectedRetainedEntries, metadata.retainedEntries, metadata.chainEntries,
    metadata.completeRetainedSet, metadata.segment.firstId, metadata.segment.lastId, metadata.segment.anchor,
    metadata.segment.head, metadata.globalHead]) + rows.map(entry => row(['entry', null, null, null, null, null, null, null,
    null, null, null, null, null, null, entry.id, entry.at, entry.action, entry.status, entry.actor, entry.outcome,
    entry.previousHash, entry.hash])).join(''), contentType: 'text/csv; charset=utf-8' };
}

function auditStatisticsRows(summary: ReturnType<typeof summarizeAuditEntries>): AuditStatisticsRow[] {
  return [
    ...summary.byAction.map(({ action, count }) => ({ dimension: 'action' as const, action, count })),
    ...summary.byActionOutcome.map(({ action, success, rejected, failed, total }) =>
      ({ dimension: 'action_outcome' as const, action, success, rejected, failed, total })),
    ...summary.byStatus.map(({ status, count }) => ({ dimension: 'status' as const, status, count })),
    ...Object.entries(summary.byOutcome).map(([outcome, count]) =>
      ({ dimension: 'outcome' as const, outcome, count })),
    ...summary.byUtcDay.map(({ day, count, byOutcome }) =>
      ({ dimension: 'utc_day' as const, day, count, ...byOutcome })),
  ];
}

export function auditExport(input: unknown, url: URL, nowMs = Date.now(), proof?: AuditChainProofExport) {
  const format = url.searchParams.get('format') || 'json';
  const scope = url.searchParams.get('scope') ?? 'full';
  if (url.searchParams.getAll('format').length > 1 || url.searchParams.getAll('scope').length > 1 ||
      !['json', 'ndjson', 'csv'].includes(format) || !['full', 'summary', 'entries', 'statistics', 'proof'].includes(scope)) {
    throw new PublicError('审计导出参数无效');
  }
  if (scope === 'proof') {
    let hasUnexpectedParameter = false;
    url.searchParams.forEach((_value, key) => {
      if (key !== 'format' && key !== 'scope') hasUnexpectedParameter = true;
    });
    if (!proof || hasUnexpectedParameter) {
      throw new PublicError('审计证明导出参数无效');
    }
    return auditChainProofExport(format, proof, nowMs);
  }
  const { entries, filters } = selectAuditEntries(input, url, nowMs, 'export');
  const computedSummary = summarizeAuditEntries(entries);
  const summary = scope === 'entries' || scope === 'statistics' ? undefined : computedSummary;
  const statistics = scope === 'statistics' ? auditStatisticsRows(computedSummary) : undefined;
  const metadata = { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'retained_admin_operations',
    maxEntries: AUDIT_MAX_ENTRIES, retentionDays: AUDIT_RETENTION_MS / 86_400_000, count: entries.length, completeHistory: false,
    ...(scope === 'entries' ? {} : auditTimeStatistics(entries, nowMs)), filters, summary };
  const rows = scope === 'summary' || scope === 'statistics' ? undefined : entries;
  if (format === 'csv') {
    const columns = ['record_type', 'version', 'generated_at', 'scope', 'count', 'complete_history', 'filters', 'summary',
      'entry_id', 'entry_at', 'action', 'status', 'actor', 'outcome', 'stat_dimension', 'stat_action', 'stat_status',
      'stat_outcome', 'stat_day', 'stat_count', 'stat_success', 'stat_rejected', 'stat_failed', 'stat_total'];
    const row = (values: unknown[]) => values.map(auditCsvCell).join(',') + '\r\n';
    const metadataRow = ['metadata', metadata.version, metadata.generatedAt, metadata.scope, metadata.count,
      metadata.completeHistory, metadata.filters, metadata.summary];
    const entryRows = (rows ?? []).map(entry => ['entry', null, null, null, null, null, null, null,
      entry.id, entry.at, entry.action, entry.status, entry.actor, entry.outcome]);
    const statisticRows = (statistics ?? []).map(statistic => ['statistic', null, null, null, null, null, null, null,
      null, null, null, null, null, null, statistic.dimension, statistic.action, statistic.status,
      statistic.outcome, statistic.day, statistic.count, statistic.success, statistic.rejected, statistic.failed, statistic.total]);
    const text = '\uFEFF' + row(columns) + row(metadataRow) + [...entryRows, ...statisticRows].map(row).join('');
    return { format, text, contentType: 'text/csv; charset=utf-8' };
  }
  return { format, text: format === 'json' ? JSON.stringify({ ...metadata, ...(scope === 'statistics' ? { statistics } : {}), entries: rows }) :
    [JSON.stringify({ type: 'metadata', ...metadata }), ...(rows ?? []).map(entry => JSON.stringify({ type: 'entry', ...entry })),
      ...(statistics ?? []).map(statistic => JSON.stringify({ type: 'statistic', ...statistic }))].join('\n') + '\n',
    contentType: format === 'json' ? 'application/json' : 'application/x-ndjson' };
}
