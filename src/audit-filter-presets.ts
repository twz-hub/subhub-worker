import { AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, auditTimeRange, isAuditedAction, isAuditedActionPrefix,
  normalizeAuditLog } from './audit-log';
import { PublicError } from './util';

export const AUDIT_FILTER_PRESET_LIMITS = Object.freeze({ presets: 24, idLength: 64, nameLength: 80, lookbackDays: 7,
  bundleBytes: 16 * 1024, historyEntries: 256 });

export type AuditFilterOutcome = 'success' | 'rejected' | 'failed';
export type AuditFilterStatusClass = '2xx' | '3xx' | '4xx' | '5xx';
export type AuditFilterPresetDimension = 'action' | 'outcome' | 'status' | 'window';

export interface AuditFilterPresetFilters {
  action: string | null;
  actionPrefix: string | null;
  outcome: AuditFilterOutcome | null;
  status: number | null;
  statusClass: AuditFilterStatusClass | null;
  lookbackDays: number | null;
}

export interface AuditFilterPreset {
  id: string;
  name: string;
  filters: AuditFilterPresetFilters;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AuditFilterPresetsState {
  version: 2;
  revision: number;
  presets: AuditFilterPreset[];
  history: AuditFilterPresetHistoryEntry[];
  historyTruncatedBefore: number | null;
}

export interface AuditFilterPresetHistoryEntry {
  id: string;
  stateRevision: number;
  action: 'baseline' | 'created' | 'updated' | 'deleted' | 'imported' | 'restored';
  recordedAt: number;
  preset: AuditFilterPreset | null;
}

export interface AuditFilterPresetsRead {
  state: AuditFilterPresetsState;
  degraded: boolean;
  migrated: boolean;
}

export interface AuditFilterPresetListQuery {
  q: string | null;
  requires: AuditFilterPresetDimension[] | null;
  excludes: AuditFilterPresetDimension[] | null;
  action: string | null;
  actionPrefix: string | null;
  outcome: AuditFilterOutcome | null;
  status: number | null;
  statusClass: AuditFilterStatusClass | null;
  lookbackDays: number | null;
}

export interface AuditFilterPresetStatisticsQuery {
  presetIds: string[] | null;
  requires: AuditFilterPresetDimension[] | null;
  excludes: AuditFilterPresetDimension[] | null;
  q: string | null;
  minMatchingEntries: number | null;
  minSuccessEntries?: number | null;
  minRejectedEntries?: number | null;
  minFailedEntries?: number | null;
  outcome: AuditFilterOutcome | null;
  statusClass: '2xx' | '3xx' | '4xx' | '5xx' | null;
  status?: number | null;
  minStatusEntries?: number | null;
  trendDays?: number;
  trendOutcome?: AuditFilterOutcome;
  trendDirection?: 'rising' | 'falling' | 'stable' | 'unknown' | null;
  trendThresholdPercentagePoints?: number;
  since: string | null;
  until: string | null;
  compare: 'previous' | null;
  format: 'json' | 'ndjson' | 'csv';
}

type AuditFilterPresetCommand =
  | { action: 'create'; expectedStateRevision: number; id: string; name: string; filters: unknown }
  | { action: 'create-many'; expectedStateRevision: number; confirmed: true;
      presets: { id: string; name: string; filters: unknown }[] }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string; name?: string; filters?: unknown }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string }
  | { action: 'update-many'; expectedStateRevision: number; confirmed: true;
      presets: { id: string; expectedRevision: number; name?: string; filters?: unknown }[] }
  | { action: 'delete-many'; expectedStateRevision: number; confirmed: true;
      presets: { id: string; expectedRevision: number }[] };

export interface AuditFilterPresetRestoreCommand {
  action: 'restore';
  expectedStateRevision: number;
  expectedRevision: number | null;
  targetStateRevision: number;
  id: string;
}

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const legacyStateKeys = new Set(['version', 'revision', 'presets']);
const stateKeys = new Set(['version', 'revision', 'presets', 'history', 'historyTruncatedBefore']);
const presetKeys = new Set(['id', 'name', 'filters', 'revision', 'createdAt', 'updatedAt']);
const historyEntryKeys = new Set(['id', 'stateRevision', 'action', 'recordedAt', 'preset']);
const bundlePresetKeys = new Set(['id', 'name', 'filters']);
const bundleKeys = new Set(['version', 'presets']);
const filterKeys = new Set(['action', 'actionPrefix', 'outcome', 'status', 'statusClass', 'lookbackDays']);
const filterDimensions: AuditFilterPresetDimension[] = ['action', 'outcome', 'status', 'window'];
const PRESET_TREND_DAY_MS = 86_400_000;
const commandKeys: Record<AuditFilterPresetCommand['action'], Set<string>> = {
  create: new Set(['action', 'expectedStateRevision', 'id', 'name', 'filters']),
  'create-many': new Set(['action', 'expectedStateRevision', 'confirmed', 'presets']),
  update: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'filters']),
  delete: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id']),
  'update-many': new Set(['action', 'expectedStateRevision', 'confirmed', 'presets']),
  'delete-many': new Set(['action', 'expectedStateRevision', 'confirmed', 'presets']),
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isItemRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
const emptyState = (): AuditFilterPresetsState => ({ version: 2, revision: 0, presets: [], history: [],
  historyTruncatedBefore: null });

function onlyKeys(value: Record<string, unknown>, allowed: Set<string>) {
  return Object.keys(value).every(key => allowed.has(key));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= AUDIT_FILTER_PRESET_LIMITS.idLength && idPattern.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= AUDIT_FILTER_PRESET_LIMITS.nameLength &&
    value.trim() === value && value.length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
}

function validActionPrefix(value: unknown): value is string {
  return typeof value === 'string' && /^(?:GET|POST|ALARM) \/api\/[A-Za-z0-9/_-]{0,120}$/.test(value) &&
    isAuditedActionPrefix(value);
}

function validStatusClass(value: unknown): value is AuditFilterStatusClass {
  return typeof value === 'string' && /^[2-5]xx$/.test(value);
}

export function normalizeAuditFilterPresetFilters(value: unknown): AuditFilterPresetFilters | null {
  if (!isRecord(value) || !onlyKeys(value, filterKeys)) return null;
  const action = value.action === undefined || value.action === null ? null : value.action;
  const actionPrefix = value.actionPrefix === undefined || value.actionPrefix === null ? null : value.actionPrefix;
  const outcome = value.outcome === undefined || value.outcome === null ? null : value.outcome;
  const status = value.status === undefined || value.status === null ? null : value.status;
  const statusClass = value.statusClass === undefined || value.statusClass === null ? null : value.statusClass;
  const lookbackDays = value.lookbackDays === undefined || value.lookbackDays === null ? null : value.lookbackDays;
  if (action !== null && (typeof action !== 'string' || !isAuditedAction(action)) ||
      actionPrefix !== null && !validActionPrefix(actionPrefix) ||
      outcome !== null && !['success', 'rejected', 'failed'].includes(String(outcome)) ||
      status !== null && (!Number.isSafeInteger(status) || Number(status) < 100 || Number(status) > 599) ||
      statusClass !== null && !validStatusClass(statusClass) ||
      action !== null && actionPrefix !== null && !action.startsWith(actionPrefix) ||
      status !== null && statusClass !== null && `${Math.floor(Number(status) / 100)}xx` !== statusClass ||
      lookbackDays !== null && (!Number.isSafeInteger(lookbackDays) || Number(lookbackDays) < 1 ||
        Number(lookbackDays) > AUDIT_FILTER_PRESET_LIMITS.lookbackDays) ||
      action === null && actionPrefix === null && outcome === null && status === null && statusClass === null &&
        lookbackDays === null) return null;
  return { action: action as string | null, actionPrefix: actionPrefix as string | null,
    outcome: outcome as AuditFilterOutcome | null, status: status as number | null,
    statusClass: statusClass as AuditFilterStatusClass | null, lookbackDays: lookbackDays as number | null };
}

function parseFilters(value: unknown): AuditFilterPresetFilters | null {
  return normalizeAuditFilterPresetFilters(value);
}

function parseStoredPreset(value: unknown, nowMs: number): AuditFilterPreset | null {
  if (!isRecord(value) || !onlyKeys(value, presetKeys) || !validId(value.id) || !validName(value.name) ||
      !isItemRevision(value.revision) || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) < 0 ||
      Number(value.createdAt) > nowMs || !Number.isSafeInteger(value.updatedAt) ||
      Number(value.updatedAt) < Number(value.createdAt) || Number(value.updatedAt) > nowMs) return null;
  const filters = parseFilters(value.filters);
  if (!filters) return null;
  return { id: value.id, name: value.name, filters, revision: Number(value.revision),
    createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt) };
}

function parseHistoryEntry(value: unknown, stateRevision: number, nowMs: number): AuditFilterPresetHistoryEntry | null {
  if (!isRecord(value) || !onlyKeys(value, historyEntryKeys) || !validId(value.id) ||
      !Number.isSafeInteger(value.stateRevision) || Number(value.stateRevision) < 1 ||
      Number(value.stateRevision) > stateRevision || !Number.isSafeInteger(value.recordedAt) ||
      Number(value.recordedAt) < 0 || Number(value.recordedAt) > nowMs ||
      !['baseline', 'created', 'updated', 'deleted', 'imported', 'restored'].includes(String(value.action))) return null;
  const preset = value.preset === null ? null : parseStoredPreset(value.preset, nowMs);
  if (value.preset !== null && (!preset || preset.id !== value.id ||
      Number(value.stateRevision) < preset.revision || preset.updatedAt > Number(value.recordedAt))) return null;
  if (value.action === 'deleted' ? preset !== null : preset === null) return null;
  return { id: value.id, stateRevision: Number(value.stateRevision),
    action: value.action as AuditFilterPresetHistoryEntry['action'], recordedAt: Number(value.recordedAt),
    preset: preset ? { ...preset, filters: { ...preset.filters } } : null };
}

