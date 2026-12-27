import type { Env, NodeRecord } from './types';
import { backupPayload, defaults, nodeInsertStatements } from './store';
import { detectCountry, fingerprint, FINGERPRINT_VERSION, normalizeNode, regionOrder } from './parser';
import { AppSignal, base64Decode, base64Encode, id, int, jsonBatches, now, parseJSON, PublicError, sha256, str, textEncoder } from './util';
import { publicURL } from './fetch';
import { BACKUP_MAX_BODY, backupUtf8ByteLength, parseBackup, serializeBackup } from './backup-format';
import { backupProtectionForName, backupProtectionSchemaInstalled } from './backup-protection';
import { isImportSource } from './source-groups';
import { normalizeNodeMergePolicy } from './node-merge-policy';
import { normalizeHealthAlertRules } from './health-alerts';
import { normalizeSourcePreflightPolicy } from './source-preflight';
import { normalizePoolFairnessPolicy } from './pool-fairness';

function observationOrder(value: string | null): string {
  if (!value) return '';
  const zone = /(?:z|[+-]\d{2}:\d{2})$/i.test(value) ? '' : '+08:00';
  const parsed = Date.parse(value.replace(' ', 'T') + zone);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
}

function latestHistory(group: NodeRecord[]): NodeRecord['history'] {
  type Entry = { key: string; order: string; value: NodeRecord['history'][number] };
  const latest: Entry[] = [], keys = new Set<string>();
  const compare = (a: Entry, b: Entry) => a.order.localeCompare(b.order) || a.key.localeCompare(b.key);
  // Only the latest 40 can survive; do not sort or retain a 200,000-entry duplicate group.
  for (const node of group) for (const value of node.history) {
    const key = JSON.stringify(value);
    if (keys.has(key)) continue;
    const entry = { key, order: observationOrder(value.t), value };
    if (latest.length === 40 && compare(entry, latest[0]) <= 0) continue;
    let lower = 0, upper = latest.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (compare(entry, latest[middle]) < 0) upper = middle;
      else lower = middle + 1;
    }
    latest.splice(lower, 0, entry); keys.add(key);
    if (latest.length > 40) keys.delete(latest.shift()!.key);
  }
  return latest.map(entry => entry.value);
}

export function normalizeSettings(data: Record<string, any>) {
  const patch: Record<string, unknown> = {};
  if ('health_alert_rules' in data) patch.health_alert_rules = normalizeHealthAlertRules(data.health_alert_rules);
  if ('source_preflight_policy' in data) patch.source_preflight_policy = normalizeSourcePreflightPolicy(data.source_preflight_policy);
  if ('pool_fairness_policy' in data) patch.pool_fairness_policy = normalizePoolFairnessPolicy(data.pool_fairness_policy);
  if ('node_merge_policy' in data) patch.node_merge_policy = normalizeNodeMergePolicy(data.node_merge_policy);
  const limits: Record<string, [number, number]> = { check_interval_min: [0, 1440], check_timeout_s: [1, 10],
    auto_disable_n: [0, 99], auto_sync_min: [0, 1440], clash_sync_min: [0, 1440], check_concurrency: [1, 3] };
  for (const [key, [min, max]] of Object.entries(limits)) if (key in data) {
    const value = Number(data[key]);
    if (typeof data[key] === 'boolean' || !Number.isFinite(value) || !Number.isInteger(value)) throw new PublicError(`${key} 必须是整数`);
    patch[key] = Math.max(min, Math.min(max, value));
  }
  for (const key of ['exclude_dead_in_sub', 'clash_dns', 'auto_backup']) if (key in data) {
    if (typeof data[key] === 'boolean') patch[key] = data[key];
    else if (data[key] === 'true' || data[key] === 1) patch[key] = true;
    else if (data[key] === 'false' || data[key] === 0) patch[key] = false;
    else throw new PublicError(`${key} 必须是布尔值`);
  }
  if ('clash_api_url' in data) {
    const value = str(data.clash_api_url).trim();
    // Endpoint construction trims the pathname; a trailing slash may belong to a query value.
    patch.clash_api_url = value ? publicURL(value, true).href : '';
  }
  if ('clash_api_secret' in data) {
    if (str(data.clash_api_secret).length > 1024) throw new PublicError('Clash 密钥过长');
    patch.clash_api_secret = str(data.clash_api_secret).trim();
  }
  for (const key of ['last_check', 'last_backup_date', 'last_clash_sync']) if (key in data) {
    if (data[key] != null && typeof data[key] !== 'string') throw new PublicError(`${key} 格式无效`);
    patch[key] = str(data[key]).slice(0, 32);
  }
  if ('last_summary' in data) {
    const summary = data.last_summary;
    if (summary == null) patch.last_summary = null;
    else if (!summary || typeof summary !== 'object' || Array.isArray(summary)) throw new PublicError('last_summary 格式无效');
    else patch.last_summary = {
      alive: int(summary.alive), dead: int(summary.dead), skipped: int(summary.skipped), total: int(summary.total),
      newly_disabled: int(summary.newly_disabled), reason: summary.reason === 'auto' ? 'auto' : 'manual', at: str(summary.at).slice(0, 32),
    };
  }
  return patch;
}

