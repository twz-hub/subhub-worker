import { DEFAULT_D1_LIMITS, MAX_D1_LIMITS, type D1SoftLimits, type Usage } from './cloud-runtime';
import type { OperationsPolicy } from './operations-observability';
import type { UsageRollup } from './usage-rollup';
import { PublicError } from './util';

export type CapacityResourceId = 'd1_reads' | 'd1_writes';
export type CapacityLevel = 'normal' | 'warning' | 'critical';
export type CapacityAction = 'acknowledge' | 'silence' | 'resume' | 'apply_scale' | 'rollback';
export type CapacityExecutionAction = CapacityAction | 'incident_opened' | 'incident_escalated' |
  'incident_resolved' | 'scale_recommendation';

export interface CapacityResource {
  id: CapacityResourceId;
  observed: number;
  limit: number;
  usagePercent: number;
  level: CapacityLevel;
  remaining: number;
}

export interface CapacityIncident {
  id: string;
  resource: CapacityResourceId;
  level: Exclude<CapacityLevel, 'normal'>;
  openedAt: number;
  updatedAt: number;
  lastPercent: number;
  acknowledgedAt: number | null;
  silencedUntil: number | null;
  resolvedAt: number | null;
  undo?: { executionId: string; acknowledgedAt: number | null; silencedUntil: number | null };
}

interface CapacityTarget {
  resource: CapacityResourceId;
  executionId: string;
  incidentId: string;
  fromLimit: number;
  limit: number;
}

export interface CapacityHistoryEntry {
  day: string;
  resource: CapacityResourceId;
  warningCount: number;
  criticalCount: number;
  peakPercent: number;
  lastLevel: CapacityLevel;
}

export interface CapacityExecutionRecord {
  id: string;
  at: number;
  action: CapacityExecutionAction;
  incidentId: string;
  resource: CapacityResourceId;
  outcome: 'opened' | 'escalated' | 'resolved' | 'suggested' | 'acknowledged' | 'silenced' | 'resumed' | 'applied' | 'rolled_back';
  fromLimit?: number;
  recommendedLimit?: number;
  toLimit?: number;
  sourceExecutionId?: string;
}

export interface CapacityAlertState {
  version: 2;
  revision: number;
  sequence: number;
  executionSequence: number;
  incidents: CapacityIncident[];
  history: CapacityHistoryEntry[];
  executions: CapacityExecutionRecord[];
  targets: CapacityTarget[];
}

const RESOURCE_IDS: CapacityResourceId[] = ['d1_reads', 'd1_writes'];
const MAX_INCIDENTS = 64;
const MAX_HISTORY = 180;
const MAX_EXECUTIONS = 256;
const MAX_SILENCE_MINUTES = 7 * 24 * 60;
const executionOutcomes: Record<CapacityExecutionAction, CapacityExecutionRecord['outcome']> = {
  acknowledge: 'acknowledged', silence: 'silenced', resume: 'resumed', incident_opened: 'opened',
  incident_escalated: 'escalated', incident_resolved: 'resolved', scale_recommendation: 'suggested',
  apply_scale: 'applied', rollback: 'rolled_back',
};
const limitKeys = { d1_reads: 'rows_read', d1_writes: 'rows_written' } as const;
const validExecutionId = (value: unknown): value is string => typeof value === 'string' && /^execution-[1-9]\d{0,15}$/.test(value) &&
  Number.isSafeInteger(Number(value.slice('execution-'.length)));
const validResource = (value: unknown): value is CapacityResourceId => RESOURCE_IDS.includes(value as CapacityResourceId);
const validLevel = (value: unknown): value is CapacityLevel => value === 'normal' || value === 'warning' || value === 'critical';
const validTimestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
const validCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;
const validLimit = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000_000;
const validRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= Number.MAX_SAFE_INTEGER;

export class CapacityRevisionConflict extends PublicError {
  constructor(readonly currentRevision: number, readonly retryable: boolean) {
    super(retryable ? '容量处置版本冲突，请刷新后重试' : '容量处置版本冲突，原操作已不可用');
  }
}

