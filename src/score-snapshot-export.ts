import { normalizeScoreSnapshots, SCORE_SNAPSHOT_LIMITS, type ScoreSnapshot } from './score-explanations';
import { PublicError, sha256, textEncoder } from './util';

const FORMATS = ['json', 'ndjson', 'csv'] as const;
const WINDOWS = [1, 7, 14, 30] as const;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export type ScoreSnapshotComparisonFormat = typeof FORMATS[number];
export type ScoreSnapshotComparisonDays = typeof WINDOWS[number];

export interface ScoreSnapshotComparisonExportQuery {
  ids: string[] | null;
  days: ScoreSnapshotComparisonDays | null;
  currentBefore: number | null;
  previousBefore: number | null;
  format: ScoreSnapshotComparisonFormat;
}

function invalid(): never {
  throw new PublicError('评分快照比较导出参数无效');
}

function parseUtcCutoff(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return null;
  const timestamp = Date.parse(value);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 8_640_000_000_000_000) return null;
  const canonical = new Date(timestamp).toISOString();
  const normalized = value.replace(/(\d{2}:\d{2}:\d{2})Z$/, '$1.000Z')
    .replace(/\.(\d{1,3})Z$/, (_match, fraction: string) => `.${fraction.padEnd(3, '0')}Z`);
  return canonical === normalized ? timestamp : null;
}

export function parseScoreSnapshotComparisonExportQuery(params: URLSearchParams): ScoreSnapshotComparisonExportQuery {
  if (!(params instanceof URLSearchParams)) return invalid();
  const allowed = new Set(['ids', 'days', 'currentBefore', 'previousBefore', 'format']);
  let invalidParameter = false;
  params.forEach((_value, key) => { if (!allowed.has(key) || params.getAll(key).length !== 1) invalidParameter = true; });
  if (invalidParameter) return invalid();

  let ids: string[] | null = null;
  if (params.has('ids')) {
    const value = params.get('ids')!;
    ids = value.split(',');
    if (!value || ids.length > SCORE_SNAPSHOT_LIMITS.maxNodes || ids.some(id => !validId(id)) || new Set(ids).size !== ids.length) {
      return invalid();
    }
  }

  const daysValue = params.get('days');
  const days = daysValue === null ? null : WINDOWS.find(value => String(value) === daysValue) ?? null;
  if (daysValue !== null && days === null) return invalid();

  const formatValue = params.get('format') ?? 'json';
  if (!FORMATS.includes(formatValue as ScoreSnapshotComparisonFormat)) return invalid();

  const currentValue = params.get('currentBefore');
  const previousValue = params.get('previousBefore');
  const currentBefore = currentValue === null ? null : parseUtcCutoff(currentValue);
  const previousBefore = previousValue === null ? null : parseUtcCutoff(previousValue);
  if (currentValue !== null && currentBefore === null || previousValue !== null && previousBefore === null ||
      (currentBefore === null) !== (previousBefore === null) ||
      currentBefore !== null && previousBefore !== null && previousBefore >= currentBefore) return invalid();

  return { ids, days, currentBefore, previousBefore, format: formatValue as ScoreSnapshotComparisonFormat };
}

function validQuery(value: unknown): value is ScoreSnapshotComparisonExportQuery {
  if (!isRecord(value) || Object.keys(value).sort().join(',') !== 'currentBefore,days,format,ids,previousBefore' ||
      !FORMATS.includes(value.format as ScoreSnapshotComparisonFormat) ||
      value.days !== null && !WINDOWS.includes(value.days as ScoreSnapshotComparisonDays) ||
      value.ids !== null && (!Array.isArray(value.ids) || value.ids.length > SCORE_SNAPSHOT_LIMITS.maxNodes ||
        Array.from(value.ids).some(id => !validId(id)) || new Set(value.ids).size !== value.ids.length)) return false;
  const validCutoff = (cutoff: unknown) => cutoff === null || Number.isSafeInteger(cutoff) && Number(cutoff) >= 0 &&
    Number(cutoff) <= 8_640_000_000_000_000;
  return validCutoff(value.currentBefore) && validCutoff(value.previousBefore) &&
    (value.currentBefore === null) === (value.previousBefore === null) &&
    (value.currentBefore === null || Number(value.previousBefore) < Number(value.currentBefore));
}

