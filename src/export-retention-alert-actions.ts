import type { AlertChannelCode } from './alert-channels-v2';
import { EXPORT_RETENTION_ALERT_CODES, readExportRetentionAlertState,
  type ExportRetentionAlertIncident, type ExportRetentionAlertState } from './export-retention-alerts';
import { PublicError, sha256, textEncoder } from './util';

const schema = 'subhub.export-retention-alert-actions.v1' as const;
const profileIdPattern = /^retention-[1-9a-z][0-9a-z]{0,12}$/;
const maxTimestamp = 8_640_000_000_000_000;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length &&
  Object.keys(value).every(key => keys.includes(key));
const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const nonNegative = (value: unknown): value is number => safeInteger(value) && Number(value) >= 0;
const timestamp = (value: unknown): value is number => nonNegative(value) && Number(value) <= maxTimestamp;

export const EXPORT_RETENTION_ALERT_ACTION_LIMITS = Object.freeze({
  selection: 32,
  history: 32,
  stateBytes: 32 * 1024,
});

export type ExportRetentionAlertActionOperation = 'resolve';
export type ExportRetentionAlertActionKind = 'preview' | 'apply' | 'rollback-preview' | 'rollback';

export interface ExportRetentionAlertSelection {
  code: typeof EXPORT_RETENTION_ALERT_CODES.anomaly | typeof EXPORT_RETENTION_ALERT_CODES.evaluationFailed;
  profileId: string | null;
  issue: 'remove_spike' | 'empty_history' | null;
}

interface ExportRetentionAlertActionRecord {
  id: number;
  at: number;
  operation: ExportRetentionAlertActionOperation | 'rollback';
  selection: ExportRetentionAlertSelection[];
  before: { consecutiveFailures: number; incidents: ExportRetentionAlertIncident[] };
  after: { consecutiveFailures: number; incidents: ExportRetentionAlertIncident[] };
}

export interface ExportRetentionAlertActionState {
  schema: typeof schema;
  version: 1;
  revision: number;
  nextId: number;
  history: ExportRetentionAlertActionRecord[];
}

export interface ExportRetentionAlertActionPlan {
  schema: 'subhub.export-retention-alert-action-plan.v1';
  version: 1;
  action: 'resolve' | 'rollback';
  expectedRevision: number;
  operationId: number | null;
  currentIncidentCount: number;
  selectedCount: number;
  remainingIncidentCount: number;
  beforeFailures: number;
  afterFailures: number;
  selected: ExportRetentionAlertSelection[];
  missing: ExportRetentionAlertSelection[];
  canApply: boolean;
  issues: string[];
  fingerprint: string;
}

type ResolveCommand = {
  action: 'preview' | 'apply';
  confirmed: true;
  expectedRevision: number;
  operation: ExportRetentionAlertActionOperation;
  selection: ExportRetentionAlertSelection[];
};
type PreviewCommand = ResolveCommand & { action: 'preview' };
type ApplyCommand = ResolveCommand & { action: 'apply'; fingerprint: string };
type RollbackCommandBase = {
  action: 'rollback-preview' | 'rollback';
  confirmed: true;
  expectedRevision: number;
  operationId: number;
};
type RollbackPreviewCommand = RollbackCommandBase & { action: 'rollback-preview' };
type RollbackCommand = Omit<RollbackPreviewCommand, 'action'> & { action: 'rollback'; fingerprint: string };
export type ExportRetentionAlertActionCommand = PreviewCommand | ApplyCommand | RollbackPreviewCommand | RollbackCommand;

const emptyState = (): ExportRetentionAlertActionState => ({ schema, version: 1, revision: 0, nextId: 1, history: [] });

export function retentionAlertIncidentKey(incident: ExportRetentionAlertIncident | ExportRetentionAlertSelection) {
  return incident.code + ':' + (incident.profileId ?? 'global') + ':' +
    ('issue' in incident && incident.issue ? incident.issue : 'global');
}

function cloneIncidents(incidents: ExportRetentionAlertIncident[]) {
  return incidents.map(incident => ({ ...incident }));
}

function validSelection(value: unknown): value is ExportRetentionAlertSelection {
  if (!isRecord(value) || !exactKeys(value, ['code', 'profileId', 'issue'])) return false;
  if (value.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed) {
    return value.profileId === null && value.issue === null;
  }
  return value.code === EXPORT_RETENTION_ALERT_CODES.anomaly && typeof value.profileId === 'string' &&
    profileIdPattern.test(value.profileId) && (value.issue === 'remove_spike' || value.issue === 'empty_history');
}

