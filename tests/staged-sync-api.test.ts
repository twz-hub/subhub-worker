import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import { createSchedulerState } from '../src/scheduler';
import { SOURCE_REDRIVE_CIRCUIT_MS, SOURCE_REDRIVE_GLOBAL_LIMIT, SOURCE_REDRIVE_MAX_GLOBAL_LIMIT,
  SOURCE_REDRIVE_MAX_SOURCE_LIMIT, SOURCE_REDRIVE_SOURCE_LIMIT } from '../src/sync-observations';
import type { Env } from '../src/types';
import { sha256 } from '../src/util';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://staged-api.example.invalid';
const secret = 'synthetic-stage-api-secret-at-least-32-characters';
const links = (count: number) => Array.from({ length: count }, (_, index) =>
  `trojan://PRIVATE_PASSWORD@node-${index}.example.invalid:443#PRIVATE_NAME_${index}`).join('\n');

function fixture(context: TestContext) {
  let time = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => time);
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash',
    '0005_backup_integrity', '0007_source_change_outbox', '0009_source_change_dead_letters', '0010_source_change_auto_redrive',
    '0011_source_redrive_policy']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'unused', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('auto_backup', 'false');
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source', 'PRIVATE_SOURCE', 'https://PRIVATE_URL.invalid/TOKEN', '[]', '');
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const queries: string[] = [];
  const prepare = (sql: string) => {
    let values: any[] = [];
    const execute = () => {
      queries.push(sql);
      const before = changes(), results = sqlite.prepare(sql).all(...values);
      return { results, success: true, meta: { changes: changes() - before, rows_read: results.length, rows_written: changes() - before } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; },
      all: async () => execute(), run: async () => execute(), first: async () => execute().results[0] ?? null, execute };
    return statement;
  };
  const db = { prepare, async batch(statements: Array<{ execute(): unknown }>) {
    sqlite.exec('BEGIN');
    try { const results = statements.map(statement => statement.execute()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  const scheduler = createSchedulerState(time);
  for (const phase of Object.keys(scheduler.due) as Array<keyof typeof scheduler.due>) scheduler.due[phase] = time + 12 * 3600_000;
  const stored = new Map<string, unknown>([['scheduler', scheduler]]);
  let alarm: number | null = null;
  let failInbox = false, interruptDelivery = false, failReservation = false;
  let failReport = false;
  let failSubscription = false;
  let failRedaction = false;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys))
      : new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => {
      if (failRedaction && values['redrive-redaction-audit']) {
        failRedaction = false;
        throw new Error('synthetic_redaction_failure');
      }
      if (failSubscription && values['redrive-subscriptions']) {
        failSubscription = false;
        throw new Error('synthetic_subscription_failure');
      }
      if (failReport && values['redrive-history']) {
        failReport = false;
        throw new Error('synthetic_report_failure');
      }
      if (failReservation && (values['sync-observations'] as any)?.redriveBudget?.globalUsed) {
        failReservation = false;
        throw new Error('synthetic_budget_failure');
      }
      if (failInbox && (values['sync-observations'] as any)?.lastDeliveryId) {
        failInbox = false;
        throw new Error('synthetic_inbox_failure');
      }
      for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value));
    },
    transaction: async (operation: (transaction: { get(keys: string | string[]): Promise<unknown>; put(values: Record<string, unknown>): Promise<void>;
      delete(keys: string | string[]): Promise<void> }) => Promise<unknown>) => {
      const working = new Map([...stored].map(([key, value]) => [key, structuredClone(value)]));
      const transaction = {
        get: async (keys: string | string[]) => typeof keys === 'string' ? structuredClone(working.get(keys))
          : new Map(keys.filter(key => working.has(key)).map(key => [key, structuredClone(working.get(key))])),
        put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) working.set(key, structuredClone(value)); },
        delete: async (keys: string | string[]) => { for (const key of typeof keys === 'string' ? [keys] : keys) working.delete(key); },
      };
      const result = await operation(transaction);
      stored.clear();
      for (const [key, value] of working) stored.set(key, value);
      return result;
    },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  const call = (path: string, body?: unknown, account: string | null = 'admin') => {
    const headers = new Headers({ Origin: origin });
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: time + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  };
  return { sqlite, stored, queries, changes, call,
    async waitForAudit() { await (coordinator as unknown as { auditPersistence: Promise<void> }).auditPersistence; },
    failInboxOnce() { failInbox = true; },
    failReservationOnce() { failReservation = true; },
    failReportOnce() { failReport = true; },
    failSubscriptionOnce() { failSubscription = true; },
    failRedactionOnce() { failRedaction = true; },
    async interruptAfterCommit() {
      const internal = coordinator as any;
      await internal.ready;
      internal.application.CLOUD.deliverSourceChanges = async () => { interruptDelivery = true; };
    },
    interrupted: () => interruptDelivery,
    async tick(delay: number) { time += delay; await coordinator.alarm(); },
    source: () => sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get('source')!,
    status: async () => (await call('/api/subs/sync/staged')).json() as Promise<any>,
    restart() { coordinator = new SubHubCoordinator(state, env); },
    dropAlarm() { alarm = null; }, alarm: () => alarm, time: () => time,
    async step() { assert.notEqual(alarm, null); time = Math.max(time + 1000, alarm!); await coordinator.alarm(); },
  };
}

test('D1 source changes left before coordinator delivery are replayed on alarm after restart', async context => {
  const view = fixture(context), path = '/api/subs/changes/delivery';
  await view.interruptAfterCommit();
  const sync = await view.call('/api/subs/sync', { id: 'source', value: links(1) });
  assert.equal(sync.status, 200);
  assert.equal(view.interrupted(), true);
  assert.equal(view.source().content_hash, await sha256(links(1)));
  assert.equal((await (await view.call(path)).json() as any).deliveries[0].status, 'pending');
  view.stored.delete('sync-observations');
  view.restart();
  await view.tick(1000);
  const changes = (await (await view.call('/api/subs/changes')).json() as any).changes;
  assert.equal(changes.length, 1);
  assert.equal(changes[0].counts.added, 1);
  const status = await (await view.call(path + '?sourceId=source')).json() as any;
  assert.equal(status.deliveries[0].status, 'delivered');
  assert.equal(status.deliveries[0].redrivePolicy, null);
  assert.equal(status.deliveries[0].deliveryId, changes[0].deliveryId);
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE|TOKEN|example\.invalid|fingerprint|[a-f0-9]{64}/);
  assert.equal((await view.call(path + '?sourceId=a&sourceId=b')).status, 400);
  await view.call('/api/subs/delete', { id: 'source' });
  assert.deepEqual((await (await view.call(path)).json() as any).deliveries, []);
});

test('deleting a source discards its pending remote-sync checkpoint', async context => {
  const view = fixture(context), now = view.time();
  view.stored.set('remote-sync:job', { version: 1, sourceId: 'source', createdAt: now,
    expiresAt: now + 48 * 60 * 60_000, urlHash: 'a'.repeat(64), offset: 0, parts: 0, userinfo: null, phase: 'fetching' });
  view.stored.set('remote-sync:part:0', new Uint8Array([1]));

  assert.equal((await view.call('/api/subs/delete', { id: 'source' })).status, 200);
  assert.equal(view.stored.has('remote-sync:job'), false);
  assert.equal(view.stored.has('remote-sync:part:0'), false);
});

test('resumable sync circuit repair previews a corrupt state and applies only its current fingerprint', async context => {
  const view = fixture(context), key = 'remote-sync:circuit:source';
  view.stored.set(key, { version: 7, failures: 3, openUntil: 0, probeUntil: 0, privateValue: 'PRIVATE_CIRCUIT_DATA' });
  const route = '/api/subs/sync/circuit/repair';
  assert.equal((await view.call(route, { action: 'preview', sourceId: 'source' }, 'reader')).status, 403);

  const previewResponse = await view.call(route, { action: 'preview', sourceId: 'source' });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as any;
  assert.equal(preview.state, 'corrupt');
  assert.equal(preview.canRepair, true);
  assert.match(preview.expectedStateSha256, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE_CIRCUIT_DATA/);

  const stale = await view.call(route, { action: 'apply', sourceId: 'source', confirmed: true,
    expectedStateSha256: '0'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.equal((view.stored.get(key) as any).version, 7);
  const applied = await view.call(route, { action: 'apply', sourceId: 'source', confirmed: true,
    expectedStateSha256: preview.expectedStateSha256 });
  assert.equal(applied.status, 200);
  assert.deepEqual(view.stored.get(key), { version: 1, failures: 0, openUntil: 0, probeUntil: 0 });
  const repeated = await view.call(route, { action: 'apply', sourceId: 'source', confirmed: true,
    expectedStateSha256: preview.expectedStateSha256 });
  assert.equal(repeated.status, 409);
  assert.equal((await (await view.call(route, { action: 'preview', sourceId: 'source' })).json() as any).state, 'closed');
  await view.waitForAudit();
});

test('circuit repair quota denials are audited without recording source identifiers', async context => {
  const view = fixture(context), path = '/api/subs/sync/circuit/repair';
  for (let index = 0; index < 30; index++) {
    const prefix = index % 2 ? '/api' : '/api/v1';
    assert.equal((await view.call(`${prefix}/subs/sync/circuit/repair`, { action: 'preview', sourceId: 'source' })).status, 200);
  }
  const denied = await view.call('/api/v1/subs/sync/circuit/repair', { action: 'preview', sourceId: 'PRIVATE_SOURCE' });
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  await view.waitForAudit();
  const entries = (view.stored.get('audit-log') as any).entries.filter((item: any) => item.action === `POST ${path}`);
  assert.equal(entries.length, 31);
  assert.equal(entries.at(-1).status, 429);
  assert.equal(entries.at(-1).outcome, 'rejected');
  assert.doesNotMatch(JSON.stringify(entries), /PRIVATE_SOURCE|sourceId|expectedStateSha256/);
});

test('inbox write failure retries in order, persists backoff and does not duplicate equal bodies', async context => {
  const view = fixture(context), path = '/api/subs/changes/delivery';
  view.failInboxOnce();
  const input = { id: 'source', value: links(2) };
  assert.equal((await view.call('/api/subs/sync', input)).status, 200);
  const failed = (await (await view.call(path)).json() as any).deliveries[0];
  assert.equal(failed.status, 'retrying');
  assert.equal(failed.failure, 'INBOX_UNAVAILABLE');
  assert.equal(failed.nextAttemptAt, view.time() + 30_000);
  assert.equal((await (await view.call('/api/subs/sync', input)).json() as any).unchanged, true);
  assert.equal((await view.call('/api/subs/sync', { ...input, value: links(3) })).status, 200);
  view.restart();
  await view.tick(29_999);
  assert.deepEqual((await (await view.call('/api/subs/changes')).json() as any).changes, []);
  await view.tick(1);
  const notices = (await (await view.call('/api/subs/changes')).json() as any).changes;
  assert.deepEqual(notices.map((item: any) => item.counts.added), [1, 2]);
  assert.deepEqual((await (await view.call(path)).json() as any).deliveries.map((item: any) => item.attempts), [1, 2]);
});

test('lost D1 acknowledgment retries only the receipt after a persisted inbox watermark', async context => {
  const view = fixture(context);
  view.sqlite.exec(`CREATE TRIGGER fail_ack BEFORE UPDATE OF delivered_at ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'lost_ack'); END`);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(2) })).status, 200);
  const row = () => view.sqlite.prepare('SELECT attempts,delivered_at,failure FROM source_change_outbox').get()!;
  assert.equal(row().failure, 'ACK_UNAVAILABLE');
  const before = (await (await view.call('/api/subs/changes')).json() as any).changes;
  assert.equal(before.length, 1);
  view.sqlite.exec('DROP TRIGGER fail_ack');
  view.restart();
  await view.tick(30_000);
  assert.equal(row().attempts, 2);
  assert.ok(row().delivered_at);
  assert.deepEqual((await (await view.call('/api/subs/changes')).json() as any).changes, before);
});

