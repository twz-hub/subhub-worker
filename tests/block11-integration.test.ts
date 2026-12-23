import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types';
import { FINGERPRINT_VERSION } from '../src/parser';
import { saveAutoBackup } from '../src/backups';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://phase11.example.invalid';
const secret = 'synthetic-phase11-session-secret-at-least-32-characters';

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash',
    '0005_backup_integrity', '0006_backup_chunk_integrity', '0012_backup_retention_protections', '0014_backup_recovery_point_page_index']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'PRIVATE_PASSWORD_SHA', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,created,node_ids) VALUES(?,?,?,?,?)')
    .run('source-a', 'PRIVATE_SOURCE_NAME', 'https://provider.private/PRIVATE_TOKEN', '', '[]');
  for (const [nodeId, pinned, lastCheck] of [['never-pin', 1, null], ['never', 0, null], ['checked', 1, '2026-12-01T00:00:00Z']] as const) {
    sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created,last_check,pinned) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(nodeId, 'PRIVATE_NAME', JSON.stringify({ type: 'trojan', server: 'pool.private', port: 443, password: 'PRIVATE_PASSWORD' }),
        'trojan', 'pool.private', 443, nodeId.padEnd(64, 'a'), 'US', '', lastCheck, pinned);
  }
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const queries: string[] = [];
  const db = { prepare(sql: string) {
    let values: any[] = [];
    const execute = () => {
      queries.push(sql);
      const results = sqlite.prepare(sql).all(...values);
      const written = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)
        ? Number(sqlite.prepare('SELECT changes() AS n').get()!.n) : 0;
      return { results, success: true, meta: { changes: written, rows_written: written, rows_read: results.length } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; }, all: async () => execute(),
      run: async () => execute(), first: async () => execute().results[0] ?? null };
    return statement;
  }, batch: async (statements: Array<{ all(): Promise<unknown> }>) => Promise.all(statements.map(statement => statement.all())) };
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys)) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    transaction: async (work: (transaction: unknown) => Promise<unknown>) => {
      const writes = new Map<string, unknown>(), removals = new Set<string>();
      const result = await work({
        get: async (key: string) => structuredClone(stored.get(key)),
        put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) writes.set(key, structuredClone(value)); },
        delete: async (keys: string[]) => { for (const key of keys) removals.add(key); },
      });
      for (const key of removals) stored.delete(key);
      for (const [key, value] of writes) stored.set(key, value);
      return result;
    },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { queries, changes, sqlite, stored, env, restart() { coordinator = new SubHubCoordinator(state, env); }, call(path: string, account?: string, body?: unknown) {
    const headers = new Headers();
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return coordinator.fetch(new Request(origin + path, { headers, method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  } };
}

test('stored restore API rejects a stale preview hash before applying backup data', async context => {
  const view = fixture(context);
  await saveAutoBackup(view.env);
  const [{ name }] = view.sqlite.prepare('SELECT name FROM backups').all() as Array<{ name: string }>;
  const previewResponse = await view.call('/api/backups/restore-preview', 'admin', { name });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as { contentSha256: string; targetSha256: string };
  assert.match(preview.contentSha256, /^[a-f0-9]{64}$/);
  assert.match(preview.targetSha256, /^[a-f0-9]{64}$/);

  view.sqlite.prepare("UPDATE nodes SET status='alive' WHERE id='checked'").run();
  await saveAutoBackup(view.env);
  const stale = await view.call('/api/backups/restore', 'admin', { name, confirmed: true,
    expectedSha256: preview.contentSha256, expectedTargetSha256: preview.targetSha256 });
  assert.equal(stale.status, 400);
  assert.equal(view.sqlite.prepare("SELECT status FROM nodes WHERE id='checked'").get()!.status, 'alive');

  view.sqlite.prepare("UPDATE nodes SET status='dead' WHERE id='checked'").run();
  await saveAutoBackup(view.env);
  const latestResponse = await view.call('/api/backups/restore-preview', 'admin', { name });
  const latest = await latestResponse.json() as { contentSha256: string; targetSha256: string };
  view.sqlite.prepare("UPDATE nodes SET status='alive' WHERE id='checked'").run();
  const staleTarget = await view.call('/api/backups/restore', 'admin', { name, confirmed: true,
    expectedSha256: latest.contentSha256, expectedTargetSha256: latest.targetSha256 });
  assert.equal(staleTarget.status, 409);
  assert.equal(view.sqlite.prepare("SELECT status FROM nodes WHERE id='checked'").get()!.status, 'alive');
  const currentResponse = await view.call('/api/backups/restore-preview', 'admin', { name });
  const current = await currentResponse.json() as { contentSha256: string; targetSha256: string };
  const restored = await view.call('/api/backups/restore', 'admin', { name, confirmed: true,
    expectedSha256: current.contentSha256, expectedTargetSha256: current.targetSha256 });
  assert.equal(restored.status, 200, JSON.stringify(await restored.json()));
  assert.equal(view.sqlite.prepare("SELECT status FROM nodes WHERE id='checked'").get()!.status, 'dead');
});

test('source forecast authorizes before source reads and shares the versioned route contract', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) {
    assert.equal((await view.call(prefix + '/subs/forecast')).status, 401);
    assert.equal((await view.call(prefix + '/subs/forecast', 'reader')).status, 403);
  }
  assert.ok(view.queries.every(query => !/FROM subscriptions/i.test(query)));
  assert.equal(view.changes(), before);
  const response = await view.call('/api/v1/subs/forecast', 'admin');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
  const report = await response.json() as any;
  assert.equal(report.summary.sourceCount, 1);
  assert.equal(report.summary.unknown, 1);
  assert.equal(report.methodology.reportOnly, true);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|provider\.private|TOKEN|password|url/i);
  assert.equal(view.changes(), before);
  assert.equal((await view.call('/api/subs/forecast?unexpected=1', 'admin')).status, 400);
});