export function readAuditFilterPresets(input: unknown, nowMs = Date.now()): AuditFilterPresetsRead {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return { state: emptyState(), degraded: true, migrated: false };
  if (input === null || input === undefined) return { state: emptyState(), degraded: false, migrated: false };
  const legacy = isRecord(input) && input.version === 1 && onlyKeys(input, legacyStateKeys);
  const current = isRecord(input) && input.version === 2 && onlyKeys(input, stateKeys) &&
    Array.isArray(input.history) && input.history.length <= AUDIT_FILTER_PRESET_LIMITS.historyEntries &&
    (input.historyTruncatedBefore === null || isRevision(input.historyTruncatedBefore) &&
      Number(input.historyTruncatedBefore) <= Number(input.revision));
  if (!isRecord(input) || (!legacy && !current) || !isRevision(input.revision) ||
      !Array.isArray(input.presets) || input.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets) {
    return { state: emptyState(), degraded: true, migrated: false };
  }
  const presets: AuditFilterPreset[] = [];
  for (const value of input.presets) {
    const preset = parseStoredPreset(value, nowMs);
    if (!preset || presets.some(item => item.id === preset.id) || preset.revision > Number(input.revision)) {
      return { state: emptyState(), degraded: true, migrated: false };
    }
    presets.push(preset);
  }
  const revision = Number(input.revision);
  const history: AuditFilterPresetHistoryEntry[] = [];
  let previousStateRevision = 0;
  const seenHistory = new Set<string>();
  if (current && Array.isArray(input.history)) {
    for (const candidate of input.history) {
      const entry = parseHistoryEntry(candidate, revision, nowMs);
      if (!entry || entry.stateRevision < previousStateRevision || seenHistory.has(`${entry.stateRevision}:${entry.id}`)) {
        return { state: emptyState(), degraded: true, migrated: false };
      }
      history.push(entry);
      seenHistory.add(`${entry.stateRevision}:${entry.id}`);
      previousStateRevision = entry.stateRevision;
    }
  } else {
    history.push(...presets.map(preset => ({ id: preset.id, stateRevision: revision, action: 'baseline' as const,
      recordedAt: preset.updatedAt, preset: { ...preset, filters: { ...preset.filters } } })));
  }
  return { state: { version: 2, revision, presets, history,
    historyTruncatedBefore: current ? input.historyTruncatedBefore as number | null : revision > 0 ? revision : null },
    degraded: false, migrated: legacy };
}

export function normalizeAuditFilterPresets(input: unknown, nowMs = Date.now()): AuditFilterPresetsState {
  return readAuditFilterPresets(input, nowMs).state;
}

export function parseAuditFilterPresetListQuery(params: URLSearchParams): AuditFilterPresetListQuery {
  const allowed = new Set(['q', 'requires', 'excludes', 'action', 'actionPrefix', 'outcome', 'status', 'statusClass', 'lookbackDays']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalid = true; });
  const q = params.get('q');
  const requires = parsePresetFilterDimensions(params.get('requires'), '必需');
  const excludes = parsePresetFilterDimensions(params.get('excludes'), '排除');
  const action = params.get('action');
  const actionPrefix = params.get('actionPrefix');
  const outcome = params.get('outcome');
  const statusText = params.get('status');
  const statusClass = params.get('statusClass');
  const lookbackText = params.get('lookbackDays');
  const status = statusText === null ? null : /^(?:[1-5]\d\d)$/.test(statusText) ? Number(statusText) : null;
  const lookbackDays = lookbackText === null ? null : /^[1-7]$/.test(lookbackText) ? Number(lookbackText) : null;
  if (invalid || requires !== null && excludes !== null && requires.some(dimension => excludes.includes(dimension)) ||
      q !== null && (q.trim() !== q || q.length < 1 || q.length > 64 || /[\u0000-\u001f\u007f]/.test(q)) ||
      action !== null && !isAuditedAction(action) || actionPrefix !== null && !validActionPrefix(actionPrefix) || outcome !== null &&
      outcome !== 'success' && outcome !== 'rejected' && outcome !== 'failed' ||
      statusText !== null && status === null || statusClass !== null && !validStatusClass(statusClass) ||
      action !== null && actionPrefix !== null && !action.startsWith(actionPrefix) ||
      status !== null && statusClass !== null && `${Math.floor(status / 100)}xx` !== statusClass ||
      lookbackText !== null && lookbackDays === null) {
    throw new PublicError('审计筛选预设查询参数无效');
  }
  return { q, requires, excludes, action, actionPrefix, outcome: outcome as AuditFilterOutcome | null, status,
    statusClass: statusClass as AuditFilterStatusClass | null, lookbackDays };
}

function parsePresetFilterDimensions(value: string | null, label: string): AuditFilterPresetDimension[] | null {
  if (value === null) return null;
  const requested = value.split(',');
  if (requested.length < 1 || requested.length > filterDimensions.length ||
      requested.some(dimension => !filterDimensions.includes(dimension as AuditFilterPresetDimension)) ||
      new Set(requested).size !== requested.length) {
    throw new PublicError(`审计筛选预设${label}维度无效`);
  }
  const selected = new Set(requested as AuditFilterPresetDimension[]);
  return filterDimensions.filter(dimension => selected.has(dimension));
}

function validPresetFilterDimensions(value: unknown): value is AuditFilterPresetDimension[] | null {
  return value === null || Array.isArray(value) && value.length > 0 && value.length <= filterDimensions.length &&
    value.every(dimension => filterDimensions.includes(dimension)) && new Set(value).size === value.length;
}

function presetHasFilterDimension(filters: AuditFilterPresetFilters, dimension: AuditFilterPresetDimension): boolean {
  if (dimension === 'action') return filters.action !== null || filters.actionPrefix !== null;
  if (dimension === 'outcome') return filters.outcome !== null;
  if (dimension === 'status') return filters.status !== null || filters.statusClass !== null;
  return filters.lookbackDays !== null;
}

function presetMatchesDimensions(filters: AuditFilterPresetFilters, requires: AuditFilterPresetDimension[] | null,
  excludes: AuditFilterPresetDimension[] | null): boolean {
  if (requires !== null && requires.some(dimension => !presetHasFilterDimension(filters, dimension))) return false;
  if (excludes !== null && excludes.some(dimension => presetHasFilterDimension(filters, dimension))) return false;
  return true;
}

