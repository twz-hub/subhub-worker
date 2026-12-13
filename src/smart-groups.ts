import type { NodeRecord } from './types';
import { PublicError } from './util';

export type SmartGroupDimension = 'country' | 'protocol' | 'health';
export interface SmartGroupsPolicy { version: 1; enabled: boolean; dimension: SmartGroupDimension }
const dimensions = new Set<SmartGroupDimension>(['country', 'protocol', 'health']);
const disabled = (): SmartGroupsPolicy => ({ version: 1, enabled: false, dimension: 'country' });

export function validateSmartGroupsPolicy(input: unknown): SmartGroupsPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PublicError('智能分组策略无效');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).length !== 3 || !['version', 'enabled', 'dimension'].every(field => Object.hasOwn(value, field)) ||
      value.version !== 1 || typeof value.enabled !== 'boolean' ||
      typeof value.dimension !== 'string' || !dimensions.has(value.dimension as SmartGroupDimension)) {
    throw new PublicError('智能分组策略无效');
  }
  return { version: 1, enabled: value.enabled, dimension: value.dimension as SmartGroupDimension };
}

export function normalizeSmartGroupsPolicy(input: unknown): SmartGroupsPolicy {
  try { return validateSmartGroupsPolicy(input); } catch { return disabled(); }
}

function key(node: NodeRecord, dimension: SmartGroupDimension): string {
  if (dimension === 'country') return /^[A-Z]{2}$/.test(node.country) ? node.country : 'OTHER';
  if (dimension === 'protocol') return /^[a-z0-9-]{1,24}$/i.test(node.type) ? node.type.toLowerCase() : 'unknown';
  return node.status === 'alive' ? 'alive' : node.status === 'dead' ? 'dead' : 'unmeasured';
}

export function applySmartGroups<Node extends NodeRecord>(nodes: Node[], policy: SmartGroupsPolicy): Node[] {
  if (nodes.length > 5000) throw new PublicError('智能分组节点数量超过限制');
  if (!policy.enabled) return nodes.map(node => ({ ...node }));
  return nodes.map(node => {
    if (node.node_group) return { ...node, export_groups: [{ key: 'G|' + node.node_group, label: '🏷️ ' + node.node_group }] };
    const value = key(node, policy.dimension);
    return { ...node, export_groups: [{ key: 'S|' + policy.dimension + ':' + value, label: '智能 · ' + value }] };
  });
}
