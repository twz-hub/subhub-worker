import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect({hostname}){if(hostname!=="93.184.216.34")throw new Error("UNEXPECTED_SOCKET_CALL");return {opened:Promise.resolve(),closed:Promise.resolve(),close:async()=>{}}}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { advanceChecks, planScheduledHealthChecks, queueScheduledHealthChecks, runtime } = await import('../src/health.ts');

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  beforeBatch?: (statements: Array<{ sql: string }>) => void;
  constructor() {
    this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
    this.sqlite.exec(readFileSync(new URL('../migrations/0002_free_indexes.sql', import.meta.url), 'utf8'));
    this.sqlite.exec(readFileSync(new URL('../migrations/0008_health_probe_order.sql', import.meta.url), 'utf8'));
  }
  prepare(sql: string) {
    const database = this;
    return {
      sql, values: [] as any[],
      bind(...values: any[]) { this.values = values; return this; },
      async all() { return database.execute(this); },
      async run() { return database.execute(this); },
      async first() { return database.execute(this).results[0] ?? null; },
    };
  }
  execute(statement: { sql: string; values: any[] }) {
    const before = this.changes();
    const results = this.sqlite.prepare(statement.sql).all(...statement.values);
    return { success: true, results, meta: { changes: this.changes() - before } };
  }
  changes() { return Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n); }
  async batch(statements: Array<{ sql: string; values: any[] }>) {
    this.beforeBatch?.(statements);
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => this.execute(statement));
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

function fixture(count = 6, classified = false) {
  const database = new MemoryD1();
  for (let index = 0; index < count; index++) {
    database.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,status,fail_reason,last_check,history,created)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(`node-${index}`, `Node ${index}`, '{}', 'hysteria2', 'synthetic.example.invalid', 443,
      `fingerprint-${index}`, classified ? 'unknown' : 'alive', classified ? 'udp_unsupported' : null,
      '2026-12-01 08:00:00', '[{"t":"2026-12-01 08:00:00","ok":1,"ms":12,"reason":""}]', '2026-12-01');
  }
  database.sqlite.prepare(`INSERT INTO health_jobs(id,state,reason,created,updated_at,total) VALUES('job','running','manual','2026-12-01',0,?)`).run(count);
  database.sqlite.exec("INSERT INTO health_items(job_id,node_id) SELECT 'job',id FROM nodes");
  return { database, env: { DB: database } as unknown as Env };
}

function legacyRoundWrites(database: MemoryD1) {
  const before = database.changes();
  for (let batch = 0; batch < 2; batch++) {
    database.sqlite.exec(`UPDATE health_jobs SET lease_token='legacy',lease_until=1 WHERE id='job'`);
    database.sqlite.prepare('UPDATE nodes SET last_check=? WHERE id IN (SELECT node_id FROM health_items ORDER BY node_id LIMIT 3 OFFSET ?)')
      .run('2026-12-12 08:00:00', batch * 3);
    database.sqlite.prepare('UPDATE health_items SET done=1 WHERE node_id IN (SELECT node_id FROM health_items ORDER BY node_id LIMIT 3 OFFSET ?)')
      .run(batch * 3);
    database.sqlite.exec("UPDATE health_jobs SET done=done+3 WHERE id='job'");
    if (batch === 1) {
      database.sqlite.exec("INSERT INTO settings(key,value) VALUES('last_summary','{}')");
      database.sqlite.exec("UPDATE health_jobs SET state='done' WHERE id='job'");
    }
    database.sqlite.exec("UPDATE health_jobs SET lease_token=NULL,lease_until=0 WHERE id='job'");
  }
  return database.changes() - before;
}

test('auto-isolation survives the first successful probe until a second budgeted probe succeeds', async context => {
  const { env, database } = fixture(1);
  context.after(() => database.sqlite.close());
  database.sqlite.exec(`UPDATE nodes SET type='trojan',server='93.184.216.34',status='dead',disabled=1,
    fail_streak=3,history='[{"ok":0,"auto_disabled":true}]'; UPDATE health_jobs SET reason='auto'`);
  const node = () => database.sqlite.prepare('SELECT disabled,status,history FROM nodes').get()!;
  await advanceChecks(env);
  assert.equal(node().disabled, 1);
  assert.equal(node().status, 'alive');
  assert.equal(JSON.parse(String(node().history)).at(-1).recovery_probe, true);
  assert.deepEqual((await planScheduledHealthChecks(env, 10, Date.now() + 60_000, 10)).ids, []);
  const later = Date.now() + 7 * 60 * 60_000;
  const plan = await planScheduledHealthChecks(env, 10, later, 10);
  assert.equal(plan.recoverySelected, 1);
  await queueScheduledHealthChecks(env, plan.ids);
  await advanceChecks(env);
  assert.equal(node().disabled, 0);
  assert.equal(JSON.parse(String(node().history)).at(-1).auto_recovered, true);
  database.sqlite.exec(`UPDATE nodes SET disabled=1,history='[{"ok":1,"auto_disabled":true,"manual_disabled":1}]'`);
  assert.deepEqual((await planScheduledHealthChecks(env, 10, later, 10)).ids, []);
});