function snapshotEvidence(snapshot: ScoreSnapshot) {
  const available = snapshot.successes !== undefined && snapshot.failures !== undefined;
  return { status: available ? 'available' as const : 'unavailable_legacy_record' as const,
    successes: available ? snapshot.successes! : null,
    failures: available ? snapshot.failures! : null,
    successRatePercent: available && snapshot.samples > 0 ? Math.round(snapshot.successes! * 10_000 / snapshot.samples) / 100 : null };
}

function projectSnapshot(snapshot: ScoreSnapshot) {
  return { capturedAt: new Date(snapshot.at).toISOString(), observedThrough: new Date(snapshot.observedThrough).toISOString(),
    score: snapshot.score, samples: snapshot.samples, coverage: snapshot.coverage, evidence: snapshotEvidence(snapshot) };
}

function scoreState(current: ScoreSnapshot | null, baseline: ScoreSnapshot | null) {
  if (!baseline) return 'noBaseline';
  if (!current) return 'noCurrentSnapshot';
  if (baseline.score === null) return current.score === null ? 'bothUnscored' : 'newlyScored';
  if (current.score === null) return 'noLongerScored';
  return current.score > baseline.score ? 'higher' : current.score < baseline.score ? 'lower' : 'unchanged';
}

function successRateDelta(current: ScoreSnapshot | null, baseline: ScoreSnapshot | null): number | null {
  if (!current || !baseline || current.successes === undefined || baseline.successes === undefined ||
      current.samples === 0 || baseline.samples === 0) return null;
  return Math.round((current.successes * 100 / current.samples - baseline.successes * 100 / baseline.samples) * 100) / 100;
}

