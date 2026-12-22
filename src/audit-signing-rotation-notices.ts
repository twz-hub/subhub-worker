import { PublicError } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_NOTICE_HISTORY = 64;
const MAX_GRACE_KEYS = 4;
const MAX_WARNING_LEAD_MS = 90 * 86_400_000;
const MAX_LEASE_MS = 15 * 60_000;
const MAX_RETRY_DELAY_MS = 6 * 60 * 60_000;
const KEY_ID = /^[a-f0-9]{16}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const LEASE_TOKEN = /^[A-Za-z0-9_-]{16,96}$/;
const FAILURE_CODES = new Set(['unavailable', 'timeout', 'rejected', 'unknown']);

export interface AuditSigningRotationNoticeSchedule {
  version: 1;
  warningBeforeMs: number;
  grace: Array<{ keyId: string; expiresAt: number }>;
}

export type AuditSigningRotationNoticeStatus = 'pending' | 'leased' | 'sent' | 'acknowledged' | 'expired' | 'cancelled';

export interface AuditSigningRotationNotice {
  id: number;
  keyId: string;
  expiresAt: number;
  notifyAt: number;
  status: AuditSigningRotationNoticeStatus;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  nextAttemptAt: number | null;
  leaseUntil: number | null;
  deliveryToken: string | null;
  sentAt: number | null;
  failureCode: 'unavailable' | 'timeout' | 'rejected' | 'unknown' | null;
}

export interface AuditSigningRotationNoticeState {
  version: 1;
  revision: number;
  sequence: number;
  notices: AuditSigningRotationNotice[];
}

const empty = (): AuditSigningRotationNoticeState => ({ version: 1, revision: 0, sequence: 0, notices: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function noticeKey(keyId: string, expiresAt: number): string {
  return `${keyId}:${expiresAt}`;
}

function parseSchedule(input: unknown): AuditSigningRotationNoticeSchedule {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new PublicError('签名轮换预告计划无效');
    }
  }
  if (!isRecord(value) || !exactKeys(value, ['version', 'warningBeforeMs', 'grace']) || value.version !== 1 ||
      !integer(value.warningBeforeMs, 60_000, MAX_WARNING_LEAD_MS) || !Array.isArray(value.grace) ||
      value.grace.length > MAX_GRACE_KEYS) throw new PublicError('签名轮换预告计划无效');
  const seen = new Set<string>();
  const grace = value.grace.map(entry => {
    if (!isRecord(entry) || !exactKeys(entry, ['keyId', 'expiresAt']) || typeof entry.keyId !== 'string' ||
        !KEY_ID.test(entry.keyId) || !timestamp(entry.expiresAt) || seen.has(noticeKey(entry.keyId, Number(entry.expiresAt)))) {
      throw new PublicError('签名轮换预告计划无效');
    }
    seen.add(noticeKey(entry.keyId, Number(entry.expiresAt)));
    return { keyId: entry.keyId, expiresAt: Number(entry.expiresAt) };
  });
  return { version: 1, warningBeforeMs: Number(value.warningBeforeMs), grace };
}

export function readAuditSigningRotationNoticeSchedule(input: unknown): AuditSigningRotationNoticeSchedule {
  return parseSchedule(input);
}

function parseNotice(value: unknown, previousId: number, nowMs: number): AuditSigningRotationNotice | null {
  const keys = ['id', 'keyId', 'expiresAt', 'notifyAt', 'status', 'createdAt', 'updatedAt', 'attempts',
    'nextAttemptAt', 'leaseUntil', 'deliveryToken', 'sentAt', 'failureCode'];
  if (!isRecord(value) || !exactKeys(value, keys) || !integer(value.id, 1) || Number(value.id) <= previousId ||
      !KEY_ID.test(String(value.keyId)) || !timestamp(value.expiresAt) || !timestamp(value.notifyAt) ||
      Number(value.notifyAt) > Number(value.expiresAt) ||
      !['pending', 'leased', 'sent', 'acknowledged', 'expired', 'cancelled'].includes(String(value.status)) ||
      !timestamp(value.createdAt) || !timestamp(value.updatedAt) || Number(value.createdAt) > Number(value.updatedAt) ||
      Number(value.updatedAt) > nowMs || !integer(value.attempts, 0, 100_000) ||
      value.nextAttemptAt !== null && !timestamp(value.nextAttemptAt) ||
      value.leaseUntil !== null && !timestamp(value.leaseUntil) ||
      value.deliveryToken !== null && (typeof value.deliveryToken !== 'string' || !TOKEN.test(value.deliveryToken)) ||
      value.sentAt !== null && !timestamp(value.sentAt) ||
      value.failureCode !== null && !FAILURE_CODES.has(String(value.failureCode))) return null;
  const status = value.status as AuditSigningRotationNoticeStatus;
  const isLeased = status === 'leased';
  if (isLeased !== (value.leaseUntil !== null && value.deliveryToken !== null) ||
      status === 'pending' !== (value.nextAttemptAt !== null) ||
      (status === 'sent' || status === 'acknowledged') !== (value.sentAt !== null) ||
      status !== 'pending' && value.nextAttemptAt !== null ||
      status !== 'leased' && (value.leaseUntil !== null || value.deliveryToken !== null) ||
      status !== 'sent' && status !== 'acknowledged' && value.sentAt !== null ||
      status !== 'pending' && status !== 'sent' && status !== 'leased' && value.attempts > 0 && value.nextAttemptAt !== null) return null;
  return { id: Number(value.id), keyId: String(value.keyId), expiresAt: Number(value.expiresAt), notifyAt: Number(value.notifyAt),
    status, createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt), attempts: Number(value.attempts),
    nextAttemptAt: value.nextAttemptAt as number | null, leaseUntil: value.leaseUntil as number | null,
    deliveryToken: value.deliveryToken as string | null, sentAt: value.sentAt as number | null,
    failureCode: value.failureCode as AuditSigningRotationNotice['failureCode'] };
}

