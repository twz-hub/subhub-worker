import { PublicError } from './util';

export const SOURCE_LABEL_LIMITS = Object.freeze({ sources: 100, groupCharacters: 40, tags: 10, tagCharacters: 24 });
export interface SourceLabels { group: string; tags: string[] }
export interface SourceLabelsEntry extends SourceLabels { updatedAt: number }
export interface SourceLabelsState { version: 1; entries: Record<string, SourceLabelsEntry> }

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function label(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)) {
    throw new PublicError('来源分组或标签格式无效');
  }
  const normalized = value.normalize('NFC').trim();
  if ([...normalized].length > maximum) throw new PublicError('来源分组或标签过长');
  return normalized;
}

export function normalizeSourceLabelsValue(value: unknown): SourceLabels {
  if (!record(value) || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'group') ||
      !Object.hasOwn(value, 'tags') || !Array.isArray(value.tags) || value.tags.length > SOURCE_LABEL_LIMITS.tags) {
    throw new PublicError('来源分组或标签格式无效');
  }
  const group = label(value.group, SOURCE_LABEL_LIMITS.groupCharacters);
  const tags = [...new Set(value.tags.map(tag => label(tag, SOURCE_LABEL_LIMITS.tagCharacters)))];
  if (tags.some(tag => !tag)) throw new PublicError('来源标签不能为空');
  return { group, tags };
}

export function normalizeSourceLabels(input: unknown, nowMs = Date.now()): SourceLabelsState {
  const state: SourceLabelsState = { version: 1, entries: Object.create(null) };
  if (!record(input) || input.version !== 1 || !record(input.entries)) return state;
  for (const sourceId of Object.keys(input.entries).sort()) {
    if (Object.keys(state.entries).length >= SOURCE_LABEL_LIMITS.sources) break;
    const entry = input.entries[sourceId];
    if (!validId(sourceId) || !record(entry) || !Number.isSafeInteger(entry.updatedAt) ||
        Number(entry.updatedAt) < 0 || Number(entry.updatedAt) > nowMs) continue;
    try {
      const normalized = normalizeSourceLabelsValue({ group: entry.group, tags: entry.tags });
      if (normalized.group || normalized.tags.length) state.entries[sourceId] = { ...normalized, updatedAt: Number(entry.updatedAt) };
    } catch {}
  }
  return state;
}

export function setSourceLabels(input: SourceLabelsState, sourceId: string, value: unknown, nowMs = Date.now()): SourceLabelsState {
  if (!validId(sourceId) || !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    throw new PublicError('来源分组参数无效');
  }
  const normalized = normalizeSourceLabelsValue(value);
  const state = normalizeSourceLabels(input, nowMs);
  if (!normalized.group && !normalized.tags.length) { delete state.entries[sourceId]; return state; }
  if (!Object.hasOwn(state.entries, sourceId) && Object.keys(state.entries).length >= SOURCE_LABEL_LIMITS.sources) {
    throw new PublicError('来源分组容量已满');
  }
  const previous = state.entries[sourceId];
  if (previous && previous.group === normalized.group && JSON.stringify(previous.tags) === JSON.stringify(normalized.tags)) return state;
  state.entries[sourceId] = { ...normalized, updatedAt: nowMs };
  return state;
}

export function pruneSourceLabels(input: SourceLabelsState, existingIds: string[], nowMs = Date.now()): SourceLabelsState {
  const state = normalizeSourceLabels(input, nowMs);
  const allowed = new Set(existingIds.filter(validId).slice(0, SOURCE_LABEL_LIMITS.sources));
  for (const sourceId of Object.keys(state.entries)) if (!allowed.has(sourceId)) delete state.entries[sourceId];
  return state;
}

export function sourceLabelsView(input: SourceLabelsState, existingIds: string[], nowMs = Date.now()) {
  const state = normalizeSourceLabels(input, nowMs);
  return [...new Set(existingIds.filter(validId))].sort().slice(0, SOURCE_LABEL_LIMITS.sources).map(sourceId => {
    const entry = state.entries[sourceId];
    return { id: sourceId, group: entry?.group ?? '', tags: [...(entry?.tags ?? [])], updatedAt: entry?.updatedAt ?? null };
  });
}
