import { PublicError } from './util';

export const DEDUP_PREVIEW_LIMITS = { nodes: 5000, groups: 100, members: 100 } as const;

export interface DedupPreviewNode {
  id: string;
  fingerprint: string;
  source?: string;
  created?: string;
  pinned?: boolean | number;
  endpointFingerprint?: string;
}

export interface DedupPreview {
  version: 1;
  candidates: Array<{ keeperId: string; duplicateIds: string[]; memberCount: number; reason: 'same-fingerprint' }>;
  conflicts: Array<{ ids: string[]; reason: 'same-endpoint-different-identity' }>;
  counts: { nodes: number; candidateGroups: number; redundantNodes: number; conflictGroups: number };
}

function validatedNode(value: unknown): DedupPreviewNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PublicError('去重节点格式无效');
  const node = value as Record<string, unknown>;
  if (typeof node.id !== 'string' || !/^[\w-]{1,128}$/.test(node.id) ||
      typeof node.fingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(node.fingerprint)) {
    throw new PublicError('去重节点标识无效');
  }
  if (node.endpointFingerprint !== undefined &&
      (typeof node.endpointFingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(node.endpointFingerprint))) {
    throw new PublicError('去重端点标识无效');
  }
  if ((node.source !== undefined && (typeof node.source !== 'string' || node.source.length > 2048)) ||
      (node.created !== undefined && (typeof node.created !== 'string' || node.created.length > 64)) ||
      (node.pinned !== undefined && ![true, false, 0, 1].includes(node.pinned as boolean | number))) {
    throw new PublicError('去重节点元数据无效');
  }
  return {
    id: node.id, fingerprint: node.fingerprint.toLowerCase(), source: node.source as string | undefined,
    created: node.created as string | undefined, pinned: node.pinned as boolean | number | undefined,
    endpointFingerprint: (node.endpointFingerprint as string | undefined)?.toLowerCase(),
  };
}

function addMember(groups: Map<string, DedupPreviewNode[]>, key: string, node: DedupPreviewNode): void {
  const members = groups.get(key) || [];
  if (members.length >= DEDUP_PREVIEW_LIMITS.members) throw new PublicError('去重候选组超过成员上限');
  members.push(node);
  groups.set(key, members);
}

const compareText = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;

export function buildDedupPreview(input: unknown): DedupPreview {
  if (!Array.isArray(input) || input.length > DEDUP_PREVIEW_LIMITS.nodes) throw new PublicError('去重节点数量无效');
  const identities = new Map<string, DedupPreviewNode[]>();
  const endpoints = new Map<string, DedupPreviewNode[]>();
  const ids = new Set<string>();
  for (const value of input) {
    const node = validatedNode(value);
    if (ids.has(node.id)) throw new PublicError('去重节点标识重复');
    ids.add(node.id);
    addMember(identities, node.fingerprint, node);
    if (node.endpointFingerprint) addMember(endpoints, node.endpointFingerprint, node);
  }
  const candidates: DedupPreview['candidates'] = [];
  for (const members of identities.values()) {
    if (members.length < 2) continue;
    members.sort((left, right) => Number(!!left.source?.startsWith('sub:')) - Number(!!right.source?.startsWith('sub:')) ||
      Number(!!right.pinned) - Number(!!left.pinned) || compareText(left.created || '', right.created || '') || compareText(left.id, right.id));
    candidates.push({ keeperId: members[0].id, duplicateIds: members.slice(1).map(node => node.id).sort(compareText),
      memberCount: members.length, reason: 'same-fingerprint' });
  }
  const conflicts: DedupPreview['conflicts'] = [];
  for (const members of endpoints.values()) {
    if (new Set(members.map(node => node.fingerprint)).size < 2) continue;
    conflicts.push({ ids: members.map(node => node.id).sort(compareText), reason: 'same-endpoint-different-identity' });
  }
  if (candidates.length + conflicts.length > DEDUP_PREVIEW_LIMITS.groups) throw new PublicError('去重候选组超过数量上限');
  candidates.sort((left, right) => compareText(left.keeperId, right.keeperId));
  conflicts.sort((left, right) => compareText(left.ids[0], right.ids[0]));
  return { version: 1, candidates, conflicts, counts: { nodes: input.length, candidateGroups: candidates.length,
    redundantNodes: candidates.reduce((total, group) => total + group.duplicateIds.length, 0), conflictGroups: conflicts.length } };
}
