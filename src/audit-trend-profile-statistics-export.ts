import { PublicError } from './util';

export type AuditTrendProfileStatisticsFormat = 'json' | 'ndjson' | 'csv';
export type AuditTrendProfileStatisticsView = 'full' | 'summary' | 'daily' | 'changes';
export type AuditTrendProfileBatchStatisticsView = Exclude<AuditTrendProfileStatisticsView, 'changes'>;

type StatisticsRecord = Record<string, unknown> & {
  id: string;
  name: string;
  dailyTrend: Record<string, unknown> & { series: Array<Record<string, unknown>> };
  reliabilityScore?: Record<string, unknown> & { score: number | null };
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
  let dailyRows = 0;
  let dimensionRows = 0;
  return input.statistics.every(profile => {
    if (!isRecord(profile) || typeof profile.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(profile.id) ||
        seen.has(profile.id) || typeof profile.name !== 'string' || profile.name.length > 80 ||
        /[\u0000-\u001f\u007f]/.test(profile.name) || !isRecord(profile.dailyTrend) ||
        profile.reliabilityScore !== undefined && !validReliabilityScore(profile.reliabilityScore) ||
        !Array.isArray(profile.dailyTrend.series) || profile.dailyTrend.series.length > 30) return false;
    seen.add(profile.id);
    let previousDay = -1;
    return profile.dailyTrend.series.every(row => {
      if (!isRecord(row) || typeof row.period !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.period) ||
          typeof row.partial !== 'boolean' || !Number.isSafeInteger(row.total) || Number(row.total) < 0 ||
          Number(row.total) > 200 || !isRecord(row.byOutcome) || Object.keys(row.byOutcome).length !== 3 ||
          !['success', 'rejected', 'failed'].every(key => {
            const count = (row.byOutcome as Record<string, unknown>)[key];
            return Number.isSafeInteger(count) && Number(count) >= 0 && Number(count) <= 200;
          }) ||
          !Array.isArray(row.byStatus) || row.byStatus.length > 200 || !Array.isArray(row.byAction) || row.byAction.length > 200 ||
          !validDimensionCounts(row.byStatus, /^\d{3}$/) || !validDimensionCounts(row.byAction, /^.{1,256}$/)) return false;
      dailyRows++;
      dimensionRows += row.byStatus.length + row.byAction.length;
      if (dailyRows > 960 || dimensionRows > 16_384) return false;
      const day = Date.parse(`${row.period}T00:00:00.000Z`);
      if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== row.period || day <= previousDay) return false;
      previousDay = day;
      return Number(row.byOutcome.success) + Number(row.byOutcome.rejected) + Number(row.byOutcome.failed) === Number(row.total) &&
        row.byStatus.reduce((total, entry) => total + Number(entry.count), 0) === Number(row.total) &&
        row.byAction.reduce((total, entry) => total + Number(entry.count), 0) === Number(row.total);
    });
  });
}

function validDimensionCounts(value: unknown[], keyPattern: RegExp): value is Array<{ key: string; count: number }> {
  const keys = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry) || Object.keys(entry).some(key => key !== 'key' && key !== 'count') ||
        typeof entry.key !== 'string' || !keyPattern.test(entry.key) || keys.has(entry.key) ||
        !Number.isSafeInteger(entry.count) || Number(entry.count) < 0 || Number(entry.count) > 200) return false;
    keys.add(entry.key);
  }
  return true;
}

