import { PublicError } from './util';

export const DEDUP_POLICY_V2_LIMITS = Object.freeze({ nodes: 5000, groups: 100, members: 100,
  sourcesPerNode: 16, sourcePriority: 100, fieldValueLength: 512 });

export type DedupKeeperPriority = 'manual-first' | 'pinned-first' | 'most-complete-first';
export type DedupKeeperReason = 'field_completeness' | 'manual_priority' | 'pinned_priority' | 'configured_source_priority' | 'created_order' | 'stable_id';
export interface DedupPolicyV2 {
  version: 1;
  keeperPriority: DedupKeeperPriority;
  sourcePriority: string[];
}
export interface DedupPolicyV2Input {
  id: string;
  fingerprint: string;
  endpointFingerprint?: string;
  source?: string;
  sourceId?: string;
  sourceIds?: string[];
  created?: string;
  pinned?: boolean | number;
  name?: unknown;
  country?: unknown;
  node_group?: unknown;
  server?: unknown;
  port?: unknown;
  type?: unknown;
}
export interface DedupPolicyV2Plan {
  version: 2;
  scope: 'non_destructive_cross_source_dedup_plan';
  policy: DedupPolicyV2;
  groups: Array<{
    keeperId: string;
    duplicateIds: string[];
    memberCount: number;
    sourceIds: string[];
    sourceCoverage: { distinctSources: number; sourceLinks: number; duplicateOnlySources: number;
      singleDuplicateSources: number; singleSourceMembers: number;
      multiSourceMembers: number; multiSourceMemberPercent: number; unattributedMembers: number };
    keeperSourceCount: number;
    membersWithConfiguredSourcePriority: number;
    keeperPinned: boolean;
    keeperReason: DedupKeeperReason;
    keeperDecision: { runnerUpId: string | null; comparedMembers: number; decisiveCriterion: DedupKeeperReason | null;
      precedingTieBreaks: DedupKeeperReason[] };
    keeperMissingFieldCount: number;
    keeperConflictingFieldCount: number;
    fullyPopulatedConflictFields: number;
    fieldAvailability: Array<{ field: string; keeperPresent: boolean; duplicatePresent: number;
      keeperOnly: boolean; duplicateOnly: boolean; shared: boolean }>;
    fieldConflicts: Array<{ field: string; nodeIds: string[]; distinctValueCount: number;
      keeperValuePresent: boolean; keeperValueMembers: number | null; otherValueMembers: number | null;
      keeperAgreementPercent: number | null }>;
    fieldGaps: Array<{ field: string; presentNodeIds: string[]; missingNodeIds: string[] }>;
    fieldCoverage: Array<{ field: string; presentNodes: number; missingNodes: number; state: 'complete' | 'partial' | 'absent' }>;
  }>;
  conflicts: Array<{ ids: string[]; identityCount: number; distinctSources: number; sharedSourceCount: number;
    commonSourceCount: number; maxIdentitiesPerSource: number;
    identityPairSourceOverlap: { possiblePairs: number; overlappingPairs: number; disjointPairs: number; overlappingPairPercent: number };
    identitiesWithoutSource: number; identitiesWithExactlyOneSource: number; identitiesWithMultipleSources: number;
    sharedNameCount: number; identitiesWithSharedNames: number;
    sameSourceNameCount: number; sourcesWithNameCollisions: number;
    reason: 'same-endpoint-different-identity' }>;
  counts: { nodes: number; candidateGroups: number; groupsWithDuplicateOnlySources: number;
    groupsWithKeeperOnlyFields: number; groupsWithDuplicateOnlyFields: number; groupsWithComplementaryFields: number;
    fieldComplementarity: Array<{ field: typeof fields[number]; keeperMissingGroups: number;
      duplicateAvailableGroups: number; fillableKeeperGaps: number }>;
    redundantNodes: number; conflictGroups: number; conflictGroupsWithSharedSources: number; conflictGroupsWithSharedNames: number;
    conflictGroupsWithSameSourceNameCollisions: number; conflictGroupsWithCommonSources: number;
    keeperConflictBalance: { missing: number; minority: number; tied: number; majority: number };
    keeperReasons: Record<DedupKeeperReason, number> };
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const validFingerprint = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value);
const compareText = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
const invalid = (message = '去重策略输入无效') => new PublicError(message);
const fields = ['name', 'country', 'node_group', 'server', 'port', 'type'] as const;

