import { exportClientProfiles, type ExportClientProfile } from './export-client-profiles';
import { auditTimeRange } from './audit-log';
import type { negotiateExport } from './export-preflight';
import { PublicError, textEncoder } from './util';

export const NEGOTIATION_AUDIT_RETENTION_MS = 7 * 86_400_000;
export const NEGOTIATION_AUDIT_MAX_ENTRIES = 256;
export const NEGOTIATION_AUDIT_MAX_BYTES = 96 * 1024;
export const NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS = 30 * 86_400_000;
export const NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES = 320;
export const NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES = 96 * 1024;

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_NODES = 500;
const profiles = new Map(exportClientProfiles().map(profile => [profile.profileId, profile]));
const nodeReasonCodes = new Set([
  'AUTHENTICATION_FIELD_EMPTY', 'HOST_INVALID', 'PORT_INVALID', 'TLS_FLAGS_INVALID', 'UDP_FLAG_INVALID', 'REALITY_FIELDS_INVALID',
  'NODE_UNEXPORTABLE', 'FIELDS_NOT_ENCODABLE', 'PROTOCOL_UNSUPPORTED', 'TRANSPORT_UNSUPPORTED', 'EMPTY_FIELDS_OMITTED',
  'SINGBOX_ECH_CONFIG_INVALID', 'ROUND_TRIP_CHANGED', 'ROUND_TRIP_FAILED',
  'INVALID_NODE', 'PROTOCOL_NOT_NEGOTIATED', 'NETWORK_NOT_NEGOTIATED',
  'CLIENT_ANYTLS_REQUIRES_1_12', 'CLIENT_PROTOCOL_REVIEW', 'CLIENT_TRANSPORT_REVIEW',
]);
const capabilityReasonCodes = new Set(['OUTSIDE_CLIENT_PROFILE', 'CLIENT_TRANSPORT_REVIEW', 'TRANSPORT_UNSUPPORTED']);

export type NegotiationReport = ReturnType<typeof negotiateExport>['report'] & { download: boolean };

export interface NegotiationReasonCount { code: string; count: number }
export interface NegotiationCapabilityReasonCount { reason: string; count: number }

export interface NegotiationAuditEntry {
  id: number;
  at: number;
  profileId: string;
  revision: number;
  format: ExportClientProfile['format'];
  source: 'explicit' | 'user_agent_signature';
  download: boolean;
  strategy: 'strict' | 'omit_unsupported';
  outcome: 'accepted' | 'degraded' | 'blocked';
  nodeCount: number;
  excludedCount: number;
  nodeReasonCounts: NegotiationReasonCount[];
  capabilityReasonCounts: NegotiationCapabilityReasonCount[];
}

export interface NegotiationAuditArchiveEntry extends NegotiationAuditEntry {
  archivedAt: number;
}

