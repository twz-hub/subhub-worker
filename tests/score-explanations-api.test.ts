import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { appendAuditLog } from '../src/audit-log.ts';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator.ts');
const { apiRoutes } = await import('../src/api.ts');
const origin = 'https://panel.example.invalid';
const secret = 'synthetic-score-api-secret-at-least-32-characters';

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'synthetic-unused', role, '2026-12-12', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const history = Array.from({ length: 3 }, (_, index) => ({ t: new Date(Date.now() - 1000).toISOString(), ok: index ? 1 : 0, ms: 20 }));
  sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-a', 'PRIVATE_NAME', '{"password":"PRIVATE_PASSWORD"}', 'trojan', 'PRIVATE_ENDPOINT', 443, 'fp', JSON.stringify(history), '2026-12-12');
  const queries: string[] = [];
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const execute = (sql: string, values: any[]) => {
    queries.push(sql);
    const before = changes(), results = sqlite.prepare(sql).all(...values);
    return { results, success: true, meta: { changes: changes() - before, rows_read: results.length, rows_written: changes() - before } };
  };
  const db = { prepare(sql: string) {
    let values: any[] = [];
    const statement = { bind(...bindings: any[]) { values = bindings; return statement; },
      all: async () => execute(sql, values), run: async () => execute(sql, values), first: async () => execute(sql, values).results[0] ?? null };
    return statement;
  } };
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const clone = <Value>(value: Value): Value => structuredClone(value);
  const put = async (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) stored.set(key, clone(value));
  };
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, clone(stored.get(key))])),
    put,
    transaction: async <Value>(work: (transaction: { get: (key: string) => Promise<unknown>; put: typeof put }) => Promise<Value>) => {
      const pending = new Map<string, unknown>();
      const transaction = {
        get: async (key: string) => clone(pending.has(key) ? pending.get(key) : stored.get(key)),
        put: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) pending.set(key, clone(value));
        },
      };
      const result = await work(transaction);
      for (const [key, value] of pending) stored.set(key, value);
      return result;
    },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const request = (path: string, body?: unknown, account?: string) => {
    const headers = new Headers();
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    if (body !== undefined) { headers.set('Content-Type', 'application/json'); headers.set('Origin', origin); }
    return new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  return { sqlite, queries, changes, stored, request, env, restart: () => new SubHubCoordinator(state, env) };
}

test('score APIs reject anonymous and ordinary accounts before reading or sampling health history', async context => {
  const view = fixture(context), coordinator = view.restart(), before = view.changes();
  for (const account of [undefined, 'reader']) {
    assert.equal((await coordinator.fetch(view.request('/api/health/scores', undefined, account))).status, account ? 403 : 401);
    assert.equal((await coordinator.fetch(view.request('/api/health/scores?minDrops=1', undefined, account))).status, account ? 403 : 401);
    assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot', {}, account))).status, account ? 403 : 401);
    assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot-retention', { action: 'preview', maxAgeDays: 7,
      keepPerNode: 10 }, account))).status, account ? 403 : 401);
  }
  assert.ok(view.queries.every(query => !query.includes('length(history)')));
  assert.equal(view.changes(), before);
});

test('score GET is read-only and explicit snapshots survive DO restart with hourly suppression and no D1 writes', async context => {
  const view = fixture(context), before = view.changes();
  let coordinator = view.restart();
  const get = () => coordinator.fetch(view.request('/api/health/scores?ids=node-a', undefined, 'admin'));
  const first = await get();
  assert.equal(first.status, 200);
  const result = await first.json() as any;
  assert.equal(result.nodes[0].score, 67);
  assert.equal(result.nodes[0].snapshotComparison, null);
  assert.equal(result.snapshotSummary.noBaseline, 1);
  assert.equal(result.nextCursor, null);
  assert.deepEqual(result.history.nodes[0].snapshots, []);
  const afterRead = JSON.stringify(view.stored.get('score-snapshots'));
  assert.equal((await get()).status, 200);
  assert.equal(JSON.stringify(view.stored.get('score-snapshots')), afterRead);
  const capture = () => coordinator.fetch(view.request('/api/health/scores/snapshot?ids=node-a', {}, 'admin'));
  const recorded = await capture();
  assert.equal(recorded.status, 200);
  assert.equal((await recorded.json() as any).captured, 1);
  coordinator = view.restart();
  const restored = await (await get()).json() as any;
  assert.equal(restored.history.nodes[0].snapshots.length, 1);
  assert.equal(restored.history.nodes[0].snapshots[0].score, 67);
  assert.deepEqual([restored.history.nodes[0].snapshots[0].successes, restored.history.nodes[0].snapshots[0].failures], [2, 1]);
  assert.equal((await (await capture()).json() as any).captured, 0);
  assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot', { unknown: true }, 'admin'))).status, 400);
  assert.doesNotMatch(JSON.stringify(restored), /PRIVATE|password|server/);
  assert.equal(view.changes(), before);
});

test('snapshot comparison export is admin-only, evidence-backed and carries attachment integrity headers', async context => {
  const view = fixture(context);
  const now = Date.now();
  const snapshot = (at: number, successes: number) => ({ nodeId: 'node-a', score: Math.round(successes * 100 / 4),
    samples: 4, successes, failures: 4 - successes, coverage: 'measured', at, observedThrough: at - 1000, windowDays: 7 });
  const snapshots = [snapshot(now - 2 * 3_600_000, 2), snapshot(now - 3_600_000, 3)];
  view.stored.set('score-snapshots', { version: 1, snapshots });
  const coordinator = view.restart(), path = '/api/health/scores/snapshot-comparison?ids=node-a&days=7&format=csv';
  assert.equal((await coordinator.fetch(view.request(path))).status, 401);
  assert.equal((await coordinator.fetch(view.request(path, undefined, 'reader'))).status, 403);
  const before = JSON.stringify(view.stored.get('score-snapshots'));
  const response = await coordinator.fetch(view.request(path, undefined, 'admin'));
  assert.equal(response.status, 200, await response.clone().text());
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get('X-Subhub-Score-Snapshot-Comparison-SHA256'), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(response.headers.get('X-Subhub-Score-Snapshot-Comparison-Bytes'), String(bytes.length));
  assert.match(bytes.toString(), /success_rate_delta_percentage_points/);
  assert.equal(JSON.stringify(view.stored.get('score-snapshots')), before);
  assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot-comparison?days=3', undefined, 'admin'))).status, 400);
});