function validTarget(resource: CapacityResourceId, from: unknown, to: unknown) {
  const key = limitKeys[resource];
  return from === DEFAULT_D1_LIMITS[key] && validLimit(to) && to > DEFAULT_D1_LIMITS[key] && to <= MAX_D1_LIMITS[key];
}

export function capacityLimits(state: CapacityAlertState): D1SoftLimits {
  const limits: D1SoftLimits = { ...DEFAULT_D1_LIMITS };
  for (const target of state.targets) limits[limitKeys[target.resource]] = target.limit;
  return limits;
}

function finitePercent(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1000, value)) : 0;
}

export function normalizeCapacityAlertState(input: unknown, nowMs = Date.now()): CapacityAlertState {
  const state: CapacityAlertState = { version: 2, revision: 0, sequence: 0, executionSequence: 0, incidents: [], history: [], executions: [], targets: [] };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 && raw.version !== 2) return state;
  state.sequence = Number.isSafeInteger(raw.sequence) && Number(raw.sequence) >= 0 ? Number(raw.sequence) : 0;
  const seen = new Set<string>();
  if (Array.isArray(raw.incidents)) for (const value of raw.incidents.slice(-MAX_INCIDENTS * 2)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    if (typeof row.id !== 'string' || !/^[a-z0-9_-]{1,96}$/.test(row.id) || seen.has(row.id) ||
        !validResource(row.resource) || (row.level !== 'warning' && row.level !== 'critical') ||
        !validTimestamp(row.openedAt) || Number(row.openedAt) > nowMs || !validTimestamp(row.updatedAt) ||
        Number(row.updatedAt) > nowMs || row.updatedAt < row.openedAt ||
        typeof row.lastPercent !== 'number' || !Number.isFinite(row.lastPercent) ||
        row.acknowledgedAt !== null && (!validTimestamp(row.acknowledgedAt) || Number(row.acknowledgedAt) > nowMs) ||
        row.silencedUntil !== null && !validTimestamp(row.silencedUntil) ||
        row.resolvedAt !== null && !validTimestamp(row.resolvedAt)) continue;
    if (row.resolvedAt !== null && Number(row.resolvedAt) > nowMs) continue;
    seen.add(row.id);
    const undo = row.undo as CapacityIncident['undo'];
    state.incidents.push({ id: row.id, resource: row.resource, level: row.level as 'warning' | 'critical',
      openedAt: Number(row.openedAt), updatedAt: Number(row.updatedAt), lastPercent: finitePercent(row.lastPercent),
      acknowledgedAt: row.acknowledgedAt === null ? null : Number(row.acknowledgedAt),
      silencedUntil: row.silencedUntil === null ? null : Number(row.silencedUntil),
      resolvedAt: row.resolvedAt === null ? null : Number(row.resolvedAt),
      ...(raw.version === 2 && row.resolvedAt === null && undo && validExecutionId(undo.executionId) &&
        (undo.acknowledgedAt === null || validTimestamp(undo.acknowledgedAt) && Number(undo.acknowledgedAt) <= nowMs) &&
        (undo.silencedUntil === null || validTimestamp(undo.silencedUntil)) ? { undo: { executionId: undo.executionId,
          acknowledgedAt: undo.acknowledgedAt, silencedUntil: undo.silencedUntil } } : {}) });
    state.sequence = Math.max(state.sequence, Number(row.id.match(/-(\d+)$/)?.[1] || 0));
  }
  if (Array.isArray(raw.history)) for (const value of raw.history.slice(-MAX_HISTORY * 2)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    if (typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !validResource(row.resource) ||
        !validCount(row.warningCount) || !validCount(row.criticalCount) || typeof row.peakPercent !== 'number' ||
        !Number.isFinite(row.peakPercent) || !validLevel(row.lastLevel)) continue;
    state.history.push({ day: row.day, resource: row.resource, warningCount: Number(row.warningCount),
      criticalCount: Number(row.criticalCount), peakPercent: finitePercent(row.peakPercent), lastLevel: row.lastLevel });
  }
  state.incidents = state.incidents.slice(-MAX_INCIDENTS);
  state.history = state.history.slice(-MAX_HISTORY);
  const seenExecutions = new Set<number>();
  if (raw.version === 2 && Array.isArray(raw.executions)) for (const value of raw.executions.slice(-MAX_EXECUTIONS * 2)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const action = row.action as CapacityExecutionAction;
    const executionId = validExecutionId(row.id) ? Number(row.id.slice('execution-'.length)) : NaN;
    if (!Number.isSafeInteger(executionId) || executionId < 1 || !validTimestamp(row.at) || Number(row.at) > nowMs ||
        typeof row.incidentId !== 'string' || !/^[a-z0-9_-]{1,96}$/.test(row.incidentId) ||
        !validResource(row.resource) || typeof action !== 'string' || !Object.hasOwn(executionOutcomes, action) ||
        row.outcome !== executionOutcomes[action] || seenExecutions.has(executionId)) continue;
    if (action === 'scale_recommendation' && (!validLimit(row.fromLimit) || !validLimit(row.recommendedLimit) ||
        row.recommendedLimit <= row.fromLimit)) continue;
    const linked = action === 'apply_scale' || action === 'rollback';
    if (linked && (!validExecutionId(row.sourceExecutionId) || Number(row.sourceExecutionId.slice(10)) >= executionId)) continue;
    if (action === 'apply_scale' && !validTarget(row.resource, row.fromLimit, row.toLimit)) continue;
    if (action === 'rollback' && (row.fromLimit !== undefined || row.toLimit !== undefined) &&
        !validTarget(row.resource, row.toLimit, row.fromLimit)) continue;
    const id = `execution-${executionId}`;
    seenExecutions.add(executionId);
    state.executions.push({ id, at: Number(row.at), action, incidentId: row.incidentId,
      resource: row.resource, outcome: executionOutcomes[action],
      ...(linked ? { sourceExecutionId: String(row.sourceExecutionId) } : {}),
      ...(linked && row.toLimit !== undefined ? { fromLimit: Number(row.fromLimit), toLimit: Number(row.toLimit) } : {}),
      ...(action === 'scale_recommendation' ? { fromLimit: Number(row.fromLimit), recommendedLimit: Number(row.recommendedLimit) } : {}) });
    state.executionSequence = Math.max(state.executionSequence, executionId);
  }
  state.executions.sort((left, right) => Number(left.id.slice('execution-'.length)) - Number(right.id.slice('execution-'.length)));
  state.executions = state.executions.slice(-MAX_EXECUTIONS);
  if (Number.isSafeInteger(raw.executionSequence)) state.executionSequence = Math.max(state.executionSequence, Number(raw.executionSequence));
  state.revision = Math.max(state.executionSequence, raw.version === 2 && validRevision(raw.revision) ? raw.revision : 0);
  if (raw.version === 2 && Array.isArray(raw.targets)) for (const target of raw.targets.slice(0, RESOURCE_IDS.length)) {
    if (!target || !validResource(target.resource) || !validExecutionId(target.executionId) ||
        typeof target.incidentId !== 'string' || !/^d1_(reads|writes)-[1-9]\d{0,15}$/.test(target.incidentId) ||
        !target.incidentId.startsWith(target.resource + '-') || !validTarget(target.resource, target.fromLimit, target.limit) ||
        state.targets.some(item => item.resource === target.resource || item.executionId === target.executionId)) continue;
    const sequence = Number(target.executionId.slice(10));
    if (sequence > state.executionSequence) continue;
    const record = state.executions.find(item => item.id === target.executionId);
    if (record ? record.action !== 'apply_scale' || record.resource !== target.resource || record.toLimit !== target.limit ||
        record.incidentId !== target.incidentId : !state.executions.length || sequence >= Number(state.executions[0].id.slice(10))) continue;
    if (state.executions.some(item => item.action === 'rollback' && item.sourceExecutionId === target.executionId)) continue;
    state.targets.push({ executionId: target.executionId, incidentId: target.incidentId, resource: target.resource,
      fromLimit: target.fromLimit, limit: target.limit });
  }
  return state;
}

