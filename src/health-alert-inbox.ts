import { PublicError } from './util';

export const HEALTH_ALERT_INBOX_LIMITS = Object.freeze({ incidents: 64, bytes: 48 * 1024, page: 50, maxPage: 100,
  auditEvents: 12, auditPage: 50, auditMaxPage: 100, auditOutputBytes: 256 * 1024,
  batchActions: 64, minSnoozeMs: 60_000, maxSnoozeMs: 7 * 86_400_000 });

export type HealthAlertInboxCode = 'HEALTH_SUCCESS_RATE_LOW' | 'HEALTH_LATENCY_HIGH' | 'HEALTH_SUCCESS_RATE_DECLINING';
export type HealthAlertInboxStatus = 'open' | 'acknowledged' | 'snoozed' | 'recovered' | 'resolved' | 'policy_changed';
export type HealthAlertInboxAuditAction = 'opened' | 'acknowledged' | 'snoozed' | 'recovered' | 'resolved' | 'reopened' | 'policy_changed';
export type HealthAlertPolicyResetReason = 'alerts_disabled' | 'rule_removed' | 'rule_changed';
export interface HealthAlertPolicyReset { ruleId: string; reason: HealthAlertPolicyResetReason }

export interface HealthAlertInboxAuditEvent { action: HealthAlertInboxAuditAction; at: number; actor: 'admin' | 'system' }
export interface HealthAlertInboxIncident {
  id: number;
  revision: number;
  code: HealthAlertInboxCode;
  severity: 'alert';
  status: HealthAlertInboxStatus;
  firstSeenAt: number;
  lastSeenAt: number;
  occurrences: number;
  matchedNodes: number;
  acknowledgedAt: number | null;
  snoozedUntil: number | null;
  recoveredAt: number | null;
  resolvedAt: number | null;
  policyChangedAt: number | null;
  policyChanges: HealthAlertPolicyReset[];
  audit: HealthAlertInboxAuditEvent[];
}
export interface HealthAlertInboxState { version: 2; revision: number; sequence: number; entries: HealthAlertInboxIncident[] }
export interface HealthAlertInboxQuery {
  beforeId: number | null;
  code: HealthAlertInboxCode | null;
  status: HealthAlertInboxStatus | null;
  fromAt: number | null;
  throughAt: number | null;
  lastSeenFromAt: number | null;
  lastSeenThroughAt: number | null;
  limit: number;
}
export type HealthAlertInboxExportFormat = 'json' | 'ndjson' | 'csv';
export type HealthAlertInboxAuditFormat = 'json' | 'ndjson' | 'csv';
export type HealthAlertInboxAuditActor = 'admin' | 'system';
export interface HealthAlertInboxAuditQuery {
  before: string | null;
  incidentId: number | null;
  action: HealthAlertInboxAuditAction | null;
  actor: HealthAlertInboxAuditActor | null;
  fromAt: number | null;
  throughAt: number | null;
  limit: number;
}
export interface HealthAlertInboxAuditRow {
  cursor: string;
  id: number;
  code: HealthAlertInboxCode;
  action: HealthAlertInboxAuditAction;
  actor: HealthAlertInboxAuditActor;
  at: number;
  status: HealthAlertInboxStatus;
  revision: number;
  auditIndex: number;
}
export interface HealthAlertInboxAuditExportQuery {
  query: HealthAlertInboxAuditQuery;
  format: HealthAlertInboxAuditFormat;
}
export interface HealthAlertInboxExportQuery {
  query: HealthAlertInboxQuery;
  format: HealthAlertInboxExportFormat;
}
export interface HealthAlertInboxExportAuditEvent {
  action: HealthAlertInboxAuditAction;
  at: number;
  actor: 'admin' | 'system';
}
export interface HealthAlertInboxExportIncident {
  id: number;
  revision: number;
  code: HealthAlertInboxCode;
  severity: 'alert';
  status: HealthAlertInboxStatus;
  firstSeenAt: number;
  lastSeenAt: number;
  occurrences: number;
  matchedNodes: number;
  acknowledgedAt: number | null;
  snoozedUntil: number | null;
  recoveredAt: number | null;
  resolvedAt: number | null;
  policyChangedAt: number | null;
  policyChangeCount: number;
  policyChangeReasons: HealthAlertPolicyResetReason[];
  audit: HealthAlertInboxExportAuditEvent[];
}
export type HealthAlertInboxActionCommand =
  | { action: 'acknowledge'; expectedStateRevision: number; expectedRevision: number; id: number }
  | { action: 'snooze'; expectedStateRevision: number; expectedRevision: number; id: number; until: number }
  | { action: 'resolve'; expectedStateRevision: number; expectedRevision: number; id: number; confirmed: true };
export type HealthAlertInboxBatchItem =
  | { action: 'acknowledge'; expectedRevision: number; id: number }
  | { action: 'snooze'; expectedRevision: number; id: number; until: number }
  | { action: 'resolve'; expectedRevision: number; id: number; confirmed: true };
export type HealthAlertInboxCommand = HealthAlertInboxActionCommand |
  { action: 'batch'; expectedStateRevision: number; items: HealthAlertInboxBatchItem[] };

const alertCodes = new Set<HealthAlertInboxCode>([
  'HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH', 'HEALTH_SUCCESS_RATE_DECLINING',
]);
const recoveryCodes = new Set(['HEALTH_SUCCESS_RATE_RECOVERED', 'HEALTH_LATENCY_RECOVERED']);
const evaluationStatuses = new Set(['opened', 'ongoing', 'recovery_pending', 'recovered', 'clear', 'unknown']);
const legacyStatuses = new Set<HealthAlertInboxStatus>(['open', 'acknowledged', 'snoozed', 'recovered', 'resolved']);
const statuses = new Set<HealthAlertInboxStatus>([...legacyStatuses, 'policy_changed']);
const legacyActions = new Set<HealthAlertInboxAuditAction>(['opened', 'acknowledged', 'snoozed', 'recovered', 'resolved', 'reopened']);
const actions = new Set<HealthAlertInboxAuditAction>([...legacyActions, 'policy_changed']);
const activeStatuses = new Set<HealthAlertInboxStatus>(['open', 'acknowledged', 'snoozed']);
const terminalStatuses = new Set<HealthAlertInboxStatus>(['recovered', 'resolved', 'policy_changed']);
const maxTimestamp = 8_640_000_000_000_000;
const empty = (): HealthAlertInboxState => ({ version: 2, revision: 0, sequence: 0, entries: [] });
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, maxTimestamp);
const exact = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function encodedSize(value: unknown): number {
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; }
  catch { return Number.POSITIVE_INFINITY; }
}