test('snapshot retention previews exact age/per-node cleanup and rejects stale apply fingerprints', async context => {
  const view = fixture(context);
  const now = Date.now();
  const snapshot = (at: number) => ({ nodeId: 'node-a', score: 67, samples: 3, successes: 2, failures: 1,
    coverage: 'measured', at, observedThrough: at - 100, windowDays: 7 });
  const original = { version: 1, snapshots: [snapshot(now - 31 * 86_400_000), snapshot(now - 3_600_000)] };
  view.stored.set('score-snapshots', structuredClone(original));
  let coordinator = view.restart();
  const policy = { maxAgeDays: 7, keepPerNode: 10 };
  const previewResponse = await coordinator.fetch(view.request('/api/health/scores/snapshot-retention', { action: 'preview', ...policy }, 'admin'));
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.dryRun, true);
  assert.deepEqual([preview.sourceSnapshots, preview.retainedSnapshots, preview.removedSnapshots], [2, 1, 1]);
  assert.deepEqual(preview.removedBy, { age: 1, perNodeLimit: 0 });
  assert.deepEqual(view.stored.get('score-snapshots'), original);
  coordinator = view.restart();
  const applied = await coordinator.fetch(view.request('/api/health/scores/snapshot-retention', { action: 'apply', ...policy,
    confirmed: true, fingerprint: preview.fingerprint }, 'admin'));
  assert.equal(applied.status, 200, await applied.clone().text());
  assert.equal((await applied.json() as any).removedSnapshots, 1);
  assert.equal((view.stored.get('score-snapshots') as any).snapshots.length, 1);
  coordinator = view.restart();
  const stale = await coordinator.fetch(view.request('/api/health/scores/snapshot-retention', { action: 'apply', ...policy,
    confirmed: true, fingerprint: preview.fingerprint }, 'admin'));
  assert.equal(stale.status, 409, await stale.clone().text());
  assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot-retention', { action: 'preview', ...policy,
    extra: true }, 'admin'))).status, 400);
});

test('snapshot retention refuses to overwrite corrupted snapshots during preview or confirmed apply', async context => {
  const view = fixture(context);
  const corrupt = { version: 1, snapshots: [{ nodeId: 'node-a', score: 500 }] };
  view.stored.set('score-snapshots', structuredClone(corrupt));
  const coordinator = view.restart();
  const path = '/api/health/scores/snapshot-retention';
  for (const command of [{ action: 'preview' }, { action: 'apply', confirmed: true, fingerprint: 'f'.repeat(64) }]) {
    const response = await coordinator.fetch(view.request(path, { ...command, maxAgeDays: 7, keepPerNode: 10 }, 'admin'));
    assert.equal(response.status, 503, await response.clone().text());
    assert.deepEqual(view.stored.get('score-snapshots'), corrupt);
  }
});