function validIncidentSet(consecutiveFailures: unknown, incidents: unknown): incidents is ExportRetentionAlertIncident[] {
  if (!nonNegative(consecutiveFailures) || !Array.isArray(incidents) || incidents.length > 65) return false;
  const parsed = readExportRetentionAlertState({ schema: 'subhub.export-retention-alert-state.v1', version: 1,
    consecutiveFailures, incidents });
  return !parsed.degraded;
}

function validRecord(value: unknown, nowMs: number): value is ExportRetentionAlertActionRecord {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'operation', 'selection', 'before', 'after']) ||
      !safeInteger(value.id) || value.id < 1 || !timestamp(value.at) || value.at > nowMs ||
      (value.operation !== 'resolve' && value.operation !== 'rollback') || !Array.isArray(value.selection) ||
      value.selection.length > EXPORT_RETENTION_ALERT_ACTION_LIMITS.selection ||
      value.selection.some(selection => !validSelection(selection)) || !isRecord(value.before) || !isRecord(value.after) ||
      !exactKeys(value.before, ['consecutiveFailures', 'incidents']) || !exactKeys(value.after, ['consecutiveFailures', 'incidents']) ||
      !validIncidentSet(value.before.consecutiveFailures, value.before.incidents) ||
      !validIncidentSet(value.after.consecutiveFailures, value.after.incidents)) return false;
  const keys = new Set(value.selection.map(selection => retentionAlertIncidentKey(selection as ExportRetentionAlertSelection)));
  return keys.size === value.selection.length;
}

export function readExportRetentionAlertActionState(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyState(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'revision', 'nextId', 'history']) ||
      input.schema !== schema || input.version !== 1 || !nonNegative(input.revision) || !safeInteger(input.nextId) ||
      input.nextId < 1 || !Array.isArray(input.history) || input.history.length > EXPORT_RETENTION_ALERT_ACTION_LIMITS.history ||
      input.history.some(record => !validRecord(record, nowMs)) || textEncoder.encode(JSON.stringify(input)).byteLength > EXPORT_RETENTION_ALERT_ACTION_LIMITS.stateBytes) {
    return fail();
  }
  const history = input.history as ExportRetentionAlertActionRecord[];
  let previousId = 0;
  for (const record of history) {
    if (record.id <= previousId || record.id >= input.nextId) return fail();
    previousId = record.id;
  }
  return { state: structuredClone(input) as unknown as ExportRetentionAlertActionState, degraded: false };
}

function parseSelections(value: unknown): ExportRetentionAlertSelection[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > EXPORT_RETENTION_ALERT_ACTION_LIMITS.selection ||
      value.some(selection => !validSelection(selection))) throw new PublicError('导出历史评估告警批量选择无效');
  const selections = value as ExportRetentionAlertSelection[];
  const keys = new Set(selections.map(retentionAlertIncidentKey));
  if (keys.size !== selections.length) throw new PublicError('导出历史评估告警批量选择重复');
  return selections.map(selection => ({ ...selection }));
}

export function parseExportRetentionAlertActionCommand(input: unknown): ExportRetentionAlertActionCommand {
  if (!isRecord(input) || input.confirmed !== true || !nonNegative(input.expectedRevision)) {
    throw new PublicError('导出历史评估告警处置命令无效');
  }
  if (input.action === 'preview' || input.action === 'apply') {
    const keys = input.action === 'preview'
      ? ['action', 'confirmed', 'expectedRevision', 'operation', 'selection']
      : ['action', 'confirmed', 'expectedRevision', 'operation', 'selection', 'fingerprint'];
    if (!exactKeys(input, keys) || input.operation !== 'resolve' ||
        input.action === 'apply' && (typeof input.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint))) {
      throw new PublicError('导出历史评估告警处置命令无效');
    }
    const selection = parseSelections(input.selection);
    return input.action === 'apply'
      ? { action: 'apply', confirmed: true, expectedRevision: input.expectedRevision, operation: 'resolve', selection,
        fingerprint: input.fingerprint as string }
      : { action: 'preview', confirmed: true, expectedRevision: input.expectedRevision, operation: 'resolve', selection };
  }
  if (input.action === 'rollback-preview' || input.action === 'rollback') {
    const keys = input.action === 'rollback-preview'
      ? ['action', 'confirmed', 'expectedRevision', 'operationId']
      : ['action', 'confirmed', 'expectedRevision', 'operationId', 'fingerprint'];
    if (!exactKeys(input, keys) || !Number.isSafeInteger(input.operationId) || Number(input.operationId) < 1 ||
        input.action === 'rollback' && (typeof input.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint))) {
      throw new PublicError('导出历史评估告警回滚命令无效');
    }
    return input.action === 'rollback'
      ? { action: 'rollback', confirmed: true, expectedRevision: Number(input.expectedRevision), operationId: Number(input.operationId),
        fingerprint: input.fingerprint as string }
      : { action: 'rollback-preview', confirmed: true, expectedRevision: Number(input.expectedRevision), operationId: Number(input.operationId) };
  }
  throw new PublicError('导出历史评估告警处置命令无效');
}

