import { isAuditedAction } from './audit-log';
import type { AuditAlertCode } from './audit-alerts';
import { PublicError } from './util';

export const AUDIT_ALERT_HISTORY_LIMITS = Object.freeze({ entries: 128, bytes: 64 * 1024, page: 50, maxPage: 100,
  maxAgeMs: 30 * 86_400_000, maxWindowMs: 7 * 86_400_000 });

export interface AuditAlertHistoryThreshold {
  code: 'REPEATED_ADMIN_FAILURES' | 'REPEATED_DESTRUCTIVE_OPERATIONS';
  severity: 'alert' | 'notice';
  count: number;
  threshold: number;
  windowMs: number;
}

export interface AuditAlertHistoryTrend {
  code: 'FAILED_RATE_SPIKE';
  severity: 'alert';
  windowMs: number;
  previousEntries: number;
  currentEntries: number;
  previousFailed: number;
  currentFailed: number;
  previousRatePercentage: number;
  currentRatePercentage: number;
  increasePercentagePoints: number;
  thresholdPercentagePoints: number;
}

export interface AuditAlertHistoryActionRule {
  code: 'ACTION_FAILURE_THRESHOLD';
  severity: 'alert' | 'notice';
  ruleId: string;
  action: string;
  outcome: 'rejected' | 'failed';
  count: number;
  threshold: number;
  windowMs: number;
}

export type AuditAlertHistoryPayload = AuditAlertHistoryThreshold | AuditAlertHistoryTrend | AuditAlertHistoryActionRule;

export interface AuditAlertHistoryEntry {
  id: number;
  at: number;
  alert: AuditAlertHistoryPayload;
}

export interface AuditAlertHistoryState {
  version: 1;
  sequence: number;
  entries: AuditAlertHistoryEntry[];
}

export interface AuditAlertHistoryQuery {
  beforeId: number | null;
  code: AuditAlertCode | null;
  fromAt: number | null;
  throughAt: number | null;
  limit: number;
}

const codes = new Set<AuditAlertCode>(['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS',
  'FAILED_RATE_SPIKE', 'ACTION_FAILURE_THRESHOLD']);
