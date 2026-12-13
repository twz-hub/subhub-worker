import type { Env } from './types';
import { PublicError } from './util';

const DAY_MS = 86_400_000;
const MAX_HISTORY_CHARACTERS = 65_536;
type HistoryRow = { id: string; history: unknown; history_oversized?: number };
type ReplaySample = { at: string; status: 'measured' | 'skipped'; ok: boolean | null; latencyMs: number | null };

function sampleTime(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64 ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:[zZ]|[+-]\d{2}:\d{2})?$/.test(value)) return null;
  if (Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) return null;
  const date = value.slice(0, 10);
  const midnight = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) return null;
  const normalized = value.replace(' ', 'T');
  const result = Date.parse(normalized + (/(?:z|[+-]\d{2}:\d{2})$/i.test(normalized) ? '' : '+08:00'));
  return Number.isFinite(result) ? result : null;
}

function selection(url: URL, nowMs: number) {
  const allowed = new Set(['days', 'limit', 'ids', 'after', 'at']);
  url.searchParams.forEach((_value, key) => {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) throw new PublicError('历史回放查询参数无效');
  });
  const daysText = url.searchParams.get('days') ?? '7';
  const limitText = url.searchParams.get('limit') ?? '50';
  if (!['1', '7', '14', '30'].includes(daysText) || !/^(?:[1-9]|[1-9]\d|100)$/.test(limitText)) throw new PublicError('历史回放范围无效');
  const ids = url.searchParams.has('ids') ? url.searchParams.get('ids')!.split(',') : [];
  const after = url.searchParams.get('after') ?? '';
  if (ids.length > 100 || ids.some(value => !/^[\w-]{1,128}$/.test(value)) || new Set(ids).size !== ids.length ||
      url.searchParams.has('after') && !/^[\w-]{1,128}$/.test(after) ||
      ids.length > 0 && (url.searchParams.has('after') || url.searchParams.has('limit'))) throw new PublicError('历史回放节点选择无效');
  const days = Number(daysText), cutoff = Math.floor(nowMs / DAY_MS) * DAY_MS - (days - 1) * DAY_MS;
  const atText = url.searchParams.get('at');
  const at = atText === null ? nowMs : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(atText) ? sampleTime(atText) : null;
  if (at === null || at < cutoff || at > nowMs) throw new PublicError('历史回放时间点无效');
  return { days, cutoff, at, ids: ids.sort(), after, limit: Number(limitText) };
}

export function buildNodeHistoryReplay(rows: HistoryRow[], cutoff: number, at: number, nowMs: number) {
  return rows.slice(0, 100).map(row => {
    let history: unknown = row.history;
    if (typeof history === 'string') {
      try { history = history.length <= MAX_HISTORY_CHARACTERS ? JSON.parse(history) : []; } catch { history = []; }
    }
    const samples: ReplaySample[] = [];
    let invalidSamples = 0;
    for (const value of Array.isArray(history) ? history.slice(-40) : []) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { invalidSamples++; continue; }
      const raw = value as Record<string, unknown>, timestamp = sampleTime(raw.t);
      const skipped = raw.reason === 'udp_unsupported' || raw.reason === 'platform_restricted';
      if (timestamp === null || timestamp > nowMs || !skipped && ![0, 1, true, false].includes(raw.ok as number)) { invalidSamples++; continue; }
      if (timestamp < cutoff || timestamp > at) continue;
      const latency = typeof raw.ms === 'number' && Number.isFinite(raw.ms) && raw.ms >= 0 && raw.ms <= 120_000 ? raw.ms : null;
      samples.push({ at: new Date(timestamp).toISOString(), status: skipped ? 'skipped' : 'measured',
        ok: skipped ? null : raw.ok === true || raw.ok === 1, latencyMs: skipped ? null : latency });
    }
    samples.sort((left, right) => left.at.localeCompare(right.at));
    return { id: row.id, samples, stateAt: samples.length ? { ...samples[samples.length - 1] } : null,
      coverage: { retainedSamples: samples.length, invalidSamples, historyOversized: row.history_oversized === 1,
        state: samples.length ? 'observed' : 'unknown' } };
  });
}

export async function nodeHistoryReplay(env: Env, url: URL, nowMs = Date.now()) {
  const selected = selection(url, nowMs);
  const projection = "SELECT id,CASE WHEN length(history)<=65536 THEN history ELSE '[]' END AS history,CASE WHEN length(history)>65536 THEN 1 ELSE 0 END AS history_oversized FROM nodes";
  const query = selected.ids.length
    ? env.DB.prepare(projection + ' WHERE id IN(SELECT value FROM json_each(?)) ORDER BY id LIMIT 100').bind(JSON.stringify(selected.ids))
    : env.DB.prepare(projection + ' WHERE id>? ORDER BY id LIMIT ?').bind(selected.after, selected.limit + 1);
  const rows = (await query.all<HistoryRow>()).results;
  const hasMore = !selected.ids.length && rows.length > selected.limit;
  const page = hasMore ? rows.slice(0, selected.limit) : rows;
  return { version: 1, scope: 'selected_nodes_retained_tcp_history_replay', generatedAt: new Date(nowMs).toISOString(),
    window: { days: selected.days, from: new Date(selected.cutoff).toISOString(), through: new Date(selected.at).toISOString(), timezone: 'UTC' },
    at: new Date(selected.at).toISOString(), nodes: buildNodeHistoryReplay(page, selected.cutoff, selected.at, nowMs),
    nextCursor: hasMore ? page[page.length - 1].id : null,
    limits: { maxNodes: 100, maxRetainedSamplesPerNode: 40, maxDays: 30, maxHistoryCharacters: MAX_HISTORY_CHARACTERS } };
}
