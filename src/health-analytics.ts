import type { Context, Env, Handler } from './types';
import { fail, ok, parseJSON, str } from './util';
import { isAutomaticIsolation } from './health-governance';

type HistoryEntry = { t?: unknown; ok?: unknown; ms?: unknown; reason?: unknown };
type QualitySample = { at: number; day: string; success: boolean; latency: number | null };
type AnalyticsRow = {
  id?: unknown; name?: unknown; country?: unknown; status?: unknown; latency_ms?: unknown;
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

export function healthTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64 || !value.trim()) return null;
  const text = value.replace('t', 'T').replace(' ', 'T');
  const normalized = /(?:[zZ]|[+-]\d{2}:\d{2})$/.test(text) ? text : text + '+08:00';
  const parts = normalized.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:[zZ]|([+-])(\d{2}):(\d{2}))?$/);
  if (!parts) return null;
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]);
  const hour = Number(parts[4]), minute = Number(parts[5]), second = Number(parts[6]);
  const millisecond = Number((parts[7] || '').padEnd(3, '0') || 0);
  const offsetHour = parts[9] ? Number(parts[9]) : 0, offsetMinute = parts[10] ? Number(parts[10]) : 0;
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, millisecond);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59 ||
      offsetHour > 23 || offsetMinute > 59 || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 ||
      calendar.getUTCDate() !== day || calendar.getUTCHours() !== hour || calendar.getUTCMinutes() !== minute ||
      calendar.getUTCSeconds() !== second || calendar.getUTCMilliseconds() !== millisecond) return null;
  const date = Date.parse(normalized);
  return Number.isFinite(date) ? date : null;
}