export function readAuditSigningRotationNoticeState(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === null || input === undefined) return { state: empty(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'sequence', 'notices']) || input.version !== 1 ||
      !integer(input.revision) || !integer(input.sequence) || !Array.isArray(input.notices) ||
      input.notices.length > MAX_NOTICE_HISTORY || input.notices.length > input.sequence) return fail();
  let previousId = 0;
  const notices: AuditSigningRotationNotice[] = [];
  for (const raw of input.notices) {
    const notice = parseNotice(raw, previousId, nowMs);
    if (!notice || notice.id > Number(input.sequence)) return fail();
    previousId = notice.id;
    notices.push(notice);
  }
  return { state: { version: 1 as const, revision: Number(input.revision), sequence: Number(input.sequence), notices }, degraded: false };
}

export function previewAuditSigningRotationNotices(scheduleInput: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('签名轮换预告时间无效');
  const schedule = parseSchedule(scheduleInput);
  return { version: 1 as const, generatedAt: nowMs, warningBeforeMs: schedule.warningBeforeMs,
    notices: schedule.grace.map(key => {
      const notifyAt = Math.max(0, key.expiresAt - schedule.warningBeforeMs);
      const status = key.expiresAt <= nowMs ? 'expired' : notifyAt <= nowMs ? 'due' : 'scheduled';
      return { keyId: key.keyId, expiresAt: key.expiresAt, notifyAt, status };
    }).sort((left, right) => left.expiresAt - right.expiresAt || left.keyId.localeCompare(right.keyId, 'en')) };
}

function appendNotice(state: AuditSigningRotationNoticeState, notice: Omit<AuditSigningRotationNotice, 'id'>) {
  if (state.sequence >= Number.MAX_SAFE_INTEGER || state.revision >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('签名轮换预告序号已达上限');
  }
  const entry = { ...notice, id: state.sequence + 1 };
  return { ...state, sequence: entry.id, revision: state.revision + 1,
    notices: [...state.notices, entry] };
}

function revise(state: AuditSigningRotationNoticeState, notices: AuditSigningRotationNotice[]) {
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('签名轮换预告版本已达上限');
  return { ...state, revision: state.revision + 1, notices };
}

function boundHistory(state: AuditSigningRotationNoticeState, activeKeys: Set<string>) {
  if (state.notices.length <= MAX_NOTICE_HISTORY) return state;
  const active = state.notices.filter(notice => activeKeys.has(noticeKey(notice.keyId, notice.expiresAt)));
  const terminal = state.notices.filter(notice => !activeKeys.has(noticeKey(notice.keyId, notice.expiresAt)))
    .slice(-Math.max(0, MAX_NOTICE_HISTORY - active.length));
  const retained = [...active, ...terminal].sort((left, right) => left.id - right.id);
  if (retained.length > MAX_NOTICE_HISTORY) throw new PublicError('签名轮换预告历史容量已满');
  return { ...state, notices: retained };
}

