import { PublicError, textEncoder } from './util';

export interface DistributionAffinity { regions: string[]; carriers: string[] }
export interface DistributionOrderPolicy { version: 1; enabled: boolean; nodeAffinities: Record<string, DistributionAffinity> }
export interface DistributionOrderHints { region: string | null; carrier: string | null }
export const DISTRIBUTION_ORDER_LIMITS = Object.freeze({ nodes: 100, regionsPerNode: 8, carriersPerNode: 8, bytes: 64 * 1024 });
const validRegion = (value: unknown): value is string => typeof value === 'string' && /^[A-Z]{2}$/.test(value);
const validCarrier = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, names: string[]) => Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const disabledPolicy = (): DistributionOrderPolicy => ({ version: 1, enabled: false, nodeAffinities: Object.create(null) });

export function validateDistributionOrderPolicy(input: unknown): DistributionOrderPolicy {
  const invalid = () => new PublicError('分发排序策略无效');
  if (!record(input) || !exactKeys(input, ['version', 'enabled', 'nodeAffinities']) || input.version !== 1 ||
      typeof input.enabled !== 'boolean' || !record(input.nodeAffinities) || Object.keys(input.nodeAffinities).length > DISTRIBUTION_ORDER_LIMITS.nodes) throw invalid();
  const policy = disabledPolicy();
  policy.enabled = input.enabled;
  for (const [nodeId, affinity] of Object.entries(input.nodeAffinities)) {
    if (!/^[\w-]{1,128}$/.test(nodeId) || !record(affinity) || !exactKeys(affinity, ['regions', 'carriers']) ||
        !Array.isArray(affinity.regions) || affinity.regions.length > DISTRIBUTION_ORDER_LIMITS.regionsPerNode ||
        !affinity.regions.every(validRegion) || new Set(affinity.regions).size !== affinity.regions.length ||
        !Array.isArray(affinity.carriers) || affinity.carriers.length > DISTRIBUTION_ORDER_LIMITS.carriersPerNode ||
        !affinity.carriers.every(validCarrier) || new Set(affinity.carriers).size !== affinity.carriers.length) throw invalid();
    policy.nodeAffinities[nodeId] = { regions: [...affinity.regions].sort(), carriers: [...affinity.carriers].sort() };
  }
  if (textEncoder.encode(JSON.stringify(policy)).byteLength > DISTRIBUTION_ORDER_LIMITS.bytes) throw invalid();
  return policy;
}

export function normalizeDistributionOrderPolicy(input: unknown): DistributionOrderPolicy {
  try { return validateDistributionOrderPolicy(input); } catch { return disabledPolicy(); }
}

export function parseDistributionOrderHints(url: URL): DistributionOrderHints {
  const region = url.searchParams.get('region'), carrier = url.searchParams.get('carrier');
  if (url.searchParams.getAll('region').length > 1 || url.searchParams.getAll('carrier').length > 1 ||
      region !== null && !validRegion(region) || carrier !== null && !validCarrier(carrier)) throw new PublicError('分发排序参数无效');
  return { region, carrier };
}

export function orderDistributionNodes<Node extends { id: string; country?: string; pinned?: unknown }>(
  nodes: Node[], policy: DistributionOrderPolicy, hints: DistributionOrderHints): Node[] {
  if (!policy.enabled || hints.region === null && hints.carrier === null) return [...nodes];
  const ranked = nodes.map((node, index) => {
    const affinity = Object.hasOwn(policy.nodeAffinities, node.id) ? policy.nodeAffinities[node.id] : undefined;
    const region = hints.region !== null && (node.country === hints.region || !!affinity?.regions.includes(hints.region));
    const carrier = hints.carrier !== null && !!affinity?.carriers.includes(hints.carrier);
    return { node, index, pinned: node.pinned === true || node.pinned === 1, rank: Number(region) * 2 + Number(carrier) };
  });
  ranked.sort((first, second) => Number(second.pinned) - Number(first.pinned) || second.rank - first.rank || first.index - second.index);
  return ranked.map(item => item.node);
}