test('outbox insert failure rolls back the source, membership and node changes as one transaction', async context => {
  const view = fixture(context), before = view.source();
  view.sqlite.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'outbox_failed'); END`);
  const response = await view.call('/api/subs/sync', { id: 'source', value: links(2) });
  assert.ok(response.status >= 500);
  assert.deepEqual(view.source(), before);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
  assert.deepEqual((await (await view.call('/api/subs/changes')).json() as any).changes, []);
});

test('a malformed outbox row is quarantined without blocking later valid notices', async context => {
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO source_change_outbox(source_id,created_at,counts) VALUES(?,?,?)')
    .run('source', Date.parse('2026-12-12T12:00:00Z'), '{}');
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  const changes = (await (await view.call('/api/subs/changes')).json() as any).changes;
  assert.equal(changes.length, 1);
  const deliveries = (await (await view.call('/api/subs/changes/delivery')).json() as any).deliveries;
  assert.deepEqual(deliveries.map((row: any) => row.status), ['delivered', 'failed']);
  assert.equal(deliveries[1].failure, 'INVALID_NOTICE');
  assert.equal(deliveries[1].quarantinedAt, view.time());
  assert.equal(deliveries[1].nextAutomaticRedriveAt, null);
  await view.tick(24 * 3600_000);
  assert.equal(view.sqlite.prepare("SELECT attempts FROM source_change_outbox WHERE failure='INVALID_NOTICE'").get()!.attempts, 1);
});

const deadLetterPath = '/api/subs/changes/dead-letters';
const budgetPath = '/api/subs/changes/redrive-budget';
const reportPath = `${budgetPath}/report`;
const subscriptionsPath = `${budgetPath}/subscriptions`;

function seedDeadLetters(view: ReturnType<typeof fixture>, sourceId: string, count: number, dueAt = view.time()) {
  view.sqlite.prepare('INSERT OR IGNORE INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run(sourceId, 'PRIVATE_SOURCE', `https://example.invalid/PRIVATE_TOKEN/${sourceId}`, '[]', '');
  const insert = view.sqlite.prepare(`INSERT INTO source_change_outbox(source_id,created_at,counts,attempts,failure,redrive_next_at)
    VALUES(?,?,?,8,'DEAD_LETTER_INBOX_UNAVAILABLE',?)`);
  const counts = JSON.stringify({ added: 1, removed: 0, retained: 0, linked: 1, unlinked: 0, renamed: 0, nameConflicts: 0 });
  for (let index = 0; index < count; index++) insert.run(sourceId, view.time(), counts, dueAt);
}

test('only admins manage report subscriptions, with strict policies, persisted changes and no outbound destinations', async context => {
  const view = fixture(context);
  const alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const policy = { action: 'subscribe', id: 'operator', minSuccessPercent: 80, cadence: 'daily', sourceId: 'source' };
  for (const path of [subscriptionsPath, alias]) {
    for (const account of [null, 'reader']) {
      assert.equal((await view.call(path, undefined, account)).status, account ? 403 : 401);
      assert.equal((await view.call(path, policy, account)).status, account ? 403 : 401);
    }
    assert.equal((await view.call(path + '?id=operator')).status, 400);
    assert.equal((await view.call(path + '?id=operator', policy)).status, 400);
  }
  for (const invalid of [{ cadence: 'hourly' }, { id: ' ' }, { minSuccessPercent: '80' }, { dropPercentagePoints: 0 },
    { minimumSamples: 0 }, { sourceId: '/' }, { endpoint: 'https://PRIVATE.invalid/' }, { action: 'unsubscribe' }]) {
    assert.equal((await view.call(alias, { ...policy, ...invalid })).status, 400);
  }
  assert.equal(view.stored.has('redrive-subscriptions'), false);
  view.failSubscriptionOnce();
  assert.equal((await view.call(subscriptionsPath, policy)).status, 500);
  assert.deepEqual((await (await view.call(alias)).json() as any).subscriptions, []);
  const before = view.changes();
  const created = await (await view.call(alias, policy)).json() as any;
  assert.equal(created.channel, 'inbox');
  assert.equal(created.subscriptions.length, 1);
  await view.waitForAudit();
  view.restart();
  assert.deepEqual(await (await view.call(subscriptionsPath)).json(), created);
  const removed = await (await view.call(subscriptionsPath, { action: 'unsubscribe', id: policy.id })).json() as any;
  assert.deepEqual(removed.subscriptions, []);
  await view.waitForAudit();
  const events = (view.stored.get('audit-log') as any).entries.filter((event: any) => event.action === `POST ${subscriptionsPath}`);
  assert.deepEqual(events.slice(-3).map((event: any) => event.status), [500, 200, 200]);
  assert.doesNotMatch(JSON.stringify(events), /operator|PRIVATE|sourceId/);
  assert.equal(view.changes(), before);
});

test('only administrators can preview or persist the inbox template, failed writes never change the delivery snapshot', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const midnight = Date.parse('2026-12-13T00:00:00Z');
  view.stored.set('redrive-history', { version: 1, days: [
    { day: '2026-12-12', total: [10, 1, 0, 0, 0, 0], sources: { source: [10, 1, 0, 0, 0, 0] } },
  ] });
  view.restart();
  const template = { title: '合并 {changes} 项，{subscriptions} 份', line: '{id} {rule} {status}', maxLines: 2 };
  const preview = { action: 'preview_template', template };
  const update = { action: 'set_template', template };
  for (const body of [preview, update]) {
    assert.equal((await view.call(alias, body, null)).status, 401);
    assert.equal((await view.call(subscriptionsPath, body, 'reader')).status, 403);
    assert.equal((await view.call(subscriptionsPath, { ...body, id: 'no' })).status, 400);
    assert.equal((await view.call(alias, { ...body, template: { ...template, line: '{sourceId}' } })).status, 400);
  }
  const sample = await (await view.call(alias, preview)).json() as any;
  assert.equal(sample.digest.title, '合并 3 项，2 份');
  assert.equal(view.stored.has('redrive-subscriptions'), false);
  await view.call(subscriptionsPath, { action: 'subscribe', id: 'ops', cadence: 'daily', sourceId: 'source', minSuccessPercent: 80 });
  const before = view.changes();
  assert.equal((await view.call(alias, update)).status, 200);
  view.failSubscriptionOnce();
  assert.equal((await view.call(alias, { ...update, template: null })).status, 500);
  const read = async () => (await (await view.call(subscriptionsPath)).json() as any);
  assert.deepEqual((await read()).template, template);
  assert.equal(view.changes(), before);
  await view.waitForAudit();
  view.restart();
  await view.tick(midnight - view.time());
  const delivered = await read();
  assert.deepEqual(delivered.inbox[0].digest, { title: '合并 1 项，1 份', body: 'ops 成功率过低 触发', omitted: 0 });
  const reset = await (await view.call(alias, { ...update, template: null })).json() as any;
  assert.notDeepEqual(reset.template, template);
  assert.deepEqual(reset.inbox, delivered.inbox);
  await view.waitForAudit();
  const events = (view.stored.get('audit-log') as any).entries.filter((entry: any) => entry.action === `POST ${subscriptionsPath}`);
  assert.deepEqual(events.slice(-3).map((entry: any) => entry.status), [200, 500, 200]);
  assert.doesNotMatch(JSON.stringify(events), /合并|sourceId|\{id\}/);
  view.restart();
  assert.deepEqual((await read()).inbox, delivered.inbox);
});

test('preview redaction defaults to strict and preview data never reaches subscriptions or the administrator audit', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const template = { title: '{subscriptions} 份', line: '{id} {status} {rule} {samples} {successRate} {delta}', missing: '隐藏', maxLines: 2 };
  const row = { id: 'PRIVATE_SUBSCRIPTION', code: 'REDRIVE_SUCCESS_LOW', transition: 'opened', through: '2026-12-11',
    current: { samples: 12, successes: 4 }, previous: { samples: 8, successes: 7 } };
  const base = { action: 'preview_template', template, previewData: { source: 'custom', changes: [row] } };
  const initial = await (await view.call(subscriptionsPath)).json();
  const before = view.changes(), alarm = view.alarm();
  for (const path of [subscriptionsPath, alias]) {
    assert.equal((await view.call(path, base, null)).status, 401);
    assert.equal((await view.call(path, base, 'reader')).status, 403);
    assert.equal((await view.call(path, { ...base, redaction: 'raw' })).status, 400);
  }
  const strict = await (await view.call(alias, base)).json() as any;
  assert.equal(strict.redaction, 'strict');
  assert.equal(strict.changes[0].id, '订阅-1');
  assert.equal(strict.variablePreview.lines[0].values.id, '订阅-1');
  assert.equal(strict.variablePreview.lines[0].values.samples, null);
  assert.equal(strict.digest.body, '订阅-1 触发 成功率过低 隐藏 隐藏 隐藏');
  assert.doesNotMatch(JSON.stringify(strict), /PRIVATE_SUBSCRIPTION|"evidence"|"successes"|33\.33%|54\.17/);
  const identifiers = await (await view.call(subscriptionsPath, { ...base, redaction: 'identifiers' })).json() as any;
  assert.equal(identifiers.variablePreview.lines[0].values.samples, 12);
  assert.doesNotMatch(JSON.stringify(identifiers), /PRIVATE_SUBSCRIPTION/);
  const evidence = await (await view.call(subscriptionsPath, { ...base, redaction: 'evidence' })).json() as any;
  assert.equal(evidence.variablePreview.lines[0].values.id, 'PRIVATE_SUBSCRIPTION');
  assert.equal(evidence.variablePreview.lines[0].values.samples, null);
  const explicit = await (await view.call(subscriptionsPath, { ...base, redaction: 'none' })).json() as any;
  assert.equal(explicit.variablePreview.lines[0].values.samples, 12);
  assert.equal(explicit.variablePreview.lines[0].values.id, 'PRIVATE_SUBSCRIPTION');
  const rules = { hide: ['id', 'through', 'deliveredAt', 'successRate'], minimumSamples: 12, aliasPrefix: '业务' };
  const custom = { ...base, redaction: 'custom', redactionRules: rules };
  assert.equal((await view.call(alias, custom, 'reader')).status, 403);
  const masked = await (await view.call(alias, custom)).json() as any;
  assert.equal(masked.variablePreview.lines[0].values.samples, 12);
  assert.equal(masked.variablePreview.lines[0].values.id, '业务-1');
  assert.doesNotMatch(JSON.stringify(masked), /PRIVATE_SUBSCRIPTION|2026-12|"successes"|33\.33%/);
  const invalidRules = { ...rules, hide: ['id', 'unknown'] };
  assert.equal((await view.call(subscriptionsPath, { ...custom, redactionRules: invalidRules })).status, 400);
  assert.deepEqual(await (await view.call(subscriptionsPath)).json(), initial);
  await view.waitForAudit();
  assert.equal(view.changes(), before);
  assert.equal(view.alarm(), alarm);
  assert.doesNotMatch(JSON.stringify(view.stored.get('audit-log')), /PRIVATE_SUBSCRIPTION|samples|33\.33%|54\.17/);
});

test('redaction audits retain normalized rules and decisions only, with stable pagination across restart', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const path = alias + '?history=redaction';
  const template = { title: 'PRIVATE_TITLE {changes}', line: '{id} {status} {rule} {samples}', maxLines: 2 };
  const input = { action: 'preview_template', template, redaction: 'custom',
    redactionRules: { hide: ['through', 'id'], minimumSamples: 15, aliasPrefix: 'PRIVATE' },
    previewData: { source: 'custom', changes: [{ id: 'PRIVATE_SUB', code: 'REDRIVE_SUCCESS_LOW', transition: 'opened',
      through: '2026-12-11', current: { samples: 12345, successes: 4567 } }] } };
  for (const account of [null, 'reader']) {
    const status = account ? 403 : 401;
    assert.equal((await view.call(path, undefined, account)).status, status);
    assert.equal((await view.call(path + '&format=jsonl', undefined, account)).status, status);
    assert.equal((await view.call(alias, input, account)).status, status);
  }
  assert.equal(view.stored.has('redrive-redaction-audit'), false);
  const writes = view.changes();
  const preview = await (await view.call(alias, input)).json() as any;
  assert.match(preview.digest.body, /PRIVATE-1.*12345/);
  assert.equal((await view.call(alias, { ...input, redactionRules: { hide: ['PRIVATE_FIELD'] } })).status, 400);
  assert.equal((await view.call(subscriptionsPath, { ...input, action: 'validate_template', template: {} })).status, 200);
  assert.equal((await view.call(alias, { action: 'validate_template', template: null })).status, 200);
  const stored = view.stored.get('redrive-redaction-audit');
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE|12345|4567|2026-12|aliasPrefix|evidence|successes|digest|\{id\}/);
  assert.equal(view.stored.has('redrive-subscriptions'), false);
  await view.waitForAudit();
  view.restart();
  const page = await (await view.call(path + '&limit=2')).json() as any;
  assert.equal(page.nextBefore, 3);
  assert.deepEqual(page.entries.map((item: any) => item.outcome), ['valid', 'fallback']);
  assert.equal(page.entries[0].rule.level, 'strict');
  const file = await view.call(path + '&format=jsonl&limit=2');
  assert.equal(file.headers.get('X-Next-Before'), '3');
  assert.equal(file.headers.get('Cache-Control'), 'no-store, private');
  assert.match(file.headers.get('Content-Disposition')!, /redrive-redaction\.jsonl/);
  assert.deepEqual((await file.text()).trim().split('\n').map(line => JSON.parse(line)), page.entries);
  const rest = await (await view.call(path + '&before=3')).json() as any;
  assert.equal(rest.nextBefore, null);
  assert.deepEqual(rest.entries[0], { id: 2, at: view.time(), history: 'redaction', action: 'preview_template',
    outcome: 'rejected', source: null, rule: null });
  assert.deepEqual(rest.entries[1].rule, { level: 'custom', hide: ['id', 'through'], minimumSamples: 15, customAlias: true });
  assert.equal(rest.entries[1].source, 'custom');
  const filtered = await (await view.call(path + '&level=custom')).json() as any;
  assert.deepEqual(filtered.entries.map((item: any) => item.id), [3, 1]);
  assert.deepEqual(view.stored.get('redrive-redaction-audit'), stored);
  assert.equal(view.changes(), writes);
});

