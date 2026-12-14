import { READ_SOFT_LIMIT, WRITE_SOFT_LIMIT, type Usage } from './cloud-runtime';
import type { OperationsPolicy } from './operations-observability';
import type { UsageRollup } from './usage-rollup';
import { PublicError } from './util';

export type CapacityResourceId = 'd1_reads' | 'd1_writes';
export type CapacityLevel = 'normal' | 'warning' | 'critical';
export type CapacityAction = 'acknowledge' | 'silence' | 'resume';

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

export interface CapacityAlertState {
  version: 1;
  sequence: number;
  incidents: CapacityIncident[];
  history: CapacityHistoryEntry[];
}

const RESOURCE_IDS: CapacityResourceId[] = ['d1_reads', 'd1_writes'];
const MAX_INCIDENTS = 64;
const MAX_HISTORY = 180;
const MAX_SILENCE_MINUTES = 7 * 24 * 60;
const validResource = (value: unknown): value is CapacityResourceId => RESOURCE_IDS.includes(value as CapacityResourceId);
const validLevel = (value: unknown): value is CapacityLevel => value === 'normal' || value === 'warning' || value === 'critical';
const validTimestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
const validCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;

function finitePercent(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1000, value)) : 0;
}

export function normalizeCapacityAlertState(input: unknown, nowMs = Date.now()): CapacityAlertState {
  const state: CapacityAlertState = { version: 1, sequence: 0, incidents: [], history: [] };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1) return state;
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
  return state;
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
      if (activeIndex >= 0) incidents[activeIndex] = { ...incidents[activeIndex], updatedAt: nowMs, resolvedAt: nowMs,
        silencedUntil: null };
      continue;
    }
    if (activeIndex < 0) {
      state.sequence = Math.min(Number.MAX_SAFE_INTEGER, state.sequence + 1);
      incidents.push({ id: `${resource.id}-${state.sequence}`, resource: resource.id, level: resource.level,
        openedAt: nowMs, updatedAt: nowMs, lastPercent: resource.usagePercent,
        acknowledgedAt: null, silencedUntil: null, resolvedAt: null });
      continue;
    }
    const current = incidents[activeIndex];
    const escalated = current.level !== 'critical' && resource.level === 'critical';
    incidents[activeIndex] = { ...current, level: resource.level, updatedAt: nowMs, lastPercent: resource.usagePercent,
      ...(escalated ? { acknowledgedAt: null, silencedUntil: null } : {}) };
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
  return state;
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
  return { version: 1, scope: 'coordinator_d1_capacity_incidents', generatedAt: nowMs, day: usage.day,
    resources, incidents: active, history: state.history.slice(-60), suggestions: capacitySuggestions(rollup, policy, nowMs), state };
}
