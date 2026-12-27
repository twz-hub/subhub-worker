import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { BACKUP_MAX_BODY, parseBackup, serializeBackup } from '../src/backup-format.ts';
import { changeBackupProtection, deleteBackupIfUnprotected } from '../src/backup-protection.ts';
import { inspectRecoveryPoints, normalizeBackupForRestore, parseRecoveryPointPageRequest, previewBackupRestore,
  previewStoredBackupRestore, restoreBackup, backupRestoreTargetFingerprint, restoreStoredBackup, saveAutoBackup } from '../src/backups.ts';
import { MAX_BODY } from '../src/fetch.ts';
import { FINGERPRINT_VERSION, fingerprint } from '../src/parser.ts';
import { backupPayload, nodeInsertStatements, syncSubscription } from '../src/store.ts';
import type { Env, NodeRecord } from '../src/types.ts';
import { syntheticEgress } from './helpers/synthetic-egress.ts';

type Row = Record<string, any>;
const legacySchema = ['0001_initial.sql', '0004_subscription_content_hash.sql', '0005_backup_integrity.sql', '0006_backup_chunk_integrity.sql']
  .map(name => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8')).join('\n');
const protectionSchema = ['0012_backup_retention_protections.sql', '0014_backup_recovery_point_page_index.sql']
  .map(name => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8')).join('\n');

class MemoryStatement {
  values: any[] = [];
  constructor(readonly db: MemoryD1, readonly sql: string) {}
  bind(...values: any[]) { this.values = values; return this; }
  execute() {
    const statement = this.db.connection.prepare(this.sql);
    if (/^\s*SELECT\b/i.test(this.sql)) {
      this.db.reads++;
      return { results: statement.all(...this.values).map(row => ({ ...row })), success: true, meta: { changes: 0 } };
    }
    this.db.writes++;
    const result = statement.run(...this.values);
    return { results: [], success: true, meta: { changes: Number(result.changes) } };
  }
  async all() { return this.execute(); }
  async first() { return this.execute().results[0] || null; }
  async run() { return this.execute(); }
}

// A fresh SQLite :memory: database runs the actual migration and transactional SQL.
// No Wrangler state, original app data, secrets or external services are opened.
class MemoryD1 {
  readonly connection = new DatabaseSync(':memory:');
  reads = 0;
  writes = 0;
  constructor(withProtections = true) { this.connection.exec(legacySchema + (withProtections ? '\n' + protectionSchema : '')); }
  prepare(sql: string) { return new MemoryStatement(this, sql); }
  async batch(statements: MemoryStatement[]) {
    this.connection.exec('BEGIN');
    try {
      const result = statements.map(statement => statement.execute());
      this.connection.exec('COMMIT');
      return result;
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }
  rows(sql: string, ...values: any[]): Row[] {
    return this.connection.prepare(sql).all(...values).map(row => ({ ...row }));
  }
}

function fixture(t: TestContext, withProtections = true) {
  const db = new MemoryD1(withProtections);
  t.after(() => db.connection.close());
  return { db, env: { DB: db } as unknown as Env };
}

async function readStoredBody(db: MemoryD1, name: string) {
  return db.rows('SELECT body FROM backup_chunks WHERE name=? ORDER BY part', name).map(row => row.body).join('');
}

function node(index: number, source = 'text', extraDetail: Row = {}): NodeRecord {
  const detail = { type: 'ss', server: `node-${index}.example.com`, port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-password', ...extraDetail };
  return {
    id: `node-${index}`, name: `节点 ${index} 🌏`, detail, type: detail.type,
    server: detail.server, port: detail.port, fingerprint: `old-fingerprint-${index}`,
    country: 'OTHER', status: 'dead', latency_ms: null, fail_reason: 'timeout',
    last_check: '2026-11-18T01:01:01.000Z',
    history: Array.from({ length: 40 }, () => ({ t: '2026-11-18T01:01:01.000Z', ok: 0, ms: null, reason: 'timeout' })),
    fail_streak: 40, disabled: false, pinned: false, node_group: '', clash_delay_ms: null,
    clash_delay_at: null, source, created: '2026-11-18 01:01:01',
  };
}

function payload(nodes: NodeRecord[], subs: Row[] = []) {
  return { version: 3, nodes, tokens: [], subs, settings: {} };
}

function mockReplacementFeed(t: TestContext, url: string) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.origin === 'https://cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: target.searchParams.get('type') === 'A'
        ? [{ type: 1, data: '93.184.216.34' }] : [] });
    }
    assert.equal(target.href, url, 'all requests must stay within the synthetic feed');
    return Response.json({ proxies: [{ name: 'Replacement', ...node(1).detail }] });
  });
}

test('all backup entry points support 5,000 normal nodes with 40 history results', async t => {
  const original = fixture(t);
  const restored = fixture(t);
  const nodes = Array.from({ length: 5000 }, (_, i) => node(i));
  await original.env.DB.batch(nodeInsertStatements(original.env, nodes));

  const download = serializeBackup(await backupPayload(original.env));
  const bytes = Buffer.byteLength(download);
  t.diagnostic(`5,000 nodes × 40 history: ${bytes} UTF-8 bytes; backup limit ${BACKUP_MAX_BODY}`);
  assert.ok(bytes > MAX_BODY, 'the regression fixture must exceed the ordinary 8 MiB request cap');
  assert.ok(bytes < BACKUP_MAX_BODY);
  assert.equal(download, JSON.stringify(JSON.parse(download)), 'downloads must already use compact JSON');

  // This is the same parse/reserialize round trip used by the restore UI.
  const posted = JSON.stringify(JSON.parse(download));
  const result = await restoreBackup(restored.env, parseBackup(posted));
  assert.equal(result.restored_nodes, 5000);
  assert.deepEqual(result.restored_node_subscription_coverage, {
    unreferenced: 5000, one_subscription: 0, multiple_subscriptions: 0, max_subscriptions_per_node: 0,
  });
  assert.equal(result.skipped_bad, 0);
  assert.equal(restored.db.rows('SELECT COUNT(*) AS count FROM nodes')[0].count, 5000);
  assert.equal(JSON.parse(restored.db.rows("SELECT history FROM nodes WHERE id='node-4999'")[0].history).length, 40);
  assert.equal(restored.db.rows("SELECT value FROM settings WHERE key='fingerprint_version'")[0].value, String(FINGERPRINT_VERSION));

  const originalBatch = original.db.batch.bind(original.db);
  original.db.batch = async statements => {
    assert.ok(statements.length <= 100, `D1 batch statement limit exceeded: ${statements.length}`);
    return originalBatch(statements);
  };
  await saveAutoBackup(original.env);
  const metadata = original.db.rows('SELECT name,size FROM backups')[0];
  const chunks = original.db.rows('SELECT body FROM backup_chunks WHERE name=? ORDER BY part', metadata.name);
  const automatic = chunks.map(chunk => chunk.body).join('');
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.body.length <= 100000 && !/[\uD800-\uDBFF]$/.test(chunk.body)));
  assert.equal(metadata.size, Buffer.byteLength(automatic));
  assert.ok(metadata.size > MAX_BODY && metadata.size < BACKUP_MAX_BODY);
  assert.equal(JSON.parse(automatic).nodes.length, 5000);
  assert.equal(serializeBackup(JSON.parse(automatic)), automatic);

  const secondRestore = fixture(t);
  assert.equal((await restoreBackup(secondRestore.env, JSON.parse(automatic))).restored_nodes, 5000);
  const writes = original.db.writes;
  await saveAutoBackup(original.env);
  assert.equal(original.db.writes, writes, 'the daily backup must remain idempotent');
});

