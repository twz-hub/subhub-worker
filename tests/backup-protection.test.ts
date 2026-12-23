import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { backupProtectionRegistry, changeBackupProtection, deleteBackupIfUnprotected } from '../src/backup-protection.ts';
import { serializeBackup } from '../src/backup-format.ts';
import type { D1Database } from '../src/types.ts';

const migrations = ['0001_initial.sql', '0005_backup_integrity.sql', '0006_backup_chunk_integrity.sql',
  '0012_backup_retention_protections.sql', '0014_backup_recovery_point_page_index.sql'];

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  constructor() {
    for (const migration of migrations) this.sqlite.exec(readFileSync(new URL('../migrations/' + migration, import.meta.url), 'utf8'));
  }
  prepare(sql: string) {
    const database = this;
    const statement = { sql, values: [] as unknown[], bind(...values: unknown[]) { statement.values = values; return statement; },
      async all() {
        const result = database.sqlite.prepare(statement.sql).all(...statement.values) as Record<string, unknown>[];
        return { results: result, success: true, meta: { changes: 0, rows_read: result.length, rows_written: 0 } };
      },
      async first() { return (await statement.all()).results[0] ?? null; },
      async run() {
        const result = database.sqlite.prepare(statement.sql).run(...statement.values);
        const changes = Number(result.changes);
        return { results: [], success: true, meta: { changes, rows_read: 0, rows_written: changes } };
      } };
    return statement;
  }
  async batch(statements: Array<ReturnType<MemoryD1['prepare']>>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.sqlite.close(); }
}

function fixture(context: TestContext) {
  const db = new MemoryD1();
  context.after(() => db.close());
  return db as unknown as D1Database;
}

function storeBackup(db: D1Database, name: string, revision = 0) {
  const body = serializeBackup({ version: 3, nodes: [], settings: { revision } });
  const digest = createHash('sha256').update(body).digest('hex');
  const sqlite = (db as unknown as MemoryD1).sqlite;
  sqlite.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
    .run(name, Buffer.byteLength(body), String(revision), digest);
  sqlite.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)')
    .run(name, 0, body, digest);
  return digest;
}

const protectCommand = (name: string, expectedStateRevision: number, expectedRevision: number, expiresInDays = 30) => ({
  action: 'protect', confirmed: true, expectedStateRevision, expectedRevision, name, expiresInDays,
});

test('backup protections bind content, use global and item CAS revisions, and release only with confirmation', async context => {
  const db = fixture(context);
  const name = 'subhub-protected.json';
  const digest = storeBackup(db, name);
  const nowMs = 1_800_000_000_000;
  const created = await changeBackupProtection(db, protectCommand(name, 0, 0), digest, nowMs);
  assert.deepEqual(created, { protected: true, revision: 1, stateRevision: 1, name, protectedAt: nowMs,
    expiresAt: nowMs + 30 * 86_400_000, contentSha256: digest });
  const listed = await backupProtectionRegistry(db, nowMs);
  assert.equal(listed.protections[0]?.active, true);
  assert.equal(listed.protections[0]?.contentSha256, digest);
  await assert.rejects(changeBackupProtection(db, protectCommand(name, 0, 1), digest, nowMs + 1), /状态版本冲突/);
  await assert.rejects(changeBackupProtection(db, protectCommand(name, 1, 1), 'f'.repeat(64), nowMs + 1), /摘要不匹配/);
  assert.equal((await backupProtectionRegistry(db, nowMs + 1)).revision, 1);

  const released = await changeBackupProtection(db, { action: 'release', confirmed: true, expectedStateRevision: 1,
    expectedRevision: 1, name }, null, nowMs + 2);
  assert.deepEqual(released, { released: true, revision: 2 });
  assert.equal((await backupProtectionRegistry(db, nowMs + 2)).protections.length, 0);
  assert.deepEqual(await deleteBackupIfUnprotected(db, name, nowMs + 2), { deleted: true });
});

test('protection capacity is bounded, expired entries can be re-protected and deletion is guarded', async context => {
  const db = fixture(context);
  const nowMs = 1_800_000_000_000;
  let stateRevision = 0;
  for (let index = 0; index < 8; index++) {
    const name = `subhub-protected-${index}.json`;
    const digest = storeBackup(db, name);
    if (index < 7) {
      await changeBackupProtection(db, protectCommand(name, stateRevision, 0, 1), digest, nowMs);
      stateRevision++;
    } else {
      await assert.rejects(changeBackupProtection(db, protectCommand(name, stateRevision, 0), digest, nowMs), /数量已达上限/);
      assert.deepEqual(await deleteBackupIfUnprotected(db, name, nowMs), { deleted: true });
    }
  }
  const protectedName = 'subhub-protected-0.json';
  assert.deepEqual(await deleteBackupIfUnprotected(db, protectedName, nowMs + 1000), { deleted: false, reason: 'protected' });
  const expiredAt = nowMs + 86_400_000 + 1;
  const expired = await backupProtectionRegistry(db, expiredAt);
  assert.equal(expired.protections.find(entry => entry.name === protectedName)?.active, false);
  const digest = createHash('sha256').update(serializeBackup({ version: 3, nodes: [], settings: { revision: 0 } })).digest('hex');
  const renewed = await changeBackupProtection(db, protectCommand(protectedName, stateRevision, 1, 90), digest, expiredAt);
  assert.equal(renewed.revision, 2);
  assert.equal(renewed.stateRevision, stateRevision + 1);
});

test('missing or corrupt protection registry fails closed without replacing backup data', async context => {
  const db = fixture(context);
  const name = 'subhub-protected.json';
  const digest = storeBackup(db, name);
  const sqlite = (db as unknown as MemoryD1).sqlite;
  sqlite.prepare('DELETE FROM backup_protection_state').run();
  await assert.rejects(backupProtectionRegistry(db), /持久状态损坏/);
  await assert.rejects(changeBackupProtection(db, protectCommand(name, 0, 0), digest), /持久状态损坏/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM backup_protections').get()?.count, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM backups WHERE name=?').get(name)?.count, 1);
});
