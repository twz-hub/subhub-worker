import { countryLabel } from './parser';
import type { NodeRecord } from './types';

type ListEntry = Pick<NodeRecord, 'name' | 'server' | 'port' | 'node_group' | 'country' | 'status'>;
type Scope = { field: 'country' | 'node_group'; value: string };

// The public API uses one parameter for two distinct facets. Decode it once.
export function queryNodes<T extends ListEntry>(nodes: T[], params: URLSearchParams): T[] {
  const raw = params.get('country');
  const scope: Scope | null = !raw ? null : raw.startsWith('group:')
    ? { field: 'node_group', value: raw.slice(6) } : { field: 'country', value: raw };
  const q = (params.get('q') || '').trim().toLowerCase(), status = params.get('status');
  if (!q && !scope && !status) return nodes;
  return nodes.filter(n => (!scope || n[scope.field] === scope.value) && (!status || n.status === status) &&
    (!q || [n.name, `${n.server}:${n.port}`, n.node_group, n.country, countryLabel(n.country)[1]].some(v => v.toLowerCase().includes(q))));
}
