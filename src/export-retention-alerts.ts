import type { AlertChannelCode } from './alert-channels-v2';
import type { ExportRetentionEvaluationDay } from './export-retention-profiles';
import { PublicError, textEncoder } from './util';

export const EXPORT_RETENTION_ALERT_CODES = Object.freeze({
  anomaly: 'EXPORT_RETENTION_ANOMALY',
  evaluationFailed: 'EXPORT_RETENTION_EVALUATION_FAILED',
  recovered: 'EXPORT_RETENTION_RECOVERED',
} as const);

const schema = 'subhub.export-retention-alert-state.v1' as const;
const profileIdPattern = /^retention-[1-9a-z][0-9a-z]{0,12}$/;
const emptyState = (): ExportRetentionAlertState => ({ schema, version: 1, consecutiveFailures: 0, incidents: [] });
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length &&
  Object.keys(value).every(key => keys.includes(key));
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;

export type ExportRetentionAnomalyIssue = 'remove_spike' | 'empty_history';
export interface ExportRetentionAnomalyIncident {
  code: typeof EXPORT_RETENTION_ALERT_CODES.anomaly;
  profileId: string;
  issue: ExportRetentionAnomalyIssue;
  currentCount: number;
  removeCount: number;
  retainedCount: number;
  trendDelta: number | null;
}
export interface ExportRetentionEvaluationFailureIncident {
  code: typeof EXPORT_RETENTION_ALERT_CODES.evaluationFailed;
  profileId: null;
  consecutiveFailures: number;
}
export type ExportRetentionAlertIncident = ExportRetentionAnomalyIncident | ExportRetentionEvaluationFailureIncident;
export interface ExportRetentionAlertState {
  schema: typeof schema;
  version: 1;
  consecutiveFailures: number;
  incidents: ExportRetentionAlertIncident[];
}
export interface ExportRetentionAlertEvent {
  code: AlertChannelCode;
  fingerprintSeed: string;
  details: {
    profileId?: string;
    issue?: ExportRetentionAnomalyIssue;
    currentCount?: number;
    removeCount?: number;
    retainedCount?: number;
    trendDelta?: number;
    consecutiveFailures?: number;
    resolvedCode?: typeof EXPORT_RETENTION_ALERT_CODES.anomaly | typeof EXPORT_RETENTION_ALERT_CODES.evaluationFailed;
  };
}

export const EXPORT_RETENTION_ALERT_LIMITS = Object.freeze({ consecutiveFailures: 1_000_000, incidents: 65, stateBytes: 16 * 1024,
  failureThreshold: 3 });

function incidentKey(incident: ExportRetentionAlertIncident) {
  return incident.code + ':' + (incident.profileId ?? 'global') + ':' +
    ('issue' in incident ? incident.issue : 'global');
}

function validIncident(value: unknown): value is ExportRetentionAlertIncident {
  if (!record(value)) return false;
  if (value.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed) {
    return exactKeys(value, ['code', 'profileId', 'consecutiveFailures']) && value.profileId === null &&
      count(value.consecutiveFailures) && value.consecutiveFailures >= EXPORT_RETENTION_ALERT_LIMITS.failureThreshold;
  }
  return value.code === EXPORT_RETENTION_ALERT_CODES.anomaly && exactKeys(value,
    ['code', 'profileId', 'issue', 'currentCount', 'removeCount', 'retainedCount', 'trendDelta']) &&
    typeof value.profileId === 'string' && profileIdPattern.test(value.profileId) &&
    (value.issue === 'remove_spike' || value.issue === 'empty_history') && count(value.currentCount) &&
    count(value.removeCount) && count(value.retainedCount) && value.removeCount + value.retainedCount === value.currentCount &&
    (value.trendDelta === null || Number.isSafeInteger(value.trendDelta) && Math.abs(value.trendDelta as number) <= 512);
}

export function readExportRetentionAlertState(input: unknown) {
  const fail = () => ({ state: emptyState(), degraded: true });
  if (input === undefined) return { state: emptyState(), degraded: false };
  if (!record(input) || !exactKeys(input, ['schema', 'version', 'consecutiveFailures', 'incidents']) || input.schema !== schema ||
      input.version !== 1 || !count(input.consecutiveFailures) || !Array.isArray(input.incidents) ||
      input.incidents.length > EXPORT_RETENTION_ALERT_LIMITS.incidents) return fail();
  const incidents = input.incidents as unknown[];
  let previousKey = '';
  for (const incident of incidents) {
    if (!validIncident(incident)) return fail();
    const key = incidentKey(incident);
    if (previousKey && key <= previousKey) return fail();
    previousKey = key;
  }
  if ((incidents as ExportRetentionAlertIncident[]).some(incident => incident.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed) !==
      (input.consecutiveFailures >= EXPORT_RETENTION_ALERT_LIMITS.failureThreshold) ||
      textEncoder.encode(JSON.stringify(input)).byteLength > EXPORT_RETENTION_ALERT_LIMITS.stateBytes) return fail();
  return { state: structuredClone(input) as unknown as ExportRetentionAlertState, degraded: false };
}

