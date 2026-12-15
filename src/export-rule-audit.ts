import { PublicError } from './util';

export const EXPORT_RULE_AUDIT_LIMITS = Object.freeze({ entries: 256, bytes: 64 * 1024, maxAgeMs: 90 * 86_400_000 });

export type ExportRuleAuditAction = 'create' | 'update' | 'enable' | 'disable' | 'delete' | 'invalid';
export type ExportRuleAuditReason = 'invalid_request' | 'revision_conflict' | 'storage_corrupt' | 'not_found' | 'no_change';
export interface ExportRuleAuditEntry {
  id: number;
  at: number;
  action: ExportRuleAuditAction;
  status: 'success' | 'rejected';
  ruleId: string | null;
  stateRevisionBefore: number | null;
  stateRevisionAfter: number | null;
  ruleRevisionBefore: number | null;
  ruleRevisionAfter: number | null;
  reason?: ExportRuleAuditReason;
}
export interface ExportRuleAuditState { version: 1; sequence: number; entries: ExportRuleAuditEntry[] }

const actions = new Set<ExportRuleAuditAction>(['create', 'update', 'enable', 'disable', 'delete', 'invalid']);
const reasons = new Set<ExportRuleAuditReason>(['invalid_request', 'revision_conflict', 'storage_corrupt', 'not_found', 'no_change']);
const entryKeys = new Set(['id', 'at', 'action', 'status', 'ruleId', 'stateRevisionBefore', 'stateRevisionAfter',
  'ruleRevisionBefore', 'ruleRevisionAfter', 'reason']);
const empty = (): ExportRuleAuditState => ({ version: 1, sequence: 0, entries: [] });
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const optionalRevision = (value: unknown) => value === null || integer(value);

function validEntry(value: unknown, nowMs: number): value is ExportRuleAuditEntry {
  if (!record(value) || Object.keys(value).some(key => !entryKeys.has(key)) || !integer(value.id) || value.id < 1 || !integer(value.at) || value.at > nowMs ||
      value.at <= nowMs - EXPORT_RULE_AUDIT_LIMITS.maxAgeMs || !actions.has(value.action as ExportRuleAuditAction) ||
      value.status !== 'success' && value.status !== 'rejected' ||
      !(value.ruleId === null || typeof value.ruleId === 'string' && /^[\w-]{1,64}$/.test(value.ruleId)) ||
      !optionalRevision(value.stateRevisionBefore) || !optionalRevision(value.stateRevisionAfter) ||
      !optionalRevision(value.ruleRevisionBefore) || !optionalRevision(value.ruleRevisionAfter)) return false;
  if (value.reason !== undefined && !reasons.has(value.reason as ExportRuleAuditReason)) return false;
  if (value.status === 'success' && (value.reason !== undefined || value.stateRevisionAfter === null) ||
      value.status === 'rejected' && (value.reason === undefined || value.stateRevisionAfter !== null || value.ruleRevisionAfter !== null)) return false;
  return true;
}

export function normalizeExportRuleAudit(input: unknown, nowMs = Date.now()): ExportRuleAuditState {
  if (!record(input) || input.version !== 1 || !integer(input.sequence) || !Array.isArray(input.entries)) return empty();
  const entries: ExportRuleAuditEntry[] = [];
  let sequence = Number(input.sequence);
  for (const candidate of input.entries.slice(-EXPORT_RULE_AUDIT_LIMITS.entries)) {
    if (!validEntry(candidate, nowMs) || entries.some(entry => entry.id === candidate.id)) continue;
    entries.push({ id: candidate.id, at: candidate.at, action: candidate.action, status: candidate.status,
      ruleId: candidate.ruleId, stateRevisionBefore: candidate.stateRevisionBefore,
      stateRevisionAfter: candidate.stateRevisionAfter, ruleRevisionBefore: candidate.ruleRevisionBefore,
      ruleRevisionAfter: candidate.ruleRevisionAfter, ...(candidate.reason && { reason: candidate.reason }) });
    sequence = Math.max(sequence, candidate.id);
  }
  entries.sort((left, right) => left.id - right.id);
  return { version: 1, sequence, entries };
}

export function readExportRuleAudit(input: unknown, nowMs = Date.now()) {
  if (input === undefined || input === null) return { state: empty(), degraded: false };
  const validEnvelope = record(input) && Object.keys(input).every(key => ['version', 'sequence', 'entries'].includes(key)) &&
    input.version === 1 && integer(input.sequence) && Array.isArray(input.entries) &&
    input.entries.length <= EXPORT_RULE_AUDIT_LIMITS.entries;
  const state = normalizeExportRuleAudit(input, nowMs);
  if (!validEnvelope || !record(input) || !Array.isArray(input.entries)) return { state, degraded: true };
  const rawEntries = input.entries as unknown[];
  const unique = new Set<number>();
  let previousId = 0;
  let degraded = JSON.stringify(state).length > EXPORT_RULE_AUDIT_LIMITS.bytes;
  for (const candidate of rawEntries) {
    const candidateAt = record(candidate) && Number.isSafeInteger(candidate.at) ? Number(candidate.at) : nowMs;
    if (!validEntry(candidate, candidateAt) || candidateAt > nowMs || unique.has(candidate.id) ||
        candidate.id <= previousId || candidate.id > Number(input.sequence)) {
      degraded = true;
      continue;
    }
    unique.add(candidate.id);
    previousId = candidate.id;
  }
  return { state, degraded };
}

type AuditEvent = Omit<ExportRuleAuditEntry, 'id' | 'at'>;

