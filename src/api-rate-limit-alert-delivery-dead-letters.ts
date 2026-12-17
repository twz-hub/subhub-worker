import { PublicError } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const ENTRY_LIMIT = 128;
const AUDIT_LIMIT = 256;
const MAX_ATTEMPTS = 1_000_000;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const failureKinds = ['attempts_exhausted', 'poison_payload', 'delivery_rejected'] as const;
const statuses = ['pending', 'retrying', 'quarantined', 'resolved', 'discarded'] as const;
const auditActions = ['dead_lettered', 'retry_requested', 'retry_succeeded', 'retry_failed', 'discarded'] as const;

export type ApiRateLimitAlertDeadLetterFailureKind = typeof failureKinds[number];
export type ApiRateLimitAlertDeadLetterStatus = typeof statuses[number];
export type ApiRateLimitAlertDeadLetterAuditAction = typeof auditActions[number];

export interface ApiRateLimitAlertDeliveryDeadLetter {
  id: number;
  revision: number;
  subscriptionId: string;
  groupId: string;
  scheduledAt: number;
  createdAt: number;
  lastAttemptAt: number;
  attempts: number;
  failureKind: ApiRateLimitAlertDeadLetterFailureKind;
  status: ApiRateLimitAlertDeadLetterStatus;
}

export interface ApiRateLimitAlertDeliveryDeadLetterAuditEntry {
  id: number;
  at: number;
  action: ApiRateLimitAlertDeadLetterAuditAction;
  entryId: number;
  entryRevision: number;
  status: ApiRateLimitAlertDeadLetterStatus;
  failureKind: ApiRateLimitAlertDeadLetterFailureKind;
  attempts: number;
  actorId: string | null;
}

export interface ApiRateLimitAlertDeliveryDeadLetters {
  version: 1;
  revision: number;
  sequence: number;
  auditSequence: number;
  entries: ApiRateLimitAlertDeliveryDeadLetter[];
  audit: ApiRateLimitAlertDeliveryDeadLetterAuditEntry[];
}

export interface ApiRateLimitAlertDeliveryDeadLetterQuery {
  beforeId: number | null;
  subscriptionId: string | null;
  groupId: string | null;
  status: ApiRateLimitAlertDeadLetterStatus | null;
  fromAt: number | null;
  throughAt: number | null;
  limit: number;
}

export interface ApiRateLimitAlertDeliveryDeadLetterAuditQuery {
  beforeId: number | null;
  entryId: number | null;
  action: ApiRateLimitAlertDeadLetterAuditAction | null;
  limit: number;
}

const empty = (): ApiRateLimitAlertDeliveryDeadLetters => ({ version: 1, revision: 0, sequence: 0,
  auditSequence: 0, entries: [], audit: [] });

function readEntry(value: unknown, previousId: number, nowMs: number): ApiRateLimitAlertDeliveryDeadLetter | null {
  if (!isRecord(value) || !exactKeys(value, ['id', 'revision', 'subscriptionId', 'groupId', 'scheduledAt', 'createdAt',
    'lastAttemptAt', 'attempts', 'failureKind', 'status']) || !integer(value.id, 1) || value.id <= previousId ||
      !integer(value.revision, 1) || !validId(value.subscriptionId) || !validId(value.groupId) ||
      !timestamp(value.scheduledAt) || value.scheduledAt > nowMs || !timestamp(value.createdAt) || value.createdAt > nowMs ||
      value.createdAt < value.scheduledAt || !timestamp(value.lastAttemptAt) || value.lastAttemptAt > nowMs ||
      value.lastAttemptAt < value.createdAt || !integer(value.attempts, 1, MAX_ATTEMPTS) ||
      !failureKinds.includes(String(value.failureKind) as ApiRateLimitAlertDeadLetterFailureKind) ||
      !statuses.includes(String(value.status) as ApiRateLimitAlertDeadLetterStatus)) return null;
  const failureKind = value.failureKind as ApiRateLimitAlertDeadLetterFailureKind;
  const status = value.status as ApiRateLimitAlertDeadLetterStatus;
  if (failureKind === 'poison_payload' ? status !== 'quarantined' && status !== 'discarded' : status === 'quarantined') return null;
  return { id: Number(value.id), revision: Number(value.revision), subscriptionId: value.subscriptionId,
    groupId: value.groupId, scheduledAt: Number(value.scheduledAt), createdAt: Number(value.createdAt),
    lastAttemptAt: Number(value.lastAttemptAt), attempts: Number(value.attempts), failureKind, status };
}

