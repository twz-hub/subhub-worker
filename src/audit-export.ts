import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, isAuditedAction, normalizeAuditLog, type AuditEntry, selectAuditEntries, summarizeAuditEntries } from './audit-log';
import { PublicError, sha256, textEncoder, validCalendarDate } from './util';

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
  dimension: string;
  action?: string;
  status?: number;
  outcome?: string;
  day?: string;
  hour?: string;
  count?: number;
  success?: number;
  rejected?: number;
  failed?: number;
  total?: number;
  successRatePercentage?: number;
  rejectedRatePercentage?: number;
  failedRatePercentage?: number;
}

const auditStatisticsDimensions = ['action', 'status', 'outcome', 'day', 'hour'] as const;
type AuditStatisticsDimension = typeof auditStatisticsDimensions[number];

function parseAuditStatisticsGrouping(url: URL, scope: string): AuditStatisticsDimension[] | null {
  const values = url.searchParams.getAll('groupBy');
  if (!values.length) return null;
  const requested = values[0].split(',');
  if (scope !== 'statistics' || values.length !== 1 || requested.length < 1 || requested.length > 3 ||
      new Set(requested).size !== requested.length || requested.some(value =>
        !auditStatisticsDimensions.includes(value as AuditStatisticsDimension))) {
    throw new PublicError('审计导出分组参数无效');
  }
  return auditStatisticsDimensions.filter(dimension => requested.includes(dimension));
}

interface GroupedAuditStatisticsOptions {
  includeOutcomeRates: boolean;
  minGroupCount: number | null;
  minFailedRatePercentage: number | null;
  rankBy: 'count' | 'failedRate' | null;
  order: 'asc' | 'desc';
  limit: number | null;
}

function groupedAuditStatisticsRows(entries: AuditEntry[], groupBy: AuditStatisticsDimension[], options: GroupedAuditStatisticsOptions): AuditStatisticsRow[] {
  const groups = new Map<string, AuditStatisticsRow & { counts: { success: number; rejected: number; failed: number } }>();
  for (const entry of entries) {
    const dimensions = { action: entry.action, status: entry.status, outcome: entry.outcome, day: entry.at.slice(0, 10),
      hour: `${entry.at.slice(0, 13)}:00:00.000Z` };
    const key = JSON.stringify(groupBy.map(dimension => dimensions[dimension]));
    const group = groups.get(key);
    if (group) {
      group.count = (group.count ?? 0) + 1;
      group.counts[entry.outcome]++;
    } else groups.set(key, { dimension: groupBy.join('_'), ...Object.fromEntries(groupBy.map(dimension =>
      [dimension, dimensions[dimension]])), count: 1,
      counts: { success: Number(entry.outcome === 'success'), rejected: Number(entry.outcome === 'rejected'),
        failed: Number(entry.outcome === 'failed') } });
  }
  const rows = [...groups.values()].filter(group => (options.minGroupCount === null || group.count! >= options.minGroupCount) &&
    (options.minFailedRatePercentage === null || group.counts.failed * 100 >= options.minFailedRatePercentage * group.count!));
  rows.sort((first, second) => {
    if (options.rankBy === 'count') {
      const countOrder = second.count! - first.count!;
      if (countOrder !== 0) return countOrder * (options.order === 'desc' ? 1 : -1);
    }
    if (options.rankBy === 'failedRate') {
      const rateOrder = second.counts.failed * first.count! - first.counts.failed * second.count!;
      if (rateOrder !== 0) return rateOrder * (options.order === 'desc' ? 1 : -1);
      const volumeOrder = second.count! - first.count!;
      if (volumeOrder !== 0) return volumeOrder;
    }
    for (const dimension of groupBy) {
      const firstValue = first[dimension]!, secondValue = second[dimension]!;
      if (firstValue < secondValue) return -1;
      if (firstValue > secondValue) return 1;
    }
    return 0;
  });
  return (options.limit === null ? rows : rows.slice(0, options.limit)).map(({ counts, ...row }) => options.includeOutcomeRates ? { ...row, success: counts.success, rejected: counts.rejected,
    failed: counts.failed, total: row.count,
    successRatePercentage: Math.round(counts.success * 10_000 / row.count!) / 100,
    rejectedRatePercentage: Math.round(counts.rejected * 10_000 / row.count!) / 100,
    failedRatePercentage: Math.round(counts.failed * 10_000 / row.count!) / 100 } : row);
}

