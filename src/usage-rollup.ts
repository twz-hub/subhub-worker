import { READ_SOFT_LIMIT, WRITE_SOFT_LIMIT } from './cloud-runtime';
import { DAY_MS, utcDay } from './free-policy';

export const USAGE_ROLLUP_MAX_DAYS = 30;
export interface UsageDay {
  day: string;
  requests: number;
  rows_read: number;
  rows_written: number;
}
export interface UsageRollup { version: 1; days: UsageDay[] }
export interface UsageSnapshot { day: string; rows_read: number; rows_written: number }

function counter(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function validDay(value: unknown, nowMs: number): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00.000Z');
  const today = Date.parse(utcDay(nowMs) + 'T00:00:00.000Z');
  return Number.isFinite(timestamp) && utcDay(timestamp) === value && timestamp <= today &&
    timestamp >= today - (USAGE_ROLLUP_MAX_DAYS - 1) * DAY_MS;
}

export function normalizeUsageRollup(input: unknown, nowMs = Date.now()): UsageRollup {
  const state: UsageRollup = { version: 1, days: [] };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 || !Array.isArray(raw.days)) return state;
  const entries = new Map<string, UsageDay>();
  for (const item of raw.days.slice(0, USAGE_ROLLUP_MAX_DAYS * 2)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const value = item as Record<string, unknown>;
    if (!validDay(value.day, nowMs)) continue;
    const previous = entries.get(value.day);
    entries.set(value.day, { day: value.day,
      requests: Math.max(previous?.requests || 0, counter(value.requests)),
      rows_read: Math.max(previous?.rows_read || 0, counter(value.rows_read)),
      rows_written: Math.max(previous?.rows_written || 0, counter(value.rows_written)) });
  }
  state.days = [...entries.values()].sort((left, right) => left.day.localeCompare(right.day));
  return state;
}

export function recordUsageSnapshot(input: unknown, snapshot: UsageSnapshot, requestDelta = 0, nowMs = Date.now()): UsageRollup {
  const state = normalizeUsageRollup(input, nowMs);
  if (!validDay(snapshot.day, nowMs)) return state;
  let row = state.days.find(entry => entry.day === snapshot.day);
  if (!row) {
    row = { day: snapshot.day, requests: 0, rows_read: 0, rows_written: 0 };
    state.days.push(row);
    state.days.sort((left, right) => left.day.localeCompare(right.day));
  }
  row.requests = Math.min(Number.MAX_SAFE_INTEGER, row.requests + counter(requestDelta));
  row.rows_read = Math.max(row.rows_read, counter(snapshot.rows_read));
  row.rows_written = Math.max(row.rows_written, counter(snapshot.rows_written));
  return state;
}

export function usageRollupView(input: unknown, requestedDays = 7, nowMs = Date.now()) {
  const count = Number.isSafeInteger(requestedDays) ? Math.max(1, Math.min(USAGE_ROLLUP_MAX_DAYS, requestedDays)) : 7;
  const from = utcDay(Date.parse(utcDay(nowMs) + 'T00:00:00.000Z') - (count - 1) * DAY_MS);
  const days = normalizeUsageRollup(input, nowMs).days.filter(row => row.day >= from);
  const totals = days.reduce((total, row) => ({
    requests: Math.min(Number.MAX_SAFE_INTEGER, total.requests + row.requests),
    rows_read: Math.min(Number.MAX_SAFE_INTEGER, total.rows_read + row.rows_read),
    rows_written: Math.min(Number.MAX_SAFE_INTEGER, total.rows_written + row.rows_written),
  }), { requests: 0, rows_read: 0, rows_written: 0 });
  return { version: 1, scope: 'this_application_observed', generatedAt: nowMs,
    coverage: { from, through: utcDay(nowMs), requestedDays: count, observedDays: days.length,
      requests: 'coordinator_dispatched_only', d1: 'metered_database_only', unobservedDays: 'unknown' },
    days, totals, softLimits: { rows_read: READ_SOFT_LIMIT, rows_written: WRITE_SOFT_LIMIT } };
}
