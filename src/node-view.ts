import type { NodeRecord } from './types';
import { isImportSource } from './source-groups';

const publicSources = new Set(['text', 'url', 'manual', 'sample', 'restore', 'demo', 'subscription']);

export function nodeView(node: NodeRecord, full = false) {
  const { fingerprint: _fingerprint, node_group, detail, source, ...rest } = node;
  // Legacy backups used a provider URL as the source. Readers must never receive it.
  const safeSource = typeof source === 'string' && source.startsWith('sub:') ? 'subscription'
    : isImportSource(source) ? 'text' : publicSources.has(source) ? source : 'restore';
  return { ...rest, source: full ? source : safeSource, group: node_group,
    history: full ? node.history : node.history.slice(-14), ...(full ? { detail } : {}) };
}
