import type { Context, Env, Handler } from './types';
import { fail, ok, parseJSON, str } from './util';

type HistoryEntry = { t?: unknown; ok?: unknown; ms?: unknown };
type AnalyticsRow = {
  name?: unknown; country?: unknown; status?: unknown; latency_ms?: unknown;
  fail_reason?: unknown; last_check?: unknown; history?: unknown; disabled?: unknown;
  fail_streak?: unknown;
};

const STATUS = ['alive', 'dead', 'unknown', 'checking'] as const;
const REASONS = new Set(['timeout', 'dns', 'refused', 'reset', 'unreachable', 'error', 'udp_unsupported', 'platform_restricted']);
const BEIJING_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

function finiteNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64 || !value.trim()) return null;
  const text = value.includes('T') ? value : value.replace(' ', 'T') + '+08:00';
  const date = Date.parse(text);
  return Number.isFinite(date) ? date : null;
}

function dayOf(value: unknown): string | null {
  const at = timestamp(value);
  if (at === null) return null;
  return BEIJING_DAY.format(at);
}

function percentile(values: number[], percentileValue: number): number | null {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * percentileValue) - 1));
  return Math.round(sorted[index]);
}

function safeCountry(value: unknown): string {
  const country = str(value).trim().toUpperCase();
  return /^[A-Z0-9_-]{1,16}$/.test(country) ? country : 'OTHER';
}

function safeReason(value: unknown): string {
  const reason = str(value).trim().slice(0, 40);
  return REASONS.has(reason) ? reason : reason ? 'other' : 'unknown';
}

function currentStatus(value: unknown): (typeof STATUS)[number] {
  return STATUS.includes(value as (typeof STATUS)[number]) ? value as (typeof STATUS)[number] : 'unknown';
}

