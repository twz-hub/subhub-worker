import { Env, NodeRecord, ParsedNode, Settings } from './types';
import { id, int, jsonBatches, now, parseJSON, PublicError, sha256, str } from './util';
import { detectCountry, fingerprint } from './parser';
import { groupNodesBySource } from './source-groups';
import { isQuotaError } from './scheduler';
import { canRenameSourceNode, DEFAULT_NODE_MERGE_POLICY, readNodeMergePolicy } from './node-merge-policy';
import { normalizeHealthAlertRules } from './health-alerts';
import { DEFAULT_SOURCE_PREFLIGHT_POLICY, evaluateSourcePreflight, readSourcePreflightPolicy } from './source-preflight';
import { DEFAULT_POOL_FAIRNESS_POLICY, normalizePoolFairnessPolicy } from './pool-fairness';
import { resolveSubscriptionFeedConflicts, subscriptionDelta } from './subscription-sync-diff';
import { enqueueSourceChange } from './source-change-delivery';

export const defaults: Settings = {
  check_interval_min: 10, check_timeout_s: 3, exclude_dead_in_sub: false,
  auto_disable_n: 0, clash_dns: false, auto_backup: true, auto_sync_min: 0,
  clash_api_url: '', clash_api_secret: '', clash_sync_min: 0, check_concurrency: 3,
  last_summary: null, last_check: '', last_backup_date: '', last_clash_sync: '',
  node_merge_policy: { ...DEFAULT_NODE_MERGE_POLICY },
  source_preflight_policy: { ...DEFAULT_SOURCE_PREFLIGHT_POLICY },
  pool_fairness_policy: { ...DEFAULT_POOL_FAIRNESS_POLICY },
};

export async function getSettings(env: Env): Promise<Settings> {
  const load = async () => {
    const rows = (await env.DB.prepare('SELECT key, value FROM settings').all()).results;
    const settings = Object.assign({ ...defaults }, Object.fromEntries(rows.map(r => [str(r.key), parseJSON(r.value, null)]))) as Settings;
    settings.node_merge_policy = readNodeMergePolicy(settings.node_merge_policy);
    try { settings.health_alert_rules = normalizeHealthAlertRules(settings.health_alert_rules); }
    catch { settings.health_alert_rules = normalizeHealthAlertRules(); }
    settings.source_preflight_policy = readSourcePreflightPolicy(settings.source_preflight_policy);
    try { settings.pool_fairness_policy = normalizePoolFairnessPolicy(settings.pool_fairness_policy); }
    catch { settings.pool_fairness_policy = normalizePoolFairnessPolicy(); }
    return settings;
  };
  return env.CLOUD ? env.CLOUD.memo('settings', 900_000, load) : load();
}

export async function setSettings(env: Env, patch: Record<string, unknown>): Promise<void> {
  const statements = Object.entries(patch).map(([key, value]) =>
    env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(key, JSON.stringify(value)));
  if (statements.length) await env.DB.batch(statements);
  // The coordinator clears all data caches after mutations. Settings are also
  // read within the same mutation (e.g. POST settings -> GET settings).
  if (statements.length) env.CLOUD?.invalidate('settings');
}

export function parseNode(row: Record<string, any>): NodeRecord {
  return { ...row, disabled: Boolean(row.disabled), pinned: Boolean(row.pinned), detail: parseJSON(row.detail, {}), history: parseJSON(row.history, []) } as unknown as NodeRecord;
}

export async function allNodes(env: Env): Promise<NodeRecord[]> {
  const rows = (await env.DB.prepare('SELECT * FROM nodes ORDER BY pinned DESC, created, id').all()).results;
  return rows.map(parseNode);
}

