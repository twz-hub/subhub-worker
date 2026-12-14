import { exportClientProfiles, type ExportClientProfile } from './export-client-profiles';
import type { negotiateExport } from './export-preflight';
import { PublicError, textEncoder } from './util';

export const NEGOTIATION_AUDIT_RETENTION_MS = 7 * 86_400_000;
export const NEGOTIATION_AUDIT_MAX_ENTRIES = 256;
export const NEGOTIATION_AUDIT_MAX_BYTES = 96 * 1024;

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_NODES = 500;
const profiles = new Map(exportClientProfiles().map(profile => [profile.profileId, profile]));
const nodeReasonCodes = new Set([
  'AUTHENTICATION_FIELD_EMPTY', 'HOST_INVALID', 'PORT_INVALID', 'TLS_FLAGS_INVALID',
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

export interface NegotiationAuditState {
  version: 1;
  sequence: number;
  entries: NegotiationAuditEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const safeInteger = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;

const validTimestamp = (value: unknown, nowMs: number): value is number =>
  safeInteger(value, 0, MAX_TIMESTAMP) && Number(value) <= nowMs && Number(value) > nowMs - NEGOTIATION_AUDIT_RETENTION_MS;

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

function normalizeEntry(value: unknown, nowMs: number): NegotiationAuditEntry | null {
  if (!isRecord(value) || !safeInteger(value.id, 1) || !validTimestamp(value.at, nowMs) ||
      !safeInteger(value.nodeCount, 0, MAX_NODES) || !safeInteger(value.excludedCount, 0, MAX_NODES) ||
      value.excludedCount > value.nodeCount) return null;
  const fields = dimensions(value);
  if (!fields) return null;
  return { id: value.id, at: value.at, ...fields, nodeCount: value.nodeCount, excludedCount: value.excludedCount,
    nodeReasonCounts: nodeReasons(reasonCounts(value.nodeReasonCounts, 'code', nodeReasonCodes, value.excludedCount)),
    capabilityReasonCounts: capabilityReasons(reasonCounts(value.capabilityReasonCounts, 'reason', capabilityReasonCodes, MAX_NODES)) };
}

function boundEntries(state: NegotiationAuditState) {
  let bytes = 128;
  let start = state.entries.length;
  while (start && state.entries.length - start < NEGOTIATION_AUDIT_MAX_ENTRIES) {
    bytes += textEncoder.encode(JSON.stringify(state.entries[start - 1])).length + 1;
    if (bytes > NEGOTIATION_AUDIT_MAX_BYTES) break;
    start--;
  }
  state.entries = state.entries.slice(start);
  return state;
}

export function normalizeNegotiationAudit(input: unknown, nowMs = Date.now()): NegotiationAuditState {
  const state: NegotiationAuditState = { version: 1, sequence: 0, entries: [] };
  if (!safeInteger(nowMs, 0, MAX_TIMESTAMP) || !isRecord(input) || input.version !== 1 || !Array.isArray(input.entries)) return state;
  const entries: NegotiationAuditEntry[] = [];
  const seen = new Set<number>();
  for (const candidate of input.entries.slice(-NEGOTIATION_AUDIT_MAX_ENTRIES * 4)) {
    const entry = normalizeEntry(candidate, nowMs);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  entries.sort((left, right) => left.id - right.id);
  const sequence = safeInteger(input.sequence, 0) ? Number(input.sequence) : 0;
  state.sequence = Math.max(sequence, entries.at(-1)?.id ?? 0);
  state.entries = entries;
  return boundEntries(state);
}

export function pruneNegotiationAudit(state: NegotiationAuditState, nowMs = Date.now()): NegotiationAuditState {
  if (state.entries.every(entry => validTimestamp(entry.at, nowMs))) return state;
  return { ...state, entries: state.entries.filter(entry => validTimestamp(entry.at, nowMs)) };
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
  const state = input ?? normalizeNegotiationAudit(null, at);
  if (!safeInteger(at, 0, MAX_TIMESTAMP) || state.sequence >= Number.MAX_SAFE_INTEGER) return state;
  const entry = reportEntry(report, state.sequence + 1, at);
  if (!entry) return state;
  const entries = state.entries.filter(item => validTimestamp(item.at, at));
  entries.push(entry);
  return boundEntries({ version: 1, sequence: entry.id, entries });
}

function parseQuery(params: URLSearchParams) {
  const allowed = new Set(['profileId', 'outcome', 'limit', 'before']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('导出协商审计查询无效'); });
  const profileId = params.get('profileId'), outcome = params.get('outcome');
  const limit = params.get('limit') ?? '50', before = params.get('before');
  if (profileId !== null && !profiles.has(profileId) || outcome !== null && !validOutcome(outcome) ||
      !/^(?:[1-9]\d?|100)$/.test(limit) || before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !safeInteger(Number(before), 1))) {
    throw new PublicError('导出协商审计查询无效');
  }
  return { profileId, outcome, limit: Number(limit), before: before === null ? null : Number(before) };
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
  const filters = parseQuery(params);
  const { profileId, outcome, before, limit } = filters;
  const state = normalizeNegotiationAudit(input, nowMs);
  const matching = state.entries.filter(entry => (!profileId || entry.profileId === profileId) && (!outcome || entry.outcome === outcome));
  const older = matching.filter(entry => before === null || entry.id < before);
  const entries = older.slice(-limit).reverse();
  return { version: 1, scope: 'bounded_export_negotiation_audit', generatedAt: nowMs, filters, entries,
    nextBefore: older.length > limit ? entries.at(-1)!.id : null, summary: aggregate(matching) };
}