function readAuditEvent(value: unknown, previousAt: number, nowMs: number, version: number): HealthAlertInboxAuditEvent | null {
  const allowedActions = version === 1 ? legacyActions : actions;
  if (!record(value) || !exact(value, ['action', 'at', 'actor']) || !allowedActions.has(value.action as HealthAlertInboxAuditAction) ||
      !timestamp(value.at) || value.at < previousAt || value.at > nowMs || value.actor !== 'admin' && value.actor !== 'system') return null;
  return { action: value.action as HealthAlertInboxAuditAction, at: Number(value.at), actor: value.actor };
}

function readIncident(value: unknown, nowMs: number, previousId: number, stateRevision: number, version: number): HealthAlertInboxIncident | null {
  const legacyKeys = ['id', 'revision', 'code', 'severity', 'status', 'firstSeenAt', 'lastSeenAt', 'occurrences',
    'matchedNodes', 'acknowledgedAt', 'snoozedUntil', 'recoveredAt', 'resolvedAt', 'audit'];
  const currentKeys = [...legacyKeys.slice(0, -1), 'policyChangedAt', 'policyChanges', 'audit'];
  if (!record(value) || !exact(value, version === 1 ? legacyKeys : currentKeys) ||
      !integer(value.id, 1) || Number(value.id) <= previousId || !integer(value.revision, 1, stateRevision) ||
      typeof value.code !== 'string' || !alertCodes.has(value.code as HealthAlertInboxCode) || value.severity !== 'alert' ||
      !(version === 1 ? legacyStatuses : statuses).has(value.status as HealthAlertInboxStatus) || !timestamp(value.firstSeenAt) || value.firstSeenAt > nowMs ||
      !timestamp(value.lastSeenAt) || value.lastSeenAt < Number(value.firstSeenAt) || value.lastSeenAt > nowMs ||
      !integer(value.occurrences, 1, 1_000_000_000) || !integer(value.matchedNodes, 0, 100) ||
      value.acknowledgedAt !== null && (!timestamp(value.acknowledgedAt) || value.acknowledgedAt > nowMs) ||
      value.status === 'acknowledged' && value.acknowledgedAt === null ||
      value.snoozedUntil !== null && (!timestamp(value.snoozedUntil) || value.status !== 'snoozed') ||
      value.recoveredAt !== null && (!timestamp(value.recoveredAt) || value.recoveredAt > nowMs || value.status !== 'recovered') ||
      value.resolvedAt !== null && (!timestamp(value.resolvedAt) || value.resolvedAt > nowMs || value.status !== 'resolved') ||
      version === 2 && (value.policyChangedAt !== null && (!timestamp(value.policyChangedAt) || value.policyChangedAt > nowMs || value.status !== 'policy_changed') ||
        value.status === 'policy_changed' && (value.policyChangedAt === null || Number(value.policyChangedAt) < Number(value.lastSeenAt))) ||
      version === 2 && (!Array.isArray(value.policyChanges) || value.policyChanges.length > 8 ||
        (value.status === 'policy_changed') !== (value.policyChanges.length > 0)) ||
      value.status === 'snoozed' && value.snoozedUntil === null || value.status === 'recovered' && value.recoveredAt === null ||
      value.status === 'resolved' && value.resolvedAt === null || !Array.isArray(value.audit) ||
      value.audit.length < 1 || value.audit.length > HEALTH_ALERT_INBOX_LIMITS.auditEvents) return null;
  const audit: HealthAlertInboxAuditEvent[] = [];
  for (const raw of value.audit) {
    const event = readAuditEvent(raw, audit.at(-1)?.at ?? Number(value.firstSeenAt), nowMs, version);
    if (!event) return null;
    audit.push(event);
  }
  if (value.status === 'policy_changed' && (audit.at(-1)?.action !== 'policy_changed' ||
      audit.at(-1)?.at !== value.policyChangedAt)) return null;
  const policyChanges: HealthAlertPolicyReset[] = [];
  const policyRuleIds = new Set<string>();
  for (const raw of version === 1 ? [] : value.policyChanges as unknown[]) {
    if (!record(raw) || !exact(raw, ['ruleId', 'reason']) || typeof raw.ruleId !== 'string' ||
        !/^[a-z][a-z0-9_-]{0,31}$/.test(raw.ruleId) ||
        raw.reason !== 'alerts_disabled' && raw.reason !== 'rule_removed' && raw.reason !== 'rule_changed' ||
        policyRuleIds.has(raw.ruleId)) return null;
    policyRuleIds.add(raw.ruleId);
    policyChanges.push({ ruleId: raw.ruleId, reason: raw.reason });
  }
  return { id: Number(value.id), revision: Number(value.revision), code: value.code as HealthAlertInboxCode,
    severity: 'alert', status: value.status as HealthAlertInboxStatus, firstSeenAt: Number(value.firstSeenAt),
    lastSeenAt: Number(value.lastSeenAt), occurrences: Number(value.occurrences), matchedNodes: Number(value.matchedNodes),
    acknowledgedAt: value.acknowledgedAt as number | null, snoozedUntil: value.snoozedUntil as number | null,
    recoveredAt: value.recoveredAt as number | null, resolvedAt: value.resolvedAt as number | null,
    policyChangedAt: version === 1 ? null : value.policyChangedAt as number | null, policyChanges, audit };
}

function copyIncident(entry: HealthAlertInboxIncident): HealthAlertInboxIncident {
  return { ...entry, audit: entry.audit.map(event => ({ ...event })) };
}