export function parseAuditFilterPresetStatisticsQuery(params: URLSearchParams, nowMs = Date.now()): AuditFilterPresetStatisticsQuery {
  const allowed = new Set(['presetId', 'requires', 'excludes', 'q', 'minMatchingEntries', 'minSuccessEntries', 'minRejectedEntries', 'minFailedEntries',
    'outcome', 'statusClass', 'status', 'minStatusEntries', 'since', 'until', 'compare', 'trendDays', 'trendOutcome', 'trendDirection',
    'trendThresholdPercentagePoints', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (key !== 'presetId' && !allowed.delete(key)) invalid = true; });
  const presetIds = params.getAll('presetId');
  const requires = parsePresetFilterDimensions(params.get('requires'), '必需');
  const excludes = parsePresetFilterDimensions(params.get('excludes'), '排除');
  const q = params.get('q');
  const minText = params.get('minMatchingEntries');
  const minSuccessText = params.get('minSuccessEntries');
  const minRejectedText = params.get('minRejectedEntries');
  const minFailedText = params.get('minFailedEntries');
  const outcome = params.get('outcome');
  const statusClass = params.get('statusClass');
  const statusText = params.get('status');
  const status = statusText === null ? null : /^(?:[1-5]\d\d)$/.test(statusText) ? Number(statusText) : null;
  const minStatusText = params.get('minStatusEntries');
  const minStatusEntries = minStatusText === null ? null : /^(?:[1-9]\d{0,2})$/.test(minStatusText)
    ? Number(minStatusText) : null;
  const since = params.get('since');
  const until = params.get('until');
  const compare = params.get('compare');
  const trendDaysText = params.get('trendDays');
  const trendOutcomeText = params.get('trendOutcome');
  const trendDirectionText = params.get('trendDirection');
  const trendThresholdText = params.get('trendThresholdPercentagePoints');
  const trendRequested = trendDaysText !== null || trendOutcomeText !== null || trendDirectionText !== null || trendThresholdText !== null;
  const trendDays = trendDaysText === null ? null : /^[1-7]$/.test(trendDaysText) ? Number(trendDaysText) : null;
  const trendOutcome = trendOutcomeText ?? 'failed';
  const trendDirection = trendDirectionText as AuditFilterPresetStatisticsQuery['trendDirection'];
  const trendThresholdPercentagePoints = trendThresholdText === null ? 0 : /^(?:0|[1-9]\d{0,2})$/.test(trendThresholdText)
    ? Number(trendThresholdText) : null;
  const format = params.get('format') ?? 'json';
  const minMatchingEntries = minText === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(minText) ? Number(minText) : null;
  const parseMinimum = (value: string | null) => value === null ? null : /^(?:0|[1-9]\d{0,2})$/.test(value)
    ? Number(value) : null;
  const minSuccessEntries = parseMinimum(minSuccessText);
  const minRejectedEntries = parseMinimum(minRejectedText);
  const minFailedEntries = parseMinimum(minFailedText);
  if (invalid || presetIds.length > AUDIT_FILTER_PRESET_LIMITS.presets ||
      presetIds.some(id => !validId(id)) || new Set(presetIds).size !== presetIds.length ||
      requires !== null && excludes !== null && requires.some(dimension => excludes.includes(dimension)) ||
      q !== null && (q.trim() !== q || q.length < 1 || q.length > 64 || /[\u0000-\u001f\u007f]/.test(q)) ||
      minText !== null && minMatchingEntries === null || minSuccessText !== null && minSuccessEntries === null ||
      minRejectedText !== null && minRejectedEntries === null || minFailedText !== null && minFailedEntries === null || outcome !== null &&
      outcome !== 'success' && outcome !== 'rejected' && outcome !== 'failed' ||
      statusClass !== null && !/^[2-5]xx$/.test(statusClass) ||
      statusText !== null && status === null || status !== null && statusClass !== null &&
        `${Math.floor(status / 100)}xx` !== statusClass || minStatusText !== null &&
        (minStatusEntries === null || status === null || minStatusEntries > AUDIT_MAX_ENTRIES) ||
      compare !== null && compare !== 'previous' ||
      compare === 'previous' && (since === null || until === null) ||
      trendDaysText !== null && trendDays === null || trendOutcomeText !== null &&
        !['success', 'rejected', 'failed'].includes(trendOutcomeText) ||
      trendDirectionText !== null && !['rising', 'falling', 'stable', 'unknown'].includes(trendDirectionText) ||
      trendThresholdText !== null && (trendThresholdPercentagePoints === null || trendThresholdPercentagePoints > 100) ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv') {
    throw new PublicError('审计筛选预设统计查询参数无效');
  }
  const { sinceMs, untilMs } = auditTimeRange(since, until, nowMs,
    () => new PublicError('审计筛选预设统计查询参数无效'));
  if (since !== null && sinceMs === null || until !== null && untilMs === null) {
    throw new PublicError('审计筛选预设统计查询参数无效');
  }
  if (compare === 'previous' && sinceMs !== null && untilMs !== null &&
      untilMs - sinceMs + 1 > AUDIT_RETENTION_MS) {
    throw new PublicError('审计筛选预设统计对比窗口不能超过七天');
  }
  return { presetIds: presetIds.length ? presetIds : null, requires, excludes,
    q, minMatchingEntries, minSuccessEntries, minRejectedEntries, minFailedEntries,
    outcome: outcome as AuditFilterOutcome | null,
    statusClass: statusClass as AuditFilterPresetStatisticsQuery['statusClass'], since, until,
    ...(statusText === null ? {} : { status }), ...(minStatusText === null ? {} : { minStatusEntries }),
    compare: compare as AuditFilterPresetStatisticsQuery['compare'],
    ...(trendRequested ? { trendDays: trendDays ?? 7, trendOutcome: trendOutcome as AuditFilterOutcome,
      trendDirection: trendDirection ?? null, trendThresholdPercentagePoints: trendThresholdPercentagePoints ?? 0 } : {}),
    format: format as AuditFilterPresetStatisticsQuery['format'] };
}

export interface AuditFilterPresetBundleExportQuery {
  ids: string[] | null;
  q: string | null;
  requires: AuditFilterPresetDimension[] | null;
  excludes: AuditFilterPresetDimension[] | null;
  action: string | null;
  actionPrefix: string | null;
  outcome: AuditFilterOutcome | null;
  status: number | null;
  statusClass: AuditFilterStatusClass | null;
  lookbackDays: number | null;
  format: 'json' | 'csv';
}

export function parseAuditFilterPresetBundleExportQuery(params: URLSearchParams): AuditFilterPresetBundleExportQuery {
  const ids: string[] = [];
  const formats = params.getAll('format');
  const singletonKeys = new Set(['q', 'requires', 'excludes', 'action', 'actionPrefix', 'outcome', 'status', 'statusClass', 'lookbackDays']);
  let invalid = formats.length > 1;
  params.forEach((_value, key) => {
    if (key === 'id') return;
    if (!singletonKeys.delete(key) && key !== 'format') invalid = true;
  });
  for (const id of params.getAll('id')) {
    if (!validId(id) || ids.includes(id)) invalid = true;
    ids.push(id);
  }
  const q = params.get('q');
  const requires = parsePresetFilterDimensions(params.get('requires'), '必需');
  const excludes = parsePresetFilterDimensions(params.get('excludes'), '排除');
  const action = params.get('action');
  const actionPrefix = params.get('actionPrefix');
  const outcome = params.get('outcome');
  const statusText = params.get('status');
  const statusClass = params.get('statusClass');
  const lookbackText = params.get('lookbackDays');
  const status = statusText === null ? null : /^(?:[1-5]\d\d)$/.test(statusText) ? Number(statusText) : null;
  const lookbackDays = lookbackText === null ? null : /^[1-7]$/.test(lookbackText) ? Number(lookbackText) : null;
  const format = formats[0] ?? 'json';
  if (invalid || requires !== null && excludes !== null && requires.some(dimension => excludes.includes(dimension)) ||
      ids.length > AUDIT_FILTER_PRESET_LIMITS.presets ||
      q !== null && (q.trim() !== q || q.length < 1 || q.length > 64 || /[\u0000-\u001f\u007f]/.test(q)) ||
      action !== null && !isAuditedAction(action) || actionPrefix !== null && !validActionPrefix(actionPrefix) || outcome !== null &&
      outcome !== 'success' && outcome !== 'rejected' && outcome !== 'failed' ||
      statusText !== null && status === null || statusClass !== null && !validStatusClass(statusClass) ||
      action !== null && actionPrefix !== null && !action.startsWith(actionPrefix) ||
      status !== null && statusClass !== null && `${Math.floor(status / 100)}xx` !== statusClass ||
      lookbackText !== null && lookbackDays === null ||
      format !== 'json' && format !== 'csv') {
    throw new PublicError('审计筛选预设导出查询参数无效');
  }
  return { ids: ids.length ? ids : null, q, requires, excludes, action, actionPrefix, outcome: outcome as AuditFilterOutcome | null,
    status, statusClass: statusClass as AuditFilterStatusClass | null, lookbackDays, format: format as 'json' | 'csv' };
}

function presetMatchesActionPrefix(filters: AuditFilterPresetFilters, actionPrefix: string | null): boolean {
  if (actionPrefix === null) return true;
  if (filters.action !== null) return filters.action.startsWith(actionPrefix);
  return filters.actionPrefix === null || filters.actionPrefix.startsWith(actionPrefix) ||
    actionPrefix.startsWith(filters.actionPrefix);
}

function presetMatchesAction(filters: AuditFilterPresetFilters, action: string | null): boolean {
  if (action === null) return true;
  if (filters.action !== null) return filters.action === action;
  return filters.actionPrefix !== null && action.startsWith(filters.actionPrefix);
}

function presetStatusClass(filters: AuditFilterPresetFilters): AuditFilterStatusClass | null {
  return filters.statusClass ?? (filters.status === null ? null :
    `${Math.floor(filters.status / 100)}xx` as AuditFilterStatusClass);
}

function presetMatchesStatus(filters: AuditFilterPresetFilters, status: number | null): boolean {
  if (status === null) return true;
  if (filters.status !== null) return filters.status === status;
  return filters.statusClass !== null && `${Math.floor(status / 100)}xx` === filters.statusClass;
}

export function filterAuditFilterPresets(input: unknown, query: AuditFilterPresetListQuery, nowMs = Date.now()): AuditFilterPresetsRead {
  if (!query || Object.keys(query).some(key => !['q', 'requires', 'excludes', 'action', 'actionPrefix', 'outcome', 'status', 'statusClass', 'lookbackDays'].includes(key)) ||
      !validPresetFilterDimensions(query.requires) || !validPresetFilterDimensions(query.excludes) ||
      query.requires !== null && query.excludes !== null && query.requires.some(dimension => query.excludes!.includes(dimension)) ||
      query.q !== null && (typeof query.q !== 'string' || query.q.trim() !== query.q || !query.q.length || query.q.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(query.q)) ||
      query.action !== null && !isAuditedAction(query.action) || query.actionPrefix !== null && !validActionPrefix(query.actionPrefix) ||
      query.outcome !== null &&
      query.outcome !== 'success' && query.outcome !== 'rejected' && query.outcome !== 'failed' ||
      query.status !== null && (!Number.isSafeInteger(query.status) || query.status < 100 || query.status > 599) ||
      query.statusClass !== null && !validStatusClass(query.statusClass) ||
      query.action !== null && query.actionPrefix !== null && !query.action.startsWith(query.actionPrefix) ||
      query.status !== null && query.statusClass !== null && `${Math.floor(query.status / 100)}xx` !== query.statusClass ||
      query.lookbackDays !== null && (!Number.isSafeInteger(query.lookbackDays) || query.lookbackDays < 1 || query.lookbackDays > 7)) {
    throw new PublicError('审计筛选预设查询参数无效');
  }
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) return read;
  const needle = query.q?.toLocaleLowerCase('en-US') ?? null;
  const presets = read.state.presets.filter(preset =>
    presetMatchesDimensions(preset.filters, query.requires, query.excludes) &&
    (needle === null || preset.id.toLocaleLowerCase('en-US').includes(needle) ||
      preset.name.toLocaleLowerCase('en-US').includes(needle)) &&
    presetMatchesAction(preset.filters, query.action) &&
    presetMatchesActionPrefix(preset.filters, query.actionPrefix) &&
    (query.outcome === null || preset.filters.outcome === query.outcome) &&
    presetMatchesStatus(preset.filters, query.status) &&
    (query.statusClass === null || presetStatusClass(preset.filters) === query.statusClass) &&
    (query.lookbackDays === null || preset.filters.lookbackDays === query.lookbackDays));
  return { ...read, state: { ...read.state, presets } };
}

