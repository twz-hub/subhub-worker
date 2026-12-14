import { READ_SOFT_LIMIT, WRITE_SOFT_LIMIT, type Usage } from './cloud-runtime';
import type { OperationsPolicy } from './operations-observability';
import type { UsageRollup } from './usage-rollup';
import { PublicError } from './util';

export type CapacityResourceId = 'd1_reads' | 'd1_writes';
export type CapacityLevel = 'normal' | 'warning' | 'critical';
export type CapacityAction = 'acknowledge' | 'silence' | 'resume';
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
  outcome: 'opened' | 'escalated' | 'resolved' | 'suggested' | 'acknowledged' | 'silenced' | 'resumed';
  fromLimit?: number;
  recommendedLimit?: number;
}

export interface CapacityAlertState {
  version: 2;
  sequence: number;
  executionSequence: number;
  incidents: CapacityIncident[];
  history: CapacityHistoryEntry[];
  executions: CapacityExecutionRecord[];
}

const RESOURCE_IDS: CapacityResourceId[] = ['d1_reads', 'd1_writes'];
const MAX_INCIDENTS = 64;
const MAX_HISTORY = 180;
const MAX_EXECUTIONS = 256;
const MAX_SILENCE_MINUTES = 7 * 24 * 60;
const executionOutcomes: Record<CapacityExecutionAction, CapacityExecutionRecord['outcome']> = {
  acknowledge: 'acknowledged', silence: 'silenced', resume: 'resumed', incident_opened: 'opened',
  incident_escalated: 'escalated', incident_resolved: 'resolved', scale_recommendation: 'suggested',
};
const validResource = (value: unknown): value is CapacityResourceId => RESOURCE_IDS.includes(value as CapacityResourceId);
const validLevel = (value: unknown): value is CapacityLevel => value === 'normal' || value === 'warning' || value === 'critical';
const validTimestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
const validCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;
const validLimit = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000_000;

function finitePercent(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1000, value)) : 0;
}

export function normalizeCapacityAlertState(input: unknown, nowMs = Date.now()): CapacityAlertState {
  const state: CapacityAlertState = { version: 2, sequence: 0, executionSequence: 0, incidents: [], history: [], executions: [] };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 && raw.version !== 2) return state;
  state.sequence = validCount(raw.sequence) ? Number(raw.sequence) : 0;
  const seen = new Set<string>();
  if (Array.isArray(raw.incidents)) for (const value of raw.incidents.slice(-MAX_INCIDENTS * 2)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    if (typeof row.id !== 'string' || !/^[a-z0-9_-]{1,96}$/.test(row.id) || seen.has(row.id) ||
        !validResource(row.resource) || (row.level !== 'warning' && row.level !== 'critical') ||
        !validTimestamp(row.openedAt) || !validTimestamp(row.updatedAt) || row.updatedAt < row.openedAt ||
        typeof row.lastPercent !== 'number' || !Number.isFinite(row.lastPercent) ||
        row.acknowledgedAt !== null && !validTimestamp(row.acknowledgedAt) ||
        row.silencedUntil !== null && !validTimestamp(row.silencedUntil) ||
        row.resolvedAt !== null && !validTimestamp(row.resolvedAt)) continue;
    if (row.resolvedAt !== null && Number(row.resolvedAt) > nowMs + 86_400_000) continue;
    seen.add(row.id);
    state.incidents.push({ id: row.id, resource: row.resource, level: row.level as 'warning' | 'critical',
      openedAt: Number(row.openedAt), updatedAt: Number(row.updatedAt), lastPercent: finitePercent(row.lastPercent),
      acknowledgedAt: row.acknowledgedAt === null ? null : Number(row.acknowledgedAt),
      silencedUntil: row.silencedUntil === null ? null : Number(row.silencedUntil),
      resolvedAt: row.resolvedAt === null ? null : Number(row.resolvedAt) });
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
    const idMatch = typeof row.id === 'string' ? /^execution-([1-9]\d{0,15})$/.exec(row.id) : null;
    const executionId = idMatch ? Number(idMatch[1]) : NaN;
    if (!Number.isSafeInteger(executionId) || executionId < 1 || !validTimestamp(row.at) ||
        typeof row.incidentId !== 'string' || !/^[a-z0-9_-]{1,96}$/.test(row.incidentId) ||
        !validResource(row.resource) || typeof action !== 'string' || !Object.hasOwn(executionOutcomes, action) ||
        row.outcome !== executionOutcomes[action] || seenExecutions.has(executionId)) continue;
    if (action === 'scale_recommendation' && (!validLimit(row.fromLimit) || !validLimit(row.recommendedLimit) ||
        row.recommendedLimit <= row.fromLimit)) continue;
    const id = `execution-${executionId}`;
    seenExecutions.add(executionId);
    state.executions.push({ id, at: Number(row.at), action, incidentId: row.incidentId,
      resource: row.resource, outcome: executionOutcomes[action],
      ...(action === 'scale_recommendation' ? { fromLimit: Number(row.fromLimit), recommendedLimit: Number(row.recommendedLimit) } : {}) });
    state.executionSequence = Math.max(state.executionSequence, executionId);
  }
  state.executions.sort((left, right) => Number(left.id.slice('execution-'.length)) - Number(right.id.slice('execution-'.length)));
  state.executions = state.executions.slice(-MAX_EXECUTIONS);
  state.executionSequence = Math.max(state.executionSequence, validCount(raw.executionSequence) ? Number(raw.executionSequence) : 0);
  return state;
}