test('an unavailable rule audit prevents a raw preview and leaves no partial record', async context => {
  const view = fixture(context);
  const input = { action: 'preview_template', template: null, redaction: 'none' };
  view.failRedactionOnce();
  const failure = await view.call(subscriptionsPath, input);
  assert.equal(failure.status, 500);
  assert.doesNotMatch(await failure.text(), /daily|synthetic|variablePreview/);
  assert.equal(view.stored.has('redrive-redaction-audit'), false);
  assert.equal((await view.call(subscriptionsPath, input)).status, 200);
  const { entries } = await (await view.call(subscriptionsPath + '?history=redaction&level=none')).json() as any;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].outcome, 'previewed');
  assert.deepEqual(entries[0].rule.hide, []);
  await view.waitForAudit();
  const audit = (view.stored.get('audit-log') as any).entries.filter((item: any) => item.action === `POST ${subscriptionsPath}`);
  assert.deepEqual(audit.map((item: any) => item.status), [500, 200]);
});

test('admins can merge only equivalent report subscriptions and keep one normalized inbox copy across restart', async context => {
  const view = fixture(context), midnight = Date.parse('2026-12-13T00:00:00Z');
  view.stored.set('redrive-history', { version: 1, days: [
    { day: '2026-12-12', total: [10, 0, 0, 0, 0, 0], sources: { source: [10, 0, 0, 0, 0, 0] } },
  ] });
  view.restart();
  const policy = { action: 'subscribe', cadence: 'daily', minSuccessPercent: 80, minimumSamples: 1 };
  for (const id of ['primary', 'duplicate', 'different']) {
    assert.equal((await view.call(subscriptionsPath, { ...policy, id, ...(id === 'different' ? { minSuccessPercent: 90 } : {}) })).status, 200);
  }
  const merge = { action: 'merge_subscriptions', keep: 'primary', ids: ['duplicate', 'primary'] };
  const alias = subscriptionsPath.replace('/api/', '/api/v1/');
  assert.equal((await view.call(subscriptionsPath, merge, null)).status, 401);
  assert.equal((await view.call(alias, merge, 'reader')).status, 403);
  for (const invalid of [{ reason: 'extra' }, { ids: ['primary'] }, { ids: ['primary', 'primary'] }, { keep: 'different' },
    { ids: ['primary', 'different'] }, { ids: ['primary', 'missing'] }, { ids: ['primary', null] }]) {
    assert.equal((await view.call(alias, { ...merge, ...invalid })).status, 400);
  }
  await view.call(subscriptionsPath, { action: 'silence', id: 'duplicate', minutes: 10 });
  assert.equal((await view.call(alias, merge)).status, 400);
  await view.call(subscriptionsPath, { action: 'resume', id: 'duplicate' });
  await view.tick(midnight - view.time());
  const beforeMerge = await (await view.call(subscriptionsPath)).json() as any;
  assert.equal(beforeMerge.inbox.length, 1);
  assert.deepEqual(beforeMerge.inbox[0].changes.map((change: any) => change.id), ['primary', 'duplicate', 'different']);
  view.failSubscriptionOnce();
  assert.equal((await view.call(subscriptionsPath, merge)).status, 500);
  assert.deepEqual(await (await view.call(alias)).json(), beforeMerge);
  const merged = await (await view.call(alias, merge)).json() as any;
  assert.deepEqual(merged.subscriptions.map((item: any) => item.id), ['primary', 'different']);
  assert.deepEqual(merged.subscriptions[0], beforeMerge.subscriptions[0]);
  assert.deepEqual(merged.inbox[0].changes.map((change: any) => change.id), ['primary', 'different']);
  assert.doesNotMatch(merged.inbox[0].digest.body, /duplicate/);
  await view.waitForAudit();
  view.restart();
  assert.deepEqual(await (await view.call(subscriptionsPath)).json(), merged);
  const events = (view.stored.get('audit-log') as any).entries.filter((entry: any) => entry.action === `POST ${subscriptionsPath}`);
  assert.deepEqual(events.slice(-2).map((event: any) => event.status), [500, 200]);
  assert.doesNotMatch(JSON.stringify(events), /primary|duplicate|different/);
});

test('conflict previews require an admin and a matching snapshot before committing once across aliases and restarts', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const policy = { action: 'subscribe', cadence: 'daily', minSuccessPercent: 80 };
  const preview = { action: 'preview_merge', ids: ['west', 'east'], keep: 'east' };
  const apply = (expectedVersion: string) => ({ ...preview, action: 'resolve_merge', expectedVersion, confirmed: true });
  const read = async () => (await view.call(subscriptionsPath)).json();
  await view.call(subscriptionsPath, { ...policy, id: 'east' });
  await view.call(subscriptionsPath, { ...policy, id: 'west', minSuccessPercent: 90, mergeMinutes: 10 });
  const initial = await read();
  for (const body of [preview, apply('a'.repeat(64))]) {
    assert.equal((await view.call(alias, body, null)).status, 401);
    assert.equal((await view.call(subscriptionsPath, body, 'reader')).status, 403);
    assert.equal((await view.call(alias, { ...body, unknown: true })).status, 400);
  }
  const { plan } = await (await view.call(alias, preview)).json() as any;
  assert.match(plan.version, /^[a-f0-9]{64}$/);
  assert.deepEqual(plan.conflicts, [{ id: 'west', fields: ['minSuccessPercent', 'mergeMinutes'] }]);
  assert.deepEqual(plan.blockedBy, []);
  assert.equal(plan.resolution.keepRulesOf, 'east');
  assert.equal((await view.call(alias, { ...apply(plan.version), confirmed: false })).status, 400);
  assert.equal((await view.call(subscriptionsPath, apply('invalid'))).status, 400);
  assert.deepEqual(await read(), initial);
  await view.call(alias, { action: 'silence', id: 'west', minutes: 30 });
  const silenced = await read();
  const stale = await view.call(subscriptionsPath, apply(plan.version));
  assert.equal(stale.status, 409);
  const fresh = await stale.json() as any;
  assert.equal(fresh.stale, true);
  assert.notEqual(fresh.plan.version, plan.version);
  assert.equal(fresh.plan.resolution.silencedUntil, view.time() + 30 * 60_000);
  const confirmed = apply(fresh.plan.version);
  const history = alias + '?history=resolutions';
  assert.equal((await view.call(history, undefined, null)).status, 401);
  assert.equal((await view.call(history + '&format=jsonl', undefined, 'reader')).status, 403);
  const stalePage = await (await view.call(history)).json() as any;
  assert.deepEqual(stalePage.entries.map((event: any) => event.outcome), ['stale']);
  assert.equal(stalePage.entries[0].applied, null);
  view.failSubscriptionOnce();
  assert.equal((await view.call(alias, confirmed)).status, 500);
  assert.deepEqual(await read(), silenced);
  assert.deepEqual(await (await view.call(history)).json(), stalePage);
  const responses = await Promise.all([view.call(alias, confirmed), view.call(subscriptionsPath, confirmed)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const applied = await responses.find(response => response.ok)!.json() as any;
  const rejected = await responses.find(response => !response.ok)!.json() as any;
  assert.deepEqual(rejected.plan.blockedBy, ['selection_changed']);
  assert.equal(rejected.plan.resolution, null);
  assert.equal(applied.subscriptions.length, 1);
  assert.equal(applied.subscriptions[0].minSuccessPercent, 80);
  assert.equal(applied.subscriptions[0].mergeMinutes, 10);
  assert.equal(applied.subscriptions[0].silencedUntil, fresh.plan.resolution.silencedUntil);
  await view.waitForAudit();
  view.restart();
  assert.deepEqual((await read() as any).subscriptions, applied.subscriptions);
  const records = await (await view.call(history)).json() as any;
  assert.deepEqual(records.entries.map((entry: any) => entry.outcome), ['stale', 'applied', 'stale']);
  assert.deepEqual(records.entries[0].blockedBy, ['selection_changed']);
  const committed = records.entries[1];
  assert.equal(committed.planVersion, fresh.plan.version);
  assert.deepEqual(committed.fields, ['minSuccessPercent', 'mergeMinutes', 'silencedUntil']);
  assert.deepEqual(committed.applied, { mergeMinutes: 10, silencedUntil: fresh.plan.resolution.silencedUntil,
    retainedReports: 0, pending: 0, nextPushAt: null, deduplicated: 0 });
  const file = await view.call(history + '&format=jsonl&planVersion=' + fresh.plan.version);
  assert.match(file.headers.get('Content-Disposition')!, /redrive-resolutions\.jsonl/);
  assert.deepEqual((await file.text()).trim().split('\n').map(line => JSON.parse(line)), records.entries.slice(1));
  assert.doesNotMatch(JSON.stringify(view.stored.get('redrive-merge-resolutions')), /east|west|PRIVATE|expectedVersion/);
  const audit = (view.stored.get('audit-log') as any).entries.filter((event: any) => event.action === `POST ${subscriptionsPath}`);
  assert.deepEqual(audit.slice(-4).map((event: any) => event.status), [409, 500, 200, 409]);
  assert.doesNotMatch(JSON.stringify(audit), /east|west|silencedUntil|expectedVersion/);
});

test('confirmation cannot override incompatible scopes or expose the underlying source', async context => {
  const view = fixture(context), policy = { action: 'subscribe', cadence: 'daily', minSuccessPercent: 80 };
  await view.call(subscriptionsPath, { ...policy, id: 'all' });
  await view.call(subscriptionsPath, { ...policy, id: 'one', sourceId: 'PRIVATE_SOURCE' });
  const initial = structuredClone(view.stored.get('redrive-subscriptions'));
  const preview = { action: 'preview_merge', ids: ['all', 'one'], keep: 'all' };
  const { plan } = await (await view.call(subscriptionsPath, preview)).json() as any;
  assert.deepEqual(plan.blockedBy, ['scope_mismatch']);
  assert.equal(plan.resolution, null);
  const blocked = await view.call(subscriptionsPath, { ...preview, action: 'resolve_merge', confirmed: true, expectedVersion: plan.version });
  assert.equal(blocked.status, 409);
  const response = await blocked.json() as any;
  assert.equal(response.stale, false);
  assert.deepEqual(response.plan, plan);
  const { entries } = await (await view.call(subscriptionsPath + '?history=resolutions')).json() as any;
  assert.deepEqual(entries, [{ id: 1, at: view.time(), history: 'resolutions', outcome: 'blocked', planVersion: plan.version,
    selected: 2, fields: ['sourceId'], blockedBy: ['scope_mismatch'], applied: null }]);
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE/);
  assert.deepEqual(view.stored.get('redrive-subscriptions'), initial);
});

test('template validation previews safe defaults without changing the saved template or exposing invalid variables', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const template = { title: '原模板 {changes}', line: '{id} {status} {code} {successRate} {delta}', maxLines: 3, missing: '无对照' };
  const action = 'validate_template';
  const check = { action, template: { ...template, title: 'PRIVATE {sourceSecret}' } };
  assert.equal((await view.call(alias, check, null)).status, 401);
  assert.equal((await view.call(subscriptionsPath, check, 'reader')).status, 403);
  assert.equal((await view.call(alias, { ...check, save: true })).status, 400);
  assert.equal((await view.call(subscriptionsPath, { action: 'set_template', template })).status, 200);
  const stored = structuredClone(view.stored.get('redrive-subscriptions'));
  const invalid = await (await view.call(alias, check)).json() as any;
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.issues[0], { field: 'title', code: 'unknown_variable', offset: 8 });
  assert.ok(invalid.allowedVariables.line.includes('delta'));
  assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE|sourceSecret/);
  assert.match(invalid.digest.title, /^重投告警/);
  assert.equal(invalid.template.line, template.line);
  const repaired = await (await view.call(subscriptionsPath, { action, template: invalid.template })).json() as any;
  assert.equal(repaired.valid, true);
  assert.deepEqual(repaired.issues, []);
  assert.deepEqual(repaired.digest, invalid.digest);
  const strict = await view.call(alias, { ...check, action: 'set_template' });
  assert.equal(strict.status, 400);
  assert.doesNotMatch(await strict.text(), /PRIVATE|sourceSecret/);
  await view.waitForAudit();
  assert.deepEqual(view.stored.get('redrive-subscriptions'), stored);
  assert.doesNotMatch(JSON.stringify(view.stored.get('audit-log')), /PRIVATE|sourceSecret|无对照/);
  view.restart();
  assert.deepEqual((await (await view.call(alias)).json() as any).template, template);
});