export interface NegotiationAuditState {
  version: 1;
  sequence: number;
  entries: NegotiationAuditEntry[];
  archive?: NegotiationAuditArchiveEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const safeInteger = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;

const validTimestamp = (value: unknown, nowMs: number, retentionMs = NEGOTIATION_AUDIT_RETENTION_MS): value is number =>
  safeInteger(value, 0, MAX_TIMESTAMP) && Number(value) <= nowMs && Number(value) > nowMs - retentionMs;

const validOutcome = (value: unknown): value is NegotiationAuditEntry['outcome'] =>
  value === 'accepted' || value === 'blocked' || value === 'degraded';

function sortedCounts(counts: Map<string, number>) {
  return [...counts].sort(([left], [right]) => left.localeCompare(right));
}

function nodeReasons(counts: Map<string, number>) {
  return sortedCounts(counts).map(([code, count]) => ({ code, count }));
}

function capabilityReasons(counts: Map<string, number>) {
  return sortedCounts(counts).map(([reason, count]) => ({ reason, count }));
}

function reasonCounts(input: unknown, reasonKey: 'code' | 'reason', known: Set<string>, max: number) {
  const counts = new Map<string, number>();
  if (!Array.isArray(input)) return counts;
  for (const value of input.slice(0, known.size)) {
    if (!isRecord(value) || typeof value[reasonKey] !== 'string' || !known.has(value[reasonKey])) continue;
    if (safeInteger(value.count, 1, max)) counts.set(value[reasonKey], value.count);
  }
  return counts;
}

function increment(counts: Map<string, number>, key: string, amount = 1) {
  counts.set(key, (counts.get(key) ?? 0) + amount);
}

function dimensions(value: Record<string, unknown>) {
  const profile = typeof value.profileId === 'string' && profiles.get(value.profileId);
  const { source, strategy, outcome, download } = value;
  if (!profile || profile.revision !== value.revision || profile.format !== value.format || !validOutcome(outcome) || typeof download !== 'boolean' ||
      source !== 'explicit' && source !== 'user_agent_signature' || strategy !== 'strict' && strategy !== 'omit_unsupported') return;
  return { profileId: profile.profileId, revision: profile.revision, format: profile.format, source, download, strategy, outcome } as const;
}

function normalizeEntry(value: unknown, nowMs: number, retentionMs = NEGOTIATION_AUDIT_RETENTION_MS): NegotiationAuditEntry | null {
  if (!isRecord(value) || !safeInteger(value.id, 1) || !validTimestamp(value.at, nowMs, retentionMs) ||
      !safeInteger(value.nodeCount, 0, MAX_NODES) || !safeInteger(value.excludedCount, 0, MAX_NODES) ||
      value.excludedCount > value.nodeCount) return null;
  const fields = dimensions(value);
  if (!fields) return null;
  return { id: value.id, at: value.at, ...fields, nodeCount: value.nodeCount, excludedCount: value.excludedCount,
    nodeReasonCounts: nodeReasons(reasonCounts(value.nodeReasonCounts, 'code', nodeReasonCodes, value.excludedCount)),
    capabilityReasonCounts: capabilityReasons(reasonCounts(value.capabilityReasonCounts, 'reason', capabilityReasonCodes, MAX_NODES)) };
}

function retainedStart(entries: NegotiationAuditEntry[], maxEntries: number, maxBytes: number) {
  let bytes = 128;
  let start = entries.length;
  while (start && entries.length - start < maxEntries) {
    bytes += textEncoder.encode(JSON.stringify(entries[start - 1])).length + 1;
    if (bytes > maxBytes) break;
    start--;
  }
  return start;
}

function boundAudit(state: NegotiationAuditState, nowMs: number, restoring = false): NegotiationAuditState {
  const start = retainedStart(state.entries, NEGOTIATION_AUDIT_MAX_ENTRIES, NEGOTIATION_AUDIT_MAX_BYTES);
  if (!start && !restoring) return state;
  const overflow = state.entries.slice(0, start).map(entry => ({ ...entry, archivedAt: nowMs }));
  const archive = [...(state.archive ?? []), ...overflow].sort((left, right) => left.id - right.id);
  const archiveStart = retainedStart(archive, NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES, NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES);
  const next: NegotiationAuditState = { version: 1, sequence: state.sequence, entries: state.entries.slice(start) };
  if (archive.length > archiveStart) next.archive = archive.slice(archiveStart);
  return next;
}

function archiveEntry(value: unknown, nowMs: number): NegotiationAuditArchiveEntry | null {
  const entry = normalizeEntry(value, nowMs, NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS);
  if (!entry || !isRecord(value) || !validTimestamp(value.archivedAt, nowMs, NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS) ||
      value.archivedAt < entry.at) return null;
  return { ...entry, archivedAt: value.archivedAt };
}

export function normalizeNegotiationAudit(input: unknown, nowMs = Date.now()): NegotiationAuditState {
  const state: NegotiationAuditState = { version: 1, sequence: 0, entries: [] };
  if (!safeInteger(nowMs, 0, MAX_TIMESTAMP) || !isRecord(input) || input.version !== 1 || !Array.isArray(input.entries)) return state;
  const entries: NegotiationAuditEntry[] = [];
  const archive: NegotiationAuditArchiveEntry[] = [];
  const seen = new Set<number>();
  for (const candidate of input.entries.slice(-NEGOTIATION_AUDIT_MAX_ENTRIES * 4)) {
    const entry = normalizeEntry(candidate, nowMs, NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    if (validTimestamp(entry.at, nowMs)) entries.push(entry);
    else archive.push({ ...entry, archivedAt: nowMs });
  }
  if (Array.isArray(input.archive)) {
    for (const candidate of input.archive.slice(-NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES * 4)) {
      const entry = archiveEntry(candidate, nowMs);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      archive.push(entry);
    }
  }
  entries.sort((left, right) => left.id - right.id);
  const sequence = safeInteger(input.sequence, 0) ? Number(input.sequence) : 0;
  return boundAudit({ version: 1, sequence: Math.max(sequence, ...seen), entries, archive }, nowMs, true);
}

export function pruneNegotiationAudit(state: NegotiationAuditState, nowMs = Date.now()): NegotiationAuditState {
  if (state.entries.every(entry => validTimestamp(entry.at, nowMs)) &&
      !state.archive?.some(entry => !validTimestamp(entry.at, nowMs, NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS))) return state;
  return normalizeNegotiationAudit(state, nowMs);
}

function reportEntry(report: NegotiationReport, id: number, at: number): NegotiationAuditEntry | null {
  const fields = dimensions(report);
  if (!fields || !safeInteger(report.eligibleCount, 0, MAX_NODES) || report.excluded.length > report.eligibleCount) return null;
  const nodes = new Map<string, number>(), capabilities = new Map<string, number>();
  for (const { codes } of report.excluded) {
    for (const code of new Set(codes)) if (nodeReasonCodes.has(code)) increment(nodes, code);
  }
  for (const { reason } of report.rejected) if (capabilityReasonCodes.has(reason)) increment(capabilities, reason);
  return { id, at, ...fields, nodeCount: report.eligibleCount, excludedCount: report.excluded.length,
    nodeReasonCounts: nodeReasons(nodes), capabilityReasonCounts: capabilityReasons(capabilities) };
}

export function recordNegotiation(input: NegotiationAuditState | null, report: NegotiationReport, at = Date.now()): NegotiationAuditState {
  const previous = input ?? normalizeNegotiationAudit(null, at);
  if (!safeInteger(at, 0, MAX_TIMESTAMP)) return previous;
  const state = pruneNegotiationAudit(previous, at);
  if (state.sequence >= Number.MAX_SAFE_INTEGER) return state;
  const entry = reportEntry(report, state.sequence + 1, at);
  if (!entry) return state;
  return boundAudit({ ...state, sequence: entry.id, entries: [...state.entries, entry] }, at);
}

function parseQuery(params: URLSearchParams, archive = false, nowMs = Date.now()) {
  const allowed = new Set(['profileId', 'outcome', 'source', 'strategy', 'download', 'minNodes', 'maxNodes',
    'minExcluded', 'maxExcluded', 'since', 'until', 'limit', 'before']);
  if (archive) {
    allowed.add('archivedSince');
    allowed.add('archivedUntil');
  }
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('导出协商审计查询无效'); });
  const profileId = params.get('profileId'), outcome = params.get('outcome');
  const source = params.get('source'), strategy = params.get('strategy'), downloadText = params.get('download');
  const minNodesText = params.get('minNodes'), maxNodesText = params.get('maxNodes');
  const minExcludedText = params.get('minExcluded'), maxExcludedText = params.get('maxExcluded');
  const minNodes = minNodesText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(minNodesText) ? Number(minNodesText) : null;
  const maxNodes = maxNodesText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(maxNodesText) ? Number(maxNodesText) : null;
  const minExcluded = minExcludedText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(minExcludedText) ? Number(minExcludedText) : null;
  const maxExcluded = maxExcludedText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(maxExcludedText) ? Number(maxExcludedText) : null;
  const since = params.get('since'), until = params.get('until');
  const { sinceMs, untilMs } = auditTimeRange(since, until, nowMs, () => new PublicError('导出协商审计时间范围无效'));
  const limit = params.get('limit') ?? '50', before = params.get('before');
  if (profileId !== null && !profiles.has(profileId) || outcome !== null && !validOutcome(outcome) ||
      source !== null && source !== 'explicit' && source !== 'user_agent_signature' ||
      strategy !== null && strategy !== 'strict' && strategy !== 'omit_unsupported' ||
      downloadText !== null && downloadText !== 'true' && downloadText !== 'false' ||
      minNodesText !== null && (minNodes === null || minNodes > MAX_NODES) ||
      maxNodesText !== null && (maxNodes === null || maxNodes > MAX_NODES) ||
      minExcludedText !== null && (minExcluded === null || minExcluded > MAX_NODES) ||
      maxExcludedText !== null && (maxExcluded === null || maxExcluded > MAX_NODES) ||
      minNodes !== null && maxNodes !== null && minNodes > maxNodes ||
      minExcluded !== null && maxExcluded !== null && minExcluded > maxExcluded ||
      since !== null && sinceMs === null || until !== null && untilMs === null ||
      sinceMs !== null && untilMs !== null && sinceMs > untilMs ||
      !/^(?:[1-9]\d?|100)$/.test(limit) || before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !safeInteger(Number(before), 1))) {
    throw new PublicError('导出协商审计查询无效');
  }
  return { profileId, outcome, source, strategy, download: downloadText === null ? null : downloadText === 'true',
    minNodes, maxNodes, minExcluded, maxExcluded, since, until, sinceMs, untilMs,
    limit: Number(limit), before: before === null ? null : Number(before) };
}

