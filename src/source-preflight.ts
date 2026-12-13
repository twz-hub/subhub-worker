import { PublicError } from './util';

export type SourcePreflightAction = 'retain-last-good' | 'reject';
export interface SourcePreflightPolicy {
  enabled: boolean;
  minExistingNodes: number;
  maxDropPercent: number;
  onAnomaly: SourcePreflightAction;
}

export const DEFAULT_SOURCE_PREFLIGHT_POLICY: Readonly<SourcePreflightPolicy> = Object.freeze({
  enabled: false, minExistingNodes: 10, maxDropPercent: 80, onAnomaly: 'retain-last-good',
});

export interface SourcePreflightInput {
  errors: unknown[];
  nodeCount: number;
  previousCount: number;
  kind: string;
}

export function normalizeSourcePreflightPolicy(value: unknown): SourcePreflightPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PublicError('source_preflight_policy 格式无效');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['enabled', 'minExistingNodes', 'maxDropPercent', 'onAnomaly'].includes(key)) ||
      typeof record.enabled !== 'boolean' || !Number.isSafeInteger(record.minExistingNodes) ||
      Number(record.minExistingNodes) < 1 || Number(record.minExistingNodes) > 5000 ||
      !Number.isSafeInteger(record.maxDropPercent) || Number(record.maxDropPercent) < 1 || Number(record.maxDropPercent) > 100 ||
      !['retain-last-good', 'reject'].includes(String(record.onAnomaly))) {
    throw new PublicError('source_preflight_policy 阈值或动作无效');
  }
  return { enabled: record.enabled, minExistingNodes: Number(record.minExistingNodes),
    maxDropPercent: Number(record.maxDropPercent), onAnomaly: record.onAnomaly as SourcePreflightAction };
}

export function readSourcePreflightPolicy(value: unknown): SourcePreflightPolicy {
  try { return normalizeSourcePreflightPolicy(value); }
  catch { return { ...DEFAULT_SOURCE_PREFLIGHT_POLICY }; }
}

export function evaluateSourcePreflight(input: SourcePreflightInput, policy: SourcePreflightPolicy = DEFAULT_SOURCE_PREFLIGHT_POLICY) {
  const nodeCount = Number.isSafeInteger(input.nodeCount) && input.nodeCount >= 0 ? input.nodeCount : 0;
  const previousCount = Number.isSafeInteger(input.previousCount) && input.previousCount >= 0 ? input.previousCount : 0;
  const errors = Array.isArray(input.errors) ? input.errors.length : 1;
  const exactDropPercent = previousCount ? Math.max(0, (previousCount - nodeCount) * 100 / previousCount) : 0;
  const dropPercent = Math.round(exactDropPercent * 100) / 100;
  const reasons: string[] = [];
  if (errors) reasons.push('parse_incomplete');
  if (!nodeCount) reasons.push('empty_replacement');
  if (policy.enabled && previousCount >= policy.minExistingNodes && nodeCount > 0 && exactDropPercent > policy.maxDropPercent) {
    reasons.push('node_count_drop');
  }
  const anomalous = reasons.length > 0;
  const action = anomalous && policy.enabled && reasons.length === 1 && reasons.includes('node_count_drop') ? policy.onAnomaly : 'reject';
  return { healthy: !anomalous, decision: !anomalous ? 'accept' as const : action === 'retain-last-good' ? 'retain-last-good' as const : 'reject' as const,
    codes: reasons, kind: /^[a-z0-9_-]{1,32}$/.test(input.kind) ? input.kind : 'unknown',
    nodeCount, previousCount, dropPercent };
}