test('template previews and validation share custom data without writing it to the coordinator or audit records', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const template = { title: '{subscriptions} 份', line: '{id} {status} {code} {successRate} {delta}', maxLines: 3 };
  const row = { id: 'PRIVATE_TEST', code: 'REDRIVE_SUCCESS_DROP', transition: 'opened', through: '2026-12-11',
    current: { samples: 10, successes: 3 }, previous: { samples: 6, successes: 4 } };
  const input = { action: 'preview_template', template, redaction: 'none', previewData: { source: 'custom', changes: [row] } };
  const before = await (await view.call(subscriptionsPath)).json();
  const alarm = view.alarm(), writes = view.changes();
  for (const path of [alias, subscriptionsPath]) {
    assert.equal((await view.call(path, input, null)).status, 401);
    assert.equal((await view.call(path, input, 'reader')).status, 403);
    assert.equal((await view.call(path, { ...input, action: 'set_template' })).status, 400);
    const invalid = await view.call(path, { ...input, previewData: { source: 'custom', changes: [{ ...row, url: 'PRIVATE' }] } });
    assert.equal(invalid.status, 400);
    assert.doesNotMatch(await invalid.text(), /PRIVATE/);
  }
  const preview = await (await view.call(alias, input)).json() as any;
  assert.equal(preview.digest.body, 'PRIVATE_TEST 触发 REDRIVE_SUCCESS_DROP 30% -36.67 个百分点');
  assert.equal(preview.variablePreview.lines[0].values.through, row.through);
  const validation = await (await view.call(subscriptionsPath, { ...input, action: 'validate_template',
    template: { ...template, title: '{unsupported}' } })).json() as any;
  assert.equal(validation.valid, false);
  assert.deepEqual(validation.variablePreview, preview.variablePreview);
  assert.deepEqual(await (await view.call(alias)).json(), before);
  await view.waitForAudit();
  assert.equal(view.changes(), writes);
  assert.equal(view.alarm(), alarm);
  assert.doesNotMatch(JSON.stringify([...view.stored]), /PRIVATE_TEST|unsupported|36\.67 个百分点/);
});

test('delayed digest reports use the actual opening period and saved missing-value text across alarm retries', async context => {
  const view = fixture(context), alias = subscriptionsPath.replace('/api/', '/api/v1/');
  const midnight = Date.parse('2026-12-13T00:00:00Z');
  view.stored.set('redrive-history', { version: 1, days: [
    { day: '2026-12-12', total: [10, 0, 0, 0, 0, 0], sources: { source: [10, 0, 0, 0, 0, 0] } },
  ] });
  view.restart();
  const template = { title: '{changes} 项', line: '{id} {status} {rule} {samples} {successRate} {delta}', missing: '无对照', maxLines: 1 };
  assert.equal((await view.call(alias, { action: 'set_template', template })).status, 200);
  assert.equal((await view.call(alias, { action: 'subscribe', id: 'ops', cadence: 'daily', minSuccessPercent: 80, mergeMinutes: 5 })).status, 200);
  await view.tick(midnight - view.time());
  const pending = { action: 'preview_template', template, redaction: 'none', previewData: { source: 'pending' } };
  const saved = structuredClone(view.stored.get('redrive-subscriptions'));
  const alarm = view.alarm();
  const preview = await (await view.call(alias, pending)).json() as any;
  assert.equal(preview.variablePreview.source, 'pending');
  assert.equal(preview.variablePreview.lines[0].values.successRate, '0%');
  assert.deepEqual(view.stored.get('redrive-subscriptions'), saved);
  assert.equal(view.alarm(), alarm);
  view.failSubscriptionOnce();
  await view.tick(5 * 60_000);
  const read = async () => (await (await view.call(alias)).json() as any);
  assert.deepEqual((await read()).inbox, []);
  await view.tick(60_000);
  const { inbox } = await read();
  assert.equal(inbox.length, 1);
  assert.deepEqual(inbox[0].changes[0].evidence, { samples: 10, successes: 0, deltaPercentagePoints: null });
  assert.equal(inbox[0].digest.body, 'ops 触发 成功率过低 10 0% 无对照');
  assert.deepEqual(inbox[0].digest.fallbacks, [{ line: 1, variables: ['delta'] }]);
  await view.call(alias, { action: 'set_template', template: null });
  await view.waitForAudit();
  view.restart();
  assert.deepEqual((await read()).inbox, inbox);
  assert.equal((await view.call(subscriptionsPath, pending)).status, 400);
  const replay = await (await view.call(subscriptionsPath, { ...pending,
    previewData: { source: 'inbox', deliveredAt: inbox[0].deliveredAt } })).json() as any;
  assert.equal(replay.variablePreview.source, 'inbox');
  assert.equal(replay.deliveredAt, inbox[0].deliveredAt);
  assert.deepEqual(replay.digest, preview.digest);
  assert.deepEqual(replay.digest, inbox[0].digest);
  assert.deepEqual((await read()).inbox, inbox);
});