function dayOf(value: unknown): string | null {
  const at = healthTimestamp(value);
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

function probeOutcome(item: HistoryEntry) {
  if (item.reason === 'udp_unsupported' || item.reason === 'platform_restricted') return null;
  if (item.ok === true || item.ok === 1 || item.ok === '1') return true;
  if (item.ok === false || item.ok === 0 || item.ok === '0') return false;
  return null;
}

function windowStart(nowMs: number, days: number) {
  return Date.parse(BEIJING_DAY.format(nowMs) + 'T00:00:00+08:00') - (days - 1) * 86_400_000;
}

function currentStatus(value: unknown): (typeof STATUS)[number] {
  return STATUS.includes(value as (typeof STATUS)[number]) ? value as (typeof STATUS)[number] : 'unknown';
}

/** Build a bounded, credential-free health report from public node metadata. */
export function buildHealthAnalytics(rows: AnalyticsRow[], days = 14, nowMs = Date.now()) {
  const boundedDays = [7, 14, 30].includes(days) ? days : 14;
  const boundedRows = rows.slice(0, 5000);
  const cutoff = windowStart(nowMs, boundedDays);
  const status = { alive: 0, dead: 0, unknown: 0, checking: 0, disabled: 0 };
  const latency: number[] = [];
  const reasons = new Map<string, number>();
  const countries = new Map<string, { total: number; alive: number; dead: number; unknown: number; avg_latency_ms: number | null; latencies: number[] }>();
  const trend = new Map<string, { checks: number; alive: number; dead: number; skipped: number; latencies: number[] }>();
  const slow: Array<{ name: string; country: string; status: string; latency_ms: number; last_check: string | null; fail_streak: number }> = [];
  const qualityByDay = new Map<string, { scoreTotal: number; scoredNodes: number }>();
  const qualityNodes: Array<{ id: string; name: string; country: string; score: number; confidence: number;
    drift: number | null; action: 'review_isolation' | 'inspect_degradation' | 'observe' | 'recovery_probe'; samples: number }> = [];

  for (const row of boundedRows) {
    const state = currentStatus(row.status);
    status[state]++;
    const isDisabled = row.disabled === true || row.disabled === 1 || row.disabled === '1';
    if (isDisabled) status.disabled++;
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
    const validSamples: QualitySample[] = [];
    const byDay = new Map<string, QualitySample[]>();
    for (const raw of history.slice(-40)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as HistoryEntry;
      const at = healthTimestamp(item.t);
      if (at === null || at < cutoff || at > nowMs) continue;
      const day = BEIJING_DAY.format(at);
      const point = trend.get(day) || { checks: 0, alive: 0, dead: 0, skipped: 0, latencies: [] };
      point.checks++;
      const okValue = probeOutcome(item);
      if (okValue) point.alive++; else if (okValue === false) point.dead++; else point.skipped++;
      const ms = finiteNumber(item.ms);
      if (okValue && ms !== null && ms >= 0 && ms <= 120_000) point.latencies.push(ms);
      trend.set(day, point);
      if (okValue !== null) {
        const sample = { at, day, success: okValue, latency: okValue && ms !== null && ms >= 0 && ms <= 120_000 ? ms : null };
        validSamples.push(sample);
        const daily = byDay.get(day) ?? [];
        daily.push(sample);
        byDay.set(day, daily);
      }
    }
    const quality = scoreSamples(validSamples);
    if (quality.score !== null) {
      const id = str(row.id).slice(0, 128), name = str(row.name).slice(0, 128);
      for (const [day, daySamples] of byDay) {
        const daily = qualityByDay.get(day) || { scoreTotal: 0, scoredNodes: 0 };
        daily.scoreTotal += scoreSamples(daySamples).score ?? 0;
        daily.scoredNodes++;
        qualityByDay.set(day, daily);
      }
      validSamples.sort((left, right) => left.at - right.at);
      const half = Math.floor(validSamples.length / 2);
      const drift = half >= 2 ? (scoreSamples(validSamples.slice(-half)).score ?? 0) - (scoreSamples(validSamples.slice(0, half)).score ?? 0) : null;
      const failStreak = Math.max(0, Math.floor(finiteNumber(row.fail_streak) || 0));
      qualityNodes.push({ id, name, country, score: quality.score, confidence: quality.confidence,
        drift, samples: validSamples.length, action: isDisabled ? (isAutomaticIsolation(history) ? 'recovery_probe' : 'observe') : state === 'dead' && failStreak >= 3
          ? 'review_isolation' : drift !== null && drift <= -15 ? 'inspect_degradation' : 'observe' });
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
      const quality = qualityByDay.get(day) || { scoreTotal: 0, scoredNodes: 0 };
      const checked = value.alive + value.dead;
      trendList.push({ day, checks: value.checks, alive: value.alive, dead: value.dead, skipped: value.skipped,
        alive_pct: checked ? Math.round(value.alive * 1000 / checked) / 10 : null,
        avg_latency_ms: value.latencies.length ? Math.round(value.latencies.reduce((a, b) => a + b, 0) / value.latencies.length) : null,
        quality_score: quality.scoredNodes ? Math.round(quality.scoreTotal / quality.scoredNodes) : null,
        quality_nodes: quality.scoredNodes });
    }
  }
  const total = boundedRows.length;
  slow.sort((a, b) => b.latency_ms - a.latency_ms || a.name.localeCompare(b.name));
  qualityNodes.sort((a, b) => (a.drift ?? 0) - (b.drift ?? 0) || a.score - b.score || a.id.localeCompare(b.id));
  return {
    days: boundedDays, total, status, checked: status.alive + status.dead,
    alive_pct: status.alive + status.dead ? Math.round(status.alive * 1000 / (status.alive + status.dead)) / 10 : null,
    latency: { count: latency.length, avg_ms: latency.length ? Math.round(latency.reduce((a, b) => a + b, 0) / latency.length) : null,
      p50_ms: percentile(latency, 0.5), p95_ms: percentile(latency, 0.95), min_ms: latency.length ? Math.min(...latency) : null,
      max_ms: latency.length ? Math.max(...latency) : null },
    failure_reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })).slice(0, 20),
    countries: countryList, trend: trendList, quality_nodes: qualityNodes.slice(0, 20),
    slow_nodes: slow.slice(0, 10), generated_at: new Date(nowMs).toISOString(),
  };
}

function scoreSamples(samples: Array<{ success: boolean; latency: number | null }>) {
  const measured = samples.filter(sample => sample.success);
  if (!samples.length) return { score: null as number | null, confidence: 0 };
  const availability = measured.length * 100 / samples.length;
  const latencies = measured.map(sample => sample.latency).filter((value): value is number => value !== null);
  const p95 = percentile(latencies, 0.95);
  const latencyScore = p95 === null ? 50 : Math.max(0, 100 - Math.min(100, p95 / 50));
  const raw = Math.round(availability * 0.8 + latencyScore * 0.2);
  const confidence = Math.min(1, samples.length / 10);
  return { score: Math.round(50 + (raw - 50) * confidence), confidence: Math.round(confidence * 100) };
}

export type ProbeAggregateGroup = 'day' | 'country' | 'reason';