export function readHealthAlertInbox(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true, migrated: false });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined) return { state: empty(), degraded: false, migrated: false };
  if (!record(input) || !exact(input, ['version', 'revision', 'sequence', 'entries']) || input.version !== 1 && input.version !== 2 ||
      !integer(input.revision) || !integer(input.sequence) || !Array.isArray(input.entries) ||
      input.entries.length > HEALTH_ALERT_INBOX_LIMITS.incidents || (Number(input.sequence) === 0) !== (input.entries.length === 0)) return fail();
  const version = Number(input.version);
  const entries: HealthAlertInboxIncident[] = [];
  const activeCodes = new Set<HealthAlertInboxCode>();
  for (const raw of input.entries) {
    const incident = readIncident(raw, nowMs, entries.at(-1)?.id ?? 0, Number(input.revision), version);
    if (!incident || incident.id > Number(input.sequence) || activeStatuses.has(incident.status) && activeCodes.has(incident.code)) return fail();
    if (activeStatuses.has(incident.status)) activeCodes.add(incident.code);
    entries.push(incident);
  }
  if (entries.length && entries.at(-1)!.id !== Number(input.sequence) || encodedSize(input) > HEALTH_ALERT_INBOX_LIMITS.bytes) return fail();
  return { state: { version: 2 as const, revision: Number(input.revision), sequence: Number(input.sequence), entries },
    degraded: false, migrated: version === 1 };
}

function nextStateRevision(state: HealthAlertInboxState): number {
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('健康告警收件箱版本已达上限');
  return state.revision + 1;
}

function appendAudit(entry: HealthAlertInboxIncident, action: HealthAlertInboxAuditAction, at: number,
  actor: HealthAlertInboxAuditEvent['actor']): HealthAlertInboxAuditEvent[] {
  return [...entry.audit, { action, at, actor }].slice(-HEALTH_ALERT_INBOX_LIMITS.auditEvents);
}

function recoveryMatches(code: string): HealthAlertInboxCode[] {
  if (code === 'HEALTH_LATENCY_RECOVERED') return ['HEALTH_LATENCY_HIGH'];
  if (code === 'HEALTH_SUCCESS_RATE_RECOVERED') return ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_SUCCESS_RATE_DECLINING'];
  return [];
}

function pruneForCapacity(entries: HealthAlertInboxIncident[]): HealthAlertInboxIncident[] {
  if (entries.length < HEALTH_ALERT_INBOX_LIMITS.incidents) return entries;
  const removable = entries.findIndex(entry => terminalStatuses.has(entry.status));
  if (removable < 0) throw new PublicError('健康告警收件箱活动事件已达上限');
  return entries.filter((_entry, index) => index !== removable);
}

function assertWithinLimit(state: HealthAlertInboxState): void {
  if (state.entries.length > HEALTH_ALERT_INBOX_LIMITS.incidents || encodedSize(state) > HEALTH_ALERT_INBOX_LIMITS.bytes) {
    throw new PublicError('健康告警收件箱容量已达上限');
  }
}

function activeSummary(report: unknown) {
  if (!record(report) || !Array.isArray(report.active) || report.active.length > 8 ||
      !Array.isArray(report.notifications) || report.notifications.length > 16 ||
      !Array.isArray(report.evaluations) || report.evaluations.length > 8 ||
      report.policyResets !== undefined && (!Array.isArray(report.policyResets) || report.policyResets.length > 8)) {
    throw new PublicError('健康告警收件箱评估输入无效');
  }
  const active = new Map<HealthAlertInboxCode, number>();
  for (const raw of report.active) {
    if (!record(raw) || typeof raw.code !== 'string' || !alertCodes.has(raw.code as HealthAlertInboxCode) ||
        !integer(raw.matchedNodes, 1, 100)) throw new PublicError('健康告警收件箱评估输入无效');
    const code = raw.code as HealthAlertInboxCode;
    active.set(code, Math.min(100, (active.get(code) ?? 0) + Number(raw.matchedNodes)));
  }
  const notifications = new Set<string>();
  for (const raw of report.notifications) {
    if (typeof raw !== 'string' || !alertCodes.has(raw as HealthAlertInboxCode) && !recoveryCodes.has(raw)) {
      throw new PublicError('健康告警收件箱评估输入无效');
    }
    notifications.add(raw);
  }
  const evaluations = new Map<HealthAlertInboxCode, Array<{ ruleId: string; status: string }>>();
  const evaluatedRuleIds = new Set<string>();
  for (const raw of report.evaluations) {
    if (!record(raw) || typeof raw.ruleId !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(raw.ruleId) ||
        evaluatedRuleIds.has(raw.ruleId) || typeof raw.code !== 'string' || !alertCodes.has(raw.code as HealthAlertInboxCode) ||
        typeof raw.incidentStatus !== 'string' || !evaluationStatuses.has(raw.incidentStatus)) {
      throw new PublicError('健康告警收件箱评估输入无效');
    }
    evaluatedRuleIds.add(raw.ruleId);
    const code = raw.code as HealthAlertInboxCode;
    const statusesForCode = evaluations.get(code) ?? [];
    statusesForCode.push({ ruleId: raw.ruleId, status: raw.incidentStatus });
    evaluations.set(code, statusesForCode);
  }
  const policyResets = new Map<HealthAlertInboxCode, HealthAlertPolicyReset[]>();
  const seenResetRules = new Set<string>();
  for (const raw of report.policyResets ?? []) {
    if (!record(raw) || !exact(raw, ['ruleId', 'code', 'reason']) || typeof raw.ruleId !== 'string' ||
        !/^[a-z][a-z0-9_-]{0,31}$/.test(raw.ruleId) || typeof raw.code !== 'string' ||
        !alertCodes.has(raw.code as HealthAlertInboxCode) ||
        raw.reason !== 'alerts_disabled' && raw.reason !== 'rule_removed' && raw.reason !== 'rule_changed' ||
        seenResetRules.has(raw.ruleId)) throw new PublicError('健康告警收件箱评估输入无效');
    seenResetRules.add(raw.ruleId);
    const code = raw.code as HealthAlertInboxCode;
    policyResets.set(code, [...(policyResets.get(code) ?? []), { ruleId: raw.ruleId, reason: raw.reason }]);
  }
  return { active, notifications, evaluations, policyResets };
}