test('silenced subscriptions merge due changes once across paused alarms, failed commits and explicit resumes', async context => {
  const view = fixture(context);
  const midnight = Date.parse('2026-12-13T00:00:00Z'), due = midnight + 10 * 60_000, until = due + 30 * 60_000;
  view.stored.set('scheduler', { ...createSchedulerState(view.time()), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  view.stored.set('redrive-history', { version: 1, days: [
    { day: '2026-12-12', total: [10, 1, 0, 0, 0, 0], sources: { source: [10, 1, 0, 0, 0, 0] } },
  ] });
  view.dropAlarm();
  view.restart();
  const read = async () => (await (await view.call(subscriptionsPath)).json() as any);
  const policy = { action: 'subscribe', minSuccessPercent: 80, cadence: 'daily' };
  const mute = { action: 'silence', minutes: 730, id: 'all' };
  const alias = subscriptionsPath.replace('/api/', '/api/v1/');
  for (const [id, mergeMinutes] of [['all', 5], ['source', 10], ['manual', 0]]) {
    assert.equal((await view.call(subscriptionsPath, { ...policy, id, mergeMinutes })).status, 200);
  }
  assert.equal((await view.call(alias, mute, 'reader')).status, 403);
  assert.equal((await view.call(alias, { ...mute, minutes: 0 })).status, 400);
  assert.equal((await view.call(alias, mute)).status, 200);
  assert.equal((await view.call(alias, { ...mute, id: 'manual', minutes: 750 })).status, 200);
  assert.equal(view.alarm(), midnight);
  await view.step();
  const queued = await read();
  assert.deepEqual(queued.inbox, []);
  assert.deepEqual(queued.subscriptions.map((item: any) => item.nextPushAt), [due, due, due + 20 * 60_000]);
  assert.ok(queued.subscriptions.every((item: any) => item.reports.length === 1 && item.pending.length === 1));
  await view.waitForAudit();
  view.dropAlarm();
  view.restart();
  assert.deepEqual(await read(), queued);
  assert.equal(view.alarm(), due);
  const before = view.queries.length;
  view.failSubscriptionOnce();
  await view.step();
  assert.equal(view.alarm(), due + 60_000);
  assert.deepEqual((view.stored.get('redrive-subscriptions') as any).inbox, []);
  await view.step();
  assert.equal(view.queries.length, before);
  const delivered = await read();
  assert.equal(delivered.inbox.length, 1);
  assert.deepEqual(delivered.inbox[0].changes.map((item: any) => item.id), ['all', 'source']);
  assert.equal(delivered.inbox[0].deliveredAt, due + 60_000);
  assert.equal(view.alarm(), due + 20 * 60_000);
  const resume = { action: 'resume', id: 'manual' };
  view.failSubscriptionOnce();
  assert.equal((await view.call(alias, resume)).status, 500);
  assert.deepEqual(await read(), delivered);
  assert.equal((await view.call(alias, resume)).status, 200);
  assert.ok(view.alarm()! <= view.time() + 1000);
  await view.step();
  view.restart();
  const final = await read();
  assert.equal(final.inbox.length, 2);
  assert.deepEqual(final.inbox[0].changes.map((item: any) => item.id), ['manual']);
  assert.ok(final.subscriptions.every((item: any) => item.nextPushAt === null));
  assert.doesNotMatch(JSON.stringify(final.inbox), /PRIVATE|\.invalid|sourceId/);
  assert.equal((await view.call(alias, resume)).status, 200);
  await view.tick(1000);
  assert.deepEqual((await read()).inbox, final.inbox);
});

test('alarms deliver final redrive outcomes once across quota pauses, failed inbox commits and restarts', async context => {
  const view = fixture(context);
  const midnight = Date.parse('2026-12-13T00:00:00Z');
  const until = midnight + 120_000;
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  view.restart();
  const policy = { action: 'subscribe', id: 'daily', minSuccessPercent: 90, cadence: 'daily', minimumSamples: 2 };
  await view.call(subscriptionsPath, policy);
  const read = async () => (await (await view.call(subscriptionsPath)).json() as any).subscriptions[0];
  assert.equal((await read()).nextAt, midnight);
  seedDeadLetters(view, 'source', 3);
  view.sqlite.exec("UPDATE source_change_outbox SET counts='invalid' WHERE id=1");
  await view.tick(1000);
  assert.deepEqual((await read()).reports, []);
  view.stored.set('scheduler', { ...createSchedulerState(view.time()), quotaPausedUntil: until });
  view.dropAlarm();
  await view.waitForAudit();
  view.restart();
  assert.deepEqual((await read()).reports, []);
  assert.equal(view.alarm(), midnight);
  const before = view.queries.length;
  view.failSubscriptionOnce();
  await view.step();
  assert.equal(view.alarm(), midnight + 60_000);
  assert.deepEqual((view.stored.get('redrive-subscriptions') as any).subscriptions[0].reports, []);
  await view.step();
  assert.equal(view.queries.length, before);
  assert.equal(view.alarm(), until);
  view.restart();
  const delivered = await read();
  assert.equal(delivered.reports.length, 1);
  assert.deepEqual(delivered.reports[0].current, { samples: 3, successes: 2, successRate: 2 / 3 });
  assert.equal(delivered.reports[0].scheduledAt, midnight);
  assert.equal(delivered.reports[0].generatedAt, midnight + 60_000);
  assert.deepEqual(delivered.reports[0].events, [{ code: 'REDRIVE_SUCCESS_LOW', transition: 'opened' }]);
  assert.doesNotMatch(JSON.stringify(delivered), /PRIVATE|deliveryId|\.invalid|counts/);
  await view.call(subscriptionsPath, policy);
  await view.tick(60_000);
  assert.deepEqual(await read(), delivered);
  seedDeadLetters(view, 'healthy', 3);
  view.restart();
  await view.tick(60_000);
  await view.tick(midnight + 86_400_000 - view.time());
  const recovered = await read();
  assert.equal(recovered.reports.length, 2);
  assert.deepEqual(recovered.reports[0].events, [{ code: 'REDRIVE_SUCCESS_LOW', transition: 'recovered' }]);
  assert.deepEqual(recovered.activeAlerts, []);
});

test('daily redrive caps survive restart, skip the saturated front page and do not delay normal inbox traffic', async context => {
  const view = fixture(context);
  const budget = async () => await (await view.call(budgetPath)).json() as any;
  const delivered = () => view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NOT NULL').get()!.n;
  seedDeadLetters(view, 'source', 25);
  seedDeadLetters(view, '__proto__', 1);
  await view.tick(1000);
  assert.equal(delivered(), SOURCE_REDRIVE_SOURCE_LIMIT);
  const first = await budget();
  assert.equal(first.globalUsed, SOURCE_REDRIVE_SOURCE_LIMIT);
  assert.equal(first.sources[0].blockedUntil, null);
  assert.equal(first.sources[0].nextAllowedAt, first.resetsAt);
  assert.equal(first.sources[0].circuit, 'closed');
  assert.equal(first.sources[0].remaining, 0);
  assert.equal((await view.call(budgetPath + '?limit=2')).status, 400);
  for (const query of ['sourceId=', 'sourceId=bad%20id', 'sourceId=source&sourceId=other', 'sourceId=source&extra=1']) {
    assert.equal((await view.call(`${budgetPath}?${query}`)).status, 400);
  }
  const before = view.changes();
  const refused = await view.call(`${deadLetterPath}/replay`, { deliveryId: 4, confirmed: true });
  assert.equal(refused.status, 429);
  assert.equal(Number(refused.headers.get('Retry-After')), (first.resetsAt - view.time()) / 1000);
  assert.equal(view.changes(), before);
  await view.tick(1000);
  assert.equal(delivered(), SOURCE_REDRIVE_SOURCE_LIMIT + 1);
  const second = await budget();
  assert.equal(second.sources.find((entry: any) => entry.sourceId === '__proto__').used, 1);
  const selected = await (await view.call(`${budgetPath}?sourceId=__proto__`)).json() as any;
  assert.deepEqual(selected.adaptation, second.adaptation);
  assert.deepEqual(selected.sources, second.sources.filter((entry: any) => entry.sourceId === '__proto__'));
  assert.deepEqual((await (await view.call(`${budgetPath}?sourceId=missing`)).json() as any).sources, []);
  assert.doesNotMatch(JSON.stringify(second), /PRIVATE|\.invalid|counts/);
  assert.ok(view.alarm()! > view.time() + 1000);
  await view.waitForAudit();
  view.restart();
  assert.deepEqual(await budget(), second);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  assert.equal(delivered(), SOURCE_REDRIVE_SOURCE_LIMIT + 2);
  assert.equal((await budget()).globalUsed, second.globalUsed);
});

test('manual and scheduled redrives share the expanded global limit, including at UTC rollover', async context => {
  const view = fixture(context);
  const budget = async () => await (await view.call('/api/v1/subs/changes/redrive-budget')).json() as any;
  const count = SOURCE_REDRIVE_MAX_GLOBAL_LIMIT + 2;
  for (let index = 0; index < count; index++) seedDeadLetters(view, `s-${index}`, 1);
  const replay = (deliveryId: number) => view.call(`${deadLetterPath}/replay`, { deliveryId, confirmed: true });
  assert.equal((await replay(1)).status, 200);
  await view.tick(1000);
  const full = await budget();
  assert.equal(full.adaptation.baseline, SOURCE_REDRIVE_GLOBAL_LIMIT);
  assert.equal(full.adaptation.tier, 'expanded');
  assert.equal(full.adaptation.samples, 12);
  assert.equal(full.adaptation.successRate, 1);
  assert.deepEqual(full.adaptation.effect, {
    before: { samples: 12, successes: 12, successRate: 1 },
    after: { samples: 12, successes: 12, successRate: 1 }, deltaPercentagePoints: 0, verdict: 'unchanged',
  });
  assert.ok(full.sources.every((source: any) => source.effect.before.samples === 1 && !source.effect.after.samples));
  assert.equal(full.globalUsed, SOURCE_REDRIVE_MAX_GLOBAL_LIMIT);
  assert.equal(full.globalLimit, SOURCE_REDRIVE_MAX_GLOBAL_LIMIT);
  assert.equal(full.remaining, 0);
  assert.ok(full.sources.every((source: any) => source.blockedUntil === null && source.nextAllowedAt === full.resetsAt));
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NULL').get()!.n, 2);
  view.restart();
  const denied = await replay(count);
  assert.equal(denied.status, 429);
  assert.equal((await denied.json() as any).retryAt, full.resetsAt);
  await view.tick(full.resetsAt - view.time() - 1);
  assert.equal((await budget()).remaining, 0);
  await view.tick(1);
  const fresh = await budget();
  assert.notEqual(fresh.day, full.day);
  assert.equal(fresh.globalUsed, 2);
  assert.equal(fresh.sources.filter((source: any) => source.used).length, 2);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NOT NULL').get()!.n, count);
});

test('one source earns and spends a larger daily allowance across midnight and coordinator restarts', async context => {
  const view = fixture(context);
  seedDeadLetters(view, 'source', 15);
  const budget = async () => (await (await view.call(budgetPath)).json() as any);
  await view.tick(1000);
  const first = await budget();
  assert.equal(first.sources[0].tier, 'collecting');
  assert.equal(first.sources[0].samples, 3);
  assert.equal(first.sources[0].limit, SOURCE_REDRIVE_SOURCE_LIMIT);
  view.restart();
  await view.tick(first.resetsAt - view.time());
  const next = await budget();
  assert.equal(next.sources[0].used, 3);
  assert.equal(next.sources[0].samples, 6);
  assert.equal(next.sources[0].limit, SOURCE_REDRIVE_MAX_SOURCE_LIMIT);
  assert.equal(next.sources[0].remaining, 3);
  view.restart();
  await view.tick(1000);
  const expanded = await budget();
  assert.equal(expanded.sources[0].used, SOURCE_REDRIVE_MAX_SOURCE_LIMIT);
  assert.equal(expanded.sources[0].successes, 9);
  assert.equal(expanded.sources[0].effect.before.samples, 6);
  assert.equal(expanded.sources[0].effect.after.samples, 3);
  assert.equal(expanded.sources[0].effect.verdict, 'insufficient');
  const delivery = await (await view.call('/api/subs/changes/delivery?sourceId=source')).json() as any;
  assert.deepEqual(delivery.deliveries[0].redrivePolicy, { globalAdaptive: true, sourceAdaptive: true });
  assert.equal(expanded.sources[0].nextAllowedAt, expanded.resetsAt);
  const replay = await view.call(`${deadLetterPath}/replay`, { deliveryId: 10, confirmed: true });
  assert.equal(replay.status, 429);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NULL').get()!.n, 6);
});

test('a rolled-back requeue batch reduces the budget without refunding reservations or blocking ordinary delivery', async context => {
  const view = fixture(context);
  for (let index = 0; index < 16; index++) seedDeadLetters(view, `failed-${index}`, 1);
  view.sqlite.exec(`CREATE TRIGGER fail_requeue BEFORE DELETE ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'rolled_back'); END`);
  await view.tick(1000);
  view.sqlite.exec('DROP TRIGGER fail_requeue');
  view.restart();
  const budget = async () => (await (await view.call(budgetPath)).json() as any);
  const reduced = await budget();
  assert.equal(reduced.adaptation.tier, 'restricted');
  assert.equal(reduced.globalLimit, 12);
  assert.equal(reduced.globalUsed, 16);
  assert.equal(reduced.remaining, 0);
  assert.equal(reduced.adaptation.effect.before.samples, 12);
  assert.equal(reduced.adaptation.effect.before.successRate, 0);
  assert.equal(reduced.adaptation.effect.after.samples, 0);
  assert.ok(reduced.sources.every((source: any) => source.samples === 1 && source.successRate === 0));
  const denied = await view.call(`${deadLetterPath}/replay`, { deliveryId: 1, confirmed: true });
  assert.equal(denied.status, 429);
  assert.equal((await denied.json() as any).retryAt, reduced.resetsAt);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  await view.tick(60_000);
  assert.deepEqual(await budget(), reduced);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NULL').get()!.n, 16);
  await view.tick(reduced.resetsAt - view.time());
  view.restart();
  const recovered = await budget();
  assert.equal(recovered.adaptation.effect.verdict, 'improved');
  assert.equal(recovered.adaptation.effect.deltaPercentagePoints, 100);
  assert.deepEqual(recovered.adaptation.effect.after, { samples: 12, successes: 12, successRate: 1 });
  assert.ok(recovered.sources.every((source: any) => source.effect.after.samples === 0));
  const priorWrites = view.changes();
  const report = await (await view.call('/api/v1/subs/changes/redrive-budget/report?days=1')).json() as any;
  assert.equal(report.previous.totals.before.samples, 16);
  assert.equal(report.previous.totals.before.successes, 0);
  assert.equal(report.current.totals.after.samples, 12);
  assert.deepEqual(report.trend.overall, { verdict: 'improved', deltaPercentagePoints: 100 });
  assert.equal(report.trend.adaptive.verdict, 'insufficient');
  const source = await (await view.call(`${reportPath}?days=2&sourceId=failed-1`)).json() as any;
  assert.equal(source.current.totals.before.samples, 2);
  assert.equal(source.current.totals.before.successes, 1);
  assert.equal(source.current.totals.after.samples, 0);
  assert.equal((await view.call(`${reportPath}?through=2026-12-12&days=15`)).status, 400);
  assert.equal((await view.call(`${reportPath}?days=1&days=1`)).status, 400);
  assert.equal(view.changes(), priorWrites);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|failed-|\.invalid|deliveryId|counts/);
  view.restart();
  assert.deepEqual(await (await view.call(`${reportPath}?days=1`)).json(), report);
});

test('delayed receipts retain the policy of their original reservation even after restart and threshold crossing', async context => {
  const view = fixture(context);
  for (let index = 0; index < 8; index++) seedDeadLetters(view, `deferred-${index}`, 1);
  view.sqlite.exec("UPDATE source_change_outbox SET failure='DEAD_LETTER_ACK_UNAVAILABLE' WHERE id=8");
  view.sqlite.exec("UPDATE source_change_outbox SET counts='invalid' WHERE id<=6");
  view.failInboxOnce();
  await view.tick(1000);
  const budget = async () => (await (await view.call(budgetPath)).json() as any).adaptation;
  const pending = await budget();
  assert.equal(pending.tier, 'restricted');
  assert.equal(pending.effect.before.samples, 6);
  assert.equal(pending.effect.after.samples, 0);
  const report = async () => (await (await view.call(`${reportPath}?days=1`)).json() as any).current.totals;
  assert.equal((await report()).samples, 6);
  assert.equal(view.sqlite.prepare('SELECT redrive_policy FROM source_change_outbox WHERE id=8').get()!.redrive_policy, 0);
  view.restart();
  await view.tick(30_000);
  const complete = await budget();
  assert.deepEqual(complete.effect.before, { samples: 8, successes: 2, successRate: 0.25 });
  assert.equal(complete.effect.after.samples, 0);
  assert.deepEqual((await report()).before, { samples: 8, successes: 2, successRate: 0.25 });
  seedDeadLetters(view, 'new-source', 1);
  view.restart();
  await view.tick(1000);
  assert.equal((await budget()).effect.after.successes, 1);
  assert.equal((await report()).after.successes, 1);
  const delivery = await (await view.call('/api/subs/changes/delivery?sourceId=new-source')).json() as any;
  assert.deepEqual(delivery.deliveries[0].redrivePolicy, { globalAdaptive: true, sourceAdaptive: false });
});

test('one failed history write retries the committed outcome and budget together without repeating delivery', async context => {
  const view = fixture(context);
  seedDeadLetters(view, 'source', 3);
  view.failReportOnce();
  await view.tick(1000);
  assert.equal((view.stored.get('sync-observations') as any).redriveBudget.outcomes.length, 3);
  assert.equal((view.stored.get('redrive-history') as any).days.length, 1);
  view.restart();
  await view.tick(60_000);
  const report = await (await view.call(reportPath)).json() as any;
  assert.equal(report.current.totals.samples, 3);
  assert.equal(report.current.totals.successes, 3);
  assert.equal((view.stored.get('sync-observations') as any).changes.length, 3);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NOT NULL').get()!.n, 3);
  await view.tick(30 * 86_400_000);
  assert.deepEqual((view.stored.get('redrive-history') as any).days, []);
});

test('a restricted source cannot spend a second slot while unrelated sources still process redrives', async context => {
  const view = fixture(context);
  seedDeadLetters(view, 'source', 4);
  seedDeadLetters(view, 'other', 2);
  view.stored.set('sync-observations', { redriveBudget: { day: '2026-12-11', sources: {
    source: { used: 1, outcomes: Array(6).fill(false), lastOutcomeAt: view.time() - 86_400_000 },
  } } });
  view.restart();
  await view.tick(1000);
  const budget = await (await view.call(budgetPath)).json() as any;
  const [other, source] = budget.sources;
  assert.equal(budget.globalUsed, 3);
  assert.equal(budget.adaptation.samples, 3);
  assert.equal(other.successes, 2);
  assert.equal(other.limit, 3);
  assert.equal(source.used, 1);
  assert.equal(source.limit, 1);
  assert.equal(source.samples, 7);
  assert.equal(source.successes, 1);
  assert.equal(source.effect.before.samples, 0);
  assert.equal(source.effect.after.samples, 1);
  assert.equal(budget.adaptation.effect.before.samples, 3);
  const delivery = await (await view.call('/api/subs/changes/delivery?sourceId=source')).json() as any;
  assert.deepEqual(delivery.deliveries[0].redrivePolicy, { globalAdaptive: false, sourceAdaptive: true });
  assert.equal(source.nextAllowedAt, budget.resetsAt);
  assert.equal((await view.call(`${deadLetterPath}/replay`, { deliveryId: 2, confirmed: true })).status, 429);
});

test('quarantine and final delivery failure count once per redrive while intermediate retries only affect the circuit', async context => {
  const view = fixture(context);
  seedDeadLetters(view, 'source', 2);
  view.sqlite.exec("UPDATE source_change_outbox SET counts='invalid' WHERE id=1");
  view.failInboxOnce();
  await view.tick(1000);
  const budget = async () => (await (await view.call(budgetPath)).json() as any);
  const pending = await budget();
  assert.equal(pending.adaptation.samples, 1);
  assert.equal(pending.sources[0].samples, 1);
  assert.equal(pending.sources[0].circuit, 'open');
  view.sqlite.exec("UPDATE source_change_outbox SET attempts=7 WHERE failure='INBOX_UNAVAILABLE'");
  view.failInboxOnce();
  await view.tick(30_000);
  const failed = await budget();
  assert.equal(failed.adaptation.samples, 2);
  assert.equal(failed.adaptation.successes, 0);
  assert.equal(failed.sources[0].samples, 2);
  assert.equal(failed.sources[0].used, 2);
  assert.doesNotMatch(JSON.stringify(failed), /counts|PRIVATE|outcomes/);
});

test('budget reservation fails closed, and two failed transactions open a durable source circuit with one half-open slot', async context => {
  const view = fixture(context);
  const budget = async () => await (await view.call(budgetPath)).json() as any;
  const replay = () => view.call(`${deadLetterPath}/replay`, { deliveryId: 1, confirmed: true });
  seedDeadLetters(view, 'source', 2, view.time() + SOURCE_REDRIVE_CIRCUIT_MS);
  const before = view.changes();
  view.failReservationOnce();
  assert.equal((await replay()).status, 500);
  assert.equal((await budget()).globalUsed, 0);
  assert.equal(view.changes(), before);
  view.sqlite.exec(`CREATE TRIGGER fail_redrive BEFORE DELETE ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'rolled_back'); END`);
  for (const attempts of [1, 2]) {
    assert.equal((await replay()).status, 503);
    const current = await budget();
    assert.equal(current.globalUsed, attempts);
    assert.equal(current.sources[0].failures, attempts);
    assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox').get()!.n, 2);
  }
  view.sqlite.exec('DROP TRIGGER fail_redrive');
  const opened = (await budget()).sources[0];
  assert.equal(opened.circuit, 'open');
  assert.equal(opened.blockedUntil, view.time() + SOURCE_REDRIVE_CIRCUIT_MS);
  assert.equal(opened.nextAllowedAt, opened.blockedUntil);
  await view.waitForAudit();
  view.restart();
  assert.equal((await replay()).status, 429);
  seedDeadLetters(view, 'other', 1);
  await view.tick(SOURCE_REDRIVE_CIRCUIT_MS - 1);
  assert.equal(view.sqlite.prepare("SELECT COUNT(*) AS n FROM source_change_outbox WHERE source_id='other' AND delivered_at IS NOT NULL").get()!.n, 1);
  assert.equal((await replay()).headers.get('Retry-After'), '1');
  await view.tick(1);
  const closed = (await budget()).sources.find((entry: any) => entry.sourceId === 'source');
  assert.equal(closed.circuit, 'closed');
  assert.equal(closed.failures, 0);
  assert.equal(closed.used, 3);
  assert.equal(view.sqlite.prepare("SELECT COUNT(*) AS n FROM source_change_outbox WHERE source_id='source' AND delivered_at IS NULL").get()!.n, 1);
});

test('ordinary same-source delivery failures and successes leave a manual redrive circuit untouched', async context => {
  const view = fixture(context);
  const budget = async () => (await (await view.call(budgetPath)).json() as any).sources[0];
  seedDeadLetters(view, 'source', 2, view.time() + 3_600_000);
  view.failInboxOnce();
  const replay = await view.call(`${deadLetterPath}/replay`, { deliveryId: 1, confirmed: true });
  assert.equal(replay.status, 200);
  assert.equal((await budget()).failures, 1);
  assert.equal((await budget()).samples, 0);
  const [pending] = (await (await view.call('/api/subs/changes/delivery')).json() as any).deliveries;
  assert.equal(pending.automaticRedriveAttempts, 0);
  assert.equal(pending.failure, 'INBOX_UNAVAILABLE');
  await view.waitForAudit();
  view.restart();
  view.failInboxOnce();
  await view.tick(30_000);
  const opened = await budget();
  assert.equal(opened.circuit, 'open');
  assert.equal(opened.used, 1);
  assert.equal(opened.samples, 0);
  await view.tick(60_000);
  assert.equal((await budget()).circuit, 'closed');
  assert.equal((await budget()).successes, 1);
  view.sqlite.exec(`CREATE TRIGGER fail_redrive BEFORE DELETE ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'rolled_back'); END`);
  assert.equal((await view.call(`${deadLetterPath}/replay`, { deliveryId: 2, confirmed: true })).status, 503);
  view.sqlite.exec('DROP TRIGGER fail_redrive');
  const prior = await budget();
  assert.equal(prior.failures, 1);
  assert.equal(prior.nextAllowedAt, null);
  view.failInboxOnce();
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  assert.deepEqual(await budget(), prior);
  await view.tick(30_000);
  assert.deepEqual(await budget(), prior);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NOT NULL').get()!.n, 2);
});

test('a delayed first alarm after UTC rollover still admits only one half-open probe', async context => {
  const view = fixture(context);
  const midnight = Date.parse('2026-12-13T00:00:00Z');
  const blockedUntil = midnight + 60_000;
  const attempt = blockedUntil - SOURCE_REDRIVE_CIRCUIT_MS;
  await view.tick(attempt - view.time());
  seedDeadLetters(view, 'source', 3);
  view.stored.set('sync-observations', { redriveBudget: { day: '2026-12-12', globalUsed: 2,
    sources: { source: { used: 2, failures: 2, blockedUntil, lastAttemptAt: attempt } } } });
  view.restart();
  await view.tick(blockedUntil - view.time() + 1000);
  const budget = await (await view.call(budgetPath)).json() as any;
  assert.equal(budget.globalUsed, 1);
  assert.equal(budget.sources[0].circuit, 'closed');
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NULL').get()!.n, 2);
  await view.tick(1000);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE delivered_at IS NULL').get()!.n, 0);
});

test('an open circuit crosses midnight, admits one probe, and reopens on an inbox failure without losing the receipt watermark', async context => {
  const view = fixture(context);
  const tomorrow = Date.parse('2026-12-13T00:00:00Z');
  await view.tick(tomorrow - view.time() - 60_000);
  seedDeadLetters(view, 'source', 3);
  const until = view.time() + SOURCE_REDRIVE_CIRCUIT_MS;
  view.stored.set('sync-observations', { redriveBudget: { day: '2026-12-12', globalUsed: 2,
    sources: { source: { used: 2, failures: 2, blockedUntil: until, lastAttemptAt: view.time() } } } });
  view.restart();
  const budget = async () => await (await view.call(budgetPath)).json() as any;
  await view.tick(60_000);
  assert.equal((await budget()).sources[0].circuit, 'open');
  assert.equal((await budget()).globalUsed, 0);
  view.failInboxOnce();
  await view.tick(until - view.time());
  const failed = await budget();
  assert.equal(failed.globalUsed, 1);
  assert.equal(failed.sources[0].blockedUntil, view.time() + SOURCE_REDRIVE_CIRCUIT_MS);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox WHERE redrive_attempts=1').get()!.n, 1);
  view.restart();
  await view.tick(30_000);
  assert.equal((await budget()).sources[0].circuit, 'closed');
  assert.equal((view.stored.get('sync-observations') as any).changes.length, 1);
  await view.tick(1000);
  const changes = (view.stored.get('sync-observations') as any).changes;
  assert.equal(new Set(changes.map((notice: any) => notice.deliveryId)).size, 3);
  assert.equal((await budget()).globalUsed, 3);
});

test('dead letter actions and queries require admin before reading or mutating the queue', async context => {
  const view = fixture(context), before = view.changes();
  for (const base of [deadLetterPath, '/api/v1/subs/changes/dead-letters']) {
    for (const account of [null, 'reader']) {
      for (const action of ['', '/replay', '/discard']) {
        const body = action ? { deliveryId: 1, confirmed: true } : undefined;
        assert.equal((await view.call(base + action, body, account)).status, account ? 403 : 401);
      }
    }
  }
  assert.ok(view.queries.every(sql => !sql.includes('source_change_outbox')));
  assert.equal(view.changes(), before);
});

test('dead letter pages use an exclusive cursor and only confirmed discard can remove a malformed notice', async context => {
  const view = fixture(context);
  const insert = view.sqlite.prepare('INSERT INTO source_change_outbox(source_id,created_at,counts) VALUES(?,?,?)');
  for (let index = 0; index < 3; index++) insert.run('source', view.time(), 'PRIVATE_NOTICE');
  await view.tick(1000);
  const before = view.changes();
  const page = await (await view.call(`${deadLetterPath}?sourceId=source&limit=2`)).json() as any;
  assert.deepEqual(page.deadLetters.map((row: any) => row.deliveryId), [3, 2]);
  assert.ok(page.deadLetters.every((row: any) => !row.replayable && row.failure === 'INVALID_NOTICE'));
  assert.equal(page.nextBefore, 2);
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE|TOKEN|example\.invalid|counts/);
  const last = await (await view.call(`${deadLetterPath}?limit=2&before=${page.nextBefore}`)).json() as any;
  assert.deepEqual(last.deadLetters.map((row: any) => row.deliveryId), [1]);
  assert.equal(last.nextBefore, null);
  for (const query of ['unknown=1', 'limit=0', 'limit=101', 'limit=1&limit=1', 'before=1e3', 'sourceId=']) {
    assert.equal((await view.call(`${deadLetterPath}?${query}`)).status, 400);
  }
  const confirmed = { deliveryId: 1, confirmed: true };
  for (const body of [{ deliveryId: 1 }, { ...confirmed, confirmed: 'true' }, { ...confirmed, extra: 1 }, { ...confirmed, deliveryId: '1' }]) {
    assert.equal((await view.call(`${deadLetterPath}/discard`, body)).status, 400);
  }
  assert.equal((await view.call(`${deadLetterPath}/replay`, confirmed)).status, 400);
  assert.equal(view.changes(), before);
  assert.equal((await view.call('/api/v1/subs/changes/dead-letters/discard', confirmed)).status, 200);
  assert.equal((await view.call(`${deadLetterPath}/discard`, confirmed)).status, 400);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox').get()!.n, 2);
  await view.waitForAudit();
  view.restart();
  const audit = await (await view.call('/api/audit')).json() as any;
  assert.equal(audit.chainIntegrity, 'verified');
  assert.ok(audit.entries.some((entry: any) => entry.action === `POST ${deadLetterPath}/discard` && entry.status === 200));
  assert.ok(audit.entries.some((entry: any) => entry.action === `POST ${deadLetterPath}/replay` && entry.status === 400));
  assert.doesNotMatch(JSON.stringify(audit.entries), /PRIVATE|deliveryId|confirmed/);
});