function aggregate(entries: NegotiationAuditEntry[]) {
  const totals = { accepted: 0, degraded: 0, blocked: 0 };
  const nodes = { degraded: new Map<string, number>(), blocked: new Map<string, number>() };
  const capabilities = { degraded: new Map<string, number>(), blocked: new Map<string, number>() };
  for (const entry of entries) {
    const { outcome } = entry;
    totals[outcome]++;
    if (outcome === 'accepted') continue;
    for (const { code, count } of entry.nodeReasonCounts) increment(nodes[outcome], code, count);
    for (const { reason, count } of entry.capabilityReasonCounts) increment(capabilities[outcome], reason, count);
  }
  return { total: entries.length, ...totals,
    degradedNodeReasons: nodeReasons(nodes.degraded), degradedCapabilityReasons: capabilityReasons(capabilities.degraded),
    blockedNodeReasons: nodeReasons(nodes.blocked), blockedCapabilityReasons: capabilityReasons(capabilities.blocked) };
}

export function negotiationAuditView(input: unknown, params = new URLSearchParams(), nowMs = Date.now()) {
  const filters = parseQuery(params, false, nowMs);
  const { profileId, outcome, source, strategy, download, minNodes, maxNodes, minExcluded, maxExcluded,
    sinceMs, untilMs, before, limit } = filters;
  const state = normalizeNegotiationAudit(input, nowMs);
  const matching = state.entries.filter(entry => (!profileId || entry.profileId === profileId) && (!outcome || entry.outcome === outcome) &&
    (!source || entry.source === source) && (!strategy || entry.strategy === strategy) &&
    (download === null || entry.download === download) && (minNodes === null || entry.nodeCount >= minNodes) &&
    (maxNodes === null || entry.nodeCount <= maxNodes) &&
    (minExcluded === null || entry.excludedCount >= minExcluded) && (maxExcluded === null || entry.excludedCount <= maxExcluded) &&
    (sinceMs === null || entry.at >= sinceMs) && (untilMs === null || entry.at <= untilMs));
  const older = matching.filter(entry => before === null || entry.id < before);
  const entries = older.slice(-limit).reverse();
  const { sinceMs: _sinceMs, untilMs: _untilMs, ...publicFilters } = filters;
  return { version: 1, scope: 'bounded_export_negotiation_audit', generatedAt: nowMs, filters: publicFilters, entries,
    nextBefore: older.length > limit ? entries.at(-1)!.id : null, summary: aggregate(matching) };
}