function alertStateFingerprint(state: ExportRetentionAlertState) {
  return JSON.stringify({ consecutiveFailures: state.consecutiveFailures, incidents: state.incidents });
}

async function planForResolve(alert: ExportRetentionAlertState, actions: ExportRetentionAlertActionState,
  command: ResolveCommand, operationId: number | null) {
  const selected = command.selection;
  const available = new Map(alert.incidents.map(incident => [retentionAlertIncidentKey(incident), incident]));
  const missing = selected.filter(item => !available.has(retentionAlertIncidentKey(item)));
  const selectedIncidents = selected.flatMap(item => {
    const incident = available.get(retentionAlertIncidentKey(item));
    return incident ? [incident] : [];
  });
  const afterIncidents = alert.incidents.filter(incident => !selected.some(item =>
    retentionAlertIncidentKey(item) === retentionAlertIncidentKey(incident)));
  const clearsFailure = selectedIncidents.some(incident => incident.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed);
  const afterFailures = clearsFailure ? 0 : alert.consecutiveFailures;
  const issues = missing.length ? ['incident_not_found'] : selectedIncidents.length ? [] : ['no_changes'];
  if (actions.revision !== command.expectedRevision) issues.push('action_revision_conflict');
  const planBase = { schema: 'subhub.export-retention-alert-action-plan.v1' as const, version: 1 as const,
    action: 'resolve' as const, expectedRevision: command.expectedRevision, operationId, currentIncidentCount: alert.incidents.length,
    selectedCount: selectedIncidents.length, remainingIncidentCount: afterIncidents.length, beforeFailures: alert.consecutiveFailures,
    afterFailures, selected, missing, canApply: issues.length === 0, issues };
  const fingerprint = await sha256(JSON.stringify({ operation: 'resolve', alert: alertStateFingerprint(alert), plan: planBase }));
  return { plan: { ...planBase, fingerprint }, before: { consecutiveFailures: alert.consecutiveFailures, incidents: cloneIncidents(alert.incidents) },
    after: { consecutiveFailures: afterFailures, incidents: cloneIncidents(afterIncidents) } };
}

async function planForRollback(alert: ExportRetentionAlertState, actions: ExportRetentionAlertActionState,
  command: RollbackCommandBase) {
  const record = actions.history.find(item => item.id === command.operationId);
  if (!record) throw new PublicError('导出历史评估告警处置记录不存在');
  const target = record.before;
  const issues = actions.revision !== command.expectedRevision ? ['action_revision_conflict'] : [];
  const planBase = { schema: 'subhub.export-retention-alert-action-plan.v1' as const, version: 1 as const,
    action: 'rollback' as const, expectedRevision: command.expectedRevision, operationId: record.id,
    currentIncidentCount: alert.incidents.length, selectedCount: target.incidents.length,
    remainingIncidentCount: target.incidents.length, beforeFailures: alert.consecutiveFailures,
    afterFailures: target.consecutiveFailures, selected: record.selection, missing: [], canApply: issues.length === 0, issues };
  const fingerprint = await sha256(JSON.stringify({ operation: 'rollback', alert: alertStateFingerprint(alert), plan: planBase,
    target: { consecutiveFailures: target.consecutiveFailures, incidents: target.incidents } }));
  return { plan: { ...planBase, fingerprint }, before: { consecutiveFailures: alert.consecutiveFailures, incidents: cloneIncidents(alert.incidents) },
    after: { consecutiveFailures: target.consecutiveFailures, incidents: cloneIncidents(target.incidents) } };
}