const BACKUP_CHUNK_SIZE = 100_000;
const MAX_BACKUP_CHUNKS = Math.ceil(BACKUP_MAX_BODY / BACKUP_CHUNK_SIZE);
const RECOVERY_POINT_PAGE_SIZE = 14;
const RECOVERY_POINT_CURSOR_MAX_LENGTH = 1024;

interface RecoveryPointCursor {
  created: string;
  name: string;
}

export interface RecoveryPointPageRequest {
  limit: number;
  before?: RecoveryPointCursor;
}

function recoveryPointCursor(value: RecoveryPointCursor): string {
  if (typeof value.created !== 'string' || !value.created.length || value.created.length > 256 ||
      typeof value.name !== 'string' || !value.name.length || value.name.length > 512) {
    throw new AppSignal('DATABASE_OPERATION_FAILED');
  }
  return base64Encode(JSON.stringify({ version: 1, created: value.created, name: value.name }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function parseRecoveryPointCursor(value: string): RecoveryPointCursor {
  if (!value || value.length > RECOVERY_POINT_CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new PublicError('恢复点分页游标无效');
  }
  const decoded = base64Decode(value);
  if (!decoded) throw new PublicError('恢复点分页游标无效');
  let parsed: unknown;
  try { parsed = JSON.parse(decoded); } catch { throw new PublicError('恢复点分页游标无效'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new PublicError('恢复点分页游标无效');
  const cursor = parsed as Record<string, unknown>;
  if (Object.keys(cursor).sort().join(',') !== 'created,name,version' || cursor.version !== 1 ||
      typeof cursor.created !== 'string' || !cursor.created.length || cursor.created.length > 256 ||
      typeof cursor.name !== 'string' || !cursor.name.length || cursor.name.length > 512 ||
      recoveryPointCursor({ created: cursor.created, name: cursor.name }) !== value) {
    throw new PublicError('恢复点分页游标无效');
  }
  return { created: cursor.created, name: cursor.name };
}

export function parseRecoveryPointPageRequest(params: URLSearchParams): RecoveryPointPageRequest {
  let unknownKey = false;
  params.forEach((_value, key) => { if (key !== 'limit' && key !== 'before') unknownKey = true; });
  if (unknownKey || params.getAll('limit').length > 1 || params.getAll('before').length > 1) {
    throw new PublicError('恢复点分页参数无效');
  }
  const limitValue = params.get('limit');
  let limit = RECOVERY_POINT_PAGE_SIZE;
  if (limitValue !== null) {
    if (!/^(?:[1-9]|1[0-4])$/.test(limitValue)) throw new PublicError('恢复点分页参数无效');
    limit = Number(limitValue);
  }
  const beforeValue = params.get('before');
  return { limit, ...(beforeValue === null ? {} : { before: parseRecoveryPointCursor(beforeValue) }) };
}

export async function loadVerifiedBackup(env: Env, name: string) {
  const metadata = await env.DB.prepare('SELECT size,sha256 FROM backups WHERE name=?').bind(name).first<{ size: number; sha256: string | null }>();
  if (!metadata) return null;
  const invalid = (integrityCode = 'BACKUP_INVALID', part?: number) => Object.assign(
    new PublicError('备份完整性校验失败，请选择其他备份'), { integrityCode, ...(part === undefined ? {} : { part }) });
  if (!Number.isSafeInteger(metadata.size) || metadata.size < 1 || metadata.size > BACKUP_MAX_BODY) throw invalid('BACKUP_METADATA_INVALID');
  const chunks = await env.DB.prepare('SELECT part,body,sha256 FROM backup_chunks WHERE name=? ORDER BY part LIMIT ?').bind(name, MAX_BACKUP_CHUNKS + 1).all<{ part: number; body: string; sha256: string | null }>();
  if (!chunks.results.length) throw invalid('BACKUP_CHUNK_MISSING', 0);
  if (chunks.results.length > MAX_BACKUP_CHUNKS) throw invalid('BACKUP_CHUNK_LIMIT');
  const missing = chunks.results.findIndex((chunk, index) => chunk.part !== index);
  if (missing >= 0) throw invalid('BACKUP_CHUNK_MISSING', missing);
  const malformed = chunks.results.findIndex(chunk => typeof chunk.body !== 'string' || !chunk.body.length || chunk.body.length > BACKUP_CHUNK_SIZE);
  if (malformed >= 0) throw invalid('BACKUP_CHUNK_INVALID', malformed);
  const hasChunkDigests = chunks.results.some(chunk => chunk.sha256 !== null);
  if (hasChunkDigests) {
    const missingDigest = chunks.results.findIndex(chunk => typeof chunk.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(chunk.sha256));
    if (missingDigest >= 0) throw invalid('BACKUP_CHUNK_DIGEST_MISSING', missingDigest);
    for (let part = 0; part < chunks.results.length; part++) if (await sha256(chunks.results[part].body) !== chunks.results[part].sha256) {
      throw invalid('BACKUP_CHUNK_DIGEST_MISMATCH', part);
    }
  }
  let length = 0;
  for (const chunk of chunks.results) {
    length += chunk.body.length;
    if (length > BACKUP_MAX_BODY) throw invalid('BACKUP_SIZE_LIMIT');
  }
  const body = chunks.results.map(chunk => chunk.body).join('');
  if (backupUtf8ByteLength(body, BACKUP_MAX_BODY) !== metadata.size) {
    const expectedParts = Math.ceil(Math.min(metadata.size, BACKUP_MAX_BODY) / BACKUP_CHUNK_SIZE);
    throw invalid(chunks.results.length < expectedParts ? 'BACKUP_CHUNK_MISSING' : 'BACKUP_SIZE_MISMATCH', chunks.results.length < expectedParts ? chunks.results.length : undefined);
  }
  if (metadata.sha256 !== null) {
    if (!/^[a-f0-9]{64}$/.test(metadata.sha256) || await sha256(body) !== metadata.sha256) throw invalid('BACKUP_CONTENT_DIGEST_MISMATCH');
  }
  const integrity = metadata.sha256 === null ? 'legacy-size' as const : 'sha256' as const;
  try { return { body, payload: parseBackup(body), integrity, chunkIntegrity: hasChunkDigests ? 'sha256' as const : 'legacy' as const,
    contentSha256: await sha256(body), size: metadata.size }; }
  catch { throw invalid(); }
}

function stableBackupValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableBackupValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key =>
    [key, stableBackupValue((value as Record<string, unknown>)[key])]));
}

export async function backupRestoreTargetFingerprint(env: Env) {
  const payload = await backupPayload(env);
  const activeJobs = await env.DB.prepare("SELECT * FROM health_jobs WHERE state='running' ORDER BY id LIMIT 2")
    .all<Record<string, unknown>>();
  const target = {
    version: payload.version,
    nodes: [...payload.nodes].sort((first, second) => str(first.id).localeCompare(str(second.id))),
    tokens: [...payload.tokens].sort((first, second) => str(first.id).localeCompare(str(second.id))),
    subs: [...payload.subs].sort((first, second) => str(first.id).localeCompare(str(second.id))),
    settings: payload.settings,
    runningHealthJobs: activeJobs.results,
  };
  return sha256(JSON.stringify(stableBackupValue(target)));
}

export async function readVerifiedBackup(env: Env, name: string) {
  const backup = await loadVerifiedBackup(env, name);
  return backup && { body: backup.body, integrity: backup.integrity };
}

export async function saveAutoBackup(env: Env) {
  const date = now().slice(0, 10), defaultName = 'subhub-auto-' + date.replace(/-/g, '') + '.json';
  const payload = serializeBackup(await backupPayload(env));
  const protectionsInstalled = await backupProtectionSchemaInstalled(env.DB);
  const protection = protectionsInstalled ? await backupProtectionForName(env.DB, defaultName) : null;
  const existing = await loadVerifiedBackup(env, defaultName);
  const comparable = (body: string) => {
    const parsed = parseBackup(body);
    parsed.exported_at = null;
    if (parsed.settings && typeof parsed.settings === 'object') delete parsed.settings.last_backup_date;
    return JSON.stringify(parsed);
  };
  if (protection && existing?.contentSha256 !== protection.contentSha256) {
    throw new PublicError('受保护恢复点内容与保护摘要不一致，拒绝覆盖');
  }
  const digest = await sha256(payload);
  const name = protection && existing && comparable(existing.body) !== comparable(payload)
    ? defaultName.slice(0, -5) + '-' + digest + '.json' : defaultName;
  const target = name === defaultName ? existing : await loadVerifiedBackup(env, name);
  if (target && comparable(target.body) === comparable(payload)) return { changed: false, name };
  const size = textEncoder.encode(payload).byteLength;
  const statements = [env.DB.prepare('DELETE FROM backup_chunks WHERE name=?').bind(name)];
  statements.push(env.DB.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET size=excluded.size,created=excluded.created,sha256=excluded.sha256')
    .bind(name, size, now(), digest));
  const chunks: Array<{ part: number; body: string; sha256: string }> = [];
  for (let start = 0, part = 0; start < payload.length; part++) {
    let end = Math.min(start + BACKUP_CHUNK_SIZE, payload.length);
    if (end < payload.length && /[\uD800-\uDBFF]/.test(payload[end - 1])) end--;
    const body = payload.slice(start, end);
    chunks.push({ part, body, sha256: await sha256(body) });
    start = end;
  }
  for (const batch of jsonBatches(chunks, 4, 900_000)) statements.push(env.DB.prepare(`INSERT INTO backup_chunks(name,part,body,sha256)
    SELECT ?,json_extract(value,'$.part'),json_extract(value,'$.body'),json_extract(value,'$.sha256') FROM json_each(?)`).bind(name, batch));
  const nowMs = Date.now();
  if (protectionsInstalled) {
    statements.push(env.DB.prepare('DELETE FROM backup_protections WHERE expires_at<=?').bind(nowMs));
    statements.push(env.DB.prepare('DELETE FROM backups WHERE NOT EXISTS(SELECT 1 FROM backup_protections p WHERE p.name=backups.name AND p.expires_at>?) ' +
      'AND name NOT IN(SELECT b.name FROM backups b WHERE NOT EXISTS(SELECT 1 FROM backup_protections p WHERE p.name=b.name AND p.expires_at>?) ' +
      'ORDER BY b.created DESC,b.name DESC LIMIT 7)').bind(nowMs, nowMs));
  } else {
    statements.push(env.DB.prepare('DELETE FROM backups WHERE name NOT IN(' +
      'SELECT name FROM backups ORDER BY created DESC,name DESC LIMIT 7)'));
  }
  statements.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('last_backup_date',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(date)));
  await env.DB.batch(statements);
  return { changed: true, name };
}

async function prepareRestore(payload: Record<string, any>, env?: Env) {
  if (!Array.isArray(payload.nodes) || payload.nodes.length > 5000) throw new PublicError('备份需要 nodes 列表，且不超过 5000 个节点');
  const nodes: NodeRecord[] = [], groups = new Map<string, NodeRecord[]>();
  const ids = new Map<string, string>(), originalFingerprints = new Map<string, string>();
  const originalIds = new Map<NodeRecord, string>();
  const validId = (value: unknown) => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
  const numberOrNull = (value: any) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const timeOrNull = (value: any) => typeof value === 'string' ? value.slice(0, 32) : null;
  let skippedIdConflicts = 0, mergedDuplicateNodes = 0;
  const idConflictReasons = { backup_id_reused_with_different_identity: 0 };
  const invalidNodeReasons = { malformed_record: 0, missing_required_fields: 0, invalid_detail: 0 };
  for (const raw of payload.nodes) {
    try {
      if (!raw || typeof raw !== 'object' || !raw.detail || !raw.name) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalidNodeReasons.malformed_record++;
        else invalidNodeReasons.missing_required_fields++;
        continue;
      }
      const parsed = normalizeNode(raw.detail, str(raw.name)), fp = await fingerprint(parsed.detail);
      const nodeId = validId(raw.id) ? raw.id : id();
      const existing = ids.get(nodeId) || (typeof raw.id === 'string' ? originalFingerprints.get(raw.id) : undefined);
      if (existing && existing !== fp) {
        skippedIdConflicts++;
        idConflictReasons.backup_id_reused_with_different_identity++;
        continue;
      }
      const status = ['alive', 'dead'].includes(raw.status) ? raw.status : 'unknown';
      const node: NodeRecord = { id: nodeId, name: parsed.name, detail: parsed.detail, type: parsed.detail.type, server: parsed.detail.server,
        port: parsed.detail.port, fingerprint: fp, country: [...regionOrder, 'OTHER'].includes(raw.country) ? raw.country : detectCountry(parsed.name), status, latency_ms: numberOrNull(raw.latency_ms),
        fail_reason: typeof raw.fail_reason === 'string' ? raw.fail_reason.slice(0, 64) : null,
        last_check: typeof raw.last_check === 'string' ? raw.last_check.slice(0, 32) : null,
        history: Array.isArray(raw.history) ? raw.history.filter((h: any) => h && typeof h.t === 'string' && !['udp_unsupported', 'platform_restricted'].includes(h.reason)).slice(-40).map((h: any) => ({ t: h.t.slice(0, 32), ok: h.ok === 1 ? 1 : 0, ms: numberOrNull(h.ms), reason: str(h.reason).slice(0, 64) })) : [],
        fail_streak: Math.trunc(Math.max(0, Math.min(9999, Number(raw.fail_streak) || 0))), disabled: raw.disabled === true || raw.disabled === 1,
        pinned: raw.pinned === true || raw.pinned === 1, node_group: str(raw.group || raw.node_group).slice(0, 40),
        clash_delay_ms: numberOrNull(raw.clash_delay_ms), clash_delay_at: typeof raw.clash_delay_at === 'string' ? raw.clash_delay_at.slice(0, 32) : null,
        source: str(raw.source), created: str(raw.created || now()).slice(0, 32),
      };
      ids.set(nodeId, fp);
      if (typeof raw.id === 'string') { originalFingerprints.set(raw.id, fp); originalIds.set(node, raw.id); }
      const group = groups.get(fp) || [];
      group.push(node); groups.set(fp, group);
    } catch { invalidNodeReasons.invalid_detail++; }
  }
  if (payload.nodes.length && !groups.size) throw new PublicError('备份中没有有效节点，已取消恢复');
  // Keep the current cloud login accounts and signing secret; restoring data must not lock out the operator.
  let restoredTokens: any[] = [], restoredSubs: any[] = [];
  if (env) {
    const [tokens, subs] = await env.DB.batch<any>([
      env.DB.prepare('SELECT * FROM tokens'), env.DB.prepare('SELECT * FROM subscriptions'),
    ]);
    restoredTokens = tokens.results;
    restoredSubs = subs.results.map(s => ({ ...s, node_ids: parseJSON(s.node_ids, []), traffic: parseJSON(s.traffic, {}) }));
  }
  const subscriptionIdMap = new Map<string, string>();
  const legacySources = new Map<string, Set<string>>();
  const rememberSubscription = (subId: string, url: string, originalId: unknown = subId) => {
    if (typeof originalId === 'string') subscriptionIdMap.set(originalId, subId);
    for (const source of ['sub:' + url, 'sub:' + url.slice(0, 120)]) {
      const matches = legacySources.get(source) || new Set<string>();
      matches.add(subId); legacySources.set(source, matches);
    }
  };
  if ('tokens' in payload) {
    restoredTokens = payload.tokens.map((t: any) => {
      if (!t || typeof t.token !== 'string' || !/^sk-[\w-]{16,128}$/.test(t.token)) throw new PublicError('备份包含无效的订阅密钥');
      return { id: validId(t.id) ? t.id : id(), token: t.token, remark: str(t.remark).slice(0, 128), created: str(t.created || now()).slice(0, 32), hits: Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Math.max(0, Number(t.hits) || 0))), last_hit: timeOrNull(t.last_hit) };
    });
  }
  if ('subs' in payload) {
    restoredSubs = payload.subs.map((s: any) => {
      if (!s || !s.url) throw new PublicError('备份包含无效订阅源');
      const subId = validId(s.id) ? s.id : id();
      rememberSubscription(subId, str(s.url), s.id);
      return { id: subId, name: str(s.name || '订阅').slice(0, 128), url: publicURL(str(s.url)).href,
        node_ids: Array.isArray(s.node_ids) ? s.node_ids : [], created: str(s.created || now()).slice(0, 32),
        last_sync: timeOrNull(s.last_sync), traffic: s.traffic && typeof s.traffic === 'object' && !Array.isArray(s.traffic) ? s.traffic : {}, traffic_updated: timeOrNull(s.traffic_updated) };
    });
  }
  for (const sub of restoredSubs) rememberSubscription(sub.id, sub.url);
  for (const [rows, keys, label] of [[restoredTokens, ['id', 'token'], '密钥'], [restoredSubs, ['id', 'url'], '订阅源']] as const) {
    for (const key of keys) {
      if (new Set(rows.map(row => row[key])).size !== rows.length) throw new PublicError(`备份包含重复的${label}`);
    }
  }
  const owners = new Map<string, string>();
  for (const sub of restoredSubs) for (const oldId of sub.node_ids) {
    if (originalFingerprints.has(oldId) && !owners.has(oldId)) owners.set(oldId, sub.id);
  }
  const safeSources = new Set(['text', 'url', 'manual', 'sample', 'restore', 'demo', 'subscription']);
  const restoredIds = new Map<string, string>();
  for (const [fp, group] of groups) {
    for (const node of group) {
      const source = node.source;
      if (safeSources.has(source) || isImportSource(source)) continue;
      const internalId = source.startsWith('sub:') ? subscriptionIdMap.get(source.slice(4)) : undefined;
      const legacyMatches = legacySources.get(source);
      const originalId = originalIds.get(node);
      // Resolve legacy URL ownership before choosing a keeper; persist only internal IDs.
      const owner = internalId || (originalId !== undefined ? owners.get(originalId) : undefined) ||
        (legacyMatches?.size === 1 ? [...legacyMatches][0] : undefined);
      node.source = owner ? 'sub:' + owner : 'restore';
    }
    // Match identity migration: retain manual ownership, conservative flags and the latest observations.
    group.sort((a, b) => Number(a.source.startsWith('sub:')) - Number(b.source.startsWith('sub:')) ||
      a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    const keeper = group[0];
    if (group.length > 1) {
      const latest = (key: 'last_check' | 'clash_delay_at') => {
        let selected = group[0], order = observationOrder(selected[key]);
        for (const node of group.slice(1)) {
          const candidate = observationOrder(node[key]), comparison = candidate.localeCompare(order);
          if (comparison > 0 || comparison === 0 && node.id.localeCompare(selected.id) < 0) {
            selected = node; order = candidate;
          }
        }
        return selected;
      };
      const health = latest('last_check'), clash = latest('clash_delay_at');
      Object.assign(keeper, { pinned: group.some(node => node.pinned), disabled: group.some(node => node.disabled),
        status: health.status, latency_ms: health.latency_ms, fail_reason: health.fail_reason,
        last_check: health.last_check, fail_streak: health.fail_streak,
        clash_delay_ms: clash.clash_delay_ms, clash_delay_at: clash.clash_delay_at,
        history: latestHistory(group) });
      if (keeper.country === 'OTHER') keeper.country = group.find(node => node.country !== 'OTHER')?.country ?? keeper.country;
      if (!keeper.node_group) keeper.node_group = group.find(node => node.node_group)?.node_group ?? keeper.node_group;
      mergedDuplicateNodes += group.length - 1;
    }
    nodes.push(keeper); restoredIds.set(fp, keeper.id);
  }
  const nodeIdMap = new Map([...originalFingerprints].map(([oldId, fp]) => [oldId, restoredIds.get(fp)!]));
  const subscriptionNodeReferences = { total: 0, restored: 0, missing_nodes: 0, duplicates_removed: 0 };
  const subscriptionReferenceCoverage = { total: restoredSubs.length, empty_input: 0, fully_resolved: 0, partially_missing: 0, all_missing: 0 };
  const subscriptionsByNode = new Map<string, number>();
  restoredSubs = restoredSubs.map(sub => {
    const unique = new Set<string>();
    let missingReferences = 0;
    subscriptionNodeReferences.total += sub.node_ids.length;
    for (const oldId of sub.node_ids) {
      const restoredId = nodeIdMap.get(oldId);
      if (!restoredId) {
        missingReferences++;
        continue;
      }
      if (unique.has(restoredId)) {
        subscriptionNodeReferences.duplicates_removed++;
        continue;
      }
      unique.add(restoredId);
    }
    const nodeIds = [...unique];
    const retainedNodeIds = nodeIds.slice(0, 5000);
    for (const nodeId of retainedNodeIds) subscriptionsByNode.set(nodeId, (subscriptionsByNode.get(nodeId) || 0) + 1);
    subscriptionNodeReferences.restored += retainedNodeIds.length;
    subscriptionNodeReferences.missing_nodes += missingReferences;
    if (sub.node_ids.length === 0) subscriptionReferenceCoverage.empty_input++;
    else if (missingReferences === 0) subscriptionReferenceCoverage.fully_resolved++;
    else if (!retainedNodeIds.length) subscriptionReferenceCoverage.all_missing++;
    else subscriptionReferenceCoverage.partially_missing++;
    return { ...sub, node_ids: retainedNodeIds };
  });
  const nodeSubscriptionCoverage = { unreferenced: nodes.length - subscriptionsByNode.size,
    one_subscription: 0, multiple_subscriptions: 0, max_subscriptions_per_node: 0 };
  for (const count of subscriptionsByNode.values()) {
    if (count === 1) nodeSubscriptionCoverage.one_subscription++;
    else nodeSubscriptionCoverage.multiple_subscriptions++;
    nodeSubscriptionCoverage.max_subscriptions_per_node = Math.max(nodeSubscriptionCoverage.max_subscriptions_per_node, count);
  }
  const settings = { ...(payload.settings || {}) };
  // Local controller addresses cannot be reached from Cloudflare; leave that feature unconfigured.
  const warnings: string[] = [];
  if (settings.clash_api_url) {
    try { publicURL(settings.clash_api_url, true); }
    catch { settings.clash_api_url = ''; settings.clash_api_secret = ''; settings.clash_sync_min = 0; warnings.push('本地 Clash API 地址已清空，请配置公网 HTTPS 接口'); }
  }
  const normalized = normalizeSettings(settings);
  const patch = { ...defaults, ...normalized, fingerprint_version: FINGERPRINT_VERSION };
  const skippedInvalidNodes = Object.values(invalidNodeReasons).reduce((sum, count) => sum + count, 0);
  const skipped = skippedInvalidNodes + skippedIdConflicts + mergedDuplicateNodes;
  const restoredNodeObservationCoverage = { total: nodes.length, status_counts: { alive: 0, dead: 0, unknown: 0 },
    with_last_check: 0, without_last_check: 0, with_history: 0, without_history: 0, retained_history_entries: 0 };
  for (const node of nodes) {
    const status = node.status === 'alive' || node.status === 'dead' ? node.status : 'unknown';
    restoredNodeObservationCoverage.status_counts[status]++;
    if (node.last_check) restoredNodeObservationCoverage.with_last_check++;
    else restoredNodeObservationCoverage.without_last_check++;
    if (node.history.length) restoredNodeObservationCoverage.with_history++;
    else restoredNodeObservationCoverage.without_history++;
    restoredNodeObservationCoverage.retained_history_entries += node.history.length;
  }
  const impact = { restored_nodes: nodes.length, skipped_bad: skipped, skipped_invalid_nodes: skippedInvalidNodes,
    skipped_id_conflicts: skippedIdConflicts, skipped_id_conflict_reasons: idConflictReasons,
    skipped_invalid_node_reasons: invalidNodeReasons,
    merged_duplicate_nodes: mergedDuplicateNodes, subscription_node_references: subscriptionNodeReferences,
    subscription_reference_coverage: subscriptionReferenceCoverage, restored_node_subscription_coverage: nodeSubscriptionCoverage,
    restored_node_observation_coverage: restoredNodeObservationCoverage, warnings };
  return { nodes, restoredSubs, restoredTokens, patch, impact, useDefaults: !Object.keys(normalized).length };
}