function appendExecution(state: CapacityAlertState, incident: CapacityIncident, action: CapacityExecutionAction,
  at: number, limits?: { fromLimit: number; recommendedLimit: number }) {
  if (state.executionSequence >= Number.MAX_SAFE_INTEGER) return;
  state.executions.push({ id: `execution-${++state.executionSequence}`, at, action, incidentId: incident.id,
    resource: incident.resource, outcome: executionOutcomes[action], ...limits });
  state.executions = state.executions.slice(-MAX_EXECUTIONS);
}

export function capacityResources(usage: Usage, policy: OperationsPolicy): CapacityResource[] {
  const definitions: Array<{ id: CapacityResourceId; observed: number; limit: number }> = [
    { id: 'd1_reads', observed: usage.rows_read, limit: READ_SOFT_LIMIT },
    { id: 'd1_writes', observed: usage.rows_written, limit: WRITE_SOFT_LIMIT },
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
  let state = normalizeCapacityAlertState(input, nowMs);
  const incidents = [...state.incidents];
  for (const resource of resources) {
    const activeIndex = incidents.findIndex(row => row.resource === resource.id && row.resolvedAt === null);
    if (resource.level === 'normal') {
      if (activeIndex >= 0) {
        const incident = incidents[activeIndex];
        incidents[activeIndex] = { ...incident, updatedAt: nowMs, resolvedAt: nowMs, silencedUntil: null };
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
      ...(escalated ? { acknowledgedAt: null, silencedUntil: null } : {}) };
    if (escalated) appendExecution(state, current, 'incident_escalated', nowMs);
  }
  state = { ...state, incidents: incidents.slice(-MAX_INCIDENTS) };
  return updateHistory(state, resources, dayFrom(nowMs));
}

function p90(values: number[]) {
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)] : null;
}