export async function previewExportRetentionAlertAction(alertInput: unknown, actionStateInput: unknown,
  commandInput: unknown, nowMs = Date.now()) {
  const command = parseExportRetentionAlertActionCommand(commandInput);
  const alertRead = readExportRetentionAlertState(alertInput);
  if (alertRead.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝覆盖');
  const actionRead = readExportRetentionAlertActionState(actionStateInput, nowMs);
  if (actionRead.degraded) throw new PublicError('导出历史评估告警处置记录损坏，拒绝覆盖');
  if (command.expectedRevision !== actionRead.state.revision) throw new PublicError('导出历史评估告警处置版本冲突，请重新读取');
  if (command.action === 'preview') return (await planForResolve(alertRead.state, actionRead.state, command, null)).plan;
  if (command.action === 'rollback-preview') return (await planForRollback(alertRead.state, actionRead.state, command)).plan;
  throw new PublicError('导出历史评估告警需要预览后应用');
}

function nextActionState(actions: ExportRetentionAlertActionState, record: ExportRetentionAlertActionRecord) {
  if (actions.revision >= Number.MAX_SAFE_INTEGER || actions.nextId >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('导出历史评估告警处置版本已达上限');
  }
  const history = [...actions.history, record].slice(-EXPORT_RETENTION_ALERT_ACTION_LIMITS.history);
  const state: ExportRetentionAlertActionState = { schema, version: 1, revision: actions.revision + 1,
    nextId: actions.nextId + 1, history };
  if (textEncoder.encode(JSON.stringify(state)).byteLength > EXPORT_RETENTION_ALERT_ACTION_LIMITS.stateBytes) {
    throw new PublicError('导出历史评估告警处置记录容量超限');
  }
  return state;
}

export async function applyExportRetentionAlertAction(alertInput: unknown, actionStateInput: unknown,
  commandInput: unknown, nowMs = Date.now()) {
  const command = parseExportRetentionAlertActionCommand(commandInput);
  if (command.action !== 'apply' && command.action !== 'rollback') throw new PublicError('导出历史评估告警需要应用命令');
  const alertRead = readExportRetentionAlertState(alertInput);
  if (alertRead.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝覆盖');
  const actionRead = readExportRetentionAlertActionState(actionStateInput, nowMs);
  if (actionRead.degraded) throw new PublicError('导出历史评估告警处置记录损坏，拒绝覆盖');
  if (command.expectedRevision !== actionRead.state.revision) throw new PublicError('导出历史评估告警处置版本冲突，请重新读取');
  const built = command.action === 'apply'
    ? await planForResolve(alertRead.state, actionRead.state, command, null)
    : await planForRollback(alertRead.state, actionRead.state, command);
  if (command.fingerprint !== built.plan.fingerprint) throw new PublicError('导出历史评估告警预览已变更，请重新预览');
  if (!built.plan.canApply) throw new PublicError('导出历史评估告警处置计划不可应用');
  const record: ExportRetentionAlertActionRecord = { id: actionRead.state.nextId, at: nowMs,
    operation: command.action === 'apply' ? 'resolve' : 'rollback', selection: command.action === 'apply'
      ? command.selection : (actionRead.state.history.find(item => item.id === command.operationId)?.selection ?? []),
    before: built.before, after: built.after };
  const state: ExportRetentionAlertState = { schema: 'subhub.export-retention-alert-state.v1', version: 1,
    consecutiveFailures: built.after.consecutiveFailures, incidents: built.after.incidents };
  const actions = nextActionState(actionRead.state, record);
  return { alertState: state, actionState: actions, changed: true,
    result: { action: command.action, operationId: record.id, stateRevision: actions.revision,
      resolvedCount: command.action === 'apply' ? built.plan.selectedCount : 0,
      restoredCount: command.action === 'rollback' ? built.plan.selectedCount : 0, plan: built.plan } };
}

export function alertActionEventCode(incident: ExportRetentionAlertIncident, rollback: boolean): AlertChannelCode {
  if (rollback) return incident.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed
    ? EXPORT_RETENTION_ALERT_CODES.evaluationFailed : EXPORT_RETENTION_ALERT_CODES.anomaly;
  return EXPORT_RETENTION_ALERT_CODES.recovered;
}

export function alertActionEventDetails(incident: ExportRetentionAlertIncident) {
  if (incident.code === EXPORT_RETENTION_ALERT_CODES.evaluationFailed) {
    return { consecutiveFailures: incident.consecutiveFailures };
  }
  return { profileId: incident.profileId, issue: incident.issue, currentCount: incident.currentCount,
    removeCount: incident.removeCount, retainedCount: incident.retainedCount,
    ...(incident.trendDelta === null ? {} : { trendDelta: incident.trendDelta }) };
}