test('node pool plans are bounded read-only selections with strict queries and no connection fields', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) {
    assert.equal((await view.call(prefix + '/nodes/pool-plan')).status, 401);
    assert.equal((await view.call(prefix + '/nodes/pool-plan', 'reader')).status, 403);
  }
  assert.ok(view.queries.every(query => !/FROM nodes/i.test(query)));
  const response = await view.call('/api/v1/nodes/pool-plan?limit=2', 'admin');
  assert.equal(response.status, 200);
  const plan = await response.json() as any;
  assert.deepEqual(plan.candidates.map((node: any) => node.id), ['never-pin', 'never']);
  assert.equal(plan.metrics.inventorySize, 3);
  assert.equal(plan.metrics.retained, 2);
  assert.equal(plan.nextCursorId, 'never');
  assert.equal(plan.wrap, true);
  assert.equal(plan.metrics.remainingAfterPage, null);
  assert.deepEqual(plan.metrics.nextPageOverlap, { repeatedNodes: 1, newNodes: 1 });
  assert.deepEqual(plan.metrics.priorityBuckets.map((bucket: any) => bucket.selectedBatchPercent), [100, 0, 0]);
  assert.deepEqual(plan.metrics.priorityBuckets.map((bucket: any) => bucket.checkAtRanges), [
    { eligible: null, selected: null, deferred: null },
    { eligible: { oldest: Date.parse('2026-12-01T00:00:00Z'), newest: Date.parse('2026-12-01T00:00:00Z') }, selected: null,
      deferred: { oldest: Date.parse('2026-12-01T00:00:00Z'), newest: Date.parse('2026-12-01T00:00:00Z') } },
    { eligible: null, selected: null, deferred: null },
  ]);
  assert.equal(plan.schedulerChanged, false);
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE|pool\.private|password|detail|server/i);
  const pinnedOnly = await (await view.call('/api/nodes/pool-plan?pinned=only&limit=3', 'admin')).json() as any;
  assert.deepEqual(pinnedOnly.candidates.map((node: any) => node.id), ['never-pin', 'checked']);
  assert.deepEqual(pinnedOnly.filter, { priority: null, pinned: 'only', matchingNodes: 2, excludedNodes: 1 });
  const routine = await (await view.call('/api/v1/nodes/pool-plan?pinned=exclude&limit=3', 'admin')).json() as any;
  assert.deepEqual(routine.candidates.map((node: any) => node.id), ['never']);
  assert.deepEqual(routine.filter, { priority: null, pinned: 'exclude', matchingNodes: 1, excludedNodes: 2 });
  const nextPage = await view.call('/api/nodes/pool-plan?limit=2&after=never', 'admin');
  assert.deepEqual((await nextPage.json() as any).candidates.map((node: any) => node.id), ['checked', 'never-pin']);
  assert.equal(view.changes(), before);
  for (const query of ['limit=0', 'limit=101', 'limit=2&limit=3', 'limit=', 'after=bad%2Fid', 'after=a&after=b', 'unknown=x',
    'maxAgeMinutes=0', 'maxAgeMinutes=43201', 'maxAgeMinutes=1&maxAgeMinutes=2', 'maxStaleMinutes=30',
    'maxAgeMinutes=10&maxStaleMinutes=10', 'maxAgeMinutes=10&maxStaleMinutes=43201',
    'pinned=invalid', 'pinned=only&pinned=exclude']) {
    assert.equal((await view.call('/api/nodes/pool-plan?' + query, 'admin')).status, 400, query);
  }
  assert.ok(view.queries.filter(query => /FROM nodes/i.test(query)).every(query => query === 'SELECT id,last_check,pinned FROM nodes ORDER BY id LIMIT 5001'));
});