export function capacitySuggestions(rollup: UsageRollup, policy: OperationsPolicy, nowMs = Date.now()) {
  const days = rollup.days.slice(-30);
  return RESOURCE_IDS.map(resource => {
    const limit = resource === 'd1_reads' ? READ_SOFT_LIMIT : WRITE_SOFT_LIMIT;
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

export function applyCapacityAction(input: unknown, action: CapacityAction, id: string, minutes: unknown, nowMs = Date.now()): CapacityAlertState {
  const state = normalizeCapacityAlertState(input, nowMs);
  if (!/^[a-z0-9_-]{1,96}$/.test(id)) throw new PublicError('容量告警编号无效');
  const index = state.incidents.findIndex(row => row.id === id && row.resolvedAt === null);
  if (index < 0) throw new PublicError('容量告警不存在或已恢复');
  const current = state.incidents[index];
  if (action === 'acknowledge') {
    if (current.acknowledgedAt !== null) throw new PublicError('容量告警已经确认');
    state.incidents[index] = { ...current, acknowledgedAt: nowMs, updatedAt: nowMs };
  } else if (action === 'silence') {
    if (!Number.isSafeInteger(minutes) || Number(minutes) < 1 || Number(minutes) > MAX_SILENCE_MINUTES) throw new PublicError('容量告警静默时长无效');
    state.incidents[index] = { ...current, silencedUntil: nowMs + Number(minutes) * 60_000, updatedAt: nowMs };
  } else if (action === 'resume') {
    if (current.silencedUntil === null || current.silencedUntil <= nowMs) throw new PublicError('容量告警当前未静默');
    state.incidents[index] = { ...current, silencedUntil: null, updatedAt: nowMs };
  } else throw new PublicError('容量告警操作无效');
  appendExecution(state, current, action, nowMs);
  return state;
}

function recommendScaleUps(state: CapacityAlertState, usage: Usage, rollup: UsageRollup, nowMs: number) {
  const active = state.incidents.filter(incident => incident.resolvedAt === null);
  const days = rollup.days.slice(-30);
  const recommendations = active.map(incident => {
    const currentLimit = incident.resource === 'd1_reads' ? READ_SOFT_LIMIT : WRITE_SOFT_LIMIT;
    const observed = incident.resource === 'd1_reads' ? usage.rows_read : usage.rows_written;
    const historical = days.map(day => incident.resource === 'd1_reads' ? day.rows_read : day.rows_written)
      .filter(value => Number.isSafeInteger(value) && value >= 0);
    const historicalP90 = historical.length >= 3 ? p90(historical) : null;
    const reserveBasis = Math.max(observed, historicalP90 ?? 0, currentLimit);
    const unit = incident.resource === 'd1_reads' ? 100_000 : 1000;
    const recommendedLimit = Math.ceil(reserveBasis * 1.2 / unit) * unit;
    if (!validLimit(recommendedLimit) || recommendedLimit <= currentLimit) return null;
    const previous = [...state.executions].reverse().find(record => record.action === 'scale_recommendation' && record.incidentId === incident.id);
    if (previous?.recommendedLimit !== recommendedLimit || previous.fromLimit !== currentLimit) {
      appendExecution(state, incident, 'scale_recommendation', nowMs, { fromLimit: currentLimit, recommendedLimit });
    }
    return { incidentId: incident.id, resource: incident.resource, level: incident.level, observed, currentApplicationLimit: currentLimit,
      recommendedApplicationLimit: recommendedLimit, additionalRowsPerDay: recommendedLimit - currentLimit,
      headroomPercent: 20, historicalDays: historical.length, historicalP90,
      basis: historical.length >= 3 ? 'max_current_and_p90_usage' as const : 'current_usage_only' as const,
      scope: 'application_guard_only' as const, automaticScaling: false as const,
      requiresOperatorReview: true as const };
  }).filter((item): item is NonNullable<typeof item> => item !== null);
  return recommendations;
}

function incidentView(incident: CapacityIncident, nowMs: number) {
  const silenced = incident.silencedUntil !== null && incident.silencedUntil > nowMs;
  return { ...incident, status: silenced ? 'silenced' as const : incident.acknowledgedAt !== null ? 'acknowledged' as const : 'open' as const,
    silencedUntil: silenced ? new Date(incident.silencedUntil!).toISOString() : null,
    openedAt: new Date(incident.openedAt).toISOString(), updatedAt: new Date(incident.updatedAt).toISOString(),
    resolvedAt: incident.resolvedAt === null ? null : new Date(incident.resolvedAt).toISOString() };
}

export function capacityAlertView(input: unknown, usage: Usage, rollup: UsageRollup, policy: OperationsPolicy, nowMs = Date.now()) {
  const resources = capacityResources(usage, policy);
  const state = refreshCapacityAlerts(input, resources, nowMs);
  const active = state.incidents.filter(row => row.resolvedAt === null).map(row => incidentView(row, nowMs));
  const scaleRecommendations = recommendScaleUps(state, usage, rollup, nowMs);
  return { version: 2, scope: 'coordinator_d1_capacity_incidents', generatedAt: nowMs, day: usage.day,
    resources, incidents: active, history: state.history.slice(-60), suggestions: capacitySuggestions(rollup, policy, nowMs),
    scaleRecommendations, executions: state.executions.slice(-100), state };
}
