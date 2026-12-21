import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { compareBackups, exportBackupComparison, parseBackupComparisonFormat, parseBackupComparisonRequest } from '../src/backup-comparison.ts';
import { serializeBackup } from '../src/backup-format.ts';
import type { Env } from '../src/types.ts';

type Row = Record<string, any>;
const schema = ['0001_initial.sql', '0004_subscription_content_hash.sql', '0005_backup_integrity.sql', '0006_backup_chunk_integrity.sql']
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

class MemoryD1 {
  readonly connection = new DatabaseSync(':memory:');
  reads = 0;
  writes = 0;
  constructor() { this.connection.exec(schema); }
  prepare(sql: string) { return new MemoryStatement(this, sql); }
  async batch(statements: MemoryStatement[]) {
    this.connection.exec('BEGIN');
    try { const result = statements.map(statement => statement.execute()); this.connection.exec('COMMIT'); return result; }
    catch (error) { this.connection.exec('ROLLBACK'); throw error; }
  }
}

function fixture(t: TestContext) {
  const db = new MemoryD1();
  t.after(() => db.connection.close());
  return { db, env: { DB: db } as unknown as Env };
}

function node(id: string, fingerprint: string, status: 'alive' | 'dead' = 'alive') {
  const detail = { type: 'ss', server: id + '.private.invalid', port: 443, cipher: 'aes-128-gcm', password: 'PRIVATE_NODE_PASSWORD' };
  return { id, name: 'PRIVATE_NODE_' + id, detail, type: detail.type, server: detail.server, port: detail.port,
    fingerprint, country: 'OTHER', status, latency_ms: status === 'alive' ? 42 : null, fail_reason: status === 'alive' ? null : 'timeout',
    last_check: '2026-12-18T00:00:00.000Z', history: [], fail_streak: status === 'alive' ? 0 : 2, disabled: false,
    pinned: false, node_group: '', clash_delay_ms: null, clash_delay_at: null, source: 'text', created: '2026-12-18' };
}

function payload(overrides: Row = {}) {
  return { version: 3, nodes: [], tokens: [], subs: [], settings: {}, ...overrides };
}

async function storeBackup(db: MemoryD1, name: string, value: Row, created: string) {
  const body = serializeBackup(value);
  const digest = createHash('sha256').update(body).digest('hex');
  db.connection.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
    .run(name, Buffer.byteLength(body), created, digest);
  db.connection.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)')
    .run(name, 0, body, digest);
}