export function enqueueAuditSigningRotationNotices(input: unknown, scheduleInput: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('签名轮换预告时间无效');
  const read = readAuditSigningRotationNoticeState(input, nowMs);
  if (read.degraded) throw new PublicError('签名轮换预告状态损坏');
  const schedule = parseSchedule(scheduleInput);
  const activeKeys = new Set(schedule.grace.map(key => noticeKey(key.keyId, key.expiresAt)));
  const scheduleMap = new Map(schedule.grace.map(key => [noticeKey(key.keyId, key.expiresAt), key]));
  let notices = read.state.notices.map(notice => {
    const active = scheduleMap.get(noticeKey(notice.keyId, notice.expiresAt));
    if (!active && (notice.status === 'pending' || notice.status === 'leased')) {
      return { ...notice, status: 'cancelled' as const, updatedAt: nowMs, nextAttemptAt: null, leaseUntil: null,
        deliveryToken: null, failureCode: null };
    }
    if (active) {
      const notifyAt = Math.max(0, active.expiresAt - schedule.warningBeforeMs);
      if (notice.expiresAt <= nowMs && notice.status !== 'expired' && notice.status !== 'sent' && notice.status !== 'acknowledged') {
        return { ...notice, notifyAt, status: 'expired' as const, updatedAt: nowMs, nextAttemptAt: null,
          leaseUntil: null, deliveryToken: null };
      }
      if (notice.status === 'leased' && (notice.leaseUntil as number) <= nowMs) {
        return { ...notice, notifyAt, status: 'pending' as const, updatedAt: nowMs, nextAttemptAt: nowMs,
          leaseUntil: null, deliveryToken: null };
      }
      if (notice.status === 'pending' && notifyAt > nowMs) {
        return { ...notice, notifyAt, status: 'cancelled' as const, updatedAt: nowMs, nextAttemptAt: null };
      }
      if (notice.status === 'cancelled' && notifyAt <= nowMs && notice.expiresAt > nowMs) {
        return { ...notice, notifyAt, status: 'pending' as const, updatedAt: nowMs, nextAttemptAt: nowMs };
      }
      if (notice.notifyAt !== notifyAt) return { ...notice, notifyAt, updatedAt: nowMs };
    }
    return notice;
  });
  let state = { ...read.state, notices };
  let changed = JSON.stringify(state.notices) !== JSON.stringify(read.state.notices);
  for (const key of schedule.grace) {
    const eventKey = noticeKey(key.keyId, key.expiresAt);
    const existing = state.notices.find(notice => noticeKey(notice.keyId, notice.expiresAt) === eventKey);
    if (existing) continue;
    const notifyAt = Math.max(0, key.expiresAt - schedule.warningBeforeMs);
    if (key.expiresAt > nowMs && notifyAt > nowMs) continue;
    state = appendNotice(state, { keyId: key.keyId, expiresAt: key.expiresAt, notifyAt,
      status: key.expiresAt <= nowMs ? 'expired' : 'pending', createdAt: nowMs, updatedAt: nowMs, attempts: 0,
      nextAttemptAt: key.expiresAt <= nowMs ? null : nowMs, leaseUntil: null, deliveryToken: null, sentAt: null,
      failureCode: null });
    changed = true;
  }
  if (state.notices.length > MAX_NOTICE_HISTORY) state = boundHistory(state, activeKeys);
  if (changed && state.revision === read.state.revision) state = revise(state, state.notices);
  return { changed, state, due: state.notices.filter(notice => notice.status === 'pending' &&
    (notice.nextAttemptAt as number) <= nowMs && notice.expiresAt > nowMs).map(notice => ({ id: notice.id,
      keyId: notice.keyId, expiresAt: notice.expiresAt, notifyAt: notice.notifyAt,
      idempotencyKey: noticeKey(notice.keyId, notice.expiresAt) })) };
}

export function claimAuditSigningRotationNotices(input: unknown, nowMs: number, leaseMs: number, leaseToken: string,
  limit = MAX_GRACE_KEYS) {
  const read = readAuditSigningRotationNoticeState(input, nowMs);
  if (read.degraded) throw new PublicError('签名轮换预告状态损坏');
  if (!timestamp(nowMs) || !integer(leaseMs, 1_000, MAX_LEASE_MS) || !LEASE_TOKEN.test(leaseToken) ||
      !integer(limit, 1, MAX_GRACE_KEYS) || nowMs > MAX_TIMESTAMP - leaseMs) {
    throw new PublicError('签名轮换预告租约参数无效');
  }
  let changed = false;
  const notices = read.state.notices.map(notice => {
    if (notice.status === 'leased' && (notice.leaseUntil as number) <= nowMs) {
      changed = true;
      return notice.expiresAt <= nowMs
        ? { ...notice, status: 'expired' as const, updatedAt: nowMs, nextAttemptAt: null, leaseUntil: null,
          deliveryToken: null }
        : { ...notice, status: 'pending' as const, updatedAt: nowMs, nextAttemptAt: nowMs,
          leaseUntil: null, deliveryToken: null };
    }
    if (notice.status === 'pending' && notice.expiresAt <= nowMs) {
      changed = true;
      return { ...notice, status: 'expired' as const, updatedAt: nowMs, nextAttemptAt: null };
    }
    return notice;
  });
  const selected = notices.filter(notice => notice.status === 'pending' && (notice.nextAttemptAt as number) <= nowMs &&
    notice.expiresAt > nowMs).slice(0, limit);
  const leaseUntil = Math.min(nowMs + leaseMs, Math.min(...selected.map(notice => notice.expiresAt)));
  for (const notice of selected) {
    const target = notices.find(candidate => candidate.id === notice.id) as AuditSigningRotationNotice;
    target.status = 'leased';
    target.updatedAt = nowMs;
    target.nextAttemptAt = null;
    target.leaseUntil = leaseUntil;
    target.deliveryToken = `${leaseToken}_${notice.id}`;
    changed = true;
  }
  const state = changed ? revise(read.state, notices) : read.state;
  return { changed, state, leases: selected.map(notice => ({ id: notice.id, keyId: notice.keyId,
    expiresAt: notice.expiresAt, notifyAt: notice.notifyAt, idempotencyKey: noticeKey(notice.keyId, notice.expiresAt),
    deliveryToken: `${leaseToken}_${notice.id}`, leaseUntil })) };
}

