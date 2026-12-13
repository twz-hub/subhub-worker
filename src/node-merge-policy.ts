import { PublicError } from './util';

export type NodeNameConflict = 'source-owned' | 'preserve-existing' | 'unshared-source-owned' | 'preserve-pinned';
export type NodeCountryConflict = 'follow-name' | 'preserve-existing';
export interface NodeMergePolicy { nameConflict: NodeNameConflict; countryConflict?: NodeCountryConflict }

export const DEFAULT_NODE_MERGE_POLICY: Readonly<NodeMergePolicy> = Object.freeze({ nameConflict: 'source-owned', countryConflict: 'follow-name' });

export function normalizeNodeMergePolicy(value: unknown): NodeMergePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['nameConflict', 'countryConflict'].includes(key)) || !Object.hasOwn(value, 'nameConflict') ||
      !['source-owned', 'preserve-existing', 'unshared-source-owned', 'preserve-pinned'].includes((value as NodeMergePolicy).nameConflict) ||
      Object.hasOwn(value, 'countryConflict') && !['follow-name', 'preserve-existing'].includes((value as NodeMergePolicy).countryConflict!)) {
    throw new PublicError('node_merge_policy 需包含有效的 nameConflict 和可选 countryConflict 策略');
  }
  return { nameConflict: (value as NodeMergePolicy).nameConflict,
    countryConflict: (value as NodeMergePolicy).countryConflict ?? 'follow-name' };
}

export function readNodeMergePolicy(value: unknown): NodeMergePolicy {
  try { return normalizeNodeMergePolicy(value); }
  catch { return { ...DEFAULT_NODE_MERGE_POLICY }; }
}

export function canRenameSourceNode(policy: NodeMergePolicy, owner: string, incoming: string, shared: boolean, pinned = false): boolean {
  return owner === incoming && policy.nameConflict !== 'preserve-existing' &&
    (policy.nameConflict !== 'preserve-pinned' || !pinned) &&
    (policy.nameConflict !== 'unshared-source-owned' || !shared);
}
