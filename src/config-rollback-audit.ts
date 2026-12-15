import { PublicError } from './util';

export const CONFIG_ROLLBACK_AUDIT_LIMITS = Object.freeze({ entries: 64, bytes: 64 * 1024, maxAgeMs: 30 * 86_400_000 });

export type ConfigRollbackAuditStatus = 'success' | 'rejected';
export interface ConfigRollbackAuditEntry {
  id: number;
  at: number;
  targetRevision: number;
  expectedRevision: number;
  resultingRevision: number | null;
  status: ConfigRollbackAuditStatus;
  reason?: 'stale_revision' | 'missing_target' | 'state_changed' | 'invalid_request';
}
export interface ConfigRollbackAuditState { version: 1; sequence: number; entries: ConfigRollbackAuditEntry[] }

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const empty = (): ConfigRollbackAuditState => ({ version: 1, sequence: 0, entries: [] });

function validEntry(value: unknown, nowMs: number): value is ConfigRollbackAuditEntry {
  if (!isRecord(value) || !integer(value.id) || value.id < 1 || !integer(value.at) || value.at > nowMs ||
      value.at > MAX_TIMESTAMP || value.at <= nowMs - CONFIG_ROLLBACK_AUDIT_LIMITS.maxAgeMs ||
      !integer(value.targetRevision) || !integer(value.expectedRevision) ||
      !(value.resultingRevision === null || integer(value.resultingRevision)) ||
      (value.status !== 'success' && value.status !== 'rejected')) return false;
  if (value.status === 'success' && value.resultingRevision === null || value.status === 'rejected' && value.resultingRevision !== null) return false;
  if (value.reason !== undefined && !['stale_revision', 'missing_target', 'state_changed', 'invalid_request'].includes(String(value.reason))) return false;
  return true;
}

export function normalizeConfigRollbackAudit(input: unknown, nowMs = Date.now()): ConfigRollbackAuditState {
  if (!isRecord(input) || input.version !== 1 || !integer(input.sequence) || !Array.isArray(input.entries)) return empty();
  const entries: ConfigRollbackAuditEntry[] = [];
  let sequence = Number(input.sequence);
  for (const value of input.entries.slice(-CONFIG_ROLLBACK_AUDIT_LIMITS.entries)) {
    if (!validEntry(value, nowMs) || entries.some(entry => entry.id === value.id)) continue;
    entries.push({ id: value.id, at: value.at, targetRevision: value.targetRevision,
      expectedRevision: value.expectedRevision, resultingRevision: value.resultingRevision, status: value.status,
      ...(value.reason !== undefined && { reason: value.reason as ConfigRollbackAuditEntry['reason'] }) });
    sequence = Math.max(sequence, value.id);
  }
  entries.sort((left, right) => left.id - right.id);
  return { version: 1, sequence, entries };
}

export function appendConfigRollbackAudit(input: unknown, event: Omit<ConfigRollbackAuditEntry, 'id' | 'at'>, nowMs = Date.now()) {
  const state = normalizeConfigRollbackAudit(input, nowMs);
  if (!integer(nowMs) || nowMs > MAX_TIMESTAMP || state.sequence >= Number.MAX_SAFE_INTEGER ||
      !integer(event.targetRevision) || !integer(event.expectedRevision) ||
      !(event.resultingRevision === null || integer(event.resultingRevision)) ||
      (event.status === 'success') === (event.resultingRevision === null)) return state;
  const entry: ConfigRollbackAuditEntry = { ...event, id: state.sequence + 1, at: nowMs };
  const entries = [...state.entries, entry];
  let result: ConfigRollbackAuditState = { version: 1, sequence: entry.id, entries };
  while (entries.length > CONFIG_ROLLBACK_AUDIT_LIMITS.entries || JSON.stringify(result).length > CONFIG_ROLLBACK_AUDIT_LIMITS.bytes) {
    if (entries.length <= 1) break;
    entries.shift();
    result = { version: 1, sequence: entry.id, entries };
  }
  return result;
}

function parseLimit(value: string | null) {
  if (value === null) return 50;
  if (!/^(?:[1-9]|[1-5]\d|6[0-4])$/.test(value)) throw new PublicError('回滚审计分页参数无效');
  return Number(value);
}

function parseBound(value: string | null, nowMs: number) {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw new PublicError('回滚审计时间范围无效');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > nowMs || new Date(parsed).toISOString() !== value) throw new PublicError('回滚审计时间范围无效');
  return parsed;
}