export function recordHealthAlertInboxEvaluation(input: unknown, report: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('健康告警收件箱评估时间无效');
  const current = readHealthAlertInbox(input, nowMs);
  if (current.degraded) throw new PublicError('健康告警收件箱存储损坏，拒绝覆盖');
  const { active, notifications, evaluations, policyResets } = activeSummary(report);
  const entries = current.state.entries.map(copyIncident);
  let revision = current.state.revision;
  let sequence = current.state.sequence;
  let changed = current.migrated;
  for (const code of policyResets.keys()) {
    const resetRuleIds = new Set(policyResets.get(code)!.map(reset => reset.ruleId));
    const codeEvaluations = evaluations.get(code) ?? [];
    if (codeEvaluations.some(evaluation => evaluation.status === 'ongoing' || evaluation.status === 'recovery_pending' ||
        evaluation.status === 'opened' && !resetRuleIds.has(evaluation.ruleId))) continue;
    const index = entries.findIndex(entry => entry.code === code && activeStatuses.has(entry.status));
    if (index < 0) continue;
    const entry = entries[index];
    revision = nextStateRevision({ ...current.state, revision });
    entries[index] = { ...entry, revision, status: 'policy_changed', snoozedUntil: null, recoveredAt: null,
      resolvedAt: null, policyChangedAt: nowMs, policyChanges: policyResets.get(code)!,
      audit: appendAudit(entry, 'policy_changed', nowMs, 'system') };
    changed = true;
  }
  for (const [code, matchedNodes] of active) {
    let index = entries.findIndex(entry => entry.code === code && activeStatuses.has(entry.status));
    if (index < 0) {
      for (let cursor = entries.length - 1; cursor >= 0; cursor--) {
        if (entries[cursor].code !== code) continue;
        if (entries[cursor].status === 'recovered' || entries[cursor].status === 'resolved') index = cursor;
        break;
      }
    }
    if (index < 0) {
      if (sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('健康告警收件箱序号已达上限');
      const retained = pruneForCapacity(entries);
      entries.splice(0, entries.length, ...retained);
      revision = nextStateRevision({ ...current.state, revision });
      entries.push({ id: ++sequence, revision, code, severity: 'alert', status: 'open', firstSeenAt: nowMs,
        lastSeenAt: nowMs, occurrences: 1, matchedNodes, acknowledgedAt: null, snoozedUntil: null,
        recoveredAt: null, resolvedAt: null, policyChangedAt: null, policyChanges: [],
        audit: [{ action: 'opened', at: nowMs, actor: 'system' }] });
      changed = true;
      continue;
    }
    const entry = entries[index];
    if (nowMs < entry.lastSeenAt) throw new PublicError('健康告警收件箱评估时间不能倒退');
    let updated: HealthAlertInboxIncident = { ...entry, lastSeenAt: nowMs,
      occurrences: Math.min(1_000_000_000, entry.occurrences + 1), matchedNodes };
    if (terminalStatuses.has(entry.status)) {
      updated = { ...updated, status: 'open', snoozedUntil: null, recoveredAt: null, resolvedAt: null,
        policyChangedAt: null, policyChanges: [], acknowledgedAt: null,
        audit: appendAudit(entry, 'reopened', nowMs, 'system') };
    } else if (entry.status === 'snoozed' && entry.snoozedUntil !== null && entry.snoozedUntil <= nowMs) {
      updated = { ...updated, status: 'open', snoozedUntil: null,
        audit: appendAudit(entry, 'reopened', nowMs, 'system') };
    }
    if (JSON.stringify({ ...updated, revision: entry.revision }) !== JSON.stringify(entry)) {
      revision = nextStateRevision({ ...current.state, revision });
      updated = { ...updated, revision };
      entries[index] = updated;
      changed = true;
    }
  }
  for (const recoveryCode of notifications) for (const code of recoveryMatches(recoveryCode)) {
    if (active.has(code)) continue;
    const codeEvaluations = evaluations.get(code) ?? [];
    if (codeEvaluations.length === 0 || codeEvaluations.some(evaluation => evaluation.status === 'opened' ||
        evaluation.status === 'ongoing' || evaluation.status === 'recovery_pending')) continue;
    const index = entries.findIndex(entry => entry.code === code && activeStatuses.has(entry.status));
    if (index < 0) continue;
    const entry = entries[index];
    revision = nextStateRevision({ ...current.state, revision });
    entries[index] = { ...entry, revision, status: 'recovered', snoozedUntil: null, recoveredAt: nowMs, resolvedAt: null,
      policyChangedAt: null, policyChanges: [], audit: appendAudit(entry, 'recovered', nowMs, 'system') };
    changed = true;
  }
  const state: HealthAlertInboxState = { version: 2, revision, sequence, entries: entries.sort((first, second) => first.id - second.id) };
  assertWithinLimit(state);
  return { state, changed, migrated: current.migrated };
}

function parseActionCommand(input: unknown): HealthAlertInboxActionCommand {
  if (!record(input) || typeof input.action !== 'string' || !integer(input.expectedStateRevision) ||
      !integer(input.expectedRevision, 1) || !integer(input.id, 1)) throw new PublicError('健康告警收件箱处置参数无效');
  if (input.action === 'acknowledge' && exact(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id'])) {
    return { action: 'acknowledge', expectedStateRevision: Number(input.expectedStateRevision),
      expectedRevision: Number(input.expectedRevision), id: Number(input.id) };
  }
  if (input.action === 'snooze' && exact(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'until']) &&
      timestamp(input.until)) return { action: 'snooze', expectedStateRevision: Number(input.expectedStateRevision),
    expectedRevision: Number(input.expectedRevision), id: Number(input.id), until: Number(input.until) };
  if (input.action === 'resolve' && exact(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'confirmed']) &&
      input.confirmed === true) return { action: 'resolve', expectedStateRevision: Number(input.expectedStateRevision),
    expectedRevision: Number(input.expectedRevision), id: Number(input.id), confirmed: true };
  throw new PublicError('健康告警收件箱处置参数无效');
}