test('backup comparison reports bounded aggregate changes without payload or secret values', async context => {
  const { db, env } = fixture(context);
  const shared = 'a'.repeat(64);
  const metadataTimestamp = Date.now() - 10_000;
  const left = payload({
    nodes: [node('node-a', shared), node('node-old', 'b'.repeat(64))],
    tokens: [{ id: 'token-a', token: 'sk-PRIVATE_TOKEN_1234567890', remark: 'PRIVATE_REMARK', created: '2026-12-18', hits: 1, last_hit: null }],
    subs: [{ id: 'sub-a', name: 'PRIVATE_SOURCE', url: 'https://private.invalid/SECRET', node_ids: ['node-a'], created: '2026-12-18', last_sync: null, traffic: {}, traffic_updated: null }],
    settings: { auto_backup: true, clash_api_secret: 'PRIVATE_SETTING_SECRET' },
    metadata: { version: 1, sourceLabels: { version: 1, entries: { 'source-a': { group: 'one', tags: ['x'], updatedAt: metadataTimestamp } } },
      regionalProbes: { version: 1, observations: [{ nodeId: 'node-a', region: 'ap-east', observedAt: metadataTimestamp, status: 'alive', latencyMs: 30 }] } },
  });
  const right = payload({
    nodes: [node('node-a', shared, 'dead'), node('node-new', 'c'.repeat(64))],
    tokens: [{ id: 'token-a', token: 'sk-PRIVATE_TOKEN_1234567890', remark: 'changed', created: '2026-12-18', hits: 2, last_hit: null }],
    subs: [{ id: 'sub-a', name: 'PRIVATE_SOURCE', url: 'https://private.invalid/SECRET', node_ids: ['node-new'], created: '2026-12-18', last_sync: null, traffic: {}, traffic_updated: null },
      { id: 'sub-b', name: 'SECOND', url: 'https://private.invalid/SECOND', node_ids: [], created: '2026-12-18', last_sync: null, traffic: {}, traffic_updated: null }],
    settings: { auto_backup: false, clash_api_secret: 'DIFFERENT_SECRET', clash_dns: true },
    metadata: { version: 1, sourceLabels: { version: 1, entries: { 'source-a': { group: 'two', tags: ['x'], updatedAt: metadataTimestamp } } },
      regionalProbes: { version: 1, observations: [{ nodeId: 'node-a', region: 'ap-east', observedAt: metadataTimestamp, status: 'dead', latencyMs: null }] } },
  });
  await storeBackup(db, 'subhub-left.json', left, '2026-12-17T00:00:00.000Z');
  await storeBackup(db, 'subhub-right.json', right, '2026-12-18T00:00:00.000Z');
  const beforeWrites = db.writes;
  const report = await compareBackups(env, 'subhub-left.json', 'subhub-right.json');
  assert.ok(report);
  assert.equal(report.dryRun, true);
  assert.equal(report.mutationsPerformed, false);
  assert.equal(report.identicalContent, false);
  assert.deepEqual(report.changes.nodes, { leftCount: 2, rightCount: 2, leftUnique: 2, rightUnique: 2,
    added: 1, removed: 1, changed: 1, unchanged: 0, duplicates: { left: 0, right: 0 } });
  assert.equal(report.changes.subscriptions.added, 1);
  assert.equal(report.changes.subscriptions.changed, 1);
  assert.equal(report.changes.tokens.changed, 1);
  assert.equal(report.changes.settings.added, 1);
  assert.equal(report.changes.settings.changed, 2);
  assert.equal(report.changes.metadata.sourceLabels.changed, 1);
  assert.equal(report.changes.metadata.regionalProbes.changed, 1);
  assert.equal(db.writes, beforeWrites, 'comparison must be read-only');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|SECRET|private\.invalid|node-a|token-a|sub-a/);
  assert.equal(report.privacy.payloadIncluded, false);
});
test('same content comparison is deterministic and tracks duplicate identities', async context => {
  const { db, env } = fixture(context);
  const value = payload({ nodes: [node('node-a', 'd'.repeat(64)), node('node-a-copy', 'd'.repeat(64))] });
  await storeBackup(db, 'subhub-a.json', value, '2026-12-17');
  await storeBackup(db, 'subhub-b.json', value, '2026-12-18');
  const first = await compareBackups(env, 'subhub-a.json', 'subhub-b.json');
  const second = await compareBackups(env, 'subhub-a.json', 'subhub-b.json');
  assert.deepEqual(first, second);
  assert.equal(first?.identicalContent, true);
  assert.equal(first?.changes.nodes.duplicates.left, 1);
  assert.equal(first?.changes.nodes.duplicates.right, 1);
  assert.equal(first?.changes.nodes.unchanged, 1);
});
test('comparison projections are bounded, stable and redact all record content', async context => {
  const { db, env } = fixture(context);
  await storeBackup(db, 'subhub-a.json', payload({ nodes: [node('node-a', 'e'.repeat(64))] }), '2026-12-17');
  await storeBackup(db, 'subhub-b.json', payload({ nodes: [node('node-b', 'f'.repeat(64))] }), '2026-12-18');
  const report = await compareBackups(env, 'subhub-a.json', 'subhub-b.json');
  assert.ok(report);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const projection = exportBackupComparison(report, format);
    assert.equal(projection.format, format);
    assert.ok(projection.text.length > 0);
    assert.doesNotMatch(projection.text, /PRIVATE|private\.invalid|node-a|node-b/);
    if (format === 'ndjson') assert.equal(projection.text.split('\n').length, 2);
    if (format === 'csv') {
      assert.match(projection.text, /^section,left_count,right_count,added,removed,changed,unchanged,duplicates_left,duplicates_right/m);
      assert.match(projection.text, /nodes,1,1,1,1,0,0,0,0/);
    }
  }
});

test('comparison parser rejects ambiguous names, unknown fields and formats', () => {
  assert.deepEqual(parseBackupComparisonRequest({ left: 'subhub-a.json', right: 'subhub-b.json' }),
    { left: 'subhub-a.json', right: 'subhub-b.json' });
  for (const input of [null, {}, { left: 'subhub-a.json' }, { left: 'subhub-a.json', right: 'subhub-a.json' },
    { left: 'https://PRIVATE', right: 'subhub-b.json' }, { left: 'subhub-a.json', right: 'subhub-b.json', secret: 'x' }]) {
    assert.throws(() => parseBackupComparisonRequest(input), /备份比较参数无效/);
  }
  assert.equal(parseBackupComparisonFormat(new URLSearchParams()), null);
  assert.equal(parseBackupComparisonFormat(new URLSearchParams('format=csv')), 'csv');
  for (const query of ['format=csv&format=json', 'download=1', 'format=xml']) {
    assert.throws(() => parseBackupComparisonFormat(new URLSearchParams(query)), /备份比较格式参数无效/);
  }
});

test('missing, truncated and digest-tampered recovery points fail closed', async context => {
  const { db, env } = fixture(context);
  await storeBackup(db, 'subhub-good.json', payload({ nodes: [node('node-a', '1'.repeat(64))] }), '2026-12-18');
  assert.equal(await compareBackups(env, 'subhub-missing.json', 'subhub-good.json'), null);
  assert.equal(await compareBackups(env, 'subhub-good.json', 'subhub-missing.json'), null);
  db.connection.prepare('UPDATE backup_chunks SET body=? WHERE name=?').run('{"nodes":[]}', 'subhub-good.json');
  await assert.rejects(compareBackups(env, 'subhub-good.json', 'subhub-good.jsonx'), /备份比较参数无效/);
  await storeBackup(db, 'subhub-other.json', payload({ nodes: [] }), '2026-12-18');
  await assert.rejects(compareBackups(env, 'subhub-good.json', 'subhub-other.json'), /备份比较完整性校验失败/);
});