test('retention audit and alert subscriptions persist atomically across Durable Object restarts', async context => {
  const current = Date.now();
  const view = fixture(context);
  const olderAudit = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, current - 2 * 86_400_000);
  view.stored.set('audit-log', appendAuditLog(olderAudit, { action: 'POST /api/nodes/import', status: 422 }, current - 60_000));
  let coordinator = view.restart();
  const call = (path: string, body?: unknown) => coordinator.fetch(view.request(path, body, 'admin'));

  const previewResponse = await call('/api/audit/retention-policy?maxAgeDays=1');
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.deepEqual([preview.expectedSequence, preview.currentEntries, preview.entriesToPrune], [2, 2, 1]);
  assert.deepEqual([preview.simulation.mode, preview.simulation.proposedMaxAgeDays,
    preview.simulation.points.length, preview.simulation.points[0].newlyExpiredEntries], ['existing_entries_only', 1, 31, 1]);
  const updated = await call('/api/audit/retention-policy', { expectedRevision: 0, maxAgeDays: 1,
    expectedSequence: preview.expectedSequence, expectedPrunedEntries: preview.entriesToPrune, confirmed: true });
  assert.equal(updated.status, 200, await updated.clone().text());
  assert.equal((await updated.json() as any).prunedEntries, 1);
  assert.equal((view.stored.get('audit-retention-policy') as any).maxAgeDays, 1);
  assert.equal((view.stored.get('audit-retention-history') as any).sequence, 1);

  const created = await call('/api/health/alert-subscriptions', { action: 'create', expectedStateRevision: 0,
    id: 'latency', name: 'Latency alerts', enabled: true, codes: ['HEALTH_LATENCY_HIGH'], minimumSeverity: 'alert' });
  assert.equal(created.status, 200, await created.clone().text());
  coordinator = view.restart();
  const retainedHistory = await coordinator.fetch(view.request('/api/audit/retention-policy/audit?limit=1', undefined, 'admin'));
  assert.equal(retainedHistory.status, 200, await retainedHistory.clone().text());
  const entries = await retainedHistory.json() as any;
  assert.equal(entries.sequence, 1);
  assert.deepEqual([entries.entries[0].previousMaxAgeDays, entries.entries[0].maxAgeDays,
    entries.entries[0].expectedSequence, entries.entries[0].prunedEntries, entries.entries[0].retainedEntries], [7, 1, 2, 1, 1]);
  const subscriptionsResponse = await coordinator.fetch(view.request('/api/health/alert-subscriptions', undefined, 'admin'));
  assert.equal(subscriptionsResponse.status, 200, await subscriptionsResponse.clone().text());
  const subscriptions = await subscriptionsResponse.json() as any;
  assert.equal(subscriptions.state.revision, 1);
  assert.equal(subscriptions.state.subscriptions[0].id, 'latency');
  assert.deepEqual((coordinator as any).application.CLOUD.matchAlertSubscriptions([
    { code: 'HEALTH_LATENCY_HIGH', severity: 'alert' },
  ]).routes.map((route: any) => route.subscriptionId), ['latency']);
  const matched = (coordinator as any).application.CLOUD.matchAlertSubscriptions([
    { code: 'HEALTH_LATENCY_HIGH', severity: 'alert' }, { code: 'HEALTH_SUCCESS_RATE_LOW', severity: 'notice' },
  ]);
  assert.deepEqual(matched.audit, { recorded: true, sequence: 2, degraded: false });
  const auditResponse = await coordinator.fetch(view.request('/api/health/alert-subscriptions/audit?result=unmatched', undefined, 'admin'));
  assert.equal(auditResponse.status, 200, await auditResponse.clone().text());
  const audit = await auditResponse.json() as any;
  assert.equal(audit.sequence, 2);
  assert.equal(audit.total, 1);
  assert.equal(audit.entries[0].unmatchedEvents, 1);
  assert.equal((await coordinator.fetch(view.request('/api/health/alert-subscriptions/audit', undefined))).status, 401);
  assert.equal((await coordinator.fetch(view.request('/api/health/alert-subscriptions/audit/export', undefined, 'reader'))).status, 403);
  coordinator = view.restart();
  const exportResponse = await coordinator.fetch(view.request('/api/health/alert-subscriptions/audit/export?format=csv', undefined, 'admin'));
  assert.equal(exportResponse.status, 200, await exportResponse.clone().text());
  const bytes = Buffer.from(await exportResponse.arrayBuffer());
  assert.equal(exportResponse.headers.get('X-Subhub-Alert-Subscription-Audit-SHA256'), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(exportResponse.headers.get('X-Subhub-Alert-Subscription-Audit-Bytes'), String(bytes.length));
  assert.equal(exportResponse.headers.get('X-Subhub-Alert-Subscription-Audit-Sequence'), '2');
  assert.match(exportResponse.headers.get('X-Subhub-Audit-Signature') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(exportResponse.headers.get('X-Subhub-Audit-Filename'), 'alert-subscription-match-audit.csv');
  assert.match(bytes.toString(), /matched_subscription_ids/);
});

test('template rollback preview is read-only, apply is transactional and stale or overbroad plans fail closed', async context => {
  const view = fixture(context);
  let coordinator = view.restart();
  const call = (path: string, body?: unknown, account = 'admin') => coordinator.fetch(view.request(path, body, account));
  const create = await call('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'weekly', name: 'Weekly', filters: { statusClass: '5xx' },
    output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false } });
  assert.equal(create.status, 200, await create.clone().text());
  const update = await call('/api/audit/export-templates', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'weekly', name: 'Current', filters: { statusClass: '4xx' } });
  assert.equal(update.status, 200, await update.clone().text());
  const query = '/api/audit/export-templates/rollback-preview?id=weekly&targetRevision=1&fields=name,filters';
  assert.equal((await call(query, undefined, '')).status, 401);
  assert.equal((await call(query, undefined, 'reader')).status, 403);
  const previewResponse = await call(query);
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.fields, ['name', 'filters']);
  assert.equal(preview.changes.length, 2);
  assert.equal(JSON.stringify(view.stored.get('audit-export-templates')).includes('Current'), true);
  const apply = { action: 'apply', id: 'weekly', targetRevision: 1, fields: preview.fields,
    fingerprint: preview.fingerprint, confirmed: true };
  assert.equal((await call('/api/audit/export-templates/rollback', { ...apply, confirmed: false })).status, 400);
  const applied = await call('/api/audit/export-templates/rollback', apply);
  assert.equal(applied.status, 200, await applied.clone().text());
  const result = await applied.json() as any;
  assert.equal(result.newRevision, 3);
  assert.equal(result.template.name, 'Weekly');
  assert.equal(result.template.filters.statusClass, '5xx');
  coordinator = view.restart();
  assert.equal((await coordinator.fetch(view.request('/api/audit/export-templates/rollback', apply, 'admin'))).status, 409);

  const createShared = await call('/api/audit/export-templates', { action: 'create', expectedStateRevision: 3,
    id: 'access', name: 'Access', access: 'authenticated-summary',
    output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false } });
  assert.equal(createShared.status, 200, await createShared.clone().text());
  const revoke = await call('/api/audit/export-templates', { action: 'update', expectedStateRevision: 4,
    expectedRevision: 1, id: 'access', access: 'admin' });
  assert.equal(revoke.status, 200, await revoke.clone().text());
  const accessQuery = '/api/audit/export-templates/rollback-preview?id=access&targetRevision=1&fields=access';
  const accessPlan = await (await call(accessQuery)).json() as any;
  assert.equal(accessPlan.expandsAccess, true);
  const restoreAccess = { action: 'apply', id: 'access', targetRevision: 1, fields: ['access'],
    fingerprint: accessPlan.fingerprint, confirmed: true };
  assert.equal((await call('/api/audit/export-templates/rollback', restoreAccess)).status, 403);
  assert.equal((await call('/api/audit/export-templates/rollback', { ...restoreAccess, allowAccessExpansion: true })).status, 200);
});

test('retention ledger checksum survives restart and invalid data blocks reads, exports and policy commits', async context => {
  const view = fixture(context);
  let coordinator = view.restart();
  const endpoint = '/api/audit/retention-policy';
  const verify = `${endpoint}/audit/verify`;
  const call = (path: string, data?: unknown) => coordinator.fetch(view.request(path, data, 'admin'));
  const update = async (maxAgeDays: number) => {
    const preview = await (await call(`${endpoint}?maxAgeDays=${maxAgeDays}`)).json() as any;
    return call(endpoint, { expectedRevision: preview.policy.revision, maxAgeDays, expectedSequence: preview.expectedSequence,
      expectedPrunedEntries: preview.entriesToPrune, confirmed: true });
  };
  assert.equal((await coordinator.fetch(view.request(verify))).status, 401);
  assert.equal((await coordinator.fetch(view.request(verify, undefined, 'reader'))).status, 403);
  assert.equal((await call(`${verify}?extra=1`)).status, 400);
  assert.equal((await (await call(verify)).json() as any).integrity, 'empty');
  assert.equal((await update(3)).status, 200);
  assert.equal((await update(1)).status, 200);
  coordinator = view.restart();
  const checked = await (await call(verify)).json() as any;
  assert.equal(checked.integrity, 'verified');
  assert.equal(checked.sha256, view.stored.get('audit-retention-history-sha256'));
  assert.equal(checked.sequence, 2);
  const history = view.stored.get('audit-retention-history') as any;
  history.entries[0].at--;
  const damaged = structuredClone(history);
  coordinator = view.restart();
  const result = await (await call(verify)).json() as any;
  assert.equal(result.issue, 'CHECKSUM_MISMATCH');
  for (const path of [`${endpoint}/audit`, `${endpoint}/audit/export`]) {
    const response = await (await call(path)).json() as any;
    assert.equal(response.degraded, true);
    assert.deepEqual(response.entries, []);
  }
  assert.equal((await update(7)).status, 503);
  assert.equal((view.stored.get('audit-retention-policy') as any).revision, 2);
  assert.deepEqual(view.stored.get('audit-retention-history'), damaged);
  assert.equal(view.stored.get('audit-retention-history-sha256'), checked.sha256);
});

