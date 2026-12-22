import type { Env } from './types';
import { PublicError } from './util';

type TrendRow = { id: string; history: unknown; history_oversized?: number };
type Sample = { at: number; ok: boolean; latency: number | null };
type Options = { days: number; fromAt: number | null; throughAt: number | null; limit: number; ids: string[]; after: string;
  country: string | null; group: string | null; disabled: boolean | null };
export type HealthPrediction = {
  state: 'unknown' | 'stable' | 'improving' | 'declining';
  confidence: 'none' | 'low' | 'medium' | 'high';
  horizonHours: 24;
  evidenceSpanHours: number | null;
  largestEvidenceGapHours: number | null;
  latestEvidenceAgeHours: number | null;
  projectedSuccessRatePercent: number | null;
  basis: 'insufficient_samples' | 'insufficient_time_span' | 'stale_evidence' | 'damped_recent_trend';
};
const DAY_MS = 86_400_000;
const MIN_SAMPLES = 3;
const PREDICTION_MIN_SPAN_MS = 60 * 60_000;
const PREDICTION_MAX_AGE_MS = DAY_MS;
const SKIPPED_REASONS = new Set(['udp_unsupported', 'platform_restricted']);

function options(url: URL, nowMs: number): Options {
  const allowed = new Set(['days', 'from', 'through', 'limit', 'ids', 'after', 'country', 'group', 'disabled']);
  url.searchParams.forEach((value, key) => {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) throw new PublicError('健康趋势查询参数无效');
  });
  const days = url.searchParams.get('days') ?? '7';
  const fromText = url.searchParams.get('from');
  const throughText = url.searchParams.get('through');
  const limit = url.searchParams.get('limit') ?? '50';
  const fromAt = fromText === null ? null : parseUtcDate(fromText);
  const throughAt = throughText === null ? null : parseUtcDate(throughText);
  const exactWindow = fromText !== null || throughText !== null;
  const rangeDays = fromAt !== null && throughAt !== null ? (throughAt - fromAt) / DAY_MS + 1 : 0;
  if (exactWindow && (fromAt === null || throughAt === null || url.searchParams.has('days') || fromAt > throughAt ||
      rangeDays > 30 || throughAt > Math.floor(nowMs / DAY_MS) * DAY_MS) ||
      !exactWindow && !['1', '7', '14', '30'].includes(days) || !/^(?:[1-9]|[1-9]\d|100)$/.test(limit)) {
    throw new PublicError('健康趋势范围无效');
  }
  const ids = url.searchParams.has('ids') ? url.searchParams.get('ids')!.split(',') : [];
  const after = url.searchParams.get('after') ?? '';
  const country = url.searchParams.get('country');
  const group = url.searchParams.get('group');
  const disabledText = url.searchParams.get('disabled');
  const disabled = disabledText === null ? null : disabledText === 'true' ? true : disabledText === 'false' ? false : undefined;
  if (ids.length > 100 || ids.some(value => !/^[\w-]{1,128}$/.test(value)) || new Set(ids).size !== ids.length ||
      (url.searchParams.has('after') && !/^[\w-]{1,128}$/.test(after)) || (ids.length && (after || url.searchParams.has('limit'))) ||
      country !== null && !/^(?:[A-Z]{2}|OTHER)$/.test(country) ||
      group !== null && (group.length > 40 || group.trim() !== group || /[\u0000-\u001f\u007f]/.test(group)) ||
      disabled === undefined) {
    throw new PublicError('健康趋势节点选择无效');
  }
  return { days: exactWindow ? rangeDays : Number(days), fromAt, throughAt, limit: Number(limit), ids: ids.sort(), after,
    country, group, disabled };
}

function parseUtcDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const at = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isSafeInteger(at) && new Date(at).toISOString().slice(0, 10) === value ? at : null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64 ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:[zZ]|[+-]\d{2}:\d{2})?$/.test(value)) return null;
  const normalized = value.replace(' ', 'T');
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
  const at = Date.parse(normalized + (/(?:z|[+-]\d{2}:\d{2})$/i.test(normalized) ? '' : '+08:00'));
  return Number.isFinite(at) ? at : null;
}

function measured(history: unknown, cutoff: number, through: number, now: number) {
  let values: unknown = history;
  if (typeof history === 'string') {
    try { values = history.length <= 65_536 ? JSON.parse(history) : []; }
    catch { values = []; }
  }
  const samples: Sample[] = [];
  let skipped = 0, invalid = 0;
  for (const value of Array.isArray(values) ? values.slice(-40) : []) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { invalid++; continue; }
    const item = value as Record<string, unknown>;
    const at = timestamp(item.t);
    if (at === null || at > now) { invalid++; continue; }
    if (at < cutoff || at > through) continue;
    if (SKIPPED_REASONS.has(String(item.reason))) { skipped++; continue; }
    if (![0, 1, true, false].includes(item.ok as number)) { invalid++; continue; }
    const latency = typeof item.ms === 'number' && Number.isFinite(item.ms) && item.ms >= 0 && item.ms <= 120_000 ? item.ms : null;
    samples.push({ at, ok: item.ok === 1 || item.ok === true, latency });
  }
  return { samples: samples.sort((first, second) => first.at - second.at), skipped, invalid };
}