function invalid() {
  return new PublicError('审计筛选预设请求无效');
}

function expectedRevision(value: unknown) {
  if (!isRevision(value)) throw new PublicError('审计筛选预设状态版本无效');
  return value;
}

function expectedItemRevision(value: unknown) {
  if (!isItemRevision(value)) throw new PublicError('审计筛选预设版本无效');
  return value;
}

function commandAction(value: unknown): value is AuditFilterPresetCommand['action'] {
  return typeof value === 'string' && Object.hasOwn(commandKeys, value);
}

function presetId(value: unknown) {
  if (!validId(value)) throw invalid();
  return value;
}

function normalizeCommandFilters(value: unknown): AuditFilterPresetFilters {
  const filters = parseFilters(value);
  if (!filters) throw invalid();
  return filters;
}

function serializedBytes(value: unknown) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function readAuditFilterPresetBundle(value: unknown): Array<Pick<AuditFilterPreset, 'id' | 'name' | 'filters'>> | null {
  if (!isRecord(value) || !onlyKeys(value, bundleKeys) || value.version !== 1 || !Array.isArray(value.presets) ||
      value.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets ||
      serializedBytes(value) > AUDIT_FILTER_PRESET_LIMITS.bundleBytes) return null;
  const presets: Array<Pick<AuditFilterPreset, 'id' | 'name' | 'filters'>> = [];
  for (const candidate of value.presets) {
    if (!isRecord(candidate) || !onlyKeys(candidate, bundlePresetKeys) || !validId(candidate.id) || !validName(candidate.name)) return null;
    const filters = parseFilters(candidate.filters);
    if (!filters || presets.some(preset => preset.id === candidate.id)) return null;
    presets.push({ id: candidate.id, name: candidate.name, filters });
  }
  return presets;
}

export interface AuditFilterPresetBundle {
  version: 1;
  presets: Array<Pick<AuditFilterPreset, 'id' | 'name' | 'filters'>>;
}

export function exportAuditFilterPresetBundle(input: unknown, nowMs = Date.now()): AuditFilterPresetBundle {
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) throw new PublicError('审计筛选预设存储损坏，拒绝导出');
  return { version: 1, presets: read.state.presets.map(({ id, name, filters }) => ({ id, name, filters: { ...filters } })) };
}

function presetBundleCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value);
  const safe = typeof value === 'string' && /^[\s]*[=+@-]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function auditFilterPresetBundleDownload(input: unknown, query: AuditFilterPresetBundleExportQuery, nowMs = Date.now()) {
  if (!query || Object.keys(query).some(key => !['ids', 'q', 'requires', 'excludes', 'action', 'actionPrefix', 'outcome', 'status', 'statusClass',
    'lookbackDays', 'format'].includes(key)) ||
      !validPresetFilterDimensions(query.requires) || !validPresetFilterDimensions(query.excludes) ||
      query.requires !== null && query.excludes !== null && query.requires.some(dimension => query.excludes!.includes(dimension)) ||
      query.format !== 'json' && query.format !== 'csv' || query.q !== null &&
      (typeof query.q !== 'string' || query.q.trim() !== query.q || query.q.length < 1 || query.q.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(query.q)) ||
      query.action !== null && (typeof query.action !== 'string' || !isAuditedAction(query.action)) ||
      query.actionPrefix !== null && !validActionPrefix(query.actionPrefix) ||
      query.outcome !== null && query.outcome !== 'success' && query.outcome !== 'rejected' && query.outcome !== 'failed' ||
      query.status !== null && (!Number.isSafeInteger(query.status) || query.status < 100 || query.status > 599) ||
      query.statusClass !== null && !validStatusClass(query.statusClass) ||
      query.action !== null && query.actionPrefix !== null && !query.action.startsWith(query.actionPrefix) ||
      query.status !== null && query.statusClass !== null && `${Math.floor(query.status / 100)}xx` !== query.statusClass ||
      query.lookbackDays !== null && (!Number.isSafeInteger(query.lookbackDays) || query.lookbackDays < 1 || query.lookbackDays > 7) ||
      query.ids !== null &&
      (!Array.isArray(query.ids) || !query.ids.length || query.ids.length > AUDIT_FILTER_PRESET_LIMITS.presets ||
        query.ids.some((id, index) => !validId(id) || query.ids!.indexOf(id) !== index))) {
    throw new PublicError('审计筛选预设导出查询参数无效');
  }
  const bundle = exportAuditFilterPresetBundle(input, nowMs);
  const idSelected = query.ids === null ? bundle.presets : query.ids.map(id => {
    const preset = bundle.presets.find(candidate => candidate.id === id);
    if (!preset) throw new PublicError('审计筛选预设编号不存在');
    return preset;
  });
  const needle = query.q?.toLocaleLowerCase('en-US') ?? null;
  const selected = idSelected.filter(preset =>
    presetMatchesDimensions(preset.filters, query.requires, query.excludes) &&
    (needle === null || preset.id.toLocaleLowerCase('en-US').includes(needle) || preset.name.toLocaleLowerCase('en-US').includes(needle)) &&
    presetMatchesAction(preset.filters, query.action) &&
    presetMatchesActionPrefix(preset.filters, query.actionPrefix) &&
    (query.outcome === null || preset.filters.outcome === query.outcome) &&
    presetMatchesStatus(preset.filters, query.status) &&
    (query.statusClass === null || presetStatusClass(preset.filters) === query.statusClass) &&
    (query.lookbackDays === null || preset.filters.lookbackDays === query.lookbackDays));
  const selectedBundle = { version: 1 as const, presets: selected };
  if (query.format === 'json') return { format: query.format, filename: 'subhub-audit-filter-presets-v1.json',
    contentType: 'application/json; charset=utf-8', text: JSON.stringify(selectedBundle) };
  const columns = ['preset_id', 'preset_name', 'action', 'action_prefix', 'outcome', 'status', 'status_class', 'lookback_days'];
  const row = (values: unknown[]) => values.map(presetBundleCsvCell).join(',') + '\r\n';
  const text = '\uFEFF' + row(columns) + selected.map(preset => row([preset.id, preset.name, preset.filters.action,
    preset.filters.actionPrefix, preset.filters.outcome, preset.filters.status, preset.filters.statusClass,
    preset.filters.lookbackDays])).join('');
  return { format: query.format, filename: 'subhub-audit-filter-presets.csv', contentType: 'text/csv; charset=utf-8', text };
}

type PendingHistoryEntry = Pick<AuditFilterPresetHistoryEntry, 'id' | 'action' | 'preset'>;

function changedState(state: AuditFilterPresetsState, presets: AuditFilterPreset[], entries: PendingHistoryEntry[],
  nowMs: number): AuditFilterPresetsState {
  const revision = state.revision + 1;
  const history = [...state.history, ...entries.map(entry => ({ id: entry.id, stateRevision: revision,
    action: entry.action, recordedAt: nowMs,
    preset: entry.preset ? { ...entry.preset, filters: { ...entry.preset.filters } } : null }))];
  let historyTruncatedBefore = state.historyTruncatedBefore;
  while (history.length > AUDIT_FILTER_PRESET_LIMITS.historyEntries) {
    const removed = history.shift()!;
    historyTruncatedBefore = Math.max(historyTruncatedBefore ?? 0, removed.stateRevision);
  }
  return { version: 2, revision, presets, history, historyTruncatedBefore };
}

export function importAuditFilterPresetBundle(input: unknown, command: unknown, nowMs = Date.now()) {
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) throw new PublicError('审计筛选预设存储损坏，拒绝写入');
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || !isRecord(command) ||
      !onlyKeys(command, new Set(['mode', 'expectedStateRevision', 'bundle'])) ||
      command.mode !== 'merge' && command.mode !== 'replace') throw invalid();
  const expected = expectedRevision(command.expectedStateRevision);
  const state = read.state;
  if (expected !== state.revision) throw new PublicError('审计筛选预设状态版本冲突');
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设状态版本已达上限');
  const incoming = readAuditFilterPresetBundle(command.bundle);
  if (!incoming) throw new PublicError('审计筛选预设导入包无效');

  if (command.mode === 'merge') {
    if (incoming.length + state.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets) {
      throw new PublicError('审计筛选预设数量已达上限');
    }
    if (incoming.some(candidate => state.presets.some(preset => preset.id === candidate.id))) {
      throw new PublicError('审计筛选预设编号冲突');
    }
    if (!incoming.length) throw new PublicError('审计筛选预设导入包没有任何变更');
    const imported = incoming.map(preset => ({ ...preset, revision: 1, createdAt: nowMs, updatedAt: nowMs }));
    const nextPresets = [...state.presets, ...imported];
    return { state: changedState(state, nextPresets, imported.map(preset => ({ id: preset.id, action: 'imported', preset })), nowMs),
      result: { action: 'import' as const, mode: 'merge' as const, imported: imported.length } };
  }

  const replacement = incoming.map(preset => ({ ...preset, revision: 1, createdAt: nowMs, updatedAt: nowMs }));
  const unchanged = replacement.length === state.presets.length && replacement.every((preset, index) => {
    const current = state.presets[index];
    return current && current.id === preset.id && current.name === preset.name &&
      JSON.stringify(current.filters) === JSON.stringify(preset.filters);
  });
  if (unchanged) throw new PublicError('审计筛选预设导入包没有任何变更');
  const replacementIds = new Set(replacement.map(preset => preset.id));
  const removed = state.presets.filter(preset => !replacementIds.has(preset.id));
  const historyEntries: PendingHistoryEntry[] = [
    ...removed.map(preset => ({ id: preset.id, action: 'deleted' as const, preset: null })),
    ...replacement.map(preset => ({ id: preset.id, action: 'imported' as const, preset })),
  ];
  return { state: changedState(state, replacement, historyEntries, nowMs),
    result: { action: 'import' as const, mode: 'replace' as const, imported: replacement.length } };
}