test('retention ledger repair restores only the latest verified policy checkpoint transactionally', async context => {
  const view = fixture(context);
  let coordinator = view.restart();
  const endpoint = '/api/audit/retention-policy';
  const call = (path: string, data?: unknown, account = 'admin') => coordinator.fetch(view.request(path, data, account));
  const update = async (maxAgeDays: number) => {
    const preview = await (await call(`${endpoint}?maxAgeDays=${maxAgeDays}`)).json() as any;
    return call(endpoint, { expectedRevision: preview.policy.revision, maxAgeDays, expectedSequence: preview.expectedSequence,
      expectedPrunedEntries: preview.entriesToPrune, confirmed: true });
  };
  assert.equal((await update(3)).status, 200);
  assert.equal((await update(1)).status, 200);
  const checkpoint = structuredClone(view.stored.get('audit-retention-history-checkpoint'));
  assert.equal((checkpoint as any).policyRevision, 2);
  const primary = view.stored.get('audit-retention-history') as any;
  primary.entries[0].at--;
  coordinator = view.restart();
  assert.equal((await call('/api/audit/retention-policy/audit/repair-preview', undefined, 'reader')).status, 403);
  const previewResponse = await call('/api/audit/retention-policy/audit/repair-preview');
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.repairable, true);
  assert.equal(preview.reason, 'VERIFIED_CHECKPOINT_AVAILABLE');
  const before = structuredClone(view.stored.get('audit-retention-policy'));
  const repaired = await call('/api/audit/retention-policy/audit/repair', { expectedPolicyRevision: preview.expectedPolicyRevision,
    fingerprint: preview.fingerprint, confirmed: true });
  assert.equal(repaired.status, 200, await repaired.clone().text());
  assert.deepEqual(view.stored.get('audit-retention-history'), (checkpoint as any).ledger);
  assert.equal(view.stored.get('audit-retention-history-sha256'), (checkpoint as any).checksum);
  assert.deepEqual(view.stored.get('audit-retention-policy'), before);
  coordinator = view.restart();
  assert.equal((await (await call('/api/audit/retention-policy/audit/verify')).json() as any).integrity, 'verified');
});

test('template CRUD and rollback atomically populate a private field-level audit with queryable exports', async context => {
  const view = fixture(context);
  const coordinator = view.restart();
  const call = (path: string, body?: unknown, account = 'admin') => coordinator.fetch(view.request(path, body, account));
  assert.equal((await call('/api/audit/export-templates/audit', undefined, 'reader')).status, 403);
  const create = await call('/api/audit/export-templates', { action: 'create', expectedStateRevision: 0,
    id: 'weekly', name: 'Weekly', filters: { statusClass: '5xx' },
    output: { format: 'json', scope: 'summary', groupBy: null, includeOutcomeRates: false } });
  assert.equal(create.status, 200, await create.clone().text());
  await call('/api/audit/export-templates', { action: 'update', expectedStateRevision: 1, expectedRevision: 1,
    id: 'weekly', name: 'Private name', filters: { statusClass: '4xx' }, access: 'authenticated-summary' });
  const preview = await (await call('/api/audit/export-templates/rollback-preview?id=weekly&targetRevision=1&fields=name,filters'))
    .json() as any;
  const rollback = await call('/api/audit/export-templates/rollback', { action: 'apply', id: 'weekly', targetRevision: 1,
    fields: preview.fields, fingerprint: preview.fingerprint, confirmed: true });
  assert.equal(rollback.status, 200, await rollback.clone().text());
  const audit = await (await call('/api/audit/export-templates/audit?templateId=weekly&limit=10')).json() as any;
  assert.deepEqual(audit.entries.map((entry: any) => entry.action), ['rollback', 'update', 'create']);
  assert.deepEqual(audit.entries[0].changedFields, ['name', 'filters']);
  assert.deepEqual([audit.entries[1].accessBefore, audit.entries[1].accessAfter], ['admin', 'authenticated-summary']);
  assert.deepEqual([audit.entries[2].accessBefore, audit.entries[2].accessAfter], [null, 'admin']);
  assert.doesNotMatch(JSON.stringify(audit), /Private name|Weekly/);
  const exported = await call('/api/audit/export-templates/audit/export?format=csv');
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('X-Subhub-Audit-Signature') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(exported.headers.get('X-Subhub-Audit-Filename'), 'audit-export-template-audit.csv');
  assert.match(exported.headers.get('X-Subhub-Audit-Template-Audit-SHA256') || '', /^[a-f0-9]{64}$/);
  assert.match(await exported.text(), /template_id/);
  assert.equal((view.stored.get('audit-export-template-audit') as any).sequence, 3);
});

test('rate limit capture/export and score delta alert rule evaluation persist DO state', async context => {
  const view = fixture(context);
  const now = Date.now();
  const snapshot = (at: number, score: number) => ({ nodeId: 'node-a', score, samples: 10, successes: score / 10,
    failures: 10 - score / 10, coverage: 'measured', at, observedThrough: at - 1000, windowDays: 7 });
  view.stored.set('score-snapshots', { version: 1, snapshots: [snapshot(now - 2 * 3_600_000, 90), snapshot(now - 3_600_000, 60)] });
  let coordinator = view.restart();
  const call = (path: string, body?: unknown, account = 'admin') => coordinator.fetch(view.request(path, body, account));
  assert.equal((await call('/api/rate-limits/report', undefined, 'reader')).status, 403);
  const captured = await call('/api/rate-limits/report', { action: 'capture', confirmed: true, expectedSequence: 0 });
  assert.equal(captured.status, 200, await captured.clone().text());
  assert.equal((await call('/api/rate-limits/report?category=alert_match')).status, 200);
  assert.equal((await call('/api/rate-limits/report/trends?category=alert_match&bucketMinutes=15', undefined, 'reader')).status, 403);
  const trendResponse = await call('/api/rate-limits/report/trends?category=alert_match&bucketMinutes=15');
  assert.equal(trendResponse.status, 200, await trendResponse.clone().text());
  const trend = await trendResponse.json() as any;
  assert.equal(trend.scope, 'api_rate_limit_capture_trends');
  assert.equal(trend.sampleCount, 1);
  assert.equal(trend.categories[0].buckets[0].sampleCount, 1);
  const download = await call('/api/rate-limits/report/export?format=csv&category=alert_match');
  assert.equal(download.status, 200);
  assert.match(download.headers.get('X-Subhub-Rate-Limit-Report-SHA256') || '', /^[a-f0-9]{64}$/);
  assert.match(await download.text(), /report_id/);

  const config = { enabled: true, rules: [{ id: 'quality-drop', metric: 'score-drop', windowDays: 7,
    threshold: 20, recoveryThreshold: 5, minSamples: 3, maxAgeHours: 24, maxGapHours: 24, suppressSeconds: 300 }] };
  assert.equal((await call('/api/health/scores/snapshot-delta-alerts', { action: 'configure', expectedRevision: 0, config })).status, 200);
  const evaluated = await call('/api/health/scores/snapshot-delta-alerts/evaluate', {});
  assert.equal(evaluated.status, 200, await evaluated.clone().text());
  assert.equal((await evaluated.json() as any).notifications[0].code, 'SCORE_SNAPSHOT_SCORE_DROP');
  coordinator = view.restart();
  const status = await (await call('/api/health/scores/snapshot-delta-alerts')).json() as any;
  assert.equal(status.configuration.state.revision, 1);
  assert.equal(status.alertState.incidents.length, 1);
  const repeated = await (await call('/api/health/scores/snapshot-delta-alerts/evaluate', {})).json() as any;
  assert.equal(repeated.notifications.length, 0);
});