function validReliabilityScore(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const sampleEntries = value.sampleEntries;
  const completeDays = value.completeDays;
  if (typeof sampleEntries !== 'number' || typeof completeDays !== 'number') return false;
  if (!isRecord(value) || Object.keys(value).sort().join(',') !== 'completeDays,confidence,from,reason,sampleEntries,score,through' ||
      value.score !== null && (typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 100) ||
      !Number.isSafeInteger(sampleEntries) || sampleEntries < 0 || sampleEntries > 200 ||
      !Number.isSafeInteger(completeDays) || completeDays < 0 || completeDays > 30 ||
      !['high', 'medium', 'insufficient'].includes(String(value.confidence)) ||
      ![null, 'insufficient_complete_days', 'insufficient_samples', 'no_samples'].includes(value.reason as null | string) ||
      value.from !== null && (typeof value.from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.from)) ||
      value.through !== null && (typeof value.through !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.through))) return false;
  if (value.score === null) return value.confidence === 'insufficient' && value.reason !== null;
  return value.reason === null && completeDays >= 3 && sampleEntries >= 10 &&
    (value.confidence === 'high' ? sampleEntries >= 50 : value.confidence === 'medium' && sampleEntries < 50);
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = typeof value === 'string' && /^[\u0000-\u0020\uFEFF]*[=+@-]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function statisticsManifest(input: StatisticsReport, view: AuditTrendProfileStatisticsView) {
  const dailyRows = view === 'summary' ? 0 : input.statistics.reduce((total, profile) => total +
    (view === 'changes' ? profileDailyChanges(profile).length : profile.dailyTrend.series.length), 0);
  return { schemaVersion: 1, view, profileCount: input.statistics.length,
    matchingProfiles: Number.isSafeInteger(input.total) ? input.total : input.statistics.length,
    offset: Number.isSafeInteger(input.offset) ? input.offset : 0,
    limit: Number.isSafeInteger(input.limit) ? input.limit : input.statistics.length,
    dailyRows, records: input.statistics.length + dailyRows, omitsEventDetails: view !== 'full' };
}

function profileProjection(profile: StatisticsRecord, view: AuditTrendProfileStatisticsView): Record<string, unknown> {
  if (view === 'full') return profile;
  if (view === 'changes') return { id: profile.id, name: profile.name, revision: profile.revision,
    ...(profile.reliabilityScore === undefined ? {} : { reliabilityScore: profile.reliabilityScore }),
    changes: profileDailyChanges(profile) };
  if (view === 'summary') {
    const { lastMatch: _lastMatch, dailyTrend, ...metadata } = profile;
    const { series: _series, ...dailyMetadata } = dailyTrend;
    return { ...metadata, dailyTrend: dailyMetadata };
  }
  return { id: profile.id, name: profile.name, revision: profile.revision, partial: profile.partial,
    ...(profile.reliabilityScore === undefined ? {} : { reliabilityScore: profile.reliabilityScore }),
    dailyTrend: profile.dailyTrend,
    ...(profile.anomalies === undefined ? {} : { anomalies: profile.anomalies }),
    ...(profile.anomalyAssessment === undefined ? {} : { anomalyAssessment: profile.anomalyAssessment }) };
}

function profileDailyChanges(profile: StatisticsRecord) {
  const changes: Array<Record<string, unknown>> = [];
  const rows = profile.dailyTrend.series;
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1];
    const current = rows[index];
    const previousDay = Date.parse(`${String(previous.period)}T00:00:00.000Z`);
    const currentDay = Date.parse(`${String(current.period)}T00:00:00.000Z`);
    if (previous.partial !== false || current.partial !== false || currentDay - previousDay !== 86_400_000) continue;
    const previousOutcomes = previous.byOutcome as Record<string, number>;
    const currentOutcomes = current.byOutcome as Record<string, number>;
    changes.push({ previousPeriod: previous.period, currentPeriod: current.period,
      previousTotal: previous.total, currentTotal: current.total, deltaTotal: Number(current.total) - Number(previous.total),
      deltaByOutcome: { success: currentOutcomes.success - previousOutcomes.success,
        rejected: currentOutcomes.rejected - previousOutcomes.rejected, failed: currentOutcomes.failed - previousOutcomes.failed },
      deltaByStatus: deltaDimensionCounts(previous.byStatus as Array<{ key: string; count: number }>,
        current.byStatus as Array<{ key: string; count: number }>, true),
      deltaByAction: deltaDimensionCounts(previous.byAction as Array<{ key: string; count: number }>,
        current.byAction as Array<{ key: string; count: number }>, false) });
  }
  return changes;
}

function deltaDimensionCounts(previous: Array<{ key: string; count: number }>,
  current: Array<{ key: string; count: number }>, numericSort: boolean) {
  const counts = new Map(previous.map(entry => [entry.key, -entry.count]));
  for (const entry of current) counts.set(entry.key, (counts.get(entry.key) ?? 0) + entry.count);
  return [...counts].filter(([, delta]) => delta !== 0).sort(([left], [right]) => numericSort
    ? Number(left) - Number(right) : left.localeCompare(right, 'en')).map(([key, delta]) => ({ key, delta }));
}

