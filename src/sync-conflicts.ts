import type { Env } from './types';
import { getSettings } from './store';
import { readNodeMergePolicy } from './node-merge-policy';
import { PublicError } from './util';

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

export async function previewSyncConflicts(env: Env, url: URL) {
  let invalid = false;
  url.searchParams.forEach((_value, key) => { if (!['sourceId', 'limit', 'after'].includes(key) || url.searchParams.getAll(key).length !== 1) invalid = true; });
  const selected = url.searchParams.get('sourceId');
  const limit = url.searchParams.get('limit') ?? '50', after = url.searchParams.get('after');
  if (invalid || selected !== null && !identifier(selected) || !/^(?:[1-9]|[1-9]\d|100)$/.test(limit) || after !== null && !identifier(after)) throw new PublicError('同步冲突查询参数无效');
  const [sources, inventory, settings] = await Promise.all([
    env.DB.prepare('SELECT id,CASE WHEN length(node_ids)<=262144 THEN node_ids ELSE NULL END AS node_ids FROM subscriptions ORDER BY id LIMIT 101').all<{ id: string; node_ids: string | null }>(),
    env.DB.prepare('SELECT id,source,pinned FROM nodes ORDER BY id LIMIT 5001').all<{ id: string; source: string; pinned: number }>(),
    getSettings(env),
  ]);
  if (sources.results.length > 100 || inventory.results.length > 5000) throw new PublicError('同步冲突库存超过预览上限');
  if (selected !== null && !sources.results.some(source => source.id === selected)) throw new PublicError('订阅源不存在');
  const sourceIds = new Set(sources.results.map(source => source.id));
  const members = new Map<string, string[]>();
  let memberships = 0;
  for (const source of sources.results) {
    if (!identifier(source.id) || typeof source.node_ids !== 'string') throw new PublicError('订阅源节点列表无效');
    let parsed: unknown;
    try { parsed = JSON.parse(source.node_ids); } catch { throw new PublicError('订阅源节点列表无效'); }
    if (!Array.isArray(parsed) || parsed.length > 5000 || parsed.some(value => !identifier(value))) throw new PublicError('订阅源节点列表无效');
    memberships += parsed.length;
    if (memberships > 20_000) throw new PublicError('同步冲突成员关系超过预览上限');
    for (const nodeId of new Set(parsed as string[])) {
      const values = members.get(nodeId) || [];
      values.push(source.id);
      members.set(nodeId, values);
    }
  }
  const policy = readNodeMergePolicy(settings.node_merge_policy);
  const nodes = inventory.results.flatMap(node => {
    const linked = members.get(node.id) || [];
    if (selected !== null && !linked.includes(selected) || after !== null && node.id <= after) return [];
    const claimed = typeof node.source === 'string' && node.source.startsWith('sub:') ? node.source.slice(4) : null;
    const ownerSourceId = claimed !== null && sourceIds.has(claimed) ? claimed : null;
    const ownership = claimed === null ? 'manual' : ownerSourceId === null ? 'orphaned' : 'source';
    const shared = linked.length > 1;
    const protectedName = ownership !== 'source' || policy.nameConflict === 'preserve-existing' ||
      policy.nameConflict === 'preserve-pinned' && !!node.pinned || policy.nameConflict === 'unshared-source-owned' && shared;
    return [{ id: node.id, sourceIds: linked, ownership, ownerSourceId, shared, pinned: !!node.pinned,
      nameResolution: protectedName ? 'preserve-existing' : 'owner-source-only',
      countryResolution: protectedName || policy.countryConflict === 'preserve-existing' ? 'preserve-existing' : 'derive-from-owner-name' }];
  });
  const page = nodes.slice(0, Number(limit));
  return { version: 1, scope: 'current_inventory_ownership_policy_preview', policy, nodes: page,
    nextCursor: nodes.length > page.length ? page[page.length - 1].id : null,
    summary: { nodeCount: page.length, sharedNodes: page.filter(node => node.shared).length,
      manualNodes: page.filter(node => node.ownership === 'manual').length, orphanedNodes: page.filter(node => node.ownership === 'orphaned').length },
    limits: { maxSources: 100, maxNodes: 5000, maxMemberships: 20_000, maxPageNodes: 100 }, coverage: 'source_original_field_values_not_retained' };
}