/** Build a bounded, credential-free health report from public node metadata. */
export function buildHealthAnalytics(rows: AnalyticsRow[], days = 14, nowMs = Date.now()) {
  const boundedDays = [7, 14, 30].includes(days) ? days : 14;
  const boundedRows = rows.slice(0, 5000);
  const cutoff = nowMs - boundedDays * 86_400_000;
  const status = { alive: 0, dead: 0, unknown: 0, checking: 0, disabled: 0 };
  const latency: number[] = [];
  const reasons = new Map<string, number>();
  const countries = new Map<string, { total: number; alive: number; dead: number; unknown: number; avg_latency_ms: number | null; latencies: number[] }>();
  const trend = new Map<string, { checks: number; alive: number; dead: number; skipped: number; latencies: number[] }>();
  const slow: Array<{ name: string; country: string; status: string; latency_ms: number; last_check: string | null; fail_streak: number }> = [];

  for (const row of boundedRows) {
    const state = currentStatus(row.status);
    status[state]++;
    if (row.disabled === true || row.disabled === 1 || row.disabled === '1') status.disabled++;
    const country = safeCountry(row.country);
    const bucket = countries.get(country) || { total: 0, alive: 0, dead: 0, unknown: 0, latencies: [], avg_latency_ms: null };
    bucket.total++;
    if (state === 'alive' || state === 'dead' || state === 'unknown') bucket[state]++;
    const currentLatency = finiteNumber(row.latency_ms);
    if (state === 'alive' && currentLatency !== null && currentLatency >= 0 && currentLatency <= 120_000) {
      latency.push(currentLatency);
      bucket.latencies.push(currentLatency);
      slow.push({ name: str(row.name).slice(0, 256), country, status: state, latency_ms: Math.round(currentLatency),
        last_check: typeof row.last_check === 'string' ? row.last_check.slice(0, 64) : null,
        fail_streak: Math.max(0, Math.floor(finiteNumber(row.fail_streak) || 0)) });
    }
    if (state === 'dead' || (state === 'unknown' && row.fail_reason)) {
      const reason = safeReason(row.fail_reason);
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
    }
    // Valid JSON can still be a scalar or object in older or damaged rows.
    const parsedHistory: unknown = Array.isArray(row.history) ? row.history : parseJSON<unknown>(row.history, []);
    const history: unknown[] = Array.isArray(parsedHistory) ? parsedHistory : [];
    for (const raw of history.slice(-40)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as HistoryEntry;
      const at = timestamp(item.t);
      if (at === null || at < cutoff || at > nowMs + 300_000) continue;
      const day = dayOf(item.t);
      if (!day) continue;
      const point = trend.get(day) || { checks: 0, alive: 0, dead: 0, skipped: 0, latencies: [] };
      point.checks++;
      const okValue = item.ok === true || item.ok === 1 || item.ok === '1';
      if (okValue) point.alive++; else if (item.ok === false || item.ok === 0 || item.ok === '0') point.dead++; else point.skipped++;
      const ms = finiteNumber(item.ms);
      if (okValue && ms !== null && ms >= 0 && ms <= 120_000) point.latencies.push(ms);
      trend.set(day, point);
    }
    countries.set(country, bucket);
  }

  const countryList = [...countries.entries()].map(([country, value]) => ({ country, total: value.total, alive: value.alive,
    dead: value.dead, unknown: value.unknown, alive_pct: value.alive + value.dead ? Math.round(value.alive * 1000 / (value.alive + value.dead)) / 10 : null,
    avg_latency_ms: value.latencies.length ? Math.round(value.latencies.reduce((a, b) => a + b, 0) / value.latencies.length) : null }))
    .sort((a, b) => b.total - a.total || a.country.localeCompare(b.country)).slice(0, 50);
  const trendList = [];
  const currentDay = dayOf(new Date(nowMs).toISOString());
  if (currentDay) {
    const cursor = Date.parse(currentDay + 'T00:00:00+08:00') - (boundedDays - 1) * 86_400_000;
    for (let index = 0; index < boundedDays; index++) {
      const day = dayOf(new Date(cursor + index * 86_400_000).toISOString());
      if (!day) continue;
      const value = trend.get(day) || { checks: 0, alive: 0, dead: 0, skipped: 0, latencies: [] };
      const checked = value.alive + value.dead;
      trendList.push({ day, checks: value.checks, alive: value.alive, dead: value.dead, skipped: value.skipped,
        alive_pct: checked ? Math.round(value.alive * 1000 / checked) / 10 : null,
        avg_latency_ms: value.latencies.length ? Math.round(value.latencies.reduce((a, b) => a + b, 0) / value.latencies.length) : null });
    }
  }
  const total = boundedRows.length;
  slow.sort((a, b) => b.latency_ms - a.latency_ms || a.name.localeCompare(b.name));
  return {
    days: boundedDays, total, status, checked: status.alive + status.dead,
    alive_pct: status.alive + status.dead ? Math.round(status.alive * 1000 / (status.alive + status.dead)) / 10 : null,
    latency: { count: latency.length, avg_ms: latency.length ? Math.round(latency.reduce((a, b) => a + b, 0) / latency.length) : null,
      p50_ms: percentile(latency, 0.5), p95_ms: percentile(latency, 0.95), min_ms: latency.length ? Math.min(...latency) : null,
      max_ms: latency.length ? Math.max(...latency) : null },
    failure_reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })).slice(0, 20),
    countries: countryList, trend: trendList, slow_nodes: slow.slice(0, 10), generated_at: new Date(nowMs).toISOString(),
  };
}

export async function healthAnalytics(env: Env, days: number) {
  const load = async () => {
    const rows = (await env.DB.prepare(`SELECT name,country,status,latency_ms,fail_reason,last_check,history,disabled,fail_streak
      FROM nodes ORDER BY created,id LIMIT 5000`).all()).results as AnalyticsRow[];
    return buildHealthAnalytics(rows, days);
  };
  return env.CLOUD ? env.CLOUD.memo('health-analytics-' + Math.min(30, Math.max(1, Math.floor(days))), 300_000, load) : load();
}

export const healthAnalyticsRoutes: Record<string, Handler> = {
  'GET /api/analytics/health': async (ctx: Context) => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const raw = ctx.url.searchParams.get('days') || '14';
    if (!/^(7|14|30)$/.test(raw)) return fail('趋势周期只能为 7、14 或 30 天');
    return ok({ analytics: await healthAnalytics(ctx.env, Number(raw)) });
  },
};