function archiveSelection(input: unknown, params: URLSearchParams, nowMs: number, exporting = false) {
  const filters = parseQuery(params, true, nowMs);
  if (exporting && !params.has('limit')) filters.limit = NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES;
  const { profileId, outcome, source, strategy, download, minNodes, maxNodes, minExcluded, maxExcluded,
    sinceMs, untilMs, before, limit } = filters;
  const archivedSince = params.get('archivedSince');
  const archivedUntil = params.get('archivedUntil');
  const { sinceMs: archivedSinceMs, untilMs: archivedUntilMs } = auditTimeRange(archivedSince, archivedUntil, nowMs,
    () => new PublicError('协商归档时间范围无效'));
  const state = normalizeNegotiationAudit(input, nowMs);
  const matching = (state.archive ?? []).filter(entry =>
    (!profileId || entry.profileId === profileId) && (!outcome || entry.outcome === outcome) &&
    (!source || entry.source === source) && (!strategy || entry.strategy === strategy) &&
    (download === null || entry.download === download) && (minNodes === null || entry.nodeCount >= minNodes) &&
    (maxNodes === null || entry.nodeCount <= maxNodes) &&
    (minExcluded === null || entry.excludedCount >= minExcluded) && (maxExcluded === null || entry.excludedCount <= maxExcluded) &&
    (filters.sinceMs === null || entry.at >= filters.sinceMs) && (filters.untilMs === null || entry.at <= filters.untilMs) &&
    (archivedSinceMs === null || entry.archivedAt >= archivedSinceMs) &&
    (archivedUntilMs === null || entry.archivedAt <= archivedUntilMs));
  const { sinceMs: _sinceMs, untilMs: _untilMs, ...publicFilters } = filters;
  const older = matching.filter(entry => before === null || entry.id < before);
  const entries = older.slice(-limit).reverse();
  const metadata = { version: 1, scope: 'bounded_export_negotiation_audit_archive', generatedAt: nowMs,
    filters: { ...publicFilters, ...(archivedSince ? { archivedSince } : {}), ...(archivedUntil ? { archivedUntil } : {}) },
    nextBefore: older.length > limit ? entries.at(-1)!.id : null, retentionMs: NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS };
  return { entries, metadata, matching };
}

