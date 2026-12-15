import { isAuditedAction } from './audit-log';
import { PublicError } from './util';

export const AUDIT_FILTER_PRESET_LIMITS = Object.freeze({ presets: 24, idLength: 64, nameLength: 80, lookbackDays: 7,
  bundleBytes: 16 * 1024 });

export type AuditFilterOutcome = 'success' | 'rejected' | 'failed';

export interface AuditFilterPresetFilters {
  action: string | null;
  outcome: AuditFilterOutcome | null;
  status: number | null;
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
  version: 1;
  revision: number;
  presets: AuditFilterPreset[];
}

export interface AuditFilterPresetsRead {
  state: AuditFilterPresetsState;
  degraded: boolean;
  migrated: false;
}

type AuditFilterPresetCommand =
  | { action: 'create'; expectedStateRevision: number; id: string; name: string; filters: unknown }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string; name?: string; filters?: unknown }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string };

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const stateKeys = new Set(['version', 'revision', 'presets']);
const presetKeys = new Set(['id', 'name', 'filters', 'revision', 'createdAt', 'updatedAt']);
const bundlePresetKeys = new Set(['id', 'name', 'filters']);
const bundleKeys = new Set(['version', 'presets']);
const filterKeys = new Set(['action', 'outcome', 'status', 'lookbackDays']);
const commandKeys: Record<AuditFilterPresetCommand['action'], Set<string>> = {
  create: new Set(['action', 'expectedStateRevision', 'id', 'name', 'filters']),
  update: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'filters']),
  delete: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id']),
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isItemRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
const emptyState = (): AuditFilterPresetsState => ({ version: 1, revision: 0, presets: [] });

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

function parseFilters(value: unknown): AuditFilterPresetFilters | null {
  if (!isRecord(value) || !onlyKeys(value, filterKeys)) return null;
  const action = value.action === undefined || value.action === null ? null : value.action;
  const outcome = value.outcome === undefined || value.outcome === null ? null : value.outcome;
  const status = value.status === undefined || value.status === null ? null : value.status;
  const lookbackDays = value.lookbackDays === undefined || value.lookbackDays === null ? null : value.lookbackDays;
  if (action !== null && (typeof action !== 'string' || !isAuditedAction(action)) ||
      outcome !== null && !['success', 'rejected', 'failed'].includes(String(outcome)) ||
      status !== null && (!Number.isSafeInteger(status) || Number(status) < 100 || Number(status) > 599) ||
      lookbackDays !== null && (!Number.isSafeInteger(lookbackDays) || Number(lookbackDays) < 1 ||
        Number(lookbackDays) > AUDIT_FILTER_PRESET_LIMITS.lookbackDays) ||
      action === null && outcome === null && status === null && lookbackDays === null) return null;
  return { action: action as string | null, outcome: outcome as AuditFilterOutcome | null,
    status: status as number | null, lookbackDays: lookbackDays as number | null };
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

export function readAuditFilterPresets(input: unknown, nowMs = Date.now()): AuditFilterPresetsRead {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return { state: emptyState(), degraded: true, migrated: false };
  if (input === null || input === undefined) return { state: emptyState(), degraded: false, migrated: false };
  if (!isRecord(input) || !onlyKeys(input, stateKeys) || input.version !== 1 || !isRevision(input.revision) ||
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
  return { state: { version: 1, revision: Number(input.revision), presets }, degraded: false, migrated: false };
}

export function normalizeAuditFilterPresets(input: unknown, nowMs = Date.now()): AuditFilterPresetsState {
  return readAuditFilterPresets(input, nowMs).state;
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
    return { state: { version: 1 as const, revision: state.revision + 1, presets: [...state.presets, ...imported] },
      result: { action: 'import' as const, mode: 'merge' as const, imported: imported.length } };
  }

  const replacement = incoming.map(preset => ({ ...preset, revision: 1, createdAt: nowMs, updatedAt: nowMs }));
  const unchanged = replacement.length === state.presets.length && replacement.every((preset, index) => {
    const current = state.presets[index];
    return current && current.id === preset.id && current.name === preset.name &&
      JSON.stringify(current.filters) === JSON.stringify(preset.filters);
  });
  if (unchanged) throw new PublicError('审计筛选预设导入包没有任何变更');
  return { state: { version: 1 as const, revision: state.revision + 1, presets: replacement },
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

  if (action === 'create') {
    const id = presetId(command.id);
    if (!validName(command.name)) throw invalid();
    if (state.presets.some(preset => preset.id === id)) throw new PublicError('审计筛选预设编号已存在');
    if (state.presets.length >= AUDIT_FILTER_PRESET_LIMITS.presets) throw new PublicError('审计筛选预设数量已达上限');
    const preset: AuditFilterPreset = { id, name: command.name, filters: normalizeCommandFilters(command.filters),
      revision: 1, createdAt: nowMs, updatedAt: nowMs };
    return { state: { version: 1 as const, revision: state.revision + 1, presets: [...state.presets, preset] },
      result: { action, preset } };
  }

  const id = presetId(command.id);
  const current = state.presets.find(preset => preset.id === id);
  if (!current) return null;
  if (current.revision !== expectedItemRevision(command.expectedRevision)) {
    throw new PublicError('审计筛选预设版本冲突');
  }
  if (action === 'delete') return { state: { version: 1 as const, revision: state.revision + 1,
    presets: state.presets.filter(preset => preset.id !== current.id) }, result: { action, preset: current } };

  const name = Object.hasOwn(command, 'name') ? command.name : current.name;
  const filters = Object.hasOwn(command, 'filters') ? normalizeCommandFilters(command.filters) : current.filters;
  if (!validName(name) || !Object.hasOwn(command, 'name') && !Object.hasOwn(command, 'filters')) throw invalid();
  if (name === current.name && JSON.stringify(filters) === JSON.stringify(current.filters)) {
    throw new PublicError('审计筛选预设没有任何变更');
  }
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计筛选预设版本已达上限');
  const updated: AuditFilterPreset = { ...current, name, filters, revision: current.revision + 1, updatedAt: nowMs };
  return { state: { version: 1 as const, revision: state.revision + 1,
    presets: state.presets.map(preset => preset.id === id ? updated : preset) }, result: { action, preset: updated } };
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
  if (presetIds.length !== 1 || !validId(presetIds[0])) throw new PublicError('审计筛选预设查询无效');
  const preset = resolveAuditFilterPreset(input, presetIds[0], nowMs);
  if (!preset) throw new PublicError('审计筛选预设不存在');
  applied.searchParams.delete('presetId');
  const addFilter = (key: string, value: string | null) => {
    if (value === null) return;
    if (applied.searchParams.has(key) && applied.searchParams.get(key) !== value) {
      throw new PublicError('审计筛选预设与显式筛选冲突');
    }
    if (!applied.searchParams.has(key)) applied.searchParams.set(key, value);
  };
  addFilter('action', preset.filters.action);
  addFilter('outcome', preset.filters.outcome);
  addFilter('status', preset.filters.status === null ? null : String(preset.filters.status));
  if (preset.filters.lookbackDays !== null) {
    if (applied.searchParams.has('since')) throw new PublicError('审计筛选预设与显式筛选冲突');
    const since = new Date(nowMs - preset.filters.lookbackDays * 86_400_000).toISOString();
    applied.searchParams.set('since', since);
  }
  return applied;
}