function appendExecution(state: CapacityAlertState, incident: Pick<CapacityIncident, 'id' | 'resource'>, action: CapacityExecutionAction,
  at: number, details?: Pick<CapacityExecutionRecord, 'fromLimit' | 'recommendedLimit' | 'toLimit' | 'sourceExecutionId'>) {
  if (state.executionSequence >= Number.MAX_SAFE_INTEGER || state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('容量处置记录编号已耗尽');
  const id = `execution-${++state.executionSequence}`;
  state.revision++;
  state.executions.push({ id, at, action, incidentId: incident.id,
    resource: incident.resource, outcome: executionOutcomes[action], ...details });
  state.executions = state.executions.slice(-MAX_EXECUTIONS);
  return id;
}

export function capacityResources(usage: Usage, policy: OperationsPolicy, limits: D1SoftLimits = DEFAULT_D1_LIMITS): CapacityResource[] {
  const definitions: Array<{ id: CapacityResourceId; observed: number; limit: number }> = [
    { id: 'd1_reads', observed: usage.rows_read, limit: limits.rows_read },
    { id: 'd1_writes', observed: usage.rows_written, limit: limits.rows_written },
  ];
  return definitions.map(resource => {
    const usagePercent = Math.floor(resource.observed * 1000 / resource.limit) / 10;
    const level: CapacityLevel = usagePercent >= policy.criticalPercent ? 'critical' :
      usagePercent >= policy.warningPercent ? 'warning' : 'normal';
    return { ...resource, usagePercent, level, remaining: Math.max(0, resource.limit - resource.observed) };
  });
}

function dayFrom(nowMs: number) { return new Date(nowMs).toISOString().slice(0, 10); }

function updateHistory(state: CapacityAlertState, resources: CapacityResource[], day: string): CapacityAlertState {
  const history = [...state.history];
  for (const resource of resources) {
    const index = history.findIndex(row => row.day === day && row.resource === resource.id);
    if (resource.level === 'normal') {
      if (index >= 0 && history[index].lastLevel !== 'normal') history[index] = { ...history[index], lastLevel: 'normal' };
      continue;
    }
    const previous = index >= 0 ? history[index] : { day, resource: resource.id, warningCount: 0, criticalCount: 0,
      peakPercent: 0, lastLevel: 'normal' as const };
    const changed = previous.lastLevel !== resource.level;
    const next = { ...previous, warningCount: previous.warningCount + Number(changed && resource.level === 'warning'),
      criticalCount: previous.criticalCount + Number(changed && resource.level === 'critical'),
      peakPercent: Math.max(previous.peakPercent, resource.usagePercent), lastLevel: resource.level };
    if (index >= 0) history[index] = next;
    else history.push(next);
  }
  return { ...state, history: history.sort((left, right) => left.day.localeCompare(right.day) || left.resource.localeCompare(right.resource)).slice(-MAX_HISTORY) };
}

export function refreshCapacityAlerts(input: unknown, resources: CapacityResource[], nowMs = Date.now()): CapacityAlertState {
  return updateIncidents(normalizeCapacityAlertState(input, nowMs), resources, nowMs);
}

function updateIncidents(state: CapacityAlertState, resources: CapacityResource[], nowMs: number) {
  const previousIncidents = JSON.stringify(state.incidents);
  const previousHistory = JSON.stringify(state.history);
  const previousRevision = state.revision;
  const incidents = [...state.incidents];
  for (const resource of resources) {
    const activeIndex = incidents.findIndex(row => row.resource === resource.id && row.resolvedAt === null);
    if (resource.level === 'normal') {
      if (activeIndex >= 0) {
        const incident = incidents[activeIndex];
        incidents[activeIndex] = { ...incident, updatedAt: nowMs, resolvedAt: nowMs, silencedUntil: null, undo: undefined };
        appendExecution(state, incident, 'incident_resolved', nowMs);
      }
      continue;
    }
    if (activeIndex < 0) {
      state.sequence = Math.min(Number.MAX_SAFE_INTEGER, state.sequence + 1);
      const incident: CapacityIncident = { id: `${resource.id}-${state.sequence}`, resource: resource.id, level: resource.level,
        openedAt: nowMs, updatedAt: nowMs, lastPercent: resource.usagePercent,
        acknowledgedAt: null, silencedUntil: null, resolvedAt: null };
      incidents.push(incident);
      appendExecution(state, incident, 'incident_opened', nowMs);
      continue;
    }
    const current = incidents[activeIndex];
    const escalated = current.level !== 'critical' && resource.level === 'critical';
    const changed = current.level !== resource.level || current.lastPercent !== resource.usagePercent;
    if (changed) incidents[activeIndex] = { ...current, level: resource.level, updatedAt: nowMs, lastPercent: resource.usagePercent,
      ...(escalated ? { acknowledgedAt: null, silencedUntil: null, undo: undefined } : {}) };
    if (escalated) appendExecution(state, current, 'incident_escalated', nowMs);
  }
  state = { ...state, incidents: incidents.slice(-MAX_INCIDENTS) };
  const updated = updateHistory(state, resources, dayFrom(nowMs));
  if (updated.revision === previousRevision &&
      (JSON.stringify(updated.incidents) !== previousIncidents || JSON.stringify(updated.history) !== previousHistory)) {
    if (updated.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('容量处置版本号已耗尽');
    updated.revision++;
  }
  return updated;
}

function p90(values: number[]) {
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)] : null;
}