export function updateAuditFilterPresets(input: unknown, command: unknown, nowMs = Date.now()) {
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) throw new PublicError('审计筛选预设存储损坏，拒绝写入');
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || !isRecord(command) ||
      !commandAction(command.action) || !onlyKeys(command, commandKeys[command.action])) throw invalid();
  const action = command.action;
  const state = read.state;
  if (expectedRevision(command.expectedStateRevision) !== state.revision) {
    throw new PublicError('审计筛选预设状态版本冲突');
  }
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设状态版本已达上限');

  if (action === 'create-many') {
    if (command.confirmed !== true || !Array.isArray(command.presets) || command.presets.length < 1 ||
        command.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets) throw invalid();
    const created = command.presets.map(value => {
      if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'name', 'filters'])) || !validId(value.id) ||
          !validName(value.name)) throw invalid();
      return { id: value.id, name: value.name, filters: normalizeCommandFilters(value.filters),
        revision: 1, createdAt: nowMs, updatedAt: nowMs };
    });
    if (new Set(created.map(preset => preset.id)).size !== created.length) {
      throw new PublicError('批量创建审计筛选预设编号重复');
    }
    if (created.some(preset => state.presets.some(current => current.id === preset.id))) {
      throw new PublicError('批量创建审计筛选预设编号已存在');
    }
    if (state.presets.length + created.length > AUDIT_FILTER_PRESET_LIMITS.presets) {
      throw new PublicError('审计筛选预设数量已达上限');
    }
    const nextState = changedState(state, [...state.presets, ...created],
      created.map(preset => ({ id: preset.id, action: 'created' as const, preset })), nowMs);
    return { state: nextState, result: { action, created: created.map(preset => ({ ...preset,
      filters: { ...preset.filters } })), stateRevision: nextState.revision } };
  }

  if (action === 'update-many') {
    if (command.confirmed !== true || !Array.isArray(command.presets) || command.presets.length < 1 ||
        command.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets) throw invalid();
    const targets = command.presets.map(value => {
      if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'expectedRevision', 'name', 'filters'])) ||
          !validId(value.id) || !isItemRevision(value.expectedRevision) ||
          !Object.hasOwn(value, 'name') && !Object.hasOwn(value, 'filters')) throw invalid();
      return { id: value.id, expectedRevision: Number(value.expectedRevision), value };
    });
    if (new Set(targets.map(target => target.id)).size !== targets.length) throw invalid();

    const updated = targets.map(target => {
      const current = state.presets.find(preset => preset.id === target.id);
      if (!current) throw new PublicError('审计筛选预设编号不存在');
      if (current.revision !== target.expectedRevision) throw new PublicError('审计筛选预设版本冲突');
      const name = Object.hasOwn(target.value, 'name') ? target.value.name : current.name;
      const filters = Object.hasOwn(target.value, 'filters') ? normalizeCommandFilters(target.value.filters) : current.filters;
      if (!validName(name)) throw invalid();
      if (name === current.name && JSON.stringify(filters) === JSON.stringify(current.filters)) {
        throw new PublicError('审计筛选预设没有任何变更');
      }
      if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设版本已达上限');
      return { ...current, name, filters: { ...filters }, revision: current.revision + 1, updatedAt: nowMs };
    });
    const replacements = new Map(updated.map(preset => [preset.id, preset]));
    const nextPresets = state.presets.map(preset => replacements.get(preset.id) ?? preset);
    const nextState = changedState(state, nextPresets,
      updated.map(preset => ({ id: preset.id, action: 'updated' as const, preset })), nowMs);
    return { state: nextState, result: { action, updated: updated.map(preset => ({ ...preset,
      filters: { ...preset.filters } })), stateRevision: nextState.revision } };
  }

  if (action === 'delete-many') {
    if (command.confirmed !== true || !Array.isArray(command.presets) || command.presets.length < 1 ||
        command.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets) throw invalid();
    const targets = command.presets.map(value => {
      if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'expectedRevision'])) || !validId(value.id) ||
          !isItemRevision(value.expectedRevision)) throw invalid();
      return { id: value.id, expectedRevision: Number(value.expectedRevision) };
    });
    if (new Set(targets.map(target => target.id)).size !== targets.length) throw invalid();

    const deleted = targets.map(target => {
      const preset = state.presets.find(candidate => candidate.id === target.id);
      if (!preset) throw new PublicError('审计筛选预设编号不存在');
      if (preset.revision !== target.expectedRevision) throw new PublicError('审计筛选预设版本冲突');
      return preset;
    });
    const deletedIds = new Set(deleted.map(preset => preset.id));
    const nextState = changedState(state, state.presets.filter(preset => !deletedIds.has(preset.id)),
      deleted.map(preset => ({ id: preset.id, action: 'deleted' as const, preset: null })), nowMs);
    return { state: nextState, result: { action, deleted: deleted.map(preset => ({ ...preset,
      filters: { ...preset.filters } })), stateRevision: nextState.revision } };
  }

  if (action === 'create') {
    const id = presetId(command.id);
    if (!validName(command.name)) throw invalid();
    if (state.presets.some(preset => preset.id === id)) throw new PublicError('审计筛选预设编号已存在');
    if (state.presets.length >= AUDIT_FILTER_PRESET_LIMITS.presets) throw new PublicError('审计筛选预设数量已达上限');
    const preset: AuditFilterPreset = { id, name: command.name, filters: normalizeCommandFilters(command.filters),
      revision: 1, createdAt: nowMs, updatedAt: nowMs };
    return { state: changedState(state, [...state.presets, preset], [{ id, action: 'created', preset }], nowMs),
      result: { action, preset } };
  }

  const id = presetId(command.id);
  const current = state.presets.find(preset => preset.id === id);
  if (!current) return null;
  if (current.revision !== expectedItemRevision(command.expectedRevision)) {
    throw new PublicError('审计筛选预设版本冲突');
  }
  if (action === 'delete') return { state: changedState(state, state.presets.filter(preset => preset.id !== current.id),
    [{ id, action: 'deleted', preset: null }], nowMs), result: { action, preset: current } };

  const name = Object.hasOwn(command, 'name') ? command.name : current.name;
  const filters = Object.hasOwn(command, 'filters') ? normalizeCommandFilters(command.filters) : current.filters;
  if (!validName(name) || !Object.hasOwn(command, 'name') && !Object.hasOwn(command, 'filters')) throw invalid();
  if (name === current.name && JSON.stringify(filters) === JSON.stringify(current.filters)) {
    throw new PublicError('审计筛选预设没有任何变更');
  }
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设版本已达上限');
  const updated: AuditFilterPreset = { ...current, name, filters, revision: current.revision + 1, updatedAt: nowMs };
  return { state: changedState(state, state.presets.map(preset => preset.id === id ? updated : preset),
    [{ id, action: 'updated', preset: updated }], nowMs), result: { action, preset: updated } };
}

export function readAuditFilterPresetHistory(input: unknown, id: string, nowMs = Date.now()) {
  if (!validId(id)) throw new PublicError('审计筛选预设编号无效');
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) throw new PublicError('审计筛选预设存储损坏');
  const current = read.state.presets.find(preset => preset.id === id) ?? null;
  const history = read.state.history.filter(entry => entry.id === id).slice().reverse().map(entry => ({
    ...entry, preset: entry.preset ? { ...entry.preset, filters: { ...entry.preset.filters } } : null,
  }));
  return { id, stateRevision: read.state.revision, currentRevision: current?.revision ?? null,
    partial: read.state.historyTruncatedBefore !== null, historyTruncatedBefore: read.state.historyTruncatedBefore, history };
}

