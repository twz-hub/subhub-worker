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

export async function prepareNodeInsert(env: Env, pairs: ParsedNode[], source: string, removing = 0, preparedFingerprints?: string[],
  knownNodes?: Array<{ id: string; fingerprint: string }>) {
  if (preparedFingerprints && (preparedFingerprints.length !== pairs.length || preparedFingerprints.some(value => !/^[a-f0-9]{64}$/.test(value)))) {
    throw new PublicError('预处理节点指纹无效');
  }
  const existingRows = knownNodes ?? (await env.DB.prepare('SELECT id,fingerprint FROM nodes').all()).results;
  const existing = new Map(existingRows.map(r => [str(r.fingerprint), str(r.id)]));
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

export async function syncSubscription(env: Env, sub: Record<string, any>, leaseToken?: string) {
  const { fetchSubscription } = await import('./fetch');
  let response;
  try {
    response = await fetchSubscription(env, sub.url);
  } catch (error) {
    env.CLOUD?.recordSourceSync?.(str(sub.id), isQuotaError(error) ? 'quota_limited' : 'fetch_failed');
    throw error;
  }
  return syncSubscriptionContent(env, sub, response.text, response.headers.get('subscription-userinfo'), undefined, leaseToken);
}

export async function syncSubscriptionContent(env: Env, sub: Record<string, any>, text: string, userinfo: string | null = null,
  expectedFingerprint?: string, leaseToken?: string) {
  return syncSubscriptionContentWithPreview(env, sub, text, userinfo, expectedFingerprint, leaseToken);
}

export class SubscriptionSyncPreviewStaleError extends PublicError {
  constructor() { super('订阅来源、节点库存或同步策略已变化，请重新预览'); }
}

export class SubscriptionSyncStateError extends PublicError {}

export const SUBSCRIPTION_SYNC_PREVIEW_LIMITS = Object.freeze({ maxItems: 100, maxMembershipBytes: 128 * 1024,
  maxSources: 100, maxNodes: 5000 });

function sourceNodeIds(value: unknown, rejectDuplicates = true): string[] {
  if (typeof value !== 'string' || new TextEncoder().encode(value).byteLength > SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxMembershipBytes) {
    throw new SubscriptionSyncStateError('订阅来源节点关联损坏或超限，拒绝预览或同步');
  }
  const parsed = parseJSON<unknown>(value, null);
  if (!Array.isArray(parsed) || parsed.length > SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxNodes ||
      parsed.some(nodeId => typeof nodeId !== 'string' || !/^[\w-]{1,128}$/.test(nodeId)) ||
      rejectDuplicates && new Set(parsed).size !== parsed.length) {
    throw new SubscriptionSyncStateError('订阅来源节点关联损坏，拒绝预览或同步');
  }
  return parsed;
}

async function assertSourceNodeIdsExist(env: Env, nodeIds: string[]): Promise<void> {
  if (!nodeIds.length) return;
  const rows = await env.DB.prepare('SELECT id FROM nodes WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(nodeIds)).all<{ id: string }>();
  if (rows.results.length !== nodeIds.length) {
    throw new SubscriptionSyncStateError('订阅来源节点关联损坏，拒绝预览或同步');
  }
}

export async function unchangedSubscriptionResult(env: Env, sub: Record<string, any>) {
  const ids = sourceNodeIds(sub.node_ids);
  await assertSourceNodeIdsExist(env, ids);
  env.CLOUD?.recordSourceSync?.(str(sub.id), 'unchanged');
  return { added: 0, removed: 0, skipped: ids.length, unchanged: true };
}

function exactDiffList<T>(items: T[]) {
  const selected = items.slice(0, SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxItems);
  return { total: items.length, items: selected, truncated: items.length - selected.length };
}

function syncNodeSummary(node: Record<string, unknown>) {
  return { id: str(node.id), name: str(node.name).slice(0, 128), type: str(node.type).slice(0, 32) };
}

interface SubscriptionSyncPlan {
  fingerprint: string;
  action: 'apply' | 'unchanged' | 'retain-last-good';
  prepared: PreparedSubscription;
  userinfo: string | null;
  traffic: Record<string, number> | null;
  oldIds: string[];
  oldByFingerprint: Map<string, Record<string, unknown>>;
  result: Awaited<ReturnType<typeof prepareNodeInsert>> | null;
  removed: Record<string, unknown>[];
  nodeById: Map<string, Record<string, unknown>>;
  updates: Array<{ id: string; beforeName: string; name: string; country: string }>;
  renamed: Set<string>;
  conflicts: Array<{ selected: number; ignored: number; resolution: 'first_name' }>;
  conflictsTruncated: number;
  preflight: ReturnType<typeof evaluateSourcePreflight> | null;
  matchedIds: string[];
  delta: ReturnType<typeof subscriptionDelta>;
}

function sourceSyncSnapshot(sub: Record<string, any>, oldIds: string[]) {
  return [str(sub.id), sub.url === undefined ? '' : String(sub.url), sub.content_hash ?? null,
    String(sub.node_ids ?? ''), sub.last_sync ?? null, sub.last_attempt ?? null,
    String(sub.traffic ?? ''), sub.traffic_updated ?? null, [...oldIds]];
}

async function prepareSyncInput(text: string): Promise<PreparedSubscription> {
  const contentHash = await sha256(text);
  const { parseSubscriptionResponse } = await import('./parser');
  const { nodes, errors, kind } = await parseSubscriptionResponse(text);
  if (errors.length) throw new PublicError(`订阅内容未能完整解析，已取消同步并保留现有节点：${errors[0]}`);
  const fingerprints = await Promise.all(nodes.map(node => fingerprint(node.detail)));
  return { nodes, fingerprints, contentHash, kind };
}

async function buildSubscriptionSyncPlan(env: Env, sub: Record<string, any>, prepared: PreparedSubscription,
  userinfo: string | null): Promise<SubscriptionSyncPlan> {
  const { contentHash, kind } = prepared;
  const nodeCount = prepared.nodes.length;
  if (!/^[a-f0-9]{64}$/.test(contentHash) || !nodeCount || nodeCount > SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxNodes ||
      prepared.fingerprints.length !== nodeCount || prepared.fingerprints.some(value => !/^[a-f0-9]{64}$/.test(value))) {
    throw new PublicError('预处理订阅无效');
  }
  const sourceId = str(sub.id);
  if (!/^[\w-]{1,128}$/.test(sourceId)) throw new SubscriptionSyncStateError('订阅来源状态损坏，拒绝预览或同步');
  const oldIds = sourceNodeIds(sub.node_ids, false);
  const { parseTraffic } = await import('./fetch');
  const traffic = parseTraffic(userinfo);
  const contentHashMatches = sub.content_hash === contentHash;
  const baseSnapshot = sourceSyncSnapshot(sub, oldIds);
  const inputSnapshot = [contentHash, kind, [...prepared.fingerprints], userinfo === null ? null : await sha256(userinfo)];
  const oldByFingerprint = new Map<string, Record<string, unknown>>();
  const emptyDelta = subscriptionDelta(oldIds, oldIds, [], [], new Set());
  if (contentHashMatches) {
    await assertSourceNodeIdsExist(env, oldIds);
    const previewFingerprint = await sha256(JSON.stringify(['subscription-sync-preview-v1', baseSnapshot, inputSnapshot]));
    return { fingerprint: previewFingerprint, action: 'unchanged', prepared, userinfo, traffic, oldIds, oldByFingerprint,
      result: null, removed: [], nodeById: new Map(), updates: [], renamed: new Set(), conflicts: [], conflictsTruncated: 0,
      preflight: null, matchedIds: oldIds, delta: emptyDelta };
  }

  const { nodes, fingerprints, conflicts, conflictsTruncated } = resolveSubscriptionFeedConflicts(prepared.nodes, prepared.fingerprints);
  const settings = await getSettings(env);
  const preflightPolicy = readSourcePreflightPolicy(settings.source_preflight_policy);
  const preflight = evaluateSourcePreflight({ errors: [], nodeCount: nodes.length,
    previousCount: new Set(oldIds).size, kind }, preflightPolicy);
  if (preflight.decision === 'reject') throw new PublicError('订阅源健康预检失败，已保留上次有效节点');
  if (preflight.decision === 'retain-last-good') {
    await assertSourceNodeIdsExist(env, oldIds);
    const previewFingerprint = await sha256(JSON.stringify(['subscription-sync-preview-v1', baseSnapshot, inputSnapshot,
      preflightPolicy, preflight]));
    return { fingerprint: previewFingerprint, action: 'retain-last-good', prepared, userinfo, traffic, oldIds, oldByFingerprint,
      result: null, removed: [], nodeById: new Map(), updates: [], renamed: new Set(), conflicts, conflictsTruncated, preflight,
      matchedIds: oldIds, delta: emptyDelta };
  }

  const [inventoryResult, otherSubs] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT id,fingerprint,source,name,country,type,pinned FROM nodes ORDER BY id LIMIT ?`)
      .bind(SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxNodes + 1),
    env.DB.prepare(`SELECT id,CASE WHEN length(CAST(node_ids AS BLOB))<=? THEN node_ids END AS node_ids
      FROM subscriptions WHERE id!=? ORDER BY id LIMIT ?`)
      .bind(SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxMembershipBytes, sourceId, SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxSources + 1),
  ]);
  if (inventoryResult.results.length > SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxNodes ||
      otherSubs.results.length >= SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxSources) {
    throw new SubscriptionSyncStateError('订阅同步预览库存超过安全上限');
  }
  const inventory = inventoryResult.results as Array<Record<string, unknown>>;
  if (inventory.some(row => typeof row.id !== 'string' || !/^[\w-]{1,128}$/.test(row.id) ||
      typeof row.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.fingerprint) || typeof row.source !== 'string' ||
      typeof row.name !== 'string' || typeof row.country !== 'string' || ![0, 1, false, true].includes(row.pinned as any))) {
    throw new SubscriptionSyncStateError('节点库存损坏，拒绝预览或同步');
  }
  const oldIdSet = new Set(oldIds);
  const sharedIds = new Set<string>();
  for (const other of otherSubs.results as Array<{ id: unknown; node_ids: unknown }>) {
    if (typeof other.id !== 'string' || !/^[\w-]{1,128}$/.test(other.id)) {
      throw new SubscriptionSyncStateError('订阅来源库存损坏，拒绝预览或同步');
    }
    const ids = sourceNodeIds(other.node_ids);
    for (const nodeId of ids) if (oldIdSet.has(nodeId)) sharedIds.add(nodeId);
  }
  const oldRows = inventory.filter(row => oldIdSet.has(str(row.id)));
  const nodeById = new Map(inventory.map(row => [str(row.id), row] as const));
  for (const row of oldRows) oldByFingerprint.set(str(row.fingerprint), row);
  const newFingerprints = new Set(fingerprints);
  const removed = oldRows.filter(row => !newFingerprints.has(str(row.fingerprint)) && str(row.source).startsWith('sub:') &&
    !sharedIds.has(str(row.id)));
  const result = await prepareNodeInsert(env, nodes, 'sub:' + sourceId, removed.length, fingerprints,
    inventory.map(row => ({ id: str(row.id), fingerprint: str(row.fingerprint) })));
  const hasNameConflict = nodes.some((node, index) => {
    const previous = oldByFingerprint.get(fingerprints[index]);
    return previous?.source === 'sub:' + sourceId && previous.name !== node.name;
  });
  const mergePolicy = hasNameConflict ? readNodeMergePolicy(settings.node_merge_policy) : DEFAULT_NODE_MERGE_POLICY;
  const renamed = new Set<string>();
  const updates: SubscriptionSyncPlan['updates'] = [];
  for (const [index, node] of nodes.entries()) {
    const previous = oldByFingerprint.get(fingerprints[index]);
    if (previous && canRenameSourceNode(mergePolicy, str(previous.source), 'sub:' + sourceId,
        sharedIds.has(str(previous.id)), Boolean(previous.pinned)) && previous.name !== node.name && !renamed.has(str(previous.id))) {
      updates.push({ id: str(previous.id), beforeName: str(previous.name), name: node.name,
        country: mergePolicy.countryConflict === 'preserve-existing' ? str(previous.country) : detectCountry(node.name) });
      renamed.add(str(previous.id));
    }
  }
  const matchedIds = result.matchedIds;
  const delta = subscriptionDelta(oldIds, matchedIds, result.nodes.map(node => node.id), removed.map(row => str(row.id)), renamed);
  const relevantShares = oldIds.map(nodeId => [nodeId, sharedIds.has(nodeId)]);
  const nodeSnapshot = inventory.map(row => [row.id, row.fingerprint, row.source, row.name, row.country, row.type, Boolean(row.pinned)]);
  const previewFingerprint = await sha256(JSON.stringify(['subscription-sync-preview-v1', baseSnapshot, inputSnapshot,
    preflightPolicy, mergePolicy, relevantShares, nodeSnapshot]));
  return { fingerprint: previewFingerprint, action: 'apply', prepared, userinfo, traffic, oldIds, oldByFingerprint, result,
    removed, nodeById, updates, renamed, conflicts, conflictsTruncated, preflight, matchedIds, delta };
}

export async function previewSubscriptionContent(env: Env, sub: Record<string, any>, text: string, userinfo: string | null = null) {
  const prepared = await prepareSyncInput(text);
  const plan = await buildSubscriptionSyncPlan(env, sub, prepared, userinfo);
  const insertedIds = new Set(plan.result?.nodes.map(node => node.id) ?? []);
  const priorIds = new Set(plan.oldIds);
  const matchedIds = new Set(plan.matchedIds);
  const deletedIds = new Set(plan.removed.map(row => str(row.id)));
  const itemFor = (nodeId: string) => {
    const row = plan.nodeById.get(nodeId);
    return row ? syncNodeSummary({ id: nodeId, name: row.name, type: row.type }) : { id: nodeId };
  };
  const retained = plan.action === 'apply'
    ? plan.matchedIds.filter(nodeId => priorIds.has(nodeId) && !plan.renamed.has(nodeId)).map(itemFor)
    : plan.oldIds.map(itemFor);
  const linked = plan.action === 'apply'
    ? plan.matchedIds.filter(nodeId => !priorIds.has(nodeId) && !insertedIds.has(nodeId)).map(itemFor) : [];
  const unlinked = plan.action === 'apply'
    ? plan.oldIds.filter(nodeId => !matchedIds.has(nodeId) && !deletedIds.has(nodeId)).map(itemFor) : [];
  const preflight = plan.preflight && { decision: plan.preflight.decision, codes: plan.preflight.codes,
    currentCount: plan.preflight.previousCount, candidateCount: plan.preflight.nodeCount, dropPercent: plan.preflight.dropPercent };
  const addedItems = plan.result?.nodes.map(node => ({ name: node.name.slice(0, 128), type: str(node.type).slice(0, 32) })) ?? [];
  const removedItems = plan.removed.map(row => itemFor(str(row.id)));
  const renameItems = plan.updates.map(update => ({ id: update.id, beforeName: update.beforeName.slice(0, 128),
    afterName: update.name.slice(0, 128) }));
  const summary = plan.action === 'unchanged' ? { added: 0, removed: 0, renamed: 0, retained: plan.oldIds.length, linked: 0, unlinked: 0,
    skipped: plan.oldIds.length, nameConflicts: 0 }
    : plan.action === 'retain-last-good' ? { added: 0, removed: 0, renamed: 0, retained: plan.oldIds.length, linked: 0,
      unlinked: 0, skipped: plan.oldIds.length, nameConflicts: plan.conflicts.length + plan.conflictsTruncated }
      : { added: plan.result?.added ?? 0, removed: plan.removed.length, renamed: plan.renamed.size,
        retained: plan.delta.counts.retained, linked: plan.delta.counts.linked, unlinked: plan.delta.counts.unlinked,
        skipped: plan.prepared.nodes.length - (plan.result?.added ?? 0),
        nameConflicts: plan.conflicts.length + plan.conflictsTruncated };
  return { version: 1, scope: 'saved_subscription_sync_preview', generatedAt: Date.now(), sourceId: str(sub.id),
    action: plan.action, dryRun: true, mutationsPerformed: false, kind: plan.prepared.kind,
    expectedFingerprint: plan.fingerprint, summary, preflight,
    added: exactDiffList(addedItems), removed: exactDiffList(removedItems), renamed: exactDiffList(renameItems),
    retained: exactDiffList(retained), linked: exactDiffList(linked), unlinked: exactDiffList(unlinked),
    conflicts: { total: plan.conflicts.length + plan.conflictsTruncated,
      items: plan.conflicts.map(conflict => ({ ...conflict, code: 'duplicate_identity_name_conflict' as const })),
      truncated: plan.conflictsTruncated } };
}

async function syncSubscriptionContentWithPreview(env: Env, sub: Record<string, any>, text: string, userinfo: string | null,
  expectedFingerprint?: string, leaseToken?: string) {
  try {
    return await applySubscriptionContent(env, sub, text, userinfo, expectedFingerprint, leaseToken);
  } catch (error) {
    if (error instanceof SubscriptionSyncPreviewStaleError || error instanceof SubscriptionSyncStateError) throw error;
    env.CLOUD?.recordSourceSync?.(str(sub.id), isQuotaError(error) ? 'quota_limited' : error instanceof PublicError ? 'parse_failed' : 'sync_failed');
    throw error;
  }
}

async function applySubscriptionContent(env: Env, sub: Record<string, any>, text: string, userinfo: string | null,
  expectedFingerprint?: string, leaseToken?: string) {
  const contentHash = await sha256(text);
  if (sub.content_hash === contentHash && expectedFingerprint === undefined) {
    return unchangedSubscriptionResult(env, sub);
  }
  return commitPreparedSubscription(env, sub, await prepareSyncInput(text), userinfo, expectedFingerprint, leaseToken);
}

export interface PreparedSubscription {
  nodes: ParsedNode[];
  fingerprints: string[];
  contentHash: string;
  kind: string;
}

export async function commitPreparedSubscription(env: Env, sub: Record<string, any>, prepared: PreparedSubscription,
  userinfo: string | null = null, expectedFingerprint?: string, leaseToken?: string) {
  const plan = await buildSubscriptionSyncPlan(env, sub, prepared, userinfo);
  if (expectedFingerprint !== undefined && plan.fingerprint !== expectedFingerprint) throw new SubscriptionSyncPreviewStaleError();
  if (plan.action === 'unchanged') {
    env.CLOUD?.recordSourceSync?.(str(sub.id), 'unchanged');
    return { added: 0, removed: 0, skipped: plan.oldIds.length, unchanged: true };
  }
  if (plan.action === 'retain-last-good') {
    env.CLOUD?.recordSourceSync?.(str(sub.id), 'parse_failed');
    return { added: 0, removed: 0, skipped: plan.oldIds.length, retained: true, preflight: plan.preflight };
  }
  const { contentHash } = prepared;
  const { result, removed, updates, delta, conflicts, conflictsTruncated, traffic } = plan;
  if (!result) throw new PublicError('订阅同步计划无效');
  const statements: D1PreparedStatement[] = [env.DB.prepare(
    'UPDATE subscriptions SET node_ids=?,last_sync=?,last_attempt=?,traffic=?,traffic_updated=?,content_hash=? WHERE id=?')
    .bind(JSON.stringify(result.matchedIds), now(), now(), JSON.stringify(traffic || parseJSON(sub.traffic, {})), traffic ? now() : sub.traffic_updated || null, contentHash, sub.id)];
  const sqlUpdates = updates.map(update => ({ id: update.id, name: update.name, country: update.country }));
  for (const batch of jsonBatches(sqlUpdates, 1000)) statements.push(env.DB.prepare(`UPDATE nodes SET
    name=json_extract(changes.value,'$.name'),country=json_extract(changes.value,'$.country')
    FROM json_each(?) AS changes WHERE nodes.id=json_extract(changes.value,'$.id')`).bind(batch));
  // The caller serializes writes through the coordinator or a data-write lease.
  if (removed.length) statements.push(env.DB.prepare(`DELETE FROM nodes WHERE id IN (SELECT value FROM json_each(?)) AND source LIKE 'sub:%'`)
    .bind(JSON.stringify(removed.map(row => str(row.id)))));
  statements.push(...result.statements());
  const changeCounts = { ...delta.counts, nameConflicts: conflicts.length + conflictsTruncated };
  const sourceId = str(sub.id);
  if (env.CLOUD?.deliverSourceChanges) statements.push(enqueueSourceChange(env.DB, sourceId, changeCounts));
  if (leaseToken) {
    const guardSql = `INSERT INTO settings(key,value) VALUES(?,CASE WHEN EXISTS(
      SELECT 1 FROM leases WHERE name='data-write' AND token=? AND expires>=unixepoch()
    ) THEN ? ELSE NULL END) ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
    const guardKey = `_data_write_guard_${leaseToken}`;
    statements.unshift(env.DB.prepare(guardSql).bind(guardKey, leaseToken, leaseToken));
    statements.push(env.DB.prepare(guardSql).bind(guardKey, leaseToken, leaseToken));
    statements.push(env.DB.prepare('DELETE FROM settings WHERE key=?').bind(guardKey));
  }
  await env.DB.batch(statements);
  env.CLOUD?.recordSourceSync?.(sourceId, 'changed', env.CLOUD.deliverSourceChanges ? undefined : changeCounts);
  await env.CLOUD?.deliverSourceChanges?.();
  return { added: result.added, removed: removed.length, skipped: prepared.nodes.length - result.added, errors: [], kind: prepared.kind, conflicts, conflictsTruncated,
    change: { type: 'source_content_changed' as const, sourceId: str(sub.id), counts: changeCounts, delta: delta.delta } };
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
