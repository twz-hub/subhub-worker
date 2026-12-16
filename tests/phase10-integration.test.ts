import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://phase10.example.invalid';
const secret = 'synthetic-phase10-session-secret-at-least-32-characters';
const paths = ['/subs/sla', '/nodes/tag-rules', '/nodes/tag-rules/preview', '/export/manifest',
  '/audit/alerts', '/audit/alerts/policy', '/config/compare?fromRevision=0&toRevision=0'];

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'PRIVATE_PASSWORD_SHA', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(1));
  sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created,history,source,status,latency_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('node-a', 'PRIVATE_NODE_NAME', JSON.stringify({ type: 'trojan', server: 'private.invalid', port: 443, password: 'PRIVATE_PASSWORD' }),
      'trojan', 'private.invalid', 443, 'a'.repeat(64), 'US', '', JSON.stringify([{ t: new Date(Date.now() - 1000).toISOString(), ok: 1, ms: 25 }]),
      'sub:source-a', 'alive', 25);
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,created,node_ids) VALUES(?,?,?,?,?)')
    .run('source-a', 'PRIVATE_SOURCE_NAME', 'https://private.invalid/PRIVATE_TOKEN', '', '["node-a"]');
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const queries: string[] = [];
  const db = { prepare(sql: string) {
    let values: any[] = [];
    const execute = () => {
      queries.push(sql);
      const before = changes(), results = sqlite.prepare(sql).all(...values);
      return { results, success: true, meta: { changes: changes() - before, rows_written: changes() - before, rows_read: results.length } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; }, all: async () => execute(),
      run: async () => execute(), first: async () => execute().results[0] ?? null };
    return statement;
  }, batch: async (statements: Array<{ all(): Promise<unknown> }>) => Promise.all(statements.map(statement => statement.all())) };
  const stored = new Map<string, unknown>();
  const auditAt = new Date(Date.now() - 1000).toISOString();
  stored.set('audit-log', { version: 1, sequence: 2, entries: [1, 2].map(id => ({ id, at: auditAt,
    action: 'POST /api/nodes/delete', status: 403, actor: 'admin', outcome: 'rejected' })) });
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys)) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { queries, changes, stored, restart() { coordinator = new SubHubCoordinator(state, env); },
    call(path: string, account?: string, body?: unknown) {
      const headers = new Headers();
      if (account) {
        const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
        headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
      }
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    } };
}

test('source SLA, tag policy and manifest routes authorize before inventory access', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) for (const path of paths) for (const account of [undefined, 'reader']) {
    assert.equal((await view.call(prefix + path, account)).status, account ? 403 : 401, prefix + path);
  }
  assert.ok(view.queries.every(query => !/FROM (nodes|subscriptions)/.test(query)));
  assert.equal(view.changes(), before);
});

test('tag policy persists across DO restart, previews safely and leaves export output stable', async context => {
  const view = fixture(context);
  const initial = await (await view.call('/api/nodes/tag-rules', 'admin')).json() as any;
  assert.equal(initial.policy.enabled, false);
  const manifest = await view.call('/api/export/manifest?format=links', 'admin');
  const before = view.changes();
  assert.equal(manifest.status, 200);
  const original = await manifest.json() as any;
  assert.equal(original.nodeCount, 1);
  const policy = { version: 1, enabled: true, rules: [{ id: 'alive', tag: 'healthy', match: { status: 'alive' } }] };
  assert.equal((await view.call('/api/v1/nodes/tag-rules', 'admin', { policy })).status, 200);
  view.restart();
  const preview = await (await view.call('/api/nodes/tag-rules/preview', 'admin')).json() as any;
  assert.deepEqual(preview.nodes, [{ id: 'node-a', tags: ['healthy'] }]);
  const changed = await view.call('/api/export/manifest?format=links', 'admin');
  assert.equal((await changed.json() as any).etag, original.etag);
  assert.equal(view.changes(), before);
});