export function auditTrendProfileStatisticsDownload(
  input: unknown, format: AuditTrendProfileStatisticsFormat, view: AuditTrendProfileStatisticsView = 'full',
) {
  if (!validReport(input) || !['json', 'ndjson', 'csv'].includes(format) ||
      !['full', 'summary', 'daily', 'changes'].includes(view)) {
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
      if (view === 'changes') {
        const { changes = [], ...profileMetadata } = profile as Record<string, unknown> & { changes?: Array<Record<string, unknown>> };
        lines.push(JSON.stringify({ type: 'profile', ...profileMetadata }));
        for (const change of changes) lines.push(JSON.stringify({ type: 'change', profileId: profile.id, ...change }));
        continue;
      }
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
    'reliability_score', 'score_sample_entries', 'score_complete_days', 'score_confidence', 'score_reason', 'score_from', 'score_through',
    'partial', 'window', 'daily_window', 'by_outcome',
    'by_status', 'last_match', 'coverage', 'trend_evaluation', 'period', 'period_from', 'period_through', 'total',
    'daily_outcome', 'daily_status', 'daily_action', 'daily_partial', 'daily_coverage', 'anomalies', 'anomaly_assessment',
    'previous_period', 'current_period', 'previous_total', 'current_total', 'delta_total', 'delta_by_outcome',
    'delta_by_status', 'delta_by_action'];
  const row = (record: Record<string, unknown>) => `${columns.map(column => csvCell(record[column])).join(',')}\r\n`;
  const header = `${columns.map(csvCell).join(',')}\r\n`;
  const text = '\uFEFF' + header + row({ record_type: 'metadata', generated_at: input.generatedAt, scope: input.scope,
    state_revision: input.stateRevision, audit_retained_entries: input.auditRetainedEntries, degraded: input.degraded,
    filters: input.filters, export_manifest: exportManifest }) + input.statistics.flatMap(profileValue => {
    const profile = profileProjection(profileValue, view);
    if (view === 'changes') {
      const changes = profile.changes as Array<Record<string, unknown>>;
      return [row({ record_type: 'profile', profile_id: profile.id, profile_name: profile.name,
        profile_revision: profile.revision, reliability_score: (profile.reliabilityScore as Record<string, unknown> | undefined)?.score,
        score_sample_entries: (profile.reliabilityScore as Record<string, unknown> | undefined)?.sampleEntries,
        score_complete_days: (profile.reliabilityScore as Record<string, unknown> | undefined)?.completeDays,
        score_confidence: (profile.reliabilityScore as Record<string, unknown> | undefined)?.confidence,
        score_reason: (profile.reliabilityScore as Record<string, unknown> | undefined)?.reason,
        score_from: (profile.reliabilityScore as Record<string, unknown> | undefined)?.from,
        score_through: (profile.reliabilityScore as Record<string, unknown> | undefined)?.through }), ...changes.map(change => row({ record_type: 'change',
        profile_id: profile.id, profile_name: profile.name, previous_period: change.previousPeriod,
        current_period: change.currentPeriod, previous_total: change.previousTotal, current_total: change.currentTotal,
        delta_total: change.deltaTotal, delta_by_outcome: change.deltaByOutcome,
        delta_by_status: change.deltaByStatus, delta_by_action: change.deltaByAction }))];
    }
    const dailyTrend = profile.dailyTrend as Record<string, unknown> & { series?: Array<Record<string, unknown>> };
    return [row({ record_type: 'profile', profile_id: profile.id, profile_name: profile.name, profile_revision: profile.revision,
      matching_entries: profile.matchingEntries, partial: profile.partial, window: profile.window,
      failure_rate_percentage: profile.failureRatePercentage,
      reliability_score: (profile.reliabilityScore as Record<string, unknown> | undefined)?.score,
      score_sample_entries: (profile.reliabilityScore as Record<string, unknown> | undefined)?.sampleEntries,
      score_complete_days: (profile.reliabilityScore as Record<string, unknown> | undefined)?.completeDays,
      score_confidence: (profile.reliabilityScore as Record<string, unknown> | undefined)?.confidence,
      score_reason: (profile.reliabilityScore as Record<string, unknown> | undefined)?.reason,
      score_from: (profile.reliabilityScore as Record<string, unknown> | undefined)?.from,
      score_through: (profile.reliabilityScore as Record<string, unknown> | undefined)?.through,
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
  view: AuditTrendProfileBatchStatisticsView = 'full') {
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