type Node = DedupPolicyV2Input & { sourceIds: string[]; fingerprint: string; endpointFingerprint?: string };

function sourceIds(input: DedupPolicyV2Input): string[] {
  const values: string[] = [];
  if (input.sourceId !== undefined) values.push(input.sourceId);
  if (input.sourceIds !== undefined) values.push(...input.sourceIds);
  if (typeof input.source === 'string') {
    if (input.source === 'manual') values.push('manual');
    else if (input.source.startsWith('sub:') && validId(input.source.slice(4))) values.push(input.source.slice(4));
  }
  const unique = [...new Set(values)];
  if (unique.length > DEDUP_POLICY_V2_LIMITS.sourcesPerNode || unique.some(value => !validId(value))) throw invalid('去重来源标识无效');
  return unique.sort(compareText);
}

function normalizePolicy(value: unknown): DedupPolicyV2 {
  const input = value === undefined ? {} : value;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const raw = input as Record<string, unknown>;
  const keys = Object.keys(raw);
  if (keys.some(key => !['version', 'keeperPriority', 'sourcePriority'].includes(key))) throw invalid();
  const keeperPriority = raw.keeperPriority === undefined ? 'manual-first' : raw.keeperPriority;
  if (raw.version !== undefined && raw.version !== 1 || !['manual-first', 'pinned-first', 'most-complete-first'].includes(String(keeperPriority))) throw invalid();
  const sourcePriority = raw.sourcePriority === undefined ? [] : raw.sourcePriority;
  if (!Array.isArray(sourcePriority) || sourcePriority.length > DEDUP_POLICY_V2_LIMITS.sourcePriority ||
      sourcePriority.some(value => !validId(value)) || new Set(sourcePriority).size !== sourcePriority.length) throw invalid();
  return { version: 1, keeperPriority: keeperPriority as DedupKeeperPriority, sourcePriority: [...sourcePriority] };
}

function normalizeNode(value: unknown): Node {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('去重节点格式无效');
  const raw = value as Record<string, unknown>;
  if (!validId(raw.id) || !validFingerprint(raw.fingerprint) ||
      raw.endpointFingerprint !== undefined && !validFingerprint(raw.endpointFingerprint) ||
      raw.created !== undefined && (typeof raw.created !== 'string' || raw.created.length > 64) ||
      raw.pinned !== undefined && ![true, false, 0, 1].includes(raw.pinned as boolean | number) ||
      raw.sourceId !== undefined && !validId(raw.sourceId) ||
      raw.sourceIds !== undefined && (!Array.isArray(raw.sourceIds) || raw.sourceIds.some(value => !validId(value)))) throw invalid('去重节点标识无效');
  for (const field of fields) {
    const fieldValue = raw[field];
    if (fieldValue != null && typeof fieldValue !== 'boolean' && !Number.isFinite(fieldValue) &&
        !(typeof fieldValue === 'string' && fieldValue.length <= DEDUP_POLICY_V2_LIMITS.fieldValueLength)) {
      throw invalid('去重节点字段无效');
    }
  }
  const normalized = raw as unknown as DedupPolicyV2Input;
  return { ...normalized, sourceIds: sourceIds(normalized),
    fingerprint: raw.fingerprint.toLowerCase(), endpointFingerprint: raw.endpointFingerprint?.toLowerCase() };
}

function keeperRank(node: Node, policy: DedupPolicyV2): Array<number | string> {
  return keeperRankValue(node, policy);
}