export interface AuditChainProofExport {
  integrity: 'verified' | 'invalid';
  globalHead: string;
  chainEntries: number;
  expectedRetainedEntries: number;
  entries: unknown[];
}

function auditExportEvidence(input: unknown, retained: AuditEntry[], sequence: number, nowMs: number, retentionMs: number) {
  if (input === null || input === undefined) {
    return { integrity: 'verified' as const, expectedSequence: 0, retainedRange: null,
      missingRanges: [] as Array<{ from: number; through: number }>, rejectedRetainedEntries: 0 };
  }
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!raw || raw.version !== 1 || !Number.isSafeInteger(raw.sequence) || Number(raw.sequence) < 0 || !Array.isArray(raw.entries)) {
    return { integrity: 'invalid' as const, expectedSequence: null, retainedRange: retained.length
      ? { from: retained[0].id, through: retained.at(-1)!.id } : null,
    missingRanges: [] as Array<{ from: number; through: number }>, rejectedRetainedEntries: 0 };
  }

  const normalizedIds = new Set(retained.map(entry => entry.id));
  const rawIds = new Set<number>();
  let rejectedRetainedEntries = 0;
  for (const candidate of raw.entries.slice(-AUDIT_MAX_ENTRIES)) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      rejectedRetainedEntries++;
      continue;
    }
    const entry = candidate as Record<string, unknown>;
    const at = typeof entry.at === 'string' && validCalendarDate(entry.at) ? Date.parse(entry.at) : NaN;
    if (Number.isFinite(at) && at <= nowMs - retentionMs) continue;
    const valid = Number.isSafeInteger(entry.id) && Number(entry.id) >= 1 && typeof entry.action === 'string' &&
      isAuditedAction(entry.action) && Number.isInteger(entry.status) && Number(entry.status) >= 100 &&
      Number(entry.status) <= 599 && Number.isFinite(at) && at <= nowMs;
    if (!valid || !normalizedIds.has(Number(entry.id)) || rawIds.has(Number(entry.id))) rejectedRetainedEntries++;
    if (valid) rawIds.add(Number(entry.id));
  }
  const missingRanges: Array<{ from: number; through: number }> = [];
  let expected = 1;
  for (const entry of retained) {
    if (entry.id > expected) missingRanges.push({ from: expected, through: entry.id - 1 });
    expected = entry.id + 1;
  }
  if (expected <= Number(raw.sequence)) missingRanges.push({ from: expected, through: Number(raw.sequence) });
  const sequenceInvalid = Number(raw.sequence) < sequence || Number(raw.sequence) < (retained.at(-1)?.id ?? 0);
  const integrity = sequenceInvalid || rejectedRetainedEntries > 0 ? 'invalid' : missingRanges.length ? 'partial' : 'verified';
  return { integrity, expectedSequence: Number(raw.sequence), retainedRange: retained.length
    ? { from: retained[0].id, through: retained.at(-1)!.id } : null,
  missingRanges, rejectedRetainedEntries };
}

const chainEntryKeys = new Set(['id', 'at', 'action', 'status', 'actor', 'outcome', 'previousHash', 'hash']);
const auditHash = /^[a-f0-9]{64}$/;
const AUDIT_PROOF_CHAIN_LIMIT = 4096;
const AUDIT_EXPORT_PAGE_LIMIT = 100;

interface AuditExportCursor {
  version: 1;
  sequence: number;
  afterId: number;
  pageSize: number;
  format: 'json' | 'ndjson' | 'csv';
  scope: 'full' | 'summary' | 'entries' | 'statistics';
  filters: { query: string };
}

interface AuditExportPage {
  snapshotSequence: number;
  afterId: number;
  pageSize: number;
  matched: number;
  returned: number;
  hasMore: boolean;
  nextCursor: string | null;
  partial: boolean;
}