export function restoreAuditFilterPresetRevision(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || !isRecord(command) ||
      !onlyKeys(command, new Set(['action', 'expectedStateRevision', 'expectedRevision', 'targetStateRevision', 'id'])) ||
      command.action !== 'restore' || !validId(command.id) || !isRevision(command.expectedStateRevision) ||
      command.expectedRevision !== null && !isItemRevision(command.expectedRevision) ||
      !isItemRevision(command.targetStateRevision)) throw invalid();
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) throw new PublicError('审计筛选预设存储损坏，拒绝恢复');
  const state = read.state;
  if (state.revision !== command.expectedStateRevision) throw new PublicError('审计筛选预设状态版本冲突');
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设状态版本已达上限');
  if (command.targetStateRevision > state.revision) throw new PublicError('审计筛选预设历史版本无效');
  const current = state.presets.find(preset => preset.id === command.id) ?? null;
  if (current ? current.revision !== command.expectedRevision : command.expectedRevision !== null) {
    throw new PublicError('审计筛选预设版本冲突');
  }
  const target = state.history.find(entry => entry.id === command.id &&
    entry.stateRevision === command.targetStateRevision && entry.preset !== null)?.preset;
  if (!target) throw new PublicError('审计筛选预设历史版本不存在或已淘汰');
  if (current && current.name === target.name && JSON.stringify(current.filters) === JSON.stringify(target.filters)) {
    throw new PublicError('审计筛选预设没有任何变更');
  }
  if (!current && state.presets.length >= AUDIT_FILTER_PRESET_LIMITS.presets) {
    throw new PublicError('审计筛选预设数量已达上限');
  }
  const previousItemRevision = Math.max(current?.revision ?? 0, ...state.history
    .filter(entry => entry.id === command.id && entry.preset !== null).map(entry => entry.preset!.revision));
  if (previousItemRevision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设版本已达上限');
  const restored: AuditFilterPreset = { id: target.id, name: target.name, filters: { ...target.filters },
    revision: previousItemRevision + 1, createdAt: target.createdAt, updatedAt: nowMs };
  const presets = current
    ? state.presets.map(preset => preset.id === command.id ? restored : preset)
    : [...state.presets, restored];
  return { state: changedState(state, presets, [{ id: command.id, action: 'restored', preset: restored }], nowMs),
    result: { action: 'restore' as const, preset: restored, restoredFromStateRevision: command.targetStateRevision } };
}

export function resolveAuditFilterPreset(input: unknown, id: string, nowMs = Date.now()): AuditFilterPreset | null {
  if (!validId(id)) return null;
  const read = readAuditFilterPresets(input, nowMs);
  if (read.degraded) throw new PublicError('审计筛选预设存储损坏');
  return read.state.presets.find(preset => preset.id === id) ?? null;
}

export function applyAuditFilterPreset(url: URL, input: unknown, nowMs = Date.now()): URL {
  const applied = new URL(url.toString());
  const presetIds = applied.searchParams.getAll('presetId');
  if (!presetIds.length) return applied;
  if (applied.searchParams.has('action') && applied.searchParams.has('actions') ||
      applied.searchParams.has('outcome') && applied.searchParams.has('outcomes') ||
      applied.searchParams.has('status') && applied.searchParams.has('statuses')) {
    throw new PublicError('审计筛选预设查询无效');
  }
  if (presetIds.length > AUDIT_FILTER_PRESET_LIMITS.presets || presetIds.some(id => !validId(id)) ||
      new Set(presetIds).size !== presetIds.length) throw new PublicError('审计筛选预设查询无效');
  const presets = presetIds.map(id => resolveAuditFilterPreset(input, id, nowMs));
  if (presets.some(preset => preset === null)) throw new PublicError('审计筛选预设不存在');
  applied.searchParams.delete('presetId');
  const addFilter = (key: string, value: string | null) => {
    if (value === null) return;
    if (applied.searchParams.has(key) && applied.searchParams.get(key) !== value) {
      throw new PublicError('审计筛选预设与显式筛选冲突');
    }
    if (!applied.searchParams.has(key)) applied.searchParams.set(key, value);
  };
  const constrainSetToExact = (setKey: string, exact: string | null, maximum: number,
    values: string[] | ((value: string) => boolean)) => {
    const selected = applied.searchParams.get(setKey);
    if (selected === null) return;
    const requested = selected.split(',');
    if (applied.searchParams.getAll(setKey).length !== 1 || requested.length < 1 || requested.length > maximum ||
        requested.some(value => typeof values === 'function' ? !values(value) : !values.includes(value)) ||
        new Set(requested).size !== requested.length) {
      throw new PublicError('审计筛选预设查询无效');
    }
    if (exact !== null) {
      if (!requested.includes(exact)) throw new PublicError('审计筛选预设与显式筛选冲突');
      applied.searchParams.delete(setKey);
    }
  };
  const mergeActionPrefix = (current: string | null, next: string): string => {
    if (current === null || next.startsWith(current)) return next;
    if (current.startsWith(next)) return current;
    throw new PublicError('审计筛选预设与显式筛选冲突');
  };
  let actionPrefix = applied.searchParams.get('actionPrefix');
  if (applied.searchParams.getAll('actionPrefix').length > 1) throw new PublicError('审计筛选预设查询无效');
  if (actionPrefix !== null && !validActionPrefix(actionPrefix)) throw new PublicError('审计筛选预设查询无效');
  let statusClass: string | null = applied.searchParams.get('statusClass');
  if (applied.searchParams.getAll('statusClass').length > 1 || statusClass !== null && !validStatusClass(statusClass)) {
    throw new PublicError('审计筛选预设查询无效');
  }
  let lookbackDays: number | null = null;
  for (const preset of presets) {
    if (!preset) continue;
    addFilter('action', preset.filters.action);
    addFilter('outcome', preset.filters.outcome);
    addFilter('status', preset.filters.status === null ? null : String(preset.filters.status));
    if (preset.filters.actionPrefix !== null) actionPrefix = mergeActionPrefix(actionPrefix, preset.filters.actionPrefix);
    if (preset.filters.statusClass !== null) {
      if (statusClass !== null && statusClass !== preset.filters.statusClass) {
        throw new PublicError('审计筛选预设与显式筛选冲突');
      }
      statusClass = preset.filters.statusClass;
    }
    if (preset.filters.lookbackDays !== null) {
      lookbackDays = lookbackDays === null ? preset.filters.lookbackDays : Math.min(lookbackDays, preset.filters.lookbackDays);
    }
  }
  const exactAction = applied.searchParams.get('action');
  constrainSetToExact('actions', exactAction, 8, isAuditedAction);
  const exactOutcome = applied.searchParams.get('outcome');
  constrainSetToExact('outcomes', exactOutcome, 3, ['success', 'rejected', 'failed']);
  const exactStatusValue = applied.searchParams.get('status');
  constrainSetToExact('statuses', exactStatusValue, 10, value => /^(?:[1-5]\d\d)$/.test(value));
  if (exactAction !== null && actionPrefix !== null && !exactAction.startsWith(actionPrefix)) {
    throw new PublicError('审计筛选预设与显式筛选冲突');
  }
  if (actionPrefix !== null) applied.searchParams.set('actionPrefix', actionPrefix);
  const exactStatus = applied.searchParams.get('status');
  if (exactStatus !== null && statusClass !== null && `${Math.floor(Number(exactStatus) / 100)}xx` !== statusClass) {
    throw new PublicError('审计筛选预设与显式筛选冲突');
  }
  if (statusClass !== null) applied.searchParams.set('statusClass', statusClass);
  if (lookbackDays !== null) {
    if (applied.searchParams.has('since')) throw new PublicError('审计筛选预设与显式筛选冲突');
    const since = new Date(nowMs - lookbackDays * 86_400_000).toISOString();
    applied.searchParams.set('since', since);
  }
  return applied;
}

function validStatisticsQuery(query: AuditFilterPresetStatisticsQuery): boolean {
  const validMinimum = (value: unknown) => value === undefined || value === null ||
    Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 999;
  return isRecord(query) && Object.keys(query).every(key => ['presetIds', 'requires', 'excludes', 'q', 'minMatchingEntries', 'minSuccessEntries',
    'minRejectedEntries', 'minFailedEntries', 'outcome', 'statusClass', 'status', 'minStatusEntries', 'since', 'until', 'compare',
    'trendDays', 'trendOutcome', 'trendDirection', 'trendThresholdPercentagePoints', 'format'].includes(key)) &&
    (query.presetIds === null || Array.isArray(query.presetIds) && query.presetIds.length > 0 &&
      query.presetIds.length <= AUDIT_FILTER_PRESET_LIMITS.presets && query.presetIds.every(validId) &&
      new Set(query.presetIds).size === query.presetIds.length) &&
    validPresetFilterDimensions(query.requires) && validPresetFilterDimensions(query.excludes) &&
    !(query.requires !== null && query.excludes !== null && query.requires.some(dimension => query.excludes!.includes(dimension))) &&
    (query.q === null || typeof query.q === 'string' && query.q.trim() === query.q && query.q.length >= 1 && query.q.length <= 64 &&
      !/[\u0000-\u001f\u007f]/.test(query.q)) &&
    (query.minMatchingEntries === null || Number.isSafeInteger(query.minMatchingEntries) && query.minMatchingEntries >= 0 && query.minMatchingEntries <= 999) &&
    validMinimum(query.minSuccessEntries) && validMinimum(query.minRejectedEntries) && validMinimum(query.minFailedEntries) &&
    (query.outcome === null || query.outcome === 'success' || query.outcome === 'rejected' || query.outcome === 'failed') &&
    (query.statusClass === null || /^[2-5]xx$/.test(query.statusClass)) &&
    (query.status === undefined || query.status === null || Number.isSafeInteger(query.status) && query.status >= 100 && query.status <= 599) &&
    (query.minStatusEntries === undefined || query.minStatusEntries === null ||
      Number.isSafeInteger(query.minStatusEntries) && query.minStatusEntries >= 1 &&
        query.minStatusEntries <= AUDIT_MAX_ENTRIES && query.status !== undefined && query.status !== null) &&
    (query.status === undefined || query.status === null || query.statusClass === null ||
      `${Math.floor(query.status / 100)}xx` === query.statusClass) &&
    (query.since === null || typeof query.since === 'string') && (query.until === null || typeof query.until === 'string') &&
    (query.compare === null || query.compare === 'previous') &&
    (query.compare !== 'previous' || query.since !== null && query.until !== null) &&
    (query.trendDays === undefined || Number.isSafeInteger(query.trendDays) && query.trendDays >= 1 && query.trendDays <= 7) &&
    (query.trendOutcome === undefined || query.trendOutcome === 'success' || query.trendOutcome === 'rejected' ||
      query.trendOutcome === 'failed') &&
    (query.trendDirection === undefined || query.trendDirection === null || query.trendDirection === 'rising' ||
      query.trendDirection === 'falling' || query.trendDirection === 'stable' || query.trendDirection === 'unknown') &&
    (query.trendThresholdPercentagePoints === undefined || Number.isSafeInteger(query.trendThresholdPercentagePoints) &&
      query.trendThresholdPercentagePoints >= 0 && query.trendThresholdPercentagePoints <= 100) &&
    ((query.trendDays === undefined && query.trendOutcome === undefined && query.trendDirection === undefined &&
      query.trendThresholdPercentagePoints === undefined) || query.trendDays !== undefined) &&
    (query.format === 'json' || query.format === 'ndjson' || query.format === 'csv');
}