function rate(samples: Sample[]): number | null {
  return samples.length ? Math.round(samples.filter(sample => sample.ok).length * 1000 / samples.length) / 10 : null;
}

function stats(samples: Sample[]) {
  const successes = samples.filter(sample => sample.ok);
  const latencies = successes.flatMap(sample => sample.latency === null ? [] : [sample.latency]).sort((first, second) => first - second);
  return { samples: samples.length, successes: successes.length, failures: samples.length - successes.length,
    successRatePercent: rate(samples), medianLatencyMs: latencies.length ? Math.round(latencies[Math.floor((latencies.length - 1) / 2)]) : null };
}

export function predictNodeHealth(samples: Sample[], trendDelta: number | null, nowMs = Date.now()): HealthPrediction {
  const timestamps = samples.map(sample => sample.at).filter(Number.isFinite).sort((first, second) => first - second);
  const latestAt = timestamps.length ? Math.max(...timestamps) : null;
  const earliestAt = timestamps.length ? Math.min(...timestamps) : null;
  const evidenceSpanHours = earliestAt !== null && latestAt !== null
    ? Math.round((latestAt - earliestAt) / 3_600_000 * 10) / 10 : null;
  const largestEvidenceGapHours = timestamps.length > 1
    ? Math.round(Math.max(...timestamps.slice(1).map((at, index) => at - timestamps[index])) / 3_600_000 * 10) / 10 : null;
  const latestEvidenceAgeHours = latestAt !== null
    ? Math.max(0, Math.round((nowMs - latestAt) / 3_600_000 * 10) / 10) : null;
  if (latestAt !== null && nowMs - latestAt > PREDICTION_MAX_AGE_MS) {
    return { state: 'unknown', confidence: 'none', horizonHours: 24,
      evidenceSpanHours, largestEvidenceGapHours, latestEvidenceAgeHours, projectedSuccessRatePercent: null, basis: 'stale_evidence' };
  }
  if (samples.length >= MIN_SAMPLES * 2 && earliestAt !== null && latestAt !== null && latestAt - earliestAt < PREDICTION_MIN_SPAN_MS) {
    return { state: 'unknown', confidence: 'none', horizonHours: 24,
      evidenceSpanHours, largestEvidenceGapHours, latestEvidenceAgeHours, projectedSuccessRatePercent: null, basis: 'insufficient_time_span' };
  }
  if (samples.length < MIN_SAMPLES * 2 || trendDelta === null) {
    return { state: 'unknown', confidence: 'none', horizonHours: 24,
      evidenceSpanHours, largestEvidenceGapHours, latestEvidenceAgeHours, projectedSuccessRatePercent: null, basis: 'insufficient_samples' };
  }
  const recent = rate(samples.slice(Math.floor(samples.length / 2)))!;
  const dampedDelta = Math.max(-15, Math.min(15, trendDelta * 0.25));
  const projectedSuccessRatePercent = Math.max(0, Math.min(100, Math.round(recent + dampedDelta)));
  const state = trendDelta >= 10 ? 'improving' : trendDelta <= -10 ? 'declining' : 'stable';
  const confidence = samples.length >= 20 ? 'high' : samples.length >= 10 ? 'medium' : 'low';
  return { state, confidence, horizonHours: 24, evidenceSpanHours, largestEvidenceGapHours, latestEvidenceAgeHours,
    projectedSuccessRatePercent, basis: 'damped_recent_trend' };
}