export async function exportNodes(env: Env, maxNodes?: number): Promise<NodeRecord[]> {
  if (maxNodes !== undefined && (!Number.isSafeInteger(maxNodes) || maxNodes < 1 || maxNodes > 10_000)) {
    throw new PublicError('导出节点数量限制无效');
  }
  const [nodes, subscriptions] = await Promise.all([
    maxNodes === undefined ? allNodes(env) : env.DB.prepare(`SELECT id,name,
      CASE WHEN SUM(length(CAST(detail AS BLOB))) OVER (ORDER BY pinned DESC,created,id ROWS UNBOUNDED PRECEDING)<=? THEN detail ELSE '{}' END AS detail,
      type,server,port,fingerprint,country,status,disabled,pinned,node_group,source,created,
      SUM(length(CAST(detail AS BLOB))) OVER (ORDER BY pinned DESC,created,id ROWS UNBOUNDED PRECEDING) AS accumulated_detail_bytes
      FROM nodes ORDER BY pinned DESC,created,id LIMIT ?`)
      .bind(2 * 1024 * 1024, maxNodes + 1).all().then(result => {
        if (result.results.length > maxNodes) throw new PublicError('节点数量超过导出处理上限');
        if (Number(result.results.at(-1)?.accumulated_detail_bytes || 0) > 2 * 1024 * 1024) {
          throw new PublicError('节点详情超过导出处理上限');
        }
        return result.results.map(parseNode);
      }),
    env.DB.prepare('SELECT id,name,node_ids FROM subscriptions ORDER BY created,id')
      .all<{ id: string; name: string; node_ids: string }>(),
  ]);
  return groupNodesBySource(nodes, subscriptions.results);
}

export async function listNodes(env: Env): Promise<NodeRecord[]> {
  const load = async () => {
    // Never load node credentials/fingerprints just to render the public list.
    const rows = (await env.DB.prepare(`SELECT id,name,type,server,port,country,status,latency_ms,fail_reason,last_check,
      history,fail_streak,disabled,pinned,node_group,clash_delay_ms,clash_delay_at,source,created
      FROM nodes ORDER BY pinned DESC,created,id`).all()).results;
    return rows.map(row => ({ ...parseNode({ ...row, detail: '{}', fingerprint: '' }),
      history: parseJSON<NodeRecord['history']>(row.history, []).slice(-14) }));
  };
  return env.CLOUD ? env.CLOUD.memo('nodes-list', 300_000, load) : load();
}

export async function findNode(env: Env, nodeId: string): Promise<NodeRecord | null> {
  const row = await env.DB.prepare('SELECT * FROM nodes WHERE id=?').bind(nodeId).first();
  return row ? parseNode(row) : null;
}

export async function prepareNodeInsert(env: Env, pairs: ParsedNode[], source: string, removing = 0, preparedFingerprints?: string[]) {
  if (preparedFingerprints && (preparedFingerprints.length !== pairs.length || preparedFingerprints.some(value => !/^[a-f0-9]{64}$/.test(value)))) {
    throw new PublicError('预处理节点指纹无效');
  }
  const existing = new Map((await env.DB.prepare('SELECT id,fingerprint FROM nodes').all()).results.map(r => [str(r.fingerprint), str(r.id)]));
  const inserted: NodeRecord[] = [];
  const matchedIds = new Set<string>();
  for (const [index, p] of pairs.entries()) {
    const fp = preparedFingerprints?.[index] ?? await fingerprint(p.detail);
    const match = existing.get(fp);
    if (match) { matchedIds.add(match); continue; }
    const node: NodeRecord = {
      id: id(), name: p.name, detail: p.detail, type: str(p.detail.type), server: str(p.detail.server),
      port: int(p.detail.port), fingerprint: fp, country: detectCountry(p.name), status: 'unknown',
      latency_ms: null, fail_reason: null, last_check: null, history: [], fail_streak: 0,
      disabled: false, pinned: false, node_group: '', clash_delay_ms: null, clash_delay_at: null,
      source, created: now(),
    };
    existing.set(fp, node.id); matchedIds.add(node.id);
    inserted.push(node);
  }
  if (existing.size - removing > 5000) throw new PublicError('节点库存上限为 5000 个，请先清理旧节点');
  return { added: inserted.length, skipped: pairs.length - inserted.length, nodes: inserted, matchedIds: [...matchedIds],
    statements: () => nodeInsertStatements(env, inserted) };
}