export function capacitySuggestions(rollup: UsageRollup, policy: OperationsPolicy, nowMs = Date.now(), limits: D1SoftLimits = DEFAULT_D1_LIMITS) {
  const days = rollup.days.slice(-30);
  return RESOURCE_IDS.map(resource => {
    const limit = limits[limitKeys[resource]];
    const values = days.map(day => (resource === 'd1_reads' ? day.rows_read : day.rows_written) * 100 / limit);
    const peak = p90(values);
    const enoughDays = values.length >= 3;
    const recommendedWarningPercent = !enoughDays || peak === null ? null :
      Math.max(50, Math.min(95, policy.criticalPercent - 1, Math.ceil(peak + 5)));
    const recommendedCriticalPercent = !enoughDays || peak === null ? null :
      Math.max(policy.criticalPercent, Math.min(100, Math.ceil(peak + 15)));
    return { resource, observedDays: values.length, p90UsagePercent: peak === null ? null : Math.round(peak * 10) / 10,
      currentWarningPercent: policy.warningPercent, currentCriticalPercent: policy.criticalPercent,
      recommendedWarningPercent, recommendedCriticalPercent,
      actionable: enoughDays && ((recommendedWarningPercent !== null && recommendedWarningPercent !== policy.warningPercent) ||
        (recommendedCriticalPercent !== null && recommendedCriticalPercent !== policy.criticalPercent)),
      rationale: values.length < 3 ? '至少需要 3 个有观测的 UTC 日后才提供建议' :
        '建议基于最近观测日 P90 并保留安全余量，不会自动修改阈值' };
  });
}