type PresetStatisticsOutcomeCounts = Record<AuditFilterOutcome, number>;

function countPresetEntries(entries: ReturnType<typeof normalizeAuditLog>['entries'], from: number, through: number,
  filters: AuditFilterPresetFilters) {
  const byOutcome: PresetStatisticsOutcomeCounts = { success: 0, rejected: 0, failed: 0 };
  let matchingEntries = 0;
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    if (at < from || at > through || filters.action !== null && entry.action !== filters.action ||
        filters.actionPrefix !== null && !entry.action.startsWith(filters.actionPrefix) ||
        filters.outcome !== null && entry.outcome !== filters.outcome ||
        filters.status !== null && entry.status !== filters.status ||
        filters.statusClass !== null && `${Math.floor(entry.status / 100)}xx` !== filters.statusClass) continue;
    matchingEntries++;
    byOutcome[entry.outcome]++;
  }
  return { matchingEntries, byOutcome };
}

function comparisonIncompleteReason(audit: ReturnType<typeof normalizeAuditLog>, from: number, through: number,
  nowMs: number, retentionMs: number) {
  if (from <= nowMs - retentionMs) return 'outside_retention' as const;
  if (audit.entries.length === 0) return audit.sequence === 0 ? null : 'missing_retained_entries' as const;
  const first = audit.entries[0];
  const last = audit.entries.at(-1)!;
  const firstAt = Date.parse(first.at);
  const lastAt = Date.parse(last.at);
  if (first.id > 1 && from < firstAt) {
    return audit.entries.length >= AUDIT_MAX_ENTRIES ? 'audit_capacity' as const : 'truncated_history' as const;
  }
  if (audit.sequence > last.id && through >= lastAt) return 'truncated_history' as const;
  for (let index = 1; index < audit.entries.length; index++) {
    const previous = audit.entries[index - 1];
    const next = audit.entries[index];
    if (next.id === previous.id + 1) continue;
    const previousAt = Date.parse(previous.at);
    const nextAt = Date.parse(next.at);
    const gapFrom = Math.min(previousAt, nextAt);
    const gapThrough = Math.max(previousAt, nextAt);
    if (gapFrom <= through && gapThrough >= from) return 'sequence_gap' as const;
  }
  return null;
}

function previousWindowComparison(audit: ReturnType<typeof normalizeAuditLog>, filters: AuditFilterPresetFilters,
  from: number, through: number, nowMs: number, retentionMs: number) {
  if (through < from) return { method: 'previous_window' as const, complete: false as const,
    reason: 'empty_preset_window' as const, currentWindow: null, previousWindow: null, delta: null };
  const duration = through - from + 1;
  const previousFrom = from - duration;
  const previousThrough = from - 1;
  const currentWindow = { from: new Date(from).toISOString(), through: new Date(through).toISOString() };
  const previousWindow = previousFrom < 0 ? null : { from: new Date(previousFrom).toISOString(),
    through: new Date(previousThrough).toISOString() };
  if (previousWindow === null) return { method: 'previous_window' as const, complete: false as const,
    reason: 'outside_retention' as const, currentWindow, previousWindow, delta: null };
  const incomplete = comparisonIncompleteReason(audit, previousFrom, through, nowMs, retentionMs);
  if (incomplete !== null) return { method: 'previous_window' as const, complete: false as const,
    reason: incomplete, currentWindow, previousWindow, delta: null };
  const current = countPresetEntries(audit.entries, from, through, filters);
  const previous = countPresetEntries(audit.entries, previousFrom, previousThrough, filters);
  return { method: 'previous_window' as const, complete: true as const, reason: null,
    currentWindow, previousWindow,
    current, previous,
    delta: { matchingEntries: current.matchingEntries - previous.matchingEntries,
      byOutcome: { success: current.byOutcome.success - previous.byOutcome.success,
        rejected: current.byOutcome.rejected - previous.byOutcome.rejected,
        failed: current.byOutcome.failed - previous.byOutcome.failed } } };
}

function malformedAuditEvidence(input: unknown, nowMs: number, retentionMs: number): boolean {
  if (input === null || input === undefined) return false;
  if (!isRecord(input) || !onlyKeys(input, new Set(['version', 'sequence', 'entries'])) || input.version !== 1 ||
      !Number.isSafeInteger(input.sequence) || Number(input.sequence) < 0 || !Array.isArray(input.entries)) return true;
  const ids = new Set<number>();
  for (const value of input.entries.slice(-AUDIT_MAX_ENTRIES)) {
    if (!isRecord(value) || !onlyKeys(value, new Set(['id', 'at', 'actor', 'action', 'status', 'outcome'])) ||
        !Number.isSafeInteger(value.id) || Number(value.id) < 1 || typeof value.at !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.at) ||
        !Number.isFinite(Date.parse(value.at)) || Date.parse(value.at) > nowMs ||
        Date.parse(value.at) <= nowMs - retentionMs || new Date(Date.parse(value.at)).toISOString() !== value.at ||
        value.actor !== 'admin' || typeof value.action !== 'string' || !isAuditedAction(value.action) ||
        !Number.isSafeInteger(value.status) || Number(value.status) < 100 || Number(value.status) > 599 ||
        value.outcome !== (Number(value.status) < 400 ? 'success' : Number(value.status) < 500 ? 'rejected' : 'failed') ||
        ids.has(Number(value.id))) return true;
    ids.add(Number(value.id));
  }
  return ids.size > 0 && Number(input.sequence) < Math.max(...ids);
}

function presetTrendCounts(entries: ReturnType<typeof normalizeAuditLog>['entries'], from: number, through: number,
  filters: AuditFilterPresetFilters, trendOutcome: AuditFilterOutcome) {
  let sampleEntries = 0;
  let outcomeEntries = 0;
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    if (at < from || at > through || filters.action !== null && entry.action !== filters.action ||
        filters.actionPrefix !== null && !entry.action.startsWith(filters.actionPrefix) ||
        filters.status !== null && entry.status !== filters.status ||
        filters.statusClass !== null && `${Math.floor(entry.status / 100)}xx` !== filters.statusClass) continue;
    sampleEntries++;
    if (entry.outcome === trendOutcome) outcomeEntries++;
  }
  return { sampleEntries, outcomeEntries,
    ratePercentage: sampleEntries === 0 ? null : Math.round(outcomeEntries / sampleEntries * 10_000) / 100 };
}

function presetDailyTrend(audit: ReturnType<typeof normalizeAuditLog>, rawAudit: unknown, filters: AuditFilterPresetFilters,
  days: number, outcome: AuditFilterOutcome, thresholdPercentagePoints: number, nowMs: number, retentionMs: number) {
  const todayStart = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate());
  const malformed = malformedAuditEvidence(rawAudit, nowMs, retentionMs);
  const series = Array.from({ length: days }, (_value, index) => {
    const from = todayStart - (days - index) * PRESET_TREND_DAY_MS;
    const through = from + PRESET_TREND_DAY_MS - 1;
    const reason = malformed ? 'malformed_history' : comparisonIncompleteReason(audit, from, through, nowMs, retentionMs);
    const counts = presetTrendCounts(audit.entries, from, through, filters, outcome);
    return { day: new Date(from).toISOString().slice(0, 10), from: new Date(from).toISOString(),
      through: new Date(through).toISOString(), ...counts, partial: reason !== null, reason };
  });
  const complete = series.flatMap((period, index) => period.partial ? [] : [{ period, index }]);
  let direction: 'rising' | 'falling' | 'stable' | 'unknown' = 'unknown';
  let deltaPercentagePoints: number | null = null;
  let baselineRatePercentage: number | null = null;
  let comparisonRatePercentage: number | null = null;
  let baselineDay: string | null = null;
  let comparisonDay: string | null = null;
  let reason: string | null = null;
  if (complete.length < 2) reason = 'insufficient_complete_days';
  else {
    const first = complete[0];
    const last = complete.at(-1)!;
    if (series.slice(first.index, last.index + 1).some(period => period.partial)) reason = 'incomplete_evidence';
    else if (first.period.ratePercentage === null || last.period.ratePercentage === null) reason = 'no_samples';
    else {
      baselineDay = first.period.day;
      comparisonDay = last.period.day;
      baselineRatePercentage = first.period.ratePercentage;
      comparisonRatePercentage = last.period.ratePercentage;
      deltaPercentagePoints = Math.round((comparisonRatePercentage - baselineRatePercentage) * 100) / 100;
      direction = deltaPercentagePoints > 0 && deltaPercentagePoints >= thresholdPercentagePoints ? 'rising' :
        deltaPercentagePoints < 0 && deltaPercentagePoints <= -thresholdPercentagePoints ? 'falling' : 'stable';
    }
  }
  return { outcome, thresholdPercentagePoints, direction, complete: direction !== 'unknown', reason,
    baselineDay, comparisonDay, baselineRatePercentage, comparisonRatePercentage, deltaPercentagePoints, series };
}

