import { PublicError } from './util';

export type AuditTrendProfileStatisticsFormat = 'json' | 'ndjson' | 'csv';
export type AuditTrendProfileStatisticsView = 'full' | 'summary' | 'daily';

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

function statisticsManifest(input: StatisticsReport, view: AuditTrendProfileStatisticsView) {
  const dailyRows = view === 'summary' ? 0 : input.statistics.reduce((total, profile) => total + profile.dailyTrend.series.length, 0);
  return { schemaVersion: 1, view, profileCount: input.statistics.length,
    matchingProfiles: Number.isSafeInteger(input.total) ? input.total : input.statistics.length,
    offset: Number.isSafeInteger(input.offset) ? input.offset : 0,
    limit: Number.isSafeInteger(input.limit) ? input.limit : input.statistics.length,
    dailyRows, records: input.statistics.length + dailyRows, omitsEventDetails: view !== 'full' };
}

function profileProjection(profile: StatisticsRecord, view: AuditTrendProfileStatisticsView): Record<string, unknown> {
  if (view === 'full') return profile;
  if (view === 'summary') {
    const { lastMatch: _lastMatch, dailyTrend, ...metadata } = profile;
    const { series: _series, ...dailyMetadata } = dailyTrend;
    return { ...metadata, dailyTrend: dailyMetadata };
  }
  return { id: profile.id, name: profile.name, revision: profile.revision, partial: profile.partial,
    dailyTrend: profile.dailyTrend,
    ...(profile.anomalies === undefined ? {} : { anomalies: profile.anomalies }),
    ...(profile.anomalyAssessment === undefined ? {} : { anomalyAssessment: profile.anomalyAssessment }) };
}

export function auditTrendProfileStatisticsDownload(
  input: unknown, format: AuditTrendProfileStatisticsFormat, view: AuditTrendProfileStatisticsView = 'full',
) {
  if (!validReport(input) || !['json', 'ndjson', 'csv'].includes(format) || !['full', 'summary', 'daily'].includes(view)) {
    throw new PublicError('审计趋势档案统计导出内容无效');
  }
  const base = 'subhub-audit-trend-profile-statistics';
  const exportManifest = statisticsManifest(input, view);
  const statistics = input.statistics.map(profile => profileProjection(profile, view));
  const report = { ...input, exportManifest, statistics };
  if (format === 'json') return { format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(report) };

  if (format === 'ndjson') {
    const { statistics: _statistics, ...metadata } = report;
    const lines = [JSON.stringify({ type: 'metadata', ...metadata })];
    for (const profile of statistics) {
      const { dailyTrend, ...profileMetadata } = profile;
      const { series = [], ...trendMetadata } = dailyTrend as StatisticsRecord['dailyTrend'];
      lines.push(JSON.stringify({ type: 'profile', ...profileMetadata, dailyTrend: trendMetadata }));
      if (view !== 'summary') {
        for (const row of series) lines.push(JSON.stringify({ type: 'daily', profileId: profile.id, ...row }));
      }
    }
    return { format, filename: `${base}.ndjson`, contentType: 'application/x-ndjson; charset=utf-8',
      text: lines.join('\n') + '\n' };
  }

  const columns = ['record_type', 'generated_at', 'scope', 'state_revision', 'audit_retained_entries', 'degraded', 'filters',
    'export_manifest', 'profile_id', 'profile_name', 'profile_revision', 'matching_entries', 'failure_rate_percentage',
    'partial', 'window', 'daily_window', 'by_outcome',
    'by_status', 'last_match', 'coverage', 'trend_evaluation', 'period', 'period_from', 'period_through', 'total',
    'daily_outcome', 'daily_status', 'daily_action', 'daily_partial', 'daily_coverage', 'anomalies', 'anomaly_assessment'];
  const row = (record: Record<string, unknown>) => `${columns.map(column => csvCell(record[column])).join(',')}\r\n`;
  const header = `${columns.map(csvCell).join(',')}\r\n`;
  const text = '\uFEFF' + header + row({ record_type: 'metadata', generated_at: input.generatedAt, scope: input.scope,
    state_revision: input.stateRevision, audit_retained_entries: input.auditRetainedEntries, degraded: input.degraded,
    filters: input.filters, export_manifest: exportManifest }) + input.statistics.flatMap(profileValue => {
    const profile = profileProjection(profileValue, view);
    const dailyTrend = profile.dailyTrend as Record<string, unknown> & { series?: Array<Record<string, unknown>> };
    return [row({ record_type: 'profile', profile_id: profile.id, profile_name: profile.name, profile_revision: profile.revision,
      matching_entries: profile.matchingEntries, partial: profile.partial, window: profile.window,
      failure_rate_percentage: profile.failureRatePercentage,
      daily_window: dailyTrend.window, by_outcome: profile.byOutcome, by_status: profile.byStatus,
      last_match: profile.lastMatch, coverage: profile.coverage, trend_evaluation: profile.trendEvaluation,
      anomalies: profile.anomalies, anomaly_assessment: profile.anomalyAssessment }),
    ...(view === 'summary' ? [] : (dailyTrend.series ?? []).map(daily => row({ record_type: 'daily', profile_id: profile.id,
      profile_name: profile.name, period: daily.period, period_from: daily.from, period_through: daily.through,
      total: daily.total, daily_outcome: daily.byOutcome, daily_status: daily.byStatus,
      daily_action: daily.byAction, daily_partial: daily.partial, daily_coverage: dailyTrend.coverage })))];
  }).join('');
  return { format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text };
}