test('audit evidence verification and rate-limit alert transitions are admin-only and durable', async context => {
  const view = fixture(context);
  const auditNow = Date.now() - 1000;
  view.stored.set('audit-log', appendAuditLog(undefined, { action: 'POST /api/settings', status: 200 }, auditNow));
  const oldEvidence = appendAuditLog(undefined, { action: 'POST /api/nodes/import', status: 200 }, Date.now() - 2 * 86_400_000);
  let coordinator = view.restart();
  const call = (path: string, body?: unknown, account?: string) => coordinator.fetch(view.request(path, body, account));
  for (const account of [undefined, 'reader']) {
    assert.equal((await call('/api/audit/export/verify', undefined, account)).status, account ? 403 : 401);
    assert.equal((await call('/api/audit/export/verify/batch', { items: [{ id: 'sample', log: null }] }, account)).status,
      account ? 403 : 401);
    assert.equal((await call('/api/audit/export/signature/rotation-report', undefined, account)).status,
      account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts', undefined, account)).status, account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/history', undefined, account)).status, account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/escalations/report', undefined, account)).status, account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/silence-audit', undefined, account)).status, account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/silence-audit/report?format=csv', undefined, account)).status,
      account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/report-subscriptions', undefined, account)).status, account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/report-subscriptions/delivery-audit', undefined, account)).status,
      account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/report-subscriptions/retry-policy', undefined, account)).status,
      account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/report-subscriptions', { action: 'subscribe' }, account)).status,
      account ? 403 : 401);
    assert.equal((await call('/api/rate-limits/alerts/report-subscriptions/retry-policy', { expectedRevision: 0,
      initialDelayMs: 60_000, maxDelayMs: 3_600_000, multiplier: 2, maxAttempts: 8 }, account)).status,
      account ? 403 : 401);
  }
  const evidenceResponse = await call('/api/audit/export/verify', undefined, 'admin');
  assert.equal(evidenceResponse.status, 200, await evidenceResponse.clone().text());
  const evidence = await evidenceResponse.json() as any;
  assert.equal(evidence.integrity, 'verified');
  assert.equal(evidence.expectedSequence, 1);
  assert.deepEqual(evidence.retainedRange, { from: 1, through: 1 });
  assert.deepEqual([evidence.retentionPolicy.revision, evidence.retentionPolicy.maxAgeDays,
    evidence.retentionPolicy.retentionMs, evidence.retentionPolicy.degraded], [0, 7, 7 * 86_400_000, false]);
  assert.equal((await call('/api/audit/export/verify?format=csv', undefined, 'admin')).status, 400);
  assert.equal((await call('/api/audit/export/verify/batch?extra=1', { items: [{ id: 'sample', log: oldEvidence }] }, 'admin')).status, 400);

  const batchResponse = await call('/api/audit/export/verify/batch', { items: [{ id: 'two-days-old', log: oldEvidence }] }, 'admin');
  assert.equal(batchResponse.status, 200, await batchResponse.clone().text());
  const batch = await batchResponse.json() as any;
  assert.deepEqual([batch.total, batch.verified, batch.partial, batch.invalid], [1, 1, 0, 0]);
  assert.deepEqual([batch.retentionPolicy.revision, batch.retentionPolicy.maxAgeDays,
    batch.retentionPolicy.retentionMs, batch.retentionPolicy.degraded], [0, 7, 7 * 86_400_000, false]);
  assert.equal(batch.entries[0].report.integrity, 'verified');

  const retentionPreview = await (await call('/api/audit/retention-policy?maxAgeDays=1', undefined, 'admin')).json() as any;
  const retentionUpdate = await call('/api/audit/retention-policy', { expectedRevision: retentionPreview.policy.revision,
    maxAgeDays: 1, expectedSequence: retentionPreview.expectedSequence,
    expectedPrunedEntries: retentionPreview.entriesToPrune, confirmed: true }, 'admin');
  assert.equal(retentionUpdate.status, 200, await retentionUpdate.clone().text());
  const afterPolicyChange = await call('/api/audit/export/verify/batch', { items: [{ id: 'two-days-old', log: oldEvidence }] }, 'admin');
  assert.equal(afterPolicyChange.status, 200, await afterPolicyChange.clone().text());
  const expiredBatch = await afterPolicyChange.json() as any;
  assert.deepEqual([expiredBatch.retentionPolicy.revision, expiredBatch.retentionPolicy.maxAgeDays,
    expiredBatch.retentionPolicy.retentionMs], [1, 1, 86_400_000]);
  assert.equal(expiredBatch.entries[0].report.integrity, 'partial');
  assert.equal(expiredBatch.entries[0].report.expiredEntries, 1);
  view.stored.set('audit-retention-policy', { version: 1, revision: 2, maxAgeDays: 2 });
  const degradedPolicyBatch = await call('/api/audit/export/verify/batch', { items: [{ id: 'two-days-old', log: oldEvidence }] }, 'admin');
  assert.equal(degradedPolicyBatch.status, 200, await degradedPolicyBatch.clone().text());
  const degradedPolicy = await degradedPolicyBatch.json() as any;
  assert.deepEqual([degradedPolicy.retentionPolicy.revision, degradedPolicy.retentionPolicy.maxAgeDays,
    degradedPolicy.retentionPolicy.degraded], [0, 7, true]);

  const empty = { utilizationPercent: null, blockedByGlobal: null, blockedByOwner: null, blockedByFairness: null,
    globalPressure: null };
  const silenceUntil = Date.now() + 60_000;
  const configuration = { enabled: true, rules: [{ id: 'write-pressure', category: 'write',
    warning: { ...empty, utilizationPercent: 1 }, critical: { ...empty, utilizationPercent: 3 },
    recovery: { ...empty, utilizationPercent: 0 }, reminderSeconds: 60, silenceUntil }] };
  const configured = await call('/api/rate-limits/alerts', { action: 'configure', expectedRevision: 0, config: configuration }, 'admin');
  assert.equal(configured.status, 200, await configured.clone().text());
  const silenceAuditResponse = await call('/api/rate-limits/alerts/silence-audit?category=write&limit=10', undefined, 'admin');
  assert.equal(silenceAuditResponse.status, 200, await silenceAuditResponse.clone().text());
  const silenceAudit = await silenceAuditResponse.json() as any;
  assert.equal(silenceAudit.sequence, 1);
  assert.equal(silenceAudit.entries[0].silenceUntil, silenceUntil);
  assert.equal((await call('/api/rate-limits/alerts/silence-audit?category=unknown', undefined, 'admin')).status, 400);
  const silenceReportResponse = await call('/api/rate-limits/alerts/silence-audit/report?category=write&granularity=day',
    undefined, 'admin');
  assert.equal(silenceReportResponse.status, 200, await silenceReportResponse.clone().text());
  const silenceReport = await silenceReportResponse.json() as any;
  assert.deepEqual([silenceReport.totals.changes, silenceReport.totals.started, silenceReport.totals.extended,
    silenceReport.totals.ended], [1, 1, 0, 0]);
  assert.ok(silenceReport.totals.requestedSilenceMs > 59_000 && silenceReport.totals.requestedSilenceMs <= 60_000);
  const silenceCsvResponse = await call('/api/rate-limits/alerts/silence-audit/report?category=write&format=csv',
    undefined, 'admin');
  assert.equal(silenceCsvResponse.status, 200, await silenceCsvResponse.clone().text());
  const silenceCsv = Buffer.from(await silenceCsvResponse.arrayBuffer());
  assert.equal(silenceCsvResponse.headers.get('X-Subhub-Rate-Limit-Silence-Report-SHA256'), createHash('sha256').update(silenceCsv).digest('hex'));
  assert.match(silenceCsv.toString(), /api_rate_limit_alert_silence_report/);
  assert.equal((await call('/api/rate-limits/alerts/silence-audit/report?format=xml', undefined, 'admin')).status, 400);
  assert.equal((await call('/api/rate-limits/alerts/report-subscriptions?extra=1', undefined, 'admin')).status, 400);
  const subscriptionCommand = { action: 'subscribe', expectedStateRevision: 0, id: 'daily-write', name: 'Daily write alerts',
    cadence: 'daily', ruleId: 'write-pressure', category: 'write' };
  const subscriptionResponse = await call('/api/rate-limits/alerts/report-subscriptions', subscriptionCommand, 'admin');
  assert.equal(subscriptionResponse.status, 200, await subscriptionResponse.clone().text());
  const subscriptionState = await subscriptionResponse.json() as any;
  assert.equal(subscriptionState.channel, 'coordinator_inbox');
  assert.equal(subscriptionState.subscriptions[0].cadence, 'daily');
  assert.equal((await call('/api/rate-limits/alerts/report-subscriptions', { ...subscriptionCommand, expectedStateRevision: 1 }, 'admin'))
    .status, 409);
  assert.equal((await call('/api/rate-limits/alerts/report-subscriptions', { ...subscriptionCommand, expectedStateRevision: 1,
    id: 'INVALID' }, 'admin')).status, 400);
  assert.equal((await call('/api/rate-limits/alerts', { action: 'configure', expectedRevision: 0, config: configuration }, 'admin')).status, 409);
  assert.equal((await call('/api/rate-limits/alerts?extra=1', undefined, 'admin')).status, 400);

  const captured = await call('/api/rate-limits/report', { action: 'capture', confirmed: true, expectedSequence: 0 }, 'admin');
  assert.equal(captured.status, 200, await captured.clone().text());
  const captureResult = await captured.json() as any;
  assert.equal(captureResult.alerts.degraded, false);
  assert.equal(captureResult.alerts.notifications.length, 0);
  assert.equal(view.stored.has('api-rate-limit-alert-state'), true);
  const historyResponse = await call('/api/rate-limits/alerts/history?category=write&limit=10', undefined, 'admin');
  assert.equal(historyResponse.status, 200, await historyResponse.clone().text());
  const history = await historyResponse.json() as any;
  assert.ok(history.entries.length >= 1);
  assert.ok(['opened', 'escalated'].includes(history.entries[0].kind));
  assert.equal(history.entries[0].delivery, 'silenced');
  const escalationResponse = await call('/api/rate-limits/alerts/escalations/report?category=write', undefined, 'admin');
  assert.equal(escalationResponse.status, 200, await escalationResponse.clone().text());
  const escalationReport = await escalationResponse.json() as any;
  assert.equal(escalationReport.totals.opened, 1);
  assert.equal(escalationReport.totals.silenced, 1);
  assert.equal(escalationReport.totals.delivered, 0);

  coordinator = view.restart();
  const restored = await (await call('/api/rate-limits/alerts', undefined, 'admin')).json() as any;
  assert.equal(restored.configuration.state.revision, 1);
  assert.equal(restored.state.state.incidents.length, 1);
  const afterRestart = await (await call('/api/rate-limits/alerts/history?category=write', undefined, 'admin')).json() as any;
  assert.deepEqual(afterRestart.entries.map((entry: any) => entry.id), history.entries.map((entry: any) => entry.id));
  const escalationAfterRestart = await (await call('/api/rate-limits/alerts/escalations/report?category=write', undefined, 'admin')).json() as any;
  assert.deepEqual(escalationAfterRestart.totals, escalationReport.totals);
  const restoredSilenceAudit = await (await call('/api/rate-limits/alerts/silence-audit?category=write', undefined, 'admin')).json() as any;
  assert.deepEqual(restoredSilenceAudit.entries.map((entry: any) => entry.id), [1]);
  const restoredSubscriptions = await (await call('/api/rate-limits/alerts/report-subscriptions', undefined, 'admin')).json() as any;
  assert.equal(restoredSubscriptions.subscriptions[0].id, 'daily-write');
  assert.equal((await call('/api/rate-limits/alerts/history?kind=unknown', undefined, 'admin')).status, 400);
});

