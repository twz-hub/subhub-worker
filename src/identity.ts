import type { Env } from './types';
import { FINGERPRINT_VERSION, fingerprint } from './parser';
import { acquireLease, releaseLease } from './store';
import { AppSignal, id, jsonBatches, PublicError, str } from './util';

const VERSION_KEY = 'fingerprint_version';
// Leave room for auth, locking and the final atomic batch within D1 Free's
// 50-query invocation budget even when migrating the maximum inventory.
const PAGE_SIZE = 250;
const HASH_CONCURRENCY = 16;
const MAX_NODES = 5000;
type IdentityRow = { id: string; fingerprint: string; source: string; created: string; name: string; node_group: string; country: string };
export type IdentityMigration = { migrated: boolean; version: number; updated: number; merged: number };

async function currentVersion(env: Env): Promise<number> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(VERSION_KEY).first<{ value: string }>();
  if (!row) return 0;
  let version: unknown;
  try { version = JSON.parse(row.value); } catch { throw new PublicError('节点指纹版本标记无效，请检查数据'); }
  if (!Number.isInteger(version) || Number(version) < 0) throw new PublicError('节点指纹版本标记无效，请检查数据');
  if (Number(version) > FINGERPRINT_VERSION) throw new PublicError('节点数据版本较新，请先更新服务');
  return Number(version);
}

const unchanged = (): IdentityMigration => ({ migrated: false, version: FINGERPRINT_VERSION, updated: 0, merged: 0 });