function parseCommand(input: unknown): HealthAlertInboxCommand {
  if (!record(input) || typeof input.action !== 'string') throw new PublicError('健康告警收件箱处置参数无效');
  if (input.action !== 'batch') return parseActionCommand(input);
  if (!exact(input, ['action', 'expectedStateRevision', 'items']) || !integer(input.expectedStateRevision) ||
      !Array.isArray(input.items) || input.items.length < 1 || input.items.length > HEALTH_ALERT_INBOX_LIMITS.batchActions) {
    throw new PublicError('健康告警收件箱批量处置参数无效');
  }
  const ids = new Set<number>();
  const items = input.items.map(raw => {
    if (!record(raw) || raw.action === 'batch' || Object.hasOwn(raw, 'expectedStateRevision')) {
      throw new PublicError('健康告警收件箱批量处置参数无效');
    }
    const command = parseActionCommand({ ...raw, expectedStateRevision: input.expectedStateRevision });
    if (ids.has(command.id)) throw new PublicError('健康告警收件箱批量处置事件重复');
    ids.add(command.id);
    const { expectedStateRevision: _expectedStateRevision, ...item } = command;
    return item;
  });
  return { action: 'batch', expectedStateRevision: Number(input.expectedStateRevision), items };
}

function validateAction(entry: HealthAlertInboxIncident, command: HealthAlertInboxActionCommand, nowMs: number): void {
  if (entry.revision !== command.expectedRevision) throw new PublicError('健康告警事件版本冲突，请重新读取');
  if (!activeStatuses.has(entry.status)) throw new PublicError('健康告警事件已关闭，不能处置');
  if (command.action === 'snooze' && (command.until < nowMs + HEALTH_ALERT_INBOX_LIMITS.minSnoozeMs ||
      command.until > nowMs + HEALTH_ALERT_INBOX_LIMITS.maxSnoozeMs)) throw new PublicError('健康告警静默时长无效');
}

function applyAction(entry: HealthAlertInboxIncident, command: HealthAlertInboxActionCommand, revision: number,
  nowMs: number): HealthAlertInboxIncident {
  const nextStatus: HealthAlertInboxStatus = command.action === 'acknowledge' ? 'acknowledged' :
    command.action === 'snooze' ? 'snoozed' : 'resolved';
  const auditAction: HealthAlertInboxAuditAction = command.action === 'acknowledge' ? 'acknowledged' :
    command.action === 'snooze' ? 'snoozed' : 'resolved';
  return { ...entry, revision, status: nextStatus,
    acknowledgedAt: command.action === 'acknowledge' ? nowMs : entry.acknowledgedAt,
    snoozedUntil: command.action === 'snooze' ? command.until : null,
    recoveredAt: null, resolvedAt: command.action === 'resolve' ? nowMs : null,
    policyChangedAt: null, policyChanges: [], audit: appendAudit(entry, auditAction, nowMs, 'admin') };
}

export function updateHealthAlertInbox(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('健康告警收件箱处置时间无效');
  const command = parseCommand(commandInput);
  const current = readHealthAlertInbox(input, nowMs);
  if (current.degraded) throw new PublicError('健康告警收件箱存储损坏，拒绝覆盖');
  if (current.state.revision !== command.expectedStateRevision) throw new PublicError('健康告警收件箱版本冲突，请重新读取');
  if (command.action === 'batch') {
    const selected = command.items.map(item => {
      const index = current.state.entries.findIndex(entry => entry.id === item.id);
      if (index < 0) return null;
      const previous = current.state.entries[index];
      validateAction(previous, { ...item, expectedStateRevision: command.expectedStateRevision }, nowMs);
      return { index, previous, item };
    });
    if (selected.some(item => item === null)) return null;
    const revision = nextStateRevision(current.state);
    const entries = current.state.entries.map(copyIncident);
    const incidents = selected.map(item => {
      const applied = applyAction(item!.previous, { ...item!.item,
        expectedStateRevision: command.expectedStateRevision }, revision, nowMs);
      entries[item!.index] = applied;
      return copyIncident(applied);
    });
    const state: HealthAlertInboxState = { version: 2, revision, sequence: current.state.sequence, entries };
    assertWithinLimit(state);
    return { state, changed: true, incidents };
  }
  const index = current.state.entries.findIndex(entry => entry.id === command.id);
  if (index < 0) return null;
  const previous = current.state.entries[index];
  validateAction(previous, command, nowMs);
  const revision = nextStateRevision(current.state);
  const entry = applyAction(previous, command, revision, nowMs);
  const entries = current.state.entries.map((item, itemIndex) => itemIndex === index ? entry : copyIncident(item));
  const state: HealthAlertInboxState = { version: 2, revision, sequence: current.state.sequence, entries };
  assertWithinLimit(state);
  return { state, changed: true, incident: copyIncident(entry) };
}

export function parseHealthAlertInboxQuery(params: URLSearchParams): HealthAlertInboxQuery {
  const invalid = () => new PublicError('健康告警收件箱查询参数无效');
  const allowed = new Set(['beforeId', 'code', 'status', 'from', 'through', 'lastSeenFrom', 'lastSeenThrough', 'limit']);
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) throw invalid(); });
  const beforeText = params.get('beforeId');
  const beforeId = beforeText === null ? null : /^[1-9]\d{0,15}$/.test(beforeText) && Number.isSafeInteger(Number(beforeText))
    ? Number(beforeText) : undefined;
  const codeText = params.get('code');
  const code = codeText === null ? null : alertCodes.has(codeText as HealthAlertInboxCode) ? codeText as HealthAlertInboxCode : undefined;
  const statusText = params.get('status');
  const status = statusText === null ? null : statuses.has(statusText as HealthAlertInboxStatus) ? statusText as HealthAlertInboxStatus : undefined;
  const parseTime = (value: string | null) => {
    if (value === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
    const at = Date.parse(value);
    return timestamp(at) && at <= Date.now() && new Date(at).toISOString() === value ? at : undefined;
  };
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const lastSeenFromAt = parseTime(params.get('lastSeenFrom'));
  const lastSeenThroughAt = parseTime(params.get('lastSeenThrough'));
  const limitText = params.get('limit') ?? String(HEALTH_ALERT_INBOX_LIMITS.page);
  const limit = /^(?:[1-9]|[1-9]\d|100)$/.test(limitText) ? Number(limitText) : undefined;
  if (beforeId === undefined || code === undefined || status === undefined || fromAt === undefined || throughAt === undefined ||
      lastSeenFromAt === undefined || lastSeenThroughAt === undefined || limit === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt ||
      lastSeenFromAt !== null && lastSeenThroughAt !== null && lastSeenFromAt > lastSeenThroughAt) throw invalid();
  return { beforeId, code, status, fromAt, throughAt, lastSeenFromAt, lastSeenThroughAt, limit };
}