test('live alerts persist subscription matches across restart while preview leaves no ledger and corruption blocks writes', async context => {
  const view = fixture(context);
  view.sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('health_alert_rules',
    JSON.stringify({ enabled: true, rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80,
      minSamples: 3, suppressSeconds: 300 }] }));
  const ledger = 'alert-subscription-match-audit';
  let coordinator = view.restart();
  const call = (path: string, body?: unknown) => coordinator.fetch(view.request(path, body, 'admin'));
  const created = await call('/api/health/alert-subscriptions', { action: 'create', expectedStateRevision: 0,
    id: 'quality', name: 'PRIVATE_TEAM', enabled: true, codes: ['HEALTH_SUCCESS_RATE_LOW'], minimumSeverity: 'alert' });
  assert.equal(created.status, 200, await created.clone().text());
  const preview = await call('/api/health/alerts?ids=node-a&preview=1');
  assert.equal(preview.status, 200, await preview.clone().text());
  const projected = (await preview.json() as any).subscriptionRouting;
  assert.equal(projected.matched, 1);
  assert.equal(projected.audit.recorded, false);
  assert.equal(view.stored.has(ledger), false);
  const live = await call('/api/health/alerts?ids=node-a');
  assert.equal(live.status, 200, await live.clone().text());
  assert.deepEqual((await live.json() as any).subscriptionRouting.audit, { recorded: true, degraded: false, sequence: 1 });
  assert.doesNotMatch(JSON.stringify(view.stored.get(ledger)), /PRIVATE|node-a|password/);
  coordinator = view.restart();
  const filtered = await call('/api/health/alert-subscriptions/audit?subscriptionId=quality&result=matched');
  const history = await filtered.json() as any;
  assert.equal(history.total, 1);
  assert.deepEqual(history.entries[0].decisions[0].matchedSubscriptionIds, ['quality']);
  const corrupt = { version: 1, sequence: 1, entries: [{ id: 1, unexpected: 'PRIVATE_DATA' }] };
  view.stored.set(ledger, structuredClone(corrupt));
  coordinator = view.restart();
  const next = await call('/api/health/alerts?ids=node-a');
  assert.deepEqual((await next.json() as any).subscriptionRouting.audit, { recorded: false, degraded: true });
  const degraded = await (await call('/api/health/alert-subscriptions/audit')).json() as any;
  assert.equal(degraded.degraded, true);
  assert.deepEqual(degraded.entries, []);
  assert.deepEqual(view.stored.get(ledger), corrupt);
});

