import { isAuditedAction, normalizeAuditLog } from './audit-log';
import { PublicError } from './util';

export function auditExport(input: unknown, url: URL, nowMs = Date.now()) {
  url.searchParams.forEach((_value, key) => {
    if (!['format', 'since', 'action', 'outcome'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new PublicError('审计导出参数无效');
  });
  const format = url.searchParams.get('format') || 'json';
  const since = url.searchParams.get('since');
  const action = url.searchParams.get('action'), outcome = url.searchParams.get('outcome');
  if (!['json', 'ndjson'].includes(format) || since !== null &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(since) || !Number.isFinite(Date.parse(since)) ||
      new Date(since).toISOString() !== since || Date.parse(since) > nowMs) ||
      action !== null && !isAuditedAction(action) || outcome !== null && !['success', 'rejected', 'failed'].includes(outcome)) {
    throw new PublicError('审计导出参数无效');
  }
  const state = normalizeAuditLog(input, nowMs);
  const entries = state.entries.filter(entry => (since === null || Date.parse(entry.at) >= Date.parse(since)) &&
    (action === null || entry.action === action) && (outcome === null || entry.outcome === outcome));
  let longestFailureRun: { count: number; from: string; through: string } | null = null;
  let currentFailureRun: { count: number; from: string; through: string } | null = null;
  for (const entry of entries) {
    if (entry.outcome !== 'failed') {
      currentFailureRun = null;
      continue;
    }
    if (currentFailureRun === null) currentFailureRun = { count: 1, from: entry.at, through: entry.at };
    else {
      currentFailureRun.count++;
      currentFailureRun.through = entry.at;
    }
    if (longestFailureRun === null || currentFailureRun.count > longestFailureRun.count) {
      longestFailureRun = { ...currentFailureRun };
    }
  }
  const byAction = new Map<string, number>();
  const byStatus = new Map<number, number>();
  const byOutcome = { success: 0, rejected: 0, failed: 0 };
  const byUtcDay = new Map<string, { count: number; byOutcome: { success: number; rejected: number; failed: number } }>();
  for (const entry of entries) {
    byAction.set(entry.action, (byAction.get(entry.action) || 0) + 1);
    byStatus.set(entry.status, (byStatus.get(entry.status) || 0) + 1);
    byOutcome[entry.outcome]++;
    const day = entry.at.slice(0, 10);
    const daily = byUtcDay.get(day) || { count: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } };
    daily.count++;
    daily.byOutcome[entry.outcome]++;
    byUtcDay.set(day, daily);
  }
  const summary = {
    byAction: [...byAction.entries()].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
      .map(([action, count]) => ({ action, count })),
    byStatus: [...byStatus.entries()].sort(([first], [second]) => first - second)
      .map(([status, count]) => ({ status, count })),
    byOutcome,
    byUtcDay: [...byUtcDay.entries()].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
      .map(([day, totals]) => ({ day, ...totals })),
    longestFailureRun,
  };
  const timestamps = entries.map(entry => entry.at).sort();
  const timeRange = { from: timestamps[0] ?? null, through: timestamps.at(-1) ?? null };
  const ageDistribution = { underOneHour: 0, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 };
  for (const entry of entries) {
    const ageMs = nowMs - Date.parse(entry.at);
    if (ageMs < 3_600_000) ageDistribution.underOneHour++;
    else if (ageMs < 24 * 3_600_000) ageDistribution.oneToTwentyFourHours++;
    else ageDistribution.atLeastTwentyFourHours++;
  }
  const entryAges = entries.map(entry => nowMs - Date.parse(entry.at)).sort((first, second) => first - second);
  const middleAge = Math.floor(entryAges.length / 2);
  const medianAgeMs = entryAges.length
    ? entryAges.length % 2 ? entryAges[middleAge] : Math.round((entryAges[middleAge - 1] + entryAges[middleAge]) / 2)
    : null;
  const p90AgeMs = entryAges.length ? entryAges[Math.ceil(entryAges.length * 0.9) - 1] : null;
  let largestGapMs: number | null = null;
  if (timestamps.length > 1) {
    largestGapMs = 0;
    for (let index = 1; index < timestamps.length; index++) {
      largestGapMs = Math.max(largestGapMs, Date.parse(timestamps[index]) - Date.parse(timestamps[index - 1]));
    }
  }
  const metadata = { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'retained_admin_operations',
    maxEntries: 200, retentionDays: 7, count: entries.length, completeHistory: false,
    timeRange,
    timeRangeAgeMs: { oldest: timeRange.from === null ? null : nowMs - Date.parse(timeRange.from),
      newest: timeRange.through === null ? null : nowMs - Date.parse(timeRange.through) },
    largestGapMs,
    ageDistribution,
    medianAgeMs,
    p90AgeMs,
    filters: { since, action, outcome }, summary };
  return { format, text: format === 'json' ? JSON.stringify({ ...metadata, entries }) :
    [JSON.stringify({ type: 'metadata', ...metadata }), ...entries.map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n',
    contentType: format === 'json' ? 'application/json' : 'application/x-ndjson' };
}