export function buildProbeAggregates(rows: AnalyticsRow[], days = 14, group: ProbeAggregateGroup = 'day', nowMs = Date.now()) {
  const boundedDays = [7, 14, 30].includes(days) ? days : 14;
  const cutoff = windowStart(nowMs, boundedDays);
  const groups = new Map<string, { probes: number; alive: number; dead: number; skipped: number; latencies: number[]; reasons: Map<string, number> }>();
  let scanned = 0, malformed = 0, outsideWindow = 0;
  for (const row of rows.slice(0, 5000)) {
    const parsed: unknown = Array.isArray(row.history) ? row.history : parseJSON<unknown>(row.history, null);
    if (!Array.isArray(parsed)) { malformed++; continue; }
    for (const raw of parsed.slice(-40)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { malformed++; continue; }
      const item = raw as HistoryEntry;
      const at = healthTimestamp(item.t);
      if (at === null || at > nowMs) { malformed++; continue; }
      if (at < cutoff) { outsideWindow++; continue; }
      const success = probeOutcome(item);
      const failed = success === false;
      const reason = success ? 'success' : failed ? safeReason(item.reason) : 'skipped';
      const key = group === 'day' ? BEIJING_DAY.format(at) : group === 'country' ? safeCountry(row.country) : reason;
      const value = groups.get(key) || { probes: 0, alive: 0, dead: 0, skipped: 0, latencies: [], reasons: new Map<string, number>() };
      value.probes++; scanned++;
      if (success) value.alive++; else if (failed) value.dead++; else value.skipped++;
      value.reasons.set(reason, (value.reasons.get(reason) || 0) + 1);
      const latency = finiteNumber(item.ms);
      if (success && latency !== null && latency >= 0 && latency <= 120_000) value.latencies.push(latency);
      groups.set(key, value);
    }
  }
  const buckets = [...groups.entries()].map(([key, value]) => ({ key, probes: value.probes, alive: value.alive,
    dead: value.dead, skipped: value.skipped, alive_pct: value.alive + value.dead
      ? Math.round(value.alive * 1000 / (value.alive + value.dead)) / 10 : null,
    avg_latency_ms: value.latencies.length ? Math.round(value.latencies.reduce((a, b) => a + b, 0) / value.latencies.length) : null,
    p95_latency_ms: percentile(value.latencies, 0.95), reasons: [...value.reasons.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([reason, count]) => ({ reason, count })) }))
    .sort((a, b) => group === 'day' ? a.key.localeCompare(b.key) : b.probes - a.probes || a.key.localeCompare(b.key)).slice(0, 100);
  return { days: boundedDays, group, scanned_nodes: Math.min(rows.length, 5000), scanned_probes: scanned,
    malformed_histories: malformed, older_samples_ignored: outsideWindow, buckets, generated_at: new Date(nowMs).toISOString() };
}

export async function healthAnalytics(env: Env, days: number) {
  const nowMs = Date.now();
  const load = async () => {
    const rows = (await env.DB.prepare(`SELECT id,name,country,status,latency_ms,fail_reason,last_check,history,disabled,fail_streak
      FROM nodes ORDER BY created,id LIMIT 5000`).all()).results as AnalyticsRow[];
    return buildHealthAnalytics(rows, days, nowMs);
  };
  const period = Math.min(30, Math.max(1, Math.floor(days)));
  return env.CLOUD ? env.CLOUD.memo(`health-analytics-${period}-${BEIJING_DAY.format(nowMs)}`, 300_000, load) : load();
}

export async function probeAnalytics(env: Env, days: number, group: ProbeAggregateGroup) {
  const nowMs = Date.now();
  const load = async () => {
    const rows = (await env.DB.prepare(`SELECT country,history FROM nodes ORDER BY created,id LIMIT 5000`).all()).results as AnalyticsRow[];
    return buildProbeAggregates(rows, days, group, nowMs);
  };
  return env.CLOUD ? env.CLOUD.memo(`probe-analytics-${days}-${group}-${BEIJING_DAY.format(nowMs)}`, 60_000, load) : load();
}

export const healthAnalyticsRoutes: Record<string, Handler> = {
  'GET /api/analytics/health': async (ctx: Context) => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    let invalidKey = false;
    ctx.url.searchParams.forEach((_value, key) => { if (key !== 'days') invalidKey = true; });
    const raw = ctx.url.searchParams.get('days') ?? '14';
    const dayValues = ctx.url.searchParams.getAll('days');
    if (invalidKey || dayValues.length > 1 || dayValues.length === 1 && !/^(7|14|30)$/.test(raw)) {
      return fail('趋势周期只能为 7、14 或 30 天');
    }
    return ok({ analytics: await healthAnalytics(ctx.env, Number(raw)) });
  },
  'GET /api/analytics/probes': async (ctx: Context) => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const rawDays = ctx.url.searchParams.get('days') ?? '14';
    const group = ctx.url.searchParams.get('group') ?? 'day';
    const allowed = new Set(['days', 'group']);
    let invalidKey = false;
    ctx.url.searchParams.forEach((_value, key) => { if (!allowed.delete(key)) invalidKey = true; });
    if (!/^(7|14|30)$/.test(rawDays) || !['day', 'country', 'reason'].includes(group) || invalidKey) return fail('探测聚合筛选无效');
    return ok({ probes: await probeAnalytics(ctx.env, Number(rawDays), group as ProbeAggregateGroup) });
  },
};