async function previewParsedBackupRestore(payload: Record<string, any>) {
  const compatiblePayload = normalizeBackupForRestore(payload);
  const { impact, useDefaults } = await prepareRestore(compatiblePayload);
  const disposition = (rows?: unknown[]) => !rows ? 'preserve' : rows.length ? 'replace' : 'clear';
  const sections = { nodes: disposition(compatiblePayload.nodes), tokens: disposition(compatiblePayload.tokens), subs: disposition(compatiblePayload.subs),
    settings: useDefaults ? 'defaults' : 'replace' };
  const reviewReasons: string[] = [];
  if (sections.nodes === 'clear') reviewReasons.push('NODES_CLEARED');
  if (sections.tokens === 'clear') reviewReasons.push('TOKENS_CLEARED');
  if (sections.subs === 'clear') reviewReasons.push('SUBSCRIPTIONS_CLEARED');
  if (sections.subs === 'preserve') reviewReasons.push('TARGET_SUBSCRIPTIONS_UNCHECKED');
  if (useDefaults) reviewReasons.push('SETTINGS_RESET_TO_DEFAULTS');
  if (impact.skipped_invalid_nodes) reviewReasons.push('INVALID_NODES_SKIPPED');
  if (impact.skipped_id_conflicts) reviewReasons.push('NODE_ID_CONFLICTS_SKIPPED');
  if (impact.merged_duplicate_nodes) reviewReasons.push('DUPLICATE_NODES_MERGED');
  if (impact.subscription_node_references.missing_nodes) reviewReasons.push('MISSING_NODE_REFERENCES');
  if (impact.subscription_reference_coverage.all_missing) reviewReasons.push('SUBSCRIPTIONS_LOSE_ALL_NODES');
  if (impact.subscription_node_references.duplicates_removed) reviewReasons.push('DUPLICATE_REFERENCES_REMOVED');
  if (impact.warnings.length) reviewReasons.push('CLASH_API_CLEARED');
  return { version: 1, dryRun: true, mutationsPerformed: false, scope: 'backup_business_payload', sections, reviewReasons,
    impact: sections.subs === 'preserve' ? { ...impact, subscription_node_references: null,
      subscription_reference_coverage: null, restored_node_subscription_coverage: null } : impact };
}