export function appendExportRuleAudit(input: unknown, event: AuditEvent, nowMs = Date.now()): ExportRuleAuditState {
  const read = readExportRuleAudit(input, nowMs);
  if (read.degraded) return read.state;
  const state = read.state;
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || state.sequence >= Number.MAX_SAFE_INTEGER) return state;
  const candidate = { ...event, id: state.sequence + 1, at: nowMs };
  if (!validEntry(candidate, nowMs)) return state;
  const entries = [...state.entries, candidate];
  let next: ExportRuleAuditState = { version: 1, sequence: candidate.id, entries };
  while (entries.length > EXPORT_RULE_AUDIT_LIMITS.entries || JSON.stringify(next).length > EXPORT_RULE_AUDIT_LIMITS.bytes) {
    if (entries.length <= 1) break;
    entries.shift();
    next = { version: 1, sequence: candidate.id, entries };
  }
  return next;
}

function parseBound(value: string | null, nowMs: number) {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw new PublicError('导出规则审计查询无效');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > nowMs || new Date(parsed).toISOString() !== value) throw new PublicError('导出规则审计查询无效');
  return parsed;
}

export function exportRuleAuditQuery(params: URLSearchParams, nowMs = Date.now()) {
  const allowed = new Set(['limit', 'before', 'status', 'action', 'ruleId', 'since', 'until', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const reject = () => { throw new PublicError('导出规则审计查询无效'); };
  if (invalid) reject();
  const limitText = params.get('limit') ?? '50';
  if (!/^(?:[1-9]|[1-9]\d|100)$/.test(limitText)) reject();
  const beforeText = params.get('before');
  if (beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText)) reject();
  const before = beforeText === null ? null : Number(beforeText);
  if (before !== null && !Number.isSafeInteger(before)) reject();
  const status = params.get('status');
  if (status !== null && status !== 'success' && status !== 'rejected') reject();
  const action = params.get('action');
  if (action !== null && !actions.has(action as ExportRuleAuditAction)) reject();
  const ruleId = params.get('ruleId');
  if (ruleId !== null && !/^[\w-]{1,64}$/.test(ruleId)) reject();
  const since = parseBound(params.get('since'), nowMs), until = parseBound(params.get('until'), nowMs);
  if (since !== null && until !== null && since > until) reject();
  const format = params.get('format');
  if (format !== null && format !== 'json' && format !== 'ndjson') reject();
  return { limit: Number(limitText), before, status: status as 'success' | 'rejected' | null,
    action: action as ExportRuleAuditAction | null, ruleId, since, until, format: format as 'json' | 'ndjson' | null };
}

export function exportRuleAuditView(input: unknown, query: ReturnType<typeof exportRuleAuditQuery>, nowMs = Date.now()) {
  const audit = readExportRuleAudit(input, nowMs);
  const state = audit.state;
  const matching = state.entries.filter(entry => (query.before === null || entry.id < query.before) &&
    (query.status === null || entry.status === query.status) && (query.action === null || entry.action === query.action) &&
    (query.ruleId === null || entry.ruleId === query.ruleId) && (query.since === null || entry.at >= query.since) &&
    (query.until === null || entry.at <= query.until));
  const entries = matching.slice(-query.limit).reverse();
  const nextBefore = matching.length > entries.length && entries.length ? entries.at(-1)!.id : null;
  const counts = { success: 0, rejected: 0 };
  const byAction = new Map<string, number>();
  const byReason = new Map<string, number>();
  for (const entry of matching) {
    counts[entry.status]++;
    byAction.set(entry.action, (byAction.get(entry.action) ?? 0) + 1);
    if (entry.reason) byReason.set(entry.reason, (byReason.get(entry.reason) ?? 0) + 1);
  }
  return { version: 1 as const, scope: 'export_validation_rule_operations' as const, generatedAt: new Date(nowMs).toISOString(),
    degraded: audit.degraded,
    retention: { maxEntries: EXPORT_RULE_AUDIT_LIMITS.entries, maxAgeDays: EXPORT_RULE_AUDIT_LIMITS.maxAgeMs / 86_400_000,
      retainedEntries: state.entries.length }, filters: { status: query.status, action: query.action, ruleId: query.ruleId,
      since: query.since === null ? null : new Date(query.since).toISOString(), until: query.until === null ? null : new Date(query.until).toISOString() },
    matchingEntries: matching.length, summary: { ...counts, byAction: [...byAction].sort(([left], [right]) => left.localeCompare(right))
      .map(([action, count]) => ({ action, count })), byReason: [...byReason].sort(([left], [right]) => left.localeCompare(right))
      .map(([reason, count]) => ({ reason, count })) }, entries, nextBefore: nextBefore === null ? null : String(nextBefore) };
}

export function exportRuleAuditDownload(input: unknown, query: ReturnType<typeof exportRuleAuditQuery>, nowMs = Date.now()) {
  const view = exportRuleAuditView(input, query, nowMs);
  if (query.format === 'json') return { text: JSON.stringify(view), contentType: 'application/json',
    filename: 'subhub-export-validation-rules-audit.json', nextBefore: view.nextBefore };
  const text = [JSON.stringify({ type: 'metadata', version: view.version, scope: view.scope, generatedAt: view.generatedAt,
    degraded: view.degraded, retention: view.retention, filters: view.filters, matchingEntries: view.matchingEntries, summary: view.summary,
    nextBefore: view.nextBefore }), ...view.entries.map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n';
  return { text, contentType: 'application/x-ndjson; charset=utf-8', filename: 'subhub-export-validation-rules-audit.ndjson',
    nextBefore: view.nextBefore };
}