// The caller must already hold data-write. Keeping this separate allows Cron to
// migrate inside its existing lock without trying to acquire the same lock twice.
export async function migrateIdentity(env: Env): Promise<IdentityMigration> {
  if (await currentVersion(env) === FINGERPRINT_VERSION) return unchanged();
  const lease = await env.DB.prepare("SELECT token,expires FROM leases WHERE name='data-write'")
    .first<{ token: string; expires: number }>();
  if (!lease || lease.expires < Math.floor(Date.now() / 1000)) throw new AppSignal('BUSY_DATA_WRITE');
  const inventory = await env.DB.prepare('SELECT COUNT(*) AS total FROM nodes').first<{ total: number }>();
  if (!inventory || inventory.total > MAX_NODES) throw new PublicError('节点库存超过迁移上限，请先处理异常数据');

  const groups = new Map<string, IdentityRow[]>();
  const identities: IdentityRow[] = [];
  let cursor = '';
  for (;;) {
    const rows = (await env.DB.prepare('SELECT id,detail,source,created,name,node_group,country FROM nodes WHERE id>? ORDER BY id LIMIT ?')
      .bind(cursor, PAGE_SIZE).all<Record<string, unknown>>()).results;
    if (!rows.length) break;
    if (identities.length + rows.length > MAX_NODES) throw new PublicError('节点库存超过迁移上限，请先处理异常数据');
    for (let offset = 0; offset < rows.length; offset += HASH_CONCURRENCY) {
      const hashed = await Promise.all(rows.slice(offset, offset + HASH_CONCURRENCY).map(async row => {
        const nodeId = str(row.id);
        if (!/^[\w-]{1,128}$/.test(nodeId)) throw new PublicError('节点标识无效，已取消指纹迁移');
        let detail: Record<string, any>;
        try { detail = JSON.parse(str(row.detail)); } catch { throw new PublicError('节点配置损坏，已取消指纹迁移'); }
        return { id: nodeId, fingerprint: await fingerprint(detail), source: str(row.source), created: str(row.created),
          name: str(row.name), node_group: str(row.node_group), country: str(row.country) };
      }));
      for (const row of hashed) {
        identities.push(row);
        const group = groups.get(row.fingerprint) || [];
        group.push(row);
        groups.set(row.fingerprint, group);
      }
    }
    cursor = str(rows[rows.length - 1].id);
  }
  if (identities.length !== inventory.total) throw new PublicError('节点标识无效或库存已变化，已取消指纹迁移');

  const plans: Array<{ keeper: string; ids: string[] }> = [];
  const mapping: Record<string, string> = Object.create(null);
  const survivors: Array<{ id: string; fingerprint: string }> = [];
  const mergeLog: Record<string, unknown>[] = [];
  for (const [fp, members] of groups) {
    // Retaining manual ownership prevents a later subscription withdrawal from
    // deleting a node that the administrator originally imported separately.
    members.sort((a, b) => Number(a.source.startsWith('sub:')) - Number(b.source.startsWith('sub:')) ||
      a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    const keeper = members[0];
    survivors.push({ id: keeper.id, fingerprint: fp });
    if (members.length < 2) continue;
    plans.push({ keeper: keeper.id, ids: members.map(member => member.id) });
    // Save only differing display/ownership metadata, never another copy of the
    // detail. Reuse paged metadata so many duplicate groups add no DB queries.
    for (const member of members.slice(1)) {
      mapping[member.id] = keeper.id;
      const differences = Object.fromEntries((['name', 'node_group', 'country', 'source', 'created'] as const)
        .filter(key => member[key] !== keeper[key]).map(key => [key, member[key]]));
      mergeLog.push({ from: member.id, to: keeper.id, ...differences });
    }
  }

  const tempPrefix = `identity-v${FINGERPRINT_VERSION}-${id()}-`;
  if (await env.DB.prepare('SELECT 1 AS present FROM nodes WHERE fingerprint LIKE ? LIMIT 1').bind(tempPrefix + '%').first()) {
    throw new PublicError('节点临时标识冲突，请重试迁移');
  }
  const guardKey = '_fingerprint_migration_guard';
  const statements: D1PreparedStatement[] = [
    // A lost/expired lease produces NOT NULL failure inside the transaction.
    // That fences a long-running planner even if another isolate acquired it.
    env.DB.prepare(`INSERT INTO settings(key,value) VALUES(?,CASE WHEN EXISTS(
      SELECT 1 FROM leases WHERE name='data-write' AND token=? AND expires>=unixepoch()
    ) THEN ? ELSE NULL END) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .bind(guardKey, lease.token, JSON.stringify(lease.token)),
    env.DB.prepare("UPDATE health_jobs SET state='cancelled',lease_token=NULL,lease_until=0,updated_at=unixepoch() WHERE state='running'"),
    env.DB.prepare('UPDATE nodes SET fingerprint=? || id').bind(tempPrefix),
  ];

  for (const batch of jsonBatches(plans)) {
    const memberWhere = `member.id IN (SELECT value FROM json_each((SELECT ids FROM planned WHERE keeper=nodes.id)))`;
    // Zone-less legacy times use Shanghai independently of the execution host.
    const observationOrder = (column: string) => {
      const normalized = `replace(replace(replace(${column},' ','T'),'t','T'),'z','Z')`;
      return `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',CASE
        WHEN ${column} GLOB '*[Zz]' OR ${column} GLOB '*[+-][0-9][0-9]:[0-9][0-9]'
        THEN ${normalized} ELSE ${normalized} || '+08:00' END,'+0 seconds'),${column},'')`;
    };
    const latest = (column: string, order: string) => `(SELECT member.${column} FROM nodes AS member WHERE ${memberWhere}
      ORDER BY ${observationOrder('member.' + order)} DESC,member.id LIMIT 1)`;
    statements.push(env.DB.prepare(`WITH planned AS (
      SELECT json_extract(value,'$.keeper') AS keeper,json_extract(value,'$.ids') AS ids FROM json_each(?)
    ) UPDATE nodes SET
      pinned=(SELECT MAX(member.pinned) FROM nodes AS member WHERE ${memberWhere}),
      disabled=(SELECT MAX(member.disabled) FROM nodes AS member WHERE ${memberWhere}),
      history=(SELECT json_group_array(json(record)) FROM (
        SELECT record FROM (
          SELECT DISTINCT entry.value AS record FROM nodes AS member,json_each(member.history) AS entry
          WHERE ${memberWhere} ORDER BY ${observationOrder("json_extract(record,'$.t')")} DESC,record DESC LIMIT 40
        ) ORDER BY ${observationOrder("json_extract(record,'$.t')")},record
      )),
      status=${latest('status', 'last_check')},latency_ms=${latest('latency_ms', 'last_check')},
      fail_reason=${latest('fail_reason', 'last_check')},last_check=${latest('last_check', 'last_check')},
      fail_streak=${latest('fail_streak', 'last_check')},
      clash_delay_ms=${latest('clash_delay_ms', 'clash_delay_at')},clash_delay_at=${latest('clash_delay_at', 'clash_delay_at')}
    WHERE id IN (SELECT keeper FROM planned)`).bind(batch));
  }

  if (plans.length) {
    const remapping = JSON.stringify(mapping);
    // IDs are validated above, so a JSON-quoted label safely addresses any ID.
    const mapped = (column: string) => `json_extract(?, '$.' || json_quote(${column}))`;
    statements.push(env.DB.prepare(`UPDATE subscriptions SET node_ids=(SELECT json_group_array(target) FROM (
      SELECT COALESCE(${mapped('entry.value')},entry.value) AS target,MIN(CAST(entry.key AS INTEGER)) AS position
      FROM json_each(subscriptions.node_ids) AS entry GROUP BY target ORDER BY position
    ))`).bind(remapping));
    statements.push(env.DB.prepare(`INSERT INTO health_items(job_id,node_id,done)
      SELECT job_id,${mapped('node_id')} AS target,MAX(done) FROM health_items
      WHERE ${mapped('node_id')} IS NOT NULL GROUP BY job_id,target
      ON CONFLICT(job_id,node_id) DO UPDATE SET done=MAX(health_items.done,excluded.done)`).bind(remapping, remapping));
    for (const batch of jsonBatches(Object.keys(mapping))) {
      statements.push(env.DB.prepare('DELETE FROM health_items WHERE node_id IN (SELECT value FROM json_each(?))').bind(batch));
      statements.push(env.DB.prepare('DELETE FROM nodes WHERE id IN (SELECT value FROM json_each(?))').bind(batch));
    }
  }
  for (const batch of jsonBatches(survivors)) {
    statements.push(env.DB.prepare(`WITH identities AS (
      SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.fingerprint') AS fingerprint FROM json_each(?)
    ) UPDATE nodes SET fingerprint=(SELECT fingerprint FROM identities WHERE identities.id=nodes.id)
    WHERE id IN (SELECT id FROM identities)`).bind(batch));
  }
  statements.push(env.DB.prepare("UPDATE nodes SET status='unknown' WHERE status='checking'"));
  const logParts = jsonBatches(mergeLog, 100, 200000);
  for (let index = 0; index < logParts.length; index++) {
    statements.push(env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(`fingerprint_migration_v${FINGERPRINT_VERSION}_merges:${index}`, logParts[index]));
  }
  const result = { migrated: true, version: FINGERPRINT_VERSION, updated: identities.length, merged: Object.keys(mapping).length };
  statements.push(env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(`fingerprint_migration_v${FINGERPRINT_VERSION}`, JSON.stringify({ ...result, log_parts: logParts.length,
      policy: 'manual-owner; pinned-or; disabled-or; latest-health; latest-40-history' })));
  statements.push(env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(VERSION_KEY, JSON.stringify(FINGERPRINT_VERSION)));
  statements.push(env.DB.prepare('DELETE FROM settings WHERE key=?').bind(guardKey));
  await env.DB.batch(statements);
  return result;
}

export async function ensureIdentity(env: Env): Promise<IdentityMigration> {
  if (await currentVersion(env) === FINGERPRINT_VERSION) return unchanged();
  const token = await acquireLease(env, 'data-write', 180);
  if (!token) throw new AppSignal('BUSY_DATA_WRITE');
  try { return await migrateIdentity(env); }
  finally { await releaseLease(env, 'data-write', token); }
}