export function negotiationAuditArchiveView(input: unknown, params = new URLSearchParams(), nowMs = Date.now()) {
  const { entries, metadata, matching } = archiveSelection(input, params, nowMs);
  return { ...metadata, entries, summary: aggregate(matching) };
}

export function negotiationAuditArchivePage(input: unknown, query: URLSearchParams, nowMs: number) {
  const { entries, metadata } = archiveSelection(input, query, nowMs, true);
  return { ...metadata, count: entries.length, entries };
}

export function negotiationAuditArchiveExport(input: unknown, params: URLSearchParams, nowMs = Date.now()) {
  const format = params.get('format') ?? 'json';
  if (params.getAll('format').length > 1 || format !== 'json' && format !== 'ndjson' && format !== 'csv') {
    throw new PublicError('协商归档导出格式无效');
  }
  const query = new URLSearchParams(params);
  query.delete('format');
  const { entries, ...manifest } = negotiationAuditArchivePage(input, query, nowMs);
  const text = format === 'json' ? JSON.stringify({ ...manifest, entries }) : format === 'ndjson' ? [
    JSON.stringify({ type: 'metadata', ...manifest }),
    ...entries.map(entry => JSON.stringify({ type: 'entry', ...entry })),
  ].join('\n') + '\n' : negotiationArchiveCsv(manifest, entries);
  return { text, filename: `subhub-negotiation-archive.${format}`,
    contentType: format === 'json' ? 'application/json' : format === 'ndjson' ? 'application/x-ndjson' : 'text/csv' };
}

function negotiationArchiveCsv(manifest: Record<string, unknown>, entries: NegotiationAuditArchiveEntry[]) {
  const columns = ['record_type', 'version', 'scope', 'generated_at', 'count', 'next_before', 'retention_ms',
    'filters_json', 'id', 'at', 'archived_at', 'profile_id', 'revision', 'format', 'source', 'download', 'strategy',
    'outcome', 'node_count', 'excluded_count', 'node_reason_counts_json', 'capability_reason_counts_json'];
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? '' : typeof value === 'string' ? value :
      typeof value === 'object' ? JSON.stringify(value) : String(value);
    const safe = /^[\u0000-\u0020\uFEFF]*[=+@-]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const row = (value: Record<string, unknown>) => `${columns.map(column => cell(value[column])).join(',')}\r\n`;
  return '\uFEFF' + `${columns.map(cell).join(',')}\r\n` + row({ record_type: 'metadata', version: manifest.version,
    scope: manifest.scope, generated_at: manifest.generatedAt, count: manifest.count, next_before: manifest.nextBefore,
    retention_ms: manifest.retentionMs, filters_json: manifest.filters }) + entries.map(entry => row({ record_type: 'entry',
    id: entry.id, at: new Date(entry.at).toISOString(), archived_at: new Date(entry.archivedAt).toISOString(),
    profile_id: entry.profileId, revision: entry.revision, format: entry.format, source: entry.source,
    download: entry.download, strategy: entry.strategy, outcome: entry.outcome, node_count: entry.nodeCount,
    excluded_count: entry.excludedCount, node_reason_counts_json: entry.nodeReasonCounts,
    capability_reason_counts_json: entry.capabilityReasonCounts })).join('');
}
