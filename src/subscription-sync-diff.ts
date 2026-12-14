import type { ParsedNode } from './types';
import { PublicError } from './util';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function resolveSubscriptionFeedConflicts(nodes: ParsedNode[], fingerprints: string[]) {
  if (nodes.length !== fingerprints.length) throw new PublicError('订阅内容身份映射无效');
  const byFingerprint = new Map<string, number>();
  const ordered: ParsedNode[] = [];
  const conflicts: Array<{ selected: number; ignored: number; resolution: 'first_name' }> = [];
  let conflictsTruncated = 0;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index], fingerprint = fingerprints[index];
    const existing = byFingerprint.get(fingerprint);
    if (existing === undefined) {
      byFingerprint.set(fingerprint, index);
      ordered.push(node);
      continue;
    }
    if (canonical(nodes[existing].detail) !== canonical(node.detail)) {
      throw new PublicError(`订阅第 ${existing + 1} 与 ${index + 1} 项配置冲突，已保留现有节点`);
    }
    if (node.name === nodes[existing].name) continue;
    if (conflicts.length < 100) conflicts.push({ selected: existing + 1, ignored: index + 1, resolution: 'first_name' });
    else conflictsTruncated++;
  }
  return { nodes: ordered, fingerprints: [...byFingerprint.keys()], conflicts, conflictsTruncated };
}

export function subscriptionDelta(previous: string[], matched: string[], created: string[], removed: string[], renamed: Set<string>) {
  const prior = new Set(previous), current = new Set(matched), inserted = new Set(created), deleted = new Set(removed);
  const notice = (ids: string[]) => ({ count: ids.length, ids: ids.slice(0, 100), truncated: Math.max(0, ids.length - 100) });
  const delta = {
    added: notice(created), removed: notice(removed), renamed: notice([...renamed]),
    retained: notice(matched.filter(nodeId => prior.has(nodeId) && !renamed.has(nodeId))),
    linked: notice(matched.filter(nodeId => !prior.has(nodeId) && !inserted.has(nodeId))),
    unlinked: notice([...prior].filter(nodeId => !current.has(nodeId) && !deleted.has(nodeId))),
  };
  return { delta, counts: { added: delta.added.count, removed: delta.removed.count, renamed: delta.renamed.count,
    retained: delta.retained.count, linked: delta.linked.count, unlinked: delta.unlinked.count } };
}