function latestScaleDecision(state: CapacityAlertState, id: string) {
  return [...state.executions].reverse().find(record => record.incidentId === id &&
    (record.action === 'scale_recommendation' || record.action === 'apply_scale' || record.action === 'rollback' && record.toLimit !== undefined));
}

function applyScale(state: CapacityAlertState, id: string, limit: unknown, nowMs: number) {
  const record = state.executions.find(item => item.id === id && item.action === 'scale_recommendation');
  const incident = record && state.incidents.find(row => row.id === record.incidentId && row.resource === record.resource && row.resolvedAt === null);
  if (!record || !incident || !record.recommendedLimit || !record.fromLimit ||
      state.targets.some(target => target.resource === record.resource) ||
      latestScaleDecision(state, incident.id)?.id !== id) throw new PublicError('扩容建议已失效，请重新查询');
  const expected = Math.min(MAX_D1_LIMITS[limitKeys[incident.resource]], record.recommendedLimit);
  if (limit !== expected || !validTarget(record.resource, record.fromLimit, limit)) throw new PublicError('应用软预算目标无效');
  const executionId = appendExecution(state, incident, 'apply_scale', nowMs,
    { sourceExecutionId: id, fromLimit: record.fromLimit, toLimit: expected });
  state.targets.push({ executionId, incidentId: incident.id, resource: incident.resource, fromLimit: record.fromLimit, limit: expected });
}