type BatchStatistics = Record<string, unknown> & {
  scope: 'retained_audit_trend_profile_batch_statistics';
  series: Array<Record<string, unknown> & { period: string; partial: boolean }>;
};

function validBatchStatistics(input: unknown): input is BatchStatistics {
  return isRecord(input) && input.scope === 'retained_audit_trend_profile_batch_statistics' &&
    Array.isArray(input.series) && input.series.length <= 7 && input.series.every(row => isRecord(row) &&
      typeof row.period === 'string' && typeof row.partial === 'boolean' && Number.isSafeInteger(row.total) &&
      Number(row.total) >= 0 && isRecord(row.byOutcome) && Array.isArray(row.byStatus) && Array.isArray(row.byAction));
}

export function auditTrendProfileBatchStatisticsDownload(input: unknown, format: AuditTrendProfileStatisticsFormat,
  view: AuditTrendProfileStatisticsView = 'full') {
  if (!validBatchStatistics(input) || !['json', 'ndjson', 'csv'].includes(format) ||
      !['full', 'summary', 'daily'].includes(view)) {
    throw new PublicError('审计趋势档案批量统计导出内容无效');
  }
  const dailyRows = view === 'summary' ? 0 : input.series.length;
  const exportManifest = { schemaVersion: 1, view, records: dailyRows, dailyRows,
    profileCount: isRecord(input.selection) && Number.isSafeInteger(input.selection.profileCount)
      ? input.selection.profileCount : null,
    matchedEntries: input.coverage && isRecord(input.coverage) ? input.coverage.matchedEntries : null };
  const base = 'subhub-audit-trend-profile-batch-statistics';
  const projected: Record<string, unknown> = { ...input };
  if (view === 'summary') delete projected.series;
  if (view === 'daily') delete projected.totals;
  if (format === 'json') return { format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify({ ...projected, exportManifest }) };
  if (format === 'ndjson') {
    const { series = [], ...metadata } = projected as BatchStatistics;
    return { format, filename: `${base}.ndjson`, contentType: 'application/x-ndjson; charset=utf-8',
      text: [JSON.stringify({ type: 'metadata', ...metadata, exportManifest }),
        ...(view === 'summary' ? [] : series.map(row => JSON.stringify({ type: 'daily', ...row })))].join('\n') + '\n' };
  }
  const columns = ['record_type', 'generated_at', 'scope', 'semantics', 'window', 'selection', 'export_manifest',
    'totals', 'period', 'from', 'through', 'total', 'by_outcome', 'by_status', 'by_action', 'partial', 'coverage'];
  const csvRow = (record: Record<string, unknown>) => `${columns.map(column => csvCell(record[column])).join(',')}\r\n`;
  const text = '\uFEFF' + columns.map(csvCell).join(',') + '\r\n' + csvRow({ record_type: 'metadata',
    generated_at: input.generatedAt, scope: input.scope, semantics: input.semantics, window: input.window,
    selection: input.selection, export_manifest: exportManifest, totals: view === 'daily' ? null : input.totals,
    coverage: input.coverage }) + (view === 'summary' ? [] : input.series).map(row => csvRow({
    record_type: 'daily', period: row.period, from: row.from, through: row.through, total: row.total,
    by_outcome: row.byOutcome, by_status: row.byStatus, by_action: row.byAction, partial: row.partial,
  })).join('');
  return { format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text };
}