function makeComparisonRow(id: string, windowDays: ScoreSnapshotComparisonDays | null, snapshots: ScoreSnapshot[],
  query: ScoreSnapshotComparisonExportQuery) {
  const matching = snapshots.filter(snapshot => snapshot.nodeId === id && (windowDays === null || snapshot.windowDays === windowDays))
    .sort((first, second) => second.observedThrough - first.observedThrough || second.at - first.at);
  const current = query.currentBefore === null ? matching[0] ?? null :
    matching.find(snapshot => snapshot.observedThrough <= query.currentBefore!) ?? null;
  const baseline = query.previousBefore === null
    ? current ? matching.find(snapshot => snapshot.observedThrough < current.observedThrough) ?? null : null
    : matching.find(snapshot => snapshot.observedThrough <= query.previousBefore! &&
      (!current || snapshot.observedThrough < current.observedThrough)) ?? null;
  const currentEvidence = current ? snapshotEvidence(current) : null;
  const baselineEvidence = baseline ? snapshotEvidence(baseline) : null;
  const successRateEvidenceStatus = !baseline ? 'no_baseline' : !current ? 'no_current_snapshot' :
    currentEvidence?.status !== 'available' || baselineEvidence?.status !== 'available'
      ? 'legacy_evidence_unavailable' : 'available';
  return { id, windowDays, current: current ? projectSnapshot(current) : null,
    baseline: baseline ? projectSnapshot(baseline) : null,
    currentStatus: current ? 'available' as const : 'no_snapshot_before_cutoff' as const,
    baselineStatus: baseline ? 'available' as const : 'missing_comparable_baseline' as const,
    comparison: { scoreState: scoreState(current, baseline),
      scoreDelta: current && baseline && current.score !== null && baseline.score !== null
        ? current.score - baseline.score : null,
      sampleDelta: current && baseline ? current.samples - baseline.samples : null,
      successRateEvidenceStatus,
      successRateDeltaPercentagePoints: successRateEvidenceStatus === 'available' ? successRateDelta(current, baseline) : null } };
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value);
  if (typeof value === 'string' && /^[\u0000-\u0020]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

const CSV_COLUMNS = ['record_type', 'version', 'scope', 'generated_at', 'timezone', 'days_filter', 'current_before',
  'previous_before', 'total', 'node_id', 'window_days', 'current_status', 'current_captured_at', 'current_observed_through',
  'current_score', 'current_samples', 'current_evidence_status', 'current_successes', 'current_failures',
  'current_success_rate_percent', 'baseline_status', 'baseline_captured_at', 'baseline_observed_through', 'baseline_score',
  'baseline_samples', 'baseline_evidence_status', 'baseline_successes', 'baseline_failures', 'baseline_success_rate_percent',
  'score_state', 'score_delta', 'sample_delta', 'success_rate_evidence_status', 'success_rate_delta_percentage_points'];

function csvExport(report: ReturnType<typeof buildReport>): string {
  const metadata = ['metadata', report.version, report.scope, report.generatedAt, report.timezone, report.selection.days,
    report.selection.currentBefore, report.selection.previousBefore, report.total];
  const rows: unknown[][] = [CSV_COLUMNS, [...metadata, ...Array(CSV_COLUMNS.length - metadata.length).fill(null)]];
  for (const node of report.nodes) {
    rows.push(['node', report.version, report.scope, report.generatedAt, report.timezone, report.selection.days,
      report.selection.currentBefore, report.selection.previousBefore, report.total,
      node.id, node.windowDays, node.currentStatus, node.current?.capturedAt, node.current?.observedThrough,
      node.current?.score, node.current?.samples, node.current?.evidence.status, node.current?.evidence.successes,
      node.current?.evidence.failures, node.current?.evidence.successRatePercent, node.baselineStatus, node.baseline?.capturedAt,
      node.baseline?.observedThrough, node.baseline?.score, node.baseline?.samples, node.baseline?.evidence.status,
      node.baseline?.evidence.successes, node.baseline?.evidence.failures, node.baseline?.evidence.successRatePercent,
      node.comparison.scoreState, node.comparison.scoreDelta, node.comparison.sampleDelta,
      node.comparison.successRateEvidenceStatus, node.comparison.successRateDeltaPercentagePoints]);
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function buildReport(input: unknown, query: ScoreSnapshotComparisonExportQuery, nowMs: number) {
  const state = normalizeScoreSnapshots(input, nowMs);
  const requestedIds = query.ids ?? [...new Set(state.snapshots.map(snapshot => snapshot.nodeId))].sort();
  const windowsById = new Map<string, Set<ScoreSnapshotComparisonDays>>();
  for (const snapshot of state.snapshots) {
    if (!requestedIds.includes(snapshot.nodeId) || query.days !== null && query.days !== snapshot.windowDays) continue;
    const windows = windowsById.get(snapshot.nodeId) ?? new Set<ScoreSnapshotComparisonDays>();
    windows.add(snapshot.windowDays as ScoreSnapshotComparisonDays);
    windowsById.set(snapshot.nodeId, windows);
  }
  const nodes = requestedIds.flatMap(id => {
    const windows = query.days === null ? [...(windowsById.get(id) ?? [])].sort((first, second) => first - second) : [query.days];
    return (windows.length ? windows : [null]).map(windowDays => makeComparisonRow(id, windowDays, state.snapshots, query));
  });
  return { version: 1 as const, scope: 'retained_score_snapshot_comparison' as const,
    generatedAt: new Date(nowMs).toISOString(), timezone: 'UTC' as const,
    selection: { ids: query.ids, days: query.days, mode: query.currentBefore === null ? 'latest_and_previous' as const : 'utc_cutoffs' as const,
      currentBefore: query.currentBefore === null ? null : new Date(query.currentBefore).toISOString(),
      previousBefore: query.previousBefore === null ? null : new Date(query.previousBefore).toISOString() },
    method: { score: 'retained integer TCP success score', scoreExpression: 'round(round(successes / samples * 1000) / 10)',
      successRate: 'successes / samples * 100 from retained evidence; never inferred from score',
      legacyEvidence: 'Legacy snapshots without successes and failures retain score only; success-rate comparison is unavailable.' },
    total: nodes.length, nodes };
}

export async function exportScoreSnapshotComparison(input: unknown, query: ScoreSnapshotComparisonExportQuery, nowMs = Date.now()) {
  if (!validQuery(query) || !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 ||
      query.currentBefore !== null && query.currentBefore > nowMs) throw invalid();
  const report = buildReport(input, query, nowMs);
  let text: string, contentType: string;
  if (query.format === 'json') {
    text = JSON.stringify(report);
    contentType = 'application/json; charset=utf-8';
  } else if (query.format === 'ndjson') {
    const metadata = { ...report, nodes: undefined };
    text = [JSON.stringify({ type: 'metadata', ...metadata }), ...report.nodes.map(node => JSON.stringify({ type: 'node', ...node }))].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    text = csvExport(report);
    contentType = 'text/csv; charset=utf-8';
  }
  const extension = query.format;
  return { format: query.format, text, contentType, filename: `subhub-score-snapshot-comparison.${extension}`,
    sha256: await sha256(text), bytes: textEncoder.encode(text).byteLength };
}
