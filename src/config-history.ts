import { validateDistributionOrderPolicy, type DistributionOrderPolicy } from './distribution-order';
import { validateSmartGroupsPolicy, type SmartGroupsPolicy } from './smart-groups';
import { normalizeRetentionPolicy, type RetentionPolicy } from './retention-policy';
import { validateExportTemplatePolicy, type ExportTemplatePolicy } from './export-templates';
import { PublicError, textEncoder } from './util';

export const CONFIG_HISTORY_LIMITS = Object.freeze({ entries: 20, bytes: 120 * 1024 });
export interface ConfigPolicyBundle {
  distributionOrder: DistributionOrderPolicy;
  smartGroups: SmartGroupsPolicy;
  retention: RetentionPolicy;
  exportTemplate: ExportTemplatePolicy;
}
export interface ConfigHistoryEntry { revision: number; at: number; policies: ConfigPolicyBundle }
export interface ConfigHistory { version: 1; revision: number; entries: ConfigHistoryEntry[] }

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const empty = (): ConfigHistory => ({ version: 1, revision: 0, entries: [] });
const invalid = () => new PublicError('配置历史或版本无效');

export function validateConfigPolicyBundle(input: unknown): ConfigPolicyBundle {
  if (!record(input) || !exact(input, ['distributionOrder', 'smartGroups', 'retention', 'exportTemplate'])) throw invalid();
  return {
    distributionOrder: validateDistributionOrderPolicy(input.distributionOrder),
    smartGroups: validateSmartGroupsPolicy(input.smartGroups),
    retention: normalizeRetentionPolicy(input.retention),
    exportTemplate: validateExportTemplatePolicy(input.exportTemplate),
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (record(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

export function normalizeConfigHistory(input: unknown): ConfigHistory {
  try {
    if (!record(input) || !exact(input, ['version', 'revision', 'entries']) || input.version !== 1 || !integer(input.revision) ||
        !Array.isArray(input.entries) || input.entries.length > CONFIG_HISTORY_LIMITS.entries ||
        textEncoder.encode(JSON.stringify(input)).byteLength > CONFIG_HISTORY_LIMITS.bytes) return empty();
    const entries: ConfigHistoryEntry[] = [];
    for (const value of input.entries) {
      if (!record(value) || !exact(value, ['revision', 'at', 'policies']) || !integer(value.revision) || !integer(value.at) ||
          value.at > 8_640_000_000_000_000 || value.revision > input.revision ||
          entries.length > 0 && value.revision <= entries[entries.length - 1].revision) return empty();
      entries.push({ revision: value.revision, at: value.at, policies: validateConfigPolicyBundle(value.policies) });
    }
    if (entries.length ? entries[entries.length - 1].revision !== input.revision : input.revision !== 0) return empty();
    return { version: 1, revision: input.revision, entries };
  } catch { return empty(); }
}

export function recordConfigChange(input: ConfigHistory, beforeInput: unknown, afterInput: unknown, now = Date.now()): ConfigHistory {
  const state = normalizeConfigHistory(input);
  const before = validateConfigPolicyBundle(beforeInput), after = validateConfigPolicyBundle(afterInput);
  if (!integer(now) || now > 8_640_000_000_000_000) throw invalid();
  if (canonical(before) === canonical(after)) return state;
  if (state.revision >= Number.MAX_SAFE_INTEGER || state.entries.length &&
      canonical(state.entries[state.entries.length - 1].policies) !== canonical(before)) throw invalid();
  const entries = [...state.entries];
  if (!entries.length) entries.push({ revision: state.revision, at: now, policies: before });
  entries.push({ revision: state.revision + 1, at: now, policies: after });
  const result: ConfigHistory = { version: 1, revision: state.revision + 1, entries };
  while (entries.length > CONFIG_HISTORY_LIMITS.entries || textEncoder.encode(JSON.stringify(result)).byteLength > CONFIG_HISTORY_LIMITS.bytes) {
    if (entries.length <= 1) throw invalid();
    entries.shift();
  }
  return result;
}

export function rollbackConfig(input: ConfigHistory, targetRevision: unknown, expectedRevision: unknown, currentInput: unknown, now = Date.now()) {
  const state = normalizeConfigHistory(input), current = validateConfigPolicyBundle(currentInput);
  if (!integer(targetRevision) || !integer(expectedRevision) || state.revision !== expectedRevision) throw invalid();
  const target = state.entries.find(entry => entry.revision === targetRevision);
  if (!target || canonical(state.entries[state.entries.length - 1]?.policies) !== canonical(current)) throw invalid();
  const policies = validateConfigPolicyBundle(target.policies);
  return { state: recordConfigChange(state, current, policies, now), policies };
}

export function configHistoryView(input: ConfigHistory) {
  const state = normalizeConfigHistory(input);
  return { version: 1 as const, revision: state.revision, entries: state.entries.map(({ revision, at }) => ({ revision, at })) };
}