function keeperRankValue(node: Node, policy: DedupPolicyV2): Array<number | string> {
  const manual = node.sourceIds.includes('manual') || node.sourceIds.length === 0;
  const priority = node.sourceIds.reduce((best, source) => {
    const index = policy.sourcePriority.indexOf(source);
    return index >= 0 && index < best ? index : best;
  }, policy.sourcePriority.length + 1);
  const pinned = !!node.pinned;
  if (policy.keeperPriority === 'most-complete-first') {
    const completeness = fields.filter(field => node[field] !== undefined).length;
    return [-completeness, Number(!manual), Number(!pinned), priority, node.created || '', node.id];
  }
  const first = policy.keeperPriority === 'pinned-first' ? Number(!pinned) : Number(!manual);
  const second = policy.keeperPriority === 'pinned-first' ? Number(!manual) : Number(!pinned);
  return [first, second, priority, node.created || '', node.id];
}

function compareNode(left: Node, right: Node, policy: DedupPolicyV2): number {
  const a = keeperRank(left, policy), b = keeperRank(right, policy);
  for (let index = 0; index < a.length; index++) {
    const leftValue = a[index], rightValue = b[index];
    if (leftValue === rightValue) continue;
    return typeof leftValue === 'number' && typeof rightValue === 'number'
      ? leftValue - rightValue : compareText(String(leftValue), String(rightValue));
  }
  return 0;
}

function keeperReason(keeper: Node, runnerUp: Node, policy: DedupPolicyV2): DedupKeeperReason {
  const keeperRank = keeperRankValue(keeper, policy), runnerUpRank = keeperRankValue(runnerUp, policy);
  const firstDifference = keeperRank.findIndex((value, criterionIndex) => value !== runnerUpRank[criterionIndex]);
  return keeperCriterion(firstDifference, policy);
}

function keeperCriterion(criterionIndex: number, policy: DedupPolicyV2): DedupKeeperReason {
  if (policy.keeperPriority === 'most-complete-first') return ['field_completeness', 'manual_priority', 'pinned_priority',
    'configured_source_priority', 'created_order', 'stable_id'][criterionIndex] as DedupKeeperReason;
  if (criterionIndex === 0) return policy.keeperPriority === 'pinned-first' ? 'pinned_priority' : 'manual_priority';
  if (criterionIndex === 1) return policy.keeperPriority === 'pinned-first' ? 'manual_priority' : 'pinned_priority';
  if (criterionIndex === 2) return 'configured_source_priority';
  if (criterionIndex === 3) return 'created_order';
  return 'stable_id';
}

function keeperCriteria(policy: DedupPolicyV2): DedupKeeperReason[] {
  if (policy.keeperPriority === 'most-complete-first') return ['field_completeness', 'manual_priority', 'pinned_priority',
    'configured_source_priority', 'created_order', 'stable_id'];
  return [policy.keeperPriority === 'pinned-first' ? 'pinned_priority' : 'manual_priority',
    policy.keeperPriority === 'pinned-first' ? 'manual_priority' : 'pinned_priority',
    'configured_source_priority', 'created_order', 'stable_id'];
}

function keeperDecision(keeper: Node, runnerUp: Node | undefined, policy: DedupPolicyV2) {
  if (!runnerUp) return { runnerUpId: null, comparedMembers: 1, decisiveCriterion: null, precedingTieBreaks: [] };
  const keeperRank = keeperRankValue(keeper, policy), runnerUpRank = keeperRankValue(runnerUp, policy);
  const firstDifference = keeperRank.findIndex((value, criterionIndex) => value !== runnerUpRank[criterionIndex]);
  const criteria = keeperCriteria(policy);
  const precedingTieBreaks = criteria.slice(0, firstDifference);
  return { runnerUpId: runnerUp.id, comparedMembers: 2, decisiveCriterion: keeperCriterion(firstDifference, policy), precedingTieBreaks };
}