export async function previewBackupRestore(payload: Record<string, any>) {
  serializeBackup(payload);
  return previewParsedBackupRestore(payload);
}

export async function previewStoredBackupRestore(env: Env, name: string) {
  const backup = await loadVerifiedBackup(env, name);
  if (!backup) return null;
  const preview = await previewParsedBackupRestore(backup.payload);
  if (backup.integrity === 'legacy-size') preview.reviewReasons.push('LEGACY_SIZE_ONLY');
  const targetSha256 = await backupRestoreTargetFingerprint(env);
  return { ...preview, integrity: backup.integrity, chunkIntegrity: backup.chunkIntegrity,
    contentSha256: backup.contentSha256, targetSha256 };
}

export function normalizeBackupForRestore(payload: Record<string, any>) {
  const normalized = { ...payload };
  if (normalized.version === undefined || normalized.version < 3) normalized.version = 3;
  return normalized;
}

export async function inspectRecoveryPoints(env: Env, page: RecoveryPointPageRequest = { limit: RECOVERY_POINT_PAGE_SIZE }) {
  const total = await env.DB.prepare('SELECT COUNT(*) AS retained FROM backups').first<{ retained: number }>();
  const retained = Number(total?.retained);
  if (!Number.isSafeInteger(retained) || retained < 0) throw new AppSignal('DATABASE_OPERATION_FAILED');
  const listed = page.before
    ? await env.DB.prepare('SELECT name,size,created FROM backups WHERE created<? OR (created=? AND name<?) ' +
      'ORDER BY created DESC,name DESC LIMIT ?').bind(page.before.created, page.before.created, page.before.name, page.limit + 1)
      .all<{ name: string; size: number; created: string }>()
    : await env.DB.prepare('SELECT name,size,created FROM backups ORDER BY created DESC,name DESC LIMIT ?')
      .bind(page.limit + 1).all<{ name: string; size: number; created: string }>();
  const hasNext = listed.results.length > page.limit;
  const rows = hasNext ? listed.results.slice(0, page.limit) : listed.results;
  const points = [];
  for (const row of rows) {
    try {
      const backup = await loadVerifiedBackup(env, row.name);
      if (!backup) continue;
      const preview = await previewParsedBackupRestore(backup.payload);
      points.push({ name: row.name, created: row.created, mtime: row.created, size: row.size, state: preview.reviewReasons.length ? 'review' : 'ready',
        integrity: backup.integrity, chunkIntegrity: backup.chunkIntegrity, contentSha256: backup.contentSha256,
        reviewReasons: preview.reviewReasons, impact: preview.impact });
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      const failure = error && typeof error === 'object' ? error as { integrityCode?: unknown; part?: unknown } : {};
      const code = typeof failure.integrityCode === 'string' && /^BACKUP_[A-Z_]+$/.test(failure.integrityCode)
        ? failure.integrityCode : 'BACKUP_RESTORE_VALIDATION_FAILED';
      points.push({ name: row.name, created: row.created, mtime: row.created, size: row.size, state: 'damaged',
        integrity: 'invalid', chunkIntegrity: 'invalid', contentSha256: null,
        failure: { code, ...(Number.isSafeInteger(failure.part) ? { part: failure.part } : {}) },
        reviewReasons: [code], impact: null });
    }
  }
  return { points, retained, limit: page.limit,
    nextBefore: hasNext && rows.length ? recoveryPointCursor({ created: rows[rows.length - 1].created, name: rows[rows.length - 1].name }) : null };
}