function readAudit(value: unknown, expectedId: number, previousAt: number, nowMs: number):
  ApiRateLimitAlertDeliveryDeadLetterAuditEntry | null {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'action', 'entryId', 'entryRevision', 'status', 'failureKind',
    'attempts', 'actorId']) || value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      !auditActions.includes(String(value.action) as ApiRateLimitAlertDeadLetterAuditAction) ||
      !integer(value.entryId, 1) || !integer(value.entryRevision, 1) ||
      !statuses.includes(String(value.status) as ApiRateLimitAlertDeadLetterStatus) ||
      !failureKinds.includes(String(value.failureKind) as ApiRateLimitAlertDeadLetterFailureKind) ||
      !integer(value.attempts, 1, MAX_ATTEMPTS) || value.actorId !== null && !validId(value.actorId)) return null;
  return { id: expectedId, at: Number(value.at), action: value.action as ApiRateLimitAlertDeadLetterAuditAction,
    entryId: Number(value.entryId), entryRevision: Number(value.entryRevision),
    status: value.status as ApiRateLimitAlertDeadLetterStatus,
    failureKind: value.failureKind as ApiRateLimitAlertDeadLetterFailureKind,
    attempts: Number(value.attempts), actorId: value.actorId as string | null };
}

export function readApiRateLimitAlertDeliveryDeadLetters(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === null || input === undefined) return { state: empty(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'sequence', 'auditSequence', 'entries', 'audit']) ||
      input.version !== 1 || !integer(input.revision) || !integer(input.sequence) || !integer(input.auditSequence) ||
      !Array.isArray(input.entries) || input.entries.length > ENTRY_LIMIT || input.entries.length > input.sequence ||
      !Array.isArray(input.audit) || input.audit.length > AUDIT_LIMIT || input.audit.length > input.auditSequence) return fail();
  const entries: ApiRateLimitAlertDeliveryDeadLetter[] = [];
  for (const raw of input.entries) {
    const entry = readEntry(raw, entries.at(-1)?.id ?? 0, nowMs);
    if (!entry || entry.id > Number(input.sequence) || entry.revision > Number(input.revision)) return fail();
    entries.push(entry);
  }
  if ((Number(input.sequence) === 0) !== (entries.length === 0) || entries.length &&
      entries.at(-1)!.id !== Number(input.sequence)) return fail();
  const audit: ApiRateLimitAlertDeliveryDeadLetterAuditEntry[] = [];
  const firstAuditId = Number(input.auditSequence) - input.audit.length + 1;
  for (const [index, raw] of input.audit.entries()) {
    const entry = readAudit(raw, firstAuditId + index, audit.at(-1)?.at ?? 0, nowMs);
    if (!entry || entry.id > Number(input.auditSequence) || entry.entryId > Number(input.sequence) ||
        entry.entryRevision > Number(input.revision)) return fail();
    audit.push(entry);
  }
  if ((Number(input.auditSequence) === 0) !== (audit.length === 0) || audit.length &&
      audit.at(-1)!.id !== Number(input.auditSequence)) return fail();
  return { state: { version: 1 as const, revision: Number(input.revision), sequence: Number(input.sequence),
    auditSequence: Number(input.auditSequence), entries, audit }, degraded: false };
}