export function auditFilterPresetStatistics(presetInput: unknown, auditInput: unknown, nowMs = Date.now(),
  query?: AuditFilterPresetStatisticsQuery, retentionMs = AUDIT_RETENTION_MS) {
  if (query !== undefined && !validStatisticsQuery(query) || !Number.isSafeInteger(retentionMs) || retentionMs <= 0) {
    throw new PublicError('审计筛选预设统计查询参数无效');
  }
  const presets = readAuditFilterPresets(presetInput, nowMs);
  const audit = normalizeAuditLog(auditInput, nowMs, retentionMs);
  const needle = query?.q?.toLocaleLowerCase('en-US') ?? null;
  const requestedIds = query?.presetIds === null || query?.presetIds === undefined ? null : new Set(query.presetIds);
  const statusClass = query?.statusClass ?? null;
  const status = query?.status ?? null;
  const minStatusEntries = query?.minStatusEntries ?? null;
  const explicitSince = query?.since ?? null;
  const explicitUntil = query?.until ?? null;
  const timeBounds = query === undefined ? { sinceMs: null, untilMs: null } : auditTimeRange(explicitSince,
    explicitUntil, nowMs, () => new PublicError('审计筛选预设统计查询参数无效'));
  if (query?.compare === 'previous' && (timeBounds.sinceMs === null || timeBounds.untilMs === null ||
      timeBounds.untilMs - timeBounds.sinceMs + 1 > retentionMs)) {
    throw new PublicError('审计筛选预设统计对比窗口无效');
  }
  const trendDays = query?.trendDays;
  const trendOutcome = query?.trendOutcome ?? 'failed';
  const trendThreshold = query?.trendThresholdPercentagePoints ?? 0;
  const reports = presets.state.presets.filter(preset =>
    (requestedIds === null || requestedIds.has(preset.id)) &&
    presetMatchesDimensions(preset.filters, query?.requires ?? null, query?.excludes ?? null)).map(preset => {
    const presetSince = preset.filters.lookbackDays !== null
      ? nowMs - preset.filters.lookbackDays * 86_400_000 : null;
    const sinceMs = timeBounds.sinceMs === null ? presetSince : presetSince === null
      ? timeBounds.sinceMs : Math.max(presetSince, timeBounds.sinceMs);
    const untilMs = timeBounds.untilMs;
    const matching = audit.entries.filter(entry => {
      const at = Date.parse(entry.at);
      return (preset.filters.action === null || entry.action === preset.filters.action) &&
        (preset.filters.actionPrefix === null || entry.action.startsWith(preset.filters.actionPrefix)) &&
        (preset.filters.outcome === null || entry.outcome === preset.filters.outcome) &&
        (preset.filters.status === null || entry.status === preset.filters.status) &&
        (preset.filters.statusClass === null || `${Math.floor(entry.status / 100)}xx` === preset.filters.statusClass) &&
        (sinceMs === null || untilMs === null || sinceMs <= untilMs) &&
        (sinceMs === null || at >= sinceMs) && (untilMs === null || at <= untilMs);
    });
    const byOutcome = { success: 0, rejected: 0, failed: 0 };
    const statusCounts = new Map<number, number>();
    for (const entry of matching) {
      byOutcome[entry.outcome]++;
      statusCounts.set(entry.status, (statusCounts.get(entry.status) ?? 0) + 1);
    }
    const latest = matching.reduce<typeof matching[number] | null>((current, entry) =>
      current === null || entry.id > current.id ? entry : current, null);
    const retainedStart = audit.entries[0]?.at ?? null;
    const comparison = query?.compare === 'previous'
      ? previousWindowComparison(audit, preset.filters, sinceMs ?? Date.parse(retainedStart ?? new Date(nowMs).toISOString()),
        untilMs ?? nowMs, nowMs, retentionMs)
      : undefined;
    const dailyTrend = trendDays === undefined ? undefined : presetDailyTrend(audit, auditInput, preset.filters,
      trendDays, trendOutcome, trendThreshold, nowMs, retentionMs);
    return { id: preset.id, name: preset.name, revision: preset.revision, matchingEntries: matching.length,
      window: { from: sinceMs === null ? retainedStart : new Date(sinceMs).toISOString(),
        through: new Date(untilMs ?? nowMs).toISOString() },
      byOutcome, byStatus: [...statusCounts].sort(([left], [right]) => left - right)
        .map(([status, count]) => ({ status, count })),
      lastMatch: latest ? { id: latest.id, at: latest.at, action: latest.action, status: latest.status,
        outcome: latest.outcome } : null,
      ...(comparison === undefined ? {} : { comparison }), ...(dailyTrend === undefined ? {} : { dailyTrend }) };
  }).filter(report => (needle === null || report.id.toLocaleLowerCase('en-US').includes(needle) || report.name.toLocaleLowerCase('en-US').includes(needle)) &&
    (query?.minMatchingEntries === null || query?.minMatchingEntries === undefined || report.matchingEntries >= query.minMatchingEntries) &&
    (query?.minSuccessEntries === null || query?.minSuccessEntries === undefined ||
      report.byOutcome.success >= query.minSuccessEntries) &&
    (query?.minRejectedEntries === null || query?.minRejectedEntries === undefined ||
      report.byOutcome.rejected >= query.minRejectedEntries) &&
    (query?.minFailedEntries === null || query?.minFailedEntries === undefined ||
      report.byOutcome.failed >= query.minFailedEntries) &&
    (query?.outcome === null || query?.outcome === undefined || report.byOutcome[query.outcome] > 0) &&
    (statusClass === null || report.byStatus.some(row => Math.floor(row.status / 100) === Number(statusClass[0]))) &&
    (status === null || report.byStatus.some(row => row.status === status && row.count >= (minStatusEntries ?? 1))) &&
    (query?.trendDirection === null || query?.trendDirection === undefined ||
      report.dailyTrend?.direction === query.trendDirection));
  return { scope: 'audit_filter_preset_statistics' as const, generatedAt: new Date(nowMs).toISOString(),
    degraded: presets.degraded, auditRetainedEntries: audit.entries.length,
    ...(query === undefined ? {} : { filters: { presetIds: query.presetIds, requires: query.requires, excludes: query.excludes,
      q: query.q, minMatchingEntries: query.minMatchingEntries,
      minSuccessEntries: query.minSuccessEntries ?? null, minRejectedEntries: query.minRejectedEntries ?? null,
      minFailedEntries: query.minFailedEntries ?? null,
      outcome: query.outcome, statusClass: query.statusClass, since: query.since, until: query.until,
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.minStatusEntries === undefined ? {} : { minStatusEntries: query.minStatusEntries }),
      compare: query.compare, ...(trendDays === undefined ? {} : { trendDays, trendOutcome,
        trendDirection: query.trendDirection ?? null, trendThresholdPercentagePoints: trendThreshold }) },
      matchedPresets: reports.length }), statistics: reports };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = typeof value === 'string' && /^[\s]*[=+@-]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function auditFilterPresetStatisticsDownload(presetInput: unknown, auditInput: unknown,
  query: AuditFilterPresetStatisticsQuery, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS) {
  const report = auditFilterPresetStatistics(presetInput, auditInput, nowMs, query, retentionMs);
  if (query.format === 'json') return { format: query.format, filename: 'subhub-audit-filter-preset-statistics.json',
    contentType: 'application/json; charset=utf-8', text: JSON.stringify(report) };
  if (query.format === 'ndjson') return { format: query.format, filename: 'subhub-audit-filter-preset-statistics.ndjson',
    contentType: 'application/x-ndjson; charset=utf-8',
    text: [JSON.stringify({ type: 'metadata', ...report, statistics: undefined }),
      ...report.statistics.map(statistic => JSON.stringify({ type: 'statistic', ...statistic }))].join('\n') + '\n' };
  const columns = ['record_type', 'generated_at', 'scope', 'filters', 'matched_presets', 'preset_id', 'preset_name',
    'revision', 'matching_entries', 'window_from', 'window_through', 'success', 'rejected', 'failed', 'by_status', 'last_match_id', 'last_match_at',
    'last_match_action', 'last_match_status', 'last_match_outcome', 'comparison', 'daily_trend'];
  const row = (values: unknown[]) => values.map(csvCell).join(',') + '\r\n';
  const text = '\uFEFF' + row(columns) + row(['metadata', report.generatedAt, report.scope, report.filters,
    report.matchedPresets, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null]) +
    report.statistics.map(statistic => row(['statistic', null, null, null, null, statistic.id, statistic.name, statistic.revision,
      statistic.matchingEntries, statistic.window.from, statistic.window.through, statistic.byOutcome.success, statistic.byOutcome.rejected, statistic.byOutcome.failed,
      statistic.byStatus, statistic.lastMatch?.id ?? null, statistic.lastMatch?.at ?? null, statistic.lastMatch?.action ?? null,
      statistic.lastMatch?.status ?? null, statistic.lastMatch?.outcome ?? null, statistic.comparison ?? null,
      statistic.dailyTrend ?? null])).join('');
  return { format: query.format, filename: 'subhub-audit-filter-preset-statistics.csv',
    contentType: 'text/csv; charset=utf-8', text };
}