function rollbackCapacityAction(state: CapacityAlertState, id: string, nowMs: number) {
  const target = state.targets.find(item => item.executionId === id);
  if (target) {
    state.targets = state.targets.filter(item => item !== target);
    appendExecution(state, { id: target.incidentId, resource: target.resource }, 'rollback', nowMs,
      { sourceExecutionId: id, fromLimit: target.limit, toLimit: target.fromLimit });
    return;
  }
  const incident = state.incidents.find(row => row.undo?.executionId === id && row.resolvedAt === null);
  const record = state.executions.find(item => item.id === id);
  if (!incident?.undo || !record || record.incidentId !== incident.id || record.resource !== incident.resource ||
      !['acknowledge', 'silence', 'resume'].includes(record.action) ||
      (record.action === 'silence' && (incident.silencedUntil ?? 0) <= nowMs) ||
      (record.action === 'resume' && (incident.undo.silencedUntil ?? 0) <= nowMs)) throw new PublicError('处置记录已失效或已撤销');
  incident.acknowledgedAt = incident.undo.acknowledgedAt;
  incident.silencedUntil = (incident.undo.silencedUntil ?? 0) > nowMs ? incident.undo.silencedUntil : null;
  incident.updatedAt = nowMs;
  delete incident.undo;
  appendExecution(state, incident, 'rollback', nowMs, { sourceExecutionId: id });
}

export function applyCapacityAction(input: unknown, action: CapacityAction, id: string, value: unknown,
  nowMs = Date.now(), expectedRevision?: number): CapacityAlertState {
  const snapshot = normalizeCapacityAlertState(input, nowMs);
  const currentRevision = snapshot.revision;
  const stale = expectedRevision !== undefined && expectedRevision !== currentRevision;
  try {
    prepareCapacityChange(snapshot, action, id, value, nowMs);
  } catch (error) {
    if (stale && error instanceof PublicError) throw new CapacityRevisionConflict(currentRevision, false);
    throw error;
  }
  if (stale) throw new CapacityRevisionConflict(currentRevision, true);
  return snapshot;
}

function prepareCapacityChange(state: CapacityAlertState, action: CapacityAction, id: string, value: unknown, nowMs: number) {
  if (!/^[a-z0-9_-]{1,96}$/.test(id)) throw new PublicError('容量告警编号无效');
  if (action === 'apply_scale' || action === 'rollback') {
    if (action === 'apply_scale') applyScale(state, id, value, nowMs);
    else rollbackCapacityAction(state, id, nowMs);
    return;
  }
  if (action === 'silence' && (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > MAX_SILENCE_MINUTES)) {
    throw new PublicError('容量告警静默时长无效');
  }
  const index = state.incidents.findIndex(row => row.id === id && row.resolvedAt === null);
  if (index < 0) throw new PublicError('容量告警不存在或已恢复');
  const current = state.incidents[index];
  if (action === 'acknowledge') {
    if (current.acknowledgedAt !== null) throw new PublicError('容量告警已经确认');
    state.incidents[index] = { ...current, acknowledgedAt: nowMs, updatedAt: nowMs };
  } else if (action === 'silence') {
    state.incidents[index] = { ...current, silencedUntil: nowMs + Number(value) * 60_000, updatedAt: nowMs };
  } else if (action === 'resume') {
    if (current.silencedUntil === null || current.silencedUntil <= nowMs) throw new PublicError('容量告警当前未静默');
    state.incidents[index] = { ...current, silencedUntil: null, updatedAt: nowMs };
  } else throw new PublicError('容量告警操作无效');
  const executionId = appendExecution(state, current, action, nowMs);
  state.incidents[index].undo = { executionId, acknowledgedAt: current.acknowledgedAt, silencedUntil: current.silencedUntil };
}