test('node pool age-first strategy is available through the read-only API', async context => {
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created,last_check,pinned) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run('older-unpinned', 'PRIVATE_NAME', JSON.stringify({ type: 'trojan', server: 'pool.private', port: 443, password: 'PRIVATE_PASSWORD' }),
      'trojan', 'pool.private', 443, 'c'.repeat(64), 'US', '', '2026-11-30T00:00:00Z', 0);
  const priorityOrder = await (await view.call('/api/nodes/pool-plan?limit=4&strategy=priority', 'admin')).json() as any;
  const ageOrderResponse = await view.call('/api/nodes/pool-plan?limit=4&strategy=age_first', 'admin');
  assert.equal(ageOrderResponse.status, 200);
  const ageOrder = await ageOrderResponse.json() as any;
  assert.deepEqual(priorityOrder.candidates.map((node: any) => node.id), ['never-pin', 'never', 'checked', 'older-unpinned']);
  assert.deepEqual(ageOrder.candidates.map((node: any) => node.id), ['never-pin', 'never', 'older-unpinned', 'checked']);
  assert.equal((await view.call('/api/nodes/pool-plan?strategy=unknown', 'admin')).status, 400);
});

test('pool age filter excludes the exact cutoff and combines with priority after a clock tick', async context => {
  const checkedAt = Date.parse('2026-12-01T00:00:00Z');
  context.mock.timers.enable({ apis: ['Date'], now: checkedAt + 86_400_000 });
  const view = fixture(context), before = view.changes();
  const path = '/nodes/pool-plan?maxAgeMinutes=1440&wrap=0';
  const first = await (await view.call('/api' + path, 'admin')).json() as any;
  assert.deepEqual(first.filter, { priority: null, maxAgeMinutes: 1440, cutoffAt: checkedAt, matchingNodes: 2, excludedNodes: 1 });
  assert.deepEqual(first.metrics.ageEligibilityForecast, {
    nextAt: checkedAt + 86_400_001, inMs: 1, nodes: 1,
    byPriority: { never_checked: 0, pinned: 1, oldest_check: 0 },
  });
  assert.deepEqual(first.candidates.map((row: any) => row.id), ['never-pin', 'never']);
  context.mock.timers.tick(1);
  const expired = await (await view.call('/api/v1' + path + '&priority=pinned', 'admin')).json() as any;
  assert.deepEqual(expired.candidates.map((row: any) => row.id), ['checked']);
  assert.equal(expired.metrics.ageEligibilityForecast, null);
  assert.equal(expired.filter.cutoffAt, checkedAt + 1);
  const bounded = await (await view.call('/api/nodes/pool-plan?maxAgeMinutes=10&maxStaleMinutes=2000&wrap=0', 'admin')).json() as any;
  assert.deepEqual(bounded.candidates.map((row: any) => row.id), ['checked']);
  assert.deepEqual(bounded.filter, { priority: null, maxAgeMinutes: 10, cutoffAt: checkedAt + 86_400_001 - 10 * 60_000,
    maxStaleMinutes: 2000, maxStaleCutoffAt: checkedAt + 86_400_001 - 2000 * 60_000, matchingNodes: 1, excludedNodes: 2 });
  assert.equal(view.changes(), before);
});

