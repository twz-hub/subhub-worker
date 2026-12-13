import { selectAuditEntries, summarizeAuditEntries } from './audit-log';
import { PublicError } from './util';

export function auditExport(input: unknown, url: URL, nowMs = Date.now()) {
  const format = url.searchParams.get('format') || 'json';
  if (!['json', 'ndjson'].includes(format)) throw new PublicError('审计导出参数无效');
  const { entries, filters } = selectAuditEntries(input, url, nowMs, 'export');
  const summary = summarizeAuditEntries(entries);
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
    filters, summary };
  return { format, text: format === 'json' ? JSON.stringify({ ...metadata, entries }) :
    [JSON.stringify({ type: 'metadata', ...metadata }), ...entries.map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n',
    contentType: format === 'json' ? 'application/json' : 'application/x-ndjson' };
}