test('restore preview predicts actual repairs without exposing records or changing input', async context => {
  const { db, env } = fixture(context);
  const original = node(1);
  const input = { nodes: [original, { ...original, id: 'PRIVATE_ALIAS' }, { ...node(2), id: original.id }, null],
    tokens: [{ token: 'sk-PRIVATE_BUSINESS_TOKEN' }],
    subs: [{ id: 'PRIVATE_SOURCE', url: 'https://provider.example/PRIVATE_FEED', node_ids: ['PRIVATE_ALIAS', original.id] },
      { id: 'PRIVATE_LOST', url: 'https://provider.example/lost', node_ids: ['PRIVATE_MISSING'] }],
    settings: { clash_api_url: 'http://localhost/PRIVATE_URL', clash_api_secret: 'PRIVATE_SECRET' } };
  const before = structuredClone(input);
  const preview = await previewBackupRestore(input);
  assert.deepEqual(input, before);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.mutationsPerformed, false);
  assert.deepEqual(preview.sections, { nodes: 'replace', tokens: 'replace', subs: 'replace', settings: 'replace' });
  assert.deepEqual(preview.reviewReasons, ['INVALID_NODES_SKIPPED', 'NODE_ID_CONFLICTS_SKIPPED', 'DUPLICATE_NODES_MERGED',
    'MISSING_NODE_REFERENCES', 'SUBSCRIPTIONS_LOSE_ALL_NODES', 'DUPLICATE_REFERENCES_REMOVED', 'CLASH_API_CLEARED']);
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|node-1|synthetic-password|provider\.example|localhost/);
  assert.equal(db.reads + db.writes, 0);
  assert.deepEqual(preview.impact, await restoreBackup(env, input));
});

test('restore preview distinguishes explicit clears from uninspected target records', async () => {
  const omitted = await previewBackupRestore({ nodes: [], settings: null });
  assert.deepEqual(omitted.sections, { nodes: 'clear', tokens: 'preserve', subs: 'preserve', settings: 'defaults' });
  assert.deepEqual(omitted.reviewReasons, ['NODES_CLEARED', 'TARGET_SUBSCRIPTIONS_UNCHECKED', 'SETTINGS_RESET_TO_DEFAULTS']);
  assert.equal(omitted.impact.subscription_node_references, null);
  assert.equal(omitted.impact.subscription_reference_coverage, null);
  assert.equal(omitted.impact.restored_node_subscription_coverage, null);
  assert.deepEqual(omitted.impact.restored_node_observation_coverage, {
    total: 0, status_counts: { alive: 0, dead: 0, unknown: 0 }, with_last_check: 0, without_last_check: 0,
    with_history: 0, without_history: 0, retained_history_entries: 0,
  });
  const cleared = await previewBackupRestore(payload([]));
  assert.deepEqual(cleared.sections, { nodes: 'clear', tokens: 'clear', subs: 'clear', settings: 'defaults' });
  assert.deepEqual(cleared.reviewReasons, ['NODES_CLEARED', 'TOKENS_CLEARED', 'SUBSCRIPTIONS_CLEARED', 'SETTINGS_RESET_TO_DEFAULTS']);
  assert.equal(cleared.impact.subscription_reference_coverage?.total, 0);
});

test('restore preview summarizes retained node health evidence without reading or mutating D1', async context => {
  const { db, env } = fixture(context);
  const alive: NodeRecord = { ...node(1), status: 'alive', history: [
    { t: '2026-11-18T01:01:01.000Z', ok: 1, ms: 21, reason: '' },
    { t: '2026-11-18T01:01:02.000Z', ok: 0, ms: null, reason: 'udp_unsupported' },
  ] };
  const deadWithoutEvidence = { ...node(2), status: 'dead' as const, last_check: null, history: [] };
  const unknownWithOnlySkippedEvidence: NodeRecord = { ...node(3), status: 'checking', last_check: 'not-a-date',
    history: [{ t: '2026-11-18T01:01:03.000Z', ok: 0, ms: null, reason: 'platform_restricted' }] };
  const input = payload([alive, deadWithoutEvidence, unknownWithOnlySkippedEvidence]);
  const preview = await previewBackupRestore(input);
  const coverage = preview.impact.restored_node_observation_coverage;
  assert.deepEqual(coverage, {
    total: 3, status_counts: { alive: 1, dead: 1, unknown: 1 }, with_last_check: 2, without_last_check: 1,
    with_history: 1, without_history: 2, retained_history_entries: 1,
  });
  assert.equal(Object.values(coverage.status_counts).reduce((sum, count) => sum + count, 0), coverage.total);
  assert.equal(db.reads, 0);
  assert.equal(db.writes, 0);
  assert.deepEqual((await restoreBackup(env, input)).restored_node_observation_coverage, coverage);
});

test('stored preview reads verified source and target snapshots and flags legacy integrity', async context => {
  const { db, env } = fixture(context);
  assert.equal(await previewStoredBackupRestore(env, 'subhub-missing.json'), null);
  await saveAutoBackup(env);
  const { name } = db.rows('SELECT name FROM backups')[0];
  const { reads, writes } = db;
  const preview = await previewStoredBackupRestore(env, name);
  assert.equal(db.reads - reads, 7);
  assert.equal(preview?.integrity, 'sha256');
  assert.match(preview?.contentSha256 || '', /^[a-f0-9]{64}$/);
  assert.equal(preview?.reviewReasons.includes('LEGACY_SIZE_ONLY'), false);
  assert.equal(Object.hasOwn(preview!, 'body'), false);
  assert.equal(Object.hasOwn(preview!, 'payload'), false);
  db.connection.prepare('UPDATE backups SET sha256=?').run('a'.repeat(64));
  await assert.rejects(previewStoredBackupRestore(env, name), /备份完整性/);
  db.connection.exec('UPDATE backups SET sha256=NULL');
  const legacy = await previewStoredBackupRestore(env, name);
  assert.equal(legacy?.integrity, 'legacy-size');
  assert.ok(legacy?.reviewReasons.includes('LEGACY_SIZE_ONLY'));
  db.connection.exec('DELETE FROM backup_chunks');
  await assert.rejects(previewStoredBackupRestore(env, name), /备份完整性/);
  assert.equal(db.writes, writes);
});

test('automatic backup stores per-chunk hashes and recovery-point inspection identifies completeness', async context => {
  const { env, db } = fixture(context);
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-14T16:30:00Z') });
  await saveAutoBackup(env);
  const backupDay = JSON.parse(db.rows("SELECT value FROM settings WHERE key='last_backup_date'")[0].value);
  assert.equal(backupDay, '2026-12-15', 'the settings audit and the backup use the same Shanghai calendar day');
  const { name } = db.rows('SELECT name FROM backups')[0];
  assert.equal(name, 'subhub-auto-' + backupDay.replace(/-/g, '') + '.json');
  const chunks = db.rows('SELECT part,body,sha256 FROM backup_chunks WHERE name=? ORDER BY part', name);
  assert.ok(chunks.length > 0);
  assert.ok(chunks.every(chunk => chunk.sha256 === createHash('sha256').update(chunk.body).digest('hex')));
  const inspection = await inspectRecoveryPoints(env);
  assert.equal(inspection.points.length, 1);
  assert.equal(inspection.points[0].state, 'review');
  assert.equal(inspection.points[0].chunkIntegrity, 'sha256');
  db.connection.prepare('UPDATE backup_chunks SET body=? WHERE part=0').run('malformed');
  const damaged = (await inspectRecoveryPoints(env)).points[0];
  assert.equal(damaged.state, 'damaged');
  assert.deepEqual(damaged.failure, { code: 'BACKUP_CHUNK_DIGEST_MISMATCH', part: 0 });
});

test('automatic backup and deletion remain available before protection migration 0012', async context => {
  const { env, db } = fixture(context, false);
  const refreshed = await saveAutoBackup(env);
  assert.equal(refreshed.changed, true);
  assert.equal(db.rows('SELECT COUNT(*) AS count FROM backups')[0].count, 1);
  assert.deepEqual(await deleteBackupIfUnprotected(env.DB, refreshed.name), { deleted: true });
  assert.equal(db.rows('SELECT COUNT(*) AS count FROM backups')[0].count, 0);
});