test('pool plan wrap=0 can finish across API aliases without replaying selected rows', async context => {
  const view = fixture(context), before = view.changes();
  const inventoryReads = () => view.queries.filter(query => /FROM nodes/i.test(query)).length;
  for (const query of ['wrap=', 'wrap=00', 'wrap=true', 'wrap=2', 'wrap=0&wrap=1', 'wrap=0&wrap=0']) {
    assert.equal((await view.call('/api/v1/nodes/pool-plan?' + query, 'admin')).status, 400, query);
  }
  assert.equal(inventoryReads(), 0);
  const first = await (await view.call('/api/nodes/pool-plan?limit=2&wrap=0', 'admin')).json() as any;
  assert.equal(first.wrap, false);
  assert.equal(first.metrics.remainingAfterPage, 1);
  assert.deepEqual(first.metrics.nextPageOverlap, { repeatedNodes: 0, newNodes: 1 });
  assert.deepEqual(first.metrics.nextPage, { byPriority: { never_checked: 0, pinned: 1, oldest_check: 0 }, cursorWrappedSelected: 0 });
  assert.deepEqual(first.metrics.deferredPageRanges, { never_checked: null, pinned: { first: 1, last: 1 }, oldest_check: null });
  assert.equal(first.nextCursorId, 'never');
  const path = '/api/v1/nodes/pool-plan?limit=2&after=' + first.nextCursorId;
  const last = await (await view.call(path + '&wrap=0', 'admin')).json() as any;
  assert.deepEqual([...first.candidates, ...last.candidates].map(node => node.id), ['never-pin', 'never', 'checked']);
  assert.equal(last.metrics.remainingAfterPage, 0);
  assert.equal(last.metrics.nextPage, null);
  assert.equal(last.metrics.nextPageOverlap, null);
  assert.deepEqual(last.metrics.deferredPageRanges, { never_checked: null, pinned: null, oldest_check: null });
  assert.equal(last.nextCursorId, null);
  assert.equal(last.schedulerChanged, false);
  const rotating = await (await view.call(path + '&wrap=1', 'admin')).json() as any;
  assert.deepEqual(rotating.candidates.map((node: any) => node.id), ['checked', 'never-pin']);
  assert.deepEqual(rotating.metrics.nextPageOverlap, { repeatedNodes: 1, newNodes: 1 });
  assert.deepEqual(rotating.metrics.nextPage, { byPriority: { never_checked: 1, pinned: 1, oldest_check: 0 }, cursorWrappedSelected: 0 });
  assert.deepEqual(rotating.metrics.deferredPageRanges, { never_checked: { first: 1, last: 1 }, pinned: null, oldest_check: null });
  assert.equal(inventoryReads(), 3);
  assert.equal(view.changes(), before);
});