test('six-node real SQLite rounds reduce successful lease and repeated UDP classification writes', async t => {
  const baseline = fixture();
  const first = fixture();
  const repeated = fixture(6, true);
  t.after(() => { baseline.database.sqlite.close(); first.database.sqlite.close(); repeated.database.sqlite.close(); });
  assert.equal(legacyRoundWrites(baseline.database), 20);
  const firstBefore = first.database.changes();
  await advanceChecks(first.env);
  assert.equal(first.database.changes() - firstBefore, 8);
  const middle = first.database.sqlite.prepare("SELECT * FROM health_jobs WHERE id='job'").get()!;
  assert.equal(middle.lease_token, null);
  assert.equal(middle.state, 'running');
  await advanceChecks(first.env);
  assert.equal(first.database.changes() - firstBefore, 18);
  const repeatedBefore = repeated.database.changes();
  await advanceChecks(repeated.env);
  await advanceChecks(repeated.env);
  assert.equal(repeated.database.changes() - repeatedBefore, 12);
  const completed = repeated.database.sqlite.prepare("SELECT * FROM health_jobs WHERE id='job'").get()!;
  assert.equal(completed.state, 'done');
  assert.equal(completed.skipped, 6);
  assert.equal(completed.lease_token, null);
  const node = repeated.database.sqlite.prepare("SELECT last_check,history FROM nodes WHERE id='node-0'").get()!;
  assert.equal(node.last_check, '2026-12-01 08:00:00');
  assert.equal(JSON.parse(String(node.history))[0].ms, 12);
});

test('failed final summary retains token fencing and releases the lease for retry', async t => {
  const view = fixture(3);
  t.after(() => view.database.sqlite.close());
  let failed = false;
  view.database.beforeBatch = statements => {
    if (!failed && statements.some(statement => statement.sql.includes("SELECT 'last_summary'"))) {
      failed = true;
      throw new Error('synthetic_summary_failure');
    }
  };
  await assert.rejects(advanceChecks(view.env), /synthetic_summary_failure/);
  const interrupted = view.database.sqlite.prepare("SELECT * FROM health_jobs WHERE id='job'").get()!;
  assert.equal(interrupted.done, 3);
  assert.equal(interrupted.state, 'running');
  assert.equal(interrupted.lease_token, null);
  await advanceChecks(view.env);
  const completed = view.database.sqlite.prepare("SELECT * FROM health_jobs WHERE id='job'").get()!;
  assert.equal(completed.state, 'done');
  assert.equal(completed.done, 3);
  assert.equal(completed.skipped, 3);
});

test('a superseded batch cannot update nodes, progress, summary, or another owner lease', async t => {
  const view = fixture(3);
  t.after(() => view.database.sqlite.close());
  let superseded = false;
  view.database.beforeBatch = () => {
    if (!superseded) {
      superseded = true;
      view.database.sqlite.exec("UPDATE health_jobs SET lease_token='new-owner',lease_until=9999999999 WHERE id='job'");
    }
  };
  const result = await advanceChecks(view.env);
  assert.equal(result.advanced, false);
  assert.equal(result.progress, null);
  const job = view.database.sqlite.prepare("SELECT * FROM health_jobs WHERE id='job'").get()!;
  assert.equal(job.done, 0);
  assert.equal(job.lease_token, 'new-owner');
  assert.equal(view.database.sqlite.prepare('SELECT COUNT(*) AS n FROM settings').get()!.n, 0);
  assert.equal(view.database.sqlite.prepare("SELECT status FROM nodes WHERE id='node-0'").get()!.status, 'alive');
});

test('an expired lease fences writes even when the token was not replaced', async t => {
  const view = fixture(3);
  t.after(() => view.database.sqlite.close());
  let expired = false;
  view.database.beforeBatch = () => {
    if (!expired) {
      expired = true;
      view.database.sqlite.exec("UPDATE health_jobs SET lease_until=0 WHERE id='job'");
    }
  };
  const result = await advanceChecks(view.env);
  assert.equal(result.advanced, false);
  assert.equal(result.progress, null);
  const job = view.database.sqlite.prepare("SELECT * FROM health_jobs WHERE id='job'").get()!;
  assert.equal(job.done, 0);
  assert.equal(job.lease_token, null);
  assert.equal(view.database.sqlite.prepare('SELECT COUNT(*) AS n FROM health_items WHERE done=1').get()!.n, 0);
  assert.equal(view.database.sqlite.prepare('SELECT COUNT(*) AS n FROM settings').get()!.n, 0);
  assert.equal(view.database.sqlite.prepare("SELECT COUNT(*) AS n FROM nodes WHERE last_check <> '2026-12-01 08:00:00'").get()!.n, 0);
});

test('lease loss during final health summary does not report a completed batch', async t => {
  const view = fixture(3);
  t.after(() => view.database.sqlite.close());
  let batches = 0;
  view.database.beforeBatch = () => {
    batches++;
    if (batches === 2) view.database.sqlite.exec("UPDATE health_jobs SET lease_until=0 WHERE id='job'");
  };
  const result = await advanceChecks(view.env);
  assert.equal(result.advanced, false);
  assert.equal(result.progress, null);
  const job = view.database.sqlite.prepare("SELECT state,done,lease_token,lease_until FROM health_jobs WHERE id='job'").get()!;
  assert.equal(job.state, 'running');
  assert.equal(job.done, 3);
  assert.equal(job.lease_token, null);
  assert.equal(job.lease_until, 0);
  assert.equal(view.database.sqlite.prepare('SELECT COUNT(*) AS n FROM settings').get()!.n, 0);
});

test('runtime clamps negative persisted health timestamps to an immediate schedule', async context => {
  const database = new MemoryD1();
  context.after(() => database.sqlite.close());
  database.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('last_check', JSON.stringify('1960-01-01 00:00:00'));
  const status = await runtime({ DB: database } as unknown as Env);
  assert.ok((status.next_check_ts ?? -1) > 0);
  assert.equal(status.next_check, '下次调度时执行');
});