test('recovery-point inventory pages all retained points with a stable bounded keyset cursor', async context => {
  const { env, db } = fixture(context);
  const backups: Array<{ name: string; body: string; digest: string }> = [];
  for (let index = 0; index < 16; index++) {
    const name = `subhub-page-${String(index).padStart(2, '0')}.json`;
    const body = serializeBackup({ version: 3, nodes: [], tokens: [], subs: [], settings: { revision: index } });
    const digest = createHash('sha256').update(body).digest('hex');
    const created = new Date(Date.parse('2026-12-01T00:00:00.000Z') + Math.floor(index / 2) * 60_000).toISOString();
    db.connection.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
      .run(name, Buffer.byteLength(body), created, digest);
    db.connection.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,0,?,?)').run(name, body, digest);
    backups.push({ name, body, digest });
  }
  const protectedPoint = backups[0];
  await changeBackupProtection(env.DB, { action: 'protect', confirmed: true, expectedStateRevision: 0,
    expectedRevision: 0, name: protectedPoint.name, expiresInDays: 30 }, protectedPoint.digest, Date.now());

  const first = await inspectRecoveryPoints(env);
  assert.equal(first.retained, 16);
  assert.equal(first.limit, 14);
  assert.equal(first.points.length, 14);
  assert.ok(first.nextBefore);
  assert.equal(first.points.some(point => point.name === protectedPoint.name), false);
  db.connection.prepare('DELETE FROM backups WHERE name=?').run(first.points.at(-1)!.name);
  const secondRequest = parseRecoveryPointPageRequest(new URLSearchParams(`limit=14&before=${first.nextBefore}`));
  const second = await inspectRecoveryPoints(env, secondRequest);
  assert.equal(second.points.length, 2);
  assert.equal(second.nextBefore, null);
  assert.ok(second.points.some(point => point.name === protectedPoint.name));
  const names = [...first.points, ...second.points].map(point => point.name);
  assert.deepEqual(names, backups.map(backup => backup.name).reverse());
  assert.equal(new Set(names).size, backups.length);
});

test('recovery-point page query rejects ambiguous and out-of-bound cursor parameters', () => {
  for (const query of ['limit=0', 'limit=15', 'limit=01', 'limit=1&limit=2', 'unknown=1', 'before=bad']) {
    assert.throws(() => parseRecoveryPointPageRequest(new URLSearchParams(query)), /恢复点分页参数无效|恢复点分页游标无效/);
  }
  assert.deepEqual(parseRecoveryPointPageRequest(new URLSearchParams()), { limit: 14 });
});