test('pool priority selection pages only matching candidates and rejects invalid filters before inventory reads', async context => {
  const view = fixture(context), before = view.changes();
  const path = '/api/nodes/pool-plan?priority=';
  assert.equal((await view.call(path + 'pinned')).status, 401);
  assert.equal((await view.call(path + 'pinned', 'reader')).status, 403);
  for (const value of ['', 'PINNED', 'pinned%20', 'other', 'pinned&priority=pinned', 'pinned&priority=never_checked']) {
    assert.equal((await view.call(path + value, 'admin')).status, 400, value);
  }
  const reads = () => view.queries.filter(query => /FROM nodes/i.test(query));
  assert.equal(reads().length, 0);
  const page = async (query: string, prefix = '/api') => {
    const response = await view.call(`${prefix}/nodes/pool-plan?wrap=0&limit=1&priority=${query}`, 'admin');
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.schedulerChanged, false);
    assert.equal(result.metrics.inventorySize, 3);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|pool\.private|password|detail|server/i);
    return result;
  };
  const first = await page('never_checked');
  assert.deepEqual(first.filter, { priority: 'never_checked', matchingNodes: 2, excludedNodes: 1 });
  assert.deepEqual(first.metrics.remainingTraversal, { pages: 1, byPriority: { never_checked: 1, pinned: 0, oldest_check: 0 } });
  assert.equal(first.nextCursorId, 'never-pin');
  assert.equal(first.metrics.remainingAfterPage, 1);
  const last = await page('never_checked&after=' + first.nextCursorId, '/api/v1');
  assert.deepEqual(first.metrics.nextPage, {
    byPriority: Object.fromEntries(last.metrics.priorityBuckets.map((bucket: any) => [bucket.reason, bucket.selected])),
    cursorWrappedSelected: last.metrics.cursorWrappedSelected,
  });
  assert.equal(last.candidates[0].id, 'never');
  assert.deepEqual(last.metrics.remainingTraversal, { pages: 0, byPriority: { never_checked: 0, pinned: 0, oldest_check: 0 } });
  assert.deepEqual(last.metrics.priorityBuckets.map((bucket: any) => bucket.deferredInventoryPercent), [33.3, 33.3, 0]);
  assert.deepEqual(last.metrics.priorityBuckets.map((bucket: any) => bucket.selectedBatchPercent), [100, 0, 0]);
  assert.equal(last.nextCursorId, null);
  assert.equal(last.metrics.remainingAfterPage, 0);
  const pinned = await page('pinned&after=' + first.nextCursorId);
  assert.equal(pinned.cursorStatus, 'stale_restart');
  assert.equal(pinned.candidates[0].id, 'checked');
  const empty = await page('oldest_check');
  assert.deepEqual(empty.candidates, []);
  assert.equal(empty.metrics.nextPage, null);
  assert.equal(empty.filter.excludedNodes, 3);
  assert.equal(reads().length, 4);
  assert.equal(view.changes(), before);
});

test('manual daily backup refresh requires explicit admin confirmation and stays same-day', async context => {
  const view = fixture(context), before = view.changes();
  assert.equal((await view.call('/api/backups/refresh', undefined, { confirmed: true })).status, 401);
  assert.equal((await view.call('/api/backups/refresh', 'reader', { confirmed: true })).status, 403);
  assert.equal((await view.call('/api/backups/refresh', 'admin', { confirmed: false })).status, 400);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM backups').get()!.count, 0);
  const first = await view.call('/api/v1/backups/refresh', 'admin', { confirmed: true });
  assert.equal(first.status, 200);
  assert.match((await first.json() as any).name, /^subhub-auto-\d{8}\.json$/);
  const changesAfterRefresh = view.changes();
  assert.ok(changesAfterRefresh > before);
  const repeated = await view.call('/api/backups/refresh', 'admin', { confirmed: true });
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json() as any).refreshed, false);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM backups').get()!.count, 1);
  assert.equal((await view.call('/api/backups/refresh?unexpected=1', 'admin', { confirmed: true })).status, 400);
});

test('backup inventory is admin-only, bounded, versioned and audited by fixed route', async context => {
  const view = fixture(context);
  await saveAutoBackup(view.env);
  assert.equal((await view.call('/api/backups')).status, 401);
  assert.equal((await view.call('/api/backups', 'reader')).status, 403);

  const response = await view.call('/api/v1/backups?limit=1', 'admin');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
  const page = await response.json() as any;
  assert.equal(page.retained, 1);
  assert.equal(page.limit, 1);
  assert.equal(page.backups.length, 1);
  assert.deepEqual(page.recoveryPoints, page.backups);
  assert.equal(page.nextBefore, null);

  for (const query of ['?limit=0', '?limit=15', '?limit=1&limit=2', '?before=invalid', '?unexpected=1']) {
    assert.equal((await view.call('/api/backups' + query, 'admin')).status, 400, query);
  }
  const audit = await view.call('/api/audit?action=GET%20%2Fapi%2Fbackups', 'admin');
  assert.equal(audit.status, 200);
  const entries = (await audit.json() as any).entries;
  assert.ok(entries.some((entry: any) => entry.action === 'GET /api/backups' && entry.status === 200));
  assert.doesNotMatch(JSON.stringify(entries), /limit=1|before=|subhub-auto/);
});

