import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { archiveBackup } from '../scripts/backup-archive.mjs';
import { parseBackup, serializeBackup } from '../src/backup-format.ts';
import { previewBackupRestore, restoreBackup } from '../src/backups.ts';
import { backupPayload } from '../src/store.ts';
import type { Env } from '../src/types.ts';

type Row = Record<string, any>;

class MemoryStatement {
  values: any[] = [];
  constructor(readonly db: MemoryD1, readonly sql: string) {}
  bind(...values: any[]) { this.values = values; return this; }
  execute() {
    const statement = this.db.connection.prepare(this.sql);
    if (/^\s*SELECT\b/i.test(this.sql)) {
      return { results: statement.all(...this.values).map(row => ({ ...row })), success: true, meta: { changes: 0 } };
    }
    const result = statement.run(...this.values);
    return { results: [], success: true, meta: { changes: Number(result.changes) } };
  }
  async all() { return this.execute(); }
  async first() { return this.execute().results[0] || null; }
  async run() { return this.execute(); }
}

class MemoryD1 {
  readonly connection = new DatabaseSync(':memory:');
  constructor() {
    this.connection.exec('PRAGMA foreign_keys=ON;');
    for (const migration of ['0001_initial.sql', '0002_free_indexes.sql', '0003_subscription_access.sql', '0004_subscription_content_hash.sql', '0005_backup_integrity.sql']) {
      this.connection.exec(readFileSync(new URL('../migrations/' + migration, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) { return new MemoryStatement(this, sql); }
  async batch(statements: MemoryStatement[]) {
    this.connection.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.execute());
      this.connection.exec('COMMIT');
      return results;
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }
  rows(sql: string, ...values: any[]): Row[] {
    return this.connection.prepare(sql).all(...values).map(row => ({ ...row }));
  }
}

test('synthetic backup encrypts, decrypts and restores with current migrations while preserving target accounts and authorizations', async t => {
  const source = new MemoryD1(), target = new MemoryD1();
  const root = mkdtempSync(join(tmpdir(), 'subhub-backup-drill-'));
  t.after(() => {
    source.connection.close();
    target.connection.close();
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-backup-drill-/);
    rmSync(root, { recursive: true, force: true });
  });
  const sourceEnv = { DB: source, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const targetEnv = { DB: target, REMOTE_HTTP_ENABLED: 'false', SESSION_SECRET: 'synthetic-target-session-signing-key' } as unknown as Env;
  const payload = {
    version: 3,
    nodes: [{ id: 'recovery-node', name: 'Recovery drill node', detail: {
      type: 'ss', server: 'synthetic-node.example.com', port: 443, cipher: 'aes-128-gcm', password: 'synthetic-node-password',
    }, country: 'US', status: 'alive', latency_ms: 35, history: [{ t: '2026-12-06T00:00:00Z', ok: 1, ms: 35, reason: '' }],
    source: 'sub:recovery-provider', group: 'Recovery group', pinned: true, disabled: false }],
    tokens: [{ id: 'recovery-token', token: 'sk-synthetic-business-token-00000001', remark: 'Recovery drill' }],
    subs: [{ id: 'recovery-provider', name: 'Synthetic source', url: 'https://provider.example.com/synthetic', node_ids: ['recovery-node'] }],
    settings: { check_interval_min: 30, auto_backup: true, auto_sync_min: 0 },
  };
  await restoreBackup(sourceEnv, payload);
  source.connection.exec(`
    INSERT INTO users(id,username,password_sha,role,created) VALUES('source-user','source-user','synthetic-source-hash','user','2026-12-06');
    INSERT INTO user_subscriptions(user_id,status,token,created,updated)
      VALUES('source-user','approved','uk-synthetic-source-personal-token','2026-12-06','2026-12-06');
  `);
  target.connection.exec(`
    INSERT INTO users(id,username,password_sha,role,created,session_version)
      VALUES('target-admin','target-admin','synthetic-target-admin-hash','admin','2026-12-01','keep-admin-session');
    INSERT INTO users(id,username,password_sha,role,created,session_version)
      VALUES('target-user','target-user','synthetic-target-user-hash','user','2026-12-02','keep-user-session');
    INSERT INTO user_subscriptions(user_id,status,token,created,updated)
      VALUES('target-user','approved','uk-synthetic-target-personal-token','2026-12-02','2026-12-02');
    INSERT INTO tokens(id,token,remark,created)
      VALUES('obsolete-business-token','sk-synthetic-obsolete-token-000001','Old target business data','2026-12-01');
  `);
  const usersBefore = target.rows('SELECT * FROM users ORDER BY id');
  const authorizationsBefore = target.rows('SELECT * FROM user_subscriptions ORDER BY user_id');
  const sessionSecretBefore = targetEnv.SESSION_SECRET;
  const exported = serializeBackup(await backupPayload(sourceEnv));
  assert.equal(exported.includes('synthetic-source-hash'), false);
  assert.equal(exported.includes('uk-synthetic-source-personal-token'), false);
  assert.equal(exported.includes('source-user'), false);
  const plaintext = join(root, 'synthetic-backup.json');
  const archive = join(root, 'synthetic-backup.subhub');
  const decrypted = join(root, 'synthetic-decrypted.json');
  const password = 'synthetic-recovery-drill-passphrase-at-least-32-characters';
  writeFileSync(plaintext, exported, { mode: 0o600 });
  archiveBackup({ operation: 'encrypt', input: plaintext, output: archive, password });
  archiveBackup({ operation: 'decrypt', input: archive, output: decrypted, password });
  assert.equal(readFileSync(decrypted, 'utf8'), exported);
  const parsed = parseBackup(readFileSync(decrypted, 'utf8'));
  const preview = await previewBackupRestore(parsed);
  assert.deepEqual(preview.reviewReasons, []);
  assert.doesNotMatch(JSON.stringify(preview), /synthetic|recovery-node|recovery-provider|recovery-token/);
  const result = await restoreBackup(targetEnv, parsed);
  assert.deepEqual(preview.impact, result);
  assert.deepEqual(result, { restored_nodes: 1, skipped_bad: 0, skipped_invalid_nodes: 0,
    skipped_invalid_node_reasons: { malformed_record: 0, missing_required_fields: 0, invalid_detail: 0 },
    skipped_id_conflicts: 0, skipped_id_conflict_reasons: { backup_id_reused_with_different_identity: 0 },
    merged_duplicate_nodes: 0, subscription_node_references: { total: 1, restored: 1, missing_nodes: 0, duplicates_removed: 0 },
    subscription_reference_coverage: { total: 1, empty_input: 0, fully_resolved: 1, partially_missing: 0, all_missing: 0 },
    restored_node_subscription_coverage: { unreferenced: 0, one_subscription: 1, multiple_subscriptions: 0, max_subscriptions_per_node: 1 },
    restored_node_observation_coverage: { total: 1, status_counts: { alive: 1, dead: 0, unknown: 0 },
      with_last_check: 0, without_last_check: 1, with_history: 1, without_history: 0, retained_history_entries: 1 }, warnings: [] });
  const [node] = target.rows('SELECT id,name,source,node_group,pinned,status,latency_ms,history FROM nodes');
  assert.equal(node.id, 'recovery-node');
  assert.equal(node.source, 'sub:recovery-provider');
  assert.equal(node.node_group, 'Recovery group');
  assert.equal(node.pinned, 1);
  assert.equal(node.status, 'alive');
  assert.equal(node.latency_ms, 35);
  assert.equal(JSON.parse(node.history).length, 1);
  assert.deepEqual(target.rows('SELECT id,token FROM tokens'), [{ id: 'recovery-token', token: payload.tokens[0].token }]);
  assert.deepEqual(JSON.parse(target.rows('SELECT node_ids FROM subscriptions')[0].node_ids), ['recovery-node']);
  assert.equal(target.rows("SELECT value FROM settings WHERE key='check_interval_min'")[0].value, '30');
  assert.deepEqual(target.rows('SELECT * FROM users ORDER BY id'), usersBefore);
  assert.deepEqual(target.rows('SELECT * FROM user_subscriptions ORDER BY user_id'), authorizationsBefore);
  assert.equal(targetEnv.SESSION_SECRET, sessionSecretBefore);
  assert.equal(targetEnv.REMOTE_HTTP_ENABLED, 'false');
  assert.equal(source.rows('SELECT COUNT(*) AS count FROM nodes')[0].count, 1);
});

test('failed restore rolls back replaced business data without changing accounts', async t => {
  const target = new MemoryD1();
  t.after(() => target.connection.close());
  const env = { DB: target, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const payload = { version: 3, nodes: [{ id: 'original-node', name: 'Original',
    detail: { type: 'ss', server: 'original.example.com', port: 443, cipher: 'aes-128-gcm', password: 'synthetic' } }],
    tokens: [], subs: [], settings: {} };
  await restoreBackup(env, payload);
  const before = target.rows('SELECT * FROM nodes');
  target.connection.exec("CREATE TRIGGER fail_restore BEFORE INSERT ON nodes BEGIN SELECT RAISE(ABORT,'synthetic rollback failure'); END;");
  await assert.rejects(restoreBackup(env, payload), /synthetic rollback failure/);
  assert.deepEqual(target.rows('SELECT * FROM nodes'), before);
  assert.equal(env.REMOTE_HTTP_ENABLED, 'false');
});