export function parseHealthAlertInboxExportQuery(params: URLSearchParams): HealthAlertInboxExportQuery {
  const invalid = () => new PublicError('健康告警收件箱导出参数无效');
  if (params.getAll('format').length > 1) throw invalid();
  const formatText = params.get('format') ?? 'json';
  if (!['json', 'ndjson', 'csv'].includes(formatText)) throw invalid();
  const filtered = new URLSearchParams();
  params.forEach((value, key) => { if (key !== 'format') filtered.append(key, value); });
  if (!filtered.has('limit')) filtered.set('limit', String(HEALTH_ALERT_INBOX_LIMITS.maxPage));
  try {
    return { query: parseHealthAlertInboxQuery(filtered), format: formatText as HealthAlertInboxExportFormat };
  } catch (error) {
    if (error instanceof PublicError) throw invalid();
    throw error;
  }
}

export function queryHealthAlertInbox(input: unknown, query: HealthAlertInboxQuery, nowMs = Date.now()) {
  if (!query || typeof query !== 'object' || !integer(query.limit, 1, HEALTH_ALERT_INBOX_LIMITS.maxPage) ||
      query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.code !== null && !alertCodes.has(query.code) || query.status !== null && !statuses.has(query.status) ||
      query.fromAt !== null && !timestamp(query.fromAt) || query.throughAt !== null && !timestamp(query.throughAt) ||
      query.lastSeenFromAt !== null && !timestamp(query.lastSeenFromAt) ||
      query.lastSeenThroughAt !== null && !timestamp(query.lastSeenThroughAt) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt || !timestamp(nowMs)) {
    throw new PublicError('健康告警收件箱查询参数无效');
  }
  if (query.lastSeenFromAt !== null && query.lastSeenThroughAt !== null && query.lastSeenFromAt > query.lastSeenThroughAt) {
    throw new PublicError('健康告警收件箱查询参数无效');
  }
  const read = readHealthAlertInbox(input, nowMs);
  if (read.degraded) throw new PublicError('健康告警收件箱存储损坏，拒绝读取');
  const selected = read.state.entries.filter(entry => (query.code === null || entry.code === query.code) &&
    (query.status === null || entry.status === query.status) && (query.fromAt === null || entry.firstSeenAt >= query.fromAt) &&
    (query.throughAt === null || entry.firstSeenAt <= query.throughAt) &&
    (query.lastSeenFromAt === null || entry.lastSeenAt >= query.lastSeenFromAt) &&
    (query.lastSeenThroughAt === null || entry.lastSeenAt <= query.lastSeenThroughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const page = before.slice(-query.limit).reverse();
  const hasMore = before.length > page.length;
  return { version: 1 as const, scope: 'retained_health_alert_incidents' as const, generatedAt: nowMs,
    revision: read.state.revision, sequence: read.state.sequence, partial: read.state.sequence > read.state.entries.length,
    total: selected.length, entries: page.map(copyIncident), nextBefore: hasMore ? page.at(-1)?.id ?? null : null };
}

function exportIncident(entry: HealthAlertInboxIncident): HealthAlertInboxExportIncident {
  return { id: entry.id, revision: entry.revision, code: entry.code, severity: 'alert', status: entry.status,
    firstSeenAt: entry.firstSeenAt, lastSeenAt: entry.lastSeenAt, occurrences: entry.occurrences,
    matchedNodes: entry.matchedNodes, acknowledgedAt: entry.acknowledgedAt, snoozedUntil: entry.snoozedUntil,
    recoveredAt: entry.recoveredAt, resolvedAt: entry.resolvedAt, policyChangedAt: entry.policyChangedAt,
    policyChangeCount: entry.policyChanges.length,
    policyChangeReasons: entry.policyChanges.map(change => change.reason),
    audit: entry.audit.map(event => ({ action: event.action, at: event.at, actor: event.actor })) };
}

function quoteHealthAlertInboxCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function healthAlertInboxExportReport(input: ReturnType<typeof queryHealthAlertInbox>, query: HealthAlertInboxQuery) {
  return { version: 1 as const, scope: 'retained_health_alert_inbox_export' as const,
    generatedAt: input.generatedAt, revision: input.revision, sequence: input.sequence, partial: input.partial,
    total: input.total, filters: { ...query }, entries: input.entries.map(exportIncident), nextBefore: input.nextBefore };
}

function healthAlertInboxExportCsv(report: ReturnType<typeof healthAlertInboxExportReport>): string {
  const columns = ['recordType', 'version', 'scope', 'generatedAt', 'revision', 'sequence', 'partial', 'total',
    'nextBefore', 'beforeId', 'codeFilter', 'statusFilter', 'fromAt', 'throughAt', 'lastSeenFromAt',
    'lastSeenThroughAt', 'limit', 'id', 'incidentRevision', 'code', 'severity', 'status', 'firstSeenAt',
    'lastSeenAt', 'occurrences', 'matchedNodes', 'acknowledgedAt', 'snoozedUntil', 'recoveredAt', 'resolvedAt',
    'policyChangedAt', 'policyChangeCount', 'policyChangeReasons', 'audit'];
  const filters = report.filters;
  const summary = ['summary', report.version, report.scope, report.generatedAt, report.revision, report.sequence,
    report.partial, report.total, report.nextBefore, filters.beforeId, filters.code, filters.status, filters.fromAt,
    filters.throughAt, filters.lastSeenFromAt, filters.lastSeenThroughAt, filters.limit, ...Array(17).fill(null)];
  const rows = [columns, summary, ...report.entries.map(entry => ['incident', report.version, report.scope, report.generatedAt,
    report.revision, report.sequence, report.partial, report.total, report.nextBefore, filters.beforeId, filters.code,
    filters.status, filters.fromAt, filters.throughAt, filters.lastSeenFromAt, filters.lastSeenThroughAt, filters.limit,
    entry.id, entry.revision, entry.code, entry.severity, entry.status, entry.firstSeenAt, entry.lastSeenAt,
    entry.occurrences, entry.matchedNodes, entry.acknowledgedAt, entry.snoozedUntil, entry.recoveredAt,
    entry.resolvedAt, entry.policyChangedAt, entry.policyChangeCount, entry.policyChangeReasons.join('|'),
    JSON.stringify(entry.audit)])];
  return rows.map(row => row.map(quoteHealthAlertInboxCsvCell).join(',')).join('\r\n') + '\r\n';
}

export function exportHealthAlertInbox(input: unknown, query: HealthAlertInboxQuery,
  format: HealthAlertInboxExportFormat = 'json', nowMs = Date.now()) {
  if (!['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('健康告警收件箱导出格式无效');
  const report = healthAlertInboxExportReport(queryHealthAlertInbox(input, query, nowMs), query);
  const { entries, ...summary } = report;
  const text = format === 'json' ? JSON.stringify(report) : format === 'ndjson'
    ? [{ type: 'summary', ...summary }, ...entries.map(entry => ({ type: 'incident', ...entry }))]
      .map(record => JSON.stringify(record)).join('\n') + '\n'
    : healthAlertInboxExportCsv(report);
  const extension = format === 'ndjson' ? 'ndjson' : format;
  return { text, contentType: format === 'ndjson' ? 'application/x-ndjson' : format === 'csv' ? 'text/csv' : 'application/json',
    filename: `health-alert-inbox.${extension}`, sequence: report.sequence, revision: report.revision };
}

const healthAlertInboxAuditCursorPattern = /^(0|[1-9]\d{0,15}):(0|[1-9]\d{0,15}):([1-9]\d{0,15}):(?:[1-9]|1[0-2])$/u;

function auditStatus(action: HealthAlertInboxAuditAction): HealthAlertInboxStatus {
  if (action === 'opened' || action === 'reopened') return 'open';
  if (action === 'acknowledged') return 'acknowledged';
  if (action === 'snoozed') return 'snoozed';
  if (action === 'recovered') return 'recovered';
  if (action === 'resolved') return 'resolved';
  return 'policy_changed';
}

function auditCursorParts(value: string): [number, number, number, number] | null {
  if (!healthAlertInboxAuditCursorPattern.test(value)) return null;
  const [revision, at, id, index] = value.split(':').map(Number);
  return integer(revision) && timestamp(at) && integer(id, 1) && integer(index, 1, HEALTH_ALERT_INBOX_LIMITS.auditEvents)
    ? [revision, at, id, index] : null;
}

function auditCursor(row: Pick<HealthAlertInboxAuditRow, 'at' | 'id' | 'auditIndex'>, stateRevision: number): string {
  return `${stateRevision}:${row.at}:${row.id}:${row.auditIndex}`;
}

function compareAuditCursor(left: [number, number, number, number], right: [number, number, number, number]): number {
  for (let index = 1; index < left.length; index++) {
    if (left[index] < right[index]) return -1;
    if (left[index] > right[index]) return 1;
  }
  return 0;
}

function validAuditQuery(query: HealthAlertInboxAuditQuery, nowMs: number): void {
  if (!query || typeof query !== 'object' || !exact(query as unknown as Record<string, unknown>,
    ['before', 'incidentId', 'action', 'actor', 'fromAt', 'throughAt', 'limit']) || !timestamp(nowMs) ||
      query.before !== null && (typeof query.before !== 'string' || auditCursorParts(query.before) === null) ||
      query.incidentId !== null && !integer(query.incidentId, 1) ||
      query.action !== null && !actions.has(query.action) || query.actor !== null && (query.actor !== 'admin' && query.actor !== 'system') ||
      query.fromAt !== null && !timestamp(query.fromAt) || query.throughAt !== null && !timestamp(query.throughAt) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      !integer(query.limit, 1, HEALTH_ALERT_INBOX_LIMITS.auditMaxPage)) {
    throw new PublicError('健康告警收件箱审计查询参数无效');
  }
}

function flattenHealthAlertInboxAudit(state: HealthAlertInboxState): HealthAlertInboxAuditRow[] {
  const rows: HealthAlertInboxAuditRow[] = [];
  for (const entry of state.entries) for (let index = 0; index < entry.audit.length; index++) {
    const event = entry.audit[index];
    const row: HealthAlertInboxAuditRow = { cursor: '', id: entry.id, code: entry.code, action: event.action,
      actor: event.actor, at: event.at, status: auditStatus(event.action), revision: entry.revision, auditIndex: index + 1 };
    row.cursor = auditCursor(row, state.revision);
    rows.push(row);
  }
  return rows.sort((left, right) => {
    const order = compareAuditCursor(auditCursorParts(left.cursor)!, auditCursorParts(right.cursor)!);
    return order === 0 ? 0 : -order;
  });
}

export function parseHealthAlertInboxAuditQuery(params: URLSearchParams): HealthAlertInboxAuditQuery {
  const invalid = () => new PublicError('健康告警收件箱审计查询参数无效');
  const allowed = new Set(['before', 'incidentId', 'action', 'actor', 'from', 'through', 'limit']);
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) throw invalid(); });
  const beforeText = params.get('before');
  const before = beforeText === null ? null : auditCursorParts(beforeText) ? beforeText : undefined;
  const incidentText = params.get('incidentId');
  const incidentId = incidentText === null ? null : /^[1-9]\d{0,15}$/u.test(incidentText) && integer(Number(incidentText), 1)
    ? Number(incidentText) : undefined;
  const actionText = params.get('action');
  const action = actionText === null ? null : actions.has(actionText as HealthAlertInboxAuditAction)
    ? actionText as HealthAlertInboxAuditAction : undefined;
  const actorText = params.get('actor');
  const actor = actorText === null ? null : actorText === 'admin' || actorText === 'system' ? actorText : undefined;
  const parseTime = (value: string | null) => {
    if (value === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return undefined;
    const at = Date.parse(value);
    return timestamp(at) && at <= Date.now() && new Date(at).toISOString() === value ? at : undefined;
  };
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const limitText = params.get('limit') ?? String(HEALTH_ALERT_INBOX_LIMITS.auditPage);
  const limit = /^(?:[1-9]|[1-9]\d|100)$/u.test(limitText) ? Number(limitText) : undefined;
  if (before === undefined || incidentId === undefined || action === undefined || actor === undefined || fromAt === undefined ||
      throughAt === undefined || limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt) throw invalid();
  return { before, incidentId, action, actor, fromAt, throughAt, limit };
}

export function parseHealthAlertInboxAuditExportQuery(params: URLSearchParams): HealthAlertInboxAuditExportQuery {
  const invalid = () => new PublicError('健康告警收件箱审计导出参数无效');
  if (params.getAll('format').length > 1) throw invalid();
  const formatText = params.get('format') ?? 'json';
  if (!['json', 'ndjson', 'csv'].includes(formatText)) throw invalid();
  const filtered = new URLSearchParams();
  params.forEach((value, key) => { if (key !== 'format') filtered.append(key, value); });
  if (!filtered.has('limit')) filtered.set('limit', String(HEALTH_ALERT_INBOX_LIMITS.auditMaxPage));
  try {
    return { query: parseHealthAlertInboxAuditQuery(filtered), format: formatText as HealthAlertInboxAuditFormat };
  } catch (error) {
    if (error instanceof PublicError) throw invalid();
    throw error;
  }
}

export function queryHealthAlertInboxAudit(input: unknown, query: HealthAlertInboxAuditQuery, nowMs = Date.now()) {
  validAuditQuery(query, nowMs);
  const read = readHealthAlertInbox(input, nowMs);
  if (read.degraded) throw new PublicError('健康告警收件箱存储损坏，拒绝读取');
  const cursor = query.before === null ? null : auditCursorParts(query.before);
  if (cursor && cursor[0] !== read.state.revision) throw new PublicError('健康告警收件箱审计游标已失效，请重新读取');
  const selected = flattenHealthAlertInboxAudit(read.state).filter(row =>
    (query.incidentId === null || row.id === query.incidentId) &&
    (query.action === null || row.action === query.action) &&
    (query.actor === null || row.actor === query.actor) &&
    (query.fromAt === null || row.at >= query.fromAt) &&
    (query.throughAt === null || row.at <= query.throughAt));
  const before = query.before === null ? selected : selected.filter(row =>
    compareAuditCursor(auditCursorParts(row.cursor)!, cursor!) < 0);
  const rows = before.slice(0, query.limit);
  return { version: 1 as const, scope: 'retained_health_alert_inbox_audit' as const, generatedAt: nowMs,
    revision: read.state.revision, sequence: read.state.sequence,
    partial: read.state.sequence > read.state.entries.length || read.state.entries.some(entry => entry.audit.length >= HEALTH_ALERT_INBOX_LIMITS.auditEvents),
    total: selected.length, filters: { ...query }, rows, nextBefore: before.length > rows.length ? rows.at(-1)?.cursor ?? null : null };
}

function healthAlertInboxAuditCsv(report: ReturnType<typeof queryHealthAlertInboxAudit>): string {
  const columns = ['recordType', 'version', 'scope', 'generatedAt', 'revision', 'sequence', 'partial', 'total', 'nextBefore',
    'before', 'incidentIdFilter', 'actionFilter', 'actorFilter', 'fromAt', 'throughAt', 'limit', 'id', 'code', 'action',
    'actor', 'at', 'status', 'incidentRevision', 'auditIndex', 'cursor'];
  const filters = report.filters;
  const summary = ['summary', report.version, report.scope, report.generatedAt, report.revision, report.sequence, report.partial,
    report.total, report.nextBefore, filters.before, filters.incidentId, filters.action, filters.actor, filters.fromAt,
    filters.throughAt, filters.limit, ...Array(9).fill(null)];
  const rows = [columns, summary, ...report.rows.map(row => ['audit', report.version, report.scope, report.generatedAt,
    report.revision, report.sequence, report.partial, report.total, report.nextBefore, filters.before, filters.incidentId,
    filters.action, filters.actor, filters.fromAt, filters.throughAt, filters.limit, row.id, row.code, row.action, row.actor,
    row.at, row.status, row.revision, row.auditIndex, row.cursor])];
  return rows.map(row => row.map(quoteHealthAlertInboxCsvCell).join(',')).join('\r\n') + '\r\n';
}

export function exportHealthAlertInboxAudit(input: unknown, query: HealthAlertInboxAuditQuery,
  format: HealthAlertInboxAuditFormat = 'json', nowMs = Date.now()) {
  if (!['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('健康告警收件箱审计导出格式无效');
  const report = queryHealthAlertInboxAudit(input, query, nowMs);
  const { rows, ...summary } = report;
  const text = format === 'json' ? JSON.stringify(report) : format === 'ndjson'
    ? [{ type: 'summary', ...summary }, ...rows.map(row => ({ type: 'audit', ...row }))]
      .map(record => JSON.stringify(record)).join('\n') + '\n'
    : healthAlertInboxAuditCsv(report);
  if (new TextEncoder().encode(text).byteLength > HEALTH_ALERT_INBOX_LIMITS.auditOutputBytes) {
    throw new PublicError('健康告警收件箱审计导出超出大小限制');
  }
  const extension = format === 'ndjson' ? 'ndjson' : format;
  return { text, contentType: format === 'ndjson' ? 'application/x-ndjson' : format === 'csv' ? 'text/csv' : 'application/json',
    filename: `health-alert-inbox-audit.${extension}`, sequence: report.sequence, revision: report.revision };
}