export function buildDedupPolicyV2(input: unknown, policyInput?: unknown): DedupPolicyV2Plan {
  if (!Array.isArray(input) || input.length > DEDUP_POLICY_V2_LIMITS.nodes) throw invalid('去重节点数量无效');
  const policy = normalizePolicy(policyInput);
  const ids = new Set<string>(), identities = new Map<string, Node[]>(), endpoints = new Map<string, Node[]>();
  for (const value of input) {
    const node = normalizeNode(value);
    if (ids.has(node.id)) throw invalid('去重节点标识重复');
    ids.add(node.id);
    const identity = identities.get(node.fingerprint) || [];
    if (identity.length >= DEDUP_POLICY_V2_LIMITS.members) throw invalid('去重候选组超过成员上限');
    identity.push(node); identities.set(node.fingerprint, identity);
    if (node.endpointFingerprint) {
      const endpoint = endpoints.get(node.endpointFingerprint) || [];
      if (endpoint.length >= DEDUP_POLICY_V2_LIMITS.members) throw invalid('去重端点组超过成员上限');
      endpoint.push(node); endpoints.set(node.endpointFingerprint, endpoint);
    }
  }
  const groups: DedupPolicyV2Plan['groups'] = [];
  const keeperConflictBalance = { missing: 0, minority: 0, tied: 0, majority: 0 };
  for (const members of identities.values()) {
    if (members.length < 2) continue;
    const ordered = [...members].sort((a, b) => compareNode(a, b, policy));
    const keeper = ordered[0];
    const duplicateIds = ordered.slice(1).map(node => node.id).sort(compareText);
    const membersPerSource = new Map<string, number>();
    for (const member of members) for (const sourceId of member.sourceIds) {
      membersPerSource.set(sourceId, (membersPerSource.get(sourceId) ?? 0) + 1);
    }
    const sourceIds = [...membersPerSource.keys()].sort(compareText);
    const keeperSources = new Set(keeper.sourceIds);
    const duplicateOnly = sourceIds.filter(sourceId => !keeperSources.has(sourceId));
    const sourceLinks = members.reduce((sum, node) => sum + node.sourceIds.length, 0);
    const singleSourceMembers = members.filter(node => node.sourceIds.length === 1).length;
    const multiSourceMembers = members.filter(node => node.sourceIds.length > 1).length;
    const unattributedMembers = members.filter(node => node.sourceIds.length === 0).length;
    const membersWithConfiguredSourcePriority = members.filter(node =>
      node.sourceIds.some(sourceId => policy.sourcePriority.includes(sourceId))).length;
    const fieldConflicts: DedupPolicyV2Plan['groups'][number]['fieldConflicts'] = [];
    const fieldGaps: DedupPolicyV2Plan['groups'][number]['fieldGaps'] = [];
    const fieldCoverage: DedupPolicyV2Plan['groups'][number]['fieldCoverage'] = [];
    const fieldAvailability: DedupPolicyV2Plan['groups'][number]['fieldAvailability'] = [];
    for (const field of fields) {
      const present = members.filter(node => node[field] !== undefined);
      const keeperPresent = keeper[field] !== undefined;
      const duplicatePresent = present.length - (keeperPresent ? 1 : 0);
      fieldAvailability.push({ field, keeperPresent, duplicatePresent, keeperOnly: keeperPresent && duplicatePresent === 0,
        duplicateOnly: !keeperPresent && duplicatePresent > 0, shared: keeperPresent && duplicatePresent > 0 });
      const missing = members.length - present.length;
      const values = new Map<unknown, number>();
      for (const node of present) values.set(node[field], (values.get(node[field]) ?? 0) + 1);
      if (values.size > 1) {
        const keeperValueMembers = values.get(keeper[field]) ?? null;
        const otherValueMembers = keeperValueMembers === null ? null : present.length - keeperValueMembers;
        if (keeperValueMembers === null || otherValueMembers === null) keeperConflictBalance.missing++;
        else if (keeperValueMembers < otherValueMembers) keeperConflictBalance.minority++;
        else if (keeperValueMembers === otherValueMembers) keeperConflictBalance.tied++;
        else keeperConflictBalance.majority++;
        fieldConflicts.push({ field, nodeIds: present.map(node => node.id).sort(compareText), distinctValueCount: values.size,
          keeperValuePresent: keeperValueMembers !== null, keeperValueMembers, otherValueMembers,
          keeperAgreementPercent: keeperValueMembers === null ? null : Math.round(keeperValueMembers * 1000 / present.length) / 10 });
      }
      fieldCoverage.push({ field, presentNodes: present.length, missingNodes: missing,
        state: present.length === 0 ? 'absent' : missing === 0 ? 'complete' : 'partial' });
      if (present.length && present.length < members.length) fieldGaps.push({ field,
        presentNodeIds: present.map(node => node.id).sort(compareText),
        missingNodeIds: members.filter(node => node[field] === undefined)
          .map(node => node.id).sort(compareText) });
    }
    groups.push({ keeperId: keeper.id, duplicateIds, memberCount: members.length, sourceIds,
      sourceCoverage: { distinctSources: sourceIds.length, sourceLinks, duplicateOnlySources: duplicateOnly.length,
        singleDuplicateSources: duplicateOnly.filter(sourceId => membersPerSource.get(sourceId) === 1).length,
        singleSourceMembers,
        multiSourceMembers, multiSourceMemberPercent: Math.round(multiSourceMembers * 1000 / members.length) / 10,
        unattributedMembers },
      keeperSourceCount: keeper.sourceIds.length, membersWithConfiguredSourcePriority, keeperPinned: !!keeper.pinned,
      keeperReason: keeperReason(keeper, ordered[1], policy),
      keeperDecision: keeperDecision(keeper, ordered[1], policy),
      keeperMissingFieldCount: fields.filter(field => keeper[field] === undefined).length,
      keeperConflictingFieldCount: fieldConflicts.filter(conflict => conflict.keeperValuePresent).length,
      fullyPopulatedConflictFields: fieldConflicts.filter(conflict =>
        fieldCoverage.find(coverage => coverage.field === conflict.field)?.state === 'complete').length,
      fieldConflicts, fieldGaps, fieldCoverage, fieldAvailability });
  }
  const conflicts: DedupPolicyV2Plan['conflicts'] = [];
  for (const members of endpoints.values()) {
    const identityCount = new Set(members.map(node => node.fingerprint)).size;
    if (identityCount < 2) continue;
    const sourcesByIdentity = new Map<string, Set<string>>();
    const byName = new Map<string, { identities: Set<string>; firstBySource: Map<string, string> }>();
    const collidingNames = new Set<string>(), collidingSources = new Set<string>();
    for (const member of members) {
      const sources = sourcesByIdentity.get(member.fingerprint) || new Set<string>();
      for (const sourceId of member.sourceIds) sources.add(sourceId);
      sourcesByIdentity.set(member.fingerprint, sources);
      if (typeof member.name === 'string' && member.name.trim()) {
        const named = byName.get(member.name) ?? { identities: new Set<string>(), firstBySource: new Map<string, string>() };
        named.identities.add(member.fingerprint);
        byName.set(member.name, named);
        for (const source of member.sourceIds) {
          const first = named.firstBySource.get(source);
          if (first === undefined) named.firstBySource.set(source, member.fingerprint);
          else if (first !== member.fingerprint) {
            collidingNames.add(member.name);
            collidingSources.add(source);
          }
        }
      }
    }
    const identitiesPerSource = new Map<string, number>();
    let identitiesWithoutSource = 0, identitiesWithExactlyOneSource = 0, identitiesWithMultipleSources = 0;
    for (const sources of sourcesByIdentity.values()) {
      if (sources.size === 0) identitiesWithoutSource++;
      else if (sources.size === 1) identitiesWithExactlyOneSource++;
      else identitiesWithMultipleSources++;
      for (const source of sources) identitiesPerSource.set(source, (identitiesPerSource.get(source) ?? 0) + 1);
    }
    let sharedSourceCount = 0, commonSourceCount = 0, maxIdentitiesPerSource = 0;
    for (const count of identitiesPerSource.values()) {
      if (count > 1) sharedSourceCount++;
      if (count === identityCount) commonSourceCount++;
      maxIdentitiesPerSource = Math.max(maxIdentitiesPerSource, count);
    }
    let overlappingPairs = 0;
    const identitySources = [...sourcesByIdentity.values()];
    for (let leftIndex = 0; leftIndex < identitySources.length; leftIndex++) {
      for (let rightIndex = leftIndex + 1; rightIndex < identitySources.length; rightIndex++) {
        if ([...identitySources[leftIndex]].some(source => identitySources[rightIndex].has(source))) overlappingPairs++;
      }
    }
    const possiblePairs = identityCount * (identityCount - 1) / 2;
    const disjointPairs = possiblePairs - overlappingPairs;
    const sharedNames = [...byName.values()].filter(named => named.identities.size > 1);
    conflicts.push({ ids: members.map(node => node.id).sort(compareText), identityCount, distinctSources: identitiesPerSource.size,
      sharedSourceCount, commonSourceCount, maxIdentitiesPerSource,
      identityPairSourceOverlap: { possiblePairs, overlappingPairs, disjointPairs,
        overlappingPairPercent: possiblePairs === 0 ? 0 : Math.round(overlappingPairs * 1000 / possiblePairs) / 10 },
      identitiesWithMultipleSources,
      identitiesWithoutSource, identitiesWithExactlyOneSource,
      sharedNameCount: sharedNames.length, identitiesWithSharedNames: new Set(sharedNames.flatMap(named => [...named.identities])).size,
      sameSourceNameCount: collidingNames.size, sourcesWithNameCollisions: collidingSources.size,
      reason: 'same-endpoint-different-identity' });
  }
  if (groups.length + conflicts.length > DEDUP_POLICY_V2_LIMITS.groups) throw invalid('去重候选组超过数量上限');
  groups.sort((a, b) => compareText(a.keeperId, b.keeperId));
  conflicts.sort((a, b) => compareText(a.ids[0], b.ids[0]));
  const keeperReasons: Record<DedupKeeperReason, number> = {
    field_completeness: 0, manual_priority: 0, pinned_priority: 0, configured_source_priority: 0, created_order: 0, stable_id: 0,
  };
  for (const group of groups) keeperReasons[group.keeperReason]++;
  const fieldComplementarity = fields.map(field => {
    let keeperMissingGroups = 0, duplicateAvailableGroups = 0, fillableKeeperGaps = 0;
    for (const group of groups) {
      const availability = group.fieldAvailability.find(item => item.field === field)!;
      if (!availability.keeperPresent) keeperMissingGroups++;
      if (availability.duplicatePresent > 0) duplicateAvailableGroups++;
      if (!availability.keeperPresent && availability.duplicatePresent > 0) fillableKeeperGaps++;
    }
    return { field, keeperMissingGroups, duplicateAvailableGroups, fillableKeeperGaps };
  });
  return { version: 2, scope: 'non_destructive_cross_source_dedup_plan', policy, groups, conflicts,
    counts: { nodes: input.length, candidateGroups: groups.length,
      groupsWithDuplicateOnlySources: groups.filter(group => group.sourceCoverage.duplicateOnlySources > 0).length,
      groupsWithKeeperOnlyFields: groups.filter(group => group.fieldAvailability.some(field => field.keeperOnly)).length,
      groupsWithDuplicateOnlyFields: groups.filter(group => group.fieldAvailability.some(field => field.duplicateOnly)).length,
      groupsWithComplementaryFields: groups.filter(group => group.fieldAvailability.some(field => field.keeperOnly) &&
        group.fieldAvailability.some(field => field.duplicateOnly)).length,
      fieldComplementarity,
      redundantNodes: groups.reduce((sum, group) => sum + group.duplicateIds.length, 0), conflictGroups: conflicts.length,
      conflictGroupsWithSharedSources: conflicts.filter(conflict => conflict.sharedSourceCount > 0).length,
      conflictGroupsWithCommonSources: conflicts.filter(conflict => conflict.commonSourceCount > 0).length,
      conflictGroupsWithSharedNames: conflicts.filter(conflict => conflict.sharedNameCount > 0).length,
      conflictGroupsWithSameSourceNameCollisions: conflicts.filter(conflict => conflict.sameSourceNameCount > 0).length,
      keeperConflictBalance, keeperReasons } };
}
