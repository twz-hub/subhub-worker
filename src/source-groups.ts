import type { NodeRecord } from './types';
import { id, parseJSON, str } from './util';

const BATCH_SOURCE = /^batch:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z):[a-f0-9]{16}$/;

export function isImportSource(source: unknown): boolean {
  if (typeof source !== 'string') return false;
  const match = BATCH_SOURCE.exec(source);
  if (!match) return false;
  const time = new Date(match[1]);
  return Number.isFinite(time.getTime()) && time.toISOString() === match[1];
}

export const createImportSource = () => 'batch:' + new Date().toISOString() + ':' + id();

export function importSourceLabel(source: string): string {
  if (!isImportSource(source)) return '历史手动导入';
  const time = new Date(new Date(source.slice(6, 30)).getTime() + 8 * 3600_000);
  return '导入 ' + time.toISOString().slice(0, 19).replace('T', ' ') + ' · ' + source.slice(-4);
}

export function groupNodesBySource(nodes: NodeRecord[], subscriptions: Array<{ id: string; name: string; node_ids: unknown }>): NodeRecord[] {
  const membership = new Map<string, Array<{ key: string; label: string }>>();
  const inventory = new Set(nodes.map(node => node.id));
  for (const sub of subscriptions) {
    if (!/^[\w-]{1,128}$/.test(sub.id)) continue;
    const name = str(sub.name).trim().slice(0, 128) || '未命名订阅';
    const group = { key: 'S|' + sub.id, label: '订阅 · ' + name };
    const ids: unknown = Array.isArray(sub.node_ids) ? sub.node_ids : parseJSON(sub.node_ids, []);
    if (!Array.isArray(ids)) continue;
    for (const nodeId of new Set(ids)) {
      if (typeof nodeId !== 'string' || !inventory.has(nodeId)) continue;
      const groups = membership.get(nodeId) || [];
      groups.push(group); membership.set(nodeId, groups);
    }
  }
  return nodes.map(node => {
    let groups = membership.get(node.id);
    if (node.node_group) groups = [{ key: 'G|' + node.node_group, label: '🏷️ ' + node.node_group }];
    else if (isImportSource(node.source)) groups = [...(groups || []), { key: 'B|' + node.source, label: importSourceLabel(node.source) }];
    else if (!groups?.length) {
      const source = node.source;
      if (source === 'sample' || source === 'demo') groups = [{ key: 'L|sample', label: '示例节点' }];
      else if (source === 'restore') groups = [{ key: 'L|restore', label: '恢复的节点' }];
      else if (typeof source === 'string' && source.startsWith('sub:')) {
        // Old source fields may contain a credential-bearing provider URL.
        groups = [{ key: 'L|subscription', label: '历史订阅（来源已移除）' }];
      } else groups = [{ key: 'L|manual', label: '历史手动导入' }];
    }
    return { ...node, export_groups: groups };
  });
}
