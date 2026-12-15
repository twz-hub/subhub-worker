import { DAY_MS, utcDay } from './free-policy';
import { compareRedriveRates, SOURCE_REDRIVE_MIN_SAMPLES } from './sync-observations';
import { PublicError, textEncoder } from './util';

export interface RedriveResultBatch {
  at: number;
  success: boolean;
  results: { sourceId: string; globalAdaptive?: boolean; sourceAdaptive?: boolean }[];
}

type Counts = [baseline: number, baselineOk: number, adaptive: number, adaptiveOk: number, unclassified: number, unclassifiedOk: number];
interface RedriveDay {
  day: string;
  total: Counts;
  sources: Record<string, Counts> | null;
}
export interface RedriveHistory { version: 1; days: RedriveDay[] }

const HISTORY_DAYS = 30;
const MAX_HISTORY_BYTES = 96 * 1024;
const sourceIdPattern = /^[\w-]{1,128}$/;
const emptyCounts = (): Counts => [0, 0, 0, 0, 0, 0];
const validCounts = (value: unknown): value is Counts => Array.isArray(value) && value.length === 6 &&
  value.every(count => Number.isSafeInteger(count) && count >= 0 && count <= 1_000_000) &&
  value[1] <= value[0] && value[3] <= value[2] && value[5] <= value[4];

function validDay(day: unknown, nowMs: number): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const timestamp = Date.parse(day + 'T00:00:00Z');
  return timestamp <= nowMs && timestamp > nowMs - HISTORY_DAYS * DAY_MS && utcDay(timestamp) === day;
}

function boundHistory(state: RedriveHistory) {
  let bytes = textEncoder.encode(JSON.stringify(state)).length;
  for (const row of state.days) {
    if (bytes <= MAX_HISTORY_BYTES) break;
    if (!row.sources) continue;
    bytes -= textEncoder.encode(JSON.stringify(row.sources)).length - 'null'.length;
    row.sources = null;
  }
  return state;
}

function normalizeSources(input: unknown, total: Counts) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const sources: Record<string, Counts> = Object.create(null);
  let samples = 0, successes = 0;
  for (const [id, counts] of Object.entries(input)) {
    if (!sourceIdPattern.test(id) || !validCounts(counts)) return null;
    sources[id] = [...counts];
    samples += counts[0] + counts[2] + counts[4];
    successes += counts[1] + counts[3] + counts[5];
  }
  return samples === total[0] + total[2] + total[4] && successes === total[1] + total[3] + total[5] ? sources : null;
}

export function normalizeRedriveHistory(input: unknown, nowMs = Date.now()): RedriveHistory {
  const raw = input as Partial<RedriveHistory> | undefined;
  const days = new Map<string, RedriveDay>();
  if (raw?.version === 1 && Array.isArray(raw.days)) for (const row of raw.days.slice(-HISTORY_DAYS)) {
    if (!validDay(row?.day, nowMs) || !validCounts(row.total)) continue;
    days.set(row.day, { day: row.day, total: [...row.total], sources: normalizeSources(row.sources, row.total) });
  }
  return boundHistory({ version: 1, days: [...days.values()].sort((left, right) => left.day.localeCompare(right.day)) });
}

export function pruneRedriveHistory(state: RedriveHistory, nowMs = Date.now()) {
  if (!state.days.length || validDay(state.days[0].day, nowMs) && validDay(state.days.at(-1)!.day, nowMs)) return state;
  return { ...state, days: state.days.filter(row => validDay(row.day, nowMs)) };
}

function addResult(counts: Counts, adaptive: boolean | undefined, success: boolean) {
  const index = adaptive === undefined ? 4 : adaptive ? 2 : 0;
  counts[index]++;
  if (success) counts[index + 1]++;
}

export function recordRedriveBatch(history: RedriveHistory, batch: RedriveResultBatch) {
  const days = pruneRedriveHistory(history, batch.at).days.slice();
  const day = utcDay(batch.at);
  const previous = days.at(-1)?.day === day ? days.pop() : undefined;
  const latest: RedriveDay = previous ? { day, total: [...previous.total], sources: normalizeSources(previous.sources, previous.total) } :
    { day, total: emptyCounts(), sources: Object.create(null) };
  for (const result of batch.results) {
    addResult(latest.total, result.globalAdaptive, batch.success);
    if (!sourceIdPattern.test(result.sourceId)) latest.sources = null;
    if (latest.sources) addResult(latest.sources[result.sourceId] ??= emptyCounts(), result.sourceAdaptive, batch.success);
  }
  days.push(latest);
  return boundHistory({ version: 1, days: days.map(row => ({ ...row })) });
}

function rate(samples: number, successes: number) {
  return { samples, successes, successRate: samples ? successes / samples : null };
}

function describe(counts: Counts) {
  const before = rate(counts[0], counts[1]), after = rate(counts[2], counts[3]);
  const unclassified = rate(counts[4], counts[5]);
  return { ...rate(before.samples + after.samples + unclassified.samples, before.successes + after.successes + unclassified.successes),
    before, after, unclassified, ...compareRedriveRates(before, after) };
}

export function redriveReport(history: RedriveHistory, params: URLSearchParams, nowMs = Date.now()) {
  const invalid = () => new PublicError('重投预算报告周期或来源无效');
  const allowed = new Set(['days', 'through', 'sourceId']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw invalid(); });
  const requested = params.get('days') ?? '7';
  const through = params.get('through') ?? utcDay(nowMs);
  const sourceId = params.get('sourceId');
  if (!/^(?:[1-9]|1[0-5])$/.test(requested) || !validDay(through, nowMs) ||
      sourceId !== null && !sourceIdPattern.test(sourceId)) throw invalid();
  const days = Number(requested);
  const end = Date.parse(through + 'T00:00:00Z');
  if (end - (2 * days - 1) * DAY_MS <= nowMs - HISTORY_DAYS * DAY_MS) throw invalid();
  const byDay = new Map(history.days.map(row => [row.day, row]));
  const period = (lastDay: number) => {
    const counts = emptyCounts();
    const missingSourceDays: string[] = [];
    const series = Array.from({ length: days }, (_, index) => {
      const day = utcDay(lastDay - (days - 1 - index) * DAY_MS);
      const row = byDay.get(day);
      if (sourceId !== null && row?.sources === null) {
        missingSourceDays.push(day);
        return { day, result: null };
      }
      const values = (sourceId === null ? row?.total : row?.sources?.[sourceId]) ?? emptyCounts();
      values.forEach((value, position) => { counts[position] += value; });
      return { day, result: describe(values) };
    });
    return { from: series[0].day, through: series.at(-1)!.day, includesToday: lastDay + DAY_MS > nowMs,
      missingSourceDays, totals: missingSourceDays.length ? null : describe(counts), series };
  };
  const current = period(end), previous = period(end - days * DAY_MS);
  const trend = previous.totals && current.totals ? {
    overall: compareRedriveRates(previous.totals, current.totals),
    adaptive: compareRedriveRates(previous.totals.after, current.totals.after),
  } : null;
  return { version: 1, generatedAt: nowMs, sourceId, days, minimumSamples: SOURCE_REDRIVE_MIN_SAMPLES, current, previous, trend };
}