export function settleAuditSigningRotationNotice(input: unknown, noticeId: number, deliveryToken: string,
  outcome: { delivered: true } | { delivered: false; failureCode: string }, nowMs = Date.now()) {
  const read = readAuditSigningRotationNoticeState(input, nowMs);
  if (read.degraded) throw new PublicError('签名轮换预告状态损坏');
  if (!timestamp(nowMs) || !integer(noticeId, 1) || !TOKEN.test(deliveryToken)) {
    throw new PublicError('签名轮换预告投递结果无效');
  }
  const notice = read.state.notices.find(entry => entry.id === noticeId);
  if (!notice || notice.status !== 'leased' || notice.deliveryToken !== deliveryToken ||
      notice.leaseUntil === null || notice.leaseUntil <= nowMs || notice.expiresAt <= nowMs) {
    throw new PublicError('签名轮换预告租约已失效');
  }
  if (!isRecord(outcome) || outcome.delivered === true && !exactKeys(outcome, ['delivered']) ||
      outcome.delivered === false && (!exactKeys(outcome, ['delivered', 'failureCode']) ||
        !FAILURE_CODES.has(String(outcome.failureCode))) || outcome.delivered !== true && outcome.delivered !== false) {
    throw new PublicError('签名轮换预告投递结果无效');
  }
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('签名轮换预告版本已达上限');
  const attempts = notice.attempts + 1;
  const expires = notice.expiresAt <= nowMs;
  let status: AuditSigningRotationNoticeStatus;
  let nextAttemptAt: number | null = null;
  let sentAt: number | null = null;
  let failureCode: AuditSigningRotationNotice['failureCode'] = null;
  if (expires) status = 'expired';
  else if (outcome.delivered === true) {
    status = 'sent';
    sentAt = nowMs;
  } else {
    const delay = Math.min(MAX_RETRY_DELAY_MS, 60_000 * 2 ** Math.min(attempts - 1, 20));
    nextAttemptAt = nowMs > MAX_TIMESTAMP - delay ? MAX_TIMESTAMP : nowMs + delay;
    status = nextAttemptAt >= notice.expiresAt ? 'expired' : 'pending';
    if (status === 'expired') nextAttemptAt = null;
    failureCode = outcome.failureCode as AuditSigningRotationNotice['failureCode'];
  }
  const updated = { ...notice, status, updatedAt: nowMs, attempts, nextAttemptAt, leaseUntil: null,
    deliveryToken: null, sentAt, failureCode };
  const state = revise(read.state, read.state.notices.map(entry => entry.id === noticeId ? updated : entry));
  return { changed: true, state, notice: updated };
}

export function acknowledgeAuditSigningRotationNotice(input: unknown, noticeId: number, nowMs = Date.now()) {
  const read = readAuditSigningRotationNoticeState(input, nowMs);
  if (read.degraded) throw new PublicError('签名轮换预告状态损坏');
  if (!timestamp(nowMs) || !integer(noticeId, 1)) throw new PublicError('签名轮换预告编号无效');
  const notice = read.state.notices.find(entry => entry.id === noticeId);
  if (!notice) throw new PublicError('签名轮换预告不存在');
  if (notice.status === 'sent' || notice.status === 'acknowledged') return { changed: false, state: read.state, notice };
  if (notice.status !== 'pending' || notice.expiresAt <= nowMs) throw new PublicError('签名轮换预告当前不可确认');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('签名轮换预告版本已达上限');
  const updated = { ...notice, status: 'acknowledged' as const, updatedAt: nowMs, nextAttemptAt: null,
    sentAt: nowMs, failureCode: null };
  const state = revise(read.state, read.state.notices.map(entry => entry.id === noticeId ? updated : entry));
  return { changed: true, state, notice: updated };
}
