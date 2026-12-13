import { validateConfigPolicyBundle, type ConfigPolicyBundle } from './config-history';
import { PublicError, textEncoder } from './util';

export const CONFIG_SNAPSHOT_DIFF_LIMITS = Object.freeze({ bytesPerSnapshot: 120 * 1024, policyCount: 4 });
const policyPaths = ['distributionOrder', 'smartGroups', 'retention', 'exportTemplate'] as const;
type Snapshot = { policies: ConfigPolicyBundle; revision: number | null };

const invalid = () => new PublicError('配置快照比较输入无效');
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isRecord(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function boundedSnapshot(input: unknown): Snapshot {
  let bytes: number;
  try { bytes = textEncoder.encode(JSON.stringify(input)).byteLength; }
  catch { throw invalid(); }
  if (bytes > CONFIG_SNAPSHOT_DIFF_LIMITS.bytesPerSnapshot) throw invalid();
  if (!isRecord(input)) throw invalid();
  if (Object.keys(input).length === policyPaths.length && policyPaths.every(key => Object.hasOwn(input, key))) {
    return { policies: validateConfigPolicyBundle(input), revision: null };
  }
  if (Object.keys(input).length === 3 && Object.keys(input).every(key => ['revision', 'at', 'policies'].includes(key)) &&
      Number.isSafeInteger(input.revision) && Number(input.revision) >= 0 && Number.isSafeInteger(input.at) &&
      Number(input.at) >= 0 && Number(input.at) <= 8_640_000_000_000_000) {
    return { policies: validateConfigPolicyBundle(input.policies), revision: Number(input.revision) };
  }
  throw invalid();
}

export function compareConfigSnapshots(left: unknown, right: unknown) {
  const before = boundedSnapshot(left), after = boundedSnapshot(right);
  const changedPolicies = policyPaths.filter(path => canonical(before.policies[path]) !== canonical(after.policies[path]));
  return {
    version: 1 as const,
    scope: 'nonsecret_configuration_policy_diff' as const,
    fromRevision: before.revision,
    toRevision: after.revision,
    changedPolicies,
    unchangedPolicies: policyPaths.filter(path => !changedPolicies.includes(path)),
    summary: { changedCount: changedPolicies.length, unchangedCount: policyPaths.length - changedPolicies.length,
      identical: changedPolicies.length === 0 },
  };
}