test('backup protection API requires admin confirmation, protects retention, audits fixed actions and supports release', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/backups/protections')).status, 401);
  assert.equal((await view.call('/api/backups/protections', 'reader')).status, 403);
  assert.equal((await view.call('/api/backups/protections', 'admin', { action: 'protect', confirmed: true })).status, 400);

  const refreshed = await view.call('/api/backups/refresh', 'admin', { confirmed: true });
  assert.equal(refreshed.status, 200);
  const backupName = (await refreshed.json() as any).name;
  const initial = await view.call('/api/backups/protections', 'admin');
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json() as any).protections, []);

  const protectedResponse = await view.call('/api/v1/backups/protections', 'admin', {
    action: 'protect', confirmed: true, expectedStateRevision: 0, expectedRevision: 0,
    name: backupName, expiresInDays: 30,
  });
  assert.equal(protectedResponse.status, 200, await protectedResponse.clone().text());
  const protection = await protectedResponse.json() as any;
  assert.equal(protection.stateRevision, 1);
  assert.equal(protection.revision, 1);
  assert.match(protection.contentSha256, /^[a-f0-9]{64}$/);
  assert.equal((await view.call('/api/backups/protections', 'admin', { action: 'protect', confirmed: true,
    expectedStateRevision: 0, expectedRevision: 0, name: backupName, expiresInDays: 30 })).status, 409);
  assert.equal((await view.call('/api/backups/delete', 'admin', { name: backupName })).status, 409);
  const listed = await view.call('/api/backups/protections', 'admin');
  assert.equal(listed.status, 200);
  const listedReport = await listed.json() as any;
  assert.equal(listedReport.protections[0].active, true);
  assert.doesNotMatch(JSON.stringify(listedReport), /PRIVATE_PASSWORD|PRIVATE_SOURCE|provider\.private/);

  const audit = await view.call('/api/audit?action=POST%20%2Fapi%2Fbackups%2Fprotections', 'admin');
  assert.equal(audit.status, 200);
  assert.ok(((await audit.json() as any).entries as any[]).some(entry => entry.action === 'POST /api/backups/protections' && entry.status === 200));
  const released = await view.call('/api/backups/protections', 'admin', { action: 'release', confirmed: true,
    expectedStateRevision: 1, expectedRevision: 1, name: backupName });
  assert.equal(released.status, 200, await released.clone().text());
  assert.equal((await view.call('/api/backups/delete', 'admin', { name: backupName })).status, 200);
});

test('backup protection API fails closed when a protected backup changes or protection state is damaged', async context => {
  const view = fixture(context);
  const refreshed = await view.call('/api/backups/refresh', 'admin', { confirmed: true });
  const name = (await refreshed.json() as any).name;
  const digest = view.sqlite.prepare('SELECT sha256 FROM backups WHERE name=?').get(name)!.sha256;
  const protectedResponse = await view.call('/api/backups/protections', 'admin', { action: 'protect', confirmed: true,
    expectedStateRevision: 0, expectedRevision: 0, name, expiresInDays: 30 });
  assert.equal(protectedResponse.status, 200);
  view.sqlite.prepare('UPDATE backup_chunks SET body=? WHERE name=?').run('{}', name);
  assert.equal((await view.call('/api/backups/protections', 'admin')).status, 503);
  assert.equal(view.sqlite.prepare('SELECT sha256 FROM backups WHERE name=?').get(name)!.sha256, digest);
  view.sqlite.prepare('DELETE FROM backup_protection_state').run();
  assert.equal((await view.call('/api/backups/protections', 'admin')).status, 503);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM backup_protections').get()!.count, 1);
});

