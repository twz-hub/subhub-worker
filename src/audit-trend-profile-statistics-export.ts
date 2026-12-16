import { PublicError } from './util';

export type AuditTrendProfileStatisticsFormat = 'json' | 'ndjson' | 'csv';

type StatisticsRecord = Record<string, unknown> & {
  id: string;
  name: string;
  dailyTrend: Record<string, unknown> & { series: Array<Record<string, unknown>> };
};

type StatisticsReport = Record<string, unknown> & {
  statistics: StatisticsRecord[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function validReport(input: unknown): input is StatisticsReport {
  if (!isRecord(input) || input.scope !== 'retained_audit_trend_profile_statistics' ||
      !Array.isArray(input.statistics) || input.statistics.length > 32) return false;
  const seen = new Set<string>();
  return input.statistics.every(profile => {
    if (!isRecord(profile) || typeof profile.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(profile.id) ||
        seen.has(profile.id) || typeof profile.name !== 'string' || !isRecord(profile.dailyTrend) ||
        !Array.isArray(profile.dailyTrend.series) || profile.dailyTrend.series.length > 30) return false;
    seen.add(profile.id);
    return profile.dailyTrend.series.every(row => isRecord(row) && typeof row.period === 'string' &&
      typeof row.partial === 'boolean' && Number.isSafeInteger(row.total) && Number(row.total) >= 0 &&
      isRecord(row.byOutcome) && Array.isArray(row.byStatus) && Array.isArray(row.byAction));
  });
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = typeof value === 'string' && /^[\u0000-\u0020\uFEFF]*[=+@-]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function auditTrendProfileStatisticsDownload(input: unknown, format: AuditTrendProfileStatisticsFormat) {
  if (!validReport(input) || !['json', 'ndjson', 'csv'].includes(format)) {
    throw new PublicError('审计趋势档案统计导出内容无效');
  }
  const base = 'subhub-audit-trend-profile-statistics';
  if (format === 'json') return { format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(input) };

  if (format === 'ndjson') {
    const { statistics, ...metadata } = input;
    const lines = [JSON.stringify({ type: 'metadata', ...metadata })];
    for (const profile of statistics) {
      const { dailyTrend, ...profileMetadata } = profile;
      const { series, ...trendMetadata } = dailyTrend;
      lines.push(JSON.stringify({ type: 'profile', ...profileMetadata, dailyTrend: trendMetadata }));
      for (const row of series) lines.push(JSON.stringify({ type: 'daily', profileId: profile.id, ...row }));
    }
    return { format, filename: `${base}.ndjson`, contentType: 'application/x-ndjson; charset=utf-8',
      text: lines.join('\n') + '\n' };
  }

  const columns = ['record_type', 'generated_at', 'scope', 'state_revision', 'audit_retained_entries', 'degraded', 'filters',
    'profile_id', 'profile_name', 'profile_revision', 'matching_entries', 'partial', 'window', 'daily_window', 'by_outcome',
    'by_status', 'last_match', 'coverage', 'trend_evaluation', 'period', 'period_from', 'period_through', 'total',
    'daily_outcome', 'daily_status', 'daily_action', 'daily_partial', 'daily_coverage'];
  const row = (record: Record<string, unknown>) => `${columns.map(column => csvCell(record[column])).join(',')}\r\n`;
  const header = `${columns.map(csvCell).join(',')}\r\n`;
  const text = '\uFEFF' + header + row({ record_type: 'metadata', generated_at: input.generatedAt, scope: input.scope,
    state_revision: input.stateRevision, audit_retained_entries: input.auditRetainedEntries, degraded: input.degraded,
    filters: input.filters }) + input.statistics.flatMap(profile => [
    row({ record_type: 'profile', profile_id: profile.id, profile_name: profile.name, profile_revision: profile.revision,
      matching_entries: profile.matchingEntries, partial: profile.partial, window: profile.window,
      daily_window: profile.dailyTrend.window, by_outcome: profile.byOutcome, by_status: profile.byStatus,
      last_match: profile.lastMatch, coverage: profile.coverage, trend_evaluation: profile.trendEvaluation }),
    ...profile.dailyTrend.series.map(daily => row({ record_type: 'daily', profile_id: profile.id,
      profile_name: profile.name, period: daily.period, period_from: daily.from, period_through: daily.through,
      total: daily.total, daily_outcome: daily.byOutcome, daily_status: daily.byStatus,
      daily_action: daily.byAction, daily_partial: daily.partial, daily_coverage: profile.dailyTrend.coverage })),
  ]).join('');
  return { format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text };
}