function appendAudit(state: ApiRateLimitAlertDeliveryDeadLetters, entry: ApiRateLimitAlertDeliveryDeadLetter,
  action: ApiRateLimitAlertDeadLetterAuditAction, at: number, actorId: string | null) {
  if (state.auditSequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警死信审计序号已达上限');
  const event: ApiRateLimitAlertDeliveryDeadLetterAuditEntry = { id: state.auditSequence + 1, at, action,
    entryId: entry.id, entryRevision: entry.revision, status: entry.status, failureKind: entry.failureKind,
    attempts: entry.attempts, actorId };
  return { ...state, auditSequence: event.id, audit: [...state.audit, event].slice(-AUDIT_LIMIT) };
}

function assertUsable(input: unknown, nowMs: number) {
  const read = readApiRateLimitAlertDeliveryDeadLetters(input, nowMs);
  if (read.degraded) throw new PublicError('限流预警死信队列存储损坏');
  return read.state;
}

function nextRevision(state: ApiRateLimitAlertDeliveryDeadLetters) {
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警死信队列版本已达上限');
  return state.revision + 1;
}

function appendEntry(state: ApiRateLimitAlertDeliveryDeadLetters, entry: ApiRateLimitAlertDeliveryDeadLetter,
  action: ApiRateLimitAlertDeadLetterAuditAction, nowMs: number) {
  const revision = nextRevision(state);
  const updatedEntry = { ...entry, revision };
  const next = { ...state, revision, entries: [...state.entries, updatedEntry] };
  return appendAudit(next, updatedEntry, action, nowMs, null);
}

function withEntry(state: ApiRateLimitAlertDeliveryDeadLetters, entry: ApiRateLimitAlertDeliveryDeadLetter,
  action: ApiRateLimitAlertDeadLetterAuditAction, nowMs: number, actorId: string | null) {
  const revision = nextRevision(state);
  const updatedEntry = { ...entry, revision };
  const next = { ...state, revision, entries: state.entries.map(item => item.id === entry.id ? updatedEntry : item) };
  return appendAudit(next, updatedEntry, action, nowMs, actorId);
}

function trimEntries(state: ApiRateLimitAlertDeliveryDeadLetters) {
  if (state.entries.length <= ENTRY_LIMIT) return state.entries;
  const terminalIndex = state.entries.findIndex(entry => entry.status === 'resolved' || entry.status === 'discarded');
  if (terminalIndex < 0) throw new PublicError('限流预警死信队列已满，不能丢弃待处理投递');
  return [...state.entries.slice(0, terminalIndex), ...state.entries.slice(terminalIndex + 1)];
}

export function recordApiRateLimitAlertDeliveryDeadLetter(input: unknown, command: unknown, nowMs = Date.now()) {
  const state = assertUsable(input, nowMs);
  if (!timestamp(nowMs) || !isRecord(command) || !exactKeys(command,
      ['subscriptionId', 'groupId', 'scheduledAt', 'attempts', 'failureKind']) ||
      !validId(command.subscriptionId) || !validId(command.groupId) || !timestamp(command.scheduledAt) ||
      command.scheduledAt > nowMs || !integer(command.attempts, 1, MAX_ATTEMPTS) ||
      !failureKinds.includes(String(command.failureKind) as ApiRateLimitAlertDeadLetterFailureKind)) {
    throw new PublicError('限流预警死信记录参数无效');
  }
  const failureKind = command.failureKind as ApiRateLimitAlertDeadLetterFailureKind;
  const existing = state.entries.find(entry => entry.subscriptionId === command.subscriptionId &&
    entry.scheduledAt === command.scheduledAt);
  if (existing) {
    if (existing.groupId !== command.groupId || existing.attempts !== command.attempts || existing.failureKind !== failureKind) {
      throw new PublicError('限流预警死信重复记录冲突');
    }
    return { changed: false, state, entry: existing };
  }
  if (state.sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警死信序号已达上限');
  const entry: ApiRateLimitAlertDeliveryDeadLetter = { id: state.sequence + 1, revision: 1,
    subscriptionId: command.subscriptionId, groupId: command.groupId, scheduledAt: Number(command.scheduledAt),
    createdAt: nowMs, lastAttemptAt: nowMs, attempts: Number(command.attempts), failureKind,
    status: failureKind === 'poison_payload' ? 'quarantined' : 'pending' };
  let next = { ...state, sequence: entry.id };
  next = appendEntry(next, entry, 'dead_lettered', nowMs);
  next = { ...next, entries: trimEntries(next) };
  return { changed: true, state: next, entry: next.entries.find(item => item.id === entry.id)! };
}

function validateMutationCommand(state: ApiRateLimitAlertDeliveryDeadLetters, command: unknown, action: string,
  nowMs: number, keys: string[]) {
  if (!timestamp(nowMs) || !isRecord(command) || !exactKeys(command, keys) ||
      !integer(command.id, 1) || !integer(command.expectedRevision) || command.expectedRevision !== state.revision ||
      !integer(command.expectedEntryRevision, 1) || !validId(command.actorId)) {
    throw new PublicError(`限流预警死信${action}参数或版本无效`);
  }
  const entry = state.entries.find(item => item.id === command.id);
  if (!entry) throw new PublicError('限流预警死信记录不存在');
  if (entry.revision !== command.expectedEntryRevision) throw new PublicError('限流预警死信记录版本冲突');
  return entry;
}

export function requestApiRateLimitAlertDeliveryDeadLetterRetry(input: unknown, command: unknown, nowMs = Date.now()) {
  const state = assertUsable(input, nowMs);
  if (!isRecord(command)) throw new PublicError('限流预警死信重投参数或版本无效');
  const entry = validateMutationCommand(state, command, '重投', nowMs,
    ['id', 'expectedRevision', 'expectedEntryRevision', 'actorId']);
  if (entry.status !== 'pending') throw new PublicError(entry.status === 'quarantined'
    ? '隔离的毒丸投递不能重投' : '限流预警死信当前不可重投');
  const next = withEntry(state, { ...entry, status: 'retrying' }, 'retry_requested', nowMs, command.actorId as string);
  return { changed: true, state: next, entry: next.entries.find(item => item.id === entry.id)! };
}

export function completeApiRateLimitAlertDeliveryDeadLetterRetry(input: unknown, command: unknown, nowMs = Date.now()) {
  const state = assertUsable(input, nowMs);
  if (!isRecord(command)) throw new PublicError('限流预警死信重投结果参数无效');
  const valid = command.outcome === 'delivered'
    ? exactKeys(command, ['id', 'expectedRevision', 'expectedEntryRevision', 'outcome'])
    : command.outcome === 'failed'
      ? exactKeys(command, ['id', 'expectedRevision', 'expectedEntryRevision', 'outcome', 'failureKind']) : false;
  if (!valid) throw new PublicError('限流预警死信重投结果参数无效');
  const entry = validateMutationCommand(state, { ...command, actorId: 'system' }, '重投结果', nowMs,
    ['id', 'expectedRevision', 'expectedEntryRevision', 'outcome', ...(command.outcome === 'failed' ? ['failureKind'] : []), 'actorId']);
  if (entry.status !== 'retrying' && !(entry.status === 'pending' && command.outcome === 'delivered')) {
    throw new PublicError('限流预警死信不处于重投状态');
  }
  const action: ApiRateLimitAlertDeadLetterAuditAction = command.outcome === 'delivered' ? 'retry_succeeded' : 'retry_failed';
  let failureKind = entry.failureKind;
  let attempts = entry.attempts;
  if (command.outcome === 'failed') {
    if (!failureKinds.includes(String(command.failureKind) as ApiRateLimitAlertDeadLetterFailureKind)) {
      throw new PublicError('限流预警死信重投失败类型无效');
    }
    failureKind = command.failureKind as ApiRateLimitAlertDeadLetterFailureKind;
    if (attempts >= MAX_ATTEMPTS) throw new PublicError('限流预警死信尝试次数已达上限');
    attempts += 1;
  }
  const status: ApiRateLimitAlertDeadLetterStatus = command.outcome === 'delivered' ? 'resolved' :
    failureKind === 'poison_payload' ? 'quarantined' : 'pending';
  const next = withEntry(state, { ...entry, status, attempts, failureKind, lastAttemptAt: nowMs }, action, nowMs, null);
  return { changed: true, state: next, entry: next.entries.find(item => item.id === entry.id)! };
}

export function discardApiRateLimitAlertDeliveryDeadLetter(input: unknown, command: unknown, nowMs = Date.now()) {
  const state = assertUsable(input, nowMs);
  if (!isRecord(command)) throw new PublicError('限流预警死信丢弃参数或版本无效');
  const entry = validateMutationCommand(state, command, '丢弃', nowMs,
    ['id', 'expectedRevision', 'expectedEntryRevision', 'actorId']);
  if (entry.status !== 'pending' && entry.status !== 'quarantined') {
    throw new PublicError('限流预警死信当前不可丢弃');
  }
  const next = withEntry(state, { ...entry, status: 'discarded' }, 'discarded', nowMs, command.actorId as string);
  return { changed: true, state: next, entry: next.entries.find(item => item.id === entry.id)! };
}

function parseTime(text: string | null): number | null | undefined {
  if (text === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) return undefined;
  const parsed = Date.parse(text);
  return timestamp(parsed) && new Date(parsed).toISOString() === text ? parsed : undefined;
}

export function parseApiRateLimitAlertDeliveryDeadLetterQuery(params: URLSearchParams): ApiRateLimitAlertDeliveryDeadLetterQuery {
  const allowed = new Set(['beforeId', 'subscriptionId', 'groupId', 'status', 'from', 'through', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeText = params.get('beforeId');
  const beforeId = beforeText === null ? null : /^[1-9]\d{0,15}$/.test(beforeText) &&
    Number.isSafeInteger(Number(beforeText)) ? Number(beforeText) : undefined;
  const subscriptionText = params.get('subscriptionId');
  const subscriptionId = subscriptionText === null ? null : validId(subscriptionText) ? subscriptionText : undefined;
  const groupText = params.get('groupId');
  const groupId = groupText === null ? null : validId(groupText) ? groupText : undefined;
  const statusText = params.get('status');
  const status = statusText === null ? null : statuses.includes(statusText as ApiRateLimitAlertDeadLetterStatus)
    ? statusText as ApiRateLimitAlertDeadLetterStatus : undefined;
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  if (invalid || beforeId === undefined || subscriptionId === undefined || groupId === undefined || status === undefined ||
      fromAt === undefined || throughAt === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt ||
      limit === undefined) throw new PublicError('限流预警死信查询参数无效');
  return { beforeId, subscriptionId, groupId, status, fromAt, throughAt, limit };
}

export function queryApiRateLimitAlertDeliveryDeadLetters(input: unknown,
  query: ApiRateLimitAlertDeliveryDeadLetterQuery, nowMs = Date.now()) {
  const read = readApiRateLimitAlertDeliveryDeadLetters(input, nowMs);
  if (!query || typeof query !== 'object' || query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.subscriptionId !== null && !validId(query.subscriptionId) || query.groupId !== null && !validId(query.groupId) ||
      query.status !== null && !statuses.includes(query.status) || query.fromAt !== null && !timestamp(query.fromAt) ||
      query.throughAt !== null && !timestamp(query.throughAt) || query.fromAt !== null && query.throughAt !== null &&
      query.fromAt > query.throughAt || !integer(query.limit, 1, 50)) {
    throw new PublicError('限流预警死信查询参数无效');
  }
  const selected = read.state.entries.filter(entry =>
    (query.subscriptionId === null || entry.subscriptionId === query.subscriptionId) &&
    (query.groupId === null || entry.groupId === query.groupId) &&
    (query.status === null || entry.status === query.status) &&
    (query.fromAt === null || entry.createdAt >= query.fromAt) &&
    (query.throughAt === null || entry.createdAt <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const entries = before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'api_rate_limit_alert_delivery_dead_letters' as const, generatedAt: nowMs,
    revision: read.state.revision, sequence: read.state.sequence, auditSequence: read.state.auditSequence,
    degraded: read.degraded, partial: read.state.sequence > read.state.entries.length,
    filter: { beforeId: query.beforeId, subscriptionId: query.subscriptionId, groupId: query.groupId,
      status: query.status, from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString(), limit: query.limit },
    entries: read.degraded ? [] : entries,
    nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export function queryApiRateLimitAlertDeliveryDeadLetterAudit(input: unknown,
  query: ApiRateLimitAlertDeliveryDeadLetterAuditQuery,
  nowMs = Date.now()) {
  const read = readApiRateLimitAlertDeliveryDeadLetters(input, nowMs);
  if (!query || typeof query !== 'object' || query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.entryId !== null && !integer(query.entryId, 1) || query.action !== null && !auditActions.includes(query.action) ||
      !integer(query.limit, 1, 50)) throw new PublicError('限流预警死信审计查询参数无效');
  const selected = read.state.audit.filter(event => (query.entryId === null || event.entryId === query.entryId) &&
    (query.action === null || event.action === query.action));
  const before = query.beforeId === null ? selected : selected.filter(event => event.id < query.beforeId!);
  const entries = before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'api_rate_limit_alert_delivery_dead_letter_audit' as const,
    generatedAt: nowMs, sequence: read.state.auditSequence, degraded: read.degraded,
    partial: read.state.auditSequence > read.state.audit.length, entries: read.degraded ? [] : entries,
    nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export function parseApiRateLimitAlertDeliveryDeadLetterAuditQuery(params: URLSearchParams) {
  const allowed = new Set(['beforeId', 'entryId', 'action', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const parsePositive = (text: string | null) => text === null ? null : /^[1-9]\d{0,15}$/.test(text) &&
    Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  const beforeId = parsePositive(params.get('beforeId'));
  const entryId = parsePositive(params.get('entryId'));
  const actionText = params.get('action');
  const action = actionText === null ? null : auditActions.includes(actionText as ApiRateLimitAlertDeadLetterAuditAction)
    ? actionText as ApiRateLimitAlertDeadLetterAuditAction : undefined;
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  if (invalid || beforeId === undefined || entryId === undefined || action === undefined || limit === undefined) {
    throw new PublicError('限流预警死信审计查询参数无效');
  }
  return { beforeId, entryId, action, limit };
}