function encodeAuditExportCursor(cursor: AuditExportCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeAuditExportCursor(value: string): AuditExportCursor {
  try {
    if (!/^[A-Za-z0-9_-]{1,2048}$/.test(value)) throw new Error();
    const base64 = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4);
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error();
    const cursor = decoded as Record<string, unknown>;
    const sequence = cursor.sequence;
    const afterId = cursor.afterId;
    const pageSize = cursor.pageSize;
    const filters = cursor.filters;
    const filterQuery = filters && typeof filters === 'object' && !Array.isArray(filters)
      ? (filters as Record<string, unknown>).query : undefined;
    if (Object.keys(cursor).sort().join(',') !== 'afterId,filters,format,pageSize,scope,sequence,version' ||
        cursor.version !== 1 || !Number.isSafeInteger(sequence) || Number(sequence) < 0 ||
        !Number.isSafeInteger(afterId) || Number(afterId) < 1 || Number(afterId) > Number(sequence) ||
        !Number.isSafeInteger(pageSize) || Number(pageSize) < 1 || Number(pageSize) > AUDIT_EXPORT_PAGE_LIMIT ||
        !['json', 'ndjson', 'csv'].includes(String(cursor.format)) ||
        !['full', 'summary', 'entries', 'statistics'].includes(String(cursor.scope)) ||
        !filters || typeof filters !== 'object' || Array.isArray(filters) ||
        Object.keys(filters as object).length !== 1 || typeof filterQuery !== 'string' || filterQuery.length > 4096) throw new Error();
    return cursor as unknown as AuditExportCursor;
  } catch {
    throw new PublicError('审计导出续页游标无效');
  }
}

function exportSelectorUrl(url: URL): URL {
  const selector = new URL(url.origin + url.pathname);
  url.searchParams.forEach((value, key) => {
    if (!['cursor', 'pageSize', 'groupBy', 'includeOutcomeRates', 'minGroupCount', 'minFailedRatePercentage',
      'rankBy', 'order', 'limit'].includes(key)) selector.searchParams.append(key, value);
  });
  return selector;
}

function selectorFingerprint(url: URL, format: string, scope: string): string {
  const pairs: string[] = [];
  url.searchParams.forEach((value, key) => {
    if (key !== 'cursor' && key !== 'pageSize' && key !== 'format' && key !== 'scope') pairs.push(`${key}=${value}`);
  });
  pairs.push(`format=${format}`, `scope=${scope}`);
  pairs.sort();
  return pairs.join('&');
}

function pageAuditEntries(retained: AuditEntry[], selected: AuditEntry[], sequence: number,
  cursor: AuditExportCursor | null, pageSize: number, fingerprint: string,
  format: AuditExportCursor['format'], scope: AuditExportCursor['scope']): { entries: AuditEntry[]; page: AuditExportPage } {
  const afterId = cursor?.afterId ?? 0;
  const snapshotEntries = retained.filter(entry => entry.id <= sequence);
  const availableIds = snapshotEntries.filter(entry => entry.id > afterId).map(entry => entry.id);
  let partial = false;
  if (afterId > 0) {
    let expectedId = afterId + 1;
    for (const id of availableIds) {
      if (id !== expectedId) partial = true;
      expectedId = id + 1;
    }
    if (expectedId <= sequence) partial = true;
  } else if (snapshotEntries.some((entry, index) => index > 0 && entry.id !== snapshotEntries[index - 1].id + 1)) {
    partial = true;
  }
  const candidates = selected.filter(entry => entry.id > afterId && entry.id <= sequence);
  const entries = candidates.slice(0, pageSize);
  const hasMore = candidates.length > pageSize;
  const nextCursor = hasMore && entries.length > 0 ? encodeAuditExportCursor({ version: 1, sequence,
    afterId: entries.at(-1)!.id, pageSize, format, scope,
    filters: { query: fingerprint } }) : null;
  return { entries, page: { snapshotSequence: sequence, afterId, pageSize, matched: candidates.length,
    returned: entries.length, hasMore, nextCursor, partial } };
}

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

