import { PublicError } from './util';

export type NodeNameConflict = 'source-owned' | 'preserve-existing' | 'unshared-source-owned';
export interface NodeMergePolicy { nameConflict: NodeNameConflict }

export const DEFAULT_NODE_MERGE_POLICY: Readonly<NodeMergePolicy> = Object.freeze({ nameConflict: 'source-owned' });

export function normalizeNodeMergePolicy(value: unknown): NodeMergePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 1 || !Object.hasOwn(value, 'nameConflict') ||
      !['source-owned', 'preserve-existing', 'unshared-source-owned'].includes((value as NodeMergePolicy).nameConflict)) {
    throw new PublicError('node_merge_policy 需包含有效的 nameConflict 策略');
  }
  return { nameConflict: (value as NodeMergePolicy).nameConflict };
}

export function readNodeMergePolicy(value: unknown): NodeMergePolicy {
  try { return normalizeNodeMergePolicy(value); }
  catch { return { ...DEFAULT_NODE_MERGE_POLICY }; }
}

export function canRenameSourceNode(policy: NodeMergePolicy, owner: string, incoming: string, shared: boolean): boolean {
  return owner === incoming && policy.nameConflict !== 'preserve-existing' &&
    (policy.nameConflict !== 'unshared-source-owned' || !shared);
}