export function configRollbackAuditQuery(params: URLSearchParams, nowMs = Date.now()) {
  const allowed = new Set(['limit', 'before', 'status', 'since', 'until', 'targetRevision', 'expectedRevision',
    'resultingRevision', 'reason', 'format']);
  let duplicate = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) duplicate = true; });
  if (duplicate) throw new PublicError('回滚审计查询参数无效');
  const limit = parseLimit(params.get('limit'));
  const beforeText = params.get('before');
  if (beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText)) throw new PublicError('回滚审计游标无效');
  const before = beforeText === null ? null : Number(beforeText);
  if (before !== null && !Number.isSafeInteger(before)) throw new PublicError('回滚审计游标无效');
  const status = params.get('status');
  if (status !== null && status !== 'success' && status !== 'rejected') throw new PublicError('回滚审计状态无效');
  const since = parseBound(params.get('since'), nowMs), until = parseBound(params.get('until'), nowMs);
  if (since !== null && until !== null && since > until) throw new PublicError('回滚审计时间范围无效');
  const parseRevision = (key: string) => {
    const value = params.get(key);
    if (value === null) return null;
    if (!/^(?:0|[1-9]\d{0,15})$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new PublicError('回滚审计版本筛选无效');
    }
    return Number(value);
  };
  const targetRevision = parseRevision('targetRevision');
  const expectedRevision = parseRevision('expectedRevision');
  const resultingRevisionText = params.get('resultingRevision');
  const resultingRevision = resultingRevisionText === null ? undefined : resultingRevisionText === 'none' ? null :
    /^(?:0|[1-9]\d{0,15})$/.test(resultingRevisionText) && Number.isSafeInteger(Number(resultingRevisionText))
      ? Number(resultingRevisionText) : NaN;
  if (Number.isNaN(resultingRevision)) throw new PublicError('回滚审计结果版本筛选无效');
  const reasonText = params.get('reason');
  const validReasons = ['stale_revision', 'missing_target', 'state_changed', 'invalid_request', 'none'];
  if (reasonText !== null && !validReasons.includes(reasonText)) throw new PublicError('回滚审计拒绝原因无效');
  const reason = reasonText as ConfigRollbackAuditEntry['reason'] | 'none' | null;
  const format = params.get('format');
  if (format !== null && format !== 'jsonl') throw new PublicError('回滚审计导出格式无效');
  return { limit, before, status: status as ConfigRollbackAuditStatus | null, since, until, targetRevision,
    expectedRevision, resultingRevision, reason, format: format as 'jsonl' | null };
}

export function configRollbackAuditView(input: unknown, query: ReturnType<typeof configRollbackAuditQuery>, nowMs = Date.now()) {
  const state = normalizeConfigRollbackAudit(input, nowMs);
  const matching = state.entries.filter(entry => (query.before === null || entry.id < query.before) &&
    (query.status === null || entry.status === query.status) &&
    (query.targetRevision === null || entry.targetRevision === query.targetRevision) &&
    (query.expectedRevision === null || entry.expectedRevision === query.expectedRevision) &&
    (query.resultingRevision === undefined || entry.resultingRevision === query.resultingRevision) &&
    (query.reason === null || (query.reason === 'none' ? entry.reason === undefined : entry.reason === query.reason)) &&
    (query.since === null || entry.at >= query.since) && (query.until === null || entry.at <= query.until));
  const entries = matching.slice(-query.limit).reverse();
  const nextBefore = matching.length > entries.length && entries.length ? entries.at(-1)!.id : null;
  return { version: 1 as const, scope: 'config_rollback_operations_audit' as const,
    retention: { maxEntries: CONFIG_ROLLBACK_AUDIT_LIMITS.entries, maxAgeDays: 30, retainedEntries: state.entries.length },
    filters: { status: query.status, since: query.since === null ? null : new Date(query.since).toISOString(),
      until: query.until === null ? null : new Date(query.until).toISOString(), targetRevision: query.targetRevision,
      expectedRevision: query.expectedRevision, resultingRevision: query.resultingRevision === undefined ? null :
        query.resultingRevision === null ? 'none' : query.resultingRevision,
      reason: query.reason },
    entries: entries.map(entry => ({ ...entry, at: new Date(entry.at).toISOString() })), nextBefore: nextBefore === null ? null : String(nextBefore) };
}

export function configRollbackAuditExport(input: unknown, query: ReturnType<typeof configRollbackAuditQuery>, nowMs = Date.now()) {
  const view = configRollbackAuditView(input, query, nowMs);
  const text = view.entries.map(entry => JSON.stringify(entry)).join('\n') + (view.entries.length ? '\n' : '');
  return { text, contentType: 'application/x-ndjson', filename: 'subhub-config-rollback-audit.ndjson', nextBefore: view.nextBefore };
}