function recommendScaleUps(state: CapacityAlertState, usage: Usage, rollup: UsageRollup, nowMs: number) {
  const active = state.incidents.filter(incident => incident.resolvedAt === null);
  const days = rollup.days.slice(-30);
  const recommendations = active.map(incident => {
    if (state.targets.some(target => target.resource === incident.resource)) return null;
    const currentLimit = DEFAULT_D1_LIMITS[limitKeys[incident.resource]];
    const observed = incident.resource === 'd1_reads' ? usage.rows_read : usage.rows_written;
    const historical = days.map(day => incident.resource === 'd1_reads' ? day.rows_read : day.rows_written)
      .filter(value => Number.isSafeInteger(value) && value >= 0);
    const historicalP90 = historical.length >= 3 ? p90(historical) : null;
    const reserveBasis = Math.max(observed, historicalP90 ?? 0, currentLimit);
    const unit = incident.resource === 'd1_reads' ? 100_000 : 1000;
    const recommendedLimit = Math.ceil(reserveBasis * 1.2 / unit) * unit;
    if (!validLimit(recommendedLimit) || recommendedLimit <= currentLimit) return null;
    const previous = latestScaleDecision(state, incident.id);
    const executionId = previous?.recommendedLimit === recommendedLimit && previous.fromLimit === currentLimit ? previous.id :
      appendExecution(state, incident, 'scale_recommendation', nowMs, { fromLimit: currentLimit, recommendedLimit });
    return { incidentId: incident.id, executionId, applicableLimit: Math.min(recommendedLimit, MAX_D1_LIMITS[limitKeys[incident.resource]]),
      resource: incident.resource, level: incident.level, observed, currentApplicationLimit: currentLimit,
      recommendedApplicationLimit: recommendedLimit, additionalRowsPerDay: recommendedLimit - currentLimit,
      headroomPercent: 20, historicalDays: historical.length, historicalP90,
      basis: historical.length >= 3 ? 'max_current_and_p90_usage' as const : 'current_usage_only' as const,
      scope: 'application_guard_only' as const, automaticScaling: false as const,
      requiresOperatorReview: true as const };
  }).filter((item): item is NonNullable<typeof item> => item !== null);
  return recommendations;
}

function incidentView({ undo, ...incident }: CapacityIncident, nowMs: number) {
  const silenced = incident.silencedUntil !== null && incident.silencedUntil > nowMs;
  return { ...incident, lastActionId: undo?.executionId ?? null,
    status: silenced ? 'silenced' as const : incident.acknowledgedAt !== null ? 'acknowledged' as const : 'open' as const,
    silencedUntil: silenced ? new Date(incident.silencedUntil!).toISOString() : null,
    openedAt: new Date(incident.openedAt).toISOString(), updatedAt: new Date(incident.updatedAt).toISOString(),
    resolvedAt: incident.resolvedAt === null ? null : new Date(incident.resolvedAt).toISOString() };
}

export function capacityAlertView(input: unknown, usage: Usage, rollup: UsageRollup, policy: OperationsPolicy, nowMs = Date.now()) {
  const normalized = normalizeCapacityAlertState(input, nowMs);
  const limits = capacityLimits(normalized);
  const resources = capacityResources(usage, policy, limits);
  const state = updateIncidents(normalized, resources, nowMs);
  const active = state.incidents.filter(row => row.resolvedAt === null).map(row => incidentView(row, nowMs));
  const scaleRecommendations = recommendScaleUps(state, usage, rollup, nowMs);
  state.revision = Math.max(state.revision, state.executionSequence);
  return { version: 2, revision: state.revision, scope: 'coordinator_d1_capacity_incidents', generatedAt: nowMs, day: usage.day,
    resources, targets: state.targets, incidents: active, history: state.history.slice(-60), suggestions: capacitySuggestions(rollup, policy, nowMs, limits),
    scaleRecommendations, executions: state.executions.slice(-100), state };
}