test('inbox dead letters requeue atomically beyond the receipt watermark and cannot replay twice', async context => {
  const view = fixture(context);
  const sync = (size: number) => view.call('/api/subs/sync', { id: 'source', value: links(size) });
  const notices = async () => (await (await view.call('/api/subs/changes')).json() as any).changes;
  view.failInboxOnce();
  assert.equal((await sync(1)).status, 200);
  for (let retry = 1; retry <= 7; retry++) {
    view.failInboxOnce();
    await view.tick(30_000 * 2 ** (retry - 1));
  }
  const queue = await (await view.call(deadLetterPath)).json() as any;
  assert.equal(queue.deadLetters.length, 1);
  const [dead] = queue.deadLetters;
  assert.equal(dead.attempts, 8);
  assert.equal(dead.failure, 'DEAD_LETTER_INBOX_UNAVAILABLE');
  assert.equal(dead.replayable, true);
  assert.equal((await sync(3)).status, 200);
  const [later] = await notices();
  assert.ok(later.deliveryId > dead.deliveryId);
  const body = { deliveryId: dead.deliveryId, confirmed: true };
  const replay = `${deadLetterPath}/replay`;
  assert.equal((await view.call(replay, { ...body, confirmed: false })).status, 400);
  assert.equal((await view.call(`${replay}?confirm=1`, body)).status, 400);
  view.sqlite.exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'rolled_back'); END`);
  assert.ok((await view.call(replay, body)).status >= 500);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox').get()!.n, 2);
  view.sqlite.exec('DROP TRIGGER fail_delete');
  const result = await (await view.call(replay, body)).json() as any;
  assert.equal(result.originalDeliveryId, dead.deliveryId);
  assert.ok(result.deliveryId > later.deliveryId);
  assert.equal(result.status, 'requeued');
  assert.deepEqual((await notices()).map((row: any) => [row.deliveryId, row.counts.added]), [[result.deliveryId, 1], [later.deliveryId, 2]]);
  assert.equal((await view.call(replay, body)).status, 400);
  assert.equal((await view.call(`${deadLetterPath}/discard`, { ...body, deliveryId: later.deliveryId })).status, 400);
  assert.deepEqual((await (await view.call(deadLetterPath)).json() as any).deadLetters, []);
  const audit = await (await view.call('/api/audit')).json() as any;
  assert.ok(audit.entries.some((entry: any) => entry.action === `POST ${replay}` && entry.status === 200));
});

test('replaying an exhausted acknowledgment keeps its identifier and never inserts a second inbox notice', async context => {
  const view = fixture(context);
  view.sqlite.exec(`CREATE TRIGGER fail_ack BEFORE UPDATE OF delivered_at ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'lost_ack'); END`);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(2) })).status, 200);
  view.sqlite.exec('UPDATE source_change_outbox SET attempts=7');
  await view.tick(30_000);
  const [dead] = (await (await view.call(deadLetterPath)).json() as any).deadLetters;
  assert.equal(dead.failure, 'DEAD_LETTER_ACK_UNAVAILABLE');
  const before = (await (await view.call('/api/subs/changes')).json() as any).changes;
  assert.equal(before.length, 1);
  view.sqlite.exec('DROP TRIGGER fail_ack');
  view.restart();
  const response = await view.call(`${deadLetterPath}/replay`, { deliveryId: dead.deliveryId, confirmed: true });
  assert.equal((await response.json() as any).deliveryId, dead.deliveryId);
  assert.deepEqual((await (await view.call('/api/subs/changes')).json() as any).changes, before);
  assert.equal(view.sqlite.prepare('SELECT delivered_at FROM source_change_outbox').get()!.delivered_at, view.time());
});

test('inbox dead letters redrive with a new id after restart and increase the bounded backoff round', async context => {
  const view = fixture(context);
  view.failInboxOnce();
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  view.sqlite.exec('UPDATE source_change_outbox SET attempts=7');
  view.failInboxOnce();
  await view.tick(30_000);
  const [dead] = (await (await view.call(deadLetterPath)).json() as any).deadLetters;
  assert.equal(dead.attempts, 8);
  assert.equal(dead.automaticRedriveAttempts, 0);
  assert.equal(dead.nextAutomaticRedriveAt, view.time() + 30_000);
  assert.equal(dead.quarantinedAt, null);
  view.restart();
  await view.tick(29_999);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox').get()!.n, 1);
  view.failInboxOnce();
  await view.tick(1);
  const [redriven] = view.sqlite.prepare('SELECT id,attempts,redrive_attempts,failure,next_at FROM source_change_outbox').all() as any[];
  assert.ok(redriven.id > dead.deliveryId);
  assert.equal(redriven.attempts, 1);
  assert.equal(redriven.redrive_attempts, 1);
  assert.equal(redriven.failure, 'INBOX_UNAVAILABLE');
  assert.equal(redriven.next_at, view.time() + 30_000);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM source_change_outbox').get()!.n, 1);
  view.sqlite.exec('UPDATE source_change_outbox SET attempts=7');
  view.failInboxOnce();
  await view.tick(30_000);
  const [laterDead] = (await (await view.call(deadLetterPath)).json() as any).deadLetters;
  assert.equal(laterDead.deliveryId, redriven.id);
  assert.equal(laterDead.automaticRedriveAttempts, 1);
  assert.equal(laterDead.nextAutomaticRedriveAt, view.time() + 60_000);
});

test('acknowledgment dead letters automatically retry the same id and quarantine when the budget is exhausted', async context => {
  const view = fixture(context);
  view.sqlite.exec(`CREATE TRIGGER fail_ack BEFORE UPDATE OF delivered_at ON source_change_outbox BEGIN SELECT RAISE(ABORT, 'lost_ack'); END`);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  view.sqlite.exec('UPDATE source_change_outbox SET attempts=7');
  await view.tick(30_000);
  const [dead] = (await (await view.call(deadLetterPath)).json() as any).deadLetters;
  const [notice] = (await (await view.call('/api/subs/changes')).json() as any).changes;
  assert.equal(dead.deliveryId, notice.deliveryId);
  assert.equal(dead.nextAutomaticRedriveAt, view.time() + 30_000);
  view.sqlite.exec('DROP TRIGGER fail_ack');
  view.restart();
  await view.tick(30_000);
  const [redriven] = view.sqlite.prepare('SELECT id,attempts,redrive_attempts,delivered_at FROM source_change_outbox').all() as any[];
  assert.equal(redriven.id, dead.deliveryId);
  assert.equal(redriven.attempts, 1);
  assert.equal(redriven.redrive_attempts, 1);
  assert.equal(redriven.delivered_at, view.time());

  view.failInboxOnce();
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(2) })).status, 200);
  view.sqlite.prepare('UPDATE source_change_outbox SET attempts=7,redrive_attempts=3,next_at=? WHERE delivered_at IS NULL')
    .run(view.time() + 30_000);
  view.failInboxOnce();
  await view.tick(30_000);
  const [quarantined] = (await (await view.call(deadLetterPath)).json() as any).deadLetters;
  assert.equal(quarantined.automaticRedriveAttempts, 3);
  assert.equal(quarantined.nextAutomaticRedriveAt, null);
  assert.equal(quarantined.quarantinedAt, view.time());
  assert.equal((await view.call('/api/subs/changes/delivery')).status, 200);
  await view.tick(24 * 3600_000);
  assert.equal(view.sqlite.prepare('SELECT redrive_attempts,quarantined_at FROM source_change_outbox WHERE failure LIKE \'DEAD_LETTER_%\'').get()!.redrive_attempts, 3);
});

test('staged sync API rejects anonymous and ordinary users before reading source or staging body', async context => {
  const view = fixture(context), before = view.changes();
  for (const account of [null, 'reader']) {
    for (const [path, body] of [['/api/subs/sync/staged', undefined], ['/api/subs/sync/staged', { id: 'source', value: links(1) }],
      ['/api/subs/sync/staged/history', undefined], ['/api/subs/sync/staged/history/export', undefined],
      ['/api/subs/sync/staged/cancel', {}]] as const) {
      assert.equal((await view.call(path, body, account)).status, account ? 403 : 401);
    }
  }
  assert.equal(view.changes(), before);
  assert.ok(view.queries.every(sql => !sql.includes('FROM subscriptions')));
  assert.ok([...view.stored.keys()].every(key => !key.startsWith('staged-sync:')));
  assert.equal((await view.call('/api/v1/subs/sync/staged/history?limit=0')).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged/history?unknown=1')).status, 400);
  assert.equal((await view.call('/api/v1/subs/sync/staged/history/export?format=xml')).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged/history/export?format=csv&format=json')).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged/history/export?sourceId=bad%2Fid')).status, 400);
});

test('manual staged API resumes multi-alarm work after coordinator restart and publishes only complete membership', async context => {
  const view = fixture(context), body = links(251), before = view.changes();
  const enqueue = await view.call('/api/subs/sync/staged', { id: 'source', value: body, subscription_userinfo: 'upload=10; download=20; total=1000' });
  assert.equal(enqueue.status, 200);
  assert.equal((await enqueue.json() as any).job.phase, 'parsing');
  assert.equal(view.changes(), before);
  assert.ok(view.alarm()! <= view.time() + 1000);
  view.dropAlarm(); view.restart();
  assert.equal((await view.status()).job.phase, 'parsing');
  assert.ok(view.alarm()! <= view.time() + 1000, 'startup repairs missing alarm at stage deadline');
  await view.step();
  assert.equal((await view.status()).job.phase, 'processing');
  for (const processed of [100, 200, 251]) {
    view.restart(); await view.step();
    const status = await view.status();
    assert.equal(status.job.processed, processed);
    assert.equal(view.changes(), before);
    assert.equal(view.source().node_ids, '[]');
    assert.doesNotMatch(JSON.stringify(status), /PRIVATE|TOKEN|example\.invalid|fingerprint|upload=10/);
  }
  assert.equal((await view.status()).job.phase, 'committing');
  view.restart(); await view.step();
  const final = await view.status();
  assert.equal(final.active, false);
  assert.equal(final.job.phase, 'complete');
  assert.equal(final.job.result.added, 251);
  assert.equal(JSON.parse(view.source().node_ids as string).length, 251);
  assert.equal(view.source().content_hash, await sha256(body));
  assert.deepEqual(JSON.parse(view.source().traffic as string), { upload: 10, download: 20, total: 1000 });
  assert.deepEqual([...view.stored.keys()].filter(key => key.startsWith('staged-sync:')).sort(),
    ['staged-sync:history', 'staged-sync:job']);
  view.restart();
  const history = await (await view.call('/api/subs/sync/staged/history?limit=1')).json() as any;
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].phase, 'complete');
  assert.equal(history.entries[0].result.added, 251);
  assert.equal(history.partial, false);
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE_PASSWORD|PRIVATE_NAME|PRIVATE_URL|TOKEN|upload=10|node-0\.example/);
  const committedChanges = view.changes();
  assert.ok(committedChanges > before);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: body })).status, 200);
  const duplicateSource = view.source();
  const duplicateNodeCount = view.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get().n;
  await view.step();
  assert.equal((await view.status()).job.result.unchanged, true);
  assert.deepEqual(view.source(), duplicateSource);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get().n, duplicateNodeCount);
});

test('staged API validates input, rejects concurrent submissions and cancellation survives restart without publication', async context => {
  const view = fixture(context), before = view.changes();
  for (const body of [{ id: 'source', value: 12 }, { id: 'source', value: '' }, { id: 'source', value: links(1), extra: true },
    { id: 'source', value: links(1), subscription_userinfo: 'x'.repeat(4097) }]) {
    assert.equal((await view.call('/api/subs/sync/staged', body)).status, 400);
  }
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'missing', value: links(1) })).status, 404);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(101) })).status, 200);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(1) })).status, 400);
  await view.step(); await view.step();
  assert.equal((await view.status()).job.processed, 100);
  assert.equal((await view.call('/api/subs/sync/staged/cancel', { id: 'bad' })).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged/cancel', {})).status, 200);
  view.restart();
  assert.equal((await view.status()).job.phase, 'cancelled');
  assert.equal(view.source().node_ids, '[]');
  assert.equal(view.changes(), before);
  assert.deepEqual([...view.stored.keys()].filter(key => key.startsWith('staged-sync:')).sort(),
    ['staged-sync:history', 'staged-sync:job']);
});

test('staged history API filters by source and exports equivalent redacted formats', async context => {
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'PRIVATE_OTHER_SOURCE', 'https://PRIVATE_OTHER.invalid/OTHER_TOKEN', '[]', '');
  const stage = async (id: string, value: string) => {
    assert.equal((await view.call('/api/subs/sync/staged', { id, value })).status, 200);
    assert.equal((await view.call('/api/subs/sync/staged/cancel', {})).status, 200);
  };
  await stage('source', links(1));
  await stage('source-b', links(2));
  await stage('source', links(3));
  const filtered = await view.call('/api/subs/sync/staged/history?sourceId=source-b&limit=10');
  assert.equal(filtered.status, 200, await filtered.clone().text());
  const filteredBody = await filtered.json() as any;
  assert.deepEqual(filteredBody.entries.map((entry: any) => entry.sourceId), ['source-b']);
  const cursorFromOther = (await (await view.call('/api/subs/sync/staged/history?limit=1')).json() as any).entries[0].id;
  assert.equal((await view.call('/api/subs/sync/staged/history?sourceId=source-b&beforeId=' + cursorFromOther)).status, 409);

  const outputs = await Promise.all(['json', 'ndjson', 'csv'].map(format => view.call(
    `/api/subs/sync/staged/history/export?format=${format}&sourceId=source-b&limit=10`)));
  assert.deepEqual(outputs.map(response => response.status), [200, 200, 200]);
  const [json, ndjson, csv] = outputs;
  const jsonText = await json.text(), ndjsonText = await ndjson.text(), csvText = await csv.text();
  assert.equal(JSON.parse(jsonText).entries.length, 1);
  assert.equal(JSON.parse(ndjsonText.split('\n')[0]).type, 'summary');
  assert.equal(ndjsonText.split('\n').filter(Boolean).length, 2);
  assert.match(csvText, /"recordType","version","scope"/);
  assert.match(csvText, /source-b/);
  assert.doesNotMatch([jsonText, ndjsonText, csvText].join('\n'), /PRIVATE_OTHER|OTHER_TOKEN|private\.invalid|PRIVATE_PASSWORD/);
  for (const response of outputs) {
    assert.match(response.headers.get('X-Subhub-Staged-Sync-History-SHA256') || '', /^[a-f0-9]{64}$/);
    assert.ok(Number(response.headers.get('X-Subhub-Staged-Sync-History-Bytes')) > 0);
    assert.equal(response.headers.get('X-Subhub-Staged-Sync-History-Partial'), 'false');
    assert.equal(response.headers.get('X-Subhub-Staged-Sync-History-Total'), '1');
    assert.match(response.headers.get('Content-Disposition') || '', /staged-sync-history\.(?:json|ndjson|csv)/);
  }
  const jsonBytes = new TextEncoder().encode(jsonText).byteLength;
  assert.equal(Number(json.headers.get('X-Subhub-Staged-Sync-History-Bytes')), jsonBytes);
  assert.match(json.headers.get('Content-Type') || '', /^application\/json(?:;|$)/);
  assert.match(ndjson.headers.get('Content-Type') || '', /^application\/x-ndjson(?:;|$)/);
  assert.match(csv.headers.get('Content-Type') || '', /^text\/csv(?:;|$)/);
});

test('staged API returns 503 for a corrupt job and preserves it across reads and mutations', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(1) })).status, 200);
  const job = view.stored.get('staged-sync:job') as any;
  job.phase = 'unknown';
  view.stored.set('staged-sync:job', job);
  const corrupted = structuredClone(job);

  for (const [path, body] of [['/api/subs/sync/staged', undefined],
    ['/api/subs/sync/staged', { id: 'source', value: links(2) }], ['/api/subs/sync/staged/cancel', {}]] as const) {
    const response = await view.call(path, body);
    assert.equal(response.status, 503);
    const payload = await response.json() as any;
    assert.equal(payload.ok, false);
    assert.equal(payload.error, '分片同步存储损坏，拒绝操作');
    assert.deepEqual(Object.keys(payload).sort(), ['error', 'ok']);
    assert.deepEqual(view.stored.get('staged-sync:job'), corrupted);
  }
  const exported = await view.call('/api/subs/sync/staged/history/export?format=csv');
  assert.equal(exported.status, 503);
  assert.equal((await exported.json() as any).error, '分片同步存储损坏，拒绝操作');
  assert.equal(view.source().node_ids, '[]');
});

test('staged history export keeps an empty history deterministic and read-only', async context => {
  const view = fixture(context);
  const response = await view.call('/api/subs/sync/staged/history/export');
  assert.equal(response.status, 200);
  const payload = await response.json() as any;
  assert.equal(payload.scope, 'retained_staged_sync_history_export');
  assert.deepEqual(payload.entries, []);
  assert.equal(payload.total, 0);
  assert.equal(payload.nextBeforeId, null);
  assert.deepEqual([...view.stored.keys()].filter(key => key.startsWith('staged-sync:')), []);
});

test('history export audits fixed statuses without recording query values or export content', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/v1/subs/sync/staged/history/export')).status, 200);
  assert.equal((await view.call('/api/subs/sync/staged/history/export?format=private-format')).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(1) })).status, 200);
  assert.equal((await view.call('/api/subs/sync/staged/cancel', {})).status, 200);
  const entry = (await (await view.call('/api/subs/sync/staged/history?limit=1')).json() as any).entries[0];
  assert.equal((await view.call(`/api/subs/sync/staged/history/export?sourceId=other&beforeId=${entry.id}`)).status, 409);
  view.stored.set('staged-sync:history', { version: 99, truncated: false, entries: [] });
  assert.equal((await view.call('/api/subs/sync/staged/history/export')).status, 503);
  await view.waitForAudit();

  const log = view.stored.get('audit-log') as any;
  const entries = log.entries.filter((item: any) => item.action === 'GET /api/subs/sync/staged/history/export');
  assert.deepEqual(entries.map((item: any) => item.status), [200, 400, 409, 503]);
  assert.deepEqual(entries.map((item: any) => item.outcome), ['success', 'rejected', 'rejected', 'failed']);
  assert.doesNotMatch(JSON.stringify(entries), /private-format|sourceId|other|source-b|PRIVATE|staged-sync-history/);
});

test('history export quota is shared by v1 aliases and its denial is auditable', async context => {
  const view = fixture(context);
  for (let index = 0; index < 30; index++) {
    const prefix = index % 2 ? '/api' : '/api/v1';
    assert.equal((await view.call(`${prefix}/subs/sync/staged/history/export`)).status, 200);
  }
  const denied = await view.call('/api/v1/subs/sync/staged/history/export?format=csv');
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  await view.waitForAudit();
  const entries = (view.stored.get('audit-log') as any).entries.filter((item: any) =>
    item.action === 'GET /api/subs/sync/staged/history/export');
  assert.equal(entries.length, 31);
  assert.equal(entries.at(-1).status, 429);
  assert.equal(entries.at(-1).outcome, 'rejected');
  assert.doesNotMatch(JSON.stringify(entries), /format=csv|query|PRIVATE|staged-sync-history/);
});

test('source sync history covers ordinary and staged attempts, persists across restart, and exports one redacted projection', async context => {
  const view = fixture(context), path = '/api/subs/sync/history';
  assert.equal((await view.call(path, undefined, null)).status, 401);
  assert.equal((await view.call(path, undefined, 'reader')).status, 403);
  assert.equal((await view.call('/api/subs/sync/history/export', undefined, 'reader')).status, 403);
  const body = links(1);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: body })).status, 200);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: body })).status, 200);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: 'not a subscription URI' })).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(2) })).status, 200);
  for (let attempt = 0; (await view.status()).active && attempt < 10; attempt++) await view.step();
  assert.equal((await view.status()).active, false);
  view.restart();

  const pageResponse = await view.call('/api/v1/subs/sync/history?sourceId=source&limit=1');
  assert.equal(pageResponse.status, 200);
  const page = await pageResponse.json() as any;
  assert.deepEqual(page.entries.map((entry: any) => entry.outcome), ['changed']);
  assert.equal(page.entries[0].id, 4);
  assert.equal(page.nextBeforeId, 4);
  const earlier = await view.call('/api/subs/sync/history?sourceId=source&limit=3&beforeId=4');
  assert.deepEqual(((await earlier.json()) as any).entries.map((entry: any) => entry.outcome), ['parse_failed', 'unchanged', 'changed']);
  assert.equal((await view.call('/api/subs/sync/history?sourceId=other&beforeId=4')).status, 409);
  assert.equal((await view.call('/api/subs/sync/history?sourceId=bad%2Fid')).status, 400);
  assert.equal((await view.call('/api/subs/sync/history?outcome=unknown')).status, 400);

  const downloads = await Promise.all(['json', 'ndjson', 'csv'].map(format => view.call(
    `/api/subs/sync/history/export?format=${format}&sourceId=source&limit=10`)));
  assert.deepEqual(downloads.map(response => response.status), [200, 200, 200]);
  const texts = await Promise.all(downloads.map(response => response.text()));
  assert.equal(JSON.parse(texts[0]).entries.length, 4);
  assert.deepEqual(texts[1].trim().split('\n').map(line => JSON.parse(line).type), ['summary', 'sync', 'sync', 'sync', 'sync']);
  assert.match(texts[2], /"recordType","version","scope"/);
  assert.doesNotMatch(texts.join('\n'), /PRIVATE_PASSWORD|PRIVATE_SOURCE|PRIVATE_URL|node-0\.example/);
  for (const response of downloads) {
    assert.match(response.headers.get('X-Subhub-Source-Sync-History-SHA256') || '', /^[a-f0-9]{64}$/);
    assert.ok(Number(response.headers.get('X-Subhub-Source-Sync-History-Bytes')) > 0);
    assert.equal(response.headers.get('X-Subhub-Source-Sync-History-Total'), '4');
    assert.equal(response.headers.get('X-Subhub-Source-Sync-History-Partial'), 'false');
  }
  assert.equal((await view.call('/api/subs/delete', { id: 'source' })).status, 200);
  assert.equal(((await (await view.call('/api/subs/sync/history?sourceId=source')).json() as any).entries.length), 4);
});

test('source sync history corruption returns 503 without replacing its retained value and export audits fixed statuses', async context => {
  const view = fixture(context), key = 'source-sync-history', path = '/api/subs/sync/history/export';
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  assert.equal((await view.call(path + '?beforeId=99')).status, 409);
  await view.waitForAudit();
  const corrupt = { version: 9, sequence: 4, truncated: false, legacyCoverageUnknown: false, entries: [] };
  view.stored.set(key, corrupt);
  view.restart();
  assert.equal((await view.call(path)).status, 503);
  assert.equal((await view.call(path + '?format=xml')).status, 400);
  assert.deepEqual(view.stored.get(key), corrupt);
  await view.waitForAudit();
  const entries = (view.stored.get('audit-log') as any).entries.filter((item: any) => item.action === `GET ${path}`);
  assert.deepEqual(entries.map((item: any) => item.status), [409, 503, 400]);
  assert.doesNotMatch(JSON.stringify(entries), /format=xml|beforeId|PRIVATE|sourceId/);
});

test('source sync history marks cumulative legacy observations as an unreconstructed coverage gap', async context => {
  const view = fixture(context);
  view.stored.set('sync-observations', { sources: { source: { attempts: 5, successes: 4, lastAttemptAt: view.time() } } });
  view.restart();
  const initial = await (await view.call('/api/subs/sync/history')).json() as any;
  assert.equal(initial.partial, true);
  assert.equal(initial.coverage, 'legacy_observations_not_reconstructed');
  assert.deepEqual(initial.entries, []);
  assert.equal((await view.call('/api/subs/sync', { id: 'source', value: links(1) })).status, 200);
  const continued = await (await view.call('/api/subs/sync/history')).json() as any;
  assert.equal(continued.partial, true);
  assert.equal(continued.coverage, 'legacy_observations_not_reconstructed');
  assert.deepEqual(continued.entries.map((entry: any) => entry.outcome), ['changed']);
});

test('source sync history persists the legacy coverage gap when the last legacy source is deleted', async context => {
  const view = fixture(context);
  view.stored.set('sync-observations', { sources: { source: { attempts: 5, successes: 4, lastAttemptAt: view.time() } } });
  view.restart();
  assert.equal(((await (await view.call('/api/subs/sync/history')).json()) as any).partial, true);
  assert.equal((await view.call('/api/subs/delete', { id: 'source' })).status, 200);
  view.restart();
  const report = await (await view.call('/api/subs/sync/history')).json() as any;
  assert.equal(report.partial, true);
  assert.equal(report.coverage, 'legacy_observations_not_reconstructed');
});

test('source sync history export quota is shared by aliases and audited without filter values', async context => {
  const view = fixture(context), path = '/api/subs/sync/history/export';
  for (let index = 0; index < 30; index++) {
    const prefix = index % 2 ? '/api' : '/api/v1';
    assert.equal((await view.call(`${prefix}/subs/sync/history/export?sourceId=private-${index}`)).status, 200);
  }
  const denied = await view.call('/api/v1/subs/sync/history/export?sourceId=PRIVATE_SOURCE');
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  await view.waitForAudit();
  const entries = (view.stored.get('audit-log') as any).entries.filter((item: any) => item.action === `GET ${path}`);
  assert.equal(entries.length, 31);
  assert.equal(entries.at(-1).status, 429);
  assert.doesNotMatch(JSON.stringify(entries), /private-\d|PRIVATE_SOURCE|sourceId/);
});

test('staged history returns 503 and blocks enqueue when the persisted history is corrupt', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(1) })).status, 200);
  view.stored.set('staged-sync:history', { version: 1, truncated: false, entries: [{ id: 'bad' }] });
  const before = structuredClone([...view.stored.entries()].filter(([key]) => key.startsWith('staged-sync:')));
  const response = await view.call('/api/subs/sync/staged/history');
  assert.equal(response.status, 503);
  assert.equal((await response.json() as any).error, '分片同步存储损坏，拒绝操作');
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(2) })).status, 503);
  assert.equal((await view.call('/api/subs/sync/staged/history/export')).status, 503);
  assert.deepEqual([...view.stored.entries()].filter(([key]) => key.startsWith('staged-sync:')), before);
});