test('automatic retention preserves pinned bytes and versions a changed same-day snapshot', async context => {
  const { env, db } = fixture(context);
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-14T16:30:00Z') });
  const original = await saveAutoBackup(env);
  const originalMetadata = db.rows('SELECT name,sha256 FROM backups')[0];
  assert.equal(original.name, originalMetadata.name);
  await changeBackupProtection(env.DB, { action: 'protect', confirmed: true, expectedStateRevision: 0,
    expectedRevision: 0, name: originalMetadata.name, expiresInDays: 90 }, originalMetadata.sha256, Date.now());

  db.connection.prepare("INSERT INTO settings(key,value) VALUES('clash_dns','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
  const sameDay = await saveAutoBackup(env);
  assert.equal(sameDay.changed, true);
  assert.notEqual(sameDay.name, original.name);
  assert.match(sameDay.name, /^subhub-auto-20261215-[a-f0-9]{64}\.json$/);
  assert.equal(db.rows('SELECT sha256 FROM backups WHERE name=?', original.name)[0].sha256, originalMetadata.sha256);
  assert.equal((await saveAutoBackup(env)).changed, false);

  for (let day = 1; day <= 9; day++) {
    context.mock.timers.tick(86_400_000);
    db.connection.prepare("INSERT INTO settings(key,value) VALUES('retention-test',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(day));
    await saveAutoBackup(env);
  }
  assert.equal(db.rows('SELECT COUNT(*) AS count FROM backups')[0].count, 8);
  assert.equal(db.rows('SELECT COUNT(*) AS count FROM backups WHERE name=? AND sha256=?', original.name, originalMetadata.sha256)[0].count, 1);
  assert.equal(db.rows('SELECT COUNT(*) AS count FROM backup_protections WHERE name=?', original.name)[0].count, 1);
});

test('restore normalizes supported historical backup versions while preserving omitted sections', async () => {
  for (const version of [undefined, 1, 2, 3]) {
    const input = { ...(version === undefined ? {} : { version }), nodes: [] };
    const normalized = normalizeBackupForRestore(input);
    assert.equal(normalized.version, 3);
    assert.equal(Object.hasOwn(normalized, 'subs'), false);
    assert.equal(Object.hasOwn(normalized, 'tokens'), false);
    assert.deepEqual(normalizeBackupForRestore({ version: 3, nodes: [], subs: [], tokens: [] }),
      { version: 3, nodes: [], subs: [], tokens: [] });
  }
});

test('versionless and version 1-2 restores preserve legacy omitted token and subscription sections', async context => {
  for (const version of [undefined, 1, 2]) {
    const { env, db } = fixture(context);
    db.connection.prepare('INSERT INTO tokens(id,token,remark,created,hits) VALUES(?,?,?,?,?)')
      .run('keep-token', 'sk-1234567890123456', 'kept', '2026-01-01', 0);
    db.connection.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
      .run('keep-source', 'kept', 'https://source.example.invalid/feed', '[]', '2026-01-01');
    const payload = { ...(version === undefined ? {} : { version }), nodes: [] };
    await restoreBackup(env, payload);
    assert.equal(db.rows('SELECT COUNT(*) AS count FROM tokens')[0].count, 1);
    assert.equal(db.rows('SELECT COUNT(*) AS count FROM subscriptions')[0].count, 1);
  }
});

test('automatic backup refreshes the current day snapshot when business data changes', async context => {
  const { db, env } = fixture(context);
  await db.batch(nodeInsertStatements(env, [node(1)]));
  await saveAutoBackup(env);
  const [{ name }] = db.rows('SELECT name FROM backups');
  const before = JSON.parse(await readStoredBody(db, name));
  assert.equal(before.nodes[0].status, 'dead');

  db.connection.prepare("UPDATE nodes SET status='alive',fail_streak=0 WHERE id='node-1'").run();
  const writesBeforeRefresh = db.writes;
  await saveAutoBackup(env);
  assert.ok(db.writes > writesBeforeRefresh);
  const refreshed = JSON.parse(await readStoredBody(db, name));
  assert.equal(refreshed.nodes[0].status, 'alive');
  assert.equal(refreshed.nodes[0].fail_streak, 0);
  const metadata = db.rows('SELECT size,sha256 FROM backups WHERE name=?', name)[0];
  assert.equal(metadata.size, Buffer.byteLength(JSON.stringify(refreshed)));
  assert.match(metadata.sha256, /^[a-f0-9]{64}$/);

  const stableWrites = db.writes;
  await saveAutoBackup(env);
  assert.equal(db.writes, stableWrites, 'an unchanged daily snapshot remains write-free');
});

test('stored restore binds confirmation to the exact previewed snapshot', async context => {
  const { db, env } = fixture(context);
  await db.batch(nodeInsertStatements(env, [node(1)]));
  await saveAutoBackup(env);
  const [{ name }] = db.rows('SELECT name FROM backups');
  const firstPreview = await previewStoredBackupRestore(env, name);
  assert.ok(firstPreview);
  await assert.rejects(restoreStoredBackup(env, name, { confirmed: false, expectedSha256: firstPreview.contentSha256,
    expectedTargetSha256: firstPreview.targetSha256 }), /确认无效/);

  db.connection.prepare("UPDATE nodes SET status='alive' WHERE id='node-1'").run();
  await saveAutoBackup(env);
  await assert.rejects(restoreStoredBackup(env, name, { confirmed: true, expectedSha256: firstPreview.contentSha256,
    expectedTargetSha256: firstPreview.targetSha256 }), /内容已变化/);
  assert.equal(db.rows("SELECT status FROM nodes WHERE id='node-1'")[0].status, 'alive');

  const refreshedPreview = await previewStoredBackupRestore(env, name);
  assert.ok(refreshedPreview);
  const result = await restoreStoredBackup(env, name, { confirmed: true, expectedSha256: refreshedPreview.contentSha256,
    expectedTargetSha256: refreshedPreview.targetSha256 });
  assert.equal(result.restored_nodes, 1);
  assert.equal(db.rows("SELECT status FROM nodes WHERE id='node-1'")[0].status, 'alive');
});

test('stored restore refuses a stale target snapshot even while the backup bytes remain unchanged', async context => {
  const { db, env } = fixture(context);
  await db.batch(nodeInsertStatements(env, [node(1)]));
  await saveAutoBackup(env);
  const [{ name }] = db.rows('SELECT name FROM backups');
  const preview = await previewStoredBackupRestore(env, name);
  assert.ok(preview);
  const originalBackupSha256 = preview.contentSha256;

  db.connection.prepare("UPDATE nodes SET status='alive' WHERE id='node-1'").run();
  await assert.rejects(restoreStoredBackup(env, name, { confirmed: true,
    expectedSha256: originalBackupSha256, expectedTargetSha256: preview.targetSha256 }), /目标数据已变化/);
  assert.equal(db.rows("SELECT status FROM nodes WHERE id='node-1'")[0].status, 'alive');
  assert.equal((await previewStoredBackupRestore(env, name))?.contentSha256, originalBackupSha256,
    'the stored source backup remains unchanged when target state drifts');

  const current = await previewStoredBackupRestore(env, name);
  assert.ok(current);
  await restoreStoredBackup(env, name, { confirmed: true,
    expectedSha256: current.contentSha256, expectedTargetSha256: current.targetSha256 });
  assert.equal(db.rows("SELECT status FROM nodes WHERE id='node-1'")[0].status, 'dead');
});

test('restore target fingerprint is stable and covers every replaced business section and active jobs', async context => {
  const { db, env } = fixture(context);
  await db.batch(nodeInsertStatements(env, [node(1)]));
  const initial = await backupRestoreTargetFingerprint(env);
  assert.equal(await backupRestoreTargetFingerprint(env), initial, 'export timestamps do not change the target fingerprint');

  db.connection.prepare("UPDATE nodes SET status='alive' WHERE id='node-1'").run();
  const afterNode = await backupRestoreTargetFingerprint(env);
  assert.notEqual(afterNode, initial);
  db.connection.prepare('INSERT INTO tokens(id,token,remark,created,hits) VALUES(?,?,?,?,?)')
    .run('token-1', 'sk-synthetic-token-12345678', 'token', '2026-12-18', 0);
  const afterToken = await backupRestoreTargetFingerprint(env);
  assert.notEqual(afterToken, afterNode);
  db.connection.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('sub-1', 'sub', 'https://source.example.invalid/feed', '[]', '2026-12-18');
  const afterSubscription = await backupRestoreTargetFingerprint(env);
  assert.notEqual(afterSubscription, afterToken);
  db.connection.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('check_interval_min', '15');
  const afterSettings = await backupRestoreTargetFingerprint(env);
  assert.notEqual(afterSettings, afterSubscription);
  db.connection.prepare(`INSERT INTO health_jobs(id,state,reason,created,updated_at,total,lease_token,lease_until)
    VALUES(?,?,?,?,?,?,?,?)`).run('job-1', 'running', 'manual', '2026-12-18', 100, 1, 'lease-secret', 200);
  const afterActiveJob = await backupRestoreTargetFingerprint(env);
  assert.notEqual(afterActiveJob, afterSettings);
  assert.doesNotMatch(afterActiveJob, /lease-secret|source\.example|sk-synthetic/);
});

test('restore final statements share the business transaction and roll back as one unit', async context => {
  const { db, env } = fixture(context);
  await restoreBackup(env, payload([node(1)]));
  const before = db.rows('SELECT id,name,status FROM nodes ORDER BY id');
  await assert.rejects(restoreBackup(env, payload([node(2)]), [
    env.DB.prepare('UPDATE missing_restore_table SET id=?').bind('forced_failure'),
  ]), /no such table: missing_restore_table/);
  assert.deepEqual(db.rows('SELECT id,name,status FROM nodes ORDER BY id'), before);
});

test('restore only clears coordinator sync state after the D1 transaction commits', async context => {
  const { db, env } = fixture(context), events: string[] = [];
  const snapshot = () => db.rows('SELECT id FROM nodes ORDER BY id').map(row => row.id).join(',');
  env.CLOUD = {
    cancelStagedSync: async () => { events.push(`cancel:${snapshot()}`); },
    resumableSyncSourceId: async () => { events.push(`read-resumable:${snapshot()}`); return 'source-1'; },
    discardResumableSyncSource: async sourceId => { events.push(`discard:${sourceId}:${snapshot()}`); return true; },
  } as unknown as Env['CLOUD'];
  await restoreBackup(env, payload([node(1)]));
  events.length = 0;

  await assert.rejects(restoreBackup(env, payload([node(2)]), [
    env.DB.prepare('UPDATE missing_restore_table SET id=?').bind('forced_failure'),
  ]));
  assert.deepEqual(db.rows('SELECT id FROM nodes ORDER BY id'), [{ id: 'node-1' }]);
  assert.deepEqual(events, []);

  await restoreBackup(env, payload([node(3)]));
  assert.deepEqual(events, ['cancel:node-3', 'read-resumable:node-3', 'discard:source-1:node-3']);
});

test('restore reports post-commit callback and sync cleanup failures without skipping later cleanup', async context => {
  const { db, env } = fixture(context), events: string[] = [];
  env.CLOUD = {
    cancelStagedSync: async () => { events.push('cancel'); throw new Error('test-stage-secret'); },
    resumableSyncSourceId: async () => { events.push('read-resumable'); return 'source-1'; },
    discardResumableSyncSource: async () => { events.push('discard'); throw new Error('test-resume-secret'); },
  } as unknown as Env['CLOUD'];

  const result = await restoreBackup(env, payload([node(7)]), [], () => {
    events.push('permissions');
    throw new Error('test-permission-secret');
  });

  assert.deepEqual(db.rows('SELECT id FROM nodes ORDER BY id'), [{ id: 'node-7' }]);
  assert.deepEqual(events, ['permissions', 'cancel', 'read-resumable', 'discard']);
  assert.deepEqual(result.warnings, [
    '恢复已提交，但令牌权限缓存未能刷新；请检查访问权限。',
    '恢复已提交，但分片同步状态未能清理；请检查同步任务。',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /test-(?:stage|resume|permission)-secret/);
});

test('preview rejects the same invalid business payloads as restore', async context => {
  const { env, db } = fixture(context);
  for (const input of [{ nodes: [null] }, { nodes: [], version: 4 }, { nodes: [], tokens: [{ token: 'PRIVATE' }] },
    { nodes: [], subs: Array(2).fill({ url: 'https://provider.example/PRIVATE' }) },
    { nodes: [], settings: { check_interval_min: 'PRIVATE' } }]) {
    const expected = await restoreBackup(env, input).then(() => assert.fail('restore accepted invalid data'), error => error.message);
    assert.doesNotMatch(expected, /PRIVATE/);
    await assert.rejects(previewBackupRestore(input), { message: expected });
  }
  assert.equal(db.writes, 0);
});

test('restore reports subscription-reference reconciliation as aggregate-only counts', async t => {
  const { db, env } = fixture(t);
  const original = node(1), equivalent = { ...original, id: 'equivalent-node' };
  const result = await restoreBackup(env, payload([original, equivalent], [
    { id: 'provider', url: 'https://subscriptions.example.com/feed', node_ids: [original.id, equivalent.id, original.id, 'missing-node'] },
  ]));
  assert.equal(result.restored_nodes, 1);
  assert.equal(result.merged_duplicate_nodes, 1);
  assert.deepEqual(result.subscription_node_references, {
    total: 4, restored: 1, missing_nodes: 1, duplicates_removed: 2,
  });
  assert.deepEqual(result.subscription_reference_coverage, {
    total: 1, empty_input: 0, fully_resolved: 0, partially_missing: 1, all_missing: 0,
  });
  assert.equal(result.subscription_node_references.total,
    result.subscription_node_references.restored + result.subscription_node_references.missing_nodes +
    result.subscription_node_references.duplicates_removed);
  assert.deepEqual(JSON.parse(db.rows('SELECT node_ids FROM subscriptions')[0].node_ids), [equivalent.id]);
  assert.doesNotMatch(JSON.stringify(result), /missing-node|equivalent-node|subscriptions\.example/);
});

test('restore preserves informative country and group when equivalent records collapse', async t => {
  const { db, env } = fixture(t);
  const preferred = { ...node(1, 'manual'), id: 'manual-node' };
  const annotated = { ...node(1, 'subscription'), id: 'subscription-node', country: 'JP', node_group: 'Premium' };
  const result = await restoreBackup(env, payload([preferred, annotated]));
  assert.equal(result.restored_nodes, 1);
  assert.equal(result.merged_duplicate_nodes, 1);
  const restored = db.rows('SELECT id,country,node_group FROM nodes')[0];
  assert.equal(restored.id, 'manual-node');
  assert.equal(restored.country, 'JP');
  assert.equal(restored.node_group, 'Premium');
  const explicit = { ...preferred, country: 'US', node_group: 'Manual' };
  await restoreBackup(env, payload([explicit, annotated]));
  const retained = db.rows('SELECT country,node_group FROM nodes')[0];
  assert.equal(retained.country, 'US');
  assert.equal(retained.node_group, 'Manual');
});

test('restore diagnoses more than 5,000 references retained from a subscription omitted by the backup', async t => {
  const { db, env } = fixture(t);
  const references = ['node-7', ...Array.from({ length: 5000 }, (_, index) => `stale-${index}`)];
  db.connection.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created,last_sync,traffic,traffic_updated) VALUES(?,?,?,?,?,?,?,?)')
    .run('current', 'Current', 'https://subscriptions.example.com/current', JSON.stringify(references), '', null, '{}', null);
  const result = await restoreBackup(env, { version: 3, nodes: [node(7)], tokens: [], settings: {} });
  assert.deepEqual(result.subscription_reference_coverage, {
    total: 1, empty_input: 0, fully_resolved: 0, partially_missing: 1, all_missing: 0,
  });
  assert.deepEqual(result.subscription_node_references, {
    total: 5001, restored: 1, missing_nodes: 5000, duplicates_removed: 0,
  });
  assert.deepEqual(result.restored_node_subscription_coverage, {
    unreferenced: 0, one_subscription: 1, multiple_subscriptions: 0, max_subscriptions_per_node: 1,
  });
  assert.equal(result.subscription_node_references.total,
    result.subscription_node_references.restored + result.subscription_node_references.missing_nodes +
    result.subscription_node_references.duplicates_removed);
  assert.deepEqual(JSON.parse(db.rows('SELECT node_ids FROM subscriptions')[0].node_ids), ['node-7']);
  assert.doesNotMatch(JSON.stringify(result), /stale-|Current|subscriptions\.example/);
});

test('restore classifies per-subscription reference coverage without exposing identities', async t => {
  const { db, env } = fixture(t);
  const result = await restoreBackup(env, payload([node(1)], [
    { id: 'provider-a', url: 'https://subscriptions.example.com/a', node_ids: ['node-1', 'node-1'] },
    { id: 'provider-b', url: 'https://subscriptions.example.com/b', node_ids: ['node-1', 'missing-1'] },
    { id: 'provider-c', url: 'https://subscriptions.example.com/c', node_ids: ['missing-2', 'missing-2'] },
    { id: 'provider-d', url: 'https://subscriptions.example.com/d', node_ids: [] },
    { id: 'provider-e', url: 'https://subscriptions.example.com/e', node_ids: null },
    { id: 'provider-f', url: 'https://subscriptions.example.com/f' },
  ]));
  assert.deepEqual(result.subscription_reference_coverage, {
    total: 6, empty_input: 3, fully_resolved: 1, partially_missing: 1, all_missing: 1,
  });
  const { total, ...categories } = result.subscription_reference_coverage;
  assert.equal(Object.values(categories).reduce((sum, count) => sum + count, 0), total);
  assert.doesNotMatch(JSON.stringify(result), /provider-|node-1|missing-|subscriptions\.example/);
  assert.deepEqual(db.rows('SELECT node_ids FROM subscriptions ORDER BY id').map(row => JSON.parse(row.node_ids)),
    [['node-1'], ['node-1'], [], [], [], []]);
  const cleared = await restoreBackup(env, payload([node(1)]));
  assert.deepEqual(cleared.subscription_reference_coverage, {
    total: 0, empty_input: 0, fully_resolved: 0, partially_missing: 0, all_missing: 0,
  });
});

test('restore counts distinct subscriptions per surviving node after link repair', async t => {
  const { db, env } = fixture(t);
  const equivalent = { ...node(1), id: 'node-alias' };
  const result = await restoreBackup(env, payload([node(1), equivalent, node(2), node(3)], [
    { id: 'provider-a', url: 'https://subscriptions.example.com/a', node_ids: ['node-1', 'node-alias', 'node-2', 'node-2'] },
    { id: 'provider-b', url: 'https://subscriptions.example.com/b', node_ids: ['node-alias', 'missing'] },
    { id: 'provider-c', url: 'https://subscriptions.example.com/c', node_ids: ['node-1'] },
  ]));
  const coverage = result.restored_node_subscription_coverage;
  assert.deepEqual(coverage, {
    unreferenced: 1, one_subscription: 1, multiple_subscriptions: 1, max_subscriptions_per_node: 3,
  });
  assert.equal(coverage.unreferenced + coverage.one_subscription + coverage.multiple_subscriptions, result.restored_nodes);
  assert.doesNotMatch(JSON.stringify(coverage), /provider-|node-|missing|subscriptions\.example/);
  assert.deepEqual(db.rows('SELECT node_ids FROM subscriptions ORDER BY id').map(row => JSON.parse(row.node_ids)),
    [['node-1', 'node-2'], ['node-1'], ['node-1']]);
  const empty = await restoreBackup(env, payload([]));
  assert.deepEqual(empty.restored_node_subscription_coverage, {
    unreferenced: 0, one_subscription: 0, multiple_subscriptions: 0, max_subscriptions_per_node: 0,
  });
});

test('over-32 MiB backup export, restore and automatic backup fail before any mutation', async t => {
  const source = fixture(t);
  const destination = fixture(t);
  // Each individual node remains below the parser's 64 KiB detail limit.
  const nodes = Array.from({ length: 1100 }, (_, i) => node(i, 'text', { extension: 'x'.repeat(30000) }));
  await source.env.DB.batch(nodeInsertStatements(source.env, nodes));
  const oversized = await backupPayload(source.env);
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > BACKUP_MAX_BODY);
  assert.throws(() => serializeBackup(oversized), /32 MiB/);
  await assert.rejects(restoreBackup(destination.env, oversized), /32 MiB/);
  assert.equal(destination.db.reads, 0);
  assert.equal(destination.db.writes, 0);

  const writes = source.db.writes;
  await assert.rejects(saveAutoBackup(source.env), /32 MiB/);
  assert.equal(source.db.writes, writes);
  assert.equal(source.db.rows('SELECT COUNT(*) AS count FROM backups')[0].count, 0);
  assert.equal(source.db.rows('SELECT COUNT(*) AS count FROM backup_chunks')[0].count, 0);
});

test('backup limits count UTF-8 bytes rather than JavaScript characters', () => {
  const oversized = { nodes: [], settings: { clash_api_secret: '界'.repeat(Math.floor(BACKUP_MAX_BODY / 3) + 1) } };
  assert.ok(JSON.stringify(oversized).length < BACKUP_MAX_BODY);
  assert.throws(() => serializeBackup(oversized), /32 MiB/);
});

test('legacy sources are mapped to internal subscription IDs and never retain URL credentials', async t => {
  const { db, env } = fixture(t);
  const fullURL = 'https://provider.example/sub?token=DEMO_FULL_TOKEN';
  const longURL = 'https://provider.example/long?token=' + 'DEMO_LONG_TOKEN_'.repeat(15);
  const unknownURL = 'https://unknown.example/sub?token=DEMO_UNKNOWN_TOKEN';
  const nodes = [
    node(0, 'sub:' + fullURL), node(1, 'sub:' + longURL.slice(0, 120)),
    node(2, 'sub:' + unknownURL), node(3, 'sub:' + unknownURL),
    node(4, 'text'), node(5, 'sub:known-sub'), node(6, unknownURL), node(7, 'sub:unknown-id'),
  ];
  const subs = [
    { id: 'known-sub', name: 'full', url: fullURL, node_ids: ['node-0', 'node-2', 'node-4'] },
    { id: 'long-sub', name: 'long', url: longURL, node_ids: [] },
  ];
  await restoreBackup(env, payload(nodes, subs));
  const sources = Object.fromEntries(db.rows('SELECT id,source FROM nodes').map(row => [row.id, row.source]));
  assert.deepEqual(sources, {
    'node-0': 'sub:known-sub', 'node-1': 'sub:long-sub', 'node-2': 'sub:known-sub',
    'node-3': 'restore', 'node-4': 'text', 'node-5': 'sub:known-sub',
    'node-6': 'restore', 'node-7': 'restore',
  });
  assert.ok(Object.values(sources).every(source => !/DEMO_|https?:/.test(source)));
  assert.equal(db.rows("SELECT url FROM subscriptions WHERE id='known-sub'")[0].url, fullURL);
  assert.equal(db.rows("SELECT url FROM subscriptions WHERE id='long-sub'")[0].url, longURL);
});

test('known safe source labels survive restore', async t => {
  const { db, env } = fixture(t);
  const labels = ['text', 'url', 'manual', 'sample', 'restore', 'demo', 'subscription'];
  await restoreBackup(env, payload(labels.map((source, i) => node(i, source))));
  assert.deepEqual(db.rows('SELECT source FROM nodes ORDER BY id').map(row => row.source), labels);
});

test('legacy source and node references follow regenerated subscription IDs', async t => {
  const { db, env } = fixture(t);
  const url = 'https://provider.example/sub?token=DEMO_REGENERATED_TOKEN';
  await restoreBackup(env, payload([node(0, 'sub:legacy subscription')], [
    { id: 'legacy subscription', name: 'old', url, node_ids: ['node-0'] },
  ]));
  const sub = db.rows('SELECT id,node_ids FROM subscriptions')[0];
  assert.match(sub.id, /^[\w-]{1,128}$/);
  assert.equal(db.rows('SELECT source FROM nodes')[0].source, 'sub:' + sub.id);
  assert.deepEqual(JSON.parse(sub.node_ids), ['node-0']);
});

test('ambiguous truncated URL sources are cleared unless node ownership resolves them', async t => {
  const { db, env } = fixture(t);
  const prefix = 'https://provider.example/sub?shared=' + 'a'.repeat(130);
  const urlA = prefix + '&token=DEMO_A';
  const urlB = prefix + '&token=DEMO_B';
  const oldSource = 'sub:' + urlA.slice(0, 120);
  await restoreBackup(env, payload([node(0, oldSource), node(1, oldSource)], [
    { id: 'sub-a', url: urlA, node_ids: [] },
    { id: 'sub-b', url: urlB, node_ids: ['node-1'] },
  ]));
  assert.deepEqual(db.rows('SELECT id,source FROM nodes ORDER BY id'), [
    { id: 'node-0', source: 'restore' }, { id: 'node-1', source: 'sub:sub-b' },
  ]);
});

test('restore recomputes fingerprint v2, remaps duplicate IDs, and writes the current marker', async t => {
  const { db, env } = fixture(t);
  const a = node(0, 'text', { type: 'vless', uuid: 'synthetic-uuid', tls: false });
  const duplicate = { ...a, id: 'old-duplicate' };
  const secure = { ...a, id: 'secure-node', detail: { ...a.detail, tls: true } };
  const input = { ...payload([a, duplicate, secure], [
    { id: 'sub-a', url: 'https://provider.example/sub', node_ids: ['old-duplicate', 'secure-node'] },
  ]), settings: { fingerprint_version: 999 } };
  const result = await restoreBackup(env, input);
  assert.equal(result.restored_nodes, 2);
  assert.equal(result.skipped_bad, 1);
  assert.deepEqual(JSON.parse(db.rows('SELECT node_ids FROM subscriptions')[0].node_ids), ['node-0', 'secure-node']);
  const rows = db.rows('SELECT id,fingerprint FROM nodes ORDER BY id');
  assert.equal(rows[0].fingerprint, await fingerprint(a.detail));
  assert.equal(rows[1].fingerprint, await fingerprint(secure.detail));
  assert.notEqual(rows[0].fingerprint, rows[1].fingerprint);
  assert.equal(db.rows("SELECT value FROM settings WHERE key='fingerprint_version'")[0].value, String(FINGERPRINT_VERSION));
});

for (const times of [
  { label: 'Shanghai legacy and UTC', older: '2026-11-20T00:00:00Z', newer: '2026-11-20 12:00:00' },
  { label: 'different ISO offsets', older: '2026-11-20T10:00:00+08:00', newer: '2026-11-20T03:00:00Z' },
  { label: 'zone-less ISO and UTC', older: '2026-11-20T09:00:00', newer: '2026-11-20T02:00:00Z' },
  { label: 'lowercase ISO and Shanghai', older: '2026-11-20t01:00:00z', newer: '2026-11-20 12:00:00' },
]) {
  test(`equivalent backup nodes select observations and retain history chronologically across ${times.label} timestamps`, async t => {
    const { db, env } = fixture(t);
    const oldHistory = Array.from({ length: 40 }, (_, index) => ({
      t: `2026-11-19T00:00:${String(index).padStart(2, '0')}Z`, ok: 0, ms: null, reason: 'timeout',
    }));
    const earlier = { ...node(0), id: 'earlier', status: 'dead' as const, fail_streak: 9,
      last_check: times.older, clash_delay_ms: 21, clash_delay_at: times.newer,
      history: [...oldHistory.slice(0, 39), { t: times.older, ok: 0, ms: null, reason: 'timeout' }] };
    const later = { ...node(0, 'text', { network: 'tcp' }), id: 'later', status: 'alive' as const,
      latency_ms: 13, fail_reason: null, fail_streak: 0, last_check: times.newer,
      clash_delay_ms: 99, clash_delay_at: times.older,
      history: [{ t: times.newer, ok: 1, ms: 13, reason: '' }] };
    await restoreBackup(env, payload([earlier, later]));
    const [restored] = db.rows('SELECT status,latency_ms,fail_reason,fail_streak,last_check,clash_delay_ms,clash_delay_at,history FROM nodes');
    assert.equal(restored.status, 'alive');
    assert.equal(restored.latency_ms, 13);
    assert.equal(restored.fail_reason, null);
    assert.equal(restored.fail_streak, 0);
    assert.equal(restored.last_check, times.newer);
    assert.equal(restored.clash_delay_ms, 21);
    assert.equal(restored.clash_delay_at, times.newer);
    const history = JSON.parse(restored.history);
    assert.equal(history.length, 40);
    assert.equal(history.at(-2).t, times.older);
    assert.equal(history.at(-1).t, times.newer);
    assert.equal(history[0].t, oldHistory[1].t);
  });
}

test('equivalent end-of-day ISO timestamps break observation ties by node ID after normalization', async t => {
  const { db, env } = fixture(t);
  const midnight = '2026-11-20T24:00:00Z', nextDay = '2026-11-21T00:00:00Z';
  const expected = { ...node(0), id: 'a-end-day', last_check: midnight, status: 'alive' as const,
    latency_ms: 13, fail_reason: null, fail_streak: 0, clash_delay_at: midnight, clash_delay_ms: 21,
    history: [{ t: midnight, ok: 1, ms: 13, reason: '' }] };
  const equivalent = { ...node(0, 'text', { network: 'tcp' }), id: 'z-next-day', last_check: nextDay,
    status: 'dead' as const, clash_delay_at: nextDay, clash_delay_ms: 99,
    history: [{ t: nextDay, ok: 0, ms: null, reason: 'timeout' }] };
  await restoreBackup(env, payload([equivalent, expected]));
  const [restored] = db.rows('SELECT status,last_check,clash_delay_ms,clash_delay_at,history FROM nodes');
  assert.equal(restored.status, 'alive');
  assert.equal(restored.last_check, midnight);
  assert.equal(restored.clash_delay_ms, 21);
  assert.equal(restored.clash_delay_at, midnight);
  assert.deepEqual(JSON.parse(restored.history).map((entry: Row) => entry.t), [midnight, nextDay]);
});

test('maximum duplicate backup group normalizes each observation once and keeps the latest 40 results', async t => {
  const { db, env } = fixture(t);
  const entries = 5000 * 40, start = Date.parse('2026-11-18T00:00:00Z');
  const entry = (index: number) => ({ t: new Date(start + index * 1000).toISOString(), ok: 1, ms: index, reason: '' });
  const expected = Array.from({ length: 40 }, (_, index) => entry(entries - 40 + index));
  const original = node(0), nodes = Array.from({ length: 5000 }, (_, nodeIndex) => ({
    ...original, id: `equivalent-${String(nodeIndex).padStart(4, '0')}`,
    history: Array.from({ length: 40 }, (_, offset) => entry((nodeIndex * 40 + offset) * 7919 % entries)),
  }));
  let parsedTimes = 0;
  const parse = Date.parse;
  let result: Awaited<ReturnType<typeof restoreBackup>>;
  Date.parse = (value: string) => { parsedTimes++; return parse(value); };
  try { result = await restoreBackup(env, payload(nodes)); }
  finally { Date.parse = parse; }
  assert.equal(result.restored_nodes, 1);
  assert.equal(result.skipped_bad, 4999);
  assert.equal(result.merged_duplicate_nodes, 4999);
  assert.deepEqual(JSON.parse(db.rows('SELECT history FROM nodes')[0].history), expected);
  assert.ok(parsedTimes <= entries + nodes.length * 4,
    `normalization must run at most once per history entry or node observation, received ${parsedTimes}`);
});

for (const sameId of [false, true]) for (const manualFirst of [false, true]) {
  test(`equivalent legacy nodes preserve manual ownership and merged state with ${sameId ? 'shared' : 'distinct'} IDs and manual ${manualFirst ? 'first' : 'last'}`, async t => {
    const { db, env } = fixture(t);
    const history = Array.from({ length: 60 }, (_, i) => ({
      t: `2026-11-20T00:${String(i).padStart(2, '0')}:00.000Z`, ok: i % 2, ms: i, reason: '',
    }));
    const provider: NodeRecord = { ...node(0, 'sub:provider'), name: 'Provider name', country: 'JP', node_group: 'Provider group',
      pinned: true, status: 'alive', latency_ms: 12, fail_reason: null, fail_streak: 0,
      last_check: '2026-11-22T00:00:00.000Z', history: history.slice(0, 40),
      clash_delay_ms: 42, clash_delay_at: '2026-11-20T00:00:00.000Z' };
    const manual: NodeRecord = { ...node(0, 'text', { network: 'tcp' }), id: sameId ? provider.id : 'manual-node', name: 'Manual name',
      country: 'US', node_group: 'Manual group', created: '2026-11-19 01:01:01', disabled: true,
      status: 'dead', latency_ms: null, fail_reason: 'timeout', fail_streak: 7,
      last_check: '2026-11-21T00:00:00.000Z', history: history.slice(20),
      clash_delay_ms: 15, clash_delay_at: '2026-11-23T00:00:00.000Z' };
    assert.equal(await fingerprint(provider.detail), await fingerprint(manual.detail));
    const url = 'https://subscriptions.example.com/feed?token=SYNTHETIC_PROVIDER';
    const input = { ...payload(manualFirst ? [manual, provider] : [provider, manual], [
      { id: 'provider', url, node_ids: [provider.id, manual.id, provider.id] },
    ]), version: 2 };
    assert.deepEqual(await restoreBackup(env, input), { restored_nodes: 1, skipped_bad: 1, skipped_invalid_nodes: 0,
      skipped_id_conflicts: 0, skipped_invalid_node_reasons: { malformed_record: 0, missing_required_fields: 0, invalid_detail: 0 },
      skipped_id_conflict_reasons: { backup_id_reused_with_different_identity: 0 },
      merged_duplicate_nodes: 1, subscription_node_references: { total: 3, restored: 1, missing_nodes: 0, duplicates_removed: 2 },
      subscription_reference_coverage: { total: 1, empty_input: 0, fully_resolved: 1, partially_missing: 0, all_missing: 0 },
      restored_node_subscription_coverage: { unreferenced: 0, one_subscription: 1, multiple_subscriptions: 0, max_subscriptions_per_node: 1 },
      restored_node_observation_coverage: { total: 1, status_counts: { alive: 1, dead: 0, unknown: 0 },
        with_last_check: 1, without_last_check: 0, with_history: 1, without_history: 0, retained_history_entries: 40 }, warnings: [] });
    const restored = db.rows('SELECT * FROM nodes')[0];
    assert.equal(restored.id, manual.id);
    assert.equal(restored.source, 'text');
    assert.equal(restored.name, manual.name);
    assert.equal(restored.country, manual.country);
    assert.equal(restored.node_group, manual.node_group);
    assert.equal(restored.pinned, 1);
    assert.equal(restored.disabled, 1);
    assert.equal(restored.status, provider.status);
    assert.equal(restored.latency_ms, provider.latency_ms);
    assert.equal(restored.fail_reason, provider.fail_reason);
    assert.equal(restored.fail_streak, provider.fail_streak);
    assert.equal(restored.last_check, provider.last_check);
    assert.equal(restored.clash_delay_ms, manual.clash_delay_ms);
    assert.equal(restored.clash_delay_at, manual.clash_delay_at);
    assert.deepEqual(JSON.parse(restored.history), history.slice(20));
    const sub = db.rows('SELECT * FROM subscriptions')[0];
    assert.deepEqual(JSON.parse(sub.node_ids), [manual.id]);

    mockReplacementFeed(t, url);
    env.REMOTE_HTTP_ENABLED = 'true';
    env.EGRESS = syntheticEgress;
    const sync = await syncSubscription(env, sub);
    assert.equal(sync.removed, 0, 'withdrawing a provider node must not delete its manually owned equivalent');
    assert.equal(db.rows('SELECT * FROM nodes WHERE id=?', manual.id).length, 1);
    assert.equal(db.rows('SELECT disabled FROM nodes WHERE id=?', manual.id)[0].disabled, 1);
  });
}

for (const source of ['', 'https://unknown.example/sub?token=SYNTHETIC_SECRET']) for (const unknownFirst of [false, true]) {
  test(`equivalent ${source ? 'unknown' : 'empty'} source keeps independent ownership when ${unknownFirst ? 'first' : 'last'}`, async t => {
    const { db, env } = fixture(t);
    const unknown = { ...node(0, source), id: 'old-manual', created: '2026-11-17 00:00:00' };
    const provider = { ...node(0, 'sub:provider', { network: 'tcp' }), id: 'old-provider', created: '2026-11-18 00:00:00' };
    const url = 'https://subscriptions.example.com/feed';
    await restoreBackup(env, payload(unknownFirst ? [unknown, provider] : [provider, unknown], [
      { id: 'provider', url, node_ids: [provider.id] },
    ]));
    assert.deepEqual(db.rows('SELECT id,source FROM nodes'), [{ id: unknown.id, source: 'restore' }]);
    const [sub] = db.rows('SELECT * FROM subscriptions');
    assert.deepEqual(JSON.parse(sub.node_ids), [unknown.id]);
    mockReplacementFeed(t, url);
    env.REMOTE_HTTP_ENABLED = 'true';
    env.EGRESS = syntheticEgress;
    assert.equal((await syncSubscription(env, sub)).removed, 0);
    assert.equal(db.rows('SELECT 1 FROM nodes WHERE id=?', unknown.id).length, 1);
  });
}

test('regenerated legacy IDs map equivalent references without admitting a conflicting identity', async t => {
  const { db, env } = fixture(t);
  const provider = { ...node(0, 'sub:provider'), id: 'legacy provider node' };
  const manual = { ...node(0, 'text', { network: 'tcp' }), id: 'legacy manual node', pinned: true, disabled: true };
  const conflicting = { ...node(1), id: provider.id };
  const result = await restoreBackup(env, payload([provider, conflicting, manual], [
    { id: 'provider', url: 'https://provider.example/sub', node_ids: [provider.id, manual.id, 'missing node'] },
  ]));
  assert.equal(result.restored_nodes, 1);
  assert.equal(result.skipped_bad, 2);
  assert.equal(result.skipped_id_conflicts, 1);
  assert.deepEqual(result.skipped_id_conflict_reasons, { backup_id_reused_with_different_identity: 1 });
  assert.equal(result.skipped_invalid_nodes, 0);
  assert.equal(result.merged_duplicate_nodes, 1);
  const [restored] = db.rows('SELECT id,source,server,pinned,disabled FROM nodes');
  assert.match(restored.id, /^[\w-]{1,128}$/);
  assert.equal(restored.source, 'text');
  assert.equal(restored.server, manual.server);
  assert.equal(restored.pinned, 1);
  assert.equal(restored.disabled, 1);
  assert.deepEqual(JSON.parse(db.rows('SELECT node_ids FROM subscriptions')[0].node_ids), [restored.id]);
});

test('equivalent legacy subscription sources retain only internal IDs after restore', async t => {
  const { db, env } = fixture(t);
  const url = 'https://provider.example/sub?token=' + 'SYNTHETIC_SECRET_'.repeat(10);
  const older = { ...node(0, 'sub:' + url), created: '2026-11-17 00:00:00' };
  const newer = { ...node(0, 'sub:' + url.slice(0, 120), { network: 'tcp' }), id: 'equivalent-node',
    created: '2026-11-18 00:00:00', disabled: true, pinned: true };
  await restoreBackup(env, payload([newer, older], [
    { id: 'legacy provider', url, node_ids: [newer.id, older.id] },
  ]));
  const [restored] = db.rows('SELECT id,source,disabled,pinned FROM nodes');
  const [sub] = db.rows('SELECT id,node_ids FROM subscriptions');
  assert.equal(restored.id, older.id);
  assert.equal(restored.source, 'sub:' + sub.id);
  assert.doesNotMatch(restored.source, /SYNTHETIC_SECRET|https?:/);
  assert.equal(restored.disabled, 1);
  assert.equal(restored.pinned, 1);
  assert.deepEqual(JSON.parse(sub.node_ids), [older.id]);
});

for (const conflictFirst of [false, true]) {
  test(`conflicting legacy IDs cannot remap or merge distinct nodes when conflict is ${conflictFirst ? 'first' : 'last'}`, async t => {
    const { db, env } = fixture(t);
    const original = { ...node(0), id: 'shared-id' };
    const other = node(1, 'sub:provider');
    const conflicting = { ...node(1, 'text', { network: 'tcp' }), id: original.id,
      name: 'Conflicting identity', pinned: true, disabled: true, last_check: '2099-01-01T00:00:00.000Z' };
    const candidates = conflictFirst ? [original, conflicting, other] : [original, other, conflicting];
    const result = await restoreBackup(env, payload(candidates, [
      { id: 'provider', url: 'https://provider.example/sub', node_ids: [original.id, other.id] },
    ]));
    assert.equal(result.restored_nodes, 2);
    assert.equal(result.skipped_bad, 1);
    assert.equal(result.skipped_id_conflicts, 1);
    assert.deepEqual(result.skipped_id_conflict_reasons, { backup_id_reused_with_different_identity: 1 });
    assert.equal(result.skipped_invalid_nodes, 0);
    assert.equal(result.merged_duplicate_nodes, 0);
    const rows = db.rows('SELECT id,name,server,source,pinned,disabled,last_check FROM nodes ORDER BY id');
    const restoredOther = rows.find(row => row.id === other.id)!;
    assert.equal(restoredOther.name, other.name);
    assert.equal(restoredOther.server, other.server);
    assert.equal(restoredOther.source, 'sub:provider');
    assert.equal(restoredOther.pinned, 0);
    assert.equal(restoredOther.disabled, 0);
    assert.equal(restoredOther.last_check, other.last_check);
    assert.equal(rows.find(row => row.id === original.id)!.server, original.server);
    assert.deepEqual(JSON.parse(db.rows('SELECT node_ids FROM subscriptions')[0].node_ids), [original.id, other.id]);
  });
}

test('a malformed restore leaves existing data unchanged', async t => {
  const { db, env } = fixture(t);
  await env.DB.batch(nodeInsertStatements(env, [node(99)]));
  const before = db.rows('SELECT * FROM nodes');
  const writes = db.writes;
  await assert.rejects(restoreBackup(env, payload([node(0)], [
    { id: 'sub-a', url: 'https://provider.example/a', node_ids: [] },
    { id: 'sub-a', url: 'https://provider.example/b', node_ids: [] },
  ])), /重复/);
  assert.equal(db.writes, writes);
  assert.deepEqual(db.rows('SELECT * FROM nodes'), before);
});

test('restore summaries classify invalid nodes with fixed keys and preserve aggregate counts', async context => {
  const { env } = fixture(context);
  const invalidDetail = { ...node(2), id: 'invalid-detail-secret-id', name: 'PRIVATE_NAME', detail: { type: 'ss' } };
  const input = { nodes: [node(0), null, [], 'PRIVATE_BAD_VALUE', { id: 'missing-detail-id', name: 'PRIVATE_MISSING_NAME' },
    { ...node(1), name: '' }, invalidDetail] };
  const result = await restoreBackup(env, input);
  assert.equal(result.restored_nodes, 1);
  assert.equal(result.skipped_bad, 6);
  assert.equal(result.skipped_invalid_nodes, 6);
  assert.deepEqual(result.skipped_invalid_node_reasons,
    { malformed_record: 3, missing_required_fields: 2, invalid_detail: 1 });
  assert.deepEqual(result.skipped_id_conflict_reasons, { backup_id_reused_with_different_identity: 0 });
  assert.equal(Object.values(result.skipped_invalid_node_reasons).reduce((sum, count) => sum + count, 0),
    result.skipped_invalid_nodes);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|invalid-detail-secret-id|missing-detail-id/);
});

test('unknown or excessively nested restore fields reject before database reads or writes', async t => {
  const { db, env } = fixture(t);
  const nested: Record<string, any> = {};
  let cursor = nested;
  for (let index = 0; index < 40; index++) cursor = cursor.next = {};
  for (const input of [{ ...payload([]), unused: [{}] }, { ...payload([]), settings: nested }]) {
    await assert.rejects(restoreBackup(env, input), /顶层字段|结构过于复杂/);
  }
  assert.equal(db.reads, 0);
  assert.equal(db.writes, 0);
});

test('invalid optional backup sections fail before loading existing business data', async context => {
  const { db, env } = fixture(context);
  for (const fields of [{ tokens: null }, { tokens: Array(501).fill({}) }, { subs: {} },
    { subs: Array(101).fill({}) }, { settings: 'PRIVATE_VALUE' }, { settings: [] }]) {
    await assert.rejects(restoreBackup(env, { nodes: [], ...fields }), /^PublicError: 备份(密钥列表|订阅源列表|设置格式)无效/);
  }
  assert.equal(db.reads, 0);
  assert.equal(db.writes, 0);
});