test('live health alerts persist channel deduplication across restart while previews remain read-only', async context => {
  const view = fixture(context);
  view.sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('health_alert_rules',
    JSON.stringify({ enabled: true, rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80,
      minSamples: 3, suppressSeconds: 300 }] }));
  const channelPolicy = { version: 1, enabled: true, channels: [{ id: 'operations', kind: 'webhook', enabled: true,
    priority: 10, codes: ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_SUCCESS_RATE_RECOVERED'], dedupeSeconds: 60, suppressSeconds: 300,
    endpoint: 'https://hooks.example.invalid/route?token=PRIVATE_CHANNEL_TOKEN' }] };
  view.env.ALERT_CHANNEL_POLICY_JSON = JSON.stringify(channelPolicy);
  const stateKey = 'alert-channel-routing-state';
  let coordinator = view.restart();
  const call = (path: string) => coordinator.fetch(view.request(path, undefined, 'admin'));

  const preview = await call('/api/health/alerts?ids=node-a&preview=1');
  assert.equal(preview.status, 200, await preview.clone().text());
  const previewBody = await preview.json() as any;
  assert.equal(previewBody.channelRouting.routes[0].action, 'send');
  assert.equal(previewBody.channelRouting.routes[0].configured, true);
  assert.equal('state' in previewBody.channelRouting, false);
  assert.equal(view.stored.has(stateKey), false);

  const live = await call('/api/health/alerts?ids=node-a');
  assert.equal(live.status, 200, await live.clone().text());
  const liveBody = await live.json() as any;
  assert.equal(liveBody.channelRouting.routes[0].action, 'send');
  assert.equal(view.stored.has(stateKey), true);
  assert.doesNotMatch(JSON.stringify(liveBody), /PRIVATE_CHANNEL_TOKEN|hooks\.example|fingerprint/);
  assert.doesNotMatch(JSON.stringify(view.stored.get(stateKey)), /PRIVATE_CHANNEL_TOKEN|hooks\.example|HEALTH_SUCCESS_RATE_LOW/);

  coordinator = view.restart();
  await (coordinator as any).ready;
  const persistedBeforePreview = structuredClone(view.stored.get(stateKey));
  const previewAfterRestart = await (coordinator as any).application.CLOUD.routeAlertChannels(channelPolicy,
    [{ code: 'HEALTH_SUCCESS_RATE_LOW' }], false);
  assert.equal(previewAfterRestart.routes[0].action, 'deduplicated');
  assert.deepEqual(view.stored.get(stateKey), persistedBeforePreview);
  const emptyRoute = await (coordinator as any).application.CLOUD.routeAlertChannels(channelPolicy, [], true);
  assert.deepEqual(emptyRoute.routes, []);
  assert.deepEqual(view.stored.get(stateKey), persistedBeforePreview);
  const afterRestart = await (coordinator as any).application.CLOUD.routeAlertChannels(channelPolicy,
    [{ code: 'HEALTH_SUCCESS_RATE_LOW' }], true);
  assert.equal(afterRestart.routes[0].action, 'deduplicated');
  assert.equal(afterRestart.notifications, 0);

  const recoveredHistory = Array.from({ length: 3 }, () => ({ t: new Date(Date.now() - 1000).toISOString(), ok: 1, ms: 20 }));
  view.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run(JSON.stringify(recoveredHistory), 'node-a');
  const recoveryResponse = await call('/api/health/alerts?ids=node-a');
  assert.equal(recoveryResponse.status, 200, await recoveryResponse.clone().text());
  const recoveryBody = await recoveryResponse.json() as any;
  assert.deepEqual(recoveryBody.notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.deepEqual(recoveryBody.channelRouting.routes.map((route: any) => [route.code, route.action]),
    [['HEALTH_SUCCESS_RATE_RECOVERED', 'send']]);

  const corrupt = { version: 1, entries: [{ key: 'not-a-key', lastDeliveredAt: Date.now(), suppressedUntil: Date.now() }] };
  view.stored.set(stateKey, structuredClone(corrupt));
  coordinator = view.restart();
  await (coordinator as any).ready;
  await assert.rejects((coordinator as any).application.CLOUD.routeAlertChannels(channelPolicy,
    [{ code: 'HEALTH_SUCCESS_RATE_LOW' }], true), /告警渠道状态存储损坏/);
  assert.deepEqual(view.stored.get(stateKey), corrupt);
  const priorHealthState = structuredClone(view.stored.get('health-alerts'));
  const unavailable = await call('/api/health/alerts?ids=node-a');
  assert.equal(unavailable.status, 503);
  assert.deepEqual(view.stored.get(stateKey), corrupt);
  assert.deepEqual(view.stored.get('health-alerts'), priorHealthState);
});