function sortedState(consecutiveFailures: number, incidents: ExportRetentionAlertIncident[]): ExportRetentionAlertState {
  const state = { schema, version: 1 as const, consecutiveFailures,
    incidents: [...incidents].sort((left, right) => incidentKey(left).localeCompare(incidentKey(right))) };
  if (state.incidents.length > EXPORT_RETENTION_ALERT_LIMITS.incidents ||
      textEncoder.encode(JSON.stringify(state)).byteLength > EXPORT_RETENTION_ALERT_LIMITS.stateBytes) {
    throw new PublicError('导出历史评估告警状态容量超限，拒绝写入');
  }
  return state;
}

function anomalyEvents(previous: ExportRetentionAnomalyIncident[], next: ExportRetentionAnomalyIncident[]): ExportRetentionAlertEvent[] {
  const after = new Map(next.map(incident => [incidentKey(incident), incident]));
  const events: ExportRetentionAlertEvent[] = [];
  for (const incident of next) {
    events.push({ code: EXPORT_RETENTION_ALERT_CODES.anomaly,
      fingerprintSeed: `${EXPORT_RETENTION_ALERT_CODES.anomaly}:${incident.profileId}:${incident.issue}`,
      details: { profileId: incident.profileId, issue: incident.issue, currentCount: incident.currentCount,
        removeCount: incident.removeCount, retainedCount: incident.retainedCount,
        ...(incident.trendDelta === null ? {} : { trendDelta: incident.trendDelta }) } });
  }
  for (const incident of previous) {
    if (after.has(incidentKey(incident))) continue;
    events.push({ code: EXPORT_RETENTION_ALERT_CODES.recovered,
      fingerprintSeed: `${EXPORT_RETENTION_ALERT_CODES.recovered}:${incidentKey(incident)}`,
      details: { profileId: incident.profileId, issue: incident.issue, currentCount: incident.currentCount,
        removeCount: incident.removeCount, retainedCount: incident.retainedCount,
        ...(incident.trendDelta === null ? {} : { trendDelta: incident.trendDelta }), resolvedCode: incident.code } });
  }
  return events;
}

export function advanceExportRetentionEvaluationAlerts(input: unknown, report: ExportRetentionEvaluationDay) {
  const read = readExportRetentionAlertState(input);
  if (read.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝覆盖');
  const priorIncidents = read.state.incidents;
  const nextIncidents: ExportRetentionAnomalyIncident[] = [];
  for (const profile of report.profiles) {
    const trendDelta = profile.trend?.removeCountDelta ?? null;
    const previousRemoveCount = trendDelta === null ? null : profile.removeCount - trendDelta;
    const spike = trendDelta !== null && previousRemoveCount !== null && profile.removeCount >= 5 &&
      trendDelta >= Math.max(5, Math.ceil(Math.max(0, previousRemoveCount) * 0.5));
    if (spike) nextIncidents.push({ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: profile.profileId,
      issue: 'remove_spike', currentCount: profile.currentCount, removeCount: profile.removeCount,
      retainedCount: profile.retainedCount, trendDelta });
    if (profile.historySequence === 0) nextIncidents.push({ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: profile.profileId,
      issue: 'empty_history', currentCount: profile.currentCount, removeCount: profile.removeCount,
      retainedCount: profile.retainedCount, trendDelta });
  }
  const priorFailure = priorIncidents.find((incident): incident is ExportRetentionEvaluationFailureIncident =>
    incident.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed);
  const nextState = sortedState(0, nextIncidents);
  const events = anomalyEvents(priorIncidents.filter((incident): incident is ExportRetentionAnomalyIncident =>
    incident.code === EXPORT_RETENTION_ALERT_CODES.anomaly), nextIncidents);
  if (priorFailure) {
    events.push({ code: EXPORT_RETENTION_ALERT_CODES.recovered,
      fingerprintSeed: `${EXPORT_RETENTION_ALERT_CODES.recovered}:${incidentKey(priorFailure)}`,
      details: { consecutiveFailures: priorFailure.consecutiveFailures, resolvedCode: priorFailure.code } });
  }
  return { state: nextState, events, changed: JSON.stringify(nextState) !== JSON.stringify(read.state) };
}

export function recordExportRetentionEvaluationFailure(input: unknown) {
  const read = readExportRetentionAlertState(input);
  if (read.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝覆盖');
  const failures = Math.min(EXPORT_RETENTION_ALERT_LIMITS.consecutiveFailures, read.state.consecutiveFailures + 1);
  const failureIncident: ExportRetentionEvaluationFailureIncident | null = failures >= EXPORT_RETENTION_ALERT_LIMITS.failureThreshold
    ? { code: EXPORT_RETENTION_ALERT_CODES.evaluationFailed, profileId: null, consecutiveFailures: failures } : null;
  const incidents: ExportRetentionAlertIncident[] = read.state.incidents.filter(incident =>
    incident.code !== EXPORT_RETENTION_ALERT_CODES.evaluationFailed);
  if (failureIncident) incidents.push(failureIncident);
  const state = sortedState(failures, incidents);
  const events = failureIncident ? [{ code: EXPORT_RETENTION_ALERT_CODES.evaluationFailed,
    fingerprintSeed: `${EXPORT_RETENTION_ALERT_CODES.evaluationFailed}:global`,
    details: { consecutiveFailures: failures } }] satisfies ExportRetentionAlertEvent[] : [];
  return { state, events, changed: JSON.stringify(state) !== JSON.stringify(read.state) };
}