test('SLA projection marks absent observations unknown and exposes no source credentials', async context => {
  const view = fixture(context);
  await view.call('/api/v1/subs/sla', 'admin');
  const before = view.changes();
  const response = await view.call('/api/v1/subs/sla', 'admin');
  assert.equal(response.status, 200);
  const report = await response.json() as any;
  assert.equal(report.summary.unknown, 1);
  assert.equal(report.sources[0].unknownReason, 'disabled');
  assert.equal(report.sources[0].recommendedAction.code, 'review_sync_configuration');
  assert.equal(report.sources[0].consecutiveSuccessesToMeetSla, null);
  assert.equal(report.sources[0].recoveryUnavailableReason, 'disabled');
  assert.equal(report.sources[0].consecutiveFailuresToBreach, null);
  assert.equal(report.sources[0].failureProjectionUnavailableReason, 'disabled');
  assert.equal(report.sources[0].nextAttemptProjectionUnavailableReason, 'disabled');
  assert.equal(report.sources[0].nextAttemptProjection, null);
  assert.equal(report.summary.withinSlaOneFailureFromBreach, 0);
  assert.deepEqual(report.summary.withinSlaRisk, { oneFailureOnly: 0, staleWithin24HoursOnly: 0, both: 0, neither: 0 });
  assert.deepEqual(report.summary.recovery, { oneSuccess: 0, multipleSuccesses: 0, zeroFailureTolerance: 0, counterLimit: 0 });
  assert.deepEqual(report.summary.nextAttempt, { successWouldMeetSla: 0, failureWouldBreach: 0, counterLimit: 0 });
  assert.deepEqual(report.summary.nextAttemptProjections, {
    success: { projectedSources: 0, unavailable: { disabled: 1, counterLimit: 0 },
      byStatus: { within_sla: 0, breached: 0, unknown: 0 },
      byFinding: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 0, SLA_SYNC_SUCCESS_STALE: 0 } },
    failure: { projectedSources: 0, unavailable: { disabled: 1, counterLimit: 0 },
      byStatus: { within_sla: 0, breached: 0, unknown: 0 },
      byFinding: { SLA_SYNC_FAILURE_RATE_EXCEEDED: 0, SLA_SYNC_SUCCESS_STALE: 0 } },
  });
  const noChanges = { SLA_SYNC_FAILURE_RATE_EXCEEDED: 0, SLA_SYNC_SUCCESS_STALE: 0 };
  assert.deepEqual(report.summary.nextAttemptFindingChanges, {
    success: { introduced: noChanges, cleared: noChanges }, failure: { introduced: noChanges, cleared: noChanges },
  });
  assert.deepEqual(report.summary.latestAttemptOutcomesByStatus, {
    within_sla: { success: 0, failure: 0, unknown: 0 },
    breached: { success: 0, failure: 0, unknown: 0 },
    unknown: { success: 0, failure: 0, unknown: 1 },
  });
  assert.deepEqual(report.summary.unknownReasons, { disabled: 1, insufficient_attempts: 0, missing_success_timestamp: 0 });
  assert.equal(report.summary.staleWithin24Hours, 0);
  assert.equal(report.summary.nextStaleThresholdAt, null);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|private.invalid|fingerprint|url/);
  assert.equal(view.changes(), before);
});

test('audit alert suppression and configuration snapshot comparison persist without exposing policy values', async context => {
  const view = fixture(context);
  const defaults = await (await view.call('/api/audit/alerts/policy', 'admin')).json() as any;
  assert.equal(defaults.policy.enabled, false);
  const before = view.changes();
  const policy = { version: 1, enabled: true, windowMs: 3_600_000, failureThreshold: 2,
    destructiveThreshold: 2, suppressMs: 3_600_000 };
  assert.equal((await view.call('/api/v1/audit/alerts/policy', 'admin', { policy })).status, 200);
  const first = await (await view.call('/api/audit/alerts', 'admin')).json() as any;
  assert.equal(first.alerts.length, 2);
  assert.equal(Object.values(first.suppression.suppressedUntil).length, 2);
  const firstHistory = await (await view.call('/api/audit/alerts/history', 'admin')).json() as any;
  assert.equal(firstHistory.entries.length, 2);
  assert.equal(firstHistory.total, 2);
  assert.deepEqual(firstHistory.entries.map((entry: any) => entry.alert.code).sort(),
    ['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS']);
  assert.doesNotMatch(JSON.stringify(firstHistory), /PRIVATE|private\.invalid|PRIVATE_PASSWORD/);
  assert.equal((view.stored.get('audit-alert-history') as any).sequence, 2);
  view.restart();
  const second = await (await view.call('/api/audit/alerts', 'admin')).json() as any;
  assert.equal(second.alerts.length, 0);
  const restartedHistory = await (await view.call('/api/audit/alerts/history?limit=1', 'admin')).json() as any;
  assert.equal(restartedHistory.entries.length, 1);
  assert.equal(restartedHistory.entries[0].id, 2);
  assert.equal(restartedHistory.nextBefore, 2);
  assert.equal(restartedHistory.total, 2);
  const olderHistory = await (await view.call(`/api/audit/alerts/history?limit=1&beforeId=${restartedHistory.nextBefore}`, 'admin')).json() as any;
  assert.deepEqual(olderHistory.entries.map((entry: any) => entry.id), [1]);
  assert.equal(olderHistory.nextBefore, null);
  assert.equal((view.stored.get('audit-alert-history') as any).sequence, 2);
  const template = { version: 1, enabled: true, target: 'clash', includeCountries: [], includeProtocols: [], namePrefix: 'secret-value' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy: template })).status, 200);
  const compare = await (await view.call('/api/config/compare?fromRevision=0&toRevision=1', 'admin')).json() as any;
  assert.deepEqual(compare.changedPolicies, ['exportTemplate']);
  assert.deepEqual(compare.unchangedPolicies.sort(), ['distributionOrder', 'retention', 'smartGroups']);
  assert.doesNotMatch(JSON.stringify(compare), /secret-value|namePrefix|PRIVATE/);
  assert.equal(view.changes(), before);
});