test('administrator score pages compare only selected nodes across restart and reuse cached observations', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-13T12:00:00Z') });
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-b', 'PRIVATE_NAME', '{}', 'trojan', 'PRIVATE_ENDPOINT', 443, 'fp-b', '[]', '2026-12-12');
  const earlier = Date.now() - 3_600_000;
  const snapshots = ['deleted-node', 'node-a', 'node-b'].map(nodeId => ({ nodeId, score: 100, samples: 3,
    coverage: 'measured', at: earlier, observedThrough: earlier, windowDays: 7 }));
  view.stored.set('score-snapshots', { version: 1, snapshots });
  const before = view.changes();
  let coordinator = view.restart();
  const page = async (path: string) => {
    const response = await coordinator.fetch(view.request(path, undefined, 'admin'));
    assert.equal(response.status, 200);
    return await response.json() as any;
  };
  const first = await page('/api/v1/health/scores?limit=1');
  assert.equal(first.nextCursor, 'node-a');
  assert.equal(first.snapshotSummary.lower, 1);
  assert.equal(first.nodes[0].snapshotComparison.scoreDelta, -33);
  assert.doesNotMatch(JSON.stringify(first), /node-b|deleted-node|PRIVATE/);
  const cached = await page('/api/health/scores?limit=1');
  assert.deepEqual(cached.nodes, first.nodes);
  assert.equal(view.queries.filter(query => query.includes('length(history)')).length, 1);
  coordinator = view.restart();
  const second = await page(`/api/health/scores?limit=1&after=${first.nextCursor}`);
  assert.equal(second.nextCursor, null);
  assert.equal(second.snapshotSummary.noLongerScored, 1);
  assert.equal(second.nodes[0].snapshotComparison.scoreDelta, null);
  assert.doesNotMatch(JSON.stringify(second), /node-a|deleted-node|PRIVATE/);
  const different = await page('/api/health/scores?ids=node-b&days=14');
  assert.equal(different.snapshotSummary.noBaseline, 1);
  assert.equal(different.nodes[0].snapshotComparison, null);
  assert.deepEqual(view.stored.get('score-snapshots'), { version: 1, snapshots });
  assert.equal(view.changes(), before);
});

test('minDrops filters both score and snapshot rows after paging while preserving the cursor and cached evidence', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-13T12:00:00Z') });
  const view = fixture(context);
  const history = [1, 0, 0].map(ok => ({ t: new Date(Date.now() - 1000).toISOString(), ok, ms: 20 }));
  view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-b', 'PRIVATE_NAME', '{}', 'trojan', 'PRIVATE_ENDPOINT', 443, 'fp-b', JSON.stringify(history), '2026-12-12');
  const prior = (nodeId: string, score: number, hours: number) => {
    const at = Date.now() - hours * 3_600_000;
    return { nodeId, score, samples: 3, coverage: 'measured', at, observedThrough: at, windowDays: 7 };
  };
  const snapshots = [prior('node-a', 100, 1), prior('node-b', 67, 1), prior('node-b', 100, 2)];
  view.stored.set('score-snapshots', { version: 1, snapshots });
  const before = view.changes(), coordinator = view.restart();
  const page = async (path: string) => {
    const response = await coordinator.fetch(view.request(path, undefined, 'admin'));
    assert.equal(response.status, 200, path);
    return await response.json() as any;
  };
  const empty = await page('/api/v1/health/scores?limit=1&minDrops=2');
  assert.deepEqual(empty.filter, { minDrops: 2, selectedNodes: 1, matchingNodes: 0 });
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.history.nodes, []);
  assert.equal(empty.snapshotSummary.lower, 1);
  assert.equal(empty.nextCursor, 'node-a');
  const full = await page('/api/health/scores?limit=1');
  assert.equal(full.filter, undefined);
  assert.equal(full.nodes[0].snapshotHistory.consecutiveDrops, 1);
  assert.equal(full.history.nodes[0].id, 'node-a');
  assert.deepEqual(full.snapshotSummary, empty.snapshotSummary);
  assert.equal(view.queries.filter(query => query.includes('length(history)')).length, 1);
  const second = await page(`/api/health/scores?limit=1&minDrops=2&after=${empty.nextCursor}`);
  assert.equal(second.nodes[0].id, 'node-b');
  assert.equal(second.nodes[0].snapshotHistory.consecutiveDrops, 2);
  assert.equal(second.history.nodes[0].snapshots.length, 2);
  assert.equal(second.nextCursor, null);
  const mixed = await page('/api/health/scores?minDrops=2&ids=node-b,node-a');
  assert.deepEqual(mixed.filter, { minDrops: 2, selectedNodes: 2, matchingNodes: 1 });
  assert.equal(mixed.snapshotSummary.lower, 2);
  assert.deepEqual(mixed.nodes, second.nodes);
  assert.deepEqual(mixed.history, second.history);
  assert.doesNotMatch(JSON.stringify(mixed), /node-a|PRIVATE/);
  assert.equal((await page('/api/health/scores?minDrops=10&ids=node-a,node-b')).filter.matchingNodes, 0);
  assert.equal(view.queries.filter(query => query.includes('length(history)')).length, 3);
  assert.deepEqual(view.stored.get('score-snapshots'), { version: 1, snapshots });
  assert.equal(view.changes(), before);
});

test('score filters reject invalid selections, snapshot capture and missing history service before reading evidence', async context => {
  const view = fixture(context), coordinator = view.restart(), before = view.changes();
  for (const value of ['', '0', '-1', '01', '11', '1.5', '1e0', '%2B1', '1&minDrops=1', '1&extra=2', '1&days=5']) {
    const response = await coordinator.fetch(view.request('/api/health/scores?minDrops=' + value, undefined, 'admin'));
    assert.equal(response.status, 400, value);
  }
  assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot?minDrops=1', {}, 'admin'))).status, 400);
  const request = view.request('/api/health/scores?minDrops=1', undefined, 'admin');
  const offline = await apiRoutes['GET /api/health/scores']({ request, url: new URL(request.url), env: view.env, data: {} });
  assert.equal(offline.status, 503);
  assert.ok(view.queries.every(query => !query.includes('length(history)')));
  assert.equal(view.changes(), before);
});