export async function insertNodes(env: Env, pairs: ParsedNode[], source: string) {
  const plan = await prepareNodeInsert(env, pairs, source);
  const statements = plan.statements();
  if (statements.length) await env.DB.batch(statements);
  return { added: plan.added, skipped: plan.skipped, nodes: plan.nodes };
}

export async function updateNode(env: Env, nodeId: string, fields: Record<string, unknown>): Promise<void> {
  const allowed = new Set(['name', 'country', 'status', 'latency_ms', 'fail_reason', 'last_check', 'history',
    'fail_streak', 'disabled', 'pinned', 'node_group', 'clash_delay_ms', 'clash_delay_at']);
  const entries = Object.entries(fields).filter(([key]) => allowed.has(key));
  if (!entries.length) return;
  const values = entries.map(([key, value]) => key === 'history' ? JSON.stringify(value) :
    ['disabled', 'pinned'].includes(key) ? (value ? 1 : 0) : value);
  await env.DB.prepare(`UPDATE nodes SET ${entries.map(([k]) => `${k}=?`).join(',')} WHERE id=?`)
    .bind(...values, nodeId).run();
}

export async function backupPayload(env: Env) {
  const [nodes, tokens, subs, settings] = await env.DB.batch<any>([
    env.DB.prepare('SELECT * FROM nodes ORDER BY created'),
    env.DB.prepare('SELECT * FROM tokens ORDER BY created'),
    env.DB.prepare('SELECT * FROM subscriptions ORDER BY created'),
    env.DB.prepare('SELECT key,value FROM settings'),
  ]);
  return {
    version: 3, exported_at: now(), nodes: nodes.results.map(parseNode).map(n => ({ ...n, group: n.node_group })),
    tokens: tokens.results, subs: subs.results.map(s => ({ ...s, node_ids: parseJSON(s.node_ids, []), traffic: parseJSON(s.traffic, {}) })),
    settings: Object.fromEntries(settings.results.map(r => [str(r.key), parseJSON(r.value, null)])),
  };
}

export async function syncSubscription(env: Env, sub: Record<string, any>) {
  const { fetchSubscription } = await import('./fetch');
  let response;
  try {
    response = await fetchSubscription(env, sub.url);
  } catch (error) {
    env.CLOUD?.recordSourceSync?.(str(sub.id), isQuotaError(error) ? 'quota_limited' : 'fetch_failed');
    throw error;
  }
  return syncSubscriptionContent(env, sub, response.text, response.headers.get('subscription-userinfo'));
}

export async function syncSubscriptionContent(env: Env, sub: Record<string, any>, text: string, userinfo: string | null = null) {
  try {
    return await applySubscriptionContent(env, sub, text, userinfo);
  } catch (error) {
    env.CLOUD?.recordSourceSync?.(str(sub.id), isQuotaError(error) ? 'quota_limited' : error instanceof PublicError ? 'parse_failed' : 'sync_failed');
    throw error;
  }
}

async function applySubscriptionContent(env: Env, sub: Record<string, any>, text: string, userinfo: string | null) {
  const { parseSubscriptionResponse } = await import('./parser');
  const contentHash = await sha256(text);
  if (sub.content_hash === contentHash) {
    env.CLOUD?.recordSourceSync?.(str(sub.id), 'unchanged');
    return { added: 0, removed: 0, skipped: parseJSON<string[]>(sub.node_ids, []).length, unchanged: true };
  }
  const { nodes, errors, kind } = await parseSubscriptionResponse(text);
  // A partial parse is not an authoritative list of removals or subscription references.
  if (errors.length) {
    throw new PublicError(`订阅内容未能完整解析，已取消同步并保留现有节点：${errors[0]}`);
  }
  const fingerprints = await Promise.all(nodes.map(node => fingerprint(node.detail)));
  return commitPreparedSubscription(env, sub, { nodes, fingerprints, contentHash, kind }, userinfo);
}