export async function restoreStoredBackup(env: Env, name: string, confirmation: Record<string, unknown>,
  onCommit?: (tokenIds: string[]) => void | Promise<void>) {
  if (confirmation?.confirmed !== true || typeof confirmation.expectedSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(confirmation.expectedSha256) || typeof confirmation.expectedTargetSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(confirmation.expectedTargetSha256)) throw new PublicError('备份恢复确认无效，请重新预览并确认');
  let backup: Awaited<ReturnType<typeof loadVerifiedBackup>>;
  try { backup = await loadVerifiedBackup(env, name); }
  catch (error) {
    if (error && typeof error === 'object' && 'integrityCode' in error) {
      throw new PublicError('备份完整性校验失败，请重新预览并选择有效恢复点');
    }
    throw error;
  }
  if (!backup) throw new PublicError('备份不存在，请重新选择');
  if (backup.contentSha256 !== confirmation.expectedSha256) throw new PublicError('备份内容已变化，请重新预览并确认');
  if (await backupRestoreTargetFingerprint(env) !== confirmation.expectedTargetSha256) {
    throw new PublicError('恢复目标数据已变化，请重新预览并确认');
  }
  return restoreBackup(env, backup.payload, [], onCommit);
}

export async function restoreBackup(env: Env, payload: Record<string, any>, finalStatements: D1PreparedStatement[] = [],
  onCommit?: (tokenIds: string[]) => void | Promise<void>) {
  serializeBackup(payload);
  const compatiblePayload = normalizeBackupForRestore(payload);
  const { nodes, restoredTokens, restoredSubs, patch, impact } = await prepareRestore(compatiblePayload, env);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare("UPDATE health_jobs SET state='cancelled',lease_token=NULL,lease_until=0 WHERE state='running'"),
    env.DB.prepare('DELETE FROM nodes'), ...nodeInsertStatements(env, nodes),
    env.DB.prepare('DELETE FROM tokens'),
    ...jsonBatches(restoredTokens).map(batch => env.DB.prepare(`INSERT INTO tokens(id,token,remark,created,hits,last_hit) SELECT json_extract(value,'$.id'),json_extract(value,'$.token'),
      json_extract(value,'$.remark'),json_extract(value,'$.created'),json_extract(value,'$.hits'),json_extract(value,'$.last_hit') FROM json_each(?)`)
      .bind(batch)),
    env.DB.prepare('DELETE FROM subscriptions'),
    ...jsonBatches(restoredSubs).map(batch => env.DB.prepare(`INSERT INTO subscriptions(id,name,url,node_ids,created,last_sync,traffic,traffic_updated) SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),
      json_extract(value,'$.url'),json_extract(value,'$.node_ids'),json_extract(value,'$.created'),json_extract(value,'$.last_sync'),json_extract(value,'$.traffic'),
      json_extract(value,'$.traffic_updated') FROM json_each(?)`).bind(batch)),
    env.DB.prepare('DELETE FROM settings'),
  ];
  for (const [key, value] of Object.entries(patch)) statements.push(env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, JSON.stringify(value)));
  await env.DB.batch([...statements, ...finalStatements]);
  const tokenIds = restoredTokens.map(token => token.id)
    .filter((value): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value));
  try {
    await onCommit?.(restoredTokens.length <= 500 ? tokenIds : []);
  } catch {
    impact.warnings.push('恢复已提交，但令牌权限缓存未能刷新；请检查访问权限。');
  }
  try {
    await env.CLOUD?.cancelStagedSync?.();
  } catch {
    impact.warnings.push('恢复已提交，但分片同步状态未能清理；请检查同步任务。');
  }
  try {
    const resumableSourceId = await env.CLOUD?.resumableSyncSourceId?.();
    if (resumableSourceId) await env.CLOUD?.discardResumableSyncSource?.(resumableSourceId);
  } catch {
    if (!impact.warnings.includes('恢复已提交，但分片同步状态未能清理；请检查同步任务。')) {
      impact.warnings.push('恢复已提交，但分片同步状态未能清理；请检查同步任务。');
    }
  }
  return impact;
}