const empty = (): AuditAlertHistoryState => ({ version: 1, sequence: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isInteger = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;

function validNow(nowMs: number): boolean {
  return isInteger(nowMs, 0, 8_640_000_000_000_000);
}

function encodedSize(value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function roundPercentage(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeAlert(input: unknown): AuditAlertHistoryPayload | null {
  if (!isRecord(input) || typeof input.code !== 'string' || !codes.has(input.code as AuditAlertCode)) return null;
  if (input.code === 'REPEATED_ADMIN_FAILURES' || input.code === 'REPEATED_DESTRUCTIVE_OPERATIONS') {
    const keys = ['code', 'severity', 'count', 'threshold', 'windowMs'];
    const expectedSeverity = input.code === 'REPEATED_ADMIN_FAILURES' ? 'alert' : 'notice';
    if (!exactKeys(input, keys) || input.severity !== expectedSeverity || !isInteger(input.count, 1, 200) ||
        !isInteger(input.threshold, 1, 200) || input.count < input.threshold ||
        !isInteger(input.windowMs, 60_000, AUDIT_ALERT_HISTORY_LIMITS.maxWindowMs)) return null;
    return { code: input.code, severity: expectedSeverity, count: input.count, threshold: input.threshold,
      windowMs: input.windowMs };
  }
  if (input.code === 'FAILED_RATE_SPIKE') {
    const keys = ['code', 'severity', 'windowMs', 'previousEntries', 'currentEntries', 'previousFailed', 'currentFailed',
      'previousRatePercentage', 'currentRatePercentage', 'increasePercentagePoints', 'thresholdPercentagePoints'];
    if (!exactKeys(input, keys) || input.severity !== 'alert' ||
        !isInteger(input.windowMs, 60_000, AUDIT_ALERT_HISTORY_LIMITS.maxWindowMs) ||
        !isInteger(input.previousEntries, 2, 100) || !isInteger(input.currentEntries, 2, 100) ||
        !isInteger(input.previousFailed, 0, input.previousEntries) || !isInteger(input.currentFailed, 0, input.currentEntries) ||
        typeof input.previousRatePercentage !== 'number' || !Number.isFinite(input.previousRatePercentage) ||
        input.previousRatePercentage < 0 || input.previousRatePercentage > 100 ||
        typeof input.currentRatePercentage !== 'number' || !Number.isFinite(input.currentRatePercentage) ||
        input.currentRatePercentage < 0 || input.currentRatePercentage > 100 ||
        typeof input.increasePercentagePoints !== 'number' || !Number.isFinite(input.increasePercentagePoints) ||
        input.increasePercentagePoints < 1 || input.increasePercentagePoints > 100 ||
        !isInteger(input.thresholdPercentagePoints, 1, 100) ||
        input.previousRatePercentage !== roundPercentage(input.previousFailed * 100 / input.previousEntries) ||
        input.currentRatePercentage !== roundPercentage(input.currentFailed * 100 / input.currentEntries) ||
        input.increasePercentagePoints !== roundPercentage(input.currentRatePercentage - input.previousRatePercentage) ||
        input.increasePercentagePoints < input.thresholdPercentagePoints) return null;
    return { code: input.code, severity: 'alert', windowMs: input.windowMs, previousEntries: input.previousEntries,
      currentEntries: input.currentEntries, previousFailed: input.previousFailed, currentFailed: input.currentFailed,
      previousRatePercentage: input.previousRatePercentage, currentRatePercentage: input.currentRatePercentage,
      increasePercentagePoints: input.increasePercentagePoints, thresholdPercentagePoints: input.thresholdPercentagePoints };
  }
  const keys = ['code', 'severity', 'ruleId', 'action', 'outcome', 'count', 'threshold', 'windowMs'];
  if (!exactKeys(input, keys) || input.severity !== 'notice' && input.severity !== 'alert' ||
      typeof input.ruleId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(input.ruleId) ||
      typeof input.action !== 'string' || !isAuditedAction(input.action) ||
      input.outcome !== 'rejected' && input.outcome !== 'failed' || !isInteger(input.count, 1, 200) ||
      !isInteger(input.threshold, 1, 200) || input.count < input.threshold ||
      !isInteger(input.windowMs, 60_000, AUDIT_ALERT_HISTORY_LIMITS.maxWindowMs)) return null;
  return { code: 'ACTION_FAILURE_THRESHOLD', severity: input.severity, ruleId: input.ruleId, action: input.action,
    outcome: input.outcome, count: input.count, threshold: input.threshold, windowMs: input.windowMs };
}

function copyPayload(alert: AuditAlertHistoryPayload): AuditAlertHistoryPayload {
  return { ...alert };
}

function validEntry(input: unknown, nowMs: number): input is AuditAlertHistoryEntry {
  if (!isRecord(input) || !exactKeys(input, ['id', 'at', 'alert']) || !isInteger(input.id, 1) ||
      !isInteger(input.at, 0, nowMs)) return false;
  return normalizeAlert(input.alert) !== null;
}

function copyEntry(entry: AuditAlertHistoryEntry): AuditAlertHistoryEntry {
  return { id: entry.id, at: entry.at, alert: copyPayload(entry.alert) };
}

function emptyRead(degraded: boolean) {
  return { state: empty(), degraded, partial: false };
}

export function readAuditAlertHistory(input: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs)) return emptyRead(true);
  if (input === undefined || input === null) return emptyRead(false);
  if (!isRecord(input) || !exactKeys(input, ['version', 'sequence', 'entries']) || input.version !== 1 ||
      !isInteger(input.sequence) || !Array.isArray(input.entries) || input.entries.length > AUDIT_ALERT_HISTORY_LIMITS.entries ||
      encodedSize(input) > AUDIT_ALERT_HISTORY_LIMITS.bytes) return emptyRead(true);
  const entries: AuditAlertHistoryEntry[] = [];
  let previousId = Math.max(0, Number(input.sequence) - input.entries.length);
  let previousAt = 0;
  for (const candidate of input.entries) {
    if (!validEntry(candidate, nowMs) || candidate.id !== previousId + 1 || candidate.id > Number(input.sequence) ||
        candidate.at < previousAt) return emptyRead(true);
    previousId = candidate.id;
    previousAt = candidate.at;
    if (candidate.at > nowMs - AUDIT_ALERT_HISTORY_LIMITS.maxAgeMs) entries.push(copyEntry(candidate));
  }
  if (input.entries.length > 0 && previousId !== Number(input.sequence)) return emptyRead(true);
  const state = { version: 1 as const, sequence: Number(input.sequence), entries };
  return { state, degraded: false, partial: state.sequence > state.entries.length };
}

export function appendAuditAlertHistory(input: unknown, alertsInput: unknown, nowMs = Date.now()) {
  const read = readAuditAlertHistory(input, nowMs);
  if (read.degraded || !validNow(nowMs) || !Array.isArray(alertsInput) ||
      alertsInput.length > 11 || read.state.sequence >= Number.MAX_SAFE_INTEGER) {
    return { ...read, appended: false };
  }
  const alerts = alertsInput.map(normalizeAlert);
  if (alerts.some(alert => alert === null)) return { ...read, appended: false };
  if (alerts.length === 0) return { ...read, appended: false };
  const latest = read.state.entries.at(-1);
  if (latest && latest.at > nowMs) return { ...read, appended: false };
  const entries = [...read.state.entries];
  let sequence = read.state.sequence;
  for (const alert of alerts as AuditAlertHistoryPayload[]) {
    if (sequence >= Number.MAX_SAFE_INTEGER) return { ...read, appended: false };
    entries.push({ id: ++sequence, at: nowMs, alert: copyPayload(alert) });
  }
  let state: AuditAlertHistoryState = { version: 1, sequence, entries };
  while (entries.length > AUDIT_ALERT_HISTORY_LIMITS.entries || encodedSize(state) > AUDIT_ALERT_HISTORY_LIMITS.bytes) {
    if (entries.length <= alerts.length) return { ...read, appended: false };
    entries.shift();
    state = { version: 1, sequence, entries };
  }
  return { state, degraded: false, partial: state.sequence > state.entries.length, appended: true };
}

function rejectQuery(): never {
  throw new PublicError('审计告警历史查询无效');
}

function validQuery(query: AuditAlertHistoryQuery): boolean {
  return query !== null && typeof query === 'object' && query.beforeId !== undefined &&
    (query.beforeId === null || isInteger(query.beforeId, 1)) &&
    query.code !== undefined && (query.code === null || codes.has(query.code)) &&
    query.fromAt !== undefined && (query.fromAt === null || isInteger(query.fromAt, 0, 8_640_000_000_000_000)) &&
    query.throughAt !== undefined && (query.throughAt === null || isInteger(query.throughAt, 0, 8_640_000_000_000_000)) &&
    (query.fromAt === null || query.throughAt === null || query.fromAt <= query.throughAt) &&
    isInteger(query.limit, 1, AUDIT_ALERT_HISTORY_LIMITS.maxPage);
}

export function queryAuditAlertHistory(input: unknown, query: AuditAlertHistoryQuery, nowMs = Date.now()) {
  if (!validQuery(query)) rejectQuery();
  const read = readAuditAlertHistory(input, nowMs);
  const selected = read.state.entries.filter(entry => (query.code === null || entry.alert.code === query.code) &&
    (query.fromAt === null || entry.at >= query.fromAt) &&
    (query.throughAt === null || entry.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const page = before.slice(-query.limit).reverse();
  const hasMore = before.length > page.length;
  return { version: 1 as const, scope: 'retained_admin_alert_events', generatedAt: nowMs,
    sequence: read.state.sequence, degraded: read.degraded, partial: read.partial, total: selected.length,
    entries: read.degraded ? [] : page, nextBefore: !read.degraded && hasMore ? page.at(-1)?.id ?? null : null };
}