export interface PreparedSubscription {
  nodes: ParsedNode[];
  fingerprints: string[];
  contentHash: string;
  kind: string;
}

export async function commitPreparedSubscription(env: Env, sub: Record<string, any>, prepared: PreparedSubscription, userinfo: string | null = null) {
  const { contentHash, kind } = prepared;
  const nodeCount = prepared.nodes.length;
  if (!/^[a-f0-9]{64}$/.test(contentHash) || !nodeCount || nodeCount > 5000 || prepared.fingerprints.length !== nodeCount ||
      prepared.fingerprints.some(value => !/^[a-f0-9]{64}$/.test(value))) throw new PublicError('预处理订阅无效');
  if (sub.content_hash === contentHash) {
    env.CLOUD?.recordSourceSync?.(str(sub.id), 'unchanged');
    return { added: 0, removed: 0, skipped: nodeCount, unchanged: true };
  }
  const { nodes, fingerprints, conflicts, conflictsTruncated } = resolveSubscriptionFeedConflicts(prepared.nodes, prepared.fingerprints);
  const { parseTraffic } = await import('./fetch');
  const traffic = parseTraffic(userinfo);
  const source = 'sub:' + sub.id;
  const oldIds = parseJSON<string[]>(sub.node_ids, []);
  const settings = await getSettings(env);
  const preflight = evaluateSourcePreflight({ errors: [], nodeCount: nodes.length,
    previousCount: new Set(oldIds).size, kind }, readSourcePreflightPolicy(settings.source_preflight_policy));
  if (preflight.decision !== 'accept') {
    if (preflight.decision === 'reject') throw new PublicError('订阅源健康预检失败，已保留上次有效节点');
    env.CLOUD?.recordSourceSync?.(str(sub.id), 'parse_failed');
    return { added: 0, removed: 0, skipped: oldIds.length, retained: true, preflight };
  }
  const [old, otherSubs] = await env.DB.batch<any>([
    env.DB.prepare('SELECT id,fingerprint,source,name,country,pinned FROM nodes WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(oldIds)),
    env.DB.prepare('SELECT node_ids FROM subscriptions WHERE id!=?').bind(sub.id),
  ]);
  const sharedIds = new Set(otherSubs.results.flatMap(row => parseJSON<string[]>(row.node_ids, [])));
  const newFPs = new Set(fingerprints);
  const removed = old.results.filter(n => !newFPs.has(str(n.fingerprint)) && str(n.source).startsWith('sub:') && !sharedIds.has(str(n.id))).map(n => str(n.id));
  const result = await prepareNodeInsert(env, nodes, source, removed.length, fingerprints);
  const statements: D1PreparedStatement[] = [env.DB.prepare(
    'UPDATE subscriptions SET node_ids=?,last_sync=?,last_attempt=?,traffic=?,traffic_updated=?,content_hash=? WHERE id=?')
    .bind(JSON.stringify(result.matchedIds), now(), now(), JSON.stringify(traffic || parseJSON(sub.traffic, {})), traffic ? now() : sub.traffic_updated || null, contentHash, sub.id)];
  const oldByFingerprint = new Map(old.results.map(row => [str(row.fingerprint), row]));
  const hasNameConflict = nodes.some((node, index) => {
    const previous = oldByFingerprint.get(fingerprints[index]);
    return previous?.source === source && previous.name !== node.name;
  });
  const mergePolicy = hasNameConflict
    ? readNodeMergePolicy(settings.node_merge_policy) : DEFAULT_NODE_MERGE_POLICY;
  const renamed = new Set<string>();
  const updates: Array<{ id: string; name: string; country: string }> = [];
  for (const [index, node] of nodes.entries()) {
    const previous = oldByFingerprint.get(fingerprints[index]);
    if (previous && canRenameSourceNode(mergePolicy, str(previous.source), source, sharedIds.has(str(previous.id)), !!previous.pinned) &&
        previous.name !== node.name && !renamed.has(str(previous.id))) {
      updates.push({ id: str(previous.id), name: node.name,
        country: mergePolicy.countryConflict === 'preserve-existing' ? str(previous.country) : detectCountry(node.name) });
      renamed.add(str(previous.id));
    }
  }
  for (const batch of jsonBatches(updates, 1000)) statements.push(env.DB.prepare(`UPDATE nodes SET
    name=json_extract(changes.value,'$.name'),country=json_extract(changes.value,'$.country')
    FROM json_each(?) AS changes WHERE nodes.id=json_extract(changes.value,'$.id')`).bind(batch));
  // The caller serializes writes through the coordinator or a data-write lease.
  if (removed.length) statements.push(env.DB.prepare(`DELETE FROM nodes WHERE id IN (SELECT value FROM json_each(?)) AND source LIKE 'sub:%'`)
    .bind(JSON.stringify(removed)));
  statements.push(...result.statements());
  const { delta, counts } = subscriptionDelta(oldIds, result.matchedIds, result.nodes.map(node => node.id), removed, renamed);
  const changeCounts = { ...counts, nameConflicts: conflicts.length + conflictsTruncated };
  const sourceId = str(sub.id);
  if (env.CLOUD?.deliverSourceChanges) statements.push(enqueueSourceChange(env.DB, sourceId, changeCounts));
  await env.DB.batch(statements);
  env.CLOUD?.recordSourceSync?.(sourceId, 'changed', env.CLOUD.deliverSourceChanges ? undefined : changeCounts);
  await env.CLOUD?.deliverSourceChanges?.();
  return { added: result.added, removed: removed.length, skipped: nodeCount - result.added, errors: [], kind, conflicts, conflictsTruncated,
    change: { type: 'source_content_changed' as const, sourceId: str(sub.id), counts, delta } };
}

export function nodeInsertStatements(env: Env, nodes: NodeRecord[]): D1PreparedStatement[] {
  return jsonBatches(nodes).map(batch => env.DB.prepare(`INSERT INTO nodes
      (id,name,detail,type,server,port,fingerprint,country,status,latency_ms,fail_reason,last_check,history,fail_streak,disabled,pinned,node_group,clash_delay_ms,clash_delay_at,source,created)
      SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.detail'),json_extract(value,'$.type'),
      json_extract(value,'$.server'),json_extract(value,'$.port'),json_extract(value,'$.fingerprint'),json_extract(value,'$.country'),
      json_extract(value,'$.status'),json_extract(value,'$.latency_ms'),json_extract(value,'$.fail_reason'),json_extract(value,'$.last_check'),
      json_extract(value,'$.history'),json_extract(value,'$.fail_streak'),json_extract(value,'$.disabled'),json_extract(value,'$.pinned'),
      json_extract(value,'$.node_group'),json_extract(value,'$.clash_delay_ms'),json_extract(value,'$.clash_delay_at'),json_extract(value,'$.source'),json_extract(value,'$.created')
      FROM json_each(?)`).bind(batch));
}

export async function acquireLease(env: Env, name: string, seconds = 60): Promise<string | null> {
  const token = id(), current = Math.floor(Date.now() / 1000);
  const result = await env.DB.prepare(`INSERT INTO leases(name,token,expires) VALUES(?,?,?)
    ON CONFLICT(name) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE leases.expires < ?`)
    .bind(name, token, current + seconds, current).run();
  return result.meta.changes ? token : null;
}
export async function releaseLease(env: Env, name: string, token: string): Promise<void> {
  await env.DB.prepare('DELETE FROM leases WHERE name=? AND token=?').bind(name, token).run();
}