test('alert incident evidence survives coordinator restarts and empty selections without D1 writes', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-13T12:00:00Z') });
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('health_alert_rules', JSON.stringify({ enabled: true,
    rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80, minSamples: 3, suppressSeconds: 3600 }] }));
  const history = (outcomes: number[]) => JSON.stringify(outcomes.map((ok, index) => ({
    t: new Date(Date.now() - (index + 1) * 1000).toISOString(), ok, ms: ok ? 20 : null,
  })));
  view.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run(history([0, 0, 0]), 'checked');
  view.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run(history([1, 1, 1, 1, 0]), 'never');
  const before = view.changes();
  const evaluate = async (selection: string) => {
    const response = await view.call('/api/v1/health/alerts?ids=' + selection, 'admin');
    assert.equal(response.status, 200);
    return await response.json() as any;
  };
  const preview = await evaluate('checked&preview=1');
  assert.deepEqual(preview.notifications, []);
  assert.deepEqual(preview.wouldNotify, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.equal(preview.active[0].notify, false);
  assert.deepEqual(preview.active[0].suppressionEndProjection,
    { afterMs: 3_600_000, matchedEvidenceValid: 1, matchedEvidenceExpired: 0 });
  assert.deepEqual(preview.active[0].matchedEvidenceAgeMs, { oldest: 1000, median: 1000, p90: 1000 });
  assert.equal(view.stored.has('health-alerts'), false);
  const opened = await evaluate('checked');
  assert.deepEqual(opened.notifications, preview.wouldNotify);
  assert.equal(view.queries.filter(query => query.includes('length(history)')).length, 1);
  assert.equal(opened.evaluations[0].incidentStatus, 'opened');
  assert.deepEqual(opened.active[0].suppressionEndProjection, preview.active[0].suppressionEndProjection);
  const saved = structuredClone(view.stored.get('health-alerts'));
  context.mock.timers.tick(1000);
  view.restart();
  const suppressed = await evaluate('checked&preview=1');
  assert.deepEqual(suppressed.wouldNotify, []);
  assert.equal(suppressed.active[0].suppressed, true);
  assert.deepEqual(suppressed.active[0].suppressionEndProjection,
    { afterMs: 3_599_000, matchedEvidenceValid: 1, matchedEvidenceExpired: 0 });
  assert.deepEqual(suppressed.active[0].matchedEvidenceAgeMs, { oldest: 2000, median: 2000, p90: 2000 });
  const projected = await evaluate('never&preview=1');
  assert.deepEqual(projected.notifications, []);
  assert.deepEqual(projected.wouldNotify, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.equal(projected.evaluations[0].incidentStatus, 'recovered');
  assert.deepEqual(projected.evaluations[0].thresholdApproach, { margin: 8, approachingNodes: 1, closestGap: 0 });
  assert.deepEqual(view.stored.get('health-alerts'), saved);
  view.restart();
  const pending = await evaluate('absent');
  assert.equal(pending.evaluations[0].incidentStatus, 'recovery_pending');
  assert.deepEqual(pending.evaluations[0].thresholdApproach, { margin: 8, approachingNodes: 0, closestGap: null });
  assert.deepEqual(pending.notifications, []);
  assert.deepEqual(view.stored.get('health-alerts'), saved);
  view.restart();
  const ongoing = await evaluate('checked');
  assert.equal(ongoing.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(ongoing.active[0].suppressed, true);
  assert.deepEqual(ongoing.active[0].suppressionEndProjection, suppressed.active[0].suppressionEndProjection);
  assert.deepEqual(ongoing.notifications, []);
  const recovered = await evaluate('never');
  assert.equal(recovered.evaluations[0].incidentStatus, 'recovered');
  assert.deepEqual(recovered.evaluations[0].thresholdApproach, projected.evaluations[0].thresholdApproach);
  assert.deepEqual(recovered.notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  for (const report of [pending, ongoing, recovered]) assert.equal(report.evaluations[0].incidentLastNotifiedAt, opened.evaluatedAt);
  view.restart();
  const clear = await evaluate('never');
  assert.equal(clear.evaluations[0].incidentStatus, 'clear');
  assert.equal(clear.evaluations[0].incidentLastNotifiedAt, null);
  assert.deepEqual(clear.notifications, []);
  assert.equal(view.changes(), before);
});