export function auditExport(input: unknown, url: URL, nowMs = Date.now(), proof?: AuditChainProofExport, retentionMs = AUDIT_RETENTION_MS) {
  const format = url.searchParams.get('format') || 'json';
  const scope = url.searchParams.get('scope') ?? 'full';
  const cursorValues = url.searchParams.getAll('cursor');
  const pageSizeValues = url.searchParams.getAll('pageSize');
  if (url.searchParams.getAll('format').length > 1 || url.searchParams.getAll('scope').length > 1 ||
      cursorValues.length > 1 || pageSizeValues.length > 1 ||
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
  const groupBy = parseAuditStatisticsGrouping(url, scope);
  const outcomeRateValues = url.searchParams.getAll('includeOutcomeRates');
  const includeOutcomeRates = outcomeRateValues[0] === 'true';
  const minGroupCountText = url.searchParams.get('minGroupCount');
  const minGroupCount = minGroupCountText === null ? null : /^(?:[1-9]\d{0,2})$/.test(minGroupCountText)
    ? Number(minGroupCountText) : undefined;
  const minFailedRateText = url.searchParams.get('minFailedRatePercentage');
  const minFailedRatePercentage = minFailedRateText === null ? null : /^(?:0|[1-9]\d?|100)$/.test(minFailedRateText)
    ? Number(minFailedRateText) : undefined;
  const rankByValue = url.searchParams.get('rankBy');
  const rankBy = rankByValue === null ? null : rankByValue === 'count' || rankByValue === 'failedRate' ? rankByValue : undefined;
  const orderValue = url.searchParams.get('order');
  const order = orderValue === null ? 'desc' : orderValue === 'asc' || orderValue === 'desc' ? orderValue : undefined;
  const limitText = url.searchParams.get('limit');
  const limit = limitText === null ? null : /^(?:[1-9]\d?|1\d\d|200)$/.test(limitText) ? Number(limitText) : undefined;
  if (['minGroupCount', 'minFailedRatePercentage', 'rankBy', 'order', 'limit'].some(key => url.searchParams.getAll(key).length > 1) ||
      outcomeRateValues.length > 1 || outcomeRateValues.length === 1 && outcomeRateValues[0] !== 'true' && outcomeRateValues[0] !== 'false' ||
      outcomeRateValues.length > 0 && (scope !== 'statistics' || groupBy === null || groupBy.includes('outcome')) ||
      minGroupCountText !== null && (minGroupCount === undefined || minGroupCount === null || minGroupCount > AUDIT_MAX_ENTRIES ||
        scope !== 'statistics' || groupBy === null) ||
      minFailedRateText !== null && (minFailedRatePercentage === undefined || scope !== 'statistics' || groupBy === null ||
        groupBy.includes('outcome') || !includeOutcomeRates) ||
      rankByValue !== null && (rankBy === undefined || scope !== 'statistics' || groupBy === null ||
        rankBy === 'failedRate' && (!includeOutcomeRates || groupBy.includes('outcome'))) ||
      orderValue !== null && (order === undefined || rankBy === null) ||
      limitText !== null && (limit === undefined || rankBy === null)) {
    throw new PublicError('审计导出结果率参数无效');
  }
  const pageSizeText = pageSizeValues[0] ?? null;
  if (pageSizeText !== null && !/^(?:[1-9]|[1-9]\d|100)$/.test(pageSizeText)) {
    throw new PublicError('审计导出分页参数无效');
  }
  const pageSize = pageSizeText === null ? null : Number(pageSizeText);
  const aggregation = scope === 'statistics' && groupBy !== null && (minGroupCount !== null ||
    minFailedRatePercentage !== null || rankBy !== null || limit !== null) ? {
      minGroupCount, minFailedRatePercentage, rankBy, order: rankBy === null ? null : order, limit,
    } : null;
  if (aggregation !== null && (pageSize !== null || cursorValues.length > 0)) {
    throw new PublicError('审计统计排序筛选不支持按审计明细续页');
  }
  const cursor = cursorValues.length ? decodeAuditExportCursor(cursorValues[0]) : null;
  const selector = exportSelectorUrl(url);
  const fingerprint = selectorFingerprint(url, format, scope);
  if (cursor && (cursor.format !== format || cursor.scope !== scope || cursor.filters.query !== fingerprint ||
      pageSize !== null && pageSize !== cursor.pageSize)) {
    throw new PublicError('审计导出续页游标与查询不匹配');
  }
  const selected = selectAuditEntries(input, selector, nowMs, 'export', retentionMs);
  const normalized = normalizeAuditLog(input, nowMs, retentionMs);
  const paginationEnabled = pageSize !== null || cursor !== null;
  let entries = selected.entries;
  let page: AuditExportPage | null = null;
  const evidence = auditExportEvidence(input, normalized.entries, normalized.sequence, nowMs, retentionMs);
  if (paginationEnabled) {
    const paged = pageAuditEntries(selected.retained, selected.entries, cursor?.sequence ?? normalized.sequence,
      cursor, pageSize ?? cursor!.pageSize, fingerprint, format as AuditExportCursor['format'], scope as AuditExportCursor['scope']);
    if (cursor && cursor.sequence !== normalized.sequence) throw new PublicError('审计导出快照已变化，请重新开始');
    entries = paged.entries;
    page = { ...paged.page, partial: paged.page.partial || evidence.integrity !== 'verified' };
  }
  const computedSummary = summarizeAuditEntries(entries);
  const summary = scope === 'entries' || scope === 'statistics' ? undefined : computedSummary;
  const statistics = scope === 'statistics' ? groupBy === null
    ? auditStatisticsRows(computedSummary) : groupedAuditStatisticsRows(entries, groupBy, { includeOutcomeRates,
      minGroupCount: minGroupCount ?? null, minFailedRatePercentage: minFailedRatePercentage ?? null,
      rankBy: rankBy ?? null, order: order ?? 'desc', limit: limit ?? null }) : undefined;
  const includesHour = groupBy?.includes('hour') ?? false;
  const metadata = { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'retained_admin_operations',
    maxEntries: AUDIT_MAX_ENTRIES, retentionDays: retentionMs / 86_400_000, count: entries.length, completeHistory: false,
    exportEvidence: evidence, ...(scope === 'entries' ? {} : auditTimeStatistics(entries, nowMs)), filters: aggregation === null ? selected.filters : {
      ...selected.filters, aggregation }, summary,
    ...(includeOutcomeRates ? { includeOutcomeRates: true } : {}),
    ...(page === null ? {} : { pagination: page }) };
  const rows = scope === 'summary' || scope === 'statistics' ? undefined : entries;
  if (format === 'csv') {
    const columns = ['record_type', 'version', 'generated_at', 'scope', 'count', 'complete_history', 'export_evidence', 'filters', 'summary',
      'entry_id', 'entry_at', 'action', 'status', 'actor', 'outcome', 'stat_dimension', 'stat_action', 'stat_status',
      'stat_outcome', 'stat_day', 'stat_count', 'stat_success', 'stat_rejected', 'stat_failed', 'stat_total'];
    const rateColumns = includeOutcomeRates ? ['stat_success_rate_percentage', 'stat_rejected_rate_percentage',
      'stat_failed_rate_percentage'] : [];
    columns.push(...rateColumns);
    if (includesHour) columns.push('stat_hour');
    if (page !== null) columns.push('pagination');
    const row = (values: unknown[]) => values.map(auditCsvCell).join(',') + '\r\n';
    const metadataRow = ['metadata', metadata.version, metadata.generatedAt, metadata.scope, metadata.count,
      metadata.completeHistory, metadata.exportEvidence, metadata.filters, metadata.summary, ...Array(16 + rateColumns.length).fill(null),
      ...(includesHour ? [null] : []),
      ...(page === null ? [] : [metadata.pagination])];
    const entryRows = (rows ?? []).map(entry => ['entry', null, null, null, null, null, null, null, null,
      entry.id, entry.at, entry.action, entry.status, entry.actor, entry.outcome, ...Array(10 + rateColumns.length).fill(null),
      ...(page === null ? [] : [null])]);
    const statisticRows = (statistics ?? []).map(statistic => ['statistic', null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, statistic.dimension, statistic.action, statistic.status,
      statistic.outcome, statistic.day, statistic.count, statistic.success, statistic.rejected, statistic.failed, statistic.total,
      ...(includeOutcomeRates ? [statistic.successRatePercentage, statistic.rejectedRatePercentage, statistic.failedRatePercentage] : []),
      ...(includesHour ? [statistic.hour] : []),
      ...(page === null ? [] : [null])]);
    const text = '\uFEFF' + row(columns) + row(metadataRow) + [...entryRows, ...statisticRows].map(row).join('');
    return { format, text, contentType: 'text/csv; charset=utf-8' };
  }
  return { format, text: format === 'json' ? JSON.stringify({ ...metadata, ...(scope === 'statistics' ? { statistics } : {}), entries: rows }) :
    [JSON.stringify({ type: 'metadata', ...metadata }), ...(rows ?? []).map(entry => JSON.stringify({ type: 'entry', ...entry })),
      ...(statistics ?? []).map(statistic => JSON.stringify({ type: 'statistic', ...statistic }))].join('\n') + '\n',
    contentType: format === 'json' ? 'application/json' : 'application/x-ndjson' };
}