export function buildHealthTrends(rows: TrendRow[], days = 7, nowMs = Date.now(), range?: { fromAt: number; throughAt: number }) {
  const boundedDays = [1, 7, 14, 30].includes(days) ? days : 7;
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const cutoff = range?.fromAt ?? dayStart - (boundedDays - 1) * DAY_MS;
  const windowThrough = range?.throughAt === undefined ? nowMs : range.throughAt + DAY_MS - 1;
  const windowDays = range ? Math.floor((range.throughAt - range.fromAt) / DAY_MS) + 1 : boundedDays;
  const buckets = Array.from({ length: windowDays }, (_, index) => ({ day: new Date(cutoff + index * DAY_MS).toISOString().slice(0, 10), samples: [] as Sample[] }));
  const allSamples: Sample[] = [];
  let skippedTotal = 0, invalidTotal = 0, oversizedTotal = 0;
  const nodes = rows.slice(0, 100).map(row => {
    const { samples, skipped, invalid } = measured(row.history, cutoff, windowThrough, nowMs);
    allSamples.push(...samples); skippedTotal += skipped; invalidTotal += invalid;
    if (row.history_oversized === 1) oversizedTotal++;
    for (const sample of samples) buckets[Math.floor((sample.at - cutoff) / DAY_MS)]?.samples.push(sample);
    const midpoint = Math.floor(samples.length / 2);
    const before = samples.slice(0, midpoint), after = samples.slice(midpoint);
    const delta = before.length >= MIN_SAMPLES && after.length >= MIN_SAMPLES ? Math.round((rate(after)! - rate(before)!) * 10) / 10 : null;
    return { id: row.id, ...stats(samples), score: samples.length >= MIN_SAMPLES ? Math.round(rate(samples)!) : null,
      coverage: { state: samples.length >= MIN_SAMPLES ? 'measured' : 'insufficient', retainedSamples: samples.length,
        skippedSamples: skipped, invalidSamples: invalid, historyOversized: row.history_oversized === 1,
        firstMeasuredAt: samples.length ? new Date(samples[0].at).toISOString() : null,
        lastMeasuredAt: samples.length ? new Date(samples[samples.length - 1].at).toISOString() : null },
      trend: { direction: delta === null ? 'insufficient' : delta >= 10 ? 'improving' : delta <= -10 ? 'declining' : 'stable', deltaPercentagePoints: delta },
      prediction: predictNodeHealth(samples, delta, nowMs) };
  });
  return { version: 1, scope: 'selected_nodes_retained_tcp_observations', generatedAt: new Date(nowMs).toISOString(),
    window: { days: windowDays, from: new Date(cutoff).toISOString(), through: new Date(windowThrough).toISOString(), timezone: 'UTC' },
    scoring: { method: 'retained_tcp_success_percentage', minimumSamples: MIN_SAMPLES, trendMinimumSamples: MIN_SAMPLES * 2, trendThresholdPercentagePoints: 10,
      prediction: { method: 'damped_recent_trend', horizonHours: 24, minimumSamples: MIN_SAMPLES * 2, maxDeltaPercentagePoints: 15,
        maxEvidenceAgeHours: 24, confidence: 'sample-count only; freshness is a separate hard eligibility gate', reportOnly: true } },
    nodes, summary: { nodeCount: nodes.length, ...stats(allSamples), skippedSamples: skippedTotal, invalidSamples: invalidTotal, oversizedHistories: oversizedTotal },
    buckets: buckets.map(bucket => ({ day: bucket.day, ...stats(bucket.samples) })) };
}

export async function healthTrends(env: Env, url: URL, nowMs = Date.now()) {
  const selected = options(url, nowMs);
  const load = async () => {
    const projection = "SELECT id,CASE WHEN length(history)<=65536 THEN history ELSE '[]' END AS history,CASE WHEN length(history)>65536 THEN 1 ELSE 0 END AS history_oversized FROM nodes";
    const predicates: string[] = [], bindings: unknown[] = [];
    if (selected.ids.length) { predicates.push('id IN(SELECT value FROM json_each(?))'); bindings.push(JSON.stringify(selected.ids)); }
    else { predicates.push('id>?'); bindings.push(selected.after); }
    if (selected.country !== null) { predicates.push('country=?'); bindings.push(selected.country); }
    if (selected.group !== null) { predicates.push('node_group=?'); bindings.push(selected.group); }
    if (selected.disabled !== null) { predicates.push('disabled=?'); bindings.push(selected.disabled ? 1 : 0); }
    const limit = selected.ids.length ? 100 : selected.limit + 1;
    const query = env.DB.prepare(`${projection} WHERE ${predicates.join(' AND ')} ORDER BY id LIMIT ?`).bind(...bindings, limit);
    const rows = (await query.all<TrendRow>()).results;
    const hasMore = !selected.ids.length && rows.length > selected.limit;
    const page = hasMore ? rows.slice(0, selected.limit) : rows;
    const range = selected.fromAt !== null && selected.throughAt !== null
      ? { fromAt: selected.fromAt, throughAt: selected.throughAt } : undefined;
    return { ...buildHealthTrends(page, selected.days, nowMs, range), nextCursor: hasMore ? page[page.length - 1].id : null,
      limits: { maxNodes: 100, maxRetainedSamplesPerNode: 40, maxBuckets: 30, maxHistoryCharacters: 65_536, cacheTtlSeconds: env.CLOUD ? 60 : 0 } };
  };
  return env.CLOUD ? env.CLOUD.memo('health-trends:' + JSON.stringify(selected) + ':' + Math.floor(nowMs / DAY_MS), 60_000, load) : load();
}
